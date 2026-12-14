import { constantTimeEquals } from "livesync-workers";
import type { Env } from "./env.js";
import { requireSecret, secretValue } from "./host.js";

export const SESSION_COOKIE = "ls_admin";
// The cookie is sent under "/-/" only, so pages of the public site never receive it (ADR 0006).
const SESSION_TTL_SECONDS = 60 * 60 * 12;
const enc = new TextEncoder();

/** The status page, where a sign-in lands when it was not sent anywhere else. */
export const ADMIN_HOME = "/-/";

/**
 * Same-origin path for the post-login redirect, or the status page for anything else.
 * A prefix check is not enough: browsers read `/\evil.example` as
 * `//evil.example`, so the value is parsed against the request origin.
 */
export function safeRedirectTarget(raw: string | null, origin: string): string {
  if (!raw || !raw.startsWith("/")) return ADMIN_HOME;
  let target: URL;
  try {
    target = new URL(raw, origin);
  } catch {
    return ADMIN_HOME;
  }
  if (target.origin !== origin || target.pathname.startsWith("//")) return ADMIN_HOME;
  return `${target.pathname}${target.search}`;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function cookieValue(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name && rest.length) {
      try {
        return decodeURIComponent(rest.join("="));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export function adminOidcEnabled(env: Env): boolean {
  return [
    env.ADMIN_OIDC_ISSUER, env.ADMIN_OIDC_CLIENT_ID, env.ADMIN_OIDC_CLIENT_SECRET,
    env.ADMIN_OIDC_SUBJECT, env.ADMIN_OIDC_CALLBACK_URL,
  ].some((value) => value !== undefined);
}

export function adminOidcConfig(env: Env) {
  const issuer = env.ADMIN_OIDC_ISSUER;
  const clientId = env.ADMIN_OIDC_CLIENT_ID;
  const clientSecret = env.ADMIN_OIDC_CLIENT_SECRET;
  const subject = env.ADMIN_OIDC_SUBJECT;
  const callback = env.ADMIN_OIDC_CALLBACK_URL;
  if (!issuer || !clientId || !clientSecret || !subject || !callback) return null;
  try {
    const issuerUrl = new URL(issuer);
    const callbackUrl = new URL(callback);
    if ([issuerUrl, callbackUrl].some((url) =>
      url.protocol !== "https:" || url.username || url.password || url.search || url.hash
    ) || callbackUrl.pathname !== "/-/login/callback") return null;
    return { issuer, issuerUrl, clientId, clientSecret, subject, callbackUrl };
  } catch {
    return null;
  }
}

function sessionMessage(env: Env, exp: number): string | null {
  if (!adminOidcEnabled(env)) return `admin:${exp}`;
  const config = adminOidcConfig(env);
  return config ? JSON.stringify(["admin-oidc", config.issuer, config.clientId, config.subject, config.callbackUrl.origin, exp]) : null;
}

export async function createSessionCookie(env: Env): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const message = sessionMessage(env, exp);
  if (!message) throw new Error("Admin OIDC is not configured");
  const sig = await hmacHex(requireSecret(env, "SESSION_SECRET"), message);
  return `${SESSION_COOKIE}=${exp}.${sig}; Path=/-/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`;
}

export const clearSessionCookie = `${SESSION_COOKIE}=; Path=/-/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

export async function isAdmin(request: Request, env: Env): Promise<boolean> {
  const value = cookieValue(request.headers.get("Cookie"), SESSION_COOKIE);
  const secret = secretValue(env, "SESSION_SECRET");
  if (!value || !secret) return false;
  const [expRaw, sig] = value.split(".");
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now() || !sig) return false;
  if (adminOidcEnabled(env) && new URL(request.url).origin !== adminOidcConfig(env)?.callbackUrl.origin) return false;
  const message = sessionMessage(env, exp);
  if (!message) return false;
  const expected = await hmacHex(secret, message);
  return constantTimeEquals(sig, expected);
}

export function checkAdminPassword(env: Env, password: string): boolean {
  const expected = secretValue(env, "ADMIN_PASSWORD");
  return !!expected && constantTimeEquals(password, expected);
}

/** Scopes a static token grants: vault:read plus whatever MCP_STATIC_TOKEN_SCOPES allows. */
export function staticTokenScopes(env: Env): string[] {
  const allowed = new Set(["vault:read", "vault:append", "vault:write"]);
  const scopes = new Set(["vault:read"]);
  for (const raw of (env.MCP_STATIC_TOKEN_SCOPES ?? "").split(",")) {
    const scope = raw.trim();
    if (allowed.has(scope)) scopes.add(scope);
  }
  return [...scopes];
}

export function checkStaticToken(env: Env, request: Request): boolean {
  const token = env.MCP_STATIC_TOKEN;
  if (!token) return false;
  const header = request.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  return constantTimeEquals(header.slice("Bearer ".length), token);
}
