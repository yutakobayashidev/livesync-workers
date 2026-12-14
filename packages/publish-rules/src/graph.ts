import { mediaTypeOf } from "./media.js";
import { lookupSlug, type PublicSet } from "./resolve.js";
import { slugKey, slugOfLinkTarget } from "./slug.js";

/** A link written in a public note. */
export type LinkReference = {
  /** Vault path of the note the link is written in. */
  from: string;
  /** The link's target, as written. */
  target: string;
  /**
   * The page does not show the target's name: the link carries another
   * label (`[[target|label]]`), or it is an embed.
   */
  hidden?: boolean;
};

/** What two notes can have in common: a public note, or a name that leads to no public note. */
export type LinkJoint =
  | { kind: "note"; key: string }
  /** `name` is a spelling of the target that some public note shows to its readers. */
  | { kind: "ghost"; key: string; name: string };

export type LinkGraph = {
  /** For each public note (by slug key), the joints it links to. */
  outgoing: ReadonlyMap<string, readonly LinkJoint[]>;
  /** For each joint (by {@link jointId}), the public notes that link to it, by slug key. */
  incoming: ReadonlyMap<string, readonly string[]>;
};

export const NO_LINKS: LinkGraph = { outgoing: new Map(), incoming: new Map() };

export function jointId(joint: LinkJoint): string {
  return `${joint.kind === "note" ? "n" : "g"}:${joint.key}`;
}

/**
 * Work out how the public notes link to each other.
 *
 * Only links written in published notes count, so `links` may hold more. A
 * target that is not a public note is a ghost, whether no such note exists
 * or the note is private: the two are told apart nowhere, so the graph does
 * not reveal that a private note exists (ADR 0001). A ghost takes part only
 * under a name some public note already shows; a target that every note
 * hides behind another label stays out of the graph.
 */
export function resolveLinkGraph(set: PublicSet, links: Iterable<LinkReference>): LinkGraph {
  const keyOfPath = new Map([...set.notes.values()].map((note) => [note.path, note.key]));
  const sorted = [...links].sort((a, b) => compare(a.from, b.from) || compare(a.target, b.target));

  const ghostNames = new Map<string, string>();
  const edges: Array<{ from: string; kind: "note" | "ghost"; key: string }> = [];
  for (const link of sorted) {
    const from = keyOfPath.get(link.from);
    if (from === undefined || mediaTypeOf(link.target) !== null) continue;
    const slug = slugOfLinkTarget(link.target);
    if (!slug.ok) continue;

    const found = lookupSlug(set, slug.slug);
    if (found) {
      const key = found.kind === "note" ? found.note.key : slugKey(found.slug);
      if (key !== from) edges.push({ from, kind: "note", key });
      continue;
    }
    const key = slugKey(slug.slug);
    if (!link.hidden && !ghostNames.has(key)) ghostNames.set(key, slug.slug);
    edges.push({ from, kind: "ghost", key });
  }

  const outgoing = new Map<string, LinkJoint[]>();
  const incoming = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const edge of edges) {
    const name = edge.kind === "ghost" ? ghostNames.get(edge.key) : undefined;
    if (edge.kind === "ghost" && name === undefined) continue;
    const joint: LinkJoint = edge.kind === "note" ? { kind: "note", key: edge.key } : { kind: "ghost", key: edge.key, name: name! };
    const id = jointId(joint);
    if (seen.has(`${edge.from}\u0000${id}`)) continue;
    seen.add(`${edge.from}\u0000${id}`);
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), joint]);
    incoming.set(id, [...(incoming.get(id) ?? []), edge.from]);
  }
  return { outgoing, incoming };
}

export type RelatedNotes = {
  /** Public notes that link to the note, by slug key. */
  backlinks: string[];
  /**
   * For each joint the note links to, the other public notes that link to it
   * too. Joints nobody else links to are left out.
   */
  twoHop: Array<{ via: LinkJoint; notes: string[] }>;
};

/** The notes around one public note: those linking to it, and those sharing a link with it. */
export function relatedNotes(graph: LinkGraph, key: string): RelatedNotes {
  const backlinks = [...(graph.incoming.get(jointId({ kind: "note", key })) ?? [])];
  const twoHop: RelatedNotes["twoHop"] = [];
  for (const via of graph.outgoing.get(key) ?? []) {
    const notes = (graph.incoming.get(jointId(via)) ?? []).filter((other) => other !== key);
    if (notes.length > 0) twoHop.push({ via, notes });
  }
  return { backlinks, twoHop };
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
