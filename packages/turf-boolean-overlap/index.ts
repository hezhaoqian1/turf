import type {
  BBox,
  Feature,
  Geometry,
  LineString,
  MultiLineString,
  MultiPoint,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";

const SPLITTER = 134217729;
const F64_BUF = new ArrayBuffer(8);
const F64_VIEW = new DataView(F64_BUF);
const INV_2_53 = Number.EPSILON / 2;
const MAX_SAFE_TILE_K = 25019997929836;
const MAX_TILE_SPAN = 64;
const HALF_TILE_SPAN = 32;

type BBox2D = [number, number, number, number];
type Segment = [Position, Position];
type Dyadic = [bigint, number];

type DyadicRat = {
  num: bigint;
  den: bigint;
  exp: number;
};

type CritY =
  | { kind: "float"; y: number; yLo: number; yHi: number }
  | {
      kind: "rat";
      num: bigint;
      den: bigint;
      exp: number;
      yLo: number;
      yHi: number;
    };

type SlabY =
  | { kind: "float"; y: number }
  | { kind: "rat"; num: bigint; den: bigint; exp: number };

type PolyEdge = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  minX: number;
  maxX: number;
  geomId: 0 | 1;
  polyIdx: number;
  ringId: number;
  isOuter: boolean;
  safe: boolean;
};

type SlabCrossing = {
  edge: PolyEdge;
  xLo: number;
  xHi: number;
  ratX: DyadicRat | null;
};

function isFinitePos(p: Position | undefined): p is Position {
  return (
    Array.isArray(p) &&
    p.length >= 2 &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1])
  );
}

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

function align4WithExp(
  v0: number,
  v1: number,
  v2: number,
  v3: number
): [bigint, bigint, bigint, bigint, number] {
  const [m0, e0] = floatToDyadic(v0);
  const [m1, e1] = floatToDyadic(v1);
  const [m2, e2] = floatToDyadic(v2);
  const [m3, e3] = floatToDyadic(v3);
  let minE = Infinity;
  if (m0 !== 0n && e0 < minE) minE = e0;
  if (m1 !== 0n && e1 < minE) minE = e1;
  if (m2 !== 0n && e2 < minE) minE = e2;
  if (m3 !== 0n && e3 < minE) minE = e3;
  if (minE === Infinity) return [0n, 0n, 0n, 0n, 0];
  return [
    scaleDyadic(m0, e0, minE),
    scaleDyadic(m1, e1, minE),
    scaleDyadic(m2, e2, minE),
    scaleDyadic(m3, e3, minE),
    minE,
  ];
}

function det2BigSign(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): -1 | 0 | 1 {
  const [axI, bxI, cxI, dxI] = align4WithExp(ax, bx, cx, dx);
  const [ayI, byI, cyI, dyI] = align4WithExp(ay, by, cy, dy);
  const det = (bxI - axI) * (dyI - cyI) - (byI - ayI) * (dxI - cxI);
  return det > 0n ? 1 : det < 0n ? -1 : 0;
}

// Exact-sign evaluation of (b - a) x (d - c) using Shewchuk expansion with BigInt fallback.
function det2Sign(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): -1 | 0 | 1 {
  if (
    !isSafeFloatCoord(ax) ||
    !isSafeFloatCoord(ay) ||
    !isSafeFloatCoord(bx) ||
    !isSafeFloatCoord(by) ||
    !isSafeFloatCoord(cx) ||
    !isSafeFloatCoord(cy) ||
    !isSafeFloatCoord(dx) ||
    !isSafeFloatCoord(dy)
  ) {
    return det2BigSign(ax, ay, bx, by, cx, cy, dx, dy);
  }
  const ux = bx - ax;
  const uy = by - ay;
  const vx = dx - cx;
  const vy = dy - cy;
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
  let e = addProd([], bx, dy, 1);
  e = addProd(e, bx, cy, -1);
  e = addProd(e, ax, dy, -1);
  e = addProd(e, ax, cy, 1);
  e = addProd(e, by, dx, -1);
  e = addProd(e, by, cx, 1);
  e = addProd(e, ay, dx, 1);
  e = addProd(e, ay, cx, -1);
  if (e.length === 0) return 0;
  const top = e[e.length - 1];
  if (!Number.isFinite(top)) {
    return det2BigSign(ax, ay, bx, by, cx, cy, dx, dy);
  }
  return top > 0 ? 1 : -1;
}

function orient2dCoords(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): -1 | 0 | 1 {
  return det2Sign(ax, ay, bx, by, ax, ay, cx, cy);
}

