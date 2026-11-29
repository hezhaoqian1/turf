import { Feature, LineString, Point, Position } from "geojson";
import { bearing } from "@turf/bearing";
import { destination } from "@turf/destination";
import { distance as measureDistance } from "@turf/distance";
import { lengthToRadians, point, Units } from "@turf/helpers";

// Validate a coordinate position (at least 2 elements, all finite numbers).
function isValidCoord(coord: unknown): coord is Position {
  if (!Array.isArray(coord) || coord.length < 2) {
    return false;
  }
  for (let i = 0; i < coord.length; i++) {
    if (!Number.isFinite(coord[i])) {
      return false;
    }
  }
  return true;
}

// Normalize an interpolated longitude into [-180, 180].
function normalizeLongitude(lng: number): number {
  if (lng >= -180 && lng <= 180) {
    return lng;
  }
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lng > 0 ? 180 : wrapped;
}

/**
 * Takes a {@link LineString} and returns a {@link Point} at a specified distance along the line.
 *
 * @function
 * @param {Feature<LineString>|LineString} line input line
 * @param {number} distance distance along the line
 * @param {Object} [options] Optional parameters
 * @param {Units} [options.units="kilometers"] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}.
 * @returns {Feature<Point>} Point `distance` `units` along the line
 * @example
 * var line = turf.lineString([[-83, 30], [-84, 36], [-78, 41]]);
 * var options = {units: 'miles'};
 *
 * var along = turf.along(line, 200, options);
 *
 * //addToMap
 * var addToMap = [along, line]
 */
function along(
  line: Feature<LineString> | LineString,
  distance: number,
  options: { units?: Units } = {}
): Feature<Point> {
  if (!line) {
    throw new Error("line is required");
  }
  const geom = line.type === "Feature" ? line.geometry : line;
  if (!geom || geom.type !== "LineString") {
    throw new Error("line must be a LineString Feature or Geometry");
  }
  const coords = geom.coordinates;
  if (!Array.isArray(coords) || coords.length === 0) {
    throw new Error("line must contain at least one coordinate");
  }
  if (typeof distance !== "number" || Number.isNaN(distance)) {
    throw new Error("distance must be a valid number");
  }
  if (
    typeof options !== "object" ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new Error("options must be an object");
  }
  const units = options.units;
  if (units !== undefined) {
    if (typeof units !== "string") {
      throw new Error("units is invalid");
    }
    if (!Number.isFinite(lengthToRadians(0, units))) {
      throw new Error(`${units} units is invalid`);
    }
  }
  for (let i = 0; i < coords.length; i++) {
    if (!isValidCoord(coords[i])) {
      throw new Error("line coordinates must contain finite numbers");
    }
  }
  if (distance <= 0) {
    return point(coords[0].slice());
  }

  const unitOptions: { units?: Units } = units !== undefined ? { units } : {};
  let travelled = 0;
  for (let i = 0; i < coords.length; i++) {
    if (travelled >= distance) {
      const overshot = distance - travelled;
      if (!overshot) {
        return point(coords[i].slice());
      } else {
        const direction = bearing(coords[i], coords[i - 1]) - 180;
        const interpolated = destination(
          coords[i],
          overshot,
          direction,
          unitOptions
        );
        if (
          coords[i - 1][0] >= -180 &&
          coords[i - 1][0] <= 180 &&
          coords[i][0] >= -180 &&
          coords[i][0] <= 180
        ) {
          interpolated.geometry.coordinates[0] = normalizeLongitude(
            interpolated.geometry.coordinates[0]
          );
        }
        return interpolated;
      }
    } else if (i === coords.length - 1) {
      break;
    } else {
      const segDist = measureDistance(coords[i], coords[i + 1], unitOptions);
      if (!Number.isFinite(segDist)) {
        throw new Error("line coordinates must contain finite numbers");
      }
      travelled += segDist;
    }
  }
  return point(coords[coords.length - 1].slice());
}

export { along };
export default along;
