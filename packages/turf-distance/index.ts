import { getCoord } from "@turf/invariant";
import { radiansToLength, degreesToRadians, Coord, Units } from "@turf/helpers";

//http://en.wikipedia.org/wiki/Haversine_formula
//http://www.movable-type.co.uk/scripts/latlong.html

/**
 * Calculates the distance between two {@link Coord|coordinates} in degrees, radians, miles, or kilometers.
 * This uses the [Haversine formula](http://en.wikipedia.org/wiki/Haversine_formula) to account for global curvature.
 *
 * @function
 * @param {Coord} from origin coordinate
 * @param {Coord} to destination coordinate
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units='kilometers'] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}.
 * @returns {number} distance between the two coordinates
 * @example
 * var from = turf.point([-75.343, 39.984]);
 * var to = turf.point([-75.534, 39.123]);
 * var options = {units: 'miles'};
 *
 * var distance = turf.distance(from, to, options);
 *
 * //addToMap
 * var addToMap = [from, to];
 * from.properties.distance = distance;
 * to.properties.distance = distance;
 */
function distance(
  from: Coord,
  to: Coord,
  options: {
    units?: Units;
  } = {}
) {
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw new Error("options must be an object");
  }
  var coordinates1 = getCoord(from);
  var coordinates2 = getCoord(to);
  if (
    typeof coordinates1[0] !== "number" ||
    typeof coordinates1[1] !== "number" ||
    typeof coordinates2[0] !== "number" ||
    typeof coordinates2[1] !== "number"
  ) {
    throw new Error("coordinates must contain numbers");
  }
  const rawDLat = coordinates2[1] - coordinates1[1];
  const rawDLon = coordinates2[0] - coordinates1[0];
  var dLat = degreesToRadians(
    !Number.isFinite(rawDLat) &&
      Number.isFinite(coordinates1[1]) &&
      Number.isFinite(coordinates2[1])
      ? (coordinates2[1] % 360) - (coordinates1[1] % 360)
      : rawDLat
  );
  var dLon = degreesToRadians(
    !Number.isFinite(rawDLon) &&
      Number.isFinite(coordinates1[0]) &&
      Number.isFinite(coordinates2[0])
      ? (coordinates2[0] % 360) - (coordinates1[0] % 360)
      : rawDLon
  );
  var lat1 = degreesToRadians(coordinates1[1]);
  var lat2 = degreesToRadians(coordinates2[1]);

  const a =
    Math.pow(Math.sin(dLat / 2), 2) +
    Math.pow(Math.sin(dLon / 2), 2) * Math.cos(lat1) * Math.cos(lat2);

  // Near antipodes (a > 1 - 1e-6, within ~12.7 km of exact antipode), Haversine
  // suffers O(sqrt(eps)) cancellation in sqrt(1 - a) and can overshoot a > 1
  // producing NaN. Switch to the algebraically equivalent spherical Vincenty
  // formula which is accurate to machine precision across the antipodal region
  // while leaving all non-antipodal pairs bit-for-bit identical to Haversine.
  if (a > 1 - 1e-6) {
    const sinLat1 = Math.sin(lat1);
    const cosLat1 = Math.cos(lat1);
    const sinLat2 = Math.sin(lat2);
    const cosLat2 = Math.cos(lat2);
    const sinDLon = Math.sin(dLon);
    const cosDLon = Math.cos(dLon);
    const num = Math.hypot(
      cosLat2 * sinDLon,
      cosLat1 * sinLat2 - sinLat1 * cosLat2 * cosDLon
    );
    const den = sinLat1 * sinLat2 + cosLat1 * cosLat2 * cosDLon;
    return radiansToLength(Math.atan2(num, den), options.units);
  }

  const clampedA = a < 0 ? 0 : a;
  return radiansToLength(
    2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA)),
    options.units
  );
}

export { distance };
export default distance;
