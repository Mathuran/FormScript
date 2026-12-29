import { readMesh } from "../lib/mesh";
import { checkPrintability } from "../lib/printability";
import type { PrintReport, PrintSettings } from "../lib/printability";

export interface PrintCheckRequest {
  stl: ArrayBuffer;
  settings: PrintSettings;
}

/** The report, or null if the mesh could not be read. */
export type PrintCheckReply = PrintReport | null;

/** Checks one mesh away from the page, which a detailed model would freeze for a second. */
self.addEventListener("message", ({ data }: MessageEvent<PrintCheckRequest>) => {
  const mesh = readMesh(data.stl);
  self.postMessage((mesh && checkPrintability(mesh, data.settings)) satisfies PrintCheckReply);
});
