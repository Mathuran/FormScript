import { describe, expect, it } from "vitest";
import { checkModelFiles, designWarnings, parseDesign } from "./design";
import type { GeometryStats, PartInfo } from "./kernel";

const hinge = {
  name: "hinge",
  type: "hinge",
  a: "base",
  b: "lid",
  anchor: [0, 15, 20],
  axis: [1, 0, 0],
  limits: [0, 110],
};

const errorOf = (value: unknown) => {
  const result = parseDesign(JSON.stringify(value));
  return result.ok ? null : result.error;
};

describe("parseDesign", () => {
  it("accepts parts and joints", () => {
    const design = { version: 1, parts: { lid: { color: "#e07a3f" } }, joints: [hinge] };
    expect(errorOf(design)).toBeNull();
  });

  it("names the field to fix", () => {
    expect(errorOf({ version: 1, parts: { lid: { colour: "red" } } })).toContain("parts.lid");
    expect(errorOf({ version: 1, parts: { Lid: {} } })).toContain("lower-case letters");
    expect(errorOf({ version: 1, joints: [{ ...hinge, limits: [5, 9] }] })).toContain(
      "joints[0].limits",
    );
    expect(errorOf({ version: 1, joints: [hinge, hinge] })).toContain('"hinge" is used twice');
  });

  it("refuses a gear without its hinges", () => {
    const gear = { name: "mesh", type: "gear", a: "hinge", b: "crank", ratio: -2 };
    expect(errorOf({ version: 1, joints: [hinge, gear] })).toContain('no hinge named "crank"');
  });
});

describe("checkModelFiles", () => {
  it("does not count the design file as source", () => {
    const files = { "main.scad": "cube(1);", "formscript.json": '{"version":1}' };
    expect(checkModelFiles(files, "main.scad", "openscad")).toBeNull();
    expect(checkModelFiles({ ...files, "other.json": "{}" }, "main.scad", "openscad")).toContain(
      "other.json",
    );
  });
});

describe("designWarnings", () => {
  it("reports parts the geometry does not have", () => {
    const zero = { x: 0, y: 0, z: 0 };
    const stats: GeometryStats = {
      boundingBox: { min: zero, max: zero, size: zero },
      volume: 0,
      triangles: 0,
      manifold: true,
    };
    const base: PartInfo = { name: "base", firstTriangle: 0, triangleCount: 0, stats };
    const files = { "formscript.json": JSON.stringify({ version: 1, joints: [hinge] }) };
    const warnings = designWarnings(files, [base]);
    expect(warnings.map(({ message }) => message)).toEqual([
      'joints[0].b: there is no part named "lid". Parts: base.',
    ]);
  });
});
