import type { VersionSummary } from "../lib/workspace";

const TIME_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function checkLabel(version: VersionSummary) {
  if (!version.check) return "Not checked";
  if (version.check.status === "passed") return "Compiles";
  if (version.check.status === "failed") return "Does not compile";
  return "Not checked";
}

interface VersionHistoryProps {
  versions: Array<VersionSummary>;
  /** The version on screen. */
  current: number;
  onRestore: (number: number) => Promise<void>;
  /** Why restoring is not possible now, or null. */
  restoreBlockedReason: string | null;
}

/** Who changed the model and when, newest first, with a way back to any version. */
export function VersionHistory({
  versions,
  current,
  onRestore,
  restoreBlockedReason,
}: VersionHistoryProps) {
  if (versions.length === 0) return <p className="text-muted text-sm">No versions yet.</p>;
  return (
    <ol className="space-y-3">
      {versions.map((version) => (
        <li key={version.number} className="space-y-1 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono">
              v{version.number} · {version.author.label}
              {version.author.kind === "agent" ? " (agent)" : ""}
            </span>
            {version.number === current ? (
              <span className="label">Current</span>
            ) : (
              <button
                type="button"
                className="link text-sm"
                disabled={restoreBlockedReason !== null}
                title={restoreBlockedReason ?? `Make version ${version.number} current again`}
                onClick={() => void onRestore(version.number)}
              >
                Restore
              </button>
            )}
          </div>
          {version.message && <p>{version.message}</p>}
          <p className="text-muted">
            {TIME_FORMAT.format(version.createdAt)} UTC · {checkLabel(version)}
          </p>
        </li>
      ))}
    </ol>
  );
}
