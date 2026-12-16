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
