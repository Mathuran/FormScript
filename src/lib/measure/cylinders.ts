import { castLine } from "./probe";
import { cornersOf } from "./surface";
import { add, basis, cross, dot, length, scale, subtract, unit } from "./vec";
import type { Border, Facet, Surface } from "./surface";
import type { Vec3 } from "../selection";

/** A round surface found in the mesh, whole or part of the way around. */
export interface Cylinder {
  facets: Array<number>;
  /** Length 1. */
  axis: Vec3;
  /** The ends of its axis, where the round surface starts and stops. */
  start: Vec3;
  end: Vec3;
  /** Through the corners of its flat sides, which is the size the model's code asked for. */
  radius: number;
  /** To the middle of its flat sides: what a round pin or drill meets. */
  innerRadius: number;
  /** How far around it goes, in degrees. */
  angle: number;
  /** True for the inside of a hole, false for the outside of a post. */
  concave: boolean;
  /** What is at each end of a hole. Posts count as open. */
  ends: [start: End, end: End];
}

/** A step is a shoulder around a narrower hole, as at the bottom of a counterbore. */
export type End = "open" | "step" | "closed";

type Point2 = [number, number];

/** A curve coarser than eight sides is taken as a polygon that was meant to have corners. */
const MAX_HALF_STEP = (23 * Math.PI) / 180;
const MIN_TURN = Math.cos((46 * Math.PI) / 180);
/** Joined surfaces turned by less than this read as one smooth surface. */
const SMOOTH = Math.cos((40 * Math.PI) / 180);
const MIN_SIDES = 3;
/** Less of a curve than this, in degrees, cannot be told from flat faces that happen to fit. */
const MIN_ANGLE = 20;
/** From here on it counts as going all the way around. */
export const FULL_ANGLE = 350;

/** The circle's frame: 2D coordinates across the axis. */
interface Frame {
  axis: Vec3;
  u: Vec3;
  v: Vec3;
}

interface Circle {
  centre: Point2;
  radius: number;
}

const flatten = ({ u, v }: Frame, point: Vec3): Point2 => [dot(point, u), dot(point, v)];

const pointsOf = ({ mesh }: Surface, facet: Facet): Array<Vec3> =>
  facet.triangles.flatMap((triangle) => cornersOf(mesh, triangle));

function circleThrough([ax, ay]: Point2, [bx, by]: Point2, [cx, cy]: Point2): Circle | null {
  const [px, py, qx, qy] = [bx - ax, by - ay, cx - ax, cy - ay];
  const twice = 2 * (px * qy - py * qx);
  if (Math.abs(twice) < 1e-12) return null;
  const [p, q] = [px * px + py * py, qx * qx + qy * qy];
  const [x, y] = [(qy * p - py * q) / twice, (px * q - qx * p) / twice];
  return { centre: [ax + x, ay + y], radius: Math.hypot(x, y) };
}

/** The circle that fits the points best (least squares), or null if they do not define one. */
function fitCircle(points: Array<Point2>): Circle | null {
  const n = points.length;
  const mx = points.reduce((sum, [x]) => sum + x, 0) / n;
  const my = points.reduce((sum, [, y]) => sum + y, 0) / n;
  let [xx, xy, yy, xz, yz, zz] = [0, 0, 0, 0, 0, 0];
  for (const [px, py] of points) {
    const [x, y] = [px - mx, py - my];
    const z = x * x + y * y;
    xx += x * x;
    xy += x * y;
    yy += y * y;
    xz += x * z;
    yz += y * z;
    zz += z;
  }
  const determinant = 2 * (xx * yy - xy * xy);
  if (Math.abs(determinant) < 1e-12) return null;
  const x = (xz * yy - yz * xy) / determinant;
  const y = (yz * xx - xz * xy) / determinant;
  return { centre: [mx + x, my + y], radius: Math.sqrt(x * x + y * y + zz / n) };
}

