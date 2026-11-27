"""Deterministic random and adversarial geometry generators for Turf.js differential testing."""

from __future__ import annotations

import math
import random
from dataclasses import dataclass
from typing import Any

Position = list[float]
Ring = list[Position]
GeoJSONObj = dict[str, Any]


@dataclass(frozen=True)
class TaggedCase:
    """A labeled test payload with provenance tags for reporting and triage."""

    case_id: str
    category: str
    payload: dict[str, Any]
    tags: tuple[str, ...] = ()


def feature(geom: GeoJSONObj, properties: dict[str, Any] | None = None) -> GeoJSONObj:
    return {
        "type": "Feature",
        "properties": {} if properties is None else properties,
        "geometry": geom,
    }


def feature_collection(features: list[GeoJSONObj]) -> GeoJSONObj:
    return {"type": "FeatureCollection", "features": features}


def point_geom(lon: float, lat: float) -> GeoJSONObj:
    return {"type": "Point", "coordinates": [lon, lat]}


def multipoint_geom(coords: list[Position]) -> GeoJSONObj:
    return {"type": "MultiPoint", "coordinates": coords}


def linestring_geom(coords: list[Position]) -> GeoJSONObj:
    return {"type": "LineString", "coordinates": coords}


def multilinestring_geom(lines: list[list[Position]]) -> GeoJSONObj:
    return {"type": "MultiLineString", "coordinates": lines}


def polygon_geom(rings: list[Ring]) -> GeoJSONObj:
    return {"type": "Polygon", "coordinates": rings}


def multipolygon_geom(polys: list[list[Ring]]) -> GeoJSONObj:
    return {"type": "MultiPolygon", "coordinates": polys}


def geometry_collection(geoms: list[GeoJSONObj]) -> GeoJSONObj:
    return {"type": "GeometryCollection", "geometries": geoms}


def _close_ring(pts: list[Position]) -> Ring:
    if not pts:
        return []
    if pts[0][0] != pts[-1][0] or pts[0][1] != pts[-1][1]:
        return [*pts, [pts[0][0], pts[0][1]]]
    return pts


def _rect_ring(
    xmin: float, ymin: float, xmax: float, ymax: float, ccw: bool = True
) -> Ring:
    if ccw:
        return [
            [xmin, ymin],
            [xmax, ymin],
            [xmax, ymax],
            [xmin, ymax],
            [xmin, ymin],
        ]
    return [
        [xmin, ymin],
        [xmin, ymax],
        [xmax, ymax],
        [xmax, ymin],
        [xmin, ymin],
    ]


def _regular_ring(
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    n: int,
    phase: float = 0.0,
    ccw: bool = True,
) -> Ring:
    pts: list[Position] = []
    step = (2.0 * math.pi) / n
    for i in range(n):
        ang = phase + (i * step if ccw else -i * step)
        pts.append([cx + rx * math.cos(ang), cy + ry * math.sin(ang)])
    return _close_ring(pts)


def random_star_ring(
    rng: random.Random,
    cx: float,
    cy: float,
    r_min: float,
    r_max: float,
    n_vertices: int,
    ccw: bool = True,
) -> Ring:
    """Generate a guaranteed simple (OGC-valid) star-shaped ring via stratified angles."""
    step = (2.0 * math.pi) / n_vertices
    angles = [
        (i + rng.uniform(0.15, 0.85)) * step for i in range(n_vertices)
    ]
    if not ccw:
        angles.reverse()
    pts: list[Position] = []
    for ang in angles:
        rad = rng.uniform(r_min, r_max)
        pts.append([cx + rad * math.cos(ang), cy + rad * math.sin(ang)])
    return _close_ring(pts)


def random_concave_c_ring(
    cx: float, cy: float, size: float, notch_depth: float = 0.6
) -> Ring:
    """C-shaped concave polygon useful for exposing vertex-only containment bugs."""
    h = size / 2.0
    t = size * 0.2
    nx = cx + h - size * notch_depth
    return [
        [cx - h, cy - h],
        [cx + h, cy - h],
        [cx + h, cy - h + t],
        [nx, cy - h + t],
        [nx, cy + h - t],
        [cx + h, cy + h - t],
        [cx + h, cy + h],
        [cx - h, cy + h],
        [cx - h, cy - h],
    ]


# ---------------------------------------------------------------------------
# Targeted pairwise suites for boolean/overlay/spatial operators
# ---------------------------------------------------------------------------


def generate_overlay_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate polygon/multipolygon pairs for intersect, union, and difference."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    # Curated adversarial cases first
    outer = _rect_ring(0.0, 0.0, 4.0, 4.0, ccw=True)
    hole = _rect_ring(1.0, 1.0, 3.0, 3.0, ccw=False)
    curated: list[tuple[str, GeoJSONObj, GeoJSONObj, tuple[str, ...]]] = [
        (
            "holed_vs_hole_covering_square",
            polygon_geom([outer, hole]),
            polygon_geom([_rect_ring(0.5, 0.5, 3.5, 3.5, ccw=True)]),
            ("hole", "adversarial"),
        ),
        (
            "holed_vs_exact_hole_fill",
            polygon_geom([outer, hole]),
            polygon_geom([_rect_ring(1.0, 1.0, 3.0, 3.0, ccw=True)]),
            ("hole", "shared_edge"),
        ),
        (
            "shared_edge_adjacent",
            polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0, ccw=True)]),
            polygon_geom([_rect_ring(2.0, 0.0, 4.0, 2.0, ccw=True)]),
            ("touching_edge",),
        ),
        (
            "shared_vertex_only",
            polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0, ccw=True)]),
            polygon_geom([_rect_ring(2.0, 2.0, 4.0, 4.0, ccw=True)]),
            ("touching_vertex",),
        ),
        (
            "identical_polygons",
            polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0, ccw=True)]),
            polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0, ccw=True)]),
            ("identical",),
        ),
        (
            "identical_reversed_winding",
            polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0, ccw=True)]),
            polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0, ccw=False)]),
            ("winding",),
        ),
        (
            "tiny_scale_overlap_1e-6",
            polygon_geom([_rect_ring(10.0, 20.0, 10.0 + 1e-6, 20.0 + 1e-6, ccw=True)]),
            polygon_geom(
                [_rect_ring(10.0 + 5e-7, 20.0 + 5e-7, 10.0 + 1.5e-6, 20.0 + 1.5e-6, ccw=True)]
            ),
            ("tiny_area",),
        ),
        (
            "sliver_cross",
            polygon_geom([[[0.0, 0.0], [1.0, 0.0], [0.5, 1e-7], [0.0, 0.0]]]),
            polygon_geom([[[0.4, -0.5], [0.6, -0.5], [0.6, 0.5], [0.4, 0.5], [0.4, -0.5]]]),
            ("sliver",),
        ),
        (
            "concave_c_interlock",
            polygon_geom([random_concave_c_ring(0.0, 0.0, 4.0, 0.65)]),
            polygon_geom([_rect_ring(0.2, -1.5, 2.5, 1.5, ccw=True)]),
            ("concave",),
        ),
        (
            "hole_touching_outer_vs_overlap",
            polygon_geom(
                [
                    outer,
                    [[2.0, 0.0], [1.0, 1.5], [3.0, 1.5], [2.0, 0.0]],
                ]
            ),
            polygon_geom([_rect_ring(1.5, 0.0, 3.5, 2.5, ccw=True)]),
            ("hole_touches_outer",),
        ),
        (
            "adjacent_holes_vs_bridge",
            polygon_geom(
                [
                    outer,
                    [[0.5, 1.0], [0.5, 3.0], [2.0, 2.0], [0.5, 1.0]],
                    [[3.5, 3.0], [3.5, 1.0], [2.0, 2.0], [3.5, 3.0]],
                ]
            ),
            polygon_geom([_rect_ring(1.0, 1.0, 3.0, 3.0, ccw=True)]),
            ("adjacent_holes",),
        ),
        (
            "multipolygon_vs_multipolygon_holed",
            multipolygon_geom(
                [
                    [outer, hole],
                    [_rect_ring(5.0, 0.0, 8.0, 4.0, ccw=True)],
                ]
            ),
            multipolygon_geom(
                [
                    [_rect_ring(2.5, 1.5, 6.0, 3.5, ccw=True)],
                    [_rect_ring(-1.0, -1.0, 1.5, 1.5, ccw=True)],
                ]
            ),
            ("multipolygon", "hole"),
        ),
        (
            "collinear_dup_vertices_overlap",
            polygon_geom(
                [
                    [
                        [0.0, 0.0],
                        [0.0, 0.0],
                        [1.0, 0.0],
                        [2.0, 0.0],
                        [2.0, 2.0],
                        [0.0, 2.0],
                        [0.0, 0.0],
                    ]
                ]
            ),
            polygon_geom([_rect_ring(1.0, 0.0, 3.0, 1.5, ccw=True)]),
            ("degenerate_vertices",),
        ),
        (
            "bowtie_vs_square",
            polygon_geom(
                [[[0.0, 0.0], [2.0, 2.0], [2.0, 0.0], [0.0, 2.0], [0.0, 0.0]]]
            ),
            polygon_geom([_rect_ring(0.5, 0.0, 2.5, 2.0, ccw=True)]),
            ("self_intersecting", "invalid_input"),
        ),
    ]

    for idx, (cat, g1, g2, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"overlay_{idx:03d}_{cat}",
                category=cat,
                payload={"geom1": g1, "geom2": g2},
                tags=tags,
            )
        )

    # Randomized overlapping star/holed/multi polygons
    i = len(cases)
    while len(cases) < count:
        cx = rng.uniform(-160.0, 160.0)
        cy = rng.uniform(-70.0, 70.0)
        scale = rng.choice([0.001, 0.05, 1.0, 5.0])
        mode = rng.choice(["star_star", "holed_star", "multi_star", "grid_snapped"])
        if mode == "star_star":
            g1 = polygon_geom(
                [random_star_ring(rng, cx, cy, 0.4 * scale, 1.2 * scale, rng.randint(4, 10))]
            )
            g2 = polygon_geom(
                [
                    random_star_ring(
                        rng,
                        cx + rng.uniform(-0.8, 0.8) * scale,
                        cy + rng.uniform(-0.8, 0.8) * scale,
                        0.3 * scale,
                        1.1 * scale,
                        rng.randint(4, 10),
                    )
                ]
            )
            tags = ("random", "star")
        elif mode == "holed_star":
            g1 = polygon_geom(
                [
                    random_star_ring(rng, cx, cy, 1.0 * scale, 1.8 * scale, rng.randint(5, 9), ccw=True),
                    random_star_ring(rng, cx, cy, 0.2 * scale, 0.6 * scale, rng.randint(4, 7), ccw=False),
                ]
            )
            g2 = polygon_geom(
                [
                    random_star_ring(
                        rng,
                        cx + rng.uniform(-0.5, 0.5) * scale,
                        cy + rng.uniform(-0.5, 0.5) * scale,
                        0.4 * scale,
                        1.2 * scale,
                        rng.randint(4, 8),
                    )
                ]
            )
            tags = ("random", "hole")
        elif mode == "multi_star":
            g1 = multipolygon_geom(
                [
                    [random_star_ring(rng, cx - 0.8 * scale, cy, 0.3 * scale, 0.7 * scale, 6)],
                    [random_star_ring(rng, cx + 0.8 * scale, cy, 0.3 * scale, 0.7 * scale, 6)],
                ]
            )
            g2 = polygon_geom(
                [random_star_ring(rng, cx, cy, 0.5 * scale, 1.3 * scale, 7)]
            )
            tags = ("random", "multipolygon")
        else:
            # Snapped integer-grid polygons maximize shared edges / collinear vertices
            gx = rng.randint(-50, 50)
            gy = rng.randint(-40, 40)
            x1, y1 = gx, gy
            x2, y2 = gx + rng.randint(2, 6), gy + rng.randint(2, 6)
            dx, dy = rng.randint(-2, 4), rng.randint(-2, 4)
            g1 = polygon_geom([_rect_ring(float(x1), float(y1), float(x2), float(y2))])
            g2 = polygon_geom(
                [
                    _rect_ring(
                        float(x1 + dx),
                        float(y1 + dy),
                        float(x1 + dx + rng.randint(1, 5)),
                        float(y1 + dy + rng.randint(1, 5)),
                    )
                ]
            )
            tags = ("random", "grid_shared")
        cases.append(
            TaggedCase(
                case_id=f"overlay_{i:03d}_{mode}",
                category=mode,
                payload={"geom1": g1, "geom2": g2},
                tags=tags,
            )
        )
        i += 1
    return cases


