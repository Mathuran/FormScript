import type { Diagnostic, GeometryStats } from "../lib/kernel";
import type { ServerCheckState } from "./StudioWorkbench";

const MAX_SHOWN_DIAGNOSTICS = 3;

const round = (value: number) => Math.round(value * 10) / 10;

function describeStats({ boundingBox: { size }, volume }: GeometryStats) {
  const cm3 = round(volume / 1000);
  return `${round(size.x)} × ${round(size.y)} × ${round(size.z)} mm, ${cm3} cm³`;
}

function describeDiagnostic({ message, file, line }: Diagnostic) {
  if (line === undefined) return message;
  return `Line ${line}${file && file !== "main.scad" ? ` of ${file}` : ""}: ${message}`;
}

/** A short note in the header on how the server compile of the saved code went. */
export function ServerCheckStatus({ check }: { check: ServerCheckState }) {
  if (check === null) return null;
  switch (check.status) {
    case "checking":
      return <p className="label">Checking on server...</p>;
    case "passed":
      return (
        <p className="label" title={describeStats(check.stats)}>
          Server check passed
        </p>
      );
    case "failed":
      return <p className="label text-danger">Server check failed</p>;
    case "skipped":
      return (
        <p className="label" title={check.message}>
          Server check skipped
        </p>
      );
  }
}

/** What the server compiler rejected, shown beside the parameters. */
export function ServerCheckAlert({ check }: { check: ServerCheckState }) {
  if (check?.status !== "failed") return null;
  const shown = check.diagnostics.slice(0, MAX_SHOWN_DIAGNOSTICS);
  return (
    <div role="alert" className="alert mb-4">
      The server could not compile the saved model.
      <ul className="mt-1 list-disc pl-5">
        {shown.map((diagnostic, index) => (
          <li key={index}>{describeDiagnostic(diagnostic)}</li>
        ))}
      </ul>
    </div>
  );
}