/** How one facet sits on a circle, or null if it is not part of it. */
interface Fit {
  /** Whether it runs along the axis and spans the circle from corner to corner. */
  isSide: boolean;
  /** From the axis to the middle of its chord, and the length of that chord. */
  apothem: number;
  width: number;
  /** The part of the circle it covers, in radians. */
  middle: number;
  halfAngle: number;
  onCircle: Array<Point2>;
}

function fitFacet(
  points: ReadonlyArray<Vec3>,
  normal: Vec3,
  frame: Frame,
  { centre, radius }: Circle,
  concave: boolean,
  slack: number,
): Fit | null {
  const across = flatten(frame, normal);
  const tilt = Math.abs(dot(normal, frame.axis));
  // The end of a cylinder has its rim on the circle too, but faces along the axis.
  if (tilt > 0.7) return null;
  const outward = concave ? -1 : 1;
  const middle = Math.atan2(across[1] * outward, across[0] * outward);
  const parallel = tilt < 0.01;
  let [low, high] = [Infinity, -Infinity];
  let [lowOn, highOn] = [false, false];
  let apothem = Infinity;
  const onCircle: Array<Point2> = [];
  for (const point of points) {
    const flat = flatten(frame, point);
    const [x, y] = [flat[0] - centre[0], flat[1] - centre[1]];
    const away = Math.hypot(x, y);
    if (away > radius + slack) return null;
    const isOn = away >= radius - slack;
    // A side trimmed by another cut has corners inside the circle, but still faces its axis.
    if (!isOn && !parallel) return null;
    if (isOn) onCircle.push(flat);
    const angle = Math.atan2(
      y * Math.cos(middle) - x * Math.sin(middle),
      x * Math.cos(middle) + y * Math.sin(middle),
    );
    if (Math.abs(angle) > MAX_HALF_STEP) return null;
    apothem = Math.min(apothem, x * Math.cos(middle) + y * Math.sin(middle));
    if (angle < low) [low, lowOn] = [angle, isOn];
    if (angle > high) [high, highOn] = [angle, isOn];
  }
  if (onCircle.length === 0) return null;
  const isSide = parallel && lowOn && highOn && high - low > 1e-4;
  const width = 2 * radius * Math.sin((high - low) / 2);
  return {
    isSide,
    apothem,
    width,
    middle: middle + (low + high) / 2,
    halfAngle: (high - low) / 2,
    onCircle,
  };
}

/** The farthest of some points from another, seen along the axis. */
function farthest(points: ReadonlyArray<Vec3>, from: Vec3, axis: Vec3): Vec3 {
  let best = from;
  let reach = 0;
  for (const point of points) {
    const away = length(cross(subtract(point, from), axis));
    if (away > reach) [best, reach] = [point, away];
  }
  return best;
}

/** Two pieces that may lie on one curve, the axis they suggest and three points around it. */
interface Seed {
  first: number;
  second: number;
  axis: Vec3;
  curve: [Vec3, Vec3, Vec3];
  /** The axis comes from a flat face at one end, so no side has to confirm it. */
  isRim: boolean;
}

/** Fits the outermost points only, leaving out corners that a cut moved just inside the circle. */
function refine(members: ReadonlyMap<number, Fit>, first: Circle, tolerance: number): Circle {
  const points = [...members.values()].flatMap((fit) => fit.onCircle);
  let circle = fitCircle(points) ?? first;
  for (let pass = 0; pass < 3; pass++) {
    const { centre, radius } = circle;
    const outer = points.filter(
      ([x, y]) => Math.hypot(x - centre[0], y - centre[1]) >= radius - tolerance,
    );
    circle = fitCircle(outer) ?? circle;
  }
  return circle;
}

interface Growth {
  members: Map<number, Fit>;
  frame: Frame;
  circle: Circle;
  concave: boolean;
}

