import { Link, createFileRoute, useHydrated, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { AppHeader, headerButtonClass } from "../../components/AppHeader";
import { useErrorToast } from "../../components/toast";
import { TEMPLATES } from "../../lib/templates";
import { deleteModel, forkModel, listModels } from "../../server/models";

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

export const Route = createFileRoute("/_authed/dashboard")({
  loader: () => listModels(),
  // Never show a cached library: it may list models that have since changed or gone.
  gcTime: 0,
  component: Dashboard,
  errorComponent: LibraryError,
});

const cardClass = "flex flex-col gap-3 rounded-lg border border-slate-800 bg-slate-900/50 p-4";

function Dashboard() {
  const models = Route.useLoaderData();

  return (
    <>
      <AppHeader>
        <h1 className="truncate font-semibold">FormScript</h1>
      </AppHeader>
      <main className="mx-auto max-w-5xl space-y-10 p-6">
        <section aria-labelledby="library-heading" className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <h2 id="library-heading" className="text-xl font-semibold tracking-tight">
              Your library
            </h2>
            <Link
              to="/studio/new"
              className="rounded-md bg-sky-600 px-3 py-2 text-sm font-medium hover:bg-sky-500"
            >
              New model
            </Link>
          </div>
          {models.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-700 p-8 text-center">
              <p className="font-medium">No saved models yet</p>
              <p className="mt-1 text-sm text-slate-400">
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
                <p className="flex-1 text-sm text-slate-400">{template.description}</p>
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
    </>
  );
}

interface ModelCardProps {
  id: string;
  title: string;
  updatedAt: Date;
}

function ModelCard({ id, title, updatedAt }: ModelCardProps) {
  const router = useRouter();
  const showError = useErrorToast();
  const hydrated = useHydrated();
  const [isBusy, setIsBusy] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);

  /** Runs one change to the library, then reloads it, even after a failure such as "not found". */
  async function change(request: () => Promise<{ ok: true } | { ok: false; error: string }>) {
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
          <Link to="/studio/$modelId" params={{ modelId: id }} className="hover:text-sky-400">
            {title}
          </Link>
        </h3>
        <p className="text-sm text-slate-400">Updated {DATE_FORMAT.format(updatedAt)}</p>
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
              className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium hover:bg-red-600 disabled:opacity-50"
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
    <>
      <AppHeader>
        <h1 className="truncate font-semibold">FormScript</h1>
      </AppHeader>
      <main className="mx-auto max-w-5xl space-y-3 p-6">
        <p role="alert" className="text-red-400">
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
    </>
  );
}
