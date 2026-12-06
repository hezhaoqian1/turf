import { distance } from "@turf/distance";
import {
  feature,
  featureCollection,
  isObject,
  point,
  radiansToLength,
  Units,
} from "@turf/helpers";
import {
  Feature,
  FeatureCollection,
  MultiPolygon,
  Point,
  Polygon,
  Position,
} from "geojson";
import { tin } from "@turf/tin";
import { dissolve } from "./lib/turf-dissolve.js";

interface Point2D {
  x: number;
  y: number;
}

interface ExtractedPoint {
  x: number;
  y: number;
  z?: number;
}

interface BoundaryRay {
  to: number;
  isOut: boolean;
  edgeIdx: number;
}

type TriIndex = [number, number, number];

const SPLITTER = 134217729;
const ORIENT_ERR_BOUND = 3.3306690738754716e-16;
const INCIRCLE_ERR_BOUND = 1.1102230246251565e-15;
const TIN_FAST_PATH_MIN_SCALE = 1e-3;

/**
 * Takes a set of {@link Point|points} and returns a concave hull Polygon or MultiPolygon.
 * Internally, this uses [turf-tin](https://github.com/Turfjs/turf-tin) to generate geometries.
 *
 * @function
 * @param {FeatureCollection<Point>} points input points
 * @param {Object} [options={}] Optional parameters
 * @param {number} [options.maxEdge=Infinity] the length (in 'units') of an edge necessary for part of the
 * hull to become concave.
 * @param {Units} [options.units='kilometers'] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}.
 * @returns {Feature<(Polygon|MultiPolygon)>|null} a concave hull (null value is returned if unable to compute hull)
 * @example
 * var points = turf.featureCollection([
 *   turf.point([-63.601226, 44.642643]),
 *   turf.point([-63.591442, 44.651436]),
 *   turf.point([-63.580799, 44.648749]),
 *   turf.point([-63.573589, 44.641788]),
 *   turf.point([-63.587665, 44.64533]),
 *   turf.point([-63.595218, 44.64765])
 * ]);
 * var options = {units: 'miles', maxEdge: 1};
 *
 * var hull = turf.concave(points, options);
 *
 * //addToMap
 * var addToMap = [points, hull]
 */
function concave(
  points: FeatureCollection<Point>,
  options: { maxEdge?: number; units?: Units } = {}
): Feature<Polygon | MultiPolygon> | null {
  if (!isObject(options)) {
    throw new Error("options must be an object");
  }
  if (options.units !== undefined) {
    radiansToLength(0, options.units);
  }
  if (options.maxEdge !== undefined) {
    if (
      typeof options.maxEdge !== "number" ||
      Number.isNaN(options.maxEdge) ||
      options.maxEdge <= 0
    ) {
      throw new Error("maxEdge must be a positive number");
    }
  }
  const maxEdge = options.maxEdge ?? Infinity;

  const extracted = extractUniquePoints(points);
  if (extracted.pts.length < 3) {
    return null;
  }

  const { pts: unwrappedPts, unwrapped } = unwrapAntimeridian(extracted.pts);
  if (unwrappedPts.length < 3) {
    return null;
  }

  const normalized = normalizePoints(unwrappedPts);
  if (!normalized) {
    return null;
  }
  const { pts, normPts, dmax } = normalized;

  const hullArea = convexHullArea(normPts);
  if (hullArea === 0) {
    return null;
  }

  const outCoords: Position[] = pts.map((p) =>
    extracted.allHaveZ ? [p.x, p.y, p.z as number] : [p.x, p.y]
  );
  const keyToIdx = new Map<string, number>();
  for (let i = 0; i < pts.length; i++) {
    keyToIdx.set(coordKey(pts[i].x, pts[i].y), i);
  }

  const distOptions =
    options.units !== undefined ? { units: options.units } : {};

  let triIndices: TriIndex[] | null = null;
  let tinPolys: FeatureCollection<Polygon> | null = null;
  let usedTinFastPath = false;

  if (dmax >= TIN_FAST_PATH_MIN_SCALE) {
    const cleaned = featureCollection(outCoords.map((c) => point(c)));
    const candidateTin = tin(cleaned);
    const verified = verifyTinTriangulation(
      candidateTin,
      normPts,
      keyToIdx,
      hullArea
    );
    if (verified) {
      triIndices = verified;
      tinPolys = candidateTin;
      usedTinFastPath = true;
    }
  }

  if (!triIndices) {
    triIndices = triangulateDelaunay(normPts);
  }

  const keptIndices: TriIndex[] = [];
  const keptFeatures: Array<Feature<Polygon>> = [];
  for (let i = 0; i < triIndices.length; i++) {
    const tri = triIndices[i];
    const pt1 = outCoords[tri[0]];
    const pt2 = outCoords[tri[1]];
    const pt3 = outCoords[tri[2]];
    const dist1 = distance(pt1, pt2, distOptions);
    const dist2 = distance(pt2, pt3, distOptions);
    const dist3 = distance(pt1, pt3, distOptions);
    if (dist1 <= maxEdge && dist2 <= maxEdge && dist3 <= maxEdge) {
      keptIndices.push(tri);
      if (tinPolys) {
        keptFeatures.push(tinPolys.features[i]);
      }
    }
  }

  if (keptIndices.length < 1) {
    return null;
  }

  let geometry: Polygon | MultiPolygon;
  if (usedTinFastPath && !hasPinchVertex(keptIndices, pts.length)) {
    const dissolved = dissolve(
      featureCollection(keptFeatures)
    ) as unknown as MultiPolygon;
    if (dissolved.coordinates.length === 0) {
      return null;
    }
    if (dissolved.coordinates.length === 1) {
      geometry = {
        type: "Polygon",
        coordinates: dissolved.coordinates[0],
      };
    } else {
      geometry = dissolved;
    }
  } else {
    const extractedGeom = extractBoundaryGeometry(
      keptIndices,
      normPts,
      outCoords
    );
    if (!extractedGeom) {
      return null;
    }
    geometry = extractedGeom;
  }

  if (unwrapped) {
    restoreAntimeridianComponents(geometry);
  }

  return feature(geometry);
}

