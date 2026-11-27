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
    check_winding_preserved,
    count_interior_rings,
    has_non_finite,
    to_shapely,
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

    span = _geometry_span(unary_union([lw1, lw2]))
    dedup_tol = max(1e-12 * span, 1e-15)
    match_tol = max(1e-9 * span, 1e-12)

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
        # Sweepline intersection reports discrete crossing points rather than infinite collinear overlaps.
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                f"Inputs share 1D collinear overlapping segment(s); "
                f"turf reported {len(turf_pts_raw)} point(s)"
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
        g1 = to_shapely(payload["geom1"])
        g2 = to_shapely(payload["geom2"])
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

    if "nested_gc" in tags:
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=f"Nested GeometryCollection rejected per RFC 7946 §3.1.8 (turf={turf_res.result})",
            rationale="Turf booleanValid explicitly enforces RFC 7946 §3.1.8 against nested GeometryCollections.",
        )

    geom = payload["geom"]
    struct_errs = validate_geojson_structure(geom)
    if struct_errs:
        expected = False
        reason = f"structural GeoJSON error: {struct_errs[0]}"
    else:
        try:
            shp = to_shapely(geom)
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


def _reference_kinks(
    geojson: dict[str, Any],
) -> tuple[list[tuple[float, float]], bool]:
    """Exact pairwise non-adjacent segment intersection reference for turf.kinks."""
    lines = _extract_kink_lines(geojson)
    span = _lines_span(lines)
    dedup_tol = max(1e-12 * span, 1e-15)
    segs: list[tuple[int, int, tuple[float, float], tuple[float, float], bool, int]] = []
    for r_idx, ring in enumerate(lines):
        if len(ring) < 2:
            continue
        is_closed = ring[0][0] == ring[-1][0] and ring[0][1] == ring[-1][1]
        n_segs = len(ring) - 1
        for s_idx in range(n_segs):
            p0 = (float(ring[s_idx][0]), float(ring[s_idx][1]))
            p1 = (float(ring[s_idx + 1][0]), float(ring[s_idx + 1][1]))
            segs.append((r_idx, s_idx, p0, p1, is_closed, n_segs))

    pts: list[tuple[float, float]] = []
    has_collinear = False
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
                has_collinear = True
    return _dedup_points(pts, tol=dedup_tol), has_collinear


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

    expected_pts, has_collinear = _reference_kinks(payload["geom"])
    if has_collinear:
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary="Geometry has collinear overlapping segments (outside discrete 0D kinks definition)",
        )

    span = _lines_span(_extract_kink_lines(payload["geom"]))
    dedup_tol = max(1e-12 * span, 1e-15)
    match_tol = max(1e-9 * span, 1e-12)

    turf_raw = [
        (float(f["geometry"]["coordinates"][0]), float(f["geometry"]["coordinates"][1]))
        for f in turf_res.result.get("features", [])
    ]
    turf_unique = _dedup_points(turf_raw, tol=dedup_tol)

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
    out_polys: list[BaseGeometry] = []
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
    if sum_area > 0 and abs(sum_area - union_area) / sum_area > 1e-4:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"unkinkPolygon output polygons overlap: sum_area={sum_area:.6g} "
                f"!= union_area={union_area:.6g}"
            ),
            metrics={"sum_area": sum_area, "union_area": union_area},
        )

    if orig.is_valid:
        sym = float(orig.symmetric_difference(out_union).area)
        rel = sym / max(float(orig.area), 1e-18)
        if rel > 1e-5 or union_area < float(orig.area) * 0.999 - 1e-9:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"unkinkPolygon altered already-valid polygon: rel_sym_diff={rel:.3e}",
                metrics={"orig_area": float(orig.area), "out_area": union_area, "rel_sym_diff": rel},
            )
        exp_holes = count_interior_rings(orig)
        out_holes = count_interior_rings(out_union)
        if out_holes != exp_holes:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"unkinkPolygon altered hole count on valid polygon: out={out_holes}, orig={exp_holes}",
                metrics={"orig_holes": exp_holes, "out_holes": out_holes},
            )
        return EvalResult(Verdict.PASS, "Match", metrics={"out_count": len(out_polys), "out_area": union_area})

    # For self-intersecting inputs: verify non-empty and compare with polygonized ring area
    lines = _extract_kink_lines(payload["geom"])
    seg_lines = [
        LineString([r[i], r[i + 1]])
        for r in lines
        for i in range(len(r) - 1)
        if r[i] != r[i + 1]
    ]
    noded = unary_union(seg_lines)
    faces = list(polygonize(noded))
    faces_area = sum(float(f.area) for f in faces)

    if not out_polys and faces_area > 1e-9:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"unkinkPolygon returned 0 polygons for non-degenerate kinked input (faces_area={faces_area:.3e})",
        )

    # Note: for pentagram (overlapping winding=2 interior), simplepolygon may keep or exclude inner face;
    # flag if output exceeds faces_area OR drops > 50% of polygonized area.
    if union_area > faces_area * 1.001 + 1e-9:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"unkinkPolygon area {union_area:.6g} exceeds total polygonized area {faces_area:.6g}",
            metrics={"union_area": union_area, "faces_area": faces_area},
        )

    if faces_area > 1e-9 and union_area < faces_area * 0.5 - 1e-9:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"unkinkPolygon dropped >50% of polygonized area: "
                f"union_area={union_area:.6g} < 0.5 * faces_area={faces_area:.6g}"
            ),
            metrics={"union_area": union_area, "faces_area": faces_area},
            rationale="Simple decomposition of a self-intersecting polygon must not drop most of its lobes/area.",
        )

    return EvalResult(
        verdict=Verdict.PASS,
        summary="Valid simple decomposition",
        metrics={"out_count": len(out_polys), "union_area": union_area, "faces_area": faces_area},
    )