function cmpDyadicRat(p: DyadicRat, q: DyadicRat): -1 | 0 | 1 {
  if (p.num === 0n && q.num === 0n) return 0;
  if (p.num === 0n) return q.num > 0n ? -1 : 1;
  if (q.num === 0n) return p.num > 0n ? 1 : -1;
  if (p.num > 0n !== q.num > 0n) return p.num > 0n ? 1 : -1;
  const minE = p.exp <= q.exp ? p.exp : q.exp;
  const lhs = scaleDyadic(p.num, p.exp, minE) * q.den;
  const rhs = scaleDyadic(q.num, q.exp, minE) * p.den;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

function floatToDyadicRat(x: number): DyadicRat {
  const [num, exp] = floatToDyadic(x);
  return { num, den: 1n, exp };
}

function critYToRat(c: CritY): DyadicRat {
  return c.kind === "float" ? floatToDyadicRat(c.y) : c;
}

function cmpCritY(u: CritY, v: CritY): -1 | 0 | 1 {
  if (u === v) return 0;
  if (u.yHi < v.yLo) return -1;
  if (u.yLo > v.yHi) return 1;
  if (u.kind === "float" && v.kind === "float") return 0;
  return cmpDyadicRat(critYToRat(u), critYToRat(v));
}

function cmpFloatToCritY(f: number, c: CritY): -1 | 0 | 1 {
  if (f < c.yLo) return -1;
  if (f > c.yHi) return 1;
  if (c.kind === "float") return 0;
  return cmpDyadicRat(floatToDyadicRat(f), c);
}

function computeProperCrossingY(e1: PolyEdge, e2: PolyEdge): CritY {
  const [ax, bx, cx, dx] = align4WithExp(e1.x1, e1.x2, e2.x1, e2.x2);
  const [ay, by, cy, dy, eY] = align4WithExp(e1.y1, e1.y2, e2.y1, e2.y2);
  let tNum = (cx - ax) * (dy - cy) - (cy - ay) * (dx - cx);
  let tDen = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (tDen < 0n) {
    tNum = -tNum;
    tDen = -tDen;
  }
  const num = ay * tDen + tNum * (by - ay);
  const tApprox = Number((tNum << 53n) / tDen) * INV_2_53;
  const a1 = e1.y1;
  const b1 = e1.y2;
  const approx = (1 - tApprox) * a1 + tApprox * b1;
  const maxAbs = Math.max(Math.abs(a1), Math.abs(b1));
  const pad = 16 * Number.EPSILON * maxAbs + 1e-300;
  let yLo = a1;
  let yHi = b1;
  if (Number.isFinite(approx) && Number.isFinite(pad)) {
    const loCand = approx - pad;
    const hiCand = approx + pad;
    if (Number.isFinite(loCand) && loCand > yLo) yLo = loCand;
    if (Number.isFinite(hiCand) && hiCand < yHi) yHi = hiCand;
  }
  if (e2.y1 > yLo) yLo = e2.y1;
  if (e2.y2 < yHi) yHi = e2.y2;
  if (yLo > yHi) {
    yLo = Math.max(a1, e2.y1);
    yHi = Math.min(b1, e2.y2);
  }
  return { kind: "rat", num, den: tDen, exp: eY, yLo, yHi };
}

function pickSlabY(y0: CritY, y1: CritY): SlabY {
  const lo = y0.yHi;
  const hi = y1.yLo;
  if (lo < hi) {
    const gap = hi - lo;
    const mid = Number.isFinite(gap) ? lo + gap * 0.5 : lo * 0.5 + hi * 0.5;
    if (mid > lo && mid < hi) {
      return { kind: "float", y: mid };
    }
  }
  const r0 = critYToRat(y0);
  const r1 = critYToRat(y1);
  const minE = r0.exp <= r1.exp ? r0.exp : r1.exp;
  const n0 = scaleDyadic(r0.num, r0.exp, minE);
  const n1 = scaleDyadic(r1.num, r1.exp, minE);
  return {
    kind: "rat",
    num: n0 * r1.den + n1 * r0.den,
    den: r0.den * r1.den,
    exp: minE - 1,
  };
}

function computeExactCrossingX(edge: PolyEdge, ym: SlabY): DyadicRat {
  if (edge.x1 === edge.x2) {
    return floatToDyadicRat(edge.x1);
  }
  const [y1m, y1e] = floatToDyadic(edge.y1);
  const [y2m, y2e] = floatToDyadic(edge.y2);
  let ymNum: bigint;
  let ymDen: bigint;
  let ymExp: number;
  if (ym.kind === "float") {
    const [m, e] = floatToDyadic(ym.y);
    ymNum = m;
    ymDen = 1n;
    ymExp = e;
  } else {
    ymNum = ym.num;
    ymDen = ym.den;
    ymExp = ym.exp;
  }
  let eY = ymNum === 0n ? Infinity : ymExp;
  if (y1m !== 0n && y1e < eY) eY = y1e;
  if (y2m !== 0n && y2e < eY) eY = y2e;
  if (eY === Infinity) eY = 0;

  const ymI = scaleDyadic(ymNum, ymExp, eY);
  const y1d = scaleDyadic(y1m, y1e, eY) * ymDen;
  const y2d = scaleDyadic(y2m, y2e, eY) * ymDen;

  const [x1m, x1e] = floatToDyadic(edge.x1);
  const [x2m, x2e] = floatToDyadic(edge.x2);
  const eX =
    x1m === 0n ? (x2m === 0n ? 0 : x2e) : x2m === 0n || x1e <= x2e ? x1e : x2e;
  const x1I = scaleDyadic(x1m, x1e, eX);
  const x2I = scaleDyadic(x2m, x2e, eX);

  const den = y2d - y1d;
  const num = (y2d - ymI) * x1I + (ymI - y1d) * x2I;
  return { num, den, exp: eX };
}

function makeSlabCrossing(
  edge: PolyEdge,
  ym: SlabY,
  safeYm: boolean
): SlabCrossing {
  if (edge.x1 === edge.x2) {
    return { edge, xLo: edge.x1, xHi: edge.x1, ratX: null };
  }
  if (safeYm && edge.safe && ym.kind === "float") {
    const t = (ym.y - edge.y1) / (edge.y2 - edge.y1);
    const approx = edge.x1 + t * (edge.x2 - edge.x1);
    if (Number.isFinite(approx)) {
      const pad =
        16 * Number.EPSILON * (Math.abs(edge.x1) + Math.abs(edge.x2)) + 1e-300;
      const loCand = approx - pad;
      const hiCand = approx + pad;
      const xLo = loCand > edge.minX ? loCand : edge.minX;
      const xHi = hiCand < edge.maxX ? hiCand : edge.maxX;
      if (xLo <= xHi) {
        return { edge, xLo, xHi, ratX: null };
      }
    }
  }
  return {
    edge,
    xLo: -Infinity,
    xHi: Infinity,
    ratX: computeExactCrossingX(edge, ym),
  };
}

function getCrossingRatX(c: SlabCrossing, ym: SlabY): DyadicRat {
  if (c.ratX === null) {
    c.ratX = computeExactCrossingX(c.edge, ym);
  }
  return c.ratX;
}

function cmpSlabCrossings(
  a: SlabCrossing,
  b: SlabCrossing,
  ym: SlabY
): -1 | 0 | 1 {
  if (a === b) return 0;
  if (a.xHi < b.xLo) return -1;
  if (a.xLo > b.xHi) return 1;
  if (a.xLo === a.xHi && b.xLo === b.xHi && a.xLo === b.xLo) return 0;
  return cmpDyadicRat(getCrossingRatX(a, ym), getCrossingRatX(b, ym));
}

function cmpCrossingToFloat(c: SlabCrossing, x: number, ym: SlabY): -1 | 0 | 1 {
  if (c.xHi < x) return -1;
  if (c.xLo > x) return 1;
  if (c.xLo === c.xHi) return c.xLo < x ? -1 : c.xLo > x ? 1 : 0;
  return cmpDyadicRat(getCrossingRatX(c, ym), floatToDyadicRat(x));
}

function parseBBox2D(bbox: BBox): BBox2D | null {
  const len = bbox.length;
  if (len !== 4 && len !== 6) return null;
  const out: BBox2D =
    len === 6
      ? [bbox[0], bbox[1], bbox[3], bbox[4]]
      : [bbox[0], bbox[1], bbox[2], bbox[3]];
  return out.every(Number.isFinite) ? out : null;
}

function extractAntimeridianBBox(
  input: Feature<Geometry | null, unknown> | Geometry
): BBox2D | null {
  const raw =
    input.bbox ?? (input.type === "Feature" ? input.geometry?.bbox : undefined);
  if (!raw) return null;
  const b = parseBBox2D(raw);
  if (!b) return null;
  const [minX, minY, maxX, maxY] = b;
  if (
    minY > maxY ||
    minX <= maxX ||
    Math.abs(minX) > 180 ||
    Math.abs(maxX) > 180
  ) {
    return null;
  }
  return b;
}

function scanPositionsAntimeridian(
  positions: Position[],
  minX: number,
  maxX: number,
  splitLon: number
): -1 | 0 | 1 {
  let needsShift: 0 | 1 = 0;
  for (let i = 0; i < positions.length; i++) {
    const pos = positions[i];
    if (!isFinitePos(pos)) continue;
    const x = pos[0];
    if (!((x >= minX && x <= maxX + 360) || (x >= minX - 360 && x <= maxX))) {
      return -1;
    }
    if (x < splitLon) needsShift = 1;
  }
  return needsShift;
}

function shiftPositionsBelow(
  positions: Position[],
  splitLon: number
): Position[] {
  const out: Position[] = new Array(positions.length);
  for (let i = 0; i < positions.length; i++) {
    const pos = positions[i];
    out[i] =
      isFinitePos(pos) && pos[0] < splitLon ? [pos[0] + 360, pos[1]] : pos;
  }
  return out;
}

function shiftPositionsAll(positions: Position[], deltaX: number): Position[] {
  const out: Position[] = new Array(positions.length);
  for (let i = 0; i < positions.length; i++) {
    const pos = positions[i];
    out[i] = isFinitePos(pos) ? [pos[0] + deltaX, pos[1]] : pos;
  }
  return out;
}

function positionsXRange(positions: Position[]): [number, number] | null {
  let minX = Infinity;
  let maxX = -Infinity;
  for (let i = 0; i < positions.length; i++) {
    const pos = positions[i];
    if (!isFinitePos(pos)) continue;
    if (pos[0] < minX) minX = pos[0];
    if (pos[0] > maxX) maxX = pos[0];
  }
  return minX <= maxX ? [minX, maxX] : null;
}

function scanPolysAntimeridian(
  polys: Position[][][],
  minX: number,
  maxX: number,
  splitLon: number
): -1 | 0 | 1 {
  let needsShift: 0 | 1 = 0;
  for (let p = 0; p < polys.length; p++) {
    const rings = polys[p];
    for (let r = 0; r < rings.length; r++) {
      const s = scanPositionsAntimeridian(rings[r], minX, maxX, splitLon);
      if (s < 0) return -1;
      if (s) needsShift = 1;
    }
  }
  return needsShift;
}

function unwrapPolysAntimeridian(
  polys: Position[][][],
  bbox: BBox2D | null
): { polys: Position[][][]; bbox: BBox2D | null } {
  if (!bbox) return { polys, bbox: null };
  const [minX, , maxX] = bbox;
  const splitLon = (minX + maxX) * 0.5;
  const scan = scanPolysAntimeridian(polys, minX, maxX, splitLon);
  if (scan < 0) return { polys, bbox: null };
  if (scan === 0) return { polys, bbox };
  const shifted: Position[][][] = new Array(polys.length);
  for (let p = 0; p < polys.length; p++) {
    const rings = polys[p];
    const sRings: Position[][] = new Array(rings.length);
    for (let r = 0; r < rings.length; r++) {
      sRings[r] = shiftPositionsBelow(rings[r], splitLon);
    }
    shifted[p] = sRings;
  }
  return { polys: shifted, bbox };
}

function pickAntimeridianWindow(
  b1: BBox2D | null,
  b2: BBox2D | null
): [number, number] | null {
  if (b1 && b2) {
    const wLo = b1[0] >= b2[0] ? b1[0] : b2[0];
    return [wLo, wLo + 360];
  }
  const b = b1 ?? b2;
  return b ? [b[0], b[0] + 360] : null;
}

function computeTileKRange(
  minX: number,
  maxX: number,
  wLo: number,
  wHi: number
): [number, number] {
  const overlapsZero =
    minX === maxX ? minX >= wLo && minX < wHi : maxX > wLo && minX < wHi;
  let kLo = Math.floor((wLo - maxX) / 360) - 1;
  let kHi = Math.ceil((wHi - minX) / 360) + 1;
  if (
    !Number.isSafeInteger(kLo) ||
    !Number.isSafeInteger(kHi) ||
    Math.abs(kLo) > MAX_SAFE_TILE_K ||
    Math.abs(kHi) > MAX_SAFE_TILE_K
  ) {
    if (!overlapsZero) return [0, 0];
    const safeLo =
      Number.isSafeInteger(kLo) && Math.abs(kLo) <= MAX_SAFE_TILE_K
        ? Math.max(kLo, -HALF_TILE_SPAN)
        : -HALF_TILE_SPAN;
    const safeHi =
      Number.isSafeInteger(kHi) && Math.abs(kHi) <= MAX_SAFE_TILE_K
        ? Math.min(kHi, HALF_TILE_SPAN)
        : HALF_TILE_SPAN;
    return [safeLo, safeHi];
  }
  if (kHi - kLo > MAX_TILE_SPAN) {
    if (kLo <= 0 && kHi >= 0) {
      kLo = Math.max(kLo, -HALF_TILE_SPAN);
      kHi = Math.min(kHi, HALF_TILE_SPAN);
    } else if (kLo > 0) {
      kHi = kLo + MAX_TILE_SPAN;
    } else {
      kLo = kHi - MAX_TILE_SPAN;
    }
  }
  return [kLo, kHi];
}

function tilePolysToWindow(
  polys: Position[][][],
  wLo: number,
  wHi: number
): Position[][][] {
  const out: Position[][][] = [];
  for (let p = 0; p < polys.length; p++) {
    const rings = polys[p];
    const range = positionsXRange(rings[0]);
    if (!range) continue;
    const [pMinX, pMaxX] = range;
    const [kLo, kHi] = computeTileKRange(pMinX, pMaxX, wLo, wHi);
    for (let k = kLo; k <= kHi; k++) {
      const dx = 360 * k;
      if (pMaxX + dx > wLo && pMinX + dx < wHi) {
        out.push(
          k === 0 ? rings : rings.map((ring) => shiftPositionsAll(ring, dx))
        );
      }
    }
  }
  return out;
}

function scanLinesAntimeridian(
  lines: Position[][],
  minX: number,
  maxX: number,
  splitLon: number
): -1 | 0 | 1 {
  let needsShift: 0 | 1 = 0;
  for (let i = 0; i < lines.length; i++) {
    const s = scanPositionsAntimeridian(lines[i], minX, maxX, splitLon);
    if (s < 0) return -1;
    if (s) needsShift = 1;
  }
  return needsShift;
}

function unwrapLinesAntimeridian(
  lines: Position[][],
  bbox: BBox2D | null
): { lines: Position[][]; bbox: BBox2D | null } {
  if (!bbox) return { lines, bbox: null };
  const [minX, , maxX] = bbox;
  const splitLon = (minX + maxX) * 0.5;
  const scan = scanLinesAntimeridian(lines, minX, maxX, splitLon);
  if (scan < 0) return { lines, bbox: null };
  if (scan === 0) return { lines, bbox };
  return {
    lines: lines.map((line) => shiftPositionsBelow(line, splitLon)),
    bbox,
  };
}

function tileSegmentsToWindow(
  segs: Segment[],
  wLo: number,
  wHi: number
): Segment[] {
  const out: Segment[] = [];
  for (let i = 0; i < segs.length; i++) {
    const a = segs[i][0];
    const b = segs[i][1];
    const minX = a[0] <= b[0] ? a[0] : b[0];
    const maxX = a[0] >= b[0] ? a[0] : b[0];
    const [kLo, kHi] = computeTileKRange(minX, maxX, wLo, wHi);
    const isVert = a[0] === b[0];
    for (let k = kLo; k <= kHi; k++) {
      const dx = 360 * k;
      const overlaps = isVert
        ? a[0] + dx >= wLo && a[0] + dx < wHi
        : maxX + dx > wLo && minX + dx < wHi;
      if (overlaps) {
        out.push(
          k === 0
            ? [a, b]
            : [
                [a[0] + dx, a[1]],
                [b[0] + dx, b[1]],
              ]
        );
      }
    }
  }
  return out;
}

function wrapLon180(x: number): number {
  if (x > -180 && x <= 180) return x === 0 ? 0 : x;
  let r = x % 360;
  if (r > 180) r -= 360;
  else if (r <= -180) r += 360;
  return r === 0 ? 0 : r;
}

function multiPointsOverlap(
  geom1: MultiPoint,
  geom2: MultiPoint,
  b1: BBox2D | null,
  b2: BBox2D | null
): boolean {
  const coords1 = geom1.coordinates;
  const coords2 = geom2.coordinates;
  const useWrap =
    (b1 !== null &&
      scanPositionsAntimeridian(coords1, b1[0], b1[2], (b1[0] + b1[2]) * 0.5) >=
        0) ||
    (b2 !== null &&
      scanPositionsAntimeridian(coords2, b2[0], b2[2], (b2[0] + b2[2]) * 0.5) >=
        0);

  const toSet = (coords: Position[]): Set<string> => {
    const out = new Set<string>();
    for (let i = 0; i < coords.length; i++) {
      const p = coords[i];
      if (isFinitePos(p)) {
        const x = useWrap ? wrapLon180(p[0]) : p[0] === 0 ? 0 : p[0];
        const y = p[1] === 0 ? 0 : p[1];
        out.add(`${x},${y}`);
      }
    }
    return out;
  };
  const set1 = toSet(coords1);
  const set2 = toSet(coords2);
  if (set1.size === 0 || set2.size === 0) return false;
  let shared = 0;
  for (const key of set1) {
    if (set2.has(key)) shared++;
  }
  return shared > 0 && shared < set1.size && shared < set2.size;
}

function filterFiniteLines(lines: Position[][]): Position[][] {
  const valid: Position[][] = [];
  if (!Array.isArray(lines)) return valid;
  for (let l = 0; l < lines.length; l++) {
    const line = lines[l];
    if (!Array.isArray(line) || line.length < 2) continue;
    let allFinite = true;
    for (let i = 0; i < line.length; i++) {
      if (!isFinitePos(line[i])) {
        allFinite = false;
        break;
      }
    }
    if (allFinite) valid.push(line);
  }
  return valid;
}

function extractLineSegments(lines: Position[][]): Segment[] {
  const segs: Segment[] = [];
  for (let l = 0; l < lines.length; l++) {
    const line = lines[l];
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i];
      const b = line[i + 1];
      if (a[0] !== b[0] || a[1] !== b[1]) {
        segs.push([a, b]);
      }
    }
  }
  return segs;
}

