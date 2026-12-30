import * as imported from "@jscad/modeling";
import type Geom3 from "@jscad/modeling/src/geometries/geom3/type";

/**
 * Builds a JSCAD model in the browser. The model is CommonJS, as JSCAD designs usually are:
 *
 * ```js
 * const { cuboid } = require("@jscad/modeling").primitives;
 * const width = 40; // [10:1:100]
 * const main = () => cuboid({ size: [width, 30, 10] });
 * module.exports = { main };
 * ```
 *
 * The server runs the same contract in containers/kernel/run_jscad.cjs, where other files of the
 * model can be required too. Keep the two in step.
 */

export type JscadBuild =
  | { ok: true; stl: ArrayBuffer; echoes: Array<string> }
  | { ok: false; message: string; line?: number; echoes: Array<string> };

const MODELING = "@jscad/modeling";

type Modeling = typeof imported;

const isModeling = (value: unknown): value is Modeling =>
  typeof value === "object" && value !== null && "primitives" in value && "geometries" in value;

/**
 * The library is CommonJS. Depending on the bundler or runtime, its exports arrive as the
 * namespace itself or under `default`.
 */
function resolveModeling(): Modeling {
  const fallback: unknown = "default" in imported ? imported.default : undefined;
  return isModeling(imported) ? imported : isModeling(fallback) ? fallback : imported;
}

const modeling = resolveModeling();

interface CommonJsModule {
  exports: unknown;
}

type ModuleFactory = (
  require: (name: string) => unknown,
  module: CommonJsModule,
  exports: unknown,
) => void;

/**
 * Runs the source as a CommonJS module. Indirect eval with the wrapper on the first line keeps
 * line numbers as written, and `sourceURL` names the file in stack traces.
 */
function runModule(source: string, file: string): unknown {
  const evaluate = globalThis.eval;
  const factory = evaluate(
    `(function (require, module, exports) {${source}\n})\n//# sourceURL=${file}`,
  ) as ModuleFactory;
  const record: CommonJsModule = { exports: {} };
  const require = (name: string) => {
    if (name === MODELING) return modeling;
    throw new Error(
      `Cannot find module "${name}". The browser preview has ${MODELING} only; other files of the model are loaded by the server compile.`,
    );
  };
  factory(require, record, record.exports);
  return record.exports;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** The initial values of JSCAD's own `getParameterDefinitions`, if the model has one. */
function defaultParameters(exported: Record<string, unknown>) {
  const params: Record<string, unknown> = {};
  const { getParameterDefinitions } = exported;
  if (typeof getParameterDefinitions !== "function") return params;
  // A plain call on a `Function` is untyped; `Reflect.apply` takes it and returns a value to check.
  const definitions: unknown = Reflect.apply(getParameterDefinitions, undefined, []);
  if (!Array.isArray(definitions)) return params;
  for (const definition of definitions as Array<unknown>) {
    if (!isRecord(definition) || typeof definition.name !== "string") continue;
    params[definition.name] = definition.initial ?? definition.default;
  }
  return params;
}

function collectSolids(value: unknown, into: Array<Geom3>, depth = 0) {
  if (depth > 32) return;
  if (Array.isArray(value)) {
    for (const item of value as Array<unknown>) collectSolids(item, into, depth + 1);
  } else if (modeling.geometries.geom3.isA(value)) {
    into.push(value);
  }
}

/** Named parts, such as { base: solid, lid: solid }. The preview shows them as one mesh. */
const partValues = (value: unknown): unknown =>
  isRecord(value) &&
  !Array.isArray(value) &&
  !modeling.geometries.geom3.isA(value) &&
  !modeling.geometries.geom2.isA(value) &&
  !modeling.geometries.path2.isA(value)
    ? Object.values(value)
    : value;

type Vec3 = [number, number, number];

type Generalize = (options: { snap?: boolean; triangulate?: boolean }, geometry: Geom3) => Geom3;

const isGeneralize = (value: unknown): value is Generalize => typeof value === "function";

/** The library's own type declaration for `generalize` declares no callable export. */
function generalize(options: { snap?: boolean; triangulate?: boolean }, solid: Geom3) {
  const exported: unknown = modeling.modifiers.generalize;
  return isGeneralize(exported) ? exported(options, solid) : solid;
}

/**
 * A binary STL of every solid. JSCAD's booleans leave T-junctions, where a vertex of one polygon
 * sits on another's edge, so the solids are snapped and triangulated with those vertices
 * inserted first. Otherwise the mesh would not be watertight.
 */
export function solidsToStl(solids: Array<Geom3>): ArrayBuffer {
  const triangles: Array<[Vec3, Vec3, Vec3]> = [];
  for (const solid of solids) {
    const meshed = generalize({ snap: true, triangulate: true }, solid);
    for (const polygon of modeling.geometries.geom3.toPolygons(meshed)) {
      const [first, ...rest] = polygon.vertices;
      if (!first) continue;
      for (let index = 0; index + 1 < rest.length; index++) {
        const second = rest[index];
        const third = rest[index + 1];
        if (second && third) triangles.push([first, second, third]);
      }
    }
  }
  const buffer = new ArrayBuffer(84 + triangles.length * 50);
  const view = new DataView(buffer);
  view.setUint32(80, triangles.length, true);
  triangles.forEach(([a, b, c], index) => {
    const at = 84 + index * 50;
    const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const normal = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ];
    const length = Math.hypot(...normal) || 1;
    const values = [...normal.map((part) => part / length), ...a, ...b, ...c];
    values.forEach((value, offset) => view.setFloat32(at + offset * 4, value, true));
  });
  return buffer;
}

/** The innermost line of `file` that a stack trace passes through. */
function errorLine(error: unknown, file: string) {
  if (!(error instanceof Error)) return undefined;
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(String.raw`(?:^|[\s(@/])${escaped}:(\d+)`).exec(error.stack ?? "");
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** Runs the model and meshes what its `main` returns. Never throws. */
export async function buildJscad(source: string, file = "main.js"): Promise<JscadBuild> {
  const echoes: Array<string> = [];
  const log = (...parts: Array<unknown>) => {
    if (echoes.length < 200) echoes.push(parts.map(String).join(" "));
  };
  // The model's console output becomes echoes, as print() does for build123d.
  const original = { ...console };
  Object.assign(console, { log, info: log, warn: log });
  try {
    const exported = runModule(source, file);
    const main = typeof exported === "function" ? exported : isRecord(exported) && exported.main;
    if (typeof main !== "function") {
      return {
        ok: false,
        message: "The model exports no main function. End it with module.exports = { main }.",
        echoes,
      };
    }
    const params = isRecord(exported) ? defaultParameters(exported) : {};
    const result: unknown = await (main as (params: unknown) => unknown)(params);
    const solids: Array<Geom3> = [];
    collectSolids(partValues(result), solids);
    if (solids.length === 0) {
      return {
        ok: false,
        message:
          "main() returned no 3D shapes. Return a solid, an array of solids, or named parts such as { base, lid }; extrude 2D shapes first.",
        echoes,
      };
    }
    const stl = solidsToStl(solids);
    if (stl.byteLength <= 84) {
      return { ok: false, message: "The model produced no 3D geometry.", echoes };
    }
    return { ok: true, stl, echoes };
  } catch (error) {
    const message =
      error instanceof Error ? `${error.name}: ${error.message}` : `Error: ${String(error)}`;
    const line = errorLine(error, file);
    return { ok: false, message, ...(line === undefined ? {} : { line }), echoes };
  } finally {
    Object.assign(console, original);
  }
}
