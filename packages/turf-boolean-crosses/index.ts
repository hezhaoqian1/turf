import type {
  BBox,
  Feature,
  Geometry,
  LineString,
  MultiPoint,
  Polygon,
  Position,
} from "geojson";
import { getGeom } from "@turf/invariant";

const SPLITTER = 134217729;
const F64_BUF = new ArrayBuffer(8);
const F64_VIEW = new DataView(F64_BUF);
const INV_2_53 = Number.EPSILON / 2;
const ZERO_RAT: Rat = [0n, 1n];
const ONE_RAT: Rat = [1n, 1n];
const MAX_SAFE_SHIFT = 9007199254740991n;
const MAX_DIRECT_REVS = 512n;

type Dyadic = [bigint, number];
type Rat = [bigint, bigint];
type SegmentDyadic = [bigint, bigint, number, bigint, bigint, number];

interface ShiftedPt {
  readonly x: number;
  readonly y: number;
  readonly sx: bigint;
}

interface RationalPoint {
  mxNum: bigint;
  mxExp: number;
  myNum: bigint;
  myExp: number;
  den: bigint;
  mxLo: number;
  mxHi: number;
  myLo: number;
  myHi: number;
}

interface AntimeridianContext {
  rings: Position[][];
  shiftedRings: ShiftedPt[][] | null;
  minX: number;
  maxX: number;
  actualMinX: ShiftedPt | null;
  actualMaxX: ShiftedPt | null;
  minY: number;
  maxY: number;
  isAntimeridian: boolean;
}

/**
 * Boolean-Crosses returns True if the intersection results in a geometry whose dimension is one less than
 * the maximum dimension of the two source geometries and the intersection set is interior to
 * both source geometries.
 *
 * Boolean-Crosses returns t (TRUE) for only multipoint/polygon, multipoint/linestring, linestring/linestring, linestring/polygon, and linestring/multipolygon comparisons.
 * Other comparisons are not supported as they are outside the OpenGIS Simple Features spec and may give unexpected results.
 *
 * @function
 * @param {Geometry|Feature<Geometry|null>} feature1 GeoJSON Feature or Geometry
 * @param {Geometry|Feature<Geometry|null>} feature2 GeoJSON Feature or Geometry
 * @returns {boolean} true/false
 * @example
 * var line1 = turf.lineString([[-2, 2], [4, 2]]);
 * var line2 = turf.lineString([[1, 1], [1, 2], [1, 3], [1, 4]]);
 *
 * var cross = turf.booleanCrosses(line1, line2);
 * //=true
 */
function booleanCrosses(
  feature1: Feature<Geometry | null> | Geometry,
  feature2: Feature<Geometry | null> | Geometry
): boolean {
  const geom1 = unwrapGeometry(feature1);
  const geom2 = unwrapGeometry(feature2);
  if (!geom1 || !geom2) {
    return false;
  }
  const type1 = geom1.type;
  const type2 = geom2.type;

  switch (type1) {
    case "MultiPoint":
      switch (type2) {
        case "LineString":
          return doMultiPointAndLineStringCross(geom1, geom2);
        case "Polygon":
          return doesMultiPointCrossPoly(geom1, geom2, feature2);
        default:
          throw new Error("feature2 " + type2 + " geometry not supported");
      }
    case "LineString":
      switch (type2) {
        case "MultiPoint": // An inverse operation
          return doMultiPointAndLineStringCross(geom2, geom1);
        case "LineString":
          return doLineStringsCross(geom1, geom2);
        case "Polygon":
          return doLineStringAndPolygonCross(geom1, geom2, feature1, feature2);
        default:
          throw new Error("feature2 " + type2 + " geometry not supported");
      }
    case "Polygon":
      switch (type2) {
        case "MultiPoint": // An inverse operation
          return doesMultiPointCrossPoly(geom2, geom1, feature1);
        case "LineString": // An inverse operation
          return doLineStringAndPolygonCross(geom2, geom1, feature2, feature1);
        default:
          throw new Error("feature2 " + type2 + " geometry not supported");
      }
    default:
      throw new Error("feature1 " + type1 + " geometry not supported");
  }
}

function unwrapGeometry(
  input: Feature<Geometry | null> | Geometry
): Geometry | null {
  if (!input) return null;
  return input.type === "Feature" ? (input.geometry ?? null) : getGeom(input);
}

function isFinitePos(p: Position): boolean {
  return (
    Array.isArray(p) &&
    p.length >= 2 &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1])
  );
}

function compareCoords(a: Position, b: Position): boolean {
  return a.length >= 2 && b.length >= 2 && a[0] === b[0] && a[1] === b[1];
}

// Validates a linear ring per RFC 7946 §3.1.6 matching @turf/boolean-contains
// and @turf/boolean-point-in-polygon.
function isValidRing(ring: Position[]): boolean {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (!isFinitePos(first) || !isFinitePos(last)) {
    return false;
  }
  if (first[0] !== last[0] || first[1] !== last[1]) {
    throw new Error("First and last coordinates in a ring must be the same");
  }
  return ring.length >= 4;
}

function allFinitePositions(ring: Position[]): boolean {
  for (let i = 0; i < ring.length; i++) {
    if (!isFinitePos(ring[i])) return false;
  }
  return true;
}

// Validates outer ring and holes, lazily filtering degenerate/malformed holes
// and rejecting rings containing non-finite coordinates.
function preparePolygonRings(poly: Position[][]): Position[][] | null {
  if (!Array.isArray(poly) || poly.length === 0) {
    return null;
  }
  const outer = poly[0];
  if (!Array.isArray(outer) || outer.length === 0) {
    return null;
  }
  if (!allFinitePositions(outer)) {
    return null;
  }
  if (!isValidRing(outer)) {
    return null;
  }
  if (poly.length === 1) {
    return poly;
  }

  let validRings: Position[][] | null = null;
  for (let h = 1; h < poly.length; h++) {
    const hole = poly[h];
    if (!Array.isArray(hole) || hole.length === 0) {
      if (validRings === null) validRings = poly.slice(0, h);
      continue;
    }
    if (!allFinitePositions(hole)) {
      return null;
    }
    if (isValidRing(hole)) {
      if (validRings !== null) {
        validRings.push(hole);
      }
    } else if (validRings === null) {
      validRings = poly.slice(0, h);
    }
  }
  return validRings ?? poly;
}

function parseBBox2D(bbox: BBox): [number, number, number, number] | null {
  const len = bbox.length;
  if (len !== 4 && len !== 6) return null;
  const minX = bbox[0];
  const minY = bbox[1];
  const maxX = len === 6 ? bbox[3] : bbox[2];
  const maxY = len === 6 ? bbox[4] : bbox[3];
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY)
  ) {
    return null;
  }
  return [minX, minY, maxX, maxY];
}

function hasAntimeridianBBox(
  source: Feature<Geometry | null> | Geometry
): boolean {
  const bbox =
    source.bbox ??
    (source.type === "Feature" ? source.geometry?.bbox : undefined);
  const parsed = bbox ? parseBBox2D(bbox) : null;
  return (
    parsed !== null &&
    parsed[1] <= parsed[3] &&
    parsed[0] > parsed[2] &&
    Math.abs(parsed[0]) <= 180 &&
    Math.abs(parsed[2]) <= 180
  );
}

