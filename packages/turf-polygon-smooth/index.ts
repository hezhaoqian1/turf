import type {
  Feature,
  FeatureCollection,
  GeoJsonProperties,
  Polygon,
  Position,
  MultiPolygon,
} from "geojson";
import { featureCollection, multiPolygon, polygon } from "@turf/helpers";

const MAX_OUTPUT_VERTICES = 10_000_000;

type SmoothTarget =
  | {
      type: "Polygon";
      coordinates: Position[][];
      properties: unknown;
    }
  | {
      type: "MultiPolygon";
      coordinates: Position[][][];
      properties: unknown;
    };

type GeometryStackItem =
  { kind: "visit"; value: unknown } | { kind: "exit"; gc: object };

/**
 * Smooths a {@link Polygon} or {@link MultiPolygon}. Based on [Chaikin's algorithm](https://www.cs.unc.edu/~dm/UNC/COMP258/LECTURES/Chaikins-Algorithm.pdf).
 * Warning: may create degenerate polygons.
 *
 * @function
 * @param {FeatureCollection<Polygon|MultiPolygon>|Feature<Polygon|MultiPolygon>|Polygon|MultiPolygon} inputPolys (Multi)Polygon(s) to smooth
 * @param {Object} [options={}] Optional parameters
 * @param {string} [options.iterations=1] The number of times to smooth the polygon. A higher value means a smoother polygon.
 * @returns {FeatureCollection<Polygon|MultiPolygon>} FeatureCollection containing the smoothed polygon/multipoylgons
 * @example
 * var polygon = turf.polygon([[[11, 0], [22, 4], [31, 0], [31, 11], [21, 15], [11, 11], [11, 0]]]);
 *
 * var smoothed = turf.polygonSmooth(polygon, {iterations: 3})
 *
 * //addToMap
 * var addToMap = [smoothed, polygon];
 */
function polygonSmooth(
  inputPolys:
    | FeatureCollection<Polygon | MultiPolygon>
    | Feature<Polygon | MultiPolygon>
    | Polygon
    | MultiPolygon,
  options?: {
    iterations?: number;
  }
): FeatureCollection<Polygon | MultiPolygon> {
  if (!inputPolys) {
    throw new Error("inputPolys is required");
  }
  if (options !== undefined && !isPlainObject(options)) {
    throw new Error("options is invalid");
  }

  const iterations: unknown =
    options?.iterations === undefined ? 1 : options.iterations;
  if (
    typeof iterations !== "number" ||
    !Number.isSafeInteger(iterations) ||
    iterations < 0
  ) {
    throw new Error("iterations must be a non-negative integer");
  }

  const targets = collectTargets(inputPolys, iterations);
  const outPolys: Feature<Polygon | MultiPolygon>[] = [];

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    if (target.type === "Polygon") {
      outPolys.push(
        polygon(
          smoothPolygonCoords(target.coordinates, iterations),
          cloneProperties(target.properties)
        )
      );
    } else {
      outPolys.push(
        multiPolygon(
          smoothMultiPolygonCoords(target.coordinates, iterations),
          cloneProperties(target.properties)
        )
      );
    }
  }

  return featureCollection(outPolys);
}

// Check whether a value is a non-null non-array object record.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Check whether a value is a plain object suitable for options.
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Shallow-clone feature properties or return a fresh empty object.
function cloneProperties(properties: unknown): GeoJsonProperties {
  if (isRecord(properties)) {
    return { ...properties };
  }
  return {};
}

// Track cumulative output vertex count to prevent exponential OOM.
function addRingVertexBudget(
  ringLength: number,
  iterations: number,
  currentTotal: number
): number {
  if (iterations === 0) {
    return currentTotal;
  }
  const edgeCount = ringLength - 1;
  const outputVertices = edgeCount * 2 ** iterations + 1;
  if (
    !Number.isFinite(outputVertices) ||
    outputVertices > MAX_OUTPUT_VERTICES - currentTotal
  ) {
    throw new Error("iterations exceeds maximum output vertex budget");
  }
  return currentTotal + outputVertices;
}

