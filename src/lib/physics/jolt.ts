import { isRecord } from "../guards";
import type JoltFactory from "jolt-physics/asm";

/** The engine once started. Its classes live on it, such as `jolt.Vec3`. */
export type Jolt = typeof JoltFactory;

/** Kept in step with package.json by scripts/jolt-plugin.ts, which refuses to build otherwise. */
export const JOLT_VERSION = "1.1.2";

/**
 * Where this site serves the engine: the plain JavaScript build of Jolt Physics. The WebAssembly
 * builds are faster, but the default content policy of MCP Apps does not allow WebAssembly.
 */
export const JOLT_PATH = `/jolt/jolt-physics-${JOLT_VERSION}.js`;

const isFactory = (value: unknown): value is () => Promise<Jolt> => typeof value === "function";

let engine: Promise<Jolt> | undefined;

async function start(url: string) {
  const module: unknown = await import(/* @vite-ignore */ url);
  const factory = isRecord(module) && "default" in module ? module.default : null;
  if (!isFactory(factory)) throw new Error("The physics engine did not load.");
  // The engine object is its own thenable in some builds, so hand it over once it is ready.
  return factory();
}

/** Downloads and starts the engine, once per page. A failed download can be tried again. */
export function loadJolt(url: string): Promise<Jolt> {
  engine ??= start(url).catch((error: unknown) => {
    engine = undefined;
    throw error;
  });
  return engine;
}
