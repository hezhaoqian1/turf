import type {
  BBox,
  Feature,
  Position,
  GeometryCollection,
  Geometry,
  FeatureCollection,
} from "geojson";
import { clone } from "@turf/clone";
import { booleanClockwise } from "@turf/boolean-clockwise";
import { isObject } from "@turf/helpers";
import type { AllGeoJSON } from "@turf/helpers";

/**
 * Rewind {@link LineString|(Multi)LineString} or {@link Polygon|(Multi)Polygon} outer ring counterclockwise and inner rings clockwise (Uses {@link http://en.wikipedia.org/wiki/Shoelace_formula|Shoelace Formula}).
 *
 * @function
 * @param {GeoJSON} geojson input GeoJSON Polygon
 * @param {Object} [options={}] Optional parameters
 * @param {boolean} [options.reverse=false] enable reverse winding
 * @param {boolean} [options.mutate=false] allows GeoJSON input to be mutated (significant performance increase if true)
 * @returns {GeoJSON} rewind Polygon
 * @example
 * var polygon = turf.polygon([[[121, -29], [138, -29], [138, -18], [121, -18], [121, -29]]]);
 *
 * var rewind = turf.rewind(polygon);
 *
 * //addToMap
 * var addToMap = [rewind];
 */
function rewind<T extends AllGeoJSON>(
  geojson: T,
  options: {
    reverse?: boolean;
    mutate?: boolean;
  } = {}
): Geometry | Feature | FeatureCollection {
  // Optional parameters
  if (options !== undefined && !isObject(options)) {
    throw new Error("options is invalid");
  }
  const opts = options ?? {};
  const mutate = opts.mutate === undefined ? false : opts.mutate;
  const reverse = opts.reverse === undefined ? false : opts.reverse;

  // validation
  if (!geojson) throw new Error("<geojson> is required");
  if (typeof reverse !== "boolean")
    throw new Error("<reverse> must be a boolean");
  if (typeof mutate !== "boolean")
    throw new Error("<mutate> must be a boolean");

  // Validate entire input tree before cloning or mutating anything
  validateGeoJSON(geojson);

  // Prevent input mutation if requested
  const target: AllGeoJSON = mutate ? geojson : cloneGeoJSON(geojson);

  // Rewind in place on target (preserving metadata and object identity when mutate=true)
  rewindGeoJSON(target, reverse);
  return target;
}

// Validates a position has at least 2 finite numeric coordinates and no non-finite extra coordinates.
function validatePosition(pos: unknown): void {
  if (!Array.isArray(pos) || pos.length < 2) {
    throw new Error(
      "each position must be an Array of at least 2 finite numbers"
    );
  }
  if (
    typeof pos[0] !== "number" ||
    !Number.isFinite(pos[0]) ||
    typeof pos[1] !== "number" ||
    !Number.isFinite(pos[1])
  ) {
    throw new Error("coordinates must contain finite numbers");
  }
  for (let k = 2; k < pos.length; k++) {
    if (typeof pos[k] === "number" && !Number.isFinite(pos[k])) {
      throw new Error("coordinates must contain finite numbers");
    }
  }
}

// Validates a 1D array of positions (rejecting non-arrays and sparse entries).
function validatePositionArray(arr: unknown): void {
  if (!Array.isArray(arr)) {
    throw new Error("coordinates must be an Array");
  }
  for (let i = 0; i < arr.length; i++) {
    if (!(i in arr)) {
      throw new Error("coordinates must not contain sparse entries");
    }
    validatePosition(arr[i]);
  }
}

// Validates a 2D array of position arrays (LineString rings / MultiLineString / Polygon).
function validatePositionArray2D(arr: unknown): void {
  if (!Array.isArray(arr)) {
    throw new Error("coordinates must be an Array");
  }
  for (let i = 0; i < arr.length; i++) {
    if (!(i in arr)) {
      throw new Error("coordinates must not contain sparse entries");
    }
    validatePositionArray(arr[i]);
  }
}

