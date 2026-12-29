import { readMesh } from "./mesh";
import type { Mesh } from "./mesh";

/**
 * Writes 3MF, the format slicers such as Bambu Studio, OrcaSlicer, PrusaSlicer and Cura open
 * directly. Unlike STL it states its units and shares vertices, so nothing has to be guessed or
 * re-joined. Follows the 3MF Core Specification: a ZIP holding one XML model part.
 */

const encoder = new TextEncoder();

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`;

const RELATIONSHIPS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

/** Text safe inside XML. Characters XML cannot hold at all, such as control codes, are dropped. */
const escapeXml = (text: string) =>
  text
    .replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/[&<>"]/g, (character) => ENTITIES[character] ?? "");

/** Nine significant digits tell every 32-bit float apart, so distinct vertices stay distinct. */
const decimal = (value: number) => String(Number(value.toPrecision(9)));

const LINES_PER_CHUNK = 4096;

/** The model part, in pieces, so a large mesh is never one huge string. */
function* modelXml({ vertices, triangles, bounds }: Mesh, title: string): Generator<string> {
  const name = escapeXml(title);
  yield `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Title">${name}</metadata><metadata name="Application">FormScript</metadata><resources><object id="1" type="model" name="${name}"><mesh><vertices>`;
  let lines: Array<string> = [];
  for (let at = 0; at < vertices.length; at += 3) {
    const [x = 0, y = 0, z = 0] = vertices.subarray(at, at + 3);
    lines.push(`<vertex x="${decimal(x)}" y="${decimal(y)}" z="${decimal(z)}"/>`);
    if (lines.length === LINES_PER_CHUNK) {
      yield lines.join("");
      lines = [];
    }
  }
  yield `${lines.join("")}</vertices><triangles>`;
  lines = [];
  for (let at = 0; at < triangles.length; at += 3) {
    const [a = 0, b = 0, c = 0] = triangles.subarray(at, at + 3);
    // The format requires three different vertices. These have no area, so nothing is lost.
    if (a === b || b === c || c === a) continue;
    lines.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
    if (lines.length === LINES_PER_CHUNK) {
      yield lines.join("");
      lines = [];
    }
  }
  // The specification wants the placed model to have no negative coordinates.
  const { x, y, z } = bounds.min;
  const offset = [-x, -y, -z].map((value) => decimal(value + 0)).join(" ");
  yield `${lines.join("")}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 ${offset}"/></build></model>`;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});

function crc32(parts: ReadonlyArray<Uint8Array>) {
  let crc = 0xffffffff;
  for (const part of parts) {
    for (const byte of part) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 1 January 1980, the ZIP format's zero, so the same model always gives the same file. */
const DOS_DATE = 0x21;
const DEFLATE = 8;

/** Little-endian fields, each a value and its size in bytes. */
function record(fields: ReadonlyArray<readonly [value: number, bytes: 2 | 4]>) {
  const bytes = new Uint8Array(fields.reduce((total, [, size]) => total + size, 0));
  const view = new DataView(bytes.buffer);
  let at = 0;
  for (const [value, size] of fields) {
    if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += size;
  }
  return bytes;
}

async function zip(files: ReadonlyArray<{ path: string; chunks: Iterable<string> }>) {
  const body: Array<Uint8Array<ArrayBuffer>> = [];
  const directory: Array<Uint8Array<ArrayBuffer>> = [];
  let offset = 0;
  for (const { path, chunks } of files) {
    const name = encoder.encode(path);
    const parts = Array.from(chunks, (chunk) => encoder.encode(chunk));
    const deflated = new Blob(parts).stream().pipeThrough(new CompressionStream("deflate-raw"));
    const data = new Uint8Array(await new Response(deflated).arrayBuffer());
    const size = parts.reduce((total, part) => total + part.length, 0);
    /** The fields that a file's own header and its directory entry have in common. */
    const shared = [
      [20, 2], // ZIP version needed
      [0, 2], // flags
      [DEFLATE, 2],
      [0, 2], // time
      [DOS_DATE, 2],
      [crc32(parts), 4],
      [data.length, 4],
      [size, 4],
      [name.length, 2],
      [0, 2], // extra field length
    ] as const;
    const header = record([[0x04034b50, 4], ...shared]);
    body.push(header, name, data);
    directory.push(
      record([
        [0x02014b50, 4],
        [20, 2], // made by
        ...shared,
        [0, 2], // comment length
        [0, 2], // disk
        [0, 2], // internal attributes
        [0, 4], // external attributes
        [offset, 4],
      ]),
      name,
    );
    offset += header.length + name.length + data.length;
  }
  const directorySize = directory.reduce((total, part) => total + part.length, 0);
  const end = record([
    [0x06054b50, 4],
    [0, 2], // this disk
    [0, 2], // disk with the directory
    [files.length, 2],
    [files.length, 2],
    [directorySize, 4],
    [offset, 4],
    [0, 2], // comment length
  ]);
  return new Blob([...body, ...directory, end]).arrayBuffer();
}

/** Converts a compiled model's binary STL to 3MF. Throws if the STL has no geometry. */
export async function stlToThreeMf(stl: ArrayBuffer, title: string): Promise<ArrayBuffer> {
  const mesh = readMesh(stl);
  if (!mesh) throw new Error("The model has no geometry to export.");
  return zip([
    { path: "[Content_Types].xml", chunks: [CONTENT_TYPES] },
    { path: "_rels/.rels", chunks: [RELATIONSHIPS] },
    { path: "3D/3dmodel.model", chunks: modelXml(mesh, title) },
  ]);
}
