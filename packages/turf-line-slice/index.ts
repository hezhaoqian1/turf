import { getCoords, getType } from "@turf/invariant";
import {
  Coord,
  degreesToRadians as toRad,
  isObject,
  lineString as linestring,
} from "@turf/helpers";
import { nearestPointOnLine } from "@turf/nearest-point-on-line";
import type { Feature, LineString, Point, Position } from "geojson";

/**
 * Takes a {@link LineString|line}, a start {@link Point}, and a stop point
 * and returns a subsection of the line in-between those points.
 * The start & stop points don't need to fall exactly on the line.
 *
 * This can be useful for extracting only the part of a route between waypoints.
 *
 * @function
 * @param {Coord} startPt starting point
 * @param {Coord} stopPt stopping point
 * @param {Feature<LineString>|LineString} line line to slice
 * @returns {Feature<LineString>} sliced line
 * @example
 * var line = turf.lineString([
 *     [-77.031669, 38.878605],
 *     [-77.029609, 38.881946],
 *     [-77.020339, 38.884084],
 *     [-77.025661, 38.885821],
 *     [-77.021884, 38.889563],
 *     [-77.019824, 38.892368]
 * ]);
 * var start = turf.point([-77.029609, 38.881946]);
 * var stop = turf.point([-77.021884, 38.889563]);
 *
 * var sliced = turf.lineSlice(start, stop, line);
 *
 * //addToMap
 * var addToMap = [start, stop, line]
 */
function lineSlice(
  startPt: Coord,
  stopPt: Coord,
  line: Feature<LineString> | LineString
): Feature<LineString> {
  if (!line) throw new Error("line is required");
  if (
    !isObject(line) ||
    (line.type === "Feature" && !isObject(line.geometry)) ||
    getType(line) !== "LineString"
  )
    throw new Error("line must be a LineString");
  assertPointArg(startPt, "startPt");
  assertPointArg(stopPt, "stopPt");

  const startV = nearestPointOnLine(line, startPt);
  const stopV = nearestPointOnLine(line, stopPt);
  const coords: Position[] = getCoords(line);

  const s1 = startV.properties.segmentIndex;
  const s2 = stopV.properties.segmentIndex;
  const [first, second] =
    s1 < s2 ||
    (s1 === s2 && segOffset(startV, coords) <= segOffset(stopV, coords))
      ? [startV, stopV]
      : [stopV, startV];

  const firstPos = resolveEndpoint(first, coords);
  const secondPos = resolveEndpoint(second, coords);
  const clipCoords: Position[] = [firstPos];
  const lastMid = Math.min(second.properties.segmentIndex, coords.length - 2);
  for (let i = first.properties.segmentIndex + 1; i <= lastMid; i++) {
    if (clipCoords.length === 1 && isDupVertex(coords[i], firstPos)) continue;
    clipCoords.push(coords[i].slice());
  }
  const last = clipCoords[clipCoords.length - 1];
  if (clipCoords.length < 2 || !isDupVertex(secondPos, last))
    clipCoords.push(secondPos);
  const props =
    line.type === "Feature" && isObject(line.properties)
      ? { ...line.properties }
      : {};
  return linestring(clipCoords, props);
}

type SnapVertex = Feature<
  Point,
  { segmentIndex: number; segmentDistance: number }
>;

function assertPointArg(pt: unknown, name: string): void {
  if (!pt) throw new Error(`${name} is required`);
  if (Array.isArray(pt)) return;
  const rec = isObject(pt) ? (pt as Record<string, unknown>) : null;
  const geom = rec?.type === "Feature" ? rec.geometry : rec;
  const g = isObject(geom) ? (geom as Record<string, unknown>) : null;
  if (!g || g.type !== "Point" || !Array.isArray(g.coordinates))
    throw new Error(`${name} must be a Point or position`);
}

function isDupVertex(a: Position, b: Position): boolean {
  if (a[0] !== b[0] || a[1] !== b[1]) return false;
  for (let d = 2, n = Math.min(a.length, b.length); d < n; d++)
    if (a[d] !== b[d]) return false;
  return true;
}

// Offset along segmentIndex; zero when nearestPointOnLine snapped to prev segment end (#3016).
function segOffset(v: SnapVertex, coords: Position[]): number {
  const i = v.properties.segmentIndex;
  const c = v.geometry.coordinates;
  if (i < coords.length - 1 && c[0] === coords[i][0] && c[1] === coords[i][1])
    return 0;
  return v.properties.segmentDistance;
}

// Keep snapped longitudes on the host segment's continuous branch and interpolate Z/M.
function resolveEndpoint(v: SnapVertex, coords: Position[]): Position {
  const pos = v.geometry.coordinates.slice();
  const seg = Math.min(v.properties.segmentIndex, coords.length - 2);
  const a = coords[seg];
  const b = coords[seg + 1];
  const half = (b[0] - a[0]) * 0.5;
  if (Math.abs(half) <= 90) {
    const mid = a[0] + half;
    const delta = mid - pos[0];
    if (Math.abs(delta) > 180) {
      const c = pos[0] + Math.round(delta / 360) * 360;
      const lonTol = 1e-9 / Math.max(Math.cos(toRad(pos[1])), 1e-8);
      if (Number.isFinite(c) && Math.abs(c - mid) <= Math.abs(half) + lonTol)
        pos[0] = c;
    }
  }
  const minDim = Math.min(a.length, b.length);
  if (pos.length === 2 && minDim > 2) {
    const segLen = arcRad(a, b);
    const t = segLen > 0 ? Math.min(1, arcRad(a, pos) / segLen) : 0;
    for (let d = 2; d < minDim; d++)
      pos.push(t === 0 ? a[d] : t === 1 ? b[d] : a[d] + (b[d] - a[d]) * t);
  }
  return pos;
}

function arcRad(a: Position, b: Position): number {
  let dLon = b[0] - a[0];
  if (Math.abs(dLon) > 180 && Math.abs(a[0]) <= 180 && Math.abs(b[0]) <= 180)
    dLon = dLon > 0 ? b[0] - 180 - (a[0] + 180) : b[0] + 180 - (a[0] - 180);
  const sLat = Math.sin(toRad(b[1] - a[1]) * 0.5);
  const sLon = Math.sin(toRad(dLon) * 0.5);
  const h =
    sLat * sLat + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * sLon * sLon;
  return 2 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, h))));
}

export { lineSlice };
export default lineSlice;
