/** Type guards for untrusted values, such as parsed JSON. Safe to import from the browser. */

/** True for any non-null object, so its properties can be read as `unknown`. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