// Normalizes -0 to 0 for stable 2D coordinate keys.
function coordKey(x: number, y: number): string {
  const nx = x === 0 ? 0 : x;
  const ny = y === 0 ? 0 : y;
  return `${nx},${ny}`;
}

// Validates Point features and deduplicates strictly on 2D (x, y).
function extractUniquePoints(points: FeatureCollection<Point>): {
  pts: ExtractedPoint[];
  allHaveZ: boolean;
} {
  if (
    !isObject(points) ||
    points.type !== "FeatureCollection" ||
    !Array.isArray(points.features)
  ) {
    throw new Error("points must be a FeatureCollection");
  }

  const pts: ExtractedPoint[] = [];
  const existing = new Set<string>();
  let allHaveZ = true;

  for (let i = 0; i < points.features.length; i++) {
    const pt = points.features[i];
    if (!pt || !pt.geometry) {
      continue;
    }
    if (
      pt.geometry.type !== "Point" ||
      !Array.isArray(pt.geometry.coordinates) ||
      pt.geometry.coordinates.length < 2
    ) {
      throw new Error("points must only contain Point features");
    }
    const coords = pt.geometry.coordinates;
    const x = coords[0];
    const y = coords[1];
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    ) {
      throw new Error("point coordinates must be finite numbers");
    }
    const hasZ = coords.length >= 3 && coords[2] !== undefined;
    let z: number | undefined;
    if (hasZ) {
      const rawZ = coords[2];
      if (typeof rawZ !== "number" || !Number.isFinite(rawZ)) {
        throw new Error("point coordinates must be finite numbers");
      }
      z = rawZ;
    }

    const key = coordKey(x, y);
    if (!existing.has(key)) {
      existing.add(key);
      if (hasZ) {
        pts.push({ x, y, z });
      } else {
        allHaveZ = false;
        pts.push({ x, y });
      }
    }
  }

  return { pts, allHaveZ: pts.length > 0 && allHaveZ };
}

// Unwraps RFC 7946 [-180, 180] clouds that are strictly more compact across +/-180.
function unwrapAntimeridian(pts: ExtractedPoint[]): {
  pts: ExtractedPoint[];
  unwrapped: boolean;
} {
  let minRaw = Infinity;
  let maxRaw = -Infinity;
  let minShift = Infinity;
  let maxShift = -Infinity;

  for (let i = 0; i < pts.length; i++) {
    const x = pts[i].x;
    if (x < -180 || x > 180) {
      return { pts, unwrapped: false };
    }
    if (x < minRaw) minRaw = x;
    if (x > maxRaw) maxRaw = x;
    const sx = x < 0 ? x + 360 : x;
    if (sx < minShift) minShift = sx;
    if (sx > maxShift) maxShift = sx;
  }

  if (
    minRaw >= 0 ||
    maxRaw <= 0 ||
    maxRaw - minRaw <= 180 ||
    maxShift - minShift >= maxRaw - minRaw
  ) {
    return { pts, unwrapped: false };
  }

  const shifted: ExtractedPoint[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const sx = p.x < 0 ? p.x + 360 : p.x;
    const key = coordKey(sx, p.y);
    if (!seen.has(key)) {
      seen.add(key);
      shifted.push(
        p.z !== undefined ? { x: sx, y: p.y, z: p.z } : { x: sx, y: p.y }
      );
    }
  }

  return { pts: shifted, unwrapped: true };
}

