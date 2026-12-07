import { bbox } from "@turf/bbox";
import { area } from "@turf/area";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import { explode } from "@turf/explode";
import { collectionOf } from "@turf/invariant";
import {
  polygon,
  multiPolygon,
  featureCollection,
  isObject,
} from "@turf/helpers";

import {
  FeatureCollection,
  Point,
  GeoJsonProperties,
  MultiPolygon,
  Position,
  Polygon,
  Feature,
} from "geojson";
import {
  getAntimeridianSplit,
  gridToMatrix,
  toNumber,
} from "./lib/grid-to-matrix.js";

type GroupRingProps = { [prop: string]: string };
type GroupedRings =
  | {
      groupedRings: Position[][][];
    }
  | GroupRingProps;

/**
 * Takes a square or rectangular grid {@link FeatureCollection} of {@link Point} features with z-values and an array of
 * value breaks and generates filled contour isobands.
 *
 * @function
 * @param {FeatureCollection<Point>} pointGrid input points - must be square or rectangular and already gridded. That is, to have consistent x and y dimensions and be at least 2x2 in size.
 * @param {Array<number>} breaks where to draw contours
 * @param {Object} [options={}] options on output
 * @param {string} [options.zProperty='elevation'] the property name in `points` from which z-values will be pulled
 * @param {Object} [options.commonProperties={}] GeoJSON properties passed to ALL isobands
 * @param {Array<Object>} [options.breaksProperties=[]] GeoJSON properties passed, in order, to the correspondent isoband (order defined by breaks)
 * @returns {FeatureCollection<MultiPolygon>} a FeatureCollection of {@link MultiPolygon} features representing isobands
 */
function isobands(
  pointGrid: FeatureCollection<Point>,
  breaks: number[],
  options?: {
    zProperty?: string;
    commonProperties?: GeoJsonProperties;
    breaksProperties?: GeoJsonProperties[];
  }
): FeatureCollection<MultiPolygon> {
  // Optional parameters
  options = options || {};
  if (!isObject(options)) throw new Error("options is invalid");
  const zProperty = options.zProperty || "elevation";
  const commonProperties = options.commonProperties || {};
  const breaksProperties = options.breaksProperties || [];

  // Validation
  collectionOf(pointGrid, "Point", "Input must contain Points");
  if (!breaks) throw new Error("breaks is required");
  if (!Array.isArray(breaks)) throw new Error("breaks is not an Array");
  for (let i = 0; i < breaks.length; i++) {
    const val = toNumber(breaks[i]);
    if (!Number.isFinite(val)) throw new Error("breaks must be finite numbers");
    if (i > 0 && val <= +breaks[i - 1]) {
      throw new Error("breaks must be strictly ascending");
    }
  }
  if (!isObject(commonProperties))
    throw new Error("commonProperties is not an Object");
  if (!Array.isArray(breaksProperties))
    throw new Error("breaksProperties is not an Array");

  // Isoband methods
  const matrix = gridToMatrix(pointGrid, { zProperty: zProperty, flip: true });

  // A quick note on what 'top' and 'bottom' mean in coordinate system of `matrix`:
  // Remember that the southern hemisphere is represented by negative numbers,
  // so a matrix Y of 0 is actually the *bottom*, and a Y of dy - 1 is the *top*.

  // check that the resulting matrix has consistent x and y dimensions and
  // has at least a 2x2 size so that we can actually build grid squares
  if (matrix.length < 2 || matrix[0].length < 2) {
    throw new Error("Matrix of points must be at least 2x2");
  }
  const dx = matrix[0].length;
  for (let i = 1; i < matrix.length; i++) {
    if (matrix[i].length !== dx) {
      throw new Error("Matrix of points is not uniform in the x dimension");
    }
  }

  let contours = createContourLines(matrix, breaks, zProperty);
  contours = rescaleContours(contours, matrix, pointGrid);

  const multipolygons = contours.map((contour, index) => {
    if (breaksProperties[index] && !isObject(breaksProperties[index])) {
      throw new Error("Each mappedProperty is required to be an Object");
    }
    // collect all properties
    const contourProperties = {
      ...commonProperties,
      ...breaksProperties[index],
    };

    contourProperties[zProperty] = (contour as GroupRingProps)[zProperty];

    const multiP = multiPolygon(
      contour.groupedRings as Position[][][],
      contourProperties
    );
    return multiP;
  });

  return featureCollection(multipolygons);
}

