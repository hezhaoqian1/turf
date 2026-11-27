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
import { AllGeoJSON, point } from "@turf/helpers";
import { getCoord } from "@turf/invariant";

// Computes raw signed (2*area, 6*Mx, 6*My) of a single ring translated by (tx, ty).
// Automatically closes unclosed rings with >= 3 positions without mutating input.
function ringMoments(
  ring: Position[],
  tx: number,
  ty: number
): { twoArea: number; sixMx: number; sixMy: number } {
  if (!Array.isArray(ring) || ring.length < 3) {
    return { twoArea: 0, sixMx: 0, sixMy: 0 };
  }
  const last = ring.length - 1;
  const isClosed = ring[0][0] === ring[last][0] && ring[0][1] === ring[last][1];
  const edgeCount = isClosed ? last : ring.length;
  if (edgeCount < 3) {
    return { twoArea: 0, sixMx: 0, sixMy: 0 };
  }

  let twoArea = 0;
  let sixMx = 0;
  let sixMy = 0;

  for (let i = 0; i < edgeCount; i++) {
    const pi = ring[i];
    const pj = ring[i + 1 === edgeCount ? 0 : i + 1];
    const xi = pi[0] - tx;
    const yi = pi[1] - ty;
    const xj = pj[0] - tx;
    const yj = pj[1] - ty;
    const a = xi * yj - xj * yi;
    twoArea += a;
    sixMx += (xi + xj) * a;
    sixMy += (yi + yj) * a;
  }

  return { twoArea, sixMx, sixMy };
}

// Computes winding-invariant net (2*area, 6*Mx, 6*My) of a polygon with holes
// (exterior ring added as positive mass; all holes subtracted regardless of winding).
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
  let absAreaSum = netTwoArea;

  for (let r = 1; r < rings.length; r++) {
    const hole = ringMoments(rings[r], tx, ty);
    if (hole.twoArea === 0) continue;
    const holeSign = hole.twoArea < 0 ? -1 : 1;
    const holeAbsTwoArea = holeSign * hole.twoArea;
    absAreaSum += holeAbsTwoArea;
    netTwoArea -= holeAbsTwoArea;
    netSixMx -= holeSign * hole.sixMx;
    netSixMy -= holeSign * hole.sixMy;
  }

  return { twoArea: netTwoArea, sixMx: netSixMx, sixMy: netSixMy, absAreaSum };
}

function hasAnyPolygonCoord(polys: Position[][][]): boolean {
  for (let p = 0; p < polys.length; p++) {
    const rings = polys[p];
    if (!Array.isArray(rings)) continue;
    for (let r = 0; r < rings.length; r++) {
      if (Array.isArray(rings[r]) && rings[r].length > 0) {
        return true;
      }
    }
  }
  return false;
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

  const input = geojson as AllGeoJSON;
  if (geojson.type === "FeatureCollection") {
    const hull = convex(input);
    if (hull) return centerOfMass(hull, { properties: options.properties });
    return centroid(input, { properties: options.properties });
  }

  const geom = geojson.type === "Feature" ? geojson.geometry : geojson;
  if (!geom) {
    throw new Error("geojson must contain a valid geometry");
  }

  switch (geom.type) {
    case "Point":
      return point(getCoord(geom), options.properties);

    case "Polygon": {
      const rings = geom.coordinates;
      if (!Array.isArray(rings) || !hasAnyPolygonCoord([rings])) {
        throw new Error("geojson must contain at least one coordinate");
      }

      // First, we neutralize the feature (set it around coordinates [0,0]) to prevent rounding errors
      // We take any point to translate all the points around 0
      const centre = centroid(input, { properties: options.properties });
      const translation = centre.geometry.coordinates;

      if (rings.length === 1) {
        const {
          twoArea: sArea,
          sixMx: sx,
          sixMy: sy,
        } = ringMoments(rings[0], translation[0], translation[1]);

        if (sArea === 0) {
          return centre;
        }
        const area = sArea * 0.5;
        const areaFactor = 1 / (6 * area);
        const cx = translation[0] + areaFactor * sx;
        const cy = translation[1] + areaFactor * sy;
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
          return centre;
        }
        return point([cx, cy], options.properties);
      }

      // Multi-ring polygon with holes: integrate each ring independently and
      // subtract all hole moments regardless of hole winding order.
      const moments = polygonMoments(rings, translation[0], translation[1]);
      if (!(moments.twoArea > moments.absAreaSum * 1e-12)) {
        return centre;
      }
      const invThreeArea = 1 / (3 * moments.twoArea);
      const cx = translation[0] + moments.sixMx * invThreeArea;
      const cy = translation[1] + moments.sixMy * invThreeArea;
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
        return centre;
      }
      return point([cx, cy], options.properties);
    }

    case "MultiPolygon": {
      const polys = geom.coordinates;
      if (!Array.isArray(polys) || !hasAnyPolygonCoord(polys)) {
        throw new Error("geojson must contain at least one coordinate");
      }

      const centre = centroid(input, { properties: options.properties });
      const translation = centre.geometry.coordinates;

      let totalArea = 0;
      let totalAbsArea = 0;
      let weightedX = 0;
      let weightedY = 0;

      for (let p = 0; p < polys.length; p++) {
        const poly = polys[p];
        if (
          !Array.isArray(poly) ||
          poly.length === 0 ||
          !Array.isArray(poly[0]) ||
          poly[0].length < 3 ||
          !Array.isArray(poly[0][0]) ||
          poly[0][0].length < 2
        ) {
          continue;
        }
        // Local neutralization per member polygon avoids cancellation for small distant islands
        const ltx = poly[0][0][0];
        const lty = poly[0][0][1];
        if (!Number.isFinite(ltx) || !Number.isFinite(lty)) {
          continue;
        }
        const moments = polygonMoments(poly, ltx, lty);
        if (!(moments.twoArea > moments.absAreaSum * 1e-12)) {
          continue;
        }
        const polyArea = moments.twoArea * 0.5;
        const invThreeArea = 1 / (3 * moments.twoArea);
        const pcx = ltx + moments.sixMx * invThreeArea;
        const pcy = lty + moments.sixMy * invThreeArea;
        if (!Number.isFinite(pcx) || !Number.isFinite(pcy)) {
          continue;
        }
        totalArea += polyArea;
        totalAbsArea += moments.absAreaSum * 0.5;
        weightedX += polyArea * (pcx - translation[0]);
        weightedY += polyArea * (pcy - translation[1]);
      }

      if (!(totalArea > totalAbsArea * 1e-12)) {
        return centre;
      }
      const cx = translation[0] + weightedX / totalArea;
      const cy = translation[1] + weightedY / totalArea;
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
        return centre;
      }
      return point([cx, cy], options.properties);
    }

    default: {
      // Not a polygon: Compute the convex hull and work with that
      const hull = convex(input);

      if (hull) return centerOfMass(hull, { properties: options.properties });
      // Hull is empty: fallback on the centroid
      return centroid(input, { properties: options.properties });
    }
  }
}

export { centerOfMass };
export default centerOfMass;
