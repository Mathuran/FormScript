import { useState } from "react";
import { usePrintCheck } from "../hooks/usePrintCheck";
import { DEFAULT_PRINTER, PRINTERS, PRINTER_IDS, isPrinterId } from "../lib/printers";
import type { PrintCheck as Check, PrintCheckId } from "../lib/printability";

const STORAGE_KEY = "formscript-printer";

const CHECK_NAMES: Record<PrintCheckId, string> = {
  watertight: "Watertight",
  fits_bed: "Bed fit",
  overhangs: "Overhangs",
  thin_walls: "Thin walls",
  bed_contact: "Bed contact",
};

const STATUS_NAMES: Record<Check["status"], string> = {
  pass: "OK",
  warn: "Check",
  fail: "Problem",
};

function savedPrinter() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return isPrinterId(saved) ? saved : DEFAULT_PRINTER;
  } catch {
    return DEFAULT_PRINTER;
  }
}

interface PrintCheckProps {
  stlBuffer: ArrayBuffer | null;
  /** Highlights triangles of the mesh in the 3D view. An empty list clears them. */
  onPointOut: (triangleIds: ReadonlyArray<number>) => void;
}

/** The Studio panel that says whether the model on screen will print. Checks only while open. */
export function PrintCheck(props: PrintCheckProps) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="accordion"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (!event.currentTarget.open) props.onPointOut([]);
      }}
    >
      <summary>
        <h2 className="label">Print check</h2>
      </summary>
      <div className="accordion-body">{open && <Report {...props} />}</div>
    </details>
  );
}

function Report({ stlBuffer, onPointOut }: PrintCheckProps) {
  const [printer, setPrinter] = useState(savedPrinter);
  const report = usePrintCheck(stlBuffer, printer);
  /** The check shown on the model, and the report it is from: a new report shows none. */
  const [shown, setShown] = useState<Check | null>(null);

  function choosePrinter(value: string) {
    if (!isPrinterId(value)) return;
    setPrinter(value);
    onPointOut([]);
    try {
      localStorage.setItem(STORAGE_KEY, value);
    } catch {
      // Storage can be blocked. The choice still applies until the page is reloaded.
    }
  }

  function toggle(check: Check) {
    const next = shown === check ? null : check;
    setShown(next);
    onPointOut(next?.triangleIds ?? []);
  }

  return (
    <div className="space-y-4">
      <label className="block space-y-1">
        <span className="text-sm font-medium">Printer</span>
        <select
          className="field"
          value={printer}
          onChange={(event) => choosePrinter(event.target.value)}
        >
          {PRINTER_IDS.map((id) => {
            const { name, bed } = PRINTERS[id];
            return (
              <option key={id} value={id}>
                {name} ({bed.x} × {bed.y} × {bed.z} mm)
              </option>
            );
          })}
        </select>
      </label>
      <div role="status">
        {report === undefined && (
          <p className="text-muted text-sm">
            {stlBuffer ? "Checking..." : "No model to check yet."}
          </p>
        )}
        {report === null && <p className="alert">This model could not be checked.</p>}
        {report && (
          <ul className="space-y-3">
            {report.checks.map((check) => (
              <li key={check.id} className="text-sm">
                <p className="flex items-baseline justify-between gap-3">
                  <span className="font-medium">{CHECK_NAMES[check.id]}</span>
                  <span className={`label ${check.status === "pass" ? "" : "text-danger"}`}>
                    {STATUS_NAMES[check.status]}
                  </span>
                </p>
                <p className="text-muted">{check.summary}</p>
                {check.triangleIds.length > 0 && (
                  <button
                    type="button"
                    className="link"
                    aria-pressed={shown === check}
                    onClick={() => toggle(check)}
                  >
                    {shown === check ? "Hide on the model" : "Show on the model"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="text-muted text-sm">
        For filament printing the way the model stands now, with a 0.4 mm nozzle.
      </p>
    </div>
  );
}
