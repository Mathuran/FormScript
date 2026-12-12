import { useHydrated, useRouteContext, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { authClient } from "../lib/auth-client";
import { DiscardDialog } from "./DiscardDialog";
import { useErrorToast } from "./toast";
import type { ReactNode } from "react";

interface AppHeaderProps {
  className?: string;
  /** What this page is, on the left. */
  children: ReactNode;
  /** Page controls, shown before the user's name. */
  actions?: ReactNode;
  /** Signing out asks first when the page holds work that would be lost. */
  hasUnsavedChanges?: boolean;
}

export const headerButtonClass =
  "rounded-md border border-slate-700 px-3 py-1.5 text-sm hover:bg-slate-900 disabled:opacity-50 disabled:hover:bg-transparent";

/** The signed-in header: page title, page controls, who you are, and sign out. */
export function AppHeader({
  className = "",
  children,
  actions,
  hasUnsavedChanges = false,
}: AppHeaderProps) {
  const { user } = useRouteContext({ from: "/_authed" });
  const router = useRouter();
  const showError = useErrorToast();
  const hydrated = useHydrated();
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);

  async function signOut() {
    setIsConfirming(false);
    setIsSigningOut(true);
    try {
      const result = await authClient.signOut();
      if (result.error) {
        showError("Could not sign out. Please try again.");
        return;
      }
      // Cached loader data belongs to the account that just left.
      router.clearCache();
      // Any unsaved work was already confirmed, and the session is gone.
      await router.navigate({ to: "/login", ignoreBlocker: true });
    } catch {
      showError("Could not reach the server. Please try again.");
    } finally {
      setIsSigningOut(false);
    }
  }

  return (
    <header
      className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-800 px-4 py-3 ${className}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-4">{children}</div>
      {actions}
      <p className="max-w-48 truncate text-right text-sm" title={user.email}>
        {user.name}
        <span className="block truncate text-xs text-slate-400">{user.email}</span>
      </p>
      <button
        type="button"
        onClick={() => (hasUnsavedChanges ? setIsConfirming(true) : void signOut())}
        disabled={!hydrated || isSigningOut}
        className={headerButtonClass}
      >
        Sign Out
      </button>
      {isConfirming && (
        <DiscardDialog
          title="Sign out without saving?"
          confirmLabel="Discard and sign out"
          onConfirm={() => void signOut()}
          onCancel={() => setIsConfirming(false)}
        />
      )}
    </header>
  );
}
