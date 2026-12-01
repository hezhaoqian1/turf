import { Feature, GeoJsonProperties, Point } from "geojson";
import { point, AllGeoJSON } from "@turf/helpers";

type WalkFrame =
  { kind: "enter"; geom: unknown } | { kind: "exit"; gc: object };

const F64_VIEW = new DataView(new ArrayBuffer(8));
// Safe normal magnitude bounds preventing overflow or subnormal underflow on the fast path.
const FAST_MIN_ABS = 1e-200;
const FAST_MAX_ABS = 1e200;
// Trigger exact BigInt accumulation when cancellation exceeds condition number 10 (|sum| < 0.1 * absSum)
// or coordinate magnitudes span more than 10^6 (preventing small-term absorption).
const FAST_MIN_COND_RATIO = 0.1;
const FAST_MAX_DYNAMIC_RANGE = 1e6;

/**
 * Computes the centroid as the mean of all vertices within the object.
 *
 * @function
 * @param {GeoJSON} geojson GeoJSON to be centered
 * @param {Object} [options={}] Optional Parameters
 * @param {Object} [options.properties={}] an Object that is used as the {@link Feature}'s properties
 * @returns {Feature<Point>} the centroid of the input object
 * @example
 * var polygon = turf.polygon([[[-81, 41], [-88, 36], [-84, 31], [-80, 33], [-77, 39], [-81, 41]]]);
 *
 * var centroid = turf.centroid(polygon);
 *
 * //addToMap
 * var addToMap = [polygon, centroid]
 */
function centroid<P extends GeoJsonProperties = GeoJsonProperties>(
  geojson: AllGeoJSON,
  options: {
    properties?: P;
  } = {}
): Feature<Point, P> {
  if (geojson === null || geojson === undefined) {
    throw new Error("geojson is required");
  }
  if (!isRecord(geojson)) {
    throw new Error("geojson must be a GeoJSON object");
  }
  if (!isPlainObject(options)) {
    throw new Error("options must be a plain object");
  }

  let xSum = 0;
  let xAbsSum = 0;
  let xMaxAbs = 0;
  let xMinAbs = Infinity;

  let ySum = 0;
  let yAbsSum = 0;
  let yMaxAbs = 0;
  let yMinAbs = Infinity;

  let len = 0;

  const root = geojson as unknown as Record<string, unknown>;
  visitGeoJSON(root, (x, y) => {
    const ax = Math.abs(x);
    xSum += x;
    xAbsSum += ax;
    if (ax > xMaxAbs) xMaxAbs = ax;
    if (ax > 0 && ax < xMinAbs) xMinAbs = ax;

    const ay = Math.abs(y);
    ySum += y;
    yAbsSum += ay;
    if (ay > yMaxAbs) yMaxAbs = ay;
    if (ay > 0 && ay < yMinAbs) yMinAbs = ay;

    len++;
  });

  if (len === 0) {
    throw new Error("geojson contains no coordinates");
  }

  const fastX = tryFastMean(xSum, xAbsSum, xMaxAbs, xMinAbs, len);
  const fastY = tryFastMean(ySum, yAbsSum, yMaxAbs, yMinAbs, len);

  if (fastX !== null && fastY !== null) {
    return point([fastX, fastY], options.properties);
  }

  const xBuckets = new Array<bigint>(64).fill(0n);
  const yBuckets = new Array<bigint>(64).fill(0n);
  const needX = fastX === null;
  const needY = fastY === null;
  let exactLen = 0;

  visitGeoJSON(root, (x, y) => {
    if (needX) addToBuckets(xBuckets, x);
    if (needY) addToBuckets(yBuckets, y);
    exactLen++;
  });

  if (exactLen === 0) {
    throw new Error("geojson contains no coordinates");
  }

  const meanX =
    fastX !== null ? fastX : exactMeanFromBuckets(xBuckets, exactLen);
  const meanY =
    fastY !== null ? fastY : exactMeanFromBuckets(yBuckets, exactLen);

  return point([meanX, meanY], options.properties);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    return true;
  }
  return (
    Object.getPrototypeOf(proto) === null &&
    Object.prototype.toString.call(value) === "[object Object]"
  );
}

// Preserves bit-for-bit upstream float64 mean on well-conditioned, same-scale normal inputs
// while delegating overflow, subnormals, cancellation, and wide dynamic-range mixes to exact BigInt.
function tryFastMean(
  sum: number,
  absSum: number,
  maxAbs: number,
  minAbs: number,
  len: number
): number | null {
  if (maxAbs === 0) {
    return 0;
  }
  if (len === 1) {
    return sum === 0 ? 0 : sum;
  }
  if (
    maxAbs > FAST_MAX_ABS ||
    minAbs < FAST_MIN_ABS ||
    !Number.isFinite(sum) ||
    !Number.isFinite(absSum) ||
    Math.abs(sum) < FAST_MIN_COND_RATIO * absSum ||
    maxAbs > FAST_MAX_DYNAMIC_RANGE * minAbs
  ) {
    return null;
  }
  const mean = sum / len;
  if (!Number.isFinite(mean)) {
    return null;
  }
  return mean === 0 ? 0 : mean;
}