function segmentCoverageByLines(
  a: Position,
  b: Position,
  segsB: Segment[],
  amWindow: [number, number] | null
): { hasOverlap: boolean; fullyCovered: boolean } {
  const minAx = a[0] <= b[0] ? a[0] : b[0];
  const maxAx = a[0] >= b[0] ? a[0] : b[0];
  const minAy = a[1] <= b[1] ? a[1] : b[1];
  const maxAy = a[1] >= b[1] ? a[1] : b[1];
  let useX: boolean;
  if (a[0] === b[0]) {
    useX = false;
  } else if (amWindow !== null || a[1] === b[1]) {
    useX = true;
  } else {
    const dx = maxAx - minAx;
    const dy = maxAy - minAy;
    useX =
      Number.isFinite(dx) && Number.isFinite(dy)
        ? dx >= dy
        : maxAx * 0.5 - minAx * 0.5 >= maxAy * 0.5 - minAy * 0.5;
  }
  const clipMinAx =
    amWindow !== null && a[0] !== b[0] && amWindow[0] > minAx
      ? amWindow[0]
      : minAx;
  const clipMaxAx =
    amWindow !== null && a[0] !== b[0] && amWindow[1] < maxAx
      ? amWindow[1]
      : maxAx;
  const u0 = useX ? clipMinAx : minAy;
  const u1 = useX ? clipMaxAx : maxAy;
  if (u1 <= u0) return { hasOverlap: false, fullyCovered: true };
  const intervals: Array<[number, number]> = [];

  for (let i = 0; i < segsB.length; i++) {
    const c = segsB[i][0];
    const d = segsB[i][1];
    const minCx = c[0] <= d[0] ? c[0] : d[0];
    const maxCx = c[0] >= d[0] ? c[0] : d[0];
    if (maxCx < clipMinAx || minCx > clipMaxAx) continue;
    const minCy = c[1] <= d[1] ? c[1] : d[1];
    const maxCy = c[1] >= d[1] ? c[1] : d[1];
    if (maxCy < minAy || minCy > maxAy) continue;
    if (
      orient2dCoords(a[0], a[1], b[0], b[1], c[0], c[1]) !== 0 ||
      orient2dCoords(a[0], a[1], b[0], b[1], d[0], d[1]) !== 0
    ) {
      continue;
    }
    const v0 = useX ? minCx : minCy;
    const v1 = useX ? maxCx : maxCy;
    const lo = u0 >= v0 ? u0 : v0;
    const hi = u1 <= v1 ? u1 : v1;
    if (hi > lo) intervals.push([lo, hi]);
  }

  if (intervals.length === 0) return { hasOverlap: false, fullyCovered: false };
  intervals.sort((u, v) => (u[0] < v[0] ? -1 : u[0] > v[0] ? 1 : 0));
  const curLo = intervals[0][0];
  let curHi = intervals[0][1];
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i][0] <= curHi) {
      if (intervals[i][1] > curHi) curHi = intervals[i][1];
    } else {
      return { hasOverlap: true, fullyCovered: false };
    }
  }
  return { hasOverlap: true, fullyCovered: curLo <= u0 && curHi >= u1 };
}

