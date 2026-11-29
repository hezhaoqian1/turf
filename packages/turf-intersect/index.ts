import {
  Feature,
  GeoJsonProperties,
  MultiPolygon,
  Polygon,
  FeatureCollection,
} from "geojson";
import { multiPolygon, polygon } from "@turf/helpers";
import { geomEach } from "@turf/meta";
import * as polyclip from "polyclip-ts";

const INVALID_GEOM =
  "All features must contain valid Polygon or MultiPolygon geometries";
const INVALID_COORDS =
  "Coordinates must contain arrays of at least two finite numbers";
const INVALID_RING_LENGTH =
  "Each LinearRing of a Polygon must have 4 or more Positions.";
const INVALID_RING_CLOSURE = "First and last Position are not equivalent.";

/**
 * Takes {@link Polygon|polygon} or {@link MultiPolygon|multi-polygon} geometries and
 * finds their polygonal intersection. If they don't intersect, returns null.
 *
 * @function
 * @param {FeatureCollection<Polygon | MultiPolygon>} features the features to intersect
 * @param {Object} [options={}] Optional Parameters
 * @param {Object} [options.properties={}] Translate GeoJSON Properties to Feature
 * @returns {Feature|null} returns a feature representing the area they share (either a {@link Polygon} or
 * {@link MultiPolygon}). If they do not share any area, returns `null`.
 * @example
 * var poly1 = turf.polygon([[
 *   [-122.801742, 45.48565],
 *   [-122.801742, 45.60491],
 *   [-122.584762, 45.60491],
 *   [-122.584762, 45.48565],
 *   [-122.801742, 45.48565]
 * ]]);
 *
 * var poly2 = turf.polygon([[
 *   [-122.520217, 45.535693],
 *   [-122.64038, 45.553967],
 *   [-122.720031, 45.526554],
 *   [-122.669906, 45.507309],
 *   [-122.723464, 45.446643],
 *   [-122.532577, 45.408574],
 *   [-122.487258, 45.477466],
 *   [-122.520217, 45.535693]
 * ]]);
 *
 * var intersection = turf.intersect(turf.featureCollection([poly1, poly2]));
 *
 * //addToMap
 * var addToMap = [poly1, poly2, intersection];
 */
function intersect<P extends GeoJsonProperties = GeoJsonProperties>(
  features: FeatureCollection<Polygon | MultiPolygon>,
  options: {
    properties?: P;
  } = {}
): Feature<Polygon | MultiPolygon, P> | null {
  validateInput(features);
  if (!isRecord(options)) {
    throw new Error("options must be an object");
  }
  const geoms: polyclip.Geom[] = [];

  geomEach(features, (geom) => {
    if (!geom || (geom.type !== "Polygon" && geom.type !== "MultiPolygon")) {
      throw new Error(INVALID_GEOM);
    }
    validateCoords(geom.coordinates, geom.type);
    geoms.push(geom.coordinates as polyclip.Geom);
  });

  if (geoms.length < 2) {
    throw new Error("Must specify at least 2 geometries");
  }
  const intersection = polyclip.intersection(geoms[0], ...geoms.slice(1));
  if (intersection.length === 0) return null;
  if (intersection.length === 1)
    return polygon(intersection[0], options.properties);
  return multiPolygon(intersection, options.properties);
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function validateGeomContainer(geom: unknown): void {
  if (!isRecord(geom)) throw new Error(INVALID_GEOM);
  if (geom.type !== "GeometryCollection") return;
  if (!Array.isArray(geom.geometries)) {
    throw new Error("Invalid GeometryCollection: geometries must be an array");
  }
  for (let i = 0; i < geom.geometries.length; i++) {
    validateGeomContainer(geom.geometries[i]);
  }
}

function validateInput(features: unknown): void {
  if (!features) throw new Error("features is required");
  if (!isRecord(features)) throw new Error("features must be a GeoJSON object");
  if (features.type !== "FeatureCollection") {
    validateGeomContainer(
      features.type === "Feature" ? features.geometry : features
    );
    return;
  }
  if (!Array.isArray(features.features)) {
    throw new Error("Invalid FeatureCollection: features must be an array");
  }
  for (let i = 0; i < features.features.length; i++) {
    const feat = features.features[i];
    if (!isRecord(feat) || feat.type !== "Feature") {
      throw new Error("Invalid FeatureCollection: invalid Feature element");
    }
    validateGeomContainer(feat.geometry);
  }
}

// Validate coordinate nesting, finite positions, and LinearRings (Polygon also accepts 4D for issue 2705)
function validateCoords(
  coords: unknown,
  geomType: "Polygon" | "MultiPolygon"
): void {
  if (!Array.isArray(coords)) throw new Error(INVALID_GEOM);
  if (coords.length === 0) return;
  const inner = Array.isArray(coords[0]) ? coords[0][0] : undefined;
  if (!Array.isArray(inner) || inner.length === 0) {
    throw new Error(INVALID_GEOM);
  }
  if (geomType === "MultiPolygon") {
    if (!Array.isArray(inner[0])) throw new Error(INVALID_GEOM);
    return validateCoordsDepth(coords, 3);
  }
  return validateCoordsDepth(coords, Array.isArray(inner[0]) ? 3 : 2);
}

function validateCoordsDepth(coords: unknown, depth: number): void {
  if (!Array.isArray(coords) || coords.length === 0) {
    throw new Error(depth === 0 ? INVALID_COORDS : INVALID_GEOM);
  }
  if (depth === 0) {
    if (coords.length < 2) throw new Error(INVALID_COORDS);
    for (let i = 0; i < coords.length; i++) {
      if (!Number.isFinite(coords[i])) throw new Error(INVALID_COORDS);
    }
    return;
  }
  for (let i = 0; i < coords.length; i++) {
    validateCoordsDepth(coords[i], depth - 1);
  }
  if (depth === 1) {
    if (coords.length < 4) {
      throw new Error(INVALID_RING_LENGTH);
    }
    const first = coords[0];
    const last = coords[coords.length - 1];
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

export { intersect };
export default intersect;