// Validate a closed LinearRing with at least 4 dense finite positions.
function validateRing(ring: unknown): Position[] {
  if (!Array.isArray(ring) || ring.length < 4) {
    throw new Error(
      "Each LinearRing of a Polygon must have 4 or more Positions."
    );
  }
  for (let i = 0; i < ring.length; i++) {
    if (!(i in ring)) {
      throw new Error(
        "Each LinearRing of a Polygon must have 4 or more Positions."
      );
    }
    const pos: unknown = ring[i];
    if (!Array.isArray(pos) || pos.length < 2) {
      throw new Error("Position must be an array of at least 2 finite numbers");
    }
    for (let j = 0; j < pos.length; j++) {
      if (!(j in pos)) {
        throw new Error(
          "Position must be an array of at least 2 finite numbers"
        );
      }
      const coord: unknown = pos[j];
      if (typeof coord !== "number" || !Number.isFinite(coord)) {
        throw new Error("Coordinates must contain finite numbers");
      }
    }
  }
  const first = ring[0] as Position;
  const last = ring[ring.length - 1] as Position;
  if (first.length !== last.length) {
    throw new Error("First and last Position are not equivalent.");
  }
  for (let j = 0; j < first.length; j++) {
    if (first[j] !== last[j]) {
      throw new Error("First and last Position are not equivalent.");
    }
  }
  return ring as Position[];
}

// Validate all rings of a Polygon coordinate array and update vertex budget.
function validatePolygonCoords(
  coordinates: unknown,
  iterations: number,
  budget: { totalVertices: number }
): Position[][] {
  if (!Array.isArray(coordinates)) {
    throw new Error("Polygon coordinates must be an array");
  }
  for (let i = 0; i < coordinates.length; i++) {
    if (!(i in coordinates)) {
      throw new Error(
        "Each LinearRing of a Polygon must have 4 or more Positions."
      );
    }
    const ring = validateRing(coordinates[i]);
    budget.totalVertices = addRingVertexBudget(
      ring.length,
      iterations,
      budget.totalVertices
    );
  }
  return coordinates as Position[][];
}

// Validate all sub-polygons of a MultiPolygon coordinate array and update vertex budget.
function validateMultiPolygonCoords(
  coordinates: unknown,
  iterations: number,
  budget: { totalVertices: number }
): Position[][][] {
  if (!Array.isArray(coordinates)) {
    throw new Error("MultiPolygon coordinates must be an array");
  }
  for (let i = 0; i < coordinates.length; i++) {
    if (!(i in coordinates)) {
      throw new Error(
        "Each Polygon in a MultiPolygon must contain at least one LinearRing."
      );
    }
    const polyCoords: unknown = coordinates[i];
    if (!Array.isArray(polyCoords) || polyCoords.length === 0) {
      throw new Error(
        "Each Polygon in a MultiPolygon must contain at least one LinearRing."
      );
    }
    validatePolygonCoords(polyCoords, iterations, budget);
  }
  return coordinates as Position[][][];
}

// Iteratively collect and validate Polygon/MultiPolygon targets from a Geometry or GeometryCollection.
function collectGeometry(
  rootGeom: unknown,
  properties: unknown,
  iterations: number,
  budget: { totalVertices: number },
  targets: SmoothTarget[]
): void {
  const stack: GeometryStackItem[] = [{ kind: "visit", value: rootGeom }];
  const activeCollections = new Set<object>();

  while (stack.length > 0) {
    const item = stack.pop();
    if (!item) {
      break;
    }
    if (item.kind === "exit") {
      activeCollections.delete(item.gc);
      continue;
    }

    const geom = item.value;
    if (geom === null) {
      continue;
    }
    if (!isRecord(geom)) {
      throw new Error("geometry is invalid, must be Polygon or MultiPolygon");
    }

    if (geom.type === "Polygon") {
      const coords = validatePolygonCoords(
        geom.coordinates,
        iterations,
        budget
      );
      targets.push({ type: "Polygon", coordinates: coords, properties });
    } else if (geom.type === "MultiPolygon") {
      const coords = validateMultiPolygonCoords(
        geom.coordinates,
        iterations,
        budget
      );
      targets.push({ type: "MultiPolygon", coordinates: coords, properties });
    } else if (geom.type === "GeometryCollection") {
      if (activeCollections.has(geom)) {
        throw new Error("GeometryCollection contains a circular reference");
      }
      const geometries = geom.geometries;
      if (!Array.isArray(geometries)) {
        throw new Error("GeometryCollection geometries must be an array");
      }
      activeCollections.add(geom);
      stack.push({ kind: "exit", gc: geom });
      for (let i = geometries.length - 1; i >= 0; i--) {
        if (!(i in geometries)) {
          throw new Error("GeometryCollection contains an invalid geometry");
        }
        stack.push({ kind: "visit", value: geometries[i] });
      }
    } else {
      throw new Error("geometry is invalid, must be Polygon or MultiPolygon");
    }
  }
}

