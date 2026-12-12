import { useHydrated } from "@tanstack/react-router";
import { useState } from "react";
import { MAX_REPAIRS } from "../hooks/useAiCad";
import { MAX_PROMPT_LENGTH } from "../server/ai-cad";
import type { FormEvent, KeyboardEvent } from "react";
import type { AiCadStatus } from "../hooks/useAiCad";

interface PromptBarProps {
  status: AiCadStatus;
  isBusy: boolean;
  /** Resolves to whether the prompt worked. The text is kept if it did not. */
  onSubmit: (prompt: string) => Promise<boolean>;
  onCancel: () => void;
  /** Null when there is nothing to go back to. */
  onUndo: (() => void) | null;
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

export function PromptBar({ status, isBusy, onSubmit, onCancel, onUndo }: PromptBarProps) {
  // Submitting before hydration would be a native form post, so hold the button until then.
  const hydrated = useHydrated();
  const [prompt, setPrompt] = useState("");

  async function submit() {
    const request = prompt.trim();
    if (!request || isBusy) return;
    if (await onSubmit(request)) setPrompt("");
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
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
      className="space-y-2 border-b border-slate-800 px-4 py-3 lg:col-span-2"
    >
      <div className="flex items-end gap-3">
        <textarea
          aria-label="Prompt"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={handleKeyDown}
          readOnly={isBusy}
          maxLength={MAX_PROMPT_LENGTH}
          rows={1}
          placeholder="Describe a new model, or a change to this one"
          className="field-sizing-content max-h-32 min-w-0 flex-1 resize-none rounded-md border border-slate-700 bg-slate-900 px-3 py-2 outline-none read-only:text-slate-400 focus:border-sky-500"
        />
        {isBusy ? (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-slate-700 px-3 py-2 hover:bg-slate-900"
          >
            Cancel
          </button>
        ) : (
          <button
            type="submit"
            disabled={!hydrated || !prompt.trim()}
            className="rounded-md bg-sky-600 px-3 py-2 font-medium hover:bg-sky-500 disabled:opacity-60"
          >
            Generate
          </button>
        )}
      </div>
      <div className="flex items-baseline gap-3 text-sm empty:hidden">
        <p role="status" className="text-slate-400 empty:hidden">
          {describeProgress(status)}
        </p>
        <p role="alert" className="text-red-400 empty:hidden">
          {status.phase === "failed" && status.message}
        </p>
        {onUndo && !isBusy && (
          <button type="button" onClick={onUndo} className="shrink-0 text-sky-400 underline">
            Undo AI change
          </button>
        )}
      </div>
    </form>
  );
}
