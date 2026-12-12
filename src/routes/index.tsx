import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: Landing,
});

function Landing() {
  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <h1 className="text-center text-4xl font-semibold tracking-tight">
        FormScript — Parametric CAD Studio
      </h1>
    </main>
  );
}
