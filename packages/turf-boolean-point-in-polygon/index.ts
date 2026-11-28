import pip from "point-in-polygon-hao";
import {
  BBox,
  Feature,
  MultiPolygon,
  Polygon,
  Position,
  GeoJsonProperties,
} from "geojson";
import { Coord } from "@turf/helpers";
import { getCoord, getGeom } from "@turf/invariant";

// http://en.wikipedia.org/wiki/Even%E2%80%93odd_rule
// modified from: https://github.com/substack/point-in-polygon/blob/master/index.js
// which was modified from http://www.ecse.rpi.edu/Homepages/wrf/Research/Short_Notes/pnpoly.html
/**
 * Takes a {@link Point} and a {@link Polygon} or {@link MultiPolygon} and determines if the point
 * resides inside the polygon. The polygon can be convex or concave. The function accounts for holes.
 *
 * @function
 * @param {Coord} point input point
 * @param {Feature<Polygon|MultiPolygon>} polygon input polygon or multipolygon
 * @param {Object} [options={}] Optional parameters
 * @param {boolean} [options.ignoreBoundary=false] True if polygon boundary should be ignored when determining if
 * the point is inside the polygon otherwise false.
 * @returns {boolean} `true` if the Point is inside the Polygon; `false` if the Point is not inside the Polygon
 * @example
 * var pt = turf.point([-77, 44]);
 * var poly = turf.polygon([[
 *   [-81, 41],
 *   [-81, 47],
 *   [-72, 47],
 *   [-72, 41],
 *   [-81, 41]
 * ]]);
 *
 * turf.booleanPointInPolygon(pt, poly);
 * //= true
 */
function booleanPointInPolygon<
  G extends Polygon | MultiPolygon,
  P extends GeoJsonProperties = GeoJsonProperties,
>(
  point: Coord,
  polygon: Feature<G, P> | G,
  options: {
    ignoreBoundary?: boolean;
  } = {}
) {
  // validation
  if (!point) {
    throw new Error("point is required");
  }
  if (!polygon) {
    throw new Error("polygon is required");
  }

  const pt = getCoord(point);
  const geom = getGeom(polygon);
  if (!geom) {
    return false;
  }

  const type: string = geom.type;
  if (type !== "Polygon" && type !== "MultiPolygon") {
    throw new Error("polygon must be a Polygon or MultiPolygon");
  }

  if (pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
    return false;
  }

  const bbox = polygon.bbox ?? geom.bbox;

  // Quick elimination if point is not inside bbox
  if (bbox && inBBox(pt, bbox) === false) {
    return false;
  }

  const polys: Position[][][] =
    geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
  if (!Array.isArray(polys)) {
    return false;
  }

  const splitLon = getAntimeridianSplitLon(bbox);
  const testPt =
    splitLon !== null && pt[0] < splitLon ? [pt[0] + 360, pt[1]] : pt;

  for (let i = 0; i < polys.length; ++i) {
    const candidate = preparePolygonRings(polys[i]);
    if (!candidate) {
      continue;
    }

    const testRings =
      splitLon !== null
        ? shiftPolygonAntimeridian(candidate, splitLon)
        : candidate;
    const polyResult = pip(testPt, testRings);
    // If being on the boundary doesn't count, stay in the loop to see if we're inside another polygon
    // The RFC does not prevent polygons from overlapping; https://datatracker.ietf.org/doc/html/rfc7946#section-3.1.7
    if (polyResult === 0 && !options.ignoreBoundary) return true;
    // If point is in the polygon, exit early the loop
    else if (polyResult) return true;
  }

  return false;
}

