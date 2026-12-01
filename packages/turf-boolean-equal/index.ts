import { Feature, Geometry, Position } from "geojson";
import { cleanCoords } from "@turf/clean-coords";

type CleanedGeometry =
  | { type: "Null" }
  | { type: "Point"; coordinates: Position }
  | { type: "MultiPoint"; coordinates: Position[] }
  | { type: "LineString"; coordinates: Position[] }
  | { type: "MultiLineString"; coordinates: Position[][] }
  | { type: "Polygon"; coordinates: Position[][] }
  | { type: "MultiPolygon"; coordinates: Position[][][] }
  | { type: "GeometryCollection"; geometries: CleanedGeometry[] };

interface ParsedGeoJsonInput {
  isFeature: boolean;
  properties: unknown;
  geometry: Geometry | null;
}

interface CleanCache {
  ulpRing?: Map<Position[], Position[]>;
  tolRing?: Map<Position[], Position[]>;
  ulpLine?: Map<Position[], Position[]>;
  tolLine?: Map<Position[], Position[]>;
}

const ULP_COLLINEAR_FACTOR = 64 * Number.EPSILON;
const SPLITTER = 134217729;
const F64_VIEW = new DataView(new ArrayBuffer(8));
const INVALID_COORDS =
  "Coordinates must contain arrays of at least two finite numbers";

const SUPPORTED_GEOMETRY_TYPES = new Set([
  "Point",
  "MultiPoint",
  "LineString",
  "MultiLineString",
  "Polygon",
  "MultiPolygon",
  "GeometryCollection",
]);

/**
 * Determine whether two geometries of the same type have identical X,Y coordinate values.
 * See http://edndoc.esri.com/arcsde/9.0/general_topics/understand_spatial_relations.htm
 *
 * @function
 * @param {Geometry|Feature} feature1 GeoJSON input
 * @param {Geometry|Feature} feature2 GeoJSON input
 * @param {Object} [options={}] Optional parameters
 * @param {number} [options.precision=6] decimal precision to use when comparing coordinates
 * @returns {boolean} true if the objects are equal, false otherwise
 * @example
 * var pt1 = turf.point([0, 0]);
 * var pt2 = turf.point([0, 0]);
 * var pt3 = turf.point([1, 1]);
 *
 * turf.booleanEqual(pt1, pt2);
 * //= true
 * turf.booleanEqual(pt2, pt3);
 * //= false
 */
function booleanEqual(
  feature1: Feature<Geometry | null, unknown> | Geometry,
  feature2: Feature<Geometry | null, unknown> | Geometry,
  options: {
    precision?: number;
  } = {}
): boolean {
  const rawOptions: unknown = options;
  if (
    rawOptions !== undefined &&
    rawOptions !== null &&
    !isRecord(rawOptions)
  ) {
    throw new Error("options must be an object");
  }

  const rawPrecision: unknown =
    rawOptions === undefined || rawOptions === null
      ? undefined
      : rawOptions.precision;

  let precision: number;
  if (
    rawPrecision === undefined ||
    rawPrecision === null ||
    (typeof rawPrecision === "number" && Number.isNaN(rawPrecision))
  ) {
    precision = 6;
  } else if (typeof rawPrecision === "number" && rawPrecision >= 0) {
    precision = rawPrecision;
  } else {
    throw new Error("precision must be a positive number");
  }

  const parsed1 = parseGeoJsonInput(feature1, "feature1");
  const parsed2 = parseGeoJsonInput(feature2, "feature2");

  const geom1 = parsed1.geometry;
  const geom2 = parsed2.geometry;

  if (geom1 === null || geom2 === null) {
    if (geom1 !== geom2) return false;
    // Both inputs are Features with null geometry: compare properties.
    const props1 =
      parsed1.properties === undefined || parsed1.properties === null
        ? {}
        : parsed1.properties;
    const props2 =
      parsed2.properties === undefined || parsed2.properties === null
        ? {}
        : parsed2.properties;
    return isDeepEqualProperties(props1, props2, new Map());
  }

  if (geom1.type !== geom2.type) return false;

  if (parsed1.isFeature && parsed2.isFeature) {
    const props1 =
      parsed1.properties === undefined || parsed1.properties === null
        ? {}
        : parsed1.properties;
    const props2 =
      parsed2.properties === undefined || parsed2.properties === null
        ? {}
        : parsed2.properties;
    if (!isDeepEqualProperties(props1, props2, new Map())) {
      return false;
    }
  }

  const tol = precision === Infinity ? 0 : Math.pow(10, -precision);
  const cleaned1 = normalizeGeometry(geom1, new Set());
  const cleaned2 = normalizeGeometry(geom2, new Set());
  return compareCleanedGeometries(cleaned1, cleaned2, tol, {});
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function isSupportedGeometryType(type: string): boolean {
  return SUPPORTED_GEOMETRY_TYPES.has(type);
}

function parseGeoJsonInput(input: unknown, name: string): ParsedGeoJsonInput {
  if (input === undefined || input === null) {
    throw new Error(name + " is required");
  }
  if (!isRecord(input) || typeof input.type !== "string") {
    throw new Error(name + " must be a GeoJSON Feature or Geometry");
  }

  if (input.type === "Feature") {
    const geom = input.geometry;
    if (geom === null) {
      return {
        isFeature: true,
        properties: input.properties,
        geometry: null,
      };
    }
    if (!isRecord(geom) || typeof geom.type !== "string") {
      throw new Error(name + " must contain a valid geometry");
    }
    if (!isSupportedGeometryType(geom.type)) {
      throw new Error(geom.type + " geometry not supported");
    }
    return {
      isFeature: true,
      properties: input.properties,
      geometry: geom as unknown as Geometry,
    };
  }

  if (!isSupportedGeometryType(input.type)) {
    throw new Error(input.type + " geometry not supported");
  }

  return {
    isFeature: false,
    properties: undefined,
    geometry: input as unknown as Geometry,
  };
}

function sameValueZero(a: unknown, b: unknown): boolean {
  return (
    a === b ||
    (typeof a === "number" &&
      typeof b === "number" &&
      Number.isNaN(a) &&
      Number.isNaN(b))
  );
}

function isDeepEqualProperties(
  a: unknown,
  b: unknown,
  seen: Map<object, Set<object>>
): boolean {
  if (sameValueZero(a, b)) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  ) {
    return false;
  }

  const aIsArr = Array.isArray(a);
  const bIsArr = Array.isArray(b);
  if (aIsArr !== bIsArr) return false;

  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date &&
      b instanceof Date &&
      sameValueZero(a.getTime(), b.getTime())
    );
  }

  if (a instanceof RegExp || b instanceof RegExp) {
    return (
      a instanceof RegExp &&
      b instanceof RegExp &&
      a.source === b.source &&
      a.flags === b.flags
    );
  }

  let visitedForA = seen.get(a);
  if (visitedForA && visitedForA.has(b)) {
    return true;
  }
  if (!visitedForA) {
    visitedForA = new Set();
    seen.set(a, visitedForA);
  }
  visitedForA.add(b);

  if (aIsArr && bIsArr) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const inA = i in a;
      const inB = i in b;
      if (inA !== inB) return false;
      if (inA && !isDeepEqualProperties(a[i], b[i], seen)) {
        return false;
      }
    }
    return true;
  }

  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  if (keysA.length !== keysB.length) return false;

  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(recB, key)) {
      return false;
    }
    if (!isDeepEqualProperties(recA[key], recB[key], seen)) {
      return false;
    }
  }
  return true;
}

