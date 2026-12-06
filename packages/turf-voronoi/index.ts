import {
  BBox,
  Feature,
  FeatureCollection,
  Point,
  Polygon,
  Position,
} from "geojson";
import { polygon, featureCollection, isObject } from "@turf/helpers";
import { collectionOf } from "@turf/invariant";
import { cloneProperties } from "@turf/clone";
import * as d3voronoi from "d3-voronoi";

/**
 * Creates a polygon from a list of coordinates. Ensures the polygon is closed.
 *
 * @private
 * @param {Position[]} coords representing a polygon
 * @returns {Feature<Polygon>} polygon
 */
function coordsToPolygon(coords: Position[]) {
  const ring = coords.map((coord): Position => [coord[0], coord[1]]);
  ring.push([ring[0][0], ring[0][1]]);
  return polygon([ring]);
}

// Validate and project a 4D or 6D RFC 7946 bounding box to [minX, minY, maxX, maxY].
function normalizeBBox(bbox: unknown): [number, number, number, number] {
  if (!Array.isArray(bbox) || (bbox.length !== 4 && bbox.length !== 6)) {
    throw new Error("bbox is invalid");
  }
  const values: number[] = [];
  for (let i = 0; i < bbox.length; i++) {
    const value: unknown = bbox[i];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error("bbox is invalid: coordinates must be finite numbers");
    }
    values.push(value);
  }
  const minX = values[0];
  const minY = values[1];
  const maxX = values.length === 6 ? values[3] : values[2];
  const maxY = values.length === 6 ? values[4] : values[3];
  if (
    minX >= maxX ||
    minY >= maxY ||
    !Number.isFinite(maxX - minX) ||
    !Number.isFinite(maxY - minY)
  ) {
    throw new Error(
      "bbox is invalid: minX must be less than maxX and minY must be less than maxY"
    );
  }
  return [minX, minY, maxX, maxY];
}

/**
 * Takes a collection of points and a bounding box, and returns a collection
 * of Voronoi polygons.
 *
 * The Voronoi algorithim used comes from the d3-voronoi package.
 *
 * @function
 * @param {FeatureCollection<Point>} points points around which to calculate the Voronoi polygons
 * @param {Object} [options={}] Optional parameters
 * @param {BBox} [options.bbox=[-180, -85, 180, 85]] clipping rectangle, in [minX, minY, maxX, MaxY] order
 * @returns {FeatureCollection<Polygon>} a set of polygons, one per input point
 * @example
 * const options = {
 *   bbox: [-70, 40, -60, 60]
 * };
 * const points = turf.randomPoint(100, options);
 * const voronoiPolygons = turf.voronoi(points, options);
 *
 * //addToMap
 * const addToMap = [voronoiPolygons, points];
 */
function voronoi(
  points: FeatureCollection<Point>,
  options?: { bbox?: BBox }
): FeatureCollection<Polygon> {
  // Optional params
  options = options ?? {};
  if (!isObject(options)) throw new Error("options is invalid");
  const rawBBox =
    options.bbox === undefined ? [-180, -85, 180, 85] : options.bbox;

  // Input Validation
  if (!points) throw new Error("points is required");
  const [minX, minY, maxX, maxY] = normalizeBBox(rawBBox);
  if (points.type === "FeatureCollection" && !Array.isArray(points.features)) {
    throw new Error("Invalid input to points, FeatureCollection required");
  }
  collectionOf(points, "Point", "points");
  for (let i = 0; i < points.features.length; i++) {
    const coords = points.features[i].geometry.coordinates;
    if (
      !Array.isArray(coords) ||
      coords.length < 2 ||
      typeof coords[0] !== "number" ||
      typeof coords[1] !== "number" ||
      !Number.isFinite(coords[0]) ||
      !Number.isFinite(coords[1])
    ) {
      throw new Error("points must contain valid finite coordinates");
    }
  }

  // Main
  const polygons = d3voronoi
    .voronoi<Feature<Point>>()
    .x((feature) => feature.geometry.coordinates[0])
    .y((feature) => feature.geometry.coordinates[1])
    .extent([
      [minX, minY],
      [maxX, maxY],
    ])
    .polygons(points.features);

  const features: Feature<Polygon>[] = [];
  for (let i = 0; i < polygons.length; i++) {
    const coords = polygons[i];
    if (!coords || coords.length < 3) {
      continue;
    }
    features.push(
      Object.assign(coordsToPolygon(coords), {
        properties: cloneProperties(points.features[i].properties),
      })
    );
  }

  return featureCollection(features);
}

export { voronoi };
export default voronoi;