// Validates a GeoJSON Geometry (including arbitrarily nested GeometryCollections and null members).
function validateGeometry(geometry: unknown): void {
  if (!isObject(geometry)) {
    throw new Error("invalid GeoJSON geometry");
  }
  const obj = geometry as {
    type?: unknown;
    coordinates?: unknown;
    geometries?: unknown;
  };
  switch (obj.type) {
    case "Point": {
      if (!Array.isArray(obj.coordinates)) {
        throw new Error("coordinates must be an Array");
      }
      if (obj.coordinates.length > 0) {
        validatePosition(obj.coordinates);
      }
      return;
    }
    case "MultiPoint":
    case "LineString":
      validatePositionArray(obj.coordinates);
      return;
    case "MultiLineString":
    case "Polygon":
      validatePositionArray2D(obj.coordinates);
      return;
    case "MultiPolygon": {
      if (!Array.isArray(obj.coordinates)) {
        throw new Error("coordinates must be an Array");
      }
      for (let i = 0; i < obj.coordinates.length; i++) {
        if (!(i in obj.coordinates)) {
          throw new Error("coordinates must not contain sparse entries");
        }
        validatePositionArray2D(obj.coordinates[i]);
      }
      return;
    }
    case "GeometryCollection": {
      if (!Array.isArray(obj.geometries)) {
        throw new Error("GeometryCollection geometries must be an Array");
      }
      for (let i = 0; i < obj.geometries.length; i++) {
        if (!(i in obj.geometries)) {
          throw new Error(
            "GeometryCollection geometries must not contain sparse entries"
          );
        }
        if (obj.geometries[i] !== null) {
          validateGeometry(obj.geometries[i]);
        }
      }
      return;
    }
    default:
      throw new Error("unknown GeoJSON type");
  }
}

// Validates a GeoJSON Feature (allowing geometry: null per RFC 7946).
function validateFeature(feature: unknown): void {
  if (!isObject(feature)) {
    throw new Error("Feature must be a valid GeoJSON object");
  }
  const obj = feature as { type?: unknown; geometry?: unknown };
  if (obj.type !== "Feature") {
    throw new Error("FeatureCollection features must contain Feature objects");
  }
  if (obj.geometry !== null) {
    validateGeometry(obj.geometry);
  }
}

// Validates a top-level GeoJSON object recursively.
function validateGeoJSON(geojson: unknown): void {
  if (!isObject(geojson)) {
    throw new Error("geojson must be a valid GeoJSON object");
  }
  const obj = geojson as { type?: unknown; features?: unknown };
  if (obj.type === "FeatureCollection") {
    if (!Array.isArray(obj.features)) {
      throw new Error("FeatureCollection features must be an Array");
    }
    for (let i = 0; i < obj.features.length; i++) {
      if (!(i in obj.features)) {
        throw new Error(
          "FeatureCollection features must not contain sparse entries"
        );
      }
      validateFeature(obj.features[i]);
    }
    return;
  }
  if (obj.type === "Feature") {
    validateFeature(geojson);
    return;
  }
  validateGeometry(geojson);
}

// Detects null entries inside a GeometryCollection so cloning stays null-safe.
function hasNullInGeometryCollection(geojson: unknown): boolean {
  if (!geojson || typeof geojson !== "object") {
    return false;
  }
  const obj = geojson as {
    type?: unknown;
    features?: unknown[];
    geometry?: unknown;
    geometries?: unknown[];
  };
  if (obj.type === "FeatureCollection" && Array.isArray(obj.features)) {
    for (let i = 0; i < obj.features.length; i++) {
      if (hasNullInGeometryCollection(obj.features[i])) {
        return true;
      }
    }
    return false;
  }
  if (obj.type === "Feature") {
    return hasNullInGeometryCollection(obj.geometry);
  }
  if (obj.type === "GeometryCollection" && Array.isArray(obj.geometries)) {
    for (let i = 0; i < obj.geometries.length; i++) {
      const g = obj.geometries[i];
      if (g === null || hasNullInGeometryCollection(g)) {
        return true;
      }
    }
  }
  return false;
}

