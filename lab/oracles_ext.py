"""Extended Shapely (GEOS) & GeographicLib differential oracles for round-2 Turf.js operators."""

from __future__ import annotations

import math
from typing import Any

from geographiclib.geodesic import Geodesic
from shapely import unary_union
from shapely.geometry import (
    GeometryCollection,
    LineString,
    MultiLineString,
    MultiPoint,
    MultiPolygon,
    Point,
    Polygon,
)
from shapely.geometry.base import BaseGeometry
from shapely.ops import polygonize
from shapely.validation import explain_validity

from bridge import TurfResult
from oracles import (
    GEO_SPHERE,
    GEO_WGS84,
    TURF_EARTH_RADIUS_M,
    EvalResult,
    Verdict,
    _geom_has_extended_lon,
    _geom_has_polar_ring,
    _iter_polygon_components,
    _ring_max_lon_jump,
    _ring_winding_sign,
    _signed_ring_area_2d,
    _to_shapely_am_with_flag,
    _unwrap_geom_continuous,
    _validate_area_input,
    align_am_shapely_pair,
    check_rfc7946_winding,
    check_winding_preserved,
    count_interior_rings,
    has_non_finite,
    to_shapely,
    to_shapely_am,
    units_to_meters,
    unwrap_geometry,
    validate_geojson_structure,
)

GOLDEN_RATIO_INV = (math.sqrt(5.0) - 1.0) / 2.0


# ---------------------------------------------------------------------------
# 1. lineIntersect Oracle
# ---------------------------------------------------------------------------


def _to_linework(geojson: dict[str, Any]) -> BaseGeometry:
    """Convert any Line/Polygon/Feature/FeatureCollection into its 1D linework."""
    g = to_shapely(geojson)

    def collect(geom: BaseGeometry) -> list[BaseGeometry]:
        if geom.is_empty:
            return []
        if isinstance(geom, (LineString, MultiLineString)):
            return [geom]
        if isinstance(geom, (Polygon, MultiPolygon)):
            return [geom.boundary]
        if isinstance(geom, GeometryCollection):
            out: list[BaseGeometry] = []
            for sub in geom.geoms:
                out.extend(collect(sub))
            return out
        return []

    parts = collect(g)
    if not parts:
        return MultiLineString()
    return unary_union(parts)


def _extract_point_coords(geom: BaseGeometry) -> tuple[list[tuple[float, float]], bool]:
    """Return (0D point coords, has_1d_overlap)."""
    pts: list[tuple[float, float]] = []
    has_1d = False

    def walk(g: BaseGeometry) -> None:
        nonlocal has_1d
        if g.is_empty:
            return
        if isinstance(g, Point):
            pts.append((float(g.x), float(g.y)))
        elif isinstance(g, MultiPoint):
            for p in g.geoms:
                pts.append((float(p.x), float(p.y)))
        elif isinstance(g, (LineString, MultiLineString)):
            has_1d = True
        elif isinstance(g, GeometryCollection):
            for sub in g.geoms:
                walk(sub)

    walk(geom)
    return pts, has_1d


def _geometry_span(geom: BaseGeometry) -> float:
    """True 2D bounding-box span of a geometry without clamping up to 1.0."""
    if geom.is_empty:
        return 0.0
    minx, miny, maxx, maxy = geom.bounds
    return max(abs(maxx - minx), abs(maxy - miny))


def _dedup_points(
    pts: list[tuple[float, float]], tol: float = 1e-12
) -> list[tuple[float, float]]:
    unique: list[tuple[float, float]] = []
    tol2 = tol * tol
    for x, y in pts:
        if not any((x - ux) ** 2 + (y - uy) ** 2 <= tol2 for ux, uy in unique):
            unique.append((x, y))
    return unique


def _match_point_sets(
    a: list[tuple[float, float]],
    b: list[tuple[float, float]],
    tol: float,
) -> tuple[bool, float]:
    """Check 1-to-1 point set equivalence within tol; returns (matched, max_nearest_dist)."""
    if not a and not b:
        return True, 0.0
    if len(a) != len(b):
        return False, float("inf")
    used = [False] * len(b)
    max_d = 0.0
    for ax, ay in a:
        best_idx = -1
        best_d = float("inf")
        for idx, (bx, by) in enumerate(b):
            if used[idx]:
                continue
            d = math.hypot(ax - bx, ay - by)
            if d < best_d:
                best_d = d
                best_idx = idx
        if best_idx < 0 or best_d > tol:
            return False, best_d
        used[best_idx] = True
        if best_d > max_d:
            max_d = best_d
    return True, max_d


def evaluate_line_intersect(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    if not turf_res.ok:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf lineIntersect threw {turf_res.error_type}: {turf_res.error}",
        )

    if not isinstance(turf_res.result, dict) or turf_res.result.get("type") != "FeatureCollection":
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf lineIntersect returned {turf_res.result.get('type') if isinstance(turf_res.result, dict) else type(turf_res.result).__name__!r}, "
                f"expected 'FeatureCollection'"
            ),
        )

    struct_errs = validate_geojson_structure(turf_res.result)
    if struct_errs:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf lineIntersect produced malformed GeoJSON: {struct_errs[0]}",
        )

    turf_feats = turf_res.result.get("features", [])
    turf_pts_raw: list[tuple[float, float]] = []
    for idx, feat in enumerate(turf_feats):
        if not isinstance(feat, dict) or feat.get("type") != "Feature":
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"lineIntersect features[{idx}] is not a GeoJSON Feature",
            )
        geom = feat.get("geometry")
        if not isinstance(geom, dict) or geom.get("type") != "Point":
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"lineIntersect features[{idx}] has invalid geometry type "
                    f"{geom.get('type') if isinstance(geom, dict) else geom!r}, expected 'Point'"
                ),
            )
        coords = geom["coordinates"]
        turf_pts_raw.append((float(coords[0]), float(coords[1])))

    try:
        lw1 = _to_linework(payload["line1"])
        lw2 = _to_linework(payload["line2"])
        inter = lw1.intersection(lw2)
    except Exception as exc:
        return EvalResult(Verdict.ORACLE_LIMITATION, f"GEOS linework intersection failed: {exc}")

    combined = unary_union([lw1, lw2])
    if combined.is_empty:
        span, coord_mag = 0.0, 0.0
    else:
        minx, miny, maxx, maxy = combined.bounds
        span = max(abs(maxx - minx), abs(maxy - miny))
        coord_mag = max(abs(minx), abs(maxx), abs(miny), abs(maxy))
    eps = math.ulp(1.0)
    dedup_tol = max(1e-12 * span, 8.0 * eps * coord_mag)
    match_tol = max(1e-9 * span, 64.0 * eps * coord_mag)

    turf_pts = _dedup_points(turf_pts_raw, tol=dedup_tol)

    if payload.get("removeDuplicates", True) and len(turf_pts_raw) != len(turf_pts):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"lineIntersect(removeDuplicates=True) returned duplicate points: "
                f"raw={len(turf_pts_raw)}, unique={len(turf_pts)}"
            ),
            turf_summary={"raw_count": len(turf_pts_raw), "unique_count": len(turf_pts), "points": turf_pts_raw[:8]},
            metrics={"turf_raw_count": len(turf_pts_raw), "turf_unique_count": len(turf_pts)},
            rationale="removeDuplicates=true must eliminate duplicate intersection points.",
        )

    expected_pts_raw, has_1d_overlap = _extract_point_coords(inter)
    expected_pts = _dedup_points(expected_pts_raw, tol=dedup_tol)

    if has_1d_overlap:
        # Even when inputs share 1D collinear overlap(s), every Turf-reported point must lie
        # on BOTH input geometries (inter), and every isolated discrete 0D crossing must be present.
        for pt in turf_pts:
            err_on_inter = float(Point(pt).distance(inter))
            if err_on_inter > match_tol:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=(
                        f"lineIntersect reported spurious point {pt} off intersection "
                        f"(dist={err_on_inter:.3e} > tol={match_tol:.3e}) on collinear-overlap input"
                    ),
                    turf_summary={"count": len(turf_pts), "points": turf_pts[:8]},
                    oracle_summary={"geos_isolated_pts": expected_pts[:8]},
                    metrics={"spurious_dist": err_on_inter, "match_tol": match_tol},
                    rationale="Every reported intersection point must lie on both input geometries.",
                )
        missing_0d = [
            ep
            for ep in expected_pts
            if not any(math.hypot(tx - ep[0], ty - ep[1]) <= match_tol for tx, ty in turf_pts)
        ]
        if missing_0d:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"lineIntersect missed {len(missing_0d)} discrete 0D crossing(s) "
                    f"on collinear-overlap input (e.g. {missing_0d[0]})"
                ),
                turf_summary={"count": len(turf_pts), "points": turf_pts[:8]},
                oracle_summary={"missing_0d": missing_0d[:8]},
                metrics={"missing_0d_count": len(missing_0d), "geos_isolated_pts": len(expected_pts)},
                rationale="Collinear overlap elsewhere must not cause discrete 0D crossings to be dropped.",
            )
        # Sweepline intersection reports discrete crossing points rather than infinite collinear overlaps.
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                f"Inputs share 1D collinear overlapping segment(s); "
                f"turf reported {len(turf_pts_raw)} valid point(s)"
            ),
            metrics={"turf_count": len(turf_pts_raw), "geos_isolated_pts": len(expected_pts)},
            rationale="Turf lineIntersect reports discrete 0D crossing points and omits infinite collinear overlaps.",
        )

    matched, max_dist = _match_point_sets(turf_pts, expected_pts, tol=match_tol)
    if not matched:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"lineIntersect mismatch: turf={len(turf_pts)} unique pts "
                f"(raw={len(turf_pts_raw)}), geos={len(expected_pts)} pts (max_err={max_dist:.3e})"
            ),
            turf_summary={"count": len(turf_pts), "points": turf_pts[:8]},
            oracle_summary={"count": len(expected_pts), "points": expected_pts[:8]},
            metrics={
                "turf_count": len(turf_pts),
                "turf_raw_count": len(turf_pts_raw),
                "geos_count": len(expected_pts),
                "max_err": max_dist,
            },
            rationale=(
                "With ignoreSelfIntersections=true, lineIntersect must return exactly the 0D "
                "intersections between line1 and line2 (no dropped crossings and no leaked intra-input self-intersections)."
            ),
        )

    return EvalResult(
        verdict=Verdict.PASS,
        summary="Match",
        metrics={"count": len(expected_pts), "max_err": max_dist},
    )


# ---------------------------------------------------------------------------
# 2. Spatial Predicates: booleanDisjoint, booleanTouches, booleanOverlap, booleanCrosses
# ---------------------------------------------------------------------------


