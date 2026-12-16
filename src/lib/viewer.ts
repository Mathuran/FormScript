import type { ScadParameter } from "./scad-params";

/** The URI of the 3D viewer that MCP hosts show next to show_model results. */
export const VIEWER_URI = "ui://formscript/viewer.html";

/** What show_model and preview_params hand to the viewer as structured content. */
export interface ViewerModel {
  id: string;
  title: string;
  version: number;
  /** Someone else's model: sliders preview only, and saving is not offered. */
  readOnly: boolean;
  parameters: Array<ScadParameter>;
  /** A signed link to the compiled STL, valid for an hour. */
  stlUrl: string | null;
  /** Why there is no mesh, such as compile errors. */
  problem: string | null;
  studioUrl: string | null;
}

export function isViewerModel(value: unknown): value is ViewerModel {
  if (typeof value !== "object" || value === null) return false;
  const model = value as Record<string, unknown>;
  return (
    typeof model.id === "string" &&
    typeof model.title === "string" &&
    typeof model.version === "number" &&
    Array.isArray(model.parameters)
  );
}
