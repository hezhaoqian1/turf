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

const SPLITTER = 134217729;
const F64_BUF = new ArrayBuffer(8);
const F64_VIEW = new DataView(F64_BUF);
const INV_2_53 = Number.EPSILON / 2;
const ZERO_RAT: Rat = [0n, 1n];
const ONE_RAT: Rat = [1n, 1n];

type Dyadic = [bigint, number];
type Rat = [bigint, bigint];
type RationalPoint = {
  mxNum: bigint;
  mxExp: number;
  myNum: bigint;
  myExp: number;
  den: bigint;
  mxLo: number;
  mxHi: number;
  myLo: number;
  myHi: number;
};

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
  let hasNonZeroSegment = false;
  for (let i = 0; i < coords2.length - 1; i++) {
    if (compareCoords(coords2[i], coords2[i + 1])) continue;
    hasNonZeroSegment = true;
    if (!isSegmentCoveredByLine(coords2[i], coords2[i + 1], coords1))
      return false;
  }
  return hasNonZeroSegment || isPointInLineInterior(coords2[0], lineString1);
}

function growExp(e: number[], b: number): number[] {
  if (b === 0) return e;
  const out: number[] = [];
  let q = b;
  for (const a of e) {
    const sum = q + a;
    const bv = sum - q;
    const err = q - (sum - bv) + (a - bv);
    if (err !== 0) out.push(err);
    q = sum;
  }
  if (q !== 0) out.push(q);
  return out;
}

function addProd(e: number[], a: number, b: number, sign: 1 | -1): number[] {
  if (a === 0 || b === 0) return e;
  const x = a * b;
  const ca = SPLITTER * a;
  const ahi = ca - (ca - a);
  const cb = SPLITTER * b;
  const bhi = cb - (cb - b);
  const err =
    (a - ahi) * (b - bhi) - (x - ahi * bhi - (a - ahi) * bhi - ahi * (b - bhi));
  return growExp(growExp(e, sign * err), sign * x);
}

// Exact-sign Shewchuk evaluation of (b - a) x (d - c).
function det2Exact(a: Position, b: Position, c: Position, d: Position): number {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const vx = d[0] - c[0];
  const vy = d[1] - c[1];
  const p1 = ux * vy;
  const p2 = uy * vx;
  const det = p1 - p2;
  const z1 = ux === 0 || vy === 0;
  const z2 = uy === 0 || vx === 0;
  if (z1 && z2) return 0;
  if (
    det !== 0 &&
    (z1 ||
      z2 ||
      p1 > 0 !== p2 > 0 ||
      Math.abs(det) > 4 * Number.EPSILON * (Math.abs(p1) + Math.abs(p2)))
  )
    return det;
  let e = addProd([], b[0], d[1], 1);
  e = addProd(e, b[0], c[1], -1);
  e = addProd(e, a[0], d[1], -1);
  e = addProd(e, a[0], c[1], 1);
  e = addProd(e, b[1], d[0], -1);
  e = addProd(e, b[1], c[0], 1);
  e = addProd(e, a[1], d[0], 1);
  e = addProd(e, a[1], c[0], -1);
  let sum = 0;
  for (const v of e) sum += v;
  return Number.isFinite(sum) ? sum : det;
}

function orient2dSign(a: Position, b: Position, c: Position): -1 | 0 | 1 {
  const v = det2Exact(a, b, a, c);
  return v > 0 ? 1 : v < 0 ? -1 : 0;
}

// Exact point-in-ring: 1 = interior, 0 = boundary, -1 = exterior.
function classifyPointInRing(pt: Position, ring: Position[]): -1 | 0 | 1 {
  let inside = false;
  for (let i = 0; ring.length >= 4 && i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const straddle = a[1] > pt[1] !== b[1] > pt[1];
    const inBox =
      pt[0] >= Math.min(a[0], b[0]) &&
      pt[0] <= Math.max(a[0], b[0]) &&
      pt[1] >= Math.min(a[1], b[1]) &&
      pt[1] <= Math.max(a[1], b[1]);
    if (!straddle && !inBox) continue;
    const o = orient2dSign(a, b, pt);
    if (inBox && o === 0) return 0;
    if (straddle && (a[1] < b[1] ? o > 0 : o < 0)) inside = !inside;
  }
  return inside ? 1 : -1;
}

