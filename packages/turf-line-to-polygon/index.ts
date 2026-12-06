import {
  Feature,
  FeatureCollection,
  MultiLineString,
  LineString,
  GeoJsonProperties,
  BBox,
  Position,
} from "geojson";
import { getGeom } from "@turf/invariant";
import { polygon, multiPolygon } from "@turf/helpers";
import { clone } from "@turf/clone";

const PI_OVER_180 = Math.PI / 180;
const TWO_PI = 2 * Math.PI;
const FOUR_PI = 4 * Math.PI;
const GEO_BOUNDARY_TOL = 1e-9;
const MAX_EXACT_MERIDIAN_PROBES = 4096;

interface RingMeta {
  coords: Position[];
  n: number;
  bbox: BBox;
  allGeo360: boolean;
  isFullLonSpan: boolean;
  hasFullGlobeSpan: boolean;
  hasOpposingWalls: boolean;
  hasPoleCutOpposingWalls: boolean;
  hasFullHeightOpposingWalls: boolean;
  isFullLonWorldRing: boolean;
  hasAntimeridianJump: boolean;
  isPolar: boolean;
  polarPole: -1 | 0 | 1;
  polarCapArea: number;
  minGeoLat: number;
  maxGeoLat: number;
  netWrappedLon: number;
  minUnwrappedLon: number;
  maxUnwrappedLon: number;
  unwrappedLonSpan: number;
  latSpan: number;
}

interface OpposingOverlapInfo {
  minOvLat: number;
  maxOvLat: number;
}

type AreaRegime = "planar" | "antimeridian" | "polar";

/**
 * Converts (Multi)LineString(s) to Polygon(s).
 *
 * @function
 * @param {FeatureCollection|Feature<LineString|MultiLineString>} lines Features to convert
 * @param {Object} [options={}] Optional parameters
 * @param {Object} [options.properties={}] translates GeoJSON properties to Feature
 * @param {boolean} [options.autoComplete=true] auto complete linestrings (matches first & last coordinates)
 * @param {boolean} [options.orderCoords=true] sorts linestrings to place outer ring at the first position of the coordinates
 * @param {boolean} [options.mutate=false] mutate the original linestring using autoComplete (matches first & last coordinates)
 * @returns {Feature<Polygon|MultiPolygon>} converted to Polygons
 * @example
 * var line = turf.lineString([[125, -30], [145, -30], [145, -20], [125, -20], [125, -30]]);
 *
 * var polygon = turf.lineToPolygon(line);
 *
 * //addToMap
 * var addToMap = [polygon];
 */
function lineToPolygon<G extends LineString | MultiLineString>(
  lines: Feature<G> | FeatureCollection<G> | G,
  options: {
    properties?: GeoJsonProperties;
    autoComplete?: boolean;
    orderCoords?: boolean;
    mutate?: boolean;
  } = {}
) {
  if (!isPlainObject(options)) {
    throw new Error("options is invalid");
  }
  const hasExplicitProperties = options.properties !== undefined;
  if (
    hasExplicitProperties &&
    options.properties !== null &&
    !isPlainObject(options.properties)
  ) {
    throw new Error("properties must be an object or null");
  }
  if (
    options.autoComplete !== undefined &&
    typeof options.autoComplete !== "boolean"
  ) {
    throw new Error("autoComplete must be a boolean");
  }
  if (
    options.orderCoords !== undefined &&
    typeof options.orderCoords !== "boolean"
  ) {
    throw new Error("orderCoords must be a boolean");
  }
  if (options.mutate !== undefined && typeof options.mutate !== "boolean") {
    throw new Error("mutate must be a boolean");
  }

  const autoComplete = options.autoComplete ?? true;
  const orderCoords = options.orderCoords ?? true;
  const mutate = options.mutate ?? false;

  // Validate all inputs before cloning or mutating caller data.
  validateInput(lines, autoComplete);

  const explicitProperties = hasExplicitProperties
    ? options.properties === null
      ? {}
      : clonePropertiesObject(options.properties)
    : undefined;

  if (!mutate) {
    lines = clone(lines);
  }

  switch (lines.type) {
    case "FeatureCollection": {
      const coords: Position[][][] = [];
      for (let i = 0; i < lines.features.length; i++) {
        coords.push(
          lineStringToPolygon(lines.features[i], {}, autoComplete, orderCoords)
            .geometry.coordinates
        );
      }
      return multiPolygon(coords, explicitProperties ?? {});
    }
    default:
      return lineStringToPolygon(
        lines,
        explicitProperties,
        autoComplete,
        orderCoords
      );
  }
}

// Convert a single Feature or Geometry of LineString / MultiLineString to a Polygon Feature.
function lineStringToPolygon<G extends LineString | MultiLineString>(
  line: Feature<G> | G,
  properties: GeoJsonProperties | undefined,
  autoComplete: boolean,
  orderCoords: boolean
) {
  const resolvedProperties =
    properties !== undefined
      ? properties
      : line.type === "Feature"
        ? clonePropertiesObject(line.properties)
        : {};
  const geom = getGeom(line);
  const type = geom.type;

  switch (type) {
    case "LineString": {
      const ring = autoComplete
        ? autoCompleteCoords(geom.coordinates)
        : geom.coordinates;
      return polygon([ring], resolvedProperties);
    }
    case "MultiLineString": {
      const rawRings = geom.coordinates;
      const rings: Position[][] = [];
      for (let i = 0; i < rawRings.length; i++) {
        rings.push(
          autoComplete ? autoCompleteCoords(rawRings[i]) : rawRings[i]
        );
      }
      const multiCoords = orderCoords ? orderMultiLineRings(rings) : rings;
      return polygon(multiCoords, resolvedProperties);
    }
    default:
      throw new Error("geometry type " + String(type) + " is not supported");
  }
}

// Check if a value is a non-null, non-array object.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Check if a value is a plain object (Object.prototype or null prototype).
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Deep-clone plain JSON-style property values to avoid aliasing caller objects.
function clonePropertyValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(clonePropertyValue);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const clonedVal = clonePropertyValue(value[key]);
      if (key === "__proto__") {
        Object.defineProperty(out, key, {
          value: clonedVal,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        out[key] = clonedVal;
      }
    }
    return out;
  }
  return value;
}

// Clone a GeoJsonProperties object (falling back to {} for null/undefined).
function clonePropertiesObject(
  properties: GeoJsonProperties | undefined
): GeoJsonProperties {
  if (!properties || !isPlainObject(properties)) {
    return {};
  }
  return clonePropertyValue(properties) as GeoJsonProperties;
}

// Validate a single GeoJSON Position across all dimensions (dense, length >= 2, finite numbers).
function validatePosition(pos: unknown): void {
  if (!Array.isArray(pos) || pos.length < 2) {
    throw new Error("coordinates must contain finite numbers");
  }
  for (let i = 0; i < pos.length; i++) {
    if (!(i in pos)) {
      throw new Error("coordinates must contain finite numbers");
    }
    const v = pos[i];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error("coordinates must contain finite numbers");
    }
  }
}

