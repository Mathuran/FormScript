import { Link, createFileRoute, useHydrated, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { AppHeader, headerButtonClass } from "../../components/AppHeader";
import { useErrorToast } from "../../components/toast";
import { VISIBILITY_LABELS } from "../../lib/sharing";
import { TEMPLATES } from "../../lib/templates";
import { deleteModel, forkModel, listModels } from "../../server/models";
import type { Result } from "../../lib/result";
import type { Visibility } from "../../lib/sharing";

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

export const Route = createFileRoute("/_authed/dashboard")({
  loader: () => listModels(),
  // Never show a cached library: it may list models that have since changed or gone.
  gcTime: 0,
  component: Dashboard,
  errorComponent: LibraryError,
});

const cardClass = "panel paper flex flex-col gap-3 p-4";

function Dashboard() {
  const models = Route.useLoaderData();

  return (
    <div className="drafting-grid min-h-dvh">
      <AppHeader>
        <h1 className="truncate font-mono font-medium tracking-[0.2em] uppercase">FormScript</h1>
        <Link to="/gallery" className="link text-sm">
          Gallery
        </Link>
      </AppHeader>
      <main className="mx-auto max-w-5xl space-y-10 p-6">
        <section aria-labelledby="library-heading" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h2 id="library-heading" className="text-xl font-semibold tracking-tight">
              Your library
            </h2>
            <div className="flex flex-wrap gap-2">
              <Link
                to="/studio/new"
                search={{ language: "build123d" }}
                className={headerButtonClass}
                title="A Python model with fillets and STEP export, compiled on the server"
              >
                New build123d model
              </Link>
              <Link
                to="/studio/new"
                search={{ language: "jscad" }}
                className={headerButtonClass}
                title="A JavaScript model that compiles in your browser"
              >
                New JSCAD model
              </Link>
              <Link to="/studio/new" className="btn btn-primary">
                New model
              </Link>
            </div>
          </div>
          {models.length === 0 ? (
            <div className="border-line bg-surface rounded-xs border border-dashed p-8 text-center">
              <p className="font-medium">No saved models yet</p>
              <p className="text-muted mt-1 text-sm">
                Start a new model or open a template below, then press Save to keep it here.
              </p>
            </div>
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {models.map((model) => (
                <ModelCard key={model.id} {...model} />
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="templates-heading" className="space-y-4">
          <h2 id="templates-heading" className="text-xl font-semibold tracking-tight">
            Starter templates
          </h2>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {TEMPLATES.map((template) => (
              <li key={template.id} className={cardClass}>
                <h3 className="font-medium">{template.title}</h3>
                <p className="text-muted flex-1 text-sm">{template.description}</p>
                <Link
                  to="/studio/new"
                  search={{ template: template.id }}
                  className={`self-start ${headerButtonClass}`}
                >
                  Use template
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}

interface ModelCardProps {
  id: string;
  title: string;
  updatedAt: Date;
  visibility: Visibility;
}

function ModelCard({ id, title, updatedAt, visibility }: ModelCardProps) {
  const router = useRouter();
  const showError = useErrorToast();
  const hydrated = useHydrated();
  const [isBusy, setIsBusy] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);

  /** Runs one change to the library, then reloads it, even after a failure such as "not found". */
  async function change(request: () => Promise<Result>) {
    setIsBusy(true);
    try {
      const result = await request();
      if (!result.ok) showError(result.error);
      await router.invalidate();
    } catch {
      showError("Could not reach the server. Please try again.");
    } finally {
      setIsBusy(false);
      setIsConfirming(false);
    }
  }

  const disabled = !hydrated || isBusy;

  return (
    <li className={cardClass}>
      <div className="flex-1">
        <h3 className="truncate font-medium" title={title}>
          <Link to="/studio/$modelId" params={{ modelId: id }} className="link">
            {title}
          </Link>
        </h3>
        <p className="text-muted text-sm">
          Updated {DATE_FORMAT.format(updatedAt)}
          {visibility !== "private" && ` · ${VISIBILITY_LABELS[visibility].name}`}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Link to="/studio/$modelId" params={{ modelId: id }} className={headerButtonClass}>
          Open
        </Link>
        {isConfirming ? (
          <>
            <button
              type="button"
              disabled={disabled}
              onClick={() => void change(() => deleteModel({ data: id }))}
              className="btn btn-danger"
            >
              Delete forever
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => setIsConfirming(false)}
              className={headerButtonClass}
            >
              Keep
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              disabled={disabled}
              onClick={() => void change(() => forkModel({ data: id }))}
              className={headerButtonClass}
            >
              Fork
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => setIsConfirming(true)}
              className={headerButtonClass}
            >
              Delete
            </button>
          </>
        )}
      </div>
    </li>
  );
}

function LibraryError() {
  const router = useRouter();
  return (
    <div className="drafting-grid min-h-dvh">
      <AppHeader>
        <h1 className="truncate font-mono font-medium tracking-[0.2em] uppercase">FormScript</h1>
      </AppHeader>
      <main className="mx-auto max-w-5xl space-y-3 p-6">
        <p role="alert" className="alert">
          Could not load your library.
        </p>
        <button
          type="button"
          onClick={() => void router.invalidate()}
          className={headerButtonClass}
        >
          Try again
        </button>
      </main>
    </div>
  );
}
