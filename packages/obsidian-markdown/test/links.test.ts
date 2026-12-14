import { describe, expect, it } from "vitest";
import { extractLinks } from "../src/index.js";

describe("extractLinks", () => {
  it("collects links, embeds and tags as written", () => {
    const source = "A [[note|label]], [[garden/visibility#heading]], ![[image.png|300]] and #tag/sub.\n";
    expect(extractLinks(source)).toEqual([
      { kind: "link", target: "note", aliased: true },
      { kind: "link", target: "garden/visibility" },
      { kind: "embed", target: "image.png" },
      { kind: "tag", target: "tag/sub" },
    ]);
  });

  it("reads tags from the frontmatter too", () => {
    expect(extractLinks("---\ntags: [a, '#b']\n---\nbody #a\n")).toEqual([
      { kind: "tag", target: "a" },
      { kind: "tag", target: "b" },
    ]);
  });

  it("lists a target once however often it is linked", () => {
    expect(extractLinks("[[a]] [[a|again]] [[a#part]]\n")).toEqual([{ kind: "link", target: "a" }]);
  });

  it("keeps a link and an embed of the same target apart", () => {
    expect(extractLinks("[[a]] ![[a]]\n")).toEqual([
      { kind: "link", target: "a" },
      { kind: "embed", target: "a" },
    ]);
  });

  it("finds links inside callouts and lists", () => {
    expect(extractLinks("> [!note] Title\n> body [[in-callout]]\n\n- item [[in-list]]\n")).toEqual([
      { kind: "link", target: "in-callout" },
      { kind: "link", target: "in-list" },
    ]);
  });

  it("ignores code, comments and links to the note's own headings", () => {
    const source = "```\n[[in-code]] #in-code\n```\n\n`[[inline-code]]` %%[[in-comment]]%% [[#own-heading]]\n";
    expect(extractLinks(source)).toEqual([]);
  });

  it("counts a Markdown image from the vault as an embed, and one from elsewhere as nothing", () => {
    expect(extractLinks("![a](img/b%20c.png?x=1) ![e](https://x.test/y.png)\n")).toEqual([{ kind: "embed", target: "img/b c.png" }]);
  });

  it("marks a link whose target the reader never sees", () => {
    expect(extractLinks("[[Plan|the plan]] [[Shown|label]] [[Shown]] [[Same|Same]]\n")).toEqual([
      { kind: "link", target: "Plan", aliased: true },
      { kind: "link", target: "Shown" },
      { kind: "link", target: "Same" },
    ]);
  });
});
