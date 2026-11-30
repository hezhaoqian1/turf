import {
  Feature,
  FeatureCollection,
  Geometry,
  GeometryCollection,
  Position,
} from "geojson";
import { cleanCoords } from "@turf/clean-coords";
import { clone } from "@turf/clone";
import { geomEach } from "@turf/meta";
import { AllGeoJSON, isObject } from "@turf/helpers";
import { simplify as simplifyJS } from "./lib/simplify.js";

const F64_VIEW = new DataView(new ArrayBuffer(8));

/**
 * Simplifies the geometries in a GeoJSON object. Uses the 2d version of
 * [simplify-js](https://mourner.github.io/simplify-js/).
 *
 * @function
 * @param {GeoJSON} geojson GeoJSON object to be simplified
 * @param {Object} [options={}] Optional parameters
 * @param {number} [options.tolerance=1] Simplification tolerance
 * @param {boolean} [options.highQuality=false] Produce a higher-quality simplification using a slower algorithm
 * @param {boolean} [options.mutate=false] Allow GeoJSON input to be mutated (significant performance improvement if true)
 * @returns {GeoJSON} Simplified GeoJSON
 * @example
 * const geojson = turf.polygon([[
 *   [-70.603637, -33.399918],
 *   [-70.614624, -33.395332],
 *   [-70.639343, -33.392466],
 *   [-70.659942, -33.394759],
 *   [-70.683975, -33.404504],
 *   [-70.697021, -33.419406],
 *   [-70.701141, -33.434306],
 *   [-70.700454, -33.446339],
 *   [-70.694274, -33.458369],
 *   [-70.682601, -33.465816],
 *   [-70.668869, -33.472117],
 *   [-70.646209, -33.473835],
 *   [-70.624923, -33.472117],
 *   [-70.609817, -33.468107],
 *   [-70.595397, -33.458369],
 *   [-70.587158, -33.442901],
 *   [-70.587158, -33.426283],
 *   [-70.590591, -33.414248],
 *   [-70.594711, -33.406224],
 *   [-70.603637, -33.399918]
 * ]]);
 * const result0_01 = turf.simplify(geojson, {tolerance: 0.01 });
 * const result0_005 = turf.simplify(geojson, {tolerance: 0.005 });
 *
 * //addToMap
 * const addToMap = [geojson, result0_01, result0_005]
 */
function simplify<T extends AllGeoJSON>(
  geojson: T,
  options: {
    tolerance?: number;
    highQuality?: boolean;
    mutate?: boolean;
  } = {}
): T {
  // Optional parameters
  options = options ?? {};
  if (!isObject(options)) throw new Error("options is invalid");
  const tolerance = options.tolerance === undefined ? 1 : options.tolerance;
  const highQuality = options.highQuality ?? false;
  const mutate = options.mutate ?? false;

  if (!geojson) throw new Error("geojson is required");
  if (
    typeof tolerance !== "number" ||
    !Number.isFinite(tolerance) ||
    tolerance < 0
  ) {
    throw new Error("invalid tolerance");
  }
  if (typeof highQuality !== "boolean") {
    throw new Error("highQuality must be a boolean");
  }
  if (typeof mutate !== "boolean") {
    throw new Error("mutate must be a boolean");
  }

  // Clone geojson to avoid side effects
  if (mutate !== true) geojson = cloneGeoJSON(geojson);

  geomEach(geojson, function (geom) {
    simplifyGeom(geom, tolerance, highQuality);
  });
  return geojson;
}

// Detects null/undefined entries inside any GeometryCollection so cloning stays null-safe.
function hasNullInGeometryCollection(geojson: unknown): boolean {
  if (!geojson || typeof geojson !== "object") return false;
  const obj = geojson as {
    type?: unknown;
    features?: unknown[];
    geometry?: unknown;
    geometries?: unknown[];
  };
  if (obj.type === "FeatureCollection" && Array.isArray(obj.features)) {
    for (let i = 0; i < obj.features.length; i++) {
      if (hasNullInGeometryCollection(obj.features[i])) return true;
    }
    return false;
  }
  if (obj.type === "Feature") {
    return hasNullInGeometryCollection(obj.geometry);
  }
  if (obj.type === "GeometryCollection" && Array.isArray(obj.geometries)) {
    for (let i = 0; i < obj.geometries.length; i++) {
      const g = obj.geometries[i];
      if (g === null || g === undefined || hasNullInGeometryCollection(g)) {
        return true;
      }
    }
  }
  return false;
}

// Clones a Geometry (including nested GeometryCollections containing null members).
function cloneGeometrySafe(geometry: Geometry | null): Geometry | null {
  if (geometry === null || geometry === undefined) return geometry;
  if (geometry.type === "GeometryCollection") {
    const cloned: GeometryCollection = {
      type: "GeometryCollection",
      geometries: geometry.geometries.map((g) =>
        cloneGeometrySafe(g as Geometry | null)
      ) as Geometry[],
    };
    if (geometry.bbox) {
      cloned.bbox = geometry.bbox;
    }
    return cloned;
  }
  return clone(geometry);
}

