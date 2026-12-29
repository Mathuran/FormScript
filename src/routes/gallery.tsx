import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { SiteHeader } from "../components/SiteHeader";
import { getGallery } from "../server/share";
import type { SubmitEvent } from "react";

interface GallerySearch {
  q?: string;
  page?: number;
}

export const Route = createFileRoute("/gallery")({
  validateSearch: (search: Record<string, unknown>): GallerySearch => ({
    ...(typeof search.q === "string" && search.q.trim() ? { q: search.q.slice(0, 200) } : {}),
    ...(typeof search.page === "number" && Number.isInteger(search.page) && search.page > 0
      ? { page: search.page }
      : {}),
  }),
  loaderDeps: ({ search }) => ({ q: search.q ?? "", page: search.page ?? 0 }),
  loader: ({ deps }) => getGallery({ data: deps }),
  head: () => ({ meta: [{ title: "Gallery · FormScript" }] }),
  component: Gallery,
});

function Gallery() {
  const { models, hasMore, signedIn } = Route.useLoaderData();
  const { q = "", page = 0 } = Route.useSearch();
  const navigate = useNavigate({ from: "/gallery" });
  const [query, setQuery] = useState(q);

  function search(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = query.trim();
    void navigate({ search: trimmed ? { q: trimmed } : {} });
  }

  return (
    <div className="drafting-grid min-h-dvh">
      <SiteHeader>
        {signedIn ? (
          <Link to="/dashboard" className="btn">
            Dashboard
          </Link>
        ) : (
          <a href="/login?next=%2Fgallery" className="btn">
            Log in
          </a>
        )}
      </SiteHeader>
      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-3xl font-semibold tracking-tight">Gallery</h1>
            <p className="text-muted">Public models from FormScript users. Open one to fork it.</p>
          </div>
          <form role="search" onSubmit={search} className="flex gap-2">
            <input
              type="search"
              aria-label="Search models"
              placeholder="Search models"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="field w-64"
            />
            <button type="submit" className="btn">
              Search
            </button>
          </form>
        </div>

        {models.length === 0 ? (
          <div className="border-line bg-surface rounded-xs border border-dashed p-8 text-center">
            <p className="font-medium">
              {q ? `No public models match "${q}"` : "No public models yet"}
            </p>
            <p className="text-muted mt-1 text-sm">
              Make one of your models public from the Studio's Share panel to list it here.
            </p>
          </div>
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {models.map((model) => (
              <li key={model.slug} className="panel paper flex flex-col overflow-hidden">
                <Link to="/m/$slug" params={{ slug: model.slug }} className="flex flex-1 flex-col">
                  <div className="bg-surface border-line aspect-square border-b">
                    {model.thumbnail ? (
                      <img
                        src={model.thumbnail}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <div className="text-muted flex h-full items-center justify-center text-sm">
                        Preview coming
                      </div>
                    )}
                  </div>
                  <div className="space-y-1 p-4">
                    <h2 className="font-medium">{model.title}</h2>
                    <p className="text-muted text-sm">
                      By {model.author} · {model.forks === 1 ? "1 fork" : `${model.forks} forks`}
                    </p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}

        {(page > 0 || hasMore) && (
          <nav aria-label="Pages" className="flex justify-between">
            {page > 0 ? (
              <Link
                to="/gallery"
                search={{ ...(q ? { q } : {}), ...(page > 1 ? { page: page - 1 } : {}) }}
                className="btn"
              >
                Newer
              </Link>
            ) : (
              <span />
            )}
            {hasMore && (
              <Link to="/gallery" search={{ ...(q ? { q } : {}), page: page + 1 }} className="btn">
                Older
              </Link>
            )}
          </nav>
        )}
      </main>
    </div>
  );
}
