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
