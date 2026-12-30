import { useCallback, useEffect, useRef, useState } from "react";
import { previewModel } from "../server/preview";
import type { ViewerPart } from "../lib/viewer";
import type { CompileOutcome } from "./useOpenScadCompiler";

interface ServerCompilerState {
  isCompiling: boolean;
  stlBuffer: ArrayBuffer | null;
  /** The named parts of that mesh. */
  parts: ReadonlyArray<ViewerPart>;
  compileMs: number | null;
  failure: { stderr: string; sourceAtFault: boolean } | null;
  /** True when the viewer has to sign in before the server compiles for them. */
  needsSignIn: boolean;
}

const initialState: ServerCompilerState = {
  isCompiling: false,
  stlBuffer: null,
  parts: [],
  compileMs: null,
  failure: null,
  needsSignIn: false,
};

function decode(base64: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

/**
 * Compiles a saved model's entry file on the server, for kernels the browser cannot run, such as
 * build123d. Same contract as useOpenScadCompiler: one compile at a time, only the newest waiting
 * request is kept, and each call resolves with its own outcome and never rejects.
 */
export function useServerCompiler(ref: string | undefined) {
  const [state, setState] = useState(initialState);
  const runningRef = useRef(false);
  const queuedRef = useRef<{ code: string; resolve: (outcome: CompileOutcome) => void } | null>(
    null,
  );
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      queuedRef.current?.resolve({ status: "superseded" });
      queuedRef.current = null;
    };
  }, []);

  const run = useCallback(
    async (code: string): Promise<CompileOutcome> => {
      if (ref === undefined) {
        const stderr = "Save the model first. It compiles on the server.";
        setState((previous) => ({ ...previous, failure: { stderr, sourceAtFault: false } }));
        return { status: "failed", stderr, sourceAtFault: false };
      }
      runningRef.current = true;
      setState((previous) => ({ ...previous, isCompiling: true }));
      let outcome: CompileOutcome;
      try {
        const result = await previewModel({ data: { ref, code } });
        if (result.ok) {
          const stlBuffer = decode(result.stl);
          outcome = { status: "compiled", stlBuffer };
          if (!unmountedRef.current && queuedRef.current === null) {
            setState((previous) => ({
              ...previous,
              stlBuffer,
              parts: result.parts,
              compileMs: result.compileMs,
              failure: null,
              needsSignIn: false,
            }));
          }
        } else {
          outcome = {
            status: "failed",
            stderr: result.message,
            sourceAtFault: result.sourceAtFault,
          };
          if (!unmountedRef.current && queuedRef.current === null) {
            setState((previous) => ({
              ...previous,
              failure: { stderr: result.message, sourceAtFault: result.sourceAtFault },
              needsSignIn: result.signIn ?? false,
            }));
          }
        }
      } catch {
        const stderr = "Could not reach the server to compile. Check your connection.";
        outcome = { status: "failed", stderr, sourceAtFault: false };
        if (!unmountedRef.current) {
          setState((previous) => ({ ...previous, failure: { stderr, sourceAtFault: false } }));
        }
      }
      runningRef.current = false;
      const next = queuedRef.current;
      queuedRef.current = null;
      if (next && !unmountedRef.current) {
        void run(next.code).then(next.resolve);
      } else if (!unmountedRef.current) {
        setState((previous) => ({ ...previous, isCompiling: false }));
      }
      return outcome;
    },
    [ref],
  );

  const compile = useCallback(
    async (code: string): Promise<CompileOutcome> => {
      if (unmountedRef.current) return { status: "superseded" };
      if (!runningRef.current) return run(code);
      return new Promise<CompileOutcome>((resolve) => {
        queuedRef.current?.resolve({ status: "superseded" });
        queuedRef.current = { code, resolve };
      });
    },
    [run],
  );

  return { compile, ...state };
}
