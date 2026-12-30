import { useEffect, useState } from "react";
import { ParameterSliders } from "../components/ParameterSliders";
import { app, hostDownload, isNarrow, safeAreaStyle } from "./host";
import { ModelView } from "./ModelView";
import { useLiveModel } from "./useLiveModel";
import type { Theme } from "./host";
import type { ViewerModel } from "../lib/viewer";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

interface ViewerProps {
  initial: ViewerModel;
  host: McpUiHostContext;
  theme: Theme;
  onToggleFullscreen: () => void;
}

/** One model, opened by show_model: a card in the chat, with sliders in fullscreen. */
export function Viewer({ initial, host, theme, onToggleFullscreen }: ViewerProps) {
  const live = useLiveModel<ViewerModel>("viewer");
  const { model, stl, shape, parameters, changed, busy, note, show } = live;
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    void show(initial);
  }, [initial, show]);

  if (!model) return <CardSkeleton />;

  const fullscreen = host.displayMode === "fullscreen";
  const download = hostDownload();
  const canFullscreen = host.availableDisplayModes?.includes("fullscreen") ?? false;
  const openStudio = model.studioUrl
    ? () => void app.openLink({ url: model.studioUrl ?? "" })
    : null;

  const status = note ? (
    <p role="status" className="alert m-3 text-sm">
      {note}
    </p>
  ) : (
    saved && (
      <p role="status" className="text-muted mx-3 mt-2 text-sm">
        {saved}
      </p>
    )
  );

  async function save() {
    const version = await live.save("Set in the chat viewer");
    setSaved(version === null ? null : `Saved version ${version}.`);
  }

  const sliders = (
    <>
      <ParameterSliders
        parameters={parameters}
        disabled={busy && !changed}
        onChange={live.change}
      />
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

  const openButton = openStudio && (
    <button type="button" className="btn" onClick={openStudio}>
      <span>
        Open<span className="max-sm:hidden"> in FormScript</span>
      </span>
    </button>
  );

  if (fullscreen) {
    // The app's own room: sliders, the viewport's tools, and a way back to the chat.
    return (
      <main className="bg-surface flex h-dvh flex-col" style={safeAreaStyle(host)}>
        <header className="border-line flex items-center gap-2 border-b px-3 py-2">
          {title}
          {saveButton}
          {openStudio && (
            <button type="button" className="btn max-sm:hidden" onClick={openStudio}>
              Open in FormScript
            </button>
          )}
          <button type="button" className="btn" onClick={onToggleFullscreen}>
            Done
          </button>
        </header>
        {status}
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_18rem] sm:grid-rows-1">
          <div className="min-h-0">
            <ModelView
              stl={stl}
              shape={shape ?? model}
              stress={live.stress}
              takeApart
              onSelectPart={live.selectPart}
              firstSelected={live.part?.name ?? null}
              isCompiling={busy}
              theme={theme}
              compact={isNarrow()}
              title={model.title}
              {...(download && { onDownload: download })}
            />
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
      <ModelView
        stl={stl}
        shape={shape ?? model}
        stress={live.stress}
        onSelectPart={live.selectPart}
        firstSelected={live.part?.name ?? null}
        isCompiling={busy}
        tapToTurn
        compact
        theme={theme}
      />
    </div>
  );

  if (canFullscreen) {
    return (
      <main className="bg-surface">
        <header className="border-line flex items-center gap-2 border-b px-3 py-2">
          {title}
          {openButton}
          <button type="button" className="btn btn-primary" onClick={onToggleFullscreen}>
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
        {saveButton || openButton}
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

/** Shaped like the card, so the chat does not jump when the model arrives. */
export function CardSkeleton() {
  return (
    <main className="bg-surface" aria-busy="true">
      <div className="border-line flex items-center gap-2 border-b px-3 py-2">
        <div className="skeleton h-5 w-40" />
        <div className="skeleton ml-auto h-8 w-20" />
      </div>
      <div className="skeleton h-72 sm:h-96" />
      <p className="sr-only">Loading…</p>
    </main>
  );
}
