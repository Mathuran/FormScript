import { createFileRoute } from "@tanstack/react-router";
import { StudioWorkbench } from "../../../components/StudioWorkbench";
import { findTemplate } from "../../../lib/templates";
import type { TemplateId } from "../../../lib/templates";

export const Route = createFileRoute("/_authed/studio/new")({
  validateSearch: (search: Record<string, unknown>): { template?: TemplateId } => {
    const template = findTemplate(search.template);
    return template ? { template: template.id } : {};
  },
  component: NewModel,
});

const STARTER_CODE = `// Open box with a wall on every side and a solid floor.
width = 60; // [20:150]
depth = 40; // [20:150]
height = 25; // [10:100]
wall = 2; // [0.8:0.2:6]

difference() {
  translate([-width / 2, -depth / 2, 0])
    cube([width, depth, height]);
  translate([-width / 2 + wall, -depth / 2 + wall, wall])
    cube([width - 2 * wall, depth - 2 * wall, height]);
}
`;

function NewModel() {
  const template = findTemplate(Route.useSearch().template);
  const model = {
    title: template?.title ?? "New model",
    scadCode: template?.scadCode ?? STARTER_CODE,
    promptHistory: [],
  };
  return <StudioWorkbench key={template?.id ?? "blank"} model={model} />;
}
