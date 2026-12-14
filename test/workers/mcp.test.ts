import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SELF } from "cloudflare:test";
import { afterEach, expect, it } from "vitest";
import { oauthToken } from "./oauth.js";

const origin = "https://vault.invalid";
const mcpUrl = new URL("/-/mcp", origin);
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

it("allows an OAuth writer without carrying its privileges into a static-token request", async () => {
  const initialized = await SELF.fetch(`${origin}/-/livesync/vault`, {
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
