import {
  Feature,
  FeatureCollection,
  GeoJsonProperties,
  Geometry,
  Point,
  Position,
} from "geojson";
import { convex } from "@turf/convex";
import { centroid } from "@turf/centroid";
import { AllGeoJSON, featureCollection, point } from "@turf/helpers";
import { getCoord } from "@turf/invariant";

type GeoJSONInput =
  | Feature<Geometry | null, unknown>
  | FeatureCollection<Geometry | null, unknown>
  | Geometry
  | null
  | undefined;

type Inspection = { hasValidCoord: boolean; needsSanitize: boolean };

// Higham floating-point rounding bound for shoelace collinearity and zero-area checks (~1.42e-14).
const COLLINEAR_EPS = 64 * Number.EPSILON;

function isValidPos(c: unknown): c is Position {
  return (
    Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "number"
  );
}

// Computes raw signed (2*area, 6*Mx, 6*My) and summed absolute edge terms of a
// single ring translated by (tx, ty). Automatically closes unclosed 3+ rings.
function ringMoments(
  ring: Position[],
  tx: number,
  ty: number
): { twoArea: number; sixMx: number; sixMy: number; absAreaSum: number } {
  if (!Array.isArray(ring) || ring.length < 3) {
    return { twoArea: 0, sixMx: 0, sixMy: 0, absAreaSum: 0 };
  }
  const last = ring.length - 1;
  if (!isValidPos(ring[0]) || !isValidPos(ring[last])) {
    return { twoArea: 0, sixMx: 0, sixMy: 0, absAreaSum: 0 };
  }
  const isClosed = ring[0][0] === ring[last][0] && ring[0][1] === ring[last][1];
  const edgeCount = isClosed ? last : ring.length;
  if (edgeCount < 3) {
    return { twoArea: 0, sixMx: 0, sixMy: 0, absAreaSum: 0 };
  }

  let twoArea = 0;
  let sixMx = 0;
  let sixMy = 0;
  let absAreaSum = 0;
  let coordErrScale = 0;

  for (let i = 0; i < edgeCount; i++) {
    const pi = ring[i];
    const pj = ring[i + 1 === edgeCount ? 0 : i + 1];
    if (!isValidPos(pi) || !isValidPos(pj)) {
      return { twoArea: 0, sixMx: 0, sixMy: 0, absAreaSum: 0 };
    }
    const xi = pi[0] - tx;
    const yi = pi[1] - ty;
    const xj = pj[0] - tx;
    const yj = pj[1] - ty;
    const a = xi * yj - xj * yi;
    twoArea += a;
    absAreaSum += Math.abs(xi * yj) + Math.abs(xj * yi);
    coordErrScale +=
      (Math.abs(pi[0]) + Math.abs(pj[0])) * Math.abs(yj - yi) +
      (Math.abs(pi[1]) + Math.abs(pj[1])) * Math.abs(xj - xi);
    sixMx += (xi + xj) * a;
    sixMy += (yi + yj) * a;
  }

  return {
    twoArea,
    sixMx,
    sixMy,
    absAreaSum: Math.max(absAreaSum, coordErrScale),
  };
}

// Computes winding-invariant net (2*area, 6*Mx, 6*My) of a polygon with holes
// (exterior ring added as positive mass; all holes subtracted regardless of winding).
// Each hole is integrated around its own first vertex and shifted via the parallel-axis
// identity so small eccentric holes keep full precision and are never dropped as noise.
function polygonMoments(
  rings: Position[][],
  tx: number,
  ty: number
): { twoArea: number; sixMx: number; sixMy: number; absAreaSum: number } {
  if (!Array.isArray(rings) || rings.length === 0) {
    return { twoArea: 0, sixMx: 0, sixMy: 0, absAreaSum: 0 };
  }
  const outer = ringMoments(rings[0], tx, ty);
  const outerSign = outer.twoArea < 0 ? -1 : 1;
  let netTwoArea = outerSign * outer.twoArea;
  let netSixMx = outerSign * outer.sixMx;
  let netSixMy = outerSign * outer.sixMy;
  let absAreaSum = Math.max(netTwoArea, outer.absAreaSum);

  for (let r = 1; r < rings.length; r++) {
    const holeRing = rings[r];
    if (
      !Array.isArray(holeRing) ||
      holeRing.length < 3 ||
      !isValidPos(holeRing[0])
    ) {
      continue;
    }
    const [htx, hty] = holeRing[0];
    if (!Number.isFinite(htx) || !Number.isFinite(hty)) continue;
    const hole = ringMoments(holeRing, htx, hty);
    if (!(Math.abs(hole.twoArea) > hole.absAreaSum * COLLINEAR_EPS)) continue;
    const holeSign = hole.twoArea < 0 ? -1 : 1;
    const holeAbsTwoArea = holeSign * hole.twoArea;
    const holeSixMxRel = hole.sixMx + 3 * hole.twoArea * (htx - tx);
    const holeSixMyRel = hole.sixMy + 3 * hole.twoArea * (hty - ty);
    absAreaSum += hole.absAreaSum;
    netTwoArea -= holeAbsTwoArea;
    netSixMx -= holeSign * holeSixMxRel;
    netSixMy -= holeSign * holeSixMyRel;
  }

  return { twoArea: netTwoArea, sixMx: netSixMx, sixMy: netSixMy, absAreaSum };
}

