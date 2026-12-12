import { ClientOnly, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useOpenScadCompiler } from "../hooks/useOpenScadCompiler";
import { parseScadParameters, updateScadParameter } from "../lib/scad-params";
import { Viewport3D } from "./Viewport3D";
import type { KeyboardEvent } from "react";
import type { ScadParameter } from "../lib/scad-params";

const SLIDER_DEBOUNCE_MS = 150;

const tabs = [
  { id: "parameters", label: "Parameters" },
  { id: "code", label: "Code" },
] as const;
type TabId = (typeof tabs)[number]["id"];

interface StudioWorkbenchProps {
  title: string;
  initialCode: string;
}

export function StudioWorkbench({ title, initialCode }: StudioWorkbenchProps) {
  // The code is the only source of truth: sliders are read from it and write back to it.
  const [code, setCode] = useState(initialCode);
  const [activeTab, setActiveTab] = useState<TabId>("parameters");
  const parameters = useMemo(() => parseScadParameters(code), [code]);
  const { compile, isCompiling, stlBuffer, compileMs, stderr, error } = useOpenScadCompiler();
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    compile(initialCode);
    return () => clearTimeout(debounceRef.current);
  }, [compile, initialCode]);

  function changeParameter(name: string, value: number) {
    const nextCode = updateScadParameter(code, name, value);
    setCode(nextCode);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => compile(nextCode), SLIDER_DEBOUNCE_MS);
  }

  function recompile() {
    clearTimeout(debounceRef.current);
    compile(code);
  }

  return (
    <main className="grid h-dvh grid-rows-[auto_minmax(0,1fr)_minmax(0,1fr)] lg:grid-cols-[24rem_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)]">
      <header className="flex items-center gap-4 border-b border-slate-800 px-4 py-3 lg:col-span-2">
        <Link to="/dashboard" className="text-sm text-slate-400 hover:text-slate-100">
          Dashboard
        </Link>
        <h1 className="truncate font-semibold">{title}</h1>
      </header>

      <section
        aria-label="Model controls"
        className="order-last flex min-h-0 flex-col border-t border-slate-800 lg:order-none lg:border-t-0 lg:border-r"
      >
        <TabList activeTab={activeTab} onSelect={setActiveTab} />

        <div
          role="tabpanel"
          id="panel-parameters"
          aria-labelledby="tab-parameters"
          hidden={activeTab !== "parameters"}
          className="min-h-0 flex-1 overflow-y-auto p-4"
        >
          {error && (
            <p role="alert" className="mb-4 text-sm text-red-400">
              The latest version did not compile, so the view shows the last one that did.{" "}
              <button type="button" onClick={() => setActiveTab("code")} className="underline">
                See why
              </button>
            </p>
          )}
          <ParameterSliders parameters={parameters} onChange={changeParameter} />
        </div>

        <div
          role="tabpanel"
          id="panel-code"
          aria-labelledby="tab-code"
          hidden={activeTab !== "code"}
          className="min-h-0 flex-1 flex-col not-[[hidden]]:flex"
        >
          <textarea
            aria-label="OpenSCAD code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="off"
            className="min-h-0 flex-1 resize-none bg-slate-900 p-4 font-mono text-sm leading-6 outline-none focus-visible:ring-1 focus-visible:ring-sky-500 focus-visible:ring-inset"
          />
          <div className="border-t border-slate-800 p-3">
            <button
              type="button"
              onClick={recompile}
              className="w-full rounded-md bg-sky-600 px-3 py-2 font-medium hover:bg-sky-500"
            >
              Recompile
            </button>
          </div>
          <details className="border-t border-slate-800 text-sm">
            <summary className="cursor-pointer px-4 py-2 text-slate-400">
              stderr{error && <span className="ml-2 text-red-400">Compile failed</span>}
            </summary>
            <pre className="max-h-48 overflow-auto px-4 pb-3 font-mono text-xs whitespace-pre-wrap text-slate-300">
              {error ?? (stderr || "OpenSCAD has not printed anything.")}
            </pre>
          </details>
        </div>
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

interface TabListProps {
  activeTab: TabId;
  onSelect: (tab: TabId) => void;
}

function TabList({ activeTab, onSelect }: TabListProps) {
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    // With two tabs, both arrows lead to the other one.
    const other = activeTab === "parameters" ? "code" : "parameters";
    onSelect(other);
    document.getElementById(`tab-${other}`)?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label="Edit by"
      onKeyDown={handleKeyDown}
      className="flex border-b border-slate-800"
    >
      {tabs.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={`tab-${id}`}
          aria-selected={activeTab === id}
          aria-controls={`panel-${id}`}
          tabIndex={activeTab === id ? 0 : -1}
          onClick={() => onSelect(id)}
          className="flex-1 border-b-2 border-transparent px-4 py-2.5 text-sm text-slate-400 hover:text-slate-100 aria-selected:border-sky-500 aria-selected:text-slate-100"
        >
          {label}
        </button>
      ))}
    </div>
  );
}

interface ParameterSlidersProps {
  parameters: Array<ScadParameter>;
  onChange: (name: string, value: number) => void;
}

function ParameterSliders({ parameters, onChange }: ParameterSlidersProps) {
  if (parameters.length === 0) {
    return (
      <p className="text-sm text-slate-400">
        No adjustable parameters yet. In the Code tab, add a range after a number, like{" "}
        <code className="text-slate-200">width = 20; // [5:50]</code>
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
              onChange={(event) => onChange(name, event.target.valueAsNumber)}
              className="mt-2 w-full accent-sky-500"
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