function classifyPointInPolygonal(
  pt: Position,
  polygonal: Polygon | MultiPolygon
): -1 | 0 | 1 {
  const polys =
    polygonal.type === "Polygon"
      ? [polygonal.coordinates]
      : polygonal.coordinates;
  let onBoundary = false;
  for (const rings of polys) {
    const outer = rings.length ? classifyPointInRing(pt, rings[0]) : -1;
    if (outer <= 0) {
      if (outer === 0) onBoundary = true;
      continue;
    }
    let holeLoc = -1;
    for (let h = 1; h < rings.length && holeLoc <= 0; h++)
      holeLoc = Math.max(holeLoc, classifyPointInRing(pt, rings[h]));
    if (holeLoc === 0) onBoundary = true;
    else if (holeLoc < 0) return 1;
  }
  return onBoundary ? 0 : -1;
}

// Exact 1D dominant-axis interval coverage of segment a->b by collinear segments of lineCoords.
function isSegmentCoveredByLine(
  a: Position,
  b: Position,
  lineCoords: Position[]
): boolean {
  if (
    a.length < 2 ||
    b.length < 2 ||
    !Number.isFinite(a[0]) ||
    !Number.isFinite(a[1]) ||
    !Number.isFinite(b[0]) ||
    !Number.isFinite(b[1])
  ) {
    return false;
  }
  const ax = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? 0 : 1;
  const [u0, u1] = a[ax] <= b[ax] ? [a[ax], b[ax]] : [b[ax], a[ax]];
  if (u0 === u1) return true;
  const safeAB =
    isSafeFloatCoord(a[0]) &&
    isSafeFloatCoord(a[1]) &&
    isSafeFloatCoord(b[0]) &&
    isSafeFloatCoord(b[1]);
  const intervals: [number, number][] = [];
  for (let i = 0; i < lineCoords.length - 1; i++) {
    const c = lineCoords[i];
    const d = lineCoords[i + 1];
    if (
      c.length < 2 ||
      d.length < 2 ||
      !Number.isFinite(c[0]) ||
      !Number.isFinite(c[1]) ||
      !Number.isFinite(d[0]) ||
      !Number.isFinite(d[1]) ||
      compareCoords(c, d)
    ) {
      continue;
    }
    const lo = Math.max(u0, Math.min(c[ax], d[ax]));
    const hi = Math.min(u1, Math.max(c[ax], d[ax]));
    const orient =
      safeAB &&
      isSafeFloatCoord(c[0]) &&
      isSafeFloatCoord(c[1]) &&
      isSafeFloatCoord(d[0]) &&
      isSafeFloatCoord(d[1])
        ? orient2dSign
        : orient2dBigSign;
    if (hi > lo && orient(a, b, c) === 0 && orient(a, b, d) === 0)
      intervals.push([lo, hi]);
  }
  if (!intervals.length) return false;
  intervals.sort((u, v) => u[0] - v[0]);
  if (intervals[0][0] > u0) return false;
  let covered = intervals[0][1];
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i][0] > covered) return false;
    if (intervals[i][1] > covered) covered = intervals[i][1];
  }
  return covered >= u1;
}

function isSafeFloatCoord(x: number): boolean {
  const ax = Math.abs(x);
  return ax === 0 || (ax >= 1e-120 && ax <= 1e120);
}

// Returns exact (a + b) / 2 in float64 via Knuth TwoSum when zero rounding occurs.
function exactMidFloat(a: number, b: number): number | null {
  const sum = a + b;
  const bv = sum - a;
  if (a - (sum - bv) + (b - bv) !== 0) return null;
  const mid = sum * 0.5;
  return mid * 2 === sum && isSafeFloatCoord(mid) ? mid : null;
}

