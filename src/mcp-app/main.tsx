import { applyDocumentTheme } from "@modelcontextprotocol/ext-apps";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { isViewerModel } from "../lib/viewer";
import { app, applyHostStyles, connect, deviceTheme, structured, textOf } from "./host";
import { CardSkeleton, Viewer } from "./Viewer";
import { Workspace, isWorkspaceData } from "./Workspace";
import "./viewer.css";
import type { Theme } from "./host";
import type { WorkspaceData } from "./Workspace";
import type { ViewerModel } from "../lib/viewer";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

type Mounted =
  | { kind: "model"; model: ViewerModel; startWithBuild: boolean }
  | { kind: "workspace"; data: WorkspaceData };

/** What the tool that opened this view returned: one model, or the workspace. */
function mountedFrom(result: { structuredContent?: unknown }): Mounted | null {
  const data = structured(result, "workspace");
  if (isWorkspaceData(data)) return { kind: "workspace", data };
  const model = structured(result, "model");
  if (!isViewerModel(model)) return null;
  return { kind: "model", model, startWithBuild: structured(result, "view") === "build" };
}

/** Connects to the host and shows whichever view the tool result asks for. */
function Root() {
  const [host, setHost] = useState<McpUiHostContext>({});
  const [theme, setTheme] = useState<Theme>(deviceTheme);
  const [mounted, setMounted] = useState<Mounted | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    app.addEventListener("toolresult", (result) => {
      const next = mountedFrom(result);
      if (next) setMounted(next);
      else if (result.isError) setProblem(textOf(result) || "That did not work.");
    });
    app.addEventListener("hostcontextchanged", (update) => {
      applyHostStyles(update);
      if (update.theme) setTheme(update.theme);
      setHost((current) => ({ ...current, ...update }));
    });
    applyDocumentTheme(deviceTheme());
    void connect()
      .then(() => {
        const context = app.getHostContext() ?? {};
        applyHostStyles(context);
        if (context.theme) setTheme(context.theme);
        setHost(context);
      })
      .catch(() => setProblem("Could not connect to the chat app."));
  }, []);

  /** Must run inside a click: hosts refuse fullscreen without one. */
  function toggleFullscreen() {
    const fullscreen = host.displayMode === "fullscreen";
    app
      .requestDisplayMode({ mode: fullscreen ? "inline" : "fullscreen" })
      .then((result) => setHost((current) => ({ ...current, displayMode: result.mode })))
      .catch(() => setProblem("This app cannot show FormScript full screen."));
  }

  if (problem && !mounted) {
    return (
      <p role="alert" className="alert m-3 text-sm">
        {problem}
      </p>
    );
  }
  if (!mounted) return <CardSkeleton />;
  return mounted.kind === "model" ? (
    <Viewer
      initial={mounted.model}
      startWithBuild={mounted.startWithBuild}
      host={host}
      theme={theme}
      onToggleFullscreen={toggleFullscreen}
    />
  ) : (
    <Workspace
      initial={mounted.data}
      host={host}
      theme={theme}
      onToggleFullscreen={toggleFullscreen}
    />
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  );
}