// Clones any GeoJSON safely, delegating to @turf/clone except for null-containing GeometryCollections.
function cloneGeoJSON<T extends AllGeoJSON>(geojson: T): T {
  if (!hasNullInGeometryCollection(geojson)) {
    return clone(geojson);
  }
  if (geojson.type === "FeatureCollection") {
    const placeholderFc: FeatureCollection = { ...geojson, features: [] };
    const clonedFc = clone(placeholderFc);
    clonedFc.features = geojson.features.map((f) => cloneGeoJSON(f));
    return clonedFc as T;
  }
  if (geojson.type === "Feature") {
    const placeholder: Feature<Geometry> = {
      ...geojson,
      geometry: { type: "Point", coordinates: [0, 0] },
    };
    const clonedFeat = clone(placeholder);
    clonedFeat.geometry = cloneGeometrySafe(geojson.geometry) as Geometry;
    return clonedFeat as T;
  }
  if (geojson.type === "GeometryCollection") {
    return cloneGeometrySafe(geojson) as T;
  }
  return clone(geojson);
}

/**
 * Simplifies a feature's coordinates
 *
 * @private
 * @param {Geometry} geometry to be simplified
 * @param {number} [tolerance=1] simplification tolerance
 * @param {boolean} [highQuality=false] whether or not to spend more time to create a higher-quality simplification with a different algorithm
 * @returns {Geometry} output
 */
function simplifyGeom(
  geometry: Geometry | null,
  tolerance: number,
  highQuality: boolean
) {
  if (!geometry) return geometry;

  const type = geometry.type;

  // "unsimplyfiable" geometry types
  if (type === "Point" || type === "MultiPoint") return geometry;

  if (type === "GeometryCollection") {
    for (let i = 0; i < geometry.geometries.length; i++) {
      simplifyGeom(geometry.geometries[i], tolerance, highQuality);
    }
    return geometry;
  }

  // Remove any extra coordinates
  cleanCoords(geometry, { mutate: true });

  switch (type) {
    case "LineString":
      geometry.coordinates = simplifyJS(
        geometry.coordinates,
        tolerance,
        highQuality
      );
      break;
    case "MultiLineString":
      geometry.coordinates = geometry.coordinates.map((lines) =>
        simplifyJS(lines, tolerance, highQuality)
      );
      break;
    case "Polygon":
      geometry.coordinates = simplifyPolygon(
        geometry.coordinates,
        tolerance,
        highQuality
      );
      break;
    case "MultiPolygon":
      geometry.coordinates = geometry.coordinates.map((rings) =>
        simplifyPolygon(rings, tolerance, highQuality)
      );
      break;
  }

  return geometry;
}

/**
 * Simplifies the coordinates of a Polygon with simplify-js
 *
 * @private
 * @param {Array<number>} coordinates to be processed
 * @param {number} tolerance simplification tolerance
 * @param {boolean} highQuality whether or not to spend more time to create a higher-quality
 * @returns {Array<Array<Array<number>>>} simplified coords
 */
function simplifyPolygon(
  coordinates: Position[][],
  tolerance: number,
  highQuality: boolean
) {
  return coordinates.map(function (ring) {
    if (ring.length < 4) {
      throw new Error("invalid polygon");
    }
    const origSign = ringSignedAreaSign(ring);
    let ringTolerance = tolerance;
    let simpleRing = simplifyJS(ring, ringTolerance, highQuality);

    if (!isValidSimplifiedRing(simpleRing, origSign)) {
      const maxSpan = ringMaxSpan(ring);
      if (maxSpan === 0) {
        return ring;
      }
      if (Number.isFinite(maxSpan) && ringTolerance > maxSpan) {
        const logTol = Math.log(ringTolerance);
        const logDecay = Math.log(0.99);
        const steps = Math.floor((Math.log(maxSpan) - logTol) / logDecay);
        if (steps > 0) {
          ringTolerance = Math.exp(logTol + steps * logDecay);
        }
      }
    }

    // If simplified ring isn't valid (has been over simplified) reduce the
    // tolerance by 1% and try again.
    while (
      !isValidSimplifiedRing(simpleRing, origSign) &&
      ringTolerance >= Number.EPSILON
    ) {
      ringTolerance -= ringTolerance * 0.01;
      simpleRing = simplifyJS(ring, ringTolerance, highQuality);
    }

    // If ring wasn't able to be simplified in a valid way, return it unchanged.
    if (!isValidSimplifiedRing(simpleRing, origSign)) {
      return ring;
    }

    // Close the ring if it wasn't already.
    if (
      simpleRing[simpleRing.length - 1][0] !== simpleRing[0][0] ||
      simpleRing[simpleRing.length - 1][1] !== simpleRing[0][1]
    ) {
      simpleRing.push(simpleRing[0].slice());
    }
    return simpleRing;
  });
}

