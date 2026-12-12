import { ClientOnly, Link, useBlocker, useHydrated, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAiCad } from "../hooks/useAiCad";
import { useOpenScadCompiler } from "../hooks/useOpenScadCompiler";
import { parseScadParameters, updateScadParameter } from "../lib/scad-params";
import { MAX_TITLE_LENGTH, copyTitle, forkModel, saveModel } from "../server/models";
import { AppHeader, headerButtonClass } from "./AppHeader";
import { DiscardDialog } from "./DiscardDialog";
import { PromptBar } from "./PromptBar";
import { useErrorToast } from "./toast";
import { Viewport3D } from "./Viewport3D";
import type { GeneratedModel } from "../server/ai-cad";
import type { ScadParameter } from "../lib/scad-params";

const SLIDER_DEBOUNCE_MS = 150;

export interface WorkbenchModel {
  /** Absent until the model is first saved. */
  id?: string;
  title: string;
  scadCode: string;
  promptHistory: Array<string>;
}

export function StudioWorkbench({ model }: { model: WorkbenchModel }) {
  const { id, scadCode: initialCode } = model;
  const [title, setTitle] = useState(model.title);
  // The only source of truth: sliders are read from the code and write back to it. Never shown.
  const [code, setCode] = useState(initialCode);
  /** The prompts that led to the model on screen, oldest first. */
  const [promptHistory, setPromptHistory] = useState(model.promptHistory);
  const [saved, setSaved] = useState(model);
  const parameters = useMemo(() => parseScadParameters(code), [code]);
  const { compile, isCompiling, stlBuffer, compileMs, failure } = useOpenScadCompiler();
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { status, isBusy, generate, reset } = useAiCad({ compile, onModel: showModel });
  const pendingPromptRef = useRef("");
  /** The model as it was before the latest prompt, so the user can go back. */
  const [beforePrompt, setBeforePrompt] = useState<Omit<WorkbenchModel, "id"> | null>(null);
  const navigate = useNavigate();
  const showError = useErrorToast();
  const hydrated = useHydrated();
  const [pending, setPending] = useState<"save" | "fork" | null>(null);

  // What would be lost by leaving. An untouched new model or template is not worth a warning.
  const hasUnsavedChanges =
    title.trim() !== saved.title ||
    code !== saved.scadCode ||
    promptHistory !== saved.promptHistory;
  // A model that has never been saved can always be saved.
  const isDirty = id === undefined || hasUnsavedChanges;
  // Covers links and the back button, and the browser's own prompt covers closing the tab.
  const blocker = useBlocker({
    shouldBlockFn: () => hasUnsavedChanges,
    enableBeforeUnload: () => hasUnsavedChanges,
    withResolver: true,
  });
  const canStore = hydrated && !isBusy && pending === null && title.trim() !== "";

  // Only used once the work on screen is stored, so there is nothing to warn about.
  const openModel = (modelId: string, replace: boolean) =>
    navigate({ to: "/studio/$modelId", params: { modelId }, replace, ignoreBlocker: true });

  async function save() {
    setPending("save");
    const snapshot = { title: title.trim(), scadCode: code, promptHistory };
    try {
      const result = await saveModel({
        data: { ...(id === undefined ? {} : { id }), ...snapshot },
      });
      if (!result.ok) showError(result.error);
      else if (id === undefined) await openModel(result.id, true);
      else setSaved({ id, ...snapshot });
    } catch {
      showError("Could not save your model. Please try again.");
    } finally {
      setPending(null);
    }
  }

  async function fork(modelId: string) {
    setPending("fork");
    try {
      // With unsaved changes, the copy takes what is on screen and the original stays as it was.
      const result = isDirty
        ? await saveModel({
            data: { title: copyTitle(title.trim()), scadCode: code, promptHistory },
          })
        : await forkModel({ data: modelId });
      if (result.ok) await openModel(result.id, false);
      else showError(result.error);
    } catch {
      showError("Could not fork your model. Please try again.");
    } finally {
      setPending(null);
    }
  }

  useEffect(() => {
    void compile(initialCode);
    return () => clearTimeout(debounceRef.current);
  }, [compile, initialCode]);

  function changeParameter(name: string, value: number) {
    const nextCode = updateScadParameter(code, name, value);
    setCode(nextCode);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void compile(nextCode), SLIDER_DEBOUNCE_MS);
  }

  /** Receives every version the AI writes, including ones that turn out not to compile. */
  function showModel(generated: GeneratedModel) {
    clearTimeout(debounceRef.current);
    setTitle(generated.title.slice(0, MAX_TITLE_LENGTH));
    setCode(generated.scadCode);
    setPromptHistory([...promptHistory, pendingPromptRef.current]);
    // Set here, not on submit, so a request that returns nothing keeps the older way back.
    // These are from the render that sent the prompt: the controls are locked until it ends.
    setBeforePrompt({ title, scadCode: code, promptHistory });
  }

  function undoPrompt() {
    if (!beforePrompt) return;
    clearTimeout(debounceRef.current);
    setTitle(beforePrompt.title);
    setCode(beforePrompt.scadCode);
    setPromptHistory(beforePrompt.promptHistory);
    setBeforePrompt(null);
    reset();
    void compile(beforePrompt.scadCode);
  }

  function submitPrompt(prompt: string) {
    pendingPromptRef.current = prompt;
    return generate(prompt, code);
  }

  return (
    <main className="grid h-dvh grid-rows-[auto_auto_minmax(0,1fr)_minmax(0,1fr)] lg:grid-cols-[24rem_minmax(0,1fr)] lg:grid-rows-[auto_auto_minmax(0,1fr)]">
      <AppHeader
        className="lg:col-span-2"
        hasUnsavedChanges={hasUnsavedChanges}
        actions={
          <div className="flex items-center gap-2">
            <p role="status" className="text-xs text-slate-400">
              {isDirty ? "Unsaved changes" : "Saved"}
            </p>
            <button
              type="button"
              onClick={() => void save()}
              disabled={!canStore || !isDirty}
              className="rounded-md bg-sky-600 px-3 py-1.5 text-sm font-medium hover:bg-sky-500 disabled:opacity-50"
            >
              {pending === "save" ? "Saving..." : "Save"}
            </button>
            <button
              type="button"
              onClick={id === undefined ? undefined : () => void fork(id)}
              disabled={!canStore || id === undefined}
              title={id === undefined ? "Save this model before forking it" : "Copy to a new model"}
              className={headerButtonClass}
            >
              {pending === "fork" ? "Forking..." : "Fork"}
            </button>
          </div>
        }
      >
        <Link to="/dashboard" className="text-sm text-slate-400 hover:text-slate-100">
          Dashboard
        </Link>
        <h1 className="sr-only">{title}</h1>
        <input
          aria-label="Model title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          readOnly={!hydrated || isBusy}
          maxLength={MAX_TITLE_LENGTH}
          className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 py-1 font-semibold outline-none hover:border-slate-700 focus:border-sky-500"
        />
      </AppHeader>

      {blocker.status === "blocked" && (
        <DiscardDialog
          title="Leave without saving?"
          confirmLabel="Discard and leave"
          onConfirm={blocker.proceed}
          onCancel={blocker.reset}
        />
      )}

      <PromptBar
        status={status}
        isBusy={isBusy}
        onSubmit={submitPrompt}
        onCancel={reset}
        onUndo={beforePrompt ? undoPrompt : null}
      />

      <section
        aria-label="Parameters"
        className="order-last min-h-0 overflow-y-auto border-t border-slate-800 p-4 lg:order-none lg:border-t-0 lg:border-r"
      >
        {failure && !isBusy && (
          <p role="alert" className="mb-4 text-sm text-red-400">
            {failure.sourceAtFault ? (
              "These settings do not make a valid model, so the view shows the last one that worked."
            ) : (
              <>
                {failure.stderr}{" "}
                <button type="button" onClick={() => void compile(code)} className="underline">
                  Try again
                </button>
              </>
            )}
          </p>
        )}
        <ParameterSliders parameters={parameters} disabled={isBusy} onChange={changeParameter} />
      </section>

      <section aria-label="Preview" className="min-h-0">
        {/* Three.js needs a browser, and this also keeps it out of the server bundle. */}
        <ClientOnly>
          <Viewport3D stlBuffer={stlBuffer} compileMs={compileMs} isCompiling={isCompiling} />
        </ClientOnly>
      </section>
    </main>
  );
}

interface ParameterSlidersProps {
  parameters: Array<ScadParameter>;
  disabled: boolean;
  onChange: (name: string, value: number) => void;
}

function ParameterSliders({ parameters, disabled, onChange }: ParameterSlidersProps) {
  if (parameters.length === 0) {
    return (
      <p className="text-sm text-slate-400">
        This model has no adjustable dimensions. Ask for some above, like &ldquo;make the width
        adjustable&rdquo;.
      </p>
    );
  }
  return (
    <ul className="space-y-5">
      {parameters.map(({ name, value, min, max, step }) => (
        <li key={name}>
          <label className="block text-sm">
            <span className="flex justify-between gap-4 font-mono">
              <span className="truncate">{name}</span>
              <span className="text-sky-400 tabular-nums">{value}</span>
            </span>
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              value={value}
              disabled={disabled}
              onChange={(event) => onChange(name, event.target.valueAsNumber)}
              className="mt-2 w-full accent-sky-500 disabled:opacity-60"
            />
          </label>
          <div
            aria-hidden="true"
            className="flex justify-between text-xs text-slate-400 tabular-nums"
          >
            <span>{min}</span>
            <span>{max}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}
