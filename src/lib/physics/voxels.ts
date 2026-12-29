import type { Vec3 } from "./types";

/** A solid block, in the units of the mesh it stands in for. */
export interface Block {
  centre: Vec3;
  /** Half its size along each axis. */
  half: Vec3;
}

/** More blocks than this per part cost more than they add. */
export const MAX_BLOCKS = 64;

/** Cells along the longest side, finest first. The finest that fits in MAX_BLOCKS wins. */
const RESOLUTIONS = [40, 32, 26, 20, 16, 12, 9, 6, 4] as const;
/** Lines cast through each cell, along each side of its footprint. */
const SAMPLES = 3;
/** How full a cell has to be to count as solid, strictest first. */
const FULLNESS = [0.5, 0.35, 0.2, 0.1, 0.02] as const;
/** Thin walls fill little of any cell. Loosen the rule until this much of the volume is kept. */
const KEEP_VOLUME = 0.9;

export interface Bounds {
  min: Vec3;
  max: Vec3;
}

export function boundsOf(positions: Float32Array): Bounds {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  positions.forEach((value, index) => {
    const axis = index % 3;
    min[axis] = Math.min(min[axis] ?? value, value);
    max[axis] = Math.max(max[axis] ?? value, value);
  });
  return {
    min: [min[0] ?? 0, min[1] ?? 0, min[2] ?? 0],
    max: [max[0] ?? 0, max[1] ?? 0, max[2] ?? 0],
  };
}

interface Grid {
  size: Vec3;
  cell: Vec3;
  /** How full each cell is, 0 to 1, with x changing fastest. */
  fill: Float32Array;
}

/**
 * Fills a grid that fits the bounds exactly, so a flat base stays flat. Vertical lines are cast
 * through the mesh, and the stretches with a non-zero winding number are inside. That holds for
 * parts made of several overlapping shells, and for inside-out meshes.
 */
function fillGrid(positions: Float32Array, { min, max }: Bounds, resolution: number): Grid {
  const extent: Vec3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const target = Math.max(...extent) / resolution;
  const count = (length: number) => Math.max(1, Math.round(length / target));
  const size: Vec3 = [count(extent[0]), count(extent[1]), count(extent[2])];
  const cell: Vec3 = [extent[0] / size[0], extent[1] / size[1], extent[2] / size[2]];
  const [columns, rows] = [size[0] * SAMPLES, size[1] * SAMPLES];
  const [stepX, stepY] = [extent[0] / columns, extent[1] / rows];
  // Off centre, so lines do not run along edges that sit at round numbers.
  const lineX = (index: number) => min[0] + (index + 0.4871) * stepX;
  const lineY = (index: number) => min[1] + (index + 0.5137) * stepY;
  const crossings = Array.from<unknown, Array<{ z: number; turn: number }>>(
    { length: columns * rows },
    () => [],
  );

  const at = (index: number) => positions[index] ?? 0;
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const [ax, ay, az] = [at(i), at(i + 1), at(i + 2)];
    const [bx, by, bz] = [at(i + 3), at(i + 4), at(i + 5)];
    const [cx, cy, cz] = [at(i + 6), at(i + 7), at(i + 8)];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area === 0) continue;
    const from = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - min[0]) / stepX - 0.4871));
    const to = Math.min(columns - 1, Math.floor((Math.max(ax, bx, cx) - min[0]) / stepX - 0.4871));
    const low = Math.max(0, Math.ceil((Math.min(ay, by, cy) - min[1]) / stepY - 0.5137));
    const high = Math.min(rows - 1, Math.floor((Math.max(ay, by, cy) - min[1]) / stepY - 0.5137));
    for (let row = low; row <= high; row++) {
      const y = lineY(row);
      for (let column = from; column <= to; column++) {
        const x = lineX(column);
        const u = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
        const v = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
        const w = 1 - u - v;
        if (u < 0 || v < 0 || w < 0) continue;
        crossings[row * columns + column]?.push({
          z: u * az + v * bz + w * cz,
          turn: Math.sign(area),
        });
      }
    }
  }

  const fill = new Float32Array(size[0] * size[1] * size[2]);
  const share = 1 / (SAMPLES * SAMPLES);
  crossings.forEach((hits, line) => {
    hits.sort((one, other) => one.z - other.z);
    const x = Math.floor((line % columns) / SAMPLES);
    const y = Math.floor(Math.floor(line / columns) / SAMPLES);
    let winding = 0;
    hits.forEach(({ z, turn }, index) => {
      winding += turn;
      const next = hits[index + 1];
      if (winding === 0 || !next) return;
      const bottom = (z - min[2]) / cell[2];
      const top = (next.z - min[2]) / cell[2];
      for (let k = Math.max(0, Math.floor(bottom)); k < Math.min(size[2], top); k++) {
        const covered = Math.min(top, k + 1) - Math.max(bottom, k);
        const index3 = x + size[0] * (y + size[1] * k);
        fill[index3] = (fill[index3] ?? 0) + covered * share;
      }
    });
  });
  return { size, cell, fill };
}

