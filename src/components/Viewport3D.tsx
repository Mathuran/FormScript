import { useEffect, useRef, useState } from "react";
import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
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
import { formatLength, useMeasure } from "../hooks/useMeasure";
import { useHighContrast } from "../lib/contrast-mode";
import { meshFile } from "../lib/mesh-file";
import { describeView, summarizeFaces } from "../lib/selection";
import { createMeasurer } from "../lib/viewport-measure";
import { captureSelection, createPicker } from "../lib/viewport-pick";
import { LassoLayer } from "./LassoLayer";
import { MeasurePanel } from "./MeasurePanel";
import { Tooltip } from "./Tooltip";
import type { MeasureOverlay } from "../hooks/useMeasure";
import type { MeshFile, MeshFormat } from "../lib/mesh-file";
import type { ModelSelection } from "../lib/selection";
import type { Measurer, Picked } from "../lib/viewport-measure";
import type { Lasso } from "../lib/viewport-pick";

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

/** A press that moves less than this, in CSS pixels, is a click and not a turn of the model. */
const CLICK_SLIP = 5;

const NO_MEASUREMENT: MeasureOverlay = { triangleIds: [], points: [], isLine: false };

/** A selection that has not been given its number yet. */
export type NewSelection = Omit<ModelSelection, "id">;

/**
 * Builds the Three.js scene inside `container`. Draws only when something changes. The canvas is
 * transparent, so the container's drafting grid shows behind the model.
 */
