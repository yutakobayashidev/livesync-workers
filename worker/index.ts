import { AUTH_LOCK_SECONDS, isLockedOut, recordAuthFailure } from "./throttle.js";
import { readBoundedText, RequestLimitError } from "livesync-workers";
import { LiveSyncVaultDO, handleLiveSyncRequest, type Vault } from "livesync-workers";
import { VAULT_SCOPES, VAULT_SCOPE_DESCRIPTIONS } from "livesync-workers/mcp";
import { createVaultOAuthProvider } from "livesync-workers/oauth";
import type { Env } from "./env.js";
import {
  ConfigError,
  liveSyncUsername,
  requireSecret,
  secretValue,
  vaultBindings,
  vaultFor,
  vaultHost,
  vaultRef,
} from "./host.js";
import type { SetupConfig } from "./setup-uri.js";
import {
  adminOidcConfig,
  adminOidcEnabled,
  checkAdminPassword,
  checkStaticToken,
  staticTokenScopes,
  clearSessionCookie,
  createSessionCookie,
  isAdmin,
  safeRedirectTarget,
} from "./auth.js";
import { clearOidcTransaction, finishAdminOidc, startAdminOidc } from "./admin-oidc.js";
import { listMcpConnections } from "./mcp-connections.js";
import { loginPage, statusPage } from "./pages.js";
import { serveVaultMcp, vaultMcpHandler } from "./mcp.js";
import { handleSiteRequest, type SiteOptions } from "public-site";
import { IndexNotReady, indexedPublicVaults, StaleIndex } from "./public-vault.js";
import { PublishIndex } from "./publish-index.js";

/** Where the admin sees what the public site would serve (ADR 0006). */
const PREVIEW_BASE = "/-/preview/";
const publicVaultFor = indexedPublicVaults();

/**
 * Everything but the public site lives under the reserved prefix "/-", which
 * no note's slug can take (ADR 0004, ADR 0006).
 */
const RESERVED = "/-";
const LIVESYNC_PREFIX = `${RESERVED}/livesync`;
const MCP_ROUTE = `${RESERVED}/mcp`;

function isLiveSync(pathname: string): boolean {
  return pathname === LIVESYNC_PREFIX || pathname.startsWith(`${LIVESYNC_PREFIX}/`);
}

export class VaultDO extends LiveSyncVaultDO<Env> {
  private readonly publishIndex = new PublishIndex(this.ctx.storage.sql, {
    latestSeq: () => this.latestSeq(),
    changedDocsAfter: (since, limit) => this.changedDocsAfter(since, limit),
    listFilePaths: () => this.listFilePaths(),
    readTextFile: (path) => this.readTextFile(path),
  });

  protected host() {
    return vaultHost(this.env);
  }
  protected bindings() {
    return vaultBindings(this.env);
  }

  protected override async handleHostOp(op: string, body: Record<string, unknown>): Promise<Response | null> {
    switch (op) {
      case "publish.index": {
        const state = await this.publishIndex.catchUp();
        const send = state.ready && body.known !== state.stamp;
        return Response.json(send ? { ...state, notes: this.publishIndex.notes() } : state);
      }
      case "publish.read": {
        const stamp = typeof body.stamp === "string" ? body.stamp : "";
        const paths = Array.isArray(body.paths) ? body.paths.filter((path): path is string => typeof path === "string").slice(0, 50) : [];
        return Response.json(await this.publishIndex.read(stamp, paths));
      }
      default:
        return null;
    }
  }
}

