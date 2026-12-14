import type { Frontmatter } from "./visibility.js";

export type SlugRejection = "empty" | "has-slash" | "reserved" | "not-a-string";

export type SlugResult =
  | { ok: true; slug: string }
  | { ok: false; reason: SlugRejection };

/**
 * Turn a name (file name without extension, `slug` or an alias) into a slug:
 * NFC, trimmed, runs of whitespace as "_". Case is kept for display; matching
 * uses {@link slugKey}.
 *
 * The public site has no directories (ADR 0004), so a name with a slash is
 * rejected rather than flattened. "-" and names starting with "." are
 * reserved: "/-/" holds the admin features and "/.well-known/" belongs to
 * OAuth (ADR 0006).
 */
export function toSlug(name: string): SlugResult {
  const slug = name.normalize("NFC").trim().replace(/\s+/g, "_");
  if (slug === "") return { ok: false, reason: "empty" };
  if (/[/\\]/.test(slug)) return { ok: false, reason: "has-slash" };
  if (slug === "-" || slug.startsWith(".")) return { ok: false, reason: "reserved" };
  return { ok: true, slug };
}

/** The form slugs are compared in: two slugs are the same page when their keys match. */
export function slugKey(slug: string): string {
  return slug.normalize("NFC").toLowerCase();
}

/** File name of a vault path without its ".md" extension. */
export function noteName(path: string): string {
  const fileName = path.split("/").at(-1) ?? path;
  return fileName.replace(/\.md$/i, "");
}

/**
 * The slug of a note: the `slug` frontmatter key when present, the file name
 * otherwise. A `slug` that cannot be used is a rejection, not a fallback to
 * the file name: the author asked for a specific URL, and serving the note
 * at another one would hide the mistake.
 */
export function slugOfNote(path: string, frontmatter: Frontmatter): SlugResult {
  const declared = frontmatter.slug;
  if (declared === undefined || declared === null) return toSlug(noteName(path));
  if (typeof declared === "number" && Number.isFinite(declared)) return toSlug(String(declared));
  if (typeof declared !== "string") return { ok: false, reason: "not-a-string" };
  return toSlug(declared);
}

/**
 * The slug a link target refers to. A target is written as Obsidian writes
 * it — "note", "garden/note", "garden/note.md" — and the public site has no
 * directories, so only the file name counts (ADR 0004).
 */
export function slugOfLinkTarget(target: string): SlugResult {
  return toSlug(noteName(target.trim()));
}

/** Slugs for the `aliases` frontmatter key (a string or a list); unusable entries are dropped. */
export function aliasSlugs(frontmatter: Frontmatter): string[] {
  const raw = frontmatter.aliases;
  const names = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : [];
  const slugs: string[] = [];
  for (const name of names) {
    if (typeof name !== "string") continue;
    const result = toSlug(name);
    if (result.ok) slugs.push(result.slug);
  }
  return slugs;
}