// Validate a candidate LinearRing coordinate array before cloning/mutation.
function validateRingCandidate(coords: unknown, autoComplete: boolean): void {
  if (!Array.isArray(coords) || coords.length === 0) {
    throw new Error("line must contain coordinates");
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error("coordinates must contain finite numbers");
    }
    validatePosition(coords[i]);
  }
  const ring = coords as Position[];
  const isClosed = positionsEqual(ring[0], ring[ring.length - 1]);
  if (autoComplete) {
    const finalLength = isClosed ? ring.length : ring.length + 1;
    if (finalLength < 4) {
      throw new Error(
        "Each LinearRing of a Polygon must have 4 or more Positions."
      );
    }
  } else {
    if (ring.length < 4) {
      throw new Error(
        "Each LinearRing of a Polygon must have 4 or more Positions."
      );
    }
    if (!isClosed) {
      throw new Error("First and last Position are not equivalent.");
    }
  }
}

// Validate a LineString or MultiLineString Geometry object.
function validateGeometry(geom: unknown, autoComplete: boolean): void {
  if (!isRecord(geom)) {
    throw new Error("feature geometry is required");
  }
  const type = geom.type;
  if (typeof type !== "string") {
    throw new Error("feature geometry is required");
  }
  if (type !== "LineString" && type !== "MultiLineString") {
    throw new Error("geometry type " + type + " is not supported");
  }
  const coords = geom.coordinates;
  if (!Array.isArray(coords) || coords.length === 0) {
    throw new Error("line must contain coordinates");
  }
  if (type === "LineString") {
    validateRingCandidate(coords, autoComplete);
    return;
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error("line must contain coordinates");
    }
    validateRingCandidate(coords[i], autoComplete);
  }
}

// Validate top-level GeoJSON input (Feature, FeatureCollection, LineString, or MultiLineString).
function validateInput(lines: unknown, autoComplete: boolean): void {
  if (lines === null || lines === undefined) {
    throw new Error("lines is required");
  }
  if (!isRecord(lines)) {
    throw new Error("lines must be a valid GeoJSON object");
  }
  const type = lines.type;
  if (typeof type !== "string") {
    throw new Error("lines must be a valid GeoJSON object");
  }
  switch (type) {
    case "FeatureCollection": {
      const features = lines.features;
      if (!Array.isArray(features)) {
        throw new Error("features must be an Array");
      }
      for (let i = 0; i < features.length; i++) {
        if (!(i in features)) {
          throw new Error("feature must be a valid GeoJSON Feature");
        }
        const feat = features[i];
        if (!isRecord(feat) || feat.type !== "Feature") {
          throw new Error("feature must be a valid GeoJSON Feature");
        }
        validateGeometry(feat.geometry, autoComplete);
      }
      return;
    }
    case "Feature":
      validateGeometry(lines.geometry, autoComplete);
      return;
    case "LineString":
    case "MultiLineString":
      validateGeometry(lines, autoComplete);
      return;
    default:
      throw new Error("geometry type " + type + " is not supported");
  }
}

// Exact full-dimension position equivalence (matching @turf/helpers polygon()).
function positionsEqual(a: Position, b: Position): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

// Auto-complete ring coordinates by appending a cloned copy of the first position when needed.
function autoCompleteCoords(coords: Position[]): Position[] {
  const first = coords[0];
  const last = coords[coords.length - 1];
  if (!positionsEqual(first, last)) {
    coords.push(first.slice());
  }
  return coords;
}