/** Follows the curve that a seed suggests, as far as it goes. */
function grow(
  surface: Surface,
  points: (facet: number) => Array<Vec3>,
  taken: ReadonlySet<number>,
  { first, second, axis, curve }: Seed,
  /** Points on the curve from an earlier pass, which pin it down better than the seed's three. */
  known: ReadonlyArray<Vec3> = [],
): Growth | null {
  const { facets, tolerance } = surface;
  const [one, two] = [facets[first], facets[second]];
  if (!one || !two) return null;
  const [u, v] = basis(axis);
  const frame: Frame = { axis, u, v };
  const shared = flatten(frame, curve[1]);
  let circle =
    known.length > 0
      ? fitCircle(known.map((point) => flatten(frame, point)))
      : circleThrough(flatten(frame, curve[0]), shared, flatten(frame, curve[2]));
  if (!circle || circle.radius < 50 * tolerance) return null;

  // Material on the inside of the curve means a post, outside means a hole.
  const facesOut = (facet: Facet, { centre }: Circle) => {
    const [nx, ny] = flatten(frame, facet.normal);
    return nx * (shared[0] - centre[0]) + ny * (shared[1] - centre[1]) > 0;
  };
  const concave = !facesOut(one, circle);
  if (concave === facesOut(two, circle)) return null;

  const members = new Map<number, Fit>();
  const queue: Array<number> = [];
  const accept = (facet: number) => {
    const normal = facets[facet]?.normal;
    if (!normal || !circle) return false;
    const slack = circle.radius * 2e-4 + tolerance * 5;
    const fit = fitFacet(points(facet), normal, frame, circle, concave, slack);
    if (!fit) return false;
    members.set(facet, fit);
    queue.push(facet);
    return true;
  };
  if (!accept(first) || !accept(second)) return null;
  let refitAt = 4;
  for (const member of queue) {
    for (const next of facets[member]?.neighbours.keys() ?? []) {
      if (!members.has(next) && !taken.has(next)) accept(next);
    }
    // The first guess comes from two short sides. More of the curve pins it down better.
    if (members.size >= refitAt) {
      circle = fitCircle([...members.values()].flatMap((fit) => fit.onCircle)) ?? circle;
      refitAt = members.size * 2;
    }
  }
  return { members, frame, circle: refine(members, circle, tolerance), concave };
}

/** The total length of a set of angle ranges, in degrees, without counting overlaps twice. */
function covered(ranges: Array<[from: number, to: number]>) {
  const turn = 2 * Math.PI;
  const parts = ranges
    .flatMap(([from, to]): Array<[number, number]> => {
      const start = ((from % turn) + turn) % turn;
      const end = start + to - from;
      return end > turn
        ? [
            [start, turn],
            [0, end - turn],
          ]
        : [[start, end]];
    })
    .sort(([first], [second]) => first - second);
  let total = 0;
  let reached = 0;
  for (const [from, to] of parts) {
    total += Math.max(0, to - Math.max(from, reached));
    reached = Math.max(reached, to);
  }
  return (total * 180) / Math.PI;
}

interface Found extends Growth {
  low: number;
  high: number;
}

/**
 * Follows the same curve again from what the first pass learned. One short edge can be slightly off
 * the axis, where rounding moved its ends. The edges of the whole curve average that out.
 */
function regrow(
  surface: Surface,
  points: (facet: number) => Array<Vec3>,
  taken: ReadonlySet<number>,
  seed: Seed,
  { members, frame, circle }: Growth,
): Growth | null {
  let sum: Vec3 = [0, 0, 0];
  for (const id of members.keys()) {
    for (const [next, { from, to }] of surface.facets[id]?.neighbours ?? []) {
      if (!members.has(next)) continue;
      const edge = subtract(to, from);
      const along = dot(edge, frame.axis);
      if (length(cross(edge, frame.axis)) > Math.abs(along) * 0.01) continue;
      sum = add(sum, scale(edge, Math.sign(along)));
    }
  }
  const onCurve = [...members.keys()].flatMap((id) =>
    points(id).filter((point) => {
      const [x, y] = flatten(frame, point);
      const away = Math.hypot(x - circle.centre[0], y - circle.centre[1]);
      return Math.abs(away - circle.radius) < circle.radius * 2e-4 + surface.tolerance * 5;
    }),
  );
  // Whichever axis keeps the points closest to one circle.
  const miss = (axis: Vec3) => {
    const [u, v] = basis(axis);
    const flat = onCurve.map((point) => flatten({ axis, u, v }, point));
    const fitted = fitCircle(flat);
    if (!fitted) return Infinity;
    const { centre, radius } = fitted;
    return flat.reduce(
      (worst, [x, y]) =>
        Math.max(worst, Math.abs(Math.hypot(x - centre[0], y - centre[1]) - radius)),
      0,
    );
  };
  const average = unit(sum) ?? seed.axis;
  const axis = miss(average) < miss(seed.axis) ? average : seed.axis;
  return grow(surface, points, taken, { ...seed, axis }, onCurve);
}

