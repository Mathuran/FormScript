/** What the user has marked on the model. Shared with the server, so no Three.js here. */

export const MAX_SELECTIONS = 3;

export type Vec3 = [number, number, number];

export interface Bounds {
  min: Vec3;
  max: Vec3;
  centre: Vec3;
}

/** The faces that lie mostly inside the outline. */
export interface FaceSummary extends Bounds {
  /** Average direction the faces point in, weighted by area. Near zero if they cancel out. */
  normal: Vec3;
  areaMm2: number;
  triangleCount: number;
}

/** The patch of surface inside an outline. */
export interface MarkedPatch extends Bounds {
  /** Average direction it faces, weighted by how much of each face is seen. Near zero if mixed. */
  normal: Vec3;
}

/** One marked part, as sent to the AI. Lengths are in millimetres, in the code's own frame. */
export interface SelectionPayload {
  /** The number shown to the user, from 1 to `MAX_SELECTIONS`. */
  id: number;
  /** The named part it is on. Absent when the model is one part. */
  part?: string;
  /** The patch of surface inside the outline, which can be a small part of a large face. */
  marked: MarkedPatch;
  /** Null when the outline marks a spot on a larger face. */
  faces: FaceSummary | null;
  /** Where the camera was, in words. */
  view: string;
  /** JPEG data URLs: the whole view, and a close-up of the outline. */
  contextImage: string;
  cropImage: string;
}

export interface ModelSelection extends SelectionPayload {
  /** The triangles of `faces`, to highlight, as indexes into the STL. */
  triangleIds: Array<number>;
}

const round = (value: number) => Math.round(value * 100) / 100;
export const roundVec3 = ([x, y, z]: Vec3): Vec3 => [round(x), round(y), round(z)];

/** Measures triangles in non-indexed positions, where each one takes nine consecutive numbers. */
export function summarizeFaces(
  positions: ArrayLike<number>,
  triangleIds: ReadonlyArray<number>,
): FaceSummary {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const weightedCentre: Vec3 = [0, 0, 0];
  const weightedNormal: Vec3 = [0, 0, 0];
  let area = 0;

  for (const id of triangleIds) {
    const vertex = (corner: number): Vec3 => {
      const start = id * 9 + corner * 3;
      return [positions[start] ?? 0, positions[start + 1] ?? 0, positions[start + 2] ?? 0];
    };
    const [a, b, c] = [vertex(0), vertex(1), vertex(2)];
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    // The cross product points out of the face, and its length is twice the area.
    const cross: Vec3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const triangleArea = Math.hypot(...cross) / 2;
    area += triangleArea;

    for (const axis of [0, 1, 2] as const) {
      min[axis] = Math.min(min[axis], a[axis], b[axis], c[axis]);
      max[axis] = Math.max(max[axis], a[axis], b[axis], c[axis]);
      weightedCentre[axis] += ((a[axis] + b[axis] + c[axis]) / 3) * triangleArea;
      weightedNormal[axis] += cross[axis] / 2;
    }
  }

  const scale = area > 0 ? 1 / area : 0;
  const scaled = ([x, y, z]: Vec3): Vec3 => roundVec3([x * scale, y * scale, z * scale]);
  return {
    min: roundVec3(min),
    max: roundVec3(max),
    centre: scaled(weightedCentre),
    normal: scaled(weightedNormal),
    areaMm2: round(area),
    triangleCount: triangleIds.length,
  };
}

/** Names the axes a direction mostly follows, such as "+X -Y". */
function nameAxes(direction: Vec3) {
  const length = Math.hypot(...direction);
  return (["X", "Y", "Z"] as const)
    .flatMap((name, axis) => {
      const share = (direction[axis] ?? 0) / length;
      return Math.abs(share) > 0.35 ? [`${share > 0 ? "+" : "-"}${name}`] : [];
    })
    .join(" ");
}

export function describeFacing(normal: Vec3) {
  // Faces all around a hole or a boss cancel out, so an average direction would mislead.
  return Math.hypot(...normal) < 0.5 ? "various directions" : `mostly ${nameAxes(normal)}`;
}

const describeBounds = ({ min, max, centre }: Bounds) =>
  `from [${min.join(", ")}] to [${max.join(", ")}], centre [${centre.join(", ")}]`;

/** A marked part's measurements for an AI, one per line. */
export function describeSelection({ part, marked, faces, view }: SelectionPayload) {
  return [
    ...(part ? [`part: ${part}`] : []),
    `marked area: ${describeBounds(marked)}`,
    `marked area faces ${describeFacing(marked.normal)}`,
    ...(faces
      ? [
          `faces: ${describeBounds(faces)}`,
          `faces point in ${describeFacing(faces.normal)}; ${faces.areaMm2} mm2 in ${faces.triangleCount} triangles`,
        ]
      : ["faces: none, only a spot on a larger surface"]),
    `pictures: ${view}`,
  ];
}

/** Puts the point of view in words, so "left" and "the back" can be matched to the axes. */
export function describeView(camera: Vec3, target: Vec3) {
  const [x, y, z]: Vec3 = [camera[0] - target[0], camera[1] - target[1], camera[2] - target[2]];
  const from = `seen from ${nameAxes([x, y, z])}`;
  // Straight from above or below, there is no reliable sideways direction to report.
  if (Math.hypot(x, y) < 0.01 * Math.abs(z)) return from;
  return `${from}, with ${nameAxes([-y, x, 0])} to the right of the picture`;
}
