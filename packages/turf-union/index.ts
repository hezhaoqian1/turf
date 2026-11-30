import * as polyclip from "polyclip-ts";
import { multiPolygon, polygon } from "@turf/helpers";
import { geomEach } from "@turf/meta";
import {
  FeatureCollection,
  Feature,
  Polygon,
  MultiPolygon,
  GeoJsonProperties,
} from "geojson";

const INVALID_GEOM =
  "All features must contain valid Polygon or MultiPolygon geometries";
const INVALID_COORDS =
  "Coordinates must contain arrays of at least two finite numbers";
const INVALID_RING_LENGTH =
  "Each LinearRing of a Polygon must have 4 or more Positions.";
const INVALID_RING_CLOSURE = "First and last Position are not equivalent.";
const POLYCLIP_CHUNK_SIZE = 16384;

/**
 * Takes a collection of input polygons and returns a combined polygon. If the
 * input polygons are not contiguous, this function returns a multi-polygon
 * feature.
 *
 * @function
 * @param {FeatureCollection<Polygon|MultiPolygon>} features input polygon features
 * @param {Object} [options={}] Optional Parameters
 * @param {GeoJsonProperties} [options.properties={}] properties to assign to output feature
 * @returns {Feature<(Polygon|MultiPolygon)>|null} a combined polygon or multi-polygon feature, or null if there were no input polygons to combine
 * @example
 *
 * const poly1 = turf.polygon(
 *   [
 *     [
 *       [-82.574787, 35.594087],
 *       [-82.574787, 35.615581],
 *       [-82.545261, 35.615581],
 *       [-82.545261, 35.594087],
 *       [-82.574787, 35.594087],
 *     ],
 *   ],
 *   { fill: "#0f0" }
 * );
 *
 * const poly2 = turf.polygon(
 *   [
 *     [
 *       [-82.560024, 35.585153],
 *       [-82.560024, 35.602602],
 *       [-82.52964, 35.602602],
 *       [-82.52964, 35.585153],
 *       [-82.560024, 35.585153],
 *     ],
 *   ],
 * );
 *
 * const union = turf.union(turf.featureCollection([poly1, poly2]));
 *
 * //addToMap
 * const addToMap = { poly1, poly2, union };
 *
 * poly1.properties.fill = "#0f0";
 * poly2.properties.fill = "#00f";
 * union.properties.stroke = "red";
 * union.properties["stroke-width"] = 4;
 * union.properties.fill = "transparent";
 */
function union<P extends GeoJsonProperties = GeoJsonProperties>(
  features: FeatureCollection<Polygon | MultiPolygon>,
  options: { properties?: P } = {}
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
    throw new Error("Must have at least 2 geometries");
  }

  const unioned = unionGeoms(geoms);
  if (unioned.length === 0) return null;
  const properties = isRecord(options.properties)
    ? ({ ...options.properties } as P)
    : options.properties;
  if (unioned.length === 1) return polygon(unioned[0], properties);
  else return multiPolygon(unioned, properties);
}

function unionGeoms(geoms: polyclip.Geom[]): ReturnType<typeof polyclip.union> {
  if (geoms.length <= POLYCLIP_CHUNK_SIZE) {
    return polyclip.union(geoms[0], ...geoms.slice(1));
  }
  const reduced: polyclip.Geom[] = [];
  for (let i = 0; i < geoms.length; i += POLYCLIP_CHUNK_SIZE) {
    const end = Math.min(i + POLYCLIP_CHUNK_SIZE, geoms.length);
    reduced.push(polyclip.union(geoms[i], ...geoms.slice(i + 1, end)));
  }
  return unionGeoms(reduced);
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

export { union };
export default union;
