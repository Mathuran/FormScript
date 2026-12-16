import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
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

/** Applies the host's theme, colours and fonts, so the viewer looks like part of the chat. */
function applyHostStyles(context: McpUiHostContext) {
  if (context.theme) applyDocumentTheme(context.theme);
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
}

/** Before the host says, follow the device's light or dark setting. */
function deviceTheme() {
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

/** Unsaved slider values, kept by hosts that remember a view's state (ChatGPT). */
interface SavedState {
  modelId: string;
  version: number;
  values: Record<string, number>;
}

/** ChatGPT's optional extension to MCP Apps. Other hosts leave it out. */
interface OpenAiGlobals {
  widgetState?: unknown;
  setWidgetState?: (state: SavedState) => unknown;
}

function openAi(): OpenAiGlobals | null {
  const value: unknown = Reflect.get(window, "openai");
  return typeof value === "object" && value !== null ? value : null;
}

function savedState(): SavedState | null {
  const state = openAi()?.widgetState;
  if (typeof state !== "object" || state === null) return null;
  const { modelId, version, values } = state as Record<string, unknown>;
  if (typeof modelId !== "string" || typeof version !== "number") return null;
  if (typeof values !== "object" || values === null) return null;
  const numbers = Object.entries(values).filter(
    (entry): entry is [string, number] => typeof entry[1] === "number",
  );
  return { modelId, version, values: Object.fromEntries(numbers) };
}

function rememberState(state: SavedState) {
  const save = openAi()?.setWidgetState;
  if (!save) return;
  // Losing the state only means the sliders start from the saved model next time.
  Promise.resolve(save(state)).catch(() => undefined);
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
  const [theme, setTheme] = useState<"light" | "dark">(deviceTheme);

  const show = useCallback(async (next: ViewerModel, keepValues: boolean) => {
    setModel(next);
    setStl(null);
    if (!keepValues) {
      // ChatGPT may remember values the user tried and did not save.
      const saved = savedState();
      const restore = saved?.modelId === next.id && saved.version === next.version;
      setValues(restore ? saved.values : {});
    }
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
    app.onhostcontextchanged = (update) => {
      applyHostStyles(update);
      if (update.theme) setTheme(update.theme);
      setHost((current) => ({ ...current, ...update }));
    };
    applyDocumentTheme(deviceTheme());
    void app
      .connect()
      .then(() => {
        const context = app.getHostContext() ?? {};
        applyHostStyles(context);
        if (context.theme) setTheme(context.theme);
        setHost(context);
      })
      .catch(() => setNote("Could not connect to the chat app."));
  }, [show]);

  function change(name: string, value: number) {
    if (!model) return;
    const nextValues = { ...values, [name]: value };
    setValues(nextValues);
    rememberState({ modelId: model.id, version: model.version, values: nextValues });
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
        const version = Number(saved[1]);
        const parameters = model.parameters.map((parameter) => ({
          ...parameter,
          value: values[parameter.name] ?? parameter.value,
        }));
        setModel({ ...model, version, parameters });
        setValues({});
        rememberState({ modelId: model.id, version, values: {} });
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
    // Shaped like the card, so the chat does not jump when the model arrives.
    return (
      <main className="bg-surface" aria-busy="true">
        <div className="border-line flex items-center gap-2 border-b px-3 py-2">
          <div className="skeleton h-5 w-40" />
          <div className="skeleton ml-auto h-8 w-20" />
        </div>
        <div className="skeleton h-72 sm:h-96" />
        <p className="sr-only">Loading the model…</p>
      </main>
    );
  }

  const parameters = model.parameters.map((parameter) => ({
    ...parameter,
    value: values[parameter.name] ?? parameter.value,
  }));
  const changed = Object.keys(values).length > 0;
  const openStudio = model.studioUrl
    ? () => void app.openLink({ url: model.studioUrl ?? "" })
    : null;

  const status = note && (
    <p role="status" className="alert m-3 text-sm">
      {note}
    </p>
  );

  const sliders = (
    <>
      <ParameterSliders parameters={parameters} disabled={busy && !changed} onChange={change} />
      {model.readOnly && changed && (
        <p className="text-muted mt-3 text-sm">Fork this model to keep these values.</p>
      )}
    </>
  );

  const title = (
    <h1 className="min-w-0 flex-1 truncate font-semibold">
      {model.title} <span className="text-muted text-sm font-normal">v{model.version}</span>
    </h1>
  );

  const saveButton = !model.readOnly && changed && (
    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
      <span>
        Save<span className="max-sm:hidden"> as new version</span>
      </span>
    </button>
  );

  if (fullscreen) {
    // The app's own room: sliders, the viewport's tools, and a way back to the chat.
    return (
      <main
        className="bg-surface flex h-dvh flex-col"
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
          {title}
          {saveButton}
          {openStudio && (
            <button type="button" className="btn max-sm:hidden" onClick={openStudio}>
              Open in FormScript
            </button>
          )}
          <button type="button" className="btn" onClick={() => void toggleFullscreen()}>
            Done
          </button>
        </header>
        {status}
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_18rem] sm:grid-rows-1">
          <div className="min-h-0">
            <Viewport3D stlBuffer={stl} compileMs={null} isCompiling={busy} colorScheme={theme} />
          </div>
          <div className="border-line max-h-[40dvh] overflow-auto border-t p-3 sm:max-h-none sm:border-t-0 sm:border-l">
            {sliders}
          </div>
        </div>
      </main>
    );
  }

  // Inline, the card follows the hosts' rules: it sizes to its content, scrolls nothing of its
  // own, and offers at most two actions. On touch screens, touches scroll the chat until the user
  // taps the view.
  const view = (
    <div className="h-72 sm:h-96">
      <Viewport3D
        stlBuffer={stl}
        compileMs={null}
        isCompiling={busy}
        tapToTurn
        compact
        colorScheme={theme}
      />
    </div>
  );

  if (canFullscreen) {
    return (
      <main className="bg-surface">
        <header className="border-line flex items-center gap-2 border-b px-3 py-2">
          {title}
          {openStudio && (
            <button type="button" className="btn" onClick={openStudio}>
              <span>
                Open<span className="max-sm:hidden"> in FormScript</span>
              </span>
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={() => void toggleFullscreen()}>
            {parameters.length > 0 ? "Adjust" : "Expand"}
          </button>
        </header>
        {status}
        {view}
      </main>
    );
  }

  // Hosts without full screen get the sliders in the card.
  return (
    <main className="bg-surface">
      <header className="border-line flex items-center gap-2 border-b px-3 py-2">
        {title}
        {saveButton}
        {!saveButton && openStudio && (
          <button type="button" className="btn" onClick={openStudio}>
            <span>
              Open<span className="max-sm:hidden"> in FormScript</span>
            </span>
          </button>
        )}
      </header>
      {status}
      <div className="grid sm:grid-cols-[minmax(0,1fr)_16rem]">
        {view}
        {parameters.length > 0 && (
          <div className="border-line border-t p-3 sm:border-t-0 sm:border-l">{sliders}</div>
        )}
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
