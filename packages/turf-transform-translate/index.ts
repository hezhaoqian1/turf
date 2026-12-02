import { BBox, GeoJSON, Geometry, GeometryCollection, Position } from "geojson";
import {
  convertLength,
  degreesToRadians,
  earthRadius,
  isObject,
  removeBbox,
  Units,
} from "@turf/helpers";
import { clone } from "@turf/clone";

const HALF_PI = Math.PI / 2;
const POLE_EPS = 1e-12;

interface TranslateParams {
  delta: number;
  sinTheta: number;
  cosTheta: number;
  deltaPhi: number;
  zTranslation: number;
  visited?: Set<Position>;
}

// Clones bbox arrays recursively so no-motion returns do not alias input bboxes.
function cloneBboxes(geojson: GeoJSON): void {
  if (Array.isArray(geojson.bbox)) {
    const b = geojson.bbox;
    const clonedBbox: BBox =
      b.length === 6
        ? [b[0], b[1], b[2], b[3], b[4], b[5]]
        : [b[0], b[1], b[2], b[3]];
    geojson.bbox = clonedBbox;
  }
  if (geojson.type === "Feature") {
    if (geojson.geometry) cloneBboxes(geojson.geometry);
  } else if (geojson.type === "FeatureCollection") {
    for (let i = 0; i < geojson.features.length; i++) {
      cloneBboxes(geojson.features[i]);
    }
  } else if (geojson.type === "GeometryCollection") {
    for (let i = 0; i < geojson.geometries.length; i++) {
      cloneBboxes(geojson.geometries[i]);
    }
  }
}

function applyZ(coord: Position, zTranslation: number): void {
  if (zTranslation !== 0 && coord.length >= 3 && typeof coord[2] === "number") {
    coord[2] += zTranslation;
  }
}

// Computes the Mercator projection factor q between phi1 and phi2 safely.
function qFactor(phi1: number, phi2: number, deltaPhi: number): number {
  if (
    Math.abs(phi1) >= HALF_PI - POLE_EPS ||
    Math.abs(phi2) >= HALF_PI - POLE_EPS
  ) {
    return Math.cos((phi1 + phi2) / 2);
  }
  const deltaPsi = Math.log(
    Math.tan(phi2 / 2 + Math.PI / 4) / Math.tan(phi1 / 2 + Math.PI / 4)
  );
  return Math.abs(deltaPsi) > 10e-12 ? deltaPhi / deltaPsi : Math.cos(phi1);
}

function translatePointCoord(coord: Position, params: TranslateParams): void {
  if (params.visited) {
    if (params.visited.has(coord)) return;
    params.visited.add(coord);
  }
  if (params.delta !== 0 && coord.length >= 2) {
    const phi1 = degreesToRadians(coord[1]);
    const rawPhi = phi1 + params.deltaPhi;
    const crossedPole = Math.abs(rawPhi) > HALF_PI + POLE_EPS;
    let phi2: number;
    let odd = false;

    if (!crossedPole) {
      phi2 = Math.max(-HALF_PI, Math.min(HALF_PI, rawPhi));
    } else {
      const k = Math.round(rawPhi / Math.PI);
      odd = Math.abs(k % 2) === 1;
      phi2 = Math.max(
        -HALF_PI,
        Math.min(HALF_PI, odd ? k * Math.PI - rawPhi : rawPhi - k * Math.PI)
      );
    }

    let deltaLambda = 0;
    if (params.sinTheta !== 0) {
      if (params.cosTheta === 0) {
        const cosPhi1 = Math.cos(phi1);
        if (Math.abs(cosPhi1) >= POLE_EPS) {
          deltaLambda = (params.delta * params.sinTheta) / cosPhi1;
        }
      } else if (
        Math.abs(phi1) >= HALF_PI - POLE_EPS ||
        Math.abs(phi2) >= HALF_PI - POLE_EPS
      ) {
        deltaLambda = 0;
      } else {
        const numerator = crossedPole ? phi2 - phi1 : params.deltaPhi;
        const q = qFactor(phi1, phi2, numerator);
        if (Math.abs(q) >= POLE_EPS) {
          deltaLambda = (params.delta * params.sinTheta) / q;
        }
      }
    }

    const deltaLon = (deltaLambda * 180) / Math.PI;
    coord[0] = odd ? coord[0] + 180 + deltaLon : coord[0] + deltaLon;
    coord[1] = (phi2 * 180) / Math.PI;
  }
  applyZ(coord, params.zTranslation);
}

