import { isObject } from "@turf/helpers";
import type { AllGeoJSON } from "@turf/helpers";

/**
 * Takes a GeoJSON Feature or FeatureCollection and truncates the precision of the geometry.
 *
 * @function
 * @param {GeoJSON} geojson any GeoJSON Feature, FeatureCollection, Geometry or GeometryCollection.
 * @param {Object} [options={}] Optional parameters
 * @param {number} [options.precision=6] coordinate decimal precision
 * @param {number} [options.coordinates=3] maximum number of coordinates (primarly used to remove z coordinates)
 * @param {boolean} [options.mutate=false] allows GeoJSON input to be mutated (significant performance increase if true)
 * @returns {GeoJSON} layer with truncated geometry
 * @example
 * var point = turf.point([
 *     70.46923055566859,
 *     58.11088890802906,
 *     1508
 * ]);
 * var options = {precision: 3, coordinates: 2};
 * var truncated = turf.truncate(point, options);
 * //=truncated.geometry.coordinates => [70.469, 58.111]
 *
 * //addToMap
 * var addToMap = [truncated];
 */
function truncate<T extends AllGeoJSON>(
  geojson: T,
  options?: {
    precision?: number;
    coordinates?: number;
    mutate?: boolean;
  }
): T {
  if (options !== undefined && !isPlainObject(options)) {
    throw new Error("options is invalid");
  }
  const resolvedOptions = options ?? {};

  if (!geojson) {
    throw new Error("<geojson> is required");
  }

  const rawPrecision = resolvedOptions.precision;
  const precision = rawPrecision === undefined ? 6 : rawPrecision;
  if (typeof precision !== "number") {
    throw new Error("<precision> must be a number");
  }
  if (!Number.isSafeInteger(precision)) {
    throw new Error("<precision> must be a finite integer");
  }

  const rawCoordinates = resolvedOptions.coordinates;
  const coordinates = rawCoordinates === undefined ? 3 : rawCoordinates;
  if (typeof coordinates !== "number") {
    throw new Error("<coordinates> must be a number");
  }
  if (!Number.isSafeInteger(coordinates) || coordinates < 2) {
    throw new Error("<coordinates> must be an integer >= 2");
  }

  const rawMutate = resolvedOptions.mutate;
  if (rawMutate !== undefined && typeof rawMutate !== "boolean") {
    throw new Error("<mutate> must be a boolean");
  }
  const mutate = rawMutate ?? false;

  // Validate full GeoJSON structure, cycles, and coordinates before any mutation
  validateGeoJSON(geojson, mutate, coordinates);

  const round = createRounder(precision);
  const rootRecord = geojson as unknown as Record<string, unknown>;

  if (mutate) {
    mutateGeoJSON(rootRecord, round, coordinates);
    return geojson;
  }

  return cloneAndTruncateGeoJSON(rootRecord, round, coordinates) as T;
}

const MAX_EXACT_SCALED = 9007199254740992; // 2 ** 53

type Rounder = (val: number) => number;

type ValidateFrame =
  { kind: "enter"; value: unknown } | { kind: "exit"; gc: object };

interface GeometryCloneTask {
  source: Record<string, unknown>;
  target: Record<string, unknown>;
}