// Extracts exact IEEE-754 dyadic rational [m, e] representing m * 2^e for finite x.
function floatToDyadic(x: number): Dyadic {
  if (x === 0) return [0n, 0];
  F64_VIEW.setFloat64(0, x, false);
  const bits = F64_VIEW.getBigUint64(0, false);
  const neg = bits >> 63n !== 0n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & 0xfffffffffffffn;
  const mag = expBits === 0 ? frac : (1n << 52n) | frac;
  const exp = expBits === 0 ? -1074 : expBits - 1075;
  return [neg ? -mag : mag, exp];
}

function scaleDyadic(m: bigint, e: number, minE: number): bigint {
  return m === 0n ? 0n : m << BigInt(e - minE);
}

function align4(
  v0: number,
  v1: number,
  v2: number,
  v3: number
): [bigint, bigint, bigint, bigint] {
  const [m0, e0] = floatToDyadic(v0);
  const [m1, e1] = floatToDyadic(v1);
  const [m2, e2] = floatToDyadic(v2);
  const [m3, e3] = floatToDyadic(v3);
  let minE = Infinity;
  if (m0 !== 0n && e0 < minE) minE = e0;
  if (m1 !== 0n && e1 < minE) minE = e1;
  if (m2 !== 0n && e2 < minE) minE = e2;
  if (m3 !== 0n && e3 < minE) minE = e3;
  if (minE === Infinity) return [0n, 0n, 0n, 0n];
  return [
    scaleDyadic(m0, e0, minE),
    scaleDyadic(m1, e1, minE),
    scaleDyadic(m2, e2, minE),
    scaleDyadic(m3, e3, minE),
  ];
}

function det2BigSign(
  a: Position,
  b: Position,
  c: Position,
  d: Position
): -1 | 0 | 1 {
  const [ax, bx, cx, dx] = align4(a[0], b[0], c[0], d[0]);
  const [ay, by, cy, dy] = align4(a[1], b[1], c[1], d[1]);
  const det = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  return det > 0n ? 1 : det < 0n ? -1 : 0;
}

function orient2dBigSign(a: Position, b: Position, c: Position): -1 | 0 | 1 {
  return det2BigSign(a, b, a, c);
}

function makeRat(num: bigint, den: bigint): Rat {
  return den < 0n ? [-num, -den] : [num, den];
}

function cmpRat(p: Rat, q: Rat): number {
  const diff = p[0] * q[1] - q[0] * p[1];
  return diff < 0n ? -1 : diff > 0n ? 1 : 0;
}

function crossingParam(
  a: Position,
  b: Position,
  c: Position,
  d: Position
): Rat {
  const [ax, bx, cx, dx] = align4(a[0], b[0], c[0], d[0]);
  const [ay, by, cy, dy] = align4(a[1], b[1], c[1], d[1]);
  const num = (cx - ax) * (dy - cy) - (cy - ay) * (dx - cx);
  const den = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  return makeRat(num, den);
}

function paramOnAxis(a: number, b: number, p: number): Rat {
  const [am, ae] = floatToDyadic(a);
  const [bm, be] = floatToDyadic(b);
  const [pm, pe] = floatToDyadic(p);
  let minE = Infinity;
  if (am !== 0n && ae < minE) minE = ae;
  if (bm !== 0n && be < minE) minE = be;
  if (pm !== 0n && pe < minE) minE = pe;
  if (minE === Infinity) return ZERO_RAT;
  const ai = scaleDyadic(am, ae, minE);
  const bi = scaleDyadic(bm, be, minE);
  const pi = scaleDyadic(pm, pe, minE);
  return makeRat(pi - ai, bi - ai);
}

// Guaranteed float64 enclosure around (1 - t_true) * a + t_true * b for t <= t_true <= t + 2^-53.
function boundLerp(a: number, b: number, t: number): [number, number] {
  if (a === b) return [a, a];
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  const v = (1 - t) * a + t * b;
  if (!Number.isFinite(v)) return [lo, hi];
  const pad = 16 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)) + 1e-300;
  const vLo = v - pad;
  const vHi = v + pad;
  return [vLo > lo ? vLo : lo, vHi < hi ? vHi : hi];
}

