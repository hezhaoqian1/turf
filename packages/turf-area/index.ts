import { Feature, FeatureCollection, Geometry, Position } from "geojson";
import { earthRadius } from "@turf/helpers";

/**
 * Calculates the geodesic area in square meters of one or more polygons.
 *
 * @function
 * @param {GeoJSON} geojson input polygon(s) as {@link Geometry}, {@link Feature}, or {@link FeatureCollection}
 * @returns {number} area in square meters
 * @example
 * var polygon = turf.polygon([[[125, -15], [113, -22], [154, -27], [144, -15], [125, -15]]]);
 *
 * var area = turf.area(polygon);
 *
 * //addToMap
 * var addToMap = [polygon]
 * polygon.properties.area = area
 */
function area(
  geojson:
    | Feature<Geometry | null, unknown>
    | FeatureCollection<Geometry | null, unknown>
    | Geometry
): number {
  if (!geojson) {
    return 0;
  }
  if (geojson.type === "Feature") {
    return calculateArea(geojson.geometry);
  }
  if (geojson.type === "FeatureCollection") {
    let total = 0;
    for (let i = 0; i < geojson.features.length; i++) {
      const feature = geojson.features[i];
      if (feature) {
        total += calculateArea(feature.geometry);
      }
    }
    return total;
  }
  return calculateArea(geojson);
}

/**
 * Calculate Area
 *
 * @private
 * @param {Geometry} geom GeoJSON Geometries
 * @returns {number} area
 */
function calculateArea(geom: Geometry | null): number {
  if (!geom) {
    return 0;
  }
  let total = 0;
  switch (geom.type) {
    case "Polygon":
      return polygonArea(geom.coordinates);
    case "MultiPolygon":
      for (let i = 0; i < geom.coordinates.length; i++) {
        total += polygonArea(geom.coordinates[i]);
      }
      return total;
    case "GeometryCollection":
      for (let i = 0; i < geom.geometries.length; i++) {
        total += calculateArea(geom.geometries[i]);
      }
      return total;
    case "Point":
    case "MultiPoint":
    case "LineString":
    case "MultiLineString":
      return 0;
  }
  return 0;
}

function polygonArea(coords: Position[][]): number {
  let total = 0;
  if (coords && coords.length > 0) {
    total += Math.abs(ringArea(coords[0]));
    for (let i = 1; i < coords.length; i++) {
      total -= Math.abs(ringArea(coords[i]));
    }
  }
  return total < 0 ? 0 : total;
}

/**
 * @private
 * A constant factor used to compute the area of a polygon.
 * It's derived from the square of the Earth's radius divided by 2.
 *
 * @type {number}
 */
const FACTOR = (earthRadius * earthRadius) / 2;

/**
 * @private
 * A constant used for converting degrees to radians.
 * Represents the ratio of PI to 180.
 *
 * @type {number}
 */
const PI_OVER_180 = Math.PI / 180;

const TWO_PI = 2 * Math.PI;
const FOUR_PI = 4 * Math.PI;
const SPHERE_RADIUS_SQ = earthRadius * earthRadius;

// Exact spherical excess area (Eriksson / D3-geo colatitude half-angle formula)
// anchored at the nearest pole for pole-enclosing geographic rings.
function polarRingArea(coords: Position[], n: number): number {
  let latSum = 0;
  for (let i = 0; i < n; i++) {
    latSum += coords[i][1];
  }
  const flip = latSum < 0 ? -1 : 1;

  let total = 0;
  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[i + 1 === n ? 0 : i + 1];
    let dLonDeg = p2[0] - p1[0];
    if (dLonDeg > 180) {
      dLonDeg -= 360;
    } else if (dLonDeg < -180) {
      dLonDeg += 360;
    }
    const dLon = dLonDeg * PI_OVER_180;
    const halfColat1 = ((90 - flip * p1[1]) * PI_OVER_180) / 2;
    const halfColat2 = ((90 - flip * p2[1]) * PI_OVER_180) / 2;
    const s1 = Math.sin(halfColat1);
    const c1 = Math.cos(halfColat1);
    const s2 = Math.sin(halfColat2);
    const c2 = Math.cos(halfColat2);
    const prod = s1 * s2;
    total +=
      2 * Math.atan2(prod * Math.sin(dLon), c1 * c2 + prod * Math.cos(dLon));
  }

  let wrapped = Math.abs(total) % FOUR_PI;
  if (wrapped > TWO_PI) {
    wrapped = FOUR_PI - wrapped;
  }
  return wrapped * SPHERE_RADIUS_SQ;
}

