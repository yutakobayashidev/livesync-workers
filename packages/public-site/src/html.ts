export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Nothing a note contains may run a script or load from elsewhere (ADR 0006).
 * Images may come from the site itself and from https; styles are the page's
 * own inline sheet.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "img-src 'self' https: data:",
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const STYLE = `:root{color-scheme:light dark}body{max-width:44rem;margin:2rem auto;padding:0 1rem;font-family:system-ui,-apple-system,"Segoe UI","Noto Sans CJK JP",sans-serif;line-height:1.7;overflow-wrap:break-word;line-break:strict}header{display:flex;gap:1rem;align-items:baseline;margin-bottom:2rem}header .site{font-weight:600}.banner{padding:.5rem .75rem;border:1px solid;border-radius:.25rem;margin-bottom:1.5rem;font-size:.9rem}img{max-width:100%;height:auto}pre{overflow:auto;padding:1rem;border:1px solid;border-radius:.25rem}table{border-collapse:collapse}th,td{border:1px solid;padding:.25rem .5rem}blockquote{margin:1.5rem 0;padding:.25rem 0 .25rem 1rem;border-left:3px solid}.callout-title{font-weight:600;margin:0}.embed{margin:1.5rem 0;padding:.25rem 1rem;border:1px solid;border-radius:.25rem}.embed-title{font-size:.85rem;margin:.5rem 0}.related{margin-top:3rem;padding-top:1rem;border-top:1px solid}.related h2{font-size:1rem}.related h3{font-size:.9rem;margin:1rem 0 .25rem}.wikilink-unresolved{text-decoration:underline dotted}.tag{font-size:.9em}mark{padding:0 .1em}ul.notes{padding-left:1.25rem}time{font-size:.85rem;opacity:.75}`;

export type PageFrame = {
  title: string;
  siteTitle: string;
  basePath: string;
  /** Shown above the content when the site is not the public one. */
  banner?: string;
};

/** A whole HTML document around a fragment that is already safe HTML. */
export function htmlDocument(frame: PageFrame, body: string): string {
  const title = frame.title === frame.siteTitle ? frame.siteTitle : `${frame.title} — ${frame.siteTitle}`;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<header><a class="site" href="${escapeHtml(frame.basePath)}">${escapeHtml(frame.siteTitle)}</a><a href="${escapeHtml(frame.basePath)}-/recent">Recent</a></header>
${frame.banner ? `<p class="banner">${escapeHtml(frame.banner)}</p>\n` : ""}<main>
${body}
</main>
</body>
</html>`;
}