function linesOverlap(
  geom1: LineString | MultiLineString,
  geom2: LineString | MultiLineString,
  b1: BBox2D | null,
  b2: BBox2D | null
): boolean {
  const raw1 =
    geom1.type === "LineString" ? [geom1.coordinates] : geom1.coordinates;
  const raw2 =
    geom2.type === "LineString" ? [geom2.coordinates] : geom2.coordinates;
  const valid1 = filterFiniteLines(raw1);
  const valid2 = filterFiniteLines(raw2);
  if (valid1.length === 0 || valid2.length === 0) return false;

  const u1 = unwrapLinesAntimeridian(valid1, b1);
  const u2 = unwrapLinesAntimeridian(valid2, b2);
  const amWindow = pickAntimeridianWindow(u1.bbox, u2.bbox);

  let segs1 = extractLineSegments(u1.lines);
  let segs2 = extractLineSegments(u2.lines);
  if (amWindow !== null) {
    segs1 = tileSegmentsToWindow(segs1, amWindow[0], amWindow[1]);
    segs2 = tileSegmentsToWindow(segs2, amWindow[0], amWindow[1]);
  }
  if (segs1.length === 0 || segs2.length === 0) return false;

  let has1DOverlap = false;
  let hasOnlyIn1 = false;
  for (let i = 0; i < segs1.length; i++) {
    const { hasOverlap, fullyCovered } = segmentCoverageByLines(
      segs1[i][0],
      segs1[i][1],
      segs2,
      amWindow
    );
    if (hasOverlap) has1DOverlap = true;
    if (!fullyCovered) hasOnlyIn1 = true;
  }
  if (!has1DOverlap || !hasOnlyIn1) return false;
  for (let i = 0; i < segs2.length; i++) {
    if (
      !segmentCoverageByLines(segs2[i][0], segs2[i][1], segs1, amWindow)
        .fullyCovered
    ) {
      return true;
    }
  }
  return false;
}

