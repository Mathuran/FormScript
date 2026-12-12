import { useId, useState } from "react";
import type { ScadParameter } from "../lib/scad-params";

interface ParameterSlidersProps {
  parameters: Array<ScadParameter>;
  disabled: boolean;
  onChange: (name: string, value: number) => void;
}

export function ParameterSliders({ parameters, disabled, onChange }: ParameterSlidersProps) {
  if (parameters.length === 0) {
    return (
      <p className="text-muted text-sm">
        This model has no adjustable dimensions. Ask for some above, like &ldquo;make the width
        adjustable&rdquo;.
      </p>
    );
  }
  return (
    <ul className="divide-line divide-y">
      {parameters.map((parameter) => (
        <li key={parameter.name} className="py-3 first:pt-0 last:pb-0">
          <ParameterControl parameter={parameter} disabled={disabled} onChange={onChange} />
        </li>
      ))}
    </ul>
  );
}

interface ParameterControlProps {
  parameter: ScadParameter;
  disabled: boolean;
  onChange: (name: string, value: number) => void;
}

/** A slider with a number field for exact values. */
function ParameterControl({ parameter, disabled, onChange }: ParameterControlProps) {
  const { name, value, min, max, step } = parameter;
  const id = useId();
  /** What is being typed. Null when the field simply shows the current value. */
  const [draft, setDraft] = useState<string | null>(null);

  function type(text: string) {
    setDraft(text);
    const next = Number(text);
    if (text.trim() !== "" && next >= min && next <= max && next !== value) onChange(name, next);
  }

  /** Brings a value outside the range back inside it, then drops the draft. */
  function commit() {
    if (draft === null) return;
    const next = Number(draft);
    if (draft.trim() !== "" && Number.isFinite(next)) {
      const clamped = Math.min(max, Math.max(min, next));
      if (clamped !== value) onChange(name, clamped);
    }
    setDraft(null);
  }

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="truncate font-mono text-sm">
          {name}
        </label>
        <span className="input-unit">
          <input
            type="number"
            aria-label={`${name}, exact value`}
            min={min}
            max={max}
            step={step}
            value={draft ?? value}
            disabled={disabled}
            onChange={(event) => type(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
              if (event.key === "Escape") setDraft(null);
            }}
          />
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          setDraft(null);
          onChange(name, event.target.valueAsNumber);
        }}
        className="range mt-1"
      />
      <div aria-hidden="true" className="text-muted flex justify-between font-mono text-xs">
        <span>{min}</span>
        <span>{max}</span>
      </div>
    </>
  );
}