// Collect and validate all Polygon/MultiPolygon targets from top-level GeoJSON input.
function collectTargets(input: unknown, iterations: number): SmoothTarget[] {
  if (!isRecord(input)) {
    throw new Error("geometry is invalid, must be Polygon or MultiPolygon");
  }

  const targets: SmoothTarget[] = [];
  const budget = { totalVertices: 0 };

  if (input.type === "FeatureCollection") {
    const features = input.features;
    if (!Array.isArray(features)) {
      throw new Error("FeatureCollection features must be an array");
    }
    for (let i = 0; i < features.length; i++) {
      if (!(i in features)) {
        throw new Error("FeatureCollection contains an invalid Feature");
      }
      const feat: unknown = features[i];
      if (!isRecord(feat) || feat.type !== "Feature") {
        throw new Error("FeatureCollection contains an invalid Feature");
      }
      if (feat.geometry === null) {
        continue;
      }
      if (!isRecord(feat.geometry)) {
        throw new Error("geometry is invalid, must be Polygon or MultiPolygon");
      }
      collectGeometry(
        feat.geometry,
        feat.properties,
        iterations,
        budget,
        targets
      );
    }
  } else if (input.type === "Feature") {
    if (input.geometry !== null) {
      if (!isRecord(input.geometry)) {
        throw new Error("geometry is invalid, must be Polygon or MultiPolygon");
      }
      collectGeometry(
        input.geometry,
        input.properties,
        iterations,
        budget,
        targets
      );
    }
  } else {
    collectGeometry(input, undefined, iterations, budget, targets);
  }

  return targets;
}

// Deep-clone a LinearRing without aliasing positions or the closing vertex.
function cloneRing(ring: readonly Position[]): Position[] {
  const outRing: Position[] = new Array<Position>(ring.length);
  for (let i = 0; i < ring.length; i++) {
    outRing[i] = [...ring[i]];
  }
  return outRing;
}

// Perform a single 2D Chaikin smoothing pass on a closed LinearRing.
function smoothRingOnce(ring: readonly Position[]): Position[] {
  const edgeCount = ring.length - 1;
  const outRing: Position[] = new Array<Position>(edgeCount * 2 + 1);
  let outIdx = 0;

  for (let i = 0; i < edgeCount; i++) {
    const p0 = ring[i];
    const p1 = ring[i + 1];
    const p0x = p0[0];
    const p0y = p0[1];
    const p1x = p1[0];
    const p1y = p1[1];
    outRing[outIdx++] = [0.75 * p0x + 0.25 * p1x, 0.75 * p0y + 0.25 * p1y];
    outRing[outIdx++] = [0.25 * p0x + 0.75 * p1x, 0.25 * p0y + 0.75 * p1y];
  }

  outRing[outIdx] = [outRing[0][0], outRing[0][1]];
  return outRing;
}

// Smooth a validated LinearRing for the specified number of iterations.
function smoothRing(ring: readonly Position[], iterations: number): Position[] {
  if (iterations === 0) {
    return cloneRing(ring);
  }
  let current = smoothRingOnce(ring);
  for (let i = 1; i < iterations; i++) {
    current = smoothRingOnce(current);
  }
  return current;
}

// Smooth all LinearRings of a validated Polygon coordinate array.
function smoothPolygonCoords(
  coords: readonly (readonly Position[])[],
  iterations: number
): Position[][] {
  const out: Position[][] = new Array<Position[]>(coords.length);
  for (let i = 0; i < coords.length; i++) {
    out[i] = smoothRing(coords[i], iterations);
  }
  return out;
}

// Smooth all sub-polygons of a validated MultiPolygon coordinate array.
function smoothMultiPolygonCoords(
  coords: readonly (readonly (readonly Position[])[])[],
  iterations: number
): Position[][][] {
  const out: Position[][][] = new Array<Position[][]>(coords.length);
  for (let i = 0; i < coords.length; i++) {
    out[i] = smoothPolygonCoords(coords[i], iterations);
  }
  return out;
}

export { polygonSmooth };
export default polygonSmooth;
