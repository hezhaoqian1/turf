import { BBox } from "geojson";
import { AllGeoJSON } from "@turf/helpers";

type WalkFrame =
  { kind: "enter"; geom: unknown } | { kind: "exit"; gc: object };

/**
 * Calculates the bounding box for any GeoJSON object, including FeatureCollection.
 * Uses geojson.bbox if available and options.recompute is not set.
 *
 * @function
 * @param {GeoJSON} geojson any GeoJSON object
 * @param {Object} [options={}] Optional parameters
 * @param {boolean} [options.recompute] Whether to ignore an existing bbox property on geojson
 * @returns {BBox} bbox extent in [minX, minY, maxX, maxY] order
 * @example
 * var line = turf.lineString([[-74, 40], [-78, 42], [-82, 35]]);
 * var bbox = turf.bbox(line);
 * var bboxPolygon = turf.bboxPolygon(bbox);
 *
 * //addToMap
 * var addToMap = [line, bboxPolygon]
 */
function bbox(
  geojson: AllGeoJSON,
  options: {
    recompute?: boolean;
  } = {}
): BBox {
  if (geojson === null || geojson === undefined) {
    throw new Error("geojson is required");
  }
  if (!isRecord(geojson)) {
    throw new Error("geojson must be a GeoJSON object");
  }
  if (Array.isArray(geojson.bbox) && true !== options?.recompute) {
    return geojson.bbox.slice() as BBox;
  }
  const result: [number, number, number, number] = [
    Infinity,
    Infinity,
    -Infinity,
    -Infinity,
  ];
  scanGeoJSON(geojson as unknown as Record<string, unknown>, result);
  if (result[0] === 0) result[0] = 0;
  if (result[1] === 0) result[1] = 0;
  if (result[2] === 0) result[2] = 0;
  if (result[3] === 0) result[3] = 0;
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scanPoint(
  coords: unknown,
  ext: [number, number, number, number]
): void {
  if (!Array.isArray(coords)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  const posLen = coords.length;
  if (posLen === 0) {
    return;
  }
  if (posLen < 2) {
    throw new Error("coordinates must contain finite numbers");
  }
  const x: unknown = coords[0];
  const y: unknown = coords[1];
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    throw new Error("coordinates must contain finite numbers");
  }
  if (posLen > 2) {
    for (let j = 2; j < posLen; j++) {
      const extra: unknown = coords[j];
      if (typeof extra !== "number" || !Number.isFinite(extra)) {
        throw new Error("coordinates must contain finite numbers");
      }
    }
  }
  if (x < ext[0]) ext[0] = x;
  if (y < ext[1]) ext[1] = y;
  if (x > ext[2]) ext[2] = x;
  if (y > ext[3]) ext[3] = y;
}

function scanPositions(
  coords: unknown,
  ext: [number, number, number, number]
): void {
  if (!Array.isArray(coords)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  let minX = ext[0];
  let minY = ext[1];
  let maxX = ext[2];
  let maxY = ext[3];
  const len = coords.length;
  for (let i = 0; i < len; i++) {
    const pos: unknown = coords[i];
    if (!Array.isArray(pos)) {
      throw new Error("Invalid GeoJSON coordinates: expected an array");
    }
    const posLen = pos.length;
    if (posLen < 2) {
      throw new Error("coordinates must contain finite numbers");
    }
    const x: unknown = pos[0];
    const y: unknown = pos[1];
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    ) {
      throw new Error("coordinates must contain finite numbers");
    }
    if (posLen > 2) {
      for (let j = 2; j < posLen; j++) {
        const extra: unknown = pos[j];
        if (typeof extra !== "number" || !Number.isFinite(extra)) {
          throw new Error("coordinates must contain finite numbers");
        }
      }
    }
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  ext[0] = minX;
  ext[1] = minY;
  ext[2] = maxX;
  ext[3] = maxY;
}

function scanPositionLists(
  coords: unknown,
  ext: [number, number, number, number]
): void {
  if (!Array.isArray(coords)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  const len = coords.length;
  for (let i = 0; i < len; i++) {
    scanPositions(coords[i], ext);
  }
}

function scanMultiPolygon(
  coords: unknown,
  ext: [number, number, number, number]
): void {
  if (!Array.isArray(coords)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  const len = coords.length;
  for (let i = 0; i < len; i++) {
    scanPositionLists(coords[i], ext);
  }
}

function scanLeafGeometry(
  geom: Record<string, unknown>,
  ext: [number, number, number, number]
): void {
  switch (geom.type) {
    case "Point":
      scanPoint(geom.coordinates, ext);
      break;
    case "MultiPoint":
    case "LineString":
      scanPositions(geom.coordinates, ext);
      break;
    case "MultiLineString":
    case "Polygon":
      scanPositionLists(geom.coordinates, ext);
      break;
    case "MultiPolygon":
      scanMultiPolygon(geom.coordinates, ext);
      break;
    default:
      throw new Error("Unknown Geometry Type");
  }
}

// Iterative, cycle-safe traversal for arbitrary-depth GeometryCollections (allows DAG reuse).
function scanGeometry(
  rootGeom: unknown,
  ext: [number, number, number, number]
): void {
  if (!isRecord(rootGeom)) {
    throw new Error("Invalid GeoJSON geometry");
  }
  if (rootGeom.type !== "GeometryCollection") {
    scanLeafGeometry(rootGeom, ext);
    return;
  }

  const gcState = new Map<object, 1 | 2>();
  const stack: WalkFrame[] = [{ kind: "enter", geom: rootGeom }];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    if (frame.kind === "exit") {
      gcState.set(frame.gc, 2);
      continue;
    }

    const geom = frame.geom;
    if (geom === null) {
      continue;
    }
    if (!isRecord(geom)) {
      throw new Error("Invalid GeoJSON geometry");
    }
    if (geom.type === "GeometryCollection") {
      const state = gcState.get(geom);
      if (state === 1) {
        throw new Error("Circular reference detected in GeometryCollection");
      }
      if (state === 2) {
        continue;
      }
      const geometries = geom.geometries;
      if (!Array.isArray(geometries)) {
        throw new Error(
          "Invalid GeometryCollection: geometries must be an array"
        );
      }
      gcState.set(geom, 1);
      stack.push({ kind: "exit", gc: geom });
      for (let i = geometries.length - 1; i >= 0; i--) {
        stack.push({ kind: "enter", geom: geometries[i] });
      }
      continue;
    }

    scanLeafGeometry(geom, ext);
  }
}

function scanFeature(
  feat: unknown,
  ext: [number, number, number, number]
): void {
  if (!isRecord(feat) || feat.type !== "Feature") {
    throw new Error("Invalid GeoJSON Feature");
  }
  if (feat.geometry === null) {
    return;
  }
  if (feat.geometry === undefined) {
    throw new Error("Invalid GeoJSON Feature: missing geometry");
  }
  scanGeometry(feat.geometry, ext);
}

function scanGeoJSON(
  root: Record<string, unknown>,
  ext: [number, number, number, number]
): void {
  const type = root.type;
  if (type === "FeatureCollection") {
    const features = root.features;
    if (!Array.isArray(features)) {
      throw new Error("Invalid FeatureCollection: features must be an array");
    }
    for (let i = 0; i < features.length; i++) {
      scanFeature(features[i], ext);
    }
    return;
  }
  if (type === "Feature") {
    scanFeature(root, ext);
    return;
  }
  scanGeometry(root, ext);
}

export { bbox };
export default bbox;
