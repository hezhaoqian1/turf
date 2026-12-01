import type {
  Feature,
  FeatureCollection,
  Point,
  Polygon,
  Position,
  MultiPolygon,
} from "geojson";
import type { Coord } from "@turf/helpers";
import { point, featureCollection } from "@turf/helpers";

interface Dyadic {
  m: bigint;
  e: number;
}

interface LiftedVertex {
  sheet: number;
  v: Position;
}

interface CircularArc {
  start: LiftedVertex;
  end: LiftedVertex;
}

interface OpenGap {
  start: Position;
  end: Position;
}

interface RingLiftResult {
  fullCover: boolean;
  arcs: CircularArc[];
  spiralFallback: [Position, Position] | null;
}

const F64_BUF = new ArrayBuffer(8);
const F64_VIEW = new Float64Array(F64_BUF);
const U64_VIEW = new BigUint64Array(F64_BUF);
const FRAC_MASK = 0xfffffffffffffn;
const IMPLICIT_BIT = 1n << 52n;
const ORIENT_ERR_BOUND = 8 * Number.EPSILON;
const ORIENT_MIN_SCALE = 1e-280;
const DIST_ERR_BOUND = 16 * Number.EPSILON;
const COS_ERR_BOUND = 1e-12;

/**
 * Finds the tangents of a {@link Polygon|(Multi)Polygon} from a {@link Point}.
 *
 * @function
 * @param {Coord} pt to calculate the tangent points from
 * @param {Feature<Polygon|MultiPolygon>} polygon to get tangents from
 * @returns {FeatureCollection<Point>} Feature Collection containing the two tangent points
 * @example
 * var polygon = turf.polygon([[[11, 0], [22, 4], [31, 0], [31, 11], [21, 15], [11, 11], [11, 0]]]);
 * var point = turf.point([61, 5]);
 *
 * var tangents = turf.polygonTangents(point, polygon)
 *
 * //addToMap
 * var addToMap = [tangents, point, polygon];
 */
