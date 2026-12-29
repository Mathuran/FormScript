import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import * as z from "zod";
import { EMBED_SESSION_TTL_S, embedTokenIdentifier } from "./embed";
import type { BetterAuthPlugin } from "better-auth";

/**
 * Signs the embedded Studio in with a one-time token that the MCP App view fetched for the
 * signed-in agent's user. The session cookie is SameSite=None, Secure and Partitioned, so it only
 * exists inside the chat app's frame, and it is short-lived.
 */
export function embedSignIn() {
  return {
    id: "embed-sign-in",
    endpoints: {
      embedSignIn: createAuthEndpoint(
        "/embed/sign-in",
        { method: "POST", body: z.object({ token: z.string().min(20).max(200) }) },
        async (ctx) => {
          const adapter = ctx.context.internalAdapter;
          const row = await adapter.consumeVerificationValue(
            await embedTokenIdentifier(ctx.body.token),
          );
          if (!row) throw new APIError("UNAUTHORIZED", { message: "This sign-in link expired." });
          const user = await adapter.findUserById(row.value);
          if (!user) throw new APIError("UNAUTHORIZED", { message: "This account is gone." });
          const session = await adapter.createSession(user.id, false, {
            expiresAt: new Date(Date.now() + EMBED_SESSION_TTL_S * 1000),
          });
          await setSessionCookie(ctx, { session, user }, false, {
            sameSite: "none",
            secure: true,
            partitioned: true,
            maxAge: EMBED_SESSION_TTL_S,
          });
          return ctx.json({ ok: true });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
