import {
  BBox,
  Feature,
  Geometry,
  LineString,
  MultiLineString,
  MultiPoint,
  MultiPolygon,
  Point,
  Polygon,
  Position,
} from "geojson";
import { bbox as calcBbox } from "@turf/bbox";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import { booleanPointOnLine as isPointOnLine } from "@turf/boolean-point-on-line";
import { getGeom } from "@turf/invariant";

const ULP_TOLERANCE = 1e-14;
// Wider slack only adds harmless split params on grazing crossings.
const SPLIT_PARAM_TOLERANCE = 1e-12;

/**
 * booleanContains returns True if the second geometry is completely contained by the first geometry.
 * The interiors of both geometries must intersect, and the interior and boundary of the second geometry must not intersect the exterior of the first geometry.
 *
 * booleanContains(a, b) is equivalent to booleanWithin(b, a)
 *
 * @function
 * @param {Geometry|Feature<any>} feature1 GeoJSON Feature or Geometry
 * @param {Geometry|Feature<any>} feature2 GeoJSON Feature or Geometry
 * @returns {boolean} true/false
 * @example
 * var line = turf.lineString([[1, 1], [1, 2], [1, 3], [1, 4]]);
 * var point = turf.point([1, 2]);
 *
 * turf.booleanContains(line, point);
 * //=true
 */
function booleanContains(
  feature1: Feature<Geometry | null> | Geometry,
  feature2: Feature<Geometry | null> | Geometry
): boolean {
  const geom1 = unwrapGeometry(feature1);
  const geom2 = unwrapGeometry(feature2);
  if (!geom1 || !geom2) return false;

  switch (geom1.type) {
    case "Point":
      if (geom2.type === "Point")
        return compareCoords(geom1.coordinates, geom2.coordinates);
      break;
    case "MultiPoint":
      if (geom2.type === "Point") return isPointInMultiPoint(geom1, geom2);
      if (geom2.type === "MultiPoint")
        return isMultiPointInMultiPoint(geom1, geom2);
      break;
    case "LineString":
      if (geom2.type === "Point")
        return isPointInLineInterior(geom2.coordinates, geom1);
      if (geom2.type === "LineString") return isLineOnLine(geom1, geom2);
      if (geom2.type === "MultiPoint") return isMultiPointOnLine(geom1, geom2);
      break;
    case "Polygon":
    case "MultiPolygon":
      if (
        geom2.type === "Point" ||
        geom2.type === "MultiPoint" ||
        geom2.type === "LineString" ||
        geom2.type === "Polygon" ||
        geom2.type === "MultiPolygon" ||
        (geom1.type === "MultiPolygon" && geom2.type === "MultiLineString")
      ) {
        const aligned = alignAntimeridianPair(geom1, geom2, feature1);
        if (aligned === null) return false;
        const [p1, g2] = aligned;
        if (g2.type === "Point") {
          return (
            p1.coordinates.length > 0 &&
            booleanPointInPolygon(g2, withoutBBox(p1), { ignoreBoundary: true })
          );
        }
        if (g2.type === "MultiPoint") return isMultiPointInPoly(p1, g2);
        if (g2.type === "LineString")
          return lineInPolygonal(p1, g2) === "interior";
        if (p1.type === "Polygon") {
          if (g2.type === "Polygon") return isPolyInPoly(p1, g2);
          if (g2.type === "MultiPolygon") return isMultiPolyInPoly(p1, g2);
        } else {
          if (g2.type === "MultiLineString")
            return isMultiLineStringInMultiPolygon(p1, g2);
          if (g2.type === "Polygon") return isPolygonInMultiPolygon(p1, g2);
          if (g2.type === "MultiPolygon")
            return isMultiPolygonInMultiPolygon(p1, g2);
        }
      }
      break;
    default:
      throw new Error("feature1 " + geom1.type + " geometry not supported");
  }
  throw new Error("feature2 " + geom2.type + " geometry not supported");
}

function unwrapGeometry(
  input: Feature<Geometry | null> | Geometry
): Geometry | null {
  if (!input) return null;
  return input.type === "Feature" ? (input.geometry ?? null) : getGeom(input);
}

