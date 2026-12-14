import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { finishAdminOidc, startAdminOidc } from "./admin-oidc.js";
import { createSessionCookie, isAdmin } from "./auth.js";
import type { Env } from "./env.js";

const origin = "https://vault.invalid";
const issuer = "https://identity.invalid";
const env = {
  SESSION_SECRET: "test-admin-session-key",
  ADMIN_OIDC_ISSUER: issuer,
  ADMIN_OIDC_CLIENT_ID: "vault",
  ADMIN_OIDC_CLIENT_SECRET: "test-client-secret",
  ADMIN_OIDC_SUBJECT: "owner",
  ADMIN_OIDC_CALLBACK_URL: `${origin}/-/login/callback`,
} as Env;
const next = "/-/authorize?client_id=mcp-client&state=mcp-state";
const text = new TextEncoder();
let signingKey: CryptoKey;
let jwk: JsonWebKey;

beforeAll(async () => {
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  if (!("privateKey" in keys)) throw new Error("Expected an RSA key pair");
  signingKey = keys.privateKey;
  const publicKey = await crypto.subtle.exportKey("jwk", keys.publicKey);
  if (publicKey instanceof ArrayBuffer) throw new Error("Expected a public JWK");
  jwk = publicKey;
});

afterEach(() => vi.unstubAllGlobals());

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function provider(overrides: Record<string, unknown> = {}, invalidSignature = false) {
  let authorization: URL;
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit): Promise<Response> => {
    switch (new URL(input).pathname) {
      case "/.well-known/openid-configuration":
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          id_token_signing_alg_values_supported: ["RS256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic"],
          code_challenge_methods_supported: ["S256"],
        });
      case "/jwks":
        return Response.json({ keys: [{ ...jwk, kid: "test", alg: "RS256" }] });
      case "/token": {
        const form = new URLSearchParams(String(init?.body));
        const verifier = form.get("code_verifier");
        expect(b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", text.encode(verifier!)))))
          .toBe(authorization.searchParams.get("code_challenge"));
        expect(form.get("redirect_uri")).toBe(env.ADMIN_OIDC_CALLBACK_URL);
        const basic = new Headers(init?.headers).get("Authorization");
        expect(basic).toMatch(/^Basic /);
        expect(decodeURIComponent(atob(basic!.slice("Basic ".length)))).toBe("vault:test-client-secret");
        const now = Math.floor(Date.now() / 1000);
        const header = b64url(text.encode(JSON.stringify({ alg: "RS256", kid: "test" })));
        const payload = b64url(text.encode(JSON.stringify({
          iss: issuer, sub: "owner", aud: "vault", exp: now + 60, iat: now,
          nonce: authorization.searchParams.get("nonce"), ...overrides,
        })));
        const body = `${header}.${payload}`;
        const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signingKey, text.encode(body)));
        if (invalidSignature) signature[0] = signature[0]! ^ 1;
        return Response.json({ access_token: "mock-token", token_type: "Bearer", id_token: `${body}.${b64url(signature)}` });
      }
      default:
        throw new Error("Unexpected OIDC endpoint");
    }
  });
  vi.stubGlobal("fetch", fetch);

  return {
    fetch,
    async begin(returnTo = next) {
      const login = new URL("/-/login", origin);
      login.searchParams.set("next", returnTo);
      const response = await startAdminOidc(new Request(login), env);
      expect(response.status).toBe(302);
      authorization = new URL(response.headers.get("Location")!);
      expect(authorization.searchParams.get("scope")).toBe("openid");
      expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
      expect(response.headers.get("Set-Cookie")).toContain("Secure; HttpOnly; SameSite=Lax");
      const cookie = response.headers.get("Set-Cookie")!.split(";")[0]!;
      const callback = new URL(env.ADMIN_OIDC_CALLBACK_URL!);
      callback.searchParams.set("state", authorization.searchParams.get("state")!);
      callback.searchParams.set("code", "one-time-code");
      return { callback, cookie };
    },
  };
}

it("issues the admin cookie only after verified OIDC and returns to the original MCP consent", async () => {
  const { callback, cookie } = await provider().begin();
  const response = await finishAdminOidc(new Request(callback, { headers: { Cookie: cookie } }), env);
  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toBe(`${origin}${next}`);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const cookies = response.headers.getSetCookie();
  expect(cookies[0]).toContain("Max-Age=0");
  expect(cookies[1]).toMatch(/^ls_admin=/);
  const admin = new Request(`${origin}/-/api/status`, { headers: { Cookie: cookies[1]!.split(";")[0]! } });
  expect(await isAdmin(admin, env)).toBe(true);
  expect(await isAdmin(admin, { ...env, ADMIN_OIDC_SUBJECT: "another-owner" })).toBe(false);
});

it.each([
  { case: "wrong subject", claims: { sub: "other-member" }, invalidSignature: false, status: 403 },
  { case: "wrong issuer", claims: { iss: "https://other.invalid" }, invalidSignature: false, status: 400 },
  { case: "wrong audience", claims: { aud: "other-app" }, invalidSignature: false, status: 400 },
  { case: "wrong nonce", claims: { nonce: "other-login" }, invalidSignature: false, status: 400 },
  { case: "invalid signature", claims: {}, invalidSignature: true, status: 400 },
])("does not issue an admin cookie for $case", async ({ claims, invalidSignature, status }) => {
  const { callback, cookie } = await provider(claims, invalidSignature).begin();
  const response = await finishAdminOidc(new Request(callback, { headers: { Cookie: cookie } }), env);
  expect(response.status).toBe(status);
  expect(response.headers.getSetCookie().join(";")).not.toContain("ls_admin=");
});

it("rejects a callback from another sign-in without contacting the provider", async () => {
  const idp = provider();
  const { callback, cookie } = await idp.begin();
  callback.searchParams.set("state", "other-login");
  idp.fetch.mockClear();
  const response = await finishAdminOidc(new Request(callback, { headers: { Cookie: cookie } }), env);
  expect(response.status).toBe(400);
  expect(idp.fetch).not.toHaveBeenCalled();
});

it("does not carry a password session into OIDC mode", async () => {
  const passwordEnv = { SESSION_SECRET: env.SESSION_SECRET } as Env;
  const cookie = (await createSessionCookie(passwordEnv)).split(";")[0]!;
  const request = new Request(`${origin}/-/api/status`, { headers: { Cookie: cookie } });
  expect(await isAdmin(request, passwordEnv)).toBe(true);
  expect(await isAdmin(request, env)).toBe(false);
  expect(await isAdmin(request, { ...env, ADMIN_OIDC_CLIENT_SECRET: undefined })).toBe(false);
});
