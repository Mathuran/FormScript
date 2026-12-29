export const STARTER_CODE = `// Open box with a wall on every side and a solid floor.
width = 60; // [20:150]
depth = 40; // [20:150]
height = 25; // [10:100]
wall = 2; // [0.8:0.2:6]

difference() {
  translate([-width / 2, -depth / 2, 0])
    cube([width, depth, height]);
  translate([-width / 2 + wall, -depth / 2 + wall, wall])
    cube([width - 2 * wall, depth - 2 * wall, height]);
}
`;

/** The same box in build123d, with rounded outside edges that OpenSCAD makes hard. */
export const PYTHON_STARTER_CODE = `# Open box with rounded corners, in build123d. Units are millimetres.
from build123d import *

width = 60  # [20:1:150]
depth = 40  # [20:1:150]
height = 25  # [10:1:100]
wall = 2  # [0.8:0.2:6]
radius = 4  # [0:0.5:10]

with BuildPart() as box:
    Box(width, depth, height, align=(Align.CENTER, Align.CENTER, Align.MIN))
    if radius > 0:
        fillet(box.edges().filter_by(Axis.Z), radius=min(radius, depth / 2 - 0.1))
    offset(amount=-wall, openings=box.faces().sort_by(Axis.Z)[-1])

show(box)
`;

/** The same box in JSCAD, which compiles in the browser like OpenSCAD and rounds its corners. */
export const JSCAD_STARTER_CODE = `// Open box with rounded corners, in JSCAD. Units are millimetres.
const { primitives, booleans, transforms } = require("@jscad/modeling");

const width = 60; // [20:150]
const depth = 40; // [20:150]
const height = 25; // [10:100]
const wall = 2; // [0.8:0.2:6]
const radius = 4; // [0.5:0.5:10]

const roundedBlock = (w, d, h, r) =>
  transforms.translateZ(
    h / 2,
    primitives.roundedCuboid({ size: [w, d, h], roundRadius: Math.min(r, w / 2, d / 2, h / 2) - 0.01, segments: 32 }),
  );

const main = () => {
  const outer = roundedBlock(width, depth, height, radius);
  const inner = transforms.translateZ(
    wall,
    roundedBlock(width - 2 * wall, depth - 2 * wall, height * 2, Math.max(radius - wall, 0.5)),
  );
  return booleans.subtract(outer, inner);
};

module.exports = { main };
`;