/**
 * Creates the contours lines (featuresCollection of polygon features) from the 2D data grid
 *
 * Marchingsquares process the grid data as a 3D representation of a function on a 2D plane, therefore it
 * assumes the points (x-y coordinates) are one 'unit' distance. The result of the IsoBands function needs to be
 * rescaled, with turfjs, to the original area and proportions on the map
 *
 * @private
 * @param {Array<Array<number>>} matrix Grid Data
 * @param {Array<number>} breaks Breaks
 * @param {string} [property='elevation'] Property
 * @returns {Array<any>} contours
 */
function createContourLines(
  matrix: number[][],
  breaks: number[],
  property: string
): GroupedRings[] {
  const contours: GroupedRings[] = [];

  let prevSegments: Position[][];
  for (let i = 1; i < breaks.length; i++) {
    // the first time through this loop, we need to create the segments for the first break
    if (i === 1) {
      prevSegments = getSegments(matrix, +breaks[0]);
    }

    const upperBand = +breaks[i]; // make sure the breaks value is a number
    const lowerBand = +breaks[i - 1];
    const segments = getSegments(matrix, upperBand);

    // We will use breaks[i]'s rings to help close breaks[i-1]'s rings.
    // breaks[i]'s rings are clockwise from the point of view of breaks[i - 1] and must be reversed for proper counterclockwise ordering.
    // At the same time, we clone each Position, so that we don't use the same Position Array instance in different output geometries.
    const reverseSegments = segments.map((segment) =>
      // note that we (in-place) reverse the array result of .map and not the original segment itself.
      segment.map((pos) => [pos[0], pos[1]]).reverse()
    );

    // use the segments from breaks[i-1] and breaks[i] to create rings, which will
    // then be combined into polygons in the next steps.
    const rings = assembleRings(
      mergeBandSegments(prevSegments!, reverseSegments),
      matrix
    );

    // as per GeoJson rules for creating a Polygon, make sure the first element
    // in the array of LinearRings represents the exterior ring (i.e. biggest area),
    // and any subsequent elements represent interior rings (i.e. smaller area);
    // this avoids rendering issues of the MultiPolygons on the map
    const orderedRings = orderByArea(rings);
    const dx = matrix[0].length;
    const dy = matrix.length;
    let [maxAbs, maxSigned] = [0, 0];
    for (const ring of orderedRings) {
      const sum = ringArea2(ring);
      const abs = Math.abs(sum);
      if (abs > maxAbs || (abs === maxAbs && sum > maxSigned))
        [maxAbs, maxSigned] = [abs, sum];
    }
    if (maxSigned < 0) orderedRings.unshift(createGridBorderRing(dx, dy));
    // Fall back to a full-grid border when only empty/zero-area rings exist and grid lies in band
    // see https://github.com/Turfjs/turf/issues/1797, https://github.com/Turfjs/turf/issues/2956
    const polygons =
      maxAbs === 0
        ? isFullBand(matrix, lowerBand, upperBand, prevSegments!, segments)
          ? [[createGridBorderRing(dx, dy)]]
          : []
        : groupNestedRings(orderedRings);

    // this can add an entry where groupedRings is exactly an empty array
    contours.push({
      groupedRings: polygons,
      [property]: lowerBand + "-" + upperBand,
    });

    prevSegments = segments;
  }

  return contours;
}

