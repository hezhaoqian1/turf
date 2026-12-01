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
  const effectiveBBox = pickValidBBox(geometry.bbox) ?? parentBBox;
  switch (geometry.type) {
    case "GeometryCollection":
      for (let i = 0; i < geometry.geometries.length; i++) {
        rewindGeometry(geometry.geometries[i] as Geometry | null, reverse);
      }
      return;
    case "LineString":
      rewindLineString(geometry.coordinates, reverse, effectiveBBox);
      return;
    case "Polygon":
      rewindPolygon(geometry.coordinates, reverse, effectiveBBox);
      return;
    case "MultiLineString":
      for (let i = 0; i < geometry.coordinates.length; i++) {
        rewindLineString(geometry.coordinates[i], reverse, effectiveBBox);
      }
      return;
    case "MultiPolygon":
      for (let i = 0; i < geometry.coordinates.length; i++) {
        rewindPolygon(geometry.coordinates[i], reverse, effectiveBBox);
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
  // outer ring
  if (coords[0].length >= 3 && isRingClockwise(coords[0], bbox) !== reverse) {
    coords[0].reverse();
  }
  // inner rings
  for (let i = 1; i < coords.length; i++) {
    if (coords[i].length >= 3 && isRingClockwise(coords[i], bbox) === reverse) {
      coords[i].reverse();
    }
  }
}

export { rewind };
export default rewind;