// Shifts [180, 360) components back to [-180, 0) unless any component straddles 180.
function restoreAntimeridianComponents(geometry: Polygon | MultiPolygon): void {
  const polys =
    geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  const minLons: number[] = new Array(polys.length);
  for (let p = 0; p < polys.length; p++) {
    const outer = polys[p][0];
    let minLon = Infinity;
    let maxLon = -Infinity;
    for (let i = 0; i < outer.length; i++) {
      const lon = outer[i][0];
      if (lon < minLon) {
        minLon = lon;
      }
      if (lon > maxLon) {
        maxLon = lon;
      }
    }
    if (minLon < 180 && maxLon > 180) {
      return;
    }
    minLons[p] = minLon;
  }
  for (let p = 0; p < polys.length; p++) {
    if (minLons[p] >= 180) {
      const rings = polys[p];
      for (let r = 0; r < rings.length; r++) {
        const ring = rings[r];
        for (let i = 0; i < ring.length; i++) {
          ring[i][0] -= 360;
        }
      }
    }
  }
}

// Scales by an exact power of 2 without origin subtraction when normal, deduplicating any collapse.
function normalizePoints(
  rawPts: ExtractedPoint[]
): { pts: ExtractedPoint[]; normPts: Point2D[]; dmax: number } | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < rawPts.length; i++) {
    const p = rawPts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const dx = maxX - minX;
  const dy = maxY - minY;
  if (dx === 0 || dy === 0) {
    return null;
  }
  const dmax = dx > dy ? dx : dy;

  const finiteSpan = Number.isFinite(dmax);
  const exp = finiteSpan ? -Math.floor(Math.log2(dmax)) : -1022;
  const subnormalSpan = finiteSpan && exp > 1022;
  const scale = subnormalSpan
    ? Math.pow(2, exp - 512)
    : Math.pow(2, Math.max(exp, -1022));
  const preScale = Math.pow(2, 512);

  const pts: ExtractedPoint[] = [];
  const normPts: Point2D[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawPts.length; i++) {
    const p = rawPts[i];
    const nx = subnormalSpan ? (p.x - minX) * preScale * scale : p.x * scale;
    const ny = subnormalSpan ? (p.y - minY) * preScale * scale : p.y * scale;
    const key = coordKey(nx, ny);
    if (!seen.has(key)) {
      seen.add(key);
      pts.push(p);
      normPts.push({ x: nx, y: ny });
    }
  }
  if (pts.length < 3) {
    return null;
  }
  return { pts, normPts, dmax };
}

// Exact floating-point expansion helpers (Shewchuk 1997).
function twoDiff(a: number, b: number): [number, number] {
  const s = a - b;
  const bv = a - s;
  const err = a - (s + bv) + (bv - b);
  return [err, s];
}

function twoProd(a: number, b: number): [number, number] {
  const p = a * b;
  const ca = SPLITTER * a;
  const ahi = ca - (ca - a);
  const alo = a - ahi;
  const cb = SPLITTER * b;
  const bhi = cb - (cb - b);
  const blo = b - bhi;
  const err = alo * blo - (p - ahi * bhi - alo * bhi - ahi * blo);
  return [err, p];
}

function growExpansion(e: number[], b: number): number[] {
  const h: number[] = [];
  let q = b;
  for (let i = 0; i < e.length; i++) {
    const now = e[i];
    const qNew = q + now;
    const bv = qNew - q;
    const err = q - (qNew - bv) + (now - bv);
    if (err !== 0) {
      h.push(err);
    }
    q = qNew;
  }
  if (q !== 0 || h.length === 0) {
    h.push(q);
  }
  return h;
}

function sumExp(e: number[], f: number[]): number[] {
  let h = e;
  for (let i = 0; i < f.length; i++) {
    if (f[i] !== 0) {
      h = growExpansion(h, f[i]);
    }
  }
  return h;
}

function scaleExp(e: number[], b: number): number[] {
  if (b === 0) {
    return [0];
  }
  let h: number[] = [0];
  for (let i = 0; i < e.length; i++) {
    if (e[i] === 0) continue;
    const [err, prod] = twoProd(e[i], b);
    if (err !== 0) h = growExpansion(h, err);
    if (prod !== 0) h = growExpansion(h, prod);
  }
  return h;
}

