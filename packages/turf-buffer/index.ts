import { center } from "@turf/center";
// @ts-expect-error We're hopefully dropping @turf/jsts entirely soon, so lets just go without types for now
import jsts from "@turf/jsts";
import { featureEach } from "@turf/meta";
import { geoAzimuthalEquidistant, GeoProjection } from "d3-geo";
import {
  feature,
  featureCollection,
  radiansToLength,
  lengthToRadians,
  earthRadius,
  factors,
  Units,
} from "@turf/helpers";
import {
  Feature,
  FeatureCollection,
  Geometry,
  GeometryCollection,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";

const { BufferOp, GeoJSONReader, GeoJSONWriter } = jsts;

// Cap quadrant segments (100,000 = 400,000 vertices/circle, beyond JSTS vertex snapping limits)
const MAX_STEPS = 100000;

// Cap buffer distance at 1e12 m (25,000x Earth circumference) to prevent JSTS float absorption/overflow crashes
const MAX_BUFFER_DISTANCE_METERS = 1e12;

// Cap positive buffer radius below quarter Earth circumference (~10,007.557 km);
// radii >= pi * R / 2 exceed a hemisphere and invert winding around the antipode in planar lon/lat
const MAX_BUFFER_RADIUS_METERS = (Math.PI * earthRadius) / 2;

const HALF_PI = Math.PI / 2;
const TWO_PI = 2 * Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const POLE_BOUNDARY_EPS = 1e-12;
const DENSIFY_STEPS_DEG: readonly number[] = [1.0, 0.25, 0.0625];
const MAX_DENSIFIED_VERTICES = 20000;
const MAX_ADAPTIVE_ROUNDS = 24;
const MAX_WIDE_SPLIT_DEPTH = 8;

// 5-point Gauss-Legendre quadrature nodes and weights on [0, 1] for exact AEQD spherical area
const GL5_NODES: readonly number[] = [
  0.046910077030668004, 0.23076534494715845, 0.5, 0.7692346550528415,
  0.953089922969332,
];
const GL5_WEIGHTS: readonly number[] = [
  0.11846344252809454, 0.23931433524968324, 0.28444444444444444,
  0.23931433524968324, 0.11846344252809454,
];

// Recursively verifies every coordinate array is non-empty and all position dimensions are finite numbers
function hasValidCoordinates(coords: unknown): boolean {
  if (!Array.isArray(coords) || coords.length === 0) return false;
  if (!(0 in coords)) return false;
  if (typeof coords[0] === "number") {
    if (coords.length < 2) return false;
    for (let i = 0; i < coords.length; i++) {
      if (
        !(i in coords) ||
        typeof coords[i] !== "number" ||
        !Number.isFinite(coords[i])
      ) {
        return false;
      }
    }
    return true;
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords) || !hasValidCoordinates(coords[i])) return false;
  }
  return true;
}

// Validates a Polygon/MultiPolygon LinearRing has >= 4 positions and matching start/end XY coordinates
function validateLinearRing(ring: unknown): void {
  if (!Array.isArray(ring) || ring.length < 4) {
    throw new Error(
      "Each LinearRing of a Polygon must have 4 or more Positions."
    );
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (
    !Array.isArray(first) ||
    !Array.isArray(last) ||
    typeof first[0] !== "number" ||
    typeof last[0] !== "number" ||
    first[0] !== last[0] ||
    first[1] !== last[1]
  ) {
    throw new Error("First and last Position are not equivalent.");
  }
}

// Validates Polygon/MultiPolygon ring structure and LineString/MultiLineString minimum vertex counts
function validateGeometryStructure(geometry: Geometry): void {
  switch (geometry.type) {
    case "Polygon": {
      for (let i = 0; i < geometry.coordinates.length; i++) {
        validateLinearRing(geometry.coordinates[i]);
      }
      break;
    }
    case "MultiPolygon": {
      for (let i = 0; i < geometry.coordinates.length; i++) {
        const poly = geometry.coordinates[i];
        if (!Array.isArray(poly)) {
          throw new Error(
            "Each LinearRing of a Polygon must have 4 or more Positions."
          );
        }
        for (let j = 0; j < poly.length; j++) {
          validateLinearRing(poly[j]);
        }
      }
      break;
    }
    case "LineString": {
      if (
        geometry.coordinates.length < 2 ||
        !Array.isArray(geometry.coordinates[0])
      ) {
        throw new Error(
          "coordinates must be an array of two or more positions"
        );
      }
      break;
    }
    case "MultiLineString": {
      for (let i = 0; i < geometry.coordinates.length; i++) {
        const line = geometry.coordinates[i];
        if (
          !Array.isArray(line) ||
          line.length < 2 ||
          !Array.isArray(line[0])
        ) {
          throw new Error(
            "coordinates must be an array of two or more positions"
          );
        }
      }
      break;
    }
  }
}

// Recursively verifies every projected coordinate lies strictly inside the AEQD open disk (< pi * earthRadius)
function isWithinAzimuthalDisk(
  coords: unknown,
  tx: number,
  ty: number
): boolean {
  if (!Array.isArray(coords) || coords.length === 0) return false;
  if (typeof coords[0] === "number") {
    if (
      coords.length < 2 ||
      !Number.isFinite(coords[0]) ||
      typeof coords[1] !== "number" ||
      !Number.isFinite(coords[1])
    ) {
      return false;
    }
    const rx = (coords[0] - tx) / earthRadius;
    const ry = (ty - coords[1]) / earthRadius;
    return Math.hypot(rx, ry) < Math.PI;
  }
  for (let i = 0; i < coords.length; i++) {
    if (!isWithinAzimuthalDisk(coords[i], tx, ty)) return false;
  }
  return true;
}

// Smooth spherical area weight (1 - cos(rho)) / rho^2 on the AEQD open disk (limit 0.5 at rho = 0)
function aeqdAreaWeight(rho2: number): number {
  if (rho2 < 1e-8) {
    return 0.5 - rho2 / 24 + (rho2 * rho2) / 720;
  }
  const rho = Math.sqrt(rho2);
  const halfSin = Math.sin(0.5 * rho);
  return (2 * halfSin * halfSin) / rho2;
}

// Computes exact signed spherical solid angle of a projected AEQD ring via shifted Stokes' theorem
function aeqdRingSphericalArea(
  ring: Position[],
  tx: number,
  ty: number
): number {
  if (ring.length < 4) return 0;
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  const rx0 = (x0 - tx) / earthRadius;
  const ry0 = (ty - y0) / earthRadius;
  const w0 = aeqdAreaWeight(rx0 * rx0 + ry0 * ry0);
  let total = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const u1 = (ring[i][0] - x0) / earthRadius;
    const v1 = (y0 - ring[i][1]) / earthRadius;
    const u2 = (ring[i + 1][0] - x0) / earthRadius;
    const v2 = (y0 - ring[i + 1][1]) / earthRadius;
    const crossLocal = u1 * v2 - v1 * u2;
    const crossShift = rx0 * (v2 - v1) - ry0 * (u2 - u1);
    if (crossLocal === 0 && crossShift === 0) continue;
    const du = u2 - u1;
    const dv = v2 - v1;
    let avgW = 0;
    let avgDW = 0;
    for (let k = 0; k < 5; k++) {
      const t = GL5_NODES[k];
      const rx = rx0 + u1 + du * t;
      const ry = ry0 + v1 + dv * t;
      const wt = aeqdAreaWeight(rx * rx + ry * ry);
      avgW += GL5_WEIGHTS[k] * wt;
      avgDW += GL5_WEIGHTS[k] * (wt - w0);
    }
    total += crossLocal * avgW + crossShift * avgDW;
  }
  return total;
}

// Tests whether math-AEQD point (px, py) in radians lies strictly inside projRing
function pointStrictlyInAeqdRing(
  px: number,
  py: number,
  projRing: Position[],
  tx: number,
  ty: number
): boolean {
  const eps2 = POLE_BOUNDARY_EPS * POLE_BOUNDARY_EPS;
  let winding = 0;
  for (let i = 0; i < projRing.length - 1; i++) {
    const x1 = (projRing[i][0] - tx) / earthRadius;
    const y1 = (ty - projRing[i][1]) / earthRadius;
    const x2 = (projRing[i + 1][0] - tx) / earthRadius;
    const y2 = (ty - projRing[i + 1][1]) / earthRadius;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    let d2: number;
    if (len2 === 0) {
      const ex = px - x1;
      const ey = py - y1;
      d2 = ex * ex + ey * ey;
    } else {
      let t = ((px - x1) * dx + (py - y1) * dy) / len2;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const ex = px - (x1 + t * dx);
      const ey = py - (y1 + t * dy);
      d2 = ex * ex + ey * ey;
    }
    if (d2 <= eps2) return false;
    const cross = dx * (py - y1) - (px - x1) * dy;
    if (y1 <= py) {
      if (y2 > py && cross > 0) winding++;
    } else {
      if (y2 <= py && cross < 0) winding--;
    }
  }
  return winding !== 0;
}

// Checks whether a projected AEQD ring strictly encloses both North and South Poles
function aeqdRingEnclosesBothPoles(
  projRing: Position[],
  lat0: number,
  tx: number,
  ty: number
): boolean {
  const phi0 = lat0 * DEG_TO_RAD;
  if (
    phi0 <= -HALF_PI + POLE_BOUNDARY_EPS ||
    phi0 >= HALF_PI - POLE_BOUNDARY_EPS
  ) {
    return false;
  }
  return (
    pointStrictlyInAeqdRing(0, HALF_PI - phi0, projRing, tx, ty) &&
    pointStrictlyInAeqdRing(0, -(HALF_PI + phi0), projRing, tx, ty)
  );
}

// Checks if an unprojected non-antimeridian outer ring inverted to CW winding around the antipode
function isInvertedOuterRing(ring: Position[]): boolean {
  if (ring.length < 4) return false;
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let maxLonJump = 0;
  let twiceArea = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const x1 = ring[i][0];
    const y1 = ring[i][1];
    const x2 = ring[i + 1][0];
    const y2 = ring[i + 1][1];
    const lonJump = Math.abs(x2 - x1);
    if (lonJump > maxLonJump) maxLonJump = lonJump;
    twiceArea += (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  }
  return maxLonJump <= 180 && twiceArea < 0;
}

// Computes maximum AEQD angular radius (in radians) over all vertices of a projected ring
function maxRingRho(projRing: Position[], tx: number, ty: number): number {
  let maxRho = 0;
  for (let i = 0; i < projRing.length; i++) {
    const rho = Math.hypot(
      (projRing[i][0] - tx) / earthRadius,
      (ty - projRing[i][1]) / earthRadius
    );
    if (rho > maxRho) maxRho = rho;
  }
  return maxRho;
}

// Longitude-invariant AEQD check for outer rings that overflow a hemisphere (>= 2*pi sr)
// or strictly enclose both poles in the AEQD open disk
function isHemisphereOverflowRing(
  projRing: Position[],
  lat0: number,
  tx: number,
  ty: number
): boolean {
  if (projRing.length < 4) return false;
  // Fast path: a ring strictly inside the open front hemisphere (rho < pi/2) is geodesically
  // contained in a hemisphere (< 2*pi sr) and cannot enclose both antipodal poles
  if (maxRingRho(projRing, tx, ty) < HALF_PI) return false;

  return (
    Math.abs(aeqdRingSphericalArea(projRing, tx, ty)) >= TWO_PI ||
    aeqdRingEnclosesBothPoles(projRing, lat0, tx, ty)
  );
}

// Returns true if an exterior ring of a Polygon/MultiPolygon overflows a hemisphere
// or strictly encloses both poles in the AEQD open disk
function hasHemisphereOverflow(
  type: string,
  projCoordinates: unknown,
  lat0: number,
  tx: number,
  ty: number
): boolean {
  if (
    type === "Polygon" &&
    Array.isArray(projCoordinates) &&
    projCoordinates.length > 0 &&
    Array.isArray(projCoordinates[0])
  ) {
    return isHemisphereOverflowRing(
      projCoordinates[0] as Position[],
      lat0,
      tx,
      ty
    );
  }
  if (type === "MultiPolygon" && Array.isArray(projCoordinates)) {
    for (let i = 0; i < projCoordinates.length; i++) {
      const projPoly = projCoordinates[i];
      if (
        Array.isArray(projPoly) &&
        projPoly.length > 0 &&
        Array.isArray(projPoly[0])
      ) {
        if (isHemisphereOverflowRing(projPoly[0] as Position[], lat0, tx, ty)) {
          return true;
        }
      }
    }
  }
  return false;
}

