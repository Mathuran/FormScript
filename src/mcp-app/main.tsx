import { App } from "@modelcontextprotocol/ext-apps";
import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ParameterSliders } from "../components/ParameterSliders";
import { Viewport3D } from "../components/Viewport3D";
import { isViewerModel } from "../lib/viewer";
import "./viewer.css";
import type { ViewerModel } from "../lib/viewer";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

const PREVIEW_DEBOUNCE_MS = 350;

// Inline in the conversation by default; the view asks for fullscreen when the user wants room.
const app = new App(
  { name: "FormScript viewer", version: "1.0.0" },
  { availableDisplayModes: ["inline", "fullscreen"] },
);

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
  const [host, setHost] = useState<McpUiHostContext>({});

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
    app.onhostcontextchanged = (update) => setHost((current) => ({ ...current, ...update }));
    void app
      .connect()
      .then(() => setHost(app.getHostContext() ?? {}))
      .catch(() => setNote("Could not connect to the chat app."));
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

  const fullscreen = host.displayMode === "fullscreen";
  const canFullscreen = host.availableDisplayModes?.includes("fullscreen") ?? false;
  const insets = fullscreen ? host.safeAreaInsets : undefined;

  async function toggleFullscreen() {
    try {
      const result = await app.requestDisplayMode({ mode: fullscreen ? "inline" : "fullscreen" });
      setHost((current) => ({ ...current, displayMode: result.mode }));
    } catch {
      setNote("This app cannot show the viewer full screen.");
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

  const sliders = (
    <>
      {note && (
        <p role="status" className="alert mb-3 text-sm">
          {note}
        </p>
      )}
      <ParameterSliders parameters={parameters} disabled={busy && !changed} onChange={change} />
      {model.readOnly && changed && (
        <p className="text-muted mt-3 text-sm">Fork this model to keep these values.</p>
      )}
    </>
  );

  return (
    <main
      className={`bg-surface flex flex-col ${fullscreen ? "h-dvh" : ""}`}
      style={
        insets && {
          paddingTop: insets.top,
          paddingRight: insets.right,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
        }
      }
    >
      <header className="border-line flex items-center gap-2 border-b px-3 py-2">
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
            Save<span className="max-sm:hidden"> as new version</span>
          </button>
        )}
        {model.studioUrl && (
          <button
            type="button"
            className="btn"
            onClick={() => void app.openLink({ url: model.studioUrl ?? "" })}
          >
            Open<span className="max-sm:hidden"> in FormScript</span>
          </button>
        )}
        {canFullscreen && (
          <button type="button" className="btn" onClick={() => void toggleFullscreen()}>
            {fullscreen ? "Done" : "Expand"}
          </button>
        )}
      </header>
      {fullscreen ? (
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_18rem] sm:grid-rows-1">
          <div className="min-h-0">
            <Viewport3D stlBuffer={stl} compileMs={null} isCompiling={busy} />
          </div>
          <div className="border-line max-h-[40dvh] overflow-auto border-t p-3 sm:max-h-none sm:border-t-0 sm:border-l">
            {sliders}
          </div>
        </div>
      ) : (
        // Inline, the card has a fixed height and its own size, and touches scroll the chat
        // until the user taps the view.
        <div className="grid sm:grid-cols-[minmax(0,1fr)_16rem]">
          <div className="h-72 sm:h-96">
            <Viewport3D stlBuffer={stl} compileMs={null} isCompiling={busy} tapToTurn />
          </div>
          <details
            className="accordion border-line border-t sm:border-t-0 sm:border-l"
            open={parameters.length > 0 && parameters.length <= 4}
          >
            <summary>
              <h2 className="label">
                {parameters.length === 0
                  ? "No sliders"
                  : `${parameters.length} slider${parameters.length === 1 ? "" : "s"}`}
              </h2>
            </summary>
            <div className="accordion-body max-h-80 overflow-auto">{sliders}</div>
          </details>
        </div>
      )}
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
