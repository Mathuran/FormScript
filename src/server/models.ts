import { redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { and, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { cadModels } from "../db/schema";
import { getSession } from "../lib/session";
import { readRecordedCheck } from "./model-check";

export const MAX_TITLE_LENGTH = 100;
const MAX_CODE_LENGTH = 200_000;
/** Older prompts are dropped, so a long editing session can always be saved. */
const MAX_PROMPTS = 100;

export interface SaveModelInput {
  /** Omit to create a new model. */
  id?: string;
  title: string;
  scadCode: string;
  promptHistory: Array<string>;
}

/** Expected failures are returned, not thrown, so `error` is always safe to show the user. */
export type ModelResult<T> = ({ ok: true } & T) | { ok: false; error: string };

// Mutations return these rather than redirecting, which would discard the model on screen.
const SIGNED_OUT = { ok: false, error: "Your session has expired. Log in again." } as const;
const NOT_FOUND = { ok: false, error: "That model no longer exists." } as const;

async function getUserId() {
  return (await getSession())?.user.id ?? null;
}

/** Matches a model only if it belongs to this user. */
const owned = (modelId: string, userId: string) =>
  and(eq(cadModels.id, modelId), eq(cadModels.userId, userId));

function validateId(modelId: unknown) {
  if (typeof modelId !== "string") throw new Error("Expected a model id.");
  return modelId;
}

function validateModel(input: unknown): SaveModelInput {
  if (typeof input !== "object" || input === null) throw new Error("Expected a model.");
  const { id, title, scadCode, promptHistory } = input as Record<string, unknown>;

  if (id !== undefined && typeof id !== "string") throw new Error("Expected id to be text.");
  if (typeof title !== "string" || !title.trim() || title.length > MAX_TITLE_LENGTH) {
    throw new Error(`Expected a title of 1 to ${MAX_TITLE_LENGTH} characters.`);
  }
  if (typeof scadCode !== "string" || scadCode.length > MAX_CODE_LENGTH) {
    throw new Error(`Expected at most ${MAX_CODE_LENGTH} characters of code.`);
  }
  if (!Array.isArray(promptHistory) || !promptHistory.every((item) => typeof item === "string")) {
    throw new Error("Expected the prompt history to be a list of text.");
  }
  return {
    ...(id === undefined ? {} : { id }),
    title: title.trim(),
    scadCode,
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
    .select({ id: cadModels.id, title: cadModels.title, updatedAt: cadModels.updatedAt })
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

    const [model] = await drizzle(env.DB)
      .select()
      .from(cadModels)
      .where(owned(modelId, userId))
      .limit(1);
    if (!model) return null;
    const { id, title, scadCode, promptHistoryJson, checkStatus, checkJson } = model;
    return {
      id,
      title,
      scadCode,
      promptHistory: parsePromptHistory(promptHistoryJson),
      check: readRecordedCheck(checkStatus, checkJson),
    };
  });

export const saveModel = createServerFn({ method: "POST" })
  .validator(validateModel)
  .handler(async ({ data }): Promise<ModelResult<{ id: string }>> => {
    const userId = await getUserId();
    if (!userId) return SIGNED_OUT;

    const db = drizzle(env.DB);
    const { id, title, scadCode, promptHistory } = data;
    const values = { title, scadCode, promptHistoryJson: JSON.stringify(promptHistory) };

    if (id === undefined) {
      const newId = crypto.randomUUID();
      await db.insert(cadModels).values({ id: newId, userId, ...values });
      return { ok: true, id: newId };
    }
    // A server check describes the code it compiled, so new code drops it.
    const keepIfSameCode = <T>(column: T) =>
      sql`case when ${cadModels.scadCode} = ${scadCode} then ${column} else null end`;
    const rows = await db
      .update(cadModels)
      .set({
        ...values,
        checkStatus: keepIfSameCode(cadModels.checkStatus),
        checkJson: keepIfSameCode(cadModels.checkJson),
        checkedAt: keepIfSameCode(cadModels.checkedAt),
      })
      .where(owned(id, userId))
      .returning({ id: cadModels.id });
    return rows.length > 0 ? { ok: true, id } : NOT_FOUND;
  });

/**
 * Copies one of the user's models. Models are private, so only the owner can fork one: allowing
 * any id would let a user read someone else's model by copying it.
 */
export const forkModel = createServerFn({ method: "POST" })
  .validator(validateId)
  .handler(async ({ data: modelId }): Promise<ModelResult<{ id: string }>> => {
    const userId = await getUserId();
    if (!userId) return SIGNED_OUT;

    const db = drizzle(env.DB);
    const [source] = await db.select().from(cadModels).where(owned(modelId, userId)).limit(1);
    if (!source) return NOT_FOUND;

    const id = crypto.randomUUID();
    const { title, description, scadCode, promptHistoryJson } = source;
    await db.insert(cadModels).values({
      id,
      userId,
      title: copyTitle(title),
      description,
      scadCode,
      promptHistoryJson,
    });
    return { ok: true, id };
  });

export const deleteModel = createServerFn({ method: "POST" })
  .validator(validateId)
  .handler(async ({ data: modelId }): Promise<ModelResult<object>> => {
    const userId = await getUserId();
    if (!userId) return SIGNED_OUT;

    const rows = await drizzle(env.DB)
      .delete(cadModels)
      .where(owned(modelId, userId))
      .returning({ id: cadModels.id });
    return rows.length > 0 ? { ok: true } : NOT_FOUND;
  });

export function copyTitle(title: string) {
  const suffix = " (copy)";
  return title.slice(0, MAX_TITLE_LENGTH - suffix.length) + suffix;
}
