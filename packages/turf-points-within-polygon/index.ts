import type {
  BBox,
  Feature,
  FeatureCollection,
  Polygon,
  MultiPolygon,
  MultiPoint,
  Point,
  GeoJsonProperties,
  Position,
} from "geojson";
import { booleanPointInPolygon as pointInPolygon } from "@turf/boolean-point-in-polygon";
import { featureCollection, multiPoint } from "@turf/helpers";
import { featureEach } from "@turf/meta";

type PolygonTarget = Polygon | MultiPolygon | Feature<Polygon | MultiPolygon>;

function isFinitePosition(pos: unknown): pos is Position {
  return (
    Array.isArray(pos) &&
    pos.length >= 2 &&
    typeof pos[0] === "number" &&
    typeof pos[1] === "number" &&
    Number.isFinite(pos[0]) &&
    Number.isFinite(pos[1])
  );
}

function isValidBBox(bbox: unknown): bbox is BBox {
  if (!Array.isArray(bbox)) {
    return false;
  }
  const len = bbox.length;
  if (len !== 4 && len !== 6) {
    return false;
  }
  const minX: unknown = bbox[0];
  const minY: unknown = bbox[1];
  const maxX: unknown = len === 6 ? bbox[3] : bbox[2];
  const maxY: unknown = len === 6 ? bbox[4] : bbox[3];
  if (
    typeof minX !== "number" ||
    typeof minY !== "number" ||
    typeof maxX !== "number" ||
    typeof maxY !== "number" ||
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY) ||
    minY > maxY
  ) {
    return false;
  }
  if (minX > maxX && (Math.abs(minX) > 180 || Math.abs(maxX) > 180)) {
    return false;
  }
  return true;
}

function isValidAmBBox(bbox: unknown): bbox is BBox {
  if (!isValidBBox(bbox)) {
    return false;
  }
  const maxX = bbox.length === 6 ? bbox[3] : bbox[2];
  return bbox[0] > maxX;
}

function collectPolygonGeometry(
  geom: unknown,
  inheritedBBox: BBox | undefined,
  sourceFeature: Feature<Polygon | MultiPolygon> | undefined,
  targets: PolygonTarget[]
): void {
  if (geom === null || geom === undefined) {
    return;
  }
  if (typeof geom !== "object") {
    throw new Error("polygon must be a Polygon or MultiPolygon");
  }
  const candidate = geom as {
    type?: unknown;
    bbox?: unknown;
    geometries?: unknown;
  };
  if (candidate.type === "Polygon" || candidate.type === "MultiPolygon") {
    const polyGeom = geom as Polygon | MultiPolygon;
    if (isValidBBox(polyGeom.bbox)) {
      targets.push(polyGeom);
    } else if (inheritedBBox !== undefined) {
      if (sourceFeature !== undefined && sourceFeature.bbox === inheritedBBox) {
        targets.push(sourceFeature);
      } else {
        targets.push({
          type: "Feature",
          properties: null,
          geometry: polyGeom,
          bbox: inheritedBBox,
        });
      }
    } else {
      targets.push(polyGeom);
    }
    return;
  }
  if (candidate.type === "GeometryCollection") {
    const gcBBox = isValidBBox(candidate.bbox) ? candidate.bbox : inheritedBBox;
    if (Array.isArray(candidate.geometries)) {
      for (let i = 0; i < candidate.geometries.length; i++) {
        collectPolygonGeometry(
          candidate.geometries[i],
          gcBBox,
          undefined,
          targets
        );
      }
    }
    return;
  }
  throw new Error("polygon must be a Polygon or MultiPolygon");
}

function extractPolygonTargets(polygons: unknown): PolygonTarget[] {
  if (!polygons || typeof polygons !== "object") {
    throw new Error("polygons is required");
  }
  const targets: PolygonTarget[] = [];
  const root = polygons as {
    type?: unknown;
    bbox?: unknown;
    features?: unknown;
    geometry?: unknown;
  };
  if (root.type === "FeatureCollection") {
    if (!Array.isArray(root.features)) {
      throw new Error(
        "polygons must be a Polygon, MultiPolygon, Feature, GeometryCollection, or FeatureCollection"
      );
    }
    const fcBBox = isValidAmBBox(root.bbox) ? root.bbox : undefined;
    for (let i = 0; i < root.features.length; i++) {
      const feat: unknown = root.features[i];
      if (feat === null || feat === undefined) {
        continue;
      }
      if (typeof feat !== "object") {
        throw new Error("polygon must be a Polygon or MultiPolygon");
      }
      const f = feat as {
        type?: unknown;
        bbox?: unknown;
        geometry?: unknown;
      };
      if (f.type !== "Feature") {
        throw new Error("polygon must be a Polygon or MultiPolygon");
      }
      if (f.geometry === null || f.geometry === undefined) {
        continue;
      }
      const featBBox = isValidBBox(f.bbox) ? f.bbox : fcBBox;
      const geomType =
        typeof f.geometry === "object"
          ? (f.geometry as { type?: unknown }).type
          : undefined;
      const sourceFeat =
        geomType === "Polygon" || geomType === "MultiPolygon"
          ? (feat as Feature<Polygon | MultiPolygon>)
          : undefined;
      collectPolygonGeometry(f.geometry, featBBox, sourceFeat, targets);
    }
    return targets;
  }
  if (root.type === "Feature") {
    if (root.geometry === null || root.geometry === undefined) {
      return targets;
    }
    const featBBox = isValidBBox(root.bbox) ? root.bbox : undefined;
    const geomType =
      typeof root.geometry === "object"
        ? (root.geometry as { type?: unknown }).type
        : undefined;
    const sourceFeat =
      geomType === "Polygon" || geomType === "MultiPolygon"
        ? (polygons as Feature<Polygon | MultiPolygon>)
        : undefined;
    collectPolygonGeometry(root.geometry, featBBox, sourceFeat, targets);
    return targets;
  }
  collectPolygonGeometry(polygons, undefined, undefined, targets);
  return targets;
}

