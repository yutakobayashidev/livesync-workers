import { describe, expect, it } from "vitest";
import { isPublishablePath, visibilityOf } from "../src/index.js";

describe("visibilityOf", () => {
  it("publishes only the exact string public", () => {
    expect(visibilityOf({ visibility: "public" })).toBe("public");
  });

  it.each([
    ["a missing key", {}],
    ["private", { visibility: "private" }],
    ["a value another tool defines", { visibility: "unlisted" }],
    ["a typo", { visibility: "pubic" }],
    ["another case", { visibility: "Public" }],
    ["a boolean", { visibility: true }],
    ["an object", { visibility: { type: "public" } }],
    ["Obsidian Publish's key", { publish: true }],
    ["Jekyll's key", { published: true }],
  ])("treats %s as private", (_label, frontmatter) => {
    expect(visibilityOf(frontmatter)).toBe("private");
  });
});

describe("isPublishablePath", () => {
  it.each(["note.md", "garden/visibility.md", "Daily/2026-12-14.MD"])("accepts %s", (path) => {
    expect(isPublishablePath(path)).toBe(true);
  });

  it.each([
    ".obsidian/workspace.md",
    ".trash/old.md",
    "notes/.hidden.md",
    "notes/.drafts/a.md",
    "image.png",
    "board.canvas",
  ])("rejects %s", (path) => {
    expect(isPublishablePath(path)).toBe(false);
  });
});
