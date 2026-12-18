import { useEffect, useRef, useState } from "react";
import { generateScadFn } from "../server/ai-cad";
import { checkModelVisuallyFn } from "../server/visual-check";
import type { ModelSelection } from "../lib/selection";
import type { GenerateScadInput, GenerateScadResult, GeneratedModel } from "../server/ai-cad";
import type { VisualVerdict } from "../server/visual-check";
import type { CompileOutcome } from "./useOpenScadCompiler";

export const MAX_REPAIRS = 2;
/** How many times a model that compiles goes back to the AI over what the visual check saw. */
export const MAX_REVISIONS = 1;
/** Earlier prompts sent with a visual check, newest kept. */
const MAX_EARLIER_PROMPTS = 10;

/** How the visual check went. "skipped" carries why, such as the AI budget running out. */
export type VisualCheckOutcome =
  ({ status: "checked"; revised: boolean } & VisualVerdict) | { status: "skipped"; reason: string };

export type AiCadStatus =
  | { phase: "idle" }
  | { phase: "generating" }
  | { phase: "compiling" }
  /** `attempt` counts from 1 to `MAX_REPAIRS`. */
  | { phase: "repairing"; attempt: number }
  | { phase: "checking" }
  | { phase: "revising"; issues: Array<string> }
  /** `check` is null when the visual check was turned off. */
  | { phase: "done"; summary: string; check: VisualCheckOutcome | null }
  | { phase: "failed"; message: string };

interface UseAiCadOptions {
  compile: (scadCode: string) => Promise<CompileOutcome>;
  /** Called with each version the AI writes, before it is compiled. */
  onModel: (model: GeneratedModel) => void;
}

interface GenerateRequest {
  prompt: string;
  currentCode: string;
  selections: ReadonlyArray<ModelSelection>;
  /** The prompts behind the model on screen, oldest first. Gives the visual check context. */
  earlierPrompts: ReadonlyArray<string>;
  /** Whether to show pictures of the result to a vision model and fix what it finds. */
  checkVisually: boolean;
}

type CheckResult = { ok: true; verdict: VisualVerdict } | { ok: false; reason: string };

/** Pictures the compiled model and asks the reviewer about it. Never rejects. */
async function checkVisually(
  stlBuffer: ArrayBuffer,
  model: GeneratedModel,
  prompt: string,
  earlierPrompts: ReadonlyArray<string>,
  signal: AbortSignal,
): Promise<CheckResult> {
  try {
    // Loaded here so Three.js stays out of the server bundle.
    const { renderModelViews } = await import("../lib/model-views");
    const pictures = renderModelViews(stlBuffer);
    if (!pictures) return { ok: false, reason: "This browser cannot draw the model." };
    const result = await checkModelVisuallyFn({
      data: {
        prompt,
        earlierPrompts: earlierPrompts.slice(-MAX_EARLIER_PROMPTS),
        scadCode: model.scadCode,
        size: pictures.size,
        views: pictures.views,
      },
      signal,
    });
    return result.ok ? result : { ok: false, reason: result.error };
  } catch {
    return { ok: false, reason: "Could not reach the server." };
  }
}

/**
 * Turns a prompt into a model that compiles: generate, compile in the browser, and if OpenSCAD
 * rejects the code, send it back with the compiler's output up to `MAX_REPAIRS` times. Then,
 * optionally, a vision model compares pictures of the result with the request, and what it finds
 * goes back to the AI up to `MAX_REVISIONS` times. A revision that makes things worse is undone.
 */
export function useAiCad({ compile, onModel }: UseAiCadOptions) {
  const [status, setStatus] = useState<AiCadStatus>({ phase: "idle" });
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  /** Resolves to whether the prompt produced a model that compiles. Never rejects. */
  async function generate({
    prompt,
    currentCode,
    selections,
    earlierPrompts,
    checkVisually: wantsCheck,
  }: GenerateRequest): Promise<boolean> {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const { signal } = controller;

    const fail = (message: string) => {
      setStatus({ phase: "failed", message });
      return false;
    };
    const done = (summary: string, check: VisualCheckOutcome | null) => {
      setStatus({ phase: "done", summary, check });
      return true;
    };
    /** The last model that compiled and its verdict, to fall back on if a revision breaks. */
    let checked: { model: GeneratedModel; verdict: VisualVerdict } | null = null;

    /** Puts the model that was checked back on screen, after a revision that did not compile. */
    async function restoreChecked(fallback: { model: GeneratedModel; verdict: VisualVerdict }) {
      onModel(fallback.model);
      const outcome = await compile(fallback.model.scadCode);
      signal.throwIfAborted();
      if (outcome.status !== "compiled") return fail("Could not restore the checked model.");
      return done(fallback.model.summary, {
        status: "checked",
        revised: false,
        ...fallback.verdict,
      });
    }

    try {
      setStatus({ phase: "generating" });
      let input: GenerateScadInput = {
        mode: "generate",
        prompt,
        currentCode,
        // The triangle indexes only mean something to the 3D view.
        selections: selections.map(({ triangleIds: _, ...payload }) => payload),
      };
      let repairs = 0;
      let revisions = 0;

      for (;;) {
        const result: GenerateScadResult = await generateScadFn({ data: input, signal });
        signal.throwIfAborted();
        if (!result.ok) return checked ? await restoreChecked(checked) : fail(result.error);

        const model: GeneratedModel = result.model;
        onModel(model);
        setStatus({ phase: "compiling" });
        // An empty result counts as a failure too: the worker reports it as one.
        const outcome = await compile(model.scadCode);
        signal.throwIfAborted();

        if (outcome.status === "superseded") {
          setStatus({ phase: "idle" });
          return false;
        }
        if (outcome.status === "failed") {
          if (!outcome.sourceAtFault) return fail(outcome.stderr);
          if (repairs === MAX_REPAIRS) {
            if (checked) return await restoreChecked(checked);
            return fail(
              `This did not produce a working model, even after ${MAX_REPAIRS} automatic fixes. Try rewording it.`,
            );
          }
          repairs++;
          setStatus({ phase: "repairing", attempt: repairs });
          input = { mode: "repair", prompt, failingCode: model.scadCode, stderr: outcome.stderr };
          continue;
        }

        if (!wantsCheck) return done(model.summary, null);
        setStatus({ phase: "checking" });
        const check = await checkVisually(outcome.stlBuffer, model, prompt, earlierPrompts, signal);
        signal.throwIfAborted();
        if (!check.ok) {
          // The model compiled, so a check that could not run does not undo it.
          return done(model.summary, { status: "skipped", reason: check.reason });
        }
        const revised = revisions > 0;
        const { verdict } = check;
        if (verdict.matches || revisions === MAX_REVISIONS) {
          return done(model.summary, { status: "checked", revised, ...verdict });
        }

        checked = { model, verdict };
        revisions++;
        repairs = 0;
        setStatus({ phase: "revising", issues: verdict.issues });
        input = { mode: "revise", prompt, currentCode: model.scadCode, issues: verdict.issues };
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
    status.phase === "generating" ||
    status.phase === "compiling" ||
    status.phase === "repairing" ||
    status.phase === "checking" ||
    status.phase === "revising";
  return { status, isBusy, generate, reset };
}
