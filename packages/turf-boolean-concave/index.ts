import { Feature, Polygon, Position } from "geojson";
import { getGeom } from "@turf/invariant";

/**
 * Takes a polygon and return true or false as to whether it is concave or not.
 *
 * @function
 * @param {Feature<Polygon>} polygon to be evaluated
 * @returns {boolean} true/false
 * @example
 * var convexPolygon = turf.polygon([[[0,0],[0,1],[1,1],[1,0],[0,0]]]);
 *
 * turf.booleanConcave(convexPolygon)
 * //=false
 */
function booleanConcave(polygon: Feature<Polygon> | Polygon): boolean {
  if (polygon === null || polygon === undefined) {
    throw new Error("polygon is required");
  }
  if (typeof polygon !== "object" || Array.isArray(polygon)) {
    throw new Error("polygon must be a GeoJSON Polygon Feature or Geometry");
  }

  const geom = getGeom(polygon);
  if (
    geom === null ||
    geom === undefined ||
    typeof geom !== "object" ||
    Array.isArray(geom) ||
    geom.type !== "Polygon"
  ) {
    throw new Error("polygon must be a Polygon");
  }

  const coords: unknown = geom.coordinates;
  if (!Array.isArray(coords)) {
    throw new Error("polygon coordinates must be an Array");
  }
  if (coords.length === 0) {
    return false;
  }

  // Validate every ring densely per RFC 7946 §3.1.6 before any convexity check.
  const rings = validatePolygonRings(coords);

  // Innermost valid RFC 7946 4D/6D bbox wins (Geometry.bbox > Feature.bbox).
  const parsedBBox =
    parseBBox2D(geom.bbox) ??
    (polygon !== geom ? parseBBox2D(polygon.bbox) : null);

  const amEast =
    parsedBBox !== null &&
    parsedBBox[0] > parsedBBox[2] &&
    allRingsFitAntimeridian(rings, parsedBBox)
      ? parsedBBox[2]
      : null;

  const outerPts = buildDeduplicatedRing(rings[0], amEast);
  if (isOuterRingConcave(outerPts)) {
    return true;
  }

  for (let h = 1; h < rings.length; h++) {
    const holePts = buildDeduplicatedRing(rings[h], amEast);
    if (holePts.length >= 3 && ringSignedAreaSign(holePts) !== 0) {
      return true;
    }
  }

  return false;
}

const F64_BUF = new ArrayBuffer(8);
const F64_VIEW = new DataView(F64_BUF);

type BBox2D = [number, number, number, number];
type Dyadic = [bigint, number];

interface Pt {
  readonly x: number;
  readonly y: number;
  readonly sx: number;
}

function validatePosition(pos: unknown): void {
  if (!Array.isArray(pos) || pos.length < 2) {
    throw new Error("Position must be an Array of at least 2 numbers");
  }
  for (let d = 0; d < pos.length; d++) {
    if (!(d in pos)) {
      throw new Error("Position must not contain sparse entries");
    }
    const v = pos[d];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error("Position coordinates must be finite numbers");
    }
  }
}

function validatePolygonRings(coords: unknown[]): Position[][] {
  const numRings = coords.length;
  const validated = new Array<Position[]>(numRings);
  for (let r = 0; r < numRings; r++) {
    if (!(r in coords)) {
      throw new Error("Polygon coordinates must not contain sparse entries");
    }
    const ring = coords[r];
    if (!Array.isArray(ring)) {
      throw new Error("Each LinearRing of a Polygon must be an Array");
    }
    const len = ring.length;
    if (len < 4) {
      throw new Error(
        "Each LinearRing of a Polygon must have 4 or more Positions."
      );
    }
    for (let i = 0; i < len; i++) {
      if (!(i in ring)) {
        throw new Error("LinearRing must not contain sparse entries");
      }
      validatePosition(ring[i]);
    }
    const first = ring[0] as Position;
    const last = ring[len - 1] as Position;
    if (first.length !== last.length) {
      throw new Error("First and last Position are not equivalent.");
    }
    for (let d = 0; d < first.length; d++) {
      if (first[d] !== last[d]) {
        throw new Error("First and last Position are not equivalent.");
      }
    }
    validated[r] = ring as Position[];
  }
  return validated;
}

