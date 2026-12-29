"""Builds one build123d model for FormScript.

Usage: python run_build123d.py <entry file>, run inside the job folder. Writes out.stl, out.step
and result.json there. The model is whatever the entry file passes to show(), or else its
`result` variable, or else the last Part, Compound or Solid it defines.

Each object passed to show() is a named part, and so is each child of a lone Compound that was
made with children. A part's name is its label, or show()'s `names` option.

result.json: {"ok": bool, "diagnostics": [...], "echoes": [...], "bbox": {...}, "volume": n,
"parts": [{"name": str, "triangles": n, "bbox": {...}, "volume": n}, ...]}
out.stl holds the triangles of each part in turn, in the order of "parts".
"""

import contextlib
import io
import json
import os
import re
import runpy
import struct
import sys
import traceback

JOB = os.getcwd()
ENTRY = sys.argv[1]
# MAX_PARTS in src/lib/kernel.ts.
MAX_PARTS = 12
shown = []
output = io.StringIO()


def show(*objects, names=None, name=None, **_options):
    """Marks objects as the model, like show() and show_object() in OCP CAD Viewer."""
    names = list(names) if isinstance(names, (list, tuple)) else [name]
    names += [None] * len(objects)
    shown.extend(zip(objects, names))


def relative(path):
    path = os.path.abspath(path)
    return os.path.relpath(path, JOB) if path.startswith(JOB + os.sep) else None


def where(error):
    """The innermost line of the model's own files that the error passed through."""
    if isinstance(error, SyntaxError) and error.filename and relative(error.filename):
        return relative(error.filename), error.lineno
    for frame in reversed(traceback.extract_tb(error.__traceback__)):
        file = relative(frame.filename)
        if file:
            return file, frame.lineno
    return None, None


def finish(result):
    result["echoes"] = [line for line in output.getvalue().splitlines() if line.strip()][-200:]
    with open("result.json", "w") as handle:
        json.dump(result, handle)
    sys.exit(0)


def fail(message, file=None, line=None):
    diagnostic = {"severity": "error", "message": message}
    if file:
        diagnostic["file"] = file
    if line:
        diagnostic["line"] = line
    finish({"ok": False, "diagnostics": [diagnostic]})


sys.path.insert(0, JOB)
namespace = {}
try:
    import build123d as bd

    with contextlib.redirect_stdout(output):
        namespace = runpy.run_path(
            ENTRY,
            init_globals={"show": show, "show_object": show},
            run_name="__main__",
        )
except SystemExit:
    pass
except BaseException as error:  # The model's own code may raise anything.
    file, line = where(error)
    message = f"{type(error).__name__}: {error}".strip()
    if isinstance(error, SyntaxError):
        message = f"SyntaxError: {error.msg}"
    fail(message, file, line)


def as_shape(value):
    if isinstance(value, (bd.BuildPart,)):
        return value.part
    if isinstance(value, (bd.BuildSketch, bd.BuildLine)):
        return None
    if isinstance(value, bd.Shape):
        return value
    return None


def part_names(labels):
    """Labels as unique part names. Keep in step with partNames in src/lib/kernel.ts."""
    names = []
    for index, label in enumerate(labels):
        name = re.sub(r"([a-z0-9])([A-Z])", r"\1-\2", str(label or ""))
        name = re.sub(r"[^a-z0-9]+", "-", name.lower())[:36].strip("-")
        base = name = name or f"part-{index + 1}"
        copy = 2
        while name in names:
            name = f"{base}-{copy}"
            copy += 1
        names.append(name)
    return names


def split(compound):
    """The placed children of a Compound, with their labels.

    Moving a Compound does not move its `children`, so the shapes come from the Compound itself
    and only labels and colours come from the children.
    """
    placed = list(compound)
    children = list(compound.children)
    if len(placed) != len(children):
        return None
    for shape, child in zip(placed, children):
        shape.color = child.color
    return [(shape, child.label) for shape, child in zip(placed, children)]


def join_stls(paths, target):
    """Joins binary STLs in order, and returns how many triangles each has."""
    counts = []
    body = bytearray()
    for path in paths:
        with open(path, "rb") as handle:
            data = handle.read()
        counts.append(struct.unpack_from("<I", data, 80)[0])
        body += data[84 : 84 + counts[-1] * 50]
    with open(target, "wb") as handle:
        handle.write(bytes(80) + struct.pack("<I", sum(counts)) + body)
    return counts


candidates = [(as_shape(value), name) for value, name in shown]
if not shown and "result" in namespace:
    candidates = [(as_shape(namespace["result"]), None)]
if not shown and "result" not in namespace:
    solids = [as_shape(value) for value in namespace.values()]
    solids = [shape for shape in solids if shape is not None and shape.volume > 0]
    candidates = [(shape, None) for shape in solids[-1:]]
candidates = [(shape, name) for shape, name in candidates if shape is not None]
if not candidates:
    fail("The model made no 3D part. Pass it to show(part), or assign it to `result`.")

shapes = [shape for shape, _name in candidates]
shape = shapes[0] if len(shapes) == 1 else bd.Compound(children=shapes)
if not shape.solids():
    fail("The model has no solids, only faces or edges, so it cannot be printed.")

parts = [(item, name or item.label) for item, name in candidates]
if len(shapes) == 1 and isinstance(shape, bd.Compound) and shape.children:
    parts = split(shape) or parts
parts = [(item, label) for item, label in parts if item.solids()]
if len(parts) > MAX_PARTS:
    if any(label for _item, label in parts):
        fail(
            f"The model has {len(parts)} parts, and the limit is {MAX_PARTS}. "
            "Join some of them into one shape."
        )
    # Many unlabelled shapes are one part made of pieces, such as a row of pegs.
    parts = [(shape, shape.label)]
names = part_names([label for _item, label in parts])

try:
    files = []
    for index, (item, _label) in enumerate(parts):
        files.append(f"out-{index}.stl")
        bd.export_stl(item, files[-1], tolerance=0.01, angular_tolerance=0.2)
    counts = join_stls(files, "out.stl")
    if len(parts) > 1:
        for (item, _label), name in zip(parts, names):
            item.label = name
        shape = bd.Compound(label=shape.label, children=[item for item, _label in parts])
    bd.export_step(shape, "out.step")
except BaseException as error:
    fail(f"Could not export the part: {type(error).__name__}: {error}")

point = lambda vector: {"x": vector.X, "y": vector.Y, "z": vector.Z}


def bounds(item):
    box = item.bounding_box()
    return {"min": point(box.min), "max": point(box.max), "size": point(box.size)}


finish(
    {
        "ok": True,
        "diagnostics": [],
        "bbox": bounds(shape),
        "volume": sum(item.volume for item, _label in parts),
        "solids": len(shape.solids()),
        "parts": [
            {"name": name, "triangles": count, "bbox": bounds(item), "volume": item.volume}
            for (item, _label), name, count in zip(parts, names, counts)
        ],
    }
)
