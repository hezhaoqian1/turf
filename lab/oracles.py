"""Shapely (GEOS) and GeographicLib dual-track differential oracles for Turf.js."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from enum import Enum
from typing import Any

from geographiclib.accumulator import Accumulator
from geographiclib.geodesic import Geodesic
from shapely import unary_union
from shapely.affinity import translate as shapely_translate
from shapely.geometry import (
    GeometryCollection,
    LinearRing,
    LineString,
    MultiLineString,
    MultiPoint,
    MultiPolygon,
    Point,
    Polygon,
    shape,
)
from shapely.geometry.base import BaseGeometry
from shapely.geometry.polygon import orient as shapely_orient
from shapely.ops import transform as shapely_transform
from shapely.validation import explain_validity

from bridge import UNDEFINED, TurfResult

# Exact Earth mean radius declared in @turf/helpers
TURF_EARTH_RADIUS_M = 6371008.8

GEO_WGS84 = Geodesic.WGS84
GEO_SPHERE = Geodesic(TURF_EARTH_RADIUS_M, 0.0)


class Verdict(str, Enum):
    PASS = "PASS"
    SUSPECTED_TURF_BUG = "SUSPECTED_TURF_BUG"
    EXPECTED_MODEL_DIFF = "EXPECTED_MODEL_DIFF"
    INVALID_INPUT_DIFF = "INVALID_INPUT_DIFF"
    ROBUSTNESS_ISSUE = "ROBUSTNESS_ISSUE"
    ORACLE_LIMITATION = "ORACLE_LIMITATION"


@dataclass
class EvalResult:
    verdict: Verdict
    summary: str
    turf_summary: Any = None
    oracle_summary: Any = None
    metrics: dict[str, Any] = field(default_factory=dict)
    rationale: str = ""


# ---------------------------------------------------------------------------
# Helpers: GeoJSON validation & geometry extraction
# ---------------------------------------------------------------------------


def has_non_finite(obj: Any) -> bool:
    """Recursively check whether any numeric value is NaN or +/-Infinity."""
    if isinstance(obj, bool) or obj is None or isinstance(obj, str) or obj is UNDEFINED:
        return False
    if isinstance(obj, float):
        return math.isnan(obj) or math.isinf(obj)
    if isinstance(obj, int):
        return False
    if isinstance(obj, (list, tuple)):
        return any(has_non_finite(x) for x in obj)
    if isinstance(obj, dict):
        return any(has_non_finite(v) for v in obj.values())
    return False


def unwrap_geometry(geojson: Any) -> dict[str, Any] | None:
    """Extract a Geometry dict from a Feature or raw Geometry."""
    if not isinstance(geojson, dict):
        return None
    gtype = geojson.get("type")
    if gtype == "Feature":
        geom = geojson.get("geometry")
        return geom if isinstance(geom, dict) else None
    if gtype in (
        "Point",
        "MultiPoint",
        "LineString",
        "MultiLineString",
        "Polygon",
        "MultiPolygon",
        "GeometryCollection",
    ):
        return geojson
    return None


def _validate_ring(ring: Any, path: str, errors: list[str]) -> None:
    if not isinstance(ring, list):
        errors.append(f"{path}: ring is not a list")
        return
    if len(ring) < 4:
        errors.append(f"{path}: ring has {len(ring)} positions (< 4)")
        return
    for idx, pos in enumerate(ring):
        if not isinstance(pos, list) or len(pos) < 2:
            errors.append(f"{path}[{idx}]: invalid position")
            return
        if not isinstance(pos[0], (int, float)) or not isinstance(pos[1], (int, float)):
            errors.append(f"{path}[{idx}]: non-numeric coordinate")
            return
        if math.isnan(pos[0]) or math.isinf(pos[0]) or math.isnan(pos[1]) or math.isinf(pos[1]):
            errors.append(f"{path}[{idx}]: non-finite coordinate")
            return
    if ring[0][0] != ring[-1][0] or ring[0][1] != ring[-1][1]:
        errors.append(f"{path}: unclosed ring ({ring[0]} != {ring[-1]})")


def validate_geojson_structure(geojson: Any) -> list[str]:
    """Validate structural GeoJSON invariants (finite coords, closed rings >= 4)."""
    errors: list[str] = []
    if geojson is UNDEFINED or geojson is None:
        return ["output is null/undefined"]
    if not isinstance(geojson, dict):
        return [f"output is not a JSON object: {type(geojson).__name__}"]
    if has_non_finite(geojson):
        errors.append("contains NaN or Infinity coordinate")

    gtype = geojson.get("type")
    if gtype == "FeatureCollection":
        feats = geojson.get("features")
        if not isinstance(feats, list):
            errors.append("FeatureCollection.features is not a list")
        else:
            for idx, feat in enumerate(feats):
                sub = validate_geojson_structure(feat)
                errors.extend(f"features[{idx}].{e}" for e in sub)
        return errors

    if gtype == "Feature":
        geom = geojson.get("geometry")
        if geom is None:
            return errors
        return validate_geojson_structure(geom)

    if gtype == "GeometryCollection":
        geoms = geojson.get("geometries")
        if not isinstance(geoms, list):
            errors.append("GeometryCollection.geometries is not a list")
        else:
            for idx, g in enumerate(geoms):
                sub = validate_geojson_structure(g)
                errors.extend(f"geometries[{idx}].{e}" for e in sub)
        return errors

    coords = geojson.get("coordinates")
    if gtype == "Point":
        if not isinstance(coords, list) or len(coords) < 2:
            errors.append("Point coordinates invalid")
    elif gtype == "MultiPoint":
        if not isinstance(coords, list):
            errors.append("MultiPoint coordinates invalid")
    elif gtype == "LineString":
        if not isinstance(coords, list) or len(coords) < 2:
            errors.append(f"LineString has {len(coords) if isinstance(coords, list) else 'invalid'} coords (< 2)")
    elif gtype == "MultiLineString":
        if not isinstance(coords, list):
            errors.append("MultiLineString coordinates invalid")
        else:
            for i, line in enumerate(coords):
                if not isinstance(line, list) or len(line) < 2:
                    errors.append(f"MultiLineString[{i}] has < 2 coords")
    elif gtype == "Polygon":
        if not isinstance(coords, list) or len(coords) == 0:
            errors.append("Polygon has no rings")
        else:
            for i, ring in enumerate(coords):
                _validate_ring(ring, f"Polygon.ring[{i}]", errors)
    elif gtype == "MultiPolygon":
        if not isinstance(coords, list):
            errors.append("MultiPolygon coordinates invalid")
        else:
            for p_idx, poly in enumerate(coords):
                if not isinstance(poly, list) or len(poly) == 0:
                    errors.append(f"MultiPolygon[{p_idx}] has no rings")
                    continue
                for r_idx, ring in enumerate(poly):
                    _validate_ring(ring, f"MultiPolygon[{p_idx}].ring[{r_idx}]", errors)
    else:
        errors.append(f"unknown GeoJSON type: {gtype!r}")
    return errors


def to_shapely(geojson: Any) -> BaseGeometry:
    """Convert GeoJSON Geometry/Feature/FeatureCollection into a Shapely geometry."""
    if not isinstance(geojson, dict):
        raise ValueError(f"Expected dict GeoJSON, got {type(geojson).__name__}")
    gtype = geojson.get("type")
    if gtype == "FeatureCollection":
        geoms = [to_shapely(f) for f in geojson.get("features", [])]
        if not geoms:
            return GeometryCollection()
        return GeometryCollection(geoms)
    if gtype == "Feature":
        geom = geojson.get("geometry")
        if geom is None:
            return GeometryCollection()
        return to_shapely(geom)
    return shape(geojson)


def _parse_bbox_2d(bbox: Any) -> tuple[float, float, float, float] | None:
    """Parse a valid 4- or 6-element RFC 7946 bbox into (minX, minY, maxX, maxY)."""
    if not isinstance(bbox, (list, tuple)):
        return None
    if len(bbox) == 4:
        raw = (bbox[0], bbox[1], bbox[2], bbox[3])
    elif len(bbox) == 6:
        raw = (bbox[0], bbox[1], bbox[3], bbox[4])
    else:
        return None
    if any(isinstance(v, bool) or not isinstance(v, (int, float)) for v in raw):
        return None
    minx, miny, maxx, maxy = float(raw[0]), float(raw[1]), float(raw[2]), float(raw[3])
    if not (
        math.isfinite(minx)
        and math.isfinite(miny)
        and math.isfinite(maxx)
        and math.isfinite(maxy)
    ):
        return None
    if miny > maxy:
        return None
    if minx > maxx and (abs(minx) > 180.0 or abs(maxx) > 180.0):
        return None
    return (minx, miny, maxx, maxy)


def _fits_am_lon(x: float, minx: float, maxx: float) -> bool:
    return (minx <= x <= maxx + 360.0) or (minx - 360.0 <= x <= maxx)


def _coords_fit_am_strip(coords: Any, minx: float, maxx: float) -> bool:
    if not isinstance(coords, list) or not coords:
        return True
    if isinstance(coords[0], (int, float)) and not isinstance(coords[0], bool):
        if len(coords) < 2:
            return False
        x, y = float(coords[0]), float(coords[1])
        return math.isfinite(x) and math.isfinite(y) and _fits_am_lon(x, minx, maxx)
    return all(_coords_fit_am_strip(c, minx, maxx) for c in coords)


def _shift_am_coords(coords: Any, maxx: float) -> Any:
    if not isinstance(coords, list) or not coords:
        return coords
    if isinstance(coords[0], (int, float)) and not isinstance(coords[0], bool):
        x = float(coords[0])
        return [x + 360.0 if x <= maxx else x, *coords[1:]]
    return [_shift_am_coords(c, maxx) for c in coords]


def _is_am_seam_only(geom: BaseGeometry) -> bool:
    if geom.is_empty or isinstance(geom, (Point, MultiPoint)):
        return True
    if isinstance(geom, LineString):
        minx, _, maxx, _ = geom.bounds
        return abs(minx - 180.0) <= 1e-12 and abs(maxx - 180.0) <= 1e-12
    if isinstance(geom, (MultiLineString, GeometryCollection)):
        return all(_is_am_seam_only(sub) for sub in geom.geoms)
    return False


def _stitch_am_seam_multipolygon(shp: BaseGeometry) -> BaseGeometry:
    """Stitch RFC 7946 §3.1.9 antimeridian-split MultiPolygon halves sharing only x=180."""
    if not isinstance(shp, MultiPolygon) or shp.is_valid or len(shp.geoms) < 2:
        return shp
    members = list(shp.geoms)
    if not all(m.is_valid for m in members):
        return shp
    for i in range(len(members)):
        for j in range(i + 1, len(members)):
            inter = members[i].intersection(members[j])
            if float(inter.area) > 0.0 or not _is_am_seam_only(inter):
                return shp
    return unary_union(members)


def _to_shapely_am_with_flag(
    geojson: Any,
    inherited_bbox: tuple[float, float, float, float] | None = None,
) -> tuple[BaseGeometry, bool]:
    """Convert GeoJSON to Shapely honoring innermost valid RFC 7946 §5.2 AM bbox."""
    if not isinstance(geojson, dict):
        raise ValueError(f"Expected dict GeoJSON, got {type(geojson).__name__}")
    own_bbox = _parse_bbox_2d(geojson.get("bbox"))
    eff_bbox = own_bbox if own_bbox is not None else inherited_bbox
    gtype = geojson.get("type")
    if gtype == "FeatureCollection":
        geoms: list[BaseGeometry] = []
        has_am = False
        for f in geojson.get("features", []):
            g, child_am = _to_shapely_am_with_flag(f, inherited_bbox=eff_bbox)
            geoms.append(g)
            has_am = has_am or child_am
        if not geoms:
            return GeometryCollection(), False
        return GeometryCollection(geoms), has_am
    if gtype == "Feature":
        geom = geojson.get("geometry")
        if geom is None:
            return GeometryCollection(), False
        return _to_shapely_am_with_flag(geom, inherited_bbox=eff_bbox)
    if gtype == "GeometryCollection":
        geoms = []
        has_am = False
        for sub in geojson.get("geometries", []):
            g, child_am = _to_shapely_am_with_flag(sub, inherited_bbox=eff_bbox)
            geoms.append(g)
            has_am = has_am or child_am
        if not geoms:
            return GeometryCollection(), False
        return GeometryCollection(geoms), has_am

    if eff_bbox is not None and eff_bbox[0] > eff_bbox[2]:
        minx, _, maxx, _ = eff_bbox
        coords = geojson.get("coordinates")
        if _coords_fit_am_strip(coords, minx, maxx):
            shifted = {**geojson, "coordinates": _shift_am_coords(coords, maxx)}
            shp = _stitch_am_seam_multipolygon(shape(shifted))
            return shp, True
    return shape(geojson), False


def to_shapely_am(geojson: Any) -> BaseGeometry:
    """Convert GeoJSON to Shapely, unwrapping RFC 7946 §5.2 antimeridian bbox if active."""
    shp, _ = _to_shapely_am_with_flag(geojson)
    return shp


def _mod360(x: float) -> float:
    r = x % 360.0
    return 0.0 if r >= 360.0 or r == 0.0 else r


def _iter_atomic_geoms(geom: BaseGeometry) -> list[BaseGeometry]:
    """Flatten multi-geometries and collections into non-empty atomic parts."""
    if geom.is_empty:
        return []
    if isinstance(geom, (MultiPoint, MultiLineString, MultiPolygon, GeometryCollection)):
        out: list[BaseGeometry] = []
        for sub in geom.geoms:
            out.extend(_iter_atomic_geoms(sub))
        return out
    return [geom]


def _collect_vertex_xs_mod360(geom: BaseGeometry, out: list[float]) -> None:
    if geom.is_empty:
        return
    if isinstance(geom, Point):
        out.append(_mod360(float(geom.x)))
    elif isinstance(geom, (LineString, LinearRing)):
        for coord in geom.coords:
            out.append(_mod360(float(coord[0])))
    elif isinstance(geom, Polygon):
        for coord in geom.exterior.coords:
            out.append(_mod360(float(coord[0])))
        for ring in geom.interiors:
            for coord in ring.coords:
                out.append(_mod360(float(coord[0])))
    elif isinstance(geom, (MultiPoint, MultiLineString, MultiPolygon, GeometryCollection)):
        for sub in geom.geoms:
            _collect_vertex_xs_mod360(sub, out)


def _lon_intervals_mod360(atoms: list[BaseGeometry]) -> list[tuple[float, float]]:
    intervals: list[tuple[float, float]] = []
    for atom in atoms:
        minx, _, maxx, _ = atom.bounds
        span = maxx - minx
        if span >= 360.0:
            return [(0.0, 360.0)]
        a = _mod360(minx)
        if a + span <= 360.0:
            intervals.append((a, a + span))
        else:
            intervals.append((a, 360.0))
            intervals.append((0.0, a + span - 360.0))
    return intervals


def _merge_circle_intervals(
    intervals: list[tuple[float, float]],
) -> list[tuple[float, float]]:
    if not intervals:
        return []
    ordered = sorted(intervals)
    merged: list[list[float]] = [[ordered[0][0], ordered[0][1]]]
    for lo, hi in ordered[1:]:
        if lo <= merged[-1][1]:
            if hi > merged[-1][1]:
                merged[-1][1] = hi
        else:
            merged.append([lo, hi])
    return [(lo, hi) for lo, hi in merged]


def _circle_gaps(merged: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Return open gaps (lo, hi) with lo < hi <= lo + 360 on S^1 = [0, 360)."""
    if not merged:
        return [(0.0, 360.0)]
    gaps: list[tuple[float, float]] = []
    for idx in range(len(merged) - 1):
        lo, hi = merged[idx][1], merged[idx + 1][0]
        if hi > lo:
            gaps.append((lo, hi))
    wrap_lo, wrap_hi = merged[-1][1], merged[0][0] + 360.0
    if wrap_hi > wrap_lo:
        gaps.append((wrap_lo, wrap_hi))
    return gaps


def _pick_cut_in_gaps(
    gaps: list[tuple[float, float]],
    avoid_xs: list[float],
) -> tuple[float, float] | None:
    """Pick (width, cut_x_mod360) maximizing sub-gap width strictly avoiding avoid_xs."""
    best_width = 0.0
    best_mid: float | None = None
    for lo, hi in gaps:
        pts = [lo]
        for vx in avoid_xs:
            if lo < vx < hi:
                pts.append(vx)
            vx_hi = vx + 360.0
            if lo < vx_hi < hi:
                pts.append(vx_hi)
        pts.append(hi)
        pts.sort()
        for idx in range(len(pts) - 1):
            a, b = pts[idx], pts[idx + 1]
            w = b - a
            if w > best_width:
                mid = 0.5 * (a + b)
                if a < mid < b:
                    best_width = w
                    best_mid = _mod360(mid)
    if best_mid is None:
        return None
    return best_width, best_mid


def _collect_cylinder_intersection_xs_mod360(
    atoms1: list[BaseGeometry],
    atoms2: list[BaseGeometry],
    out: list[float],
) -> None:
    """Collect x-coordinates (mod 360) of all intersections between atoms1 and 360-shifted atoms2."""
    for a1 in atoms1:
        a1_xmin, a1_ymin, a1_xmax, a1_ymax = a1.bounds
        for a2 in atoms2:
            a2_xmin, a2_ymin, a2_xmax, a2_ymax = a2.bounds
            if a1_ymax < a2_ymin or a2_ymax < a1_ymin:
                continue
            k_lo = math.floor((a1_xmin - a2_xmax) / 360.0)
            k_hi = math.ceil((a1_xmax - a2_xmin) / 360.0)
            if k_hi - k_lo > 24:
                k_mid = round((0.5 * (a1_xmin + a1_xmax) - 0.5 * (a2_xmin + a2_xmax)) / 360.0)
                k_lo = max(k_lo, k_mid - 12)
                k_hi = min(k_hi, k_mid + 12)
            for k in range(k_lo, k_hi + 1):
                dx = 360.0 * k
                if a2_xmax + dx < a1_xmin or a2_xmin + dx > a1_xmax:
                    continue
                a2_k = a2 if k == 0 else shapely_translate(a2, xoff=dx)
                inter = a1.intersection(a2_k)
                if not inter.is_empty:
                    _collect_vertex_xs_mod360(inter, out)


def _choose_cylinder_cut_lon(g1: BaseGeometry, g2: BaseGeometry) -> float:
    """Pick a seam longitude x0 in [-180, 180) preserving exact cylinder topology on [x0, x0+360]."""
    atoms1 = _iter_atomic_geoms(g1)
    atoms2 = _iter_atomic_geoms(g2)
    iv1 = _lon_intervals_mod360(atoms1)
    iv2 = _lon_intervals_mod360(atoms2)

    # Tier 1: cut strictly outside BOTH geometries (zero seam cuts on either geometry).
    both_merged = _merge_circle_intervals(iv1 + iv2)
    cand = _pick_cut_in_gaps(_circle_gaps(both_merged), [])

    if cand is None:
        # Tier 2: cut strictly outside ONE geometry while avoiding all vertices of the other.
        vertex_xs_raw: list[float] = []
        _collect_vertex_xs_mod360(g1, vertex_xs_raw)
        _collect_vertex_xs_mod360(g2, vertex_xs_raw)
        avoid_xs = sorted(set(vertex_xs_raw))

        m1 = _merge_circle_intervals(iv1)
        m2 = _merge_circle_intervals(iv2)
        cand1 = _pick_cut_in_gaps(_circle_gaps(m1), avoid_xs)
        cand2 = _pick_cut_in_gaps(_circle_gaps(m2), avoid_xs)
        if cand1 is not None and (cand2 is None or cand1[0] >= cand2[0]):
            cand = cand1
        elif cand2 is not None:
            cand = cand2
        else:
            # Tier 3: both cover all 360 deg; cut strictly away from all vertices and
            # cylinder-domain intersections between g1 and g2.
            _collect_cylinder_intersection_xs_mod360(atoms1, atoms2, vertex_xs_raw)
            avoid_xs = sorted(set(vertex_xs_raw))
            vertex_intervals = [(vx, vx) for vx in avoid_xs]
            cand = _pick_cut_in_gaps(_circle_gaps(vertex_intervals), [])

    x0_mod = cand[1] if cand is not None else 0.0
    return x0_mod - 360.0 if x0_mod >= 180.0 else x0_mod


def _project_geom_to_cylinder_strip(
    geom: BaseGeometry,
    x0: float,
    strip_box: Polygon,
) -> BaseGeometry:
    """Project a valid geometry onto the cylinder fundamental strip [x0, x0 + 360]."""
    atoms = _iter_atomic_geoms(geom)
    if not atoms:
        return geom

    # Fast path: every atom sits strictly inside (x0, x0 + 360) under a single shift k.
    shifts: list[int] = []
    all_strict = True
    for atom in atoms:
        ax_min, _, ax_max, _ = atom.bounds
        if ax_max - ax_min >= 360.0:
            all_strict = False
            break
        k = -math.floor((ax_min - x0) / 360.0)
        if ax_min + 360.0 * k > x0 and ax_max + 360.0 * k < x0 + 360.0:
            shifts.append(k)
        else:
            all_strict = False
            break
    if all_strict and len(set(shifts)) == 1:
        k0 = shifts[0]
        return geom if k0 == 0 else shapely_translate(geom, xoff=360.0 * k0)

    projected_parts: list[BaseGeometry] = []
    x1 = x0 + 360.0
    for atom in atoms:
        ax_min, _, ax_max, _ = atom.bounds
        span = ax_max - ax_min
        if span < 360.0:
            k = -math.floor((ax_min - x0) / 360.0)
            if ax_min + 360.0 * k > x0 and ax_max + 360.0 * k < x1:
                projected_parts.append(
                    atom if k == 0 else shapely_translate(atom, xoff=360.0 * k)
                )
                continue
        if span > 3600.0:
            k_mid = -math.floor((0.5 * (ax_min + ax_max) - x0) / 360.0)
            k_lo = max(math.floor((x0 - ax_max) / 360.0), k_mid - 6)
            k_hi = min(math.ceil((x1 - ax_min) / 360.0), k_mid + 6)
        else:
            k_lo = math.floor((x0 - ax_max) / 360.0)
            k_hi = math.ceil((x1 - ax_min) / 360.0)
        copies: list[BaseGeometry] = []
        for k in range(k_lo, k_hi + 1):
            dx = 360.0 * k
            if span == 0.0:
                in_strip = x0 <= ax_min + dx < x1
            else:
                in_strip = ax_max + dx > x0 and ax_min + dx < x1
            if in_strip:
                copies.append(atom if k == 0 else shapely_translate(atom, xoff=dx))
        if copies:
            tiled = copies[0] if len(copies) == 1 else unary_union(copies)
            clipped = tiled.intersection(strip_box)
            if not clipped.is_empty:
                projected_parts.append(clipped)

    if not projected_parts:
        return GeometryCollection()
    if len(projected_parts) == 1:
        return projected_parts[0]
    return unary_union(projected_parts)


def align_am_shapely_pair(geojson1: Any, geojson2: Any) -> tuple[BaseGeometry, BaseGeometry]:
    """Convert two GeoJSON objects to Shapely, honoring RFC 7946 §5.2 antimeridian bboxes."""
    g1, has_am1 = _to_shapely_am_with_flag(geojson1)
    g2, has_am2 = _to_shapely_am_with_flag(geojson2)
    if not (has_am1 or has_am2):
        return g1, g2
    if g1.is_empty or g2.is_empty:
        return g1, g2
    if not (g1.is_valid and g2.is_valid):
        return g1, g2
    if not all(math.isfinite(v) for v in (*g1.bounds, *g2.bounds)):
        return g1, g2
    x0 = _choose_cylinder_cut_lon(g1, g2)
    y_min = min(g1.bounds[1], g2.bounds[1])
    y_max = max(g1.bounds[3], g2.bounds[3])
    y_pad = max(1.0, (y_max - y_min) * 0.1 + 1.0)
    y_lo = y_min - y_pad
    y_hi = y_max + y_pad
    strip_box = Polygon([(x0, y_lo), (x0 + 360.0, y_lo), (x0 + 360.0, y_hi), (x0, y_hi), (x0, y_lo)])
    return (
        _project_geom_to_cylinder_strip(g1, x0, strip_box),
        _project_geom_to_cylinder_strip(g2, x0, strip_box),
    )


def extract_polygonal(geom: BaseGeometry) -> BaseGeometry:
    """Keep only 2D polygonal components (matching Turf intersect/union/difference semantics)."""
    if geom.is_empty:
        return Polygon()
    if isinstance(geom, (Polygon, MultiPolygon)):
        return geom
    if isinstance(geom, GeometryCollection):
        polys: list[Polygon] = []
        for sub in geom.geoms:
            extracted = extract_polygonal(sub)
            if isinstance(extracted, Polygon) and not extracted.is_empty:
                polys.append(extracted)
            elif isinstance(extracted, MultiPolygon):
                polys.extend(p for p in extracted.geoms if not p.is_empty)
        if not polys:
            return Polygon()
        if len(polys) == 1:
            return polys[0]
        return unary_union(polys)
    return Polygon()


def extract_all_points(geojson: Any) -> list[tuple[float, float]]:
    """Collect all 2D coordinates from any GeoJSON object."""
    pts: list[tuple[float, float]] = []

    def walk_coords(c: Any) -> None:
        if not isinstance(c, list) or not c:
            return
        if isinstance(c[0], (int, float)) and len(c) >= 2:
            pts.append((float(c[0]), float(c[1])))
        else:
            for item in c:
                walk_coords(item)

    def walk_obj(obj: Any) -> None:
        if not isinstance(obj, dict):
            return
        t = obj.get("type")
        if t == "FeatureCollection":
            for f in obj.get("features", []):
                walk_obj(f)
        elif t == "Feature":
            walk_obj(obj.get("geometry"))
        elif t == "GeometryCollection":
            for g in obj.get("geometries", []):
                walk_obj(g)
        elif "coordinates" in obj:
            walk_coords(obj["coordinates"])

    walk_obj(geojson)
    return pts


def angle_diff_deg(a: float, b: float) -> float:
    """Smallest signed angular difference (a - b) wrapped to (-180, 180]."""
    d = (a - b + 180.0) % 360.0 - 180.0
    if d == -180.0:
        return 180.0
    return d


def count_interior_rings(geom: BaseGeometry) -> int:
    """Count total interior rings (holes) across Polygon, MultiPolygon, or GeometryCollection."""
    if geom.is_empty:
        return 0
    if isinstance(geom, Polygon):
        return len(geom.interiors)
    if isinstance(geom, MultiPolygon):
        return sum(len(p.interiors) for p in geom.geoms if not p.is_empty)
    if isinstance(geom, GeometryCollection):
        return sum(count_interior_rings(sub) for sub in geom.geoms)
    return 0


def _iter_polygon_components(geom: BaseGeometry) -> list[Polygon]:
    """Return all non-degenerate (positive-area) polygonal components."""
    if geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom] if float(geom.area) > 0.0 else []
    if isinstance(geom, MultiPolygon):
        return [p for p in geom.geoms if not p.is_empty and float(p.area) > 0.0]
    if isinstance(geom, GeometryCollection):
        out: list[Polygon] = []
        for sub in geom.geoms:
            out.extend(_iter_polygon_components(sub))
        return out
    return []


def count_polygon_components(geom: BaseGeometry) -> int:
    """Count non-degenerate (positive-area) polygonal components."""
    return len(_iter_polygon_components(geom))


def _signed_ring_area_2d(ring: list[list[float]]) -> float:
    """2D shoelace signed area (>0 CCW, <0 CW, 0 degenerate); supports 2D/3D positions."""
    if len(ring) < 4:
        return 0.0
    x0, y0 = float(ring[0][0]), float(ring[0][1])
    total = 0.0
    for i in range(len(ring) - 1):
        x1, y1 = float(ring[i][0]) - x0, float(ring[i][1]) - y0
        x2, y2 = float(ring[i + 1][0]) - x0, float(ring[i + 1][1]) - y0
        total += x1 * y2 - x2 * y1
    return 0.5 * total


