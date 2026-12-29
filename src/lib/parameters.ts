import { parseScadParameters, updateScadParameter } from "./scad-params";
import type { KernelLanguage } from "./kernel";
import type { ScadParameter } from "./scad-params";

export type Parameter = ScadParameter;

const NUMBER = String.raw`[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?`;

/** The part of a parameter line after its value: the range comment, such as `[10:1:100]`. */
const RANGE = (comment: string) =>
  String.raw`${comment}[ \t]*\[[ \t]*(?<first>${NUMBER})[ \t]*:[ \t]*(?<second>${NUMBER})[ \t]*` +
  String.raw`(?::[ \t]*(?<third>${NUMBER})[ \t]*)?\][^\r\n]*$`;

/**
 * A top-level assignment with a Customizer-style range in its comment. Only unindented lines
 * count, so values inside functions do not.
 *
 * - Python (build123d): `width = 40  # [10:1:100]`
 * - JavaScript (JSCAD): `const width = 40; // [10:1:100]`, also with `let` or `var`
 */
const PARAMETER_LINE: Record<Exclude<KernelLanguage, "openscad">, RegExp> = {
  build123d: new RegExp(
    String.raw`^(?<name>[A-Za-z_]\w*)[ \t]*=[ \t]*(?<value>${NUMBER})[ \t]*` + RANGE("#"),
    "dgm",
  ),
  jscad: new RegExp(
    String.raw`^(?:const|let|var)[ \t]+(?<name>[A-Za-z_$][\w$]*)[ \t]*=[ \t]*` +
      String.raw`(?<value>${NUMBER})[ \t]*;?[ \t]*` +
      RANGE("//"),
    "dgm",
  ),
};

function locate(code: string, language: Exclude<KernelLanguage, "openscad">) {
  const parameters = new Map<string, Parameter & { start: number; end: number }>();
  for (const match of code.matchAll(PARAMETER_LINE[language])) {
    const { name, value = "", first, second, third } = match.groups ?? {};
    const start = match.indices?.groups?.value?.[0];
    if (!name || start === undefined) continue;
    const min = Number(first);
    const max = Number(third ?? second);
    const step = third === undefined ? 1 : Number(second);
    if (min >= max || step <= 0) continue;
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
  return locate(code, language).map(({ name, value, min, max, step }) => ({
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
  const parameter = locate(code, language).find((candidate) => candidate.name === name);
  if (!parameter || !Number.isFinite(value)) return code;
  return code.slice(0, parameter.start) + String(value) + code.slice(parameter.end);
}