def evaluate_predicate_ext(
    op: str, payload: dict[str, Any], turf_res: TurfResult
) -> EvalResult:
    try:
        g1, g2 = align_am_shapely_pair(payload["geom1"], payload["geom2"])
    except Exception as exc:
        return EvalResult(Verdict.ORACLE_LIMITATION, f"Shapely parse error: {exc}")

    inputs_valid = g1.is_valid and g2.is_valid

    if not turf_res.ok:
        msg = turf_res.error or ""
        if "not supported" in msg or "must be of the same type" in msg:
            return EvalResult(
                verdict=Verdict.EXPECTED_MODEL_DIFF,
                summary=f"Turf {op} explicitly does not support geometry pair: {msg}",
            )
        verdict = Verdict.SUSPECTED_TURF_BUG if inputs_valid else Verdict.INVALID_INPUT_DIFF
        return EvalResult(
            verdict=verdict,
            summary=f"Turf {op} threw {turf_res.error_type}: {msg}",
            rationale="Valid geometry pairs supported by Turf should not throw runtime errors.",
        )

    if not isinstance(turf_res.result, bool):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Non-boolean return from {op}: {turf_res.result!r}",
        )

    if not inputs_valid:
        return EvalResult(
            verdict=Verdict.INVALID_INPUT_DIFF,
            summary=f"Invalid input ({explain_validity(g1)} | {explain_validity(g2)}); turf={turf_res.result}",
        )

    de9im = g1.relate(g2)
    if op == "booleanDisjoint":
        expected = bool(g1.disjoint(g2))
    elif op == "booleanTouches":
        expected = bool(g1.touches(g2))
    elif op == "booleanOverlap":
        expected = bool(g1.overlaps(g2))
    elif op == "booleanCrosses":
        expected = bool(g1.crosses(g2))
    else:
        raise ValueError(f"Unknown predicate op: {op}")

    if turf_res.result != expected:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"{op} mismatch: turf={turf_res.result}, geos={expected} "
                f"(DE-9IM={de9im}, types={g1.geom_type}/{g2.geom_type})"
            ),
            turf_summary=turf_res.result,
            oracle_summary={"expected": expected, "de9im": de9im},
            metrics={"de9im": de9im, "type1": g1.geom_type, "type2": g2.geom_type},
            rationale=f"Turf {op} documents OGC Simple Features DE-9IM semantics; GEOS reports DE-9IM={de9im}.",
        )
    return EvalResult(Verdict.PASS, "Match", metrics={"de9im": de9im})


# ---------------------------------------------------------------------------
# 3. booleanValid Oracle
# ---------------------------------------------------------------------------


def evaluate_boolean_valid(
    payload: dict[str, Any], tags: tuple[str, ...], turf_res: TurfResult
) -> EvalResult:
    if "nested_gc" in tags and not turf_res.ok:
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                f"Nested GeometryCollection rejected per RFC 7946 §3.1.8 "
                f"({turf_res.error_type}: {turf_res.error})"
            ),
            rationale="Turf booleanValid explicitly enforces RFC 7946 §3.1.8 against nested GeometryCollections.",
        )

    if not turf_res.ok:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf booleanValid threw {turf_res.error_type}: {turf_res.error}",
            rationale="booleanValid should return false rather than throwing on invalid geometries.",
        )

    if not isinstance(turf_res.result, bool):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Non-boolean return from booleanValid: {turf_res.result!r}",
        )

    if "nested_gc" in tags and turf_res.result is False:
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary="Nested GeometryCollection rejected per RFC 7946 §3.1.8 (turf=False)",
            rationale="Turf booleanValid explicitly enforces RFC 7946 §3.1.8 against nested GeometryCollections.",
        )

    geom = payload["geom"]
    struct_errs = validate_geojson_structure(geom)
    if struct_errs:
        expected = False
        reason = f"structural GeoJSON error: {struct_errs[0]}"
    else:
        try:
            shp = to_shapely_am(geom)
            expected = bool(shp.is_valid)
            reason = "Valid Geometry" if expected else explain_validity(shp)
        except Exception as exc:
            expected = False
            reason = f"Shapely parse error: {exc}"

    if turf_res.result != expected:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"booleanValid mismatch: turf={turf_res.result}, geos={expected} ({reason})",
            turf_summary=turf_res.result,
            oracle_summary={"expected": expected, "reason": reason},
            metrics={"geos_reason": reason},
            rationale="Turf booleanValid documents checking OGC Simple Feature Specification validity.",
        )
    return EvalResult(Verdict.PASS, "Match", metrics={"geos_reason": reason})


# ---------------------------------------------------------------------------
# 4. kinks & 5. unkinkPolygon Oracles
# ---------------------------------------------------------------------------


def _extract_kink_lines(geojson: dict[str, Any]) -> list[list[list[float]]]:
    geom = unwrap_geometry(geojson)
    assert geom is not None
    t = geom["type"]
    c = geom["coordinates"]
    if t == "LineString":
        return [c]
    if t in ("MultiLineString", "Polygon"):
        return list(c)
    if t == "MultiPolygon":
        out: list[list[list[float]]] = []
        for poly in c:
            out.extend(poly)
        return out
    return []


def _lines_span(lines: list[list[list[float]]]) -> float:
    xs = [float(p[0]) for line in lines for p in line if len(p) >= 2]
    ys = [float(p[1]) for line in lines for p in line if len(p) >= 2]
    if not xs or not ys:
        return 0.0
    return max(max(xs) - min(xs), max(ys) - min(ys))


def _lines_span_and_mag(lines: list[list[list[float]]]) -> tuple[float, float]:
    xs = [float(p[0]) for line in lines for p in line if len(p) >= 2]
    ys = [float(p[1]) for line in lines for p in line if len(p) >= 2]
    if not xs or not ys:
        return 0.0, 0.0
    minx, maxx = min(xs), max(xs)
    miny, maxy = min(ys), max(ys)
    span = max(maxx - minx, maxy - miny)
    coord_mag = max(abs(minx), abs(maxx), abs(miny), abs(maxy))
    return span, coord_mag


def _reference_kinks_detailed(
    geojson: dict[str, Any],
) -> tuple[list[tuple[float, float]], list[BaseGeometry]]:
    """Exact pairwise non-adjacent segment intersection reference for turf.kinks."""
    lines = _extract_kink_lines(geojson)
    span, coord_mag = _lines_span_and_mag(lines)
    eps = math.ulp(1.0)
    dedup_tol = max(1e-12 * span, 8.0 * eps * coord_mag)
    segs: list[tuple[int, int, tuple[float, float], tuple[float, float], bool, int]] = []
    for r_idx, ring in enumerate(lines):
        # Collapse consecutive duplicate vertices so zero-length segments do not break
        # segment adjacency (e.g. [[0,0],[2,0],[2,0],[2,2],[0,2],[0,0]] has 0 kinks).
        dedup_ring: list[tuple[float, float]] = []
        for pos in ring:
            pt = (float(pos[0]), float(pos[1]))
            if not dedup_ring or dedup_ring[-1] != pt:
                dedup_ring.append(pt)
        if len(dedup_ring) < 2:
            continue
        is_closed = len(dedup_ring) >= 3 and dedup_ring[0] == dedup_ring[-1]
        n_segs = len(dedup_ring) - 1
        for s_idx in range(n_segs):
            p0 = dedup_ring[s_idx]
            p1 = dedup_ring[s_idx + 1]
            segs.append((r_idx, s_idx, p0, p1, is_closed, n_segs))

    pts: list[tuple[float, float]] = []
    collinear_geoms: list[BaseGeometry] = []
    for a in range(len(segs)):
        ra, sa, pa0, pa1, closed_a, n_a = segs[a]
        la = LineString([pa0, pa1])
        for b in range(a + 1, len(segs)):
            rb, sb, pb0, pb1, _, _ = segs[b]
            if ra == rb:
                if abs(sa - sb) == 1:
                    continue
                if closed_a and sa == 0 and sb == n_a - 1:
                    continue
            inter = la.intersection(LineString([pb0, pb1]))
            if inter.is_empty:
                continue
            if isinstance(inter, Point):
                pts.append((float(inter.x), float(inter.y)))
            else:
                collinear_geoms.append(inter)
    return _dedup_points(pts, tol=dedup_tol), collinear_geoms


def _reference_kinks(
    geojson: dict[str, Any],
) -> tuple[list[tuple[float, float]], bool]:
    """Exact pairwise non-adjacent segment intersection reference for turf.kinks."""
    pts, collinear_geoms = _reference_kinks_detailed(geojson)
    return pts, bool(collinear_geoms)


def evaluate_kinks(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    if not turf_res.ok:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf kinks threw {turf_res.error_type}: {turf_res.error}",
        )

    struct_errs = validate_geojson_structure(turf_res.result)
    if struct_errs:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf kinks returned malformed GeoJSON: {struct_errs[0]}",
        )

    expected_pts, collinear_geoms = _reference_kinks_detailed(payload["geom"])
    span, coord_mag = _lines_span_and_mag(_extract_kink_lines(payload["geom"]))
    eps = math.ulp(1.0)
    dedup_tol = max(1e-12 * span, 8.0 * eps * coord_mag)
    match_tol = max(1e-9 * span, 64.0 * eps * coord_mag)

    turf_raw = [
        (float(f["geometry"]["coordinates"][0]), float(f["geometry"]["coordinates"][1]))
        for f in turf_res.result.get("features", [])
    ]
    turf_unique = _dedup_points(turf_raw, tol=dedup_tol)

    if collinear_geoms:
        collinear_union = unary_union(collinear_geoms)
        all_inter = unary_union([collinear_union, *(Point(p) for p in expected_pts)])
        for pt in turf_unique:
            err_on_inter = float(Point(pt).distance(all_inter))
            if err_on_inter > match_tol:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=(
                        f"kinks reported spurious point {pt} off self-intersections "
                        f"(dist={err_on_inter:.3e} > tol={match_tol:.3e}) on collinear-overlap input"
                    ),
                    turf_summary={"raw_count": len(turf_raw), "points": turf_unique[:8]},
                    metrics={"spurious_dist": err_on_inter, "match_tol": match_tol},
                    rationale="Every reported kink point must lie on a non-adjacent segment self-intersection.",
                )
        isolated_0d = [
            ep for ep in expected_pts if float(Point(ep).distance(collinear_union)) > match_tol
        ]
        missing_0d = [
            ep
            for ep in isolated_0d
            if not any(math.hypot(tx - ep[0], ty - ep[1]) <= match_tol for tx, ty in turf_unique)
        ]
        if missing_0d:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"kinks missed {len(missing_0d)} discrete 0D self-intersection(s) "
                    f"on collinear-overlap input (e.g. {missing_0d[0]})"
                ),
                turf_summary={"raw_count": len(turf_raw), "points": turf_unique[:8]},
                oracle_summary={"missing_0d": missing_0d[:8]},
                metrics={"missing_0d_count": len(missing_0d)},
                rationale="Collinear overlapping segments elsewhere must not hide discrete 0D kinks.",
            )
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary="Geometry has collinear overlapping segments (outside discrete 0D kinks definition)",
            metrics={"turf_count": len(turf_raw), "isolated_0d_count": len(isolated_0d)},
        )

    matched, max_err = _match_point_sets(turf_unique, expected_pts, tol=match_tol)
    if not matched:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"kinks mismatch: turf={len(turf_unique)} unique (raw={len(turf_raw)}), "
                f"expected={len(expected_pts)} (max_err={max_err:.3e})"
            ),
            turf_summary={"raw_count": len(turf_raw), "unique_count": len(turf_unique), "points": turf_unique[:8]},
            oracle_summary={"expected_count": len(expected_pts), "points": expected_pts[:8]},
            metrics={"turf_raw": len(turf_raw), "turf_unique": len(turf_unique), "expected": len(expected_pts)},
            rationale="kinks must find every non-adjacent segment self-intersection across all rings/components.",
        )

    if len(turf_raw) > len(expected_pts):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"kinks reported duplicate intersections: raw={len(turf_raw)} vs "
                f"unique_expected={len(expected_pts)}"
            ),
            turf_summary={"raw_count": len(turf_raw), "unique_count": len(turf_unique)},
            oracle_summary={"expected_count": len(expected_pts)},
            metrics={"turf_raw": len(turf_raw), "expected": len(expected_pts)},
            rationale="Double loop over rings without upper-triangular guard checks cross-ring pairs twice.",
        )

    return EvalResult(Verdict.PASS, "Match", metrics={"count": len(expected_pts)})


