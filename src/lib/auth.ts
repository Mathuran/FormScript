import { apiKey } from "@better-auth/api-key";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { jwt } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "../db/schema";
import { deleteCompiled } from "../server/kernel/compiled-folder";
import { fetchClientMetadata } from "./client-metadata-fetch";
import { embedSignIn } from "./embed-sign-in";

/** The scope an agent needs to read and change the user's models. */
export const MODELS_SCOPE = "models";
export const OAUTH_SCOPES = ["openid", "profile", "email", "offline_access", MODELS_SCOPE];

/** Every FormScript API key starts with this, so leaked keys are easy to spot. */
export const API_KEY_PREFIX = "fs_";

/** The protected resource MCP clients ask for, and the audience of their access tokens. */
export const mcpResource = (env: Env) => new URL("/mcp", env.BETTER_AUTH_URL).href;

/** Build a fresh instance for each request: Workers bindings are request-scoped. */
export function createAuth(env: Env) {
  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    database: drizzleAdapter(drizzle(env.DB, { schema }), { provider: "sqlite", schema }),
    emailAndPassword: { enabled: true },
    user: {
      // From Settings, with the password. The database cascades to models, versions, keys,
      // tokens and usage; gallery thumbnails live in R2, so they are removed here first.
      deleteUser: {
        enabled: true,
        beforeDelete: async ({ id }) => {
          const models = await drizzle(env.DB)
            .select({ id: schema.cadModels.id })
            .from(schema.cadModels)
            .where(eq(schema.cadModels.userId, id));
          if (models.length > 0) {
            await env.EXPORTS.delete(models.map((model) => `thumbnails/${model.id}.png`));
          }
          await deleteCompiled(env.EXPORTS, id);
        },
      },
    },
    // Counted per client IP and path. Sign-in and sign-up allow 3 attempts per 10 seconds
    // (Better Auth's built-in rule). Enabled in development too, so it behaves like production.
    rateLimit: { enabled: true, storage: "database" },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    // The JWT plugin's own token route would hand out session JWTs signed with the same key as
    // access tokens. MCP clients get tokens from /oauth2/token instead.
    disabledPaths: ["/token"],
    plugins: [
      // Signs access tokens and publishes the keys at /api/auth/jwks.
      jwt({ disableSettingJwtHeader: true }),
      // Makes FormScript an OAuth 2.1 authorization server for MCP clients such as Claude.
      mcp({
        loginPage: "/login",
        consentPage: "/oauth/consent",
        resource: mcpResource(env),
        scopes: OAUTH_SCOPES,
        // Clients that still register themselves (RFC 7591) rather than publish a Client ID
        // Metadata Document. Anyone can register one, so it gets only the scopes agents use,
        // and the user still approves it on the consent page.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: ["openid", "offline_access", MODELS_SCOPE],
        // A refresh token can be used once. Lost refresh responses mean signing in again.
        refreshTokenReuseInterval: 0,
      }),
      // Clients identified by a URL to their metadata, as the 2026-07-28 MCP revision prefers.
      cimd({ fetchClientMetadataResource: fetchClientMetadata, metadataProfile: "mcp-2026-07-28" }),
      // Keys for the formscript CLI and scripts, made in account settings. Stored hashed; the
      // key itself is shown once. They never stand in for a browser session.
      apiKey({
        defaultPrefix: API_KEY_PREFIX,
        requireName: true,
        maximumNameLength: 40,
        enableSessionForAPIKeys: false,
        rateLimit: { enabled: true, timeWindow: 60_000, maxRequests: 300 },
      }),
      // One-time sign-in for the Studio embedded in a chat app's view.
      embedSignIn(),
      // Must stay last so it sees the cookies set by every other plugin.
      tanstackStartCookies(),
    ],
  });
}
