import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import { findReadable, thumbnailKey } from "../../../server/sharing";

/** A shared model's thumbnail, for anyone who can open its share link. */
export const Route = createFileRoute("/api/thumbnails/$slug")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const found = await findReadable(params.slug, null);
        const object = found ? await env.EXPORTS.get(thumbnailKey(found.model.id)) : null;
        if (!object) return new Response("Not found.", { status: 404 });
        const headers = new Headers();
        object.writeHttpMetadata(headers);
        // The URL carries the version, so a new thumbnail gets a new URL.
        headers.set("Cache-Control", "public, max-age=300");
        headers.set("X-Content-Type-Options", "nosniff");
        return new Response(object.body, { headers });
      },
    },
  },
});
