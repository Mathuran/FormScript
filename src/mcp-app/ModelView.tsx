import { useState } from "react";
import { Viewport3D } from "../components/Viewport3D";
import { TryIt } from "./TryIt";
import type { ComponentProps } from "react";
import type { ViewerModel } from "../lib/viewer";
import type { Theme } from "./host";

interface ModelViewProps extends Omit<
  ComponentProps<typeof Viewport3D>,
  "stlBuffer" | "compileMs" | "colorScheme" | "parts"
> {
  stl: ArrayBuffer | null;
  /** The parts and joints of the mesh on screen, which a slider preview can change. */
  shape: Pick<ViewerModel, "parts" | "joints" | "physicsUrl">;
  theme: Theme;
  /** Opens the build steps. Leave out for a design that has none. */
  onBuild?: () => void;
}

/** The 3D view of a model, which Try it swaps for the same design in simulated physics. */
export function ModelView({ stl, shape, theme, onBuild, ...viewport }: ModelViewProps) {
  const [trying, setTrying] = useState(false);
  if (trying && stl) {
    return (
      <TryIt
        stl={stl}
        parts={shape.parts}
        joints={shape.joints}
        engineUrl={shape.physicsUrl}
        theme={theme}
        onClose={() => setTrying(false)}
      />
    );
  }
  return (
    <div className="relative h-full w-full">
      <Viewport3D
        stlBuffer={stl}
        compileMs={null}
        colorScheme={theme}
        parts={shape.parts}
        {...viewport}
      />
      {stl && (
        <div className="absolute top-3 right-3 z-30 flex items-end gap-2 max-sm:flex-col-reverse">
          {onBuild && (
            <button type="button" className="btn bg-surface" onClick={onBuild}>
              Build it
            </button>
          )}
          <button type="button" className="btn bg-surface" onClick={() => setTrying(true)}>
            Try it
          </button>
        </div>
      )}
    </div>
  );
}
