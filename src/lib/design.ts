/**
 * `formscript.json`: everything about a design that is not geometry. It is a file of the model
 * like any other, so versions, forks, restore and sharing carry it along.
 *
 * Every section is optional and unknown keys are refused, so a typo is reported rather than
 * ignored. Lengths are millimetres, angles are degrees, forces are newtons, and coordinates are
 * the assembled pose, with Z up.
 */
import * as z from "zod";
import { MAX_FILE_LENGTH, MAX_PARTS, PART_NAME, checkFiles } from "./kernel";
import type { Diagnostic, KernelLanguage, PartInfo } from "./kernel";

export const DESIGN_FILE = "formscript.json";

/** What a part can be made of. Physics and stress tests look their properties up by this name. */
export const MATERIALS = ["pla", "petg", "abs", "aluminium-6061"] as const;
export type Material = (typeof MATERIALS)[number];

const NAME_HELP = "Use lower-case letters, digits and dashes, such as lid.";
const name = z.string().max(40, "Use at most 40 characters.").regex(PART_NAME, NAME_HELP);
const vector = z.tuple([z.number(), z.number(), z.number()]);
const direction = vector.refine(
  (axis) => axis.some((value) => value !== 0),
  "Give a direction, such as [0, 0, 1].",
);
/** [lowest, highest] travel. The assembled pose is 0, so the range includes it. */
const limits = z
  .tuple([z.number(), z.number()])
  .refine(
    ([low, high]) => low <= 0 && high >= 0,
    "The modelled pose is 0, so limits run from 0 or less to 0 or more, such as [0, 110].",
  );

const part = z.strictObject({
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Use a colour such as #e07a3f.")
    .optional(),
  material: z.enum(MATERIALS).optional(),
  /** How many of this part the finished design needs. */
  quantity: z.number().int().min(1).max(999).optional(),
});

/** `a` and `b` name parts, and b moves relative to a. On a gear they name two hinges instead. */
const between = { name, a: name, b: name };
const joint = z
  .discriminatedUnion("type", [
    z.strictObject({ ...between, type: z.literal("fixed") }),
    z.strictObject({
      ...between,
      type: z.literal("hinge"),
      anchor: vector,
      /** Positive angles turn b about this axis by the right-hand rule. */
      axis: direction,
      limits: limits.optional(),
    }),
    z.strictObject({
      ...between,
      type: z.literal("slider"),
      axis: direction,
      limits: limits.optional(),
    }),
    z.strictObject({ ...between, type: z.literal("ball"), anchor: vector }),
    z.strictObject({
      ...between,
      type: z.literal("gear"),
      /** Turns of `b` for one turn of `a`. Negative when they turn opposite ways, as two outside gears do. */
      ratio: z.number().refine((ratio) => ratio !== 0, "The ratio cannot be 0."),
    }),
  ])
  .refine(({ a, b }) => a !== b, { path: ["b"], error: "A joint needs two different names." });

/** A side of the part, or a box that holds the surface meant. */
const region = z.union(
  [
    z.enum(["-x", "+x", "-y", "+y", "-z", "+z"]),
    z
      .strictObject({ min: vector, max: vector })
      .refine(
        ({ min, max }) => min.every((low, axis) => low <= (max[axis] ?? low)),
        "Each min must be at most its max.",
      ),
  ],
  { error: 'Use a side such as "+z", or a box: { "min": [x, y, z], "max": [x, y, z] }.' },
);

/** What one stress test does to a part. The stress_test tool takes the same fields. */
export const stressSetup = {
  material: z.enum(MATERIALS).optional(),
  /** Everything held still: one region, or several, such as both ends of a shelf. */
  hold: z.union([region, z.array(region).min(1).max(4)]),
  /** The force, in newtons, is shared over the whole region. */
  load: z.strictObject({
    region,
    force: vector.refine(
      (force) => force.some((value) => value !== 0),
      "Give a force in newtons, such as [0, 0, -10].",
    ),
  }),
  /** The way printed layers are stacked. Prints are weakest pulled apart this way. */
  layers: z.enum(["x", "y", "z"]).optional(),
};
const stressTest = z.strictObject({ name, part: name, ...stressSetup });

const build = z.strictObject({
  /**
   * A hash of the geometry the steps were written for, set by set_build_plan. When it no longer
   * matches, the steps may be out of date.
   */
  geometry: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "Leave this out. set_build_plan fills it in.")
    .optional(),
  steps: z
    .array(
      z.strictObject({
        title: z.string().min(1).max(120),
        text: z.string().max(2_000).optional(),
        parts: z.array(name).max(MAX_PARTS).optional(),
        /** The way the parts of this step move into place. */
        direction: direction.optional(),
      }),
    )
    .max(50)
    .optional(),
  items: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(120),
        quantity: z.number().int().min(1).max(9_999),
        note: z.string().max(500).optional(),
      }),
    )
    .max(100)
    .optional(),
});

/** Reports the second and later uses of a name. */
function uniqueNames(items: Array<{ name: string }>, context: z.RefinementCtx) {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.name)) {
      context.addIssue({
        code: "custom",
        path: [index, "name"],
        message: `"${item.name}" is used twice.`,
      });
    }
    seen.add(item.name);
  });
}