/**
 * Finds {@link Points} or {@link MultiPoint} coordinate positions that fall within {@link (Multi)Polygon(s)}.
 *
 * @function
 * @param {Feature|FeatureCollection<Point|MultiPoint>} points Point(s) or MultiPoint(s) as input search
 * @param {FeatureCollection|Geometry|Feature<Polygon|MultiPolygon>} polygons (Multi)Polygon(s) to check if points are within
 * @returns {FeatureCollection<Point|MultiPoint>} Point(s) or MultiPoint(s) with positions that land within at least one polygon.  The geometry type will match what was passsed in
 * @example
 * var points = turf.points([
 *     [-46.6318, -23.5523],
 *     [-46.6246, -23.5325],
 *     [-46.6062, -23.5513],
 *     [-46.663, -23.554],
 *     [-46.643, -23.557]
 * ]);
 *
 * var searchWithin = turf.polygon([[
 *     [-46.653,-23.543],
 *     [-46.634,-23.5346],
 *     [-46.613,-23.543],
 *     [-46.614,-23.559],
 *     [-46.631,-23.567],
 *     [-46.653,-23.560],
 *     [-46.653,-23.543]
 * ]]);
 *
 * var ptsWithin = turf.pointsWithinPolygon(points, searchWithin);
 *
 * //addToMap
 * var addToMap = [points, searchWithin, ptsWithin]
 * turf.featureEach(ptsWithin, function (currentFeature) {
 *   currentFeature.properties['marker-size'] = 'large';
 *   currentFeature.properties['marker-color'] = '#000';
 * });
 */
function pointsWithinPolygon<
  G extends Polygon | MultiPolygon,
  P extends GeoJsonProperties,
>(
  points:
    Feature<Point | MultiPoint, P> | FeatureCollection<Point | MultiPoint, P>,
  polygons: Feature<G> | FeatureCollection<G> | G
): FeatureCollection<Point | MultiPoint, P> {
  if (!points || typeof points !== "object") {
    throw new Error("points is required");
  }
  if (!polygons || typeof polygons !== "object") {
    throw new Error("polygons is required");
  }
  if (
    points.type !== "Feature" &&
    (points.type !== "FeatureCollection" || !Array.isArray(points.features))
  ) {
    throw new Error("points must be a Feature or FeatureCollection");
  }

  const polygonTargets = extractPolygonTargets(polygons);
  const results: Feature<Point | MultiPoint, P>[] = [];
  featureEach(points, function (point) {
    if (
      !point ||
      typeof point !== "object" ||
      point.geometry === null ||
      point.geometry === undefined
    ) {
      return;
    }
    const geom = point.geometry;
    if (typeof geom !== "object") {
      throw new Error("Input geometry must be a Point or MultiPoint");
    }
    if (geom.type === "Point") {
      if (!isFinitePosition(geom.coordinates)) {
        return;
      }
      for (let i = 0; i < polygonTargets.length; i++) {
        if (pointInPolygon(geom.coordinates, polygonTargets[i])) {
          results.push(point);
          break;
        }
      }
    } else if (geom.type === "MultiPoint") {
      const coords = geom.coordinates;
      if (!Array.isArray(coords) || coords.length === 0) {
        return;
      }
      const pointsWithin: Position[] = [];
      for (let j = 0; j < coords.length; j++) {
        const pointCoord = coords[j];
        if (!isFinitePosition(pointCoord)) {
          continue;
        }
        for (let i = 0; i < polygonTargets.length; i++) {
          if (pointInPolygon(pointCoord, polygonTargets[i])) {
            pointsWithin.push(pointCoord);
            break;
          }
        }
      }
      if (pointsWithin.length > 0) {
        const mp = multiPoint(
          pointsWithin,
          point.properties,
          point.id !== undefined ? { id: point.id } : undefined
        ) as Feature<MultiPoint, P>;
        if (point.id === "") {
          mp.id = "";
        }
        results.push(mp);
      }
    } else {
      throw new Error("Input geometry must be a Point or MultiPoint");
    }
  });
  return featureCollection(results);
}

export { pointsWithinPolygon };
export default pointsWithinPolygon;
