import {
  AlwaysStencilFunc,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DecrementWrapStencilOp,
  DoubleSide,
  EdgesGeometry,
  FrontSide,
  Group,
  IncrementWrapStencilOp,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NotEqualStencilFunc,
  Plane,
  PlaneGeometry,
  RepeatWrapping,
  ReplaceStencilOp,
  SRGBColorSpace,
  Vector3,
} from "three";
import { stressColor } from "./take-apart";
import type { Vec3 } from "./selection";
import type { ShownPart } from "./take-apart";
import type { Raycaster, Scene } from "three";

/** One part's triangles. The name is null for a model that is not split into parts. */
export interface PartRange {
  name: string | null;
  firstTriangle: number;
  triangleCount: number;
  color?: string;
}

/** Where a part is drawn, and what is cut from it. */
export interface PartPlacement {
  name: string | null;
  firstTriangle: number;
  triangleCount: number;
  offset: Vector3;
  visible: boolean;
  /** Empty, or the cut, moved along with the part. */
  planes: ReadonlyArray<Plane>;
}

/** The result of a stress test: one value in MPa for each triangle of the part. */
export interface PartStress {
  part: string;
  values: Float32Array;
  peakMpa: number;
}

export interface PartHit {
  placement: PartPlacement;
  triangle: number;
  /** Where on screen, so moved with the part. */
  point: Vector3;
  /** False when it is the inside of the part, seen through a cut. */
  isSurface: boolean;
}

/**
 * The part of a geometry between two triangles. It shares the vertices, so splitting a model into
 * parts costs no memory and triangle numbers stay those of the whole STL.
 */
export function sliceGeometry(source: BufferGeometry, { firstTriangle, triangleCount }: PartRange) {
  const slice = new BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes)) {
    slice.setAttribute(name, attribute);
  }
  slice.setDrawRange(firstTriangle * 3, triangleCount * 3);
  slice.boundingSphere = source.boundingSphere;
  return slice;
}

