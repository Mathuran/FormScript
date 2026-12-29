import { env } from "cloudflare:workers";
import { compiledKey, geometryFiles, readCompiled, storeCompiled } from "./cache";
import type { KernelRequest, KernelResult } from "../../lib/kernel";

/** Another compile of the same model, such as the check after a save, usually ends in seconds. */
const BUSY_WAIT_MS = 1_500;
/** About as long as one compile may run. */
const BUSY_TIMEOUT_MS = 60_000;

const isBusy = (result: KernelResult) => !result.ok && result.reason === "busy";

/**
 * The compiled model: the stored result if this source was compiled before, or else a compile on
 * the user's kernel container, waiting for a compile of the same model to finish. The caller must
 * already have checked that the user may read these files. `modelId` keeps two compiles of the
 * same model from running at once.
 */
export async function compileOnServer(
  userId: string,
  modelId: string,
  request: KernelRequest,
): Promise<KernelResult> {
  const geometry = { ...request, files: geometryFiles(request.files) };
  const key = compiledKey(userId, modelId, geometry);
  try {
    const deadline = Date.now() + BUSY_TIMEOUT_MS;
    let result = await compileOnce(userId, modelId, key, geometry);
    while (isBusy(result) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
      result = await compileOnce(userId, modelId, key, geometry);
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

async function compileOnce(
  userId: string,
  modelId: string,
  key: string,
  request: KernelRequest,
): Promise<KernelResult> {
  const kernel = env.KERNEL.getByName(userId);
  const stored = await readCompiled(key);
  if (stored) {
    if (request.views.length === 0) return { ...stored, views: [] };
    const { views, imageSize } = request;
    const rendered = await kernel.render(userId, modelId, stored.stl, views, imageSize);
    return rendered.ok ? { ...stored, views: rendered.views } : rendered;
  }
  const result = await kernel.compile(userId, modelId, request);
  if (result.ok) await storeCompiled(key, result);
  return result;
}
