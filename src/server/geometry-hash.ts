import { createHash } from "node:crypto";
import { geometryFiles } from "../lib/design";

/** Identifies the geometry of a model: the files a kernel compiles, and the one it starts from. */
export function geometryHash(files: Record<string, string>, entry: string): string {
  const sources = Object.entries(geometryFiles(files)).sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash("sha256")
    .update(JSON.stringify([entry, sources]))
    .digest("hex");
}
