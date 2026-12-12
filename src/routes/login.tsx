import { createFileRoute, redirect } from "@tanstack/react-router";
import { AuthForm } from "../components/auth-form";
import { getSession } from "../lib/session";

export const Route = createFileRoute("/login")({
  beforeLoad: async () => {
    if (await getSession()) throw redirect({ to: "/dashboard" });
  },
  component: Login,
});

function Login() {
  return <AuthForm mode="login" />;
}
