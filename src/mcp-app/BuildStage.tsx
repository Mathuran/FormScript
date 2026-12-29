import { useEffect, useRef, useState } from "react";
import { partStates } from "../lib/build-plan";
import { createBuildStage } from "../lib/build-stage";
import { useHighContrast } from "../lib/contrast-mode";
import type { PartState } from "../lib/build-plan";
import type { BuildStep } from "../lib/design";
import type { ViewerPart } from "../lib/viewer";
import type { Theme } from "./host";

interface BuildStageProps {
  stl: ArrayBuffer;
  parts: ReadonlyArray<ViewerPart>;
  steps: ReadonlyArray<BuildStep>;
  /** The step to show, or null for the finished design. */
  step: number | null;
  theme: Theme;
  /** On touch screens, let the page scroll past until the user taps the view. */
  tapToTurn: boolean;
}

/** The design in 3D at one build step. Fills its parent, which must have a height. */
export function BuildStage({ stl, parts, steps, step, theme, tapToTurn }: BuildStageProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stage = useRef<ReturnType<typeof createBuildStage> | null>(null);
  const [failed, setFailed] = useState(false);
  const [locked, setLocked] = useState(
    () => tapToTurn && window.matchMedia("(pointer: coarse)").matches,
  );
  const { enabled: highContrast } = useHighContrast();

  // The effects below run in order, so the stage exists before the step is shown.
  useEffect(() => {
    if (!containerRef.current) return;
    setFailed(false);
    try {
      stage.current = createBuildStage(containerRef.current, stl, parts);
    } catch {
      setFailed(true);
    }
    return () => {
      stage.current?.dispose();
      stage.current = null;
    };
  }, [stl, parts]);

  useEffect(() => {
    const names = parts.map(({ name }) => name);
    const states: Array<PartState> =
      step === null ? names.map(() => "placed") : partStates(steps, step, names);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    stage.current?.show(states, still || step === null ? undefined : steps[step]?.direction);
  }, [stl, parts, steps, step]);

  useEffect(() => {
    stage.current?.setTurning(!locked);
  }, [stl, parts, locked]);

  useEffect(() => {
    stage.current?.refreshColors();
  }, [theme, highContrast]);

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div
        ref={containerRef}
        role="img"
        aria-label={
          step === null
            ? "The finished design. Drag to turn it."
            : `The design at step ${step + 1}, with its new parts highlighted. Drag to turn it.`
        }
        className="bg-canvas absolute inset-0"
      />
      {locked && !failed && (
        <button
          type="button"
          className="viewport-unlock"
          onClick={() => setLocked(false)}
          aria-label="Turn the design: tap, then drag to turn and pinch to zoom"
        >
          <span>Tap to turn</span>
        </button>
      )}
      {failed && (
        <p role="alert" className="alert absolute inset-0 flex items-center justify-center p-8">
          The 3D view could not start. The steps still work without it.
        </p>
      )}
    </div>
  );
}