// Shortest signed longitude delta in [-180, 180], preserving +-180 edge signs.
function wrapLonDeltaDeg(rawDelta: number): number {
  if (rawDelta >= -180 && rawDelta <= 180) {
    return rawDelta;
  }
  if (rawDelta > 180 && rawDelta <= 540) {
    return rawDelta - 360;
  }
  if (rawDelta < -180 && rawDelta >= -540) {
    return rawDelta + 360;
  }
  const wrapped = ((((rawDelta + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && rawDelta > 0 ? 180 : wrapped;
}

// Canonicalize a longitude onto (-180, 180] with normalized +0.
function canonicalWrappedLon(lon: number): number {
  const w = wrapLonDeltaDeg(lon);
  if (w === -180) {
    return 180;
  }
  return w === 0 ? 0 : w;
}

// Canonical wrapped midpoint longitude of an edge, symmetric under endpoint swap.
function canonicalEdgeMidLon(x1: number, x2: number): number {
  const aLon = x1 < x2 ? x1 : x2;
  const bLon = x1 < x2 ? x2 : x1;
  return canonicalWrappedLon(aLon + 0.5 * wrapLonDeltaDeg(bLon - aLon));
}

// Merge overlapping or contiguous latitude intervals within tol.
function mergeIntervals(
  intervals: Array<[number, number]>,
  tol: number
): Array<[number, number]> {
  if (intervals.length <= 1) {
    return intervals;
  }
  const sorted = intervals.slice().sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr[0] <= prev[1] + tol) {
      if (curr[1] > prev[1]) {
        prev[1] = curr[1];
      }
    } else {
      merged.push([curr[0], curr[1]]);
    }
  }
  return merged;
}

// Compute latitude overlap bounds between two opposing vertical wall sets, or null if disjoint.
function opposingOverlapInfo(
  a: Array<[number, number]> | null,
  b: Array<[number, number]> | null,
  tol: number
): OpposingOverlapInfo | null {
  if (!a || !b || a.length === 0 || b.length === 0) {
    return null;
  }
  const ma = mergeIntervals(a, tol);
  const mb = mergeIntervals(b, tol);
  let i = 0;
  let j = 0;
  let hasOverlap = false;
  let minOvLat = Infinity;
  let maxOvLat = -Infinity;
  while (i < ma.length && j < mb.length) {
    const lo = ma[i][0] > mb[j][0] ? ma[i][0] : mb[j][0];
    const hi = ma[i][1] < mb[j][1] ? ma[i][1] : mb[j][1];
    if (hi > lo) {
      hasOverlap = true;
      if (lo < minOvLat) minOvLat = lo;
      if (hi > maxOvLat) maxOvLat = hi;
    }
    if (ma[i][1] <= mb[j][1]) {
      i++;
    } else {
      j++;
    }
  }
  return hasOverlap ? { minOvLat, maxOvLat } : null;
}

// Check whether an opposing vertical wall overlap reaches the North or South Pole boundary.
function isPoleCutOverlap(
  ov: OpposingOverlapInfo | null,
  minY: number,
  maxY: number
): boolean {
  if (!ov) {
    return false;
  }
  return (
    (minY <= -90 + GEO_BOUNDARY_TOL && ov.minOvLat <= -90 + GEO_BOUNDARY_TOL) ||
    (maxY >= 90 - GEO_BOUNDARY_TOL && ov.maxOvLat >= 90 - GEO_BOUNDARY_TOL)
  );
}

// Check whether an opposing vertical wall overlap spans the ring's full latitude range.
function isFullHeightOverlap(
  ov: OpposingOverlapInfo | null,
  minY: number,
  maxY: number,
  tol: number
): boolean {
  if (!ov) {
    return false;
  }
  return ov.minOvLat <= minY + tol && ov.maxOvLat >= maxY - tol;
}

// Exact spherical great-circle latitude extrema [minGeoLat, maxGeoLat] along wrapped ring edges.
function geoLatExtrema(coords: Position[], n: number): [number, number] {
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[i + 1 === n ? 0 : i + 1];
    const lat1 = p1[1];
    const lat2 = p2[1];
    if (lat1 < minLat) minLat = lat1;
    if (lat1 > maxLat) maxLat = lat1;
    const dLonDeg = wrapLonDeltaDeg(p2[0] - p1[0]);
    if (Math.abs(dLonDeg) <= 1e-12) {
      continue;
    }
    const phi1 = lat1 * PI_OVER_180;
    const phi2 = lat2 * PI_OVER_180;
    const dLon = dLonDeg * PI_OVER_180;
    const c1 = Math.cos(phi1);
    const s1 = Math.sin(phi1);
    const c2 = Math.cos(phi2);
    const s2 = Math.sin(phi2);
    const cd = Math.cos(dLon);
    const sd = Math.sin(dLon);
    const nx = -s1 * c2 * sd;
    const ny = s1 * c2 * cd - c1 * s2;
    const nz = c1 * c2 * sd;
    const nHorizSq = nx * nx + ny * ny;
    const nLenSq = nHorizSq + nz * nz;
    if (nLenSq <= 1e-24 || nHorizSq <= 1e-24) {
      continue;
    }
    const vx = -nx * nz;
    const vy = -ny * nz;
    const vz = nHorizSq;
    const u1xvX = -s1 * vy;
    const u1xvY = s1 * vx - c1 * vz;
    const u1xvZ = c1 * vy;
    const dot1 = u1xvX * nx + u1xvY * ny + u1xvZ * nz;
    const u2x = c2 * cd;
    const u2y = c2 * sd;
    const vxu2X = vy * s2 - vz * u2y;
    const vxu2Y = vz * u2x - vx * s2;
    const vxu2Z = vx * u2y - vy * u2x;
    const dot2 = vxu2X * nx + vxu2Y * ny + vxu2Z * nz;
    if ((dot1 > 0 && dot2 > 0) || (dot1 < 0 && dot2 < 0)) {
      const extLat =
        Math.atan2(Math.sqrt(nHorizSq), Math.abs(nz)) / PI_OVER_180;
      if (dot1 > 0) {
        if (extLat > maxLat) maxLat = extLat;
      } else if (-extLat < minLat) {
        minLat = -extLat;
      }
    }
  }
  return [minLat, maxLat];
}

// Analyze a closed ring for planar bbox, world-box span, antimeridian unwrapping, and polar winding.
function analyzeRing(coords: Position[]): RingMeta {
  const last = coords.length - 1;
  const isClosed =
    coords.length >= 2 &&
    coords[0][0] === coords[last][0] &&
    coords[0][1] === coords[last][1];
  const n = isClosed ? last : coords.length;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let allGeo360 = true;
  let hasAntimeridianJump = false;
  let netWrappedLon = 0;
  let unwrappedLon = coords[0][0];
  let minUnwrappedLon = unwrappedLon;
  let maxUnwrappedLon = unwrappedLon;

  for (let i = 0; i < n; i++) {
    const curr = coords[i];
    const currLon = curr[0];
    const currLat = curr[1];
    if (currLon < minX) minX = currLon;
    if (currLat < minY) minY = currLat;
    if (currLon > maxX) maxX = currLon;
    if (currLat > maxY) maxY = currLat;

    if (n >= 2) {
      const next = coords[i + 1 === n ? 0 : i + 1];
      const nextLon = next[0];
      const nextLat = next[1];

      if (allGeo360) {
        if (
          Math.abs(currLon) > 360 ||
          Math.abs(currLat) > 90 ||
          Math.abs(nextLon) > 360 ||
          Math.abs(nextLat) > 90
        ) {
          allGeo360 = false;
          hasAntimeridianJump = false;
          netWrappedLon = 0;
        } else {
          const rawDelta = nextLon - currLon;
          const delta = wrapLonDeltaDeg(rawDelta);
          if (delta !== rawDelta) {
            hasAntimeridianJump = true;
          }
          netWrappedLon += delta;
          if (i + 1 < n) {
            unwrappedLon += delta;
            if (unwrappedLon < minUnwrappedLon) minUnwrappedLon = unwrappedLon;
            if (unwrappedLon > maxUnwrappedLon) maxUnwrappedLon = unwrappedLon;
          }
        }
      }
    } else if (Math.abs(currLon) > 360 || Math.abs(currLat) > 90) {
      allGeo360 = false;
    }
  }

  const rawLonSpan = maxX - minX;
  const latSpan = maxY - minY;
  const rawUnwrappedSpan = maxUnwrappedLon - minUnwrappedLon;
  const isFullLonSpan =
    allGeo360 && n >= 4 && rawLonSpan >= 360 - GEO_BOUNDARY_TOL && latSpan > 0;
  const hasFullGlobeSpan =
    rawUnwrappedSpan <= GEO_BOUNDARY_TOL ||
    Math.abs(netWrappedLon) > 180 ||
    rawUnwrappedSpan >= 360 - GEO_BOUNDARY_TOL;

  let hasOpposingWalls = false;
  let hasPoleCutOpposingWalls = false;
  let hasFullHeightOpposingWalls = false;

  if (isFullLonSpan) {
    let westUp: Array<[number, number]> | null = null;
    let westDown: Array<[number, number]> | null = null;
    let eastUp: Array<[number, number]> | null = null;
    let eastDown: Array<[number, number]> | null = null;

    for (let i = 0; i < n; i++) {
      const curr = coords[i];
      const next = coords[i + 1 === n ? 0 : i + 1];
      const currLon = curr[0];
      const currLat = curr[1];
      const nextLon = next[0];
      const nextLat = next[1];
      if (
        Math.abs(nextLon - currLon) <= GEO_BOUNDARY_TOL &&
        currLat !== nextLat
      ) {
        const edgeMinLon = currLon < nextLon ? currLon : nextLon;
        const edgeMaxLon = currLon > nextLon ? currLon : nextLon;
        const onWest = edgeMinLon <= minX + GEO_BOUNDARY_TOL;
        const onEast = edgeMaxLon >= maxX - GEO_BOUNDARY_TOL;
        if (onWest || onEast) {
          const lo = currLat < nextLat ? currLat : nextLat;
          const hi = currLat > nextLat ? currLat : nextLat;
          const goingUp = nextLat > currLat;
          if (onWest) {
            if (goingUp) {
              (westUp ??= []).push([lo, hi]);
            } else {
              (westDown ??= []).push([lo, hi]);
            }
          }
          if (onEast) {
            if (goingUp) {
              (eastUp ??= []).push([lo, hi]);
            } else {
              (eastDown ??= []).push([lo, hi]);
            }
          }
        }
      }
    }

    const mergeTol =
      latSpan * 0.25 < GEO_BOUNDARY_TOL ? latSpan * 0.25 : GEO_BOUNDARY_TOL;
    const fullHeightTol =
      latSpan * 1e-6 < GEO_BOUNDARY_TOL ? latSpan * 1e-6 : GEO_BOUNDARY_TOL;
    const ov1 = opposingOverlapInfo(westUp, eastDown, mergeTol);
    const ov2 = opposingOverlapInfo(eastUp, westDown, mergeTol);
    hasOpposingWalls = ov1 !== null || ov2 !== null;
    hasPoleCutOpposingWalls =
      hasFullGlobeSpan &&
      (isPoleCutOverlap(ov1, minY, maxY) || isPoleCutOverlap(ov2, minY, maxY));
    hasFullHeightOpposingWalls =
      isFullHeightOverlap(ov1, minY, maxY, fullHeightTol) ||
      isFullHeightOverlap(ov2, minY, maxY, fullHeightTol);
  }

  const isFullLonWorldRing =
    hasPoleCutOpposingWalls ||
    (hasFullHeightOpposingWalls && rawUnwrappedSpan <= GEO_BOUNDARY_TOL);
  const isPolar =
    allGeo360 && !isFullLonWorldRing && Math.abs(netWrappedLon) > 180;
  const polarMetrics = isPolar
    ? polarCapMetrics(coords, n, netWrappedLon)
    : null;
  const geoExt = isPolar ? geoLatExtrema(coords, n) : null;

  return {
    coords,
    n,
    bbox: [minX, minY, maxX, maxY],
    allGeo360,
    isFullLonSpan,
    hasFullGlobeSpan,
    hasOpposingWalls,
    hasPoleCutOpposingWalls,
    hasFullHeightOpposingWalls,
    isFullLonWorldRing,
    hasAntimeridianJump: isFullLonWorldRing ? false : hasAntimeridianJump,
    isPolar,
    polarPole: polarMetrics ? polarMetrics.pole : 0,
    polarCapArea: polarMetrics ? polarMetrics.area : 0,
    minGeoLat: geoExt ? geoExt[0] : minY,
    maxGeoLat: geoExt ? geoExt[1] : maxY,
    netWrappedLon: isFullLonWorldRing ? 0 : netWrappedLon,
    minUnwrappedLon: isFullLonWorldRing ? minX : minUnwrappedLon,
    maxUnwrappedLon: isFullLonWorldRing ? maxX : maxUnwrappedLon,
    unwrappedLonSpan: isFullLonWorldRing ? 360 : rawUnwrappedSpan,
    latSpan,
  };
}

// Select hemisphere anchor pole (+1 north, -1 south) for numerically stable Eriksson summation.
function ringFlip(coords: Position[], n: number): 1 | -1 {
  let latSum = 0;
  for (let i = 0; i < n; i++) {
    latSum += coords[i][1];
  }
  return latSum < 0 ? -1 : 1;
}

// Exact spherical excess (Eriksson colatitude half-angle formula) anchored at `flip` pole.
function erikssonTotal(coords: Position[], n: number, flip: 1 | -1): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[i + 1 === n ? 0 : i + 1];
    const dLonDeg = wrapLonDeltaDeg(p2[0] - p1[0]);
    const dLon = dLonDeg * PI_OVER_180;
    const halfColat1 = ((90 - flip * p1[1]) * PI_OVER_180) / 2;
    const halfColat2 = ((90 - flip * p2[1]) * PI_OVER_180) / 2;
    const s1 = Math.sin(halfColat1);
    const c1 = Math.cos(halfColat1);
    const s2 = Math.sin(halfColat2);
    const c2 = Math.cos(halfColat2);
    const prod = s1 * s2;
    total +=
      2 * Math.atan2(prod * Math.sin(dLon), c1 * c2 + prod * Math.cos(dLon));
  }
  return total;
}

