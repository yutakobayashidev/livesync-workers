import { describe, expect, it } from "vitest";
import { aliasSlugs, noteName, slugKey, slugOfLinkTarget, slugOfNote, toSlug } from "../src/index.js";

describe("toSlug", () => {
  it("replaces whitespace with underscores and keeps case", () => {
    expect(toSlug("100% User Supported")).toEqual({ ok: true, slug: "100%_User_Supported" });
  });

  it("normalizes to NFC so decomposed kana match composed kana", () => {
    const decomposed = "\u30ab\u3099\u30fc\u30c6\u3099\u30f3";
    const composed = "\u30ac\u30fc\u30c7\u30f3";
    expect(decomposed).not.toBe(composed);
    expect(toSlug(decomposed)).toEqual({ ok: true, slug: composed });
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["garden/visibility", "has-slash"],
    ["a\\b", "has-slash"],
    ["-", "reserved"],
    [".well-known", "reserved"],
  ])("rejects %j as %s", (name, reason) => {
    expect(toSlug(name)).toEqual({ ok: false, reason });
  });

  it("allows a name that merely starts with a hyphen", () => {
    expect(toSlug("-draft")).toEqual({ ok: true, slug: "-draft" });
  });
});

describe("slugKey", () => {
  it("ignores case", () => {
    expect(slugKey("Visibility")).toBe(slugKey("visibility"));
  });
});

describe("slugOfNote", () => {
  it("drops the folders and the extension", () => {
    expect(noteName("garden/visibility.md")).toBe("visibility");
    expect(slugOfNote("garden/visibility.md", {})).toEqual({ ok: true, slug: "visibility" });
  });

  it("prefers the slug key over the file name", () => {
    expect(slugOfNote("B/メモ.md", { slug: "会議メモ" })).toEqual({ ok: true, slug: "会議メモ" });
  });

  it("accepts a numeric slug, which YAML reads as a number", () => {
    expect(slugOfNote("a.md", { slug: 2026 })).toEqual({ ok: true, slug: "2026" });
  });

  it("rejects an unusable slug instead of falling back to the file name", () => {
    expect(slugOfNote("a.md", { slug: "x/y" })).toEqual({ ok: false, reason: "has-slash" });
    expect(slugOfNote("a.md", { slug: ["x"] })).toEqual({ ok: false, reason: "not-a-string" });
  });
});

describe("aliasSlugs", () => {
  it("reads a list or a single string and drops unusable entries", () => {
    expect(aliasSlugs({ aliases: ["Old Name", "a/b", 3, ""] })).toEqual(["Old_Name"]);
    expect(aliasSlugs({ aliases: "Old Name" })).toEqual(["Old_Name"]);
    expect(aliasSlugs({})).toEqual([]);
  });
});

describe("slugOfLinkTarget", () => {
  it.each(["visibility", "garden/visibility", "garden/visibility.md", " visibility "])("reads %j as visibility", (target) => {
    expect(slugOfLinkTarget(target)).toEqual({ ok: true, slug: "visibility" });
  });

  it("rejects a target with no name", () => {
    expect(slugOfLinkTarget("garden/")).toEqual({ ok: false, reason: "empty" });
  });
});
