import { booleans, primitives, transforms } from "@jscad/modeling";
import startJolt from "jolt-physics/asm";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { beforeAll, describe, expect, it } from "vitest";
import { solidsToStl } from "../jscad";
import { solidProperties } from "./mass";
import { MAX_BLOCKS, blocksFor } from "./voxels";
import { createPhysicsWorld } from "./world";
import type { Joint } from "../design";
import type { Jolt } from "./jolt";
import type { Vec3 } from "./types";
import type { PhysicsWorld } from "./world";

type Solid = ReturnType<typeof primitives.cuboid>;

const mesh = (solid: Solid) =>
  Float32Array.from(new STLLoader().parse(solidsToStl([solid])).getAttribute("position").array);
const part = (name: string, solid: Solid) => ({ name, positions: mesh(solid) });
const cube = (size: [number, number, number], center: [number, number, number]) =>
  primitives.cuboid({ size, center });
const disc = (radius: number, height: number, z: number) =>
  transforms.translate([0, 0, z], primitives.cylinder({ radius, height, segments: 48 }));

/** Until everything rests, or for `seconds` of simulated time. */
function run(world: PhysicsWorld, seconds: number) {
  for (let step = 0; step < seconds * 60; step++) {
    if (!world.advance(1 / 60)) return;
  }
}

/** A point of the design, in the simulation's units. */
const inWorld = ({ origin, unit }: PhysicsWorld, [x, y, z]: Vec3): Vec3 => [
  (x - origin[0]) / unit,
  (y - origin[1]) / unit,
  (z - origin[2]) / unit,
];

let jolt: Jolt;
beforeAll(async () => {
  jolt = await startJolt();
});

const box = [
  part("base", booleans.subtract(cube([60, 40, 30], [0, 0, 15]), cube([54, 34, 30], [0, 0, 18]))),
  part("lid", cube([60, 40, 3], [0, 0, 31.6])),
];
const lidHinge: Joint = {
  name: "hinge",
  type: "hinge",
  a: "base",
  b: "lid",
  anchor: [0, 20, 30],
  axis: [-1, 0, 0],
  limits: [0, 110],
};

describe("simulated physics", () => {
  it("opens a hinged lid to its limit, and resets it", () => {
    const world = createPhysicsWorld(jolt, box, [lidHinge]);
    run(world, 2);
    expect(world.jointValue("hinge")).toBeCloseTo(0, 1);
    world.grab(1, inWorld(world, [0, -20, 32]));
    let widest = 0;
    for (let step = 0; step < 120; step++) {
      const turn = Math.PI * Math.min(1, step / 80) * 0.95;
      world.moveGrab(inWorld(world, [0, 20 - 40 * Math.cos(turn), 32 + 40 * Math.sin(turn)]));
      world.advance(1 / 60);
      widest = Math.max(widest, world.jointValue("hinge") ?? 0);
    }
    expect(widest).toBeGreaterThan(105);
    expect(widest).toBeLessThan(113);
    world.addBall();
    world.reset();
    expect(world.jointValue("hinge")).toBeCloseTo(0, 5);
    expect(world.ballPoses()).toEqual([]);
    for (const { position, rotation } of world.partPoses()) {
      expect(Math.hypot(...position)).toBe(0);
      expect(rotation[3]).toBe(1);
    }
    world.dispose();
  });

  it("rolls a wheeled toy much further than it slides without wheels", () => {
    const body = part("body", cube([80, 30, 14], [0, 0, 17]));
    const corners = [
      [-28, -19],
      [28, -19],
      [-28, 19],
      [28, 19],
    ] as const;
    const wheels = corners.map(([x, y], index) =>
      part(
        `wheel-${index}`,
        transforms.translate([x, y, 10], transforms.rotateX(Math.PI / 2, disc(10, 6, 0))),
      ),
    );
    const axles = corners.map(([x, y], index): Joint => ({
      name: `axle-${index}`,
      type: "hinge",
      a: "body",
      b: `wheel-${index}`,
      anchor: [x, y, 10],
      axis: [0, 1, 0],
    }));
    const travel = (world: PhysicsWorld) => {
      run(world, 2);
      world.push([1, 0, 0]);
      run(world, 8);
      const distance = world.partPoses()[0]?.position[0] ?? 0;
      world.dispose();
      return distance;
    };
    const rolled = travel(createPhysicsWorld(jolt, [body, ...wheels], axles));
    const slid = travel(createPhysicsWorld(jolt, [body]));
    expect(rolled).toBeGreaterThan(3 * slid);
  });

  it.each([1.2, 3, 6])("keeps balls in a cup with %s mm walls", (wall) => {
    const cup = part("cup", booleans.subtract(disc(40, 100, 50), disc(40 - wall, 100, 50 + wall)));
    expect(blocksFor(cup.positions).length).toBeLessThanOrEqual(MAX_BLOCKS);
    const world = createPhysicsWorld(jolt, [cup]);
    for (let ball = 0; ball < 3; ball++) {
      world.addBall();
      run(world, 0.7);
    }
    run(world, 4);
    for (const { position } of world.ballPoses()) {
      expect(Math.hypot(position[0], position[1]) * world.unit).toBeLessThan(40);
      expect(position[2] * world.unit).toBeGreaterThan(wall);
      expect(position[2] * world.unit).toBeLessThan(100);
    }
    world.dispose();
  });

  it("turns geared hinges by their ratio, and slides to a limit", () => {
    const at = (x: number, solid: Solid) => transforms.translate([x, 0, 0], solid);
    const world = createPhysicsWorld(
      jolt,
      [
        part("plate", cube([120, 60, 8], [0, 0, 4])),
        part("big", at(-20, disc(20, 6, 12))),
        part("small", at(10, disc(10, 6, 12))),
        part("rod", cube([4, 4, 40], [50, 0, 60])),
      ],
      [
        { name: "one", type: "hinge", a: "plate", b: "big", anchor: [-20, 0, 12], axis: [0, 0, 1] },
        {
          name: "two",
          type: "hinge",
          a: "plate",
          b: "small",
          anchor: [10, 0, 12],
          axis: [0, 0, 1],
        },
        { name: "mesh", type: "gear", a: "one", b: "two", ratio: -2 },
        { name: "slide", type: "slider", a: "plate", b: "rod", axis: [0, 0, 1], limits: [-25, 0] },
        { name: "gone", type: "ball", a: "plate", b: "renamed", anchor: [0, 0, 0] },
      ],
    );
    world.grab(1, inWorld(world, [-20, -18, 15]));
    for (let step = 0; step < 60; step++) {
      const turn = step / 60;
      world.moveGrab(inWorld(world, [-20 + 18 * Math.sin(turn), -18 * Math.cos(turn), 15]));
      world.advance(1 / 60);
    }
    const first = world.jointValue("one") ?? 0;
    expect(first).toBeGreaterThan(20);
    expect((world.jointValue("two") ?? 0) / first).toBeCloseTo(-2, 1);
    expect(world.jointValue("slide")).toBeCloseTo(-25, 0);
    expect(world.jointValue("gone")).toBeNull();
    world.dispose();
  });

  it("weighs a solid from its mesh", () => {
    const solid = solidProperties(mesh(cube([10, 20, 30], [100, 5, 7])));
    expect(solid?.volume).toBeCloseTo(6000, 1);
    expect(solid?.centroid[0]).toBeCloseTo(100, 3);
    expect(solid?.inertia[0][0]).toBeCloseTo((6000 / 12) * (20 ** 2 + 30 ** 2), -1);
  });
});
