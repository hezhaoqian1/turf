import {
  Feature,
  FeatureCollection,
  GeoJsonProperties,
  Geometry,
  Point,
  Position,
} from "geojson";
import { convex } from "@turf/convex";
import { centroid } from "@turf/centroid";
import { AllGeoJSON, featureCollection, point } from "@turf/helpers";
import { getCoord } from "@turf/invariant";

type GeoJSONInput =
  | Feature<Geometry | null, unknown>
  | FeatureCollection<Geometry | null, unknown>
  | Geometry
  | null
  | undefined;

type Inspection = { hasValidCoord: boolean; needsSanitize: boolean };

// Higham floating-point rounding bound for float64 shoelace collinearity (~1.42e-14).
const COLLINEAR_EPS = 64 * Number.EPSILON;
// 106-bit double-double zero-area tolerance (far above ~1e-31 DD rounding, below 1-ULP strips).
const DD_ZERO_EPS = 1e-26;
// Veltkamp float64 splitting factor (2^27 + 1) for error-free double-double products.
const DD_SPLIT = 134217729;
// Operand magnitude limit below Number.MAX_VALUE / DD_SPLIT where twoProd stays error-free.
const DD_SAFE_MAX = 1e299;
// Safe unscaled span range where dx*dy*dx and Veltkamp products neither overflow nor hit subnormals.
const SCALE_MIN_SPAN = 2 ** -90;
const SCALE_MAX_SPAN = 2 ** 90;
// Power-of-two exponent bound keeping both 2^k and 2^-k normal finite IEEE-754 floats.
const SCALE_EXP_LIMIT = 1020;

type DD = [number, number];

function twoSum(a: number, b: number): DD {
  const s = a + b;
  const bb = s - a;
  return [s, a - (s - bb) + (b - bb)];
}

function twoDiff(a: number, b: number): DD {
  const s = a - b;
  const bb = s - a;
  return [s, a - (s - bb) - (b + bb)];
}

function twoProd(a: number, b: number): DD {
  const p = a * b;
  const ca = DD_SPLIT * a;
  const cb = DD_SPLIT * b;
  if (!Number.isFinite(p) || !Number.isFinite(ca) || !Number.isFinite(cb)) {
    return [p, 0];
  }
  const ah = ca - (ca - a);
  const al = a - ah;
  const bh = cb - (cb - b);
  const bl = b - bh;
  const e = ah * bh - p + ah * bl + al * bh + al * bl;
  return [p, Number.isFinite(e) ? e : 0];
}

function ddAdd(a: DD, b: DD): DD {
  const [s1, s2] = twoSum(a[0], b[0]);
  const [t1, t2] = twoSum(a[1], b[1]);
  const [vHi, vLo] = twoSum(s1, s2 + t1);
  return twoSum(vHi, vLo + t2);
}

function ddMul(a: DD, b: DD): DD {
  const [pHi, pLo] = twoProd(a[0], b[0]);
  return twoSum(pHi, pLo + (a[0] * b[1] + a[1] * b[0]));
}

function isValidPos(c: unknown): c is Position {
  return (
    Array.isArray(c) &&
    typeof c[0] === "number" &&
    typeof c[1] === "number" &&
    Number.isFinite(c[0]) &&
    Number.isFinite(c[1])
  );
}

// Compute overflow-safe vertex mean of a finite coordinate list.
function coordsMean(coords: Position[]): [number, number] {
  const n = coords.length;
  const x0 = coords[0][0];
  const y0 = coords[0][1];
  let dx = 0;
  let dy = 0;
  let overflow = false;
  for (let i = 0; i < n; i++) {
    dx += coords[i][0] - x0;
    dy += coords[i][1] - y0;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) overflow = true;
  }
  if (!overflow) {
    const mx = x0 + dx / n;
    const my = y0 + dy / n;
    if (Number.isFinite(mx) && Number.isFinite(my)) return [mx, my];
  }
  let hx = 0;
  let hy = 0;
  for (let i = 0; i < n; i++) {
    hx += (coords[i][0] * 0.5) / n;
    hy += (coords[i][1] * 0.5) / n;
  }
  const mx = hx * 2;
  const my = hy * 2;
  return [Number.isFinite(mx) ? mx : x0, Number.isFinite(my) ? my : y0];
}

