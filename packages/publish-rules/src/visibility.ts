/** Parsed frontmatter of a note. Parsing itself is not this package's job. */
export type Frontmatter = Readonly<Record<string, unknown>>;

export type Visibility = "public" | "private";

/**
 * The visibility a note declares (ADR 0001, ADR 0007). Only the exact string
 * "public" publishes; a missing key, any other value and any other type are
 * private, so a typo or a value from another tool never publishes a note.
 */
export function visibilityOf(frontmatter: Frontmatter): Visibility {
  return frontmatter.visibility === "public" ? "public" : "private";
}

/**
 * Whether a vault path may hold a public note at all: a Markdown file with no
 * hidden segment (".obsidian/", ".trash/", ".foo.md"). Hidden paths hold
 * settings and deleted notes, which no frontmatter should be able to publish.
 */
export function isPublishablePath(path: string): boolean {
  if (!/\.md$/i.test(path)) return false;
  return path.split("/").every((segment) => segment !== "" && !segment.startsWith("."));
}
