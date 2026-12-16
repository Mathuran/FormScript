import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import { MODELS_SCOPE, createAuth, mcpResource } from "../lib/auth";
import { oauthActor } from "../server/agents";
import { createFormScriptServer } from "../server/mcp/tools";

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
      const clientId = claims.azp ?? claims.client_id;
      const actor = typeof clientId === "string" ? await oauthActor(claims.sub, clientId) : null;
      // The user disconnected this app in settings; make the client sign in again.
      if (!actor) return disconnected();
      const handler = createMcpHandler(() => createFormScriptServer(actor), {
        responseMode: "json",
      });
      return handler.fetch(authorized);
    },
    { resource: mcpResource(env), requiredScopes: [MODELS_SCOPE] },
  );
  return protectedHandler(request);
}

function disconnected() {
  const metadata = new URL("/.well-known/oauth-protected-resource/mcp", env.BETTER_AUTH_URL);
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32001, message: "This app was disconnected." }, id: null },
    {
      status: 401,
      headers: {
        "WWW-Authenticate": `Bearer error="invalid_token", error_description="This app was disconnected from FormScript", resource_metadata="${metadata.href}"`,
      },
    },
  );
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
