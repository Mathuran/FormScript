import { FULL_ANGLE, findCylinders } from "./cylinders";
import { cornersOf, readSurface } from "./surface";
import { add, angleBetween, cross, distance, dot, length, scale, subtract, unit } from "./vec";
import type { Surface } from "./surface";
import type { Mesh } from "../mesh";
import type { Vec3 } from "../selection";

/*
 * Reads dimensions off a compiled mesh: the holes, posts, rounded corners and flat faces it has,
 * and the distances between them. Shared by the MCP server and the Studio, so both give the same
 * numbers. Lengths are in millimetres, in the code's own frame.
 */

export interface FaceFeature {
  id: string;
  kind: "face";
  /** Points out of the material. */
  normal: Vec3;
  centre: Vec3;
  min: Vec3;
  max: Vec3;
  /** Square millimetres. */
  area: number;
  /** Indexes into the STL. */
  triangleIds: Array<number>;
}

export interface RoundFeature {
  id: string;
  /** A hole, a post (the outside of a cylinder), or an arc that goes only part of the way around. */
  kind: "hole" | "post" | "arc";
  /** Across the corners of the curve's flat sides: the size the model's code gives. */
  diameter: number;
  /** Across the flat sides: the largest round pin that fits a hole. */
  acrossFlats: number;
  /** Degrees around the axis. */
  angle: number;
  /** True when the material is around the curve, as in a hole or an inside corner. */
  concave: boolean;
  axis: Vec3;
  start: Vec3;
  end: Vec3;
  /** Along the axis: the depth of a hole or the height of a post. */
  length: number;
  /** For holes: nothing blocks the axis at either end. */
  through: boolean;
  /** For holes: an end has a shoulder around a narrower hole, as in a counterbore. */
  stepped: boolean;
  triangleIds: Array<number>;
}

export type Feature = FaceFeature | RoundFeature;

export interface Body {
  min: Vec3;
  max: Vec3;
  /** Cubic millimetres. Negative for a closed cavity inside another body. */
  volume: number;
}

export interface ModelFeatures {
  bodies: Array<Body>;
  /** Square millimetres, inside surfaces included. */
  surfaceArea: number;
  centreOfMass: Vec3;
  holes: Array<RoundFeature>;
  posts: Array<RoundFeature>;
  arcs: Array<RoundFeature>;
  /** Largest first. */
  faces: Array<FaceFeature>;
}

function boundsOf(points: ReadonlyArray<Vec3>) {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const point of points) {
    for (const axis of [0, 1, 2] as const) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
  }
  return { min, max };
}

const MIN_VOLUME = 1e-3;

function readBodies(surface: Surface) {
  const corners: Array<Array<Vec3>> = Array.from({ length: surface.bodyCount }, () => []);
  const volumes = new Float64Array(surface.bodyCount);
  let moment: Vec3 = [0, 0, 0];
  let volume = 0;
  surface.bodyOf.forEach((body, triangle) => {
    const [a, b, c] = cornersOf(surface.mesh, triangle);
    corners[body]?.push(a, b, c);
    // The signed volume between the triangle and the origin.
    const part = dot(a, cross(b, c)) / 6;
    volumes[body] = (volumes[body] ?? 0) + part;
    volume += part;
    moment = add(moment, scale(add(add(a, b), c), part / 4));
  });
  const bodies = corners
    .map((points, body) => ({ ...boundsOf(points), volume: volumes[body] ?? 0 }))
    // Boolean operations can leave folded scraps of surface with nothing inside.
    .filter((body) => Math.abs(body.volume) > MIN_VOLUME);
  bodies.sort((first, second) => second.volume - first.volume);
  return { bodies, centreOfMass: volume === 0 ? moment : scale(moment, 1 / volume) };
}

function readFace(surface: Surface, index: number): FaceFeature | null {
  const facet = surface.facets[index];
  if (!facet || !(facet.area > 0)) return null;
  let centre: Vec3 = [0, 0, 0];
  const points: Array<Vec3> = [];
  for (const triangle of facet.triangles) {
    const [a, b, c] = cornersOf(surface.mesh, triangle);
    points.push(a, b, c);
    const area = length(cross(subtract(b, a), subtract(c, a))) / 2;
    centre = add(centre, scale(add(add(a, b), c), area / 3));
  }
  return {
    id: "",
    kind: "face",
    normal: facet.normal,
    centre: scale(centre, 1 / facet.area),
    ...boundsOf(points),
    area: facet.area,
    triangleIds: facet.triangles,
  };
}

/** Ids stay the same for the same geometry, because the order depends on nothing else. */
function byPosition(first: Vec3, second: Vec3) {
  for (const axis of [2, 1, 0] as const) {
    const apart = first[axis] - second[axis];
    if (Math.abs(apart) > 1e-3) return apart;
  }
  return 0;
}

const withIds = <T extends Feature>(letter: string, features: Array<T>): Array<T> =>
  features.map((feature, index) => ({ ...feature, id: `${letter}${index + 1}` }));

