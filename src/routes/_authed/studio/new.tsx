import { createFileRoute } from "@tanstack/react-router";
import { StudioWorkbench } from "../../../components/StudioWorkbench";
import { JSCAD_STARTER_CODE, PYTHON_STARTER_CODE, STARTER_CODE } from "../../../lib/starter-model";
import { findTemplate } from "../../../lib/templates";
import type { TemplateId } from "../../../lib/templates";

export const Route = createFileRoute("/_authed/studio/new")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { template?: TemplateId; language?: "build123d" | "jscad" } => {
    const template = findTemplate(search.template);
    if (template) return { template: template.id };
    if (search.language === "build123d" || search.language === "jscad") {
      return { language: search.language };
    }
    return {};
  },
  component: NewModel,
});

function NewModel() {
  const search = Route.useSearch();
  const template = findTemplate(search.template);
  if (search.language === "build123d") {
    const model = {
      title: "New build123d model",
      scadCode: PYTHON_STARTER_CODE,
      language: "build123d" as const,
      promptHistory: [],
    };
    return <StudioWorkbench key="build123d" model={model} />;
  }
  if (search.language === "jscad") {
    const model = {
      title: "New JSCAD model",
      scadCode: JSCAD_STARTER_CODE,
      language: "jscad" as const,
      promptHistory: [],
    };
    return <StudioWorkbench key="jscad" model={model} />;
  }
  const model = {
    title: template?.title ?? "New model",
    scadCode: template?.scadCode ?? STARTER_CODE,
    promptHistory: [],
  };
  return <StudioWorkbench key={template?.id ?? "blank"} model={model} />;
}