function buildSegmentDyadic(
  a: Position,
  b: Position
): [bigint, bigint, number, bigint, bigint, number] {
  const [axm, axe] = floatToDyadic(a[0]);
  const [bxm, bxe] = floatToDyadic(b[0]);
  const ex =
    axm === 0n ? (bxm === 0n ? 0 : bxe) : bxm === 0n || axe <= bxe ? axe : bxe;
  const [aym, aye] = floatToDyadic(a[1]);
  const [bym, bye] = floatToDyadic(b[1]);
  const ey =
    aym === 0n ? (bym === 0n ? 0 : bye) : bym === 0n || aye <= bye ? aye : bye;
  return [
    scaleDyadic(axm, axe, ex),
    scaleDyadic(bxm, bxe, ex),
    ex,
    scaleDyadic(aym, aye, ey),
    scaleDyadic(bym, bye, ey),
    ey,
  ];
}

// Exact rational point-in-ring with float64 bbox fast-path: 1 = interior, 0 = boundary, -1 = exterior.
function classifyRationalPointInRing(
  pt: RationalPoint,
  ring: Position[]
): -1 | 0 | 1 {
  let inside = false;
  const { mxNum, mxExp, myNum, myExp, den, mxLo, mxHi, myLo, myHi } = pt;
  for (let i = 0; ring.length >= 4 && i < ring.length - 1; i++) {
    const r0 = ring[i];
    const r1 = ring[i + 1];
    if (r0.length < 2 || r1.length < 2) continue;
    const x0 = r0[0];
    const y0 = r0[1];
    const x1 = r1[0];
    const y1 = r1[1];
    if (
      !Number.isFinite(x0) ||
      !Number.isFinite(y0) ||
      !Number.isFinite(x1) ||
      !Number.isFinite(y1)
    )
      continue;
    if (
      (y0 < myLo && y1 < myLo) ||
      (y0 > myHi && y1 > myHi) ||
      (x0 < mxLo && x1 < mxLo)
    )
      continue;
    if (
      x0 > mxHi &&
      x1 > mxHi &&
      ((y0 > myHi && y1 < myLo) || (y1 > myHi && y0 < myLo))
    ) {
      inside = !inside;
      continue;
    }

    const [y0m, y0e] = floatToDyadic(y0);
    const [y1m, y1e] = floatToDyadic(y1);
    let eY = myNum === 0n ? Infinity : myExp;
    if (y0m !== 0n && y0e < eY) eY = y0e;
    if (y1m !== 0n && y1e < eY) eY = y1e;
    if (eY === Infinity) eY = 0;
    const myI = scaleDyadic(myNum, myExp, eY);
    const y0I = scaleDyadic(y0m, y0e, eY);
    const y1I = scaleDyadic(y1m, y1e, eY);
    const y0d = y0I * den;
    const y1d = y1I * den;
    const straddle = y0d > myI !== y1d > myI;
    const inY = y0 <= y1 ? y0d <= myI && myI <= y1d : y1d <= myI && myI <= y0d;
    if (!straddle && !inY) continue;
    if (x0 > mxHi && x1 > mxHi) {
      if (straddle) inside = !inside;
      continue;
    }

    const [x0m, x0e] = floatToDyadic(x0);
    const [x1m, x1e] = floatToDyadic(x1);
    let eX = mxNum === 0n ? Infinity : mxExp;
    if (x0m !== 0n && x0e < eX) eX = x0e;
    if (x1m !== 0n && x1e < eX) eX = x1e;
    if (eX === Infinity) eX = 0;
    const mxI = scaleDyadic(mxNum, mxExp, eX);
    const x0I = scaleDyadic(x0m, x0e, eX);
    const x1I = scaleDyadic(x1m, x1e, eX);
    const x0d = x0I * den;
    const x1d = x1I * den;
    const inBox =
      inY && (x0 <= x1 ? x0d <= mxI && mxI <= x1d : x1d <= mxI && mxI <= x0d);
    if (!straddle && !inBox) continue;

    const o = (x1I - x0I) * (myI - y0d) - (y1I - y0I) * (mxI - x0d);
    if (inBox && o === 0n) return 0;
    if (straddle && (y0 < y1 ? o > 0n : o < 0n)) inside = !inside;
  }
  return inside ? 1 : -1;
}

