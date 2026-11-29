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
  Geometry,
  GeometryCollection,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";

const { BufferOp, GeoJSONReader, GeoJSONWriter } = jsts;

// Cap quadrant segments (100,000 = 400,000 vertices/circle, beyond JSTS vertex snapping limits)
const MAX_STEPS = 100000;

// Cap buffer distance at 1e12 m (25,000x Earth circumference) to prevent JSTS float absorption/overflow crashes
const MAX_BUFFER_DISTANCE_METERS = 1e12;

// Cap positive buffer radius below quarter Earth circumference (~10,007.557 km);
// radii >= pi * R / 2 exceed a hemisphere and invert winding around the antipode in planar lon/lat
const MAX_BUFFER_RADIUS_METERS = (Math.PI * earthRadius) / 2;

const HALF_PI = Math.PI / 2;
const TWO_PI = 2 * Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const POLE_BOUNDARY_EPS = 1e-12;

// 5-point Gauss-Legendre quadrature nodes and weights on [0, 1] for exact AEQD spherical area
const GL5_NODES: readonly number[] = [
  0.046910077030668004, 0.23076534494715845, 0.5, 0.7692346550528415,
  0.953089922969332,
];
const GL5_WEIGHTS: readonly number[] = [
  0.11846344252809454, 0.23931433524968324, 0.28444444444444444,
  0.23931433524968324, 0.11846344252809454,
];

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

