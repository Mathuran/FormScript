import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { embedParentOrigins, isLocalOrigin } from "../lib/embed";

/** Who may hand the embed page a sign-in token. */
export const getEmbedInfo = createServerFn({ method: "GET" }).handler(async () => ({
  parentOrigins: await embedParentOrigins(env.BETTER_AUTH_URL),
  allowLocalParents: isLocalOrigin(new URL(env.BETTER_AUTH_URL).origin),
}));
