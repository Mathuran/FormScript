import { Link, createFileRoute, notFound, useHydrated, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ModelPreview } from "../../components/ModelPreview";
import { SiteHeader } from "../../components/SiteHeader";
import { compilesInBrowser } from "../../lib/kernel";
import { LICENSE_INFO } from "../../lib/sharing";
import { forkModel } from "../../server/models";
import { getSharedModel } from "../../server/share";

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

export const Route = createFileRoute("/m/$slug")({
  loader: async ({ params }) => {
    const model = await getSharedModel({ data: params.slug }).catch(() => null);
    if (!model) throw notFound();
    return model;
  },
  head: ({ loaderData }) => ({
    meta: loaderData
      ? [
          { title: `${loaderData.title} by ${loaderData.author} · FormScript` },
          { name: "description", content: loaderData.description || "A model on FormScript." },
        ]
      : [],
  }),
  component: SharedModel,
  notFoundComponent: SharedModelNotFound,
});

function SharedModel() {
  const model = Route.useLoaderData();
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const [forking, setForking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const here = `/m/${model.slug}`;
  // Server compiles need an account, so visitors see a build123d model's gallery picture.
  const pictureOnly =
    !compilesInBrowser(model.language) && !model.signedIn && model.thumbnail !== null;

  async function fork() {
    setForking(true);
    setError(null);
    try {
      const result = await forkModel({ data: model.slug });
      if (result.ok) await navigate({ to: "/studio/$modelId", params: { modelId: result.id } });
      else setError(result.error);
    } catch {
      setError("Could not fork this model. Please try again.");
    } finally {
      setForking(false);
    }
  }

  return (
    <div className="drafting-grid min-h-dvh">
      <SiteHeader>
        <Link to="/gallery" className="btn">
          Gallery
        </Link>
        {model.signedIn ? (
          <Link to="/dashboard" className="btn">
            Dashboard
          </Link>
        ) : (
          <a href={`/login?next=${encodeURIComponent(here)}`} className="btn">
            Log in
          </a>
        )}
      </SiteHeader>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <p className="label">
              {model.visibility === "public" ? "Public model" : "Shared by link"} · Version{" "}
              {model.version}
            </p>
            <h1 className="text-3xl font-semibold tracking-tight">{model.title}</h1>
            <p className="text-muted">
              By {model.author} · Updated {DATE_FORMAT.format(model.updatedAt)} ·{" "}
              {model.forks === 1 ? "1 fork" : `${model.forks} forks`} ·{" "}
              <a
                href={LICENSE_INFO[model.license].url}
                target="_blank"
                rel="license noreferrer"
                className="link"
                title={LICENSE_INFO[model.license].description}
              >
                {LICENSE_INFO[model.license].name}
              </a>
            </p>
            {model.forkedFrom && (
              <p className="text-muted text-sm">
                Forked from{" "}
                {model.forkedFrom.shareSlug ? (
                  <Link
                    to="/m/$slug"
                    params={{ slug: model.forkedFrom.shareSlug }}
                    className="link"
                  >
                    {model.forkedFrom.title}
                  </Link>
                ) : (
                  model.forkedFrom.title
                )}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {model.id !== null && (
              <Link to="/studio/$modelId" params={{ modelId: model.id }} className="btn">
                Open in Studio
              </Link>
            )}
            {model.signedIn ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={!hydrated || forking}
                onClick={() => void fork()}
              >
                {forking ? "Forking..." : "Fork to my library"}
              </button>
            ) : (
              <a href={`/signup?next=${encodeURIComponent(here)}`} className="btn btn-primary">
                Sign up to fork
              </a>
            )}
          </div>
        </div>
        {error && (
          <p role="alert" className="alert">
            {error}
          </p>
        )}
        {model.description && <p className="max-w-prose">{model.description}</p>}

        <div className="panel">
          {pictureOnly ? (
            <div className="grid place-items-center gap-3 p-6 text-center">
              <img
                src={model.thumbnail ?? undefined}
                alt={`${model.title}, seen from the front corner`}
                className="max-h-[24rem] w-auto"
              />
              <p className="text-muted text-sm">
                This build123d model compiles on the server.{" "}
                <a href={`/login?next=${encodeURIComponent(here)}`} className="link">
                  Sign in
                </a>{" "}
                to turn it and try its sliders.
              </p>
            </div>
          ) : (
            <ModelPreview
              source={model.entrySource}
              language={model.language}
              modelRef={model.slug}
              signInHref={`/login?next=${encodeURIComponent(here)}`}
            />
          )}
        </div>
        <p className="text-muted text-sm" hidden={pictureOnly}>
          Sliders change only this preview. Fork the model to keep your changes.
          {model.fileNames.length > 1 &&
            ` It has ${model.fileNames.length} files; the preview compiles ${model.entryFile}.`}
        </p>
      </main>
    </div>
  );
}

function SharedModelNotFound() {
  return (
    <div className="drafting-grid min-h-dvh">
      <SiteHeader />
      <main className="panel panel-ticked mx-auto mt-16 max-w-2xl space-y-4 p-8">
        <h1 className="text-2xl font-semibold tracking-tight">Model not found</h1>
        <p className="text-muted">
          The link may be wrong, or the owner has made the model private.
        </p>
        <Link to="/gallery" className="link">
          Browse the gallery
        </Link>
      </main>
    </div>
  );
}