function scanCoordTree(
  node: unknown,
  depth: number,
  isRing: boolean,
  state: Inspection,
  out?: Position[]
): void {
  if (depth === 0) {
    if (isValidPos(node)) {
      state.hasValidCoord = true;
      if (out) out.push(node);
    } else state.needsSanitize = true;
    return;
  }
  if (!Array.isArray(node)) {
    state.needsSanitize = true;
    return;
  }
  let end = node.length;
  if (depth === 1 && isRing) {
    if (end === 1) state.needsSanitize = true;
    else if (out && end > 1) {
      const first = node[0];
      const last = node[end - 1];
      if (
        isValidPos(first) &&
        isValidPos(last) &&
        first[0] === last[0] &&
        first[1] === last[1]
      ) {
        end--;
      }
    }
  }
  for (let i = 0; i < end; i++) {
    scanCoordTree(node[i], depth - 1, isRing, state, out);
  }
}

// Single-pass scan validating geometry types, non-emptiness, and slow-path need;
// when `out` is provided, reuses the same walk to collect valid 2D coordinates.
function scanGeoJSON(
  node: GeoJSONInput,
  state: Inspection,
  out?: Position[]
): void {
  if (!node) return;
  if (node.type === "FeatureCollection" || node.type === "GeometryCollection") {
    const items =
      node.type === "FeatureCollection" ? node.features : node.geometries;
    if (!Array.isArray(items)) {
      state.needsSanitize = true;
      return;
    }
    for (const item of items) {
      if (!item) state.needsSanitize = true;
      else scanGeoJSON(item, state, out);
    }
    return;
  }
  if (node.type === "Feature") {
    if (node.geometry) scanGeoJSON(node.geometry, state, out);
    return;
  }
  if (node.type === "Point") {
    scanCoordTree(node.coordinates, 0, false, state, out);
  } else if (node.type === "MultiPoint" || node.type === "LineString") {
    scanCoordTree(node.coordinates, 1, false, state, out);
  } else if (node.type === "MultiLineString") {
    scanCoordTree(node.coordinates, 2, false, state, out);
  } else if (node.type === "Polygon") {
    scanCoordTree(node.coordinates, 2, true, state, out);
  } else if (node.type === "MultiPolygon") {
    scanCoordTree(node.coordinates, 3, true, state, out);
  } else {
    throw new Error("Unknown Geometry Type");
  }
}

function fallbackCenter<P extends GeoJsonProperties>(
  input: AllGeoJSON,
  needsSanitize: boolean,
  useHull: boolean,
  properties?: P
): Feature<Point, P> {
  if (!needsSanitize) {
    const hull = useHull ? convex(input) : null;
    return hull
      ? centerOfMass(hull, { properties })
      : centroid(input, { properties });
  }
  const coords: Position[] = [];
  scanGeoJSON(input, { hasValidCoord: false, needsSanitize: false }, coords);
  if (useHull && coords.length >= 3) {
    const hull = convex(featureCollection(coords.map((c) => point(c))));
    if (hull) return centerOfMass(hull, { properties });
  }
  let x = 0;
  let y = 0;
  for (const [cx, cy] of coords) {
    x += cx;
    y += cy;
  }
  return point([x / coords.length, y / coords.length], properties);
}

/**
 * Takes any {@link Feature} or a {@link FeatureCollection} and returns its [center of mass](https://en.wikipedia.org/wiki/Center_of_mass) using this formula: [Centroid of Polygon](https://en.wikipedia.org/wiki/Centroid#Centroid_of_polygon).
 *
 * @function
 * @param {GeoJSON} geojson GeoJSON to be centered
 * @param {Object} [options={}] Optional Parameters
 * @param {Object} [options.properties={}] Translate Properties to Feature
 * @returns {Feature<Point>} the center of mass
 * @example
 * var polygon = turf.polygon([[[-81, 41], [-88, 36], [-84, 31], [-80, 33], [-77, 39], [-81, 41]]]);
 *
 * var center = turf.centerOfMass(polygon);
 *
 * //addToMap
 * var addToMap = [polygon, center]
 */