# ---------------------------------------------------------------------------
# 6. cleanCoords Oracle
# ---------------------------------------------------------------------------


def _has_consecutive_duplicates(geojson: dict[str, Any]) -> bool:
    geom = unwrap_geometry(geojson)
    if geom is None:
        return False
    t = geom.get("type")
    coords = geom.get("coordinates")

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


def evaluate_clean_coords(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    orig_geojson = payload["geom"]
    orig = to_shapely(orig_geojson)

    if not turf_res.ok:
        verdict = Verdict.SUSPECTED_TURF_BUG if orig.is_valid else Verdict.INVALID_INPUT_DIFF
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

    cleaned = to_shapely(turf_res.result)
    if cleaned.geom_type != orig.geom_type:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"cleanCoords changed geometry type {orig.geom_type} -> {cleaned.geom_type}",
        )

    if isinstance(orig, (Polygon, MultiPolygon)):
        if orig.is_valid and not cleaned.is_valid:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"cleanCoords broke polygon validity: {explain_validity(cleaned)}",
            )
        if orig.is_valid:
            sym = float(orig.symmetric_difference(cleaned).area)
            rel = sym / max(float(orig.area), 1e-18)
            if rel > 1e-8:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=f"cleanCoords altered polygon shape: rel_sym_diff={rel:.3e}",
                    metrics={"orig_area": float(orig.area), "clean_area": float(cleaned.area), "rel_sym_diff": rel},
                )
            exp_holes = count_interior_rings(orig)
            clean_holes = count_interior_rings(cleaned)
            if clean_holes != exp_holes:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=f"cleanCoords altered polygon hole count: cleaned={clean_holes}, orig={exp_holes}",
                    metrics={"orig_holes": exp_holes, "clean_holes": clean_holes},
                )
            winding_err = check_winding_preserved(orig_geojson, turf_res.result)
            if winding_err:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=f"cleanCoords silently reversed ring winding: {winding_err}",
                    rationale="cleanCoords must preserve ring winding orientation.",
                )
    elif isinstance(orig, (LineString, MultiLineString)):
        hd = float(orig.hausdorff_distance(cleaned))
        span = max(float(orig.length), _geometry_span(orig), 1e-15)
        len_diff = abs(float(orig.length) - float(cleaned.length))
        tol = max(1e-9 * span, 1e-15)
        if hd > tol or len_diff > tol:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"cleanCoords altered line geometry: hausdorff={hd:.3e}, "
                    f"len_diff={len_diff:.3e} (tol={tol:.3e})"
                ),
                turf_summary=unwrap_geometry(turf_res.result),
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

    if _has_consecutive_duplicates(turf_res.result):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary="cleanCoords left consecutive duplicate vertices in output",
            turf_summary=unwrap_geometry(turf_res.result),
        )

    return EvalResult(Verdict.PASS, "Match")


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
    dlam = math.radians(lon2 - lon1)
    if abs(dlam) > math.pi:
        dlam = -(2.0 * math.pi - dlam) if dlam > 0 else (2.0 * math.pi + dlam)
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
        # Fundamental metric axiom: point-to-segment distance MUST NOT exceed distance to segment endpoints!
        if turf_m > min_ep_rhumb_m * (1.0 + 1e-6) + 1e-3:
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
        rel_vs_sphere = abs(turf_m - sphere_m) / max(sphere_m, 1.0)
        if rel_vs_sphere > 0.01 and abs(turf_m - sphere_m) > 50.0:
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

    if abs_err_sphere > max(1e-3, sphere_m * 1e-5):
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


