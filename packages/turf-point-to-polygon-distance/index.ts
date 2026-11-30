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

function fitsAntimeridianX(x: number, minX: number, maxX: number): boolean {
  return (x >= minX && x <= maxX + 360) || (x <= maxX && x >= minX - 360);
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

// Exact spherical point-in-ring test on the unit sphere S^2 matching great-circle geodesic edges.
// Computes sum_i atan2(P . ((V_i - P) x (V_{i+1} - P)), (V_i - P) . (V_{i+1} - P)) in the local
// ENU frame at P to avoid 1 - cos cancellation on small rings. For any simple ring bounding a < 2*pi
// spherical region (CW or CCW), |sum| = 2*pi - A/2 > pi inside and |sum| = A/2 < pi outside;
// exact hemisphere ties (|sum| = pi) follow the RFC 7946 right-hand rule (interior on the left).
function isPointInSphericalRing(pt: Position, ring: Position[]): boolean {
  const n = ring.length;
  if (n < 4) {
    return false;
  }
  const lon0 = pt[0];
  const lat0 = pt[1];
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
    const cosPhi = Math.cos(phi);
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

  const absSum = Math.abs(sum);
  if (Math.abs(absSum - Math.PI) <= 1e-12) {
    return sum > 0;
  }
  return absSum > Math.PI;
}

function singleRingDistance(
  pt: Position,
  ring: Position[],
  method: "geodesic" | "planar",
  units: Units,
  planarBBox: BBox | undefined,
  planarAm: { minX: number; maxX: number } | null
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
    return isPointInSphericalRing(pt, ring) ? -minDistance : minDistance;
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
  const exteriorDistance = singleRingDistance(
    pt,
    rings[0],
    method,
    units,
    planarBBox,
    planarAm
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
      planarAm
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
