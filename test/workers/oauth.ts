import { SELF } from "cloudflare:test";
import { expect } from "vitest";

const origin = "https://vault.invalid";

/** An access token for a client the admin granted vault:read and vault:write. */
export async function oauthToken() {
  const callback = "http://localhost:1234/callback";
  const registration = await SELF.fetch(`${origin}/-/register`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "integration", redirect_uris: [callback], token_endpoint_auth_method: "none" }),
  });
  expect(registration.status).toBe(201);
  const { client_id: clientId } = await registration.json<{ client_id: string }>();
  const login = await SELF.fetch(`${origin}/-/login`, {
    method: "POST", redirect: "manual", body: new URLSearchParams({ password: "integration-admin-password" }),
  });
  expect(login.status).toBe(303);
  const loginCookie = login.headers.get("Set-Cookie")!.split(";")[0]!;
  const authorize = new URL("/-/authorize", origin);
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
  const token = await SELF.fetch(`${origin}/-/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code", client_id: clientId, code, redirect_uri: callback,
      code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    }),
  });
  expect(token.status).toBe(200);
  return (await token.json<{ access_token: string }>()).access_token;
}