/** Finds everything on the model that can be measured. Takes well under a second. */
export function readFeatures(mesh: Mesh): ModelFeatures {
  const surface = readSurface(mesh);
  const cylinders = findCylinders(surface);
  const round = cylinders
    .map((cylinder): RoundFeature => {
      const full = cylinder.angle >= FULL_ANGLE;
      return {
        id: "",
        kind: !full ? "arc" : cylinder.concave ? "hole" : "post",
        diameter: cylinder.radius * 2,
        acrossFlats: cylinder.innerRadius * 2,
        angle: full ? 360 : cylinder.angle,
        concave: cylinder.concave,
        axis: cylinder.axis,
        start: cylinder.start,
        end: cylinder.end,
        length: distance(cylinder.start, cylinder.end),
        through: full && cylinder.concave && !cylinder.ends.includes("closed"),
        stepped: full && cylinder.ends.includes("step"),
        triangleIds: cylinder.facets.flatMap((facet) => surface.facets[facet]?.triangles ?? []),
      };
    })
    .sort((first, second) => {
      const wider = second.diameter - first.diameter;
      return Math.abs(wider) > 1e-3 ? wider : byPosition(first.start, second.start);
    });
  const curved = new Set(cylinders.flatMap(({ facets }) => facets));
  const faces = surface.facets
    .flatMap((_, index) => (curved.has(index) ? [] : (readFace(surface, index) ?? [])))
    .sort((first, second) => {
      const larger = second.area - first.area;
      return Math.abs(larger) > 1e-3 ? larger : byPosition(first.centre, second.centre);
    });
  const ofKind = (kind: RoundFeature["kind"]) => round.filter((feature) => feature.kind === kind);
  return {
    ...readBodies(surface),
    surfaceArea: surface.facets.reduce((sum, { area }) => sum + area, 0),
    holes: withIds("H", ofKind("hole")),
    posts: withIds("P", ofKind("post")),
    arcs: withIds("A", ofKind("arc")),
    faces: withIds("F", faces),
  };
}

export const allFeatures = ({ holes, posts, arcs, faces }: ModelFeatures): Array<Feature> => [
  ...holes,
  ...posts,
  ...arcs,
  ...faces,
];

/** Something to measure from or to. */
export type Target = Feature | { kind: "point"; point: Vec3 };

export interface Measurement {
  /** What `distance` is, in words, such as "between the two axes". */
  description: string;
  /** Millimetres. Null when the two have no single distance, such as faces at an angle. */
  distance: number | null;
  /** The line the distance was measured along. */
  from: Vec3;
  to: Vec3;
  /** Degrees between the two directions, from 0 to 90, when they are not parallel. */
  angle?: number;
  /** Between the nearest edges of two holes, or from a hole's edge to a face. */
  edgeToEdge?: number;
}

/** Directions closer than this, in degrees, are parallel. */
const PARALLEL = 0.05;

const isRound = (target: Target): target is RoundFeature =>
  target.kind === "hole" || target.kind === "post" || target.kind === "arc";

const middleOf = ({ start, end }: RoundFeature) => scale(add(start, end), 0.5);

const onPlane = (point: Vec3, { centre, normal }: FaceFeature) =>
  subtract(point, scale(normal, dot(subtract(point, centre), normal)));

const onAxis = (point: Vec3, { start, axis }: RoundFeature) =>
  add(start, scale(axis, dot(subtract(point, start), axis)));

function straight(description: string, from: Vec3, to: Vec3): Measurement {
  return { description, distance: distance(from, to), from, to };
}

const reversed = (measured: Measurement): Measurement => ({
  ...measured,
  from: measured.to,
  to: measured.from,
});

function betweenRounds(a: RoundFeature, b: RoundFeature): Measurement {
  const angle = angleBetween(a.axis, b.axis);
  if (angle > PARALLEL) {
    // The shortest line between two axes that are not parallel is square to both.
    const normal = unit(cross(a.axis, b.axis)) ?? a.axis;
    const apart = subtract(b.start, a.start);
    const sine = length(cross(a.axis, b.axis));
    const from = add(a.start, scale(a.axis, dot(cross(apart, b.axis), normal) / sine));
    const to = add(b.start, scale(b.axis, dot(cross(apart, a.axis), normal) / sine));
    return { ...straight("shortest distance between the two axes", from, to), angle };
  }
  const from = middleOf(a);
  const measured = straight("between the two axes", from, onAxis(from, b));
  const edges = (measured.distance ?? 0) - (a.diameter + b.diameter) / 2;
  return edges > 0 ? { ...measured, edgeToEdge: edges } : measured;
}

function fromRoundToFace(a: RoundFeature, b: FaceFeature): Measurement {
  const from = middleOf(a);
  const to = onPlane(from, b);
  const angle = 90 - angleBetween(a.axis, b.normal);
  if (angle > PARALLEL) {
    return {
      description:
        "no single distance, because the axis meets the face's plane; use the start or end point of the axis",
      distance: null,
      from,
      to,
      angle,
    };
  }
  const measured = straight("from the axis to the face's plane", from, to);
  const edge = (measured.distance ?? 0) - a.diameter / 2;
  return edge > 0 ? { ...measured, edgeToEdge: edge } : measured;
}

function betweenFaces(a: FaceFeature, b: FaceFeature): Measurement {
  const angle = angleBetween(a.normal, b.normal);
  const to = onPlane(a.centre, b);
  if (angle <= PARALLEL) return straight("between the two parallel faces", a.centre, to);
  return {
    description: "no single distance, because the faces are at an angle",
    distance: null,
    from: a.centre,
    to: b.centre,
    angle,
  };
}

/** Measures between two features or points. Faces and axes count as endless. */
export function measureBetween(a: Target, b: Target): Measurement {
  if (a.kind === "point") {
    if (b.kind === "point") return straight("between the two points", a.point, b.point);
    if (b.kind === "face")
      return straight("from the point to the face's plane", a.point, onPlane(a.point, b));
    return straight("from the point to the axis", a.point, onAxis(a.point, b));
  }
  if (b.kind === "point") return reversed(measureBetween(b, a));
  if (isRound(a)) return isRound(b) ? betweenRounds(a, b) : fromRoundToFace(a, b);
  return isRound(b) ? reversed(fromRoundToFace(b, a)) : betweenFaces(a, b);
}
