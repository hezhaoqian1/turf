"""Automatic GeoJSON test-case shrinker for extracting minimal reproducible bug fixtures."""

from __future__ import annotations

import copy
from collections.abc import Callable
from typing import Any

from oracles import _signed_ring_area_2d, check_winding_preserved, to_shapely

GeoJSONObj = dict[str, Any]
Predicate = Callable[[dict[str, Any]], bool]


def _geom_is_valid_if_checked(obj: Any) -> bool:
    if not isinstance(obj, dict) or "type" not in obj:
        return True
    try:
        g = to_shapely(obj)
        return bool(g.is_valid)
    except Exception:
        return False


def _all_geoms_valid(payload: dict[str, Any], geom_keys: list[str]) -> bool:
    return all(_geom_is_valid_if_checked(payload[k]) for k in geom_keys if k in payload)


def _round_numeric_seq(obj: Any, decimals: int) -> Any:
    if isinstance(obj, float):
        return round(obj, decimals)
    if isinstance(obj, list):
        return [_round_numeric_seq(x, decimals) for x in obj]
    return obj


def _round_coords(obj: Any, decimals: int) -> Any:
    """Round floats ONLY in GeoJSON coordinates and bbox fields, preserving Feature.properties verbatim."""
    if isinstance(obj, list):
        return [_round_coords(x, decimals) for x in obj]
    if isinstance(obj, dict):
        out: dict[str, Any] = {}
        for k, v in obj.items():
            if k in ("coordinates", "bbox"):
                out[k] = _round_numeric_seq(v, decimals)
            elif k in ("geometry", "features", "geometries"):
                out[k] = _round_coords(v, decimals)
            else:
                out[k] = copy.deepcopy(v)
        return out
    return obj


def _count_vertices(obj: Any) -> int:
    if isinstance(obj, list):
        if obj and isinstance(obj[0], (int, float)):
            return 1
        return sum(_count_vertices(x) for x in obj)
    if isinstance(obj, dict):
        return sum(_count_vertices(v) for v in obj.values())
    return 0