/**
 * Run marching squares across the matrix and calculate the implied counterclockwise ordered line segments from each cell.
 * @see https://en.wikipedia.org/wiki/Marching_squares for an visualization of the different cases
 * @private
 */
function getSegments(
  matrix: ReadonlyArray<ReadonlyArray<number>>,
  threshold: number
): [Position, Position][] {
  const segments: [Position, Position][] = [];

  const dx = matrix[0].length;
  const dy = matrix.length;

  for (let y = 0; y < dy - 1; y++) {
    for (let x = 0; x < dx - 1; x++) {
      const tr = matrix[y + 1][x + 1];
      const br = matrix[y][x + 1];
      const bl = matrix[y][x];
      const tl = matrix[y + 1][x];

      let grid =
        (tl >= threshold ? 8 : 0) |
        (tr >= threshold ? 4 : 0) |
        (br >= threshold ? 2 : 0) |
        (bl >= threshold ? 1 : 0);

      switch (grid) {
        case 0:
          continue;
        case 1:
          segments.push([
            [x + frac(bl, br), y],
            [x, y + frac(bl, tl)],
          ]);
          break;
        case 2:
          segments.push([
            [x + 1, y + frac(br, tr)],
            [x + frac(bl, br), y],
          ]);
          break;
        case 3:
          segments.push([
            [x + 1, y + frac(br, tr)],
            [x, y + frac(bl, tl)],
          ]);
          break;
        case 4:
          segments.push([
            [x + frac(tl, tr), y + 1],
            [x + 1, y + frac(br, tr)],
          ]);
          break;
        case 5: {
          // use the average of the 4 corners to differentiate the saddle case and correctly honor the counter-clockwise winding
          const avg = (tl + tr + br + bl) / 4;
          const above = avg >= threshold;

          if (above) {
            segments.push(
              [
                [x + frac(tl, tr), y + 1],
                [x, y + frac(bl, tl)],
              ],
              [
                [x + frac(bl, br), y],
                [x + 1, y + frac(br, tr)],
              ]
            );
          } else {
            segments.push(
              [
                [x + frac(tl, tr), y + 1],
                [x + 1, y + frac(br, tr)],
              ],
              [
                [x + frac(bl, br), y],
                [x, y + frac(bl, tl)],
              ]
            );
          }
          break;
        }
        case 6:
          segments.push([
            [x + frac(tl, tr), y + 1],
            [x + frac(bl, br), y],
          ]);
          break;
        case 7:
          segments.push([
            [x + frac(tl, tr), y + 1],
            [x, y + frac(bl, tl)],
          ]);
          break;
        case 8:
          segments.push([
            [x, y + frac(bl, tl)],
            [x + frac(tl, tr), y + 1],
          ]);
          break;
        case 9:
          segments.push([
            [x + frac(bl, br), y],
            [x + frac(tl, tr), y + 1],
          ]);
          break;
        case 10: {
          const avg = (tl + tr + br + bl) / 4;
          const above = avg >= threshold;

          if (above) {
            segments.push(
              [
                [x, y + frac(bl, tl)],
                [x + frac(bl, br), y],
              ],
              [
                [x + 1, y + frac(br, tr)],
                [x + frac(tl, tr), y + 1],
              ]
            );
          } else {
            segments.push(
              [
                [x, y + frac(bl, tl)],
                [x + frac(tl, tr), y + 1],
              ],
              [
                [x + 1, y + frac(br, tr)],
                [x + frac(bl, br), y],
              ]
            );
          }
          break;
        }
        case 11:
          segments.push([
            [x + 1, y + frac(br, tr)],
            [x + frac(tl, tr), y + 1],
          ]);
          break;
        case 12:
          segments.push([
            [x, y + frac(bl, tl)],
            [x + 1, y + frac(br, tr)],
          ]);
          break;
        case 13:
          segments.push([
            [x + frac(bl, br), y],
            [x + 1, y + frac(br, tr)],
          ]);
          break;
        case 14:
          segments.push([
            [x, y + frac(bl, tl)],
            [x + frac(bl, br), y],
          ]);
          break;
        case 15:
          // all above
          continue;
      }
    }
  }

  return segments;

  // get the linear interpolation fraction of how far z is between z0 and z1
  // See https://github.com/fschutt/marching-squares/blob/master/src/lib.rs
  function frac(z0: number, z1: number): number {
    if (z0 === z1) return 0.5;
    if (!Number.isFinite(z0)) return Number.isFinite(z1) ? 1 : 0.5;
    if (!Number.isFinite(z1)) return 0;

    const denom = z1 - z0;
    const numer = threshold - z0;
    const t =
      Number.isFinite(denom) && Number.isFinite(numer)
        ? numer / denom
        : (threshold * 0.5 - z0 * 0.5) / (z1 * 0.5 - z0 * 0.5);
    return t > 1 ? 1 : t < 0 ? 0 : t;
  }
}