/** Which cells are solid, keeping thin walls that never fill a whole cell. */
function solidCells({ fill }: Grid): Uint8Array {
  const volume = fill.reduce((sum, value) => sum + value, 0);
  for (const threshold of FULLNESS) {
    const solid = Uint8Array.from(fill, (value) => (value >= threshold ? 1 : 0));
    const kept = solid.reduce((sum, value) => sum + value, 0);
    if (kept >= volume * KEEP_VOLUME) return solid;
  }
  return Uint8Array.from(fill, (value) => (value > 0 ? 1 : 0));
}

const GROW_ORDERS = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
] as const;

type Cells = [number, number, number];

/**
 * Covers the solid cells with few blocks: from each cell not covered yet, the largest block that
 * stays inside the solid. Blocks may overlap, since they only shape collisions. Null when it
 * takes more than MAX_BLOCKS.
 */
function mergeCells({ size, cell }: Grid, solid: Uint8Array, { min }: Bounds) {
  const covered = new Uint8Array(solid.length);
  const index = (x: number, y: number, z: number) => x + size[0] * (y + size[1] * z);
  /** The cells a block spans, `from` included and `to` not. */
  const every = (from: Cells, to: Cells, visit: (at: number) => boolean) => {
    for (let z = from[2]; z < to[2]; z++)
      for (let y = from[1]; y < to[1]; y++)
        for (let x = from[0]; x < to[0]; x++) if (!visit(index(x, y, z))) return false;
    return true;
  };
  const blocks: Array<Block> = [];
  for (let z = 0; z < size[2]; z++) {
    for (let y = 0; y < size[1]; y++) {
      for (let x = 0; x < size[0]; x++) {
        const seed = index(x, y, z);
        if (!solid[seed] || covered[seed]) continue;
        if (blocks.length === MAX_BLOCKS) return null;
        let best: { from: Cells; to: Cells; cells: number } | null = null;
        for (const order of GROW_ORDERS) {
          const from: Cells = [x, y, z];
          const to: Cells = [x + 1, y + 1, z + 1];
          for (const axis of order) {
            // One layer at a time, up and then down the axis.
            while (to[axis] < size[axis]) {
              const layerFrom: Cells = [...from];
              const layerTo: Cells = [...to];
              layerFrom[axis] = to[axis];
              layerTo[axis] = to[axis] + 1;
              if (!every(layerFrom, layerTo, (at) => solid[at] === 1)) break;
              to[axis]++;
            }
            while (from[axis] > 0) {
              const layerFrom: Cells = [...from];
              const layerTo: Cells = [...to];
              layerFrom[axis] = from[axis] - 1;
              layerTo[axis] = from[axis];
              if (!every(layerFrom, layerTo, (at) => solid[at] === 1)) break;
              from[axis]--;
            }
          }
          const cells = (to[0] - from[0]) * (to[1] - from[1]) * (to[2] - from[2]);
          if (!best || cells > best.cells) best = { from, to, cells };
        }
        if (!best) continue;
        const { from, to } = best;
        every(from, to, (at) => {
          covered[at] = 1;
          return true;
        });
        const centre = (axis: 0 | 1 | 2) => min[axis] + ((from[axis] + to[axis]) / 2) * cell[axis];
        const half = (axis: 0 | 1 | 2) => ((to[axis] - from[axis]) / 2) * cell[axis];
        blocks.push({
          centre: [centre(0), centre(1), centre(2)],
          half: [half(0), half(1), half(2)],
        });
      }
    }
  }
  return blocks;
}

/**
 * Stands in for a solid with at most MAX_BLOCKS blocks, keeping its hollows, because physics
 * engines cannot collide two moving meshes. Empty when the mesh encloses nothing.
 */
export function blocksFor(positions: Float32Array): Array<Block> {
  const bounds = boundsOf(positions);
  if (bounds.max.some((value, axis) => !(value > (bounds.min[axis] ?? value)))) return [];
  for (const resolution of RESOLUTIONS) {
    const grid = fillGrid(positions, bounds, resolution);
    const blocks = mergeCells(grid, solidCells(grid), bounds);
    if (blocks) return blocks;
  }
  const half = (axis: 0 | 1 | 2) => (bounds.max[axis] - bounds.min[axis]) / 2;
  const centre = (axis: 0 | 1 | 2) => (bounds.max[axis] + bounds.min[axis]) / 2;
  return [{ centre: [centre(0), centre(1), centre(2)], half: [half(0), half(1), half(2)] }];
}
