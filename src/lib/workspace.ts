/** Workspace types shared by the server and the Studio. Safe to import from the browser. */
import type { Diagnostic, GeometryStats } from "./kernel";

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