function validateAndFilterPolys(polys: Position[][][]): Position[][][] {
  const valid: Position[][][] = [];
  if (!Array.isArray(polys)) return valid;
  for (let p = 0; p < polys.length; p++) {
    const rings = polys[p];
    if (!Array.isArray(rings) || rings.length === 0) continue;
    let allFinite = true;
    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r];
      if (!Array.isArray(ring)) {
        allFinite = false;
        break;
      }
      for (let i = 0; i < ring.length; i++) {
        if (!isFinitePos(ring[i])) {
          allFinite = false;
          break;
        }
      }
      if (!allFinite) break;
    }
    if (!allFinite) continue;

    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r];
      if (ring.length >= 3) {
        const first = ring[0];
        const last = ring[ring.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1]) {
          throw new Error(
            "First and last coordinates in a ring must be the same"
          );
        }
      }
    }

    if (rings[0].length < 4) continue;
    const kept: Position[][] = [rings[0]];
    for (let r = 1; r < rings.length; r++) {
      if (rings[r].length >= 4) kept.push(rings[r]);
    }
    valid.push(kept);
  }
  return valid;
}

function collectPolygonEdges(
  polys: Position[][][],
  geomId: 0 | 1,
  edgesOut: PolyEdge[],
  vertexYsOut: number[],
  nextRingId: { value: number }
): {
  polyCount: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let polyCount = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let p = 0; p < polys.length; p++) {
    const rings = polys[p];
    const polyIdx = polyCount++;
    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r];
      const isOuter = r === 0;
      const ringId = nextRingId.value++;
      for (let i = 0; i < ring.length - 1; i++) {
        const a = ring[i];
        const b = ring[i + 1];
        const ax = a[0];
        const ay = a[1];
        const bx = b[0];
        const by = b[1];
        if (isOuter) {
          if (ax < minX) minX = ax;
          if (ax > maxX) maxX = ax;
          if (ay < minY) minY = ay;
          if (ay > maxY) maxY = ay;
        }
        if (ay === by) continue;
        vertexYsOut.push(ay, by);
        const yLoFirst = ay < by;
        const x1 = yLoFirst ? ax : bx;
        const y1 = yLoFirst ? ay : by;
        const x2 = yLoFirst ? bx : ax;
        const y2 = yLoFirst ? by : ay;
        edgesOut.push({
          x1,
          y1,
          x2,
          y2,
          minX: x1 <= x2 ? x1 : x2,
          maxX: x1 >= x2 ? x1 : x2,
          geomId,
          polyIdx,
          ringId,
          isOuter,
          safe:
            isSafeFloatCoord(x1) &&
            isSafeFloatCoord(y1) &&
            isSafeFloatCoord(x2) &&
            isSafeFloatCoord(y2),
        });
      }
    }
  }

  return { polyCount, minX, minY, maxX, maxY };
}

