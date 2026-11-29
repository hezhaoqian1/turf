import type { Feature, Geometry, Position } from "geojson";

const GEOMETRY_COLLECTION_ENTRY_ALLOWED_TYPES = new Set([
  "Point",
  "LineString",
  "MultiLineString",
  "MultiPoint",
  "Polygon",
  "MultiPolygon",
]);

const SPLITTER = 134217729;
const F64_BUF = new ArrayBuffer(8);
const F64_VIEW = new DataView(F64_BUF);

type Dyadic = [bigint, number];
type DyadicPoint = {
  mxNum: bigint;
  mxExp: number;
  myNum: bigint;
  myExp: number;
  mxLo: number;
  mxHi: number;
  myLo: number;
  myHi: number;
};
type PointLocation = "interior" | "boundary" | "exterior";
type SegmentHit =
  | { kind: "none" }
  | { kind: "overlap" }
  | { kind: "cross" }
  | {
      kind: "touch";
      x: number;
      y: number;
      aInterior: boolean;
      bInterior: boolean;
    };

function isSafeFloatCoord(x: number): boolean {
  const ax = Math.abs(x);
  return ax === 0 || (ax >= 1e-120 && ax <= 1e120);
}

function growExp(e: number[], b: number): number[] {
  if (b === 0) return e;
  const out: number[] = [];
  let q = b;
  for (let i = 0; i < e.length; i++) {
    const a = e[i];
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

// Exact-sign Shewchuk evaluation of (b - a) x (d - c) for safe-range float64 coordinates.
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
  ) {
    return det;
  }
  let e = addProd([], b[0], d[1], 1);
  e = addProd(e, b[0], c[1], -1);
  e = addProd(e, a[0], d[1], -1);
  e = addProd(e, a[0], c[1], 1);
  e = addProd(e, b[1], d[0], -1);
  e = addProd(e, b[1], c[0], 1);
  e = addProd(e, a[1], d[0], 1);
  e = addProd(e, a[1], c[0], -1);
  return e.length > 0 ? e[e.length - 1] : 0;
}

function orient2dSign(a: Position, b: Position, c: Position): -1 | 0 | 1 {
  const v = det2Exact(a, b, a, c);
  return v > 0 ? 1 : v < 0 ? -1 : 0;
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

function align3(v0: number, v1: number, v2: number): [bigint, bigint, bigint] {
  const [m0, e0] = floatToDyadic(v0);
  const [m1, e1] = floatToDyadic(v1);
  const [m2, e2] = floatToDyadic(v2);
  let minE = Infinity;
  if (m0 !== 0n && e0 < minE) minE = e0;
  if (m1 !== 0n && e1 < minE) minE = e1;
  if (m2 !== 0n && e2 < minE) minE = e2;
  if (minE === Infinity) return [0n, 0n, 0n];
  return [
    scaleDyadic(m0, e0, minE),
    scaleDyadic(m1, e1, minE),
    scaleDyadic(m2, e2, minE),
  ];
}

function orient2dBigSign(a: Position, b: Position, c: Position): -1 | 0 | 1 {
  const [ax, bx, cx] = align3(a[0], b[0], c[0]);
  const [ay, by, cy] = align3(a[1], b[1], c[1]);
  const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  return det > 0n ? 1 : det < 0n ? -1 : 0;
}

// Exact IEEE-754 sign of (b - a) x (c - a) across the full finite float64 domain.
function orient2dExact(a: Position, b: Position, c: Position): -1 | 0 | 1 {
  if (
    isSafeFloatCoord(a[0]) &&
    isSafeFloatCoord(a[1]) &&
    isSafeFloatCoord(b[0]) &&
    isSafeFloatCoord(b[1]) &&
    isSafeFloatCoord(c[0]) &&
    isSafeFloatCoord(c[1])
  ) {
    return orient2dSign(a, b, c);
  }
  return orient2dBigSign(a, b, c);
}

// Returns exact (a + b) / 2 in float64 via Knuth TwoSum when zero rounding occurs.
function exactMidFloat(a: number, b: number): number | null {
  const sum = a + b;
  if (!Number.isFinite(sum)) return null;
  const bv = sum - a;
  if (a - (sum - bv) + (b - bv) !== 0) return null;
  const mid = sum * 0.5;
  return mid * 2 === sum && isSafeFloatCoord(mid) ? mid : null;
}

// Guaranteed float64 enclosure around exact (a + b) / 2.
function boundMidpoint(a: number, b: number): [number, number] {
  if (a === b) return [a, a];
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  const v = 0.5 * a + 0.5 * b;
  if (!Number.isFinite(v)) return [lo, hi];
  const pad = 16 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)) + 1e-300;
  const vLo = v - pad;
  const vHi = v + pad;
  return [vLo > lo ? vLo : lo, vHi < hi ? vHi : hi];
}

