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
    _geodesic_geom_area,
    _geodesic_ring_area,
    evaluate_area,
    evaluate_destination,
    evaluate_distance,
    evaluate_pip,
    evaluate_simplify,
    has_non_finite,
)
from oracles_ext import (
    _point_to_geodesic_segment_min_m,
    _reference_kinks,
    _rhumb_distance_m,
    evaluate_boolean_valid,
    evaluate_line_intersect,
    evaluate_point_to_line_distance,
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
