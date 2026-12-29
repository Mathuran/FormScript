import { ClientOnly } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useOpenScadCompiler } from "../hooks/useOpenScadCompiler";
import { useServerCompiler } from "../hooks/useServerCompiler";
import { compilesInBrowser } from "../lib/kernel";
import { parseParameters, updateParameter } from "../lib/parameters";
import { ParameterSliders } from "./ParameterSliders";
import { Viewport3D } from "./Viewport3D";
import type { KernelLanguage } from "../lib/kernel";

const SLIDER_DEBOUNCE_MS = 150;

/**
 * A 3D view of a model with its Customizer sliders. OpenSCAD and JSCAD compile in the browser;
 * build123d compiles on the server for a signed-in viewer, which needs `modelRef`. Slider changes
 * only affect this preview; nothing is saved.
 */
export function ModelPreview({
  source,
  language = "openscad",
  modelRef,
  signInHref,
  className = "h-[28rem]",
}: {
  source: string;
  language?: KernelLanguage;
  /** The model's share slug or id, for server compiles. */
  modelRef?: string;
  /** Where to sign in when a server compile needs a session. */
  signInHref?: string;
  className?: string;
}) {
  const [code, setCode] = useState(source);
  const parameters = useMemo(() => parseParameters(code, language), [code, language]);
  const browserCompiler = useOpenScadCompiler(language === "jscad" ? "jscad" : "openscad");
  const serverCompiler = useServerCompiler(modelRef);
  const inBrowser = compilesInBrowser(language);
  const { compile, isCompiling, stlBuffer, compileMs, failure } = inBrowser
    ? browserCompiler
    : serverCompiler;
  const needsSignIn = !inBrowser && serverCompiler.needsSignIn;
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    void compile(source);
    return () => clearTimeout(debounceRef.current);
  }, [compile, source]);

  function changeParameter(name: string, value: number) {
    const nextCode = updateParameter(code, language, name, value);
    setCode(nextCode);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void compile(nextCode), SLIDER_DEBOUNCE_MS);
  }

  return (
    <div className="grid lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className={className}>
        <ClientOnly>
          <Viewport3D
            stlBuffer={stlBuffer}
            compileMs={compileMs}
            isCompiling={isCompiling}
            {...(!inBrowser && { parts: serverCompiler.parts })}
          />
        </ClientOnly>
      </div>
      <div className="border-line border-t p-4 lg:border-t-0 lg:border-l">
        <h3 className="label mb-3">Parameters</h3>
        {failure && (
          <p role="alert" className="alert mb-3">
            {failure.sourceAtFault
              ? "These settings do not make a valid model, so the view shows the last one that worked."
              : failure.stderr}{" "}
            {needsSignIn && signInHref && (
              <a href={signInHref} className="underline">
                Sign in
              </a>
            )}
          </p>
        )}
        <ParameterSliders
          parameters={parameters}
          disabled={needsSignIn}
          onChange={changeParameter}
        />
      </div>
    </div>
  );
}
