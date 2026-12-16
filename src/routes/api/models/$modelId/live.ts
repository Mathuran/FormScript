import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { cadModels } from "../../../../db/schema";
import { createAuth } from "../../../../lib/auth";
import { workspace } from "../../../../server/workspace";

/** A WebSocket that sends every new version and server check of one of the user's models. */
export const Route = createFileRoute("/api/models/$modelId/live")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        if (request.headers.get("Upgrade") !== "websocket") {
          return new Response("Expected a WebSocket upgrade.", { status: 426 });
        }
        const session = await createAuth(env).api.getSession({ headers: request.headers });
        if (!session) return new Response("Sign in first.", { status: 401 });

        const { modelId } = params;
        const [model] = await drizzle(env.DB)
          .select({ id: cadModels.id })
          .from(cadModels)
          .where(and(eq(cadModels.id, modelId), eq(cadModels.userId, session.user.id)))
          .limit(1);
        if (!model) return new Response("Model not found.", { status: 404 });

        const url = new URL(request.url);
        url.search = new URLSearchParams({ model: modelId }).toString();
        return workspace(modelId).fetch(new Request(url, request));
      },
    },
  },
});