// Aligns a Polygon carrying an RFC 7946 §5.2 antimeridian bbox (west > east)
// into exact shifted [minX, maxX + 360] planar space without float64 +360 loss.
function preparePolygonContext(
  polygon: Polygon,
  bboxSource: Feature<Geometry | null> | Geometry
): AntimeridianContext | null {
  const rings = preparePolygonRings(polygon.coordinates);
  if (rings === null) return null;

  let ringMinY = Infinity;
  let ringMaxY = -Infinity;
  for (const pt of rings[0]) {
    if (pt[1] < ringMinY) ringMinY = pt[1];
    if (pt[1] > ringMaxY) ringMaxY = pt[1];
  }

  const bbox =
    bboxSource.bbox ??
    (bboxSource.type === "Feature" ? bboxSource.geometry?.bbox : undefined);
  const parsed = bbox ? parseBBox2D(bbox) : null;
  if (
    !parsed ||
    parsed[1] > parsed[3] ||
    parsed[0] <= parsed[2] ||
    Math.abs(parsed[0]) > 180 ||
    Math.abs(parsed[2]) > 180
  ) {
    return {
      rings,
      shiftedRings: null,
      minX: 0,
      maxX: 0,
      actualMinX: null,
      actualMaxX: null,
      minY: ringMinY,
      maxY: ringMaxY,
      isAntimeridian: false,
    };
  }

  const [minX, , maxX] = parsed;
  const shiftedRings: ShiftedPt[][] = [];
  for (const ring of rings) {
    const shiftedRing: ShiftedPt[] = new Array(ring.length);
    for (let i = 0; i < ring.length; i++) {
      const pt = ring[i];
      const x = pt[0];
      const inEast = x >= minX && cmpShiftedX(x, 0n, maxX, 360n) <= 0;
      const inWest = x <= maxX && cmpShiftedX(x, 0n, minX, -360n) >= 0;
      if (!inEast && !inWest) {
        return {
          rings,
          shiftedRings: null,
          minX: 0,
          maxX: 0,
          actualMinX: null,
          actualMaxX: null,
          minY: ringMinY,
          maxY: ringMaxY,
          isAntimeridian: false,
        };
      }
      shiftedRing[i] = { x, y: pt[1], sx: inWest ? 360n : 0n };
    }
    shiftedRings.push(shiftedRing);
  }

  const outerShifted = shiftedRings[0];
  let actualMinX = outerShifted[0];
  let actualMaxX = outerShifted[0];
  for (let i = 1; i < outerShifted.length; i++) {
    const pt = outerShifted[i];
    if (cmpShiftedX(pt.x, pt.sx, actualMinX.x, actualMinX.sx) < 0) {
      actualMinX = pt;
    }
    if (cmpShiftedX(pt.x, pt.sx, actualMaxX.x, actualMaxX.sx) > 0) {
      actualMaxX = pt;
    }
  }

  return {
    rings,
    shiftedRings,
    minX,
    maxX,
    actualMinX,
    actualMaxX,
    minY: ringMinY,
    maxY: ringMaxY,
    isAntimeridian: true,
  };
}

