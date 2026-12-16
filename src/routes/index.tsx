import { Link, createFileRoute } from "@tanstack/react-router";
import { BoxDrawing } from "../components/BoxDrawing";
import { LiveDemo } from "../components/LiveDemo";
import { SiteHeader } from "../components/SiteHeader";
import { getSession } from "../lib/session";

export const Route = createFileRoute("/")({
  loader: async () => ({ signedIn: (await getSession()) !== null }),
  component: Landing,
});

const STEPS = [
  {
    title: "Describe",
    body: "Write what you need, or what to change, in plain English. FormScript writes the model, and if the compiler rejects it, tries to fix it for you.",
  },
  {
    title: "Adjust",
    body: "Drag a slider or type an exact value. The model rebuilds in your browser, so you see every change in 3D.",
  },
  {
    title: "Export",
    body: "Download an STL file for your slicer. Save the model to your library, or fork it to try a variation.",
  },
] as const;

function AccountLinks({ signedIn }: { signedIn: boolean }) {
  if (signedIn) {
    return (
      <Link to="/dashboard" className="btn btn-primary">
        Open dashboard
      </Link>
    );
  }
  return (
    <>
      <Link to="/login" className="btn">
        Log in
      </Link>
      <Link to="/signup" className="btn btn-primary">
        Sign up
      </Link>
    </>
  );
}

function Landing() {
  const { signedIn } = Route.useLoaderData();

  return (
    <div className="drafting-grid min-h-dvh">
      <SiteHeader>
        <Link to="/gallery" className="btn">
          Gallery
        </Link>
        <AccountLinks signedIn={signedIn} />
      </SiteHeader>

      <main className="mx-auto max-w-6xl space-y-16 px-4 py-12 sm:px-6">
        <section className="grid items-center gap-10 lg:grid-cols-2">
          <div className="space-y-6">
            <p className="label">Sheet 01 · Parametric CAD in the browser</p>
            <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
              Describe a part. Adjust every dimension. Print it.
            </h1>
            <p className="text-muted max-w-prose text-lg">
              FormScript turns a plain-English description into a 3D model with sliders for its
              dimensions. Start from scratch or from a template. No CAD experience and no code.
            </p>
            <div className="flex flex-wrap gap-3">
              <AccountLinks signedIn={signedIn} />
              <a href="#demo" className="btn btn-lg">
                Try the demo
              </a>
            </div>
          </div>
          <figure className="panel panel-ticked paper p-4">
            <BoxDrawing />
            <figcaption className="label border-line mt-2 border-t pt-2">
              Fig. 1 · Open box
            </figcaption>
          </figure>
        </section>

        <section id="demo" aria-labelledby="demo-title" className="scroll-mt-4 space-y-4">
          <h2 id="demo-title" className="text-2xl font-semibold tracking-tight">
            Try it, no account needed
          </h2>
          <p className="text-muted max-w-prose">
            Resize this box with the sliders. Describing new models needs an account.
          </p>
          <div className="panel">
            <LiveDemo />
          </div>
        </section>

        <section aria-labelledby="steps-title" className="space-y-4">
          <h2 id="steps-title" className="text-2xl font-semibold tracking-tight">
            How it works
          </h2>
          <ol className="grid gap-6 md:grid-cols-3">
            {STEPS.map(({ title, body }, index) => (
              <li key={title} className="panel paper space-y-2 p-5">
                <p className="label">Note {index + 1}</p>
                <h3 className="text-lg font-semibold">{title}</h3>
                <p className="text-muted">{body}</p>
              </li>
            ))}
          </ol>
        </section>
      </main>

      <footer className="bg-surface border-line flex flex-wrap items-center justify-between gap-4 border-t px-6 py-4">
        <p className="label">FormScript · Parametric CAD Studio</p>
        <nav className="flex gap-4 text-sm">
          <Link to="/docs" className="link">
            Use with AI apps
          </Link>
          <Link to="/privacy" className="link">
            Privacy
          </Link>
        </nav>
        {!signedIn && (
          <Link to="/signup" className="link">
            Create your account
          </Link>
        )}
      </footer>
    </div>
  );
}
