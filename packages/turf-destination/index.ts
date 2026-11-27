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
  const coordinates1 = getCoord(origin);
  const longitude1 = degreesToRadians(coordinates1[0]);
  const latitude1 = degreesToRadians(coordinates1[1]);
  const bearingRad = degreesToRadians(bearing);
  const radians = lengthToRadians(distance, options.units);

  // Main
  const sinLat1 = Math.sin(latitude1);
  const cosLat1 = Math.cos(latitude1);
  const sinRad = Math.sin(radians);
  const cosRad = Math.cos(radians);
  const sinBearing = Math.sin(bearingRad);
  const cosBearing = Math.cos(bearingRad);

  // Clamp sinLat2 to [-1, 1] to prevent floating-point overshoot from producing
  // NaN in Math.asin when arriving exactly at a pole (preserving NaN inputs).
  const sinLat2 = sinLat1 * cosRad + cosLat1 * sinRad * cosBearing;
  const latitude2 = Math.asin(sinLat2 > 1 ? 1 : sinLat2 < -1 ? -1 : sinLat2);

  // Use the algebraically equivalent form with the positive factor cos(lat1)
  // cancelled out of both atan2 arguments:
  //   cos(r) - sin(lat1)*sin(lat2) = cos(lat1)*(cos(lat1)*cos(r) - sin(lat1)*sin(r)*cos(brg))
  // This avoids catastrophic cancellation when departing from the poles.
  const longitude2 =
    longitude1 +
    Math.atan2(
      sinBearing * sinRad,
      cosLat1 * cosRad - sinLat1 * sinRad * cosBearing
    );
  const lng = radiansToDegrees(longitude2);
  const lat = radiansToDegrees(latitude2);
  if (coordinates1[2] !== undefined) {
    return point([lng, lat, coordinates1[2]], options.properties);
  }
  return point([lng, lat], options.properties);
}

export { destination };
export default destination;