function polygonsOverlap(
  geom1: Polygon | MultiPolygon,
  geom2: Polygon | MultiPolygon,
  b1: BBox2D | null,
  b2: BBox2D | null
): boolean {
  const raw1 =
    geom1.type === "Polygon" ? [geom1.coordinates] : geom1.coordinates;
  const raw2 =
    geom2.type === "Polygon" ? [geom2.coordinates] : geom2.coordinates;
  const valid1 = validateAndFilterPolys(raw1);
  const valid2 = validateAndFilterPolys(raw2);
  if (valid1.length === 0 || valid2.length === 0) return false;

  const u1 = unwrapPolysAntimeridian(valid1, b1);
  const u2 = unwrapPolysAntimeridian(valid2, b2);
  const amWindow = pickAntimeridianWindow(u1.bbox, u2.bbox);
  let polys1 = u1.polys;
  let polys2 = u2.polys;
  if (amWindow !== null) {
    polys1 = tilePolysToWindow(polys1, amWindow[0], amWindow[1]);
    polys2 = tilePolysToWindow(polys2, amWindow[0], amWindow[1]);
  }

  const allEdges: PolyEdge[] = [];
  const vertexYs: number[] = [];
  const nextRingId = { value: 0 };

  const info1 = collectPolygonEdges(polys1, 0, allEdges, vertexYs, nextRingId);
  const edges1End = allEdges.length;
  const info2 = collectPolygonEdges(polys2, 1, allEdges, vertexYs, nextRingId);

  if (
    info1.polyCount === 0 ||
    info2.polyCount === 0 ||
    edges1End === 0 ||
    allEdges.length === edges1End
  ) {
    return false;
  }

  if (
    info1.maxX <= info2.minX ||
    info2.maxX <= info1.minX ||
    info1.maxY <= info2.minY ||
    info2.maxY <= info1.minY
  ) {
    return false;
  }

  allEdges.sort((a, b) => (a.y1 < b.y1 ? -1 : a.y1 > b.y1 ? 1 : 0));

  const critYs: CritY[] = [];
  vertexYs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (let i = 0; i < vertexYs.length; i++) {
    const y = vertexYs[i];
    if (i === 0 || y !== vertexYs[i - 1]) {
      critYs.push({ kind: "float", y, yLo: y, yHi: y });
    }
  }

  for (let i = 0; i < allEdges.length; i++) {
    const e1 = allEdges[i];
    for (let j = i + 1; j < allEdges.length; j++) {
      const e2 = allEdges[j];
      if (e2.y1 >= e1.y2) break;
      if (e2.maxX <= e1.minX || e1.maxX <= e2.minX) continue;
      const o1 = orient2dCoords(e1.x1, e1.y1, e1.x2, e1.y2, e2.x1, e2.y1);
      const o2 = orient2dCoords(e1.x1, e1.y1, e1.x2, e1.y2, e2.x2, e2.y2);
      if (o1 === 0 || o2 === 0 || o1 === o2) continue;
      const o3 = orient2dCoords(e2.x1, e2.y1, e2.x2, e2.y2, e1.x1, e1.y1);
      const o4 = orient2dCoords(e2.x1, e2.y1, e2.x2, e2.y2, e1.x2, e1.y2);
      if (o3 === 0 || o4 === 0 || o3 === o4) continue;
      critYs.push(computeProperCrossingY(e1, e2));
    }
  }

  if (critYs.length < 2) return false;
  critYs.sort(cmpCritY);

  const uniqueYs: CritY[] = [critYs[0]];
  for (let i = 1; i < critYs.length; i++) {
    if (cmpCritY(critYs[i], uniqueYs[uniqueYs.length - 1]) !== 0) {
      uniqueYs.push(critYs[i]);
    }
  }
  if (uniqueYs.length < 2) return false;

  const totalRings = nextRingId.value;
  const ringParity = new Uint8Array(totalRings);
  const outerActive1 = new Uint8Array(info1.polyCount);
  const holeCount1 = new Int32Array(info1.polyCount);
  const outerActive2 = new Uint8Array(info2.polyCount);
  const holeCount2 = new Int32Array(info2.polyCount);

  let hasBothInterior = false;
  let hasOnlyIn1 = false;
  let hasOnlyIn2 = false;

  const activeEdges: PolyEdge[] = [];
  let nextEdgeIdx = 0;

  for (let k = 0; k < uniqueYs.length - 1; k++) {
    const y0 = uniqueYs[k];
    const y1 = uniqueYs[k + 1];

    while (
      nextEdgeIdx < allEdges.length &&
      cmpFloatToCritY(allEdges[nextEdgeIdx].y1, y0) <= 0
    ) {
      activeEdges.push(allEdges[nextEdgeIdx++]);
    }

    let writeIdx = 0;
    let active1Count = 0;
    let active2Count = 0;
    for (let i = 0; i < activeEdges.length; i++) {
      const e = activeEdges[i];
      if (cmpFloatToCritY(e.y2, y0) > 0) {
        activeEdges[writeIdx++] = e;
        if (e.geomId === 0) active1Count++;
        else active2Count++;
      }
    }
    activeEdges.length = writeIdx;

    if (active1Count === 0 && active2Count === 0) continue;
    if (active2Count === 0 && hasOnlyIn1) continue;
    if (active1Count === 0 && hasOnlyIn2) continue;

    const ym = pickSlabY(y0, y1);
    const safeYm = ym.kind === "float" && isSafeFloatCoord(ym.y);

    const crossings: SlabCrossing[] = new Array(activeEdges.length);
    for (let i = 0; i < activeEdges.length; i++) {
      crossings[i] = makeSlabCrossing(activeEdges[i], ym, safeYm);
    }
    crossings.sort((a, b) => cmpSlabCrossings(a, b, ym));

    ringParity.fill(0);
    outerActive1.fill(0);
    holeCount1.fill(0);
    outerActive2.fill(0);
    holeCount2.fill(0);
    let geom1Active = 0;
    let geom2Active = 0;

    let idx = 0;
    while (idx < crossings.length) {
      const groupHead = crossings[idx];
      while (
        idx < crossings.length &&
        cmpSlabCrossings(crossings[idx], groupHead, ym) === 0
      ) {
        const edge = crossings[idx].edge;
        const wasOn = ringParity[edge.ringId] === 1;
        ringParity[edge.ringId] = wasOn ? 0 : 1;
        const delta = wasOn ? -1 : 1;
        const pIdx = edge.polyIdx;

        if (edge.geomId === 0) {
          const prevMember = outerActive1[pIdx] === 1 && holeCount1[pIdx] === 0;
          if (edge.isOuter) outerActive1[pIdx] = wasOn ? 0 : 1;
          else holeCount1[pIdx] += delta;
          const nextMember = outerActive1[pIdx] === 1 && holeCount1[pIdx] === 0;
          if (prevMember !== nextMember) {
            geom1Active += nextMember ? 1 : -1;
          }
        } else {
          const prevMember = outerActive2[pIdx] === 1 && holeCount2[pIdx] === 0;
          if (edge.isOuter) outerActive2[pIdx] = wasOn ? 0 : 1;
          else holeCount2[pIdx] += delta;
          const nextMember = outerActive2[pIdx] === 1 && holeCount2[pIdx] === 0;
          if (prevMember !== nextMember) {
            geom2Active += nextMember ? 1 : -1;
          }
        }
        idx++;
      }

      if (idx < crossings.length) {
        if (
          amWindow === null ||
          (cmpCrossingToFloat(groupHead, amWindow[1], ym) < 0 &&
            cmpCrossingToFloat(crossings[idx], amWindow[0], ym) > 0)
        ) {
          const in1 = geom1Active > 0;
          const in2 = geom2Active > 0;
          if (in1 && in2) hasBothInterior = true;
          else if (in1) hasOnlyIn1 = true;
          else if (in2) hasOnlyIn2 = true;
          if (hasBothInterior && hasOnlyIn1 && hasOnlyIn2) return true;
        }
      }
    }
  }

  return hasBothInterior && hasOnlyIn1 && hasOnlyIn2;
}

