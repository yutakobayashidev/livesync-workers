import { describe, expect, it } from "vitest";
import { relatedNotes, resolveLinkGraph, resolvePublicNotes, type LinkReference } from "../src/index.js";

const pub = { visibility: "public" };
const setOf = (notes: Record<string, Record<string, unknown>>) =>
  resolvePublicNotes(Object.entries(notes).map(([path, frontmatter]) => ({ path, frontmatter })));
const link = (from: string, target: string, hidden = false): LinkReference => ({ from, target, ...(hidden ? { hidden } : {}) });

describe("backlinks", () => {
  it("lists the public notes that link to a note", () => {
    const set = setOf({ "a.md": pub, "b.md": pub, "c.md": pub });
    const graph = resolveLinkGraph(set, [link("b.md", "a"), link("c.md", "dir/A.md"), link("a.md", "b")]);
    expect(relatedNotes(graph, "a").backlinks).toEqual(["b", "c"]);
    expect(relatedNotes(graph, "b").backlinks).toEqual(["a"]);
    expect(relatedNotes(graph, "c").backlinks).toEqual([]);
  });

  it("follows an alias to the note, and ignores a note's link to itself", () => {
    const set = setOf({ "New.md": { ...pub, aliases: ["Old"] }, "b.md": pub });
    const graph = resolveLinkGraph(set, [link("b.md", "Old"), link("New.md", "New"), link("New.md", "Old")]);
    expect(relatedNotes(graph, "new").backlinks).toEqual(["b"]);
  });

  it("counts a note once however often it links", () => {
    const set = setOf({ "a.md": pub, "b.md": pub });
    const graph = resolveLinkGraph(set, [link("b.md", "a"), link("b.md", "A"), link("b.md", "x/a.md", true)]);
    expect(relatedNotes(graph, "a").backlinks).toEqual(["b"]);
  });

  it("ignores links written in notes that are not published", () => {
    const set = setOf({ "a.md": pub, "private.md": {}, "x/twin.md": pub, "y/twin.md": pub });
    const graph = resolveLinkGraph(set, [link("private.md", "a"), link("x/twin.md", "a"), link("gone.md", "a")]);
    expect(relatedNotes(graph, "a").backlinks).toEqual([]);
  });

  it("ignores embedded images and targets that name nothing", () => {
    const set = setOf({ "a.md": pub, "b.md": pub });
    const graph = resolveLinkGraph(set, [link("a.md", "pic.png"), link("b.md", "pic.png"), link("a.md", "dir/"), link("b.md", "dir/")]);
    expect(relatedNotes(graph, "a").twoHop).toEqual([]);
  });
});

describe("two-hop links", () => {
  it("groups the notes that share a link to a public note", () => {
    const set = setOf({ "a.md": pub, "b.md": pub, "c.md": pub, "hub.md": pub });
    const graph = resolveLinkGraph(set, [link("a.md", "hub"), link("b.md", "hub"), link("c.md", "hub")]);
    expect(relatedNotes(graph, "a").twoHop).toEqual([{ via: { kind: "note", key: "hub" }, notes: ["b", "c"] }]);
  });

  it("leaves out a joint nobody else links to", () => {
    const set = setOf({ "a.md": pub, "hub.md": pub });
    expect(relatedNotes(resolveLinkGraph(set, [link("a.md", "hub")]), "a").twoHop).toEqual([]);
  });

  it("joins notes through a target that is not a public note", () => {
    const set = setOf({ "a.md": pub, "b.md": pub });
    const graph = resolveLinkGraph(set, [link("a.md", "Some Topic"), link("b.md", "some topic")]);
    expect(relatedNotes(graph, "a").twoHop).toEqual([{ via: { kind: "ghost", key: "some_topic", name: "Some_Topic" }, notes: ["b"] }]);
  });

  it("treats a private note exactly like a note that does not exist", () => {
    const refs = [link("a.md", "Topic"), link("b.md", "Topic")];
    const missing = resolveLinkGraph(setOf({ "a.md": pub, "b.md": pub }), refs);
    const exists = resolveLinkGraph(setOf({ "a.md": pub, "b.md": pub, "Topic.md": { visibility: "private" } }), refs);
    expect(exists).toEqual(missing);
  });

  it("keeps a target out of the graph when every note hides its name", () => {
    const set = setOf({ "a.md": pub, "b.md": pub, "c.md": pub });
    const hidden = resolveLinkGraph(set, [link("a.md", "Secret Plan", true), link("b.md", "Secret Plan", true)]);
    expect(relatedNotes(hidden, "a").twoHop).toEqual([]);
    expect(JSON.stringify([...hidden.outgoing, ...hidden.incoming])).not.toMatch(/secret/i);

    // Once one note shows the name, it is public, and the hidden links count too.
    const shown = resolveLinkGraph(set, [link("a.md", "Secret Plan", true), link("b.md", "Secret Plan", true), link("c.md", "Secret Plan")]);
    expect(relatedNotes(shown, "a").twoHop).toEqual([{ via: { kind: "ghost", key: "secret_plan", name: "Secret_Plan" }, notes: ["b", "c"] }]);
  });

  it("does not depend on the order of its input", () => {
    const set = setOf({ "a.md": pub, "b.md": pub, "c.md": pub });
    const refs = [link("a.md", "T"), link("b.md", "t"), link("c.md", "a"), link("b.md", "a"), link("c.md", "T", true)];
    expect(resolveLinkGraph(set, [...refs].reverse())).toEqual(resolveLinkGraph(set, refs));
  });
});