// Clones a Geometry (including nested GeometryCollections containing null members and foreign members).
function cloneGeometrySafe(geometry: Geometry | null): Geometry | null {
  if (geometry === null) {
    return null;
  }
  if (geometry.type === "GeometryCollection") {
    const src = geometry as GeometryCollection & Record<string, unknown>;
    const cloned: Record<string, unknown> = { type: "GeometryCollection" };
    const keys = Object.keys(src);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === "type" || key === "geometries") {
        continue;
      }
      const val = src[key];
      cloned[key] = key === "bbox" && Array.isArray(val) ? val.slice() : val;
    }
    cloned.geometries = geometry.geometries.map((g) =>
      cloneGeometrySafe(g as Geometry | null)
    );
    return cloned as unknown as GeometryCollection;
  }
  const clonedGeom = clone(geometry);
  if (Array.isArray(clonedGeom.bbox)) {
    clonedGeom.bbox = clonedGeom.bbox.slice() as typeof clonedGeom.bbox;
  }
  return clonedGeom;
}

// Clones a GeoJSON object safely, preserving bbox, id, properties, foreign members, and null GC entries.
function cloneGeoJSON<T extends AllGeoJSON>(geojson: T): T {
  if (!hasNullInGeometryCollection(geojson)) {
    const cloned = clone(geojson);
    if (Array.isArray(cloned.bbox)) {
      cloned.bbox = cloned.bbox.slice() as typeof cloned.bbox;
    }
    return cloned;
  }
  if (geojson.type === "FeatureCollection") {
    const placeholderFc: FeatureCollection = { ...geojson, features: [] };
    const clonedFc = clone(placeholderFc);
    if (Array.isArray(clonedFc.bbox)) {
      clonedFc.bbox = clonedFc.bbox.slice() as typeof clonedFc.bbox;
    }
    clonedFc.features = geojson.features.map((f) => cloneGeoJSON(f));
    return clonedFc as T;
  }
  if (geojson.type === "Feature") {
    const placeholder: Feature<Geometry> = {
      ...geojson,
      geometry: { type: "Point", coordinates: [0, 0] },
    };
    const clonedFeat = clone(placeholder);
    if (Array.isArray(clonedFeat.bbox)) {
      clonedFeat.bbox = clonedFeat.bbox.slice() as typeof clonedFeat.bbox;
    }
    clonedFeat.geometry = cloneGeometrySafe(geojson.geometry) as Geometry;
    return clonedFeat as T;
  }
  if (geojson.type === "GeometryCollection") {
    return cloneGeometrySafe(geojson) as T;
  }
  return clone(geojson);
}

// Returns bbox if it is a valid finite 4D/6D RFC 7946 bounding box, otherwise undefined.
function pickValidBBox(bbox: unknown): BBox | undefined {
  if (!Array.isArray(bbox)) {
    return undefined;
  }
  const len = bbox.length;
  if (len !== 4 && len !== 6) {
    return undefined;
  }
  const west = bbox[0];
  const south = bbox[1];
  const east = len === 6 ? bbox[3] : bbox[2];
  const north = len === 6 ? bbox[4] : bbox[3];
  if (
    typeof west !== "number" ||
    !Number.isFinite(west) ||
    typeof south !== "number" ||
    !Number.isFinite(south) ||
    typeof east !== "number" ||
    !Number.isFinite(east) ||
    typeof north !== "number" ||
    !Number.isFinite(north) ||
    south > north
  ) {
    return undefined;
  }
  if (
    len === 6 &&
    (typeof bbox[2] !== "number" ||
      !Number.isFinite(bbox[2]) ||
      typeof bbox[5] !== "number" ||
      !Number.isFinite(bbox[5]) ||
      bbox[2] > bbox[5])
  ) {
    return undefined;
  }
  if (west > east && (Math.abs(west) > 180 || Math.abs(east) > 180)) {
    return undefined;
  }
  return bbox as BBox;
}

