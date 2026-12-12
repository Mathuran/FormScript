import { useEffect, useRef, useState } from "react";
import {
  AmbientLight,
  Color,
  DirectionalLight,
  GridHelper,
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
import type { BufferGeometry } from "three";

const BACKGROUND = 0x0f172a;
const MODEL_COLOR = 0x38bdf8;
const GRID_AXIS_COLOR = 0x475569;
const GRID_COLOR = 0x1e293b;

/** Where the camera sits relative to the model: in front, to the right and above. Z is up. */
const VIEW_DIRECTION = new Vector3(1, -1.4, 0.9).normalize();

function parseStl(stlBuffer: ArrayBuffer): { geometry: BufferGeometry; bounds: Sphere } {
  const geometry = new STLLoader().parse(stlBuffer);
  geometry.computeBoundingBox();
  const bounds = geometry.boundingBox?.getBoundingSphere(new Sphere());
  if (!bounds || !(bounds.radius > 0)) {
    geometry.dispose();
    throw new Error("The STL has no geometry.");
  }
  return { geometry, bounds };
}

/** Builds the Three.js scene inside `container`. Draws only when something changes. */
function createViewport(container: HTMLElement) {
  const renderer = new WebGLRenderer({ antialias: true });
  const canvas = renderer.domElement;
  canvas.className = "block h-full w-full";
  container.appendChild(canvas);

  const scene = new Scene();
  scene.background = new Color(BACKGROUND);

  // OpenSCAD models are Z-up. OrbitControls reads this once, so set it first.
  const camera = new PerspectiveCamera(45, 1, 0.1, 1000);
  camera.up.set(0, 0, 1);
  camera.position.copy(VIEW_DIRECTION).multiplyScalar(100);

  const keyLight = new DirectionalLight(0xffffff, 2.5);
  keyLight.position.set(2, -3, 4);
  const fillLight = new DirectionalLight(0xffffff, 0.8);
  fillLight.position.set(-3, 2, 1);
  scene.add(new AmbientLight(0xffffff, 0.7), keyLight, fillLight);

  const material = new MeshStandardMaterial({
    color: MODEL_COLOR,
    metalness: 0.1,
    roughness: 0.6,
  });
  let mesh: Mesh | null = null;
  let grid: GridHelper | null = null;
  let framed = false;
  let frame = 0;

  function draw() {
    renderer.render(scene, camera);
  }

  function requestDraw() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  }

  const controls = new OrbitControls(camera, canvas);
  controls.addEventListener("change", requestDraw);
  canvas.addEventListener("webglcontextrestored", requestDraw);

  const resizeObserver = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = container;
    if (width === 0 || height === 0) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    // Resizing clears the canvas, so draw before the browser paints.
    draw();
  });
  resizeObserver.observe(container);

  function removeGrid() {
    if (!grid) return;
    scene.remove(grid);
    grid.dispose();
    grid = null;
  }

  /** A ground grid with power-of-ten cells, at Z=0 or at the model's base if that is lower. */
  function placeGrid(radius: number, baseZ: number) {
    removeGrid();
    const cell = 10 ** Math.round(Math.log10(radius / 5));
    const divisions = 2 * Math.ceil((3 * radius) / cell);
    grid = new GridHelper(cell * divisions, divisions, GRID_AXIS_COLOR, GRID_COLOR);
    grid.rotation.x = Math.PI / 2;
    // Slightly below the base, so the lines do not flicker against the model's bottom face.
    grid.position.z = Math.min(0, baseZ) - radius * 0.002;
    scene.add(grid);
  }

  function frameCamera({ center, radius }: Sphere) {
    const halfFov = (camera.fov * Math.PI) / 360;
    const halfFovAcross = Math.atan(Math.tan(halfFov) * camera.aspect);
    const distance = (1.15 * radius) / Math.sin(Math.min(halfFov, halfFovAcross));
    controls.target.copy(center);
    camera.position.copy(center).addScaledVector(VIEW_DIRECTION, distance);
  }

  function clearModel() {
    if (mesh) {
      scene.remove(mesh);
      mesh.geometry.dispose();
      mesh = null;
    }
    removeGrid();
    requestDraw();
  }

  return {
    /**
     * Replaces the model and returns its triangle count. Throws if the STL cannot be parsed,
     * leaving the viewport empty.
     */
    setModel(stlBuffer: ArrayBuffer | null): number | null {
      clearModel();
      if (!stlBuffer) {
        framed = false;
        return null;
      }
      const { geometry, bounds } = parseStl(stlBuffer);
      mesh = new Mesh(geometry, material);
      scene.add(mesh);
      placeGrid(bounds.radius, geometry.boundingBox?.min.z ?? 0);

      // Frame only the first model, so recompiling keeps the user's point of view.
      if (!framed) {
        frameCamera(bounds);
        framed = true;
      }
      camera.near = bounds.radius / 100;
      camera.far = bounds.radius * 100;
      camera.updateProjectionMatrix();
      controls.maxDistance = bounds.radius * 50;
      controls.update();
      // STLLoader geometry is not indexed: every three vertices make one triangle.
      return geometry.getAttribute("position").count / 3;
    },
    setWireframe(wireframe: boolean) {
      material.wireframe = wireframe;
      requestDraw();
    },
    dispose() {
      resizeObserver.disconnect();
      controls.dispose();
      canvas.removeEventListener("webglcontextrestored", requestDraw);
      clearModel();
      cancelAnimationFrame(frame);
      material.dispose();
      keyLight.dispose();
      fillLight.dispose();
      renderer.dispose();
      // Browsers cap live WebGL contexts, so release this one now instead of waiting for GC.
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}

function downloadStl(stlBuffer: ArrayBuffer) {
  const url = URL.createObjectURL(new Blob([stlBuffer], { type: "model/stl" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "model.stl";
  link.click();
  // Some browsers read the blob after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const buttonClass =
  "rounded-md border border-slate-700 px-3 py-1.5 hover:bg-slate-800 disabled:opacity-50 disabled:hover:bg-transparent";

function compileLabel(compileMs: number | null, isCompiling: boolean) {
  if (compileMs !== null) return `${Math.max(1, Math.round(compileMs))} ms`;
  return isCompiling ? "Compiling…" : "–";
}

interface Viewport3DProps {
  stlBuffer: ArrayBuffer | null;
  compileMs: number | null;
  isCompiling: boolean;
}

/** Fills its parent, which must have a height. */
export function Viewport3D({ stlBuffer, compileMs, isCompiling }: Viewport3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<ReturnType<typeof createViewport> | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [triangles, setTriangles] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // The effects below run in order, so the viewport exists before the model and mode are applied.
  useEffect(() => {
    if (!containerRef.current) return;
    try {
      viewportRef.current = createViewport(containerRef.current);
    } catch {
      setProblem("The 3D view needs WebGL, which is not available in this browser.");
    }
    return () => {
      viewportRef.current?.dispose();
      viewportRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!viewportRef.current) return;
    try {
      setTriangles(viewportRef.current.setModel(stlBuffer));
      setProblem(null);
    } catch {
      setTriangles(null);
      setProblem("This model could not be displayed.");
    }
  }, [stlBuffer]);

  useEffect(() => {
    viewportRef.current?.setWireframe(wireframe);
  }, [wireframe]);

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div
        ref={containerRef}
        role="img"
        aria-label="3D model preview"
        className="absolute inset-0"
      />
      {problem && (
        <p
          role="alert"
          className="absolute inset-0 flex items-center justify-center p-8 text-center text-slate-300"
        >
          {problem}
        </p>
      )}
      <div className="absolute inset-x-3 bottom-3 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-slate-800 bg-slate-950/80 px-4 py-2 text-sm">
        <dl className="flex gap-6">
          <div className="flex gap-2">
            <dt className="text-slate-400">Compile</dt>
            <dd className={`tabular-nums ${isCompiling ? "animate-pulse text-sky-400" : ""}`}>
              {compileLabel(compileMs, isCompiling)}
            </dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-slate-400">Triangles</dt>
            <dd className="tabular-nums">{triangles?.toLocaleString("en-US") ?? "–"}</dd>
          </div>
        </dl>
        <div className="flex gap-2 sm:ml-auto">
          <button
            type="button"
            aria-pressed={wireframe}
            onClick={() => setWireframe((current) => !current)}
            className={`${buttonClass} aria-pressed:border-sky-500 aria-pressed:text-sky-400`}
          >
            Wireframe
          </button>
          <button
            type="button"
            disabled={!stlBuffer}
            onClick={() => stlBuffer && downloadStl(stlBuffer)}
            className={buttonClass}
          >
            Download .STL
          </button>
        </div>
      </div>
    </div>
  );
}
