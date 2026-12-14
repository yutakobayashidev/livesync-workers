import { describe, expect, it } from "vitest";
import { handleSiteRequest } from "public-site";
import { IndexNotReady, indexedPublicVaults, StaleIndex } from "./public-vault.js";
import { describeNote, type IndexedNote, type PublishRead, type PublishSnapshot } from "./publish-index.js";

const PUBLIC = "---\nvisibility: public\n---\n";

/** A vault object's side of the conversation, with the index already built from `notes`. */
function fakeVault(notes: Record<string, string>, files: Record<string, number[]> = {}) {
  const state = { stamp: "1.1.1", ready: true, stale: false };
  const calls = { index: [] as unknown[], read: [] as string[][], files: 0, file: [] as string[] };
  const indexed = (): IndexedNote[] =>
    Object.entries(notes).flatMap(([path, content], i) => {
      const described = describeNote(path, content);
      if (!described) return [];
      const embeds = described.links.filter((link) => link.kind === "embed").map((link) => link.target);
      const links = described.links.filter((link) => link.kind === "link").map((link) => ({ target: link.target, hidden: link.aliased === true }));
      return [{ path, frontmatter: described.frontmatter, mtime: 1_000 * (i + 1), embeds, links }];
    });
  return {
    state,
    calls,
    async hostOp<T>(op: string, payload: Record<string, unknown> = {}): Promise<T> {
      if (op === "publish.index") {
        calls.index.push(payload.known);
        const snapshot: PublishSnapshot = { stamp: state.stamp, ready: state.ready };
        if (state.ready && payload.known !== state.stamp) snapshot.notes = indexed();
        return snapshot as T;
      }
      const paths = payload.paths as string[];
      calls.read.push(paths);
      const known = new Set(indexed().map((note) => note.path));
      const read: PublishRead =
        state.stale || payload.stamp !== state.stamp
          ? { stale: true }
          : { stale: false, contents: Object.fromEntries(paths.map((path) => [path, known.has(path) ? notes[path]! : null])) };
      return read as T;
    },
    async listFileStats() {
      calls.files++;
      return [...Object.keys(notes), ...Object.keys(files)].map((path) => ({ path, mtime: 1, size: files[path]?.length ?? 1 }));
    },
    async readFile(path: string) {
      calls.file.push(path);
      return files[path] ? new Uint8Array(files[path]) : null;
    },
  };
}

describe("describeNote", () => {
  it("keeps nothing of a note that does not declare itself public", () => {
    expect(describeNote("a.md", "---\nvisibility: private\n---\n[[b]]")).toBeNull();
    expect(describeNote("a.md", "no frontmatter")).toBeNull();
    expect(describeNote(".obsidian/a.md", `${PUBLIC}x`)).toBeNull();
  });

  it("keeps only the frontmatter keys the publish rules read", () => {
    const described = describeNote("a.md", "---\nvisibility: public\nslug: s\naliases: [x]\nsecret: 1\ntitle: T\n---\n[[b]] ![[c.png]] #t");
    expect(described?.frontmatter).toEqual({ visibility: "public", slug: "s", aliases: ["x"] });
    expect(described?.links).toEqual([
      { kind: "link", target: "b" },
      { kind: "embed", target: "c.png" },
      { kind: "tag", target: "t" },
    ]);
  });
});

