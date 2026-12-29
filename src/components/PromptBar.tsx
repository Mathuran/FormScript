import { useHydrated } from "@tanstack/react-router";
import { useState } from "react";
import { MAX_REPAIRS } from "../hooks/useAiCad";
import { MAX_PROMPT_LENGTH } from "../server/ai-cad";
import { Tooltip } from "./Tooltip";
import type { KeyboardEvent, RefObject, SubmitEvent } from "react";
import type { AiCadStatus, VisualCheckOutcome } from "../hooks/useAiCad";

interface PromptBarProps {
  status: AiCadStatus;
  isBusy: boolean;
  /** Resolves to whether the prompt worked. The text is kept if it did not. */
  onSubmit: (prompt: string, checkVisually: boolean) => Promise<boolean>;
  onCancel: () => void;
  /** Null when there is nothing to go back to. */
  onUndo: (() => void) | null;
  /** The numbers of the parts marked in the 3D view, which go along with the prompt. */
  selectionIds: Array<number>;
  onRemoveSelection: (id: number) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

function describeProgress(status: AiCadStatus) {
  switch (status.phase) {
    case "generating":
      return "Generating OpenSCAD...";
    case "compiling":
      return "Compiling in WASM...";
    case "repairing":
      return `Auto-fixing compiler error (${status.attempt}/${MAX_REPAIRS})...`;
    case "checking":
      return "Checking pictures of the model against your request...";
    case "revising":
      return `Fixing what the visual check found: ${status.issues.join(" ")}`;
    case "done":
      return status.summary;
    default:
      return null;
  }
}

/** The visual check's verdict, as one line under the summary. */
function VisualCheckNote({ check }: { check: VisualCheckOutcome }) {
  if (check.status === "skipped") {
    return <p className="text-muted">Visual check skipped: {check.reason}</p>;
  }
  if (check.matches) {
    return (
      <p className="text-muted">
        <span className="font-semibold">
          {check.revised ? "Fixed after the visual check." : "Visual check passed."}
        </span>{" "}
        {check.note}
      </p>
    );
  }
  return (
    <div className="alert">
      <p className="font-semibold">
        {check.revised
          ? "The visual check still sees a problem:"
          : "The visual check sees a problem:"}{" "}
        {check.note}
      </p>
      <ul className="list-disc pl-5">
        {check.issues.map((issue) => (
          <li key={issue}>{issue}</li>
        ))}
      </ul>
    </div>
  );
}

export function PromptBar({
  status,
  isBusy,
  onSubmit,
  onCancel,
  onUndo,
  selectionIds,
  onRemoveSelection,
  inputRef,
}: PromptBarProps) {
  // Submitting before hydration would be a native form post, so hold the button until then.
  const hydrated = useHydrated();
  const [prompt, setPrompt] = useState("");
  const [checkVisually, setCheckVisually] = useState(true);

  async function submit() {
    const request = prompt.trim();
    if (!request || isBusy) return;
    if (await onSubmit(request, checkVisually)) setPrompt("");
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Shift+Enter adds a line. Enter while composing only accepts the IME's suggestion.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void submit();
  }

  return (
    <form
      method="post"
      onSubmit={handleSubmit}
      aria-label="Describe a model"
      className="studio-prompt bg-surface border-line space-y-2 border-b px-4 py-3"
    >
      <div className="flex flex-wrap items-end gap-3">
        {selectionIds.length > 0 && (
          <ul aria-label="Selected parts" className="flex gap-2">
            {selectionIds.map((id) => (
              <li key={id} className="chip">
                <span className="sr-only">Part </span>
                {id}
                {!isBusy && (
                  <button
                    type="button"
                    aria-label={`Remove part ${id}`}
                    onClick={() => onRemoveSelection(id)}
                  >
                    ✕
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={inputRef}
          aria-label="Prompt"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={handleKeyDown}
          readOnly={isBusy}
          maxLength={MAX_PROMPT_LENGTH}
          rows={1}
          placeholder={
            selectionIds.length > 0
              ? "Describe the change to the selected part"
              : "Describe a new model, or a change to this one"
          }
          className="field read-only:text-muted field-sizing-content max-h-32 min-h-10 min-w-0 flex-[1_1_12rem] resize-none"
        />
        <Tooltip
          label="Show pictures of the result to a vision model, and fix what it finds"
          align="end"
          side="bottom"
        >
          {(describedBy) => (
            <label className="label flex min-h-10 shrink-0 items-center gap-2">
              <input
                type="checkbox"
                checked={checkVisually}
                onChange={(event) => setCheckVisually(event.target.checked)}
                disabled={isBusy}
                aria-describedby={describedBy}
              />
              Visual check
            </label>
          )}
        </Tooltip>
        {isBusy ? (
          <button type="button" onClick={onCancel} className="btn btn-lg">
            Cancel
          </button>
        ) : (
          <Tooltip
            label="Shift+Enter for a new line. Generate:"
            shortcut="Enter"
            align="end"
            side="bottom"
          >
            {(describedBy) => (
              <button
                type="submit"
                disabled={!hydrated || !prompt.trim()}
                aria-describedby={describedBy}
                className="btn btn-primary"
              >
                Generate
              </button>
            )}
          </Tooltip>
        )}
      </div>
      <div className="flex items-baseline gap-3 text-sm empty:hidden">
        <p role="status" className="text-muted empty:hidden">
          {describeProgress(status)}
        </p>
        <p role="alert" className="alert">
          {status.phase === "failed" && status.message}
        </p>
        {onUndo && !isBusy && (
          <button type="button" onClick={onUndo} className="link shrink-0">
            Undo AI change
          </button>
        )}
      </div>
      {status.phase === "done" && status.check && (
        <div className="text-sm">
          <VisualCheckNote check={status.check} />
        </div>
      )}
    </form>
  );
}