function polygonTangents<T extends Polygon | MultiPolygon>(
  pt: Coord,
  polygon: Feature<T> | T
): FeatureCollection<Point> {
  const pointCoords = extractPointCoord(pt);
  const exteriorRings = extractExteriorRings(polygon);

  const allArcs: CircularArc[] = [];
  let fullCover = false;
  let singleSpiralFallback: [Position, Position] | null = null;

  for (let i = 0; i < exteriorRings.length; i++) {
    const res = liftExteriorRing(exteriorRings[i], pointCoords);
    if (res.fullCover) {
      fullCover = true;
      if (exteriorRings.length === 1 && res.spiralFallback !== null) {
        singleSpiralFallback = res.spiralFallback;
      }
      break;
    }
    for (let j = 0; j < res.arcs.length; j++) {
      allArcs.push(res.arcs[j]);
    }
  }

  let rtan: Position;
  let ltan: Position;

  if (fullCover) {
    if (singleSpiralFallback !== null) {
      rtan = singleSpiralFallback[0];
      ltan = singleSpiralFallback[1];
    } else {
      const fallback = canonicalNearestVertex(exteriorRings, pointCoords);
      rtan = fallback;
      ltan = fallback;
    }
  } else if (allArcs.length === 0) {
    const fallback = canonicalNearestVertex(exteriorRings, pointCoords);
    rtan = fallback;
    ltan = fallback;
  } else {
    const resolved = resolveCircularArcs(allArcs, pointCoords);
    if (resolved === null) {
      const fallback = canonicalNearestVertex(exteriorRings, pointCoords);
      rtan = fallback;
      ltan = fallback;
    } else {
      rtan = resolved[0];
      ltan = resolved[1];
    }
  }

  return featureCollection([point(rtan.slice()), point(ltan.slice())]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validatePosition(value: unknown, label: string): Position {
  if (!Array.isArray(value) || value.length < 2) {
    throw new Error(`${label} must be a Position with at least 2 coordinates`);
  }
  for (let i = 0; i < value.length; i++) {
    const coord = value[i];
    if (typeof coord !== "number" || !Number.isFinite(coord)) {
      throw new Error(`${label} coordinates must contain only finite numbers`);
    }
  }
  return value as Position;
}

function validateRing(value: unknown): Position[] {
  if (!Array.isArray(value) || value.length < 3) {
    throw new Error("polygon ring must contain at least 3 positions");
  }
  for (let i = 0; i < value.length; i++) {
    validatePosition(value[i], "polygon vertex");
  }
  return value as Position[];
}

function extractPointCoord(pt: Coord): Position {
  if (pt === null || pt === undefined) {
    throw new Error("pt is required");
  }
  if (Array.isArray(pt)) {
    return validatePosition(pt, "pt");
  }
  if (isRecord(pt)) {
    if (pt.type === "Point") {
      return validatePosition(pt.coordinates, "pt");
    }
    if (pt.type === "Feature") {
      const geom = pt.geometry;
      if (isRecord(geom) && geom.type === "Point") {
        return validatePosition(geom.coordinates, "pt");
      }
    }
  }
  throw new Error("pt must be a GeoJSON Point or Position");
}

function extractExteriorRings<T extends Polygon | MultiPolygon>(
  polygon: Feature<T> | T
): Position[][] {
  if (!isRecord(polygon)) {
    throw new Error("polygon must be a GeoJSON Polygon or MultiPolygon");
  }
  let geom: Record<string, unknown> = polygon;
  if (polygon.type === "Feature") {
    if (!isRecord(polygon.geometry)) {
      throw new Error("polygon must be a GeoJSON Polygon or MultiPolygon");
    }
    geom = polygon.geometry;
  }

  if (geom.type === "Polygon") {
    const coords = geom.coordinates;
    if (!Array.isArray(coords) || coords.length === 0) {
      throw new Error("polygon must contain at least one linear ring");
    }
    for (let r = 0; r < coords.length; r++) {
      validateRing(coords[r]);
    }
    return [coords[0] as Position[]];
  }

  if (geom.type === "MultiPolygon") {
    const coords = geom.coordinates;
    if (!Array.isArray(coords) || coords.length === 0) {
      throw new Error("multipolygon must contain at least one polygon");
    }
    const exteriorRings: Position[][] = [];
    for (let p = 0; p < coords.length; p++) {
      const poly = coords[p];
      if (!Array.isArray(poly) || poly.length === 0) {
        throw new Error(
          "each polygon in MultiPolygon must contain at least one linear ring"
        );
      }
      for (let r = 0; r < poly.length; r++) {
        validateRing(poly[r]);
      }
      exteriorRings.push(poly[0] as Position[]);
    }
    return exteriorRings;
  }

  throw new Error("polygon must be a GeoJSON Polygon or MultiPolygon");
}

function floatToDyadic(x: number): Dyadic {
  if (x === 0) {
    return { m: 0n, e: 0 };
  }
  F64_VIEW[0] = x;
  const bits = U64_VIEW[0];
  const neg = bits >> 63n !== 0n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & FRAC_MASK;
  let m: bigint;
  let e: number;
  if (expBits === 0) {
    m = frac;
    e = -1074;
  } else {
    m = IMPLICIT_BIT | frac;
    e = expBits - 1075;
  }
  return { m: neg ? -m : m, e };
}

function addDyadic(a: Dyadic, b: Dyadic): Dyadic {
  if (a.m === 0n) return b;
  if (b.m === 0n) return a;
  if (a.e === b.e) {
    const m = a.m + b.m;
    return m === 0n ? { m: 0n, e: 0 } : { m, e: a.e };
  }
  if (a.e > b.e) {
    const m = (a.m << BigInt(a.e - b.e)) + b.m;
    return m === 0n ? { m: 0n, e: 0 } : { m, e: b.e };
  }
  const m = a.m + (b.m << BigInt(b.e - a.e));
  return m === 0n ? { m: 0n, e: 0 } : { m, e: a.e };
}

function subDyadic(a: Dyadic, b: Dyadic): Dyadic {
  return addDyadic(a, { m: -b.m, e: b.e });
}

function mulDyadic(a: Dyadic, b: Dyadic): Dyadic {
  if (a.m === 0n || b.m === 0n) {
    return { m: 0n, e: 0 };
  }
  return { m: a.m * b.m, e: a.e + b.e };
}

function cmpDyadic(a: Dyadic, b: Dyadic): -1 | 0 | 1 {
  if (a.m === 0n) return b.m === 0n ? 0 : b.m > 0n ? -1 : 1;
  if (b.m === 0n) return a.m > 0n ? 1 : -1;
  if (a.m > 0n && b.m < 0n) return 1;
  if (a.m < 0n && b.m > 0n) return -1;
  let lhs = a.m;
  let rhs = b.m;
  if (a.e > b.e) {
    lhs = a.m << BigInt(a.e - b.e);
  } else if (b.e > a.e) {
    rhs = b.m << BigInt(b.e - a.e);
  }
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

function orient2dSign(a: Position, b: Position, c: Position): -1 | 0 | 1 {
  const dx1 = b[0] - a[0];
  const dy1 = b[1] - a[1];
  const dx2 = c[0] - a[0];
  const dy2 = c[1] - a[1];
  const detLeft = dx1 * dy2;
  const detRight = dx2 * dy1;
  const det = detLeft - detRight;
  const detSum = Math.abs(detLeft) + Math.abs(detRight);
  if (Number.isFinite(detSum) && detSum >= ORIENT_MIN_SCALE) {
    const errBound = ORIENT_ERR_BOUND * detSum;
    if (det > errBound) return 1;
    if (det < -errBound) return -1;
  }
  const ax = floatToDyadic(a[0]);
  const ay = floatToDyadic(a[1]);
  const left = mulDyadic(
    subDyadic(floatToDyadic(b[0]), ax),
    subDyadic(floatToDyadic(c[1]), ay)
  );
  const right = mulDyadic(
    subDyadic(floatToDyadic(c[0]), ax),
    subDyadic(floatToDyadic(b[1]), ay)
  );
  return cmpDyadic(left, right);
}

function samePoint2D(a: Position, b: Position): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function halfPlane(pt: Position, v: Position): 0 | 1 {
  return v[1] > pt[1] || (v[1] === pt[1] && v[0] > pt[0]) ? 0 : 1;
}

function rayCmp(pt: Position, v1: Position, v2: Position): -1 | 0 | 1 {
  const h1 = halfPlane(pt, v1);
  const h2 = halfPlane(pt, v2);
  if (h1 !== h2) {
    return h1 < h2 ? -1 : 1;
  }
  const orient = orient2dSign(pt, v1, v2);
  if (orient > 0) return -1;
  if (orient < 0) return 1;
  return 0;
}

function isCloserOnRay(
  pt: Position,
  candidate: Position,
  current: Position
): boolean {
  if (candidate[0] !== pt[0]) {
    return candidate[0] > pt[0]
      ? candidate[0] < current[0]
      : candidate[0] > current[0];
  }
  return candidate[1] > pt[1]
    ? candidate[1] < current[1]
    : candidate[1] > current[1];
}

function cmpLifted(pt: Position, a: LiftedVertex, b: LiftedVertex): -1 | 0 | 1 {
  if (a.sheet !== b.sheet) {
    return a.sheet < b.sheet ? -1 : 1;
  }
  return rayCmp(pt, a.v, b.v);
}

function isFullTurn(
  pt: Position,
  minItem: LiftedVertex,
  maxItem: LiftedVertex
): boolean {
  const sheetDiff = maxItem.sheet - minItem.sheet;
  if (sheetDiff > 1) return true;
  if (sheetDiff < 1) return false;
  return rayCmp(pt, maxItem.v, minItem.v) >= 0;
}

function advanceSheet(
  pt: Position,
  sheet: number,
  v1: Position,
  v2: Position
): number {
  const orient = orient2dSign(pt, v1, v2);
  if (orient === 0) return sheet;
  const h1 = halfPlane(pt, v1);
  const h2 = halfPlane(pt, v2);
  if (orient > 0 && h1 > h2) return sheet + 1;
  if (orient < 0 && h1 < h2) return sheet - 1;
  return sheet;
}

function normalizeArc(
  pt: Position,
  minV: Position,
  maxV: Position
): CircularArc {
  const wrap = rayCmp(pt, minV, maxV) > 0 ? 1 : 0;
  return {
    start: { sheet: 0, v: minV },
    end: { sheet: wrap, v: maxV },
  };
}

function deduplicateRing(ring: Position[]): Position[] {
  const verts: Position[] = [];
  for (let i = 0; i < ring.length; i++) {
    const v = ring[i];
    if (verts.length === 0 || !samePoint2D(verts[verts.length - 1], v)) {
      verts.push(v);
    }
  }
  if (verts.length > 1 && samePoint2D(verts[verts.length - 1], verts[0])) {
    verts.pop();
  }
  return verts;
}

function liftExteriorRing(ring: Position[], pt: Position): RingLiftResult {
  const verts = deduplicateRing(ring);
  const n = verts.length;

  if (n === 1) {
    if (samePoint2D(verts[0], pt)) {
      return { fullCover: false, arcs: [], spiralFallback: null };
    }
    return {
      fullCover: false,
      arcs: [normalizeArc(pt, verts[0], verts[0])],
      spiralFallback: null,
    };
  }

  let cutIdx = -1;
  const uncut = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v1 = verts[i];
    const v2 = verts[(i + 1) % n];
    const passesThroughPt =
      samePoint2D(v1, pt) ||
      samePoint2D(v2, pt) ||
      (orient2dSign(pt, v1, v2) === 0 &&
        halfPlane(pt, v1) !== halfPlane(pt, v2));
    if (passesThroughPt) {
      if (cutIdx === -1) cutIdx = i;
    } else {
      uncut[i] = 1;
    }
  }

  // Common case: ring does not pass through pt.
  if (cutIdx === -1) {
    let sheet = 0;
    let minItem: LiftedVertex = { sheet: 0, v: verts[0] };
    let maxItem: LiftedVertex = { sheet: 0, v: verts[0] };

    for (let i = 0; i < n; i++) {
      const v1 = verts[i];
      const v2 = verts[(i + 1) % n];
      sheet = advanceSheet(pt, sheet, v1, v2);
      if (i + 1 < n) {
        const cur: LiftedVertex = { sheet, v: v2 };
        const cMin = cmpLifted(pt, cur, minItem);
        if (cMin < 0 || (cMin === 0 && isCloserOnRay(pt, cur.v, minItem.v))) {
          minItem = cur;
        }
        const cMax = cmpLifted(pt, cur, maxItem);
        if (cMax > 0 || (cMax === 0 && isCloserOnRay(pt, cur.v, maxItem.v))) {
          maxItem = cur;
        }
      }
    }

    // Non-zero winding number means pt is enclosed by the ring.
    if (sheet !== 0) {
      return { fullCover: true, arcs: [], spiralFallback: null };
    }

    if (isFullTurn(pt, minItem, maxItem)) {
      return {
        fullCover: true,
        arcs: [],
        spiralFallback: [minItem.v, maxItem.v],
      };
    }

    return {
      fullCover: false,
      arcs: [normalizeArc(pt, minItem.v, maxItem.v)],
      spiralFallback: null,
    };
  }

  // Boundary case: pt lies on one or more vertices/edges of the ring.
  const arcs: CircularArc[] = [];
  let active = false;
  let sheet = 0;
  let prevV: Position = verts[0];
  let minItem: LiftedVertex = { sheet: 0, v: verts[0] };
  let maxItem: LiftedVertex = { sheet: 0, v: verts[0] };

  for (let step = 0; step < n; step++) {
    const idx = (cutIdx + 1 + step) % n;
    const v = verts[idx];
    if (samePoint2D(v, pt)) {
      if (active) {
        if (isFullTurn(pt, minItem, maxItem)) {
          return {
            fullCover: true,
            arcs: [],
            spiralFallback: [minItem.v, maxItem.v],
          };
        }
        arcs.push(normalizeArc(pt, minItem.v, maxItem.v));
        active = false;
      }
      continue;
    }

    if (!active) {
      sheet = 0;
      minItem = { sheet: 0, v };
      maxItem = { sheet: 0, v };
      active = true;
    } else {
      sheet = advanceSheet(pt, sheet, prevV, v);
      const cur: LiftedVertex = { sheet, v };
      const cMin = cmpLifted(pt, cur, minItem);
      if (cMin < 0 || (cMin === 0 && isCloserOnRay(pt, cur.v, minItem.v))) {
        minItem = cur;
      }
      const cMax = cmpLifted(pt, cur, maxItem);
      if (cMax > 0 || (cMax === 0 && isCloserOnRay(pt, cur.v, maxItem.v))) {
        maxItem = cur;
      }
    }
    prevV = v;

    if (uncut[idx] === 0) {
      if (isFullTurn(pt, minItem, maxItem)) {
        return {
          fullCover: true,
          arcs: [],
          spiralFallback: [minItem.v, maxItem.v],
        };
      }
      arcs.push(normalizeArc(pt, minItem.v, maxItem.v));
      active = false;
    }
  }

  return { fullCover: false, arcs, spiralFallback: null };
}

function resolveCircularArcs(
  arcs: CircularArc[],
  pt: Position
): [Position, Position] | null {
  if (arcs.length === 1) {
    return [arcs[0].start.v, arcs[0].end.v];
  }

  arcs.sort((a, b) => {
    const startCmp = rayCmp(pt, a.start.v, b.start.v);
    if (startCmp !== 0) return startCmp;
    return cmpLifted(pt, b.end, a.end);
  });

  const merged: CircularArc[] = [];
  let curStart = arcs[0].start;
  let curEnd = arcs[0].end;

  for (let i = 1; i < arcs.length; i++) {
    const next = arcs[i];
    if (cmpLifted(pt, next.start, curEnd) <= 0) {
      if (
        cmpLifted(pt, next.start, curStart) === 0 &&
        isCloserOnRay(pt, next.start.v, curStart.v)
      ) {
        curStart = next.start;
      }
      const endCmp = cmpLifted(pt, next.end, curEnd);
      if (
        endCmp > 0 ||
        (endCmp === 0 && isCloserOnRay(pt, next.end.v, curEnd.v))
      ) {
        curEnd = next.end;
      }
    } else {
      merged.push({ start: curStart, end: curEnd });
      curStart = next.start;
      curEnd = next.end;
    }
  }
  merged.push({ start: curStart, end: curEnd });

  const last = merged[merged.length - 1];
  if (isFullTurn(pt, last.start, last.end)) {
    return null;
  }

  if (last.end.sheet > 0 && merged.length > 1) {
    let headIdx = 0;
    while (headIdx < merged.length - 1) {
      const first = merged[headIdx];
      const shiftedStart: LiftedVertex = {
        sheet: first.start.sheet + 1,
        v: first.start.v,
      };
      if (cmpLifted(pt, shiftedStart, last.end) > 0) {
        break;
      }
      const shiftedEnd: LiftedVertex = {
        sheet: first.end.sheet + 1,
        v: first.end.v,
      };
      const endCmp = cmpLifted(pt, shiftedEnd, last.end);
      if (
        endCmp > 0 ||
        (endCmp === 0 && isCloserOnRay(pt, shiftedEnd.v, last.end.v))
      ) {
        last.end = shiftedEnd;
      }
      headIdx++;
    }
    if (headIdx > 0) {
      merged.splice(0, headIdx);
    }
    if (isFullTurn(pt, last.start, last.end)) {
      return null;
    }
  }

  if (merged.length === 1) {
    return [merged[0].start.v, merged[0].end.v];
  }

  // Multiple disjoint angular arcs: select the widest open gap on S^1.
  let bestGap: OpenGap | null = null;
  let bestBucket = -1; // 0: < pi, 1: == pi

  for (let i = 0; i < merged.length; i++) {
    const gap: OpenGap = {
      start: merged[i].end.v,
      end: merged[(i + 1) % merged.length].start.v,
    };
    const orient = orient2dSign(pt, gap.start, gap.end);
    if (orient < 0) {
      // Unique reflex gap (> pi): corresponds to exterior of convex hull.
      return [gap.end, gap.start];
    }
    const bucket = orient === 0 ? 1 : 0;
    if (bestGap === null || bucket > bestBucket) {
      bestGap = gap;
      bestBucket = bucket;
    } else if (bucket === bestBucket) {
      let cmp: -1 | 0 | 1;
      if (bucket === 1) {
        cmp = 0;
      } else {
        cmp = compareSmallGapWidth(pt, gap, bestGap);
      }
      if (cmp > 0 || (cmp === 0 && rayCmp(pt, gap.end, bestGap.end) < 0)) {
        bestGap = gap;
      }
    }
  }

  if (bestGap === null) {
    return null;
  }
  return [bestGap.end, bestGap.start];
}

function compareSmallGapWidth(
  pt: Position,
  a: OpenGap,
  b: OpenGap
): -1 | 0 | 1 {
  const aux = a.start[0] - pt[0];
  const auy = a.start[1] - pt[1];
  const avx = a.end[0] - pt[0];
  const avy = a.end[1] - pt[1];
  const bux = b.start[0] - pt[0];
  const buy = b.start[1] - pt[1];
  const bvx = b.end[0] - pt[0];
  const bvy = b.end[1] - pt[1];

  const auLen = Math.hypot(aux, auy);
  const avLen = Math.hypot(avx, avy);
  const buLen = Math.hypot(bux, buy);
  const bvLen = Math.hypot(bvx, bvy);
  const aLen = auLen * avLen;
  const bLen = buLen * bvLen;
  if (
    Number.isFinite(aLen) &&
    Number.isFinite(bLen) &&
    auLen >= ORIENT_MIN_SCALE &&
    avLen >= ORIENT_MIN_SCALE &&
    buLen >= ORIENT_MIN_SCALE &&
    bvLen >= ORIENT_MIN_SCALE &&
    aLen >= ORIENT_MIN_SCALE &&
    bLen >= ORIENT_MIN_SCALE
  ) {
    const cosA = (aux * avx + auy * avy) / aLen;
    const cosB = (bux * bvx + buy * bvy) / bLen;
    if (Number.isFinite(cosA) && Number.isFinite(cosB)) {
      const diff = cosB - cosA;
      if (diff > COS_ERR_BOUND) return 1;
      if (diff < -COS_ERR_BOUND) return -1;
    }
  }

  // Exact dyadic comparison of cos(angleA) vs cos(angleB) on (0, pi).
  const px = floatToDyadic(pt[0]);
  const py = floatToDyadic(pt[1]);
  const dAux = subDyadic(floatToDyadic(a.start[0]), px);
  const dAuy = subDyadic(floatToDyadic(a.start[1]), py);
  const dAvx = subDyadic(floatToDyadic(a.end[0]), px);
  const dAvy = subDyadic(floatToDyadic(a.end[1]), py);
  const dBux = subDyadic(floatToDyadic(b.start[0]), px);
  const dBuy = subDyadic(floatToDyadic(b.start[1]), py);
  const dBvx = subDyadic(floatToDyadic(b.end[0]), px);
  const dBvy = subDyadic(floatToDyadic(b.end[1]), py);

  const dotA = addDyadic(mulDyadic(dAux, dAvx), mulDyadic(dAuy, dAvy));
  const dotB = addDyadic(mulDyadic(dBux, dBvx), mulDyadic(dBuy, dBvy));
  const signA = dotA.m < 0n ? -1 : dotA.m > 0n ? 1 : 0;
  const signB = dotB.m < 0n ? -1 : dotB.m > 0n ? 1 : 0;

  if (signA !== signB) {
    // Smaller cosine means wider angle on (0, pi).
    return signA < signB ? 1 : -1;
  }
  if (signA === 0) {
    return 0;
  }

  const normSqA = mulDyadic(
    addDyadic(mulDyadic(dAux, dAux), mulDyadic(dAuy, dAuy)),
    addDyadic(mulDyadic(dAvx, dAvx), mulDyadic(dAvy, dAvy))
  );
  const normSqB = mulDyadic(
    addDyadic(mulDyadic(dBux, dBux), mulDyadic(dBuy, dBuy)),
    addDyadic(mulDyadic(dBvx, dBvx), mulDyadic(dBvy, dBvy))
  );
  const lhs = mulDyadic(mulDyadic(dotA, dotA), normSqB);
  const rhs = mulDyadic(mulDyadic(dotB, dotB), normSqA);
  const magCmp = cmpDyadic(lhs, rhs);
  if (magCmp === 0) return 0;
  // Positive dots: smaller cos^2 => wider angle. Negative dots: larger cos^2 => wider angle.
  return signA > 0 ? (magCmp < 0 ? 1 : -1) : magCmp > 0 ? 1 : -1;
}

function cmpDistSq(pt: Position, a: Position, b: Position): -1 | 0 | 1 {
  const dax = a[0] - pt[0];
  const day = a[1] - pt[1];
  const dbx = b[0] - pt[0];
  const dby = b[1] - pt[1];
  const da = dax * dax + day * day;
  const db = dbx * dbx + dby * dby;
  const sum = da + db;
  if (Number.isFinite(sum) && sum >= ORIENT_MIN_SCALE) {
    const diff = da - db;
    const errBound = DIST_ERR_BOUND * sum;
    if (diff > errBound) return 1;
    if (diff < -errBound) return -1;
  }
  const px = floatToDyadic(pt[0]);
  const py = floatToDyadic(pt[1]);
  const xA = subDyadic(floatToDyadic(a[0]), px);
  const yA = subDyadic(floatToDyadic(a[1]), py);
  const xB = subDyadic(floatToDyadic(b[0]), px);
  const yB = subDyadic(floatToDyadic(b[1]), py);
  const exactA = addDyadic(mulDyadic(xA, xA), mulDyadic(yA, yA));
  const exactB = addDyadic(mulDyadic(xB, xB), mulDyadic(yB, yB));
  return cmpDyadic(exactA, exactB);
}

function canonicalNearestVertex(
  exteriorRings: Position[][],
  pt: Position
): Position {
  let best: Position = exteriorRings[0][0];
  let bestIsPt = samePoint2D(best, pt);

  for (let r = 0; r < exteriorRings.length; r++) {
    const ring = exteriorRings[r];
    for (let i = 0; i < ring.length; i++) {
      const v = ring[i];
      const vIsPt = samePoint2D(v, pt);
      if (vIsPt) {
        if (!bestIsPt) {
          best = v;
          bestIsPt = true;
        }
        continue;
      }
      if (bestIsPt) continue;
      const dCmp = cmpDistSq(pt, v, best);
      if (dCmp < 0 || (dCmp === 0 && rayCmp(pt, v, best) < 0)) {
        best = v;
      }
    }
  }
  return best;
}

export { polygonTangents };
export default polygonTangents;