function classifyRationalPointInPolygonal(
  pt: RationalPoint,
  polygonal: Polygon | MultiPolygon
): -1 | 0 | 1 {
  const polys =
    polygonal.type === "Polygon"
      ? [polygonal.coordinates]
      : polygonal.coordinates;
  let onBoundary = false;
  for (const rings of polys) {
    const outer = rings.length ? classifyRationalPointInRing(pt, rings[0]) : -1;
    if (outer <= 0) {
      if (outer === 0) onBoundary = true;
      continue;
    }
    let holeLoc = -1;
    for (let h = 1; h < rings.length && holeLoc <= 0; h++)
      holeLoc = Math.max(holeLoc, classifyRationalPointInRing(pt, rings[h]));
    if (holeLoc === 0) onBoundary = true;
    else if (holeLoc < 0) return 1;
  }
  return onBoundary ? 0 : -1;
}

function classifyMidpointRational(
  a: Position,
  b: Position,
  ab: [bigint, bigint, number, bigint, bigint, number],
  tmNum: bigint,
  tmDen: bigint,
  polygonal: Polygon | MultiPolygon
): -1 | 0 | 1 {
  const [axI, bxI, ex, ayI, byI, ey] = ab;
  const w0 = tmDen - tmNum;
  const tApprox = Number((tmNum << 53n) / tmDen) * INV_2_53;
  const [mxLo, mxHi] = boundLerp(a[0], b[0], tApprox);
  const [myLo, myHi] = boundLerp(a[1], b[1], tApprox);
  return classifyRationalPointInPolygonal(
    {
      mxNum: w0 * axI + tmNum * bxI,
      mxExp: ex,
      myNum: w0 * ayI + tmNum * byI,
      myExp: ey,
      den: tmDen,
      mxLo,
      mxHi,
      myLo,
      myHi,
    },
    polygonal
  );
}

