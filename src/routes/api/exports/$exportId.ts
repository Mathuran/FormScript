import { createFileRoute } from "@tanstack/react-router";
import { openExport } from "../../../server/exports";

/** Serves an exported STL to anyone holding its signed link, until the link expires. */
export const Route = createFileRoute("/api/exports/$exportId")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const url = new URL(request.url);
        const result = await openExport(
          params.exportId,
          url.searchParams.get("expires"),
          url.searchParams.get("sig"),
        );
        if (result === "invalid") return new Response("Invalid link.", { status: 403 });
        if (result === "expired") return new Response("This link has expired.", { status: 410 });
        const headers = new Headers();
        result.writeHttpMetadata(headers);
        headers.set("Cache-Control", "private, no-store");
        // The chat 3D viewer fetches meshes from its sandboxed frame. The link is the credential.
        headers.set("Access-Control-Allow-Origin", "*");
        return new Response(result.body, { headers });
      },
    },
  },
});