def _ring_winding_sign(ring: list[list[float]]) -> int:
    if len(ring) < 4:
        return 0
    area = _signed_ring_area_2d(ring)
    xs = [float(p[0]) for p in ring]
    ys = [float(p[1]) for p in ring]
    span = max(max(xs) - min(xs), max(ys) - min(ys))
    if span == 0.0 or abs(area) <= 1e-15 * span * span:
        return 0
    return 1 if area > 0.0 else -1


def check_rfc7946_winding(geojson: Any) -> str | None:
    """Return an error description if any non-degenerate polygon violates RFC 7946 §3.1.6 (CCW outer, CW holes)."""
    if not isinstance(geojson, dict):
        return None
    gtype = geojson.get("type")
    if gtype == "FeatureCollection":
        for idx, feat in enumerate(geojson.get("features", [])):
            err = check_rfc7946_winding(feat)
            if err:
                return f"FeatureCollection[{idx}]: {err}"
        return None
    if gtype == "Feature":
        return check_rfc7946_winding(geojson.get("geometry"))
    if gtype == "GeometryCollection":
        for idx, sub in enumerate(geojson.get("geometries", [])):
            err = check_rfc7946_winding(sub)
            if err:
                return f"GeometryCollection[{idx}]: {err}"
        return None
    if gtype == "Polygon":
        rings = geojson.get("coordinates", [])
        if not rings:
            return None
        outer_sign = _ring_winding_sign(rings[0])
        if outer_sign < 0:
            return "Polygon outer ring is CW (violates RFC 7946 §3.1.6 CCW outer)"
        for h_idx, hole in enumerate(rings[1:]):
            if _ring_winding_sign(hole) > 0:
                return f"Polygon hole[{h_idx}] is CCW (violates RFC 7946 §3.1.6 CW hole)"
        return None
    if gtype == "MultiPolygon":
        for p_idx, poly in enumerate(geojson.get("coordinates", [])):
            err = check_rfc7946_winding({"type": "Polygon", "coordinates": poly})
            if err:
                return f"MultiPolygon[{p_idx}]: {err}"
        return None
    return None


def check_winding_preserved(orig_geojson: Any, out_geojson: Any) -> str | None:
    """Return an error description if any non-degenerate polygon ring flipped winding or dropped/added rings."""
    if (
        isinstance(orig_geojson, dict)
        and isinstance(out_geojson, dict)
        and orig_geojson.get("type") == "FeatureCollection"
        and out_geojson.get("type") == "FeatureCollection"
    ):
        orig_feats = orig_geojson.get("features", [])
        out_feats = out_geojson.get("features", [])
        if len(orig_feats) != len(out_feats):
            return f"FeatureCollection feature count changed ({len(orig_feats)} -> {len(out_feats)})"
        for idx, (of, nf) in enumerate(zip(orig_feats, out_feats)):
            err = check_winding_preserved(of, nf)
            if err:
                return f"FeatureCollection[{idx}]: {err}"
        return None

    g_orig = unwrap_geometry(orig_geojson)
    g_out = unwrap_geometry(out_geojson)
    if g_orig is None or g_out is None:
        return None
    if g_orig.get("type") != g_out.get("type"):
        return None

    gtype = g_orig.get("type")
    if gtype == "Polygon":
        orig_rings = g_orig.get("coordinates", [])
        out_rings = g_out.get("coordinates", [])
        if not orig_rings or not out_rings:
            return None
        s_o = _ring_winding_sign(orig_rings[0])
        s_n = _ring_winding_sign(out_rings[0])
        if s_o != 0 and s_n != 0 and s_o != s_n:
            return (
                f"Polygon outer ring winding flipped "
                f"({'CCW->CW' if s_o > 0 else 'CW->CCW'})"
            )
        if len(orig_rings) != len(out_rings):
            # Still verify remaining holes did not flip winding when original holes shared a uniform sign
            orig_hole_signs = {
                s for r in orig_rings[1:] if (s := _ring_winding_sign(r)) != 0
            }
            if len(orig_hole_signs) == 1:
                expected_hs = next(iter(orig_hole_signs))
                for idx in range(1, len(out_rings)):
                    hs_n = _ring_winding_sign(out_rings[idx])
                    if hs_n != 0 and hs_n != expected_hs:
                        return (
                            f"Polygon hole[{idx - 1}] winding flipped "
                            f"({'CCW->CW' if expected_hs > 0 else 'CW->CCW'}) "
                            f"and ring count changed ({len(orig_rings)} -> {len(out_rings)})"
                        )
            return f"Polygon ring count changed ({len(orig_rings)} -> {len(out_rings)})"
        for idx in range(1, len(orig_rings)):
            hs_o = _ring_winding_sign(orig_rings[idx])
            hs_n = _ring_winding_sign(out_rings[idx])
            if hs_o != 0 and hs_n != 0 and hs_o != hs_n:
                return (
                    f"Polygon hole[{idx - 1}] winding flipped "
                    f"({'CCW->CW' if hs_o > 0 else 'CW->CCW'})"
                )
        return None

    if gtype == "MultiPolygon":
        orig_polys = g_orig.get("coordinates", [])
        out_polys = g_out.get("coordinates", [])
        if len(orig_polys) != len(out_polys):
            return f"MultiPolygon member count changed ({len(orig_polys)} -> {len(out_polys)})"
        for p_idx, (op, np_) in enumerate(zip(orig_polys, out_polys)):
            err = check_winding_preserved(
                {"type": "Polygon", "coordinates": op},
                {"type": "Polygon", "coordinates": np_},
            )
            if err:
                return f"MultiPolygon[{p_idx}]: {err}"
        return None

    if gtype == "GeometryCollection":
        orig_geoms = g_orig.get("geometries", [])
        out_geoms = g_out.get("geometries", [])
        if len(orig_geoms) != len(out_geoms):
            return f"GeometryCollection geometry count changed ({len(orig_geoms)} -> {len(out_geoms)})"
        for idx, (og, ng) in enumerate(zip(orig_geoms, out_geoms)):
            err = check_winding_preserved(og, ng)
            if err:
                return f"GeometryCollection[{idx}]: {err}"
        return None

    return None


# ---------------------------------------------------------------------------
# 1. Polygon Overlay Oracles: intersect, union, difference
# ---------------------------------------------------------------------------


def evaluate_overlay(op: str, payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    try:
        g1 = to_shapely(payload["geom1"])
        g2 = to_shapely(payload["geom2"])
    except Exception as exc:
        return EvalResult(
            verdict=Verdict.ORACLE_LIMITATION,
            summary=f"Shapely failed to parse input: {exc}",
        )

    inputs_valid = g1.is_valid and g2.is_valid
    validity_notes = []
    if not g1.is_valid:
        validity_notes.append(f"geom1 invalid: {explain_validity(g1)}")
    if not g2.is_valid:
        validity_notes.append(f"geom2 invalid: {explain_validity(g2)}")

    if not turf_res.ok:
        verdict = Verdict.SUSPECTED_TURF_BUG if inputs_valid else Verdict.INVALID_INPUT_DIFF
        return EvalResult(
            verdict=verdict,
            summary=f"Turf {op} threw {turf_res.error_type}: {turf_res.error}",
            turf_summary={"error": turf_res.error},
            oracle_summary={"inputs_valid": inputs_valid, "notes": validity_notes},
            rationale="Valid polygons should not cause Turf overlay operations to throw."
            if inputs_valid
            else "; ".join(validity_notes),
        )

    if not inputs_valid:
        # Still inspect Turf output for structural errors (NaN / unclosed rings)
        if turf_res.result is not None:
            struct_errs = validate_geojson_structure(turf_res.result)
            if struct_errs:
                return EvalResult(
                    verdict=Verdict.ROBUSTNESS_ISSUE,
                    summary=f"Invalid input caused malformed GeoJSON output: {struct_errs[0]}",
                    metrics={"struct_errors": struct_errs},
                    rationale="; ".join(validity_notes),
                )
        return EvalResult(
            verdict=Verdict.INVALID_INPUT_DIFF,
            summary=f"Skipped strict GEOS overlay diff due to invalid input ({'; '.join(validity_notes)})",
            rationale="OGC Simple Features requires valid input polygons for well-defined overlay semantics.",
        )

    try:
        if op == "intersect":
            expected = extract_polygonal(g1.intersection(g2))
        elif op == "union":
            expected = extract_polygonal(unary_union([g1, g2]))
        elif op == "difference":
            expected = extract_polygonal(g1.difference(g2))
        else:
            raise ValueError(f"Unsupported overlay op: {op}")
    except Exception as exc:
        return EvalResult(
            verdict=Verdict.ORACLE_LIMITATION,
            summary=f"GEOS {op} raised: {exc}",
        )

    if turf_res.result is None:
        turf_geom: BaseGeometry = Polygon()
    else:
        struct_errs = validate_geojson_structure(turf_res.result)
        if struct_errs:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"Turf {op} returned invalid GeoJSON: {struct_errs[0]}",
                metrics={"struct_errors": struct_errs},
                rationale="Overlay of valid polygons must produce structurally valid GeoJSON.",
            )
        turf_geom = to_shapely(turf_res.result)

    turf_valid = turf_geom.is_empty or turf_geom.is_valid
    turf_valid_reason = "" if turf_valid else explain_validity(turf_geom)

    exp_area = float(expected.area)
    turf_area = float(turf_geom.area)

    if not turf_valid:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf {op} produced OGC-invalid geometry: {turf_valid_reason}",
            turf_summary={"area": turf_area, "valid": False, "reason": turf_valid_reason},
            oracle_summary={"area": exp_area, "empty": expected.is_empty},
            metrics={"expected_area": exp_area, "turf_area": turf_area},
            rationale="Boolean overlay of two OGC-valid polygons must yield an OGC-valid polygon/multipolygon.",
        )

    try:
        sym_diff_area = float(expected.symmetric_difference(turf_geom).area)
    except Exception as exc:
        return EvalResult(
            verdict=Verdict.ORACLE_LIMITATION,
            summary=f"GEOS symmetric_difference failed: {exc}",
        )

    # Scale-aware tolerance strictly against result area (never bleed huge input areas into ref_area!)
    denom = max(exp_area, turf_area)
    if denom == 0.0:
        is_match = sym_diff_area == 0.0
        rel_err = 0.0
    elif exp_area > 0.0 and turf_area == 0.0:
        rel_err = 1.0
        is_match = False
    elif turf_area > 0.0 and exp_area == 0.0:
        rel_err = 1.0
        is_match = False
    else:
        rel_err = sym_diff_area / denom
        is_match = rel_err <= 1e-8

    if not is_match:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf {op} area/shape mismatch: sym_diff={sym_diff_area:.3e}, "
                f"rel_err={rel_err:.3e} (turf_area={turf_area:.3e}, geos_area={exp_area:.3e})"
            ),
            turf_summary={"area": turf_area, "empty": turf_geom.is_empty},
            oracle_summary={"area": exp_area, "empty": expected.is_empty},
            metrics={
                "sym_diff_area": sym_diff_area,
                "rel_err": rel_err,
                "turf_area": turf_area,
                "expected_area": exp_area,
            },
            rationale="Both inputs are OGC-valid; 2D polygonal boolean output disagrees with GEOS.",
        )

    exp_holes = count_interior_rings(expected)
    turf_holes = count_interior_rings(turf_geom)
    if turf_holes != exp_holes:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf {op} interior ring (hole) count mismatch: "
                f"turf={turf_holes}, geos={exp_holes} (rel_sym_diff={rel_err:.3e})"
            ),
            turf_summary={"area": turf_area, "holes": turf_holes},
            oracle_summary={"area": exp_area, "holes": exp_holes},
            metrics={
                "sym_diff_area": sym_diff_area,
                "rel_err": rel_err,
                "turf_holes": turf_holes,
                "expected_holes": exp_holes,
            },
            rationale="Overlay output dropped or fabricated interior ring(s) compared to GEOS.",
        )

    exp_parts = count_polygon_components(expected)
    turf_parts = count_polygon_components(turf_geom)
    if turf_parts != exp_parts:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf {op} polygon component count mismatch: "
                f"turf={turf_parts}, geos={exp_parts} (rel_sym_diff={rel_err:.3e})"
            ),
            turf_summary={"area": turf_area, "components": turf_parts},
            oracle_summary={"area": exp_area, "components": exp_parts},
            metrics={
                "sym_diff_area": sym_diff_area,
                "rel_err": rel_err,
                "turf_components": turf_parts,
                "expected_components": exp_parts,
            },
            rationale="Overlay output dropped or fabricated polygonal component(s) compared to GEOS.",
        )

    if turf_res.result is not None and not turf_geom.is_empty:
        winding_err = check_rfc7946_winding(turf_res.result)
        if winding_err:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"Turf {op} violated RFC 7946 §3.1.6 winding order: {winding_err}",
                turf_summary={"area": turf_area, "winding_error": winding_err},
                oracle_summary={"area": exp_area, "winding": "CCW outer / CW holes"},
                metrics={"sym_diff_area": sym_diff_area, "rel_err": rel_err},
                rationale="RFC 7946 §3.1.6 requires CCW exterior rings and CW interior hole rings.",
            )

    return EvalResult(
        verdict=Verdict.PASS,
        summary="Match",
        metrics={"sym_diff_area": sym_diff_area, "rel_err": rel_err},
    )


# ---------------------------------------------------------------------------
# 2. Spatial Predicate Oracles: booleanPointInPolygon, booleanContains,
#    booleanWithin, booleanIntersects
# ---------------------------------------------------------------------------


def evaluate_pip(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    try:
        pt, poly = align_am_shapely_pair(payload["point"], payload["polygon"])
    except Exception as exc:
        return EvalResult(Verdict.ORACLE_LIMITATION, f"Shapely parse error: {exc}")

    ignore_boundary = bool(payload.get("ignoreBoundary", False))
    if not turf_res.ok:
        verdict = Verdict.SUSPECTED_TURF_BUG if poly.is_valid else Verdict.INVALID_INPUT_DIFF
        return EvalResult(
            verdict=verdict,
            summary=f"Turf booleanPointInPolygon threw {turf_res.error_type}: {turf_res.error}",
        )

    if not isinstance(turf_res.result, bool):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Non-boolean return value: {turf_res.result!r}",
        )

    if not poly.is_valid:
        reason = explain_validity(poly)
        # RFC 7946 §3.1.7 allows overlapping MultiPolygon members, unlike OGC MultiPolygon
        return EvalResult(
            verdict=Verdict.INVALID_INPUT_DIFF,
            summary=f"Polygon invalid under OGC ({reason}); turf={turf_res.result}",
            turf_summary=turf_res.result,
            oracle_summary={"poly_valid": False, "reason": reason},
            rationale="OGC Simple Features disallows self-intersecting polygons and overlapping MultiPolygon members.",
        )

    expected = bool(poly.contains(pt) if ignore_boundary else poly.covers(pt))
    if turf_res.result != expected:
        dist_to_boundary = float(pt.distance(poly.boundary))
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"booleanPointInPolygon(ignoreBoundary={ignore_boundary}) mismatch: "
                f"turf={turf_res.result}, geos={expected} (dist_to_boundary={dist_to_boundary:.3e})"
            ),
            turf_summary=turf_res.result,
            oracle_summary=expected,
            metrics={"dist_to_boundary": dist_to_boundary, "ignoreBoundary": ignore_boundary},
            rationale=(
                "OGC/Shapely `contains` (ignoreBoundary=true) / `covers` (ignoreBoundary=false) "
                "matches Turf's documented boundary semantics on valid polygons."
            ),
        )
    return EvalResult(Verdict.PASS, "Match")


def evaluate_binary_predicate(
    op: str, payload: dict[str, Any], turf_res: TurfResult
) -> EvalResult:
    try:
        g1, g2 = align_am_shapely_pair(payload["geom1"], payload["geom2"])
    except Exception as exc:
        return EvalResult(Verdict.ORACLE_LIMITATION, f"Shapely parse error: {exc}")

    inputs_valid = g1.is_valid and g2.is_valid

    if not turf_res.ok:
        msg = turf_res.error or ""
        if "not supported" in msg:
            return EvalResult(
                verdict=Verdict.EXPECTED_MODEL_DIFF,
                summary=f"Turf {op} explicitly does not support geometry pair: {msg}",
                rationale="Turf documents/enforces limited geometry-type pairs for booleanContains/booleanWithin.",
            )
        verdict = Verdict.SUSPECTED_TURF_BUG if inputs_valid else Verdict.INVALID_INPUT_DIFF
        return EvalResult(
            verdict=verdict,
            summary=f"Turf {op} threw {turf_res.error_type}: {msg}",
        )

    if not isinstance(turf_res.result, bool):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Non-boolean return value from {op}: {turf_res.result!r}",
        )

    if not inputs_valid:
        return EvalResult(
            verdict=Verdict.INVALID_INPUT_DIFF,
            summary=(
                f"Invalid input geometry ({explain_validity(g1)} | {explain_validity(g2)}); "
                f"turf={turf_res.result}"
            ),
        )

    if op == "booleanContains":
        expected = bool(g1.contains(g2))
        de9im = g1.relate(g2)
    elif op == "booleanWithin":
        expected = bool(g1.within(g2))
        de9im = g1.relate(g2)
    elif op == "booleanIntersects":
        expected = bool(g1.intersects(g2))
        de9im = g1.relate(g2)
    else:
        raise ValueError(f"Unknown binary predicate: {op}")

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
            rationale=(
                f"Turf {op} documents standard OGC DE-9IM semantics; GEOS reports DE-9IM={de9im}."
            ),
        )
    return EvalResult(Verdict.PASS, "Match", metrics={"de9im": de9im})


# ---------------------------------------------------------------------------
# 3. simplify & convex Oracles
# ---------------------------------------------------------------------------


def _check_simplify_geom(
    orig: BaseGeometry, simp: BaseGeometry, tol: float, hq: bool
) -> EvalResult:
    if simp.geom_type != orig.geom_type:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Geometry type changed from {orig.geom_type} to {simp.geom_type}",
        )

    # Pure RDP (hq=True) guarantees Hausdorff <= tol; radial pre-pass + RDP (hq=False) <= 2*tol.
    if orig.is_empty:
        span = 0.0
    else:
        minx, miny, maxx, maxy = orig.bounds
        span = max(abs(maxx - minx), abs(maxy - miny))
    if tol == 0.0:
        hd_limit = 1e-12 * span
    else:
        hd_limit = (tol if hq else 2.0 * tol) * 1.001 + 1e-15 * span

    if isinstance(orig, (LineString, MultiLineString)):
        hd = float(orig.hausdorff_distance(simp))
        geos_simp = orig.simplify(tol, preserve_topology=False)
        geos_hd = float(orig.hausdorff_distance(geos_simp))
        if hd > hd_limit:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"simplify(highQuality={hq}) exceeded bound: "
                    f"hausdorff={hd:.4g} > limit={hd_limit:.4g} (tol={tol:.4g})"
                ),
                metrics={"hausdorff": hd, "geos_hausdorff": geos_hd, "tolerance": tol, "highQuality": hq},
                rationale="Simplification Hausdorff distance must stay within the algorithmic tolerance bound.",
            )
        return EvalResult(
            verdict=Verdict.PASS,
            summary="Match",
            metrics={"hausdorff": hd, "geos_hausdorff": geos_hd},
        )

    if isinstance(orig, (Polygon, MultiPolygon)):
        hd_boundary = float(orig.boundary.hausdorff_distance(simp.boundary))
        # Always enforce tolerance bound BEFORE classifying non-topology-preserving self-intersections
        if hd_boundary > hd_limit:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"Polygon simplify(highQuality={hq}) boundary Hausdorff "
                    f"{hd_boundary:.4g} exceeded limit={hd_limit:.4g} (tol={tol:.4g})"
                ),
                metrics={"boundary_hausdorff": hd_boundary, "tolerance": tol, "highQuality": hq},
            )
        if isinstance(orig, MultiPolygon) and isinstance(simp, MultiPolygon) and len(simp.geoms) != len(orig.geoms):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"MultiPolygon simplify changed member count: {len(orig.geoms)} -> {len(simp.geoms)}",
                metrics={"orig_parts": len(orig.geoms), "simp_parts": len(simp.geoms)},
                rationale="Simplifying a MultiPolygon must preserve its polygon components.",
            )
        exp_holes = count_interior_rings(orig)
        simp_holes = count_interior_rings(simp)
        if simp_holes != exp_holes:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"Polygon simplify altered interior ring (hole) count: "
                    f"simplified={simp_holes}, orig={exp_holes} (boundary_hausdorff={hd_boundary:.4g})"
                ),
                turf_summary={"holes": simp_holes},
                oracle_summary={"holes": exp_holes},
                metrics={
                    "orig_holes": exp_holes,
                    "simp_holes": simp_holes,
                    "boundary_hausdorff": hd_boundary,
                    "tolerance": tol,
                },
                rationale="Turf simplify simplifies each ring independently and must not drop or fabricate holes.",
            )
        if not simp.is_valid and orig.is_valid:
            reason = explain_validity(simp)
            return EvalResult(
                verdict=Verdict.EXPECTED_MODEL_DIFF,
                summary=(
                    f"simplify produced OGC-invalid polygon ({reason}) due to non-topology-preserving "
                    f"2D simplify-js (boundary_hausdorff={hd_boundary:.4g}, tol={tol:.4g})"
                ),
                turf_summary={"valid": False, "reason": reason},
                oracle_summary={"preserve_topology_valid": orig.simplify(tol, preserve_topology=True).is_valid},
                metrics={"boundary_hausdorff": hd_boundary, "tolerance": tol},
                rationale=(
                    "Turf documents using 2D simplify-js (non-topology-preserving RDP), unlike "
                    "GEOS TopologyPreservingSimplifier; ring self-intersection or hole-crossing can occur."
                ),
            )
        return EvalResult(
            verdict=Verdict.PASS,
            summary="Match",
            metrics={"boundary_hausdorff": hd_boundary},
        )

    if isinstance(orig, GeometryCollection):
        assert isinstance(simp, GeometryCollection)
        if len(orig.geoms) != len(simp.geoms):
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"GeometryCollection member count changed: "
                    f"{len(orig.geoms)} -> {len(simp.geoms)}"
                ),
            )
        first_model_diff: EvalResult | None = None
        for idx, (sub_o, sub_s) in enumerate(zip(orig.geoms, simp.geoms)):
            sub_ev = _check_simplify_geom(sub_o, sub_s, tol, hq)
            if sub_ev.verdict == Verdict.SUSPECTED_TURF_BUG:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=f"GeometryCollection[{idx}]: {sub_ev.summary}",
                    metrics=sub_ev.metrics,
                    rationale=sub_ev.rationale,
                )
            if sub_ev.verdict == Verdict.EXPECTED_MODEL_DIFF and first_model_diff is None:
                first_model_diff = EvalResult(
                    verdict=Verdict.EXPECTED_MODEL_DIFF,
                    summary=f"GeometryCollection[{idx}]: {sub_ev.summary}",
                    metrics=sub_ev.metrics,
                    rationale=sub_ev.rationale,
                )
        if first_model_diff is not None:
            return first_model_diff
        return EvalResult(
            verdict=Verdict.PASS,
            summary="Match",
            metrics={"hausdorff": float(orig.hausdorff_distance(simp))},
        )

    return EvalResult(Verdict.PASS, "Match")


def _ring_is_simple_valid(ring: list[list[float]]) -> bool:
    if len(ring) < 4:
        return False
    try:
        lr = LinearRing([(float(p[0]), float(p[1])) for p in ring])
        return bool(lr.is_valid)
    except Exception:
        return False


def _check_simplify_winding(orig_geojson: Any, out_geojson: Any) -> str | None:
    """Check winding preservation per valid feature/component AND per valid individual ring."""
    if (
        isinstance(orig_geojson, dict)
        and isinstance(out_geojson, dict)
        and orig_geojson.get("type") == "FeatureCollection"
        and out_geojson.get("type") == "FeatureCollection"
    ):
        orig_feats = orig_geojson.get("features", [])
        out_feats = out_geojson.get("features", [])
        if len(orig_feats) != len(out_feats):
            return f"FeatureCollection feature count changed ({len(orig_feats)} -> {len(out_feats)})"
        for idx, (of, nf) in enumerate(zip(orig_feats, out_feats)):
            err = _check_simplify_winding(of, nf)
            if err:
                return f"FeatureCollection[{idx}]: {err}"
        return None

    g_orig = unwrap_geometry(orig_geojson)
    g_out = unwrap_geometry(out_geojson)
    if g_orig is None or g_out is None or g_orig.get("type") != g_out.get("type"):
        return None

    gtype = g_orig.get("type")
    if gtype == "Polygon":
        orig_rings = g_orig.get("coordinates", [])
        out_rings = g_out.get("coordinates", [])
        if not orig_rings or not out_rings:
            return None
        if len(orig_rings) != len(out_rings):
            return f"Polygon ring count changed ({len(orig_rings)} -> {len(out_rings)})"
        for idx, (r_o, r_n) in enumerate(zip(orig_rings, out_rings)):
            if not (_ring_is_simple_valid(r_o) and _ring_is_simple_valid(r_n)):
                continue
            s_o = _ring_winding_sign(r_o)
            s_n = _ring_winding_sign(r_n)
            if s_o != 0 and s_n != 0 and s_o != s_n:
                label = "outer ring" if idx == 0 else f"hole[{idx - 1}]"
                return (
                    f"Polygon {label} winding flipped "
                    f"({'CCW->CW' if s_o > 0 else 'CW->CCW'})"
                )
        return None

    if gtype == "MultiPolygon":
        orig_polys = g_orig.get("coordinates", [])
        out_polys = g_out.get("coordinates", [])
        if len(orig_polys) != len(out_polys):
            return f"MultiPolygon member count changed ({len(orig_polys)} -> {len(out_polys)})"
        for p_idx, (op, np_) in enumerate(zip(orig_polys, out_polys)):
            err = _check_simplify_winding(
                {"type": "Polygon", "coordinates": op},
                {"type": "Polygon", "coordinates": np_},
            )
            if err:
                return f"MultiPolygon[{p_idx}]: {err}"
        return None

    if gtype == "GeometryCollection":
        orig_geoms = g_orig.get("geometries", [])
        out_geoms = g_out.get("geometries", [])
        if len(orig_geoms) != len(out_geoms):
            return f"GeometryCollection geometry count changed ({len(orig_geoms)} -> {len(out_geoms)})"
        for idx, (og, ng) in enumerate(zip(orig_geoms, out_geoms)):
            err = _check_simplify_winding(og, ng)
            if err:
                return f"GeometryCollection[{idx}]: {err}"
        return None

    return None


def evaluate_simplify(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    orig_geojson = payload["geom"]
    tol = float(payload.get("tolerance", 1.0))
    hq = bool(payload.get("highQuality", False))

    try:
        orig = to_shapely(orig_geojson)
    except Exception as exc:
        return EvalResult(Verdict.ORACLE_LIMITATION, f"Shapely parse error: {exc}")

    if not turf_res.ok:
        verdict = Verdict.SUSPECTED_TURF_BUG if orig.is_valid else Verdict.INVALID_INPUT_DIFF
        return EvalResult(
            verdict=verdict,
            summary=f"Turf simplify threw {turf_res.error_type}: {turf_res.error}",
        )

    struct_errs = validate_geojson_structure(turf_res.result)
    if struct_errs:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf simplify produced invalid GeoJSON: {struct_errs[0]}",
            metrics={"struct_errors": struct_errs},
            rationale="simplify must preserve valid GeoJSON structure (closed rings >= 4, finite coords).",
        )

    try:
        simp = to_shapely(turf_res.result)
    except Exception as exc:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Shapely could not parse simplified output: {exc}",
        )

    ev = _check_simplify_geom(orig, simp, tol, hq)
    if ev.verdict != Verdict.SUSPECTED_TURF_BUG:
        winding_err = _check_simplify_winding(orig_geojson, turf_res.result)
        if winding_err:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"Turf simplify silently reversed ring winding: {winding_err}",
                rationale="Simplification must preserve ring winding orientation on valid features and rings.",
            )
    return ev