/** Whether flat faces only happen to fit a circle. */
function isUneven({ members }: Growth) {
  const fits = [...members.values()];
  const steps = fits.flatMap(({ halfAngle }) => (halfAngle > 1e-4 ? [halfAngle] : []));
  if (steps.length < MIN_SIDES) return true;
  const angle = covered(
    fits.map(({ middle, halfAngle }) => [middle - halfAngle, middle + halfAngle]),
  );
  if (angle < MIN_ANGLE) return true;
  // A real curve is cut into even steps. A wide face between two narrow ones is a chamfered corner.
  steps.sort((first, second) => first - second);
  const typical = steps[Math.floor(steps.length / 2)] ?? 0;
  return angle < FULL_ANGLE && (steps.at(-1) ?? 0) > 3 * typical;
}

/** Where some facets start and stop along an axis. */
function extent(
  ids: ReadonlyArray<number>,
  points: (facet: number) => Array<Vec3>,
  axis: Vec3,
): [low: number, high: number] {
  let [low, high] = [Infinity, -Infinity];
  for (const id of ids) {
    for (const point of points(id)) {
      const at = dot(point, axis);
      low = Math.min(low, at);
      high = Math.max(high, at);
    }
  }
  return [low, high];
}

/** Whether it is a strip of a ball, a ring or a rounded edge, which only looks like a cylinder. */
function isStripOfRounderShape(
  surface: Surface,
  points: (facet: number) => Array<Vec3>,
  /** The width of each flat side in the strip, or null for a piece that is not a whole side. */
  strip: ReadonlyMap<number, number | null>,
  axis: Vec3,
) {
  const [low, high] = extent([...strip.keys()], points, axis);
  let [smooth, total] = [0, 0];
  let [area, full, widest] = [0, 0, 0];
  for (const [id, width] of strip) {
    const facet = surface.facets[id];
    if (!facet) continue;
    if (width !== null) {
      area += facet.area;
      full += width * (high - low);
      widest = Math.max(widest, width);
    }
    for (const [next, border] of facet.neighbours) {
      const direction = unit(subtract(border.to, border.from));
      if (strip.has(next) || !direction) continue;
      if (Math.abs(dot(direction, axis)) > 0.999) continue;
      total += border.length;
      const turn = dot(facet.normal, surface.facets[next]?.normal ?? facet.normal);
      if (turn > SMOOTH) smooth += border.length;
    }
  }
  // The middle band of a ball is a true cylinder, but no longer than its own sides are wide.
  return smooth > total / 2 && (area < 0.999 * full || high - low < 1.5 * widest);
}

/** What is at one end of a hole, from the surface around it and what its axis meets. */
function readEnd(surface: Surface, found: Found, middle: Vec3, outward: 1 | -1): End {
  const { members, frame, low, high } = found;
  const out = scale(frame.axis, outward);
  let facing = 0;
  for (const id of members.keys()) {
    for (const [next, border] of surface.facets[id]?.neighbours ?? []) {
      if (members.has(next)) continue;
      const at = dot(scale(add(border.from, border.to), 0.5), frame.axis);
      if (at > (low + high) / 2 !== outward > 0) continue;
      facing += border.length * dot(surface.facets[next]?.normal ?? out, out);
    }
  }
  if (facing > 0) return "open";
  const isClear = castLine(surface.mesh, middle, out).crossings.every(({ at }) => at <= 0);
  return isClear ? "step" : "closed";
}

