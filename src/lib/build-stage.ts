import {
  AmbientLight,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  EdgesGeometry,
  GridHelper,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  Sphere,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import type { PartState } from "./build-plan";
import type { ViewerPart } from "./viewer";

/** The same angle the 3D viewer opens at. */
const VIEW_DIRECTION = new Vector3(1, -1.4, 0.9).normalize();
const MOVE_MS = 900;
/** How far a part starts from its place, as a share of the design's radius. */
const START_DISTANCE = 0.9;
/** Outlining a more detailed part takes long enough to notice. */
const MAX_OUTLINED_TRIANGLES = 60_000;
/** Degrees between two faces that make the edge between them worth drawing. */
const EDGE_ANGLE = 30;

/** A colour from the design tokens in styles/tokens.css. */
const token = (element: Element, name: string) =>
  new Color(getComputedStyle(element).getPropertyValue(name).trim());

/**
 * Draws a design one build step at a time: new parts are highlighted and outlined, and move into
 * place. Draws only when something changes. Throws if the STL cannot be shown.
 */
export function createBuildStage(
  container: HTMLElement,
  stl: ArrayBuffer,
  parts: ReadonlyArray<ViewerPart>,
) {
  const whole = new STLLoader().parse(stl);
  const positions = Float32Array.from(whole.getAttribute("position").array);
  whole.dispose();
  const bounds = new Box3().setFromArray(positions);
  const { center, radius } = bounds.getBoundingSphere(new Sphere());
  if (!(radius > 0)) throw new Error("The STL has no geometry.");

  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  const canvas = renderer.domElement;
  canvas.className = "block h-full w-full";
  container.appendChild(canvas);

  const scene = new Scene();
  const camera = new PerspectiveCamera(45, 1, radius / 100, radius * 100);
  camera.up.set(0, 0, 1);
  const sun = new DirectionalLight(0xffffff, 2.5);
  sun.position.set(2, -3, 4);
  const fill = new DirectionalLight(0xffffff, 0.8);
  fill.position.set(-3, 2, 1);
  scene.add(new AmbientLight(0xffffff, 0.7), sun, fill);

  const highlight = new MeshStandardMaterial({ metalness: 0, roughness: 0.8 });
  const outline = new LineBasicMaterial();
  const pieces = parts.map(({ firstTriangle, triangleCount, color }) => {
    const geometry = new BufferGeometry();
    const own = positions.slice(firstTriangle * 9, (firstTriangle + triangleCount) * 9);
    geometry.setAttribute("position", new BufferAttribute(own, 3));
    geometry.computeVertexNormals();
    const material = new MeshStandardMaterial({ metalness: 0.1, roughness: 0.6 });
    const mesh = new Mesh(geometry, material);
    const group = new Group();
    group.add(mesh);
    scene.add(group);
    return { group, mesh, material, color, triangleCount, edges: null as LineSegments | null };
  });
  let grid: GridHelper | null = null;

  function placeGrid() {
    if (grid) {
      scene.remove(grid);
      grid.dispose();
    }
    const cell = 10 ** Math.round(Math.log10(radius / 5));
    const divisions = 2 * Math.ceil((3 * radius) / cell);
    const [axis, line] = [
      token(container, "--bp-ground-axis"),
      token(container, "--bp-ground-line"),
    ];
    grid = new GridHelper(cell * divisions, divisions, axis, line);
    grid.rotation.x = Math.PI / 2;
    // Slightly below the base, so the lines do not flicker against the bottom face.
    grid.position.z = Math.min(0, bounds.min.z) - radius * 0.002;
    scene.add(grid);
  }

  function applyColors() {
    highlight.color.copy(token(container, "--bp-accent"));
    outline.color.copy(token(container, "--bp-text"));
    const plain = token(container, "--bp-model");
    for (const { material, color } of pieces) material.color.set(color ?? plain);
    placeGrid();
  }
  applyColors();

  const controls = new OrbitControls(camera, canvas);
  controls.maxDistance = radius * 50;

  let frame = 0;
  /** The parts moving into place, and when they set off. */
  let move: { groups: Array<Group>; from: Vector3; start: number | null } | null = null;

  function draw(now: number) {
    frame = 0;
    if (move) {
      move.start ??= now;
      const progress = Math.min(1, (now - move.start) / MOVE_MS);
      // Slows down as it arrives.
      const left = (1 - progress) ** 3;
      for (const group of move.groups) group.position.copy(move.from).multiplyScalar(left);
      if (progress === 1) move = null;
    }
    renderer.render(scene, camera);
    if (move) requestDraw();
  }
  function requestDraw() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  controls.addEventListener("change", requestDraw);
  canvas.addEventListener("webglcontextrestored", requestDraw);

  let framed = false;
  const resizeObserver = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = container;
    if (width === 0 || height === 0) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (!framed) {
      framed = true;
      const halfFov = (camera.fov * Math.PI) / 360;
      const halfAcross = Math.atan(Math.tan(halfFov) * camera.aspect);
      const distance = (1.25 * radius) / Math.sin(Math.min(halfFov, halfAcross));
      controls.target.copy(center);
      camera.position.copy(center).addScaledVector(VIEW_DIRECTION, distance);
      controls.update();
    }
    // Resizing clears the canvas, so draw before the browser paints.
    renderer.render(scene, camera);
  });
  resizeObserver.observe(container);

  return {
    /** Shows each part in its state. New parts arrive along `direction` when it is given. */
    show(states: ReadonlyArray<PartState>, direction?: readonly [number, number, number]) {
      const arriving: Array<Group> = [];
      pieces.forEach((piece, index) => {
        const { group, mesh, material, triangleCount } = piece;
        const state = states[index] ?? "placed";
        const isNew = state === "new";
        group.visible = state !== "hidden";
        group.position.set(0, 0, 0);
        mesh.material = isNew ? highlight : material;
        if (isNew) arriving.push(group);
        if (isNew && !piece.edges && triangleCount <= MAX_OUTLINED_TRIANGLES) {
          piece.edges = new LineSegments(new EdgesGeometry(mesh.geometry, EDGE_ANGLE), outline);
          group.add(piece.edges);
        }
        if (piece.edges) piece.edges.visible = isNew;
      });
      move =
        direction && arriving.length > 0
          ? {
              groups: arriving,
              from: new Vector3(...direction).setLength(radius * START_DISTANCE).negate(),
              start: null,
            }
          : null;
      requestDraw();
    },
    /** Off, touches pass through to the page, so a phone can scroll past the view. */
    setTurning(enabled: boolean) {
      controls.enabled = enabled;
      canvas.style.touchAction = enabled ? "none" : "pan-y pinch-zoom";
    },
    /** Re-reads the colour tokens, after the theme changes. */
    refreshColors() {
      applyColors();
      requestDraw();
    },
    dispose() {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      controls.dispose();
      for (const { mesh, material, edges } of pieces) {
        mesh.geometry.dispose();
        material.dispose();
        edges?.geometry.dispose();
      }
      highlight.dispose();
      outline.dispose();
      grid?.dispose();
      sun.dispose();
      fill.dispose();
      renderer.dispose();
      // Browsers cap live WebGL contexts, so release this one now instead of waiting for GC.
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
