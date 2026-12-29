import {
  AmbientLight,
  Box3,
  Color,
  DirectionalLight,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  Scene,
  Sphere,
  Vector3,
  WebGLRenderer,
} from "three";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { describeView, roundVec3 } from "./selection";
import type { Vec3 } from "./selection";

/** Pictures of a compiled model for the visual check, taken without touching the Studio's view. */

const IMAGE_SIZE = 512;
/** Edges between faces that meet at more than this many degrees are drawn as lines. */
const EDGE_ANGLE = 25;

/** Each camera direction points from the model towards the camera. Z is up. */
const VIEWS: Array<{ label: string; direction: Vec3; up: Vec3 }> = [
  { label: "isometric", direction: [1, -1.4, 0.9], up: [0, 0, 1] },
  { label: "front", direction: [0, -1, 0], up: [0, 0, 1] },
  { label: "right side", direction: [1, 0, 0], up: [0, 0, 1] },
  { label: "top", direction: [0, 0, 1], up: [0, 1, 0] },
];

export interface ModelPictures {
  views: Array<{ name: string; image: string }>;
  /** The bounding box's size in millimetres. */
  size: Vec3;
}

/**
 * Renders an STL from four sides with orthographic cameras, on white with dark edge lines, so
 * proportions read true and features stand out. Returns null when the browser has no WebGL.
 */
export function renderModelViews(stlBuffer: ArrayBuffer): ModelPictures | null {
  const canvas = document.createElement("canvas");
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  } catch {
    return null;
  }
  const geometry = new STLLoader().parse(stlBuffer);
  const edges = new EdgesGeometry(geometry, EDGE_ANGLE);
  const material = new MeshStandardMaterial({
    color: 0xc8ccd2,
    metalness: 0,
    roughness: 0.75,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const lineMaterial = new LineBasicMaterial({ color: 0x1f2933 });

  try {
    renderer.setPixelRatio(1);
    renderer.setSize(IMAGE_SIZE, IMAGE_SIZE, false);

    const scene = new Scene();
    scene.background = new Color(0xffffff);
    scene.add(new Mesh(geometry, material), new LineSegments(edges, lineMaterial));
    scene.add(new AmbientLight(0xffffff, 1.1));
    // Follows the camera, so every side is lit from just above the viewer.
    const light = new DirectionalLight(0xffffff, 1.8);
    scene.add(light, light.target);

    geometry.computeBoundingBox();
    const box = geometry.boundingBox ?? new Box3();
    const { center, radius } = box.getBoundingSphere(new Sphere());
    const size = box.getSize(new Vector3());
    if (!(radius > 0)) return null;

    const extent = radius * 1.08;
    const camera = new OrthographicCamera(-extent, extent, extent, -extent, 0.01, radius * 8);
    const views = VIEWS.map(({ label, direction, up }) => {
      const offset = new Vector3(...direction).normalize().multiplyScalar(radius * 4);
      camera.position.copy(center).add(offset);
      camera.up.set(...up);
      camera.lookAt(center);
      camera.updateProjectionMatrix();
      light.position.copy(camera.position).add(new Vector3(...up).multiplyScalar(radius * 2));
      light.target.position.copy(center);
      renderer.render(scene, camera);
      const where = describeView(camera.position.toArray(), center.toArray());
      return { name: `${label}, ${where}`, image: canvas.toDataURL("image/jpeg", 0.85) };
    });
    return { views, size: roundVec3(size.toArray()) };
  } finally {
    geometry.dispose();
    edges.dispose();
    material.dispose();
    lineMaterial.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
