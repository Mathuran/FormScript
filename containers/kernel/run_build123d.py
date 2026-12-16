"""Builds one build123d model for FormScript.

Usage: python run_build123d.py <entry file>, run inside the job folder. Writes out.stl, out.step
and result.json there. The model is whatever the entry file passes to show(), or else its
`result` variable, or else the last Part, Compound or Solid it defines.

result.json: {"ok": bool, "diagnostics": [...], "echoes": [...], "bbox": {...}, "volume": n}
"""

import contextlib
import io
import json
import os
import runpy
import sys
import traceback

JOB = os.getcwd()
ENTRY = sys.argv[1]
shown = []
output = io.StringIO()


def show(*objects, **_options):
    """Marks objects as the model, like show() in OCP CAD Viewer."""
    shown.extend(objects)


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


candidates = [as_shape(value) for value in shown]
if not shown and "result" in namespace:
    candidates = [as_shape(namespace["result"])]
if not shown and "result" not in namespace:
    solids = [as_shape(value) for value in namespace.values()]
    solids = [shape for shape in solids if shape is not None and shape.volume > 0]
    candidates = solids[-1:]
shapes = [shape for shape in candidates if shape is not None]
if not shapes:
    fail("The model made no 3D part. Pass it to show(part), or assign it to `result`.")

shape = shapes[0] if len(shapes) == 1 else bd.Compound(children=shapes)
if not shape.solids():
    fail("The model has no solids, only faces or edges, so it cannot be printed.")

try:
    bd.export_stl(shape, "out.stl", tolerance=0.01, angular_tolerance=0.2)
    bd.export_step(shape, "out.step")
except BaseException as error:
    fail(f"Could not export the part: {type(error).__name__}: {error}")

box = shape.bounding_box()
point = lambda vector: {"x": vector.X, "y": vector.Y, "z": vector.Z}
finish(
    {
        "ok": True,
        "diagnostics": [],
        "bbox": {"min": point(box.min), "max": point(box.max), "size": point(box.size)},
        "volume": shape.volume,
        "solids": len(shape.solids()),
    }
)
