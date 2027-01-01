/**
 * The contract every modeling-language kernel meets. Safe to import from the browser: it holds
 * types and limits only.
 */

export const KERNEL_LANGUAGES = ["openscad", "build123d", "jscad"] as const;
export type KernelLanguage = (typeof KERNEL_LANGUAGES)[number];

export const LANGUAGE_INFO: Record<
  KernelLanguage,
  { name: string; extension: string; defaultEntry: string }
> = {
  openscad: { name: "OpenSCAD", extension: ".scad", defaultEntry: "main.scad" },
  build123d: { name: "build123d (Python)", extension: ".py", defaultEntry: "main.py" },
  jscad: { name: "JSCAD (JavaScript)", extension: ".js", defaultEntry: "main.js" },
};

/** Kernels that also compile in the browser, for an instant preview. The rest compile on the server. */
export const compilesInBrowser = (language: KernelLanguage) => language !== "build123d";

export function isKernelLanguage(value: unknown): value is KernelLanguage {
  return typeof value === "string" && (KERNEL_LANGUAGES as ReadonlyArray<string>).includes(value);
}

/** Camera angles a render can ask for. */
export const VIEW_NAMES = ["iso", "front", "top", "right"] as const;
export type ViewName = (typeof VIEW_NAMES)[number];

export function isViewName(value: unknown): value is ViewName {
  return typeof value === "string" && (VIEW_NAMES as ReadonlyArray<string>).includes(value);
}

export const MAX_FILES = 20;
export const MAX_FILE_LENGTH = 60_000;
/** Named parts in one model. */
export const MAX_PARTS = 12;
/** Lower-case letters, digits and single dashes, such as "lid" or "leg-2". */
export const PART_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_VIEWS = 4;
export const MIN_IMAGE_SIZE = 128;
export const MAX_IMAGE_SIZE = 1024;
/** Wall-clock limit for one compile, renders included. */
export const COMPILE_TIMEOUT_MS = 60_000;

export interface KernelRequest {
  language: KernelLanguage;
  /** Relative paths such as `main.scad` or `lib/gears.scad`, mapped to their source. */
  files: Record<string, string>;
  /** The file to compile. Must be a key of `files`. */
  entry: string;
  /** Pictures to render after a successful compile. Empty for a check. */
  views: Array<ViewName>;
  /** Width and height of each picture, in pixels. */
  imageSize: number;
}

export interface Diagnostic {
  severity: "error" | "warning";
  message: string;
  /** As given in `files`. Absent when the compiler names no file. */
  file?: string;
  /** 1-based. */
  line?: number;
}

/** Millimetres. */
export interface Point3 {
  x: number;
  y: number;
  z: number;
}

export interface GeometryStats {
  boundingBox: { min: Point3; max: Point3; size: Point3 };
  /** Cubic millimetres. */
  volume: number;
  triangles: number;
  /** True when the mesh is closed and every edge joins exactly two faces. */
  manifold: boolean;
}

/**
 * One named part. Parts are modelled where they sit in the assembly, and each is a run of the
 * triangles of the merged STL, so the whole model is still one mesh.
 */
export interface PartInfo {
  /** Unique in the model, and matches PART_NAME. Unnamed parts are "part-1", "part-2" and so on. */
  name: string;
  /** This part's triangles in the STL are [firstTriangle, firstTriangle + triangleCount). */
  firstTriangle: number;
  triangleCount: number;
  stats: GeometryStats;
}

export interface RenderedView {
  view: ViewName;
  png: ArrayBuffer;
}

/** Why a compile could not run at all, as opposed to the source being wrong. */
export type KernelRefusal =
  "busy" | "rate_limited" | "budget_exhausted" | "timeout" | "crashed" | "unavailable";

