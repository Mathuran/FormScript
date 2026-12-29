import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { modelFiles, modelVersions } from "../../db/schema";
import { isRecord } from "../../lib/guards";
import { isModelCheck } from "../../lib/workspace";
import type { KernelResult } from "../../lib/kernel";
import type { ModelCheck, VersionSummary } from "../../lib/workspace";

export type VersionRow = typeof modelVersions.$inferSelect;

/** What the Studio and agents see of a server compile. */
export function toCheck(result: KernelResult): ModelCheck {
  if (result.ok) return { status: "passed", stats: result.stats, warnings: result.diagnostics };
  if (result.reason === "source") return { status: "failed", diagnostics: result.diagnostics };
  return { status: "skipped", message: result.message };
}

function readCheck(row: Pick<VersionRow, "checkStatus" | "checkJson">): ModelCheck | null {
  if (row.checkStatus === null || row.checkJson === null) return null;
  let details: unknown;
  try {
    details = JSON.parse(row.checkJson);
  } catch {
    return null;
  }
  if (!isRecord(details)) return null;
  const check = { status: row.checkStatus, ...details };
  return isModelCheck(check) ? check : null;
}

export function toSummary(row: VersionRow): VersionSummary {
  return {
    number: row.number,
    author: { kind: row.authorKind, label: row.authorLabel },
    message: row.message,
    createdAt: row.createdAt.getTime(),
    entryFile: row.entryFile,
    check: readCheck(row),
  };
}

export function parseFiles(json: string): Record<string, string> {
  const parsed: unknown = JSON.parse(json);
  const files: Record<string, string> = {};
  if (!isRecord(parsed)) return files;
  for (const [path, source] of Object.entries(parsed)) {
    if (typeof source === "string") files[path] = source;
  }
  return files;
}

/** The current files of a model. The caller must have checked access. */
export async function readFiles(db: D1Database, modelId: string) {
  const rows = await drizzle(db)
    .select({ path: modelFiles.path, content: modelFiles.content })
    .from(modelFiles)
    .where(eq(modelFiles.modelId, modelId))
    .orderBy(modelFiles.path);
  return Object.fromEntries(rows.map(({ path, content }) => [path, content]));
}

/** A model's versions, newest first. The caller must have checked access. */
export async function listVersions(db: D1Database, modelId: string, limit = 50) {
  const rows = await drizzle(db)
    .select()
    .from(modelVersions)
    .where(eq(modelVersions.modelId, modelId))
    .orderBy(desc(modelVersions.number))
    .limit(limit);
  return rows.map(toSummary);
}

/** One version with all its files, or null. The caller must have checked access. */
export async function getVersion(db: D1Database, modelId: string, number: number) {
  const [row] = await drizzle(db)
    .select()
    .from(modelVersions)
    .where(and(eq(modelVersions.modelId, modelId), eq(modelVersions.number, number)))
    .limit(1);
  return row ? { ...toSummary(row), files: parseFiles(row.filesJson) } : null;
}

/** The newest version, or null for a model with none. */
export async function getHead(db: D1Database, modelId: string) {
  const [row] = await drizzle(db)
    .select()
    .from(modelVersions)
    .where(eq(modelVersions.modelId, modelId))
    .orderBy(desc(modelVersions.number))
    .limit(1);
  return row ? { summary: toSummary(row), files: parseFiles(row.filesJson) } : null;
}