function mulExp(e: number[], f: number[]): number[] {
  let h: number[] = [0];
  for (let i = 0; i < f.length; i++) {
    if (f[i] !== 0) {
      h = sumExp(h, scaleExp(e, f[i]));
    }
  }
  return h;
}

function negExp(e: number[]): number[] {
  const out: number[] = new Array(e.length);
  for (let i = 0; i < e.length; i++) {
    out[i] = -e[i];
  }
  return out;
}

// Returns +1 for CCW, -1 for CW, 0 for collinear.
function orient2dExact(a: Point2D, b: Point2D, c: Point2D): number {
  const detLeft = (a.x - c.x) * (b.y - c.y);
  const detRight = (a.y - c.y) * (b.x - c.x);
  const det = detLeft - detRight;
  const detSum = Math.abs(detLeft) + Math.abs(detRight);
  if (Math.abs(det) > ORIENT_ERR_BOUND * detSum) {
    return det > 0 ? 1 : -1;
  }

  const acx = twoDiff(a.x, c.x);
  const acy = twoDiff(a.y, c.y);
  const bcx = twoDiff(b.x, c.x);
  const bcy = twoDiff(b.y, c.y);
  const res = sumExp(mulExp(acx, bcy), negExp(mulExp(acy, bcx)));
  const s = res[res.length - 1];
  return s > 0 ? 1 : s < 0 ? -1 : 0;
}

// For CCW triangle (a, b, c), returns +1 if d is strictly inside circumcircle, 0 on, -1 outside.
function inCircleExact(a: Point2D, b: Point2D, c: Point2D, d: Point2D): number {
  const adx = a.x - d.x;
  const ady = a.y - d.y;
  const bdx = b.x - d.x;
  const bdy = b.y - d.y;
  const cdx = c.x - d.x;
  const cdy = c.y - d.y;

  const bdxcdy = bdx * cdy;
  const cdxbdy = cdx * bdy;
  const alift = adx * adx + ady * ady;

  const cdxady = cdx * ady;
  const adxcdy = adx * cdy;
  const blift = bdx * bdx + bdy * bdy;

  const adxbdy = adx * bdy;
  const bdxady = bdx * ady;
  const clift = cdx * cdx + cdy * cdy;

  const det =
    alift * (bdxcdy - cdxbdy) +
    blift * (cdxady - adxcdy) +
    clift * (adxbdy - bdxady);

  const permanent =
    (Math.abs(bdxcdy) + Math.abs(cdxbdy)) * alift +
    (Math.abs(cdxady) + Math.abs(adxcdy)) * blift +
    (Math.abs(adxbdy) + Math.abs(bdxady)) * clift;

  if (Math.abs(det) > INCIRCLE_ERR_BOUND * permanent) {
    return det > 0 ? 1 : -1;
  }

  const adxE = twoDiff(a.x, d.x);
  const adyE = twoDiff(a.y, d.y);
  const bdxE = twoDiff(b.x, d.x);
  const bdyE = twoDiff(b.y, d.y);
  const cdxE = twoDiff(c.x, d.x);
  const cdyE = twoDiff(c.y, d.y);

  const aliftE = sumExp(mulExp(adxE, adxE), mulExp(adyE, adyE));
  const bliftE = sumExp(mulExp(bdxE, bdxE), mulExp(bdyE, bdyE));
  const cliftE = sumExp(mulExp(cdxE, cdxE), mulExp(cdyE, cdyE));

  const bcE = sumExp(mulExp(bdxE, cdyE), negExp(mulExp(cdxE, bdyE)));
  const caE = sumExp(mulExp(cdxE, adyE), negExp(mulExp(adxE, cdyE)));
  const abE = sumExp(mulExp(adxE, bdyE), negExp(mulExp(bdxE, adyE)));

  const res = sumExp(
    sumExp(mulExp(aliftE, bcE), mulExp(bliftE, caE)),
    mulExp(cliftE, abE)
  );
  const s = res[res.length - 1];
  return s > 0 ? 1 : s < 0 ? -1 : 0;
}

