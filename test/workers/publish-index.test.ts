import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SELF } from "cloudflare:test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { oauthToken } from "./oauth.js";

// The index of public notes lives in the vault object and is brought up to
// date on every read. These tests write to the vault and read the preview
// straight after: there is no waiting for a background job.

const origin = "https://vault.invalid";
const PUBLIC = "---\nvisibility: public\n---\n";
let cookie = "";
let client: Client;

/** Create or replace a note. */
async function write(path: string, content: string) {
  const read = await client.callTool({ name: "readNote", arguments: { path } });
  const hash = /"contentHash": "([0-9a-f]+)"/.exec((read.content as Array<{ text: string }>)[0]!.text)?.[1];
  const result = await client.callTool({
    name: "writeNote",
    arguments: { path, content, ...(hash ? { expectedContentHash: hash } : {}) },
  });
  expect(result, path).toMatchObject({ content: [{ type: "text", text: expect.stringContaining('"ok": true') }] });
}

const preview = (path: string) => SELF.fetch(`${origin}/-/preview/${path}`, { redirect: "manual", headers: { Cookie: cookie } });

beforeAll(async () => {
  const login = await SELF.fetch(`${origin}/-/login`, {
    method: "POST", redirect: "manual", body: new URLSearchParams({ password: "integration-admin-password" }),
  });
  cookie = login.headers.get("Set-Cookie")!.split(";")[0]!;
  const basic = { Authorization: `Basic ${btoa("obsidian:integration-livesync-password")}` };
  await SELF.fetch(`${origin}/-/livesync/vault`, { method: "PUT", headers: basic });
  const token = await oauthToken();
  client = new Client({ name: "publish-index", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/-/mcp", origin), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: (input, init) => SELF.fetch(new Request(input, init)),
    }),
  );
});

afterAll(() => client.close());

it("shows a note as soon as it declares itself public", async () => {
  await write("idx/Fresh.md", "not public yet");
  expect((await preview("Fresh")).status).toBe(404);

  await write("idx/Fresh.md", `${PUBLIC}now public`);
  const shown = await preview("Fresh");
  expect(shown.status).toBe(200);
  expect(await shown.text()).toContain("now public");
  expect(await (await preview("-/recent")).text()).toContain('href="/-/preview/Fresh"');
});

it("stops serving a note in the first answer after it stops being public", async () => {
  await write("idx/Retract.md", `${PUBLIC}RETRACT-BODY`);
  expect((await preview("Retract")).status).toBe(200);

  await write("idx/Retract.md", "---\nvisibility: private\n---\nRETRACT-BODY");
  const gone = await preview("Retract");
  expect(gone.status).toBe(404);
  expect(await gone.text()).not.toContain("RETRACT-BODY");
  expect(await (await preview("-/recent")).text()).not.toContain("Retract");
});

it("follows a change of slug and keeps the alias", async () => {
  await write("idx/Moving.md", `${PUBLIC}moving body`);
  expect((await preview("Moving")).status).toBe(200);

  await write("idx/Moving.md", "---\nvisibility: public\nslug: Moved\naliases: [Old Place]\n---\nmoving body");
  expect((await preview("Moving")).status).toBe(404);
  expect((await preview("Moved")).status).toBe(200);
  const alias = await preview("Old_Place");
  expect(alias.status).toBe(302);
  expect(alias.headers.get("Location")).toBe("/-/preview/Moved");
});

it("withholds both notes when a second one takes the same slug, and frees it again", async () => {
  await write("idx/one/Twin.md", `${PUBLIC}first twin`);
  expect((await preview("Twin")).status).toBe(200);

  await write("idx/two/Twin.md", `${PUBLIC}second twin`);
  expect((await preview("Twin")).status).toBe(404);
  expect(await (await preview("-/recent")).text()).toContain("Same slug <code>twin</code>");

  await write("idx/two/Twin.md", "second twin, private again");
  const back = await preview("Twin");
  expect(back.status).toBe(200);
  expect(await back.text()).toContain("first twin");
});

it("resolves links against the notes that are public now", async () => {
  await write("idx/Linker.md", `${PUBLIC}see [[Target Note]]`);
  expect(await (await preview("Linker")).text()).toContain("wikilink-unresolved");

  await write("idx/Target Note.md", `${PUBLIC}target`);
  expect(await (await preview("Linker")).text()).toContain('href="/-/preview/Target_Note"');

  await write("idx/Target Note.md", "target, private again");
  expect(await (await preview("Linker")).text()).toContain("wikilink-unresolved");
});

it("lists backlinks and shared links, and drops them when a note stops being public", async () => {
  await write("idx/Graph Hub.md", `${PUBLIC}hub`);
  await write("idx/Graph One.md", `${PUBLIC}[[Graph Hub]] [[Graph Topic]]`);
  await write("idx/Graph Two.md", `${PUBLIC}[[Graph Hub]] [[Graph Topic]] GRAPH-TWO-BODY`);

  const hub = await (await preview("Graph_Hub")).text();
  expect(hub).toContain("<h2>Linked from</h2>");
  expect(hub).toContain('href="/-/preview/Graph_One"');
  expect(hub).toContain('href="/-/preview/Graph_Two"');

  const one = await (await preview("Graph_One")).text();
  expect(one).toContain('<h3><a href="/-/preview/Graph_Hub">Graph Hub</a></h3>');
  expect(one).toContain('<h3><span class="wikilink-unresolved">Graph Topic</span></h3>');

  await write("idx/Graph Two.md", "[[Graph Hub]] [[Graph Topic]] GRAPH-TWO-BODY");
  expect(await (await preview("Graph_Hub")).text()).not.toContain("Graph_Two");
  expect(await (await preview("Graph_One")).text()).not.toContain('class="related"');
});