function centerOfMass<P extends GeoJsonProperties = GeoJsonProperties>(
  geojson:
    | Feature<Geometry | null, unknown>
    | FeatureCollection<Geometry | null, unknown>
    | Geometry,
  options: {
    properties?: P;
  } = {}
): Feature<Point, P> {
  if (!geojson) {
    throw new Error("geojson is required");
  }

  const target = geojson.type === "Feature" ? geojson.geometry : geojson;
  if (!target) {
    throw new Error("geojson must contain a valid geometry");
  }

  const info: Inspection = { hasValidCoord: false, needsSanitize: false };
  scanGeoJSON(target, info);
  if (!info.hasValidCoord) {
    throw new Error("geojson must contain at least one coordinate");
  }

  const input = geojson as AllGeoJSON;
  const props = options.properties;
  if (target.type === "FeatureCollection") {
    return fallbackCenter(input, info.needsSanitize, true, props);
  }

  switch (target.type) {
    case "Point":
      return point(getCoord(target), props);

    case "Polygon": {
      const rings = target.coordinates;
      // First, we neutralize the feature (set it around coordinates [0,0]) to prevent rounding errors
      // We take any point to translate all the points around 0
      const centre = fallbackCenter(input, info.needsSanitize, false, props);
      const [tx, ty] = centre.geometry.coordinates;

      if (rings.length === 1) {
        const m = ringMoments(rings[0], tx, ty);
        if (!(Math.abs(m.twoArea) > m.absAreaSum * COLLINEAR_EPS))
          return centre;
        const areaFactor = 1 / (6 * (m.twoArea * 0.5));
        const cx = tx + areaFactor * m.sixMx;
        const cy = ty + areaFactor * m.sixMy;
        return Number.isFinite(cx) && Number.isFinite(cy)
          ? point([cx, cy], props)
          : centre;
      }

      // Multi-ring polygon with holes: integrate each ring independently and
      // subtract all hole moments regardless of hole winding order.
      const m = polygonMoments(rings, tx, ty);
      if (!(m.twoArea > m.absAreaSum * COLLINEAR_EPS)) return centre;
      const invThreeArea = 1 / (3 * m.twoArea);
      const cx = tx + m.sixMx * invThreeArea;
      const cy = ty + m.sixMy * invThreeArea;
      return Number.isFinite(cx) && Number.isFinite(cy)
        ? point([cx, cy], props)
        : centre;
    }

    case "MultiPolygon": {
      const polys = target.coordinates;
      const centre = fallbackCenter(input, info.needsSanitize, false, props);
      const [tx, ty] = centre.geometry.coordinates;

      let totalArea = 0;
      let totalAbsArea = 0;
      let weightedX = 0;
      let weightedY = 0;

      for (let p = 0; p < polys.length; p++) {
        const poly = polys[p];
        if (
          !Array.isArray(poly) ||
          !Array.isArray(poly[0]) ||
          poly[0].length < 3 ||
          !isValidPos(poly[0][0])
        ) {
          continue;
        }
        // Local neutralization per member polygon avoids cancellation for small distant islands
        const [ltx, lty] = poly[0][0];
        if (!Number.isFinite(ltx) || !Number.isFinite(lty)) continue;
        const m = polygonMoments(poly, ltx, lty);
        if (!(m.twoArea > m.absAreaSum * COLLINEAR_EPS)) continue;
        const polyArea = m.twoArea * 0.5;
        const invThreeArea = 1 / (3 * m.twoArea);
        const pcx = ltx + m.sixMx * invThreeArea;
        const pcy = lty + m.sixMy * invThreeArea;
        if (!Number.isFinite(pcx) || !Number.isFinite(pcy)) continue;
        totalArea += polyArea;
        totalAbsArea += m.absAreaSum * 0.5;
        weightedX += polyArea * (pcx - tx);
        weightedY += polyArea * (pcy - ty);
      }

      if (!(totalArea > totalAbsArea * COLLINEAR_EPS)) return centre;
      const cx = tx + weightedX / totalArea;
      const cy = ty + weightedY / totalArea;
      return Number.isFinite(cx) && Number.isFinite(cy)
        ? point([cx, cy], props)
        : centre;
    }

    default:
      return fallbackCenter(input, info.needsSanitize, true, props);
  }
}

export { centerOfMass };
export default centerOfMass;
