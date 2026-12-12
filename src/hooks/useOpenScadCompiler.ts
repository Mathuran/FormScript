import { useCallback, useEffect, useRef, useState } from "react";
import type { CompileRequest, WorkerMessage } from "../workers/openscad.worker";

/** How long one compile may run before its worker is killed. */
const COMPILE_TIMEOUT_MS = 15_000;
/** Separate, longer limit for fetching the 10 MB WASM binary, so slow connections can finish. */
const LOAD_TIMEOUT_MS = 60_000;

interface CompilerState {
  isCompiling: boolean;
  /** The last successful result. It stays available while compiling and after a failure. */
  stlBuffer: ArrayBuffer | null;
  compileMs: number | null;
  /** What OpenSCAD printed during the last successful compile, such as warnings and echoes. */
  stderr: string | null;
  /** Why the latest compile failed. Kept until a newer compile finishes. */
  error: string | null;
}

const initialState: CompilerState = {
  isCompiling: false,
  stlBuffer: null,
  compileMs: null,
  stderr: null,
  error: null,
};

/**
 * Owns the worker. One compile runs at a time, and only the newest request made meanwhile is
 * kept. The watchdog has to live here: WASM blocks the worker's thread, including its timers.
 */
function createCompiler(update: (change: Partial<CompilerState>) => void) {
  let worker: Worker | null = null;
  let running: CompileRequest | null = null;
  let queued: CompileRequest | null = null;
  let lastId = 0;
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  function stopWorker() {
    clearTimeout(watchdog);
    worker?.terminate();
    worker = null;
  }

  function startWorker() {
    const next = new Worker(new URL("../workers/openscad.worker.ts", import.meta.url), {
      type: "module",
    });
    next.addEventListener("message", (event: MessageEvent<WorkerMessage>) => {
      handleMessage(event.data);
    });
    next.addEventListener("error", (event) => {
      event.preventDefault();
      restart(`The OpenSCAD worker failed: ${event.message || "it could not be loaded."}`);
    });
    return next;
  }

  function armWatchdog(ms: number, message: string) {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => restart(message), ms);
  }

  function run(request: CompileRequest) {
    running = request;
    worker ??= startWorker();
    armWatchdog(LOAD_TIMEOUT_MS, "OpenSCAD took too long to load. Check your connection.");
    worker.postMessage(request);
  }

  /** Publish the finished request's outcome, unless a newer request has made it outdated. */
  function settle(outcome: Partial<CompilerState>) {
    clearTimeout(watchdog);
    running = null;
    if (queued) {
      const next = queued;
      queued = null;
      run(next);
    } else {
      update({ ...outcome, isCompiling: false });
    }
  }

  function restart(error: string) {
    stopWorker();
    settle({ error });
  }

  function handleMessage(message: WorkerMessage) {
    if (message.id !== running?.id) return;
    if ("started" in message) {
      armWatchdog(
        COMPILE_TIMEOUT_MS,
        `Compilation stopped after ${COMPILE_TIMEOUT_MS / 1000} seconds. Try a simpler model.`,
      );
    } else if (message.ok) {
      const { stlBuffer, compileMs, stderr } = message;
      settle({ stlBuffer, compileMs, stderr, error: null });
    } else if (message.crashed) {
      restart(message.stderr);
    } else {
      settle({ error: message.stderr });
    }
  }

  return {
    compile(scadCode: string) {
      const request = { id: String(++lastId), scadCode };
      update({ isCompiling: true });
      if (running) queued = request;
      else run(request);
    },
    dispose() {
      running = null;
      queued = null;
      stopWorker();
    },
  };
}

/** Compile OpenSCAD source to STL in a background worker. Only the latest request is reported. */
export function useOpenScadCompiler() {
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

  const compile = useCallback((scadCode: string) => {
    // A late call, such as from a debounce, must not start a worker nobody will stop.
    if (unmountedRef.current) return;
    compilerRef.current ??= createCompiler((change) => {
      setState((previous) => ({ ...previous, ...change }));
    });
    compilerRef.current.compile(scadCode);
  }, []);

  return { compile, ...state };
}