function normalizeGeometry(
  geom: Geometry,
  ancestors: Set<object>
): CleanedGeometry {
  if (geom.type === "GeometryCollection") {
    if (!Array.isArray(geom.geometries)) {
      throw new Error("GeometryCollection must have a geometries array");
    }
    if (ancestors.has(geom)) {
      throw new Error("Circular GeometryCollection reference detected");
    }
    ancestors.add(geom);
    const children: CleanedGeometry[] = [];
    for (let i = 0; i < geom.geometries.length; i++) {
      if (!(i in geom.geometries)) {
        ancestors.delete(geom);
        throw new Error("GeometryCollection contains an invalid geometry");
      }
      const child: unknown = geom.geometries[i];
      if (child === null) {
        children.push({ type: "Null" });
      } else if (
        isRecord(child) &&
        typeof child.type === "string" &&
        isSupportedGeometryType(child.type)
      ) {
        children.push(
          normalizeGeometry(child as unknown as Geometry, ancestors)
        );
      } else {
        ancestors.delete(geom);
        throw new Error("GeometryCollection contains an invalid geometry");
      }
    }
    ancestors.delete(geom);
    return { type: "GeometryCollection", geometries: children };
  }

  if (!geomHasExtraDim(geom)) {
    const cleaned = cleanCoords(geom);
    switch (cleaned.type) {
      case "Point":
        return { type: "Point", coordinates: cleaned.coordinates };
      case "MultiPoint":
        return { type: "MultiPoint", coordinates: cleaned.coordinates };
      case "LineString":
        return {
          type: "LineString",
          coordinates: cleanExactLine(cleaned.coordinates),
        };
      case "MultiLineString":
        return {
          type: "MultiLineString",
          coordinates: cleaned.coordinates.map(cleanExactLine),
        };
      case "Polygon":
        return {
          type: "Polygon",
          coordinates: cleaned.coordinates,
        };
      case "MultiPolygon":
        return {
          type: "MultiPolygon",
          coordinates: cleaned.coordinates,
        };
    }
  }

  switch (geom.type) {
    case "LineString":
      return {
        type: "LineString",
        coordinates: cleanExactLine(cleanLineND(geom.coordinates, false)),
      };
    case "MultiLineString": {
      const raw: unknown = geom.coordinates;
      if (!Array.isArray(raw)) throw new Error(INVALID_COORDS);
      const lines: Position[][] = [];
      for (let i = 0; i < raw.length; i++) {
        if (!(i in raw)) throw new Error(INVALID_COORDS);
        lines.push(cleanExactLine(cleanLineND(raw[i], false)));
      }
      return { type: "MultiLineString", coordinates: lines };
    }
    case "Polygon": {
      const raw: unknown = geom.coordinates;
      if (!Array.isArray(raw)) throw new Error(INVALID_COORDS);
      const rings: Position[][] = [];
      for (let i = 0; i < raw.length; i++) {
        if (!(i in raw)) throw new Error(INVALID_COORDS);
        rings.push(cleanLineND(raw[i], true));
      }
      return { type: "Polygon", coordinates: rings };
    }
    case "MultiPolygon": {
      const raw: unknown = geom.coordinates;
      if (!Array.isArray(raw)) throw new Error(INVALID_COORDS);
      const polys: Position[][][] = [];
      for (let i = 0; i < raw.length; i++) {
        if (!(i in raw) || !Array.isArray(raw[i])) {
          throw new Error(INVALID_COORDS);
        }
        const poly = raw[i] as unknown[];
        const rings: Position[][] = [];
        for (let j = 0; j < poly.length; j++) {
          if (!(j in poly)) throw new Error(INVALID_COORDS);
          rings.push(cleanLineND(poly[j], true));
        }
        polys.push(rings);
      }
      return { type: "MultiPolygon", coordinates: polys };
    }
    case "Point": {
      const cleaned = cleanCoords(geom);
      return { type: "Point", coordinates: cleaned.coordinates };
    }
    case "MultiPoint": {
      const cleaned = cleanCoords(geom);
      return { type: "MultiPoint", coordinates: cleaned.coordinates };
    }
  }
}