// Plain-object check for options (accepts {} and Object.create(null), rejects null/Array/Date/Map/etc.)
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isObject(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

// Create an overflow/underflow-safe decimal rounder with -0 normalized to 0
function createRounder(precision: number): Rounder {
  if (precision === 0) {
    return (val: number): number => {
      const out = Math.round(val);
      return out === 0 ? 0 : out;
    };
  }

  if (precision > 0) {
    // At precision >= 324, 0.5 * 10^-precision < 0.5 * Number.MIN_VALUE so every finite float64 is unchanged
    if (precision >= 324) {
      return (val: number): number => (val === 0 ? 0 : val);
    }

    // Two-step scaling avoids 10^precision overflow for subnormals in [309, 323]
    if (precision > 308) {
      const step2 = Math.pow(10, precision - 200);
      return (val: number): number => {
        if (val === 0) return 0;
        if (Math.abs(val) >= 1e-290) return val;
        const scaled = val * 1e200 * step2;
        if (Math.abs(scaled) >= MAX_EXACT_SCALED) return val;
        const rounded = Math.round(scaled);
        if (rounded === 0) return 0;
        const out = Number(`${rounded}e-${precision}`);
        return out === 0 ? 0 : out;
      };
    }

    const factor = Math.pow(10, precision);
    if (precision <= 22) {
      // 10^precision is exact in IEEE-754 float64 for 1 <= precision <= 22
      return (val: number): number => {
        if (val === 0) return 0;
        const scaled = val * factor;
        if (!Number.isFinite(scaled) || Math.abs(scaled) >= MAX_EXACT_SCALED) {
          return val;
        }
        const out = Math.round(scaled) / factor;
        return out === 0 ? 0 : out;
      };
    }

    return (val: number): number => {
      if (val === 0) return 0;
      const scaled = val * factor;
      if (!Number.isFinite(scaled) || Math.abs(scaled) >= MAX_EXACT_SCALED) {
        return val;
      }
      const rounded = Math.round(scaled);
      if (rounded === 0) return 0;
      const out = Number(`${rounded}e-${precision}`);
      return out === 0 ? 0 : out;
    };
  }

  const negPrecision = -precision;
  // Number.MAX_VALUE < 0.5 * 10^309, so every finite float64 rounds to 0
  if (negPrecision >= 309) {
    return (): number => 0;
  }

  const invFactor = Math.pow(10, negPrecision);
  if (negPrecision <= 22) {
    return (val: number): number => {
      if (val === 0) return 0;
      const scaled = val / invFactor;
      if (Math.abs(scaled) >= MAX_EXACT_SCALED) return val;
      const rounded = Math.round(scaled);
      if (rounded === 0) return 0;
      const out = rounded * invFactor;
      return out === 0 ? 0 : out;
    };
  }

  return (val: number): number => {
    if (val === 0) return 0;
    const scaled = val / invFactor;
    if (Math.abs(scaled) >= MAX_EXACT_SCALED) return val;
    const rounded = Math.round(scaled);
    if (rounded === 0) return 0;
    let out = Number(`${rounded}e${negPrecision}`);
    if (!Number.isFinite(out)) {
      const truncInt = Math.trunc(scaled);
      out = Number(`${truncInt}e${negPrecision}`);
      if (!Number.isFinite(out)) {
        out = Number(`${truncInt - Math.sign(truncInt)}e${negPrecision}`);
      }
    }
    return out === 0 ? 0 : out;
  };
}

// Validate root GeoJSON structure and all nested coordinates
function validateGeoJSON(
  root: unknown,
  requireMutable: boolean,
  maxCoords: number
): void {
  if (!isObject(root)) {
    throw new Error("Invalid GeoJSON input");
  }
  const record = root as Record<string, unknown>;
  const type = record.type;

  if (type === "FeatureCollection") {
    const features = record.features;
    if (!Array.isArray(features)) {
      throw new Error("Invalid FeatureCollection: features must be an array");
    }
    const validatedGCs = new Set<object>();
    for (let i = 0; i < features.length; i++) {
      if (!(i in features)) {
        throw new Error("Invalid FeatureCollection: sparse features array");
      }
      validateFeature(features[i], requireMutable, maxCoords, validatedGCs);
    }
    return;
  }

  if (type === "Feature") {
    validateFeature(record, requireMutable, maxCoords, new Set<object>());
    return;
  }

  validateGeometry(record, requireMutable, maxCoords, new Set<object>());
}

// Validate a GeoJSON Feature (geometry may be null per RFC 7946 §3.2)
function validateFeature(
  value: unknown,
  requireMutable: boolean,
  maxCoords: number,
  validatedGCs: Set<object>
): void {
  if (!isObject(value)) {
    throw new Error("Invalid GeoJSON Feature");
  }
  const record = value as Record<string, unknown>;
  if (record.type !== "Feature") {
    throw new Error("Invalid GeoJSON Feature");
  }
  if (record.geometry === null) {
    return;
  }
  validateGeometry(record.geometry, requireMutable, maxCoords, validatedGCs);
}

// Iterative, cycle-safe validation for any Geometry (including arbitrary-depth GeometryCollections)
function validateGeometry(
  root: unknown,
  requireMutable: boolean,
  maxCoords: number,
  validatedGCs: Set<object>
): void {
  const ancestors = new Set<object>();
  const stack: ValidateFrame[] = [{ kind: "enter", value: root }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.kind === "exit") {
      ancestors.delete(frame.gc);
      validatedGCs.add(frame.gc);
      continue;
    }

    const geom = frame.value;
    if (!isObject(geom)) {
      throw new Error("Invalid GeoJSON geometry");
    }
    const record = geom as Record<string, unknown>;
    const type = record.type;

    if (type === "GeometryCollection") {
      if (ancestors.has(record)) {
        throw new Error("Circular reference detected in GeometryCollection");
      }
      if (validatedGCs.has(record)) {
        continue;
      }
      const geometries = record.geometries;
      if (!Array.isArray(geometries)) {
        throw new Error(
          "Invalid GeometryCollection: geometries must be an array"
        );
      }
      ancestors.add(record);
      stack.push({ kind: "exit", gc: record });
      for (let i = geometries.length - 1; i >= 0; i--) {
        if (!(i in geometries)) {
          throw new Error(
            "Invalid GeometryCollection: sparse geometries array"
          );
        }
        const child = geometries[i];
        if (child === null) {
          continue;
        }
        stack.push({ kind: "enter", value: child });
      }
      continue;
    }

    switch (type) {
      case "Point":
        validatePosition(record.coordinates, true, requireMutable, maxCoords);
        break;
      case "MultiPoint":
      case "LineString":
        validatePositionArray(record.coordinates, requireMutable, maxCoords);
        break;
      case "MultiLineString":
      case "Polygon":
        validatePositionArray2D(record.coordinates, requireMutable, maxCoords);
        break;
      case "MultiPolygon":
        validatePositionArray3D(record.coordinates, requireMutable, maxCoords);
        break;
      default:
        throw new Error("Invalid GeoJSON geometry type");
    }
  }
}

