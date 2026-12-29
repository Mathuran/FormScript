import { SECTION_AXES, sectionAt } from "../lib/take-apart";
import type { ModelBounds } from "../hooks/useTakeApart";
import type { Section } from "../lib/take-apart";

interface SectionPanelProps {
  section: Section;
  bounds: ModelBounds;
  onChange: (section: Section) => void;
}

/** Where the model is cut open: the axis to cut across, how deep, and which half to keep. */
export function SectionPanel({ section, bounds, onChange }: SectionPanelProps) {
  const { axis, depth, flipped } = section;
  const at = `${sectionAt(section, bounds).toFixed(1)} mm`;
  return (
    <section aria-label="Section" className="viewport-panel is-wide is-fixed">
      <div className="flex items-center gap-1">
        {SECTION_AXES.map((name) => (
          <button
            key={name}
            type="button"
            aria-label={`Cut across ${name.toUpperCase()}`}
            aria-pressed={axis === name}
            onClick={() => onChange({ ...section, axis: name })}
            className="btn btn-tool font-mono"
          >
            {name.toUpperCase()}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={flipped}
          aria-label="Show the other half"
          onClick={() => onChange({ ...section, flipped: !flipped })}
          className="btn btn-tool"
        >
          Flip
        </button>
        <span aria-hidden="true" className="ml-auto font-mono">
          {at}
        </span>
      </div>
      <input
        type="range"
        aria-label="Depth of the cut"
        aria-valuetext={at}
        min={0}
        max={1}
        step={0.002}
        value={depth}
        onChange={(event) => onChange({ ...section, depth: event.target.valueAsNumber })}
        className="range"
      />
    </section>
  );
}