// Strips Geometry.bbox so 3D, antimeridian, or stale bboxes do not trigger false negatives.
function withoutBBox<T extends Polygon | MultiPolygon>(geom: T): T {
  if (geom.bbox === undefined) return geom;
  return { type: geom.type, coordinates: geom.coordinates } as T;
}

type BBox2D = [number, number, number, number];
type CoordTree = Position | Position[] | Position[][] | Position[][][];
type SimpleGeometry = Exclude<Geometry, { type: "GeometryCollection" }>;

function parseBBox2D(bbox: BBox): BBox2D | null {
  const len = bbox.length;
  if (len !== 4 && len !== 6) return null;
  const out: BBox2D =
    len === 6
      ? [bbox[0], bbox[1], bbox[3], bbox[4]]
      : [bbox[0], bbox[1], bbox[2], bbox[3]];
  return out.every(Number.isFinite) ? out : null;
}

// -1: coord outside bounded antimeridian strip; 0: in strip, no shift; 1: shift needed.
function scanAntimeridian(
  node: CoordTree,
  minX: number,
  maxX: number,
  splitLon: number
): -1 | 0 | 1 {
  if (!node.length) return 0;
  if (typeof node[0] === "number") {
    const pos = node as Position;
    if (pos.length < 2) return 0;
    const x = pos[0];
    if (!((x >= minX && x <= maxX + 360) || (x >= minX - 360 && x <= maxX)))
      return -1;
    return x < splitLon ? 1 : 0;
  }
  let needsShift: 0 | 1 = 0;
  for (const child of node as CoordTree[]) {
    const s = scanAntimeridian(child, minX, maxX, splitLon);
    if (s < 0) return -1;
    if (s) needsShift = 1;
  }
  return needsShift;
}

function shiftCoords(node: CoordTree, splitLon: number): CoordTree {
  if (!node.length) return node;
  if (typeof node[0] === "number") {
    const pos = node as Position;
    return pos.length >= 2 && pos[0] < splitLon ? [pos[0] + 360, pos[1]] : pos;
  }
  const arr = node as CoordTree[];
  return arr.map((c) => shiftCoords(c, splitLon)) as CoordTree;
}

// Aligns a polygonal container carrying an RFC 7946 §5.2 antimeridian bbox and
// its child geometry into continuous [minX, maxX + 360] space. Returns null if
// geom2 enters the excluded (maxX, minX) gap (cannot be contained).
function alignAntimeridianPair<
  G1 extends Polygon | MultiPolygon,
  G2 extends SimpleGeometry,
>(
  geom1: G1,
  geom2: G2,
  bboxSource: Feature<Geometry | null> | Geometry = geom1
): [G1, G2] | null {
  const bbox =
    bboxSource.bbox ??
    (bboxSource.type === "Feature" ? bboxSource.geometry?.bbox : undefined);
  const b = bbox ? parseBBox2D(bbox) : null;
  if (!b) return [geom1, geom2];
  const [minX, minY, maxX, maxY] = b;
  if (
    minY > maxY ||
    minX <= maxX ||
    Math.abs(minX) > 180 ||
    Math.abs(maxX) > 180
  ) {
    return [geom1, geom2];
  }
  const splitLon = (minX + maxX) / 2;
  const s1 = scanAntimeridian(geom1.coordinates, minX, maxX, splitLon);
  if (s1 < 0) return [withoutBBox(geom1), geom2];
  const s2 = scanAntimeridian(geom2.coordinates, minX, maxX, splitLon);
  if (s2 < 0) return null;
  const shift = <T extends SimpleGeometry>(g: T): T =>
    ({
      type: g.type,
      coordinates: shiftCoords(g.coordinates, splitLon),
    }) as T;
  return [s1 ? shift(geom1) : withoutBBox(geom1), s2 ? shift(geom2) : geom2];
}

// OGC mod-2 boundary rule: closed non-degenerate lines have empty boundary;
// open lines exclude start/end vertices even when revisited or repeated.
function isPointInLineInterior(pt: Position, line: LineString): boolean {
  const coords = line.coordinates;
  if (pt.length < 2 || coords.length < 2) return false;
  const closed =
    coords.length >= 3 &&
    compareCoords(coords[0], coords[coords.length - 1]) &&
    coords.some((c) => !compareCoords(c, coords[0]));
  if (
    !closed &&
    (compareCoords(pt, coords[0]) ||
      compareCoords(pt, coords[coords.length - 1]))
  ) {
    return false;
  }
  return isPointOnLine(pt, line);
}