// Compute overflow-safe vertex average of a ring (excluding duplicate closing vertex).
function ringMean(ring: Position[]): [number, number] | null {
  if (!Array.isArray(ring) || ring.length < 3) return null;
  const last = ring.length - 1;
  if (!isValidPos(ring[0]) || !isValidPos(ring[last])) return null;
  const isClosed = ring[0][0] === ring[last][0] && ring[0][1] === ring[last][1];
  const n = isClosed ? last : ring.length;
  if (n < 3) return null;
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let dx = 0;
  let dy = 0;
  let overflow = false;
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    if (!isValidPos(p)) return null;
    dx += p[0] - x0;
    dy += p[1] - y0;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) overflow = true;
  }
  if (!overflow) {
    const mx = x0 + dx / n;
    const my = y0 + dy / n;
    if (Number.isFinite(mx) && Number.isFinite(my)) return [mx, my];
  }
  let hx = 0;
  let hy = 0;
  for (let i = 0; i < n; i++) {
    hx += (ring[i][0] * 0.5) / n;
    hy += (ring[i][1] * 0.5) / n;
  }
  const mx = hx * 2;
  const my = hy * 2;
  return [Number.isFinite(mx) ? mx : x0, Number.isFinite(my) ? my : y0];
}

function scaleExpForSpan(maxSpan: number): number {
  if (
    maxSpan === 0 ||
    (maxSpan >= SCALE_MIN_SPAN && maxSpan <= SCALE_MAX_SPAN)
  ) {
    return 0;
  }
  if (!Number.isFinite(maxSpan)) return -SCALE_EXP_LIMIT;
  const k = -Math.floor(Math.log2(maxSpan));
  if (k > SCALE_EXP_LIMIT) return SCALE_EXP_LIMIT;
  if (k < -SCALE_EXP_LIMIT) return -SCALE_EXP_LIMIT;
  return k;
}

// Exact power-of-two scaled difference (a - b) * 2^k with zero IEEE-754 rounding error.
function scaleDiff(a: number, b: number, k: number, s: number): DD {
  if (k === 0) return twoDiff(a, b);
  if (k < 0) return twoDiff(a * s, b * s);
  const d = twoDiff(a, b);
  return [d[0] * s, d[1] * s];
}

// Exact IEEE-754 ulp(x) * 2^k without intermediate overflow or underflow.
function scaledUlp(x: number, k: number): number {
  const ax = Math.abs(x);
  if (ax === 0) return 0;
  const rawExp = Math.max(Math.floor(Math.log2(ax)) - 52, -1074) + k;
  if (rawExp < -1074) return 0;
  if (rawExp > 1023) return Number.MAX_VALUE;
  return Math.pow(2, rawExp);
}

function halfSumDD(a: DD, b: DD): DD {
  const s = ddAdd(a, b);
  return [s[0] * 0.5, s[1] * 0.5];
}