export type KernelResult =
  | {
      ok: true;
      /** Binary STL. */
      stl: ArrayBuffer;
      /** A STEP file of the exact solid, from B-rep kernels such as build123d. */
      step?: ArrayBuffer;
      /** Of the whole model: the volume is the sum of the parts, and it is manifold if all are. */
      stats: GeometryStats;
      /** At least one, in the order of their triangles. Together they cover the whole STL. */
      parts: Array<PartInfo>;
      /** Warnings only, since the compile succeeded. */
      diagnostics: Array<Diagnostic>;
      /** Lines the source printed with echo(). */
      echoes: Array<string>;
      views: Array<RenderedView>;
      compileMs: number;
    }
  /** The source is at fault: fixing the code can fix this. */
  | { ok: false; reason: "source"; diagnostics: Array<Diagnostic>; log: string; compileMs: number }
  | { ok: false; reason: KernelRefusal; message: string };

/** Paths are kept simple so they mean the same thing in every kernel and on every disk. */
const FILE_PATH = /^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

/** Returns why a set of files cannot be compiled, or null if it can. */
export function checkFiles(
  files: Record<string, string>,
  entry: string,
  language: KernelLanguage = "openscad",
): string | null {
  const { extension } = LANGUAGE_INFO[language];
  const paths = Object.keys(files);
  if (paths.length === 0) return "Expected at least one file.";
  if (paths.length > MAX_FILES) return `Expected at most ${MAX_FILES} files.`;
  for (const path of paths) {
    if (!FILE_PATH.test(path) || !path.endsWith(extension) || path.length > 200) {
      return `"${path}" is not a valid file name. Use letters, digits, dashes and folders, ending in ${extension}.`;
    }
    const source = files[path];
    if (typeof source !== "string") return `Expected the source of "${path}" as text.`;
    if (source.length > MAX_FILE_LENGTH) {
      return `"${path}" is longer than ${MAX_FILE_LENGTH} characters.`;
    }
  }
  if (!(entry in files)) return `The entry file "${entry}" is not one of the files.`;
  return null;
}

/**
 * Labels from a model as unique part names, in order: "Box Lid" becomes "box-lid", a second "leg"
 * becomes "leg-2", and no label becomes "part-1". Names that already fit are unchanged. The
 * kernel runners in containers/kernel do the same, so names in a STEP file match.
 */
export function partNames(labels: ReadonlyArray<string>): Array<string> {
  const names: Array<string> = [];
  labels.forEach((label, index) => {
    const base =
      label
        .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .slice(0, 36)
        .replace(/^-+|-+$/g, "") || `part-${index + 1}`;
    let name = base;
    for (let copy = 2; names.includes(name); copy++) name = `${base}-${copy}`;
    names.push(name);
  });
  return names;
}

const STL_HEADER = 84;
const STL_TRIANGLE = 50;

/** One part as a binary STL of its own. */
export function partStl(stl: ArrayBuffer, part: PartInfo): ArrayBuffer {
  const start = STL_HEADER + part.firstTriangle * STL_TRIANGLE;
  const out = new Uint8Array(STL_HEADER + part.triangleCount * STL_TRIANGLE);
  out.set(new Uint8Array(stl, start, part.triangleCount * STL_TRIANGLE), STL_HEADER);
  new DataView(out.buffer).setUint32(80, part.triangleCount, true);
  return out.buffer;
}

/** Joins binary STLs in order. */
export function joinStls(stls: ReadonlyArray<ArrayBuffer>): ArrayBuffer {
  const triangles = stls.map((stl) => new DataView(stl).getUint32(80, true));
  const total = triangles.reduce((sum, count) => sum + count, 0);
  const out = new Uint8Array(STL_HEADER + total * STL_TRIANGLE);
  let at = STL_HEADER;
  stls.forEach((stl, index) => {
    const length = (triangles[index] ?? 0) * STL_TRIANGLE;
    out.set(new Uint8Array(stl, STL_HEADER, length), at);
    at += length;
  });
  new DataView(out.buffer).setUint32(80, total, true);
  return out.buffer;
}
