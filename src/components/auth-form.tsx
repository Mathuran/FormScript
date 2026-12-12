import { Link, useHydrated, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { authClient } from "../lib/auth-client";
import type { FormEvent } from "react";

type Mode = "login" | "signup";

const copy = {
  login: { title: "Log in", submit: "Log in", pending: "Logging in…" },
  signup: { title: "Create your account", submit: "Sign up", pending: "Creating account…" },
} as const;

const inputClass =
  "w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 outline-none focus:border-sky-500";

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  // Submitting before hydration would be a native form post, so hold the button until then.
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      await router.navigate({ to: "/dashboard" });
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
      setPending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit(new FormData(event.currentTarget));
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <form method="post" onSubmit={handleSubmit} className="w-full max-w-sm space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">{copy[mode].title}</h1>

        {mode === "signup" && (
          <label className="block space-y-1">
            <span>Name</span>
            <input name="name" autoComplete="name" required className={inputClass} />
          </label>
        )}
        <label className="block space-y-1">
          <span>Email</span>
          <input name="email" type="email" autoComplete="email" required className={inputClass} />
        </label>
        <label className="block space-y-1">
          <span>Password</span>
          <input
            name="password"
            type="password"
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            required
            minLength={mode === "signup" ? 8 : undefined}
            maxLength={128}
            className={inputClass}
          />
          {mode === "signup" && (
            <span className="block text-sm text-slate-400">At least 8 characters.</span>
          )}
        </label>

        <p role="alert" className="text-sm text-red-400 empty:hidden">
          {error}
        </p>

        <button
          type="submit"
          disabled={!hydrated || pending}
          className="w-full rounded-md bg-sky-600 px-3 py-2 font-medium hover:bg-sky-500 disabled:opacity-60"
        >
          {pending ? copy[mode].pending : copy[mode].submit}
        </button>

        <p className="text-sm text-slate-400">
          {mode === "login" ? "No account yet? " : "Already have an account? "}
          <Link to={mode === "login" ? "/signup" : "/login"} className="text-sky-400 underline">
            {mode === "login" ? "Sign up" : "Log in"}
          </Link>
        </p>
      </form>
    </main>
  );
}
