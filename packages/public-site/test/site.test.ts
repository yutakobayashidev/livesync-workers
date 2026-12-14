import { readFrontmatter } from "obsidian-markdown";
import { extractLinks } from "obsidian-markdown";
import { MAX_MEDIA_BYTES, resolveLinkGraph, resolvePublicMedia, resolvePublicNotes } from "publish-rules";
import { describe, expect, it } from "vitest";
import { handleSiteRequest, type PublicVault, type SiteOptions } from "../src/index.js";

const PUBLIC = "---\nvisibility: public\n---\n";

/** A vault holding `notes` (path to source) and `files` (path to bytes); mtimes follow the order given. */
function vaultOf(notes: Record<string, string>, files: Record<string, Uint8Array<ArrayBuffer>> = {}): PublicVault {
  const set = resolvePublicNotes(Object.entries(notes).map(([path, source]) => ({ path, frontmatter: readFrontmatter(source) })));
  const paths = Object.keys(notes);
  const updated = new Map([...set.notes.values()].map((note) => [note.key, Date.UTC(2026, 0, 1 + paths.indexOf(note.path))]));
  const references = [...set.notes.values()].flatMap((note) =>
    extractLinks(notes[note.path]!).filter((link) => link.kind === "embed").map((link) => ({ from: note.path, target: link.target })),
  );
  const media = resolvePublicMedia(references, Object.entries(files).map(([path, bytes]) => ({ path, size: bytes.byteLength })));
  const graph = resolveLinkGraph(
    set,
    Object.entries(notes).flatMap(([path, source]) =>
      extractLinks(source)
        .filter((link) => link.kind !== "tag")
        .map((link) => ({ from: path, target: link.target, hidden: link.kind === "embed" || link.aliased === true })),
    ),
  );
  return {
    index: async () => ({ set, updated, media, graph }),
    readPublicNote: async (key) => {
      const note = set.notes.get(key);
      return note ? notes[note.path]! : null;
    },
    readPublicMedia: async (key) => {
      const file = media.files.get(key);
      return file ? files[file.path]! : null;
    },
  };
}

const bytes = (...values: number[]) => new Uint8Array(values);

const site: SiteOptions = { basePath: "/", siteTitle: "Garden" };
const preview: SiteOptions = { basePath: "/-/preview/", siteTitle: "Garden", preview: true };

