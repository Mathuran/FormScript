import { STRESS_RAMP } from "../lib/take-apart";
import type { PartStress } from "../lib/viewport-parts";

const GRADIENT = `linear-gradient(to right, ${STRESS_RAMP.map((color) => `rgb(${color.join(" ")})`).join(", ")})`;

/** What the colours of a stress test mean. */
export function StressLegend({ stress: { part, peakMpa } }: { stress: PartStress }) {
  return (
    <figure className="viewport-hint grid w-56 max-w-full gap-1">
      <figcaption>Estimated stress on {part}</figcaption>
      <div aria-hidden="true" className="h-2" style={{ background: GRADIENT }} />
      <div className="flex justify-between font-mono text-xs">
        <span>0</span>
        <span>{Number(peakMpa.toPrecision(3))} MPa or more</span>
      </div>
    </figure>
  );
}
