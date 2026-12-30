import { useHydrated, useLocation, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { authClient } from "../lib/auth-client";
import { isRecord } from "../lib/guards";
import { safeNextPath } from "../lib/sharing";
import { SiteHeader } from "./SiteHeader";
import type { SubmitEvent } from "react";

type Mode = "login" | "signup";

const copy = {
  login: { title: "Log in", submit: "Log in", pending: "Logging in…" },
  signup: { title: "Create your account", submit: "Sign up", pending: "Creating account…" },
} as const;

/**
 * What to carry over to the other form: the signed query of an OAuth request that sent the user
 * here to sign in, or the page to return to afterwards.
 */
function useCarriedSearch() {
  const search = useLocation({ select: (location) => location.searchStr });
  if (isOAuthSearch(search)) return { search, next: null };
  const next = nextPath(search);
  return { search: next ? `?next=${encodeURIComponent(next)}` : "", next };
}

/** The page inside this site to open after signing in, from `?next=`. */
export function nextPath(search: string) {
  return safeNextPath(new URLSearchParams(search).get("next"));
}

/** An authorization request from an app such as Claude carries a signed query. */
export function isOAuthSearch(search: string) {
  const params = new URLSearchParams(search);
  return params.has("client_id") && params.has("sig");
}

function isOAuthContinuation(data: unknown) {
  return isRecord(data) && "redirect" in data && "url" in data;
}

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  // Submitting before hydration would be a native form post, so hold the button until then.
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const carried = useCarriedSearch();

  async function submit(form: FormData) {
    const field = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" ? value : "";
    };
    const credentials = { email: field("email"), password: field("password") };

    setPending(true);
    setError(null);
    try {
      const result =
        mode === "signup"
          ? await authClient.signUp.email({ ...credentials, name: field("name").trim() })
          : await authClient.signIn.email(credentials);

      if (result.error) {
        setError(result.error.message ?? "Something went wrong. Please try again.");
        setPending(false);
        return;
      }
      // Signing in for an app such as Claude: the auth client follows the URL that continues
      // the OAuth flow, so stay on this page until it does.
      if (isOAuthContinuation(result.data)) return;
      if (carried.next) await router.navigate({ href: carried.next });
      else await router.navigate({ to: "/dashboard" });
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
      setPending(false);
    }
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit(new FormData(event.currentTarget));
  }

  return (
    <div className="drafting-grid flex min-h-dvh flex-col">
      <SiteHeader />
      <main className="flex flex-1 items-center justify-center p-6">
        <form
          method="post"
          onSubmit={handleSubmit}
          className="panel panel-ticked paper w-full max-w-sm space-y-4 p-6"
        >
          <h1 className="text-2xl font-semibold tracking-tight">{copy[mode].title}</h1>

          {mode === "signup" && (
            <label className="block space-y-1">
              <span className="label">Name</span>
              <input name="name" autoComplete="name" required className="field" />
            </label>
          )}
          <label className="block space-y-1">
            <span className="label">Email</span>
            <input name="email" type="email" autoComplete="email" required className="field" />
          </label>
          <label className="block space-y-1">
            <span className="label">Password</span>
            <input
              name="password"
              type="password"
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              required
              minLength={mode === "signup" ? 8 : undefined}
              maxLength={128}
              className="field"
            />
            {mode === "signup" && (
              <span className="text-muted block text-sm">At least 8 characters.</span>
            )}
          </label>

          <p role="alert" className="alert">
            {error}
          </p>

          <button type="submit" disabled={!hydrated || pending} className="btn btn-primary w-full">
            {pending ? copy[mode].pending : copy[mode].submit}
          </button>

          <p className="text-muted text-sm">
            {mode === "login" ? "No account yet? " : "Already have an account? "}
            {/* A plain link keeps an OAuth request's signed query on the other form too. */}
            <a
              href={`${mode === "login" ? "/signup" : "/login"}${carried.search}`}
              className="link"
            >
              {mode === "login" ? "Sign up" : "Log in"}
            </a>
          </p>
        </form>
      </main>
    </div>
  );
}
