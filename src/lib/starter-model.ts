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
