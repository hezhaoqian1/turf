import { center } from "@turf/center";
// @ts-expect-error We're hopefully dropping @turf/jsts entirely soon, so lets just go without types for now
import jsts from "@turf/jsts";
import { geomEach, featureEach } from "@turf/meta";
import { geoAzimuthalEquidistant, GeoProjection } from "d3-geo";
import {
  feature,
  featureCollection,
  radiansToLength,
  lengthToRadians,
  earthRadius,
  Units,
} from "@turf/helpers";
import {
  Feature,
  FeatureCollection,
  GeometryCollection,
  MultiPolygon,
  Polygon,
} from "geojson";

const { BufferOp, GeoJSONReader, GeoJSONWriter } = jsts;

// Cap quadrant segments (100,000 = 400,000 vertices/circle, beyond JSTS vertex snapping limits)
const MAX_STEPS = 100000;

// Cap buffer distance at 1e12 m (25,000x Earth circumference) to prevent JSTS float absorption/overflow crashes
const MAX_BUFFER_DISTANCE_METERS = 1e12;

// Open-disk domain limit of spherical Azimuthal Equidistant projection (half Earth circumference ~20,015.114 km)
const MAX_AZIMUTHAL_RADIUS_METERS = Math.PI * earthRadius;

// Recursively verifies every coordinate array is non-empty and all positions have finite [x, y]
function hasValidCoordinates(coords: unknown): boolean {
  if (!Array.isArray(coords) || coords.length === 0) return false;
  if (typeof coords[0] === "number") {
    return (
      coords.length >= 2 &&
      Number.isFinite(coords[0]) &&
      typeof coords[1] === "number" &&
      Number.isFinite(coords[1])
    );
  }
  for (let i = 0; i < coords.length; i++) {
    if (!hasValidCoordinates(coords[i])) return false;
  }
  return true;
}

// Recursively verifies every projected coordinate lies strictly inside the AEQD open disk (< pi * earthRadius)
function isWithinAzimuthalDisk(
  coords: unknown,
  tx: number,
  ty: number
): boolean {
  if (!Array.isArray(coords) || coords.length === 0) return false;
  if (typeof coords[0] === "number") {
    if (
      coords.length < 2 ||
      !Number.isFinite(coords[0]) ||
      typeof coords[1] !== "number" ||
      !Number.isFinite(coords[1])
    ) {
      return false;
    }
    const rx = (coords[0] - tx) / earthRadius;
    const ry = (ty - coords[1]) / earthRadius;
    return Math.hypot(rx, ry) < Math.PI;
  }
  for (let i = 0; i < coords.length; i++) {
    if (!isWithinAzimuthalDisk(coords[i], tx, ty)) return false;
  }
  return true;
}

/**
 * Calculates a buffer for input features for a given radius.
 *
 * When using a negative radius, the resulting geometry may be invalid if
 * it's too small compared to the radius magnitude. If the input is a
 * FeatureCollection, only valid members will be returned in the output
 * FeatureCollection - i.e., the output collection may have fewer members than
 * the input, or even be empty.
 *
 * @function
 * @param {FeatureCollection|Geometry|Feature<any>} geojson input to be buffered
 * @param {number} radius distance to draw the buffer (negative values are allowed)
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units="kilometers"] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}.
 * @param {number} [options.steps=8] number of steps
 * @returns {FeatureCollection|Feature<Polygon|MultiPolygon>|undefined} buffered features
 * @example
 * var point = turf.point([-90.548630, 14.616599]);
 * var buffered = turf.buffer(point, 500, {units: 'miles'});
 *
 * //addToMap
 * var addToMap = [point, buffered]
 */
function buffer<T extends GeoJSON.GeoJSON>(
  geojson: T,
  radius?: number,
  options?: { units?: Units; steps?: number }
): T extends FeatureCollection | GeometryCollection
  ? FeatureCollection<Polygon | MultiPolygon> | undefined
  : Feature<Polygon | MultiPolygon> | undefined {
  // Optional params
  options = options === undefined ? {} : options;

  // validation
  if (!geojson) throw new Error("geojson is required");
  if (
    typeof options !== "object" ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new Error("options must be an object");
  }

  // use user supplied options or default values
  var units = options.units === undefined ? "kilometers" : options.units;
  var steps = options.steps === undefined ? 8 : options.steps;

  if (
    typeof steps !== "number" ||
    !Number.isInteger(steps) ||
    steps <= 0 ||
    steps > MAX_STEPS
  ) {
    throw new Error(
      `steps must be a positive integer between 1 and ${MAX_STEPS}`
    );
  }

  // Allow negative buffers ("erosion") or zero-sized buffers ("repair geometry")
  if (radius === undefined) throw new Error("radius is required");
  if (typeof radius !== "number" || !Number.isFinite(radius)) {
    throw new Error("radius must be a finite number");
  }
  lengthToRadians(0, units);

  var results: any[] = [];
  switch (geojson.type) {
    case "GeometryCollection":
      geomEach(geojson, function (geometry) {
        var buffered = bufferFeature(geometry, radius, units, steps);
        if (buffered) results.push(buffered);
      });
      return featureCollection(results) as any;
    case "FeatureCollection":
      featureEach(geojson, function (feature) {
        var multiBuffered = bufferFeature(feature, radius, units, steps);
        if (multiBuffered) {
          featureEach(multiBuffered as Feature, function (buffered) {
            if (buffered) results.push(buffered);
          });
        }
      });
      return featureCollection(results) as any;
  }
  return bufferFeature(geojson, radius, units, steps) as any;
}

