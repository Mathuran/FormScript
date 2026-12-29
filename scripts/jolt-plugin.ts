import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { JOLT_PATH, JOLT_VERSION } from "../src/lib/physics/jolt";
import type { Plugin } from "vite";

/**
 * Serves the physics engine as a file of its own at JOLT_PATH, straight from the jolt-physics
 * package. It is 5 MB, so it is neither bundled into the chat view nor committed; the view
 * imports it when someone opens Try it. public/_headers lets the view's sandbox load it.
 */
async function engineSource() {
  const require = createRequire(import.meta.url);
  const manifest: unknown = JSON.parse(
    await readFile(require.resolve("jolt-physics/package.json"), "utf8"),
  );
  const installed =
    typeof manifest === "object" && manifest !== null && "version" in manifest
      ? manifest.version
      : undefined;
  if (installed !== JOLT_VERSION) {
    throw new Error(
      `jolt-physics ${String(installed)} is installed, but src/lib/physics/jolt.ts names ${JOLT_VERSION}.`,
    );
  }
  return readFile(require.resolve("jolt-physics/asm"), "utf8");
}

export function joltEngine(): Plugin {
  return {
    name: "formscript:jolt-engine",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split("?")[0] !== JOLT_PATH) {
          next();
          return;
        }
        engineSource()
          .then((source) => {
            response.setHeader("Content-Type", "text/javascript");
            response.setHeader("Access-Control-Allow-Origin", "*");
            response.setHeader("Cache-Control", "no-cache");
            response.end(source);
          })
          .catch(next);
      });
    },
    // Only the client build: this is a static asset, not part of the Worker.
    applyToEnvironment: (environment) => environment.name === "client",
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: JOLT_PATH.slice(1), source: await engineSource() });
    },
  };
}