// Chamberlain-Duquette area on continuously unwrapped longitudes for geographic
// rings that cross the antimeridian without enclosing a pole.
function unwrappedRingArea(coords: Position[], n: number): number {
  const unwrappedLons = new Array<number>(n);
  let lon = coords[0][0];
  unwrappedLons[0] = lon;
  for (let i = 1; i < n; i++) {
    let delta = coords[i][0] - coords[i - 1][0];
    if (delta > 180) {
      delta -= 360;
    } else if (delta < -180) {
      delta += 360;
    }
    lon += delta;
    unwrappedLons[i] = lon;
  }

  let total = 0;
  for (let i = 0; i < n; i++) {
    const lowerX = unwrappedLons[i] * PI_OVER_180;
    const middleY = coords[i + 1 === n ? 0 : i + 1][1] * PI_OVER_180;
    const upperX =
      unwrappedLons[i + 2 >= n ? (i + 2) % n : i + 2] * PI_OVER_180;
    total += (upperX - lowerX) * Math.sin(middleY);
  }
  return total * FACTOR;
}

/**
 * @private
 * Calculate the approximate area of the polygon were it projected onto the earth.
 * Note that this area will be positive if ring is oriented clockwise, otherwise it will be negative.
 *
 * Reference:
 * Robert. G. Chamberlain and William H. Duquette, "Some Algorithms for Polygons on a Sphere",
 * JPL Publication 07-03, Jet Propulsion
 * Laboratory, Pasadena, CA, June 2007 https://trs.jpl.nasa.gov/handle/2014/40409
 *
 * @param {Array<Array<number>>} coords Ring Coordinates
 * @returns {number} The approximate signed geodesic area of the polygon in square meters.
 */
function ringArea(coords: number[][]): number {
  if (!coords || coords.length < 4) return 0;

  const last = coords.length - 1;
  const isClosed =
    coords[0][0] === coords[last][0] && coords[0][1] === coords[last][1];
  const coordsLength = isClosed ? last : coords.length;

  let allInGeoRange = true;
  let hasAntimeridianJump = false;
  let netWrappedLon = 0;

  for (let i = 0; i < coordsLength; i++) {
    const curr = coords[i];
    const currLon = curr[0];
    const currLat = curr[1];
    if (
      !Number.isFinite(currLon) ||
      !Number.isFinite(currLat) ||
      Math.abs(currLon) > 180 ||
      Math.abs(currLat) > 90
    ) {
      allInGeoRange = false;
      break;
    }
    const next = coords[i + 1 === coordsLength ? 0 : i + 1];
    const nextLon = next[0];
    if (!Number.isFinite(nextLon) || Math.abs(nextLon) > 180) {
      allInGeoRange = false;
      break;
    }
    const rawDelta = nextLon - currLon;
    if (rawDelta > 180) {
      hasAntimeridianJump = true;
      netWrappedLon += rawDelta - 360;
    } else if (rawDelta < -180) {
      hasAntimeridianJump = true;
      netWrappedLon += rawDelta + 360;
    } else {
      netWrappedLon += rawDelta;
    }
  }

  if (allInGeoRange) {
    if (Math.abs(netWrappedLon) > 180) {
      return polarRingArea(coords, coordsLength);
    }
    if (hasAntimeridianJump) {
      return unwrappedRingArea(coords, coordsLength);
    }
  }

  let total = 0;

  let i = 0;
  while (i < coordsLength) {
    const lower = coords[i];
    const middle = coords[i + 1 === coordsLength ? 0 : i + 1];
    const upper =
      coords[i + 2 >= coordsLength ? (i + 2) % coordsLength : i + 2];

    const lowerX = lower[0] * PI_OVER_180;
    const middleY = middle[1] * PI_OVER_180;
    const upperX = upper[0] * PI_OVER_180;

    total += (upperX - lowerX) * Math.sin(middleY);

    i++;
  }

  return total * FACTOR;
}

export { area };
export default area;
