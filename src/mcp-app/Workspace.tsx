import { useCallback, useEffect, useRef, useState } from "react";
import { ParameterSliders } from "../components/ParameterSliders";
import { useSelections } from "../hooks/useSelections";
import { MAX_SELECTIONS } from "../lib/selection";
import { VISIBILITIES, VISIBILITY_LABELS, isVisibility } from "../lib/sharing";
import { EMBED_READY, EMBED_SIGN_IN } from "../lib/embed";
import { PYTHON_STARTER_CODE, STARTER_CODE } from "../lib/starter-model";
import { isWorkspaceModel, isWorkspaceSummary } from "../lib/viewer";
import {
  app,
  callTool,
  hostDownload,
  isNarrow,
  safeAreaStyle,
  setAppTools,
  structured,
  textOf,
} from "./host";
import { BuildIt } from "./BuildIt";
import { ModelView } from "./ModelView";
import { SpotBar } from "./SpotBar";
import { canSendRequests, describeSpots, sendSpotRequest } from "./spot-request";
import { useLiveModel } from "./useLiveModel";
import { CardSkeleton } from "./Viewer";
import type { AppTool, Theme } from "./host";
import type { Visibility } from "../lib/sharing";
import type { WorkspaceModel, WorkspaceSummary } from "../lib/viewer";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

export interface WorkspaceData {
  models: Array<WorkspaceSummary>;
  open: WorkspaceModel | null;
}

export function isWorkspaceData(value: unknown): value is WorkspaceData {
  if (typeof value !== "object" || value === null) return false;
  const data = value as Record<string, unknown>;
  return (
    Array.isArray(data.models) &&
    data.models.every(isWorkspaceSummary) &&
    (data.open === null || isWorkspaceModel(data.open))
  );
}

interface WorkspaceProps {
  initial: WorkspaceData;
  host: McpUiHostContext;
  theme: Theme;
  onToggleFullscreen: () => void;
}

type Tab = "sliders" | "code" | "versions" | "share";

const TAB_LABELS: Record<Tab, string> = {
  sliders: "Sliders",
  code: "Code",
  versions: "Versions",
  share: "Share",
};

/** How many recent models the inline card lists. */
const INLINE_MODELS = 4;

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

function ago(time: number) {
  const minutes = Math.round((time - Date.now()) / 60_000);
  if (Math.abs(minutes) < 60) return relative.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return relative.format(hours, "hour");
  return relative.format(Math.round(hours / 24), "day");
}

const languageName = (language: string) => (language === "build123d" ? "build123d" : "OpenSCAD");

/** The Studio framed in the workspace, and the one-time token that signs it in. */
interface EmbeddedStudio {
  url: string;
  origin: string;
  token: string;
}

function isEmbeddedStudio(value: unknown): value is EmbeddedStudio {
  if (typeof value !== "object" || value === null) return false;
  const studio = value as Record<string, unknown>;
  return (
    typeof studio.url === "string" &&
    typeof studio.origin === "string" &&
    typeof studio.token === "string"
  );
}

/**
 * Whether the host lets this view frame a site from origin. A host that reports nothing gets a
 * try, with Open in FormScript on screen in case the frame stays empty.
 */
function hostAllowsFrame(origin: string) {
  const allowed = app.getHostCapabilities()?.sandbox?.csp?.frameDomains;
  return allowed === undefined || allowed.includes(origin);
}

/** How often the open model is checked for versions saved elsewhere, such as by the agent. */
const FOLLOW_MS = 4_000;
/** After this many checks with no change, check less often. */
const FOLLOW_QUIET_CHECKS = 30;
const FOLLOW_SLOW_MS = 15_000;

const SENDING = "Sending to the chat…";
const SENT = "Sent to the chat. The change shows here once it is saved.";

const PANELS = ["library", "sliders", "code", "versions", "share", "build"] as const;
type Panel = (typeof PANELS)[number];

function isPanel(value: unknown): value is Panel {
  return typeof value === "string" && (PANELS as ReadonlyArray<string>).includes(value);
}

interface Head {
  version: number;
  author: string | null;
}