const appHandler: ExportedHandler<Env> = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (isLiveSync(path)) {
      return handleLiveSyncRequest(request, {
        host: vaultHost(env, request),
        bindings: vaultBindings(env),
        prefix: LIVESYNC_PREFIX,
      });
    }

    if (path === "/-/login") {
      if (adminOidcEnabled(env)) {
        return request.method === "GET"
          ? startAdminOidc(request, env)
          : new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
      }
      const next = safeRedirectTarget(url.searchParams.get("next"), url.origin);
      if (request.method === "GET") return loginPage(next);
      if (request.method === "POST") {
        if (await isLockedOut(env, request)) return new Response("Too many sign-in attempts", { status: 429, headers: { "Retry-After": String(AUTH_LOCK_SECONDS) } });
        const form = new URLSearchParams(await readBoundedText(request, 64 * 1024));
        const password = String(form?.get("password") ?? "");
        const target = safeRedirectTarget(String(form?.get("next") ?? next), url.origin);
        if (!checkAdminPassword(env, password)) {
          if (await recordAuthFailure(env, request)) return new Response("Too many sign-in attempts", { status: 429, headers: { "Retry-After": String(AUTH_LOCK_SECONDS) } });
          return loginPage(target, "Wrong password.");
        }
        return new Response(null, {
          status: 303,
          headers: { Location: target, "Set-Cookie": await createSessionCookie(env) },
        });
      }
      return new Response("Method not allowed", { status: 405 });
    }

    if (path === "/-/login/callback" && adminOidcEnabled(env)) {
      return request.method === "GET"
        ? finishAdminOidc(request, env)
        : new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
    }

    if (path === "/-/logout" && request.method === "POST") {
      const headers = new Headers({ Location: "/-/", "Set-Cookie": clearSessionCookie });
      if (adminOidcEnabled(env)) headers.append("Set-Cookie", clearOidcTransaction);
      return new Response(null, {
        status: 303,
        headers,
      });
    }

    if (url.pathname === "/-/" && request.method === "GET") {
      const admin = await isAdmin(request, env);
      const configured = {
        livesync: !!secretValue(env, "LIVESYNC_PASSWORD"),
        ...(adminOidcEnabled(env) ? { oidc: !!adminOidcConfig(env) } : { admin: !!secretValue(env, "ADMIN_PASSWORD") }),
        session: !!secretValue(env, "SESSION_SECRET"),
      };
      const data: Parameters<typeof statusPage>[1] = { origin: url.origin, admin, configured };
      if (admin) {
        data.username = liveSyncUsername(env);
        try {
          if (!env.OAUTH_PROVIDER) throw new Error("OAuth provider unavailable");
          data.mcpConnections = await listMcpConnections(env.OAUTH_PROVIDER, "admin");
        } catch {
          data.mcpConnectionsError = true;
        }
        try {
          const vault = vaultFor(env);
          data.dbExists = await vault.exists();
          data.index = data.dbExists ? await vault.indexStatus() : null;
        } catch (error) {
          data.indexError = error instanceof Error ? error.message : String(error);
        }
      }
      return statusPage(env, data);
    }

    // Connection details for the browser-side Setup URI generator (admin only).
    if (path === "/-/api/setup-config" && request.method === "GET") {
      if (!(await isAdmin(request, env))) return new Response("Unauthorized", { status: 401 });
      const config: SetupConfig = {
        uri: `${url.origin}/-/livesync`,
        username: liveSyncUsername(env),
        password: requireSecret(env, "LIVESYNC_PASSWORD"),
        database: vaultRef(env).databaseName,
      };
      return Response.json(config, { headers: { "Cache-Control": "no-store" } });
    }

    if (path === "/-/api/status" && request.method === "GET") {
      if (!(await isAdmin(request, env))) return new Response("Unauthorized", { status: 401 });
      const vault = vaultFor(env);
      const exists = await vault.exists();
      return Response.json({ exists, index: exists ? await vault.indexStatus() : null });
    }

    // The public site, shown to the admin only. Nothing here is reachable
    // anonymously, so reading the whole vault after each change is affordable.
    if (url.pathname === "/-/preview" || url.pathname.startsWith(PREVIEW_BASE)) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      if (!(await isAdmin(request, env))) {
        return new Response(null, {
          status: 302,
          headers: { Location: `/-/login?next=${encodeURIComponent(url.pathname)}`, "Cache-Control": "no-store" },
        });
      }
      if (url.pathname === "/-/preview") {
        return new Response(null, { status: 302, headers: { Location: PREVIEW_BASE, "Cache-Control": "no-store" } });
      }
      const vault = vaultFor(env);
      if (!(await vault.exists())) {
        return new Response("The vault has not been set up yet.", { status: 404, headers: { "Cache-Control": "no-store" } });
      }
      return serveSite(vault, url.pathname.slice(PREVIEW_BASE.length), {
        basePath: PREVIEW_BASE,
        siteTitle: siteTitle(env, url),
        preview: true,
      });
    }

    // Everything outside the reserved prefix is the public site, open to
    // anyone. Inside it, the site has only its list of notes and its media.
    const sitePath = url.pathname.slice(1);
    const ofSite = !sitePath.startsWith("-/") || sitePath === "-/recent" || sitePath.startsWith("-/media/");
    if (ofSite && (request.method === "GET" || request.method === "HEAD")) {
      return serveSite(vaultFor(env), sitePath, { basePath: "/", siteTitle: siteTitle(env, url) });
    }

    return new Response("Not Found", { status: 404 });
  },
};

