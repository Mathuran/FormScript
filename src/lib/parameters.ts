import { parseScadParameters, updateScadParameter } from "./scad-params";
import type { KernelLanguage } from "./kernel";
import type { ScadParameter } from "./scad-params";

export type Parameter = ScadParameter;

const NUMBER = String.raw`[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?`;

/**
 * A top-level Python assignment with a Customizer-style range in its comment, such as
 * `width = 40  # [10:1:100]`. Only unindented lines count, so values inside functions do not.
 */
const PYTHON_PARAMETER = new RegExp(
  String.raw`^(?<name>[A-Za-z_]\w*)(?<equals>[ \t]*=[ \t]*)(?<value>${NUMBER})[ \t]*` +
    String.raw`#[ \t]*\[[ \t]*(?<first>${NUMBER})[ \t]*:[ \t]*(?<second>${NUMBER})[ \t]*` +
    String.raw`(?::[ \t]*(?<third>${NUMBER})[ \t]*)?\][^\r\n]*$`,
  "gm",
);

function locatePython(code: string) {
  const parameters = new Map<string, Parameter & { start: number; end: number }>();
  for (const match of code.matchAll(PYTHON_PARAMETER)) {
    const { name, equals = "", value = "", first, second, third } = match.groups ?? {};
    if (!name) continue;
    const min = Number(first);
    const max = Number(third ?? second);
    const step = third === undefined ? 1 : Number(second);
    if (min >= max || step <= 0) continue;
    const start = match.index + name.length + equals.length;
    parameters.set(name, {
      name,
      value: Number(value),
      min,
      max,
      step,
      start,
      end: start + value.length,
    });
  }
  return [...parameters.values()];
}

/** The adjustable dimensions of an entry file, in the language's own comment syntax. */
export function parseParameters(code: string, language: KernelLanguage): Array<Parameter> {
  if (language === "openscad") return parseScadParameters(code);
  return locatePython(code).map(({ name, value, min, max, step }) => ({
    name,
    value,
    min,
    max,
    step,
  }));
}

/** Replaces one parameter's value, leaving every other character as it was. */
export function updateParameter(
  code: string,
  language: KernelLanguage,
  name: string,
  value: number,
): string {
  if (language === "openscad") return updateScadParameter(code, name, value);
  const parameter = locatePython(code).find((candidate) => candidate.name === name);
  if (!parameter || !Number.isFinite(value)) return code;
  return code.slice(0, parameter.start) + String(value) + code.slice(parameter.end);
}
