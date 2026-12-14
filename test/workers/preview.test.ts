import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SELF } from "cloudflare:test";
import { expect, it } from "vitest";
import { oauthToken } from "./oauth.js";

const origin = "https://vault.invalid";

async function adminCookie() {
  const login = await SELF.fetch(`${origin}/-/login`, {
    method: "POST", redirect: "manual", body: new URLSearchParams({ password: "integration-admin-password" }),
  });
  expect(login.status).toBe(303);
  return login.headers.get("Set-Cookie")!.split(";")[0]!;
}

it("sends an anonymous visitor to the login page", async () => {
  for (const path of ["/-/preview", "/-/preview/", "/-/preview/anything"]) {
    const response = await SELF.fetch(`${origin}${path}`, { redirect: "manual" });
    expect(response.status, path).toBe(302);
    expect(response.headers.get("Location")).toBe(`/-/login?next=${encodeURIComponent(path)}`);
  }
});

it("accepts only reads", async () => {
  const response = await SELF.fetch(`${origin}/-/preview/`, { method: "POST", headers: { Cookie: await adminCookie() } });
  expect(response.status).toBe(405);
});

it("shows the admin the public notes and nothing else", async () => {
  const cookie = await adminCookie();
  const basic = { Authorization: `Basic ${btoa("obsidian:integration-livesync-password")}` };
  expect((await SELF.fetch(`${origin}/-/livesync/vault`, { method: "PUT", headers: basic })).status).toBeLessThan(500);

  const token = await oauthToken();
  const client = new Client({ name: "preview", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/-/mcp", origin), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: (input, init) => SELF.fetch(new Request(input, init)),
    }),
  );
  try {
    const write = async (path: string, content: string) => {
      const result = await client.callTool({ name: "writeNote", arguments: { path, content } });
      expect(result).toMatchObject({ content: [{ type: "text", text: expect.stringContaining('"ok": true') }] });
    };
    await write("preview/Open Note.md", "---\nvisibility: public\n---\nHello from the open note. [[Preview Secret]]");
    await write("preview/Preview Secret.md", "PREVIEW-TOP-SECRET ![[secret-pic.png]]");
    await write("preview/Embedder.md", "---\nvisibility: public\n---\n![[Open Note]] ![[Preview Secret]] ![[missing-pic.png]]");
  } finally {
    await client.close();
  }

  const list = await SELF.fetch(`${origin}/-/preview/`, { headers: { Cookie: cookie } });
  expect(list.status).toBe(200);
  expect(list.headers.get("Cache-Control")).toBe("no-store");
  const listHtml = await list.text();
  expect(listHtml).toContain('href="/-/preview/Open_Note"');
  expect(listHtml).not.toContain("Preview_Secret");

  const note = await SELF.fetch(`${origin}/-/preview/Open_Note`, { headers: { Cookie: cookie } });
  expect(note.status).toBe(200);
  expect(note.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
  const noteHtml = await note.text();
  expect(noteHtml).toContain("Hello from the open note.");
  expect(noteHtml).not.toContain("PREVIEW-TOP-SECRET");

  const embedder = await (await SELF.fetch(`${origin}/-/preview/Embedder`, { headers: { Cookie: cookie } })).text();
  expect(embedder).toContain('<p class="embed-title"><a href="/-/preview/Open_Note">Open Note</a></p>');
  expect(embedder).toContain("Hello from the open note.");
  expect(embedder).not.toContain("PREVIEW-TOP-SECRET");
  expect(embedder).not.toContain("<img");
  for (const name of ["secret-pic.png", "missing-pic.png"]) {
    expect((await SELF.fetch(`${origin}/-/preview/-/media/${name}`, { headers: { Cookie: cookie } })).status, name).toBe(404);
  }

  expect((await SELF.fetch(`${origin}/-/preview/Preview_Secret`, { headers: { Cookie: cookie } })).status).toBe(404);
});
