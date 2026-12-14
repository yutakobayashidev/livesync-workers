import { readFrontmatter, renderHtml } from "obsidian-markdown";
import { lookupSlug, slugOfLinkTarget, type PublicNote, type PublishProblem } from "publish-rules";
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

  let requested: string;
  try {
    requested = decodeURIComponent(path);
  } catch {
    return notFound(options);
  }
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

  const body = renderHtml(source, {
    resolveLink: (target) => {
      const slug = slugOfLinkTarget(target);
      const found = slug.ok ? lookupSlug(index.set, slug.slug) : null;
      if (!found) return null;
      return hrefOf(index, found.kind === "note" ? found.note.slug : found.slug, options);
    },
  });
  const title = titleOf(note, readFrontmatter(source), note === index.set.topPage ? options.siteTitle : undefined);
  return page({ title, body: `<article>\n${body}\n</article>`, status: 200 }, options);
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
  const withheld = options.preview ? problemList(index.set.problems) : "";
  return page({ title: "Recent", body: `<h1>Recent</h1>\n${list}${withheld}`, status: 200 }, options);
}

function problemList(problems: PublishProblem[]): string {
  if (problems.length === 0) return "";
  const items = problems.map((problem) =>
    problem.kind === "collision"
      ? `<li>Same slug <code>${escapeHtml(problem.key)}</code>: ${problem.paths.map((path) => `<code>${escapeHtml(path)}</code>`).join(", ")}</li>`
      : `<li>Unusable slug (${escapeHtml(problem.reason)}): <code>${escapeHtml(problem.path)}</code></li>`,
  );
  return `\n<h2>Withheld</h2>\n<p>These notes declare themselves public but are not published.</p>\n<ul>\n${items.join("\n")}\n</ul>`;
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
    ...(options.preview ? { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } : {}),
  };
}
