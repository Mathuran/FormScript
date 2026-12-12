import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";
import { ToastProvider } from "../components/toast";
import { getSession } from "../lib/session";

// Every route under _authed requires a session. Server functions that touch user data
// must still check the session themselves: they are callable without visiting a route.
export const Route = createFileRoute("/_authed")({
  beforeLoad: async () => {
    const session = await getSession();
    if (!session) throw redirect({ to: "/login" });
    return { user: session.user };
  },
  component: AuthedLayout,
});

function AuthedLayout() {
  return (
    <ToastProvider>
      <Outlet />
    </ToastProvider>
  );
}
