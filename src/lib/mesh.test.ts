import { describe, expect, it } from "vitest";
import { meshFromPositions, readMesh } from "./mesh";
import { box, toStl } from "./test-meshes";

describe("readMesh", () => {
  it("shares vertices and keeps facet order", () => {
    const facets = box(40, 30, 10);
    const mesh = readMesh(toStl(facets));
    expect(mesh?.vertices).toHaveLength(8 * 3);
    expect(mesh?.bounds.size).toEqual({ x: 40, y: 30, z: 10 });
    const back = Array.from(mesh?.triangles ?? [], (id) =>
      Array.from(mesh?.vertices.slice(id * 3, id * 3 + 3) ?? []),
    );
    expect(back).toEqual(facets.flat());
  });

  it("refuses files that are empty, cut short or not numbers", () => {
    const stl = toStl(box(1, 1, 1));
    expect(readMesh(toStl([]))).toBeNull();
    expect(readMesh(stl.slice(0, -1))).toBeNull();
    new DataView(stl).setFloat32(96, NaN, true);
    expect(readMesh(stl)).toBeNull();
  });
});

describe("meshFromPositions", () => {
  it("treats 0 and -0 as the same place", () => {
    const mesh = meshFromPositions([0, 0, 0, 1, 0, 0, 0, 1, 0, -0, -0, -0, 0, 1, 0, 0, 0, 1]);
    expect(mesh.vertices).toHaveLength(4 * 3);
  });
});
