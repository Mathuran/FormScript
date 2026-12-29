import { Link } from "@tanstack/react-router";
import { SiteHeader } from "./SiteHeader";
import type { ReactNode } from "react";

/** A plain reading page outside the app, such as the privacy policy. */
export function PublicPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="drafting-grid min-h-dvh">
      <SiteHeader>
        <Link to="/gallery" className="btn">
          Gallery
        </Link>
      </SiteHeader>
      <main className="mx-auto max-w-3xl space-y-6 p-6">
        <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
        {children}
      </main>
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}