// Computes convex hull area on normalized coordinates; returns 0 if collinear.
function convexHullArea(pts: Point2D[]): number {
  const n = pts.length;
  if (n < 3) return 0;

  const order: number[] = new Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => pts[a].x - pts[b].x || pts[a].y - pts[b].y);

  const lower: number[] = [];
  for (let i = 0; i < n; i++) {
    const idx = order[i];
    while (
      lower.length >= 2 &&
      orient2dExact(
        pts[lower[lower.length - 2]],
        pts[lower[lower.length - 1]],
        pts[idx]
      ) <= 0
    ) {
      lower.pop();
    }
    lower.push(idx);
  }

  const upper: number[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const idx = order[i];
    while (
      upper.length >= 2 &&
      orient2dExact(
        pts[upper[upper.length - 2]],
        pts[upper[upper.length - 1]],
        pts[idx]
      ) <= 0
    ) {
      upper.pop();
    }
    upper.push(idx);
  }

  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  if (hull.length < 3) return 0;

  const o = pts[hull[0]];
  let area2 = 0;
  for (let i = 1; i < hull.length - 1; i++) {
    const a = pts[hull[i]];
    const b = pts[hull[i + 1]];
    area2 += (a.x - o.x) * (b.y - o.y) - (b.x - o.x) * (a.y - o.y);
  }
  return Math.abs(area2) * 0.5;
}