// Exact spherical solid angle in [0, 4*pi] steradians for a full-longitude cylindrical or pole-cut ring.
function fullLonWorldSolidAngle(coords: Position[], n: number): number {
  let useEriksson = true;
  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[i + 1 === n ? 0 : i + 1];
    const absRawDelta = Math.abs(p2[0] - p1[0]);
    const onSamePole =
      Math.abs(p1[1]) >= 90 - GEO_BOUNDARY_TOL &&
      Math.abs(p2[1]) >= 90 - GEO_BOUNDARY_TOL &&
      p1[1] * p2[1] > 0;
    const isFullLonEdge = absRawDelta >= 360 - GEO_BOUNDARY_TOL;
    if (
      !onSamePole &&
      !isFullLonEdge &&
      absRawDelta >= 180 - GEO_BOUNDARY_TOL
    ) {
      useEriksson = false;
      break;
    }
  }
  const flip = ringFlip(coords, n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[i + 1 === n ? 0 : i + 1];
    const rawDelta = p2[0] - p1[0];
    const onSamePole =
      Math.abs(p1[1]) >= 90 - GEO_BOUNDARY_TOL &&
      Math.abs(p2[1]) >= 90 - GEO_BOUNDARY_TOL &&
      p1[1] * p2[1] > 0;
    const isFullLonEdge = Math.abs(rawDelta) >= 360 - GEO_BOUNDARY_TOL;
    if (useEriksson && !onSamePole && !isFullLonEdge) {
      const dLon = rawDelta * PI_OVER_180;
      const halfColat1 = ((90 - flip * p1[1]) * PI_OVER_180) / 2;
      const halfColat2 = ((90 - flip * p2[1]) * PI_OVER_180) / 2;
      const s1 = Math.sin(halfColat1);
      const c1 = Math.cos(halfColat1);
      const s2 = Math.sin(halfColat2);
      const c2 = Math.cos(halfColat2);
      const prod = s1 * s2;
      total +=
        2 * Math.atan2(prod * Math.sin(dLon), c1 * c2 + prod * Math.cos(dLon));
    } else {
      const dLon = rawDelta * PI_OVER_180;
      const phi1 = p1[1] * PI_OVER_180;
      const phi2 = p2[1] * PI_OVER_180;
      const midPhi = 0.5 * (phi1 + phi2);
      const halfDPhi = 0.5 * (phi2 - phi1);
      const sinc =
        Math.abs(halfDPhi) <= 1e-12 ? 1 : Math.sin(halfDPhi) / halfDPhi;
      total += dLon * (1 - flip * Math.sin(midPhi) * sinc);
    }
  }
  return Math.min(Math.abs(total), FOUR_PI);
}