/**
 * Create a list of closed rings from the combined segments from breaks[i] and breaks[i-1].
 * @private
 */
function assembleRings(
  segments: Position[][],
  matrix: number[][]
): Position[][] {
  const dy = matrix.length;
  const dx = matrix[0].length;

  const contours: Position[][] = [];
  const result: Position[][] = [];

  // Assemble contiguous line segments into contours. These are at least LineStrings,
  // but for features that do not touch the edge of the matrix, they will actually wind up
  // being an entirely closed LinearRing.
  while (segments.length > 0) {
    const contour: Position[] = [...segments.shift()!];
    contours.push(contour);

    for (;;) {
      const e = pickSegment(segments, contour, true);
      const s = pickSegment(segments, contour, false);
      if (e < 0 && s < 0) break;
      if (e >= 0 && (s < 0 || e <= s))
        contour.push(segments.splice(e, 1)[0][1]);
      else contour.unshift(segments.splice(s, 1)[0][0]);
    }
  }

  // Now we loop again, taking the contours and ensuring that all of them are closed rings.
  // Using segments from two different breaks[], and enforcing closed polygons are the
  // two the major difference between the implementation of @turf/isolines and @turf/isobands.
  let cornersAdded = 0;
  while (contours.length > 0) {
    const contour = contours[0];

    // if a contour is closed, store it in the results and move to the next contour
    if (
      contour[0][0] === contour[contour.length - 1][0] &&
      contour[0][1] === contour[contour.length - 1][1]
    ) {
      result.push(contour);
      contours.shift();
      cornersAdded = 0;
      continue;
    }

    // A contour that is not already closed is guaranteed to touch the bounding box of the matrix.
    // We know that the polygon is ordered counter-clockwise, so we just need to follow
    // the bounding box in a counterclockwise direction, looking for a contour to append.
    // We may need to insert new positions along the corners, but we will eventually close the ring.

    const end = contour[contour.length - 1];

    let match: number;
    let corner: Position;
    if (end[0] === 0 && end[1] !== 0) {
      // left side
      match = getAdjacentContour(
        contours,
        (contour) => contour[0][0] === 0 && contour[0][1] < end[1], // left side, below end
        (a, b) => b[0][1] - a[0][1] // prefer positions to the top
      );
      corner = [0, 0]; // bottom left corner
    } else if (end[1] === 0 && end[0] !== dx - 1) {
      // bottom side
      match = getAdjacentContour(
        contours,
        (contour) => contour[0][1] === 0 && contour[0][0] > end[0], // bottom side, right of end
        (a, b) => a[0][0] - b[0][0] // prefer positions to the left
      );
      corner = [dx - 1, 0]; // bottom right corner
    } else if (end[0] === dx - 1 && end[1] !== dy - 1) {
      // right side
      match = getAdjacentContour(
        contours,
        (contour) => contour[0][0] === dx - 1 && contour[0][1] > end[1], // right side, above end
        (a, b) => a[0][1] - b[0][1] // prefer positions to the bottom
      );
      corner = [dx - 1, dy - 1]; // top right corner
    } else if (end[1] === dy - 1 && end[0] !== 0) {
      // top side
      match = getAdjacentContour(
        contours,
        (contour) => contour[0][1] === dy - 1 && contour[0][0] < end[0], // top side, left of end
        (a, b) => b[0][0] - a[0][0] // prefer positions to the right
      );
      corner = [0, dy - 1]; // top left corner
    } else {
      throw new Error("Contour not closed but is not along an edge");
    }

    if (match === -1) {
      // we did not match a contour on this side, so we add a point in the corner to
      // continue creating our linestring in counterclockwise order. The next
      // run of the loop will continue trying to assemble the current contour on the next side.
      if (++cornersAdded > 4) {
        throw new Error("Unable to close contour ring along grid boundary");
      }
      contour.push(corner);
    } else if (match === 0) {
      // We looped back to a contour, and it was ourself. That means that we finished closing the ring.
      // Add the contour to the result and remove it from the contours list to start working
      // on the next contour.
      contour.push([contour[0][0], contour[0][1]]);
      result.push(contour);
      contours.shift();
      cornersAdded = 0;
    } else {
      // We matched a contour, but it is not the one we're currently closing.
      // That means that we get to add its points to our own, and remove that contour entirely.
      // On the next loop, we'll continue trying to close the same contour, but this time from
      // the final Position in contour will be the end of contours[match].
      const matchedContour = contours[match];
      contours.splice(match, 1);
      for (const p of matchedContour) {
        contour.push(p);
      }
      cornersAdded = 0;
    }
  }

  // Split pinched non-zero cycles and omit degenerate rings with < 4 positions
  const rings: Position[][] = [];
  for (const ring of result)
    rings.push(...splitPinchedRing(ring).filter((r) => r.length >= 4));
  return rings;
}

