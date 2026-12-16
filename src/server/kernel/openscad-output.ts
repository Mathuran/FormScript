import type { Diagnostic, GeometryStats, Point3 } from "../../lib/kernel";

// For example: ERROR: Parser error: syntax error in file lib/gears.scad, line 12
const MESSAGE = /^(ERROR|WARNING|DEPRECATED): (.*?)(?: in file "?(.+?)"?, line (\d+))?\s*$/;
const ECHO = /^ECHO: (.*)$/;

/** Reads OpenSCAD's console output. TRACE lines repeat the error above them, so they are skipped. */
export function parseConsole(log: string) {
  const diagnostics: Array<Diagnostic> = [];
  const echoes: Array<string> = [];
  for (const line of log.split("\n")) {
    const echo = ECHO.exec(line);
    if (echo?.[1] !== undefined) {
      echoes.push(echo[1]);
      continue;
    }
    const match = MESSAGE.exec(line);
    if (!match) continue;
    const [, level, message = "", file, lineNumber] = match;
    diagnostics.push({
      severity: level === "ERROR" ? "error" : "warning",
      message,
      ...(file === undefined ? {} : { file }),
      ...(lineNumber === undefined ? {} : { line: Number(lineNumber) }),
    });
  }
  return { diagnostics, echoes };
}

interface Summary {
  geometry?: {
    bounding_box?: { min?: unknown; max?: unknown; size?: unknown };
    facets?: unknown;
    simple?: unknown;
  };
}

/** OpenSCAD writes points as [x, y, z]. */
function toPoint(value: unknown): Point3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [x, y, z] = value as Array<unknown>;
  if (typeof x !== "number" || typeof y !== "number" || typeof z !== "number") return null;
  return { x, y, z };
}

/** The volume enclosed by a binary STL, by summing signed tetrahedra from the origin. */
export function stlVolume(stl: ArrayBuffer): number {
  const view = new DataView(stl);
  if (stl.byteLength < 84) return 0;
  const count = view.getUint32(80, true);
  if (84 + count * 50 > stl.byteLength) return 0;
  let sixVolume = 0;
  for (let i = 0; i < count; i++) {
    // Skip the 12-byte normal; then three vertices of three little-endian floats.
    const at = 84 + i * 50 + 12;
    const f = (index: number) => view.getFloat32(at + index * 4, true);
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [
      f(0),
      f(1),
      f(2),
      f(3),
      f(4),
      f(5),
      f(6),
      f(7),
      f(8),
    ];
    sixVolume += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return Math.abs(sixVolume) / 6;
}

/** Combines OpenSCAD's --summary-file JSON with the STL. Null if the summary lacks geometry. */
export function readStats(summaryJson: string, stl: ArrayBuffer): GeometryStats | null {
  let summary: Summary;
  try {
    summary = JSON.parse(summaryJson) as Summary;
  } catch {
    return null;
  }
  const box = summary.geometry?.bounding_box;
  const [min, max, size] = [toPoint(box?.min), toPoint(box?.max), toPoint(box?.size)];
  const facets = summary.geometry?.facets;
  if (!min || !max || !size || typeof facets !== "number") return null;
  return {
    boundingBox: { min, max, size },
    volume: Math.round(stlVolume(stl) * 1000) / 1000,
    triangles: facets,
    manifold: summary.geometry?.simple === true,
  };
}
