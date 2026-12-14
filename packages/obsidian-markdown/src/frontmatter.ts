import { parse } from "yaml";

export type Frontmatter = Record<string, unknown>;

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * The YAML frontmatter of a note, without parsing its Markdown.
 *
 * A note with no frontmatter, with YAML that does not parse, or whose YAML is
 * not a mapping yields an empty object. Callers that decide publication from
 * the result therefore treat a broken note as one that declares nothing.
 */
export function readFrontmatter(source: string): Frontmatter {
  const match = FRONTMATTER.exec(source.startsWith("﻿") ? source.slice(1) : source);
  if (!match) return {};
  try {
    const value: unknown = parse(match[1] ?? "");
    return isMapping(value) ? value : {};
  } catch {
    return {};
  }
}

function isMapping(value: unknown): value is Frontmatter {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