// Single-pass split and exact rational sub-segment classification of edge a->b.
function classifyEdgeInPolygonal(
  a: Position,
  b: Position,
  polygonal: Polygon | MultiPolygon,
  rings: Position[][],
  stopOn: "outside" | "interior"
): { hasInterior: boolean; hasOutside: boolean } {
  if (
    a.length < 2 ||
    b.length < 2 ||
    !Number.isFinite(a[0]) ||
    !Number.isFinite(a[1]) ||
    !Number.isFinite(b[0]) ||
    !Number.isFinite(b[1]) ||
    (a[0] === b[0] && a[1] === b[1])
  ) {
    return { hasInterior: false, hasOutside: false };
  }
  const ax = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? 0 : 1;
  const [minX, maxX] = a[0] <= b[0] ? [a[0], b[0]] : [b[0], a[0]];
  const [minY, maxY] = a[1] <= b[1] ? [a[1], b[1]] : [b[1], a[1]];
  const safeAB =
    isSafeFloatCoord(a[0]) &&
    isSafeFloatCoord(a[1]) &&
    isSafeFloatCoord(b[0]) &&
    isSafeFloatCoord(b[1]);
  let safeRings = true;
  const params: Rat[] = [ZERO_RAT, ONE_RAT];
  const boundary: [Rat, Rat][] = [];

  for (const ring of rings) {
    if (ring.length < 4) continue;
    for (let i = 0; i < ring.length - 1; i++) {
      const c = ring[i];
      const d = ring[i + 1];
      if (
        c.length < 2 ||
        d.length < 2 ||
        !Number.isFinite(c[0]) ||
        !Number.isFinite(c[1]) ||
        !Number.isFinite(d[0]) ||
        !Number.isFinite(d[1])
      ) {
        safeRings = false;
        continue;
      }
      const safeCD =
        isSafeFloatCoord(c[0]) &&
        isSafeFloatCoord(c[1]) &&
        isSafeFloatCoord(d[0]) &&
        isSafeFloatCoord(d[1]);
      if (!safeCD) safeRings = false;
      if (
        compareCoords(c, d) ||
        Math.max(c[0], d[0]) < minX ||
        Math.min(c[0], d[0]) > maxX ||
        Math.max(c[1], d[1]) < minY ||
        Math.min(c[1], d[1]) > maxY
      )
        continue;
      const safe = safeAB && safeCD;
      const det = safe ? det2Exact(a, b, c, d) : det2BigSign(a, b, c, d);
      if (det !== 0) {
        const o1 = safe ? orient2dSign(a, b, c) : orient2dBigSign(a, b, c);
        const o2 = safe ? orient2dSign(a, b, d) : orient2dBigSign(a, b, d);
        if (o1 * o2 > 0) continue;
        const o3 = safe ? orient2dSign(c, d, a) : orient2dBigSign(c, d, a);
        const o4 = safe ? orient2dSign(c, d, b) : orient2dBigSign(c, d, b);
        if (o3 * o4 >= 0) continue;
        const t =
          o1 === 0
            ? paramOnAxis(a[ax], b[ax], c[ax])
            : o2 === 0
              ? paramOnAxis(a[ax], b[ax], d[ax])
              : crossingParam(a, b, c, d);
        if (t[0] > 0n && t[0] < t[1]) params.push(t);
      } else if (
        (safe ? orient2dSign(a, b, c) : orient2dBigSign(a, b, c)) === 0
      ) {
        const tc = paramOnAxis(a[ax], b[ax], c[ax]);
        const td = paramOnAxis(a[ax], b[ax], d[ax]);
        const [rawLo, rawHi] = cmpRat(tc, td) <= 0 ? [tc, td] : [td, tc];
        const lo = cmpRat(rawLo, ZERO_RAT) < 0 ? ZERO_RAT : rawLo;
        const hi = cmpRat(rawHi, ONE_RAT) > 0 ? ONE_RAT : rawHi;
        if (cmpRat(hi, lo) > 0) {
          boundary.push([lo, hi]);
          if (lo[0] > 0n && lo[0] < lo[1]) params.push(lo);
          if (hi[0] > 0n && hi[0] < hi[1]) params.push(hi);
        }
      }
    }
  }

  if (params.length > 2) params.sort(cmpRat);
  let abDyadic: [bigint, bigint, number, bigint, bigint, number] | null = null;
  let hasInterior = false;
  let hasOutside = false;

  for (let k = 0; k < params.length - 1; k++) {
    const t0 = params[k];
    const t1 = params[k + 1];
    if (cmpRat(t0, t1) >= 0) continue;
    const tmNum = t0[0] * t1[1] + t1[0] * t0[1];
    const tmDen = 2n * t0[1] * t1[1];
    const tm: Rat = [tmNum, tmDen];
    if (boundary.some(([lo, hi]) => cmpRat(tm, lo) >= 0 && cmpRat(tm, hi) <= 0))
      continue;

    let loc: -1 | 0 | 1;
    if (safeAB && safeRings && t0 === ZERO_RAT && t1 === ONE_RAT) {
      const mx = exactMidFloat(a[0], b[0]);
      const my = exactMidFloat(a[1], b[1]);
      if (mx !== null && my !== null) {
        loc = classifyPointInPolygonal([mx, my], polygonal);
      } else {
        if (abDyadic === null) abDyadic = buildSegmentDyadic(a, b);
        loc = classifyMidpointRational(a, b, abDyadic, tmNum, tmDen, polygonal);
      }
    } else {
      if (abDyadic === null) abDyadic = buildSegmentDyadic(a, b);
      loc = classifyMidpointRational(a, b, abDyadic, tmNum, tmDen, polygonal);
    }

    if (loc > 0) {
      hasInterior = true;
      if (stopOn === "interior") return { hasInterior, hasOutside };
    } else if (loc < 0) {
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
