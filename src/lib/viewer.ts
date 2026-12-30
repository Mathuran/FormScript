import type { BuildItem, BuildStep, Design, Joint, Material } from "./design";
import type { PartInfo } from "./kernel";
import type { ScadParameter } from "./scad-params";
import type { Vec3 } from "./selection";

/** The URI of the 3D viewer that MCP hosts show next to show_model results. */
export const VIEWER_URI = "ui://formscript/viewer.html";

/** A part of the mesh behind `stlUrl`, with its look from the design file. */
export interface ViewerPart extends PartInfo {
  color?: string;
  material?: Material;
  /** The way it moves into place in the build steps. */
  direction?: Vec3;
  /** How many the finished design needs. One if absent. */
  quantity?: number;
}

/** A stress test of one part, to colour the part with. */
export interface ViewerStress {
  part: string;
  /** A signed link to one little-endian float32 per triangle of the part, in MPa. */
  valuesUrl: string;
  /** The top of the colour scale. */
  peakMpa: number;
}

/** For parts with no colour of their own. Clear of amber, which marks what is selected. */
const PART_COLORS = [
  "#7fb0e0",
  "#e0836b",
  "#6fbf9b",
  "#b394d6",
  "#8c9bb0",
  "#d98bb0",
  "#5fb3bf",
  "#a9b86a",
];

/** A design's parts as the viewer shows them. Several parts always get colours to tell them apart. */
export function viewerParts(parts: ReadonlyArray<PartInfo>, design: Design | null) {
  return parts.map((part, index): ViewerPart => {
    const { color, material, quantity } = design?.parts?.[part.name] ?? {};
    const shade = color ?? (parts.length > 1 ? PART_COLORS[index % PART_COLORS.length] : undefined);
    const direction = design?.build?.steps?.find(
      (step) => step.direction && step.parts?.includes(part.name),
    )?.direction;
    return {
      ...part,
      ...(shade && { color: shade }),
      ...(material && { material }),
      ...(quantity && { quantity }),
      ...(direction && { direction }),
    };
  });
}

/** How to make the design, for the Build it view. */
export interface ViewerBuild {
  steps: Array<BuildStep>;
  /** Things to buy. */
  items: Array<BuildItem>;
  /** The geometry has changed since the steps were written. */
  outdated: boolean;
}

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
  /** The parts of that STL, in triangle order. Empty when there is no mesh. */
  parts: Array<ViewerPart>;
  /** From the design file. May name parts that the geometry no longer has. */
  joints: Array<Joint>;
  /** Null when nobody has written build steps. */
  build: ViewerBuild | null;
  /** Where the physics engine is served, for Try it. */
  physicsUrl: string;
  /** Why there is no mesh, such as compile errors. */
  problem: string | null;
  studioUrl: string | null;
  /** Set when a stress test opened the viewer. */
  stress?: ViewerStress;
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

/** The URI of the workspace app: the user's library and one model, full screen in the host. */
export const WORKSPACE_URI = "ui://formscript/workspace.html";

/** One row of the workspace library. */
export interface WorkspaceSummary {
  id: string;
  title: string;
  language: string;
  version: number;
  visibility: string;
  /** Milliseconds since 1970. */
  updatedAt: number;
}

export interface WorkspaceVersion {
  number: number;
  author: string;
  message: string;
  /** Milliseconds since 1970. */
  createdAt: number;
  /** passed, failed or skipped, or null before the server has checked it. */
  check: string | null;
}

/** Everything the workspace shows for an open model. */
export interface WorkspaceModel extends ViewerModel {
  language: string;
  entryFile: string;
  files: Record<string, string>;
  visibility: string;
  shareUrl: string | null;
  /** Newest first. Empty for other people's models. */
  versions: Array<WorkspaceVersion>;
}

export function isWorkspaceModel(value: unknown): value is WorkspaceModel {
  if (!isViewerModel(value)) return false;
  const model = value as unknown as Record<string, unknown>;
  return (
    typeof model.entryFile === "string" &&
    typeof model.files === "object" &&
    model.files !== null &&
    Array.isArray(model.versions)
  );
}

export function isWorkspaceSummary(value: unknown): value is WorkspaceSummary {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" && typeof row.title === "string";
}
