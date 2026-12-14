import { slugKey } from "./slug.js";

/**
 * File types the public site serves. Images only: they are what notes embed,
 * and every one of them can be shown without running anything.
 */
const MEDIA_TYPES: Record<string, string> = {
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
};

/** A larger file is not published: one response should not hold more than this in memory. */
export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

/** The Content-Type of a file the site may serve, or null for any other file. */
export function mediaTypeOf(path: string): string | null {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return MEDIA_TYPES[name.slice(dot + 1).toLowerCase()] ?? null;
}

/** Whether a vault file may be served at all: a known image outside dot-folders. */
export function isMediaPath(path: string): boolean {
  return mediaTypeOf(path) !== null && !path.split("/").some((segment) => segment.startsWith("."));
}

/** What the rules need to know about a file in the vault. */
export type VaultFile = { path: string; size: number | null };

/** An embed written in a public note: `![[target]]` or `![](target)`. */
export type MediaReference = {
  /** Vault path of the note that embeds the file. */
  from: string;
  /** The file as written; it may be a bare name, a vault path or a path relative to the note. */
  target: string;
};

export type PublicMedia = {
  path: string;
  /** File name, as shown in the URL. */
  name: string;
  /** {@link slugKey} of `name`. */
  key: string;
};

export type MediaProblem =
  /** Two embedded files share a name; the site has no directories, so neither is published (ADR 0004). */
  | { kind: "media-collision"; key: string; paths: string[] }
  | { kind: "media-too-large"; path: string; size: number };

export type PublicMediaSet = {
  /** Published files by name key. */
  files: ReadonlyMap<string, PublicMedia>;
  /** What each embed resolved to; read it with {@link lookupMedia}. */
  references: ReadonlyMap<string, string>;
  problems: MediaProblem[];
};

export const NO_MEDIA: PublicMediaSet = { files: new Map(), references: new Map(), problems: [] };

/**
 * Decide which files the public site serves.
 *
 * A file is public only when a public note embeds it: an attachment nobody
 * shows stays private however it is named (ADR 0001). `references` must come
 * from public notes only; `files` is every file in the vault.
 */
export function resolvePublicMedia(references: Iterable<MediaReference>, files: Iterable<VaultFile>): PublicMediaSet {
  const candidates = [...files].filter((file) => isMediaPath(file.path)).sort((a, b) => compare(a.path, b.path));
  const sizes = new Map(candidates.map((file) => [file.path, file.size]));
  const finder = fileFinder(candidates.map((file) => file.path));

  const resolved = new Map<string, string>();
  for (const reference of references) {
    const path = finder(reference.target, reference.from);
    if (path !== null) resolved.set(referenceKey(reference.from, reference.target), path);
  }

  const problems: MediaProblem[] = [];
  const claims = new Map<string, string[]>();
  for (const path of [...new Set(resolved.values())].sort(compare)) {
    const size = sizes.get(path) ?? null;
    if (size !== null && size > MAX_MEDIA_BYTES) {
      problems.push({ kind: "media-too-large", path, size });
      continue;
    }
    const key = slugKey(fileName(path));
    claims.set(key, [...(claims.get(key) ?? []), path]);
  }

  const published = new Map<string, PublicMedia>();
  const keyOfPath = new Map<string, string>();
  for (const [key, paths] of claims) {
    if (paths.length > 1) {
      problems.push({ kind: "media-collision", key, paths });
      continue;
    }
    const path = paths[0]!;
    published.set(key, { path, name: fileName(path), key });
    keyOfPath.set(path, key);
  }

  const references_ = new Map<string, string>();
  for (const [reference, path] of resolved) {
    const key = keyOfPath.get(path);
    if (key !== undefined) references_.set(reference, key);
  }
  return { files: published, references: references_, problems };
}

/** The published file an embed in the note at `from` shows, or null when it shows none. */
export function lookupMedia(set: PublicMediaSet, from: string, target: string): PublicMedia | null {
  const key = set.references.get(referenceKey(from, target));
  return key === undefined ? null : (set.files.get(key) ?? null);
}

/**
 * Find the file a target names, the way Obsidian does: a path from the vault
 * root, then a path relative to the note, then a name or path ending that
 * only one file has. A name several files share names none of them.
 */
function fileFinder(paths: string[]): (target: string, from: string) => string | null {
  const byPath = new Map<string, string[]>();
  for (const path of paths) {
    const key = slugKey(path);
    byPath.set(key, [...(byPath.get(key) ?? []), path]);
  }
  const only = (key: string) => {
    const found = byPath.get(key);
    return found?.length === 1 ? found[0]! : null;
  };

  return (target, from) => {
    const written = target.trim().replace(/\\/g, "/");
    if (written === "") return null;

    const fromRoot = normalize(written);
    const exact = fromRoot ? only(slugKey(fromRoot)) : null;
    if (exact !== null) return exact;

    const folder = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
    const relative = written.startsWith("/") ? null : normalize(folder ? `${folder}/${written}` : written);
    const beside = relative ? only(slugKey(relative)) : null;
    if (beside !== null) return beside;

    if (!fromRoot) return null;
    const ending = `/${slugKey(fromRoot)}`;
    const matches = paths.filter((path) => `/${slugKey(path)}`.endsWith(ending));
    return matches.length === 1 ? matches[0]! : null;
  };
}

/** Resolve "." and ".." segments; null when the path climbs out of the vault. */
function normalize(path: string): string | null {
  const out: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(segment);
    }
  }
  return out.join("/");
}

function referenceKey(from: string, target: string): string {
  return `${from}\u0000${target.trim()}`;
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