// Post-repair check: returns true if an exterior ring reaching rho >= pi/2 still seam-wraps
// CW in planar lon/lat after unprojected output repair
function hasAntipodalInvertedOuterRing(
  type: string,
  projCoordinates: unknown,
  unprojCoordinates: unknown,
  tx: number,
  ty: number
): boolean {
  if (
    type === "Polygon" &&
    Array.isArray(projCoordinates) &&
    Array.isArray(unprojCoordinates) &&
    projCoordinates.length > 0 &&
    unprojCoordinates.length > 0 &&
    Array.isArray(projCoordinates[0]) &&
    Array.isArray(unprojCoordinates[0])
  ) {
    const projRing = projCoordinates[0] as Position[];
    const unprojRing = unprojCoordinates[0] as Position[];
    return (
      projRing.length >= 4 &&
      maxRingRho(projRing, tx, ty) >= HALF_PI &&
      isInvertedOuterRing(unprojRing)
    );
  }
  if (
    type === "MultiPolygon" &&
    Array.isArray(projCoordinates) &&
    Array.isArray(unprojCoordinates)
  ) {
    const count = Math.min(projCoordinates.length, unprojCoordinates.length);
    for (let i = 0; i < count; i++) {
      const projPoly = projCoordinates[i];
      const unprojPoly = unprojCoordinates[i];
      if (
        Array.isArray(projPoly) &&
        Array.isArray(unprojPoly) &&
        projPoly.length > 0 &&
        unprojPoly.length > 0 &&
        Array.isArray(projPoly[0]) &&
        Array.isArray(unprojPoly[0])
      ) {
        const projRing = projPoly[0] as Position[];
        const unprojRing = unprojPoly[0] as Position[];
        if (
          projRing.length >= 4 &&
          maxRingRho(projRing, tx, ty) >= HALF_PI &&
          isInvertedOuterRing(unprojRing)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

interface BBox2D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface Seg2D {
  id: number;
  ringId: number;
  segIdx: number;
  origEdgeIdx: number;
  ringSegCount: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  origDx: number;
  origDy: number;
  len: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface TouchEvent {
  ringA: number;
  segA: number;
  ringB: number;
  segB: number;
  x: number;
  y: number;
}

interface SweepEvent {
  x: number;
  kind: number;
  seg: Seg2D;
}

interface AvlNode {
  seg: Seg2D;
  left: AvlNode | null;
  right: AvlNode | null;
  parent: AvlNode | null;
  height: number;
}

interface AvlTree {
  root: AvlNode | null;
}

// Collapses consecutive duplicate XY vertices on a projected ring while preserving closure
function dedupProjectedRing(ring: Position[]): Position[] {
  const out: Position[] = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    if (
      out.length === 0 ||
      out[out.length - 1][0] !== p[0] ||
      out[out.length - 1][1] !== p[1]
    ) {
      out.push(p);
    }
  }
  if (
    out.length > 1 &&
    (out[0][0] !== out[out.length - 1][0] ||
      out[0][1] !== out[out.length - 1][1])
  ) {
    out.push(out[0]);
  }
  return out;
}

// Computes origin-translated 2D shoelace signed area of a projected ring
function ringSignedArea2d(ring: Position[]): number {
  if (ring.length < 4) return 0;
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let total = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const x1 = ring[i][0] - x0;
    const y1 = ring[i][1] - y0;
    const x2 = ring[i + 1][0] - x0;
    const y2 = ring[i + 1][1] - y0;
    total += x1 * y2 - x2 * y1;
  }
  return 0.5 * total;
}

// Computes 2D axis-aligned bounding box of a ring in O(V)
function computeRingBBox(ring: Position[]): BBox2D {
  let minX = ring[0][0];
  let maxX = minX;
  let minY = ring[0][1];
  let maxY = minY;
  for (let i = 1; i < ring.length; i++) {
    const x = ring[i][0];
    const y = ring[i][1];
    if (x < minX) minX = x;
    else if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    else if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

// Returns true if two 2D bounding boxes have empty intersection
function boxesDisjoint(a: BBox2D, b: BBox2D): boolean {
  return (
    a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY
  );
}

// Returns true if outer 2D bounding box contains inner 2D bounding box
function boxContainsBox(outer: BBox2D, inner: BBox2D): boolean {
  return (
    inner.minX >= outer.minX &&
    inner.maxX <= outer.maxX &&
    inner.minY >= outer.minY &&
    inner.maxY <= outer.maxY
  );
}

// Returns true if 2D point (px, py) lies inside or on the boundary of box
function pointInBox(px: number, py: number, box: BBox2D): boolean {
  return px >= box.minX && px <= box.maxX && py >= box.minY && py <= box.maxY;
}

// Deduplicates consecutive XY vertices while recording each clean segment's original edge index
function dedupProjectedRingWithEdges(ring: Position[]): {
  clean: Position[];
  origEdges: number[];
} {
  const clean: Position[] = [];
  const origEdges: number[] = [];
  if (ring.length === 0) return { clean, origEdges };
  clean.push(ring[0]);
  for (let i = 0; i < ring.length - 1; i++) {
    const next = ring[i + 1];
    const prev = clean[clean.length - 1];
    if (prev[0] !== next[0] || prev[1] !== next[1]) {
      clean.push(next);
      origEdges.push(i);
    }
  }
  if (
    clean.length > 1 &&
    (clean[0][0] !== clean[clean.length - 1][0] ||
      clean[0][1] !== clean[clean.length - 1][1])
  ) {
    clean.push(clean[0]);
    origEdges.push(Math.max(0, ring.length - 2));
  }
  return { clean, origEdges };
}

// Appends normalized left-to-right 2D segments for a deduplicated closed ring
function appendRingSegments(
  clean: Position[],
  ringId: number,
  segs: Seg2D[],
  origEdges?: number[]
): void {
  const nSegs = clean.length - 1;
  for (let i = 0; i < nSegs; i++) {
    const ax = clean[i][0];
    const ay = clean[i][1];
    const bx = clean[i + 1][0];
    const by = clean[i + 1][1];
    const origDx = bx - ax;
    const origDy = by - ay;
    const len = Math.sqrt(origDx * origDx + origDy * origDy);
    const swap = ax > bx || (ax === bx && ay > by);
    const x1 = swap ? bx : ax;
    const y1 = swap ? by : ay;
    const x2 = swap ? ax : bx;
    const y2 = swap ? ay : by;
    segs.push({
      id: segs.length,
      ringId,
      segIdx: i,
      origEdgeIdx: origEdges ? origEdges[i] : i,
      ringSegCount: nSegs,
      x1,
      y1,
      x2,
      y2,
      origDx,
      origDy,
      len,
      minX: x1,
      maxX: x2,
      minY: y1 < y2 ? y1 : y2,
      maxY: y1 > y2 ? y1 : y2,
    });
  }
}

// Classifies 2D point (px, py) against a projected ring: 1 inside, 0 on boundary, -1 outside
function pointInRing2d(px: number, py: number, ring: Position[]): number {
  let winding = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const x1 = ring[i][0];
    const y1 = ring[i][1];
    const x2 = ring[i + 1][0];
    const y2 = ring[i + 1][1];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) {
      if (px === x1 && py === y1) return 0;
      continue;
    }
    let t = ((px - x1) * dx + (py - y1) * dy) / len2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const ex = px - (x1 + t * dx);
    const ey = py - (y1 + t * dy);
    if (ex * ex + ey * ey <= 1e-18 * len2) return 0;
    const cross = dx * (py - y1) - (px - x1) * dy;
    if (y1 <= py) {
      if (y2 > py && cross > 0) winding++;
    } else {
      if (y2 <= py && cross < 0) winding--;
    }
  }
  return winding !== 0 ? 1 : -1;
}

// Evaluates point-on-segment predicate using precomputed cross orientation value
function pointOnSeg2d(
  px: number,
  py: number,
  s: Seg2D,
  orientVal: number
): boolean {
  const len2 = s.len * s.len;
  if (Math.abs(orientVal) > 1e-12 * len2) {
    return false;
  }
  const eps = 1e-12 * s.len;
  return (
    px >= s.minX - eps &&
    px <= s.maxX + eps &&
    py >= s.minY - eps &&
    py <= s.maxY + eps
  );
}

// Tests whether two 2D segments have an OGC-invalid intersection and records valid inter-ring touches
function classifySegmentPair(
  a: Seg2D,
  b: Seg2D,
  touches: TouchEvent[] | null
): boolean {
  if (
    a.maxY < b.minY ||
    b.maxY < a.minY ||
    a.maxX < b.minX ||
    b.maxX < a.minX
  ) {
    return false;
  }
  const dax = a.x2 - a.x1;
  const day = a.y2 - a.y1;
  const dbx = b.x2 - b.x1;
  const dby = b.y2 - b.y1;
  const o1 = dax * (b.y1 - a.y1) - day * (b.x1 - a.x1);
  const o2 = dax * (b.y2 - a.y1) - day * (b.x2 - a.x1);
  const o3 = dbx * (a.y1 - b.y1) - dby * (a.x1 - b.x1);
  const o4 = dbx * (a.y2 - b.y1) - dby * (a.x2 - b.x1);

  const sameRing = a.ringId === b.ringId;
  if (sameRing) {
    const diff = Math.abs(a.segIdx - b.segIdx);
    const adjacent = diff === 1 || diff === a.ringSegCount - 1;
    if (adjacent) {
      // Adjacent segments are invalid only if collinear and folding back onto each other
      const scale = a.len * b.len;
      if (scale === 0) return false;
      const cross = a.origDx * b.origDy - a.origDy * b.origDx;
      if (
        Math.abs(cross) <= 1e-12 * scale &&
        a.origDx * b.origDx + a.origDy * b.origDy < 0
      ) {
        return true;
      }
      return false;
    }
  }

  // Proper crossing is always invalid (same ring or across rings)
  if (
    ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
  ) {
    return true;
  }

  // Collinear overlap check
  const epsA = 1e-12 * a.len * b.len;
  const collinear =
    Math.abs(o1) <= epsA &&
    Math.abs(o2) <= epsA &&
    Math.abs(o3) <= epsA &&
    Math.abs(o4) <= epsA;
  if (collinear) {
    const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
    const overlapY = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
    if (sameRing) {
      return overlapX >= 0 && overlapY >= 0;
    }
    const maxLen = a.len > b.len ? a.len : b.len;
    if (overlapX > 1e-12 * maxLen || overlapY > 1e-12 * maxLen) {
      return true;
    }
    if (touches !== null && overlapX >= 0 && overlapY >= 0) {
      const tx = Math.max(a.minX, b.minX);
      const ty = Math.max(a.minY, b.minY);
      touches.push({
        ringA: a.ringId,
        segA: a.segIdx,
        ringB: b.ringId,
        segB: b.segIdx,
        x: tx,
        y: ty,
      });
    }
    return false;
  }

  // Non-adjacent intra-ring vertex/edge touch is invalid; inter-ring touch is recorded
  if (sameRing) {
    if (
      pointOnSeg2d(b.x1, b.y1, a, o1) ||
      pointOnSeg2d(b.x2, b.y2, a, o2) ||
      pointOnSeg2d(a.x1, a.y1, b, o3) ||
      pointOnSeg2d(a.x2, a.y2, b, o4)
    ) {
      return true;
    }
    return false;
  }

  if (touches !== null) {
    if (pointOnSeg2d(b.x1, b.y1, a, o1)) {
      touches.push({
        ringA: a.ringId,
        segA: a.segIdx,
        ringB: b.ringId,
        segB: b.segIdx,
        x: b.x1,
        y: b.y1,
      });
    } else if (pointOnSeg2d(b.x2, b.y2, a, o2)) {
      touches.push({
        ringA: a.ringId,
        segA: a.segIdx,
        ringB: b.ringId,
        segB: b.segIdx,
        x: b.x2,
        y: b.y2,
      });
    } else if (pointOnSeg2d(a.x1, a.y1, b, o3)) {
      touches.push({
        ringA: a.ringId,
        segA: a.segIdx,
        ringB: b.ringId,
        segB: b.segIdx,
        x: a.x1,
        y: a.y1,
      });
    } else if (pointOnSeg2d(a.x2, a.y2, b, o4)) {
      touches.push({
        ringA: a.ringId,
        segA: a.segIdx,
        ringB: b.ringId,
        segB: b.segIdx,
        x: a.x2,
        y: a.y2,
      });
    }
  }
  return false;
}

// Evaluates y-coordinate of a non-vertical segment at sweep-line x
function segYAt(s: Seg2D, x: number): number {
  if (x <= s.x1) return s.y1;
  if (x >= s.x2) return s.y2;
  return s.y1 + ((x - s.x1) / (s.x2 - s.x1)) * (s.y2 - s.y1);
}

// Signed orientation of (x, y) relative to non-vertical segment s (x2 > x1): >0 above, <0 below, 0 collinear
function segPointOrient(s: Seg2D, x: number, y: number): number {
  return (s.x2 - s.x1) * (y - s.y1) - (s.y2 - s.y1) * (x - s.x1);
}

function avlHeight(n: AvlNode | null): number {
  return n ? n.height : 0;
}

function avlUpdateHeight(n: AvlNode): void {
  const lh = avlHeight(n.left);
  const rh = avlHeight(n.right);
  n.height = (lh > rh ? lh : rh) + 1;
}

function avlRotateLeft(tree: AvlTree, x: AvlNode): void {
  const y = x.right!;
  x.right = y.left;
  if (y.left) y.left.parent = x;
  y.parent = x.parent;
  if (!x.parent) tree.root = y;
  else if (x === x.parent.left) x.parent.left = y;
  else x.parent.right = y;
  y.left = x;
  x.parent = y;
  avlUpdateHeight(x);
  avlUpdateHeight(y);
}

function avlRotateRight(tree: AvlTree, y: AvlNode): void {
  const x = y.left!;
  y.left = x.right;
  if (x.right) x.right.parent = y;
  x.parent = y.parent;
  if (!y.parent) tree.root = x;
  else if (y === y.parent.left) y.parent.left = x;
  else y.parent.right = x;
  x.right = y;
  y.parent = x;
  avlUpdateHeight(y);
  avlUpdateHeight(x);
}

function avlRebalanceUp(tree: AvlTree, start: AvlNode | null): void {
  let cur = start;
  while (cur) {
    avlUpdateHeight(cur);
    const bal = avlHeight(cur.left) - avlHeight(cur.right);
    if (bal > 1) {
      if (avlHeight(cur.left!.left) < avlHeight(cur.left!.right)) {
        avlRotateLeft(tree, cur.left!);
      }
      avlRotateRight(tree, cur);
    } else if (bal < -1) {
      if (avlHeight(cur.right!.right) < avlHeight(cur.right!.left)) {
        avlRotateRight(tree, cur.right!);
      }
      avlRotateLeft(tree, cur);
    }
    cur = cur.parent;
  }
}

function avlPrev(node: AvlNode): AvlNode | null {
  if (node.left) {
    let cur = node.left;
    while (cur.right) cur = cur.right;
    return cur;
  }
  let cur: AvlNode | null = node;
  let p = cur.parent;
  while (p && cur === p.left) {
    cur = p;
    p = p.parent;
  }
  return p;
}

function avlNext(node: AvlNode): AvlNode | null {
  if (node.right) {
    let cur = node.right;
    while (cur.left) cur = cur.left;
    return cur;
  }
  let cur: AvlNode | null = node;
  let p = cur.parent;
  while (p && cur === p.right) {
    cur = p;
    p = p.parent;
  }
  return p;
}

function avlInsert(tree: AvlTree, seg: Seg2D, sweepX: number): AvlNode {
  const node: AvlNode = {
    seg,
    left: null,
    right: null,
    parent: null,
    height: 1,
  };
  if (!tree.root) {
    tree.root = node;
    return node;
  }
  let cur = tree.root;
  const segY = seg.y1;
  const segDx = seg.x2 - seg.x1;
  const segDy = seg.y2 - seg.y1;
  while (true) {
    const orient = segPointOrient(cur.seg, sweepX, segY);
    let goLeft: boolean;
    if (orient !== 0) {
      goLeft = orient < 0;
    } else {
      const slopeCross =
        (cur.seg.x2 - cur.seg.x1) * segDy - (cur.seg.y2 - cur.seg.y1) * segDx;
      if (slopeCross !== 0) goLeft = slopeCross < 0;
      else goLeft = seg.id < cur.seg.id;
    }
    if (goLeft) {
      if (!cur.left) {
        cur.left = node;
        node.parent = cur;
        break;
      }
      cur = cur.left;
    } else {
      if (!cur.right) {
        cur.right = node;
        node.parent = cur;
        break;
      }
      cur = cur.right;
    }
  }
  avlRebalanceUp(tree, node.parent);
  return node;
}

function avlRemove(
  tree: AvlTree,
  node: AvlNode,
  nodeOf: Array<AvlNode | null>
): void {
  let target = node;
  if (target.left && target.right) {
    let succ = target.right;
    while (succ.left) succ = succ.left;
    const tmp = target.seg;
    target.seg = succ.seg;
    succ.seg = tmp;
    nodeOf[target.seg.id] = target;
    nodeOf[succ.seg.id] = succ;
    target = succ;
  }
  const child = target.left ?? target.right;
  const parent = target.parent;
  if (child) child.parent = parent;
  if (!parent) tree.root = child;
  else if (target === parent.left) parent.left = child;
  else parent.right = child;
  nodeOf[target.seg.id] = null;
  target.parent = null;
  target.left = null;
  target.right = null;
  avlRebalanceUp(tree, parent);
}

function avlLowerBoundY(
  tree: AvlTree,
  yTarget: number,
  sweepX: number
): AvlNode | null {
  let cur = tree.root;
  let best: AvlNode | null = null;
  while (cur) {
    if (segPointOrient(cur.seg, sweepX, yTarget) <= 0) {
      best = cur;
      cur = cur.left;
    } else {
      cur = cur.right;
    }
  }
  return best;
}

// O(N log N) 3-phase Shamos-Hoey sweep-line detecting invalid intersections and recording inter-ring touches.
// When badSegFlags is provided, records all violating segment IDs instead of stopping at the first hit.
function checkSegmentsAndTouches(
  segs: Seg2D[],
  touches: TouchEvent[] | null,
  badSegFlags: Uint8Array | null = null
): boolean {
  const n = segs.length;
  if (n <= 1) return false;
  let foundBad = false;
  const checkPair = (a: Seg2D, b: Seg2D): boolean => {
    if (!classifySegmentPair(a, b, touches)) return false;
    foundBad = true;
    if (badSegFlags !== null) {
      badSegFlags[a.id] = 1;
      badSegFlags[b.id] = 1;
      return false;
    }
    return true;
  };
  if (n <= 64) {
    segs.sort((a, b) => a.minX - b.minX);
    for (let i = 0; i < n; i++) {
      const a = segs[i];
      for (let j = i + 1; j < n; j++) {
        const b = segs[j];
        if (b.minX > a.maxX) break;
        if (checkPair(a, b)) return true;
      }
    }
    return foundBad;
  }

  let globalMinY = segs[0].minY;
  let globalMaxY = segs[0].maxY;
  const events: SweepEvent[] = [];
  for (let i = 0; i < n; i++) {
    const s = segs[i];
    if (s.minY < globalMinY) globalMinY = s.minY;
    if (s.maxY > globalMaxY) globalMaxY = s.maxY;
    if (s.x1 === s.x2) {
      events.push({ x: s.x1, kind: 2, seg: s });
    } else {
      events.push({ x: s.x1, kind: 1, seg: s });
      events.push({ x: s.x2, kind: 0, seg: s });
    }
  }
  const ySpan = globalMaxY - globalMinY;
  const maxAbsY = Math.max(Math.abs(globalMinY), Math.abs(globalMaxY));
  const yEps = Math.max(1e-11 * ySpan, 1e-15 * maxAbsY);

  events.sort((a, b) => a.x - b.x || a.kind - b.kind);

  const tree: AvlTree = { root: null };
  const nodeOf: Array<AvlNode | null> = new Array(n).fill(null);

  let idx = 0;
  while (idx < events.length) {
    const sweepX = events[idx].x;
    const ending: Seg2D[] = [];
    const starting: Seg2D[] = [];
    const verts: Seg2D[] = [];
    while (idx < events.length && events[idx].x === sweepX) {
      const ev = events[idx++];
      if (ev.kind === 0) ending.push(ev.seg);
      else if (ev.kind === 1) starting.push(ev.seg);
      else verts.push(ev.seg);
    }

    // Phase 1: remove segments ending at sweepX while checking neighbors and newly-adjacent pairs
    for (let i = 0; i < ending.length; i++) {
      const s = ending[i];
      const node = nodeOf[s.id];
      if (!node) continue;
      let p = avlPrev(node);
      const prevSeg = p ? p.seg : null;
      while (p) {
        if (checkPair(s, p.seg)) return true;
        if (Math.abs(segYAt(p.seg, sweepX) - s.y2) > yEps) break;
        p = avlPrev(p);
      }
      let q = avlNext(node);
      const nextSeg = q ? q.seg : null;
      while (q) {
        if (checkPair(s, q.seg)) return true;
        if (Math.abs(segYAt(q.seg, sweepX) - s.y2) > yEps) break;
        q = avlNext(q);
      }
      avlRemove(tree, node, nodeOf);
      if (prevSeg && nextSeg && checkPair(prevSeg, nextSeg)) {
        return true;
      }
    }

    // Phase 2: insert segments starting at sweepX in strict y(x + eps) order and check neighbors
    for (let i = 0; i < starting.length; i++) {
      const s = starting[i];
      const node = avlInsert(tree, s, sweepX);
      nodeOf[s.id] = node;
      let p = avlPrev(node);
      while (p) {
        if (checkPair(s, p.seg)) return true;
        if (Math.abs(segYAt(p.seg, sweepX) - s.y1) > yEps) break;
        p = avlPrev(p);
      }
      let q = avlNext(node);
      while (q) {
        if (checkPair(s, q.seg)) return true;
        if (Math.abs(segYAt(q.seg, sweepX) - s.y1) > yEps) break;
        q = avlNext(q);
      }
    }

    // Phase 3: cross-check ending-ending, ending-starting, and vertical segments at sweepX
    if (ending.length > 1) {
      ending.sort((a, b) => a.y2 - b.y2);
      for (let i = 0; i < ending.length; i++) {
        const a = ending[i];
        for (let j = i + 1; j < ending.length; j++) {
          const b = ending[j];
          if (b.y2 - a.y2 > yEps) break;
          if (checkPair(a, b)) return true;
        }
      }
    }
    if (ending.length > 0 && starting.length > 0) {
      if (ending.length === 1 && starting.length === 1) {
        if (checkPair(ending[0], starting[0])) return true;
      } else {
        starting.sort((a, b) => a.y1 - b.y1);
        let j0 = 0;
        for (let i = 0; i < ending.length; i++) {
          const e = ending[i];
          while (j0 < starting.length && starting[j0].y1 < e.y2 - yEps) j0++;
          for (let j = j0; j < starting.length; j++) {
            const s = starting[j];
            if (s.y1 > e.y2 + yEps) break;
            if (checkPair(e, s)) return true;
          }
        }
      }
    }
    if (verts.length > 0) {
      if (verts.length > 1) {
        verts.sort((a, b) => a.y1 - b.y1);
        for (let i = 0; i < verts.length; i++) {
          const a = verts[i];
          for (let j = i + 1; j < verts.length; j++) {
            const b = verts[j];
            if (b.y1 > a.y2 + yEps) break;
            if (checkPair(a, b)) return true;
          }
        }
      }
      for (let i = 0; i < verts.length; i++) {
        const v = verts[i];
        let cur = avlLowerBoundY(tree, v.y1 - yEps, sweepX);
        if (cur) {
          const below = avlPrev(cur);
          if (below && checkPair(v, below.seg)) return true;
          while (cur) {
            if (checkPair(v, cur.seg)) return true;
            if (segPointOrient(cur.seg, sweepX, v.y2 + yEps) < 0) break;
            cur = avlNext(cur);
          }
        } else if (tree.root) {
          let maxNode = tree.root;
          while (maxNode.right) maxNode = maxNode.right;
          if (checkPair(v, maxNode.seg)) return true;
        }
        if (ending.length > 0) {
          const lowY = v.y1 - yEps;
          const highY = v.y2 + yEps;
          let lo = 0;
          let hi = ending.length;
          while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (ending[mid].y2 < lowY) lo = mid + 1;
            else hi = mid;
          }
          for (let j = lo; j < ending.length; j++) {
            const e = ending[j];
            if (e.y2 > highY) break;
            if (checkPair(v, e)) return true;
          }
        }
      }
    }
  }
  return foundBad;
}

// Tests whether inter-ring touch points within a single Polygon form a cycle (disconnected interior)
function hasDisconnectedPolygonInterior(
  numRings: number,
  touches: TouchEvent[],
  outerBox: BBox2D
): boolean {
  if (touches.length === 0) return false;
  const span = Math.max(
    outerBox.maxX - outerBox.minX,
    outerBox.maxY - outerBox.minY
  );
  const tol = span > 0 ? 1e-10 * span : 0;
  const eps2 = tol * tol;
  const uniquePts: Array<{ x: number; y: number }> = [];
  const edgeKeys = new Set<string>();
  const edges: Array<[number, number]> = [];

  const getPointId = (x: number, y: number): number => {
    for (let i = 0; i < uniquePts.length; i++) {
      const dx = uniquePts[i].x - x;
      const dy = uniquePts[i].y - y;
      if (dx * dx + dy * dy <= eps2) return i;
    }
    uniquePts.push({ x, y });
    return uniquePts.length - 1;
  };

  for (let i = 0; i < touches.length; i++) {
    const t = touches[i];
    const ptId = getPointId(t.x, t.y);
    const keyA = `${t.ringA}:${ptId}`;
    if (!edgeKeys.has(keyA)) {
      edgeKeys.add(keyA);
      edges.push([t.ringA, ptId]);
    }
    const keyB = `${t.ringB}:${ptId}`;
    if (!edgeKeys.has(keyB)) {
      edgeKeys.add(keyB);
      edges.push([t.ringB, ptId]);
    }
  }

  const totalNodes = numRings + uniquePts.length;
  const parent = new Int32Array(totalNodes);
  for (let i = 0; i < totalNodes; i++) parent[i] = i;
  const find = (u: number): number => {
    let cur = u;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };

  for (let i = 0; i < edges.length; i++) {
    const u = edges[i][0];
    const v = numRings + edges[i][1];
    const ru = find(u);
    const rv = find(v);
    if (ru === rv) return true;
    parent[ru] = rv;
  }
  return false;
}

// Classifies simple ringA against simple ringB (touching at <= 1 point) using first non-boundary witness point
function classifyRingVsRing(
  ringA: Position[],
  ringB: Position[],
  boxB: BBox2D
): number {
  const n = ringA.length - 1;
  for (let i = 0; i < n; i++) {
    const px = ringA[i][0];
    const py = ringA[i][1];
    if (!pointInBox(px, py, boxB)) return -1;
    const cls = pointInRing2d(px, py, ringB);
    if (cls !== 0) return cls;
  }
  for (let i = 0; i < n; i++) {
    const mx = 0.5 * (ringA[i][0] + ringA[i + 1][0]);
    const my = 0.5 * (ringA[i][1] + ringA[i + 1][1]);
    if (!pointInBox(mx, my, boxB)) return -1;
    const cls = pointInRing2d(mx, my, ringB);
    if (cls !== 0) return cls;
  }
  return 0;
}

// Classifies 2D point (px, py) against a valid Polygon (outer + holes): 1 in interior, 0 on boundary, -1 outside
function pointInPolygon2d(
  px: number,
  py: number,
  polyRings: Position[][],
  polyBoxes: BBox2D[]
): number {
  if (!pointInBox(px, py, polyBoxes[0])) return -1;
  const clsOuter = pointInRing2d(px, py, polyRings[0]);
  if (clsOuter <= 0) return clsOuter;
  for (let h = 1; h < polyRings.length; h++) {
    if (!pointInBox(px, py, polyBoxes[h])) continue;
    const clsHole = pointInRing2d(px, py, polyRings[h]);
    if (clsHole > 0) return -1;
    if (clsHole === 0) return 0;
  }
  return 1;
}

// Validates hole containment, non-nesting, and interior connectivity for a single Polygon's clean rings
function validatePolygonHoles(
  cleanRings: Position[][],
  boxes: BBox2D[],
  absAreas: number[],
  intraTouches: TouchEvent[]
): boolean {
  if (cleanRings.length <= 1) return true;
  if (
    hasDisconnectedPolygonInterior(cleanRings.length, intraTouches, boxes[0])
  ) {
    return false;
  }
  const outer = cleanRings[0];
  const outerBox = boxes[0];
  for (let h = 1; h < cleanRings.length; h++) {
    if (
      absAreas[h] >= absAreas[0] ||
      !boxContainsBox(outerBox, boxes[h]) ||
      classifyRingVsRing(cleanRings[h], outer, outerBox) <= 0
    ) {
      return false;
    }
  }
  for (let h = 1; h < cleanRings.length; h++) {
    for (let k = 1; k < cleanRings.length; k++) {
      if (k === h) continue;
      if (absAreas[h] >= absAreas[k] || !boxContainsBox(boxes[k], boxes[h])) {
        continue;
      }
      if (classifyRingVsRing(cleanRings[h], cleanRings[k], boxes[k]) >= 0) {
        return false;
      }
    }
  }
  return true;
}

// Verifies a projected 2D Polygon has non-self-intersecting rings, connected interior, and properly nested holes
function isProjectedPolygonValid(rings: Position[][]): boolean {
  if (rings.length === 0) return false;
  const cleanRings: Position[][] = [];
  const boxes: BBox2D[] = [];
  const absAreas: number[] = [];
  const segs: Seg2D[] = [];
  for (let r = 0; r < rings.length; r++) {
    const clean = dedupProjectedRing(rings[r]);
    if (clean.length < 4) return false;
    const area = Math.abs(ringSignedArea2d(clean));
    if (area === 0) return false;
    const box = computeRingBBox(clean);
    if (r > 0 && (area >= absAreas[0] || !boxContainsBox(boxes[0], box))) {
      return false;
    }
    cleanRings.push(clean);
    boxes.push(box);
    absAreas.push(area);
    appendRingSegments(clean, r, segs);
  }
  const touches: TouchEvent[] | null = cleanRings.length > 1 ? [] : null;
  if (checkSegmentsAndTouches(segs, touches)) return false;
  if (touches !== null) {
    return validatePolygonHoles(cleanRings, boxes, absAreas, touches);
  }
  return true;
}

// Counts distinct inter-member touch coordinates between outer ringIdA and rings of polygon member b
function countDistinctTouchesForPair(
  touches: TouchEvent[],
  ringIdA: number,
  bStart: number,
  bEnd: number,
  span: number
): number {
  const tol = span > 0 ? 1e-10 * span : 0;
  const eps2 = tol * tol;
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < touches.length; i++) {
    const t = touches[i];
    const match =
      (t.ringA === ringIdA && t.ringB >= bStart && t.ringB < bEnd) ||
      (t.ringB === ringIdA && t.ringA >= bStart && t.ringA < bEnd);
    if (!match) continue;
    let dup = false;
    for (let k = 0; k < pts.length; k++) {
      const dx = pts[k].x - t.x;
      const dy = pts[k].y - t.y;
      if (dx * dx + dy * dy <= eps2) {
        dup = true;
        break;
      }
    }
    if (!dup) {
      pts.push({ x: t.x, y: t.y });
      if (pts.length >= 2) return pts.length;
    }
  }
  return pts.length;
}

// Returns true if exterior ringA of member A enters the interior of member B
function memberEntersPolygon(
  ringA: Position[],
  boxA: BBox2D,
  ringIdA: number,
  cleanB: Position[][],
  boxesB: BBox2D[],
  bStart: number,
  interTouches: TouchEvent[]
): boolean {
  const boxB = boxesB[0];
  if (boxesDisjoint(boxA, boxB)) return false;
  const bEnd = bStart + cleanB.length;
  const spanA = Math.max(boxA.maxX - boxA.minX, boxA.maxY - boxA.minY);
  const spanB = Math.max(boxB.maxX - boxB.minX, boxB.maxY - boxB.minY);
  const span = Math.min(spanA, spanB);
  const touchCount =
    interTouches.length > 0
      ? countDistinctTouchesForPair(interTouches, ringIdA, bStart, bEnd, span)
      : 0;
  if (touchCount <= 1) {
    let resolved = false;
    const n = ringA.length - 1;
    for (let i = 0; i < n; i++) {
      const cls = pointInPolygon2d(ringA[i][0], ringA[i][1], cleanB, boxesB);
      if (cls > 0) return true;
      if (cls < 0) {
        resolved = true;
        break;
      }
    }
    if (!resolved) {
      for (let i = 0; i < n; i++) {
        const mx = 0.5 * (ringA[i][0] + ringA[i + 1][0]);
        const my = 0.5 * (ringA[i][1] + ringA[i + 1][1]);
        const cls = pointInPolygon2d(mx, my, cleanB, boxesB);
        if (cls > 0) return true;
        if (cls < 0) {
          resolved = true;
          break;
        }
      }
    }
    return !resolved;
  }

  // Collect all interior touch parameters t in (0, 1) per edge of ringA against polyB
  const edgeTouchParams = new Map<number, number[]>();
  for (let i = 0; i < interTouches.length; i++) {
    const t = interTouches[i];
    let segIdx = -1;
    if (t.ringA === ringIdA && t.ringB >= bStart && t.ringB < bEnd) {
      segIdx = t.segA;
    } else if (t.ringB === ringIdA && t.ringA >= bStart && t.ringA < bEnd) {
      segIdx = t.segB;
    }
    if (segIdx < 0) continue;
    const ex1 = ringA[segIdx][0];
    const ey1 = ringA[segIdx][1];
    const edx = ringA[segIdx + 1][0] - ex1;
    const edy = ringA[segIdx + 1][1] - ey1;
    const len2 = edx * edx + edy * edy;
    if (len2 > 0) {
      const param = ((t.x - ex1) * edx + (t.y - ey1) * edy) / len2;
      if (param > 1e-12 && param < 1 - 1e-12) {
        let arr = edgeTouchParams.get(segIdx);
        if (!arr) {
          arr = [];
          edgeTouchParams.set(segIdx, arr);
        }
        arr.push(param);
      }
    }
  }
  const n = ringA.length - 1;
  for (let i = 0; i < n; i++) {
    const vx = ringA[i][0];
    const vy = ringA[i][1];
    const nx = ringA[i + 1][0];
    const ny = ringA[i + 1][1];
    if (
      (vx < boxB.minX && nx < boxB.minX) ||
      (vx > boxB.maxX && nx > boxB.maxX) ||
      (vy < boxB.minY && ny < boxB.minY) ||
      (vy > boxB.maxY && ny > boxB.maxY)
    ) {
      continue;
    }
    if (pointInPolygon2d(vx, vy, cleanB, boxesB) > 0) return true;
    const params = edgeTouchParams.get(i);
    if (!params) {
      if (
        pointInPolygon2d(0.5 * (vx + nx), 0.5 * (vy + ny), cleanB, boxesB) > 0
      ) {
        return true;
      }
    } else {
      params.sort((u, v) => u - v);
      const dx = nx - vx;
      const dy = ny - vy;
      let prevT = 0;
      for (let k = 0; k <= params.length; k++) {
        const curT = k < params.length ? params[k] : 1;
        if (curT - prevT > 1e-12) {
          const midT = 0.5 * (prevT + curT);
          if (
            pointInPolygon2d(vx + midT * dx, vy + midT * dy, cleanB, boxesB) > 0
          ) {
            return true;
          }
        }
        prevT = curT;
      }
    }
  }
  return false;
}

// Verifies projected Polygon/MultiPolygon topology in AEQD space before running JSTS BufferOp
function isProjectedPolygonalValid(type: string, coords: unknown): boolean {
  if (type === "Polygon" && Array.isArray(coords)) {
    return isProjectedPolygonValid(coords as Position[][]);
  }
  if (type === "MultiPolygon" && Array.isArray(coords)) {
    const polys = coords as Position[][][];
    if (polys.length === 0) return false;
    if (polys.length === 1) {
      return isProjectedPolygonValid(polys[0]);
    }
    const cleanPolys: Position[][][] = [];
    const polyBoxes: BBox2D[][] = [];
    const polyAreas: number[][] = [];
    const ringStart: number[] = [];
    const ringToPoly: number[] = [];
    const allSegs: Seg2D[] = [];
    let nextRingId = 0;

    for (let p = 0; p < polys.length; p++) {
      const rings = polys[p];
      if (rings.length === 0) return false;
      ringStart.push(nextRingId);
      const cleanRings: Position[][] = [];
      const boxes: BBox2D[] = [];
      const areas: number[] = [];
      for (let r = 0; r < rings.length; r++) {
        const clean = dedupProjectedRing(rings[r]);
        if (clean.length < 4) return false;
        const area = Math.abs(ringSignedArea2d(clean));
        if (area === 0) return false;
        const box = computeRingBBox(clean);
        if (r > 0 && (area >= areas[0] || !boxContainsBox(boxes[0], box))) {
          return false;
        }
        cleanRings.push(clean);
        boxes.push(box);
        areas.push(area);
        ringToPoly.push(p);
        appendRingSegments(clean, nextRingId++, allSegs);
      }
      cleanPolys.push(cleanRings);
      polyBoxes.push(boxes);
      polyAreas.push(areas);
    }

    const allTouches: TouchEvent[] = [];
    if (checkSegmentsAndTouches(allSegs, allTouches)) return false;

    // Partition intra-member touches for each member's hole & interior connectivity check
    const intraTouches: TouchEvent[][] = cleanPolys.map(() => []);
    const interTouches: TouchEvent[] = [];
    for (let i = 0; i < allTouches.length; i++) {
      const t = allTouches[i];
      const pA = ringToPoly[t.ringA];
      const pB = ringToPoly[t.ringB];
      if (pA === pB) {
        const base = ringStart[pA];
        intraTouches[pA].push({
          ringA: t.ringA - base,
          segA: t.segA,
          ringB: t.ringB - base,
          segB: t.segB,
          x: t.x,
          y: t.y,
        });
      } else {
        interTouches.push(t);
      }
    }
    for (let p = 0; p < cleanPolys.length; p++) {
      if (
        !validatePolygonHoles(
          cleanPolys[p],
          polyBoxes[p],
          polyAreas[p],
          intraTouches[p]
        )
      ) {
        return false;
      }
    }

    // Verify no MultiPolygon member exterior enters the interior of another member
    for (let a = 0; a < cleanPolys.length; a++) {
      for (let b = 0; b < cleanPolys.length; b++) {
        if (a === b) continue;
        if (
          memberEntersPolygon(
            cleanPolys[a][0],
            polyBoxes[a][0],
            ringStart[a],
            cleanPolys[b],
            polyBoxes[b],
            ringStart[b],
            interTouches
          )
        ) {
          return false;
        }
      }
    }
    return true;
  }
  return true;
}

// Returns true if a single ring flips orientation (or collapses to zero area) between lon/lat and math-AEQD
function hasRingOrientationFlipped(
  lonlatRing: Position[],
  projRing: Position[]
): boolean {
  const llArea = ringSignedArea2d(lonlatRing);
  const mathAeqdArea = -ringSignedArea2d(projRing);
  if (llArea === 0 && mathAeqdArea === 0) return false;
  return llArea * mathAeqdArea <= 0;
}

// Returns true if a ring of a single Polygon flips orientation between lon/lat and math-AEQD
function hasPolygonOrientationFlipped(
  lonlatRings: Position[][],
  projRings: Position[][]
): boolean {
  const count = Math.min(lonlatRings.length, projRings.length);
  for (let r = 0; r < count; r++) {
    const llArea = ringSignedArea2d(lonlatRings[r]);
    const mathAeqdArea = -ringSignedArea2d(projRings[r]);
    if (llArea * mathAeqdArea < 0) return true;
  }
  return false;
}

// Counts total coordinate vertices across all rings of a single Polygon
function countPolygonVertices(rings: Position[][]): number {
  let total = 0;
  for (let r = 0; r < rings.length; r++) total += rings[r].length;
  return total;
}

// Estimates total densified vertices for a single Polygon; returns 0 if no edge exceeds maxStepDeg
function estimateDensifiedPolygonVertices(
  rings: Position[][],
  maxStepDeg: number
): number {
  let total = 0;
  let subdivided = false;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    total += 1;
    for (let i = 0; i < ring.length - 1; i++) {
      const span = Math.max(
        Math.abs(ring[i + 1][0] - ring[i][0]),
        Math.abs(ring[i + 1][1] - ring[i][1])
      );
      const n = span > maxStepDeg ? Math.ceil(span / maxStepDeg) : 1;
      if (n > 1) subdivided = true;
      total += n;
    }
  }
  return subdivided ? total : 0;
}

// Linearly subdivides lon/lat ring edges exceeding maxStepDeg to preserve topology under AEQD bowing
function densifyRingCoords(ring: Position[], maxStepDeg: number): Position[] {
  const out: Position[] = [ring[0]];
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const dlon = b[0] - a[0];
    const dlat = b[1] - a[1];
    const span = Math.max(Math.abs(dlon), Math.abs(dlat));
    const n = span > maxStepDeg ? Math.ceil(span / maxStepDeg) : 1;
    for (let k = 1; k < n; k++) {
      const t = k / n;
      out.push([a[0] + dlon * t, a[1] + dlat * t]);
    }
    out.push(b);
  }
  return out;
}