/**
 * Buffer single Feature/Geometry
 *
 * @private
 * @param {Feature<any>} geojson input to be buffered
 * @param {number} radius distance to draw the buffer
 * @param {Units} [units='kilometers'] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}.
 * @param {number} [steps=8] number of steps
 * @returns {Feature<Polygon|MultiPolygon>} buffered feature
 */
function bufferFeature(
  geojson: any,
  radius: number,
  units: Units,
  steps: number
) {
  if (!geojson) return undefined;
  var properties = geojson.properties || {};
  var geometry = geojson.type === "Feature" ? geojson.geometry : geojson;
  if (!geometry) return undefined;

  // Geometry Types faster than jsts
  if (geometry.type === "GeometryCollection") {
    var results: any[] = [];
    geomEach(geojson, function (geometry) {
      var buffered = bufferFeature(geometry, radius, units, steps);
      if (buffered) results.push(buffered);
    });
    return featureCollection(results);
  }

  if (!hasValidCoordinates(geometry.coordinates)) return undefined;

  // Project GeoJSON to Azimuthal Equidistant projection (convert to Meters)
  var projection = defineProjection(geometry);
  if (!projection) return undefined;
  var projected = {
    type: geometry.type,
    coordinates: projectCoords(geometry.coordinates, projection),
  };
  if (coordsIsNaN(projected.coordinates)) return undefined;

  // JSTS buffer operation
  var distance = radiansToLength(lengthToRadians(radius, units), "meters");
  if (
    !Number.isFinite(distance) ||
    Math.abs(distance) > MAX_BUFFER_DISTANCE_METERS ||
    distance >= MAX_AZIMUTHAL_RADIUS_METERS
  ) {
    return undefined;
  }
  var reader = new GeoJSONReader();
  var geom = reader.read(projected);
  var buffered = BufferOp.bufferOp(geom, distance, steps);
  if (!buffered) return undefined;
  var writer = new GeoJSONWriter();
  buffered = writer.write(buffered);

  // Detect if empty or non-finite geometries
  if (!buffered || coordsIsNaN(buffered.coordinates)) return undefined;

  // Guard Azimuthal Equidistant open-disk domain (< pi * earthRadius) to prevent
  // antipodal fold-over (winding reversal or zero-area collapse at 2*pi*R)
  var translate = projection.translate();
  if (
    !isWithinAzimuthalDisk(buffered.coordinates, translate[0], translate[1])
  ) {
    return undefined;
  }

  // Unproject coordinates (convert to Degrees)
  var result = {
    type: buffered.type,
    coordinates: unprojectCoords(buffered.coordinates, projection),
  };

  if (coordsIsNaN(result.coordinates)) return undefined;

  return feature(result, properties);
}

/**
 * Coordinates isNaN
 *
 * @private
 * @param {Array<any>} coords GeoJSON Coordinates
 * @returns {boolean} if NaN exists
 */
function coordsIsNaN(coords: any[]) {
  return !hasValidCoordinates(coords);
}

/**
 * Project coordinates to projection
 *
 * @private
 * @param {Array<any>} coords to project
 * @param {GeoProjection} proj D3 Geo Projection
 * @returns {Array<any>} projected coordinates
 */
function projectCoords(coords: any[], proj: GeoProjection): any[] {
  if (coords.length === 0) return [];
  if (!Array.isArray(coords[0])) {
    return proj(coords as [number, number])!;
  }
  return coords.map(function (coord) {
    return projectCoords(coord, proj);
  });
}

/**
 * Un-Project coordinates to projection
 *
 * @private
 * @param {Array<any>} coords to un-project
 * @param {GeoProjection} proj D3 Geo Projection
 * @returns {Array<any>} un-projected coordinates
 */
function unprojectCoords(coords: any[], proj: GeoProjection): any[] {
  if (coords.length === 0) return [];
  if (!Array.isArray(coords[0])) {
    return proj.invert!(coords as [number, number])!;
  }
  return coords.map(function (coord) {
    return unprojectCoords(coord, proj);
  });
}

/**
 * Define Azimuthal Equidistant projection
 *
 * @private
 * @param {Geometry|Feature<any>} geojson Base projection on center of GeoJSON
 * @returns {GeoProjection} D3 Geo Azimuthal Equidistant Projection
 */
function defineProjection(geojson: GeoJSON.GeoJSON) {
  var coords = center(geojson).geometry.coordinates;
  if (!Number.isFinite(coords[0]) || !Number.isFinite(coords[1])) {
    return undefined;
  }
  var rotation: [number, number] = [-coords[0], -coords[1]];
  return geoAzimuthalEquidistant().rotate(rotation).scale(earthRadius);
}

export { buffer };
export default buffer;
