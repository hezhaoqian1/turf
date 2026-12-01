import {
  BBox,
  Polygon,
  Feature,
  FeatureCollection,
  LineString,
  Geometry,
  Point,
  Position,
} from "geojson";
import { bbox } from "@turf/bbox";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import { distance } from "@turf/distance";
import { transformScale as scale } from "@turf/transform-scale";
import { cleanCoords } from "@turf/clean-coords";
import { bboxPolygon } from "@turf/bbox-polygon";
import { getCoord, getGeom } from "@turf/invariant";
import {
  Coord,
  Units,
  point,
  lineString,
  isObject,
  featureCollection,
  feature,
} from "@turf/helpers";
import { Graph, GridNode, astar } from "./lib/javascript-astar.js";

const MAX_GRID_CELLS = 20_000_000;
const POLE_LIMIT = 90 - 1e-6;

/**
 * Returns the shortest {@link LineString|path} from {@link Point|start} to {@link Point|end} without colliding with
 * any {@link Feature} in obstacles {@link FeatureCollection}<{@link Polygon}>
 *
 * @function
 * @param {Coord} start point
 * @param {Coord} end point
 * @param {Object} [options={}] optional parameters
 * @param {Polygon|Feature<Polygon>|FeatureCollection<Polygon>} [options.obstacles] areas which path cannot travel
 * @param {Units} [options.units='kilometers'] unit in which resolution & minimum distance will be expressed in; Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}.
 * @param {number} [options.resolution=100] distance between matrix points on which the path will be calculated
 * @returns {Feature<LineString>} shortest path between start and end
 * @example
 * var start = [-5, -6];
 * var end = [9, -6];
 * var options = {
 *   obstacles: turf.polygon([[[0, -7], [5, -7], [5, -3], [0, -3], [0, -7]]]).geometry
 * };
 *
 * var path = turf.shortestPath(start, end, options);
 *
 * //addToMap
 * var addToMap = [start, end, options.obstacles, path];
 */
