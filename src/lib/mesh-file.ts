import { stlToThreeMf } from "./three-mf";

/** The formats that can be made from a compiled mesh, without the server. */
export type MeshFormat = "stl" | "3mf";

export interface MeshFile {
  name: string;
  mimeType: string;
  bytes: ArrayBuffer;
}

/** A compiled model as a file to save, named after the model. */
export async function meshFile(
  stl: ArrayBuffer,
  format: MeshFormat,
  title: string,
): Promise<MeshFile> {
  const name = title.replace(/[^\w .-]+/g, "").trim() || "model";
  return {
    name: `${name}.${format}`,
    mimeType: `model/${format}`,
    bytes: format === "3mf" ? await stlToThreeMf(stl, title) : stl,
  };
}