function makeDyadicMidpoint(p: Position, q: Position): DyadicPoint {
  const [pxm, pxe] = floatToDyadic(p[0]);
  const [qxm, qxe] = floatToDyadic(q[0]);
  const ex =
    pxm === 0n ? (qxm === 0n ? 0 : qxe) : qxm === 0n || pxe <= qxe ? pxe : qxe;
  const [pym, pye] = floatToDyadic(p[1]);
  const [qym, qye] = floatToDyadic(q[1]);
  const ey =
    pym === 0n ? (qym === 0n ? 0 : qye) : qym === 0n || pye <= qye ? pye : qye;
  const [mxLo, mxHi] = boundMidpoint(p[0], q[0]);
  const [myLo, myHi] = boundMidpoint(p[1], q[1]);
  return {
    mxNum: scaleDyadic(pxm, pxe, ex) + scaleDyadic(qxm, qxe, ex),
    mxExp: ex - 1,
    myNum: scaleDyadic(pym, pye, ey) + scaleDyadic(qym, qye, ey),
    myExp: ey - 1,
    mxLo,
    mxHi,
    myLo,
    myHi,
  };
}

function isValidPosition(pos: unknown): pos is Position {
  if (!Array.isArray(pos) || pos.length < 2) return false;
  for (let i = 0; i < pos.length; i++) {
    const v = pos[i];
    if (typeof v !== "number" || !Number.isFinite(v)) return false;
  }
  return true;
}

function isValidLineStringCoords(coords: unknown): boolean {
  if (!Array.isArray(coords) || coords.length < 2) return false;
  if (!isValidPosition(coords[0])) return false;
  const x0 = coords[0][0];
  const y0 = coords[0][1];
  let hasDistinct = false;
  for (let i = 1; i < coords.length; i++) {
    const p = coords[i];
    if (!isValidPosition(p)) return false;
    if (p[0] !== x0 || p[1] !== y0) hasDistinct = true;
  }
  return hasDistinct;
}

function onSegmentBox(p: Position, s: Position, e: Position): boolean {
  return (
    p[0] >= Math.min(s[0], e[0]) &&
    p[0] <= Math.max(s[0], e[0]) &&
    p[1] >= Math.min(s[1], e[1]) &&
    p[1] <= Math.max(s[1], e[1])
  );
}