// Densifies all rings of a single Polygon at maxStepDeg
function densifyPolygonCoords(
  rings: Position[][],
  maxStepDeg: number
): Position[][] {
  return rings.map((ring) => densifyRingCoords(ring, maxStepDeg));
}

// Returns maximum single-edge longitude jump for a single LinearRing
function maxRingLonJump(ring: Position[]): number {
  let maxJump = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const jump = Math.abs(ring[i + 1][0] - ring[i][0]);
    if (jump > maxJump) maxJump = jump;
  }
  return maxJump;
}

// Returns maximum single-edge longitude jump across all rings of a single Polygon
function maxPolygonLonJump(rings: Position[][]): number {
  let maxJump = 0;
  for (let r = 0; r < rings.length; r++) {
    const jump = maxRingLonJump(rings[r]);
    if (jump > maxJump) maxJump = jump;
  }
  return maxJump;
}

// Evaluates midpoint mapping and sagitta for one ring, marking edges overlapping targetBox
// (when provided) or ranking among the ring's highest-sagitta edges.
// Returns false if a mapped midpoint is non-finite or exceeds the <= 180 deg lon-jump guard.
function markRingSagittaEdges(
  srcRing: Position[],
  dstRing: Position[],
  mapPoint: (pt: Position) => Position | null,
  checkLonJump: boolean,
  marks: Uint8Array,
  midSrcCache: Array<Position | null>,
  midDstCache: Array<Position | null>,
  targetBox: BBox2D | null
): boolean {
  const n = srcRing.length - 1;
  const sags = new Float64Array(n);
  let maxSag = 0;
  let markedTarget = false;
  for (let i = 0; i < n; i++) {
    const aSrc = srcRing[i];
    const bSrc = srcRing[i + 1];
    const mx = 0.5 * (aSrc[0] + bSrc[0]);
    const my = 0.5 * (aSrc[1] + bSrc[1]);
    if (
      (mx === aSrc[0] && my === aSrc[1]) ||
      (mx === bSrc[0] && my === bSrc[1])
    ) {
      continue;
    }
    let mDst = midDstCache[i];
    if (mDst === null) {
      const mSrc: Position = [mx, my];
      const mapped = mapPoint(mSrc);
      if (
        !mapped ||
        !Number.isFinite(mapped[0]) ||
        !Number.isFinite(mapped[1])
      ) {
        return false;
      }
      if (
        checkLonJump &&
        (Math.abs(mapped[0] - dstRing[i][0]) > 180 ||
          Math.abs(dstRing[i + 1][0] - mapped[0]) > 180)
      ) {
        return false;
      }
      midSrcCache[i] = mSrc;
      midDstCache[i] = mapped;
      mDst = mapped;
    }
    const ax = dstRing[i][0];
    const ay = dstRing[i][1];
    const bx = dstRing[i + 1][0];
    const by = dstRing[i + 1][1];
    const sag = Math.hypot(
      mDst[0] - 0.5 * (ax + bx),
      mDst[1] - 0.5 * (ay + by)
    );
    sags[i] = sag;
    if (sag > maxSag) maxSag = sag;
    if (targetBox !== null && sag > 0) {
      const eMinX = Math.min(ax, bx, mDst[0]) - sag;
      const eMaxX = Math.max(ax, bx, mDst[0]) + sag;
      const eMinY = Math.min(ay, by, mDst[1]) - sag;
      const eMaxY = Math.max(ay, by, mDst[1]) + sag;
      if (
        eMaxX >= targetBox.minX &&
        targetBox.maxX >= eMinX &&
        eMaxY >= targetBox.minY &&
        targetBox.maxY >= eMinY
      ) {
        marks[i] = 1;
        markedTarget = true;
      }
    }
  }
  if (!markedTarget && maxSag > 0) {
    const thresh = 0.25 * maxSag;
    for (let i = 0; i < n; i++) {
      if (sags[i] >= thresh) marks[i] = 1;
    }
  }
  return true;
}

