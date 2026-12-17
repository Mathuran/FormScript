import { createFileRoute, redirect } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { EMBED_READY, EMBED_SIGN_IN, isLocalOrigin } from "../../lib/embed";
import { getSession } from "../../lib/session";
import { getEmbedInfo } from "../../server/embed";

interface EmbedSearch {
  model: string;
}

/**
 * The Studio's door inside a chat app. The workspace view frames this page and, when it says it
 * is ready, posts a one-time token; the page trades it for a session that exists only in this
 * frame, then opens the Studio. Already signed in here, it goes straight there.
 */
export const Route = createFileRoute("/embed/studio")({
  validateSearch: (search: Record<string, unknown>): EmbedSearch => ({
    model: typeof search.model === "string" ? search.model : "",
  }),
  beforeLoad: async ({ search }) => {
    if (search.model && (await getSession())) {
      throw redirect({ to: "/studio/$modelId", params: { modelId: search.model } });
    }
  },
  loader: () => getEmbedInfo(),
  component: EmbedStudio,
});

function EmbedStudio() {
  const { model } = Route.useSearch();
  const { parentOrigins, allowLocalParents } = Route.useLoaderData();
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (window.parent === window) {
      setProblem("This page opens inside a chat app. Open FormScript directly instead.");
      return;
    }
    const trusted = (origin: string) =>
      parentOrigins.includes(origin) || (allowLocalParents && isLocalOrigin(origin));
    let used = false;

    async function signIn(token: string) {
      const response = await fetch("/api/auth/embed/sign-in", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ token }),
      });
      if (!response.ok) throw new Error("sign-in failed");
      window.location.replace(`/studio/${encodeURIComponent(model)}`);
    }

    function onMessage(event: MessageEvent) {
      if (used || event.source !== window.parent || !trusted(event.origin)) return;
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const { type, token } = data as Record<string, unknown>;
      if (type !== EMBED_SIGN_IN || typeof token !== "string") return;
      used = true;
      signIn(token).catch(() =>
        setProblem("Could not sign in to the Studio here. Use Open in FormScript instead."),
      );
    }

    window.addEventListener("message", onMessage);
    // The token goes only to this page's own origin, so announcing readiness reveals nothing.
    window.parent.postMessage({ type: EMBED_READY }, "*");
    return () => window.removeEventListener("message", onMessage);
  }, [model, parentOrigins, allowLocalParents]);

  return (
    <main className="flex min-h-dvh items-center justify-center p-8">
      <p role="status" className={problem ? "alert text-sm" : "text-muted text-sm"}>
        {problem ?? "Opening the Studio…"}
      </p>
    </main>
  );
}