function sameXY(a: Position, b: Position): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function classifySegmentPair(
  a1: Position,
  a2: Position,
  b1: Position,
  b2: Position
): SegmentHit {
  if (
    Math.max(a1[0], a2[0]) < Math.min(b1[0], b2[0]) ||
    Math.max(b1[0], b2[0]) < Math.min(a1[0], a2[0]) ||
    Math.max(a1[1], a2[1]) < Math.min(b1[1], b2[1]) ||
    Math.max(b1[1], b2[1]) < Math.min(a1[1], a2[1])
  ) {
    return { kind: "none" };
  }

  const o1 = orient2dExact(a1, a2, b1);
  const o2 = orient2dExact(a1, a2, b2);
  if ((o1 > 0 && o2 > 0) || (o1 < 0 && o2 < 0)) return { kind: "none" };
  const o3 = orient2dExact(b1, b2, a1);
  const o4 = orient2dExact(b1, b2, a2);
  if ((o3 > 0 && o4 > 0) || (o3 < 0 && o4 < 0)) return { kind: "none" };

  if (o1 * o2 < 0 && o3 * o4 < 0) return { kind: "cross" };

  if (o1 === 0 && o2 === 0 && o3 === 0 && o4 === 0) {
    const useX =
      a1[0] !== a2[0] &&
      (a1[1] === a2[1] || Math.abs(a2[0] - a1[0]) >= Math.abs(a2[1] - a1[1]));
    const aLo = useX ? Math.min(a1[0], a2[0]) : Math.min(a1[1], a2[1]);
    const aHi = useX ? Math.max(a1[0], a2[0]) : Math.max(a1[1], a2[1]);
    const bLo = useX ? Math.min(b1[0], b2[0]) : Math.min(b1[1], b2[1]);
    const bHi = useX ? Math.max(b1[0], b2[0]) : Math.max(b1[1], b2[1]);
    const lo = Math.max(aLo, bLo);
    const hi = Math.min(aHi, bHi);
    if (hi < lo) return { kind: "none" };
    if (hi > lo) return { kind: "overlap" };
    const pt = (useX ? a1[0] : a1[1]) === lo ? a1 : a2;
    return {
      kind: "touch",
      x: pt[0],
      y: pt[1],
      aInterior: false,
      bInterior: false,
    };
  }

  if (o1 === 0 && onSegmentBox(b1, a1, a2)) {
    return {
      kind: "touch",
      x: b1[0],
      y: b1[1],
      aInterior: !sameXY(b1, a1) && !sameXY(b1, a2),
      bInterior: false,
    };
  }
  if (o2 === 0 && onSegmentBox(b2, a1, a2)) {
    return {
      kind: "touch",
      x: b2[0],
      y: b2[1],
      aInterior: !sameXY(b2, a1) && !sameXY(b2, a2),
      bInterior: false,
    };
  }
  if (o3 === 0 && onSegmentBox(a1, b1, b2)) {
    return {
      kind: "touch",
      x: a1[0],
      y: a1[1],
      aInterior: false,
      bInterior: !sameXY(a1, b1) && !sameXY(a1, b2),
    };
  }
  if (o4 === 0 && onSegmentBox(a2, b1, b2)) {
    return {
      kind: "touch",
      x: a2[0],
      y: a2[1],
      aInterior: false,
      bInterior: !sameXY(a2, b1) && !sameXY(a2, b2),
    };
  }
  return { kind: "none" };
}

function classifyPointInRing(pt: Position, ring: Position[]): PointLocation {
  const m = ring.length - 1;
  const px = pt[0];
  const py = pt[1];
  let inside = false;
  for (let i = 0; i < m; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const ax = a[0];
    const ay = a[1];
    const bx = b[0];
    const by = b[1];
    if (ax === bx && ay === by) continue;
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
    const o = orient2dExact(a, b, pt);
    if (inBox && o === 0) return "boundary";
    if (straddle && (ay < by ? o > 0 : o < 0)) inside = !inside;
  }
  return inside ? "interior" : "exterior";
}

function classifyPointInPolygonRings(
  pt: Position,
  rings: Position[][]
): PointLocation {
  const outerLoc = classifyPointInRing(pt, rings[0]);
  if (outerLoc !== "interior") return outerLoc;
  let onHoleBoundary = false;
  for (let r = 1; r < rings.length; r++) {
    const loc = classifyPointInRing(pt, rings[r]);
    if (loc === "interior") return "exterior";
    if (loc === "boundary") onHoleBoundary = true;
  }
  return onHoleBoundary ? "boundary" : "interior";
}

