/** Workspace types shared by the server and the Studio. Safe to import from the browser. */
import { isRecord } from "./guards";
import type { Diagnostic, GeometryStats, Point3 } from "./kernel";

/** The outcome of the server compile of one version. */
export type ModelCheck =
  | { status: "passed"; stats: GeometryStats; warnings: Array<Diagnostic> }
  | { status: "failed"; diagnostics: Array<Diagnostic> }
  /** The compile could not run, for example because of a limit. Not stored. */
  | { status: "skipped"; message: string };

export interface Author {
  kind: "person" | "agent";
  /** Such as "Studio", "Claude via MCP" or "CLI key: laptop". */
  label: string;
}

export interface VersionSummary {
  number: number;
  author: Author;
  message: string;
  /** Milliseconds since the epoch. */
  createdAt: number;
  entryFile: string;
  /** Null until the server compile of this version has finished. */
  check: ModelCheck | null;
}

/** What a model's live channel sends to the Studio. */
export type LiveMessage =
  /** Sent on connect: the newest version and the source of its entry file. */
  | { type: "hello"; head: VersionSummary | null; entrySource: string | null }
  | { type: "version"; version: VersionSummary; entrySource: string }
  | { type: "check"; number: number; check: ModelCheck };

// Guards for workspace data that arrives as JSON: stored checks and live channel messages.

const isOptional = <T>(
  value: unknown,
  guard: (item: unknown) => item is T,
): value is T | undefined => value === undefined || guard(value);

const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => typeof value === "number";

const isArrayOf = <T>(value: unknown, guard: (item: unknown) => item is T): value is Array<T> =>
  Array.isArray(value) && value.every(guard);

function isPoint3(value: unknown): value is Point3 {
  return isRecord(value) && isNumber(value.x) && isNumber(value.y) && isNumber(value.z);
}

function isGeometryStats(value: unknown): value is GeometryStats {
  if (!isRecord(value) || !isRecord(value.boundingBox)) return false;
  const { min, max, size } = value.boundingBox;
  return (
    isPoint3(min) &&
    isPoint3(max) &&
    isPoint3(size) &&
    isNumber(value.volume) &&
    isNumber(value.triangles) &&
    typeof value.manifold === "boolean"
  );
}

function isDiagnostic(value: unknown): value is Diagnostic {
  return (
    isRecord(value) &&
    (value.severity === "error" || value.severity === "warning") &&
    isString(value.message) &&
    isOptional(value.file, isString) &&
    isOptional(value.line, isNumber)
  );
}

export function isModelCheck(value: unknown): value is ModelCheck {
  if (!isRecord(value)) return false;
  switch (value.status) {
    case "passed":
      return isGeometryStats(value.stats) && isArrayOf(value.warnings, isDiagnostic);
    case "failed":
      return isArrayOf(value.diagnostics, isDiagnostic);
    case "skipped":
      return isString(value.message);
    default:
      return false;
  }
}

function isVersionSummary(value: unknown): value is VersionSummary {
  return (
    isRecord(value) &&
    isNumber(value.number) &&
    isRecord(value.author) &&
    (value.author.kind === "person" || value.author.kind === "agent") &&
    isString(value.author.label) &&
    isString(value.message) &&
    isNumber(value.createdAt) &&
    isString(value.entryFile) &&
    (value.check === null || isModelCheck(value.check))
  );
}

export function isLiveMessage(value: unknown): value is LiveMessage {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case "hello":
      return (
        (value.head === null || isVersionSummary(value.head)) &&
        (value.entrySource === null || isString(value.entrySource))
      );
    case "version":
      return isVersionSummary(value.version) && isString(value.entrySource);
    case "check":
      return isNumber(value.number) && isModelCheck(value.check);
    default:
      return false;
  }
}
