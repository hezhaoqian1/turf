import { featureCollection, lineString, multiLineString } from "@turf/helpers";
import {
  Feature,
  FeatureCollection,
  LineString,
  MultiLineString,
  MultiPolygon,
  Polygon,
  Position,
  GeoJsonProperties,
} from "geojson";
import { getGeom } from "@turf/invariant";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateOptions(options: unknown): Record<string, unknown> {
  if (!isRecord(options)) {
    throw new Error("options is invalid");
  }
  return options;
}

function validatePropertiesValue(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    throw new Error("properties must be an object or null");
  }
  return { ...value };
}

function resolveProperties(
  source: Record<string, unknown>,
  options: Record<string, unknown>
): Record<string, unknown> {
  const optProps = options.properties;
  if (optProps !== undefined) {
    return validatePropertiesValue(optProps);
  }
  if (source.type === "Feature") {
    return validatePropertiesValue(source.properties);
  }
  return {};
}

function extractGeom(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) {
    throw new Error("invalid poly");
  }
  const geom: unknown = getGeom(
    input as unknown as Feature<Polygon | MultiPolygon> | Polygon | MultiPolygon
  );
  if (!isRecord(geom)) {
    throw new Error("invalid poly");
  }
  return geom;
}

function validateAndClonePosition(pos: unknown): Position {
  if (!Array.isArray(pos) || pos.length < 2) {
    throw new Error("coordinates must contain finite numbers");
  }
  const cloned = new Array<number>(pos.length);
  for (let k = 0; k < pos.length; k++) {
    const val = pos[k];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new Error("coordinates must contain finite numbers");
    }
    cloned[k] = val;
  }
  return cloned;
}

function validateAndCloneRing(ring: unknown): Position[] {
  if (!Array.isArray(ring) || ring.length < 4) {
    throw new Error(
      "Each LinearRing of a Polygon must have 4 or more Positions."
    );
  }
  const cloned = new Array<Position>(ring.length);
  for (let i = 0; i < ring.length; i++) {
    cloned[i] = validateAndClonePosition(ring[i]);
  }
  const first = cloned[0];
  const last = cloned[cloned.length - 1];
  if (first.length !== last.length) {
    throw new Error("First and last Position are not equivalent.");
  }
  for (let k = 0; k < first.length; k++) {
    if (first[k] !== last[k]) {
      throw new Error("First and last Position are not equivalent.");
    }
  }
  return cloned;
}

function validateAndClonePolygonCoords(coords: unknown): Position[][] {
  if (!Array.isArray(coords) || coords.length === 0) {
    throw new Error("polygon must have at least one ring");
  }
  const cloned = new Array<Position[]>(coords.length);
  for (let i = 0; i < coords.length; i++) {
    cloned[i] = validateAndCloneRing(coords[i]);
  }
  return cloned;
}

/**
 * Converts a {@link Polygon} to {@link LineString|(Multi)LineString} or {@link MultiPolygon} to a
 * {@link FeatureCollection} of {@link LineString|(Multi)LineString}.
 *
 * @function
 * @param {Feature<Polygon|MultiPolygon>} poly Feature to convert
 * @param {Object} [options={}] Optional parameters
 * @param {Object} [options.properties={}] translates GeoJSON properties to Feature
 * @returns {FeatureCollection|Feature<LineString|MultiLinestring>} converted (Multi)Polygon to (Multi)LineString
 * @example
 * var poly = turf.polygon([[[125, -30], [145, -30], [145, -20], [125, -20], [125, -30]]]);
 *
 * var line = turf.polygonToLine(poly);
 *
 * //addToMap
 * var addToMap = [line];
 */
function polygonToLine<
  G extends Polygon | MultiPolygon,
  P extends GeoJsonProperties = GeoJsonProperties,
>(
  poly: Feature<G, P> | G,
  options: { properties?: GeoJsonProperties } = {}
):
  | Feature<LineString | MultiLineString, P>
  | FeatureCollection<LineString | MultiLineString, P> {
  const opts = validateOptions(options);
  const geom = extractGeom(poly);
  if (geom.type !== "Polygon" && geom.type !== "MultiPolygon") {
    throw new Error("invalid poly");
  }
  const properties = resolveProperties(
    poly as unknown as Record<string, unknown>,
    opts
  );
  if (geom.type === "Polygon") {
    return singlePolygonToLine<Polygon, P>(geom as unknown as Polygon, {
      properties,
    });
  }
  return multiPolygonToLine<MultiPolygon, P>(geom as unknown as MultiPolygon, {
    properties,
  });
}

/**
 * @private
 */
function singlePolygonToLine<
  G extends Polygon,
  P extends GeoJsonProperties = GeoJsonProperties,
>(
  poly: Feature<G, P> | G,
  options: { properties?: GeoJsonProperties } = {}
): Feature<LineString | MultiLineString, P> {
  const opts = validateOptions(options);
  const geom = extractGeom(poly);
  if (geom.type !== "Polygon") {
    throw new Error("invalid poly");
  }
  const properties = resolveProperties(
    poly as unknown as Record<string, unknown>,
    opts
  );
  return coordsToLine<P>(
    geom.coordinates as Position[][],
    properties as unknown as P
  );
}

/**
 * @private
 */
function multiPolygonToLine<
  G extends MultiPolygon,
  P extends GeoJsonProperties = GeoJsonProperties,
>(
  multiPoly: Feature<G, P> | G,
  options: { properties?: GeoJsonProperties } = {}
): FeatureCollection<LineString | MultiLineString, P> {
  const opts = validateOptions(options);
  const geom = extractGeom(multiPoly);
  if (geom.type !== "MultiPolygon") {
    throw new Error("invalid poly");
  }
  const properties = resolveProperties(
    multiPoly as unknown as Record<string, unknown>,
    opts
  );
  const coords = geom.coordinates;
  if (!Array.isArray(coords)) {
    throw new Error("coordinates must be an array");
  }
  const lines = new Array<Feature<LineString | MultiLineString, P>>(
    coords.length
  );
  for (let i = 0; i < coords.length; i++) {
    lines[i] = coordsToLine<P>(
      coords[i] as Position[][],
      properties as unknown as P
    );
  }
  return featureCollection(lines);
}

/**
 * @private
 */
function coordsToLine<P extends GeoJsonProperties = GeoJsonProperties>(
  coords: Position[][],
  properties?: P
): Feature<LineString | MultiLineString, P> {
  const clonedCoords = validateAndClonePolygonCoords(coords);
  const clonedProps = validatePropertiesValue(properties) as unknown as P;
  if (clonedCoords.length > 1) {
    return multiLineString(clonedCoords, clonedProps);
  }
  return lineString(clonedCoords[0], clonedProps);
}

export { polygonToLine, coordsToLine, multiPolygonToLine, singlePolygonToLine };
export default polygonToLine;