// Validate a single dense Position of finite numbers
function validatePosition(
  value: unknown,
  allowEmpty: boolean,
  requireMutable: boolean,
  maxCoords: number
): void {
  if (!Array.isArray(value)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  if (value.length === 0) {
    if (allowEmpty) return;
    throw new Error("Invalid GeoJSON position: must have at least 2 elements");
  }
  if (value.length < 2) {
    throw new Error("Invalid GeoJSON position: must have at least 2 elements");
  }
  if (requireMutable) {
    if (Object.isFrozen(value)) {
      throw new TypeError("Cannot mutate frozen coordinate array");
    }
    if (value.length > maxCoords && Object.isSealed(value)) {
      throw new TypeError("Cannot truncate sealed coordinate array");
    }
  }
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    const coord = value[i];
    if (typeof coord !== "number" || !Number.isFinite(coord)) {
      throw new Error("Invalid GeoJSON coordinates: must be finite numbers");
    }
  }
}

function validatePositionArray(
  value: unknown,
  requireMutable: boolean,
  maxCoords: number
): void {
  if (!Array.isArray(value)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    validatePosition(value[i], false, requireMutable, maxCoords);
  }
}

function validatePositionArray2D(
  value: unknown,
  requireMutable: boolean,
  maxCoords: number
): void {
  if (!Array.isArray(value)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    validatePositionArray(value[i], requireMutable, maxCoords);
  }
}

function validatePositionArray3D(
  value: unknown,
  requireMutable: boolean,
  maxCoords: number
): void {
  if (!Array.isArray(value)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    validatePositionArray2D(value[i], requireMutable, maxCoords);
  }
}

