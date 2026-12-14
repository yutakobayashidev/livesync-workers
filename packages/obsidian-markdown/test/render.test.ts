import { describe, expect, it } from "vitest";
import { isSafeUrl, renderHtml } from "../src/index.js";

const known = (targets: Record<string, string>) => (target: string) => targets[target] ?? null;

describe("renderHtml", () => {
  it("renders Markdown and leaves the frontmatter out", () => {
    const html = renderHtml("---\nvisibility: public\n---\n# Title\n\nSome **bold** text.\n");
    expect(html).toBe("<h1>Title</h1>\n<p>Some <strong>bold</strong> text.</p>");
  });

  it("links a wikilink the resolver knows, with its alias and heading", () => {
    const html = renderHtml("[[garden/visibility#公開 範囲|the page]]\n", {
      resolveLink: known({ "garden/visibility": "/visibility" }),
    });
    expect(html).toBe(
      '<p><a class="wikilink" href="/visibility#%E5%85%AC%E9%96%8B%20%E7%AF%84%E5%9B%B2">the page</a></p>',
    );
  });

  it("writes a wikilink the resolver does not know as plain text", () => {
    const html = renderHtml("See [[secret diary]].\n", { resolveLink: () => null });
    expect(html).toBe('<p>See <span class="wikilink-unresolved">secret diary</span>.</p>');
    expect(html).not.toContain("<a");
  });

  it("writes every wikilink as text when no resolver is given", () => {
    expect(renderHtml("[[a]]\n")).not.toContain("<a");
  });

  it("shows an embed the resolver allows, reading the size", () => {
    const resolveEmbed = (target: string) => (target === "a.png" ? { kind: "image" as const, src: "/-/media/a.png" } : null);
    expect(renderHtml("![[a.png|300]]\n", { resolveEmbed })).toBe(
      '<p><img src="/-/media/a.png" alt="" loading="lazy" width="300"></p>',
    );
    expect(renderHtml("![[a.png|a chart]]\n", { resolveEmbed })).toContain('alt="a chart"');
  });

  it("shows nothing for an embed the resolver refuses", () => {
    const html = renderHtml("before ![[private note]] after\n", { resolveEmbed: () => null });
    expect(html).toBe("<p>before  after</p>");
  });

  it("renders highlights, tags and callouts", () => {
    expect(renderHtml("==hi== #tag\n")).toBe('<p><mark>hi</mark> <span class="tag">#tag</span></p>');
    expect(renderHtml("#tag\n", { resolveTag: (tag) => `/${tag}` })).toBe('<p><a class="tag" href="/tag">#tag</a></p>');
    expect(renderHtml("> [!warning] Careful\n> body\n")).toBe(
      '<blockquote class="callout" data-callout="warning"><p class="callout-title">Careful</p><p>body</p></blockquote>',
    );
  });

  it("drops Obsidian comments", () => {
    expect(renderHtml("visible %%hidden%% text\n")).toBe("<p>visible  text</p>");
  });

  it("drops raw HTML, so a note cannot run a script", () => {
    const html = renderHtml('<script>alert(1)</script>\n\ntext <img src=x onerror="alert(1)"> <b>bold</b>\n');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<b>");
  });

  it("removes URLs that could run code", () => {
    const html = renderHtml("[x](javascript:alert(1)) [y](https://example.com) ![z](data:text/html,x)\n");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:");
    expect(html).toContain('href="https://example.com"');
  });
});

describe("isSafeUrl", () => {
  it.each(["https://example.com", "http://example.com", "mailto:a@example.com", "/slug", "#heading", "page", "./a"])(
    "accepts %s",
    (url) => expect(isSafeUrl(url)).toBe(true),
  );

  it.each(["javascript:alert(1)", " JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x", "//evil.example"])(
    "rejects %s",
    (url) => expect(isSafeUrl(url)).toBe(false),
  );
});

