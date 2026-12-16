import { env } from "cloudflare:workers";
import type { KernelRequest, KernelResult } from "../../lib/kernel";

/** Another compile of the same model, such as the check after a save, usually ends in seconds. */
const BUSY_WAIT_MS = 1_500;
/** About as long as one compile may run. */
const BUSY_TIMEOUT_MS = 60_000;

const isBusy = (result: KernelResult) => !result.ok && result.reason === "busy";

/**
 * Compiles on the user's kernel container, waiting for a compile of the same model to finish. The caller must already have checked that the user may
 * read these files. `modelKey` keeps two compiles of the same model from running at once.
 */
export async function compileOnServer(
  userId: string,
  modelKey: string,
  request: KernelRequest,
): Promise<KernelResult> {
  try {
    const kernel = env.KERNEL.getByName(userId);
    const deadline = Date.now() + BUSY_TIMEOUT_MS;
    let result = await kernel.compile(userId, modelKey, request);
    while (isBusy(result) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
      result = await kernel.compile(userId, modelKey, request);
    }
    return result;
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
