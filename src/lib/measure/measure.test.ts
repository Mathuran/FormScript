import { describe, expect, it } from "vitest";
import { buildJscad } from "../jscad";
import { readMesh } from "../mesh";
import { probe } from "./probe";
import { measureBetween, readFeatures } from ".";
import type { Mesh } from "../mesh";

const HEADER = `const { primitives, booleans, transforms, extrusions, hulls } = require("@jscad/modeling");
const { cuboid, cylinder, cylinderElliptic, sphere, torus, roundedCuboid } = primitives;
const { translate, rotate } = transforms;
const box = (w, d, h) => cuboid({ size: [w, d, h], center: [w / 2, d / 2, h / 2] });
const rod = (x, y, z, height, diameter, segments = 48) =>
  cylinder({ height, radius: diameter / 2, segments, center: [x, y, z + height / 2] });
`;

/** Compiles a JSCAD expression with the real kernel, so the tests measure real meshes. */
async function build(expression: string): Promise<Mesh> {
  const built = await buildJscad(`${HEADER}module.exports = { main: () => ${expression} };`);
  if (!built.ok) throw new Error(built.message);
  const mesh = readMesh(built.stl);
  if (!mesh) throw new Error("Expected a mesh.");
  return mesh;
}

const PLATE = `booleans.subtract(
  booleans.union(box(60, 40, 10), rod(5, 20, 9, 9, 6)),
  rod(8, 8, -1, 12, 3.2), rod(52, 8, -1, 12, 3.2),
  rod(30, 20, 4, 10, 10),
  rod(20, 20, -1, 12, 4), rod(20, 20, 7, 4, 8),
)`;

describe("readFeatures", () => {
  it("finds the size, depth and ends of each hole", async () => {
    const { holes, posts, arcs, bodies } = readFeatures(await build(PLATE));
    const shown = holes.map((hole) => [
      Number(hole.diameter.toFixed(3)),
      Number(hole.length.toFixed(3)),
      hole.through,
      hole.stepped,
    ]);
    expect(shown).toEqual([
      [10, 6, false, false],
      [8, 3, true, true],
      [4, 7, true, false],
      [3.2, 10, true, false],
      [3.2, 10, true, false],
    ]);
    expect(holes.map(({ id }) => id)).toEqual(["H1", "H2", "H3", "H4", "H5"]);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.diameter).toBeCloseTo(6, 3);
    expect(posts[0]?.length).toBeCloseTo(8, 3);
    expect(arcs).toHaveLength(0);
    expect(bodies).toHaveLength(1);
  });

  it("gives the largest pin that fits a coarse hole", async () => {
    const [hole] = readFeatures(
      await build("booleans.subtract(box(20, 20, 5), rod(10, 10, -1, 7, 10, 8))"),
    ).holes;
    expect(hole?.diameter).toBeCloseTo(10, 3);
    expect(hole?.acrossFlats).toBeCloseTo(10 * Math.cos(Math.PI / 8), 3);
  });

  it("measures a hole drilled at an angle", async () => {
    const mesh = await build(
      "rotate([0.3, 0.6, 0.2], booleans.subtract(box(20, 20, 8), rod(10, 10, -1, 10, 5, 64)))",
    );
    const { holes } = readFeatures(mesh);
    expect(holes).toHaveLength(1);
    // JSCAD moves vertices onto a grid of about 0.0002 mm.
    expect(Math.abs((holes[0]?.diameter ?? 0) - 5)).toBeLessThan(0.001);
    expect(Math.abs((holes[0]?.length ?? 0) - 8)).toBeLessThan(0.001);
    expect(holes[0]?.through).toBe(true);
  });

  it("reads rounded corners as arcs", async () => {
    const mesh = await build(
      "extrusions.extrudeLinear({ height: 4 }, primitives.roundedRectangle({ size: [30, 20], roundRadius: 3, segments: 64 }))",
    );
    const { arcs, holes, posts } = readFeatures(mesh);
    expect([holes.length, posts.length, arcs.length]).toEqual([0, 0, 4]);
    for (const arc of arcs) {
      expect(arc.diameter / 2).toBeCloseTo(3, 2);
      expect(arc.angle).toBeCloseTo(90, 0);
      expect(arc.concave).toBe(false);
    }
  });

  it.each([
    ["a box", "box(10, 20, 30)"],
    ["a ball", "sphere({ radius: 10, segments: 48 })"],
    ["a ring", "torus({ innerRadius: 2, outerRadius: 12, innerSegments: 32, outerSegments: 48 })"],
    [
      "a cone",
      "cylinderElliptic({ height: 10, startRadius: [8, 8], endRadius: [3, 3], segments: 48 })",
    ],
    ["a hexagonal bar", "rod(0, 0, 0, 10, 10, 6)"],
    [
      "a chamfered bar",
      "extrusions.extrudeLinear({ height: 5 }, primitives.polygon({ points: [[0, 0], [20, 0], [20, 18], [18, 20], [0, 20]] }))",
    ],
  ])("does not mistake %s for a cylinder", async (_, expression) => {
    const { holes, posts, arcs } = readFeatures(await build(expression));
    expect([holes, posts, arcs].flat()).toEqual([]);
  });

  it("separates bodies and marks closed cavities", async () => {
    const { bodies } = readFeatures(
      await build(
        "[booleans.subtract(box(20, 20, 20), translate([5, 5, 5], box(10, 10, 10))), translate([30, 0, 0], box(5, 5, 5))]",
      ),
    );
    expect(bodies.map(({ volume }) => Math.round(volume))).toEqual([8000, 125, -1000]);
  });
});