function isHead(value: unknown): value is Head {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>).version === "number"
  );
}

/** What the app tools can do to the open workspace. Refreshed on every render. */
interface WorkspaceControls {
  describe: () => string;
  openModel: (id: string) => Promise<string>;
  showPanel: (panel: Panel) => string;
  tryValues: (values: Record<string, unknown>) => string;
}

/**
 * Tools the agent can call while the workspace is open, so "open my bracket" or "try it 80 wide"
 * changes what the user sees. The definitions never change, so an approval the user saves holds.
 */
function workspaceTools(controls: { current: WorkspaceControls }): Array<AppTool> {
  return [
    {
      name: "get_workspace_view",
      title: "See the open workspace",
      description:
        "Describes what the user has open in the FormScript workspace: the model, its version, the panel, and slider values or code edits they have not saved.",
      inputSchema: { type: "object", properties: {} },
      run: () => Promise.resolve(controls.current.describe()),
    },
    {
      name: "open_model_in_workspace",
      title: "Open a model in the workspace",
      description:
        "Opens one of the user's models, or a shared model, in the FormScript workspace they have open.",
      inputSchema: {
        type: "object",
        properties: {
          model_id: {
            type: "string",
            description: "A model id from list_models, or a share link.",
          },
        },
        required: ["model_id"],
      },
      run: (args) => {
        if (typeof args.model_id !== "string") {
          return Promise.reject(new Error("Pass model_id as a string."));
        }
        return controls.current.openModel(args.model_id);
      },
    },
    {
      name: "show_workspace_panel",
      title: "Show a workspace panel",
      description:
        "Switches the open FormScript workspace to the library or to the open model's sliders, code, versions, share or build steps panel.",
      inputSchema: {
        type: "object",
        properties: { panel: { type: "string", enum: [...PANELS] } },
        required: ["panel"],
      },
      run: (args) => {
        if (!isPanel(args.panel)) {
          return Promise.reject(new Error(`panel must be one of ${PANELS.join(", ")}.`));
        }
        return Promise.resolve(controls.current.showPanel(args.panel));
      },
    },
    {
      name: "try_slider_values",
      title: "Try slider values",
      description:
        "Moves sliders of the model open in the FormScript workspace and shows the result without saving, so the user can look and save it themselves.",
      inputSchema: {
        type: "object",
        properties: {
          values: {
            type: "object",
            description: 'Parameter names mapped to numbers, such as {"width": 80}.',
            additionalProperties: { type: "number" },
          },
        },
        required: ["values"],
      },
      run: (args) => {
        const values = args.values;
        if (typeof values !== "object" || values === null) {
          return Promise.reject(new Error('Pass values such as {"width": 80}.'));
        }
        return Promise.resolve(controls.current.tryValues(values as Record<string, unknown>));
      },
    },
  ];
}

/**
 * The FormScript workspace inside the chat: the user's library, and an editor for one model with
 * its sliders, code, versions and sharing. Opened by open_workspace, by the agent or from the
 * host's app list.
 */
