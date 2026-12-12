import { ClientOnly, useHydrated } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useOpenScadCompiler } from "../hooks/useOpenScadCompiler";
import { parseScadParameters, updateScadParameter } from "../lib/scad-params";
import { STARTER_CODE } from "../lib/starter-model";
import { ParameterSliders } from "./ParameterSliders";
import { Viewport3D } from "./Viewport3D";

const SLIDER_DEBOUNCE_MS = 150;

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
  const [code, setCode] = useState(STARTER_CODE);
  const parameters = useMemo(() => parseScadParameters(code), [code]);
  const { compile, isCompiling, stlBuffer, compileMs, failure } = useOpenScadCompiler();
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    void compile(STARTER_CODE);
    return () => clearTimeout(debounceRef.current);
  }, [compile]);

  function changeParameter(name: string, value: number) {
    const nextCode = updateScadParameter(code, name, value);
    setCode(nextCode);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void compile(nextCode), SLIDER_DEBOUNCE_MS);
  }

  return (
    <div className="grid lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="h-[28rem]">
        <ClientOnly>
          <Viewport3D stlBuffer={stlBuffer} compileMs={compileMs} isCompiling={isCompiling} />
        </ClientOnly>
      </div>
      <div className="border-line border-t p-4 lg:border-t-0 lg:border-l">
        <h3 className="label mb-3">Parameters</h3>
        {failure && (
          <p role="alert" className="alert mb-3">
            {failure.sourceAtFault
              ? "These settings do not make a valid model, so the view shows the last one that worked."
              : failure.stderr}
          </p>
        )}
        <ParameterSliders parameters={parameters} disabled={false} onChange={changeParameter} />
      </div>
    </div>
  );
}
