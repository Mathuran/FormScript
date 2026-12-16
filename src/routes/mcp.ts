import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { oauthClient } from "../db/schema";
import { MODELS_SCOPE, createAuth, mcpResource } from "../lib/auth";
import { createFormScriptServer } from "../server/mcp/tools";
import type { Actor } from "../server/workspace";

/** Credits an agent's changes to the app the user connected, such as "Claude via MCP". */
async function actorFor(userId: string, clientId: unknown): Promise<Actor> {
  let name: string | null = null;
  if (typeof clientId === "string") {
    const [client] = await drizzle(env.DB)
      .select({ name: oauthClient.name })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, clientId))
      .limit(1);
    name = client?.name?.trim().slice(0, 60) || null;
  }
  return { userId, kind: "agent", label: `${name ?? "An agent"} via MCP` };
}

/**
 * The remote MCP server. Each request carries an OAuth access token issued by this app for
 * this resource; the token's subject is the user the agent acts for.
 */
async function handle(request: Request) {
  const auth = createAuth(env);
  const protectedHandler = requireMcpAuth(
    auth,
    async (authorized, claims) => {
      if (typeof claims.sub !== "string")
        return new Response("Token has no subject.", { status: 401 });
      const actor = await actorFor(claims.sub, claims.azp ?? claims.client_id);
      const handler = createMcpHandler(() => createFormScriptServer(actor), {
        responseMode: "json",
      });
      return handler.fetch(authorized);
    },
    { resource: mcpResource(env), requiredScopes: [MODELS_SCOPE] },
  );
  return protectedHandler(request);
}

export const Route = createFileRoute("/mcp")({
  server: {
    handlers: {
      GET: ({ request }) => handle(request),
      POST: ({ request }) => handle(request),
      DELETE: ({ request }) => handle(request),
    },
  },
});
