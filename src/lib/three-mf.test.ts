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

  it("refuses an empty model", async () => {
    await expect(stlToThreeMf(toStl([]), "Nothing")).rejects.toThrow("no geometry");
  });
});