// Applies marked edge bisections to a single Polygon's (srcRings, dstRings) pair while
// enforcing float64 progress, vertex budget, finiteness, and optional <= 180 deg lon-jump bounds.
function applyPolygonBisections(
  srcRings: Position[][],
  dstRings: Position[][],
  marks: Uint8Array[],
  midSrcCaches: Array<Array<Position | null>>,
  midDstCaches: Array<Array<Position | null>>,
  mapPoint: (pt: Position) => Position | null,
  checkLonJump: boolean,
  curVerts: number,
  maxVerts: number
): { src: Position[][]; dst: Position[][]; verts: number } | null {
  let added = 0;
  for (let r = 0; r < srcRings.length; r++) {
    const ring = srcRings[r];
    const rMarks = marks[r];
    const n = ring.length - 1;
    for (let i = 0; i < n; i++) {
      if (rMarks[i] === 0) continue;
      const a = ring[i];
      const b = ring[i + 1];
      const mx = 0.5 * (a[0] + b[0]);
      const my = 0.5 * (a[1] + b[1]);
      if ((mx === a[0] && my === a[1]) || (mx === b[0] && my === b[1])) {
        rMarks[i] = 0;
        continue;
      }
      added++;
    }
  }
  if (added === 0 || curVerts + added > maxVerts) return null;

  const nextSrc: Position[][] = new Array(srcRings.length);
  const nextDst: Position[][] = new Array(dstRings.length);
  for (let r = 0; r < srcRings.length; r++) {
    const sRing = srcRings[r];
    const dRing = dstRings[r];
    const rMarks = marks[r];
    const msCache = midSrcCaches[r];
    const mdCache = midDstCaches[r];
    const n = sRing.length - 1;
    let ringAdded = 0;
    for (let i = 0; i < n; i++) {
      if (rMarks[i] !== 0) ringAdded++;
    }
    if (ringAdded === 0) {
      nextSrc[r] = sRing;
      nextDst[r] = dRing;
      continue;
    }
    const outS: Position[] = [sRing[0]];
    const outD: Position[] = [dRing[0]];
    for (let i = 0; i < n; i++) {
      if (rMarks[i] !== 0) {
        let mSrc = msCache[i];
        let mDst = mdCache[i];
        if (mSrc === null || mDst === null) {
          mSrc = [
            0.5 * (sRing[i][0] + sRing[i + 1][0]),
            0.5 * (sRing[i][1] + sRing[i + 1][1]),
          ];
          const mapped = mapPoint(mSrc);
          if (
            !mapped ||
            !Number.isFinite(mapped[0]) ||
            !Number.isFinite(mapped[1])
          ) {
            return null;
          }
          if (
            checkLonJump &&
            (Math.abs(mapped[0] - dRing[i][0]) > 180 ||
              Math.abs(dRing[i + 1][0] - mapped[0]) > 180)
          ) {
            return null;
          }
          mDst = mapped;
        }
        outS.push(mSrc);
        outD.push(mDst);
      }
      outS.push(sRing[i + 1]);
      outD.push(dRing[i + 1]);
    }
    nextSrc[r] = outS;
    nextDst[r] = outD;
  }
  return { src: nextSrc, dst: nextDst, verts: curVerts + added };
}