def _ring_winding_number(px: float, py: float, ring: list[list[float]]) -> int:
    """Exact 2D integer winding number of point (px, py) with respect to a closed ring."""
    wn = 0
    for i in range(len(ring) - 1):
        x1, y1 = float(ring[i][0]), float(ring[i][1])
        x2, y2 = float(ring[i + 1][0]), float(ring[i + 1][1])
        if y1 <= py:
            if y2 > py and (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) > 0.0:
                wn += 1
        else:
            if y2 <= py and (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) < 0.0:
                wn -= 1
    return wn


def _extract_polygon_rings_list(geojson: dict[str, Any]) -> list[list[list[list[float]]]]:
    """Return list of per-Polygon ring lists from Polygon, MultiPolygon, Feature, or FeatureCollection."""
    if not isinstance(geojson, dict):
        return []
    t = geojson.get("type")
    if t == "FeatureCollection":
        out: list[list[list[list[float]]]] = []
        for f in geojson.get("features", []):
            out.extend(_extract_polygon_rings_list(f))
        return out
    if t == "Feature":
        geom = geojson.get("geometry")
        return _extract_polygon_rings_list(geom) if isinstance(geom, dict) else []
    if t == "Polygon":
        return [geojson.get("coordinates", [])]
    if t == "MultiPolygon":
        return list(geojson.get("coordinates", []))
    return []


def _check_valid_unkink_winding(
    orig_rings: list[list[list[float]]], out_feat: dict[str, Any]
) -> str | None:
    """Verify already-valid unkinkPolygon output did not make an unsolicited winding reversal.

    Allows preserving the input's original ring winding (e.g. CCW hole stays CCW, CW outer stays CW)
    OR normalizing a non-RFC-7946 ring to RFC 7946 §3.1.6 (CW outer -> CCW, CCW hole -> CW),
    while flagging any reversal away from RFC 7946 (CCW outer -> CW, CW hole -> CCW).
    """
    g_out = unwrap_geometry(out_feat)
    if g_out is None or g_out.get("type") != "Polygon":
        return None
    out_rings = g_out.get("coordinates", [])
    if not orig_rings or not out_rings:
        return None
    s_o = _ring_winding_sign(orig_rings[0])
    s_n = _ring_winding_sign(out_rings[0])
    if s_o > 0 and s_n < 0:
        return "Polygon outer ring winding flipped (CCW->CW)"
    if len(orig_rings) != len(out_rings):
        return f"Polygon ring count changed ({len(orig_rings)} -> {len(out_rings)})"
    n_holes = len(orig_rings) - 1
    if n_holes == 0:
        return None
    if n_holes == 1:
        hs_o = _ring_winding_sign(orig_rings[1])
        hs_n = _ring_winding_sign(out_rings[1])
        if hs_o < 0 and hs_n > 0:
            return "Polygon hole[0] winding flipped (CW->CCW)"
        return None
    in_hole_shps = [Polygon(h) for h in orig_rings[1:]]
    used_holes: set[int] = set()
    for h_idx, out_hole in enumerate(out_rings[1:]):
        out_h_shp = Polygon(out_hole)
        best_j = max(
            (j for j in range(n_holes) if j not in used_holes),
            key=lambda j: float(in_hole_shps[j].intersection(out_h_shp).area),
        )
        used_holes.add(best_j)
        hs_o = _ring_winding_sign(orig_rings[1 + best_j])
        hs_n = _ring_winding_sign(out_hole)
        if hs_o < 0 and hs_n > 0:
            return f"Polygon hole[{h_idx}] winding flipped (CW->CCW)"
    return None


def evaluate_unkink_polygon(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    if not turf_res.ok:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf unkinkPolygon threw {turf_res.error_type}: {turf_res.error}",
            rationale="unkinkPolygon should decompose kinked/valid polygons without crashing.",
        )

    struct_errs = validate_geojson_structure(turf_res.result)
    if struct_errs:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf unkinkPolygon returned malformed GeoJSON: {struct_errs[0]}",
        )

    feats = turf_res.result.get("features", [])
    out_polys: list[Polygon] = []
    for idx, feat in enumerate(feats):
        p = to_shapely(feat)
        if not isinstance(p, Polygon):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"unkinkPolygon output[{idx}] is {p.geom_type}, expected Polygon",
            )
        if not p.is_valid:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"unkinkPolygon output[{idx}] is OGC-invalid: {explain_validity(p)}",
                rationale="Every output polygon from unkinkPolygon must be simple and OGC-valid.",
            )
        out_polys.append(p)

    orig = to_shapely(payload["geom"])
    out_union = unary_union(out_polys) if out_polys else Polygon()
    sum_area = sum(float(p.area) for p in out_polys)
    union_area = float(out_union.area)

    # Check output polygons do not overlap each other
    if sum_area > 0 and abs(sum_area - union_area) / sum_area > 1e-8:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"unkinkPolygon output polygons overlap: sum_area={sum_area:.6g} "
                f"!= union_area={union_area:.6g}"
            ),
            metrics={"sum_area": sum_area, "union_area": union_area},
        )

    in_poly_rings = _extract_polygon_rings_list(payload["geom"])

    if orig.is_valid:
        orig_comps = _iter_polygon_components(orig)
        orig_union = orig if isinstance(orig, (Polygon, MultiPolygon)) else (unary_union(orig_comps) if orig_comps else Polygon())
        orig_area = float(orig_union.area)
        sym = float(orig_union.symmetric_difference(out_union).area)
        rel = sym / orig_area if orig_area > 0.0 else (0.0 if sym == 0.0 else 1.0)
        if rel > 1e-10:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"unkinkPolygon altered already-valid polygon: rel_sym_diff={rel:.3e}",
                metrics={"orig_area": orig_area, "out_area": union_area, "rel_sym_diff": rel},
            )
        for c_idx, comp in enumerate(orig_comps):
            comp_area = float(comp.area)
            covered = float(comp.intersection(out_union).area)
            if covered < comp_area * (1.0 - 1e-8):
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=(
                        f"unkinkPolygon dropped or corrupted valid component[{c_idx}]: "
                        f"covered={covered:.3e} < expected={comp_area:.3e}"
                    ),
                    metrics={
                        "component_index": c_idx,
                        "component_area": comp_area,
                        "covered_area": covered,
                        "rel_sym_diff": rel,
                    },
                    rationale="Every positive-area polygon component of a valid input must be preserved without loss.",
                )
        for o_idx, out_p in enumerate(out_polys):
            out_p_area = float(out_p.area)
            if out_p_area <= 0.0:
                continue
            covered = float(out_p.intersection(orig_union).area)
            if covered < out_p_area * (1.0 - 1e-8):
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=(
                        f"unkinkPolygon fabricated spurious output[{o_idx}] on valid polygon: "
                        f"overlap={covered:.3e} < area={out_p_area:.3e}"
                    ),
                    metrics={
                        "output_index": o_idx,
                        "output_area": out_p_area,
                        "overlap_area": covered,
                        "rel_sym_diff": rel,
                    },
                    rationale="Every positive-area output polygon must correspond to the valid input geometry.",
                )
        exp_holes = count_interior_rings(orig)
        out_holes = count_interior_rings(out_union)
        if out_holes != exp_holes:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"unkinkPolygon altered hole count on valid polygon: out={out_holes}, orig={exp_holes}",
                metrics={"orig_holes": exp_holes, "out_holes": out_holes},
            )
        # Verify no unsolicited winding reversals on already-valid polygon(s)
        if len(in_poly_rings) == 1 and len(feats) == 1:
            winding_err = _check_valid_unkink_winding(in_poly_rings[0], feats[0])
            if winding_err:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=f"unkinkPolygon silently reversed winding on valid polygon: {winding_err}",
                    rationale="unkinkPolygon must not perform unsolicited winding reversals on already-valid polygons.",
                )
        elif len(in_poly_rings) == len(feats) and len(feats) > 1:
            in_shps = [to_shapely({"type": "Polygon", "coordinates": r}) for r in in_poly_rings]
            used: set[int] = set()
            for f_idx, (feat, out_p) in enumerate(zip(feats, out_polys)):
                best_j = max(
                    (j for j in range(len(in_shps)) if j not in used),
                    key=lambda j: float(in_shps[j].intersection(out_p).area),
                )
                used.add(best_j)
                winding_err = _check_valid_unkink_winding(in_poly_rings[best_j], feat)
                if winding_err:
                    return EvalResult(
                        verdict=Verdict.SUSPECTED_TURF_BUG,
                        summary=f"unkinkPolygon output[{f_idx}] reversed winding on valid polygon: {winding_err}",
                        rationale="unkinkPolygon must not perform unsolicited winding reversals on already-valid polygons.",
                    )
        else:
            winding_err = check_rfc7946_winding(turf_res.result)
            if winding_err:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=f"unkinkPolygon violated RFC 7946 winding on valid polygon: {winding_err}",
                    rationale="Output polygons must satisfy RFC 7946 §3.1.6 winding.",
                )
        return EvalResult(Verdict.PASS, "Match", metrics={"out_count": len(out_polys), "out_area": union_area})

    # For self-intersecting inputs: compute exact per-polygon noded faces classified by winding number
    # so dropping a 50% lobe OR dropping a hole inside a bowtie lobe is caught strictly.
    eo_faces: list[Polygon] = []
    nz_faces: list[Polygon] = []
    has_any_holes = any(len(pr) > 1 for pr in in_poly_rings)
    for poly_rings in in_poly_rings:
        seg_lines = [
            LineString([r[i], r[i + 1]])
            for r in poly_rings
            for i in range(len(r) - 1)
            if r[i] != r[i + 1]
        ]
        if not seg_lines:
            continue
        noded = unary_union(seg_lines)
        for face in polygonize(noded):
            pt = face.representative_point()
            w_total = sum(_ring_winding_number(float(pt.x), float(pt.y), r) for r in poly_rings)
            if (w_total % 2) != 0:
                eo_faces.append(face)
            if w_total != 0:
                nz_faces.append(face)

    expected_eo = unary_union(eo_faces) if eo_faces else Polygon()
    expected_nz = unary_union(nz_faces) if nz_faces else Polygon()
    candidates = [expected_eo] if has_any_holes else [expected_eo, expected_nz]

    best_exp = candidates[0]
    best_rel = float("inf")
    best_sym = float("inf")
    for cand in candidates:
        cand_area = float(cand.area)
        sym = float(cand.symmetric_difference(out_union).area)
        denom = max(cand_area, union_area)
        rel = 0.0 if denom == 0.0 else sym / denom
        if rel < best_rel:
            best_rel = rel
            best_sym = sym
            best_exp = cand

    exp_area = float(best_exp.area)
    if not out_polys and exp_area > 0.0:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"unkinkPolygon returned 0 polygons for non-degenerate kinked input (expected_area={exp_area:.3e})",
            metrics={"expected_area": exp_area},
        )

    if best_rel > 1e-8:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"unkinkPolygon decomposition disagrees with noded winding-number faces: "
                f"rel_sym_diff={best_rel:.3e} (union_area={union_area:.6g}, expected_area={exp_area:.6g})"
            ),
            metrics={
                "union_area": union_area,
                "expected_area": exp_area,
                "sym_diff_area": best_sym,
                "rel_sym_diff": best_rel,
            },
            rationale="Simple decomposition of a self-intersecting polygon must match all non-zero/odd winding faces without dropping lobes or holes.",
        )

    exp_comps = _iter_polygon_components(best_exp)
    for c_idx, comp in enumerate(exp_comps):
        comp_area = float(comp.area)
        covered = float(comp.intersection(out_union).area)
        if covered < comp_area * (1.0 - 1e-6):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"unkinkPolygon dropped or corrupted expected lobe[{c_idx}]: "
                    f"covered={covered:.3e} < expected={comp_area:.3e} (rel_sym_diff={best_rel:.3e})"
                ),
                metrics={
                    "component_index": c_idx,
                    "component_area": comp_area,
                    "covered_area": covered,
                    "expected_components": len(exp_comps),
                    "out_count": len(out_polys),
                    "rel_sym_diff": best_rel,
                },
                rationale="Every positive-area noded winding-number lobe must be preserved in unkinkPolygon output.",
            )
    for o_idx, out_p in enumerate(out_polys):
        out_p_area = float(out_p.area)
        if out_p_area <= 0.0:
            continue
        covered = float(out_p.intersection(best_exp).area)
        if covered < out_p_area * (1.0 - 1e-6):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"unkinkPolygon fabricated spurious output[{o_idx}]: "
                    f"overlap={covered:.3e} < area={out_p_area:.3e} (rel_sym_diff={best_rel:.3e})"
                ),
                metrics={
                    "output_index": o_idx,
                    "output_area": out_p_area,
                    "overlap_area": covered,
                    "rel_sym_diff": best_rel,
                },
                rationale="Every positive-area output polygon must correspond to an expected noded winding-number face.",
            )

    exp_holes = count_interior_rings(best_exp)
    out_holes = count_interior_rings(out_union)
    if out_holes != exp_holes:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"unkinkPolygon interior ring (hole) count mismatch on kinked input: "
                f"out={out_holes}, expected={exp_holes} (rel_sym_diff={best_rel:.3e})"
            ),
            metrics={"out_holes": out_holes, "expected_holes": exp_holes, "rel_sym_diff": best_rel},
            rationale="unkinkPolygon must preserve holes inside decomposed simple lobes.",
        )

    # Check hole and outer ring winding on decomposed kinked lobes:
    # - Any CCW hole violates RFC 7946 §3.1.6 -> BUG.
    # - CW outer ring on a face whose input winding was CCW (+1) violates both RFC 7946 and traversal -> BUG.
    # - CW outer ring on a face whose input winding was CW (-1) matches simplepolygon snapshots -> EXPECTED_MODEL_DIFF.
    cw_lobe_indices: list[int] = []
    for idx, (feat, out_p) in enumerate(zip(feats, out_polys)):
        g_feat = unwrap_geometry(feat)
        if g_feat is None or g_feat.get("type") != "Polygon":
            continue
        rings = g_feat.get("coordinates", [])
        if not rings:
            continue
        for h_idx, hole in enumerate(rings[1:]):
            if _ring_winding_sign(hole) > 0:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=(
                        f"unkinkPolygon output[{idx}] hole[{h_idx}] is CCW "
                        f"(violates RFC 7946 §3.1.6 CW hole)"
                    ),
                    rationale="Interior hole rings on decomposed kinked polygons must be CW per RFC 7946 §3.1.6.",
                )
        if _ring_winding_sign(rings[0]) < 0:
            pt = out_p.representative_point()
            w_in = sum(
                _ring_winding_number(float(pt.x), float(pt.y), r)
                for poly_rings in in_poly_rings
                for r in poly_rings
            )
            if w_in > 0:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=(
                        f"unkinkPolygon output[{idx}] outer ring is CW on a CCW input lobe "
                        f"(violates both RFC 7946 §3.1.6 and input lobe winding)"
                    ),
                    metrics={"out_count": len(out_polys), "union_area": union_area, "expected_area": exp_area},
                    rationale="CCW lobe must not flip to CW during unkink decomposition.",
                )
            cw_lobe_indices.append(idx)

    if cw_lobe_indices:
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                f"Valid simple decomposition; {len(cw_lobe_indices)} lobe(s) retain CW input winding "
                f"(simplepolygon convention vs RFC 7946 §3.1.6 CCW outer)"
            ),
            metrics={
                "out_count": len(out_polys),
                "union_area": union_area,
                "expected_area": exp_area,
                "cw_lobes": cw_lobe_indices,
            },
            rationale="simplepolygon preserves negative-winding lobe traversal direction (locked in unkink-polygon snapshots).",
        )

    return EvalResult(
        verdict=Verdict.PASS,
        summary="Valid simple decomposition",
        metrics={"out_count": len(out_polys), "union_area": union_area, "expected_area": exp_area},
    )


