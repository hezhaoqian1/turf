import { Feature, FeatureCollection, Polygon } from "geojson";
import { featureCollection, polygon } from "@turf/helpers";
import { collectionOf } from "@turf/invariant";
import * as polyclip from "polyclip-ts";

const INVALID_GEOM = "All features must contain valid Polygon geometries";
const INVALID_COORDS =
  "Coordinates must contain arrays of at least two finite numbers";
const INVALID_RING_LENGTH =
  "Each LinearRing of a Polygon must have 4 or more Positions.";
const INVALID_RING_CLOSURE = "First and last Position are not equivalent.";
const POLYCLIP_CHUNK_SIZE = 16384;

/**
 * Dissolves a FeatureCollection of {@link Polygon} features, filtered by an optional property name:value.
 * Note that {@link MultiPolygon} features within the collection are not supported
 *
 * @function
 * @param {FeatureCollection<Polygon>} featureCollection input feature collection to be dissolved
 * @param {Object} [options={}] Optional parameters
 * @param {string} [options.propertyName] features with the same `propertyName` value will be dissolved.
 * @returns {FeatureCollection<Polygon>} a FeatureCollection containing the dissolved polygons
 * @example
 * var features = turf.featureCollection([
 *   turf.polygon([[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]], {combine: 'yes'}),
 *   turf.polygon([[[0, -1], [0, 0], [1, 0], [1, -1], [0,-1]]], {combine: 'yes'}),
 *   turf.polygon([[[1,-1],[1, 0], [2, 0], [2, -1], [1, -1]]], {combine: 'no'}),
 * ]);
 *
 * var dissolved = turf.dissolve(features, {propertyName: 'combine'});
 *
 * //addToMap
 * var addToMap = [features, dissolved]
 */
function dissolve(
  fc: FeatureCollection<Polygon>,
  options: {
    propertyName?: string;
  } = {}
): FeatureCollection<Polygon> {
  // Optional parameters
  if (!isRecord(options)) throw new Error("options is invalid");
  const { propertyName } = options;
  if (propertyName !== undefined && typeof propertyName !== "string") {
    throw new Error("propertyName must be a string");
  }

  // Input validation
  if (
    fc &&
    typeof fc === "object" &&
    fc.type === "FeatureCollection" &&
    !Array.isArray(fc.features)
  ) {
    throw new Error("Invalid input to dissolve: features must be an array");
  }
  collectionOf(fc, "Polygon", "dissolve");

  if (fc.features.length === 0) {
    return featureCollection([]);
  }

  // Validate every Polygon geometry before clipping
  const geoms: polyclip.Geom[] = new Array(fc.features.length);
  for (let i = 0; i < fc.features.length; i++) {
    const coords = fc.features[i].geometry.coordinates;
    validatePolygonCoords(coords);
    geoms[i] = coords as polyclip.Geom;
  }

  // Main
  const outFeatures: Feature<Polygon>[] = [];
  if (!propertyName) {
    const dissolved = chunkedPolyclipUnion(geoms);
    for (let i = 0; i < dissolved.length; i++) {
      outFeatures.push(polygon(dissolved[i], {}));
    }
    return featureCollection(outFeatures);
  }

  // Group polygons by the typed value of their own property named propertyName
  const groups = new Map<unknown, polyclip.Geom[]>();
  for (let i = 0; i < fc.features.length; i++) {
    const props: unknown = fc.features[i].properties;
    const rawVal =
      isRecord(props) &&
      Object.prototype.hasOwnProperty.call(props, propertyName)
        ? props[propertyName]
        : undefined;
    const groupKey: unknown = rawVal === undefined ? "undefined" : rawVal;
    let groupGeoms = groups.get(groupKey);
    if (!groupGeoms) {
      groupGeoms = [];
      groups.set(groupKey, groupGeoms);
    }
    groupGeoms.push(geoms[i]);
  }

  // Export each dissolved polygon with an independent properties object
  for (const [groupVal, groupGeoms] of groups) {
    const dissolved = chunkedPolyclipUnion(groupGeoms);
    for (let i = 0; i < dissolved.length; i++) {
      outFeatures.push(
        polygon(dissolved[i], createGroupProperties(propertyName, groupVal))
      );
    }
  }

  return featureCollection(outFeatures);
}

// Balanced chunked reduction avoiding V8 argument-list stack overflow on large inputs
function chunkedPolyclipUnion(
  geoms: polyclip.Geom[]
): ReturnType<typeof polyclip.union> {
  if (geoms.length === 0) return [];
  if (geoms.length <= POLYCLIP_CHUNK_SIZE) {
    return polyclip.union(geoms[0], ...geoms.slice(1));
  }
  const reduced: ReturnType<typeof polyclip.union>[] = [];
  for (let i = 0; i < geoms.length; i += POLYCLIP_CHUNK_SIZE) {
    const end = Math.min(i + POLYCLIP_CHUNK_SIZE, geoms.length);
    const chunkUnion = polyclip.union(geoms[i], ...geoms.slice(i + 1, end));
    if (chunkUnion.length > 0) {
      reduced.push(chunkUnion);
    }
  }
  if (reduced.length === 0) return [];
  if (reduced.length === 1) return reduced[0];
  return chunkedPolyclipUnion(reduced);
}

// Check whether a value is a non-null plain/record object (excluding arrays)
function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

// Create an independent properties object safely supporting every key including "__proto__"
function createGroupProperties(
  propertyName: string,
  value: unknown
): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  Object.defineProperty(props, propertyName, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  return props;
}

// Validate RFC 7946 Polygon rings: non-empty ring array, >=4 positions, finite coords, XY closure
function validatePolygonCoords(coords: unknown): void {
  if (!Array.isArray(coords) || coords.length === 0) {
    throw new Error(INVALID_GEOM);
  }
  for (let r = 0; r < coords.length; r++) {
    const ring: unknown = coords[r];
    if (!Array.isArray(ring)) {
      throw new Error(INVALID_GEOM);
    }
    if (ring.length < 4) {
      throw new Error(INVALID_RING_LENGTH);
    }
    for (let p = 0; p < ring.length; p++) {
      const pos: unknown = ring[p];
      if (!Array.isArray(pos) || pos.length < 2) {
        throw new Error(INVALID_COORDS);
      }
      for (let c = 0; c < pos.length; c++) {
        if (!Number.isFinite(pos[c])) {
          throw new Error(INVALID_COORDS);
        }
      }
    }
    const first: unknown = ring[0];
    const last: unknown = ring[ring.length - 1];
    if (
      !Array.isArray(first) ||
      !Array.isArray(last) ||
      first[0] !== last[0] ||
      first[1] !== last[1]
    ) {
      throw new Error(INVALID_RING_CLOSURE);
    }
  }
}

export { dissolve };
export default dissolve;
