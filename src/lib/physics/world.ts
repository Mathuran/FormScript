import { combineSolids, solidProperties } from "./mass";
import { blocksFor, boundsOf } from "./voxels";
import type JoltTypes from "jolt-physics/asm";
import type { Joint } from "../design";
import type { Jolt } from "./jolt";
import type { SolidProperties } from "./mass";
import type { PhysicsPart, Vec3 } from "./types";

/** PLA, in grams per cubic centimetre. */
const DEFAULT_DENSITY = 1.24;
const BALL_DENSITY = 1.1;
/** Millimetres per second squared. */
const GRAVITY = 9810;

const STEP = 1 / 60;
const SUBSTEPS = 4;
/** After a pause, such as a hidden tab, carry on instead of catching up. */
const MAX_STEPS_PER_FRAME = 3;

/** Parts fuller than this share of their convex hull are simulated as the hull. */
const CONVEX_ENOUGH = 0.9;
const MAX_HULL_POINTS = 600;
export const MAX_BALLS = 20;

const LAYER_TABLE = 0;
const LAYER_MOVING = 1;
const LAYER_HAND = 2;
const LAYERS = 3;

/** Where something is: `position` in simulation units and `rotation` as a quaternion. */
export interface Pose {
  position: [number, number, number];
  rotation: [number, number, number, number];
}

/** Lengths going in and out are in simulation units: `(millimetres - origin) / unit`. */
export interface PhysicsWorld {
  /** Millimetres in one simulation unit. */
  unit: number;
  /** The point on the table that is zero in the simulation, in millimetres. */
  origin: Vec3;
  ballRadius: number;
  /** Moves time on by up to `seconds`. False once everything has come to rest. */
  advance: (seconds: number) => boolean;
  /** One pose per part, in order. Identity is where the part was modelled. */
  partPoses: () => Array<Pose>;
  ballPoses: () => Array<Pose>;
  /** How far a hinge has turned, in degrees, or a slider has moved, in millimetres. */
  jointValue: (name: string) => number | null;
  /** Holds a part at a point, to pull it with moveGrab. */
  grab: (part: number, point: Vec3) => void;
  moveGrab: (point: Vec3) => void;
  release: () => void;
  /** Shoves the whole design along the table. */
  push: (direction: Vec3) => void;
  /** Puts the design back together and lets it fall on the table. */
  drop: () => void;
  /** Drops a ball in from above the middle of the design. False when there are enough. */
  addBall: () => boolean;
  /** Every part back where it started, and no balls. */
  reset: () => void;
  dispose: () => void;
}

interface Group {
  parts: Array<number>;
  body: JoltTypes.Body;
  id: JoltTypes.BodyID;
}

/** Follows `fixed` joints, so parts fixed to each other move as one body. */
function rigidGroups(parts: ReadonlyArray<PhysicsPart>, joints: ReadonlyArray<Joint>) {
  const indexOf = new Map(parts.map((part, index) => [part.name, index]));
  const leader = parts.map((_, index) => index);
  const find = (index: number): number => {
    const next = leader[index] ?? index;
    return next === index ? index : find(next);
  };
  for (const joint of joints) {
    if (joint.type !== "fixed") continue;
    const a = indexOf.get(joint.a);
    const b = indexOf.get(joint.b);
    if (a !== undefined && b !== undefined) leader[find(b)] = find(a);
  }
  const members = new Map<number, Array<number>>();
  parts.forEach((_, index) => {
    const group = find(index);
    members.set(group, [...(members.get(group) ?? []), index]);
  });
  const groups = [...members.values()];
  const groupOf = new Map<string, number>();
  groups.forEach((group, index) => {
    for (const member of group) groupOf.set(parts[member]?.name ?? "", index);
  });
  return { groups, groupOf };
}

const scaled = (vector: Vec3, by: number): Vec3 => [vector[0] * by, vector[1] * by, vector[2] * by];

function normalized(vector: Vec3): Vec3 {
  const length = Math.hypot(...vector);
  return length > 0 ? scaled(vector, 1 / length) : [0, 0, 1];
}

function perpendicular([x, y, z]: Vec3): Vec3 {
  return Math.abs(x) < 0.7 ? normalized([0, z, -y]) : normalized([-z, 0, x]);
}