function isPolygonInMultiPolygon(
  multiPolygon: MultiPolygon,
  polygon: Polygon
): boolean {
  if (!multiPolygon.coordinates.length || !polygon.coordinates.length)
    return false;
  const aligned = alignAntimeridianPair(multiPolygon, polygon);
  if (aligned === null) return false;
  const poly = withoutBBox(aligned[1]);
  const polygonBbox = calcBbox(poly);
  return aligned[0].coordinates.some((coords) =>
    isPolyInPoly({ type: "Polygon", coordinates: coords }, poly, polygonBbox)
  );
}

function isMultiLineStringInMultiPolygon(
  multiPolygon: MultiPolygon,
  multiLineString: MultiLineString
): boolean {
  if (!multiPolygon.coordinates.length || !multiLineString.coordinates.length)
    return false;
  const aligned = alignAntimeridianPair(multiPolygon, multiLineString);
  if (aligned === null) return false;
  const mp = withoutBBox(aligned[0]);
  const mpBbox = calcBbox(mp);
  const allRings = mp.coordinates.flat(1);
  let oneInterior = false;
  for (const coordinates of aligned[1].coordinates) {
    if (coordinates.length < 2) return false;
    const status = lineInPolygonal(
      mp,
      { type: "LineString", coordinates },
      allRings,
      mpBbox
    );
    if (status === "outside") return false;
    if (status === "interior") oneInterior = true;
  }
  return oneInterior;
}

function isMultiPolygonInMultiPolygon(
  multiPolygon1: MultiPolygon,
  multiPolygon2: MultiPolygon
): boolean {
  if (!multiPolygon1.coordinates.length || !multiPolygon2.coordinates.length)
    return false;
  const aligned = alignAntimeridianPair(multiPolygon1, multiPolygon2);
  if (aligned === null) return false;
  return aligned[1].coordinates.every((coordinates) =>
    isPolygonInMultiPolygon(aligned[0], { type: "Polygon", coordinates })
  );
}

function isMultiPolyInPoly(
  polygon: Polygon,
  multiPolygon: MultiPolygon
): boolean {
  if (!polygon.coordinates.length || !multiPolygon.coordinates.length)
    return false;
  const aligned = alignAntimeridianPair(polygon, multiPolygon);
  if (aligned === null) return false;
  const poly = withoutBBox(aligned[0]);
  return aligned[1].coordinates.every((coordinates) =>
    isPolyInPoly(poly, { type: "Polygon", coordinates })
  );
}

function isPointInMultiPoint(multiPoint: MultiPoint, pt: Point): boolean {
  return multiPoint.coordinates.some((c) => compareCoords(c, pt.coordinates));
}

function isMultiPointInMultiPoint(
  multiPoint1: MultiPoint,
  multiPoint2: MultiPoint
): boolean {
  return (
    multiPoint1.coordinates.length > 0 &&
    multiPoint2.coordinates.length > 0 &&
    multiPoint2.coordinates.every((c2) =>
      multiPoint1.coordinates.some((c1) => compareCoords(c2, c1))
    )
  );
}

function isMultiPointOnLine(
  lineString: LineString,
  multiPoint: MultiPoint
): boolean {
  if (lineString.coordinates.length < 2 || !multiPoint.coordinates.length)
    return false;
  let haveFoundInteriorPoint = false;
  for (const coord of multiPoint.coordinates) {
    if (coord.length < 2 || !isPointOnLine(coord, lineString)) return false;
    if (!haveFoundInteriorPoint && isPointInLineInterior(coord, lineString)) {
      haveFoundInteriorPoint = true;
    }
  }
  return haveFoundInteriorPoint;
}

