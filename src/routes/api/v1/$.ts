import { createFileRoute } from "@tanstack/react-router";
import { handleApiRequest } from "../../../server/api/v1";

const handle = ({ request, params }: { request: Request; params: { _splat?: string } }) =>
  handleApiRequest(request, (params._splat ?? "").replace(/\/+$/, ""));

/** The HTTP API for the formscript CLI. Every request needs an API key. */
export const Route = createFileRoute("/api/v1/$")({
  server: {
    handlers: { GET: handle, POST: handle, PUT: handle, DELETE: handle },
  },
});