// Validates a Polygon/MultiPolygon LinearRing has >= 4 positions and matching start/end XY coordinates
function validateLinearRing(ring: unknown): void {
  if (!Array.isArray(ring) || ring.length < 4) {
    throw new Error(
      "Each LinearRing of a Polygon must have 4 or more Positions."
    );
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (
    !Array.isArray(first) ||
    !Array.isArray(last) ||
    typeof first[0] !== "number" ||
    typeof last[0] !== "number" ||
    first[0] !== last[0] ||
    first[1] !== last[1]
  ) {
    throw new Error("First and last Position are not equivalent.");
  }
}

// Validates Polygon/MultiPolygon ring structure and LineString/MultiLineString minimum vertex counts
function validateGeometryStructure(geometry: Geometry): void {
  switch (geometry.type) {
    case "Polygon": {
      for (let i = 0; i < geometry.coordinates.length; i++) {
        validateLinearRing(geometry.coordinates[i]);
      }
      break;
    }
    case "MultiPolygon": {
      for (let i = 0; i < geometry.coordinates.length; i++) {
        const poly = geometry.coordinates[i];
        if (!Array.isArray(poly)) {
          throw new Error(
            "Each LinearRing of a Polygon must have 4 or more Positions."
          );
        }
        for (let j = 0; j < poly.length; j++) {
          validateLinearRing(poly[j]);
        }
      }
      break;
    }
    case "LineString": {
      if (
        geometry.coordinates.length < 2 ||
        !Array.isArray(geometry.coordinates[0])
      ) {
        throw new Error(
          "coordinates must be an array of two or more positions"
        );
      }
      break;
    }
    case "MultiLineString": {
      for (let i = 0; i < geometry.coordinates.length; i++) {
        const line = geometry.coordinates[i];
        if (
          !Array.isArray(line) ||
          line.length < 2 ||
          !Array.isArray(line[0])
        ) {
          throw new Error(
            "coordinates must be an array of two or more positions"
          );
        }
      }
      break;
    }
  }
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

// Smooth spherical area weight (1 - cos(rho)) / rho^2 on the AEQD open disk (limit 0.5 at rho = 0)
function aeqdAreaWeight(rho2: number): number {
  if (rho2 < 1e-8) {
    return 0.5 - rho2 / 24 + (rho2 * rho2) / 720;
  }
  const rho = Math.sqrt(rho2);
  const halfSin = Math.sin(0.5 * rho);
  return (2 * halfSin * halfSin) / rho2;
}

// Computes exact signed spherical solid angle of a projected AEQD ring via shifted Stokes' theorem
function aeqdRingSphericalArea(
  ring: Position[],
  tx: number,
  ty: number
): number {
  if (ring.length < 4) return 0;
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  const rx0 = (x0 - tx) / earthRadius;
  const ry0 = (ty - y0) / earthRadius;
  const w0 = aeqdAreaWeight(rx0 * rx0 + ry0 * ry0);
  let total = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const u1 = (ring[i][0] - x0) / earthRadius;
    const v1 = (y0 - ring[i][1]) / earthRadius;
    const u2 = (ring[i + 1][0] - x0) / earthRadius;
    const v2 = (y0 - ring[i + 1][1]) / earthRadius;
    const crossLocal = u1 * v2 - v1 * u2;
    const crossShift = rx0 * (v2 - v1) - ry0 * (u2 - u1);
    if (crossLocal === 0 && crossShift === 0) continue;
    const du = u2 - u1;
    const dv = v2 - v1;
    let avgW = 0;
    let avgDW = 0;
    for (let k = 0; k < 5; k++) {
      const t = GL5_NODES[k];
      const rx = rx0 + u1 + du * t;
      const ry = ry0 + v1 + dv * t;
      const wt = aeqdAreaWeight(rx * rx + ry * ry);
      avgW += GL5_WEIGHTS[k] * wt;
      avgDW += GL5_WEIGHTS[k] * (wt - w0);
    }
    total += crossLocal * avgW + crossShift * avgDW;
  }
  return total;
}

// Tests whether math-AEQD point (px, py) in radians lies strictly inside projRing
function pointStrictlyInAeqdRing(
  px: number,
  py: number,
  projRing: Position[],
  tx: number,
  ty: number
): boolean {
  const eps2 = POLE_BOUNDARY_EPS * POLE_BOUNDARY_EPS;
  let winding = 0;
  for (let i = 0; i < projRing.length - 1; i++) {
    const x1 = (projRing[i][0] - tx) / earthRadius;
    const y1 = (ty - projRing[i][1]) / earthRadius;
    const x2 = (projRing[i + 1][0] - tx) / earthRadius;
    const y2 = (ty - projRing[i + 1][1]) / earthRadius;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    let d2: number;
    if (len2 === 0) {
      const ex = px - x1;
      const ey = py - y1;
      d2 = ex * ex + ey * ey;
    } else {
      let t = ((px - x1) * dx + (py - y1) * dy) / len2;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const ex = px - (x1 + t * dx);
      const ey = py - (y1 + t * dy);
      d2 = ex * ex + ey * ey;
    }
    if (d2 <= eps2) return false;
    const cross = dx * (py - y1) - (px - x1) * dy;
    if (y1 <= py) {
      if (y2 > py && cross > 0) winding++;
    } else {
      if (y2 <= py && cross < 0) winding--;
    }
  }
  return winding !== 0;
}

// Checks whether a projected AEQD ring strictly encloses both North and South Poles
function aeqdRingEnclosesBothPoles(
  projRing: Position[],
  lat0: number,
  tx: number,
  ty: number
): boolean {
  const phi0 = lat0 * DEG_TO_RAD;
  if (
    phi0 <= -HALF_PI + POLE_BOUNDARY_EPS ||
    phi0 >= HALF_PI - POLE_BOUNDARY_EPS
  ) {
    return false;
  }
  return (
    pointStrictlyInAeqdRing(0, HALF_PI - phi0, projRing, tx, ty) &&
    pointStrictlyInAeqdRing(0, -(HALF_PI + phi0), projRing, tx, ty)
  );
}

// Longitude-invariant check for outer rings that overflow a hemisphere (>= 2*pi sr)
// or strictly enclose both poles in the AEQD open disk
function isHemisphereOverflowRing(
  projRing: Position[],
  lat0: number,
  tx: number,
  ty: number
): boolean {
  if (projRing.length < 4) return false;
  // Fast path: a ring strictly inside the open front hemisphere (rho < pi/2) is geodesically
  // contained in a hemisphere (< 2*pi sr) and cannot enclose both antipodal poles
  let maxRho = 0;
  for (let i = 0; i < projRing.length; i++) {
    const rho = Math.hypot(
      (projRing[i][0] - tx) / earthRadius,
      (ty - projRing[i][1]) / earthRadius
    );
    if (rho > maxRho) maxRho = rho;
  }
  if (maxRho < HALF_PI) return false;

  return (
    Math.abs(aeqdRingSphericalArea(projRing, tx, ty)) >= TWO_PI ||
    aeqdRingEnclosesBothPoles(projRing, lat0, tx, ty)
  );
}

// Checks if an unprojected non-antimeridian outer ring inverted to CW winding around the antipode
function isInvertedOuterRing(ring: Position[]): boolean {
  if (ring.length < 4) return false;
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let maxLonJump = 0;
  let twiceArea = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const x1 = ring[i][0];
    const y1 = ring[i][1];
    const x2 = ring[i + 1][0];
    const y2 = ring[i + 1][1];
    const lonJump = Math.abs(x2 - x1);
    if (lonJump > maxLonJump) maxLonJump = lonJump;
    twiceArea += (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  }
  return maxLonJump <= 180 && twiceArea < 0;
}

// Returns true if any exterior ring of a Polygon/MultiPolygon overflows a hemisphere or inverts CW
function hasInvertedOuterRing(
  type: string,
  projCoordinates: unknown,
  unprojCoordinates: unknown,
  lat0: number,
  tx: number,
  ty: number
): boolean {
  if (
    type === "Polygon" &&
    Array.isArray(projCoordinates) &&
    Array.isArray(unprojCoordinates) &&
    projCoordinates.length > 0 &&
    unprojCoordinates.length > 0 &&
    Array.isArray(projCoordinates[0]) &&
    Array.isArray(unprojCoordinates[0])
  ) {
    const projRing = projCoordinates[0] as Position[];
    const unprojRing = unprojCoordinates[0] as Position[];
    return (
      isHemisphereOverflowRing(projRing, lat0, tx, ty) ||
      isInvertedOuterRing(unprojRing)
    );
  }
  if (
    type === "MultiPolygon" &&
    Array.isArray(projCoordinates) &&
    Array.isArray(unprojCoordinates)
  ) {
    const count = Math.min(projCoordinates.length, unprojCoordinates.length);
    for (let i = 0; i < count; i++) {
      const projPoly = projCoordinates[i];
      const unprojPoly = unprojCoordinates[i];
      if (
        Array.isArray(projPoly) &&
        Array.isArray(unprojPoly) &&
        projPoly.length > 0 &&
        unprojPoly.length > 0 &&
        Array.isArray(projPoly[0]) &&
        Array.isArray(unprojPoly[0])
      ) {
        const projRing = projPoly[0] as Position[];
        const unprojRing = unprojPoly[0] as Position[];
        if (
          isHemisphereOverflowRing(projRing, lat0, tx, ty) ||
          isInvertedOuterRing(unprojRing)
        ) {
          return true;
        }
      }
    }
  }
  return false;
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
        if (buffered) {
          featureEach(buffered as Feature, function (subBuffered) {
            if (subBuffered) results.push(subBuffered);
          });
        }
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
    geomEach(geojson, function (geom, _featureIndex, featureProperties) {
      var wrapped = geom
        ? feature(
            geom,
            featureProperties ? { ...featureProperties } : undefined
          )
        : geom;
      var buffered = bufferFeature(wrapped, radius, units, steps);
      if (buffered) {
        featureEach(buffered as Feature, function (subBuffered) {
          if (subBuffered) results.push(subBuffered);
        });
      }
    });
    return featureCollection(results);
  }

  if (!hasValidCoordinates(geometry.coordinates)) return undefined;
  validateGeometryStructure(geometry);

  // JSTS buffer distance guard (before projection work when radius exceeds hemisphere/float limits)
  var distance = radiansToLength(lengthToRadians(radius, units), "meters");
  if (
    !Number.isFinite(distance) ||
    Math.abs(distance) > MAX_BUFFER_DISTANCE_METERS ||
    distance >= MAX_BUFFER_RADIUS_METERS
  ) {
    return undefined;
  }

  // Project GeoJSON to Azimuthal Equidistant projection (convert to Meters)
  var projection = defineProjection(geometry);
  if (!projection) return undefined;
  var projected = {
    type: geometry.type,
    coordinates: projectCoords(geometry.coordinates, projection),
  };
  if (coordsIsNaN(projected.coordinates)) return undefined;

  // JSTS buffer operation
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
  var lat0 = -projection.rotate()[1];
  if (
    hasInvertedOuterRing(
      result.type,
      buffered.coordinates,
      result.coordinates,
      lat0,
      translate[0],
      translate[1]
    )
  ) {
    return undefined;
  }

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
