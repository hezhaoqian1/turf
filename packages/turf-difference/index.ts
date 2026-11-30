import { Polygon, MultiPolygon, Feature, FeatureCollection } from "geojson";
import * as polyclip from "polyclip-ts";
import { polygon, multiPolygon } from "@turf/helpers";
import { geomEach } from "@turf/meta";

const INVALID_GEOM =
  "All features must contain valid Polygon or MultiPolygon geometries";
const INVALID_COORDS =
  "Coordinates must contain arrays of at least two finite numbers";
const INVALID_RING_LENGTH =
  "Each LinearRing of a Polygon must have 4 or more Positions.";
const INVALID_RING_CLOSURE = "First and last Position are not equivalent.";
const POLYCLIP_CHUNK_SIZE = 16384;

/**
 * Finds the difference between multiple {@link Polygon|polygons} by clipping the subsequent polygon from the first.
 *
 * @function
 * @param {FeatureCollection<Polygon|MultiPolygon>} features input Polygon features
 * @returns {Feature<Polygon|MultiPolygon>|null} a Polygon or MultiPolygon feature showing the area of `polygon1` excluding the area of `polygon2` (if empty returns `null`)
 * @example
 * var polygon1 = turf.polygon([[
 *   [128, -26],
 *   [141, -26],
 *   [141, -21],
 *   [128, -21],
 *   [128, -26]
 * ]], {
 *   "fill": "#F00",
 *   "fill-opacity": 0.1
 * });
 * var polygon2 = turf.polygon([[
 *   [126, -28],
 *   [140, -28],
 *   [140, -20],
 *   [126, -20],
 *   [126, -28]
 * ]], {
 *   "fill": "#00F",
 *   "fill-opacity": 0.1
 * });
 *
 * var difference = turf.difference(turf.featureCollection([polygon1, polygon2]));
 *
 * //addToMap
 * var addToMap = [polygon1, polygon2, difference];
 */
function difference(
  features: FeatureCollection<Polygon | MultiPolygon>
): Feature<Polygon | MultiPolygon> | null {
  validateInput(features);
  const geoms: Array<polyclip.Geom> = [];
  let firstProps: unknown;

  geomEach(features, (geom, _featureIndex, featureProperties) => {
    if (!geom || (geom.type !== "Polygon" && geom.type !== "MultiPolygon")) {
      throw new Error(INVALID_GEOM);
    }
    validateCoords(geom.coordinates, geom.type);
    if (geoms.length === 0) {
      firstProps = featureProperties;
    }
    geoms.push(geom.coordinates as polyclip.Geom);
  });

  if (geoms.length < 2) {
    throw new Error("Must have at least two features");
  }

  const properties = isRecord(firstProps) ? { ...firstProps } : {};

  const differenced = differenceGeoms(geoms);
  if (differenced.length === 0) return null;
  if (differenced.length === 1) return polygon(differenced[0], properties);
  return multiPolygon(differenced, properties);
}

function differenceGeoms(
  geoms: Array<polyclip.Geom>
): ReturnType<typeof polyclip.difference> {
  if (geoms.length <= POLYCLIP_CHUNK_SIZE) {
    return polyclip.difference(geoms[0], ...geoms.slice(1));
  }
  let acc = polyclip.difference(
    geoms[0],
    ...geoms.slice(1, POLYCLIP_CHUNK_SIZE)
  );
  for (
    let i = POLYCLIP_CHUNK_SIZE;
    i < geoms.length && acc.length > 0;
    i += POLYCLIP_CHUNK_SIZE
  ) {
    acc = polyclip.difference(acc, ...geoms.slice(i, i + POLYCLIP_CHUNK_SIZE));
  }
  return acc;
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

export { difference };
export default difference;