def evaluate_convex(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    pts = extract_all_points(payload["geojson"])
    if not turf_res.ok:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf convex threw {turf_res.error_type}: {turf_res.error}",
        )

    if not pts:
        if turf_res.result is None:
            return EvalResult(Verdict.PASS, "Empty input -> null")
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Empty input returned non-null: {turf_res.result!r}",
        )

    mp = MultiPoint(pts)
    expected = mp.convex_hull

    if expected.geom_type != "Polygon" or expected.area == 0.0:
        if turf_res.result is None:
            return EvalResult(Verdict.PASS, "Degenerate/collinear input -> null")
        struct_errs = validate_geojson_structure(turf_res.result)
        turf_geom = None if struct_errs else to_shapely(turf_res.result)
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Degenerate/collinear points (GEOS hull={expected.geom_type}, area=0) "
                f"returned non-null Polygon (turf_area={turf_geom.area if turf_geom else 'invalid'})"
            ),
            turf_summary={
                "area": float(turf_geom.area) if turf_geom else None,
                "valid": bool(turf_geom.is_valid) if turf_geom else False,
                "struct_errs": struct_errs,
            },
            oracle_summary={"geom_type": expected.geom_type, "area": 0.0},
            rationale=(
                "Collinear or <3 distinct points have no 2D convex hull polygon; "
                "Turf convex documents returning null when a valid polygon cannot be formed."
            ),
        )

    # Expected a non-degenerate 2D polygon hull
    if turf_res.result is None:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf convex returned null for valid non-collinear point set (GEOS hull area={expected.area:.3e})",
            oracle_summary={"area": float(expected.area)},
            rationale="Point set has positive 2D convex hull area in GEOS.",
        )

    struct_errs = validate_geojson_structure(turf_res.result)
    if struct_errs:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf convex returned malformed GeoJSON: {struct_errs[0]}",
        )

    turf_hull = to_shapely(turf_res.result)
    if not isinstance(turf_hull, Polygon):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf convex returned {turf_hull.geom_type}, expected Polygon",
        )
    if not turf_hull.is_valid:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf convex returned OGC-invalid polygon: {explain_validity(turf_hull)}",
        )
    hull_holes = count_interior_rings(turf_hull)
    if hull_holes > 0:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf convex returned polygon with {hull_holes} spurious interior hole(s)",
            turf_summary={"holes": hull_holes, "area": float(turf_hull.area)},
            oracle_summary={"holes": 0, "area": float(expected.area)},
            metrics={"turf_holes": hull_holes},
            rationale="A convex hull is simply connected and can never contain interior holes.",
        )

    ref_area = float(expected.area)
    non_convex_area = float(turf_hull.symmetric_difference(turf_hull.convex_hull).area)
    if non_convex_area > 1e-12 * ref_area:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf convex returned a non-convex (concave) polygon: "
                f"concavity_area={non_convex_area:.3e} (ratio={non_convex_area / ref_area:.3e})"
            ),
            metrics={
                "concavity_area": non_convex_area,
                "concavity_ratio": non_convex_area / ref_area,
                "expected_area": ref_area,
                "turf_area": float(turf_hull.area),
            },
            rationale="A convex hull output must itself be strictly convex.",
        )

    sym_area = float(expected.symmetric_difference(turf_hull).area)
    rel_err = sym_area / ref_area if ref_area > 0.0 else (0.0 if sym_area == 0.0 else 1.0)
    # Also check all input points are covered within tight scale-relative fp tolerance
    max_outside_dist = max(float(Point(p).distance(turf_hull)) for p in pts)
    minx, miny, maxx, maxy = expected.bounds
    span = max(abs(maxx - minx), abs(maxy - miny))
    scale = max(span, 1e-15)

    if rel_err > 1e-9 or max_outside_dist > 1e-9 * scale:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf convex hull disagrees with GEOS: rel_sym_diff={rel_err:.3e}, "
                f"max_outside_dist={max_outside_dist:.3e}"
            ),
            metrics={
                "rel_sym_diff": rel_err,
                "max_outside_dist": max_outside_dist,
                "expected_area": float(expected.area),
                "turf_area": float(turf_hull.area),
            },
        )

    winding_err = check_rfc7946_winding(turf_res.result)
    if winding_err:
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                "Matches GEOS convex hull; outer ring is CW "
                "(known concaveman/snapshot convention per DECISIONS.md)"
            ),
            metrics={
                "rel_sym_diff": rel_err,
                "max_outside_dist": max_outside_dist,
                "winding_error": winding_err,
            },
            rationale=(
                "DECISIONS.md: @turf/convex CW output from concaveman is locked in existing "
                "test snapshots; differs from RFC 7946 §3.1.6 CCW exterior ring convention."
            ),
        )

    return EvalResult(
        verdict=Verdict.PASS,
        summary="Match",
        metrics={"rel_sym_diff": rel_err, "max_outside_dist": max_outside_dist},
    )


# ---------------------------------------------------------------------------
# 4. buffer Oracle (Spherical AEQD + GEOS same-model + geodesic boundary check)
# ---------------------------------------------------------------------------


def _bbox_center(geom: BaseGeometry) -> tuple[float, float]:
    minx, miny, maxx, maxy = geom.bounds
    return ((minx + maxx) / 2.0, (miny + maxy) / 2.0)


def _aeqd_forward(
    lon_deg: float, lat_deg: float, lon0_deg: float, lat0_deg: float
) -> tuple[float, float]:
    """Spherical Azimuthal Equidistant projection matching d3-geo geoAzimuthalEquidistant."""
    lam = math.radians(lon_deg - lon0_deg)
    phi = math.radians(lat_deg)
    phi0 = math.radians(lat0_deg)
    sin_phi0 = math.sin(phi0)
    cos_phi0 = math.cos(phi0)
    sin_phi = math.sin(phi)
    cos_phi = math.cos(phi)
    cos_lam = math.cos(lam)
    u = cos_phi * math.sin(lam)
    v = cos_phi0 * sin_phi - sin_phi0 * cos_phi * cos_lam
    sin_c = math.hypot(u, v)
    cos_c = sin_phi0 * sin_phi + cos_phi0 * cos_phi * cos_lam
    if sin_c < 1e-15:
        if cos_c < 0.0:
            if sin_c > 0.0:
                scale = TURF_EARTH_RADIUS_M * math.pi
                return ((u / sin_c) * scale, (v / sin_c) * scale)
            return (TURF_EARTH_RADIUS_M * math.pi, 0.0)
        return (TURF_EARTH_RADIUS_M * u, TURF_EARTH_RADIUS_M * v)
    # Note: d3-geo screen coordinates have +y downward (south), while math AEQD has +y north;
    # symmetric area/buffer shapes are identical up to y-reflection.
    c = math.atan2(sin_c, cos_c)
    scale = TURF_EARTH_RADIUS_M * c
    return ((u / sin_c) * scale, (v / sin_c) * scale)


def units_to_meters(value: float, units: str) -> float:
    factors = {
        "meters": 1.0,
        "metres": 1.0,
        "m": 1.0,
        "millimeters": 0.001,
        "millimetres": 0.001,
        "mm": 0.001,
        "centimeters": 0.01,
        "centimetres": 0.01,
        "cm": 0.01,
        "kilometers": 1000.0,
        "kilometres": 1000.0,
        "km": 1000.0,
        "miles": 1609.344,
        "mi": 1609.344,
        "nauticalmiles": 1852.0,
        "nmi": 1852.0,
        "inches": 0.0254,
        "in": 0.0254,
        "yards": 0.9144,
        "yd": 0.9144,
        "feet": 0.3048,
        "ft": 0.3048,
        "radians": TURF_EARTH_RADIUS_M,
        "rad": TURF_EARTH_RADIUS_M,
        "degrees": TURF_EARTH_RADIUS_M * math.pi / 180.0,
        "deg": TURF_EARTH_RADIUS_M * math.pi / 180.0,
    }
    if units not in factors:
        raise ValueError(f"Unsupported unit in oracle: {units}")
    return value * factors[units]


# Spherical buffer domain limits matching @turf/buffer:
# - positive radius >= pi * R / 2 (~10,007.557 km) exceeds a hemisphere and inverts lon/lat winding
# - AEQD open disk < pi * R (~20,015.114 km) avoids antipodal fold-over
BUFFER_MAX_RADIUS_M = (math.pi * TURF_EARTH_RADIUS_M) / 2.0
BUFFER_MAX_AZIMUTHAL_M = math.pi * TURF_EARTH_RADIUS_M
BUFFER_MAX_DISTANCE_M = 1e12
BUFFER_REL_SYM_DIFF_TOL = 1e-5
BUFFER_MAX_RADIAL_REL_TOL = 1e-5


def _aeqd_inverse(
    x: float, y: float, lon0_deg: float, lat0_deg: float
) -> tuple[float, float]:
    """Inverse spherical Azimuthal Equidistant projection matching _aeqd_forward."""
    rho = math.hypot(x, y)
    if rho < 1e-12:
        return (lon0_deg, lat0_deg)
    c = rho / TURF_EARTH_RADIUS_M
    sin_c = math.sin(c)
    cos_c = math.cos(c)
    phi0 = math.radians(lat0_deg)
    sin_phi0 = math.sin(phi0)
    cos_phi0 = math.cos(phi0)
    sin_phi = max(-1.0, min(1.0, cos_c * sin_phi0 + (y * sin_c * cos_phi0) / rho))
    phi = math.asin(sin_phi)
    lam = math.atan2(x * sin_c, rho * cos_phi0 * cos_c - y * sin_phi0 * sin_c)
    raw_lon = lon0_deg + math.degrees(lam)
    lon = raw_lon if -180.0 <= raw_lon <= 180.0 else ((raw_lon + 180.0) % 360.0) - 180.0
    return (lon, math.degrees(phi))


def _aeqd_geom_within_disk(
    geom: BaseGeometry, max_radius_m: float = BUFFER_MAX_AZIMUTHAL_M
) -> bool:
    """Return True iff every coordinate of geom lies strictly inside the AEQD open disk."""
    if geom.is_empty:
        return True
    if isinstance(geom, Polygon):
        rings = [geom.exterior, *geom.interiors]
        return all(
            math.hypot(float(x), float(y)) < max_radius_m
            for ring in rings
            for x, y, *_ in ring.coords
        )
    if isinstance(geom, (MultiPolygon, GeometryCollection)):
        return all(_aeqd_geom_within_disk(sub, max_radius_m) for sub in geom.geoms)
    if hasattr(geom, "coords"):
        return all(
            math.hypot(float(x), float(y)) < max_radius_m
            for x, y, *_ in geom.coords
        )
    if hasattr(geom, "geoms"):
        return all(_aeqd_geom_within_disk(sub, max_radius_m) for sub in geom.geoms)
    return True


def _signed_ring_area_local_2d(ring: list[list[float]]) -> float:
    """Origin-translated 2D shoelace signed area (>0 CCW, <0 CW) avoiding float cancellation."""
    if len(ring) < 4:
        return 0.0
    x0, y0 = float(ring[0][0]), float(ring[0][1])
    total = 0.0
    for i in range(len(ring) - 1):
        x1, y1 = float(ring[i][0]) - x0, float(ring[i][1]) - y0
        x2, y2 = float(ring[i + 1][0]) - x0, float(ring[i + 1][1]) - y0
        total += x1 * y2 - x2 * y1
    return 0.5 * total


def _ring_max_lon_jump_single(ring: list[list[float]]) -> float:
    max_jump = 0.0
    for i in range(len(ring) - 1):
        jump = abs(float(ring[i + 1][0]) - float(ring[i][0]))
        if jump > max_jump:
            max_jump = jump
    return max_jump


_GL5_NODES = (
    0.046910077030668004,
    0.23076534494715845,
    0.5,
    0.7692346550528415,
    0.953089922969332,
)
_GL5_WEIGHTS = (
    0.11846344252809454,
    0.23931433524968324,
    0.28444444444444444,
    0.23931433524968324,
    0.11846344252809454,
)
_POLE_BOUNDARY_EPS = 1e-12
_GEO_UNIT_SPHERE = Geodesic(1.0, 0.0)


def _aeqd_area_weight(rho2: float) -> float:
    """Smooth spherical area weight (1 - cos(rho)) / rho^2 on the AEQD open disk."""
    if rho2 < 1e-8:
        return 0.5 - rho2 / 24.0 + (rho2 * rho2) / 720.0
    rho = math.sqrt(rho2)
    half_sin = math.sin(0.5 * rho)
    return (2.0 * half_sin * half_sin) / rho2


def _aeqd_ring_spherical_area(aeqd_ring: list[tuple[float, float]]) -> float:
    """Exact signed spherical solid angle (sr) of a math-AEQD ring via shifted Stokes' theorem."""
    if len(aeqd_ring) < 4:
        return 0.0
    inv_r = 1.0 / TURF_EARTH_RADIUS_M
    x0, y0 = aeqd_ring[0]
    rx0 = x0 * inv_r
    ry0 = y0 * inv_r
    w0 = _aeqd_area_weight(rx0 * rx0 + ry0 * ry0)
    total = 0.0
    for i in range(len(aeqd_ring) - 1):
        u1 = (aeqd_ring[i][0] - x0) * inv_r
        v1 = (aeqd_ring[i][1] - y0) * inv_r
        u2 = (aeqd_ring[i + 1][0] - x0) * inv_r
        v2 = (aeqd_ring[i + 1][1] - y0) * inv_r
        cross_local = u1 * v2 - v1 * u2
        cross_shift = rx0 * (v2 - v1) - ry0 * (u2 - u1)
        if cross_local == 0.0 and cross_shift == 0.0:
            continue
        du = u2 - u1
        dv = v2 - v1
        avg_w = 0.0
        avg_dw = 0.0
        for t, w in zip(_GL5_NODES, _GL5_WEIGHTS):
            rx = rx0 + u1 + du * t
            ry = ry0 + v1 + dv * t
            wt = _aeqd_area_weight(rx * rx + ry * ry)
            avg_w += w * wt
            avg_dw += w * (wt - w0)
        total += cross_local * avg_w + cross_shift * avg_dw
    return total


def _point_strictly_in_ring_2d(
    px: float, py: float, ring_rad: list[tuple[float, float]]
) -> bool:
    eps2 = _POLE_BOUNDARY_EPS * _POLE_BOUNDARY_EPS
    winding = 0
    for i in range(len(ring_rad) - 1):
        x1, y1 = ring_rad[i]
        x2, y2 = ring_rad[i + 1]
        dx = x2 - x1
        dy = y2 - y1
        len2 = dx * dx + dy * dy
        if len2 == 0.0:
            ex = px - x1
            ey = py - y1
            d2 = ex * ex + ey * ey
        else:
            t = ((px - x1) * dx + (py - y1) * dy) / len2
            if t < 0.0:
                t = 0.0
            elif t > 1.0:
                t = 1.0
            ex = px - (x1 + t * dx)
            ey = py - (y1 + t * dy)
            d2 = ex * ex + ey * ey
        if d2 <= eps2:
            return False
        cross = dx * (py - y1) - (px - x1) * dy
        if y1 <= py:
            if y2 > py and cross > 0.0:
                winding += 1
        else:
            if y2 <= py and cross < 0.0:
                winding -= 1
    return winding != 0


def _aeqd_ring_encloses_both_poles(
    aeqd_ring: list[tuple[float, float]], lat0: float
) -> bool:
    half_pi = math.pi / 2.0
    phi0 = math.radians(lat0)
    if phi0 <= -half_pi + _POLE_BOUNDARY_EPS or phi0 >= half_pi - _POLE_BOUNDARY_EPS:
        return False
    inv_r = 1.0 / TURF_EARTH_RADIUS_M
    ring_rad = [(x * inv_r, y * inv_r) for x, y in aeqd_ring]
    return _point_strictly_in_ring_2d(
        0.0, half_pi - phi0, ring_rad
    ) and _point_strictly_in_ring_2d(0.0, -(half_pi + phi0), ring_rad)


def _aeqd_ring_span_rad(aeqd_ring: list[tuple[float, float]]) -> float:
    inv_r = 1.0 / TURF_EARTH_RADIUS_M
    xs = [x for x, _ in aeqd_ring]
    ys = [y for _, y in aeqd_ring]
    return max(max(xs) - min(xs), max(ys) - min(ys)) * inv_r


def _ring_planar_spherical_area(ring: list[list[float]]) -> float:
    total = 0.0
    for i in range(len(ring) - 1):
        l1 = math.radians(float(ring[i][0]))
        p1 = math.radians(float(ring[i][1]))
        l2 = math.radians(float(ring[i + 1][0]))
        p2 = math.radians(float(ring[i + 1][1]))
        dl = l2 - l1
        if dl == 0.0:
            continue
        half_dp = 0.5 * (p2 - p1)
        sinc = (
            1.0 - (half_dp * half_dp) / 6.0
            if abs(half_dp) < 1e-8
            else math.sin(half_dp) / half_dp
        )
        total -= dl * math.sin(0.5 * (p1 + p2)) * sinc
    return total


def _is_pure_planar_chord_ring(ring: list[list[float]]) -> bool:
    """Return True if a >180 deg lon-jump ring is an AEQD wide-line/polygon buffer chord across lon=0 joined to circular endcaps."""
    n = len(ring) - 1
    if n < 5:
        return False
    jumps = [i for i in range(n) if abs(float(ring[i + 1][0]) - float(ring[i][0])) > 180.0]
    if not jumps:
        return False
    inv_r = 1.0 / TURF_EARTH_RADIUS_M
    lons = [float(p[0]) for p in ring[:-1]]
    lats = [float(p[1]) for p in ring[:-1]]
    lon0 = 0.5 * (min(lons) + max(lons))
    lat0 = 0.5 * (min(lats) + max(lats))
    aeqd = [_aeqd_forward(float(p[0]), float(p[1]), lon0, lat0) for p in ring]
    if not LinearRing(aeqd).is_simple:
        return False
    a2d0 = _signed_ring_area_local_2d([[x * inv_r, y * inv_r] for x, y in aeqd])
    if a2d0 == 0.0:
        return False
    sph0 = _aeqd_ring_spherical_area(aeqd)
    if abs(sph0) >= 2.0 * math.pi or _aeqd_ring_encloses_both_poles(aeqd, lat0):
        return False

    def _cap_arc_matches(
        v_chord: tuple[float, float],
        v_cap1: tuple[float, float],
        v_cap2: tuple[float, float],
        entering: bool,
    ) -> bool:
        l_ch = math.hypot(v_chord[0], v_chord[1])
        l1 = math.hypot(v_cap1[0], v_cap1[1])
        l2 = math.hypot(v_cap2[0], v_cap2[1])
        if l_ch <= 1e-12 or l1 <= 1e-12 or l2 <= 1e-12 or l_ch <= 1.5 * l1:
            return False
        if entering:
            cross1 = v_cap1[0] * v_chord[1] - v_cap1[1] * v_chord[0]
            cross2 = v_cap2[0] * v_cap1[1] - v_cap2[1] * v_cap1[0]
        else:
            cross1 = v_chord[0] * v_cap1[1] - v_chord[1] * v_cap1[0]
            cross2 = v_cap1[0] * v_cap2[1] - v_cap1[1] * v_cap2[0]
        if cross1 * a2d0 <= 0.0 or cross2 * a2d0 <= 0.0:
            return False
        c1 = max(-1.0, min(1.0, (v_chord[0] * v_cap1[0] + v_chord[1] * v_cap1[1]) / (l_ch * l1)))
        c2 = max(-1.0, min(1.0, (v_cap1[0] * v_cap2[0] + v_cap1[1] * v_cap2[1]) / (l1 * l2)))
        t1 = math.acos(c1)
        t2 = math.acos(c2)
        if t1 <= 1e-6:
            return False
        ratio = l1 / l2
        if (
            0.85 <= ratio <= 1.18
            and t1 <= math.pi / 4.0 + 0.05
            and abs(t2 - 2.0 * t1) <= 0.15 * t2 + 1e-4
        ):
            return True
        # steps=1 single-chord bevel corner on a buffered Polygon: short bevel chord meets both
        # adjacent long polygon sides at tightly matched half-turn angles t1 ~= t2 (turn <= ~135 deg).
        return (
            l1 < 0.08 * l_ch
            and l1 < 0.38 * l2
            and t1 <= 3.0 * math.pi / 8.0 + 0.05
            and abs(t1 - t2) <= min(0.0025, 0.02 * (t1 + t2)) + 1e-4
        )

    for i in jumps:
        p_m2 = aeqd[(i - 2) % n]
        p_m1 = aeqd[(i - 1) % n]
        p0 = aeqd[i]
        p1 = aeqd[(i + 1) % n]
        p2 = aeqd[(i + 2) % n]
        p3 = aeqd[(i + 3) % n]
        v_cur = (p1[0] - p0[0], p1[1] - p0[1])
        next_ok = _cap_arc_matches(
            v_cur,
            (p2[0] - p1[0], p2[1] - p1[1]),
            (p3[0] - p2[0], p3[1] - p2[1]),
            entering=False,
        )
        prev_ok = _cap_arc_matches(
            v_cur,
            (p0[0] - p_m1[0], p0[1] - p_m1[1]),
            (p_m1[0] - p_m2[0], p_m1[1] - p_m2[1]),
            entering=True,
        )
        if not (next_ok or prev_ok):
            return False
    return True


def _ring_has_antipodal_vertices(ring: list[list[float]]) -> bool:
    """Return True if any two vertices of ring are antipodal on the unit sphere (dot <= -1 + 1e-9)."""
    pts: list[tuple[float, float, float, float]] = []
    for p in ring[:-1]:
        lon_d = float(p[0])
        lat_d = float(p[1])
        lr = math.radians(lon_d)
        pr = math.radians(lat_d)
        cp = math.cos(pr)
        pts.append((lat_d, cp * math.cos(lr), cp * math.sin(lr), math.sin(pr)))
    pts.sort(key=lambda item: item[0])
    m = len(pts)
    lo = m - 1
    for i in range(m):
        lat_i, x1, y1, z1 = pts[i]
        target = -lat_i
        while lo > i and pts[lo - 1][0] >= target - 0.005:
            lo -= 1
        j = lo if lo > i else i + 1
        while j < m and pts[j][0] <= target + 0.005:
            if x1 * pts[j][1] + y1 * pts[j][2] + z1 * pts[j][3] <= -1.0 + 1e-9:
                return True
            j += 1
    return False


def _ring_3d_centroid_lonlat(ring: list[list[float]]) -> tuple[float, float] | None:
    """Return (lon_deg, lat_deg) of the 3D unit-vector centroid of ring vertices, or None if degenerate."""
    pts = ring[:-1] if len(ring) > 1 else ring
    if not pts:
        return None
    sx = 0.0
    sy = 0.0
    sz = 0.0
    for p in pts:
        lon_r = math.radians(float(p[0]))
        lat_r = math.radians(float(p[1]))
        cos_lat = math.cos(lat_r)
        sx += cos_lat * math.cos(lon_r)
        sy += cos_lat * math.sin(lon_r)
        sz += math.sin(lat_r)
    norm = math.sqrt(sx * sx + sy * sy + sz * sz)
    if norm <= 1e-9:
        return None
    c_lon = math.degrees(math.atan2(sy, sx))
    c_lat = math.degrees(math.asin(max(-1.0, min(1.0, sz / norm))))
    return (c_lon, c_lat)


def _aeqd_ring_overflows_hemisphere(
    aeqd_ring: list[tuple[float, float]],
    lat0: float,
) -> bool:
    """Return True if a math-AEQD exterior ring overflows a hemisphere or encloses both poles."""
    if len(aeqd_ring) < 4:
        return False
    inv_r = 1.0 / TURF_EARTH_RADIUS_M
    max_rho = max(math.hypot(x * inv_r, y * inv_r) for x, y in aeqd_ring)
    if max_rho < math.pi / 2.0:
        return False
    return abs(_aeqd_ring_spherical_area(aeqd_ring)) >= 2.0 * math.pi or _aeqd_ring_encloses_both_poles(
        aeqd_ring, lat0
    )


def _aeqd_wide_edge_is_non_antimeridian(
    ax: float,
    ay: float,
    a_lon: float,
    bx: float,
    by: float,
    b_lon: float,
    lon0: float,
    lat0: float,
    depth: int,
) -> bool:
    if abs(b_lon - a_lon) <= 180.0:
        return True
    if depth >= 8:
        return False
    mx = 0.5 * (ax + bx)
    my = 0.5 * (ay + by)
    if (mx == ax and my == ay) or (mx == bx and my == by):
        return False
    mlon, mlat = _aeqd_inverse(mx, my, lon0, lat0)
    if not (math.isfinite(mlon) and math.isfinite(mlat)) or abs(mlat) >= 90.0 - 1e-9:
        return False
    lo = min(a_lon, b_lon)
    hi = max(a_lon, b_lon)
    if not (lo < mlon < hi):
        return False
    return _aeqd_wide_edge_is_non_antimeridian(
        ax, ay, a_lon, mx, my, mlon, lon0, lat0, depth + 1
    ) and _aeqd_wide_edge_is_non_antimeridian(
        mx, my, mlon, bx, by, b_lon, lon0, lat0, depth + 1
    )


def _aeqd_wide_ring_is_non_antimeridian(
    aeqd_ring: list[tuple[float, float]],
    ring: list[list[float]],
    lon0: float,
    lat0: float,
) -> bool:
    """Return True if every >180 deg lon-jump edge of an AEQD ring stays strictly between endpoint longitudes."""
    n = min(len(aeqd_ring), len(ring)) - 1
    for i in range(n):
        a_lon = float(ring[i][0])
        b_lon = float(ring[i + 1][0])
        if abs(b_lon - a_lon) <= 180.0:
            continue
        if not _aeqd_wide_edge_is_non_antimeridian(
            aeqd_ring[i][0],
            aeqd_ring[i][1],
            a_lon,
            aeqd_ring[i + 1][0],
            aeqd_ring[i + 1][1],
            b_lon,
            lon0,
            lat0,
            0,
        ):
            return False
    return True


