import { useHydrated } from "@tanstack/react-router";
import { useState } from "react";
import { MAX_REPAIRS } from "../hooks/useAiCad";
import { MAX_PROMPT_LENGTH } from "../server/ai-cad";
import { Tooltip } from "./Tooltip";
import type { KeyboardEvent, RefObject, SubmitEvent } from "react";
import type { AiCadStatus } from "../hooks/useAiCad";

interface PromptBarProps {
  status: AiCadStatus;
  isBusy: boolean;
  /** Resolves to whether the prompt worked. The text is kept if it did not. */
  onSubmit: (prompt: string) => Promise<boolean>;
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
    case "done":
      return status.summary;
    default:
      return null;
  }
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

  async function submit() {
    const request = prompt.trim();
    if (!request || isBusy) return;
    if (await onSubmit(request)) setPrompt("");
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
    </form>
  );
}
