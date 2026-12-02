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

  if (isSeparatedByHole(startPoint, endPoint, validObstacles)) {
    throw new Error("no path found between start and end");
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
  const lonMargin = 0.075 * (rawEast - rawWest);
  const hitsPole =
    rawSouth <= -90 ||
    rawNorth >= 90 ||
    rawSouth - latMargin <= -POLE_LIMIT ||
    rawNorth + latMargin >= POLE_LIMIT;
  const crossesLonWrap =
    rawEast - rawWest > 150 ||
    rawWest - lonMargin <= -180 ||
    rawEast + lonMargin >= 180;
  let useLinearBox = hitsPole || crossesLonWrap;
  let box: BBox = rawBox;
  if (!useLinearBox) {
    box = bbox(scale(bboxPolygon(rawBox), 1.15)); // extend 15%
    if (
      !Number.isFinite(box[0]) ||
      !Number.isFinite(box[1]) ||
      !Number.isFinite(box[2]) ||
      !Number.isFinite(box[3]) ||
      (rawWest >= -180 && box[0] < -180) ||
      (rawEast <= 180 && box[2] > 180) ||
      box[2] - box[0] > 150 ||
      box[1] <= -POLE_LIMIT ||
      box[3] >= POLE_LIMIT ||
      box[0] > rawWest ||
      box[2] < rawEast ||
      box[1] > rawSouth ||
      box[3] < rawNorth
    ) {
      useLinearBox = true;
    }
  }
  if (useLinearBox) {
    const westBound =
      rawWest >= -180
        ? Math.max(-180, rawWest - lonMargin)
        : rawWest - lonMargin;
    const eastBound =
      rawEast <= 180 ? Math.min(180, rawEast + lonMargin) : rawEast + lonMargin;
    box = [
      westBound,
      Math.max(-POLE_LIMIT, rawSouth - latMargin),
      eastBound,
      Math.min(POLE_LIMIT, rawNorth + latMargin),
    ];
  }
  const [west, south, east, north] = box;

  const refLat =
    south <= 0 && north >= 0
      ? 0
      : Math.abs(north) < Math.abs(south)
        ? north
        : south;
  const useUnwrappedWidth = useLinearBox || east - west > 150;
  const horizontalDistance = useUnwrappedWidth
    ? (east - west) * distance([0, refLat], [1, refLat], options)
    : distance([west, refLat], [east, refLat], options);
  const columnsWithFraction = horizontalDistance / resolution;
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
  const colXs: number[] = [];
  const rowYs: number[] = [];
  const matrix: number[][] = [];
  const cosStartLat = Math.max(
    Math.cos((startCoord[1] * Math.PI) / 180),
    1e-12
  );
  const cosEndLat = Math.max(Math.cos((endCoord[1] * Math.PI) / 180), 1e-12);

  let closestToStart: { x: number; y: number } | undefined;
  let closestToEnd: { x: number; y: number } | undefined;
  let minDistStart = Infinity;
  let minDistEnd = Infinity;
  let currentY = north - deltaY;
  let r = 0;
  while (currentY >= south) {
    rowYs.push(currentY);
    const matrixRow: number[] = [];
    let currentX = west + deltaX;
    let c = 0;
    while (currentX <= east) {
      if (r === 0) {
        colXs.push(currentX);
      }
      const pt = point([currentX, currentY]);
      const isInsideObstacle = isInside(pt, validObstacles);
      // feed obstacles matrix
      matrixRow.push(isInsideObstacle ? 0 : 1); // with javascript-astar
      // set closest points
      if (!isInsideObstacle) {
        let distStart: number;
        let distEnd: number;
        if (useUnwrappedWidth) {
          const dxS = (currentX - startCoord[0]) * cosStartLat;
          const dyS = currentY - startCoord[1];
          distStart = dxS * dxS + dyS * dyS;
          const dxE = (currentX - endCoord[0]) * cosEndLat;
          const dyE = currentY - endCoord[1];
          distEnd = dxE * dxE + dyE * dyE;
        } else {
          distStart = distance(pt, startPoint);
          distEnd = distance(pt, endPoint);
        }
        if (distStart < minDistStart) {
          minDistStart = distStart;
          closestToStart = { x: c, y: r };
        }
        if (distEnd < minDistEnd) {
          minDistEnd = distEnd;
          closestToEnd = { x: c, y: r };
        }
      }
      currentX += cellWidth;
      c++;
    }
    matrix.push(matrixRow);
    currentY -= cellHeight;
    r++;
  }

  if (!closestToStart || !closestToEnd) {
    throw new Error(
      "no unobstructed path found (grid resolution too coarse or area blocked)"
    );
  }

  if (
    segmentIntrudesObstacle(
      startCoord,
      [colXs[closestToStart.x], rowYs[closestToStart.y]],
      validObstacles
    )
  ) {
    closestToStart = findClosestUnobstructedCell(
      startCoord,
      startPoint,
      matrix,
      colXs,
      rowYs,
      validObstacles,
      useUnwrappedWidth,
      cosStartLat
    );
  }
  if (
    closestToStart &&
    segmentIntrudesObstacle(
      [colXs[closestToEnd.x], rowYs[closestToEnd.y]],
      endCoord,
      validObstacles
    )
  ) {
    closestToEnd = findClosestUnobstructedCell(
      endCoord,
      endPoint,
      matrix,
      colXs,
      rowYs,
      validObstacles,
      useUnwrappedWidth,
      cosEndLat
    );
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
  let result: GridNode[] = [];

  if (startOnMatrix === endOnMatrix) {
    if (segmentIntrudesObstacle(startCoord, endCoord, validObstacles)) {
      throw new Error(
        "no unobstructed path found (grid resolution too coarse or area blocked)"
      );
    }
  } else {
    while (true) {
      result = astar.search(graph, startOnMatrix, endOnMatrix);
      if (result.length === 0) {
        throw new Error("no path found between start and end");
      }
      let blockedAny = false;
      let prev = startOnMatrix;
      for (let i = 0; i < result.length; i++) {
        const curr = result[i];
        const a: Position = [colXs[prev.y], rowYs[prev.x]];
        const b: Position = [colXs[curr.y], rowYs[curr.x]];
        if (segmentIntrudesObstacle(a, b, validObstacles)) {
          const isCardinal = curr.x === prev.x || curr.y === prev.y;
          if (isCardinal) {
            graph.blockEdge(prev, curr);
            blockedAny = true;
          } else {
            const n1 = graph.grid[curr.x][prev.y];
            const n2 = graph.grid[prev.x][curr.y];
            const w1 = n1.isWall();
            const w2 = n2.isWall();
            if (!w1 && !w2) {
              graph.blockEdge(prev, curr);
              blockedAny = true;
            } else if (w1 !== w2) {
              const freeNb = w1 ? n2 : n1;
              const wallNb = w1 ? n1 : n2;
              if (
                !isCornerGrazeBypassable(
                  graph,
                  prev,
                  curr,
                  freeNb,
                  wallNb,
                  colXs,
                  rowYs,
                  validObstacles
                )
              ) {
                graph.blockEdge(prev, curr);
                blockedAny = true;
              }
            }
          }
        }
        prev = curr;
      }
      if (!blockedAny) {
        break;
      }
    }
  }

  const path: Position[] = [[...startCoord]];
  if (result.length > 0) {
    const firstCell: Position = [colXs[result[0].y], rowYs[result[0].x]];
    if (segmentIntrudesObstacle(startCoord, firstCell, validObstacles)) {
      path.push([colXs[startOnMatrix.y], rowYs[startOnMatrix.x]]);
    }
  }
  for (let i = 0; i < result.length; i++) {
    const coord = result[i];
    path.push([colXs[coord.y], rowYs[coord.x]]);
  }
  path.push([...endCoord]);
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

// Checks whether start and end are separated by any enclosed interior hole ring.
function isSeparatedByHole(
  startPt: Feature<Point>,
  endPt: Feature<Point>,
  polygons: FeatureCollection<Polygon>
): boolean {
  for (let i = 0; i < polygons.features.length; i++) {
    const rings = polygons.features[i].geometry.coordinates;
    for (let r = 1; r < rings.length; r++) {
      if (rings[r].length < 4) {
        continue;
      }
      const holePoly: Polygon = {
        type: "Polygon",
        coordinates: [rings[r]],
      };
      if (
        booleanPointInPolygon(startPt, holePoly) !==
        booleanPointInPolygon(endPt, holePoly)
      ) {
        return true;
      }
    }
  }
  return false;
}

// Finds the closest free grid cell near targetCoord whose connector segment does not intrude obstacles.
function findClosestUnobstructedCell(
  targetCoord: Position,
  targetPoint: Feature<Point>,
  matrix: number[][],
  colXs: number[],
  rowYs: number[],
  polygons: FeatureCollection<Polygon>,
  useUnwrappedWidth: boolean,
  cosLat: number
): { x: number; y: number } | undefined {
  const rows = matrix.length;
  const cols = colXs.length;
  if (rows === 0 || cols === 0) {
    return undefined;
  }

  let c0 = 0;
  let minDx = Infinity;
  for (let c = 0; c < cols; c++) {
    const dx = Math.abs(colXs[c] - targetCoord[0]);
    if (dx < minDx) {
      minDx = dx;
      c0 = c;
    }
  }
  let r0 = 0;
  let minDy = Infinity;
  for (let r = 0; r < rows; r++) {
    const dy = Math.abs(rowYs[r] - targetCoord[1]);
    if (dy < minDy) {
      minDy = dy;
      r0 = r;
    }
  }

  const maxRad = Math.min(Math.max(rows, cols), 16);
  let bestCell: { x: number; y: number } | undefined;
  let bestDist = Infinity;
  let foundShell = -1;

  for (let rad = 0; rad <= maxRad; rad++) {
    if (foundShell >= 0 && rad > foundShell + 1) {
      break;
    }
    const candidates: { x: number; y: number; dist: number }[] = [];
    const rMin = Math.max(0, r0 - rad);
    const rMax = Math.min(rows - 1, r0 + rad);
    const cMin = Math.max(0, c0 - rad);
    const cMax = Math.min(cols - 1, c0 + rad);

    for (let r = rMin; r <= rMax; r++) {
      for (let c = cMin; c <= cMax; c++) {
        if (
          rad > 0 &&
          r > r0 - rad &&
          r < r0 + rad &&
          c > c0 - rad &&
          c < c0 + rad
        ) {
          continue;
        }
        if (matrix[r][c] === 0) {
          continue;
        }
        let dist: number;
        if (useUnwrappedWidth) {
          const dx = (colXs[c] - targetCoord[0]) * cosLat;
          const dy = rowYs[r] - targetCoord[1];
          dist = dx * dx + dy * dy;
        } else {
          dist = distance(point([colXs[c], rowYs[r]]), targetPoint);
        }
        if (dist < bestDist) {
          candidates.push({ x: c, y: r, dist });
        }
      }
    }

    candidates.sort((a, b) => a.dist - b.dist);
    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      if (cand.dist >= bestDist) {
        break;
      }
      if (
        !segmentIntrudesObstacle(
          targetCoord,
          [colXs[cand.x], rowYs[cand.y]],
          polygons
        )
      ) {
        bestDist = cand.dist;
        bestCell = { x: cand.x, y: cand.y };
        if (foundShell < 0) {
          foundShell = rad;
        }
        break;
      }
    }
  }

  return bestCell;
}

// Distinguishes a benign single-corner diagonal graze from a thin-wall topological escape.
function isCornerGrazeBypassable(
  graph: Graph,
  aNode: GridNode,
  bNode: GridNode,
  freeNb: GridNode,
  wallNb: GridNode,
  colXs: number[],
  rowYs: number[],
  polygons: FeatureCollection<Polygon>
): boolean {
  const aPt: Position = [colXs[aNode.y], rowYs[aNode.x]];
  const bPt: Position = [colXs[bNode.y], rowYs[bNode.x]];
  const fPt: Position = [colXs[freeNb.y], rowYs[freeNb.x]];

  const aToFBlocked = segmentIntrudesObstacle(aPt, fPt, polygons);
  const fToBBlocked = segmentIntrudesObstacle(fPt, bPt, polygons);

  if (!aToFBlocked && !fToBBlocked) {
    return true;
  }
  if (aToFBlocked && fToBBlocked) {
    return false;
  }

  const uNode = aToFBlocked ? aNode : freeNb;
  const vNode = aToFBlocked ? freeNb : bNode;
  const stepX = uNode.x === vNode.x ? freeNb.x - wallNb.x : 0;
  const stepY = uNode.y === vNode.y ? freeNb.y - wallNb.y : 0;

  const u2 = graph.grid[uNode.x + stepX]?.[uNode.y + stepY];
  const v2 = graph.grid[vNode.x + stepX]?.[vNode.y + stepY];
  if (!u2 || !v2 || u2.isWall() || v2.isWall()) {
    return false;
  }

  const uPt: Position = [colXs[uNode.y], rowYs[uNode.x]];
  const vPt: Position = [colXs[vNode.y], rowYs[vNode.x]];
  const u2Pt: Position = [colXs[u2.y], rowYs[u2.x]];
  const v2Pt: Position = [colXs[v2.y], rowYs[v2.x]];

  return (
    !segmentIntrudesObstacle(uPt, u2Pt, polygons) &&
    !segmentIntrudesObstacle(u2Pt, v2Pt, polygons) &&
    !segmentIntrudesObstacle(v2Pt, vPt, polygons)
  );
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
