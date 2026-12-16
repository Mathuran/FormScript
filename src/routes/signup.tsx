import { createFileRoute, redirect } from "@tanstack/react-router";
import { AuthForm, isOAuthSearch } from "../components/auth-form";
import { getSession } from "../lib/session";

export const Route = createFileRoute("/signup")({
  beforeLoad: async ({ location }) => {
    // An app asking to sign in again (prompt=login) sends signed-in users here too.
    if (isOAuthSearch(location.searchStr)) return;
    if (await getSession()) throw redirect({ to: "/dashboard" });
  },
  component: Signup,
});

function Signup() {
  return <AuthForm mode="signup" />;
}
