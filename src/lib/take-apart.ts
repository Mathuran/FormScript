/** Where parts go when a design is pulled apart or cut open. No Three.js, so tests can run it. */
import type { PartInfo, Point3 } from "./kernel";
import type { Vec3 } from "./selection";

/** What taking a design apart needs to know about a part. */
export interface ShownPart extends PartInfo {
  color?: string;
  /** The way the part moves into place in the build steps, so it is pulled out the other way. */
  direction?: Vec3;
}

interface Box {
  min: Vec3;
  max: Vec3;
}

const AXIS_INDEXES = [0, 1, 2] as const;

export const toVec3 = ({ x, y, z }: Point3): Vec3 => [x, y, z];

const centreOf = ({ min, max }: Box): Vec3 => [
  (min[0] + max[0]) / 2,
  (min[1] + max[1]) / 2,
  (min[2] + max[2]) / 2,
];

const scaled = (vector: Vec3, by: number): Vec3 => [vector[0] * by, vector[1] * by, vector[2] * by];
const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const minus = (a: Vec3, b: Vec3): Vec3 => plus(a, scaled(b, -1));

const boxOf = ({ stats }: PartInfo): Box => ({
  min: toVec3(stats.boundingBox.min),
  max: toVec3(stats.boundingBox.max),
});

const moved = ({ min, max }: Box, by: Vec3): Box => ({ min: plus(min, by), max: plus(max, by) });

/** The smallest box around several. */
export function boundsOf(boxes: ReadonlyArray<Box>): Box {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const box of boxes) {
    for (const axis of AXIS_INDEXES) {
      min[axis] = Math.min(min[axis], box.min[axis]);
      max[axis] = Math.max(max[axis], box.max[axis]);
    }
  }
  return { min, max };
}

/** Whether the parts are runs of triangles that together make up a mesh of `triangles`. */
export function coversMesh(parts: ReadonlyArray<PartInfo>, triangles: number) {
  let next = 0;
  for (const { firstTriangle, triangleCount } of parts) {
    if (firstTriangle !== next) return false;
    next += triangleCount;
  }
  return parts.length > 0 && next === triangles;
}

/** How far parts first move, and how much further each try to clear another part goes. */
const REACH = 0.6;
const STEP = 0.2;
/** The gap left between the boxes around two parts. Both are shares of the design's radius. */
const GAP = 0.08;
const MAX_STEPS = 40;

const isApart = (one: Box, two: Box, gap: number) =>
  AXIS_INDEXES.some(
    (axis) => one.min[axis] >= two.max[axis] + gap || two.min[axis] >= one.max[axis] + gap,
  );

const isInside = (point: Vec3, { min, max }: Box) =>
  AXIS_INDEXES.every((axis) => point[axis] > min[axis] && point[axis] < max[axis]);

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * How far each part moves when the design is fully exploded, in the order given. The biggest part
 * barely moves. The others back out the way the build steps put them in, or up if they sit inside
 * the biggest one, or away from the centre of the design, until the boxes around them are clear.
 */
export function explodedOffsets(parts: ReadonlyArray<ShownPart>): Array<Vec3> {
  if (parts.length < 2) return parts.map(() => [0, 0, 0]);
  const pieces = parts.map((part, index) => ({ part, index, box: boxOf(part) }));
  const whole = boundsOf(pieces.map(({ box }) => box));
  const centre = centreOf(whole);
  const radius = Math.hypot(...minus(whole.max, whole.min)) / 2;
  const volume = ({ min, max }: Box) => minus(max, min).reduce((product, side) => product * side);
  const biggest = pieces.reduce((one, two) => (volume(two.box) > volume(one.box) ? two : one));

  const moving = pieces.map((piece) => {
    const { part, box } = piece;
    const away = minus(centreOf(box), centre);
    const out = part.direction
      ? scaled(part.direction, -1)
      : piece !== biggest && isInside(centreOf(box), biggest.box)
        ? ([0, 0, 1] satisfies Vec3)
        : away;
    const length = Math.hypot(...out);
    // A part in the very middle has no way out of its own, so it goes up.
    const unit: Vec3 = length < radius * 0.02 ? [0, 0, 1] : scaled(out, 1 / length);
    const reach = Math.max(dot(minus(box.min, centre), unit), dot(minus(box.max, centre), unit));
    return { ...piece, unit, reach, distance: Math.hypot(...away) };
  });
  const farthest = Math.max(...moving.map(({ distance }) => distance), radius * 1e-6);

  const offsets = parts.map((): Vec3 => [0, 0, 0]);
  const settled: Array<Box> = [];
  // What is further out goes further, so a screw stays above the lid it holds.
  const order = moving.sort(
    (one, two) =>
      Number(two.index === biggest.index) - Number(one.index === biggest.index) ||
      one.reach - two.reach,
  );
  for (const { part, index, box, unit, distance: away } of order) {
    let distance = (part.direction ? 1 : away / farthest) * radius * REACH;
    for (let step = 0; step < MAX_STEPS; step++) {
      const placed = moved(box, scaled(unit, distance));
      if (settled.every((other) => isApart(placed, other, radius * GAP))) break;
      distance += radius * STEP;
    }
    const offset = scaled(unit, distance);
    offsets[index] = offset;
    settled.push(moved(box, offset));
  }
  return offsets;
}

