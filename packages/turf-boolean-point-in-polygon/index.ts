import pip from "point-in-polygon-hao";
import {
  Feature,
  MultiPolygon,
  Polygon,
  Position,
  GeoJsonProperties,
} from "geojson";
import { Coord } from "@turf/helpers";
import { getCoord, getGeom } from "@turf/invariant";

const F64_BUF = new ArrayBuffer(8);
const F64_VIEW = new DataView(F64_BUF);

type BBox2D = [number, number, number, number];
type Dyadic = [bigint, number];
type RingStatus = "valid" | "degenerate" | "invalid";

interface Pt {
  readonly x: number;
  readonly y: number;
  readonly sx: number;
}

// http://en.wikipedia.org/wiki/Even%E2%80%93odd_rule
// modified from: https://github.com/substack/point-in-polygon/blob/master/index.js
// which was modified from http://www.ecse.rpi.edu/Homepages/wrf/Research/Short_Notes/pnpoly.html
/**
 * Takes a {@link Point} and a {@link Polygon} or {@link MultiPolygon} and determines if the point
 * resides inside the polygon. The polygon can be convex or concave. The function accounts for holes.
 *
 * @function
 * @param {Coord} point input point
 * @param {Feature<Polygon|MultiPolygon>} polygon input polygon or multipolygon
 * @param {Object} [options={}] Optional parameters
 * @param {boolean} [options.ignoreBoundary=false] True if polygon boundary should be ignored when determining if
 * the point is inside the polygon otherwise false.
 * @returns {boolean} `true` if the Point is inside the Polygon; `false` if the Point is not inside the Polygon
 * @example
 * var pt = turf.point([-77, 44]);
 * var poly = turf.polygon([[
 *   [-81, 41],
 *   [-81, 47],
 *   [-72, 47],
 *   [-72, 41],
 *   [-81, 41]
 * ]]);
 *
 * turf.booleanPointInPolygon(pt, poly);
 * //= true
 */
function booleanPointInPolygon<
  G extends Polygon | MultiPolygon,
  P extends GeoJsonProperties = GeoJsonProperties,
>(
  point: Coord,
  polygon: Feature<G, P> | G,
  options: {
    ignoreBoundary?: boolean;
  } = {}
) {
  // validation
  if (!point) {
    throw new Error("point is required");
  }
  if (!polygon) {
    throw new Error("polygon is required");
  }
  if (
    typeof options !== "object" ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new Error("options must be an object");
  }

  const isNullPointFeature =
    !Array.isArray(point) &&
    typeof point === "object" &&
    point.type === "Feature" &&
    point.geometry === null;
  const pt = isNullPointFeature ? null : getCoord(point);
  const geom = getGeom(polygon);
  if (!geom) {
    return false;
  }

  const type: string = geom.type;
  if (type !== "Polygon" && type !== "MultiPolygon") {
    throw new Error("polygon must be a Polygon or MultiPolygon");
  }
  if (!pt) {
    return false;
  }

  if (pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
    return false;
  }

  // Innermost valid bbox wins (Geometry.bbox > Feature.bbox).
  const parsedBBox =
    parseBBox2D(geom.bbox) ??
    (polygon !== geom ? parseBBox2D(polygon.bbox) : null);

  const isAmBBox = parsedBBox !== null && parsedBBox[0] > parsedBBox[2];

  // Quick elimination if point is outside a valid non-antimeridian bbox
  if (parsedBBox !== null && !isAmBBox && !inNormalBBox(pt, parsedBBox)) {
    return false;
  }

  const rawPolys: unknown =
    geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
  if (!Array.isArray(rawPolys)) {
    return false;
  }

  // Once past the O(1) normal-bbox fast-reject, eagerly validate all polygon
  // components and rings so unclosed rings throw regardless of component order.
  const preparedPolys: Position[][][] = [];
  for (let i = 0; i < rawPolys.length; ++i) {
    const candidate = preparePolygonRings(rawPolys[i]);
    if (candidate !== null) {
      preparedPolys.push(candidate);
    }
  }
  if (preparedPolys.length === 0) {
    return false;
  }

  const ignoreBoundary = Boolean(options.ignoreBoundary);

  // Activate antimeridian unwrapping only when a valid RFC 7946 §5.2 AM bbox is
  // active AND all prepared polygon ring coordinates fit the AM strip.
  if (
    isAmBBox &&
    allPolysFitAntimeridian(preparedPolys, parsedBBox[0], parsedBBox[2])
  ) {
    if (!inAntimeridianBBox(pt, parsedBBox)) {
      return false;
    }
    return evalAntimeridianPolys(
      pt,
      preparedPolys,
      parsedBBox[2],
      geom.type === "MultiPolygon",
      ignoreBoundary
    );
  }

  for (let i = 0; i < preparedPolys.length; ++i) {
    const polyResult = pip(pt, preparedPolys[i]);
    // If being on the boundary doesn't count, stay in the loop to see if we're inside another polygon
    // The RFC does not prevent polygons from overlapping; https://datatracker.ietf.org/doc/html/rfc7946#section-3.1.7
    if (polyResult === 0 && !ignoreBoundary) return true;
    // If point is in the polygon, exit early the loop
    else if (polyResult) return true;
  }

  return false;
}

