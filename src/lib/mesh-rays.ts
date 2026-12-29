import type { Mesh } from "./mesh";

/** Triangles in a leaf of the tree. Small enough to test one by one. */
const LEAF_SIZE = 6;

/**
 * Finds what a ray inside a mesh leaves through. A bounding-volume tree keeps each ray to a few
 * dozen triangles, so thousands of rays stay cheap on a detailed model.
 */
export function createRayCaster({ vertices, triangles }: Mesh) {
  const count = triangles.length / 3;
  const order = Uint32Array.from({ length: count }, (_, index) => index);
  /** The lowest and highest x, y and z of each triangle. */
  const boxes = new Float32Array(count * 6);
  for (let triangle = 0; triangle < count; triangle++) {
    for (let axis = 0; axis < 3; axis++) {
      const at = (corner: number) =>
        vertices[(triangles[triangle * 3 + corner] ?? 0) * 3 + axis] ?? 0;
      boxes[triangle * 6 + axis] = Math.min(at(0), at(1), at(2));
      boxes[triangle * 6 + 3 + axis] = Math.max(at(0), at(1), at(2));
    }
  }
  const centre = (triangle: number, axis: number) =>
    (boxes[triangle * 6 + axis] ?? 0) + (boxes[triangle * 6 + 3 + axis] ?? 0);

  /** Six bounds per node, then for each node its first child, or its triangles if it is a leaf. */
  const nodeBoxes: Array<number> = [];
  const nodes: Array<{ start: number; end: number; children: [number, number] | null }> = [];

  function build(start: number, end: number): number {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let index = start; index < end; index++) {
      const triangle = order[index] ?? 0;
      for (let axis = 0; axis < 3; axis++) {
        box[axis] = Math.min(box[axis] ?? 0, boxes[triangle * 6 + axis] ?? 0);
        box[axis + 3] = Math.max(box[axis + 3] ?? 0, boxes[triangle * 6 + 3 + axis] ?? 0);
      }
    }
    const id = nodes.length;
    const node: (typeof nodes)[number] = { start, end, children: null };
    nodes.push(node);
    nodeBoxes.push(...box);
    if (end - start > LEAF_SIZE) {
      const sizes = [0, 1, 2].map((axis) => (box[axis + 3] ?? 0) - (box[axis] ?? 0));
      const axis = sizes.indexOf(Math.max(...sizes));
      // Half the triangles on each side keeps the tree shallow whatever the shape.
      order.subarray(start, end).sort((a, b) => centre(a, axis) - centre(b, axis));
      const middle = (start + end) >> 1;
      node.children = [build(start, middle), build(middle, end)];
    }
    return id;
  }
  build(0, count);
  const bounds = Float32Array.from(nodeBoxes);

  /** How far along the ray a node's box starts, or Infinity if the ray misses it. */
  function enter(node: number, origin: Float64Array, inverse: Float64Array, limit: number) {
    let near = 0;
    let far = limit;
    for (let axis = 0; axis < 3; axis++) {
      const from = origin[axis] ?? 0;
      const step = inverse[axis] ?? 0;
      // A little slack, since the boxes are 32-bit and flat faces give boxes with no thickness.
      const a = ((bounds[node * 6 + axis] ?? 0) - 1e-4 - from) * step;
      const b = ((bounds[node * 6 + 3 + axis] ?? 0) + 1e-4 - from) * step;
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
    }
    return near <= far ? near : Infinity;
  }

  const inverse = new Float64Array(3);

  return {
    /**
     * The nearest triangle that the ray leaves the solid through, at least `skip` away.
     * `direction` must have length 1.
     */
    exit(origin: Float64Array, direction: Float64Array, skip: number) {
      for (let axis = 0; axis < 3; axis++) {
        const step = direction[axis] ?? 0;
        // Never exactly 0: dividing by it would give NaN for a ray on a box's side.
        inverse[axis] = 1 / (Math.abs(step) < 1e-12 ? 1e-12 : step);
      }
      const [ox = 0, oy = 0, oz = 0] = origin;
      const [dx = 0, dy = 0, dz = 0] = direction;
      let distance = Infinity;
      let hit = -1;
      const stack = [0];
      for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
        const node = nodes[id];
        if (!node || enter(id, origin, inverse, distance) === Infinity) continue;
        if (node.children) {
          stack.push(...node.children);
          continue;
        }
        for (let index = node.start; index < node.end; index++) {
          const triangle = order[index] ?? 0;
          const a = (triangles[triangle * 3] ?? 0) * 3;
          const b = (triangles[triangle * 3 + 1] ?? 0) * 3;
          const c = (triangles[triangle * 3 + 2] ?? 0) * 3;
          const ax = vertices[a] ?? 0;
          const ay = vertices[a + 1] ?? 0;
          const az = vertices[a + 2] ?? 0;
          const ux = (vertices[b] ?? 0) - ax;
          const uy = (vertices[b + 1] ?? 0) - ay;
          const uz = (vertices[b + 2] ?? 0) - az;
          const vx = (vertices[c] ?? 0) - ax;
          const vy = (vertices[c + 1] ?? 0) - ay;
          const vz = (vertices[c + 2] ?? 0) - az;
          // Möller–Trumbore. A negative determinant means the ray meets the face from behind,
          // which from inside the solid is the way out.
          const px = dy * vz - dz * vy;
          const py = dz * vx - dx * vz;
          const pz = dx * vy - dy * vx;
          const determinant = ux * px + uy * py + uz * pz;
          if (determinant > -1e-12) continue;
          const tx = ox - ax;
          const ty = oy - ay;
          const tz = oz - az;
          const s = (tx * px + ty * py + tz * pz) / determinant;
          if (s < -1e-6 || s > 1 + 1e-6) continue;
          const qx = ty * uz - tz * uy;
          const qy = tz * ux - tx * uz;
          const qz = tx * uy - ty * ux;
          const t = (dx * qx + dy * qy + dz * qz) / determinant;
          if (t < -1e-6 || s + t > 1 + 1e-6) continue;
          const along = (vx * qx + vy * qy + vz * qz) / determinant;
          if (along < skip || along >= distance) continue;
          distance = along;
          hit = triangle;
        }
      }
      return hit === -1 ? null : { distance, triangle: hit };
    },
  };
}
