/** Curated starting points. Opening one creates nothing until the user saves it. */
export const TEMPLATES = [
  {
    id: "cable-clip",
    title: "Parametric Cable Clip",
    description: "Snaps a cable to the edge of a desk. Fit it to your cable and desktop.",
    scadCode: `// Desk-edge cable clip, lying flat for printing.
slot_w = 4; // [2:1:8]
desk_t = 18; // [10:1:40]
grip_depth = 15; // [10:2:30]

$fn = 48;

wall = 2;
clip_w = 12;
top = desk_t + 2 * wall;
mouth = slot_w * 0.75;

linear_extrude(clip_w)
  difference() {
    union() {
      // Spine and the two jaws that straddle the desktop.
      translate([-wall, 0]) square([wall, top]);
      translate([-wall, 0]) square([grip_depth + wall, wall]);
      translate([-wall, top - wall]) square([grip_depth + wall, wall]);
      // Ridge that bites into the underside of the desk.
      polygon([[grip_depth - 3, wall - 0.01], [grip_depth, wall - 0.01], [grip_depth - 1.5, wall + 0.6]]);
      // Cable holder on top.
      translate([slot_w / 2, top + slot_w / 2]) circle(r = slot_w / 2 + wall);
    }
    translate([slot_w / 2, top + slot_w / 2]) {
      circle(d = slot_w);
      translate([-mouth / 2, 0]) square([mouth, slot_w + wall]);
    }
  }
`,
  },
  {
    id: "watch-dial",
    title: "Generative Geometric Watch Dial",
    description: "A dial with raised hour markers and a rosette pattern that follows them.",
    scadCode: `// Watch dial with raised indices and a generated rosette.
diameter = 40; // [30:1:50]
indices = 12; // [4:4:60]
relief_depth = 1.2; // [0.5:0.1:3.0]

$fn = 48;

base_t = 1.2;
radius = diameter / 2;
rim_w = 1;
quarter = indices / 4;
// Narrow enough that neighbouring markers never touch.
marker_w = min(0.8, PI * radius * 0.7 / indices);
petals = max(8, min(indices, 24));
petal_r = radius * 0.22;

module raised(height) {
  translate([0, 0, base_t - 0.01]) linear_extrude(height + 0.01) children();
}

difference() {
  union() {
    cylinder(h = base_t, r = radius);

    // Outer rim.
    raised(relief_depth * 0.6)
      difference() {
        circle(r = radius);
        circle(r = radius - rim_w);
      }

    // Indices, longer and wider at the quarters.
    for (i = [0 : indices - 1]) {
      major = i % quarter == 0;
      length = radius * (major ? 0.26 : 0.14);
      width = marker_w * (major ? 1.6 : 1);
      rotate(i * 360 / indices)
        raised(relief_depth)
          translate([radius - rim_w - 0.6 - length, -width / 2])
            square([length, width]);
    }

    // Rosette of overlapping rings.
    raised(relief_depth * 0.35)
      for (i = [0 : petals - 1])
        rotate(i * 360 / petals)
          translate([petal_r, 0])
            difference() {
              circle(r = petal_r);
              circle(r = petal_r - 0.35);
            }
  }
  // Hole for the hand arbor.
  translate([0, 0, -1]) cylinder(h = base_t + relief_depth + 2, d = 2);
}
`,
  },
  {
    id: "electronics-enclosure",
    title: "Ventilated Electronics Enclosure",
    description: "An open box with screw posts and side vents for a small circuit board.",
    scadCode: `// Ventilated enclosure with corner screw posts.
box_w = 60; // [40:5:120]
box_d = 80; // [40:5:160]
box_h = 30; // [15:5:60]
wall_t = 2; // [1.2:0.2:4]
vent_count = 6; // [0:1:15]

$fn = 48;

post_r = 3;
pilot_d = 2.2;
// Vents stop short of the screw posts.
vent_margin = wall_t + 7;
vent_span = box_d - 2 * vent_margin;
vent_h = box_h - wall_t - 6;

difference() {
  cube([box_w, box_d, box_h]);
  translate([wall_t, wall_t, wall_t])
    cube([box_w - 2 * wall_t, box_d - 2 * wall_t, box_h]);

  // Slots through both side walls.
  if (vent_count > 0) {
    pitch = vent_span / vent_count;
    for (i = [0 : vent_count - 1])
      translate([-1, vent_margin + pitch * (i + 0.25), wall_t + 3])
        cube([box_w + 2, min(3, pitch / 2), vent_h]);
  }
}

// Screw posts, sunk slightly into the walls so everything is one solid.
for (x = [wall_t + post_r - 0.5, box_w - wall_t - post_r + 0.5])
  for (y = [wall_t + post_r - 0.5, box_d - wall_t - post_r + 0.5])
    translate([x, y, wall_t - 0.01])
      difference() {
        cylinder(h = box_h - wall_t - 3, r = post_r);
        translate([0, 0, 2]) cylinder(h = box_h, d = pilot_d);
      }
`,
  },
] as const;

export type TemplateId = (typeof TEMPLATES)[number]["id"];

export function findTemplate(id: unknown) {
  return TEMPLATES.find((template) => template.id === id);
}
