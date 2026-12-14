import { describe, expect, it } from "vitest";
import { lookupSlug, resolvePublicNotes, type NoteMeta } from "../src/index.js";

const pub = (path: string, extra: Record<string, unknown> = {}): NoteMeta => ({
  path,
  frontmatter: { visibility: "public", ...extra },
});
const priv = (path: string, extra: Record<string, unknown> = {}): NoteMeta => ({ path, frontmatter: extra });

describe("resolvePublicNotes", () => {
  it("publishes only notes that declare themselves public", () => {
    const set = resolvePublicNotes([pub("garden/visibility.md"), priv("diary.md")]);
    expect([...set.notes.keys()]).toEqual(["visibility"]);
    expect(set.notes.get("visibility")).toEqual({ path: "garden/visibility.md", slug: "visibility", key: "visibility" });
    expect(set.problems).toEqual([]);
  });

  it("never publishes a hidden path, whatever its frontmatter says", () => {
    const set = resolvePublicNotes([pub(".trash/secret.md")]);
    expect(set.notes.size).toBe(0);
    expect(set.problems).toEqual([]);
  });

  it("withholds every public note that shares a slug and reports the collision", () => {
    const set = resolvePublicNotes([pub("B/メモ.md"), pub("A/メモ.md"), pub("other.md")]);
    expect([...set.notes.keys()]).toEqual(["other"]);
    expect(set.problems).toEqual([{ kind: "collision", key: "メモ", paths: ["A/メモ.md", "B/メモ.md"] }]);
  });

  it("treats slugs that differ only in case as the same slug", () => {
    const set = resolvePublicNotes([pub("Note.md"), pub("x/note.md")]);
    expect(set.notes.size).toBe(0);
    expect(set.problems).toHaveLength(1);
  });

  it("lets a private note share a name with a public one", () => {
    const set = resolvePublicNotes([pub("A/メモ.md"), priv("B/メモ.md"), priv("C/メモ.md")]);
    expect(set.notes.get("メモ")?.path).toBe("A/メモ.md");
    expect(set.problems).toEqual([]);
  });

  it("resolves a collision when one note declares its own slug", () => {
    const set = resolvePublicNotes([pub("A/メモ.md"), pub("B/メモ.md", { slug: "会議メモ" })]);
    expect(set.notes.get("メモ")?.path).toBe("A/メモ.md");
    expect(set.notes.get("会議メモ")?.path).toBe("B/メモ.md");
    expect(set.problems).toEqual([]);
  });

  it("reports a public note whose slug cannot be used", () => {
    const set = resolvePublicNotes([pub("a.md", { slug: "x/y" })]);
    expect(set.notes.size).toBe(0);
    expect(set.problems).toEqual([{ kind: "invalid-slug", path: "a.md", reason: "has-slash" }]);
  });

  it("does not depend on the order of the notes", () => {
    const notes = [pub("B/メモ.md"), pub("A/メモ.md"), pub("z.md", { aliases: ["old"] }), priv("q.md")];
    expect(resolvePublicNotes(notes)).toEqual(resolvePublicNotes([...notes].reverse()));
  });
});

describe("aliases", () => {
  it("redirects an alias to its note", () => {
    const set = resolvePublicNotes([pub("new-name.md", { aliases: ["Old Name"] })]);
    expect(set.aliases.get("old_name")).toBe("new-name");
    expect(lookupSlug(set, "Old_Name")).toEqual({ kind: "redirect", slug: "new-name" });
  });

  it("never lets an alias take a slug from a note", () => {
    const set = resolvePublicNotes([pub("a.md", { aliases: ["b"] }), pub("b.md")]);
    expect(set.aliases.has("b")).toBe(false);
    expect(lookupSlug(set, "b")).toEqual({ kind: "note", note: set.notes.get("b") });
  });

  it("drops an alias that two notes claim", () => {
    const set = resolvePublicNotes([pub("a.md", { aliases: ["shared"] }), pub("b.md", { aliases: ["shared"] })]);
    expect(lookupSlug(set, "shared")).toBeNull();
  });

  it("ignores aliases of private and withheld notes", () => {
    const set = resolvePublicNotes([
      priv("a.md", { aliases: ["from-private"] }),
      pub("x/c.md", { aliases: ["from-collided"] }),
      pub("y/c.md"),
    ]);
    expect(set.aliases.size).toBe(0);
  });

  it("does not let an alias point at a slug that collided", () => {
    const set = resolvePublicNotes([pub("x/c.md"), pub("y/c.md"), pub("d.md", { aliases: ["c"] })]);
    expect(lookupSlug(set, "c")).toBeNull();
  });
});

describe("lookupSlug", () => {
  const set = resolvePublicNotes([pub("garden/Visibility.md"), priv("diary.md")]);

  it("finds a note by its slug", () => {
    expect(lookupSlug(set, "Visibility")).toEqual({ kind: "note", note: set.notes.get("visibility") });
  });

  it("redirects another case to the slug as written", () => {
    expect(lookupSlug(set, "visibility")).toEqual({ kind: "redirect", slug: "Visibility" });
  });

  it("finds nothing for a private note or an unknown name", () => {
    expect(lookupSlug(set, "diary")).toBeNull();
    expect(lookupSlug(set, "nothing")).toBeNull();
  });
});

describe("top page", () => {
  it("is the vault-root index.md when it is public", () => {
    expect(resolvePublicNotes([pub("index.md")]).topPage?.path).toBe("index.md");
  });

  it("is absent when index.md is private", () => {
    expect(resolvePublicNotes([priv("index.md"), pub("a.md")]).topPage).toBeNull();
  });

  it("is not an index.md in a folder", () => {
    const set = resolvePublicNotes([pub("garden/index.md")]);
    expect(set.topPage).toBeNull();
    expect(set.notes.get("index")?.path).toBe("garden/index.md");
  });

  it("is withheld with the others when a folder's index.md collides with it", () => {
    const set = resolvePublicNotes([pub("index.md"), pub("garden/index.md")]);
    expect(set.topPage).toBeNull();
    expect(set.problems).toEqual([{ kind: "collision", key: "index", paths: ["garden/index.md", "index.md"] }]);
  });
});