describe("indexedPublicVaults", () => {
  it("resolves the public notes from the index", async () => {
    const vault = await indexedPublicVaults()(fakeVault({ "a/Hello World.md": `${PUBLIC}hi`, "secret.md": "private" }));
    const { set, updated } = await vault.index();
    expect([...set.notes.keys()]).toEqual(["hello_world"]);
    expect(updated.get("hello_world")).toBe(1_000);
  });

  it("reads a note through the index, and nothing the index does not hold", async () => {
    const fake = fakeVault({ "open.md": `${PUBLIC}body`, "secret.md": "private body" });
    const vault = await indexedPublicVaults()(fake);
    expect(await vault.readPublicNote("open")).toBe(`${PUBLIC}body`);
    expect(await vault.readPublicNote("secret")).toBeNull();
    expect(fake.calls.read).toEqual([["open.md"]]);
  });

  it("withholds notes whose slugs collide, and their images", async () => {
    const fake = fakeVault({ "a/note.md": `${PUBLIC}![[x.png]]`, "b/Note.md": `${PUBLIC}b` }, { "x.png": [1] });
    const vault = await indexedPublicVaults()(fake);
    expect((await vault.index()).set.problems).toHaveLength(1);
    expect(await vault.readPublicNote("note")).toBeNull();
    expect(await vault.readPublicMedia("x.png")).toBeNull();
    expect(fake.calls.files).toBe(0);
  });

  it("hands out the files public notes embed and no others", async () => {
    const fake = fakeVault(
      { "open.md": `${PUBLIC}![[pic.png]] ![[other.md]]`, "secret.md": "![[hidden.png]]" },
      { "img/pic.png": [1, 2], "img/hidden.png": [3], "img/unused.png": [4] },
    );
    const vault = await indexedPublicVaults()(fake);
    expect([...(await vault.index()).media.files.keys()]).toEqual(["pic.png"]);
    expect(await vault.readPublicMedia("pic.png")).toEqual(new Uint8Array([1, 2]));
    expect(await vault.readPublicMedia("hidden.png")).toBeNull();
    expect(fake.calls.file).toEqual(["img/pic.png"]);
  });

  it("relates notes through their links, never through a withheld or private note", async () => {
    const fake = fakeVault({
      "a.md": `${PUBLIC}[[b]] [[Topic]] ![[c]]`,
      "b.md": `${PUBLIC}[[Topic]]`,
      "c.md": `${PUBLIC}c`,
      "secret.md": "[[b]] [[Topic]]",
      "x/twin.md": `${PUBLIC}[[b]]`,
      "y/twin.md": `${PUBLIC}[[b]]`,
    });
    const { graph } = await (await indexedPublicVaults()(fake)).index();
    expect(graph.incoming.get("n:b")).toEqual(["a"]);
    expect(graph.incoming.get("n:c")).toEqual(["a"]);
    expect(graph.incoming.get("g:topic")).toEqual(["a", "b"]);
  });

  it("keeps the resolved index while the vault object reports the same stamp", async () => {
    const fake = fakeVault({ "open.md": `${PUBLIC}![[pic.png]]` }, { "pic.png": [1] });
    const vaults = indexedPublicVaults();
    const first = await (await vaults(fake)).index();
    const second = await (await vaults(fake)).index();
    expect(second).toBe(first);
    expect(fake.calls.index).toEqual([undefined, "1.1.1"]);
    expect(fake.calls.files).toBe(1);

    fake.state.stamp = "1.2.2";
    expect(await (await vaults(fake)).index()).not.toBe(first);
  });

  it("refuses to serve while the index is not ready", async () => {
    const fake = fakeVault({ "open.md": `${PUBLIC}body` });
    fake.state.ready = false;
    await expect(indexedPublicVaults()(fake)).rejects.toBeInstanceOf(IndexNotReady);
    expect(fake.calls.index).toHaveLength(4);
  });

  it("refuses a note read once the vault has moved on", async () => {
    const fake = fakeVault({ "open.md": `${PUBLIC}body` });
    const vault = await indexedPublicVaults()(fake);
    fake.state.stamp = "1.2.2";
    await expect(vault.readPublicNote("open")).rejects.toBeInstanceOf(StaleIndex);
  });

  it("serves a page that never contains a private note", async () => {
    const fake = fakeVault({ "open.md": `${PUBLIC}See [[secret]] and ![[secret]].`, "secret.md": "TOP-SECRET" });
    const response = await handleSiteRequest(await indexedPublicVaults()(fake), "open", { basePath: "/-/preview/", siteTitle: "t", preview: true });
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).not.toContain("TOP-SECRET");
    expect(html).not.toContain('href="/-/preview/secret"');
  });
});
