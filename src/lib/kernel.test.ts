import { expect, it } from "vitest";
import { listedParts } from "../server/kernel/openscad-output";
import { joinStls, partNames, partStl } from "./kernel";

it("makes labels into unique part names", () => {
  expect(partNames(["Box Lid", "legLeft", "leg", "leg", "", "é"])).toEqual([
    "box-lid",
    "leg-left",
    "leg",
    "leg-2",
    "part-5",
    "part-6",
  ]);
  expect(partNames(["leg", "leg-2"])).toEqual(["leg", "leg-2"]);
});

it("joins STLs and takes a part back out", () => {
  const stl = (triangles: number, fill: number) => {
    const bytes = new Uint8Array(84 + triangles * 50).fill(fill, 84);
    new DataView(bytes.buffer).setUint32(80, triangles, true);
    return bytes.buffer;
  };
  const joined = joinStls([stl(2, 1), stl(3, 2)]);
  expect(new DataView(joined).getUint32(80, true)).toBe(5);
  const zero = { x: 0, y: 0, z: 0 };
  const boundingBox = { min: zero, max: zero, size: zero };
  const stats = { boundingBox, volume: 0, triangles: 3, manifold: true };
  const lid = partStl(joined, { name: "lid", firstTriangle: 2, triangleCount: 3, stats });
  expect(new Uint8Array(lid)).toEqual(new Uint8Array(stl(3, 2)));
});

it("reads the parts an OpenSCAD model lists", () => {
  expect(listedParts('part = "all"; // [all, base, lid]')).toEqual(["base", "lid"]);
  expect(listedParts('part = "all"; // [all:Everything, lid:The lid]')).toEqual(["lid"]);
  expect(listedParts('part = "lid"; // [all, base, lid]')).toEqual([]);
  expect(listedParts("cube(1);")).toEqual([]);
  expect(listedParts('part = "all"; // [all, a"b]')).toContain("not a usable part name");
});