// Checks whether every vertex lies within +-0.5 ULP float64 quantization of a single slanted line.
function isQuantizedCollinear(
  ring: Position[],
  edgeCount: number,
  kx: number,
  ky: number,
  sx: number,
  sy: number
): boolean {
  let minX = ring[0][0];
  let maxX = minX;
  let minY = ring[0][1];
  let maxY = minY;
  for (let i = 1; i < edgeCount; i++) {
    const [x, y] = ring[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const spanX = Math.abs(scaleDiff(maxX, minX, kx, sx)[0]);
  const spanY = Math.abs(scaleDiff(maxY, minY, ky, sy)[0]);
  if (spanX === 0 || spanY === 0) return true;

  // Use canonical midpoint anchors at the major-axis extrema so the check is winding- and rotation-invariant.
  const useX = spanX >= spanY;
  const [maj, min] = useX ? [0, 1] : [1, 0];
  const [ku, su, kv, sv] = useX ? [kx, sx, ky, sy] : [ky, sy, kx, sx];
  const [uA, uB] = useX ? [minX, maxX] : [minY, maxY];
  let aLo = Number.POSITIVE_INFINITY;
  let aHi = Number.NEGATIVE_INFINITY;
  let bLo = Number.POSITIVE_INFINITY;
  let bHi = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < edgeCount; i++) {
    const u = ring[i][maj];
    const v = ring[i][min];
    if (u === uA) {
      if (v < aLo) aLo = v;
      if (v > aHi) aHi = v;
    }
    if (u === uB) {
      if (v < bLo) bLo = v;
      if (v > bHi) bHi = v;
    }
  }

  const duAB = scaleDiff(uB, uA, ku, su);
  const dvAB = halfSumDD(
    scaleDiff(bLo, aLo, kv, sv),
    scaleDiff(bHi, aHi, kv, sv)
  );
  const aduAB = Math.abs(duAB[0]);
  const advAB = Math.abs(dvAB[0]);
  if (aduAB === 0 || advAB === 0) return false;

  const ulpAu = scaledUlp(uA, ku);
  const ulpAv = Math.max(scaledUlp(aLo, kv), scaledUlp(aHi, kv));
  const ulpBu = scaledUlp(uB, ku);
  const ulpBv = Math.max(scaledUlp(bLo, kv), scaledUlp(bHi, kv));
  const errA =
    0.5 * (ulpAu * advAB + (ulpAv - scaleDiff(aHi, aLo, kv, sv)[0]) * aduAB);
  const errB =
    0.5 * (ulpBu * advAB + (ulpBv - scaleDiff(bHi, bLo, kv, sv)[0]) * aduAB);
  if (errA < 0 || errB < 0) return false;

  for (let i = 0; i < edgeCount; i++) {
    const p = ring[i];
    const duAP = scaleDiff(p[maj], uA, ku, su);
    const dvAP =
      aLo === aHi
        ? scaleDiff(p[min], aLo, kv, sv)
        : halfSumDD(
            scaleDiff(p[min], aLo, kv, sv),
            scaleDiff(p[min], aHi, kv, sv)
          );
    const prod1 = ddMul(duAP, dvAB);
    const prod2 = ddMul(dvAP, duAB);
    const cross = ddAdd(prod1, [-prod2[0], -prod2[1]]);
    const absCross = Math.abs(cross[0] + cross[1]);
    if (absCross === 0) continue;
    let t = duAP[0] / duAB[0];
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const errP =
      0.5 * (scaledUlp(p[maj], ku) * advAB + scaledUlp(p[min], kv) * aduAB);
    if (absCross >= errP + (1 - t) * errA + t * errB) return false;
  }
  return true;
}

function isCollinearRing(
  ring: Position[],
  edgeCount: number,
  twoArea: number,
  absAreaSum: number,
  diagQuantErr: number,
  areaEps: number,
  kx: number,
  ky: number,
  sx: number,
  sy: number
): boolean {
  const absArea = Math.abs(twoArea);
  if (!(absArea > absAreaSum * areaEps)) return true;
  if (diagQuantErr === 0 || absArea > diagQuantErr) return false;
  return isQuantizedCollinear(ring, edgeCount, kx, ky, sx, sy);
}

// Computes compensated double-double (2*area, 6*Mx, 6*My) of a single ring translated
// by (tx, ty) and power-of-two scaled by (2^kx, 2^ky) so moments never overflow or underflow.
function ringMomentsDD(
  ring: Position[],
  tx: number,
  ty: number,
  kx: number,
  ky: number,
  sx: number,
  sy: number
): {
  twoArea: DD;
  sixMx: DD;
  sixMy: DD;
  absAreaSum: number;
  diagQuantErr: number;
  edgeCount: number;
  ddExact: boolean;
} {
  if (!Array.isArray(ring) || ring.length < 3) {
    return {
      twoArea: [0, 0],
      sixMx: [0, 0],
      sixMy: [0, 0],
      absAreaSum: 0,
      diagQuantErr: 0,
      edgeCount: 0,
      ddExact: true,
    };
  }
  const last = ring.length - 1;
  if (!isValidPos(ring[0]) || !isValidPos(ring[last])) {
    return {
      twoArea: [0, 0],
      sixMx: [0, 0],
      sixMy: [0, 0],
      absAreaSum: 0,
      diagQuantErr: 0,
      edgeCount: 0,
      ddExact: true,
    };
  }
  const isClosed = ring[0][0] === ring[last][0] && ring[0][1] === ring[last][1];
  const edgeCount = isClosed ? last : ring.length;
  if (edgeCount < 3) {
    return {
      twoArea: [0, 0],
      sixMx: [0, 0],
      sixMy: [0, 0],
      absAreaSum: 0,
      diagQuantErr: 0,
      edgeCount: 0,
      ddExact: true,
    };
  }

  let twoArea: DD = [0, 0];
  let sixMx: DD = [0, 0];
  let sixMy: DD = [0, 0];
  let absAreaSum = 0;
  let diagQuantErr = 0;
  let ddExact = true;

  for (let i = 0; i < edgeCount; i++) {
    const pi = ring[i];
    const pj = ring[i + 1 === edgeCount ? 0 : i + 1];
    if (!isValidPos(pi) || !isValidPos(pj)) {
      return {
        twoArea: [0, 0],
        sixMx: [0, 0],
        sixMy: [0, 0],
        absAreaSum: 0,
        diagQuantErr: 0,
        edgeCount: 0,
        ddExact: true,
      };
    }
    const xi = scaleDiff(pi[0], tx, kx, sx);
    const yi = scaleDiff(pi[1], ty, ky, sy);
    const xj = scaleDiff(pj[0], tx, kx, sx);
    const yj = scaleDiff(pj[1], ty, ky, sy);
    const p1 = ddMul(xi, yj);
    const p2 = ddMul(xj, yi);
    const a = ddAdd(p1, [-p2[0], -p2[1]]);
    if (
      Math.abs(xi[0]) > DD_SAFE_MAX ||
      Math.abs(yi[0]) > DD_SAFE_MAX ||
      Math.abs(xj[0]) > DD_SAFE_MAX ||
      Math.abs(yj[0]) > DD_SAFE_MAX ||
      Math.abs(p1[0]) > DD_SAFE_MAX ||
      Math.abs(p2[0]) > DD_SAFE_MAX ||
      Math.abs(a[0]) > DD_SAFE_MAX
    ) {
      ddExact = false;
    }
    twoArea = ddAdd(twoArea, a);
    absAreaSum += Math.abs(xi[0] * yj[0]) + Math.abs(xj[0] * yi[0]);
    if (pi[0] !== pj[0] && pi[1] !== pj[1]) {
      const absDx = Math.abs(scaleDiff(pj[0], pi[0], kx, sx)[0]);
      const absDy = Math.abs(scaleDiff(pj[1], pi[1], ky, sy)[0]);
      const ux = Math.max(scaledUlp(pi[0], kx), scaledUlp(pj[0], kx));
      const uy = Math.max(scaledUlp(pi[1], ky), scaledUlp(pj[1], ky));
      diagQuantErr += 0.5 * (ux * absDy + uy * absDx);
    }
    sixMx = ddAdd(sixMx, ddMul(ddAdd(xi, xj), a));
    sixMy = ddAdd(sixMy, ddMul(ddAdd(yi, yj), a));
  }

  return {
    twoArea,
    sixMx,
    sixMy,
    absAreaSum,
    diagQuantErr,
    edgeCount,
    ddExact,
  };
}

// Computes winding-invariant scaled net moments and exact centroid of a single polygon
// (outer ring + optional holes) with power-of-two scaling to eliminate overflow/underflow.
function polygonCentroid(
  rings: Position[][],
  tx: number,
  ty: number
): {
  valid: boolean;
  twoAreaScaled: number;
  areaExp: number;
  cx: number;
  cy: number;
} {
  if (!Array.isArray(rings) || rings.length === 0) {
    return { valid: false, twoAreaScaled: 0, areaExp: 0, cx: 0, cy: 0 };
  }

  let maxSpanX = 0;
  let maxSpanY = 0;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    if (!Array.isArray(ring) || ring.length < 3) continue;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      if (!isValidPos(p)) break;
      const dx = Math.abs(p[0] - tx);
      const dy = Math.abs(p[1] - ty);
      if (dx > maxSpanX) maxSpanX = dx;
      if (dy > maxSpanY) maxSpanY = dy;
    }
  }

  const kx = scaleExpForSpan(maxSpanX);
  const ky = scaleExpForSpan(maxSpanY);
  const sx = kx === 0 ? 1 : Math.pow(2, kx);
  const sy = ky === 0 ? 1 : Math.pow(2, ky);

  const outer = ringMomentsDD(rings[0], tx, ty, kx, ky, sx, sy);
  const outerTwoAreaVal = outer.twoArea[0] + outer.twoArea[1];
  const outerAreaEps = outer.ddExact ? DD_ZERO_EPS : COLLINEAR_EPS;
  if (
    outer.edgeCount < 3 ||
    isCollinearRing(
      rings[0],
      outer.edgeCount,
      outerTwoAreaVal,
      outer.absAreaSum,
      outer.diagQuantErr,
      outerAreaEps,
      kx,
      ky,
      sx,
      sy
    )
  ) {
    return { valid: false, twoAreaScaled: 0, areaExp: 0, cx: 0, cy: 0 };
  }

  const outerSign =
    outer.twoArea[0] < 0 || (outer.twoArea[0] === 0 && outer.twoArea[1] < 0)
      ? -1
      : 1;
  let netTwoArea: DD = [
    outerSign * outer.twoArea[0],
    outerSign * outer.twoArea[1],
  ];
  let netSixMx: DD = [outerSign * outer.sixMx[0], outerSign * outer.sixMx[1]];
  let netSixMy: DD = [outerSign * outer.sixMy[0], outerSign * outer.sixMy[1]];
  let absAreaSum = Math.max(netTwoArea[0] + netTwoArea[1], outer.absAreaSum);
  let maxHoleDiagQuantErr = 0;
  let validHoleCount = 0;
  let ddExact = outer.ddExact;

  for (let r = 1; r < rings.length; r++) {
    const holeRing = rings[r];
    const mean = ringMean(holeRing);
    if (!mean) continue;
    const [htx, hty] = mean;
    const hole = ringMomentsDD(holeRing, htx, hty, kx, ky, sx, sy);
    const holeTwoAreaVal = hole.twoArea[0] + hole.twoArea[1];
    const holeAreaEps = hole.ddExact ? DD_ZERO_EPS : COLLINEAR_EPS;
    if (
      hole.edgeCount < 3 ||
      isCollinearRing(
        holeRing,
        hole.edgeCount,
        holeTwoAreaVal,
        hole.absAreaSum,
        hole.diagQuantErr,
        holeAreaEps,
        kx,
        ky,
        sx,
        sy
      )
    ) {
      continue;
    }
    const dtx = scaleDiff(htx, tx, kx, sx);
    const dty = scaleDiff(hty, ty, ky, sy);
    if (
      !hole.ddExact ||
      Math.abs(dtx[0]) > DD_SAFE_MAX ||
      Math.abs(dty[0]) > DD_SAFE_MAX ||
      Math.abs(holeTwoAreaVal) > DD_SAFE_MAX / 3
    ) {
      ddExact = false;
    }
    const holeSign =
      hole.twoArea[0] < 0 || (hole.twoArea[0] === 0 && hole.twoArea[1] < 0)
        ? -1
        : 1;
    const threeArea = ddMul([3, 0], hole.twoArea);
    const holeSixMxRel = ddAdd(hole.sixMx, ddMul(threeArea, dtx));
    const holeSixMyRel = ddAdd(hole.sixMy, ddMul(threeArea, dty));
    absAreaSum += hole.absAreaSum;
    if (hole.diagQuantErr > maxHoleDiagQuantErr) {
      maxHoleDiagQuantErr = hole.diagQuantErr;
    }
    validHoleCount++;
    netTwoArea = ddAdd(netTwoArea, [
      -holeSign * hole.twoArea[0],
      -holeSign * hole.twoArea[1],
    ]);
    netSixMx = ddAdd(netSixMx, [
      -holeSign * holeSixMxRel[0],
      -holeSign * holeSixMxRel[1],
    ]);
    netSixMy = ddAdd(netSixMy, [
      -holeSign * holeSixMyRel[0],
      -holeSign * holeSixMyRel[1],
    ]);
  }

  const netTwoAreaVal = netTwoArea[0] + netTwoArea[1];
  const netEps = ddExact ? DD_ZERO_EPS : COLLINEAR_EPS;
  const netDiagQuantErr =
    validHoleCount > 0 ? Math.max(outer.diagQuantErr, maxHoleDiagQuantErr) : 0;
  if (!(
    netTwoAreaVal > absAreaSum * netEps && netTwoAreaVal > netDiagQuantErr
  )) {
    return { valid: false, twoAreaScaled: 0, areaExp: 0, cx: 0, cy: 0 };
  }

  const invThreeArea = 1 / (3 * netTwoAreaVal);
  const invSx = kx === 0 ? 1 : Math.pow(2, -kx);
  const invSy = ky === 0 ? 1 : Math.pow(2, -ky);
  const cx = tx + (netSixMx[0] + netSixMx[1]) * invThreeArea * invSx;
  const cy = ty + (netSixMy[0] + netSixMy[1]) * invThreeArea * invSy;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
    return { valid: false, twoAreaScaled: 0, areaExp: 0, cx: 0, cy: 0 };
  }

  return {
    valid: true,
    twoAreaScaled: netTwoAreaVal,
    areaExp: -(kx + ky),
    cx,
    cy,
  };
}

