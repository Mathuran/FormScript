import { useCallback, useEffect, useRef, useState } from "react";
import type { CompileRequest, WorkerMessage } from "../workers/openscad.worker";

/** The kernels with a browser build. Each runs in its own worker with the same messages. */
export type BrowserKernel = "openscad" | "jscad";

const KERNEL_NAME: Record<BrowserKernel, string> = { openscad: "OpenSCAD", jscad: "JSCAD" };

/** Vite finds a worker only from `new Worker(new URL("literal", import.meta.url))`. */
function createWorker(kernel: BrowserKernel) {
  return kernel === "jscad"
    ? new Worker(new URL("../workers/jscad.worker.ts", import.meta.url), { type: "module" })
    : new Worker(new URL("../workers/openscad.worker.ts", import.meta.url), { type: "module" });
}

/** How long one compile may run before its worker is killed. */
const COMPILE_TIMEOUT_MS = 15_000;
/** Separate, longer limit for fetching the kernel (10 MB for OpenSCAD), so slow connections can finish. */
const LOAD_TIMEOUT_MS = 60_000;

interface CompilerState {
  isCompiling: boolean;
  /** The last successful result. It stays available while compiling and after a failure. */
  stlBuffer: ArrayBuffer | null;
  compileMs: number | null;
  /** Why the latest compile failed. Kept until a newer compile finishes. */
  failure: CompileFailure | null;
}

interface CompileFailure {
  stderr: string;
  /** False when OpenSCAD never got to run, so changing the code cannot help. */
  sourceAtFault: boolean;
}

/** What became of one `compile` call. */
export type CompileOutcome =
  /** `stlBuffer` is this compile's own result, also when the shared state has moved on. */
  | { status: "compiled"; stlBuffer: ArrayBuffer }
  | ({ status: "failed" } & CompileFailure)
  /** A newer request replaced this one, or the component unmounted. */
  | { status: "superseded" };

interface Job extends CompileRequest {
  started: boolean;
  resolve: (outcome: CompileOutcome) => void;
}

const initialState: CompilerState = {
  isCompiling: false,
  stlBuffer: null,
  compileMs: null,
  failure: null,
};

/**
 * Owns the worker. One compile runs at a time, and only the newest request made meanwhile is
 * kept. The watchdog has to live here: WASM blocks the worker's thread, including its timers.
 */
function createCompiler(kernel: BrowserKernel, update: (change: Partial<CompilerState>) => void) {
  const name = KERNEL_NAME[kernel];
  let worker: Worker | null = null;
  let running: Job | null = null;
  let queued: Job | null = null;
  let lastId = 0;
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  function stopWorker() {
    clearTimeout(watchdog);
    worker?.terminate();
    worker = null;
  }

  function startWorker() {
    const next = createWorker(kernel);
    next.addEventListener("message", (event: MessageEvent<WorkerMessage>) => {
      handleMessage(event.data);
    });
    next.addEventListener("error", (event) => {
      event.preventDefault();
      restart(`The ${name} worker failed: ${event.message || "it could not be loaded."}`);
    });
    return next;
  }

  function armWatchdog(ms: number, message: string) {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => restart(message), ms);
  }

  function run(job: Job) {
    running = job;
    worker ??= startWorker();
    armWatchdog(LOAD_TIMEOUT_MS, `${name} took too long to load. Check your connection.`);
    const { id, scadCode } = job;
    worker.postMessage({ id, scadCode } satisfies CompileRequest);
  }

  /** Publish the finished request's result, unless a newer request has made it outdated. */
  function settle(result: Partial<CompilerState>, outcome: CompileOutcome) {
    clearTimeout(watchdog);
    const finished = running;
    running = null;
    if (queued) {
      const next = queued;
      queued = null;
      run(next);
      finished?.resolve({ status: "superseded" });
    } else {
      update({ ...result, isCompiling: false });
      finished?.resolve(outcome);
    }
  }

  function fail(stderr: string) {
    const failure = { stderr, sourceAtFault: running?.started ?? false };
    settle({ failure }, { status: "failed", ...failure });
  }

  function restart(error: string) {
    stopWorker();
    fail(error);
  }

  function handleMessage(message: WorkerMessage) {
    if (running?.id !== message.id) return;
    if ("started" in message) {
      running.started = true;
      armWatchdog(
        COMPILE_TIMEOUT_MS,
        `Compilation stopped after ${COMPILE_TIMEOUT_MS / 1000} seconds. Try a simpler model.`,
      );
    } else if (message.ok) {
      const { stlBuffer, compileMs } = message;
      settle({ stlBuffer, compileMs, failure: null }, { status: "compiled", stlBuffer });
    } else if (message.crashed) {
      restart(message.stderr);
    } else {
      fail(message.stderr);
    }
  }

  return {
    compile(scadCode: string) {
      return new Promise<CompileOutcome>((resolve) => {
        const job: Job = { id: String(++lastId), scadCode, started: false, resolve };
        update({ isCompiling: true });
        if (running) {
          queued?.resolve({ status: "superseded" });
          queued = job;
        } else {
          run(job);
        }
      });
    },
    dispose() {
      running?.resolve({ status: "superseded" });
      queued?.resolve({ status: "superseded" });
      running = null;
      queued = null;
      stopWorker();
    },
  };
}

/**
 * Compile OpenSCAD or JSCAD source to STL in a background worker. The returned state follows the
 * latest request only, while each `compile` call resolves with its own outcome and never rejects.
 * The kernel is fixed for the life of the component.
 */
export function useOpenScadCompiler(kernel: BrowserKernel = "openscad") {
  const kernelRef = useRef(kernel);
  const [state, setState] = useState(initialState);
  const compilerRef = useRef<ReturnType<typeof createCompiler> | null>(null);
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      compilerRef.current?.dispose();
      compilerRef.current = null;
    };
  }, []);

  const compile = useCallback(async (scadCode: string): Promise<CompileOutcome> => {
    // A late call, such as from a debounce, must not start a worker nobody will stop.
    if (unmountedRef.current) return { status: "superseded" };
    compilerRef.current ??= createCompiler(kernelRef.current, (change) => {
      setState((previous) => ({ ...previous, ...change }));
    });
    return compilerRef.current.compile(scadCode);
  }, []);

  return { compile, ...state };
}