function isFinitePos(pos: unknown): pos is Position {
  return (
    Array.isArray(pos) &&
    pos.length >= 2 &&
    typeof pos[0] === "number" &&
    typeof pos[1] === "number" &&
    Number.isFinite(pos[0]) &&
    Number.isFinite(pos[1])
  );
}

// Validates every vertex of a linear ring per RFC 7946 §3.1.6: rings containing
// any non-finite, null, sparse, or non-numeric vertex return "invalid" (never
// crashing or throwing a closure error); finite rings with < 3 positions or
// 3-position closed zero-area rings return "degenerate"; finite 3+ unclosed
// rings throw the standard ring-closure error.
function validateRing(ring: unknown): RingStatus {
  if (!Array.isArray(ring)) {
    return "invalid";
  }
  const len = ring.length;
  for (let i = 0; i < len; i++) {
    if (!isFinitePos(ring[i])) {
      return "invalid";
    }
  }
  if (len < 3) {
    return "degenerate";
  }
  const first = ring[0] as Position;
  const last = ring[len - 1] as Position;
  if (first[0] !== last[0] || first[1] !== last[1]) {
    throw new Error("First and last coordinates in a ring must be the same");
  }
  return len >= 4 ? "valid" : "degenerate";
}

// Validates a polygon's exterior ring and all holes without allocating on normal
// inputs, lazily filtering out degenerate (< 4 position) holes only when present.
function preparePolygonRings(poly: unknown): Position[][] | null {
  if (!Array.isArray(poly) || poly.length === 0) {
    return null;
  }
  const outerStatus = validateRing(poly[0]);
  let valid = outerStatus === "valid";
  let candidate: Position[][] | null = null;
  for (let h = 1; h < poly.length; h++) {
    const holeStatus = validateRing(poly[h]);
    if (holeStatus === "invalid") {
      valid = false;
    } else if (valid) {
      if (holeStatus === "valid") {
        if (candidate !== null) {
          candidate.push(poly[h] as Position[]);
        }
      } else if (candidate === null) {
        candidate = (poly as Position[][]).slice(0, h);
      }
    }
  }
  if (!valid) {
    return null;
  }
  return candidate ?? (poly as Position[][]);
}

function parseBBox2D(bbox: unknown): BBox2D | null {
  if (!Array.isArray(bbox)) {
    return null;
  }
  const len = bbox.length;
  if (len !== 4 && len !== 6) {
    return null;
  }
  const minX = bbox[0];
  const minY = bbox[1];
  const maxX = len === 6 ? bbox[3] : bbox[2];
  const maxY = len === 6 ? bbox[4] : bbox[3];
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY) ||
    minY > maxY
  ) {
    return null;
  }
  if (minX > maxX && (Math.abs(minX) > 180 || Math.abs(maxX) > 180)) {
    return null;
  }
  return [minX, minY, maxX, maxY];
}

function inNormalBBox(pt: Position, bbox: BBox2D): boolean {
  return (
    pt[1] >= bbox[1] && pt[1] <= bbox[3] && pt[0] >= bbox[0] && pt[0] <= bbox[2]
  );
}

function isSafeFloatCoord(x: number): boolean {
  const ax = Math.abs(x);
  return ax === 0 || (ax >= 1e-120 && ax <= 1e120);
}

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

function toDyadicShifted(x: number, sx: number): Dyadic {
  if (sx === 0) return floatToDyadic(x);
  if (x === 0) return [BigInt(sx), 0];
  const [m, e] = floatToDyadic(x);
  if (e >= 0) {
    return [(m << BigInt(e)) + BigInt(sx), 0];
  }
  return [m + (BigInt(sx) << BigInt(-e)), e];
}

function scaleDyadic(m: bigint, e: number, minE: number): bigint {
  return m === 0n ? 0n : m << BigInt(e - minE);
}