describe("note pages", () => {
  it("renders a public note at its slug", async () => {
    const response = await handleSiteRequest(vaultOf({ "garden/Hello World.md": `${PUBLIC}# Hi\n\nbody text` }), "Hello_World", site);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    const html = await response.text();
    expect(html).toContain("body text");
    expect(html).toContain("<title>Hello World — Garden</title>");
  });

  it("reads a percent-encoded slug", async () => {
    const vault = vaultOf({ "日本語 ノート.md": `${PUBLIC}本文` });
    const response = await handleSiteRequest(vault, encodeURIComponent("日本語_ノート"), site);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("本文");
  });

  it("sends a slug written in another case to the note's own URL", async () => {
    const response = await handleSiteRequest(vaultOf({ "日本語 Note.md": `${PUBLIC}x` }), encodeURIComponent("日本語_note"), site);
    expect(response.status).toBe(301);
    expect(response.headers.get("Location")).toBe(`/${encodeURIComponent("日本語_Note")}`);
  });

  it("uses the title from the frontmatter and escapes it", async () => {
    const vault = vaultOf({ "a.md": `---\nvisibility: public\ntitle: "<b>T</b>"\n---\nx` });
    const html = await (await handleSiteRequest(vault, "a", site)).text();
    expect(html).toContain("<title>&lt;b&gt;T&lt;/b&gt; — Garden</title>");
  });

  it("answers 404 for a private note, a missing note, a nested path and a broken encoding", async () => {
    const vault = vaultOf({ "open.md": `${PUBLIC}x`, "secret.md": "SECRET" });
    for (const path of ["secret", "nothing", "a/open", "open%2Fx", "%E0%A4%A"]) {
      const response = await handleSiteRequest(vault, path, site);
      expect(response.status, path).toBe(404);
      expect(await response.text()).not.toContain("SECRET");
    }
  });

  it("links to public notes and leaves links to private ones unresolved", async () => {
    const vault = vaultOf({
      "open.md": `${PUBLIC}[[dir/Other Note.md|other]] [[secret]] [[missing]]`,
      "dir/Other Note.md": `${PUBLIC}y`,
      "secret.md": "SECRET",
    });
    const html = await (await handleSiteRequest(vault, "open", preview)).text();
    expect(html).toContain('href="/-/preview/Other_Note"');
    expect(html).not.toContain('href="/-/preview/secret"');
    expect(html).not.toContain('href="/-/preview/missing"');
    expect(html.match(/wikilink-unresolved/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("does not show an embedded note or run a script from a note", async () => {
    const vault = vaultOf({ "open.md": `${PUBLIC}![[secret]]\n\n<script>alert(1)</script>`, "secret.md": "SECRET" });
    const html = await (await handleSiteRequest(vault, "open", site)).text();
    expect(html).not.toContain("SECRET");
    expect(html).not.toContain("<script");
  });

  it("redirects an alias to the note", async () => {
    const vault = vaultOf({ "New Name.md": `---\nvisibility: public\naliases: [Old Name]\n---\nx` });
    const permanent = await handleSiteRequest(vault, "old_name", site);
    expect(permanent.status).toBe(301);
    expect(permanent.headers.get("Location")).toBe("/New_Name");
    const temporary = await handleSiteRequest(vault, "Old_Name", preview);
    expect(temporary.status).toBe(302);
    expect(temporary.headers.get("Location")).toBe("/-/preview/New_Name");
  });
});

describe("top page", () => {
  it("shows the index note when it is public and sends /index to it", async () => {
    const vault = vaultOf({ "index.md": `${PUBLIC}welcome [[index]]`, "a.md": `${PUBLIC}x` });
    const top = await handleSiteRequest(vault, "", site);
    const html = await top.text();
    expect(html).toContain("welcome");
    expect(html).toContain('<a class="wikilink" href="/">');
    expect(html).toContain("<title>Garden</title>");
    const slug = await handleSiteRequest(vault, "index", site);
    expect(slug.status).toBe(301);
    expect(slug.headers.get("Location")).toBe("/");
  });

  it("lists recent notes, newest first, when there is no public index note", async () => {
    const vault = vaultOf({ "index.md": "private", "old.md": `${PUBLIC}x`, "new.md": `${PUBLIC}y` });
    const html = await (await handleSiteRequest(vault, "", site)).text();
    expect(html.indexOf('href="/new"')).toBeGreaterThan(-1);
    expect(html.indexOf('href="/new"')).toBeLessThan(html.indexOf('href="/old"'));
    expect(html).toContain("2026-01-03");
  });

  it("always lists notes at -/recent", async () => {
    const vault = vaultOf({ "index.md": `${PUBLIC}welcome`, "a.md": `${PUBLIC}x` });
    const html = await (await handleSiteRequest(vault, "-/recent", site)).text();
    expect(html).toContain('href="/a"');
    expect(html).not.toContain("welcome");
  });

  it("says so when nothing is public", async () => {
    expect(await (await handleSiteRequest(vaultOf({ "a.md": "x" }), "", site)).text()).toContain("No public notes yet.");
  });
});

describe("withheld notes", () => {
  const vault = vaultOf({ "a/Note.md": `${PUBLIC}x`, "b/note.md": `${PUBLIC}y`, "c.md": `---\nvisibility: public\nslug: a/b\n---\nz` });

  it("are listed in the preview", async () => {
    const html = await (await handleSiteRequest(vault, "", preview)).text();
    expect(html).toContain("Withheld");
    expect(html).toContain("<code>a/Note.md</code>");
    expect(html).toContain("<code>c.md</code>");
  });

  it("are not named on the public site", async () => {
    const html = await (await handleSiteRequest(vault, "", site)).text();
    expect(html).not.toContain("Withheld");
    expect(html).not.toContain("a/Note.md");
  });
});

describe("response headers", () => {
  it("forbid scripts and sniffing on every page", async () => {
    const vault = vaultOf({ "a.md": `${PUBLIC}x` });
    for (const path of ["", "a", "missing"]) {
      const response = await handleSiteRequest(vault, path, site);
      expect(response.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
      expect(response.headers.get("Content-Security-Policy")).not.toContain("script-src");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    }
  });

  it("keep the preview out of caches and search engines", async () => {
    const vault = vaultOf({ "a.md": `${PUBLIC}x` });
    const shown = await handleSiteRequest(vault, "a", preview);
    expect(shown.headers.get("Cache-Control")).toBe("no-store");
    expect(shown.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(await shown.text()).toContain("Preview: only you can see this.");
  });

  it("let nothing on the public site be shown from a cache unasked", async () => {
    const vault = vaultOf({ "a.md": `${PUBLIC}![[p.png]]` }, { "p.png": bytes(1) });
    for (const path of ["", "a", "missing", "-/media/p.png"]) {
      const response = await handleSiteRequest(vault, path, site);
      expect(response.headers.get("Cache-Control"), path).toBe("no-cache");
      expect(response.headers.get("X-Robots-Tag")).toBeNull();
    }
  });
});

describe("embedded notes", () => {
  it("shows a public note inside the note that embeds it", async () => {
    const vault = vaultOf({ "a.md": `${PUBLIC}before\n\n![[dir/Other Note]]`, "dir/Other Note.md": `${PUBLIC}other body [[a]]` });
    const html = await (await handleSiteRequest(vault, "a", preview)).text();
    expect(html).toContain('<p class="embed-title"><a href="/-/preview/Other_Note">Other Note</a></p>');
    expect(html).toContain("other body");
    expect(html).toContain('href="/-/preview/a"');
  });

  it("shows nothing of a private note, directly or through a public one", async () => {
    const vault = vaultOf({
      "a.md": `${PUBLIC}![[secret]] ![[middle]]`,
      "middle.md": `${PUBLIC}middle body ![[secret]]`,
      "secret.md": "SECRET",
    });
    const html = await (await handleSiteRequest(vault, "a", site)).text();
    expect(html).toContain("middle body");
    expect(html).not.toContain("SECRET");
    expect(html).not.toContain("secret");
  });

  it("ends a chain of notes that embed each other", async () => {
    const vault = vaultOf({ "a.md": `${PUBLIC}A-BODY ![[b]]`, "b.md": `${PUBLIC}B-BODY ![[a]]` });
    const html = await (await handleSiteRequest(vault, "a", site)).text();
    expect(html.match(/B-BODY/g)).toHaveLength(1);
    expect(html.match(/A-BODY/g)).toHaveLength(1);
  });
});

describe("media", () => {
  const notes = {
    "notes/a.md": `${PUBLIC}![[pic.png|300]] ![m](img/beside.jpg) ![[notes/b]]`,
    "notes/b.md": `${PUBLIC}![[b only.svg]]`,
    "private.md": "![[hidden.png]]",
  };
  const files = {
    "assets/pic.png": bytes(1, 2, 3),
    "notes/img/beside.jpg": bytes(4),
    "assets/b only.svg": bytes(5, 6),
    "assets/hidden.png": bytes(9),
    "assets/unused.png": bytes(9),
  };

  it("links an embedded image to its file name under -/media/", async () => {
    const html = await (await handleSiteRequest(vaultOf(notes, files), "a", preview)).text();
    expect(html).toContain('<img src="/-/preview/-/media/pic.png" alt="" loading="lazy" width="300">');
    expect(html).toContain('<img src="/-/preview/-/media/beside.jpg" alt="m" loading="lazy">');
    expect(html).toContain('src="/-/preview/-/media/b%20only.svg"');
  });

  it("serves an embedded file with its type and a sandbox", async () => {
    const response = await handleSiteRequest(vaultOf(notes, files), "-/media/b%20only.svg", site);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(response.headers.get("Content-Length")).toBe("2");
    expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes(5, 6));
    expect((await handleSiteRequest(vaultOf(notes, files), "-/media/PIC.PNG", site)).status).toBe(200);
  });

  it("answers 404 for a file no public note embeds", async () => {
    const vault = vaultOf(notes, files);
    for (const path of ["-/media/hidden.png", "-/media/unused.png", "-/media/missing.png", "-/media/assets%2Fpic.png", "-/media/", "-/media/a.md"]) {
      expect((await handleSiteRequest(vault, path, site)).status, path).toBe(404);
    }
  });

  it("does not show an image a private note embeds, or one whose name is shared", async () => {
    const vault = vaultOf(
      { "a.md": `${PUBLIC}![[x/cover.png]] ![[hidden.png]]`, "b.md": `${PUBLIC}![[y/cover.png]]`, "private.md": "![[hidden.png]]" },
      { "x/cover.png": bytes(1), "y/cover.png": bytes(2) },
    );
    expect(await (await handleSiteRequest(vault, "a", site)).text()).not.toContain("<img");
    expect((await handleSiteRequest(vault, "-/media/cover.png", site)).status).toBe(404);
    expect(await (await handleSiteRequest(vault, "-/recent", preview)).text()).toContain("Same file name <code>cover.png</code>");
  });

  it("does not serve a file that turns out to be over the limit", async () => {
    const vault = vaultOf({ "a.md": `${PUBLIC}![[big.png]]` }, { "big.png": bytes(1) });
    const large: PublicVault = { ...vault, readPublicMedia: async () => new Uint8Array(MAX_MEDIA_BYTES + 1) };
    expect((await handleSiteRequest(large, "-/media/big.png", site)).status).toBe(404);
  });

  it("keeps preview files out of caches", async () => {
    const response = await handleSiteRequest(vaultOf(notes, files), "-/media/pic.png", preview);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("related notes", () => {
  const notes = {
    "a.md": `${PUBLIC}a links [[Hub]] and [[Some Topic]] and [[Plan|the plan]]`,
    "b.md": `${PUBLIC}b links [[a]] and [[Hub]] and [[Some Topic]] and [[Plan|a plan]]`,
    "c.md": `${PUBLIC}c links [[a]]`,
    "Hub.md": `${PUBLIC}hub`,
    "secret.md": "SECRET links [[a]] and [[Hub]] and [[Some Topic]]",
  };

  it("lists the notes that link to the note", async () => {
    const html = await (await handleSiteRequest(vaultOf(notes), "a", preview)).text();
    const linked = html.slice(html.indexOf("<h2>Linked from</h2>"), html.indexOf("<h2>Related</h2>"));
    expect(linked).toContain('<a href="/-/preview/b">b</a>');
    expect(linked).toContain('<a href="/-/preview/c">c</a>');
    expect(html).not.toMatch(/secret/i);
  });

  it("groups the notes that share a link, under a note or under a name", async () => {
    const html = await (await handleSiteRequest(vaultOf(notes), "a", site)).text();
    const related = html.slice(html.indexOf("<h2>Related</h2>"));
    expect(related).toContain('<h3><a href="/Hub">Hub</a></h3>\n<ul class="notes">\n<li><a href="/b">b</a></li>');
    expect(related).toContain('<h3><span class="wikilink-unresolved">Some Topic</span></h3>\n<ul class="notes">\n<li><a href="/b">b</a></li>');
  });

  it("does not name a target that every note hides behind a label", async () => {
    const html = await (await handleSiteRequest(vaultOf(notes), "a", site)).text();
    expect(html).not.toContain("Plan");
  });

  it("shows no section for a note nothing relates to", async () => {
    const html = await (await handleSiteRequest(vaultOf({ "lonely.md": `${PUBLIC}alone [[Nowhere]]` }), "lonely", site)).text();
    expect(html).not.toContain('class="related"');
  });

  it("cuts a long list short", async () => {
    const many: Record<string, string> = { "hub.md": `${PUBLIC}hub` };
    for (let i = 0; i < 35; i++) many[`n${i}.md`] = `${PUBLIC}[[hub]]`;
    const html = await (await handleSiteRequest(vaultOf(many), "hub", site)).text();
    expect(html.match(/<li><a href="\/n\d+">/g)).toHaveLength(30);
    expect(html).toContain("<li>and 5 more</li>");
  });
});
