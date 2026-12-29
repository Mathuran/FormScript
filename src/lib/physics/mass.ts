import type { Vec3 } from "./types";

/** What a solid of density 1 weighs and how it resists turning, in the units of its mesh. */
export interface SolidProperties {
  volume: number;
  centroid: Vec3;
  /** The inertia tensor about the centroid, row by row. */
  inertia: readonly [Vec3, Vec3, Vec3];
}

/**
 * Integrates over a closed mesh by summing the signed tetrahedra between each triangle and the
 * origin. Null when the mesh encloses nothing, such as an open surface.
 */
export function solidProperties(positions: Float32Array): SolidProperties | null {
  let volume = 0;
  const first = [0, 0, 0];
  /** xx, yy, zz, xy, yz, zx */
  const second = [0, 0, 0, 0, 0, 0];
  const at = (index: number) => positions[index] ?? 0;

  // Measured from a point on the mesh, so parts far from the origin keep their precision.
  const [ox, oy, oz] = [at(0), at(1), at(2)];
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const [ax, ay, az] = [at(i) - ox, at(i + 1) - oy, at(i + 2) - oz];
    const [bx, by, bz] = [at(i + 3) - ox, at(i + 4) - oy, at(i + 5) - oz];
    const [cx, cy, cz] = [at(i + 6) - ox, at(i + 7) - oy, at(i + 8) - oz];
    const det = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    const [sx, sy, sz] = [ax + bx + cx, ay + by + cy, az + bz + cz];
    volume += det / 6;
    first[0] = (first[0] ?? 0) + (det * sx) / 24;
    first[1] = (first[1] ?? 0) + (det * sy) / 24;
    first[2] = (first[2] ?? 0) + (det * sz) / 24;
    [
      sx * sx + ax * ax + bx * bx + cx * cx,
      sy * sy + ay * ay + by * by + cy * cy,
      sz * sz + az * az + bz * bz + cz * cz,
      sx * sy + ax * ay + bx * by + cx * cy,
      sy * sz + ay * az + by * bz + cy * cz,
      sz * sx + az * ax + bz * bx + cz * cx,
    ].forEach((sum, index) => {
      second[index] = (second[index] ?? 0) + (det * sum) / 120;
    });
  }

  // An inside-out mesh has negative volume; its integrals all flip together.
  const sign = Math.sign(volume);
  if (sign === 0 || !Number.isFinite(volume)) return null;
  volume *= sign;
  const [x = 0, y = 0, z = 0] = first.map((value) => (value * sign) / volume);
  const [sxx = 0, syy = 0, szz = 0, sxy = 0, syz = 0, szx = 0] = second.map(
    (value) => value * sign,
  );
  const [xx, yy, zz] = [sxx - volume * x * x, syy - volume * y * y, szz - volume * z * z];
  const [xy, yz, zx] = [sxy - volume * x * y, syz - volume * y * z, szx - volume * z * x];
  return {
    volume,
    centroid: [x + ox, y + oy, z + oz],
    inertia: [
      [yy + zz, -xy, -zx],
      [-xy, xx + zz, -yz],
      [-zx, -yz, xx + yy],
    ],
  };
}

/** Several solids moving as one. `mass` weighs each one's density-1 properties. */
export function combineSolids(solids: ReadonlyArray<{ solid: SolidProperties; density: number }>): {
  mass: number;
  centroid: Vec3;
  inertia: readonly [Vec3, Vec3, Vec3];
} {
  const mass = solids.reduce((sum, { solid, density }) => sum + solid.volume * density, 0);
  const centre = (axis: 0 | 1 | 2) =>
    solids.reduce(
      (sum, { solid, density }) => sum + solid.volume * density * solid.centroid[axis],
      0,
    ) / mass;
  const centroid: Vec3 = [centre(0), centre(1), centre(2)];
  const tensor = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const { solid, density } of solids) {
    const offset = solid.centroid.map((value, axis) => value - (centroid[axis] ?? 0));
    const squared = offset.reduce((sum, value) => sum + value * value, 0);
    solid.inertia.forEach((row, i) =>
      row.forEach((value, j) => {
        // The parallel axis theorem.
        const shift = (i === j ? squared : 0) - (offset[i] ?? 0) * (offset[j] ?? 0);
        const index = i * 3 + j;
        tensor[index] = (tensor[index] ?? 0) + density * (value + solid.volume * shift);
      }),
    );
  }
  const row = (i: number): Vec3 => [
    tensor[i * 3] ?? 0,
    tensor[i * 3 + 1] ?? 0,
    tensor[i * 3 + 2] ?? 0,
  ];
  return { mass, centroid, inertia: [row(0), row(1), row(2)] };
}
