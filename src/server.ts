import handler from "@tanstack/react-start/server-entry";
import { env } from "cloudflare:workers";
import { createAuth } from "./lib/auth";
import { embedParentOrigins, isLocalOrigin } from "./lib/embed";

// Durable Objects must be exported from the Worker's entry module.
export { CadKernel } from "./server/kernel/cad-kernel";
export { ModelWorkspace } from "./server/workspace/model-workspace";

let frameAncestors: Promise<string> | undefined;

/**
 * Pages may be framed only by this site, claude.ai and this connector's Claude sandbox host,
 * where the workspace app embeds the Studio. A local development server also allows local pages,
 * for test hosts.
 */
function framePolicy() {
  frameAncestors ??= embedParentOrigins(env.BETTER_AUTH_URL).then((origins) => {
    const local = isLocalOrigin(new URL(env.BETTER_AUTH_URL).origin)
      ? ["http://localhost:*", "http://127.0.0.1:*"]
      : [];
    return `frame-ancestors 'self' ${[...origins, ...local].join(" ")}`;
  });
  return frameAncestors;
}

export default {
  async fetch(request: Request) {
    // OAuth and MCP discovery documents live at the site root (RFC 8414, RFC 9728), outside
    // /api/auth, so they are handed to Better Auth here.
    if (new URL(request.url).pathname.startsWith("/.well-known/")) {
      return createAuth(env).handler(request);
    }
    const response = await handler.fetch(request);
    if (!response.headers.get("content-type")?.startsWith("text/html")) return response;
    const framed = new Response(response.body, response);
    framed.headers.set("Content-Security-Policy", await framePolicy());
    return framed;
  },
};
