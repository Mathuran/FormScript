import { isRecord } from "../../lib/guards";
import { MAX_PARTS } from "../../lib/kernel";
import type { Diagnostic, Point3 } from "../../lib/kernel";

interface Measured {
  bbox: { min: Point3; max: Point3; size: Point3 };
  volume: number;
}

export interface ReportedPart extends Measured {
  name: string;
  triangles: number;
}

export type PythonResult =
  | (Measured & {
      ok: true;
      /** In the order of their triangles. Empty from a kernel image older than named parts. */
      parts: Array<ReportedPart>;
      echoes: Array<string>;
    })
  | { ok: false; diagnostics: Array<Diagnostic>; echoes: Array<string> };

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function point(value: unknown): Point3 | null {
  if (!isRecord(value)) return null;
  const { x, y, z } = value;
  return isNumber(x) && isNumber(y) && isNumber(z) ? { x, y, z } : null;
}

function diagnostic(value: unknown): Diagnostic | null {
  if (!isRecord(value)) return null;
  const { severity, message, file, line } = value;
  if (typeof message !== "string") return null;
  return {
    severity: severity === "warning" ? "warning" : "error",
    message: message.slice(0, 2_000),
    ...(typeof file === "string" ? { file } : {}),
    ...(isNumber(line) ? { line } : {}),
  };
}

function measured(value: Record<string, unknown>): Measured | null {
  const { bbox } = value;
  if (!isRecord(bbox)) return null;
  const [min, max, size] = [point(bbox.min), point(bbox.max), point(bbox.size)];
  if (!min || !max || !size || !isNumber(value.volume)) return null;
  return { bbox: { min, max, size }, volume: value.volume };
}

function reportedPart(value: unknown): ReportedPart | null {
  if (!isRecord(value)) return null;
  const size = measured(value);
  const { name, triangles } = value;
  if (!size || typeof name !== "string" || !isNumber(triangles)) return null;
  if (!Number.isInteger(triangles) || triangles < 1) return null;
  return { ...size, name, triangles };
}

/**
 * Reads result.json from containers/kernel/run_build123d.py, or from run_jscad.cjs, which writes
 * the same format. The model's own code runs in the
 * same process, so nothing in it is trusted: every field is checked, and null means unreadable.
 */
export function readPythonResult(json: string): PythonResult | null {
  let result: unknown;
  try {
    result = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(result)) return null;
  const echoes = Array.isArray(result.echoes)
    ? result.echoes.filter((line): line is string => typeof line === "string").slice(-200)
    : [];
  if (result.ok !== true) {
    const diagnostics = Array.isArray(result.diagnostics)
      ? result.diagnostics.map(diagnostic).filter((item): item is Diagnostic => item !== null)
      : [];
    return {
      ok: false,
      diagnostics:
        diagnostics.length > 0
          ? diagnostics
          : [{ severity: "error", message: "The build failed." }],
      echoes,
    };
  }
  const whole = measured(result);
  if (!whole) return null;
  const listed = Array.isArray(result.parts) ? result.parts.map(reportedPart) : [];
  const parts = listed.filter((part): part is ReportedPart => part !== null);
  if (parts.length !== listed.length || parts.length > MAX_PARTS) return null;
  return { ok: true, ...whole, parts, echoes };
}