def _check_single_ring_rfc7946_winding(
    ring: list[list[float]],
    is_hole: bool,
    prefix: str,
    lon0: float | None = None,
    lat0: float | None = None,
) -> str | None:
    if len(ring) < 4:
        return None
    two_pi = 2.0 * math.pi

    if lon0 is not None and lat0 is not None:
        inv_r = 1.0 / TURF_EARTH_RADIUS_M
        proj_lon0, proj_lat0 = lon0, lat0
        aeqd_ring = [
            _aeqd_forward(float(p[0]), float(p[1]), proj_lon0, proj_lat0) for p in ring
        ]
        max_rho = max(math.hypot(x * inv_r, y * inv_r) for x, y in aeqd_ring)
        # If any vertex hits/touches the antipodal singularity of (lon0, lat0), re-center on
        # the ring's own 3D centroid to avoid antipodal fold/sign inversion; if still singular,
        # fall through to standalone spherical checks.
        use_projected = True
        if max_rho >= math.pi - 1e-6:
            centroid = _ring_3d_centroid_lonlat(ring)
            if centroid is not None:
                c_lon, c_lat = centroid
                cand_ring = [
                    _aeqd_forward(float(p[0]), float(p[1]), c_lon, c_lat) for p in ring
                ]
                cand_max_rho = max(math.hypot(x * inv_r, y * inv_r) for x, y in cand_ring)
                if cand_max_rho < math.pi - 1e-6:
                    aeqd_ring = cand_ring
                    max_rho = cand_max_rho
                    proj_lon0, proj_lat0 = c_lon, c_lat
                else:
                    use_projected = False
            else:
                use_projected = False

        if use_projected:
            unproj_max_jump = _ring_max_lon_jump_single(ring)
            unproj_area_2d = _signed_ring_area_local_2d(ring)
            unproj_non_am = (
                unproj_max_jump <= 180.0
                or _aeqd_wide_ring_is_non_antimeridian(aeqd_ring, ring, proj_lon0, proj_lat0)
            )
            if max_rho < math.pi / 2.0:
                aeqd_area_2d = _signed_ring_area_local_2d([[x, y] for x, y in aeqd_ring])
                if not is_hole:
                    if aeqd_area_2d < 0.0 or (unproj_non_am and unproj_area_2d < 0.0):
                        return (
                            f"{prefix} outer ring violates RFC 7946 spherical winding "
                            f"(aeqdArea={aeqd_area_2d:.6g}, lonlatArea={unproj_area_2d:.6g}, expected CCW > 0)"
                        )
                else:
                    if aeqd_area_2d > 0.0 or (unproj_non_am and unproj_area_2d > 0.0):
                        return (
                            f"{prefix} violates RFC 7946 spherical winding "
                            f"(aeqdArea={aeqd_area_2d:.6g}, lonlatArea={unproj_area_2d:.6g}, expected CW < 0)"
                        )
                return None

            sph_aeqd = _aeqd_ring_spherical_area(aeqd_ring)
            span_rad = _aeqd_ring_span_rad(aeqd_ring)
            rel_eps = 1e-12 * span_rad * span_rad
            bipolar = _aeqd_ring_encloses_both_poles(aeqd_ring, proj_lat0)
            if not is_hole:
                unproj_inverted = unproj_non_am and unproj_area_2d < 0.0
                if sph_aeqd < -rel_eps or sph_aeqd >= two_pi or bipolar or unproj_inverted:
                    return (
                        f"{prefix} outer ring violates RFC 7946 spherical winding "
                        f"(aeqdSphericalArea={sph_aeqd:.6g} sr, bipolar={bipolar}, "
                        f"unprojInverted={unproj_inverted}, expected in (0, 2*pi))"
                    )
            else:
                sph_aeqd_rev = -sph_aeqd
                unproj_inverted = unproj_non_am and unproj_area_2d > 0.0
                if sph_aeqd_rev < -rel_eps or sph_aeqd_rev >= two_pi or bipolar or unproj_inverted:
                    return (
                        f"{prefix} violates RFC 7946 spherical winding "
                        f"(reversed aeqdSphericalArea={sph_aeqd_rev:.6g} sr, bipolar={bipolar}, "
                        f"unprojInverted={unproj_inverted}, expected CW hole)"
                    )
            return None

    # Standalone mode (no AEQD projection center)
    max_jump = _ring_max_lon_jump_single(ring)
    if max_jump <= 180.0:
        area_2d = _signed_ring_area_local_2d(ring)
        if not is_hole and area_2d < 0.0:
            return (
                f"{prefix} outer ring violates RFC 7946 winding "
                f"(CW signedArea={area_2d:.6g}, expected CCW > 0)"
            )
        if is_hole and area_2d > 0.0:
            return (
                f"{prefix} violates RFC 7946 winding "
                f"(CCW signedArea={area_2d:.6g}, expected CW < 0)"
            )
        sph_cyl = _ring_planar_spherical_area(ring)
        if abs(sph_cyl) >= two_pi:
            return (
                f"{prefix} violates RFC 7946 spherical winding "
                f"(planarSphericalArea={sph_cyl:.6g} sr, expected < 2*pi)"
            )
        return None

    if _is_pure_planar_chord_ring(ring):
        lons = [float(p[0]) for p in ring[:-1]]
        lats = [float(p[1]) for p in ring[:-1]]
        c_lon0 = 0.5 * (min(lons) + max(lons))
        c_lat0 = 0.5 * (min(lats) + max(lats))
        aeqd0 = [_aeqd_forward(float(p[0]), float(p[1]), c_lon0, c_lat0) for p in ring]
        sph0 = _aeqd_ring_spherical_area(aeqd0)
        span0 = _aeqd_ring_span_rad(aeqd0)
        rel_eps0 = 1e-12 * span0 * span0
        signed0 = sph0 if not is_hole else -sph0
        if signed0 < -rel_eps0 or signed0 >= two_pi:
            return (
                f"{prefix} {'outer ring ' if not is_hole else ''}violates RFC 7946 spherical winding "
                f"(planarChordSphericalArea={signed0:.6g} sr, expected in (0, 2*pi))"
            )
        return None

    ring_360 = [[(float(p[0]) + 360.0) % 360.0, float(p[1])] for p in ring]
    if _ring_max_lon_jump_single(ring_360) <= 180.0:
        area_360 = _signed_ring_area_local_2d(ring_360)
        if not is_hole and area_360 < 0.0:
            return (
                f"{prefix} outer ring violates RFC 7946 antimeridian winding "
                f"(CW signedArea360={area_360:.6g}, expected CCW > 0)"
            )
        if is_hole and area_360 > 0.0:
            return (
                f"{prefix} violates RFC 7946 antimeridian winding "
                f"(CCW signedArea360={area_360:.6g}, expected CW < 0)"
            )
        sph_cyl_360 = _ring_planar_spherical_area(ring_360)
        if abs(sph_cyl_360) >= two_pi:
            return (
                f"{prefix} violates RFC 7946 spherical winding "
                f"(antimeridianSphericalArea={sph_cyl_360:.6g} sr, expected < 2*pi)"
            )
        return None

    # Polar-enclosing ring (wraps around 0 and +/-180): evaluate via nearer-pole AEQD shifted-Stokes
    def _eval_polar(lat_pole: float) -> tuple[bool, float]:
        aeqd_p = [_aeqd_forward(float(p[0]), float(p[1]), 0.0, lat_pole) for p in ring]
        span = _aeqd_ring_span_rad(aeqd_p)
        if span <= 1e-15:
            return True, 0.0
        a = _aeqd_ring_spherical_area(aeqd_p)
        signed = a if not is_hole else -a
        rel_eps = 1e-12 * span * span
        return (-rel_eps <= signed < two_pi), signed

    min_lat = min(float(p[1]) for p in ring)
    max_lat = max(float(p[1]) for p in ring)
    dist_np = 90.0 - min_lat
    dist_sp = 90.0 + max_lat
    if dist_np <= 90.0 + 1e-9 and dist_sp > 90.0 + 1e-9:
        ok, signed_sph = _eval_polar(90.0)
    elif dist_sp <= 90.0 + 1e-9 and dist_np > 90.0 + 1e-9:
        ok, signed_sph = _eval_polar(-90.0)
    else:
        ok_np, s_np = _eval_polar(90.0)
        ok_sp, s_sp = _eval_polar(-90.0)
        if dist_np <= 90.0 + 1e-9 and dist_sp <= 90.0 + 1e-9:
            ok = ok_np or ok_sp
            signed_sph = max(s_np, s_sp)
        elif s_np * s_sp >= 0.0:
            # A valid single-pole ring has complementary opposite-sign areas in NP vs SP AEQD;
            # same-sign nonzero areas in both polar charts indicate a bipolar/non-polar wrap across 0 and +/-180.
            if s_np * s_sp > 0.0:
                ok = False
                signed_sph = s_np if abs(s_np) >= abs(s_sp) else s_sp
            else:
                ok = ok_np and ok_sp
                signed_sph = s_np if not ok_np else s_sp
        elif (abs(s_np) < two_pi) != (abs(s_sp) < two_pi):
            ok, signed_sph = (ok_np, s_np) if abs(s_np) < two_pi else (ok_sp, s_sp)
        else:
            # Both polar charts have |area| < 2*pi with opposite signs (back-hemisphere AEQD chord bowing
            # on valid single-pole buffers vs antipodal/hemisphere-spanning diamonds).
            if _ring_has_antipodal_vertices(ring):
                ok = False
                signed_sph = s_np if not ok_np else s_sp
            else:
                pa = _GEO_UNIT_SPHERE.Polygon(False)
                for p in ring[:-1]:
                    pa.AddPoint(float(p[1]), float(p[0]))
                _, _, geo_area = pa.Compute(False, True)
                signed_geo = geo_area if not is_hole else -geo_area
                ok = 0.0 <= signed_geo < two_pi - 1e-9
                signed_sph = signed_geo
    if not ok:
        return (
            f"{prefix} violates RFC 7946 polar spherical winding "
            f"(polarSphericalArea={signed_sph:.6g} sr, expected in (0, 2*pi))"
        )
    return None


def _check_rfc7946_winding(
    geojson: Any, lon0: float | None = None, lat0: float | None = None
) -> str | None:
    """Verify RFC 7946 section 3.1.6 winding (outer CCW, holes CW) including antimeridian/polar rings.

    Standalone mode uses a local tangent heuristic for >180 deg lon-jump rings; callers with a projection center should pass lon0, lat0.
    """
    if not isinstance(geojson, dict):
        return None
    gtype = geojson.get("type")
    if gtype == "FeatureCollection":
        for idx, feat in enumerate(geojson.get("features", [])):
            err = _check_rfc7946_winding(feat, lon0=lon0, lat0=lat0)
            if err:
                return f"FeatureCollection[{idx}]: {err}"
        return None
    if gtype == "Feature":
        return _check_rfc7946_winding(geojson.get("geometry"), lon0=lon0, lat0=lat0)
    if gtype == "GeometryCollection":
        for idx, sub in enumerate(geojson.get("geometries", [])):
            err = _check_rfc7946_winding(sub, lon0=lon0, lat0=lat0)
            if err:
                return f"GeometryCollection[{idx}]: {err}"
        return None
    if gtype == "Polygon":
        polys = [geojson.get("coordinates", [])]
    elif gtype == "MultiPolygon":
        polys = geojson.get("coordinates", [])
    else:
        return None

    for p_idx, rings in enumerate(polys):
        if not rings:
            continue
        prefix = f"MultiPolygon[{p_idx}]" if gtype == "MultiPolygon" else "Polygon"
        err = _check_single_ring_rfc7946_winding(
            rings[0], is_hole=False, prefix=prefix, lon0=lon0, lat0=lat0
        )
        if err:
            return err
        for h_idx, hole in enumerate(rings[1:]):
            err = _check_single_ring_rfc7946_winding(
                hole, is_hole=True, prefix=f"{prefix} hole[{h_idx}]", lon0=lon0, lat0=lat0
            )
            if err:
                return err
    return None


_BUFFER_DENSIFY_STEPS_DEG = (1.0, 0.25, 0.0625)
_BUFFER_MAX_DENSIFIED_VERTICES = 20000
_BUFFER_MAX_ADAPTIVE_ROUNDS = 24


def _densify_ring_lonlat(ring: list[list[float]], max_step_deg: float) -> list[list[float]]:
    out: list[list[float]] = [[float(ring[0][0]), float(ring[0][1])]]
    for i in range(len(ring) - 1):
        x1, y1 = float(ring[i][0]), float(ring[i][1])
        x2, y2 = float(ring[i + 1][0]), float(ring[i + 1][1])
        span = max(abs(x2 - x1), abs(y2 - y1))
        n = math.ceil(span / max_step_deg) if span > max_step_deg else 1
        for k in range(1, n):
            t = k / n
            out.append([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t])
        out.append([x2, y2])
    return out


def _densify_polygonal_dict(geom: dict[str, Any], max_step_deg: float) -> dict[str, Any]:
    gtype = geom.get("type")
    if gtype == "Polygon":
        return {
            "type": "Polygon",
            "coordinates": [_densify_ring_lonlat(r, max_step_deg) for r in geom.get("coordinates", [])],
        }
    if gtype == "MultiPolygon":
        return {
            "type": "MultiPolygon",
            "coordinates": [
                [_densify_ring_lonlat(r, max_step_deg) for r in poly]
                for poly in geom.get("coordinates", [])
            ],
        }
    return geom


def _is_buffer_collection(geojson: Any) -> bool:
    if not isinstance(geojson, dict):
        return False
    gtype = geojson.get("type")
    if gtype in ("FeatureCollection", "GeometryCollection"):
        return True
    if gtype == "Feature":
        geom = geojson.get("geometry")
        return isinstance(geom, dict) and geom.get("type") == "GeometryCollection"
    return False


def _flatten_buffer_members(geojson: Any) -> list[dict[str, Any]]:
    """Flatten FeatureCollection/GeometryCollection/Feature<GC> into leaf geometries in @turf/buffer order."""
    if not isinstance(geojson, dict):
        return []
    gtype = geojson.get("type")
    if gtype == "FeatureCollection":
        out: list[dict[str, Any]] = []
        for feat in geojson.get("features", []):
            if feat is None:
                continue
            out.extend(_flatten_buffer_members(feat))
        return out
    if gtype == "Feature":
        geom = geojson.get("geometry")
        if geom is None:
            return []
        if isinstance(geom, dict) and geom.get("type") == "GeometryCollection":
            return _flatten_buffer_members(geom)
        return [geom] if isinstance(geom, dict) else []
    if gtype == "GeometryCollection":
        out = []
        for sub in geojson.get("geometries", []):
            if sub is None:
                continue
            out.extend(_flatten_buffer_members(sub))
        return out
    return [geojson]


def _polygon_max_lon_jump(rings: list[list[list[float]]]) -> float:
    max_jump = 0.0
    for ring in rings:
        max_jump = max(max_jump, _ring_max_lon_jump_single(ring))
    return max_jump


def _polygon_vertex_count(rings: list[list[list[float]]]) -> int:
    return sum(len(r) for r in rings)


def _estimate_densified_polygon_vertices(
    rings: list[list[list[float]]], max_step_deg: float
) -> int:
    total = 0
    subdivided = False
    for ring in rings:
        total += 1
        for i in range(len(ring) - 1):
            span = max(
                abs(float(ring[i + 1][0]) - float(ring[i][0])),
                abs(float(ring[i + 1][1]) - float(ring[i][1])),
            )
            n = math.ceil(span / max_step_deg) if span > max_step_deg else 1
            if n > 1:
                subdivided = True
            total += n
    return total if subdivided else 0


def _densify_polygon_rings(
    rings: list[list[list[float]]], max_step_deg: float
) -> list[list[list[float]]]:
    return [_densify_ring_lonlat(r, max_step_deg) for r in rings]


def _polygon_has_orientation_flip(
    rings: list[list[list[float]]], lon0: float, lat0: float
) -> bool:
    """Return True if any ring of a single Polygon flips orientation between lon/lat and math-AEQD."""
    for ring in rings:
        if len(ring) < 4:
            continue
        ll_area = _signed_ring_area_local_2d(ring)
        if ll_area == 0.0:
            continue
        proj_ring = [list(_aeqd_forward(float(p[0]), float(p[1]), lon0, lat0)) for p in ring]
        aeqd_area = _signed_ring_area_local_2d(proj_ring)
        if aeqd_area == 0.0 or ll_area * aeqd_area < 0.0:
            return True
    return False


def _ring_has_orientation_flip_pair(
    src_ring: list[list[float]], dst_ring: list[list[float]]
) -> bool:
    if len(src_ring) < 4 or len(dst_ring) < 4:
        return True
    src_area = _signed_ring_area_local_2d(src_ring)
    dst_area = _signed_ring_area_local_2d(dst_ring)
    if src_area == 0.0 and dst_area == 0.0:
        return False
    return src_area * dst_area <= 0.0


def _ring_bbox_2d(ring: list[list[float]]) -> tuple[float, float, float, float]:
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return (min(xs), min(ys), max(xs), max(ys))


def _mark_ring_sagitta_edges_py(
    src_ring: list[list[float]],
    dst_ring: list[list[float]],
    map_pt: Any,
    check_lon_jump: bool,
    marks: list[bool],
    mid_src_cache: list[list[float] | None],
    mid_dst_cache: list[list[float] | None],
    target_box: tuple[float, float, float, float] | None,
) -> bool:
    n = len(src_ring) - 1
    sags = [0.0] * n
    max_sag = 0.0
    marked_target = False
    for i in range(n):
        ax_s, ay_s = src_ring[i][0], src_ring[i][1]
        bx_s, by_s = src_ring[i + 1][0], src_ring[i + 1][1]
        mx = 0.5 * (ax_s + bx_s)
        my = 0.5 * (ay_s + by_s)
        if (mx == ax_s and my == ay_s) or (mx == bx_s and my == by_s):
            continue
        m_dst = mid_dst_cache[i]
        if m_dst is None:
            px, py = map_pt(mx, my)
            if not (math.isfinite(px) and math.isfinite(py)):
                return False
            if check_lon_jump and (
                abs(px - dst_ring[i][0]) > 180.0 or abs(dst_ring[i + 1][0] - px) > 180.0
            ):
                return False
            mid_src_cache[i] = [mx, my]
            m_dst = [px, py]
            mid_dst_cache[i] = m_dst
        ax, ay = dst_ring[i][0], dst_ring[i][1]
        bx, by = dst_ring[i + 1][0], dst_ring[i + 1][1]
        sag = math.hypot(m_dst[0] - 0.5 * (ax + bx), m_dst[1] - 0.5 * (ay + by))
        sags[i] = sag
        if sag > max_sag:
            max_sag = sag
        if target_box is not None and sag > 0.0:
            e_min_x = min(ax, bx, m_dst[0]) - sag
            e_max_x = max(ax, bx, m_dst[0]) + sag
            e_min_y = min(ay, by, m_dst[1]) - sag
            e_max_y = max(ay, by, m_dst[1]) + sag
            if (
                e_max_x >= target_box[0]
                and target_box[2] >= e_min_x
                and e_max_y >= target_box[1]
                and target_box[3] >= e_min_y
            ):
                marks[i] = True
                marked_target = True
    if not marked_target and max_sag > 0.0:
        thresh = 0.25 * max_sag
        for i in range(n):
            if sags[i] >= thresh:
                marks[i] = True
    return True


def _apply_polygon_bisections_py(
    src_rings: list[list[list[float]]],
    dst_rings: list[list[list[float]]],
    marks: list[list[bool]],
    mid_src_caches: list[list[list[float] | None]],
    mid_dst_caches: list[list[list[float] | None]],
    map_pt: Any,
    check_lon_jump: bool,
    cur_verts: int,
    max_verts: int,
) -> tuple[list[list[list[float]]], list[list[list[float]]], int] | None:
    added = 0
    for r, s_ring in enumerate(src_rings):
        r_marks = marks[r]
        for i in range(len(s_ring) - 1):
            if not r_marks[i]:
                continue
            ax, ay = s_ring[i][0], s_ring[i][1]
            bx, by = s_ring[i + 1][0], s_ring[i + 1][1]
            mx, my = 0.5 * (ax + bx), 0.5 * (ay + by)
            if (mx == ax and my == ay) or (mx == bx and my == by):
                r_marks[i] = False
                continue
            added += 1
    if added == 0 or cur_verts + added > max_verts:
        return None

    next_src: list[list[list[float]]] = []
    next_dst: list[list[list[float]]] = []
    for r, (s_ring, d_ring) in enumerate(zip(src_rings, dst_rings)):
        r_marks = marks[r]
        if not any(r_marks):
            next_src.append(s_ring)
            next_dst.append(d_ring)
            continue
        ms_cache = mid_src_caches[r]
        md_cache = mid_dst_caches[r]
        out_s: list[list[float]] = [s_ring[0]]
        out_d: list[list[float]] = [d_ring[0]]
        for i in range(len(s_ring) - 1):
            if r_marks[i]:
                m_src = ms_cache[i]
                m_dst = md_cache[i]
                if m_src is None or m_dst is None:
                    mx = 0.5 * (s_ring[i][0] + s_ring[i + 1][0])
                    my = 0.5 * (s_ring[i][1] + s_ring[i + 1][1])
                    px, py = map_pt(mx, my)
                    if not (math.isfinite(px) and math.isfinite(py)):
                        return None
                    if check_lon_jump and (
                        abs(px - d_ring[i][0]) > 180.0 or abs(d_ring[i + 1][0] - px) > 180.0
                    ):
                        return None
                    m_src = [mx, my]
                    m_dst = [px, py]
                out_s.append(m_src)
                out_d.append(m_dst)
            out_s.append(s_ring[i + 1])
            out_d.append(d_ring[i + 1])
        next_src.append(out_s)
        next_dst.append(out_d)
    return next_src, next_dst, cur_verts + added


def _collect_crossing_edge_pairs_py(
    dst_rings: list[list[list[float]]],
) -> tuple[list[tuple[int, int]], list[tuple[int, int]]]:
    """Return (improper_edges, touch_edges) as (ring_idx, edge_idx) pairs via STRtree."""
    from shapely.strtree import STRtree

    segs: list[LineString] = []
    meta: list[tuple[int, int, int, float, float]] = []
    for r, ring in enumerate(dst_rings):
        n_edges = len(ring) - 1
        for i in range(n_edges):
            ax, ay = ring[i][0], ring[i][1]
            bx, by = ring[i + 1][0], ring[i + 1][1]
            if ax == bx and ay == by:
                continue
            segs.append(LineString([(ax, ay), (bx, by)]))
            meta.append((r, i, n_edges, bx - ax, by - ay))
    if len(segs) <= 1:
        return [], []
    tree = STRtree(segs)
    pairs = tree.query(segs, predicate="intersects")
    improper: list[tuple[int, int]] = []
    touching: list[tuple[int, int]] = []
    for idx_a, idx_b in zip(pairs[0].tolist(), pairs[1].tolist()):
        if idx_a >= idx_b:
            continue
        r_a, i_a, n_a, dx_a, dy_a = meta[idx_a]
        r_b, i_b, _n_b, dx_b, dy_b = meta[idx_b]
        if r_a == r_b:
            diff = abs(i_a - i_b)
            if diff == 1 or diff == n_a - 1:
                la = math.hypot(dx_a, dy_a)
                lb = math.hypot(dx_b, dy_b)
                if la > 0.0 and lb > 0.0:
                    cross = dx_a * dy_b - dy_a * dx_b
                    if abs(cross) <= 1e-12 * la * lb and (dx_a * dx_b + dy_a * dy_b) < 0.0:
                        improper.append((r_a, i_a))
                        improper.append((r_b, i_b))
                continue
            improper.append((r_a, i_a))
            improper.append((r_b, i_b))
        else:
            sa = segs[idx_a]
            sb = segs[idx_b]
            if sa.touches(sb):
                touching.append((r_a, i_a))
                touching.append((r_b, i_b))
            else:
                improper.append((r_a, i_a))
                improper.append((r_b, i_b))
    return improper, touching


def _bisect_polygon_adaptive_py(
    start_src: list[list[list[float]]],
    start_dst: list[list[list[float]]],
    map_pt: Any,
    check_lon_jump: bool,
    max_verts: int,
) -> tuple[list[list[list[float]]], list[list[list[float]]], Polygon, int] | None:
    cur_src = start_src
    cur_dst = start_dst
    cur_verts = _polygon_vertex_count(cur_src)
    n_rings = len(cur_src)
    if n_rings == 0:
        return None

    for round_idx in range(_BUFFER_MAX_ADAPTIVE_ROUNDS + 1):
        cand_poly = Polygon(cur_dst[0], cur_dst[1:]) if len(cur_dst[0]) >= 4 else Polygon()
        flipped = [
            _ring_has_orientation_flip_pair(cur_src[r], cur_dst[r]) for r in range(n_rings)
        ]
        if cand_poly.is_valid and not cand_poly.is_empty and not any(flipped):
            return cur_src, cur_dst, cand_poly, cur_verts
        if round_idx == _BUFFER_MAX_ADAPTIVE_ROUNDS:
            return None

        marks = [[False] * (len(cur_src[r]) - 1) for r in range(n_rings)]
        mid_src_caches: list[list[list[float] | None]] = [
            [None] * (len(cur_src[r]) - 1) for r in range(n_rings)
        ]
        mid_dst_caches: list[list[list[float] | None]] = [
            [None] * (len(cur_src[r]) - 1) for r in range(n_rings)
        ]
        any_marked = False

        improper, touching = _collect_crossing_edge_pairs_py(cur_dst)
        for r, e in improper:
            marks[r][e] = True
            any_marked = True
        if (
            not improper
            and touching
            and not cand_poly.is_valid
            and explain_validity(cand_poly).startswith("Interior is disconnected")
        ):
            for r, e in touching:
                marks[r][e] = True
                any_marked = True

        for r in range(n_rings):
            if flipped[r]:
                if not _mark_ring_sagitta_edges_py(
                    cur_src[r],
                    cur_dst[r],
                    map_pt,
                    check_lon_jump,
                    marks[r],
                    mid_src_caches[r],
                    mid_dst_caches[r],
                    None,
                ):
                    return None
                any_marked = True

        if n_rings > 1:
            outer_poly = Polygon(cur_dst[0]) if len(cur_dst[0]) >= 4 else Polygon()
            outer_box = _ring_bbox_2d(cur_dst[0]) if len(cur_dst[0]) >= 4 else (0.0, 0.0, 0.0, 0.0)
            outer_valid = outer_poly.is_valid and not outer_poly.is_empty
            outer_area = abs(float(outer_poly.area)) if outer_valid else 0.0
            hole_polys = [
                Polygon(cur_dst[h]) if len(cur_dst[h]) >= 4 else Polygon()
                for h in range(n_rings)
            ]
            hole_valid = [
                (p.is_valid and not p.is_empty) if idx > 0 else outer_valid
                for idx, p in enumerate(hole_polys)
            ]
            hole_boxes = [
                _ring_bbox_2d(cur_dst[h]) if len(cur_dst[h]) >= 4 else (0.0, 0.0, 0.0, 0.0)
                for h in range(n_rings)
            ]
            for h in range(1, n_rings):
                h_box = hole_boxes[h]
                box_escapes = (
                    h_box[0] < outer_box[0]
                    or h_box[2] > outer_box[2]
                    or h_box[1] < outer_box[1]
                    or h_box[3] > outer_box[3]
                )
                hole_outside = box_escapes or (
                    outer_valid
                    and hole_valid[h]
                    and (
                        abs(float(hole_polys[h].area)) >= outer_area
                        or not outer_poly.contains(hole_polys[h])
                    )
                )
                if hole_outside:
                    if not _mark_ring_sagitta_edges_py(
                        cur_src[0],
                        cur_dst[0],
                        map_pt,
                        check_lon_jump,
                        marks[0],
                        mid_src_caches[0],
                        mid_dst_caches[0],
                        h_box,
                    ):
                        return None
                    if not _mark_ring_sagitta_edges_py(
                        cur_src[h],
                        cur_dst[h],
                        map_pt,
                        check_lon_jump,
                        marks[h],
                        mid_src_caches[h],
                        mid_dst_caches[h],
                        None,
                    ):
                        return None
                    any_marked = True
            for h in range(1, n_rings):
                if not hole_valid[h]:
                    continue
                for k in range(1, n_rings):
                    if k == h or not hole_valid[k]:
                        continue
                    if hole_polys[k].contains(hole_polys[h]):
                        if not _mark_ring_sagitta_edges_py(
                            cur_src[k],
                            cur_dst[k],
                            map_pt,
                            check_lon_jump,
                            marks[k],
                            mid_src_caches[k],
                            mid_dst_caches[k],
                            hole_boxes[h],
                        ):
                            return None
                        if not _mark_ring_sagitta_edges_py(
                            cur_src[h],
                            cur_dst[h],
                            map_pt,
                            check_lon_jump,
                            marks[h],
                            mid_src_caches[h],
                            mid_dst_caches[h],
                            None,
                        ):
                            return None
                        any_marked = True

        if not any_marked and touching:
            for r, e in touching:
                marks[r][e] = True
                any_marked = True
        if not any_marked:
            for r in range(n_rings):
                if not _mark_ring_sagitta_edges_py(
                    cur_src[r],
                    cur_dst[r],
                    map_pt,
                    check_lon_jump,
                    marks[r],
                    mid_src_caches[r],
                    mid_dst_caches[r],
                    None,
                ):
                    return None

        step_res = _apply_polygon_bisections_py(
            cur_src,
            cur_dst,
            marks,
            mid_src_caches,
            mid_dst_caches,
            map_pt,
            check_lon_jump,
            cur_verts,
            max_verts,
        )
        if step_res is None:
            return None
        cur_src, cur_dst, cur_verts = step_res
    return None


def _ring_net_wrapped_lon(ring: list[list[float]]) -> float:
    total = 0.0
    for i in range(len(ring) - 1):
        d = float(ring[i + 1][0]) - float(ring[i][0])
        if not math.isfinite(d):
            return 0.0
        d = math.fmod(d, 360.0)
        if d > 180.0:
            d -= 360.0
        elif d < -180.0:
            d += 360.0
        total += d
    return total


