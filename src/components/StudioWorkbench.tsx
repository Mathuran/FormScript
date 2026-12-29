import { ClientOnly, Link, useBlocker, useHydrated, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAiCad } from "../hooks/useAiCad";
import { useModelLive } from "../hooks/useModelLive";
import { useOpenScadCompiler } from "../hooks/useOpenScadCompiler";
import { useServerCompiler } from "../hooks/useServerCompiler";
import { LANGUAGE_INFO, compilesInBrowser } from "../lib/kernel";
import { parseParameters, updateParameter } from "../lib/parameters";
import { MAX_SELECTIONS } from "../lib/selection";
import {
  MAX_TITLE_LENGTH,
  copyTitle,
  exportStep,
  forkModel,
  restoreVersion,
  saveModel,
} from "../server/models";
import { DEFAULT_LICENSE } from "../lib/sharing";
import { AppHeader, headerButtonClass } from "./AppHeader";
import { DiscardDialog } from "./DiscardDialog";
import { VersionHistory } from "./VersionHistory";
import { ParameterSliders } from "./ParameterSliders";
import { PrintCheck } from "./PrintCheck";
import { PromptBar } from "./PromptBar";
import { ServerCheckAlert, ServerCheckStatus } from "./ServerCheck";
import { ShareSettings } from "./ShareSettings";
import { useErrorToast } from "./toast";
import { Viewport3D } from "./Viewport3D";
import type { KernelLanguage } from "../lib/kernel";
import type { ModelSelection } from "../lib/selection";
import type { License, Visibility } from "../lib/sharing";
import type { GeneratedModel } from "../server/ai-cad";
import type { LiveMessage, ModelCheck, VersionSummary } from "../lib/workspace";
import type { NewSelection } from "./Viewport3D";

const SLIDER_DEBOUNCE_MS = 150;

const NO_SELECTIONS: Array<ModelSelection> = [];
const NO_TRIANGLES: ReadonlyArray<number> = [];

export interface WorkbenchModel {
  /** Absent until the model is first saved. */
  id?: string;
  title: string;
  scadCode: string;
  /** OpenSCAD and JSCAD compile in the browser; build123d on the server. */
  language?: KernelLanguage;
  promptHistory: Array<string>;
  /** The newest version, with its server check. Absent for a model not saved yet. */
  version?: VersionSummary | null;
  /** The newest versions, newest first. */
  history?: Array<VersionSummary>;
  /** More than one file means an agent split the model; the Studio edits the entry file. */
  fileCount?: number;
  entryFile?: string;
  visibility?: Visibility;
  license?: License;
  shareUrl?: string | null;
  /** The model this one was forked from, with its share slug if the user may still open it. */
  forkedFrom?: { title: string; shareSlug: string | null; id: string } | null;
}

