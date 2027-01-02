import { env, waitUntil } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { cadModels, modelFiles, modelVersions } from "../../db/schema";
import { checkModelFiles } from "../../lib/design";
import { getHead, getVersion } from "./versions";
import type { KernelLanguage } from "../../lib/kernel";
import type { Result } from "../../lib/result";
import type { License } from "../../lib/sharing";
import type {
  Actor,
  CompileOptions,
  FileChange,
  WriteRequest,
  WriteResult,
} from "./model-workspace";

export type { Actor, CompileOptions, FileChange, WriteRequest, WriteResult };

/** The workspace that owns a model. Every change to a model's files goes through it. */
export const workspace = (modelId: string) => env.WORKSPACE.getByName(modelId);

export interface NewModel {
  title: string;
  /** Defaults to OpenSCAD. */
  language?: KernelLanguage;
  description?: string;
  files: Record<string, string>;
  entry: string;
  promptHistoryJson?: string;
  /** The model this one copies. */
  forkedFromId?: string;
  /** Defaults to CC0. A fork keeps its original's license. */
  license?: License;
  /** Recorded on version 1. */
  message: string;
}

/** How a write is compiled when the caller does not wait for it: a check with no pictures. */
const BACKGROUND_CHECK: CompileOptions = { views: [], imageSize: 512, wait: false };

/**
 * Creates a model owned by `actor.userId` with its files and first version, then compiles it on
 * the server after the response. Returns the new id, or why the files are not valid.
 */
export async function createModel(
  actor: Actor,
  model: NewModel,
  { checkInBackground = true }: { checkInBackground?: boolean } = {},
): Promise<Result<{ id: string }>> {
  const language = model.language ?? "openscad";
  const problem = checkModelFiles(model.files, model.entry, language);
  if (problem) return { ok: false, error: problem };

  const id = crypto.randomUUID();
  const db = drizzle(env.DB);
  const fileRows = Object.entries(model.files).map(([path, content]) => ({
    modelId: id,
    path,
    content,
  }));
  await db.batch([
    db.insert(cadModels).values({
      id,
      userId: actor.userId,
      title: model.title,
      description: model.description ?? "",
      scadCode: model.files[model.entry] ?? "",
      promptHistoryJson: model.promptHistoryJson ?? "[]",
      entryFile: model.entry,
      language,
      headVersion: 1,
      forkedFromId: model.forkedFromId ?? null,
      ...(model.license ? { license: model.license } : {}),
    }),
    db.insert(modelFiles).values(fileRows),
    db.insert(modelVersions).values({
      modelId: id,
      number: 1,
      filesJson: JSON.stringify(model.files),
      entryFile: model.entry,
      message: model.message,
      authorKind: actor.kind,
      authorLabel: actor.label,
    }),
  ]);
  if (checkInBackground) waitUntil(workspace(id).compileVersion(id, actor.userId, 1));
  return { ok: true, id };
}

/** Writes an older version's files as a new version. The caller must have checked ownership. */
export async function revert(
  modelId: string,
  actor: Actor,
  number: number,
  options: CompileOptions = BACKGROUND_CHECK,
) {
  const target = await getVersion(env.DB, modelId, number);
  if (!target) return { ok: false as const, error: `Version ${number} does not exist.` };
  const head = await getHead(env.DB, modelId);
  if (!head) return { ok: false as const, error: "This model has no versions yet." };
  const changes: Record<string, string | null> = { ...target.files };
  for (const path of Object.keys(head.files)) {
    if (!(path in target.files)) changes[path] = null;
  }
  return workspace(modelId).write(
    modelId,
    actor,
    {
      changes,
      entry: target.entryFile,
      baseVersion: head.summary.number,
      message: `Restored version ${number}`,
    },
    options,
  );
}
