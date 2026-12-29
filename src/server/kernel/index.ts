import { env } from "cloudflare:workers";
import type { KernelRequest, KernelResult } from "../../lib/kernel";
import type { CadKernel } from "./cad-kernel";
import type { StressRequest, StressResult } from "./stress";

/** Another compile of the same model, such as the check after a save, usually ends in seconds. */
const BUSY_WAIT_MS = 1_500;
/** About as long as one compile may run. */
const BUSY_TIMEOUT_MS = 60_000;

interface Failure {
  ok: false;
  reason: string;
}

/**
 * Runs a job on the user's kernel, waiting while the kernel is busy with that user's other jobs.
 * Null means the kernel could not be reached, such as in local development without Docker.
 */
async function whenFree<T extends { ok: true } | Failure>(
  userId: string,
  run: (kernel: DurableObjectStub<CadKernel>) => Promise<T>,
): Promise<T | null> {
  try {
    const kernel = env.KERNEL.getByName(userId);
    const deadline = Date.now() + BUSY_TIMEOUT_MS;
    let result = await run(kernel);
    while (!result.ok && result.reason === "busy" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
      result = await run(kernel);
    }
    return result;
  } catch (error) {
    console.error("Server kernel unavailable", error);
    return null;
  }
}

/**
 * Compiles on the user's kernel container, waiting for a compile of the same model to finish. The caller must already have checked that the user may
 * read these files. `modelKey` keeps two compiles of the same model from running at once.
 */
export async function compileOnServer(
  userId: string,
  modelKey: string,
  request: KernelRequest,
): Promise<KernelResult> {
  const result = await whenFree(userId, async (kernel): Promise<KernelResult> =>
    kernel.compile(userId, modelKey, request),
  );
  return (
    result ?? {
      ok: false,
      reason: "unavailable",
      message: "Server compiles are unavailable right now.",
    }
  );
}

/** Stress tests one part on the user's kernel container, within the same limits as a compile. */
export async function stressOnServer(
  userId: string,
  modelId: string,
  request: StressRequest,
): Promise<StressResult> {
  // A key of its own, so a test does not hold up compiles of the same model.
  const result = await whenFree(userId, async (kernel): Promise<StressResult> =>
    kernel.stress(userId, `stress:${modelId}`, request),
  );
  return (
    result ?? {
      ok: false,
      reason: "unavailable",
      message: "Stress tests are unavailable right now.",
    }
  );
}
