import * as oidc from "openid-client";
import { z } from "zod";
import { adminOidcConfig, cookieValue, createSessionCookie, safeRedirectTarget } from "./auth.js";
import type { Env } from "./env.js";
import { requireSecret } from "./host.js";

const transactionCookie = "__Host-ls_oidc";
const cookieAttributes = "Path=/-/; Secure; HttpOnly; SameSite=Lax";
const maxAge = 300;
const encoder = new TextEncoder();
const transactionSchema = z.object({
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  next: z.string(),
  expiresAt: z.number(),
});
type Transaction = z.infer<typeof transactionSchema>;
type Config = NonNullable<ReturnType<typeof adminOidcConfig>>;

export const clearOidcTransaction = `${transactionCookie}=; ${cookieAttributes}; Max-Age=0`;

function noStore(headers?: HeadersInit): Headers {
  const result = new Headers(headers);
  result.set("Cache-Control", "no-store");
  result.set("Referrer-Policy", "no-referrer");
  return result;
}

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decode(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (character) => character.charCodeAt(0));
}

async function transactionKey(env: Env, config: Config) {
  const material = encoder.encode(JSON.stringify([
    "admin-oidc-transaction-v1", requireSecret(env, "SESSION_SECRET"),
    config.issuer, config.clientId, config.subject, config.callbackUrl.href,
  ]));
  const key = await crypto.subtle.digest("SHA-256", material);
  return crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(transaction: Transaction, env: Env, config: Config) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, await transactionKey(env, config), encoder.encode(JSON.stringify(transaction)),
  );
  return `${encode(iv)}.${encode(new Uint8Array(ciphertext))}`;
}

async function unseal(cookie: string, env: Env, config: Config): Promise<Transaction | null> {
  const [iv, ciphertext, extra] = cookie.split(".");
  if (cookie.length > 3800 || !iv || !ciphertext || extra !== undefined) return null;
  try {
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: decode(iv) }, await transactionKey(env, config), decode(ciphertext),
    );
    const transaction = transactionSchema.parse(JSON.parse(new TextDecoder().decode(raw)));
    return transaction.expiresAt > Date.now() ? transaction : null;
  } catch {
    return null;
  }
}

function discover(config: Config) {
  return oidc.discovery(config.issuerUrl, config.clientId, config.clientSecret, oidc.ClientSecretBasic(config.clientSecret), {
    execute: [oidc.enableNonRepudiationChecks],
  });
}

export async function startAdminOidc(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const config = adminOidcConfig(env);
  if (!config) return new Response("Admin OIDC is not configured", { status: 503, headers: noStore() });
  if (url.origin !== config.callbackUrl.origin) {
    return new Response("Use the configured admin login URL", { status: 400, headers: noStore() });
  }
  try {
    const transaction = {
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      verifier: oidc.randomPKCECodeVerifier(),
      next: safeRedirectTarget(url.searchParams.get("next"), url.origin),
      expiresAt: Date.now() + maxAge * 1000,
    };
    const cookie = await seal(transaction, env, config);
    if (cookie.length > 3800) return new Response("Login return URL is too long", { status: 414, headers: noStore() });
    const authorization = oidc.buildAuthorizationUrl(await discover(config), {
      scope: "openid",
      redirect_uri: config.callbackUrl.href,
      state: transaction.state,
      nonce: transaction.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(transaction.verifier),
      code_challenge_method: "S256",
    });
    return new Response(null, { status: 302, headers: noStore({
      Location: authorization.href,
      "Set-Cookie": `${transactionCookie}=${cookie}; ${cookieAttributes}; Max-Age=${maxAge}`,
    }) });
  } catch {
    return new Response("Could not start admin sign-in", { status: 502, headers: noStore() });
  }
}

export async function finishAdminOidc(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const headers = noStore({ "Set-Cookie": clearOidcTransaction });
  const config = adminOidcConfig(env);
  if (!config) return new Response("Admin OIDC is not configured", { status: 503, headers });
  if (url.origin !== config.callbackUrl.origin || url.pathname !== config.callbackUrl.pathname) {
    return new Response("Invalid admin callback URL", { status: 400, headers });
  }
  const cookie = cookieValue(request.headers.get("Cookie"), transactionCookie);
  const transaction = cookie ? await unseal(cookie, env, config) : null;
  if (!transaction || url.searchParams.get("state") !== transaction.state) {
    return new Response("Sign-in expired or did not start in this browser", { status: 400, headers });
  }
  try {
    const tokens = await oidc.authorizationCodeGrant(await discover(config), url, {
      expectedState: transaction.state,
      expectedNonce: transaction.nonce,
      pkceCodeVerifier: transaction.verifier,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims || claims.iss !== config.issuer || claims.sub !== config.subject) {
      return new Response("This account is not the vault administrator", { status: 403, headers });
    }
    headers.append("Set-Cookie", await createSessionCookie(env));
    headers.set("Location", `${url.origin}${transaction.next}`);
    return new Response(null, { status: 303, headers });
  } catch {
    return new Response("Could not verify admin sign-in", { status: 400, headers });
  }
}
