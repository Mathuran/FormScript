import { useState } from "react";
import type { PointerEvent } from "react";
import type { Lasso } from "../lib/viewport-pick";

/** Closer points add nothing but work. */
const MIN_STEP = 3;
/** Anything smaller is a click or a slip, not an outline. */
const MIN_SIZE = 6;

function isLargeEnough(lasso: Lasso) {
  const size = (values: Array<number>) => Math.max(...values) - Math.min(...values);
  return size(lasso.map(([x]) => x)) >= MIN_SIZE && size(lasso.map(([, y]) => y)) >= MIN_SIZE;
}

/** Covers its parent and reports the outline the user draws on it, in pixels from its corner. */
export function LassoLayer({ onComplete }: { onComplete: (lasso: Lasso) => void }) {
  /** Null when the pointer is up. */
  const [lasso, setLasso] = useState<Lasso | null>(null);

  function locate(event: PointerEvent<SVGSVGElement>): [number, number] {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    return [event.clientX - left, event.clientY - top];
  }

  function start(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setLasso([locate(event)]);
  }

  function extend(event: PointerEvent<SVGSVGElement>) {
    if (!event.isPrimary) return;
    const [x, y] = locate(event);
    setLasso((current) => {
      const last = current?.at(-1);
      if (!current || !last || Math.hypot(x - last[0], y - last[1]) < MIN_STEP) return current;
      return [...current, [x, y]];
    });
  }

  function finish(event: PointerEvent<SVGSVGElement>) {
    if (!event.isPrimary || !lasso) return;
    setLasso(null);
    if (isLargeEnough(lasso)) onComplete(lasso);
  }

  return (
    <svg
      aria-hidden="true"
      className="lasso"
      onPointerDown={start}
      onPointerMove={extend}
      onPointerUp={finish}
      onPointerCancel={() => setLasso(null)}
    >
      {lasso && <polygon points={lasso.map((point) => point.join(",")).join(" ")} />}
    </svg>
  );
}