/**
 * Transform isobands of 2D grid to polygons for the map
 *
 * @private
 * @param {Array<any>} contours Contours
 * @param {Array<Array<number>>} matrix Grid Data
 * @param {Object} points Points by Latitude
 * @returns {Array<any>} contours
 */
function rescaleContours(
  contours: GroupedRings[],
  matrix: number[][],
  points: FeatureCollection<Point>
): GroupedRings[] {
  // get dimensions (on the map) of the original grid
  const splitLon = getAntimeridianSplit(points);
  const gridBbox = bbox(points); // [ minX, minY, maxX, maxY ]
  let x0 = gridBbox[0];
  let maxX = gridBbox[2];
  if (splitLon !== null) {
    x0 = Infinity;
    maxX = -Infinity;
    for (const feat of points.features) {
      const rawX = feat.geometry.coordinates[0];
      const x = rawX <= splitLon ? rawX + 360 : rawX;
      if (x < x0) x0 = x;
      if (x > maxX) maxX = x;
    }
  }
  const originalWidth = maxX - x0;
  const originalHeigth = gridBbox[3] - gridBbox[1];

  // get origin, which is the first point of the last row on the rectangular data on the map
  const y0 = gridBbox[1];
  // get number of cells per side
  const matrixWidth = matrix[0].length - 1;
  const matrixHeight = matrix.length - 1;
  // calculate the scaling factor between matrix and rectangular grid on the map
  const scaleX = originalWidth / matrixWidth;
  const scaleY = originalHeigth / matrixHeight;

  // resize and shift each point/line of the isobands
  return contours.map(function (contour) {
    contour.groupedRings = (contour.groupedRings as Position[][][]).map(
      function (lineRingSet) {
        return lineRingSet.map(function (lineRing) {
          return lineRing.map((point: Position) => [
            point[0] * scaleX + x0,
            point[1] * scaleY + y0,
          ]);
        });
      }
    );

    return contour;
  });
}

/*  utility functions */