def _is_planar_non_antimeridian_ring(
    ring: list[list[float]],
    is_hole: bool,
    check_polar: bool = True,
) -> bool:
    if _ring_max_lon_jump_single(ring) <= 180.0:
        return True
    if len(ring) < 4:
        return False
    sign = -1.0 if is_hole else 1.0
    if _signed_ring_area_local_2d(ring) * sign <= 0.0:
        return False
    ring_360 = [[float(p[0]) % 360.0, float(p[1])] for p in ring]
    if (
        _ring_max_lon_jump_single(ring_360) <= 180.0
        and _signed_ring_area_local_2d(ring_360) * sign > 0.0
        and Polygon(ring_360).is_valid
    ):
        return False
    if check_polar:
        net_wrap = _ring_net_wrapped_lon(ring) * sign
        if abs(net_wrap) > 180.0:
            n_verts = len(ring) - 1
            lats = [float(ring[i][1]) for i in range(n_verts)]
            mid_lat = 0.5 * (min(lats) + max(lats))
            mean_lat = sum(lats) / n_verts
            if (net_wrap > 180.0 and (mid_lat >= 0.0 or mean_lat >= 0.0)) or (
                net_wrap < -180.0 and (mid_lat <= 0.0 or mean_lat <= 0.0)
            ):
                return False
    return True


def _is_eligible_for_input_densification(rings: list[list[list[float]]]) -> bool:
    if not rings:
        return False
    if _polygon_max_lon_jump(rings) <= 180.0:
        return True
    if not _is_planar_non_antimeridian_ring(rings[0], False, True):
        return False
    outer_is_non_polar = (
        _ring_max_lon_jump_single(rings[0]) > 180.0
        or abs(_ring_net_wrapped_lon(rings[0])) <= 180.0
    )
    return all(
        _is_planar_non_antimeridian_ring(ring, True, not outer_is_non_polar)
        for ring in rings[1:]
    )


def _has_wide_edge_aeqd_pole_crossing(
    ll_rings: list[list[list[float]]],
    proj_rings: list[list[list[float]]],
    lon0: float,
    lat0: float,
) -> bool:
    for r in range(min(len(ll_rings), len(proj_rings))):
        ll_ring = ll_rings[r]
        proj_ring = proj_rings[r]
        n = min(len(ll_ring), len(proj_ring)) - 1
        for i in range(n):
            lon_a = float(ll_ring[i][0])
            lon_b = float(ll_ring[i + 1][0])
            if abs(lon_b - lon_a) <= 180.0:
                continue
            min_lon = min(lon_a, lon_b)
            max_lon = max(lon_a, lon_b)
            ax, ay = float(proj_ring[i][0]), float(proj_ring[i][1])
            bx, by = float(proj_ring[i + 1][0]), float(proj_ring[i + 1][1])
            prev_lon = lon_a
            for k in (1, 2, 3):
                t = k * 0.25
                mlon, mlat = _aeqd_inverse(ax + (bx - ax) * t, ay + (by - ay) * t, lon0, lat0)
                if (
                    not (math.isfinite(mlon) and math.isfinite(mlat))
                    or abs(mlat) >= 90.0 - 1e-9
                    or not (min_lon < mlon < max_lon)
                    or abs(mlon - prev_lon) > 180.0
                ):
                    return True
                prev_lon = mlon
            if abs(lon_b - prev_lon) > 180.0:
                return True
    return False


def _split_wide_lon_edges(
    rings: list[list[list[float]]],
    max_step_deg: float,
    max_verts: int,
) -> list[list[list[float]]] | None:
    total = 0
    subdivided = False
    for ring in rings:
        total += 1
        for i in range(len(ring) - 1):
            dlon = abs(float(ring[i + 1][0]) - float(ring[i][0]))
            n = math.ceil(dlon / max_step_deg) if dlon > 180.0 else 1
            if n > 1:
                subdivided = True
            total += n
    if not subdivided or total > max_verts:
        return None
    out_rings: list[list[list[float]]] = []
    for ring in rings:
        out: list[list[float]] = [[float(ring[0][0]), float(ring[0][1])]]
        for i in range(len(ring) - 1):
            x1, y1 = float(ring[i][0]), float(ring[i][1])
            x2, y2 = float(ring[i + 1][0]), float(ring[i + 1][1])
            dlon = x2 - x1
            dlat = y2 - y1
            abs_dlon = abs(dlon)
            n = math.ceil(abs_dlon / max_step_deg) if abs_dlon > 180.0 else 1
            for k in range(1, n):
                t = k / n
                out.append([x1 + dlon * t, y1 + dlat * t])
            out.append([x2, y2])
        out_rings.append(out)
    return out_rings


def _repair_single_projected_polygon(
    rings: list[list[list[float]]],
    orig_poly_proj: BaseGeometry,
    lon0: float,
    lat0: float,
    max_verts: int,
) -> tuple[list[list[list[float]]], Polygon, int] | None:
    def map_fwd(x: float, y: float) -> tuple[float, float]:
        return _aeqd_forward(float(x), float(y), lon0, lat0)

    def proj_rings(ll_rings: list[list[list[float]]]) -> list[list[list[float]]]:
        return [[list(map_fwd(p[0], p[1])) for p in r] for r in ll_rings]

    raw_proj_rings = proj_rings(rings)
    wide_pole_cross = _has_wide_edge_aeqd_pole_crossing(rings, raw_proj_rings, lon0, lat0)
    if (
        not wide_pole_cross
        and orig_poly_proj.is_valid
        and not _polygon_has_orientation_flip(rings, lon0, lat0)
    ):
        return None
    if not to_shapely({"type": "Polygon", "coordinates": rings}).is_valid:
        return None

    base_ll = rings
    base_proj_rings = raw_proj_rings
    for step_deg in _BUFFER_DENSIFY_STEPS_DEG:
        est = _estimate_densified_polygon_vertices(rings, step_deg)
        if est == 0 or est > max_verts:
            continue
        dense_rings = _densify_polygon_rings(rings, step_deg)
        dense_proj_rings = proj_rings(dense_rings)
        cand_proj = Polygon(dense_proj_rings[0], dense_proj_rings[1:])
        if cand_proj.is_valid and not _polygon_has_orientation_flip(dense_rings, lon0, lat0):
            return dense_rings, cand_proj, est
        base_ll = dense_rings
        base_proj_rings = dense_proj_rings

    if wide_pole_cross and base_ll is rings:
        split_ll = _split_wide_lon_edges(rings, 10.0, max_verts)
        if split_ll is None:
            split_ll = _split_wide_lon_edges(rings, 45.0, max_verts)
        if split_ll is not None:
            split_proj_rings = proj_rings(split_ll)
            cand_split = Polygon(split_proj_rings[0], split_proj_rings[1:])
            if cand_split.is_valid and not _polygon_has_orientation_flip(split_ll, lon0, lat0):
                return split_ll, cand_split, _polygon_vertex_count(split_ll)
            base_ll = split_ll
            base_proj_rings = split_proj_rings

    if (
        wide_pole_cross
        and base_ll is rings
        and orig_poly_proj.is_valid
        and not _polygon_has_orientation_flip(rings, lon0, lat0)
    ):
        return None

    adapted = _bisect_polygon_adaptive_py(
        base_ll, base_proj_rings, map_fwd, False, max_verts
    )
    if adapted is not None:
        return adapted[0], adapted[2], adapted[3]
    if base_ll is not rings and not wide_pole_cross:
        from_raw = _bisect_polygon_adaptive_py(
            rings, raw_proj_rings, map_fwd, False, max_verts
        )
        if from_raw is not None:
            return from_raw[0], from_raw[2], from_raw[3]
    return None


def _bisect_multipolygon_adaptive_py(
    start_src: list[list[list[list[float]]]],
    start_dst: list[list[list[list[float]]]],
    eligible: list[bool],
    all_ineligible_valid: bool,
    map_pt: Any,
    max_verts: int,
) -> MultiPolygon | None:
    n_polys = len(start_src)
    check_indices = [p for p in range(n_polys) if all_ineligible_valid or eligible[p]]
    if len(check_indices) <= 1:
        return None
    cur_src = list(start_src)
    cur_dst = list(start_dst)
    cur_verts = sum(_polygon_vertex_count(poly) for poly in cur_src)

    for round_idx in range(_BUFFER_MAX_ADAPTIVE_ROUNDS + 1):
        cand_polys = [
            Polygon(p[0], p[1:]) if len(p) > 0 and len(p[0]) >= 4 else Polygon()
            for p in cur_dst
        ]
        check_mp = MultiPolygon([cand_polys[p] for p in check_indices])
        flipped_pairs: list[tuple[int, int]] = []
        for p in check_indices:
            if not eligible[p]:
                continue
            for r in range(len(cur_src[p])):
                if _ring_has_orientation_flip_pair(cur_src[p][r], cur_dst[p][r]):
                    flipped_pairs.append((p, r))
        if check_mp.is_valid and not check_mp.is_empty and not flipped_pairs:
            return MultiPolygon(cand_polys)
        if round_idx == _BUFFER_MAX_ADAPTIVE_ROUNDS:
            return None

        flat_rings: list[list[list[float]]] = []
        ring_owner: list[tuple[int, int]] = []
        for p in check_indices:
            for r, ring in enumerate(cur_dst[p]):
                flat_rings.append(ring)
                ring_owner.append((p, r))

        improper, touching = _collect_crossing_edge_pairs_py(flat_rings)
        poly_marks: dict[int, list[list[bool]]] = {}
        poly_ms: dict[int, list[list[list[float] | None]]] = {}
        poly_md: dict[int, list[list[list[float] | None]]] = {}

        def ensure_poly(p_idx: int) -> list[list[bool]]:
            if p_idx not in poly_marks:
                poly_marks[p_idx] = [[False] * (len(cur_src[p_idx][r]) - 1) for r in range(len(cur_src[p_idx]))]
                poly_ms[p_idx] = [[None] * (len(cur_src[p_idx][r]) - 1) for r in range(len(cur_src[p_idx]))]
                poly_md[p_idx] = [[None] * (len(cur_src[p_idx][r]) - 1) for r in range(len(cur_src[p_idx]))]
            return poly_marks[p_idx]

        any_marked = False
        intra_improper_polys: set[int] = set()
        for k in range(0, len(improper) - 1, 2):
            p_a = ring_owner[improper[k][0]][0]
            p_b = ring_owner[improper[k + 1][0]][0]
            if p_a == p_b:
                intra_improper_polys.add(p_a)
        for flat_r, e_idx in improper:
            p, r = ring_owner[flat_r]
            if eligible[p]:
                ensure_poly(p)[r][e_idx] = True
                any_marked = True
        for p, r in flipped_pairs:
            m_arr = ensure_poly(p)
            if not _mark_ring_sagitta_edges_py(
                cur_src[p][r], cur_dst[p][r], map_pt, False, m_arr[r], poly_ms[p][r], poly_md[p][r], None
            ):
                return None
            any_marked = True

        invalid_members = [
            p for p in check_indices if not cand_polys[p].is_valid or cand_polys[p].is_empty
        ]
        for p in invalid_members:
            if not eligible[p] or p in intra_improper_polys:
                continue
            m_arr = ensure_poly(p)
            for r in range(len(cur_src[p])):
                if not _mark_ring_sagitta_edges_py(
                    cur_src[p][r], cur_dst[p][r], map_pt, False, m_arr[r], poly_ms[p][r], poly_md[p][r], None
                ):
                    return None
            any_marked = True

        if not improper and not invalid_members:
            outer_boxes = {p: _ring_bbox_2d(cur_dst[p][0]) for p in check_indices}
            contain_fail_pairs: list[tuple[int, int]] = []
            for idx_a in range(len(check_indices)):
                p_a = check_indices[idx_a]
                poly_a = cand_polys[p_a]
                box_a = outer_boxes[p_a]
                for idx_b in range(idx_a + 1, len(check_indices)):
                    p_b = check_indices[idx_b]
                    box_b = outer_boxes[p_b]
                    if (
                        box_a[2] < box_b[0]
                        or box_b[2] < box_a[0]
                        or box_a[3] < box_b[1]
                        or box_b[3] < box_a[1]
                    ):
                        continue
                    poly_b = cand_polys[p_b]
                    if not (poly_a.intersects(poly_b) and not poly_a.touches(poly_b)):
                        continue
                    ext_a = poly_a.exterior
                    ext_b = poly_b.exterior
                    a_enters_b = poly_b.covers(poly_a) or (
                        poly_b.intersects(ext_a) and not poly_b.touches(ext_a)
                    )
                    b_enters_a = poly_a.covers(poly_b) or (
                        poly_a.intersects(ext_b) and not poly_a.touches(ext_b)
                    )
                    if a_enters_b:
                        contain_fail_pairs.append((p_a, p_b))
                    if b_enters_a:
                        contain_fail_pairs.append((p_b, p_a))
                    if not a_enters_b and not b_enters_a:
                        contain_fail_pairs.append((p_a, p_b))
                        contain_fail_pairs.append((p_b, p_a))
            for p_a, p_b in contain_fail_pairs:
                if eligible[p_a]:
                    m_a = ensure_poly(p_a)
                    if not _mark_ring_sagitta_edges_py(
                        cur_src[p_a][0],
                        cur_dst[p_a][0],
                        map_pt,
                        False,
                        m_a[0],
                        poly_ms[p_a][0],
                        poly_md[p_a][0],
                        outer_boxes[p_b],
                    ):
                        return None
                    any_marked = True
                if eligible[p_b]:
                    m_b = ensure_poly(p_b)
                    for r in range(len(cur_src[p_b])):
                        if not _mark_ring_sagitta_edges_py(
                            cur_src[p_b][r],
                            cur_dst[p_b][r],
                            map_pt,
                            False,
                            m_b[r],
                            poly_ms[p_b][r],
                            poly_md[p_b][r],
                            outer_boxes[p_a],
                        ):
                            return None
                    any_marked = True

        if not any_marked and touching:
            for flat_r, e_idx in touching:
                p, r = ring_owner[flat_r]
                if eligible[p]:
                    ensure_poly(p)[r][e_idx] = True
                    any_marked = True
        if not any_marked:
            for p in check_indices:
                if not eligible[p]:
                    continue
                m_arr = ensure_poly(p)
                for r in range(len(cur_src[p])):
                    if not _mark_ring_sagitta_edges_py(
                        cur_src[p][r], cur_dst[p][r], map_pt, False, m_arr[r], poly_ms[p][r], poly_md[p][r], None
                    ):
                        return None

        total_added = 0
        for p, m_arr in poly_marks.items():
            for r, r_marks in enumerate(m_arr):
                s_ring = cur_src[p][r]
                for i, flag in enumerate(r_marks):
                    if not flag:
                        continue
                    ax, ay = s_ring[i][0], s_ring[i][1]
                    bx, by = s_ring[i + 1][0], s_ring[i + 1][1]
                    mx, my = 0.5 * (ax + bx), 0.5 * (ay + by)
                    if (mx == ax and my == ay) or (mx == bx and my == by):
                        r_marks[i] = False
                        continue
                    total_added += 1
        if total_added == 0 or cur_verts + total_added > max_verts:
            return None

        next_src = list(cur_src)
        next_dst = list(cur_dst)
        next_verts = cur_verts
        for p, m_arr in poly_marks.items():
            p_added = sum(sum(1 for f in rm if f) for rm in m_arr)
            if p_added == 0:
                continue
            p_verts = _polygon_vertex_count(cur_src[p])
            upd = _apply_polygon_bisections_py(
                cur_src[p],
                cur_dst[p],
                m_arr,
                poly_ms[p],
                poly_md[p],
                map_pt,
                False,
                p_verts,
                p_verts + p_added,
            )
            if upd is None:
                return None
            next_src[p], next_dst[p] = upd[0], upd[1]
            next_verts += upd[2] - p_verts
        cur_src, cur_dst, cur_verts = next_src, next_dst, next_verts
    return None


def _repair_projected_polygonal_input(
    unwrapped: dict[str, Any],
    orig_proj: BaseGeometry,
    proj: Any,
    lon0: float,
    lat0: float,
) -> BaseGeometry:
    """Adaptively densify non-antimeridian, non-polar Polygon members whose AEQD projection breaks validity, flips winding, or sends wide chords across a pole/antimeridian."""
    gtype = unwrapped.get("type")
    if gtype == "Polygon":
        rings = unwrapped.get("coordinates", [])
        if not _is_eligible_for_input_densification(rings):
            return orig_proj
        repaired = _repair_single_projected_polygon(
            rings, orig_proj, lon0, lat0, _BUFFER_MAX_DENSIFIED_VERTICES
        )
        return repaired[1] if repaired is not None else orig_proj

    if gtype != "MultiPolygon":
        return orig_proj

    polys = unwrapped.get("coordinates", [])
    n_polys = len(polys)
    if n_polys == 0:
        return orig_proj
    eligible = [_is_eligible_for_input_densification(rings) for rings in polys]
    if not any(eligible):
        return orig_proj

    member_verts = [_polygon_vertex_count(rings) for rings in polys]
    total_verts = sum(member_verts)
    cur_polys = list(polys)
    cur_proj_polys: list[Polygon] = [
        shapely_transform(proj, to_shapely({"type": "Polygon", "coordinates": rings}))
        for rings in polys
    ]
    modified = False

    for p in range(n_polys):
        if not eligible[p]:
            continue
        member_budget = _BUFFER_MAX_DENSIFIED_VERTICES - (total_verts - member_verts[p])
        repaired = _repair_single_projected_polygon(
            cur_polys[p], cur_proj_polys[p], lon0, lat0, member_budget
        )
        if repaired is not None:
            dense_rings, cand_p, new_verts = repaired
            total_verts = total_verts - member_verts[p] + new_verts
            member_verts[p] = new_verts
            cur_polys[p] = dense_rings
            cur_proj_polys[p] = cand_p
            modified = True

    cur_mp = MultiPolygon(cur_proj_polys)
    all_ineligible_valid = all(cur_proj_polys[p].is_valid for p in range(n_polys) if not eligible[p])
    check_mp = (
        cur_mp
        if all_ineligible_valid
        else MultiPolygon([cur_proj_polys[p] for p in range(n_polys) if eligible[p]])
    )
    eligible_ll = [cur_polys[p] for p in range(n_polys) if eligible[p]]
    eligible_ll_valid = (
        len(eligible_ll) <= 1
        or to_shapely({"type": "MultiPolygon", "coordinates": eligible_ll}).is_valid
    )
    if n_polys > 1 and not check_mp.is_valid and eligible_ll_valid:
        def map_fwd(x: float, y: float) -> tuple[float, float]:
            return _aeqd_forward(float(x), float(y), lon0, lat0)

        base_polys = list(cur_polys)
        for step_deg in _BUFFER_DENSIFY_STEPS_DEG:
            cand_total = 0
            any_sub = False
            for p in range(n_polys):
                if not eligible[p]:
                    cand_total += member_verts[p]
                    continue
                est = _estimate_densified_polygon_vertices(polys[p], step_deg)
                if est > 0:
                    any_sub = True
                    cand_total += est
                else:
                    cand_total += _polygon_vertex_count(polys[p])
            if not any_sub or cand_total > _BUFFER_MAX_DENSIFIED_VERTICES:
                continue
            cand_ll = list(cur_polys)
            cand_proj_polys = list(cur_proj_polys)
            cand_ok = True
            for p in range(n_polys):
                if not eligible[p]:
                    continue
                dense_rings = _densify_polygon_rings(polys[p], step_deg)
                if _polygon_has_orientation_flip(dense_rings, lon0, lat0):
                    cand_ok = False
                    break
                cand_ll[p] = dense_rings
                cand_proj_polys[p] = shapely_transform(
                    proj, to_shapely({"type": "Polygon", "coordinates": dense_rings})
                )
            if not cand_ok:
                continue
            cand_mp = MultiPolygon(cand_proj_polys)
            cand_check = (
                cand_mp
                if all_ineligible_valid
                else MultiPolygon([cand_proj_polys[p] for p in range(n_polys) if eligible[p]])
            )
            if cand_check.is_valid:
                return cand_mp
            base_polys = cand_ll

        base_dst = [
            [[list(map_fwd(pt[0], pt[1])) for pt in ring] for ring in poly]
            for poly in base_polys
        ]
        adapted_mp = _bisect_multipolygon_adaptive_py(
            base_polys, base_dst, eligible, all_ineligible_valid, map_fwd, _BUFFER_MAX_DENSIFIED_VERTICES
        )
        if adapted_mp is not None:
            return adapted_mp
        if base_polys != cur_polys:
            cur_dst = [
                [[list(map_fwd(pt[0], pt[1])) for pt in ring] for ring in poly]
                for poly in cur_polys
            ]
            from_cur = _bisect_multipolygon_adaptive_py(
                cur_polys, cur_dst, eligible, all_ineligible_valid, map_fwd, _BUFFER_MAX_DENSIFIED_VERTICES
            )
            if from_cur is not None:
                return from_cur

    return cur_mp if modified else orig_proj


def _expected_unprojects_inverted(
    expected_proj: BaseGeometry, lon0: float, lat0: float
) -> bool:
    """Return True if any expected AEQD polygon outer ring overflows a hemisphere, encloses both poles, or remains antipodally seam-wrapped CW after adaptive repair."""
    if expected_proj.is_empty:
        return False
    polys = (
        [expected_proj]
        if isinstance(expected_proj, Polygon)
        else (list(expected_proj.geoms) if isinstance(expected_proj, MultiPolygon) else [])
    )
    inv_r = 1.0 / TURF_EARTH_RADIUS_M

    def map_inv(x: float, y: float) -> tuple[float, float]:
        return _aeqd_inverse(float(x), float(y), lon0, lat0)

    for poly in polys:
        if poly.is_empty:
            continue
        ccw_poly = shapely_orient(poly, sign=1.0)
        aeqd_ring = [(float(x), float(y)) for x, y, *_ in ccw_poly.exterior.coords]
        if _aeqd_ring_overflows_hemisphere(aeqd_ring, lat0):
            return True
        max_rho = max(math.hypot(x * inv_r, y * inv_r) for x, y in aeqd_ring)
        if max_rho >= math.pi / 2.0:
            lonlat_ring = [list(_aeqd_inverse(x, y, lon0, lat0)) for x, y in aeqd_ring]
            if (
                _ring_max_lon_jump_single(lonlat_ring) <= 180.0
                and _signed_ring_area_local_2d(lonlat_ring) < 0.0
            ):
                # Mirror Turf's post-repair antipodal seam-wrap check: coarse AEQD chords
                # at high latitudes can bow CW in lon/lat while remaining valid CCW once
                # exact collinear AEQD midpoints are inserted without crossing +/-180 deg.
                repaired = _bisect_polygon_adaptive_py(
                    [[[x, y] for x, y in aeqd_ring]],
                    [lonlat_ring],
                    map_inv,
                    True,
                    _BUFFER_MAX_DENSIFIED_VERTICES,
                )
                if repaired is None:
                    return True
                repaired_ll = repaired[1][0]
                if (
                    _ring_max_lon_jump_single(repaired_ll) <= 180.0
                    and _signed_ring_area_local_2d(repaired_ll) < 0.0
                ):
                    return True
    return False


def _prepare_buffer_member_expected(
    geom_dict: dict[str, Any], dist_m: float, steps: int
) -> tuple[BaseGeometry, float, float, Any, str, BaseGeometry | None, BaseGeometry | None]:
    """Compute (orig, lon0, lat0, proj_fn, domain_reason, orig_proj, expected_proj) for one leaf geometry."""
    orig = to_shapely(geom_dict)
    lon0, lat0 = _bbox_center(orig)

    def proj(x: Any, y: Any, z: Any = None) -> tuple[Any, Any]:
        if isinstance(x, (int, float)):
            return _aeqd_forward(float(x), float(y), lon0, lat0)
        xs = []
        ys = []
        for xi, yi in zip(x, y):
            px, py = _aeqd_forward(float(xi), float(yi), lon0, lat0)
            xs.append(px)
            ys.append(py)
        return (xs, ys)

    domain_reason = ""
    orig_proj: BaseGeometry | None = None
    expected_proj: BaseGeometry | None = None
    if not math.isfinite(dist_m) or abs(dist_m) > BUFFER_MAX_DISTANCE_M:
        domain_reason = f"|distance|={abs(dist_m):.3e} m exceeds cap ({BUFFER_MAX_DISTANCE_M:.0e} m)"
    elif dist_m >= BUFFER_MAX_RADIUS_M:
        domain_reason = (
            f"positive radius {dist_m:.3e} m >= hemisphere limit pi*R/2 "
            f"({BUFFER_MAX_RADIUS_M:.3e} m)"
        )
    else:
        orig_proj = shapely_transform(proj, orig)
        unwrapped = unwrap_geometry(geom_dict)
        if unwrapped is not None and unwrapped.get("type") in ("Polygon", "MultiPolygon"):
            orig_proj = _repair_projected_polygonal_input(
                unwrapped, orig_proj, proj, lon0, lat0
            )
        if orig_proj.is_valid:
            expected_proj = orig_proj.buffer(dist_m, quad_segs=steps)
            if not _aeqd_geom_within_disk(expected_proj):
                domain_reason = (
                    f"projected buffer leaves AEQD open disk (< pi*R = {BUFFER_MAX_AZIMUTHAL_M:.3e} m)"
                )
            elif _expected_unprojects_inverted(expected_proj, lon0, lat0):
                domain_reason = (
                    "buffered outer ring overflows hemisphere and inverts CW around antipode in lon/lat"
                )
    return orig, lon0, lat0, proj, domain_reason, orig_proj, expected_proj


def _evaluate_buffer_collection(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    """Evaluate FeatureCollection/GeometryCollection member-by-member around each member's local AEQD center."""
    geom_dict = payload["geom"]
    radius = float(payload["radius"])
    units = str(payload.get("units", "kilometers"))
    steps = int(payload.get("steps", 8))

    members = _flatten_buffer_members(geom_dict)
    parsed_members: list[tuple[dict[str, Any], BaseGeometry]] = []
    invalid_notes: list[str] = []
    for idx, m in enumerate(members):
        try:
            shp = to_shapely(m)
        except Exception as exc:
            return EvalResult(Verdict.ORACLE_LIMITATION, f"Shapely parse error on member[{idx}]: {exc}")
        if not shp.is_valid:
            invalid_notes.append(f"member[{idx}]: {explain_validity(shp)}")
        parsed_members.append((m, shp))

    all_valid = not invalid_notes
    if not turf_res.ok:
        verdict = Verdict.SUSPECTED_TURF_BUG if all_valid else Verdict.INVALID_INPUT_DIFF
        return EvalResult(
            verdict=verdict,
            summary=f"Turf buffer threw {turf_res.error_type}: {turf_res.error}",
        )

    if not all_valid:
        if turf_res.result is not None and turf_res.result is not UNDEFINED:
            struct_errs = validate_geojson_structure(turf_res.result)
            if struct_errs:
                return EvalResult(
                    verdict=Verdict.ROBUSTNESS_ISSUE,
                    summary=f"Invalid input caused malformed GeoJSON from buffer: {struct_errs[0]}",
                    metrics={"struct_errors": struct_errs},
                    rationale="; ".join(invalid_notes),
                )
        return EvalResult(
            verdict=Verdict.INVALID_INPUT_DIFF,
            summary=f"Collection contains OGC-invalid member ({'; '.join(invalid_notes)})",
        )

    if not isinstance(turf_res.result, dict) or turf_res.result.get("type") != "FeatureCollection":
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf buffer on collection returned "
                f"{turf_res.result.get('type') if isinstance(turf_res.result, dict) else type(turf_res.result).__name__!r}, "
                f"expected 'FeatureCollection'"
            ),
        )

    struct_errs = validate_geojson_structure(turf_res.result)
    if struct_errs:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf buffer returned invalid GeoJSON: {struct_errs[0]}",
            metrics={"struct_errors": struct_errs},
        )

    dist_m = units_to_meters(radius, units)
    expected_members: list[dict[str, Any]] = []
    for m, _ in parsed_members:
        _, _, _, _, domain_reason, orig_proj, expected_proj = _prepare_buffer_member_expected(
            m, dist_m, steps
        )
        if domain_reason:
            continue
        if orig_proj is not None and not orig_proj.is_valid:
            return EvalResult(
                verdict=Verdict.ORACLE_LIMITATION,
                summary=f"Collection member invalid in AEQD projection ({explain_validity(orig_proj)})",
            )
        assert expected_proj is not None and orig_proj is not None
        vanish_tol = 1e-15 * float(orig_proj.area) if dist_m < 0.0 and float(orig_proj.area) > 0.0 else 0.0
        if expected_proj.is_empty or float(expected_proj.area) <= vanish_tol:
            continue
        expected_members.append(m)

    out_features = turf_res.result.get("features", [])
    if len(out_features) != len(expected_members):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf buffer collection output count mismatch: "
                f"turf={len(out_features)}, expected={len(expected_members)}"
            ),
            turf_summary={"count": len(out_features)},
            oracle_summary={"expected_count": len(expected_members)},
        )

    max_rel_sym_diff = 0.0
    max_radial_rel_err = 0.0
    for idx, (member_dict, out_feat) in enumerate(zip(expected_members, out_features)):
        sub_ev = evaluate_buffer(
            {**payload, "geom": member_dict},
            TurfResult(ok=True, result=out_feat),
        )
        if sub_ev.verdict != Verdict.PASS:
            return EvalResult(
                verdict=sub_ev.verdict,
                summary=f"Collection[{idx}]: {sub_ev.summary}",
                turf_summary=sub_ev.turf_summary,
                oracle_summary=sub_ev.oracle_summary,
                metrics=sub_ev.metrics,
                rationale=sub_ev.rationale,
            )
        max_rel_sym_diff = max(max_rel_sym_diff, float(sub_ev.metrics.get("aeqd_rel_sym_diff", 0.0)))
        max_radial_rel_err = max(max_radial_rel_err, float(sub_ev.metrics.get("max_radial_rel_err", 0.0)))

    return EvalResult(
        verdict=Verdict.PASS,
        summary="Match",
        metrics={
            "member_count": len(expected_members),
            "aeqd_rel_sym_diff": max_rel_sym_diff,
            "max_radial_rel_err": max_radial_rel_err,
        },
    )


