import { aliasSlugs, slugKey, slugOfNote, type SlugRejection } from "./slug.js";
import { isPublishablePath, visibilityOf, type Frontmatter } from "./visibility.js";

/** What the rules need to know about a note. */
export type NoteMeta = {
  /** Vault-relative path, e.g. "garden/visibility.md". */
  path: string;
  frontmatter: Frontmatter;
};

export type PublicNote = {
  path: string;
  /** Slug as shown in the URL. */
  slug: string;
  /** {@link slugKey} of `slug`. */
  key: string;
};

export type PublishProblem =
  /** Two or more public notes share a slug; none of them is published (ADR 0004). */
  | { kind: "collision"; key: string; paths: string[] }
  /** A note declares itself public but has no usable slug. */
  | { kind: "invalid-slug"; path: string; reason: SlugRejection };

export type PublicSet = {
  /** Public notes by slug key. */
  notes: ReadonlyMap<string, PublicNote>;
  /** Alias key to the key of the public note it redirects to. */
  aliases: ReadonlyMap<string, string>;
  /** Notes that asked to be public and were withheld, for the status page. */
  problems: PublishProblem[];
  /** The vault-root index.md when it is public (ADR 0005). */
  topPage: PublicNote | null;
};

/** Whether a single note asks to be public. The only place this is decided (ADR 0003). */
export function declaresPublic(note: NoteMeta): boolean {
  return isPublishablePath(note.path) && visibilityOf(note.frontmatter) === "public";
}

/**
 * Decide the public site's contents from every note's metadata.
 *
 * Private notes take no part: they never collide, claim no alias and are not
 * reported. The result does not depend on the order of `notes`.
 */
export function resolvePublicNotes(notes: Iterable<NoteMeta>): PublicSet {
  const problems: PublishProblem[] = [];
  const claims = new Map<string, Array<{ note: NoteMeta; slug: string }>>();

  const candidates = [...notes].filter(declaresPublic).sort((a, b) => compare(a.path, b.path));
  for (const note of candidates) {
    const result = slugOfNote(note.path, note.frontmatter);
    if (!result.ok) {
      problems.push({ kind: "invalid-slug", path: note.path, reason: result.reason });
      continue;
    }
    const key = slugKey(result.slug);
    const list = claims.get(key) ?? [];
    list.push({ note, slug: result.slug });
    claims.set(key, list);
  }

  const published = new Map<string, PublicNote>();
  const sources = new Map<string, NoteMeta>();
  for (const [key, list] of claims) {
    const only = list.length === 1 ? list[0] : undefined;
    if (!only) {
      problems.push({ kind: "collision", key, paths: list.map((claim) => claim.note.path) });
      continue;
    }
    published.set(key, { path: only.note.path, slug: only.slug, key });
    sources.set(key, only.note);
  }

  // An alias never takes a slug away from a note, and an alias that two notes
  // claim points nowhere: either would send a reader to a page its author did
  // not pick.
  const aliasClaims = new Map<string, Set<string>>();
  for (const [key, note] of sources) {
    for (const alias of aliasSlugs(note.frontmatter)) {
      const aliasKey = slugKey(alias);
      if (aliasKey === key || claims.has(aliasKey)) continue;
      const owners = aliasClaims.get(aliasKey) ?? new Set<string>();
      owners.add(key);
      aliasClaims.set(aliasKey, owners);
    }
  }
  const aliases = new Map<string, string>();
  for (const [aliasKey, owners] of aliasClaims) {
    const [owner] = owners;
    if (owners.size === 1 && owner !== undefined) aliases.set(aliasKey, owner);
  }

  const index = published.get("index");
  const topPage = index && index.path.toLowerCase() === "index.md" ? index : null;

  return { notes: published, aliases, problems, topPage };
}

export type Lookup =
  | { kind: "note"; note: PublicNote }
  /** The request named the note by an alias or in another case; send the reader to `slug`. */
  | { kind: "redirect"; slug: string };

/** Find what a requested slug (already URL-decoded) refers to, or null when nothing public does. */
export function lookupSlug(set: PublicSet, requested: string): Lookup | null {
  const key = slugKey(requested);
  const note = set.notes.get(key);
  if (note) return note.slug === requested.normalize("NFC") ? { kind: "note", note } : { kind: "redirect", slug: note.slug };
  const target = set.aliases.get(key);
  const aliased = target === undefined ? undefined : set.notes.get(target);
  return aliased ? { kind: "redirect", slug: aliased.slug } : null;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
