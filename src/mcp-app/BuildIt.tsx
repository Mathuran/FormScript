import { useState } from "react";
import { partStl } from "../lib/kernel";
import { downloadFile, meshFile } from "../lib/mesh-file";
import { partSize } from "../lib/take-apart";
import { BuildStage } from "./BuildStage";
import { app, hostDownload } from "./host";
import { SEND_TIMEOUT_MS, canSendRequests } from "./spot-request";
import type { MeshFormat } from "../lib/mesh-file";
import type { ViewerBuild, ViewerModel, ViewerPart } from "../lib/viewer";
import type { Theme } from "./host";

interface BuildItProps {
  /** Null while the mesh loads. */
  stl: ArrayBuffer | null;
  /** The model behind that mesh. A slider preview can change its parts. */
  model: Pick<ViewerModel, "id" | "title" | "version" | "readOnly" | "parts">;
  build: ViewerBuild;
  /** The mesh shows slider values that are not saved. */
  previewing: boolean;
  theme: Theme;
  /** Fill the parent and scroll inside it. Otherwise the view is as tall as its content. */
  fill: boolean;
}

const FORMATS: ReadonlyArray<MeshFormat> = ["3mf", "stl"];

/** How to build a design: what to print and buy, then each step in 3D. */
export function BuildIt({ stl, model, build, previewing, theme, fill }: BuildItProps) {
  /** The step on screen, or null for the list of what is needed. */
  const [step, setStep] = useState<number | null>(null);
  const { steps } = build;
  // A newer plan can have fewer steps than the one the user was in.
  const at = step === null ? null : Math.min(step, steps.length - 1);
  const current = at === null ? undefined : steps[at];

  return (
    <div
      className={
        fill
          ? "grid h-full min-h-0 grid-rows-[minmax(0,45fr)_minmax(0,55fr)] sm:grid-cols-[minmax(0,1fr)_22rem] sm:grid-rows-1"
          : ""
      }
    >
      <div className={fill ? "min-h-0" : "h-64 sm:h-80"}>
        {stl ? (
          <BuildStage
            stl={stl}
            parts={model.parts}
            steps={steps}
            step={at}
            theme={theme}
            tapToTurn={!fill}
          />
        ) : model.parts.length > 0 ? (
          <div className="skeleton h-full" />
        ) : (
          <p className="text-muted flex h-full items-center justify-center p-8 text-center text-sm">
            The design has no shape to show right now.
          </p>
        )}
      </div>
      <section
        aria-label="Build it"
        className={`border-line flex flex-col border-t ${fill ? "min-h-0 sm:border-t-0 sm:border-l" : ""}`}
      >
        <div className={`flex flex-col gap-4 p-3 ${fill ? "min-h-0 flex-1 overflow-auto" : ""}`}>
          {build.outdated && <Outdated model={model} previewing={previewing} />}
          {at !== null && current ? (
            <div aria-live="polite" className="flex flex-col gap-2">
              <p className="label">
                Step {at + 1} of {steps.length}
              </p>
              <h2 className="font-semibold">{current.title}</h2>
              {current.text && <p className="text-sm whitespace-pre-line">{current.text}</p>}
              {current.parts && current.parts.length > 0 && (
                <p className="text-muted text-sm">Highlighted: {current.parts.join(", ")}</p>
              )}
            </div>
          ) : (
            <Needed stl={stl} model={model} build={build} onOpenStep={setStep} />
          )}
        </div>
        <nav aria-label="Build steps" className="border-line flex gap-2 border-t p-3">
          {at === null ? (
            <button type="button" className="btn btn-primary ml-auto" onClick={() => setStep(0)}>
              Start building
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn"
                onClick={() => setStep(at === 0 ? null : at - 1)}
              >
                {at === 0 ? "What you need" : "Back"}
              </button>
              <button
                type="button"
                className="btn btn-primary ml-auto"
                onClick={() => setStep(at === steps.length - 1 ? null : at + 1)}
              >
                {at === steps.length - 1 ? "Finish" : "Next step"}
              </button>
            </>
          )}
        </nav>
      </section>
    </div>
  );
}

