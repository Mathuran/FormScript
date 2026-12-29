import { useId } from "react";
import { partSize } from "../lib/take-apart";
import type { ShownPart } from "../lib/take-apart";

interface PartsPanelProps {
  parts: ReadonlyArray<ShownPart>;
  /** Names of the parts not shown. */
  hidden: ReadonlySet<string>;
  selected: string | null;
  /** From 0, assembled, to 1. */
  explode: number;
  onSelect: (name: string | null) => void;
  onHide: (hidden: ReadonlySet<string>) => void;
  onExplode: (amount: number) => void;
}

/** The parts of a design: what each is, which are shown, and how far apart they are. */
export function PartsPanel({
  parts,
  hidden,
  selected,
  explode,
  onSelect,
  onHide,
  onExplode,
}: PartsPanelProps) {
  const explodeId = useId();
  const shown = parts.filter(({ name }) => !hidden.has(name));

  function toggle(name: string) {
    const next = new Set(hidden);
    if (!next.delete(name)) next.add(name);
    onHide(next);
  }

  function isolate(name: string) {
    const isAlone = shown.length === 1 && shown[0]?.name === name;
    const others = parts.filter((part) => part.name !== name).map((part) => part.name);
    onHide(new Set(isAlone ? [] : others));
  }

  return (
    <section aria-label="Parts" className="viewport-panel is-wide">
      <div className="flex items-center gap-3">
        <label htmlFor={explodeId}>Explode</label>
        <input
          id={explodeId}
          type="range"
          min={0}
          max={100}
          value={Math.round(explode * 100)}
          aria-valuetext={explode === 0 ? "Assembled" : `${Math.round(explode * 100)}% apart`}
          onChange={(event) => onExplode(event.target.valueAsNumber / 100)}
          className="range min-w-0 flex-1"
        />
      </div>
      <ul className="divide-line border-line divide-y border-t">
        {parts.map((part) => {
          const { name, color } = part;
          const isHidden = hidden.has(name);
          const isSelected = selected === name;
          return (
            <li key={name} className="flex items-center gap-1 py-1">
              <button
                type="button"
                aria-pressed={isSelected}
                onClick={() => onSelect(isSelected ? null : name)}
                className="part-row"
              >
                <span
                  aria-hidden="true"
                  className="border-line size-4 shrink-0 border"
                  style={{ backgroundColor: color ?? "var(--bp-model)" }}
                />
                <span className={`min-w-0 ${isHidden ? "opacity-55" : ""}`}>
                  <span className="block truncate font-medium">{name}</span>
                  <span className="text-muted block truncate font-mono text-xs">
                    {partSize(part)}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="btn px-2 text-xs"
                aria-label={`${isHidden ? "Show" : "Hide"} ${name}`}
                onClick={() => toggle(name)}
              >
                {isHidden ? "Show" : "Hide"}
              </button>
              <button
                type="button"
                className="btn btn-tool px-2 text-xs"
                aria-label={`Show only ${name}`}
                aria-pressed={!isHidden && shown.length === 1}
                onClick={() => isolate(name)}
              >
                Only
              </button>
            </li>
          );
        })}
      </ul>
      {hidden.size > 0 && (
        <button type="button" className="btn" onClick={() => onHide(new Set())}>
          Show all parts
        </button>
      )}
    </section>
  );
}