export const designSchema = z.strictObject({
  version: z.literal(1),
  /** By part name. Parts not listed here use defaults. */
  parts: z.record(name, part).optional(),
  joints: z
    .array(joint)
    .max(50)
    .superRefine((joints, context) => {
      uniqueNames(joints, context);
      const hinges = new Set(
        joints.filter(({ type }) => type === "hinge").map((item) => item.name),
      );
      joints.forEach((item, index) => {
        if (item.type !== "gear") return;
        for (const side of ["a", "b"] as const) {
          if (hinges.has(item[side])) continue;
          context.addIssue({
            code: "custom",
            path: [index, side],
            message: `A gear links two hinges, and there is no hinge named "${item[side]}".`,
          });
        }
      });
    })
    .optional(),
  stressTests: z.array(stressTest).max(20).superRefine(uniqueNames).optional(),
  build: build.optional(),
});

export type Design = z.infer<typeof designSchema>;
export type Joint = NonNullable<Design["joints"]>[number];
export type StressTest = NonNullable<Design["stressTests"]>[number];
export type BuildPlan = NonNullable<Design["build"]>;
export type BuildStep = NonNullable<BuildPlan["steps"]>[number];
export type BuildItem = NonNullable<BuildPlan["items"]>[number];

/** What an agent writes in a build plan. set_build_plan adds the geometry hash. */
export const buildPlanInput = {
  steps: build.shape.steps.unwrap().min(1, "Give at least one step."),
  items: build.shape.items.unwrap(),
};

export type DesignResult = { ok: true; design: Design } | { ok: false; error: string };

/** Such as `joints[0].axis`. */
const pathText = (path: ReadonlyArray<PropertyKey>) =>
  path
    .map((key, index) =>
      typeof key === "number" ? `[${key}]` : `${index === 0 ? "" : "."}${String(key)}`,
    )
    .join("");

/** A bad key, such as a part name, carries its reason one level down. */
const issueText = (issue: z.core.$ZodIssue) =>
  issue.code === "invalid_key" ? (issue.issues[0]?.message ?? issue.message) : issue.message;

const MAX_REPORTED = 8;

/** Reads a design file. The error names each field to fix, for a person or an agent. */
export function parseDesign(source: string): DesignResult {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `${DESIGN_FILE} is not valid JSON: ${reason}` };
  }
  const parsed = designSchema.safeParse(value);
  if (parsed.success) return { ok: true, design: parsed.data };
  const { issues } = parsed.error;
  const lines = issues
    .slice(0, MAX_REPORTED)
    .map((issue) => `- ${pathText(issue.path) || "the whole file"}: ${issueText(issue)}`);
  if (issues.length > MAX_REPORTED) lines.push(`- and ${issues.length - MAX_REPORTED} more`);
  return { ok: false, error: `${DESIGN_FILE} is not valid:\n${lines.join("\n")}` };
}

/** The design file of a model, or an empty design if it has none. */
export function readDesign(files: Record<string, string>): DesignResult {
  const source = files[DESIGN_FILE];
  return source === undefined ? { ok: true, design: { version: 1 } } : parseDesign(source);
}

/** The files a kernel compiles: all but the design file. Only these decide the geometry. */
export function geometryFiles(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([path]) => path !== DESIGN_FILE));
}

/** Returns why a model's files, design file included, cannot be saved, or null if they can. */
export function checkModelFiles(
  files: Record<string, string>,
  entry: string,
  language: KernelLanguage,
): string | null {
  const source = files[DESIGN_FILE];
  if (source !== undefined && source.length > MAX_FILE_LENGTH) {
    return `"${DESIGN_FILE}" is longer than ${MAX_FILE_LENGTH} characters.`;
  }
  const design = readDesign(files);
  if (!design.ok) return design.error;
  return checkFiles(geometryFiles(files), entry, language);
}

/**
 * Where a design names parts the geometry does not have, such as after a part was renamed. The
 * file is still valid, so these are for warnings, or for a tool to refuse what it was just given.
 */
export function unknownParts(
  design: Design,
  partNames: ReadonlyArray<string>,
): Array<{ path: string; name: string }> {
  const known = new Set(partNames);
  const used: Array<{ path: string; name: string }> = [];
  for (const key of Object.keys(design.parts ?? {})) used.push({ path: `parts.${key}`, name: key });
  design.joints?.forEach((item, index) => {
    if (item.type === "gear") return;
    used.push({ path: `joints[${index}].a`, name: item.a });
    used.push({ path: `joints[${index}].b`, name: item.b });
  });
  design.stressTests?.forEach((test, index) =>
    used.push({ path: `stressTests[${index}].part`, name: test.part }),
  );
  design.build?.steps?.forEach((step, index) =>
    step.parts?.forEach((key, at) =>
      used.push({ path: `build.steps[${index}].parts[${at}]`, name: key }),
    ),
  );
  return used.filter((use) => !known.has(use.name));
}

/** Warnings to add to a compile, for a design file that names parts the model does not have. */
export function designWarnings(
  files: Record<string, string>,
  parts: ReadonlyArray<PartInfo>,
): Array<Diagnostic> {
  const read = readDesign(files);
  if (!read.ok) return [{ severity: "warning", message: read.error, file: DESIGN_FILE }];
  const names = parts.map(({ name: known }) => known);
  return unknownParts(read.design, names).map(({ path, name: missing }) => ({
    severity: "warning",
    message: `${path}: there is no part named "${missing}". Parts: ${names.join(", ")}.`,
    file: DESIGN_FILE,
  }));
}