function isMultiPointInPoly(
  polygonal: Polygon | MultiPolygon,
  multiPoint: MultiPoint
): boolean {
  if (!polygonal.coordinates.length || !multiPoint.coordinates.length)
    return false;
  const aligned = alignAntimeridianPair(polygonal, multiPoint);
  if (aligned === null) return false;
  const poly = withoutBBox(aligned[0]);
  let oneInside = false;
  for (const coord of aligned[1].coordinates) {
    if (!booleanPointInPolygon(coord, poly)) return false;
    if (!oneInside)
      oneInside = booleanPointInPolygon(coord, poly, { ignoreBoundary: true });
  }
  return oneInside;
}

function isLineOnLine(
  lineString1: LineString,
  lineString2: LineString
): boolean {
  const coords1 = lineString1.coordinates;
  const coords2 = lineString2.coordinates;
  if (coords1.length < 2 || coords2.length < 2) return false;
  if (!coords2.every((pt) => isPointOnLine(pt, lineString1))) return false;
  let hasNonZeroSegment = false;
  for (let i = 0; i < coords2.length - 1; i++) {
    if (compareCoords(coords2[i], coords2[i + 1])) continue;
    hasNonZeroSegment = true;
    if (!isSegmentCoveredByLine(coords2[i], coords2[i + 1], coords1))
      return false;
  }
  return hasNonZeroSegment || isPointInLineInterior(coords2[0], lineString1);
}

function coordsScale(
  a: Position,
  b: Position,
  c: Position,
  d: Position
): number {
  return Math.max(
    Math.abs(a[0]),
    Math.abs(a[1]),
    Math.abs(b[0]),
    Math.abs(b[1]),
    Math.abs(c[0]),
    Math.abs(c[1]),
    Math.abs(d[0]),
    Math.abs(d[1])
  );
}

// 1D parametric interval coverage of segment a->b by collinear segments of lineCoords.
function isSegmentCoveredByLine(
  a: Position,
  b: Position,
  lineCoords: Position[]
): boolean {
  const [ax, ay] = a;
  const dx = b[0] - ax;
  const dy = b[1] - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return true;
  const segLen = Math.sqrt(lenSq);
  const intervals: [number, number][] = [];

  for (let i = 0; i < lineCoords.length - 1; i++) {
    const c = lineCoords[i];
    const d = lineCoords[i + 1];
    if (compareCoords(c, d)) continue;
    const dx2 = d[0] - c[0];
    const dy2 = d[1] - c[1];
    const edgeLen = Math.hypot(dx2, dy2);
    if (Math.abs(dx * dy2 - dy * dx2) > ULP_TOLERANCE * segLen * edgeLen)
      continue;
    const crossTol =
      ULP_TOLERANCE *
      Math.min(coordsScale(a, b, c, d), Math.max(segLen, edgeLen)) *
      segLen;
    if (
      Math.abs((c[0] - ax) * dy - (c[1] - ay) * dx) > crossTol ||
      Math.abs((d[0] - ax) * dy - (d[1] - ay) * dx) > crossTol
    ) {
      continue;
    }
    const tc = ((c[0] - ax) * dx + (c[1] - ay) * dy) / lenSq;
    const td = ((d[0] - ax) * dx + (d[1] - ay) * dy) / lenSq;
    const lo = Math.max(0, Math.min(tc, td));
    const hi = Math.min(1, Math.max(tc, td));
    if (hi > lo) intervals.push([lo, hi]);
  }

  if (!intervals.length) return false;
  intervals.sort((u, v) => u[0] - v[0]);
  if (intervals[0][0] > ULP_TOLERANCE) return false;
  let covered = intervals[0][1];
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i][0] > covered + ULP_TOLERANCE) return false;
    if (intervals[i][1] > covered) covered = intervals[i][1];
  }
  return covered >= 1 - ULP_TOLERANCE;
}

// Exact for axis-aligned vectors; Higham 2-ULP product bound otherwise.
function isCrossZero(ux: number, uy: number, vx: number, vy: number): boolean {
  const p1 = ux * vy;
  const p2 = uy * vx;
  const d = Math.abs(p1 - p2);
  if (ux === 0 || uy === 0 || vx === 0 || vy === 0) return d === 0;
  return d <= 2 * Number.EPSILON * (Math.abs(p1) + Math.abs(p2));
}

