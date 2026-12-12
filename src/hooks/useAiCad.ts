import { useEffect, useRef, useState } from "react";
import { generateScadFn } from "../server/ai-cad";
import type { ModelSelection } from "../lib/selection";
import type { GenerateScadInput, GenerateScadResult, GeneratedModel } from "../server/ai-cad";
import type { CompileOutcome } from "./useOpenScadCompiler";

export const MAX_REPAIRS = 2;

export type AiCadStatus =
  | { phase: "idle" }
  | { phase: "generating" }
  | { phase: "compiling" }
  /** `attempt` counts from 1 to `MAX_REPAIRS`. */
  | { phase: "repairing"; attempt: number }
  | { phase: "done"; summary: string }
  | { phase: "failed"; message: string };

interface UseAiCadOptions {
  compile: (scadCode: string) => Promise<CompileOutcome>;
  /** Called with each version the AI writes, before it is compiled. */
  onModel: (model: GeneratedModel) => void;
}

/**
 * Turns a prompt into a model that compiles: generate, compile in the browser, and if OpenSCAD
 * rejects the code, send it back with the compiler's output up to `MAX_REPAIRS` times.
 */
export function useAiCad({ compile, onModel }: UseAiCadOptions) {
  const [status, setStatus] = useState<AiCadStatus>({ phase: "idle" });
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  /** Resolves to whether the prompt produced a model that compiles. Never rejects. */
  async function generate(
    prompt: string,
    currentCode: string,
    selections: ReadonlyArray<ModelSelection>,
  ): Promise<boolean> {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const { signal } = controller;

    const fail = (message: string) => {
      setStatus({ phase: "failed", message });
      return false;
    };

    try {
      setStatus({ phase: "generating" });
      let input: GenerateScadInput = {
        mode: "generate",
        prompt,
        currentCode,
        // The triangle indexes only mean something to the 3D view.
        selections: selections.map(({ triangleIds: _, ...payload }) => payload),
      };

      for (let repairs = 0; ; repairs++) {
        const result: GenerateScadResult = await generateScadFn({ data: input, signal });
        signal.throwIfAborted();
        if (!result.ok) return fail(result.error);

        const model: GeneratedModel = result.model;
        onModel(model);
        setStatus({ phase: "compiling" });
        // An empty result counts as a failure too: the worker reports it as one.
        const outcome = await compile(model.scadCode);
        signal.throwIfAborted();

        if (outcome.status === "compiled") {
          setStatus({ phase: "done", summary: model.summary });
          return true;
        }
        if (outcome.status === "superseded") {
          setStatus({ phase: "idle" });
          return false;
        }
        if (!outcome.sourceAtFault) return fail(outcome.stderr);
        if (repairs === MAX_REPAIRS) {
          return fail(
            `This did not produce a working model, even after ${MAX_REPAIRS} automatic fixes. Try rewording it.`,
          );
        }

        setStatus({ phase: "repairing", attempt: repairs + 1 });
        input = {
          mode: "repair",
          prompt,
          failingCode: model.scadCode,
          stderr: outcome.stderr,
        };
      }
    } catch {
      return signal.aborted ? false : fail("Could not reach the server. Please try again.");
    }
  }

  /** Stops waiting and clears the status. The latest version the AI wrote stays in place. */
  function reset() {
    controllerRef.current?.abort();
    setStatus({ phase: "idle" });
  }

  const isBusy =
    status.phase === "generating" || status.phase === "compiling" || status.phase === "repairing";
  return { status, isBusy, generate, reset };
}