function scanCoordTree(
  node: unknown,
  depth: number,
  isRing: boolean,
  state: Inspection,
  out?: Position[]
): void {
  if (depth === 0) {
    if (Array.isArray(node)) {
      for (let k = 0; k < node.length; k++) {
        if (typeof node[k] === "number" && !Number.isFinite(node[k])) {
          throw new Error("coordinates must contain finite numbers");
        }
      }
    }
    if (isValidPos(node)) {
      state.hasValidCoord = true;
      if (out) out.push(node);
    } else {
      state.needsSanitize = true;
    }
    return;
  }
  if (!Array.isArray(node)) {
    state.needsSanitize = true;
    return;
  }
  let end = node.length;
  if (depth === 1 && isRing) {
    if (end === 1) state.needsSanitize = true;
    else if (out && end > 1) {
      const first = node[0];
      const last = node[end - 1];
      if (
        isValidPos(first) &&
        isValidPos(last) &&
        first[0] === last[0] &&
        first[1] === last[1]
      ) {
        end--;
      }
    }
  }
  for (let i = 0; i < end; i++) {
    scanCoordTree(node[i], depth - 1, isRing, state, out);
  }
}

// Single-pass scan validating geometry types, non-emptiness, and slow-path need;
// when `out` is provided, reuses the same walk to collect valid 2D coordinates.
function scanGeoJSON(
  node: GeoJSONInput,
  state: Inspection,
  out?: Position[]
): void {
  if (!node) return;
  if (node.type === "FeatureCollection" || node.type === "GeometryCollection") {
    const items =
      node.type === "FeatureCollection" ? node.features : node.geometries;
    if (!Array.isArray(items)) {
      state.needsSanitize = true;
      return;
    }
    for (const item of items) {
      if (!item) state.needsSanitize = true;
      else scanGeoJSON(item, state, out);
    }
    return;
  }
  if (node.type === "Feature") {
    if (node.geometry) scanGeoJSON(node.geometry, state, out);
    return;
  }
  if (node.type === "Point") {
    scanCoordTree(node.coordinates, 0, false, state, out);
  } else if (node.type === "MultiPoint" || node.type === "LineString") {
    scanCoordTree(node.coordinates, 1, false, state, out);
  } else if (node.type === "MultiLineString") {
    scanCoordTree(node.coordinates, 2, false, state, out);
  } else if (node.type === "Polygon") {
    scanCoordTree(node.coordinates, 2, true, state, out);
  } else if (node.type === "MultiPolygon") {
    scanCoordTree(node.coordinates, 3, true, state, out);
  } else {
    throw new Error("Unknown Geometry Type");
  }
}