describe("embedded notes", () => {
  const notes: Record<string, string> = {
    Other: "---\ntitle: T\n---\n# Top\n\nintro\n\n## Part\n\npart body\n\n### Deeper\n\ndeep\n\n## Next\n\nnext body\n",
    Loop: "loop start ![[Loop]] loop end\n",
    Inner: "inner ![[pic.png]]\n",
    Outer: "outer\n\n![[Inner]]\n",
  };
  const seen: Array<[string, string | null]> = [];
  const resolveEmbed = (target: string, within: string | null) => {
    seen.push([target, within]);
    if (target === "pic.png") return { kind: "image" as const, src: `/m/${within}/pic.png` };
    const source = notes[target];
    return source === undefined ? null : { kind: "note" as const, id: target, href: `/${target}`, title: target, source };
  };

  it("shows the embedded note as a block with a link to it", () => {
    const html = renderHtml("before\n\n![[Other]]\n\nafter\n", { resolveEmbed });
    expect(html).toContain('<div class="embed" data-embed="note"><p class="embed-title"><a href="/Other">Other</a></p>');
    expect(html).toContain("part body");
    expect(html).not.toContain("title: T");
    expect(html).not.toContain("<p><div");
  });

  it("shows only the section under the heading asked for", () => {
    const html = renderHtml("![[Other#part]]\n", { resolveEmbed });
    expect(html).toContain('href="/Other#part"');
    expect(html).toContain("part body");
    expect(html).toContain("deep");
    expect(html).not.toContain("intro");
    expect(html).not.toContain("next body");
  });

  it("shows only the link for a heading the note lacks and for a block reference", () => {
    for (const source of ["![[Other#Nowhere]]\n", "![[Other#^abc]]\n"]) {
      const html = renderHtml(source, { resolveEmbed });
      expect(html).toContain("embed-title");
      expect(html).not.toContain("intro");
    }
  });

  it("shows a note that embeds itself once", () => {
    const html = renderHtml("![[Loop]]\n", { resolveEmbed });
    expect(html.match(/loop start/g)).toHaveLength(1);
  });

  it("does not show the note being rendered inside itself", () => {
    const html = renderHtml("top ![[Loop]]\n", { id: "Loop", resolveEmbed });
    expect(html).toContain("embed-title");
    expect(html).not.toContain("loop start");
  });

  it("tells the resolver which embedded note an embed is written in", () => {
    seen.length = 0;
    const html = renderHtml("![[Outer]]\n", { resolveEmbed });
    expect(html).toContain('src="/m/Inner/pic.png"');
    expect(seen).toEqual([["Outer", null], ["Inner", "Outer"], ["pic.png", "Inner"]]);
  });

  it("does not run a script from an embedded note", () => {
    const html = renderHtml("![[X]]\n", {
      resolveEmbed: () => ({ kind: "note", id: "x", href: "/x", title: "<b>", source: "<script>alert(1)</script>\n\n[a](javascript:alert(1))\n" }),
    });
    expect(html).not.toContain("<script");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("&#x3C;b>");
  });
});

describe("Markdown images", () => {
  const resolveEmbed = (target: string) => (target === "img/b c.png" ? { kind: "image" as const, src: "/m/b%20c.png" } : null);

  it("shows an image from the vault through the resolver", () => {
    expect(renderHtml("![alt](img/b%20c.png)\n", { resolveEmbed })).toBe('<p><img src="/m/b%20c.png" alt="alt" loading="lazy"></p>');
  });

  it("shows nothing for an image the resolver refuses", () => {
    expect(renderHtml("x ![alt](secret.png) y\n", { resolveEmbed })).not.toContain("<img");
  });

  it("shows an image from elsewhere as written, when its URL is safe", () => {
    expect(renderHtml("![e](https://x.test/y.png)\n")).toContain('<img src="https://x.test/y.png" alt="e" loading="lazy">');
    expect(renderHtml("![e](javascript:alert(1))\n")).not.toContain("javascript:");
  });
});
