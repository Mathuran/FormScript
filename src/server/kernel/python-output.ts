import type { Diagnostic, Point3 } from "../../lib/kernel";

export type PythonResult =
  | {
      ok: true;
      bbox: { min: Point3; max: Point3; size: Point3 };
      volume: number;
      echoes: Array<string>;
    }
  | { ok: false; diagnostics: Array<Diagnostic>; echoes: Array<string> };

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function point(value: unknown): Point3 | null {
  if (typeof value !== "object" || value === null) return null;
  const { x, y, z } = value as Record<string, unknown>;
  return isNumber(x) && isNumber(y) && isNumber(z) ? { x, y, z } : null;
}

function diagnostic(value: unknown): Diagnostic | null {
  if (typeof value !== "object" || value === null) return null;
  const { severity, message, file, line } = value as Record<string, unknown>;
  if (typeof message !== "string") return null;
  return {
    severity: severity === "warning" ? "warning" : "error",
    message: message.slice(0, 2_000),
    ...(typeof file === "string" ? { file } : {}),
    ...(isNumber(line) ? { line } : {}),
  };
}

/**
 * Reads result.json from containers/kernel/run_build123d.py, or from run_jscad.cjs, which writes
 * the same format. The model's own code runs in the
 * same process, so nothing in it is trusted: every field is checked, and null means unreadable.
 */
export function readPythonResult(json: string): PythonResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const result = parsed as Record<string, unknown>;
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
  const box = result.bbox as Record<string, unknown> | undefined;
  const [min, max, size] = [point(box?.min), point(box?.max), point(box?.size)];
  if (!min || !max || !size || !isNumber(result.volume)) return null;
  return { ok: true, bbox: { min, max, size }, volume: result.volume, echoes };
}
