import { useCallback, useRef, useState } from "react";
import { isViewerModel } from "../lib/viewer";
import { app, callTool, downloadMesh, rememberState, savedState, structured, textOf } from "./host";
import type { ViewerModel } from "../lib/viewer";

const PREVIEW_DEBOUNCE_MS = 350;

/**
 * One model on screen: its mesh, and slider values the user is trying. Moving a slider compiles
 * a preview on the server without saving; save() keeps the values as a new version.
 */
export function useLiveModel<T extends ViewerModel>(viewName: string) {
  const [model, setModel] = useState<T | null>(null);
  const [stl, setStl] = useState<ArrayBuffer | null>(null);
  /** The server's answer the mesh came from. Sliders can change the parts, unlike `model`. */
  const [shape, setShape] = useState<ViewerModel | null>(null);
  const [values, setValues] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(0);

  const loadMesh = useCallback(async (next: ViewerModel) => {
    setNote(next.problem);
    if (!next.stlUrl) {
      setStl(null);
      return;
    }
    try {
      const mesh = await downloadMesh(next.stlUrl);
      setStl(mesh);
      setShape(next);
    } catch (error) {
      setNote(error instanceof Error ? error.message : "Could not load the mesh.");
    }
  }, []);

  /** Shows a model as saved, or as ChatGPT remembers the user left it. */
  const show = useCallback(
    async (next: T) => {
      latest.current++;
      clearTimeout(timer.current);
      setModel(next);
      setStl(null);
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
    setModel(null);
    setStl(null);
    setValues({});
    setNote(null);
    setBusy(false);
  }, []);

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
      // The agent sees what the person is trying, so it can pick up from there.
      const summary = Object.entries(nextValues)
        .map(([name, value]) => `${name} = ${value}`)
        .join(", ");
      await app.updateModelContext({
        content: [
          {
            type: "text",
            text: `In the FormScript ${viewName} the user is previewing ${current.title} (model ${current.id}, version ${current.version}) with ${summary}. This is not saved yet.`,
          },
        ],
      });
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