// Targeted adaptive edge bisection for a single Polygon (or single ring wrapped as 1-ring Polygon).
// Bisects only offending (crossing, flipped, or mis-nested) edges until dstRings is OGC-valid and
// orientation-preserving relative to srcRings, bounded by MAX_ADAPTIVE_ROUNDS and maxVerts.
function bisectPolygonAdaptive(
  startSrc: Position[][],
  startDst: Position[][],
  mapPoint: (pt: Position) => Position | null,
  checkLonJump: boolean,
  maxVerts: number
): { src: Position[][]; dst: Position[][]; verts: number } | null {
  let curSrc = startSrc;
  let curDst = startDst;
  let curVerts = countPolygonVertices(curSrc);
  const nRings = curSrc.length;
  if (nRings === 0) return null;

  for (let round = 0; round <= MAX_ADAPTIVE_ROUNDS; round++) {
    const cleanRings: Position[][] = new Array(nRings);
    const ringOrigEdges: number[][] = new Array(nRings);
    const boxes: Array<BBox2D | null> = new Array(nRings).fill(null);
    const absAreas = new Float64Array(nRings);
    const ringBad = new Uint8Array(nRings);
    const segs: Seg2D[] = [];
    let anyRingBad = false;

    for (let r = 0; r < nRings; r++) {
      const flipped = hasRingOrientationFlipped(curSrc[r], curDst[r]);
      const { clean, origEdges } = dedupProjectedRingWithEdges(curDst[r]);
      cleanRings[r] = clean;
      ringOrigEdges[r] = origEdges;
      if (clean.length < 4) {
        ringBad[r] = 1;
        anyRingBad = true;
        continue;
      }
      const area = Math.abs(ringSignedArea2d(clean));
      absAreas[r] = area;
      boxes[r] = computeRingBBox(clean);
      if (area === 0 || flipped) {
        ringBad[r] = 1;
        anyRingBad = true;
      }
      appendRingSegments(clean, r, segs, origEdges);
    }

    const touches: TouchEvent[] | null = nRings > 1 ? [] : null;
    const badSegFlags = new Uint8Array(segs.length);
    const hasSegViolation = checkSegmentsAndTouches(segs, touches, badSegFlags);

    let disconnected = false;
    const outerFailHoles: number[] = [];
    const nestedHolePairs: Array<[number, number]> = [];
    if (
      nRings > 1 &&
      boxes[0] !== null &&
      cleanRings[0].length >= 4 &&
      absAreas[0] > 0
    ) {
      if (
        touches !== null &&
        hasDisconnectedPolygonInterior(nRings, touches, boxes[0])
      ) {
        disconnected = true;
      }
      const outer = cleanRings[0];
      const outerBox = boxes[0];
      for (let h = 1; h < nRings; h++) {
        if (cleanRings[h].length < 4 || boxes[h] === null) continue;
        if (
          absAreas[h] >= absAreas[0] ||
          !boxContainsBox(outerBox, boxes[h]!) ||
          classifyRingVsRing(cleanRings[h], outer, outerBox) <= 0
        ) {
          outerFailHoles.push(h);
        }
      }
      for (let h = 1; h < nRings; h++) {
        if (cleanRings[h].length < 4 || boxes[h] === null) continue;
        for (let k = 1; k < nRings; k++) {
          if (k === h || cleanRings[k].length < 4 || boxes[k] === null) {
            continue;
          }
          if (
            absAreas[h] >= absAreas[k] ||
            !boxContainsBox(boxes[k]!, boxes[h]!)
          ) {
            continue;
          }
          if (
            classifyRingVsRing(cleanRings[h], cleanRings[k], boxes[k]!) >= 0
          ) {
            nestedHolePairs.push([h, k]);
          }
        }
      }
    }

    const isValid =
      !anyRingBad &&
      !hasSegViolation &&
      !disconnected &&
      outerFailHoles.length === 0 &&
      nestedHolePairs.length === 0;
    if (isValid) {
      return { src: curSrc, dst: curDst, verts: curVerts };
    }
    if (round === MAX_ADAPTIVE_ROUNDS) return null;

    const marks: Uint8Array[] = new Array(nRings);
    const midSrcCaches: Array<Array<Position | null>> = new Array(nRings);
    const midDstCaches: Array<Array<Position | null>> = new Array(nRings);
    for (let r = 0; r < nRings; r++) {
      const nE = curSrc[r].length - 1;
      marks[r] = new Uint8Array(nE);
      midSrcCaches[r] = new Array<Position | null>(nE).fill(null);
      midDstCaches[r] = new Array<Position | null>(nE).fill(null);
    }

    let anyMarked = false;
    for (let i = 0; i < segs.length; i++) {
      if (badSegFlags[segs[i].id] !== 0) {
        marks[segs[i].ringId][segs[i].origEdgeIdx] = 1;
        anyMarked = true;
      }
    }
    if (disconnected && touches !== null) {
      for (let i = 0; i < touches.length; i++) {
        const t = touches[i];
        const eA = ringOrigEdges[t.ringA][t.segA];
        const eB = ringOrigEdges[t.ringB][t.segB];
        if (eA !== undefined) {
          marks[t.ringA][eA] = 1;
          anyMarked = true;
        }
        if (eB !== undefined) {
          marks[t.ringB][eB] = 1;
          anyMarked = true;
        }
      }
    }
    for (let r = 0; r < nRings; r++) {
      if (ringBad[r] !== 0) {
        if (
          !markRingSagittaEdges(
            curSrc[r],
            curDst[r],
            mapPoint,
            checkLonJump,
            marks[r],
            midSrcCaches[r],
            midDstCaches[r],
            null
          )
        ) {
          return null;
        }
        anyMarked = true;
      }
    }
    for (let i = 0; i < outerFailHoles.length; i++) {
      const h = outerFailHoles[i];
      if (
        !markRingSagittaEdges(
          curSrc[0],
          curDst[0],
          mapPoint,
          checkLonJump,
          marks[0],
          midSrcCaches[0],
          midDstCaches[0],
          boxes[h]
        )
      ) {
        return null;
      }
      if (
        !markRingSagittaEdges(
          curSrc[h],
          curDst[h],
          mapPoint,
          checkLonJump,
          marks[h],
          midSrcCaches[h],
          midDstCaches[h],
          null
        )
      ) {
        return null;
      }
      anyMarked = true;
    }
    for (let i = 0; i < nestedHolePairs.length; i++) {
      const [h, k] = nestedHolePairs[i];
      if (
        !markRingSagittaEdges(
          curSrc[k],
          curDst[k],
          mapPoint,
          checkLonJump,
          marks[k],
          midSrcCaches[k],
          midDstCaches[k],
          boxes[h]
        )
      ) {
        return null;
      }
      if (
        !markRingSagittaEdges(
          curSrc[h],
          curDst[h],
          mapPoint,
          checkLonJump,
          marks[h],
          midSrcCaches[h],
          midDstCaches[h],
          null
        )
      ) {
        return null;
      }
      anyMarked = true;
    }
    if (!anyMarked) {
      for (let r = 0; r < nRings; r++) {
        if (
          !markRingSagittaEdges(
            curSrc[r],
            curDst[r],
            mapPoint,
            checkLonJump,
            marks[r],
            midSrcCaches[r],
            midDstCaches[r],
            null
          )
        ) {
          return null;
        }
      }
    }

    const next = applyPolygonBisections(
      curSrc,
      curDst,
      marks,
      midSrcCaches,
      midDstCaches,
      mapPoint,
      checkLonJump,
      curVerts,
      maxVerts
    );
    if (next === null) return null;
    curSrc = next.src;
    curDst = next.dst;
    curVerts = next.verts;
  }
  return null;
}

// Targeted adaptive edge bisection across eligible members of a MultiPolygon (or multiple <=180 deg
// interior holes treated as 1-ring members), leaving ineligible (>180 deg) members untouched.
function bisectMultiPolygonAdaptive(
  startSrc: Position[][][],
  startDst: Position[][][],
  eligible: boolean[],
  allIneligibleValid: boolean,
  mapPoint: (pt: Position) => Position | null,
  checkLonJump: boolean,
  maxVerts: number
): { src: Position[][][]; dst: Position[][][]; verts: number } | null {
  const nPolys = startSrc.length;
  const checkIndices: number[] = [];
  for (let p = 0; p < nPolys; p++) {
    if (allIneligibleValid || eligible[p]) checkIndices.push(p);
  }
  if (checkIndices.length <= 1) {
    return {
      src: startSrc,
      dst: startDst,
      verts: startSrc.reduce(
        (acc, poly) => acc + countPolygonVertices(poly),
        0
      ),
    };
  }

  let curSrc = startSrc.slice();
  let curDst = startDst.slice();
  let curVerts = 0;
  for (let p = 0; p < nPolys; p++) curVerts += countPolygonVertices(curSrc[p]);

  for (let round = 0; round <= MAX_ADAPTIVE_ROUNDS; round++) {
    const m = checkIndices.length;
    const cleanPolys: Position[][][] = new Array(m);
    const polyBoxes: BBox2D[][] = new Array(m);
    const polyAreas: number[][] = new Array(m);
    const ringStart: number[] = new Array(m);
    const ringToCheck: number[] = [];
    const ringToLocal: number[] = [];
    const ringOrigEdges: number[][] = [];
    const allSegs: Seg2D[] = [];
    let nextRingId = 0;

    const flippedPairs: Array<[number, number]> = [];
    let anyDegenerate = false;

    for (let c = 0; c < m; c++) {
      const p = checkIndices[c];
      const sRings = curSrc[p];
      const dRings = curDst[p];
      ringStart[c] = nextRingId;
      const cClean: Position[][] = [];
      const cBoxes: BBox2D[] = [];
      const cAreas: number[] = [];
      for (let r = 0; r < dRings.length; r++) {
        const { clean, origEdges } = dedupProjectedRingWithEdges(dRings[r]);
        const area = clean.length >= 4 ? Math.abs(ringSignedArea2d(clean)) : 0;
        if (clean.length < 4 || area === 0) {
          anyDegenerate = true;
          if (eligible[p]) flippedPairs.push([p, r]);
        } else if (
          eligible[p] &&
          hasRingOrientationFlipped(sRings[r], dRings[r])
        ) {
          flippedPairs.push([p, r]);
        }
        const box =
          clean.length > 0
            ? computeRingBBox(clean)
            : { minX: 0, maxX: 0, minY: 0, maxY: 0 };
        cClean.push(clean);
        cBoxes.push(box);
        cAreas.push(area);
        ringToCheck.push(c);
        ringToLocal.push(r);
        ringOrigEdges.push(origEdges);
        if (clean.length >= 4) {
          appendRingSegments(clean, nextRingId, allSegs, origEdges);
        }
        nextRingId++;
      }
      cleanPolys[c] = cClean;
      polyBoxes[c] = cBoxes;
      polyAreas[c] = cAreas;
    }

    const allTouches: TouchEvent[] = [];
    const badSegFlags = new Uint8Array(allSegs.length);
    const hasSegViolation = checkSegmentsAndTouches(
      allSegs,
      allTouches,
      badSegFlags
    );

    const intraTouches: TouchEvent[][] = cleanPolys.map(() => []);
    const interTouches: TouchEvent[] = [];
    for (let i = 0; i < allTouches.length; i++) {
      const t = allTouches[i];
      const cA = ringToCheck[t.ringA];
      const cB = ringToCheck[t.ringB];
      if (cA === cB) {
        const base = ringStart[cA];
        intraTouches[cA].push({
          ringA: t.ringA - base,
          segA: t.segA,
          ringB: t.ringB - base,
          segB: t.segB,
          x: t.x,
          y: t.y,
        });
      } else {
        interTouches.push(t);
      }
    }

    const holeFailPolys: number[] = [];
    if (!anyDegenerate) {
      for (let c = 0; c < m; c++) {
        if (
          !validatePolygonHoles(
            cleanPolys[c],
            polyBoxes[c],
            polyAreas[c],
            intraTouches[c]
          )
        ) {
          holeFailPolys.push(c);
        }
      }
    }

    const containFailPairs: Array<[number, number]> = [];
    if (!anyDegenerate && !hasSegViolation && holeFailPolys.length === 0) {
      for (let a = 0; a < m; a++) {
        for (let b = 0; b < m; b++) {
          if (a === b) continue;
          if (
            memberEntersPolygon(
              cleanPolys[a][0],
              polyBoxes[a][0],
              ringStart[a],
              cleanPolys[b],
              polyBoxes[b],
              ringStart[b],
              interTouches
            )
          ) {
            containFailPairs.push([a, b]);
          }
        }
      }
    }

    const isValid =
      !anyDegenerate &&
      flippedPairs.length === 0 &&
      !hasSegViolation &&
      holeFailPolys.length === 0 &&
      containFailPairs.length === 0;
    if (isValid) {
      return { src: curSrc, dst: curDst, verts: curVerts };
    }
    if (round === MAX_ADAPTIVE_ROUNDS) return null;

    const polyMarks: Array<Uint8Array[] | null> = new Array(nPolys).fill(null);
    const polyMidSrc: Array<Array<Array<Position | null>> | null> = new Array(
      nPolys
    ).fill(null);
    const polyMidDst: Array<Array<Array<Position | null>> | null> = new Array(
      nPolys
    ).fill(null);
    const ensurePoly = (p: number): Uint8Array[] => {
      if (polyMarks[p] === null) {
        const nR = curSrc[p].length;
        const mArr: Uint8Array[] = new Array(nR);
        const msArr: Array<Array<Position | null>> = new Array(nR);
        const mdArr: Array<Array<Position | null>> = new Array(nR);
        for (let r = 0; r < nR; r++) {
          const nE = curSrc[p][r].length - 1;
          mArr[r] = new Uint8Array(nE);
          msArr[r] = new Array<Position | null>(nE).fill(null);
          mdArr[r] = new Array<Position | null>(nE).fill(null);
        }
        polyMarks[p] = mArr;
        polyMidSrc[p] = msArr;
        polyMidDst[p] = mdArr;
      }
      return polyMarks[p]!;
    };

    let anyMarked = false;
    for (let i = 0; i < allSegs.length; i++) {
      const seg = allSegs[i];
      if (badSegFlags[seg.id] === 0) continue;
      const p = checkIndices[ringToCheck[seg.ringId]];
      if (!eligible[p]) continue;
      const r = ringToLocal[seg.ringId];
      ensurePoly(p)[r][seg.origEdgeIdx] = 1;
      anyMarked = true;
    }
    for (let i = 0; i < flippedPairs.length; i++) {
      const [p, r] = flippedPairs[i];
      if (!eligible[p]) continue;
      const mArr = ensurePoly(p);
      if (
        !markRingSagittaEdges(
          curSrc[p][r],
          curDst[p][r],
          mapPoint,
          checkLonJump,
          mArr[r],
          polyMidSrc[p]![r],
          polyMidDst[p]![r],
          null
        )
      ) {
        return null;
      }
      anyMarked = true;
    }
    for (let i = 0; i < holeFailPolys.length; i++) {
      const c = holeFailPolys[i];
      const p = checkIndices[c];
      if (!eligible[p]) continue;
      const mArr = ensurePoly(p);
      for (let r = 0; r < curSrc[p].length; r++) {
        if (
          !markRingSagittaEdges(
            curSrc[p][r],
            curDst[p][r],
            mapPoint,
            checkLonJump,
            mArr[r],
            polyMidSrc[p]![r],
            polyMidDst[p]![r],
            null
          )
        ) {
          return null;
        }
      }
      anyMarked = true;
    }
    for (let i = 0; i < containFailPairs.length; i++) {
      const [a, b] = containFailPairs[i];
      const pA = checkIndices[a];
      const pB = checkIndices[b];
      if (eligible[pA]) {
        const mA = ensurePoly(pA);
        if (
          !markRingSagittaEdges(
            curSrc[pA][0],
            curDst[pA][0],
            mapPoint,
            checkLonJump,
            mA[0],
            polyMidSrc[pA]![0],
            polyMidDst[pA]![0],
            polyBoxes[b][0]
          )
        ) {
          return null;
        }
        anyMarked = true;
      }
      if (eligible[pB]) {
        const mB = ensurePoly(pB);
        for (let r = 0; r < curSrc[pB].length; r++) {
          if (
            !markRingSagittaEdges(
              curSrc[pB][r],
              curDst[pB][r],
              mapPoint,
              checkLonJump,
              mB[r],
              polyMidSrc[pB]![r],
              polyMidDst[pB]![r],
              polyBoxes[a][0]
            )
          ) {
            return null;
          }
        }
        anyMarked = true;
      }
    }
    if (!anyMarked) {
      for (let p = 0; p < nPolys; p++) {
        if (!eligible[p]) continue;
        const mArr = ensurePoly(p);
        for (let r = 0; r < curSrc[p].length; r++) {
          if (
            !markRingSagittaEdges(
              curSrc[p][r],
              curDst[p][r],
              mapPoint,
              checkLonJump,
              mArr[r],
              polyMidSrc[p]![r],
              polyMidDst[p]![r],
              null
            )
          ) {
            return null;
          }
        }
      }
    }

    let totalAdded = 0;
    for (let p = 0; p < nPolys; p++) {
      const mArr = polyMarks[p];
      if (mArr === null) continue;
      for (let r = 0; r < mArr.length; r++) {
        const ring = curSrc[p][r];
        const rMarks = mArr[r];
        for (let i = 0; i < rMarks.length; i++) {
          if (rMarks[i] === 0) continue;
          const a = ring[i];
          const b = ring[i + 1];
          const mx = 0.5 * (a[0] + b[0]);
          const my = 0.5 * (a[1] + b[1]);
          if ((mx === a[0] && my === a[1]) || (mx === b[0] && my === b[1])) {
            rMarks[i] = 0;
            continue;
          }
          totalAdded++;
        }
      }
    }
    if (totalAdded === 0 || curVerts + totalAdded > maxVerts) return null;

    const nextSrc = curSrc.slice();
    const nextDst = curDst.slice();
    let nextVerts = curVerts;
    for (let p = 0; p < nPolys; p++) {
      const mArr = polyMarks[p];
      if (mArr === null) continue;
      const pVerts = countPolygonVertices(curSrc[p]);
      let pAdded = 0;
      for (let r = 0; r < mArr.length; r++) {
        for (let i = 0; i < mArr[r].length; i++) {
          if (mArr[r][i] !== 0) pAdded++;
        }
      }
      if (pAdded === 0) continue;
      const updated = applyPolygonBisections(
        curSrc[p],
        curDst[p],
        mArr,
        polyMidSrc[p]!,
        polyMidDst[p]!,
        mapPoint,
        checkLonJump,
        pVerts,
        pVerts + pAdded
      );
      if (updated === null) return null;
      nextSrc[p] = updated.src;
      nextDst[p] = updated.dst;
      nextVerts += updated.verts - pVerts;
    }
    curSrc = nextSrc;
    curDst = nextDst;
    curVerts = nextVerts;
  }
  return null;
}

