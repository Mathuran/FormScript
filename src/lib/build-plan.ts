/** How a build plan reads, in the Build it view and as text. Safe in the browser. */
import type { BuildStep, Design } from "./design";
import type { ViewerBuild, ViewerPart } from "./viewer";

/** Where a part stands at one step: being added, already in place, or not there yet. */
export type PartState = "new" | "placed" | "hidden";

/** The build plan of a design whose geometry hashes to `geometry`, or null if it has no steps. */
export function viewerBuild({ build }: Design, geometry: string): ViewerBuild | null {
  if (!build?.steps?.length) return null;
  return {
    steps: build.steps,
    items: build.items ?? [],
    // A plan written by hand has no hash, so there is nothing to compare.
    outdated: build.geometry !== undefined && build.geometry !== geometry,
  };
}

/** The state of every part at a step, in the order of `partNames`. */
export function partStates(
  steps: ReadonlyArray<BuildStep>,
  index: number,
  partNames: ReadonlyArray<string>,
): Array<PartState> {
  const added = new Set(steps[index]?.parts);
  const earlier = new Set(steps.slice(0, index).flatMap(({ parts }) => parts ?? []));
  const states = partNames.map((name): PartState => {
    if (added.has(name)) return "new";
    return earlier.has(name) ? "placed" : "hidden";
  });
  // Steps that name no parts yet, such as "clear the table", show the finished design.
  return states.every((state) => state === "hidden") ? partNames.map(() => "placed") : states;
}

/** Parts that no step puts in place, so the Build it view never shows them during the steps. */
export function partsWithoutStep(
  steps: ReadonlyArray<BuildStep>,
  partNames: ReadonlyArray<string>,
): Array<string> {
  const used = new Set(steps.flatMap(({ parts }) => parts ?? []));
  return partNames.filter((name) => !used.has(name));
}

const millimetres = (value: number) => String(Math.round(value * 10) / 10);

/** Such as "40 × 30 × 12.5 mm". */
export function partSize({ stats }: Pick<ViewerPart, "stats">): string {
  const { x, y, z } = stats.boundingBox.size;
  return `${[x, y, z].map(millimetres).join(" × ")} mm`;
}

const indent = (text: string) => text.replace(/\n/g, "\n   ");

/** The whole plan as text, for agents and for hosts that show no views. */
export function buildPlanText(
  { title, version }: { title: string; version: number },
  { steps, items, outdated }: ViewerBuild,
  parts: ReadonlyArray<ViewerPart>,
): string {
  const lines = [`How to build ${title} (version ${version})`];
  if (outdated) {
    lines.push(
      "",
      "The design has changed since these steps were written, so they may be out of date. Check them against the current parts and write them again with set_build_plan.",
    );
  }
  if (parts.length > 0) {
    lines.push("", "Parts to make:");
    for (const part of parts)
      lines.push(`- ${part.quantity ?? 1} × ${part.name}, ${partSize(part)}`);
  }
  if (items.length > 0) {
    lines.push("", "Things to buy:");
    for (const { quantity, name, note } of items) {
      lines.push(`- ${quantity} × ${name}${note ? ` (${note})` : ""}`);
    }
  }
  lines.push("", "Steps:");
  steps.forEach(({ title: name, text, parts: used }, index) => {
    lines.push(`${index + 1}. ${name}${used?.length ? ` [${used.join(", ")}]` : ""}`);
    if (text) lines.push(`   ${indent(text)}`);
  });
  return lines.join("\n");
}
