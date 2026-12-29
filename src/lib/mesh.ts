import type { Point3 } from "./kernel";

/** A triangle mesh whose triangles share vertices. Safe in the browser, workers and the server. */
export interface Mesh {
  /** x, y and z of each distinct vertex, in millimetres. */
  vertices: Float32Array;
  /** Three vertex indexes per triangle. Triangle `i` is facet `i` of the STL it came from. */
  triangles: Uint32Array;
  bounds: { min: Point3; max: Point3; size: Point3 };
}

const HEADER_BYTES = 84;
const FACET_BYTES = 50;

/** Reads a binary STL, joining vertices at exactly the same position. Null if it has no facets. */
export function readMesh(stl: ArrayBuffer): Mesh | null {
  if (stl.byteLength < HEADER_BYTES) return null;
  const view = new DataView(stl);
  const count = view.getUint32(80, true);
  if (count === 0 || HEADER_BYTES + count * FACET_BYTES > stl.byteLength) return null;
  const positions = new Float32Array(count * 9);
  for (let index = 0; index < positions.length; index++) {
    // Each facet is a 12-byte normal, three vertices of three floats, and 2 spare bytes.
    const facet = HEADER_BYTES + Math.floor(index / 9) * FACET_BYTES;
    const value = view.getFloat32(facet + 12 + (index % 9) * 4, true);
    if (!Number.isFinite(value)) return null;
    positions[index] = value;
  }
  return meshFromPositions(positions);
}

/**
 * Joins the vertices of separate triangles, given as nine numbers each, that are at exactly the
 * same position. Expects at least one triangle.
 */
export function meshFromPositions(positions: ArrayLike<number>): Mesh {
  const count = Math.floor(positions.length / 9);
  const triangles = new Uint32Array(count * 3);
  const vertices = new Float32Array(count * 9);
  const bits = new Uint32Array(vertices.buffer);
  let vertexCount = 0;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];

  // An open-addressing hash table of vertex indexes, at most half full. Far faster than a Map of
  // strings on the hundreds of thousands of corners a detailed model has.
  const slots = 2 ** Math.ceil(Math.log2(Math.max(1, count) * 6));
  const table = new Int32Array(slots).fill(-1);

  for (let corner = 0; corner < triangles.length; corner++) {
    const candidate = vertexCount * 3;
    for (let axis = 0; axis < 3; axis++) {
      // Adding 0 turns -0 into 0, so both have the same bits.
      const value = Math.fround(positions[corner * 3 + axis] ?? 0) + 0;
      vertices[candidate + axis] = value;
      min[axis] = Math.min(min[axis] ?? value, value);
      max[axis] = Math.max(max[axis] ?? value, value);
    }
    const [x = 0, y = 0, z = 0] = bits.subarray(candidate, candidate + 3);
    let hash = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca6b) ^ Math.imul(z, 0xc2b2ae35);
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
    let slot = (hash ^ (hash >>> 13)) & (slots - 1);
    for (;;) {
      const found = table[slot] ?? -1;
      if (found === -1) {
        table[slot] = vertexCount;
        triangles[corner] = vertexCount++;
        break;
      }
      if (bits[found * 3] === x && bits[found * 3 + 1] === y && bits[found * 3 + 2] === z) {
        triangles[corner] = found;
        break;
      }
      slot = (slot + 1) & (slots - 1);
    }
  }

  const point = ([x = 0, y = 0, z = 0]: ReadonlyArray<number>): Point3 => ({ x, y, z });
  return {
    vertices: vertices.slice(0, vertexCount * 3),
    triangles,
    bounds: {
      min: point(min),
      max: point(max),
      size: point(max.map((value, axis) => value - (min[axis] ?? 0))),
    },
  };
}