function parseBBox2D(bbox: unknown): BBox2D | null {
  if (!Array.isArray(bbox)) {
    return null;
  }
  const len = bbox.length;
  if (len !== 4 && len !== 6) {
    return null;
  }
  for (let i = 0; i < len; i++) {
    if (!(i in bbox)) {
      return null;
    }
    const v = bbox[i];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      return null;
    }
  }
  const minX = bbox[0] as number;
  const minY = bbox[1] as number;
  const maxX = (len === 6 ? bbox[3] : bbox[2]) as number;
  const maxY = (len === 6 ? bbox[4] : bbox[3]) as number;
  if (minY > maxY) {
    return null;
  }
  if (len === 6 && (bbox[2] as number) > (bbox[5] as number)) {
    return null;
  }
  if (minX > maxX && (Math.abs(minX) > 180 || Math.abs(maxX) > 180)) {
    return null;
  }
  return [minX, minY, maxX, maxY];
}

function allRingsFitAntimeridian(rings: Position[][], bbox: BBox2D): boolean {
  const west = bbox[0];
  const south = bbox[1];
  const east = bbox[2];
  const north = bbox[3];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length; i++) {
      const x = ring[i][0];
      const y = ring[i][1];
      if (y < south || y > north) {
        return false;
      }
      const inWest = x >= west && x <= 180;
      const inEast = x >= -180 && x <= east;
      if (!inWest && !inEast) {
        return false;
      }
    }
  }
  return true;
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
    const sum = (m << BigInt(e)) + BigInt(sx);
    return sum === 0n ? [0n, 0] : [sum, 0];
  }
  const sum = m + (BigInt(sx) << BigInt(-e));
  return sum === 0n ? [0n, 0] : [sum, e];
}

function scaleDyadic(m: bigint, e: number, minE: number): bigint {
  return m === 0n ? 0n : m << BigInt(e - minE);
}

function cmpX(a: Pt, b: Pt): -1 | 0 | 1 {
  if (a.sx === b.sx) {
    return a.x < b.x ? -1 : a.x > b.x ? 1 : 0;
  }
  const ds = a.sx - b.sx;
  if (isSafeFloatCoord(a.x) && isSafeFloatCoord(b.x)) {
    const approx = a.x - b.x + ds;
    const bound =
      16 * Number.EPSILON * (Math.abs(a.x) + Math.abs(b.x) + Math.abs(ds));
    if (Math.abs(approx) > bound) {
      return approx > 0 ? 1 : -1;
    }
  }
  const [am, ae] = toDyadicShifted(a.x, a.sx);
  const [bm, be] = toDyadicShifted(b.x, b.sx);
  let minE = Infinity;
  if (am !== 0n && ae < minE) minE = ae;
  if (bm !== 0n && be < minE) minE = be;
  if (minE === Infinity) return 0;
  const ai = scaleDyadic(am, ae, minE);
  const bi = scaleDyadic(bm, be, minE);
  return ai < bi ? -1 : ai > bi ? 1 : 0;
}

function samePt(a: Pt, b: Pt): boolean {
  return a.y === b.y && cmpX(a, b) === 0;
}