def generate_pip_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate (point, polygon, ignoreBoundary) cases for booleanPointInPolygon."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    outer = _rect_ring(0.0, 0.0, 10.0, 10.0, ccw=True)
    hole = _rect_ring(3.0, 3.0, 7.0, 7.0, ccw=False)
    holed = polygon_geom([outer, hole])
    c_poly = polygon_geom([random_concave_c_ring(0.0, 0.0, 10.0, 0.6)])
    mp_overlap = multipolygon_geom(
        [
            [_rect_ring(0.0, 0.0, 4.0, 4.0, ccw=True)],
            [_rect_ring(2.0, 0.0, 6.0, 4.0, ccw=True)],
        ]
    )
    mp_touch = multipolygon_geom(
        [
            [_rect_ring(0.0, 0.0, 4.0, 4.0, ccw=True)],
            [_rect_ring(4.0, 0.0, 8.0, 4.0, ccw=True)],
        ]
    )

    curated: list[tuple[str, GeoJSONObj, GeoJSONObj, bool, tuple[str, ...]]] = [
        ("inside_holed_ring", point_geom(1.5, 5.0), holed, False, ("hole",)),
        ("inside_hole_void", point_geom(5.0, 5.0), holed, False, ("hole",)),
        ("on_outer_edge_incl", point_geom(0.0, 5.0), holed, False, ("boundary",)),
        ("on_outer_edge_excl", point_geom(0.0, 5.0), holed, True, ("boundary",)),
        ("on_outer_vertex_incl", point_geom(0.0, 0.0), holed, False, ("vertex",)),
        ("on_outer_vertex_excl", point_geom(0.0, 0.0), holed, True, ("vertex",)),
        ("on_hole_edge_incl", point_geom(3.0, 5.0), holed, False, ("hole", "boundary")),
        ("on_hole_edge_excl", point_geom(3.0, 5.0), holed, True, ("hole", "boundary")),
        ("on_hole_vertex_incl", point_geom(3.0, 3.0), holed, False, ("hole", "vertex")),
        ("on_hole_vertex_excl", point_geom(3.0, 3.0), holed, True, ("hole", "vertex")),
        ("ray_through_concave_vertex", point_geom(0.0, -3.0), c_poly, False, ("concave", "ray_vertex")),
        ("in_concave_notch", point_geom(3.0, 0.0), c_poly, False, ("concave",)),
        ("on_diagonal_edge", point_geom(0.5, 0.5), polygon_geom([[[0.0, 0.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]]]), False, ("diagonal",)),
        ("on_diagonal_edge_excl", point_geom(0.5, 0.5), polygon_geom([[[0.0, 0.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]]]), True, ("diagonal",)),
        ("tiny_poly_inside", point_geom(1e-7, 1e-7), polygon_geom([_rect_ring(0.0, 0.0, 1e-6, 1e-6)]), False, ("tiny_area",)),
        ("tiny_poly_outside_1e-12", point_geom(1e-6 + 1e-12, 5e-7), polygon_geom([_rect_ring(0.0, 0.0, 1e-6, 1e-6)]), False, ("tiny_area",)),
        ("mp_shared_boundary_excl", point_geom(4.0, 2.0), mp_touch, True, ("multipolygon", "shared_edge")),
        ("mp_overlapping_member_boundary_excl", point_geom(4.0, 2.0), mp_overlap, True, ("multipolygon", "overlap_invalid")),
        (
            "hole_touching_outer_at_point",
            point_geom(5.0, 0.0),
            polygon_geom([outer, [[5.0, 0.0], [4.0, 2.0], [6.0, 2.0], [5.0, 0.0]]]),
            False,
            ("hole_touches_outer",),
        ),
        (
            "sliver_midpoint",
            point_geom(0.5, 5e-8),
            polygon_geom([[[0.0, 0.0], [1.0, 0.0], [0.5, 1e-7], [0.0, 0.0]]]),
            True,
            ("sliver",),
        ),
    ]

    for idx, (cat, pt, poly, ign, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"pip_{idx:03d}_{cat}",
                category=cat,
                payload={"point": pt, "polygon": poly, "ignoreBoundary": ign},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx = rng.uniform(-120.0, 120.0)
        cy = rng.uniform(-60.0, 60.0)
        scale = rng.choice([1e-4, 0.1, 2.0])
        if rng.random() < 0.4:
            outer_r = random_star_ring(rng, cx, cy, 0.8 * scale, 1.5 * scale, rng.randint(5, 10), ccw=True)
            hole_r = random_star_ring(rng, cx, cy, 0.15 * scale, 0.45 * scale, rng.randint(4, 7), ccw=False)
            poly = polygon_geom([outer_r, hole_r])
            ring_for_probe = rng.choice([outer_r, hole_r])
        else:
            outer_r = random_star_ring(rng, cx, cy, 0.5 * scale, 1.5 * scale, rng.randint(4, 12), ccw=True)
            poly = polygon_geom([outer_r])
            ring_for_probe = outer_r

        probe_kind = rng.choice(["random_box", "vertex", "edge_midpoint", "near_edge"])
        if probe_kind == "vertex":
            v = rng.choice(ring_for_probe[:-1])
            pt = point_geom(v[0], v[1])
        elif probe_kind == "edge_midpoint":
            idx_e = rng.randrange(len(ring_for_probe) - 1)
            a, b = ring_for_probe[idx_e], ring_for_probe[idx_e + 1]
            pt = point_geom((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)
        elif probe_kind == "near_edge":
            idx_e = rng.randrange(len(ring_for_probe) - 1)
            a, b = ring_for_probe[idx_e], ring_for_probe[idx_e + 1]
            eps = rng.choice([-1e-9, 1e-9, -1e-6, 1e-6]) * scale
            pt = point_geom((a[0] + b[0]) / 2.0 + eps, (a[1] + b[1]) / 2.0 - eps)
        else:
            pt = point_geom(
                cx + rng.uniform(-1.6, 1.6) * scale,
                cy + rng.uniform(-1.6, 1.6) * scale,
            )

        ign = rng.choice([False, True])
        cases.append(
            TaggedCase(
                case_id=f"pip_{i:03d}_{probe_kind}",
                category=probe_kind,
                payload={"point": pt, "polygon": poly, "ignoreBoundary": ign},
                tags=("random", probe_kind),
            )
        )
        i += 1
    return cases


def generate_contains_within_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate geometry pairs (supported by booleanContains/booleanWithin) targeting OGC DE-9IM corner cases."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    outer = _rect_ring(0.0, 0.0, 10.0, 10.0, ccw=True)
    hole = _rect_ring(3.0, 3.0, 7.0, 7.0, ccw=False)
    holed = polygon_geom([outer, hole])
    c_poly = polygon_geom([random_concave_c_ring(0.0, 0.0, 10.0, 0.6)])

    curated: list[tuple[str, GeoJSONObj, GeoJSONObj, tuple[str, ...]]] = [
        # Poly with hole vs solid poly covering the hole (classic bug trap!)
        (
            "holed_poly_vs_solid_covering_hole",
            holed,
            polygon_geom([_rect_ring(2.0, 2.0, 8.0, 8.0, ccw=True)]),
            ("hole", "adversarial"),
        ),
        # Poly with hole vs identical poly with same hole
        (
            "holed_poly_vs_same_holed_poly",
            holed,
            polygon_geom([outer, hole]),
            ("hole", "identical"),
        ),
        # Poly with hole vs poly with smaller hole (inner covers part of outer's hole -> FALSE)
        (
            "holed_poly_vs_smaller_hole_poly",
            holed,
            polygon_geom([_rect_ring(1.0, 1.0, 9.0, 9.0, ccw=True), _rect_ring(4.0, 4.0, 6.0, 6.0, ccw=False)]),
            ("hole", "adversarial"),
        ),
        # Poly with hole vs poly with larger hole (strictly inside ring material -> TRUE)
        (
            "holed_poly_vs_larger_hole_poly",
            holed,
            polygon_geom([_rect_ring(1.0, 1.0, 9.0, 9.0, ccw=True), _rect_ring(2.5, 2.5, 7.5, 7.5, ccw=False)]),
            ("hole",),
        ),
        # Poly with hole vs solid poly inside the hole void (-> FALSE)
        (
            "holed_poly_vs_poly_in_hole",
            holed,
            polygon_geom([_rect_ring(4.0, 4.0, 6.0, 6.0, ccw=True)]),
            ("hole",),
        ),
        # Poly with hole vs line crossing the hole (-> FALSE)
        (
            "holed_poly_vs_line_crossing_hole",
            holed,
            linestring_geom([[1.0, 5.0], [9.0, 5.0]]),
            ("hole", "line"),
        ),
        # Concave C-poly vs polygon bridging the notch (-> FALSE)
        (
            "concave_c_vs_notch_bridging_poly",
            c_poly,
            polygon_geom([[[3.5, -4.5], [4.5, -4.5], [4.5, 4.5], [3.5, 4.5], [3.5, -4.5]]]),
            ("concave",),
        ),
        # Tiny notch (depth 5e-7) bridged by inner edge: all vertices on boundary, midpoint outside by 2.5e-7 (< 1e-6!)
        (
            "tiny_notch_midpoint_outside_tolerance_trap",
            polygon_geom(
                [
                    [
                        [0.0, 0.0],
                        [4e-6, 0.0],
                        [5e-6, 5e-7],
                        [6e-6, 0.0],
                        [1e-5, 0.0],
                        [1e-5, 1e-5],
                        [0.0, 1e-5],
                        [0.0, 0.0],
                    ]
                ]
            ),
            polygon_geom([_rect_ring(0.0, 0.0, 1e-5, 1e-5, ccw=True)]),
            ("tiny_area", "tolerance_trap", "adversarial"),
        ),
        # Polygon vs LineString lying strictly on boundary (-> FALSE under DE-9IM!)
        (
            "poly_vs_boundary_line",
            polygon_geom([outer]),
            linestring_geom([[0.0, 2.0], [0.0, 8.0]]),
            ("boundary", "line"),
        ),
        # Polygon vs LineString touching boundary then entering interior (-> TRUE)
        (
            "poly_vs_boundary_then_interior_line",
            polygon_geom([outer]),
            linestring_geom([[0.0, 2.0], [0.0, 5.0], [5.0, 5.0]]),
            ("boundary", "line"),
        ),
        # LineString vs LineString: shortcut chord across bent line (-> FALSE!)
        (
            "bent_line_vs_shortcut_chord",
            linestring_geom([[0.0, 0.0], [5.0, 0.0], [5.0, 5.0]]),
            linestring_geom([[1.0, 0.0], [5.0, 4.0]]),
            ("line_on_line", "adversarial"),
        ),
        # LineString vs LineString: exact sub-segment including bend (-> TRUE)
        (
            "bent_line_vs_valid_subpath",
            linestring_geom([[0.0, 0.0], [5.0, 0.0], [5.0, 5.0]]),
            linestring_geom([[1.0, 0.0], [5.0, 0.0], [5.0, 4.0]]),
            ("line_on_line",),
        ),
        # LineString vs LineString: closed ring line containing point at start/end vertex
        (
            "closed_line_vs_endpoint",
            linestring_geom([[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 0.0]]),
            point_geom(0.0, 0.0),
            ("closed_line", "de9im"),
        ),
        # Polygon vs MultiPoint: all on boundary (-> FALSE)
        (
            "poly_vs_all_boundary_multipoint",
            polygon_geom([outer]),
            multipoint_geom([[0.0, 0.0], [5.0, 0.0], [10.0, 5.0]]),
            ("boundary", "multipoint"),
        ),
        # Polygon vs MultiPoint: one interior, one boundary (-> TRUE)
        (
            "poly_vs_mixed_multipoint",
            polygon_geom([outer]),
            multipoint_geom([[0.0, 0.0], [5.0, 5.0]]),
            ("boundary", "multipoint"),
        ),
        # MultiPolygon (two touching at single vertex) vs LineString crossing vertex
        (
            "mp_vertex_touch_vs_crossing_line",
            multipolygon_geom(
                [
                    [_rect_ring(0.0, 0.0, 4.0, 4.0, ccw=True)],
                    [_rect_ring(4.0, 4.0, 8.0, 8.0, ccw=True)],
                ]
            ),
            linestring_geom([[2.0, 2.0], [4.0, 4.0], [6.0, 6.0]]),
            ("multipolygon", "vertex_bridge"),
        ),
        # MultiPolygon vs Polygon inside second component
        (
            "mp_vs_poly_in_second_component",
            multipolygon_geom(
                [
                    [_rect_ring(0.0, 0.0, 4.0, 4.0, ccw=True)],
                    [_rect_ring(6.0, 0.0, 10.0, 4.0, ccw=True)],
                ]
            ),
            polygon_geom([_rect_ring(7.0, 1.0, 9.0, 3.0, ccw=True)]),
            ("multipolygon",),
        ),
        # Polygon vs MultiPolygon where one piece is outside
        (
            "poly_vs_mp_partial",
            polygon_geom([outer]),
            multipolygon_geom(
                [
                    [_rect_ring(1.0, 1.0, 3.0, 3.0, ccw=True)],
                    [_rect_ring(8.0, 8.0, 12.0, 12.0, ccw=True)],
                ]
            ),
            ("multipolygon",),
        ),
        # Polygon vs Polygon sharing full edge but concave protrusion outside
        (
            "poly_vs_poly_with_shared_edge_and_notch",
            polygon_geom(
                [[[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [2.0, 2.0], [0.0, 4.0], [0.0, 0.0]]]
            ),
            polygon_geom([[[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 4.0], [0.0, 0.0]]]),
            ("concave", "shared_edge"),
        ),
        # Polygon vs Polygon with edge lying strictly along concave boundary but exterior midpoint
        (
            "poly_vs_poly_collinear_diagonal",
            polygon_geom([[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]]),
            polygon_geom([[[0.0, 0.0], [10.0, 0.0], [5.0, 5.0], [0.0, 0.0]]]),
            ("shared_edge",),
        ),
    ]

    for idx, (cat, g1, g2, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"contains_{idx:03d}_{cat}",
                category=cat,
                payload={"geom1": g1, "geom2": g2},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx = rng.uniform(-100.0, 100.0)
        cy = rng.uniform(-50.0, 50.0)
        scale = rng.choice([0.01, 1.0, 5.0])
        kind = rng.choice(["poly_poly", "poly_holed_poly", "poly_line", "poly_point", "line_line", "mp_poly"])

        if kind == "poly_poly":
            g1 = polygon_geom([random_star_ring(rng, cx, cy, 0.8 * scale, 1.5 * scale, rng.randint(5, 9))])
            r2 = rng.choice([0.4, 0.9, 1.3]) * scale
            g2 = polygon_geom(
                [
                    random_star_ring(
                        rng,
                        cx + rng.uniform(-0.3, 0.3) * scale,
                        cy + rng.uniform(-0.3, 0.3) * scale,
                        0.3 * r2,
                        r2,
                        rng.randint(4, 7),
                    )
                ]
            )
        elif kind == "poly_holed_poly":
            g1 = polygon_geom(
                [
                    random_star_ring(rng, cx, cy, 1.0 * scale, 1.8 * scale, 8, ccw=True),
                    random_star_ring(rng, cx, cy, 0.25 * scale, 0.55 * scale, 6, ccw=False),
                ]
            )
            g2 = polygon_geom(
                [
                    random_star_ring(
                        rng,
                        cx + rng.uniform(-0.4, 0.4) * scale,
                        cy + rng.uniform(-0.4, 0.4) * scale,
                        0.2 * scale,
                        0.9 * scale,
                        5,
                    )
                ]
            )
        elif kind == "poly_line":
            g1 = polygon_geom([random_star_ring(rng, cx, cy, 0.7 * scale, 1.4 * scale, 7)])
            pts = [
                [cx + rng.uniform(-1.0, 1.0) * scale, cy + rng.uniform(-1.0, 1.0) * scale]
                for _ in range(rng.randint(2, 5))
            ]
            g2 = linestring_geom(pts)
        elif kind == "poly_point":
            ring = random_star_ring(rng, cx, cy, 0.7 * scale, 1.4 * scale, 7)
            g1 = polygon_geom([ring])
            if rng.random() < 0.35:
                v = rng.choice(ring[:-1])
                g2 = point_geom(v[0], v[1])
            else:
                g2 = point_geom(cx + rng.uniform(-1.2, 1.2) * scale, cy + rng.uniform(-1.2, 1.2) * scale)
        elif kind == "line_line":
            base = [
                [cx + k * 0.5 * scale, cy + rng.uniform(-0.3, 0.3) * scale]
                for k in range(4)
            ]
            g1 = linestring_geom(base)
            if rng.random() < 0.5:
                # Sub-path along consecutive points
                t = rng.uniform(0.1, 0.9)
                p_start = [base[0][0] + t * (base[1][0] - base[0][0]), base[0][1] + t * (base[1][1] - base[0][1])]
                g2 = linestring_geom([p_start, base[1], base[2]])
            else:
                # Shortcut chord between non-adjacent vertices
                g2 = linestring_geom([base[0], base[2]])
        else:
            g1 = multipolygon_geom(
                [
                    [random_star_ring(rng, cx - 1.2 * scale, cy, 0.5 * scale, 0.9 * scale, 6)],
                    [random_star_ring(rng, cx + 1.2 * scale, cy, 0.5 * scale, 0.9 * scale, 6)],
                ]
            )
            g2 = polygon_geom(
                [random_star_ring(rng, cx + 1.2 * scale, cy, 0.2 * scale, 0.6 * scale, 5)]
            )

        cases.append(
            TaggedCase(
                case_id=f"contains_{i:03d}_{kind}",
                category=kind,
                payload={"geom1": g1, "geom2": g2},
                tags=("random", kind),
            )
        )
        i += 1
    return cases


def generate_intersects_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate diverse geometry pairs for booleanIntersects."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    outer = _rect_ring(0.0, 0.0, 10.0, 10.0, ccw=True)
    hole = _rect_ring(3.0, 3.0, 7.0, 7.0, ccw=False)
    holed = polygon_geom([outer, hole])

    curated: list[tuple[str, GeoJSONObj, GeoJSONObj, tuple[str, ...]]] = [
        # Collinear line grazing polygon edge with BOTH endpoints outside (classic lineIntersect miss!)
        (
            "line_collinear_grazing_poly_edge",
            polygon_geom([_rect_ring(2.0, 0.0, 6.0, 4.0, ccw=True)]),
            linestring_geom([[0.0, 0.0], [8.0, 0.0]]),
            ("collinear", "adversarial"),
        ),
        # Collinear line partially overlapping polygon edge from outside
        (
            "line_collinear_partial_overlap_poly_edge",
            polygon_geom([_rect_ring(2.0, 0.0, 6.0, 4.0, ccw=True)]),
            linestring_geom([[0.0, 0.0], [4.0, 0.0]]),
            ("collinear",),
        ),
        # Two polygons with collinear grazing outer edges, no vertex of either on the other!
        (
            "poly_collinear_grazing_no_shared_vertex",
            polygon_geom([_rect_ring(0.0, 0.0, 10.0, 2.0, ccw=True)]),
            polygon_geom([_rect_ring(2.0, 2.0, 8.0, 5.0, ccw=True)]),
            ("collinear", "touching_edge"),
        ),
        # Small polygon completely inside a hole (-> FALSE!)
        (
            "poly_inside_hole_disjoint",
            holed,
            polygon_geom([_rect_ring(4.0, 4.0, 6.0, 6.0, ccw=True)]),
            ("hole",),
        ),
        # Line completely inside a hole (-> FALSE!)
        (
            "line_inside_hole_disjoint",
            holed,
            linestring_geom([[4.0, 4.0], [6.0, 6.0]]),
            ("hole", "line"),
        ),
        # Line touching hole boundary from inside hole (-> TRUE!)
        (
            "line_touching_hole_boundary_from_inside",
            holed,
            linestring_geom([[3.0, 5.0], [5.0, 5.0]]),
            ("hole", "boundary"),
        ),
        # Two collinear overlapping lines without sharing endpoints
        (
            "lines_collinear_partial_overlap",
            linestring_geom([[0.0, 0.0], [4.0, 4.0]]),
            linestring_geom([[2.0, 2.0], [6.0, 6.0]]),
            ("collinear", "line"),
        ),
        # Two diagonal collinear lines (floating point cross product test!)
        (
            "lines_diagonal_collinear_fp",
            linestring_geom([[0.1, 0.2], [0.7, 1.4]]),
            linestring_geom([[0.3, 0.6], [0.9, 1.8]]),
            ("collinear", "fp_precision"),
        ),
        # Point on diagonal line segment (fp cross product check)
        (
            "point_on_diagonal_line_fp",
            linestring_geom([[0.0, 0.0], [0.3, 0.9]]),
            point_geom(0.1, 0.3),
            ("fp_precision", "point_on_line"),
        ),
        # GeometryCollection vs Polygon
        (
            "gc_vs_polygon",
            geometry_collection([point_geom(20.0, 20.0), linestring_geom([[5.0, -1.0], [5.0, 2.0]])]),
            holed,
            ("geometry_collection",),
        ),
        # Two holed polygons where one's outer ring is inside the other's hole, vice versa? (actually nested holes)
        (
            "nested_poly_inside_hole_touching_hole_edge_collinear",
            holed,
            polygon_geom([_rect_ring(3.0, 4.0, 5.0, 6.0, ccw=True)]),
            ("hole", "collinear"),
        ),
        # Polygon vs Polygon: hole boundary intersects other's hole only? No, other's outer surrounds first!
        (
            "ring_around_ring_disjoint_check",
            polygon_geom([_rect_ring(0.0, 0.0, 10.0, 10.0, ccw=True), _rect_ring(2.0, 2.0, 8.0, 8.0, ccw=False)]),
            polygon_geom([_rect_ring(3.0, 3.0, 7.0, 7.0, ccw=True), _rect_ring(4.0, 4.0, 6.0, 6.0, ccw=False)]),
            ("hole", "nested"),
        ),
    ]

    for idx, (cat, g1, g2, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"intersects_{idx:03d}_{cat}",
                category=cat,
                payload={"geom1": g1, "geom2": g2},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx = rng.uniform(-100.0, 100.0)
        cy = rng.uniform(-50.0, 50.0)
        scale = rng.choice([0.005, 0.5, 3.0])
        pair_kind = rng.choice(["poly_poly", "poly_line", "line_line", "poly_point", "mp_line"])
        if pair_kind == "poly_poly":
            g1 = polygon_geom([random_star_ring(rng, cx, cy, 0.4 * scale, 1.0 * scale, 6)])
            g2 = polygon_geom(
                [
                    random_star_ring(
                        rng,
                        cx + rng.uniform(-1.5, 1.5) * scale,
                        cy + rng.uniform(-1.5, 1.5) * scale,
                        0.4 * scale,
                        1.0 * scale,
                        6,
                    )
                ]
            )
        elif pair_kind == "poly_line":
            g1 = polygon_geom([random_star_ring(rng, cx, cy, 0.4 * scale, 1.0 * scale, 7)])
            g2 = linestring_geom(
                [
                    [cx + rng.uniform(-1.5, 1.5) * scale, cy + rng.uniform(-1.5, 1.5) * scale]
                    for _ in range(rng.randint(2, 5))
                ]
            )
        elif pair_kind == "line_line":
            g1 = linestring_geom(
                [
                    [cx + rng.uniform(-1.2, 1.2) * scale, cy + rng.uniform(-1.2, 1.2) * scale]
                    for _ in range(rng.randint(2, 5))
                ]
            )
            g2 = linestring_geom(
                [
                    [cx + rng.uniform(-1.2, 1.2) * scale, cy + rng.uniform(-1.2, 1.2) * scale]
                    for _ in range(rng.randint(2, 5))
                ]
            )
        elif pair_kind == "poly_point":
            g1 = polygon_geom([random_star_ring(rng, cx, cy, 0.4 * scale, 1.0 * scale, 7)])
            g2 = point_geom(
                cx + rng.uniform(-1.3, 1.3) * scale,
                cy + rng.uniform(-1.3, 1.3) * scale,
            )
        else:
            g1 = multipolygon_geom(
                [
                    [random_star_ring(rng, cx - 1.0 * scale, cy, 0.3 * scale, 0.7 * scale, 5)],
                    [random_star_ring(rng, cx + 1.0 * scale, cy, 0.3 * scale, 0.7 * scale, 5)],
                ]
            )
            g2 = linestring_geom(
                [
                    [cx - 1.8 * scale, cy + rng.uniform(-1.0, 1.0) * scale],
                    [cx + 1.8 * scale, cy + rng.uniform(-1.0, 1.0) * scale],
                ]
            )
        cases.append(
            TaggedCase(
                case_id=f"intersects_{i:03d}_{pair_kind}",
                category=pair_kind,
                payload={"geom1": g1, "geom2": g2},
                tags=("random", pair_kind),
            )
        )
        i += 1
    return cases


def generate_simplify_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate LineString/Polygon/MultiPolygon/GeometryCollection cases for turf.simplify."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    curated: list[tuple[str, GeoJSONObj, float, bool, tuple[str, ...]]] = [
        (
            "noisy_circle_poly_hq",
            polygon_geom([_regular_ring(10.0, 20.0, 1.0, 1.0, 32)]),
            0.05,
            True,
            ("polygon",),
        ),
        (
            "noisy_circle_poly_large_tol",
            polygon_geom([_regular_ring(10.0, 20.0, 0.1, 0.1, 24)]),
            1.0,
            True,
            ("polygon", "oversimplify_guard"),
        ),
        (
            "holed_polygon_simplify",
            polygon_geom(
                [
                    _regular_ring(0.0, 0.0, 5.0, 5.0, 20, ccw=True),
                    _regular_ring(0.0, 0.0, 2.0, 2.0, 16, ccw=False),
                ]
            ),
            0.2,
            True,
            ("hole",),
        ),
        (
            "holed_polygon_hole_collapse_risk",
            polygon_geom(
                [
                    _regular_ring(0.0, 0.0, 5.0, 5.0, 20, ccw=True),
                    _regular_ring(0.0, 0.0, 4.9, 4.9, 20, ccw=False),
                ]
            ),
            0.5,
            True,
            ("hole", "topology_risk"),
        ),
        (
            "collinear_line_zero_tol",
            linestring_geom([[0.0, 0.0], [1.0, 0.0], [2.0, 0.0], [3.0, 0.0]]),
            0.0,
            True,
            ("collinear",),
        ),
        (
            "zigzag_line_hq",
            linestring_geom([[float(i), 0.05 if i % 2 else -0.05] for i in range(20)]),
            0.1,
            True,
            ("linestring",),
        ),
        (
            "zigzag_line_lq",
            linestring_geom([[float(i), 0.05 if i % 2 else -0.05] for i in range(20)]),
            0.1,
            False,
            ("linestring", "low_quality"),
        ),
        (
            "closed_linestring",
            linestring_geom([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]]),
            0.2,
            True,
            ("closed_line",),
        ),
        (
            "tiny_polygon_1e-6",
            polygon_geom([_regular_ring(1.0, 1.0, 1e-6, 1e-6, 16)]),
            1e-7,
            True,
            ("tiny_area",),
        ),
        (
            "sliver_polygon",
            polygon_geom([[[0.0, 0.0], [0.5, 1e-8], [1.0, 0.0], [0.5, 1e-7], [0.0, 0.0]]]),
            1e-4,
            True,
            ("sliver",),
        ),
        (
            "geometry_collection_mixed",
            geometry_collection(
                [
                    point_geom(0.0, 0.0),
                    linestring_geom([[float(i), math.sin(i * 0.5) * 0.1] for i in range(12)]),
                    polygon_geom([_regular_ring(5.0, 5.0, 2.0, 2.0, 16)]),
                ]
            ),
            0.15,
            True,
            ("geometry_collection",),
        ),
        (
            "duplicate_vertices_poly",
            polygon_geom(
                [
                    [
                        [0.0, 0.0],
                        [0.0, 0.0],
                        [1.0, 0.0],
                        [2.0, 0.0],
                        [2.0, 2.0],
                        [2.0, 2.0],
                        [0.0, 2.0],
                        [0.0, 0.0],
                    ]
                ]
            ),
            0.01,
            True,
            ("duplicate_vertices",),
        ),
    ]

    for idx, (cat, geom, tol, hq, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"simplify_{idx:03d}_{cat}",
                category=cat,
                payload={"geom": geom, "tolerance": tol, "highQuality": hq},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx = rng.uniform(-100.0, 100.0)
        cy = rng.uniform(-50.0, 50.0)
        scale = rng.choice([0.01, 0.5, 2.0])
        kind = rng.choice(["linestring", "polygon", "multipolygon"])
        hq = rng.choice([True, False])
        tol = scale * rng.choice([0.01, 0.05, 0.2, 0.8])
        if kind == "linestring":
            n = rng.randint(5, 25)
            coords: list[Position] = []
            x, y = cx, cy
            for _ in range(n):
                x += rng.uniform(0.05, 0.3) * scale
                y += rng.uniform(-0.25, 0.25) * scale
                coords.append([x, y])
            geom = linestring_geom(coords)
        elif kind == "polygon":
            geom = polygon_geom(
                [random_star_ring(rng, cx, cy, 0.6 * scale, 1.4 * scale, rng.randint(8, 24))]
            )
        else:
            geom = multipolygon_geom(
                [
                    [random_star_ring(rng, cx - 1.5 * scale, cy, 0.4 * scale, 0.9 * scale, 12)],
                    [random_star_ring(rng, cx + 1.5 * scale, cy, 0.4 * scale, 0.9 * scale, 12)],
                ]
            )
        cases.append(
            TaggedCase(
                case_id=f"simplify_{i:03d}_{kind}",
                category=kind,
                payload={"geom": geom, "tolerance": tol, "highQuality": hq},
                tags=("random", kind),
            )
        )
        i += 1
    return cases


def generate_convex_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate point clouds, collinear sets, duplicates, and polygons for turf.convex."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    curated: list[tuple[str, GeoJSONObj, tuple[str, ...]]] = [
        (
            "collinear_5_points",
            feature_collection([feature(point_geom(float(k), float(k))) for k in range(5)]),
            ("collinear", "degenerate"),
        ),
        (
            "collinear_horizontal",
            feature_collection([feature(point_geom(float(k) * 0.1, 5.0)) for k in range(6)]),
            ("collinear", "degenerate"),
        ),
        (
            "two_points_only",
            feature_collection([feature(point_geom(0.0, 0.0)), feature(point_geom(1.0, 1.0))]),
            ("too_few",),
        ),
        (
            "single_point",
            feature_collection([feature(point_geom(0.0, 0.0))]),
            ("too_few",),
        ),
        (
            "duplicate_points_triangle",
            feature_collection(
                [
                    feature(point_geom(0.0, 0.0)),
                    feature(point_geom(0.0, 0.0)),
                    feature(point_geom(2.0, 0.0)),
                    feature(point_geom(2.0, 0.0)),
                    feature(point_geom(1.0, 2.0)),
                    feature(point_geom(1.0, 1.0)),
                ]
            ),
            ("duplicates",),
        ),
        (
            "all_identical_5_points",
            feature_collection([feature(point_geom(3.0, 4.0)) for _ in range(5)]),
            ("duplicates", "degenerate"),
        ),
        (
            "tiny_triangle_1e-6",
            feature_collection(
                [
                    feature(point_geom(10.0, 20.0)),
                    feature(point_geom(10.0 + 1e-6, 20.0)),
                    feature(point_geom(10.0 + 5e-7, 20.0 + 1e-6)),
                ]
            ),
            ("tiny_area",),
        ),
        (
            "nearly_collinear_sliver",
            feature_collection(
                [
                    feature(point_geom(0.0, 0.0)),
                    feature(point_geom(1.0, 0.0)),
                    feature(point_geom(0.5, 1e-9)),
                    feature(point_geom(0.25, 0.0)),
                ]
            ),
            ("sliver",),
        ),
        (
            "bowtie_polygon_hull",
            feature(
                polygon_geom([[[0.0, 0.0], [2.0, 2.0], [2.0, 0.0], [0.0, 2.0], [0.0, 0.0]]])
            ),
            ("self_intersecting",),
        ),
        (
            "concave_c_polygon_hull",
            feature(polygon_geom([random_concave_c_ring(5.0, 5.0, 4.0, 0.7)])),
            ("concave",),
        ),
        (
            "geometry_collection_hull",
            feature(
                geometry_collection(
                    [
                        point_geom(0.0, 0.0),
                        linestring_geom([[1.0, 2.0], [3.0, 1.0]]),
                        polygon_geom([_rect_ring(-1.0, -1.0, 0.5, 0.5)]),
                    ]
                )
            ),
            ("geometry_collection",),
        ),
        (
            "grid_lattice_points",
            feature_collection(
                [
                    feature(point_geom(float(x), float(y)))
                    for x in range(4)
                    for y in range(4)
                ]
            ),
            ("collinear_hull_edges",),
        ),
    ]

    for idx, (cat, fc, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"convex_{idx:03d}_{cat}",
                category=cat,
                payload={"geojson": fc},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx = rng.uniform(-150.0, 150.0)
        cy = rng.uniform(-70.0, 70.0)
        scale = rng.choice([1e-4, 0.5, 5.0])
        n = rng.randint(3, 30)
        pts = [
            feature(
                point_geom(
                    cx + rng.uniform(-1.0, 1.0) * scale,
                    cy + rng.uniform(-1.0, 1.0) * scale,
                )
            )
            for _ in range(n)
        ]
        cases.append(
            TaggedCase(
                case_id=f"convex_{i:03d}_random_cloud",
                category="random_cloud",
                payload={"geojson": feature_collection(pts)},
                tags=("random",),
            )
        )
        i += 1
    return cases


def generate_buffer_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate geometries + radii (positive, zero, negative, poles, antimeridian) for turf.buffer."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    curated: list[tuple[str, GeoJSONObj, float, str, int, tuple[str, ...]]] = [
        ("point_10km", point_geom(10.0, 45.0), 10.0, "kilometers", 16, ("point",)),
        ("point_small_1m", point_geom(-73.98, 40.75), 1.0, "meters", 16, ("point", "small")),
        ("line_5km", linestring_geom([[0.0, 0.0], [0.5, 0.2], [1.0, 0.0]]), 5.0, "kilometers", 8, ("linestring",)),
        ("poly_positive_5km", polygon_geom([_rect_ring(10.0, 45.0, 10.5, 45.5)]), 5.0, "kilometers", 8, ("polygon",)),
        ("poly_negative_shrink", polygon_geom([_rect_ring(10.0, 45.0, 10.5, 45.5)]), -5.0, "kilometers", 8, ("polygon", "negative")),
        ("poly_negative_vanish", polygon_geom([_rect_ring(10.0, 45.0, 10.01, 45.01)]), -50.0, "kilometers", 8, ("polygon", "negative_vanish")),
        ("poly_zero_buffer_bowtie", polygon_geom([[[0.0, 0.0], [0.2, 0.2], [0.2, 0.0], [0.0, 0.2], [0.0, 0.0]]]), 0.0, "kilometers", 8, ("zero_buffer", "self_intersecting")),
        (
            "holed_poly_positive",
            polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0, ccw=True), _rect_ring(0.5, 0.5, 1.5, 1.5, ccw=False)]),
            10.0,
            "kilometers",
            8,
            ("hole",),
        ),
        ("point_near_north_pole", point_geom(0.0, 89.9), 50.0, "kilometers", 16, ("pole",)),
        ("point_at_north_pole", point_geom(0.0, 90.0), 100.0, "kilometers", 16, ("pole",)),
        ("point_near_antimeridian", point_geom(179.9, 10.0), 50.0, "kilometers", 16, ("antimeridian",)),
        ("large_radius_5000km", point_geom(0.0, 0.0), 5000.0, "kilometers", 16, ("large_radius",)),
        ("multipolygon_merge_buffer", multipolygon_geom([[_rect_ring(0.0, 0.0, 0.1, 0.1)], [_rect_ring(0.15, 0.0, 0.25, 0.1)]]), 10.0, "kilometers", 8, ("multipolygon",)),
        ("concave_c_negative", polygon_geom([random_concave_c_ring(10.0, 20.0, 1.0, 0.6)]), -5.0, "kilometers", 8, ("concave", "negative")),
    ]

    for idx, (cat, geom, rad, units, steps, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"buffer_{idx:03d}_{cat}",
                category=cat,
                payload={"geom": geom, "radius": rad, "units": units, "steps": steps},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx = rng.uniform(-150.0, 150.0)
        cy = rng.uniform(-65.0, 65.0)
        kind = rng.choice(["point", "linestring", "polygon"])
        steps = rng.choice([8, 16])
        if kind == "point":
            geom = point_geom(cx, cy)
            rad = rng.uniform(0.1, 200.0)
        elif kind == "linestring":
            geom = linestring_geom(
                [[cx + k * 0.1, cy + rng.uniform(-0.1, 0.1)] for k in range(rng.randint(2, 5))]
            )
            rad = rng.uniform(0.5, 50.0)
        else:
            geom = polygon_geom([random_star_ring(rng, cx, cy, 0.1, 0.4, rng.randint(4, 8))])
            rad = rng.choice([rng.uniform(0.5, 30.0), rng.uniform(-15.0, -0.5)])
        cases.append(
            TaggedCase(
                case_id=f"buffer_{i:03d}_{kind}",
                category=kind,
                payload={"geom": geom, "radius": rad, "units": "kilometers", "steps": steps},
                tags=("random", kind),
            )
        )
        i += 1
    return cases


# ---------------------------------------------------------------------------
# 7. Geodesic test suites (distance, bearing, destination, area)
# ---------------------------------------------------------------------------


def generate_geodesic_pair_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate point pairs for distance and bearing: antimeridian, poles, antipodal, long, short."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    curated: list[tuple[str, Position, Position, tuple[str, ...]]] = [
        ("identical_origin", [0.0, 0.0], [0.0, 0.0], ("zero_distance",)),
        ("identical_midlat", [121.4737, 31.2304], [121.4737, 31.2304], ("zero_distance",)),
        ("antimeridian_short_east", [179.9, 10.0], [-179.9, 10.0], ("antimeridian",)),
        ("antimeridian_short_west", [-179.95, -20.0], [179.95, -20.0], ("antimeridian",)),
        ("antimeridian_exact_180", [180.0, 0.0], [-180.0, 0.0], ("antimeridian", "zero_distance")),
        ("near_north_pole_pair", [10.0, 89.999], [170.0, 89.999], ("pole",)),
        ("exact_north_pole_start", [0.0, 90.0], [45.0, 89.0], ("pole",)),
        ("exact_north_pole_end", [45.0, 89.0], [120.0, 90.0], ("pole",)),
        ("exact_south_pole_pair", [-30.0, -89.999], [150.0, -89.999], ("pole",)),
        ("north_to_south_pole", [0.0, 90.0], [0.0, -90.0], ("pole", "antipodal")),
        ("antipodal_equator", [0.0, 0.0], [180.0, 0.0], ("antipodal",)),
        ("antipodal_midlat", [35.123456, 42.654321], [-144.876544, -42.654321], ("antipodal",)),
        ("near_antipodal_1e-7", [10.0, 20.0], [-170.0 + 1e-7, -20.0], ("near_antipodal",)),
        ("near_antipodal_1e-12", [10.0, 20.0], [-170.0 + 1e-12, -20.0], ("near_antipodal",)),
        ("very_long_17000km", [-74.006, 40.7128], [115.8605, -31.9505], ("long_distance",)),
        ("very_long_19500km", [-3.7038, 40.4168], [174.7762, -41.2865], ("long_distance",)),
        ("very_short_1cm", [10.0, 45.0], [10.0 + 1e-7, 45.0], ("short_distance",)),
        ("very_short_1mm", [10.0, 45.0], [10.0 + 1e-8, 45.0 + 1e-8], ("short_distance",)),
        ("very_short_1um", [10.0, 45.0], [10.0 + 1e-11, 45.0], ("short_distance",)),
        ("equator_90deg", [0.0, 0.0], [90.0, 0.0], ("equator",)),
        ("meridian_due_north", [25.0, -30.0], [25.0, 60.0], ("meridian",)),
        ("meridian_due_south", [25.0, 60.0], [25.0, -30.0], ("meridian",)),
    ]

    for idx, (cat, p1, p2, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"geopair_{idx:03d}_{cat}",
                category=cat,
                payload={"from": point_geom(p1[0], p1[1]), "to": point_geom(p2[0], p2[1])},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        mode = rng.choice(["global", "short", "antimeridian", "polar", "long"])
        if mode == "short":
            lon1 = rng.uniform(-179.0, 179.0)
            lat1 = rng.uniform(-80.0, 80.0)
            d = rng.uniform(1e-9, 1e-5)
            lon2, lat2 = lon1 + d, lat1 + rng.uniform(-d, d)
        elif mode == "antimeridian":
            lat1 = rng.uniform(-70.0, 70.0)
            lat2 = lat1 + rng.uniform(-5.0, 5.0)
            lon1 = rng.uniform(175.0, 179.999)
            lon2 = rng.uniform(-179.999, -175.0)
        elif mode == "polar":
            sign = rng.choice([-1.0, 1.0])
            lon1 = rng.uniform(-180.0, 180.0)
            lon2 = rng.uniform(-180.0, 180.0)
            lat1 = sign * rng.uniform(89.0, 89.9999)
            lat2 = sign * rng.uniform(89.0, 89.9999)
        elif mode == "long":
            lon1 = rng.uniform(-180.0, 180.0)
            lat1 = rng.uniform(-60.0, 60.0)
            lon2 = ((lon1 + 180.0 + rng.uniform(-25.0, 25.0) + 180.0) % 360.0) - 180.0
            lat2 = -lat1 + rng.uniform(-20.0, 20.0)
            lat2 = max(-89.9, min(89.9, lat2))
        else:
            lon1 = rng.uniform(-180.0, 180.0)
            lat1 = rng.uniform(-85.0, 85.0)
            lon2 = rng.uniform(-180.0, 180.0)
            lat2 = rng.uniform(-85.0, 85.0)

        cases.append(
            TaggedCase(
                case_id=f"geopair_{i:03d}_{mode}",
                category=mode,
                payload={"from": point_geom(lon1, lat1), "to": point_geom(lon2, lat2)},
                tags=("random", mode),
            )
        )
        i += 1
    return cases


def generate_destination_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate (origin, distance_km, bearing_deg) cases for turf.destination."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    curated: list[tuple[str, Position, float, float, tuple[str, ...]]] = [
        ("zero_distance", [10.0, 20.0], 0.0, 45.0, ("zero_distance",)),
        ("cross_antimeridian_east", [179.0, 0.0], 500.0, 90.0, ("antimeridian",)),
        ("cross_antimeridian_west", [-179.0, 0.0], 500.0, -90.0, ("antimeridian",)),
        ("cross_north_pole", [0.0, 89.0], 500.0, 0.0, ("pole",)),
        ("land_on_north_pole", [0.0, 0.0], 10007.55729269896, 0.0, ("pole", "asin_clamp")),
        ("start_at_north_pole_south", [0.0, 90.0], 1000.0, 180.0, ("pole",)),
        ("start_at_north_pole_zero_dist", [0.0, 90.0], 0.0, 0.0, ("pole", "asin_clamp")),
        ("start_at_south_pole", [0.0, -90.0], 1000.0, 0.0, ("pole",)),
        ("half_circumference_antipode", [10.0, 20.0], 20015.11458539792, 45.0, ("antipodal", "long_distance")),
        ("over_half_circumference", [10.0, 20.0], 25000.0, 60.0, ("long_distance",)),
        ("very_short_0.5m", [10.0, 45.0], 0.0005, 123.4, ("short_distance",)),
        ("very_short_1mm", [10.0, 45.0], 1e-6, -45.0, ("short_distance",)),
        ("negative_distance", [10.0, 20.0], -100.0, 90.0, ("negative_distance",)),
        ("bearing_180", [0.0, 45.0], 500.0, 180.0, ("meridian",)),
        ("bearing_neg180", [0.0, 45.0], 500.0, -180.0, ("meridian",)),
    ]

    for idx, (cat, origin, dist_km, bear, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"dest_{idx:03d}_{cat}",
                category=cat,
                payload={
                    "origin": point_geom(origin[0], origin[1]),
                    "distance": dist_km,
                    "bearing": bear,
                    "units": "kilometers",
                },
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        mode = rng.choice(["global", "short", "long", "antimeridian", "polar"])
        bear = rng.uniform(-180.0, 180.0)
        if mode == "short":
            lon, lat = rng.uniform(-180.0, 180.0), rng.uniform(-80.0, 80.0)
            dist_km = rng.uniform(1e-6, 1e-3)
        elif mode == "long":
            lon, lat = rng.uniform(-180.0, 180.0), rng.uniform(-70.0, 70.0)
            dist_km = rng.uniform(15000.0, 20000.0)
        elif mode == "antimeridian":
            lon = rng.choice([rng.uniform(176.0, 179.99), rng.uniform(-179.99, -176.0)])
            lat = rng.uniform(-60.0, 60.0)
            dist_km = rng.uniform(50.0, 1500.0)
            bear = rng.choice([rng.uniform(45.0, 135.0), rng.uniform(-135.0, -45.0)])
        elif mode == "polar":
            lon = rng.uniform(-180.0, 180.0)
            lat = rng.choice([-1.0, 1.0]) * rng.uniform(89.0, 89.999)
            dist_km = rng.uniform(1.0, 500.0)
        else:
            lon, lat = rng.uniform(-180.0, 180.0), rng.uniform(-85.0, 85.0)
            dist_km = rng.uniform(1.0, 12000.0)

        cases.append(
            TaggedCase(
                case_id=f"dest_{i:03d}_{mode}",
                category=mode,
                payload={
                    "origin": point_geom(lon, lat),
                    "distance": dist_km,
                    "bearing": bear,
                    "units": "kilometers",
                },
                tags=("random", mode),
            )
        )
        i += 1
    return cases


def generate_area_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate polygons (small, large, holed, polar, antimeridian, sliver, clockwise/ccw) for turf.area."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    curated: list[tuple[str, GeoJSONObj, tuple[str, ...]]] = [
        ("equator_1deg_square", polygon_geom([_rect_ring(0.0, 0.0, 1.0, 1.0, ccw=True)]), ("small",)),
        ("equator_1deg_square_cw", polygon_geom([_rect_ring(0.0, 0.0, 1.0, 1.0, ccw=False)]), ("winding",)),
        ("midlat_holed_square", polygon_geom([_rect_ring(10.0, 40.0, 12.0, 42.0, ccw=True), _rect_ring(10.5, 40.5, 11.5, 41.5, ccw=False)]), ("hole",)),
        ("high_lat_polar_strip", polygon_geom([_rect_ring(0.0, 88.0, 30.0, 89.99, ccw=True)]), ("pole",)),
        ("large_continental_quad", polygon_geom([_rect_ring(-40.0, 10.0, 40.0, 50.0, ccw=True)]), ("large_span",)),
        ("tiny_1e-6_square", polygon_geom([_rect_ring(10.0, 45.0, 10.0 + 1e-6, 45.0 + 1e-6, ccw=True)]), ("tiny_area",)),
        ("sliver_polygon", polygon_geom([[[0.0, 0.0], [1.0, 0.0], [0.5, 1e-7], [0.0, 0.0]]]), ("sliver",)),
        ("antimeridian_crossing_naive", polygon_geom([[[179.0, 0.0], [-179.0, 0.0], [-179.0, 1.0], [179.0, 1.0], [179.0, 0.0]]]), ("antimeridian",)),
        ("antimeridian_extended_lon", polygon_geom([[[179.0, 0.0], [181.0, 0.0], [181.0, 1.0], [179.0, 1.0], [179.0, 0.0]]]), ("antimeridian", "extended_lon")),
        ("hole_larger_than_outer_invalid", polygon_geom([_rect_ring(0.0, 0.0, 1.0, 1.0, ccw=True), _rect_ring(-1.0, -1.0, 2.0, 2.0, ccw=False)]), ("invalid_input", "hole")),
        ("multipolygon_two_hemispheres", multipolygon_geom([[_rect_ring(10.0, 10.0, 11.0, 11.0)], [_rect_ring(-50.0, -30.0, -48.0, -28.0)]]), ("multipolygon",)),
        ("collinear_zero_area", polygon_geom([[[0.0, 0.0], [1.0, 1.0], [2.0, 2.0], [0.0, 0.0]]]), ("degenerate",)),
        ("near_south_pole_triangle", polygon_geom([[[0.0, -89.9], [120.0, -89.9], [-120.0, -89.9], [0.0, -89.9]]]), ("pole", "antimeridian")),
        ("wide_lon_span_170deg", polygon_geom([[[-85.0, 0.0], [85.0, 0.0], [85.0, 20.0], [-85.0, 20.0], [-85.0, 0.0]]]), ("large_span",)),
    ]

    for idx, (cat, geom, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"area_{idx:03d}_{cat}",
                category=cat,
                payload={"geojson": feature(geom)},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        mode = rng.choice(["small_star", "medium_star", "holed", "polar", "large_quad"])
        if mode == "small_star":
            cx, cy = rng.uniform(-170.0, 170.0), rng.uniform(-75.0, 75.0)
            geom = polygon_geom([random_star_ring(rng, cx, cy, 0.005, 0.05, rng.randint(4, 10))])
        elif mode == "medium_star":
            cx, cy = rng.uniform(-160.0, 160.0), rng.uniform(-70.0, 70.0)
            geom = polygon_geom([random_star_ring(rng, cx, cy, 0.5, 3.0, rng.randint(4, 10))])
        elif mode == "holed":
            cx, cy = rng.uniform(-160.0, 160.0), rng.uniform(-70.0, 70.0)
            geom = polygon_geom(
                [
                    random_star_ring(rng, cx, cy, 1.0, 2.5, 8, ccw=True),
                    random_star_ring(rng, cx, cy, 0.2, 0.6, 6, ccw=False),
                ]
            )
        elif mode == "polar":
            cx = rng.uniform(-150.0, 150.0)
            sign = rng.choice([-1.0, 1.0])
            cy = sign * rng.uniform(80.0, 88.0)
            geom = polygon_geom([random_star_ring(rng, cx, cy, 0.2, 1.0, 6)])
        else:
            cx, cy = rng.uniform(-120.0, 120.0), rng.uniform(-50.0, 50.0)
            dx, dy = rng.uniform(5.0, 25.0), rng.uniform(5.0, 20.0)
            geom = polygon_geom([_rect_ring(cx, cy, cx + dx, cy + dy)])

        cases.append(
            TaggedCase(
                case_id=f"area_{i:03d}_{mode}",
                category=mode,
                payload={"geojson": feature(geom)},
                tags=("random", mode),
            )
        )
        i += 1
    return cases


# ---------------------------------------------------------------------------
# 8. Robustness probes (malformed / empty / NaN / unclosed / duplicate)
# ---------------------------------------------------------------------------


def generate_robustness_cases() -> list[TaggedCase]:
    """Generate malformed, empty, duplicate, unclosed, and NaN/Inf inputs across operators."""
    nan = float("nan")
    inf = float("inf")

    empty_poly = polygon_geom([])
    empty_ring_poly = polygon_geom([[]])
    two_pt_poly = polygon_geom([[[0.0, 0.0], [1.0, 1.0]]])
    unclosed_poly = polygon_geom([[[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]]])
    dup_poly = polygon_geom([[[0.0, 0.0], [0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]])
    nan_poly = polygon_geom([[[0.0, 0.0], [nan, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]])
    inf_poly = polygon_geom([[[0.0, 0.0], [inf, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]])
    valid_poly = polygon_geom([_rect_ring(0.0, 0.0, 3.0, 3.0)])
    nan_pt = point_geom(nan, 10.0)
    inf_pt = point_geom(10.0, inf)
    empty_line = linestring_geom([])
    single_pt_line = linestring_geom([[1.0, 1.0]])
    dup_line = linestring_geom([[1.0, 1.0], [1.0, 1.0]])
    empty_fc = feature_collection([])
    empty_gc = geometry_collection([])

    probes: list[tuple[str, str, dict[str, Any], tuple[str, ...]]] = [
        ("distance_nan_pt", "distance", {"from": nan_pt, "to": point_geom(1.0, 1.0)}, ("nan",)),
        ("distance_inf_pt", "distance", {"from": inf_pt, "to": point_geom(1.0, 1.0)}, ("inf",)),
        ("bearing_nan_pt", "bearing", {"start": nan_pt, "end": point_geom(1.0, 1.0)}, ("nan",)),
        ("bearing_inf_pt", "bearing", {"start": inf_pt, "end": point_geom(1.0, 1.0)}, ("inf",)),
        ("destination_nan_dist", "destination", {"origin": point_geom(0.0, 0.0), "distance": nan, "bearing": 45.0}, ("nan",)),
        ("destination_inf_dist", "destination", {"origin": point_geom(0.0, 0.0), "distance": inf, "bearing": 45.0}, ("inf",)),
        ("destination_nan_origin", "destination", {"origin": nan_pt, "distance": 10.0, "bearing": 45.0}, ("nan",)),
        ("area_empty_poly", "area", {"geojson": feature(empty_poly)}, ("empty",)),
        ("area_empty_ring", "area", {"geojson": feature(empty_ring_poly)}, ("empty",)),
        ("area_unclosed_ring", "area", {"geojson": feature(unclosed_poly)}, ("unclosed",)),
        ("area_nan_poly", "area", {"geojson": feature(nan_poly)}, ("nan",)),
        ("area_empty_fc", "area", {"geojson": empty_fc}, ("empty",)),
        ("area_empty_gc", "area", {"geojson": feature(empty_gc)}, ("empty",)),
        ("pip_empty_poly", "booleanPointInPolygon", {"point": point_geom(1.0, 1.0), "polygon": empty_poly}, ("empty",)),
        ("pip_unclosed_poly", "booleanPointInPolygon", {"point": point_geom(1.0, 1.0), "polygon": unclosed_poly}, ("unclosed",)),
        ("pip_nan_point", "booleanPointInPolygon", {"point": nan_pt, "polygon": valid_poly}, ("nan",)),
        ("pip_nan_poly", "booleanPointInPolygon", {"point": point_geom(1.0, 1.0), "polygon": nan_poly}, ("nan",)),
        ("contains_unclosed_poly", "booleanContains", {"geom1": unclosed_poly, "geom2": point_geom(1.0, 1.0)}, ("unclosed",)),
        ("contains_empty_poly", "booleanContains", {"geom1": empty_poly, "geom2": point_geom(1.0, 1.0)}, ("empty",)),
        ("contains_nan_point", "booleanContains", {"geom1": valid_poly, "geom2": nan_pt}, ("nan",)),
        ("contains_dup_line", "booleanContains", {"geom1": dup_line, "geom2": point_geom(1.0, 1.0)}, ("duplicate",)),
        ("intersects_unclosed_poly", "booleanIntersects", {"geom1": unclosed_poly, "geom2": valid_poly}, ("unclosed",)),
        ("intersects_empty_line", "booleanIntersects", {"geom1": empty_line, "geom2": valid_poly}, ("empty",)),
        ("intersects_single_pt_line", "booleanIntersects", {"geom1": single_pt_line, "geom2": valid_poly}, ("degenerate",)),
        ("intersects_nan_poly", "booleanIntersects", {"geom1": nan_poly, "geom2": valid_poly}, ("nan",)),
        ("intersect_empty_poly", "intersect", {"geom1": empty_poly, "geom2": valid_poly}, ("empty",)),
        ("intersect_unclosed_poly", "intersect", {"geom1": unclosed_poly, "geom2": valid_poly}, ("unclosed",)),
        ("intersect_nan_poly", "intersect", {"geom1": nan_poly, "geom2": valid_poly}, ("nan",)),
        ("intersect_inf_poly", "intersect", {"geom1": inf_poly, "geom2": valid_poly}, ("inf",)),
        ("union_unclosed_poly", "union", {"geom1": unclosed_poly, "geom2": valid_poly}, ("unclosed",)),
        ("union_empty_ring", "union", {"geom1": empty_ring_poly, "geom2": valid_poly}, ("empty",)),
        ("difference_two_pt_poly", "difference", {"geom1": two_pt_poly, "geom2": valid_poly}, ("degenerate",)),
        ("simplify_empty_line", "simplify", {"geom": empty_line, "tolerance": 0.1, "highQuality": True}, ("empty",)),
        ("simplify_unclosed_poly", "simplify", {"geom": unclosed_poly, "tolerance": 0.1, "highQuality": True}, ("unclosed",)),
        ("simplify_nan_line", "simplify", {"geom": linestring_geom([[0.0, 0.0], [nan, 1.0], [2.0, 2.0]]), "tolerance": 0.1, "highQuality": True}, ("nan",)),
        ("simplify_dup_poly", "simplify", {"geom": dup_poly, "tolerance": 0.1, "highQuality": True}, ("duplicate",)),
        ("convex_empty_fc", "convex", {"geojson": empty_fc}, ("empty",)),
        ("convex_nan_points", "convex", {"geojson": feature_collection([feature(nan_pt), feature(point_geom(0.0, 0.0)), feature(point_geom(1.0, 0.0)), feature(point_geom(0.0, 1.0))])}, ("nan",)),
        ("buffer_empty_gc", "buffer", {"geom": empty_gc, "radius": 10.0, "units": "kilometers", "steps": 8}, ("empty",)),
        ("buffer_unclosed_poly", "buffer", {"geom": unclosed_poly, "radius": 10.0, "units": "kilometers", "steps": 8}, ("unclosed",)),
        ("buffer_nan_point", "buffer", {"geom": nan_pt, "radius": 10.0, "units": "kilometers", "steps": 8}, ("nan",)),
        ("buffer_nan_radius", "buffer", {"geom": point_geom(0.0, 0.0), "radius": nan, "units": "kilometers", "steps": 8}, ("nan",)),
    ]

    return [
        TaggedCase(
            case_id=f"robust_{idx:03d}_{name}",
            category=op,
            payload={"op": op, "args": args},
            tags=tags,
        )
        for idx, (name, op, args, tags) in enumerate(probes)
    ]
