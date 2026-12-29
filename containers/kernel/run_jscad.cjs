"use strict";
/**
 * Builds one JSCAD model for FormScript.
 *
 * Usage: node run_jscad.cjs <entry file>, run inside the job folder. Writes out.stl and
 * result.json there. The model is a CommonJS module whose `main` (or the module itself, if it
 * exports a function) returns a solid, an array of solids, or named parts such as
 * { base: solid, lid: [solid, solid] }. Other files of the model can be required by relative
 * path, and `require("@jscad/modeling")` gives the library.
 *
 * result.json matches run_build123d.py's:
 * {"ok": bool, "diagnostics": [...], "echoes": [...], "bbox": {...}, "volume": n,
 * "parts": [{"name": string, "triangles": n, "bbox": {...}, "volume": n}, ...]}
 *
 * The browser builds the same contract in src/lib/jscad.ts. Keep the two in step.
 */

const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const JOB = process.cwd();
const ENTRY = process.argv[2] ?? "main.js";
/** MAX_PARTS in src/lib/kernel.ts. */
const MAX_PARTS = 12;
/** Where the Dockerfile installs the pinned library. JSCAD_HOME overrides it for local runs. */
const MODELING_PATH = require.resolve(
  path.join(process.env.JSCAD_HOME ?? "/opt/jscad", "node_modules", "@jscad", "modeling"),
);
const modeling = require(MODELING_PATH);

const echoes = [];
const log = (...parts) => {
  if (echoes.length < 200) echoes.push(parts.map(String).join(" "));
};
for (const method of ["log", "info", "warn", "error", "debug"]) console[method] = log;

function finish(result) {
  result.echoes = echoes.filter((line) => line.trim() !== "").slice(-200);
  fs.writeFileSync(path.join(JOB, "result.json"), JSON.stringify(result));
  process.exit(0);
}

function fail(message, file, line) {
  const diagnostic = { severity: "error", message };
  if (file) diagnostic.file = file;
  if (line) diagnostic.line = line;
  finish({ ok: false, diagnostics: [diagnostic] });
}