/**
 * Returns an array of coordinates (of LinearRings) in descending order by area
 *
 * @private
 * @param {Array<LineString>} ringsCoords array of closed LineString
 * @returns {Array} array of the input LineString ordered by area
 */
function orderByArea(ringsCoords: Position[][]): Position[][] {
  const ringsWithArea = ringsCoords.map(function (coords) {
    // associate each lineRing with its area
    return { ring: coords, area: area(polygon([coords])) };
  });
  ringsWithArea.sort(function (a, b) {
    // bigger --> smaller
    return b.area - a.area;
  });
  // create a new array of linearRings coordinates ordered by their area
  return ringsWithArea.map(function (x) {
    return x.ring;
  });
}

/**
 * Returns an array of arrays of coordinates, each representing
 * a set of (coordinates of) nested LinearRings,
 * i.e. the first ring contains all the others
 *
 * @private
 * @param {Array} orderedLinearRings array of coordinates (of LinearRings) in descending order by area
 * @returns {Array<Array>} Array of coordinates of nested LinearRings
 */
function groupNestedRings(orderedLinearRings: Position[][]): Position[][][] {
  // create a list of the (coordinates of) LinearRings
  const lrList = orderedLinearRings.map((lr) => ({
    lrCoordinates: lr,
    area2: ringArea2(lr),
    grouped: false,
  }));
  const holeIdx = lrList
    .map((_, i) => i)
    .filter((i) => lrList[i].area2 <= 0)
    .sort((a, b) => Math.abs(lrList[b].area2) - Math.abs(lrList[a].area2));
  const groupedLinearRingsCoords: Position[][][] = [];

  for (let pass = 0; pass < 2 && !allGrouped(lrList); pass++) {
    for (let i = 0; i < lrList.length; i++) {
      const outer = lrList[i];
      if (outer.grouped || (pass === 0 && outer.area2 <= 0)) continue;
      // create new group starting with the larger not already grouped ring
      const outerMostPoly = polygon([outer.lrCoordinates]);
      const accepted: number[] = [];
      outer.grouped = true;
      // group all the rings contained by the outermost ring
      OUTER: for (const j of pass === 0 ? holeIdx : []) {
        const cand = lrList[j];
        if (!cand.grouped && -cand.area2 <= outer.area2 * (1 + 1e-12)) {
          const lrPoly = polygon([cand.lrCoordinates]);
          if (isInside(lrPoly, outerMostPoly)) {
            // we cannot group any linear rings that are contained in hole rings for this group
            for (const k of accepted) {
              if (isInside(lrPoly, polygon([lrList[k].lrCoordinates])))
                continue OUTER;
            }
            accepted.push(j);
            cand.grouped = true;
          }
        }
      }
      accepted.sort((a, b) => a - b);
      groupedLinearRingsCoords.push([
        outer.lrCoordinates,
        ...accepted.map((j) => lrList[j].lrCoordinates),
      ]);
    }
  }
  return groupedLinearRingsCoords;
}

/**
 * @private
 * @param {Polygon} testPolygon polygon of interest
 * @param {Polygon} targetPolygon polygon you want to compare with
 * @returns {boolean} true if test-Polygon is inside target-Polygon
 */
function isInside(
  testPolygon: Feature<Polygon>,
  targetPolygon: Feature<Polygon>
): boolean {
  const points = explode(testPolygon);
  for (let i = 0; i < points.features.length; i++) {
    if (!booleanPointInPolygon(points.features[i], targetPolygon)) {
      return false;
    }
  }
  return true;
}

/**
 * @private
 * @param {Array<Object>} list list of objects which might contain the 'group' attribute
 * @returns {boolean} true if all the objects in the list are marked as grouped
 */
function allGrouped(
  list: { grouped: boolean; lrCoordinates: Position[] }[]
): boolean {
  for (let i = 0; i < list.length; i++) {
    if (list[i].grouped === false) {
      return false;
    }
  }
  return true;
}

