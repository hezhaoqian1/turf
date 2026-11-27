"""Extended deterministic adversarial & random generators for round-2 Turf.js operators."""

from __future__ import annotations

import math
import random
from typing import Any

from generators import (
    GeoJSONObj,
    Position,
    TaggedCase,
    _close_ring,
    _rect_ring,
    _regular_ring,
    feature,
    feature_collection,
    geometry_collection,
    linestring_geom,
    multilinestring_geom,
    multipoint_geom,
    multipolygon_geom,
    point_geom,
    polygon_geom,
    random_concave_c_ring,
    random_star_ring,
)


# ---------------------------------------------------------------------------
# 1. lineIntersect (same-x endings, vertical lines, C-polygon, FC ignoreSelfIntersections)
# ---------------------------------------------------------------------------


def generate_line_intersect_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate adversarial line/polygon intersection cases for turf.lineIntersect."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    c_poly = polygon_geom([random_concave_c_ring(0.0, 0.0, 6.0, 0.65)])

    curated: list[tuple[str, GeoJSONObj, GeoJSONObj, bool, tuple[str, ...]]] = [
        # Multiple segments ending at identical x=2.0 crossed by a vertical line at x=2.0 or slanted line
        (
            "same_x_multi_segment_endings",
            multilinestring_geom(
                [
                    [[0.0, 0.0], [2.0, 1.0]],
                    [[0.0, 2.0], [2.0, 1.5]],
                    [[0.0, 4.0], [2.0, 3.0]],
                    [[0.0, -1.0], [2.0, 2.0]],
                ]
            ),
            linestring_geom([[1.0, -2.0], [1.0, 5.0]]),
            True,
            ("same_x", "adversarial"),
        ),
        (
            "same_x_endings_hit_by_slanted_sweep",
            multilinestring_geom(
                [
                    [[0.0, 0.0], [3.0, 0.5]],
                    [[0.0, 3.0], [3.0, 1.5]],
                    [[0.0, 6.0], [3.0, 2.5]],
                    [[0.0, -2.0], [3.0, 3.5]],
                ]
            ),
            linestring_geom([[1.5, -3.0], [2.5, 5.0]]),
            True,
            ("same_x", "adversarial"),
        ),
        (
            "same_x_right_endpoints_touch_vertical",
            multilinestring_geom(
                [
                    [[0.0, 0.0], [2.0, 0.0]],
                    [[0.0, 1.0], [2.0, 1.0]],
                    [[0.0, 2.0], [2.0, 2.0]],
                    [[0.0, 3.0], [2.0, 3.0]],
                ]
            ),
            linestring_geom([[2.0, -1.0], [2.0, 4.0]]),
            True,
            ("same_x", "vertical"),
        ),
        (
            "same_x_left_and_right_mix",
            multilinestring_geom(
                [
                    [[0.0, 0.0], [2.0, 2.0]],
                    [[2.0, 0.0], [4.0, 2.0]],
                    [[0.0, 2.0], [2.0, 0.0]],
                    [[2.0, 2.0], [4.0, 0.0]],
                ]
            ),
            linestring_geom([[0.5, 1.0], [3.5, 1.0]]),
            True,
            ("same_x", "adversarial"),
        ),
        # C-shaped concave polygon crossed horizontally & vertically (shares x across notch!)
        (
            "c_polygon_vertical_slice_through_arms",
            c_poly,
            linestring_geom([[1.5, -4.0], [1.5, 4.0]]),
            True,
            ("c_polygon", "vertical", "adversarial"),
        ),
        (
            "c_polygon_diagonal_through_notch",
            c_poly,
            linestring_geom([[-4.0, -2.5], [4.0, 2.5]]),
            True,
            ("c_polygon",),
        ),
        (
            "c_polygon_vs_overlapping_rect_same_x",
            c_poly,
            polygon_geom([_rect_ring(-0.9, -2.0, 3.0, 2.0)]),
            True,
            ("c_polygon", "same_x"),
        ),
        # FeatureCollection with ignoreSelfIntersections=True: internal crossing in line1 MUST NOT leak!
        (
            "fc_ignore_self_intersections_disjoint_inputs",
            feature_collection(
                [
                    feature(linestring_geom([[0.0, 0.0], [4.0, 4.0]])),
                    feature(linestring_geom([[0.0, 4.0], [4.0, 0.0]])),
                ]
            ),
            linestring_geom([[10.0, 0.0], [12.0, 4.0]]),
            True,
            ("fc_self_intersection", "adversarial"),
        ),
        (
            "fc_ignore_self_intersections_both_fcs",
            feature_collection(
                [
                    feature(linestring_geom([[0.0, 0.0], [4.0, 4.0]])),
                    feature(linestring_geom([[0.0, 4.0], [4.0, 0.0]])),
                ]
            ),
            feature_collection(
                [
                    feature(linestring_geom([[10.0, 0.0], [14.0, 4.0]])),
                    feature(linestring_geom([[10.0, 4.0], [14.0, 0.0]])),
                ]
            ),
            True,
            ("fc_self_intersection", "adversarial"),
        ),
        (
            "fc_ignore_self_intersections_with_cross_line",
            feature_collection(
                [
                    feature(linestring_geom([[0.0, 0.0], [4.0, 4.0]])),
                    feature(linestring_geom([[0.0, 4.0], [4.0, 0.0]])),
                ]
            ),
            linestring_geom([[3.0, -1.0], [3.0, 5.0]]),
            True,
            ("fc_self_intersection", "adversarial"),
        ),
        # MultiLineString with internal self-intersection vs disjoint line
        (
            "mls_self_intersect_ignore_true",
            multilinestring_geom(
                [
                    [[0.0, 0.0], [4.0, 4.0]],
                    [[0.0, 4.0], [4.0, 0.0]],
                ]
            ),
            linestring_geom([[10.0, 0.0], [10.0, 4.0]]),
            True,
            ("mls_self_intersection", "adversarial"),
        ),
        # Bowtie self-intersecting line vs crossing line with ignoreSelfIntersections=True
        (
            "self_intersecting_linestring_ignore_true",
            linestring_geom([[0.0, 0.0], [4.0, 4.0], [4.0, 0.0], [0.0, 4.0]]),
            linestring_geom([[10.0, 0.0], [12.0, 2.0]]),
            True,
            ("self_intersection",),
        ),
        # Multi-way concurrent intersection at single point (duplicate suppression)
        (
            "concurrent_star_center",
            multilinestring_geom(
                [
                    [[-2.0, 0.0], [2.0, 0.0]],
                    [[-2.0, -2.0], [2.0, 2.0]],
                ]
            ),
            multilinestring_geom(
                [
                    [[0.0, -2.0], [0.0, 2.0]],
                    [[-2.0, 2.0], [2.0, -2.0]],
                ]
            ),
            True,
            ("concurrent", "vertical"),
        ),
        # Holed polygon vs crossing line
        (
            "holed_poly_vs_crossing_line",
            polygon_geom([_rect_ring(0.0, 0.0, 6.0, 6.0, ccw=True), _rect_ring(2.0, 2.0, 4.0, 4.0, ccw=False)]),
            linestring_geom([[-1.0, 3.0], [7.0, 3.0]]),
            True,
            ("hole",),
        ),
        # Vertical edges crossing vertical line (no collinear overlap, T-touch)
        (
            "t_junction_vertical_horizontal",
            linestring_geom([[0.0, 2.0], [4.0, 2.0]]),
            linestring_geom([[2.0, 0.0], [2.0, 2.0]]),
            True,
            ("t_junction", "vertical"),
        ),
        # Polygon sharing exact vertical boundary segment? No, test slanted grid
        (
            "ladder_same_x_rungs",
            multilinestring_geom(
                [[[0.0, float(k)], [4.0, float(k) + 0.3]] for k in range(6)]
            ),
            multilinestring_geom(
                [[[float(x), -1.0], [float(x), 7.0]] for x in (0.0, 2.0, 4.0)]
            ),
            True,
            ("same_x", "vertical", "grid"),
        ),
    ]

    for idx, (cat, l1, l2, ign, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"lineint_{idx:03d}_{cat}",
                category=cat,
                payload={"line1": l1, "line2": l2, "ignoreSelfIntersections": ign, "removeDuplicates": True},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx = rng.uniform(-50.0, 50.0)
        cy = rng.uniform(-40.0, 40.0)
        mode = rng.choice(["same_x_bundle", "poly_line", "line_line", "c_poly_line", "fc_pair", "grid_snapped"])
        if mode == "same_x_bundle":
            # Multiple segments sharing identical x endpoints
            x_shared = round(cx, 1)
            n_segs = rng.randint(3, 7)
            segs1 = [
                [
                    [x_shared - rng.uniform(1.0, 3.0), cy + rng.uniform(-3.0, 3.0)],
                    [x_shared, cy + rng.uniform(-3.0, 3.0)],
                ]
                for _ in range(n_segs)
            ]
            l1 = multilinestring_geom(segs1)
            if rng.random() < 0.5:
                x2 = x_shared - rng.uniform(0.1, 1.5)
                l2 = linestring_geom([[x2, cy - 4.0], [x2, cy + 4.0]])
            else:
                l2 = linestring_geom([[x_shared - 2.5, cy - 3.5], [x_shared + 0.5, cy + 3.5]])
        elif mode == "poly_line":
            l1 = polygon_geom([random_star_ring(rng, cx, cy, 1.0, 3.0, rng.randint(5, 10))])
            l2 = linestring_geom(
                [[cx + rng.uniform(-3.5, 3.5), cy + rng.uniform(-3.5, 3.5)] for _ in range(rng.randint(2, 6))]
            )
        elif mode == "c_poly_line":
            l1 = polygon_geom([random_concave_c_ring(cx, cy, rng.uniform(2.0, 6.0), rng.uniform(0.4, 0.75))])
            l2 = linestring_geom(
                [[cx + rng.uniform(-4.0, 4.0), cy + rng.uniform(-4.0, 4.0)] for _ in range(rng.randint(2, 5))]
            )
        elif mode == "fc_pair":
            l1 = feature_collection(
                [
                    feature(
                        linestring_geom(
                            [[cx + rng.uniform(-2.0, 2.0), cy + rng.uniform(-2.0, 2.0)] for _ in range(3)]
                        )
                    )
                    for _ in range(2)
                ]
            )
            l2 = linestring_geom(
                [[cx + rng.uniform(-2.0, 2.0), cy + rng.uniform(-2.0, 2.0)] for _ in range(3)]
            )
        elif mode == "grid_snapped":
            # Integer coordinates create lots of shared x, shared vertices, vertical & horizontal edges
            gx, gy = rng.randint(-20, 20), rng.randint(-20, 20)
            l1 = linestring_geom([[float(gx + rng.randint(0, 5)), float(gy + rng.randint(0, 5))] for _ in range(rng.randint(3, 6))])
            l2 = linestring_geom([[float(gx + rng.randint(0, 5)), float(gy + rng.randint(0, 5))] for _ in range(rng.randint(3, 6))])
        else:
            l1 = linestring_geom(
                [[cx + rng.uniform(-3.0, 3.0), cy + rng.uniform(-3.0, 3.0)] for _ in range(rng.randint(3, 7))]
            )
            l2 = linestring_geom(
                [[cx + rng.uniform(-3.0, 3.0), cy + rng.uniform(-3.0, 3.0)] for _ in range(rng.randint(3, 7))]
            )

        cases.append(
            TaggedCase(
                case_id=f"lineint_{i:03d}_{mode}",
                category=mode,
                payload={"line1": l1, "line2": l2, "ignoreSelfIntersections": True, "removeDuplicates": True},
                tags=("random", mode),
            )
        )
        i += 1
    return cases


# ---------------------------------------------------------------------------
# 2. booleanDisjoint
# ---------------------------------------------------------------------------


def generate_disjoint_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate pairs for turf.booleanDisjoint (complement of booleanIntersects)."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    outer = _rect_ring(0.0, 0.0, 10.0, 10.0, ccw=True)
    hole = _rect_ring(3.0, 3.0, 7.0, 7.0, ccw=False)
    holed = polygon_geom([outer, hole])

    curated: list[tuple[str, GeoJSONObj, GeoJSONObj, tuple[str, ...]]] = [
        ("poly_in_hole_disjoint", holed, polygon_geom([_rect_ring(4.0, 4.0, 6.0, 6.0)]), ("hole",)),
        ("line_in_hole_disjoint", holed, linestring_geom([[4.0, 4.0], [6.0, 6.0]]), ("hole",)),
        ("point_in_hole_disjoint", holed, point_geom(5.0, 5.0), ("hole",)),
        ("line_grazing_poly_edge_collinear", polygon_geom([_rect_ring(2.0, 0.0, 6.0, 4.0)]), linestring_geom([[0.0, 0.0], [8.0, 0.0]]), ("collinear",)),
        ("poly_touching_hole_vertex", holed, polygon_geom([_rect_ring(4.0, 4.0, 7.0, 7.0)]), ("hole", "touch")),
        ("sloped_collinear_lines_overlap", linestring_geom([[0.0, 0.0], [3.0, 6.0]]), linestring_geom([[1.0, 2.0], [4.0, 8.0]]), ("collinear",)),
        ("diagonal_point_on_line_fp", linestring_geom([[0.0, 0.0], [0.3, 0.9]]), point_geom(0.1, 0.3), ("fp_precision",)),
        ("two_adjacent_polys_shared_edge", polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0)]), polygon_geom([_rect_ring(2.0, 0.0, 4.0, 2.0)]), ("touch",)),
        ("mp_vs_line_hitting_second_member", multipolygon_geom([[_rect_ring(0.0, 0.0, 2.0, 2.0)], [_rect_ring(5.0, 0.0, 7.0, 2.0)]]), linestring_geom([[6.0, -1.0], [6.0, 3.0]]), ("multipolygon",)),
        ("ring_around_ring_disjoint", polygon_geom([_rect_ring(0.0, 0.0, 10.0, 10.0), _rect_ring(2.0, 2.0, 8.0, 8.0, ccw=False)]), polygon_geom([_rect_ring(3.0, 3.0, 7.0, 7.0), _rect_ring(4.0, 4.0, 6.0, 6.0, ccw=False)]), ("hole", "nested")),
    ]

    for idx, (cat, g1, g2, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"disjoint_{idx:03d}_{cat}",
                category=cat,
                payload={"geom1": g1, "geom2": g2},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx, cy = rng.uniform(-80.0, 80.0), rng.uniform(-50.0, 50.0)
        scale = rng.choice([0.01, 1.0, 4.0])
        kind = rng.choice(["poly_poly", "poly_line", "line_line", "poly_point", "holed_poly_poly"])
        if kind == "poly_poly":
            g1 = polygon_geom([random_star_ring(rng, cx, cy, 0.4 * scale, 1.0 * scale, 7)])
            g2 = polygon_geom([random_star_ring(rng, cx + rng.uniform(-2.0, 2.0) * scale, cy + rng.uniform(-2.0, 2.0) * scale, 0.4 * scale, 1.0 * scale, 6)])
        elif kind == "poly_line":
            g1 = polygon_geom([random_star_ring(rng, cx, cy, 0.5 * scale, 1.2 * scale, 7)])
            g2 = linestring_geom([[cx + rng.uniform(-2.0, 2.0) * scale, cy + rng.uniform(-2.0, 2.0) * scale] for _ in range(rng.randint(2, 5))])
        elif kind == "line_line":
            g1 = linestring_geom([[cx + rng.uniform(-1.5, 1.5) * scale, cy + rng.uniform(-1.5, 1.5) * scale] for _ in range(rng.randint(2, 5))])
            g2 = linestring_geom([[cx + rng.uniform(-1.5, 1.5) * scale, cy + rng.uniform(-1.5, 1.5) * scale] for _ in range(rng.randint(2, 5))])
        elif kind == "poly_point":
            g1 = polygon_geom([random_star_ring(rng, cx, cy, 0.5 * scale, 1.2 * scale, 7)])
            g2 = point_geom(cx + rng.uniform(-1.5, 1.5) * scale, cy + rng.uniform(-1.5, 1.5) * scale)
        else:
            g1 = polygon_geom([random_star_ring(rng, cx, cy, 1.2 * scale, 2.0 * scale, 8, ccw=True), random_star_ring(rng, cx, cy, 0.3 * scale, 0.6 * scale, 6, ccw=False)])
            g2 = polygon_geom([random_star_ring(rng, cx + rng.uniform(-0.3, 0.3) * scale, cy + rng.uniform(-0.3, 0.3) * scale, 0.05 * scale, 0.25 * scale, 5)])
        cases.append(
            TaggedCase(
                case_id=f"disjoint_{i:03d}_{kind}",
                category=kind,
                payload={"geom1": g1, "geom2": g2},
                tags=("random", kind),
            )
        )
        i += 1
    return cases


# ---------------------------------------------------------------------------
# 3. booleanTouches
# ---------------------------------------------------------------------------


def generate_touches_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate adversarial & random pairs for turf.booleanTouches (OGC DE-9IM)."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    outer = _rect_ring(0.0, 0.0, 10.0, 10.0, ccw=True)
    hole = _rect_ring(3.0, 3.0, 7.0, 7.0, ccw=False)
    holed = polygon_geom([outer, hole])
    mp2 = multipolygon_geom(
        [
            [_rect_ring(0.0, 0.0, 2.0, 2.0, ccw=True)],
            [_rect_ring(5.0, 0.0, 7.0, 2.0, ccw=True)],
        ]
    )

    curated: list[tuple[str, GeoJSONObj, GeoJSONObj, tuple[str, ...]]] = [
        # T-junction line touching interior of another line (-> TRUE in OGC!)
        (
            "line_t_junction_touches",
            linestring_geom([[0.0, 0.0], [4.0, 0.0]]),
            linestring_geom([[2.0, 0.0], [2.0, 3.0]]),
            ("t_junction", "adversarial"),
        ),
        # Line touching line at endpoint AND crossing internally elsewhere (-> FALSE!)
        (
            "line_endpoint_touch_and_interior_cross",
            linestring_geom([[0.0, 0.0], [4.0, 0.0], [2.0, 2.0]]),
            linestring_geom([[0.0, 0.0], [3.0, 2.0], [3.0, -1.0]]),
            ("crossing", "adversarial"),
        ),
        # Two polygons touching at edge (-> TRUE)
        (
            "poly_shared_edge_touch",
            polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0)]),
            polygon_geom([_rect_ring(2.0, 0.0, 4.0, 2.0)]),
            ("shared_edge",),
        ),
        # Two polygons overlapping (crossing edges, vertex shared on boundary -> FALSE!)
        (
            "poly_overlap_with_shared_vertex",
            polygon_geom([[[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 4.0], [0.0, 0.0]]]),
            polygon_geom([[[0.0, 0.0], [6.0, 1.0], [6.0, 3.0], [0.0, 0.0]]]),
            ("overlap", "adversarial"),
        ),
        # Crossed rectangles: NO vertex of poly1 inside poly2, only shared boundary vertex + interior cross (-> FALSE!)
        (
            "poly_cross_rectangles_no_vertex_inside",
            polygon_geom([_rect_ring(0.0, 1.0, 4.0, 3.0)]),
            polygon_geom([_rect_ring(1.0, 0.0, 3.0, 4.0)]),
            ("overlap", "adversarial"),
        ),
        # Polygon inside hole touching hole boundary (-> TRUE!)
        (
            "poly_in_hole_touching_hole_edge",
            holed,
            polygon_geom([_rect_ring(3.0, 4.0, 5.0, 6.0)]),
            ("hole", "adversarial"),
        ),
        # Point on hole boundary (-> TRUE!)
        (
            "point_on_hole_boundary",
            point_geom(3.0, 5.0),
            holed,
            ("hole",),
        ),
        # MultiPoint with one point on hole boundary (-> TRUE!)
        (
            "multipoint_on_hole_boundary",
            multipoint_geom([[3.0, 5.0], [5.0, 5.0]]),
            holed,
            ("hole", "adversarial"),
        ),
        # Line touching polygon at midpoint of edge (no line vertex on polygon boundary! -> TRUE!)
        (
            "line_grazes_poly_vertex_at_midpoint",
            linestring_geom([[-2.0, 0.0], [2.0, 0.0]]),
            polygon_geom([[[0.0, 0.0], [1.0, 2.0], [-1.0, 2.0], [0.0, 0.0]]]),
            ("midpoint_touch", "adversarial"),
        ),
        # Line passing straight through polygon with endpoints outside (-> FALSE!)
        (
            "line_through_poly_endpoints_on_boundary",
            linestring_geom([[0.0, 2.0], [4.0, 2.0]]),
            polygon_geom([_rect_ring(0.0, 0.0, 4.0, 4.0)]),
            ("crossing", "adversarial"),
        ),
        # MultiPolygon second component touched by Point (-> TRUE!)
        (
            "mp_second_component_touched_by_point",
            mp2,
            point_geom(5.0, 1.0),
            ("multipolygon", "adversarial"),
        ),
        # MultiPolygon second component touched by Polygon (-> TRUE!)
        (
            "mp_second_component_touched_by_poly",
            mp2,
            polygon_geom([_rect_ring(7.0, 0.0, 9.0, 2.0)]),
            ("multipolygon", "adversarial"),
        ),
        # MultiPolygon touched by MultiPolygon on second component (-> TRUE!)
        (
            "mp_vs_mp_second_component_touch",
            mp2,
            multipolygon_geom([[_rect_ring(7.0, 0.0, 9.0, 2.0)], [_rect_ring(12.0, 0.0, 14.0, 2.0)]]),
            ("multipolygon", "adversarial"),
        ),
        # MultiLineString vs MultiPoint with different array lengths (index bug trap!)
        (
            "mls_vs_multipoint_different_lengths",
            multilinestring_geom([[[0.0, 0.0], [2.0, 0.0]]]),
            multipoint_geom([[0.0, 0.0], [5.0, 5.0], [6.0, 6.0]]),
            ("multilinestring", "adversarial"),
        ),
        # MultiLineString vs Polygon (2-line MLS where line has >2 points -> index bug trap!)
        (
            "mls_vs_polygon_3_vertices",
            multilinestring_geom([[[0.0, 0.0], [1.0, 0.0], [2.0, 0.0]]]),
            polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0)]),
            ("multilinestring", "adversarial"),
        ),
        # Closed ring LineString touching Point at start/end vertex (-> FALSE! closed ring has no boundary!)
        (
            "closed_ring_line_vs_start_point",
            point_geom(0.0, 0.0),
            linestring_geom([[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 0.0]]),
            ("closed_line", "de9im"),
        ),
    ]

    for idx, (cat, g1, g2, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"touches_{idx:03d}_{cat}",
                category=cat,
                payload={"geom1": g1, "geom2": g2},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        gx, gy = float(rng.randint(-30, 30)), float(rng.randint(-20, 20))
        kind = rng.choice(["poly_poly", "poly_line", "poly_point", "line_line", "mp_poly", "mp_point"])
        if kind == "poly_poly":
            g1 = polygon_geom([_rect_ring(gx, gy, gx + 4.0, gy + 4.0)])
            dx = rng.choice([-4.0, -2.0, 0.0, 2.0, 4.0, 5.0])
            dy = rng.choice([-4.0, -2.0, 0.0, 2.0, 4.0, 5.0])
            g2 = polygon_geom([_rect_ring(gx + dx, gy + dy, gx + dx + 4.0, gy + dy + 4.0)])
        elif kind == "poly_line":
            g1 = polygon_geom([_rect_ring(gx, gy, gx + 4.0, gy + 4.0)])
            g2 = linestring_geom([[gx + rng.randint(-2, 6), gy + rng.randint(-2, 6)] for _ in range(rng.randint(2, 4))])
        elif kind == "poly_point":
            g1 = polygon_geom([_rect_ring(gx, gy, gx + 4.0, gy + 4.0)])
            g2 = point_geom(gx + rng.randint(-1, 5), gy + rng.randint(-1, 5))
        elif kind == "line_line":
            g1 = linestring_geom([[gx, gy], [gx + 4.0, gy], [gx + 4.0, gy + 4.0]])
            g2 = linestring_geom([[gx + rng.randint(0, 4), gy + rng.randint(-2, 4)], [gx + rng.randint(0, 6), gy + rng.randint(-2, 6)]])
        elif kind == "mp_poly":
            g1 = multipolygon_geom([[_rect_ring(gx, gy, gx + 2.0, gy + 2.0)], [_rect_ring(gx + 4.0, gy, gx + 6.0, gy + 2.0)]])
            dx = rng.choice([2.0, 3.0, 6.0, 7.0])
            g2 = polygon_geom([_rect_ring(gx + dx, gy, gx + dx + 2.0, gy + 2.0)])
        else:
            g1 = multipolygon_geom([[_rect_ring(gx, gy, gx + 2.0, gy + 2.0)], [_rect_ring(gx + 4.0, gy, gx + 6.0, gy + 2.0)]])
            g2 = point_geom(gx + rng.choice([0.0, 1.0, 2.0, 4.0, 5.0, 6.0]), gy + rng.choice([0.0, 1.0, 2.0]))
        cases.append(
            TaggedCase(
                case_id=f"touches_{i:03d}_{kind}",
                category=kind,
                payload={"geom1": g1, "geom2": g2},
                tags=("random", kind),
            )
        )
        i += 1
    return cases


# ---------------------------------------------------------------------------
# 4. booleanOverlap
# ---------------------------------------------------------------------------


def generate_overlap_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate same-dimension pairs for turf.booleanOverlap (OGC DE-9IM)."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    curated: list[tuple[str, GeoJSONObj, GeoJSONObj, tuple[str, ...]]] = [
        # Adjacent polygons sharing an edge -> FALSE (touches, NOT overlaps!)
        (
            "poly_adjacent_shared_edge_false",
            polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0)]),
            polygon_geom([_rect_ring(2.0, 0.0, 4.0, 2.0)]),
            ("touch_not_overlap", "adversarial"),
        ),
        # Adjacent polygons sharing a single vertex -> FALSE
        (
            "poly_adjacent_shared_vertex_false",
            polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0)]),
            polygon_geom([_rect_ring(2.0, 2.0, 4.0, 4.0)]),
            ("touch_not_overlap", "adversarial"),
        ),
        # Contained polygon sharing a corner/edge with container -> FALSE (contains, NOT overlaps!)
        (
            "poly_contained_sharing_edge_false",
            polygon_geom([_rect_ring(0.0, 0.0, 4.0, 4.0)]),
            polygon_geom([_rect_ring(0.0, 0.0, 2.0, 2.0)]),
            ("contains_not_overlap", "adversarial"),
        ),
        # Strictly contained polygon -> FALSE
        (
            "poly_strictly_contained_false",
            polygon_geom([_rect_ring(0.0, 0.0, 6.0, 6.0)]),
            polygon_geom([_rect_ring(1.0, 1.0, 4.0, 4.0)]),
            ("contains_not_overlap",),
        ),
        # Partially overlapping polygons -> TRUE
        (
            "poly_partial_overlap_true",
            polygon_geom([_rect_ring(0.0, 0.0, 4.0, 4.0)]),
            polygon_geom([_rect_ring(2.0, 2.0, 6.0, 6.0)]),
            ("overlap_true",),
        ),
        # Identical polygons with reversed winding / shifted start vertex -> FALSE!
        (
            "poly_identical_shifted_start_false",
            polygon_geom([[[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 4.0], [0.0, 0.0]]]),
            polygon_geom([[[4.0, 0.0], [4.0, 4.0], [0.0, 4.0], [0.0, 0.0], [4.0, 0.0]]]),
            ("equal_not_overlap", "adversarial"),
        ),
        # MultiPoint proper subset -> FALSE (contains, NOT overlaps!)
        (
            "multipoint_subset_false",
            multipoint_geom([[0.0, 0.0], [1.0, 1.0], [2.0, 2.0]]),
            multipoint_geom([[0.0, 0.0], [1.0, 1.0]]),
            ("subset_not_overlap", "adversarial"),
        ),
        # MultiPoint partial overlap -> TRUE
        (
            "multipoint_partial_overlap_true",
            multipoint_geom([[0.0, 0.0], [1.0, 1.0]]),
            multipoint_geom([[1.0, 1.0], [2.0, 2.0]]),
            ("overlap_true",),
        ),
        # LineString containing sub-line -> FALSE (contains, NOT overlaps!)
        (
            "line_contains_subline_false",
            linestring_geom([[0.0, 0.0], [6.0, 0.0]]),
            linestring_geom([[1.0, 0.0], [4.0, 0.0]]),
            ("contains_not_overlap", "adversarial"),
        ),
        # LineString crossing at a single point -> FALSE (0D intersection!)
        (
            "line_crossing_point_false",
            linestring_geom([[0.0, 0.0], [4.0, 4.0]]),
            linestring_geom([[0.0, 4.0], [4.0, 0.0]]),
            ("cross_not_overlap",),
        ),
        # LineString partial collinear overlap -> TRUE
        (
            "line_partial_collinear_true",
            linestring_geom([[0.0, 0.0], [4.0, 0.0]]),
            linestring_geom([[2.0, 0.0], [6.0, 0.0]]),
            ("overlap_true",),
        ),
        # Holed polygon vs solid polygon covering its hole -> TRUE
        (
            "holed_poly_vs_hole_covering_solid",
            polygon_geom([_rect_ring(0.0, 0.0, 10.0, 10.0), _rect_ring(3.0, 3.0, 7.0, 7.0, ccw=False)]),
            polygon_geom([_rect_ring(2.0, 2.0, 8.0, 8.0)]),
            ("hole",),
        ),
    ]

    for idx, (cat, g1, g2, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"overlap_{idx:03d}_{cat}",
                category=cat,
                payload={"geom1": g1, "geom2": g2},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        gx, gy = float(rng.randint(-30, 30)), float(rng.randint(-20, 20))
        kind = rng.choice(["poly_poly", "line_line", "multipoint_multipoint", "mp_poly"])
        if kind == "poly_poly":
            g1 = polygon_geom([_rect_ring(gx, gy, gx + 4.0, gy + 4.0)])
            dx = rng.choice([-4.0, -2.0, 0.0, 1.0, 2.0, 4.0, 5.0])
            dy = rng.choice([-4.0, -2.0, 0.0, 1.0, 2.0, 4.0, 5.0])
            w = rng.choice([2.0, 4.0, 6.0])
            g2 = polygon_geom([_rect_ring(gx + dx, gy + dy, gx + dx + w, gy + dy + w)])
        elif kind == "line_line":
            g1 = linestring_geom([[gx, gy], [gx + 4.0, gy]])
            x0 = gx + rng.choice([-2.0, 0.0, 1.0, 2.0, 4.0])
            x1 = x0 + rng.choice([2.0, 4.0, 6.0])
            y_off = rng.choice([0.0, 0.0, 1.0])
            g2 = linestring_geom([[x0, gy + y_off], [x1, gy]])
        elif kind == "multipoint_multipoint":
            pool = [[gx + float(k), gy] for k in range(5)]
            g1 = multipoint_geom(rng.sample(pool, rng.randint(2, 4)))
            g2 = multipoint_geom(rng.sample(pool, rng.randint(2, 4)))
        else:
            g1 = multipolygon_geom([[_rect_ring(gx, gy, gx + 2.0, gy + 2.0)], [_rect_ring(gx + 4.0, gy, gx + 6.0, gy + 2.0)]])
            g2 = polygon_geom([_rect_ring(gx + rng.choice([0.0, 1.0, 2.0, 3.0]), gy, gx + 5.0, gy + 2.0)])
        cases.append(
            TaggedCase(
                case_id=f"overlap_{i:03d}_{kind}",
                category=kind,
                payload={"geom1": g1, "geom2": g2},
                tags=("random", kind),
            )
        )
        i += 1
    return cases


# ---------------------------------------------------------------------------
# 5. booleanCrosses
# ---------------------------------------------------------------------------


def generate_crosses_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate pairs for turf.booleanCrosses (supported OGC combinations)."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    sq = polygon_geom([_rect_ring(0.0, 0.0, 4.0, 4.0)])
    holed = polygon_geom([_rect_ring(0.0, 0.0, 10.0, 10.0), _rect_ring(3.0, 3.0, 7.0, 7.0, ccw=False)])

    curated: list[tuple[str, GeoJSONObj, GeoJSONObj, tuple[str, ...]]] = [
        # Line touching polygon exterior vertex only (never enters interior -> FALSE!)
        (
            "line_grazes_poly_exterior_vertex_false",
            linestring_geom([[-2.0, 0.0], [2.0, -2.0]]),
            polygon_geom([[[0.0, 0.0], [2.0, 2.0], [-2.0, 2.0], [0.0, 0.0]]]),
            ("touch_not_cross", "adversarial"),
        ),
        # Line running along polygon boundary from outside to outside (never enters interior -> FALSE!)
        (
            "line_outside_touching_poly_edge_false",
            linestring_geom([[-2.0, 0.0], [0.0, 0.0], [0.0, 4.0], [-2.0, 4.0]]),
            sq,
            ("boundary_not_cross", "adversarial"),
        ),
        # Line completely inside polygon with endpoints on boundary (never enters exterior -> FALSE!)
        (
            "line_chord_inside_poly_false",
            linestring_geom([[0.0, 2.0], [4.0, 2.0]]),
            sq,
            ("within_not_cross", "adversarial"),
        ),
        # Line actually crossing polygon (both interior and exterior -> TRUE!)
        (
            "line_crosses_poly_true",
            linestring_geom([[-1.0, 2.0], [5.0, 2.0]]),
            sq,
            ("cross_true",),
        ),
        # Line crossing hole of holed polygon (interior of line in both poly interior & hole/exterior -> TRUE!)
        (
            "line_crosses_holed_poly_hole_true",
            linestring_geom([[1.0, 5.0], [9.0, 5.0]]),
            holed,
            ("hole",),
        ),
        # MultiPoint: one point on polygon BOUNDARY + one outside -> FALSE (boundary is not interior!)
        (
            "multipoint_boundary_and_outside_poly_false",
            multipoint_geom([[0.0, 2.0], [-2.0, 2.0]]),
            sq,
            ("boundary_not_interior", "adversarial"),
        ),
        # MultiPoint: one point strictly inside + one outside -> TRUE
        (
            "multipoint_inside_and_outside_poly_true",
            multipoint_geom([[2.0, 2.0], [-2.0, 2.0]]),
            sq,
            ("cross_true",),
        ),
        # MultiPoint: one in ring material + one inside hole -> TRUE
        (
            "multipoint_ring_and_hole_true",
            multipoint_geom([[1.5, 5.0], [5.0, 5.0]]),
            holed,
            ("hole",),
        ),
        # LineString vs LineString: crossing AND partially collinear (dim(inter)=1 -> FALSE in OGC!)
        (
            "lines_cross_and_collinear_overlap_false",
            linestring_geom([[0.0, 0.0], [2.0, 0.0], [4.0, 2.0]]),
            linestring_geom([[1.0, 0.0], [2.0, 0.0], [3.0, -1.0], [3.0, 3.0]]),
            ("collinear_not_cross", "adversarial"),
        ),
        # Closed LineString crossed at its start/end vertex -> TRUE (closed ring has no boundary!)
        (
            "closed_line_crossed_at_start_vertex_true",
            linestring_geom([[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 0.0]]),
            linestring_geom([[-1.0, 1.0], [1.0, -1.0]]),
            ("closed_line", "de9im"),
        ),
        # MultiPoint vs LineString: one on interior of line, one outside -> TRUE
        (
            "multipoint_crosses_line_true",
            multipoint_geom([[2.0, 0.0], [2.0, 2.0]]),
            linestring_geom([[0.0, 0.0], [4.0, 0.0]]),
            ("cross_true",),
        ),
        # MultiPoint vs LineString: one on endpoint (boundary) of line, one outside -> FALSE
        (
            "multipoint_endpoint_and_outside_line_false",
            multipoint_geom([[0.0, 0.0], [2.0, 2.0]]),
            linestring_geom([[0.0, 0.0], [4.0, 0.0]]),
            ("boundary_not_interior",),
        ),
    ]

    for idx, (cat, g1, g2, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"crosses_{idx:03d}_{cat}",
                category=cat,
                payload={"geom1": g1, "geom2": g2},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        gx, gy = float(rng.randint(-30, 30)), float(rng.randint(-20, 20))
        kind = rng.choice(["line_poly", "line_line", "mp_poly", "mp_line"])
        if kind == "line_poly":
            g1 = linestring_geom([[gx + rng.randint(-2, 6), gy + rng.randint(-2, 6)] for _ in range(rng.randint(2, 4))])
            g2 = polygon_geom([_rect_ring(gx, gy, gx + 4.0, gy + 4.0)])
        elif kind == "line_line":
            g1 = linestring_geom([[gx + rng.randint(-2, 5), gy + rng.randint(-2, 5)] for _ in range(rng.randint(2, 4))])
            g2 = linestring_geom([[gx + rng.randint(-2, 5), gy + rng.randint(-2, 5)] for _ in range(rng.randint(2, 4))])
        elif kind == "mp_poly":
            g1 = multipoint_geom([[gx + rng.randint(-1, 5), gy + rng.randint(-1, 5)] for _ in range(rng.randint(2, 4))])
            g2 = polygon_geom([_rect_ring(gx, gy, gx + 4.0, gy + 4.0)])
        else:
            g1 = multipoint_geom([[gx + rng.randint(0, 4), gy + rng.randint(-1, 1)] for _ in range(rng.randint(2, 4))])
            g2 = linestring_geom([[gx, gy], [gx + 4.0, gy]])
        cases.append(
            TaggedCase(
                case_id=f"crosses_{i:03d}_{kind}",
                category=kind,
                payload={"geom1": g1, "geom2": g2},
                tags=("random", kind),
            )
        )
        i += 1
    return cases


# ---------------------------------------------------------------------------
# 6. booleanValid
# ---------------------------------------------------------------------------


def generate_valid_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate valid and OGC-invalid geometries for turf.booleanValid."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    outer = _rect_ring(0.0, 0.0, 10.0, 10.0, ccw=True)
    curated: list[tuple[str, GeoJSONObj, tuple[str, ...]]] = [
        ("valid_square", polygon_geom([outer]), ("valid",)),
        ("valid_holed", polygon_geom([outer, _rect_ring(2.0, 2.0, 5.0, 5.0, ccw=False)]), ("valid", "hole")),
        ("valid_hole_touches_outer_vertex", polygon_geom([outer, [[5.0, 0.0], [4.0, 2.0], [6.0, 2.0], [5.0, 0.0]]]), ("valid", "hole_touch")),
        ("valid_adjacent_holes_vertex_touch", polygon_geom([outer, [[2.0, 2.0], [2.0, 6.0], [5.0, 4.0], [2.0, 2.0]], [[8.0, 6.0], [8.0, 2.0], [5.0, 4.0], [8.0, 6.0]]]), ("valid", "hole_touch")),
        ("valid_mp_vertex_touch", multipolygon_geom([[_rect_ring(0.0, 0.0, 2.0, 2.0)], [_rect_ring(2.0, 2.0, 4.0, 4.0)]]), ("valid", "multipolygon")),
        # Invalid: Bowtie self-intersecting polygon (edge-edge crossing, no vertex on another edge!)
        ("invalid_bowtie_edge_crossing", polygon_geom([[[0.0, 0.0], [4.0, 4.0], [4.0, 0.0], [0.0, 4.0], [0.0, 0.0]]]), ("invalid", "self_intersecting", "adversarial")),
        # Invalid: Pentagram self-intersecting polygon
        ("invalid_pentagram", polygon_geom([_close_ring([[2.0 * math.cos(math.pi / 2 + k * 4 * math.pi / 5), 2.0 * math.sin(math.pi / 2 + k * 4 * math.pi / 5)] for k in range(5)])]), ("invalid", "self_intersecting")),
        # Invalid: Hole completely outside outer ring!
        ("invalid_hole_outside_shell", polygon_geom([_rect_ring(0.0, 0.0, 4.0, 4.0), _rect_ring(6.0, 6.0, 8.0, 8.0, ccw=False)]), ("invalid", "hole_outside", "adversarial")),
        # Invalid: Hole strictly larger than shell (shell inside hole)
        ("invalid_hole_encloses_shell", polygon_geom([_rect_ring(2.0, 2.0, 4.0, 4.0), _rect_ring(0.0, 0.0, 6.0, 6.0, ccw=False)]), ("invalid", "hole_outside", "adversarial")),
        # Invalid: Two overlapping holes inside shell
        ("invalid_overlapping_holes", polygon_geom([outer, _rect_ring(2.0, 2.0, 6.0, 6.0, ccw=False), _rect_ring(4.0, 4.0, 8.0, 8.0, ccw=False)]), ("invalid", "hole_overlap", "adversarial")),
        # Invalid: Hole nested inside another hole
        ("invalid_nested_holes", polygon_geom([outer, _rect_ring(1.0, 1.0, 9.0, 9.0, ccw=False), _rect_ring(3.0, 3.0, 7.0, 7.0, ccw=False)]), ("invalid", "nested_holes", "adversarial")),
        # Invalid: Hole disconnects polygon interior (touches outer ring at 2 vertices)
        ("invalid_hole_splits_interior", polygon_geom([outer, [[5.0, 0.0], [2.0, 5.0], [5.0, 10.0], [8.0, 5.0], [5.0, 0.0]]]), ("invalid", "disconnected_interior", "adversarial")),
        # Invalid: Spike / folded edge
        ("invalid_spike_edge", polygon_geom([[[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [6.0, 4.0], [4.0, 4.0], [0.0, 4.0], [0.0, 0.0]]]), ("invalid", "spike")),
        # Invalid: MultiPolygon with two members sharing an entire edge
        ("invalid_mp_shared_edge", multipolygon_geom([[_rect_ring(0.0, 0.0, 2.0, 2.0)], [_rect_ring(2.0, 0.0, 4.0, 2.0)]]), ("invalid", "mp_shared_edge", "adversarial")),
        # Invalid: MultiPolygon with one member strictly nested inside another (no boundary crossing!)
        ("invalid_mp_nested_member", multipolygon_geom([[_rect_ring(0.0, 0.0, 6.0, 6.0)], [_rect_ring(1.0, 1.0, 4.0, 4.0)]]), ("invalid", "mp_nested", "adversarial")),
        # Invalid: MultiPolygon with overlapping members
        ("invalid_mp_overlapping_members", multipolygon_geom([[_rect_ring(0.0, 0.0, 4.0, 4.0)], [_rect_ring(2.0, 2.0, 6.0, 6.0)]]), ("invalid", "mp_overlap")),
        # Invalid: Unclosed polygon ring
        ("invalid_unclosed_ring", polygon_geom([[[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 4.0]]]), ("invalid", "unclosed")),
        # Invalid: Collinear 0-area ring
        ("invalid_collinear_ring", polygon_geom([[[0.0, 0.0], [1.0, 0.0], [2.0, 0.0], [0.0, 0.0]]]), ("invalid", "degenerate")),
        # Valid: GeometryCollection (non-nested)
        ("valid_gc", geometry_collection([point_geom(1.0, 1.0), linestring_geom([[0.0, 0.0], [2.0, 2.0]])]), ("valid", "gc")),
        # Nested GeometryCollection (RFC 7946 §3.1.8 discourages; Turf intentionally returns false)
        ("nested_gc_rfc7946", geometry_collection([geometry_collection([point_geom(1.0, 1.0)])]), ("nested_gc",)),
    ]

    for idx, (cat, geom, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"valid_{idx:03d}_{cat}",
                category=cat,
                payload={"geom": geom},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx, cy = rng.uniform(-50.0, 50.0), rng.uniform(-40.0, 40.0)
        kind = rng.choice(["valid_star", "valid_holed", "invalid_shuffled_ring", "invalid_hole_outside", "mp_random"])
        if kind == "valid_star":
            geom = polygon_geom([random_star_ring(rng, cx, cy, 0.8, 2.0, rng.randint(4, 9))])
        elif kind == "valid_holed":
            geom = polygon_geom([random_star_ring(rng, cx, cy, 1.5, 2.5, 8, ccw=True), random_star_ring(rng, cx, cy, 0.3, 0.7, 6, ccw=False)])
        elif kind == "invalid_shuffled_ring":
            # Randomly shuffle vertices of a star ring to frequently create edge crossings
            pts = random_star_ring(rng, cx, cy, 0.8, 2.0, rng.randint(5, 7))[:-1]
            rng.shuffle(pts)
            geom = polygon_geom([_close_ring(pts)])
        elif kind == "invalid_hole_outside":
            geom = polygon_geom([random_star_ring(rng, cx, cy, 0.8, 1.5, 6, ccw=True), random_star_ring(rng, cx + 3.0, cy, 0.3, 0.6, 5, ccw=False)])
        else:
            offset = rng.choice([0.0, 0.5, 1.2, 3.0])
            geom = multipolygon_geom([[_rect_ring(cx, cy, cx + 2.0, cy + 2.0)], [_rect_ring(cx + offset, cy + 0.5, cx + offset + 1.0, cy + 1.5)]])
        cases.append(
            TaggedCase(
                case_id=f"valid_{i:03d}_{kind}",
                category=kind,
                payload={"geom": geom},
                tags=("random", kind),
            )
        )
        i += 1
    return cases


# ---------------------------------------------------------------------------
# 7. kinks & 8. unkinkPolygon
# ---------------------------------------------------------------------------


def generate_kinks_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate simple and self-intersecting geometries for turf.kinks."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    curated: list[tuple[str, GeoJSONObj, tuple[str, ...]]] = [
        ("simple_square_no_kinks", polygon_geom([_rect_ring(0.0, 0.0, 4.0, 4.0)]), ("simple",)),
        ("simple_holed_no_kinks", polygon_geom([_rect_ring(0.0, 0.0, 6.0, 6.0), _rect_ring(2.0, 2.0, 4.0, 4.0, ccw=False)]), ("simple", "hole")),
        ("bowtie_1_kink", polygon_geom([[[0.0, 0.0], [4.0, 4.0], [4.0, 0.0], [0.0, 4.0], [0.0, 0.0]]]), ("bowtie",)),
        ("pentagram_5_kinks", polygon_geom([_close_ring([[2.0 * math.cos(math.pi / 2 + k * 4 * math.pi / 5), 2.0 * math.sin(math.pi / 2 + k * 4 * math.pi / 5)] for k in range(5)])]), ("pentagram",)),
        ("self_intersecting_line_1_kink", linestring_geom([[0.0, 0.0], [4.0, 4.0], [4.0, 0.0], [0.0, 4.0]]), ("linestring",)),
        # Hole crossing outer ring -> tests cross-ring loop bug (k = i skips k < i AND duplicates k >= i!)
        (
            "holed_poly_hole_crosses_outer",
            polygon_geom([_rect_ring(0.0, 0.0, 4.0, 4.0), _rect_ring(2.0, 1.0, 6.0, 3.0, ccw=False)]),
            ("cross_ring", "adversarial"),
        ),
        # MultiLineString where line2 segment 0 crosses line1 segment 3 (k < i miss!)
        (
            "mls_cross_segment_k_less_than_i",
            multilinestring_geom(
                [
                    [[0.0, 0.0], [1.0, 0.0], [2.0, 0.0], [3.0, 0.0], [3.0, 4.0]],
                    [[2.0, 2.0], [4.0, 2.0]],
                ]
            ),
            ("cross_ring", "adversarial"),
        ),
        # MultiPolygon with two overlapping members
        (
            "mp_two_overlapping_members",
            multipolygon_geom([[_rect_ring(0.0, 0.0, 4.0, 4.0)], [_rect_ring(2.0, 2.0, 6.0, 6.0)]]),
            ("multipolygon", "cross_ring", "adversarial"),
        ),
        # Simple LineString no kinks
        ("simple_line_no_kinks", linestring_geom([[0.0, 0.0], [2.0, 1.0], [4.0, 0.0], [6.0, 2.0]]), ("simple",)),
        # Closed LineString no kinks
        ("closed_line_no_kinks", linestring_geom([[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 0.0]]), ("simple", "closed_line")),
    ]

    for idx, (cat, geom, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"kinks_{idx:03d}_{cat}",
                category=cat,
                payload={"geom": feature(geom)},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx, cy = rng.uniform(-40.0, 40.0), rng.uniform(-30.0, 30.0)
        kind = rng.choice(["shuffled_poly", "random_line", "simple_poly", "mls_pair"])
        if kind == "shuffled_poly":
            pts = random_star_ring(rng, cx, cy, 0.5, 2.0, rng.randint(4, 8))[:-1]
            rng.shuffle(pts)
            geom = polygon_geom([_close_ring(pts)])
        elif kind == "random_line":
            geom = linestring_geom([[cx + rng.uniform(-2.0, 2.0), cy + rng.uniform(-2.0, 2.0)] for _ in range(rng.randint(4, 9))])
        elif kind == "simple_poly":
            geom = polygon_geom([random_star_ring(rng, cx, cy, 0.6, 2.0, rng.randint(5, 9))])
        else:
            geom = multilinestring_geom(
                [
                    [[cx + rng.uniform(-2.0, 2.0), cy + rng.uniform(-2.0, 2.0)] for _ in range(rng.randint(3, 5))],
                    [[cx + rng.uniform(-2.0, 2.0), cy + rng.uniform(-2.0, 2.0)] for _ in range(rng.randint(2, 4))],
                ]
            )
        cases.append(
            TaggedCase(
                case_id=f"kinks_{i:03d}_{kind}",
                category=kind,
                payload={"geom": feature(geom)},
                tags=("random", kind),
            )
        )
        i += 1
    return cases


def generate_unkink_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate self-intersecting and valid polygons for turf.unkinkPolygon."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    curated: list[tuple[str, GeoJSONObj, tuple[str, ...]]] = [
        ("valid_square", polygon_geom([_rect_ring(0.0, 0.0, 4.0, 4.0)]), ("valid",)),
        ("valid_holed_square", polygon_geom([_rect_ring(0.0, 0.0, 6.0, 6.0), _rect_ring(2.0, 2.0, 4.0, 4.0, ccw=False)]), ("valid", "hole")),
        ("bowtie_symmetric", polygon_geom([[[0.0, 0.0], [2.0, 2.0], [2.0, 0.0], [0.0, 2.0], [0.0, 0.0]]]), ("bowtie",)),
        ("bowtie_asymmetric", polygon_geom([[[0.0, 0.0], [4.0, 2.0], [4.0, 0.0], [0.0, 5.0], [0.0, 0.0]]]), ("bowtie",)),
        ("figure8_pinched_vertex", polygon_geom([[[0.0, 0.0], [2.0, 1.0], [4.0, 2.0], [4.0, 0.0], [2.0, 1.0], [0.0, 2.0], [0.0, 0.0]]]), ("figure8",)),
        ("pentagram_star", polygon_geom([_close_ring([[2.0 * math.cos(math.pi / 2 + k * 4 * math.pi / 5), 2.0 * math.sin(math.pi / 2 + k * 4 * math.pi / 5)] for k in range(5)])]), ("pentagram",)),
        ("double_twist_ribbon", polygon_geom([[[0.0, 0.0], [2.0, 2.0], [4.0, 0.0], [4.0, 2.0], [2.0, 0.0], [0.0, 2.0], [0.0, 0.0]]]), ("multi_kink",)),
        ("mp_mixed_bowtie_and_valid", multipolygon_geom([[[[0.0, 0.0], [2.0, 2.0], [2.0, 0.0], [0.0, 2.0], [0.0, 0.0]]], [_rect_ring(5.0, 0.0, 7.0, 2.0)]]), ("multipolygon",)),
        ("hole_crossing_outer_ring", polygon_geom([_rect_ring(0.0, 0.0, 4.0, 4.0), _rect_ring(2.0, 1.0, 6.0, 3.0, ccw=False)]), ("hole_kink", "adversarial")),
        ("bowtie_with_duplicate_vertex", polygon_geom([[[0.0, 0.0], [0.0, 0.0], [2.0, 2.0], [2.0, 0.0], [0.0, 2.0], [0.0, 0.0]]]), ("bowtie", "duplicate")),
    ]

    for idx, (cat, geom, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"unkink_{idx:03d}_{cat}",
                category=cat,
                payload={"geom": feature(geom)},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx, cy = rng.uniform(-40.0, 40.0), rng.uniform(-30.0, 30.0)
        kind = rng.choice(["shuffled_quad", "shuffled_hex", "valid_star"])
        if kind == "shuffled_quad":
            pts = random_star_ring(rng, cx, cy, 0.8, 2.0, 4)[:-1]
            # Swap 2 vertices to guarantee a bowtie self-intersection
            pts[1], pts[2] = pts[2], pts[1]
            geom = polygon_geom([_close_ring(pts)])
        elif kind == "shuffled_hex":
            pts = random_star_ring(rng, cx, cy, 0.8, 2.0, 6)[:-1]
            rng.shuffle(pts)
            geom = polygon_geom([_close_ring(pts)])
        else:
            geom = polygon_geom([random_star_ring(rng, cx, cy, 0.8, 2.0, rng.randint(4, 9))])
        cases.append(
            TaggedCase(
                case_id=f"unkink_{i:03d}_{kind}",
                category=kind,
                payload={"geom": feature(geom)},
                tags=("random", kind),
            )
        )
        i += 1
    return cases


# ---------------------------------------------------------------------------
# 9. cleanCoords
# ---------------------------------------------------------------------------


def generate_clean_coords_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate redundant-vertex, collinear, duplicate, and backtracking geometries for turf.cleanCoords."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    curated: list[tuple[str, GeoJSONObj, tuple[str, ...]]] = [
        ("line_collinear_dups", linestring_geom([[0.0, 0.0], [0.0, 0.0], [1.0, 0.0], [2.0, 0.0], [2.0, 0.0], [3.0, 0.0]]), ("collinear", "duplicate")),
        ("line_backtrack_3pts", linestring_geom([[0.0, 0.0], [2.0, 0.0], [0.0, 0.0]]), ("backtrack", "adversarial")),
        ("line_backtrack_4pts", linestring_geom([[0.0, 0.0], [2.0, 0.0], [1.0, 0.0], [3.0, 0.0]]), ("backtrack", "adversarial")),
        ("line_diagonal_collinear_fp", linestring_geom([[0.0, 0.0], [0.1, 0.2], [0.2, 0.4], [0.3, 0.6], [1.0, 0.0]]), ("collinear", "fp_precision")),
        # Polygon whose start/end vertex lies collinearly between second and second-to-last vertex (#2406)
        ("poly_collinear_start_end_vertex", polygon_geom([[[1.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0], [1.0, 0.0]]]), ("collinear_start",)),
        ("poly_many_dups_and_collinear", polygon_geom([[[0.0, 0.0], [0.0, 0.0], [1.0, 0.0], [2.0, 0.0], [2.0, 0.0], [2.0, 1.0], [2.0, 2.0], [0.0, 2.0], [0.0, 1.0], [0.0, 0.0]]]), ("collinear", "duplicate")),
        ("poly_holed_collinear", polygon_geom([[[0.0, 0.0], [5.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]], [[3.0, 3.0], [3.0, 5.0], [3.0, 7.0], [7.0, 7.0], [7.0, 3.0], [3.0, 3.0]]]), ("hole", "collinear")),
        ("multipoint_duplicates", multipoint_geom([[0.0, 0.0], [1.0, 1.0], [0.0, 0.0], [2.0, 2.0], [1.0, 1.0]]), ("multipoint", "duplicate")),
        ("multipoint_negative_zero_and_minus_key", multipoint_geom([[1.0, -2.0], [1.0, -2.0], [-1.0, 2.0]]), ("multipoint",)),
        ("poly_tiny_scale_1e-6", polygon_geom([[[10.0, 20.0], [10.0 + 5e-7, 20.0], [10.0 + 1e-6, 20.0], [10.0 + 1e-6, 20.0 + 1e-6], [10.0, 20.0 + 1e-6], [10.0, 20.0]]]), ("tiny_area",)),
        ("mls_redundant", multilinestring_geom([[[0.0, 0.0], [1.0, 0.0], [2.0, 0.0]], [[0.0, 1.0], [0.0, 1.0], [0.0, 2.0], [0.0, 3.0]]]), ("multilinestring",)),
        ("mp_redundant", multipolygon_geom([[[[0.0, 0.0], [1.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]], [_rect_ring(5.0, 0.0, 7.0, 2.0)]]), ("multipolygon",)),
        # Polygon where start/end is duplicated multiple times at start AND end
        ("poly_triple_start_vertex", polygon_geom([[[0.0, 0.0], [0.0, 0.0], [0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0], [0.0, 0.0]]]), ("duplicate", "adversarial")),
        # Nearly collinear polygon (bend by 1e-4 deg -> must NOT drop corner!)
        ("poly_slight_bend_preserve", polygon_geom([[[0.0, 0.0], [1.0, 1e-4], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]]), ("slight_bend",)),
    ]

    for idx, (cat, geom, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"clean_{idx:03d}_{cat}",
                category=cat,
                payload={"geom": feature(geom)},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx, cy = rng.uniform(-60.0, 60.0), rng.uniform(-40.0, 40.0)
        kind = rng.choice(["poly_subdivided", "line_subdivided", "mp_subdivided", "multipoint"])
        if kind == "poly_subdivided":
            base = random_star_ring(rng, cx, cy, 0.5, 2.0, rng.randint(4, 8))
            dense: list[Position] = []
            for k in range(len(base) - 1):
                a, b = base[k], base[k + 1]
                dense.append(a)
                if rng.random() < 0.4:
                    dense.append([a[0], a[1]])
                for t in (0.25, 0.5, 0.75):
                    if rng.random() < 0.5:
                        dense.append([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])])
            dense.append(base[-1])
            geom = polygon_geom([dense])
        elif kind == "line_subdivided":
            base = [[cx + rng.uniform(-2.0, 2.0), cy + rng.uniform(-2.0, 2.0)] for _ in range(rng.randint(3, 6))]
            dense = []
            for k in range(len(base) - 1):
                a, b = base[k], base[k + 1]
                dense.append(a)
                if rng.random() < 0.4:
                    dense.append([a[0], a[1]])
                if rng.random() < 0.6:
                    dense.append([(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0])
            dense.append(base[-1])
            geom = linestring_geom(dense)
        elif kind == "mp_subdivided":
            r1 = _rect_ring(cx, cy, cx + 2.0, cy + 2.0)
            r1_dense = [r1[0], [cx + 1.0, cy], r1[1], r1[1], r1[2], r1[3], r1[4]]
            r2 = _rect_ring(cx + 4.0, cy, cx + 6.0, cy + 2.0)
            geom = multipolygon_geom([[r1_dense], [r2]])
        else:
            pool = [[round(cx + rng.uniform(-1.0, 1.0), 2), round(cy + rng.uniform(-1.0, 1.0), 2)] for _ in range(4)]
            geom = multipoint_geom([rng.choice(pool) for _ in range(rng.randint(4, 10))])
        cases.append(
            TaggedCase(
                case_id=f"clean_{i:03d}_{kind}",
                category=kind,
                payload={"geom": feature(geom)},
                tags=("random", kind),
            )
        )
        i += 1
    return cases


# ---------------------------------------------------------------------------
# 10. pointToLineDistance & 11. pointToPolygonDistance
# ---------------------------------------------------------------------------


def generate_point_to_line_dist_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate (point, line, method) cases covering geodesic and planar modes."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    curated: list[tuple[str, GeoJSONObj, GeoJSONObj, str, tuple[str, ...]]] = [
        ("equator_perp_geodesic", point_geom(0.5, 1.0), linestring_geom([[0.0, 0.0], [1.0, 0.0]]), "geodesic", ("geodesic",)),
        ("equator_perp_planar", point_geom(0.5, 1.0), linestring_geom([[0.0, 0.0], [1.0, 0.0]]), "planar", ("planar",)),
        ("point_on_line_geodesic", point_geom(0.5, 0.0), linestring_geom([[0.0, 0.0], [1.0, 0.0]]), "geodesic", ("on_line",)),
        ("point_on_line_planar", point_geom(0.5, 0.0), linestring_geom([[0.0, 0.0], [1.0, 0.0]]), "planar", ("on_line",)),
        ("endpoint_closest_geodesic", point_geom(-1.0, 0.5), linestring_geom([[0.0, 0.0], [2.0, 0.0]]), "geodesic", ("endpoint",)),
        ("endpoint_closest_planar", point_geom(-1.0, 0.5), linestring_geom([[0.0, 0.0], [2.0, 0.0]]), "planar", ("endpoint",)),
        # High-latitude sloped segment in planar mode: lon/lat orthogonal projection != shortest rhumb distance!
        (
            "high_lat_sloped_planar_projection_trap",
            point_geom(10.0, 82.0),
            linestring_geom([[0.0, 80.0], [10.0, 81.0]]),
            "planar",
            ("high_lat", "planar", "adversarial"),
        ),
        (
            "high_lat_sloped_geodesic",
            point_geom(10.0, 82.0),
            linestring_geom([[0.0, 80.0], [10.0, 81.0]]),
            "geodesic",
            ("high_lat", "geodesic"),
        ),
        # Long great-circle arc at mid-latitude (geodesic arches poleward above constant-lat chord!)
        (
            "long_arc_midlat_geodesic",
            point_geom(0.0, 50.0),
            linestring_geom([[-30.0, 45.0], [30.0, 45.0]]),
            "geodesic",
            ("long_arc", "geodesic"),
        ),
        # Antimeridian crossing segment
        (
            "antimeridian_geodesic",
            point_geom(180.0, 1.0),
            linestring_geom([[179.0, 0.0], [-179.0, 0.0]]),
            "geodesic",
            ("antimeridian",),
        ),
        (
            "antimeridian_planar",
            point_geom(180.0, 1.0),
            linestring_geom([[179.0, 0.0], [-179.0, 0.0]]),
            "planar",
            ("antimeridian", "planar"),
        ),
        # Very short distance (<1 m)
        (
            "very_short_geodesic",
            point_geom(10.0, 45.0 + 1e-6),
            linestring_geom([[9.999, 45.0], [10.001, 45.0]]),
            "geodesic",
            ("short",),
        ),
        # Multi-segment polyline
        (
            "polyline_bend_geodesic",
            point_geom(2.0, 2.0),
            linestring_geom([[0.0, 0.0], [1.0, 3.0], [3.0, 3.0], [4.0, 0.0]]),
            "geodesic",
            ("polyline",),
        ),
        # Zero-length segment in polyline
        (
            "zero_length_segment_geodesic",
            point_geom(1.0, 1.0),
            linestring_geom([[0.0, 0.0], [0.0, 0.0]]),
            "geodesic",
            ("degenerate",),
        ),
        (
            "zero_length_segment_planar",
            point_geom(1.0, 1.0),
            linestring_geom([[0.0, 0.0], [0.0, 0.0]]),
            "planar",
            ("degenerate", "planar"),
        ),
    ]

    for idx, (cat, pt, line, method, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"pt2line_{idx:03d}_{cat}",
                category=cat,
                payload={"point": pt, "line": line, "method": method, "units": "kilometers"},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx = rng.uniform(-150.0, 150.0)
        cy = rng.uniform(-75.0, 75.0)
        scale = rng.choice([0.01, 0.5, 3.0])
        method = rng.choice(["geodesic", "planar"])
        coords = [[cx + k * 0.6 * scale, cy + rng.uniform(-0.8, 0.8) * scale] for k in range(rng.randint(2, 5))]
        pt = point_geom(cx + rng.uniform(-0.5, 2.5) * scale, cy + rng.uniform(-1.5, 1.5) * scale)
        cases.append(
            TaggedCase(
                case_id=f"pt2line_{i:03d}_{method}",
                category=method,
                payload={"point": pt, "line": linestring_geom(coords), "method": method, "units": "kilometers"},
                tags=("random", method),
            )
        )
        i += 1
    return cases


def generate_point_to_polygon_dist_cases(seed: int, count: int) -> list[TaggedCase]:
    """Generate (point, polygon/multipolygon, method) cases for turf.pointToPolygonDistance."""
    rng = random.Random(seed)
    cases: list[TaggedCase] = []

    sq = polygon_geom([_rect_ring(0.0, 0.0, 4.0, 4.0)])
    holed = polygon_geom([_rect_ring(0.0, 0.0, 10.0, 10.0), _rect_ring(3.0, 3.0, 7.0, 7.0, ccw=False)])
    island_in_lake = multipolygon_geom(
        [
            [_rect_ring(0.0, 0.0, 10.0, 10.0), _rect_ring(2.0, 2.0, 8.0, 8.0, ccw=False)],
            [_rect_ring(4.0, 4.0, 6.0, 6.0)],
        ]
    )

    curated: list[tuple[str, GeoJSONObj, GeoJSONObj, str, tuple[str, ...]]] = [
        ("inside_square_geodesic", point_geom(2.0, 2.0), sq, "geodesic", ("inside",)),
        ("inside_square_planar", point_geom(2.0, 2.0), sq, "planar", ("inside", "planar")),
        ("outside_square_geodesic", point_geom(6.0, 2.0), sq, "geodesic", ("outside",)),
        ("outside_square_planar", point_geom(6.0, 2.0), sq, "planar", ("outside", "planar")),
        ("on_outer_edge_geodesic", point_geom(0.0, 2.0), sq, "geodesic", ("boundary",)),
        ("on_outer_vertex_geodesic", point_geom(0.0, 0.0), sq, "geodesic", ("boundary",)),
        ("inside_hole_positive_geodesic", point_geom(5.0, 5.0), holed, "geodesic", ("hole",)),
        ("inside_ring_near_hole_negative", point_geom(2.6, 5.0), holed, "geodesic", ("hole", "inside")),
        ("inside_ring_near_outer_negative", point_geom(0.5, 5.0), holed, "geodesic", ("hole", "inside")),
        ("on_hole_boundary_zero", point_geom(3.0, 5.0), holed, "geodesic", ("hole", "boundary")),
        ("island_in_lake_on_island_negative", point_geom(5.0, 5.0), island_in_lake, "geodesic", ("multipolygon", "hole", "inside")),
        ("island_in_lake_in_water_positive", point_geom(3.0, 5.0), island_in_lake, "geodesic", ("multipolygon", "hole", "outside")),
        ("island_in_lake_on_outer_ring_negative", point_geom(1.0, 5.0), island_in_lake, "geodesic", ("multipolygon", "hole", "inside")),
        ("high_lat_holed_geodesic", point_geom(10.0, 81.0), polygon_geom([_rect_ring(8.0, 80.0, 12.0, 82.0), _rect_ring(9.5, 80.5, 10.5, 81.5, ccw=False)]), "geodesic", ("high_lat", "hole")),
        ("high_lat_sloped_poly_planar", point_geom(5.0, 81.5), polygon_geom([[[0.0, 80.0], [10.0, 81.0], [0.0, 82.0], [0.0, 80.0]]]), "planar", ("high_lat", "planar", "adversarial")),
    ]

    for idx, (cat, pt, poly, method, tags) in enumerate(curated):
        if len(cases) >= count:
            break
        cases.append(
            TaggedCase(
                case_id=f"pt2poly_{idx:03d}_{cat}",
                category=cat,
                payload={"point": pt, "polygon": poly, "method": method, "units": "kilometers"},
                tags=tags,
            )
        )

    i = len(cases)
    while len(cases) < count:
        cx = rng.uniform(-140.0, 140.0)
        cy = rng.uniform(-70.0, 70.0)
        scale = rng.choice([0.05, 0.5, 2.0])
        method = rng.choice(["geodesic", "planar"])
        kind = rng.choice(["simple", "holed", "multipolygon"])
        if kind == "simple":
            poly = polygon_geom([random_star_ring(rng, cx, cy, 0.5 * scale, 1.2 * scale, rng.randint(4, 8))])
        elif kind == "holed":
            poly = polygon_geom([random_star_ring(rng, cx, cy, 1.0 * scale, 1.8 * scale, 7, ccw=True), random_star_ring(rng, cx, cy, 0.2 * scale, 0.5 * scale, 5, ccw=False)])
        else:
            poly = multipolygon_geom([[random_star_ring(rng, cx - 1.5 * scale, cy, 0.4 * scale, 0.9 * scale, 6)], [random_star_ring(rng, cx + 1.5 * scale, cy, 0.4 * scale, 0.9 * scale, 6)]])
        pt = point_geom(cx + rng.uniform(-2.2, 2.2) * scale, cy + rng.uniform(-2.2, 2.2) * scale)
        cases.append(
            TaggedCase(
                case_id=f"pt2poly_{i:03d}_{kind}_{method}",
                category=f"{kind}_{method}",
                payload={"point": pt, "polygon": poly, "method": method, "units": "kilometers"},
                tags=("random", kind, method),
            )
        )
        i += 1
    return cases
