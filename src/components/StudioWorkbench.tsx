import { ClientOnly, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAiCad } from "../hooks/useAiCad";
import { useOpenScadCompiler } from "../hooks/useOpenScadCompiler";
import { parseScadParameters, updateScadParameter } from "../lib/scad-params";
import { PromptBar } from "./PromptBar";
import { Viewport3D } from "./Viewport3D";
import type { GeneratedModel } from "../server/ai-cad";
import type { ScadParameter } from "../lib/scad-params";

const SLIDER_DEBOUNCE_MS = 150;

interface StudioWorkbenchProps {
  title: string;
  initialCode: string;
}

export function StudioWorkbench({ title: initialTitle, initialCode }: StudioWorkbenchProps) {
  const [title, setTitle] = useState(initialTitle);
  // The only source of truth: sliders are read from the code and write back to it. Never shown.
  const [code, setCode] = useState(initialCode);
  const parameters = useMemo(() => parseScadParameters(code), [code]);
  const { compile, isCompiling, stlBuffer, compileMs, failure } = useOpenScadCompiler();
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { status, isBusy, generate, reset } = useAiCad({ compile, onModel: showModel });
  /** The model as it was before the latest prompt, so the user can go back. */
  const [beforePrompt, setBeforePrompt] = useState<{ title: string; code: string } | null>(null);

  useEffect(() => {
    void compile(initialCode);
    return () => clearTimeout(debounceRef.current);
  }, [compile, initialCode]);

  function changeParameter(name: string, value: number) {
    const nextCode = updateScadParameter(code, name, value);
    setCode(nextCode);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void compile(nextCode), SLIDER_DEBOUNCE_MS);
  }

  /** Receives every version the AI writes, including ones that turn out not to compile. */
  function showModel(model: GeneratedModel) {
    clearTimeout(debounceRef.current);
    setTitle(model.title);
    setCode(model.scadCode);
    // Set here, not on submit, so a request that returns nothing keeps the older way back.
    // `title` and `code` are from the render that sent the prompt: the sliders are locked until it ends.
    setBeforePrompt({ title, code });
  }

  function undoPrompt() {
    if (!beforePrompt) return;
    clearTimeout(debounceRef.current);
    setTitle(beforePrompt.title);
    setCode(beforePrompt.code);
    setBeforePrompt(null);
    reset();
    void compile(beforePrompt.code);
  }

  return (
    <main className="grid h-dvh grid-rows-[auto_auto_minmax(0,1fr)_minmax(0,1fr)] lg:grid-cols-[24rem_minmax(0,1fr)] lg:grid-rows-[auto_auto_minmax(0,1fr)]">
      <header className="flex items-center gap-4 border-b border-slate-800 px-4 py-3 lg:col-span-2">
        <Link to="/dashboard" className="text-sm text-slate-400 hover:text-slate-100">
          Dashboard
        </Link>
        <h1 className="truncate font-semibold">{title}</h1>
      </header>

      <PromptBar
        status={status}
        isBusy={isBusy}
        onSubmit={(prompt) => generate(prompt, code)}
        onCancel={reset}
        onUndo={beforePrompt ? undoPrompt : null}
      />

      <section
        aria-label="Parameters"
        className="order-last min-h-0 overflow-y-auto border-t border-slate-800 p-4 lg:order-none lg:border-t-0 lg:border-r"
      >
        {failure && !isBusy && (
          <p role="alert" className="mb-4 text-sm text-red-400">
            {failure.sourceAtFault ? (
              "These settings do not make a valid model, so the view shows the last one that worked."
            ) : (
              <>
                {failure.stderr}{" "}
                <button type="button" onClick={() => void compile(code)} className="underline">
                  Try again
                </button>
              </>
            )}
          </p>
        )}
        <ParameterSliders parameters={parameters} disabled={isBusy} onChange={changeParameter} />
      </section>

      <section aria-label="Preview" className="min-h-0">
        {/* Three.js needs a browser, and this also keeps it out of the server bundle. */}
        <ClientOnly>
          <Viewport3D stlBuffer={stlBuffer} compileMs={compileMs} isCompiling={isCompiling} />
        </ClientOnly>
      </section>
    </main>
  );
}

interface ParameterSlidersProps {
  parameters: Array<ScadParameter>;
  disabled: boolean;
  onChange: (name: string, value: number) => void;
}

function ParameterSliders({ parameters, disabled, onChange }: ParameterSlidersProps) {
  if (parameters.length === 0) {
    return (
      <p className="text-sm text-slate-400">
        This model has no adjustable dimensions. Ask for some above, like &ldquo;make the width
        adjustable&rdquo;.
      </p>
    );
  }
  return (
    <ul className="space-y-5">
      {parameters.map(({ name, value, min, max, step }) => (
        <li key={name}>
          <label className="block text-sm">
            <span className="flex justify-between gap-4 font-mono">
              <span className="truncate">{name}</span>
              <span className="text-sky-400 tabular-nums">{value}</span>
            </span>
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              value={value}
              disabled={disabled}
              onChange={(event) => onChange(name, event.target.valueAsNumber)}
              className="mt-2 w-full accent-sky-500 disabled:opacity-60"
            />
          </label>
          <div
            aria-hidden="true"
            className="flex justify-between text-xs text-slate-400 tabular-nums"
          >
            <span>{min}</span>
            <span>{max}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}
