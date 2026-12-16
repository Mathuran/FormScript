import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { cadModels } from "../db/schema";
import { getSession } from "../lib/session";
import { compileOnServer } from "./kernel";
import type { Diagnostic, GeometryStats } from "../lib/kernel";

/** The entry file name a single-file model compiles under. */
export const SINGLE_FILE_ENTRY = "main.scad";

export type ModelCheck =
  | { status: "passed"; stats: GeometryStats; warnings: Array<Diagnostic> }
  | { status: "failed"; diagnostics: Array<Diagnostic> }
  /** The check could not run, for example because of a limit. Nothing is recorded. */
  | { status: "skipped"; message: string };

/** Reads a check recorded by checkModel, or null if there is none. */
export function readRecordedCheck(
  status: "passed" | "failed" | null,
  json: string | null,
): ModelCheck | null {
  if (status === null || json === null) return null;
  try {
    const details = JSON.parse(json) as Record<string, unknown>;
    return { status, ...details } as ModelCheck;
  } catch {
    return null;
  }
}

function validateId(modelId: unknown) {
  if (typeof modelId !== "string") throw new Error("Expected a model id.");
  return modelId;
}

/**
 * Compiles the saved version of one of the user's models on the server and records the outcome,
 * so a model's state does not rest only on the browser that saved it.
 */
export const checkModel = createServerFn({ method: "POST" })
  .validator(validateId)
  .handler(async ({ data: modelId }): Promise<ModelCheck> => {
    const userId = (await getSession())?.user.id;
    if (!userId) return { status: "skipped", message: "Your session has expired." };

    const db = drizzle(env.DB);
    const owned = and(eq(cadModels.id, modelId), eq(cadModels.userId, userId));
    const [model] = await db
      .select({ scadCode: cadModels.scadCode })
      .from(cadModels)
      .where(owned)
      .limit(1);
    if (!model) return { status: "skipped", message: "That model no longer exists." };

    const result = await compileOnServer(userId, modelId, {
      language: "openscad",
      files: { [SINGLE_FILE_ENTRY]: model.scadCode },
      entry: SINGLE_FILE_ENTRY,
      views: [],
      imageSize: 512,
    });

    let check: ModelCheck;
    if (result.ok) {
      check = { status: "passed", stats: result.stats, warnings: result.diagnostics };
    } else if (result.reason === "source") {
      check = { status: "failed", diagnostics: result.diagnostics };
    } else {
      return { status: "skipped", message: result.message };
    }

    const { status, ...details } = check;
    // Only if the code is still what was compiled: a newer save gets its own check.
    await db
      .update(cadModels)
      .set({ checkStatus: status, checkJson: JSON.stringify(details), checkedAt: new Date() })
      .where(and(owned, eq(cadModels.scadCode, model.scadCode)));
    return check;
  });
