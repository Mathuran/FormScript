import { env, waitUntil } from "cloudflare:workers";
import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  agentActivity,
  apikey,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
} from "../../db/schema";
import type { Actor } from "../workspace";

/** Activity is written at most this often per app, so busy agents do not write on every call. */
const ACTIVITY_RESOLUTION_MS = 60_000;

const appName = (name: string | null | undefined) => name?.trim().slice(0, 60) || "An agent";

/**
 * The actor for an OAuth app acting for a user, or null once the user has disconnected it.
 * Access tokens are checked offline against the signing keys, so without this a revoked app
 * would keep working until its token expired.
 */
export async function oauthActor(userId: string, clientId: string): Promise<Actor | null> {
  const db = drizzle(env.DB);
  const [row] = await db
    .select({ name: oauthClient.name, lastUsedAt: agentActivity.lastUsedAt })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .leftJoin(
      agentActivity,
      and(eq(agentActivity.userId, userId), eq(agentActivity.clientId, clientId)),
    )
    .where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)))
    .limit(1);
  if (!row) return null;
  const now = Date.now();
  if (!row.lastUsedAt || now - row.lastUsedAt.getTime() > ACTIVITY_RESOLUTION_MS) {
    waitUntil(
      db
        .insert(agentActivity)
        .values({ userId, clientId, lastUsedAt: new Date(now) })
        .onConflictDoUpdate({
          target: [agentActivity.userId, agentActivity.clientId],
          set: { lastUsedAt: new Date(now) },
        }),
    );
  }
  return { userId, kind: "agent", label: `${appName(row.name)} via MCP` };
}

export interface ConnectedAgent {
  kind: "oauth" | "key";
  /** The OAuth client id, or the API key's id. */
  id: string;
  name: string;
  /** For keys: the first characters, such as "fs_AbC". */
  hint: string | null;
  connectedAt: number;
  lastUsedAt: number | null;
}

/** The apps and API keys that can act for a user, newest first. */
export async function listConnectedAgents(userId: string): Promise<Array<ConnectedAgent>> {
  const db = drizzle(env.DB);
  const [apps, keys] = await Promise.all([
    db
      .select({
        clientId: oauthConsent.clientId,
        name: oauthClient.name,
        createdAt: oauthConsent.createdAt,
        lastUsedAt: agentActivity.lastUsedAt,
      })
      .from(oauthConsent)
      .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
      .leftJoin(
        agentActivity,
        and(eq(agentActivity.userId, userId), eq(agentActivity.clientId, oauthConsent.clientId)),
      )
      .where(eq(oauthConsent.userId, userId))
      .orderBy(desc(oauthConsent.createdAt)),
    db
      .select({
        id: apikey.id,
        name: apikey.name,
        start: apikey.start,
        createdAt: apikey.createdAt,
        lastRequest: apikey.lastRequest,
      })
      .from(apikey)
      .where(eq(apikey.referenceId, userId))
      .orderBy(desc(apikey.createdAt)),
  ]);
  return [
    ...apps.map((app) => ({
      kind: "oauth" as const,
      id: app.clientId,
      name: appName(app.name),
      hint: null,
      connectedAt: app.createdAt.getTime(),
      lastUsedAt: app.lastUsedAt?.getTime() ?? null,
    })),
    ...keys.map((key) => ({
      kind: "key" as const,
      id: key.id,
      name: key.name ?? "Unnamed key",
      hint: key.start,
      connectedAt: key.createdAt.getTime(),
      lastUsedAt: key.lastRequest?.getTime() ?? null,
    })),
  ].sort((a, b) => b.connectedAt - a.connectedAt);
}

/** Disconnects an OAuth app: its consent and every token it holds for this user go. */
export async function revokeOAuthApp(userId: string, clientId: string) {
  const db = drizzle(env.DB);
  const results = await db.batch([
    db
      .delete(oauthConsent)
      .where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)))
      .returning({ id: oauthConsent.id }),
    db
      .delete(oauthAccessToken)
      .where(and(eq(oauthAccessToken.userId, userId), eq(oauthAccessToken.clientId, clientId))),
    db
      .delete(oauthRefreshToken)
      .where(and(eq(oauthRefreshToken.userId, userId), eq(oauthRefreshToken.clientId, clientId))),
    db
      .delete(agentActivity)
      .where(and(eq(agentActivity.userId, userId), eq(agentActivity.clientId, clientId))),
  ]);
  return results[0].length > 0;
}