function lexCmp(a: Pt, b: Pt): -1 | 0 | 1 {
  const cx = cmpX(a, b);
  if (cx !== 0) return cx;
  return a.y < b.y ? -1 : a.y > b.y ? 1 : 0;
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

// For collinear non-zero vectors (curr - prev) and (next - curr), a 180-degree
// foldback occurs iff their component signs oppose (equivalent to exact dot < 0).
function isCollinearFoldback(prev: Pt, curr: Pt, next: Pt): boolean {
  const sx1 = cmpX(curr, prev);
  const sx2 = cmpX(next, curr);
  const sy1 = curr.y > prev.y ? 1 : curr.y < prev.y ? -1 : 0;
  const sy2 = next.y > curr.y ? 1 : next.y < curr.y ? -1 : 0;
  return sx1 * sx2 < 0 || sy1 * sy2 < 0;
}

function makePt(pos: Position, amEast: number | null): Pt {
  const x = pos[0];
  return {
    x,
    y: pos[1],
    sx: amEast !== null && x <= amEast ? 360 : 0,
  };
}

function buildDeduplicatedRing(ring: Position[], amEast: number | null): Pt[] {
  const openLen = ring.length - 1;
  const pts: Pt[] = [];
  for (let i = 0; i < openLen; i++) {
    const p = makePt(ring[i], amEast);
    if (pts.length === 0 || !samePt(pts[pts.length - 1], p)) {
      pts.push(p);
    }
  }
  while (pts.length > 1 && samePt(pts[pts.length - 1], pts[0])) {
    pts.pop();
  }
  return pts;
}

// A closed polygonal cycle with constant strict turn sign is a simple convex
// polygon (turning number ±1) iff its lexicographic edge directions flip exactly twice.
function countLexTransitions(corners: Pt[]): number {
  const k = corners.length;
  let prevDir = lexCmp(corners[k - 1], corners[0]);
  let transitions = 0;
  for (let i = 0; i < k; i++) {
    const dir = lexCmp(corners[i], corners[(i + 1) % k]);
    if (dir !== prevDir) {
      transitions++;
      prevDir = dir;
    }
  }
  return transitions;
}

function isOuterRingConcave(dedup: Pt[]): boolean {
  const m = dedup.length;
  if (m < 3) {
    return false;
  }

  let sign: -1 | 0 | 1 = 0;
  let hasFoldback = false;
  const corners: Pt[] = [];

  for (let i = 0; i < m; i++) {
    const prev = dedup[(i + m - 1) % m];
    const curr = dedup[i];
    const next = dedup[(i + 1) % m];
    const turn = orient2dSign(prev, curr, next);
    if (turn === 0) {
      if (isCollinearFoldback(prev, curr, next)) {
        hasFoldback = true;
      }
      continue;
    }
    if (sign === 0) {
      sign = turn;
    } else if (turn !== sign) {
      return true;
    }
    corners.push(curr);
  }

  // Zero strict turns across the entire ring indicates a degenerate 1D collinear ring.
  if (sign === 0) {
    return false;
  }

  if (hasFoldback || corners.length < 3 || countLexTransitions(corners) !== 2) {
    return true;
  }

  return false;
}

function ringSignedAreaBigSign(pts: Pt[]): -1 | 0 | 1 {
  const m = pts.length;
  const xm = new Array<bigint>(m);
  const xe = new Array<number>(m);
  const ym = new Array<bigint>(m);
  const ye = new Array<number>(m);
  let minEx = Infinity;
  let minEy = Infinity;

  for (let i = 0; i < m; i++) {
    const [mx, ex] = toDyadicShifted(pts[i].x, pts[i].sx);
    const [my, ey] = floatToDyadic(pts[i].y);
    xm[i] = mx;
    xe[i] = ex;
    ym[i] = my;
    ye[i] = ey;
    if (mx !== 0n && ex < minEx) minEx = ex;
    if (my !== 0n && ey < minEy) minEy = ey;
  }

  if (minEx === Infinity || minEy === Infinity) {
    return 0;
  }

  const x0 = scaleDyadic(xm[0], xe[0], minEx);
  const y0 = scaleDyadic(ym[0], ye[0], minEy);
  let prevDx = scaleDyadic(xm[1], xe[1], minEx) - x0;
  let prevDy = scaleDyadic(ym[1], ye[1], minEy) - y0;
  let sum = 0n;

  for (let i = 2; i < m; i++) {
    const currDx = scaleDyadic(xm[i], xe[i], minEx) - x0;
    const currDy = scaleDyadic(ym[i], ye[i], minEy) - y0;
    sum += prevDx * currDy - prevDy * currDx;
    prevDx = currDx;
    prevDy = currDy;
  }

  return sum > 0n ? 1 : sum < 0n ? -1 : 0;
}

function ringSignedAreaSign(pts: Pt[]): -1 | 0 | 1 {
  const m = pts.length;
  if (m < 3) {
    return 0;
  }

  let allSafe = true;
  for (let i = 0; i < m; i++) {
    if (!isSafeFloatCoord(pts[i].x) || !isSafeFloatCoord(pts[i].y)) {
      allSafe = false;
      break;
    }
  }

  if (allSafe) {
    const p0 = pts[0];
    let sum = 0;
    let absBound = 0;
    for (let i = 1; i < m - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const ds1 = a.sx - p0.sx;
      const ds2 = b.sx - p0.sx;
      const ux = a.x - p0.x + ds1;
      const uy = a.y - p0.y;
      const vx = b.x - p0.x + ds2;
      const vy = b.y - p0.y;
      sum += ux * vy - uy * vx;
      const mux = Math.abs(p0.x) + Math.abs(a.x) + Math.abs(ds1);
      const muy = Math.abs(p0.y) + Math.abs(a.y);
      const mvx = Math.abs(p0.x) + Math.abs(b.x) + Math.abs(ds2);
      const mvy = Math.abs(p0.y) + Math.abs(b.y);
      absBound += mux * mvy + muy * mvx;
    }
    const errBound = (16 + 4 * m) * Number.EPSILON * absBound;
    if (
      Number.isFinite(sum) &&
      Number.isFinite(errBound) &&
      Math.abs(sum) > errBound
    ) {
      return sum > 0 ? 1 : -1;
    }
  }

  return ringSignedAreaBigSign(pts);
}

export { booleanConcave };
export default booleanConcave;
