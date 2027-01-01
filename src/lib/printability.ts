import { createRayCaster } from "./mesh-rays";
import type { Point3 } from "./kernel";
import type { Mesh } from "./mesh";

/**
 * Checks whether a model will print well on a filament (FDM) printer, in the orientation it is
 * modelled in: Z up, its lowest point on the bed. These are the geometry problems a slicer or a
 * failed print would show, found early enough to fix in the source.
 */

export interface PrintSettings {
  bed: Point3;
  /** Degrees from vertical that print without support: 0 is a wall and 90 a flat ceiling. */
  maxOverhang: number;
  /** The thinnest wall that prints reliably, in millimetres. */
  minWall: number;
}

/** 45° is the usual rule for filament, and 0.8 mm is two lines of a standard 0.4 mm nozzle. */
export const DEFAULT_MAX_OVERHANG = 45;
export const DEFAULT_MIN_WALL = 0.8;

export type PrintCheckId = "watertight" | "fits_bed" | "overhangs" | "thin_walls" | "bed_contact";

/** A place on the model to look at, in its own coordinates. */
export interface PrintSpot {
  at: Point3;
  note: string;
}

export interface PrintCheck {
  id: PrintCheckId;
  /** `fail` will not print as it is; `warn` may need support or a change; `pass` is fine. */
  status: "pass" | "warn" | "fail";
  summary: string;
  spots: Array<PrintSpot>;
  /** The STL facets involved, for highlighting. */
  triangleIds: Array<number>;
}

export interface PrintReport {
  /** The worst status of any check. */
  status: PrintCheck["status"];
  checks: Array<PrintCheck>;
}

/** One print layer, about: what lies this low is held by the bed. */
const LAYER = 0.2;
/** Flat faces this thin still print, as two layers. */
const MIN_FLAT = 2 * LAYER;
/** Slicers close gaps narrower than this on their own. */
const HAIRLINE = 0.01;
/** Filament reaches this far between two supported sides without drooping much. */
const MAX_BRIDGE = 10;
/** Overhangs that reach out less than this, such as raised lettering, print well enough. */
const MIN_REACH = 1;
/** Rounded models sit right at the limit in places, so allow for that. */
const ANGLE_SLACK = 0.5;
const MAX_SPOTS = 5;
/** Wall thickness is measured from this many points, plus the middle of this many facets. */
const WALL_SAMPLES = 4_000;
/** Beyond this many loose edges the mesh is broken, not merely cracked. */
const MAX_HAIRLINE_EDGES = 2_000;

type Vec = [x: number, y: number, z: number];

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const subtract = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const round = (value: number, digits = 1) => Number(value.toFixed(digits)) + 0;
const toPoint = ([x, y, z]: Vec): Point3 => ({ x: round(x), y: round(y), z: round(z) });
const radians = (degrees: number) => (degrees * Math.PI) / 180;
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

