import { describe, expect, it } from "vitest";
import { isMediaPath, lookupMedia, MAX_MEDIA_BYTES, mediaTypeOf, resolvePublicMedia, type VaultFile } from "../src/index.js";

const files = (...paths: string[]): VaultFile[] => paths.map((path) => ({ path, size: 100 }));

describe("mediaTypeOf", () => {
  it.each([
    ["a.png", "image/png"],
    ["dir/Photo.JPG", "image/jpeg"],
    ["x.svg", "image/svg+xml"],
  ])("knows %s", (path, type) => expect(mediaTypeOf(path)).toBe(type));

  it.each(["note.md", "paper.pdf", "script.js", "page.html", "noext", ".png"])("refuses %s", (path) => {
    expect(mediaTypeOf(path)).toBeNull();
  });
});

describe("isMediaPath", () => {
  it("refuses files in dot-folders", () => {
    expect(isMediaPath("img/a.png")).toBe(true);
    expect(isMediaPath(".obsidian/icon.png")).toBe(false);
    expect(isMediaPath("img/.trash/a.png")).toBe(false);
  });
});

describe("resolvePublicMedia", () => {
  it("publishes only files a public note embeds", () => {
    const set = resolvePublicMedia([{ from: "note.md", target: "a.png" }], files("img/a.png", "img/unused.png"));
    expect([...set.files.values()]).toEqual([{ path: "img/a.png", name: "a.png", key: "a.png" }]);
    expect(set.problems).toEqual([]);
  });

  it("publishes nothing that is not an image", () => {
    const set = resolvePublicMedia([{ from: "n.md", target: "secret.md" }, { from: "n.md", target: "doc.pdf" }], files("secret.md", "doc.pdf"));
    expect(set.files.size).toBe(0);
  });

  it("finds a file by vault path, by path beside the note, and by name", () => {
    const vault = files("img/a.png", "notes/img/b.png", "deep/er/c.png");
    const set = resolvePublicMedia(
      [
        { from: "notes/n.md", target: "img/a.png" },
        { from: "notes/n.md", target: "./img/b.png" },
        { from: "notes/n.md", target: "../deep/er/c.png" },
        { from: "notes/n.md", target: "C.PNG" },
        { from: "notes/n.md", target: "er/c.png" },
      ],
      vault,
    );
    expect(lookupMedia(set, "notes/n.md", "img/a.png")?.path).toBe("img/a.png");
    expect(lookupMedia(set, "notes/n.md", "./img/b.png")?.path).toBe("notes/img/b.png");
    expect(lookupMedia(set, "notes/n.md", "../deep/er/c.png")?.path).toBe("deep/er/c.png");
    expect(lookupMedia(set, "notes/n.md", "C.PNG")?.path).toBe("deep/er/c.png");
    expect(lookupMedia(set, "notes/n.md", "er/c.png")?.path).toBe("deep/er/c.png");
  });

  it("prefers the path from the vault root over the one beside the note", () => {
    const set = resolvePublicMedia([{ from: "notes/n.md", target: "img/a.png" }], files("img/a.png", "notes/img/a.png"));
    expect(lookupMedia(set, "notes/n.md", "img/a.png")?.path).toBe("img/a.png");
  });

  it("resolves a bare name several files share to none of them", () => {
    const set = resolvePublicMedia([{ from: "n.md", target: "cover.png" }], files("a/cover.png", "b/cover.png"));
    expect(lookupMedia(set, "n.md", "cover.png")).toBeNull();
    expect(set.files.size).toBe(0);
  });

  it("does not follow a path out of the vault or an unknown file", () => {
    const set = resolvePublicMedia(
      [{ from: "n.md", target: "../../etc/a.png" }, { from: "n.md", target: "missing.png" }, { from: "n.md", target: "" }],
      files("a.png"),
    );
    expect(set.files.size).toBe(0);
  });

  it("withholds embedded files that share a name and reports them", () => {
    const set = resolvePublicMedia(
      [{ from: "n.md", target: "a/cover.png" }, { from: "m.md", target: "b/Cover.png" }, { from: "m.md", target: "ok.png" }],
      files("a/cover.png", "b/Cover.png", "ok.png"),
    );
    expect([...set.files.keys()]).toEqual(["ok.png"]);
    expect(set.problems).toEqual([{ kind: "media-collision", key: "cover.png", paths: ["a/cover.png", "b/Cover.png"] }]);
    expect(lookupMedia(set, "n.md", "a/cover.png")).toBeNull();
  });

  it("does not let an unembedded file with the same name cause a collision", () => {
    const set = resolvePublicMedia([{ from: "n.md", target: "a/cover.png" }], files("a/cover.png", "b/cover.png"));
    expect(lookupMedia(set, "n.md", "a/cover.png")?.path).toBe("a/cover.png");
  });

  it("withholds a file over the size limit and reports it", () => {
    const set = resolvePublicMedia(
      [{ from: "n.md", target: "big.png" }, { from: "n.md", target: "unknown.png" }],
      [{ path: "big.png", size: MAX_MEDIA_BYTES + 1 }, { path: "unknown.png", size: null }],
    );
    expect([...set.files.keys()]).toEqual(["unknown.png"]);
    expect(set.problems).toEqual([{ kind: "media-too-large", path: "big.png", size: MAX_MEDIA_BYTES + 1 }]);
  });

  it("answers by the note that embeds: a target is not public for a note that did not embed it", () => {
    const set = resolvePublicMedia([{ from: "n.md", target: "a.png" }], files("a.png"));
    expect(lookupMedia(set, "other.md", "a.png")).toBeNull();
  });

  it("does not depend on the order of its input", () => {
    const refs = [{ from: "n.md", target: "a/x.png" }, { from: "n.md", target: "b/x.png" }, { from: "n.md", target: "y.png" }];
    const vault = files("a/x.png", "b/x.png", "y.png");
    expect(resolvePublicMedia([...refs].reverse(), [...vault].reverse())).toEqual(resolvePublicMedia(refs, vault));
  });
});