function shortestPath(
  start: Coord,
  end: Coord,
  options: {
    obstacles?: Polygon | Feature<Polygon> | FeatureCollection<Polygon>;
    units?: Units;
    resolution?: number;
  } = {}
): Feature<LineString> {
  // Optional parameters
  options = options || {};
  if (!isObject(options)) throw new Error("options is invalid");
  const obstacles =
    options.obstacles == null
      ? featureCollection<Polygon>([])
      : options.obstacles;
  const resolution =
    options.resolution === undefined ? 100 : options.resolution;

  // validation
  if (!start) throw new Error("start is required");
  if (!end) throw new Error("end is required");
  if (
    typeof resolution !== "number" ||
    !Number.isFinite(resolution) ||
    resolution <= 0
  ) {
    throw new Error("options.resolution must be a number, greater than 0");
  }

  // Normalize Inputs
  const rawStartCoord = getCoord(start);
  const rawEndCoord = getCoord(end);
  if (
    !Number.isFinite(rawStartCoord[0]) ||
    !Number.isFinite(rawStartCoord[1])
  ) {
    throw new Error("start coordinates must be finite numbers");
  }
  if (!Number.isFinite(rawEndCoord[0]) || !Number.isFinite(rawEndCoord[1])) {
    throw new Error("end coordinates must be finite numbers");
  }
  const startCoord: Position = [...rawStartCoord];
  const endCoord: Position = [...rawEndCoord];
  const startPoint = point(startCoord);
  const endPoint = point(endCoord);

  // Handle obstacles
  let validObstacles: FeatureCollection<Polygon>;
  if (obstacles.type === "FeatureCollection") {
    if (!Array.isArray(obstacles.features)) {
      throw new Error("invalid obstacles");
    }
    const polygonFeatures: Feature<Polygon>[] = [];
    for (let i = 0; i < obstacles.features.length; i++) {
      const feat = obstacles.features[i];
      if (!feat || feat.type !== "Feature") {
        throw new Error("invalid obstacles");
      }
      if (feat.geometry === null) {
        continue;
      }
      if (feat.geometry.type !== "Polygon") {
        throw new Error("invalid obstacles");
      }
      polygonFeatures.push(feat);
    }
    if (polygonFeatures.length === 0) {
      return lineString([[...startCoord], [...endCoord]]);
    }
    validObstacles = featureCollection(polygonFeatures);
  } else if (obstacles.type === "Feature") {
    if (obstacles.geometry === null) {
      return lineString([[...startCoord], [...endCoord]]);
    }
    if (obstacles.geometry.type === "Polygon") {
      validObstacles = featureCollection([obstacles]);
    } else {
      throw new Error("invalid obstacles");
    }
  } else if (obstacles.type === "Polygon") {
    validObstacles = featureCollection([feature(getGeom(obstacles))]);
  } else {
    throw new Error("invalid obstacles");
  }

  if (
    isInside(startPoint, validObstacles) ||
    isInside(endPoint, validObstacles)
  ) {
    throw new Error("start/end point cannot be inside an obstacle");
  }

  if (startCoord[0] === endCoord[0] && startCoord[1] === endCoord[1]) {
    return lineString([[...startCoord], [...endCoord]]);
  }

  // define path grid area
  const collection = featureCollection<Geometry>([
    ...validObstacles.features,
    startPoint,
    endPoint,
  ]);
  const rawBox = bbox(collection, { recompute: true });
  const [rawWest, rawSouth, rawEast, rawNorth] = rawBox;
  if (
    !Number.isFinite(rawWest) ||
    !Number.isFinite(rawSouth) ||
    !Number.isFinite(rawEast) ||
    !Number.isFinite(rawNorth)
  ) {
    throw new Error("obstacles must contain finite coordinates");
  }
  if (rawWest === rawEast || rawSouth === rawNorth) {
    return lineString([[...startCoord], [...endCoord]]);
  }

  const latMargin = 0.075 * (rawNorth - rawSouth);
  const hitsPole =
    rawSouth <= -90 ||
    rawNorth >= 90 ||
    rawSouth - latMargin <= -POLE_LIMIT ||
    rawNorth + latMargin >= POLE_LIMIT;
  let box: BBox;
  if (hitsPole) {
    const lonMargin = 0.075 * (rawEast - rawWest);
    box = [
      rawWest - lonMargin,
      Math.max(-POLE_LIMIT, rawSouth - latMargin),
      rawEast + lonMargin,
      Math.min(POLE_LIMIT, rawNorth + latMargin),
    ];
  } else {
    box = bbox(scale(bboxPolygon(rawBox), 1.15)); // extend 15%
  }
  const [west, south, east, north] = box;

  const refLat =
    hitsPole && south <= 0 && north >= 0
      ? 0
      : hitsPole && Math.abs(north) < Math.abs(south)
        ? north
        : south;
  const columnsWithFraction =
    distance([west, refLat], [east, refLat], options) / resolution;
  const cellWidth = (east - west) / columnsWithFraction;

  const rowsWithFraction =
    distance([west, south], [west, north], options) / resolution;
  const cellHeight = (north - south) / rowsWithFraction;

  // adjust origin of the grid
  const deltaX = ((columnsWithFraction % 1) * cellWidth) / 2;
  const deltaY = ((rowsWithFraction % 1) * cellHeight) / 2;

  if (
    !Number.isFinite(columnsWithFraction) ||
    !Number.isFinite(rowsWithFraction)
  ) {
    throw new Error("options.resolution is too small for the bounding area");
  }
  if (
    columnsWithFraction === 0 ||
    rowsWithFraction === 0 ||
    !Number.isFinite(deltaX) ||
    !Number.isFinite(deltaY)
  ) {
    throw new Error(
      "no unobstructed path found (grid resolution too coarse or area blocked)"
    );
  }
  const maxAbsX = Math.max(Math.abs(west + deltaX), Math.abs(east));
  const maxAbsY = Math.max(Math.abs(north - deltaY), Math.abs(south));
  if (
    !(
      cellWidth > 0 &&
      Number.isFinite(cellWidth) &&
      maxAbsX + cellWidth * 0.5 > maxAbsX
    ) ||
    !(
      cellHeight > 0 &&
      Number.isFinite(cellHeight) &&
      maxAbsY + cellHeight * 0.5 > maxAbsY
    )
  ) {
    throw new Error("options.resolution is too small for the bounding area");
  }
  const estimatedCols = Math.floor((east - (west + deltaX)) / cellWidth) + 1;
  const estimatedRows = Math.floor((north - deltaY - south) / cellHeight) + 1;
  if (
    estimatedCols <= 0 ||
    estimatedRows <= 0 ||
    estimatedCols * estimatedRows > MAX_GRID_CELLS
  ) {
    throw new Error("options.resolution is too small for the bounding area");
  }

  // loop through points only once to speed up process
  // define matrix grid for A-star algorithm
  const pointMatrix: string[][] = [];
  const matrix: number[][] = [];

  let closestToStart: { x: number; y: number } | undefined;
  let closestToEnd: { x: number; y: number } | undefined;
  let minDistStart = Infinity;
  let minDistEnd = Infinity;
  let currentY = north - deltaY;
  let r = 0;
  while (currentY >= south) {
    // var currentY = south + deltaY;
    const matrixRow = [];
    const pointMatrixRow = [];
    let currentX = west + deltaX;
    let c = 0;
    while (currentX <= east) {
      const pt = point([currentX, currentY]);
      const isInsideObstacle = isInside(pt, validObstacles);
      // feed obstacles matrix
      matrixRow.push(isInsideObstacle ? 0 : 1); // with javascript-astar
      // matrixRow.push(isInsideObstacle ? 1 : 0); // with astar-andrea
      // map point's coords
      pointMatrixRow.push(currentX + "|" + currentY);
      // set closest points
      const distStart = distance(pt, startPoint);
      // if (distStart < minDistStart) {
      if (!isInsideObstacle && distStart < minDistStart) {
        minDistStart = distStart;
        closestToStart = { x: c, y: r };
      }
      const distEnd = distance(pt, endPoint);
      // if (distEnd < minDistEnd) {
      if (!isInsideObstacle && distEnd < minDistEnd) {
        minDistEnd = distEnd;
        closestToEnd = { x: c, y: r };
      }
      currentX += cellWidth;
      c++;
    }
    matrix.push(matrixRow);
    pointMatrix.push(pointMatrixRow);
    currentY -= cellHeight;
    r++;
  }

  if (!closestToStart || !closestToEnd) {
    throw new Error(
      "no unobstructed path found (grid resolution too coarse or area blocked)"
    );
  }

  // find path on matrix grid

  // javascript-astar ----------------------
  const graph = new Graph(matrix, { diagonal: true });
  const startOnMatrix = graph.grid[closestToStart.y][closestToStart.x];
  const endOnMatrix = graph.grid[closestToEnd.y][closestToEnd.x];
  const result: GridNode[] = astar.search(graph, startOnMatrix, endOnMatrix);

  if (startOnMatrix === endOnMatrix) {
    if (segmentIntrudesObstacle(startCoord, endCoord, validObstacles)) {
      throw new Error(
        "no unobstructed path found (grid resolution too coarse or area blocked)"
      );
    }
  } else if (result.length === 0) {
    throw new Error("no path found between start and end");
  }

  const path: Position[] = [[...startCoord]];
  result.forEach(function (coord) {
    const coords = pointMatrix[coord.x][coord.y].split("|");
    path.push([+coords[0], +coords[1]]); // make sure coords are numbers
  });
  path.push([...endCoord]);
  // ---------------------------------------

  // astar-andrea ------------------------
  // var result = aStar(matrix, [closestToStart.x, closestToStart.y], [closestToEnd.x, closestToEnd.y], 'DiagonalFree');
  // var path = [start.geometry.coordinates];
  // result.forEach(function (coord) {
  //     var coords = pointMatrix[coord[1]][coord[0]].split('|');
  //     path.push([+coords[0], +coords[1]]); // make sure coords are numbers
  // });
  // path.push(end.geometry.coordinates);
  // ---------------------------------------

  return cleanCoords(lineString(path));
}