/** The mesh with what every check needs worked out once. */
function prepare(mesh: Mesh) {
  const { vertices, triangles } = mesh;
  const count = triangles.length / 3;
  const vertex = (id: number): Vec => [
    vertices[id * 3] ?? 0,
    vertices[id * 3 + 1] ?? 0,
    vertices[id * 3 + 2] ?? 0,
  ];
  /** Where half-edge `half` starts. Half-edges 3t, 3t+1 and 3t+2 go around triangle t. */
  const start = (half: number) => triangles[half] ?? 0;
  const next = (half: number) => (half % 3 === 2 ? half - 2 : half + 1);
  const corners = (triangle: number): [Vec, Vec, Vec] => [
    vertex(start(triangle * 3)),
    vertex(start(triangle * 3 + 1)),
    vertex(start(triangle * 3 + 2)),
  ];

  const normals = new Float64Array(count * 3);
  const areas = new Float64Array(count);
  let volume = 0;
  for (let triangle = 0; triangle < count; triangle++) {
    const [a, b, c] = corners(triangle);
    const [ux, uy, uz] = subtract(b, a);
    const [vx, vy, vz] = subtract(c, a);
    const cross: Vec = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(...cross);
    areas[triangle] = length / 2;
    volume += dot(a, cross) / 6;
    if (length > 0)
      normals.set([cross[0] / length, cross[1] / length, cross[2] / length], triangle * 3);
  }
  const normal = (triangle: number): Vec => [
    normals[triangle * 3] ?? 0,
    normals[triangle * 3 + 1] ?? 0,
    normals[triangle * 3 + 2] ?? 0,
  ];

  /** The half-edge on the other side of each edge, or -1 where there is not exactly one. */
  const twins = new Int32Array(triangles.length).fill(-1);
  /** Half-edges with nothing on the other side: the rims of holes in the surface. */
  const open: Array<number> = [];
  /** Half-edges shared by more than two faces, or by two that face opposite ways. */
  const tangled: Array<number> = [];
  const byEdge = new Map<number, number | Array<number>>();
  const total = vertices.length / 3;
  for (let half = 0; half < triangles.length; half++) {
    const [from, to] = [start(half), start(next(half))];
    if (from === to) continue;
    const key = Math.min(from, to) * total + Math.max(from, to);
    const seen = byEdge.get(key);
    if (seen === undefined) byEdge.set(key, half);
    else if (typeof seen === "number") byEdge.set(key, [seen, half]);
    else seen.push(half);
  }
  for (const halves of byEdge.values()) {
    if (typeof halves === "number") {
      open.push(halves);
      continue;
    }
    const [first = 0, second = 0] = halves;
    if (halves.length === 2 && start(first) !== start(second)) {
      twins[first] = second;
      twins[second] = first;
    } else {
      tangled.push(...halves);
    }
  }
  return { mesh, count, volume, vertex, start, next, corners, normal, areas, twins, open, tangled };
}

type Prepared = ReturnType<typeof prepare>;

const triangleOf = (half: number) => Math.floor(half / 3);

/** Up to MAX_SPOTS places that are not all on top of each other, in the order given. */
function spread<T extends { at: Vec }>(items: ReadonlyArray<T>, { size }: Mesh["bounds"]) {
  const apart = Math.hypot(size.x, size.y, size.z) / 4;
  const kept: Array<T> = [];
  for (const item of items) {
    if (kept.length === MAX_SPOTS) break;
    if (kept.every(({ at }) => Math.hypot(...subtract(at, item.at)) > apart)) kept.push(item);
  }
  return kept;
}

function checkWatertight(prepared: Prepared): PrintCheck {
  const { mesh, vertex, start, next, open, tangled, volume } = prepared;
  const id = "watertight";
  const middle = (half: number): Vec => {
    const [a, b] = [vertex(start(half)), vertex(start(next(half)))];
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  };
  const report = (
    status: PrintCheck["status"],
    summary: string,
    halves: ReadonlyArray<number>,
    note: string,
  ): PrintCheck => ({
    id,
    status,
    summary,
    spots: spread(
      halves.map((half) => ({ at: middle(half) })),
      mesh.bounds,
    ).map(({ at }) => ({ at: toPoint(at), note })),
    triangleIds: [...new Set(halves.map(triangleOf))],
  });

  if (open.length > 0) {
    // Booleans can leave cracks far thinner than a print line, where edges run along each other
    // without sharing vertices. In a real hole, the middle of an edge is far from the others.
    const segments = open.map((half) => [vertex(start(half)), vertex(start(next(half)))] as const);
    const holes =
      open.length > MAX_HAIRLINE_EDGES
        ? open
        : open.filter((half, index) => {
            const point = middle(half);
            return !segments.some(
              ([a, b], other) => other !== index && distanceToSegment(point, a, b) < HAIRLINE,
            );
          });
    if (holes.length > 0) {
      return report(
        "fail",
        `The surface has holes: ${plural(holes.length, "edge")} with nothing on the other side. A slicer may fill or drop parts of it.`,
        holes,
        "Edge of a hole in the surface",
      );
    }
    return report(
      "warn",
      `The surface has hairline cracks, under ${HAIRLINE} mm wide. Slicers normally repair these on import.`,
      open,
      "Hairline crack",
    );
  }
  if (volume <= 0) {
    return report("fail", "The surface is inside out or encloses no volume.", [], "");
  }
  if (tangled.length > 0) {
    return report(
      "warn",
      "Parts meet along an edge with no thickness, so they may print separately. Overlap them slightly or leave a gap.",
      tangled,
      "Parts touch only along this edge",
    );
  }
  return report("pass", "The surface is closed, with no holes.", [], "");
}