// Smaller spherical cap solid angle in [0, 2*pi] steradians and its enclosed pole (+1 north, -1 south, 0 tie).
function polarCapMetrics(
  coords: Position[],
  n: number,
  netWrappedLon: number
): { area: number; pole: -1 | 0 | 1 } {
  const flip = ringFlip(coords, n);
  let raw = (netWrappedLon > 0 ? 1 : -1) * erikssonTotal(coords, n, flip);
  raw = raw < 0 ? ((raw % FOUR_PI) + FOUR_PI) % FOUR_PI : raw % FOUR_PI;
  if (raw >= FOUR_PI - 1e-12) {
    raw = 0;
  }
  const north = flip === 1 ? raw : FOUR_PI - raw;
  const south = flip === -1 ? raw : FOUR_PI - raw;
  if (Math.abs(north - south) <= 1e-9) {
    return { area: north <= TWO_PI ? north : south, pole: 0 };
  }
  return north < south ? { area: north, pole: 1 } : { area: south, pole: -1 };
}

// Exact solid angle in [0, 4*pi] steradians for a non-polar spherical ring.
function nonPolarSphereSolidAngle(coords: Position[], n: number): number {
  const flip = ringFlip(coords, n);
  return Math.min(Math.abs(erikssonTotal(coords, n, flip)), FOUR_PI);
}

// Check whether outer's planar bounding box contains inner's planar bounding box.
function bboxContains(outer: BBox, inner: BBox): boolean {
  return (
    outer[0] <= inner[0] &&
    outer[1] <= inner[1] &&
    outer[2] >= inner[2] &&
    outer[3] >= inner[3]
  );
}

// Check whether a point lies on a 2D line segment within tol.
function pointOnSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  tol: number
): boolean {
  const minX = x1 < x2 ? x1 : x2;
  const maxX = x1 > x2 ? x1 : x2;
  const minY = y1 < y2 ? y1 : y2;
  const maxY = y1 > y2 ? y1 : y2;
  if (
    px < minX - tol ||
    px > maxX + tol ||
    py < minY - tol ||
    py > maxY + tol
  ) {
    return false;
  }
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= tol * tol) {
    const dpx = px - x1;
    const dpy = py - y1;
    return dpx * dpx + dpy * dpy <= tol * tol;
  }
  const cross = (px - x1) * dy - (py - y1) * dx;
  return cross * cross <= tol * tol * lenSq;
}

// Check whether a point lies inside or on the boundary of a planar ring.
function pointInOrOnPlanarRing(
  px: number,
  py: number,
  coords: Position[],
  n: number,
  edgeTol: number
): boolean {
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = coords[i][0];
    const yi = coords[i][1];
    const xj = coords[j][0];
    const yj = coords[j][1];
    if (pointOnSegment(px, py, xi, yi, xj, yj, edgeTol)) {
      return true;
    }
    if (yi > py !== yj > py) {
      const xIntersect = xi + ((py - yi) * (xj - xi)) / (yj - yi);
      if (px < xIntersect) {
        inside = !inside;
      }
    }
  }
  return inside;
}

// Check whether two 2D segments cross strictly in their interiors outside tol.
function segmentsProperlyCross(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  tol: number
): boolean {
  if (
    Math.max(ax, bx) < Math.min(cx, dx) - tol ||
    Math.max(cx, dx) < Math.min(ax, bx) - tol ||
    Math.max(ay, by) < Math.min(cy, dy) - tol ||
    Math.max(cy, dy) < Math.min(ay, by) - tol
  ) {
    return false;
  }
  const abx = bx - ax;
  const aby = by - ay;
  const cdx = dx - cx;
  const cdy = dy - cy;
  const abLenSq = abx * abx + aby * aby;
  const cdLenSq = cdx * cdx + cdy * cdy;
  const tolSq = tol * tol;
  if (abLenSq <= tolSq || cdLenSq <= tolSq) {
    return false;
  }
  const c1 = abx * (cy - ay) - aby * (cx - ax);
  const c2 = abx * (dy - ay) - aby * (dx - ax);
  if (
    !((c1 > 0 && c2 < 0) || (c1 < 0 && c2 > 0)) ||
    c1 * c1 <= tolSq * abLenSq ||
    c2 * c2 <= tolSq * abLenSq
  ) {
    return false;
  }
  const c3 = cdx * (ay - cy) - cdy * (ax - cx);
  const c4 = cdx * (by - cy) - cdy * (bx - cx);
  return (
    ((c3 > 0 && c4 < 0) || (c3 < 0 && c4 > 0)) &&
    c3 * c3 > tolSq * cdLenSq &&
    c4 * c4 > tolSq * cdLenSq
  );
}

// Check whether all vertices and planar edges of inner lie inside or on the planar polygon outer.
function planarRingContainsRing(outer: RingMeta, inner: RingMeta): boolean {
  const outerLonSpan = outer.bbox[2] - outer.bbox[0];
  const minDim = outerLonSpan < outer.latSpan ? outerLonSpan : outer.latSpan;
  const edgeTol =
    minDim > 0
      ? Math.min(GEO_BOUNDARY_TOL, Math.max(minDim * 1e-6, 1e-13))
      : GEO_BOUNDARY_TOL;
  const oc = outer.coords;
  const on = outer.n;
  const ic = inner.coords;
  const inLen = inner.n;
  for (let k = 0; k < inLen; k++) {
    if (!pointInOrOnPlanarRing(ic[k][0], ic[k][1], oc, on, edgeTol)) {
      return false;
    }
  }
  for (let k = 0; k < inLen; k++) {
    const a = ic[k];
    const b = ic[k + 1 === inLen ? 0 : k + 1];
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abLenSq = abx * abx + aby * aby;
    if (abLenSq <= edgeTol * edgeTol) {
      continue;
    }
    let hits: number[] | null = null;
    for (let i = 0; i < on; i++) {
      const c = oc[i];
      const d = oc[i + 1 === on ? 0 : i + 1];
      if (
        segmentsProperlyCross(
          a[0],
          a[1],
          b[0],
          b[1],
          c[0],
          c[1],
          d[0],
          d[1],
          edgeTol
        )
      ) {
        return false;
      }
      if (pointOnSegment(c[0], c[1], a[0], a[1], b[0], b[1], edgeTol)) {
        const t = ((c[0] - a[0]) * abx + (c[1] - a[1]) * aby) / abLenSq;
        if (t > 1e-12 && t < 1 - 1e-12) {
          (hits ??= []).push(t);
        }
      }
    }
    if (hits === null) {
      if (
        !pointInOrOnPlanarRing(
          0.5 * (a[0] + b[0]),
          0.5 * (a[1] + b[1]),
          oc,
          on,
          edgeTol
        )
      ) {
        return false;
      }
    } else {
      hits.sort((u, v) => u - v);
      let prev = 0;
      for (let h = 0; h <= hits.length; h++) {
        const curr = h === hits.length ? 1 : hits[h];
        if (curr - prev > 1e-12) {
          const tm = 0.5 * (prev + curr);
          if (
            !pointInOrOnPlanarRing(
              a[0] + tm * abx,
              a[1] + tm * aby,
              oc,
              on,
              edgeTol
            )
          ) {
            return false;
          }
        }
        prev = curr;
      }
    }
  }
  return true;
}