/** Distinct points of a mesh, thinned to the outermost in many directions when there are a lot. */
function hullPoints(positions: Float32Array): Array<Vec3> {
  const seen = new Map<string, Vec3>();
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const point: Vec3 = [positions[i] ?? 0, positions[i + 1] ?? 0, positions[i + 2] ?? 0];
    seen.set(point.map((value) => Math.round(value * 5000)).join(), point);
  }
  const points = [...seen.values()];
  if (points.length <= MAX_HULL_POINTS) return points;
  const outermost = new Set<Vec3>();
  for (let index = 0; index < MAX_HULL_POINTS; index++) {
    // Evenly spread directions, along a spiral.
    const z = 1 - (2 * index + 1) / MAX_HULL_POINTS;
    const ring = Math.sqrt(1 - z * z);
    const turn = index * Math.PI * (3 - Math.sqrt(5));
    const [dx, dy] = [Math.cos(turn) * ring, Math.sin(turn) * ring];
    let best: Vec3 | undefined;
    let reach = -Infinity;
    for (const point of points) {
      const distance = point[0] * dx + point[1] * dy + point[2] * z;
      if (distance > reach) {
        reach = distance;
        best = point;
      }
    }
    if (best) outermost.add(best);
  }
  return [...outermost];
}

/**
 * True for a wheel: round about a level axle. Blocks would give it corners, so it rolls on its
 * convex hull even when it has spokes or a hollow rim.
 */
function isWheel(positions: Float32Array, anchor: Vec3, axis: Vec3) {
  if (Math.abs(axis[2]) > 0.5) return false;
  const across = perpendicular(axis);
  const up: Vec3 = [
    axis[1] * across[2] - axis[2] * across[1],
    axis[2] * across[0] - axis[0] * across[2],
    axis[0] * across[1] - axis[1] * across[0],
  ];
  const reach = new Array<number>(16).fill(0);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const [x, y, z] = [
      (positions[i] ?? 0) - anchor[0],
      (positions[i + 1] ?? 0) - anchor[1],
      (positions[i + 2] ?? 0) - anchor[2],
    ];
    const u = x * across[0] + y * across[1] + z * across[2];
    const v = x * up[0] + y * up[1] + z * up[2];
    const sector = Math.floor(((Math.atan2(v, u) / Math.PI + 1) / 2) * 16) % 16;
    reach[sector] = Math.max(reach[sector] ?? 0, Math.hypot(u, v));
  }
  return Math.min(...reach) > 0.95 * Math.max(...reach);
}

/**
 * Simulates a design standing on a table. Real gravity and densities, but lengths are scaled so
 * the design is about one unit in radius: the engine's tolerances suit things of that size, and
 * a 30 mm part would otherwise sink into them.
 */
