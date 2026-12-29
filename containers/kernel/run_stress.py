"""Estimates how one part bends and where stress peaks, for FormScript.

Usage: python run_stress.py, run inside a job folder that holds part.stl (binary) and request.json.
Writes result.json there and, when it succeeds, stress.png and stress.f32: one little-endian
float32 per STL triangle, the highest stress on it in MPa, in the STL's triangle order.

How it works: the part is filled with small bricks, each a linear elastic finite element with
Wilson's extra bending modes, and solved with conjugate gradients. Bricks cut by the surface count
by the share of them that is inside the part. Stress is read on the part's real surface, not at
brick centres, because bending stress is highest at the surface.

request.json, in millimetres, newtons and megapascals:
  hold      [region, ...], each a side such as "-x" or {"min": [x, y, z], "max": [x, y, z]}
  load      {"region": region, "force": [x, y, z]}
  material  {"modulus", "poisson", "strength", "layerStrength" (or null)}
  layers    "x", "y", "z" or null: the direction layers are stacked in
  maxUnknowns, optional

result.json: {"ok": true, ...} or {"ok": false, "reason", "message"}.
"""

import json
import os
import sys

# The container has half a CPU, where more threads only wait for each other.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import numpy as np
from scipy import sparse
from scipy.sparse import csgraph
from scipy.sparse.linalg import splu
from scipy.spatial import cKDTree

MAX_UNKNOWNS = 300_000
MAX_TRIANGLES = 400_000
MAX_GRID_CELLS = 12_000_000
# Rays per brick edge. Nine rays along each axis measure how full a brick is.
RAYS = 3
# Bricks emptier than this are left out: they carry almost nothing and their stress is noise.
MIN_FILL = 0.1
# Walls need this many bricks across to be solved, and this many to be trusted.
MIN_WALL_CELLS = 1.5
GOOD_WALL_CELLS = 3
# Stress this close to a held or loaded region, in bricks, is an artefact of how it is held.
EDGE_CELLS = 1.5

CORNERS = np.array([[i, j, k] for k in (0, 1) for j in (0, 1) for i in (0, 1)])

EDGES = [(a, b) for a in range(8) for b in range(a, 8) if np.abs(CORNERS[a] - CORNERS[b]).sum() == 1]


class Refusal(Exception):
    """The test cannot give a useful answer. The message tells an agent what to change."""

    def __init__(self, reason, message):
        super().__init__(message)
        self.reason = reason


def read_stl(path):
    with open(path, "rb") as handle:
        data = handle.read()
    count = int.from_bytes(data[80:84], "little")
    facet = np.dtype([("normal", "<f4", 3), ("corners", "<f4", (3, 3)), ("extra", "<u2")])
    return np.frombuffer(data, facet, count, 84)["corners"].astype(float)


def crossings(triangles, axis, first, step, shape):
    """Where a grid of rays along `axis` crosses the mesh.

    Returns the ray index, height, direction (+1 going in) and |normal along the axis| of each
    crossing, plus the triangle it hit.
    """
    u, v = [other for other in range(3) if other != axis]
    a, b, c = (triangles[:, corner] for corner in range(3))
    # Twice the area of the triangle seen along the axis. Its sign says which way the face looks.
    area = (b[:, u] - a[:, u]) * (c[:, v] - a[:, v]) - (b[:, v] - a[:, v]) * (c[:, u] - a[:, u])
    if axis == 1:
        area = -area  # (x, z) is a left-handed pair.
    full = np.linalg.norm(np.cross(b - a, c - a), axis=1)
    low = np.ceil((triangles[:, :, [u, v]].min(axis=1) - first) / step).astype(int)
    high = np.floor((triangles[:, :, [u, v]].max(axis=1) - first) / step).astype(int)
    low, high = np.maximum(low, 0), np.minimum(high, np.array(shape) - 1)
    span = np.maximum(high - low + 1, 0)
    pairs = np.where(np.abs(area) > 1e-12 * np.maximum(full, 1e-30), span[:, 0] * span[:, 1], 0)

    found = []
    order = np.flatnonzero(pairs)
    batches = np.cumsum(pairs[order]) // 2_000_000
    for batch in np.unique(batches):
        chosen = order[batches == batch]
        index = np.repeat(chosen, pairs[chosen])
        start = np.repeat(np.cumsum(pairs[chosen]) - pairs[chosen], pairs[chosen])
        offset = np.arange(len(index)) - start
        i = low[index, 0] + offset // span[index, 1]
        j = low[index, 1] + offset % span[index, 1]
        x, y = first[0] + i * step[0], first[1] + j * step[1]
        ax, ay, bx, by, cx, cy = (
            part[index, side] for part in (a, b, c) for side in (u, v)
        )
        wa = (bx - x) * (cy - y) - (by - y) * (cx - x)
        wb = (cx - x) * (ay - y) - (cy - y) * (ax - x)
        wc = (ax - x) * (by - y) - (ay - y) * (bx - x)
        hit = ((wa > 0) & (wb > 0) & (wc > 0)) | ((wa < 0) & (wb < 0) & (wc < 0))
        index, wa, wb, wc = index[hit], wa[hit], wb[hit], wc[hit]
        height = (wa * a[index, axis] + wb * b[index, axis] + wc * c[index, axis]) / (wa + wb + wc)
        found.append(
            (
                i[hit] * shape[1] + j[hit],
                height,
                np.where(area[index] < 0, 1, -1),
                np.abs(area[index]) / full[index],
                index,
            )
        )
    if not found:
        return [np.empty(0, kind) for kind in (int, float, int, float, int)]
    return [np.concatenate(column) for column in zip(*found)]


