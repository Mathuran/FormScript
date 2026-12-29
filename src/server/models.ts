import { redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { cadModels } from "../db/schema";
import { LANGUAGE_INFO, MAX_FILE_LENGTH, isKernelLanguage } from "../lib/kernel";
import { getSession } from "../lib/session";
import { LICENSES, isLicense, isVisibility } from "../lib/sharing";
import { storeExport } from "./exports";
import {
  forkReadable,
  forkedFrom,
  setLicense,
  setVisibility,
  shareUrl,
  thumbnailKey,
} from "./sharing";
import { deleteCompiled } from "./kernel/compiled-folder";
import { createModel, revert, workspace } from "./workspace";
import { getHead, listVersions } from "./workspace/versions";
import type { Actor } from "./workspace";
import type { KernelLanguage } from "../lib/kernel";
import type { VersionSummary } from "../lib/workspace";

export const MAX_TITLE_LENGTH = 100;
/** Older prompts are dropped, so a long editing session can always be saved. */
const MAX_PROMPTS = 100;

export interface SaveModelInput {
  /** Omit to create a new model. */
  id?: string;
  title: string;
  scadCode: string;
  /** Only used when creating. Defaults to OpenSCAD. */
  language?: KernelLanguage;
  promptHistory: Array<string>;
  /** The version the code on screen was made from. Needed to save over an existing model. */
  baseVersion?: number;
}

/** Expected failures are returned, not thrown, so `error` is always safe to show the user. */
export type ModelResult<T> = ({ ok: true } & T) | { ok: false; error: string };

// Mutations return these rather than redirecting, which would discard the model on screen.
const SIGNED_OUT = { ok: false, error: "Your session has expired. Log in again." } as const;
const NOT_FOUND = { ok: false, error: "That model no longer exists." } as const;

/** Changes made in the browser are credited to the Studio. */
const studio = (userId: string): Actor => ({ userId, kind: "person", label: "Studio" });

async function getUserId() {
  return (await getSession())?.user.id ?? null;
}

/** Matches a model only if it belongs to this user. */
const owned = (modelId: string, userId: string) =>
  and(eq(cadModels.id, modelId), eq(cadModels.userId, userId));

async function findOwned(modelId: string, userId: string) {
  const [model] = await drizzle(env.DB)
    .select()
    .from(cadModels)
    .where(owned(modelId, userId))
    .limit(1);
  return model ?? null;
}

function validateId(modelId: unknown) {
  if (typeof modelId !== "string") throw new Error("Expected a model id.");
  return modelId;
}

function validateModel(input: unknown): SaveModelInput {
  if (typeof input !== "object" || input === null) throw new Error("Expected a model.");
  const { id, title, scadCode, language, promptHistory, baseVersion } = input as Record<
    string,
    unknown
  >;
  if (language !== undefined && !isKernelLanguage(language)) {
    throw new Error("Expected openscad, build123d or jscad.");
  }

  if (id !== undefined && typeof id !== "string") throw new Error("Expected id to be text.");
  if (typeof title !== "string" || !title.trim() || title.length > MAX_TITLE_LENGTH) {
    throw new Error(`Expected a title of 1 to ${MAX_TITLE_LENGTH} characters.`);
  }
  if (typeof scadCode !== "string" || scadCode.length > MAX_FILE_LENGTH) {
    throw new Error(`Expected at most ${MAX_FILE_LENGTH} characters of code.`);
  }
  if (!Array.isArray(promptHistory) || !promptHistory.every((item) => typeof item === "string")) {
    throw new Error("Expected the prompt history to be a list of text.");
  }
  if (
    baseVersion !== undefined &&
    (typeof baseVersion !== "number" || !Number.isInteger(baseVersion))
  ) {
    throw new Error("Expected baseVersion to be a version number.");
  }
  return {
    ...(id === undefined ? {} : { id }),
    ...(baseVersion === undefined ? {} : { baseVersion }),
    title: title.trim(),
    scadCode,
    ...(language === undefined ? {} : { language }),
    promptHistory: promptHistory.slice(-MAX_PROMPTS),
  };
}

function parsePromptHistory(json: string): Array<string> {
  const parsed: unknown = JSON.parse(json);
  return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
}

/** The signed-in user's library, most recently changed first. */
export const listModels = createServerFn({ method: "GET" }).handler(async () => {
  const userId = await getUserId();
  if (!userId) throw redirect({ to: "/login" });

  return drizzle(env.DB)
    .select({
      id: cadModels.id,
      title: cadModels.title,
      language: cadModels.language,
      updatedAt: cadModels.updatedAt,
      visibility: cadModels.visibility,
    })
    .from(cadModels)
    .where(eq(cadModels.userId, userId))
    .orderBy(desc(cadModels.updatedAt));
});

/** One of the signed-in user's models, or null if it does not exist or belongs to someone else. */
export const getModel = createServerFn({ method: "GET" })
  .validator(validateId)
  .handler(async ({ data: modelId }) => {
    const userId = await getUserId();
    if (!userId) throw redirect({ to: "/login" });

    const model = await findOwned(modelId, userId);
    if (!model) return null;
    const head = await getHead(env.DB, modelId);
    const { id, title, promptHistoryJson, visibility, license, shareSlug, language } = model;
    // From one row, so the code on screen is always the code of the version it is saved against.
    const entryFile = head?.summary.entryFile ?? model.entryFile;
    const scadCode = head?.files[entryFile] ?? model.scadCode;
    return {
      id,
      title,
      scadCode,
      language,
      entryFile,
      visibility,
      license,
      shareUrl: shareSlug && visibility !== "private" ? shareUrl(shareSlug) : null,
      forkedFrom: await forkedFrom(model, userId),
      promptHistory: parsePromptHistory(promptHistoryJson),
      version: head?.summary ?? null,
      fileCount: head ? Object.keys(head.files).length : 1,
    };
  });

/**
 * Creates a model, or saves the Studio's changes to one. A change to the code becomes a new
 * version, compiled on the server afterwards; the outcome reaches the Studio over its live channel.
 */
export const saveModel = createServerFn({ method: "POST" })
  .validator(validateModel)
  .handler(async ({ data }): Promise<ModelResult<{ id: string; version: number }>> => {
    const userId = await getUserId();
    if (!userId) return SIGNED_OUT;

    const { id, title, scadCode, language = "openscad", promptHistory } = data;
    const promptHistoryJson = JSON.stringify(promptHistory);

    if (id === undefined) {
      const entry = LANGUAGE_INFO[language].defaultEntry;
      const created = await createModel(studio(userId), {
        title,
        language,
        files: { [entry]: scadCode },
        entry,
        promptHistoryJson,
        message: "Created in the Studio",
      });
      return created.ok ? { ok: true, id: created.id, version: 1 } : created;
    }

    const model = await findOwned(id, userId);
    if (!model) return NOT_FOUND;
    const result = await workspace(id).write(id, studio(userId), {
      changes: { [model.entryFile]: scadCode },
      message: "Saved in the Studio",
      ...(data.baseVersion === undefined ? {} : { baseVersion: data.baseVersion }),
    });
    if (!result.ok) {
      if (!result.conflict) return { ok: false, error: result.error };
      const { number, author } = result.conflict;
      return {
        ok: false,
        error: `Not saved: ${author.label} saved version ${number} while you were editing. Load it or keep yours, then save again.`,
      };
    }
    // The title and prompts describe the model, not its files, so they are not versioned.
    await drizzle(env.DB)
      .update(cadModels)
      .set({ title, promptHistoryJson })
      .where(owned(id, userId));
    return { ok: true, id, version: result.version.number };
  });

/**
 * Copies a model the user can see, with all its files, as a new private model of theirs: their
 * own, or anyone's unlisted or public model. `data` is a model id or a share slug.
 */
export const forkModel = createServerFn({ method: "POST" })
  .validator(validateId)
  .handler(async ({ data: ref }): Promise<ModelResult<{ id: string }>> => {
    const userId = await getUserId();
    if (!userId) return SIGNED_OUT;
    return forkReadable(studio(userId), ref, MAX_TITLE_LENGTH);
  });

function validateVisibility(input: unknown) {
  if (typeof input !== "object" || input === null) throw new Error("Expected a visibility.");
  const { modelId, visibility } = input as Record<string, unknown>;
  if (typeof modelId !== "string" || !isVisibility(visibility)) {
    throw new Error("Expected a model id and private, unlisted or public.");
  }
  return { modelId, visibility };
}

/** Sets who can see one of the user's models, and returns its share link if it has one. */
export const setModelVisibility = createServerFn({ method: "POST" })
  .validator(validateVisibility)
  .handler(async ({ data: { modelId, visibility } }) => {
    const userId = await getUserId();
    if (!userId) return SIGNED_OUT;
    return setVisibility(modelId, userId, visibility);
  });

function validateLicense(input: unknown) {
  if (typeof input !== "object" || input === null) throw new Error("Expected a license.");
  const { modelId, license } = input as Record<string, unknown>;
  if (typeof modelId !== "string" || !isLicense(license)) {
    throw new Error(`Expected a model id and one of ${LICENSES.join(", ")}.`);
  }
  return { modelId, license };
}

/** Sets the open license people get when the user shares one of their models. */
export const setModelLicense = createServerFn({ method: "POST" })
  .validator(validateLicense)
  .handler(async ({ data: { modelId, license } }) => {
    const userId = await getUserId();
    if (!userId) return SIGNED_OUT;
    return setLicense(modelId, userId, license);
  });

export const deleteModel = createServerFn({ method: "POST" })
  .validator(validateId)
  .handler(async ({ data: modelId }): Promise<ModelResult<object>> => {
    const userId = await getUserId();
    if (!userId) return SIGNED_OUT;

    // Files and versions go with it (ON DELETE CASCADE).
    const rows = await drizzle(env.DB)
      .delete(cadModels)
      .where(owned(modelId, userId))
      .returning({ id: cadModels.id });
    if (rows.length === 0) return NOT_FOUND;
    await Promise.all([
      env.EXPORTS.delete(thumbnailKey(modelId)),
      deleteCompiled(env.EXPORTS, userId, modelId),
    ]);
    return { ok: true };
  });

/** The newest versions of one of the user's models, newest first. */
export const getModelHistory = createServerFn({ method: "GET" })
  .validator(validateId)
  .handler(async ({ data: modelId }): Promise<Array<VersionSummary>> => {
    const userId = await getUserId();
    if (!userId || !(await findOwned(modelId, userId))) return [];
    return listVersions(env.DB, modelId, 20);
  });

function validateRestore(input: unknown) {
  if (typeof input !== "object" || input === null) throw new Error("Expected a version.");
  const { modelId, number } = input as Record<string, unknown>;
  if (typeof modelId !== "string" || typeof number !== "number" || !Number.isInteger(number)) {
    throw new Error("Expected a model id and a version number.");
  }
  return { modelId, number };
}

/** Makes an older version current again, as a new version, so nothing is lost. */
export const restoreVersion = createServerFn({ method: "POST" })
  .validator(validateRestore)
  .handler(async ({ data: { modelId, number } }): Promise<ModelResult<{ version: number }>> => {
    const userId = await getUserId();
    if (!userId) return SIGNED_OUT;
    if (!(await findOwned(modelId, userId))) return NOT_FOUND;

    const result = await revert(modelId, studio(userId), number);
    return result.ok ? { ok: true, version: result.version.number } : result;
  });

/**
 * A one-hour download link for the saved model as a STEP file, which only B-rep kernels such as
 * build123d make. Compiles the newest version on the user's kernel.
 */
export const exportStep = createServerFn({ method: "POST" })
  .validator(validateId)
  .handler(async ({ data: modelId }): Promise<ModelResult<{ url: string }>> => {
    const userId = await getUserId();
    if (!userId) return SIGNED_OUT;
    const model = await findOwned(modelId, userId);
    if (!model) return NOT_FOUND;
    const compiled = await workspace(modelId).compileHead(modelId, userId, {
      views: [],
      imageSize: 512,
      wait: true,
    });
    if (!compiled) return { ok: false, error: "This model has no versions yet." };
    if (!compiled.result.ok) {
      return {
        ok: false,
        error:
          compiled.result.reason === "source"
            ? "The saved version does not compile, so there is no STEP file."
            : compiled.result.message,
      };
    }
    if (!compiled.result.step) {
      return { ok: false, error: "STEP export needs a build123d model." };
    }
    const link = await storeExport(compiled.result.step, model.title, compiled.version, "step");
    return { ok: true, url: link.url };
  });

export function copyTitle(title: string) {
  const suffix = " (copy)";
  return title.slice(0, MAX_TITLE_LENGTH - suffix.length) + suffix;
}
