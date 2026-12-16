import { ClientOnly, Link, useBlocker, useHydrated, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAiCad } from "../hooks/useAiCad";
import { useOpenScadCompiler } from "../hooks/useOpenScadCompiler";
import { parseScadParameters, updateScadParameter } from "../lib/scad-params";
import { MAX_SELECTIONS } from "../lib/selection";
import { checkModel } from "../server/model-check";
import { MAX_TITLE_LENGTH, copyTitle, forkModel, saveModel } from "../server/models";
import { AppHeader, headerButtonClass } from "./AppHeader";
import { DiscardDialog } from "./DiscardDialog";
import { ParameterSliders } from "./ParameterSliders";
import { PromptBar } from "./PromptBar";
import { ServerCheckAlert, ServerCheckStatus } from "./ServerCheck";
import { useErrorToast } from "./toast";
import { Viewport3D } from "./Viewport3D";
import type { ModelSelection } from "../lib/selection";
import type { GeneratedModel } from "../server/ai-cad";
import type { ModelCheck } from "../server/model-check";
import type { NewSelection } from "./Viewport3D";

const SLIDER_DEBOUNCE_MS = 150;

const NO_SELECTIONS: Array<ModelSelection> = [];

export interface WorkbenchModel {
  /** Absent until the model is first saved. */
  id?: string;
  title: string;
  scadCode: string;
  promptHistory: Array<string>;
  /** The last server compile of the saved code, if there is one. */
  check?: ModelCheck | null;
}

/** "checking" while a server compile of the saved code runs. */
export type ServerCheckState = ModelCheck | { status: "checking" } | null;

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
  /** The marked parts, with the compiled model they were marked on: they fit no other. */
  const [marked, setMarked] = useState({ on: stlBuffer, selections: NO_SELECTIONS });
  const selections = marked.on === stlBuffer ? marked.selections : NO_SELECTIONS;
  const promptInputRef = useRef<HTMLTextAreaElement>(null);
  const navigate = useNavigate();
  const showError = useErrorToast();
  const hydrated = useHydrated();
  const [pending, setPending] = useState<"save" | "fork" | null>(null);
  const [serverCheck, setServerCheck] = useState<ServerCheckState>(model.check ?? null);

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
      else if (id === undefined) {
        // Recorded with the model, so the page it opens next shows the outcome.
        await checkModel({ data: result.id }).catch(() => null);
        await openModel(result.id, true);
      } else {
        setSaved({ id, ...snapshot });
        if (snapshot.scadCode !== saved.scadCode || serverCheck === null) {
          await runServerCheck(id);
        }
      }
    } catch {
      showError("Could not save your model. Please try again.");
    } finally {
      setPending(null);
    }
  }

  /** Compiles the saved code on the server, so its result does not rest on this browser alone. */
  async function runServerCheck(modelId: string) {
    setServerCheck({ status: "checking" });
    try {
      setServerCheck(await checkModel({ data: modelId }));
    } catch {
      setServerCheck({ status: "skipped", message: "Could not reach the server check." });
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
    setMarked({ on: null, selections: NO_SELECTIONS });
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
    return generate(prompt, code, selections);
  }

  function addSelection(selection: NewSelection) {
    const used = new Set(selections.map(({ id: usedId }) => usedId));
    let next = 1;
    while (used.has(next)) next++;
    setMarked({ on: stlBuffer, selections: [...selections, { ...selection, id: next }] });
    promptInputRef.current?.focus();
  }

  function removeSelection(selectionId: number) {
    const rest = selections.filter((selection) => selection.id !== selectionId);
    setMarked({ on: stlBuffer, selections: rest });
    promptInputRef.current?.focus();
  }

  function whySelectingIsBlocked() {
    if (isBusy) return "Wait for the AI to finish";
    if (isCompiling || !stlBuffer) return "Wait for the model to compile";
    if (selections.length >= MAX_SELECTIONS) return `Up to ${MAX_SELECTIONS} parts at a time`;
    return null;
  }

  return (
    <main className="studio">
      <AppHeader
        className="studio-header"
        hasUnsavedChanges={hasUnsavedChanges}
        actions={
          <div className="flex items-center gap-2">
            <p role="status" className="label">
              {isDirty ? "Unsaved changes" : "Saved"}
            </p>
            {!isDirty && <ServerCheckStatus check={serverCheck} />}
            <button
              type="button"
              onClick={() => void save()}
              disabled={!canStore || !isDirty}
              className="btn btn-primary"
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
        <Link to="/dashboard" className="link text-sm">
          Dashboard
        </Link>
        <h1 className="sr-only">{title}</h1>
        <input
          aria-label="Model title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          readOnly={!hydrated || isBusy}
          maxLength={MAX_TITLE_LENGTH}
          className="field min-w-32 flex-1 font-semibold"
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
        selectionIds={selections.map((selection) => selection.id)}
        onRemoveSelection={removeSelection}
        inputRef={promptInputRef}
      />

      <section aria-label="Preview" className="studio-viewport">
        {/* Three.js needs a browser, and this also keeps it out of the server bundle. */}
        <ClientOnly>
          <Viewport3D
            stlBuffer={stlBuffer}
            compileMs={compileMs}
            isCompiling={isCompiling}
            selecting={{
              selections,
              onSelect: addSelection,
              blockedReason: whySelectingIsBlocked(),
            }}
          />
        </ClientOnly>
      </section>

      <section aria-label="Parameters" className="studio-inspector bg-surface paper">
        <details open className="accordion">
          <summary>
            <h2 className="label">Parameters</h2>
          </summary>
          <div className="accordion-body">
            {!isDirty && <ServerCheckAlert check={serverCheck} />}
            {failure && !isBusy && (
              <p role="alert" className="alert mb-4">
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
            <ParameterSliders
              parameters={parameters}
              disabled={isBusy}
              onChange={changeParameter}
            />
          </div>
        </details>
      </section>
    </main>
  );
}