def _shrink_geometry_candidates(geom: GeoJSONObj) -> list[GeoJSONObj]:
    """Yield structurally smaller single-step candidates for a GeoJSON object."""
    gtype = geom.get("type")
    candidates: list[GeoJSONObj] = []

    if gtype == "Feature":
        inner = geom.get("geometry")
        if isinstance(inner, dict):
            for sub in _shrink_geometry_candidates(inner):
                c = copy.deepcopy(geom)
                c["geometry"] = sub
                candidates.append(c)
        return candidates

    if gtype == "FeatureCollection":
        feats = geom.get("features", [])
        if len(feats) > 1:
            # Try halving first for fast shrinking on large collections
            if len(feats) >= 6:
                mid = len(feats) // 2
                for subset in (feats[:mid], feats[mid:]):
                    c = copy.deepcopy(geom)
                    c["features"] = copy.deepcopy(subset)
                    candidates.append(c)
            for idx in range(len(feats)):
                c = copy.deepcopy(geom)
                c["features"] = copy.deepcopy(feats[:idx] + feats[idx + 1 :])
                candidates.append(c)
        for idx, feat in enumerate(feats):
            for sub in _shrink_geometry_candidates(feat):
                c = copy.deepcopy(geom)
                c["features"][idx] = sub
                candidates.append(c)
        return candidates

    if gtype == "GeometryCollection":
        geoms = geom.get("geometries", [])
        if len(geoms) > 1:
            for idx in range(len(geoms)):
                c = copy.deepcopy(geom)
                c["geometries"] = copy.deepcopy(geoms[:idx] + geoms[idx + 1 :])
                candidates.append(c)
        for idx, g in enumerate(geoms):
            for sub in _shrink_geometry_candidates(g):
                c = copy.deepcopy(geom)
                c["geometries"][idx] = sub
                candidates.append(c)
        return candidates

    if gtype == "MultiPolygon":
        polys = geom.get("coordinates", [])
        if len(polys) == 1:
            # Simplify MultiPolygon(1) -> Polygon if bug persists
            candidates.append({"type": "Polygon", "coordinates": copy.deepcopy(polys[0])})
        elif len(polys) > 1:
            for idx in range(len(polys)):
                c = copy.deepcopy(geom)
                c["coordinates"] = copy.deepcopy(polys[:idx] + polys[idx + 1 :])
                candidates.append(c)
        for p_idx, rings in enumerate(polys):
            sub_poly = {"type": "Polygon", "coordinates": rings}
            for sub in _shrink_geometry_candidates(sub_poly):
                c = copy.deepcopy(geom)
                c["coordinates"][p_idx] = sub["coordinates"]
                candidates.append(c)
        return candidates

    if gtype == "Polygon":
        rings = geom.get("coordinates", [])
        # 1. Try dropping holes
        if len(rings) > 1:
            for h_idx in range(1, len(rings)):
                c = copy.deepcopy(geom)
                c["coordinates"] = copy.deepcopy(rings[:h_idx] + rings[h_idx + 1 :])
                candidates.append(c)
        # 2. Try dropping vertices from rings (keep >= 4 positions and preserve ring winding!)
        for r_idx, ring in enumerate(rings):
            if len(ring) > 4:
                orig_area = _signed_ring_area_2d(ring)
                n_unique = len(ring) - 1
                for v_idx in range(n_unique):
                    new_pts = [copy.deepcopy(ring[i]) for i in range(n_unique) if i != v_idx]
                    new_pts.append(copy.deepcopy(new_pts[0]))
                    if abs(orig_area) > 1e-18:
                        new_area = _signed_ring_area_2d(new_pts)
                        if abs(new_area) <= 1e-18 or (orig_area > 0.0) != (new_area > 0.0):
                            continue
                    c = copy.deepcopy(geom)
                    c["coordinates"][r_idx] = new_pts
                    candidates.append(c)
        return candidates

    if gtype == "LineString":
        coords = geom.get("coordinates", [])
        is_closed = (
            len(coords) >= 4
            and coords[0][0] == coords[-1][0]
            and coords[0][1] == coords[-1][1]
        )
        if is_closed:
            # Preserve closed-ring topology (at least 4 positions = 3 unique + close)
            if len(coords) > 4:
                n_unique = len(coords) - 1
                for idx in range(n_unique):
                    new_pts = [copy.deepcopy(coords[i]) for i in range(n_unique) if i != idx]
                    new_pts.append(copy.deepcopy(new_pts[0]))
                    c = copy.deepcopy(geom)
                    c["coordinates"] = new_pts
                    candidates.append(c)
        elif len(coords) > 2:
            for idx in range(len(coords)):
                c = copy.deepcopy(geom)
                c["coordinates"] = copy.deepcopy(coords[:idx] + coords[idx + 1 :])
                candidates.append(c)
        return candidates

    if gtype == "MultiPoint":
        coords = geom.get("coordinates", [])
        if len(coords) > 1:
            for idx in range(len(coords)):
                c = copy.deepcopy(geom)
                c["coordinates"] = copy.deepcopy(coords[:idx] + coords[idx + 1 :])
                candidates.append(c)
        return candidates

    if gtype == "MultiLineString":
        lines = geom.get("coordinates", [])
        if len(lines) > 1:
            for idx in range(len(lines)):
                c = copy.deepcopy(geom)
                c["coordinates"] = copy.deepcopy(lines[:idx] + lines[idx + 1 :])
                candidates.append(c)
        for l_idx, line in enumerate(lines):
            if len(line) > 2:
                for idx in range(len(line)):
                    c = copy.deepcopy(geom)
                    c["coordinates"][l_idx] = copy.deepcopy(line[:idx] + line[idx + 1 :])
                    candidates.append(c)
        return candidates

    return candidates


def shrink_payload(
    payload: dict[str, Any],
    still_fails: Predicate,
    max_checks: int = 120,
) -> tuple[dict[str, Any], dict[str, int]]:
    """Shrink a failing test payload while preserving the failure and OGC input validity."""
    geom_keys = [
        k
        for k, v in payload.items()
        if isinstance(v, dict) and "type" in v
    ]
    require_valid = _all_geoms_valid(payload, geom_keys)

    best = copy.deepcopy(payload)
    orig_vertices = _count_vertices(best)
    checks = 0

    # Phase 1-3: structural shrinking until fixed point or budget exhausted
    improved = True
    while improved and checks < max_checks:
        improved = False
        for key in geom_keys:
            candidates = _shrink_geometry_candidates(best[key])
            for cand_geom in candidates:
                if checks >= max_checks:
                    break
                cand_payload = copy.deepcopy(best)
                cand_payload[key] = cand_geom
                if require_valid and not _all_geoms_valid(cand_payload, geom_keys):
                    continue
                checks += 1
                if still_fails(cand_payload):
                    best = cand_payload
                    improved = True
                    break
            if improved:
                break

    # Phase 4: clean coordinate rounding (from coarse to fine)
    for decimals in (0, 1, 2, 3, 4, 6):
        if checks >= max_checks + 10:
            break
        rounded = copy.deepcopy(best)
        for key in geom_keys:
            rounded[key] = _round_coords(rounded[key], decimals)
        if rounded == best:
            break
        if require_valid and not _all_geoms_valid(rounded, geom_keys):
            continue
        if any(check_winding_preserved(best[k], rounded[k]) is not None for k in geom_keys):
            continue
        checks += 1
        if still_fails(rounded):
            best = rounded
            break

    stats = {
        "orig_vertices": orig_vertices,
        "shrunk_vertices": _count_vertices(best),
        "checks": checks,
    }
    return best, stats
