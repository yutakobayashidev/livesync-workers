import { describe, expect, it } from "vitest";
import { handleSiteRequest } from "public-site";
import { scanCache, scanningPublicVault } from "./public-vault.js";

function fakeVault(notes: Record<string, string>, files: Record<string, number[]> = {}) {
  const calls = { list: 0, read: 0, files: 0, file: [] as string[] };
  return {
    calls,
    async listNoteStats() {
      calls.list++;
      return Object.keys(notes).map((path, i) => ({ path, mtime: 1_000 * (i + 1), size: notes[path]!.length }));
    },
    async readNotes(paths: string[]) {
      calls.read++;
      return Object.fromEntries(paths.map((path) => [path, notes[path] ?? null]));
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

const PUBLIC = "---\nvisibility: public\n---\n";

describe("scanningPublicVault", () => {
  it("indexes public notes with their modification times", async () => {
    const vault = scanningPublicVault(fakeVault({ "a/Hello World.md": `${PUBLIC}hi`, "secret.md": "private" }));
    const { set, updated } = await vault.index();
    expect([...set.notes.keys()]).toEqual(["hello_world"]);
    expect(updated.get("hello_world")).toBe(1_000);
  });

  it("hands out the source of public notes only", async () => {
    const vault = scanningPublicVault(fakeVault({ "open.md": `${PUBLIC}body`, "secret.md": "private body" }));
    expect(await vault.readPublicNote("open")).toBe(`${PUBLIC}body`);
    expect(await vault.readPublicNote("secret")).toBeNull();
  });

  it("withholds notes whose slugs collide", async () => {
    const vault = scanningPublicVault(fakeVault({ "a/note.md": `${PUBLIC}a`, "b/Note.md": `${PUBLIC}b` }));
    expect((await vault.index()).set.problems).toHaveLength(1);
    expect(await vault.readPublicNote("note")).toBeNull();
  });

  it("skips files that cannot be published", async () => {
    const vault = scanningPublicVault(fakeVault({ ".obsidian/x.md": `${PUBLIC}x`, "image.png": "bytes" }));
    expect((await vault.index()).set.notes.size).toBe(0);
  });

  it("scans the vault once however often it is asked", async () => {
    const fake = fakeVault({ "open.md": `${PUBLIC}body` });
    const vault = scanningPublicVault(fake);
    await Promise.all([vault.index(), vault.readPublicNote("open"), vault.index()]);
    expect(fake.calls).toMatchObject({ list: 1, read: 1, files: 0 });
  });

  it("serves a page that never contains a private note", async () => {
    const vault = scanningPublicVault(
      fakeVault({ "open.md": `${PUBLIC}See [[secret]] and ![[secret]].`, "secret.md": "TOP-SECRET" }),
    );
    const response = await handleSiteRequest(vault, "open", { basePath: "/-/preview/", siteTitle: "t", preview: true });
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).not.toContain("TOP-SECRET");
    expect(html).not.toContain('href="/-/preview/secret"');
  });

  it("hands out the files public notes embed and no others", async () => {
    const fake = fakeVault(
      { "open.md": `${PUBLIC}![[pic.png]] ![[other.md]]`, "secret.md": "![[hidden.png]]" },
      { "img/pic.png": [1, 2], "img/hidden.png": [3], "img/unused.png": [4] },
    );
    const vault = scanningPublicVault(fake);
    expect([...(await vault.index()).media.files.keys()]).toEqual(["pic.png"]);
    expect(await vault.readPublicMedia("pic.png")).toEqual(new Uint8Array([1, 2]));
    expect(await vault.readPublicMedia("hidden.png")).toBeNull();
    expect(await vault.readPublicMedia("unused.png")).toBeNull();
    expect(fake.calls.file).toEqual(["img/pic.png"]);
  });
});

describe("scanCache", () => {
  it("scans again only after the vault changes", async () => {
    const fake = fakeVault({ "open.md": `${PUBLIC}body` });
    const cache = scanCache();
    await cache(7, fake).index();
    await cache(7, fake).readPublicNote("open");
    expect(fake.calls.list).toBe(1);
    await cache(8, fake).index();
    expect(fake.calls.list).toBe(2);
  });
});