function tryHullCenter<P extends GeoJsonProperties>(
  input: AllGeoJSON,
  properties?: P
): Feature<Point, P> | null {
  try {
    const hull = convex(input);
    if (!hull) return null;
    const res = centerOfMass(hull, { properties });
    const [cx, cy] = res.geometry.coordinates;
    return Number.isFinite(cx) && Number.isFinite(cy) ? res : null;
  } catch {
    return null;
  }
}

function fallbackCenter<P extends GeoJsonProperties>(
  input: AllGeoJSON,
  needsSanitize: boolean,
  useHull: boolean,
  properties?: P
): Feature<Point, P> {
  if (!needsSanitize) {
    if (useHull) {
      const hullCenter = tryHullCenter(input, properties);
      if (hullCenter) return hullCenter;
    }
    const c = centroid(input, { properties });
    const [cx, cy] = c.geometry.coordinates;
    if (Number.isFinite(cx) && Number.isFinite(cy)) return c;
    const coords: Position[] = [];
    scanGeoJSON(input, { hasValidCoord: false, needsSanitize: false }, coords);
    return point(coordsMean(coords), properties);
  }
  const coords: Position[] = [];
  scanGeoJSON(input, { hasValidCoord: false, needsSanitize: false }, coords);
  if (useHull && coords.length >= 3) {
    const hullCenter = tryHullCenter(
      featureCollection(coords.map((c) => point(c))),
      properties
    );
    if (hullCenter) return hullCenter;
  }
  let x = 0;
  let y = 0;
  for (const [cx, cy] of coords) {
    x += cx;
    y += cy;
  }
  const mx = x / coords.length;
  const my = y / coords.length;
  if (Number.isFinite(mx) && Number.isFinite(my)) {
    return point([mx, my], properties);
  }
  return point(coordsMean(coords), properties);
}

