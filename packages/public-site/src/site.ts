import { extractLinks, readFrontmatter, renderHtml } from "obsidian-markdown";
import {
  lookupMedia,
  lookupSlug,
  MAX_MEDIA_BYTES,
  mediaTypeOf,
  relatedNotes,
  slugKey,
  slugOfLinkTarget,
  type LinkJoint,
  type MediaProblem,
  type PublicNote,
  type PublishProblem,
} from "publish-rules";
import { CONTENT_SECURITY_POLICY, escapeHtml, htmlDocument, type PageFrame } from "./html.js";
import type { PublicIndex, PublicVault } from "./vault.js";

export type SiteOptions = {
  /** Where the site is mounted, with a trailing slash: "/" or "/-/preview/". */
  basePath: string;
  siteTitle: string;
  /**
   * Serve as a preview for the admin: never cached, never indexed, with a
   * banner and the list of notes that were withheld.
   */
  preview?: boolean;
};

/** Paths inside the site that are its own pages rather than a note's slug (ADR 0004). */
const RECENT = "-/recent";
const MEDIA = "-/media/";

/** How many notes deep embedded notes are read; the renderer stops at the same depth. */
const MAX_EMBED_DEPTH = 3;

/** How many notes one list of related notes shows; a hub with more is cut short. */
const MAX_RELATED = 30;

/**
 * Answer a GET for `path`, the part of the URL after `options.basePath`,
 * still percent-encoded.
 */
export async function handleSiteRequest(vault: PublicVault, path: string, options: SiteOptions): Promise<Response> {
  const index = await vault.index();
  if (path === "") {
    const top = index.set.topPage;
    return top ? notePage(vault, index, top, options) : listPage(index, options);
  }
  if (path === RECENT) return listPage(index, options);

  const media = path.startsWith(MEDIA);
  let requested: string;
  try {
    requested = decodeURIComponent(media ? path.slice(MEDIA.length) : path);
  } catch {
    return notFound(options);
  }
  if (media) return mediaFile(vault, index, requested, options);
  // The site has no directories: a path with a slash names nothing.
  if (requested.includes("/")) return notFound(options);

  const found = lookupSlug(index.set, requested);
  if (!found) return notFound(options);
  if (found.kind === "redirect") return redirect(hrefOf(index, found.slug, options), options);
  if (found.note === index.set.topPage) return redirect(options.basePath, options);
  return notePage(vault, index, found.note, options);
}

async function notePage(vault: PublicVault, index: PublicIndex, note: PublicNote, options: SiteOptions): Promise<Response> {
  const source = await vault.readPublicNote(note.key);
  if (source === null) return notFound(options);

  const embedded = await readEmbeddedNotes(vault, index, source);
  const body = renderHtml(source, {
    id: note.key,
    resolveLink: (target) => {
      const found = publicNoteOf(index, target);
      return found ? hrefOf(index, found.slug, options) : null;
    },
    resolveEmbed: (target, within) => {
      // An embed inside an embedded note is resolved from that note's folder.
      const from = within === null ? note : index.set.notes.get(within);
      if (!from) return null;
      if (mediaTypeOf(target) !== null) {
        const file = lookupMedia(index.media, from.path, target);
        return file ? { kind: "image", src: `${options.basePath}${MEDIA}${encodeURIComponent(file.name)}` } : null;
      }
      const found = publicNoteOf(index, target);
      const text = found ? embedded.get(found.key) : undefined;
      if (!found || text === undefined) return null;
      return { kind: "note", id: found.key, href: hrefOf(index, found.slug, options), title: titleOf(found, readFrontmatter(text)), source: text };
    },
  });
  const title = titleOf(note, readFrontmatter(source), note === index.set.topPage ? options.siteTitle : undefined);
  return page({ title, body: `<article>\n${body}\n</article>${relatedSection(index, note, options)}`, status: 200 }, options);
}

/**
 * The notes around a note: those that link to it, and those that link to
 * something it links to. Everything here comes from the graph of public
 * notes, so the list cannot name a private one.
 */
