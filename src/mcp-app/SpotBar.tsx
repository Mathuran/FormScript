import { useEffect, useRef } from "react";
import type { KeyboardEvent, SubmitEvent } from "react";

const MAX_REQUEST_LENGTH = 2_000;

interface SpotBarProps {
  /** The numbers of the marked spots. */
  ids: ReadonlyArray<number>;
  request: string;
  sending: boolean;
  onChange: (request: string) => void;
  onRemove: (id: number) => void;
  onSend: () => void;
}

/** Under the model once a spot is marked: what to change there, sent to the chat. */
export function SpotBar({ ids, request, sending, onChange, onRemove, onSend }: SpotBarProps) {
  const input = useRef<HTMLTextAreaElement>(null);

  // Ready to type after each mark. Not on touch screens, where the keyboard would cover the model.
  useEffect(() => {
    if (window.matchMedia("(pointer: fine)").matches) input.current?.focus();
  }, [ids.length]);

  function submit() {
    if (request.trim() && !sending) onSend();
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    submit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Shift+Enter adds a line. Enter while composing only accepts the IME's suggestion.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  return (
    <form
      onSubmit={handleSubmit}
      aria-label="Ask for a change to the marked spots"
      className="border-line flex flex-wrap items-end gap-2 border-t p-2"
    >
      <ul aria-label="Marked spots" className="flex gap-2">
        {ids.map((id) => (
          <li key={id} className="chip">
            <span className="sr-only">Spot </span>
            {id}
            <button
              type="button"
              aria-label={`Remove spot ${id}`}
              disabled={sending}
              onClick={() => onRemove(id)}
            >
              ✕
            </button>
          </li>
        ))}
      </ul>
      <textarea
        ref={input}
        aria-label="What to change"
        placeholder={
          ids.length > 1 ? "What should change at these spots?" : "What should change here?"
        }
        className="field field-sizing-content max-h-32 min-h-10 min-w-0 flex-[1_1_8rem] resize-none"
        rows={1}
        maxLength={MAX_REQUEST_LENGTH}
        readOnly={sending}
        value={request}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <button type="submit" className="btn btn-primary" disabled={sending || !request.trim()}>
        {sending ? "Sending…" : "Ask in chat"}
      </button>
    </form>
  );
}
