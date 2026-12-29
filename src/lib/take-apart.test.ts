import { describe, expect, it } from "vitest";
import {
  boundsOf,
  coversMesh,
  explodedOffsets,
  sectionAt,
  sectionPlane,
  spreadOf,
  stressColor,
} from "./take-apart";
import type { Vec3 } from "./selection";
import type { ShownPart } from "./take-apart";

function part(name: string, min: Vec3, max: Vec3, direction?: Vec3): ShownPart {
  const point = ([x, y, z]: Vec3) => ({ x, y, z });
  const size = point([max[0] - min[0], max[1] - min[1], max[2] - min[2]]);
  return {
    name,
    firstTriangle: 0,
    triangleCount: 12,
    stats: {
      boundingBox: { min: point(min), max: point(max), size },
      volume: size.x * size.y * size.z,
      triangles: 12,
      manifold: true,
    },
    ...(direction && { direction }),
  };
}

const base = part("base", [0, 0, 0], [60, 40, 20]);
const lid = part("lid", [0, 0, 20], [60, 40, 23]);

function boxAt({ stats }: ShownPart, offset: Vec3) {
  const { min, max } = stats.boundingBox;
  return {
    min: [min.x + offset[0], min.y + offset[1], min.z + offset[2]],
    max: [max.x + offset[0], max.y + offset[1], max.z + offset[2]],
  };
}

function overlap(parts: ReadonlyArray<ShownPart>, offsets: ReadonlyArray<Vec3>) {
  const boxes = parts.map((each, index) => boxAt(each, offsets[index] ?? [0, 0, 0]));
  return boxes.some((one, index) =>
    boxes
      .slice(index + 1)
      .some((two) =>
        [0, 1, 2].every(
          (axis) =>
            (one.min[axis] ?? 0) < (two.max[axis] ?? 0) &&
            (two.min[axis] ?? 0) < (one.max[axis] ?? 0),
        ),
      ),
  );
}

describe("explodedOffsets", () => {
  it("lifts a lid off its box", () => {
    const [down, up] = explodedOffsets([base, lid]);
    expect(up?.[2]).toBeGreaterThan(20);
    expect(up?.slice(0, 2)).toEqual([0, 0]);
    expect(down?.[2]).toBeLessThan(0);
  });

  it("separates parts that share a centre or sit inside each other", () => {
    const parts = [
      part("shell", [0, 0, 0], [50, 50, 50]),
      part("core", [10, 10, 10], [40, 40, 40]),
      part("pin", [24, 24, 24], [26, 26, 26]),
    ];
    expect(overlap(parts, explodedOffsets(parts))).toBe(false);
  });

  it("lifts what is inside out through the top, in order", () => {
    const board = part("board", [12, 10, 4], [48, 30, 6]);
    const screw = part("screw", [2, 2, 13], [8, 8, 25]);
    const parts = [screw, lid, board, base];
    const offsets = explodedOffsets(parts);
    const height = (index: number) => {
      const shown = parts[index];
      return shown ? (boxAt(shown, offsets[index] ?? [0, 0, 0]).min[2] ?? 0) : 0;
    };
    expect(height(0)).toBeGreaterThan(height(1));
    expect(height(1)).toBeGreaterThan(height(2));
    expect(height(2)).toBeGreaterThan(height(3));
    expect(overlap(parts, offsets)).toBe(false);
  });

  it("takes a part out the opposite way to its build step", () => {
    const [, , screw] = explodedOffsets([
      base,
      lid,
      part("screw", [28, 18, 10], [32, 22, 25], [1, 0, 0]),
    ]);
    expect(screw?.[0]).toBeLessThan(-30);
    expect(screw?.slice(1).map(Math.abs)).toEqual([0, 0]);
  });

  it("leaves one part where it is", () => {
    expect(explodedOffsets([base])).toEqual([[0, 0, 0]]);
  });
});

it("measures the design as it spreads", () => {
  const offsets = explodedOffsets([base, lid]);
  expect(spreadOf([base, lid], offsets, 0).centre).toEqual([30, 20, 11.5]);
  expect(spreadOf([base, lid], offsets, 1).radius).toBeGreaterThan(
    spreadOf([base, lid], offsets, 0).radius,
  );
});

it("accepts only parts that cover the mesh in order", () => {
  const second = { ...lid, firstTriangle: 12 };
  expect(coversMesh([base, second], 24)).toBe(true);
  expect(coversMesh([base, second], 30)).toBe(false);
  expect(coversMesh([second, base], 24)).toBe(false);
  expect(coversMesh([], 24)).toBe(false);
});

describe("section", () => {
  const bounds = boundsOf([{ min: [0, 0, 0], max: [60, 40, 23] }]);

  it("cuts at the depth shown", () => {
    expect(sectionAt({ axis: "x", depth: 0.25, flipped: false }, bounds)).toBe(15);
  });

  it("keeps the back, left and bottom until flipped", () => {
    const keeps = (axis: "x" | "y" | "z", flipped: boolean, point: Vec3) => {
      const { normal, constant } = sectionPlane({ axis, depth: 0.5, flipped }, bounds);
      return normal[0] * point[0] + normal[1] * point[1] + normal[2] * point[2] + constant >= 0;
    };
    expect(keeps("x", false, [5, 20, 10])).toBe(true);
    expect(keeps("x", false, [55, 20, 10])).toBe(false);
    expect(keeps("y", false, [30, 35, 10])).toBe(true);
    expect(keeps("y", false, [30, 5, 10])).toBe(false);
    expect(keeps("z", false, [30, 20, 2])).toBe(true);
    expect(keeps("z", true, [30, 20, 2])).toBe(false);
  });
});

it("colours stress from blue to red and holds past the peak", () => {
  expect(stressColor(0)).toEqual([44, 84, 156]);
  expect(stressColor(0.5)).toEqual([236, 217, 121]);
  expect(stressColor(3)).toEqual([178, 32, 44]);
});
