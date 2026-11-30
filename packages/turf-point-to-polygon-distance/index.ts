import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import {
  BBox,
  Feature,
  Point,
  Polygon,
  MultiPolygon,
  LineString,
  Position,
} from "geojson";
import { pointToLineDistance } from "@turf/point-to-line-distance";
import { polygonToLine } from "@turf/polygon-to-line";
import { getGeom } from "@turf/invariant";
import { flattenEach } from "@turf/meta";
import { factors, Units } from "@turf/helpers";

const PI_OVER_180 = Math.PI / 180;

type BBox2D = [number, number, number, number];

/**
 * Calculates the distance from a point to the edges of a polygon or multi-polygon.
 * Returns negative values for points inside the polygon.
 * Handles polygons with holes and multi-polygons.
 * A hole is treated as the exterior of the polygon.
 *
 * @param {Feature<Point> | Point | Position} point Input point
 * @param {Feature<Polygon | MultiPolygon> | Polygon | MultiPolygon} polygonOrMultiPolygon Input polygon or multipolygon
 * @param {Object} options Optional parameters
 * @param {Units} options.units Units of the result e.g. "kilometers", "miles", "meters"
 * @param {"geodesic" | "planar"} options.method Method of the result
 * @returns {number} Distance in meters (negative values for points inside the polygon)
 * @throws {Error} If input geometries are invalid
 */