/**
 * Takes any {@link Feature} or a {@link FeatureCollection} and returns its [center of mass](https://en.wikipedia.org/wiki/Center_of_mass) using this formula: [Centroid of Polygon](https://en.wikipedia.org/wiki/Centroid#Centroid_of_polygon).
 *
 * @function
 * @param {GeoJSON} geojson GeoJSON to be centered
 * @param {Object} [options={}] Optional Parameters
 * @param {Object} [options.properties={}] Translate Properties to Feature
 * @returns {Feature<Point>} the center of mass
 * @example
 * var polygon = turf.polygon([[[-81, 41], [-88, 36], [-84, 31], [-80, 33], [-77, 39], [-81, 41]]]);
 *
 * var center = turf.centerOfMass(polygon);
 *
 * //addToMap
 * var addToMap = [polygon, center]
 */
function centerOfMass<P extends GeoJsonProperties = GeoJsonProperties>(
  geojson:
    | Feature<Geometry | null, unknown>
    | FeatureCollection<Geometry | null, unknown>
    | Geometry,
  options: {
    properties?: P;
  } = {}
): Feature<Point, P> {
  if (!geojson) {
    throw new Error("geojson is required");
  }

  const target = geojson.type === "Feature" ? geojson.geometry : geojson;
  if (!target) {
    throw new Error("geojson must contain a valid geometry");
  }

  const info: Inspection = { hasValidCoord: false, needsSanitize: false };
  scanGeoJSON(target, info);
  if (!info.hasValidCoord) {
    throw new Error("geojson must contain at least one coordinate");
  }

  const input = geojson as AllGeoJSON;
  const props = options.properties;
  if (target.type === "FeatureCollection") {
    return fallbackCenter(input, info.needsSanitize, true, props);
  }

  switch (target.type) {
    case "Point":
      return point(getCoord(target), props);

    case "Polygon": {
      const rings = target.coordinates;
      const centre = fallbackCenter(input, info.needsSanitize, false, props);
      const [tx, ty] = centre.geometry.coordinates;
      const [ptx, pty] = ringMean(rings[0]) ?? [tx, ty];
      const res = polygonCentroid(rings, ptx, pty);
      return res.valid ? point([res.cx, res.cy], props) : centre;
    }

    case "MultiPolygon": {
      const polys = target.coordinates;
      const centre = fallbackCenter(input, info.needsSanitize, false, props);

      const members: Array<{
        mantissa: number;
        totalExp: number;
        cx: number;
        cy: number;
      }> = [];
      let maxTotalExp = Number.NEGATIVE_INFINITY;
      let maxExpIdx = 0;

      for (let p = 0; p < polys.length; p++) {
        const poly = polys[p];
        if (!Array.isArray(poly) || !Array.isArray(poly[0])) {
          continue;
        }
        const memberOrigin = ringMean(poly[0]);
        if (!memberOrigin) continue;
        // Local neutralization per member polygon avoids cancellation for small distant islands
        const [ltx, lty] = memberOrigin;
        const res = polygonCentroid(poly, ltx, lty);
        if (!res.valid) continue;
        const areaLog2 = Math.floor(Math.log2(res.twoAreaScaled));
        const mantissa =
          areaLog2 < -1022
            ? res.twoAreaScaled *
              Math.pow(2, 54) *
              Math.pow(2, -(areaLog2 + 54))
            : res.twoAreaScaled * Math.pow(2, -areaLog2);
        const totalExp = res.areaExp + areaLog2;
        if (
          totalExp > maxTotalExp ||
          (totalExp === maxTotalExp && mantissa > members[maxExpIdx].mantissa)
        ) {
          maxTotalExp = totalExp;
          maxExpIdx = members.length;
        }
        members.push({ mantissa, totalExp, cx: res.cx, cy: res.cy });
      }

      if (members.length === 0) return centre;
      if (members.length === 1) {
        return point([members[0].cx, members[0].cy], props);
      }

      let totalWeight = 0;
      const weights = new Array<number>(members.length);
      for (let i = 0; i < members.length; i++) {
        const expDiff = members[i].totalExp - maxTotalExp;
        const w =
          expDiff < -1075 ? 0 : members[i].mantissa * Math.pow(2, expDiff);
        weights[i] = w;
        totalWeight += w;
      }

      if (!(totalWeight > 0) || !Number.isFinite(totalWeight)) return centre;

      const refX = members[maxExpIdx].cx;
      const refY = members[maxExpIdx].cy;
      let weightedDx = 0;
      let weightedDy = 0;
      let directX = 0;
      let directY = 0;
      for (let i = 0; i < members.length; i++) {
        const frac = weights[i] / totalWeight;
        if (frac === 0) continue;
        const dx = members[i].cx - refX;
        const dy = members[i].cy - refY;
        weightedDx += Number.isFinite(dx)
          ? frac * dx
          : frac * members[i].cx - frac * refX;
        weightedDy += Number.isFinite(dy)
          ? frac * dy
          : frac * members[i].cy - frac * refY;
        directX += frac * members[i].cx;
        directY += frac * members[i].cy;
      }

      const shiftedX = refX + weightedDx;
      const shiftedY = refY + weightedDy;
      const cx = Number.isFinite(shiftedX) ? shiftedX : directX;
      const cy = Number.isFinite(shiftedY) ? shiftedY : directY;
      return Number.isFinite(cx) && Number.isFinite(cy)
        ? point([cx, cy], props)
        : centre;
    }

    default:
      return fallbackCenter(input, info.needsSanitize, true, props);
  }
}

export { centerOfMass };
export default centerOfMass;
