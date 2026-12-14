import { describe, expect, it } from "vitest";
import { readFrontmatter } from "../src/index.js";

describe("readFrontmatter", () => {
  it("reads the YAML block at the top of a note", () => {
    expect(readFrontmatter("---\nvisibility: public\naliases: [Old Name]\n---\n# Title\n")).toEqual({
      visibility: "public",
      aliases: ["Old Name"],
    });
  });

  it("reads CRLF notes and a note that is only frontmatter", () => {
    expect(readFrontmatter("---\r\nvisibility: public\r\n---\r\nbody")).toEqual({ visibility: "public" });
    expect(readFrontmatter("---\nslug: a\n---")).toEqual({ slug: "a" });
  });

  it.each([
    ["no frontmatter", "# Title\n\nvisibility: public\n"],
    ["a block that is not at the top", "text\n---\nvisibility: public\n---\n"],
    ["YAML that does not parse", "---\nvisibility: [public\n---\n"],
    ["YAML that is not a mapping", "---\n- public\n---\n"],
    ["an unclosed block", "---\nvisibility: public\n"],
  ])("yields nothing for %s", (_label, source) => {
    expect(readFrontmatter(source)).toEqual({});
  });
});
