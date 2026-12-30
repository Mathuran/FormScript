import { Buffer } from "node:buffer";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { box, toStl } from "./test-meshes";
import { stlToThreeMf } from "./three-mf";
import type { Facet } from "./test-meshes";

/** Reads a ZIP through its central directory, as slicers do. */
function unzip(archive: ArrayBuffer) {
  const bytes = Buffer.from(archive);
  const end = bytes.length - 22;
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50);
  const files: Record<string, string> = {};
  let at = bytes.readUInt32LE(end + 16);
  for (let left = bytes.readUInt16LE(end + 10); left > 0; left--) {
    const size = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLength);
    const data = bytes.readUInt32LE(at + 42) + 30 + nameLength;
    const content = inflateRawSync(bytes.subarray(data, data + size));
    expect(content).toHaveLength(bytes.readUInt32LE(at + 24));
    files[name] = content.toString("utf8");
    at += 46 + nameLength;
  }
  return files;
}

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

describe("stlToThreeMf", () => {
  it("writes the parts the format requires, in millimetres with shared vertices", async () => {
    const files = unzip(await stlToThreeMf(toStl(box(40, 30, 10)), "Box"));
    expect(Object.keys(files)).toEqual(["[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"]);
    const model = files["3D/3dmodel.model"] ?? "";
    expect(model).toContain('unit="millimeter"');
    expect(count(model, /<vertex /g)).toBe(8);
    expect(count(model, /<triangle /g)).toBe(12);
  });

  it("escapes titles and drops characters XML cannot hold", async () => {
    const files = unzip(await stlToThreeMf(toStl(box(1, 1, 1)), 'A <b> & "c"\u0001 ü'));
    expect(files["3D/3dmodel.model"]).toContain("A &lt;b&gt; &amp; &quot;c&quot; ü");
  });

  it("moves the model out of negative coordinates and leaves out facets with no area", async () => {
    const move = ([x, y, z]: Facet[0]): Facet[0] => [x - 5, y, z - 2];
    const shifted = box(10, 10, 10).map(([a, b, c]): Facet => [move(a), move(b), move(c)]);
    const flat: Facet = [
      [0, 0, 0],
      [0, 0, 0],
      [1, 0, 0],
    ];
    const files = unzip(await stlToThreeMf(toStl([...shifted, flat]), ""));
    const model = files["3D/3dmodel.model"] ?? "";
    expect(model).toContain('transform="1 0 0 0 1 0 0 0 1 5 0 2"');
    expect(count(model, /<triangle /g)).toBe(12);
  });

  it("lays named parts out side by side, each as its own object on the bed", async () => {
    // A lid on a box, as modelled: they share the plane z = 20.
    const lid = box(40, 30, 3).map(([a, b, c]): Facet => [
      [a[0], a[1], a[2] + 20],
      [b[0], b[1], b[2] + 20],
      [c[0], c[1], c[2] + 20],
    ]);
    const size = { x: 0, y: 0, z: 0 };
    const stats = {
      boundingBox: { min: size, max: size, size },
      volume: 0,
      triangles: 12,
      manifold: true,
    };
    const files = unzip(
      await stlToThreeMf(toStl([...box(40, 30, 20), ...lid]), "Box", [
        { name: "base", firstTriangle: 0, triangleCount: 12, stats },
        { name: "lid", firstTriangle: 12, triangleCount: 12, stats },
      ]),
    );
    const model = files["3D/3dmodel.model"] ?? "";
    expect(
      [...model.matchAll(/<object id="(\d)" type="model" name="(\w+)"/g)].map((m) => m[2]),
    ).toEqual(["base", "lid"]);
    const offsets = [...model.matchAll(/transform="1 0 0 0 1 0 0 0 1 ([^"]+)"/g)].map((m) => m[1]);
    expect(offsets).toEqual(["0 0 0", "0 40 -20"]);
  });

  it("refuses an empty model", async () => {
    await expect(stlToThreeMf(toStl([]), "Nothing")).rejects.toThrow("no geometry");
  });
});