function cmpXVal(ax: number, asx: number, bx: number, bsx: number): -1 | 0 | 1 {
  if (asx === bsx) {
    return ax < bx ? -1 : ax > bx ? 1 : 0;
  }
  const ds = asx - bsx;
  if (isSafeFloatCoord(ax) && isSafeFloatCoord(bx)) {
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

function cmpX(a: Pt, b: Pt): -1 | 0 | 1 {
  return cmpXVal(a.x, a.sx, b.x, b.sx);
}

function orient2dBigSign(a: Pt, b: Pt, c: Pt): -1 | 0 | 1 {
  const [axm, axe] = toDyadicShifted(a.x, a.sx);
  const [bxm, bxe] = toDyadicShifted(b.x, b.sx);
  const [cxm, cxe] = toDyadicShifted(c.x, c.sx);
  let minEx = Infinity;
  if (axm !== 0n && axe < minEx) minEx = axe;
  if (bxm !== 0n && bxe < minEx) minEx = bxe;
  if (cxm !== 0n && cxe < minEx) minEx = cxe;
  if (minEx === Infinity) return 0;
  const ax = scaleDyadic(axm, axe, minEx);
  const bx = scaleDyadic(bxm, bxe, minEx);
  const cx = scaleDyadic(cxm, cxe, minEx);

  const [aym, aye] = floatToDyadic(a.y);
  const [bym, bye] = floatToDyadic(b.y);
  const [cym, cye] = floatToDyadic(c.y);
  let minEy = Infinity;
  if (aym !== 0n && aye < minEy) minEy = aye;
  if (bym !== 0n && bye < minEy) minEy = bye;
  if (cym !== 0n && cye < minEy) minEy = cye;
  if (minEy === Infinity) return 0;
  const ay = scaleDyadic(aym, aye, minEy);
  const by = scaleDyadic(bym, bye, minEy);
  const cy = scaleDyadic(cym, cye, minEy);

  const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  return det > 0n ? 1 : det < 0n ? -1 : 0;
}

function orient2dSign(a: Pt, b: Pt, c: Pt): -1 | 0 | 1 {
  if (
    isSafeFloatCoord(a.x) &&
    isSafeFloatCoord(a.y) &&
    isSafeFloatCoord(b.x) &&
    isSafeFloatCoord(b.y) &&
    isSafeFloatCoord(c.x) &&
    isSafeFloatCoord(c.y)
  ) {
    const ds1 = b.sx - a.sx;
    const ds2 = c.sx - a.sx;
    const ux = b.x - a.x + ds1;
    const uy = b.y - a.y;
    const vx = c.x - a.x + ds2;
    const vy = c.y - a.y;
    const det = ux * vy - uy * vx;
    const mux = Math.abs(a.x) + Math.abs(b.x) + Math.abs(ds1);
    const muy = Math.abs(a.y) + Math.abs(b.y);
    const mvx = Math.abs(a.x) + Math.abs(c.x) + Math.abs(ds2);
    const mvy = Math.abs(a.y) + Math.abs(c.y);
    const errBound = 16 * Number.EPSILON * (mux * mvy + muy * mvx);
    if (Math.abs(det) > errBound) {
      return det > 0 ? 1 : -1;
    }
  }
  return orient2dBigSign(a, b, c);
}

function fitsAntimeridianX(x: number, minX: number, maxX: number): boolean {
  return (
    (x >= minX && cmpXVal(x, 0, maxX, 360) <= 0) ||
    (x <= maxX && cmpXVal(x, 0, minX, -360) >= 0)
  );
}

function allPolysFitAntimeridian(
  polys: Position[][][],
  minX: number,
  maxX: number
): boolean {
  for (let p = 0; p < polys.length; p++) {
    const rings = polys[p];
    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r];
      for (let i = 0; i < ring.length; i++) {
        if (!fitsAntimeridianX(ring[i][0], minX, maxX)) {
          return false;
        }
      }
    }
  }
  return true;
}

function inAntimeridianBBox(pt: Position, bbox: BBox2D): boolean {
  if (pt[1] < bbox[1] || pt[1] > bbox[3]) {
    return false;
  }
  return fitsAntimeridianX(pt[0], bbox[0], bbox[2]);
}

function makeAmPt(pos: Position, maxX: number): Pt {
  const x = pos[0];
  return { x, y: pos[1], sx: x <= maxX ? 360 : 0 };
}

function toAmRings(rings: Position[][], maxX: number): Pt[][] {
  const out = new Array<Pt[]>(rings.length);
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    const pts = new Array<Pt>(ring.length);
    for (let i = 0; i < ring.length; i++) {
      pts[i] = makeAmPt(ring[i], maxX);
    }
    out[r] = pts;
  }
  return out;
}

