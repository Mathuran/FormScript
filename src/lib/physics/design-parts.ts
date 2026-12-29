import { STLLoader } from "three/addons/loaders/STLLoader.js";
import type { Material } from "../design";
import type { ViewerPart } from "../viewer";
import type { PhysicsPart } from "./types";

/** Grams per cubic centimetre, of solid material. */
const DENSITY: Record<Material, number> = {
  pla: 1.24,
  petg: 1.27,
  abs: 1.04,
  "aluminium-6061": 2.7,
};

/** Splits a design's mesh into the parts it was built from, each with its weight. */
export function physicsParts(
  stl: ArrayBuffer,
  parts: ReadonlyArray<ViewerPart>,
): Array<PhysicsPart> {
  const geometry = new STLLoader().parse(stl);
  const positions = Float32Array.from(geometry.getAttribute("position").array);
  geometry.dispose();
  if (parts.length === 0) return [{ name: "part-1", positions }];
  return parts.map(({ name, firstTriangle, triangleCount, material }) => ({
    name,
    positions: positions.slice(firstTriangle * 9, (firstTriangle + triangleCount) * 9),
    density: DENSITY[material ?? "pla"],
  }));
}
