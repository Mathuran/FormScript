import { createHash } from "node:crypto";
import { env } from "cloudflare:workers";
import * as z from "zod";
import dockerfile from "../../../containers/kernel/Dockerfile?raw";
import bosl2Version from "../../../containers/kernel/libraries/BOSL2/version.scad?raw";
import build123dRunner from "../../../containers/kernel/run_build123d.py?raw";
import jscadRunner from "../../../containers/kernel/run_jscad.cjs?raw";
import { compiledFolder } from "./compiled-folder";
import type { KernelRequest, KernelResult } from "../../lib/kernel";

/**
 * Raise this when a change in src/server/kernel would give a different result for the same
 * source, such as new compiler flags or a new field in a stored result. Changes to the kernel
 * image are picked up on their own, through KERNEL_VERSION.
 */
const COMPILER_REVISION = 1;

const digest = (parts: ReadonlyArray<unknown>) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** Identifies the kernel image and this code, so results never outlive the kernel they came from. */
export const KERNEL_VERSION = digest([
  COMPILER_REVISION,
  dockerfile,
  build123dRunner,
  jscadRunner,
  bosl2Version,
]);

/** Facts about a design that are not geometry. No kernel sees it, so changing it compiles nothing. */
const DESIGN_FILE = "formscript.json";

/** The files that decide a model's geometry. */
export function geometryFiles(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([path]) => path !== DESIGN_FILE));
}

/** A successful compile without its pictures. */
export type CompiledModel = Omit<Extract<KernelResult, { ok: true }>, "views">;

const point = z.object({ x: z.number(), y: z.number(), z: z.number() });
/** Everything in a CompiledModel but its binary files. */
const detailsSchema = z.object({
  hasStep: z.boolean(),
  stats: z.object({
    boundingBox: z.object({ min: point, max: point, size: point }),
    volume: z.number(),
    triangles: z.number(),
    manifold: z.boolean(),
  }),
  diagnostics: z.array(
    z.object({
      severity: z.enum(["error", "warning"]),
      message: z.string(),
      file: z.string().exactOptional(),
      line: z.number().exactOptional(),
    }),
  ),
  echoes: z.array(z.string()),
  compileMs: z.number(),
});

/** Where the result of a compile is kept. `request.files` must hold geometry files only. */
export function compiledKey(
  userId: string,
  modelId: string,
  { language, entry, files }: Pick<KernelRequest, "language" | "entry" | "files">,
) {
  const sources = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1));
  return `${compiledFolder(userId, modelId)}${digest([KERNEL_VERSION, language, entry, sources])}`;
}

/** A stored result, or null if there is none. A storage failure only costs a compile. */
export async function readCompiled(key: string): Promise<CompiledModel | null> {
  try {
    const stored = await env.EXPORTS.get(`${key}.json`);
    if (!stored) return null;
    const details = detailsSchema.safeParse(await stored.json());
    if (!details.success) return null;
    const { hasStep, ...rest } = details.data;
    const [stl, step] = await Promise.all([
      env.EXPORTS.get(`${key}.stl`),
      hasStep ? env.EXPORTS.get(`${key}.step`) : null,
    ]);
    if (!stl || (hasStep && !step)) return null;
    return {
      ok: true,
      ...rest,
      stl: await stl.arrayBuffer(),
      ...(step ? { step: await step.arrayBuffer() } : {}),
    };
  } catch (error) {
    console.error("Could not read a stored compile", error);
    return null;
  }
}

export async function storeCompiled(key: string, compiled: CompiledModel) {
  const { stl, step, stats, diagnostics, echoes, compileMs } = compiled;
  const details: z.infer<typeof detailsSchema> = {
    hasStep: step !== undefined,
    stats,
    diagnostics,
    echoes,
    compileMs,
  };
  try {
    await Promise.all([
      env.EXPORTS.put(`${key}.stl`, stl, { httpMetadata: { contentType: "model/stl" } }),
      step
        ? env.EXPORTS.put(`${key}.step`, step, { httpMetadata: { contentType: "model/step" } })
        : null,
    ]);
    // Written last: once it exists, so do the files it describes.
    await env.EXPORTS.put(`${key}.json`, JSON.stringify(details), {
      httpMetadata: { contentType: "application/json" },
    });
  } catch (error) {
    console.error("Could not store a compile", error);
  }
}