// Check whether outer's unwrapped circular (longitude x latitude) bbox contains inner's.
function antimeridianBboxContains(outer: RingMeta, inner: RingMeta): boolean {
  if (outer.bbox[1] > inner.bbox[1] || outer.bbox[3] < inner.bbox[3]) {
    return false;
  }
  if (outer.isFullLonWorldRing || outer.unwrappedLonSpan >= 360) {
    return true;
  }
  if (
    inner.isFullLonWorldRing ||
    inner.unwrappedLonSpan > outer.unwrappedLonSpan + 1e-9
  ) {
    return false;
  }
  const outerMid = (outer.minUnwrappedLon + outer.maxUnwrappedLon) * 0.5;
  const innerMid = (inner.minUnwrappedLon + inner.maxUnwrappedLon) * 0.5;
  const baseShift = Math.round((outerMid - innerMid) / 360) * 360;
  for (let k = -1; k <= 1; k++) {
    const shift = baseShift + k * 360;
    if (
      inner.minUnwrappedLon + shift >= outer.minUnwrappedLon - 1e-9 &&
      inner.maxUnwrappedLon + shift <= outer.maxUnwrappedLon + 1e-9
    ) {
      return true;
    }
  }
  return false;
}

// Check whether outer's latitude range covers polarInner and extends strictly equatorward of its geodesic cap.
function strictlyContainsEquatorwardOf(
  outer: RingMeta,
  polarInner: RingMeta
): boolean {
  if (
    outer.bbox[1] > polarInner.bbox[1] ||
    outer.bbox[3] < polarInner.bbox[3]
  ) {
    return false;
  }
  if (polarInner.polarPole === 1) {
    return outer.bbox[1] < polarInner.minGeoLat;
  }
  if (polarInner.polarPole === -1) {
    return outer.bbox[3] > polarInner.maxGeoLat;
  }
  return (
    outer.bbox[1] < polarInner.minGeoLat && outer.bbox[3] > polarInner.maxGeoLat
  );
}

// Evaluate [minLat, maxLat] where a ring's wrapped-longitude edges cross targetLon (linear or great-circle).
function evalWrappedLatBounds(
  coords: Position[],
  n: number,
  targetLon: number,
  geodesic: boolean
): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[i + 1 === n ? 0 : i + 1];
    const x1 = p1[0];
    const y1 = p1[1];
    const x2 = p2[0];
    const y2 = p2[1];
    const d = wrapLonDeltaDeg(x2 - x1);
    if (Math.abs(d) <= 1e-12) {
      if (Math.abs(wrapLonDeltaDeg(targetLon - x1)) <= GEO_BOUNDARY_TOL) {
        const eLo = y1 < y2 ? y1 : y2;
        const eHi = y1 > y2 ? y1 : y2;
        if (eLo < lo) lo = eLo;
        if (eHi > hi) hi = eHi;
      }
      continue;
    }
    let dt = wrapLonDeltaDeg(targetLon - x1);
    let hit = false;
    let t = 0;
    if (d > 0) {
      if (dt < -GEO_BOUNDARY_TOL) {
        dt += 360;
      }
      if (dt >= -GEO_BOUNDARY_TOL && dt <= d + GEO_BOUNDARY_TOL) {
        hit = true;
        t = dt <= 0 ? 0 : dt >= d ? 1 : dt / d;
      }
    } else {
      if (dt > GEO_BOUNDARY_TOL) {
        dt -= 360;
      }
      if (dt <= GEO_BOUNDARY_TOL && dt >= d - GEO_BOUNDARY_TOL) {
        hit = true;
        t = dt >= 0 ? 0 : dt <= d ? 1 : dt / d;
      }
    }
    if (hit) {
      let y: number;
      if (!geodesic || t <= 0 || t >= 1) {
        y = t <= 0 ? y1 : t >= 1 ? y2 : y1 + t * (y2 - y1);
      } else {
        const a = Math.abs(d) * PI_OVER_180;
        const u = Math.abs(dt) * PI_OVER_180;
        const v = a - u;
        const phi1 = y1 * PI_OVER_180;
        const phi2 = y2 * PI_OVER_180;
        const num =
          Math.sin(phi1) * Math.cos(phi2) * Math.sin(v) +
          Math.cos(phi1) * Math.sin(phi2) * Math.sin(u);
        const den = Math.cos(phi1) * Math.cos(phi2) * Math.sin(a);
        y =
          num === 0 && den === 0
            ? y1 + t * (y2 - y1)
            : Math.atan2(num, den) / PI_OVER_180;
      }
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
  }
  return lo <= hi ? [lo, hi] : null;
}

// Find canonical wrapped midpoint longitudes of a ring's min- and max-midLat antimeridian-wrapping edges.
function extremeWrappedMidLons(coords: Position[], n: number): number[] {
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;
  let found = false;

  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[i + 1 === n ? 0 : i + 1];
    const x1 = p1[0];
    const x2 = p2[0];
    const rawDelta = x2 - x1;
    if (wrapLonDeltaDeg(rawDelta) !== rawDelta) {
      const midLat = 0.5 * (p1[1] + p2[1]);
      const midLon = canonicalEdgeMidLon(x1, x2);
      if (!found || midLat < minLat || (midLat === minLat && midLon < minLon)) {
        minLat = midLat;
        minLon = midLon;
      }
      if (!found || midLat > maxLat || (midLat === maxLat && midLon > maxLon)) {
        maxLat = midLat;
        maxLon = midLon;
      }
      found = true;
    }
  }

  if (!found) {
    return [];
  }
  return minLon === maxLon ? [minLon] : [minLon, maxLon];
}

// Collect unique canonical vertex and edge-midpoint longitudes from a ring into target.
function addRingProbeLons(
  coords: Position[],
  n: number,
  seen: Set<number>,
  target: number[]
): void {
  for (let i = 0; i < n; i++) {
    const x1 = coords[i][0];
    const x2 = coords[i + 1 === n ? 0 : i + 1][0];
    const vLon = canonicalWrappedLon(x1);
    if (!seen.has(vLon)) {
      seen.add(vLon);
      target.push(vLon);
    }
    if (x1 !== x2) {
      const mLon = canonicalEdgeMidLon(x1, x2);
      if (!seen.has(mLon)) {
        seen.add(mLon);
        target.push(mLon);
      }
    }
  }
}

