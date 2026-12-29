import { describe, expect, it } from "vitest";
import { geometryHash } from "../server/geometry-hash";
import { buildPlanText, partStates, partsWithoutStep, viewerBuild } from "./build-plan";
import { DESIGN_FILE, parseDesign } from "./design";
import { partStl } from "./kernel";
import { readMesh } from "./mesh";
import { box, toStl } from "./test-meshes";
import type { ViewerPart } from "./viewer";

const NAMES = ["base", "lid", "pin"];
const STEPS = [
  { title: "Clear the table" },
  { title: "Set down the base", parts: ["base"] },
  { title: "Add the lid", text: "Press it on.\nIt clicks.", parts: ["lid"] },
  { title: "Turn the base over", parts: ["base"] },
];

const part = (name: string, quantity?: number): ViewerPart => ({
  name,
  firstTriangle: 0,
  triangleCount: 12,
  stats: {
    boundingBox: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 40, y: 30, z: 12.46 },
      size: { x: 40, y: 30, z: 12.46 },
    },
    volume: 1,
    triangles: 12,
    manifold: true,
  },
  ...(quantity ? { quantity } : {}),
});

describe("partStates", () => {
  it("highlights the step's parts, keeps earlier ones and hides later ones", () => {
    expect(partStates(STEPS, 1, NAMES)).toEqual(["new", "hidden", "hidden"]);
    expect(partStates(STEPS, 2, NAMES)).toEqual(["placed", "new", "hidden"]);
  });

  it("highlights a part again when a later step uses it", () => {
    expect(partStates(STEPS, 3, NAMES)).toEqual(["new", "placed", "hidden"]);
  });

  it("shows the finished design before any part is named", () => {
    expect(partStates(STEPS, 0, NAMES)).toEqual(["placed", "placed", "placed"]);
  });
});

it("finds parts that no step adds", () => {
  expect(partsWithoutStep(STEPS, NAMES)).toEqual(["pin"]);
});

describe("viewerBuild", () => {
  const files = { "main.scad": "cube(10);" };
  const hash = geometryHash(files, "main.scad");
  const plan = { version: 1 as const, build: { geometry: hash, steps: STEPS } };

  it("is current until the geometry or the entry file changes", () => {
    const outdated = (geometry: string) => viewerBuild(plan, geometry)?.outdated;
    expect(outdated(hash)).toBe(false);
    expect(outdated(geometryHash({ "main.scad": "cube(11);" }, "main.scad"))).toBe(true);
    expect(outdated(geometryHash(files, "other.scad"))).toBe(true);
  });

  it("does not depend on the design file or on the order of files", () => {
    const two = { "a.scad": "1", "b.scad": "2" };
    const reordered = { [DESIGN_FILE]: "{}", "b.scad": "2", "a.scad": "1" };
    expect(geometryHash(reordered, "a.scad")).toBe(geometryHash(two, "a.scad"));
  });

  it("does not call a hand-written plan outdated", () => {
    expect(viewerBuild({ version: 1, build: { steps: STEPS } }, hash)?.outdated).toBe(false);
  });

  it("is null without steps", () => {
    expect(viewerBuild({ version: 1 }, hash)).toBeNull();
    expect(viewerBuild({ version: 1, build: { steps: [] } }, hash)).toBeNull();
  });

  it("refuses a hash that is not one", () => {
    expect(parseDesign('{"version":1,"build":{"geometry":"abc"}}').ok).toBe(false);
  });
});

it("writes the plan as text", () => {
  const build = {
    steps: STEPS.slice(1, 3),
    items: [{ name: "M3 screw", quantity: 4, note: "8 mm long" }],
    outdated: false,
  };
  const parts = [part("base"), part("lid", 2)];
  expect(buildPlanText({ title: "Box", version: 3 }, build, parts)).toBe(
    `How to build Box (version 3)

Parts to make:
- 1 × base, 40 × 30 × 12.5 mm
- 2 × lid, 40 × 30 × 12.5 mm

Things to buy:
- 4 × M3 screw (8 mm long)

Steps:
1. Set down the base [base]
2. Add the lid [lid]
   Press it on.
   It clicks.`,
  );
  expect(
    buildPlanText({ title: "Box", version: 3 }, { ...build, outdated: true }, parts),
  ).toContain("may be out of date");
});

it("cuts one part out of the merged STL", () => {
  const [small, large] = [box(1, 1, 1), box(20, 10, 5)];
  const merged = toStl([...small, ...large]);
  const cut = partStl(merged, {
    ...part("large"),
    firstTriangle: small.length,
    triangleCount: large.length,
  });
  expect(readMesh(cut)?.bounds.size).toEqual({ x: 20, y: 10, z: 5 });
});
