import { createFileRoute, redirect, useHydrated } from "@tanstack/react-router";
import { useState } from "react";
import { SiteHeader } from "../../components/SiteHeader";
import { MODELS_SCOPE } from "../../lib/auth";
import { authClient } from "../../lib/auth-client";
import { getSession } from "../../lib/session";
import { getConsentClient } from "../../server/oauth-consent";

/** What each scope lets the app do, in the user's terms. Unknown scopes are listed by name. */
const SCOPE_DESCRIPTIONS: Record<string, string> = {
  [MODELS_SCOPE]:
    "Read, create, edit and fork any model in your account, and compile them on FormScript",
  openid: "Know which FormScript account you are",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay connected until you disconnect it",
};

interface ConsentSearch {
  client_id?: string;
  scope?: string;
}

/** Where Better Auth sends a signed-in user to approve an app, such as Claude, connecting. */
export const Route = createFileRoute("/oauth/consent")({
  validateSearch: (search: Record<string, unknown>): ConsentSearch => ({
    ...(typeof search.client_id === "string" ? { client_id: search.client_id } : {}),
    ...(typeof search.scope === "string" ? { scope: search.scope } : {}),
  }),
  loaderDeps: ({ search }) => ({ clientId: search.client_id ?? "", scope: search.scope ?? "" }),
  beforeLoad: async ({ location }) => {
    if (!(await getSession())) throw redirect({ href: `/login${location.searchStr}` });
  },
  loader: async ({ deps }) => ({
    client: deps.clientId ? await getConsentClient({ data: deps.clientId }) : null,
    scopes: deps.scope.split(" ").filter(Boolean),
  }),
  component: Consent,
});

function Consent() {
  const { client, scopes } = Route.useLoaderData();
  const hydrated = useHydrated();
  const [pending, setPending] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function answer(accept: boolean) {
    setPending(accept ? "allow" : "deny");
    setError(null);
    try {
      // The auth client follows the returned URL back to the app.
      const result = await authClient.oauth2.consent({ accept });
      if (result.error) {
        setError(result.error.message ?? "Something went wrong. Please try again.");
        setPending(null);
      }
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
      setPending(null);
    }
  }

  return (
    <div className="drafting-grid flex min-h-dvh flex-col">
      <SiteHeader />
      <main className="flex flex-1 items-center justify-center p-6">
        <section className="panel panel-ticked paper w-full max-w-md space-y-4 p-6">
          {client ? (
            <>
              <h1 className="text-2xl font-semibold tracking-tight">
                Connect {client.name} to FormScript?
              </h1>
              {client.uri && <p className="text-muted text-sm break-all">{client.uri}</p>}
              <p>It will be able to:</p>
              <ul className="list-disc space-y-1 pl-5">
                {scopes.map((scope) => (
                  <li key={scope}>{SCOPE_DESCRIPTIONS[scope] ?? scope}</li>
                ))}
              </ul>
              <p className="text-muted text-sm">
                Its changes show up in each model's history under its name. You can restore any
                earlier version, and disconnect the app in Settings. See the{" "}
                <a href="/privacy" className="link" target="_blank" rel="noreferrer">
                  privacy policy
                </a>
                .
              </p>
              <p role="alert" className="alert">
                {error}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-primary flex-1"
                  disabled={!hydrated || pending !== null}
                  onClick={() => void answer(true)}
                >
                  {pending === "allow" ? "Connecting..." : "Allow"}
                </button>
                <button
                  type="button"
                  className="btn flex-1"
                  disabled={!hydrated || pending !== null}
                  onClick={() => void answer(false)}
                >
                  Deny
                </button>
              </div>
            </>
          ) : (
            <>
              <h1 className="text-2xl font-semibold tracking-tight">This request is not valid</h1>
              <p className="text-muted">
                The app that sent you here is unknown or its request has expired. Start connecting
                again from the app.
              </p>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