function geometryGroup(type: string): number {
  if (type === "MultiPoint") return 0;
  if (type === "LineString" || type === "MultiLineString") return 1;
  if (type === "Polygon" || type === "MultiPolygon") return 2;
  return -1;
}

/**
 * Compares two geometries of the same dimension and returns true if their intersection set results in a geometry
 * different from both but of the same dimension. It applies to Polygon/Polygon, LineString/LineString,
 * Multipoint/Multipoint, MultiLineString/MultiLineString and MultiPolygon/MultiPolygon.
 *
 * In other words, it returns true if the two geometries overlap, provided that neither completely contains the other.
 *
 * @function
 * @param  {Geometry|Feature<LineString|MultiLineString|Polygon|MultiPolygon>} feature1 input
 * @param  {Geometry|Feature<LineString|MultiLineString|Polygon|MultiPolygon>} feature2 input
 * @returns {boolean} true/false
 * @example
 * var poly1 = turf.polygon([[[0,0],[0,5],[5,5],[5,0],[0,0]]]);
 * var poly2 = turf.polygon([[[1,1],[1,6],[6,6],[6,1],[1,1]]]);
 * var poly3 = turf.polygon([[[10,10],[10,15],[15,15],[15,10],[10,10]]]);
 *
 * turf.booleanOverlap(poly1, poly2)
 * //=true
 * turf.booleanOverlap(poly2, poly3)
 * //=false
 */
