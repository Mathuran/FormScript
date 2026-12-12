import { Link } from "@tanstack/react-router";
import { ContrastToggle } from "./ContrastToggle";
import type { ReactNode } from "react";

/** The title block across the top of every page outside the studio. */
export function SiteHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="titleblock flex-wrap">
      <div className="titleblock-cell">
        <Link
          to="/"
          className="flex min-h-8 items-center font-mono text-sm font-medium tracking-[0.2em] uppercase"
        >
          FormScript
        </Link>
      </div>
      <div className="titleblock-cell flex-1 max-sm:hidden">
        <span className="label">Parametric CAD Studio</span>
      </div>
      <div className="titleblock-cell ml-auto flex-row flex-wrap items-center justify-end gap-2">
        {children}
        <ContrastToggle />
      </div>
    </header>
  );
}