/** The innermost line of the model's own files that an error passed through. */
function where(error) {
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  const escaped = (JOB + path.sep).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}([^\\s:()]+):(\\d+)`).exec(stack);
  return match ? { file: match[1].split(path.sep).join("/"), line: Number(match[2]) } : {};
}

// The model's `require("@jscad/modeling")` gets the installed library. Anything else that is not
// a relative path is refused, so models cannot reach Node's own modules such as fs or child_process.
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === "@jscad/modeling") return MODELING_PATH;
  const fromModel =
    parent && typeof parent.filename === "string" && parent.filename.startsWith(JOB + path.sep);
  if (fromModel && !request.startsWith("./") && !request.startsWith("../")) {
    throw new Error(
      `Cannot find module "${request}". Models can require @jscad/modeling and their own files.`,
    );
  }
  const resolved = resolveFilename.call(this, request, parent, ...rest);
  if (fromModel && !resolved.startsWith(JOB + path.sep)) {
    throw new Error(`Cannot require "${request}": it is outside the model.`);
  }
  return resolved;
};

function collectSolids(value, into, depth = 0) {
  if (depth > 32) return;
  if (Array.isArray(value)) for (const item of value) collectSolids(item, into, depth + 1);
  else if (modeling.geometries.geom3.isA(value)) into.push(value);
}

/** Keys as unique part names. Keep in step with partNames in src/lib/kernel.ts. */
function partNames(labels) {
  const names = [];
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

/** What main() returned as [label, solids] pairs. An array or a single solid is one part. */
function collectParts(value) {
  const named =
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !modeling.geometries.geom3.isA(value) &&
    !modeling.geometries.geom2.isA(value) &&
    !modeling.geometries.path2.isA(value);
  return (named ? Object.entries(value) : [["", value]]).map(([label, item]) => {
    const solids = [];
    collectSolids(item, solids);
    return [label, solids];
  });
}

/** Binary STL. Snapping and triangulating first fills in T-junctions left by booleans. */
function toStl(solids) {
  const triangles = [];
  for (const solid of solids) {
    const meshed = modeling.modifiers.generalize({ snap: true, triangulate: true }, solid);
    for (const polygon of modeling.geometries.geom3.toPolygons(meshed)) {
      const [first, ...rest] = polygon.vertices;
      for (let index = 0; index + 1 < rest.length; index++) {
        triangles.push([first, rest[index], rest[index + 1]]);
      }
    }
  }
  const buffer = Buffer.alloc(84 + triangles.length * 50);
  buffer.writeUInt32LE(triangles.length, 80);
  triangles.forEach(([a, b, c], index) => {
    const at = 84 + index * 50;
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const normal = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ];
    const length = Math.hypot(...normal) || 1;
    [...normal.map((part) => part / length), ...a, ...b, ...c].forEach((value, offset) => {
      buffer.writeFloatLE(value, at + offset * 4);
    });
  });
  return buffer;
}

function defaultParameters(exported) {
  const params = {};
  if (typeof exported?.getParameterDefinitions !== "function") return params;
  const definitions = exported.getParameterDefinitions();
  if (!Array.isArray(definitions)) return params;
  for (const definition of definitions) {
    if (definition && typeof definition.name === "string") {
      params[definition.name] = definition.initial ?? definition.default;
    }
  }
  return params;
}

async function build() {
  let parts = [];
  try {
    const exported = require(path.resolve(JOB, ENTRY));
    const main = typeof exported === "function" ? exported : exported?.main;
    if (typeof main !== "function") {
      return fail(
        "The model exports no main function. End it with module.exports = { main }.",
        ENTRY,
      );
    }
    parts = collectParts(await main(defaultParameters(exported)));
  } catch (error) {
    const { file, line } = where(error);
    const message =
      error instanceof Error ? `${error.name}: ${error.message}` : `Error: ${String(error)}`;
    return fail(message.split("\n")[0], file, line);
  }
  const solids = parts.flatMap(([, own]) => own);
  if (solids.length === 0) {
    return fail(
      "main() returned no 3D shapes. Return a solid, an array of solids, or named parts such as { base, lid }; extrude 2D shapes first.",
    );
  }
  const empty = parts.find(([, own]) => own.length === 0);
  if (empty) return fail(`The part "${empty[0]}" has no 3D shape. Extrude 2D shapes first.`);
  if (parts.length > MAX_PARTS) {
    return fail(
      `The model has ${parts.length} parts, and the limit is ${MAX_PARTS}. Put some of them in one part, as an array.`,
    );
  }

  let stl;
  let triangles;
  try {
    const meshes = parts.map(([, own]) => toStl(own));
    triangles = meshes.map((mesh) => mesh.readUInt32LE(80));
    stl = Buffer.concat([Buffer.alloc(84), ...meshes.map((mesh) => mesh.subarray(84))]);
    stl.writeUInt32LE(
      triangles.reduce((sum, count) => sum + count, 0),
      80,
    );
  } catch (error) {
    return fail(
      `Could not mesh the part: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (stl.length <= 84) return fail("The model produced no 3D geometry.");
  fs.writeFileSync(path.join(JOB, "out.stl"), stl);

  const point = (vector) => ({ x: vector[0], y: vector[1], z: vector[2] });
  const measure = (own) => {
    const [min, max] = modeling.measurements.measureAggregateBoundingBox(own);
    const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    return {
      bbox: { min: point(min), max: point(max), size: point(size) },
      volume: own.reduce((sum, solid) => sum + modeling.measurements.measureVolume(solid), 0),
    };
  };
  const names = partNames(parts.map(([label]) => label));
  finish({
    ok: true,
    diagnostics: [],
    ...measure(solids),
    solids: solids.length,
    parts: parts.map(([, own], index) => ({
      name: names[index],
      triangles: triangles[index],
      ...measure(own),
    })),
  });
}

build().catch((error) =>
  fail(`The build failed: ${error instanceof Error ? error.message : String(error)}`),
);
