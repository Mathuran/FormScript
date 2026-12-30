import { useEffect, useRef, useState } from "react";
import { useHighContrast } from "../lib/contrast-mode";
import { physicsParts } from "../lib/physics/design-parts";
import { loadJolt } from "../lib/physics/jolt";
import { createStage } from "../lib/physics/stage";
import { MAX_BALLS, createPhysicsWorld } from "../lib/physics/world";
import type { Joint } from "../lib/design";
import type { PhysicsWorld } from "../lib/physics/world";
import type { ViewerPart } from "../lib/viewer";
import type { Theme } from "./host";

interface TryItProps {
  stl: ArrayBuffer;
  /** The parts of that mesh, in triangle order. */
  parts: ReadonlyArray<ViewerPart>;
  joints: ReadonlyArray<Joint>;
  /** Where the physics engine is served. */
  engineUrl: string;
  theme: Theme;
  onClose: () => void;
}

interface Session {
  world: PhysicsWorld;
  stage: ReturnType<typeof createStage>;
}

/**
 * The design on a table, in simulated physics. The engine is downloaded when this first opens.
 * Fills its parent, which must have a height.
 */
export function TryIt({ stl, parts, joints, engineUrl, theme, onClose }: TryItProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const session = useRef<Session | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);
  const [balls, setBalls] = useState(0);
  const { enabled: highContrast } = useHighContrast();

  useEffect(() => {
    let closed = false;
    setState("loading");
    setBalls(0);
    async function open() {
      const jolt = await loadJolt(engineUrl);
      const container = containerRef.current;
      if (closed || !container) return;
      const pieces = physicsParts(stl, parts);
      const world = createPhysicsWorld(jolt, pieces, joints);
      try {
        const stage = createStage(
          container,
          world,
          pieces.map((piece, index) => {
            const color = parts[index]?.color;
            return color ? { ...piece, color } : piece;
          }),
        );
        session.current = { world, stage };
      } catch (error) {
        world.dispose();
        throw error;
      }
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) world.drop();
      setState("ready");
    }
    open().catch(() => {
      if (!closed) setState("failed");
    });
    return () => {
      closed = true;
      session.current?.stage.dispose();
      session.current?.world.dispose();
      session.current = null;
    };
  }, [stl, parts, joints, engineUrl, attempt]);

  useEffect(() => {
    session.current?.stage.refreshColors();
  }, [theme, highContrast]);

  function act(action: (open: Session) => void) {
    const open = session.current;
    if (!open) return;
    action(open);
    open.stage.wake();
  }

  const ready = state === "ready";
  return (
    <section aria-label="Try it" className="flex h-full w-full flex-col">
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={containerRef}
          role="img"
          aria-label="The design on a table. Drag a part to pull it."
          className="bg-canvas absolute inset-0"
        />
        {state === "loading" && (
          <p
            role="status"
            className="text-muted absolute inset-0 flex items-center justify-center p-8 text-sm"
          >
            Setting up the table…
          </p>
        )}
        {state === "failed" && (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-8 text-center text-sm"
          >
            <p>Try it could not start. This chat app may be blocking the physics engine.</p>
            <button type="button" className="btn" onClick={() => setAttempt(attempt + 1)}>
              Try again
            </button>
          </div>
        )}
        {ready && (
          <p className="text-muted pointer-events-none absolute top-3 right-32 left-3 text-xs">
            Drag a part to pull it. Drag the table to look around.
          </p>
        )}
        {/* Where the button that opened this was. */}
        <button
          type="button"
          className="btn bg-surface absolute top-3 right-3 z-30"
          onClick={onClose}
        >
          Back to 3D
        </button>
      </div>
      <div className="border-line flex flex-wrap items-center gap-2 border-t px-3 py-2">
        <button
          type="button"
          className="btn"
          disabled={!ready}
          onClick={() => act(({ world }) => world.drop())}
        >
          Drop
        </button>
        <button
          type="button"
          className="btn"
          disabled={!ready}
          onClick={() => act(({ world, stage }) => world.push(stage.facing()))}
        >
          Push
        </button>
        <button
          type="button"
          className="btn"
          disabled={!ready || balls >= MAX_BALLS}
          onClick={() =>
            act(({ world }) => {
              if (world.addBall()) setBalls((count) => count + 1);
            })
          }
        >
          Add ball
        </button>
        <button
          type="button"
          className="btn"
          disabled={!ready}
          onClick={() =>
            act(({ world }) => {
              world.reset();
              setBalls(0);
            })
          }
        >
          Reset
        </button>
        <p className="text-muted w-full text-xs">An estimate. Real friction and fit will differ.</p>
      </div>
    </section>
  );
}