export function createPhysicsWorld(
  jolt: Jolt,
  parts: ReadonlyArray<PhysicsPart>,
  joints: ReadonlyArray<Joint> = [],
): PhysicsWorld {
  const bounds = parts.map((part) => boundsOf(part.positions));
  const low = (axis: 0 | 1 | 2) => Math.min(...bounds.map(({ min }) => min[axis]));
  const high = (axis: 0 | 1 | 2) => Math.max(...bounds.map(({ max }) => max[axis]));
  const size: Vec3 = [high(0) - low(0), high(1) - low(1), high(2) - low(2)];
  const unit = Math.hypot(...size) / 2;
  if (!(unit > 0) || !Number.isFinite(unit)) throw new Error("There is nothing to simulate.");
  const origin: Vec3 = [(low(0) + high(0)) / 2, (low(1) + high(1)) / 2, low(2)];
  const height = size[2] / unit;
  const gravity = GRAVITY / unit;
  const ballRadius = 0.15;
  /** Grams per cubic centimetre to kilograms per cubic unit. */
  const massScale = (unit / 10) ** 3 / 1000;
  const inUnits = (point: Vec3): Vec3 => [
    (point[0] - origin[0]) / unit,
    (point[1] - origin[1]) / unit,
    (point[2] - origin[2]) / unit,
  ];

  /** The engine copies what it is given, so vectors handed to it can be freed straight after. */
  function withVec3<T>([x, y, z]: Vec3, use: (vector: JoltTypes.Vec3) => T): T {
    const vector = new jolt.Vec3(x, y, z);
    try {
      return use(vector);
    } finally {
      jolt.destroy(vector);
    }
  }
  function withPoint<T>([x, y, z]: Vec3, use: (point: JoltTypes.RVec3) => T): T {
    const point = new jolt.RVec3(x, y, z);
    try {
      return use(point);
    } finally {
      jolt.destroy(point);
    }
  }
  const noTurn = new jolt.Quat(0, 0, 0, 1);
  const still = new jolt.Vec3(0, 0, 0);

  const settings = new jolt.JoltSettings();
  settings.mMaxBodies = 64;
  settings.mMaxBodyPairs = 4096;
  settings.mMaxContactConstraints = 4096;
  settings.mMaxWorkerThreads = 0;
  const pairFilter = new jolt.ObjectLayerPairFilterTable(LAYERS);
  pairFilter.EnableCollision(LAYER_TABLE, LAYER_MOVING);
  pairFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);
  const broadPhase = new jolt.BroadPhaseLayerInterfaceTable(LAYERS, 2);
  const broadStill = new jolt.BroadPhaseLayer(0);
  const broadMoving = new jolt.BroadPhaseLayer(1);
  broadPhase.MapObjectToBroadPhaseLayer(LAYER_TABLE, broadStill);
  broadPhase.MapObjectToBroadPhaseLayer(LAYER_MOVING, broadMoving);
  broadPhase.MapObjectToBroadPhaseLayer(LAYER_HAND, broadMoving);
  jolt.destroy(broadStill);
  jolt.destroy(broadMoving);
  settings.mObjectLayerPairFilter = pairFilter;
  settings.mBroadPhaseLayerInterface = broadPhase;
  settings.mObjectVsBroadPhaseLayerFilter = new jolt.ObjectVsBroadPhaseLayerFilterTable(
    broadPhase,
    2,
    pairFilter,
    LAYERS,
  );
  // Owns the filters above, and frees them with itself.
  const engine = new jolt.JoltInterface(settings);
  jolt.destroy(settings);
  const system = engine.GetPhysicsSystem();
  const bodies = system.GetBodyInterface();
  withVec3([0, 0, -gravity], (down) => system.SetGravity(down));
  const tuning = system.GetPhysicsSettings();
  tuning.mPenetrationSlop = 0.004;
  system.SetPhysicsSettings(tuning);

  function shapeOf(settingsOfShape: JoltTypes.ShapeSettings): JoltTypes.Shape {
    const result = settingsOfShape.Create();
    if (result.HasError()) throw new Error("A part has a shape that cannot be simulated.");
    const shape = result.Get();
    shape.AddRef();
    jolt.destroy(settingsOfShape);
    return shape;
  }

  function hullOf(positions: Float32Array) {
    const hull = new jolt.ConvexHullShapeSettings();
    for (const point of hullPoints(positions)) {
      withVec3(point, (vector) => hull.mPoints.push_back(vector));
    }
    hull.mMaxConvexRadius = 0.005;
    return shapeOf(hull);
  }

  const wheels = new Set(
    joints.flatMap((joint) => {
      if (joint.type !== "hinge") return [];
      const part = parts.find(({ name }) => name === joint.b);
      return part && isWheel(part.positions, joint.anchor, normalized(joint.axis))
        ? [part.name]
        : [];
    }),
  );

  /** Adds one part to its body's shape, and returns its weight if its mesh encloses a volume. */
  function addPart(part: PhysicsPart, into: JoltTypes.StaticCompoundShapeSettings) {
    const positions = Float32Array.from(part.positions, (value, index) => {
      const axis = index % 3;
      return (value - (origin[axis] ?? 0)) / unit;
    });
    const solid = solidProperties(positions);
    let hull: JoltTypes.Shape | null = null;
    try {
      hull = hullOf(positions);
    } catch {
      // Too flat for a hull. The blocks below give it some thickness.
    }
    const convex =
      hull !== null &&
      (wheels.has(part.name) || (solid?.volume ?? 0) >= CONVEX_ENOUGH * hull.GetVolume());
    const blocks = convex ? [] : blocksFor(positions);
    if (hull && blocks.length === 0) {
      into.AddShapeShape(still, noTurn, hull, 0);
    }
    for (const { centre, half } of blocks) {
      const thinnest = Math.min(...half);
      const box = withVec3(
        half,
        (extent) => new jolt.BoxShapeSettings(extent, Math.min(0.01, thinnest * 0.2)),
      );
      withVec3(centre, (at) => into.AddShapeShapeSettings(at, noTurn, box, 0));
    }
    hull?.Release();
    return { solid, blocks: blocks.length };
  }

  const { groups: members, groupOf } = rigidGroups(parts, joints);
  const pairs = new jolt.GroupFilterTable(members.length);
  pairs.AddRef();

  function addGroup(group: Array<number>, index: number): Group {
    const compound = new jolt.StaticCompoundShapeSettings();
    const solids: Array<{ solid: SolidProperties; density: number }> = [];
    for (const member of group) {
      const part = parts[member];
      if (!part) continue;
      const { solid } = addPart(part, compound);
      if (solid) solids.push({ solid, density: part.density ?? DEFAULT_DENSITY });
    }
    let shape = shapeOf(compound);
    const weight = solids.length > 0 ? combineSolids(solids) : null;
    if (weight) {
      // Balance on the real centre of mass, not that of the stand-in shape.
      const middle = shape.GetCenterOfMass();
      const offset: Vec3 = [
        weight.centroid[0] - middle.GetX(),
        weight.centroid[1] - middle.GetY(),
        weight.centroid[2] - middle.GetZ(),
      ];
      const plain = shape;
      shape = withVec3(offset, (by) => new jolt.OffsetCenterOfMassShape(plain, by));
      shape.AddRef();
      plain.Release();
    }
    const start = new jolt.RVec3(0, 0, 0);
    const creation = new jolt.BodyCreationSettings(
      shape,
      start,
      noTurn,
      jolt.EMotionType_Dynamic,
      LAYER_MOVING,
    );
    jolt.destroy(start);
    if (weight) {
      const properties = creation.mMassPropertiesOverride;
      properties.mMass = weight.mass * massScale;
      const tensor = properties.mInertia;
      const [x, y, z] = weight.inertia.map((row) => scaled(row, massScale));
      if (x) withVec3(x, (axis) => tensor.SetAxisX(axis));
      if (y) withVec3(y, (axis) => tensor.SetAxisY(axis));
      if (z) withVec3(z, (axis) => tensor.SetAxisZ(axis));
      creation.mOverrideMassProperties = jolt.EOverrideMassProperties_MassAndInertiaProvided;
    }
    creation.mFriction = 0.5;
    creation.mRestitution = 0.15;
    creation.mMotionQuality = jolt.EMotionQuality_LinearCast;
    creation.mMaxLinearVelocity = 1000;
    const collisions = new jolt.CollisionGroup(pairs, 0, index);
    creation.mCollisionGroup = collisions;
    jolt.destroy(collisions);
    const body = bodies.CreateBody(creation);
    jolt.destroy(creation);
    shape.Release();
    bodies.AddBody(body.GetID(), jolt.EActivation_Activate);
    return { parts: group, body, id: body.GetID() };
  }

  const table = withVec3([60, 60, 1], (half) => new jolt.BoxShape(half, 0.01));
  const tableSettings = withPoint(
    [0, 0, -1],
    (at) => new jolt.BodyCreationSettings(table, at, noTurn, jolt.EMotionType_Static, LAYER_TABLE),
  );
  tableSettings.mFriction = 0.6;
  bodies.CreateAndAddBody(tableSettings, jolt.EActivation_DontActivate);
  jolt.destroy(tableSettings);

  const groups = members.map(addGroup);
  const bodyOf = (name: string) => groups[groupOf.get(name) ?? -1];
  const totalMass = (group: Group) =>
    1 / Math.max(1e-12, group.body.GetMotionProperties().GetInverseMass());

  const designMass = groups.reduce((sum, group) => sum + totalMass(group), 0);

  const hinges = new Map<
    string,
    { constraint: JoltTypes.HingeConstraint; axis: Vec3; moving: Group; index: number }
  >();
  const sliders = new Map<string, JoltTypes.SliderConstraint>();

  /** Follows joints of any kind, to tell one mechanism from two loose things. */
  const mechanism = groups.map((_, index) => index);
  function link(a: Group, b: Group) {
    const [from, to] = [mechanism[groups.indexOf(b)], mechanism[groups.indexOf(a)]];
    if (to === undefined) return;
    mechanism.forEach((value, index) => {
      if (value === from) mechanism[index] = to;
    });
  }

  function join(joint: Exclude<Joint, { type: "fixed" } | { type: "gear" }>) {
    const [a, b] = [bodyOf(joint.a), bodyOf(joint.b)];
    if (!a || !b || a === b) return;
    pairs.DisableCollision(groups.indexOf(a), groups.indexOf(b));
    link(a, b);
    if (joint.type === "ball") {
      const ball = new jolt.PointConstraintSettings();
      withPoint(inUnits(joint.anchor), (point) => {
        ball.mPoint1 = point;
        ball.mPoint2 = point;
      });
      system.AddConstraint(ball.Create(a.body, b.body));
      jolt.destroy(ball);
      return;
    }
    const axis = normalized(joint.axis);
    // A little drag, so a loose hinge or slide settles instead of swinging for minutes. It grows
    // with the whole design, since that is what presses on a wheel's axle.
    const drag = 0.002 * designMass * gravity;
    if (joint.type === "hinge") {
      const hinge = new jolt.HingeConstraintSettings();
      withPoint(inUnits(joint.anchor), (point) => {
        hinge.mPoint1 = point;
        hinge.mPoint2 = point;
      });
      withVec3(axis, (vector) => {
        hinge.mHingeAxis1 = vector;
        hinge.mHingeAxis2 = vector;
      });
      withVec3(perpendicular(axis), (vector) => {
        hinge.mNormalAxis1 = vector;
        hinge.mNormalAxis2 = vector;
      });
      if (joint.limits && joint.limits[1] - joint.limits[0] < 360) {
        hinge.mLimitsMin = Math.max(-Math.PI, Math.min(0, (joint.limits[0] * Math.PI) / 180));
        hinge.mLimitsMax = Math.min(Math.PI, Math.max(0, (joint.limits[1] * Math.PI) / 180));
      }
      hinge.mMaxFrictionTorque = drag;
      const constraint = jolt.castObject(hinge.Create(a.body, b.body), jolt.HingeConstraint);
      jolt.destroy(hinge);
      system.AddConstraint(constraint);
      hinges.set(joint.name, { constraint, axis, moving: b, index: groups.indexOf(b) });
      return;
    }
    const slider = new jolt.SliderConstraintSettings();
    slider.mAutoDetectPoint = true;
    withVec3(axis, (vector) => {
      slider.mSliderAxis1 = vector;
      slider.mSliderAxis2 = vector;
    });
    withVec3(perpendicular(axis), (vector) => {
      slider.mNormalAxis1 = vector;
      slider.mNormalAxis2 = vector;
    });
    if (joint.limits) {
      slider.mLimitsMin = Math.min(0, joint.limits[0] / unit);
      slider.mLimitsMax = Math.max(0, joint.limits[1] / unit);
    }
    slider.mMaxFrictionForce = drag;
    const constraint = jolt.castObject(slider.Create(a.body, b.body), jolt.SliderConstraint);
    jolt.destroy(slider);
    system.AddConstraint(constraint);
    sliders.set(joint.name, constraint);
  }

  for (const joint of joints) {
    if (joint.type !== "fixed" && joint.type !== "gear") join(joint);
  }
  for (const joint of joints) {
    if (joint.type !== "gear" || joint.ratio === 0) continue;
    const [first, second] = [hinges.get(joint.a), hinges.get(joint.b)];
    if (!first || !second || first.moving === second.moving) continue;
    // The teeth mesh through the ratio, not through contact.
    pairs.DisableCollision(first.index, second.index);
    const gear = new jolt.GearConstraintSettings();
    withVec3(first.axis, (axis) => {
      gear.mHingeAxis1 = axis;
    });
    withVec3(second.axis, (axis) => {
      gear.mHingeAxis2 = axis;
    });
    // Jolt's ratio is minus the first gear's turn over the second's.
    gear.mRatio = -1 / joint.ratio;
    const constraint = jolt.castObject(
      gear.Create(first.moving.body, second.moving.body),
      jolt.GearConstraint,
    );
    constraint.SetConstraints(first.constraint, second.constraint);
    jolt.destroy(gear);
    system.AddConstraint(constraint);
  }

  /**
   * Parts of one mechanism can overlap where they are not joined, such as two arms on one pin,
   * and the engine would throw them apart. A trial step finds those pairs, and they then pass
   * through each other.
   */
  function allowOverlaps() {
    const bodyAt = (pointer: number) =>
      jolt.wrapPointer(pointer, jolt.Body).GetCollisionGroup().GetSubGroupID();
    const overlaps: Array<[number, number]> = [];
    const listener = new jolt.ContactListenerJS();
    listener.OnContactValidate = () => jolt.ValidateResult_AcceptAllContactsForThisBodyPair;
    listener.OnContactAdded = (one, other, manifold) => {
      const depth = jolt.wrapPointer(manifold, jolt.ContactManifold).mPenetrationDepth;
      const [a, b] = [bodyAt(one), bodyAt(other)];
      if (depth > 0.01 && a !== b && a < groups.length && b < groups.length) overlaps.push([a, b]);
    };
    listener.OnContactPersisted = () => undefined;
    listener.OnContactRemoved = () => undefined;
    system.SetContactListener(listener);
    engine.Step(1e-4, 1);
    system.SetContactListener(jolt.wrapPointer(0, jolt.ContactListener));
    jolt.destroy(listener);
    for (const [a, b] of overlaps) {
      if (mechanism[a] === mechanism[b]) pairs.DisableCollision(a, b);
    }
  }

  const handShape = new jolt.SphereShape(0.01);
  const handSettings = withPoint(
    [0, 0, 0],
    (at) =>
      new jolt.BodyCreationSettings(handShape, at, noTurn, jolt.EMotionType_Kinematic, LAYER_HAND),
  );
  const hand = bodies.CreateBody(handSettings);
  jolt.destroy(handSettings);
  bodies.AddBody(hand.GetID(), jolt.EActivation_DontActivate);
  let grabbed: { group: Group; constraint: JoltTypes.Constraint } | null = null;

  const ballShape = new jolt.SphereShape(ballRadius);
  ballShape.AddRef();
  const balls: Array<JoltTypes.Body> = [];
  let behind = 0;

  function poseOf(body: JoltTypes.Body): Pose {
    // Jolt returns the same scratch object from each call, so read it before the next one.
    const position = body.GetPosition();
    const [x, y, z] = [position.GetX(), position.GetY(), position.GetZ()];
    const rotation = body.GetRotation();
    return {
      position: [x, y, z],
      rotation: [rotation.GetX(), rotation.GetY(), rotation.GetZ(), rotation.GetW()],
    };
  }

  function release() {
    if (!grabbed) return;
    system.RemoveConstraint(grabbed.constraint);
    bodies.ActivateBody(grabbed.group.id);
    grabbed = null;
  }

  function standAt(z: number) {
    release();
    for (const { id } of groups) {
      withPoint([0, 0, z], (at) =>
        bodies.SetPositionRotationAndVelocity(id, at, noTurn, still, still),
      );
      bodies.InvalidateContactCache(id);
      bodies.ActivateBody(id);
    }
    behind = 0;
  }

  function moveGrab(point: Vec3) {
    if (!grabbed) return;
    withPoint(point, (at) => bodies.SetPosition(hand.GetID(), at, jolt.EActivation_DontActivate));
    bodies.ActivateBody(grabbed.group.id);
  }

  if (joints.length > 1) {
    allowOverlaps();
    standAt(0);
  }

  return {
    unit,
    origin,
    ballRadius,
    advance(seconds) {
      behind = Math.min(behind + seconds, STEP * MAX_STEPS_PER_FRAME);
      while (behind >= STEP) {
        engine.Step(STEP, SUBSTEPS);
        behind -= STEP;
      }
      return grabbed !== null || system.GetNumActiveBodies(jolt.EBodyType_RigidBody) > 0;
    },
    partPoses() {
      const poses: Array<Pose> = [];
      for (const group of groups) {
        const pose = poseOf(group.body);
        for (const part of group.parts) poses[part] = pose;
      }
      return poses;
    },
    ballPoses: () => balls.map(poseOf),
    jointValue(name) {
      const hinge = hinges.get(name);
      if (hinge) return (hinge.constraint.GetCurrentAngle() * 180) / Math.PI;
      const slider = sliders.get(name);
      return slider ? slider.GetCurrentPosition() * unit : null;
    },
    grab(part, point) {
      release();
      const group = groups.find(({ parts: held }) => held.includes(part));
      if (!group) return;
      withPoint(point, (at) => bodies.SetPosition(hand.GetID(), at, jolt.EActivation_DontActivate));
      const spring = new jolt.DistanceConstraintSettings();
      withPoint(point, (at) => {
        spring.mPoint1 = at;
        spring.mPoint2 = at;
      });
      spring.mMinDistance = 0;
      spring.mMaxDistance = 0;
      // Stiff enough that the part hangs close to the finger, whatever its size.
      spring.mLimitsSpringSettings.mFrequency = Math.sqrt(gravity / 0.05) / (2 * Math.PI);
      spring.mLimitsSpringSettings.mDamping = 1;
      const constraint = spring.Create(hand, group.body);
      jolt.destroy(spring);
      system.AddConstraint(constraint);
      grabbed = { group, constraint };
      bodies.ActivateBody(group.id);
    },
    moveGrab,
    release,
    push([x, y]) {
      const length = Math.hypot(x, y) || 1;
      const speed = Math.sqrt(0.6 * gravity);
      for (const { id } of groups) {
        bodies.ActivateBody(id);
        withVec3([(x / length) * speed, (y / length) * speed, 0], (velocity) =>
          bodies.AddLinearVelocity(id, velocity),
        );
      }
    },
    drop: () => standAt(0.8),
    addBall() {
      if (balls.length >= MAX_BALLS) return false;
      const count = balls.length;
      const wobble = count === 0 ? 0 : ballRadius * 0.3;
      // Above the design wherever it is now, and above any ball still falling.
      const main = groups.reduce((one, other) => (totalMass(other) > totalMass(one) ? other : one));
      const { position } = poseOf(main.body);
      const top = balls.reduce(
        (highest, ball) => {
          const [x, y, z] = poseOf(ball).position;
          const near = Math.hypot(x - position[0], y - position[1]) < 3 * ballRadius;
          return near ? Math.max(highest, z + 2.5 * ballRadius) : highest;
        },
        height + position[2] + 0.5,
      );
      const creation = withPoint(
        [
          position[0] + Math.cos(count * 2.4) * wobble,
          position[1] + Math.sin(count * 2.4) * wobble,
          top,
        ],
        (at) =>
          new jolt.BodyCreationSettings(
            ballShape,
            at,
            noTurn,
            jolt.EMotionType_Dynamic,
            LAYER_MOVING,
          ),
      );
      creation.mOverrideMassProperties = jolt.EOverrideMassProperties_CalculateInertia;
      creation.mMassPropertiesOverride.mMass =
        (4 / 3) * Math.PI * ballRadius ** 3 * BALL_DENSITY * massScale;
      creation.mMotionQuality = jolt.EMotionQuality_LinearCast;
      creation.mFriction = 0.4;
      creation.mRestitution = 0.3;
      creation.mAngularDamping = 0.4;
      creation.mMaxLinearVelocity = 1000;
      const ball = bodies.CreateBody(creation);
      jolt.destroy(creation);
      bodies.AddBody(ball.GetID(), jolt.EActivation_Activate);
      balls.push(ball);
      return true;
    },
    reset() {
      for (const ball of balls.splice(0)) {
        bodies.RemoveBody(ball.GetID());
        bodies.DestroyBody(ball.GetID());
      }
      standAt(0);
    },
    dispose() {
      release();
      pairs.Release();
      ballShape.Release();
      jolt.destroy(noTurn);
      jolt.destroy(still);
      jolt.destroy(engine);
    },
  };
}
