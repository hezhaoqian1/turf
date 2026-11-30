import {
  BBox,
  Feature,
  GeoJsonProperties,
  Geometry,
  LineString,
  MultiLineString,
  MultiPoint,
  MultiPolygon,
  Point,
  Polygon,
  Position,
} from "geojson";
import { feature, Id } from "@turf/helpers";

const SPLITTER = 134217729;
const F64_VIEW = new DataView(new ArrayBuffer(8));
const EXP_A = new Float64Array(16);
const EXP_B = new Float64Array(16);
const INVALID_COORDS =
  "Coordinates must contain arrays of at least two finite numbers";

type CleanableGeometry =
  Point | MultiPoint | LineString | MultiLineString | Polygon | MultiPolygon;

/**
 * Removes redundant coordinates from any GeoJSON Geometry.
 *
 * @function
 * @param {Geometry|Feature} geojson Feature or Geometry
 * @param {Object} [options={}] Optional parameters
 * @param {boolean} [options.mutate=false] allows GeoJSON input to be mutated
 * @returns {Geometry|Feature} the cleaned input Feature/Geometry
 * @example
 * var line = turf.lineString([[0, 0], [0, 2], [0, 5], [0, 8], [0, 8], [0, 10]]);
 * var multiPoint = turf.multiPoint([[0, 0], [0, 0], [2, 2]]);
 *
 * turf.cleanCoords(line).geometry.coordinates;
 * //= [[0, 0], [0, 10]]
 *
 * turf.cleanCoords(multiPoint).geometry.coordinates;
 * //= [[0, 0], [2, 2]]
 */
