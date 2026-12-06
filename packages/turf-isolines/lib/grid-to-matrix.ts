import { getCoords, collectionOf } from "@turf/invariant";
import { featureEach } from "@turf/meta";
import { isObject } from "@turf/helpers";
import { Feature, FeatureCollection, Point } from "geojson";

export function toNumber(value: unknown, label: string): number {
  if (typeof value === "number") {
    if (Number.isNaN(value)) {
      throw new Error(`${label} must be a valid number`);
    }
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (!Number.isNaN(n)) return n;
  }
  throw new Error(`${label} must be a valid number`);
}

export function getAntimeridianSplit(
  points: FeatureCollection<Point>
): number | null {
  const features = points.features;
  if (features.length < 2) return null;

  let minLon = Infinity;
  let maxLon = -Infinity;
  for (let i = 0; i < features.length; i++) {
    const lon = getCoords(features[i])[0];
    if (!Number.isFinite(lon)) return null;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  if (minLon < -180 || maxLon > 180 || maxLon - minLon <= 180) return null;

  const lons = features.map((f) => getCoords(f)[0]).sort((a, b) => a - b);
  let maxGap = 0;
  let split: number | null = null;
  for (let i = 1; i < lons.length; i++) {
    const gap = lons[i] - lons[i - 1];
    if (gap > maxGap) {
      maxGap = gap;
      split = gap > 180 && gap < 360 ? (lons[i - 1] + lons[i]) / 2 : null;
    }
  }
  return split;
}

/**
 * Takes a {@link Point} grid and returns a correspondent matrix {Array<Array<number>>}
 * of the 'property' values
 *
 * @name gridToMatrix
 * @param {FeatureCollection<Point>} grid of points
 * @param {Object} [options={}] Optional parameters
 * @param {string} [options.zProperty='elevation'] the property name in `points` from which z-values will be pulled
 * @param {boolean} [options.flip=false] returns the matrix upside-down
 * @param {boolean} [options.flags=false] flags, adding a `matrixPosition` array field ([row, column]) to its properties,
 * the grid points with coordinates on the matrix
 * @returns {Array<Array<number>>} matrix of property values
 * @example
 *   var extent = [-70.823364, -33.553984, -70.473175, -33.302986];
 *   var cellSize = 3;
 *   var grid = turf.pointGrid(extent, cellSize);
 *   // add a random property to each point between 0 and 60
 *   for (var i = 0; i < grid.features.length; i++) {
 *     grid.features[i].properties.elevation = (Math.random() * 60);
 *   }
 *   gridToMatrix(grid);
 *   //= [
 *     [ 1, 13, 10,  9, 10, 13, 18],
 *     [34,  8,  5,  4,  5,  8, 13],
 *     [10,  5,  2,  1,  2,  5,  4],
 *     [ 0,  4, 56, 19,  1,  4,  9],
 *     [10,  5,  2,  1,  2,  5, 10],
 *     [57,  8,  5,  4,  5,  0, 57],
 *     [ 3, 13, 10,  9,  5, 13, 18],
 *     [18, 13, 10,  9, 78, 13, 18]
 *   ]
 */
export function gridToMatrix(
  grid: FeatureCollection<Point>,
  options: { zProperty?: string; flip?: boolean; flags?: boolean } = {}
): number[][] {
  // Optional parameters
  if (!isObject(options)) throw new Error("options is invalid");
  const { zProperty = "elevation", flip = false, flags = false } = options;

  // validation
  collectionOf(grid, "Point", "input must contain Points");

  var pointsMatrix = sortPointsByLatLng(grid, flip);

  var matrix: number[][] = [];
  // create property matrix from sorted points
  // looping order matters here
  for (var r = 0; r < pointsMatrix.length; r++) {
    var pointRow = pointsMatrix[r];
    var row: number[] = [];
    for (var c = 0; c < pointRow.length; c++) {
      var point = pointRow[c];
      const props = point.properties;
      const raw = props != null ? props[zProperty] : undefined;
      row.push(raw == null ? 0 : toNumber(raw, zProperty));
      // add flags
      if (flags === true) {
        if (point.properties == null) point.properties = {};
        point.properties.matrixPosition = [r, c];
      }
    }
    matrix.push(row);
  }

  return matrix;
}

/**
 * Sorts points by latitude and longitude, creating a 2-dimensional array of points
 *
 * @private
 * @param {FeatureCollection<Point>} points GeoJSON Point features
 * @param {boolean} [flip=false] returns the matrix upside-down
 * @returns {Array<Array<Point>>} points ordered by latitude and longitude
 */
function sortPointsByLatLng(points: FeatureCollection<Point>, flip: boolean) {
  var pointsByLatitude: Record<number | string, Feature<Point>[]> = {};

  // divide points by rows with the same latitude
  featureEach(points, (point) => {
    var lat = getCoords(point)[1] as number;
    if (!pointsByLatitude[lat]) pointsByLatitude[lat] = [];
    pointsByLatitude[lat].push(point);
  });

  // sort points (with the same latitude) by longitude
  const split = getAntimeridianSplit(points);
  const unwrap = (lon: number) =>
    split !== null && lon < split ? lon + 360 : lon;
  const pointMatrix: Feature<Point>[][] = [];
  for (const row of Object.values(pointsByLatitude)) {
    pointMatrix.push(
      row.sort((a, b) => unwrap(getCoords(a)[0]) - unwrap(getCoords(b)[0]))
    );
  }

  // sort rows (of points with the same latitude) by latitude
  pointMatrix.sort(
    flip
      ? (a, b) => getCoords(a[0])[1] - getCoords(b[0])[1]
      : (a, b) => getCoords(b[0])[1] - getCoords(a[0])[1]
  );

  return pointMatrix;
}