function classifyDyadicPointInRing(
  pt: DyadicPoint,
  ring: Position[]
): PointLocation {
  const m = ring.length - 1;
  const { mxNum, mxExp, myNum, myExp, mxLo, mxHi, myLo, myHi } = pt;
  let inside = false;
  for (let i = 0; i < m; i++) {
    const r0 = ring[i];
    const r1 = ring[i + 1];
    const x0 = r0[0];
    const y0 = r0[1];
    const x1 = r1[0];
    const y1 = r1[1];
    if (x0 === x1 && y0 === y1) continue;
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
    const straddle = y0I > myI !== y1I > myI;
    const inY = y0 <= y1 ? y0I <= myI && myI <= y1I : y1I <= myI && myI <= y0I;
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
    const inBox =
      inY && (x0 <= x1 ? x0I <= mxI && mxI <= x1I : x1I <= mxI && mxI <= x0I);
    if (!straddle && !inBox) continue;

    const o = (x1I - x0I) * (myI - y0I) - (y1I - y0I) * (mxI - x0I);
    if (inBox && o === 0n) return "boundary";
    if (straddle && (y0 < y1 ? o > 0n : o < 0n)) inside = !inside;
  }
  return inside ? "interior" : "exterior";
}

function classifyDyadicPointInPolygonRings(
  pt: DyadicPoint,
  rings: Position[][]
): PointLocation {
  const outerLoc = classifyDyadicPointInRing(pt, rings[0]);
  if (outerLoc !== "interior") return outerLoc;
  let onHoleBoundary = false;
  for (let r = 1; r < rings.length; r++) {
    const loc = classifyDyadicPointInRing(pt, rings[r]);
    if (loc === "interior") return "exterior";
    if (loc === "boundary") onHoleBoundary = true;
  }
  return onHoleBoundary ? "boundary" : "interior";
}

function isValidLinearRing(ring: Position[]): boolean {
  if (!Array.isArray(ring) || ring.length < 4) return false;
  for (let i = 0; i < ring.length; i++) {
    if (!isValidPosition(ring[i])) return false;
  }
  const last = ring[ring.length - 1];
  if (ring[0][0] !== last[0] || ring[0][1] !== last[1]) return false;

  // Collapse consecutive duplicate vertices while keeping cyclic order
  const pts: Position[] = [];
  for (let i = 0; i < ring.length - 1; i++) {
    const p = ring[i];
    if (
      pts.length === 0 ||
      p[0] !== pts[pts.length - 1][0] ||
      p[1] !== pts[pts.length - 1][1]
    ) {
      pts.push(p);
    }
  }
  while (
    pts.length > 1 &&
    pts[pts.length - 1][0] === pts[0][0] &&
    pts[pts.length - 1][1] === pts[0][1]
  ) {
    pts.pop();
  }
  const m = pts.length;
  if (m < 3) return false;

  // Reject all-collinear / zero-area degenerate rings using exact orientation
  let hasNonCollinear = false;
  for (let i = 2; i < m; i++) {
    if (orient2dExact(pts[0], pts[1], pts[i]) !== 0) {
      hasNonCollinear = true;
      break;
    }
  }
  if (!hasNonCollinear) return false;

  // Reject 180-degree fold-back spikes/punctures on adjacent segments (multiplication-free)
  for (let i = 0; i < m; i++) {
    const prev = pts[(i + m - 1) % m];
    const curr = pts[i];
    const next = pts[(i + 1) % m];
    const sx1 = curr[0] > prev[0] ? 1 : curr[0] < prev[0] ? -1 : 0;
    const sx2 = next[0] > curr[0] ? 1 : next[0] < curr[0] ? -1 : 0;
    const sy1 = curr[1] > prev[1] ? 1 : curr[1] < prev[1] ? -1 : 0;
    const sy2 = next[1] > curr[1] ? 1 : next[1] < curr[1] ? -1 : 0;
    if (
      orient2dExact(prev, curr, next) === 0 &&
      (sx1 * sx2 < 0 || sy1 * sy2 < 0)
    ) {
      return false;
    }
  }

  // Reject any self-intersection, self-touch, or collinear overlap between non-adjacent edges
  for (let i = 0; i < m; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % m];
    for (let j = i + 2; j < m; j++) {
      if (i === 0 && j === m - 1) continue;
      const b1 = pts[j];
      const b2 = pts[(j + 1) % m];
      if (classifySegmentPair(a1, a2, b1, b2).kind !== "none") {
        return false;
      }
    }
  }
  return true;
}