/**
 * Seeds from the rims of flat faces: where a hole or post meets a face it is square to, the face
 * gives the axis. Works however the round surface itself is cut into triangles.
 */
function rimSeeds({ facets, tolerance }: Surface): Array<Seed> {
  const seeds: Array<Seed> = [];
  const flat = facets.toSorted((one, two) => two.area - one.area);
  for (const { normal, neighbours } of flat) {
    if (neighbours.size < MIN_SIDES) continue;
    const walls = [...neighbours].filter(
      ([id, { length: size }]) =>
        size > 5 * tolerance && Math.abs(dot(facets[id]?.normal ?? normal, normal)) < 0.2,
    );
    // Every edge runs the same way round its face, so one ends where the next starts.
    const starts = new Map(walls.map((wall) => [wall[1].from.join(), wall]));
    for (const [first, { from, to }] of walls) {
      const next = starts.get(to.join());
      if (!next || next[0] === first) continue;
      seeds.push({
        first,
        second: next[0],
        axis: normal,
        curve: [from, to, next[1].to],
        isRim: true,
      });
    }
  }
  return seeds;
}

/** Seeds from pairs of flat sides, whose shared edge runs along the axis. */
function sideSeeds({ facets }: Surface, points: (facet: number) => Array<Vec3>): Array<Seed> {
  const pairs: Array<{ first: number; second: number; border: Border }> = [];
  facets.forEach((facet, first) => {
    for (const [second, border] of facet.neighbours) {
      const other = facets[second];
      if (second <= first || !other) continue;
      if (dot(facet.normal, other.normal) >= MIN_TURN) pairs.push({ first, second, border });
    }
  });
  // Long edges give the most precise axis.
  pairs.sort((one, two) => two.border.length - one.border.length);
  return pairs.flatMap(({ first, second, border }) => {
    const axis = unit(subtract(border.to, border.from));
    if (!axis) return [];
    const curve: Seed["curve"] = [
      farthest(points(first), border.from, axis),
      border.from,
      farthest(points(second), border.from, axis),
    ];
    return [{ first, second, axis, curve, isRim: false }];
  });
}

/** Finds the holes, posts and rounded corners in a mesh. */
export function findCylinders(surface: Surface): Array<Cylinder> {
  const { facets } = surface;
  const cache = new Map<number, Array<Vec3>>();
  const points = (facet: number) => {
    let known = cache.get(facet);
    if (!known) {
      const own = facets[facet];
      known = own ? pointsOf(surface, own) : [];
      cache.set(facet, known);
    }
    return known;
  };

  const taken = new Set<number>();
  const found: Array<Found> = [];
  /** Strips already turned down, by the facets in them, so their other seeds are skipped. */
  const refused = new Map<number, Set<number>>();
  let refusals = 0;
  const wasRefused = (first: number, second: number) => {
    const others = refused.get(second);
    return [...(refused.get(first) ?? [])].some((strip) => others?.has(strip));
  };
  // Most of a ball's facets are ruled out here, before the slower work of following a curve.
  const startsRounderShape = ({ first, second, axis, curve: [from, shared, to] }: Seed) => {
    const width = (point: Vec3) => length(cross(subtract(point, shared), axis));
    const strip = new Map([
      [first, width(from)],
      [second, width(to)],
    ]);
    return isStripOfRounderShape(surface, points, strip, axis);
  };
  for (const seed of [...rimSeeds(surface), ...sideSeeds(surface, points)]) {
    const { first, second } = seed;
    if (taken.has(first) || taken.has(second) || wasRefused(first, second)) continue;
    if (!seed.isRim && startsRounderShape(seed)) continue;
    const start = grow(surface, points, taken, seed);
    if (!start || isUneven(start)) continue;
    const growth = regrow(surface, points, taken, seed, start) ?? start;
    const { members, frame } = growth;
    // Slanted triangles on a cone can pass for a curve around an axis that is not there.
    const sides = [...members.values()].filter(({ isSide }) => isSide).length;
    if (!seed.isRim && sides < MIN_SIDES) continue;
    const strip = new Map([...members].map(([id, fit]) => [id, fit.isSide ? fit.width : null]));
    if (isStripOfRounderShape(surface, points, strip, frame.axis)) {
      refusals++;
      for (const id of members.keys()) {
        const strips = refused.get(id) ?? new Set();
        refused.set(id, strips.add(refusals));
      }
      continue;
    }
    for (const id of members.keys()) taken.add(id);
    const [low, high] = extent([...members.keys()], points, frame.axis);
    found.push({ ...growth, low, high });
  }

  return mergeAligned(found, surface.tolerance).map((group) => describe(surface, group));
}