// Computes net wrapped longitude change (in degrees, multiple of 360) around a closed ring
function ringNetWrappedLon(ring: Position[]): number {
  let total = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    let d = ring[i + 1][0] - ring[i][0];
    if (!Number.isFinite(d)) return 0;
    d %= 360;
    if (d > 180) d -= 360;
    else if (d < -180) d += 360;
    total += d;
  }
  return total;
}

// Returns true if a single ring is a planar non-antimeridian, non-polar ring eligible for linear
// lon/lat input densification. Rings with maxLonJump <= 180 are always eligible.
function isPlanarNonAntimeridianRing(
  ring: Position[],
  isHole: boolean,
  checkPolar = true
): boolean {
  if (maxRingLonJump(ring) <= 180) return true;
  if (ring.length < 4) return false;
  const sign = isHole ? -1 : 1;
  // Wide (> 180 deg) rings must follow planar RFC 7946 winding (outer CCW > 0, hole CW < 0);
  // opposite planar winding on a > 180 deg ring is dual to an RFC 7946 antimeridian ring.
  if (ringSignedArea2d(ring) * sign <= 0) return false;

  // Exclude rings that form a valid RFC 7946 antimeridian ring in [0, 360) longitude space
  const ring360: Position[] = new Array(ring.length);
  for (let i = 0; i < ring.length; i++) {
    ring360[i] = [((ring[i][0] % 360) + 360) % 360, ring[i][1]];
  }
  if (
    maxRingLonJump(ring360) <= 180 &&
    ringSignedArea2d(ring360) * sign > 0 &&
    isProjectedPolygonValid([ring360])
  ) {
    return false;
  }

  // Exclude genuine polar-enclosing rings (CCW outer wrapping +360 deg in Northern Hemisphere
  // or -360 deg in Southern Hemisphere, with opposite sign for polar holes).
  if (checkPolar) {
    const netWrap = ringNetWrappedLon(ring) * sign;
    if (Math.abs(netWrap) > 180) {
      const nVerts = ring.length - 1;
      let minLat = ring[0][1];
      let maxLat = minLat;
      let sumLat = ring[0][1];
      for (let i = 1; i < nVerts; i++) {
        const lat = ring[i][1];
        if (lat < minLat) minLat = lat;
        else if (lat > maxLat) maxLat = lat;
        sumLat += lat;
      }
      const midLat = 0.5 * (minLat + maxLat);
      const meanLat = sumLat / nVerts;
      if (
        (netWrap > 180 && (midLat >= 0 || meanLat >= 0)) ||
        (netWrap < -180 && (midLat <= 0 || meanLat <= 0))
      ) {
        return false;
      }
    }
  }
  return true;
}

// Returns true if all rings of a Polygon are eligible for linear lon/lat input densification
function isEligibleForInputDensification(rings: Position[][]): boolean {
  if (rings.length === 0) return false;
  if (maxPolygonLonJump(rings) <= 180) return true;
  if (!isPlanarNonAntimeridianRing(rings[0], false, true)) return false;
  const outerIsNonPolar =
    maxRingLonJump(rings[0]) > 180 ||
    Math.abs(ringNetWrappedLon(rings[0])) <= 180;
  for (let r = 1; r < rings.length; r++) {
    if (!isPlanarNonAntimeridianRing(rings[r], true, !outerIsNonPolar)) {
      return false;
    }
  }
  return true;
}

// Returns true if any > 180 deg lon-jump edge of llRings projects to a straight AEQD chord whose
// quarter-points leave the open longitude interval between its endpoints or cross a pole
function hasWideEdgeAeqdPoleCrossing(
  llRings: Position[][],
  projRings: Position[][],
  projection: GeoProjection
): boolean {
  const invert = projection.invert;
  if (!invert) return false;
  const count = Math.min(llRings.length, projRings.length);
  for (let r = 0; r < count; r++) {
    const llRing = llRings[r];
    const projRing = projRings[r];
    const n = Math.min(llRing.length, projRing.length) - 1;
    for (let i = 0; i < n; i++) {
      const lonA = llRing[i][0];
      const lonB = llRing[i + 1][0];
      if (Math.abs(lonB - lonA) <= 180) continue;
      const minLon = Math.min(lonA, lonB);
      const maxLon = Math.max(lonA, lonB);
      const ax = projRing[i][0];
      const ay = projRing[i][1];
      const bx = projRing[i + 1][0];
      const by = projRing[i + 1][1];
      let prevLon = lonA;
      for (let k = 1; k <= 3; k++) {
        const t = k * 0.25;
        const inv = invert([ax + (bx - ax) * t, ay + (by - ay) * t]);
        if (
          !inv ||
          !Number.isFinite(inv[0]) ||
          !Number.isFinite(inv[1]) ||
          Math.abs(inv[1]) >= 90 - 1e-9 ||
          !(inv[0] > minLon && inv[0] < maxLon) ||
          Math.abs(inv[0] - prevLon) > 180
        ) {
          return true;
        }
        prevLon = inv[0];
      }
      if (Math.abs(lonB - prevLon) > 180) return true;
    }
  }
  return false;
}

// Subdivides only > 180 deg lon-jump edges of a Polygon to <= maxStepDeg, returning null if
// no edge exceeds 180 deg or the result would exceed maxVerts
function splitWideLonEdges(
  rings: Position[][],
  maxStepDeg: number,
  maxVerts: number
): Position[][] | null {
  let total = 0;
  let subdivided = false;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    total += 1;
    for (let i = 0; i < ring.length - 1; i++) {
      const dlon = Math.abs(ring[i + 1][0] - ring[i][0]);
      const n = dlon > 180 ? Math.ceil(dlon / maxStepDeg) : 1;
      if (n > 1) subdivided = true;
      total += n;
    }
  }
  if (!subdivided || total > maxVerts) return null;
  return rings.map((ring) => {
    const out: Position[] = [ring[0]];
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i];
      const b = ring[i + 1];
      const dlon = b[0] - a[0];
      const dlat = b[1] - a[1];
      const absDlon = Math.abs(dlon);
      const n = absDlon > 180 ? Math.ceil(absDlon / maxStepDeg) : 1;
      for (let k = 1; k < n; k++) {
        const t = k / n;
        out.push([a[0] + dlon * t, a[1] + dlat * t]);
      }
      out.push(b);
    }
    return out;
  });
}

// Repairs a single non-antimeridian Polygon in AEQD projection using Stage 1 coarse uniform
// densification (matching exact parallel geometry when within budget) followed by Stage 2
// targeted adaptive edge bisection (handling sub-0.0625 deg bowing and high-vertex budgets).
function repairSingleProjectedPolygon(
  llRings: Position[][],
  projRings: Position[][],
  projection: GeoProjection,
  maxVerts: number
): { ll: Position[][]; proj: Position[][]; verts: number } | null {
  const widePoleCross = hasWideEdgeAeqdPoleCrossing(
    llRings,
    projRings,
    projection
  );
  if (
    !widePoleCross &&
    !hasPolygonOrientationFlipped(llRings, projRings) &&
    isProjectedPolygonValid(projRings)
  ) {
    return null;
  }
  if (!isProjectedPolygonValid(llRings)) return null;

  let baseLl = llRings;
  let baseProj = projRings;
  for (let s = 0; s < DENSIFY_STEPS_DEG.length; s++) {
    const stepDeg = DENSIFY_STEPS_DEG[s];
    const est = estimateDensifiedPolygonVertices(llRings, stepDeg);
    if (est === 0 || est > maxVerts) continue;
    const denseLl = densifyPolygonCoords(llRings, stepDeg);
    const denseProj = projectCoords(denseLl, projection) as Position[][];
    if (coordsIsNaN(denseProj)) continue;
    if (
      !hasPolygonOrientationFlipped(denseLl, denseProj) &&
      isProjectedPolygonValid(denseProj)
    ) {
      return { ll: denseLl, proj: denseProj, verts: est };
    }
    baseLl = denseLl;
    baseProj = denseProj;
  }

  // If Stage 1 exceeded maxVerts while a > 180 deg edge still crosses a pole/antimeridian,
  // pre-split only > 180 deg edges so chords remain on the planar non-antimeridian side.
  if (widePoleCross && baseLl === llRings) {
    const splitLl =
      splitWideLonEdges(llRings, 10, maxVerts) ??
      splitWideLonEdges(llRings, 45, maxVerts);
    if (splitLl !== null) {
      const splitProj = projectCoords(splitLl, projection) as Position[][];
      if (!coordsIsNaN(splitProj)) {
        if (
          !hasPolygonOrientationFlipped(splitLl, splitProj) &&
          isProjectedPolygonValid(splitProj)
        ) {
          return {
            ll: splitLl,
            proj: splitProj,
            verts: countPolygonVertices(splitLl),
          };
        }
        baseLl = splitLl;
        baseProj = splitProj;
      }
    }
  }
  if (
    widePoleCross &&
    baseLl === llRings &&
    !hasPolygonOrientationFlipped(llRings, projRings) &&
    isProjectedPolygonValid(projRings)
  ) {
    return null;
  }

  const mapForward = (pt: Position): Position | null =>
    projection(pt as [number, number]);
  const adapted = bisectPolygonAdaptive(
    baseLl,
    baseProj,
    mapForward,
    false,
    maxVerts
  );
  if (adapted !== null) {
    return { ll: adapted.src, proj: adapted.dst, verts: adapted.verts };
  }
  if (baseLl !== llRings && !widePoleCross) {
    const fromRaw = bisectPolygonAdaptive(
      llRings,
      projRings,
      mapForward,
      false,
      maxVerts
    );
    if (fromRaw !== null) {
      return { ll: fromRaw.src, proj: fromRaw.dst, verts: fromRaw.verts };
    }
  }
  return null;
}

