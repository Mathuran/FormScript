import { ClientOnly } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useOpenScadCompiler } from "../hooks/useOpenScadCompiler";
import { parseScadParameters, updateScadParameter } from "../lib/scad-params";
import { ParameterSliders } from "./ParameterSliders";
import { Viewport3D } from "./Viewport3D";

const SLIDER_DEBOUNCE_MS = 150;

/**
 * A 3D view of OpenSCAD source compiled in the browser, with its Customizer sliders. Slider
 * changes only affect this preview; nothing is saved.
 */
export function ModelPreview({
  source,
  className = "h-[28rem]",
}: {
  source: string;
  className?: string;
}) {
  const [code, setCode] = useState(source);
  const parameters = useMemo(() => parseScadParameters(code), [code]);
  const { compile, isCompiling, stlBuffer, compileMs, failure } = useOpenScadCompiler();
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    void compile(source);
    return () => clearTimeout(debounceRef.current);
  }, [compile, source]);

  function changeParameter(name: string, value: number) {
    const nextCode = updateScadParameter(code, name, value);
    setCode(nextCode);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void compile(nextCode), SLIDER_DEBOUNCE_MS);
  }

  return (
    <div className="grid lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className={className}>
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
