import { Raycaster, Vector2, Vector3 } from "three";
import { allFeatures, readFeatures } from "./measure";
import { dot } from "./measure/vec";
import { meshFromPositions } from "./mesh";
import type { Feature, ModelFeatures, Target } from "./measure";
import type { Vec3 } from "./selection";
import type { Mesh, PerspectiveCamera } from "three";

/** Finding features in a denser mesh than this would freeze the page. */
const MAX_TRIANGLES = 250_000;
/** A click this close to a corner, in CSS pixels, means the corner. */
const SNAP_DISTANCE = 10;

/** Faces that turn by less than this, such as a cone's flat sides, count as one surface. */
const SMOOTH = Math.cos((25 * Math.PI) / 180);

/** Whether three or more separate surfaces meet, as at the corner of a box but not on a rim. */
function isCorner(meeting: Iterable<Feature>) {
  let surfaces = 0;
  const normals: Array<Vec3> = [];
  for (const feature of meeting) {
    if (feature.kind === "face") {
      if (normals.some((normal) => dot(normal, feature.normal) > SMOOTH)) continue;
      normals.push(feature.normal);
    }
    surfaces++;
  }
  return surfaces >= 3;
}

/** What a click landed on, and where. */
export interface Picked {
  target: Target;
  point: Vec3;
}

export interface Measurer {
  features: ModelFeatures;
  /** Null when nothing is under the pointer. `x` and `y` are CSS pixels from the top left. */
  pick: (
    camera: PerspectiveCamera,
    pointer: { x: number; y: number; width: number; height: number },
  ) => Picked | null;
}

/** Reads what can be measured on a model shown in the viewport. Null if it is too detailed. */
export function createMeasurer(model: Mesh): Measurer | null {
  const mesh = meshFromPositions(model.geometry.getAttribute("position").array);
  if (mesh.triangles.length / 3 > MAX_TRIANGLES) return null;
  const features = readFeatures(mesh);

  const featureOf = new Map<number, Feature>();
  /** The features that meet at each vertex. */
  const meeting = new Map<number, Set<Feature>>();
  for (const feature of allFeatures(features)) {
    for (const triangle of feature.triangleIds) {
      featureOf.set(triangle, feature);
      for (const vertex of mesh.triangles.subarray(triangle * 3, triangle * 3 + 3)) {
        const known = meeting.get(vertex);
        if (known) known.add(feature);
        else meeting.set(vertex, new Set([feature]));
      }
    }
  }

  const raycaster = new Raycaster();
  return {
    features,
    pick(camera, { x, y, width, height }) {
      raycaster.setFromCamera(new Vector2((x / width) * 2 - 1, 1 - (y / height) * 2), camera);
      const [hit] = raycaster.intersectObject(model, false);
      const feature = featureOf.get(hit?.faceIndex ?? -1);
      if (!hit || !feature) return null;

      let nearest = SNAP_DISTANCE;
      let corner: Vec3 | null = null;
      const projected = new Vector3();
      for (const triangle of feature.triangleIds) {
        for (const vertex of mesh.triangles.subarray(triangle * 3, triangle * 3 + 3)) {
          if (!isCorner(meeting.get(vertex) ?? [])) continue;
          projected.fromArray(mesh.vertices, vertex * 3);
          const position = projected.toArray();
          projected.project(camera);
          const away = Math.hypot(
            ((projected.x + 1) / 2) * width - x,
            ((1 - projected.y) / 2) * height - y,
          );
          if (away < nearest) [nearest, corner] = [away, position];
        }
      }
      if (corner) return { target: { kind: "point", point: corner }, point: corner };
      return { target: feature, point: hit.point.toArray() };
    },
  };
}