// 64 buckets of 32-bit shifts cover the full finite IEEE-754 exponent span [-1074, 971] (shifts 0..2045).
function addToBuckets(buckets: bigint[], value: number): void {
  if (value === 0) return;
  F64_VIEW.setFloat64(0, value, false);
  const bits = F64_VIEW.getBigUint64(0, false);
  const neg = bits >> 63n !== 0n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & 0xfffffffffffffn;
  const mag = expBits === 0 ? frac : (1n << 52n) | frac;
  const shift = expBits === 0 ? 0 : expBits - 1;
  const bucket = shift >>> 5;
  const offset = shift & 31;
  const term = mag << BigInt(offset);
  buckets[bucket] = neg ? buckets[bucket] - term : buckets[bucket] + term;
}

function combineBuckets(buckets: bigint[]): bigint {
  let total = 0n;
  for (let i = buckets.length - 1; i >= 0; i--) {
    total = (total << 32n) + buckets[i];
  }
  return total;
}

function bitLength(n: bigint): number {
  const hex = n.toString(16);
  const top = parseInt(hex[0], 16);
  return (hex.length - 1) * 4 + (32 - Math.clz32(top));
}

// Exact IEEE-754 round-to-nearest-even conversion of (sum * 2^-1074) / len to float64.
function exactMeanFromBuckets(buckets: bigint[], len: number): number {
  const num = combineBuckets(buckets);
  if (num === 0n) {
    return 0;
  }
  const neg = num < 0n;
  const absNum = neg ? -num : num;
  const den = BigInt(len);

  const diff = bitLength(absNum) - bitLength(den);
  let floorLog2Ratio = diff;
  if (diff >= 0) {
    if (absNum < den << BigInt(diff)) {
      floorLog2Ratio = diff - 1;
    }
  } else if (absNum << BigInt(-diff) < den) {
    floorLog2Ratio = diff - 1;
  }

  const exp = floorLog2Ratio - 1074;
  const ulpExp = exp >= -1022 ? exp - 52 : -1074;
  const shiftRight = ulpExp + 1074;
  const scaledDen = shiftRight === 0 ? den : den << BigInt(shiftRight);

  let q = absNum / scaledDen;
  const rem = absNum % scaledDen;
  const twiceRem = rem << 1n;
  if (twiceRem > scaledDen || (twiceRem === scaledDen && (q & 1n) === 1n)) {
    q += 1n;
  }

  if (q === 0n) {
    return 0;
  }

  let expBits: bigint;
  let frac: bigint;
  if (exp < -1022) {
    if (q === 1n << 52n) {
      expBits = 1n;
      frac = 0n;
    } else {
      expBits = 0n;
      frac = q;
    }
  } else if (q === 1n << 53n) {
    const nextExpBits = exp + 1024;
    if (nextExpBits >= 2047) {
      return neg ? -Number.MAX_VALUE : Number.MAX_VALUE;
    }
    expBits = BigInt(nextExpBits);
    frac = 0n;
  } else {
    expBits = BigInt(exp + 1023);
    frac = q & 0xfffffffffffffn;
  }

  const bits = (neg ? 1n << 63n : 0n) | (expBits << 52n) | frac;
  F64_VIEW.setBigUint64(0, bits, false);
  return F64_VIEW.getFloat64(0, false);
}