// Validates a linear ring per RFC 7946 §3.1.6: rings with fewer than 3
// positions (or malformed endpoints) are treated as empty; 3+ position rings
// whose first and last XY coordinates differ throw the standard ring-closure
// error, while 3-position closed zero-area degenerate rings are safely ignored.
function isValidRing(ring: Position[]): boolean {
  if (!Array.isArray(ring) || ring.length < 3) {
    return false;
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (
    !Array.isArray(first) ||
    first.length < 2 ||
    !Array.isArray(last) ||
    last.length < 2
  ) {
    return false;
  }
  if (first[0] !== last[0] || first[1] !== last[1]) {
    throw new Error("First and last coordinates in a ring must be the same");
  }
  return ring.length >= 4;
}

// Validates a polygon's exterior ring and holes without allocating on normal
// inputs, lazily filtering out degenerate (< 4 position) holes only when present.
function preparePolygonRings(poly: Position[][]): Position[][] | null {
  if (!Array.isArray(poly) || poly.length === 0 || !isValidRing(poly[0])) {
    return null;
  }
  if (poly.length === 1) {
    return poly;
  }

  let candidate: Position[][] | null = null;
  for (let h = 1; h < poly.length; h++) {
    if (isValidRing(poly[h])) {
      if (candidate !== null) {
        candidate.push(poly[h]);
      }
    } else if (candidate === null) {
      candidate = poly.slice(0, h);
    }
  }
  return candidate ?? poly;
}

function parseBBox2D(bbox: BBox): [number, number, number, number] | null {
  const len = bbox.length;
  if (len !== 4 && len !== 6) {
    return null;
  }
  const minX = bbox[0];
  const minY = bbox[1];
  const maxX = len === 6 ? bbox[3] : bbox[2];
  const maxY = len === 6 ? bbox[4] : bbox[3];
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY)
  ) {
    return null;
  }
  return [minX, minY, maxX, maxY];
}

// Returns the excluded-gap midpoint for a valid RFC 7946 §5.2 antimeridian
// bbox (west > east within [-180, 180]), or null for normal bboxes.
function getAntimeridianSplitLon(bbox: BBox | undefined): number | null {
  if (!bbox) {
    return null;
  }
  const parsed = parseBBox2D(bbox);
  if (!parsed) {
    return null;
  }
  const [minX, , maxX] = parsed;
  if (minX > maxX && Math.abs(minX) <= 180 && Math.abs(maxX) <= 180) {
    return (minX + maxX) / 2;
  }
  return null;
}

function shiftRingAntimeridian(ring: Position[], splitLon: number): Position[] {
  let needsShift = false;
  for (let i = 0; i < ring.length; i++) {
    if (ring[i][0] < splitLon) {
      needsShift = true;
      break;
    }
  }
  if (!needsShift) {
    return ring;
  }
  const shifted = new Array<Position>(ring.length);
  for (let i = 0; i < ring.length; i++) {
    const c = ring[i];
    shifted[i] = c[0] < splitLon ? [c[0] + 360, c[1]] : c;
  }
  return shifted;
}

function shiftPolygonAntimeridian(
  rings: Position[][],
  splitLon: number
): Position[][] {
  let shifted: Position[][] | null = null;
  for (let r = 0; r < rings.length; r++) {
    const sRing = shiftRingAntimeridian(rings[r], splitLon);
    if (sRing !== rings[r]) {
      if (shifted === null) {
        shifted = rings.slice(0, r);
      }
      shifted.push(sRing);
    } else if (shifted !== null) {
      shifted.push(sRing);
    }
  }
  return shifted ?? rings;
}

/**
 * inBBox
 *
 * @private
 * @param {Position} pt point [x,y]
 * @param {BBox} bbox BBox [west, south, east, north]
 * @returns {boolean} true/false if point is inside BBox
 */
function inBBox(pt: number[], bbox: BBox): boolean {
  const parsed = parseBBox2D(bbox);
  if (!parsed) {
    return true;
  }
  const [minX, minY, maxX, maxY] = parsed;
  if (pt[1] < minY || pt[1] > maxY) {
    return false;
  }
  // RFC 7946 §5.2 antimeridian-crossing bbox (west > east): covers both
  // east-unwrapped [minX, maxX + 360] and west-unwrapped [minX - 360, maxX].
  if (minX > maxX) {
    return (
      (pt[0] >= minX && pt[0] <= maxX + 360) ||
      (pt[0] >= minX - 360 && pt[0] <= maxX)
    );
  }
  return pt[0] >= minX && pt[0] <= maxX;
}

export { booleanPointInPolygon };
export default booleanPointInPolygon;