// Exact point-in-ring for antimeridian shifted coordinates: 1 = interior, 0 = boundary, -1 = exterior.
function classifyPointInRingExact(pt: Pt, ring: Pt[]): -1 | 0 | 1 {
  const py = pt.y;
  let inside = false;
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const ay = a.y;
    const by = b.y;
    const straddle = ay > py !== by > py;
    const inY = ay <= by ? py >= ay && py <= by : py >= by && py <= ay;
    if (!straddle && !inY) continue;
    const abX = cmpX(a, b);
    const minXPt = abX <= 0 ? a : b;
    const maxXPt = abX <= 0 ? b : a;
    if (cmpX(pt, maxXPt) > 0) continue;
    const cmpMin = cmpX(pt, minXPt);
    if (straddle && cmpMin < 0) {
      inside = !inside;
      continue;
    }
    const inBox = inY && cmpMin >= 0;
    if (!straddle && !inBox) continue;
    const o = orient2dSign(a, b, pt);
    if (inBox && o === 0) return 0;
    if (straddle && (ay < by ? o > 0 : o < 0)) {
      inside = !inside;
    }
  }
  return inside ? 1 : -1;
}

function classifyPointInPolygonExact(pt: Pt, rings: Pt[][]): -1 | 0 | 1 {
  const outer = classifyPointInRingExact(pt, rings[0]);
  if (outer <= 0) return outer;
  let onHoleBoundary = false;
  for (let h = 1; h < rings.length; h++) {
    const holeLoc = classifyPointInRingExact(pt, rings[h]);
    if (holeLoc > 0) return -1;
    if (holeLoc === 0) onHoleBoundary = true;
  }
  return onHoleBoundary ? 0 : 1;
}

function isPointOnSegmentExact(pt: Pt, a: Pt, b: Pt): boolean {
  const minY = a.y <= b.y ? a.y : b.y;
  const maxY = a.y >= b.y ? a.y : b.y;
  if (pt.y < minY || pt.y > maxY) return false;
  const abX = cmpX(a, b);
  const minXPt = abX <= 0 ? a : b;
  const maxXPt = abX <= 0 ? b : a;
  if (cmpX(pt, minXPt) < 0 || cmpX(pt, maxXPt) > 0) return false;
  return orient2dSign(a, b, pt) === 0;
}

// Tests whether infinitesimal horizontal offset (pt.x + dir * eps, pt.y) lies
// strictly inside the ring (dir = -1: left of seam x = 180; dir = 1: right of seam).
function isInfinitesimalInsideRing(pt: Pt, ring: Pt[], dir: -1 | 1): boolean {
  const py = pt.y;
  let inside = false;
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const ay = a.y;
    const by = b.y;
    if (ay > py === by > py) continue;
    const o = orient2dSign(a, b, pt);
    const side = ay < by ? o : -o;
    if (dir < 0 ? side >= 0 : side > 0) {
      inside = !inside;
    }
  }
  return inside;
}

// Checks whether a polygon covers the entire open half-disk on side `dir`
// (-1 for x < 180, +1 for x > 180) around a point on the x = 180 seam.
function coversSeamHalfDisk(pt: Pt, rings: Pt[][], dir: -1 | 1): boolean {
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i];
      const b = ring[i + 1];
      if (
        isPointOnSegmentExact(pt, a, b) &&
        (cmpX(a, pt) === dir || cmpX(b, pt) === dir)
      ) {
        return false;
      }
    }
  }
  if (!isInfinitesimalInsideRing(pt, rings[0], dir)) {
    return false;
  }
  for (let h = 1; h < rings.length; h++) {
    if (isInfinitesimalInsideRing(pt, rings[h], dir)) {
      return false;
    }
  }
  return true;
}

function evalAntimeridianPolys(
  pt: Position,
  polys: Position[][][],
  maxX: number,
  isMultiPolygon: boolean,
  ignoreBoundary: boolean
): boolean {
  const testPt = makeAmPt(pt, maxX);
  const onSeam =
    isMultiPolygon &&
    ignoreBoundary &&
    polys.length >= 2 &&
    cmpXVal(testPt.x, testPt.sx, 180, 0) === 0;
  let leftIdx = -1;
  let leftCount = 0;
  let rightIdx = -1;
  let rightCount = 0;

  for (let i = 0; i < polys.length; ++i) {
    const amRings = toAmRings(polys[i], maxX);
    const loc = classifyPointInPolygonExact(testPt, amRings);
    if (loc > 0) return true;
    if (loc === 0) {
      if (!ignoreBoundary) return true;
      if (onSeam) {
        if (coversSeamHalfDisk(testPt, amRings, -1)) {
          if (leftIdx === -1) leftIdx = i;
          leftCount++;
        }
        if (coversSeamHalfDisk(testPt, amRings, 1)) {
          if (rightIdx === -1) rightIdx = i;
          rightCount++;
        }
        if (
          leftCount > 0 &&
          rightCount > 0 &&
          (leftIdx !== rightIdx || leftCount > 1 || rightCount > 1)
        ) {
          return true;
        }
      }
    }
  }

  return false;
}

export { booleanPointInPolygon };
export default booleanPointInPolygon;
