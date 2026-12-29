import { useHydrated } from "@tanstack/react-router";
import { useState } from "react";
import { STARTER_CODE } from "../lib/starter-model";
import { ModelPreview } from "./ModelPreview";

/** A working model on the public page. The compiler is large, so it loads only on request. */
export function LiveDemo() {
  const hydrated = useHydrated();
  const [running, setRunning] = useState(false);

  if (running) return <DemoWorkbench />;
  return (
    <div className="drafting-grid flex min-h-80 flex-col items-center justify-center gap-4 p-6 text-center">
      <p className="text-muted max-w-md">
        The demo runs the real compiler in your browser. It downloads about 10 MB the first time.
      </p>
      <button
        type="button"
        disabled={!hydrated}
        onClick={() => setRunning(true)}
        className="btn btn-primary btn-lg"
      >
        Run the demo
      </button>
    </div>
  );
}

function DemoWorkbench() {
  return <ModelPreview source={STARTER_CODE} />;
}
