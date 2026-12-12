export interface ScadParameter {
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
}

interface LocatedParameter extends ScadParameter {
  /** Where the value's text sits in the source. */
  start: number;
  end: number;
}

const NUMBER = String.raw`[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?`;

/**
 * Reads the source left to right. The alternatives are, in order: an annotated assignment,
 * text to skip whole (so its contents are never mistaken for code), and nesting brackets.
 */
const SCANNER = new RegExp(
  [
    String.raw`(?<![\w$])(?<name>\$?[A-Za-z_]\w*)(?<equals>[ \t]*=[ \t]*)(?<value>${NUMBER})[ \t]*;` +
      String.raw`[ \t]*//[ \t]*\[[ \t]*(?<first>${NUMBER})[ \t]*:[ \t]*(?<second>${NUMBER})[ \t]*` +
      String.raw`(?::[ \t]*(?<third>${NUMBER})[ \t]*)?\][^\r\n]*`,
    String.raw`/\*[\s\S]*?(?:\*/|$)|//[^\r\n]*|"(?:\\[\s\S]|[^"\\])*(?:"|$)`,
    String.raw`(?<open>[{(\[])|(?<close>[})\]])`,
  ].join("|"),
  "g",
);

function locateParameters(code: string): Array<LocatedParameter> {
  // OpenSCAD uses a variable's last assignment, so a later duplicate replaces an earlier one.
  const parameters = new Map<string, LocatedParameter>();
  let depth = 0;

  for (const match of code.matchAll(SCANNER)) {
    const { name, equals = "", value = "", first, second, third, open, close } = match.groups ?? {};
    if (open) depth += 1;
    else if (close) depth = Math.max(0, depth - 1);
    if (!name || depth > 0) continue;

    // Customizer ranges are [min:max] or [min:step:max].
    const min = Number(first);
    const max = Number(third ?? second);
    const step = third === undefined ? 1 : Number(second);
    if (min >= max || step <= 0) continue;

    const start = match.index + name.length + equals.length;
    const end = start + value.length;
    parameters.set(name, { name, value: Number(value), min, max, step, start, end });
  }
  return [...parameters.values()];
}

/**
 * Finds top-level numeric variables with a Customizer range, such as `width = 10; // [5:50]`
 * or `width = 10; // [5:0.5:50]`. Variables without a valid range are left out.
 */
export function parseScadParameters(code: string): Array<ScadParameter> {
  return locateParameters(code).map(({ name, value, min, max, step }) => ({
    name,
    value,
    min,
    max,
    step,
  }));
}

/**
 * Replaces one parameter's value and leaves every other character as it was. Returns the code
 * unchanged if `name` is not a parameter found by `parseScadParameters`.
 */
export function updateScadParameter(code: string, name: string, nextValue: number): string {
  const parameter = locateParameters(code).find((candidate) => candidate.name === name);
  if (!parameter || !Number.isFinite(nextValue)) return code;
  return code.slice(0, parameter.start) + String(nextValue) + code.slice(parameter.end);
}
