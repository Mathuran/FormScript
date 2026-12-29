/** Millimetres, Z up, in the pose the parts were modelled in. */
export type Vec3 = readonly [number, number, number];

/** One rigid piece of a design, as the simulation takes it. */
export interface PhysicsPart {
  name: string;
  /** Three vertices per triangle, three coordinates per vertex, in millimetres. */
  positions: Float32Array;
  /** Grams per cubic centimetre.. */
  density?: number;
}