const GEO_BOUNDARY_TOL = 1e-9;

// Exact integer 360-degree shift bringing rawDelta in [-720, 720] into [-180, 180], preserving +-180 signs.
function wrapLonShift(rawDelta: number): number {
  if (rawDelta >= -180 && rawDelta <= 180) {
    return 0;
  }
  if (rawDelta > 180) {
    return rawDelta <= 540 ? -1 : -2;
  }
  return rawDelta >= -540 ? 1 : 2;
}

// Returns true if an open interval in a strictly overlaps an open interval in b.
function intervalsOverlap(
  a: Array<[number, number]> | null,
  b: Array<[number, number]> | null
): boolean {
  if (!a || !b || a.length === 0 || b.length === 0) {
    return false;
  }
  if (a.length === 1 && b.length === 1) {
    return a[0][1] > b[0][0] && b[0][1] > a[0][0];
  }
  const sa = a.slice().sort((u, v) => u[0] - v[0]);
  const sb = b.slice().sort((u, v) => u[0] - v[0]);
  let i = 0;
  let j = 0;
  while (i < sa.length && j < sb.length) {
    if (sa[i][1] > sb[j][0] && sb[j][1] > sa[i][0]) {
      return true;
    }
    if (sa[i][1] <= sb[j][1]) {
      i++;
    } else {
      j++;
    }
  }
  return false;
}

interface OpposingOverlapInfo {
  totalOverlap: number;
  minOvLat: number;
  maxOvLat: number;
}

interface ShoulderScan {
  dropFrac: number;
  troughY: number;
  troughIdx: number;
}

// Merges overlapping or contiguous [lo, hi] latitude intervals within tol.
function mergeIntervals(
  intervals: Array<[number, number]>,
  tol: number
): Array<[number, number]> {
  if (intervals.length <= 1) {
    return intervals;
  }
  const sorted = intervals.slice().sort((u, v) => u[0] - v[0]);
  const merged: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const last = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr[0] <= last[1] + tol) {
      if (curr[1] > last[1]) {
        last[1] = curr[1];
      }
    } else {
      merged.push([curr[0], curr[1]]);
    }
  }
  return merged;
}

// Computes exact merged overlap span and latitude bounds between two opposing vertical-wall lists.
function opposingOverlapInfo(
  a: Array<[number, number]> | null,
  b: Array<[number, number]> | null,
  tol: number
): OpposingOverlapInfo {
  if (!a || !b || a.length === 0 || b.length === 0) {
    return { totalOverlap: 0, minOvLat: Infinity, maxOvLat: -Infinity };
  }
  const ma = mergeIntervals(a, tol);
  const mb = mergeIntervals(b, tol);
  let i = 0;
  let j = 0;
  let totalOverlap = 0;
  let minOvLat = Infinity;
  let maxOvLat = -Infinity;
  while (i < ma.length && j < mb.length) {
    const lo = ma[i][0] > mb[j][0] ? ma[i][0] : mb[j][0];
    const hi = ma[i][1] < mb[j][1] ? ma[i][1] : mb[j][1];
    if (hi > lo) {
      totalOverlap += hi - lo;
      if (lo < minOvLat) minOvLat = lo;
      if (hi > maxOvLat) maxOvLat = hi;
    }
    if (ma[i][1] <= mb[j][1]) {
      i++;
    } else {
      j++;
    }
  }
  return { totalOverlap, minOvLat, maxOvLat };
}