# ---------------------------------------------------------------------------
# 6. cleanCoords Oracle
# ---------------------------------------------------------------------------


def _has_consecutive_duplicates(geojson: Any) -> bool:
    if not isinstance(geojson, dict):
        return False
    t = geojson.get("type")
    if t == "FeatureCollection":
        return any(_has_consecutive_duplicates(f) for f in geojson.get("features", []))
    if t == "Feature":
        return _has_consecutive_duplicates(geojson.get("geometry"))
    if t == "GeometryCollection":
        return any(_has_consecutive_duplicates(g) for g in geojson.get("geometries", []))

    coords = geojson.get("coordinates")

    def check_seq(seq: list[list[float]]) -> bool:
        if len(seq) <= 2:
            return False
        return any(seq[i][0] == seq[i + 1][0] and seq[i][1] == seq[i + 1][1] for i in range(len(seq) - 1))

    if t == "LineString":
        return check_seq(coords)
    if t in ("MultiLineString", "Polygon"):
        return any(check_seq(r) for r in coords)
    if t == "MultiPolygon":
        return any(check_seq(r) for poly in coords for r in poly)
    return False


def _shift_poly_rings_x(rings: list[list[list[float]]], dx: float) -> list[list[list[float]]]:
    if dx == 0.0:
        return rings
    return [[[float(p[0]) + dx, float(p[1]), *p[2:]] for p in r] for r in rings]


