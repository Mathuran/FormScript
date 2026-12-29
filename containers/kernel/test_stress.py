"""Checks run_stress.py against shapes whose answers are known by hand.

Run with NumPy, SciPy and Pillow installed: python containers/kernel/test_stress.py
"""

import json
import math
import os
import subprocess
import sys
import tempfile
import unittest

import numpy as np

import run_stress

HERE = os.path.dirname(os.path.abspath(__file__))
# The stiffness behind issue 44's hand calculation. The material table has its own sourced values.
PLA = {"modulus": 3500, "poisson": 0.35, "strength": 35, "layerStrength": 17}
DOWN = [0, 0, -10]


def prism(outline, length):
    """A closed bar along x, from a convex outline of (y, z) points."""
    outline = np.asarray(outline, float)
    if np.cross(np.r_[outline[1] - outline[0], 0], np.r_[outline[2] - outline[1], 0])[2] < 0:
        outline = outline[::-1]
    near = np.c_[np.zeros(len(outline)), outline]
    far = near + [length, 0, 0]
    faces = []
    for i in range(len(outline)):
        j = (i + 1) % len(outline)
        faces += [[near[i], near[j], far[j]], [near[i], far[j], far[i]]]
        if 0 < i < len(outline) - 1:
            faces += [[near[0], near[j], near[i]], [far[0], far[i], far[j]]]
    return np.array(faces)


def box(x, y, z, at=(0, 0, 0)):
    return prism([(0, 0), (y, 0), (y, z), (0, z)], x) + np.array(at)


def turned(outline, degrees):
    angle = math.radians(degrees)
    spin = np.array([[math.cos(angle), math.sin(angle)], [-math.sin(angle), math.cos(angle)]])
    return np.asarray(outline, float) @ spin


def test(triangles, hold=("-x",), load="+x", force=DOWN, layers=None, limit=60_000):
    request = {
        "hold": list(hold),
        "load": {"region": load, "force": force},
        "material": PLA,
        "layers": layers,
        "maxUnknowns": limit,
    }
    return run_stress.run(request, triangles)[0]


class KnownAnswers(unittest.TestCase):
    def near(self, actual, expected, share):
        self.assertLess(abs(actual / expected - 1), share, f"{actual} is not near {expected}")

    def cantilever(self, triangles, length, inertia, reach, bend=0.05, stress=0.1, limit=60_000):
        result = test(triangles, limit=limit)
        self.near(result["maxBendMm"], 10 * length**3 / (3 * PLA["modulus"] * inertia), bend)
        self.near(result["peakStressMpa"], 10 * length * reach / inertia, stress)
        return result

    def test_beam_from_the_issue(self):
        result = self.cantilever(box(80, 10, 5), 80, 10 * 5**3 / 12, 2.5)
        self.near(result["maxBendMm"], 4.68, 0.05)
        self.near(result["peakStressMpa"], 19.2, 0.15)
        self.assertLess(abs(result["coarserRun"]["peakChange"]), 0.05)

    def test_round_rod(self):
        ring = [(4 * math.cos(a), 4 * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 65)[:-1]]
        self.cantilever(prism(ring, 60), 60, math.pi * 4**4 / 4, 4)

    def test_beam_turned_off_the_grid(self):
        square = [(-4, -4), (4, -4), (4, 4), (-4, 4)]
        angle = math.radians(20)
        reach = 4 * (math.cos(angle) + math.sin(angle))
        # Its faces cut through bricks, so it needs more of them. The tool allows twice as many.
        self.cantilever(prism(turned(square, 20), 80), 80, 8**4 / 12, reach, limit=150_000)

    def test_bar_held_at_both_ends(self):
        middle = {"min": [39, -1, 5], "max": [41, 11, 5]}
        result = test(box(80, 10, 5), hold=("-x", "+x"), load=middle, force=[0, 0, -100])
        inertia = 10 * 5**3 / 12
        self.near(result["maxBendMm"], 100 * 80**3 / (192 * PLA["modulus"] * inertia), 0.08)

    def test_pull_across_layers_uses_the_layer_strength(self):
        result = test(box(60, 5, 5), force=[100, 0, 0], layers="x")
        self.assertEqual(result["failsBy"], "layers")
        self.near(result["safetyFactor"], 17 / 4, 0.12)
        self.assertEqual(test(box(60, 5, 5), force=[100, 0, 0], layers="z")["failsBy"], "material")

    def test_inside_corner_reports_a_rising_peak_but_a_settled_bend(self):
        # An L: overlapping boxes, which also checks that overlaps count once.
        bracket = np.concatenate([box(4, 30, 40), box(44, 30, 4)])
        coarser = test(bracket)["coarserRun"]
        self.assertGreater(coarser["peakChange"], 0.05)
        self.assertLess(abs(coarser["bendChange"]), 0.05)


class Refusals(unittest.TestCase):
    def refused(self, reason, *args, **options):
        with self.assertRaises(run_stress.Refusal) as caught:
            test(*args, **options)
        self.assertEqual(caught.exception.reason, reason)
        return str(caught.exception)

    def test_thin_wall(self):
        sheet = box(200, 200, 0.8)
        self.assertIn("0.8 mm", self.refused("too_thin", sheet))

    def test_thin_wall_on_a_thick_part(self):
        self.refused("too_thin", np.concatenate([box(60, 60, 30), box(0.4, 60, 90)]))

    def test_open_mesh(self):
        self.refused("not_watertight", box(20, 20, 20)[2:])

    def test_load_on_a_separate_piece(self):
        apart = np.concatenate([box(10, 10, 10), box(10, 10, 10, at=(20, 0, 0))])
        self.refused("not_connected", apart)

    def test_region_with_no_material(self):
        away = {"min": [500, 0, 0], "max": [510, 5, 5]}
        self.assertIn("80", self.refused("missed", box(80, 10, 5), load=away))

    def test_load_on_the_held_side(self):
        self.refused("held", box(80, 10, 5), load="-x")


class Script(unittest.TestCase):
    def test_files_in_and_out(self):
        triangles = box(40, 10, 5)
        with tempfile.TemporaryDirectory() as job:
            facet = np.dtype([("n", "<f4", 3), ("c", "<f4", (3, 3)), ("e", "<u2")])
            facets = np.zeros(len(triangles), facet)
            facets["c"] = triangles
            with open(f"{job}/part.stl", "wb") as handle:
                handle.write(bytes(80) + len(triangles).to_bytes(4, "little") + facets.tobytes())
            request = {
                "hold": ["-x"],
                "load": {"region": "+x", "force": DOWN},
                "material": PLA,
                "layers": "z",
                "maxUnknowns": 20_000,
            }
            with open(f"{job}/request.json", "w") as handle:
                json.dump(request, handle)
            script = os.path.join(HERE, "run_stress.py")
            subprocess.run([sys.executable, "-I", script], cwd=job, check=True)
            with open(f"{job}/result.json") as handle:
                self.assertTrue(json.load(handle)["ok"])
            with open(f"{job}/stress.png", "rb") as handle:
                self.assertEqual(handle.read(4), b"\x89PNG")
            values = np.fromfile(f"{job}/stress.f32", "<f4")
            self.assertEqual(len(values), len(triangles))
            self.assertGreater(values.max(), 0)


if __name__ == "__main__":
    unittest.main()
