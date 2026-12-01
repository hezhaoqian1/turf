import {
  Feature,
  FeatureCollection,
  Polygon,
  Position,
  MultiPolygon,
} from "geojson";
import { polygon as createPolygon } from "@turf/helpers";
import * as polyclip from "polyclip-ts";
import { clone } from "@turf/clone";

const INVALID_POLYGON =
  "polygon must be a Polygon, MultiPolygon, Feature, or FeatureCollection";
const INVALID_MASK = "mask must be a non-empty Polygon or Feature<Polygon>";
const INVALID_COORDS =
  "Coordinates must contain arrays of at least two finite numbers";
const INVALID_RING_LENGTH =
  "Each LinearRing of a Polygon must have 4 or more Positions.";
const INVALID_RING_CLOSURE = "First and last Position are not equivalent.";
const POLYCLIP_CHUNK_SIZE = 16384;

/**
 * Takes polygons or multipolygons and an optional mask, and returns an exterior
 * ring polygon with holes.
 *
 * @function
 * @param {Polygon|MultiPolygon|Feature<Polygon|MultiPolygon>|FeatureCollection<Polygon|MultiPolygon>} polygon GeoJSON polygon used as interior rings or holes
 * @param {Polygon|Feature<Polygon>} [mask] GeoJSON polygon used as the exterior ring (if undefined, the world extent is used)
 * @param {Object} [options={}] Optional parameters
 * @param {boolean} [options.mutate=false] allows the `mask` GeoJSON input to be mutated (performance improvement if true)
 * @returns {Feature<Polygon>} Masked Polygon (exterior ring with holes)
 * @example
 * const polygon = turf.polygon([[[112, -21], [116, -36], [146, -39], [153, -24], [133, -10], [112, -21]]]);
 * const mask = turf.polygon([[[90, -55], [170, -55], [170, 10], [90, 10], [90, -55]]]);
 *
 * const masked = turf.mask(polygon, mask);
 *
 * //addToMap
 * const addToMap = [masked]
 */
function mask<T extends Polygon | MultiPolygon>(
  polygon: T | Feature<T> | FeatureCollection<T>,
  mask?: Polygon | Feature<Polygon>,
  options?: { mutate?: boolean }
): Feature<Polygon> {
  const mutate = parseMutateOption(options);
  const maskCoords = extractMaskCoordinates(mask);
  const geoms = collectPolygonGeoms(polygon);

  const unioned = chunkedPolyclipUnion(geoms);
  const maskPolygon = createMask(maskCoords, mutate);

  for (let i = 0; i < unioned.length; i++) {
    const contour = unioned[i];
    if (contour.length === 0) continue;
    const ring: Position[] = contour[0];
    if (ring.length > 1 && ring[0] === ring[ring.length - 1]) {
      ring[ring.length - 1] = ring[0].slice();
    }
    maskPolygon.geometry.coordinates.push(ring);
  }

  return maskPolygon;
}

// Check whether a value is a non-null, non-array object
function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

// Check whether a value is a plain object (Object.prototype or null prototype)
function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

// Validate options container and options.mutate flag without mutating caller input
function parseMutateOption(options: unknown): boolean {
  if (options === undefined) {
    return false;
  }
  if (!isPlainObject(options)) {
    throw new Error("options must be a plain object");
  }
  const mutate = options.mutate;
  if (mutate !== undefined && typeof mutate !== "boolean") {
    throw new Error("options.mutate must be a boolean");
  }
  return mutate ?? false;
}

// Validate a dense GeoJSON Position with >= 2 finite numbers across all dimensions
function validatePosition(pos: unknown): Position {
  if (!Array.isArray(pos) || pos.length < 2) {
    throw new Error(INVALID_COORDS);
  }
  for (let i = 0; i < pos.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(pos, i)) {
      throw new Error(INVALID_COORDS);
    }
    const value: unknown = pos[i];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(INVALID_COORDS);
    }
  }
  return pos as Position;
}

// Validate a dense RFC 7946 LinearRing (>= 4 finite positions, closed endpoints)
function validateLinearRing(
  ring: unknown,
  requireFullClosure: boolean,
  containerError: string
): void {
  if (!Array.isArray(ring)) {
    throw new Error(containerError);
  }
  if (ring.length < 4) {
    throw new Error(INVALID_RING_LENGTH);
  }
  let first: Position | undefined;
  let last: Position | undefined;
  for (let i = 0; i < ring.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(ring, i)) {
      throw new Error(INVALID_COORDS);
    }
    const pos = validatePosition(ring[i]);
    if (i === 0) first = pos;
    if (i === ring.length - 1) last = pos;
  }
  if (!first || !last || first[0] !== last[0] || first[1] !== last[1]) {
    throw new Error(INVALID_RING_CLOSURE);
  }
  if (requireFullClosure) {
    if (first.length !== last.length) {
      throw new Error(INVALID_RING_CLOSURE);
    }
    for (let j = 2; j < first.length; j++) {
      if (first[j] !== last[j]) {
        throw new Error(INVALID_RING_CLOSURE);
      }
    }
  }
}