// Adaptively densifies non-antimeridian, non-polar Polygon members (including valid wide > 180 deg
// planar polygons) whose AEQD projection breaks topology, flips ring orientation, or sends wide
// chords across a pole/antimeridian, leaving genuine antimeridian/polar members untouched.
function repairProjectedPolygonalInput(
  type: string,
  lonlatCoords: unknown,
  projCoords: unknown,
  projection: GeoProjection
): unknown {
  if (type === "Polygon") {
    const llRings = lonlatCoords as Position[][];
    const projRings = projCoords as Position[][];
    if (!isEligibleForInputDensification(llRings)) return projCoords;
    const repaired = repairSingleProjectedPolygon(
      llRings,
      projRings,
      projection,
      MAX_DENSIFIED_VERTICES
    );
    return repaired !== null ? repaired.proj : projCoords;
  }
  if (type !== "MultiPolygon") return projCoords;

  const llPolys = lonlatCoords as Position[][][];
  const projPolys = projCoords as Position[][][];
  const nPolys = llPolys.length;
  const eligible: boolean[] = new Array(nPolys);
  const memberVerts: number[] = new Array(nPolys);
  let totalVerts = 0;
  let eligibleCount = 0;
  for (let p = 0; p < nPolys; p++) {
    eligible[p] = isEligibleForInputDensification(llPolys[p]);
    if (eligible[p]) eligibleCount++;
    const v = countPolygonVertices(llPolys[p]);
    memberVerts[p] = v;
    totalVerts += v;
  }
  if (eligibleCount === 0) return projCoords;

  const curLl: Position[][][] = llPolys.slice();
  const curProj: Position[][][] = projPolys.slice();
  let modified = false;

  // Step A: repair each eligible (<= 180 deg) Polygon member individually
  for (let p = 0; p < nPolys; p++) {
    if (!eligible[p]) continue;
    const memberBudget = MAX_DENSIFIED_VERTICES - (totalVerts - memberVerts[p]);
    const repaired = repairSingleProjectedPolygon(
      curLl[p],
      curProj[p],
      projection,
      memberBudget
    );
    if (repaired !== null) {
      totalVerts = totalVerts - memberVerts[p] + repaired.verts;
      memberVerts[p] = repaired.verts;
      curLl[p] = repaired.ll;
      curProj[p] = repaired.proj;
      modified = true;
    }
  }

  // Step B: repair inter-member AEQD bowing across eligible members if needed
  let allIneligibleValid = true;
  const eligibleLl: Position[][][] = [];
  for (let p = 0; p < nPolys; p++) {
    if (eligible[p]) {
      eligibleLl.push(curLl[p]);
    } else if (!isProjectedPolygonValid(curProj[p])) {
      allIneligibleValid = false;
    }
  }
  if (nPolys > 1) {
    const checkSet = allIneligibleValid
      ? curProj
      : curProj.filter((_, p) => eligible[p]);
    if (
      checkSet.length > 1 &&
      !isProjectedPolygonalValid("MultiPolygon", checkSet) &&
      (eligibleLl.length <= 1 ||
        isProjectedPolygonalValid("MultiPolygon", eligibleLl))
    ) {
      let baseLl = curLl;
      let baseProj = curProj;
      for (let s = 0; s < DENSIFY_STEPS_DEG.length; s++) {
        const stepDeg = DENSIFY_STEPS_DEG[s];
        let candTotal = 0;
        let anySub = false;
        for (let p = 0; p < nPolys; p++) {
          if (!eligible[p]) {
            candTotal += memberVerts[p];
            continue;
          }
          const est = estimateDensifiedPolygonVertices(llPolys[p], stepDeg);
          if (est > 0) {
            anySub = true;
            candTotal += est;
          } else {
            candTotal += countPolygonVertices(llPolys[p]);
          }
        }
        if (!anySub || candTotal > MAX_DENSIFIED_VERTICES) continue;
        const candLl = curLl.slice();
        const candProj = curProj.slice();
        let candOk = true;
        for (let p = 0; p < nPolys; p++) {
          if (!eligible[p]) continue;
          const denseLl = densifyPolygonCoords(llPolys[p], stepDeg);
          const denseProj = projectCoords(denseLl, projection) as Position[][];
          if (
            coordsIsNaN(denseProj) ||
            hasPolygonOrientationFlipped(denseLl, denseProj)
          ) {
            candOk = false;
            break;
          }
          candLl[p] = denseLl;
          candProj[p] = denseProj;
        }
        if (!candOk) continue;
        const candCheckSet = allIneligibleValid
          ? candProj
          : candProj.filter((_, p) => eligible[p]);
        if (isProjectedPolygonalValid("MultiPolygon", candCheckSet)) {
          return candProj;
        }
        baseLl = candLl;
        baseProj = candProj;
      }

      const mapForward = (pt: Position): Position | null =>
        projection(pt as [number, number]);
      const adapted = bisectMultiPolygonAdaptive(
        baseLl,
        baseProj,
        eligible,
        allIneligibleValid,
        mapForward,
        false,
        MAX_DENSIFIED_VERTICES
      );
      if (adapted !== null) return adapted.dst;
      if (baseLl !== curLl) {
        const fromCur = bisectMultiPolygonAdaptive(
          curLl,
          curProj,
          eligible,
          allIneligibleValid,
          mapForward,
          false,
          MAX_DENSIFIED_VERTICES
        );
        if (fromCur !== null) return fromCur.dst;
      }
    }
  }

  return modified ? curProj : projCoords;
}

// Splits a single AEQD edge whose unprojected endpoints exceed 180 deg longitude jump by inserting
// exact collinear AEQD midpoints whenever each midpoint stays strictly between the endpoint
// longitudes (non-antimeridian) and away from the poles. Returns false if any sub-edge genuinely
// crosses +/-180 deg, hits a pole, or exceeds maxVerts.
function appendNonAntimeridianWideEdge(
  aSrc: Position,
  aDst: Position,
  bSrc: Position,
  bDst: Position,
  mapInverse: (pt: Position) => Position | null,
  depth: number,
  outSrc: Position[],
  outDst: Position[],
  maxVerts: number
): boolean {
  if (Math.abs(bDst[0] - aDst[0]) <= 180) {
    if (outSrc.length + 1 > maxVerts) return false;
    outSrc.push(bSrc);
    outDst.push(bDst);
    return true;
  }
  if (depth >= MAX_WIDE_SPLIT_DEPTH) return false;
  const mx = 0.5 * (aSrc[0] + bSrc[0]);
  const my = 0.5 * (aSrc[1] + bSrc[1]);
  if (
    (mx === aSrc[0] && my === aSrc[1]) ||
    (mx === bSrc[0] && my === bSrc[1])
  ) {
    return false;
  }
  const mSrc: Position = [mx, my];
  const mDst = mapInverse(mSrc);
  if (
    !mDst ||
    !Number.isFinite(mDst[0]) ||
    !Number.isFinite(mDst[1]) ||
    Math.abs(mDst[1]) >= 90 - 1e-9
  ) {
    return false;
  }
  const minLon = Math.min(aDst[0], bDst[0]);
  const maxLon = Math.max(aDst[0], bDst[0]);
  if (!(mDst[0] > minLon && mDst[0] < maxLon)) {
    return false;
  }
  if (
    !appendNonAntimeridianWideEdge(
      aSrc,
      aDst,
      mSrc,
      mDst,
      mapInverse,
      depth + 1,
      outSrc,
      outDst,
      maxVerts
    )
  ) {
    return false;
  }
  return appendNonAntimeridianWideEdge(
    mSrc,
    mDst,
    bSrc,
    bDst,
    mapInverse,
    depth + 1,
    outSrc,
    outDst,
    maxVerts
  );
}

// Pre-splits > 180 deg non-antimeridian AEQD edges of a single ring to <= 180 deg via exact
// collinear AEQD midpoints; returns null if any wide edge genuinely crosses +/-180 deg or a pole.
function splitNonAntimeridianWideRing(
  aeqdRing: Position[],
  unprojRing: Position[],
  mapInverse: (pt: Position) => Position | null,
  maxVerts: number
): { aeqd: Position[]; unproj: Position[] } | null {
  if (maxRingLonJump(unprojRing) <= 180) {
    return { aeqd: aeqdRing, unproj: unprojRing };
  }
  if (aeqdRing.length < 4 || aeqdRing.length > maxVerts) return null;
  const outSrc: Position[] = [aeqdRing[0]];
  const outDst: Position[] = [unprojRing[0]];
  for (let i = 0; i < aeqdRing.length - 1; i++) {
    if (
      !appendNonAntimeridianWideEdge(
        aeqdRing[i],
        unprojRing[i],
        aeqdRing[i + 1],
        unprojRing[i + 1],
        mapInverse,
        0,
        outSrc,
        outDst,
        maxVerts
      )
    ) {
      return null;
    }
  }
  return { aeqd: outSrc, unproj: outDst };
}

// Pre-splits > 180 deg non-antimeridian AEQD edges across all rings of a Polygon; returns null
// if any ring genuinely crosses +/-180 deg or encloses a pole across the antimeridian.
function splitNonAntimeridianWidePolygon(
  aeqdRings: Position[][],
  unprojRings: Position[][],
  mapInverse: (pt: Position) => Position | null,
  maxVerts: number
): { aeqd: Position[][]; unproj: Position[][]; verts: number } | null {
  let curVerts = countPolygonVertices(unprojRings);
  if (curVerts > maxVerts) return null;
  const outAeqd: Position[][] = new Array(aeqdRings.length);
  const outUnproj: Position[][] = new Array(unprojRings.length);
  for (let r = 0; r < unprojRings.length; r++) {
    if (maxRingLonJump(unprojRings[r]) <= 180) {
      outAeqd[r] = aeqdRings[r];
      outUnproj[r] = unprojRings[r];
      continue;
    }
    const ringBudget = maxVerts - (curVerts - unprojRings[r].length);
    const splitRing = splitNonAntimeridianWideRing(
      aeqdRings[r],
      unprojRings[r],
      mapInverse,
      ringBudget
    );
    if (splitRing === null) return null;
    curVerts = curVerts - unprojRings[r].length + splitRing.unproj.length;
    outAeqd[r] = splitRing.aeqd;
    outUnproj[r] = splitRing.unproj;
  }
  return { aeqd: outAeqd, unproj: outUnproj, verts: curVerts };
}

// Repairs non-antimeridian interior holes of a Polygon whose outer ring (or another ring) jumps
// > 180 deg, leaving genuine antimeridian/polar rings untouched while ensuring non-antimeridian
// holes stay simple, non-overlapping, and orientation-preserving (CW in lon/lat).
function repairEligibleUnprojectedHoles(
  aeqdRings: Position[][],
  unprojRings: Position[][],
  projection: GeoProjection,
  maxVerts: number
): { aeqd: Position[][]; unproj: Position[][]; verts: number } | null {
  if (unprojRings.length <= 1) return null;
  const mapInverse = (pt: Position): Position | null =>
    projection.invert!(pt as [number, number]);
  const curAeqd = aeqdRings.slice();
  const curUnproj = unprojRings.slice();
  let curVerts = countPolygonVertices(curUnproj);
  const eligibleHoleIdx: number[] = [];
  let modified = false;

  for (let r = 1; r < curUnproj.length; r++) {
    let holeAeqd = curAeqd[r];
    let holeUnproj = curUnproj[r];
    let holeSplit = false;
    const ringBudget = maxVerts - (curVerts - curUnproj[r].length);
    if (maxRingLonJump(holeUnproj) > 180) {
      const splitHole = splitNonAntimeridianWideRing(
        holeAeqd,
        holeUnproj,
        mapInverse,
        ringBudget
      );
      if (splitHole === null) continue;
      holeAeqd = splitHole.aeqd;
      holeUnproj = splitHole.unproj;
      holeSplit = true;
    }
    if (
      !hasRingOrientationFlipped(holeUnproj, holeAeqd) &&
      isProjectedPolygonValid([holeUnproj])
    ) {
      if (holeSplit) {
        curVerts = curVerts - curUnproj[r].length + holeUnproj.length;
        curAeqd[r] = holeAeqd;
        curUnproj[r] = holeUnproj;
        modified = true;
      }
      eligibleHoleIdx.push(r);
      continue;
    }
    const repaired = bisectPolygonAdaptive(
      [holeAeqd],
      [holeUnproj],
      mapInverse,
      true,
      ringBudget
    );
    if (repaired !== null) {
      curVerts = curVerts - curUnproj[r].length + repaired.verts;
      curAeqd[r] = repaired.src[0];
      curUnproj[r] = repaired.dst[0];
      eligibleHoleIdx.push(r);
      modified = true;
    }
  }

  if (eligibleHoleIdx.length >= 2) {
    const holeAeqdPolys = eligibleHoleIdx.map((r) => [curAeqd[r]]);
    const holeUnprojPolys = eligibleHoleIdx.map((r) => [curUnproj[r]]);
    if (!isProjectedPolygonalValid("MultiPolygon", holeUnprojPolys)) {
      let otherVerts = curVerts;
      for (let i = 0; i < eligibleHoleIdx.length; i++) {
        otherVerts -= curUnproj[eligibleHoleIdx[i]].length;
      }
      const adapted = bisectMultiPolygonAdaptive(
        holeAeqdPolys,
        holeUnprojPolys,
        eligibleHoleIdx.map(() => true),
        true,
        mapInverse,
        true,
        maxVerts - otherVerts
      );
      if (adapted !== null) {
        for (let i = 0; i < eligibleHoleIdx.length; i++) {
          const r = eligibleHoleIdx[i];
          curAeqd[r] = adapted.src[i][0];
          curUnproj[r] = adapted.dst[i][0];
        }
        curVerts = otherVerts + adapted.verts;
        modified = true;
      }
    }
  }

  return modified
    ? { aeqd: curAeqd, unproj: curUnproj, verts: curVerts }
    : null;
}