// Single-pass split and classification of edge a->b against `rings` and `polygonal`.
function classifyEdgeInPolygonal(
  a: Position,
  b: Position,
  polygonal: Polygon | MultiPolygon,
  rings: Position[][],
  stopOn: "outside" | "interior"
): { hasInterior: boolean; hasOutside: boolean } {
  const [ax, ay] = a;
  const [bx, by] = b;
  const dx1 = bx - ax;
  const dy1 = by - ay;
  const segLenSq = dx1 * dx1 + dy1 * dy1;
  if (segLenSq === 0) return { hasInterior: false, hasOutside: false };
  const aabbPad =
    Math.max(4 * Number.EPSILON, ULP_TOLERANCE) *
    Math.max(Math.abs(ax), Math.abs(ay), Math.abs(bx), Math.abs(by));
  const segMinX = Math.min(ax, bx) - aabbPad;
  const segMaxX = Math.max(ax, bx) + aabbPad;
  const segMinY = Math.min(ay, by) - aabbPad;
  const segMaxY = Math.max(ay, by) + aabbPad;
  const params: number[] = [0, 1];
  const boundaryIntervals: [number, number][] = [];

  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      const [cx, cy] = ring[i];
      const [dx, dy] = ring[i + 1];
      if (
        Math.max(cx, dx) < segMinX ||
        Math.min(cx, dx) > segMaxX ||
        Math.max(cy, dy) < segMinY ||
        Math.min(cy, dy) > segMaxY
      ) {
        continue;
      }
      const dx2 = dx - cx;
      const dy2 = dy - cy;
      if (dx2 === 0 && dy2 === 0) continue;

      if (!isCrossZero(dx1, dy1, dx2, dy2)) {
        const denom = dx1 * dy2 - dy1 * dx2;
        const t = ((cx - ax) * dy2 - (cy - ay) * dx2) / denom;
        const u = ((cx - ax) * dy1 - (cy - ay) * dx1) / denom;
        if (
          u >= -SPLIT_PARAM_TOLERANCE &&
          u <= 1 + SPLIT_PARAM_TOLERANCE &&
          t > ULP_TOLERANCE &&
          t < 1 - ULP_TOLERANCE
        ) {
          params.push(t);
        }
      } else {
        const tc = ((cx - ax) * dx1 + (cy - ay) * dy1) / segLenSq;
        const td = ((dx - ax) * dx1 + (dy - ay) * dy1) / segLenSq;
        const lo = Math.max(0, Math.min(tc, td));
        const hi = Math.min(1, Math.max(tc, td));
        if (
          hi > lo &&
          isCrossZero(ax - cx, ay - cy, dx2, dy2) &&
          isCrossZero(bx - cx, by - cy, dx2, dy2)
        ) {
          boundaryIntervals.push([lo, hi]);
          if (lo > ULP_TOLERANCE && lo < 1 - ULP_TOLERANCE) params.push(lo);
          if (hi > ULP_TOLERANCE && hi < 1 - ULP_TOLERANCE) params.push(hi);
        }
      }
    }
  }

  if (params.length > 2) params.sort((p, q) => p - q);
  let hasInterior = false;
  let hasOutside = false;
  for (let k = 0; k < params.length - 1; k++) {
    const t0 = params[k];
    const t1 = params[k + 1];
    if (t1 - t0 <= ULP_TOLERANCE) continue;
    const tm = (t0 + t1) / 2;
    if (boundaryIntervals.some(([lo, hi]) => tm >= lo && tm <= hi)) continue;
    if (
      booleanPointInPolygon([ax + tm * dx1, ay + tm * dy1], polygonal, {
        ignoreBoundary: true,
      })
    ) {
      hasInterior = true;
      if (stopOn === "interior") return { hasInterior, hasOutside };
    } else {
      hasOutside = true;
      if (stopOn === "outside") return { hasInterior, hasOutside };
    }
  }
  return { hasInterior, hasOutside };
}

function isLineInPoly(polygon: Polygon, linestring: LineString): boolean {
  return lineInPolygonal(polygon, linestring) === "interior";
}

