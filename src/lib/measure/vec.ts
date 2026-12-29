import type { Vec3 } from "../selection";

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, by: number): Vec3 => [a[0] * by, a[1] * by, a[2] * by];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const distance = (a: Vec3, b: Vec3) => length(subtract(a, b));
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** Null for a vector too short to have a direction. */
export function unit(a: Vec3): Vec3 | null {
  const size = length(a);
  return size > 1e-12 ? scale(a, 1 / size) : null;
}

/** Two directions that are square to `axis` and to each other. */
export function basis(axis: Vec3): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(axis, helper)) ?? [1, 0, 0];
  return [u, cross(axis, u)];
}

const DEGREES = 180 / Math.PI;

/** The smaller angle between two lines, from 0 to 90 degrees. */
export const angleBetween = (a: Vec3, b: Vec3) =>
  Math.atan2(length(cross(a, b)), Math.abs(dot(a, b))) * DEGREES;