/** The sphere around parts that are partly exploded: 0 is assembled and 1 is fully apart. */
export function spreadOf(
  parts: ReadonlyArray<PartInfo>,
  offsets: ReadonlyArray<Vec3>,
  amount: number,
) {
  const { min, max } = boundsOf(
    parts.map((part, index) => moved(boxOf(part), scaled(offsets[index] ?? [0, 0, 0], amount))),
  );
  return { centre: centreOf({ min, max }), radius: Math.hypot(...minus(max, min)) / 2 };
}

export const SECTION_AXES = ["x", "y", "z"] as const;
export type SectionAxis = (typeof SECTION_AXES)[number];

/** A cut through the design. */
export interface Section {
  axis: SectionAxis;
  /** How far along the design, from 0 to 1, so the cut stays inside it when its size changes. */
  depth: number;
  /** Shows the other half. */
  flipped: boolean;
}

/** Where the cut is along its axis, in millimetres. */
export function sectionAt({ axis, depth }: Section, { min, max }: Box) {
  const index = SECTION_AXES.indexOf(axis);
  const low = min[index] ?? 0;
  return low + depth * ((max[index] ?? 0) - low);
}

/**
 * The cut as a plane: points are kept where normal · point + constant is 0 or more. Unflipped, it
 * takes away the half nearest the viewer's opening angle, which is in front, right and above.
 */
export function sectionPlane(section: Section, bounds: Box): { normal: Vec3; constant: number } {
  const index = SECTION_AXES.indexOf(section.axis);
  const sign = (section.axis === "y") === section.flipped ? -1 : 1;
  const normal: Vec3 = [0, 0, 0];
  normal[index] = sign;
  // A hair past the slider's value, so the cut never lies exactly in a face, where it would flicker.
  const nudge = 1.3e-4 * ((bounds.max[index] ?? 0) - (bounds.min[index] ?? 0));
  return { normal, constant: -sign * (sectionAt(section, bounds) + nudge) };
}

/** From no stress to the peak, as in the picture from containers/kernel/run_stress.py. */
export const STRESS_RAMP: ReadonlyArray<Vec3> = [
  [44, 84, 156],
  [79, 168, 178],
  [236, 217, 121],
  [230, 126, 55],
  [178, 32, 44],
];

/** The colour for a share of the peak stress, as red, green and blue from 0 to 255. */
export function stressColor(level: number): Vec3 {
  const spot = Math.min(1, Math.max(0, level)) * (STRESS_RAMP.length - 1);
  const from = STRESS_RAMP[Math.floor(spot)] ?? [0, 0, 0];
  const to = STRESS_RAMP[Math.ceil(spot)] ?? from;
  return plus(from, scaled(minus(to, from), spot % 1));
}

const formatSize = (value: number) =>
  value.toLocaleString("en-US", { maximumFractionDigits: value < 10 ? 2 : 1 });

/** Such as "40 × 30 × 5 mm". */
export function partSize({ stats }: PartInfo) {
  const { x, y, z } = stats.boundingBox.size;
  return `${[x, y, z].map(formatSize).join(" × ")} mm`;
}
