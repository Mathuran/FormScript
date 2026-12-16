import { Link, useHydrated, useRouteContext, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { authClient } from "../lib/auth-client";
import { ContrastToggle } from "./ContrastToggle";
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

export const headerButtonClass = "btn";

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
    <header className={`titleblock flex-wrap ${className}`}>
      <div className="titleblock-cell flex-1 basis-72 flex-row items-center justify-start gap-4">
        {children}
      </div>
      {actions && <div className="titleblock-cell shrink-0">{actions}</div>}
      <div className="titleblock-cell max-sm:hidden">
        <p className="max-w-48 truncate text-sm" title={user.email}>
          {user.name}
          <span className="text-muted block truncate text-xs">{user.email}</span>
        </p>
      </div>
      <div className="titleblock-cell flex-row items-center gap-2">
        <Link to="/settings" className={headerButtonClass}>
          Settings
        </Link>
        <ContrastToggle />
        <button
          type="button"
          onClick={() => (hasUnsavedChanges ? setIsConfirming(true) : void signOut())}
          disabled={!hydrated || isSigningOut}
          className={headerButtonClass}
        >
          Sign Out
        </button>
      </div>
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
