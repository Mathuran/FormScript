interface DiscardDialogProps {
  title: string;
  /** Label of the button that throws the changes away. */
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

// Defined once, so re-renders do not reopen the dialog. Opening as a modal traps focus.
const showAsModal = (dialog: HTMLDialogElement | null) => dialog?.showModal();

/** Asks before unsaved changes are thrown away. Render it only while the question is open. */
export function DiscardDialog({ title, confirmLabel, onConfirm, onCancel }: DiscardDialogProps) {
  return (
    <dialog
      ref={showAsModal}
      aria-labelledby="discard-title"
      // Escape. Cancelling the default lets React remove the dialog instead.
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      className="m-auto w-full max-w-sm rounded-lg border border-slate-700 bg-slate-900 p-5 text-slate-100 backdrop:bg-black/60"
    >
      <h2 id="discard-title" className="font-semibold">
        {title}
      </h2>
      <p className="mt-2 text-sm text-slate-400">Your unsaved changes will be lost.</p>
      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-slate-700 px-3 py-1.5 text-sm hover:bg-slate-800"
        >
          Keep editing
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium hover:bg-red-600"
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
