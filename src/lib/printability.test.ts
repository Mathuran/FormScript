import { describe, expect, it } from "vitest";
import { readMesh } from "./mesh";
import { checkPrintability } from "./printability";
import { box, prism, toStl } from "./test-meshes";
import type { PrintCheckId } from "./printability";
import type { Facet } from "./test-meshes";

const SETTINGS = { bed: { x: 256, y: 256, z: 256 }, maxOverhang: 45, minWall: 0.8 };

function check(facets: ReadonlyArray<Facet>, id: PrintCheckId) {
  const mesh = readMesh(toStl(facets));
  if (!mesh) throw new Error("The test mesh is empty.");
  const found = checkPrintability(mesh, SETTINGS).checks.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`No ${id} check.`);
  return found;
}

/** An L on its head: a 10 mm post with a ledge reaching `reach` out from z = 25 to 30. */
const ledge = (reach: number) =>
  prism(
    [
      [0, 0],
      [10, 0],
      [10, 25],
      [10 + reach, 25],
      [10 + reach, 30],
      [0, 30],
    ],
    [
      [0, 1, 2],
      [0, 2, 5],
      [2, 3, 4],
      [2, 4, 5],
    ],
    30,
  );

/** A block standing on two 10 mm feet, `gap` apart. */
const arch = (gap: number) =>
  prism(
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [10 + gap, 10],
      [10 + gap, 0],
      [20 + gap, 0],
      [20 + gap, 20],
      [0, 20],
    ],
    [
      [0, 1, 2],
      [0, 2, 7],
      [2, 3, 7],
      [3, 6, 7],
      [3, 4, 5],
      [3, 5, 6],
    ],
    30,
  );

describe("checkPrintability", () => {
  it("passes a plain block on every check", () => {
    const mesh = readMesh(toStl(box(40, 30, 10)));
    expect(mesh && checkPrintability(mesh, SETTINGS).status).toBe("pass");
  });

  it("tells holes from hairline cracks", () => {
    const block = box(20, 20, 20);
    expect(check(block.slice(1), "watertight").status).toBe("fail");
    // One corner of one facet, moved less than a slicer notices.
    const cracked = block.map((facet, index): Facet => {
      if (index > 0) return facet;
      const [[x, y, z], b, c] = facet;
      return [[x + 0.002, y, z], b, c];
    });
    expect(check(cracked, "watertight").status).toBe("warn");
  });

  it("notices a surface that is inside out", () => {
    const flipped = box(20, 20, 20).map(([a, b, c]): Facet => [a, c, b]);
    expect(check(flipped, "watertight").status).toBe("fail");
  });

  it("tries turning a model before saying it does not fit", () => {
    expect(check(box(250, 20, 10), "fits_bed").status).toBe("pass");
    expect(check(box(330, 8, 10), "fits_bed").summary).toContain("when turned");
    expect(check(box(20, 20, 300), "fits_bed").status).toBe("warn");
    expect(check(box(500, 300, 10), "fits_bed").status).toBe("fail");
  });

  it("flags a ledge that hangs free, and where it is", () => {
    const found = check(ledge(8), "overhangs");
    expect(found.status).toBe("warn");
    expect(found.spots).toEqual([
      { at: { x: 14, y: 15, z: 25 }, note: "240 mm² overhang, up to 90°" },
    ]);
    expect(found.triangleIds).toHaveLength(2);
    expect(check(ledge(0.6), "overhangs").status).toBe("pass");
  });

  it("lets short bridges through, but not long ones", () => {
    expect(check(arch(8), "overhangs").status).toBe("pass");
    expect(check(arch(30), "overhangs").spots[0]?.note).toContain("spanning 30 mm");
  });

  it("allows slopes up to the limit", () => {
    const leaning = (reach: number) =>
      prism(
        [
          [0, 0],
          [20, 0],
          [20 + reach, 20],
          [0, 20],
        ],
        [
          [0, 1, 2],
          [0, 2, 3],
        ],
        20,
      );
    expect(check(leaning(20), "overhangs").status).toBe("pass");
    expect(check(leaning(30), "overhangs").status).toBe("warn");
  });

  it("measures walls, and does not mistake a sharp edge for one", () => {
    expect(check(box(0.8, 30, 20), "thin_walls").status).toBe("pass");
    expect(check(box(0.5, 30, 20), "thin_walls").summary).toContain("0.5 mm");
    // Flat plates only have to be two layers thick.
    expect(check(box(30, 30, 0.5), "thin_walls").status).toBe("pass");
    const wedge = prism(
      [
        [0, 0],
        [20, 0],
        [0, 20],
      ],
      [[0, 1, 2]],
      20,
    );
    expect(check(wedge, "thin_walls").status).toBe("pass");
  });

  it("warns when a tall model has little to stand on", () => {
    expect(check(box(3, 3, 60), "bed_contact").status).toBe("warn");
    expect(check(box(20, 20, 60), "bed_contact").status).toBe("pass");
  });
});
