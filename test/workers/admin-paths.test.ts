import { SELF } from "cloudflare:test";
import { expect, it } from "vitest";

const origin = "https://vault.invalid";
const basic = { Authorization: `Basic ${btoa("obsidian:integration-livesync-password")}` };

async function signIn(path: string) {
  const login = await SELF.fetch(`${origin}${path}`, {
    method: "POST", redirect: "manual", body: new URLSearchParams({ password: "integration-admin-password" }),
  });
  expect(login.status).toBe(303);
  expect(login.headers.get("Location")).toBe("/-/");
  // Pages of the public site never receive the admin's cookie.
  expect(login.headers.get("Set-Cookie")).toContain("Path=/-/;");
  return login.headers.get("Set-Cookie")!.split(";")[0]!;
}

it("serves the status page under the reserved prefix", async () => {
  const page = await SELF.fetch(`${origin}/-/`);
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain(`${origin}/-/livesync`);
  expect(html).toContain('href="/-/login"');
});

it("signs the admin in and out under the reserved prefix", async () => {
  const form = await (await SELF.fetch(`${origin}/-/login`)).text();
  expect(form).toContain('action="/-/login"');
  const cookie = await signIn("/-/login");

  const status = await SELF.fetch(`${origin}/-/api/status`, { headers: { Cookie: cookie } });
  expect(status.status).toBe(200);
  expect((await SELF.fetch(`${origin}/-/api/status`)).status).toBe(401);

  const config = await SELF.fetch(`${origin}/-/api/setup-config`, { headers: { Cookie: cookie } });
  expect(await config.json()).toMatchObject({ uri: `${origin}/-/livesync` });

  const out = await SELF.fetch(`${origin}/-/logout`, { method: "POST", redirect: "manual", headers: { Cookie: cookie } });
  expect(out.status).toBe(303);
  expect(out.headers.get("Location")).toBe("/-/");
});

it("answers nothing on the paths used before the move", async () => {
  const cookie = await signIn("/-/login");
  for (const path of ["/login", "/logout", "/api/status", "/mcp", "/authorize", "/token", "/register", "/livesync/vault"]) {
    const response = await SELF.fetch(`${origin}${path}`, { method: path === "/logout" ? "POST" : "GET", redirect: "manual", headers: { Cookie: cookie } });
    expect(response.status, path).toBe(404);
  }
});

it("advertises the OAuth endpoints under the reserved prefix", async () => {
  const metadata = await (await SELF.fetch(`${origin}/.well-known/oauth-authorization-server`)).json<Record<string, string>>();
  expect(metadata).toMatchObject({
    authorization_endpoint: `${origin}/-/authorize`,
    token_endpoint: `${origin}/-/token`,
    registration_endpoint: `${origin}/-/register`,
  });
  const challenge = await SELF.fetch(`${origin}/-/mcp`, { method: "POST" });
  expect(challenge.status).toBe(401);
  expect(challenge.headers.get("WWW-Authenticate")).toContain("resource_metadata");
});

it("serves LiveSync under the reserved prefix", async () => {
  expect((await SELF.fetch(`${origin}/-/livesync/vault`)).status).toBe(401);
  expect((await SELF.fetch(`${origin}/-/livesync/vault`, { method: "PUT", headers: basic })).status).toBeLessThan(500);
});