function isSafeFloatCoord(x: number): boolean {
  const ax = Math.abs(x);
  return ax === 0 || (ax >= 1e-120 && ax <= 1e120);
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

// Extracts exact IEEE-754 dyadic rational [m, e] representing m * 2^e for finite x.
function floatToDyadic(x: number): Dyadic {
  if (x === 0 || !Number.isFinite(x)) return [0n, 0];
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

// Exact IEEE-754 sign of (b - a) x (d - c): fast filter -> Shewchuk expansion
// for safe floats, exact dyadic BigInt for extreme scales.
function det2Sign(
  a: Position,
  b: Position,
  c: Position,
  d: Position
): -1 | 0 | 1 {
  if (
    !isSafeFloatCoord(a[0]) ||
    !isSafeFloatCoord(a[1]) ||
    !isSafeFloatCoord(b[0]) ||
    !isSafeFloatCoord(b[1]) ||
    !isSafeFloatCoord(c[0]) ||
    !isSafeFloatCoord(c[1]) ||
    !isSafeFloatCoord(d[0]) ||
    !isSafeFloatCoord(d[1])
  ) {
    return det2BigSign(a, b, c, d);
  }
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
  ) {
    return det > 0 ? 1 : -1;
  }
  let e = addProd([], b[0], d[1], 1);
  e = addProd(e, b[0], c[1], -1);
  e = addProd(e, a[0], d[1], -1);
  e = addProd(e, a[0], c[1], 1);
  e = addProd(e, b[1], d[0], -1);
  e = addProd(e, b[1], c[0], 1);
  e = addProd(e, a[1], d[0], 1);
  e = addProd(e, a[1], c[0], -1);
  if (e.length === 0) return 0;
  const lead = e[e.length - 1];
  if (!Number.isFinite(lead)) return det2BigSign(a, b, c, d);
  return lead > 0 ? 1 : -1;
}

function orient2dSign(a: Position, b: Position, c: Position): -1 | 0 | 1 {
  return det2Sign(a, b, a, c);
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

// Returns exact (a + b) / 2 in float64 via Knuth TwoSum when zero rounding occurs.
function exactMidFloat(a: number, b: number): number | null {
  const sum = a + b;
  if (!Number.isFinite(sum)) return null;
  const bv = sum - a;
  if (a - (sum - bv) + (b - bv) !== 0) return null;
  const mid = sum * 0.5;
  return Number.isFinite(mid) && mid * 2 === sum ? mid : null;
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

function buildSegmentDyadic(a: Position, b: Position): SegmentDyadic {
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

// Exact point-in-ring: 1 = interior, 0 = boundary, -1 = exterior.
function classifyPointInRing(pt: Position, ring: Position[]): -1 | 0 | 1 {
  const px = pt[0];
  const py = pt[1];
  let inside = false;
  for (let i = 0; ring.length >= 4 && i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const ax = a[0];
    const ay = a[1];
    const bx = b[0];
    const by = b[1];
    const maxX = ax >= bx ? ax : bx;
    if (px > maxX) continue;
    const straddle = ay > py !== by > py;
    const minX = ax <= bx ? ax : bx;
    const inBox =
      px >= minX && py >= (ay <= by ? ay : by) && py <= (ay >= by ? ay : by);
    if (!straddle && !inBox) continue;
    if (straddle && px < minX) {
      inside = !inside;
      continue;
    }
    const o = orient2dSign(a, b, pt);
    if (inBox && o === 0) return 0;
    if (straddle && (ay < by ? o > 0 : o < 0)) inside = !inside;
  }
  return inside ? 1 : -1;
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
    const x0 = r0[0];
    const y0 = r0[1];
    const x1 = r1[0];
    const y1 = r1[1];
    if (
      (y0 < myLo && y1 < myLo) ||
      (y0 > myHi && y1 > myHi) ||
      (x0 < mxLo && x1 < mxLo)
    ) {
      continue;
    }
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

// Classifies a point against validated polygon rings (outer first, then holes).
// Returns 1 = interior, 0 = boundary, -1 = exterior (including hole interiors).
function classifyInPolygonRings<T>(
  pt: T,
  rings: Position[][],
  classifyRing: (p: T, ring: Position[]) => -1 | 0 | 1
): -1 | 0 | 1 {
  const outer = classifyRing(pt, rings[0]);
  if (outer <= 0) return outer;
  let onHoleBoundary = false;
  for (let h = 1; h < rings.length; h++) {
    const holeLoc = classifyRing(pt, rings[h]);
    if (holeLoc > 0) return -1;
    if (holeLoc === 0) onHoleBoundary = true;
  }
  return onHoleBoundary ? 0 : 1;
}

function classifyPointInPolygon(pt: Position, rings: Position[][]): -1 | 0 | 1 {
  if (!isFinitePos(pt)) return -1;
  return classifyInPolygonRings(pt, rings, classifyPointInRing);
}

function classifyMidpointRational(
  a: Position,
  b: Position,
  ab: SegmentDyadic,
  tmNum: bigint,
  tmDen: bigint,
  rings: Position[][]
): -1 | 0 | 1 {
  const [axI, bxI, ex, ayI, byI, ey] = ab;
  const w0 = tmDen - tmNum;
  const tApprox = Number((tmNum << 53n) / tmDen) * INV_2_53;
  const [mxLo, mxHi] = boundLerp(a[0], b[0], tApprox);
  const [myLo, myHi] = boundLerp(a[1], b[1], tApprox);
  return classifyInPolygonRings(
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
    rings,
    classifyRationalPointInRing
  );
}

function isInAABB(p: Position, a: Position, b: Position): boolean {
  return (
    p[0] >= Math.min(a[0], b[0]) &&
    p[0] <= Math.max(a[0], b[0]) &&
    p[1] >= Math.min(a[1], b[1]) &&
    p[1] <= Math.max(a[1], b[1])
  );
}

function isPointOnSegmentExact(a: Position, b: Position, p: Position): boolean {
  return isInAABB(p, a, b) && orient2dSign(a, b, p) === 0;
}

// Per OGC Simple Features, a closed non-degenerate LineString has an empty
// boundary; all-identical degenerate coordinate lists are not closed rings.
function isLineClosed(coords: Position[]): boolean {
  if (
    coords.length < 3 ||
    !compareCoords(coords[0], coords[coords.length - 1])
  ) {
    return false;
  }
  for (let i = 1; i < coords.length - 1; i++) {
    if (!compareCoords(coords[i], coords[0])) return true;
  }
  return false;
}

function isOnOpenBoundaryExact(
  pt: Position,
  first: Position,
  last: Position,
  closed: boolean
): boolean {
  return !closed && (compareCoords(pt, first) || compareCoords(pt, last));
}

function isOpenBoundaryIntersection(
  a: Position,
  b: Position,
  c: Position,
  d: Position,
  first: Position,
  last: Position,
  closed: boolean
): boolean {
  if (closed) return false;
  return (
    (isPointOnSegmentExact(a, b, first) &&
      isPointOnSegmentExact(c, d, first)) ||
    (isPointOnSegmentExact(a, b, last) && isPointOnSegmentExact(c, d, last))
  );
}

function doMultiPointAndLineStringCross(
  multiPoint: MultiPoint,
  lineString: LineString
): boolean {
  const mpCoords = multiPoint.coordinates;
  const lineCoords = lineString.coordinates;
  if (
    mpCoords.length < 2 ||
    lineCoords.length < 2 ||
    !allFinitePositions(mpCoords) ||
    !allFinitePositions(lineCoords)
  ) {
    return false;
  }
  const first = lineCoords[0];
  const last = lineCoords[lineCoords.length - 1];
  const closed = isLineClosed(lineCoords);

  let foundIntPoint = false;
  let foundExtPoint = false;

  for (
    let i = 0;
    i < mpCoords.length && (!foundIntPoint || !foundExtPoint);
    i++
  ) {
    const pt = mpCoords[i];
    let onLine = false;
    for (let j = 0; j < lineCoords.length - 1; j++) {
      const a = lineCoords[j];
      const b = lineCoords[j + 1];
      if (compareCoords(a, b)) continue;
      if (isPointOnSegmentExact(a, b, pt)) {
        onLine = true;
        break;
      }
    }

    if (!onLine) {
      foundExtPoint = true;
    } else if (!isOnOpenBoundaryExact(pt, first, last, closed)) {
      foundIntPoint = true;
    }
  }
  return foundIntPoint && foundExtPoint;
}

// OGC DE-9IM 0******** for LineString/LineString: dim(I(L1) ∩ I(L2)) === 0.
// Any positive-length 1D collinear overlap immediately returns false; otherwise
// returns true iff at least one 0D intersection lies strictly in I(L1) ∩ I(L2).
function doLineStringsCross(
  lineString1: LineString,
  lineString2: LineString
): boolean {
  const coords1 = lineString1.coordinates;
  const coords2 = lineString2.coordinates;
  if (
    coords1.length < 2 ||
    coords2.length < 2 ||
    !allFinitePositions(coords1) ||
    !allFinitePositions(coords2)
  ) {
    return false;
  }

  const first1 = coords1[0];
  const last1 = coords1[coords1.length - 1];
  const closed1 = isLineClosed(coords1);
  const first2 = coords2[0];
  const last2 = coords2[coords2.length - 1];
  const closed2 = isLineClosed(coords2);

  let hasInteriorCross = false;

  for (let i = 0; i < coords1.length - 1; i++) {
    const a = coords1[i];
    const b = coords1[i + 1];
    if (compareCoords(a, b)) continue;
    const minX1 = Math.min(a[0], b[0]);
    const maxX1 = Math.max(a[0], b[0]);
    const minY1 = Math.min(a[1], b[1]);
    const maxY1 = Math.max(a[1], b[1]);

    for (let j = 0; j < coords2.length - 1; j++) {
      const c = coords2[j];
      const d = coords2[j + 1];
      if (compareCoords(c, d)) continue;
      if (
        Math.max(c[0], d[0]) < minX1 ||
        Math.min(c[0], d[0]) > maxX1 ||
        Math.max(c[1], d[1]) < minY1 ||
        Math.min(c[1], d[1]) > maxY1
      ) {
        continue;
      }

      const o1 = orient2dSign(a, b, c);
      const o2 = orient2dSign(a, b, d);
      const o3 = orient2dSign(c, d, a);
      const o4 = orient2dSign(c, d, b);

      if (o1 * o2 < 0 && o3 * o4 < 0) {
        if (
          !isOpenBoundaryIntersection(a, b, c, d, first1, last1, closed1) &&
          !isOpenBoundaryIntersection(a, b, c, d, first2, last2, closed2)
        ) {
          hasInteriorCross = true;
        }
      } else if (o1 === 0 && o2 === 0 && o3 === 0 && o4 === 0) {
        const useX = a[0] !== b[0];
        const lo = useX
          ? Math.max(minX1, Math.min(c[0], d[0]))
          : Math.max(minY1, Math.min(c[1], d[1]));
        const hi = useX
          ? Math.min(maxX1, Math.max(c[0], d[0]))
          : Math.min(maxY1, Math.max(c[1], d[1]));
        if (hi > lo) {
          return false;
        }
        if (hi === lo) {
          const shared = compareCoords(a, c) || compareCoords(a, d) ? a : b;
          if (
            !isOnOpenBoundaryExact(shared, first1, last1, closed1) &&
            !isOnOpenBoundaryExact(shared, first2, last2, closed2)
          ) {
            hasInteriorCross = true;
          }
        }
      } else {
        let touch: Position | null = null;
        if (o1 === 0 && isInAABB(c, a, b)) touch = c;
        else if (o2 === 0 && isInAABB(d, a, b)) touch = d;
        else if (o3 === 0 && isInAABB(a, c, d)) touch = a;
        else if (o4 === 0 && isInAABB(b, c, d)) touch = b;
        if (
          touch !== null &&
          !isOnOpenBoundaryExact(touch, first1, last1, closed1) &&
          !isOnOpenBoundaryExact(touch, first2, last2, closed2)
        ) {
          hasInteriorCross = true;
        }
      }
    }
  }

  return hasInteriorCross;
}

function absBig(v: bigint): bigint {
  return v < 0n ? -v : v;
}

function clampBig(v: bigint, lo: bigint, hi: bigint): bigint {
  return v < lo ? lo : v > hi ? hi : v;
}

function floorDivBig(num: bigint, den: bigint): bigint {
  const q = num / den;
  const r = num % den;
  return r < 0n ? q - 1n : q;
}

function ceilDivBig(num: bigint, den: bigint): bigint {
  const q = num / den;
  const r = num % den;
  return r > 0n ? q + 1n : q;
}

// Exact dyadic rational for x + sx where sx is an exact integer longitude shift.
function toDyadicShifted(x: number, sx: bigint): Dyadic {
  if (sx === 0n) return floatToDyadic(x);
  if (x === 0 || !Number.isFinite(x)) return [sx, 0];
  const [m, e] = floatToDyadic(x);
  if (e >= 0) {
    const sum = (m << BigInt(e)) + sx;
    return sum === 0n ? [0n, 0] : [sum, 0];
  }
  const sum = m + (sx << BigInt(-e));
  return sum === 0n ? [0n, 0] : [sum, e];
}

function cmpShiftedX(
  ax: number,
  asx: bigint,
  bx: number,
  bsx: bigint
): -1 | 0 | 1 {
  if (asx === bsx) {
    return ax < bx ? -1 : ax > bx ? 1 : 0;
  }
  const dsBig = asx - bsx;
  if (
    absBig(dsBig) <= MAX_SAFE_SHIFT &&
    isSafeFloatCoord(ax) &&
    isSafeFloatCoord(bx)
  ) {
    const ds = Number(dsBig);
    const approx = ax - bx + ds;
    const bound =
      16 * Number.EPSILON * (Math.abs(ax) + Math.abs(bx) + Math.abs(ds));
    if (Math.abs(approx) > bound) {
      return approx > 0 ? 1 : -1;
    }
  }
  const [am, ae] = toDyadicShifted(ax, asx);
  const [bm, be] = toDyadicShifted(bx, bsx);
  let minE = Infinity;
  if (am !== 0n && ae < minE) minE = ae;
  if (bm !== 0n && be < minE) minE = be;
  if (minE === Infinity) return 0;
  const ai = scaleDyadic(am, ae, minE);
  const bi = scaleDyadic(bm, be, minE);
  return ai < bi ? -1 : ai > bi ? 1 : 0;
}

function compareShiftedPt(a: ShiftedPt, b: ShiftedPt): boolean {
  return a.y === b.y && cmpShiftedX(a.x, a.sx, b.x, b.sx) === 0;
}

// Exact ceil or floor of ((ax + asx) - (bx + bsx)) / 360 in arbitrary precision.
function exactDiv360Diff(
  ax: number,
  asx: bigint,
  bx: number,
  bsx: bigint,
  ceil: boolean
): bigint {
  const [am, ae] = toDyadicShifted(ax, asx);
  const [bm, be] = toDyadicShifted(bx, bsx);
  let minE = Infinity;
  if (am !== 0n && ae < minE) minE = ae;
  if (bm !== 0n && be < minE) minE = be;
  if (minE === Infinity) return 0n;
  const diff = scaleDyadic(am, ae, minE) - scaleDyadic(bm, be, minE);
  const num = minE >= 0 ? diff << BigInt(minE) : diff;
  const den = minE >= 0 ? 360n : 360n << BigInt(-minE);
  return ceil ? ceilDivBig(num, den) : floorDivBig(num, den);
}

// Exact ceil or floor of ((tx + tsx) - x(y)) / 360 along non-horizontal a->b.
function exactDiv360AtY(
  tx: number,
  tsx: bigint,
  a: ShiftedPt,
  b: ShiftedPt,
  y: number,
  ceil: boolean
): bigint {
  const [tm, te] = toDyadicShifted(tx, tsx);
  const [am, ae] = toDyadicShifted(a.x, a.sx);
  const [bm, be] = toDyadicShifted(b.x, b.sx);
  let eX = Infinity;
  if (tm !== 0n && te < eX) eX = te;
  if (am !== 0n && ae < eX) eX = ae;
  if (bm !== 0n && be < eX) eX = be;
  if (eX === Infinity) return 0n;
  const tI = scaleDyadic(tm, te, eX);
  const axI = scaleDyadic(am, ae, eX);
  const bxI = scaleDyadic(bm, be, eX);

  const [ym, ye] = floatToDyadic(y);
  const [aym, aye] = floatToDyadic(a.y);
  const [bym, bye] = floatToDyadic(b.y);
  let eY = Infinity;
  if (ym !== 0n && ye < eY) eY = ye;
  if (aym !== 0n && aye < eY) eY = aye;
  if (bym !== 0n && bye < eY) eY = bye;
  if (eY === Infinity) return 0n;
  const yI = scaleDyadic(ym, ye, eY);
  const ayI = scaleDyadic(aym, aye, eY);
  const byI = scaleDyadic(bym, bye, eY);

  let dyI = byI - ayI;
  if (dyI === 0n) return 0n;
  let rawNum = (tI - axI) * dyI - (yI - ayI) * (bxI - axI);
  if (dyI < 0n) {
    dyI = -dyI;
    rawNum = -rawNum;
  }
  const num = eX >= 0 ? rawNum << BigInt(eX) : rawNum;
  const den = eX >= 0 ? 360n * dyI : (360n * dyI) << BigInt(-eX);
  return ceil ? ceilDivBig(num, den) : floorDivBig(num, den);
}

function align4ShiftedX(
  a: ShiftedPt,
  b: ShiftedPt,
  c: ShiftedPt,
  d: ShiftedPt
): [bigint, bigint, bigint, bigint] {
  const [m0, e0] = toDyadicShifted(a.x, a.sx);
  const [m1, e1] = toDyadicShifted(b.x, b.sx);
  const [m2, e2] = toDyadicShifted(c.x, c.sx);
  const [m3, e3] = toDyadicShifted(d.x, d.sx);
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

function det2ShiftedBigSign(
  a: ShiftedPt,
  b: ShiftedPt,
  c: ShiftedPt,
  d: ShiftedPt
): -1 | 0 | 1 {
  const [ax, bx, cx, dx] = align4ShiftedX(a, b, c, d);
  const [ay, by, cy, dy] = align4(a.y, b.y, c.y, d.y);
  const det = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  return det > 0n ? 1 : det < 0n ? -1 : 0;
}

function det2ShiftedSign(
  a: ShiftedPt,
  b: ShiftedPt,
  c: ShiftedPt,
  d: ShiftedPt
): -1 | 0 | 1 {
  const ds1Big = b.sx - a.sx;
  const ds2Big = d.sx - c.sx;
  if (
    absBig(ds1Big) <= MAX_SAFE_SHIFT &&
    absBig(ds2Big) <= MAX_SAFE_SHIFT &&
    isSafeFloatCoord(a.x) &&
    isSafeFloatCoord(a.y) &&
    isSafeFloatCoord(b.x) &&
    isSafeFloatCoord(b.y) &&
    isSafeFloatCoord(c.x) &&
    isSafeFloatCoord(c.y) &&
    isSafeFloatCoord(d.x) &&
    isSafeFloatCoord(d.y)
  ) {
    const ds1 = Number(ds1Big);
    const ds2 = Number(ds2Big);
    const ux = b.x - a.x + ds1;
    const uy = b.y - a.y;
    const vx = d.x - c.x + ds2;
    const vy = d.y - c.y;
    const det = ux * vy - uy * vx;
    const mux = Math.abs(a.x) + Math.abs(b.x) + Math.abs(ds1);
    const muy = Math.abs(a.y) + Math.abs(b.y);
    const mvx = Math.abs(c.x) + Math.abs(d.x) + Math.abs(ds2);
    const mvy = Math.abs(c.y) + Math.abs(d.y);
    const errBound = 16 * Number.EPSILON * (mux * mvy + muy * mvx);
    if (Math.abs(det) > errBound) {
      return det > 0 ? 1 : -1;
    }
  }
  return det2ShiftedBigSign(a, b, c, d);
}

function orient2dShiftedSign(
  a: ShiftedPt,
  b: ShiftedPt,
  c: ShiftedPt
): -1 | 0 | 1 {
  return det2ShiftedSign(a, b, a, c);
}

function crossingParamShifted(
  a: ShiftedPt,
  b: ShiftedPt,
  c: ShiftedPt,
  d: ShiftedPt
): Rat {
  const [ax, bx, cx, dx] = align4ShiftedX(a, b, c, d);
  const [ay, by, cy, dy] = align4(a.y, b.y, c.y, d.y);
  const num = (cx - ax) * (dy - cy) - (cy - ay) * (dx - cx);
  const den = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  return makeRat(num, den);
}

function paramOnShiftedX(a: ShiftedPt, b: ShiftedPt, p: ShiftedPt): Rat {
  const [am, ae] = toDyadicShifted(a.x, a.sx);
  const [bm, be] = toDyadicShifted(b.x, b.sx);
  const [pm, pe] = toDyadicShifted(p.x, p.sx);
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

function paramOnAxisShifted(
  a: ShiftedPt,
  b: ShiftedPt,
  p: ShiftedPt,
  axis: 0 | 1
): Rat {
  return axis === 0 ? paramOnShiftedX(a, b, p) : paramOnAxis(a.y, b.y, p.y);
}

function boundLerpShifted(
  a: ShiftedPt,
  b: ShiftedPt,
  t: number
): [number, number] {
  if (a.sx === 0n && b.sx === 0n) {
    return boundLerp(a.x, b.x, t);
  }
  const maxFastShift = 1000000000000n;
  if (absBig(a.sx) > maxFastShift || absBig(b.sx) > maxFastShift) {
    return [-Infinity, Infinity];
  }
  const asx = Number(a.sx);
  const bsx = Number(b.sx);
  const fa = a.x + asx;
  const fb = b.x + bsx;
  if (!Number.isFinite(fa) || !Number.isFinite(fb)) {
    return [-Infinity, Infinity];
  }
  const v = (1 - t) * fa + t * fb;
  const scale = Math.abs(a.x) + Math.abs(b.x) + Math.abs(asx) + Math.abs(bsx);
  const pad = 32 * Number.EPSILON * scale + 1e-300;
  if (!Number.isFinite(v) || !Number.isFinite(pad)) {
    return [-Infinity, Infinity];
  }
  const lo = Math.min(fa, fb) - pad;
  const hi = Math.max(fa, fb) + pad;
  const vLo = v - pad;
  const vHi = v + pad;
  return [vLo > lo ? vLo : lo, vHi < hi ? vHi : hi];
}

function buildShiftedSegmentDyadic(a: ShiftedPt, b: ShiftedPt): SegmentDyadic {
  const [axm, axe] = toDyadicShifted(a.x, a.sx);
  const [bxm, bxe] = toDyadicShifted(b.x, b.sx);
  const ex =
    axm === 0n ? (bxm === 0n ? 0 : bxe) : bxm === 0n || axe <= bxe ? axe : bxe;
  const [aym, aye] = floatToDyadic(a.y);
  const [bym, bye] = floatToDyadic(b.y);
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

function classifyShiftedPointInRing(
  pt: ShiftedPt,
  ring: ShiftedPt[]
): -1 | 0 | 1 {
  const py = pt.y;
  let inside = false;
  for (let i = 0; ring.length >= 4 && i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const ay = a.y;
    const by = b.y;
    const straddle = ay > py !== by > py;
    const inY = py >= (ay <= by ? ay : by) && py <= (ay >= by ? ay : by);
    if (!straddle && !inY) continue;
    const abX = cmpShiftedX(a.x, a.sx, b.x, b.sx);
    const minXPt = abX <= 0 ? a : b;
    const maxXPt = abX <= 0 ? b : a;
    if (cmpShiftedX(pt.x, pt.sx, maxXPt.x, maxXPt.sx) > 0) continue;
    const cmpMin = cmpShiftedX(pt.x, pt.sx, minXPt.x, minXPt.sx);
    if (straddle && cmpMin < 0) {
      inside = !inside;
      continue;
    }
    const inBox = inY && cmpMin >= 0;
    if (!straddle && !inBox) continue;
    const o = orient2dShiftedSign(a, b, pt);
    if (inBox && o === 0) return 0;
    if (straddle && (ay < by ? o > 0 : o < 0)) inside = !inside;
  }
  return inside ? 1 : -1;
}

function classifyShiftedRationalPointInRing(
  pt: RationalPoint,
  ring: ShiftedPt[]
): -1 | 0 | 1 {
  let inside = false;
  const { mxNum, mxExp, myNum, myExp, den, mxLo, mxHi, myLo, myHi } = pt;
  for (let i = 0; ring.length >= 4 && i < ring.length - 1; i++) {
    const r0 = ring[i];
    const r1 = ring[i + 1];
    const y0 = r0.y;
    const y1 = r1.y;
    if ((y0 < myLo && y1 < myLo) || (y0 > myHi && y1 > myHi)) {
      continue;
    }
    const rx0 = r0.x + Number(r0.sx);
    const rx1 = r1.x + Number(r1.sx);
    if (rx0 + 1e-9 < mxLo && rx1 + 1e-9 < mxLo) {
      continue;
    }
    if (
      rx0 - 1e-9 > mxHi &&
      rx1 - 1e-9 > mxHi &&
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
    if (rx0 - 1e-9 > mxHi && rx1 - 1e-9 > mxHi) {
      if (straddle) inside = !inside;
      continue;
    }

    const [x0m, x0e] = toDyadicShifted(r0.x, r0.sx);
    const [x1m, x1e] = toDyadicShifted(r1.x, r1.sx);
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
      inY && (x0I <= x1I ? x0d <= mxI && mxI <= x1d : x1d <= mxI && mxI <= x0d);
    if (!straddle && !inBox) continue;

    const o = (x1I - x0I) * (myI - y0d) - (y1I - y0I) * (mxI - x0d);
    if (inBox && o === 0n) return 0;
    if (straddle && (y0 < y1 ? o > 0n : o < 0n)) inside = !inside;
  }
  return inside ? 1 : -1;
}

function classifyInShiftedPolygonRings<T>(
  pt: T,
  rings: ShiftedPt[][],
  classifyRing: (p: T, ring: ShiftedPt[]) => -1 | 0 | 1
): -1 | 0 | 1 {
  const outer = classifyRing(pt, rings[0]);
  if (outer <= 0) return outer;
  let onHoleBoundary = false;
  for (let h = 1; h < rings.length; h++) {
    const holeLoc = classifyRing(pt, rings[h]);
    if (holeLoc > 0) return -1;
    if (holeLoc === 0) onHoleBoundary = true;
  }
  return onHoleBoundary ? 0 : 1;
}

function classifyShiftedPointInPolygon(
  pt: ShiftedPt,
  rings: ShiftedPt[][]
): -1 | 0 | 1 {
  return classifyInShiftedPolygonRings(pt, rings, classifyShiftedPointInRing);
}

function classifyShiftedMidpointRational(
  a: ShiftedPt,
  b: ShiftedPt,
  ab: SegmentDyadic,
  tmNum: bigint,
  tmDen: bigint,
  rings: ShiftedPt[][]
): -1 | 0 | 1 {
  const [axI, bxI, ex, ayI, byI, ey] = ab;
  const w0 = tmDen - tmNum;
  const tApprox = Number((tmNum << 53n) / tmDen) * INV_2_53;
  const [mxLo, mxHi] = boundLerpShifted(a, b, tApprox);
  const [myLo, myHi] = boundLerp(a.y, b.y, tApprox);
  return classifyInShiftedPolygonRings(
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
    rings,
    classifyShiftedRationalPointInRing
  );
}

function classifyShiftedEdgeAgainstPolygon(
  a: ShiftedPt,
  b: ShiftedPt,
  rings: ShiftedPt[][],
  state: { hasInterior: boolean; hasExterior: boolean }
): boolean {
  for (const pt of [a, b]) {
    const loc = classifyShiftedPointInPolygon(pt, rings);
    if (loc > 0) state.hasInterior = true;
    else if (loc < 0) state.hasExterior = true;
    if (state.hasInterior && state.hasExterior) return true;
  }

  const abX = cmpShiftedX(a.x, a.sx, b.x, b.sx);
  const axis: 0 | 1 =
    abX === 0
      ? 1
      : a.y === b.y
        ? 0
        : absBig(b.sx - a.sx) > MAX_SAFE_SHIFT
          ? 0
          : Math.abs(b.x - a.x + Number(b.sx - a.sx)) >= Math.abs(b.y - a.y)
            ? 0
            : 1;
  const minXPt = abX <= 0 ? a : b;
  const maxXPt = abX <= 0 ? b : a;
  const minY = a.y <= b.y ? a.y : b.y;
  const maxY = a.y <= b.y ? b.y : a.y;
  const params: Rat[] = [ZERO_RAT, ONE_RAT];
  const boundary: [Rat, Rat][] = [];

  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      const c = ring[i];
      const d = ring[i + 1];
      if (
        Math.max(c.y, d.y) < minY ||
        Math.min(c.y, d.y) > maxY ||
        compareShiftedPt(c, d)
      ) {
        continue;
      }
      const cdX = cmpShiftedX(c.x, c.sx, d.x, d.sx);
      const cMinX = cdX <= 0 ? c : d;
      const cMaxX = cdX <= 0 ? d : c;
      if (
        cmpShiftedX(cMaxX.x, cMaxX.sx, minXPt.x, minXPt.sx) < 0 ||
        cmpShiftedX(cMinX.x, cMinX.sx, maxXPt.x, maxXPt.sx) > 0
      ) {
        continue;
      }

      const det = det2ShiftedSign(a, b, c, d);
      if (det !== 0) {
        const o1 = orient2dShiftedSign(a, b, c);
        const o2 = orient2dShiftedSign(a, b, d);
        if (o1 * o2 > 0) continue;
        const o3 = orient2dShiftedSign(c, d, a);
        const o4 = orient2dShiftedSign(c, d, b);
        if (o3 * o4 >= 0) continue;
        const t =
          o1 === 0
            ? paramOnAxisShifted(a, b, c, axis)
            : o2 === 0
              ? paramOnAxisShifted(a, b, d, axis)
              : crossingParamShifted(a, b, c, d);
        if (t[0] > 0n && t[0] < t[1]) params.push(t);
      } else if (orient2dShiftedSign(a, b, c) === 0) {
        const tc = paramOnAxisShifted(a, b, c, axis);
        const td = paramOnAxisShifted(a, b, d, axis);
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
  let abDyadic: SegmentDyadic | null = null;

  for (let k = 0; k < params.length - 1; k++) {
    const t0 = params[k];
    const t1 = params[k + 1];
    if (cmpRat(t0, t1) >= 0) continue;
    const tmNum = t0[0] * t1[1] + t1[0] * t0[1];
    const tmDen = 2n * t0[1] * t1[1];
    const tm: Rat = [tmNum, tmDen];
    if (
      boundary.some(([lo, hi]) => cmpRat(tm, lo) >= 0 && cmpRat(tm, hi) <= 0)
    ) {
      continue;
    }

    let loc: -1 | 0 | 1;
    if (t0 === ZERO_RAT && t1 === ONE_RAT && a.sx === b.sx) {
      const mx = exactMidFloat(a.x, b.x);
      const my = exactMidFloat(a.y, b.y);
      if (mx !== null && my !== null) {
        loc = classifyShiftedPointInPolygon({ x: mx, y: my, sx: a.sx }, rings);
      } else {
        if (abDyadic === null) abDyadic = buildShiftedSegmentDyadic(a, b);
        loc = classifyShiftedMidpointRational(
          a,
          b,
          abDyadic,
          tmNum,
          tmDen,
          rings
        );
      }
    } else {
      if (abDyadic === null) abDyadic = buildShiftedSegmentDyadic(a, b);
      loc = classifyShiftedMidpointRational(
        a,
        b,
        abDyadic,
        tmNum,
        tmDen,
        rings
      );
    }

    if (loc > 0) state.hasInterior = true;
    else if (loc < 0) state.hasExterior = true;
    if (state.hasInterior && state.hasExterior) return true;
  }
  return false;
}

function collectTargetedShifts(
  baseA: ShiftedPt,
  baseB: ShiftedPt,
  ctx: AntimeridianContext,
  yClampLo: number,
  yClampHi: number,
  sMin: bigint,
  sMax: bigint
): bigint[] {
  const ks = new Set<bigint>();
  ks.add(sMin);
  ks.add(sMax);
  ks.add((sMin + sMax) >> 1n);
  if (0n >= sMin && 0n <= sMax) ks.add(0n);

  const shiftedRings = ctx.shiftedRings;
  if (!shiftedRings || !ctx.actualMinX || !ctx.actualMaxX) {
    return Array.from(ks);
  }

  const polyMidX =
    (ctx.actualMinX.x + Number(ctx.actualMinX.sx)) * 0.5 +
    (ctx.actualMaxX.x + Number(ctx.actualMaxX.sx)) * 0.5;

  const addNear = (tx: number, y: number): void => {
    const k = exactDiv360AtY(tx, 0n, baseA, baseB, y, false);
    ks.add(clampBig(k - 1n, sMin, sMax));
    ks.add(clampBig(k, sMin, sMax));
    ks.add(clampBig(k + 1n, sMin, sMax));
  };

  const ySet = new Set<number>();
  ySet.add(yClampLo);
  ySet.add(yClampHi);
  for (const ring of shiftedRings) {
    for (let i = 0; i < ring.length; i++) {
      const y = ring[i].y;
      if (y >= yClampLo && y <= yClampHi) ySet.add(y);
    }
  }
  const ys = Array.from(ySet).sort((u, v) => u - v);

  const maxSlabs = 64;
  const totalSlabs = Math.max(0, ys.length - 1);
  const step = totalSlabs > maxSlabs ? Math.ceil(totalSlabs / maxSlabs) : 1;

  for (let idx = 0; idx < totalSlabs; idx += step) {
    const y0 = ys[idx];
    const y1 = ys[idx + 1];
    const ym = y0 * 0.5 + y1 * 0.5;
    if (ym <= y0 || ym >= y1) continue;
    const crossings: number[] = [];
    for (const ring of shiftedRings) {
      for (let i = 0; i < ring.length - 1; i++) {
        const r0 = ring[i];
        const r1 = ring[i + 1];
        if (r0.y > ym !== r1.y > ym) {
          const t = (ym - r0.y) / (r1.y - r0.y);
          const x0 = r0.x + Number(r0.sx);
          const x1 = r1.x + Number(r1.sx);
          crossings.push(x0 + t * (x1 - x0));
        }
      }
    }
    if (crossings.length >= 2) {
      crossings.sort((u, v) => u - v);
      for (let c = 0; c + 1 < crossings.length; c += 2) {
        addNear(crossings[c] * 0.5 + crossings[c + 1] * 0.5, ym);
        if (ks.size >= 256) return Array.from(ks);
      }
    } else {
      addNear(polyMidX, ym);
    }
  }

  for (let i = 0; i < ys.length && ks.size < 256; i += step) {
    addNear(polyMidX, ys[i]);
  }

  return Array.from(ks);
}

// Maps an edge into the exact shifted [actualMinX, actualMaxX] space of an
// antimeridian polygon using arbitrary-precision BigInt revolution bounds.
function alignEdgeToPolygonShifted(
  a: Position,
  b: Position,
  ctx: AntimeridianContext,
  lineHasAntimeridianBBox: boolean
): [ShiftedPt, ShiftedPt][] {
  if (!ctx.actualMinX || !ctx.actualMaxX) return [];
  if (Math.max(a[1], b[1]) < ctx.minY || Math.min(a[1], b[1]) > ctx.maxY) {
    return [];
  }

  const ax = a[0];
  const bx = b[0];
  const bothCanonical = Math.abs(ax) <= 180 && Math.abs(bx) <= 180;
  const dx = bx - ax;

  let asx = 0n;
  let bsx = 0n;
  if (bothCanonical && Math.abs(dx) > 180) {
    const aInStrip = ax >= ctx.minX || ax <= ctx.maxX;
    const bInStrip = bx >= ctx.minX || bx <= ctx.maxX;
    if (lineHasAntimeridianBBox || aInStrip || bInStrip) {
      if (dx < 0) {
        bsx = 360n;
      } else {
        asx = 360n;
      }
    }
  }

  const baseA: ShiftedPt = { x: ax, y: a[1], sx: asx };
  const baseB: ShiftedPt = { x: bx, y: b[1], sx: bsx };
  const [segLo, segHi] =
    cmpShiftedX(baseA.x, baseA.sx, baseB.x, baseB.sx) <= 0
      ? [baseA, baseB]
      : [baseB, baseA];

  const kMin = exactDiv360Diff(
    ctx.actualMinX.x,
    ctx.actualMinX.sx,
    segHi.x,
    segHi.sx,
    true
  );
  const kMax = exactDiv360Diff(
    ctx.actualMaxX.x,
    ctx.actualMaxX.sx,
    segLo.x,
    segLo.sx,
    false
  );
  if (kMin > kMax) return [];

  const emitShift = (k: bigint): [ShiftedPt, ShiftedPt] => {
    if (k === 0n) return [baseA, baseB];
    const shift = k * 360n;
    return [
      { x: baseA.x, y: baseA.y, sx: baseA.sx + shift },
      { x: baseB.x, y: baseB.y, sx: baseB.sx + shift },
    ];
  };

  if (kMax - kMin <= MAX_DIRECT_REVS) {
    const out: [ShiftedPt, ShiftedPt][] = [];
    for (let k = kMin; k <= kMax; k += 1n) {
      out.push(emitShift(k));
    }
    return out;
  }

  if (a[1] === b[1]) {
    const kMid = (kMin + kMax) >> 1n;
    return [emitShift(kMin), emitShift(kMid), emitShift(kMax)];
  }

  const yClampLo = Math.max(ctx.minY, Math.min(a[1], b[1]));
  const yClampHi = Math.min(ctx.maxY, Math.max(a[1], b[1]));
  const cLo = exactDiv360AtY(
    ctx.actualMinX.x,
    ctx.actualMinX.sx,
    baseA,
    baseB,
    yClampLo,
    true
  );
  const cHi = exactDiv360AtY(
    ctx.actualMinX.x,
    ctx.actualMinX.sx,
    baseA,
    baseB,
    yClampHi,
    true
  );
  const fLo = exactDiv360AtY(
    ctx.actualMaxX.x,
    ctx.actualMaxX.sx,
    baseA,
    baseB,
    yClampLo,
    false
  );
  const fHi = exactDiv360AtY(
    ctx.actualMaxX.x,
    ctx.actualMaxX.sx,
    baseA,
    baseB,
    yClampHi,
    false
  );
  const rawSMin = cLo < cHi ? cLo : cHi;
  const rawSMax = fLo > fHi ? fLo : fHi;
  const sMin = rawSMin > kMin ? rawSMin : kMin;
  const sMax = rawSMax < kMax ? rawSMax : kMax;
  if (sMin > sMax) return [];

  if (sMax - sMin <= MAX_DIRECT_REVS) {
    const out: [ShiftedPt, ShiftedPt][] = [];
    for (let k = sMin; k <= sMax; k += 1n) {
      out.push(emitShift(k));
    }
    return out;
  }

  const ks = collectTargetedShifts(
    baseA,
    baseB,
    ctx,
    yClampLo,
    yClampHi,
    sMin,
    sMax
  );
  return ks.map(emitShift);
}

// Single-pass exact rational split and interior/exterior classification of edge a->b.
function classifyEdgeAgainstPolygon(
  a: Position,
  b: Position,
  rings: Position[][],
  state: { hasInterior: boolean; hasExterior: boolean }
): boolean {
  for (const pt of [a, b]) {
    const loc = classifyPointInPolygon(pt, rings);
    if (loc > 0) state.hasInterior = true;
    else if (loc < 0) state.hasExterior = true;
    if (state.hasInterior && state.hasExterior) return true;
  }

  const ax =
    a[0] === b[0]
      ? 1
      : a[1] === b[1]
        ? 0
        : Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1])
          ? 0
          : 1;
  const minX = a[0] <= b[0] ? a[0] : b[0];
  const maxX = a[0] <= b[0] ? b[0] : a[0];
  const minY = a[1] <= b[1] ? a[1] : b[1];
  const maxY = a[1] <= b[1] ? b[1] : a[1];
  const params: Rat[] = [ZERO_RAT, ONE_RAT];
  const boundary: [Rat, Rat][] = [];

  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      const c = ring[i];
      const d = ring[i + 1];
      if (
        compareCoords(c, d) ||
        Math.max(c[0], d[0]) < minX ||
        Math.min(c[0], d[0]) > maxX ||
        Math.max(c[1], d[1]) < minY ||
        Math.min(c[1], d[1]) > maxY
      ) {
        continue;
      }

      const det = det2Sign(a, b, c, d);
      if (det !== 0) {
        const o1 = orient2dSign(a, b, c);
        const o2 = orient2dSign(a, b, d);
        if (o1 * o2 > 0) continue;
        const o3 = orient2dSign(c, d, a);
        const o4 = orient2dSign(c, d, b);
        if (o3 * o4 >= 0) continue;
        const t =
          o1 === 0
            ? paramOnAxis(a[ax], b[ax], c[ax])
            : o2 === 0
              ? paramOnAxis(a[ax], b[ax], d[ax])
              : crossingParam(a, b, c, d);
        if (t[0] > 0n && t[0] < t[1]) params.push(t);
      } else if (orient2dSign(a, b, c) === 0) {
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
  let abDyadic: SegmentDyadic | null = null;

  for (let k = 0; k < params.length - 1; k++) {
    const t0 = params[k];
    const t1 = params[k + 1];
    if (cmpRat(t0, t1) >= 0) continue;
    const tmNum = t0[0] * t1[1] + t1[0] * t0[1];
    const tmDen = 2n * t0[1] * t1[1];
    const tm: Rat = [tmNum, tmDen];
    if (
      boundary.some(([lo, hi]) => cmpRat(tm, lo) >= 0 && cmpRat(tm, hi) <= 0)
    ) {
      continue;
    }

    let loc: -1 | 0 | 1;
    if (t0 === ZERO_RAT && t1 === ONE_RAT) {
      const mx = exactMidFloat(a[0], b[0]);
      const my = exactMidFloat(a[1], b[1]);
      if (mx !== null && my !== null) {
        loc = classifyPointInPolygon([mx, my], rings);
      } else {
        if (abDyadic === null) abDyadic = buildSegmentDyadic(a, b);
        loc = classifyMidpointRational(a, b, abDyadic, tmNum, tmDen, rings);
      }
    } else {
      if (abDyadic === null) abDyadic = buildSegmentDyadic(a, b);
      loc = classifyMidpointRational(a, b, abDyadic, tmNum, tmDen, rings);
    }

    if (loc > 0) state.hasInterior = true;
    else if (loc < 0) state.hasExterior = true;
    if (state.hasInterior && state.hasExterior) return true;
  }
  return false;
}

// OGC DE-9IM T*T****** for LineString/Polygon: splits each line edge against
// all polygon rings (outer + holes) and checks for both a strictly interior
// sub-segment and a strictly exterior (including hole-interior) sub-segment.
function doLineStringAndPolygonCross(
  lineString: LineString,
  polygon: Polygon,
  lineSource: Feature<Geometry | null> | Geometry = lineString,
  polySource: Feature<Geometry | null> | Geometry = polygon
): boolean {
  const ctx = preparePolygonContext(polygon, polySource);
  const coords = lineString.coordinates;
  if (ctx === null || coords.length < 2 || !allFinitePositions(coords)) {
    return false;
  }

  const state = { hasInterior: false, hasExterior: false };
  if (!ctx.isAntimeridian || ctx.shiftedRings === null) {
    for (let i = 0; i < coords.length - 1; i++) {
      const a = coords[i];
      const b = coords[i + 1];
      if (compareCoords(a, b)) continue;
      if (classifyEdgeAgainstPolygon(a, b, ctx.rings, state)) {
        return true;
      }
    }
    return false;
  }

  const shiftedRings = ctx.shiftedRings;
  const lineHasAM = hasAntimeridianBBox(lineSource);

  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    if (compareCoords(a, b)) continue;
    const edges = alignEdgeToPolygonShifted(a, b, ctx, lineHasAM);
    if (edges.length === 0) {
      state.hasExterior = true;
      if (state.hasInterior) return true;
      continue;
    }
    for (const [ea, eb] of edges) {
      if (compareShiftedPt(ea, eb)) continue;
      if (classifyShiftedEdgeAgainstPolygon(ea, eb, shiftedRings, state)) {
        return true;
      }
    }
  }

  return false;
}

function doesMultiPointCrossPoly(
  multiPoint: MultiPoint,
  polygon: Polygon,
  polySource: Feature<Geometry | null> | Geometry = polygon
): boolean {
  const ctx = preparePolygonContext(polygon, polySource);
  const mpCoords = multiPoint.coordinates;
  if (ctx === null || mpCoords.length < 2 || !allFinitePositions(mpCoords)) {
    return false;
  }

  let foundIntPoint = false;
  let foundExtPoint = false;
  const shiftedRings = ctx.shiftedRings;
  for (
    let i = 0;
    i < mpCoords.length && (!foundIntPoint || !foundExtPoint);
    i++
  ) {
    const rawCoord = mpCoords[i];
    let loc: -1 | 0 | 1;
    if (ctx.isAntimeridian && shiftedRings !== null) {
      const k = exactDiv360Diff(ctx.minX, 0n, rawCoord[0], 0n, true);
      loc = classifyShiftedPointInPolygon(
        { x: rawCoord[0], y: rawCoord[1], sx: k * 360n },
        shiftedRings
      );
    } else {
      loc = classifyPointInPolygon(rawCoord, ctx.rings);
    }
    if (loc > 0) foundIntPoint = true;
    else if (loc < 0) foundExtPoint = true;
  }

  return foundExtPoint && foundIntPoint;
}

export { booleanCrosses };
export default booleanCrosses;