// Check whether outer extends strictly past polarInner along some meridian in wrapped coordinates.
// direction: -1 checks southOf, +1 checks northOf, 0 checks both (defaults to -polarInner.polarPole).
function exceedsPolarCapAtMeridian(
  outer: RingMeta,
  polarInner: RingMeta,
  direction?: -1 | 0 | 1,
  forceGeodesic = false
): boolean {
  const dir: -1 | 0 | 1 =
    direction !== undefined
      ? direction
      : polarInner.polarPole === 1
        ? -1
        : polarInner.polarPole === -1
          ? 1
          : 0;
  const minLatSpan =
    outer.latSpan < polarInner.latSpan ? outer.latSpan : polarInner.latSpan;
  const maxAbsLat = Math.max(
    Math.abs(polarInner.bbox[1]),
    Math.abs(polarInner.bbox[3]),
    1
  );
  const ulpGuard = maxAbsLat * 4 * Number.EPSILON;
  const tol =
    minLatSpan > 0
      ? Math.min(
          GEO_BOUNDARY_TOL,
          Math.max(minLatSpan * 1e-6, Math.min(minLatSpan * 0.01, ulpGuard))
        )
      : GEO_BOUNDARY_TOL;
  const useGeodesic =
    forceGeodesic || (outer.hasAntimeridianJump && !outer.isFullLonWorldRing);

  const bMin = polarInner.bbox[0];
  const bMax = polarInner.bbox[2];
  const bMid = 0.5 * (bMin + bMax);
  const fastRaw: number[] = [
    bMin,
    bMax,
    bMid,
    0.5 * (bMin + bMid),
    0.5 * (bMid + bMax),
    ...extremeWrappedMidLons(outer.coords, outer.n),
    ...extremeWrappedMidLons(polarInner.coords, polarInner.n),
  ];
  const seen = new Set<number>();
  let southOf = false;
  let northOf = false;

  const testLon = (lon: number): boolean => {
    const ra = evalWrappedLatBounds(outer.coords, outer.n, lon, useGeodesic);
    if (ra === null) {
      return false;
    }
    const rb = evalWrappedLatBounds(
      polarInner.coords,
      polarInner.n,
      lon,
      useGeodesic
    );
    if (rb === null) {
      return false;
    }
    if (ra[0] < rb[0] - tol) {
      southOf = true;
    }
    if (ra[1] > rb[1] + tol) {
      northOf = true;
    }
    if (dir === -1) {
      return southOf;
    }
    if (dir === 1) {
      return northOf;
    }
    return southOf && northOf;
  };

  for (let k = 0; k < fastRaw.length; k++) {
    const lon = canonicalWrappedLon(fastRaw[k]);
    if (seen.has(lon)) {
      continue;
    }
    seen.add(lon);
    if (testLon(lon)) {
      return true;
    }
  }

  const extraProbes: number[] = [];
  addRingProbeLons(polarInner.coords, polarInner.n, seen, extraProbes);
  addRingProbeLons(outer.coords, outer.n, seen, extraProbes);
  if (extraProbes.length > MAX_EXACT_MERIDIAN_PROBES) {
    extraProbes.sort((a, b) => a - b);
    const step = extraProbes.length / MAX_EXACT_MERIDIAN_PROBES;
    for (let k = 0; k < MAX_EXACT_MERIDIAN_PROBES; k++) {
      if (testLon(extraProbes[Math.floor(k * step)])) {
        return true;
      }
    }
  } else {
    for (let k = 0; k < extraProbes.length; k++) {
      if (testLon(extraProbes[k])) {
        return true;
      }
    }
  }

  if (dir === -1) {
    return southOf;
  }
  if (dir === 1) {
    return northOf;
  }
  return southOf && northOf;
}

// Promote full-longitude rings with opposing vertical walls whose latitude range encloses all other rings.
function promoteFullLonWorldRings(metas: RingMeta[]): void {
  const promoted: boolean[] = new Array<boolean>(metas.length).fill(false);

  for (let i = 0; i < metas.length; i++) {
    const cand = metas[i];
    if (
      !cand.isFullLonSpan ||
      !cand.hasOpposingWalls ||
      cand.isFullLonWorldRing
    ) {
      continue;
    }
    const isFullLonCandidate =
      cand.hasFullGlobeSpan ||
      (cand.hasFullHeightOpposingWalls &&
        !cand.isPolar &&
        nonPolarSphereSolidAngle(cand.coords, cand.n) <= GEO_BOUNDARY_TOL);
    if (!isFullLonCandidate) {
      continue;
    }
    let coversAll = true;
    for (let j = 0; j < metas.length; j++) {
      if (i === j) {
        continue;
      }
      const other = metas[j];
      if (other.isPolar) {
        const covered =
          strictlyContainsEquatorwardOf(cand, other) ||
          (cand.hasFullHeightOpposingWalls &&
            other.latSpan > 0 &&
            cand.bbox[1] <= other.bbox[1] &&
            cand.bbox[3] >= other.bbox[3] &&
            ((cand.bbox[0] < other.bbox[0] && cand.bbox[2] > other.bbox[2]) ||
              calculateArea(cand.bbox) > calculateArea(other.bbox)));
        if (!covered) {
          coversAll = false;
          break;
        }
      } else if (cand.bbox[1] > other.bbox[1] || cand.bbox[3] < other.bbox[3]) {
        coversAll = false;
        break;
      }
    }
    if (coversAll) {
      promoted[i] = true;
    }
  }

  for (let i = 0; i < metas.length; i++) {
    if (!promoted[i]) {
      continue;
    }
    const meta = metas[i];
    meta.isFullLonWorldRing = true;
    meta.hasAntimeridianJump = false;
    meta.isPolar = false;
    meta.polarPole = 0;
    meta.polarCapArea = 0;
    meta.minGeoLat = meta.bbox[1];
    meta.maxGeoLat = meta.bbox[3];
    meta.netWrappedLon = 0;
    meta.minUnwrappedLon = meta.bbox[0];
    meta.maxUnwrappedLon = meta.bbox[2];
    meta.unwrappedLonSpan = 360;
  }
}