interface NeededProps {
  stl: ArrayBuffer | null;
  model: BuildItProps["model"];
  build: ViewerBuild;
  onOpenStep: (step: number) => void;
}

/** The parts to make with their files, the shopping list and the steps at a glance. */
function Needed({ stl, model, build, onOpenStep }: NeededProps) {
  const [problem, setProblem] = useState<string | null>(null);

  async function download(part: ViewerPart, format: MeshFormat) {
    if (!stl) return;
    setProblem(null);
    const title = model.parts.length > 1 ? `${model.title} ${part.name}` : model.title;
    try {
      const file = await meshFile(partStl(stl, part), format, title);
      (hostDownload() ?? downloadFile)(file);
    } catch {
      setProblem(`The .${format.toUpperCase()} file could not be made.`);
    }
  }

  return (
    <>
      <section>
        <h2 className="label mb-1">Parts to print</h2>
        <ul className="divide-line divide-y">
          {model.parts.map((part) => (
            <li key={part.name} className="flex items-center gap-2 py-2">
              <div className="min-w-0 flex-1 text-sm">
                <p className="break-words">
                  {part.quantity ?? 1} × {part.name}
                </p>
                <p className="text-muted text-xs">{partSize(part)}</p>
              </div>
              {FORMATS.map((format) => (
                <button
                  key={format}
                  type="button"
                  className="btn"
                  disabled={!stl}
                  aria-label={`Download ${part.name} as ${format.toUpperCase()}`}
                  onClick={() => void download(part, format)}
                >
                  .{format.toUpperCase()}
                </button>
              ))}
            </li>
          ))}
        </ul>
        {problem && (
          <p role="alert" className="alert">
            {problem}
          </p>
        )}
      </section>
      {build.items.length > 0 && (
        <section>
          <h2 className="label mb-1">Things to buy</h2>
          <ul className="divide-line divide-y text-sm">
            {build.items.map((item, index) => (
              <li key={index} className="py-2">
                {item.quantity} × {item.name}
                {item.note && <span className="text-muted block text-xs">{item.note}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2 className="label mb-1">Steps</h2>
        <ol className="divide-line divide-y">
          {build.steps.map(({ title }, index) => (
            <li key={index}>
              <button
                type="button"
                className="hover:bg-raised flex min-h-11 w-full gap-2 py-2 text-left text-sm"
                onClick={() => onOpenStep(index)}
              >
                <span className="text-muted">{index + 1}.</span>
                <span className="min-w-0 break-words">{title}</span>
              </button>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

interface OutdatedProps {
  model: BuildItProps["model"];
  previewing: boolean;
}

/** Says that the steps may not fit the design any more, and offers to have them updated. */
function Outdated({ model, previewing }: OutdatedProps) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const { id, title, version } = model;

  async function ask() {
    setState("sending");
    const request = `The design of ${title} (model ${id}, version ${version}) changed after its build steps were written. Check the steps and the shopping list against the current parts, update them, and show me the result.`;
    try {
      const result = await app.sendMessage(
        { role: "user", content: [{ type: "text", text: request }] },
        { timeout: SEND_TIMEOUT_MS },
      );
      setState(result.isError ? "failed" : "sent");
    } catch {
      setState("failed");
    }
  }

  if (previewing) {
    return (
      <p role="status" className="alert">
        These steps were written for the saved sizes, so they may not fit the ones you are trying.
      </p>
    );
  }
  return (
    <div role="status" className="flex flex-col items-start gap-2">
      <p className="alert">
        The design changed after these steps were written, so they may be out of date.
      </p>
      {!model.readOnly && canSendRequests() && state !== "sent" && (
        <button
          type="button"
          className="btn"
          disabled={state === "sending"}
          onClick={() => void ask()}
        >
          {state === "sending" ? "Asking…" : "Ask Claude to update them"}
        </button>
      )}
      {state === "sent" && <p className="text-muted text-sm">Sent to the chat.</p>}
      {state === "failed" && (
        <p className="alert">The chat did not take the request. Try again, or ask in the chat.</p>
      )}
    </div>
  );
}
