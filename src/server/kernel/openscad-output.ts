import { isRecord } from "../../lib/guards";
import { MAX_PARTS } from "../../lib/kernel";
import type { Diagnostic, GeometryStats, Point3 } from "../../lib/kernel";

// For example: part = "all"; // [all, base, lid]
const PART_CHOICE = /^[ \t]*part\s*=\s*"all"\s*;[ \t]*\/\/[ \t]*\[([^\]\n]*)\]/m;
const PART_VALUE = /^[A-Za-z0-9 _.-]+$/;

/**
 * The values of `part` an OpenSCAD model lists besides "all", each of which shows one named part.
 * Empty for a model without that line, or one set to show a single part. A string says what is
 * wrong with the line.
 */
export function listedParts(source: string): Array<string> | string {
  const list = PART_CHOICE.exec(source)?.[1];
  if (list === undefined) return [];
  // A choice can carry a label, such as [all:Everything, lid:The lid].
  const values = list.split(",").map((item) => (item.split(":")[0] ?? "").trim());
  const parts = [...new Set(values)].filter((value) => value !== "all" && value !== "");
  const odd = parts.find((value) => !PART_VALUE.test(value));
  if (odd !== undefined)
    return `"${odd}" is not a usable part name. Use letters, digits and dashes.`;
  if (parts.length > MAX_PARTS) {
    return `The model lists ${parts.length} parts, and the limit is ${MAX_PARTS}.`;
  }
  return parts;
}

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

/** OpenSCAD writes points as [x, y, z]. */
function toPoint(value: unknown): Point3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [x, y, z] = value as Array<unknown>;
  if (typeof x !== "number" || typeof y !== "number" || typeof z !== "number") return null;
  return { x, y, z };
}

interface StlMesh {
  triangles: number;
  volume: number;
  /** Closed and consistently oriented: every directed edge is matched by its reverse exactly once. */
  manifold: boolean;
}

/**
 * Reads a binary STL, or a run of its triangles: the triangle count, enclosed volume (signed
 * tetrahedra) and whether it is watertight.
 */
export function analyzeStl(stl: ArrayBuffer, first = 0, length?: number): StlMesh {
  const view = new DataView(stl);
  if (stl.byteLength < 84) return { triangles: 0, volume: 0, manifold: false };
  const count = length ?? view.getUint32(80, true) - first;
  if (count < 0 || 84 + (first + count) * 50 > stl.byteLength)
    return { triangles: 0, volume: 0, manifold: false };
  const vertexIds = new Map<string, number>();
  const vertexId = (x: number, y: number, z: number) => {
    const key = `${x},${y},${z}`;
    let id = vertexIds.get(key);
    if (id === undefined) {
      id = vertexIds.size;
      vertexIds.set(key, id);
    }
    return id;
  };
  // Directed edge "a>b" counts +1, its reverse "b>a" counts -1 under the key of the smaller id first.
  const edges = new Map<string, number>();
  let directedOk = true;
  const seen = new Set<string>();
  const addEdge = (a: number, b: number) => {
    const directed = `${a}>${b}`;
    if (seen.has(directed)) directedOk = false;
    seen.add(directed);
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  };
  let sixVolume = 0;
  for (let i = 0; i < count; i++) {
    // Skip the 12-byte normal; then three vertices of three little-endian floats.
    const at = 84 + (first + i) * 50 + 12;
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
    const [a, b, c] = [vertexId(ax, ay, az), vertexId(bx, by, bz), vertexId(cx, cy, cz)];
    addEdge(a, b);
    addEdge(b, c);
    addEdge(c, a);
  }
  let balanced = count > 0;
  for (const value of edges.values()) {
    if (value !== 0) {
      balanced = false;
      break;
    }
  }
  return { triangles: count, volume: Math.abs(sixVolume) / 6, manifold: balanced && directedOk };
}

/** Combines OpenSCAD's --summary-file JSON with the STL. Null if the summary lacks geometry. */
export function readStats(summaryJson: string, stl: ArrayBuffer): GeometryStats | null {
  let summary: unknown;
  try {
    summary = JSON.parse(summaryJson);
  } catch {
    return null;
  }
  const geometry = isRecord(summary) ? summary.geometry : undefined;
  const box = isRecord(geometry) ? geometry.bounding_box : undefined;
  if (!isRecord(box)) return null;
  const [min, max, size] = [toPoint(box.min), toPoint(box.max), toPoint(box.size)];
  if (!min || !max || !size) return null;
  const mesh = analyzeStl(stl);
  return {
    boundingBox: { min, max, size },
    volume: Math.round(mesh.volume * 1000) / 1000,
    triangles: mesh.triangles,
    manifold: mesh.manifold,
  };
}
