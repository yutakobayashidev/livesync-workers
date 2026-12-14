import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { registerVaultToolsWith, vaultInstructions } from "livesync-workers/mcp";
import { z } from "zod";
import type { Env } from "./env.js";
import { vaultFor } from "./host.js";
import { VERSION } from "./version.js";

type McpProps = {
  userId: string;
  scope: string[];
};

export function serveVaultMcp(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  scopes: readonly string[],
): Promise<Response> {
  const handler = createMcpHandler(() => {
    const server = new McpServer(
      { name: "livesync-workers", version: VERSION },
      { instructions: vaultInstructions() },
    );
    registerVaultToolsWith(
      (name, description, schema, run) => server.registerTool(name, { description, inputSchema: z.object(schema) }, run),
      { vault: async () => vaultFor(env), hasScope: (scope) => scopes.includes(scope) },
    );
    return server;
    // The caller has already matched the path; the handler's own default is "/mcp".
  }, { route: new URL(request.url).pathname, allowedOriginHostnames: [new URL(request.url).hostname] });
  return handler(request, env, ctx);
}

export const vaultMcpHandler = {
  async fetch(request, env, ctx) {
    const principal = (ctx as ExecutionContext & { props?: McpProps }).props;
    if (!principal?.userId || !Array.isArray(principal.scope)) {
      return new Response("Unauthorized", { status: 401 });
    }
    return serveVaultMcp(request, env, ctx, principal.scope);
  },
} satisfies ExportedHandler<Env>;