/**
 * Checks if Point is inside any of the Polygons
 *
 * @private
 * @param {Feature<Point>} pt to check
 * @param {FeatureCollection<Polygon>} polygons features
 * @returns {boolean} if inside or not
 */
function isInside(pt: Feature<Point>, polygons: FeatureCollection<Polygon>) {
  for (let i = 0; i < polygons.features.length; i++) {
    if (booleanPointInPolygon(pt, polygons.features[i])) {
      return true;
    }
  }
  return false;
}

// Checks whether the open segment from `a` to `b` intrudes into the interior of any obstacle polygon.
function segmentIntrudesObstacle(
  a: Position,
  b: Position,
  polygons: FeatureCollection<Polygon>
): boolean {
  const ax = a[0];
  const ay = a[1];
  const bx = b[0];
  const by = b[1];
  const abx = bx - ax;
  const aby = by - ay;
  const segLenSq = abx * abx + aby * aby;
  if (segLenSq === 0) {
    return false;
  }

  for (let i = 0; i < polygons.features.length; i++) {
    const poly = polygons.features[i];
    const rings = poly.geometry.coordinates;
    const tValues: number[] = [0, 1];

    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r];
      for (let j = 0; j < ring.length - 1; j++) {
        const cx = ring[j][0];
        const cy = ring[j][1];
        const dx = ring[j + 1][0];
        const dy = ring[j + 1][1];
        const cdx = dx - cx;
        const cdy = dy - cy;
        const denom = abx * cdy - aby * cdx;
        if (denom !== 0) {
          const t = ((cx - ax) * cdy - (cy - ay) * cdx) / denom;
          const u = ((cx - ax) * aby - (cy - ay) * abx) / denom;
          if (t >= -1e-12 && t <= 1 + 1e-12 && u >= -1e-12 && u <= 1 + 1e-12) {
            tValues.push(t < 0 ? 0 : t > 1 ? 1 : t);
          }
        } else {
          const tc = ((cx - ax) * abx + (cy - ay) * aby) / segLenSq;
          const td = ((dx - ax) * abx + (dy - ay) * aby) / segLenSq;
          if (tc > 0 && tc < 1) tValues.push(tc);
          if (td > 0 && td < 1) tValues.push(td);
        }
      }
    }

    tValues.sort((x, y) => x - y);
    for (let k = 0; k < tValues.length - 1; k++) {
      if (tValues[k + 1] <= tValues[k]) {
        continue;
      }
      const tMid = (tValues[k] + tValues[k + 1]) / 2;
      const midPt = point([ax + tMid * abx, ay + tMid * aby]);
      if (booleanPointInPolygon(midPt, poly, { ignoreBoundary: true })) {
        return true;
      }
    }
  }

  return false;
}

export { shortestPath };
export default shortestPath;