// Check whether some non-degenerate ring's planar bbox encloses all other rings' planar bboxes.
function hasPlanarEnclosingRing(
  metas: RingMeta[],
  isUnwrapped360Frame: boolean
): boolean {
  for (let i = 0; i < metas.length; i++) {
    const outerArea = calculateArea(metas[i].bbox);
    if (outerArea <= 0) {
      continue;
    }
    let enclosesAll = true;
    for (let j = 0; j < metas.length; j++) {
      if (i === j) {
        continue;
      }
      if (!bboxContains(metas[i].bbox, metas[j].bbox)) {
        enclosesAll = false;
        break;
      }
      if (metas[j].isPolar) {
        if (
          metas[i].hasPoleCutOpposingWalls ||
          !planarRingContainsRing(metas[i], metas[j])
        ) {
          enclosesAll = false;
          break;
        }
        // In unwrapped [0, 360] / [-360, 0] frames, coordinates carry no planar-vs-geodesic metadata:
        // cross-equator rings spanning > 270 deg (wrapped gap < 90 deg) follow planar containment,
        // while <= 270 deg (every gap-crossing arc >= 90 deg) are checked for geodesic bulge.
        const crossesEquator = metas[j].bbox[1] < 0 && metas[j].bbox[3] > 0;
        const checkBulge =
          crossesEquator &&
          (!isUnwrapped360Frame || metas[j].bbox[2] - metas[j].bbox[0] <= 270);
        const hasGeodesicBulgePastOuter =
          checkBulge &&
          ((metas[j].minGeoLat < metas[j].bbox[1] &&
            metas[i].bbox[1] >= metas[j].minGeoLat &&
            !exceedsPolarCapAtMeridian(metas[i], metas[j], -1, true)) ||
            (metas[j].maxGeoLat > metas[j].bbox[3] &&
              metas[i].bbox[3] <= metas[j].maxGeoLat &&
              !exceedsPolarCapAtMeridian(metas[i], metas[j], 1, true)));
        let enclosesPolar: boolean;
        if (
          metas[i].isFullLonWorldRing &&
          metas[i].hasFullHeightOpposingWalls
        ) {
          enclosesPolar =
            strictlyContainsEquatorwardOf(metas[i], metas[j]) ||
            (metas[j].latSpan > 0 && outerArea > calculateArea(metas[j].bbox));
        } else if (isUnwrapped360Frame) {
          enclosesPolar =
            !hasGeodesicBulgePastOuter &&
            (strictlyContainsEquatorwardOf(metas[i], metas[j]) ||
              (metas[j].latSpan > 0 &&
                outerArea > calculateArea(metas[j].bbox) &&
                (!metas[i].isPolar ||
                  (metas[i].bbox[0] < metas[j].bbox[0] &&
                    metas[i].bbox[2] > metas[j].bbox[2]))));
        } else if (strictlyContainsEquatorwardOf(metas[i], metas[j])) {
          enclosesPolar = !hasGeodesicBulgePastOuter;
        } else {
          enclosesPolar =
            !hasGeodesicBulgePastOuter &&
            metas[j].latSpan > 0 &&
            outerArea > calculateArea(metas[j].bbox) &&
            exceedsPolarCapAtMeridian(metas[i], metas[j]);
        }
        if (!enclosesPolar) {
          enclosesAll = false;
          break;
        }
      } else if (metas[j].isFullLonWorldRing) {
        if (
          !metas[i].hasFullHeightOpposingWalls ||
          outerArea <= calculateArea(metas[j].bbox) ||
          !planarRingContainsRing(metas[i], metas[j])
        ) {
          enclosesAll = false;
          break;
        }
      } else if (
        metas[i].isPolar &&
        outerArea <= calculateArea(metas[j].bbox)
      ) {
        enclosesAll = false;
        break;
      }
    }
    if (enclosesAll) {
      return true;
    }
  }
  return false;
}

// Check whether some ring's unwrapped antimeridian bbox encloses all other rings.
function hasAntimeridianEnclosingRing(metas: RingMeta[]): boolean {
  for (let i = 0; i < metas.length; i++) {
    let enclosesAll = true;
    for (let j = 0; j < metas.length; j++) {
      if (i !== j && !antimeridianBboxContains(metas[i], metas[j])) {
        enclosesAll = false;
        break;
      }
    }
    if (enclosesAll) {
      return true;
    }
  }
  return false;
}

// Compute unit-consistent ring area for ordering within a single MultiLineString.
function computeRingOrderArea(meta: RingMeta, regime: AreaRegime): number {
  if (regime === "polar") {
    if (meta.n < 3) {
      return 0;
    }
    if (meta.isFullLonWorldRing) {
      return fullLonWorldSolidAngle(meta.coords, meta.n);
    }
    return meta.isPolar
      ? meta.polarCapArea
      : nonPolarSphereSolidAngle(meta.coords, meta.n);
  }
  if (regime === "antimeridian") {
    if (meta.isFullLonWorldRing) {
      return 360 * meta.latSpan;
    }
    return meta.unwrappedLonSpan * meta.latSpan;
  }
  return calculateArea(meta.bbox);
}

// Order MultiLineString rings so the largest-area outer ring is placed first.
function orderMultiLineRings(rings: Position[][]): Position[][] {
  if (rings.length <= 1) {
    return rings;
  }
  const metas: RingMeta[] = [];
  let allRingsGeo360 = true;
  let globalMinX = Infinity;
  let globalMaxX = -Infinity;

  for (let i = 0; i < rings.length; i++) {
    const meta = analyzeRing(rings[i]);
    metas.push(meta);
    if (meta.bbox[0] < globalMinX) globalMinX = meta.bbox[0];
    if (meta.bbox[2] > globalMaxX) globalMaxX = meta.bbox[2];
    if (!meta.allGeo360) allRingsGeo360 = false;
  }

  if (allRingsGeo360) {
    promoteFullLonWorldRings(metas);
  }

  let anyPolar = false;
  let anyAntimeridianJump = false;
  let fullLonWorldCount = 0;
  for (let i = 0; i < metas.length; i++) {
    if (metas[i].isPolar) anyPolar = true;
    if (metas[i].hasAntimeridianJump) anyAntimeridianJump = true;
    if (metas[i].isFullLonWorldRing) fullLonWorldCount++;
  }

  let regime: AreaRegime = "planar";
  if (allRingsGeo360) {
    const isUnwrapped360Frame =
      (globalMinX >= 0 && globalMaxX > 180) ||
      (globalMaxX <= 0 && globalMinX < -180);
    if (anyPolar || fullLonWorldCount >= 2) {
      if (!hasPlanarEnclosingRing(metas, isUnwrapped360Frame)) {
        regime = "polar";
      }
    } else if (anyAntimeridianJump && !isUnwrapped360Frame) {
      if (
        !hasPlanarEnclosingRing(metas, false) ||
        hasAntimeridianEnclosingRing(metas)
      ) {
        regime = "antimeridian";
      }
    }
  }

  const multiCoords: Position[][] = [];
  let largestArea = 0;

  for (let i = 0; i < metas.length; i++) {
    const meta = metas[i];
    const area = computeRingOrderArea(meta, regime);
    if (area > largestArea) {
      multiCoords.unshift(meta.coords);
      largestArea = area;
    } else {
      multiCoords.push(meta.coords);
    }
  }

  return multiCoords;
}

// Quick approximate planar bounding-box area calculation (used in planar regime).
function calculateArea(bbox: BBox): number {
  const west = bbox[0];
  const south = bbox[1];
  const east = bbox[2];
  const north = bbox[3];
  return Math.abs(west - east) * Math.abs(south - north);
}

export { lineToPolygon };
export default lineToPolygon;