function assertValidPosition(pos: unknown): asserts pos is number[] {
  if (!Array.isArray(pos)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  const len = pos.length;
  if (len < 2) {
    throw new Error("Invalid GeoJSON position: must have at least 2 elements");
  }
  if (!(0 in pos) || !(1 in pos)) {
    throw new Error("Invalid GeoJSON coordinates: sparse array");
  }
  const x: unknown = pos[0];
  const y: unknown = pos[1];
  if (
    typeof x !== "number" ||
    !Number.isFinite(x) ||
    typeof y !== "number" ||
    !Number.isFinite(y)
  ) {
    throw new Error("Invalid GeoJSON coordinates: must be finite numbers");
  }
  for (let i = 2; i < len; i++) {
    if (!(i in pos)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    const extra: unknown = pos[i];
    if (typeof extra !== "number" || !Number.isFinite(extra)) {
      throw new Error("Invalid GeoJSON coordinates: must be finite numbers");
    }
  }
}

function visitPositionList(
  coords: unknown,
  onCoord: (x: number, y: number) => void
): void {
  if (!Array.isArray(coords)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    const pos: unknown = coords[i];
    assertValidPosition(pos);
    onCoord(pos[0], pos[1]);
  }
}

function visitMultiLine(
  coords: unknown,
  onCoord: (x: number, y: number) => void
): void {
  if (!Array.isArray(coords)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    visitPositionList(coords[i], onCoord);
  }
}

// Excludes the final vertex of a Polygon/MultiPolygon ring only when XY actually wraps.
function visitRing(
  ring: unknown,
  onCoord: (x: number, y: number) => void
): void {
  if (!Array.isArray(ring)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  const len = ring.length;
  if (len === 0) {
    return;
  }
  if (!(0 in ring)) {
    throw new Error("Invalid GeoJSON coordinates: sparse array");
  }
  const first: unknown = ring[0];
  assertValidPosition(first);

  let stop = len;
  if (len >= 2) {
    const lastIdx = len - 1;
    if (!(lastIdx in ring)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    const last: unknown = ring[lastIdx];
    assertValidPosition(last);
    if (first[0] === last[0] && first[1] === last[1]) {
      stop = lastIdx;
    }
  }

  onCoord(first[0], first[1]);
  for (let i = 1; i < stop; i++) {
    if (!(i in ring)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    const pos: unknown = ring[i];
    assertValidPosition(pos);
    onCoord(pos[0], pos[1]);
  }
}

function visitPolygon(
  coords: unknown,
  onCoord: (x: number, y: number) => void
): void {
  if (!Array.isArray(coords)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    visitRing(coords[i], onCoord);
  }
}

function visitMultiPolygon(
  coords: unknown,
  onCoord: (x: number, y: number) => void
): void {
  if (!Array.isArray(coords)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    visitPolygon(coords[i], onCoord);
  }
}

function visitLeafGeometry(
  geom: Record<string, unknown>,
  onCoord: (x: number, y: number) => void
): void {
  switch (geom.type) {
    case "Point": {
      const pos = geom.coordinates;
      assertValidPosition(pos);
      onCoord(pos[0], pos[1]);
      break;
    }
    case "MultiPoint":
    case "LineString":
      visitPositionList(geom.coordinates, onCoord);
      break;
    case "MultiLineString":
      visitMultiLine(geom.coordinates, onCoord);
      break;
    case "Polygon":
      visitPolygon(geom.coordinates, onCoord);
      break;
    case "MultiPolygon":
      visitMultiPolygon(geom.coordinates, onCoord);
      break;
    default:
      throw new Error("Unknown Geometry Type");
  }
}

// Iterative, cycle-safe traversal for arbitrary-depth GeometryCollections.
function visitGeometry(
  rootGeom: unknown,
  onCoord: (x: number, y: number) => void
): void {
  if (!isRecord(rootGeom)) {
    throw new Error("Invalid GeoJSON geometry");
  }
  if (rootGeom.type !== "GeometryCollection") {
    visitLeafGeometry(rootGeom, onCoord);
    return;
  }

  const ancestors = new Set<object>();
  const stack: WalkFrame[] = [{ kind: "enter", geom: rootGeom }];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    if (frame.kind === "exit") {
      ancestors.delete(frame.gc);
      continue;
    }

    const geom = frame.geom;
    if (!isRecord(geom)) {
      throw new Error("Invalid GeoJSON geometry");
    }
    if (geom.type === "GeometryCollection") {
      if (ancestors.has(geom)) {
        throw new Error("Circular reference detected in GeometryCollection");
      }
      const geometries = geom.geometries;
      if (!Array.isArray(geometries)) {
        throw new Error(
          "Invalid GeometryCollection: geometries must be an array"
        );
      }
      ancestors.add(geom);
      stack.push({ kind: "exit", gc: geom });
      for (let i = geometries.length - 1; i >= 0; i--) {
        if (!(i in geometries)) {
          throw new Error(
            "Invalid GeometryCollection: sparse geometries array"
          );
        }
        stack.push({ kind: "enter", geom: geometries[i] });
      }
      continue;
    }

    visitLeafGeometry(geom, onCoord);
  }
}

function visitFeature(
  feat: unknown,
  onCoord: (x: number, y: number) => void
): void {
  if (!isRecord(feat) || feat.type !== "Feature") {
    throw new Error("Invalid GeoJSON Feature");
  }
  if (feat.geometry === null) {
    return;
  }
  if (feat.geometry === undefined) {
    throw new Error("Invalid GeoJSON Feature: missing geometry");
  }
  visitGeometry(feat.geometry, onCoord);
}

function visitGeoJSON(
  root: Record<string, unknown>,
  onCoord: (x: number, y: number) => void
): void {
  const type = root.type;
  if (type === "FeatureCollection") {
    const features = root.features;
    if (!Array.isArray(features)) {
      throw new Error("Invalid FeatureCollection: features must be an array");
    }
    for (let i = 0; i < features.length; i++) {
      if (!(i in features)) {
        throw new Error("Invalid FeatureCollection: sparse features array");
      }
      visitFeature(features[i], onCoord);
    }
    return;
  }
  if (type === "Feature") {
    visitFeature(root, onCoord);
    return;
  }
  visitGeometry(root, onCoord);
}

export { centroid };
export default centroid;