/** A version someone else saved while this tab had unsaved changes. */
interface IncomingVersion {
  version: VersionSummary;
  entrySource: string;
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
  const language = model.language ?? "openscad";
  const inBrowser = compilesInBrowser(language);
  // The AI prompt writes OpenSCAD, so other kernels are edited by agents or the CLI.
  const hasPrompt = language === "openscad";
  const parameters = useMemo(() => parseParameters(code, language), [code, language]);
  const browserCompiler = useOpenScadCompiler(language === "jscad" ? "jscad" : "openscad");
  const serverCompiler = useServerCompiler(id);
  const { compile, isCompiling, stlBuffer, compileMs, failure } = inBrowser
    ? browserCompiler
    : serverCompiler;
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { status, isBusy, generate, reset } = useAiCad({ compile, onModel: showModel });
  const pendingPromptRef = useRef("");
  /** The model as it was before the latest prompt, so the user can go back. */
  const [beforePrompt, setBeforePrompt] = useState<Omit<WorkbenchModel, "id"> | null>(null);
  /** The marked parts, with the compiled model they were marked on: they fit no other. */
  const [marked, setMarked] = useState({ on: stlBuffer, selections: NO_SELECTIONS });
  const selections = marked.on === stlBuffer ? marked.selections : NO_SELECTIONS;
  /** What the print check points out, with the compiled model it was found on. */
  const [flagged, setFlagged] = useState({ on: stlBuffer, triangleIds: NO_TRIANGLES });
  const promptInputRef = useRef<HTMLTextAreaElement>(null);
  const navigate = useNavigate();
  const showError = useErrorToast();
  const hydrated = useHydrated();
  const [pending, setPending] = useState<"save" | "fork" | "step" | null>(null);
  const [serverCheck, setServerCheck] = useState<ServerCheckState>(model.version?.check ?? null);
  const [history, setHistory] = useState(model.history ?? []);
  /** The newest version this tab has seen, so older or repeated news is ignored. */
  const knownVersionRef = useRef(model.version?.number ?? 0);
  const [knownVersion, setKnownVersion] = useState(knownVersionRef.current);
  /** The version the code on screen builds on. A save is refused if the model has moved past it. */
  const baseVersionRef = useRef(knownVersionRef.current);
  function markKnown(number: number) {
    knownVersionRef.current = number;
    setKnownVersion(number);
  }
  const [incoming, setIncoming] = useState<IncomingVersion | null>(null);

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
    const snapshot = { title: title.trim(), scadCode: code, language, promptHistory };
    try {
      const result = await saveModel({
        data: {
          ...(id === undefined ? {} : { id, baseVersion: baseVersionRef.current }),
          ...snapshot,
        },
      });
      if (!result.ok) showError(result.error);
      else if (id === undefined) await openModel(result.id, true);
      else {
        setSaved({ id, ...snapshot });
        baseVersionRef.current = result.version;
        // News of this save may have come first, looking like someone else's.
        setIncoming((current) =>
          current && current.version.number <= result.version ? null : current,
        );
        if (result.version > knownVersionRef.current) {
          markKnown(result.version);
          // The server compiles the new version; its result arrives on the live channel.
          setServerCheck({ status: "checking" });
        }
      }
    } catch {
      showError("Could not save your model. Please try again.");
    } finally {
      setPending(null);
    }
  }

  useModelLive(id, handleLive);

  function handleLive(message: LiveMessage) {
    switch (message.type) {
      case "hello":
        if (message.head) {
          if (message.head.number > knownVersionRef.current && message.entrySource !== null) {
            receiveVersion(message.head, message.entrySource);
          } else if (message.head.number === knownVersionRef.current && message.head.check) {
            setServerCheck(message.head.check);
          }
        }
        return;
      case "version":
        setHistory((current) => [
          message.version,
          ...current.filter((version) => version.number !== message.version.number),
        ]);
        if (message.version.number > knownVersionRef.current) {
          receiveVersion(message.version, message.entrySource);
        }
        return;
      case "check":
        setHistory((current) =>
          current.map((version) =>
            version.number === message.number && message.check.status !== "skipped"
              ? { ...version, check: message.check }
              : version,
          ),
        );
        if (message.number === knownVersionRef.current) setServerCheck(message.check);
    }
  }

  /** A version made elsewhere, such as by an agent or in another tab. */
  function receiveVersion(version: VersionSummary, entrySource: string) {
    markKnown(version.number);
    setServerCheck(version.check ?? { status: "checking" });
    // This tab's own save, or a change that leaves the code as it is on screen.
    if (entrySource === code) {
      baseVersionRef.current = version.number;
      setSaved((current) => ({ ...current, scadCode: entrySource }));
      return;
    }
    if (hasUnsavedChanges || isBusy) setIncoming({ version, entrySource });
    else loadVersion(version.number, entrySource);
  }

  /** Replaces the code on screen with a saved version's, discarding unsaved changes. */
  function loadVersion(number: number, entrySource: string) {
    baseVersionRef.current = number;
    clearTimeout(debounceRef.current);
    setCode(entrySource);
    setSaved((current) => ({ ...current, title: title.trim(), scadCode: entrySource }));
    setBeforePrompt(null);
    setMarked({ on: null, selections: NO_SELECTIONS });
    setIncoming(null);
    void compile(entrySource);
  }

  /** Keeps the code on screen, to be saved over a version the user has been told about. */
  function keepMine(number: number) {
    baseVersionRef.current = number;
    setIncoming(null);
  }

  async function restore(number: number) {
    if (id === undefined) return;
    try {
      const result = await restoreVersion({ data: { modelId: id, number } });
      // The restored code arrives on the live channel, like any other new version.
      if (!result.ok) showError(result.error);
    } catch {
      showError("Could not restore that version. Please try again.");
    }
  }

  async function downloadStep(modelId: string) {
    setPending("step");
    try {
      const result = await exportStep({ data: modelId });
      // The link answers with a download, so the Studio stays open.
      if (result.ok) window.location.assign(result.url);
      else showError(result.error);
    } catch {
      showError("Could not export a STEP file. Please try again.");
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
            data: { title: copyTitle(title.trim()), scadCode: code, language, promptHistory },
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
    const nextCode = updateParameter(code, language, name, value);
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

  function submitPrompt(prompt: string, checkVisually: boolean) {
    pendingPromptRef.current = prompt;
    return generate({
      prompt,
      currentCode: code,
      selections,
      earlierPrompts: promptHistory,
      checkVisually,
    });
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
            <p role="status" className="label max-sm:sr-only">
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

      {incoming && (
        <div role="status" className="studio-notice flex items-center gap-3 px-4 py-2">
          <p className="text-sm">
            {incoming.version.author.label} saved version {incoming.version.number}
            {incoming.version.message ? `: ${incoming.version.message}` : ""}.
          </p>
          <button
            type="button"
            className="btn"
            onClick={() => loadVersion(incoming.version.number, incoming.entrySource)}
            disabled={isBusy}
          >
            Load it and discard my changes
          </button>
          <button
            type="button"
            className="link text-sm"
            onClick={() => keepMine(incoming.version.number)}
          >
            Keep mine
          </button>
        </div>
      )}

      {hasPrompt ? (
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
      ) : (
        <div className="studio-notice flex flex-wrap items-center gap-3 px-4 py-2">
          <p className="text-sm">
            A {LANGUAGE_INFO[language].name} model.{" "}
            {inBrowser
              ? "It compiles in your browser, and the server checks each saved version."
              : "It compiles on the server, so slider changes take a few seconds."}{" "}
            Edit its code from an agent over MCP or with the formscript CLI.
          </p>
          {id !== undefined && language === "build123d" && (
            <button
              type="button"
              className="btn"
              onClick={() => void downloadStep(id)}
              disabled={!canStore || isDirty}
              title={isDirty ? "Save first: STEP is made from the saved version" : undefined}
            >
              {pending === "step" ? "Exporting..." : "Download .STEP"}
            </button>
          )}
        </div>
      )}

      <section aria-label="Preview" className="studio-viewport">
        {/* Three.js needs a browser, and this also keeps it out of the server bundle. */}
        <ClientOnly>
          <Viewport3D
            stlBuffer={stlBuffer}
            compileMs={compileMs}
            isCompiling={isCompiling}
            title={title}
            highlight={flagged.on === stlBuffer ? flagged.triangleIds : NO_TRIANGLES}
            {...(hasPrompt && {
              selecting: {
                selections,
                onSelect: addSelection,
                blockedReason: whySelectingIsBlocked(),
              },
            })}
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
        <PrintCheck
          stlBuffer={stlBuffer}
          onPointOut={(triangleIds) => setFlagged({ on: stlBuffer, triangleIds })}
        />
        {id !== undefined && (
          <details className="accordion">
            <summary>
              <h2 className="label">Share</h2>
            </summary>
            <div className="accordion-body">
              <ShareSettings
                modelId={id}
                visibility={model.visibility ?? "private"}
                license={model.license ?? DEFAULT_LICENSE}
                shareUrl={model.shareUrl ?? null}
              />
              {model.forkedFrom && (
                <p className="text-muted mt-3 text-sm">
                  Forked from{" "}
                  {model.forkedFrom.shareSlug ? (
                    <Link
                      to="/m/$slug"
                      params={{ slug: model.forkedFrom.shareSlug }}
                      className="link"
                    >
                      {model.forkedFrom.title}
                    </Link>
                  ) : (
                    <Link
                      to="/studio/$modelId"
                      params={{ modelId: model.forkedFrom.id }}
                      className="link"
                    >
                      {model.forkedFrom.title}
                    </Link>
                  )}
                </p>
              )}
            </div>
          </details>
        )}
        {id !== undefined && (
          <details className="accordion">
            <summary>
              <h2 className="label">History</h2>
            </summary>
            <div className="accordion-body">
              {(model.fileCount ?? 1) > 1 && (
                <p className="text-muted mb-3 text-sm">
                  This model has {model.fileCount} files. The Studio edits {model.entryFile}.
                </p>
              )}
              <VersionHistory
                versions={history}
                current={knownVersion}
                onRestore={restore}
                restoreBlockedReason={
                  hasUnsavedChanges
                    ? "Save or discard your changes first"
                    : isBusy
                      ? "Wait for the AI to finish"
                      : null
                }
              />
            </div>
          </details>
        )}
      </section>
    </main>
  );
}