describe("measureBetween", () => {
  it("measures between holes, faces and points", async () => {
    const { holes, faces } = readFeatures(await build(PLATE));
    const [, , , left, right] = holes;
    const side = faces.find(({ normal }) => normal[0] < -0.99);
    const far = faces.find(({ normal }) => normal[0] > 0.99);
    const top = faces.find(({ normal }) => normal[2] > 0.99);
    if (!left || !right || !side || !far || !top) throw new Error("Expected the plate's features.");

    const spacing = measureBetween(left, right);
    expect(spacing.distance).toBeCloseTo(44, 3);
    expect(spacing.edgeToEdge).toBeCloseTo(40.8, 3);
    expect(measureBetween(side, far).distance).toBeCloseTo(60, 3);
    expect(measureBetween(side, left).edgeToEdge).toBeCloseTo(6.4, 3);
    expect(measureBetween({ kind: "point", point: [0, 0, 25] }, top).distance).toBeCloseTo(15, 3);

    const corner = measureBetween(side, top);
    expect(corner.distance).toBeNull();
    expect(corner.angle).toBeCloseTo(90, 3);
  });

  it("finds the shortest line between two axes that cross at a distance", async () => {
    const { holes } = readFeatures(
      await build(`booleans.subtract(
        box(40, 40, 40),
        rod(10, 10, -1, 42, 4),
        translate([-1, 25, 30], rotate([0, Math.PI / 2, 0], rod(0, 0, 0, 42, 6))),
      )`),
    );
    const [wide, narrow] = holes;
    if (!wide || !narrow) throw new Error("Expected two holes.");
    const { distance, angle, from, to } = measureBetween(wide, narrow);
    expect(distance).toBeCloseTo(15, 3);
    expect(angle).toBeCloseTo(90, 3);
    expect(from[2]).toBeCloseTo(30, 3);
    expect(to[0]).toBeCloseTo(10, 3);
  });
});

describe("probe", () => {
  const TRAY = "booleans.subtract(box(60, 40, 25), translate([2, 2, 3], box(56, 36, 30)))";

  it("reads walls and gaps in order, even along the edges of triangles", async () => {
    const mesh = await build(TRAY);
    const across = probe(mesh, [30, 20, 12.5], [1, 0, 0]);
    expect(across.warning).toBeUndefined();
    expect(
      across.spans.map(({ kind, length }) => [kind, Math.round(length * 1000) / 1000]),
    ).toEqual([
      ["material", 2],
      ["gap", 56],
      ["material", 2],
    ]);
    const floor = probe(mesh, [30, 20, 0], [0, 0, -2]);
    expect(floor.spans).toHaveLength(1);
    expect(floor.spans[0]?.length).toBeCloseTo(3, 3);
  });

  it("says so when a line misses, or runs along a face", async () => {
    const mesh = await build(TRAY);
    expect(probe(mesh, [0, 0, 100], [1, 0, 0])).toEqual({ spans: [] });
    expect(probe(mesh, [30, 20, 0], [1, 0, 0]).warning).toMatch(/along a flat face/);
    expect(probe(mesh, [30, 20, 5], [0, 0, 0]).warning).toMatch(/no length/);
  });
});
