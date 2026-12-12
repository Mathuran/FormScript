import { useEffect, useRef, useState } from "react";
import {
  AmbientLight,
  Color,
  DirectionalLight,
  GridHelper,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Quaternion,
  Scene,
  Sphere,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { useHighContrast } from "../lib/contrast-mode";
import { Tooltip } from "./Tooltip";
import type { BufferGeometry } from "three";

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

/** The axis indicator. Each axis has its own line pattern as well as its colour and letter. */
const AXES = [
  { name: "X", direction: new Vector3(1, 0, 0), dash: undefined },
  { name: "Y", direction: new Vector3(0, 1, 0), dash: "6 3" },
  { name: "Z", direction: new Vector3(0, 0, 1), dash: "2 3" },
] as const;

const AXIS_LENGTH = 26;

/** Turns the indicator's lines and letters to match the camera. */
function orientAxes(indicator: SVGSVGElement, camera: PerspectiveCamera) {
  const toView = new Quaternion().copy(camera.quaternion).invert();
  for (const { name, direction } of AXES) {
    const { x, y } = direction.clone().applyQuaternion(toView);
    const line = indicator.querySelector(`[data-axis="${name}"] line`);
    const label = indicator.querySelector(`[data-axis="${name}"] text`);
    line?.setAttribute("x2", String(x * AXIS_LENGTH));
    line?.setAttribute("y2", String(-y * AXIS_LENGTH));
    label?.setAttribute("x", String(x * (AXIS_LENGTH + 9)));
    label?.setAttribute("y", String(-y * (AXIS_LENGTH + 9)));
  }
}

/** A colour from the design tokens in styles/tokens.css. */
function token(element: Element, name: string) {
  return new Color(getComputedStyle(element).getPropertyValue(name).trim());
}

/**
 * Builds the Three.js scene inside `container`. Draws only when something changes. The canvas is
 * transparent, so the container's drafting grid shows behind the model.
 */
function createViewport(container: HTMLElement, axes: SVGSVGElement) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  const canvas = renderer.domElement;
  canvas.className = "block h-full w-full";
  container.appendChild(canvas);

  const scene = new Scene();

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
    color: token(container, "--bp-model"),
    metalness: 0.1,
    roughness: 0.6,
  });
  let mesh: Mesh | null = null;
  let grid: GridHelper | null = null;
  let gridSize: { radius: number; baseZ: number } | null = null;
  let gridVisible = true;
  let framed = false;
  let frame = 0;

  function draw() {
    renderer.render(scene, camera);
    orientAxes(axes, camera);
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
    gridSize = { radius, baseZ };
    const cell = 10 ** Math.round(Math.log10(radius / 5));
    const divisions = 2 * Math.ceil((3 * radius) / cell);
    grid = new GridHelper(
      cell * divisions,
      divisions,
      token(container, "--bp-ground-axis"),
      token(container, "--bp-ground-line"),
    );
    grid.visible = gridVisible;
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
    gridSize = null;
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
    setGridVisible(visible: boolean) {
      gridVisible = visible;
      if (grid) grid.visible = visible;
      requestDraw();
    },
    /** Re-reads the colour tokens, after the contrast mode changes. */
    refreshColors() {
      material.color.copy(token(container, "--bp-model"));
      if (gridSize) placeGrid(gridSize.radius, gridSize.baseZ);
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
  const axesRef = useRef<SVGSVGElement>(null);
  const viewportRef = useRef<ReturnType<typeof createViewport> | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const { enabled: highContrast } = useHighContrast();
  const [triangles, setTriangles] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // The effects below run in order, so the viewport exists before the model and mode are applied.
  useEffect(() => {
    if (!containerRef.current || !axesRef.current) return;
    try {
      viewportRef.current = createViewport(containerRef.current, axesRef.current);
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

  useEffect(() => {
    viewportRef.current?.setGridVisible(showGrid);
  }, [showGrid]);

  useEffect(() => {
    viewportRef.current?.refreshColors();
  }, [highContrast]);

  return (
    <div className="flex h-full w-full flex-col">
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={containerRef}
          role="img"
          aria-label="3D model preview. Z is up."
          className={`absolute inset-0 ${showGrid ? "drafting-grid" : "bg-canvas"}`}
        />
        <svg
          ref={axesRef}
          viewBox="-44 -44 88 88"
          aria-hidden="true"
          className="pointer-events-none absolute bottom-1 left-1 size-20 font-mono text-xs font-medium"
        >
          {AXES.map(({ name, dash }) => (
            <g
              key={name}
              data-axis={name}
              style={{ color: `var(--bp-axis-${name.toLowerCase()})` }}
            >
              <line x1="0" y1="0" stroke="currentColor" strokeWidth="2.5" strokeDasharray={dash} />
              <text fill="currentColor" textAnchor="middle" dominantBaseline="central">
                {name}
              </text>
            </g>
          ))}
        </svg>
        {problem && (
          <p role="alert" className="alert absolute inset-0 flex items-center justify-center p-8">
            {problem}
          </p>
        )}
      </div>
      <div className="statusbar">
        <dl className="flex gap-6 font-mono">
          <div className="flex items-baseline gap-2">
            <dt className="label">Compile</dt>
            <dd className={`min-w-[10ch] ${isCompiling ? "text-accent animate-pulse" : ""}`}>
              {compileLabel(compileMs, isCompiling)}
            </dd>
          </div>
          <div className="flex items-baseline gap-2">
            <dt className="label">Triangles</dt>
            <dd className="min-w-[6ch]">{triangles?.toLocaleString("en-US") ?? "–"}</dd>
          </div>
        </dl>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Tooltip label="Show or hide the drafting grid">
            {(describedBy) => (
              <button
                type="button"
                aria-pressed={showGrid}
                aria-describedby={describedBy}
                onClick={() => setShowGrid((current) => !current)}
                className="btn btn-tool"
              >
                Grid
              </button>
            )}
          </Tooltip>
          <Tooltip label="Show the triangle edges">
            {(describedBy) => (
              <button
                type="button"
                aria-pressed={wireframe}
                aria-describedby={describedBy}
                onClick={() => setWireframe((current) => !current)}
                className="btn btn-tool"
              >
                Wireframe
              </button>
            )}
          </Tooltip>
          <Tooltip label="Save the model for 3D printing" align="end">
            {(describedBy) => (
              <button
                type="button"
                disabled={!stlBuffer}
                aria-describedby={describedBy}
                onClick={() => stlBuffer && downloadStl(stlBuffer)}
                className="btn"
              >
                Download .STL
              </button>
            )}
          </Tooltip>
        </div>
      </div>
    </div>
  );
}
