import { readFrontmatter } from "./frontmatter.js";
import { localTarget } from "./render.js";
import { parseTree, type AnyNode } from "./tree.js";

export type NoteLink = {
  /** "link" is `[[target]]`, "embed" is `![[target]]` or an image `![](target)` from the vault, "tag" is `#target` or a `tags` frontmatter entry. */
  kind: "link" | "embed" | "tag";
  /** The note, file or tag referred to, as written (it may carry folders and an extension). */
  target: string;
  /**
   * Set on a link the reader sees under another label (`[[target|label]]`)
   * everywhere the note writes it: the page then does not show `target`.
   */
  aliased?: true;
};

/**
 * Every note, file and tag a note refers to, without duplicates and in the
 * order they first appear. Links to a heading of the note itself (`[[#h]]`)
 * refer to nothing else and are left out. Code blocks and comments are not
 * read: Obsidian does not link from them.
 */
export function extractLinks(source: string): NoteLink[] {
  const found = new Map<string, NoteLink>();
  const add = (kind: NoteLink["kind"], target: string, aliased = false) => {
    const trimmed = target.trim();
    if (!trimmed) return;
    const id = `${kind}\u0000${trimmed}`;
    const before = found.get(id);
    // One plain mention is enough for the page to show the target.
    if (before) {
      if (!aliased) delete before.aliased;
    } else {
      found.set(id, aliased ? { kind, target: trimmed, aliased: true } : { kind, target: trimmed });
    }
  };

  for (const tag of frontmatterTags(readFrontmatter(source))) add("tag", tag);
  collect(parseTree(source) as unknown as AnyNode, add);
  return [...found.values()];
}

function collect(node: AnyNode, add: (kind: NoteLink["kind"], target: string, aliased?: boolean) => void): void {
  if (node.type === "comment") return;
  if (node.type === "wikilink" && typeof node.path === "string") {
    if (node.embedded === true) add("embed", node.path);
    else add("link", node.path, typeof node.alias === "string" && node.alias.trim() !== "" && node.alias.trim() !== node.path.trim());
  } else if (node.type === "image" && typeof node.url === "string") {
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(node.url) && !node.url.startsWith("//")) add("embed", localTarget(node.url));
  } else if (node.type === "tag" && typeof node.value === "string") {
    add("tag", node.value);
  }
  for (const child of node.children ?? []) collect(child, add);
}

function frontmatterTags(frontmatter: Record<string, unknown>): string[] {
  const raw = frontmatter.tags;
  const list = typeof raw === "string" ? raw.split(/[,\s]+/) : Array.isArray(raw) ? raw : [];
  return list
    .filter((tag): tag is string => typeof tag === "string")
    .map((tag) => tag.replace(/^#/, ""));
}

