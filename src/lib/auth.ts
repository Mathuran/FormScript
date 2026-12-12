import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "../db/schema";

/** Build a fresh instance for each request: Workers bindings are request-scoped. */
export function createAuth(env: Env) {
  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    database: drizzleAdapter(drizzle(env.DB, { schema }), { provider: "sqlite", schema }),
    emailAndPassword: { enabled: true },
    // Counted per client IP and path. Sign-in and sign-up allow 3 attempts per 10 seconds
    // (Better Auth's built-in rule). Enabled in development too, so it behaves like production.
    rateLimit: { enabled: true, storage: "database" },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    // Must stay last so it sees the cookies set by every other plugin.
    plugins: [tanstackStartCookies()],
  });
}
