import { useCallback, useEffect, useMemo, useState } from "react";
import { measureBetween } from "../lib/measure";
import { distance } from "../lib/measure/vec";
import type { ModelFeatures, Target } from "../lib/measure";
import type { Vec3 } from "../lib/selection";
import type { Picked } from "../lib/viewport-measure";
import type { RefObject } from "react";

/** What the viewport draws while measuring. */
export interface MeasureOverlay {
  triangleIds: ReadonlyArray<number>;
  /** Where the clicks landed, or the ends of the measured line. */
  points: ReadonlyArray<Vec3>;
  /** Whether the two points are joined by a line. */
  isLine: boolean;
}

/** What `useMeasure` needs from the viewport. */
export interface MeasurableView {
  setMeasuring: (onPick: ((picked: Picked | null) => void) | null) => void;
  showMeasurement: (overlay: MeasureOverlay) => void;
  readFeatures: () => ModelFeatures | null;
}

const NO_PICKS: ReadonlyArray<Picked> = [];

export const formatLength = (value: number) =>
  value.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** Measures from where the click was, so the line on screen starts there. */
function anchored({ target, point }: Picked): Target {
  if (target.kind === "point") return target;
  if (target.kind === "face") return { ...target, centre: point };
  const { start, end } = target;
  const near = distance(point, start) < distance(point, end) ? start : end;
  return { ...target, start: near, end: near };
}

function isSame(one: Target, two: Target) {
  if (one.kind === "point") return two.kind === "point" && distance(one.point, two.point) === 0;
  return two.kind !== "point" && one.id === two.id;
}

/**
 * The Measure tool: click one thing for its size, and a second for the distance between them.
 * Call it after the effects that create the viewport and give it `model`.
 */
export function useMeasure(viewRef: RefObject<MeasurableView | null>, model: ArrayBuffer | null) {
  const [active, setActive] = useState(false);
  /** Null features mean the model is too detailed to read. */
  const [found, setFound] = useState<{ on: ArrayBuffer; features: ModelFeatures | null } | null>(
    null,
  );
  /** With the model they were made on: they fit no other. */
  const [picked, setPicked] = useState({ on: model, picks: NO_PICKS });
  const picks = active && picked.on === model ? picked.picks : NO_PICKS;

  const pick = useCallback(
    (next: Picked | null) => {
      setPicked((current) => {
        const known = current.on === model ? current.picks : NO_PICKS;
        const [first] = known;
        if (!next) return { on: model, picks: NO_PICKS };
        const isSecond = first && known.length === 1 && !isSame(first.target, next.target);
        return { on: model, picks: isSecond ? [first, next] : [next] };
      });
    },
    [model],
  );

  useEffect(() => {
    const view = viewRef.current;
    if (!active || !model || !view) return;
    view.setMeasuring(pick);
    setFound({ on: model, features: view.readFeatures() });
    return () => view.setMeasuring(null);
  }, [active, model, pick, viewRef]);

  const [first, second] = picks;
  const between = useMemo(
    () => (first && second ? measureBetween(anchored(first), anchored(second)) : null),
    [first, second],
  );

  useEffect(() => {
    const isLine = between !== null && between.distance !== null;
    viewRef.current?.showMeasurement({
      triangleIds: picks.flatMap(({ target }) =>
        target.kind === "point" ? [] : target.triangleIds,
      ),
      points: isLine ? [between.from, between.to] : picks.map(({ point }) => point),
      isLine,
    });
  }, [picks, between, model, viewRef]);

  useEffect(() => {
    if (!active) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setActive(false);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [active]);

  function toggle(on: boolean) {
    setActive(on);
    setPicked({ on: model, picks: NO_PICKS });
  }

  return {
    active,
    setActive: toggle,
    /** Undefined until the model on screen has been read. */
    features: found?.on === model ? found.features : undefined,
    picks,
    pick,
    between,
  };
}