// Inspects two valid simple rings: rejects crossings, 1D collinear overlaps, or >1 distinct touch point.
function analyzeRingPair(
  ringA: Position[],
  ringB: Position[]
): { valid: boolean; touch: [number, number] | null } {
  let touch: [number, number] | null = null;
  const nA = ringA.length - 1;
  const nB = ringB.length - 1;

  for (let i = 0; i < nA; i++) {
    const a1 = ringA[i];
    const a2 = ringA[i + 1];
    if (a1[0] === a2[0] && a1[1] === a2[1]) continue;
    for (let j = 0; j < nB; j++) {
      const b1 = ringB[j];
      const b2 = ringB[j + 1];
      if (b1[0] === b2[0] && b1[1] === b2[1]) continue;
      const hit = classifySegmentPair(a1, a2, b1, b2);
      if (hit.kind === "none") continue;
      if (hit.kind === "cross" || hit.kind === "overlap") {
        return { valid: false, touch: null };
      }
      if (touch === null) {
        touch = [hit.x, hit.y];
      } else if (touch[0] !== hit.x || touch[1] !== hit.y) {
        return { valid: false, touch: null };
      }
    }
  }
  return { valid: true, touch };
}

// Finds a vertex of ring that is distinct from an optional single boundary touch point.
function pickNonTouchVertex(
  ring: Position[],
  touch: [number, number] | null
): Position {
  for (let i = 0; i < ring.length - 1; i++) {
    const p = ring[i];
    if (!touch || p[0] !== touch[0] || p[1] !== touch[1]) {
      return p;
    }
  }
  return ring[0];
}

// OGC §6.1.11.1(e): polygon interior is connected iff the bipartite incidence graph
// of rings and deduplicated 0D touch points is acyclic (star at a single shared point is a tree).
function hasDisconnectedInterior(
  ringCount: number,
  touches: Array<{ r1: number; r2: number; pt: [number, number] }>
): boolean {
  if (touches.length === 0) return false;
  const ptNodes = new Map<string, number>();
  const edgeKeys = new Set<string>();
  const parent: number[] = [];
  for (let i = 0; i < ringCount; i++) parent.push(i);

  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };

  const linkRingToPoint = (ringIdx: number, ptNode: number): boolean => {
    const key = `${ringIdx}:${ptNode}`;
    if (edgeKeys.has(key)) return true;
    edgeKeys.add(key);
    const ra = find(ringIdx);
    const rb = find(ptNode);
    if (ra === rb) return false;
    parent[ra] = rb;
    return true;
  };

  for (const { r1, r2, pt } of touches) {
    const ptKey = `${pt[0] === 0 ? 0 : pt[0]},${pt[1] === 0 ? 0 : pt[1]}`;
    let ptNode = ptNodes.get(ptKey);
    if (ptNode === undefined) {
      ptNode = parent.length;
      ptNodes.set(ptKey, ptNode);
      parent.push(ptNode);
    }
    if (!linkRingToPoint(r1, ptNode) || !linkRingToPoint(r2, ptNode)) {
      return true;
    }
  }
  return false;
}

