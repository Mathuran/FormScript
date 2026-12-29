import type { Point3 } from "./kernel";

/** Build volumes in millimetres, for one nozzle, from published comparison charts (December 2026). */
export const PRINTERS = {
  "bambu-256": { name: "Bambu Lab A1, P1, P2 or X1", bed: { x: 256, y: 256, z: 256 } },
  "bambu-a1-mini": { name: "Bambu Lab A1 mini", bed: { x: 180, y: 180, z: 180 } },
  "bambu-h2d": { name: "Bambu Lab H2D", bed: { x: 325, y: 320, z: 325 } },
  "prusa-mk4s": { name: "Prusa MK4S", bed: { x: 250, y: 210, z: 220 } },
  "prusa-core-one": { name: "Prusa CORE One", bed: { x: 250, y: 220, z: 270 } },
  "prusa-mini": { name: "Prusa MINI+", bed: { x: 180, y: 180, z: 180 } },
  "prusa-xl": { name: "Prusa XL", bed: { x: 360, y: 360, z: 360 } },
  "creality-ender-3": { name: "Creality Ender-3 or K1", bed: { x: 220, y: 220, z: 250 } },
  "creality-k2-plus": { name: "Creality K2 Plus", bed: { x: 350, y: 350, z: 350 } },
} as const satisfies Record<string, { name: string; bed: Point3 }>;

export type PrinterId = keyof typeof PRINTERS;

export const isPrinterId = (value: unknown): value is PrinterId =>
  typeof value === "string" && Object.hasOwn(PRINTERS, value);

export const PRINTER_IDS = Object.keys(PRINTERS).filter(isPrinterId);

export const DEFAULT_PRINTER: PrinterId = "bambu-256";