function booleanOverlap(
  feature1: Feature<Geometry | null, unknown> | Geometry,
  feature2: Feature<Geometry | null, unknown> | Geometry
): boolean {
  if (!feature1 || !feature2) return false;
  const geom1 = feature1.type === "Feature" ? feature1.geometry : feature1;
  const geom2 = feature2.type === "Feature" ? feature2.geometry : feature2;
  if (!geom1 || !geom2) return false;

  const type1 = geom1.type;
  const type2 = geom2.type;
  const group1 = geometryGroup(type1);
  const group2 = geometryGroup(type2);

  if (group1 !== group2 || (group1 < 0 && type1 !== type2)) {
    throw new Error("features must be of the same type");
  }
  if (group1 < 0) {
    throw new Error(`${type1} geometry not supported`);
  }

  const b1 = extractAntimeridianBBox(feature1);
  const b2 = extractAntimeridianBBox(feature2);

  if (type1 === "MultiPoint" && type2 === "MultiPoint") {
    return multiPointsOverlap(geom1, geom2, b1, b2);
  }
  if (
    (type1 === "LineString" || type1 === "MultiLineString") &&
    (type2 === "LineString" || type2 === "MultiLineString")
  ) {
    return linesOverlap(geom1, geom2, b1, b2);
  }
  if (
    (type1 === "Polygon" || type1 === "MultiPolygon") &&
    (type2 === "Polygon" || type2 === "MultiPolygon")
  ) {
    return polygonsOverlap(geom1, geom2, b1, b2);
  }
  return false;
}

export { booleanOverlap };
export default booleanOverlap;
