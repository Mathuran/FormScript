import handler from "@tanstack/react-start/server-entry";
import { env } from "cloudflare:workers";
import { createAuth } from "./lib/auth";

// Durable Objects must be exported from the Worker's entry module.
export { CadKernel } from "./server/kernel/cad-kernel";
export { ModelWorkspace } from "./server/workspace/model-workspace";

export default {
  fetch(request: Request) {
    // OAuth and MCP discovery documents live at the site root (RFC 8414, RFC 9728), outside
    // /api/auth, so they are handed to Better Auth here.
    if (new URL(request.url).pathname.startsWith("/.well-known/")) {
      return createAuth(env).handler(request);
    }
    return handler.fetch(request);
  },
};
