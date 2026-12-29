import { cross, dot, length, scale, subtract } from "./vec";
import type { Mesh } from "../mesh";
import type { Vec3 } from "../selection";

/** A flat piece of the surface: connected triangles that lie in one plane. */
export interface Facet {
  triangles: Array<number>;
  /** Points out of the material. */
  normal: Vec3;
  /** Any vertex of it. */
  point: Vec3;
  area: number;
  /** The facets it borders, each with their longest shared edge. */
  neighbours: Map<number, Border>;
}

export interface Border {
  from: Vec3;
  to: Vec3;
  /** The longest shared edge. */
  length: number;
}

export interface Surface {
  mesh: Mesh;
  facets: Array<Facet>;
  /** The facet each triangle belongs to. */
  facetOf: Int32Array;
  /** The connected body each triangle belongs to, from 0. */
  bodyOf: Int32Array;
  bodyCount: number;
  /** Closer than this, in millimetres, is the same place: rounding in the STL's 32-bit numbers. */
  tolerance: number;
}

export const vertexAt = ({ vertices }: Mesh, id: number): Vec3 => [
  vertices[id * 3] ?? 0,
  vertices[id * 3 + 1] ?? 0,
  vertices[id * 3 + 2] ?? 0,
];

export const cornersOf = (mesh: Mesh, triangle: number): [Vec3, Vec3, Vec3] => [
  vertexAt(mesh, mesh.triangles[triangle * 3] ?? 0),
  vertexAt(mesh, mesh.triangles[triangle * 3 + 1] ?? 0),
  vertexAt(mesh, mesh.triangles[triangle * 3 + 2] ?? 0),
];

/** Neighbours turned by less than about half a degree count as flat. */
const FLAT = Math.cos((0.5 * Math.PI) / 180);

/** The triangle across each of every triangle's three edges, or -1 at an open edge. */
function findAcross({ triangles }: Mesh): Int32Array {
  const across = new Int32Array(triangles.length).fill(-1);
  const vertexCount = triangles.reduce((most, id) => Math.max(most, id), 0) + 1;
  // Keyed by the edge's two ends in order. The triangle across has them the other way round.
  const waiting = new Map<number, number>();
  for (let corner = 0; corner < triangles.length; corner++) {
    const next = corner % 3 === 2 ? corner - 2 : corner + 1;
    const [start, end] = [triangles[corner] ?? 0, triangles[next] ?? 0];
    const twinKey = end * vertexCount + start;
    const twin = waiting.get(twinKey);
    if (twin === undefined) {
      waiting.set(start * vertexCount + end, corner);
      continue;
    }
    waiting.delete(twinKey);
    across[corner] = Math.floor(twin / 3);
    across[twin] = Math.floor(corner / 3);
  }
  return across;
}

/** Splits a mesh into connected bodies and flat facets, and records which facets touch. */
export function readSurface(mesh: Mesh): Surface {
  const count = mesh.triangles.length / 3;
  const { min, max } = mesh.bounds;
  const reach = Math.max(...[min, max].flatMap(({ x, y, z }) => [x, y, z].map(Math.abs)));
  const tolerance = 2e-5 + reach * 1e-6;
  // JSCAD moves vertices onto a fine grid, which bends flat faces by about this much.
  const bend = tolerance * 10;
  const across = findAcross(mesh);

  const normals: Array<Vec3> = [];
  const areas = new Float64Array(count);
  /** Triangles too thin for their own normal to mean anything. */
  const thin = new Uint8Array(count);
  for (let id = 0; id < count; id++) {
    const [a, b, c] = cornersOf(mesh, id);
    const normal = cross(subtract(b, a), subtract(c, a));
    const size = length(normal);
    const longest = Math.max(
      length(subtract(b, a)),
      length(subtract(c, b)),
      length(subtract(a, c)),
    );
    normals.push(size > 0 ? scale(normal, 1 / size) : [0, 0, 0]);
    areas[id] = size / 2;
    if (size <= longest * tolerance * 120) thin[id] = 1;
  }

  const facetOf = new Int32Array(count).fill(-1);
  const facets: Array<Facet> = [];
  // Largest first, because their planes are the most precise.
  const order = Array.from({ length: count }, (_, id) => id).sort(
    (first, second) => (areas[second] ?? 0) - (areas[first] ?? 0),
  );
  for (const seed of order) {
    if (facetOf[seed] !== -1) continue;
    const normal = normals[seed] ?? [0, 0, 0];
    const point = vertexAt(mesh, mesh.triangles[seed * 3] ?? 0);
    const index = facets.length;
    const members = [seed];
    facetOf[seed] = index;
    let area = 0;
    for (const member of members) {
      area += areas[member] ?? 0;
      for (let edge = member * 3; edge < member * 3 + 3; edge++) {
        const next = across[edge] ?? -1;
        if (next === -1 || facetOf[next] !== -1) continue;
        const turn = dot(normals[next] ?? normal, normal);
        if (thin[next] ? turn < 0 : turn < FLAT) continue;
        const flat = cornersOf(mesh, next).every(
          (vertex) =>
            Math.abs(dot(subtract(vertex, point), normal)) <= (thin[next] ? tolerance : bend),
        );
        if (!flat) continue;
        facetOf[next] = index;
        members.push(next);
      }
    }
    facets.push({ triangles: members, normal, point, area, neighbours: new Map() });
  }

  for (let corner = 0; corner < across.length; corner++) {
    const other = facetOf[across[corner] ?? -1];
    const own = facetOf[Math.floor(corner / 3)] ?? 0;
    if (other === undefined || other === own) continue;
    const next = corner % 3 === 2 ? corner - 2 : corner + 1;
    const from = vertexAt(mesh, mesh.triangles[corner] ?? 0);
    const to = vertexAt(mesh, mesh.triangles[next] ?? 0);
    const size = length(subtract(to, from));
    const known = facets[own]?.neighbours.get(other);
    if (!known || size > known.length) {
      facets[own]?.neighbours.set(other, { from, to, length: size });
    }
  }

  const bodyOf = new Int32Array(count).fill(-1);
  let bodyCount = 0;
  for (let seed = 0; seed < count; seed++) {
    if (bodyOf[seed] !== -1) continue;
    const body = bodyCount++;
    const members = [seed];
    bodyOf[seed] = body;
    for (const member of members) {
      for (let edge = member * 3; edge < member * 3 + 3; edge++) {
        const next = across[edge] ?? -1;
        if (next === -1 || bodyOf[next] !== -1) continue;
        bodyOf[next] = body;
        members.push(next);
      }
    }
  }
  return { mesh, facets, facetOf, bodyOf, bodyCount, tolerance };
}