function isValidPolygonCoords(rings: Position[][]): boolean {
  if (!Array.isArray(rings) || rings.length === 0) return false;
  for (let i = 0; i < rings.length; i++) {
    if (!isValidLinearRing(rings[i])) return false;
  }
  if (rings.length === 1) return true;

  const touches: Array<{ r1: number; r2: number; pt: [number, number] }> = [];

  // Every hole must lie strictly inside the exterior ring (touching at <= 1 point).
  for (let i = 1; i < rings.length; i++) {
    const hole = rings[i];
    const pair = analyzeRingPair(rings[0], hole);
    if (!pair.valid) return false;
    // Since |hole ∩ outer| <= 1, hole \ outer is connected: one non-touch vertex determines containment.
    const probe = pickNonTouchVertex(hole, pair.touch);
    if (classifyPointInRing(probe, rings[0]) !== "interior") {
      return false;
    }
    if (pair.touch) touches.push({ r1: 0, r2: i, pt: pair.touch });
  }

  // Distinct holes must have disjoint interiors (no crossings, shared edges, nesting, or >1 touch point).
  for (let i = 1; i < rings.length; i++) {
    for (let j = i + 1; j < rings.length; j++) {
      const pair = analyzeRingPair(rings[i], rings[j]);
      if (!pair.valid) return false;
      const probeI = pickNonTouchVertex(rings[i], pair.touch);
      if (classifyPointInRing(probeI, rings[j]) === "interior") {
        return false;
      }
      const probeJ = pickNonTouchVertex(rings[j], pair.touch);
      if (classifyPointInRing(probeJ, rings[i]) === "interior") {
        return false;
      }
      if (pair.touch) touches.push({ r1: i, r2: j, pt: pair.touch });
    }
  }

  return !hasDisconnectedInterior(rings.length, touches);
}

function ringBBox(ring: Position[]): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const x = ring[i][0];
    const y = ring[i][1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function subSegmentEntersInterior(
  p: Position,
  q: Position,
  otherRings: Position[][]
): boolean {
  const locP = classifyPointInPolygonRings(p, otherRings);
  if (locP === "interior") return true;
  if (locP === "exterior") return false;
  const locQ = classifyPointInPolygonRings(q, otherRings);
  if (locQ === "interior") return true;
  if (locQ === "exterior") return false;
  const mx = exactMidFloat(p[0], q[0]);
  const my = exactMidFloat(p[1], q[1]);
  if (mx !== null && my !== null) {
    return classifyPointInPolygonRings([mx, my], otherRings) === "interior";
  }
  return (
    classifyDyadicPointInPolygonRings(makeDyadicMidpoint(p, q), otherRings) ===
    "interior"
  );
}

function hasEdgeSubSegmentInInterior(
  rings: Position[][],
  edgeSplits: Map<string, Position[]>,
  otherRings: Position[][]
): boolean {
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i];
      const b = ring[i + 1];
      if (sameXY(a, b)) continue;
      const splits = edgeSplits.get(`${r}:${i}`);
      if (!splits) {
        if (subSegmentEntersInterior(a, b, otherRings)) return true;
        continue;
      }
      const axis =
        a[0] === b[0]
          ? 1
          : a[1] === b[1]
            ? 0
            : Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1])
              ? 0
              : 1;
      const dir = b[axis] > a[axis] ? 1 : -1;
      const pts: Position[] = [a, ...splits, b];
      pts.sort((u, v) =>
        u[axis] < v[axis] ? -dir : u[axis] > v[axis] ? dir : 0
      );
      for (let s = 0; s < pts.length - 1; s++) {
        if (sameXY(pts[s], pts[s + 1])) continue;
        if (subSegmentEntersInterior(pts[s], pts[s + 1], otherRings)) {
          return true;
        }
      }
    }
  }
  return false;
}

// OGC §6.1.14: two MultiPolygon members must have disjoint interiors and boundaries
// meeting at most at finitely many isolated 0D points (no crossings or 1D shared edges).
function areMultiPolygonMembersCompatible(
  ringsA: Position[][],
  ringsB: Position[][]
): boolean {
  const splitsA = new Map<string, Position[]>();
  const splitsB = new Map<string, Position[]>();

  for (let ra = 0; ra < ringsA.length; ra++) {
    const ringA = ringsA[ra];
    for (let i = 0; i < ringA.length - 1; i++) {
      const a1 = ringA[i];
      const a2 = ringA[i + 1];
      if (sameXY(a1, a2)) continue;
      for (let rb = 0; rb < ringsB.length; rb++) {
        const ringB = ringsB[rb];
        for (let j = 0; j < ringB.length - 1; j++) {
          const b1 = ringB[j];
          const b2 = ringB[j + 1];
          if (sameXY(b1, b2)) continue;
          const hit = classifySegmentPair(a1, a2, b1, b2);
          if (hit.kind === "none") continue;
          if (hit.kind === "cross" || hit.kind === "overlap") return false;
          if (hit.aInterior) {
            const key = `${ra}:${i}`;
            const list = splitsA.get(key);
            if (list) list.push([hit.x, hit.y]);
            else splitsA.set(key, [[hit.x, hit.y]]);
          }
          if (hit.bInterior) {
            const key = `${rb}:${j}`;
            const list = splitsB.get(key);
            if (list) list.push([hit.x, hit.y]);
            else splitsB.set(key, [[hit.x, hit.y]]);
          }
        }
      }
    }
  }

  return (
    !hasEdgeSubSegmentInInterior(ringsA, splitsA, ringsB) &&
    !hasEdgeSubSegmentInInterior(ringsB, splitsB, ringsA)
  );
}