// Mutate validated GeoJSON coordinates in place
function mutateGeoJSON(
  root: Record<string, unknown>,
  round: Rounder,
  maxCoords: number
): void {
  const mutatedCoords = new Set<number[]>();
  const mutatedGCs = new Set<object>();
  const type = root.type;

  if (type === "FeatureCollection") {
    const features = root.features as Record<string, unknown>[];
    for (let i = 0; i < features.length; i++) {
      const geom = features[i].geometry;
      if (geom !== null) {
        mutateGeometry(
          geom as Record<string, unknown>,
          round,
          maxCoords,
          mutatedCoords,
          mutatedGCs
        );
      }
    }
    return;
  }

  if (type === "Feature") {
    const geom = root.geometry;
    if (geom !== null) {
      mutateGeometry(
        geom as Record<string, unknown>,
        round,
        maxCoords,
        mutatedCoords,
        mutatedGCs
      );
    }
    return;
  }

  mutateGeometry(root, round, maxCoords, mutatedCoords, mutatedGCs);
}

// Iterative in-place mutation of any validated Geometry
function mutateGeometry(
  rootGeom: Record<string, unknown>,
  round: Rounder,
  maxCoords: number,
  mutatedCoords: Set<number[]>,
  mutatedGCs: Set<object>
): void {
  const stack: Record<string, unknown>[] = [rootGeom];

  while (stack.length > 0) {
    const geom = stack.pop()!;
    const type = geom.type;

    if (type === "GeometryCollection") {
      if (mutatedGCs.has(geom)) {
        continue;
      }
      mutatedGCs.add(geom);
      const geometries = geom.geometries as Array<Record<
        string,
        unknown
      > | null>;
      for (let i = geometries.length - 1; i >= 0; i--) {
        const child = geometries[i];
        if (child !== null) {
          stack.push(child);
        }
      }
      continue;
    }

    switch (type) {
      case "Point":
        truncatePositionInPlace(
          geom.coordinates as number[],
          round,
          maxCoords,
          mutatedCoords
        );
        break;
      case "MultiPoint":
      case "LineString": {
        const coords = geom.coordinates as number[][];
        for (let i = 0; i < coords.length; i++) {
          truncatePositionInPlace(coords[i], round, maxCoords, mutatedCoords);
        }
        break;
      }
      case "MultiLineString":
      case "Polygon": {
        const rings = geom.coordinates as number[][][];
        for (let i = 0; i < rings.length; i++) {
          const ring = rings[i];
          for (let j = 0; j < ring.length; j++) {
            truncatePositionInPlace(ring[j], round, maxCoords, mutatedCoords);
          }
        }
        break;
      }
      case "MultiPolygon": {
        const polygons = geom.coordinates as number[][][][];
        for (let i = 0; i < polygons.length; i++) {
          const rings = polygons[i];
          for (let j = 0; j < rings.length; j++) {
            const ring = rings[j];
            for (let k = 0; k < ring.length; k++) {
              truncatePositionInPlace(ring[k], round, maxCoords, mutatedCoords);
            }
          }
        }
        break;
      }
    }
  }
}

function truncatePositionInPlace(
  pos: number[],
  round: Rounder,
  maxCoords: number,
  mutatedCoords: Set<number[]>
): void {
  if (mutatedCoords.has(pos)) {
    return;
  }
  mutatedCoords.add(pos);
  if (pos.length > maxCoords) {
    pos.splice(maxCoords, pos.length - maxCoords);
  }
  for (let i = 0; i < pos.length; i++) {
    pos[i] = round(pos[i]);
  }
}

// Create an empty target object preserving null prototype if present
function createEmptyObjectLike(
  source: Record<string, unknown>
): Record<string, unknown> {
  return Object.getPrototypeOf(source) === null ? Object.create(null) : {};
}

// Define own data property without triggering __proto__ prototype mutation
function setOwnProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