// Inserts exact collinear points in AEQD via targeted adaptive bisection for non-antimeridian
// output Polygon members (including wide > 180 deg chords that do not cross +/-180 deg, and
// non-antimeridian interior holes of polar/antimeridian outer rings) whose unprojected lon/lat
// rings self-intersect or flip orientation.
function repairUnprojectedPolygonalOutput(
  type: string,
  aeqdCoords: unknown,
  unprojCoords: unknown,
  projection: GeoProjection
): unknown {
  const mapInverse = (pt: Position): Position | null =>
    projection.invert!(pt as [number, number]);

  if (type === "Polygon") {
    const aeqdRings = aeqdCoords as Position[][];
    const unprojRings = unprojCoords as Position[][];
    let workAeqd = aeqdRings;
    let workUnproj = unprojRings;
    let splitWide = false;
    let polyEligible = maxPolygonLonJump(unprojRings) <= 180;
    if (!polyEligible) {
      const splitPoly = splitNonAntimeridianWidePolygon(
        aeqdRings,
        unprojRings,
        mapInverse,
        MAX_DENSIFIED_VERTICES
      );
      if (splitPoly !== null) {
        workAeqd = splitPoly.aeqd;
        workUnproj = splitPoly.unproj;
        splitWide = true;
        polyEligible = true;
      }
    }
    if (polyEligible) {
      if (
        !hasPolygonOrientationFlipped(workUnproj, workAeqd) &&
        isProjectedPolygonValid(workUnproj)
      ) {
        return splitWide ? workUnproj : unprojCoords;
      }
      const repaired = bisectPolygonAdaptive(
        workAeqd,
        workUnproj,
        mapInverse,
        true,
        MAX_DENSIFIED_VERTICES
      );
      if (repaired !== null) return repaired.dst;
    }
    const holesRepaired = repairEligibleUnprojectedHoles(
      aeqdRings,
      unprojRings,
      projection,
      MAX_DENSIFIED_VERTICES
    );
    return holesRepaired !== null ? holesRepaired.unproj : unprojCoords;
  }
  if (type !== "MultiPolygon") return unprojCoords;

  const aeqdPolys = aeqdCoords as Position[][][];
  const unprojPolys = unprojCoords as Position[][][];
  const nPolys = unprojPolys.length;
  const eligible: boolean[] = new Array(nPolys);
  const memberVerts: number[] = new Array(nPolys);
  let totalVerts = 0;
  let eligibleCount = 0;
  for (let p = 0; p < nPolys; p++) {
    eligible[p] = maxPolygonLonJump(unprojPolys[p]) <= 180;
    if (eligible[p]) eligibleCount++;
    const v = countPolygonVertices(unprojPolys[p]);
    memberVerts[p] = v;
    totalVerts += v;
  }

  const curAeqd: Position[][][] = aeqdPolys.slice();
  const curUnproj: Position[][][] = unprojPolys.slice();
  let modified = false;

  // Step A: repair each non-antimeridian output Polygon member individually (pre-splitting wide
  // non-antimeridian chords > 180 deg), and repair eligible interior holes of polar/AM members
  for (let p = 0; p < nPolys; p++) {
    const memberBudget = MAX_DENSIFIED_VERTICES - (totalVerts - memberVerts[p]);
    let workAeqd = curAeqd[p];
    let workUnproj = curUnproj[p];
    let splitWide = false;
    if (!eligible[p]) {
      const splitPoly = splitNonAntimeridianWidePolygon(
        workAeqd,
        workUnproj,
        mapInverse,
        memberBudget
      );
      if (splitPoly !== null) {
        workAeqd = splitPoly.aeqd;
        workUnproj = splitPoly.unproj;
        splitWide = true;
        eligible[p] = true;
        eligibleCount++;
      }
    }
    if (eligible[p]) {
      if (
        !hasPolygonOrientationFlipped(workUnproj, workAeqd) &&
        isProjectedPolygonValid(workUnproj)
      ) {
        if (splitWide) {
          const splitVerts = countPolygonVertices(workUnproj);
          totalVerts = totalVerts - memberVerts[p] + splitVerts;
          memberVerts[p] = splitVerts;
          curAeqd[p] = workAeqd;
          curUnproj[p] = workUnproj;
          modified = true;
        }
        continue;
      }
      const repaired = bisectPolygonAdaptive(
        workAeqd,
        workUnproj,
        mapInverse,
        true,
        memberBudget
      );
      if (repaired !== null) {
        totalVerts = totalVerts - memberVerts[p] + repaired.verts;
        memberVerts[p] = repaired.verts;
        curAeqd[p] = repaired.src;
        curUnproj[p] = repaired.dst;
        modified = true;
        continue;
      }
      // Full-polygon repair failed (e.g. coarse outer chord crossed +/-180 on subdivision):
      // leave outer untouched, exclude from <=180 Step B, and still repair <=180 interior holes.
      eligible[p] = false;
      eligibleCount--;
    }
    const holesRepaired = repairEligibleUnprojectedHoles(
      curAeqd[p],
      curUnproj[p],
      projection,
      memberBudget
    );
    if (holesRepaired !== null) {
      totalVerts = totalVerts - memberVerts[p] + holesRepaired.verts;
      memberVerts[p] = holesRepaired.verts;
      curAeqd[p] = holesRepaired.aeqd;
      curUnproj[p] = holesRepaired.unproj;
      modified = true;
    }
  }

  // Step B: repair inter-member lon/lat overlaps among eligible (<= 180 deg) output members
  if (eligibleCount > 1) {
    const eligibleUnproj: Position[][][] = [];
    for (let p = 0; p < nPolys; p++) {
      if (eligible[p]) eligibleUnproj.push(curUnproj[p]);
    }
    if (!isProjectedPolygonalValid("MultiPolygon", eligibleUnproj)) {
      const adapted = bisectMultiPolygonAdaptive(
        curAeqd,
        curUnproj,
        eligible,
        false,
        mapInverse,
        true,
        MAX_DENSIFIED_VERTICES
      );
      if (adapted !== null) return adapted.dst;
    }
  }

  return modified ? curUnproj : unprojCoords;
}

// Recursively buffers every leaf geometry inside a GeometryCollection while validating array structure
function bufferGeometryCollection(
  gc: GeometryCollection,
  properties: GeoJSON.GeoJsonProperties | undefined,
  radius: number,
  units: Units,
  steps: number,
  results: Feature<Polygon | MultiPolygon>[]
): void {
  if (!Array.isArray(gc.geometries)) {
    throw new Error("GeometryCollection geometries must be an array");
  }
  for (let i = 0; i < gc.geometries.length; i++) {
    if (!(i in gc.geometries)) continue;
    const geom = gc.geometries[i];
    if (!geom) continue;
    if (geom.type === "GeometryCollection") {
      bufferGeometryCollection(geom, properties, radius, units, steps, results);
      continue;
    }
    const input =
      properties !== undefined
        ? feature(geom, properties ? { ...properties } : undefined)
        : geom;
    const buffered = bufferFeature(input, radius, units, steps);
    if (buffered) {
      featureEach(buffered as Feature<Polygon | MultiPolygon>, function (sub) {
        if (sub) results.push(sub);
      });
    }
  }
}

/**
 * Calculates a buffer for input features for a given radius.
 *
 * When using a negative radius, the resulting geometry may be invalid if
 * it's too small compared to the radius magnitude. If the input is a
 * FeatureCollection, only valid members will be returned in the output
 * FeatureCollection - i.e., the output collection may have fewer members than
 * the input, or even be empty.
 *
 * @function
 * @param {FeatureCollection|Geometry|Feature<any>} geojson input to be buffered
 * @param {number} radius distance to draw the buffer (negative values are allowed)
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units="kilometers"] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}.
 * @param {number} [options.steps=8] number of steps
 * @returns {FeatureCollection|Feature<Polygon|MultiPolygon>|undefined} buffered features
 * @example
 * var point = turf.point([-90.548630, 14.616599]);
 * var buffered = turf.buffer(point, 500, {units: 'miles'});
 *
 * //addToMap
 * var addToMap = [point, buffered]
 */
function buffer<T extends GeoJSON.GeoJSON>(
  geojson: T,
  radius?: number,
  options?: { units?: Units; steps?: number }
): T extends FeatureCollection | GeometryCollection
  ? FeatureCollection<Polygon | MultiPolygon> | undefined
  : Feature<Polygon | MultiPolygon> | undefined {
  // Optional params
  options = options === undefined ? {} : options;

  // validation
  if (!geojson) throw new Error("geojson is required");
  if (
    typeof options !== "object" ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new Error("options must be an object");
  }

  // use user supplied options or default values
  var units = options.units === undefined ? "kilometers" : options.units;
  var steps = options.steps === undefined ? 8 : options.steps;

  if (
    typeof steps !== "number" ||
    !Number.isInteger(steps) ||
    steps <= 0 ||
    steps > MAX_STEPS
  ) {
    throw new Error(
      `steps must be a positive integer between 1 and ${MAX_STEPS}`
    );
  }

  // Allow negative buffers ("erosion") or zero-sized buffers ("repair geometry")
  if (radius === undefined) throw new Error("radius is required");
  if (typeof radius !== "number" || !Number.isFinite(radius)) {
    throw new Error("radius must be a finite number");
  }
  if (
    typeof units !== "string" ||
    !Object.prototype.hasOwnProperty.call(factors, units)
  ) {
    throw new Error(
      typeof units === "string"
        ? `${units} units is invalid`
        : "units is invalid"
    );
  }

  var results: Feature<Polygon | MultiPolygon>[] = [];
  switch (geojson.type) {
    case "GeometryCollection":
      bufferGeometryCollection(
        geojson,
        undefined,
        radius,
        units,
        steps,
        results
      );
      return featureCollection(results) as any;
    case "FeatureCollection":
      if (!Array.isArray(geojson.features)) {
        throw new Error("FeatureCollection features must be an array");
      }
      for (let i = 0; i < geojson.features.length; i++) {
        if (!(i in geojson.features)) continue;
        var multiBuffered = bufferFeature(
          geojson.features[i],
          radius,
          units,
          steps
        );
        if (multiBuffered) {
          featureEach(
            multiBuffered as Feature<Polygon | MultiPolygon>,
            function (buffered) {
              if (buffered) results.push(buffered);
            }
          );
        }
      }
      return featureCollection(results) as any;
  }
  return bufferFeature(geojson, radius, units, steps) as any;
}

/**
 * Buffer single Feature/Geometry
 *
 * @private
 * @param {Feature<any>} geojson input to be buffered
 * @param {number} radius distance to draw the buffer
 * @param {Units} [units='kilometers'] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}.
 * @param {number} [steps=8] number of steps
 * @returns {Feature<Polygon|MultiPolygon>} buffered feature
 */
function bufferFeature(
  geojson: any,
  radius: number,
  units: Units,
  steps: number
) {
  if (!geojson) return undefined;
  var properties =
    geojson.properties &&
    typeof geojson.properties === "object" &&
    !Array.isArray(geojson.properties)
      ? { ...geojson.properties }
      : {};
  var geometry = geojson.type === "Feature" ? geojson.geometry : geojson;
  if (!geometry) return undefined;

  // Geometry Types faster than jsts
  if (geometry.type === "GeometryCollection") {
    var results: Feature<Polygon | MultiPolygon>[] = [];
    bufferGeometryCollection(
      geometry,
      geojson.type === "Feature" ? properties : undefined,
      radius,
      units,
      steps,
      results
    );
    return featureCollection(results);
  }

  if (!hasValidCoordinates(geometry.coordinates)) return undefined;
  validateGeometryStructure(geometry);

  // JSTS buffer distance guard (before projection work when radius exceeds hemisphere/float limits)
  var distance = radiansToLength(lengthToRadians(radius, units), "meters");
  if (
    !Number.isFinite(distance) ||
    Math.abs(distance) > MAX_BUFFER_DISTANCE_METERS ||
    distance >= MAX_BUFFER_RADIUS_METERS
  ) {
    return undefined;
  }

  // Project GeoJSON to Azimuthal Equidistant projection (convert to Meters)
  var projection = defineProjection(geometry);
  if (!projection) return undefined;
  var projected = {
    type: geometry.type,
    coordinates: projectCoords(geometry.coordinates, projection),
  };
  if (coordsIsNaN(projected.coordinates)) return undefined;

  // If un-densified AEQD vertex projection breaks Polygon/MultiPolygon topology or flips ring
  // orientation (e.g. wide high-latitude edges bowing across holes or vertices), adaptively
  // densify non-antimeridian (<= 180 deg) members until AEQD topology and ring orientation match.
  if (geometry.type === "Polygon" || geometry.type === "MultiPolygon") {
    const repairedProj = repairProjectedPolygonalInput(
      geometry.type,
      geometry.coordinates,
      projected.coordinates,
      projection
    );
    if (repairedProj !== projected.coordinates) {
      projected = {
        type: geometry.type,
        coordinates: repairedProj as Position[][] | Position[][][],
      };
    }
  }

  // JSTS buffer operation
  var reader = new GeoJSONReader();
  var geom = reader.read(projected);
  var buffered = BufferOp.bufferOp(geom, distance, steps);
  if (!buffered) return undefined;
  var writer = new GeoJSONWriter();
  buffered = writer.write(buffered);

  // Detect if empty or non-finite geometries
  if (!buffered || coordsIsNaN(buffered.coordinates)) return undefined;

  // Guard Azimuthal Equidistant open-disk domain (< pi * earthRadius) to prevent
  // antipodal fold-over (winding reversal or zero-area collapse at 2*pi*R)
  var translate = projection.translate();
  if (
    !isWithinAzimuthalDisk(buffered.coordinates, translate[0], translate[1])
  ) {
    return undefined;
  }

  // Unproject coordinates (convert to Degrees)
  var result = {
    type: buffered.type,
    coordinates: unprojectCoords(buffered.coordinates, projection),
  };

  if (coordsIsNaN(result.coordinates)) return undefined;
  var lat0 = -projection.rotate()[1];
  if (
    hasHemisphereOverflow(
      result.type,
      buffered.coordinates,
      lat0,
      translate[0],
      translate[1]
    )
  ) {
    return undefined;
  }

  // If unprojecting long straight AEQD output edges introduces a 2D lon/lat self-intersection
  // or ring orientation flip (e.g. a wide high-latitude chord slicing back across a rounded
  // corner cap), insert exact collinear points in AEQD per non-antimeridian member/ring before unprojecting.
  if (result.type === "Polygon" || result.type === "MultiPolygon") {
    const repairedUnproj = repairUnprojectedPolygonalOutput(
      result.type,
      buffered.coordinates,
      result.coordinates,
      projection
    );
    if (repairedUnproj !== result.coordinates) {
      result = {
        type: buffered.type,
        coordinates: repairedUnproj as Position[][] | Position[][][],
      };
    }
  }

  if (
    hasAntipodalInvertedOuterRing(
      result.type,
      buffered.coordinates,
      result.coordinates,
      translate[0],
      translate[1]
    )
  ) {
    return undefined;
  }

  return feature(result, properties);
}

/**
 * Coordinates isNaN
 *
 * @private
 * @param {Array<any>} coords GeoJSON Coordinates
 * @returns {boolean} if NaN exists
 */
function coordsIsNaN(coords: any[]) {
  return !hasValidCoordinates(coords);
}

/**
 * Project coordinates to projection
 *
 * @private
 * @param {Array<any>} coords to project
 * @param {GeoProjection} proj D3 Geo Projection
 * @returns {Array<any>} projected coordinates
 */
function projectCoords(coords: any[], proj: GeoProjection): any[] {
  if (coords.length === 0) return [];
  if (!Array.isArray(coords[0])) {
    return proj(coords as [number, number])!;
  }
  return coords.map(function (coord) {
    return projectCoords(coord, proj);
  });
}

/**
 * Un-Project coordinates to projection
 *
 * @private
 * @param {Array<any>} coords to un-project
 * @param {GeoProjection} proj D3 Geo Projection
 * @returns {Array<any>} un-projected coordinates
 */
function unprojectCoords(coords: any[], proj: GeoProjection): any[] {
  if (coords.length === 0) return [];
  if (!Array.isArray(coords[0])) {
    return proj.invert!(coords as [number, number])!;
  }
  return coords.map(function (coord) {
    return unprojectCoords(coord, proj);
  });
}

/**
 * Define Azimuthal Equidistant projection
 *
 * @private
 * @param {Geometry|Feature<any>} geojson Base projection on center of GeoJSON
 * @returns {GeoProjection} D3 Geo Azimuthal Equidistant Projection
 */
function defineProjection(geojson: GeoJSON.GeoJSON) {
  var coords = center(geojson).geometry.coordinates;
  if (!Number.isFinite(coords[0]) || !Number.isFinite(coords[1])) {
    return undefined;
  }
  var rotation: [number, number] = [-coords[0], -coords[1]];
  return geoAzimuthalEquidistant().rotate(rotation).scale(earthRadius);
}

export { buffer };
export default buffer;