def evaluate_point_to_polygon_distance(
    payload: dict[str, Any], turf_res: TurfResult
) -> EvalResult:
    plon, plat = float(payload["point"]["coordinates"][0]), float(payload["point"]["coordinates"][1])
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

    poly = to_shapely(poly_geojson)
    pt = Point(plon, plat)
    if not poly.is_valid:
        return EvalResult(
            verdict=Verdict.INVALID_INPUT_DIFF,
            summary=f"Invalid input polygon ({explain_validity(poly)})",
        )

    rings = _extract_kink_lines(poly_geojson)
    units = str(payload.get("units", "kilometers"))
    turf_m = units_to_meters(float(val), units)
    sphere_abs_m, wgs84_abs_m = _min_distance_sphere_and_wgs84_m(plon, plat, rings)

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

    # Spherical geodesic edge vs planar lon/lat PIP model boundary:
    # Only exempt when the geodesic edge genuinely bows away from the planar edge (> 1e-9 deg)
    # and Turf actually returned a near-zero distance (<= 1e-3 m).
    if (
        method == "geodesic"
        and sphere_abs_m < 1e-6
        and not on_boundary
        and planar_boundary_dist > 1e-9
        and abs(turf_m) <= 1e-3
    ):
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                f"Point lies on bowed spherical geodesic edge (sphere_dist={sphere_abs_m:.3e}m) "
                f"while planar boundary dist={planar_boundary_dist:.3e}° (turf={turf_m:.3e}m)"
            ),
            metrics=metrics,
            rationale=(
                "Spherical great-circle polygon edges bow away from straight planar lon/lat segments; "
                "sign from planar PIP disagrees with zero geodesic edge distance."
            ),
        )

    # Sign & boundary verification
    if expected_sign == 0:
        if abs(turf_m) > 1e-3:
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

    if method == "planar":
        min_ep_rhumb_m = _min_planar_endpoint_rhumb_m(plon, plat, rings)
        if abs(turf_m) > min_ep_rhumb_m * (1.0 + 1e-6) + 1e-3:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"pointToPolygonDistance(planar) |dist|={abs(turf_m):.2f}m exceeds "
                    f"nearest vertex rhumb distance {min_ep_rhumb_m:.2f}m"
                ),
                metrics=metrics,
            )
        rel_vs_sphere = abs(abs(turf_m) - sphere_abs_m) / max(sphere_abs_m, 1.0)
        if rel_vs_sphere > 0.01 and abs(abs(turf_m) - sphere_abs_m) > 50.0:
            return EvalResult(
                verdict=Verdict.EXPECTED_MODEL_DIFF,
                summary=(
                    f"pointToPolygonDistance(planar) differs from geodesic sphere by {rel_vs_sphere * 100:.2f}%"
                ),
                metrics=metrics,
            )
        return EvalResult(Verdict.PASS, "Match", metrics=metrics)

    # method == "geodesic"
    expected_sphere = expected_sign * sphere_abs_m
    abs_err = abs(turf_m - expected_sphere)
    rel_err_sphere = abs_err / max(sphere_abs_m, 1.0)
    rel_err_wgs84 = abs(abs(turf_m) - wgs84_abs_m) / max(wgs84_abs_m, 1.0)

    if abs_err > max(1e-3, sphere_abs_m * 1e-5):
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