// Verifies @turf/tin output is a valid, non-overlapping CW planar triangulation covering Conv(P).
function verifyTinTriangulation(
  tinPolys: FeatureCollection<Polygon>,
  normPts: Point2D[],
  keyToIdx: Map<string, number>,
  hullArea: number
): TriIndex[] | null {
  const n = normPts.length;
  const features = tinPolys.features;
  if (features.length < 1 || features.length > 2 * n - 5) {
    return null;
  }

  const tris: TriIndex[] = new Array(features.length);
  const halfEdges = new Set<number>();
  const visited = new Uint8Array(n);
  let visitedCount = 0;
  let triArea2Sum = 0;

  for (let i = 0; i < features.length; i++) {
    const ring = features[i].geometry.coordinates[0];
    if (!ring || ring.length < 3) return null;
    const ia = keyToIdx.get(coordKey(ring[0][0], ring[0][1]));
    const ib = keyToIdx.get(coordKey(ring[1][0], ring[1][1]));
    const ic = keyToIdx.get(coordKey(ring[2][0], ring[2][1]));
    if (ia === undefined || ib === undefined || ic === undefined) {
      return null;
    }

    const a = normPts[ia];
    const b = normPts[ib];
    const c = normPts[ic];
    if (orient2dExact(a, b, c) >= 0) {
      return null;
    }
    triArea2Sum += (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

    const e1 = ia * n + ib;
    const e2 = ib * n + ic;
    const e3 = ic * n + ia;
    if (halfEdges.has(e1) || halfEdges.has(e2) || halfEdges.has(e3)) {
      return null;
    }
    halfEdges.add(e1);
    halfEdges.add(e2);
    halfEdges.add(e3);

    if (visited[ia] === 0) {
      visited[ia] = 1;
      visitedCount++;
    }
    if (visited[ib] === 0) {
      visited[ib] = 1;
      visitedCount++;
    }
    if (visited[ic] === 0) {
      visited[ic] = 1;
      visitedCount++;
    }

    tris[i] = [ia, ib, ic];
  }

  if (visitedCount !== n) {
    return null;
  }

  const bNext = new Map<number, number>();
  let bCount = 0;
  for (const edge of halfEdges) {
    const u = Math.floor(edge / n);
    const v = edge - u * n;
    if (!halfEdges.has(v * n + u)) {
      if (bNext.has(u)) {
        return null;
      }
      bNext.set(u, v);
      bCount++;
    }
  }

  if (bCount < 3 || features.length !== 2 * n - bCount - 2) {
    return null;
  }

  const start = bNext.keys().next().value as number;
  const origin = normPts[start];
  let cur = start;
  const cycle: number[] = [];
  let cycleArea2 = 0;
  const seen = new Set<number>();
  while (!seen.has(cur)) {
    seen.add(cur);
    cycle.push(cur);
    const nxt = bNext.get(cur);
    if (nxt === undefined) return null;
    const pCur = normPts[cur];
    const pNxt = normPts[nxt];
    cycleArea2 +=
      (pCur.x - origin.x) * (pNxt.y - origin.y) -
      (pNxt.x - origin.x) * (pCur.y - origin.y);
    cur = nxt;
  }
  if (cur !== start || cycle.length !== bCount) {
    return null;
  }
  for (let i = 0; i < bCount; i++) {
    const a = normPts[cycle[(i - 1 + bCount) % bCount]];
    const b = normPts[cycle[i]];
    const c = normPts[cycle[(i + 1) % bCount]];
    if (orient2dExact(a, b, c) > 0) {
      return null;
    }
  }

  const triArea = -triArea2Sum * 0.5;
  const cycleArea = -cycleArea2 * 0.5;
  const tol = 1e-7 * hullArea;
  if (
    Math.abs(triArea - hullArea) > tol ||
    Math.abs(cycleArea - hullArea) > tol
  ) {
    return null;
  }

  return tris;
}

// Lexicographic sweep-line planar triangulation + exact-predicate Lawson edge flipping.
function triangulateDelaunay(pts: Point2D[]): TriIndex[] {
  const n = pts.length;
  if (n < 3) return [];

  const order: number[] = new Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => pts[a].x - pts[b].x || pts[a].y - pts[b].y);

  const uniqueOrder: number[] = [order[0]];
  for (let i = 1; i < n; i++) {
    const prev = pts[order[i - 1]];
    const cur = pts[order[i]];
    if (cur.x !== prev.x || cur.y !== prev.y) {
      uniqueOrder.push(order[i]);
    }
  }
  const mCount = uniqueOrder.length;
  if (mCount < 3) return [];

  let k = 2;
  let orient = 0;
  while (k < mCount) {
    orient = orient2dExact(
      pts[uniqueOrder[0]],
      pts[uniqueOrder[1]],
      pts[uniqueOrder[k]]
    );
    if (orient !== 0) break;
    k++;
  }
  if (orient === 0) {
    return [];
  }

  const tris: number[] = [];
  const twin: number[] = [];

  function nextHalf(e: number): number {
    return e % 3 === 2 ? e - 2 : e + 1;
  }

  function prevHalf(e: number): number {
    return e % 3 === 0 ? e + 2 : e - 1;
  }

  function addTri(
    a: number,
    b: number,
    c: number,
    tAB: number,
    tBC: number,
    tCA: number
  ): number {
    const e0 = tris.length;
    tris.push(a, b, c);
    twin.push(tAB, tBC, tCA);
    if (tAB !== -1) twin[tAB] = e0;
    if (tBC !== -1) twin[tBC] = e0 + 1;
    if (tCA !== -1) twin[tCA] = e0 + 2;
    return e0;
  }

  const hullNext = new Int32Array(n).fill(-1);
  const hullPrev = new Int32Array(n).fill(-1);
  const hullTri = new Int32Array(n).fill(-1);

  const pk = uniqueOrder[k];
  if (orient > 0) {
    let prevShared = -1;
    for (let i = 0; i < k - 1; i++) {
      const u = uniqueOrder[i];
      const v = uniqueOrder[i + 1];
      const e0 = addTri(u, v, pk, -1, -1, prevShared);
      hullNext[u] = v;
      hullPrev[v] = u;
      hullTri[u] = e0;
      if (i === 0) {
        hullNext[pk] = u;
        hullPrev[u] = pk;
        hullTri[pk] = e0 + 2;
      }
      if (i === k - 2) {
        hullNext[v] = pk;
        hullPrev[pk] = v;
        hullTri[v] = e0 + 1;
      }
      prevShared = e0 + 1;
    }
  } else {
    let prevShared = -1;
    for (let i = 0; i < k - 1; i++) {
      const u = uniqueOrder[i];
      const v = uniqueOrder[i + 1];
      const e0 = addTri(v, u, pk, -1, prevShared, -1);
      hullNext[v] = u;
      hullPrev[u] = v;
      hullTri[v] = e0;
      if (i === 0) {
        hullNext[u] = pk;
        hullPrev[pk] = u;
        hullTri[u] = e0 + 1;
      }
      if (i === k - 2) {
        hullNext[pk] = v;
        hullPrev[v] = pk;
        hullTri[pk] = e0 + 2;
      }
      prevShared = e0 + 2;
    }
  }

  let lastHullVert = pk;
  for (let m = k + 1; m < mCount; m++) {
    const p = uniqueOrder[m];
    let start = lastHullVert;
    let end = lastHullVert;

    while (orient2dExact(pts[end], pts[hullNext[end]], pts[p]) < 0) {
      end = hullNext[end];
    }
    while (orient2dExact(pts[hullPrev[start]], pts[start], pts[p]) < 0) {
      start = hullPrev[start];
    }
    if (start === end) {
      continue;
    }

    let u = start;
    let prevRightEdge = -1;
    let startEdge = -1;
    let endEdge = -1;
    while (u !== end) {
      const v = hullNext[u];
      const e0 = addTri(v, u, p, hullTri[u], prevRightEdge, -1);
      if (u === start) {
        startEdge = e0 + 1;
      }
      prevRightEdge = e0 + 2;
      if (v === end) {
        endEdge = e0 + 2;
      }
      u = v;
    }

    hullNext[start] = p;
    hullPrev[p] = start;
    hullTri[start] = startEdge;
    hullNext[p] = end;
    hullPrev[end] = p;
    hullTri[p] = endEdge;
    lastHullVert = p;
  }

  // Lawson edge-flipping with exact inCircle/orient2d predicates.
  const numEdges = tris.length;
  const inStack = new Uint8Array(numEdges);
  const stack: number[] = [];
  for (let e = 0; e < numEdges; e++) {
    if (twin[e] !== -1 && e < twin[e]) {
      stack.push(e);
      inStack[e] = 1;
    }
  }

  while (stack.length > 0) {
    const e = stack.pop() as number;
    inStack[e] = 0;
    const t = twin[e];
    if (t === -1) continue;

    const e1 = nextHalf(e);
    const e2 = prevHalf(e);
    const t1 = nextHalf(t);
    const t2 = prevHalf(t);

    const a = tris[e];
    const b = tris[e1];
    const c = tris[e2];
    const d = tris[t2];

    if (
      inCircleExact(pts[a], pts[b], pts[c], pts[d]) > 0 &&
      orient2dExact(pts[d], pts[c], pts[a]) > 0 &&
      orient2dExact(pts[c], pts[d], pts[b]) > 0
    ) {
      const twE1 = twin[e1];
      const twE2 = twin[e2];
      const twT1 = twin[t1];
      const twT2 = twin[t2];

      tris[e] = d;
      twin[e] = t;
      tris[e1] = c;
      twin[e1] = twE2;
      tris[e2] = a;
      twin[e2] = twT1;

      tris[t] = c;
      twin[t] = e;
      tris[t1] = d;
      twin[t1] = twT2;
      tris[t2] = b;
      twin[t2] = twE1;

      if (twE2 !== -1) twin[twE2] = e1;
      if (twT1 !== -1) twin[twT1] = e2;
      if (twT2 !== -1) twin[twT2] = t1;
      if (twE1 !== -1) twin[twE1] = t2;

      const checkEdges = [e1, e2, t1, t2];
      for (let i = 0; i < 4; i++) {
        const ce = checkEdges[i];
        if (twin[ce] !== -1 && inStack[ce] === 0) {
          stack.push(ce);
          inStack[ce] = 1;
        }
      }
    }
  }

  // Emit triangles clockwise (a, c, b) to match @turf/tin winding.
  const result: TriIndex[] = [];
  for (let i = 0; i < tris.length; i += 3) {
    result.push([tris[i], tris[i + 2], tris[i + 1]]);
  }
  return result;
}

