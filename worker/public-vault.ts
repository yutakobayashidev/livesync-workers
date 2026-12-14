import type { Vault } from "livesync-workers";
import { readFrontmatter } from "obsidian-markdown";
import type { PublicIndex, PublicVault } from "public-site";
import { isPublishablePath, resolvePublicNotes, type NoteMeta } from "publish-rules";

/**
 * A {@link PublicVault} that finds the public notes by reading every note in
 * the vault. One scan costs a read of the whole vault, so this serves the
 * admin's preview only; anonymous traffic needs an index kept up to date as
 * notes change.
 *
 * The scan runs once per instance: make one per request.
 */
export function scanningPublicVault(vault: Pick<Vault, "listNoteStats" | "readNotes">): PublicVault {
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
    for (const note of set.notes.values()) {
      updated.set(note.key, mtimes.get(note.path) ?? null);
      sources.set(note.key, contents[note.path]!);
    }
    return { index: { set, updated }, sources };
  };

  return {
    async index() {
      return (await (scan ??= run())).index;
    },
    async readPublicNote(key) {
      return (await (scan ??= run())).sources.get(key) ?? null;
    },
  };
}