function clonePosition(pos: Position): Position {
  return pos.length === 2 ? [pos[0], pos[1]] : pos.slice();
}

function validatePosition(pos: unknown): Position {
  if (!Array.isArray(pos)) {
    throw new Error(INVALID_COORDS);
  }
  const len = pos.length;
  if (len === 2) {
    const x: unknown = pos[0];
    const y: unknown = pos[1];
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
    const v: unknown = pos[i];
    if (!(i in pos) || typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error(INVALID_COORDS);
    }
  }
  return pos as Position;
}

function lineHasExtraDim(line: unknown): boolean {
  if (!Array.isArray(line)) return false;
  for (let i = 0; i < line.length; i++) {
    const p: unknown = line[i];
    if (Array.isArray(p) && p.length > 2) return true;
  }
  return false;
}

function geomHasExtraDim(
  geom: Exclude<Geometry, { type: "GeometryCollection" }>
): boolean {
  switch (geom.type) {
    case "Point":
    case "MultiPoint":
      return false;
    case "LineString":
      return lineHasExtraDim(geom.coordinates);
    case "MultiLineString":
    case "Polygon": {
      const raw: unknown = geom.coordinates;
      if (!Array.isArray(raw)) return false;
      for (let i = 0; i < raw.length; i++) {
        if (lineHasExtraDim(raw[i])) return true;
      }
      return false;
    }
    case "MultiPolygon": {
      const raw: unknown = geom.coordinates;
      if (!Array.isArray(raw)) return false;
      for (let i = 0; i < raw.length; i++) {
        const poly: unknown = raw[i];
        if (!Array.isArray(poly)) continue;
        for (let j = 0; j < poly.length; j++) {
          if (lineHasExtraDim(poly[j])) return true;
        }
      }
      return false;
    }
  }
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

// Exact symmetry-preserving collinearity predicate for (b - a) x (c - a) === 0 across all finite float64.
function isPairCollinearExact(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): boolean {
  if (ax === bx && bx === cx) return true;
  if (ay === by && by === cy) return true;
  const ux = bx - ax;
  const uy = by - ay;
  const vx = cx - ax;
  const vy = cy - ay;
  const p1 = ux * vy;
  const p2 = uy * vx;
  const det = p1 - p2;
  const errSum = Math.abs(p1) + Math.abs(p2);
  if (
    errSum >= 1e-240 &&
    errSum <= 1e240 &&
    det !== 0 &&
    (ux === 0 ||
      vy === 0 ||
      uy === 0 ||
      vx === 0 ||
      p1 > 0 !== p2 > 0 ||
      Math.abs(det) > 4 * Number.EPSILON * errSum)
  ) {
    return false;
  }

  if (
    isSafeFloatCoord(ax) &&
    isSafeFloatCoord(ay) &&
    isSafeFloatCoord(bx) &&
    isSafeFloatCoord(by) &&
    isSafeFloatCoord(cx) &&
    isSafeFloatCoord(cy) &&
    isSafeFloatCoord(ux) &&
    isSafeFloatCoord(uy) &&
    isSafeFloatCoord(vx) &&
    isSafeFloatCoord(vy)
  ) {
    let bv = bx - ux;
    const uxErr = bx - (ux + bv) + (bv - ax);
    bv = by - uy;
    const uyErr = by - (uy + bv) + (bv - ay);
    bv = cx - vx;
    const vxErr = cx - (vx + bv) + (bv - ax);
    bv = cy - vy;
    const vyErr = cy - (vy + bv) + (bv - ay);
    if (uxErr === 0 && uyErr === 0 && vxErr === 0 && vyErr === 0) {
      if (p1 !== p2) return false;
      return twoProdErr(ux, vy, p1) === twoProdErr(uy, vx, p2);
    }
  }

  const [abx, bbx, cbx] = align3(ax, bx, cx);
  const [aby, bby, cby] = align3(ay, by, cy);
  return (bbx - abx) * (cby - aby) === (bby - aby) * (cbx - abx);
}

// Exact N-dimensional segment collinearity check (symmetric in a and c).
function isExactPointOnSegmentND(
  b: Position,
  a: Position,
  c: Position
): boolean {
  if (coordsExactEqual(a, b) || coordsExactEqual(b, c)) {
    return true;
  }
  const dim = a.length;
  if (b.length !== dim || c.length !== dim) {
    return false;
  }
  let driveAxis = -1;
  let maxSpan = -1;
  for (let d = 0; d < dim; d++) {
    const ad = a[d];
    const bd = b[d];
    const cd = c[d];
    const lo = ad <= cd ? ad : cd;
    const hi = ad >= cd ? ad : cd;
    if (bd < lo || bd > hi) return false;
    if (ad !== cd) {
      const span = hi - lo;
      if (driveAxis === -1 || span > maxSpan) {
        maxSpan = span;
        driveAxis = d;
      }
    }
  }
  if (driveAxis === -1) return true;
  const ap = a[driveAxis];
  const bp = b[driveAxis];
  const cp = c[driveAxis];
  for (let d = 0; d < dim; d++) {
    if (d === driveAxis) continue;
    if (!isPairCollinearExact(ap, a[d], bp, b[d], cp, c[d])) {
      return false;
    }
  }
  return true;
}

function cleanLineND(rawLine: unknown, isPolygon: boolean): Position[] {
  if (!Array.isArray(rawLine)) {
    throw new Error(INVALID_COORDS);
  }
  const len = rawLine.length;
  for (let i = 0; i < len; i++) {
    if (!(i in rawLine)) throw new Error(INVALID_COORDS);
    validatePosition(rawLine[i]);
  }
  const points = rawLine as Position[];

  if (isPolygon) {
    if (len < 4) {
      throw new Error("invalid polygon, fewer than 4 points");
    }
    if (!coordsExactEqual(points[0], points[len - 1])) {
      throw new Error("invalid polygon, first and last points not equal");
    }
  } else if (len < 2) {
    return len === 0 ? [] : [clonePosition(points[0])];
  } else if (len === 2) {
    return [clonePosition(points[0]), clonePosition(points[1])];
  }

  const newPoints: Position[] = [clonePosition(points[0])];
  let a = 0;
  let b = 1;
  let c = 2;
  while (c < len) {
    if (isExactPointOnSegmentND(points[b], points[a], points[c])) {
      b = c;
    } else {
      newPoints.push(clonePosition(points[b]));
      a = b;
      b++;
      c = b;
    }
    c++;
  }
  newPoints.push(clonePosition(points[b]));

  if (isPolygon) {
    if (newPoints.length < 4) {
      throw new Error("invalid polygon, fewer than 4 points");
    }
    const open = newPoints.slice(0, newPoints.length - 1);
    let changed = true;
    while (changed && open.length >= 3) {
      changed = false;
      if (isExactPointOnSegmentND(open[0], open[open.length - 1], open[1])) {
        open.shift();
        changed = true;
      } else if (
        isExactPointOnSegmentND(
          open[open.length - 1],
          open[open.length - 2],
          open[0]
        )
      ) {
        open.pop();
        changed = true;
      }
    }
    if (open.length < 3) {
      throw new Error("invalid polygon, fewer than 4 points");
    }
    open.push(clonePosition(open[0]));
    return open;
  }

  return newPoints;
}

function coordsExactEqual(c1: Position, c2: Position): boolean {
  if (c1.length !== c2.length) return false;
  for (let i = 0; i < c1.length; i++) {
    if (c1[i] !== c2[i]) return false;
  }
  return true;
}

function coordsEqual(c1: Position, c2: Position, tol: number): boolean {
  if (c1.length !== c2.length) return false;
  for (let i = 0; i < c1.length; i++) {
    const v1 = c1[i];
    const v2 = c2[i];
    if (v1 === v2) continue;
    if (tol === 0 || !(Math.abs(v1 - v2) < tol)) {
      return false;
    }
  }
  return true;
}

function comparePositionsLex(a: Position, b: Position): number {
  const minLen = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < minLen; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return a.length - b.length;
}

function positionKey(pos: Position): string {
  if (pos.length === 2) {
    const x = pos[0] === 0 ? 0 : pos[0];
    const y = pos[1] === 0 ? 0 : pos[1];
    return x + "," + y;
  }
  const parts: number[] = new Array(pos.length);
  for (let i = 0; i < pos.length; i++) {
    parts[i] = pos[i] === 0 ? 0 : pos[i];
  }
  return parts.join(",");
}

function isPointNearSegment(
  b: Position,
  a: Position,
  c: Position,
  tol: number
): boolean {
  if (a.length !== b.length || b.length !== c.length) {
    return false;
  }
  // Canonicalize (a, c) order for bit-exact directional symmetry.
  if (comparePositionsLex(a, c) > 0) {
    const tmp = a;
    a = c;
    c = tmp;
  }

  const ax = a[0];
  const ay = a[1];
  const bx = b[0];
  const by = b[1];
  const cx = c[0];
  const cy = c[1];

  const dx = cx - ax;
  const dy = cy - ay;
  const len = Math.hypot(dx, dy);
  if (len === 0) {
    return coordsEqual(a, b, tol) || coordsEqual(c, b, tol);
  }
  if (bx === ax && by === ay) {
    return coordsEqual(a, b, tol);
  }
  if (bx === cx && by === cy) {
    return coordsEqual(c, b, tol);
  }

  const ux = bx - ax;
  const uy = by - ay;
  const nx = dx / len;
  const ny = dy / len;
  const proj = ux * nx + uy * ny;
  if (!(proj >= 0 && proj <= len)) {
    return false;
  }

  const perp = Math.abs(ux * ny - uy * nx);
  if (!(perp < tol)) {
    return false;
  }

  // Keep extra dimensions (e.g., Z) consistent so Z-spikes are not dropped.
  if (a.length > 2) {
    const t = proj / len;
    for (let k = 2; k < a.length; k++) {
      const interp = a[k] + t * (c[k] - a[k]);
      if (b[k] === interp) continue;
      if (!(Math.abs(b[k] - interp) < tol)) {
        return false;
      }
    }
  }
  return true;
}

function allIntermediateNear(
  pts: Position[],
  a: number,
  c: number,
  tol: number
): boolean {
  const pa = pts[a];
  const pc = pts[c];
  for (let k = a + 1; k < c; k++) {
    if (!isPointNearSegment(pts[k], pa, pc, tol)) {
      return false;
    }
  }
  return true;
}

function findMaxCollinearEnd(
  pts: Position[],
  a: number,
  maxC: number,
  tol: number
): number {
  if (a + 2 > maxC || !allIntermediateNear(pts, a, a + 2, tol)) {
    return a + 1;
  }
  let lo = a + 2;
  let step = 1;
  let hi = Math.min(maxC, lo + step);
  while (lo < maxC && allIntermediateNear(pts, a, hi, tol)) {
    lo = hi;
    step *= 2;
    hi = Math.min(maxC, lo + step);
  }
  if (lo < hi) {
    let left = lo;
    let right = hi;
    while (left + 1 < right) {
      const mid = left + ((right - left) >> 1);
      if (allIntermediateNear(pts, a, mid, tol)) {
        left = mid;
      } else {
        right = mid;
      }
    }
    lo = left;
  }
  return lo;
}

function compareCyclicOrder(
  open: Position[],
  s1: number,
  d1: 1 | -1,
  s2: number,
  d2: 1 | -1
): number {
  const m = open.length;
  for (let i = 1; i < m; i++) {
    const p1 = open[(s1 + d1 * i + m) % m];
    const p2 = open[(s2 + d2 * i + m) % m];
    const cmp = comparePositionsLex(p1, p2);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

function canonicalizeRingOpen(open: Position[]): Position[] {
  const m = open.length;
  let minPos = open[0];
  for (let i = 1; i < m; i++) {
    if (comparePositionsLex(open[i], minPos) < 0) {
      minPos = open[i];
    }
  }
  let bestStart = -1;
  let bestDir: 1 | -1 = 1;
  for (let s = 0; s < m; s++) {
    if (comparePositionsLex(open[s], minPos) !== 0) continue;
    for (const dir of [1, -1] as const) {
      if (
        bestStart === -1 ||
        compareCyclicOrder(open, s, dir, bestStart, bestDir) < 0
      ) {
        bestStart = s;
        bestDir = dir;
      }
    }
  }
  const res: Position[] = new Array(m);
  for (let i = 0; i < m; i++) {
    res[i] = open[(bestStart + bestDir * i + m) % m];
  }
  return res;
}

function cleanExactClosedLineSeam(ring: Position[]): Position[] {
  const m = ring.length - 1;
  if (
    m <= 3 ||
    (!isExactPointOnSegmentND(ring[0], ring[m - 1], ring[1]) &&
      !isExactPointOnSegmentND(ring[m - 1], ring[m - 2], ring[0]))
  ) {
    return ring;
  }
  const open = ring.slice(0, m);
  let changed = true;
  while (changed && open.length > 3) {
    changed = false;
    if (isExactPointOnSegmentND(open[0], open[open.length - 1], open[1])) {
      open.shift();
      changed = true;
    } else if (
      isExactPointOnSegmentND(
        open[open.length - 1],
        open[open.length - 2],
        open[0]
      )
    ) {
      open.pop();
      changed = true;
    }
  }
  open.push(open[0].slice());
  return open;
}

function cleanExactLine(coords: Position[]): Position[] {
  if (
    coords.length >= 4 &&
    coordsExactEqual(coords[0], coords[coords.length - 1])
  ) {
    return cleanExactClosedLineSeam(coords);
  }
  return coords;
}

function allCyclicSpanNear(
  open: Position[],
  startIdx: number,
  endIdx: number,
  tol: number
): boolean {
  const m = open.length;
  const pa = open[startIdx];
  const pc = open[endIdx];
  let idx = (startIdx + 1) % m;
  while (idx !== endIdx) {
    if (!isPointNearSegment(open[idx], pa, pc, tol)) {
      return false;
    }
    idx = (idx + 1) % m;
  }
  return true;
}

function cleanRingTol(ring: Position[], tol: number): Position[] {
  const n = ring.length;
  if (n <= 4 || !coordsExactEqual(ring[0], ring[n - 1])) {
    return ring;
  }
  const open = canonicalizeRingOpen(ring.slice(0, n - 1));
  const m = open.length;
  const loop = [...open, open[0]];
  const out: Position[] = [loop[0]];
  const outIdx: number[] = [0];
  let a = 0;

  while (a < m) {
    // Preserve invariant: out.length + (m - 1 - a) >= 3 so ring stays >= 4 positions.
    const maxC = out.length >= 3 ? m : Math.min(m - 1, out.length + m - 3);
    const best = findMaxCollinearEnd(loop, a, maxC, tol);
    if (best < m) {
      out.push(loop[best]);
      outIdx.push(best);
    }
    a = best;
  }

  // Seam cleanup checks the full cyclic span of original vertices so no
  // dropped vertex can ever accumulate drift >= tol from the replacement edge.
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    if (allCyclicSpanNear(open, outIdx[outIdx.length - 1], outIdx[1], tol)) {
      out.shift();
      outIdx.shift();
      changed = true;
    } else if (
      allCyclicSpanNear(open, outIdx[outIdx.length - 2], outIdx[0], tol)
    ) {
      out.pop();
      outIdx.pop();
      changed = true;
    }
  }

  if (out.length === m) {
    return ring;
  }
  out.push(out[0].slice());
  return out;
}

function cleanOpenLineTol(line: Position[], tol: number): Position[] {
  const len = line.length;
  if (len <= 2) return line;

  // Canonicalize open-line direction so L and L.reverse() clean identically.
  let useReverse = false;
  for (let i = 0; i < len >> 1; i++) {
    const cmp = comparePositionsLex(line[i], line[len - 1 - i]);
    if (cmp !== 0) {
      useReverse = cmp > 0;
      break;
    }
  }
  const pts = useReverse ? line.slice().reverse() : line;
  const last = len - 1;
  const out: Position[] = [pts[0]];
  let a = 0;

  while (a < last) {
    const best = findMaxCollinearEnd(pts, a, last, tol);
    out.push(pts[best]);
    a = best;
  }
  return out.length === len ? line : out;
}

function computeUlpTol(coords: Position[], tol: number): number {
  let maxMag = 0;
  for (let i = 0; i < coords.length; i++) {
    const pos = coords[i];
    const ax = Math.abs(pos[0]);
    const ay = Math.abs(pos[1]);
    if (ax > maxMag) maxMag = ax;
    if (ay > maxMag) maxMag = ay;
  }
  const scaled = maxMag * ULP_COLLINEAR_FACTOR;
  return scaled < tol ? scaled : tol;
}

function cleanLineTol(line: Position[], cleanTol: number): Position[] {
  if (cleanTol === 0) return line;
  if (line.length >= 4 && coordsExactEqual(line[0], line[line.length - 1])) {
    return cleanRingTol(line, cleanTol);
  }
  return cleanOpenLineTol(line, cleanTol);
}

function getCachedRingClean(
  ring: Position[],
  tol: number,
  isUlp: boolean,
  cache: CleanCache
): Position[] {
  const map = isUlp
    ? (cache.ulpRing ??= new Map())
    : (cache.tolRing ??= new Map());
  const cached = map.get(ring);
  if (cached !== undefined) return cached;
  const cleanTol = isUlp ? computeUlpTol(ring, tol) : tol;
  const cleaned = cleanTol === 0 ? ring : cleanRingTol(ring, cleanTol);
  map.set(ring, cleaned);
  if (isUlp && cleanTol === tol) {
    (cache.tolRing ??= new Map()).set(ring, cleaned);
  }
  return cleaned;
}

function getCachedLineClean(
  line: Position[],
  tol: number,
  isUlp: boolean,
  cache: CleanCache
): Position[] {
  const map = isUlp
    ? (cache.ulpLine ??= new Map())
    : (cache.tolLine ??= new Map());
  const cached = map.get(line);
  if (cached !== undefined) return cached;
  const cleanTol = isUlp ? computeUlpTol(line, tol) : tol;
  const cleaned = cleanLineTol(line, cleanTol);
  map.set(line, cleaned);
  if (isUlp && cleanTol === tol) {
    (cache.tolLine ??= new Map()).set(line, cleaned);
  }
  return cleaned;
}

function comparePathForward(
  p1: Position[],
  p2: Position[],
  tol: number
): boolean {
  for (let i = 0; i < p1.length; i++) {
    if (!coordsEqual(p1[i], p2[i], tol)) return false;
  }
  return true;
}

function comparePathReverse(
  p1: Position[],
  p2: Position[],
  tol: number
): boolean {
  const last = p1.length - 1;
  for (let i = 0; i < p1.length; i++) {
    if (!coordsEqual(p1[i], p2[last - i], tol)) return false;
  }
  return true;
}

function compareRingsDirect(
  r1: Position[],
  r2: Position[],
  tol: number
): boolean {
  if (r1.length !== r2.length) return false;
  const m = r1.length - 1;
  if (m <= 0) {
    return r1.length === 0 || coordsEqual(r1[0], r2[0], tol);
  }
  for (let start = 0; start < m; start++) {
    if (!coordsEqual(r1[0], r2[start], tol)) continue;

    let matchFwd = true;
    for (let i = 1; i < m; i++) {
      if (!coordsEqual(r1[i], r2[(start + i) % m], tol)) {
        matchFwd = false;
        break;
      }
    }
    if (matchFwd) return true;

    let matchRev = true;
    for (let i = 1; i < m; i++) {
      if (!coordsEqual(r1[i], r2[(start - i + m) % m], tol)) {
        matchRev = false;
        break;
      }
    }
    if (matchRev) return true;
  }
  return false;
}

function compareRings(
  r1: Position[],
  r2: Position[],
  tol: number,
  cache: CleanCache
): boolean {
  if (compareRingsDirect(r1, r2, tol)) return true;
  if (tol === 0) return false;

  const u1 = getCachedRingClean(r1, tol, true, cache);
  const u2 = getCachedRingClean(r2, tol, true, cache);
  if ((u1 !== r1 || u2 !== r2) && compareRingsDirect(u1, u2, tol)) {
    return true;
  }

  const t1 = getCachedRingClean(r1, tol, false, cache);
  const t2 = getCachedRingClean(r2, tol, false, cache);
  if (
    (t1 !== u1 || t2 !== u2) &&
    (t1 !== r1 || t2 !== r2) &&
    compareRingsDirect(t1, t2, tol)
  ) {
    return true;
  }
  return false;
}

function compareLineStringsDirect(
  p1: Position[],
  p2: Position[],
  tol: number
): boolean {
  const len = p1.length;
  if (len !== p2.length) return false;
  if (len === 0) return true;
  if (len === 1) return coordsEqual(p1[0], p2[0], tol);

  if (comparePathForward(p1, p2, tol) || comparePathReverse(p1, p2, tol)) {
    return true;
  }

  if (
    len >= 4 &&
    coordsExactEqual(p1[0], p1[len - 1]) &&
    coordsExactEqual(p2[0], p2[len - 1])
  ) {
    return compareRingsDirect(p1, p2, tol);
  }
  return false;
}

function compareLineStrings(
  p1: Position[],
  p2: Position[],
  tol: number,
  cache: CleanCache
): boolean {
  if (compareLineStringsDirect(p1, p2, tol)) return true;
  if (tol === 0) return false;

  const u1 = getCachedLineClean(p1, tol, true, cache);
  const u2 = getCachedLineClean(p2, tol, true, cache);
  if ((u1 !== p1 || u2 !== p2) && compareLineStringsDirect(u1, u2, tol)) {
    return true;
  }

  const t1 = getCachedLineClean(p1, tol, false, cache);
  const t2 = getCachedLineClean(p2, tol, false, cache);
  if (
    (t1 !== u1 || t2 !== u2) &&
    (t1 !== p1 || t2 !== p2) &&
    compareLineStringsDirect(t1, t2, tol)
  ) {
    return true;
  }
  return false;
}

function comparePolygons(
  poly1: Position[][],
  poly2: Position[][],
  tol: number,
  cache: CleanCache
): boolean {
  if (poly1.length !== poly2.length) return false;
  if (poly1.length === 0) return true;
  if (!compareRings(poly1[0], poly2[0], tol, cache)) return false;
  if (poly1.length === 1) return true;
  return matchUnordered(poly1.slice(1), poly2.slice(1), (h1, h2) =>
    compareRings(h1, h2, tol, cache)
  );
}

function matchUnordered<T>(
  list1: T[],
  list2: T[],
  itemEqual: (a: T, b: T) => boolean,
  exactKey?: (item: T) => string
): boolean {
  const n = list1.length;
  if (n !== list2.length) return false;
  if (n === 0) return true;
  if (n === 1) return itemEqual(list1[0], list2[0]);

  const matchL = new Int32Array(n).fill(-1);
  const matchR = new Int32Array(n).fill(-1);
  let matched = 0;

  // Fast path 1: greedy same-index matching.
  for (let i = 0; i < n; i++) {
    if (itemEqual(list1[i], list2[i])) {
      matchL[i] = i;
      matchR[i] = i;
      matched++;
    }
  }
  if (matched === n) return true;

  // Fast path 2: optional exact-key greedy initialization.
  if (exactKey) {
    const buckets = new Map<string, number[]>();
    for (let v = 0; v < n; v++) {
      if (matchR[v] !== -1) continue;
      const k = exactKey(list2[v]);
      const arr = buckets.get(k);
      if (arr) {
        arr.push(v);
      } else {
        buckets.set(k, [v]);
      }
    }
    for (let u = 0; u < n; u++) {
      if (matchL[u] !== -1) continue;
      const k = exactKey(list1[u]);
      const arr = buckets.get(k);
      if (arr && arr.length > 0) {
        const v = arr.pop();
        if (v !== undefined) {
          if (itemEqual(list1[u], list2[v])) {
            matchL[u] = v;
            matchR[v] = u;
            matched++;
          } else {
            arr.push(v);
          }
        }
      }
    }
    if (matched === n) return true;
  }

  // Edge cache for small/medium n: 0 = unknown, 1 = false, 2 = true.
  const edgeCache = n <= 256 ? new Uint8Array(n * n) : null;
  if (edgeCache) {
    for (let i = 0; i < n; i++) {
      edgeCache[i * n + i] = matchL[i] === i ? 2 : 1;
      if (matchL[i] !== -1 && matchL[i] !== i) {
        edgeCache[i * n + matchL[i]] = 2;
      }
    }
  }

  const hasEdge = (u: number, v: number): boolean => {
    if (edgeCache) {
      const idx = u * n + v;
      const cached = edgeCache[idx];
      if (cached !== 0) return cached === 2;
      const eq = itemEqual(list1[u], list2[v]);
      edgeCache[idx] = eq ? 2 : 1;
      return eq;
    }
    return itemEqual(list1[u], list2[v]);
  };

  // Fast path 3: match remaining unmatched u to any free right vertex.
  for (let u = 0; u < n; u++) {
    if (matchL[u] !== -1) continue;
    for (let v = 0; v < n; v++) {
      if (matchR[v] === -1 && hasEdge(u, v)) {
        matchL[u] = v;
        matchR[v] = u;
        matched++;
        break;
      }
    }
  }
  if (matched === n) return true;

  // Exact augmenting-path maximum bipartite matching (Kuhn's algorithm).
  const visited = new Int32Array(n);
  let stamp = 0;

  const tryAugment = (u: number): boolean => {
    for (let v = 0; v < n; v++) {
      if (visited[v] === stamp) continue;
      if (!hasEdge(u, v)) continue;
      visited[v] = stamp;
      const prevU = matchR[v];
      if (prevU === -1 || tryAugment(prevU)) {
        matchR[v] = u;
        matchL[u] = v;
        return true;
      }
    }
    return false;
  };

  for (let u = 0; u < n; u++) {
    if (matchL[u] !== -1) continue;
    stamp++;
    if (!tryAugment(u)) {
      return false;
    }
  }
  return true;
}

function compareCleanedGeometries(
  g1: CleanedGeometry,
  g2: CleanedGeometry,
  tol: number,
  cache: CleanCache
): boolean {
  if (g1.type !== g2.type) return false;
  switch (g1.type) {
    case "Null":
      return true;
    case "Point":
      return coordsEqual(
        g1.coordinates,
        (g2 as Extract<CleanedGeometry, { type: "Point" }>).coordinates,
        tol
      );
    case "MultiPoint":
      return matchUnordered(
        g1.coordinates,
        (g2 as Extract<CleanedGeometry, { type: "MultiPoint" }>).coordinates,
        (a, b) => coordsEqual(a, b, tol),
        positionKey
      );
    case "LineString":
      return compareLineStrings(
        g1.coordinates,
        (g2 as Extract<CleanedGeometry, { type: "LineString" }>).coordinates,
        tol,
        cache
      );
    case "MultiLineString":
      return matchUnordered(
        g1.coordinates,
        (g2 as Extract<CleanedGeometry, { type: "MultiLineString" }>)
          .coordinates,
        (a, b) => compareLineStrings(a, b, tol, cache)
      );
    case "Polygon":
      return comparePolygons(
        g1.coordinates,
        (g2 as Extract<CleanedGeometry, { type: "Polygon" }>).coordinates,
        tol,
        cache
      );
    case "MultiPolygon":
      return matchUnordered(
        g1.coordinates,
        (g2 as Extract<CleanedGeometry, { type: "MultiPolygon" }>).coordinates,
        (a, b) => comparePolygons(a, b, tol, cache)
      );
    case "GeometryCollection":
      return matchUnordered(
        g1.geometries,
        (g2 as Extract<CleanedGeometry, { type: "GeometryCollection" }>)
          .geometries,
        (a, b) => compareCleanedGeometries(a, b, tol, cache)
      );
  }
}

export { booleanEqual };
export default booleanEqual;