function relatedSection(index: PublicIndex, note: PublicNote, options: SiteOptions): string {
  const related = relatedNotes(index.graph, note.key);
  const list = (keys: string[]) => {
    const notes = keys
      .map((key) => index.set.notes.get(key))
      .filter((other): other is PublicNote => other !== undefined)
      .sort((a, b) => (index.updated.get(b.key) ?? -Infinity) - (index.updated.get(a.key) ?? -Infinity) || (a.slug < b.slug ? -1 : 1));
    const items = notes.slice(0, MAX_RELATED).map((other) => `<li>${noteLink(index, other, options)}</li>`);
    if (notes.length > MAX_RELATED) items.push(`<li>and ${notes.length - MAX_RELATED} more</li>`);
    return `<ul class="notes">\n${items.join("\n")}\n</ul>`;
  };
  const heading = (via: LinkJoint) => {
    const joint = via.kind === "note" ? index.set.notes.get(via.key) : undefined;
    return joint ? noteLink(index, joint, options) : `<span class="wikilink-unresolved">${escapeHtml(displayName(via.kind === "ghost" ? via.name : via.key))}</span>`;
  };

  const sections: string[] = [];
  if (related.backlinks.length > 0) sections.push(`<section>\n<h2>Linked from</h2>\n${list(related.backlinks)}\n</section>`);
  if (related.twoHop.length > 0) {
    const groups = related.twoHop.map((group) => `<h3>${heading(group.via)}</h3>\n${list(group.notes)}`);
    sections.push(`<section>\n<h2>Related</h2>\n${groups.join("\n")}\n</section>`);
  }
  return sections.length > 0 ? `\n<nav class="related">\n${sections.join("\n")}\n</nav>` : "";
}

function noteLink(index: PublicIndex, note: PublicNote, options: SiteOptions): string {
  return `<a href="${escapeHtml(hrefOf(index, note.slug, options))}">${escapeHtml(displayName(note.slug))}</a>`;
}

/** The public note a link or embed target names, following aliases; null when it names none. */
function publicNoteOf(index: PublicIndex, target: string): PublicNote | null {
  const slug = slugOfLinkTarget(target);
  const found = slug.ok ? lookupSlug(index.set, slug.slug) : null;
  if (!found) return null;
  return found.kind === "note" ? found.note : (index.set.notes.get(slugKey(found.slug)) ?? null);
}

/**
 * Sources of the public notes a note embeds, and of the ones those embed, by
 * slug key. Only public notes are read, so an embedded private note has no
 * source to show (ADR 0001).
 */
async function readEmbeddedNotes(vault: PublicVault, index: PublicIndex, source: string): Promise<Map<string, string>> {
  const sources = new Map<string, string>();
  let frontier = [source];
  for (let depth = 0; depth < MAX_EMBED_DEPTH && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const text of frontier) {
      for (const link of extractLinks(text)) {
        if (link.kind !== "embed" || mediaTypeOf(link.target) !== null) continue;
        const found = publicNoteOf(index, link.target);
        if (!found || sources.has(found.key)) continue;
        const embeddedSource = await vault.readPublicNote(found.key);
        if (embeddedSource === null) continue;
        sources.set(found.key, embeddedSource);
        next.push(embeddedSource);
      }
    }
    frontier = next;
  }
  return sources;
}

async function mediaFile(vault: PublicVault, index: PublicIndex, name: string, options: SiteOptions): Promise<Response> {
  const file = name.includes("/") ? undefined : index.media.files.get(slugKey(name));
  const type = file ? mediaTypeOf(file.name) : null;
  if (!file || type === null) return notFound(options);
  const bytes = await vault.readPublicMedia(file.key);
  if (bytes === null || bytes.byteLength > MAX_MEDIA_BYTES) return notFound(options);
  return new Response(bytes, {
    headers: {
      "Content-Type": type,
      "Content-Length": String(bytes.byteLength),
      // An SVG opened on its own is a document: the sandbox keeps any script in it from running.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "X-Content-Type-Options": "nosniff",
      ...cachePolicy(options),
    },
  });
}

