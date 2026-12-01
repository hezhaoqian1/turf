import { Feature, Polygon } from "geojson";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import { point } from "@turf/helpers";

const F64_BUF = new ArrayBuffer(8);
const F64_VIEW = new DataView(F64_BUF);

type Dyadic = [bigint, number];

export interface ExactDyadic {
  num: bigint;
  exp: number;
}

export interface FloatArea2Estimate {
  signedArea2: number;
  errBound: number;
  reliable: boolean;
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

function scaleDyadic(m: bigint, e: number, minE: number): bigint {
  return m === 0n ? 0n : m << BigInt(e - minE);
}

function compareDyadic(a: Dyadic, b: Dyadic): -1 | 0 | 1 {
  const am = a[0];
  const bm = b[0];
  if (am === 0n) return bm === 0n ? 0 : bm > 0n ? -1 : 1;
  if (bm === 0n) return am > 0n ? 1 : -1;
  if (am < 0n && bm > 0n) return -1;
  if (am > 0n && bm < 0n) return 1;
  const diff = a[1] - b[1];
  const lhs = diff > 0 ? am << BigInt(diff) : am;
  const rhs = diff < 0 ? bm << BigInt(-diff) : bm;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

function midpointDyadic(a: number, b: number): Dyadic {
  const [am, ae] = floatToDyadic(a);
  const [bm, be] = floatToDyadic(b);
  if (am === 0n && bm === 0n) return [0n, 0];
  if (am === 0n) return [bm, be - 1];
  if (bm === 0n) return [am, ae - 1];
  const minE = ae < be ? ae : be;
  const sum = scaleDyadic(am, ae, minE) + scaleDyadic(bm, be, minE);
  return sum === 0n ? [0n, 0] : [sum, minE - 1];
}

function orient2dDyadicSign(
  p1: number[],
  p2: number[],
  qx: Dyadic,
  qy: Dyadic
): -1 | 0 | 1 {
  const [x1m, x1e] = floatToDyadic(p1[0]);
  const [x2m, x2e] = floatToDyadic(p2[0]);
  const [x3m, x3e] = qx;
  let minEx = Infinity;
  if (x1m !== 0n && x1e < minEx) minEx = x1e;
  if (x2m !== 0n && x2e < minEx) minEx = x2e;
  if (x3m !== 0n && x3e < minEx) minEx = x3e;
  if (minEx === Infinity) return 0;

  const [y1m, y1e] = floatToDyadic(p1[1]);
  const [y2m, y2e] = floatToDyadic(p2[1]);
  const [y3m, y3e] = qy;
  let minEy = Infinity;
  if (y1m !== 0n && y1e < minEy) minEy = y1e;
  if (y2m !== 0n && y2e < minEy) minEy = y2e;
  if (y3m !== 0n && y3e < minEy) minEy = y3e;
  if (minEy === Infinity) return 0;

  const ax = scaleDyadic(x1m, x1e, minEx);
  const bx = scaleDyadic(x2m, x2e, minEx);
  const cx = scaleDyadic(x3m, x3e, minEx);
  const ay = scaleDyadic(y1m, y1e, minEy);
  const by = scaleDyadic(y2m, y2e, minEy);
  const cy = scaleDyadic(y3m, y3e, minEy);

  const det = (bx - ax) * (cy - by) - (cx - bx) * (by - ay);
  return det > 0n ? 1 : det < 0n ? -1 : 0;
}

function orient2dBigSign(p1: number[], p2: number[], q: number[]): -1 | 0 | 1 {
  return orient2dDyadicSign(p1, p2, floatToDyadic(q[0]), floatToDyadic(q[1]));
}

/**
 * Returns the direction of the point q relative to the vector p1 -> p2.
 *
 * Implementation of geos::algorithm::CGAlgorithm::orientationIndex()
 * (same as geos::algorithm::CGAlgorithm::computeOrientation())
 *
 * @param {number[]} p1 - the origin point of the vector
 * @param {number[]} p2 - the final point of the vector
 * @param {number[]} q - the point to compute the direction to
 *
 * @returns {number} - 1 if q is ccw (left) from p1->p2,
 *    -1 if q is cw (right) from p1->p2,
 *     0 if q is colinear with p1->p2
 */
export function orientationIndex(p1: number[], p2: number[], q: number[]) {
  const x1 = p1[0];
  const y1 = p1[1];
  const x2 = p2[0];
  const y2 = p2[1];
  const x3 = q[0];
  const y3 = q[1];

  if (
    isSafeFloatCoord(x1) &&
    isSafeFloatCoord(y1) &&
    isSafeFloatCoord(x2) &&
    isSafeFloatCoord(y2) &&
    isSafeFloatCoord(x3) &&
    isSafeFloatCoord(y3)
  ) {
    const dx1 = x2 - x1;
    const dy1 = y2 - y1;
    const dx2 = x3 - x2;
    const dy2 = y3 - y2;
    const det = dx1 * dy2 - dx2 * dy1;
    const err =
      16 *
      Number.EPSILON *
      ((Math.abs(x1) + Math.abs(x2)) * (Math.abs(y2) + Math.abs(y3)) +
        (Math.abs(y1) + Math.abs(y2)) * (Math.abs(x2) + Math.abs(x3)));
    if (Math.abs(det) > err) {
      return det > 0 ? 1 : -1;
    }
  }

  return orient2dBigSign(p1, p2, q);
}

// Computes origin-shifted signed 2D area of an open vertex sequence (positive for CCW, negative for CW).
export function ringSignedArea(coords: number[][]): number {
  const n = coords.length;
  if (n < 3) return 0;
  const x0 = coords[0][0];
  const y0 = coords[0][1];
  let sum = 0;
  for (let i = 1; i < n - 1; i++) {
    const ax = coords[i][0] - x0;
    const ay = coords[i][1] - y0;
    const bx = coords[i + 1][0] - x0;
    const by = coords[i + 1][1] - y0;
    sum += ax * by - bx * ay;
  }
  return sum / 2;
}

// Computes origin-shifted float64 2x signed area and a conservative rounding error bound.
export function ringSignedArea2Float(coords: number[][]): FloatArea2Estimate {
  const n = coords.length;
  if (n < 3) {
    return { signedArea2: 0, errBound: 0, reliable: true };
  }

  for (let i = 0; i < n; i++) {
    if (!isSafeFloatCoord(coords[i][0]) || !isSafeFloatCoord(coords[i][1])) {
      return { signedArea2: 0, errBound: Infinity, reliable: false };
    }
  }

  const x0 = coords[0][0];
  const y0 = coords[0][1];
  const absX0 = Math.abs(x0);
  const absY0 = Math.abs(y0);
  let sum = 0;
  let errScale = 0;
  for (let i = 1; i < n - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const ax = a[0] - x0;
    const ay = a[1] - y0;
    const bx = b[0] - x0;
    const by = b[1] - y0;
    sum += ax * by - bx * ay;
    errScale +=
      (Math.abs(a[0]) + absX0) * (Math.abs(b[1]) + absY0) +
      (Math.abs(b[0]) + absX0) * (Math.abs(a[1]) + absY0);
  }
  const errBound = Math.max(16, 4 * n) * Number.EPSILON * errScale;
  const reliable = Number.isFinite(sum) && Number.isFinite(errBound);
  return { signedArea2: sum, errBound, reliable };
}

// Computes exact 2x signed area of an open vertex sequence as num * 2^exp.
export function ringSignedArea2Exact(coords: number[][]): ExactDyadic {
  const n = coords.length;
  if (n < 3) return { num: 0n, exp: 0 };

  const dxList = new Array<Dyadic>(n);
  const dyList = new Array<Dyadic>(n);
  let minEx = Infinity;
  let minEy = Infinity;
  for (let i = 0; i < n; i++) {
    const dx = floatToDyadic(coords[i][0]);
    const dy = floatToDyadic(coords[i][1]);
    dxList[i] = dx;
    dyList[i] = dy;
    if (dx[0] !== 0n && dx[1] < minEx) minEx = dx[1];
    if (dy[0] !== 0n && dy[1] < minEy) minEy = dy[1];
  }
  if (minEx === Infinity || minEy === Infinity) {
    return { num: 0n, exp: 0 };
  }

  const x0 = scaleDyadic(dxList[0][0], dxList[0][1], minEx);
  const y0 = scaleDyadic(dyList[0][0], dyList[0][1], minEy);
  let sum = 0n;
  for (let i = 1; i < n - 1; i++) {
    const ax = scaleDyadic(dxList[i][0], dxList[i][1], minEx) - x0;
    const ay = scaleDyadic(dyList[i][0], dyList[i][1], minEy) - y0;
    const bx = scaleDyadic(dxList[i + 1][0], dxList[i + 1][1], minEx) - x0;
    const by = scaleDyadic(dyList[i + 1][0], dyList[i + 1][1], minEy) - y0;
    sum += ax * by - bx * ay;
  }
  return sum === 0n ? { num: 0n, exp: 0 } : { num: sum, exp: minEx + minEy };
}

// Computes exact 2x unsigned area of an open vertex sequence as num * 2^exp (num >= 0n).
export function ringAbsArea2Exact(coords: number[][]): ExactDyadic {
  const signed = ringSignedArea2Exact(coords);
  return signed.num < 0n ? { num: -signed.num, exp: signed.exp } : signed;
}

// Compares two exact dyadic numbers a.num * 2^a.exp and b.num * 2^b.exp.
export function compareExactDyadic(a: ExactDyadic, b: ExactDyadic): -1 | 0 | 1 {
  return compareDyadic([a.num, a.exp], [b.num, b.exp]);
}

// Computes the exact sign of the signed 2D area of an open vertex sequence (1 = CCW, -1 = CW, 0 = zero area).
export function ringSignedAreaExactSign(coords: number[][]): -1 | 0 | 1 {
  const est = ringSignedArea2Float(coords);
  if (est.reliable && Math.abs(est.signedArea2) > est.errBound) {
    return est.signedArea2 > 0 ? 1 : -1;
  }
  const exact = ringSignedArea2Exact(coords);
  return exact.num > 0n ? 1 : exact.num < 0n ? -1 : 0;
}

// Classifies a point relative to a closed 2D ring: 1 = strictly inside, 0 = on boundary, -1 = strictly outside.
export function classifyPointInRingExact(
  pt: number[],
  ring: number[][]
): -1 | 0 | 1 {
  const len = ring.length;
  if (len < 4) return -1;
  const px = pt[0];
  const py = pt[1];
  let winding = 0;

  for (let i = 0; i < len - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const ax = a[0];
    const ay = a[1];
    const bx = b[0];
    const by = b[1];

    const minY = ay < by ? ay : by;
    const maxY = ay > by ? ay : by;
    if (py < minY || py > maxY) continue;

    const maxX = ax > bx ? ax : bx;
    if (px > maxX) continue;

    const minX = ax < bx ? ax : bx;
    if (px < minX) {
      if (ay <= py && by > py) {
        winding++;
      } else if (by <= py && ay > py) {
        winding--;
      }
      continue;
    }

    // Point is within the axis-aligned bounding box of segment [a, b].
    if (
      ax === bx ||
      ay === by ||
      (px === ax && py === ay) ||
      (px === bx && py === by)
    ) {
      return 0;
    }
    const o = orientationIndex(a, b, pt);
    if (o === 0) return 0;
    if (ay <= py && by > py) {
      if (o > 0) winding++;
    } else if (by <= py && ay > py) {
      if (o < 0) winding--;
    }
  }

  return winding !== 0 ? 1 : -1;
}

// Exact point-in-ring predicate using winding number and exact orientation tests.
export function pointInRingExact(
  pt: number[],
  ring: number[][],
  ignoreBoundary = false
): boolean {
  const cls = classifyPointInRingExact(pt, ring);
  return ignoreBoundary ? cls > 0 : cls >= 0;
}

// Classifies the exact dyadic midpoint of (p, q) relative to a closed 2D ring.
export function classifyMidpointInRingExact(
  p: number[],
  q: number[],
  ring: number[][]
): -1 | 0 | 1 {
  const len = ring.length;
  if (len < 4) return -1;
  const qx = midpointDyadic(p[0], q[0]);
  const qy = midpointDyadic(p[1], q[1]);
  let winding = 0;

  for (let i = 0; i < len - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const ayD = floatToDyadic(a[1]);
    const byD = floatToDyadic(b[1]);
    const cmpAy = compareDyadic(ayD, qy);
    const cmpBy = compareDyadic(byD, qy);

    if ((cmpAy > 0 && cmpBy > 0) || (cmpAy < 0 && cmpBy < 0)) continue;

    const axD = floatToDyadic(a[0]);
    const bxD = floatToDyadic(b[0]);
    const cmpAx = compareDyadic(axD, qx);
    const cmpBx = compareDyadic(bxD, qx);

    if (cmpAx < 0 && cmpBx < 0) continue;

    if (cmpAx > 0 && cmpBx > 0) {
      if (cmpAy <= 0 && cmpBy > 0) {
        winding++;
      } else if (cmpBy <= 0 && cmpAy > 0) {
        winding--;
      }
      continue;
    }

    if (a[0] === b[0] || a[1] === b[1]) {
      return 0;
    }
    const o = orient2dDyadicSign(a, b, qx, qy);
    if (o === 0) return 0;
    if (cmpAy <= 0 && cmpBy > 0) {
      if (o > 0) winding++;
    } else if (cmpBy <= 0 && cmpAy > 0) {
      if (o < 0) winding--;
    }
  }

  return winding !== 0 ? 1 : -1;
}

/**
 * Checks if two envelopes are equal.
 *
 * The function assumes that the arguments are envelopes, i.e.: Rectangular polygon
 *
 * @param {Feature<Polygon>} env1 - Envelope
 * @param {Feature<Polygon>} env2 - Envelope
 * @returns {boolean} - True if the envelopes are equal
 */
export function envelopeIsEqual(
  env1: Feature<Polygon>,
  env2: Feature<Polygon>
) {
  const envX1 = env1.geometry.coordinates[0].map((c) => c[0]),
    envY1 = env1.geometry.coordinates[0].map((c) => c[1]),
    envX2 = env2.geometry.coordinates[0].map((c) => c[0]),
    envY2 = env2.geometry.coordinates[0].map((c) => c[1]);

  return (
    Math.max.apply(null, envX1) === Math.max.apply(null, envX2) &&
    Math.max.apply(null, envY1) === Math.max.apply(null, envY2) &&
    Math.min.apply(null, envX1) === Math.min.apply(null, envX2) &&
    Math.min.apply(null, envY1) === Math.min.apply(null, envY2)
  );
}

/**
 * Check if a envelope is contained in other one.
 *
 * The function assumes that the arguments are envelopes, i.e.: Convex polygon
 * XXX: Envelopes are rectangular, checking if a point is inside a rectangule is something easy,
 * this could be further improved.
 *
 * @param {Feature<Polygon>} self - Envelope
 * @param {Feature<Polygon>} env - Envelope
 * @returns {boolean} - True if env is contained in self
 */
export function envelopeContains(
  self: Feature<Polygon>,
  env: Feature<Polygon>
) {
  return env.geometry.coordinates[0].every((c) =>
    booleanPointInPolygon(point(c), self)
  );
}

/**
 * Checks if two coordinates are equal.
 *
 * @param {number[]} coord1 - First coordinate
 * @param {number[]} coord2 - Second coordinate
 * @returns {boolean} - True if coordinates are equal
 */
export function coordinatesEqual(coord1: number[], coord2: number[]) {
  return coord1[0] === coord2[0] && coord1[1] === coord2[1];
}