// Returns the bounding-box diagonal of a ring, an upper bound on all pairwise distances.
function ringMaxSpan(ring: Position[]): number {
  let minX = ring[0][0];
  let minY = ring[0][1];
  let maxX = minX;
  let maxY = minY;
  for (let i = 1; i < ring.length; i++) {
    const x = ring[i][0];
    const y = ring[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return Math.hypot(maxX - minX, maxY - minY);
}

// Verifies vertex validity and preserves non-zero signed area orientation of the original ring.
function isValidSimplifiedRing(
  ring: Position[],
  origSign: -1 | 0 | 1
): boolean {
  if (!checkValidity(ring)) return false;
  if (origSign !== 0) {
    return ringSignedAreaSign(ring) === origSign;
  }
  return true;
}

// Computes exact sign (+1 CCW, -1 CW, 0 zero area) of twice the ring's signed area.
// Uses origin-shifted float64 shoelace with a rigorous error bound and exact BigInt fallback.
function ringSignedAreaSign(ring: Position[]): -1 | 0 | 1 {
  const n = ring.length;
  if (n < 3) return 0;

  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let area2 = 0;
  let absSum = 0;

  for (let i = 1; i < n - 1; i++) {
    const ux = ring[i][0] - x0;
    const uy = ring[i][1] - y0;
    const vx = ring[i + 1][0] - x0;
    const vy = ring[i + 1][1] - y0;
    const p1 = ux * vy;
    const p2 = uy * vx;
    area2 += p1 - p2;
    absSum += Math.abs(p1) + Math.abs(p2);
  }

  const m = n - 2;
  if (
    absSum >= 1e-240 &&
    absSum <= 1e240 &&
    m < 1e7 &&
    Math.abs(area2) > (m + 8) * Number.EPSILON * absSum
  ) {
    return area2 > 0 ? 1 : -1;
  }

  return ringSignedAreaSignExact(ring);
}

// Extracts exact IEEE-754 dyadic rational [mantissa, exponent] representing mantissa * 2^exponent.
function floatToDyadic(x: number): [bigint, number] {
  if (x === 0) return [0n, 0];
  F64_VIEW.setFloat64(0, x, false);
  const bits = F64_VIEW.getBigUint64(0, false);
  const neg = bits >> 63n !== 0n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & 0xfffffffffffffn;
  const mag = expBits === 0 ? frac : (1n << 52n) | frac;
  const exp = expBits === 0 ? -1074 : expBits - 1075;
  return [neg ? -mag : mag, exp];
}

// Overflow/underflow-proof exact signed area sign via IEEE-754 dyadic BigInt arithmetic.
function ringSignedAreaSignExact(ring: Position[]): -1 | 0 | 1 {
  const n = ring.length;
  let minEx = Infinity;
  let minEy = Infinity;

  for (let i = 0; i < n; i++) {
    const x = ring[i][0];
    const y = ring[i][1];
    if (x !== 0) {
      const [, ex] = floatToDyadic(x);
      if (ex < minEx) minEx = ex;
    }
    if (y !== 0) {
      const [, ey] = floatToDyadic(y);
      if (ey < minEy) minEy = ey;
    }
  }

  if (minEx === Infinity || minEy === Infinity) return 0;

  const toAlignedX = (x: number): bigint => {
    if (x === 0) return 0n;
    const [m, e] = floatToDyadic(x);
    return m << BigInt(e - minEx);
  };
  const toAlignedY = (y: number): bigint => {
    if (y === 0) return 0n;
    const [m, e] = floatToDyadic(y);
    return m << BigInt(e - minEy);
  };

  const x0 = toAlignedX(ring[0][0]);
  const y0 = toAlignedY(ring[0][1]);
  let ux = toAlignedX(ring[1][0]) - x0;
  let uy = toAlignedY(ring[1][1]) - y0;
  let sum = 0n;

  for (let i = 1; i < n - 1; i++) {
    const vx = toAlignedX(ring[i + 1][0]) - x0;
    const vy = toAlignedY(ring[i + 1][1]) - y0;
    sum += ux * vy - uy * vx;
    ux = vx;
    uy = vy;
  }

  return sum > 0n ? 1 : sum < 0n ? -1 : 0;
}

/**
 * Returns true if ring has at least 3 coordinates and its first coordinate is the same as its last
 *
 * @private
 * @param {Array<number>} ring coordinates to be checked
 * @returns {boolean} true if valid
 */
function checkValidity(ring: Position[]) {
  if (ring.length < 3) return false;
  //if the last point is the same as the first, it's not a triangle
  return !(
    ring.length === 3 &&
    ring[2][0] === ring[0][0] &&
    ring[2][1] === ring[0][1]
  );
}

export { simplify };
export default simplify;
