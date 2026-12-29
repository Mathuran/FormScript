import { useEffect, useState } from "react";
import { DEFAULT_MAX_OVERHANG, DEFAULT_MIN_WALL } from "../lib/printability";
import { PRINTERS } from "../lib/printers";
import type { PrintReport } from "../lib/printability";
import type { PrinterId } from "../lib/printers";
import type { PrintCheckReply, PrintCheckRequest } from "../workers/print-check.worker";

/** Waits for a slider to rest before checking. */
const SETTLE_MS = 300;

interface Finished {
  stl: ArrayBuffer;
  printer: PrinterId;
  /** Null if the check could not run. */
  report: PrintReport | null;
}

/**
 * Checks a mesh for printing in a worker, again whenever it or the printer changes. `report` is
 * undefined until the check of the current mesh is done, and null if it could not run.
 */
export function usePrintCheck(stl: ArrayBuffer | null, printer: PrinterId) {
  const [finished, setFinished] = useState<Finished | null>(null);

  useEffect(() => {
    if (!stl) return;
    let worker: Worker | null = null;
    const timer = setTimeout(() => {
      worker = new Worker(new URL("../workers/print-check.worker.ts", import.meta.url), {
        type: "module",
      });
      const finish = (report: PrintReport | null) => {
        setFinished({ stl, printer, report });
        worker?.terminate();
      };
      worker.addEventListener("message", ({ data }: MessageEvent<PrintCheckReply>) => finish(data));
      worker.addEventListener("error", (event) => {
        event.preventDefault();
        finish(null);
      });
      worker.postMessage({
        stl,
        settings: {
          bed: PRINTERS[printer].bed,
          maxOverhang: DEFAULT_MAX_OVERHANG,
          minWall: DEFAULT_MIN_WALL,
        },
      } satisfies PrintCheckRequest);
    }, SETTLE_MS);
    // A newer mesh makes this check pointless, so stop it rather than let checks pile up.
    return () => {
      clearTimeout(timer);
      worker?.terminate();
    };
  }, [stl, printer]);

  if (finished?.stl !== stl || finished.printer !== printer) return undefined;
  return finished.report;
}