def evaluate_buffer(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    geom_dict = payload["geom"]
    if _is_buffer_collection(geom_dict):
        return _evaluate_buffer_collection(payload, turf_res)

    radius = float(payload["radius"])
    units = str(payload.get("units", "kilometers"))
    steps = int(payload.get("steps", 8))

    try:
        orig = to_shapely(geom_dict)
    except Exception as exc:
        return EvalResult(Verdict.ORACLE_LIMITATION, f"Shapely parse error: {exc}")

    if not turf_res.ok:
        verdict = Verdict.SUSPECTED_TURF_BUG if orig.is_valid else Verdict.INVALID_INPUT_DIFF
        return EvalResult(
            verdict=verdict,
            summary=f"Turf buffer threw {turf_res.error_type}: {turf_res.error}",
        )

    if not orig.is_valid:
        reason = explain_validity(orig)
        if turf_res.result is not None and turf_res.result is not UNDEFINED:
            struct_errs = validate_geojson_structure(turf_res.result)
            if struct_errs:
                return EvalResult(
                    verdict=Verdict.ROBUSTNESS_ISSUE,
                    summary=f"Invalid input caused malformed GeoJSON from buffer: {struct_errs[0]}",
                    metrics={"struct_errors": struct_errs},
                    rationale=f"Input invalid: {reason}",
                )
        return EvalResult(
            verdict=Verdict.INVALID_INPUT_DIFF,
            summary=(
                f"Input geometry is OGC-invalid ({reason}); buffer(radius={radius}) behavior "
                f"differs between d3-geo/JSTS (y-flipped orientation) and GEOS"
            ),
            rationale=(
                "For self-intersecting rings (e.g. bowtie under buffer(0)), JSTS/GEOS discard "
                "negatively-oriented lobes; d3-geo screen-space y-inversion flips winding."
            ),
        )

    dist_m = units_to_meters(radius, units)
    orig, lon0, lat0, proj, domain_reason, orig_proj, expected_proj = (
        _prepare_buffer_member_expected(geom_dict, dist_m, steps)
    )

    if domain_reason:
        if turf_res.result is UNDEFINED or turf_res.result is None:
            return EvalResult(
                verdict=Verdict.PASS,
                summary=f"Buffer exceeds spherical/AEQD domain ({domain_reason}); returned undefined as expected",
                metrics={"dist_m": dist_m, "out_of_domain": True},
            )
        struct_errs = validate_geojson_structure(turf_res.result)
        if struct_errs:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"Turf buffer returned invalid GeoJSON outside domain: {struct_errs[0]}",
                metrics={"struct_errors": struct_errs, "dist_m": dist_m, "out_of_domain": True},
                rationale=f"Input exceeded spherical/AEQD buffer domain ({domain_reason}).",
            )
        winding_err = _check_rfc7946_winding(turf_res.result, lon0=lon0, lat0=lat0)
        if winding_err:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=f"Turf buffer outside domain ({domain_reason}) produced {winding_err}",
                turf_summary={"winding_error": winding_err},
                metrics={"dist_m": dist_m, "out_of_domain": True},
                rationale=(
                    "Out-of-domain spherical buffers must return undefined instead of a CW-inverted "
                    "antipodal complement ring."
                ),
            )
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf buffer returned geometry despite exceeding spherical/AEQD domain ({domain_reason})"
            ),
            metrics={"dist_m": dist_m, "out_of_domain": True},
            rationale=(
                "Planar GeoJSON cannot represent spherical buffers exceeding pi*R/2 or the AEQD open disk "
                "without antipodal complement or fold-over corruption."
            ),
        )

    assert orig_proj is not None
    if not orig_proj.is_valid:
        proj_invalid_reason = explain_validity(orig_proj)
        if turf_res.result is not None and turf_res.result is not UNDEFINED:
            struct_errs = validate_geojson_structure(turf_res.result)
            if struct_errs:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=(
                        f"Turf buffer returned invalid GeoJSON under AEQD distortion: "
                        f"{struct_errs[0]}"
                    ),
                    metrics={"struct_errors": struct_errs},
                    rationale="Buffer output must have finite coordinates and closed rings.",
                )
            turf_geom_chk = to_shapely(turf_res.result)
            if not turf_geom_chk.is_valid:
                lonlat_reason_chk = explain_validity(turf_geom_chk)
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=(
                        f"Turf buffer produced OGC-invalid lon/lat geometry "
                        f"({lonlat_reason_chk}) under AEQD distortion ({proj_invalid_reason})"
                    ),
                    turf_summary={"lonlat_valid": False, "reason": lonlat_reason_chk},
                )
            winding_err = _check_rfc7946_winding(turf_res.result, lon0=lon0, lat0=lat0)
            if winding_err:
                return EvalResult(
                    verdict=Verdict.SUSPECTED_TURF_BUG,
                    summary=f"Turf buffer {winding_err} under AEQD distortion ({proj_invalid_reason})",
                    turf_summary={"lonlat_valid": True, "winding_error": winding_err},
                )
            orig_holes = count_interior_rings(orig)
            turf_holes = count_interior_rings(turf_geom_chk)
            if orig_holes > 0 and turf_holes < orig_holes:
                if dist_m == 0.0:
                    return EvalResult(
                        verdict=Verdict.SUSPECTED_TURF_BUG,
                        summary=(
                            f"Turf buffer(0) dropped interior holes ({orig_holes} -> "
                            f"{turf_holes}) under AEQD distortion ({proj_invalid_reason})"
                        ),
                    )
                if not turf_geom_chk.is_empty:
                    orig_polys = (
                        [orig]
                        if isinstance(orig, Polygon)
                        else (list(orig.geoms) if isinstance(orig, MultiPolygon) else [])
                    )
                    min_surviving = 0
                    if dist_m < 0.0:
                        for op in orig_polys:
                            ext_ring = LinearRing(op.exterior.coords)
                            holes = [LinearRing(h.coords) for h in op.interiors]
                            max_lat = max(abs(float(c[1])) for c in op.exterior.coords)
                            cos_lat = math.cos(math.radians(min(max_lat, 89.9999)))
                            scale_m = math.radians(1.0) * TURF_EARTH_RADIUS_M * cos_lat
                            for h_idx, h_ring in enumerate(holes):
                                d_deg = float(h_ring.distance(ext_ring))
                                for k_idx, other_h in enumerate(holes):
                                    if k_idx != h_idx:
                                        d_deg = min(d_deg, float(h_ring.distance(other_h)))
                                if d_deg * scale_m > 2.5 * abs(dist_m):
                                    min_surviving += 1
                    elif dist_m > 0.0:
                        m_per_deg = math.radians(1.0) * TURF_EARTH_RADIUS_M
                        safe_shrink_deg = (2.5 * dist_m) / m_per_deg
                        for op in orig_polys:
                            for h in op.interiors:
                                h_coords = [[float(c[0]), float(c[1])] for c in h.coords]
                                if not _is_planar_non_antimeridian_ring(h_coords, is_hole=True):
                                    continue
                                if len(orig_polys) > 1:
                                    hole_poly = Polygon(h_coords)
                                    if any(
                                        other is not op and other.intersects(hole_poly)
                                        for other in orig_polys
                                    ):
                                        continue
                                max_lat_h = max(abs(c[1]) for c in h_coords)
                                cos_lat = math.cos(math.radians(min(max_lat_h, 89.9999)))
                                if cos_lat <= 0.0:
                                    continue
                                scaled_hole = Polygon([(c[0] * cos_lat, c[1]) for c in h_coords])
                                if (
                                    scaled_hole.is_valid
                                    and not scaled_hole.buffer(-safe_shrink_deg).is_empty
                                ):
                                    min_surviving += 1
                    if turf_holes < min_surviving:
                        return EvalResult(
                            verdict=Verdict.SUSPECTED_TURF_BUG,
                            summary=(
                                f"Turf buffer({radius} {units}) dropped strictly-separated interior holes "
                                f"({orig_holes} -> {turf_holes}, >= {min_surviving} must survive) "
                                f"under AEQD distortion ({proj_invalid_reason})"
                            ),
                        )
        return EvalResult(
            verdict=Verdict.ORACLE_LIMITATION,
            summary=f"Valid lon/lat geometry became OGC-invalid in AEQD projection ({proj_invalid_reason})",
            rationale="Do not silently pass AEQD-distorted invalid inputs through GEOS buffer.",
        )

    assert expected_proj is not None

    vanish_tol = 1e-15 * float(orig_proj.area) if dist_m < 0.0 and float(orig_proj.area) > 0.0 else 0.0
    if turf_res.result is UNDEFINED or turf_res.result is None:
        if expected_proj.is_empty or float(expected_proj.area) <= vanish_tol:
            return EvalResult(Verdict.PASS, "Buffer vanished as expected")
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf buffer returned undefined/null, but AEQD+GEOS buffer has area "
                f"{expected_proj.area:.3e} m^2"
            ),
            oracle_summary={"expected_area_m2": float(expected_proj.area)},
        )

    struct_errs = validate_geojson_structure(turf_res.result)
    if struct_errs:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf buffer returned invalid GeoJSON: {struct_errs[0]}",
            metrics={"struct_errors": struct_errs},
            rationale="Buffer output must have finite coordinates and closed rings.",
        )

    turf_geom = to_shapely(turf_res.result)
    # Check 2D validity in lon/lat space (flag pole/antimeridian wrap issues distinctly)
    lonlat_valid = turf_geom.is_valid
    lonlat_reason = "" if lonlat_valid else explain_validity(turf_geom)

    # Project Turf output into the same AEQD plane to measure exact geometric accuracy
    turf_proj = shapely_transform(proj, turf_geom)
    proj_valid = turf_proj.is_empty or turf_proj.is_valid
    proj_reason = "" if proj_valid else explain_validity(turf_proj)

    # For point buffers, also verify boundary vertices against exact sphere distance
    max_radial_rel_err = 0.0
    if isinstance(orig, Point) and radius > 0 and isinstance(turf_geom, Polygon):
        for bx, by in turf_geom.exterior.coords:
            s_sphere = float(GEO_SPHERE.Inverse(lat0, lon0, by, bx)["s12"])
            r_err = abs(s_sphere - dist_m) / dist_m
            if r_err > max_radial_rel_err:
                max_radial_rel_err = r_err

    exp_area = float(expected_proj.area)
    if not lonlat_valid:
        near_seam = abs(lat0) > 85.0 or abs(lon0) > 170.0 or dist_m > 3_000_000.0
        turf_area = float(turf_proj.area) if proj_valid else float("nan")
        if proj_valid:
            denom_inv = max(exp_area, turf_area)
            sym_inv = float(expected_proj.symmetric_difference(turf_proj).area)
            rel_err = (0.0 if sym_inv == 0.0 else 1.0) if denom_inv == 0.0 else sym_inv / denom_inv
        else:
            rel_err = float("nan")
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf buffer produced OGC-invalid lon/lat geometry ({lonlat_reason}); "
                f"aeqd_proj_valid={proj_valid}"
            ),
            turf_summary={
                "lonlat_valid": False,
                "reason": lonlat_reason,
                "proj_valid": proj_valid,
            },
            oracle_summary={"aeqd_area_m2": exp_area},
            metrics={
                "aeqd_rel_sym_diff": rel_err,
                "max_radial_rel_err": max_radial_rel_err,
                "near_seam": near_seam,
            },
            rationale=(
                "Antimeridian/polar wrap without splitting produces invalid GeoJSON polygons."
                if near_seam
                else "Buffer of valid geometry away from poles/antimeridian must be OGC-valid."
            ),
        )

    winding_err = _check_rfc7946_winding(turf_res.result, lon0=lon0, lat0=lat0)
    if winding_err:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf buffer {winding_err}",
            turf_summary={"lonlat_valid": True, "winding_error": winding_err},
            oracle_summary={"aeqd_area_m2": exp_area},
            metrics={"max_radial_rel_err": max_radial_rel_err},
            rationale=(
                "RFC 7946 section 3.1.6 requires CCW exterior rings and CW interior holes, "
                "including spherical orientation across the antimeridian and poles."
            ),
        )

    if not proj_valid:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf buffer is OGC-invalid in AEQD projection ({proj_reason})",
            turf_summary={"lonlat_valid": True, "proj_valid": False, "proj_reason": proj_reason},
            oracle_summary={"aeqd_area_m2": exp_area},
            rationale="Do not silently repair invalid projected buffer output with buffer(0).",
        )

    turf_area = float(turf_proj.area)
    sym_area = float(expected_proj.symmetric_difference(turf_proj).area)
    denom = max(exp_area, turf_area)
    rel_err = (0.0 if sym_area == 0.0 else 1.0) if denom == 0.0 else sym_area / denom

    if rel_err > BUFFER_REL_SYM_DIFF_TOL or max_radial_rel_err > BUFFER_MAX_RADIAL_REL_TOL:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf buffer diverges from AEQD+GEOS: rel_sym_diff={rel_err:.3e}, "
                f"max_radial_rel_err={max_radial_rel_err:.3e}"
            ),
            metrics={
                "aeqd_rel_sym_diff": rel_err,
                "max_radial_rel_err": max_radial_rel_err,
                "turf_area_m2": turf_area,
                "expected_area_m2": exp_area,
            },
        )

    exp_holes = count_interior_rings(expected_proj)
    turf_holes = count_interior_rings(turf_proj)
    if turf_holes != exp_holes:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf buffer interior ring (hole) count mismatch: "
                f"turf={turf_holes}, expected={exp_holes} (rel_sym_diff={rel_err:.3e})"
            ),
            turf_summary={"holes": turf_holes, "aeqd_area_m2": turf_area},
            oracle_summary={"holes": exp_holes, "aeqd_area_m2": exp_area},
            metrics={
                "aeqd_rel_sym_diff": rel_err,
                "turf_holes": turf_holes,
                "expected_holes": exp_holes,
            },
            rationale="Buffer output dropped or fabricated interior hole(s) compared to AEQD+GEOS.",
        )

    exp_comps = _iter_polygon_components(expected_proj)
    turf_comps = _iter_polygon_components(turf_proj)
    exp_parts = len(exp_comps)
    turf_parts = len(turf_comps)
    parts_mismatch = turf_parts != exp_parts
    if not parts_mismatch and exp_parts > 1:
        parts_mismatch = not (
            all(c_exp.intersects(turf_proj) for c_exp in exp_comps)
            and all(c_turf.intersects(expected_proj) for c_turf in turf_comps)
        )
    if parts_mismatch:
        is_critical_transition = False
        if dist_m != 0.0:
            eps = min(max(2e-4 * abs(dist_m), 1e-7), 0.5 * abs(dist_m))
            r_minus = dist_m - eps
            r_plus = dist_m + eps
            buf_minus = orig_proj.buffer(r_minus, quad_segs=steps)
            buf_plus = orig_proj.buffer(r_plus, quad_segs=steps)
            minus_comps = _iter_polygon_components(buf_minus)
            plus_comps = _iter_polygon_components(buf_plus)
            n_minus = len(minus_comps)
            n_plus = len(plus_comps)
            lo = min(exp_parts, n_minus, n_plus)
            hi = max(exp_parts, n_minus, n_plus)
            if (
                lo <= turf_parts <= hi
                and (n_minus != n_plus or n_minus != exp_parts or n_plus != exp_parts)
                and all(c_in.intersects(turf_proj) for c_in in minus_comps)
                and all(
                    sum(1 for c_out in plus_comps if c_turf.intersects(c_out)) == 1
                    for c_turf in turf_comps
                )
            ):
                clusters_ok = True
                for c_out in plus_comps:
                    c_n_minus = sum(1 for c_in in minus_comps if c_in.intersects(c_out))
                    c_n_exp = sum(1 for c_exp in exp_comps if c_exp.intersects(c_out))
                    c_n_turf = sum(1 for c_turf in turf_comps if c_turf.intersects(c_out))
                    c_lo = min(c_n_exp, c_n_minus, 1)
                    c_hi = max(c_n_exp, c_n_minus, 1)
                    if not (c_lo <= c_n_turf <= c_hi):
                        clusters_ok = False
                        break
                    if c_n_turf != c_n_exp and c_n_minus == 1 and c_n_exp == 1:
                        clusters_ok = False
                        break
                is_critical_transition = clusters_ok
        if not is_critical_transition:
            mismatch_kind = (
                "polygon component count mismatch"
                if turf_parts != exp_parts
                else "polygon component correspondence mismatch"
            )
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"Turf buffer {mismatch_kind}: "
                    f"turf={turf_parts}, expected={exp_parts} (rel_sym_diff={rel_err:.3e})"
                ),
                turf_summary={"components": turf_parts, "aeqd_area_m2": turf_area},
                oracle_summary={"components": exp_parts, "aeqd_area_m2": exp_area},
                metrics={
                    "aeqd_rel_sym_diff": rel_err,
                    "turf_components": turf_parts,
                    "expected_components": exp_parts,
                },
                rationale="Buffer output dropped or fabricated polygon component(s) compared to AEQD+GEOS.",
            )

    return EvalResult(
        verdict=Verdict.PASS,
        summary="Match",
        metrics={
            "aeqd_rel_sym_diff": rel_err,
            "max_radial_rel_err": max_radial_rel_err,
        },
    )


# ---------------------------------------------------------------------------
# 5. Geodesic Oracles: distance, bearing, destination, area
# ---------------------------------------------------------------------------


def evaluate_distance(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    p1 = payload["from"]["coordinates"]
    p2 = payload["to"]["coordinates"]
    lon1, lat1 = float(p1[0]), float(p1[1])
    lon2, lat2 = float(p2[0]), float(p2[1])

    if not turf_res.ok:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf distance threw {turf_res.error_type}: {turf_res.error}",
        )

    val = turf_res.result
    if not isinstance(val, (int, float)) or math.isnan(val) or math.isinf(val) or val < 0.0:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf distance returned invalid number: {val!r}",
            turf_summary=val,
            rationale="Geodesic distance between valid coordinates must be finite and non-negative.",
        )

    units = str(payload.get("units", "kilometers"))
    turf_m = units_to_meters(float(val), units)
    sphere_m = float(GEO_SPHERE.Inverse(lat1, lon1, lat2, lon2)["s12"])
    wgs84_m = float(GEO_WGS84.Inverse(lat1, lon1, lat2, lon2)["s12"])

    abs_err_sphere = abs(turf_m - sphere_m)
    rel_err_sphere = abs_err_sphere / max(sphere_m, 1.0)
    abs_err_wgs84 = abs(turf_m - wgs84_m)
    rel_err_wgs84 = abs_err_wgs84 / max(wgs84_m, 1.0)

    metrics = {
        "turf_m": turf_m,
        "sphere_m": sphere_m,
        "wgs84_m": wgs84_m,
        "abs_err_sphere_m": abs_err_sphere,
        "rel_err_sphere": rel_err_sphere,
        "abs_err_wgs84_m": abs_err_wgs84,
        "rel_err_wgs84": rel_err_wgs84,
    }

    # Track 1: Must agree accurately with Turf's declared spherical model (R = 6371008.8m)
    if abs_err_sphere > max(1e-6, sphere_m * 1e-9):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf distance disagrees with exact sphere (R={TURF_EARTH_RADIUS_M}): "
                f"turf={turf_m:.6f}m, sphere={sphere_m:.6f}m (abs_err={abs_err_sphere:.3e}m, rel={rel_err_sphere:.3e})"
            ),
            turf_summary=turf_m,
            oracle_summary={"sphere_m": sphere_m, "wgs84_m": wgs84_m},
            metrics=metrics,
            rationale="Haversine formula should match GeographicLib zero-flattening sphere within numerical precision.",
        )

    # Track 2: Record sphere-vs-WGS84 model difference when notable (>0.1%), within theoretical ~0.6% bound
    if wgs84_m > 1.0 and rel_err_wgs84 > 0.001:
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                f"Matches sphere model (err={abs_err_sphere:.2e}m); differs from WGS84 ellipsoid "
                f"by {rel_err_wgs84 * 100:.3f}% ({abs_err_wgs84:.2f}m)"
            ),
            turf_summary=turf_m,
            oracle_summary={"sphere_m": sphere_m, "wgs84_m": wgs84_m},
            metrics=metrics,
            rationale=(
                "Turf distance documents using spherical Haversine (earthRadius=6371008.8m); "
                "WGS84 ellipsoid flattening (1/298.257) introduces up to ~0.56% expected difference."
            ),
        )

    return EvalResult(Verdict.PASS, "Match", metrics=metrics)


def evaluate_bearing(
    payload: dict[str, Any], turf_res: TurfResult, final: bool = False
) -> EvalResult:
    p1 = payload["start"]["coordinates"]
    p2 = payload["end"]["coordinates"]
    lon1, lat1 = float(p1[0]), float(p1[1])
    lon2, lat2 = float(p2[0]), float(p2[1])

    if not turf_res.ok:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf bearing(final={final}) threw {turf_res.error_type}: {turf_res.error}",
        )

    val = turf_res.result
    if not isinstance(val, (int, float)) or math.isnan(val) or math.isinf(val):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf bearing(final={final}) returned non-finite: {val!r}",
        )

    if val < -180.0 - 1e-12 or val > 180.0 + 1e-12:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf bearing(final={final}) out of documented [-180, 180] range: {val}",
            turf_summary=val,
            rationale="JSDoc specifies return range [-180, 180] degrees.",
        )

    inv_sphere = GEO_SPHERE.Inverse(lat1, lon1, lat2, lon2)
    inv_wgs84 = GEO_WGS84.Inverse(lat1, lon1, lat2, lon2)
    s_sphere = float(inv_sphere["s12"])
    sphere_azi = float(inv_sphere["azi2" if final else "azi1"])
    wgs84_azi = float(inv_wgs84["azi2" if final else "azi1"])

    half_circ = math.pi * TURF_EARTH_RADIUS_M
    # Degenerate bearings: identical points, exact antipodal points, or exact poles
    if s_sphere < 1e-6:
        return EvalResult(
            Verdict.PASS,
            "Coincident points (azimuth undefined; finite value in range)",
            metrics={"turf_deg": val, "s_sphere_m": s_sphere},
        )
    if abs(s_sphere - half_circ) < 1.0:
        return EvalResult(
            Verdict.EXPECTED_MODEL_DIFF,
            f"Antipodal points (geodesic azimuth non-unique); turf={val:.4f}°, sphere={sphere_azi:.4f}°",
            metrics={"turf_deg": val, "sphere_deg": sphere_azi, "wgs84_deg": wgs84_azi},
            rationale="Great-circle azimuth between antipodal points is non-unique.",
        )
    pole_singularity = (abs(lat2) >= 89.999999) if final else (abs(lat1) >= 89.999999)
    if pole_singularity:
        return EvalResult(
            Verdict.EXPECTED_MODEL_DIFF,
            f"Exact pole endpoint (meridian singularity); turf={val:.4f}°, sphere={sphere_azi:.4f}°",
            metrics={"turf_deg": val, "sphere_deg": sphere_azi, "wgs84_deg": wgs84_azi},
            rationale="Azimuth convention at exact geographic poles depends on longitude reference.",
        )

    err_sphere = abs(angle_diff_deg(float(val), sphere_azi))
    err_wgs84 = abs(angle_diff_deg(float(val), wgs84_azi))
    metrics = {
        "turf_deg": float(val),
        "sphere_deg": sphere_azi,
        "wgs84_deg": wgs84_azi,
        "err_sphere_deg": err_sphere,
        "err_wgs84_deg": err_wgs84,
        "final": final,
    }

    if err_sphere > 1e-5:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf bearing(final={final}) disagrees with exact sphere: "
                f"turf={val:.6f}°, sphere={sphere_azi:.6f}° (diff={err_sphere:.3e}°)"
            ),
            turf_summary=val,
            oracle_summary={"sphere_deg": sphere_azi, "wgs84_deg": wgs84_azi},
            metrics=metrics,
            rationale="Spherical great-circle initial/final bearing must match zero-flattening GeographicLib.",
        )

    if err_wgs84 > 0.05:
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                f"Matches sphere bearing (err={err_sphere:.2e}°); differs from WGS84 by {err_wgs84:.4f}°"
            ),
            turf_summary=val,
            oracle_summary={"sphere_deg": sphere_azi, "wgs84_deg": wgs84_azi},
            metrics=metrics,
            rationale="Spherical great-circle azimuth differs slightly from WGS84 ellipsoidal geodesic azimuth.",
        )

    return EvalResult(Verdict.PASS, "Match", metrics=metrics)


