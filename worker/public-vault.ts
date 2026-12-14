import type { Vault } from "livesync-workers";
import { extractLinks, readFrontmatter } from "obsidian-markdown";
import type { PublicIndex, PublicVault } from "public-site";
import {
  isPublishablePath,
  mediaTypeOf,
  NO_MEDIA,
  resolvePublicMedia,
  resolvePublicNotes,
  type MediaReference,
  type NoteMeta,
} from "publish-rules";

type ScannedVault = Pick<Vault, "listNoteStats" | "readNotes" | "listFileStats" | "readFile">;

/**
 * A {@link PublicVault} that finds the public notes by reading every note in
 * the vault. One scan costs a read of the whole vault, so this serves the
 * admin's preview only; anonymous traffic needs an index kept up to date as
 * notes change.
 *
 * The scan runs once per instance, so an instance shows the vault as it was
 * at one moment.
 */
export function scanningPublicVault(vault: ScannedVault): PublicVault {
  let scan: Promise<{ index: PublicIndex; sources: Map<string, string> }> | undefined;

  const run = async () => {
    const stats = (await vault.listNoteStats()).filter((stat) => isPublishablePath(stat.path));
    const contents = await vault.readNotes(stats.map((stat) => stat.path));

    const metas: NoteMeta[] = [];
    for (const stat of stats) {
      const source = contents[stat.path];
      if (typeof source === "string") metas.push({ path: stat.path, frontmatter: readFrontmatter(source) });
    }
    const set = resolvePublicNotes(metas);

    // Only public notes are kept past this point (ADR 0003).
    const mtimes = new Map(stats.map((stat) => [stat.path, stat.mtime]));
    const updated = new Map<string, number | null>();
    const sources = new Map<string, string>();
    const references: MediaReference[] = [];
    for (const note of set.notes.values()) {
      const source = contents[note.path]!;
      updated.set(note.key, mtimes.get(note.path) ?? null);
      sources.set(note.key, source);
      for (const link of extractLinks(source)) {
        if (link.kind === "embed" && mediaTypeOf(link.target) !== null) references.push({ from: note.path, target: link.target });
      }
    }
    // A file is public only through the public notes that embed it.
    const media = references.length > 0 ? resolvePublicMedia(references, await vault.listFileStats()) : NO_MEDIA;
    return { index: { set, updated, media }, sources };
  };
  const scanned = () => (scan ??= run());

  return {
    async index() {
      return (await scanned()).index;
    },
    async readPublicNote(key) {
      return (await scanned()).sources.get(key) ?? null;
    },
    async readPublicMedia(key) {
      const file = (await scanned()).index.media.files.get(key);
      return file ? vault.readFile(file.path) : null;
    },
  };
}

/**
 * Hands out one {@link scanningPublicVault} for as long as the vault does not
 * change, so a page and the images on it cost one scan between them. Every
 * write to the vault moves `seq`, and the next request scans again.
 */
export function scanCache(): (seq: number, vault: ScannedVault) => PublicVault {
  let cached: { seq: number; site: PublicVault } | undefined;
  return (seq, vault) => {
    if (cached?.seq !== seq) cached = { seq, site: scanningPublicVault(vault) };
    return cached.site;
  };
}
