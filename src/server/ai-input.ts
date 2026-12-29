import { isRecord } from "../lib/guards";
import type { Bounds, Vec3 } from "../lib/selection";

/** Checks for requests to the AI server functions. Each throws a message naming the field. */

/** The browser sends JPEGs of at most 1024 pixels a side, which stay well below this. */
const MAX_IMAGE_LENGTH = 600_000;
const IMAGE_PREFIX = "data:image/jpeg;base64,";

export function readText(input: Record<string, unknown>, field: string, maxLength: number) {
  const value = input[field];
  if (typeof value !== "string") throw new Error(`Expected ${field} to be text.`);
  if (value.length > maxLength) {
    throw new Error(`Expected ${field} to be at most ${maxLength} characters.`);
  }
  return value;
}

export function readNumber(input: Record<string, unknown>, field: string) {
  const value = input[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Expected ${field} to be a number.`);
  }
  return value;
}

export function readVec3(input: Record<string, unknown>, field: string): Vec3 {
  const value = input[field];
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error(`Expected ${field} to be three numbers.`);
  }
  const items: ReadonlyArray<unknown> = value;
  const [x, y, z] = items;
  const parts = { x, y, z };
  return [readNumber(parts, "x"), readNumber(parts, "y"), readNumber(parts, "z")];
}

export function readBounds(input: unknown): Bounds {
  if (!isRecord(input)) throw new Error("Expected the bounds of a selection.");
  return {
    min: readVec3(input, "min"),
    max: readVec3(input, "max"),
    centre: readVec3(input, "centre"),
  };
}

export function readImage(input: Record<string, unknown>, field: string) {
  const image = readText(input, field, MAX_IMAGE_LENGTH);
  if (!image.startsWith(IMAGE_PREFIX)) throw new Error(`Expected ${field} to be a JPEG.`);
  return image;
}
