// http://en.wikipedia.org/wiki/Haversine_formula
// http://www.movable-type.co.uk/scripts/latlong.html
import { Feature, Point, GeoJsonProperties } from "geojson";
import {
  Coord,
  degreesToRadians,
  lengthToRadians,
  point,
  radiansToDegrees,
  Units,
} from "@turf/helpers";
import { getCoord } from "@turf/invariant";

// Check that a runtime value is a finite number.
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Takes a {@link Point} and calculates the location of a destination point given a distance in
 * degrees, radians, miles, or kilometers; and bearing in degrees.
 * This uses the [Haversine formula](http://en.wikipedia.org/wiki/Haversine_formula) to account for global curvature.
 *
 * @function
 * @param {Coord} origin starting point
 * @param {number} distance distance from the origin point
 * @param {number} bearing ranging from -180 to 180
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units='kilometers'] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}
 * @param {Object} [options.properties={}] Translate properties to Point
 * @returns {Feature<Point>} destination point
 * @example
 * var point = turf.point([-75.343, 39.984]);
 * var distance = 50;
 * var bearing = 90;
 * var options = {units: 'miles'};
 *
 * var destination = turf.destination(point, distance, bearing, options);
 *
 * //addToMap
 * var addToMap = [point, destination]
 * destination.properties['marker-color'] = '#f00';
 * point.properties['marker-color'] = '#0f0';
 */
function destination<P extends GeoJsonProperties = GeoJsonProperties>(
  origin: Coord,
  distance: number,
  bearing: number,
  options: {
    units?: Units;
    properties?: P;
  } = {}
): Feature<Point, P> {
  // Handle input
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw new Error("options must be an object");
  }
  let properties: P | undefined;
  if (options.properties !== undefined && options.properties !== null) {
    if (
      typeof options.properties !== "object" ||
      Array.isArray(options.properties)
    ) {
      throw new Error("properties must be an object");
    }
    properties = { ...options.properties };
  }
  const coordinates1 = getCoord(origin);
  if (
    !isFiniteNumber(coordinates1[0]) ||
    !isFiniteNumber(coordinates1[1]) ||
    (coordinates1[2] !== undefined && !isFiniteNumber(coordinates1[2]))
  ) {
    throw new Error("origin coordinates must contain finite numbers");
  }
  if (!isFiniteNumber(distance)) {
    throw new Error("distance must be a finite number");
  }
  if (!isFiniteNumber(bearing)) {
    throw new Error("bearing must be a finite number");
  }
  const longitude1 = degreesToRadians(coordinates1[0]);
  const latitude1 = degreesToRadians(coordinates1[1]);
  const bearingRad = degreesToRadians(bearing);
  const radians = lengthToRadians(distance, options.units);

  // Main
  // Use exact trig values at the poles so Math.cos(Math.PI / 2) (~6.12e-17)
  // does not corrupt the departure azimuth at tiny distances.
  const latMod = ((coordinates1[1] % 360) + 360) % 360;
  const sinLat1 = latMod === 90 ? 1 : latMod === 270 ? -1 : Math.sin(latitude1);
  const cosLat1 = latMod === 90 || latMod === 270 ? 0 : Math.cos(latitude1);
  const sinRad = Math.sin(radians);
  const cosRad = Math.cos(radians);
  const sinBearing = Math.sin(bearingRad);
  const cosBearing = Math.cos(bearingRad);

  // Clamp sinLat2 to [-1, 1] to prevent floating-point overshoot from producing
  // NaN in Math.asin when arriving exactly at a pole (preserving NaN inputs).
  const sinLat2 = sinLat1 * cosRad + cosLat1 * sinRad * cosBearing;
  const latitude2 = Math.asin(sinLat2 > 1 ? 1 : sinLat2 < -1 ? -1 : sinLat2);

  // Use the algebraically equivalent form with cos(lat1) cancelled out of
  // both atan2 arguments:
  //   cos(r) - sin(lat1)*sin(lat2) = cos(lat1)*(cos(lat1)*cos(r) - sin(lat1)*sin(r)*cos(brg))
  // Since cos(lat2) >= 0 for lat2 in [-pi/2, pi/2], dividing out cos(lat1)
  // yields the smooth S^2 geodesic solution across both poles (cos(lat1) = 0)
  // and |lat1| > 90 (cos(lat1) < 0) without a 180-degree jump.
  const deltaLonY = sinBearing * sinRad;
  const deltaLonX = cosLat1 * cosRad - sinLat1 * sinRad * cosBearing;
  const longitude2 = longitude1 + Math.atan2(deltaLonY, deltaLonX);
  const lng = radiansToDegrees(longitude2);
  const lat = radiansToDegrees(latitude2);
  if (coordinates1[2] !== undefined) {
    return point([lng, lat, coordinates1[2]], properties);
  }
  return point([lng, lat], properties);
}

export { destination };
export default destination;
