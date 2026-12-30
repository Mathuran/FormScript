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

/** Saves a file through a download link. Browser only. */
export function downloadFile({ name, mimeType, bytes }: MeshFile) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Some browsers read the blob after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
