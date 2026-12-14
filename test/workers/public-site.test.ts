import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SELF } from "cloudflare:test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { oauthToken } from "./oauth.js";

// The public site is read without signing in. Every request here carries no
// cookie and no token.

const origin = "https://vault.invalid";
const PUBLIC = "---\nvisibility: public\n---\n";
let client: Client;

async function write(path: string, content: string) {
  const read = await client.callTool({ name: "readNote", arguments: { path } });
  const hash = /"contentHash": "([0-9a-f]+)"/.exec((read.content as Array<{ text: string }>)[0]!.text)?.[1];
  const result = await client.callTool({
    name: "writeNote",
    arguments: { path, content, ...(hash ? { expectedContentHash: hash } : {}) },
  });
  expect(result, path).toMatchObject({ content: [{ type: "text", text: expect.stringContaining('"ok": true') }] });
}

const visit = (path: string, init: RequestInit = {}) => SELF.fetch(`${origin}${path}`, { redirect: "manual", ...init });

beforeAll(async () => {
  const basic = { Authorization: `Basic ${btoa("obsidian:integration-livesync-password")}` };
  await SELF.fetch(`${origin}/-/livesync/vault`, { method: "PUT", headers: basic });
  client = new Client({ name: "public-site", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/-/mcp", origin), {
      requestInit: { headers: { Authorization: `Bearer ${await oauthToken()}` } },
      fetch: (input, init) => SELF.fetch(new Request(input, init)),
    }),
  );
  await write("site/Open Page.md", `${PUBLIC}OPEN-PAGE-BODY [[Closed Page]] [[Another Open]]`);
  await write("site/Another Open.md", `${PUBLIC}another [[Open Page]]`);
  await write("site/Closed Page.md", "CLOSED-PAGE-BODY [[Open Page]]");
});

afterAll(() => client.close());

it("serves a public note to anyone at its slug", async () => {
  const response = await visit("/Open_Page");
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-cache");
  expect(response.headers.get("X-Robots-Tag")).toBeNull();
  expect(response.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
  expect(response.headers.get("Set-Cookie")).toBeNull();
  const html = await response.text();
  expect(html).toContain("OPEN-PAGE-BODY");
  expect(html).toContain('href="/Another_Open"');
  expect(html).not.toContain("Preview:");
  expect(html).not.toContain("CLOSED-PAGE-BODY");
  expect(html).not.toContain('href="/Closed_Page"');
});

it("answers a private note like a page that was never there", async () => {
  const closed = await visit("/Closed_Page");
  const never = await visit("/No_Such_Page_Anywhere");
  expect(closed.status).toBe(404);
  expect(never.status).toBe(404);
  const strip = (html: string) => html.replace(/\s+/g, " ");
  expect(strip(await closed.text())).toBe(strip(await never.text()));
});

it("lists the public notes at the top and at /-/recent, without the withheld ones", async () => {
  for (const path of ["/", "/-/recent"]) {
    const html = await (await visit(path)).text();
    expect(html, path).toContain('href="/Open_Page"');
    expect(html).not.toMatch(/Closed/);
    expect(html).not.toContain("Withheld");
  }
});

it("shows the same page to the admin as to everyone else", async () => {
  const login = await visit("/-/login", { method: "POST", body: new URLSearchParams({ password: "integration-admin-password" }) });
  const cookie = login.headers.get("Set-Cookie")!.split(";")[0]!;
  const anonymous = await (await visit("/Open_Page")).text();
  const admin = await (await visit("/Open_Page", { headers: { Cookie: cookie } })).text();
  expect(admin).toBe(anonymous);
  expect((await visit("/Closed_Page", { headers: { Cookie: cookie } })).status).toBe(404);
});

it("stops serving a note to everyone in the first answer after it stops being public", async () => {
  await write("site/Withdrawn.md", `${PUBLIC}WITHDRAWN-BODY`);
  expect((await visit("/Withdrawn")).status).toBe(200);
  await write("site/Withdrawn.md", "WITHDRAWN-BODY");
  const gone = await visit("/Withdrawn");
  expect(gone.status).toBe(404);
  expect(await gone.text()).not.toContain("WITHDRAWN-BODY");
});

it("keeps the admin pages and the vault closed", async () => {
  expect((await visit("/-/")).status).toBe(200);
  expect((await visit("/-/api/status")).status).toBe(401);
  expect((await visit("/-/livesync/vault")).status).toBe(401);
  expect((await visit("/-/preview/")).status).toBe(302);
  for (const path of ["/-/anything", "/-/media/none.png", "/site/Open_Page", "/.well-known/nothing", "/Open_Page/"]) {
    expect((await visit(path)).status, path).toBe(404);
  }
  expect((await visit("/Open_Page", { method: "POST" })).status).toBe(404);
});
