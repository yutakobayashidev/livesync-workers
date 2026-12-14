import { readFrontmatter } from "obsidian-markdown";
import { resolvePublicNotes } from "publish-rules";
import { describe, expect, it } from "vitest";
import { handleSiteRequest, type PublicVault, type SiteOptions } from "../src/index.js";

const PUBLIC = "---\nvisibility: public\n---\n";

/** A vault holding `notes` (path to source); mtimes follow the order given. */
function vaultOf(notes: Record<string, string>): PublicVault {
  const set = resolvePublicNotes(Object.entries(notes).map(([path, source]) => ({ path, frontmatter: readFrontmatter(source) })));
  const paths = Object.keys(notes);
  const updated = new Map([...set.notes.values()].map((note) => [note.key, Date.UTC(2026, 0, 1 + paths.indexOf(note.path))]));
  return {
    index: async () => ({ set, updated }),
    readPublicNote: async (key) => {
      const note = set.notes.get(key);
      return note ? notes[note.path]! : null;
    },
  };
}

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
    expect((await handleSiteRequest(vault, "a", site)).headers.get("Cache-Control")).toBeNull();
  });
});