/**
 * Utility function to help close contours into rings
 *
 * @private
 * @param contours The list of contours
 * @param test Return true if a contour is a candidate for being joined
 * @param sort Compare two candidates, returning a positive number will swap the best match from a to b
 * @returns An index of the contour to join, or -1 if no contour was found
 */
function getAdjacentContour(
  contours: Position[][],
  test: (contour: Position[]) => boolean,
  sort: (a: Position[], b: Position[]) => number
): number {
  let match = -1;
  for (let j = 0; j < contours.length; j++) {
    if (test(contours[j])) {
      if (match === -1 || sort(contours[match], contours[j]) > 0) {
        match = j;
      }
    }
  }

  return match;
}

// Build counterclockwise outer ring of the matrix grid
function createGridBorderRing(dx: number, dy: number): Position[] {
  return [
    [0, 0],
    [dx - 1, 0],
    [dx - 1, dy - 1],
    [0, dy - 1],
    [0, 0],
  ];
}

// Pick next segment at contour end/start; take sharpest left turn at pinch vertices
function pickSegment(segs: Position[][], c: Position[], end: boolean): number {
  const pt = c[end ? c.length - 1 : 0];
  const s = end ? -1 : 1;
  let rx = 0,
    ry = 0;
  for (let k = end ? c.length - 2 : 1; k >= 0 && k < c.length; k += s) {
    rx = s * (c[k][0] - pt[0]);
    ry = s * (c[k][1] - pt[1]);
    if (rx || ry) break;
  }
  const ref = rx || ry ? Math.atan2(ry, rx) : NaN;
  let [first, best, nz, bestT] = [-1, -1, 0, -Infinity];
  for (let i = 0; i < segs.length; i++) {
    const [a, b] = segs[i];
    const m = end ? a : b;
    if (m[0] !== pt[0] || m[1] !== pt[1]) continue;
    if (first < 0) first = i;
    const cx = end ? b[0] - pt[0] : pt[0] - a[0];
    const cy = end ? b[1] - pt[1] : pt[1] - a[1];
    if ((!cx && !cy) || (++nz && Number.isNaN(ref))) continue;
    let d =
      rx === -cx && ry === -cy ? -Math.PI : -s * (Math.atan2(cy, cx) - ref);
    if (d >= Math.PI) d -= 2 * Math.PI;
    else if (d < -Math.PI) d += 2 * Math.PI;
    if (d > bestT) [bestT, best] = [d, i];
  }
  return nz > 1 && best >= 0 ? best : first;
}

// Split closed walks at pinch vertices and strip zero-area spikes from CW holes
function splitPinchedRing(ring: Position[], dropZero = false): Position[][] {
  const out: Position[][] = [];
  const stack: Position[] = [];
  const seen = new Map<string, number[]>();
  const emit = (r: Position[], a: number) =>
    out.push(...(a < 0 && !dropZero ? splitPinchedRing(r, true) : [r]));
  for (let i = 0; i < ring.length - 1; i++) {
    const p = ring[i];
    const k = `${p[0]},${p[1]}`;
    const prev = seen.get(k)?.at(-1);
    if (prev !== undefined && stack.length - prev >= (dropZero ? 2 : 3)) {
      const sub = [...stack.slice(prev), p];
      const a = ringArea2(sub);
      if (a || (dropZero && sub.some((q) => q[0] !== p[0] || q[1] !== p[1]))) {
        if (a) emit(sub, a);
        for (let j = prev + 1; j < stack.length; j++) {
          const jk = `${stack[j][0]},${stack[j][1]}`;
          const js = seen.get(jk);
          if (js && js.length > 1) js.pop();
          else seen.delete(jk);
        }
        stack.length = prev + 1;
        continue;
      }
    }
    const ks = seen.get(k);
    if (ks) ks.push(stack.length);
    else seen.set(k, [stack.length]);
    stack.push(p);
  }
  stack.push(ring[ring.length - 1]);
  const remA = stack.length >= 4 ? ringArea2(stack) : 0;
  if (remA) emit(stack, remA);
  if (!out.length) return dropZero || ringArea2(ring) < 0 ? [] : [ring];
  if (out.length > 1 || dropZero) return out;
  const [qx, qy] = out[0][0];
  const sp = remA
    ? out[0].length < ring.length
    : out[0].length + stack.length - 1 < ring.length ||
      stack.some((p) => p[0] !== qx || p[1] !== qy);
  return sp ? out : [ring];
}

