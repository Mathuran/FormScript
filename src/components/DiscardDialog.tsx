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
      className="bg-surface text-chalk border-line m-auto w-full max-w-sm rounded-xs border p-5 backdrop:bg-black/70"
    >
      <h2 id="discard-title" className="font-semibold">
        {title}
      </h2>
      <p className="text-muted mt-2 text-sm">Your unsaved changes will be lost.</p>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="btn">
          Keep editing
        </button>
        <button type="button" onClick={onConfirm} className="btn btn-danger">
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