export function pointToPolygonDistance(
  point: Feature<Point> | Point | Position,
  polygonOrMultiPolygon:
    Feature<Polygon | MultiPolygon> | Polygon | MultiPolygon,
  options: {
    units?: Units;
    method?: "geodesic" | "planar";
  } = {}
): number {
  if (
    typeof options !== "object" ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new Error("options must be an object");
  }
  const method = options.method ?? "geodesic";
  if (method !== "geodesic" && method !== "planar") {
    throw new Error("method must be 'geodesic' or 'planar'");
  }
  const units = options.units ?? "kilometers";
  if (
    typeof units !== "string" ||
    !Object.prototype.hasOwnProperty.call(factors, units)
  ) {
    throw new Error("units is invalid");
  }

  // Input validation
  if (!point) throw new Error("point is required");
  if (!polygonOrMultiPolygon || typeof polygonOrMultiPolygon !== "object") {
    throw new Error("polygon or multi-polygon is required");
  }

  const ptCoord = extractPointCoord(point);
  const geom = getGeom(polygonOrMultiPolygon);
  if (!geom || typeof geom !== "object") {
    throw new Error("polygon or multi-polygon geometry is required");
  }
  const geomType: string = geom.type;
  if (geomType !== "Polygon" && geomType !== "MultiPolygon") {
    throw new Error("polygon or multi-polygon is required");
  }

  if (geom.type === "MultiPolygon") {
    if (!Array.isArray(geom.coordinates) || geom.coordinates.length === 0) {
      throw new Error("multipolygon must have at least one polygon");
    }
    for (let i = 0; i < geom.coordinates.length; i++) {
      validatePolygonRings(geom.coordinates[i]);
    }
  } else {
    validatePolygonRings(geom.coordinates);
  }

  // Innermost valid bbox wins (Geometry.bbox > Feature.bbox), matching booleanPointInPolygon.
  let planarAm: { minX: number; maxX: number } | null = null;
  let planarBBox: BBox | undefined;
  if (method === "planar") {
    const geomBBox = parseBBox2D(geom.bbox);
    const featBBox =
      geomBBox === null && polygonOrMultiPolygon !== geom
        ? parseBBox2D(polygonOrMultiPolygon.bbox)
        : null;
    const parsedBBox = geomBBox ?? featBBox;
    const rawBBox =
      geomBBox !== null
        ? geom.bbox
        : featBBox !== null
          ? polygonOrMultiPolygon.bbox
          : undefined;
    if (parsedBBox !== null && rawBBox !== undefined) {
      if (parsedBBox[0] > parsedBBox[2]) {
        const allPolys: Position[][][] =
          geom.type === "MultiPolygon" ? geom.coordinates : [geom.coordinates];
        if (allPolysFitAntimeridian(allPolys, parsedBBox[0], parsedBBox[2])) {
          planarAm = { minX: parsedBBox[0], maxX: parsedBBox[2] };
          planarBBox = rawBBox;
        }
      } else {
        planarBBox = rawBBox;
      }
    }
  }

  if (geom.type === "MultiPolygon") {
    let minAbsDistance = Infinity;
    let insideAny = false;
    for (let i = 0; i < geom.coordinates.length; i++) {
      const d = polygonRingsDistance(
        ptCoord,
        geom.coordinates[i],
        method,
        units,
        planarBBox,
        planarAm
      );
      if (d === 0) {
        return 0;
      }
      if (d < 0) {
        insideAny = true;
      }
      const absD = Math.abs(d);
      if (absD < minAbsDistance) {
        minAbsDistance = absD;
      }
    }
    if (minAbsDistance === 0) {
      return 0;
    }
    return insideAny ? -minAbsDistance : minAbsDistance;
  }

  return polygonRingsDistance(
    ptCoord,
    geom.coordinates,
    method,
    units,
    planarBBox,
    planarAm
  );
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function validatePosition(pos: unknown): asserts pos is Position {
  if (!Array.isArray(pos) || pos.length < 2) {
    throw new Error("coordinates must contain valid positions");
  }
  for (let i = 0; i < pos.length; i++) {
    if (typeof pos[i] !== "number" || !Number.isFinite(pos[i])) {
      throw new Error("coordinates must contain finite numbers");
    }
  }
}

function extractPointCoord(point: unknown): Position {
  if (Array.isArray(point)) {
    validatePosition(point);
    return point.slice();
  }
  if (typeof point === "object" && point !== null) {
    const obj = point as {
      type?: unknown;
      coordinates?: unknown;
      geometry?: unknown;
    };
    if (obj.type === "Point") {
      validatePosition(obj.coordinates);
      return obj.coordinates.slice();
    }
    if (
      obj.type === "Feature" &&
      typeof obj.geometry === "object" &&
      obj.geometry !== null
    ) {
      const featGeom = obj.geometry as {
        type?: unknown;
        coordinates?: unknown;
      };
      if (featGeom.type === "Point") {
        validatePosition(featGeom.coordinates);
        return featGeom.coordinates.slice();
      }
    }
  }
  throw new Error("point must be a GeoJSON Point or Position");
}

function validateRing(ring: unknown): void {
  if (!Array.isArray(ring) || ring.length < 4) {
    throw new Error(
      "Each LinearRing of a Polygon must have 4 or more Positions."
    );
  }
  for (let i = 0; i < ring.length; i++) {
    validatePosition(ring[i]);
  }
  const first = ring[0] as Position;
  const last = ring[ring.length - 1] as Position;
  if (first.length !== last.length) {
    throw new Error("First and last Position are not equivalent.");
  }
  for (let j = 0; j < first.length; j++) {
    if (first[j] !== last[j]) {
      throw new Error("First and last Position are not equivalent.");
    }
  }
}

function validatePolygonRings(rings: unknown): void {
  if (!Array.isArray(rings) || rings.length === 0) {
    throw new Error("polygon must have at least one ring");
  }
  for (let i = 0; i < rings.length; i++) {
    validateRing(rings[i]);
  }
}

function parseBBox2D(bbox: unknown): BBox2D | null {
  if (!Array.isArray(bbox)) {
    return null;
  }
  const len = bbox.length;
  if (len !== 4 && len !== 6) {
    return null;
  }
  const minX: unknown = bbox[0];
  const minY: unknown = bbox[1];
  const maxX: unknown = len === 6 ? bbox[3] : bbox[2];
  const maxY: unknown = len === 6 ? bbox[4] : bbox[3];
  if (
    typeof minX !== "number" ||
    typeof minY !== "number" ||
    typeof maxX !== "number" ||
    typeof maxY !== "number" ||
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

// Exact comparison of finite float64 x against (bound + shift), where |bound| <= 180 and shift is +-360.
function cmpWithShift(x: number, bound: number, shift: number): -1 | 0 | 1 {
  const s = bound + shift;
  if (x < s) {
    return -1;
  }
  if (x > s) {
    return 1;
  }
  const v = s - bound;
  const e = bound - (s - v) + (shift - v);
  return e > 0 ? -1 : e < 0 ? 1 : 0;
}

function fitsAntimeridianX(x: number, minX: number, maxX: number): boolean {
  return (
    (x >= minX && cmpWithShift(x, maxX, 360) <= 0) ||
    (x <= maxX && cmpWithShift(x, minX, -360) >= 0)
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

// Shortest signed longitude difference in [-180, 180].
function wrapLonDeltaDeg(delta: number): number {
  if (delta >= -180 && delta <= 180) {
    return delta;
  }
  const wrapped = ((((delta + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && delta > 0 ? 180 : wrapped;
}

type SphericalRingInfo =
  | {
      readonly kind: "polar";
      readonly interiorPole: 1 | -1;
      readonly sumN: number;
      readonly sumS: number;
    }
  | {
      readonly kind: "nonpolar";
      readonly exteriorRefSum: number;
    }
  | {
      readonly kind: "rfc7946";
      readonly interiorPole: 1 | -1 | 0;
      readonly sumN: number | null;
      readonly sumS: number | null;
    };

// Exact local-ENU angle sum evaluated at exact North (+1) or South (-1) pole via
// colatitude half-angles; returns null if any vertex or geodesic edge touches that pole.
function sphericalRingAngleSumAtPole(
  poleSign: 1 | -1,
  ring: Position[]
): number | null {
  const n = ring.length;
  if (n < 4) {
    return null;
  }
  let sum = 0;
  let prevLon = 0;
  let prevS = 0;
  let prevC = 0;

  for (let i = 0; i < n; i++) {
    const v = ring[i];
    const colatDeg = 90 - poleSign * v[1];
    if (colatDeg <= 0 || colatDeg > 180) {
      return null;
    }
    let s: number;
    let c: number;
    if (colatDeg === 180) {
      s = 1;
      c = 0;
    } else {
      const halfColat = colatDeg * 0.5 * PI_OVER_180;
      s = Math.sin(halfColat);
      c = Math.cos(halfColat);
    }

    if (i > 0) {
      const dLon = wrapLonDeltaDeg(v[0] - prevLon) * PI_OVER_180;
      const cc = prevC * c;
      const cross = poleSign * cc * Math.sin(dLon);
      const dot = prevS * s + cc * Math.cos(dLon);
      if (dot <= 0 && Math.abs(cross) <= 1e-12 * (1 - dot)) {
        return null;
      }
      sum += Math.atan2(cross, dot);
    }

    prevLon = v[0];
    prevS = s;
    prevC = c;
  }

  return sum;
}

// Classifies a simple spherical ring by evaluating S(N) and S(S).
// On S^2 \ R, S(P) = +A_right/2 on the left of R and -A_left/2 on the right, so the two
// components always differ by exactly 2*pi regardless of ring area (0 < A < 4*pi).
// - Neither pole touched: polar separates N and S (|S(N) - S(S)| > pi); non-polar leaves
//   both poles in the same exterior component.
// - One pole touched: if |S(P_free)| < pi - 1e-12, P_free lies strictly in the > 2*pi
//   component and is unambiguously exterior (both CW & CCW < 2*pi rings); otherwise
//   P_free lies in the <= 2*pi component (enclosing P_free or > 2*pi mask excluding P_free),
//   resolved by RFC 7946 right-hand rule.
// - Both poles touched: resolved by RFC 7946 right-hand rule (supports both < 2*pi and > 2*pi).
function classifySphericalRing(ring: Position[]): SphericalRingInfo {
  const sumN = sphericalRingAngleSumAtPole(1, ring);
  const sumS = sphericalRingAngleSumAtPole(-1, ring);
  if (sumN !== null && sumS !== null) {
    const diff = sumN - sumS;
    if (Math.abs(diff) > Math.PI) {
      return {
        kind: "polar",
        interiorPole: diff > 0 ? 1 : -1,
        sumN,
        sumS,
      };
    }
    return {
      kind: "nonpolar",
      exteriorRefSum: sumN,
    };
  }
  if (sumN !== null) {
    if (Math.abs(sumN) < Math.PI - 1e-12) {
      return {
        kind: "nonpolar",
        exteriorRefSum: sumN,
      };
    }
    return {
      kind: "rfc7946",
      interiorPole: sumN > 0 ? 1 : 0,
      sumN,
      sumS: null,
    };
  }
  if (sumS !== null) {
    if (Math.abs(sumS) < Math.PI - 1e-12) {
      return {
        kind: "nonpolar",
        exteriorRefSum: sumS,
      };
    }
    return {
      kind: "rfc7946",
      interiorPole: sumS > 0 ? -1 : 0,
      sumN: null,
      sumS,
    };
  }
  return {
    kind: "rfc7946",
    interiorPole: 0,
    sumN: null,
    sumS: null,
  };
}

// Exact Gauss-Bonnet half-solid-angle sum in the local ENU frame at pt:
// sum_i atan2(P . ((V_i - P) x (V_{i+1} - P)), (V_i - P) . (V_{i+1} - P)).
function sphericalRingAngleSum(pt: Position, ring: Position[]): number {
  const lat0 = pt[1];
  if (lat0 === 90) {
    const atN = sphericalRingAngleSumAtPole(1, ring);
    if (atN !== null) {
      return atN;
    }
  } else if (lat0 === -90) {
    const atS = sphericalRingAngleSumAtPole(-1, ring);
    if (atS !== null) {
      return atS;
    }
  }

  const n = ring.length;
  const lon0 = pt[0];
  const phi0 = lat0 * PI_OVER_180;
  const sinPhi0 = Math.sin(phi0);
  const cosPhi0 = Math.cos(phi0);

  let sum = 0;
  let uE = 0;
  let uN = 0;
  let uP = 0;

  for (let i = 0; i < n; i++) {
    const v = ring[i];
    const dLon = wrapLonDeltaDeg(v[0] - lon0) * PI_OVER_180;
    const phi = v[1] * PI_OVER_180;
    const dPhi = (v[1] - lat0) * PI_OVER_180;
    const cosPhi = Math.abs(v[1]) === 90 ? 0 : Math.cos(phi);
    const sinHalfDLon = Math.sin(dLon * 0.5);
    const sinHalfDPhi = Math.sin(dPhi * 0.5);
    const sinHalfDLonSq = sinHalfDLon * sinHalfDLon;

    const vE = cosPhi * Math.sin(dLon);
    const vN = Math.sin(dPhi) + 2 * cosPhi * sinPhi0 * sinHalfDLonSq;
    const vP =
      -2 * sinHalfDPhi * sinHalfDPhi - 2 * cosPhi * cosPhi0 * sinHalfDLonSq;

    if (i > 0) {
      const cross = uE * vN - uN * vE;
      const dot = uE * vE + uN * vN + uP * vP;
      sum += Math.atan2(cross, dot);
    }
    uE = vE;
    uN = vN;
    uP = vP;
  }

  return sum;
}

// Exact spherical point-in-ring test on S^2 matching great-circle geodesic edges.
// - Non-polar rings (including < 2*pi 1-pole-touched rings where P_free is in the > 2*pi
//   exterior): interior is opposite exteriorRefSum (|S(pt) - exteriorRefSum| > pi), CW/CCW invariant.
// - Polar outer rings (outerInfo === null): RFC 7946 right-hand rule (left side, containing
//   interiorPole, continuous across the equator with zero tie-break cliff).
// - Polar holes inside an outer enclosing a pole: cuts out the outer-enclosed pole side
//   regardless of hole winding.
// - Pole-touching rfc7946 rings (1 pole touched with |S(P_free)| >= pi - 1e-12, or both poles
//   touched): outer uses RFC 7946 CCW left side (S > 0); 1-pole-touched holes use
//   outerInteriorPole to choose the free-pole side iff the outer strictly encloses it (CW/CCW
//   invariant), while both-poles-touched holes use RFC 7946 CW right side (S < 0).
function isPointInSphericalRing(
  pt: Position,
  ring: Position[],
  info: SphericalRingInfo,
  outerInfo: SphericalRingInfo | null = null
): boolean {
  if (ring.length < 4) {
    return false;
  }
  const sum = sphericalRingAngleSum(pt, ring);
  if (info.kind === "polar") {
    if (outerInfo !== null) {
      const targetPole =
        outerInfo.kind === "nonpolar" ? 0 : outerInfo.interiorPole;
      if (targetPole === 0) {
        const absSum = Math.abs(sum);
        if (Math.abs(absSum - Math.PI) <= 1e-12) {
          return sum < 0;
        }
        return absSum > Math.PI;
      }
      const refSum = targetPole === 1 ? info.sumN : info.sumS;
      return Math.abs(sum - refSum) < Math.PI;
    }
    const refSum = info.interiorPole === 1 ? info.sumN : info.sumS;
    return Math.abs(sum - refSum) < Math.PI;
  }
  if (info.kind === "nonpolar") {
    return Math.abs(sum - info.exteriorRefSum) > Math.PI;
  }
  if (outerInfo !== null) {
    const outerInteriorPole =
      outerInfo.kind === "nonpolar" ? 0 : outerInfo.interiorPole;
    if (info.sumN !== null) {
      return outerInteriorPole === 1
        ? Math.abs(sum - info.sumN) < Math.PI
        : Math.abs(sum - info.sumN) > Math.PI;
    }
    if (info.sumS !== null) {
      return outerInteriorPole === -1
        ? Math.abs(sum - info.sumS) < Math.PI
        : Math.abs(sum - info.sumS) > Math.PI;
    }
    return sum < 0;
  }
  return sum > 0;
}

function singleRingDistance(
  pt: Position,
  ring: Position[],
  method: "geodesic" | "planar",
  units: Units,
  planarBBox: BBox | undefined,
  planarAm: { minX: number; maxX: number } | null,
  sphericalInfo: SphericalRingInfo | null,
  outerSphericalInfo: SphericalRingInfo | null
): number {
  let linePt = pt;
  let lineGeom: Polygon = { type: "Polygon", coordinates: [ring] };
  if (method === "planar") {
    const lineRing = new Array<Position>(ring.length);
    if (planarAm !== null) {
      let minLon = Infinity;
      let maxLon = -Infinity;
      for (let i = 0; i < ring.length; i++) {
        const c = ring[i];
        const lon = c[0] <= planarAm.maxX ? c[0] + 360 : c[0];
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        lineRing[i] = [lon, c[1]];
      }
      const midLon = (minLon + maxLon) / 2;
      const shift = Math.ceil((midLon - pt[0]) / 360 - 0.5);
      linePt = shift !== 0 ? [pt[0] + shift * 360, pt[1]] : pt;
    } else {
      for (let i = 0; i < ring.length; i++) {
        const c = ring[i];
        lineRing[i] = [c[0], c[1]];
      }
    }
    lineGeom = { type: "Polygon", coordinates: [lineRing] };
  }

  const lines = polygonToLine(lineGeom);
  let minDistance = Infinity;
  flattenEach(lines, (feature) => {
    minDistance = Math.min(
      minDistance,
      pointToLineDistance(linePt, feature as Feature<LineString>, {
        method,
        units,
      })
    );
  });

  if (minDistance === 0) {
    return 0;
  }

  if (method === "geodesic") {
    const info = sphericalInfo ?? classifySphericalRing(ring);
    return isPointInSphericalRing(pt, ring, info, outerSphericalInfo)
      ? -minDistance
      : minDistance;
  }

  const ringGeom: Polygon =
    planarBBox !== undefined
      ? { type: "Polygon", coordinates: [ring], bbox: planarBBox }
      : { type: "Polygon", coordinates: [ring] };
  return booleanPointInPolygon(pt, ringGeom) ? -minDistance : minDistance;
}

function polygonRingsDistance(
  pt: Position,
  rings: Position[][],
  method: "geodesic" | "planar",
  units: Units,
  planarBBox: BBox | undefined,
  planarAm: { minX: number; maxX: number } | null
): number {
  const outerSphericalInfo =
    method === "geodesic" ? classifySphericalRing(rings[0]) : null;
  const exteriorDistance = singleRingDistance(
    pt,
    rings[0],
    method,
    units,
    planarBBox,
    planarAm,
    outerSphericalInfo,
    null
  );
  if (rings.length === 1 || exteriorDistance >= 0) {
    return normalizeZero(exteriorDistance);
  }
  // Point is strictly inside the exterior ring (exteriorDistance < 0).
  let insideAnyHole = false;
  let minInsideHoleDist = Infinity;
  let minOutsideHoleDist = Infinity;
  for (let i = 1; i < rings.length; i++) {
    const holeDistance = singleRingDistance(
      pt,
      rings[i],
      method,
      units,
      planarBBox,
      planarAm,
      null,
      outerSphericalInfo
    );
    if (holeDistance === 0) {
      return 0;
    }
    if (holeDistance < 0) {
      insideAnyHole = true;
      const absHole = Math.abs(holeDistance);
      if (absHole < minInsideHoleDist) {
        minInsideHoleDist = absHole;
      }
    } else if (holeDistance < minOutsideHoleDist) {
      minOutsideHoleDist = holeDistance;
    }
  }
  if (insideAnyHole) {
    return minInsideHoleDist;
  }
  // Point is inside the exterior ring and outside every hole.
  return normalizeZero(Math.max(-minOutsideHoleDist, exteriorDistance));
}

export default pointToPolygonDistance;