// Twice the planar signed shoelace area of a closed ring (positive = CCW; 0 under roundoff)
function ringArea2(ring: Position[]): number {
  const x0 = ring[0][0];
  let [sum, comp, err] = [0, 0, 0];
  for (let i = 0; i < ring.length - 1; i++) {
    const term =
      (ring[i][0] - x0 + (ring[i + 1][0] - x0)) * (ring[i + 1][1] - ring[i][1]);
    const t = sum + term;
    comp += Math.abs(sum) >= Math.abs(term) ? sum - t + term : term - t + sum;
    sum = t;
    err += Math.abs(term);
  }
  const s = sum + comp;
  return Math.abs(s) <= err * 8 * Number.EPSILON ? 0 : s;
}

// True when the grid lies inside [lowerBand, upperBand), handling 1-ULP collapsed segments
function isFullBand(
  matrix: ReadonlyArray<ReadonlyArray<number>>,
  lowerBand: number,
  upperBand: number,
  prev: ReadonlyArray<Position[]>,
  curr: ReadonlyArray<Position[]>
): boolean {
  let allIn = true;
  let hasStrictBelow = false;
  for (const row of matrix) {
    for (const v of row) {
      if (!(v >= lowerBand && v <= upperBand)) allIn = false;
      else if (v < upperBand) hasStrictBelow = true;
    }
  }
  if (allIn) return hasStrictBelow;
  if (hasUncancelledSeg(prev) || hasUncancelledSeg(curr)) return false;
  for (let y = 0; y < matrix.length - 1; y++) {
    for (let x = 0; x < matrix[0].length - 1; x++) {
      const avg =
        matrix[y][x] * 0.25 +
        matrix[y][x + 1] * 0.25 +
        matrix[y + 1][x] * 0.25 +
        matrix[y + 1][x + 1] * 0.25;
      if (!(avg >= lowerBand && avg < upperBand)) return false;
    }
  }
  return true;
}

const segKey = (a: Position, b: Position) => `${a[0]},${a[1]}|${b[0]},${b[1]}`;

// True when non-zero segments remain after cancelling exact opposites within one threshold
function hasUncancelledSeg(s: ReadonlyArray<Position[]>): boolean {
  const bal = new Map<string, number>();
  for (const [a, b] of s) {
    if (a[0] === b[0] && a[1] === b[1]) continue;
    const fwd = a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
    const k = fwd ? segKey(a, b) : segKey(b, a);
    const v = (bal.get(k) || 0) + (fwd ? 1 : -1);
    if (v) bal.set(k, v);
    else bal.delete(k);
  }
  return bal.size > 0;
}

// Cancel exact opposite non-zero-length segments between adjacent thresholds
function mergeBandSegments(
  prev: Position[][],
  rev: Position[][]
): Position[][] {
  const revIdx = new Map<string, number[]>();
  for (let i = 0; i < rev.length; i++) {
    const [a, b] = rev[i];
    if (a[0] === b[0] && a[1] === b[1]) continue;
    const k = segKey(b, a);
    const list = revIdx.get(k);
    if (list) list.push(i);
    else revIdx.set(k, [i]);
  }
  const skip = new Set<number>();
  const merged = prev.filter(([a, b]) => {
    const list = revIdx.get(segKey(a, b));
    if (!list?.length) return true;
    skip.add(list.pop()!);
    return false;
  });
  return merged.concat(rev.filter((_, i) => !skip.has(i)));
}

export { isobands };
export default isobands;