function distanceToSegment(point: Vec, a: Vec, b: Vec) {
  const along = subtract(b, a);
  const from = subtract(point, a);
  const t = Math.min(1, Math.max(0, dot(from, along) / (dot(along, along) || 1)));
  return Math.hypot(from[0] - along[0] * t, from[1] - along[1] * t, from[2] - along[2] * t);
}

/** The corners of the model's outline seen along the axis that is neither `across` nor `along`. */
function outline({ vertices }: Mesh, across: number, along: number) {
  const points: Array<[number, number]> = [];
  for (let at = 0; at < vertices.length; at += 3)
    points.push([vertices[at + across] ?? 0, vertices[at + along] ?? 0]);
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (ordered: Array<[number, number]>) => {
    const hull: Array<[number, number]> = [];
    for (const point of ordered) {
      for (;;) {
        const [a, b] = [hull.at(-2), hull.at(-1)];
        if (!a || !b) break;
        const turn = (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
        if (turn > 0) break;
        hull.pop();
      }
      hull.push(point);
    }
    return hull.slice(0, -1);
  };
  return [...half(points), ...half(points.reverse())];
}

function checkBed(mesh: Mesh, bed: Point3): PrintCheck {
  const { size } = mesh.bounds;
  const slack = 0.01;
  const dimensions = (point: Point3) =>
    `${round(point.x)} × ${round(point.y)} × ${round(point.z)} mm`;
  const report = (status: PrintCheck["status"], summary: string): PrintCheck => ({
    id: "fits_bed",
    status,
    summary: `${dimensions(size)} ${summary}`,
    spots: [],
    triangleIds: [],
  });
  /** How far to turn the model on the bed to make it fit, resting with `up` vertical, or null. */
  const turnToFit = (up: 0 | 1 | 2) => {
    const sizes = [size.x, size.y, size.z];
    const [across, along] = up === 2 ? [0, 1] : up === 1 ? [0, 2] : [1, 2];
    if ((sizes[up] ?? 0) > bed.z + slack) return null;
    const fits = (width: number, depth: number) => width <= bed.x + slack && depth <= bed.y + slack;
    const [width = 0, depth = 0] = [sizes[across], sizes[along]];
    if (fits(width, depth)) return 0;
    if (fits(depth, width)) return 90;
    const hull = outline(mesh, across, along);
    for (let angle = 1; angle < 180; angle++) {
      const [cos, sin] = [Math.cos(radians(angle)), Math.sin(radians(angle))];
      const u = hull.map(([x, y]) => x * cos - y * sin);
      const v = hull.map(([x, y]) => x * sin + y * cos);
      if (fits(Math.max(...u) - Math.min(...u), Math.max(...v) - Math.min(...v))) return angle;
    }
    return null;
  };

  const space = `the ${dimensions(bed)} print space`;
  const angle = turnToFit(2);
  if (angle !== null) {
    return report(
      "pass",
      `fits ${space}${angle === 0 ? "" : ` when turned ${angle}° on the bed`}.`,
    );
  }
  if (turnToFit(0) !== null || turnToFit(1) !== null) {
    return report("warn", `fits ${space} only when laid on its side.`);
  }
  const scale = Math.min(
    Math.max(Math.min(bed.x / size.x, bed.y / size.y), Math.min(bed.x / size.y, bed.y / size.x)),
    bed.z / size.z,
  );
  return report(
    "fail",
    `does not fit ${space}. Split it, or scale it to ${Math.floor(scale * 100)}% or less.`,
  );
}

/** Facets within a layer of the model's lowest point, which the bed holds up. */
function restsOnBed({ mesh, corners }: Prepared, triangle: number) {
  const floor = mesh.bounds.min.z + LAYER;
  return corners(triangle).every(([, , z]) => z <= floor);
}

interface Overhang {
  at: Vec;
  triangleIds: Array<number>;
  /** Seen from above, in square millimetres. */
  area: number;
  /** The steepest part, in degrees from vertical. */
  angle: number;
  /** The gap crossed if both ends are held up, or null if one end hangs free. */
  bridge: number | null;
}

/** Connected areas that face down more steeply than the limit, largest first. */
function findOverhangs(prepared: Prepared, maxOverhang: number): Array<Overhang> {
  const { count, normal, areas, twins, corners, vertex, start, next } = prepared;
  const steepest = -Math.sin(radians(Math.min(90, maxOverhang + ANGLE_SLACK)));
  const isOverhang = new Uint8Array(count);
  for (let triangle = 0; triangle < count; triangle++) {
    if ((areas[triangle] ?? 0) === 0 || normal(triangle)[2] >= steepest) continue;
    if (!restsOnBed(prepared, triangle)) isOverhang[triangle] = 1;
  }

  const found: Array<Overhang> = [];
  const visited = new Uint8Array(count);
  for (let seed = 0; seed < count; seed++) {
    if (!isOverhang[seed] || visited[seed]) continue;
    visited[seed] = 1;
    const triangleIds = [seed];
    const centre: Vec = [0, 0, 0];
    let area = 0;
    let perimeter = 0;
    let lowest = 0;
    /** Edges with a wall under them, and the horizontal direction out of the overhang there. */
    const held: Array<{ at: Vec; out: Vec }> = [];
    // The list grows while it is walked, until the whole connected area is in it.
    for (const triangle of triangleIds) {
      const facing = normal(triangle);
      const below = (areas[triangle] ?? 0) * -facing[2];
      const [a, b, c] = corners(triangle);
      for (const axis of [0, 1, 2] as const)
        centre[axis] += ((a[axis] + b[axis] + c[axis]) / 3) * below;
      area += below;
      lowest = Math.min(lowest, facing[2]);
      for (let half = triangle * 3; half < triangle * 3 + 3; half++) {
        const twin = twins[half] ?? -1;
        const neighbour = triangleOf(twin);
        if (twin !== -1 && isOverhang[neighbour]) {
          if (!visited[neighbour]) {
            visited[neighbour] = 1;
            triangleIds.push(neighbour);
          }
          continue;
        }
        const [from, to] = [vertex(start(half)), vertex(start(next(half)))];
        const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
        const length = Math.hypot(dx, dy);
        perimeter += length;
        if (twin === -1 || length === 0) continue;
        // An inside corner means that the neighbour is a wall going down from this edge.
        const opposite = vertex(start(next(next(twin))));
        if (dot(subtract(opposite, from), facing) <= 1e-4) continue;
        // Facets run counter-clockwise seen from outside, which for these is from below.
        held.push({
          at: [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, 0],
          out: [-dy / length, dx / length, 0],
        });
      }
    }
    // Twice the area over the perimeter is the width of a strip or ring, however long it is.
    if (area === 0 || (2 * area) / perimeter < MIN_REACH) continue;
    found.push({
      at: [centre[0] / area, centre[1] / area, centre[2] / area],
      triangleIds,
      area,
      angle: (Math.asin(-lowest) * 180) / Math.PI,
      bridge: bridgeSpan(prepared, triangleIds, held),
    });
  }
  return found.sort((a, b) => b.area - a.area);
}

/** The shortest gap between two facing walls that hold up all of the overhang between them. */
function bridgeSpan(
  { corners }: Prepared,
  triangleIds: ReadonlyArray<number>,
  held: ReadonlyArray<{ at: Vec; out: Vec }>,
) {
  // Comparing every pair is quadratic, and a spread of them is enough to find the direction.
  const step = Math.ceil(held.length / 128);
  const edges = held.filter((_, index) => index % step === 0);
  let best: { span: number; along: Vec } | null = null;
  for (const [index, one] of edges.entries()) {
    for (const other of edges.slice(index + 1)) {
      if (dot(one.out, other.out) > -0.9) continue;
      const span = dot(subtract(one.at, other.at), one.out);
      if (span > 0 && (best === null || span < best.span)) best = { span, along: one.out };
    }
  }
  if (!best) return null;
  let [low, high] = [Infinity, -Infinity];
  for (const triangle of triangleIds) {
    for (const corner of corners(triangle)) {
      const position = dot(corner, best.along);
      low = Math.min(low, position);
      high = Math.max(high, position);
    }
  }
  // If it reaches past the walls, part of it hangs free.
  return high - low > best.span * 1.1 + 0.1 ? null : high - low;
}

function checkOverhangs(prepared: Prepared, maxOverhang: number): PrintCheck {
  const all = findOverhangs(prepared, maxOverhang);
  const unsupported = all.filter(({ bridge }) => bridge === null || bridge > MAX_BRIDGE);
  const bridges = all.length - unsupported.length;
  const alsoBridges =
    bridges > 0
      ? ` ${plural(bridges, "short span")} held at both ends should print without support.`
      : "";
  if (unsupported.length === 0) {
    return {
      id: "overhangs",
      status: "pass",
      summary: `Nothing needs support: no large area leans out more than ${maxOverhang}°.${alsoBridges}`,
      spots: [],
      triangleIds: [],
    };
  }
  const area = unsupported.reduce((total, overhang) => total + overhang.area, 0);
  return {
    id: "overhangs",
    status: "warn",
    summary: `${plural(unsupported.length, "area")} (${round(area)} mm²) ${unsupported.length === 1 ? "leans" : "lean"} out more than ${maxOverhang}° from vertical and ${unsupported.length === 1 ? "needs" : "need"} support, a chamfer or another orientation.${alsoBridges}`,
    spots: unsupported.slice(0, MAX_SPOTS).map((overhang) => ({
      at: toPoint(overhang.at),
      note:
        overhang.bridge === null
          ? `${round(overhang.area)} mm² overhang, up to ${Math.round(overhang.angle)}°`
          : `${round(overhang.area)} mm² ceiling spanning ${round(overhang.bridge)} mm`,
    })),
    triangleIds: unsupported.flatMap(({ triangleIds }) => triangleIds),
  };
}

/** Points spread evenly over the surface, plus the middle of facets that spread might miss. */
function* surfacePoints({ count, areas, corners }: Prepared): Generator<[number, Vec]> {
  const step = Math.ceil(count / WALL_SAMPLES);
  for (let triangle = 0; triangle < count; triangle += step) {
    if ((areas[triangle] ?? 0) === 0) continue;
    const [a, b, c] = corners(triangle);
    yield [
      triangle,
      [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3],
    ];
  }
  const spacing = areas.reduce((total, area) => total + area, 0) / WALL_SAMPLES;
  let index = 0;
  let passed = 0;
  for (let triangle = 0; triangle < count; triangle++) {
    passed += areas[triangle] ?? 0;
    const [a, b, c] = corners(triangle);
    for (; index < WALL_SAMPLES && (index + 0.5) * spacing < passed; index++) {
      // A sequence that fills the triangle evenly, and the same way on every run.
      let s = (0.5 + index * 0.7548776662466927) % 1;
      let t = (0.5 + index * 0.5698402909980532) % 1;
      if (s + t > 1) [s, t] = [1 - s, 1 - t];
      const mix = (axis: 0 | 1 | 2) => a[axis] + (b[axis] - a[axis]) * s + (c[axis] - a[axis]) * t;
      yield [triangle, [mix(0), mix(1), mix(2)]];
    }
  }
}

function checkWalls(prepared: Prepared, minWall: number): PrintCheck {
  const { mesh, normal } = prepared;
  const rays = createRayCaster(mesh);
  const thin: Array<{ at: Vec; thickness: number; triangles: [number, number] }> = [];
  const origin = new Float64Array(3);
  const direction = new Float64Array(3);
  for (const [triangle, point] of surfacePoints(prepared)) {
    const facing = normal(triangle);
    origin.set(point);
    direction.set([-facing[0], -facing[1], -facing[2]]);
    const hit = rays.exit(origin, direction, 1e-3);
    // Layers can be thinner than lines are wide, so flat plates may be thinner than walls.
    const limit = Math.abs(facing[2]) > 0.7 ? Math.min(MIN_FLAT, minWall) : minWall;
    // Just under the limit is rounding: a wall drawn at 0.8 mm is not thinner than 0.8 mm.
    if (!hit || hit.distance > limit * 0.99) continue;
    // Near any sharp edge the far side is close but at an angle. A thin wall's sides are parallel.
    if (dot(facing, normal(hit.triangle)) > -0.9) continue;
    const middle = (axis: 0 | 1 | 2) => point[axis] - (facing[axis] * hit.distance) / 2;
    const at: Vec = [middle(0), middle(1), middle(2)];
    thin.push({ at, thickness: hit.distance, triangles: [triangle, hit.triangle] });
  }
  thin.sort((a, b) => a.thickness - b.thickness);
  const thinnest = thin[0];
  if (!thinnest) {
    return {
      id: "thin_walls",
      status: "pass",
      summary: `No walls thinner than ${minWall} mm found.`,
      spots: [],
      triangleIds: [],
    };
  }
  return {
    id: "thin_walls",
    status: "warn",
    summary: `Some parts are only ${round(thinnest.thickness, 2)} mm thick. Walls under ${minWall} mm and flat plates under ${round(Math.min(MIN_FLAT, minWall), 2)} mm print weakly or not at all.`,
    spots: spread(thin, mesh.bounds).map(({ at, thickness }) => ({
      at: toPoint(at),
      note: `${round(thickness, 2)} mm thick`,
    })),
    triangleIds: [...new Set(thin.flatMap(({ triangles }) => triangles))],
  };
}

function checkContact(prepared: Prepared): PrintCheck {
  const { mesh, count, normal, areas } = prepared;
  let area = 0;
  const triangleIds: Array<number> = [];
  for (let triangle = 0; triangle < count; triangle++) {
    const down = -normal(triangle)[2];
    if (down <= 0.01 || !restsOnBed(prepared, triangle)) continue;
    area += (areas[triangle] ?? 0) * down;
    triangleIds.push(triangle);
  }
  const height = mesh.bounds.size.z;
  const touching = `${round(area)} mm² of the model touches the bed`;
  // Tall for its footing. A 10 × 10 mm base is taken to hold about 50 mm of height.
  const steady = height <= 5 * Math.sqrt(area);
  return {
    id: "bed_contact",
    status: steady ? "pass" : "warn",
    summary: steady
      ? `${touching}.`
      : `Only ${touching}, for ${round(height)} mm of height. It may come loose: add a flat base, turn it, or print with a brim.`,
    spots: [],
    triangleIds: steady ? [] : triangleIds,
  };
}

const SEVERITY = { pass: 0, warn: 1, fail: 2 } as const;

export const worstStatus = (statuses: ReadonlyArray<PrintCheck["status"]>) =>
  statuses.reduce((worst, status) => (SEVERITY[status] > SEVERITY[worst] ? status : worst), "pass");

export function checkPrintability(mesh: Mesh, settings: PrintSettings): PrintReport {
  const prepared = prepare(mesh);
  const checks = [
    checkWatertight(prepared),
    checkBed(mesh, settings.bed),
    checkOverhangs(prepared, settings.maxOverhang),
    checkWalls(prepared, settings.minWall),
    checkContact(prepared),
  ];
  return { status: worstStatus(checks.map(({ status }) => status)), checks };
}
