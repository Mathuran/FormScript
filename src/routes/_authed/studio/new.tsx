import { createFileRoute } from "@tanstack/react-router";
import { StudioWorkbench } from "../../../components/StudioWorkbench";
import { STARTER_CODE } from "../../../lib/starter-model";
import { findTemplate } from "../../../lib/templates";
import type { TemplateId } from "../../../lib/templates";

export const Route = createFileRoute("/_authed/studio/new")({
  validateSearch: (search: Record<string, unknown>): { template?: TemplateId } => {
    const template = findTemplate(search.template);
    return template ? { template: template.id } : {};
  },
  component: NewModel,
});

function NewModel() {
  const template = findTemplate(Route.useSearch().template);
  const model = {
    title: template?.title ?? "New model",
    scadCode: template?.scadCode ?? STARTER_CODE,
    promptHistory: [],
  };
  return <StudioWorkbench key={template?.id ?? "blank"} model={model} />;
}
