import { HeadContent, Scripts, createRootRoute } from "@tanstack/react-router";
import { contrastInitScript } from "../lib/contrast-mode";
import appCss from "../styles/app.css?url";
import type { ReactNode } from "react";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "FormScript — Parametric CAD Studio" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  notFoundComponent: NotFound,
  shellComponent: RootDocument,
});

function NotFound() {
  return <p className="p-8">Page not found.</p>;
}

function RootDocument({ children }: { children: ReactNode }) {
  return (
    // The head script may add a class to <html> before React hydrates it.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: contrastInitScript }} />
        <HeadContent />
      </head>
      <body className="antialiased">
        {children}
        <Scripts />
      </body>
    </html>
  );
}
