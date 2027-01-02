import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { env } from "cloudflare:workers";
import { createAuth } from "../lib/auth";
import { isRecord } from "../lib/guards";
import { getSession } from "../lib/session";
import { listConnectedAgents, revokeOAuthApp } from "./agents";
import type { Result } from "../lib/result";
import type { ConnectedAgent } from "./agents";

const SIGNED_OUT = { ok: false, error: "Your session has expired. Log in again." } as const;

/** The OAuth apps and API keys that can act for the signed-in user. */
export const getConnectedAgents = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ agents: Array<ConnectedAgent>; mcpUrl: string }> => {
    const session = await getSession();
    const mcpUrl = new URL("/mcp", env.BETTER_AUTH_URL).href;
    if (!session) return { agents: [], mcpUrl };
    return { agents: await listConnectedAgents(session.user.id), mcpUrl };
  },
);

function validateKeyName(input: unknown) {
  if (typeof input !== "string" || !input.trim() || input.trim().length > 40) {
    throw new Error("Expected a name of 1 to 40 characters.");
  }
  return input.trim();
}

/** Makes an API key. The key itself is returned this once and only its hash is kept. */
export const createApiKey = createServerFn({ method: "POST" })
  .validator(validateKeyName)
  .handler(async ({ data: name }): Promise<Result<{ key: string; name: string }>> => {
    const session = await getSession();
    if (!session) return SIGNED_OUT;
    const created = await createAuth(env).api.createApiKey({
      body: { name },
      headers: getRequestHeaders(),
    });
    return { ok: true, key: created.key, name };
  });

function validateRevoke(input: unknown) {
  if (!isRecord(input)) throw new Error("Expected an agent.");
  const { kind, id } = input;
  if ((kind !== "oauth" && kind !== "key") || typeof id !== "string") {
    throw new Error("Expected an OAuth app or an API key.");
  }
  return { kind, id };
}

/** Disconnects an OAuth app or deletes an API key. Both stop working at once. */
export const revokeAgent = createServerFn({ method: "POST" })
  .validator(validateRevoke)
  .handler(async ({ data: { kind, id } }): Promise<Result> => {
    const session = await getSession();
    if (!session) return SIGNED_OUT;
    if (kind === "oauth") {
      const revoked = await revokeOAuthApp(session.user.id, id);
      return revoked ? { ok: true } : { ok: false, error: "Already disconnected." };
    }
    try {
      await createAuth(env).api.deleteApiKey({ body: { keyId: id }, headers: getRequestHeaders() });
      return { ok: true };
    } catch {
      return { ok: false, error: "That key no longer exists." };
    }
  });
