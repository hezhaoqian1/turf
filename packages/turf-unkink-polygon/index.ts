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

type ValidateFrame =
  | { kind: "enter"; geom: unknown; allowNull: boolean }
  | { kind: "exit"; gc: object };

type VisitFrame =
  { kind: "enter"; geom: Geometry | null } | { kind: "exit"; gc: object };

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

function validateLeafGeometry(geom: Record<string, unknown>): void {
  switch (geom.type) {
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

function validateGeometry(
  rootGeom: unknown,
  allowNull: boolean,
  validatedGCs: Set<object>
): void {
  if (rootGeom === null) {
    if (allowNull) return;
    throw new Error("Invalid GeoJSON geometry");
  }
  if (!isRecord(rootGeom)) {
    throw new Error("Invalid GeoJSON geometry");
  }
  if (rootGeom.type !== "GeometryCollection") {
    validateLeafGeometry(rootGeom);
    return;
  }
  if (validatedGCs.has(rootGeom)) return;

  const ancestors = new Set<object>();
  const stack: ValidateFrame[] = [
    { kind: "enter", geom: rootGeom, allowNull: false },
  ];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    if (frame.kind === "exit") {
      ancestors.delete(frame.gc);
      validatedGCs.add(frame.gc);
      continue;
    }

    const geom = frame.geom;
    if (geom === null) {
      if (frame.allowNull) continue;
      throw new Error("Invalid GeoJSON geometry");
    }
    if (!isRecord(geom)) {
      throw new Error("Invalid GeoJSON geometry");
    }
    if (geom.type === "GeometryCollection") {
      if (ancestors.has(geom)) {
        throw new Error("Circular reference detected in GeometryCollection");
      }
      if (validatedGCs.has(geom)) {
        continue;
      }
      const geometries = geom.geometries;
      if (!Array.isArray(geometries)) {
        throw new Error(
          "Invalid GeometryCollection: geometries must be an array"
        );
      }
      ancestors.add(geom);
      stack.push({ kind: "exit", gc: geom });
      for (let i = geometries.length - 1; i >= 0; i--) {
        stack.push({ kind: "enter", geom: geometries[i], allowNull: false });
      }
      continue;
    }
    validateLeafGeometry(geom);
  }
}

function validateGeoJSON(geojson: unknown): void {
  if (geojson === null || geojson === undefined) {
    throw new Error("geojson is required");
  }
  if (!isRecord(geojson)) {
    throw new Error("geojson must be a GeoJSON object");
  }
  const validatedGCs = new Set<object>();
  if (geojson.type === "FeatureCollection") {
    if (!Array.isArray(geojson.features)) {
      throw new Error("Invalid FeatureCollection: features must be an array");
    }
    for (let i = 0; i < geojson.features.length; i++) {
      const feat = geojson.features[i];
      if (!isRecord(feat) || feat.type !== "Feature") {
        throw new Error("Invalid FeatureCollection: invalid Feature element");
      }
      validateGeometry(feat.geometry, true, validatedGCs);
    }
    return;
  }
  if (geojson.type === "Feature") {
    validateGeometry(geojson.geometry, true, validatedGCs);
    return;
  }
  validateGeometry(geojson, false, validatedGCs);
}

function visitGeometry(
  rootGeom: Geometry | null,
  props: GeoJsonProperties,
  callback: (polyGeom: Polygon, props: GeoJsonProperties) => void
): void {
  if (rootGeom === null) return;
  if (rootGeom.type === "Polygon") {
    callback(rootGeom, props);
    return;
  }
  if (rootGeom.type === "MultiPolygon") {
    for (let i = 0; i < rootGeom.coordinates.length; i++) {
      callback(
        { type: "Polygon", coordinates: rootGeom.coordinates[i] },
        props
      );
    }
    return;
  }
  if (rootGeom.type !== "GeometryCollection") {
    return;
  }

  const ancestors = new Set<object>();
  const stack: VisitFrame[] = [{ kind: "enter", geom: rootGeom }];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    if (frame.kind === "exit") {
      ancestors.delete(frame.gc);
      continue;
    }

    const geom = frame.geom;
    if (geom === null) continue;
    if (geom.type === "GeometryCollection") {
      if (ancestors.has(geom)) {
        throw new Error("Circular reference detected in GeometryCollection");
      }
      ancestors.add(geom);
      stack.push({ kind: "exit", gc: geom });
      for (let i = geom.geometries.length - 1; i >= 0; i--) {
        stack.push({ kind: "enter", geom: geom.geometries[i] });
      }
      continue;
    }
    if (geom.type === "Polygon") {
      callback(geom, props);
      continue;
    }
    if (geom.type === "MultiPolygon") {
      for (let i = 0; i < geom.coordinates.length; i++) {
        callback({ type: "Polygon", coordinates: geom.coordinates[i] }, props);
      }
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