function createViewport(container: HTMLElement, axes: SVGSVGElement, markers: SVGSVGElement) {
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
  // Drawn over the model's own faces, so it has to win where the two are at the same depth.
  const highlightMaterial = new MeshStandardMaterial({
    color: token(container, "--bp-accent"),
    metalness: 0,
    roughness: 0.8,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const picker = createPicker(renderer);
  let selections: ReadonlyArray<ModelSelection> = [];
  let measured = NO_MEASUREMENT;
  /** Made when the Measure tool first needs it, because most models are never measured. */
  let measurer: Measurer | null | undefined;
  let onMeasure: ((picked: Picked | null) => void) | null = null;
  let press: { x: number; y: number } | null = null;
  /** Triangles pointed out by something other than a selection, such as a print check. */
  let pointedOut: ReadonlyArray<number> = [];
  let highlight: Mesh | null = null;
  let mesh: Mesh | null = null;
  let grid: GridHelper | null = null;
  let gridSize: { radius: number; baseZ: number } | null = null;
  let gridVisible = true;
  let framed = false;
  let frame = 0;

  function draw() {
    renderer.render(scene, camera);
    orientAxes(axes, camera);
    placeMarkers();
  }

  /** Keeps each selection's number on the part it belongs to. */
  function placeMarkers() {
    for (const { id, marked } of selections) {
      const marker = markers.querySelector(`[data-marker="${id}"]`);
      const { x, y, z } = new Vector3(...marked.centre).project(camera);
      const left = ((x + 1) / 2) * container.clientWidth;
      const top = ((1 - y) / 2) * container.clientHeight;
      marker?.setAttribute("transform", `translate(${left} ${top})`);
      // Beyond 1 is behind the camera.
      marker?.setAttribute("visibility", z < 1 ? "visible" : "hidden");
    }
    placeMeasurement();
  }

  /** Keeps the measured line, its ends and its label on the model. */
  function placeMeasurement() {
    const ends = measured.points.map((point) => {
      const { x, y, z } = new Vector3(...point).project(camera);
      return {
        x: ((x + 1) / 2) * container.clientWidth,
        y: ((1 - y) / 2) * container.clientHeight,
        isVisible: z < 1,
      };
    });
    markers.querySelectorAll("[data-measure-end]").forEach((dot, index) => {
      const end = ends[index];
      dot.setAttribute("visibility", end?.isVisible ? "visible" : "hidden");
      if (end) dot.setAttribute("transform", `translate(${end.x} ${end.y})`);
    });
    const line = markers.querySelector("[data-measure-line]");
    const label = markers.querySelector("[data-measure-label]");
    const [from, to] = ends;
    const isLine = measured.isLine && from?.isVisible && to?.isVisible;
    for (const part of [line, label]) {
      part?.setAttribute("visibility", isLine ? "visible" : "hidden");
    }
    if (!from || !to) return;
    line?.setAttribute("x1", String(from.x));
    line?.setAttribute("y1", String(from.y));
    line?.setAttribute("x2", String(to.x));
    line?.setAttribute("y2", String(to.y));
    label?.setAttribute("transform", `translate(${(from.x + to.x) / 2} ${(from.y + to.y) / 2})`);
  }

  function startPress(event: PointerEvent) {
    press = event.isPrimary && event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
  }

  function endPress(event: PointerEvent) {
    const from = press;
    press = null;
    if (!from || !onMeasure || !event.isPrimary) return;
    if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > CLICK_SLIP) return;
    const { left, top, width, height } = canvas.getBoundingClientRect();
    const pointer = { x: event.clientX - left, y: event.clientY - top, width, height };
    onMeasure(getMeasurer()?.pick(camera, pointer) ?? null);
  }

  function getMeasurer() {
    if (measurer === undefined) measurer = mesh ? createMeasurer(mesh) : null;
    return measurer;
  }

  function showHighlight(triangleIds: ReadonlyArray<number>) {
    if (highlight) {
      scene.remove(highlight);
      highlight.geometry.dispose();
      highlight = null;
    }
    if (!mesh || triangleIds.length === 0) return;
    const geometry = new BufferGeometry();
    for (const name of ["position", "normal"]) {
      const source = mesh.geometry.getAttribute(name).array;
      const copy = new Float32Array(triangleIds.length * 9);
      triangleIds.forEach((id, index) => copy.set(source.slice(id * 9, id * 9 + 9), index * 9));
      geometry.setAttribute(name, new BufferAttribute(copy, 3));
    }
    highlight = new Mesh(geometry, highlightMaterial);
    scene.add(highlight);
  }

  function showSelections() {
    showHighlight([
      ...selections.flatMap(({ triangleIds }) => triangleIds),
      ...pointedOut,
      ...measured.triangleIds,
    ]);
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
  canvas.addEventListener("pointerdown", startPress);
  canvas.addEventListener("pointerup", endPress);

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
    showHighlight([]);
    picker.setGeometry(null);
    measured = NO_MEASUREMENT;
    measurer = undefined;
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
     * Turning on or off. Off, touches pass through to the page, so a phone can scroll past the
     * view, as in a chat.
     */
    setTurning(enabled: boolean) {
      controls.enabled = enabled;
      canvas.style.touchAction = enabled ? "none" : "pan-y pinch-zoom";
    },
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
      picker.setGeometry(geometry);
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
    setSelections(next: ReadonlyArray<ModelSelection>) {
      selections = next;
      showSelections();
      requestDraw();
    },
    /** Reports what each click lands on, or null for a click beside the model. */
    setMeasuring(onPick: ((picked: Picked | null) => void) | null) {
      onMeasure = onPick;
      canvas.style.cursor = onPick ? "crosshair" : "";
    },
    /** What can be measured on the model, or null if it is too detailed. */
    readFeatures: () => getMeasurer()?.features ?? null,
    showMeasurement(next: MeasureOverlay) {
      measured = next;
      showSelections();
      requestDraw();
    },
    pointOut(triangleIds: ReadonlyArray<number>) {
      pointedOut = triangleIds;
      showSelections();
      requestDraw();
    },
    /** Measures and photographs what is inside the outline, or returns null if nothing is. */
    select(lasso: Lasso): NewSelection | null {
      if (!mesh) return null;
      const pick = picker.pick(camera, lasso);
      if (!pick) return null;
      const { triangleIds, marked } = pick;
      const positions = mesh.geometry.getAttribute("position").array;
      try {
        showHighlight(triangleIds);
        draw();
        const images = captureSelection({
          canvas,
          lasso,
          pixelRatio: renderer.getPixelRatio(),
          background: token(container, "--bp-canvas").getStyle(),
          outline: token(container, "--bp-accent").getStyle(),
        });
        return {
          marked,
          faces: triangleIds.length > 0 ? summarizeFaces(positions, triangleIds) : null,
          view: describeView(camera.position.toArray(), controls.target.toArray()),
          triangleIds,
          ...images,
        };
      } finally {
        showSelections();
        requestDraw();
      }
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
      highlightMaterial.color.copy(token(container, "--bp-accent"));
      if (gridSize) placeGrid(gridSize.radius, gridSize.baseZ);
      requestDraw();
    },
    dispose() {
      resizeObserver.disconnect();
      controls.dispose();
      canvas.removeEventListener("webglcontextrestored", requestDraw);
      canvas.removeEventListener("pointerdown", startPress);
      canvas.removeEventListener("pointerup", endPress);
      clearModel();
      cancelAnimationFrame(frame);
      picker.dispose();
      material.dispose();
      highlightMaterial.dispose();
      keyLight.dispose();
      fillLight.dispose();
      renderer.dispose();
      // Browsers cap live WebGL contexts, so release this one now instead of waiting for GC.
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}

function downloadFile({ name, mimeType, bytes }: MeshFile) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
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
  /** Lets the user mark parts of the model. Leave out for a view-only viewport. */
  selecting?: {
    selections: ReadonlyArray<ModelSelection>;
    onSelect: (selection: NewSelection) => void;
    /** Why nothing can be selected right now, or null if it can. */
    blockedReason: string | null;
  };
  /**
   * On touch screens, ignore touches until the user taps the view, so the page around it still
   * scrolls. For views inside a scrolling page, such as a chat.
   */
  tapToTurn?: boolean;
  /** Leaves out the status bar and its tools, for a small card. */
  compact?: boolean;
  /** Change it when the colour tokens change, such as a host's light or dark theme. */
  colorScheme?: string;
  /** Names the downloaded files. */
  title?: string;
  /** Saves a file another way, where a download link cannot, such as inside a chat app. */
  onDownload?: (file: MeshFile) => void;
  /** Triangles of `stlBuffer` to highlight. */
  highlight?: ReadonlyArray<number>;
}

const NO_SELECTIONS: ReadonlyArray<ModelSelection> = [];
const NO_TRIANGLES: ReadonlyArray<number> = [];
const LASSO_HINT = "Draw around the part you mean";

const DOWNLOADS: ReadonlyArray<{ format: MeshFormat; label: string }> = [
  { format: "3mf", label: "For 3D printing: opens in your slicer at the right size" },
  { format: "stl", label: "The mesh, for any 3D program" },
];

/** Fills its parent, which must have a height. */
export function Viewport3D({
  stlBuffer,
  compileMs,
  isCompiling,
  selecting,
  tapToTurn = false,
  compact = false,
  colorScheme,
  title = "model",
  onDownload = downloadFile,
  highlight = NO_TRIANGLES,
}: Viewport3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const axesRef = useRef<SVGSVGElement>(null);
  const markersRef = useRef<SVGSVGElement>(null);
  const viewportRef = useRef<ReturnType<typeof createViewport> | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const { enabled: highContrast } = useHighContrast();
  const [triangles, setTriangles] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const selections = selecting?.selections ?? NO_SELECTIONS;
  /** What to tell the user while they draw an outline, or null when they are not drawing one. */
  const [lassoHint, setLassoHint] = useState<string | null>(null);
  const isDrawing = lassoHint !== null && selecting?.blockedReason === null;
  /** Locked while a touch-screen user scrolls past a `tapToTurn` view. */
  const [locked, setLocked] = useState(false);

  // The effects below run in order, so the viewport exists before the model and mode are applied.
  useEffect(() => {
    if (!containerRef.current || !axesRef.current || !markersRef.current) return;
    try {
      viewportRef.current = createViewport(
        containerRef.current,
        axesRef.current,
        markersRef.current,
      );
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
    viewportRef.current?.setSelections(selections);
  }, [selections]);

  // After the model above, since these are its triangles.
  useEffect(() => {
    viewportRef.current?.pointOut(highlight);
  }, [highlight, stlBuffer]);

  // Touch screens only: a mouse or trackpad never scrolls the page by dragging.
  useEffect(() => {
    if (!tapToTurn) return;
    const coarse = window.matchMedia("(pointer: coarse)");
    const update = () => setLocked(coarse.matches);
    update();
    coarse.addEventListener("change", update);
    return () => coarse.removeEventListener("change", update);
  }, [tapToTurn]);

  useEffect(() => {
    viewportRef.current?.setTurning(!locked);
  }, [locked]);

  // Outlines select solid faces, so show them solid while one is being drawn.
  useEffect(() => {
    viewportRef.current?.setWireframe(wireframe && !isDrawing);
  }, [wireframe, isDrawing]);

  useEffect(() => {
    if (!isDrawing) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setLassoHint(null);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isDrawing]);

  useEffect(() => {
    viewportRef.current?.setGridVisible(showGrid);
  }, [showGrid]);

  useEffect(() => {
    viewportRef.current?.refreshColors();
  }, [highContrast, colorScheme]);

  const measure = useMeasure(viewportRef, stlBuffer);

  async function download(format: MeshFormat) {
    if (!stlBuffer) return;
    try {
      onDownload(await meshFile(stlBuffer, format, title));
    } catch {
      setProblem(`The .${format.toUpperCase()} file could not be made.`);
    }
  }

  function finishLasso(lasso: Lasso) {
    try {
      const selection = viewportRef.current?.select(lasso);
      if (!selection) {
        setLassoHint("Nothing was inside that shape. Try again.");
        return;
      }
      setLassoHint(null);
      selecting?.onSelect(selection);
    } catch {
      setLassoHint("That part could not be selected. Try again.");
    }
  }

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
        <svg ref={markersRef} className="pointer-events-none absolute inset-0 h-full w-full">
          {selections.map(({ id }) => (
            <g key={id} data-marker={id} visibility="hidden" className="marker">
              <circle r="11" />
              <text textAnchor="middle" dominantBaseline="central">
                {id}
              </text>
            </g>
          ))}
          {measure.active && (
            <g className="measure-line">
              <line data-measure-line visibility="hidden" />
              <circle data-measure-end r="4" visibility="hidden" />
              <circle data-measure-end r="4" visibility="hidden" />
              <text
                data-measure-label
                dy="-8"
                textAnchor="middle"
                className="font-mono"
                visibility="hidden"
              >
                {typeof measure.between?.distance === "number" &&
                  `${formatLength(measure.between.distance)} mm`}
              </text>
            </g>
          )}
        </svg>
        {isDrawing && <LassoLayer onComplete={finishLasso} />}
        {locked && stlBuffer && (
          <button
            type="button"
            className="viewport-unlock"
            onClick={() => setLocked(false)}
            aria-label="Turn the model: tap, then drag to turn and pinch to zoom"
          >
            <span>Tap to turn</span>
          </button>
        )}
        {(selecting !== undefined || !compact) && (
          <div className="viewport-tools">
            {selecting && (
              <Tooltip
                label={
                  isDrawing
                    ? "Go back to turning the model"
                    : (selecting.blockedReason ?? "Show the AI which part you mean")
                }
                {...(isDrawing && { shortcut: "Esc" })}
                align="start"
                side="bottom"
              >
                {(describedBy) => (
                  <button
                    type="button"
                    disabled={selecting.blockedReason !== null}
                    aria-describedby={describedBy}
                    onClick={() => {
                      measure.setActive(false);
                      setLassoHint(isDrawing ? null : LASSO_HINT);
                    }}
                    className="btn bg-surface"
                  >
                    {isDrawing ? "Cancel" : "Select part"}
                  </button>
                )}
              </Tooltip>
            )}
            {!compact && (
              <Tooltip
                label="Click the model for sizes and distances"
                {...(measure.active && { shortcut: "Esc" })}
                align="start"
                side="bottom"
              >
                {(describedBy) => (
                  <button
                    type="button"
                    disabled={!stlBuffer}
                    aria-pressed={measure.active}
                    aria-describedby={describedBy}
                    onClick={() => {
                      setLassoHint(null);
                      measure.setActive(!measure.active);
                    }}
                    className={`btn ${measure.active ? "btn-tool" : ""} bg-surface`}
                  >
                    Measure
                  </button>
                )}
              </Tooltip>
            )}
            <p role="status" className="viewport-hint">
              {isDrawing && lassoHint}
            </p>
          </div>
        )}
        {measure.active && stlBuffer && (
          <MeasurePanel
            features={measure.features}
            picks={measure.picks}
            between={measure.between}
            onPick={measure.pick}
          />
        )}
        {problem && (
          <p role="alert" className="alert absolute inset-0 flex items-center justify-center p-8">
            {problem}
          </p>
        )}
      </div>
      {!compact && (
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
            {DOWNLOADS.map(({ format, label }) => (
              <Tooltip key={format} label={label} align="end">
                {(describedBy) => (
                  <button
                    type="button"
                    disabled={!stlBuffer}
                    aria-describedby={describedBy}
                    onClick={() => void download(format)}
                    className="btn"
                  >
                    Download .{format.toUpperCase()}
                  </button>
                )}
              </Tooltip>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
