import { Link, createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { authClient } from "../../lib/auth-client";

export const Route = createFileRoute("/_authed/dashboard")({
  component: Dashboard,
});

function Dashboard() {
  const { user } = Route.useRouteContext();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  async function signOut() {
    setError(null);
    try {
      const result = await authClient.signOut();
      if (result.error) {
        setError("Could not sign out. Please try again.");
        return;
      }
      await router.navigate({ to: "/login" });
    } catch {
      setError("Could not reach the server. Please try again.");
    }
  }

  return (
    <main className="mx-auto max-w-2xl space-y-4 p-8">
      <h1 className="text-2xl font-semibold tracking-tight">Welcome, {user.name}</h1>
      <p className="text-slate-400">Signed in as {user.email}</p>
      <p role="alert" className="text-sm text-red-400 empty:hidden">
        {error}
      </p>
      <div className="flex gap-3">
        <Link
          to="/studio/new"
          className="rounded-md bg-sky-600 px-3 py-2 font-medium hover:bg-sky-500"
        >
          New model
        </Link>
        <button
          type="button"
          onClick={() => void signOut()}
          className="rounded-md border border-slate-700 px-3 py-2 hover:bg-slate-900"
        >
          Sign out
        </button>
      </div>
    </main>
  );
}