function translateRings(rings: Position[][], params: TranslateParams): void {
  if (params.delta === 0) {
    for (let i = 0; i < rings.length; i++) {
      const ring = rings[i];
      for (let j = 0; j < ring.length; j++) {
        const coord = ring[j];
        if (params.visited) {
          if (params.visited.has(coord)) continue;
          params.visited.add(coord);
        }
        applyZ(coord, params.zTranslation);
      }
    }
    return;
  }

  let lonMin = Infinity;
  let lonMax = -Infinity;
  let phiMin = Infinity;
  let phiMax = -Infinity;

  for (let i = 0; i < rings.length; i++) {
    const ring = rings[i];
    for (let j = 0; j < ring.length; j++) {
      const coord = ring[j];
      if (coord.length < 2) continue;
      const lon = coord[0];
      const phi = degreesToRadians(coord[1]);
      if (lon < lonMin) lonMin = lon;
      if (lon > lonMax) lonMax = lon;
      if (phi < phiMin) phiMin = phi;
      if (phi > phiMax) phiMax = phi;
    }
  }

  if (phiMin > phiMax) return;

  const rawMin = phiMin + params.deltaPhi;
  const rawMax = phiMax + params.deltaPhi;

  // Non-polar path: exact continuous per-vertex rhumb math.
  const touchesOrCrossesPole =
    phiMin <= -HALF_PI + POLE_EPS ||
    phiMax >= HALF_PI - POLE_EPS ||
    rawMin <= -HALF_PI + POLE_EPS ||
    rawMax >= HALF_PI - POLE_EPS;
  if (!touchesOrCrossesPole) {
    for (let i = 0; i < rings.length; i++) {
      const ring = rings[i];
      for (let j = 0; j < ring.length; j++) {
        translatePointCoord(ring[j], params);
      }
    }
    return;
  }

  // Polar-crossing or straddling path: keep bounds in [-90, 90] and preserve winding.
  const rawMid = (rawMin + rawMax) / 2;
  const k = Math.abs(rawMid) <= HALF_PI ? 0 : Math.round(rawMid / Math.PI);
  const lo = k * Math.PI - HALF_PI;
  const hi = k * Math.PI + HALF_PI;

  let effDeltaPhi = params.deltaPhi;
  if (phiMax - phiMin <= Math.PI) {
    if (rawMax > hi) {
      effDeltaPhi -= rawMax - hi;
    } else if (rawMin < lo) {
      effDeltaPhi += lo - rawMin;
    }
  }

  const odd = Math.abs(k % 2) === 1;
  const lon0 = (lonMin + lonMax) / 2;

  let deltaLon = 0;
  if (params.sinTheta !== 0) {
    const phi1Mid = (phiMin + phiMax) / 2;
    const rawPhiMid = phi1Mid + effDeltaPhi;
    const phi2Mid = Math.max(
      -HALF_PI,
      Math.min(HALF_PI, odd ? k * Math.PI - rawPhiMid : rawPhiMid - k * Math.PI)
    );
    const qMid = qFactor(phi1Mid, phi2Mid, phi2Mid - phi1Mid);
    if (Math.abs(qMid) >= POLE_EPS) {
      deltaLon = (((params.delta * params.sinTheta) / qMid) * 180) / Math.PI;
    }
  }

  for (let i = 0; i < rings.length; i++) {
    const ring = rings[i];
    for (let j = 0; j < ring.length; j++) {
      const coord = ring[j];
      if (params.visited) {
        if (params.visited.has(coord)) continue;
        params.visited.add(coord);
      }
      if (coord.length >= 2) {
        const phi1 = degreesToRadians(coord[1]);
        const rawPhi = phi1 + effDeltaPhi;
        const phi2 = Math.max(
          -HALF_PI,
          Math.min(HALF_PI, odd ? k * Math.PI - rawPhi : rawPhi - k * Math.PI)
        );
        coord[0] = odd
          ? lon0 + 180 - (coord[0] - lon0) + deltaLon
          : coord[0] + deltaLon;
        coord[1] = (phi2 * 180) / Math.PI;
      }
      applyZ(coord, params.zTranslation);
    }
  }
}

function translateGeometry(geometry: Geometry, params: TranslateParams): void {
  switch (geometry.type) {
    case "Point":
      translatePointCoord(geometry.coordinates, params);
      break;
    case "MultiPoint":
      for (let i = 0; i < geometry.coordinates.length; i++) {
        translatePointCoord(geometry.coordinates[i], params);
      }
      break;
    case "LineString":
      for (let i = 0; i < geometry.coordinates.length; i++) {
        translatePointCoord(geometry.coordinates[i], params);
      }
      break;
    case "MultiLineString":
      for (let i = 0; i < geometry.coordinates.length; i++) {
        const line = geometry.coordinates[i];
        for (let j = 0; j < line.length; j++) {
          translatePointCoord(line[j], params);
        }
      }
      break;
    case "Polygon":
      translateRings(geometry.coordinates, params);
      break;
    case "MultiPolygon":
      for (let i = 0; i < geometry.coordinates.length; i++) {
        translateRings(geometry.coordinates[i], params);
      }
      break;
    case "GeometryCollection":
      for (let i = 0; i < geometry.geometries.length; i++) {
        translateGeometry(geometry.geometries[i], params);
      }
      break;
    default:
      throw new Error("Unknown Geometry Type");
  }
}