// Validate dense Polygon coordinate rings
function validatePolygonCoords(
  coords: unknown,
  allowEmpty: boolean,
  requireFullClosure: boolean,
  containerError: string
): Position[][] {
  if (!Array.isArray(coords)) {
    throw new Error(containerError);
  }
  if (coords.length === 0) {
    if (allowEmpty) return [];
    throw new Error(containerError);
  }
  for (let r = 0; r < coords.length; r++) {
    if (!Object.prototype.hasOwnProperty.call(coords, r)) {
      throw new Error(containerError);
    }
    validateLinearRing(coords[r], requireFullClosure, containerError);
  }
  return coords as Position[][];
}

// Validate dense MultiPolygon coordinate sub-polygons
function validateMultiPolygonCoords(coords: unknown): Position[][][] {
  if (!Array.isArray(coords)) {
    throw new Error(INVALID_POLYGON);
  }
  for (let p = 0; p < coords.length; p++) {
    if (!Object.prototype.hasOwnProperty.call(coords, p)) {
      throw new Error(INVALID_POLYGON);
    }
    validatePolygonCoords(coords[p], false, false, INVALID_POLYGON);
  }
  return coords as Position[][][];
}

// Validate optional mask input and extract its Polygon coordinates
function extractMaskCoordinates(maskInput: unknown): Position[][] | undefined {
  if (maskInput === undefined) {
    return undefined;
  }
  if (!isRecord(maskInput)) {
    throw new Error(INVALID_MASK);
  }
  const geom: unknown =
    maskInput.type === "Feature" ? maskInput.geometry : maskInput;
  if (!isRecord(geom) || geom.type !== "Polygon") {
    throw new Error(INVALID_MASK);
  }
  return validatePolygonCoords(geom.coordinates, false, true, INVALID_MASK);
}

// Validate a Polygon or MultiPolygon geometry and append non-empty coordinates
function collectGeometryCoords(geom: unknown, geoms: polyclip.Geom[]): void {
  if (!isRecord(geom)) {
    throw new Error(INVALID_POLYGON);
  }
  if (geom.type === "Polygon") {
    const coords = validatePolygonCoords(
      geom.coordinates,
      true,
      false,
      INVALID_POLYGON
    );
    if (coords.length > 0) {
      geoms.push(coords as polyclip.Geom);
    }
    return;
  }
  if (geom.type === "MultiPolygon") {
    const coords = validateMultiPolygonCoords(geom.coordinates);
    if (coords.length > 0) {
      geoms.push(coords as polyclip.Geom);
    }
    return;
  }
  throw new Error(INVALID_POLYGON);
}

// Validate polygon input container and collect all non-empty polygon geometries
function collectPolygonGeoms(polygonInput: unknown): polyclip.Geom[] {
  if (!isRecord(polygonInput)) {
    throw new Error(INVALID_POLYGON);
  }
  const geoms: polyclip.Geom[] = [];
  if (polygonInput.type === "FeatureCollection") {
    const features = polygonInput.features;
    if (!Array.isArray(features)) {
      throw new Error("Invalid FeatureCollection: features must be an array");
    }
    for (let i = 0; i < features.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(features, i)) {
        throw new Error(
          "Invalid FeatureCollection: features must not be sparse"
        );
      }
      const feat: unknown = features[i];
      if (!isRecord(feat) || feat.type !== "Feature") {
        throw new Error(
          "Invalid FeatureCollection: each element must be a Feature"
        );
      }
      const featGeom = feat.geometry;
      if (featGeom === null) {
        continue;
      }
      collectGeometryCoords(featGeom, geoms);
    }
    return geoms;
  }
  if (polygonInput.type === "Feature") {
    const featGeom = polygonInput.geometry;
    if (featGeom === null) {
      return geoms;
    }
    collectGeometryCoords(featGeom, geoms);
    return geoms;
  }
  collectGeometryCoords(polygonInput, geoms);
  return geoms;
}

// Balanced chunked union avoiding V8 argument-list stack overflow on large collections
function chunkedPolyclipUnion(
  geoms: polyclip.Geom[]
): ReturnType<typeof polyclip.union> {
  if (geoms.length === 0) return [];
  if (geoms.length === 1) return polyclip.union(geoms[0]);
  if (geoms.length <= POLYCLIP_CHUNK_SIZE) {
    return polyclip.union(geoms[0], ...geoms.slice(1));
  }
  const reduced: ReturnType<typeof polyclip.union>[] = [];
  for (let i = 0; i < geoms.length; i += POLYCLIP_CHUNK_SIZE) {
    const end = Math.min(i + POLYCLIP_CHUNK_SIZE, geoms.length);
    const chunkUnion =
      end - i === 1
        ? polyclip.union(geoms[i])
        : polyclip.union(geoms[i], ...geoms.slice(i + 1, end));
    if (chunkUnion.length > 0) {
      reduced.push(chunkUnion);
    }
  }
  if (reduced.length === 0) return [];
  if (reduced.length === 1) return reduced[0];
  return chunkedPolyclipUnion(reduced);
}

// Create mask Feature<Polygon> from validated mask coordinates or default world extent
function createMask(
  maskCoords: Position[][] | undefined,
  mutate: boolean
): Feature<Polygon> {
  if (maskCoords === undefined) {
    return createPolygon([
      [
        [180, 90],
        [-180, 90],
        [-180, -90],
        [180, -90],
        [180, 90],
      ],
    ]);
  }
  const coordinates = mutate
    ? maskCoords
    : clone<Polygon>({ type: "Polygon", coordinates: maskCoords }).coordinates;
  return createPolygon(coordinates);
}

export { mask };
export default mask;
