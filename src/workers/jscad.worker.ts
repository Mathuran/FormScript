import { buildJscad } from "../lib/jscad";
import type { CompileRequest, WorkerMessage } from "./openscad.worker";

/**
 * Compiles JSCAD models in the browser, with the same messages as openscad.worker.ts so one hook
 * drives both. A JSCAD model is JavaScript, and on a shared page it is someone else's, so the
 * model's code gets no way out of this worker: the network and storage APIs are removed before
 * it runs, and public/_headers gives this script a Content-Security-Policy with no connect-src,
 * which also stops dynamic import() of any script. The model can only post back a mesh.
 */

const BLOCKED = [
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "WebSocketStream",
  "WebTransport",
  "EventSource",
  "importScripts",
  "Worker",
  "SharedWorker",
  "BroadcastChannel",
  "indexedDB",
  "caches",
  "cookieStore",
  "Request",
];

/** Removes a property from an object and every prototype it inherits from. */
function removeEverywhere(start: object, name: string) {
  let target: object | null = start;
  while (target) {
    if (Object.prototype.hasOwnProperty.call(target, name)) {
      Object.defineProperty(target, name, {
        value: undefined,
        writable: false,
        configurable: false,
      });
    }
    target = Object.getPrototypeOf(target) as object | null;
  }
}

for (const name of BLOCKED) removeEverywhere(self, name);
for (const name of ["serviceWorker", "storage", "locks"]) removeEverywhere(self.navigator, name);

function post(message: WorkerMessage, transfer: Array<Transferable> = []) {
  self.postMessage(message, { transfer });
}

async function compile({ id, scadCode }: CompileRequest) {
  post({ id, started: true });
  const startedAt = performance.now();
  const result = await buildJscad(scadCode);
  const compileMs = performance.now() - startedAt;
  if (result.ok) {
    post({ id, ok: true, stlBuffer: result.stl, compileMs }, [result.stl]);
    return;
  }
  const where = result.line === undefined ? "" : ` (main.js, line ${result.line})`;
  const stderr = [...result.echoes, `${result.message}${where}`].join("\n");
  post({ id, ok: false, stderr, crashed: false });
}

self.addEventListener("message", (event: MessageEvent<CompileRequest>) => {
  void compile(event.data);
});
