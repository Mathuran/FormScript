import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Raycaster,
  Scene,
  ShadowMaterial,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Object3D } from "three";
import type { PhysicsPart } from "./types";
import type { PhysicsWorld, Pose } from "./world";

/** The same angle the 3D viewer opens at. */
const VIEW_DIRECTION = new Vector3(1, -1.4, 0.9).normalize();
const GRID_HALF = 12;
const GRID_CELL = 0.5;

/** A colour from the design tokens in styles/tokens.css. */
const token = (element: Element, name: string) =>
  new Color(getComputedStyle(element).getPropertyValue(name).trim());

function place(object: Object3D, { position, rotation }: Pose) {
  object.position.set(...position);
  object.quaternion.set(...rotation);
}

/**
 * Lines on the table, just under its shadows. Each line is cut at every cell, unlike three's
 * GridHelper: the table runs on behind the camera, and lines that long can fail to draw at all.
 */
function groundGrid(axis: Color, line: Color) {
  const positions: Array<number> = [];
  const colors: Array<number> = [];
  const cells = GRID_HALF / GRID_CELL;
  for (let across = -cells; across <= cells; across++) {
    const color = across === 0 ? axis : line;
    for (let along = -cells; along < cells; along++) {
      const [at, from, to] = [across, along, along + 1].map((cell) => cell * GRID_CELL);
      if (at === undefined || from === undefined || to === undefined) continue;
      positions.push(at, from, 0, at, to, 0, from, at, 0, to, at, 0);
      for (let vertex = 0; vertex < 4; vertex++) colors.push(...color.toArray());
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
  const grid = new LineSegments(geometry, new LineBasicMaterial({ vertexColors: true }));
  grid.position.z = -0.004;
  return grid;
}

/**
 * Draws a simulation and lets people pull its parts. Dragging a part pulls it, and dragging
 * anywhere else turns the view. Draws only while something moves.
 */
export function createStage(
  container: HTMLElement,
  world: PhysicsWorld,
  parts: ReadonlyArray<PhysicsPart & { color?: string }>,
) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const canvas = renderer.domElement;
  canvas.className = "block h-full w-full cursor-grab active:cursor-grabbing";
  container.appendChild(canvas);

  const scene = new Scene();
  const camera = new PerspectiveCamera(45, 1, 0.01, 200);
  camera.up.set(0, 0, 1);

  const sun = new DirectionalLight(0xffffff, 2.5);
  sun.position.set(3, -4, 8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.normalBias = 0.02;
  Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 0.5, far: 24 });
  const fill = new DirectionalLight(0xffffff, 0.8);
  fill.position.set(-3, 2, 1);
  scene.add(new AmbientLight(0xffffff, 0.7), sun, sun.target, fill);

  const floor = new Mesh(
    new PlaneGeometry(GRID_HALF * 2, GRID_HALF * 2),
    // Leaves the depth buffer alone, so the grid just under it still shows.
    new ShadowMaterial({ opacity: 0.35, depthWrite: false }),
  );
  floor.receiveShadow = true;
  scene.add(floor);
  let grid: ReturnType<typeof groundGrid> | null = null;

  const plain = new MeshStandardMaterial({ metalness: 0.1, roughness: 0.6 });
  const ballMaterial = new MeshStandardMaterial({ metalness: 0, roughness: 0.4 });
  const ballGeometry = new SphereGeometry(world.ballRadius, 32, 16);
  const meshes = parts.map(({ positions, color }) => {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    const material = color ? plain.clone() : plain;
    if (color) material.color.set(color);
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.scale.setScalar(1 / world.unit);
    mesh.position.set(...world.origin).multiplyScalar(-1 / world.unit);
    const holder = new Group();
    holder.add(mesh);
    scene.add(holder);
    return { holder, mesh, material };
  });
  const balls: Array<Mesh> = [];

  function disposeGrid() {
    grid?.geometry.dispose();
    grid?.material.dispose();
  }

  function applyColors() {
    plain.color.copy(token(container, "--bp-model"));
    ballMaterial.color.copy(token(container, "--bp-accent"));
    if (grid) scene.remove(grid);
    disposeGrid();
    grid = groundGrid(token(container, "--bp-ground-axis"), token(container, "--bp-ground-line"));
    scene.add(grid);
  }
  applyColors();

  const controls = new OrbitControls(camera, canvas);
  controls.maxDistance = 30;
  controls.minDistance = 0.5;
  // Never from under the table.
  controls.maxPolarAngle = Math.PI / 2 - 0.02;

  function frameDesign() {
    const halfFov = (camera.fov * Math.PI) / 360;
    const halfFovAcross = Math.atan(Math.tan(halfFov) * camera.aspect);
    controls.target.set(0, 0, 0.5);
    camera.position
      .copy(controls.target)
      .addScaledVector(VIEW_DIRECTION, 1.6 / Math.sin(Math.min(halfFov, halfFovAcross)));
    controls.update();
  }

  let frame = 0;
  let last: number | null = null;
  let framed = false;

  function syncPoses() {
    world.partPoses().forEach((pose, index) => {
      const holder = meshes[index]?.holder;
      if (holder) place(holder, pose);
    });
    const poses = world.ballPoses();
    for (const extra of balls.splice(poses.length)) scene.remove(extra);
    poses.forEach((pose, index) => {
      let ball = balls[index];
      if (!ball) {
        ball = new Mesh(ballGeometry, ballMaterial);
        ball.castShadow = true;
        ball.receiveShadow = true;
        balls.push(ball);
        scene.add(ball);
      }
      place(ball, pose);
    });
  }

  function tick(now: number) {
    frame = 0;
    const moving = world.advance(last === null ? 0 : (now - last) / 1000);
    last = now;
    syncPoses();
    renderer.render(scene, camera);
    if (moving) frame = requestAnimationFrame(tick);
    else last = null;
  }
  /** Runs until everything is at rest. Call after anything that sets things moving. */
  function wake() {
    if (!frame) frame = requestAnimationFrame(tick);
  }
  controls.addEventListener("change", wake);
  canvas.addEventListener("webglcontextrestored", wake);

  const resizeObserver = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = container;
    if (width === 0 || height === 0) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (!framed) frameDesign();
    framed = true;
    // Resizing clears the canvas, so draw before the browser paints.
    renderer.render(scene, camera);
  });
  resizeObserver.observe(container);

  const raycaster = new Raycaster();
  const dragPlane = new Plane();
  let dragging: number | null = null;

  function aim(event: PointerEvent) {
    const { left, top, width, height } = canvas.getBoundingClientRect();
    raycaster.setFromCamera(
      new Vector2(
        ((event.clientX - left) / width) * 2 - 1,
        1 - ((event.clientY - top) / height) * 2,
      ),
      camera,
    );
  }

  function onDown(event: PointerEvent) {
    if (dragging !== null || event.button !== 0 || !event.isPrimary) return;
    aim(event);
    const [hit] = raycaster.intersectObjects(meshes.map(({ mesh }) => mesh));
    if (!hit) return;
    // The view stays still while a part is pulled.
    controls.enabled = false;
    dragging = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    dragPlane.setFromNormalAndCoplanarPoint(
      camera.getWorldDirection(new Vector3()).negate(),
      hit.point,
    );
    world.grab(
      meshes.findIndex(({ mesh }) => mesh === hit.object),
      hit.point.toArray(),
    );
    wake();
  }

  function onMove(event: PointerEvent) {
    if (event.pointerId !== dragging) return;
    aim(event);
    const point = raycaster.ray.intersectPlane(dragPlane, new Vector3());
    if (!point) return;
    // Hands do not go through the table.
    point.z = Math.max(0, point.z);
    point.clampLength(0, GRID_HALF);
    world.moveGrab(point.toArray());
    wake();
  }

  function onUp(event: PointerEvent) {
    if (event.pointerId !== dragging) return;
    dragging = null;
    world.release();
    controls.enabled = true;
    wake();
  }

  // On the container and capturing, so a grab is decided before OrbitControls sees the pointer.
  container.addEventListener("pointerdown", onDown, { capture: true });
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  canvas.addEventListener("lostpointercapture", onUp);

  wake();

  return {
    wake,
    /** The way the camera faces, along the table. */
    facing(): [number, number, number] {
      return camera.getWorldDirection(new Vector3()).toArray();
    },
    /** Re-reads the colour tokens, after the theme changes. */
    refreshColors() {
      applyColors();
      wake();
    },
    dispose() {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      container.removeEventListener("pointerdown", onDown, { capture: true });
      controls.dispose();
      for (const { mesh, material } of meshes) {
        mesh.geometry.dispose();
        material.dispose();
      }
      floor.geometry.dispose();
      floor.material.dispose();
      disposeGrid();
      plain.dispose();
      ballGeometry.dispose();
      ballMaterial.dispose();
      sun.dispose();
      fill.dispose();
      renderer.dispose();
      // Browsers cap live WebGL contexts, so release this one now instead of waiting for GC.
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
