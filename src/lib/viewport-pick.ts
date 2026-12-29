import {
  BufferAttribute,
  BufferGeometry,
  Mesh,
  NoBlending,
  Scene,
  ShaderMaterial,
  Triangle,
  Vector2,
  Vector3,
  WebGLRenderTarget,
} from "three";
import { roundVec3 } from "./selection";
import type { InterleavedBufferAttribute, PerspectiveCamera, WebGLRenderer } from "three";
import type { MarkedPatch } from "./selection";

/** A closed outline in CSS pixels, measured from the canvas's top left corner. */
export type Lasso = ReadonlyArray<readonly [number, number]>;

/** A face is selected when at least this share of what is visible of it lies in the outline. */
const MIN_SHARE_INSIDE = 0.5;
/** Enough surface points to measure the marked patch without slowing large screens down. */
const MAX_SAMPLES = 20_000;

const CONTEXT_IMAGE_SIZE = 1024;
const CROP_IMAGE_SIZE = 768;
const MIN_CROP = 256;

function create2d(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create a 2D canvas.");
  return { canvas, context };
}

function tracePath(context: CanvasRenderingContext2D, lasso: Lasso, scale: number) {
  context.beginPath();
  for (const [x, y] of lasso) context.lineTo(x * scale, y * scale);
  context.closePath();
}

export interface Pick {
  /** The triangles of every face mostly inside the outline. Empty if it marks a spot on one. */
  triangleIds: Array<number>;
  marked: MarkedPatch;
}

type Positions = BufferAttribute | InterleavedBufferAttribute;

/** Triangles whose normals differ by less than about 0.8 degrees count as one flat face. */
const SAME_PLANE = 0.9999;

/**
 * Gives every triangle the number of the flat face it belongs to: connected triangles in one
 * plane. How a face is cut into triangles is arbitrary, so selecting single ones would look random.
 */
function groupFaces(position: Positions): Uint32Array {
  const count = position.count / 3;
  const parent = Uint32Array.from({ length: count }, (_, id) => id);
  function find(id: number): number {
    let root = id;
    while (parent[root] !== root) {
      // Halving the path keeps later lookups short.
      const above = parent[root] ?? root;
      parent[root] = parent[above] ?? above;
      root = parent[root] ?? root;
    }
    return root;
  }

  const normals: Array<Vector3> = [];
  const edges = new Map<string, number>();
  const triangle = new Triangle();
  for (let id = 0; id < count; id++) {
    triangle.a.fromBufferAttribute(position, id * 3);
    triangle.b.fromBufferAttribute(position, id * 3 + 1);
    triangle.c.fromBufferAttribute(position, id * 3 + 2);
    const normal = triangle.getNormal(new Vector3());
    normals.push(normal);

    const [a, b, c] = [triangle.a, triangle.b, triangle.c].map((corner) => corner.toArray().join());
    for (const ends of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const edge = ends.sort().join("|");
      const neighbour = edges.get(edge);
      if (neighbour === undefined) edges.set(edge, id);
      else if (normals[neighbour] && normals[neighbour].dot(normal) > SAME_PLANE) {
        parent[find(id)] = find(neighbour);
      }
    }
  }
  return parent.map((_, id) => find(id));
}

/**
 * Finds the triangles the user can see inside an outline, by drawing each one in a colour that
 * encodes its index and reading the pixels back. Hidden faces are never drawn, so never picked.
 */
