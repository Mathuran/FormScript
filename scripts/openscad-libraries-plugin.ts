import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Plugin } from "vite";

/**
 * Serves the OpenSCAD libraries to the browser compiler as one JSON file per library, built from
 * the same folder the kernel image copies in, so both compilers always have identical copies.
 * src/workers/openscad.worker.ts fetches a library only when a model includes it.
 */
const LIBRARIES_DIR = "containers/kernel/libraries";
/** Public path of each bundle; the worker builds the same path. */
const bundlePath = (library: string) => `openscad/libraries/${library}.json`;

/** Every file of one library, keyed by its name: `{ "std.scad": "..." }`. */
async function bundle(library: string) {
  const dir = join(LIBRARIES_DIR, library);
  const files: Record<string, string> = {};
  for (const name of (await readdir(dir)).sort()) {
    files[name] = await readFile(join(dir, name), "utf8");
  }
  return JSON.stringify(files);
}

async function libraries() {
  const entries = await readdir(LIBRARIES_DIR, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

export function openscadLibraries(): Plugin {
  return {
    name: "formscript:openscad-libraries",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const match = /^\/openscad\/libraries\/([A-Za-z0-9_-]+)\.json$/.exec(
          request.url?.split("?")[0] ?? "",
        );
        if (!match?.[1]) {
          next();
          return;
        }
        const library = match[1];
        libraries()
          .then(async (names) => {
            if (!names.includes(library)) {
              next();
              return;
            }
            response.setHeader("Content-Type", "application/json");
            response.setHeader("Cache-Control", "no-cache");
            response.end(await bundle(library));
          })
          .catch(next);
      });
    },
    // Only the client build: these files are static assets, not part of the Worker.
    applyToEnvironment: (environment) => environment.name === "client",
    async generateBundle() {
      for (const library of await libraries()) {
        this.emitFile({
          type: "asset",
          fileName: bundlePath(library),
          source: await bundle(library),
        });
      }
    },
  };
}