def evaluate_destination(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    origin = payload["origin"]["coordinates"]
    lon1, lat1 = float(origin[0]), float(origin[1])
    dist_val = float(payload["distance"])
    bear = float(payload["bearing"])
    units = str(payload.get("units", "kilometers"))
    dist_m = units_to_meters(dist_val, units)

    if not turf_res.ok:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf destination threw {turf_res.error_type}: {turf_res.error}",
        )

    struct_errs = validate_geojson_structure(turf_res.result)
    if struct_errs:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf destination produced invalid GeoJSON: {struct_errs[0]}",
            turf_summary=turf_res.result,
            metrics={"struct_errors": struct_errs},
            rationale="destination must return a valid Point Feature with finite lon/lat coordinates.",
        )

    geom = unwrap_geometry(turf_res.result)
    assert geom is not None
    tlon, tlat = float(geom["coordinates"][0]), float(geom["coordinates"][1])

    if tlat < -90.0 - 1e-12 or tlat > 90.0 + 1e-12:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf destination latitude out of [-90, 90]: {tlat}",
            turf_summary=[tlon, tlat],
        )

    dir_sphere = GEO_SPHERE.Direct(lat1, lon1, bear, dist_m)
    dir_wgs84 = GEO_WGS84.Direct(lat1, lon1, bear, dist_m)
    slat, slon = float(dir_sphere["lat2"]), float(dir_sphere["lon2"])
    wlat, wlon = float(dir_wgs84["lat2"]), float(dir_wgs84["lon2"])

    # Physical distance error on the sphere (handles polar & antimeridian wrapping cleanly)
    err_sphere_m = float(GEO_SPHERE.Inverse(tlat, tlon, slat, slon)["s12"])
    err_wgs84_m = float(GEO_WGS84.Inverse(tlat, tlon, wlat, wlon)["s12"])
    lon_out_of_range = tlon < -180.0 - 1e-12 or tlon > 180.0 + 1e-12

    metrics = {
        "turf_coord": [tlon, tlat],
        "sphere_coord": [slon, slat],
        "wgs84_coord": [wlon, wlat],
        "err_sphere_m": err_sphere_m,
        "err_wgs84_m": err_wgs84_m,
        "lon_out_of_range": lon_out_of_range,
    }

    if err_sphere_m > max(1e-5, abs(dist_m) * 1e-8):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf destination disagrees with exact sphere: pos_err={err_sphere_m:.3e}m "
                f"(turf=[{tlon:.6f},{tlat:.6f}], sphere=[{slon:.6f},{slat:.6f}])"
            ),
            turf_summary=[tlon, tlat],
            oracle_summary={"sphere": [slon, slat], "wgs84": [wlon, wlat]},
            metrics=metrics,
            rationale="Spherical direct geodesic formula must agree with GeographicLib zero-flattening sphere.",
        )

    if abs(tlon) > 360.0 + 1e-12:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Turf destination longitude exceeds [-360, 360]: lon={tlon:.6f} "
                f"(sphere pos_err={err_sphere_m:.2e}m after wrapping)"
            ),
            turf_summary=[tlon, tlat],
            oracle_summary={"sphere": [slon, slat]},
            metrics=metrics,
            rationale="Longitude wrapped beyond a full +-360° turn.",
        )

    if lon_out_of_range:
        # Compute Turf's exact physically continuous unwrapped longitude from departure lon1 and angular distance r.
        lon1_mod = math.fmod(lon1, 360.0)
        lon1_r = math.radians(lon1_mod)
        lat1_r = math.radians(math.fmod(lat1, 360.0))
        brg_r = math.radians(math.fmod(bear, 360.0))
        ang_r = dist_m / TURF_EARTH_RADIUS_M
        sin_num = math.sin(brg_r) * math.sin(ang_r)
        cos_den = math.cos(lat1_r) * math.cos(ang_r) - math.sin(lat1_r) * math.sin(ang_r) * math.cos(brg_r)
        dlon_r = math.atan2(sin_num, cos_den)
        expected_raw_lon = math.degrees(lon1_r + dlon_r)
        expected_unwrapped_lon = math.degrees(math.fmod(lon1_r + dlon_r, 2.0 * math.pi))
        pos_tol_m = max(1e-5, abs(dist_m) * 1e-8)
        lon_tol_deg = min(
            1.0,
            max(
                1e-4,
                math.degrees(
                    pos_tol_m
                    / (TURF_EARTH_RADIUS_M * max(math.cos(math.radians(slat)), 1e-6))
                ),
            ),
        )

        def _lon_matches_continuous(raw_deg: float, mod_deg: float) -> bool:
            if abs(tlon - mod_deg) <= lon_tol_deg:
                return True
            if abs(abs(raw_deg) - 360.0) <= lon_tol_deg and abs(tlon - raw_deg) <= lon_tol_deg:
                return True
            return False

        at_pole_arrival = abs(slat) >= 90.0 - 1e-6
        at_branch_cut = abs(sin_num) < 1e-12 and cos_den < 0.0
        if at_pole_arrival:
            continuous_ok = abs(tlon - lon1_mod) <= 180.0 + 1e-6
        elif at_branch_cut:
            alt_pos_raw = math.degrees(lon1_r + math.pi)
            alt_neg_raw = math.degrees(lon1_r - math.pi)
            alt_pos = math.degrees(math.fmod(lon1_r + math.pi, 2.0 * math.pi))
            alt_neg = math.degrees(math.fmod(lon1_r - math.pi, 2.0 * math.pi))
            continuous_ok = (
                _lon_matches_continuous(expected_raw_lon, expected_unwrapped_lon)
                or _lon_matches_continuous(alt_pos_raw, alt_pos)
                or _lon_matches_continuous(alt_neg_raw, alt_neg)
            )
        else:
            continuous_ok = _lon_matches_continuous(expected_raw_lon, expected_unwrapped_lon)
        metrics["expected_unwrapped_lon"] = expected_unwrapped_lon
        if not continuous_ok:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"Turf destination longitude jumped discontinuously: lon={tlon:.6f} "
                    f"vs expected continuous lon={expected_unwrapped_lon:.6f} (canonical={slon:.6f})"
                ),
                turf_summary=[tlon, tlat],
                oracle_summary={
                    "sphere": [slon, slat],
                    "expected_unwrapped_lon": expected_unwrapped_lon,
                },
                metrics=metrics,
                rationale=(
                    "Unwrapped destination longitude must stay physically continuous from the "
                    "departure longitude and angular distance, not jump by a spurious +-360°."
                ),
            )
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                f"Matches sphere position (err={err_sphere_m:.2e}m); uses unwrapped continuous "
                f"longitude lon={tlon:.6f} (180 < |lon| <= 360 vs GeographicLib [-180, 180])"
            ),
            turf_summary=[tlon, tlat],
            oracle_summary={"sphere": [slon, slat]},
            metrics=metrics,
            rationale=(
                "Turf destination intentionally preserves continuous longitude across +-180° "
                "for downstream ring/circle construction (DECISIONS.md), differing from GeographicLib [-180, 180]."
            ),
        )

    rel_wgs84 = err_wgs84_m / max(abs(dist_m), 1.0)
    if abs(dist_m) > 1.0 and rel_wgs84 > 0.001:
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                f"Matches sphere model (err={err_sphere_m:.2e}m); differs from WGS84 by "
                f"{err_wgs84_m:.2f}m ({rel_wgs84 * 100:.3f}%)"
            ),
            turf_summary=[tlon, tlat],
            oracle_summary={"sphere": [slon, slat], "wgs84": [wlon, wlat]},
            metrics=metrics,
            rationale="Turf destination uses spherical model (earthRadius=6371008.8m) rather than WGS84 ellipsoid.",
        )

    return EvalResult(Verdict.PASS, "Match", metrics=metrics)


_OPP_MERIDIAN_EPS = 1e-12


def _sphere_eriksson_total(pts: list[list[float]], flip: int) -> float:
    """Exact spherical excess anchored at pole `flip` (+1 north, -1 south), safe at anchor pole and +-180."""
    m = len(pts)
    if m < 3:
        return 0.0
    terms: list[float] = []
    for i in range(m):
        lon1, lat1 = float(pts[i][0]), float(pts[i][1])
        lon2, lat2 = float(pts[(i + 1) % m][0]), float(pts[(i + 1) % m][1])
        if flip * lat1 == 90.0 or flip * lat2 == 90.0:
            continue
        dlon_deg = _wrap_dlon_deg(lon1, lon2)
        abs_d = abs(dlon_deg)
        if abs_d == 180.0:
            if flip * (lat1 + lat2) < 0.0:
                terms.append(-2.0 * math.pi if dlon_deg < 0.0 else 2.0 * math.pi)
            continue
        if abs_d > 90.0:
            sin_d = math.copysign(math.sin(math.radians(180.0 - abs_d)), dlon_deg)
        else:
            sin_d = math.sin(math.radians(dlon_deg))
        cos_d = 0.0 if abs_d == 90.0 else math.cos(math.radians(dlon_deg))
        c1 = math.radians(90.0 - flip * lat1) * 0.5
        c2 = math.radians(90.0 - flip * lat2) * 0.5
        s1, k1 = math.sin(c1), math.cos(c1)
        s2, k2 = math.sin(c2), math.cos(c2)
        s12 = s1 * s2
        terms.append(2.0 * math.atan2(s12 * sin_d, k1 * k2 + s12 * cos_d))
    return math.fsum(terms)


def _to_unit_sphere_vec(lon: float, lat: float) -> tuple[float, float, float]:
    if lat == 90.0:
        return (0.0, 0.0, 1.0)
    if lat == -90.0:
        return (0.0, 0.0, -1.0)
    w = ((lon + 180.0) % 360.0) - 180.0
    if w == -180.0:
        w = 180.0
    phi = math.radians(lat)
    cph = math.cos(phi)
    sph = math.sin(phi)
    if w == 0.0:
        return (cph, 0.0, sph)
    if w == 180.0:
        return (-cph, 0.0, sph)
    if w == 90.0:
        return (0.0, cph, sph)
    if w == -90.0:
        return (0.0, -cph, sph)
    lam = math.radians(w)
    return (cph * math.cos(lam), cph * math.sin(lam), sph)


def _sphere_gauss_bonnet_solid(pts: list[list[float]]) -> float:
    """Coordinate-free Gauss-Bonnet left-hand solid angle in [0, 4*pi) for both-poles rings."""
    vecs: list[tuple[float, float, float]] = []
    for pos in pts:
        v = _to_unit_sphere_vec(float(pos[0]), float(pos[1]))
        if vecs:
            dx = v[0] - vecs[-1][0]
            dy = v[1] - vecs[-1][1]
            dz = v[2] - vecs[-1][2]
            if dx * dx + dy * dy + dz * dz <= 1e-30:
                continue
        vecs.append(v)
    if len(vecs) > 1:
        dx = vecs[0][0] - vecs[-1][0]
        dy = vecs[0][1] - vecs[-1][1]
        dz = vecs[0][2] - vecs[-1][2]
        if dx * dx + dy * dy + dz * dz <= 1e-30:
            vecs.pop()
    m = len(vecs)
    if m < 3:
        return 0.0
    normals: list[tuple[float, float, float]] = []
    for i in range(m):
        a = vecs[i]
        b = vecs[(i + 1) % m]
        cx = a[1] * b[2] - a[2] * b[1]
        cy = a[2] * b[0] - a[0] * b[2]
        cz = a[0] * b[1] - a[1] * b[0]
        cn = math.sqrt(cx * cx + cy * cy + cz * cz)
        if cn <= 1e-15:
            return float("nan")
        normals.append((cx / cn, cy / cn, cz / cn))
    turns: list[float] = []
    for i in range(m):
        np_ = normals[i - 1]
        nc = normals[i]
        p = vecs[i]
        sx = np_[1] * nc[2] - np_[2] * nc[1]
        sy = np_[2] * nc[0] - np_[0] * nc[2]
        sz = np_[0] * nc[1] - np_[1] * nc[0]
        sin_t = sx * p[0] + sy * p[1] + sz * p[2]
        cos_t = np_[0] * nc[0] + np_[1] * nc[1] + np_[2] * nc[2]
        turns.append(math.atan2(sin_t, cos_t))
    return (2.0 * math.pi - math.fsum(turns)) % (4.0 * math.pi)


def _analyze_area_ring(ring: list[list[float]], require_4_pts: bool = True) -> dict[str, Any]:
    """Mirror @turf/area analyzeRing() metadata on geographic rings."""
    empty: dict[str, Any] = {
        "valid": False,
        "pts": [],
        "all_geo360": False,
        "all_in_geo_range": False,
        "has_antimeridian_jump": False,
        "is_polar": False,
        "needs_exact_sphere": False,
        "net_wrapped_lon": 0.0,
        "hits_north": False,
        "hits_south": False,
        "has_north_pole_lon_sweep": False,
        "has_south_pole_lon_sweep": False,
        "has_antipodal_edge": False,
    }
    if len(ring) < (4 if require_4_pts else 3) or len(ring[0]) < 2 or len(ring[-1]) < 2:
        return empty
    is_closed = len(ring) > 1 and ring[0][0] == ring[-1][0] and ring[0][1] == ring[-1][1]
    pts = ring[:-1] if is_closed else ring
    n = len(pts)
    if n < 3:
        return empty
    all_geo360 = True
    all_in_geo_range = True
    has_antimeridian_jump = False
    net_wrapped_lon = 0.0
    unwrapped_lon = float(pts[0][0])
    min_lon = unwrapped_lon
    max_lon = unwrapped_lon
    touches_north = False
    touches_south = False
    crosses_north = False
    crosses_south = False
    has_antipodal_edge = False
    has_north_pole_lon_sweep = False
    has_south_pole_lon_sweep = False
    for i in range(n):
        curr = pts[i]
        nxt = pts[0 if i + 1 == n else i + 1]
        if len(curr) < 2 or len(nxt) < 2:
            return empty
        curr_lon = float(curr[0])
        curr_lat = float(curr[1])
        next_lon = float(nxt[0])
        next_lat = float(nxt[1])
        if not (
            math.isfinite(curr_lon)
            and math.isfinite(curr_lat)
            and math.isfinite(next_lon)
            and math.isfinite(next_lat)
        ):
            return empty
        if not all_geo360:
            continue
        if (
            abs(curr_lon) > 360.0
            or abs(curr_lat) > 90.0
            or abs(next_lon) > 360.0
            or abs(next_lat) > 90.0
        ):
            all_geo360 = False
            all_in_geo_range = False
            continue
        if abs(curr_lon) > 180.0 or abs(next_lon) > 180.0:
            all_in_geo_range = False
        curr_north = curr_lat == 90.0
        curr_south = curr_lat == -90.0
        next_north = next_lat == 90.0
        next_south = next_lat == -90.0
        if curr_north:
            touches_north = True
        if curr_south:
            touches_south = True
        raw_delta = next_lon - curr_lon
        delta = _wrap_dlon_deg(curr_lon, next_lon)
        if delta != raw_delta:
            has_antimeridian_jump = True
        if curr_north and next_north and delta != 0.0:
            has_north_pole_lon_sweep = True
        if curr_south and next_south and delta != 0.0:
            has_south_pole_lon_sweep = True
        if (
            not curr_north
            and not curr_south
            and not next_north
            and not next_south
            and abs(abs(delta) - 180.0) <= _OPP_MERIDIAN_EPS
        ):
            lat_sum = curr_lat + next_lat
            if lat_sum > 0.0:
                crosses_north = True
            elif lat_sum < 0.0:
                crosses_south = True
            else:
                has_antipodal_edge = True
        net_wrapped_lon += delta
        if i + 1 < n:
            unwrapped_lon = _step_unwrapped_lon(unwrapped_lon, next_lon)
            if unwrapped_lon < min_lon:
                min_lon = unwrapped_lon
            if unwrapped_lon > max_lon:
                max_lon = unwrapped_lon

    hits_north = all_geo360 and (touches_north or crosses_north)
    hits_south = all_geo360 and (touches_south or crosses_south)
    hits_any_pole = hits_north or hits_south
    is_polar = (
        all_geo360
        and not hits_any_pole
        and not has_antipodal_edge
        and abs(net_wrapped_lon) > 180.0
    )
    crosses_antimeridian = all_geo360 and (
        (min_lon < 180.0 < max_lon)
        or (min_lon < -180.0 < max_lon)
        or (max_lon - min_lon > 180.0)
        or (not all_in_geo_range and has_antimeridian_jump)
    )
    needs_exact_sphere = (
        is_polar
        or crosses_antimeridian
        or (hits_any_pole and not has_antipodal_edge)
    )
    return {
        "valid": True,
        "pts": pts,
        "all_geo360": all_geo360,
        "all_in_geo_range": all_in_geo_range,
        "has_antimeridian_jump": has_antimeridian_jump,
        "is_polar": is_polar,
        "needs_exact_sphere": needs_exact_sphere,
        "net_wrapped_lon": net_wrapped_lon,
        "hits_north": hits_north,
        "hits_south": hits_south,
        "has_north_pole_lon_sweep": has_north_pole_lon_sweep,
        "has_south_pole_lon_sweep": has_south_pole_lon_sweep,
        "has_antipodal_edge": has_antipodal_edge,
    }


def _geodesic_ring_outer_info(geod: Geodesic, ring: list[list[float]]) -> tuple[float, int]:
    """Return (area_m2, encloses_pole) for an outer ring (+1 N, -1 S, 0 none, 2 full globe)."""
    meta = _analyze_area_ring(ring, require_4_pts=False)
    if not meta["valid"]:
        return 0.0, 0
    pts: list[list[float]] = meta["pts"]
    n = len(pts)
    r2 = TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M
    two_pi = 2.0 * math.pi
    four_pi = 4.0 * math.pi

    if meta["hits_north"] and meta["hits_south"]:
        if meta["has_south_pole_lon_sweep"] or meta["has_north_pole_lon_sweep"]:
            flip = 1 if meta["has_south_pole_lon_sweep"] else -1
            solid = min(abs(_sphere_eriksson_total(pts, flip)), four_pi)
            encloses_pole = 2 if solid > four_pi - 1e-6 else 0
            if geod is GEO_SPHERE:
                return solid * r2, encloses_pole
            area0 = float(geod.Polygon(False).area0)
            half_area0 = 0.5 * area0
            acc = Accumulator()
            for i in range(n):
                lon1, lat1 = float(pts[i][0]), float(pts[i][1])
                lon2, lat2 = float(pts[(i + 1) % n][0]), float(pts[(i + 1) % n][1])
                if flip * lat1 == 90.0 or flip * lat2 == 90.0:
                    continue
                dlon_deg = _wrap_dlon_deg(lon1, lon2)
                if flip * lat1 == -90.0 and flip * lat2 == -90.0:
                    acc.Add((dlon_deg / 360.0) * area0)
                    continue
                if abs(dlon_deg) == 180.0:
                    if flip * (lat1 + lat2) < 0.0:
                        acc.Add((-0.5 if dlon_deg < 0.0 else 0.5) * area0)
                    continue
                res = geod.Inverse(lat1, lon1, lat2, lon2, Geodesic.AREA)
                acc.Add((dlon_deg / 360.0) * half_area0 - flip * res["S12"])
            return min(abs(float(acc.Sum())), area0), encloses_pole
        if geod is GEO_SPHERE:
            gb = _sphere_gauss_bonnet_solid(pts)
            if math.isfinite(gb):
                return min(gb, four_pi - gb) * r2, 0
        poly = geod.Polygon(False)
        for pos in pts:
            poly.AddPoint(float(pos[1]), float(pos[0]))
        _, _, area_signed = poly.Compute(False, True)
        return abs(float(area_signed)), 0

    if meta["hits_north"] != meta["hits_south"]:
        flip = 1 if meta["hits_north"] else -1
        sweeps_hit_pole = bool(
            meta["has_north_pole_lon_sweep"]
            if meta["hits_north"]
            else meta["has_south_pole_lon_sweep"]
        )
        e = _sphere_eriksson_total(pts, flip)
        abs_e = min(abs(e), four_pi)
        if not sweeps_hit_pole and abs_e > two_pi and flip * e < 0.0:
            solid = four_pi - abs_e
            encloses_pole = -flip
        else:
            solid = abs_e
            encloses_pole = 0
        if geod is GEO_SPHERE:
            return solid * r2, encloses_pole
        poly = geod.Polygon(False)
        for pos in pts:
            poly.AddPoint(float(pos[1]), float(pos[0]))
        _, _, area_signed = poly.Compute(False, True)
        area0 = float(poly.area0)
        area_val = (area0 - abs(float(area_signed))) if solid > two_pi else abs(float(area_signed))
        return area_val, encloses_pole

    if not _ring_is_polar_enclosing([*pts, pts[0]]):
        if meta["has_antipodal_edge"] and geod is GEO_SPHERE:
            flip = -1 if sum(float(p[1]) for p in pts) < 0.0 else 1
            return min(abs(_sphere_eriksson_total(pts, flip)), four_pi) * r2, 0
        # Non-polar rings avoid both poles; summing signed S12 via Stokes' theorem on
        # E \ {N, S} preserves exact area in [0, area0] without folding > 2*pi to complement.
        acc = Accumulator()
        for i in range(n):
            p1 = pts[i]
            p2 = pts[(i + 1) % n]
            res = geod.Inverse(
                float(p1[1]), float(p1[0]), float(p2[1]), float(p2[0]), Geodesic.AREA
            )
            acc.Add(res["S12"])
        area0 = float(geod.Polygon(False).area0)
        return min(abs(float(acc.Sum())), area0), 0
    if geod is GEO_SPHERE:
        net = float(meta["net_wrapped_lon"])
        area_north = abs(_sphere_polar_cap_area(pts, net, south=False))
        area_south = abs(_sphere_polar_cap_area(pts, net, south=True))
        return min(area_north, area_south), (1 if area_north <= area_south else -1)
    poly = geod.Polygon(False)
    for pos in pts:
        poly.AddPoint(float(pos[1]), float(pos[0]))
    _, _, area_signed = poly.Compute(False, True)
    return abs(float(area_signed)), 0


def _geodesic_ring_hole_area(
    geod: Geodesic, ring: list[list[float]], outer_encloses_pole: int
) -> float:
    meta = _analyze_area_ring(ring, require_4_pts=False)
    if not meta["valid"]:
        return 0.0
    if meta["hits_north"] != meta["hits_south"]:
        pts: list[list[float]] = meta["pts"]
        flip = 1 if meta["hits_north"] else -1
        sweeps_hit_pole = bool(
            meta["has_north_pole_lon_sweep"]
            if meta["hits_north"]
            else meta["has_south_pole_lon_sweep"]
        )
        four_pi = 4.0 * math.pi
        two_pi = 2.0 * math.pi
        e = _sphere_eriksson_total(pts, flip)
        abs_e = min(abs(e), four_pi)
        opp_pole = -flip
        if not sweeps_hit_pole and abs_e > two_pi and (
            outer_encloses_pole == opp_pole
            or (outer_encloses_pole == 2 and flip * e > 0.0)
        ):
            solid = four_pi - abs_e
        else:
            solid = abs_e
        if geod is GEO_SPHERE:
            return solid * (TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M)
        poly = geod.Polygon(False)
        for pos in pts:
            poly.AddPoint(float(pos[1]), float(pos[0]))
        _, _, area_signed = poly.Compute(False, True)
        area0 = float(poly.area0)
        return (area0 - abs(float(area_signed))) if solid > two_pi else abs(float(area_signed))
    return _geodesic_ring_outer_info(geod, ring)[0]


def _geodesic_ring_area(geod: Geodesic, ring: list[list[float]]) -> float:
    return _geodesic_ring_outer_info(geod, ring)[0]


def _polar_ring_pts_net(ring: list[list[float]]) -> tuple[list[list[float]], float]:
    pts = (
        ring[:-1]
        if len(ring) > 1 and ring[0][0] == ring[-1][0] and ring[0][1] == ring[-1][1]
        else ring
    )
    m = len(pts)
    net = (
        sum(_wrap_dlon_deg(float(pts[i][0]), float(pts[(i + 1) % m][0])) for i in range(m))
        if m >= 2
        else 0.0
    )
    return pts, net


def _sphere_polar_cap_solid(
    pts: list[list[float]], net: float, south: bool = False
) -> float:
    """Pole-anchored exact spherical excess solid angle (sr) on S^2 without area0/2 cancellation."""
    m = len(pts)
    if m < 3:
        return 0.0
    excess = _sphere_eriksson_total(pts, -1 if south else 1)
    if net < 0.0:
        excess = -excess
    return excess


def _sphere_polar_cap_area(
    pts: list[list[float]], net: float, south: bool = False
) -> float:
    """Pole-anchored exact spherical excess on S^2 without area0/2 cancellation."""
    return (TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M) * _sphere_polar_cap_solid(
        pts, net, south=south
    )


def _sphere_polar_eq_excess(pts: list[list[float]], net: float) -> float:
    """Exact equatorial excess (2*pi - north_solid) in steradians without 2*pi cancellation."""
    m = len(pts)
    if m < 3:
        return 0.0
    terms: list[float] = []
    for i in range(m):
        lon1, lat1 = float(pts[i][0]), float(pts[i][1])
        lon2, lat2 = float(pts[(i + 1) % m][0]), float(pts[(i + 1) % m][1])
        dlon_deg = _wrap_dlon_deg(lon1, lon2)
        half_dlon = math.radians(dlon_deg) * 0.5
        sin_hd = 1.0 if dlon_deg == 180.0 else (-1.0 if dlon_deg == -180.0 else math.sin(half_dlon))
        cos_hd = 0.0 if dlon_deg in (180.0, -180.0) else math.cos(half_dlon)
        half_lat_sum = math.radians(lat1 + lat2) * 0.5
        half_lat_diff = math.radians(lat1 - lat2) * 0.5
        terms.append(
            2.0 * math.atan2(sin_hd * math.sin(half_lat_sum), cos_hd * math.cos(half_lat_diff))
        )
    excess = math.fsum(terms)
    if net < 0.0:
        excess = -excess
    return excess


def _geodesic_ring_north_info(geod: Geodesic, ring: list[list[float]]) -> tuple[float, float, float]:
    """Return (area_north, net_lon_deg, area_ellipsoid) for a pole-enclosing ring."""
    pts, net = _polar_ring_pts_net(ring)
    if geod is GEO_SPHERE:
        area0 = 4.0 * math.pi * TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M
        return _sphere_polar_cap_area(pts, net, south=False), net, area0
    poly = geod.Polygon(False)
    for pos in pts:
        poly.AddPoint(float(pos[1]), float(pos[0]))
    _, _, area_north = poly.Compute(net < 0.0, False)
    return float(area_north), net, float(poly.area0)


def _close_ring_if_open(ring: list[list[float]]) -> list[list[float]]:
    if (
        len(ring) >= 3
        and len(ring[0]) >= 2
        and len(ring[-1]) >= 2
        and (ring[0][0] != ring[-1][0] or ring[0][1] != ring[-1][1])
    ):
        return [*ring, ring[0]]
    return ring


def _geodesic_ring_south_area(geod: Geodesic, ring: list[list[float]]) -> float:
    """Return exact South-side area in [0, area0) without area0 cancellation near the South Pole."""
    pts, net = _polar_ring_pts_net(ring)
    if geod is GEO_SPHERE:
        return _sphere_polar_cap_area(pts, net, south=True)
    poly = geod.Polygon(False)
    for pos in pts:
        poly.AddPoint(float(pos[1]), float(pos[0]))
    _, _, area_south = poly.Compute(net > 0.0, False)
    return float(area_south)


def _geodesic_ring_eq_excess_area(geod: Geodesic, ring: list[list[float]]) -> float:
    """Return signed equatorial excess (0.5*area0 - area_north) directly without area0/2 cancellation."""
    pts, net = _polar_ring_pts_net(ring)
    m = len(pts)
    if m < 3:
        return 0.0
    if geod is GEO_SPHERE:
        return (TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M) * _sphere_polar_eq_excess(pts, net)
    acc = Accumulator()
    for i in range(m):
        p1 = pts[i]
        p2 = pts[(i + 1) % m]
        res = geod.Inverse(
            float(p1[1]), float(p1[0]), float(p2[1]), float(p2[0]), Geodesic.AREA
        )
        acc.Add(res["S12"])
    excess = float(acc.Sum())
    return -excess if net < 0.0 else excess