// Returns true if any boundary vertex has out-degree > 1 (pinch vertex).
function hasPinchVertex(tris: TriIndex[], n: number): boolean {
  const halfEdges = new Set<number>();
  for (let i = 0; i < tris.length; i++) {
    const [a, b, c] = tris[i];
    halfEdges.add(a * n + b);
    halfEdges.add(b * n + c);
    halfEdges.add(c * n + a);
  }
  const seenOut = new Uint8Array(n);
  for (const edge of halfEdges) {
    const u = Math.floor(edge / n);
    const v = edge - u * n;
    if (!halfEdges.has(v * n + u)) {
      if (seenOut[u] !== 0) {
        return true;
      }
      seenOut[u] = 1;
    }
  }
  return false;
}

// Extracts OGC-valid Polygon/MultiPolygon rings by edge-connected components and hug-void turns.
function extractBoundaryGeometry(
  keptTris: TriIndex[],
  normPts: Point2D[],
  outCoords: Position[]
): Polygon | MultiPolygon | null {
  const n = normPts.length;
  const tCount = keptTris.length;

  // Map undirected edges to adjacent kept triangles for edge-connected BFS.
  const edgeToTri = new Map<number, number>();
  const adj: number[][] = Array.from({ length: tCount }, () => []);

  for (let ti = 0; ti < tCount; ti++) {
    const [a, b, c] = keptTris[ti];
    const edges: Array<[number, number]> = [
      [a, b],
      [b, c],
      [c, a],
    ];
    for (let k = 0; k < 3; k++) {
      const u = edges[k][0];
      const v = edges[k][1];
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
      const key = lo * n + hi;
      const other = edgeToTri.get(key);
      if (other !== undefined) {
        adj[ti].push(other);
        adj[other].push(ti);
      } else {
        edgeToTri.set(key, ti);
      }
    }
  }

  const visited = new Uint8Array(tCount);
  const polygons: Position[][][] = [];

  for (let startTri = 0; startTri < tCount; startTri++) {
    if (visited[startTri] !== 0) continue;

    // Gather one edge-connected component of triangles.
    const comp: number[] = [startTri];
    visited[startTri] = 1;
    for (let head = 0; head < comp.length; head++) {
      const cur = comp[head];
      const neighbors = adj[cur];
      for (let j = 0; j < neighbors.length; j++) {
        const nb = neighbors[j];
        if (visited[nb] === 0) {
          visited[nb] = 1;
          comp.push(nb);
        }
      }
    }

    // Cancel opposite interior half-edges within this component.
    const compHalfEdges = new Set<number>();
    for (let i = 0; i < comp.length; i++) {
      const [a, b, c] = keptTris[comp[i]];
      compHalfEdges.add(a * n + b);
      compHalfEdges.add(b * n + c);
      compHalfEdges.add(c * n + a);
    }

    const bFrom: number[] = [];
    const bTo: number[] = [];
    const incident = new Map<number, BoundaryRay[]>();

    for (const edge of compHalfEdges) {
      const u = Math.floor(edge / n);
      const v = edge - u * n;
      if (compHalfEdges.has(v * n + u)) continue;
      const idx = bFrom.length;
      bFrom.push(u);
      bTo.push(v);

      let uRays = incident.get(u);
      if (!uRays) {
        uRays = [];
        incident.set(u, uRays);
      }
      uRays.push({ to: v, isOut: true, edgeIdx: idx });

      let vRays = incident.get(v);
      if (!vRays) {
        vRays = [];
        incident.set(v, vRays);
      }
      vRays.push({ to: u, isOut: false, edgeIdx: idx });
    }

    // Pair each incoming boundary edge with its hug-void (CW-adjacent) outgoing edge.
    const nextEdge = new Int32Array(bFrom.length).fill(-1);
    for (const [v, rays] of incident) {
      if (rays.length === 2) {
        const inRay = rays[0].isOut ? rays[1] : rays[0];
        const outRay = rays[0].isOut ? rays[0] : rays[1];
        nextEdge[inRay.edgeIdx] = outRay.edgeIdx;
      } else {
        const center = normPts[v];
        rays.sort((r1, r2) => {
          const p1 = normPts[r1.to];
          const p2 = normPts[r2.to];
          const dx1 = p1.x - center.x;
          const dy1 = p1.y - center.y;
          const dx2 = p2.x - center.x;
          const dy2 = p2.y - center.y;
          const hp1 = dy1 > 0 || (dy1 === 0 && dx1 > 0) ? 0 : 1;
          const hp2 = dy2 > 0 || (dy2 === 0 && dx2 > 0) ? 0 : 1;
          if (hp1 !== hp2) return hp1 - hp2;
          return -orient2dExact(center, p1, p2);
        });
        const len = rays.length;
        for (let i = 0; i < len; i++) {
          if (!rays[i].isOut) {
            const cwNeighbor = rays[(i - 1 + len) % len];
            nextEdge[rays[i].edgeIdx] = cwNeighbor.edgeIdx;
          }
        }
      }
    }

    // Trace all closed simple rings and separate exterior (CW) from holes (CCW).
    const used = new Uint8Array(bFrom.length);
    let exterior: Position[] | null = null;
    const holes: Position[][] = [];

    for (let e = 0; e < bFrom.length; e++) {
      if (used[e] !== 0) continue;
      const ringIndices: number[] = [];
      let cur = e;
      while (used[cur] === 0) {
        used[cur] = 1;
        ringIndices.push(bFrom[cur]);
        cur = nextEdge[cur];
      }

      const rLen = ringIndices.length;
      let minPos = 0;
      for (let i = 1; i < rLen; i++) {
        const curPt = normPts[ringIndices[i]];
        const bestPt = normPts[ringIndices[minPos]];
        if (
          curPt.x < bestPt.x ||
          (curPt.x === bestPt.x && curPt.y < bestPt.y)
        ) {
          minPos = i;
        }
      }
      const prevPt = normPts[ringIndices[(minPos - 1 + rLen) % rLen]];
      const minPt = normPts[ringIndices[minPos]];
      const nextPt = normPts[ringIndices[(minPos + 1) % rLen]];
      const isExterior = orient2dExact(prevPt, minPt, nextPt) < 0;

      const ring: Position[] = new Array(rLen + 1);
      for (let i = 0; i < rLen; i++) {
        ring[i] = outCoords[ringIndices[i]].slice();
      }
      ring[rLen] = outCoords[ringIndices[0]].slice();

      if (isExterior) {
        exterior = ring;
      } else {
        holes.push(ring);
      }
    }

    if (exterior) {
      polygons.push([exterior, ...holes]);
    }
  }

  if (polygons.length === 0) {
    return null;
  }
  if (polygons.length === 1) {
    return {
      type: "Polygon",
      coordinates: polygons[0],
    };
  }
  return {
    type: "MultiPolygon",
    coordinates: polygons,
  };
}

export { concave };
export default concave;