// Structural clone for properties, bbox, and foreign members (preserving Date, BigInt, RegExp, Map, Set, TypedArrays)
function cloneValue(value: unknown, seen: Map<object, unknown>): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (value instanceof RegExp) {
    const copy = new RegExp(value.source, value.flags);
    copy.lastIndex = value.lastIndex;
    return copy;
  }
  if (Array.isArray(value)) {
    const arrCopy: unknown[] = new Array(value.length);
    seen.set(value, arrCopy);
    for (let i = 0; i < value.length; i++) {
      if (i in value) {
        arrCopy[i] = cloneValue(value[i], seen);
      }
    }
    return arrCopy;
  }
  if (value instanceof Map) {
    const mapCopy = new Map<unknown, unknown>();
    seen.set(value, mapCopy);
    for (const [k, v] of value.entries()) {
      mapCopy.set(cloneValue(k, seen), cloneValue(v, seen));
    }
    return mapCopy;
  }
  if (value instanceof Set) {
    const setCopy = new Set<unknown>();
    seen.set(value, setCopy);
    for (const v of value.values()) {
      setCopy.add(cloneValue(v, seen));
    }
    return setCopy;
  }
  if (value instanceof ArrayBuffer) {
    return value.slice(0);
  }
  if (ArrayBuffer.isView(value)) {
    if (value instanceof DataView) {
      return new DataView(
        value.buffer.slice(
          value.byteOffset,
          value.byteOffset + value.byteLength
        )
      );
    }
    if (value instanceof Int8Array) return new Int8Array(value);
    if (value instanceof Uint8Array) return new Uint8Array(value);
    if (value instanceof Uint8ClampedArray) return new Uint8ClampedArray(value);
    if (value instanceof Int16Array) return new Int16Array(value);
    if (value instanceof Uint16Array) return new Uint16Array(value);
    if (value instanceof Int32Array) return new Int32Array(value);
    if (value instanceof Uint32Array) return new Uint32Array(value);
    if (value instanceof Float32Array) return new Float32Array(value);
    if (value instanceof Float64Array) return new Float64Array(value);
    if (value instanceof BigInt64Array) return new BigInt64Array(value);
    if (value instanceof BigUint64Array) return new BigUint64Array(value);
    return new Uint8Array(
      value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
    );
  }

  const source = value as Record<string, unknown>;
  const objCopy = createEmptyObjectLike(source);
  seen.set(value, objCopy);
  for (const key of Object.keys(source)) {
    setOwnProperty(objCopy, key, cloneValue(source[key], seen));
  }
  return objCopy;
}

// Clone and truncate root GeoJSON without mutating caller input
function cloneAndTruncateGeoJSON(
  root: Record<string, unknown>,
  round: Rounder,
  maxCoords: number
): Record<string, unknown> {
  const type = root.type;

  if (type === "FeatureCollection") {
    return cloneAndTruncateFeatureCollection(root, round, maxCoords);
  }
  if (type === "Feature") {
    return cloneAndTruncateFeature(root, round, maxCoords);
  }
  return cloneAndTruncateGeometry(root, round, maxCoords);
}

function cloneAndTruncateFeatureCollection(
  source: Record<string, unknown>,
  round: Rounder,
  maxCoords: number
): Record<string, unknown> {
  const target = createEmptyObjectLike(source);
  for (const key of Object.keys(source)) {
    if (key === "features") {
      const srcFeatures = source.features as Record<string, unknown>[];
      const dstFeatures: Record<string, unknown>[] = new Array(
        srcFeatures.length
      );
      for (let i = 0; i < srcFeatures.length; i++) {
        dstFeatures[i] = cloneAndTruncateFeature(
          srcFeatures[i],
          round,
          maxCoords
        );
      }
      setOwnProperty(target, "features", dstFeatures);
    } else {
      setOwnProperty(target, key, cloneValue(source[key], new Map()));
    }
  }
  return target;
}

function cloneAndTruncateFeature(
  source: Record<string, unknown>,
  round: Rounder,
  maxCoords: number
): Record<string, unknown> {
  const target = createEmptyObjectLike(source);
  for (const key of Object.keys(source)) {
    if (key === "geometry") {
      const geom = source.geometry;
      setOwnProperty(
        target,
        "geometry",
        geom === null
          ? null
          : cloneAndTruncateGeometry(
              geom as Record<string, unknown>,
              round,
              maxCoords
            )
      );
    } else {
      setOwnProperty(target, key, cloneValue(source[key], new Map()));
    }
  }
  return target;
}

