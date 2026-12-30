import { useCallback, useRef, useState } from "react";
import { roundVec3 } from "../lib/selection";
import { partSize } from "../lib/take-apart";
import { isViewerModel } from "../lib/viewer";
import { app, callTool, downloadMesh, rememberState, savedState, structured, textOf } from "./host";
import type { Point3 } from "../lib/kernel";
import type { ShownPart } from "../lib/take-apart";
import type { ViewerModel, ViewerStress } from "../lib/viewer";
import type { PartStress } from "../lib/viewport-parts";

const PREVIEW_DEBOUNCE_MS = 350;

/** The colours of a stress test. The model is still worth showing without them. */
async function downloadStress({ part, valuesUrl, peakMpa }: ViewerStress) {
  try {
    return { part, peakMpa, values: new Float32Array(await downloadMesh(valuesUrl)) };
  } catch {
    return null;
  }
}

/** For the agent: what "this part" means. */
function describePart(part: ShownPart) {
  const { min, max } = part.stats.boundingBox;
  const place = ({ x, y, z }: Point3) => `[${roundVec3([x, y, z]).join(", ")}]`;
  return `The user selected the part "${part.name}" in the 3D view: ${partSize(part)}, from ${place(min)} to ${place(max)}. Words such as "this" and "this part" mean it.`;
}

/**
 * One model on screen: its mesh, and slider values the user is trying. Moving a slider compiles
 * a preview on the server without saving; save() keeps the values as a new version.
 */
export function useLiveModel<T extends ViewerModel>(viewName: string) {
  const [model, setModel] = useState<T | null>(null);
  const [stl, setStl] = useState<ArrayBuffer | null>(null);
  /** The server's answer the mesh came from. Sliders can change the parts, unlike `model`. */
  const [shape, setShape] = useState<ViewerModel | null>(null);
  const [stress, setStress] = useState<PartStress | null>(null);
  const [part, setPart] = useState<ShownPart | null>(null);
  /** The same part, for what is sent after a wait. */
  const partRef = useRef<ShownPart | null>(null);
  const [values, setValues] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(0);
  const shownId = useRef<string | null>(null);

  const loadMesh = useCallback(async (next: ViewerModel) => {
    setNote(next.problem);
    if (!next.stlUrl) {
      setStl(null);
      setShape(null);
      return;
    }
    try {
      const [mesh, colors] = await Promise.all([
        downloadMesh(next.stlUrl),
        next.stress ? downloadStress(next.stress) : null,
      ]);
      setStl(mesh);
      setStress(colors);
      setShape(next);
      // The same part in the new mesh, which may have another size or be gone.
      const kept = next.parts.find(({ name }) => name === partRef.current?.name) ?? null;
      partRef.current = kept;
      setPart(kept);
    } catch (error) {
      setNote(error instanceof Error ? error.message : "Could not load the mesh.");
    }
  }, []);

  /** Shows a model as saved, or as ChatGPT remembers the user left it. */
  const show = useCallback(
    async (next: T) => {
      latest.current++;
      clearTimeout(timer.current);
      if (shownId.current !== next.id) {
        shownId.current = next.id;
        partRef.current = null;
        setPart(null);
      }
      setModel(next);
      setStl(null);
      setShape(null);
      const saved = savedState();
      const restore = saved?.modelId === next.id && saved.version === next.version;
      setValues(restore ? saved.values : {});
      setBusy(false);
      await loadMesh(next);
    },
    [loadMesh],
  );

  /** Back to no model, such as when the user returns to the library. */
  const clear = useCallback(() => {
    latest.current++;
    clearTimeout(timer.current);
    shownId.current = null;
    partRef.current = null;
    setPart(null);
    setModel(null);
    setStl(null);
    setShape(null);
    setValues({});
    setNote(null);
    setBusy(false);
  }, []);

  /** Tells the agent what is on screen, so it can pick up from there. Replaces what it was told. */
  async function tell(current: T, tried: Record<string, number>) {
    const summary = Object.entries(tried)
      .map(([name, value]) => `${name} = ${value}`)
      .join(", ");
    const about = `${current.title} (model ${current.id}, version ${current.version})`;
    const text = summary
      ? `In the FormScript ${viewName} the user is previewing ${about} with ${summary}. This is not saved yet.`
      : `The user has ${about} open in the FormScript ${viewName}.`;
    await app.updateModelContext({
      content: [{ type: "text", text: `${text}${partNote()}` }],
    });
  }

  /** What to add to a description of the model for the agent. Empty when no part is selected. */
  const partNote = useCallback(
    () => (partRef.current ? ` ${describePart(partRef.current)}` : ""),
    [],
  );

  function selectPart(next: ShownPart | null) {
    partRef.current = next;
    setPart(next);
    // Hosts without model context still show the part.
    if (model) tell(model, values).catch(() => undefined);
  }

  async function preview(current: T, nextValues: Record<string, number>) {
    const request = ++latest.current;
    setBusy(true);
    try {
      const result = await callTool("preview_params", {
        model_id: current.id,
        values: nextValues,
      });
      const next = structured(result, "model");
      if (request !== latest.current) return;
      if (isViewerModel(next)) await loadMesh(next);
      await tell(current, nextValues);
    } catch {
      setNote("Could not preview those values.");
    } finally {
      if (request === latest.current) setBusy(false);
    }
  }

  function change(name: string, value: number) {
    tryValues({ [name]: value });
  }

  /** Moves several sliders at once and previews them together. */
  function tryValues(update: Record<string, number>) {
    if (!model) return;
    const nextValues = { ...values, ...update };
    setValues(nextValues);
    rememberState({ modelId: model.id, version: model.version, values: nextValues });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void preview(model, nextValues), PREVIEW_DEBOUNCE_MS);
  }

  /** Saves the tried values as a new version. Returns the new version's number. */
  async function save(message: string) {
    if (!model) return null;
    setBusy(true);
    try {
      const result = await callTool("set_params", { model_id: model.id, values, message });
      const saved = /version (\d+)/.exec(textOf(result));
      if (!saved?.[1]) return null;
      setNote(null);
      const version = Number(saved[1]);
      const parameters = model.parameters.map((parameter) => ({
        ...parameter,
        value: values[parameter.name] ?? parameter.value,
      }));
      setModel({ ...model, version, parameters });
      setValues({});
      rememberState({ modelId: model.id, version, values: {} });
      return version;
    } catch (error) {
      setNote(error instanceof Error ? error.message : "Could not save. Try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  const parameters = (model?.parameters ?? []).map((parameter) => ({
    ...parameter,
    value: values[parameter.name] ?? parameter.value,
  }));

  return {
    model,
    stl,
    shape,
    stress,
    part,
    partNote,
    selectPart,
    values,
    parameters,
    changed: Object.keys(values).length > 0,
    busy,
    setBusy,
    note,
    setNote,
    show,
    clear,
    change,
    tryValues,
    save,
  };
}