/**
 * booleanValid checks if the geometry is a valid according to the OGC Simple Feature Specification.
 *
 * @function
 * @param {Geometry|Feature<any>} feature GeoJSON Feature or Geometry
 * @returns {boolean} true/false
 * @example
 * var line = turf.lineString([[1, 1], [1, 2], [1, 3], [1, 4]]);
 *
 * turf.booleanValid(line); // => true
 * turf.booleanValid({foo: "bar"}); // => false
 */
function booleanValid(
  feature: Feature<Geometry | null, unknown> | Geometry
): boolean {
  if (!feature || typeof feature !== "object" || !feature.type) return false;

  const geom = feature.type === "Feature" ? feature.geometry : feature;
  if (!geom || typeof geom !== "object" || !geom.type) return false;

  switch (geom.type) {
    case "Point":
      return isValidPosition(geom.coordinates);
    case "MultiPoint": {
      if (!Array.isArray(geom.coordinates)) return false;
      for (let i = 0; i < geom.coordinates.length; i++) {
        if (!isValidPosition(geom.coordinates[i])) return false;
      }
      return true;
    }
    case "LineString":
      return isValidLineStringCoords(geom.coordinates);
    case "MultiLineString": {
      if (!Array.isArray(geom.coordinates)) return false;
      for (let i = 0; i < geom.coordinates.length; i++) {
        if (!isValidLineStringCoords(geom.coordinates[i])) return false;
      }
      return true;
    }
    case "Polygon":
      return isValidPolygonCoords(geom.coordinates);
    case "MultiPolygon": {
      if (!Array.isArray(geom.coordinates)) return false;
      const polys = geom.coordinates;
      const bboxes: Array<[number, number, number, number]> = new Array(
        polys.length
      );
      for (let i = 0; i < polys.length; i++) {
        if (!isValidPolygonCoords(polys[i])) return false;
        bboxes[i] = ringBBox(polys[i][0]);
      }
      for (let i = 0; i < polys.length; i++) {
        const bi = bboxes[i];
        for (let j = i + 1; j < polys.length; j++) {
          const bj = bboxes[j];
          if (
            bi[2] < bj[0] ||
            bj[2] < bi[0] ||
            bi[3] < bj[1] ||
            bj[3] < bi[1]
          ) {
            continue;
          }
          if (!areMultiPolygonMembersCompatible(polys[i], polys[j])) {
            return false;
          }
        }
      }
      return true;
    }
    case "GeometryCollection": {
      // To avoid situations where Geometry Collections nested within one another
      // could lead to a situation where there is an infinite validation loop,
      // we enforce the GeoJSON RFC recommendations
      // (https://datatracker.ietf.org/doc/html/rfc7946#section-3.1.8)
      // which states that we should not have Nested Geometry Collections
      if (!Array.isArray(geom.geometries) || geom.geometries.length === 0) {
        return false;
      }
      for (let i = 0; i < geom.geometries.length; i++) {
        const geometry = geom.geometries[i];
        if (
          !geometry ||
          typeof geometry !== "object" ||
          !GEOMETRY_COLLECTION_ENTRY_ALLOWED_TYPES.has(geometry.type) ||
          !booleanValid(geometry)
        ) {
          return false;
        }
      }
      return true;
    }
    default:
      return false;
  }
}

export { booleanValid };
export default booleanValid;
