"""Unit tests verifying lab generators, Node bridge, oracles, and shrinker."""

from __future__ import annotations

import math
import sys
from pathlib import Path

LAB_DIR = Path(__file__).resolve().parent
if str(LAB_DIR) not in sys.path:
    sys.path.insert(0, str(LAB_DIR))

from bridge import UNDEFINED, TurfBridge, TurfResult, decode_special, encode_special
from generators import (
    feature,
    feature_collection,
    generate_area_cases,
    generate_contains_within_cases,
    generate_geodesic_pair_cases,
    generate_overlay_cases,
    generate_robustness_cases,
    linestring_geom,
    point_geom,
    polygon_geom,
)
from generators_ext import (
    generate_clean_coords_cases,
    generate_crosses_cases,
    generate_kinks_cases,
    generate_line_intersect_cases,
    generate_overlap_cases,
    generate_point_to_line_dist_cases,
    generate_point_to_polygon_dist_cases,
    generate_touches_cases,
    generate_valid_cases,
)
from oracles import (
    GEO_SPHERE,
    TURF_EARTH_RADIUS_M,
    Verdict,
    _chamberlain_duquette_geom_area,
    _chamberlain_duquette_ring_area,
    _geodesic_geom_area,
    _geodesic_ring_area,
    _validate_area_input,
    evaluate_area,
    evaluate_buffer,
    evaluate_destination,
    evaluate_distance,
    evaluate_overlay,
    evaluate_pip,
    evaluate_simplify,
    has_non_finite,
)
from oracles_ext import (
    _point_to_geodesic_segment_min_m,
    _reference_kinks,
    _rhumb_distance_m,
    evaluate_boolean_valid,
    evaluate_clean_coords,
    evaluate_kinks,
    evaluate_line_intersect,
    evaluate_point_to_line_distance,
    evaluate_point_to_polygon_distance,
    evaluate_unkink_polygon,
)
from shrinker import shrink_payload


def test_generators_are_deterministic() -> None:
    a = generate_overlay_cases(seed=12345, count=20)
    b = generate_overlay_cases(seed=12345, count=20)
    assert a == b
    assert len(a) == 20

    g1 = generate_geodesic_pair_cases(seed=99, count=25)
    g2 = generate_geodesic_pair_cases(seed=99, count=25)
    assert g1 == g2
    assert len(generate_area_cases(seed=7, count=20)) == 20
    assert len(generate_contains_within_cases(seed=7, count=20)) == 20
    assert len(generate_robustness_cases()) >= 30

    # Round-2 extended generators
    li1 = generate_line_intersect_cases(seed=42, count=25)
    li2 = generate_line_intersect_cases(seed=42, count=25)
    assert li1 == li2
    assert len(generate_touches_cases(seed=42, count=20)) == 20
    assert len(generate_overlap_cases(seed=42, count=20)) == 20
    assert len(generate_crosses_cases(seed=42, count=20)) == 20
    assert len(generate_valid_cases(seed=42, count=20)) == 20
    assert len(generate_kinks_cases(seed=42, count=20)) == 20
    assert len(generate_clean_coords_cases(seed=42, count=20)) == 20
    assert len(generate_point_to_line_dist_cases(seed=42, count=20)) == 20
    assert len(generate_point_to_polygon_dist_cases(seed=42, count=20)) == 20


def test_special_encoding_roundtrip() -> None:
    sample = {
        "nan": float("nan"),
        "inf": float("inf"),
        "ninf": float("-inf"),
        "undef": UNDEFINED,
        "nested": [1, 2.5, None, True, float("nan")],
    }
    enc = encode_special(sample)
    assert not has_non_finite(enc)
    dec = decode_special(enc)
    assert math.isnan(dec["nan"])
    assert math.isinf(dec["inf"]) and dec["inf"] > 0
    assert math.isinf(dec["ninf"]) and dec["ninf"] < 0
    assert dec["undef"] is UNDEFINED
    assert math.isnan(dec["nested"][4])


def test_geodesic_ring_area_winding_invariant() -> None:
    ccw = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]]
    cw = list(reversed(ccw))
    a_ccw = _geodesic_ring_area(GEO_SPHERE, ccw)
    a_cw = _geodesic_ring_area(GEO_SPHERE, cw)
    assert abs(a_ccw - a_cw) < 1e-3
    assert 1.22e10 < a_ccw < 1.25e10


def test_oracle_distinguishes_sphere_model_diff_from_bug() -> None:
    payload = {
        "from": point_geom(0.0, 0.0),
        "to": point_geom(0.0, 10.0),
    }
    sphere_km = GEO_SPHERE.Inverse(0.0, 0.0, 10.0, 0.0)["s12"] / 1000.0
    res_sphere = evaluate_distance(payload, TurfResult(ok=True, result=sphere_km))
    assert res_sphere.verdict == Verdict.EXPECTED_MODEL_DIFF

    res_bug = evaluate_distance(payload, TurfResult(ok=True, result=sphere_km * 1.15))
    assert res_bug.verdict == Verdict.SUSPECTED_TURF_BUG

    res_nan = evaluate_distance(payload, TurfResult(ok=True, result=float("nan")))
    assert res_nan.verdict == Verdict.SUSPECTED_TURF_BUG


def test_oracle_pip_boundary_semantics() -> None:
    sq = polygon_geom([[[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]])
    edge_pt = point_geom(0.0, 1.0)
    assert (
        evaluate_pip(
            {"point": edge_pt, "polygon": sq, "ignoreBoundary": False},
            TurfResult(ok=True, result=True),
        ).verdict
        == Verdict.PASS
    )
    assert (
        evaluate_pip(
            {"point": edge_pt, "polygon": sq, "ignoreBoundary": True},
            TurfResult(ok=True, result=False),
        ).verdict
        == Verdict.PASS
    )
    assert (
        evaluate_pip(
            {"point": edge_pt, "polygon": sq, "ignoreBoundary": True},
            TurfResult(ok=True, result=True),
        ).verdict
        == Verdict.SUSPECTED_TURF_BUG
    )


def test_extended_oracles_line_intersect_kinks_and_cross_track() -> None:
    # lineIntersect: FC internal crossing must NOT be expected when disjoint from line2
    fc1 = feature_collection(
        [
            feature(linestring_geom([[0.0, 0.0], [4.0, 4.0]])),
            feature(linestring_geom([[0.0, 4.0], [4.0, 0.0]])),
        ]
    )
    l2 = linestring_geom([[10.0, 0.0], [10.0, 4.0]])
    ev_clean = evaluate_line_intersect(
        {"line1": fc1, "line2": l2},
        TurfResult(ok=True, result=feature_collection([])),
    )
    assert ev_clean.verdict == Verdict.PASS

    ev_leaked = evaluate_line_intersect(
        {"line1": fc1, "line2": l2},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(2.0, 2.0))])),
    )
    assert ev_leaked.verdict == Verdict.SUSPECTED_TURF_BUG

    # Reference kinks on bowtie -> exactly 1 point at (2, 2)
    bowtie = polygon_geom([[[0.0, 0.0], [4.0, 4.0], [4.0, 0.0], [0.0, 4.0], [0.0, 0.0]]])
    pts, has_col = _reference_kinks(bowtie)
    assert not has_col
    assert len(pts) == 1
    assert math.hypot(pts[0][0] - 2.0, pts[0][1] - 2.0) < 1e-9

    # Geodesic cross-track distance: point (0.5, 1.0) to equator segment (0,0)-(1,0) == 1 deg meridian
    d_m = _point_to_geodesic_segment_min_m(GEO_SPHERE, 0.5, 1.0, 0.0, 0.0, 1.0, 0.0)
    expected_m = math.radians(1.0) * TURF_EARTH_RADIUS_M
    assert abs(d_m - expected_m) < 1e-4

    # Planar metric axiom violation detection
    ev_planar_bad = evaluate_point_to_line_distance(
        {
            "point": point_geom(10.0, 82.0),
            "line": linestring_geom([[0.0, 80.0], [10.0, 81.0]]),
            "method": "planar",
        },
        TurfResult(ok=True, result=500.0),
    )
    assert ev_planar_bad.verdict == Verdict.SUSPECTED_TURF_BUG

    # Nested GC in booleanValid -> EXPECTED_MODEL_DIFF (RFC 7946 §3.1.8)
    ev_gc = evaluate_boolean_valid(
        {"geom": {"type": "GeometryCollection", "geometries": []}},
        ("nested_gc",),
        TurfResult(ok=True, result=False),
    )
    assert ev_gc.verdict == Verdict.EXPECTED_MODEL_DIFF


def test_evaluate_area_accepts_fixed_antimeridian_and_flags_buggy() -> None:
    am_poly = polygon_geom(
        [[[179.0, 0.0], [-179.0, 0.0], [-179.0, 1.0], [179.0, 1.0], [179.0, 0.0]]]
    )
    payload = {"geojson": feature(am_poly)}
    exact_sphere = _geodesic_geom_area(GEO_SPHERE, am_poly)

    # Fixed @turf/area returning exact spherical area must NOT be flagged as SUSPECTED_TURF_BUG
    ev_fixed = evaluate_area(payload, TurfResult(ok=True, result=exact_sphere))
    assert ev_fixed.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF)

    # Buggy unwrapped naive 178x inflated area must still be caught as SUSPECTED_TURF_BUG
    ev_buggy = evaluate_area(payload, TurfResult(ok=True, result=exact_sphere * 179.0))
    assert ev_buggy.verdict == Verdict.SUSPECTED_TURF_BUG


def test_evaluate_line_intersect_rejects_duplicates_and_bad_types() -> None:
    l1 = linestring_geom([[0.0, 0.0], [4.0, 4.0]])
    l2 = linestring_geom([[0.0, 4.0], [4.0, 0.0]])
    payload = {"line1": l1, "line2": l2, "removeDuplicates": True}

    # Duplicate point returned despite removeDuplicates=True -> SUSPECTED_TURF_BUG
    dup_fc = feature_collection([feature(point_geom(2.0, 2.0)), feature(point_geom(2.0, 2.0))])
    ev_dup = evaluate_line_intersect(payload, TurfResult(ok=True, result=dup_fc))
    assert ev_dup.verdict == Verdict.SUSPECTED_TURF_BUG

    # Non-FeatureCollection output -> SUSPECTED_TURF_BUG
    ev_not_fc = evaluate_line_intersect(payload, TurfResult(ok=True, result=feature(point_geom(2.0, 2.0))))
    assert ev_not_fc.verdict == Verdict.SUSPECTED_TURF_BUG

    # Feature with non-Point geometry -> SUSPECTED_TURF_BUG
    bad_geom_fc = feature_collection([feature(linestring_geom([[2.0, 2.0], [3.0, 3.0]]))])
    ev_bad_geom = evaluate_line_intersect(payload, TurfResult(ok=True, result=bad_geom_fc))
    assert ev_bad_geom.verdict == Verdict.SUSPECTED_TURF_BUG


def test_destination_longitude_contract_and_rhumb_poles_and_simplify_bounds() -> None:
    # Unwrapped continuous lon (180 < |lon| <= 360) with exact sphere position -> EXPECTED_MODEL_DIFF
    dest_payload = {
        "origin": point_geom(179.0, 0.0),
        "distance": 500.0,
        "bearing": 90.0,
        "units": "kilometers",
    }
    sp = GEO_SPHERE.Direct(0.0, 179.0, 90.0, 500_000.0)
    unwrapped_lon = sp["lon2"] + 360.0  # ~183.4966
    ev_cont = evaluate_destination(
        dest_payload,
        TurfResult(ok=True, result=feature(point_geom(unwrapped_lon, sp["lat2"]))),
    )
    assert ev_cont.verdict == Verdict.EXPECTED_MODEL_DIFF

    # Beyond +-360 -> SUSPECTED_TURF_BUG
    ev_wrap2 = evaluate_destination(
        dest_payload,
        TurfResult(ok=True, result=feature(point_geom(unwrapped_lon + 360.0, sp["lat2"]))),
    )
    assert ev_wrap2.verdict == Verdict.SUSPECTED_TURF_BUG

    # _rhumb_distance_m pole safeguards (exact meridian distance, no division by zero)
    quarter_meridian = (math.pi / 2.0) * TURF_EARTH_RADIUS_M
    assert abs(_rhumb_distance_m(0.0, 0.0, 180.0, 90.0) - quarter_meridian) < 1e-6
    assert abs(_rhumb_distance_m(0.0, 0.0, 180.0, -90.0) - quarter_meridian) < 1e-6
    assert abs(_rhumb_distance_m(0.0, -90.0, 90.0, -90.0)) < 1e-6

    # evaluate_simplify catches hq=False exceeding 2*tol bound
    orig_line = linestring_geom([[0.0, 0.0], [1.0, 5.0], [2.0, 0.0]])
    over_simp = linestring_geom([[0.0, 0.0], [2.0, 0.0]])
    ev_simp = evaluate_simplify(
        {"geom": orig_line, "tolerance": 1.0, "highQuality": False},
        TurfResult(ok=True, result=over_simp),
    )
    assert ev_simp.verdict == Verdict.SUSPECTED_TURF_BUG


def test_bridge_restart_does_not_poison_queue() -> None:
    with TurfBridge(source_mode="auto") as bridge:
        assert "distance" in bridge.ping()["ops"]
        bridge.restart()
        r = bridge.call("distance", {"from": point_geom(0.0, 0.0), "to": point_geom(0.0, 1.0)})
        assert r.ok and abs(float(r.result) - math.radians(1.0) * TURF_EARTH_RADIUS_M / 1000.0) < 1e-6


def test_shrinker_reduces_vertices_and_rounds() -> None:
    ring = [
        [0.123456, 0.123456],
        [1.512345, 0.123456],
        [3.123456, 0.123456],
        [3.123456, 1.512345],
        [3.123456, 3.123456],
        [1.512345, 3.123456],
        [0.123456, 3.123456],
        [0.123456, 1.512345],
        [0.123456, 0.123456],
    ]
    payload = {"geom": polygon_geom([ring])}

    def pred(p: dict[str, object]) -> bool:
        from oracles import to_shapely
        from shapely.geometry import Point

        g = to_shapely(p["geom"])
        return bool(g.is_valid and g.contains(Point(1.8, 1.2)))

    shrunk, stats = shrink_payload(payload, pred, max_checks=80)
    assert stats["shrunk_vertices"] == 4
    assert stats["shrunk_vertices"] < stats["orig_vertices"]
    coords = shrunk["geom"]["coordinates"][0]
    assert all(c[0] == round(c[0], 1) and c[1] == round(c[1], 1) for c in coords)


def test_bridge_persistent_and_extended_ops() -> None:
    with TurfBridge(source_mode="auto") as bridge:
        pong = bridge.ping()
        for op in ("distance", "lineIntersect", "booleanTouches", "kinks", "cleanCoords"):
            assert op in pong["ops"]

        r1 = bridge.call(
            "distance",
            {"from": point_geom(0.0, 0.0), "to": point_geom(0.0, 1.0)},
        )
        assert r1.ok
        expected_km = math.radians(1.0) * TURF_EARTH_RADIUS_M / 1000.0
        assert abs(float(r1.result) - expected_km) < 1e-6

        batch = bridge.call_batch(
            [
                ("distance", {"from": point_geom(float("nan"), 0.0), "to": point_geom(0.0, 1.0)}),
                ("booleanValid", {"geom": polygon_geom([[[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]])}),
                ("lineIntersect", {
                    "line1": linestring_geom([[0.0, 0.0], [2.0, 2.0]]),
                    "line2": linestring_geom([[0.0, 2.0], [2.0, 0.0]]),
                }),
            ]
        )
        assert len(batch) == 3
        assert batch[0].ok and math.isnan(float(batch[0].result))
        assert batch[1].ok and batch[1].result is True
        assert batch[2].ok and len(batch[2].result["features"]) == 1


# ---------------------------------------------------------------------------
# Hardening regression tests (10 red-team + self-audit oracle guarantees)
# ---------------------------------------------------------------------------


def test_hardening_1_area_spherical_polar_antimeridian_and_3d() -> None:
    # Polar-enclosing triangle must NOT be misclassified as INVALID_INPUT_DIFF
    polar_tri = polygon_geom(
        [[[0.0, -89.9], [120.0, -89.9], [-120.0, -89.9], [0.0, -89.9]]]
    )
    ev_polar_bug = evaluate_area({"geojson": feature(polar_tri)}, TurfResult(ok=True, result=0.0))
    assert ev_polar_bug.verdict == Verdict.SUSPECTED_TURF_BUG

    polar_exact = _geodesic_geom_area(GEO_SPHERE, polar_tri)
    ev_polar_ok = evaluate_area({"geojson": feature(polar_tri)}, TurfResult(ok=True, result=polar_exact))
    assert ev_polar_ok.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF)

    # Degenerate ring with ALL vertices collapsed at exact South Pole (-90.0) -> INVALID_INPUT_DIFF
    pole_collapsed = polygon_geom(
        [[[0.0, -90.0], [120.0, -90.0], [-120.0, -90.0], [0.0, -90.0]]]
    )
    ev_collapsed = evaluate_area({"geojson": feature(pole_collapsed)}, TurfResult(ok=True, result=0.0))
    assert ev_collapsed.verdict == Verdict.INVALID_INPUT_DIFF

    # Antimeridian holed polygon (valid on [0, 360) sphere) must catch inflated area, not INVALID_INPUT_DIFF
    am_holed = polygon_geom(
        [
            [[176.0, -5.0], [-176.0, -5.0], [-176.0, 5.0], [176.0, 5.0], [176.0, -5.0]],
            [[177.0, -3.0], [177.0, 3.0], [179.0, 3.0], [179.0, -3.0], [177.0, -3.0]],
        ]
    )
    ev_am_bug = evaluate_area({"geojson": feature(am_holed)}, TurfResult(ok=True, result=9.9e13))
    assert ev_am_bug.verdict == Verdict.SUSPECTED_TURF_BUG

    # 3D coordinates [lon, lat, z] must not crash _geodesic_ring_area or evaluate_area
    poly_3d = polygon_geom(
        [
            [
                [0.0, 0.0, 100.0],
                [1.0, 0.0, 120.0],
                [1.0, 1.0, 140.0],
                [0.0, 1.0, 110.0],
                [0.0, 0.0, 100.0],
            ]
        ]
    )
    a3d = _geodesic_ring_area(GEO_SPHERE, poly_3d["coordinates"][0])
    assert a3d > 1.2e10
    ev_3d = evaluate_area({"geojson": feature(poly_3d)}, TurfResult(ok=True, result=a3d))
    assert ev_3d.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF)


def test_hardening_2_area_tight_tolerance_catches_dropped_hole() -> None:
    poly_small_hole = polygon_geom(
        [
            [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]],
            [[4.5, 4.5], [4.5, 5.4], [5.4, 5.4], [5.4, 4.5], [4.5, 4.5]],
        ]
    )
    outer_only = polygon_geom([poly_small_hole["coordinates"][0]])
    outer_only_cd = _chamberlain_duquette_geom_area(outer_only)
    # Dropping a 0.81% (~10,000 km^2) hole MUST be caught as SUSPECTED_TURF_BUG
    ev_dropped = evaluate_area(
        {"geojson": feature(poly_small_hole)},
        TurfResult(ok=True, result=outer_only_cd),
    )
    assert ev_dropped.verdict == Verdict.SUSPECTED_TURF_BUG

    # Exact Chamberlain-Duquette area WITH hole subtracted must remain PASS / EXPECTED_MODEL_DIFF
    exact_cd = _chamberlain_duquette_geom_area(poly_small_hole)
    ev_exact_cd = evaluate_area(
        {"geojson": feature(poly_small_hole)},
        TurfResult(ok=True, result=exact_cd),
    )
    assert ev_exact_cd.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF)


def test_hardening_3_tight_single_bound_distance_and_buffer_tolerances() -> None:
    # pointToLineDistance(geodesic): 4.45m true distance returning 0.0m -> SUSPECTED_TURF_BUG
    pt_4m = point_geom(10.0, 45.0 + 4e-5)
    seg = linestring_geom([[9.999, 45.0], [10.001, 45.0]])
    ev_pt2line_short = evaluate_point_to_line_distance(
        {"point": pt_4m, "line": seg, "method": "geodesic", "units": "meters"},
        TurfResult(ok=True, result=0.0),
    )
    assert ev_pt2line_short.verdict == Verdict.SUSPECTED_TURF_BUG

    # pointToLineDistance(geodesic): ~1000km true distance off by 900m -> SUSPECTED_TURF_BUG
    pt_1000km = point_geom(0.0, 9.0)
    eq_seg = linestring_geom([[-5.0, 0.0], [5.0, 0.0]])
    true_1000km_m = _point_to_geodesic_segment_min_m(GEO_SPHERE, 0.0, 9.0, -5.0, 0.0, 5.0, 0.0)
    ev_pt2line_long = evaluate_point_to_line_distance(
        {"point": pt_1000km, "line": eq_seg, "method": "geodesic", "units": "meters"},
        TurfResult(ok=True, result=true_1000km_m + 900.0),
    )
    assert ev_pt2line_long.verdict == Verdict.SUSPECTED_TURF_BUG

    # pointToPolygonDistance(geodesic): 4.45m outside returning 0.001m -> SUSPECTED_TURF_BUG
    sq_45 = polygon_geom([[[9.999, 44.999], [10.001, 44.999], [10.001, 45.0], [9.999, 45.0], [9.999, 44.999]]])
    ev_pt2poly_short = evaluate_point_to_polygon_distance(
        {"point": pt_4m, "polygon": sq_45, "method": "geodesic", "units": "meters"},
        TurfResult(ok=True, result=0.001),
    )
    assert ev_pt2poly_short.verdict == Verdict.SUSPECTED_TURF_BUG

    # distance: 1mm pair returning 0.0m -> SUSPECTED_TURF_BUG
    ev_dist_1mm = evaluate_distance(
        {"from": point_geom(10.0, 45.0), "to": point_geom(10.0 + 1e-8, 45.0), "units": "meters"},
        TurfResult(ok=True, result=0.0),
    )
    assert ev_dist_1mm.verdict == Verdict.SUSPECTED_TURF_BUG

    # destination: 1mm move returning unchanged origin -> SUSPECTED_TURF_BUG
    ev_dest_1mm = evaluate_destination(
        {"origin": point_geom(10.0, 45.0), "distance": 0.001, "bearing": 90.0, "units": "meters"},
        TurfResult(ok=True, result=feature(point_geom(10.0, 45.0))),
    )
    assert ev_dest_1mm.verdict == Verdict.SUSPECTED_TURF_BUG

    # buffer: 1cm point buffer (area ~3.14e-4 m^2) returning None -> SUSPECTED_TURF_BUG
    ev_buf_1cm = evaluate_buffer(
        {"geom": point_geom(0.0, 0.0), "radius": 0.01, "units": "meters", "steps": 16},
        TurfResult(ok=True, result=None),
    )
    assert ev_buf_1cm.verdict == Verdict.SUSPECTED_TURF_BUG


def test_hardening_4_pt2poly_geodesic_edge_vs_planar_sign_model_diff() -> None:
    # Wide E-W polygon: geodesic edge (-30, 45) -> (30, 45) bows north to ~49.035 deg at lon=0
    wide_poly = polygon_geom(
        [[[-30.0, 40.0], [30.0, 40.0], [30.0, 45.0], [-30.0, 45.0], [-30.0, 40.0]]]
    )
    inv_line = GEO_SPHERE.InverseLine(45.0, -30.0, 45.0, 30.0)
    mid = inv_line.Position(inv_line.s13 / 2.0)
    # Point lies on spherical geodesic edge (expected_sign == 0, sphere_abs_m ~= 0);
    # reports EXPECTED_MODEL_DIFF due to genuine sphere-vs-WGS84 geodesic bowing (~1.45 km).
    ev_geod_edge = evaluate_point_to_polygon_distance(
        {
            "point": point_geom(float(mid["lon2"]), float(mid["lat2"])),
            "polygon": wide_poly,
            "method": "geodesic",
            "units": "meters",
        },
        TurfResult(ok=True, result=0.0),
    )
    assert ev_geod_edge.verdict == Verdict.EXPECTED_MODEL_DIFF
    assert ev_geod_edge.metrics["expected_sign"] == 0

    # Point 5e-13 deg outside boundary is NOT strictly on boundary -> returning 0.0m is wrong sign (BUG)
    sq = polygon_geom([[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]]])
    ev_near_edge = evaluate_point_to_polygon_distance(
        {"point": point_geom(0.5, 1.0 + 5e-13), "polygon": sq, "method": "geodesic", "units": "meters"},
        TurfResult(ok=True, result=0.0),
    )
    assert ev_near_edge.verdict == Verdict.SUSPECTED_TURF_BUG

    # Blocker #1a: Point 5e-13 deg south of equator edge (geodesic == planar straight edge!) returning 0.0 -> BUG
    ev_eq_near = evaluate_point_to_polygon_distance(
        {"point": point_geom(0.5, -5e-13), "polygon": sq, "method": "geodesic", "units": "meters"},
        TurfResult(ok=True, result=0.0),
    )
    assert ev_eq_near.verdict == Verdict.SUSPECTED_TURF_BUG

    # Blocker #1b: Point on bowed wide_poly edge where Turf returns absurd 999999m -> MUST be BUG (not MODEL_DIFF!)
    ev_geod_absurd = evaluate_point_to_polygon_distance(
        {
            "point": point_geom(float(mid["lon2"]), float(mid["lat2"])),
            "polygon": wide_poly,
            "method": "geodesic",
            "units": "meters",
        },
        TurfResult(ok=True, result=999999.0),
    )
    assert ev_geod_absurd.verdict == Verdict.SUSPECTED_TURF_BUG

    # Blocker #2: Off-grid t=0.3 point on long ~4,700km geodesic edge must converge < 1e-6m (72 iters)
    p30 = inv_line.Position(inv_line.s13 * 0.3)
    p30_lon, p30_lat = float(p30["lon2"]), float(p30["lat2"])
    d_p30 = _point_to_geodesic_segment_min_m(GEO_SPHERE, p30_lon, p30_lat, -30.0, 45.0, 30.0, 45.0)
    assert d_p30 < 1e-6, f"Golden-section residual too large at t=0.3: {d_p30}m"
    # On equator (sphere == WGS84 geodesic), off-grid t=0.3 on 6,670km line returns PASS
    eq_line = GEO_SPHERE.InverseLine(0.0, -30.0, 0.0, 30.0)
    eq_p30 = eq_line.Position(eq_line.s13 * 0.3)
    ev_p30_eq_line = evaluate_point_to_line_distance(
        {
            "point": point_geom(float(eq_p30["lon2"]), float(eq_p30["lat2"])),
            "line": linestring_geom([[-30.0, 0.0], [30.0, 0.0]]),
            "method": "geodesic",
            "units": "meters",
        },
        TurfResult(ok=True, result=0.0),
    )
    assert ev_p30_eq_line.verdict == Verdict.PASS
    # On 45N wide arc, p30 matches spherical geodesic (NOT BUG) and reports WGS84 ellipsoid model diff
    ev_p30_midlat_line = evaluate_point_to_line_distance(
        {
            "point": point_geom(p30_lon, p30_lat),
            "line": linestring_geom([[-30.0, 45.0], [30.0, 45.0]]),
            "method": "geodesic",
            "units": "meters",
        },
        TurfResult(ok=True, result=0.0),
    )
    assert ev_p30_midlat_line.verdict == Verdict.EXPECTED_MODEL_DIFF
    assert ev_p30_midlat_line.metrics["sphere_m"] < 1e-6
    ev_p30_poly = evaluate_point_to_polygon_distance(
        {"point": point_geom(p30_lon, p30_lat), "polygon": wide_poly, "method": "geodesic", "units": "meters"},
        TurfResult(ok=True, result=0.0),
    )
    assert ev_p30_poly.verdict == Verdict.EXPECTED_MODEL_DIFF


def test_hardening_5_scale_aware_dedup_line_intersect_kinks_simplify_clean() -> None:
    # lineIntersect: two distinct intersections 1e-7 deg apart on micro-scale geometry -> PASS (not dup!)
    l1 = linestring_geom([[0.0, 0.0], [1e-7, 1e-7], [2e-7, 0.0]])
    l2 = linestring_geom([[0.0, 5e-8], [2e-7, 5e-8]])
    two_pts = feature_collection([feature(point_geom(5e-8, 5e-8)), feature(point_geom(1.5e-7, 5e-8))])
    ev_micro = evaluate_line_intersect(
        {"line1": l1, "line2": l2, "removeDuplicates": True},
        TurfResult(ok=True, result=two_pts),
    )
    assert ev_micro.verdict == Verdict.PASS

    # lineIntersect: 100-deg lines shifted by 1e-4 deg (~11m) -> SUSPECTED_TURF_BUG
    big1 = linestring_geom([[0.0, 0.0], [100.0, 100.0]])
    big2 = linestring_geom([[0.0, 100.0], [100.0, 0.0]])
    shifted = feature_collection([feature(point_geom(50.0 + 1e-4, 50.0))])
    ev_big_shift = evaluate_line_intersect(
        {"line1": big1, "line2": big2, "removeDuplicates": True},
        TurfResult(ok=True, result=shifted),
    )
    assert ev_big_shift.verdict == Verdict.SUSPECTED_TURF_BUG

    # kinks: two distinct self-intersections 5e-8 deg apart on micro-scale ribbon
    ribbon = linestring_geom(
        [[0.0, 0.0], [5e-8, 1e-7], [1e-7, 0.0], [1e-7, 1e-7], [5e-8, 0.0], [0.0, 1e-7]]
    )
    ref_kinks, _ = _reference_kinks(ribbon)
    assert len(ref_kinks) == 2
    ev_kinks_micro = evaluate_kinks(
        {"geom": feature(ribbon)},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(x, y)) for x, y in ref_kinks])),
    )
    assert ev_kinks_micro.verdict == Verdict.PASS

    # simplify: tiny 1e-11 tol line oversimplified by 5e-10 -> SUSPECTED_TURF_BUG (not hidden by 1e-9 floor)
    tiny_line = linestring_geom([[0.0, 0.0], [1e-10, 5e-10], [2e-10, 0.0]])
    flat_line = linestring_geom([[0.0, 0.0], [2e-10, 0.0]])
    ev_simp_tiny = evaluate_simplify(
        {"geom": tiny_line, "tolerance": 1e-11, "highQuality": True},
        TurfResult(ok=True, result=flat_line),
    )
    assert ev_simp_tiny.verdict == Verdict.SUSPECTED_TURF_BUG

    # cleanCoords: tiny 1e-8 bent line collapsed to diagonal -> SUSPECTED_TURF_BUG (not hidden by span=1.0)
    tiny_bent = linestring_geom([[0.0, 0.0], [1e-8, 0.0], [1e-8, 1e-8]])
    tiny_diag = linestring_geom([[0.0, 0.0], [1e-8, 1e-8]])
    ev_clean_tiny = evaluate_clean_coords(
        {"geom": feature(tiny_bent)},
        TurfResult(ok=True, result=feature(tiny_diag)),
    )
    assert ev_clean_tiny.verdict == Verdict.SUSPECTED_TURF_BUG


def test_hardening_6_overlay_no_ref_area_bleed_and_checks_hole_count() -> None:
    # Tiny valid intersection inside huge 100x100 square dropped to None -> SUSPECTED_TURF_BUG
    big_sq = polygon_geom([[[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0], [0.0, 0.0]]])
    tiny_sq = polygon_geom(
        [[[50.0, 50.0], [50.00002, 50.0], [50.00002, 50.00002], [50.0, 50.00002], [50.0, 50.0]]]
    )
    ev_null = evaluate_overlay("intersect", {"geom1": big_sq, "geom2": tiny_sq}, TurfResult(ok=True, result=None))
    assert ev_null.verdict == Verdict.SUSPECTED_TURF_BUG

    # Dropping a small (<1e-5 area ratio) hole -> SUSPECTED_TURF_BUG via interior ring count check
    holed_tiny = polygon_geom(
        [
            [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]],
            [[4.0, 4.0], [4.0, 4.03], [4.03, 4.03], [4.03, 4.0], [4.0, 4.0]],
        ]
    )
    solid_no_hole = polygon_geom([holed_tiny["coordinates"][0]])
    ev_dropped_hole = evaluate_overlay(
        "intersect",
        {"geom1": holed_tiny, "geom2": holed_tiny},
        TurfResult(ok=True, result=solid_no_hole),
    )
    assert ev_dropped_hole.verdict == Verdict.SUSPECTED_TURF_BUG


def test_hardening_7_unkink_polygon_area_lower_bound() -> None:
    bowtie = polygon_geom([[[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0], [0.0, 0.0]]])
    sliver_fc = feature_collection(
        [feature(polygon_geom([[[0.0, 0.0], [0.01, 0.0], [0.0, 0.01], [0.0, 0.0]]]))]
    )
    ev_sliver = evaluate_unkink_polygon({"geom": feature(bowtie)}, TurfResult(ok=True, result=sliver_fc))
    assert ev_sliver.verdict == Verdict.SUSPECTED_TURF_BUG


def test_hardening_8_winding_order_preservation_and_buffer_strictness() -> None:
    ccw_outer = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]
    cw_outer = list(reversed(ccw_outer))
    cw_hole = [[3.0, 3.0], [3.0, 7.0], [7.0, 7.0], [7.0, 3.0], [3.0, 3.0]]
    ccw_hole = list(reversed(cw_hole))

    # cleanCoords flipping outer winding CCW -> CW MUST be caught
    ev_clean_flip_outer = evaluate_clean_coords(
        {"geom": feature(polygon_geom([ccw_outer]))},
        TurfResult(ok=True, result=feature(polygon_geom([cw_outer]))),
    )
    assert ev_clean_flip_outer.verdict == Verdict.SUSPECTED_TURF_BUG

    # cleanCoords flipping hole winding CW -> CCW MUST be caught
    ev_clean_flip_hole = evaluate_clean_coords(
        {"geom": feature(polygon_geom([ccw_outer, cw_hole]))},
        TurfResult(ok=True, result=feature(polygon_geom([ccw_outer, ccw_hole]))),
    )
    assert ev_clean_flip_hole.verdict == Verdict.SUSPECTED_TURF_BUG

    # simplify flipping outer winding CCW -> CW MUST be caught (both Polygon and FeatureCollection)
    ev_simp_flip = evaluate_simplify(
        {"geom": polygon_geom([ccw_outer]), "tolerance": 0.01, "highQuality": True},
        TurfResult(ok=True, result=polygon_geom([cw_outer])),
    )
    assert ev_simp_flip.verdict == Verdict.SUSPECTED_TURF_BUG

    ev_simp_fc_flip = evaluate_simplify(
        {
            "geom": feature_collection([feature(polygon_geom([ccw_outer]))]),
            "tolerance": 0.01,
            "highQuality": True,
        },
        TurfResult(ok=True, result=feature_collection([feature(polygon_geom([cw_outer]))])),
    )
    assert ev_simp_fc_flip.verdict == Verdict.SUSPECTED_TURF_BUG

    # Note: evaluate_area on malformed empty-position ring must return INVALID_INPUT_DIFF without IndexError
    malformed_ring = polygon_geom([[[], [1.0, 0.0], [1.0, 1.0], []]])
    ev_malformed_area = evaluate_area(
        {"geojson": feature(malformed_ring)},
        TurfResult(ok=True, result=0.0),
    )
    assert ev_malformed_area.verdict == Verdict.INVALID_INPUT_DIFF

    # buffer dropping a small (<1%) surviving hole MUST be caught via interior ring count
    holed_buf = polygon_geom(
        [
            [[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]],
            [[0.9, 0.9], [0.9, 1.1], [1.1, 1.1], [1.1, 0.9], [0.9, 0.9]],
        ]
    )
    # 1 km positive buffer around [0..2]^2 with 0.2 deg (~22km) hole -> hole (~20km wide) MUST survive!
    # Supply a valid outer-only buffer without the hole (area diff ~0.8% < old 1% tol!)
    solid_outer_only = polygon_geom(
        [[[-0.009, -0.009], [2.009, -0.009], [2.009, 2.009], [-0.009, 2.009], [-0.009, -0.009]]]
    )
    ev_buf_no_hole = evaluate_buffer(
        {"geom": holed_buf, "radius": 1.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=feature(solid_outer_only)),
    )
    assert ev_buf_no_hole.verdict == Verdict.SUSPECTED_TURF_BUG


def test_hardening_9_shrinker_preserves_ring_winding() -> None:
    from oracles import _signed_ring_area_2d

    # Exact red-team counterexample: CCW concave quad (+5 signed area).
    # Dropping [5, 2] yields [[0,0],[3,1],[10,0],[0,0]] which is OGC-valid yet CW (area < 0)!
    concave_ccw = [[0.0, 0.0], [3.0, 1.0], [10.0, 0.0], [5.0, 2.0], [0.0, 0.0]]
    assert _signed_ring_area_2d(concave_ccw) > 0.0

    # Predicate forces shrinker to only succeed if [0,0], [3,1], [10,0] stay (testing drop of [5,2])
    payload = {"geom": polygon_geom([concave_ccw])}
    shrunk, _ = shrink_payload(
        payload,
        lambda p: all(pt in p["geom"]["coordinates"][0] for pt in ([0.0, 0.0], [3.0, 1.0], [10.0, 0.0])),
        max_checks=50,
    )
    shrunk_ring = shrunk["geom"]["coordinates"][0]
    assert _signed_ring_area_2d(shrunk_ring) > 0.0, (
        f"shrink_payload flipped CCW ring to CW: {shrunk_ring}"
    )

    # Same guarantee for CW hole inside CCW outer ring when dropping the notch vertex [7, 4]
    outer = [[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0], [0.0, 0.0]]
    cw_concave_hole = list(reversed([[2.0, 2.0], [5.0, 3.0], [12.0, 2.0], [7.0, 4.0], [2.0, 2.0]]))
    assert _signed_ring_area_2d(cw_concave_hole) < 0.0
    holed_payload = {"geom": polygon_geom([outer, cw_concave_hole])}
    shrunk_holed, _ = shrink_payload(
        holed_payload,
        lambda p: (
            len(p["geom"]["coordinates"]) == 2
            and all(pt in p["geom"]["coordinates"][1] for pt in ([2.0, 2.0], [5.0, 3.0], [12.0, 2.0]))
        ),
        max_checks=60,
    )
    assert _signed_ring_area_2d(shrunk_holed["geom"]["coordinates"][0]) > 0.0
    assert _signed_ring_area_2d(shrunk_holed["geom"]["coordinates"][1]) < 0.0


def test_hardening_10_shrinker_preserves_feature_properties() -> None:
    feat = feature(
        polygon_geom([[[0.123456, 0.123456], [4.123456, 0.123456], [4.123456, 4.123456], [0.123456, 0.123456]]]),
        properties={"weight": 0.123456789, "nested": {"alpha": 3.14159265}},
    )
    feat["bbox"] = [0.123456, 0.123456, 4.123456, 4.123456]
    shrunk, _ = shrink_payload({"geom": feat}, lambda p: True, max_checks=40)
    assert shrunk["geom"]["properties"]["weight"] == 0.123456789
    assert shrunk["geom"]["properties"]["nested"]["alpha"] == 3.14159265
    # Coordinates and bbox should still be cleanly rounded
    coords = shrunk["geom"]["coordinates"] if "coordinates" in shrunk["geom"] else shrunk["geom"]["geometry"]["coordinates"]
    assert coords[0][0][0] == 0.0
    assert shrunk["geom"]["bbox"] == [0.0, 0.0, 4.0, 4.0]


def _make_lat_ring_36(lat: float, reverse: bool = False) -> list[list[float]]:
    lons = [-180.0 + (360.0 * k) / 36.0 for k in range(36)]
    lons.append(-180.0)
    if reverse:
        lons.reverse()
    return [[lon, lat] for lon in lons]


def test_area_antimeridian_cd_unwrapped_reference() -> None:
    """#4B: Unwrapped Chamberlain-Duquette ref clears area_007 false positive without loosening tolerances."""
    shifted_am_ring = [[179.0, 0.0], [181.0, 0.0], [181.0, 1.0], [179.0, 1.0], [179.0, 0.0]]
    am_ring = [[179.0, 0.0], [-179.0, 0.0], [-179.0, 1.0], [179.0, 1.0], [179.0, 0.0]]

    cd_am = _chamberlain_duquette_ring_area(am_ring)
    cd_shifted = _chamberlain_duquette_ring_area(shifted_am_ring)
    assert abs(cd_am - cd_shifted) / cd_shifted < 1e-12, f"cd_am={cd_am} vs cd_shifted={cd_shifted}"

    # Regular non-antimeridian ring with non-binary-exact decimals remains 0-bit identical
    regular_ring = [[100.1, 0.0], [0.3, 0.0], [0.3, 1.0], [100.1, 1.0], [100.1, 0.0]]
    d2r = math.pi / 180.0
    factor = (TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M) / 2.0
    n = len(regular_ring) - 1
    expected_regular = abs(
        sum(
            (regular_ring[(i + 2) % n][0] * d2r - regular_ring[i][0] * d2r)
            * math.sin(regular_ring[(i + 1) % n][1] * d2r)
            for i in range(n)
        )
        * factor
    )
    assert _chamberlain_duquette_ring_area(regular_ring) == expected_regular

    am_poly = {"type": "Polygon", "coordinates": [am_ring]}
    # Under MAJOR-3, antimeridian polygons use exact sphere; CD fallback must be caught as SUSPECTED_TURF_BUG.
    ev_cd_fallback = evaluate_area({"geojson": am_poly}, TurfResult(ok=True, result=cd_shifted))
    assert ev_cd_fallback.verdict == Verdict.SUSPECTED_TURF_BUG, f"got {ev_cd_fallback.verdict}: {ev_cd_fallback.summary}"
    assert ev_cd_fallback.metrics["rel_err_cd"] < 1e-12
    # Exact spherical area passes as EXPECTED_MODEL_DIFF (sphere vs WGS84 ellipsoid)
    from oracles import GEO_SPHERE, _geodesic_geom_area
    exact_sphere_am = _geodesic_geom_area(GEO_SPHERE, am_poly)
    ev_pass = evaluate_area({"geojson": am_poly}, TurfResult(ok=True, result=exact_sphere_am))
    assert ev_pass.verdict == Verdict.EXPECTED_MODEL_DIFF, f"got {ev_pass.verdict}: {ev_pass.summary}"
    assert ev_pass.metrics["rel_err_hybrid"] < 1e-12

    # Injected naive un-unwrapped buggy area (4.426e12 m^2) and +0.05% subtle error stay SUSPECTED_TURF_BUG
    ev_naive = evaluate_area({"geojson": am_poly}, TurfResult(ok=True, result=4.426e12))
    assert ev_naive.verdict == Verdict.SUSPECTED_TURF_BUG
    ev_subtle = evaluate_area({"geojson": am_poly}, TurfResult(ok=True, result=cd_shifted * 1.0005))
    assert ev_subtle.verdict == Verdict.SUSPECTED_TURF_BUG


def test_geodesic_area_cross_equator_zonal_bands() -> None:
    """#1 Oracle: _geodesic_geom_area and _validate_area_input handle cross-equator and south bands."""
    band_m10_p10 = {
        "type": "Polygon",
        "coordinates": [_make_lat_ring_36(-10.0, False), _make_lat_ring_36(10.0, True)],
    }
    band_m10_p20 = {
        "type": "Polygon",
        "coordinates": [_make_lat_ring_36(-10.0, False), _make_lat_ring_36(20.0, True)],
    }
    band_m20_p10 = {
        "type": "Polygon",
        "coordinates": [_make_lat_ring_36(-20.0, False), _make_lat_ring_36(10.0, True)],
    }
    band_m50_m10 = {
        "type": "Polygon",
        "coordinates": [_make_lat_ring_36(-50.0, False), _make_lat_ring_36(-10.0, True)],
    }
    band_p80_p85 = {
        "type": "Polygon",
        "coordinates": [_make_lat_ring_36(80.0, False), _make_lat_ring_36(85.0, True)],
    }

    expected_m10_p10 = 88790705205789.25
    expected_asym = 131817768545645.84
    expected_m50_m10 = 151176196627964.75
    expected_p80_p85 = 2889739610473.1875

    got_m10_p10 = _geodesic_geom_area(GEO_SPHERE, band_m10_p10)
    got_m10_p20 = _geodesic_geom_area(GEO_SPHERE, band_m10_p20)
    got_m20_p10 = _geodesic_geom_area(GEO_SPHERE, band_m20_p10)
    got_m50_m10 = _geodesic_geom_area(GEO_SPHERE, band_m50_m10)
    got_p80_p85 = _geodesic_geom_area(GEO_SPHERE, band_p80_p85)

    assert abs(got_m10_p10 - expected_m10_p10) / expected_m10_p10 < 1e-9, (
        f"[-10,+10]: got {got_m10_p10} vs {expected_m10_p10}"
    )
    assert abs(got_m10_p20 - expected_asym) / expected_asym < 1e-9, (
        f"[-10,+20]: got {got_m10_p20} vs {expected_asym}"
    )
    assert abs(got_m20_p10 - expected_asym) / expected_asym < 1e-9, (
        f"[-20,+10]: got {got_m20_p10} vs {expected_asym}"
    )
    assert abs(got_m50_m10 - expected_m50_m10) / expected_m50_m10 < 1e-9, (
        f"[-50,-10]: got {got_m50_m10} vs {expected_m50_m10}"
    )
    assert abs(got_p80_p85 - expected_p80_p85) / expected_p80_p85 < 1e-9, (
        f"[80,85]: got {got_p80_p85} vs {expected_p80_p85}"
    )

    # Valid RFC 7946 band representations ([-10 CCW, +10 *] & [+10 CW, -10 *]) match expected_m10_p10,
    # while oversized opposite-hemisphere outer windings ([-10 CW, +10 *] & [+10 CCW, -10 *]) are negative
    for label, poly in [
        ("[-10 CCW, +10 CW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(-10.0, False), _make_lat_ring_36(10.0, True)]}),
        ("[-10 CCW, +10 CCW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(-10.0, False), _make_lat_ring_36(10.0, False)]}),
        ("[+10 CW, -10 CCW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(10.0, True), _make_lat_ring_36(-10.0, False)]}),
        ("[+10 CW, -10 CW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(10.0, True), _make_lat_ring_36(-10.0, True)]}),
    ]:
        got_combo = _geodesic_geom_area(GEO_SPHERE, poly)
        assert abs(got_combo - expected_m10_p10) / expected_m10_p10 < 1e-9, f"{label}: got {got_combo}"
    for label, poly in [
        ("[-10 CW, +10 CCW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(-10.0, True), _make_lat_ring_36(10.0, False)]}),
        ("[-10 CW, +10 CW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(-10.0, True), _make_lat_ring_36(10.0, True)]}),
        ("[+10 CCW, -10 CW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(10.0, False), _make_lat_ring_36(-10.0, True)]}),
    ]:
        assert _geodesic_geom_area(GEO_SPHERE, poly) < -1e6, f"{label} should be negative oversized"
        assert not _validate_area_input(poly, 350.0)[0], f"{label} should fail validation"

    # Validation must recognize all 5 valid zonal bands (never INVALID_INPUT_DIFF)
    for label, poly in [
        ("[-10,+10]", band_m10_p10),
        ("[-10,+20]", band_m10_p20),
        ("[-20,+10]", band_m20_p10),
        ("[-50,-10]", band_m50_m10),
        ("[80,85]", band_p80_p85),
    ]:
        ok, reason = _validate_area_input(poly, 350.0)
        assert ok, f"{label} falsely rejected as invalid: {reason}"

    # evaluate_area with exact sphere result must never be SUSPECTED_TURF_BUG:
    # [-10,+10] has 0.434% genuine sphere-vs-WGS84 equatorial diff -> EXPECTED_MODEL_DIFF (rel_err_sphere < 1e-12);
    # [-50,-10] has 0.112% sphere-vs-WGS84 diff (< 0.2%) -> PASS; buggy 0.0 -> SUSPECTED_TURF_BUG.
    ev_eq = evaluate_area({"geojson": band_m10_p10}, TurfResult(ok=True, result=expected_m10_p10))
    assert ev_eq.verdict == Verdict.EXPECTED_MODEL_DIFF, f"[-10,+10] verdict: {ev_eq.verdict} ({ev_eq.summary})"
    assert ev_eq.metrics["rel_err_sphere"] < 1e-12
    ev_south = evaluate_area({"geojson": band_m50_m10}, TurfResult(ok=True, result=expected_m50_m10))
    assert ev_south.verdict == Verdict.PASS, f"[-50,-10] verdict: {ev_south.verdict} ({ev_south.summary})"
    assert ev_south.metrics["rel_err_sphere"] < 1e-12
    ev_zero = evaluate_area({"geojson": band_m10_p10}, TurfResult(ok=True, result=0.0))
    assert ev_zero.verdict == Verdict.SUSPECTED_TURF_BUG

    # Oversized holes (regular, polar+square, band+huge-square) must stay rejected (zero regression)
    oversized_regular = {
        "type": "Polygon",
        "coordinates": [
            [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]],
            [[-1.0, -1.0], [-1.0, 2.0], [2.0, 2.0], [2.0, -1.0], [-1.0, -1.0]],
        ],
    }
    oversized_polar = {
        "type": "Polygon",
        "coordinates": [
            _make_lat_ring_36(89.0, False),
            [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]],
        ],
    }
    oversized_in_band = {
        "type": "Polygon",
        "coordinates": [
            _make_lat_ring_36(-1.0, False),
            _make_lat_ring_36(1.0, True),
            [[0.0, -40.0], [90.0, -40.0], [90.0, 40.0], [0.0, 40.0], [0.0, -40.0]],
        ],
    }
    assert _geodesic_geom_area(GEO_SPHERE, oversized_regular) < -1e6
    assert _geodesic_geom_area(GEO_SPHERE, oversized_polar) < -1e6
    assert _geodesic_geom_area(GEO_SPHERE, oversized_in_band) < -1e6
    assert not _validate_area_input(oversized_regular, 3.0)[0]
    assert not _validate_area_input(oversized_polar, 350.0)[0]
    assert not _validate_area_input(oversized_in_band, 350.0)[0]

    # Same-hemisphere oversized polar holes must remain negative and rejected as INVALID_INPUT_DIFF
    for label, oversized_same_hemi in [
        ("[+85N CCW, +80N CW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(85.0, False), _make_lat_ring_36(80.0, True)]}),
        ("[-85S CW, -80S CCW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(-85.0, True), _make_lat_ring_36(-80.0, False)]}),
        ("[-50S CW, -10S CCW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(-50.0, True), _make_lat_ring_36(-10.0, False)]}),
    ]:
        area_val = _geodesic_geom_area(GEO_SPHERE, oversized_same_hemi)
        assert area_val < -1e6, f"{label} expected < -1e6, got {area_val}"
        ok, _ = _validate_area_input(oversized_same_hemi, 350.0)
        assert not ok, f"{label} should be rejected by _validate_area_input"
        ev_invalid = evaluate_area({"geojson": oversized_same_hemi}, TurfResult(ok=True, result=0.0))
        assert ev_invalid.verdict == Verdict.INVALID_INPUT_DIFF, (
            f"{label} expected INVALID_INPUT_DIFF, got {ev_invalid.verdict} ({ev_invalid.summary})"
        )

    # Northern complement zonal band [+85N CW, +80N CCW] is valid and matches expected_p80_p85
    north_complement_band = {
        "type": "Polygon",
        "coordinates": [_make_lat_ring_36(85.0, True), _make_lat_ring_36(80.0, False)],
    }
    ok_comp, reason_comp = _validate_area_input(north_complement_band, 350.0)
    assert ok_comp, f"[+85N CW, +80N CCW] falsely rejected: {reason_comp}"
    got_comp = _geodesic_geom_area(GEO_SPHERE, north_complement_band)
    assert abs(got_comp - expected_p80_p85) / expected_p80_p85 < 1e-9, (
        f"[+85N CW, +80N CCW]: got {got_comp} vs {expected_p80_p85}"
    )

    # Unclosed 3-point polar ring and unclosed 4-point antimeridian ring CD / north-info checks
    from oracles import _geodesic_ring_north_info

    unclosed_polar_3 = [[0.0, 80.0], [120.0, 81.0], [-120.0, 82.0]]
    closed_polar_3 = [*unclosed_polar_3, unclosed_polar_3[0]]
    cd_unclosed_polar_3 = _chamberlain_duquette_ring_area(unclosed_polar_3)
    cd_closed_polar_3 = _chamberlain_duquette_ring_area(closed_polar_3)
    assert cd_unclosed_polar_3 > 0.0
    assert cd_unclosed_polar_3 == cd_closed_polar_3
    d2r = math.pi / 180.0
    factor = (TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M) / 2.0
    wrongly_unwrapped_lons = [0.0, 120.0, 240.0]
    wrongly_unwrapped_cd = abs(
        sum(
            (wrongly_unwrapped_lons[(i + 2) % 3] * d2r - wrongly_unwrapped_lons[i] * d2r)
            * math.sin(unclosed_polar_3[(i + 1) % 3][1] * d2r)
            for i in range(3)
        )
        * factor
    )
    assert cd_unclosed_polar_3 != wrongly_unwrapped_cd
    info_unclosed_ccw = _geodesic_ring_north_info(GEO_SPHERE, unclosed_polar_3)
    info_closed_ccw = _geodesic_ring_north_info(GEO_SPHERE, closed_polar_3)
    assert info_unclosed_ccw == info_closed_ccw
    assert abs(info_unclosed_ccw[1] - 360.0) < 1e-9
    info_unclosed_cw = _geodesic_ring_north_info(GEO_SPHERE, list(reversed(unclosed_polar_3)))
    assert abs(info_unclosed_cw[1] + 360.0) < 1e-9
    assert abs(info_unclosed_cw[0] - info_unclosed_ccw[0]) / info_unclosed_ccw[0] < 1e-12

    unclosed_am_4 = [[179.0, 0.0], [-179.0, 0.0], [-179.0, 1.0], [179.0, 1.0]]
    closed_am_4 = [*unclosed_am_4, unclosed_am_4[0]]
    shifted_am_4 = [[179.0, 0.0], [181.0, 0.0], [181.0, 1.0], [179.0, 1.0], [179.0, 0.0]]
    unclosed_am_4_closing_jump = [[179.0, 1.0], [179.0, 0.0], [-179.0, 0.0], [-179.0, 1.0]]
    cd_shifted_am_4 = _chamberlain_duquette_ring_area(shifted_am_4)
    cd_unclosed_am_4 = _chamberlain_duquette_ring_area(unclosed_am_4)
    cd_closed_am_4 = _chamberlain_duquette_ring_area(closed_am_4)
    cd_unclosed_am_4_closing = _chamberlain_duquette_ring_area(unclosed_am_4_closing_jump)
    assert cd_unclosed_am_4 == cd_closed_am_4
    assert abs(cd_unclosed_am_4 - cd_shifted_am_4) / cd_shifted_am_4 < 1e-12
    assert abs(cd_unclosed_am_4_closing - cd_shifted_am_4) / cd_shifted_am_4 < 1e-12


def test_area_unwrapped_polar_rings_and_same_winding_complement_bands() -> None:
    """Unwrapped [0..360] polar rings & same-winding complement zonal bands."""
    from oracles import _ring_is_polar_enclosing

    unwrap_30n = [[0.0, 30.0], [120.0, 30.0], [240.0, 30.0], [360.0, 30.0], [0.0, 30.0]]
    unwrap_30n_cw = list(reversed(unwrap_30n))
    unwrap_neg_30n_cw = [[0.0, 30.0], [-120.0, 30.0], [-240.0, 30.0], [-360.0, 30.0], [0.0, 30.0]]
    unwrap_m30s = [[0.0, -30.0], [120.0, -30.0], [240.0, -30.0], [360.0, -30.0], [0.0, -30.0]]
    wrap_m30s_cw = [[0.0, -30.0], [-120.0, -30.0], [120.0, -30.0], [0.0, -30.0]]
    wrap_60n_cw = [[0.0, 60.0], [-120.0, 60.0], [120.0, 60.0], [0.0, 60.0]]
    wrap_60n_ccw = list(reversed(wrap_60n_cw))
    wrap_30n_ccw = [[0.0, 30.0], [120.0, 30.0], [-120.0, 30.0], [0.0, 30.0]]
    wrap_30n_cw = list(reversed(wrap_30n_ccw))
    unwrap_60n_cw = [[360.0, 60.0], [240.0, 60.0], [120.0, 60.0], [0.0, 60.0], [360.0, 60.0]]
    half_hemi_rect = [[0.0, 0.0], [180.0, 0.0], [180.0, 10.0], [0.0, 10.0], [0.0, 0.0]]

    # 1. _ring_is_polar_enclosing recognizes unwrapped polar rings & rejects non-polar +-180 rect
    assert _ring_is_polar_enclosing(unwrap_30n)
    assert _ring_is_polar_enclosing(unwrap_30n_cw)
    assert _ring_is_polar_enclosing(unwrap_neg_30n_cw)
    assert _ring_is_polar_enclosing(unwrap_60n_cw)
    assert not _ring_is_polar_enclosing(half_hemi_rect)

    # 2. Unwrapped 30N CW / -30S CCW cross-equator bands (~347.64e12 m^2), and oversized CCW 30N rejection
    expected_30n_30s = 347638756128004.56
    for label, poly in [
        ("unwrap30NCw+wrapM30S", {"type": "Polygon", "coordinates": [unwrap_30n_cw, wrap_m30s_cw]}),
        ("unwrap30NCw+unwrapM30S", {"type": "Polygon", "coordinates": [unwrap_30n_cw, unwrap_m30s]}),
        ("unwrapM30S+wrap30NCw", {"type": "Polygon", "coordinates": [unwrap_m30s, wrap_30n_cw]}),
    ]:
        got = _geodesic_geom_area(GEO_SPHERE, poly)
        assert abs(got - expected_30n_30s) / expected_30n_30s < 1e-9, f"{label}: got {got}"
        ok, reason = _validate_area_input(poly, 360.0)
        assert ok, f"{label} falsely rejected: {reason}"
        ev_bug = evaluate_area({"geojson": poly}, TurfResult(ok=True, result=0.0))
        assert ev_bug.verdict == Verdict.SUSPECTED_TURF_BUG
        ev_ok = evaluate_area({"geojson": poly}, TurfResult(ok=True, result=got))
        assert ev_ok.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF)

    for label, poly in [
        ("unwrap30NCcw+wrapM30S", {"type": "Polygon", "coordinates": [unwrap_30n, wrap_m30s_cw]}),
        ("unwrap30NCcw+unwrapM30S", {"type": "Polygon", "coordinates": [unwrap_30n, unwrap_m30s]}),
    ]:
        assert _geodesic_geom_area(GEO_SPHERE, poly) < -1e6, f"{label} should be negative oversized"
        assert not _validate_area_input(poly, 360.0)[0], f"{label} should fail validation"
        ev_inv = evaluate_area({"geojson": poly}, TurfResult(ok=True, result=0.0))
        assert ev_inv.verdict == Verdict.INVALID_INPUT_DIFF, f"{label}: expected INVALID_INPUT_DIFF, got {ev_inv.verdict}"

    # 3. Same-winding & unwrapped northern/southern complement zonal bands (~65.53e12, 2.89e12, 151.18e12)
    expected_30n_60n = 65528749560031.44
    expected_p80_p85 = 2889739610473.1875
    expected_m50_m10 = 151176196627964.75
    for label, poly, expected in [
        ("wrap [60N CW, 30N CCW]", {"type": "Polygon", "coordinates": [wrap_60n_cw, wrap_30n_ccw]}, expected_30n_60n),
        ("wrap same-winding [60N CW, 30N CW]", {"type": "Polygon", "coordinates": [wrap_60n_cw, wrap_30n_cw]}, expected_30n_60n),
        ("unwrap [60N CW, 30N CCW]", {"type": "Polygon", "coordinates": [unwrap_60n_cw, unwrap_30n]}, expected_30n_60n),
        ("unwrap same-winding [60N CW, 30N CW]", {"type": "Polygon", "coordinates": [unwrap_60n_cw, unwrap_30n_cw]}, expected_30n_60n),
        ("36pt same-winding [85N CW, 80N CW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(85.0, True), _make_lat_ring_36(80.0, True)]}, expected_p80_p85),
        ("36pt same-winding [-50S CCW, -10S CCW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(-50.0, False), _make_lat_ring_36(-10.0, False)]}, expected_m50_m10),
    ]:
        got = _geodesic_geom_area(GEO_SPHERE, poly)
        assert abs(got - expected) / expected < 1e-9, f"{label}: got {got} vs {expected}"
        ok, reason = _validate_area_input(poly, 360.0)
        assert ok, f"{label} falsely rejected: {reason}"
        ev_bug = evaluate_area({"geojson": poly}, TurfResult(ok=True, result=0.0))
        assert ev_bug.verdict == Verdict.SUSPECTED_TURF_BUG, f"{label}: 0.0 should be BUG, got {ev_bug.verdict}"
        ev_ok = evaluate_area({"geojson": poly}, TurfResult(ok=True, result=got))
        assert ev_ok.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF)

    # 4. Same-hemisphere oversized polar holes remain < -1e6 and INVALID_INPUT_DIFF
    for label, poly in [
        ("[+60N CCW, +30N CW]", {"type": "Polygon", "coordinates": [wrap_60n_ccw, wrap_30n_cw]}),
        ("[+60N CCW, +30N CCW]", {"type": "Polygon", "coordinates": [wrap_60n_ccw, wrap_30n_ccw]}),
        ("[+85N CCW, +80N CW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(85.0, False), _make_lat_ring_36(80.0, True)]}),
        ("[-85S CW, -80S CCW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(-85.0, True), _make_lat_ring_36(-80.0, False)]}),
        ("[-50S CW, -10S CCW]", {"type": "Polygon", "coordinates": [_make_lat_ring_36(-50.0, True), _make_lat_ring_36(-10.0, False)]}),
    ]:
        assert _geodesic_geom_area(GEO_SPHERE, poly) < -1e6, f"{label} should be negative"
        assert not _validate_area_input(poly, 350.0)[0], f"{label} should fail validation"
        ev_inv = evaluate_area({"geojson": poly}, TurfResult(ok=True, result=0.0))
        assert ev_inv.verdict == Verdict.INVALID_INPUT_DIFF, f"{label}: expected INVALID_INPUT_DIFF, got {ev_inv.verdict}"


def test_area_large_nonpolar_commutativity_equator_and_360_holes() -> None:
    """Findings #3 & #5: >2*pi non-polar rings, commutative multi-polar holes, equator symmetry, [0,360] holes."""
    # 1. >2*pi non-polar ring (both non-AM and rotated across +-180) with hole
    huge_no_am = [
        [-170.0, -80.0], [-60.0, -80.0], [60.0, -80.0], [170.0, -80.0],
        [170.0, 80.0], [60.0, 80.0], [-60.0, 80.0], [-170.0, 80.0], [-170.0, -80.0],
    ]
    huge_cross_am = [
        [-150.0, -80.0], [-40.0, -80.0], [80.0, -80.0], [-170.0, -80.0],
        [-170.0, 80.0], [80.0, 80.0], [-40.0, 80.0], [-150.0, 80.0], [-150.0, -80.0],
    ]
    center_hole = [[-40.0, -20.0], [-40.0, 20.0], [40.0, 20.0], [40.0, -20.0], [-40.0, -20.0]]

    a_no_am = _geodesic_ring_area(GEO_SPHERE, huge_no_am)
    a_no_am_cw = _geodesic_ring_area(GEO_SPHERE, list(reversed(huge_no_am)))
    a_cross_am = _geodesic_ring_area(GEO_SPHERE, huge_cross_am)
    assert a_no_am > 4.7e14
    assert abs(a_no_am - a_no_am_cw) / a_no_am < 1e-12
    assert abs(a_no_am - a_cross_am) / a_no_am < 1e-12

    for label, poly, jump in [
        ("hugeNoAM_withHole", {"type": "Polygon", "coordinates": [huge_no_am, center_hole]}, 120.0),
        ("hugeCrossAM_withHole", {"type": "Polygon", "coordinates": [huge_cross_am, center_hole]}, 250.0),
    ]:
        got = _geodesic_geom_area(GEO_SPHERE, poly)
        assert got > 4.3e14, f"{label} expected > 4.3e14, got {got}"
        ok, reason = _validate_area_input(poly, jump)
        assert ok, f"{label} falsely rejected: {reason}"
        ev_bug = evaluate_area({"geojson": poly}, TurfResult(ok=True, result=0.0))
        assert ev_bug.verdict == Verdict.SUSPECTED_TURF_BUG
        ev_ok = evaluate_area({"geojson": poly}, TurfResult(ok=True, result=got))
        assert ev_ok.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF)

    # 2. Multi-polar-hole commutativity & equator mirror symmetry
    r30n_ccw = [[0.0, 30.0], [120.0, 30.0], [-120.0, 30.0], [0.0, 30.0]]
    r30n_cw = list(reversed(r30n_ccw))
    r30s_cw = [[0.0, -30.0], [-120.0, -30.0], [120.0, -30.0], [0.0, -30.0]]
    r30s_ccw = list(reversed(r30s_cw))
    r60n_cw = [[0.0, 60.0], [-120.0, 60.0], [120.0, 60.0], [0.0, 60.0]]
    r60s_ccw = [[0.0, -60.0], [120.0, -60.0], [-120.0, -60.0], [0.0, -60.0]]
    req_cw = [[0.0, 0.0], [-120.0, 0.0], [120.0, 0.0], [0.0, 0.0]]
    req_ccw = list(reversed(req_cw))

    a_order1 = _geodesic_geom_area(GEO_SPHERE, {"type": "Polygon", "coordinates": [r30n_ccw, r60n_cw, r60s_ccw]})
    a_order2 = _geodesic_geom_area(GEO_SPHERE, {"type": "Polygon", "coordinates": [r30n_ccw, r60s_ccw, r60n_cw]})
    assert abs(a_order1 - a_order2) < 1e-6

    assert _geodesic_geom_area(GEO_SPHERE, {"type": "Polygon", "coordinates": [r30n_ccw, req_cw]}) < -1e6
    assert _geodesic_geom_area(GEO_SPHERE, {"type": "Polygon", "coordinates": [r30s_cw, req_ccw]}) < -1e6
    assert not _validate_area_input({"type": "Polygon", "coordinates": [r30n_ccw, req_cw]}, 240.0)[0]
    assert not _validate_area_input({"type": "Polygon", "coordinates": [r30s_cw, req_ccw]}, 240.0)[0]

    comp_n = _geodesic_geom_area(GEO_SPHERE, {"type": "Polygon", "coordinates": [r30n_cw, req_ccw]})
    comp_s = _geodesic_geom_area(GEO_SPHERE, {"type": "Polygon", "coordinates": [r30s_ccw, req_cw]})
    assert comp_n > 1.7e14 and abs(comp_n - comp_s) / comp_n < 1e-12

    # 3. [0, 360] holed polygon validation (valid accepted, outside hole still rejected)
    poly_360_holed = {
        "type": "Polygon",
        "coordinates": [
            [[350.0, 0.0], [10.0, 0.0], [10.0, 10.0], [350.0, 10.0], [350.0, 0.0]],
            [[355.0, 2.0], [355.0, 8.0], [5.0, 8.0], [5.0, 2.0], [355.0, 2.0]],
        ],
    }
    ok_360, reason_360 = _validate_area_input(poly_360_holed, 340.0)
    assert ok_360, f"[0,360] holed polygon falsely rejected: {reason_360}"
    a_360 = _geodesic_geom_area(GEO_SPHERE, poly_360_holed)
    assert evaluate_area({"geojson": poly_360_holed}, TurfResult(ok=True, result=0.0)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_area({"geojson": poly_360_holed}, TurfResult(ok=True, result=a_360)).verdict in (
        Verdict.PASS,
        Verdict.EXPECTED_MODEL_DIFF,
    )

    poly_360_bad_hole = {
        "type": "Polygon",
        "coordinates": [
            [[350.0, 0.0], [10.0, 0.0], [10.0, 10.0], [350.0, 10.0], [350.0, 0.0]],
            [[330.0, 2.0], [330.0, 8.0], [340.0, 8.0], [340.0, 2.0], [330.0, 2.0]],
        ],
    }
    assert not _validate_area_input(poly_360_bad_hole, 340.0)[0]


def test_area_full_globe_unclosed_polar_and_equator_deadband() -> None:
    """Blocker 1 (4*pi wrap guard), Blocker 2 (unclosed 3-pt polar ring), & lat=-5e-11 equator deadband."""
    from oracles import GEO_WGS84

    def _make_rect_ring(lons: list[float], lat: float) -> list[list[float]]:
        ring = [[x, -lat] for x in lons] + [[x, lat] for x in reversed(lons)]
        ring.append([ring[0][0], ring[0][1]])
        return ring

    # 1. Strictly interior near-full-globe antimeridian polygons + full-globe masks (GEO_SPHERE & GEO_WGS84)
    near_full_9 = _make_rect_ring(
        [-159.99999999999997, -120.0, -80.0, -40.0, 0.0, 40.0, 80.0, 120.0, 160.0, -160.00000000000003],
        89.99999999999999,
    )
    lons_16 = [-159.99999999999997]
    for i in range(1, 16):
        lon = -160.0 + (i * 360.0) / 16.0
        if lon > 180.0:
            lon -= 360.0
        lons_16.append(lon)
    lons_16.append(-160.00000000000003)
    near_full_16 = _make_rect_ring(lons_16, 89.99999999999999)

    world_360_4seg = _make_rect_ring([0.0, 90.0, 180.0, 270.0, 360.0], 90.0)
    world_360_6seg = _make_rect_ring([0.0, 60.0, 120.0, 180.0, 240.0, 300.0, 360.0], 90.0)
    world_180_4seg = _make_rect_ring([-180.0, -90.0, 0.0, 90.0, 180.0], 90.0)
    hole_10x20 = [[10.0, -10.0], [10.0, 10.0], [20.0, 10.0], [20.0, -10.0], [10.0, -10.0]]

    for model_name, geod in [("GEO_SPHERE", GEO_SPHERE), ("GEO_WGS84", GEO_WGS84)]:
        area0 = float(geod.Polygon(False).area0)
        hole_area = _geodesic_ring_area(geod, hole_10x20)
        expected_with_hole = area0 - hole_area

        for label, ring in [
            ("near_full_9", near_full_9),
            ("near_full_16", near_full_16),
            ("world_360_4seg", world_360_4seg),
            ("world_360_6seg", world_360_6seg),
            ("world_180_4seg", world_180_4seg),
        ]:
            got_ring = _geodesic_ring_area(geod, ring)
            assert abs(got_ring - area0) / area0 < 1e-12, (
                f"{model_name} {label}: got {got_ring}, expected {area0}"
            )
            got_with_hole = _geodesic_geom_area(geod, {"type": "Polygon", "coordinates": [ring, hole_10x20]})
            assert got_with_hole > 5.07e14 and abs(got_with_hole - expected_with_hole) / expected_with_hole < 1e-12, (
                f"{model_name} {label}+hole: got {got_with_hole}, expected {expected_with_hole}"
            )

    # Full-globe with hole evaluate_area checks
    for label, ring in [("world_360_4seg", world_360_4seg), ("world_360_6seg", world_360_6seg)]:
        poly = {"type": "Polygon", "coordinates": [ring, hole_10x20]}
        got_sphere = _geodesic_geom_area(GEO_SPHERE, poly)
        assert evaluate_area({"geojson": poly}, TurfResult(ok=True, result=0.0)).verdict == Verdict.SUSPECTED_TURF_BUG
        assert evaluate_area({"geojson": poly}, TurfResult(ok=True, result=got_sphere)).verdict in (
            Verdict.PASS,
            Verdict.EXPECTED_MODEL_DIFF,
        )

    # 2. Unclosed 3-point polar ring matches closed ring (~1.305131e12 m^2, never inflated by area0/2)
    unclosed_polar_3 = [[0.0, 80.0], [120.0, 81.0], [-120.0, 82.0]]
    closed_polar_3 = [*unclosed_polar_3, unclosed_polar_3[0]]
    for model_name, geod in [("GEO_SPHERE", GEO_SPHERE), ("GEO_WGS84", GEO_WGS84)]:
        got_unclosed = _geodesic_ring_area(geod, unclosed_polar_3)
        got_closed = _geodesic_ring_area(geod, closed_polar_3)
        got_unclosed_cw = _geodesic_ring_area(geod, list(reversed(unclosed_polar_3)))
        assert abs(got_closed - 1.305131e12) / 1.305131e12 < 1e-2
        assert abs(got_unclosed - got_closed) / got_closed < 1e-12, (
            f"{model_name} unclosed 3-pt polar ring mismatch: {got_unclosed} vs {got_closed}"
        )
        assert abs(got_unclosed_cw - got_closed) / got_closed < 1e-12, (
            f"{model_name} unclosed 3-pt CW polar ring mismatch: {got_unclosed_cw} vs {got_closed}"
        )

    # 3. lat = -5e-11 near-equator hole aligns with Turf EQUATOR_CAP_EPS = 1e-12 * FOUR_PI (hemi = 0)
    r30n_ccw = [[0.0, 30.0], [120.0, 30.0], [-120.0, 30.0], [0.0, 30.0]]
    r30s_cw = [[0.0, -30.0], [-120.0, -30.0], [120.0, -30.0], [0.0, -30.0]]
    req_neg_cw = [[0.0, -5e-11], [-120.0, -5e-11], [120.0, -5e-11], [0.0, -5e-11]]
    req_pos_ccw = [[0.0, 5e-11], [120.0, 5e-11], [-120.0, 5e-11], [0.0, 5e-11]]
    for label, poly in [
        ("[30N CCW, -5e-11 CW]", {"type": "Polygon", "coordinates": [r30n_ccw, req_neg_cw]}),
        ("[30S CW, +5e-11 CCW]", {"type": "Polygon", "coordinates": [r30s_cw, req_pos_ccw]}),
    ]:
        area_val = _geodesic_geom_area(GEO_SPHERE, poly)
        assert area_val < -1e6, f"{label} expected negative oversized equator hole, got {area_val}"
        ev = evaluate_area({"geojson": poly}, TurfResult(ok=True, result=0.0))
        assert ev.verdict == Verdict.INVALID_INPUT_DIFF, f"{label} expected INVALID_INPUT_DIFF, got {ev.verdict}"


def test_evaluate_buffer_tight_tolerance_winding_and_domain_sync() -> None:
    """Finding #7: evaluate_buffer enforces 1e-5 tol, RFC 7946 winding, and spherical/AEQD domain sync."""
    from oracles import _aeqd_inverse, _check_rfc7946_winding
    from shapely.geometry import Point as ShpPoint
    from shapely.geometry.polygon import orient as shapely_orient

    # Helper: synthesize exact AEQD point buffer ring in lon/lat
    def synth_point_buffer(lon0: float, lat0: float, rad_km: float, steps: int = 8, cw: bool = False) -> dict:
        poly_proj = shapely_orient(ShpPoint(0.0, 0.0).buffer(rad_km * 1000.0, quad_segs=steps), sign=1.0)
        ring = [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in poly_proj.exterior.coords]
        if cw:
            ring.reverse()
        return feature(polygon_geom([ring]))

    # 1. Exact 10 km point buffer -> PASS; 0.05% radius error (previously hidden by 0.5%/0.1%) -> SUSPECTED_TURF_BUG
    exact_10km = synth_point_buffer(10.0, 45.0, 10.0, steps=8)
    ev_exact = evaluate_buffer(
        {"geom": point_geom(10.0, 45.0), "radius": 10.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=exact_10km),
    )
    assert ev_exact.verdict == Verdict.PASS, f"exact 10km failed: {ev_exact.summary}"

    buggy_005pct = synth_point_buffer(10.0, 45.0, 10.005, steps=8)  # 0.05% radial err, ~0.10% sym-diff err
    ev_005pct = evaluate_buffer(
        {"geom": point_geom(10.0, 45.0), "radius": 10.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=buggy_005pct),
    )
    assert ev_005pct.verdict == Verdict.SUSPECTED_TURF_BUG, f"0.05% bug slipped: {ev_005pct.summary}"

    # 2. RFC 7946 winding check catches CW outer ring and CCW hole ring
    cw_10km = synth_point_buffer(10.0, 45.0, 10.0, steps=8, cw=True)
    ev_cw = evaluate_buffer(
        {"geom": point_geom(10.0, 45.0), "radius": 10.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=cw_10km),
    )
    assert ev_cw.verdict == Verdict.SUSPECTED_TURF_BUG
    assert "winding" in ev_cw.summary.lower()

    holed_ccw_hole = feature(
        polygon_geom(
            [
                [[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]],
                [[0.5, 0.5], [1.5, 0.5], [1.5, 1.5], [0.5, 1.5], [0.5, 0.5]],
            ]
        )
    )
    assert _check_rfc7946_winding(holed_ccw_hole) is not None

    # 3. Out-of-domain radius >= pi*R/2 (19000 km at [90, 0] and 25000 km at [0, 0]):
    #    - CW-inverted ring around antipode MUST be caught as SUSPECTED_TURF_BUG
    #    - Returning UNDEFINED/None MUST PASS (no bogus 3.8x Earth planar comparison!)
    cw_antipode_19000 = synth_point_buffer(90.0, 0.0, 19000.0, steps=8)
    ev_19k_cw = evaluate_buffer(
        {"geom": point_geom(90.0, 0.0), "radius": 19000.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=cw_antipode_19000),
    )
    assert ev_19k_cw.verdict == Verdict.SUSPECTED_TURF_BUG, f"19000km CW slipped: {ev_19k_cw.summary}"
    assert "winding" in ev_19k_cw.summary.lower()

    ev_19k_undef = evaluate_buffer(
        {"geom": point_geom(90.0, 0.0), "radius": 19000.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=UNDEFINED),
    )
    assert ev_19k_undef.verdict == Verdict.PASS

    ev_25k_undef = evaluate_buffer(
        {"geom": point_geom(0.0, 0.0), "radius": 25000.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=UNDEFINED),
    )
    assert ev_25k_undef.verdict == Verdict.PASS

    # 4. Large polygon [10..170, -40..40] + 5000 km (distance < pi*R/2 but outer ring inverts CW):
    #    - Returning UNDEFINED -> PASS; returning CW ring -> SUSPECTED_TURF_BUG
    hemi_poly = polygon_geom([[[10.0, -40.0], [170.0, -40.0], [170.0, 40.0], [10.0, 40.0], [10.0, -40.0]]])
    ev_hemi_undef = evaluate_buffer(
        {"geom": hemi_poly, "radius": 5000.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=UNDEFINED),
    )
    assert ev_hemi_undef.verdict == Verdict.PASS, f"hemi overflow undef failed: {ev_hemi_undef.summary}"

    from oracles import _aeqd_forward
    from shapely.geometry import Polygon as ShpPolygon

    hemi_proj = ShpPolygon([_aeqd_forward(lon, lat, 90.0, 0.0) for lon, lat in hemi_poly["coordinates"][0]])
    hemi_buf_proj = shapely_orient(hemi_proj.buffer(5_000_000.0, quad_segs=8), sign=1.0)
    hemi_cw_ring = [list(_aeqd_inverse(float(x), float(y), 90.0, 0.0)) for x, y in hemi_buf_proj.exterior.coords]
    ev_hemi_cw = evaluate_buffer(
        {"geom": hemi_poly, "radius": 5000.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=feature(polygon_geom([hemi_cw_ring]))),
    )
    assert ev_hemi_cw.verdict == Verdict.SUSPECTED_TURF_BUG, f"hemi CW slipped: {ev_hemi_cw.summary}"
    assert "winding" in ev_hemi_cw.summary.lower()

    # 5. Wide polygon [-160..160, -40..40] + 5000 km leaving AEQD open disk (< pi*R) -> UNDEFINED is PASS
    wide_poly = polygon_geom([[[-160.0, -40.0], [160.0, -40.0], [160.0, 40.0], [-160.0, 40.0], [-160.0, -40.0]]])
    ev_wide_undef = evaluate_buffer(
        {"geom": wide_poly, "radius": 5000.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=UNDEFINED),
    )
    assert ev_wide_undef.verdict == Verdict.PASS

    # 6. Wide LineString [-120..120] + 10 km stays in-domain -> returning UNDEFINED is STILL SUSPECTED_TURF_BUG
    wide_line = linestring_geom([[-120.0, 0.0], [120.0, 0.0]])
    ev_wline_undef = evaluate_buffer(
        {"geom": wide_line, "radius": 10.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=UNDEFINED),
    )
    assert ev_wline_undef.verdict == Verdict.SUSPECTED_TURF_BUG


# ---------------------------------------------------------------------------
# Audit O1-O7 oracle hardening regression tests (pure-append)
# ---------------------------------------------------------------------------


def test_audit_o1_simplify_dropped_hole_and_winding_preserved() -> None:
    from oracles import check_winding_preserved

    ccw_outer = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]
    cw_outer = list(reversed(ccw_outer))
    near_edge_hole = [[0.02, 0.02], [0.02, 0.08], [0.08, 0.08], [0.08, 0.02], [0.02, 0.02]]
    cw_hole2 = [[4.0, 4.0], [4.0, 6.0], [6.0, 6.0], [6.0, 4.0], [4.0, 4.0]]
    ccw_hole2 = list(reversed(cw_hole2))

    # O1a: simplify drops a hole close enough to outer ring that boundary Hausdorff <= tolerance -> BUG
    holed_poly = polygon_geom([ccw_outer, near_edge_hole])
    dropped_hole_poly = polygon_geom([ccw_outer])
    ev_dropped = evaluate_simplify(
        {"geom": holed_poly, "tolerance": 0.2, "highQuality": True},
        TurfResult(ok=True, result=dropped_hole_poly),
    )
    assert ev_dropped.verdict == Verdict.SUSPECTED_TURF_BUG

    # O1b: check_winding_preserved must NOT silently return None when hole count differs
    orig_2holes = polygon_geom([ccw_outer, near_edge_hole, cw_hole2])
    out_1hole_flipped = polygon_geom([ccw_outer, ccw_hole2])
    err_drop_and_flip = check_winding_preserved(orig_2holes, out_1hole_flipped)
    assert err_drop_and_flip is not None and "flipped" in err_drop_and_flip

    err_drop_only = check_winding_preserved(holed_poly, dropped_hole_poly)
    assert err_drop_only is not None

    err_drop_and_outer_flip = check_winding_preserved(holed_poly, polygon_geom([cw_outer]))
    assert err_drop_and_outer_flip is not None and "outer" in err_drop_and_outer_flip

    # Micro 1e-14 x 1e-14 polygon flipped CCW -> CW must not be ignored by 1e-18 area floor
    tiny_ccw = [[0.0, 0.0], [1e-14, 0.0], [1e-14, 1e-14], [0.0, 1e-14], [0.0, 0.0]]
    tiny_cw = list(reversed(tiny_ccw))
    assert check_winding_preserved(polygon_geom([tiny_ccw]), polygon_geom([tiny_cw])) is not None


def test_audit_o2_overlay_winding_and_tight_tolerance() -> None:
    ccw_outer = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]
    cw_outer = list(reversed(ccw_outer))
    cw_hole = [[4.0, 4.0], [4.0, 4.02], [4.02, 4.02], [4.02, 4.0], [4.0, 4.0]]
    ccw_hole = list(reversed(cw_hole))
    teleported_hole = [[6.0, 6.0], [6.0, 6.02], [6.02, 6.02], [6.02, 6.0], [6.0, 6.0]]
    collapsed_hole = [[4.0, 4.0], [4.0, 4.002], [4.002, 4.002], [4.002, 4.0], [4.0, 4.0]]

    sq_ccw = polygon_geom([ccw_outer])
    # O2a: RFC 7946 winding violation in evaluate_overlay (CW outer or CCW hole) -> BUG
    ev_cw_outer = evaluate_overlay(
        "intersect",
        {"geom1": sq_ccw, "geom2": sq_ccw},
        TurfResult(ok=True, result=feature(polygon_geom([cw_outer]))),
    )
    assert ev_cw_outer.verdict == Verdict.SUSPECTED_TURF_BUG

    holed_4e6 = polygon_geom([ccw_outer, cw_hole])
    ev_ccw_hole = evaluate_overlay(
        "intersect",
        {"geom1": holed_4e6, "geom2": holed_4e6},
        TurfResult(ok=True, result=feature(polygon_geom([ccw_outer, ccw_hole]))),
    )
    assert ev_ccw_hole.verdict == Verdict.SUSPECTED_TURF_BUG

    # O2b: Tightened planar tolerance catches teleported or collapsed 4e-6 hole (same hole count = 1!)
    ev_teleport = evaluate_overlay(
        "intersect",
        {"geom1": holed_4e6, "geom2": holed_4e6},
        TurfResult(ok=True, result=feature(polygon_geom([ccw_outer, teleported_hole]))),
    )
    assert ev_teleport.verdict == Verdict.SUSPECTED_TURF_BUG

    ev_collapse = evaluate_overlay(
        "intersect",
        {"geom1": holed_4e6, "geom2": holed_4e6},
        TurfResult(ok=True, result=feature(polygon_geom([ccw_outer, collapsed_hole]))),
    )
    assert ev_collapse.verdict == Verdict.SUSPECTED_TURF_BUG

    # Valid RFC 7946 overlay remains PASS
    ev_ok = evaluate_overlay(
        "intersect",
        {"geom1": holed_4e6, "geom2": holed_4e6},
        TurfResult(ok=True, result=feature(holed_4e6)),
    )
    assert ev_ok.verdict == Verdict.PASS


def test_audit_o2_convex_spurious_hole_and_cw_model_diff() -> None:
    from oracles import evaluate_convex

    pts_fc = feature_collection(
        [
            feature(point_geom(0.0, 0.0)),
            feature(point_geom(10.0, 0.0)),
            feature(point_geom(10.0, 10.0)),
            feature(point_geom(0.0, 10.0)),
            feature(point_geom(5.0, 5.0)),
        ]
    )
    ccw_outer = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]
    cw_outer = list(reversed(ccw_outer))
    tiny_hole = [[4.0, 4.0], [4.0, 4.01], [4.01, 4.01], [4.01, 4.0], [4.0, 4.0]]

    # Spurious interior hole inside convex hull (area ratio 1e-6 < 1e-5!) -> SUSPECTED_TURF_BUG
    ev_hole = evaluate_convex(
        {"geojson": pts_fc},
        TurfResult(ok=True, result=feature(polygon_geom([ccw_outer, tiny_hole]))),
    )
    assert ev_hole.verdict == Verdict.SUSPECTED_TURF_BUG

    # Exact CW hull (concaveman/snapshot convention per DECISIONS.md) -> EXPECTED_MODEL_DIFF
    ev_cw = evaluate_convex(
        {"geojson": pts_fc},
        TurfResult(ok=True, result=feature(polygon_geom([cw_outer]))),
    )
    assert ev_cw.verdict == Verdict.EXPECTED_MODEL_DIFF

    # Exact CCW hull -> PASS
    ev_ccw = evaluate_convex(
        {"geojson": pts_fc},
        TurfResult(ok=True, result=feature(polygon_geom([ccw_outer]))),
    )
    assert ev_ccw.verdict == Verdict.PASS


def test_audit_o3_unkink_polygon_lobe_drop_hole_drop_and_winding() -> None:
    # Symmetric bowtie: left lobe (CCW, area=25) + right lobe (CW, area=25)
    bowtie = polygon_geom([[[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0], [0.0, 0.0]]])
    left_ccw = [[0.0, 0.0], [5.0, 5.0], [0.0, 10.0], [0.0, 0.0]]
    left_cw = list(reversed(left_ccw))
    right_cw = [[5.0, 5.0], [10.0, 10.0], [10.0, 0.0], [5.0, 5.0]]
    right_ccw = list(reversed(right_cw))

    # O3a: Dropping an entire 50% lobe must be SUSPECTED_TURF_BUG (not PASS!)
    ev_drop_lobe = evaluate_unkink_polygon(
        {"geom": feature(bowtie)},
        TurfResult(ok=True, result=feature_collection([feature(polygon_geom([left_ccw]))])),
    )
    assert ev_drop_lobe.verdict == Verdict.SUSPECTED_TURF_BUG

    # O3b: Bowtie with hole inside left lobe: dropping the hole -> SUSPECTED_TURF_BUG
    hole_in_left = [[1.0, 3.0], [1.0, 7.0], [3.0, 5.0], [1.0, 3.0]]
    bowtie_holed = polygon_geom([bowtie["coordinates"][0], hole_in_left])
    ev_drop_hole = evaluate_unkink_polygon(
        {"geom": feature(bowtie_holed)},
        TurfResult(
            ok=True,
            result=feature_collection(
                [feature(polygon_geom([left_ccw])), feature(polygon_geom([right_ccw]))]
            ),
        ),
    )
    assert ev_drop_hole.verdict == Verdict.SUSPECTED_TURF_BUG

    # Preserving the hole with RFC 7946 winding -> PASS; flipping hole CW -> CCW -> BUG
    ev_keep_hole_ok = evaluate_unkink_polygon(
        {"geom": feature(bowtie_holed)},
        TurfResult(
            ok=True,
            result=feature_collection(
                [feature(polygon_geom([left_ccw, hole_in_left])), feature(polygon_geom([right_ccw]))]
            ),
        ),
    )
    assert ev_keep_hole_ok.verdict == Verdict.PASS

    ev_flip_hole = evaluate_unkink_polygon(
        {"geom": feature(bowtie_holed)},
        TurfResult(
            ok=True,
            result=feature_collection(
                [
                    feature(polygon_geom([left_ccw, list(reversed(hole_in_left))])),
                    feature(polygon_geom([right_ccw])),
                ]
            ),
        ),
    )
    assert ev_flip_hole.verdict == Verdict.SUSPECTED_TURF_BUG

    # O3c: Flipping CCW valid square to CW -> BUG; flipping CCW bowtie lobe to CW -> BUG
    sq_ccw = polygon_geom([[[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 4.0], [0.0, 0.0]]])
    sq_cw = polygon_geom([list(reversed(sq_ccw["coordinates"][0]))])
    ev_valid_flip = evaluate_unkink_polygon(
        {"geom": feature(sq_ccw)},
        TurfResult(ok=True, result=feature_collection([feature(sq_cw)])),
    )
    assert ev_valid_flip.verdict == Verdict.SUSPECTED_TURF_BUG

    ev_bowtie_flip_ccw_lobe = evaluate_unkink_polygon(
        {"geom": feature(bowtie)},
        TurfResult(
            ok=True,
            result=feature_collection(
                [feature(polygon_geom([left_cw])), feature(polygon_geom([right_cw]))]
            ),
        ),
    )
    assert ev_bowtie_flip_ccw_lobe.verdict == Verdict.SUSPECTED_TURF_BUG

    # Simplepolygon snapshot output (CCW left + CW right) -> EXPECTED_MODEL_DIFF; both CCW -> PASS
    ev_sp = evaluate_unkink_polygon(
        {"geom": feature(bowtie)},
        TurfResult(
            ok=True,
            result=feature_collection(
                [feature(polygon_geom([left_ccw])), feature(polygon_geom([right_cw]))]
            ),
        ),
    )
    assert ev_sp.verdict == Verdict.EXPECTED_MODEL_DIFF

    ev_rfc = evaluate_unkink_polygon(
        {"geom": feature(bowtie)},
        TurfResult(
            ok=True,
            result=feature_collection(
                [feature(polygon_geom([left_ccw])), feature(polygon_geom([right_ccw]))]
            ),
        ),
    )
    assert ev_rfc.verdict == Verdict.PASS


def test_audit_o4_clean_coords_collection_recursion_and_tiny_area() -> None:
    sq1 = polygon_geom([[[0.0, 0.0], [2.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 4.0], [0.0, 0.0]]])
    sq1_clean = polygon_geom([[[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 4.0], [0.0, 0.0]]])
    sq1_teleported = polygon_geom([[[10.0, 10.0], [14.0, 10.0], [14.0, 14.0], [10.0, 14.0], [10.0, 10.0]]])

    # O4a: GeometryCollection & FeatureCollection recursion catches corrupted child instead of PASS
    gc_in = {"type": "GeometryCollection", "geometries": [sq1]}
    gc_bad = {"type": "GeometryCollection", "geometries": [sq1_teleported]}
    gc_good = {"type": "GeometryCollection", "geometries": [sq1_clean]}
    assert evaluate_clean_coords({"geom": gc_in}, TurfResult(ok=True, result=gc_bad)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_clean_coords({"geom": gc_in}, TurfResult(ok=True, result=gc_good)).verdict == Verdict.PASS

    line_bent = linestring_geom([[0.0, 0.0], [1.0, 1.0], [2.0, 0.0]])
    line_flat = linestring_geom([[0.0, 0.0], [2.0, 0.0]])
    fc_in = feature_collection([feature(line_bent)])
    fc_bad = feature_collection([feature(line_flat)])
    assert evaluate_clean_coords({"geom": fc_in}, TurfResult(ok=True, result=fc_bad)).verdict == Verdict.SUSPECTED_TURF_BUG

    # Consecutive duplicate left inside GeometryCollection child must also be caught
    line_dup = linestring_geom([[0.0, 0.0], [1.0, 0.0], [1.0, 0.0], [2.0, 0.0]])
    gc_dup = {"type": "GeometryCollection", "geometries": [line_dup]}
    assert evaluate_clean_coords({"geom": gc_dup}, TurfResult(ok=True, result=gc_dup)).verdict == Verdict.SUSPECTED_TURF_BUG

    # O4b: Tiny 1e-14 x 1e-14 polygon teleported (area=1e-28 << old 1e-18 floor) -> SUSPECTED_TURF_BUG
    tiny_orig = polygon_geom([[[0.0, 0.0], [1e-14, 0.0], [1e-14, 1e-14], [0.0, 1e-14], [0.0, 0.0]]])
    tiny_moved = polygon_geom(
        [[[1e-12, 1e-12], [1e-12 + 1e-14, 1e-12], [1e-12 + 1e-14, 1e-12 + 1e-14], [1e-12, 1e-12 + 1e-14], [1e-12, 1e-12]]]
    )
    ev_tiny = evaluate_clean_coords({"geom": feature(tiny_orig)}, TurfResult(ok=True, result=feature(tiny_moved)))
    assert ev_tiny.verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_o5_planar_distance_lower_bound_and_hole_edge() -> None:
    # O5a: pointToLineDistance(planar) returning 0.0 at ~39m or ~1,112km -> SUSPECTED_TURF_BUG
    eq_line = linestring_geom([[0.0, 0.0], [1.0, 0.0]])
    ev_39m_zero = evaluate_point_to_line_distance(
        {"point": point_geom(0.5, 3.5e-4), "line": eq_line, "method": "planar", "units": "meters"},
        TurfResult(ok=True, result=0.0),
    )
    assert ev_39m_zero.verdict == Verdict.SUSPECTED_TURF_BUG

    ev_1112km_zero = evaluate_point_to_line_distance(
        {"point": point_geom(0.5, 10.0), "line": eq_line, "method": "planar", "units": "meters"},
        TurfResult(ok=True, result=0.0),
    )
    assert ev_1112km_zero.verdict == Verdict.SUSPECTED_TURF_BUG

    # O5b: pointToPolygonDistance(planar) ignoring a hole edge ~11.1m away and returning -44.5m -> BUG
    holed_small = polygon_geom(
        [
            [[0.0, 0.0], [0.002, 0.0], [0.002, 0.002], [0.0, 0.002], [0.0, 0.0]],
            [[0.0005, 0.0005], [0.0005, 0.0015], [0.0015, 0.0015], [0.0015, 0.0005], [0.0005, 0.0005]],
        ]
    )
    pt_near_hole = point_geom(0.001, 0.0004)  # 0.0001 deg (~11.12m) from hole edge, 0.0004 deg (~44.48m) from outer edge
    ev_ignore_hole = evaluate_point_to_polygon_distance(
        {"point": pt_near_hole, "polygon": holed_small, "method": "planar", "units": "meters"},
        TurfResult(ok=True, result=-44.478),
    )
    assert ev_ignore_hole.verdict == Verdict.SUSPECTED_TURF_BUG

    # Returning near-zero (-0.001m) when 11.12m away -> SUSPECTED_TURF_BUG
    ev_below_lb = evaluate_point_to_polygon_distance(
        {"point": pt_near_hole, "polygon": holed_small, "method": "planar", "units": "meters"},
        TurfResult(ok=True, result=-0.001),
    )
    assert ev_below_lb.verdict == Verdict.SUSPECTED_TURF_BUG

    # Correct planar rhumb distance (-11.1195m) -> PASS
    exact_11m = -math.radians(0.0001) * TURF_EARTH_RADIUS_M
    ev_ok = evaluate_point_to_polygon_distance(
        {"point": pt_near_hole, "polygon": holed_small, "method": "planar", "units": "meters"},
        TurfResult(ok=True, result=exact_11m),
    )
    assert ev_ok.verdict == Verdict.PASS

    # O5c: Global [-180, 180] zonal segment / polygon must find true global rhumb min across multi-basin wrap
    zonal_line = linestring_geom([[-180.0, 0.0], [180.0, 0.0]])
    ev_zonal_on = evaluate_point_to_line_distance(
        {"point": point_geom(165.0, 0.0), "line": zonal_line, "method": "planar", "units": "meters"},
        TurfResult(ok=True, result=0.0),
    )
    assert ev_zonal_on.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF)
    assert ev_zonal_on.metrics["min_planar_rhumb_m"] < 1e-3

    zonal_poly = polygon_geom(
        [[[-180.0, -10.0], [180.0, -10.0], [180.0, 10.0], [-180.0, 10.0], [-180.0, -10.0]]]
    )
    exact_1deg_m = -math.radians(1.0) * TURF_EARTH_RADIUS_M
    ev_zonal_poly = evaluate_point_to_polygon_distance(
        {"point": point_geom(165.0, 9.0), "polygon": zonal_poly, "method": "planar", "units": "meters"},
        TurfResult(ok=True, result=exact_1deg_m),
    )
    assert ev_zonal_poly.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF)
    assert abs(ev_zonal_poly.metrics["min_planar_rhumb_m"] - abs(exact_1deg_m)) < 1.0


def test_audit_o6_area_tight_bypass_and_no_1m2_floor() -> None:
    # O6a: Dropped 4e-6 hole on non-AM/non-polar polygon must NOT bypass CD check via 1e-5 sphere gate
    poly_4e6_hole = polygon_geom(
        [
            [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]],
            [[0.499, 0.499], [0.499, 0.501], [0.501, 0.501], [0.501, 0.499], [0.499, 0.499]],
        ]
    )
    outer_only_cd = _chamberlain_duquette_geom_area(polygon_geom([poly_4e6_hole["coordinates"][0]]))
    ev_dropped_4e6 = evaluate_area(
        {"geojson": feature(poly_4e6_hole)},
        TurfResult(ok=True, result=outer_only_cd),
    )
    assert ev_dropped_4e6.verdict == Verdict.SUSPECTED_TURF_BUG

    exact_cd = _chamberlain_duquette_geom_area(poly_4e6_hole)
    ev_ok_4e6 = evaluate_area(
        {"geojson": feature(poly_4e6_hole)},
        TurfResult(ok=True, result=exact_cd),
    )
    assert ev_ok_4e6.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF)

    # O6b: Tiny ~1.16e-6 m^2 positive polygon returning 0.0 -> SUSPECTED_TURF_BUG (not hidden by 1.0 m^2 floor!)
    tiny_1e6_m2 = polygon_geom(
        [[[10.0, 20.0], [10.0 + 1e-8, 20.0], [10.0 + 1e-8, 20.0 + 1e-8], [10.0, 20.0 + 1e-8], [10.0, 20.0]]]
    )
    ev_tiny_zero = evaluate_area({"geojson": feature(tiny_1e6_m2)}, TurfResult(ok=True, result=0.0))
    assert ev_tiny_zero.verdict == Verdict.SUSPECTED_TURF_BUG

    tiny_cd = _chamberlain_duquette_geom_area(tiny_1e6_m2)
    ev_tiny_ok = evaluate_area({"geojson": feature(tiny_1e6_m2)}, TurfResult(ok=True, result=tiny_cd))
    assert ev_tiny_ok.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF)


def test_audit_o7_reference_kinks_dup_vertex_and_boolean_valid_nested_gc() -> None:
    # O7a: Valid square with consecutive duplicate vertex must have 0 reference kinks (not [(2,0)])
    sq_dup = polygon_geom([[[0.0, 0.0], [2.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]])
    pts, has_col = _reference_kinks(sq_dup)
    assert not has_col
    assert pts == []
    ev_kinks_ok = evaluate_kinks(
        {"geom": feature(sq_dup)},
        TurfResult(ok=True, result=feature_collection([])),
    )
    assert ev_kinks_ok.verdict == Verdict.PASS

    # O7b: booleanValid on nested_gc must ONLY return EXPECTED_MODEL_DIFF when Turf rejected (False/error),
    # NOT when Turf returned True!
    bowtie = polygon_geom([[[0.0, 0.0], [4.0, 4.0], [4.0, 0.0], [0.0, 4.0], [0.0, 0.0]]])
    nested_gc_invalid = {
        "type": "GeometryCollection",
        "geometries": [{"type": "GeometryCollection", "geometries": [bowtie]}],
    }
    nested_gc_valid = {
        "type": "GeometryCollection",
        "geometries": [{"type": "GeometryCollection", "geometries": [point_geom(1.0, 1.0)]}],
    }
    ev_invalid_true = evaluate_boolean_valid(
        {"geom": nested_gc_invalid}, ("nested_gc",), TurfResult(ok=True, result=True)
    )
    assert ev_invalid_true.verdict == Verdict.SUSPECTED_TURF_BUG

    ev_valid_true = evaluate_boolean_valid(
        {"geom": nested_gc_valid}, ("nested_gc",), TurfResult(ok=True, result=True)
    )
    assert ev_valid_true.verdict == Verdict.PASS

    ev_rejected_false = evaluate_boolean_valid(
        {"geom": nested_gc_valid}, ("nested_gc",), TurfResult(ok=True, result=False)
    )
    assert ev_rejected_false.verdict == Verdict.EXPECTED_MODEL_DIFF

    ev_rejected_err = evaluate_boolean_valid(
        {"geom": nested_gc_valid},
        ("nested_gc",),
        TurfResult(ok=False, error="nested GC not supported", error_type="Error"),
    )
    assert ev_rejected_err.verdict == Verdict.EXPECTED_MODEL_DIFF


def test_finding1_buffer_longitude_invariant_hemisphere_overflow_and_spherical_winding() -> None:
    """Finding 1: longitude-invariant hemisphere overflow & antimeridian/polar spherical winding."""
    from oracles import _aeqd_forward, _aeqd_inverse, _bbox_center, _check_rfc7946_winding, to_shapely
    from shapely.geometry import LineString as ShpLineString
    from shapely.geometry import Point as ShpPoint
    from shapely.geometry import Polygon as ShpPolygon
    from shapely.geometry.polygon import orient as shapely_orient

    def make_rect(lon0: float, half_w: float, half_h: float) -> dict:
        return polygon_geom(
            [
                [
                    [lon0 - half_w, -half_h],
                    [lon0 + half_w, -half_h],
                    [lon0 + half_w, half_h],
                    [lon0 - half_w, half_h],
                    [lon0 - half_w, -half_h],
                ]
            ]
        )

    def synth_aeqd_buffer(geom_dict: dict, rad_km: float, steps: int = 16, cw: bool = False) -> dict:
        orig = to_shapely(geom_dict)
        lon0, lat0 = _bbox_center(orig)
        if isinstance(orig, ShpPoint):
            proj_geom = ShpPoint(_aeqd_forward(float(orig.x), float(orig.y), lon0, lat0))
        elif isinstance(orig, ShpLineString):
            proj_geom = ShpLineString([_aeqd_forward(float(x), float(y), lon0, lat0) for x, y in orig.coords])
        else:
            assert isinstance(orig, ShpPolygon)
            proj_geom = ShpPolygon(
                [_aeqd_forward(float(x), float(y), lon0, lat0) for x, y in orig.exterior.coords]
            )
        pbuf = shapely_orient(proj_geom.buffer(rad_km * 1000.0, quad_segs=steps), sign=1.0)
        ring = [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y, *_ in pbuf.exterior.coords]
        if cw:
            ring.reverse()
        return feature(polygon_geom([ring]))

    all_lons = [-180.0, -135.0, -90.0, -45.0, 0.0, 10.0, 45.0, 60.0, 90.0, 135.0, 179.0]

    # 1. sq60_lon0_r9500 (steps=16 & 64), sq20_r9500, and rect120_r8000 (incl. lon0=60) across ALL longitudes:
    #    - Any returned geometry MUST be flagged SUSPECTED_TURF_BUG (with spherical winding violation)
    #    - Returning UNDEFINED MUST PASS at every longitude shift
    for steps in (16, 64):
        sq60_lon0 = make_rect(0.0, 30.0, 30.0)
        corrupted_sq60 = synth_aeqd_buffer(sq60_lon0, 9500.0, steps=steps)
        ev_bad = evaluate_buffer(
            {"geom": sq60_lon0, "radius": 9500.0, "units": "kilometers", "steps": steps},
            TurfResult(ok=True, result=corrupted_sq60),
        )
        assert ev_bad.verdict == Verdict.SUSPECTED_TURF_BUG, f"sq60 steps={steps} slipped: {ev_bad.summary}"
        assert "winding" in ev_bad.summary.lower()

        ev_undef = evaluate_buffer(
            {"geom": sq60_lon0, "radius": 9500.0, "units": "kilometers", "steps": steps},
            TurfResult(ok=True, result=UNDEFINED),
        )
        assert ev_undef.verdict == Verdict.PASS, f"sq60 steps={steps} undef failed: {ev_undef.summary}"

    for label, hw, hh, rad in [
        ("sq60_r9500", 30.0, 30.0, 9500.0),
        ("sq20_r9500", 10.0, 10.0, 9500.0),
        ("rect120_r8000", 60.0, 10.0, 8000.0),
        ("sq0.4_r10000_coarse", 0.2, 0.2, 10000.0),
    ]:
        steps = 8 if label == "sq0.4_r10000_coarse" else 16
        for lon0 in all_lons:
            geom = make_rect(lon0, hw, hh)
            ev_u = evaluate_buffer(
                {"geom": geom, "radius": rad, "units": "kilometers", "steps": steps},
                TurfResult(ok=True, result=UNDEFINED),
            )
            assert ev_u.verdict == Verdict.PASS, f"{label} lon0={lon0} UNDEFINED failed: {ev_u.summary}"

            corrupted = synth_aeqd_buffer(geom, rad, steps=steps)
            ev_c = evaluate_buffer(
                {"geom": geom, "radius": rad, "units": "kilometers", "steps": steps},
                TurfResult(ok=True, result=corrupted),
            )
            assert ev_c.verdict == Verdict.SUSPECTED_TURF_BUG, (
                f"{label} lon0={lon0} corrupted geom slipped: {ev_c.summary}"
            )

    # 2. Standalone _check_rfc7946_winding catches antimeridian-crossing overflow & reversed polar/AM rings,
    #    while accepting valid CCW antimeridian and polar rings
    sq60_bad = synth_aeqd_buffer(make_rect(0.0, 30.0, 30.0), 9500.0, steps=16)
    rect120_bad = synth_aeqd_buffer(make_rect(60.0, 60.0, 10.0), 8000.0, steps=16)
    assert _check_rfc7946_winding(sq60_bad) is not None
    assert _check_rfc7946_winding(rect120_bad) is not None

    am_ccw = synth_aeqd_buffer(point_geom(179.9, 0.0), 500.0, steps=16, cw=False)
    am_cw = synth_aeqd_buffer(point_geom(179.9, 0.0), 500.0, steps=16, cw=True)
    assert _check_rfc7946_winding(am_ccw) is None
    assert _check_rfc7946_winding(am_cw) is not None

    np_ccw = synth_aeqd_buffer(point_geom(0.0, 89.0), 500.0, steps=16, cw=False)
    np_cw = synth_aeqd_buffer(point_geom(0.0, 89.0), 500.0, steps=16, cw=True)
    assert _check_rfc7946_winding(np_ccw) is None
    assert _check_rfc7946_winding(np_cw) is not None

    sp_ccw = synth_aeqd_buffer(point_geom(0.0, -89.0), 500.0, steps=16, cw=False)
    sp_cw = synth_aeqd_buffer(point_geom(0.0, -89.0), 500.0, steps=16, cw=True)
    assert _check_rfc7946_winding(sp_ccw) is None
    assert _check_rfc7946_winding(sp_cw) is not None

    # Antimeridian and polar holes: CW hole passes, CCW hole caught
    am_outer_ring = synth_aeqd_buffer(point_geom(179.9, 0.0), 500.0, steps=16, cw=False)["geometry"]["coordinates"][0]
    am_hole_cw = synth_aeqd_buffer(point_geom(179.9, 0.0), 100.0, steps=16, cw=True)["geometry"]["coordinates"][0]
    am_hole_ccw = list(reversed(am_hole_cw))
    assert _check_rfc7946_winding(feature(polygon_geom([am_outer_ring, am_hole_cw]))) is None
    assert _check_rfc7946_winding(feature(polygon_geom([am_outer_ring, am_hole_ccw]))) is not None

    # 3. Valid wide LineString [-120..120] + 10 km stays PASS in evaluate_buffer
    wide_line = linestring_geom([[-120.0, 0.0], [120.0, 0.0]])
    wide_line_buf = synth_aeqd_buffer(wide_line, 10.0, steps=8, cw=False)
    ev_wl_ok = evaluate_buffer(
        {"geom": wide_line, "radius": 10.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=wide_line_buf),
    )
    assert ev_wl_ok.verdict == Verdict.PASS, f"wideLine valid buffer failed: {ev_wl_ok.summary}"

    ev_wl_undef = evaluate_buffer(
        {"geom": wide_line, "radius": 10.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=UNDEFINED),
    )
    assert ev_wl_undef.verdict == Verdict.SUSPECTED_TURF_BUG

    # 4. Blocker 1: Long AEQD edges (< 2*pi sr) must remain PASS (not falsely rejected as overflow)
    long_edge_cases = [
        ("line80_4000", linestring_geom([[-80.0, 0.0], [80.0, 0.0]]), 4000.0),
        (
            "rect160x40_2000",
            polygon_geom([[[-80.0, -20.0], [80.0, -20.0], [80.0, 20.0], [-80.0, 20.0], [-80.0, -20.0]]]),
            2000.0,
        ),
        (
            "rect160x10_3500",
            polygon_geom([[[-80.0, -5.0], [80.0, -5.0], [80.0, 5.0], [-80.0, 5.0], [-80.0, -5.0]]]),
            3500.0,
        ),
        (
            "poly200x80_0",
            polygon_geom([[[-100.0, -40.0], [100.0, -40.0], [100.0, 40.0], [-100.0, 40.0], [-100.0, -40.0]]]),
            0.0,
        ),
        (
            "poly200x80_-500",
            polygon_geom([[[-100.0, -40.0], [100.0, -40.0], [100.0, 40.0], [-100.0, 40.0], [-100.0, -40.0]]]),
            -500.0,
        ),
        ("line90_6000", linestring_geom([[-90.0, 0.0], [90.0, 0.0]]), 6000.0),
    ]
    for label, geom, rad_km in long_edge_cases:
        out = synth_aeqd_buffer(geom, rad_km, steps=8, cw=False)
        ev_ok = evaluate_buffer(
            {"geom": geom, "radius": rad_km, "units": "kilometers", "steps": 8},
            TurfResult(ok=True, result=out),
        )
        assert ev_ok.verdict == Verdict.PASS, f"Blocker 1 {label} failed: {ev_ok.summary}"
        ev_u = evaluate_buffer(
            {"geom": geom, "radius": rad_km, "units": "kilometers", "steps": 8},
            TurfResult(ok=True, result=UNDEFINED),
        )
        assert ev_u.verdict == Verdict.SUSPECTED_TURF_BUG, f"Blocker 1 {label} UNDEFINED slipped"

    # 5. Blocker 2: Exact 2D AEQD bipolar boundary check (no ~9 m dead zone near opposite pole)
    touch_lat = 90.0 - (1_000_000.0 / TURF_EARTH_RADIUS_M) * 180.0 / math.pi
    near_np_valid = linestring_geom([[0.0, -89.0], [0.0, touch_lat - 1e-5]])
    near_np_valid_buf = synth_aeqd_buffer(near_np_valid, 1000.0, steps=16, cw=False)
    lon0_v, lat0_v = _bbox_center(to_shapely(near_np_valid))
    ev_np_valid_u = evaluate_buffer(
        {"geom": near_np_valid, "radius": 1000.0, "units": "kilometers", "steps": 16},
        TurfResult(ok=True, result=UNDEFINED),
    )
    assert ev_np_valid_u.verdict == Verdict.SUSPECTED_TURF_BUG, (
        f"Blocker 2 touchLat-1e-5 falsely treated as out-of-domain: {ev_np_valid_u.summary}"
    )
    assert not ev_np_valid_u.metrics.get("out_of_domain", False)
    assert _check_rfc7946_winding(near_np_valid_buf) is None
    assert _check_rfc7946_winding(near_np_valid_buf, lon0=lon0_v, lat0=lat0_v) is None

    near_np_bipolar = linestring_geom([[0.0, -89.0], [0.0, touch_lat + 1e-5]])
    lon0_b, lat0_b = _bbox_center(to_shapely(near_np_bipolar))
    ev_np_bip_u = evaluate_buffer(
        {"geom": near_np_bipolar, "radius": 1000.0, "units": "kilometers", "steps": 16},
        TurfResult(ok=True, result=UNDEFINED),
    )
    assert ev_np_bip_u.verdict == Verdict.PASS, f"Blocker 2 touchLat+1e-5 UNDEFINED failed: {ev_np_bip_u.summary}"
    assert ev_np_bip_u.metrics.get("out_of_domain") is True
    near_np_bip_bad = synth_aeqd_buffer(near_np_bipolar, 1000.0, steps=16, cw=False)
    ev_np_bip_bad = evaluate_buffer(
        {"geom": near_np_bipolar, "radius": 1000.0, "units": "kilometers", "steps": 16},
        TurfResult(ok=True, result=near_np_bip_bad),
    )
    assert ev_np_bip_bad.verdict == Verdict.SUSPECTED_TURF_BUG
    assert "winding" in ev_np_bip_bad.summary.lower()
    assert _check_rfc7946_winding(near_np_bip_bad) is not None
    assert _check_rfc7946_winding(near_np_bip_bad, lon0=lon0_b, lat0=lat0_b) is not None

    # 6. Blocker 3: Shifted-Stokes precision, tiny CW AM rings/holes, and standalone wide lines
    from oracles import _aeqd_ring_spherical_area

    for r_m in (0.01, 0.001):
        p_local = shapely_orient(ShpPoint(0.0, 0.0).buffer(r_m, quad_segs=16), sign=1.0)
        ll = [_aeqd_inverse(float(x), float(y), 150.0, 30.0) for x, y in p_local.exterior.coords]
        proj_00 = [_aeqd_forward(lon, lat, 0.0, 0.0) for lon, lat in ll]
        sph_area = _aeqd_ring_spherical_area(proj_00)
        expected_sr = (32.0 * math.sin(2.0 * math.pi / 64.0)) * (r_m / TURF_EARTH_RADIUS_M) ** 2
        assert sph_area > 0.0 and abs(sph_area - expected_sr) / expected_sr < 1e-5, (
            f"Shifted-Stokes off-axis r={r_m}m mismatch: got {sph_area:.6e}, expected {expected_sr:.6e}"
        )

    for r_m in (100.0, 50.0, 10.0, 1.0):
        cw_am_near = synth_aeqd_buffer(point_geom(179.9995, 0.0), r_m / 1000.0, steps=16, cw=True)
        assert _check_rfc7946_winding(cw_am_near) is not None, f"standalone missed CW AM r={r_m}m"
        assert _check_rfc7946_winding(cw_am_near, lon0=85.0, lat0=0.0) is not None, (
            f"projected missed CW AM r={r_m}m"
        )
        cw_am_cross = synth_aeqd_buffer(point_geom(180.0, 0.0), r_m / 1000.0, steps=16, cw=True)
        assert _check_rfc7946_winding(cw_am_cross) is not None, f"standalone missed crossing CW AM r={r_m}m"
        assert _check_rfc7946_winding(cw_am_cross, lon0=85.0, lat0=0.0) is not None, (
            f"projected missed crossing CW AM r={r_m}m"
        )
        # Tiny CCW antimeridian hole must also be caught in standalone & projected modes
        tiny_am_ccw_hole = synth_aeqd_buffer(point_geom(180.0, 0.0), r_m / 1000.0, steps=16, cw=False)["geometry"]["coordinates"][0]
        holed_am_bad = feature(polygon_geom([am_outer_ring, tiny_am_ccw_hole]))
        assert _check_rfc7946_winding(holed_am_bad) is not None
        assert _check_rfc7946_winding(holed_am_bad, lon0=85.0, lat0=0.0) is not None

    for w in (90.0, 120.0, 179.0):
        wl_buf = synth_aeqd_buffer(linestring_geom([[-w, 0.0], [w, 0.0]]), 10.0, steps=8, cw=False)
        assert _check_rfc7946_winding(wl_buf) is None, f"standalone falsely flagged wide line [-{w}..{w}]+10km"
        wl_buf_cw = synth_aeqd_buffer(linestring_geom([[-w, 0.0], [w, 0.0]]), 10.0, steps=8, cw=True)
        assert _check_rfc7946_winding(wl_buf_cw) is not None, f"standalone missed CW wide line [-{w}..{w}]+10km"


def test_finding1_standalone_polar_nearer_pole_winding() -> None:
    """Round-2 Bug 1: standalone polar winding uses nearer pole so coarse CW polar rings/holes cannot mask via antipodal bowing."""
    from oracles import _aeqd_forward, _aeqd_inverse, _check_rfc7946_winding
    from shapely.geometry import LineString as ShpLineString
    from shapely.geometry import Point as ShpPoint
    from shapely.geometry.polygon import orient as shapely_orient

    def synth_pole_buf(lat0: float, rad_km: float, steps: int, cw: bool) -> dict:
        pbuf = shapely_orient(ShpPoint(0.0, 0.0).buffer(rad_km * 1000.0, quad_segs=steps), sign=1.0)
        ring = [list(_aeqd_inverse(float(x), float(y), 0.0, lat0)) for x, y in pbuf.exterior.coords]
        if cw:
            ring.reverse()
        return feature(polygon_geom([ring]))

    # 1. Coarse CW polar buffers (point([0, +/-90]) at r=8000,8500,8900km steps=1 & r=9500km steps=2)
    for lat0 in (90.0, -90.0):
        for rad_km, steps in ((8000.0, 1), (8500.0, 1), (8900.0, 1), (9500.0, 2)):
            bad_cw = synth_pole_buf(lat0, rad_km, steps, cw=True)
            good_ccw = synth_pole_buf(lat0, rad_km, steps, cw=False)
            assert _check_rfc7946_winding(bad_cw) is not None, (
                f"standalone missed CW polar buffer lat0={lat0} r={rad_km} steps={steps}"
            )
            assert _check_rfc7946_winding(good_ccw) is None, (
                f"standalone falsely flagged valid CCW polar buffer lat0={lat0} r={rad_km} steps={steps}"
            )

    # 2. CW North Polar triangle at lat = +50 deg (and South Polar mirror at -50 deg)
    np_tri_cw = [[180.0, 50.0], [60.0, 50.0], [-60.0, 50.0], [180.0, 50.0]]
    np_tri_ccw = list(reversed(np_tri_cw))
    assert _check_rfc7946_winding(feature(polygon_geom([np_tri_cw]))) is not None
    assert _check_rfc7946_winding(feature(polygon_geom([np_tri_ccw]))) is None

    sp_tri_cw = [[180.0, -50.0], [-60.0, -50.0], [60.0, -50.0], [180.0, -50.0]]
    sp_tri_ccw = list(reversed(sp_tri_cw))
    assert _check_rfc7946_winding(feature(polygon_geom([sp_tri_cw]))) is not None
    assert _check_rfc7946_winding(feature(polygon_geom([sp_tri_ccw]))) is None

    # 3. Invalid CCW polar holes (n=3 at lat=40,20 and n=4 at lat=20) vs valid CW holes
    outer_np = [[-180.0 + 360.0 * k / 16.0, 10.0] for k in range(16)] + [[-180.0, 10.0]]
    for n, lat in ((3, 40.0), (3, 20.0), (4, 20.0)):
        lons = [-180.0 + 360.0 * k / n for k in range(n)] + [-180.0]
        bad_ccw_hole = [[lon, lat] for lon in lons]
        good_cw_hole = list(reversed(bad_ccw_hole))
        assert _check_rfc7946_winding(feature(polygon_geom([outer_np, bad_ccw_hole]))) is not None, (
            f"standalone missed invalid CCW polar hole n={n} lat={lat}"
        )
        assert _check_rfc7946_winding(feature(polygon_geom([outer_np, good_cw_hole]))) is None, (
            f"standalone falsely flagged valid CW polar hole n={n} lat={lat}"
        )

    outer_sp = list(reversed([[-180.0 + 360.0 * k / 16.0, -10.0] for k in range(16)] + [[-180.0, -10.0]]))
    for n, lat in ((3, -40.0), (3, -20.0), (4, -20.0)):
        lons = [-180.0 + 360.0 * k / n for k in range(n)] + [-180.0]
        good_cw_sp_hole = [[lon, lat] for lon in lons]
        bad_ccw_sp_hole = list(reversed(good_cw_sp_hole))
        assert _check_rfc7946_winding(feature(polygon_geom([outer_sp, bad_ccw_sp_hole]))) is not None
        assert _check_rfc7946_winding(feature(polygon_geom([outer_sp, good_cw_sp_hole]))) is None

    # 4. Bipolar symmetric straddling rings (both capsule and diamond, both orientations) -> caught
    bip_line = ShpLineString([_aeqd_forward(90.0, -89.0, 90.0, 0.0), _aeqd_forward(90.0, 89.0, 90.0, 0.0)])
    bip_proj = shapely_orient(bip_line.buffer(1_000_000.0, quad_segs=16), sign=1.0)
    bip_ring = [list(_aeqd_inverse(float(x), float(y), 90.0, 0.0)) for x, y in bip_proj.exterior.coords]
    assert _check_rfc7946_winding(feature(polygon_geom([bip_ring]))) is not None
    assert _check_rfc7946_winding(feature(polygon_geom([list(reversed(bip_ring))]))) is not None

    bip_diamond = [[-90.0, 0.0], [0.0, -80.0], [90.0, 0.0], [180.0, 80.0], [-90.0, 0.0]]
    assert _check_rfc7946_winding(feature(polygon_geom([bip_diamond]))) is not None
    assert _check_rfc7946_winding(feature(polygon_geom([list(reversed(bip_diamond))]))) is not None

    # 5. Purely equatorial rings (valid in both hemisphere orientations; double-wound rejected) & degenerate poles
    eq_tri = [[0.0, 0.0], [120.0, 0.0], [-120.0, 0.0], [0.0, 0.0]]
    assert _check_rfc7946_winding(feature(polygon_geom([eq_tri]))) is None
    assert _check_rfc7946_winding(feature(polygon_geom([list(reversed(eq_tri))]))) is None

    eq_double = [[-180.0 + 45.0 * k, 0.0] for k in range(8)] * 2 + [[-180.0, 0.0]]
    assert _check_rfc7946_winding(feature(polygon_geom([eq_double]))) is not None
    assert _check_rfc7946_winding(feature(polygon_geom([list(reversed(eq_double))]))) is not None

    for pole_lat in (90.0, -90.0):
        degen = [[-170.0, pole_lat], [0.0, pole_lat], [170.0, pole_lat], [-170.0, pole_lat]]
        assert _check_rfc7946_winding(feature(polygon_geom([degen]))) is None


def test_audit_c_area_equator_continuity_and_unclosed_polar_polygon() -> None:
    """Audit C-4 (no equatorial cliff) & C-9c (unclosed 3-pt polar polygon parity)."""
    from oracles import _geodesic_polygon_area

    def make_tri(lat: float, cw: bool = False) -> list[list[float]]:
        ring = [[0.0, lat], [120.0, lat], [-120.0, lat], [0.0, lat]]
        if cw:
            ring.reverse()
        return ring

    # C-4: Smooth continuity across equator for both [30N CCW, lat CW] and [30N CW, lat CCW]
    r30n_ccw = make_tri(30.0, False)
    r30n_cw = make_tri(30.0, True)
    lats = [1e-10, 0.0, -5e-11, -6e-11, -7e-11, -1e-10]
    vals_ccw = [_geodesic_polygon_area(GEO_SPHERE, [r30n_ccw, make_tri(lat, True)]) for lat in lats]
    vals_cw = [_geodesic_polygon_area(GEO_SPHERE, [r30n_cw, make_tri(lat, False)]) for lat in lats]
    for i in range(1, len(lats)):
        assert abs(vals_ccw[i] - vals_ccw[i - 1]) < 1e4, f"CCW cliff at {lats[i]}: {vals_ccw}"
        assert vals_ccw[i] < -1.7e14
        assert vals_cw[i] > vals_cw[i - 1] and vals_cw[i] - vals_cw[i - 1] < 1e4, f"CW cliff at {lats[i]}: {vals_cw}"

    # South pole micro-annulus matches North pole mirror without area0 cancellation
    south_micro = _geodesic_polygon_area(GEO_SPHERE, [make_tri(-89.9999, True), make_tri(-89.99999, False)])
    north_micro = _geodesic_polygon_area(GEO_SPHERE, [make_tri(89.9999, False), make_tri(89.99999, True)])
    assert abs(south_micro - north_micro) / north_micro < 1e-12

    # C-9c: Unclosed 3-vertex polar rings in _geodesic_polygon_area match closed equivalents
    u30n_cw = [[0.0, 30.0], [-120.0, 30.0], [120.0, 30.0]]
    u30s_ccw = [[0.0, -30.0], [120.0, -30.0], [-120.0, -30.0]]
    c30n_cw = [*u30n_cw, u30n_cw[0]]
    c30s_ccw = [*u30s_ccw, u30s_ccw[0]]
    expected_30n_30s = 347638756128004.56
    a_unclosed_pos = _geodesic_polygon_area(GEO_SPHERE, [u30n_cw, u30s_ccw])
    a_closed_pos = _geodesic_polygon_area(GEO_SPHERE, [c30n_cw, c30s_ccw])
    assert abs(a_unclosed_pos - a_closed_pos) < 1e-6
    assert abs(a_unclosed_pos - expected_30n_30s) / expected_30n_30s < 1e-9

    u30n_ccw = list(reversed(u30n_cw))
    u30s_cw = list(reversed(u30s_ccw))
    a_unclosed_neg = _geodesic_polygon_area(GEO_SPHERE, [u30n_ccw, u30s_cw])
    a_closed_neg = _geodesic_polygon_area(GEO_SPHERE, [[*u30n_ccw, u30n_ccw[0]], [*u30s_cw, u30s_cw[0]]])
    assert abs(a_unclosed_neg - a_closed_neg) < 1e-6
    assert a_unclosed_neg < -3.4e14


def test_quality_q4_q5_micro_polar_and_mixed_antimeridian_area() -> None:
    """Quality audit Q-4 (zero-cancellation sphere polar cap/annulus) & Q-5 (mixed [170..190] + [-175..-172])."""
    from oracles import _geodesic_polygon_area, _ring_max_lon_jump, _validate_area_input

    def make_tri(lat: float, cw: bool = False) -> list[list[float]]:
        ring = [[0.0, lat], [120.0, lat], [-120.0, lat], [0.0, lat]]
        if cw:
            ring.reverse()
        return ring

    def analytic_tri_cap(lat_deg: float) -> float:
        theta = math.radians(90.0 - abs(lat_deg))
        a = 2.0 * math.asin(math.sqrt(0.75) * math.sin(theta))
        tan_e4 = math.sqrt(math.tan(0.75 * a) * (math.tan(0.25 * a) ** 3))
        return (TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M) * (4.0 * math.atan(tan_e4))

    # Q-4: Micro polar annulus & nano polar caps match analytic spherical excess (< 1e-12) and N==S symmetry
    exact_annulus = analytic_tri_cap(89.9999) - analytic_tri_cap(89.99999)
    south_micro = _geodesic_polygon_area(GEO_SPHERE, [make_tri(-89.9999, True), make_tri(-89.99999, False)])
    north_micro = _geodesic_polygon_area(GEO_SPHERE, [make_tri(89.9999, False), make_tri(89.99999, True)])
    assert abs(south_micro - north_micro) / exact_annulus < 1e-12
    assert abs(south_micro - exact_annulus) / exact_annulus < 1e-12
    assert abs(north_micro - exact_annulus) / exact_annulus < 1e-12

    for lat in (89.999999, 89.9999999):
        exact_cap = analytic_tri_cap(lat)
        n_cap = _geodesic_polygon_area(GEO_SPHERE, [make_tri(lat, False)])
        s_cap = _geodesic_polygon_area(GEO_SPHERE, [make_tri(-lat, True)])
        assert abs(n_cap - exact_cap) / exact_cap < 1e-12
        assert abs(s_cap - exact_cap) / exact_cap < 1e-12
        ev = evaluate_area(
            {"geojson": polygon_geom([make_tri(lat, False)])},
            TurfResult(ok=True, result=exact_cap),
        )
        assert ev.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), ev.summary
        assert ev.metrics["rel_err_sphere"] < 1e-12

    # Q-5: Mixed extended-lon outer [170..190] + wrapped hole [-175..-172] validates and passes evaluate_area
    g_q5 = polygon_geom(
        [
            [[170.0, -10.0], [190.0, -10.0], [190.0, 10.0], [170.0, 10.0], [170.0, -10.0]],
            [[-175.0, -5.0], [-172.0, -5.0], [-172.0, 5.0], [-175.0, 5.0], [-175.0, -5.0]],
        ]
    )
    ok_q5, reason_q5 = _validate_area_input(g_q5, _ring_max_lon_jump(g_q5))
    assert ok_q5, f"Q-5 mixed extended-lon polygon falsely rejected: {reason_q5}"
    sphere_q5 = _geodesic_polygon_area(GEO_SPHERE, g_q5["coordinates"])
    ev_q5 = evaluate_area({"geojson": g_q5}, TurfResult(ok=True, result=sphere_q5))
    assert ev_q5.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), ev_q5.summary

    # Negative extended-lon mirror [-190..-170] + [172..175] also validates cleanly
    g_q5_neg = polygon_geom(
        [
            [[-190.0, -10.0], [-170.0, -10.0], [-170.0, 10.0], [-190.0, 10.0], [-190.0, -10.0]],
            [[172.0, -5.0], [175.0, -5.0], [175.0, 5.0], [172.0, 5.0], [172.0, -5.0]],
        ]
    )
    ok_neg, reason_neg = _validate_area_input(g_q5_neg, _ring_max_lon_jump(g_q5_neg))
    assert ok_neg, f"Q-5 negative extended-lon polygon falsely rejected: {reason_neg}"

    # Truly disjoint hole [0..10] outside [170..190] remains rejected as invalid
    g_q5_bad = polygon_geom(
        [
            [[170.0, -10.0], [190.0, -10.0], [190.0, 10.0], [170.0, 10.0], [170.0, -10.0]],
            [[0.0, -5.0], [10.0, -5.0], [10.0, 5.0], [0.0, 5.0], [0.0, -5.0]],
        ]
    )
    ok_bad, _ = _validate_area_input(g_q5_bad, _ring_max_lon_jump(g_q5_bad))
    assert not ok_bad


# ---------------------------------------------------------------------------
# Audit B regression tests (B-1, B-2, B-3, B-4, B-8, B-9)
# ---------------------------------------------------------------------------


def test_audit_b1_spherical_aeqd_winding_and_bowed_high_lat_polygons() -> None:
    """B-1 / B-ORC-1: Projected winding evaluates spherical AEQD and catches antipodal CW seam-wraps; bowed high-lat rings stay valid."""
    from oracles import (
        _aeqd_forward,
        _aeqd_inverse,
        _bbox_center,
        _check_rfc7946_winding,
        _densify_polygonal_dict,
        to_shapely,
    )
    from shapely.geometry.polygon import orient as shapely_orient
    from shapely.ops import transform as shapely_transform

    tri_cw = polygon_geom([[[-89.0, 80.0], [0.0, 89.0], [89.0, 80.0], [-89.0, 80.0]]])
    tri_ccw_undense = polygon_geom([list(reversed(tri_cw["coordinates"][0]))])
    tri_np_ccw = polygon_geom([[[-89.0, 80.0], [0.0, 80.0], [89.0, 80.0], [0.0, 89.0], [-89.0, 80.0]]])
    tri_np_cw = polygon_geom([list(reversed(tri_np_ccw["coordinates"][0]))])

    # Un-densified CW-in-lonlat tri_cw and CW-in-AEQD reverse are both rejected at (0, 84.5),
    # while properly CCW high-lat triangle is accepted and its CW reverse is rejected.
    assert _check_rfc7946_winding(tri_cw, lon0=0.0, lat0=84.5) is not None
    assert _check_rfc7946_winding(tri_ccw_undense, lon0=0.0, lat0=84.5) is not None
    assert _check_rfc7946_winding(tri_np_ccw, lon0=0.0, lat0=84.5) is None
    assert _check_rfc7946_winding(tri_np_cw, lon0=0.0, lat0=84.5) is not None

    # Returning UNDEFINED on triNP + 10km must be caught as SUSPECTED_TURF_BUG (not masked as PASS)
    ev_trinp_undef = evaluate_buffer(
        {"geom": tri_cw, "radius": 10.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=UNDEFINED),
    )
    assert ev_trinp_undef.verdict == Verdict.SUSPECTED_TURF_BUG

    # B-ORC-1: Antipodal seam-wrap CW Western-Hemisphere outputs NEVER pass evaluate_buffer or projected winding
    for coords, rad_km, steps in (
        ([[[10.0, -30.0], [170.0, -30.0], [170.0, 30.0], [10.0, 30.0], [10.0, -30.0]]], 3000.0, 8),
        ([[[10.0, -10.0], [170.0, -10.0], [170.0, 10.0], [10.0, 10.0], [10.0, -10.0]]], 5000.0, 8),
        ([[[10.0, -10.0], [170.0, -10.0], [170.0, 10.0], [10.0, 10.0], [10.0, -10.0]]], 5000.0, 1),
        ([[[60.0, -0.2], [120.0, -0.2], [120.0, 0.2], [60.0, 0.2], [60.0, -0.2]]], 9500.0, 1),
    ):
        g = polygon_geom(coords)
        orig = to_shapely(g)
        lon0, lat0 = _bbox_center(orig)
        proj_poly = shapely_transform(lambda x, y, z=None: _aeqd_forward(float(x), float(y), lon0, lat0), orig)
        buf_p = shapely_orient(proj_poly.buffer(rad_km * 1000.0, quad_segs=steps), sign=1.0)
        unproj_ring = [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in buf_p.exterior.coords]
        bad_out = feature(polygon_geom([unproj_ring]))
        assert _check_rfc7946_winding(bad_out, lon0=lon0, lat0=lat0) is not None
        ev_bad = evaluate_buffer(
            {"geom": g, "radius": rad_km, "units": "kilometers", "steps": steps},
            TurfResult(ok=True, result=bad_out),
        )
        assert ev_bad.verdict == Verdict.SUSPECTED_TURF_BUG
        ev_undef = evaluate_buffer(
            {"geom": g, "radius": rad_km, "units": "kilometers", "steps": steps},
            TurfResult(ok=True, result=UNDEFINED),
        )
        assert ev_undef.verdict == Verdict.PASS

    # bowHole_valid (0 km and +10 km): densified CW lon/lat hole passes; inverted 4-pt hole and reversed hole fail
    bow_hole_valid = polygon_geom(
        [
            [[-85.0, 50.0], [0.0, 50.0], [85.0, 50.0], [85.0, 88.0], [-85.0, 88.0], [-85.0, 50.0]],
            [[-80.0, 60.0], [0.0, 78.0], [80.0, 60.0], [-80.0, 60.0]],
        ]
    )
    orig_shp = to_shapely(bow_hole_valid)
    lon0, lat0 = _bbox_center(orig_shp)
    dense_shp = to_shapely(_densify_polygonal_dict(bow_hole_valid, 1.0))
    proj_poly = shapely_transform(lambda x, y, z=None: _aeqd_forward(float(x), float(y), lon0, lat0), dense_shp)
    for rad_km in (0.0, 10.0):
        buf_p = shapely_orient(proj_poly.buffer(rad_km * 1000.0, quad_segs=8), sign=1.0)
        out_rings = [
            [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in buf_p.exterior.coords],
            *[
                [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in h.coords]
                for h in buf_p.interiors
            ],
        ]
        ev_ok = evaluate_buffer(
            {"geom": bow_hole_valid, "radius": rad_km, "units": "kilometers", "steps": 8},
            TurfResult(ok=True, result=feature(polygon_geom(out_rings))),
        )
        assert ev_ok.verdict == Verdict.PASS, f"bowHole_valid {rad_km}km failed: {ev_ok.summary}"

        flipped_rings = [out_rings[0], list(reversed(out_rings[1]))]
        ev_flip = evaluate_buffer(
            {"geom": bow_hole_valid, "radius": rad_km, "units": "kilometers", "steps": 8},
            TurfResult(ok=True, result=feature(polygon_geom(flipped_rings))),
        )
        assert ev_flip.verdict == Verdict.SUSPECTED_TURF_BUG

    bow_hole_inverted = polygon_geom(
        [
            [[-85.0, 50.0], [0.0, 50.0], [85.0, 50.0], [85.0, 88.0], [-85.0, 88.0], [-85.0, 50.0]],
            [[-80.0, 60.0], [80.0, 60.0], [0.0, 78.0], [-80.0, 60.0]],
        ]
    )
    ev_bow_inv = evaluate_buffer(
        {"geom": bow_hole_valid, "radius": 0.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=feature(bow_hole_inverted)),
    )
    assert ev_bow_inv.verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_b2_evaluate_buffer_holed_aeqd_distortion() -> None:
    """B-2 / B-ORC-2: evaluate_buffer densifies non-antimeridian AEQD-invalid holes and never corrupts >180 deg polar polygons."""
    from oracles import _aeqd_forward, _aeqd_inverse, _bbox_center, _densify_polygonal_dict, to_shapely
    from shapely.geometry.polygon import orient as shapely_orient
    from shapely.ops import transform as shapely_transform

    holed_arctic86 = polygon_geom(
        [
            [[-88.0, 70.0], [88.0, 70.0], [88.0, 89.0], [-88.0, 89.0], [-88.0, 70.0]],
            [[-85.0, 75.0], [0.0, 86.0], [85.0, 75.0], [-85.0, 75.0]],
        ]
    )
    holed_wide = polygon_geom(
        [
            [[-85.0, 50.0], [85.0, 50.0], [85.0, 88.0], [-85.0, 88.0], [-85.0, 50.0]],
            [[-80.0, 60.0], [0.0, 78.0], [80.0, 60.0], [-80.0, 60.0]],
        ]
    )

    for label, poly in (("holedArctic86", holed_arctic86), ("holedWideArctic_holeBow", holed_wide)):
        dropped_hole = feature(polygon_geom([poly["coordinates"][0]]))
        ev_dropped = evaluate_buffer(
            {"geom": poly, "radius": 0.0, "units": "kilometers", "steps": 8},
            TurfResult(ok=True, result=dropped_hole),
        )
        assert ev_dropped.verdict == Verdict.SUSPECTED_TURF_BUG, f"{label} dropped hole masked: {ev_dropped.summary}"

        orig = to_shapely(poly)
        lon0, lat0 = _bbox_center(orig)
        dense_shp = to_shapely(_densify_polygonal_dict(poly, 1.0))
        dense_proj = shapely_transform(lambda x, y, z=None: _aeqd_forward(float(x), float(y), lon0, lat0), dense_shp)
        buf_p = shapely_orient(dense_proj.buffer(10_000.0, quad_segs=8), sign=1.0)
        unproj_rings = [
            [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in buf_p.exterior.coords],
            *[
                [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in h.coords]
                for h in buf_p.interiors
            ],
        ]
        ev_valid = evaluate_buffer(
            {"geom": poly, "radius": 10.0, "units": "kilometers", "steps": 8},
            TurfResult(ok=True, result=feature(polygon_geom(unproj_rings))),
        )
        assert ev_valid.verdict == Verdict.PASS, f"{label} densified valid buffer failed: {ev_valid.summary}"

    # B-ORC-2: polarD (>180 deg lon jump) densified linearly across lon=0 must NEVER pass evaluate_buffer
    polar_d = polygon_geom(
        [
            [[0.0, 50.0], [110.0, 60.0], [170.0, 70.0], [-110.0, 60.0], [0.0, 50.0]],
            [[50.0, 58.0], [60.0, 58.0], [55.0, 65.0], [50.0, 58.0]],
        ]
    )
    corrupt_polar_d = feature(_densify_polygonal_dict(polar_d, 1.0))
    ev_corrupt = evaluate_buffer(
        {"geom": polar_d, "radius": 0.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=corrupt_polar_d),
    )
    assert ev_corrupt.verdict != Verdict.PASS


def test_audit51_adaptive_holes_max_rho_and_winding_regressions() -> None:
    """Audit #51 Findings #1, #3, #4A, #4B: adaptive input repair, post-repair max_rho check, and winding fixes."""
    from oracles import (
        _aeqd_forward,
        _aeqd_inverse,
        _bbox_center,
        _check_rfc7946_winding,
        _is_pure_planar_chord_ring,
        _prepare_buffer_member_expected,
        to_shapely,
    )
    from shapely.geometry import Polygon as ShpPolygon
    from shapely.geometry.polygon import orient as shapely_orient

    # Finding #1a: Sub-0.0625 deg mid-latitude valid holed polygons (30N, 45N, 60N) and 2x2 regional
    # repair cleanly in AEQD and catch dropped holes for BOTH r=0 and r=-0.05m (no ORACLE_LIMITATION!)
    for lat in (30.0, 45.0, 60.0):
        city = polygon_geom(
            [
                [[0.0, lat], [0.06, lat], [0.06, lat + 0.06], [0.0, lat + 0.06], [0.0, lat]],
                [[0.012, lat + 0.048], [0.048, lat + 0.048], [0.03, lat + 0.000002], [0.012, lat + 0.048]],
            ]
        )
        dropped = feature(polygon_geom([city["coordinates"][0]]))
        for rad_m in (0.0, -0.05):
            _, _, _, _, dr, orig_proj, exp_proj = _prepare_buffer_member_expected(city, rad_m, 8)
            assert dr == "" and orig_proj is not None and orig_proj.is_valid
            assert exp_proj is not None and len(exp_proj.interiors) == 1
            ev_drop = evaluate_buffer(
                {"geom": city, "radius": rad_m, "units": "meters", "steps": 8},
                TurfResult(ok=True, result=dropped),
            )
            assert ev_drop.verdict == Verdict.SUSPECTED_TURF_BUG, f"lat={lat} r={rad_m} dropped hole masked: {ev_drop}"

    # Finding #1b: 16-hole Arctic polygon exceeding uniform 0.25 deg 20k budget repairs with all 16 holes
    outer16 = [[-88.0, 70.0], [88.0, 70.0], [88.0, 89.0], [-88.0, 89.0], [-88.0, 70.0]]
    holes16 = []
    for k in range(16):
        y = 71.0 + k * 1.05
        if k < 8:
            holes16.append([[-86.0, y], [0.0, y + 0.8], [86.0, y], [-86.0, y]])
        else:
            holes16.append(
                [[-86.0, y], [-86.0, y + 0.00015], [0.5, y + 0.00015], [86.0, y + 0.00015], [86.0, y], [-86.0, y]]
            )
    poly16 = polygon_geom([outer16, *holes16])
    _, _, _, _, dr16, orig16_proj, exp16_proj = _prepare_buffer_member_expected(poly16, -0.05, 8)
    assert dr16 == "" and orig16_proj is not None and orig16_proj.is_valid
    assert exp16_proj is not None and len(exp16_proj.interiors) == 16
    ev16_drop = evaluate_buffer(
        {"geom": poly16, "radius": -0.05, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=feature(polygon_geom([outer16]))),
    )
    assert ev16_drop.verdict == Verdict.SUSPECTED_TURF_BUG

    # Finding #3: Valid max_rho >= pi/2 MultiLineString + 50 km is in-domain (UNDEFINED -> SUSPECTED_TURF_BUG!)
    mls3 = {
        "type": "MultiLineString",
        "coordinates": [
            [[-85.0, 75.0], [85.0, 75.0], [0.0, 78.0], [-85.0, 75.0]],
            [[0.0, -85.0], [1.0, -85.0]],
        ],
    }
    _, _, _, _, dr_mls, _, exp_mls = _prepare_buffer_member_expected(mls3, 50_000.0, 8)
    assert dr_mls == "", f"mls3 falsely flagged out-of-domain: {dr_mls}"
    assert exp_mls is not None and not exp_mls.is_empty
    ev_mls_undef = evaluate_buffer(
        {"geom": mls3, "radius": 50.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=UNDEFINED),
    )
    assert ev_mls_undef.verdict == Verdict.SUSPECTED_TURF_BUG

    # Finding #4A: Projected max_rho < pi/2 winding also enforces planar <=180 deg lon/lat winding
    holed_ccw_hole = polygon_geom(
        [
            [[-88.0, 70.0], [88.0, 70.0], [88.0, 89.0], [-88.0, 89.0], [-88.0, 70.0]],
            [[-85.0, 75.0], [85.0, 75.0], [0.0, 86.0], [-85.0, 75.0]],
        ]
    )
    assert _check_rfc7946_winding(holed_ccw_hole, lon0=0.0, lat0=79.5) is not None
    tri_cw = polygon_geom([[[-89.0, 80.0], [0.0, 89.0], [89.0, 80.0], [-89.0, 80.0]]])
    assert _check_rfc7946_winding(tri_cw, lon0=0.0, lat0=84.5) is not None

    # Finding #4B: Wide (>180 deg) Polygon buffer steps=1,2,4,8 bevel corners recognized without FP
    wide_polys = [
        ("wide_rect", [[[-100.0, -10.0], [100.0, -10.0], [100.0, 10.0], [-100.0, 10.0], [-100.0, -10.0]]], (100.0, 1000.0)),
        ("asym_wide", [[[-110.0, -15.0], [95.0, -5.0], [100.0, 15.0], [-105.0, 10.0], [-110.0, -15.0]]], (200.0,)),
        ("tilted_wide", [[[-110.0, -20.0], [110.0, 10.0], [100.0, 25.0], [-120.0, -5.0], [-110.0, -20.0]]], (100.0,)),
        ("wide_L", [[[-100.0, 0.0], [100.0, 0.0], [100.0, 20.0], [90.0, 20.0], [90.0, 10.0], [-100.0, 10.0], [-100.0, 0.0]]], (100.0,)),
    ]
    for label, coords, radii in wide_polys:
        g = polygon_geom(coords)
        l0, p0 = _bbox_center(to_shapely(g))
        proj_p = ShpPolygon([_aeqd_forward(x, y, l0, p0) for x, y in coords[0]])
        for rad_km in radii:
            for steps in (1, 2, 4, 8):
                buf_p = shapely_orient(proj_p.buffer(rad_km * 1000.0, quad_segs=steps), sign=1.0)
                ring = [list(_aeqd_inverse(float(x), float(y), l0, p0)) for x, y in buf_p.exterior.coords]
                assert _is_pure_planar_chord_ring(ring), f"{label} r={rad_km} s={steps} missed"
                assert _check_rfc7946_winding(polygon_geom([ring])) is None, f"{label} r={rad_km} s={steps} CCW rejected"
                assert _check_rfc7946_winding(polygon_geom([list(reversed(ring))])) is not None, f"{label} r={rad_km} s={steps} CW accepted"

    # Adversarial antimeridian octagons must NOT be misclassified as pure planar chords
    for label, ring in (
        ("am_oct", [[175.0, -5.0], [-175.0, -5.0], [-170.0, -2.0], [-170.0, 2.0], [-175.0, 5.0], [175.0, 5.0], [170.0, 2.0], [170.0, -2.0], [175.0, -5.0]]),
        ("am_70", [[110.0, -10.0], [100.0, -20.0], [-100.0, -20.0], [-110.0, -10.0], [-110.0, 10.0], [-100.0, 20.0], [100.0, 20.0], [110.0, 10.0], [110.0, -10.0]]),
    ):
        assert not _is_pure_planar_chord_ring(ring), f"{label} falsely classified as pure planar chord"
        assert _check_rfc7946_winding(polygon_geom([ring])) is None, f"{label} CCW rejected"
        assert _check_rfc7946_winding(polygon_geom([list(reversed(ring))])) is not None, f"{label} CW accepted"


def test_audit51_r2_multipolygon_containment_and_touching_bisection() -> None:
    """Audit #51 R2/R3: targeted MultiPolygon containment/touch bisection and critical-transition component guard."""
    from oracles import _aeqd_inverse, _prepare_buffer_member_expected, count_polygon_components
    from shapely.geometry import MultiPolygon as ShpMultiPolygon
    from shapely.geometry import Polygon as ShpPolygon
    from shapely.geometry.polygon import orient as shapely_orient

    def _unproject_to_geojson(geom_proj: ShpPolygon | ShpMultiPolygon, lon0: float, lat0: float) -> dict:
        def _poly_rings(p: ShpPolygon) -> list[list[list[float]]]:
            po = shapely_orient(p, sign=1.0)
            out_r = [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in po.exterior.coords]
            holes_r = [
                [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in h.coords]
                for h in po.interiors
            ]
            return [out_r, *holes_r]

        if isinstance(geom_proj, ShpPolygon):
            return {"type": "Polygon", "coordinates": _poly_rings(geom_proj)}
        return {"type": "MultiPolygon", "coordinates": [_poly_rings(g) for g in geom_proj.geoms]}

    # Reproducer 1B-2 (mp_zero_cross): tiny member wholly inside bowed chord of member 0 with zero crossings.
    # Oracle must bisect ONLY member 0's northern edge (6 verts, matching Turf), NOT global fallback.
    mp_zero_cross = {
        "type": "MultiPolygon",
        "coordinates": [
            [[[0.0, 45.0], [0.06, 45.0], [0.06, 45.06], [0.0, 45.06], [0.0, 45.0]]],
            [[[0.0299995, 45.0600005], [0.0300005, 45.0600005], [0.0300005, 45.060001], [0.0299995, 45.060001], [0.0299995, 45.0600005]]],
        ],
    }
    _, l0, p0, _, dr2, orig2_proj, exp2_proj = _prepare_buffer_member_expected(mp_zero_cross, 0.0, 8)
    assert dr2 == "" and isinstance(orig2_proj, ShpMultiPolygon) and orig2_proj.is_valid
    assert isinstance(exp2_proj, ShpMultiPolygon) and len(exp2_proj.geoms) == 2
    assert len(orig2_proj.geoms[0].exterior.coords) == 6
    exact_1b2 = _unproject_to_geojson(exp2_proj, l0, p0)
    ev_1b2 = evaluate_buffer(
        {"geom": mp_zero_cross, "radius": 0.0, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=feature(exact_1b2)),
    )
    assert ev_1b2.verdict == Verdict.PASS, ev_1b2
    drop_1b2_tiny = feature({"type": "Polygon", "coordinates": exact_1b2["coordinates"][0]})
    ev_1b2_drop = evaluate_buffer(
        {"geom": mp_zero_cross, "radius": 0.0, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=drop_1b2_tiny),
    )
    assert ev_1b2_drop.verdict == Verdict.SUSPECTED_TURF_BUG, ev_1b2_drop

    # Reproducer 1B-5 (mp_island_nocross_plus_touch): island-in-hole with zero crossings + legal vertex touch.
    # Touching edges must NOT pre-empt containment/island-in-hole repair; orig_proj must be valid (no ORACLE_LIMITATION).
    mp_island_nocross_plus_touch = {
        "type": "MultiPolygon",
        "coordinates": [
            [
                [[0.0, 44.9], [0.1, 44.9], [0.1, 45.1], [0.0, 45.1], [0.0, 44.9]],
                [[0.02, 45.0], [0.02, 45.06], [0.08, 45.06], [0.08, 45.0], [0.02, 45.0]],
            ],
            [
                [[0.0499995, 45.0000008], [0.0500005, 45.0000008], [0.0500005, 45.0000014], [0.0499995, 45.0000014], [0.0499995, 45.0000008]],
            ],
            [
                [[0.1, 45.1], [0.15, 45.1], [0.15, 45.15], [0.1, 45.15], [0.1, 45.1]],
            ],
        ],
    }
    _, l5, p5, _, dr5, orig5_proj, exp5_proj = _prepare_buffer_member_expected(mp_island_nocross_plus_touch, 0.0, 8)
    assert dr5 == "" and isinstance(orig5_proj, ShpMultiPolygon) and orig5_proj.is_valid
    assert isinstance(exp5_proj, ShpMultiPolygon) and len(exp5_proj.geoms) == 3
    assert len(orig5_proj.geoms[0].interiors) == 1
    assert len(orig5_proj.geoms[2].exterior.coords) == 5
    exact_1b5 = _unproject_to_geojson(exp5_proj, l5, p5)
    ev_1b5 = evaluate_buffer(
        {"geom": mp_island_nocross_plus_touch, "radius": 0.0, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=feature(exact_1b5)),
    )
    assert ev_1b5.verdict == Verdict.PASS, ev_1b5

    # Dropping ONLY the tiny island (keeping exact repaired member 0 & member 2) must be caught as SUSPECTED_TURF_BUG
    drop_island_exact = feature(
        {
            "type": "MultiPolygon",
            "coordinates": [exact_1b5["coordinates"][0], exact_1b5["coordinates"][2]],
        }
    )
    ev_1b5_drop_island = evaluate_buffer(
        {"geom": mp_island_nocross_plus_touch, "radius": 0.0, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=drop_island_exact),
    )
    assert ev_1b5_drop_island.verdict == Verdict.SUSPECTED_TURF_BUG, ev_1b5_drop_island

    # Dropping ONLY the hole from member 0 (with or without keeping the island) must be caught as SUSPECTED_TURF_BUG
    drop_hole_keep_island = feature(
        {
            "type": "MultiPolygon",
            "coordinates": [[exact_1b5["coordinates"][0][0]], exact_1b5["coordinates"][1], exact_1b5["coordinates"][2]],
        }
    )
    assert evaluate_buffer(
        {"geom": mp_island_nocross_plus_touch, "radius": 0.0, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=drop_hole_keep_island),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    drop_hole_and_island = feature(
        {
            "type": "MultiPolygon",
            "coordinates": [[exact_1b5["coordinates"][0][0]], exact_1b5["coordinates"][2]],
        }
    )
    assert evaluate_buffer(
        {"geom": mp_island_nocross_plus_touch, "radius": 0.0, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=drop_hole_and_island),
    ).verdict == Verdict.SUSPECTED_TURF_BUG

    # Reproducer 1B-6 (poly_touch_plus_nocross): legal 1-vertex touch hole + tiny zero-crossing hole.
    # Oracle must bisect ONLY Outer's southern edge (6 verts) and leave touching Hole 1 untouched (4 verts).
    poly_touch_plus_nocross = polygon_geom(
        [
            [[0.0, 45.0], [0.06, 45.0], [0.06, 45.06], [0.0, 45.06], [0.0, 45.0]],
            [[0.06, 45.06], [0.05, 45.055], [0.055, 45.05], [0.06, 45.06]],
            [[0.0299995, 45.000001], [0.0299995, 45.000002], [0.0300005, 45.000002], [0.0300005, 45.000001], [0.0299995, 45.000001]],
        ]
    )
    _, l6, p6, _, dr6, orig6_proj, exp6_proj = _prepare_buffer_member_expected(poly_touch_plus_nocross, 0.0, 8)
    assert dr6 == "" and isinstance(orig6_proj, ShpPolygon) and orig6_proj.is_valid
    assert isinstance(exp6_proj, ShpPolygon) and len(exp6_proj.interiors) == 2
    assert len(orig6_proj.exterior.coords) == 6
    assert len(orig6_proj.interiors[0].coords) == 4
    exact_1b6 = _unproject_to_geojson(exp6_proj, l6, p6)
    ev_1b6 = evaluate_buffer(
        {"geom": poly_touch_plus_nocross, "radius": 0.0, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=feature(exact_1b6)),
    )
    assert ev_1b6.verdict == Verdict.PASS, ev_1b6
    assert evaluate_buffer(
        {"geom": poly_touch_plus_nocross, "radius": 0.0, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=feature(polygon_geom([exact_1b6["coordinates"][0], exact_1b6["coordinates"][1]]))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_buffer(
        {"geom": poly_touch_plus_nocross, "radius": 0.0, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=feature(polygon_geom([exact_1b6["coordinates"][0], exact_1b6["coordinates"][2]]))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG

    # R3: Critical-transition component count tolerance (Class A/B/C) vs non-critical dropped island (1B-5)
    def _aeqd_rect_ring(x0: float, y0: float, x1: float, y1: float, lon0: float = 0.0, lat0: float = 0.0) -> list[list[float]]:
        pts = [
            list(_aeqd_inverse(x0, y0, lon0, lat0)),
            list(_aeqd_inverse(x1, y0, lon0, lat0)),
            list(_aeqd_inverse(x1, y1, lon0, lat0)),
            list(_aeqd_inverse(x0, y1, lon0, lat0)),
        ]
        pts.append(pts[0])
        return pts

    # Class A1: GEOS premature erosion (isErodedCompletely) on mp2 at r = -(111.1950826949 - 0.001) m
    mp2_erode = {
        "type": "MultiPolygon",
        "coordinates": [
            [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]]],
            [[[2.0, 0.0], [2.002, 0.0], [2.002, 0.002], [2.0, 0.002], [2.0, 0.0]]],
        ],
    }
    r_mp2 = -(111.1950826949 - 0.001)
    _, la1, pa1, _, dra1, orig_a1, exp_a1 = _prepare_buffer_member_expected(mp2_erode, r_mp2, 8)
    assert dra1 == "" and orig_a1 is not None and exp_a1 is not None
    assert count_polygon_components(exp_a1) == 1
    small_a1_cx, small_a1_cy = orig_a1.geoms[1].centroid.x, orig_a1.geoms[1].centroid.y
    tiny_surv_a1 = ShpPolygon(
        [
            (small_a1_cx - 0.001, small_a1_cy - 0.001),
            (small_a1_cx + 0.001, small_a1_cy - 0.001),
            (small_a1_cx + 0.001, small_a1_cy + 0.001),
            (small_a1_cx - 0.001, small_a1_cy + 0.001),
            (small_a1_cx - 0.001, small_a1_cy - 0.001),
        ]
    )
    turf_a1_2parts = _unproject_to_geojson(ShpMultiPolygon([exp_a1, tiny_surv_a1]), la1, pa1)
    assert evaluate_buffer(
        {"geom": mp2_erode, "radius": r_mp2, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=feature(turf_a1_2parts)),
    ).verdict == Verdict.PASS

    # Class A2: GEOS premature erosion on 200km + 20km MultiPolygon at r = -9999.8 m
    mp_200_20 = {
        "type": "MultiPolygon",
        "coordinates": [
            [_aeqd_rect_ring(-250_000.0, -100_000.0, -50_000.0, 100_000.0)],
            [_aeqd_rect_ring(230_000.0, -10_000.0, 250_000.0, 10_000.0)],
        ],
    }
    _, la2, pa2, _, dra2, orig_a2, exp_a2 = _prepare_buffer_member_expected(mp_200_20, -9999.8, 8)
    assert dra2 == "" and orig_a2 is not None and exp_a2 is not None
    assert count_polygon_components(exp_a2) == 1
    small_a2_cx, small_a2_cy = orig_a2.geoms[1].centroid.x, orig_a2.geoms[1].centroid.y
    tiny_surv_a2 = ShpPolygon(
        [
            (small_a2_cx - 0.2, small_a2_cy - 0.2),
            (small_a2_cx + 0.2, small_a2_cy - 0.2),
            (small_a2_cx + 0.2, small_a2_cy + 0.2),
            (small_a2_cx - 0.2, small_a2_cy + 0.2),
            (small_a2_cx - 0.2, small_a2_cy - 0.2),
        ]
    )
    turf_a2_2parts = _unproject_to_geojson(ShpMultiPolygon([exp_a2, tiny_surv_a2]), la2, pa2)
    assert evaluate_buffer(
        {"geom": mp_200_20, "radius": -9999.8, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=feature(turf_a2_2parts)),
    ).verdict == Verdict.PASS
    # Fabricating an extra 3rd component outside [lo, hi] = [1, 2] must STILL be caught as SUSPECTED_TURF_BUG
    bogus_a2_3rd = ShpPolygon(
        [(0.0, 0.0), (0.2, 0.0), (0.2, 0.2), (0.0, 0.2), (0.0, 0.0)]
    )
    assert evaluate_buffer(
        {"geom": mp_200_20, "radius": -9999.8, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=feature(_unproject_to_geojson(ShpMultiPolygon([exp_a2, tiny_surv_a2, bogus_a2_3rd]), la2, pa2))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG

    # Class B: Dumbbell near-pinch (1e-11 m remaining neck at r = -50.0 m) -> PASS in both directions
    nh_open = 50.0 + 0.5e-11
    db_open_pts = [
        (-1000.0, -500.0), (-100.0, -500.0), (-100.0, -nh_open), (100.0, -nh_open),
        (100.0, -500.0), (1000.0, -500.0), (1000.0, 500.0), (100.0, 500.0),
        (100.0, nh_open), (-100.0, nh_open), (-100.0, 500.0), (-1000.0, 500.0), (-1000.0, -500.0),
    ]
    dumbbell_open = polygon_geom([[list(_aeqd_inverse(x, y, 0.0, 0.0)) for x, y in db_open_pts]])
    _, lb, pb, _, drb, orig_b, exp_b = _prepare_buffer_member_expected(dumbbell_open, -50.0, 8)
    assert drb == "" and orig_b is not None and exp_b is not None
    assert count_polygon_components(exp_b) == 1
    pinched_b = orig_b.buffer(-50.0 - 1e-10, quad_segs=8)
    assert count_polygon_components(pinched_b) == 2
    assert evaluate_buffer(
        {"geom": dumbbell_open, "radius": -50.0, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=feature(_unproject_to_geojson(pinched_b, lb, pb))),
    ).verdict == Verdict.PASS

    # Class C: Two squares near-merge (200 m gap at r = +100.0 m) -> PASS when one merges and the other keeps 2 parts
    gh_1ulp = math.nextafter(100.0, float("inf"))
    two_sq_200m = {
        "type": "MultiPolygon",
        "coordinates": [
            [_aeqd_rect_ring(-1100.0, -500.0, -gh_1ulp, 500.0)],
            [_aeqd_rect_ring(gh_1ulp, -500.0, 1100.0, 500.0)],
        ],
    }
    _, lc, pc, _, drc, orig_c, exp_c = _prepare_buffer_member_expected(two_sq_200m, 100.0, 8)
    assert drc == "" and orig_c is not None and exp_c is not None
    assert count_polygon_components(exp_c) == 2
    merged_c = orig_c.buffer(100.0 + 1e-9, quad_segs=8)
    assert count_polygon_components(merged_c) == 1
    assert evaluate_buffer(
        {"geom": two_sq_200m, "radius": 100.0, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=feature(_unproject_to_geojson(merged_c, lc, pc))),
    ).verdict == Verdict.PASS

    # Non-critical dropped-island 1B-5 at r = -0.005 m (in addition to r = 0 above) -> STILL strictly SUSPECTED_TURF_BUG
    _, l5n, p5n, _, dr5n, orig5n_proj, exp5n_proj = _prepare_buffer_member_expected(
        mp_island_nocross_plus_touch, -0.005, 8
    )
    assert dr5n == "" and isinstance(orig5n_proj, ShpMultiPolygon) and orig5n_proj.is_valid
    assert isinstance(exp5n_proj, ShpMultiPolygon) and count_polygon_components(exp5n_proj) == 3
    exact_1b5_neg = _unproject_to_geojson(exp5n_proj, l5n, p5n)
    assert evaluate_buffer(
        {"geom": mp_island_nocross_plus_touch, "radius": -0.005, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=feature(exact_1b5_neg)),
    ).verdict == Verdict.PASS
    # Drop the smallest member (the tiny island inside member 0's hole)
    areas_5n = [g.area for g in exp5n_proj.geoms]
    island_idx_5n = areas_5n.index(min(areas_5n))
    drop_island_1b5_neg = feature(
        {
            "type": "MultiPolygon",
            "coordinates": [c for i, c in enumerate(exact_1b5_neg["coordinates"]) if i != island_idx_5n],
        }
    )
    assert evaluate_buffer(
        {"geom": mp_island_nocross_plus_touch, "radius": -0.005, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=drop_island_1b5_neg),
    ).verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_b3_standalone_antimeridian_triangle_and_chevron_winding() -> None:
    """B-3 / B-ORC-3: Standalone winding handles antimeridian H/triangle/chevron polygons and tilted/bent wide-line buffers."""
    from oracles import _aeqd_forward, _aeqd_inverse, _bbox_center, _check_rfc7946_winding, to_shapely
    from shapely.geometry import LineString as ShpLineString
    from shapely.geometry.polygon import orient as shapely_orient

    tri_am_ccw = [[175.0, 0.0], [-175.0, 2.0], [175.0, 4.0], [175.0, 0.0]]
    chev_am_ccw = [[178.0, 0.0], [175.0, 2.0], [-175.0, 4.0], [175.0, 6.0], [178.0, 0.0]]
    double_chev_am_ccw = [
        [176.0, 2.0],
        [174.0, 2.5],
        [-174.0, 3.0],
        [-176.0, 4.0],
        [-174.0, 5.0],
        [174.0, 5.5],
        [176.0, 6.0],
        [175.0, 4.0],
        [176.0, 2.0],
    ]
    h_am_ccw = [
        [176.0, 0.0],
        [175.0, 1.0],
        [-175.0, 1.0],
        [-176.0, 0.0],
        [-172.0, 0.0],
        [-172.0, 10.0],
        [-176.0, 10.0],
        [-175.0, 9.0],
        [175.0, 9.0],
        [176.0, 10.0],
        [172.0, 10.0],
        [172.0, 0.0],
        [176.0, 0.0],
    ]
    for label, ring in (
        ("tri_am", tri_am_ccw),
        ("chev_am", chev_am_ccw),
        ("double_chev_am", double_chev_am_ccw),
        ("h_am", h_am_ccw),
    ):
        assert _check_rfc7946_winding(polygon_geom([ring])) is None, f"{label} CCW falsely rejected"
        assert _check_rfc7946_winding(polygon_geom([list(reversed(ring))])) is not None, f"{label} CW missed"

    # Antimeridian hole orientation
    am_outer = [[170.0, -5.0], [-170.0, -5.0], [-170.0, 10.0], [170.0, 10.0], [170.0, -5.0]]
    assert _check_rfc7946_winding(polygon_geom([am_outer, list(reversed(tri_am_ccw))])) is None
    assert _check_rfc7946_winding(polygon_geom([am_outer, tri_am_ccw])) is not None

    # Pure planar wide-line chord rings (steps=1 and 8, horizontal, tilted 40 deg, and bent)
    for coords, steps in (
        ([[-90.0, 0.0], [90.0, 0.0]], 8),
        ([[-120.0, 0.0], [120.0, 0.0]], 1),
        ([[-120.0, 0.0], [120.0, 0.0]], 8),
        ([[-179.0, 0.0], [179.0, 0.0]], 1),
        ([[-179.0, 0.0], [179.0, 0.0]], 8),
        ([[-120.0, -10.0], [120.0, 10.0]], 8),
        ([[-120.0, -40.0], [120.0, 40.0]], 1),
        ([[-120.0, -40.0], [120.0, 40.0]], 8),
        ([[-120.0, 0.0], [120.0, 0.0], [130.0, -20.0]], 1),
        ([[-120.0, 0.0], [120.0, 0.0], [130.0, -20.0]], 8),
    ):
        line_g = linestring_geom(coords)
        lon0, lat0 = _bbox_center(to_shapely(line_g))
        p_line = ShpLineString([_aeqd_forward(x, y, lon0, lat0) for x, y in coords])
        p_buf = shapely_orient(p_line.buffer(10_000.0, quad_segs=steps), sign=1.0)
        ring = [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in p_buf.exterior.coords]
        assert _check_rfc7946_winding(polygon_geom([ring])) is None, f"wide line {coords} s={steps} CCW rejected"
        assert _check_rfc7946_winding(polygon_geom([list(reversed(ring))])) is not None, f"wide line {coords} s={steps} CW missed"


def test_audit_b4_asymmetric_bipolar_and_antipode_teleport() -> None:
    """B-4 / B-ORC-4: Bipolar rings rejected without breaking steps=1 polar caps; _aeqd_forward antipode stays finite."""
    from oracles import _aeqd_forward, _aeqd_inverse, _check_rfc7946_winding
    from shapely.geometry import LineString as ShpLineString, Point as ShpPoint
    from shapely.geometry.polygon import orient as shapely_orient

    # 4a: Asymmetric bipolar diamond (-75/+85), rev bypass ring, and true spherical bipolar capsules
    bip_diamond_asym = [[-90.0, 0.0], [0.0, -75.0], [90.0, 0.0], [180.0, 85.0], [-90.0, 0.0]]
    assert _check_rfc7946_winding(polygon_geom([bip_diamond_asym])) is not None
    assert _check_rfc7946_winding(polygon_geom([list(reversed(bip_diamond_asym))])) is not None

    rev = [
        [-90.0, 81.41],
        [-174.27, 82.71],
        [180.0, 0.0],
        [-118.2, -20.36],
        [-90.0, -76.87],
        [-61.8, -20.36],
        [-0.05, -1.82],
        [0.0, 0.0],
        [-0.05, 1.82],
        [-5.73, 82.71],
        [-90.0, 81.41],
    ]
    assert _check_rfc7946_winding(polygon_geom([rev])) is not None
    assert _check_rfc7946_winding(polygon_geom([list(reversed(rev))])) is not None
    assert _check_rfc7946_winding(polygon_geom([rev]), lon0=90.0, lat0=0.0) is not None

    def densify_aeqd(coords: list[tuple[float, float]], max_step_m: float = 500_000.0) -> list[tuple[float, float]]:
        out = [coords[0]]
        for i in range(len(coords) - 1):
            x1, y1 = coords[i]
            x2, y2 = coords[i + 1]
            n = max(1, math.ceil(math.hypot(x2 - x1, y2 - y1) / max_step_m))
            for k in range(1, n + 1):
                t = k / n
                out.append((x1 + (x2 - x1) * t, y1 + (y2 - y1) * t))
        return out

    for lon_c in (0.0, 45.0, 90.0, 135.0, 180.0):
        for r_km in (1000.0, 2000.0, 3000.0, 5000.0):
            bip_line = ShpLineString([_aeqd_forward(lon_c, -89.5, lon_c, 0.15), _aeqd_forward(lon_c, 89.8, lon_c, 0.15)])
            bip_proj = shapely_orient(bip_line.buffer(r_km * 1000.0, quad_segs=16), sign=1.0)
            dense_ring = [list(_aeqd_inverse(float(x), float(y), lon_c, 0.15)) for x, y in densify_aeqd(list(bip_proj.exterior.coords))]
            assert _check_rfc7946_winding(polygon_geom([dense_ring])) is not None
            assert _check_rfc7946_winding(polygon_geom([list(reversed(dense_ring))])) is not None
            raw_ring = [list(_aeqd_inverse(float(x), float(y), lon_c, 0.15)) for x, y in bip_proj.exterior.coords]
            assert _check_rfc7946_winding(polygon_geom([raw_ring])) is not None
            assert _check_rfc7946_winding(polygon_geom([raw_ring]), lon0=lon_c, lat0=0.15) is not None
            assert _check_rfc7946_winding(polygon_geom([list(reversed(raw_ring))]), lon0=lon_c, lat0=0.15) is not None

    # Valid coarse steps=1 polar caps dipping across equator MUST NOT be falsely rejected
    for lat0, r_km in ((65.0, 8000.0), (50.0, 7000.0), (45.0, 8000.0), (-65.0, 8000.0)):
        pb = shapely_orient(ShpPoint(0.0, 0.0).buffer(r_km * 1000.0, quad_segs=1), sign=1.0)
        pr = [list(_aeqd_inverse(float(x), float(y), 0.0, lat0)) for x, y in pb.exterior.coords]
        assert _check_rfc7946_winding(polygon_geom([pr])) is None
        assert _check_rfc7946_winding(polygon_geom([list(reversed(pr))])) is not None

    # Valid near-NP non-bipolar capsule (encloses SP only) stays accepted CCW / rejected CW
    touch_lat = 90.0 - ((1_000_000.0 / TURF_EARTH_RADIUS_M) * 180.0) / math.pi
    nl = ShpLineString([_aeqd_forward(0.0, -89.0, 0.0, 0.0), _aeqd_forward(0.0, touch_lat - 1e-4, 0.0, 0.0)])
    np_buf = shapely_orient(nl.buffer(1_000_000.0, quad_segs=16), sign=1.0)
    near_np = [list(_aeqd_inverse(float(x), float(y), 0.0, 0.0)) for x, y in np_buf.exterior.coords]
    assert _check_rfc7946_winding(polygon_geom([near_np])) is None
    assert _check_rfc7946_winding(polygon_geom([list(reversed(near_np))])) is not None

    # 4b: Exact & near-antipode maps finitely to boundary radius pi*R (never origin/inf/NaN)
    for lon, lat, l0, p0 in (
        (180.0, 0.0, 0.0, 0.0),
        (180.0, -45.0, 0.0, 45.0),
        (0.0, -90.0, 0.0, 90.0),
        (180.0 - 1e-15, 0.0, 0.0, 0.0),
    ):
        ax, ay = _aeqd_forward(lon, lat, l0, p0)
        assert math.isfinite(ax) and math.isfinite(ay)
        assert abs(math.hypot(ax, ay) - math.pi * TURF_EARTH_RADIUS_M) < 1e-4

    am_antipode_ccw = [[179.0, -1.0], [-179.0, -1.0], [180.0, 0.0], [179.0, -1.0]]
    am_antipode_cw = list(reversed(am_antipode_ccw))
    assert _check_rfc7946_winding(polygon_geom([am_antipode_ccw]), lon0=0.0, lat0=0.0) is None
    assert _check_rfc7946_winding(polygon_geom([am_antipode_cw]), lon0=0.0, lat0=0.0) is not None


def test_audit_b8_evaluate_buffer_collection_per_member_local_center() -> None:
    """B-8: FeatureCollection/GeometryCollection/Feature<GC> evaluate each member around its own local AEQD center."""
    from oracles import _aeqd_inverse
    from shapely.geometry import Point as ShpPoint
    from shapely.geometry.polygon import orient as shapely_orient

    def synth_pt(lon0: float, lat0: float, rad_km: float, steps: int = 8, cw: bool = False) -> dict:
        pbuf = shapely_orient(ShpPoint(0.0, 0.0).buffer(rad_km * 1000.0, quad_segs=steps), sign=1.0)
        ring = [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in pbuf.exterior.coords]
        if cw:
            ring.reverse()
        return feature(polygon_geom([ring]))

    fc_near = feature_collection([feature(point_geom(0.0, 0.0)), feature(point_geom(10.0, 0.0))])
    fc_near_out = feature_collection([synth_pt(0.0, 0.0, 100.0), synth_pt(10.0, 0.0, 100.0)])
    assert evaluate_buffer({"geom": fc_near, "radius": 100.0}, TurfResult(ok=True, result=fc_near_out)).verdict == Verdict.PASS

    fc_far = feature_collection([feature(point_geom(-80.0, 0.0)), feature(point_geom(80.0, 0.0))])
    fc_far_out = feature_collection([synth_pt(-80.0, 0.0, 100.0), synth_pt(80.0, 0.0, 100.0)])
    assert evaluate_buffer({"geom": fc_far, "radius": 100.0}, TurfResult(ok=True, result=fc_far_out)).verdict == Verdict.PASS

    gc_far = {"type": "GeometryCollection", "geometries": [point_geom(-80.0, 0.0), point_geom(80.0, 0.0)]}
    assert evaluate_buffer({"geom": gc_far, "radius": 100.0}, TurfResult(ok=True, result=fc_far_out)).verdict == Verdict.PASS
    assert evaluate_buffer({"geom": feature(gc_far), "radius": 100.0}, TurfResult(ok=True, result=fc_far_out)).verdict == Verdict.PASS

    # Corrupted second member (CW winding) or missing member must still be caught
    fc_far_bad = feature_collection([synth_pt(-80.0, 0.0, 100.0), synth_pt(80.0, 0.0, 100.0, cw=True)])
    assert evaluate_buffer({"geom": fc_far, "radius": 100.0}, TurfResult(ok=True, result=fc_far_bad)).verdict == Verdict.SUSPECTED_TURF_BUG
    fc_far_short = feature_collection([synth_pt(-80.0, 0.0, 100.0)])
    assert evaluate_buffer({"geom": fc_far, "radius": 100.0}, TurfResult(ok=True, result=fc_far_short)).verdict == Verdict.SUSPECTED_TURF_BUG

    # Mixed FC with out-of-domain overflow member expects only valid sibling
    hemi_overflow = polygon_geom([[[10.0, -40.0], [170.0, -40.0], [170.0, 40.0], [10.0, 40.0], [10.0, -40.0]]])
    fc_mixed = feature_collection([feature(point_geom(0.0, 0.0)), feature(hemi_overflow)])
    fc_mixed_out = feature_collection([synth_pt(0.0, 0.0, 5000.0)])
    assert evaluate_buffer({"geom": fc_mixed, "radius": 5000.0}, TurfResult(ok=True, result=fc_mixed_out)).verdict == Verdict.PASS


def test_audit_b9_tight_oracle_floors_and_pole_bearing_exemption() -> None:
    """B-9: Tighten micro-buffer floors, pole bearing exemptions, and pointToLine/PolygonDistance floors."""
    from oracles import _aeqd_inverse, evaluate_bearing
    from shapely.geometry import Point as ShpPoint
    from shapely.geometry.polygon import orient as shapely_orient

    # 9a: 10um Point buffer returning UNDEFINED -> SUSPECTED_TURF_BUG
    ev_10um = evaluate_buffer(
        {"geom": point_geom(0.0, 0.0), "radius": 1e-5, "units": "meters", "steps": 8},
        TurfResult(ok=True, result=UNDEFINED),
    )
    assert ev_10um.verdict == Verdict.SUSPECTED_TURF_BUG

    # 9a: Disjoint 1nm buffer 1.41mm away -> SUSPECTED_TURF_BUG with rel_sym_diff == 2.0
    pbuf_1nm = shapely_orient(ShpPoint(0.0, 0.0).buffer(1e-9, quad_segs=1), sign=1.0)
    ring_1nm = [list(_aeqd_inverse(float(x), float(y), 9e-9, 9e-9)) for x, y in pbuf_1nm.exterior.coords]
    ev_1nm = evaluate_buffer(
        {"geom": {"type": "MultiPoint", "coordinates": [[0.0, 0.0]]}, "radius": 1e-9, "units": "meters", "steps": 1},
        TurfResult(ok=True, result=feature(polygon_geom([ring_1nm]))),
    )
    assert ev_1nm.verdict == Verdict.SUSPECTED_TURF_BUG
    assert abs(ev_1nm.metrics["aeqd_rel_sym_diff"] - 2.0) < 1e-6

    # 9b: Pole bearing exemption applies ONLY at the pole where azimuth is actually evaluated
    ev_to_np_wrong = evaluate_bearing(
        {"start": point_geom(0.0, 0.0), "end": point_geom(0.0, 90.0)},
        TurfResult(ok=True, result=180.0),
        final=False,
    )
    assert ev_to_np_wrong.verdict == Verdict.SUSPECTED_TURF_BUG
    ev_to_np_right = evaluate_bearing(
        {"start": point_geom(0.0, 0.0), "end": point_geom(0.0, 90.0)},
        TurfResult(ok=True, result=0.0),
        final=False,
    )
    assert ev_to_np_right.verdict == Verdict.PASS

    ev_from_np_final_wrong = evaluate_bearing(
        {"start": point_geom(0.0, 90.0), "end": point_geom(45.0, 0.0)},
        TurfResult(ok=True, result=0.0),
        final=True,
    )
    assert ev_from_np_final_wrong.verdict == Verdict.SUSPECTED_TURF_BUG
    ev_from_np_final_right = evaluate_bearing(
        {"start": point_geom(0.0, 90.0), "end": point_geom(45.0, 0.0)},
        TurfResult(ok=True, result=180.0),
        final=True,
    )
    assert ev_from_np_final_right.verdict == Verdict.PASS

    # True singularities remain EXPECTED_MODEL_DIFF
    assert evaluate_bearing(
        {"start": point_geom(0.0, 90.0), "end": point_geom(45.0, 0.0)},
        TurfResult(ok=True, result=90.0),
        final=False,
    ).verdict == Verdict.EXPECTED_MODEL_DIFF
    assert evaluate_bearing(
        {"start": point_geom(0.0, 0.0), "end": point_geom(0.0, 90.0)},
        TurfResult(ok=True, result=90.0),
        final=True,
    ).verdict == Verdict.EXPECTED_MODEL_DIFF

    # 9c: pointToLineDistance & pointToPolygonDistance catch sub-mm errors (0.89mm -> 0.0, 0.0 -> 0.99mm)
    eq_line = linestring_geom([[0.0, 0.0], [1.0, 0.0]])
    for method in ("geodesic", "planar"):
        ev_line_089 = evaluate_point_to_line_distance(
            {"point": point_geom(0.5, 8e-9), "line": eq_line, "method": method, "units": "meters"},
            TurfResult(ok=True, result=0.0),
        )
        assert ev_line_089.verdict == Verdict.SUSPECTED_TURF_BUG, f"pt2line({method}) 0.89mm slipped"

    sq = polygon_geom([[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]]])
    ev_poly_bnd = evaluate_point_to_polygon_distance(
        {"point": point_geom(0.5, 0.0), "polygon": sq, "method": "geodesic", "units": "meters"},
        TurfResult(ok=True, result=0.00099),
    )
    assert ev_poly_bnd.verdict == Verdict.SUSPECTED_TURF_BUG
    ev_poly_089 = evaluate_point_to_polygon_distance(
        {"point": point_geom(0.5, -8e-9), "polygon": sq, "method": "geodesic", "units": "meters"},
        TurfResult(ok=True, result=1e-9),
    )
    assert ev_poly_089.verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_b_r2_per_member_densify_planar_chord_and_single_pole_winding() -> None:
    """R2-ORC-1..3: Per-member <=180 densification, spool/tilted planar-chord separation, and unit-sphere polar winding."""
    from oracles import (
        _aeqd_forward,
        _aeqd_inverse,
        _bbox_center,
        _check_rfc7946_winding,
        _densify_polygon_rings,
        _is_pure_planar_chord_ring,
        to_shapely,
    )
    from shapely.geometry import LineString as ShpLineString
    from shapely.geometry.polygon import orient as shapely_orient
    from shapely.ops import transform as shapely_transform

    # R2-ORC-1: MultiPolygon mixing <=180 deg holed Arctic member with >180 deg wide sibling
    wide_sibling = [[[-100.0, -10.0], [100.0, -10.0], [100.0, -5.0], [-100.0, -5.0], [-100.0, -10.0]]]
    holed_arctic = [
        [[-88.0, 70.0], [88.0, 70.0], [88.0, 89.0], [-88.0, 89.0], [-88.0, 70.0]],
        [[-85.0, 75.0], [0.0, 86.0], [85.0, 75.0], [-85.0, 75.0]],
    ]
    bow_hole = [
        [[-85.0, 50.0], [0.0, 50.0], [85.0, 50.0], [85.0, 88.0], [-85.0, 88.0], [-85.0, 50.0]],
        [[-80.0, 60.0], [0.0, 78.0], [80.0, 60.0], [-80.0, 60.0]],
    ]
    for label, member0, rad_km in (
        ("mpHoledAndWide", holed_arctic, 10.0),
        ("mpBowMixed", bow_hole, 0.0),
        ("mpBowMixed", bow_hole, 10.0),
    ):
        mp = {"type": "MultiPolygon", "coordinates": [member0, wide_sibling]}
        dropped = feature({"type": "MultiPolygon", "coordinates": [[member0[0]], wide_sibling]})
        ev_drop = evaluate_buffer(
            {"geom": mp, "radius": rad_km, "units": "kilometers", "steps": 8},
            TurfResult(ok=True, result=dropped),
        )
        assert ev_drop.verdict == Verdict.SUSPECTED_TURF_BUG, f"{label} r={rad_km} dropped hole not caught: {ev_drop.summary}"

        lon0, lat0 = _bbox_center(to_shapely(mp))
        dense_mp = {
            "type": "MultiPolygon",
            "coordinates": [_densify_polygon_rings(member0, 1.0), wide_sibling],
        }
        proj_mp = shapely_transform(
            lambda x, y, z=None: _aeqd_forward(float(x), float(y), lon0, lat0),
            to_shapely(dense_mp),
        )
        buf_mp = proj_mp.buffer(rad_km * 1000.0, quad_segs=8)
        out_polys = []
        for sub in buf_mp.geoms:
            ccw = shapely_orient(sub, sign=1.0)
            rings = [
                [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in ccw.exterior.coords],
                *[
                    [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in h.coords]
                    for h in ccw.interiors
                ],
            ]
            out_polys.append(rings)
        ev_ok = evaluate_buffer(
            {"geom": mp, "radius": rad_km, "units": "kilometers", "steps": 8},
            TurfResult(ok=True, result=feature({"type": "MultiPolygon", "coordinates": out_polys})),
        )
        assert ev_ok.verdict == Verdict.PASS, f"{label} r={rad_km} valid output failed: {ev_ok.summary}"

    # R2-ORC-2: Antimeridian spools (FP) vs tilted wide-line buffer [-170,-70]->[170,70] + 50 km (FN)
    spool_eq = [
        [179.0, -0.5], [178.0, -1.0], [-178.0, -1.0], [-179.0, -0.5],
        [-179.0, 0.5], [-178.0, 1.0], [178.0, 1.0], [179.0, 0.5], [179.0, -0.5],
    ]
    spool_tiny = [
        [179.5, -0.2], [179.0, -0.4], [-179.0, -0.4], [-179.5, -0.2],
        [-179.5, 0.2], [-179.0, 0.4], [179.0, 0.4], [179.5, 0.2], [179.5, -0.2],
    ]
    spool_wide = [
        [150.0, -5.0], [140.0, -10.0], [-140.0, -10.0], [-150.0, -5.0],
        [-150.0, 5.0], [-140.0, 10.0], [140.0, 10.0], [150.0, 5.0], [150.0, -5.0],
    ]
    for label, ring in (("spool_eq", spool_eq), ("spool_tiny", spool_tiny), ("spool_wide", spool_wide)):
        assert not _is_pure_planar_chord_ring(ring), f"{label} falsely classified as pure planar chord"
        assert _check_rfc7946_winding(polygon_geom([ring])) is None, f"{label} CCW rejected"
        assert _check_rfc7946_winding(polygon_geom([list(reversed(ring))])) is not None, f"{label} CW accepted"

    for coords, rad_km, steps in (
        ([[-170.0, -70.0], [170.0, 70.0]], 50.0, 1),
        ([[-170.0, -70.0], [170.0, 70.0]], 50.0, 8),
        ([[-150.0, -60.0], [150.0, 60.0]], 200.0, 8),
    ):
        l0, p0 = _bbox_center(to_shapely(linestring_geom(coords)))
        pl = ShpLineString([_aeqd_forward(x, y, l0, p0) for x, y in coords])
        pb = shapely_orient(pl.buffer(rad_km * 1000.0, quad_segs=steps), sign=1.0)
        ring = [list(_aeqd_inverse(float(x), float(y), l0, p0)) for x, y in pb.exterior.coords]
        assert _is_pure_planar_chord_ring(ring), f"tilted wide line {coords} s={steps} missed"
        assert _check_rfc7946_winding(polygon_geom([ring])) is None, f"tilted wide line {coords} s={steps} CCW rejected"
        assert _check_rfc7946_winding(polygon_geom([list(reversed(ring))])) is not None, f"tilted wide line {coords} s={steps} CW accepted"

    # R2-ORC-3: Valid single-pole capsules with back-hemisphere AEQD bowing (s_np * s_sp < 0, max_rho_c >= pi/2)
    for r_km, end_lat, steps_list in (
        (5000.0, 44.035, (1, 2, 4, 8)),
        (3000.0, 62.0, (1, 2)),
        (1000.0, 80.5, (1,)),
    ):
        for steps in steps_list:
            lc = [[0.0, -89.0], [0.0, end_lat]]
            l0, p0 = _bbox_center(to_shapely(linestring_geom(lc)))
            pl = ShpLineString([_aeqd_forward(x, y, l0, p0) for x, y in lc])
            pb = shapely_orient(pl.buffer(r_km * 1000.0, quad_segs=steps), sign=1.0)
            ring = [list(_aeqd_inverse(float(x), float(y), l0, p0)) for x, y in pb.exterior.coords]
            assert _check_rfc7946_winding(polygon_geom([ring])) is None, f"sp_cap r={r_km} s={steps} CCW rejected"
            assert _check_rfc7946_winding(polygon_geom([list(reversed(ring))])) is not None, f"sp_cap r={r_km} s={steps} CW accepted"


# ---------------------------------------------------------------------------
# Audit E oracle regression tests (E-4, E-5, E-6, E-7a..f, E-8) — pure-append
# ---------------------------------------------------------------------------


def test_audit_e4_unkink_valid_ccw_hole_and_winding_semantics() -> None:
    """E-4: Already-valid Polygon with CCW hole allows preserving or normalizing while catching unsolicited reversals."""
    ccw_outer = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]
    cw_outer = list(reversed(ccw_outer))
    ccw_hole = [[3.0, 3.0], [7.0, 3.0], [7.0, 7.0], [3.0, 7.0], [3.0, 3.0]]
    cw_hole = list(reversed(ccw_hole))

    valid_ccw_hole = feature(polygon_geom([ccw_outer, ccw_hole]))
    # Preserving CCW hole on already-valid input -> PASS (resolves E-4 contradiction)
    ev_preserve = evaluate_unkink_polygon(
        {"geom": valid_ccw_hole},
        TurfResult(ok=True, result=feature_collection([valid_ccw_hole])),
    )
    assert ev_preserve.verdict == Verdict.PASS, ev_preserve.summary

    # Rewinding CCW hole to RFC 7946 CW on already-valid input -> PASS
    ev_rewind = evaluate_unkink_polygon(
        {"geom": valid_ccw_hole},
        TurfResult(ok=True, result=feature_collection([feature(polygon_geom([ccw_outer, cw_hole]))])),
    )
    assert ev_rewind.verdict == Verdict.PASS, ev_rewind.summary

    # Unsolicited CCW outer -> CW outer reversal -> SUSPECTED_TURF_BUG
    ev_flip_outer = evaluate_unkink_polygon(
        {"geom": valid_ccw_hole},
        TurfResult(ok=True, result=feature_collection([feature(polygon_geom([cw_outer, ccw_hole]))])),
    )
    assert ev_flip_outer.verdict == Verdict.SUSPECTED_TURF_BUG

    # Valid CW hole reversed CW -> CCW -> SUSPECTED_TURF_BUG
    valid_cw_hole = feature(polygon_geom([ccw_outer, cw_hole]))
    ev_flip_cw_hole = evaluate_unkink_polygon(
        {"geom": valid_cw_hole},
        TurfResult(ok=True, result=feature_collection([feature(polygon_geom([ccw_outer, ccw_hole]))])),
    )
    assert ev_flip_cw_hole.verdict == Verdict.SUSPECTED_TURF_BUG

    # Valid MultiPolygon mixing CCW-hole and CW-hole members
    outer2 = [[20.0, 0.0], [30.0, 0.0], [30.0, 10.0], [20.0, 10.0], [20.0, 0.0]]
    cw_hole2 = [[23.0, 3.0], [23.0, 7.0], [27.0, 7.0], [27.0, 3.0], [23.0, 3.0]]
    ccw_hole2 = list(reversed(cw_hole2))
    mp_valid = feature({"type": "MultiPolygon", "coordinates": [[ccw_outer, ccw_hole], [outer2, cw_hole2]]})
    ev_mp_preserve = evaluate_unkink_polygon(
        {"geom": mp_valid},
        TurfResult(
            ok=True,
            result=feature_collection([
                feature(polygon_geom([ccw_outer, ccw_hole])),
                feature(polygon_geom([outer2, cw_hole2])),
            ]),
        ),
    )
    assert ev_mp_preserve.verdict == Verdict.PASS

    ev_mp_flip = evaluate_unkink_polygon(
        {"geom": mp_valid},
        TurfResult(
            ok=True,
            result=feature_collection([
                feature(polygon_geom([ccw_outer, ccw_hole])),
                feature(polygon_geom([outer2, ccw_hole2])),
            ]),
        ),
    )
    assert ev_mp_flip.verdict == Verdict.SUSPECTED_TURF_BUG

    # Decomposed kinked bowtie with hole still strictly enforces RFC 7946 CW hole
    bowtie = [[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0], [0.0, 0.0]]
    left_ccw = [[0.0, 0.0], [5.0, 5.0], [0.0, 10.0], [0.0, 0.0]]
    right_ccw = [[5.0, 5.0], [10.0, 0.0], [10.0, 10.0], [5.0, 5.0]]
    hole_cw = [[1.0, 3.0], [1.0, 7.0], [3.0, 5.0], [1.0, 3.0]]
    ev_kink_ccw_hole = evaluate_unkink_polygon(
        {"geom": feature(polygon_geom([bowtie, hole_cw]))},
        TurfResult(
            ok=True,
            result=feature_collection([
                feature(polygon_geom([left_ccw, list(reversed(hole_cw))])),
                feature(polygon_geom([right_ccw])),
            ]),
        ),
    )
    assert ev_kink_ccw_hole.verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_e5_clean_coords_invalid_am_polygons_and_scale_relative_line_floor() -> None:
    """E-5: cleanCoords validates AM & OGC-invalid polygons and enforces scale-relative line floor."""
    am_outer = [[170.0, -5.0], [-170.0, -5.0], [-170.0, 5.0], [170.0, 5.0], [170.0, -5.0]]
    am_outer_extra = [[170.0, -5.0], [-170.0, -5.0], [-170.0, 0.0], [-170.0, 5.0], [170.0, 5.0], [170.0, -5.0]]
    am_hole_cw = [[175.0, -2.0], [175.0, 2.0], [-175.0, 2.0], [-175.0, -2.0], [175.0, -2.0]]
    am_holed = feature(polygon_geom([am_outer_extra, am_hole_cw]))
    am_holed["bbox"] = [170.0, -5.0, -170.0, 5.0]

    bogus_cw_sq = feature(polygon_geom([[[99.0, 99.0], [99.0, 100.0], [100.0, 100.0], [100.0, 99.0], [99.0, 99.0]]]))
    assert evaluate_clean_coords({"geom": am_holed}, TurfResult(ok=True, result=bogus_cw_sq)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_clean_coords({"geom": am_holed}, TurfResult(ok=True, result=feature(polygon_geom([am_outer])))).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_clean_coords(
        {"geom": am_holed},
        TurfResult(ok=True, result=feature(polygon_geom([am_outer, list(reversed(am_hole_cw))]))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG

    # Valid cleaned AM holed polygon (including rotated start vertex across +-180) -> PASS
    am_outer_rot = [[-170.0, -5.0], [-170.0, 5.0], [170.0, 5.0], [170.0, -5.0], [-170.0, -5.0]]
    assert evaluate_clean_coords(
        {"geom": am_holed},
        TurfResult(ok=True, result=feature(polygon_geom([am_outer_rot, am_hole_cw]))),
    ).verdict == Verdict.PASS

    # Genuinely OGC-invalid bowtie with hole: bogus output or dropped hole -> SUSPECTED_TURF_BUG; clean -> PASS
    bowtie_extra = [[0.0, 0.0], [5.0, 5.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0], [0.0, 0.0]]
    bowtie_clean = [[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0], [0.0, 0.0]]
    hole_cw = [[1.0, 3.0], [1.0, 7.0], [3.0, 5.0], [1.0, 3.0]]
    bowtie_holed = feature(polygon_geom([bowtie_extra, hole_cw]))
    assert evaluate_clean_coords({"geom": bowtie_holed}, TurfResult(ok=True, result=bogus_cw_sq)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_clean_coords({"geom": bowtie_holed}, TurfResult(ok=True, result=feature(polygon_geom([bowtie_clean])))).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_clean_coords(
        {"geom": bowtie_holed},
        TurfResult(ok=True, result=feature(polygon_geom([bowtie_clean, hole_cw]))),
    ).verdict == Verdict.PASS

    # Asymmetric invalid bowtie reversed -> SUSPECTED_TURF_BUG
    asym_bow = [[0.0, 0.0], [12.0, 12.0], [12.0, 0.0], [0.0, 6.0], [0.0, 0.0]]
    assert evaluate_clean_coords(
        {"geom": feature(polygon_geom([asym_bow]))},
        TurfResult(ok=True, result=feature(polygon_geom([list(reversed(asym_bow))]))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG

    # Scale-relative line floor: deleting 90-deg corner on 1e-16 L-line -> SUSPECTED_TURF_BUG
    tiny_l = feature(linestring_geom([[0.0, 0.0], [1e-16, 0.0], [1e-16, 1e-16]]))
    tiny_diag = feature(linestring_geom([[0.0, 0.0], [1e-16, 1e-16]]))
    assert evaluate_clean_coords({"geom": tiny_l}, TurfResult(ok=True, result=tiny_diag)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_clean_coords({"geom": tiny_l}, TurfResult(ok=True, result=tiny_l)).verdict == Verdict.PASS


def test_audit_e6_simplify_per_ring_winding_and_zero_tol_scale_relative() -> None:
    """E-6: simplify checks winding per valid feature & per valid ring even on EXPECTED_MODEL_DIFF, and removes tol=0 floor."""
    c_shape = [
        [0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [4.0, 10.0], [4.0, 6.0],
        [6.0, 6.0], [6.0, 4.0], [4.0, 4.0], [4.0, 2.0], [0.0, 2.0], [0.0, 0.0],
    ]
    self_int_simp = [[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0], [0.0, 0.0]]
    sq_ccw = [[20.0, 0.0], [30.0, 0.0], [30.0, 10.0], [20.0, 10.0], [20.0, 0.0]]
    sq_cw = list(reversed(sq_ccw))

    # FC: feat[0] self-intersects under RDP while valid sibling feat[1] flips CCW->CW -> SUSPECTED_TURF_BUG
    fc_orig = feature_collection([feature(polygon_geom([c_shape])), feature(polygon_geom([sq_ccw]))])
    fc_flip = feature_collection([feature(polygon_geom([self_int_simp])), feature(polygon_geom([sq_cw]))])
    ev_fc = evaluate_simplify({"geom": fc_orig, "tolerance": 15.0, "highQuality": True}, TurfResult(ok=True, result=fc_flip))
    assert ev_fc.verdict == Verdict.SUSPECTED_TURF_BUG

    # Single holed Polygon: outer self-intersects while valid hole flips CW->CCW -> SUSPECTED_TURF_BUG
    outer_sq = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]
    cw_hole = [[1.0, 1.0], [1.0, 2.0], [2.0, 2.0], [2.0, 1.0], [1.0, 1.0]]
    ccw_hole = list(reversed(cw_hole))
    ev_hole_flip = evaluate_simplify(
        {"geom": polygon_geom([outer_sq, cw_hole]), "tolerance": 15.0, "highQuality": True},
        TurfResult(ok=True, result=polygon_geom([self_int_simp, ccw_hole])),
    )
    assert ev_hole_flip.verdict == Verdict.SUSPECTED_TURF_BUG

    # Outer self-intersects while valid hole keeps CW -> EXPECTED_MODEL_DIFF
    ev_hole_ok = evaluate_simplify(
        {"geom": polygon_geom([outer_sq, cw_hole]), "tolerance": 15.0, "highQuality": True},
        TurfResult(ok=True, result=polygon_geom([self_int_simp, cw_hole])),
    )
    assert ev_hole_ok.verdict == Verdict.EXPECTED_MODEL_DIFF

    # MultiPolygon: part[0] self-intersects while valid part[1] flips CCW->CW -> SUSPECTED_TURF_BUG
    mp_orig = {"type": "MultiPolygon", "coordinates": [[c_shape], [sq_ccw]]}
    mp_flip = {"type": "MultiPolygon", "coordinates": [[self_int_simp], [sq_cw]]}
    ev_mp = evaluate_simplify({"geom": mp_orig, "tolerance": 15.0, "highQuality": True}, TurfResult(ok=True, result=mp_flip))
    assert ev_mp.verdict == Verdict.SUSPECTED_TURF_BUG

    # tolerance=0.0: 1e-13 line stretched 10x to 1e-12 -> SUSPECTED_TURF_BUG; exact -> PASS
    tiny_line = linestring_geom([[0.0, 0.0], [1e-13, 0.0]])
    stretched = linestring_geom([[0.0, 0.0], [1e-12, 0.0]])
    assert evaluate_simplify({"geom": tiny_line, "tolerance": 0.0, "highQuality": True}, TurfResult(ok=True, result=stretched)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_simplify({"geom": tiny_line, "tolerance": 0.0, "highQuality": True}, TurfResult(ok=True, result=tiny_line)).verdict == Verdict.PASS


def test_audit_e7_tightened_convex_unkink_planar_collinear_overlay_destination() -> None:
    """E-7a..f: Convexity, unkink overlap, planar bounds, collinear/micro intersections, overlay components, destination continuity."""
    from oracles import evaluate_convex
    from oracles_ext import _planar_rhumb_bounds_m

    # E-7a: evaluate_convex explicit convexity check & tight tolerances
    pts_sq = feature_collection([
        feature(point_geom(0.0, 0.0)),
        feature(point_geom(10.0, 0.0)),
        feature(point_geom(10.0, 10.0)),
        feature(point_geom(0.0, 10.0)),
    ])
    concave_dent = feature(polygon_geom([[[0.0, 0.0], [5.0, 0.00018], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]]))
    assert evaluate_convex({"geojson": pts_sq}, TurfResult(ok=True, result=concave_dent)).verdict == Verdict.SUSPECTED_TURF_BUG
    # Even a tiny 1e-10 concave dent (below 1e-9 rel_err!) caught by explicit convexity check
    micro_dent = feature(polygon_geom([[[0.0, 0.0], [5.0, 2e-9], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]]))
    assert evaluate_convex({"geojson": pts_sq}, TurfResult(ok=True, result=micro_dent)).verdict == Verdict.SUSPECTED_TURF_BUG
    pts_drop = feature_collection([
        feature(point_geom(0.0, 0.0)),
        feature(point_geom(10.0, 0.0)),
        feature(point_geom(10.0, 10.0)),
        feature(point_geom(0.0, 10.0)),
        feature(point_geom(5.0, -9e-7)),
    ])
    hull_sq = feature(polygon_geom([[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]]))
    assert evaluate_convex({"geojson": pts_drop}, TurfResult(ok=True, result=hull_sq)).verdict == Verdict.SUSPECTED_TURF_BUG

    # E-7b: evaluate_unkink_polygon overlap tightened to 1e-8
    sq_a = polygon_geom([[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]])
    p1_ov = polygon_geom([[[0.0, 0.0], [5.0004, 0.0], [5.0004, 10.0], [0.0, 10.0], [0.0, 0.0]]])
    p2_ov = polygon_geom([[[4.9996, 0.0], [10.0, 0.0], [10.0, 10.0], [4.9996, 10.0], [4.9996, 0.0]]])
    assert evaluate_unkink_polygon(
        {"geom": feature(sq_a)},
        TurfResult(ok=True, result=feature_collection([feature(p1_ov), feature(p2_ov)])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG

    # E-7c: pt2line & pt2poly planar tight upper bound & no 50m suppression floor
    pt_80 = point_geom(0.0, 80.0)
    seg_80_small = linestring_geom([[0.01, 80.0], [0.0, 80.002]])
    min_r, upper_m, unsc_m, ep_m = _planar_rhumb_bounds_m(0.0, 80.0, [seg_80_small["coordinates"]])
    assert upper_m < ep_m < unsc_m
    # Bogus endpoint distance (ep_m) between upper_m and unsc_m -> SUSPECTED_TURF_BUG (not PASS!)
    ev_planar_bogus = evaluate_point_to_line_distance(
        {"point": pt_80, "line": seg_80_small, "method": "planar", "units": "meters"},
        TurfResult(ok=True, result=ep_m),
    )
    assert ev_planar_bogus.verdict == Verdict.SUSPECTED_TURF_BUG

    # Sub-50m planar-vs-sphere divergence (~14.9% on lat 85 small segment) -> EXPECTED_MODEL_DIFF (not PASS!)
    seg_85 = linestring_geom([[0.0, 85.0], [0.01, 85.0005]])
    _, _, unsc_85, _ = _planar_rhumb_bounds_m(0.005, 85.0002, [seg_85["coordinates"]])
    ev_planar_85 = evaluate_point_to_line_distance(
        {"point": point_geom(0.005, 85.0002), "line": seg_85, "method": "planar", "units": "meters"},
        TurfResult(ok=True, result=unsc_85),
    )
    assert ev_planar_85.verdict == Verdict.EXPECTED_MODEL_DIFF

    # Same tight check on pointToPolygonDistance(planar):
    # - Mid-gap bogus value (170m, between planar_upper ~145.8m and min_unscaled=ep ~193.1m) -> SUSPECTED_TURF_BUG
    # - Exact Turf unscaled value (ep_m ~193.1m, +32.4% / 47.3m < 50m vs sphere) -> EXPECTED_MODEL_DIFF (not PASS!)
    tri_80 = polygon_geom([[[0.01, 80.0], [0.02, 80.004], [0.0, 80.002], [0.01, 80.0]]])
    ev_poly_bogus = evaluate_point_to_polygon_distance(
        {"point": pt_80, "polygon": tri_80, "method": "planar", "units": "meters"},
        TurfResult(ok=True, result=170.0),
    )
    assert ev_poly_bogus.verdict == Verdict.SUSPECTED_TURF_BUG
    ev_poly_unsc = evaluate_point_to_polygon_distance(
        {"point": pt_80, "polygon": tri_80, "method": "planar", "units": "meters"},
        TurfResult(ok=True, result=ep_m),
    )
    assert ev_poly_unsc.verdict == Verdict.EXPECTED_MODEL_DIFF

    # E-7d: lineIntersect & kinks collinear overlap verification + strict scale-relative match_tol
    l1 = linestring_geom([[0.0, 0.0], [4.0, 0.0], [4.0, 4.0]])
    l2 = linestring_geom([[1.0, 0.0], [3.0, 0.0], [3.0, 2.0], [5.0, 2.0]])
    assert evaluate_line_intersect(
        {"line1": l1, "line2": l2},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(999.0, 999.0))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    # Missing discrete 0D crossing (4, 2) while reporting only overlap point (3, 0) -> SUSPECTED_TURF_BUG
    assert evaluate_line_intersect(
        {"line1": l1, "line2": l2},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(3.0, 0.0))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    # Reporting valid overlap endpoint (3, 0) AND discrete crossing (4, 2) -> EXPECTED_MODEL_DIFF
    assert evaluate_line_intersect(
        {"line1": l1, "line2": l2},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(3.0, 0.0)), feature(point_geom(4.0, 2.0))])),
    ).verdict == Verdict.EXPECTED_MODEL_DIFF

    # Same collinear overlap checks in evaluate_kinks
    k_line = feature(linestring_geom([[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [2.0, 4.0], [2.0, 0.0], [3.0, 0.0], [3.0, 2.0], [5.0, 2.0]]))
    assert evaluate_kinks(
        {"geom": k_line},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(999.0, 999.0))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_kinks(
        {"geom": k_line},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(2.0, 0.0))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_kinks(
        {"geom": k_line},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(2.0, 0.0)), feature(point_geom(4.0, 2.0))])),
    ).verdict == Verdict.EXPECTED_MODEL_DIFF

    # Micro 1e-13 crossing/kink returning 9x out-of-bbox [9e-13, 0] -> SUSPECTED_TURF_BUG
    assert evaluate_line_intersect(
        {
            "line1": linestring_geom([[-1e-13, -1e-13], [1e-13, 1e-13]]),
            "line2": linestring_geom([[-1e-13, 1e-13], [1e-13, -1e-13]]),
        },
        TurfResult(ok=True, result=feature_collection([feature(point_geom(9e-13, 0.0))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    tiny_bow = feature(polygon_geom([[[-1e-13, -1e-13], [1e-13, 1e-13], [1e-13, -1e-13], [-1e-13, 1e-13], [-1e-13, -1e-13]]]))
    assert evaluate_kinks(
        {"geom": tiny_bow},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(9e-13, 0.0))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG

    # E-7e: evaluate_overlay catches dropped small MultiPolygon island (area=2.5e-9)
    mp_2 = {
        "type": "MultiPolygon",
        "coordinates": [
            [[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]],
            [[[20.0, 20.0], [20.00005, 20.0], [20.00005, 20.00005], [20.0, 20.00005], [20.0, 20.0]]],
        ],
    }
    only_big = polygon_geom([[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]])
    assert evaluate_overlay("intersect", {"geom1": mp_2, "geom2": mp_2}, TurfResult(ok=True, result=feature(only_big))).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_overlay("intersect", {"geom1": mp_2, "geom2": mp_2}, TurfResult(ok=True, result=feature(mp_2))).verdict == Verdict.PASS

    # E-7f: evaluate_destination catches bogus +-360 deg jump on non-antimeridian move
    sp_e = GEO_SPHERE.Direct(0.0, -10.0, 90.0, 100_000.0)
    assert evaluate_destination(
        {"origin": point_geom(-10.0, 0.0), "distance": 100.0, "bearing": 90.0, "units": "kilometers"},
        TurfResult(ok=True, result=feature(point_geom(sp_e["lon2"] + 360.0, sp_e["lat2"]))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    sp_w = GEO_SPHERE.Direct(0.0, 10.0, -90.0, 100_000.0)
    assert evaluate_destination(
        {"origin": point_geom(10.0, 0.0), "distance": 100.0, "bearing": -90.0, "units": "kilometers"},
        TurfResult(ok=True, result=feature(point_geom(sp_w["lon2"] - 360.0, sp_w["lat2"]))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_e8_antimeridian_bbox_boolean_oracles_and_area_collections() -> None:
    """E-8: RFC 7946 §5.2 AM bbox unwrapping in boolean oracles + GeometryCollection/FeatureCollection in evaluate_area."""
    from oracles import _turf_hybrid_geom_area, evaluate_binary_predicate
    from oracles_ext import evaluate_predicate_ext

    fiji = feature(polygon_geom([[[170.0, -10.0], [-170.0, -10.0], [-170.0, 10.0], [170.0, 10.0], [170.0, -10.0]]]))
    fiji["bbox"] = [170.0, -10.0, -170.0, 10.0]
    atl_pt = point_geom(0.0, 0.0)
    fiji_west_pt = point_geom(-175.0, 0.0)
    fiji_east_pt = point_geom(175.0, 0.0)

    # PIP: Fiji vs Atlantic [0,0] -> False passes, broken planar True -> SUSPECTED_TURF_BUG
    assert evaluate_pip({"point": atl_pt, "polygon": fiji}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
    assert evaluate_pip({"point": atl_pt, "polygon": fiji}, TurfResult(ok=True, result=True)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_pip({"point": fiji_west_pt, "polygon": fiji}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_pip({"point": fiji_east_pt, "polygon": fiji}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS

    # Binary predicates: booleanContains, booleanWithin, booleanIntersects
    assert evaluate_binary_predicate("booleanContains", {"geom1": fiji, "geom2": atl_pt}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
    assert evaluate_binary_predicate("booleanContains", {"geom1": fiji, "geom2": atl_pt}, TurfResult(ok=True, result=True)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_binary_predicate("booleanContains", {"geom1": fiji, "geom2": fiji_west_pt}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_binary_predicate("booleanWithin", {"geom1": fiji_west_pt, "geom2": fiji}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_binary_predicate("booleanIntersects", {"geom1": fiji, "geom2": atl_pt}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS

    # Extended predicates: booleanDisjoint, booleanCrosses, booleanOverlap
    assert evaluate_predicate_ext("booleanDisjoint", {"geom1": fiji, "geom2": atl_pt}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanDisjoint", {"geom1": fiji, "geom2": atl_pt}, TurfResult(ok=True, result=False)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_predicate_ext("booleanDisjoint", {"geom1": fiji, "geom2": fiji_west_pt}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS

    am_line = feature(linestring_geom([[170.0, 0.0], [-170.0, 0.0]]))
    am_line["bbox"] = [170.0, 0.0, -170.0, 0.0]
    atl_box = polygon_geom([[[-10.0, -10.0], [10.0, -10.0], [10.0, 10.0], [-10.0, 10.0], [-10.0, -10.0]]])
    epac_box = polygon_geom([[[175.0, -10.0], [180.0, -10.0], [180.0, 10.0], [175.0, 10.0], [175.0, -10.0]]])
    assert evaluate_predicate_ext("booleanCrosses", {"geom1": am_line, "geom2": atl_box}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanCrosses", {"geom1": am_line, "geom2": atl_box}, TurfResult(ok=True, result=True)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_predicate_ext("booleanCrosses", {"geom1": am_line, "geom2": epac_box}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanCrosses", {"geom1": am_line, "geom2": epac_box}, TurfResult(ok=True, result=False)).verdict == Verdict.SUSPECTED_TURF_BUG

    # Innermost valid Geometry.bbox > Feature.bbox precedence
    fiji_non_am_geom = feature(polygon_geom([[[170.0, -10.0], [-170.0, -10.0], [-170.0, 10.0], [170.0, 10.0], [170.0, -10.0]]]))
    fiji_non_am_geom["bbox"] = [170.0, -10.0, -170.0, 10.0]
    fiji_non_am_geom["geometry"]["bbox"] = [-170.0, -10.0, 170.0, 10.0]
    # Valid non-AM Geometry.bbox overrides AM Feature.bbox -> [0, 0] IS inside planar [-170..170]
    assert evaluate_pip({"point": atl_pt, "polygon": fiji_non_am_geom}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS

    fiji_bad_geom_bbox = feature(polygon_geom([[[170.0, -10.0], [-170.0, -10.0], [-170.0, 10.0], [170.0, 10.0], [170.0, -10.0]]]))
    fiji_bad_geom_bbox["bbox"] = [170.0, -10.0, -170.0, 10.0]
    fiji_bad_geom_bbox["geometry"]["bbox"] = [1.0, 2.0]  # invalid -> falls back to valid AM Feature.bbox
    assert evaluate_pip({"point": atl_pt, "polygon": fiji_bad_geom_bbox}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS

    # booleanValid on valid AM holed Fiji, RFC 7946 §3.1.9 split AM MultiPolygon, and invalid AM bowtie
    fiji_holed = feature(polygon_geom([
        [[170.0, -10.0], [-170.0, -10.0], [-170.0, 10.0], [170.0, 10.0], [170.0, -10.0]],
        [[175.0, -5.0], [175.0, 5.0], [-175.0, 5.0], [-175.0, -5.0], [175.0, -5.0]],
    ]))
    fiji_holed["bbox"] = [170.0, -10.0, -170.0, 10.0]
    assert evaluate_boolean_valid({"geom": fiji_holed}, (), TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_boolean_valid({"geom": fiji_holed}, (), TurfResult(ok=True, result=False)).verdict == Verdict.SUSPECTED_TURF_BUG

    fiji_split_mp = feature({
        "type": "MultiPolygon",
        "coordinates": [
            [[[170.0, -10.0], [180.0, -10.0], [180.0, 10.0], [170.0, 10.0], [170.0, -10.0]]],
            [[[-180.0, -10.0], [-170.0, -10.0], [-170.0, 10.0], [-180.0, 10.0], [-180.0, -10.0]]],
        ],
    })
    fiji_split_mp["bbox"] = [170.0, -10.0, -170.0, 10.0]
    assert evaluate_boolean_valid({"geom": fiji_split_mp}, (), TurfResult(ok=True, result=True)).verdict == Verdict.PASS

    fiji_bowtie = feature(polygon_geom([[[170.0, -10.0], [-170.0, 10.0], [-170.0, -10.0], [170.0, 10.0], [170.0, -10.0]]]))
    fiji_bowtie["bbox"] = [170.0, -10.0, -170.0, 10.0]
    assert evaluate_boolean_valid({"geom": fiji_bowtie}, (), TurfResult(ok=True, result=False)).verdict == Verdict.PASS
    assert evaluate_boolean_valid({"geom": fiji_bowtie}, (), TurfResult(ok=True, result=True)).verdict == Verdict.SUSPECTED_TURF_BUG

    # evaluate_area on GeometryCollection & FeatureCollection (including mixed AM + regular)
    sq1 = polygon_geom([[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]]])
    am_sq = polygon_geom([[[179.0, 0.0], [-179.0, 0.0], [-179.0, 1.0], [179.0, 1.0], [179.0, 0.0]]])
    gc_sq = {"type": "GeometryCollection", "geometries": [sq1]}
    sq1_cd = _chamberlain_duquette_geom_area(sq1)
    assert abs(_geodesic_geom_area(GEO_SPHERE, gc_sq) - _geodesic_geom_area(GEO_SPHERE, sq1)) < 1e-6
    assert evaluate_area({"geojson": gc_sq}, TurfResult(ok=True, result=0.0)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_area({"geojson": gc_sq}, TurfResult(ok=True, result=sq1_cd)).verdict in (
        Verdict.PASS,
        Verdict.EXPECTED_MODEL_DIFF,
    )

    fc_2 = feature_collection([feature(sq1), feature(sq1)])
    assert evaluate_area({"geojson": fc_2}, TurfResult(ok=True, result=0.0)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_area({"geojson": fc_2}, TurfResult(ok=True, result=sq1_cd)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_area({"geojson": fc_2}, TurfResult(ok=True, result=2.0 * sq1_cd)).verdict in (
        Verdict.PASS,
        Verdict.EXPECTED_MODEL_DIFF,
    )

    # Mixed collection combining AM polygon (exact sphere) + regular polygon (Chamberlain-Duquette)
    mixed_fc = feature_collection([feature(gc_sq), feature(am_sq)])
    mixed_hybrid = _turf_hybrid_geom_area(mixed_fc)
    assert evaluate_area({"geojson": mixed_fc}, TurfResult(ok=True, result=mixed_hybrid)).verdict in (
        Verdict.PASS,
        Verdict.EXPECTED_MODEL_DIFF,
    )
    assert evaluate_area({"geojson": feature_collection([])}, TurfResult(ok=True, result=0.0)).verdict == Verdict.PASS
    assert evaluate_area(
        {"geojson": {"type": "Feature", "geometry": None, "properties": {}}},
        TurfResult(ok=True, result=0.0),
    ).verdict == Verdict.PASS


def test_audit_e_r2_blocker1_clean_coords_wide_planar() -> None:
    """R2 Blocker 1 (E-5): cleanCoords keeps planar-valid wide (>180 deg) and invalid wide bowtie polygons planar."""
    wide_poly = feature(polygon_geom([[[-100.0, 0.0], [-95.0, 0.0], [90.0, 0.0], [90.0, 10.0], [-100.0, 10.0], [-100.0, 0.0]]]))
    wide_poly_clean = feature(polygon_geom([[[-100.0, 0.0], [90.0, 0.0], [90.0, 10.0], [-100.0, 10.0], [-100.0, 0.0]]]))
    assert evaluate_clean_coords({"geom": wide_poly}, TurfResult(ok=True, result=wide_poly_clean)).verdict == Verdict.PASS
    assert evaluate_clean_coords(
        {"geom": wide_poly},
        TurfResult(ok=True, result=feature(polygon_geom([list(reversed(wide_poly_clean["geometry"]["coordinates"][0]))]))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    # Error thrown on valid wide_poly must stay SUSPECTED_TURF_BUG (not INVALID_INPUT_DIFF)
    assert evaluate_clean_coords(
        {"geom": wide_poly},
        TurfResult(ok=False, error="unexpected error", error_type="Error"),
    ).verdict == Verdict.SUSPECTED_TURF_BUG

    wide_hole_cw = [[-50.0, 2.0], [-50.0, 8.0], [50.0, 8.0], [50.0, 2.0], [-50.0, 2.0]]
    wide_holed = feature(polygon_geom([wide_poly["geometry"]["coordinates"][0], wide_hole_cw]))
    wide_holed_clean = feature(polygon_geom([wide_poly_clean["geometry"]["coordinates"][0], wide_hole_cw]))
    assert evaluate_clean_coords({"geom": wide_holed}, TurfResult(ok=True, result=wide_holed_clean)).verdict == Verdict.PASS
    assert evaluate_clean_coords({"geom": wide_holed}, TurfResult(ok=True, result=wide_poly_clean)).verdict == Verdict.SUSPECTED_TURF_BUG

    ext_wide = feature(polygon_geom([[[0.0, 0.0], [10.0, 0.0], [200.0, 0.0], [200.0, 10.0], [0.0, 10.0], [0.0, 0.0]]]))
    ext_wide_clean = feature(polygon_geom([[[0.0, 0.0], [200.0, 0.0], [200.0, 10.0], [0.0, 10.0], [0.0, 0.0]]]))
    assert evaluate_clean_coords({"geom": ext_wide}, TurfResult(ok=True, result=ext_wide_clean)).verdict == Verdict.PASS
    assert evaluate_clean_coords(
        {"geom": ext_wide},
        TurfResult(ok=True, result=feature(polygon_geom([list(reversed(ext_wide_clean["geometry"]["coordinates"][0]))]))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_clean_coords(
        {"geom": ext_wide},
        TurfResult(ok=False, error="unexpected error", error_type="Error"),
    ).verdict == Verdict.SUSPECTED_TURF_BUG

    wide_bow = feature(polygon_geom([[[-100.0, 0.0], [-95.0, 0.25], [100.0, 10.0], [100.0, 0.0], [-100.0, 10.0], [-100.0, 0.0]]]))
    wide_bow_clean = feature(polygon_geom([[[-100.0, 0.0], [100.0, 10.0], [100.0, 0.0], [-100.0, 10.0], [-100.0, 0.0]]]))
    bogus_sq = feature(polygon_geom([[[99.0, 99.0], [100.0, 99.0], [100.0, 100.0], [99.0, 100.0], [99.0, 99.0]]]))
    assert evaluate_clean_coords({"geom": wide_bow}, TurfResult(ok=True, result=wide_bow_clean)).verdict == Verdict.PASS
    assert evaluate_clean_coords({"geom": wide_bow}, TurfResult(ok=True, result=bogus_sq)).verdict == Verdict.SUSPECTED_TURF_BUG

    # Raw-planar-invalid, unwrapped-valid am_holed STILL unwraps cleanly and flags errors/dropped holes
    am_outer_extra = [[170.0, -5.0], [-170.0, -5.0], [-170.0, 0.0], [-170.0, 5.0], [170.0, 5.0], [170.0, -5.0]]
    am_outer_clean = [[170.0, -5.0], [-170.0, -5.0], [-170.0, 5.0], [170.0, 5.0], [170.0, -5.0]]
    am_hole_cw = [[175.0, -2.0], [175.0, 2.0], [-175.0, 2.0], [-175.0, -2.0], [175.0, -2.0]]
    am_holed = feature(polygon_geom([am_outer_extra, am_hole_cw]))
    assert evaluate_clean_coords(
        {"geom": am_holed},
        TurfResult(ok=True, result=feature(polygon_geom([am_outer_clean, am_hole_cw]))),
    ).verdict == Verdict.PASS
    assert evaluate_clean_coords(
        {"geom": am_holed},
        TurfResult(ok=True, result=feature(polygon_geom([am_outer_clean]))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_clean_coords(
        {"geom": am_holed},
        TurfResult(ok=False, error="unexpected error", error_type="Error"),
    ).verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_e_r2_blocker2_area_hybrid_extended_lon() -> None:
    """R2 Blocker 2 (E-8): _turf_hybrid_geom_area mirrors @turf/area needsExactSphere on non-crossing extended lon."""
    from oracles import _turf_hybrid_geom_area, _turf_ring_needs_exact_sphere

    ext_sq = polygon_geom([[[190.0, 0.0], [191.0, 0.0], [191.0, 1.0], [190.0, 1.0], [190.0, 0.0]]])
    am_sq = polygon_geom([[[179.0, 0.0], [-179.0, 0.0], [-179.0, 1.0], [179.0, 1.0], [179.0, 0.0]]])
    assert not _turf_ring_needs_exact_sphere(ext_sq["coordinates"][0])
    assert not _turf_ring_needs_exact_sphere([[180.0, 0.0], [181.0, 0.0], [181.0, 1.0], [180.0, 1.0], [180.0, 0.0]])
    assert not _turf_ring_needs_exact_sphere([[180.0, 0.0], [-180.0, 1.0], [-179.0, 1.0], [-179.0, 0.0], [180.0, 0.0]])
    assert not _turf_ring_needs_exact_sphere([[370.0, 0.0], [371.0, 0.0], [371.0, 1.0], [370.0, 1.0], [370.0, 0.0]])
    assert _turf_ring_needs_exact_sphere(am_sq["coordinates"][0])
    assert _turf_ring_needs_exact_sphere([[179.0, 0.0], [181.0, 0.0], [181.0, 1.0], [179.0, 1.0], [179.0, 0.0]])
    assert _turf_ring_needs_exact_sphere([[190.0, 0.0], [-169.0, 0.0], [-169.0, 1.0], [190.0, 1.0], [190.0, 0.0]])
    assert _turf_ring_needs_exact_sphere([[0.0, 80.0], [120.0, 80.0], [-120.0, 80.0], [0.0, 80.0]])

    expected_ext_plus_am = _chamberlain_duquette_geom_area(ext_sq) + _geodesic_geom_area(GEO_SPHERE, am_sq)
    for g_b2 in (
        {"type": "GeometryCollection", "geometries": [ext_sq, am_sq]},
        feature_collection([feature(ext_sq), feature(am_sq)]),
        {"type": "MultiPolygon", "coordinates": [ext_sq["coordinates"], am_sq["coordinates"]]},
    ):
        hyb = _turf_hybrid_geom_area(g_b2)
        assert abs(hyb - expected_ext_plus_am) / expected_ext_plus_am < 1e-12
        ev_ok = evaluate_area({"geojson": g_b2}, TurfResult(ok=True, result=expected_ext_plus_am))
        assert ev_ok.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), ev_ok.summary
        assert ev_ok.metrics["rel_err_hybrid"] < 1e-12
        # Broken AM output must still fail
        assert evaluate_area({"geojson": g_b2}, TurfResult(ok=True, result=expected_ext_plus_am * 1.0005)).verdict == Verdict.SUSPECTED_TURF_BUG
        assert evaluate_area({"geojson": g_b2}, TurfResult(ok=True, result=_chamberlain_duquette_geom_area(ext_sq))).verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_e_r2_blocker3_area_mixed_am_guard() -> None:
    """R2 Blocker 3 (E-8): evaluate_area gates max_lon_jump > 180 guard with rel_err_hybrid > hybrid_rel_tol."""
    tiny_am = polygon_geom([[[179.99, 0.0], [-179.99, 0.0], [-179.99, 0.01], [179.99, 0.01], [179.99, 0.0]]])
    wide_hi = polygon_geom([[[-80.0, 70.0], [80.0, 70.0], [80.0, 85.0], [-80.0, 85.0], [-80.0, 70.0]]])
    wide_hi_cd = _chamberlain_duquette_geom_area(wide_hi)
    tiny_am_sphere = _geodesic_geom_area(GEO_SPHERE, tiny_am)
    expected_mixed = tiny_am_sphere + wide_hi_cd
    for g_b3 in (
        {"type": "GeometryCollection", "geometries": [tiny_am, wide_hi]},
        feature_collection([feature(tiny_am), feature(wide_hi)]),
        {"type": "MultiPolygon", "coordinates": [tiny_am["coordinates"], wide_hi["coordinates"]]},
    ):
        ev_mix = evaluate_area({"geojson": g_b3}, TurfResult(ok=True, result=expected_mixed))
        assert ev_mix.verdict == Verdict.EXPECTED_MODEL_DIFF, ev_mix.summary
        assert ev_mix.metrics["rel_err_hybrid"] < 1e-12
        # Dropped tiny_am or naive huge AM bug still caught as SUSPECTED_TURF_BUG
        assert evaluate_area({"geojson": g_b3}, TurfResult(ok=True, result=wide_hi_cd)).verdict == Verdict.SUSPECTED_TURF_BUG
        assert evaluate_area({"geojson": g_b3}, TurfResult(ok=True, result=expected_mixed + 4.0e12)).verdict == Verdict.SUSPECTED_TURF_BUG
        assert evaluate_area({"geojson": g_b3}, TurfResult(ok=True, result=0.0)).verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_e_r2_blocker4_destination_360_seam() -> None:
    """R2 Blocker 4 (E-7f): evaluate_destination accepts +-360 seam ULP boundary and rejects spurious +-360 jumps."""
    d_ulp3 = math.nextafter(math.nextafter(math.nextafter(90.0, 0.0), 0.0), 0.0)
    p_pos_seam = {"origin": point_geom(270.0, 0.0), "distance": d_ulp3, "bearing": 90.0, "units": "degrees"}
    ev_pos_seam = evaluate_destination(
        p_pos_seam,
        TurfResult(ok=True, result=feature(point_geom(359.99999999999994, 0.0))),
    )
    assert ev_pos_seam.verdict == Verdict.EXPECTED_MODEL_DIFF, ev_pos_seam.summary

    p_neg_seam = {"origin": point_geom(-270.0, 0.0), "distance": d_ulp3, "bearing": -90.0, "units": "degrees"}
    ev_neg_seam = evaluate_destination(
        p_neg_seam,
        TurfResult(ok=True, result=feature(point_geom(-359.99999999999994, 0.0))),
    )
    assert ev_neg_seam.verdict == Verdict.EXPECTED_MODEL_DIFF, ev_neg_seam.summary

    # Opposite sign (-360 when +360 expected) must be rejected
    assert evaluate_destination(
        p_pos_seam,
        TurfResult(ok=True, result=feature(point_geom(-359.99999999999994, 0.0))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG

    # Spurious +-360 jump away from +-360 seam (including near 0 deg) must remain strictly rejected
    sp_e = GEO_SPHERE.Direct(0.0, -10.0, 90.0, 100_000.0)
    assert evaluate_destination(
        {"origin": point_geom(-10.0, 0.0), "distance": 100.0, "bearing": 90.0, "units": "kilometers"},
        TurfResult(ok=True, result=feature(point_geom(sp_e["lon2"] + 360.0, sp_e["lat2"]))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    sp_zero = GEO_SPHERE.Direct(0.0, 0.0, -90.0, 1.0)
    assert evaluate_destination(
        {"origin": point_geom(0.0, 0.0), "distance": 0.001, "bearing": -90.0, "units": "kilometers"},
        TurfResult(ok=True, result=feature(point_geom(sp_zero["lon2"] + 360.0, sp_zero["lat2"]))),
    ).verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_56_pt2poly_spherical_pip_oracle_sync() -> None:
    """Finding 56-3: evaluate_point_to_polygon_distance(geodesic) uses exact spherical PIP."""
    from oracles_ext import (
        _extract_kink_lines,
        _is_point_in_spherical_polygon,
        _min_distance_sphere_and_wgs84_m,
    )

    wide_poly = polygon_geom(
        [[[-60.0, 50.0], [60.0, 50.0], [60.0, 70.0], [-60.0, 70.0], [-60.0, 50.0]]]
    )
    tiny_poly = polygon_geom(
        [[[-0.1, 45.0], [0.1, 45.0], [0.1, 46.0], [-0.1, 46.0], [-0.1, 45.0]]]
    )
    world_outer_ccw = [
        [-170.0, -80.0],
        [-60.0, -80.0],
        [60.0, -80.0],
        [170.0, -80.0],
        [170.0, 80.0],
        [60.0, 80.0],
        [-60.0, 80.0],
        [-170.0, 80.0],
        [-170.0, -80.0],
    ]
    world_hole_cw = [[-10.0, -10.0], [-10.0, 10.0], [10.0, 10.0], [10.0, -10.0], [-10.0, -10.0]]
    world_mask = polygon_geom([world_outer_ccw, world_hole_cw])
    world_mask_cw = polygon_geom([list(reversed(world_outer_ccw)), list(reversed(world_hole_cw))])

    tropical_band = polygon_geom(
        [
            [[0.0, -30.0], [120.0, -30.0], [-120.0, -30.0], [0.0, -30.0]],
            [[0.0, 30.0], [-120.0, 30.0], [120.0, 30.0], [0.0, 30.0]],
        ]
    )
    complement_band = polygon_geom(
        [
            [[0.0, 60.0], [-120.0, 60.0], [120.0, 60.0], [0.0, 60.0]],
            [[0.0, 30.0], [120.0, 30.0], [-120.0, 30.0], [0.0, 30.0]],
        ]
    )
    complement_band_same_wind = polygon_geom(
        [
            [[0.0, 60.0], [-120.0, 60.0], [120.0, 60.0], [0.0, 60.0]],
            [[0.0, 30.0], [-120.0, 30.0], [120.0, 30.0], [0.0, 30.0]],
        ]
    )
    am_holed = polygon_geom(
        [
            [[170.0, 0.0], [-170.0, 0.0], [-170.0, 10.0], [170.0, 10.0], [170.0, 0.0]],
            [[175.0, 3.0], [175.0, 7.0], [-175.0, 7.0], [-175.0, 3.0], [175.0, 3.0]],
        ]
    )
    island_in_hole_mp = {
        "type": "MultiPolygon",
        "coordinates": [
            [
                [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]],
                [[3.0, 3.0], [3.0, 7.0], [7.0, 7.0], [7.0, 3.0], [3.0, 3.0]],
            ],
            [
                [[4.0, 4.0], [6.0, 4.0], [6.0, 6.0], [4.0, 6.0], [4.0, 4.0]],
            ],
        ],
    }

    # (label, pt, poly, expected_inside)
    cases: list[tuple[str, tuple[float, float], dict[str, object], bool]] = [
        ("widePoly [0,60] lune outside", (0.0, 60.0), wide_poly, False),
        ("widePoly [0,50] planar south edge outside gc", (0.0, 50.0), wide_poly, False),
        ("widePoly [0,69] spherical inside", (0.0, 69.0), wide_poly, True),
        ("tinyPoly [0,45.0000366] lune outside", (0.0, 45.0000366), tiny_poly, False),
        ("tinyPoly [0,45] planar edge outside gc", (0.0, 45.0), tiny_poly, False),
        ("tinyPoly [0,45.00005] spherical inside", (0.0, 45.00005), tiny_poly, True),
        ("worldMask [0,0] inside hole", (0.0, 0.0), world_mask, False),
        ("worldMask [30,0] solid interior", (30.0, 0.0), world_mask, True),
        ("worldMask [180,0] outside Pacific gap", (180.0, 0.0), world_mask, False),
        ("worldMaskCW [0,0] inside hole", (0.0, 0.0), world_mask_cw, False),
        ("worldMaskCW [30,0] solid interior", (30.0, 0.0), world_mask_cw, True),
        ("worldMaskCW [180,0] outside Pacific gap", (180.0, 0.0), world_mask_cw, False),
        ("tropicalBand [0,0] inside band", (0.0, 0.0), tropical_band, True),
        ("tropicalBand [0,-89] outside S pole", (0.0, -89.0), tropical_band, False),
        ("tropicalBand [0,89] inside N hole", (0.0, 89.0), tropical_band, False),
        ("complementBand [0,45] inside band", (0.0, 45.0), complement_band, True),
        ("complementBand [0,89] outside N pole", (0.0, 89.0), complement_band, False),
        ("complementBand [0,0] inside S hole", (0.0, 0.0), complement_band, False),
        ("complementBandSameWind [0,45] inside", (0.0, 45.0), complement_band_same_wind, True),
        ("complementBandSameWind [0,89] outside", (0.0, 89.0), complement_band_same_wind, False),
        ("amHoled [180,5] inside AM hole", (180.0, 5.0), am_holed, False),
        ("amHoled [172,5] solid AM interior", (172.0, 5.0), am_holed, True),
        ("islandInHoleMP [5,5] inside island", (5.0, 5.0), island_in_hole_mp, True),
        ("islandInHoleMP [3.5,5] in moat", (3.5, 5.0), island_in_hole_mp, False),
    ]

    for label, (plon, plat), poly, expected_inside in cases:
        assert _is_point_in_spherical_polygon(plon, plat, poly) is expected_inside, (
            f"{label}: spherical PIP mismatch"
        )
        sphere_m, _ = _min_distance_sphere_and_wgs84_m(plon, plat, _extract_kink_lines(poly))
        signed_m = -sphere_m if expected_inside else sphere_m
        payload = {
            "point": point_geom(plon, plat),
            "polygon": poly,
            "method": "geodesic",
            "units": "meters",
        }
        ev_ok = evaluate_point_to_polygon_distance(payload, TurfResult(ok=True, result=signed_m))
        assert ev_ok.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), (
            f"{label}: expected PASS/EXPECTED_MODEL_DIFF, got {ev_ok.verdict} ({ev_ok.summary})"
        )
        assert ev_ok.metrics["expected_sign"] == (-1 if expected_inside else 1)

        # Wrong-sign output must always be caught as SUSPECTED_TURF_BUG
        ev_wrong_sign = evaluate_point_to_polygon_distance(
            payload, TurfResult(ok=True, result=-signed_m)
        )
        assert ev_wrong_sign.verdict == Verdict.SUSPECTED_TURF_BUG, (
            f"{label}: wrong sign slipped as {ev_wrong_sign.verdict} ({ev_wrong_sign.summary})"
        )

    # tinyPoly [0, 45.0000366] (0.78m < 1m) must strictly be Verdict.PASS (no WGS84 diff)
    tiny_lune_m, _ = _min_distance_sphere_and_wgs84_m(0.0, 45.0000366, _extract_kink_lines(tiny_poly))
    ev_tiny_pass = evaluate_point_to_polygon_distance(
        {"point": point_geom(0.0, 45.0000366), "polygon": tiny_poly, "method": "geodesic", "units": "meters"},
        TurfResult(ok=True, result=tiny_lune_m),
    )
    assert ev_tiny_pass.verdict == Verdict.PASS

    # Equatorial CCW/CW rings near lat=0 must have continuous sign at North Pole [0, 90] (no cliff)
    for lat in (1e-9, 0.0, -1e-11, -1.0):
        ccw_eq = polygon_geom([[[0.0, lat], [120.0, lat], [-120.0, lat], [0.0, lat]]])
        cw_eq = polygon_geom([[[0.0, lat], [-120.0, lat], [120.0, lat], [0.0, lat]]])
        assert _is_point_in_spherical_polygon(0.0, 90.0, ccw_eq) is True
        assert _is_point_in_spherical_polygon(0.0, 90.0, cw_eq) is False

    # Equator boundary point returns PASS (not EXPECTED_MODEL_DIFF)
    sq = polygon_geom([[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]]])
    ev_eq_bnd = evaluate_point_to_polygon_distance(
        {"point": point_geom(0.5, 0.0), "polygon": sq, "method": "geodesic", "units": "meters"},
        TurfResult(ok=True, result=0.0),
    )
    assert ev_eq_bnd.verdict == Verdict.PASS


def test_audit_58_pt2poly_pole_touching_and_both_poles_rfc7946() -> None:
    """Findings 58-1 & 58-2: 1-pole opposite-enclosing rings and >2*pi both-poles RFC 7946 rings in spherical PIP oracle."""
    from oracles_ext import (
        _extract_kink_lines,
        _is_point_in_spherical_polygon,
        _min_distance_sphere_and_wgs84_m,
    )

    repro1_ring = [[0.0, -80.0], [180.0, -80.0], [-179.0, 70.0], [-60.0, 70.0], [60.0, 70.0], [179.0, 70.0], [178.0, -79.0], [0.0, -80.0]]
    repro1 = polygon_geom([repro1_ring])
    repro1_north_mirror = polygon_geom(
        [[[0.0, 80.0], [180.0, 80.0], [178.0, 79.0], [179.0, -70.0], [60.0, -70.0], [-60.0, -70.0], [-179.0, -70.0], [0.0, 80.0]]]
    )
    repro1_stouch_hole_cw = [[0.0, -90.0], [179.4, 80.0], [60.0, 80.0], [-60.0, 80.0], [179.8, 80.0], [0.0, -90.0]]
    repro2_ring = [[0.0, -90.0], [1.0, 70.0], [120.0, 70.0], [-120.0, 70.0], [-1.0, 70.0], [0.0, -90.0]]
    repro2_north_mirror_ring = [[0.0, 90.0], [-1.0, -70.0], [-120.0, -70.0], [120.0, -70.0], [1.0, -70.0], [0.0, 90.0]]
    repro2 = polygon_geom([repro2_ring])
    polar_hole_85_cw = [[0.0, 85.0], [-90.0, 85.0], [180.0, 85.0], [90.0, 85.0], [0.0, 85.0]]
    repro2_stouch_hole_cw = [[0.0, -90.0], [-0.5, 80.0], [-120.0, 80.0], [120.0, 80.0], [0.5, 80.0], [0.0, -90.0]]
    repro2_ntouch_hole_cw = [[0.0, 90.0], [0.5, -80.0], [120.0, -80.0], [-120.0, -80.0], [-0.5, -80.0], [0.0, 90.0]]

    global_mask_90_ring = [
        [-170.0, -90.0], [-60.0, -90.0], [60.0, -90.0], [170.0, -90.0],
        [170.0, 0.0], [170.0, 90.0], [60.0, 90.0], [-60.0, 90.0],
        [-170.0, 90.0], [-170.0, 0.0], [-170.0, -90.0],
    ]
    sq_hole_cw = [[-10.0, -10.0], [-10.0, 10.0], [10.0, 10.0], [10.0, -10.0], [-10.0, -10.0]]
    global_mask_90 = polygon_geom([global_mask_90_ring])
    global_mask_90_holed_cw = polygon_geom([global_mask_90_ring, sq_hole_cw])
    global_mask_90_holed_ccw = polygon_geom([global_mask_90_ring, list(reversed(sq_hole_cw))])
    lune_240 = polygon_geom([[[0.0, -90.0], [-120.0, 0.0], [0.0, 90.0], [0.0, 0.0], [0.0, -90.0]]])
    lune_60 = polygon_geom([[[0.0, -90.0], [60.0, 0.0], [0.0, 90.0], [0.0, 0.0], [0.0, -90.0]]])

    world_touch_s_ring = [
        [-170.0, -90.0], [-60.0, -90.0], [60.0, -90.0], [170.0, -90.0],
        [170.0, 80.0], [60.0, 80.0], [-60.0, 80.0], [-170.0, 80.0], [-170.0, -90.0],
    ]
    world_touch_s_hole_cw = [
        [0.0, -90.0], [-150.0, 0.0], [-150.0, 60.0], [-50.0, 60.0],
        [50.0, 60.0], [150.0, 60.0], [150.0, 0.0], [0.0, -90.0],
    ]
    world_touch_n_hole_cw = [
        [0.0, 90.0], [150.0, 0.0], [150.0, -60.0], [50.0, -60.0],
        [-50.0, -60.0], [-150.0, -60.0], [-150.0, 0.0], [0.0, 90.0],
    ]
    world_touch_s = polygon_geom([world_touch_s_ring])
    world_touch_s_holed_cw = polygon_geom([world_touch_s_ring, world_touch_s_hole_cw])
    world_touch_s_holed_ccw = polygon_geom([world_touch_s_ring, list(reversed(world_touch_s_hole_cw))])
    gm90_stouch_cw = polygon_geom([global_mask_90_ring, world_touch_s_hole_cw])
    gm90_stouch_ccw = polygon_geom([global_mask_90_ring, list(reversed(world_touch_s_hole_cw))])
    gm90_ntouch_cw = polygon_geom([global_mask_90_ring, world_touch_n_hole_cw])
    gm90_ntouch_ccw = polygon_geom([global_mask_90_ring, list(reversed(world_touch_n_hole_cw))])

    antarctica_ccw = [[0.0, -90.0], [-60.0, -75.0], [-120.0, -75.0], [180.0, -75.0], [120.0, -75.0], [60.0, -75.0], [0.0, -90.0]]
    over_pole_ccw = [[0.0, 45.0], [180.0, 45.0], [-90.0, 45.0], [0.0, 45.0]]

    cases: list[tuple[str, tuple[float, float], dict[str, object], bool]] = [
        ("58-1 Repro1 [0,90] inside", (0.0, 90.0), repro1, True),
        ("58-1 Repro1 [0,85] inside", (0.0, 85.0), repro1, True),
        ("58-1 Repro1 [0,0] outside", (0.0, 0.0), repro1, False),
        ("58-1 Repro1 NorthMirror [0,-90] inside", (0.0, -90.0), repro1_north_mirror, True),
        ("58-1 Repro1 NorthMirror [0,0] outside", (0.0, 0.0), repro1_north_mirror, False),
        ("58-1 Repro2 [0,90] inside", (0.0, 90.0), repro2, True),
        ("58-1 Repro2 [180,0] outside", (180.0, 0.0), repro2, False),
        ("58-1 Repro2+85N CW hole [0,90]", (0.0, 90.0), polygon_geom([repro2_ring, polar_hole_85_cw]), False),
        ("58-1 Repro2+85N CW hole [0,80]", (0.0, 80.0), polygon_geom([repro2_ring, polar_hole_85_cw]), True),
        ("58-1 Repro2+85N CCW hole [0,90]", (0.0, 90.0), polygon_geom([repro2_ring, list(reversed(polar_hole_85_cw))]), False),
        ("58-1 Repro2+85N CCW hole [0,80]", (0.0, 80.0), polygon_geom([repro2_ring, list(reversed(polar_hole_85_cw))]), True),
        ("58-1 Repro2+S-touch CW hole [0,90]", (0.0, 90.0), polygon_geom([repro2_ring, repro2_stouch_hole_cw]), False),
        ("58-1 Repro2+S-touch CW hole [120,75]", (120.0, 75.0), polygon_geom([repro2_ring, repro2_stouch_hole_cw]), True),
        ("58-1 Repro2+S-touch CCW hole [0,90]", (0.0, 90.0), polygon_geom([repro2_ring, list(reversed(repro2_stouch_hole_cw))]), False),
        ("58-1 Repro2+S-touch CCW hole [120,75]", (120.0, 75.0), polygon_geom([repro2_ring, list(reversed(repro2_stouch_hole_cw))]), True),
        ("58-1 Repro2N+N-touch CW hole [0,-90]", (0.0, -90.0), polygon_geom([repro2_north_mirror_ring, repro2_ntouch_hole_cw]), False),
        ("58-1 Repro2N+N-touch CW hole [120,-75]", (120.0, -75.0), polygon_geom([repro2_north_mirror_ring, repro2_ntouch_hole_cw]), True),
        ("58-1 Repro2N+N-touch CCW hole [0,-90]", (0.0, -90.0), polygon_geom([repro2_north_mirror_ring, list(reversed(repro2_ntouch_hole_cw))]), False),
        ("58-1 Repro2N+N-touch CCW hole [120,-75]", (120.0, -75.0), polygon_geom([repro2_north_mirror_ring, list(reversed(repro2_ntouch_hole_cw))]), True),
        ("58-1 Repro1+S-touch CW hole [0,90]", (0.0, 90.0), polygon_geom([repro1_ring, repro1_stouch_hole_cw]), False),
        ("58-1 Repro1+S-touch CW hole [60,75]", (60.0, 75.0), polygon_geom([repro1_ring, repro1_stouch_hole_cw]), True),
        ("58-1 Repro1+S-touch CCW hole [0,90]", (0.0, 90.0), polygon_geom([repro1_ring, list(reversed(repro1_stouch_hole_cw))]), False),
        ("58-1 Repro1+S-touch CCW hole [60,75]", (60.0, 75.0), polygon_geom([repro1_ring, list(reversed(repro1_stouch_hole_cw))]), True),
        ("58-2 GlobalMask90 [0,0] inside", (0.0, 0.0), global_mask_90, True),
        ("58-2 GlobalMask90 [180,0] outside", (180.0, 0.0), global_mask_90, False),
        ("58-2 GlobalMask90+sqCW [0,0] hole", (0.0, 0.0), global_mask_90_holed_cw, False),
        ("58-2 GlobalMask90+sqCW [30,0] solid", (30.0, 0.0), global_mask_90_holed_cw, True),
        ("58-2 GlobalMask90+sqCCW [0,0] hole", (0.0, 0.0), global_mask_90_holed_ccw, False),
        ("58-2 GlobalMask90+sqCCW [30,0] solid", (30.0, 0.0), global_mask_90_holed_ccw, True),
        ("58-2 GlobalMask90+S-touchCW [0,0] hole", (0.0, 0.0), gm90_stouch_cw, False),
        ("58-2 GlobalMask90+S-touchCW [160,0] solid", (160.0, 0.0), gm90_stouch_cw, True),
        ("58-2 GlobalMask90+S-touchCW [0,75] solid", (0.0, 75.0), gm90_stouch_cw, True),
        ("58-2 GlobalMask90+S-touchCCW [0,0] hole", (0.0, 0.0), gm90_stouch_ccw, False),
        ("58-2 GlobalMask90+S-touchCCW [160,0] solid", (160.0, 0.0), gm90_stouch_ccw, True),
        ("58-2 GlobalMask90+S-touchCCW [0,75] solid", (0.0, 75.0), gm90_stouch_ccw, True),
        ("58-2 GlobalMask90+N-touchCW [0,0] hole", (0.0, 0.0), gm90_ntouch_cw, False),
        ("58-2 GlobalMask90+N-touchCW [160,0] solid", (160.0, 0.0), gm90_ntouch_cw, True),
        ("58-2 GlobalMask90+N-touchCW [0,-75] solid", (0.0, -75.0), gm90_ntouch_cw, True),
        ("58-2 GlobalMask90+N-touchCCW [0,0] hole", (0.0, 0.0), gm90_ntouch_ccw, False),
        ("58-2 GlobalMask90+N-touchCCW [160,0] solid", (160.0, 0.0), gm90_ntouch_ccw, True),
        ("58-2 GlobalMask90+N-touchCCW [0,-75] solid", (0.0, -75.0), gm90_ntouch_ccw, True),
        ("58-2 Lune240CCW [120,0] inside", (120.0, 0.0), lune_240, True),
        ("58-2 Lune240CCW [-60,0] outside", (-60.0, 0.0), lune_240, False),
        ("58-2 Lune240CCW [180,0] antipode inside", (180.0, 0.0), lune_240, True),
        ("58-2 Lune60CCW [30,0] inside", (30.0, 0.0), lune_60, True),
        ("58-2 Lune60CCW [180,0] outside", (180.0, 0.0), lune_60, False),
        ("WorldMaskTouchS [0,0] inside", (0.0, 0.0), world_touch_s, True),
        ("WorldMaskTouchS [180,0] outside", (180.0, 0.0), world_touch_s, False),
        ("WorldMaskTouchS [0,90] outside", (0.0, 90.0), world_touch_s, False),
        ("WorldMaskTouchS+holeCW [0,0] hole", (0.0, 0.0), world_touch_s_holed_cw, False),
        ("WorldMaskTouchS+holeCW [160,0] solid", (160.0, 0.0), world_touch_s_holed_cw, True),
        ("WorldMaskTouchS+holeCCW [0,0] hole", (0.0, 0.0), world_touch_s_holed_ccw, False),
        ("WorldMaskTouchS+holeCCW [160,0] solid", (160.0, 0.0), world_touch_s_holed_ccw, True),
        ("Antarctica CCW [180,-85] inside", (180.0, -85.0), polygon_geom([antarctica_ccw]), True),
        ("Antarctica CW [180,-85] inside", (180.0, -85.0), polygon_geom([list(reversed(antarctica_ccw))]), True),
        ("Antarctica CW [0,90] outside", (0.0, 90.0), polygon_geom([list(reversed(antarctica_ccw))]), False),
        ("overPolePoly CCW [-90,60] inside", (-90.0, 60.0), polygon_geom([over_pole_ccw]), True),
        ("overPolePoly CW [-90,60] inside", (-90.0, 60.0), polygon_geom([list(reversed(over_pole_ccw))]), True),
        ("overPolePoly CW [90,60] outside", (90.0, 60.0), polygon_geom([list(reversed(over_pole_ccw))]), False),
    ]

    for label, (plon, plat), poly, expected_inside in cases:
        assert _is_point_in_spherical_polygon(plon, plat, poly) is expected_inside, (
            f"{label}: spherical PIP mismatch"
        )
        sphere_m, _ = _min_distance_sphere_and_wgs84_m(plon, plat, _extract_kink_lines(poly))
        signed_m = -sphere_m if expected_inside else sphere_m
        payload = {
            "point": point_geom(plon, plat),
            "polygon": poly,
            "method": "geodesic",
            "units": "meters",
        }
        ev_ok = evaluate_point_to_polygon_distance(payload, TurfResult(ok=True, result=signed_m))
        assert ev_ok.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), (
            f"{label}: expected PASS/EXPECTED_MODEL_DIFF, got {ev_ok.verdict} ({ev_ok.summary})"
        )
        assert ev_ok.metrics["expected_sign"] == (-1 if expected_inside else 1)

        ev_wrong_sign = evaluate_point_to_polygon_distance(
            payload, TurfResult(ok=True, result=-signed_m)
        )
        assert ev_wrong_sign.verdict == Verdict.SUSPECTED_TURF_BUG, (
            f"{label}: wrong sign slipped as {ev_wrong_sign.verdict} ({ev_wrong_sign.summary})"
        )

    # Continuity across +/-89.9999 -> +/-90.0 for CCW 1-pole-touching holes (Blockers 1 & 2)
    gm_north_near = [
        [-170.0, -90.0], [-60.0, -90.0], [60.0, -90.0], [170.0, -90.0],
        [170.0, 0.0], [170.0, 89.9999], [60.0, 89.9999], [-60.0, 89.9999],
        [-170.0, 89.9999], [-170.0, 0.0], [-170.0, -90.0],
    ]
    gm_south_near = [
        [-170.0, -89.9999], [-60.0, -89.9999], [60.0, -89.9999], [170.0, -89.9999],
        [170.0, 0.0], [170.0, 90.0], [60.0, 90.0], [-60.0, 90.0],
        [-170.0, 90.0], [-170.0, 0.0], [-170.0, -89.9999],
    ]
    repro2_stouch_near_ccw = list(reversed([[0.0, -89.9999], [-0.5, 80.0], [-120.0, 80.0], [120.0, 80.0], [0.5, 80.0], [0.0, -89.9999]]))
    repro2_ntouch_near_ccw = list(reversed([[0.0, 89.9999], [0.5, -80.0], [120.0, -80.0], [-120.0, -80.0], [-0.5, -80.0], [0.0, 89.9999]]))
    assert _is_point_in_spherical_polygon(0.0, 0.0, polygon_geom([gm_north_near, list(reversed(world_touch_s_hole_cw))])) is False
    assert _is_point_in_spherical_polygon(0.0, 0.0, gm90_stouch_ccw) is False
    assert _is_point_in_spherical_polygon(0.0, 0.0, polygon_geom([gm_south_near, list(reversed(world_touch_n_hole_cw))])) is False
    assert _is_point_in_spherical_polygon(0.0, 0.0, gm90_ntouch_ccw) is False
    assert _is_point_in_spherical_polygon(0.0, 90.0, polygon_geom([repro2_ring, repro2_stouch_near_ccw])) is False
    assert _is_point_in_spherical_polygon(0.0, 90.0, polygon_geom([repro2_ring, list(reversed(repro2_stouch_hole_cw))])) is False
    assert _is_point_in_spherical_polygon(0.0, -90.0, polygon_geom([repro2_north_mirror_ring, repro2_ntouch_near_ccw])) is False
    assert _is_point_in_spherical_polygon(0.0, -90.0, polygon_geom([repro2_north_mirror_ring, list(reversed(repro2_ntouch_hole_cw))])) is False

    # Both-poles CW meridian lune holes (60 deg and 240 deg) inside globalMask90
    gm_lune60 = polygon_geom([global_mask_90_ring, [[0.0, -90.0], [-30.0, 0.0], [0.0, 90.0], [30.0, 0.0], [0.0, -90.0]]])
    gm_lune240 = polygon_geom([global_mask_90_ring, [[0.0, -90.0], [-120.0, 0.0], [0.0, 90.0], [120.0, 0.0], [0.0, -90.0]]])
    assert _is_point_in_spherical_polygon(0.0, 0.0, gm_lune60) is False
    assert _is_point_in_spherical_polygon(100.0, 0.0, gm_lune60) is True
    assert _is_point_in_spherical_polygon(0.0, 0.0, gm_lune240) is False
    assert _is_point_in_spherical_polygon(145.0, 0.0, gm_lune240) is True


def test_audit_area44_narrow_equator_band_and_non_geo_hybrid_parity() -> None:
    """Findings 44-1 & 44-2: zero-cancellation narrow equatorial polar bands & non-geo hybrid parity."""
    from oracles import GEO_WGS84, _geodesic_polygon_area, _turf_hybrid_geom_area

    def make6(lat: float, cw: bool = False) -> list[list[float]]:
        ring = [[lon, lat] for lon in (0.0, 60.0, 120.0, 180.0, -120.0, -60.0)]
        if cw:
            ring.reverse()
        ring.append(ring[0])
        return ring

    r2 = TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M

    # 44-2: Cross-equator & same-side near-equator narrow polar bands down to eps = 1e-14 deg
    for eps in (1e-6, 1e-7, 1e-8, 1e-10, 1e-12, 1e-14):
        s = math.sin(math.radians(eps))
        exact_cross = 24.0 * math.atan(s / math.sqrt(3.0)) * r2
        g_cross = polygon_geom([make6(-eps, False), make6(eps, True)])
        ora_sphere = _geodesic_polygon_area(GEO_SPHERE, g_cross["coordinates"])
        ora_wgs84 = _geodesic_polygon_area(GEO_WGS84, g_cross["coordinates"])
        assert abs(ora_sphere - exact_cross) / exact_cross < 1e-14, (
            f"eps={eps}: sphere={ora_sphere} vs exact={exact_cross}"
        )
        assert 0.995 < ora_wgs84 / exact_cross < 0.998, f"eps={eps}: wgs84={ora_wgs84}"
        ev = evaluate_area({"geojson": g_cross}, TurfResult(ok=True, result=exact_cross))
        assert ev.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), ev.summary
        assert ev.metrics["rel_err_sphere"] < 1e-14

        # Reversed winding [+eps CW, -eps CCW] gives identical positive band; oversized [+eps CCW, -eps CW] is negative
        ora_rev = _geodesic_polygon_area(GEO_SPHERE, [make6(eps, True), make6(-eps, False)])
        ora_over = _geodesic_polygon_area(GEO_SPHERE, [make6(eps, False), make6(-eps, True)])
        assert abs(ora_rev - exact_cross) / exact_cross < 1e-14
        assert abs(ora_over + exact_cross) / exact_cross < 1e-14

        # Same-side near-equator bands [+eps, +2*eps] and [-2*eps, -eps]
        s2 = math.sin(math.radians(2.0 * eps))
        exact_same = 12.0 * (math.atan(s2 / math.sqrt(3.0)) - math.atan(s / math.sqrt(3.0))) * r2
        ora_n = _geodesic_polygon_area(GEO_SPHERE, [make6(eps, False), make6(2.0 * eps, True)])
        ora_s = _geodesic_polygon_area(GEO_SPHERE, [make6(-2.0 * eps, False), make6(-eps, True)])
        assert abs(ora_n - exact_same) / exact_same < 1e-14
        assert abs(ora_s - exact_same) / exact_same < 1e-14

    # Wide cross-equator band [-55, +55] where WGS84 diff < 0.2% returns strict Verdict.PASS
    g_wide = polygon_geom([make6(-55.0, False), make6(55.0, True)])
    wide_sphere = _geodesic_polygon_area(GEO_SPHERE, g_wide["coordinates"])
    ev_wide = evaluate_area({"geojson": g_wide}, TurfResult(ok=True, result=wide_sphere))
    assert ev_wide.verdict == Verdict.PASS, ev_wide.summary
    assert ev_wide.metrics["rel_err_sphere"] < 1e-14

    # 44-1: Non-geographic outer + span>180 hole must stay on CD in _turf_hybrid_geom_area
    non_geo_polys = [
        polygon_geom(
            [
                [[-400.0, 0.0], [400.0, 0.0], [400.0, 80.0], [-400.0, 80.0], [-400.0, 0.0]],
                [[-95.0, 10.0], [0.0, 10.0], [95.0, 10.0], [95.0, 70.0], [0.0, 70.0], [-95.0, 70.0], [-95.0, 10.0]],
            ]
        ),
        polygon_geom(
            [
                [[0.0, 0.0], [400.0, 0.0], [400.0, 80.0], [0.0, 80.0], [0.0, 0.0]],
                [[10.0, 10.0], [105.0, 10.0], [200.0, 10.0], [200.0, 70.0], [105.0, 70.0], [10.0, 70.0], [10.0, 10.0]],
            ]
        ),
        polygon_geom(
            [
                [[0.0, 0.0], [250.0, 0.0], [250.0, 100.0], [0.0, 100.0], [0.0, 0.0]],
                [[10.0, 10.0], [105.0, 10.0], [200.0, 10.0], [200.0, 80.0], [105.0, 80.0], [10.0, 80.0], [10.0, 10.0]],
            ]
        ),
    ]
    for g_ng in non_geo_polys:
        cd_val = _chamberlain_duquette_geom_area(g_ng)
        hyb_val = _turf_hybrid_geom_area(g_ng)
        assert math.isfinite(hyb_val) and hyb_val > 1e13
        assert abs(hyb_val - cd_val) / cd_val < 1e-12


def test_audit_57_1_antimeridian_cylinder_alignment() -> None:
    """57-1: Cylinder-domain AM alignment for mixed/multi-AM collections, dual-AM overlap, and full-lon bands."""
    from oracles import evaluate_binary_predicate
    from oracles_ext import evaluate_predicate_ext

    fiji = feature(
        polygon_geom([[[170.0, -10.0], [-170.0, -10.0], [-170.0, 10.0], [170.0, 10.0], [170.0, -10.0]]])
    )
    fiji["bbox"] = [170.0, -10.0, -170.0, 10.0]
    samoa = feature(
        polygon_geom([[[178.0, -5.0], [-160.0, -5.0], [-160.0, 5.0], [178.0, 5.0], [178.0, -5.0]]])
    )
    samoa["bbox"] = [178.0, -5.0, -160.0, 5.0]
    europe = feature(
        polygon_geom([[[0.0, 40.0], [10.0, 40.0], [10.0, 50.0], [0.0, 50.0], [0.0, 40.0]]])
    )

    # 57-1a: Mixed AM + non-AM FeatureCollection & GeometryCollection
    fc_mixed = feature_collection([fiji, europe])
    gc_mixed = {
        "type": "GeometryCollection",
        "geometries": [
            {**fiji["geometry"], "bbox": fiji["bbox"]},
            europe["geometry"],
        ],
    }
    pt_fiji_w = point_geom(-175.0, 0.0)
    pt_samoa_w = point_geom(-165.0, 0.0)
    pt_eu = point_geom(5.0, 45.0)
    pt_atl = point_geom(0.0, 0.0)
    pt_seam = point_geom(180.0, 0.0)
    pt_seam_neg = point_geom(-180.0, 0.0)

    for coll in (fc_mixed, gc_mixed):
        assert evaluate_binary_predicate("booleanIntersects", {"geom1": coll, "geom2": pt_fiji_w}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
        assert evaluate_binary_predicate("booleanIntersects", {"geom1": coll, "geom2": pt_fiji_w}, TurfResult(ok=True, result=False)).verdict == Verdict.SUSPECTED_TURF_BUG
        assert evaluate_predicate_ext("booleanDisjoint", {"geom1": coll, "geom2": pt_fiji_w}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
        assert evaluate_predicate_ext("booleanDisjoint", {"geom1": coll, "geom2": pt_fiji_w}, TurfResult(ok=True, result=True)).verdict == Verdict.SUSPECTED_TURF_BUG
        assert evaluate_binary_predicate("booleanContains", {"geom1": coll, "geom2": pt_seam}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
        assert evaluate_binary_predicate("booleanContains", {"geom1": coll, "geom2": pt_seam_neg}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
        assert evaluate_binary_predicate("booleanIntersects", {"geom1": coll, "geom2": pt_eu}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
        assert evaluate_binary_predicate("booleanIntersects", {"geom1": coll, "geom2": pt_atl}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS

    # 57-1a: Multi-AM FeatureCollection ([fiji, samoa]) covers points inside Samoa (-165, 0)
    fc_multi = feature_collection([fiji, samoa])
    assert evaluate_binary_predicate("booleanIntersects", {"geom1": fc_multi, "geom2": pt_samoa_w}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_binary_predicate("booleanIntersects", {"geom1": fc_multi, "geom2": pt_samoa_w}, TurfResult(ok=True, result=False)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_predicate_ext("booleanDisjoint", {"geom1": fc_multi, "geom2": pt_samoa_w}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanDisjoint", {"geom1": fc_multi, "geom2": pt_samoa_w}, TurfResult(ok=True, result=True)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_binary_predicate("booleanIntersects", {"geom1": fc_multi, "geom2": pt_atl}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS

    # 57-1b: Dual-AM pair overlapping ONLY outside 180 deg ([15..20, -5..5])
    am1 = feature(
        polygon_geom([[[10.0, -5.0], [-175.0, -5.0], [-175.0, -3.0], [20.0, -3.0], [20.0, 5.0], [10.0, 5.0], [10.0, -5.0]]])
    )
    am1["bbox"] = [10.0, -5.0, -175.0, 5.0]
    am2 = feature(
        polygon_geom([[[175.0, 7.0], [15.0, 7.0], [15.0, -5.0], [20.0, -5.0], [20.0, 10.0], [175.0, 10.0], [175.0, 7.0]]])
    )
    am2["bbox"] = [175.0, -5.0, 20.0, 10.0]

    assert evaluate_binary_predicate("booleanIntersects", {"geom1": am1, "geom2": am2}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_binary_predicate("booleanIntersects", {"geom1": am1, "geom2": am2}, TurfResult(ok=True, result=False)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_predicate_ext("booleanDisjoint", {"geom1": am1, "geom2": am2}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanDisjoint", {"geom1": am1, "geom2": am2}, TurfResult(ok=True, result=True)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_predicate_ext("booleanOverlap", {"geom1": am1, "geom2": am2}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanOverlap", {"geom1": am1, "geom2": am2}, TurfResult(ok=True, result=False)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_binary_predicate("booleanContains", {"geom1": am1, "geom2": am2}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
    assert evaluate_binary_predicate("booleanWithin", {"geom1": am1, "geom2": am2}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS

    # 57-1c: Full-longitude band vs AM Fiji (containment, NOT overlap)
    band = feature(
        polygon_geom([[[-180.0, -20.0], [180.0, -20.0], [180.0, 20.0], [-180.0, 20.0], [-180.0, -20.0]]])
    )
    assert evaluate_predicate_ext("booleanOverlap", {"geom1": band, "geom2": fiji}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanOverlap", {"geom1": band, "geom2": fiji}, TurfResult(ok=True, result=True)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_binary_predicate("booleanContains", {"geom1": band, "geom2": fiji}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_binary_predicate("booleanContains", {"geom1": band, "geom2": fiji}, TurfResult(ok=True, result=False)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_binary_predicate("booleanWithin", {"geom1": fiji, "geom2": band}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_binary_predicate("booleanIntersects", {"geom1": band, "geom2": fiji}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanTouches", {"geom1": band, "geom2": fiji}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS

    # Wide non-AM polygon [-175..175] leaves gap across 180 -> genuinely overlaps Fiji (does NOT contain Fiji)
    wide = feature(
        polygon_geom([[[-175.0, -20.0], [175.0, -20.0], [175.0, 20.0], [-175.0, 20.0], [-175.0, -20.0]]])
    )
    assert evaluate_predicate_ext("booleanOverlap", {"geom1": wide, "geom2": fiji}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_binary_predicate("booleanContains", {"geom1": wide, "geom2": fiji}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
    assert evaluate_binary_predicate("booleanContains", {"geom1": wide, "geom2": fiji}, TurfResult(ok=True, result=True)).verdict == Verdict.SUSPECTED_TURF_BUG

    # Seam interior points (+-180, 0) stay strictly interior (ignoreBoundary=True & False), including split & holed AM polygons
    fiji_split = feature({
        "type": "MultiPolygon",
        "coordinates": [
            [[[170.0, -10.0], [180.0, -10.0], [180.0, 10.0], [170.0, 10.0], [170.0, -10.0]]],
            [[[-180.0, -10.0], [-170.0, -10.0], [-170.0, 10.0], [-180.0, 10.0], [-180.0, -10.0]]],
        ],
    })
    fiji_split["bbox"] = [170.0, -10.0, -170.0, 10.0]
    fiji_holed = feature(polygon_geom([
        [[170.0, -10.0], [-170.0, -10.0], [-170.0, 10.0], [170.0, 10.0], [170.0, -10.0]],
        [[175.0, -5.0], [175.0, 5.0], [-175.0, 5.0], [-175.0, -5.0], [175.0, -5.0]],
    ]))
    fiji_holed["bbox"] = [170.0, -10.0, -170.0, 10.0]

    for poly in (fiji, fiji_split):
        for pt in (pt_seam, pt_seam_neg):
            assert evaluate_pip({"point": pt, "polygon": poly, "ignoreBoundary": True}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
            assert evaluate_pip({"point": pt, "polygon": poly, "ignoreBoundary": False}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
        assert evaluate_pip({"point": point_geom(170.0, 0.0), "polygon": poly, "ignoreBoundary": True}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
        assert evaluate_pip({"point": point_geom(-170.0, 0.0), "polygon": poly, "ignoreBoundary": False}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_pip({"point": pt_seam, "polygon": fiji_holed, "ignoreBoundary": False}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
    assert evaluate_pip({"point": point_geom(-172.0, 0.0), "polygon": fiji_holed, "ignoreBoundary": True}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_binary_predicate("booleanContains", {"geom1": band, "geom2": fiji_split}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS

    # Tier 3 (both cover full 360 deg): outer band contains FC([fiji, inner band])
    band_inner = feature(
        polygon_geom([[[-180.0, -10.0], [180.0, -10.0], [180.0, 10.0], [-180.0, 10.0], [-180.0, -10.0]]])
    )
    fc_full = feature_collection([fiji, band_inner])
    assert evaluate_binary_predicate("booleanContains", {"geom1": band, "geom2": fc_full}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanOverlap", {"geom1": band, "geom2": fc_full}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS

    # Invalid AM bowtie inside mixed FC stays INVALID_INPUT_DIFF (not healed by unary_union)
    fiji_bowtie = feature(polygon_geom([[[170.0, -10.0], [-170.0, 10.0], [-170.0, -10.0], [170.0, 10.0], [170.0, -10.0]]]))
    fiji_bowtie["bbox"] = [170.0, -10.0, -170.0, 10.0]
    assert evaluate_binary_predicate(
        "booleanIntersects",
        {"geom1": feature_collection([fiji_bowtie, europe]), "geom2": pt_fiji_w},
        TurfResult(ok=True, result=True),
    ).verdict == Verdict.INVALID_INPUT_DIFF

    # Without any AM bbox, +-180 points remain strictly planar (disjoint)
    assert evaluate_binary_predicate("booleanIntersects", {"geom1": pt_seam, "geom2": pt_seam_neg}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanDisjoint", {"geom1": pt_seam, "geom2": pt_seam_neg}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS


def test_audit_57_2_line_intersect_kinks_ulp_floor() -> None:
    """57-2: Float64 ULP floor in evaluate_line_intersect & evaluate_kinks fixes Tokyo/SF 1m & 11cm false positives."""
    # Tokyo 1m lineIntersect (1-ULP difference: 2.842e-14 at lon=139.69, span=1.1e-5)
    l1_tk1 = linestring_geom([[139.691701, 35.6895], [139.691711, 35.689511]])
    l2_tk1 = linestring_geom([[139.691701, 35.689511], [139.691711, 35.689502]])
    assert evaluate_line_intersect(
        {"line1": l1_tk1, "line2": l2_tk1},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(139.69170649999998, 35.68950605))])),
    ).verdict == Verdict.PASS

    # Tokyo 1m lineIntersect & kinks where Turf returns exact (139.6917055, 35.6895065) and GEOS is 1 ULP off
    l1_tk2 = linestring_geom([[139.691701, 35.689502], [139.691711, 35.689512]])
    l2_tk2 = linestring_geom([[139.691702, 35.689511], [139.691709, 35.689502]])
    exact_tk2 = feature_collection([feature(point_geom(139.6917055, 35.6895065))])
    assert evaluate_line_intersect({"line1": l1_tk2, "line2": l2_tk2}, TurfResult(ok=True, result=exact_tk2)).verdict == Verdict.PASS

    bow_tk2 = feature(
        polygon_geom([[[139.691701, 35.689502], [139.691711, 35.689512], [139.691709, 35.689502], [139.691702, 35.689511], [139.691701, 35.689502]]])
    )
    assert evaluate_kinks({"geom": bow_tk2}, TurfResult(ok=True, result=exact_tk2)).verdict == Verdict.PASS

    # SF 1m & 11cm lineIntersect & kinks (1-ULP difference: 1.421e-14 at lon=-122.42)
    l1_sf1 = linestring_geom([[-122.4194, 37.774901], [-122.41939, 37.77491]])
    l2_sf1 = linestring_geom([[-122.419399, 37.77491], [-122.419391, 37.774901]])
    assert evaluate_line_intersect(
        {"line1": l1_sf1, "line2": l2_sf1},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(-122.41939500000001, 37.7749055))])),
    ).verdict == Verdict.PASS

    l1_sf11 = linestring_geom([[-122.4193999, 37.7749001], [-122.4193987, 37.7749009]])
    l2_sf11 = linestring_geom([[-122.4193999, 37.7749011], [-122.4193993, 37.7749001]])
    from oracles_ext import _extract_point_coords, _to_linework

    sf11_geos_pts, _ = _extract_point_coords(_to_linework(l1_sf11).intersection(_to_linework(l2_sf11)))
    assert len(sf11_geos_pts) == 1
    gx, gy = sf11_geos_pts[0]
    gx_1ulp = math.nextafter(gx, math.inf)
    assert evaluate_line_intersect(
        {"line1": l1_sf11, "line2": l2_sf11},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(gx_1ulp, gy))])),
    ).verdict == Verdict.PASS
    bow_sf11 = feature(
        polygon_geom([[[-122.4193999, 37.7749001], [-122.4193987, 37.7749009], [-122.4193993, 37.7749001], [-122.4193999, 37.7749011], [-122.4193999, 37.7749001]]])
    )
    assert evaluate_kinks(
        {"geom": bow_sf11},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(gx_1ulp, gy))])),
    ).verdict == Verdict.PASS

    # dedup_tol ULP floor: two raw Turf points separated by 1 ULP in Tokyo are caught as duplicates when removeDuplicates=True
    assert evaluate_line_intersect(
        {"line1": l1_tk2, "line2": l2_tk2, "removeDuplicates": True},
        TurfResult(
            ok=True,
            result=feature_collection([
                feature(point_geom(139.6917055, 35.6895065)),
                feature(point_geom(math.nextafter(139.6917055, math.inf), 35.6895065)),
            ]),
        ),
    ).verdict == Verdict.SUSPECTED_TURF_BUG

    # Real bugs still strictly rejected:
    # 1) Origin-centered 1e-13 micro-geometry keeps coord_mag=1e-13 -> zero relaxation
    assert evaluate_line_intersect(
        {
            "line1": linestring_geom([[-1e-13, -1e-13], [1e-13, 1e-13]]),
            "line2": linestring_geom([[-1e-13, 1e-13], [1e-13, -1e-13]]),
        },
        TurfResult(ok=True, result=feature_collection([feature(point_geom(9e-13, 0.0))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    tiny_bow = feature(
        polygon_geom([[[-1e-13, -1e-13], [1e-13, 1e-13], [1e-13, -1e-13], [-1e-13, 1e-13], [-1e-13, -1e-13]]])
    )
    assert evaluate_kinks(
        {"geom": tiny_bow},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(9e-13, 0.0))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG

    # 2) Shifted by 1e-11 deg in Tokyo/SF or spurious [999, 999] -> strictly SUSPECTED_TURF_BUG
    assert evaluate_line_intersect(
        {"line1": l1_tk2, "line2": l2_tk2},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(139.6917055 + 1e-11, 35.6895065))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_kinks(
        {"geom": bow_tk2},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(139.6917055 + 1e-11, 35.6895065))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_line_intersect(
        {"line1": l1_sf11, "line2": l2_sf11},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(gx + 1e-11, gy))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_kinks(
        {"geom": bow_sf11},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(gx + 1e-11, gy))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_line_intersect(
        {"line1": l1_tk2, "line2": l2_tk2},
        TurfResult(ok=True, result=feature_collection([feature(point_geom(999.0, 999.0))])),
    ).verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_65_2_chamfered_antimeridian_octagon_winding() -> None:
    """65-2: _is_pure_planar_chord_ring must not false-positive chamfered Pacific antimeridian octagons."""
    from oracles import _check_rfc7946_winding, _is_pure_planar_chord_ring

    am_ccw_ring = [
        [110.0, -15.0],
        [100.0, -30.0],
        [-100.0, -30.0],
        [-110.0, -15.0],
        [-110.0, 15.0],
        [-100.0, 30.0],
        [100.0, 30.0],
        [110.0, 15.0],
        [110.0, -15.0],
    ]
    am_cw_ring = list(reversed(am_ccw_ring))
    assert not _is_pure_planar_chord_ring(am_ccw_ring)
    assert _check_rfc7946_winding(polygon_geom([am_ccw_ring])) is None
    assert _check_rfc7946_winding(polygon_geom([am_cw_ring])) is not None

    # Sweep rotated and scaled chamfered Pacific antimeridian octagons (0 FPs)
    pac_base = [((lon + 360.0) % 360.0 - 180.0, lat) for lon, lat in am_ccw_ring[:-1]]
    checked = 0
    for scale in (0.25, 0.5, 0.75, 1.0):
        for ang_deg in range(0, 180, 15):
            ang = math.radians(ang_deg)
            ca, sa = math.cos(ang), math.sin(ang)
            pts: list[list[float]] = []
            ok = True
            for dx, dy in pac_base:
                rx = (dx * ca - dy * sa) * scale
                ry = (dx * sa + dy * ca) * scale
                if abs(ry) >= 85.0 or abs(rx) >= 175.0:
                    ok = False
                    break
                lon_u = 180.0 + rx
                lon = lon_u - 360.0 if lon_u > 180.0 else lon_u
                pts.append([lon, ry])
            if not ok:
                continue
            pts.append(pts[0])
            assert not _is_pure_planar_chord_ring(pts), f"FP at scale={scale}, ang={ang_deg}"
            assert _check_rfc7946_winding(polygon_geom([pts])) is None
            assert _check_rfc7946_winding(polygon_geom([list(reversed(pts))])) is not None
            checked += 1
    assert checked >= 40


def test_audit_65_3_critical_transition_per_component_bracket() -> None:
    """65-3: Per-component geometric bracket catches dropped/swapped/split non-critical islands alongside a critical sliver."""
    from oracles import _aeqd_inverse, _iter_polygon_components, _prepare_buffer_member_expected
    from shapely.geometry import Polygon as ShpPolygon
    from shapely.geometry.polygon import orient as shapely_orient

    m_per_deg = math.pi / 180.0 * TURF_EARTH_RADIUS_M

    def deg_box_m(lon0: float, lat0: float, w_m: float, h_m: float) -> list[list[list[float]]]:
        dlat = (h_m / m_per_deg) / 2.0
        dlon = (w_m / (m_per_deg * math.cos(math.radians(lat0)))) / 2.0
        return [
            [
                [lon0 - dlon, lat0 - dlat],
                [lon0 + dlon, lat0 - dlat],
                [lon0 + dlon, lat0 + dlat],
                [lon0 - dlon, lat0 + dlat],
                [lon0 - dlon, lat0 - dlat],
            ]
        ]

    # 3-part MultiPolygon eroded by -10 km:
    # C1 (lon=0): dominant 1000 km; C2 (lon=12): critical sliver (~20,003 m); C3 (lon=15): non-critical (~20,500 m, ~29.8 ha)
    mp_crit = {
        "type": "MultiPolygon",
        "coordinates": [
            deg_box_m(0.0, 0.0, 1_000_000.0, 1_000_000.0),
            deg_box_m(12.0, 0.0, 20_003.0, 20_003.0),
            deg_box_m(15.0, 0.0, 20_500.0, 20_500.0),
        ],
    }
    payload = {"geom": mp_crit, "radius": -10.0, "units": "kilometers", "steps": 8}
    _, l0, p0, _, dr, orig_p, exp_p = _prepare_buffer_member_expected(mp_crit, -10_000.0, 8)
    assert dr == "" and orig_p is not None and exp_p is not None
    comps = sorted(_iter_polygon_components(exp_p), key=lambda g: g.centroid.x)
    assert len(comps) == 3
    c1, c2, c3 = comps

    def to_mp_feat(polys: list[ShpPolygon]) -> dict:
        coords = []
        for poly in polys:
            ccw = shapely_orient(poly, sign=1.0)
            coords.append([[list(_aeqd_inverse(float(x), float(y), l0, p0)) for x, y in ccw.exterior.coords]])
        return feature({"type": "MultiPolygon", "coordinates": coords})

    # Exact 3-part output -> PASS
    assert evaluate_buffer(payload, TurfResult(ok=True, result=to_mp_feat([c1, c2, c3]))).verdict == Verdict.PASS
    # Legitimate critical transition (critical C2 vanishes, C1 & C3 kept) -> PASS
    assert evaluate_buffer(payload, TurfResult(ok=True, result=to_mp_feat([c1, c3]))).verdict == Verdict.PASS
    # Buggy output dropping non-critical C3 while keeping C1 & critical C2 -> MUST be SUSPECTED_TURF_BUG
    assert evaluate_buffer(payload, TurfResult(ok=True, result=to_mp_feat([c1, c2]))).verdict == Verdict.SUSPECTED_TURF_BUG

    # Buggy 1-for-1 component swap when turf_parts == exp_parts (expected drops C2 -> {C1, C3}; buggy drops C3 & keeps C2 -> {C1, C2})
    mp_crit_geos_drop = {
        "type": "MultiPolygon",
        "coordinates": [
            deg_box_m(0.0, 0.0, 1_000_000.0, 1_000_000.0),
            deg_box_m(12.0, 0.0, 20_000.5, 20_000.5),
            deg_box_m(15.0, 0.0, 20_500.0, 20_500.0),
        ],
    }
    pl_swap = {"geom": mp_crit_geos_drop, "radius": -10.0, "units": "kilometers", "steps": 8}
    _, ls0, ps0, _, drs, orig_s, exp_s = _prepare_buffer_member_expected(mp_crit_geos_drop, -10_000.0, 8)
    assert drs == "" and orig_s is not None and exp_s is not None
    plus_s = sorted(_iter_polygon_components(orig_s.buffer(-9_998.0, quad_segs=8)), key=lambda g: g.centroid.x)
    assert len(plus_s) == 3
    exp_s_comps = sorted(_iter_polygon_components(exp_s), key=lambda g: g.centroid.x)
    c1_s = exp_s_comps[0]
    c3_s = exp_s_comps[-1]
    c2_cx, c2_cy = plus_s[1].centroid.x, plus_s[1].centroid.y
    c2_sliv = ShpPolygon(
        [(c2_cx - 0.1, c2_cy - 0.1), (c2_cx + 0.1, c2_cy - 0.1), (c2_cx + 0.1, c2_cy + 0.1), (c2_cx - 0.1, c2_cy + 0.1), (c2_cx - 0.1, c2_cy - 0.1)]
    )

    def to_mp_feat_s(polys: list[ShpPolygon]) -> dict:
        coords = []
        for poly in polys:
            ccw = shapely_orient(poly, sign=1.0)
            coords.append([[list(_aeqd_inverse(float(x), float(y), ls0, ps0)) for x, y in ccw.exterior.coords]])
        return feature({"type": "MultiPolygon", "coordinates": coords})

    assert evaluate_buffer(pl_swap, TurfResult(ok=True, result=to_mp_feat_s([c1_s, c2_sliv]))).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_buffer(pl_swap, TurfResult(ok=True, result=to_mp_feat_s([c1_s, c2_sliv, c3_s]))).verdict == Verdict.PASS

    # Fabricated spurious island outside buf_plus while dropping critical C2 -> SUSPECTED_TURF_BUG
    spurious = ShpPolygon([(-700_000.0, 0.0), (-699_900.0, 0.0), (-699_900.0, 100.0), (-700_000.0, 100.0), (-700_000.0, 0.0)])
    assert evaluate_buffer(payload, TurfResult(ok=True, result=to_mp_feat([c1, c3, spurious]))).verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_63_1_tier3_cylinder_cut_avoids_edge_crossings() -> None:
    """63-1: Tier 3 cylinder cut avoids edge-edge intersection x-coords between g1 and g2."""
    from oracles import _choose_cylinder_cut_lon, align_am_shapely_pair, to_shapely_am
    from oracles_ext import evaluate_predicate_ext

    gc_d1 = {
        "type": "GeometryCollection",
        "geometries": [
            {
                "type": "Polygon",
                "bbox": [170.0, 25.0, -170.0, 35.0],
                "coordinates": [[[170.0, 25.0], [-170.0, 25.0], [-170.0, 35.0], [170.0, 35.0], [170.0, 25.0]]],
            },
            linestring_geom([[-180.0, -10.0], [180.0, 10.0]]),
        ],
    }
    ls_d2 = linestring_geom([[-180.0, 10.0], [180.0, -10.0]])
    x0 = _choose_cylinder_cut_lon(to_shapely_am(gc_d1), to_shapely_am(ls_d2))
    assert abs(x0) > 1.0, f"Tier 3 cut landed on crossing x=0: {x0}"
    a1, a2 = align_am_shapely_pair(gc_d1, ls_d2)
    assert a1.relate(a2) == "0F2F01102"
    assert evaluate_predicate_ext("booleanCrosses", {"geom1": gc_d1, "geom2": ls_d2}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanCrosses", {"geom1": gc_d1, "geom2": ls_d2}, TurfResult(ok=True, result=False)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_predicate_ext("booleanTouches", {"geom1": gc_d1, "geom2": ls_d2}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanTouches", {"geom1": gc_d1, "geom2": ls_d2}, TurfResult(ok=True, result=True)).verdict == Verdict.SUSPECTED_TURF_BUG

    # Symmetry check: swapping geom1 and geom2 gives identical predicate truth values
    b2, b1 = align_am_shapely_pair(ls_d2, gc_d1)
    assert b2.crosses(b1) is True and b2.touches(b1) is False

    # Diagonal line crossing a full-longitude polygon boundary at (0, 0)
    gc_band = {
        "type": "GeometryCollection",
        "geometries": [
            {
                "type": "Polygon",
                "bbox": [170.0, 25.0, -170.0, 35.0],
                "coordinates": [[[170.0, 25.0], [-170.0, 25.0], [-170.0, 35.0], [170.0, 35.0], [170.0, 25.0]]],
            },
            polygon_geom([[[-180.0, -20.0], [180.0, -20.0], [180.0, 0.0], [-180.0, 0.0], [-180.0, -20.0]]]),
        ],
    }
    ls_cross_poly = linestring_geom([[-180.0, -10.0], [180.0, 10.0]])
    x0_band = _choose_cylinder_cut_lon(to_shapely_am(gc_band), to_shapely_am(ls_cross_poly))
    assert abs(x0_band) > 1.0
    assert evaluate_predicate_ext("booleanCrosses", {"geom1": gc_band, "geom2": ls_cross_poly}, TurfResult(ok=True, result=True)).verdict == Verdict.PASS
    assert evaluate_predicate_ext("booleanTouches", {"geom1": gc_band, "geom2": ls_cross_poly}, TurfResult(ok=True, result=False)).verdict == Verdict.PASS


def test_audit_65_1_buffer_wide_non_antimeridian_oracle_eval() -> None:
    """65-1: evaluate_buffer rejects un-repaired >180 deg CW/self-intersecting mid-lat outputs and passes repaired outputs."""
    from oracles import _aeqd_inverse, _prepare_buffer_member_expected
    from shapely.geometry.polygon import orient as shapely_orient

    def densify_aeqd_ring(coords: list[tuple[float, float]], segs: int = 16) -> list[tuple[float, float]]:
        out: list[tuple[float, float]] = [coords[0]]
        for i in range(len(coords) - 1):
            x1, y1 = coords[i]
            x2, y2 = coords[i + 1]
            for k in range(1, segs):
                t = k / segs
                out.append((x1 + (x2 - x1) * t, y1 + (y2 - y1) * t))
            out.append((x2, y2))
        return out

    for coords, rad_km in (
        ([[-89.0, 45.0], [89.0, 45.0], [0.0, 70.0], [-89.0, 45.0]], 100.0),
        ([[-49.0, 60.0], [129.0, 60.0], [40.0, 75.0], [-49.0, 60.0]], 150.0),
        ([[-89.0, 60.0], [89.0, 60.0], [0.0, 72.0]], 150.0),
        ([[-95.0, 45.0], [95.0, 45.0], [0.0, 65.0], [-95.0, 45.0]], 50.0),
    ):
        g = linestring_geom(coords)
        pl = {"geom": g, "radius": rad_km, "units": "kilometers", "steps": 8}
        _, l0, p0, _, dr, _, exp_p = _prepare_buffer_member_expected(g, rad_km * 1000.0, 8)
        assert dr == "" and exp_p is not None
        ccw = shapely_orient(exp_p, sign=1.0)
        raw_rings = [
            [list(_aeqd_inverse(float(x), float(y), l0, p0)) for x, y in ccw.exterior.coords],
            *[[list(_aeqd_inverse(float(x), float(y), l0, p0)) for x, y in h.coords] for h in ccw.interiors],
        ]
        repaired_rings = [
            [list(_aeqd_inverse(float(x), float(y), l0, p0)) for x, y in densify_aeqd_ring(list(ccw.exterior.coords))],
            *[
                [list(_aeqd_inverse(float(x), float(y), l0, p0)) for x, y in densify_aeqd_ring(list(h.coords))]
                for h in ccw.interiors
            ],
        ]
        assert evaluate_buffer(pl, TurfResult(ok=True, result=feature(polygon_geom(raw_rings)))).verdict == Verdict.SUSPECTED_TURF_BUG
        assert evaluate_buffer(pl, TurfResult(ok=True, result=feature(polygon_geom(repaired_rings)))).verdict == Verdict.PASS


def test_audit_major2_pt2poly_planar_antimeridian_bbox() -> None:
    """[MAJOR-2] evaluate_point_to_polygon_distance(planar) honors RFC 7946 §5.2 antimeridian bbox."""
    from oracles_ext import _planar_rhumb_bounds_m

    am_poly = {
        "type": "Feature",
        "bbox": [170.0, 0.0, -170.0, 10.0],
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [
                [[170.0, 0.0], [-170.0, 0.0], [-170.0, 10.0], [170.0, 10.0], [170.0, 0.0]]
            ],
        },
    }
    unwrapped_rings = [[[170.0, 0.0], [190.0, 0.0], [190.0, 10.0], [170.0, 10.0], [170.0, 0.0]]]

    # Inside east of 180: [175, 5] -> strictly inside (-553.860 km)
    _, _, d_175_m, _ = _planar_rhumb_bounds_m(175.0, 5.0, unwrapped_rings)
    d_175_km = d_175_m / 1000.0
    ev_in = evaluate_point_to_polygon_distance(
        {"point": point_geom(175.0, 5.0), "polygon": am_poly, "method": "planar", "units": "kilometers"},
        TurfResult(ok=True, result=-d_175_km),
    )
    assert ev_in.verdict == Verdict.PASS, ev_in.summary
    assert ev_in.metrics["expected_sign"] == -1

    # Inverted sign on [175, 5] must still be caught as SUSPECTED_TURF_BUG
    ev_in_wrong = evaluate_point_to_polygon_distance(
        {"point": point_geom(175.0, 5.0), "polygon": am_poly, "method": "planar", "units": "kilometers"},
        TurfResult(ok=True, result=d_175_km),
    )
    assert ev_in_wrong.verdict == Verdict.SUSPECTED_TURF_BUG

    # Inside west of -180: [-175, 5] -> strictly inside (-553.860 km); verify wrap_per_ring=True matches shifted 185
    _, _, d_m175_wrap_m, _ = _planar_rhumb_bounds_m(-175.0, 5.0, unwrapped_rings, wrap_per_ring=True)
    assert abs(d_m175_wrap_m - d_175_m) < 1e-6
    ev_in_west = evaluate_point_to_polygon_distance(
        {"point": point_geom(-175.0, 5.0), "polygon": am_poly, "method": "planar", "units": "kilometers"},
        TurfResult(ok=True, result=-d_175_km),
    )
    assert ev_in_west.verdict == Verdict.PASS, ev_in_west.summary

    # On antimeridian seam inside [180, 5] and [-180, 5] -> strictly inside (-555.975 km)
    _, _, d_180_m, _ = _planar_rhumb_bounds_m(180.0, 5.0, unwrapped_rings)
    for lon in (180.0, -180.0):
        ev_seam = evaluate_point_to_polygon_distance(
            {"point": point_geom(lon, 5.0), "polygon": am_poly, "method": "planar", "units": "kilometers"},
            TurfResult(ok=True, result=-d_180_m / 1000.0),
        )
        assert ev_seam.verdict == Verdict.PASS, ev_seam.summary

    # On east boundary [-170, 5] -> distance 0.0 -> PASS; non-zero -> BUG
    ev_bnd = evaluate_point_to_polygon_distance(
        {"point": point_geom(-170.0, 5.0), "polygon": am_poly, "method": "planar", "units": "kilometers"},
        TurfResult(ok=True, result=0.0),
    )
    assert ev_bnd.verdict == Verdict.PASS
    ev_bnd_bad = evaluate_point_to_polygon_distance(
        {"point": point_geom(-170.0, 5.0), "polygon": am_poly, "method": "planar", "units": "kilometers"},
        TurfResult(ok=True, result=1.0),
    )
    assert ev_bnd_bad.verdict == Verdict.SUSPECTED_TURF_BUG

    # Outside at prime meridian [0, 5] -> strictly outside (+18,743.538 km; EXPECTED_MODEL_DIFF vs geodesic sphere, NOT BUG!)
    _, _, d_0_m, _ = _planar_rhumb_bounds_m(0.0, 5.0, unwrapped_rings, wrap_per_ring=True)
    d_0_km = d_0_m / 1000.0
    ev_out = evaluate_point_to_polygon_distance(
        {"point": point_geom(0.0, 5.0), "polygon": am_poly, "method": "planar", "units": "kilometers"},
        TurfResult(ok=True, result=d_0_km),
    )
    assert ev_out.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), ev_out.summary
    assert ev_out.metrics["expected_sign"] == 1

    # Inverted sign on [0, 5] must be caught as SUSPECTED_TURF_BUG
    ev_out_wrong = evaluate_point_to_polygon_distance(
        {"point": point_geom(0.0, 5.0), "polygon": am_poly, "method": "planar", "units": "kilometers"},
        TurfResult(ok=True, result=-d_0_km),
    )
    assert ev_out_wrong.verdict == Verdict.SUSPECTED_TURF_BUG

    # Without AM bbox, the same raw coordinates wrap [-170, 170] so [175, 5] is outside (+)
    raw_no_bbox = am_poly["geometry"]
    ev_no_bbox = evaluate_point_to_polygon_distance(
        {"point": point_geom(175.0, 5.0), "polygon": raw_no_bbox, "method": "planar", "units": "kilometers"},
        TurfResult(ok=True, result=d_175_km),
    )
    assert ev_no_bbox.verdict == Verdict.PASS, ev_no_bbox.summary

    # AM polygon with hole across antimeridian + 6-element bbox
    holed_am = {
        "type": "Feature",
        "bbox": [160.0, -10.0, 0.0, -160.0, 10.0, 100.0],
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [
                [[160.0, -10.0], [-160.0, -10.0], [-160.0, 10.0], [160.0, 10.0], [160.0, -10.0]],
                [[175.0, -5.0], [175.0, 5.0], [-175.0, 5.0], [-175.0, -5.0], [175.0, -5.0]],
            ],
        },
    }
    holed_unwrapped = [
        [[160.0, -10.0], [200.0, -10.0], [200.0, 10.0], [160.0, 10.0], [160.0, -10.0]],
        [[175.0, -5.0], [175.0, 5.0], [185.0, 5.0], [185.0, -5.0], [175.0, -5.0]],
    ]
    _, _, d_hole_m, _ = _planar_rhumb_bounds_m(180.0, 0.0, holed_unwrapped)
    ev_hole = evaluate_point_to_polygon_distance(
        {"point": point_geom(180.0, 0.0), "polygon": holed_am, "method": "planar", "units": "meters"},
        TurfResult(ok=True, result=d_hole_m),
    )
    assert ev_hole.verdict == Verdict.PASS, ev_hole.summary
    assert ev_hole.metrics["expected_sign"] == 1

    # _rhumb_distance_m handles unwrapped >360 differences and preserves sub-1e-15 precision near 0
    assert abs(_rhumb_distance_m(175.0, 5.0, 190.0, 5.0) - _rhumb_distance_m(175.0, 5.0, -170.0, 5.0)) < 1e-9
    assert abs(_rhumb_distance_m(0.0, 5.0, 530.0, 5.0) - _rhumb_distance_m(0.0, 5.0, 170.0, 5.0)) < 1e-6
    assert _rhumb_distance_m(0.0, 0.0, 1e-15, 0.0) > 0.0

    # Non-AM shifted-360 and unwrapped-without-AM-bbox polygons must NOT activate per-ring wrap
    shifted360 = polygon_geom([[[350.0, 0.0], [370.0, 0.0], [370.0, 10.0], [350.0, 10.0], [350.0, 0.0]]])
    unwrapped_no_bbox = polygon_geom(unwrapped_rings)

    # End-to-end live Turf verification (zero false positives)
    with TurfBridge(source_mode="auto") as bridge:
        for poly_obj, pt_coords, exp_sign in (
            (am_poly, [175.0, 5.0], -1),
            (am_poly, [-175.0, 5.0], -1),
            (am_poly, [0.0, 5.0], 1),
            (am_poly, [-170.0, 5.0], 0),
            (shifted360, [0.0, 5.0], 1),
            (shifted360, [360.0, 5.0], -1),
            (unwrapped_no_bbox, [-175.0, 5.0], 1),
            (unwrapped_no_bbox, [175.0, 5.0], -1),
        ):
            payload = {
                "point": point_geom(pt_coords[0], pt_coords[1]),
                "polygon": poly_obj,
                "method": "planar",
                "units": "kilometers",
            }
            res = bridge.call("pointToPolygonDistance", payload)
            assert res.ok, res.error
            ev = evaluate_point_to_polygon_distance(payload, res)
            assert ev.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), (
                f"pt={pt_coords}: unexpected {ev.verdict} ({ev.summary})"
            )
            assert ev.metrics["expected_sign"] == exp_sign


def test_audit_major2_pt2poly_planar_am_per_ring_wrap_regressions() -> None:
    """[MAJOR-2 + MINOR-1] Per-ring AM wrap matches Turf on wide AM antipode tie-break and AM MultiPolygons."""
    from oracles_ext import _planar_rhumb_bounds_m

    # Blocker 1 (wide_am): single valid AM Polygon with antipode tie-break at [0, 20]
    wide_am = {
        "type": "Feature",
        "bbox": [10.0, 0.0, -10.0, 40.0],
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [[[10.0, 0.0], [-10.0, 0.0], [12.0, 40.0], [10.0, 0.0]]],
        },
    }
    wide_am_rings = [[[10.0, 0.0], [350.0, 0.0], [12.0, 40.0], [10.0, 0.0]]]
    min_r_w, cos_w, unsc_w, _ = _planar_rhumb_bounds_m(0.0, 20.0, wide_am_rings, wrap_per_ring=True)
    assert abs(unsc_w / 1000.0 - 1150.113158) < 1e-3
    # Verify single global shift to 360 diverges drastically from per-ring wrap
    _, _, unsc_shifted_360, _ = _planar_rhumb_bounds_m(360.0, 20.0, wide_am_rings, wrap_per_ring=False)
    assert abs(unsc_shifted_360 - unsc_w) > 500_000.0

    # Blocker 2 (mp_wide3): valid AM MultiPolygon across open interval lon in (-10, 0]
    mp_wide3 = {
        "type": "Feature",
        "bbox": [10.0, -60.0, -10.0, 40.0],
        "properties": {},
        "geometry": {
            "type": "MultiPolygon",
            "coordinates": [
                [[[10.0, 0.0], [15.0, 0.0], [12.0, 40.0], [10.0, 0.0]]],
                [[[16.0, -60.0], [-10.0, -60.0], [-10.0, -50.0], [16.0, -50.0], [16.0, -60.0]]],
            ],
        },
    }
    mp_rings = [
        [[10.0, 0.0], [15.0, 0.0], [12.0, 40.0], [10.0, 0.0]],
        [[16.0, -60.0], [350.0, -60.0], [350.0, -50.0], [16.0, -50.0], [16.0, -60.0]],
    ]
    _, _, unsc_mp_m, _ = _planar_rhumb_bounds_m(-5.0, 20.0, mp_rings, wrap_per_ring=True)
    assert abs(unsc_mp_m / 1000.0 - 1674.180704) < 1e-3

    # Wide AM polygon with hole and point strictly outside exterior: unreachable hole must not corrupt bounds
    poly_hole_trap = {
        "type": "Feature",
        "bbox": [10.0, 0.0, -10.0, 40.0],
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [
                [[10.0, 0.0], [-10.0, 0.0], [-15.0, 40.0], [10.0, 0.0]],
                [[-22.0, 15.0], [-22.0, 25.0], [-18.0, 25.0], [-18.0, 15.0], [-22.0, 15.0]],
            ],
        },
    }

    with TurfBridge(source_mode="auto") as bridge:
        # 1. wide_am live Turf verification + off-model rejection
        pl_wide = {"point": point_geom(0.0, 20.0), "polygon": wide_am, "method": "planar", "units": "kilometers"}
        r_wide = bridge.call("pointToPolygonDistance", pl_wide)
        assert r_wide.ok, r_wide.error
        assert abs(float(r_wide.result) - unsc_w / 1000.0) < 1e-6
        ev_wide = evaluate_point_to_polygon_distance(pl_wide, r_wide)
        assert ev_wide.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), ev_wide.summary
        assert abs(ev_wide.metrics["turf_m"] - ev_wide.metrics["planar_unscaled_m"]) <= max(
            1e-6, 1e-6 * ev_wide.metrics["planar_unscaled_m"]
        )
        for bad_km in (unsc_shifted_360 / 1000.0, float(r_wide.result) + 50.0, -float(r_wide.result)):
            ev_bad = evaluate_point_to_polygon_distance(pl_wide, TurfResult(ok=True, result=bad_km))
            assert ev_bad.verdict == Verdict.SUSPECTED_TURF_BUG, f"wide_am bad {bad_km}: {ev_bad.summary}"

        # 2. mp_wide3 live Turf verification across (-10, 0] (including PASS at [-9, 20] and [-5, 20])
        for lon in (-9.5, -9.0, -5.0, -2.5, -0.5, 0.0):
            pl_mp = {"point": point_geom(lon, 20.0), "polygon": mp_wide3, "method": "planar", "units": "kilometers"}
            r_mp = bridge.call("pointToPolygonDistance", pl_mp)
            assert r_mp.ok, r_mp.error
            ev_mp = evaluate_point_to_polygon_distance(pl_mp, r_mp)
            if lon == -9.0:
                assert ev_mp.verdict == Verdict.PASS, ev_mp.summary
            else:
                assert ev_mp.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), (
                    f"mp_wide3 lon={lon}: unexpected {ev_mp.verdict} ({ev_mp.summary})"
                )
            assert abs(ev_mp.metrics["turf_m"] - ev_mp.metrics["planar_unscaled_m"]) <= max(
                1e-6, 1e-6 * ev_mp.metrics["planar_unscaled_m"]
            )
            # Off-model perturbation and inverted sign must still be caught as SUSPECTED_TURF_BUG
            for bad_km in (float(r_mp.result) * 1.01, float(r_mp.result) - 50.0, -float(r_mp.result)):
                ev_mp_bad = evaluate_point_to_polygon_distance(pl_mp, TurfResult(ok=True, result=bad_km))
                assert ev_mp_bad.verdict == Verdict.SUSPECTED_TURF_BUG, (
                    f"mp_wide3 lon={lon} bad={bad_km}: {ev_mp_bad.summary}"
                )

        # 3. poly_hole_trap live Turf verification + hole-only distance rejection
        pl_trap = {"point": point_geom(0.0, 20.0), "polygon": poly_hole_trap, "method": "planar", "units": "kilometers"}
        r_trap = bridge.call("pointToPolygonDistance", pl_trap)
        assert r_trap.ok, r_trap.error
        ev_trap = evaluate_point_to_polygon_distance(pl_trap, r_trap)
        assert ev_trap.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), ev_trap.summary
        ev_trap_hole_bogus = evaluate_point_to_polygon_distance(pl_trap, TurfResult(ok=True, result=1880.8055))
        assert ev_trap_hole_bogus.verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_major4_unkink_polygon_tight_tolerance_and_lobe_coverage() -> None:
    """[MAJOR-4] evaluate_unkink_polygon tightens tolerances and catches any dropped/spurious lobe."""
    # Exact Auditor #5 bowtie reproducer: big lobe area=0.5, small lobe area=2e-6 (rel=4e-6)
    repro_bowtie = polygon_geom(
        [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0], [-0.002, 0.0], [-0.002, -0.002], [0.0, 0.0]]]
    )
    big_lobe_ccw = polygon_geom([[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]])
    small_lobe_ccw = polygon_geom([[[0.0, 0.0], [-0.002, 0.0], [-0.002, -0.002], [0.0, 0.0]]])

    # Dropping the small 2e-6 lobe MUST be caught as SUSPECTED_TURF_BUG (previously slipped with 1e-5 tol!)
    ev_drop_small = evaluate_unkink_polygon(
        {"geom": repro_bowtie},
        TurfResult(ok=True, result=feature_collection([feature(big_lobe_ccw)])),
    )
    assert ev_drop_small.verdict == Verdict.SUSPECTED_TURF_BUG, ev_drop_small.summary

    # Keeping both lobes cleanly -> PASS
    ev_both = evaluate_unkink_polygon(
        {"geom": repro_bowtie},
        TurfResult(ok=True, result=feature_collection([feature(big_lobe_ccw), feature(small_lobe_ccw)])),
    )
    assert ev_both.verdict == Verdict.PASS, ev_both.summary

    # Ultra-tiny lobe (1e-5 x 1e-5, area=5e-11, rel=1e-10 < 1e-8) dropped -> STILL caught via component coverage!
    micro_bowtie = polygon_geom(
        [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0], [-1e-5, 0.0], [-1e-5, -1e-5], [0.0, 0.0]]]
    )
    ev_drop_micro = evaluate_unkink_polygon(
        {"geom": micro_bowtie},
        TurfResult(ok=True, result=feature_collection([feature(big_lobe_ccw)])),
    )
    assert ev_drop_micro.verdict == Verdict.SUSPECTED_TURF_BUG, ev_drop_micro.summary

    # Fabricated tiny spurious polygon added alongside valid lobes -> caught via reverse coverage!
    spurious_tiny = polygon_geom([[[5.0, 5.0], [5.0 + 1e-6, 5.0], [5.0, 5.0 + 1e-6], [5.0, 5.0]]])
    ev_spurious = evaluate_unkink_polygon(
        {"geom": repro_bowtie},
        TurfResult(
            ok=True,
            result=feature_collection(
                [feature(big_lobe_ccw), feature(small_lobe_ccw), feature(spurious_tiny)]
            ),
        ),
    )
    assert ev_spurious.verdict == Verdict.SUSPECTED_TURF_BUG, ev_spurious.summary

    # Already-valid polygon corrupted by 5e-6 relative area (below old 1e-5, above new 1e-10) -> BUG!
    valid_sq = polygon_geom([[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]]])
    corrupted_sq = polygon_geom([[[0.0, 0.0], [1.0 - 5e-6, 0.0], [1.0 - 5e-6, 1.0], [0.0, 1.0], [0.0, 0.0]]])
    ev_valid_corrupt = evaluate_unkink_polygon(
        {"geom": feature(valid_sq)},
        TurfResult(ok=True, result=feature_collection([feature(corrupted_sq)])),
    )
    assert ev_valid_corrupt.verdict == Verdict.SUSPECTED_TURF_BUG, ev_valid_corrupt.summary

    # Already-valid MultiPolygon dropping a tiny 1e-12 relative island -> BUG via component coverage!
    tiny_island = [[[5.0, 5.0], [5.0 + 1e-6, 5.0], [5.0 + 1e-6, 5.0 + 1e-6], [5.0, 5.0 + 1e-6], [5.0, 5.0]]]
    valid_mp = {"type": "MultiPolygon", "coordinates": [valid_sq["coordinates"], tiny_island]}
    ev_mp_drop = evaluate_unkink_polygon(
        {"geom": feature(valid_mp)},
        TurfResult(ok=True, result=feature_collection([feature(valid_sq)])),
    )
    assert ev_mp_drop.verdict == Verdict.SUSPECTED_TURF_BUG, ev_mp_drop.summary

    # Live Turf unkinkPolygon on exact Auditor #5 reproducer and micro_bowtie: zero false positives
    with TurfBridge(source_mode="auto") as bridge:
        for geom in (repro_bowtie, micro_bowtie, valid_sq):
            res = bridge.call("unkinkPolygon", {"geom": geom})
            assert res.ok, res.error
            ev = evaluate_unkink_polygon({"geom": geom}, res)
            assert ev.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), (
                f"unexpected {ev.verdict}: {ev.summary}"
            )


def test_audit_minor1_planar_discrete_models_no_band_acceptance() -> None:
    """[MINOR-1] Planar distance oracles reject arbitrary mid-band numbers and require discrete model match."""
    from oracles_ext import _planar_rhumb_bounds_m

    # Exact Auditor #5 reproducer
    line = linestring_geom([[0.0, 0.0], [20.0, 80.0]])
    pt = point_geom(25.0, 75.0)
    min_r_m, coslat_m, unsc_m, ep_m = _planar_rhumb_bounds_m(25.0, 75.0, [line["coordinates"]])
    assert min_r_m < coslat_m < unsc_m < ep_m
    assert abs(min_r_m / 1000.0 - 178.650) < 0.01
    assert abs(coslat_m / 1000.0 - 195.062) < 0.01
    assert abs(unsc_m / 1000.0 - 229.498) < 0.01

    # Fabricated mid-band value 186.86 km inside [min_r, coslat] -> MUST be SUSPECTED_TURF_BUG!
    mid_band_km = 0.5 * (min_r_m + coslat_m) / 1000.0
    for bogus_km in (186.86, mid_band_km, (min_r_m + 1000.0) / 1000.0):
        ev_bogus = evaluate_point_to_line_distance(
            {"point": pt, "line": line, "method": "planar", "units": "kilometers"},
            TurfResult(ok=True, result=bogus_km),
        )
        assert ev_bogus.verdict == Verdict.SUSPECTED_TURF_BUG, (
            f"bogus {bogus_km}km slipped as {ev_bogus.verdict} ({ev_bogus.summary})"
        )

    # All 3 exact discrete models are accepted (PASS or EXPECTED_MODEL_DIFF vs geodesic sphere)
    for model_m in (min_r_m, coslat_m, unsc_m):
        ev_model = evaluate_point_to_line_distance(
            {"point": pt, "line": line, "method": "planar", "units": "kilometers"},
            TurfResult(ok=True, result=model_m / 1000.0),
        )
        assert ev_model.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), (
            f"discrete model {model_m/1000.0:.3f}km rejected: {ev_model.summary}"
        )

    # Same strict discrete-model requirement for pointToPolygonDistance(planar)
    tri = polygon_geom([[[0.0, 0.0], [20.0, 80.0], [0.0, 80.0], [0.0, 0.0]]])
    ev_poly_bogus = evaluate_point_to_polygon_distance(
        {"point": pt, "polygon": tri, "method": "planar", "units": "kilometers"},
        TurfResult(ok=True, result=186.86),
    )
    assert ev_poly_bogus.verdict == Verdict.SUSPECTED_TURF_BUG, ev_poly_bogus.summary

    for model_m in (min_r_m, coslat_m, unsc_m):
        ev_poly_model = evaluate_point_to_polygon_distance(
            {"point": pt, "polygon": tri, "method": "planar", "units": "kilometers"},
            TurfResult(ok=True, result=model_m / 1000.0),
        )
        assert ev_poly_model.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), (
            f"poly discrete model {model_m/1000.0:.3f}km rejected: {ev_poly_model.summary}"
        )

    # Live Turf check on Auditor #5 reproducer (both line & polygon) -> zero false positives
    with TurfBridge(source_mode="auto") as bridge:
        pl_line = {"point": pt, "line": line, "method": "planar", "units": "kilometers"}
        r_line = bridge.call("pointToLineDistance", pl_line)
        assert r_line.ok
        ev_live_line = evaluate_point_to_line_distance(pl_line, r_line)
        assert ev_live_line.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), ev_live_line.summary

        pl_poly = {"point": pt, "polygon": tri, "method": "planar", "units": "kilometers"}
        r_poly = bridge.call("pointToPolygonDistance", pl_poly)
        assert r_poly.ok
        ev_live_poly = evaluate_point_to_polygon_distance(pl_poly, r_poly)
        assert ev_live_poly.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), ev_live_poly.summary


def test_critical1_repro1_repro2_repro3_oracle_catches_head_and_passes_fix() -> None:
    """CRITICAL-1: Wide (>180 deg) non-AM polygons (incl. concave L-shapes) densify in AEQD; CW flip & dropped holes are caught across r=0, +10, -1 km."""
    from oracles import (
        _aeqd_inverse,
        _prepare_buffer_member_expected,
        _ring_net_wrapped_lon,
    )
    from shapely.geometry import MultiPolygon as ShpMultiPolygon
    from shapely.geometry import Polygon as ShpPolygon
    from shapely.geometry.polygon import orient as shapely_orient

    def _unproject_geom(geom_proj: ShpPolygon | ShpMultiPolygon, lon0: float, lat0: float) -> dict:
        def _rings(p: ShpPolygon) -> list[list[list[float]]]:
            ccw = shapely_orient(p, sign=1.0)
            return [
                [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in ccw.exterior.coords],
                *[
                    [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in h.coords]
                    for h in ccw.interiors
                ],
            ]

        if isinstance(geom_proj, ShpPolygon):
            return polygon_geom(_rings(geom_proj))
        return {"type": "MultiPolygon", "coordinates": [_rings(g) for g in geom_proj.geoms]}

    repro1 = polygon_geom([[[-100.0, 75.0], [100.0, 75.0], [100.0, 82.0], [-100.0, 82.0], [-100.0, 75.0]]])
    repro2a = polygon_geom(
        [
            [[-90.5, 75.0], [90.5, 75.0], [90.5, 82.0], [-90.5, 82.0], [-90.5, 75.0]],
            [[-10.0, 76.0], [-10.0, 81.0], [10.0, 81.0], [10.0, 76.0], [-10.0, 76.0]],
        ]
    )
    repro2b = polygon_geom(
        [
            [[-130.0, 15.0], [130.0, 15.0], [130.0, 25.0], [-130.0, 25.0], [-130.0, 15.0]],
            [[-10.0, 17.0], [-10.0, 23.0], [10.0, 23.0], [10.0, 17.0], [-10.0, 17.0]],
        ]
    )
    repro3 = {
        "type": "MultiPolygon",
        "coordinates": [
            [[[-100.0, 75.0], [100.0, 75.0], [100.0, 82.0], [-100.0, 82.0], [-100.0, 75.0]]],
            [[[0.0, 0.0], [5.0, 0.0], [5.0, 5.0], [0.0, 5.0], [0.0, 0.0]]],
        ],
    }
    # Blocker 2: Concave holed L-shape whose [0, 360) ring self-intersects must NOT be skipped as antimeridian
    concave_wide_l = polygon_geom(
        [
            [
                [-100.0, 75.0],
                [100.0, 75.0],
                [170.0, 75.0],
                [170.0, 88.0],
                [90.0, 88.0],
                [90.0, 76.0],
                [-100.0, 76.0],
                [-100.0, 75.0],
            ],
            [[110.0, 78.0], [110.0, 84.0], [150.0, 84.0], [150.0, 78.0], [110.0, 78.0]],
        ]
    )

    # Blocker 1: O(1) _ring_net_wrapped_lon terminates immediately on extreme finite longitudes
    for big_lon in (1e19, 1e308):
        nw = _ring_net_wrapped_lon(
            [[-big_lon, 75.0], [big_lon, 75.0], [big_lon, 82.0], [-big_lon, 82.0], [-big_lon, 75.0]]
        )
        assert math.isfinite(nw)

    # Reproducer 1: CW-flipped r=0 output must NEVER pass evaluate_buffer; densified CCW output passes
    cw_flipped_repro1 = feature(
        polygon_geom([[[-100.0, 75.0], [-100.0, 82.0], [100.0, 82.0], [100.0, 75.0], [-100.0, 75.0]]])
    )
    ev_cw = evaluate_buffer(
        {"geom": repro1, "radius": 0.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=cw_flipped_repro1),
    )
    assert ev_cw.verdict == Verdict.SUSPECTED_TURF_BUG, ev_cw

    for label, geom, exp_holes in (
        ("repro1", repro1, 0),
        ("repro2a", repro2a, 1),
        ("repro2b", repro2b, 1),
        ("repro3", repro3, 0),
        ("concave_wide_l", concave_wide_l, 1),
    ):
        for rad_km in (0.0, 10.0, -1.0):
            _, l0, p0, _, dr, orig_p, exp_p = _prepare_buffer_member_expected(geom, rad_km * 1000.0, 8)
            assert dr == "", f"{label} r={rad_km}: unexpected domain_reason={dr}"
            assert orig_p is not None and orig_p.is_valid, f"{label} r={rad_km}: orig_proj invalid"
            assert exp_p is not None and not exp_p.is_empty
            if exp_holes > 0:
                assert isinstance(exp_p, ShpPolygon) and len(exp_p.interiors) == exp_holes
            good_out = feature(_unproject_geom(exp_p, l0, p0))
            ev_ok = evaluate_buffer(
                {"geom": geom, "radius": rad_km, "units": "kilometers", "steps": 8},
                TurfResult(ok=True, result=good_out),
            )
            assert ev_ok.verdict == Verdict.PASS, f"{label} r={rad_km}: {ev_ok}"
            if exp_holes > 0:
                dropped_out = feature(polygon_geom([good_out["geometry"]["coordinates"][0]]))
                ev_drop = evaluate_buffer(
                    {"geom": geom, "radius": rad_km, "units": "kilometers", "steps": 8},
                    TurfResult(ok=True, result=dropped_out),
                )
                assert ev_drop.verdict == Verdict.SUSPECTED_TURF_BUG, f"{label} r={rad_km} drop masked: {ev_drop}"

    # Pole-crossing cliff without hole (half=91.0, 91.5) must NOT vanish under -5km erosion
    for half in (91.0, 91.5):
        g_cliff = polygon_geom([[[-half, 75.0], [half, 75.0], [half, 82.0], [-half, 82.0], [-half, 75.0]]])
        _, l0, p0, _, dr, orig_p, exp_p = _prepare_buffer_member_expected(g_cliff, -5000.0, 8)
        assert dr == "" and orig_p is not None and orig_p.is_valid
        assert exp_p is not None and not exp_p.is_empty
        ev_undef = evaluate_buffer(
            {"geom": g_cliff, "radius": -5.0, "units": "kilometers", "steps": 8},
            TurfResult(ok=True, result=UNDEFINED),
        )
        assert ev_undef.verdict == Verdict.SUSPECTED_TURF_BUG


def test_critical1_projected_winding_catches_non_am_wide_chord_flip() -> None:
    """CRITICAL-1: _check_rfc7946_winding in projected mode catches lon/lat winding flip on >180 deg non-AM chord rings."""
    from oracles import (
        _aeqd_forward,
        _aeqd_inverse,
        _bbox_center,
        _check_rfc7946_winding,
        to_shapely,
    )
    from shapely.geometry import LineString as ShpLineString
    from shapely.geometry.polygon import orient as shapely_orient

    # wide95_45N raw un-repaired buffer has >180 deg non-AM chord whose hole bows CCW in lon/lat while staying CW in AEQD
    wide_loop = linestring_geom([[-95.0, 45.0], [95.0, 45.0], [0.0, 65.0], [-95.0, 45.0]])
    l0, p0 = _bbox_center(to_shapely(wide_loop))
    proj_line = ShpLineString([_aeqd_forward(x, y, l0, p0) for x, y in wide_loop["coordinates"]])
    buf_p = shapely_orient(proj_line.buffer(50_000.0, quad_segs=8), sign=1.0)
    raw_hole = [list(_aeqd_inverse(float(x), float(y), l0, p0)) for x, y in buf_p.interiors[0].coords]
    err = _check_rfc7946_winding(
        polygon_geom([[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]], raw_hole]),
        lon0=l0,
        lat0=p0,
    )
    assert err is not None, "Non-AM >180 deg bowed CCW hole in projected mode was missed"

    # Genuine antimeridian and polar rings must NOT be falsely rejected in projected mode
    am_wide_ccw = polygon_geom([[[100.0, 75.0], [-100.0, 75.0], [-100.0, 82.0], [100.0, 82.0], [100.0, 75.0]]])
    assert _check_rfc7946_winding(am_wide_ccw, lon0=0.0, lat0=78.5) is None
    am_rect_ccw = polygon_geom([[[170.0, 0.0], [-170.0, 0.0], [-170.0, 10.0], [170.0, 10.0], [170.0, 0.0]]])
    assert _check_rfc7946_winding(am_rect_ccw, lon0=180.0, lat0=5.0) is None
    polar_d_ccw = polygon_geom([[[0.0, 50.0], [110.0, 60.0], [170.0, 70.0], [-110.0, 60.0], [0.0, 50.0]]])
    assert _check_rfc7946_winding(polar_d_ccw, lon0=30.0, lat0=60.0) is None
    south_polar_d_ccw = polygon_geom([[[0.0, -50.0], [-110.0, -60.0], [170.0, -70.0], [110.0, -60.0], [0.0, -50.0]]])
    assert _check_rfc7946_winding(south_polar_d_ccw, lon0=30.0, lat0=-60.0) is None


def test_critical1_invalid_orig_proj_checks_pos_dist_hole_drop_and_lonlat_validity() -> None:
    """CRITICAL-1: When orig_proj is invalid (e.g. polarD), evaluate_buffer catches dist_m > 0 hole drops & invalid lon/lat output without island-in-hole FPs."""
    from oracles import _prepare_buffer_member_expected
    from shapely.geometry import Polygon as ShpPolygon

    polar_d = polygon_geom(
        [
            [[0.0, 50.0], [110.0, 60.0], [170.0, 70.0], [-110.0, 60.0], [0.0, 50.0]],
            [[50.0, 58.0], [55.0, 65.0], [60.0, 58.0], [50.0, 58.0]],
        ]
    )
    _, _, _, _, dr, orig_p, _ = _prepare_buffer_member_expected(polar_d, 10_000.0, 8)
    assert dr == "" and orig_p is not None and not orig_p.is_valid

    # Dropping the strictly-surviving 500 km hole at dist_m = +10 km must be SUSPECTED_TURF_BUG (not ORACLE_LIMITATION)
    dropped_outer_only = feature(polygon_geom([polar_d["coordinates"][0]]))
    ev_pos_drop = evaluate_buffer(
        {"geom": polar_d, "radius": 10.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=dropped_outer_only),
    )
    assert ev_pos_drop.verdict == Verdict.SUSPECTED_TURF_BUG, ev_pos_drop

    # At huge radius (+600 km) where the hole legitimately closes, dropping it must NOT false-positive as SUSPECTED_TURF_BUG
    ev_pos_fill = evaluate_buffer(
        {"geom": polar_d, "radius": 600.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=dropped_outer_only),
    )
    assert ev_pos_fill.verdict == Verdict.ORACLE_LIMITATION, ev_pos_fill

    # Blocker 3: MultiPolygon with polarD + island inside its hole buffered by +20 km legitimately merges island with hole wall (0 holes) -> NOT false-flagged
    mp_polar_island = {
        "type": "MultiPolygon",
        "coordinates": [
            [
                [[0.0, 50.0], [110.0, 60.0], [170.0, 70.0], [-110.0, 60.0], [0.0, 50.0]],
                [[50.0, 58.0], [50.0, 65.0], [60.0, 65.0], [60.0, 58.0], [50.0, 58.0]],
            ],
            [[[50.1, 58.1], [59.9, 58.1], [59.9, 64.9], [50.1, 64.9], [50.1, 58.1]]],
        ],
    }
    ev_island_merge = evaluate_buffer(
        {"geom": mp_polar_island, "radius": 20.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=dropped_outer_only),
    )
    assert ev_island_merge.verdict == Verdict.ORACLE_LIMITATION, ev_island_merge

    # OGC-invalid lon/lat self-intersecting output when orig_proj is invalid -> SUSPECTED_TURF_BUG
    bowtie_out = feature(polygon_geom([[[0.0, 50.0], [10.0, 60.0], [10.0, 50.0], [0.0, 60.0], [0.0, 50.0]]]))
    ev_invalid = evaluate_buffer(
        {"geom": polar_d, "radius": 10.0, "units": "kilometers", "steps": 8},
        TurfResult(ok=True, result=bowtie_out),
    )
    assert ev_invalid.verdict == Verdict.SUSPECTED_TURF_BUG, ev_invalid

    # Genuine AM & polar polygons must NOT be linearly densified across lon=0
    am_wide = polygon_geom([[[100.0, 75.0], [-100.0, 75.0], [-100.0, 82.0], [100.0, 82.0], [100.0, 75.0]]])
    _, _, _, _, dr_am, orig_am, _ = _prepare_buffer_member_expected(am_wide, 0.0, 8)
    assert dr_am == "" and isinstance(orig_am, ShpPolygon) and len(orig_am.exterior.coords) == 5


def test_audit_5_area_major1_and_major3() -> None:
    """Audit #5 MAJOR-1 & MAJOR-3: +/-180 alias invariance on over-pole/pole-touching rings & strict hybrid oracle."""
    from oracles import GEO_SPHERE, _chamberlain_duquette_ring_area, _geodesic_geom_area, _turf_hybrid_geom_area

    # MAJOR-1 Case A vs B: over-pole edge [0,10]->[+/-180,10]
    poly_a = {"type": "Polygon", "coordinates": [[[0.0, 10.0], [180.0, 10.0], [-90.0, 0.0], [0.0, 10.0]]]}
    poly_b = {"type": "Polygon", "coordinates": [[[0.0, 10.0], [-180.0, 10.0], [-90.0, 0.0], [0.0, 10.0]]]}
    ha = _turf_hybrid_geom_area(poly_a)
    hb = _turf_hybrid_geom_area(poly_b)
    sa = _geodesic_geom_area(GEO_SPHERE, poly_a)
    assert abs(ha - hb) / sa < 1e-12, f"A vs B mismatch: {ha} vs {hb}"
    assert abs(ha - sa) / sa < 1e-10
    assert evaluate_area({"geojson": poly_b}, TurfResult(ok=True, result=hb)).verdict in (
        Verdict.PASS,
        Verdict.EXPECTED_MODEL_DIFF,
    )
    # Old buggy CD fallback on B (-90.2%) must be rejected
    assert evaluate_area({"geojson": poly_b}, TurfResult(ok=True, result=1.107150e13)).verdict == Verdict.SUSPECTED_TURF_BUG

    # MAJOR-1 Case C vs D: pole-vertex wedge [0,90] with +/-180 alias
    poly_c = {
        "type": "Polygon",
        "coordinates": [[[0.0, 90.0], [180.0, -60.0], [-150.0, -60.0], [20.0, -60.0], [0.0, 90.0]]],
    }
    poly_d = {
        "type": "Polygon",
        "coordinates": [[[0.0, 90.0], [-180.0, -60.0], [-150.0, -60.0], [20.0, -60.0], [0.0, 90.0]]],
    }
    hc = _turf_hybrid_geom_area(poly_c)
    hd = _turf_hybrid_geom_area(poly_d)
    assert abs(hc - hd) / hd < 1e-12, f"C vs D mismatch: {hc} vs {hd}"
    # Old complement-flipped 2.305276e14 must be rejected; true 2.795383e14 passes
    assert evaluate_area({"geojson": poly_c}, TurfResult(ok=True, result=2.305276e14)).verdict == Verdict.SUSPECTED_TURF_BUG
    assert evaluate_area({"geojson": poly_c}, TurfResult(ok=True, result=hc)).verdict in (
        Verdict.PASS,
        Verdict.EXPECTED_MODEL_DIFF,
    )

    # MAJOR-3: CD fallback on wide >180 deg polygon must NOT be excused as EXPECTED_MODEL_DIFF
    wide_ring = [[-100.0, 10.0], [100.0, 10.0], [100.0, 20.0], [-100.0, 20.0], [-100.0, 10.0]]
    wide_poly = {"type": "Polygon", "coordinates": [wide_ring]}
    cd_wide = _chamberlain_duquette_ring_area(wide_ring)
    ev_wide_cd = evaluate_area({"geojson": wide_poly}, TurfResult(ok=True, result=cd_wide))
    assert ev_wide_cd.verdict == Verdict.SUSPECTED_TURF_BUG, f"MAJOR-3 failed: {ev_wide_cd.verdict}"

    # Round-2 Blocker 1: CW/CCW world360_3seg, lune270, lune210 (-180 pole sweep) & antipodal [0,13]->[+-180,-13]
    from oracles import GEO_WGS84, _sphere_eriksson_total

    full_sphere = 4.0 * math.pi * TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M
    full_wgs84 = float(GEO_WGS84.Polygon(False).area0)
    w360_3seg_ccw = [[0.0, -90.0], [180.0, -90.0], [270.0, -90.0], [360.0, -90.0], [360.0, 90.0], [270.0, 90.0], [180.0, 90.0], [0.0, 90.0], [0.0, -90.0]]
    lune270_ccw = [[0.0, -90.0], [180.0, -90.0], [270.0, -90.0], [270.0, 90.0], [180.0, 90.0], [0.0, 90.0], [0.0, -90.0]]
    lune210_ccw = [[0.0, -90.0], [180.0, -90.0], [210.0, -90.0], [210.0, 90.0], [180.0, 90.0], [0.0, 90.0], [0.0, -90.0]]
    for label, ring, frac in [
        ("world360_3seg CCW", w360_3seg_ccw, 1.0),
        ("world360_3seg CW", list(reversed(w360_3seg_ccw)), 1.0),
        ("lune270 CCW", lune270_ccw, 0.75),
        ("lune270 CW", list(reversed(lune270_ccw)), 0.75),
        ("lune210 CCW", lune210_ccw, 210.0 / 360.0),
        ("lune210 CW", list(reversed(lune210_ccw)), 210.0 / 360.0),
    ]:
        g = {"type": "Polygon", "coordinates": [ring]}
        sp_a = _geodesic_geom_area(GEO_SPHERE, g)
        wg_a = _geodesic_geom_area(GEO_WGS84, g)
        assert abs(sp_a - frac * full_sphere) / (frac * full_sphere) < 1e-12, f"{label} sphere={sp_a}"
        assert abs(wg_a - frac * full_wgs84) / (frac * full_wgs84) < 1e-12, f"{label} wgs84={wg_a}"
        assert evaluate_area({"geojson": g}, TurfResult(ok=True, result=sp_a)).verdict == Verdict.PASS

    antipodal_pos = [[0.0, 13.0], [180.0, -13.0], [190.0, 0.0], [0.0, 13.0]]
    antipodal_neg = [[0.0, 13.0], [-180.0, -13.0], [190.0, 0.0], [0.0, 13.0]]
    ap_sp = _geodesic_geom_area(GEO_SPHERE, {"type": "Polygon", "coordinates": [antipodal_pos]})
    an_sp = _geodesic_geom_area(GEO_SPHERE, {"type": "Polygon", "coordinates": [antipodal_neg]})
    assert 5.0e13 < ap_sp < 6.0e13 and abs(ap_sp - an_sp) / ap_sp < 1e-12
    assert abs(_sphere_eriksson_total(antipodal_pos[:-1], 1) - _sphere_eriksson_total(antipodal_neg[:-1], 1)) < 1e-12

    # Round-2 Blocker 2: full-globe outer (encloses_pole=2) with 1-pole CW holes (repro2_hole_cw & polyC_cw / polyD_cw)
    w360_4seg = [[0.0, -90.0], [90.0, -90.0], [180.0, -90.0], [270.0, -90.0], [360.0, -90.0], [360.0, 90.0], [270.0, 90.0], [180.0, 90.0], [90.0, 90.0], [0.0, 90.0], [0.0, -90.0]]
    w180_4seg = [[-180.0, -90.0], [-90.0, -90.0], [0.0, -90.0], [90.0, -90.0], [180.0, -90.0], [180.0, 90.0], [90.0, 90.0], [0.0, 90.0], [-90.0, 90.0], [-180.0, 90.0], [-180.0, -90.0]]
    repro2_hole_cw = [[0.0, -90.0], [-0.5, 80.0], [-120.0, 80.0], [120.0, 80.0], [0.5, 80.0], [0.0, -90.0]]
    repro2_nhole_cw = [[0.0, 90.0], [0.5, -80.0], [120.0, -80.0], [-120.0, -80.0], [-0.5, -80.0], [0.0, 90.0]]
    poly_c_cw = [[0.0, 90.0], [20.0, -60.0], [-150.0, -60.0], [180.0, -60.0], [0.0, 90.0]]
    poly_d_cw = [[0.0, 90.0], [20.0, -60.0], [-150.0, -60.0], [-180.0, -60.0], [0.0, 90.0]]

    exp_w_repro2_sp = full_sphere - 3042731992529.6
    exp_w_polyc_sp = full_sphere - hc
    for label, outer_r, hole_r, exp_sp in [
        ("w360+repro2HoleCw", w360_4seg, repro2_hole_cw, exp_w_repro2_sp),
        ("w180+repro2HoleCw", w180_4seg, repro2_hole_cw, exp_w_repro2_sp),
        ("w360+repro2NHoleCw", w360_4seg, repro2_nhole_cw, exp_w_repro2_sp),
        ("w360+polyC_cw", w360_4seg, poly_c_cw, exp_w_polyc_sp),
        ("w360+polyD_cw", w360_4seg, poly_d_cw, exp_w_polyc_sp),
    ]:
        g = {"type": "Polygon", "coordinates": [outer_r, hole_r]}
        sp_a = _geodesic_geom_area(GEO_SPHERE, g)
        wg_a = _geodesic_geom_area(GEO_WGS84, g)
        hyb_a = _turf_hybrid_geom_area(g)
        assert abs(sp_a - exp_sp) / exp_sp < 1e-9, f"{label} sphere={sp_a} vs {exp_sp}"
        assert abs(hyb_a - sp_a) / sp_a < 1e-12, f"{label} hybrid={hyb_a} vs {sp_a}"
        assert abs(wg_a - sp_a) / sp_a < 0.002, f"{label} wgs84={wg_a} vs sphere={sp_a}"
        assert evaluate_area({"geojson": g}, TurfResult(ok=True, result=sp_a)).verdict == Verdict.PASS
        # Ensure buggy 99.4%-dropped value (3.04e12) is caught as SUSPECTED_TURF_BUG
        assert evaluate_area({"geojson": g}, TurfResult(ok=True, result=3.042732e12)).verdict == Verdict.SUSPECTED_TURF_BUG


def test_audit_109_pt2poly_planar_am_seam_split_multipolygon() -> None:
    """[Commit #109] evaluate_point_to_polygon_distance(planar) preserves x=+-180 member seams on AM MultiPolygons."""
    split_am_mp = {
        "type": "Feature",
        "bbox": [170.0, 0.0, -170.0, 10.0],
        "properties": {},
        "geometry": {
            "type": "MultiPolygon",
            "coordinates": [
                [[[170.0, 0.0], [180.0, 0.0], [180.0, 10.0], [170.0, 10.0], [170.0, 0.0]]],
                [[[-180.0, 0.0], [-170.0, 0.0], [-170.0, 10.0], [-180.0, 10.0], [-180.0, 0.0]]],
            ],
        },
    }

    split_am_bare_6d = {
        "type": "MultiPolygon",
        "bbox": [170.0, 0.0, 0.0, -170.0, 10.0, 50.0],
        "coordinates": split_am_mp["geometry"]["coordinates"],
    }

    # Hole [175..185, 3..7] cut along x=+-180 into two touching C-shaped halves
    split_am_holed = {
        "type": "Feature",
        "bbox": [170.0, 0.0, -170.0, 10.0],
        "properties": {},
        "geometry": {
            "type": "MultiPolygon",
            "coordinates": [
                [
                    [
                        [170.0, 0.0],
                        [180.0, 0.0],
                        [180.0, 3.0],
                        [175.0, 3.0],
                        [175.0, 7.0],
                        [180.0, 7.0],
                        [180.0, 10.0],
                        [170.0, 10.0],
                        [170.0, 0.0],
                    ]
                ],
                [
                    [
                        [-180.0, 0.0],
                        [-170.0, 0.0],
                        [-170.0, 10.0],
                        [-180.0, 10.0],
                        [-180.0, 7.0],
                        [-175.0, 7.0],
                        [-175.0, 3.0],
                        [-180.0, 3.0],
                        [-180.0, 0.0],
                    ]
                ],
            ],
        },
    }

    # Seam-split island [177..183, 4..6] nested inside the seam-split hole
    split_am_island = {
        "type": "Feature",
        "bbox": [170.0, 0.0, -170.0, 10.0],
        "properties": {},
        "geometry": {
            "type": "MultiPolygon",
            "coordinates": [
                *split_am_holed["geometry"]["coordinates"],
                [[[177.0, 4.0], [180.0, 4.0], [180.0, 6.0], [177.0, 6.0], [177.0, 4.0]]],
                [[[-180.0, 4.0], [-177.0, 4.0], [-177.0, 6.0], [-180.0, 6.0], [-180.0, 4.0]]],
            ],
        },
    }

    # Seam-split MultiPolygon whose east member also has an unsplit interior hole [172..176, 3..7]
    split_am_member_hole = {
        "type": "Feature",
        "bbox": [170.0, 0.0, -170.0, 10.0],
        "properties": {},
        "geometry": {
            "type": "MultiPolygon",
            "coordinates": [
                [
                    [[170.0, 0.0], [180.0, 0.0], [180.0, 10.0], [170.0, 10.0], [170.0, 0.0]],
                    [[172.0, 3.0], [172.0, 7.0], [176.0, 7.0], [176.0, 3.0], [172.0, 3.0]],
                ],
                [[[-180.0, 0.0], [-170.0, 0.0], [-170.0, 10.0], [-180.0, 10.0], [-180.0, 0.0]]],
            ],
        },
    }

    # Invalid 2D-overlapping AM MultiPolygon must remain INVALID_INPUT_DIFF
    overlapping_am_mp = {
        "type": "Feature",
        "bbox": [170.0, 0.0, -170.0, 10.0],
        "properties": {},
        "geometry": {
            "type": "MultiPolygon",
            "coordinates": [
                [[[170.0, 0.0], [181.0, 0.0], [181.0, 10.0], [170.0, 10.0], [170.0, 0.0]]],
                [[[-180.0, 0.0], [-170.0, 0.0], [-170.0, 10.0], [-180.0, 10.0], [-180.0, 0.0]]],
            ],
        },
    }
    ev_overlap = evaluate_point_to_polygon_distance(
        {"point": point_geom(179.0, 5.0), "polygon": overlapping_am_mp, "method": "planar", "units": "kilometers"},
        TurfResult(ok=True, result=-100.0),
    )
    assert ev_overlap.verdict == Verdict.INVALID_INPUT_DIFF, ev_overlap.summary

    # Single AM Polygon (not split) still treats [180, 5] as strictly inside (expected_sign == -1)
    single_am_poly = {
        "type": "Feature",
        "bbox": [170.0, 0.0, -170.0, 10.0],
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [
                [[170.0, 0.0], [-170.0, 0.0], [-170.0, 10.0], [170.0, 10.0], [170.0, 0.0]]
            ],
        },
    }

    with TurfBridge(source_mode="auto") as bridge:
        live_cases: list[tuple[str, dict, list[tuple[float, float, int]]]] = [
            (
                "split_am_mp",
                split_am_mp,
                [
                    (180.0, 5.0, 0),
                    (-180.0, 5.0, 0),
                    (179.0, 5.0, -1),
                    (-179.0, 5.0, -1),
                    (175.0, 5.0, -1),
                    (-175.0, 5.0, -1),
                    (169.0, 5.0, 1),
                    (0.0, 5.0, 1),
                ],
            ),
            (
                "split_am_bare_6d",
                split_am_bare_6d,
                [(180.0, 5.0, 0), (-180.0, 5.0, 0), (179.0, 5.0, -1), (-179.0, 5.0, -1)],
            ),
            (
                "split_am_holed",
                split_am_holed,
                [
                    (180.0, 5.0, 1),
                    (-180.0, 5.0, 1),
                    (178.0, 5.0, 1),
                    (-178.0, 5.0, 1),
                    (180.0, 8.5, 0),
                    (-180.0, 8.5, 0),
                    (179.0, 8.5, -1),
                    (-179.0, 8.5, -1),
                    (172.0, 5.0, -1),
                    (180.0, 3.0, 0),
                ],
            ),
            (
                "split_am_island",
                split_am_island,
                [
                    (180.0, 5.0, 0),
                    (-180.0, 5.0, 0),
                    (179.0, 5.0, -1),
                    (-179.0, 5.0, -1),
                    (176.0, 5.0, 1),
                    (-176.0, 5.0, 1),
                    (180.0, 3.5, 1),
                    (180.0, 8.5, 0),
                    (179.0, 8.5, -1),
                ],
            ),
            (
                "split_am_member_hole",
                split_am_member_hole,
                [
                    (174.0, 5.0, 1),
                    (178.0, 5.0, -1),
                    (179.0, 5.0, -1),
                    (180.0, 5.0, 0),
                    (-180.0, 5.0, 0),
                    (-179.0, 5.0, -1),
                    (171.0, 5.0, -1),
                ],
            ),
            (
                "single_am_poly",
                single_am_poly,
                [(180.0, 5.0, -1), (-180.0, 5.0, -1)],
            ),
        ]

        for label, poly_obj, pts in live_cases:
            for lon, lat, exp_sign in pts:
                for method in ("planar", "geodesic"):
                    pl = {
                        "point": point_geom(lon, lat),
                        "polygon": poly_obj,
                        "method": method,
                        "units": "kilometers",
                    }
                    res = bridge.call("pointToPolygonDistance", pl)
                    assert res.ok, f"{label} ({lon},{lat}) {method}: {res.error}"
                    ev = evaluate_point_to_polygon_distance(pl, res)
                    assert ev.verdict in (Verdict.PASS, Verdict.EXPECTED_MODEL_DIFF), (
                        f"{label} ({lon},{lat}) {method}: unexpected {ev.verdict} ({ev.summary})"
                    )
                    assert ev.metrics["expected_sign"] == exp_sign, (
                        f"{label} ({lon},{lat}) {method}: sign={ev.metrics['expected_sign']} != {exp_sign}"
                    )
                    if method == "planar":
                        val = float(res.result)
                        if exp_sign == 0:
                            assert val == 0.0
                            assert ev.verdict == Verdict.PASS
                            assert ev.metrics["planar_boundary_dist_deg"] <= 1e-12
                            for bad_val in (-555.975, 1.0, -1e-4):
                                ev_bad = evaluate_point_to_polygon_distance(pl, TurfResult(ok=True, result=bad_val))
                                assert ev_bad.verdict == Verdict.SUSPECTED_TURF_BUG, (
                                    f"{label} ({lon},{lat}) on-seam bad={bad_val} slipped: {ev_bad.summary}"
                                )
                        else:
                            # Inverted sign and off-model perturbations must still be caught as SUSPECTED_TURF_BUG
                            bad_vals = [-val, val * 1.01, val * 0.99]
                            if label == "split_am_mp" and abs(lon) == 179.0:
                                bad_vals.append(-555.9754)
                            for bad_val in bad_vals:
                                ev_bad = evaluate_point_to_polygon_distance(pl, TurfResult(ok=True, result=bad_val))
                                assert ev_bad.verdict == Verdict.SUSPECTED_TURF_BUG, (
                                    f"{label} ({lon},{lat}) bad={bad_val} slipped: {ev_bad.summary}"
                                )


def test_finding_110_1_subdivided_wide_hole_in_wide_planar_polygon() -> None:
    """Finding #110-1: Subdivided wide (>180 deg) CW holes inside non-polar wide outer rings densify in AEQD."""
    from oracles import (
        _aeqd_inverse,
        _is_eligible_for_input_densification,
        _is_planar_non_antimeridian_ring,
        _prepare_buffer_member_expected,
    )
    from shapely.geometry import MultiPolygon as ShpMultiPolygon
    from shapely.geometry import Polygon as ShpPolygon
    from shapely.geometry.polygon import orient as shapely_orient

    def _unproject_geom(geom_proj: ShpPolygon | ShpMultiPolygon, lon0: float, lat0: float) -> dict:
        def _rings(p: ShpPolygon) -> list[list[list[float]]]:
            ccw = shapely_orient(p, sign=1.0)
            return [
                [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in ccw.exterior.coords],
                *[
                    [list(_aeqd_inverse(float(x), float(y), lon0, lat0)) for x, y in h.coords]
                    for h in ccw.interiors
                ],
            ]

        if isinstance(geom_proj, ShpPolygon):
            return polygon_geom(_rings(geom_proj))
        return {"type": "MultiPolygon", "coordinates": [_rings(g) for g in geom_proj.geoms]}

    nh_bent = polygon_geom(
        [
            [[-120.0, 60.0], [120.0, 60.0], [120.0, 80.0], [-120.0, 80.0], [-120.0, 60.0]],
            [[-100.0, 65.0], [-100.0, 75.0], [100.0, 75.0], [100.0, 65.0], [0.0, 66.0], [-100.0, 65.0]],
        ]
    )
    nh_collinear = polygon_geom(
        [
            [[-120.0, 60.0], [120.0, 60.0], [120.0, 80.0], [-120.0, 80.0], [-120.0, 60.0]],
            [[-100.0, 65.0], [-100.0, 75.0], [100.0, 75.0], [100.0, 65.0], [0.0, 65.0], [-100.0, 65.0]],
        ]
    )
    sh_bent = polygon_geom(
        [
            [[-120.0, -80.0], [120.0, -80.0], [120.0, -60.0], [-120.0, -60.0], [-120.0, -80.0]],
            [[-100.0, -75.0], [-100.0, -65.0], [0.0, -66.0], [100.0, -65.0], [100.0, -75.0], [-100.0, -75.0]],
        ]
    )
    nh_subdivided_outer_and_hole = polygon_geom(
        [
            [[-120.0, 60.0], [120.0, 60.0], [120.0, 80.0], [0.0, 80.0], [-120.0, 80.0], [-120.0, 60.0]],
            [[-100.0, 65.0], [-100.0, 75.0], [100.0, 75.0], [100.0, 65.0], [0.0, 66.0], [-100.0, 65.0]],
        ]
    )
    sh_subdivided_outer_and_hole = polygon_geom(
        [
            [[-120.0, -80.0], [0.0, -80.0], [120.0, -80.0], [120.0, -60.0], [-120.0, -60.0], [-120.0, -80.0]],
            [[-100.0, -75.0], [-100.0, -65.0], [0.0, -66.0], [100.0, -65.0], [100.0, -75.0], [-100.0, -75.0]],
        ]
    )
    mp_nh = {
        "type": "MultiPolygon",
        "coordinates": [
            nh_bent["coordinates"],
            [[[-10.0, 83.0], [10.0, 83.0], [10.0, 88.0], [-10.0, 88.0], [-10.0, 83.0]]],
        ],
    }
    mp_sh = {
        "type": "MultiPolygon",
        "coordinates": [
            sh_bent["coordinates"],
            [[[-10.0, -88.0], [10.0, -88.0], [10.0, -83.0], [-10.0, -83.0], [-10.0, -88.0]]],
        ],
    }

    # Direct helper checks: subdivided wide holes inside non-polar outer rings are eligible
    for poly in (nh_bent, nh_collinear, sh_bent, nh_subdivided_outer_and_hole, sh_subdivided_outer_and_hole):
        assert _is_eligible_for_input_densification(poly["coordinates"]) is True
        assert _is_planar_non_antimeridian_ring(poly["coordinates"][1], True) is False
        assert _is_planar_non_antimeridian_ring(poly["coordinates"][1], True, False) is True

    # Genuine polar caps with holes must remain ineligible and untouched
    polar_d_holed = polygon_geom(
        [
            [[0.0, 50.0], [110.0, 60.0], [170.0, 70.0], [-110.0, 60.0], [0.0, 50.0]],
            [[50.0, 58.0], [55.0, 65.0], [60.0, 58.0], [50.0, 58.0]],
        ]
    )
    south_polar_d_holed = polygon_geom(
        [
            [[0.0, -50.0], [-110.0, -60.0], [170.0, -70.0], [110.0, -60.0], [0.0, -50.0]],
            [[50.0, -58.0], [60.0, -58.0], [55.0, -65.0], [50.0, -58.0]],
        ]
    )
    for polar_label, polar_geom in (("polar_d_holed", polar_d_holed), ("south_polar_d_holed", south_polar_d_holed)):
        assert _is_eligible_for_input_densification(polar_geom["coordinates"]) is False, polar_label
        _, _, _, _, dr_p, orig_pol, _ = _prepare_buffer_member_expected(polar_geom, 0.0, 8)
        assert dr_p == "" and isinstance(orig_pol, ShpPolygon) and len(orig_pol.exterior.coords) == 5, polar_label

    # Polygon reproducers across r = 0, +10, -1 km
    for label, geom in (
        ("nh_bent", nh_bent),
        ("nh_collinear", nh_collinear),
        ("sh_bent", sh_bent),
        ("nh_subdivided_outer_and_hole", nh_subdivided_outer_and_hole),
        ("sh_subdivided_outer_and_hole", sh_subdivided_outer_and_hole),
    ):
        for rad_km in (0.0, 10.0, -1.0):
            _, l0, p0, _, dr, orig_p, exp_p = _prepare_buffer_member_expected(geom, rad_km * 1000.0, 8)
            assert dr == "", f"{label} r={rad_km}: unexpected domain_reason={dr}"
            assert orig_p is not None and orig_p.is_valid, f"{label} r={rad_km}: orig_proj invalid"
            assert isinstance(exp_p, ShpPolygon) and not exp_p.is_empty and len(exp_p.interiors) == 1, (
                f"{label} r={rad_km}: expected 1 surviving hole"
            )
            good_out = feature(_unproject_geom(exp_p, l0, p0))
            ev_ok = evaluate_buffer(
                {"geom": geom, "radius": rad_km, "units": "kilometers", "steps": 8},
                TurfResult(ok=True, result=good_out),
            )
            assert ev_ok.verdict == Verdict.PASS, f"{label} r={rad_km}: {ev_ok}"
            dropped_out = feature(polygon_geom([good_out["geometry"]["coordinates"][0]]))
            ev_drop = evaluate_buffer(
                {"geom": geom, "radius": rad_km, "units": "kilometers", "steps": 8},
                TurfResult(ok=True, result=dropped_out),
            )
            assert ev_drop.verdict == Verdict.SUSPECTED_TURF_BUG, f"{label} r={rad_km} drop masked: {ev_drop}"

        cw_outer_only = feature(polygon_geom([list(reversed(geom["coordinates"][0]))]))
        ev_cw = evaluate_buffer(
            {"geom": geom, "radius": 0.0, "units": "kilometers", "steps": 8},
            TurfResult(ok=True, result=cw_outer_only),
        )
        assert ev_cw.verdict == Verdict.SUSPECTED_TURF_BUG, f"{label} r=0 CW flip masked: {ev_cw}"

    # MultiPolygon reproducers across r = 0, +10, -1 km
    for label, mp_geom in (("mp_nh", mp_nh), ("mp_sh", mp_sh)):
        for rad_km in (0.0, 10.0, -1.0):
            _, l0, p0, _, dr, orig_p, exp_p = _prepare_buffer_member_expected(mp_geom, rad_km * 1000.0, 8)
            assert dr == "", f"{label} r={rad_km}: unexpected domain_reason={dr}"
            assert orig_p is not None and orig_p.is_valid, f"{label} r={rad_km}: orig_proj invalid"
            assert isinstance(exp_p, ShpMultiPolygon) and len(exp_p.geoms) == 2, (
                f"{label} r={rad_km}: expected 2-member MultiPolygon"
            )
            hole_counts = sorted(len(g.interiors) for g in exp_p.geoms)
            assert hole_counts == [0, 1], f"{label} r={rad_km}: unexpected hole counts {hole_counts}"
            good_out = feature(_unproject_geom(exp_p, l0, p0))
            ev_ok = evaluate_buffer(
                {"geom": mp_geom, "radius": rad_km, "units": "kilometers", "steps": 8},
                TurfResult(ok=True, result=good_out),
            )
            assert ev_ok.verdict == Verdict.PASS, f"{label} r={rad_km}: {ev_ok}"
            dropped_coords = [[rings[0]] for rings in good_out["geometry"]["coordinates"]]
            dropped_out = feature({"type": "MultiPolygon", "coordinates": dropped_coords})
            ev_drop = evaluate_buffer(
                {"geom": mp_geom, "radius": rad_km, "units": "kilometers", "steps": 8},
                TurfResult(ok=True, result=dropped_out),
            )
            assert ev_drop.verdict == Verdict.SUSPECTED_TURF_BUG, f"{label} r={rad_km} drop masked: {ev_drop}"


def test_audit_111_cw_pole_boxes_and_wgs84_pole_sweep() -> None:
    """Audit #111 Findings #111-1 (CW pole-bounded boxes & holes) and #111-2 (GEO_WGS84 pole-sweep formula)."""
    from geographiclib.geodesic import Geodesic
    from oracles import GEO_WGS84, _geodesic_polygon_area, _turf_hybrid_geom_area

    full_sphere = 4.0 * math.pi * TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M
    full_wgs84 = float(GEO_WGS84.Polygon(False).area0)

    def make_pole_box(
        lons: list[float], lat_lo: float, lat_hi: float, cw: bool = False
    ) -> list[list[float]]:
        ring = [[x, lat_lo] for x in lons] + [[x, lat_hi] for x in reversed(lons)]
        ring.append(ring[0])
        if cw:
            ring = list(reversed(ring))
        return ring

    # Finding #111-1: CW and CCW pole-bounded boxes must NOT flip to complement (204x-314x too small)
    box_specs: list[tuple[str, list[float], float, float, float, float]] = [
        ("4seg [-180..180, -80..90]", [-180.0, -90.0, 0.0, 90.0, 180.0], -80.0, 90.0, -80.0, 89.9999),
        ("3seg [-180..180, -80..90]", [-180.0, -60.0, 60.0, 180.0], -80.0, 90.0, -80.0, 89.9999),
        ("4seg [-180..180, -10..90]", [-180.0, -90.0, 0.0, 90.0, 180.0], -10.0, 90.0, -10.0, 89.9999),
        ("4seg [-180..180, -90..80]", [-180.0, -90.0, 0.0, 90.0, 180.0], -90.0, 80.0, -89.9999, 80.0),
        ("270deg [-90..180, -70..90]", [-90.0, 0.0, 90.0, 180.0], -70.0, 90.0, -70.0, 89.9999),
    ]
    eq_hole_ccw = [[-30.0, -20.0], [30.0, -20.0], [30.0, 20.0], [-30.0, 20.0], [-30.0, -20.0]]
    eq_hole_cw = list(reversed(eq_hole_ccw))
    eq_hole_sp = _geodesic_geom_area(GEO_SPHERE, {"type": "Polygon", "coordinates": [eq_hole_ccw]})
    eq_hole_wg = _geodesic_geom_area(GEO_WGS84, {"type": "Polygon", "coordinates": [eq_hole_ccw]})

    for label, lons, lat_lo, lat_hi, near_lo, near_hi in box_specs:
        g_ccw = {"type": "Polygon", "coordinates": [make_pole_box(lons, lat_lo, lat_hi, False)]}
        g_cw = {"type": "Polygon", "coordinates": [make_pole_box(lons, lat_lo, lat_hi, True)]}
        g_near_cw = {"type": "Polygon", "coordinates": [make_pole_box(lons, near_lo, near_hi, True)]}

        sp_ccw = _geodesic_geom_area(GEO_SPHERE, g_ccw)
        sp_cw = _geodesic_geom_area(GEO_SPHERE, g_cw)
        sp_near = _geodesic_geom_area(GEO_SPHERE, g_near_cw)
        wg_ccw = _geodesic_geom_area(GEO_WGS84, g_ccw)
        wg_cw = _geodesic_geom_area(GEO_WGS84, g_cw)
        wg_near = _geodesic_geom_area(GEO_WGS84, g_near_cw)
        hyb_cw = _turf_hybrid_geom_area(g_cw)

        assert sp_ccw > 3.0e14, f"{label} CCW sphere unexpectedly small: {sp_ccw}"
        assert abs(sp_cw - sp_ccw) / sp_ccw < 1e-12, f"{label} sphere CW={sp_cw} vs CCW={sp_ccw}"
        assert abs(wg_cw - wg_ccw) / wg_ccw < 1e-12, f"{label} wgs84 CW={wg_cw} vs CCW={wg_ccw}"
        assert abs(hyb_cw - sp_cw) / sp_cw < 1e-12, f"{label} hybrid CW={hyb_cw} vs sphere={sp_cw}"
        # 11m continuity at lat=+-89.9999 vs +-90
        assert abs(sp_cw - sp_near) < 1e3 and abs(sp_cw - sp_near) / sp_cw < 1e-11
        assert abs(wg_cw - wg_near) < 1e3 and abs(wg_cw - wg_near) / wg_cw < 1e-11
        assert evaluate_area({"geojson": g_cw}, TurfResult(ok=True, result=sp_cw)).verdict == Verdict.PASS
        # Old buggy complement-flipped value must be caught as SUSPECTED_TURF_BUG
        assert evaluate_area({"geojson": g_cw}, TurfResult(ok=True, result=full_sphere - sp_cw)).verdict == Verdict.SUSPECTED_TURF_BUG

        # Holed CW pole-bounded box with equatorial hole must NOT collapse to 0
        if lat_lo <= -70.0 or lat_hi >= 80.0:
            for hole in (eq_hole_ccw, eq_hole_cw):
                g_holed = {"type": "Polygon", "coordinates": [make_pole_box(lons, lat_lo, lat_hi, True), hole]}
                sp_h = _geodesic_geom_area(GEO_SPHERE, g_holed)
                wg_h = _geodesic_geom_area(GEO_WGS84, g_holed)
                assert abs(sp_h - (sp_cw - eq_hole_sp)) / sp_h < 1e-12
                assert abs(wg_h - (wg_cw - eq_hole_wg)) / wg_h < 1e-12
                assert evaluate_area({"geojson": g_holed}, TurfResult(ok=True, result=sp_h)).verdict == Verdict.PASS
                assert evaluate_area({"geojson": g_holed}, TurfResult(ok=True, result=0.0)).verdict == Verdict.SUSPECTED_TURF_BUG

    # Finding #111-1 hole guard: world360 outer (encloses_pole=2) with CCW/CW pole-sweeping box hole
    w360_4seg = [
        [0.0, -90.0],
        [90.0, -90.0],
        [180.0, -90.0],
        [270.0, -90.0],
        [360.0, -90.0],
        [360.0, 90.0],
        [270.0, 90.0],
        [180.0, 90.0],
        [90.0, 90.0],
        [0.0, 90.0],
        [0.0, -90.0],
    ]
    for label, lons, lat_lo, lat_hi, _, _ in (box_specs[0], box_specs[3], box_specs[4]):
        exp_sp = full_sphere - _geodesic_geom_area(
            GEO_SPHERE, {"type": "Polygon", "coordinates": [make_pole_box(lons, lat_lo, lat_hi, False)]}
        )
        exp_wg = full_wgs84 - _geodesic_geom_area(
            GEO_WGS84, {"type": "Polygon", "coordinates": [make_pole_box(lons, lat_lo, lat_hi, False)]}
        )
        for hole_cw in (False, True):
            g = {"type": "Polygon", "coordinates": [w360_4seg, make_pole_box(lons, lat_lo, lat_hi, hole_cw)]}
            sp_rem = _geodesic_geom_area(GEO_SPHERE, g)
            wg_rem = _geodesic_geom_area(GEO_WGS84, g)
            assert abs(sp_rem - exp_sp) / exp_sp < 1e-9, f"world360-{label} cw={hole_cw} sp={sp_rem} vs {exp_sp}"
            assert abs(wg_rem - exp_wg) / exp_wg < 1e-9, f"world360-{label} cw={hole_cw} wg={wg_rem} vs {exp_wg}"

    # Single-pole-vertex rings (repro2Outer, repro2HoleCw, polyC, polyD) remain 100% preserved
    repro2_outer = [[0.0, -90.0], [1.0, 70.0], [120.0, 70.0], [-120.0, 70.0], [-1.0, 70.0], [0.0, -90.0]]
    repro2_hole_cw = [[0.0, -90.0], [-0.5, 80.0], [-120.0, 80.0], [120.0, 80.0], [0.5, 80.0], [0.0, -90.0]]
    repro2_sp = _geodesic_polygon_area(GEO_SPHERE, [repro2_outer, repro2_hole_cw])
    assert abs(repro2_sp - 6492205778651.762) / 6492205778651.762 < 1e-12
    poly_c = [[0.0, 90.0], [180.0, -60.0], [-150.0, -60.0], [20.0, -60.0], [0.0, 90.0]]
    poly_d = [[0.0, 90.0], [-180.0, -60.0], [-150.0, -60.0], [20.0, -60.0], [0.0, 90.0]]
    sp_c = _geodesic_polygon_area(GEO_SPHERE, [poly_c])
    sp_d = _geodesic_polygon_area(GEO_SPHERE, [poly_d])
    assert abs(sp_c - 279538320684652.06) / 279538320684652.06 < 1e-12
    assert abs(sp_c - sp_d) / sp_c < 1e-12

    # Finding #111-2: GEO_WGS84 pole-sweep oracle formula (<= 1e-14 rel err across single-pole,
    # asymmetric, -180 pole-to-pole sweeps, both-pole symmetric lunes, and stepped latitudes)
    lune_reproducers: list[tuple[str, list[list[float]], float]] = [
        (
            "w180_only_NP_sweep",
            [[-180.0, -90.0], [180.0, -90.0], [180.0, 90.0], [90.0, 90.0], [0.0, 90.0], [-90.0, 90.0], [-180.0, 90.0], [-180.0, -90.0]],
            1.0,
        ),
        (
            "lune270_only_NP_sweep",
            [[0.0, -90.0], [270.0, 0.0], [270.0, 90.0], [180.0, 90.0], [90.0, 90.0], [0.0, 90.0], [0.0, 0.0], [0.0, -90.0]],
            0.75,
        ),
        (
            "lune240_sp_sweep",
            [[0.0, -90.0], [120.0, -90.0], [240.0, -90.0], [240.0, 0.0], [0.0, 90.0], [0.0, 0.0], [0.0, -90.0]],
            240.0 / 360.0,
        ),
        (
            "lune210_sp_asym_sweep",
            [[0.0, -90.0], [120.0, -90.0], [210.0, -90.0], [210.0, 90.0], [0.0, 90.0], [0.0, -90.0]],
            210.0 / 360.0,
        ),
        (
            "stepped_neg180",
            [[0.0, -90.0], [0.0, 0.0], [0.0, 90.0], [270.0, 0.0], [270.0, -90.0], [180.0, -90.0], [0.0, -90.0]],
            0.75,
        ),
        (
            "world360_3seg_sym",
            [[0.0, -90.0], [180.0, -90.0], [270.0, -90.0], [360.0, -90.0], [360.0, 90.0], [270.0, 90.0], [180.0, 90.0], [0.0, 90.0], [0.0, -90.0]],
            1.0,
        ),
        (
            "lune270_sym",
            [[0.0, -90.0], [180.0, -90.0], [270.0, -90.0], [270.0, 90.0], [180.0, 90.0], [0.0, 90.0], [0.0, -90.0]],
            0.75,
        ),
        (
            "lune210_sym",
            [[0.0, -90.0], [180.0, -90.0], [210.0, -90.0], [210.0, 90.0], [180.0, 90.0], [0.0, 90.0], [0.0, -90.0]],
            210.0 / 360.0,
        ),
    ]
    for label, ring, frac in lune_reproducers:
        exp_wg = frac * full_wgs84
        exp_sp = frac * full_sphere
        for orient_label, r in (("CCW", ring), ("CW", list(reversed(ring)))):
            g = {"type": "Polygon", "coordinates": [r]}
            got_wg = _geodesic_geom_area(GEO_WGS84, g)
            got_sp = _geodesic_geom_area(GEO_SPHERE, g)
            assert abs(got_wg - exp_wg) / exp_wg <= 1e-14, (
                f"{label} {orient_label} WGS84 rel_err={abs(got_wg - exp_wg) / exp_wg:.3e} (got {got_wg}, exp {exp_wg})"
            )
            assert abs(got_sp - exp_sp) / exp_sp <= 1e-14, (
                f"{label} {orient_label} sphere rel_err={abs(got_sp - exp_sp) / exp_sp:.3e}"
            )

    # Stepped latitudes (both single-pole and both-pole sweeps) vs analytic WGS84 sum of meridian lunes & zonal strips
    s12_m20 = float(GEO_WGS84.Inverse(-20.0, 90.0, -20.0, 180.0, Geodesic.AREA)["S12"])
    s12_p40 = float(GEO_WGS84.Inverse(40.0, 180.0, 40.0, 270.0, Geodesic.AREA)["S12"])
    expected_stepped_wg = (
        0.25 * full_wgs84
        + (0.25 * 0.5 * full_wgs84 - s12_m20)
        + (0.25 * 0.5 * full_wgs84 - s12_p40)
    )
    stepped_both_poles = [
        [0.0, -90.0],
        [90.0, -90.0],
        [90.0, -20.0],
        [180.0, -20.0],
        [180.0, 40.0],
        [270.0, 40.0],
        [270.0, 90.0],
        [180.0, 90.0],
        [90.0, 90.0],
        [0.0, 90.0],
        [0.0, -90.0],
    ]
    stepped_only_sp = [
        [0.0, -90.0],
        [90.0, -90.0],
        [90.0, -20.0],
        [180.0, -20.0],
        [180.0, 40.0],
        [270.0, 40.0],
        [270.0, 0.0],
        [0.0, 90.0],
        [0.0, 0.0],
        [0.0, -90.0],
    ]
    for label, ring in (("stepped_both_poles", stepped_both_poles), ("stepped_only_sp", stepped_only_sp)):
        for orient_label, r in (("CCW", ring), ("CW", list(reversed(ring)))):
            got_wg = _geodesic_geom_area(GEO_WGS84, {"type": "Polygon", "coordinates": [r]})
            assert abs(got_wg - expected_stepped_wg) / expected_stepped_wg <= 1e-14, (
                f"{label} {orient_label} WGS84 rel_err={abs(got_wg - expected_stepped_wg) / expected_stepped_wg:.3e}"
            )