export function Workspace({ initial, host, theme, onToggleFullscreen }: WorkspaceProps) {
  const [models, setModels] = useState(initial.models);
  const live = useLiveModel<WorkspaceModel>("workspace");
  const { model, stl, parameters, changed, busy, note, setNote, setBusy, show, partNote } = live;
  const [tab, setTab] = useState<Tab>("sliders");
  /** The build steps are open in place of the editor. */
  const [building, setBuilding] = useState(false);
  const [file, setFile] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [opening, setOpening] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  /** What the last change did, such as "Saved version 6." Problems go in note instead. */
  const [message, setMessage] = useState<string | null>(null);
  const [studio, setStudio] = useState<EmbeddedStudio | null>(null);
  const studioFrame = useRef<HTMLIFrameElement>(null);
  /** A version saved elsewhere while the user had unsaved changes here. */
  const [pending, setPending] = useState<Head | null>(null);

  const marks = useSelections(stl);
  const spots = marks.selections;
  /** What the user wants changed at the marked spots. */
  const [request, setRequest] = useState("");
  const [sending, setSending] = useState(false);
  /** Checks for a new version that found none, in a row. */
  const quietChecks = useRef(0);

  const fullscreen = host.displayMode === "fullscreen";
  const canFullscreen = host.availableDisplayModes?.includes("fullscreen") ?? false;

  const present = useCallback(
    async (next: WorkspaceModel, keepTab: boolean) => {
      if (!keepTab) setBuilding(false);
      await show(next);
      setPending(null);
      setFile((current) =>
        keepTab && current && current in next.files ? current : next.entryFile,
      );
      setDrafts({});
      if (!keepTab) {
        setTab(next.parameters.length > 0 ? "sliders" : "code");
        setRequest("");
      }
      // Claude knows what is on screen, so "make it taller" means this model.
      await app
        .updateModelContext({
          content: [
            {
              type: "text",
              text: `The user has ${next.title} (model ${next.id}, ${languageName(next.language)}, version ${next.version}${next.readOnly ? ", someone else's model" : ""}) open in the FormScript workspace.${partNote()}`,
            },
          ],
        })
        .catch(() => undefined);
    },
    [show, partNote],
  );

  useEffect(() => {
    if (initial.open) void present(initial.open, false);
  }, [initial.open, present]);

  async function run<T>(work: () => Promise<T>) {
    setBusy(true);
    try {
      return await work();
    } catch (error) {
      setNote(error instanceof Error ? error.message : "That did not work. Try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function refreshLibrary() {
    const data = structured(await callTool("workspace_library", {}), "workspace");
    if (isWorkspaceData(data)) setModels(data.models);
  }

  /** Opens a model, or throws why it could not. */
  async function loadModel(id: string, keepTab = false) {
    setOpening(id);
    try {
      const next = structured(await callTool("workspace_model", { model_id: id }), "model");
      if (!isWorkspaceModel(next)) throw new Error("That model could not be opened.");
      await present(next, keepTab);
      return next;
    } finally {
      setOpening(null);
    }
  }

  async function openModel(id: string, keepTab = false) {
    try {
      await loadModel(id, keepTab);
    } catch (error) {
      setNote(error instanceof Error ? error.message : "That model could not be opened.");
    }
  }

  /** Opens a model from the inline card, in fullscreen. A click allows the request. */
  function openFromCard(id: string) {
    if (canFullscreen && !fullscreen) onToggleFullscreen();
    void openModel(id);
  }

  async function afterWrite(text: string) {
    if (!model) return;
    await openModel(model.id, true);
    setMessage(text.split("\n")[0] ?? null);
    await refreshLibrary();
  }

  async function saveValues() {
    if (!model) return;
    const version = await live.save("Set in the workspace");
    if (version !== null) await afterWrite(`Saved version ${version}.`);
  }

  async function saveCode() {
    if (!model || file === null) return;
    const content = drafts[file];
    if (content === undefined) return;
    const result = await run(() =>
      callTool("edit_file", {
        model_id: model.id,
        path: file,
        content,
        base_version: model.version,
        message: `Edited ${file} in the workspace`,
      }),
    );
    if (result) await afterWrite(textOf(result));
  }

  /** Asks the chat for a change at the marked spots. The marks and text stay if it fails. */
  async function sendRequest() {
    if (!model) return;
    setSending(true);
    setNote(null);
    setMessage(SENDING);
    // The change may land soon, so look for it often again.
    quietChecks.current = 0;
    try {
      await sendSpotRequest({ model, values: live.values, spots, request: request.trim() });
      quietChecks.current = 0;
      setRequest("");
      marks.clear();
      // Some hosts answer only after the agent has replied, when its version is already announced.
      setMessage((current) => (current === SENDING ? SENT : current));
    } catch {
      setMessage((current) => (current === SENDING ? null : current));
      setNote("The chat did not take the request. Try again.");
    } finally {
      setSending(false);
    }
  }

  function whyMarkingIsBlocked() {
    if (model?.readOnly) return "Fork this model to ask for changes";
    if (sending) return "Wait for the request to send";
    if (busy || opening !== null || !stl) return "Wait for the model to load";
    if (spots.length >= MAX_SELECTIONS) return `Up to ${MAX_SELECTIONS} spots at a time`;
    return null;
  }

  async function restore(version: number) {
    if (!model) return;
    const result = await run(() => callTool("revert", { model_id: model.id, version }));
    if (result) await afterWrite(textOf(result));
  }

  async function share(visibility: Visibility) {
    if (!model) return;
    const result = await run(() => callTool("share_model", { model_id: model.id, visibility }));
    if (result) await afterWrite(`Now ${VISIBILITY_LABELS[visibility].name.toLowerCase()}.`);
  }

  async function fork() {
    if (!model) return;
    const result = await run(() => callTool("fork_model", { model_id: model.id }));
    const id = result && /Created model (\S+?)\.?$/.exec(textOf(result))?.[1];
    if (!id) return;
    await refreshLibrary();
    await openModel(id);
  }

  async function create(language: "openscad" | "build123d") {
    const result = await run(() =>
      callTool("create_model", {
        title: "Untitled model",
        language,
        source: language === "build123d" ? PYTHON_STARTER_CODE : STARTER_CODE,
      }),
    );
    const id = result && /Created model (\S+) at/.exec(textOf(result))?.[1];
    if (!id) return;
    await refreshLibrary();
    await openModel(id);
  }

  function back() {
    live.clear();
    setMessage(null);
    setDrafts({});
    setFile(null);
  }

  const edited =
    model !== null && Object.keys(drafts).some((path) => drafts[path] !== model.files[path]);
  const dirty = edited || changed;

  // Follows versions saved elsewhere, by the agent, the Studio or the CLI, so its edits show up
  // here as it makes them. Unsaved work here is never replaced without the user's say.
  const busyRef = useRef(false);
  busyRef.current = busy || opening !== null;
  const onNewVersion = useRef<(head: Head) => void>(() => undefined);
  onNewVersion.current = (head) => {
    if (!model) return;
    if (dirty) {
      setPending(head);
      return;
    }
    void openModel(model.id, true).then(() =>
      setMessage(`${head.author ?? "Someone"} saved version ${head.version}.`),
    );
  };
  const modelId = model?.id;
  const modelVersion = model?.version;
  useEffect(() => {
    if (modelId === undefined || modelVersion === undefined) return;
    let stopped = false;
    quietChecks.current = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      if (document.visibilityState === "visible" && !busyRef.current) {
        try {
          const head = structured(await callTool("workspace_head", { model_id: modelId }), "head");
          if (isHead(head) && modelVersion !== undefined && head.version > modelVersion) {
            quietChecks.current = 0;
            if (!stopped) onNewVersion.current(head);
          } else {
            quietChecks.current++;
          }
        } catch {
          quietChecks.current++;
        }
      }
      if (!stopped) {
        timer = setTimeout(
          () => void check(),
          quietChecks.current > FOLLOW_QUIET_CHECKS ? FOLLOW_SLOW_MS : FOLLOW_MS,
        );
      }
    }
    timer = setTimeout(() => void check(), FOLLOW_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [modelId, modelVersion]);

  /** What the mesh on screen came from. A slider preview changes it, unlike `model`. */
  const onScreen = live.shape ?? model;
  const build = onScreen?.build ?? null;

  const controls = useRef<WorkspaceControls | null>(null);
  controls.current = {
    describe: () =>
      JSON.stringify({
        displayMode: host.displayMode ?? "inline",
        screen: model ? "model" : "library",
        libraryModels: models.length,
        ...(model && {
          model: {
            id: model.id,
            title: model.title,
            version: model.version,
            language: model.language,
            readOnly: model.readOnly,
            panel: building && build ? "build" : tab,
            file: file ?? model.entryFile,
            unsavedSliderValues: live.values,
            unsavedFiles: Object.keys(drafts).filter((path) => drafts[path] !== model.files[path]),
            problem: model.problem,
            ...(live.part && { selectedPart: live.part.name }),
            ...(spots.length > 0 && { markedSpots: describeSpots(spots) }),
          },
        }),
      }),
    openModel: async (id) => {
      const opened = await loadModel(id);
      return `Opened ${opened.title} (version ${opened.version}) in the workspace.`;
    },
    showPanel: (panel) => {
      if (panel === "library") {
        back();
        return "Showing the library.";
      }
      if (!model) throw new Error("No model is open. Open one first.");
      if (model.readOnly && (panel === "versions" || panel === "share")) {
        throw new Error(`Someone else's model has no ${panel} panel.`);
      }
      if (panel === "build") {
        if (!build) throw new Error(`${model.title} has no build steps yet.`);
        setBuilding(true);
        return "Showing the build steps.";
      }
      setBuilding(false);
      setTab(panel);
      return `Showing ${panel}.`;
    },
    tryValues: (values) => {
      if (!model) throw new Error("No model is open. Open one first.");
      const known = new Map(model.parameters.map((parameter) => [parameter.name, parameter]));
      const update: Record<string, number> = {};
      const problems: Array<string> = [];
      for (const [name, value] of Object.entries(values)) {
        const parameter = known.get(name);
        if (!parameter) problems.push(`no slider named ${name}`);
        else if (typeof value !== "number" || !Number.isFinite(value))
          problems.push(`${name} needs a number`);
        else update[name] = Math.min(parameter.max, Math.max(parameter.min, value));
      }
      if (problems.length > 0) {
        const names = [...known.keys()].join(", ") || "none";
        throw new Error(`Nothing moved: ${problems.join("; ")}. Sliders: ${names}.`);
      }
      setBuilding(false);
      setTab("sliders");
      live.tryValues(update);
      const summary = Object.entries(update)
        .map(([name, value]) => `${name} = ${value}`)
        .join(", ");
      return `Previewing ${summary} on ${model.title}. Not saved; the user can save it.`;
    },
  };

  useEffect(() => {
    const ref = controls as { current: WorkspaceControls };
    setAppTools(workspaceTools(ref));
    return () => setAppTools([]);
  }, []);

  const openStudio = model?.studioUrl
    ? () => void app.openLink({ url: model.studioUrl ?? "" })
    : null;

  /** Opens the full Studio inside the workspace, or in a browser where the host will not. */
  async function editInStudio() {
    if (!model || model.readOnly || !model.studioUrl) return;
    if (!hostAllowsFrame(new URL(model.studioUrl).origin)) {
      openStudio?.();
      return;
    }
    const result = await run(() => callTool("studio_sign_in", { model_id: model.id }));
    const next = result && structured(result, "studio");
    if (isEmbeddedStudio(next)) setStudio(next);
  }

  function closeStudio() {
    setStudio(null);
    // The Studio saves versions of its own; show the newest.
    if (model) void openModel(model.id, true);
  }

  // The embed page says when it is ready, and the token goes to its origin only, once.
  useEffect(() => {
    if (!studio) return;
    let sent = false;
    function onMessage(event: MessageEvent) {
      const frame = studioFrame.current?.contentWindow;
      if (sent || !studio || !frame || event.source !== frame) return;
      if (event.origin !== studio.origin) return;
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      if ((data as Record<string, unknown>).type !== EMBED_READY) return;
      sent = true;
      frame.postMessage({ type: EMBED_SIGN_IN, token: studio.token }, studio.origin);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [studio]);

  const status = pending ? (
    <div role="status" className="border-line flex items-center gap-2 border-b px-3 py-2 text-sm">
      <p className="min-w-0 flex-1">
        {pending.author ?? "Someone"} saved version {pending.version}. Loading it drops your unsaved
        changes.
      </p>
      <button type="button" className="btn" onClick={() => model && void openModel(model.id, true)}>
        Load it
      </button>
    </div>
  ) : note ? (
    <p role="status" className="alert m-3 text-sm">
      {note}
    </p>
  ) : (
    message && (
      <p role="status" className="text-muted mx-3 mt-2 text-sm">
        {message}
      </p>
    )
  );

  // In the conversation: a short card that leads into the workspace.
  if (!fullscreen) {
    if (initial.open && !model) return <CardSkeleton />;
    return (
      <main className="bg-surface">
        <header className="border-line flex items-center gap-2 border-b px-3 py-2">
          <h1 className="min-w-0 flex-1 truncate font-semibold">
            {model ? (
              <>
                {model.title}{" "}
                <span className="text-muted text-sm font-normal">v{model.version}</span>
              </>
            ) : (
              <>
                FormScript{" "}
                <span className="text-muted text-sm font-normal">
                  {models.length} model{models.length === 1 ? "" : "s"}
                </span>
              </>
            )}
          </h1>
          {canFullscreen ? (
            <button type="button" className="btn btn-primary" onClick={onToggleFullscreen}>
              Open workspace
            </button>
          ) : (
            openStudio && (
              <button type="button" className="btn" onClick={openStudio}>
                Open in FormScript
              </button>
            )
          )}
        </header>
        {status}
        {model ? (
          <div className="h-72 sm:h-96">
            <ModelView
              stl={stl}
              key={model.id}
              onSelectPart={live.selectPart}
              firstSelected={live.part?.name ?? null}
              shape={onScreen ?? model}
              isCompiling={busy}
              tapToTurn
              compact
              theme={theme}
            />
          </div>
        ) : models.length === 0 ? (
          <p className="text-muted p-3 text-sm">No models yet. Open the workspace to start one.</p>
        ) : (
          <ul className="divide-line divide-y">
            {models.slice(0, INLINE_MODELS).map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  className="hover:bg-raised flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left"
                  onClick={() => openFromCard(row.id)}
                >
                  <span className="min-w-0 flex-1 truncate">{row.title}</span>
                  <span className="text-muted shrink-0 text-xs">
                    v{row.version} · {ago(row.updatedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </main>
    );
  }

  const doneButton = canFullscreen && host.availableDisplayModes?.includes("inline") && (
    <button type="button" className="btn" onClick={onToggleFullscreen}>
      Done
    </button>
  );

  if (!model) {
    const words = filter.trim().toLowerCase();
    const shown = words ? models.filter((row) => row.title.toLowerCase().includes(words)) : models;
    return (
      <main className="bg-surface flex h-dvh flex-col" style={safeAreaStyle(host)}>
        <header className="border-line flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <h1 className="min-w-0 flex-1 truncate font-semibold">Your models</h1>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void create("openscad")}
          >
            New model
          </button>
          <button
            type="button"
            className="btn max-sm:hidden"
            disabled={busy}
            onClick={() => void create("build123d")}
          >
            New build123d model
          </button>
          {doneButton}
        </header>
        {status}
        <div className="min-h-0 flex-1 overflow-auto p-3">
          {models.length > 6 && (
            <label className="mb-3 block max-w-sm">
              <span className="sr-only">Find a model</span>
              <input
                type="search"
                className="field w-full"
                placeholder="Find a model"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            </label>
          )}
          {models.length === 0 ? (
            <p className="text-muted text-sm">
              No models yet. Start one here, or ask Claude to make one for you.
            </p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {shown.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    className="panel hover:bg-raised flex w-full flex-col items-start gap-1 p-3 text-left"
                    disabled={opening !== null}
                    aria-busy={opening === row.id}
                    onClick={() => void openModel(row.id)}
                  >
                    <span className="w-full truncate font-semibold">{row.title}</span>
                    <span className="text-muted text-xs">
                      {languageName(row.language)} · v{row.version} · {ago(row.updatedAt)}
                      {row.visibility !== "private" &&
                        ` · ${isVisibility(row.visibility) ? VISIBILITY_LABELS[row.visibility].name : row.visibility}`}
                    </span>
                    {opening === row.id && <span className="text-muted text-xs">Opening…</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </main>
    );
  }

  if (studio) {
    return (
      <main className="bg-surface flex h-dvh flex-col" style={safeAreaStyle(host)}>
        <header className="border-line flex items-center gap-2 border-b px-3 py-2">
          <button
            type="button"
            className="btn"
            onClick={closeStudio}
            aria-label="Back to the workspace"
          >
            <span aria-hidden="true">←</span>
            <span className="max-sm:hidden">Workspace</span>
          </button>
          <h1 className="min-w-0 flex-1 truncate font-semibold">
            {model.title} <span className="text-muted text-sm font-normal">Studio</span>
          </h1>
          {openStudio && (
            <button type="button" className="btn" onClick={openStudio}>
              <span>
                Open<span className="max-sm:hidden"> in a browser</span>
              </span>
            </button>
          )}
          {doneButton}
        </header>
        <iframe
          ref={studioFrame}
          title={`${model.title} in the FormScript Studio`}
          src={studio.url}
          className="min-h-0 w-full flex-1 border-0"
        />
      </main>
    );
  }

  const download = hostDownload();
  const currentFile = file ?? model.entryFile;
  const source = drafts[currentFile] ?? model.files[currentFile] ?? "";
  const tabs: Array<Tab> = model.readOnly
    ? ["sliders", "code"]
    : ["sliders", "code", "versions", "share"];

  return (
    <main className="bg-surface flex h-dvh flex-col" style={safeAreaStyle(host)}>
      <header className="border-line flex items-center gap-2 border-b px-3 py-2">
        <button type="button" className="btn" onClick={back} aria-label="Back to your models">
          <span aria-hidden="true">←</span>
          <span className="max-sm:hidden">Models</span>
        </button>
        <h1 className="min-w-0 flex-1 truncate font-semibold">
          {model.title} <span className="text-muted text-sm font-normal">v{model.version}</span>
        </h1>
        {model.readOnly ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void fork()}
          >
            Fork
          </button>
        ) : (
          changed && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void saveValues()}
            >
              <span>
                Save<span className="max-sm:hidden"> as new version</span>
              </span>
            </button>
          )
        )}
        {model.readOnly
          ? openStudio && (
              <button type="button" className="btn max-md:hidden" onClick={openStudio}>
                Open in FormScript
              </button>
            )
          : model.studioUrl &&
            !(building && build) && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void editInStudio()}
              >
                Studio
              </button>
            )}
        {building && build && (
          <button type="button" className="btn" onClick={() => setBuilding(false)}>
            Back to 3D
          </button>
        )}
        {doneButton}
      </header>
      {status}
      {building && build && onScreen ? (
        <div className="min-h-0 flex-1">
          <BuildIt
            stl={stl}
            key={model.id}
            model={onScreen}
            build={build}
            previewing={changed}
            theme={theme}
            fill
          />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,45fr)_minmax(0,55fr)] max-sm:has-[.viewport-panels_.is-wide]:grid-rows-[minmax(0,3fr)_minmax(0,1fr)] sm:grid-cols-[minmax(0,1fr)_22rem] sm:grid-rows-1">
          <div className="flex min-h-0 flex-col">
            <div className="min-h-0 flex-1">
              <ModelView
                stl={stl}
                key={model.id}
                takeApart
                onSelectPart={live.selectPart}
                firstSelected={live.part?.name ?? null}
                shape={onScreen ?? model}
                isCompiling={busy || opening !== null}
                theme={theme}
                compact={isNarrow()}
                title={model.title}
                {...(build && { onBuild: () => setBuilding(true) })}
                {...(canSendRequests() && {
                  selecting: {
                    selections: spots,
                    onSelect: marks.add,
                    blockedReason: whyMarkingIsBlocked(),
                  },
                })}
                {...(download && { onDownload: download })}
              />
            </div>
            {spots.length > 0 && (
              <SpotBar
                ids={spots.map(({ id }) => id)}
                request={request}
                sending={sending}
                onChange={setRequest}
                onRemove={marks.remove}
                onSend={() => void sendRequest()}
              />
            )}
          </div>
          <section className="border-line flex min-h-0 flex-col border-t sm:border-t-0 sm:border-l">
            <div role="tablist" className="border-line flex gap-1 overflow-x-auto border-b p-2">
              {tabs.map((name) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  aria-selected={tab === name}
                  aria-pressed={tab === name}
                  className="btn btn-tool"
                  onClick={() => setTab(name)}
                >
                  {TAB_LABELS[name]}
                </button>
              ))}
            </div>
            <div role="tabpanel" className="min-h-0 flex-1 overflow-auto p-3">
              {tab === "sliders" &&
                (parameters.length === 0 ? (
                  <p className="text-muted text-sm">
                    This model has no sliders. Declare a dimension such as{" "}
                    <code>width = 40; // [10:1:100]</code> to get one.
                  </p>
                ) : (
                  <>
                    <ParameterSliders
                      parameters={parameters}
                      disabled={busy && !changed}
                      onChange={live.change}
                    />
                    {model.readOnly && changed && (
                      <p className="text-muted mt-3 text-sm">
                        Fork this model to keep these values.
                      </p>
                    )}
                  </>
                ))}
              {tab === "code" && (
                <div className="flex h-full min-h-64 flex-col gap-2">
                  <div className="flex items-center gap-2">
                    {Object.keys(model.files).length > 1 ? (
                      <label className="min-w-0 flex-1">
                        <span className="sr-only">File</span>
                        <select
                          className="field w-full"
                          value={currentFile}
                          onChange={(event) => setFile(event.target.value)}
                        >
                          {Object.keys(model.files).map((path) => (
                            <option key={path} value={path}>
                              {path}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <span className="label min-w-0 flex-1 truncate">{currentFile}</span>
                    )}
                    {!model.readOnly && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy || !edited}
                        onClick={() => void saveCode()}
                      >
                        Save
                      </button>
                    )}
                  </div>
                  <textarea
                    aria-label={`Code of ${currentFile}`}
                    className="field min-h-48 flex-1 resize-none font-mono text-xs leading-relaxed"
                    spellCheck={false}
                    readOnly={model.readOnly}
                    value={source}
                    onChange={(event) =>
                      setDrafts((current) => ({ ...current, [currentFile]: event.target.value }))
                    }
                  />
                </div>
              )}
              {tab === "versions" && (
                <ol className="divide-line divide-y">
                  {model.versions.map((version) => (
                    <li key={version.number} className="flex items-start gap-2 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm">
                          <span className="font-semibold">v{version.number}</span>{" "}
                          {version.message || "No message"}
                        </p>
                        <p className="text-muted text-xs">
                          {version.author} · {ago(version.createdAt)}
                          {version.check === "failed" && " · did not compile"}
                        </p>
                      </div>
                      {version.number !== model.version && (
                        <button
                          type="button"
                          className="btn shrink-0"
                          disabled={busy}
                          onClick={() => void restore(version.number)}
                        >
                          Restore
                        </button>
                      )}
                    </li>
                  ))}
                </ol>
              )}
              {tab === "share" && (
                <ShareSettings
                  key={model.id}
                  current={model.visibility}
                  shareUrl={model.shareUrl}
                  busy={busy}
                  onApply={(visibility) => void share(visibility)}
                />
              )}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}

interface ShareSettingsProps {
  current: string;
  shareUrl: string | null;
  busy: boolean;
  onApply: (visibility: Visibility) => void;
}

/** Who can see the model. Applying is a separate step, so nothing goes public by a stray tap. */
function ShareSettings({ current, shareUrl, busy, onApply }: ShareSettingsProps) {
  const [choice, setChoice] = useState<Visibility>(isVisibility(current) ? current : "private");
  return (
    <div className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-2">
        <legend className="label mb-1">Who can see it</legend>
        {VISIBILITIES.map((visibility) => (
          <label key={visibility} className="flex min-h-11 items-start gap-2">
            <input
              type="radio"
              name="visibility"
              className="mt-1"
              checked={choice === visibility}
              onChange={() => setChoice(visibility)}
            />
            <span>
              <span className="block text-sm font-semibold">
                {VISIBILITY_LABELS[visibility].name}
              </span>
              <span className="text-muted block text-xs">
                {VISIBILITY_LABELS[visibility].description}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <button
        type="button"
        className="btn btn-primary self-start"
        disabled={busy || choice === current}
        onClick={() => onApply(choice)}
      >
        {choice === "public" ? "Make public" : "Apply"}
      </button>
      {shareUrl && (
        <p className="text-sm">
          <span className="label block">Share link</span>
          <span className="font-mono text-xs break-all select-all">{shareUrl}</span>
        </p>
      )}
    </div>
  );
}
