import { add, basis, cross, dot, scale, subtract, unit } from "./vec";
import type { Mesh } from "../mesh";
import type { Vec3 } from "../selection";

/** Where a line crosses the surface. */
interface Crossing {
  /** Distance along the line from its origin. Negative behind it. */
  at: number;
  /** 1 where the line goes into material, -1 where it comes out. */
  step: 1 | -1;
}

interface Cast {
  crossings: Array<Crossing>;
  /** The line meets an edge or a corner, so a crossing may be counted twice or missed. */
  touchesEdge: boolean;
  /** The line runs inside a flat face. */
  alongSurface: boolean;
}

const corner = ({ vertices, triangles }: Mesh, index: number): Vec3 => {
  const start = (triangles[index] ?? 0) * 3;
  return [vertices[start] ?? 0, vertices[start + 1] ?? 0, vertices[start + 2] ?? 0];
};

/** How close to an edge, as a share of the triangle, counts as touching it. */
const EDGE = 1e-7;

/** Every crossing of an endless line with the mesh, in order. `direction` has length 1. */
export function castLine(mesh: Mesh, origin: Vec3, direction: Vec3): Cast {
  const crossings: Array<Crossing> = [];
  let touchesEdge = false;
  let alongSurface = false;
  for (let index = 0; index < mesh.triangles.length; index += 3) {
    const a = corner(mesh, index);
    const ab = subtract(corner(mesh, index + 1), a);
    const ac = subtract(corner(mesh, index + 2), a);
    const normal = cross(ab, ac);
    const facing = dot(direction, normal);
    const size = Math.hypot(...normal);
    if (size === 0) continue;
    const toOrigin = subtract(origin, a);
    if (Math.abs(facing) < 1e-9 * size) {
      if (Math.abs(dot(toOrigin, normal)) / size < 1e-5) {
        alongSurface ||= crossesInPlane([a, add(a, ab), add(a, ac)], origin, direction, normal);
      }
      continue;
    }
    // Möller–Trumbore.
    const turned = cross(toOrigin, direction);
    const v = dot(turned, ac) / -facing;
    const w = -dot(turned, ab) / -facing;
    const u = 1 - v - w;
    if (Math.min(u, v, w) < -EDGE) continue;
    if (Math.min(u, v, w) < EDGE) touchesEdge = true;
    crossings.push({ at: -dot(toOrigin, normal) / facing, step: facing < 0 ? 1 : -1 });
  }
  crossings.sort((first, second) => first.at - second.at);
  return { crossings, touchesEdge, alongSurface };
}

/** Whether a line in a triangle's plane passes through the triangle. */
function crossesInPlane(points: Array<Vec3>, origin: Vec3, direction: Vec3, normal: Vec3) {
  const across = cross(normal, direction);
  const sides = points.map((point) => dot(subtract(point, origin), across));
  return Math.min(...sides) < 0 && Math.max(...sides) > 0;
}

export interface Span {
  kind: "material" | "gap";
  from: Vec3;
  to: Vec3;
  length: number;
}

export interface ProbeResult {
  /** Material and the gaps between it, in order along the line. Empty if the line misses. */
  spans: Array<Span>;
  /** Set when the answer cannot be trusted, with what to do about it. */
  warning?: string;
}

/** Shorter than this is a graze, not a thickness. */
const MIN_SPAN = 1e-3;

/** Tried in turn, in millimetres, when the exact line meets an edge. Uneven, so no pattern repeats. */
const NUDGES: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [1.13e-4, 0.71e-4],
  [-0.83e-4, 1.29e-4],
  [-1.37e-4, -0.59e-4],
  [0.67e-4, -1.43e-4],
];

/** How deep inside material the line is after each crossing, or null if the count does not add up. */
function spansOf(crossings: Array<Crossing>, origin: Vec3, direction: Vec3): Array<Span> | null {
  const spans: Array<Span> = [];
  let depth = 0;
  let start: number | null = null;
  for (const { at, step } of crossings) {
    const before = depth;
    depth += step;
    if (depth < 0) return null;
    // Overlapping bodies nest, so only the outermost crossings are the ends of the material.
    if (before > 0 && depth > 0) continue;
    if (start !== null && at - start >= MIN_SPAN) {
      spans.push({
        kind: before > 0 ? "material" : "gap",
        from: add(origin, scale(direction, start)),
        to: add(origin, scale(direction, at)),
        length: at - start,
      });
    }
    start = at;
  }
  return depth === 0 ? spans : null;
}

/** Measures what an endless line passes through: wall thicknesses, and the gaps between them. */
export function probe(mesh: Mesh, through: Vec3, along: Vec3): ProbeResult {
  const direction = unit(along);
  if (!direction) return { spans: [], warning: "The direction has no length." };
  const [u, v] = basis(direction);
  let fallback: Array<Span> | null = null;
  for (const [x, y] of NUDGES) {
    const origin = add(through, add(scale(u, x), scale(v, y)));
    const cast = castLine(mesh, origin, direction);
    if (cast.alongSurface) {
      return {
        spans: [],
        warning: "The line runs along a flat face. Move it into the material and try again.",
      };
    }
    const spans = spansOf(cast.crossings, origin, direction);
    if (spans && !cast.touchesEdge) return { spans };
    fallback ??= spans;
  }
  return fallback
    ? { spans: fallback, warning: "The line runs along an edge, so this may be off." }
    : { spans: [], warning: "The mesh is not closed along this line, so it has no thickness." };
}
