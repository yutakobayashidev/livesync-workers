import type { Vault } from "livesync-workers";
import type { PublicIndex, PublicVault } from "public-site";
import {
  mediaTypeOf,
  NO_MEDIA,
  resolveLinkGraph,
  resolvePublicMedia,
  resolvePublicNotes,
  type LinkReference,
  type MediaReference,
} from "publish-rules";
import type { IndexedNote, PublishRead, PublishSnapshot } from "./publish-index.js";

type IndexedVault = Pick<Vault, "hostOp" | "listFileStats" | "readFile">;

/** The index is still taking in changes; nothing may be served from it yet. */
export class IndexNotReady extends Error {}

/** The vault changed after the index was read; decide again from the new index. */
export class StaleIndex extends Error {}

/**
 * Hands out a {@link PublicVault} backed by the vault object's index of
 * public notes. The resolved index is kept for as long as the vault object
 * reports the same stamp, so a request usually costs one call to learn that
 * nothing changed and one to read the note.
 */
export function indexedPublicVaults(): (vault: IndexedVault) => Promise<PublicVault> {
  let cached: { stamp: string; index: PublicIndex } | undefined;

  return async (vault) => {
    // Each call lets the vault object take in more changes; a large backlog needs a few.
    for (let attempt = 0; attempt < 4; attempt++) {
      const known = cached;
      const state = await vault.hostOp<PublishSnapshot>("publish.index", known ? { known: known.stamp } : {});
      if (!state.ready) continue;
      if (state.notes) cached = { stamp: state.stamp, index: await resolveIndex(state.notes, vault) };
      else if (known?.stamp === state.stamp) cached = known;
      else continue;
      return publicVault(cached.stamp, cached.index, vault);
    }
    throw new IndexNotReady();
  };
}

async function resolveIndex(notes: IndexedNote[], vault: IndexedVault): Promise<PublicIndex> {
  const set = resolvePublicNotes(notes);
  const byPath = new Map(notes.map((note) => [note.path, note]));

  const updated = new Map<string, number | null>();
  const references: MediaReference[] = [];
  const links: LinkReference[] = [];
  // A note withheld for a collision publishes nothing: not its images, not its links.
  for (const note of set.notes.values()) {
    const indexed = byPath.get(note.path)!;
    updated.set(note.key, indexed.mtime);
    for (const link of indexed.links) links.push({ from: note.path, target: link.target, hidden: link.hidden });
    for (const target of indexed.embeds) {
      if (mediaTypeOf(target) !== null) references.push({ from: note.path, target });
      // An embedded note is linked to, but the page shows its content, not its name.
      else links.push({ from: note.path, target, hidden: true });
    }
  }
  const media = references.length > 0 ? resolvePublicMedia(references, await vault.listFileStats()) : NO_MEDIA;
  return { set, updated, media, graph: resolveLinkGraph(set, links) };
}

function publicVault(stamp: string, index: PublicIndex, vault: IndexedVault): PublicVault {
  return {
    async index() {
      return index;
    },
    async readPublicNote(key) {
      const note = index.set.notes.get(key);
      if (!note) return null;
      const read = await vault.hostOp<PublishRead>("publish.read", { stamp, paths: [note.path] });
      if (read.stale) throw new StaleIndex();
      return read.contents[note.path] ?? null;
    },
    async readPublicMedia(key) {
      const file = index.media.files.get(key);
      return file ? vault.readFile(file.path) : null;
    },
  };
}