// Scans inward from one seam-wall attachment point to measure a local seam-ear drop
// within the seam neighborhood (skipping short rasterized horizontal/sloped steps).
function scanSeamShoulder(
  seamLon: number,
  attachLat: number,
  interior: Position[],
  fromStart: boolean,
  wallTop: number,
  ovSpan: number,
  latSign: 1 | -1,
  earTol: number,
  tol: number
): ShoulderScan {
  const m = interior.length;
  const step = fromStart ? 1 : -1;
  let idx = fromStart ? 0 : m - 1;

  // Skip short horizontal/sloped raster steps between wallTop and attachLat (plus small reprojection bow)
  // without traversing wide continental plateaus (e.g., 90-deg U-shaped strips) or poleward peninsulas.
  const leadTol = 0.05 * ovSpan > earTol ? 0.05 * ovSpan : earTol;
  while (idx >= 0 && idx < m) {
    const p = interior[idx];
    const y = latSign * p[1];
    const dLon = Math.abs(p[0] - seamLon);
    if (y >= wallTop - earTol && y <= attachLat + leadTol && dLon <= 30 + tol) {
      idx += step;
    } else {
      break;
    }
  }

  if (idx < 0 || idx >= m) {
    return { dropFrac: 0, troughY: wallTop, troughIdx: fromStart ? 0 : m - 1 };
  }

  const first = interior[idx];
  const firstY = latSign * first[1];
  const firstDLon = Math.abs(first[0] - seamLon);
  if (firstY >= wallTop - earTol || firstDLon > 60 + tol) {
    return { dropFrac: 0, troughY: wallTop, troughIdx: idx };
  }

  let troughY = firstY;
  let troughIdx = idx;
  idx += step;
  while (idx >= 0 && idx < m) {
    const p = interior[idx];
    const y = latSign * p[1];
    const dLon = Math.abs(p[0] - seamLon);
    if (dLon > 60 + tol || y >= wallTop - earTol) {
      break;
    }
    if (y < troughY) {
      troughY = y;
      troughIdx = idx;
    }
    idx += step;
  }

  return { dropFrac: (wallTop - troughY) / ovSpan, troughY, troughIdx };
}

// Evaluates whether a poleward-attached cross-globe coastline chain belongs to a gridded polar cap.
function isPolarCoastlineChain(
  startPt: Position,
  interior: Position[],
  endPt: Position,
  eqLat: number,
  wallTop: number,
  ovSpan: number,
  latSpan: number,
  latSign: 1 | -1,
  tol: number
): boolean {
  const startLat = latSign * startPt[1];
  const endLat = latSign * endPt[1];
  if (startLat < wallTop - tol || endLat < wallTop - tol) {
    return false;
  }

  const earTol = latSpan * 1e-6 < tol ? latSpan * 1e-6 : tol;
  const m = interior.length;

  if (eqLat >= 60 && ovSpan < 0.6 * latSpan) {
    let chainMax = -Infinity;
    for (let i = 0; i < m; i++) {
      const y = latSign * interior[i][1];
      if (y > chainMax) chainMax = y;
    }
    if (chainMax > wallTop + earTol) {
      return true;
    }
  }

  const startEar = scanSeamShoulder(
    startPt[0],
    startLat,
    interior,
    true,
    wallTop,
    ovSpan,
    latSign,
    earTol,
    tol
  );
  const endEar = scanSeamShoulder(
    endPt[0],
    endLat,
    interior,
    false,
    wallTop,
    ovSpan,
    latSign,
    earTol,
    tol
  );

  const earMinDrop = 0.35;
  const hasStartEar = startEar.dropFrac >= earMinDrop;
  const hasEndEar = endEar.dropFrac >= earMinDrop;
  if (!hasStartEar && !hasEndEar) {
    return false;
  }

  const loIdx = hasStartEar ? startEar.troughIdx + 1 : 0;
  const hiIdx = hasEndEar ? endEar.troughIdx - 1 : m - 1;
  let midMax = -Infinity;
  for (let i = loIdx; i <= hiIdx; i++) {
    const y = latSign * interior[i][1];
    if (y > midMax) midMax = y;
  }

  if (hasStartEar && hasEndEar) {
    const worstTrough =
      startEar.troughY > endEar.troughY ? startEar.troughY : endEar.troughY;
    return (
      midMax - worstTrough >= 0.5 * (wallTop - worstTrough) &&
      midMax >= wallTop - 0.25 * ovSpan
    );
  }
  return midMax > wallTop + earTol;
}

