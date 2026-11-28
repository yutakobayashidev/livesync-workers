import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SELF } from "cloudflare:test";
import { afterEach, expect, it } from "vitest";

const origin = "https://vault.invalid";
const mcpUrl = new URL("/mcp", origin);
const staticToken = "integration-static-token";
const protocol = "2026-07-28";
const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

async function connect(token: string, mode: "legacy" | { pin: string }) {
  const wire = { methods: [] as string[], sessionIds: [] as (string | null)[] };
  const client = new Client({ name: "integration", version: "1" }, { versionNegotiation: { mode } });
  clients.push(client);
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (request.method === "POST") {
        const { method } = await request.clone().json<{ method: string }>();
        wire.methods.push(method);
      }
      const response = await SELF.fetch(request);
      wire.sessionIds.push(response.headers.get("Mcp-Session-Id"));
      return response;
    },
  });
  await client.connect(transport);
  return { client, wire };
}

it.each([
  { mode: { pin: protocol } as const, firstMethod: "server/discover" },
  { mode: "legacy" as const, firstMethod: "initialize" },
])("serves $firstMethod and vault tools without a session ID", async ({ mode, firstMethod }) => {
  const { client, wire } = await connect(staticToken, mode);
  expect(client.getInstructions()).toContain("AGENTS.md");
  expect((await client.listTools()).tools.map(({ name }) => name)).toContain("vaultStatus");
  const status = await client.callTool({ name: "vaultStatus", arguments: {} });
  expect(status).toMatchObject({ content: [{ type: "text", text: expect.stringContaining('"connected"') }] });
  expect(wire.methods).toEqual(expect.arrayContaining([firstMethod, "tools/list", "tools/call"]));
  expect(wire.methods[0]).toBe(firstMethod);
  expect(wire.sessionIds).not.toContainEqual(expect.any(String));
});

it("requires a bearer token and rejects a foreign browser origin", async () => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  const unauthorized = await SELF.fetch(mcpUrl, { method: "POST", headers, body });
  expect(unauthorized.status).toBe(401);
  expect(unauthorized.headers.get("WWW-Authenticate")).toContain("resource_metadata");
  const foreign = await SELF.fetch(mcpUrl, {
    method: "POST", headers: { ...headers, Authorization: `Bearer ${staticToken}`, Origin: "https://foreign.invalid" }, body,
  });
  expect(foreign.status).toBe(403);
});

async function oauthToken() {
  const callback = "http://localhost:1234/callback";
  const registration = await SELF.fetch(`${origin}/register`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "integration", redirect_uris: [callback], token_endpoint_auth_method: "none" }),
  });
  expect(registration.status).toBe(201);
  const { client_id: clientId } = await registration.json<{ client_id: string }>();
  const login = await SELF.fetch(`${origin}/login`, {
    method: "POST", redirect: "manual", body: new URLSearchParams({ password: "integration-admin-password" }),
  });
  expect(login.status).toBe(303);
  const loginCookie = login.headers.get("Set-Cookie")!.split(";")[0]!;
  const authorize = new URL("/authorize", origin);
  authorize.search = new URLSearchParams({
    client_id: clientId, redirect_uri: callback, response_type: "code", scope: "vault:read vault:write",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256",
  }).toString();
  const page = await SELF.fetch(authorize, { headers: { Cookie: loginCookie } });
  expect(page.status).toBe(200);
  const consentCookie = page.headers.get("Set-Cookie")!.split(";")[0]!;
  const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())![1]!;
  const approved = await SELF.fetch(authorize, {
    method: "POST", redirect: "manual", headers: { Cookie: `${loginCookie}; ${consentCookie}` },
    body: new URLSearchParams([["csrf", csrf], ["grant_scope", "vault:read"], ["grant_scope", "vault:write"]]),
  });
  expect(approved.status).toBe(302);
  const code = new URL(approved.headers.get("Location")!).searchParams.get("code")!;
  const token = await SELF.fetch(`${origin}/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code", client_id: clientId, code, redirect_uri: callback,
      code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    }),
  });
  expect(token.status).toBe(200);
  return (await token.json<{ access_token: string }>()).access_token;
}

it("allows an OAuth writer without carrying its privileges into a static-token request", async () => {
  const initialized = await SELF.fetch(`${origin}/livesync/vault`, {
    method: "PUT", headers: { Authorization: `Basic ${btoa("obsidian:integration-livesync-password")}` },
  });
  expect(initialized.status).toBe(200);
  const { client: writer } = await connect(await oauthToken(), { pin: protocol });
  const { client: reader } = await connect(staticToken, { pin: protocol });
  const path = "stateless-mcp.md";
  const wrote = await writer.callTool({ name: "writeNote", arguments: { path, content: "original" } });
  expect(wrote).toMatchObject({ content: [{ type: "text", text: expect.stringContaining('"ok": true') }] });
  const denied = await reader.callTool({ name: "writeNote", arguments: { path, content: "overwrite" } });
  expect(denied).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringContaining("vault:write") }] });
  const note = await reader.callTool({ name: "readNote", arguments: { path } });
  expect(note).toMatchObject({ content: [{ type: "text", text: expect.stringContaining("original") }] });
});
