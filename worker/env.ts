import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  AUTH_FAILURE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  OAUTH_PROVIDER?: OAuthHelpers;
  VAULT_DB: DurableObjectNamespace;
  OAUTH_KV: KVNamespace;
  FTS_BUCKET: R2Bucket;
  VECTORIZE: VectorizeIndex;
  AI: Ai;

  // Variables (wrangler.jsonc `vars`, or added in the dashboard).
  LIVESYNC_DATABASE?: string;
  LIVESYNC_USERNAME?: string;
  VAULT_EXCLUDED_FOLDERS?: string;
  /** Optional. "off" runs without semantic search (no embeddings, no Vectorize usage). */
  SEMANTIC_SEARCH?: string;
  /** Optional. Extra scopes for MCP_STATIC_TOKEN, e.g. "vault:append,vault:write". */
  MCP_STATIC_TOKEN_SCOPES?: string;
  ADMIN_OIDC_ISSUER?: string;
  ADMIN_OIDC_CLIENT_ID?: string;
  ADMIN_OIDC_SUBJECT?: string;
  ADMIN_OIDC_CALLBACK_URL?: string;
  /** Name of the public site, shown in page titles and the header. Defaults to the host name. */
  SITE_TITLE?: string;

  // Secrets.
  LIVESYNC_PASSWORD?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_OIDC_CLIENT_SECRET?: string;
  SESSION_SECRET?: string;
  MCP_STATIC_TOKEN?: string;
}

export const TENANT_ID = "default";