def _unwrap_clean_coords_polygons(
    orig_g: dict[str, Any], out_g: dict[str, Any]
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Continuously unwrap non-polar antimeridian/extended-lon polygons only when raw planar is invalid and unwrapped is valid."""
    orig_needs = (
        (_ring_max_lon_jump(orig_g) > 180.0 or _geom_has_extended_lon(orig_g))
        and not _geom_has_polar_ring(orig_g)
    )
    if not orig_needs:
        return orig_g, out_g
    try:
        raw_valid = bool(to_shapely(orig_g).is_valid)
    except Exception:
        raw_valid = False
    if raw_valid:
        return orig_g, out_g
    orig_u = _unwrap_geom_continuous(orig_g)
    try:
        unwrapped_valid = bool(to_shapely(orig_u).is_valid)
    except Exception:
        unwrapped_valid = False
    if not unwrapped_valid:
        return orig_g, out_g
    out_needs = (
        (_ring_max_lon_jump(out_g) > 180.0 or _geom_has_extended_lon(out_g))
        and not _geom_has_polar_ring(out_g)
    )
    if not out_needs:
        return orig_u, out_g
    out_u = _unwrap_geom_continuous(out_g)
    gtype = orig_u.get("type")
    if gtype == "Polygon" and out_u.get("type") == "Polygon":
        o_rings = orig_u.get("coordinates", [])
        n_rings = out_u.get("coordinates", [])
        if o_rings and o_rings[0] and n_rings and n_rings[0]:
            o_lons = [float(p[0]) for p in o_rings[0]]
            n_lons = [float(p[0]) for p in n_rings[0]]
            o_mid = 0.5 * (min(o_lons) + max(o_lons))
            n_mid = 0.5 * (min(n_lons) + max(n_lons))
            shift = 360.0 * round((o_mid - n_mid) / 360.0)
            if shift != 0.0:
                out_u = {"type": "Polygon", "coordinates": _shift_poly_rings_x(n_rings, shift)}
    elif gtype == "MultiPolygon" and out_u.get("type") == "MultiPolygon":
        o_polys = orig_u.get("coordinates", [])
        n_polys = out_u.get("coordinates", [])
        if len(o_polys) == len(n_polys):
            aligned_polys: list[list[list[list[float]]]] = []
            for op, np_ in zip(o_polys, n_polys):
                if op and op[0] and np_ and np_[0]:
                    o_lons = [float(p[0]) for p in op[0]]
                    n_lons = [float(p[0]) for p in np_[0]]
                    o_mid = 0.5 * (min(o_lons) + max(o_lons))
                    n_mid = 0.5 * (min(n_lons) + max(n_lons))
                    shift = 360.0 * round((o_mid - n_mid) / 360.0)
                    aligned_polys.append(_shift_poly_rings_x(np_, shift))
                else:
                    aligned_polys.append(np_)
            out_u = {"type": "MultiPolygon", "coordinates": aligned_polys}
    return orig_u, out_u


def _check_clean_coords_invalid_polygon_rings(
    orig_g: dict[str, Any], out_g: dict[str, Any]
) -> EvalResult | None:
    """Verify ring count, 1D boundary locus, signed area, and winding on OGC-invalid polygons."""
    gtype = orig_g.get("type")
    orig_polys = [orig_g.get("coordinates", [])] if gtype == "Polygon" else list(orig_g.get("coordinates", []))
    out_polys = [out_g.get("coordinates", [])] if gtype == "Polygon" else list(out_g.get("coordinates", []))
    if len(orig_polys) != len(out_polys):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"cleanCoords changed MultiPolygon member count: {len(orig_polys)} -> {len(out_polys)}",
            rationale="cleanCoords must preserve all polygon components even on OGC-invalid inputs.",
        )
    for p_idx, (o_rings, n_rings) in enumerate(zip(orig_polys, out_polys)):
        prefix = f"MultiPolygon[{p_idx}]" if gtype == "MultiPolygon" else "Polygon"
        if len(o_rings) != len(n_rings):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"cleanCoords altered {prefix} ring/hole count: {len(o_rings)} -> {len(n_rings)}",
                metrics={"orig_rings": len(o_rings), "out_rings": len(n_rings)},
                rationale="cleanCoords only removes redundant collinear/duplicate vertices and must never drop or add rings.",
            )
        for r_idx, (o_ring, n_ring) in enumerate(zip(o_rings, n_rings)):
            lr_o = LineString([(float(p[0]), float(p[1])) for p in o_ring])
            lr_n = LineString([(float(p[0]), float(p[1])) for p in n_ring])
            span_r = max(float(lr_o.length), _geometry_span(lr_o))
            tol_r = 1e-9 * span_r if span_r > 0.0 else 0.0
            hd_r = float(lr_o.hausdorff_distance(lr_n))
            len_diff_r = abs(float(lr_o.length) - float(lr_n.length))
            if hd_r > tol_r or len_diff_r > tol_r:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=(
                        f"cleanCoords altered {prefix}.ring[{r_idx}] geometry: "
                        f"hausdorff={hd_r:.3e}, len_diff={len_diff_r:.3e} (tol={tol_r:.3e})"
                    ),
                    metrics={"hausdorff": hd_r, "len_diff": len_diff_r, "tol": tol_r},
                    rationale="cleanCoords must only remove redundant collinear/duplicate vertices.",
                )
            a_o = _signed_ring_area_2d(o_ring)
            a_n = _signed_ring_area_2d(n_ring)
            area_scale = max(abs(a_o), span_r * span_r)
            area_tol = 1e-8 * area_scale if area_scale > 0.0 else 0.0
            if abs(a_o - a_n) > area_tol:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=(
                        f"cleanCoords altered {prefix}.ring[{r_idx}] signed area: "
                        f"orig={a_o:.6g}, cleaned={a_n:.6g}"
                    ),
                    metrics={"orig_signed_area": a_o, "clean_signed_area": a_n},
                    rationale="Removing redundant collinear vertices must preserve exact ring signed area and winding.",
                )
    winding_err = check_winding_preserved(orig_g, out_g)
    if winding_err:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"cleanCoords silently reversed ring winding: {winding_err}",
            rationale="cleanCoords must preserve ring winding orientation.",
        )
    return None


def _clean_coords_orig_is_valid(geojson: Any) -> bool:
    if not isinstance(geojson, dict):
        return False
    t = geojson.get("type")
    if t == "FeatureCollection":
        return all(_clean_coords_orig_is_valid(f) for f in geojson.get("features", []))
    if t == "Feature":
        inner = geojson.get("geometry")
        return True if inner is None else _clean_coords_orig_is_valid(inner)
    if t == "GeometryCollection":
        return all(_clean_coords_orig_is_valid(g) for g in geojson.get("geometries", []))
    try:
        if bool(to_shapely(geojson).is_valid):
            return True
    except Exception:
        pass
    if t in ("Polygon", "MultiPolygon"):
        if (
            (_ring_max_lon_jump(geojson) > 180.0 or _geom_has_extended_lon(geojson))
            and not _geom_has_polar_ring(geojson)
        ):
            try:
                return bool(to_shapely(_unwrap_geom_continuous(geojson)).is_valid)
            except Exception:
                return False
    return False


def _evaluate_clean_coords_pair(orig_geojson: Any, out_geojson: Any) -> EvalResult:
    if isinstance(orig_geojson, dict) and orig_geojson.get("type") == "FeatureCollection":
        if not isinstance(out_geojson, dict) or out_geojson.get("type") != "FeatureCollection":
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"cleanCoords changed FeatureCollection to {out_geojson.get('type') if isinstance(out_geojson, dict) else type(out_geojson).__name__}",
            )
        orig_feats = orig_geojson.get("features", [])
        out_feats = out_geojson.get("features", [])
        if len(orig_feats) != len(out_feats):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"cleanCoords changed FeatureCollection feature count {len(orig_feats)} -> {len(out_feats)}",
            )
        for idx, (of, nf) in enumerate(zip(orig_feats, out_feats)):
            sub_ev = _evaluate_clean_coords_pair(of, nf)
            if sub_ev.verdict != Verdict.PASS:
                return EvalResult(
                    verdict=sub_ev.verdict,
                    summary=f"FeatureCollection[{idx}]: {sub_ev.summary}",
                    turf_summary=sub_ev.turf_summary,
                    oracle_summary=sub_ev.oracle_summary,
                    metrics=sub_ev.metrics,
                    rationale=sub_ev.rationale,
                )
        return EvalResult(Verdict.PASS, "Match")

    if isinstance(orig_geojson, dict) and orig_geojson.get("type") == "Feature":
        orig_inner = orig_geojson.get("geometry")
        out_inner = (
            out_geojson.get("geometry")
            if isinstance(out_geojson, dict) and out_geojson.get("type") == "Feature"
            else out_geojson
        )
        if orig_inner is None:
            if out_inner is not None:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary="cleanCoords altered null Feature geometry to non-null",
                )
            return EvalResult(Verdict.PASS, "Match")
        if out_inner is None:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary="cleanCoords turned non-null geometry into null",
            )
        return _evaluate_clean_coords_pair(orig_inner, out_inner)

    if isinstance(orig_geojson, dict) and orig_geojson.get("type") == "GeometryCollection":
        out_g = unwrap_geometry(out_geojson)
        if out_g is None or out_g.get("type") != "GeometryCollection":
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"cleanCoords changed GeometryCollection to {out_g.get('type') if isinstance(out_g, dict) else out_g!r}",
            )
        orig_geoms = orig_geojson.get("geometries", [])
        out_geoms = out_g.get("geometries", [])
        if len(orig_geoms) != len(out_geoms):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"cleanCoords changed GeometryCollection member count {len(orig_geoms)} -> {len(out_geoms)}",
            )
        for idx, (og, ng) in enumerate(zip(orig_geoms, out_geoms)):
            sub_ev = _evaluate_clean_coords_pair(og, ng)
            if sub_ev.verdict != Verdict.PASS:
                return EvalResult(
                    verdict=sub_ev.verdict,
                    summary=f"GeometryCollection[{idx}]: {sub_ev.summary}",
                    turf_summary=sub_ev.turf_summary,
                    oracle_summary=sub_ev.oracle_summary,
                    metrics=sub_ev.metrics,
                    rationale=sub_ev.rationale,
                )
        return EvalResult(Verdict.PASS, "Match")

    orig = to_shapely(orig_geojson)
    cleaned = to_shapely(out_geojson)
    if cleaned.geom_type != orig.geom_type:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"cleanCoords changed geometry type {orig.geom_type} -> {cleaned.geom_type}",
        )

    if isinstance(orig, (Polygon, MultiPolygon)):
        orig_g = unwrap_geometry(orig_geojson)
        out_g = unwrap_geometry(out_geojson)
        assert orig_g is not None and out_g is not None
        orig_eff_g, out_eff_g = _unwrap_clean_coords_polygons(orig_g, out_g)
        orig_eff = to_shapely(orig_eff_g)
        cleaned_eff = to_shapely(out_eff_g)
        if orig_eff.is_valid and not cleaned_eff.is_valid:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"cleanCoords broke polygon validity: {explain_validity(cleaned_eff)}",
            )
        if orig_eff.is_valid:
            orig_area = float(orig_eff.area)
            clean_area = float(cleaned_eff.area)
            sym = float(orig_eff.symmetric_difference(cleaned_eff).area)
            if orig_area > 0.0:
                rel = sym / orig_area
            elif clean_area > 0.0:
                rel = 1.0
            else:
                rel = 0.0 if sym == 0.0 else 1.0
            if rel > 1e-8:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=f"cleanCoords altered polygon shape: rel_sym_diff={rel:.3e}",
                    metrics={"orig_area": orig_area, "clean_area": clean_area, "rel_sym_diff": rel},
                )
            exp_holes = count_interior_rings(orig_eff)
            clean_holes = count_interior_rings(cleaned_eff)
            if clean_holes != exp_holes:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=f"cleanCoords altered polygon hole count: cleaned={clean_holes}, orig={exp_holes}",
                    metrics={"orig_holes": exp_holes, "clean_holes": clean_holes},
                )
            winding_err = check_winding_preserved(orig_eff_g, out_eff_g)
            if winding_err:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=f"cleanCoords silently reversed ring winding: {winding_err}",
                    rationale="cleanCoords must preserve ring winding orientation.",
                )
        else:
            invalid_ring_ev = _check_clean_coords_invalid_polygon_rings(orig_eff_g, out_eff_g)
            if invalid_ring_ev is not None:
                return invalid_ring_ev
    elif isinstance(orig, (LineString, MultiLineString)):
        hd = float(orig.hausdorff_distance(cleaned))
        span = max(float(orig.length), _geometry_span(orig))
        len_diff = abs(float(orig.length) - float(cleaned.length))
        tol = 1e-9 * span if span > 0.0 else 0.0
        if hd > tol or len_diff > tol:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"cleanCoords altered line geometry: hausdorff={hd:.3e}, "
                    f"len_diff={len_diff:.3e} (tol={tol:.3e})"
                ),
                turf_summary=unwrap_geometry(out_geojson),
                oracle_summary=unwrap_geometry(orig_geojson),
                metrics={"hausdorff": hd, "len_diff": len_diff},
                rationale="cleanCoords must only remove redundant collinear/duplicate points while preserving exact geometry.",
            )
    elif isinstance(orig, MultiPoint):
        if not orig.equals(cleaned):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary="cleanCoords altered MultiPoint set",
            )
    elif isinstance(orig, Point):
        if not orig.equals(cleaned):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary="cleanCoords altered Point coordinates",
            )

    if _has_consecutive_duplicates(out_geojson):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary="cleanCoords left consecutive duplicate vertices in output",
            turf_summary=unwrap_geometry(out_geojson),
        )

    return EvalResult(Verdict.PASS, "Match")


def evaluate_clean_coords(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    orig_geojson = payload["geom"]
    orig_valid = _clean_coords_orig_is_valid(orig_geojson)

    if not turf_res.ok:
        verdict = Verdict.SUSPECTED_TURF_BUG if orig_valid else Verdict.INVALID_INPUT_DIFF
        return EvalResult(
            verdict=verdict,
            summary=f"Turf cleanCoords threw {turf_res.error_type}: {turf_res.error}",
        )

    struct_errs = validate_geojson_structure(turf_res.result)
    if struct_errs:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf cleanCoords produced invalid GeoJSON: {struct_errs[0]}",
            metrics={"struct_errors": struct_errs},
        )

    return _evaluate_clean_coords_pair(orig_geojson, turf_res.result)


# ---------------------------------------------------------------------------
# 7. pointToLineDistance & 8. pointToPolygonDistance Oracles
# ---------------------------------------------------------------------------


def _rhumb_distance_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Exact spherical rhumb-line distance (earthRadius = 6371008.8m) with pole safeguards."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = phi2 - phi1
    if abs(lat1) >= 90.0 or abs(lat2) >= 90.0:
        # Shortest rhumb line to/from either pole is a meridian (q -> 0 as |dpsi| -> inf)
        return abs(dphi) * TURF_EARTH_RADIUS_M
    dlon = lon2 - lon1
    if abs(dlon) > 180.0:
        dlon = ((dlon + 180.0) % 360.0) - 180.0
    dlam = math.radians(dlon)
    dpsi = math.log(
        math.tan(phi2 / 2.0 + math.pi / 4.0) / math.tan(phi1 / 2.0 + math.pi / 4.0)
    )
    q = dphi / dpsi if abs(dpsi) > 1e-12 else math.cos(phi1)
    return math.hypot(dphi, q * dlam) * TURF_EARTH_RADIUS_M


def _point_to_geodesic_segment_min_m(
    geod: Geodesic,
    plon: float,
    plat: float,
    alon: float,
    alat: float,
    blon: float,
    blat: float,
) -> float:
    """Exact minimum geodesic distance (meters) from point P to geodesic arc AB via golden-section search."""
    line = geod.InverseLine(alat, alon, blat, blon)
    s13 = float(line.s13)
    if s13 < 1e-9:
        return float(geod.Inverse(plat, plon, alat, alon)["s12"])

    def dist_at(s: float) -> float:
        pos = line.Position(s, Geodesic.LATITUDE | Geodesic.LONGITUDE)
        return float(geod.Inverse(plat, plon, pos["lat2"], pos["lon2"])["s12"])

    # Unimodal on short/medium arcs; probe endpoints + 4 interior samples to guard long arcs
    best = min(dist_at(0.0), dist_at(s13))
    n_grid = 4
    best_idx = 0
    best_grid_val = float("inf")
    for k in range(n_grid + 1):
        sk = s13 * k / n_grid
        dk = dist_at(sk)
        if dk < best_grid_val:
            best_grid_val = dk
            best_idx = k
    lo = s13 * max(0, best_idx - 1) / n_grid
    hi = s13 * min(n_grid, best_idx + 1) / n_grid

    c = hi - GOLDEN_RATIO_INV * (hi - lo)
    d = lo + GOLDEN_RATIO_INV * (hi - lo)
    fc = dist_at(c)
    fd = dist_at(d)
    for _ in range(72):
        if hi - lo <= 1e-9:
            break
        if fc < fd:
            hi = d
            d = c
            fd = fc
            c = hi - GOLDEN_RATIO_INV * (hi - lo)
            fc = dist_at(c)
        else:
            lo = c
            c = d
            fc = fd
            d = lo + GOLDEN_RATIO_INV * (hi - lo)
            fd = dist_at(d)
    return min(best, fc, fd, dist_at((lo + hi) / 2.0))


def _min_distance_sphere_and_wgs84_m(
    plon: float,
    plat: float,
    rings: list[list[list[float]]],
) -> tuple[float, float]:
    """Compute (min_sphere_m, min_wgs84_m) while pruning distant segments for WGS84."""
    seg_dists: list[tuple[float, list[float], list[float]]] = []
    best_sphere = float("inf")
    for ring in rings:
        for i in range(len(ring) - 1):
            a, b = ring[i], ring[i + 1]
            d = _point_to_geodesic_segment_min_m(
                GEO_SPHERE, plon, plat, float(a[0]), float(a[1]), float(b[0]), float(b[1])
            )
            seg_dists.append((d, a, b))
            if d < best_sphere:
                best_sphere = d

    # Only segments within 2% of best_sphere can possibly be closest on WGS84 (max flattening diff < 0.6%)
    cutoff = best_sphere * 1.02 + 10.0
    best_wgs84 = float("inf")
    for d_sp, a, b in seg_dists:
        if d_sp <= cutoff:
            dw = _point_to_geodesic_segment_min_m(
                GEO_WGS84, plon, plat, float(a[0]), float(a[1]), float(b[0]), float(b[1])
            )
            if dw < best_wgs84:
                best_wgs84 = dw
    return best_sphere, best_wgs84


def _min_planar_endpoint_rhumb_m(
    plon: float, plat: float, rings: list[list[list[float]]]
) -> float:
    best = float("inf")
    for ring in rings:
        for pos in ring:
            d = _rhumb_distance_m(plon, plat, float(pos[0]), float(pos[1]))
            if d < best:
                best = d
    return best


def _point_to_planar_segment_rhumb_min_m(
    plon: float,
    plat: float,
    alon: float,
    alat: float,
    blon: float,
    blat: float,
) -> float:
    """Exact minimum rhumb distance (meters) from P to any point A + t*(B - A), t in [0, 1]."""
    if alon == blon and alat == blat:
        return _rhumb_distance_m(plon, plat, alon, alat)

    def dist_at(t: float) -> float:
        return _rhumb_distance_m(plon, plat, alon + t * (blon - alon), alat + t * (blat - alat))

    best = min(dist_at(0.0), dist_at(1.0))
    # Partition into <= 45 deg longitude subintervals and search each one so
    # multi-basin segments (e.g. [-180, 180] with wrapped dlam) never miss the global minimum.
    n_grid = max(8, int(math.ceil(abs(blon - alon) / 45.0)))
    for k in range(n_grid):
        lo = k / n_grid
        hi = (k + 1) / n_grid
        c = hi - GOLDEN_RATIO_INV * (hi - lo)
        d = lo + GOLDEN_RATIO_INV * (hi - lo)
        fc = dist_at(c)
        fd = dist_at(d)
        for _ in range(72):
            if hi - lo <= 1e-15:
                break
            if fc < fd:
                hi = d
                d = c
                fd = fc
                c = hi - GOLDEN_RATIO_INV * (hi - lo)
                fc = dist_at(c)
            else:
                lo = c
                c = d
                fc = fd
                d = lo + GOLDEN_RATIO_INV * (hi - lo)
                fd = dist_at(d)
        sub_min = min(fc, fd, dist_at(0.5 * (lo + hi)))
        if sub_min < best:
            best = sub_min
    return best


def _planar_segment_projection_rhumb_m(
    plon: float,
    plat: float,
    alon: float,
    alat: float,
    blon: float,
    blat: float,
    cos_scale: bool = False,
) -> float:
    """Rhumb distance to planar orthogonal projection onto segment AB (unscaled or cos(lat)-scaled)."""
    scale_x = math.cos(math.radians(0.5 * (alat + blat))) if cos_scale else 1.0
    vx = (blon - alon) * scale_x
    vy = blat - alat
    wx = (plon - alon) * scale_x
    wy = plat - alat
    c1 = wx * vx + wy * vy
    if c1 <= 0.0:
        return _rhumb_distance_m(plon, plat, alon, alat)
    c2 = vx * vx + vy * vy
    if c2 <= c1:
        return _rhumb_distance_m(plon, plat, blon, blat)
    t = c1 / c2
    return _rhumb_distance_m(plon, plat, alon + t * (blon - alon), alat + t * (blat - alat))


def _planar_rhumb_bounds_m(
    plon: float,
    plat: float,
    rings: list[list[list[float]]],
    wrap_per_ring: bool = False,
) -> tuple[float, float, float, float]:
    """Return (min_planar_rhumb_m, min_coslat_m, min_unscaled_m, min_endpoint_rhumb_m)."""
    min_ep = float("inf")
    min_rhumb = float("inf")
    min_unscaled = float("inf")
    min_coslat = float("inf")
    for ring in rings:
        if not ring:
            continue
        if wrap_per_ring:
            xs = [float(pos[0]) for pos in ring]
            mid_lon = 0.5 * (min(xs) + max(xs))
            shift = math.ceil((mid_lon - plon) / 360.0 - 0.5)
            r_plon = plon + 360.0 * shift if shift != 0 else plon
        else:
            r_plon = plon
        for pos in ring:
            d_ep = _rhumb_distance_m(r_plon, plat, float(pos[0]), float(pos[1]))
            if d_ep < min_ep:
                min_ep = d_ep
        for i in range(len(ring) - 1):
            a, b = ring[i], ring[i + 1]
            alon, alat = float(a[0]), float(a[1])
            blon, blat = float(b[0]), float(b[1])
            d_min = _point_to_planar_segment_rhumb_min_m(r_plon, plat, alon, alat, blon, blat)
            d_unsc = _planar_segment_projection_rhumb_m(
                r_plon, plat, alon, alat, blon, blat, cos_scale=False
            )
            if d_unsc < min_unscaled:
                min_unscaled = d_unsc
            d_cos = _planar_segment_projection_rhumb_m(
                r_plon, plat, alon, alat, blon, blat, cos_scale=True
            )
            if d_cos < min_coslat:
                min_coslat = d_cos
            d_min = min(d_min, d_unsc, d_cos)
            if d_min < min_rhumb:
                min_rhumb = d_min
    if math.isinf(min_rhumb):
        return min_ep, min_ep, min_ep, min_ep
    return min_rhumb, min_coslat, min_unscaled, min_ep


def _matches_discrete_planar_model(
    dist_m: float,
    min_planar_rhumb_m: float,
    min_coslat_m: float,
    min_unscaled_m: float,
) -> bool:
    """Return True iff dist_m matches one of the discrete planar/rhumb models within 1e-6."""
    return any(
        abs(dist_m - ref) <= max(1e-6, 1e-6 * ref)
        for ref in (min_planar_rhumb_m, min_coslat_m, min_unscaled_m)
    )


def _extract_planar_polygon_rings(
    geom: BaseGeometry,
    plon: float,
    plat: float,
    wrap_per_component: bool = False,
) -> list[list[list[float]]]:
    """Extract reachable exterior/interior rings from a valid Shapely Polygon/MultiPolygon."""
    rings: list[list[list[float]]] = []
    for comp in _iter_polygon_components(geom):
        ext_ring = [[float(c[0]), float(c[1])] for c in comp.exterior.coords]
        if not comp.interiors:
            rings.append(ext_ring)
            continue
        if wrap_per_component:
            c_minx, _, c_maxx, _ = comp.bounds
            shift = math.ceil((0.5 * (c_minx + c_maxx) - plon) / 360.0 - 0.5)
            c_plon = plon + 360.0 * shift if shift != 0 else plon
        else:
            c_plon = plon
        c_pt = Point(c_plon, plat)
        ext_poly = Polygon(comp.exterior)
        if not ext_poly.covers(c_pt):
            rings.append(ext_ring)
            continue
        containing_hole = next(
            (h for h in comp.interiors if Polygon(h).contains(c_pt)),
            None,
        )
        if containing_hole is not None:
            rings.append([[float(c[0]), float(c[1])] for c in containing_hole.coords])
        else:
            rings.append(ext_ring)
            for interior in comp.interiors:
                rings.append([[float(c[0]), float(c[1])] for c in interior.coords])
    return rings


def _unwrap_am_multipolygon_members(poly_geojson: Any) -> list[Polygon]:
    """Unwrap each RFC 7946 §5.2 AM MultiPolygon member without dissolving x=±180 seams."""
    if not isinstance(poly_geojson, dict):
        return []
    geom = unwrap_geometry(poly_geojson)
    if geom is None or geom.get("type") != "MultiPolygon":
        return []
    coords = geom.get("coordinates")
    if not isinstance(coords, list):
        return []
    is_feature = poly_geojson.get("type") == "Feature"
    has_geom_bbox = "bbox" in geom
    members: list[Polygon] = []
    for poly_coords in coords:
        member_geom: dict[str, Any] = {"type": "Polygon", "coordinates": poly_coords}
        if has_geom_bbox:
            member_geom["bbox"] = geom["bbox"]
        member_obj: dict[str, Any] = (
            {**poly_geojson, "geometry": member_geom} if is_feature else member_geom
        )
        m_shp, _ = _to_shapely_am_with_flag(member_obj)
        if isinstance(m_shp, Polygon) and not m_shp.is_empty:
            members.append(m_shp)
    return members


def evaluate_point_to_line_distance(
    payload: dict[str, Any], turf_res: TurfResult
) -> EvalResult:
    plon, plat = float(payload["point"]["coordinates"][0]), float(payload["point"]["coordinates"][1])
    coords = payload["line"]["coordinates"]
    method = str(payload.get("method", "geodesic"))

    if not turf_res.ok:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf pointToLineDistance({method}) threw {turf_res.error_type}: {turf_res.error}",
        )

    val = turf_res.result
    if not isinstance(val, (int, float)) or has_non_finite(val) or val < 0.0:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf pointToLineDistance({method}) returned invalid number: {val!r}",
        )

    units = str(payload.get("units", "kilometers"))
    turf_m = units_to_meters(float(val), units)
    sphere_m, wgs84_m = _min_distance_sphere_and_wgs84_m(plon, plat, [coords])
    min_ep_rhumb_m = _min_planar_endpoint_rhumb_m(plon, plat, [coords])

    metrics = {
        "method": method,
        "turf_m": turf_m,
        "sphere_m": sphere_m,
        "wgs84_m": wgs84_m,
        "min_endpoint_rhumb_m": min_ep_rhumb_m,
    }

    if method == "planar":
        min_planar_rhumb_m, min_coslat_m, min_unscaled_m, min_ep_rhumb_m = (
            _planar_rhumb_bounds_m(plon, plat, [coords])
        )
        metrics["min_planar_rhumb_m"] = min_planar_rhumb_m
        metrics["planar_upper_m"] = min_coslat_m
        metrics["planar_coslat_m"] = min_coslat_m
        metrics["planar_unscaled_m"] = min_unscaled_m
        # Fundamental metric axiom: point-to-segment distance MUST NOT exceed distance to segment endpoints!
        if turf_m > min_ep_rhumb_m * (1.0 + 1e-6) + 1e-6:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"pointToLineDistance(planar) exceeds distance to segment endpoint! "
                    f"turf={turf_m:.2f}m > min_endpoint_rhumb={min_ep_rhumb_m:.2f}m"
                ),
                turf_summary=turf_m,
                oracle_summary={"min_endpoint_rhumb_m": min_ep_rhumb_m, "sphere_m": sphere_m},
                metrics=metrics,
                rationale=(
                    "method='planar' projects orthogonally in raw (lon,lat) degrees then measures rhumbDistance; "
                    "at high latitude longitude foreshortening makes the projected foot farther than an endpoint."
                ),
            )
        # Exact lower bound: no point on any planar segment can be closer than min_planar_rhumb_m!
        if turf_m < min_planar_rhumb_m * (1.0 - 1e-6) - 1e-6:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"pointToLineDistance(planar) below exact planar-segment rhumb lower bound! "
                    f"turf={turf_m:.2f}m < min_planar_rhumb={min_planar_rhumb_m:.2f}m"
                ),
                turf_summary=turf_m,
                oracle_summary={"min_planar_rhumb_m": min_planar_rhumb_m, "sphere_m": sphere_m},
                metrics=metrics,
                rationale="No projected point A + t*(B - A) on any segment can be closer than the minimum rhumb distance.",
            )
        # Require match against one of the discrete planar/rhumb models rather than any value in the continuous band
        if not _matches_discrete_planar_model(
            turf_m, min_planar_rhumb_m, min_coslat_m, min_unscaled_m
        ):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"pointToLineDistance(planar) does not match any discrete planar/rhumb model! "
                    f"turf={turf_m:.2f}m (min_rhumb={min_planar_rhumb_m:.2f}m, "
                    f"coslat={min_coslat_m:.2f}m, unscaled={min_unscaled_m:.2f}m)"
                ),
                turf_summary=turf_m,
                oracle_summary={
                    "min_planar_rhumb_m": min_planar_rhumb_m,
                    "planar_coslat_m": min_coslat_m,
                    "planar_upper_m": min_coslat_m,
                    "planar_unscaled_m": min_unscaled_m,
                },
                metrics=metrics,
                rationale=(
                    "method='planar' must match exact planar-segment rhumb minimum, cos(lat)-scaled "
                    "planar projection, or Turf's unscaled planar projection (within 1e-6)."
                ),
            )
        diff_vs_sphere = abs(turf_m - sphere_m)
        rel_vs_sphere = (
            diff_vs_sphere / sphere_m
            if sphere_m > 0.0
            else (0.0 if diff_vs_sphere == 0.0 else 1.0)
        )
        if rel_vs_sphere > 0.01 and diff_vs_sphere > max(1e-6, 1e-6 * sphere_m):
            return EvalResult(
                verdict=Verdict.EXPECTED_MODEL_DIFF,
                summary=(
                    f"pointToLineDistance(planar) differs from geodesic sphere by {rel_vs_sphere * 100:.2f}% "
                    f"(turf={turf_m:.1f}m, sphere={sphere_m:.1f}m)"
                ),
                metrics=metrics,
                rationale="method='planar' uses raw lon/lat projection + rhumb distance rather than great-circle cross-track.",
            )
        return EvalResult(Verdict.PASS, "Match", metrics=metrics)

    # method == "geodesic"
    abs_err_sphere = abs(turf_m - sphere_m)
    rel_err_sphere = abs_err_sphere / max(sphere_m, 1.0)
    rel_err_wgs84 = abs(turf_m - wgs84_m) / max(wgs84_m, 1.0)
    metrics["rel_err_sphere"] = rel_err_sphere
    metrics["rel_err_wgs84"] = rel_err_wgs84

    if abs_err_sphere > max(1e-5, sphere_m * 1e-5):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"pointToLineDistance(geodesic) disagrees with exact spherical cross-track: "
                f"turf={turf_m:.2f}m, sphere={sphere_m:.2f}m (rel_err={rel_err_sphere * 100:.3f}%)"
            ),
            turf_summary=turf_m,
            oracle_summary={"sphere_m": sphere_m, "wgs84_m": wgs84_m},
            metrics=metrics,
            rationale="method='geodesic' should compute spherical cross-track distance along the great-circle segment.",
        )

    if wgs84_m > 1.0 and rel_err_wgs84 > 0.001:
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                f"Matches spherical cross-track (err={abs_err_sphere:.2f}m); "
                f"differs from WGS84 ellipsoid by {rel_err_wgs84 * 100:.3f}%"
            ),
            metrics=metrics,
            rationale="Turf geodesic distance uses mean sphere (R=6371008.8m) rather than WGS84 ellipsoid.",
        )

    return EvalResult(Verdict.PASS, "Match", metrics=metrics)


def _wrap_lon_delta_deg(delta: float) -> float:
    if -180.0 <= delta <= 180.0:
        return delta
    wrapped = ((delta + 180.0) % 360.0) - 180.0
    return 180.0 if wrapped == -180.0 and delta > 0.0 else wrapped


def _spherical_ring_angle_sum_at_pole(
    pole_sign: int, ring: list[list[float]]
) -> float | None:
    """Exact ENU angle sum at North (+1) or South (-1) pole; None if ring touches that pole."""
    n = len(ring)
    if n < 4:
        return None
    total = 0.0
    prev_lon = 0.0
    prev_s = 0.0
    prev_c = 0.0
    for i, v in enumerate(ring):
        lon = float(v[0])
        lat = float(v[1])
        colat_deg = 90.0 - pole_sign * lat
        if colat_deg <= 0.0 or colat_deg > 180.0:
            return None
        if colat_deg == 180.0:
            s = 1.0
            c = 0.0
        else:
            half_colat = math.radians(colat_deg * 0.5)
            s = math.sin(half_colat)
            c = math.cos(half_colat)
        if i > 0:
            dlon = math.radians(_wrap_lon_delta_deg(lon - prev_lon))
            cc = prev_c * c
            cross = pole_sign * cc * math.sin(dlon)
            dot = prev_s * s + cc * math.cos(dlon)
            if dot <= 0.0 and abs(cross) <= 1e-12 * (1.0 - dot):
                return None
            total += math.atan2(cross, dot)
        prev_lon = lon
        prev_s = s
        prev_c = c
    return total


def _classify_spherical_ring(
    ring: list[list[float]],
) -> tuple[str, int, float | None, float | None]:
    """Classify a simple spherical ring as ('polar'|'nonpolar'|'rfc7946', interior_pole, sum_n, sum_s)."""
    sum_n = _spherical_ring_angle_sum_at_pole(1, ring)
    sum_s = _spherical_ring_angle_sum_at_pole(-1, ring)
    if sum_n is not None and sum_s is not None:
        diff = sum_n - sum_s
        if abs(diff) > math.pi:
            return ("polar", 1 if diff > 0.0 else -1, sum_n, sum_s)
        return ("nonpolar", 0, sum_n, sum_s)
    if sum_n is not None:
        if abs(sum_n) < math.pi - 1e-12:
            return ("nonpolar", 0, sum_n, None)
        return ("rfc7946", 1 if sum_n > 0.0 else 0, sum_n, None)
    if sum_s is not None:
        if abs(sum_s) < math.pi - 1e-12:
            return ("nonpolar", 0, None, sum_s)
        return ("rfc7946", -1 if sum_s > 0.0 else 0, None, sum_s)
    return ("rfc7946", 0, None, None)


def _spherical_ring_angle_sum(
    plon: float, plat: float, ring: list[list[float]]
) -> float:
    """Exact Gauss-Bonnet half-solid-angle sum in the local ENU frame at (plon, plat)."""
    if plat == 90.0:
        at_n = _spherical_ring_angle_sum_at_pole(1, ring)
        if at_n is not None:
            return at_n
    elif plat == -90.0:
        at_s = _spherical_ring_angle_sum_at_pole(-1, ring)
        if at_s is not None:
            return at_s

    phi0 = math.radians(plat)
    sin_phi0 = math.sin(phi0)
    cos_phi0 = math.cos(phi0)
    total = 0.0
    u_e = 0.0
    u_n = 0.0
    u_p = 0.0
    for i, v in enumerate(ring):
        vlon = float(v[0])
        vlat = float(v[1])
        dlon = math.radians(_wrap_lon_delta_deg(vlon - plon))
        phi = math.radians(vlat)
        dphi = math.radians(vlat - plat)
        cos_phi = 0.0 if abs(vlat) == 90.0 else math.cos(phi)
        sin_half_dlon = math.sin(dlon * 0.5)
        sin_half_dphi = math.sin(dphi * 0.5)
        sin_half_dlon_sq = sin_half_dlon * sin_half_dlon

        v_e = cos_phi * math.sin(dlon)
        v_n = math.sin(dphi) + 2.0 * cos_phi * sin_phi0 * sin_half_dlon_sq
        v_p = -2.0 * sin_half_dphi * sin_half_dphi - 2.0 * cos_phi * cos_phi0 * sin_half_dlon_sq

        if i > 0:
            cross = u_e * v_n - u_n * v_e
            dot = u_e * v_e + u_n * v_n + u_p * v_p
            total += math.atan2(cross, dot)
        u_e, u_n, u_p = v_e, v_n, v_p
    return total


def _is_point_in_spherical_ring(
    plon: float,
    plat: float,
    ring: list[list[float]],
    info: tuple[str, int, float | None, float | None] | None = None,
    outer_info: tuple[str, int, float | None, float | None] | None = None,
) -> bool:
    """Exact spherical point-in-ring test on S^2 matching great-circle geodesic edges."""
    if len(ring) < 4:
        return False
    ring_info = _classify_spherical_ring(ring) if info is None else info
    kind, interior_pole, sum_n, sum_s = ring_info
    total = _spherical_ring_angle_sum(plon, plat, ring)
    if kind == "polar":
        if outer_info is not None:
            target_pole = 0 if outer_info[0] == "nonpolar" else outer_info[1]
            if target_pole == 0:
                abs_sum = abs(total)
                if abs(abs_sum - math.pi) <= 1e-12:
                    return total < 0.0
                return abs_sum > math.pi
            ref_sum = sum_n if target_pole == 1 else sum_s
            assert ref_sum is not None
            return abs(total - ref_sum) < math.pi
        ref_sum = sum_n if interior_pole == 1 else sum_s
        assert ref_sum is not None
        return abs(total - ref_sum) < math.pi
    if kind == "nonpolar":
        ext_sum = sum_n if sum_n is not None else sum_s
        assert ext_sum is not None
        return abs(total - ext_sum) > math.pi
    if outer_info is not None:
        outer_interior_pole = 0 if outer_info[0] == "nonpolar" else outer_info[1]
        if sum_n is not None:
            return (
                abs(total - sum_n) < math.pi
                if outer_interior_pole == 1
                else abs(total - sum_n) > math.pi
            )
        if sum_s is not None:
            return (
                abs(total - sum_s) < math.pi
                if outer_interior_pole == -1
                else abs(total - sum_s) > math.pi
            )
        return total < 0.0
    return total > 0.0


def _is_point_in_spherical_single_polygon(
    plon: float, plat: float, rings: list[list[list[float]]]
) -> bool:
    if not rings:
        return False
    outer_info = _classify_spherical_ring(rings[0])
    if not _is_point_in_spherical_ring(plon, plat, rings[0], outer_info, outer_info=None):
        return False
    for hole in rings[1:]:
        if _is_point_in_spherical_ring(plon, plat, hole, None, outer_info=outer_info):
            return False
    return True


def _is_point_in_spherical_polygon(
    plon: float, plat: float, geojson: dict[str, Any]
) -> bool:
    """Exact spherical point-in-polygon test for Polygon and MultiPolygon (holes, >2*pi masks, polar bands)."""
    geom = unwrap_geometry(geojson)
    if geom is None:
        return False
    gtype = geom.get("type")
    if gtype == "Polygon":
        return _is_point_in_spherical_single_polygon(plon, plat, geom.get("coordinates", []))
    if gtype == "MultiPolygon":
        return any(
            _is_point_in_spherical_single_polygon(plon, plat, poly_rings)
            for poly_rings in geom.get("coordinates", [])
        )
    return False


def evaluate_point_to_polygon_distance(
    payload: dict[str, Any], turf_res: TurfResult
) -> EvalResult:
    pt_geom = unwrap_geometry(payload["point"])
    assert pt_geom is not None
    plon, plat = float(pt_geom["coordinates"][0]), float(pt_geom["coordinates"][1])
    poly_geojson = payload["polygon"]
    method = str(payload.get("method", "geodesic"))

    if not turf_res.ok:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf pointToPolygonDistance({method}) threw {turf_res.error_type}: {turf_res.error}",
        )

    val = turf_res.result
    if not isinstance(val, (int, float)) or has_non_finite(val):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf pointToPolygonDistance({method}) returned non-finite: {val!r}",
        )

    units = str(payload.get("units", "kilometers"))
    turf_m = units_to_meters(float(val), units)

    if method == "geodesic":
        geom = unwrap_geometry(poly_geojson)
        if geom is None or geom.get("type") not in ("Polygon", "MultiPolygon"):
            return EvalResult(
                verdict=Verdict.INVALID_INPUT_DIFF,
                summary="Invalid input polygon (expected Polygon or MultiPolygon)",
            )
        valid_ok, invalid_reason = _validate_area_input(
            poly_geojson, _ring_max_lon_jump(poly_geojson)
        )
        if not valid_ok:
            return EvalResult(
                verdict=Verdict.INVALID_INPUT_DIFF,
                summary=f"Invalid input polygon ({invalid_reason})",
            )

        rings = _extract_kink_lines(poly_geojson)
        sphere_abs_m, wgs84_abs_m = _min_distance_sphere_and_wgs84_m(plon, plat, rings)
        on_boundary = sphere_abs_m <= 1e-8
        strictly_inside = (
            False if on_boundary else _is_point_in_spherical_polygon(plon, plat, poly_geojson)
        )
        expected_sign = 0 if on_boundary else (-1 if strictly_inside else 1)

        metrics: dict[str, Any] = {
            "method": method,
            "turf_m": turf_m,
            "expected_sign": expected_sign,
            "sphere_abs_m": sphere_abs_m,
            "sphere_signed_m": expected_sign * sphere_abs_m,
            "wgs84_signed_m": expected_sign * wgs84_abs_m,
        }

        if expected_sign == 0:
            if abs(turf_m) > 1e-6:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=f"Point on polygon boundary returned non-zero distance: {turf_m:.3e}m",
                    metrics=metrics,
                )
            if wgs84_abs_m > 1.0:
                return EvalResult(
                    verdict=Verdict.EXPECTED_MODEL_DIFF,
                    summary=(
                        f"Matches spherical geodesic boundary (turf={turf_m:.3e}m); "
                        f"differs from WGS84 ellipsoid geodesic by {wgs84_abs_m:.2f}m"
                    ),
                    metrics=metrics,
                    rationale=(
                        "Turf geodesic edges follow great circles on the mean sphere "
                        "(R=6371008.8m) rather than WGS84 ellipsoid geodesics."
                    ),
                )
            return EvalResult(Verdict.PASS, "Match (on boundary)", metrics=metrics)

        if (expected_sign < 0 and turf_m >= 0.0) or (expected_sign > 0 and turf_m <= 0.0):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"pointToPolygonDistance wrong sign: turf={turf_m:.2f}m, "
                    f"expected_sign={expected_sign} ({'inside' if strictly_inside else 'outside/hole'})"
                ),
                metrics=metrics,
                rationale="Documented contract: negative inside spherical polygon, positive outside or inside holes.",
            )

        expected_sphere = expected_sign * sphere_abs_m
        abs_err = abs(turf_m - expected_sphere)
        rel_err_sphere = abs_err / max(sphere_abs_m, 1.0)
        rel_err_wgs84 = abs(abs(turf_m) - wgs84_abs_m) / max(wgs84_abs_m, 1.0)

        if abs_err > max(1e-5, sphere_abs_m * 1e-5):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"pointToPolygonDistance(geodesic) disagrees with exact sphere: "
                    f"turf={turf_m:.2f}m, sphere={expected_sphere:.2f}m (rel_err={rel_err_sphere * 100:.3f}%)"
                ),
                metrics=metrics,
            )

        if wgs84_abs_m > 1.0 and rel_err_wgs84 > 0.001:
            return EvalResult(
                verdict=Verdict.EXPECTED_MODEL_DIFF,
                summary=(
                    f"Matches sphere model (err={abs_err:.2f}m); "
                    f"differs from WGS84 ellipsoid by {rel_err_wgs84 * 100:.3f}%"
                ),
                metrics=metrics,
            )

        return EvalResult(Verdict.PASS, "Match", metrics=metrics)

    # method == "planar"
    raw_pt_geojson = {"type": "Point", "coordinates": [plon, plat]}
    try:
        poly_am, has_am = _to_shapely_am_with_flag(poly_geojson)
        pt, poly = align_am_shapely_pair(raw_pt_geojson, poly_geojson)
    except Exception as exc:
        return EvalResult(Verdict.ORACLE_LIMITATION, f"Shapely parse error: {exc}")
    if not isinstance(pt, Point) or not isinstance(poly, (Polygon, MultiPolygon)):
        return EvalResult(
            verdict=Verdict.INVALID_INPUT_DIFF,
            summary=f"Invalid input geometry types ({pt.geom_type}, {poly.geom_type})",
        )
    if not poly.is_valid:
        return EvalResult(
            verdict=Verdict.INVALID_INPUT_DIFF,
            summary=f"Invalid input polygon ({explain_validity(poly)})",
        )

    am_mp_members = _unwrap_am_multipolygon_members(poly_geojson) if has_am else []
    if am_mp_members:
        rings_geom: BaseGeometry = MultiPolygon(am_mp_members)
    else:
        rings_geom = poly_am if has_am and isinstance(poly_am, (Polygon, MultiPolygon)) else poly
    rings = _extract_planar_polygon_rings(rings_geom, plon, plat, wrap_per_component=has_am)
    sphere_abs_m, wgs84_abs_m = _min_distance_sphere_and_wgs84_m(plon, plat, rings)

    if am_mp_members:
        planar_boundary_dist = float("inf")
        for member in am_mp_members:
            m_minx, _, m_maxx, _ = member.bounds
            shift = math.ceil((0.5 * (m_minx + m_maxx) - plon) / 360.0 - 0.5)
            m_plon = plon + 360.0 * shift if shift != 0 else plon
            d_bnd = float(member.boundary.distance(Point(m_plon, plat)))
            if d_bnd < planar_boundary_dist:
                planar_boundary_dist = d_bnd
        on_boundary = planar_boundary_dist <= 1e-12
    else:
        planar_boundary_dist = float(poly.boundary.distance(pt))
        on_boundary = planar_boundary_dist == 0.0
    strictly_inside = bool(poly.contains(pt))
    expected_sign = 0 if on_boundary else (-1 if strictly_inside else 1)

    metrics = {
        "method": method,
        "turf_m": turf_m,
        "expected_sign": expected_sign,
        "sphere_signed_m": expected_sign * sphere_abs_m,
        "wgs84_signed_m": expected_sign * wgs84_abs_m,
        "planar_boundary_dist_deg": planar_boundary_dist,
    }

    if expected_sign == 0:
        if abs(turf_m) > 1e-6:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"Point on polygon boundary returned non-zero distance: {turf_m:.3e}m",
                metrics=metrics,
            )
        return EvalResult(Verdict.PASS, "Match (on boundary)", metrics=metrics)

    if (expected_sign < 0 and turf_m >= 0.0) or (expected_sign > 0 and turf_m <= 0.0):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"pointToPolygonDistance wrong sign: turf={turf_m:.2f}m, "
                f"expected_sign={expected_sign} ({'inside' if strictly_inside else 'outside/hole'})"
            ),
            metrics=metrics,
            rationale="Documented contract: negative inside polygon, positive outside or inside holes.",
        )

    min_planar_rhumb_m, min_coslat_m, min_unscaled_m, min_ep_rhumb_m = (
        _planar_rhumb_bounds_m(plon, plat, rings, wrap_per_ring=has_am)
    )
    metrics["min_planar_rhumb_m"] = min_planar_rhumb_m
    metrics["planar_upper_m"] = min_coslat_m
    metrics["planar_coslat_m"] = min_coslat_m
    metrics["planar_unscaled_m"] = min_unscaled_m
    metrics["min_endpoint_rhumb_m"] = min_ep_rhumb_m
    if abs(turf_m) > min_ep_rhumb_m * (1.0 + 1e-6) + 1e-6:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"pointToPolygonDistance(planar) |dist|={abs(turf_m):.2f}m exceeds "
                f"nearest vertex rhumb distance {min_ep_rhumb_m:.2f}m"
            ),
            metrics=metrics,
        )
    if abs(turf_m) < min_planar_rhumb_m * (1.0 - 1e-6) - 1e-6:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"pointToPolygonDistance(planar) |dist|={abs(turf_m):.2f}m below exact "
                f"planar-segment rhumb lower bound {min_planar_rhumb_m:.2f}m"
            ),
            metrics=metrics,
            rationale="No boundary point A + t*(B - A) can be closer than the minimum planar-segment rhumb distance.",
        )
    if not _matches_discrete_planar_model(
        abs(turf_m), min_planar_rhumb_m, min_coslat_m, min_unscaled_m
    ):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"pointToPolygonDistance(planar) |dist|={abs(turf_m):.2f}m does not match any "
                f"discrete planar/rhumb model (min_rhumb={min_planar_rhumb_m:.2f}m, "
                f"coslat={min_coslat_m:.2f}m, unscaled={min_unscaled_m:.2f}m)"
            ),
            metrics=metrics,
            rationale=(
                "method='planar' must match exact planar-segment rhumb minimum, cos(lat)-scaled "
                "planar projection, or Turf's unscaled planar projection (within 1e-6)."
            ),
        )
    diff_vs_sphere = abs(abs(turf_m) - sphere_abs_m)
    rel_vs_sphere = (
        diff_vs_sphere / sphere_abs_m
        if sphere_abs_m > 0.0
        else (0.0 if diff_vs_sphere == 0.0 else 1.0)
    )
    if rel_vs_sphere > 0.01 and diff_vs_sphere > max(1e-6, 1e-6 * sphere_abs_m):
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                f"pointToPolygonDistance(planar) differs from geodesic sphere by {rel_vs_sphere * 100:.2f}%"
            ),
            metrics=metrics,
        )
    return EvalResult(Verdict.PASS, "Match", metrics=metrics)