// Returns true if any continuous cross-globe coastline chain forms a seam-gridded polar cap.
function isSeamGriddedPolarCap(
  ring: Position[],
  n: number,
  minX: number,
  maxX: number,
  eqLat: number,
  wallTop: number,
  ovSpan: number,
  latSpan: number,
  latSign: 1 | -1,
  tol: number
): boolean {
  const westLimit = minX + tol;
  const eastLimit = maxX - tol;
  let start = -1;
  for (let i = 0; i < n; i++) {
    const lon = ring[i][0];
    if (lon <= westLimit || lon >= eastLimit) {
      start = i;
      break;
    }
  }
  if (start === -1) {
    return false;
  }

  let startSide: -1 | 1 = ring[start][0] <= westLimit ? -1 : 1;
  let startIdx = start;
  let chainHasJump = false;
  let interior: Position[] = [];

  for (let k = 0; k < n; k++) {
    const currIdx = (start + k) % n;
    const nextIdx = currIdx + 1 === n ? 0 : currIdx + 1;
    const curr = ring[currIdx];
    const next = ring[nextIdx];
    if (wrapLonShift(next[0] - curr[0]) !== 0) {
      chainHasJump = true;
    }

    const nextLon = next[0];
    const nextSide: -1 | 0 | 1 =
      nextLon <= westLimit ? -1 : nextLon >= eastLimit ? 1 : 0;

    if (nextSide !== 0) {
      if (interior.length > 0 && startSide !== nextSide && !chainHasJump) {
        if (
          isPolarCoastlineChain(
            ring[startIdx],
            interior,
            next,
            eqLat,
            wallTop,
            ovSpan,
            latSpan,
            latSign,
            tol
          )
        ) {
          return true;
        }
      }
      startSide = nextSide;
      startIdx = nextIdx;
      chainHasJump = false;
      interior = [];
    } else {
      interior.push(next);
    }
  }

  return false;
}

// Returns true if an opposing vertical-wall pair frames a planar polygon rather than
// a high-latitude antimeridian-seam gridded polar cap.
function hasPlanarOpposingPair(
  a: Array<[number, number]> | null,
  b: Array<[number, number]> | null,
  ring: Position[],
  n: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  latSpan: number,
  tol: number
): boolean {
  const mergeTol = latSpan * 0.01 < tol ? latSpan * 0.01 : tol;
  const ov = opposingOverlapInfo(a, b, mergeTol);
  if (ov.totalOverlap <= 0) {
    return false;
  }
  if (minX > -160 || maxX < 160 || (minY <= 0 && maxY >= 0)) {
    return true;
  }
  const isNorth = minY > 0;
  const eqLat = isNorth ? minY : -maxY;
  if (eqLat < 45) {
    return true;
  }
  const latSign: 1 | -1 = isNorth ? 1 : -1;
  const wallBot = isNorth ? ov.minOvLat : -ov.maxOvLat;
  const wallTop = isNorth ? ov.maxOvLat : -ov.minOvLat;
  const ovSpan = wallTop - wallBot;
  return !isSeamGriddedPolarCap(
    ring,
    n,
    minX,
    maxX,
    eqLat,
    wallTop,
    ovSpan,
    latSpan,
    latSign,
    tol
  );
}

// Returns true if an interval [lo, hi] touches targetLat within tol.
function intervalsTouchLat(
  intervals: Array<[number, number]> | null,
  targetLat: number,
  tol: number
): boolean {
  if (!intervals || intervals.length === 0) {
    return false;
  }
  for (let i = 0; i < intervals.length; i++) {
    if (
      intervals[i][0] <= targetLat + tol &&
      intervals[i][1] >= targetLat - tol
    ) {
      return true;
    }
  }
  return false;
}

