import { Link, createFileRoute, useHydrated, useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { AppHeader } from "../../components/AppHeader";
import { useErrorToast } from "../../components/toast";
import { authClient } from "../../lib/auth-client";
import { createApiKey, getConnectedAgents, revokeAgent } from "../../server/account";
import type { SubmitEvent } from "react";

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

export const Route = createFileRoute("/_authed/settings")({
  loader: () => getConnectedAgents(),
  gcTime: 0,
  head: () => ({ meta: [{ title: "Settings · FormScript" }] }),
  component: Settings,
});

function Settings() {
  const { agents, mcpUrl } = Route.useLoaderData();
  const router = useRouter();
  const hydrated = useHydrated();
  const showError = useErrorToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [newKey, setNewKey] = useState<{ name: string; key: string } | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const navigate = useNavigate();

  async function deleteAccount(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("delete");
    try {
      const { error } = await authClient.deleteUser({ password });
      if (error) {
        showError(error.message ?? "Could not delete the account. Check the password.");
        return;
      }
      await navigate({ to: "/" });
    } catch {
      showError("Could not reach the server. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  async function makeKey(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("create");
    try {
      const result = await createApiKey({ data: name });
      if (result.ok) {
        setNewKey({ name: result.name, key: result.key });
        setName("");
        await router.invalidate();
      } else showError(result.error);
    } catch {
      showError("Could not make the key. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  async function revoke(kind: "oauth" | "key", id: string) {
    setBusy(id);
    try {
      const result = await revokeAgent({ data: { kind, id } });
      if (!result.ok) showError(result.error);
      await router.invalidate();
    } catch {
      showError("Could not reach the server. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="drafting-grid min-h-dvh">
      <AppHeader>
        <Link to="/dashboard" className="link text-sm">
          Dashboard
        </Link>
        <h1 className="font-semibold">Settings</h1>
      </AppHeader>
      <main className="mx-auto max-w-3xl space-y-10 p-6">
        <section aria-labelledby="agents-heading" className="space-y-4">
          <div className="space-y-1">
            <h2 id="agents-heading" className="text-xl font-semibold tracking-tight">
              Connected agents
            </h2>
            <p className="text-muted text-sm">
              These can read, create, edit and fork your models. Their changes appear in each
              model's history under their name. Disconnecting stops them at once.
            </p>
          </div>
          {agents.length === 0 ? (
            <p className="border-line bg-surface rounded-xs border border-dashed p-6 text-center text-sm">
              No agents yet. Add FormScript to Claude or ChatGPT as a connector at{" "}
              <code>{mcpUrl}</code>, or make an API key below for the CLI.
            </p>
          ) : (
            <ul className="panel divide-line divide-y">
              {agents.map((agent) => (
                <li key={`${agent.kind}:${agent.id}`} className="flex items-center gap-4 p-4">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">
                      {agent.name}
                      <span className="text-muted ml-2 text-sm font-normal">
                        {agent.kind === "oauth" ? "App via MCP" : `API key ${agent.hint ?? ""}…`}
                      </span>
                    </p>
                    <p className="text-muted text-sm">
                      Added {DATE_FORMAT.format(agent.connectedAt)} UTC ·{" "}
                      {agent.lastUsedAt
                        ? `last used ${DATE_FORMAT.format(agent.lastUsedAt)} UTC`
                        : "never used"}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={!hydrated || busy !== null}
                    onClick={() => void revoke(agent.kind, agent.id)}
                  >
                    {agent.kind === "oauth" ? "Disconnect" : "Delete key"}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="keys-heading" className="space-y-4">
          <div className="space-y-1">
            <h2 id="keys-heading" className="text-xl font-semibold tracking-tight">
              New API key
            </h2>
            <p className="text-muted text-sm">
              For the <code>formscript</code> command line tool and scripts. A key has the same
              access as a connected agent. Name it after where it lives, such as "laptop".
            </p>
          </div>
          {newKey && (
            <div role="status" className="panel paper space-y-2 p-4">
              <p className="text-sm font-medium">
                Copy the key for {newKey.name} now. It will not be shown again.
              </p>
              <input
                readOnly
                aria-label="New API key"
                value={newKey.key}
                onFocus={(event) => event.currentTarget.select()}
                className="field font-mono text-sm"
              />
              <p className="text-muted text-sm">
                Then run <code>npx formscript login</code> and paste it, or set{" "}
                <code>FORMSCRIPT_API_KEY</code>.
              </p>
            </div>
          )}
          <form onSubmit={(event) => void makeKey(event)} className="flex gap-2">
            <input
              aria-label="Key name"
              placeholder="Key name"
              required
              maxLength={40}
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="field flex-1"
            />
            <button type="submit" className="btn btn-primary" disabled={!hydrated || busy !== null}>
              {busy === "create" ? "Making..." : "Make key"}
            </button>
          </form>
        </section>

        <section aria-labelledby="delete-heading" className="space-y-4">
          <div className="space-y-1">
            <h2 id="delete-heading" className="text-xl font-semibold tracking-tight">
              Delete account
            </h2>
            <p className="text-muted text-sm">
              Deletes your account, every model and version, your API keys and connected agents,
              right away. Share links stop working. This cannot be undone.
            </p>
          </div>
          <form onSubmit={(event) => void deleteAccount(event)} className="flex gap-2">
            <input
              type="password"
              aria-label="Password"
              placeholder="Your password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="field flex-1"
            />
            <button type="submit" className="btn" disabled={!hydrated || busy !== null}>
              {busy === "delete" ? "Deleting..." : "Delete my account"}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
