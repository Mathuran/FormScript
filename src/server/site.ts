import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { mcpResource } from "../lib/auth";

/** Public details for the privacy and docs pages, which app directories link to. */
export const getSiteInfo = createServerFn({ method: "GET" }).handler(() => ({
  origin: new URL(env.BETTER_AUTH_URL).origin,
  mcpUrl: mcpResource(env),
  supportEmail: env.SUPPORT_EMAIL || null,
}));
