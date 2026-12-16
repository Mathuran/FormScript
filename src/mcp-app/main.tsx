import { App } from "@modelcontextprotocol/ext-apps";
import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ParameterSliders } from "../components/ParameterSliders";
import { Viewport3D } from "../components/Viewport3D";
import { isViewerModel } from "../lib/viewer";
import "./viewer.css";
import type { ViewerModel } from "../lib/viewer";

const PREVIEW_DEBOUNCE_MS = 350;

const app = new App({ name: "FormScript viewer", version: "1.0.0" });

/** Structured content from a tool result, if it describes a model. */
function modelFrom(result: { structuredContent?: unknown }): ViewerModel | null {
  const content = result.structuredContent;
  if (typeof content !== "object" || content === null) return null;
  const model = (content as Record<string, unknown>).model;
  return isViewerModel(model) ? model : null;
}

async function download(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The mesh link answered ${response.status}.`);
  return response.arrayBuffer();
}

function Viewer() {
  const [model, setModel] = useState<ViewerModel | null>(null);
  const [stl, setStl] = useState<ArrayBuffer | null>(null);
  const [values, setValues] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(0);

  const show = useCallback(async (next: ViewerModel, keepValues: boolean) => {
    setModel(next);
    if (!keepValues) setValues({});
    setNote(next.problem);
    if (!next.stlUrl) return;
    try {
      setStl(await download(next.stlUrl));
    } catch (error) {
      setNote(error instanceof Error ? error.message : "Could not load the mesh.");
    }
  }, []);

  useEffect(() => {
    app.ontoolresult = (result) => {
      const next = modelFrom(result);
      if (next) void show(next, false);
    };
    void app.connect().catch(() => setNote("Could not connect to the chat app."));
  }, [show]);

  function change(name: string, value: number) {
    if (!model) return;
    const nextValues = { ...values, [name]: value };
    setValues(nextValues);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void preview(model, nextValues), PREVIEW_DEBOUNCE_MS);
  }

  async function preview(current: ViewerModel, nextValues: Record<string, number>) {
    const request = ++latest.current;
    setBusy(true);
    try {
      const result = await app.callServerTool({
        name: "preview_params",
        arguments: { model_id: current.id, values: nextValues },
      });
      const next = modelFrom(result);
      if (request !== latest.current) return;
      if (next) await show(next, true);
      // The agent sees what the person is trying, so it can pick up from there.
      const summary = Object.entries(nextValues)
        .map(([name, value]) => `${name} = ${value}`)
        .join(", ");
      await app.updateModelContext({
        content: [
          {
            type: "text",
            text: `In the FormScript viewer the user is previewing ${current.title} (version ${current.version}) with ${summary}. This is not saved yet.`,
          },
        ],
      });
    } catch {
      setNote("Could not preview those values.");
    } finally {
      if (request === latest.current) setBusy(false);
    }
  }

  async function save() {
    if (!model) return;
    setBusy(true);
    try {
      const result = await app.callServerTool({
        name: "set_params",
        arguments: { model_id: model.id, values, message: "Set in the chat viewer" },
      });
      const first = result.content[0];
      setNote(first?.type === "text" ? (first.text.split("\n")[0] ?? null) : null);
      const saved = /version (\d+)/.exec(first?.type === "text" ? first.text : "");
      if (saved?.[1]) {
        setModel({ ...model, version: Number(saved[1]) });
        setValues({});
      }
    } catch {
      setNote("Could not save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!model) {
    return <p className="text-muted p-4 text-sm">Waiting for a model…</p>;
  }

  const parameters = model.parameters.map((parameter) => ({
    ...parameter,
    value: values[parameter.name] ?? parameter.value,
  }));
  const changed = Object.keys(values).length > 0;

  return (
    <main className="bg-surface flex h-full flex-col">
      <header className="border-line flex flex-wrap items-center gap-3 border-b px-3 py-2">
        <h1 className="min-w-0 flex-1 truncate font-semibold">
          {model.title} <span className="text-muted text-sm font-normal">v{model.version}</span>
        </h1>
        {!model.readOnly && changed && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void save()}
          >
            Save as new version
          </button>
        )}
        {model.studioUrl && (
          <button
            type="button"
            className="btn"
            onClick={() => void app.openLink({ url: model.studioUrl ?? "" })}
          >
            Open in FormScript
          </button>
        )}
      </header>
      <div className="grid min-h-0 flex-1 sm:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="min-h-72">
          <Viewport3D stlBuffer={stl} compileMs={null} isCompiling={busy} />
        </div>
        <div className="border-line overflow-auto border-t p-3 sm:border-t-0 sm:border-l">
          {note && (
            <p role="status" className="alert mb-3 text-sm">
              {note}
            </p>
          )}
          <ParameterSliders parameters={parameters} disabled={busy && !changed} onChange={change} />
          {model.readOnly && changed && (
            <p className="text-muted mt-3 text-sm">Fork this model to keep these values.</p>
          )}
        </div>
      </div>
    </main>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Viewer />
    </StrictMode>,
  );
}
