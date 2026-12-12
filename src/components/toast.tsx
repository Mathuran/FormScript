import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";

const TOAST_MS = 6_000;

interface Toast {
  id: number;
  message: string;
}

const ToastContext = createContext<((message: string) => void) | null>(null);

/** Shows error messages in a corner of the screen until they time out or are dismissed. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Array<Toast>>([]);

  const showError = useCallback((message: string) => {
    setToasts((current) => [
      // The same message again replaces the old one, so repeated failures do not pile up.
      ...current.filter((toast) => toast.message !== message),
      { id: Date.now(), message },
    ]);
  }, []);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  return (
    <ToastContext value={showError}>
      {children}
      <div role="alert" className="fixed right-4 bottom-4 z-50 flex max-w-sm flex-col gap-2">
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext>
  );
}

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  useEffect(() => {
    const timer = setTimeout(() => onDismiss(toast.id), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast.id, onDismiss]);

  return (
    <div className="flex items-start gap-3 rounded-md border border-red-500/50 bg-red-950 px-4 py-3 text-sm text-red-100 shadow-lg">
      <p>{toast.message}</p>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => onDismiss(toast.id)}
        className="text-red-300 hover:text-red-100"
      >
        ✕
      </button>
    </div>
  );
}

export function useErrorToast() {
  const showError = useContext(ToastContext);
  if (!showError) throw new Error("useErrorToast needs a ToastProvider above it.");
  return showError;
}