/** Slanted lines, as a drawing marks cut material. */
function hatchTexture() {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d");
  if (context) {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, size, size);
    context.strokeStyle = "#8a8a8a";
    context.lineWidth = 7;
    context.beginPath();
    // Beyond the corners on both sides, so the lines meet across tiles.
    for (const shift of [-size, 0, size]) {
      context.moveTo(shift - size, size * 2);
      context.lineTo(shift + size * 2, -size);
    }
    context.stroke();
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

interface PartObject {
  placement: PartPlacement;
  range: PartRange;
  group: Group;
  mesh: Mesh<BufferGeometry, MeshStandardMaterial>;
  highlight: Mesh<BufferGeometry, MeshStandardMaterial> | null;
  /** The cut, moved along with the part. The part's materials share this one object. */
  plane: Plane;
  /** What fills the cut, while there is one. */
  /** Its edges, drawn while it is selected. */
  outline: LineSegments<EdgesGeometry, LineBasicMaterial> | null;
  cut: { cap: Mesh<PlaneGeometry, MeshStandardMaterial>; counters: Array<Mesh> } | null;
}

const UP = new Vector3(0, 0, 1);
/** Finding the edges of a part with more triangles than this would hold up the click. */
const MAX_OUTLINED = 60_000;
/** Tiles of hatching across the design. */
const HATCH_TILES = 24;

/** Draws a model part by part, so parts can be hidden, moved, coloured and cut open. */
export function createPartsLayer(scene: Scene) {
  let source: BufferGeometry | null = null;
  let parts: Array<PartObject> = [];
  let section: Plane | null = null;
  let radius = 1;
  let centre = new Vector3();
  let selected: string | null = null;
  let stress: PartStress | null = null;
  let wireframe = false;
  const colors = { model: new Color(), accent: new Color() };
  let hatch: CanvasTexture | null = null;

  function clearHighlight(part: PartObject) {
    if (!part.highlight) return;
    part.group.remove(part.highlight);
    part.highlight.geometry.dispose();
    part.highlight.material.dispose();
    part.highlight = null;
  }

  /** Outlines the selected part, so it stands out whatever its colour. */
  function outlineSelected() {
    for (const part of parts) {
      const { range, plane } = part;
      if (part.outline) {
        part.group.remove(part.outline);
        part.outline.geometry.dispose();
        part.outline.material.dispose();
        part.outline = null;
      }
      if (range.name === null || range.name !== selected) continue;
      if (range.triangleCount > MAX_OUTLINED) continue;
      const all = part.mesh.geometry.getAttribute("position").array;
      const own = new BufferGeometry();
      const first = range.firstTriangle * 9;
      own.setAttribute(
        "position",
        new BufferAttribute(new Float32Array(all.slice(first, first + range.triangleCount * 9)), 3),
      );
      part.outline = new LineSegments(
        new EdgesGeometry(own, 25),
        new LineBasicMaterial({ color: colors.accent, clippingPlanes: section ? [plane] : [] }),
      );
      own.dispose();
      part.group.add(part.outline);
    }
  }

  function clearCut(part: PartObject) {
    if (!part.cut) return;
    const { cap, counters } = part.cut;
    part.group.remove(cap, ...counters);
    cap.geometry.dispose();
    cap.material.dispose();
    for (const { material } of counters) {
      for (const each of [material].flat()) each.dispose();
    }
    part.cut = null;
  }

  function clear() {
    for (const part of parts) {
      clearHighlight(part);
      clearCut(part);
      part.outline?.geometry.dispose();
      part.outline?.material.dispose();
      scene.remove(part.group);
      part.mesh.geometry.dispose();
      part.mesh.material.dispose();
    }
    parts = [];
    source?.dispose();
    source = null;
  }

  function paint({ mesh, range, cut }: PartObject) {
    const { material } = mesh;
    const isStressed = mesh.geometry.hasAttribute("color");
    const base = range.color ? new Color(range.color) : colors.model;
    if (isStressed) material.color.set(0xffffff);
    else material.color.copy(base);
    if (material.vertexColors !== isStressed) {
      material.vertexColors = isStressed;
      material.needsUpdate = true;
    }
    const isSelected = range.name !== null && range.name === selected;
    material.emissive.copy(colors.accent).multiplyScalar(isSelected ? 0.2 : 0);
    material.wireframe = wireframe;
    cut?.cap.material.color.copy(base);
  }

  /**
   * Fills the cut. The stencil counts how many of the part's back faces and front faces each pixel
   * passes through behind the cut: they differ only where the cut runs through solid material.
   */
  function buildCut(part: PartObject, order: number) {
    const counters = [
      { side: BackSide, operation: IncrementWrapStencilOp },
      { side: FrontSide, operation: DecrementWrapStencilOp },
    ].map(({ side, operation }) => {
      const material = new MeshBasicMaterial({
        side,
        colorWrite: false,
        depthWrite: false,
        depthTest: false,
        clippingPlanes: [part.plane],
        stencilWrite: true,
        stencilFunc: AlwaysStencilFunc,
        stencilFail: operation,
        stencilZFail: operation,
        stencilZPass: operation,
      });
      const counter = new Mesh(part.mesh.geometry, material);
      counter.renderOrder = order;
      return counter;
    });

    hatch ??= hatchTexture();
    // Wide enough to cover the design from its centre, at any angle.
    const geometry = new PlaneGeometry(radius * 2.2, radius * 2.2);
    const uv = geometry.getAttribute("uv");
    for (let index = 0; index < uv.count; index++) {
      uv.setXY(index, uv.getX(index) * HATCH_TILES, uv.getY(index) * HATCH_TILES);
    }
    const material = new MeshStandardMaterial({
      map: hatch,
      metalness: 0,
      roughness: 0.9,
      stencilWrite: true,
      stencilRef: 0,
      stencilFunc: NotEqualStencilFunc,
      // Back to zero, ready for the next part.
      stencilFail: ReplaceStencilOp,
      stencilZFail: ReplaceStencilOp,
      stencilZPass: ReplaceStencilOp,
    });
    const cap = new Mesh(geometry, material);
    cap.renderOrder = order + 0.5;
    cap.onAfterRender = (renderer) => renderer.clearStencil();
    part.group.add(cap, ...counters);
    part.cut = { cap, counters };
  }

  /** Puts the cut where the section and the part now are. */
  function placeCut({ plane, placement, cut }: PartObject) {
    if (!section) return;
    plane.normal.copy(section.normal);
    plane.constant = section.constant - section.normal.dot(placement.offset);
    if (!cut) return;
    section.projectPoint(centre, cut.cap.position);
    // Faces the half that was taken away.
    cut.cap.quaternion.setFromUnitVectors(UP, section.normal.clone().negate());
  }

  function applySection() {
    parts.forEach((part, index) => {
      const isCut = part.cut !== null;
      if (isCut !== (section !== null)) {
        clearCut(part);
        if (section) buildCut(part, index + 1);
        const planes = section ? [part.plane] : [];
        part.placement.planes = planes;
        const { material } = part.mesh;
        material.side = section ? DoubleSide : FrontSide;
        material.clippingPlanes = planes;
        material.needsUpdate = true;
        if (part.highlight) part.highlight.material.clippingPlanes = planes;
        if (part.outline) part.outline.material.clippingPlanes = planes;
        paint(part);
      }
      placeCut(part);
    });
  }

  function applyStress() {
    for (const part of parts) {
      const { geometry } = part.mesh;
      geometry.deleteAttribute("color");
      const { range } = part;
      const isTested =
        stress !== null &&
        (range.name === stress.part || range.name === null) &&
        stress.values.length === range.triangleCount;
      if (stress && isTested && source) {
        // As long as the shared vertices, since the part is a run of them.
        const shades = new Float32Array(source.getAttribute("position").count * 3);
        const shade = new Color();
        const { peakMpa } = stress;
        stress.values.forEach((value, index) => {
          const [red, green, blue] = stressColor(peakMpa > 0 ? value / peakMpa : 0);
          shade.setRGB(red / 255, green / 255, blue / 255, SRGBColorSpace);
          for (let corner = 0; corner < 3; corner++) {
            shade.toArray(shades, ((range.firstTriangle + index) * 3 + corner) * 3);
          }
        });
        geometry.setAttribute("color", new BufferAttribute(shades, 3));
      }
      paint(part);
    }
  }

  return {
    clear,
    /** Takes over the geometry, which needs a bounding sphere. The ranges cover all of it. */
    setModel(geometry: BufferGeometry, ranges: ReadonlyArray<PartRange>) {
      clear();
      source = geometry;
      radius = geometry.boundingSphere?.radius ?? 1;
      centre = geometry.boundingSphere?.center ?? new Vector3();
      parts = ranges.map((range) => {
        const mesh = new Mesh(
          sliceGeometry(geometry, range),
          new MeshStandardMaterial({ metalness: 0.1, roughness: 0.6 }),
        );
        const group = new Group();
        group.add(mesh);
        scene.add(group);
        const { name, firstTriangle, triangleCount } = range;
        return {
          range,
          group,
          mesh,
          highlight: null,
          outline: null,
          plane: new Plane(),
          cut: null,
          placement: {
            name,
            firstTriangle,
            triangleCount,
            offset: group.position,
            visible: true,
            planes: [],
          },
        };
      });
      applySection();
      applyStress();
    },
    /** Moves each part by its offset, in the order given to setModel, and hides some. */
    arrange(offsets: ReadonlyArray<Vec3>, hidden: ReadonlySet<string>) {
      parts.forEach(({ group, placement }, index) => {
        group.position.set(...(offsets[index] ?? [0, 0, 0]));
        placement.visible = placement.name === null || !hidden.has(placement.name);
        group.visible = placement.visible;
      });
      parts.forEach(placeCut);
    },
    /** Cuts every part where it is in the assembled design. */
    setSection(plane: Plane | null) {
      section = plane;
      applySection();
    },
    setSelected(name: string | null) {
      selected = name;
      parts.forEach(paint);
      outlineSelected();
    },
    setStress(next: PartStress | null) {
      stress = next;
      applyStress();
    },
    setHighlight(triangleIds: ReadonlyArray<number>) {
      for (const part of parts) {
        clearHighlight(part);
        const { firstTriangle, triangleCount } = part.range;
        const own = triangleIds.filter(
          (id) => id >= firstTriangle && id < firstTriangle + triangleCount,
        );
        if (own.length === 0) continue;
        const geometry = new BufferGeometry();
        for (const name of ["position", "normal"]) {
          const all = part.mesh.geometry.getAttribute(name).array;
          const copy = new Float32Array(own.length * 9);
          own.forEach((id, index) => copy.set(all.slice(id * 9, id * 9 + 9), index * 9));
          geometry.setAttribute(name, new BufferAttribute(copy, 3));
        }
        // Drawn over the part's own faces, so it has to win where the two are at the same depth.
        const material = new MeshStandardMaterial({
          color: colors.accent,
          metalness: 0,
          roughness: 0.8,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
          clippingPlanes: [...part.placement.planes],
        });
        part.highlight = new Mesh(geometry, material);
        part.group.add(part.highlight);
      }
    },
    setWireframe(on: boolean) {
      wireframe = on;
      parts.forEach(paint);
    },
    setColors(model: Color, accent: Color) {
      colors.model.copy(model);
      colors.accent.copy(accent);
      for (const part of parts) {
        paint(part);
        part.highlight?.material.color.copy(accent);
        part.outline?.material.color.copy(accent);
      }
    },
    placements: (): ReadonlyArray<PartPlacement> => parts.map(({ placement }) => placement),
    /** The first thing under the pointer that is neither hidden nor cut away. */
    hit(raycaster: Raycaster): PartHit | null {
      const shown = parts.filter(({ placement }) => placement.visible);
      const { direction } = raycaster.ray;
      for (const { object, point, faceIndex, face } of raycaster.intersectObjects(
        shown.map(({ mesh }) => mesh),
        false,
      )) {
        const part = shown.find(({ mesh }) => mesh === object);
        if (!part || typeof faceIndex !== "number" || !face) continue;
        if (part.placement.planes.some((plane) => plane.distanceToPoint(point) < 0)) continue;
        return {
          placement: part.placement,
          triangle: faceIndex,
          point,
          isSurface: face.normal.dot(direction) < 0,
        };
      }
      return null;
    },
    dispose() {
      clear();
      hatch?.dispose();
    },
  };
}

export type PartsLayer = ReturnType<typeof createPartsLayer>;

/** The ranges to draw: the named parts, or the whole mesh as one unnamed part. */
export function partRanges(
  parts: ReadonlyArray<ShownPart>,
  triangles: number,
): ReadonlyArray<PartRange> {
  const [only] = parts;
  if (parts.length > 1) return parts;
  return [
    {
      name: null,
      firstTriangle: 0,
      triangleCount: triangles,
      ...(only?.color && { color: only.color }),
    },
  ];
}