def _geodesic_polygon_area(geod: Geodesic, rings: list[list[list[float]]]) -> float:
    if not rings:
        return 0.0
    outer = rings[0]
    holes = rings[1:]
    if _ring_is_polar_enclosing(_close_ring_if_open(outer)):
        polar_holes = [h for h in holes if _ring_is_polar_enclosing(_close_ring_if_open(h))]
        non_polar_holes = [h for h in holes if not _ring_is_polar_enclosing(_close_ring_if_open(h))]
        if len(polar_holes) == 1:
            if geod is GEO_SPHERE:
                outer_pts, outer_net = _polar_ring_pts_net(outer)
                hole_pts, hole_net = _polar_ring_pts_net(polar_holes[0])
                outer_north_sr = _sphere_polar_cap_solid(outer_pts, outer_net, south=False)
                hole_north_sr = _sphere_polar_cap_solid(hole_pts, hole_net, south=False)
                if outer_north_sr < math.pi and hole_north_sr < math.pi:
                    diff_sr = outer_north_sr - hole_north_sr
                elif outer_north_sr > 3.0 * math.pi and hole_north_sr > 3.0 * math.pi:
                    outer_south_sr = _sphere_polar_cap_solid(outer_pts, outer_net, south=True)
                    hole_south_sr = _sphere_polar_cap_solid(hole_pts, hole_net, south=True)
                    diff_sr = hole_south_sr - outer_south_sr
                else:
                    diff_sr = _sphere_polar_eq_excess(hole_pts, hole_net) - _sphere_polar_eq_excess(
                        outer_pts, outer_net
                    )
                diff_north = (TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M) * diff_sr
            else:
                outer_north, outer_net, area0 = _geodesic_ring_north_info(geod, outer)
                hole_north, _, _ = _geodesic_ring_north_info(geod, polar_holes[0])
                if outer_north < 0.25 * area0 and hole_north < 0.25 * area0:
                    diff_north = outer_north - hole_north
                elif outer_north > 0.75 * area0 and hole_north > 0.75 * area0:
                    outer_south = _geodesic_ring_south_area(geod, outer)
                    hole_south = _geodesic_ring_south_area(geod, polar_holes[0])
                    diff_north = hole_south - outer_south
                else:
                    diff_north = _geodesic_ring_eq_excess_area(
                        geod, polar_holes[0]
                    ) - _geodesic_ring_eq_excess_area(geod, outer)
            base = diff_north if outer_net > 0.0 else -diff_north
            return base - sum(_geodesic_ring_hole_area(geod, h, 0) for h in non_polar_holes)
        outer_area, outer_pole = _geodesic_ring_outer_info(geod, outer)
        if not polar_holes:
            outer_pts, outer_net = _polar_ring_pts_net(outer)
            outer_north_sr = _sphere_polar_cap_solid(outer_pts, outer_net, south=False)
            outer_pole = 1 if outer_north_sr <= 2.0 * math.pi else -1
        else:
            outer_pole = 0
        total = outer_area
        for hole in polar_holes:
            total -= _geodesic_ring_area(geod, hole)
        for hole in non_polar_holes:
            total -= _geodesic_ring_hole_area(geod, hole, outer_pole)
        return total
    total, outer_encloses_pole = _geodesic_ring_outer_info(geod, outer)
    for hole in holes:
        total -= _geodesic_ring_hole_area(geod, hole, outer_encloses_pole)
    return total


def _geodesic_geom_area(geod: Geodesic, geom: dict[str, Any] | None) -> float:
    if not isinstance(geom, dict):
        return 0.0
    t = geom.get("type")
    if t == "FeatureCollection":
        return sum(_geodesic_geom_area(geod, f) for f in geom.get("features", []))
    if t == "Feature":
        return _geodesic_geom_area(geod, geom.get("geometry"))
    if t == "GeometryCollection":
        return sum(_geodesic_geom_area(geod, g) for g in geom.get("geometries", []))
    if t == "Polygon":
        return _geodesic_polygon_area(geod, geom.get("coordinates", []))
    if t == "MultiPolygon":
        return sum(
            _geodesic_polygon_area(geod, poly)
            for poly in geom.get("coordinates", [])
        )
    return 0.0


def _wrap_dlon_deg(lon1: float, lon2: float) -> float:
    """Shortest signed longitude delta in [-180, 180], preserving +-180 edge signs."""
    d = lon2 - lon1
    if -180.0 <= d <= 180.0:
        return d
    if 180.0 < d <= 540.0:
        return d - 360.0
    if -540.0 <= d < -180.0:
        return d + 360.0
    if not math.isfinite(d):
        return d
    wrapped = ((d + 180.0) % 360.0) - 180.0
    return 180.0 if wrapped == -180.0 and d > 0.0 else wrapped


def _step_unwrapped_lon(prev_unwrapped: float, next_lon: float) -> float:
    """Advance unwrapped longitude to exact next_lon + 360*k (avoids 1-ULP drift across +-180)."""
    step = _wrap_dlon_deg(prev_unwrapped, next_lon)
    cycles = round((prev_unwrapped + step - next_lon) / 360.0)
    return next_lon if cycles == 0 else next_lon + 360.0 * cycles


def _ring_is_polar_enclosing(ring: list[list[float]]) -> bool:
    """True if a geographic ring strictly encloses a pole (+-360 deg without touching/crossing poles)."""
    meta = _analyze_area_ring(ring, require_4_pts=True)
    return bool(
        meta["valid"]
        and meta["is_polar"]
        and abs(abs(float(meta["net_wrapped_lon"])) - 360.0) <= 1.0
    )


def _ring_hits_pole_non_antipodal(ring: list[list[float]]) -> bool:
    meta = _analyze_area_ring(_close_ring_if_open(ring), require_4_pts=True)
    return bool(
        meta["valid"]
        and (meta["hits_north"] or meta["hits_south"])
        and not meta["has_antipodal_edge"]
    )


def _geom_has_polar_ring(geom: dict[str, Any] | None) -> bool:
    if not isinstance(geom, dict):
        return False
    t = geom.get("type")
    if t == "FeatureCollection":
        return any(_geom_has_polar_ring(f) for f in geom.get("features", []))
    if t == "Feature":
        return _geom_has_polar_ring(geom.get("geometry"))
    if t == "GeometryCollection":
        return any(_geom_has_polar_ring(g) for g in geom.get("geometries", []))
    if t == "Polygon":
        return any(_ring_is_polar_enclosing(r) for r in geom.get("coordinates", []))
    if t == "MultiPolygon":
        return any(_ring_is_polar_enclosing(r) for p in geom.get("coordinates", []) for r in p)
    return False


def _geom_has_pole_hit_ring(geom: dict[str, Any] | None) -> bool:
    if not isinstance(geom, dict):
        return False
    t = geom.get("type")
    if t == "FeatureCollection":
        return any(_geom_has_pole_hit_ring(f) for f in geom.get("features", []))
    if t == "Feature":
        return _geom_has_pole_hit_ring(geom.get("geometry"))
    if t == "GeometryCollection":
        return any(_geom_has_pole_hit_ring(g) for g in geom.get("geometries", []))
    if t == "Polygon":
        return any(_ring_hits_pole_non_antipodal(r) for r in geom.get("coordinates", []))
    if t == "MultiPolygon":
        return any(_ring_hits_pole_non_antipodal(r) for p in geom.get("coordinates", []) for r in p)
    return False


def _unwrap_ring_continuous(ring: list[list[float]]) -> list[list[float]]:
    if not ring:
        return ring
    cur_lon = float(ring[0][0])
    out: list[list[float]] = [[cur_lon, float(ring[0][1]), *ring[0][2:]]]
    for i in range(1, len(ring)):
        cur_lon = _step_unwrapped_lon(cur_lon, float(ring[i][0]))
        out.append([cur_lon, float(ring[i][1]), *ring[i][2:]])
    return out


def _unwrap_poly_continuous(rings: list[list[list[float]]]) -> list[list[list[float]]]:
    if not rings:
        return rings
    unwrapped_outer = _unwrap_ring_continuous(rings[0])
    outer_lons = [p[0] for p in unwrapped_outer]
    outer_mid = 0.5 * (min(outer_lons) + max(outer_lons))
    out = [unwrapped_outer]
    for hole in rings[1:]:
        uh = _unwrap_ring_continuous(hole)
        if uh:
            hlons = [p[0] for p in uh]
            hmid = 0.5 * (min(hlons) + max(hlons))
            shift = 360.0 * round((outer_mid - hmid) / 360.0)
            if shift != 0.0:
                uh = [[p[0] + shift, p[1], *p[2:]] for p in uh]
        out.append(uh)
    return out


def _unwrap_geom_continuous(geom: dict[str, Any]) -> dict[str, Any]:
    """Continuously unwrap non-polar antimeridian or [0, 360] rings and align holes to outer."""
    t = geom.get("type")
    if t == "Polygon":
        return {"type": "Polygon", "coordinates": _unwrap_poly_continuous(geom.get("coordinates", []))}
    if t == "MultiPolygon":
        aligned: list[list[list[list[float]]]] = []
        for poly in geom.get("coordinates", []):
            up = _unwrap_poly_continuous(poly)
            if up and up[0]:
                olons = [p[0] for p in up[0]]
                omid = 0.5 * (min(olons) + max(olons))
                shift = -360.0 * math.floor(omid / 360.0)
                if shift != 0.0:
                    up = [[[p[0] + shift, p[1], *p[2:]] for p in r] for r in up]
            aligned.append(up)
        return {"type": "MultiPolygon", "coordinates": aligned}
    return geom


def _geom_has_extended_lon(geom: dict[str, Any] | None) -> bool:
    if not isinstance(geom, dict):
        return False
    t = geom.get("type")
    if t == "FeatureCollection":
        return any(_geom_has_extended_lon(f) for f in geom.get("features", []))
    if t == "Feature":
        return _geom_has_extended_lon(geom.get("geometry"))
    if t == "GeometryCollection":
        return any(_geom_has_extended_lon(g) for g in geom.get("geometries", []))
    polys = (
        [geom.get("coordinates", [])]
        if t == "Polygon"
        else (geom.get("coordinates", []) if t == "MultiPolygon" else [])
    )
    for poly in polys:
        for ring in poly:
            for pos in ring:
                if len(pos) >= 2 and abs(float(pos[0])) > 180.0:
                    return True
    return False


def _validate_area_input(geom: dict[str, Any], max_lon_jump: float) -> tuple[bool, str]:
    """Validate polygon input for spherical area without misclassifying polar caps or antimeridian shapes."""
    struct_errs = validate_geojson_structure(geom)
    if struct_errs:
        return False, struct_errs[0]

    gtype = geom.get("type")
    if gtype == "FeatureCollection":
        for idx, feat in enumerate(geom.get("features", [])):
            if feat is None:
                continue
            ok, reason = _validate_area_input(feat, _ring_max_lon_jump(feat))
            if not ok:
                return False, f"FeatureCollection[{idx}]: {reason}"
        return True, ""
    if gtype == "Feature":
        inner = geom.get("geometry")
        if inner is None:
            return True, ""
        return _validate_area_input(inner, _ring_max_lon_jump(inner))
    if gtype == "GeometryCollection":
        for idx, sub in enumerate(geom.get("geometries", [])):
            if sub is None:
                continue
            ok, reason = _validate_area_input(sub, _ring_max_lon_jump(sub))
            if not ok:
                return False, f"GeometryCollection[{idx}]: {reason}"
        return True, ""

    def holes_fit_spherical(g: dict[str, Any]) -> bool:
        t = g.get("type")
        polys = [g["coordinates"]] if t == "Polygon" else (g.get("coordinates", []) if t == "MultiPolygon" else [])
        for rings in polys:
            if not rings:
                return False
            if _geodesic_polygon_area(GEO_SPHERE, rings) < -1e-6:
                return False
        return True

    if _geom_has_polar_ring(geom) or _geom_has_pole_hit_ring(geom):
        polys = (
            [geom["coordinates"]]
            if geom.get("type") == "Polygon"
            else (geom.get("coordinates", []) if geom.get("type") == "MultiPolygon" else [])
        )
        for rings in polys:
            if any(
                all(float(p[1]) >= 90.0 for p in r) or all(float(p[1]) <= -90.0 for p in r)
                for r in rings
            ):
                return False, "Degenerate ring collapsed at exact geographic pole"
        if not holes_fit_spherical(geom):
            return False, "Polar polygon hole area exceeds outer ring area"
        return True, ""

    if max_lon_jump > 180.0 or _geom_has_extended_lon(geom):
        # Non-polar antimeridian or [0, 360] crossing polygon: unwrap continuously for planar check
        try:
            unwrapped = to_shapely(_unwrap_geom_continuous(geom))
            if not unwrapped.is_valid:
                return False, f"Invalid on unwrapped antimeridian patch ({explain_validity(unwrapped)})"
        except Exception as exc:
            return False, f"Antimeridian parse error: {exc}"
        if not holes_fit_spherical(geom):
            return False, "Antimeridian polygon hole area exceeds outer ring area"
        return True, ""

    try:
        shp = to_shapely(geom)
        if not shp.is_valid:
            return False, explain_validity(shp)
        return True, ""
    except Exception as exc:
        return False, str(exc)


def _ring_max_lon_jump(geom: dict[str, Any] | None) -> float:
    if not isinstance(geom, dict):
        return 0.0
    gtype = geom.get("type")
    if gtype == "FeatureCollection":
        return max((_ring_max_lon_jump(f) for f in geom.get("features", [])), default=0.0)
    if gtype == "Feature":
        return _ring_max_lon_jump(geom.get("geometry"))
    if gtype == "GeometryCollection":
        return max((_ring_max_lon_jump(g) for g in geom.get("geometries", [])), default=0.0)
    max_jump = 0.0
    rings: list[list[list[float]]] = []
    if gtype == "Polygon":
        rings = geom.get("coordinates", [])
    elif gtype == "MultiPolygon":
        for p in geom.get("coordinates", []):
            rings.extend(p)
    for ring in rings:
        for i in range(len(ring) - 1):
            jump = abs(float(ring[i + 1][0]) - float(ring[i][0]))
            if jump > max_jump:
                max_jump = jump
    return max_jump


def _chamberlain_duquette_ring_area(ring: list[list[float]]) -> float:
    """Independent reference implementation of Chamberlain & Duquette (2007) JPL 07-03 Eq. (1)."""
    is_closed = len(ring) > 1 and ring[0][0] == ring[-1][0] and ring[0][1] == ring[-1][1]
    n = len(ring) - 1 if is_closed else len(ring)
    if n <= 2:
        return 0.0
    factor = (TURF_EARTH_RADIUS_M * TURF_EARTH_RADIUS_M) / 2.0
    d2r = math.pi / 180.0
    lons = [float(ring[i][0]) for i in range(n)]
    meta = _analyze_area_ring(ring, require_4_pts=False)
    if (
        meta["valid"]
        and meta["all_in_geo_range"]
        and not meta["is_polar"]
        and meta["has_antimeridian_jump"]
    ):
        unwrapped = [lons[0]]
        for i in range(1, n):
            unwrapped.append(_step_unwrapped_lon(unwrapped[-1], lons[i]))
        close_lon = _step_unwrapped_lon(unwrapped[-1], lons[0])
        if abs(close_lon - unwrapped[0]) < 1.0:
            lons = unwrapped
    total = 0.0
    for i in range(n):
        lo = lons[i] * d2r
        mid_lat = float(ring[(i + 1) % n][1]) * d2r
        hi = lons[(i + 2) % n] * d2r
        total += (hi - lo) * math.sin(mid_lat)
    return abs(total * factor)


def _chamberlain_duquette_geom_area(geom: dict[str, Any] | None) -> float:
    if not isinstance(geom, dict):
        return 0.0
    t = geom.get("type")
    if t == "FeatureCollection":
        return sum(_chamberlain_duquette_geom_area(f) for f in geom.get("features", []))
    if t == "Feature":
        return _chamberlain_duquette_geom_area(geom.get("geometry"))
    if t == "GeometryCollection":
        return sum(_chamberlain_duquette_geom_area(g) for g in geom.get("geometries", []))
    if t == "Polygon":
        rings = geom.get("coordinates", [])
        if not rings:
            return 0.0
        total = _chamberlain_duquette_ring_area(rings[0])
        for hole in rings[1:]:
            total -= _chamberlain_duquette_ring_area(hole)
        return total
    if t == "MultiPolygon":
        return sum(
            _chamberlain_duquette_geom_area({"type": "Polygon", "coordinates": poly})
            for poly in geom.get("coordinates", [])
        )
    return 0.0


def _turf_ring_needs_exact_sphere(ring: list[list[float]]) -> bool:
    """Mirror @turf/area analyzeRing().needsExactSphere predicate exactly."""
    meta = _analyze_area_ring(ring, require_4_pts=True)
    return bool(meta["valid"] and meta["needs_exact_sphere"])


def _turf_ring_valid_and_geo360(ring: list[list[float]]) -> tuple[bool, bool]:
    """Mirror @turf/area analyzeRing() validity (n > 0) and allGeo360 flag."""
    if len(ring) < 4 or len(ring[0]) < 2 or len(ring[-1]) < 2:
        return False, False
    is_closed = ring[0][0] == ring[-1][0] and ring[0][1] == ring[-1][1]
    n = len(ring) - 1 if is_closed else len(ring)
    if n < 3:
        return False, False
    all_geo360 = True
    for i in range(n):
        pos = ring[i]
        if len(pos) < 2:
            return False, False
        lon, lat = float(pos[0]), float(pos[1])
        if not (math.isfinite(lon) and math.isfinite(lat)):
            return False, False
        if abs(lon) > 360.0 or abs(lat) > 90.0:
            all_geo360 = False
    return True, all_geo360


def _turf_hybrid_geom_area(geom: dict[str, Any] | None) -> float:
    """Per-polygon hybrid reference matching @turf/area (exact sphere on AM/polar/wide, CD on regular)."""
    if not isinstance(geom, dict):
        return 0.0
    t = geom.get("type")
    if t == "FeatureCollection":
        return sum(_turf_hybrid_geom_area(f) for f in geom.get("features", []))
    if t == "Feature":
        return _turf_hybrid_geom_area(geom.get("geometry"))
    if t == "GeometryCollection":
        return sum(_turf_hybrid_geom_area(g) for g in geom.get("geometries", []))
    if t == "MultiPolygon":
        return sum(
            _turf_hybrid_geom_area({"type": "Polygon", "coordinates": poly})
            for poly in geom.get("coordinates", [])
        )
    if t == "Polygon":
        rings = geom.get("coordinates", [])
        if not rings:
            return 0.0
        outer_valid, all_rings_geo360 = _turf_ring_valid_and_geo360(rings[0])
        if not outer_valid:
            return 0.0
        for hole in rings[1:]:
            hole_valid, hole_geo360 = _turf_ring_valid_and_geo360(hole)
            if hole_valid and not hole_geo360:
                all_rings_geo360 = False
        if all_rings_geo360 and any(_turf_ring_needs_exact_sphere(ring) for ring in rings):
            return _geodesic_polygon_area(GEO_SPHERE, rings)
        return _chamberlain_duquette_geom_area(geom)
    return 0.0


def evaluate_area(payload: dict[str, Any], turf_res: TurfResult) -> EvalResult:
    raw_geojson = payload["geojson"]

    if not turf_res.ok:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf area threw {turf_res.error_type}: {turf_res.error}",
        )

    val = turf_res.result
    if not isinstance(val, (int, float)) or math.isnan(val) or math.isinf(val):
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf area returned non-finite value: {val!r}",
        )

    turf_area = float(val)
    if not isinstance(raw_geojson, dict):
        return EvalResult(
            verdict=Verdict.INVALID_INPUT_DIFF,
            summary=f"Invalid input GeoJSON ({type(raw_geojson).__name__}; turf_area={turf_area:.3e} m^2)",
            metrics={"turf_area": turf_area},
            rationale="Input must be a GeoJSON Geometry, Feature, or FeatureCollection.",
        )

    gtype = raw_geojson.get("type")
    if gtype == "Feature" and raw_geojson.get("geometry") is None:
        geom: dict[str, Any] = raw_geojson
    elif gtype == "FeatureCollection":
        geom = raw_geojson
    else:
        unwrapped = unwrap_geometry(raw_geojson)
        if unwrapped is None:
            return EvalResult(
                verdict=Verdict.INVALID_INPUT_DIFF,
                summary=f"Invalid input GeoJSON (type={gtype!r}; turf_area={turf_area:.3e} m^2)",
                metrics={"turf_area": turf_area},
                rationale="Input violates structural GeoJSON validity.",
            )
        geom = unwrapped

    struct_errs = validate_geojson_structure(geom)
    if struct_errs:
        return EvalResult(
            verdict=Verdict.INVALID_INPUT_DIFF,
            summary=f"Invalid input polygon ({struct_errs[0]}; turf_area={turf_area:.3e} m^2)",
            metrics={"turf_area": turf_area},
            rationale="Input polygon violates structural GeoJSON validity.",
        )

    max_lon_jump = _ring_max_lon_jump(geom)
    input_valid, invalid_reason = _validate_area_input(geom, max_lon_jump)
    sphere_area = _geodesic_geom_area(GEO_SPHERE, geom)
    wgs84_area = _geodesic_geom_area(GEO_WGS84, geom)
    cd_area = _chamberlain_duquette_geom_area(geom)
    hybrid_area = _turf_hybrid_geom_area(geom)

    if not input_valid:
        return EvalResult(
            verdict=Verdict.INVALID_INPUT_DIFF,
            summary=(
                f"Invalid input polygon ({invalid_reason}; turf_area={turf_area:.3e} m^2, "
                f"geod_sphere={sphere_area:.3e} m^2)"
            ),
            metrics={"turf_area": turf_area, "sphere_area": sphere_area, "wgs84_area": wgs84_area},
            rationale="Input polygon violates OGC/spherical validity (e.g. hole outside outer ring).",
        )

    if turf_area < 0.0:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=f"Turf area returned negative area {turf_area:.3e} m^2 for valid polygon",
            metrics={"turf_area": turf_area, "sphere_area": sphere_area},
        )

    rel_err_sphere = (
        abs(turf_area - sphere_area) / sphere_area
        if sphere_area > 0.0
        else (0.0 if turf_area == 0.0 else 1.0)
    )
    rel_err_wgs84 = (
        abs(turf_area - wgs84_area) / wgs84_area
        if wgs84_area > 0.0
        else (0.0 if turf_area == 0.0 else 1.0)
    )
    rel_err_cd = (
        abs(turf_area - cd_area) / abs(cd_area)
        if abs(cd_area) > 0.0
        else (0.0 if turf_area == 0.0 else 1.0)
    )
    rel_err_hybrid = (
        abs(turf_area - hybrid_area) / abs(hybrid_area)
        if abs(hybrid_area) > 0.0
        else (0.0 if turf_area == 0.0 else 1.0)
    )

    metrics = {
        "turf_area": turf_area,
        "cd_ref_area": cd_area,
        "hybrid_ref_area": hybrid_area,
        "sphere_area": sphere_area,
        "wgs84_area": wgs84_area,
        "rel_err_cd": rel_err_cd,
        "rel_err_hybrid": rel_err_hybrid,
        "rel_err_sphere": rel_err_sphere,
        "rel_err_wgs84": rel_err_wgs84,
        "max_lon_jump_deg": max_lon_jump,
    }

    # Only bypass hybrid check when Turf matches exact spherical excess within tight
    # numerical precision (1e-9 for >= 1 m^2, 1e-7 for sub-m^2 IEEE-754 cancellation) so dropped
    # small holes (e.g. 4e-6) and tiny positive polygons returning 0.0 are always caught.
    sphere_bypass_tol = 1e-9 if sphere_area >= 1.0 else 1e-7
    hybrid_rel_tol = 1e-9 if abs(hybrid_area) >= 1.0 else 1e-7

    if max_lon_jump > 180.0 and rel_err_sphere > 0.01 and rel_err_hybrid > hybrid_rel_tol:
        return EvalResult(
            verdict=Verdict.SUSPECTED_TURF_BUG,
            summary=(
                f"Antimeridian/polar polygon (lon jump {max_lon_jump:.1f}°) yields wrong area: "
                f"turf={turf_area:.3e} m^2 vs sphere={sphere_area:.3e} m^2 (rel_err={rel_err_sphere:.3e})"
            ),
            turf_summary=turf_area,
            oracle_summary={"sphere_area": sphere_area, "wgs84_area": wgs84_area},
            metrics=metrics,
            rationale=(
                "ringArea computes (upperX - lowerX) * sin(middleY) without unwrapping longitude "
                "differences across +-180°, miscomputing antimeridian and polar-cap polygons."
            ),
        )

    if rel_err_sphere > sphere_bypass_tol:
        # Track 1: Must match per-polygon exact/CD hybrid reference (do not excuse CD fallback on exact-sphere polygons)
        if rel_err_hybrid > hybrid_rel_tol:
            return EvalResult(
                verdict=Verdict.SUSPECTED_TURF_BUG,
                summary=(
                    f"Turf area disagrees with both exact sphere (rel_err={rel_err_sphere:.3e}) "
                    f"and hybrid reference (turf={turf_area:.6e}, "
                    f"hybrid_ref={hybrid_area:.6e}, cd_ref={cd_area:.6e})"
                ),
                metrics=metrics,
            )
        # Track 2: Exact hybrid (Chamberlain-Duquette) match with notable (>1%) spherical truncation error
        if rel_err_sphere > 0.01:
            return EvalResult(
                verdict=Verdict.EXPECTED_MODEL_DIFF,
                summary=(
                    f"Matches Chamberlain-Duquette formula (err={rel_err_hybrid:.1e}), but formula "
                    f"truncation error vs exact sphere is {rel_err_sphere * 100:.2f}% "
                    f"(turf={turf_area:.3e}, sphere={sphere_area:.3e})"
                ),
                turf_summary=turf_area,
                oracle_summary={"sphere_area": sphere_area, "wgs84_area": wgs84_area},
                metrics=metrics,
                rationale=(
                    "Chamberlain & Duquette (2007) trapezoidal spherical approximation incurs "
                    "O(dlat * tan|lat| / 2) and O(dlon^2) truncation error near poles and on wide edges."
                ),
            )

    # Track 3: Quantify spherical vs WGS84 ellipsoid model difference
    if rel_err_wgs84 > 0.002:
        return EvalResult(
            verdict=Verdict.EXPECTED_MODEL_DIFF,
            summary=(
                f"Matches sphere approximation (rel_err_sphere={rel_err_sphere * 100:.4f}%); "
                f"differs from WGS84 ellipsoid by {rel_err_wgs84 * 100:.3f}%"
            ),
            turf_summary=turf_area,
            oracle_summary={"sphere_area": sphere_area, "wgs84_area": wgs84_area},
            metrics=metrics,
            rationale="Turf area uses spherical approximation (R=6371008.8m) instead of WGS84 ellipsoid.",
        )

    return EvalResult(Verdict.PASS, "Match", metrics=metrics)


# ---------------------------------------------------------------------------
# 6. Robustness Probe Oracle
# ---------------------------------------------------------------------------


def evaluate_robustness(
    op: str, tags: tuple[str, ...], turf_res: TurfResult
) -> EvalResult:
    """Evaluate how gracefully Turf handles NaN, Infinity, empty, unclosed, and degenerate inputs."""
    if not turf_res.ok:
        err_type = turf_res.error_type or ""
        if err_type in ("TypeError", "RangeError", "ReferenceError", "TimeoutError"):
            return EvalResult(
                verdict=Verdict.ROBUSTNESS_ISSUE,
                summary=f"{op} crashed with unguarded {err_type}: {turf_res.error}",
                turf_summary={"errorType": err_type, "error": turf_res.error},
                rationale="Malformed input triggered an unguarded JS runtime error instead of a domain Error.",
            )
        return EvalResult(
            verdict=Verdict.PASS,
            summary=f"{op} rejected malformed input cleanly ({err_type}: {turf_res.error})",
            turf_summary={"errorType": err_type, "error": turf_res.error},
        )

    res = turf_res.result
    if has_non_finite(res):
        return EvalResult(
            verdict=Verdict.ROBUSTNESS_ISSUE,
            summary=f"{op} silently propagated NaN/Infinity in output: {res!r}",
            turf_summary=res,
            rationale="Returning NaN/Infinity silently corrupts downstream GeoJSON or numeric calculations.",
        )

    if isinstance(res, dict) and "type" in res:
        struct_errs = validate_geojson_structure(res)
        if struct_errs:
            return EvalResult(
                verdict=Verdict.ROBUSTNESS_ISSUE,
                summary=f"{op} silently returned structurally invalid GeoJSON: {struct_errs[0]}",
                turf_summary={"struct_errors": struct_errs},
                rationale="Malformed input yielded invalid GeoJSON without throwing.",
            )

    if "nan" in tags or "inf" in tags:
        return EvalResult(
            verdict=Verdict.ROBUSTNESS_ISSUE,
            summary=f"{op} accepted NaN/Infinity input and returned {res!r} without throwing",
            turf_summary=res,
            rationale="Non-finite coordinates were silently treated as finite/false instead of rejected.",
        )

    return EvalResult(
        verdict=Verdict.PASS,
        summary=f"{op} handled edge input without crash or NaN -> {type(res).__name__}",
        turf_summary=res if isinstance(res, (bool, int, float, type(None))) else type(res).__name__,
    )