// Returns true if opposing vertical seam walls overlap and both touch the same pole (+-90).
function hasPoleTouchingOpposingPair(
  a: Array<[number, number]> | null,
  b: Array<[number, number]> | null,
  minY: number,
  maxY: number,
  tol: number
): boolean {
  if (!intervalsOverlap(a, b)) {
    return false;
  }
  return (
    (minY <= -90 + tol &&
      intervalsTouchLat(a, -90, tol) &&
      intervalsTouchLat(b, -90, tol)) ||
    (maxY >= 90 - tol &&
      intervalsTouchLat(a, 90, tol) &&
      intervalsTouchLat(b, 90, tol))
  );
}

// Returns true if a Polygon's bbox should be forwarded to its inner holes.
// Polar outer rings wrap 360 deg across +-180, so a west <= east (< 360) coordinate bbox
// from @turf/bbox/GDAL/PostGIS is not a non-antimeridian assertion for inner island holes.
function shouldForwardBBoxToHoles(outer: Position[], bbox?: BBox): boolean {
  if (bbox === undefined) {
    return false;
  }
  const west = bbox[0];
  const east = bbox.length === 6 ? bbox[3] : bbox[2];
  if (west > east || east - west >= 360 - GEO_BOUNDARY_TOL) {
    return true;
  }
  const m = outer.length;
  if (m < 4) {
    return true;
  }
  if (outer[0][0] !== outer[m - 1][0] || outer[0][1] !== outer[m - 1][1]) {
    return true;
  }
  const n = m - 1;
  let minX = outer[0][0];
  let maxX = outer[0][0];
  let minY = outer[0][1];
  let maxY = outer[0][1];
  for (let i = 0; i < n; i++) {
    const lon = outer[i][0];
    const lat = outer[i][1];
    if (Math.abs(lon) > 180 || Math.abs(lat) > 90) {
      return true;
    }
    if (lon < minX) minX = lon;
    if (lon > maxX) maxX = lon;
    if (lat < minY) minY = lat;
    if (lat > maxY) maxY = lat;
  }

  const rawLonSpan = maxX - minX;
  const latSpan = maxY - minY;
  const isFullLonSpan = latSpan > 0 && rawLonSpan >= 360 - GEO_BOUNDARY_TOL;
  const trackVerticalWalls = latSpan > 0 && rawLonSpan > 180;

  let totalShift = 0;
  let westUp: Array<[number, number]> | null = null;
  let westDown: Array<[number, number]> | null = null;
  let eastUp: Array<[number, number]> | null = null;
  let eastDown: Array<[number, number]> | null = null;

  for (let i = 0; i < n; i++) {
    const curr = outer[i];
    const next = outer[i + 1 === n ? 0 : i + 1];
    const currLon = curr[0];
    const currLat = curr[1];
    const nextLon = next[0];
    const nextLat = next[1];
    const rawDelta = nextLon - currLon;
    totalShift += wrapLonShift(rawDelta);

    if (
      trackVerticalWalls &&
      Math.abs(rawDelta) <= GEO_BOUNDARY_TOL &&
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

  if (totalShift === 0) {
    return true;
  }

  if (!trackVerticalWalls) {
    return false;
  }

  // Exact same planar-vs-polar opposing-wall predicate as @turf/boolean-clockwise.
  const hasPlanarOpposingWalls =
    hasPlanarOpposingPair(
      westUp,
      eastDown,
      outer,
      n,
      minX,
      maxX,
      minY,
      maxY,
      latSpan,
      GEO_BOUNDARY_TOL
    ) ||
    hasPlanarOpposingPair(
      eastUp,
      westDown,
      outer,
      n,
      minX,
      maxX,
      minY,
      maxY,
      latSpan,
      GEO_BOUNDARY_TOL
    );
  if (hasPlanarOpposingWalls) {
    return true;
  }

  return (
    isFullLonSpan &&
    (hasPoleTouchingOpposingPair(
      westUp,
      eastDown,
      minY,
      maxY,
      GEO_BOUNDARY_TOL
    ) ||
      hasPoleTouchingOpposingPair(
        eastUp,
        westDown,
        minY,
        maxY,
        GEO_BOUNDARY_TOL
      ))
  );
}

// Evaluates ring winding while forwarding an explicit RFC 7946 bbox when present.
function isRingClockwise(coords: Position[], bbox?: BBox): boolean {
  if (bbox !== undefined) {
    return booleanClockwise({
      type: "LineString",
      coordinates: coords,
      bbox,
    });
  }
  return booleanClockwise(coords);
}

// Recursively rewinds a FeatureCollection, Feature, or Geometry in place.
function rewindGeoJSON(geojson: AllGeoJSON, reverse: boolean): void {
  if (geojson.type === "FeatureCollection") {
    for (let i = 0; i < geojson.features.length; i++) {
      const feature = geojson.features[i];
      if (feature.geometry !== null) {
        rewindGeometry(feature.geometry, reverse, pickValidBBox(feature.bbox));
      }
    }
    return;
  }
  if (geojson.type === "Feature") {
    if (geojson.geometry !== null) {
      rewindGeometry(geojson.geometry, reverse, pickValidBBox(geojson.bbox));
    }
    return;
  }
  rewindGeometry(geojson, reverse);
}

// Recursively rewinds a Geometry (including arbitrarily nested GeometryCollections and null entries).
function rewindGeometry(
  geometry: Geometry | null,
  reverse: boolean,
  parentBBox?: BBox
): void {
  if (geometry === null) {
    return;
  }
  switch (geometry.type) {
    case "GeometryCollection":
      for (let i = 0; i < geometry.geometries.length; i++) {
        rewindGeometry(geometry.geometries[i] as Geometry | null, reverse);
      }
      return;
    case "LineString":
      rewindLineString(
        geometry.coordinates,
        reverse,
        pickValidBBox(geometry.bbox) ?? parentBBox
      );
      return;
    case "Polygon":
      rewindPolygon(
        geometry.coordinates,
        reverse,
        pickValidBBox(geometry.bbox) ?? parentBBox
      );
      return;
    case "MultiLineString":
      for (let i = 0; i < geometry.coordinates.length; i++) {
        rewindLineString(geometry.coordinates[i], reverse);
      }
      return;
    case "MultiPolygon":
      for (let i = 0; i < geometry.coordinates.length; i++) {
        rewindPolygon(geometry.coordinates[i], reverse);
      }
      return;
    case "Point":
    case "MultiPoint":
      return;
  }
}

// Rewind LineString - clockwise by default, counter-clockwise when reverse is true.
function rewindLineString(
  coords: Position[],
  reverse: boolean,
  bbox?: BBox
): void {
  if (coords.length < 3) {
    return;
  }
  if (isRingClockwise(coords, bbox) === reverse) {
    coords.reverse();
  }
}

// Rewind Polygon - outer ring counterclockwise and inner rings clockwise (inverted when reverse is true).
function rewindPolygon(
  coords: Position[][],
  reverse: boolean,
  bbox?: BBox
): void {
  if (coords.length === 0) {
    return;
  }
  const outer = coords[0];
  let holeBBox = bbox;
  // outer ring
  if (outer.length >= 3) {
    const outerCW = isRingClockwise(outer, bbox);
    if (coords.length > 1 && !shouldForwardBBoxToHoles(outer, bbox)) {
      holeBBox = undefined;
    }
    if (outerCW !== reverse) {
      outer.reverse();
    }
  }
  // inner rings
  for (let i = 1; i < coords.length; i++) {
    if (
      coords[i].length >= 3 &&
      isRingClockwise(coords[i], holeBBox) === reverse
    ) {
      coords[i].reverse();
    }
  }
}

export { rewind };
export default rewind;