// Iterative deep clone + coordinate truncation for any Geometry (independent clones on DAGs)
function cloneAndTruncateGeometry(
  rootSource: Record<string, unknown>,
  round: Rounder,
  maxCoords: number
): Record<string, unknown> {
  const rootTarget = createEmptyObjectLike(rootSource);
  const stack: GeometryCloneTask[] = [
    { source: rootSource, target: rootTarget },
  ];

  while (stack.length > 0) {
    const { source, target } = stack.pop()!;
    const type = source.type;

    for (const key of Object.keys(source)) {
      if (key === "geometries" && type === "GeometryCollection") {
        const srcGeoms = source.geometries as Array<Record<
          string,
          unknown
        > | null>;
        const dstGeoms: Array<Record<string, unknown> | null> = new Array(
          srcGeoms.length
        );
        setOwnProperty(target, "geometries", dstGeoms);
        for (let i = srcGeoms.length - 1; i >= 0; i--) {
          const child = srcGeoms[i];
          if (child === null) {
            dstGeoms[i] = null;
          } else {
            const childTarget = createEmptyObjectLike(child);
            dstGeoms[i] = childTarget;
            stack.push({ source: child, target: childTarget });
          }
        }
      } else if (key === "coordinates" && type !== "GeometryCollection") {
        setOwnProperty(
          target,
          "coordinates",
          cloneAndTruncateCoordinates(
            type as string,
            source.coordinates,
            round,
            maxCoords
          )
        );
      } else {
        setOwnProperty(target, key, cloneValue(source[key], new Map()));
      }
    }
  }

  return rootTarget;
}

function cloneAndTruncateCoordinates(
  type: string,
  coordinates: unknown,
  round: Rounder,
  maxCoords: number
): unknown {
  switch (type) {
    case "Point":
      return cloneAndTruncatePosition(
        coordinates as number[],
        round,
        maxCoords
      );
    case "MultiPoint":
    case "LineString":
      return cloneAndTruncatePositionArray(
        coordinates as number[][],
        round,
        maxCoords
      );
    case "MultiLineString":
    case "Polygon":
      return cloneAndTruncatePositionArray2D(
        coordinates as number[][][],
        round,
        maxCoords
      );
    case "MultiPolygon":
      return cloneAndTruncatePositionArray3D(
        coordinates as number[][][][],
        round,
        maxCoords
      );
    default:
      throw new Error("Invalid GeoJSON geometry type");
  }
}

function cloneAndTruncatePosition(
  pos: number[],
  round: Rounder,
  maxCoords: number
): number[] {
  const len = Math.min(pos.length, maxCoords);
  const out: number[] = new Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = round(pos[i]);
  }
  return out;
}

function cloneAndTruncatePositionArray(
  positions: number[][],
  round: Rounder,
  maxCoords: number
): number[][] {
  const out: number[][] = new Array(positions.length);
  for (let i = 0; i < positions.length; i++) {
    out[i] = cloneAndTruncatePosition(positions[i], round, maxCoords);
  }
  return out;
}

function cloneAndTruncatePositionArray2D(
  rings: number[][][],
  round: Rounder,
  maxCoords: number
): number[][][] {
  const out: number[][][] = new Array(rings.length);
  for (let i = 0; i < rings.length; i++) {
    out[i] = cloneAndTruncatePositionArray(rings[i], round, maxCoords);
  }
  return out;
}

function cloneAndTruncatePositionArray3D(
  polygons: number[][][][],
  round: Rounder,
  maxCoords: number
): number[][][][] {
  const out: number[][][][] = new Array(polygons.length);
  for (let i = 0; i < polygons.length; i++) {
    out[i] = cloneAndTruncatePositionArray2D(polygons[i], round, maxCoords);
  }
  return out;
}

export { truncate };
export default truncate;