def fill_grid(triangles, origin, size, shape):
    """How full each brick is, from 0 to 1, and how thick the walls and gaps along the rays are."""
    normals = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-30)
    fill = np.zeros(shape)
    walls, gaps = [], []
    leaks = rays_hit = 0
    for axis in range(3):
        u, v = [other for other in range(3) if other != axis]
        step = np.array([size[u], size[v]]) / RAYS
        grid = (shape[u] * RAYS, shape[v] * RAYS)
        # Slightly off centre, so rays do not run exactly along edges at round coordinates.
        first = np.array([origin[u], origin[v]]) + step * np.array([0.5012347, 0.4983761])
        ray, height, turn, slope, face = crossings(triangles, axis, first, step, grid)
        order = np.lexsort((-turn, height, ray))
        ray, height, turn, slope, face = (
            column[order] for column in (ray, height, turn, slope, face)
        )
        if len(ray) == 0:
            continue
        # The winding number just after each crossing. Overlapping shells count once.
        total = np.cumsum(turn)
        starts = np.flatnonzero(np.r_[True, ray[1:] != ray[:-1]])
        lengths = np.diff(np.r_[starts, len(ray)])
        before = np.repeat(np.r_[0, total[starts[1:] - 1]], lengths)
        winding = total - before
        ends = np.r_[starts[1:] - 1, len(ray) - 1]
        leaks += np.count_nonzero(winding[ends])
        rays_hit += len(starts)
        opens = np.flatnonzero((winding > 0) & (winding - turn <= 0))
        closes = np.flatnonzero((winding <= 0) & (winding - turn > 0))
        # A ray that leaks opens without closing, so match each opening to the next close on it.
        match = np.searchsorted(closes, opens)
        valid = match < len(closes)
        opens, match = opens[valid], match[valid]
        same = ray[closes[match]] == ray[opens]
        opens, closes = opens[same], closes[match[same]]

        lower = (height[opens] - origin[axis]) / size[axis]
        upper = (height[closes] - origin[axis]) / size[axis]
        column = np.zeros((shape[u] * shape[v], shape[axis] + 1))
        cell = (ray[opens] // grid[1]) // RAYS * shape[v] + (ray[opens] % grid[1]) // RAYS
        # Adds each interval's cover to the bricks it crosses, as a running sum along the ray.
        for edge, sign in ((lower, 1), (upper, -1)):
            edge = np.clip(edge, 0, shape[axis] - 1e-9)
            whole = edge.astype(int)
            part = edge - whole
            np.add.at(column, (cell, whole), sign * (1 - part))
            np.add.at(column, (cell, whole + 1), sign * part)
        cover = np.cumsum(column, axis=1)[:, :-1].reshape(shape[u], shape[v], shape[axis])
        fill += np.moveaxis(cover, (0, 1, 2), (u, v, axis)) / RAYS**2 / 3

        # A wall is two faces looking away from each other. Its thickness is the ray's length
        # through it times the slope. A ray that grazes a wall says little about it.
        area = step[0] * step[1]

        def collect(into, near, far):
            facing = np.einsum("ij,ij->i", normals[face[near]], normals[face[far]]) < -0.9
            steep = slope[near] > 0.5
            keep = facing & steep
            thickness = (height[far] - height[near]) * slope[near]
            into.append(np.c_[thickness, area / np.maximum(slope[near], 1e-9)][keep])

        collect(walls, opens, closes)
        follow = np.flatnonzero(ray[opens[1:]] == ray[closes[:-1]])
        collect(gaps, closes[follow], opens[follow + 1])
    if rays_hit == 0:
        raise Refusal("empty", "The part has no solid volume to test.")
    if leaks > 0.02 * rays_hit:
        raise Refusal(
            "not_watertight",
            "The part's mesh is not closed, so its inside is unclear. Fix the model so that inspect reports manifold: true, then test again.",
        )
    empty = np.empty((0, 2))
    return (
        np.clip(fill, 0, 1),
        np.concatenate(walls) if walls else empty,
        np.concatenate(gaps) if gaps else empty,
    )


def elasticity(modulus, poisson):
    lame = modulus * poisson / ((1 + poisson) * (1 - 2 * poisson))
    shear = modulus / (2 * (1 + poisson))
    matrix = np.zeros((6, 6))
    matrix[:3, :3] = lame
    matrix[np.arange(3), np.arange(3)] += 2 * shear
    matrix[np.arange(3, 6), np.arange(3, 6)] = shear
    return matrix


def strain_rows(gradients):
    """Strain (xx, yy, zz, xy, yz, zx) from displacements, given each shape function's gradient."""
    rows = np.zeros((6, 3 * len(gradients)))
    for index, (x, y, z) in enumerate(gradients):
        rows[:, 3 * index : 3 * index + 3] = [
            [x, 0, 0],
            [0, y, 0],
            [0, 0, z],
            [y, x, 0],
            [0, z, y],
            [z, 0, x],
        ]
    return rows


def brick(size, stiffness):
    """A brick's 24 x 24 stiffness, and the 8 x 6 x 24 matrix that gives stress at its corners.

    The three extra modes let the brick curve, so one brick bends as a beam should. They belong to
    the brick alone and are eliminated here.
    """
    signs = CORNERS * 2 - 1

    def at(point):
        terms = 1 + signs * point
        shape = np.stack(
            [
                signs[:, 0] * terms[:, 1] * terms[:, 2],
                signs[:, 1] * terms[:, 0] * terms[:, 2],
                signs[:, 2] * terms[:, 0] * terms[:, 1],
            ],
            axis=1,
        )
        return strain_rows(shape / 8 * 2 / size), strain_rows(np.diag(-2 * point * 2 / size))

    gauss = 1 / np.sqrt(3)
    volume = np.prod(size) / 8
    main, mixed, extra = np.zeros((24, 24)), np.zeros((9, 24)), np.zeros((9, 9))
    for point in signs * gauss:
        strain, bubble = at(point)
        main += strain.T @ stiffness @ strain * volume
        mixed += bubble.T @ stiffness @ strain * volume
        extra += bubble.T @ stiffness @ bubble * volume
    condense = -np.linalg.solve(extra, mixed)
    recover = []
    for point in signs.astype(float):
        strain, bubble = at(point)
        recover.append(stiffness @ (strain + bubble @ condense))
    return main + mixed.T @ condense, np.array(recover)


def fit_axis(triangles, axis, spacing):
    """How many bricks to use along an axis.

    Bricks always fit the bounding box. Among counts within 12% of the spacing asked for, this
    takes the one that puts the most flat inner faces on brick faces too, because a wall that ends
    partway through a brick bends less accurately.
    """
    low, high = triangles[:, :, axis].min(), triangles[:, :, axis].max()
    wanted = (high - low) / spacing
    counts = np.arange(max(1, np.ceil(wanted / 1.12)), max(1, np.floor(wanted * 1.12)) + 1)
    counts = counts if len(counts) else np.array([max(1.0, np.round(wanted))])
    normal = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    size = np.linalg.norm(normal, axis=1)
    flat = np.abs(normal[:, axis]) > 0.999 * size
    heights, place = np.unique(np.round(triangles[flat, 0, axis], 4), return_inverse=True)
    if len(heights) == 0:
        return int(counts[np.abs(counts - wanted).argmin()])
    area = np.bincount(place, size[flat])
    keep = np.argsort(-area)[:500]
    spot = (heights[keep] - low) / (high - low) * counts[:, None]
    miss = (np.abs(spot - np.round(spot)) * area[keep]).sum(axis=1) / area[keep].sum()
    # A small cost for straying from the spacing asked for, so equal fits stay close to it.
    return int(counts[(miss + 0.1 * np.abs(counts / wanted - 1)).argmin()])


class Grid:
    """The bricks that make up the part, and the nodes at their corners."""

    def __init__(self, triangles, spacing):
        low, high = triangles.min(axis=(0, 1)), triangles.max(axis=(0, 1))
        extent = high - low
        shape = np.array([fit_axis(triangles, axis, spacing) for axis in range(3)])
        self.shape, self.origin, self.size = shape, low, extent / shape
        self.fill, self.walls, self.gaps = fill_grid(triangles, low, self.size, tuple(shape))
        self.cells = np.argwhere(self.fill >= MIN_FILL)
        if len(self.cells) == 0:
            raise Refusal("too_thin", "The part is too thin to test at this resolution.")
        self.keep(np.ones(len(self.cells), bool))

    def keep(self, chosen):
        self.cells = self.cells[chosen]
        self.weight = self.fill[tuple(self.cells.T)]
        span = self.shape + 1
        corner = self.cells[:, None, :] + CORNERS[None]
        flat = (corner[..., 0] * span[1] + corner[..., 1]) * span[2] + corner[..., 2]
        used, inverse = np.unique(flat, return_inverse=True)
        self.elements = inverse.reshape(-1, 8)
        self.index = np.c_[used // (span[1] * span[2]), used // span[2] % span[1], used % span[2]]
        self.nodes = self.origin + self.index * self.size

    @property
    def unknowns(self):
        return 3 * len(self.nodes)

    def node_graph(self, elements):
        count = len(self.nodes)
        pairs = np.concatenate([elements[:, edge] for edge in EDGES])
        ones = np.ones(len(pairs), np.int8)
        return sparse.coo_matrix((ones, pairs.T), (count, count)).tocsr()


def build_grid(triangles, limit):
    """The finest grid that stays under the limit on unknowns."""
    extent = np.ptp(triangles.reshape(-1, 3), axis=0)
    if extent.min() <= 0:
        raise Refusal("empty", "The part is flat, so it has no volume to test.")
    a, b, c = (triangles[:, corner] for corner in range(3))
    volume = abs(np.einsum("ij,ij->i", a, np.cross(b, c)).sum()) / 6
    if volume <= 0:
        raise Refusal("empty", "The part has no solid volume to test.")
    finest = (np.prod(extent) / MAX_GRID_CELLS) ** (1 / 3)
    spacing = max((volume / (limit / 4)) ** (1 / 3), finest)
    best = None
    for _ in range(6):
        grid = Grid(triangles, spacing)
        if grid.unknowns <= limit:
            if best is None or grid.unknowns > best.unknowns:
                best = grid
            if grid.unknowns > 0.8 * limit or spacing <= finest:
                break
        spacing = max(spacing * (grid.unknowns / (0.9 * limit)) ** (1 / 3), finest)
    if best is None:
        raise Refusal(
            "too_complex",
            "The part has too much surface for its size to test at a useful resolution. Test a smaller or simpler part.",
        )
    return best


def check_walls(grid):
    """Refuses walls the bricks cannot resolve. Returns the thinnest wall that matters, or None."""
    spacing = grid.size.max()
    thin = None
    if len(grid.walls):
        order = np.argsort(grid.walls[:, 0])
        thickness, area = grid.walls[order].T
        # The thinnest wall with at least 1% of the wall area at or below it, so that a sharp
        # edge does not count as a wall.
        thin = float(thickness[np.searchsorted(np.cumsum(area), 0.01 * area.sum())])
        if thin < MIN_WALL_CELLS * spacing:
            raise Refusal(
                "too_thin",
                f"Walls about {thin:.3g} mm thick are too thin to test: this part can only be divided into {spacing:.3g} mm cubes, and a wall needs at least {MIN_WALL_CELLS:g} of them. Thicken the walls to {MIN_WALL_CELLS * spacing:.3g} mm or more, or test a smaller part.",
            )
    narrow = grid.gaps[grid.gaps[:, 0] < spacing] if len(grid.gaps) else grid.gaps
    fused = len(narrow) > 0 and narrow[:, 1].sum() > 4 * spacing**2
    return thin, fused


def describe(region):
    if isinstance(region, str):
        return f"the {region} side"
    return f"the box from {region['min']} to {region['max']}"


def select(grid, region, for_hold):
    """The nodes in a region."""
    spacing = grid.size.max()
    if isinstance(region, str):
        level = grid.index[:, "xyz".index(region[1])]
        chosen = level == (level.min() if region[0] == "-" else level.max())
    else:
        low, high = np.array(region["min"], float), np.array(region["max"], float)
        for slack in (1e-6 * spacing, 0.5 * spacing, spacing):
            chosen = np.all((grid.nodes >= low - slack) & (grid.nodes <= high + slack), axis=1)
            if chosen.any() and (not for_hold or spread(grid.nodes[chosen]) > 0.5 * spacing):
                break
    if not chosen.any():
        low, high = grid.nodes.min(axis=0), grid.nodes.max(axis=0)
        raise Refusal(
            "missed",
            f"There is no material in {describe(region)}. The part spans {np.round(low, 2).tolist()} to {np.round(high, 2).tolist()}.",
        )
    return chosen


def spread(points):
    """How far points reach away from one line. Zero for a point or a line, which can pivot."""
    centred = points - points.mean(axis=0)
    return np.sqrt(np.linalg.eigvalsh(centred.T @ centred / len(points))[1] * 2)


def solve(grid, element, fixed, force):
    """Displacements, by conjugate gradients with a two-level preconditioner.

    The coarse level moves blocks of nodes as rigid bodies. It carries the long-range bending that
    makes slender parts slow to converge otherwise.
    """
    count = len(grid.nodes)
    elements, weight = grid.elements, grid.weight
    gather = sparse.csr_matrix(
        (np.ones(elements.size), (elements.ravel(), np.arange(elements.size))),
        (count, elements.size),
    )
    free = ~fixed

    def apply(field):
        local = (field * free[:, None])[elements].reshape(-1, 24) @ element
        local *= weight[:, None]
        return (gather @ local.reshape(-1, 3)) * free[:, None]

    diagonal = np.zeros((count, 3, 3))
    for corner in range(8):
        block = element[3 * corner : 3 * corner + 3, 3 * corner : 3 * corner + 3]
        diagonal += np.bincount(elements[:, corner], weight, count)[:, None, None] * block
    inverse = np.linalg.inv(diagonal)
    inverse[fixed] = 0

    def smooth(field):
        return np.einsum("nij,nj->ni", inverse, field)

    # Blocks of neighbouring nodes, split where the part has a gap.
    width = max(2, int(np.ceil((count / 700) ** (1 / 3))))
    while True:
        spot = grid.index // width
        block = np.unique(spot, axis=0, return_inverse=True)[1].ravel()
        graph = grid.node_graph(elements).tocoo()
        inside = block[graph.row] == block[graph.col]
        graph = sparse.coo_matrix(
            (graph.data[inside], (graph.row[inside], graph.col[inside])), graph.shape
        )
        groups, group = csgraph.connected_components(graph, directed=False)
        if groups <= 1500:
            break
        width += 1
    sizes = np.bincount(group, minlength=groups)
    centre = np.stack([np.bincount(group, axis, groups) for axis in grid.nodes.T], 1) / sizes[:, None]
    arm = (grid.nodes - centre[group]) / (width * grid.size.max())
    modes = np.zeros((count, 3, 6))
    modes[:, [0, 1, 2], [0, 1, 2]] = 1
    x, y, z = arm.T
    modes[:, 1, 3], modes[:, 0, 3] = x, -y
    modes[:, 2, 4], modes[:, 1, 4] = y, -z
    modes[:, 0, 5], modes[:, 2, 5] = z, -x
    modes[fixed] = 0

    # A brick wholly inside one free block moves rigidly, so it adds nothing to the coarse level.
    mixed = np.flatnonzero(
        (group[elements] != group[elements[:, :1]]).any(axis=1) | fixed[elements].any(axis=1)
    )
    # Bricks between the same blocks add to the same entries, so sum them pair by pair.
    rows, columns, values = [], [], []
    for i in range(8):
        left = modes[elements[mixed, i]]
        for j in range(8):
            piece = element[3 * i : 3 * i + 3, 3 * j : 3 * j + 3]
            right = (piece @ modes[elements[mixed, j]]) * weight[mixed, None, None]
            product = np.einsum("eki,ekj->eij", left, right).reshape(-1, 36)
            key = group[elements[mixed, i]] * groups + group[elements[mixed, j]]
            unique, place = np.unique(key, return_inverse=True)
            summed = sparse.csr_matrix(
                (np.ones(len(key)), (place, np.arange(len(key)))), (len(unique), len(key))
            )
            rows.append(unique // groups)
            columns.append(unique % groups)
            values.append(summed @ product)
    rows, columns = np.concatenate(rows), np.concatenate(columns)
    values = np.concatenate(values)
    offset = np.arange(6)
    coarse = sparse.coo_matrix(
        (
            values.ravel(),
            (
                (rows[:, None, None] * 6 + offset[None, :, None]).repeat(6, 2).ravel(),
                (columns[:, None, None] * 6 + offset[None, None, :]).repeat(6, 1).ravel(),
            ),
        ),
        (6 * groups, 6 * groups),
    ).tocsc()
    level = coarse.diagonal()
    coarse = coarse + sparse.diags(np.where(level > 0, 1e-7 * level, 0) + 1e-9 * level.max())
    factor = splu(coarse, permc_spec="MMD_AT_PLUS_A", options={"SymmetricMode": True})
    spread_out = sparse.csr_matrix(
        (np.ones(count), (np.arange(count), group)), (count, groups)
    )
    collect = spread_out.T.tocsr()

    def correct(residual):
        summed = collect @ np.einsum("nki,nk->ni", modes, residual)
        return np.einsum("nki,ni->nk", modes, factor.solve(summed.ravel()).reshape(-1, 6)[group])

    # The largest step that smooths without overshooting, from a few power iterations.
    probe = np.random.default_rng(0).standard_normal((count, 3)) * free[:, None]
    for _ in range(12):
        probe /= np.linalg.norm(probe)
        probe = smooth(apply(probe))
    relax = 1.5 / (1.1 * np.linalg.norm(probe))

    def precondition(residual):
        field = relax * smooth(residual)
        field += correct(residual - apply(field))
        field += relax * smooth(residual - apply(field))
        return field

    target = force * free[:, None]
    solution = np.zeros((count, 3))
    residual = target.copy()
    goal = 1e-6 * np.linalg.norm(target)
    if goal == 0:
        raise Refusal("held", "The whole load falls on the held region, so nothing would bend.")
    direction = energy = None
    for iteration in range(1, 1001):
        step = precondition(residual)
        fresh = np.vdot(residual, step)
        direction = step if direction is None else step + fresh / energy * direction
        energy = fresh
        pushed = apply(direction)
        length = energy / np.vdot(direction, pushed)
        solution += length * direction
        residual -= length * pushed
        if np.linalg.norm(residual) < goal:
            return solution, iteration
    raise Refusal(
        "unsolved",
        "The solver did not settle on an answer. Part of the model may be joined only along an edge or at a point.",
    )


def surface_samples(triangles, longest, most=120_000):
    """Splits long triangles until each is small. Returns the pieces and the triangle each is from."""
    pieces, source = triangles, np.arange(len(triangles))
    while True:
        edges = np.linalg.norm(pieces - np.roll(pieces, -1, axis=1), axis=2)
        split = edges.max(axis=1) > longest
        if not split.any() or len(pieces) + np.count_nonzero(split) > most:
            return pieces, source
        large, edge = pieces[split], edges[split].argmax(axis=1)
        row = np.arange(len(large))
        a, b, c = (large[row, (edge + turn) % 3] for turn in range(3))
        middle = (a + b) / 2
        halves = np.concatenate([np.stack([a, middle, c], 1), np.stack([middle, b, c], 1)])
        pieces = np.concatenate([pieces[~split], halves])
        source = np.concatenate([source[~split], source[split], source[split]])


def interpolate(grid, points, *fields):
    """Reads node fields at points on the surface."""
    lookup = np.full(tuple(grid.shape), -1)
    lookup[tuple(grid.cells.T)] = np.arange(len(grid.cells))
    place = (points - grid.origin) / grid.size
    cell = np.clip(np.floor(place).astype(int), 0, grid.shape - 1)
    found = lookup[tuple(cell.T)]
    lost = found < 0
    if lost.any():
        found[lost] = cKDTree(grid.cells + 0.5).query(place[lost])[1]
    local = np.clip(place - grid.cells[found], 0, 1)[:, None, :]
    weights = np.prod(np.where(CORNERS[None] == 1, local, 1 - local), axis=2)
    nodes = grid.elements[found]
    return [np.einsum("pc,pck->pk", weights, field[nodes]) for field in fields]


def von_mises(stress):
    xx, yy, zz, xy, yz, zx = stress.T
    return np.sqrt(
        ((xx - yy) ** 2 + (yy - zz) ** 2 + (zz - xx) ** 2) / 2 + 3 * (xy**2 + yz**2 + zx**2)
    )


def analyse(triangles, request, limit):
    """One solve at one resolution."""
    grid = build_grid(triangles, limit)
    thin, fused = check_walls(grid)

    held = np.zeros(len(grid.nodes), bool)
    for region in request["hold"]:
        held |= select(grid, region, True)
    loaded = select(grid, request["load"]["region"], False)

    # Loose pieces: drop those with no load, and refuse a load on a piece that nothing holds.
    pieces, piece = csgraph.connected_components(grid.node_graph(grid.elements), directed=False)
    dropped = 0
    if pieces > 1:
        anchored = np.bincount(piece, held, pieces) > 0
        pushed = np.bincount(piece, loaded, pieces) > 0
        if not (anchored & pushed).any():
            raise Refusal(
                "not_connected",
                "The load is on a piece that is not joined to anything held. Join the pieces in the model, or hold and load the same piece.",
            )
        keep = anchored & pushed
        dropped = int(pieces - keep.sum())
        nodes_kept = keep[piece]
        held, loaded = held[nodes_kept], loaded[nodes_kept]
        grid.keep(nodes_kept[grid.elements[:, 0]])

    spacing = grid.size.max()
    if spread(grid.nodes[held]) < 0.25 * spacing:
        raise Refusal(
            "pivot",
            "The held region touches the part only at a point or along a line, so the part would pivot. Hold a larger region.",
        )

    # Spread the load by how much material meets at each node, which is an even pressure on a face.
    if isinstance(request["load"]["region"], str):
        near = loaded[grid.elements].sum(axis=1) >= 4
    else:
        near = loaded[grid.elements].any(axis=1)
    share = np.bincount(
        grid.elements[near].ravel(), np.repeat(grid.weight[near], 8), len(grid.nodes)
    )
    share = share * loaded
    if share.sum() == 0:
        share = loaded.astype(float)
    force = share[:, None] / share.sum() * np.array(request["load"]["force"], float)

    material = request["material"]
    element, recover = brick(grid.size, elasticity(material["modulus"], material["poisson"]))
    moved, iterations = solve(grid, element, held, force)

    corner_stress = np.einsum("cij,ej->eci", recover, moved[grid.elements].reshape(-1, 24))
    weights = np.repeat(grid.weight, 8)
    flat = grid.elements.ravel()
    total = np.bincount(flat, weights, len(grid.nodes))
    stress = np.stack(
        [
            np.bincount(flat, weights * corner_stress[..., part].ravel(), len(grid.nodes)) / total
            for part in range(6)
        ],
        axis=1,
    )

    samples, source = surface_samples(triangles, 1.5 * spacing)
    normal = np.cross(samples[:, 1] - samples[:, 0], samples[:, 2] - samples[:, 0])
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-30)
    points = samples.mean(axis=1)
    inside = points - normal * 1e-3 * spacing
    (sampled,) = interpolate(grid, inside, stress)
    mises = von_mises(sampled)

    margin = EDGE_CELLS * spacing
    to_hold, to_load = (
        cKDTree(grid.nodes[region]).query(points, distance_upper_bound=margin)[0]
        for region in (held, loaded)
    )
    away = ~np.isfinite(to_hold) & ~np.isfinite(to_load)
    if not away.any():
        away[:] = True

    return {
        "grid": grid,
        "thin": thin,
        "fused": fused,
        "dropped": dropped,
        "iterations": iterations,
        "samples": samples,
        "source": source,
        "points": points,
        "stress": sampled,
        "mises": mises,
        "away": away,
        "normal": normal,
        "at_hold": to_hold < 0.75 * spacing,
        "held": held,
        "loaded": loaded,
        "moved": moved,
        "bend": float(np.linalg.norm(moved, axis=1).max()),
    }


def peak(run, values):
    at = np.flatnonzero(run["away"])[values[run["away"]].argmax()]
    return float(values[at]), at


def best_turn(run):
    """The corner to look from, in degrees: the one that shows most of the held surface."""

    def shown(turn):
        angle = np.radians(turn)
        return np.count_nonzero(run["normal"][run["at_hold"]] @ [-np.sin(angle), np.cos(angle), 0] < -0.1)

    return max((-35, 55, -125, 145), key=shown)


def picture(run, force, title, path):
    """The part from above one corner, bent out of shape and coloured by stress."""
    from PIL import Image, ImageDraw, ImageFont

    width, height, scale = 900, 700, 2
    reach = np.ptp(run["samples"].reshape(-1, 3), axis=0).max()
    exaggerate = 0.1 * reach / run["bend"] if run["bend"] > 0 else 0
    # Moves of a hundredth or more of the part's size are shown as they are, or barely scaled.
    exaggerate = float(f"{max(1.0, exaggerate):.1g}")
    corners = run["samples"].reshape(-1, 3)
    grid = run["grid"]
    moved = corners + exaggerate * interpolate(grid, corners, run["moved"])[0]
    turn, tilt = np.radians(best_turn(run)), np.radians(28)
    right = np.array([np.cos(turn), np.sin(turn), 0])
    back = np.array([-np.sin(turn) * np.cos(tilt), np.cos(turn) * np.cos(tilt), -np.sin(tilt)])
    up = np.cross(right, back)
    flat = np.stack([moved @ right, -(moved @ up)], axis=1)
    low, high = flat.min(axis=0), flat.max(axis=0)
    room = np.array([width - 120, height - 230])
    zoom = (room / np.maximum(high - low, 1e-9)).min()
    place = (flat - (low + high) / 2) * zoom + np.array([width / 2, 95 + room[1] / 2])

    image = Image.new("RGB", (width * scale, height * scale), "#f7f6f3")
    draw = ImageDraw.Draw(image)
    depth = (moved @ back).reshape(-1, 3).mean(axis=1)
    faces = moved.reshape(-1, 3, 3)
    normal = np.cross(faces[:, 1] - faces[:, 0], faces[:, 2] - faces[:, 0])
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-30)
    facing = -(normal @ back)
    light = 0.62 + 0.38 * np.clip(normal @ np.array([0.3, -0.45, 0.84]), 0, 1)
    top = peak(run, run["mises"])[0] or 1.0
    ramp = np.array([[44, 84, 156], [79, 168, 178], [236, 217, 121], [230, 126, 55], [178, 32, 44]])

    def colour(level):
        spot = np.clip(level, 0, 1) * (len(ramp) - 1)
        return np.stack([np.interp(spot, range(len(ramp)), ramp[:, c]) for c in range(3)], -1)

    paint = (colour(run["mises"] / top) * light[:, None]).astype(int)
    polygons = (place * scale).reshape(-1, 3, 2)
    visible = np.flatnonzero(facing > 0)
    for at in visible[np.argsort(-depth[visible])]:
        shade = tuple(paint[at].tolist())
        draw.polygon([tuple(corner) for corner in polygons[at].tolist()], fill=shade, outline=shade)

    def font(size):
        return ImageFont.load_default(size * scale)

    def project(point):
        spot = np.array([point @ right, -(point @ up)])
        return ((spot - (low + high) / 2) * zoom + [width / 2, 95 + room[1] / 2]) * scale

    # The load, as an arrow that ends on the loaded region.
    centre = (grid.nodes + exaggerate * run["moved"])[run["loaded"]].mean(axis=0)
    tip = project(centre)
    along = project(centre + force / np.linalg.norm(force) * reach) - tip
    if np.linalg.norm(along) > 1:
        along /= np.linalg.norm(along)
        side = np.array([-along[1], along[0]])
        tail = tip - along * 70 * scale
        neck = tip - along * 16 * scale
        draw.line([tuple(tail), tuple(neck)], fill="#1d1d1b", width=4 * scale)
        draw.polygon(
            [tuple(tip), tuple(neck + side * 8 * scale), tuple(neck - side * 8 * scale)],
            fill="#1d1d1b",
        )
    dots = np.flatnonzero(run["at_hold"] & (facing > 0))
    for spot in run["points"][np.random.default_rng(0).permutation(dots)[:90]]:
        x, y = project(spot)
        draw.ellipse([x - 3 * scale, y - 3 * scale, x + 3 * scale, y + 3 * scale], fill="#1d1d1b")

    draw.text((30 * scale, 24 * scale), title, fill="#1d1d1b", font=font(20))
    held = "Dots: held" if len(dots) else "Held side is out of view"
    note = f"Bend drawn {exaggerate:g}x. {held}. Arrow: load. An estimate, not a guarantee."
    draw.text((30 * scale, 54 * scale), note, fill="#6b6963", font=font(14))
    left, bar, base = 30 * scale, 320 * scale, (height - 50) * scale
    for x in range(bar):
        shade = tuple(colour(np.array(x / bar)).astype(int).tolist())
        draw.line([(left + x, base), (left + x, base + 12 * scale)], fill=shade)
    draw.text((left, base + 16 * scale), "0", fill="#6b6963", font=font(13))
    label = f"{top:.3g} MPa or more"
    draw.text((left + bar, base + 16 * scale), label, fill="#6b6963", font=font(13), anchor="ra")
    image.resize((width, height), Image.LANCZOS).save(path, optimize=True)


def run(request, triangles):
    limit = min(int(request.get("maxUnknowns", MAX_UNKNOWNS)), MAX_UNKNOWNS)
    fine = analyse(triangles, request, limit)
    material = request["material"]
    top, at = peak(fine, fine["mises"])
    if top <= 0:
        raise Refusal("held", "The load reaches the held region without stressing the part.")

    # The same test with bigger bricks shows whether the peak has settled.
    try:
        rough = analyse(triangles, request, limit // 3)
        change = top / peak(rough, rough["mises"])[0] - 1
        coarse = {
            "cellMm": float(rough["grid"].size.max()),
            "peakChange": change,
            "bendChange": fine["bend"] / rough["bend"] - 1,
        }
    except Refusal:
        coarse = None

    factors = [(material["strength"] / top, "material", at, top)]
    if request.get("layers") and material.get("layerStrength"):
        across = fine["stress"][:, "xyz".index(request["layers"])]
        pull, where = peak(fine, across)
        if pull > 0:
            factors.append((material["layerStrength"] / pull, "layers", where, pull))
    factor, mode, weakest, _ = min(factors)

    grid = fine["grid"]
    result = {
        "ok": True,
        "maxBendMm": fine["bend"],
        "peakStressMpa": top,
        "peakAt": fine["points"][at].tolist(),
        "safetyFactor": factor,
        "failsBy": mode,
        "weakestAt": fine["points"][weakest].tolist(),
        "layerPullMpa": factors[1][3] if len(factors) > 1 else None,
        "cellMm": float(grid.size.max()),
        "unknowns": grid.unknowns,
        "iterations": fine["iterations"],
        "thinnestWallMm": fine["thin"],
        "wallIsCoarse": bool(
            fine["thin"] is not None and fine["thin"] < GOOD_WALL_CELLS * grid.size.max()
        ),
        "gapsFused": bool(fine["fused"]),
        "piecesLeftOut": fine["dropped"],
        "longestMm": float(np.ptp(triangles.reshape(-1, 3), axis=0).max()),
        "coarserRun": coarse,
    }
    return result, fine


def main():
    with open("request.json") as handle:
        request = json.load(handle)
    try:
        triangles = read_stl("part.stl")
        if len(triangles) == 0:
            raise Refusal("empty", "The part has no geometry to test.")
        if len(triangles) > MAX_TRIANGLES:
            raise Refusal(
                "too_complex",
                f"The part has {len(triangles)} triangles and the limit is {MAX_TRIANGLES}. Lower $fn or remove fine detail such as threads.",
            )
        result, fine = run(request, triangles)
        per_triangle = np.zeros(len(triangles), "<f4")
        np.maximum.at(per_triangle, fine["source"], fine["mises"].astype("<f4"))
        per_triangle.tofile("stress.f32")
        title = f"Peak {result['peakStressMpa']:.3g} MPa, bends {result['maxBendMm']:.2g} mm, safety factor {result['safetyFactor']:.2g}"
        picture(fine, np.array(request["load"]["force"], float), title, "stress.png")
    except Refusal as refusal:
        result = {"ok": False, "reason": refusal.reason, "message": str(refusal)}
    with open("result.json", "w") as handle:
        json.dump(result, handle)


if __name__ == "__main__":
    sys.exit(main())
