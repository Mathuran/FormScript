import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { env } from "cloudflare:workers";
import { createAuth } from "./auth";

/** The signed-in user for this request, or null. Only what the UI needs leaves the server. */
export const getSession = createServerFn({ method: "GET" }).handler(async () => {
  const session = await createAuth(env).api.getSession({ headers: getRequestHeaders() });
  if (!session) return null;
  const { id, name, email } = session.user;
  return { user: { id, name, email } };
});