function translateGeoJSON(geojson: GeoJSON, params: TranslateParams): void {
  switch (geojson.type) {
    case "Feature":
      if (geojson.geometry) {
        translateGeometry(geojson.geometry, params);
      }
      break;
    case "FeatureCollection":
      for (let i = 0; i < geojson.features.length; i++) {
        translateGeoJSON(geojson.features[i], params);
      }
      break;
    default:
      translateGeometry(geojson, params);
      break;
  }
}

/**
 * Moves any geojson Feature or Geometry of a specified distance along a Rhumb Line
 * on the provided direction angle.
 *
 * Note that this moves the points of your shape individually and can therefore change
 * the overall shape. How noticable this is depends on the distance and the used projection.
 *
 * @function
 * @param {GeoJSON|GeometryCollection} geojson object to be translated
 * @param {number} distance length of the motion; negative values determine motion in opposite direction
 * @param {number} direction of the motion; angle from North in decimal degrees, positive clockwise
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units='kilometers'] in which `distance` will be expressed; Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}
 * @param {number} [options.zTranslation=0] length of the vertical motion, same unit of distance
 * @param {boolean} [options.mutate=false] allows GeoJSON input to be mutated (significant performance increase if true)
 * @returns {GeoJSON|GeometryCollection} the translated GeoJSON object
 * @example
 * var poly = turf.polygon([[[0,29],[3.5,29],[2.5,32],[0,29]]]);
 * var translatedPoly = turf.transformTranslate(poly, 100, 35);
 *
 * //addToMap
 * var addToMap = [poly, translatedPoly];
 * translatedPoly.properties = {stroke: '#F00', 'stroke-width': 4};
 */
function transformTranslate<T extends GeoJSON | GeometryCollection>(
  geojson: T,
  distance: number,
  direction: number,
  options: {
    units?: Units;
    zTranslation?: number;
    mutate?: boolean;
  } = {}
): T {
  // Optional parameters
  if (!isObject(options)) throw new Error("options is invalid");
  const units = options.units;
  const rawZ = options.zTranslation;
  const mutate = options.mutate === true;

  // Input validation
  if (!isObject(geojson)) throw new Error("geojson is required");
  if (typeof distance !== "number" || !Number.isFinite(distance))
    throw new Error("distance is required");
  if (typeof direction !== "number" || !Number.isFinite(direction))
    throw new Error("direction is required");
  if (
    rawZ !== undefined &&
    (typeof rawZ !== "number" || !Number.isFinite(rawZ))
  )
    throw new Error("zTranslation is not a number");

  const zTranslation = rawZ !== undefined ? rawZ : 0;

  // Validate units upfront and convert horizontal distance once
  const distanceInMeters = convertLength(Math.abs(distance), units, "meters");
  const delta = distanceInMeters / earthRadius;
  if (!Number.isFinite(delta)) throw new Error("distance is required");

  // Clone geojson to avoid side effects
  if (!mutate) {
    geojson = clone(geojson);
  }

  // Shortcut no-motion
  if (distance === 0 && zTranslation === 0) {
    if (!mutate) cloneBboxes(geojson);
    return geojson;
  }

  // Invert with negative distances
  if (distance < 0) {
    direction = direction + 180;
  }

  const normalizedDir = ((direction % 360) + 360) % 360;
  let sinTheta: number;
  let cosTheta: number;
  if (normalizedDir === 0) {
    sinTheta = 0;
    cosTheta = 1;
  } else if (normalizedDir === 90) {
    sinTheta = 1;
    cosTheta = 0;
  } else if (normalizedDir === 180) {
    sinTheta = 0;
    cosTheta = -1;
  } else if (normalizedDir === 270) {
    sinTheta = -1;
    cosTheta = 0;
  } else {
    const theta = degreesToRadians(direction);
    sinTheta = Math.sin(theta);
    cosTheta = Math.cos(theta);
  }

  const params: TranslateParams = {
    delta,
    sinTheta,
    cosTheta,
    deltaPhi: delta * cosTheta,
    zTranslation,
    visited: mutate ? new Set<Position>() : undefined,
  };

  translateGeoJSON(geojson, params);
  removeBbox(geojson);
  return geojson;
}

export { transformTranslate };
export default transformTranslate;
