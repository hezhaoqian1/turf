import {
  Feature,
  FeatureCollection,
  MultiPolygon,
  Polygon,
  Point,
  Position,
} from "geojson";
import { bbox as turfbbox } from "@turf/bbox";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import rbush from "rbush";

type BBox2D = [number, number, number, number];

type AmRingStatus =
  | "valid-am"
  | "valid-planar"
  | "degenerate"
  | "invalid"
  | "unclosed-am"
  | "unclosed-planar";

interface BBoxQuery {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface Entry {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  property: unknown;
  index: number;
}

/**
 * Merges a specified property from a FeatureCollection of points into a
 * FeatureCollection of polygons. Given an `inProperty` on points and an `outProperty`
 * for polygons, this finds every point that lies within each polygon, collects the
 * `inProperty` values from those points, and adds them as an array to `outProperty`
 * on the polygon.
 *
 * @function
 * @param {FeatureCollection<Polygon>} polygons polygons with values on which to aggregate
 * @param {FeatureCollection<Point>} points points to be aggregated
 * @param {string} inProperty property to be nested from
 * @param {string} outProperty property to be nested into
 * @returns {FeatureCollection<Polygon>} polygons with properties listed based on `outField`
 * @example
 * var poly1 = turf.polygon([[[0,0],[10,0],[10,10],[0,10],[0,0]]]);
 * var poly2 = turf.polygon([[[10,0],[20,10],[20,20],[20,0],[10,0]]]);
 * var polyFC = turf.featureCollection([poly1, poly2]);
 * var pt1 = turf.point([5,5], {population: 200});
 * var pt2 = turf.point([1,3], {population: 600});
 * var pt3 = turf.point([14,2], {population: 100});
 * var pt4 = turf.point([13,1], {population: 200});
 * var pt5 = turf.point([19,7], {population: 300});
 * var pointFC = turf.featureCollection([pt1, pt2, pt3, pt4, pt5]);
 * var collected = turf.collect(polyFC, pointFC, 'population', 'values');
 * var values = collected.features[0].properties.values
 * //=values => [200, 600]
 *
 * //addToMap
 * var addToMap = [pointFC, collected]
 */
function collect(
  polygons: FeatureCollection<Polygon>,
  points: FeatureCollection<Point>,
  inProperty: string,
  outProperty: string
): FeatureCollection<Polygon> {
  if (!polygons || !Array.isArray(polygons.features)) {
    throw new Error("polygons must be a FeatureCollection");
  }
  if (!points || !Array.isArray(points.features)) {
    throw new Error("points must be a FeatureCollection");
  }

  const rtree = new rbush<Entry>(6);
  const treeItems: Entry[] = [];

  for (let i = 0; i < points.features.length; i++) {
    const item = points.features[i];
    if (!item || typeof item !== "object") {
      continue;
    }
    const geom = item.geometry;
    if (!geom || typeof geom !== "object" || geom.type !== "Point") {
      continue;
    }
    const coords = geom.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) {
      continue;
    }
    const x = coords[0];
    const y = coords[1];
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    ) {
      continue;
    }
    const props = item.properties;
    const property: unknown =
      props !== null &&
      props !== undefined &&
      typeof props === "object" &&
      Object.prototype.hasOwnProperty.call(props, inProperty)
        ? props[inProperty]
        : undefined;
    treeItems.push({
      minX: x,
      minY: y,
      maxX: x,
      maxY: y,
      property,
      index: i,
    });
  }

  const hasPoints = treeItems.length > 0;
  if (hasPoints) {
    rtree.load(treeItems);
  }

  const fcParsedBBox = hasPoints ? parseBBox2D(polygons.bbox) : null;
  const fcAmBBox: BBox2D | null =
    fcParsedBBox !== null && fcParsedBBox[0] > fcParsedBBox[2]
      ? fcParsedBBox
      : null;

  for (let i = 0; i < polygons.features.length; i++) {
    const poly = polygons.features[i];
    if (!poly || typeof poly !== "object") {
      continue;
    }
    if (!poly.properties) {
      poly.properties = {};
    }
    const values: unknown[] = [];
    const geom = poly.geometry;
    if (hasPoints && geom && typeof geom === "object") {
      const ownBBox = parseBBox2D(geom.bbox) ?? parseBBox2D(poly.bbox);
      const effectiveBBox = ownBBox ?? fcAmBBox;
      const queries = getSearchBBoxes(poly, effectiveBBox);
      if (queries.length > 0) {
        const evalPoly: Feature<Polygon | MultiPolygon> =
          ownBBox === null && fcAmBBox !== null
            ? {
                type: "Feature",
                properties: null,
                geometry: geom,
                bbox: fcAmBBox,
              }
            : poly;
        const matched: Entry[] = [];
        let ordered = true;
        let lastIndex = -1;
        for (let q = 0; q < queries.length; q++) {
          const potentialPoints = rtree.search(queries[q]);
          for (let j = 0; j < potentialPoints.length; j++) {
            const pt = potentialPoints[j];
            if (booleanPointInPolygon([pt.minX, pt.minY], evalPoly)) {
              if (pt.index < lastIndex) {
                ordered = false;
              }
              lastIndex = pt.index;
              matched.push(pt);
            }
          }
        }
        if (!ordered) {
          matched.sort((a, b) => a.index - b.index);
        }
        for (let j = 0; j < matched.length; j++) {
          values.push(matched[j].property);
        }
      }
    }
    setOwnProperty(poly.properties, outProperty, values);
  }

  return polygons;
}

function setOwnProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void {
  if (key === "__proto__") {
    Object.defineProperty(target, "__proto__", {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

function parseBBox2D(bbox: unknown): BBox2D | null {
  if (!Array.isArray(bbox)) {
    return null;
  }
  const len = bbox.length;
  if (len !== 4 && len !== 6) {
    return null;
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
    return null;
  }
  if (minX > maxX && (Math.abs(minX) > 180 || Math.abs(maxX) > 180)) {
    return null;
  }
  return [minX, minY, maxX, maxY];
}

function isFinitePos(pos: unknown): pos is Position {
  return (
    Array.isArray(pos) &&
    pos.length >= 2 &&
    typeof pos[0] === "number" &&
    typeof pos[1] === "number" &&
    Number.isFinite(pos[0]) &&
    Number.isFinite(pos[1])
  );
}

// Exact comparison of finite x against exact(bound + shift) via Knuth TwoSum.
// Safe from overflow/underflow since |bound| <= 180 and |shift| === 360.
function cmpToShifted(x: number, bound: number, shift: number): -1 | 0 | 1 {
  const s = bound + shift;
  const bb = s - bound;
  const err = bound - (s - bb) + (shift - bb);
  if (x !== s) {
    return x < s ? -1 : 1;
  }
  return err > 0 ? -1 : err < 0 ? 1 : 0;
}

function fitsAntimeridianX(x: number, minX: number, maxX: number): boolean {
  return (
    (x >= minX && cmpToShifted(x, maxX, 360) <= 0) ||
    (x <= maxX && cmpToShifted(x, minX, -360) >= 0)
  );
}

function classifyRingAm(
  ring: unknown,
  minX: number,
  maxX: number
): AmRingStatus {
  if (!Array.isArray(ring)) {
    return "invalid";
  }
  const len = ring.length;
  let firstX = 0;
  let firstY = 0;
  let lastX = 0;
  let lastY = 0;
  let fitsAm = true;
  for (let i = 0; i < len; i++) {
    const pos: unknown = ring[i];
    if (!isFinitePos(pos)) {
      return "invalid";
    }
    if (fitsAm && !fitsAntimeridianX(pos[0], minX, maxX)) {
      fitsAm = false;
    }
    if (i === 0) {
      firstX = pos[0];
      firstY = pos[1];
    }
    if (i === len - 1) {
      lastX = pos[0];
      lastY = pos[1];
    }
  }
  if (len < 3) {
    return "degenerate";
  }
  if (firstX !== lastX || firstY !== lastY) {
    return fitsAm ? "unclosed-am" : "unclosed-planar";
  }
  if (len < 4) {
    return "degenerate";
  }
  return fitsAm ? "valid-am" : "valid-planar";
}

function checkAntimeridianFit(
  geom: Polygon | MultiPolygon,
  minX: number,
  maxX: number
): "am" | "planar" | "empty" {
  const rawPolys: unknown =
    geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
  if (!Array.isArray(rawPolys)) {
    return "empty";
  }
  let validPolyCount = 0;
  let allFit = true;
  for (let p = 0; p < rawPolys.length; p++) {
    const rawPoly: unknown = rawPolys[p];
    if (!Array.isArray(rawPoly) || rawPoly.length === 0) {
      continue;
    }
    const outerStatus = classifyRingAm(rawPoly[0], minX, maxX);
    if (outerStatus === "unclosed-am") {
      return "am";
    }
    if (outerStatus === "unclosed-planar") {
      return "planar";
    }
    let polyValid =
      outerStatus === "valid-am" || outerStatus === "valid-planar";
    let polyFitsAm = outerStatus === "valid-am";
    for (let h = 1; h < rawPoly.length; h++) {
      const holeStatus = classifyRingAm(rawPoly[h], minX, maxX);
      if (holeStatus === "unclosed-am") {
        return "am";
      }
      if (holeStatus === "unclosed-planar") {
        return "planar";
      }
      if (holeStatus === "invalid") {
        polyValid = false;
      } else if (holeStatus === "valid-planar") {
        polyFitsAm = false;
      }
    }
    if (!polyValid) {
      continue;
    }
    validPolyCount++;
    if (!polyFitsAm) {
      allFit = false;
    }
  }
  if (validPolyCount === 0) {
    return "empty";
  }
  return allFit ? "am" : "planar";
}

function getSearchBBoxes(
  poly: Feature<Polygon | MultiPolygon>,
  parsedBBox: BBox2D | null
): BBoxQuery[] {
  const geom: Polygon | MultiPolygon | null | undefined = poly.geometry;
  if (!geom || typeof geom !== "object") {
    return [];
  }

  if (parsedBBox !== null) {
    const minX = parsedBBox[0];
    const minY = parsedBBox[1];
    const maxX = parsedBBox[2];
    const maxY = parsedBBox[3];
    if (minX <= maxX) {
      return [{ minX, minY, maxX, maxY }];
    }
    const geomType: string = geom.type;
    if (geomType === "Polygon" || geomType === "MultiPolygon") {
      const fit = checkAntimeridianFit(geom, minX, maxX);
      if (fit === "empty") {
        return [];
      }
      if (fit === "am") {
        return [
          { minX: minX - 360, minY, maxX, maxY },
          { minX, minY, maxX: maxX + 360, maxY },
        ];
      }
    }
  }

  const raw = turfbbox(poly, { recompute: true });
  const minX = raw[0];
  const minY = raw[1];
  const maxX = raw[2];
  const maxY = raw[3];
  if (minX <= maxX && minY <= maxY) {
    return [{ minX, minY, maxX, maxY }];
  }
  return [];
}

export { collect };
export default collect;
