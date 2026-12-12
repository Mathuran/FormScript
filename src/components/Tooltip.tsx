import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";

interface TooltipProps {
  label: string;
  /** Only for a key that really does this. */
  shortcut?: string;
  side?: "top" | "bottom";
  /** `start` and `end` keep the tooltip on screen next to the left and right edges. */
  align?: "start" | "center" | "end";
  /** Put `describedBy` on the control's `aria-describedby`. */
  children: (describedBy: string) => ReactNode;
}

/** Shows on hover and keyboard focus. Escape dismisses it. */
export function Tooltip({
  label,
  shortcut,
  side = "top",
  align = "center",
  children,
}: TooltipProps) {
  const id = useId();
  const [dismissed, setDismissed] = useState(false);

  // Listens always: the pointer can leave while the control keeps focus and its tooltip.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setDismissed(true);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  /** A new hover or focus brings a dismissed tooltip back. */
  function restore() {
    setDismissed(false);
  }

  return (
    <span
      className="tooltip-anchor"
      data-dismissed={dismissed ? "" : undefined}
      onPointerEnter={restore}
      onFocus={restore}
    >
      {children(id)}
      <span role="tooltip" id={id} className="tooltip" data-side={side} data-align={align}>
        {label}
        {shortcut && <kbd className="kbd">{shortcut}</kbd>}
      </span>
    </span>
  );
}
