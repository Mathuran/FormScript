import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { StudioWorkbench } from "../../../components/StudioWorkbench";
import { getModel, getModelHistory } from "../../../server/models";

export const Route = createFileRoute("/_authed/studio/$modelId")({
  loader: async ({ params }) => {
    const [model, history] = await Promise.all([
      getModel({ data: params.modelId }),
      getModelHistory({ data: params.modelId }),
    ]);
    if (!model) throw notFound();
    return { ...model, history };
  },
  // A cached copy could be older than what was last saved, and saving it would undo that.
  gcTime: 0,
  component: SavedModel,
  notFoundComponent: ModelNotFound,
});

function SavedModel() {
  const model = Route.useLoaderData();
  // The key starts a fresh workbench when navigating from one model to another.
  return <StudioWorkbench key={model.id} model={model} />;
}

function ModelNotFound() {
  return (
    <main className="panel panel-ticked mx-auto mt-16 max-w-2xl space-y-4 p-8">
      <h1 className="text-2xl font-semibold tracking-tight">Model not found</h1>
      <p className="text-muted">It may have been deleted, or it belongs to another account.</p>
      <Link to="/dashboard" className="link">
        Back to dashboard
      </Link>
    </main>
  );
}
