import remarkObsidian from "@quartz-community/remark-obsidian";
import type { Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

// remark-obsidian must come after remark-parse: under its default preset it
// replaces the parser with the one Obsidian itself is built on.
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkObsidian);

/** Parse a note the way Obsidian reads it. */
export function parseTree(source: string): Root {
  return parser.runSync(parser.parse(source), source) as Root;
}

/** A node of the parsed tree, loosely typed: Obsidian's node types are not in mdast's own unions. */
export type AnyNode = { type: string; children?: AnyNode[]; [key: string]: unknown };

export function walk(node: AnyNode, visit: (node: AnyNode) => void): void {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}
