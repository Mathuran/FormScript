import { createFileRoute, redirect } from "@tanstack/react-router";
import { AuthForm } from "../components/auth-form";
import { getSession } from "../lib/session";

export const Route = createFileRoute("/signup")({
  beforeLoad: async () => {
    if (await getSession()) throw redirect({ to: "/dashboard" });
  },
  component: Signup,
});

function Signup() {
  return <AuthForm mode="signup" />;
}
