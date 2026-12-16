import { env } from "cloudflare:workers";
import type { KernelRequest, KernelResult } from "../../lib/kernel";

/**
 * Compiles on the user's kernel container. The caller must already have checked that the user may
 * read these files. `modelKey` keeps two compiles of the same model from running at once.
 */
export async function compileOnServer(
  userId: string,
  modelKey: string,
  request: KernelRequest,
): Promise<KernelResult> {
  try {
    return await env.KERNEL.getByName(userId).compile(userId, modelKey, request);
  } catch (error) {
    // Such as a container that could not start, or local development without Docker.
    console.error("Server compile unavailable", error);
    return {
      ok: false,
      reason: "unavailable",
      message: "Server compiles are unavailable right now.",
    };
  }
}
