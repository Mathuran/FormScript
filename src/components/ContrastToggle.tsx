import { useHighContrast } from "../lib/contrast-mode";
import { Tooltip } from "./Tooltip";

export function ContrastToggle() {
  const { enabled, toggle } = useHighContrast();
  return (
    <Tooltip label="Black background, brighter lines" side="bottom" align="end">
      {(describedBy) => (
        <button
          type="button"
          className="btn btn-tool"
          aria-pressed={enabled}
          aria-describedby={describedBy}
          onClick={toggle}
        >
          <span aria-hidden="true">◐</span>
          High contrast
        </button>
      )}
    </Tooltip>
  );
}