function siteTitle(env: Env, url: URL): string {
  return env.SITE_TITLE?.trim() || url.hostname;
}

/** Answer a request for the public site, or for the admin's preview of it. */
async function serveSite(vault: Vault, path: string, options: SiteOptions): Promise<Response> {
  // The vault may change between reading the index and reading a note.
  // The page is then decided again from the new index, never patched up.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await handleSiteRequest(await publicVaultFor(vault), path, options);
    } catch (error) {
      if (error instanceof IndexNotReady) break;
      if (!(error instanceof StaleIndex)) throw error;
    }
  }
  // Until the index has taken in every change, nothing is served from it (ADR 0009).
  return new Response("The site index is being updated. Try again in a moment.", {
    status: 503,
    headers: { "Retry-After": "2", "Cache-Control": "no-store" },
  });
}

const oauthProvider = createVaultOAuthProvider<Env>({
  apiRoute: MCP_ROUTE,
  endpointPrefix: RESERVED,
  apiHandler: vaultMcpHandler,
  defaultHandler: appHandler,
  authenticate: async (request, env) =>
    (await isAdmin(request, env)) ? { id: "admin", label: "admin" } : null,
  loginRedirect: (request, _env, next) =>
    Response.redirect(`${new URL(request.url).origin}/-/login?next=${encodeURIComponent(next)}`, 302),
  scopes: VAULT_SCOPES.map((name) => ({
    name,
    description: VAULT_SCOPE_DESCRIPTIONS[name],
    required: name === "vault:read",
    default: name === "vault:read",
  })),
  csrfSecret: (env) => requireSecret(env, "SESSION_SECRET"),
  resourceName: "livesync-workers vault",
  refreshTokenTTL: null,
  consent: { title: "Allow access to your vault" },
});

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      if (request.body && !isLiveSync(url.pathname)) {
        request = new Request(request, { body: await readBoundedText(request) });
      }
      // Static bearer token bypasses OAuth for clients that cannot do it.
      if (url.pathname === MCP_ROUTE && checkStaticToken(env, request)) {
        return await serveVaultMcp(request, env, ctx, staticTokenScopes(env));
      }
      return await oauthProvider.fetch(
        request,
        env as Parameters<typeof oauthProvider.fetch>[1],
        ctx,
      );
    } catch (error) {
      if (error instanceof RequestLimitError) return new Response(error.message, { status: 413 });
      if (error instanceof ConfigError) {
        return new Response(`Configuration error: ${error.message}`, { status: 500 });
      }
      throw error;
    }
  },
} satisfies ExportedHandler<Env>;