function cleanCoords<T extends Feature<Geometry | null, unknown> | Geometry>(
  geojson: T,
  options: {
    mutate?: boolean;
  } = {}
): T {
  // Backwards compatible with v4.0 boolean mutate argument
  const rawOptions: unknown = options;
  let mutate = false;
  if (typeof rawOptions === "boolean") {
    mutate = rawOptions;
  } else if (isRecord(rawOptions)) {
    mutate = rawOptions.mutate === true;
  } else {
    throw new Error("options must be an object");
  }

  if (!geojson) throw new Error("geojson is required");
  if (!isRecord(geojson)) {
    throw new Error("geojson must be a GeoJSON Feature or Geometry");
  }

  const isFeature = geojson.type === "Feature";
  const geom = isFeature ? geojson.geometry : geojson;
  if (!isRecord(geom) || typeof geom.type !== "string") {
    throw new Error("geojson must contain a valid geometry");
  }
  const type = geom.type;
  const rawCoords = geom.coordinates;
  let newCoords: CleanableGeometry["coordinates"];

  switch (type) {
    case "LineString":
      newCoords = cleanLine(rawCoords, false, mutate);
      break;
    case "MultiLineString": {
      if (!Array.isArray(rawCoords)) throw new Error(INVALID_COORDS);
      const lines: Position[][] = [];
      for (let i = 0; i < rawCoords.length; i++) {
        if (!(i in rawCoords)) throw new Error(INVALID_COORDS);
        lines.push(cleanLine(rawCoords[i], false, mutate));
      }
      newCoords = lines;
      break;
    }
    case "Polygon": {
      if (!Array.isArray(rawCoords)) throw new Error(INVALID_COORDS);
      const rings: Position[][] = [];
      for (let i = 0; i < rawCoords.length; i++) {
        if (!(i in rawCoords)) throw new Error(INVALID_COORDS);
        rings.push(cleanLine(rawCoords[i], true, mutate));
      }
      newCoords = rings;
      break;
    }
    case "MultiPolygon": {
      if (!Array.isArray(rawCoords)) throw new Error(INVALID_COORDS);
      const polys: Position[][][] = [];
      for (let i = 0; i < rawCoords.length; i++) {
        if (!(i in rawCoords) || !Array.isArray(rawCoords[i])) {
          throw new Error(INVALID_COORDS);
        }
        const poly = rawCoords[i] as unknown[];
        const polyPoints: Position[][] = [];
        for (let j = 0; j < poly.length; j++) {
          if (!(j in poly)) throw new Error(INVALID_COORDS);
          polyPoints.push(cleanLine(poly[j], true, mutate));
        }
        polys.push(polyPoints);
      }
      newCoords = polys;
      break;
    }
    case "Point": {
      const pos = validatePosition(rawCoords);
      newCoords = mutate ? pos : clonePosition(pos);
      break;
    }
    case "MultiPoint": {
      if (!Array.isArray(rawCoords)) throw new Error(INVALID_COORDS);
      const existing = new Set<string>();
      const pts: Position[] = [];
      for (let i = 0; i < rawCoords.length; i++) {
        if (!(i in rawCoords)) throw new Error(INVALID_COORDS);
        const pos = validatePosition(rawCoords[i]);
        const key = pos.join(",");
        if (!existing.has(key)) {
          existing.add(key);
          pts.push(mutate ? pos : clonePosition(pos));
        }
      }
      newCoords = pts;
      break;
    }
    default:
      throw new Error(type + " geometry not supported");
  }

  if (mutate) {
    geom.coordinates = newCoords;
    return geojson;
  }

  const outGeom = buildGeometry(type, newCoords, geom.bbox);
  if (!isFeature) {
    return outGeom as T;
  }

  const props = isRecord(geojson.properties)
    ? { ...geojson.properties }
    : (geojson.properties as GeoJsonProperties);
  const featOpts: { bbox?: BBox; id?: Id } = {};
  if (Array.isArray(geojson.bbox)) {
    featOpts.bbox = geojson.bbox.slice() as BBox;
  }
  if (geojson.id === 0 || geojson.id) {
    featOpts.id = geojson.id as Id;
  }
  return feature(outGeom, props, featOpts) as T;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function clonePosition(pos: Position): Position {
  return pos.length === 2 ? [pos[0], pos[1]] : pos.slice();
}

function buildGeometry(
  type: CleanableGeometry["type"],
  coordinates: CleanableGeometry["coordinates"],
  bbox: unknown
): CleanableGeometry {
  const out = { type, coordinates } as CleanableGeometry;
  if (Array.isArray(bbox)) {
    out.bbox = bbox.slice() as BBox;
  }
  return out;
}

function validatePosition(pos: unknown): Position {
  if (!Array.isArray(pos)) {
    throw new Error(INVALID_COORDS);
  }
  const len = pos.length;
  if (len === 2) {
    const x = pos[0];
    const y = pos[1];
    if (
      typeof x === "number" &&
      typeof y === "number" &&
      Number.isFinite(x) &&
      Number.isFinite(y)
    ) {
      return pos as Position;
    }
    throw new Error(INVALID_COORDS);
  }
  if (len < 2) {
    throw new Error(INVALID_COORDS);
  }
  for (let i = 0; i < len; i++) {
    const v = pos[i];
    if (!(i in pos) || typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error(INVALID_COORDS);
    }
  }
  return pos as Position;
}

function cleanLine(
  line: unknown,
  isPolygon: boolean,
  mutate: boolean
): Position[] {
  if (!Array.isArray(line)) {
    throw new Error(INVALID_COORDS);
  }
  const len = line.length;
  for (let i = 0; i < len; i++) {
    validatePosition(line[i]);
  }
  const points = line as Position[];

  if (isPolygon) {
    if (len < 4) {
      throw new Error("invalid polygon, fewer than 4 points");
    }
    if (!equals(points[0], points[len - 1])) {
      throw new Error("invalid polygon, first and last points not equal");
    }
  } else if (len < 2) {
    return len === 0 ? [] : [mutate ? points[0] : clonePosition(points[0])];
  } else if (len === 2) {
    return mutate
      ? points
      : [clonePosition(points[0]), clonePosition(points[1])];
  }

  const newPoints: Position[] = [];

  // Segments based approach. With initial segment a-b, keep comparing to a
  // longer segment a-c and as long as b is still on a-c, b is a redundant
  // point.
  let a = 0;
  let b = 1;
  let c = 2;

  // Guaranteed we'll use the first point.
  newPoints.push(mutate ? points[a] : clonePosition(points[a]));
  // While there is still room to extend the segment ...
  while (c < len) {
    if (isPointOnSegmentExact(points[b], points[a], points[c])) {
      // b is on a-c, so we can discard point b, and extend a-b to be the same
      // as a-c as the basis for comparison during the next iteration.
      b = c;
    } else {
      // b is NOT on a-c, suggesting a-c is not an extension of a-b. Commit a-b
      // as a necessary segment.
      newPoints.push(mutate ? points[b] : clonePosition(points[b]));

      // Make our a-b for the next iteration start from the end of the segment
      // that was just locked in i.e. next a-b should be the current b-(b+1).
      a = b;
      b++;
      c = b;
    }
    // Plan to look at the next point during the next iteration.
    c++;
  }
  // No remaining points, so commit the current a-b segment.
  newPoints.push(mutate ? points[b] : clonePosition(points[b]));

  if (isPolygon) {
    if (newPoints.length < 4) {
      throw new Error("invalid polygon, fewer than 4 points");
    }
    // For polygons need to make sure the start / end point wasn't one of the
    // points that needed to be cleaned.
    // https://github.com/Turfjs/turf/issues/2406
    // For points [a, b, c, ..., z, a]
    // if a is on line b-z, it too can be removed. New array becomes
    // [b, c, ..., z, b]
    if (
      isPointOnSegmentExact(
        newPoints[0],
        newPoints[1],
        newPoints[newPoints.length - 2]
      )
    ) {
      newPoints.shift(); // Discard starting point.
      newPoints.pop(); // Discard closing point.
      newPoints.push(clonePosition(newPoints[0])); // Duplicate closing point without aliasing.
    }

    // (Multi)Polygons must have at least 4 points and be closed.
    if (newPoints.length < 4) {
      throw new Error("invalid polygon, fewer than 4 points");
    }
    if (!equals(newPoints[0], newPoints[newPoints.length - 1])) {
      throw new Error("invalid polygon, first and last points not equal");
    }
  }

  return newPoints;
}

function equals(pt1: Position, pt2: Position): boolean {
  return pt1[0] === pt2[0] && pt1[1] === pt2[1];
}

function isSafeFloatCoord(x: number): boolean {
  const ax = Math.abs(x);
  return ax === 0 || (ax >= 1e-120 && ax <= 1e120);
}

function twoProdErr(a: number, b: number, x: number): number {
  const ca = SPLITTER * a;
  const ahi = ca - (ca - a);
  const alo = a - ahi;
  const cb = SPLITTER * b;
  const bhi = cb - (cb - b);
  const blo = b - bhi;
  return alo * blo - (x - ahi * bhi - alo * bhi - ahi * blo);
}

function growExpBuf(
  src: Float64Array,
  len: number,
  dst: Float64Array,
  b: number
): number {
  if (b === 0) {
    for (let i = 0; i < len; i++) dst[i] = src[i];
    return len;
  }
  let outLen = 0;
  let q = b;
  for (let i = 0; i < len; i++) {
    const a = src[i];
    const sum = q + a;
    const bv = sum - q;
    const err = q - (sum - bv) + (a - bv);
    if (err !== 0) dst[outLen++] = err;
    q = sum;
  }
  if (q !== 0) dst[outLen++] = q;
  return outLen;
}

function addProdBuf(len: number, a: number, b: number, sign: 1 | -1): number {
  if (a === 0 || b === 0) return len;
  const x = a * b;
  const err = twoProdErr(a, b, x);
  const midLen = growExpBuf(EXP_A, len, EXP_B, sign * err);
  return growExpBuf(EXP_B, midLen, EXP_A, sign * x);
}

// Zero-allocation exact-sign orientation predicate for (b - a) x (c - a) across all finite float64.
function orient2dSign(a: Position, b: Position, c: Position): -1 | 0 | 1 {
  const ax = a[0];
  const ay = a[1];
  const bx = b[0];
  const by = b[1];
  const cx = c[0];
  const cy = c[1];
  const ux = bx - ax;
  const uy = by - ay;
  const vx = cx - ax;
  const vy = cy - ay;
  const p1 = ux * vy;
  const p2 = uy * vx;
  const det = p1 - p2;
  const z1 = ux === 0 || vy === 0;
  const z2 = uy === 0 || vx === 0;
  if (z1 && z2) return 0;

  const errSum = Math.abs(p1) + Math.abs(p2);
  if (
    errSum >= 1e-240 &&
    errSum <= 1e240 &&
    det !== 0 &&
    (z1 ||
      z2 ||
      p1 > 0 !== p2 > 0 ||
      Math.abs(det) > 4 * Number.EPSILON * errSum)
  ) {
    return det > 0 ? 1 : -1;
  }

  if (
    !isSafeFloatCoord(ax) ||
    !isSafeFloatCoord(ay) ||
    !isSafeFloatCoord(bx) ||
    !isSafeFloatCoord(by) ||
    !isSafeFloatCoord(cx) ||
    !isSafeFloatCoord(cy)
  ) {
    return orient2dBigSign(a, b, c);
  }

  // Exact differences fast-exact check (zero allocations for grid / dyadic / exact-diff points)
  let bv = bx - ux;
  const uxErr = bx - (ux + bv) + (bv - ax);
  bv = by - uy;
  const uyErr = by - (uy + bv) + (bv - ay);
  bv = cx - vx;
  const vxErr = cx - (vx + bv) + (bv - ax);
  bv = cy - vy;
  const vyErr = cy - (vy + bv) + (bv - ay);
  if (uxErr === 0 && uyErr === 0 && vxErr === 0 && vyErr === 0) {
    const e1 = twoProdErr(ux, vy, p1);
    const e2 = twoProdErr(uy, vx, p2);
    if (p1 === p2) return e1 > e2 ? 1 : e1 < e2 ? -1 : 0;
  }

  let len = addProdBuf(0, bx, cy, 1);
  len = addProdBuf(len, bx, ay, -1);
  len = addProdBuf(len, ax, cy, -1);
  len = addProdBuf(len, by, cx, -1);
  len = addProdBuf(len, by, ax, 1);
  len = addProdBuf(len, ay, cx, 1);
  if (len === 0) return 0;
  return EXP_A[len - 1] > 0 ? 1 : -1;
}

// Extracts exact IEEE-754 dyadic rational [m, e] representing m * 2^e for finite x.
function floatToDyadic(x: number): [bigint, number] {
  if (x === 0) return [0n, 0];
  F64_VIEW.setFloat64(0, x, false);
  const bits = F64_VIEW.getBigUint64(0, false);
  const neg = bits >> 63n !== 0n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & 0xfffffffffffffn;
  const mag = expBits === 0 ? frac : (1n << 52n) | frac;
  const exp = expBits === 0 ? -1074 : expBits - 1075;
  return [neg ? -mag : mag, exp];
}

function align3(v0: number, v1: number, v2: number): [bigint, bigint, bigint] {
  const [m0, e0] = floatToDyadic(v0);
  const [m1, e1] = floatToDyadic(v1);
  const [m2, e2] = floatToDyadic(v2);
  let minE = Infinity;
  if (m0 !== 0n && e0 < minE) minE = e0;
  if (m1 !== 0n && e1 < minE) minE = e1;
  if (m2 !== 0n && e2 < minE) minE = e2;
  if (minE === Infinity) return [0n, 0n, 0n];
  return [
    m0 === 0n ? 0n : m0 << BigInt(e0 - minE),
    m1 === 0n ? 0n : m1 << BigInt(e1 - minE),
    m2 === 0n ? 0n : m2 << BigInt(e2 - minE),
  ];
}

// Overflow/underflow-proof exact orientation predicate via IEEE-754 dyadic BigInt arithmetic.
function orient2dBigSign(a: Position, b: Position, c: Position): -1 | 0 | 1 {
  const [ax, bx, cx] = align3(a[0], b[0], c[0]);
  const [ay, by, cy] = align3(a[1], b[1], c[1]);
  const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  return det > 0n ? 1 : det < 0n ? -1 : 0;
}

function isPointOnSegmentExact(
  pt: Position,
  a: Position,
  b: Position
): boolean {
  const px = pt[0];
  const py = pt[1];
  const ax = a[0];
  const ay = a[1];
  const bx = b[0];
  const by = b[1];
  const minX = ax <= bx ? ax : bx;
  const maxX = ax >= bx ? ax : bx;
  if (px < minX || px > maxX) return false;
  const minY = ay <= by ? ay : by;
  const maxY = ay >= by ? ay : by;
  if (py < minY || py > maxY) return false;
  if ((px === ax && py === ay) || (px === bx && py === by)) return true;
  return orient2dSign(a, b, pt) === 0;
}

export { cleanCoords };
export default cleanCoords;
