import {
  Polygon,
  MultiPolygon,
  Feature,
  FeatureCollection,
  Geometry,
  GeoJsonProperties,
} from "geojson";
import { featureEach } from "@turf/meta";
import { polygon, featureCollection } from "@turf/helpers";
import { simplepolygon } from "./lib/simplepolygon.js";

/**
 * Takes a kinked polygon and returns a feature collection of polygons that have
 * no kinks.
 *
 * Uses [simplepolygon](https://github.com/mclaeysb/simplepolygon) internally.
 *
 * @function
 * @param {FeatureCollection<Polygon|MultiPolygon>|Feature<Polygon|MultiPolygon>|Polygon|MultiPolygon} geojson polygons to unkink
 * @returns {FeatureCollection<Polygon>} Unkinked polygons
 * @example
 * const poly = turf.polygon([[[0, 0], [2, 0], [0, 2], [2, 2], [0, 0]]]);
 *
 * const result = turf.unkinkPolygon(poly);
 *
 * //addToMap
 * const addToMap = [poly, result]
 */
function unkinkPolygon<T extends Polygon | MultiPolygon>(
  geojson: Feature<T> | FeatureCollection<T> | T
): FeatureCollection<Polygon> {
  validateGeoJSON(geojson);
  const features: Feature<Polygon>[] = [];

  visitPolygons(geojson, function (polyGeom, props) {
    const polyFeature: Feature<Polygon> = {
      type: "Feature",
      properties: {},
      geometry: polyGeom,
    };
    featureEach(simplepolygon(polyFeature), function (poly) {
      const clonedProps = isRecord(props) ? { ...props } : props;
      features.push(polygon(poly.geometry.coordinates, clonedProps));
    });
  });

  return featureCollection(features);
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function validateGeometry(geom: unknown, allowNull: boolean): void {
  if (geom === null) {
    if (allowNull) return;
    throw new Error("Invalid GeoJSON geometry");
  }
  if (!isRecord(geom)) {
    throw new Error("Invalid GeoJSON geometry");
  }
  switch (geom.type) {
    case "GeometryCollection": {
      if (!Array.isArray(geom.geometries)) {
        throw new Error(
          "Invalid GeometryCollection: geometries must be an array"
        );
      }
      for (let i = 0; i < geom.geometries.length; i++) {
        validateGeometry(geom.geometries[i], false);
      }
      return;
    }
    case "Polygon": {
      if (!Array.isArray(geom.coordinates)) {
        throw new Error("Invalid Polygon: coordinates must be an array");
      }
      return;
    }
    case "MultiPolygon": {
      if (!Array.isArray(geom.coordinates)) {
        throw new Error("Invalid MultiPolygon: coordinates must be an array");
      }
      for (let i = 0; i < geom.coordinates.length; i++) {
        if (!Array.isArray(geom.coordinates[i])) {
          throw new Error(
            "Invalid MultiPolygon: each polygon must be an array of rings"
          );
        }
      }
      return;
    }
    case "Point":
    case "MultiPoint":
    case "LineString":
    case "MultiLineString": {
      if (!Array.isArray(geom.coordinates)) {
        throw new Error(
          "Invalid GeoJSON geometry: coordinates must be an array"
        );
      }
      return;
    }
    default:
      throw new Error("Unknown Geometry Type");
  }
}

function validateGeoJSON(geojson: unknown): void {
  if (geojson === null || geojson === undefined) {
    throw new Error("geojson is required");
  }
  if (!isRecord(geojson)) {
    throw new Error("geojson must be a GeoJSON object");
  }
  if (geojson.type === "FeatureCollection") {
    if (!Array.isArray(geojson.features)) {
      throw new Error("Invalid FeatureCollection: features must be an array");
    }
    for (let i = 0; i < geojson.features.length; i++) {
      const feat = geojson.features[i];
      if (!isRecord(feat) || feat.type !== "Feature") {
        throw new Error("Invalid FeatureCollection: invalid Feature element");
      }
      validateGeometry(feat.geometry, true);
    }
    return;
  }
  if (geojson.type === "Feature") {
    validateGeometry(geojson.geometry, true);
    return;
  }
  validateGeometry(geojson, false);
}

function visitGeometry(
  geom: Geometry | null,
  props: GeoJsonProperties,
  callback: (polyGeom: Polygon, props: GeoJsonProperties) => void
): void {
  if (geom === null) return;
  if (geom.type === "GeometryCollection") {
    for (let i = 0; i < geom.geometries.length; i++) {
      visitGeometry(geom.geometries[i], props, callback);
    }
    return;
  }
  if (geom.type === "Polygon") {
    callback(geom, props);
    return;
  }
  if (geom.type === "MultiPolygon") {
    for (let i = 0; i < geom.coordinates.length; i++) {
      callback({ type: "Polygon", coordinates: geom.coordinates[i] }, props);
    }
  }
}

function visitPolygons(
  geojson: Feature<Geometry> | FeatureCollection<Geometry> | Geometry,
  callback: (polyGeom: Polygon, props: GeoJsonProperties) => void
): void {
  if (geojson.type === "FeatureCollection") {
    for (let i = 0; i < geojson.features.length; i++) {
      const feat = geojson.features[i];
      visitGeometry(feat.geometry, feat.properties, callback);
    }
    return;
  }
  if (geojson.type === "Feature") {
    visitGeometry(geojson.geometry, geojson.properties, callback);
    return;
  }
  visitGeometry(geojson, {}, callback);
}

export { unkinkPolygon };
export default unkinkPolygon;