export function createPicker(renderer: WebGLRenderer) {
  const scene = new Scene();
  // A bare shader, because lighting and colour conversion would change the encoded indexes.
  const material = new ShaderMaterial({
    blending: NoBlending,
    vertexShader: `
      attribute vec3 pickColor;
      varying vec3 vPickColor;
      void main() {
        vPickColor = pickColor;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec3 vPickColor;
      void main() {
        gl_FragColor = vec4(vPickColor, 1.0);
      }`,
  });
  let mesh: Mesh | null = null;
  /** Worked out on the first pick, because most compiled models are never picked from. */
  let faces: Uint32Array | null = null;

  function clear() {
    faces = null;
    if (!mesh) return;
    scene.remove(mesh);
    mesh.geometry.dispose();
    mesh = null;
  }

  function renderIds(camera: PerspectiveCamera, width: number, height: number) {
    const target = new WebGLRenderTarget(width, height);
    const pixels = new Uint8Array(width * height * 4);
    try {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
    } finally {
      renderer.setRenderTarget(null);
      target.dispose();
    }
    return pixels;
  }

  return {
    /** Takes the model's non-indexed geometry, or null when there is no model. */
    setGeometry(source: BufferGeometry | null) {
      clear();
      if (!source) return;
      const position = source.getAttribute("position");
      const colors = new Uint8Array(position.count * 3);
      for (let vertex = 0; vertex < position.count; vertex++) {
        // Zero is left for the background.
        const code = Math.floor(vertex / 3) + 1;
        colors.set([code & 255, (code >> 8) & 255, (code >> 16) & 255], vertex * 3);
      }
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", position);
      geometry.setAttribute("pickColor", new BufferAttribute(colors, 3, true));
      mesh = new Mesh(geometry, material);
      scene.add(mesh);
    },

    /** Null when there is no visible surface inside the outline. */
    pick(camera: PerspectiveCamera, lasso: Lasso): Pick | null {
      if (!mesh) return null;
      const position = mesh.geometry.getAttribute("position");
      const { x: width, y: height } = renderer.getDrawingBufferSize(new Vector2());
      const pixels = renderIds(camera, width, height);

      const { context } = create2d(width, height);
      tracePath(context, lasso, renderer.getPixelRatio());
      context.fill();
      const mask = context.getImageData(0, 0, width, height).data;

      /** The triangle at a pixel counted from the top left, or -1 for the background. */
      function triangleAt(x: number, y: number) {
        // WebGL rows start at the bottom, canvas rows at the top.
        const offset = ((height - 1 - y) * width + x) * 4;
        const [red = 0, green = 0, blue = 0] = [
          pixels[offset],
          pixels[offset + 1],
          pixels[offset + 2],
        ];
        return (red | (green << 8) | (blue << 16)) - 1;
      }

      // How many pixels of each face can be seen, and how many of those are in the outline.
      faces ??= groupFaces(position);
      const visible = new Uint32Array(faces.length);
      const inside = new Uint32Array(faces.length);
      const hits: Array<number> = [];
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const face = faces[triangleAt(x, y)];
          if (face === undefined) continue;
          visible[face] = (visible[face] ?? 0) + 1;
          const pixel = y * width + x;
          if ((mask[pixel * 4 + 3] ?? 0) < 128) continue;
          inside[face] = (inside[face] ?? 0) + 1;
          hits.push(pixel);
        }
      }
      if (hits.length === 0) return null;

      const triangleIds: Array<number> = [];
      faces.forEach((face, id) => {
        const count = inside[face] ?? 0;
        if (count > 0 && count >= MIN_SHARE_INSIDE * (visible[face] ?? 0)) triangleIds.push(id);
      });

      // Project the marked pixels back onto their triangles to measure the patch in millimetres.
      const triangle = new Triangle();
      const direction = new Vector3();
      const point = new Vector3();
      const normal = new Vector3();
      const min = new Vector3(Infinity, Infinity, Infinity);
      const max = new Vector3(-Infinity, -Infinity, -Infinity);
      const centre = new Vector3();
      const facingSum = new Vector3();
      let samples = 0;
      const step = Math.ceil(hits.length / MAX_SAMPLES);
      for (let index = 0; index < hits.length; index += step) {
        const pixel = hits[index] ?? 0;
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        const firstVertex = triangleAt(x, y) * 3;
        triangle.a.fromBufferAttribute(position, firstVertex);
        triangle.b.fromBufferAttribute(position, firstVertex + 1);
        triangle.c.fromBufferAttribute(position, firstVertex + 2);
        triangle.getNormal(normal);
        direction
          .set(((x + 0.5) / width) * 2 - 1, 1 - ((y + 0.5) / height) * 2, 0.5)
          .unproject(camera)
          .sub(camera.position)
          .normalize();
        const facing = direction.dot(normal);
        if (facing === 0) continue;
        const distance = point.copy(triangle.a).sub(camera.position).dot(normal) / facing;
        point.copy(camera.position).addScaledVector(direction, distance);
        // A pixel on the rim can land just outside, and far outside on a face seen edge-on.
        triangle.closestPointToPoint(point, point);
        min.min(point);
        max.max(point);
        centre.add(point);
        facingSum.add(normal);
        samples++;
      }
      if (samples === 0) return null;

      return {
        triangleIds,
        marked: {
          min: roundVec3(min.toArray()),
          max: roundVec3(max.toArray()),
          centre: roundVec3(centre.divideScalar(samples).toArray()),
          normal: roundVec3(facingSum.divideScalar(samples).toArray()),
        },
      };
    },

    dispose() {
      clear();
      material.dispose();
    },
  };
}

interface CaptureOptions {
  canvas: HTMLCanvasElement;
  lasso: Lasso;
  /** Canvas pixels per CSS pixel. */
  pixelRatio: number;
  /** Shown behind the model, because the canvas is transparent. */
  background: string;
  outline: string;
}

/**
 * Takes the pictures sent to the AI. Call it straight after drawing: the canvas's contents are
 * gone once the browser has painted.
 */
export function captureSelection({
  canvas,
  lasso,
  pixelRatio,
  background,
  outline,
}: CaptureOptions) {
  const { canvas: view, context } = create2d(canvas.width, canvas.height);
  context.fillStyle = background;
  context.fillRect(0, 0, view.width, view.height);
  context.drawImage(canvas, 0, 0);
  tracePath(context, lasso, pixelRatio);
  context.strokeStyle = outline;
  context.lineWidth = 2 * pixelRatio;
  context.stroke();

  function cut(left: number, top: number, width: number, height: number, maxSize: number) {
    const scale = Math.min(1, maxSize / Math.max(width, height));
    const image = create2d(width * scale, height * scale);
    const { width: outWidth, height: outHeight } = image.canvas;
    image.context.drawImage(view, left, top, width, height, 0, 0, outWidth, outHeight);
    return image.canvas.toDataURL("image/jpeg", 0.85);
  }

  /** The outline's extent along one side of the picture, with some surroundings. */
  function span(values: Array<number>, limit: number): [start: number, size: number] {
    const low = Math.min(...values) * pixelRatio;
    const high = Math.max(...values) * pixelRatio;
    const size = Math.min(limit, Math.max((high - low) * 1.6, MIN_CROP * pixelRatio));
    const start = (low + high - size) / 2;
    return [Math.min(Math.max(0, start), limit - size), size];
  }
  const [left, cropWidth] = span(
    lasso.map(([x]) => x),
    view.width,
  );
  const [top, cropHeight] = span(
    lasso.map(([, y]) => y),
    view.height,
  );

  return {
    contextImage: cut(0, 0, view.width, view.height, CONTEXT_IMAGE_SIZE),
    cropImage: cut(left, top, cropWidth, cropHeight, CROP_IMAGE_SIZE),
  };
}