function lineInPolygonal(
  polygonal: Polygon | MultiPolygon,
  linestring: LineString,
  preRings?: Position[][],
  preBbox?: BBox
): "outside" | "boundary" | "interior" {
  if (!polygonal.coordinates.length || linestring.coordinates.length < 2)
    return "outside";
  let geom = polygonal;
  let line = linestring;
  if (!preRings) {
    const aligned = alignAntimeridianPair(polygonal, linestring);
    if (aligned === null) return "outside";
    geom = withoutBBox(aligned[0]);
    line = aligned[1];
  }
  const coords = line.coordinates;
  if (
    !doBBoxOverlap(
      preBbox ?? calcBbox(geom),
      calcBbox(line, { recompute: true })
    )
  ) {
    return "outside";
  }
  if (!coords.every((pt) => booleanPointInPolygon(pt, geom))) return "outside";

  const rings =
    preRings ??
    (geom.type === "Polygon" ? geom.coordinates : geom.coordinates.flat(1));
  let hasInteriorSegment = false;
  let hasNonZeroEdge = false;
  for (let i = 0; i < coords.length - 1; i++) {
    if (compareCoords(coords[i], coords[i + 1])) continue;
    hasNonZeroEdge = true;
    const { hasInterior, hasOutside } = classifyEdgeInPolygonal(
      coords[i],
      coords[i + 1],
      geom,
      rings,
      "outside"
    );
    if (hasOutside) return "outside";
    if (hasInterior) hasInteriorSegment = true;
  }
  if (!hasNonZeroEdge) {
    return booleanPointInPolygon(coords[0], geom, { ignoreBoundary: true })
      ? "interior"
      : "boundary";
  }
  return hasInteriorSegment ? "interior" : "boundary";
}

// Finds a strictly interior point of a Polygon by scanning vertex y-gaps in descending gap order.
function findPolygonInteriorPoint(polygon: Polygon): Position | null {
  const poly = withoutBBox(polygon);
  const rings = poly.coordinates;
  if (!rings.length || rings[0].length < 4) return null;
  const ys: number[] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) ys.push(ring[i][1]);
  }
  if (ys.length < 3) return null;
  ys.sort((a, b) => a - b);

  const gaps: { gap: number; ym: number }[] = [];
  for (let i = 0; i < ys.length - 1; i++) {
    const gap = ys[i + 1] - ys[i];
    if (gap > 0) gaps.push({ gap, ym: (ys[i] + ys[i + 1]) / 2 });
  }
  gaps.sort((a, b) => b.gap - a.gap);

  for (const { ym } of gaps) {
    const xs: number[] = [];
    for (const ring of rings) {
      for (let i = 0; i < ring.length - 1; i++) {
        const [x1, y1] = ring[i];
        const [x2, y2] = ring[i + 1];
        if ((y1 < ym && y2 > ym) || (y2 < ym && y1 > ym)) {
          xs.push(x1 + ((ym - y1) / (y2 - y1)) * (x2 - x1));
        }
      }
    }
    xs.sort((a, b) => a - b);
    let bestWidth = 0;
    let bestPoint: Position | null = null;
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const width = xs[i + 1] - xs[i];
      if (width <= bestWidth) continue;
      const xm = (xs[i] + xs[i + 1]) / 2;
      if (
        xm > xs[i] &&
        xm < xs[i + 1] &&
        booleanPointInPolygon([xm, ym], poly, { ignoreBoundary: true })
      ) {
        bestWidth = width;
        bestPoint = [xm, ym];
      }
    }
    if (bestPoint !== null) return bestPoint;
  }
  return null;
}

function ringViolatesPolygonal(
  ring: Position[],
  target: Polygon,
  targetRings: Position[][],
  stopOn: "outside" | "interior"
): boolean {
  const forbidOutside = stopOn === "outside";
  for (const pt of ring) {
    const violated = forbidOutside
      ? !booleanPointInPolygon(pt, target)
      : booleanPointInPolygon(pt, target, { ignoreBoundary: true });
    if (violated) return true;
  }
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    if (compareCoords(a, b)) continue;
    const res = classifyEdgeInPolygonal(a, b, target, targetRings, stopOn);
    if (forbidOutside ? res.hasOutside : res.hasInterior) return true;
  }
  return false;
}