function listPage(index: PublicIndex, options: SiteOptions): Response {
  const notes = [...index.set.notes.values()].sort((a, b) => {
    const left = index.updated.get(a.key) ?? -Infinity;
    const right = index.updated.get(b.key) ?? -Infinity;
    return right - left || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
  });
  const items = notes.map((note) => {
    const updated = index.updated.get(note.key);
    const time = typeof updated === "number" ? ` <time datetime="${new Date(updated).toISOString()}">${new Date(updated).toISOString().slice(0, 10)}</time>` : "";
    return `<li><a href="${escapeHtml(hrefOf(index, note.slug, options))}">${escapeHtml(displayName(note.slug))}</a>${time}</li>`;
  });
  const list = items.length ? `<ul class="notes">\n${items.join("\n")}\n</ul>` : "<p>No public notes yet.</p>";
  const withheld = options.preview ? problemList([...index.set.problems, ...index.media.problems]) : "";
  return page({ title: "Recent", body: `<h1>Recent</h1>\n${list}${withheld}`, status: 200 }, options);
}

function problemList(problems: Array<PublishProblem | MediaProblem>): string {
  if (problems.length === 0) return "";
  const code = (value: string) => `<code>${escapeHtml(value)}</code>`;
  const items = problems.map((problem) => {
    switch (problem.kind) {
      case "collision":
        return `<li>Same slug ${code(problem.key)}: ${problem.paths.map(code).join(", ")}</li>`;
      case "invalid-slug":
        return `<li>Unusable slug (${escapeHtml(problem.reason)}): ${code(problem.path)}</li>`;
      case "media-collision":
        return `<li>Same file name ${code(problem.key)}: ${problem.paths.map(code).join(", ")}</li>`;
      case "media-too-large":
        return `<li>File over ${MAX_MEDIA_BYTES / 1024 / 1024} MB (${(problem.size / 1024 / 1024).toFixed(1)} MB): ${code(problem.path)}</li>`;
    }
  });
  return `\n<h2>Withheld</h2>\n<p>These notes and files are meant to be public but are not published.</p>\n<ul>\n${items.join("\n")}\n</ul>`;
}

function hrefOf(index: PublicIndex, slug: string, options: SiteOptions): string {
  const top = index.set.topPage;
  return top && top.slug === slug ? options.basePath : `${options.basePath}${encodeURIComponent(slug)}`;
}

/** The `title` key when the note has one; otherwise `fallback`, or the note's name. */
function titleOf(note: PublicNote, frontmatter: Record<string, unknown>, fallback?: string): string {
  const title = frontmatter.title;
  return typeof title === "string" && title.trim() ? title.trim() : (fallback ?? displayName(note.slug));
}

function displayName(slug: string): string {
  return slug.replace(/_/g, " ");
}

function notFound(options: SiteOptions): Response {
  return page({ title: "Not found", body: "<h1>Not found</h1>\n<p>There is no page here.</p>", status: 404 }, options);
}

function redirect(location: string, options: SiteOptions): Response {
  // A preview redirect may stop being true once the note changes; a browser
  // would remember a 301.
  return new Response(null, { status: options.preview ? 302 : 301, headers: { Location: location, ...commonHeaders(options) } });
}

function page(content: { title: string; body: string; status: number }, options: SiteOptions): Response {
  const frame: PageFrame = { title: content.title, siteTitle: options.siteTitle, basePath: options.basePath };
  if (options.preview) frame.banner = "Preview: only you can see this. It shows what the public site would serve.";
  return new Response(htmlDocument(frame, content.body), {
    status: content.status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...commonHeaders(options) },
  });
}

function commonHeaders(options: SiteOptions): Record<string, string> {
  return {
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    ...cachePolicy(options),
  };
}

/**
 * Nothing may be shown from a cache without asking the site first: a note
 * that stopped being public must stop being served (ADR 0009). The preview
 * is not stored at all.
 */
function cachePolicy(options: SiteOptions): Record<string, string> {
  return options.preview ? { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } : { "Cache-Control": "no-cache" };
}