const centreOf = ({ frame, circle }: Found): Vec3 =>
  add(scale(frame.u, circle.centre[0]), scale(frame.v, circle.centre[1]));

/** Joins pieces of one hole or post that another cut has split apart along its length. */
function mergeAligned(found: Array<Found>, tolerance: number): Array<Array<Found>> {
  const groups: Array<Array<Found>> = [];
  for (const piece of found) {
    const group = groups.find(([lead]) => {
      if (lead?.concave !== piece.concave) return false;
      const slack = lead.circle.radius * 1e-3 + tolerance * 5;
      if (Math.abs(lead.circle.radius - piece.circle.radius) > slack) return false;
      if (length(cross(lead.frame.axis, piece.frame.axis)) > 1e-3) return false;
      const apart = subtract(centreOf(piece), centreOf(lead));
      if (length(cross(apart, lead.frame.axis)) > slack) return false;
      const flip = dot(lead.frame.axis, piece.frame.axis) > 0 ? 1 : -1;
      const ends = [piece.low * flip, piece.high * flip];
      return Math.min(...ends) < lead.high - slack && Math.max(...ends) > lead.low + slack;
    });
    if (group) group.push(piece);
    else groups.push([piece]);
  }
  return groups;
}

function describe(surface: Surface, group: Array<Found>): Cylinder {
  const [lead] = group;
  if (!lead) throw new Error("Expected at least one piece.");
  // Along the axis's largest direction, so the same hole always reads the same way round.
  const largest = lead.frame.axis.reduce((best, value) =>
    Math.abs(value) > Math.abs(best) + 1e-6 ? value : best,
  );
  const flip = largest < 0 ? -1 : 1;
  const axis = scale(lead.frame.axis, flip);
  const centre = centreOf(lead);
  let [low, high] = [Infinity, -Infinity];
  const ranges: Array<[number, number]> = [];
  let innerRadius = lead.circle.radius;
  for (const { members, frame, low: from, high: to } of group) {
    const sign = dot(frame.axis, axis) > 0 ? 1 : -1;
    low = Math.min(low, from * sign, to * sign);
    high = Math.max(high, from * sign, to * sign);
    for (const { isSide, apothem, middle: towards, halfAngle } of members.values()) {
      // Every piece's angles are turned into the first one's frame.
      const direction = add(scale(frame.u, Math.cos(towards)), scale(frame.v, Math.sin(towards)));
      const [x, y] = flatten(lead.frame, direction);
      const middle = Math.atan2(y, x);
      ranges.push([middle - halfAngle, middle + halfAngle]);
      if (isSide) innerRadius = Math.min(innerRadius, apothem);
    }
  }
  const at = (along: number) => add(centre, scale(axis, along - dot(centre, axis)));
  const middle = at((low + high) / 2);
  const endOf = (end: 1 | -1): End => {
    if (!lead.concave) return "open";
    const sign = dot(lead.frame.axis, axis) > 0 ? 1 : -1;
    return readEnd(surface, lead, middle, end * sign > 0 ? 1 : -1);
  };
  return {
    facets: group.flatMap(({ members }) => [...members.keys()]),
    axis,
    start: at(low),
    end: at(high),
    radius: lead.circle.radius,
    innerRadius,
    angle: Math.min(360, covered(ranges)),
    concave: lead.concave,
    ends: [endOf(-1), endOf(1)],
  };
}