function isPolyInPoly(
  feature1: Feature<Polygon> | Polygon,
  feature2: Feature<Polygon> | Polygon,
  feature2Bbox?: BBox
): boolean {
  const raw1 = unwrapGeometry(feature1);
  const raw2 = unwrapGeometry(feature2);
  if (!raw1 || raw1.type !== "Polygon" || !raw2 || raw2.type !== "Polygon")
    return false;
  const aligned = alignAntimeridianPair(raw1, raw2, feature1);
  if (aligned === null) return false;
  const poly1 = withoutBBox(aligned[0]);
  const poly2 = withoutBBox(aligned[1]);
  const rings1 = poly1.coordinates;
  const rings2 = poly2.coordinates;
  if (
    !rings1.length ||
    !rings2.length ||
    rings1[0].length < 4 ||
    rings2[0].length < 4 ||
    !doBBoxOverlap(
      calcBbox(poly1),
      aligned[1] === raw2 ? (feature2Bbox ?? calcBbox(poly2)) : calcBbox(poly2)
    )
  ) {
    return false;
  }

  // 1) boundary(poly2) ⊆ poly1; 2) Int(poly2) ∩ Int(poly1) ≠ ∅; 3) holes(poly1) ∩ Int(poly2) = ∅.
  for (const ring of rings2) {
    if (ringViolatesPolygonal(ring, poly1, rings1, "outside")) return false;
  }
  const poly2Interior = findPolygonInteriorPoint(poly2);
  if (
    poly2Interior === null ||
    !booleanPointInPolygon(poly2Interior, poly1, { ignoreBoundary: true })
  ) {
    return false;
  }
  for (let h = 1; h < rings1.length; h++) {
    const holeRing = rings1[h];
    if (holeRing.length < 4) continue;
    if (ringViolatesPolygonal(holeRing, poly2, rings2, "interior"))
      return false;
    const holeInterior = findPolygonInteriorPoint({
      type: "Polygon",
      coordinates: [holeRing],
    });
    if (
      holeInterior !== null &&
      booleanPointInPolygon(holeInterior, poly2, { ignoreBoundary: true })
    ) {
      return false;
    }
  }
  return true;
}

function doBBoxOverlap(bbox1: BBox, bbox2: BBox): boolean {
  if (
    (bbox1.length !== 4 && bbox1.length !== 6) ||
    (bbox2.length !== 4 && bbox2.length !== 6)
  ) {
    return true;
  }
  const b1 = parseBBox2D(bbox1);
  const b2 = parseBBox2D(bbox2);
  if (!b1 || !b2) return false;
  const [minX1, minY1, maxX1, maxY1] = b1;
  const [minX2, minY2, maxX2, maxY2] = b2;
  if (minY1 > minY2 || maxY1 < maxY2) return false;
  const wraps1 = minX1 > maxX1;
  const wraps2 = minX2 > maxX2;
  if (wraps1 === wraps2) return minX1 <= minX2 && maxX1 >= maxX2;
  if (wraps1) {
    // RFC 7946 §5.2 antimeridian bbox covers [minX1, 180] U [-180, maxX1].
    return (
      (minX2 >= minX1 && maxX2 <= 180) || (minX2 >= -180 && maxX2 <= maxX1)
    );
  }
  return minX1 <= -180 && maxX1 >= 180;
}

function compareCoords(pair1: number[], pair2: number[]): boolean {
  return (
    pair1.length >= 2 &&
    pair2.length >= 2 &&
    pair1[0] === pair2[0] &&
    pair1[1] === pair2[1]
  );
}

function getMidpoint(pair1: number[], pair2: number[]): Position {
  return [(pair1[0] + pair2[0]) / 2, (pair1[1] + pair2[1]) / 2];
}

export {
  booleanContains,
  isPolygonInMultiPolygon,
  isPointInMultiPoint,
  isMultiPointInMultiPoint,
  isMultiPointOnLine,
  isMultiPointInPoly,
  isLineOnLine,
  isLineInPoly,
  isPolyInPoly,
  isMultiPolyInPoly,
  doBBoxOverlap,
  compareCoords,
  getMidpoint,
};

export default booleanContains;
