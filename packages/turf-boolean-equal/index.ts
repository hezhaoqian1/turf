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

interface BBoxInfo {
  dim: number;
  mixed: boolean;
  min: number[];
  max: number[];
}

interface CompareCache {
  bboxes?: Map<Position[], BBoxInfo>;
}

interface FreeSpaceFront {
  j: number[];
  loHi: number[];
  loLo: number[];
  hiHi: number[];
  hiLo: number[];
}

const SPLITTER = 134217729;
const POW2_512 = Math.pow(2, 512);
const POW2_N512 = Math.pow(2, -512);
const F64_VIEW = new DataView(new ArrayBuffer(8));
const DD_TMP1: [number, number] = [0, 0];
const DD_TMP2: [number, number] = [0, 0];
const DD_S0: [number, number] = [0, 0];
const DD_SA: [number, number] = [0, 0];
const DD_SC: [number, number] = [0, 0];
const DD_LO: [number, number] = [0, 0];
const DD_HI: [number, number] = [0, 0];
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

function computeBBox(coords: Position[]): BBoxInfo {
  const len = coords.length;
  if (len === 0) {
    return { dim: 0, mixed: false, min: [], max: [] };
  }
  const first = coords[0];
  const dim = first.length;
  const min = first.slice();
  const max = first.slice();
  for (let i = 1; i < len; i++) {
    const pos = coords[i];
    if (pos.length !== dim) {
      return { dim, mixed: true, min, max };
    }
    for (let d = 0; d < dim; d++) {
      const v = pos[d];
      if (v < min[d]) min[d] = v;
      if (v > max[d]) max[d] = v;
    }
  }
  return { dim, mixed: false, min, max };
}

function getCachedBBox(coords: Position[], cache: CompareCache): BBoxInfo {
  const map = (cache.bboxes ??= new Map());
  let info = map.get(coords);
  if (info === undefined) {
    info = computeBBox(coords);
    map.set(coords, info);
  }
  return info;
}

function bboxesWithinTol(
  p1: Position[],
  p2: Position[],
  tol: number,
  cache: CompareCache
): boolean {
  const b1 = getCachedBBox(p1, cache);
  const b2 = getCachedBBox(p2, cache);
  if (b1.mixed || b2.mixed || b1.dim !== b2.dim || b1.dim < 2) {
    return false;
  }
  for (let d = 0; d < b1.dim; d++) {
    if (!(
      Math.abs(b1.min[d] - b2.min[d]) < tol &&
      Math.abs(b1.max[d] - b2.max[d]) < tol
    )) {
      return false;
    }
  }
  return true;
}

function distND(a: Position, b: Position, scale: number): number {
  const dim = a.length;
  if (dim === 2) {
    const dx = scale === 1 ? a[0] - b[0] : a[0] * scale - b[0] * scale;
    const dy = scale === 1 ? a[1] - b[1] : a[1] * scale - b[1] * scale;
    return Math.hypot(dx, dy);
  }
  if (dim === 3) {
    const dx = scale === 1 ? a[0] - b[0] : a[0] * scale - b[0] * scale;
    const dy = scale === 1 ? a[1] - b[1] : a[1] * scale - b[1] * scale;
    const dz = scale === 1 ? a[2] - b[2] : a[2] * scale - b[2] * scale;
    return Math.hypot(dx, dy, dz);
  }
  if (dim === 4) {
    const dx = scale === 1 ? a[0] - b[0] : a[0] * scale - b[0] * scale;
    const dy = scale === 1 ? a[1] - b[1] : a[1] * scale - b[1] * scale;
    const dz = scale === 1 ? a[2] - b[2] : a[2] * scale - b[2] * scale;
    const dm = scale === 1 ? a[3] - b[3] : a[3] * scale - b[3] * scale;
    return Math.hypot(dx, dy, dz, dm);
  }
  let maxAbs = 0;
  for (let k = 0; k < dim; k++) {
    const d = Math.abs(scale === 1 ? a[k] - b[k] : a[k] * scale - b[k] * scale);
    if (!Number.isFinite(d)) return Infinity;
    if (d > maxAbs) maxAbs = d;
  }
  if (maxAbs === 0) return 0;
  let sumSq = 0;
  for (let k = 0; k < dim; k++) {
    const q =
      (scale === 1 ? a[k] - b[k] : a[k] * scale - b[k] * scale) / maxAbs;
    sumSq += q * q;
  }
  return maxAbs * Math.sqrt(sumSq);
}

function distWithinTol(a: Position, b: Position, tol: number): boolean {
  const dim = a.length;
  if (b.length !== dim) return false;
  if (dim === 2) {
    const dx = a[0] - b[0];
    const dy = a[1] - b[1];
    if (!(Math.abs(dx) < tol && Math.abs(dy) < tol)) return false;
    return Math.hypot(dx, dy) < tol;
  }
  for (let k = 0; k < dim; k++) {
    if (!(Math.abs(a[k] - b[k]) < tol)) return false;
  }
  return distND(a, b, 1) < tol;
}

function curveVertexEqual(a: Position, b: Position, tol: number): boolean {
  if (tol === 0) return coordsExactEqual(a, b);
  return distWithinTol(a, b, tol);
}

function twoDiffErr(x: number, y: number, d: number): number {
  const bv = x - d;
  return x - (d + bv) + (bv - y);
}

function bigIntBitLength(n: bigint): number {
  if (n === 0n) return 0;
  const hex = n.toString(16);
  const lead = parseInt(hex[0], 16);
  const leadBits = lead >= 8 ? 4 : lead >= 4 ? 3 : lead >= 2 ? 2 : 1;
  return (hex.length - 1) * 4 + leadBits;
}

function ldexp(x: number, exp: number): number {
  if (x === 0 || exp === 0) return x;
  while (exp > 512) {
    x *= POW2_512;
    exp -= 512;
  }
  while (exp < -512) {
    x *= POW2_N512;
    exp += 512;
  }
  return x * Math.pow(2, exp);
}

function dyadicToFloat(m: bigint, exp: number): number {
  if (m === 0n) return 0;
  const neg = m < 0n;
  let mag = neg ? -m : m;
  const bits = bigIntBitLength(mag);
  if (bits > 60) {
    const drop = bits - 60;
    mag = mag >> BigInt(drop);
    exp += drop;
  }
  const val = ldexp(Number(mag), exp);
  return neg ? -val : val;
}

function twoProd(a: number, b: number, out: [number, number]): void {
  const p = a * b;
  if (p === 0 || !Number.isFinite(p)) {
    out[0] = p;
    out[1] = 0;
    return;
  }
  if (isSafeFloatCoord(a) && isSafeFloatCoord(b)) {
    out[0] = p;
    out[1] = twoProdErr(a, b, p);
    return;
  }
  const [ma, ea] = floatToDyadic(a);
  const [mb, eb] = floatToDyadic(b);
  const prod = ma * mb;
  const eProd = ea + eb;
  const [mp, ep] = floatToDyadic(p);
  let diff: bigint;
  let eDiff: number;
  if (ep >= eProd) {
    diff = prod - (mp << BigInt(ep - eProd));
    eDiff = eProd;
  } else {
    diff = (prod << BigInt(eProd - ep)) - mp;
    eDiff = ep;
  }
  out[0] = p;
  out[1] = dyadicToFloat(diff, eDiff);
}

function ddAdd(
  aHi: number,
  aLo: number,
  bHi: number,
  bLo: number,
  out: [number, number]
): void {
  const s = aHi + bHi;
  const sv = s - aHi;
  const se = aHi - (s - sv) + (bHi - sv);
  const t = aLo + bLo;
  const tv = t - aLo;
  const te = aLo - (t - tv) + (bLo - tv);
  const c = se + t;
  const s1 = s + c;
  const s1v = s1 - s;
  const e1 = s - (s1 - s1v) + (c - s1v);
  const c2 = te + e1;
  const hi = s1 + c2;
  const hv = hi - s1;
  const lo = s1 - (hi - hv) + (c2 - hv);
  out[0] = hi;
  out[1] = lo;
}

function ddLt(aHi: number, aLo: number, bHi: number, bLo: number): boolean {
  return aHi < bHi || (aHi === bHi && aLo < bLo);
}

function ddLe(aHi: number, aLo: number, bHi: number, bLo: number): boolean {
  return aHi < bHi || (aHi === bHi && aLo <= bLo);
}

function ddDot2D(
  px: number,
  py: number,
  nx: number,
  ny: number,
  scale: number,
  out: [number, number]
): void {
  const sx = scale === 1 ? px : px * scale;
  const sy = scale === 1 ? py : py * scale;
  twoProd(sx, nx, DD_TMP1);
  twoProd(sy, ny, DD_TMP2);
  ddAdd(DD_TMP1[0], DD_TMP1[1], DD_TMP2[0], DD_TMP2[1], out);
}

function ddDotND(
  pos: Position,
  nVec: number[],
  scale: number,
  out: [number, number]
): void {
  const dim = pos.length;
  const s0 = scale === 1 ? pos[0] : pos[0] * scale;
  twoProd(s0, nVec[0], out);
  for (let k = 1; k < dim; k++) {
    const sk = scale === 1 ? pos[k] : pos[k] * scale;
    twoProd(sk, nVec[k], DD_TMP1);
    ddAdd(out[0], out[1], DD_TMP1[0], DD_TMP1[1], out);
  }
}

// Exact dyadic BigInt check for dPerp < tol (and optional interior foot 0 < dotUD < lenSq),
// returning scaled deltaS = sqrt(tol^2 - dPerp^2) * scale, or -1 if outside.
function exactPerpAndDeltaS(
  p: Position,
  a: Position,
  c: Position,
  tol: number,
  scaleExp: number,
  needInterior: boolean
): number {
  const dim = a.length;
  const ma: bigint[] = new Array(dim);
  const ea: number[] = new Array(dim);
  const mc: bigint[] = new Array(dim);
  const ec: number[] = new Array(dim);
  const mp: bigint[] = new Array(dim);
  const ep: number[] = new Array(dim);
  let minE = Infinity;
  for (let k = 0; k < dim; k++) {
    const da = floatToDyadic(a[k]);
    ma[k] = da[0];
    ea[k] = da[1];
    if (da[0] !== 0n && da[1] < minE) minE = da[1];
    const dc = floatToDyadic(c[k]);
    mc[k] = dc[0];
    ec[k] = dc[1];
    if (dc[0] !== 0n && dc[1] < minE) minE = dc[1];
    const dp = floatToDyadic(p[k]);
    mp[k] = dp[0];
    ep[k] = dp[1];
    if (dp[0] !== 0n && dp[1] < minE) minE = dp[1];
  }
  if (minE === Infinity) return -1;

  let lenSq = 0n;
  let uSq = 0n;
  let dotUD = 0n;
  for (let k = 0; k < dim; k++) {
    const ak = ma[k] === 0n ? 0n : ma[k] << BigInt(ea[k] - minE);
    const ck = mc[k] === 0n ? 0n : mc[k] << BigInt(ec[k] - minE);
    const pk = mp[k] === 0n ? 0n : mp[k] << BigInt(ep[k] - minE);
    const dk = ck - ak;
    const uk = pk - ak;
    lenSq += dk * dk;
    uSq += uk * uk;
    dotUD += uk * dk;
  }
  if (lenSq === 0n) return -1;
  if (needInterior && (dotUD <= 0n || dotUD >= lenSq)) {
    return -1;
  }

  const num = uSq * lenSq - dotUD * dotUD;
  if (num === 0n) {
    return ldexp(tol, scaleExp);
  }

  const [mt, et] = floatToDyadic(tol);
  const tolSqLenSq = mt * mt * lenSq;
  let diffNum: bigint;
  let eDiff: number;
  if (minE >= et) {
    const sh = 2 * (minE - et);
    diffNum = tolSqLenSq - (num << BigInt(sh));
    eDiff = et;
  } else {
    const sh = 2 * (et - minE);
    diffNum = (tolSqLenSq << BigInt(sh)) - num;
    eDiff = minE;
  }
  if (diffNum <= 0n) return -1;

  const bNum = bigIntBitLength(diffNum);
  const bDen = bigIntBitLength(lenSq);
  let kShift = 110 + bDen - bNum;
  if ((kShift & 1) !== 0) kShift++;
  const q =
    kShift >= 0
      ? (diffNum << BigInt(kShift)) / lenSq
      : diffNum / (lenSq << BigInt(-kShift));
  return ldexp(Math.sqrt(Number(q)), eDiff - kShift / 2 + scaleExp);
}

// Computes the strict open interval (lo, hi) along segment a -> c in 106-bit signed arc-length
// s0 = X . n_hat where ||X - p||_2 < tol. Uses -Infinity for a strictly inside and +Infinity for c strictly inside.
function segmentFreeInterval(
  p: Position,
  a: Position,
  c: Position,
  tol: number,
  out: [number, number, number, number]
): boolean {
  const dim = a.length;
  if (p.length !== dim || c.length !== dim) return false;

  for (let k = 0; k < dim; k++) {
    const ak = a[k];
    const ck = c[k];
    const pk = p[k];
    const lo = ak <= ck ? ak : ck;
    const hi = ak >= ck ? ak : ck;
    if (pk < lo && !(lo - pk < tol)) return false;
    if (pk > hi && !(pk - hi < tol)) return false;
  }

  let swapped = false;
  if (comparePositionsLex(a, c) > 0) {
    const tmp = a;
    a = c;
    c = tmp;
    swapped = true;
  }

  const inA = distWithinTol(p, a, tol);
  const inC = distWithinTol(p, c, tol);
  if (inA && inC) {
    out[0] = -Infinity;
    out[1] = 0;
    out[2] = Infinity;
    out[3] = 0;
    return true;
  }

  let maxSegCoord = 0;
  for (let k = 0; k < dim; k++) {
    const absA = Math.abs(a[k]);
    const absC = Math.abs(c[k]);
    if (absA > maxSegCoord) maxSegCoord = absA;
    if (absC > maxSegCoord) maxSegCoord = absC;
  }
  const maxDotBound = 1e307 / dim;
  let scale = 1;
  let scaleExp = 0;
  let len = distND(a, c, 1);
  while (
    (!Number.isFinite(len) || maxSegCoord * scale > maxDotBound) &&
    scaleExp > -100
  ) {
    scale *= 0.25;
    scaleExp -= 2;
    len = distND(a, c, scale);
  }

  if (len === 0 || !Number.isFinite(len)) {
    return false;
  }

  const tolS = ldexp(tol, scaleExp);
  const needInterior = !inA && !inC;
  let deltaS = -1;
  let exactDone = false;

  if (dim === 2) {
    const dx = scale === 1 ? c[0] - a[0] : c[0] * scale - a[0] * scale;
    const dy = scale === 1 ? c[1] - a[1] : c[1] * scale - a[1] * scale;
    const nx = dx / len;
    const ny = dy / len;

    if (
      scale === 1 &&
      isSafeFloatCoord(a[0]) &&
      isSafeFloatCoord(a[1]) &&
      isSafeFloatCoord(c[0]) &&
      isSafeFloatCoord(c[1]) &&
      isSafeFloatCoord(p[0]) &&
      isSafeFloatCoord(p[1])
    ) {
      const ux = p[0] - a[0];
      const uy = p[1] - a[1];
      const sPar = ux * nx + uy * ny;
      const useC = sPar > len * 0.5;
      const rx = useC ? p[0] - c[0] : ux;
      const ry = useC ? p[1] - c[1] : uy;
      const sRef = useC ? rx * nx + ry * ny : sPar;
      const dPerp = Math.abs(rx * ny - ry * nx);
      const refX = useC ? c[0] : a[0];
      const refY = useC ? c[1] : a[1];
      const errR =
        Math.abs(twoDiffErr(p[0], refX, rx)) +
        Math.abs(twoDiffErr(p[1], refY, ry));
      const errD =
        Math.abs(twoDiffErr(c[0], a[0], dx)) +
        Math.abs(twoDiffErr(c[1], a[1], dy));
      const sumR = Math.abs(rx) + Math.abs(ry);
      const dPerpErr = errR + (sumR * errD) / len + 8 * Number.EPSILON * sumR;

      if (needInterior) {
        if (dPerp - dPerpErr >= tolS) return false;
        if (useC ? sRef - dPerpErr >= 0 : sRef + dPerpErr <= 0) return false;
      }

      if (dPerp + dPerpErr < tolS) {
        const ds = Math.sqrt((tolS - dPerp) * (tolS + dPerp));
        const footSafe =
          !needInterior ||
          (len > 2 * dPerpErr && (useC ? sRef < -dPerpErr : sRef > dPerpErr));
        if (ds > 0 && tolS * dPerpErr <= 1e-5 * ds * ds && footSafe) {
          deltaS = ds;
          exactDone = true;
        }
      }
    }

    if (!exactDone) {
      deltaS = exactPerpAndDeltaS(p, a, c, tol, scaleExp, needInterior);
      if (deltaS < 0) {
        if (needInterior) return false;
        deltaS = 0;
      }
    }

    ddDot2D(p[0], p[1], nx, ny, scale, DD_S0);
    ddDot2D(a[0], a[1], nx, ny, scale, DD_SA);
    ddDot2D(c[0], c[1], nx, ny, scale, DD_SC);
  } else {
    const nVec: number[] = new Array(dim);
    let safeAll = scale === 1;
    for (let k = 0; k < dim; k++) {
      const dk = scale === 1 ? c[k] - a[k] : c[k] * scale - a[k] * scale;
      nVec[k] = dk / len;
      if (
        safeAll &&
        (!isSafeFloatCoord(a[k]) ||
          !isSafeFloatCoord(c[k]) ||
          !isSafeFloatCoord(p[k]))
      ) {
        safeAll = false;
      }
    }

    if (safeAll) {
      let sPar = 0;
      for (let k = 0; k < dim; k++) {
        sPar += (p[k] - a[k]) * nVec[k];
      }
      const useC = sPar > len * 0.5;
      let sRef = sPar;
      if (useC) {
        sRef = 0;
        for (let k = 0; k < dim; k++) {
          sRef += (p[k] - c[k]) * nVec[k];
        }
      }
      let maxAbs = 0;
      let sumR = 0;
      let errR = 0;
      let errD = 0;
      for (let k = 0; k < dim; k++) {
        const refK = useC ? c[k] : a[k];
        const rkBase = p[k] - refK;
        sumR += Math.abs(rkBase);
        errR += Math.abs(twoDiffErr(p[k], refK, rkBase));
        const dk = c[k] - a[k];
        errD += Math.abs(twoDiffErr(c[k], a[k], dk));
        const rk = Math.abs(rkBase - sRef * nVec[k]);
        if (rk > maxAbs) maxAbs = rk;
      }
      let dPerp = 0;
      if (maxAbs > 0) {
        let sumSq = 0;
        for (let k = 0; k < dim; k++) {
          const rkBase = useC ? p[k] - c[k] : p[k] - a[k];
          const q = (rkBase - sRef * nVec[k]) / maxAbs;
          sumSq += q * q;
        }
        dPerp = maxAbs * Math.sqrt(sumSq);
      }
      const dPerpErr =
        errR + (sumR * errD) / len + 8 * dim * Number.EPSILON * sumR;

      if (needInterior) {
        if (dPerp - dPerpErr >= tolS) return false;
        if (useC ? sRef - dPerpErr >= 0 : sRef + dPerpErr <= 0) return false;
      }

      if (dPerp + dPerpErr < tolS) {
        const ds = Math.sqrt((tolS - dPerp) * (tolS + dPerp));
        const footSafe =
          !needInterior ||
          (len > 2 * dPerpErr && (useC ? sRef < -dPerpErr : sRef > dPerpErr));
        if (ds > 0 && tolS * dPerpErr <= 1e-5 * ds * ds && footSafe) {
          deltaS = ds;
          exactDone = true;
        }
      }
    }

    if (!exactDone) {
      deltaS = exactPerpAndDeltaS(p, a, c, tol, scaleExp, needInterior);
      if (deltaS < 0) {
        if (needInterior) return false;
        deltaS = 0;
      }
    }

    ddDotND(p, nVec, scale, DD_S0);
    ddDotND(a, nVec, scale, DD_SA);
    ddDotND(c, nVec, scale, DD_SC);
  }

  const s0Hi = DD_S0[0];
  const s0Lo = DD_S0[1];
  const sAHi = DD_SA[0];
  const sALo = DD_SA[1];
  const sCHi = DD_SC[0];
  const sCLo = DD_SC[1];

  let loHi: number;
  let loLo: number;
  let hiHi: number;
  let hiLo: number;

  if (inA) {
    loHi = -Infinity;
    loLo = 0;
  } else {
    ddAdd(s0Hi, s0Lo, -deltaS, 0, DD_LO);
    loHi = DD_LO[0];
    loLo = DD_LO[1];
    if (ddLt(loHi, loLo, sAHi, sALo)) {
      loHi = sAHi;
      loLo = sALo;
    }
  }

  if (inC) {
    hiHi = Infinity;
    hiLo = 0;
  } else {
    ddAdd(s0Hi, s0Lo, deltaS, 0, DD_HI);
    hiHi = DD_HI[0];
    hiLo = DD_HI[1];
    if (ddLt(sCHi, sCLo, hiHi, hiLo)) {
      hiHi = sCHi;
      hiLo = sCLo;
    }
  }

  if (inA && ddLe(hiHi, hiLo, sAHi, sALo)) {
    const eps = Math.max(Number.MIN_VALUE, 2 * Math.abs(sALo) * Number.EPSILON);
    ddAdd(sAHi, sALo, eps, 0, DD_HI);
    hiHi = DD_HI[0];
    hiLo = DD_HI[1];
    if (ddLt(sCHi, sCLo, hiHi, hiLo)) {
      hiHi = sCHi;
      hiLo = sCLo;
    }
  } else if (inC && ddLe(sCHi, sCLo, loHi, loLo)) {
    const eps = Math.max(Number.MIN_VALUE, 2 * Math.abs(sCLo) * Number.EPSILON);
    ddAdd(sCHi, sCLo, -eps, 0, DD_LO);
    loHi = DD_LO[0];
    loLo = DD_LO[1];
    if (ddLt(loHi, loLo, sAHi, sALo)) {
      loHi = sAHi;
      loLo = sALo;
    }
  } else if (
    needInterior &&
    deltaS > 0 &&
    !ddLt(loHi, loLo, hiHi, hiLo) &&
    ddLt(sAHi, sALo, loHi, loLo) &&
    ddLt(loHi, loLo, sCHi, sCLo)
  ) {
    const eps = Math.max(Number.MIN_VALUE, 2 * Math.abs(loLo) * Number.EPSILON);
    ddAdd(loHi, loLo, eps, 0, DD_HI);
    hiHi = DD_HI[0];
    hiLo = DD_HI[1];
    if (ddLt(sCHi, sCLo, hiHi, hiLo)) {
      hiHi = sCHi;
      hiLo = sCLo;
    }
  }

  if (!ddLt(loHi, loLo, hiHi, hiLo)) return false;

  if (swapped) {
    out[0] = inC ? -Infinity : -hiHi;
    out[1] = inC ? 0 : -hiLo;
    out[2] = inA ? Infinity : -loHi;
    out[3] = inA ? 0 : -loLo;
    return true;
  }

  out[0] = loHi;
  out[1] = loLo;
  out[2] = hiHi;
  out[3] = hiLo;
  return true;
}

function propagateFreeSpace(
  p: Position[],
  q: Position[],
  qMod: number,
  maxJ: number,
  tol: number,
  initJ: number[],
  initLoHi: number[],
  initLoLo: number[],
  initHiHi: number[],
  initHiLo: number[]
): FreeSpaceFront | null {
  const m = p.length - 1;
  let curJ = initJ;
  let curLoHi = initLoHi;
  let curLoLo = initLoLo;
  let curHiHi = initHiHi;
  let curHiLo = initHiLo;
  let nxtJ: number[] = [];
  let nxtLoHi: number[] = [];
  let nxtLoLo: number[] = [];
  let nxtHiHi: number[] = [];
  let nxtHiLo: number[] = [];
  const iv: [number, number, number, number] = [0, 0, 0, 0];

  for (let i = 0; i < m; i++) {
    const pi = p[i];
    const pi1 = p[i + 1];
    nxtJ.length = 0;
    nxtLoHi.length = 0;
    nxtLoLo.length = 0;
    nxtHiHi.length = 0;
    nxtHiLo.length = 0;

    const activeLen = curJ.length;
    let idx = 0;
    let hasBot = false;
    let botLoHi = 0;
    let botLoLo = 0;
    let j = curJ[0];

    while (true) {
      let hasLeft = false;
      let lLoHi = 0;
      let lLoLo = 0;
      if (idx < activeLen && curJ[idx] === j) {
        hasLeft = true;
        lLoHi = curLoHi[idx];
        lLoLo = curLoLo[idx];
        idx++;
      }

      if (!hasLeft && !hasBot) {
        if (idx >= activeLen) break;
        j = curJ[idx];
        continue;
      }

      const qj = q[j % qMod];
      const qj1 = q[(j + 1) % qMod];

      if (segmentFreeInterval(pi1, qj, qj1, tol, iv)) {
        const r0Hi = iv[0];
        const r0Lo = iv[1];
        const r1Hi = iv[2];
        const r1Lo = iv[3];
        if (hasBot) {
          nxtJ.push(j);
          nxtLoHi.push(r0Hi);
          nxtLoLo.push(r0Lo);
          nxtHiHi.push(r1Hi);
          nxtHiLo.push(r1Lo);
        } else {
          const useR0 = ddLt(lLoHi, lLoLo, r0Hi, r0Lo);
          const rLoHi = useR0 ? r0Hi : lLoHi;
          const rLoLo = useR0 ? r0Lo : lLoLo;
          if (ddLt(rLoHi, rLoLo, r1Hi, r1Lo)) {
            nxtJ.push(j);
            nxtLoHi.push(rLoHi);
            nxtLoLo.push(rLoLo);
            nxtHiHi.push(r1Hi);
            nxtHiLo.push(r1Lo);
          }
        }
      }

      const prevBotLoHi = botLoHi;
      const prevBotLoLo = botLoLo;
      hasBot = false;
      if (j < maxJ && segmentFreeInterval(qj1, pi, pi1, tol, iv)) {
        const t0Hi = iv[0];
        const t0Lo = iv[1];
        const t1Hi = iv[2];
        const t1Lo = iv[3];
        if (hasLeft) {
          hasBot = true;
          botLoHi = t0Hi;
          botLoLo = t0Lo;
        } else {
          const useT0 = ddLt(prevBotLoHi, prevBotLoLo, t0Hi, t0Lo);
          const tLoHi = useT0 ? t0Hi : prevBotLoHi;
          const tLoLo = useT0 ? t0Lo : prevBotLoLo;
          if (ddLt(tLoHi, tLoLo, t1Hi, t1Lo)) {
            hasBot = true;
            botLoHi = tLoHi;
            botLoLo = tLoLo;
          }
        }
      }

      if (hasBot) {
        j++;
      } else if (idx < activeLen) {
        j = curJ[idx];
      } else {
        break;
      }
    }

    if (nxtJ.length === 0) return null;
    const tmpJ = curJ;
    curJ = nxtJ;
    nxtJ = tmpJ;
    const tmpLoHi = curLoHi;
    curLoHi = nxtLoHi;
    nxtLoHi = tmpLoHi;
    const tmpLoLo = curLoLo;
    curLoLo = nxtLoLo;
    nxtLoLo = tmpLoLo;
    const tmpHiHi = curHiHi;
    curHiHi = nxtHiHi;
    nxtHiHi = tmpHiHi;
    const tmpHiLo = curHiLo;
    curHiLo = nxtHiLo;
    nxtHiLo = tmpHiLo;
  }

  return {
    j: curJ,
    loHi: curLoHi,
    loLo: curLoLo,
    hiHi: curHiHi,
    hiLo: curHiLo,
  };
}

function canonicalizeOpenLine(line: Position[]): Position[] {
  const len = line.length;
  for (let i = 0; i < len >> 1; i++) {
    const cmp = comparePositionsLex(line[i], line[len - 1 - i]);
    if (cmp !== 0) {
      return cmp > 0 ? line.slice().reverse() : line;
    }
  }
  return line;
}

function comparePositionArraysLex(a: Position[], b: Position[]): number {
  if (a.length !== b.length) return b.length - a.length;
  for (let i = 0; i < a.length; i++) {
    const cmp = comparePositionsLex(a[i], b[i]);
    if (cmp !== 0) return cmp;
  }
  return 0;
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

function frechetOpenOneDir(p: Position[], q: Position[], tol: number): boolean {
  const m = p.length - 1;
  const n = q.length - 1;
  if (!distWithinTol(p[0], q[0], tol) || !distWithinTol(p[m], q[n], tol)) {
    return false;
  }

  const initJ: number[] = [];
  const initLoHi: number[] = [];
  const initLoLo: number[] = [];
  const initHiHi: number[] = [];
  const initHiLo: number[] = [];
  const iv: [number, number, number, number] = [0, 0, 0, 0];
  for (let j = 0; j < n; j++) {
    if (
      !segmentFreeInterval(p[0], q[j], q[j + 1], tol, iv) ||
      iv[0] !== -Infinity
    ) {
      break;
    }
    initJ.push(j);
    initLoHi.push(iv[0]);
    initLoLo.push(iv[1]);
    initHiHi.push(iv[2]);
    initHiLo.push(iv[3]);
    if (iv[2] !== Infinity) break;
  }
  if (initJ.length === 0) return false;

  const res = propagateFreeSpace(
    p,
    q,
    n + 1,
    n - 1,
    tol,
    initJ,
    initLoHi,
    initLoLo,
    initHiHi,
    initHiLo
  );
  if (res === null) return false;
  const last = res.j.length - 1;
  return res.j[last] === n - 1 && res.hiHi[last] === Infinity;
}

function frechetOpenLessThan(
  p1: Position[],
  p2: Position[],
  tol: number,
  cache: CompareCache
): boolean {
  if (p1.length < 2 || p2.length < 2) return false;
  if (!bboxesWithinTol(p1, p2, tol, cache)) return false;

  // Canonicalize orientation and curve order for bit-exact symmetry and reversal invariance.
  let p = canonicalizeOpenLine(p1);
  let q = canonicalizeOpenLine(p2);
  if (comparePositionArraysLex(p, q) > 0) {
    const tmp = p;
    p = q;
    q = tmp;
  }

  if (frechetOpenOneDir(p, q, tol)) return true;
  return frechetOpenOneDir(p, q.slice().reverse(), tol);
}

function frechetClosedOneDir(
  p: Position[],
  q: Position[],
  tol: number
): boolean {
  const n = q.length - 1;
  const p0 = p[0];
  const edgeLoHi = new Float64Array(n);
  const edgeLoLo = new Float64Array(n);
  const edgeHiHi = new Float64Array(n);
  const edgeHiLo = new Float64Array(n);
  const edgeFree = new Uint8Array(n);
  const iv: [number, number, number, number] = [0, 0, 0, 0];
  let anyFree = false;

  for (let j = 0; j < n; j++) {
    if (segmentFreeInterval(p0, q[j], q[(j + 1) % n], tol, iv)) {
      edgeFree[j] = 1;
      edgeLoHi[j] = iv[0];
      edgeLoLo[j] = iv[1];
      edgeHiHi[j] = iv[2];
      edgeHiLo[j] = iv[3];
      anyFree = true;
    }
  }
  if (!anyFree) return false;

  let rStart = 0;
  while (rStart < n) {
    if (!edgeFree[rStart]) {
      rStart++;
      continue;
    }
    let rEnd = rStart;
    while (
      rEnd + 1 < n &&
      edgeFree[rEnd + 1] &&
      edgeHiHi[rEnd] === Infinity &&
      edgeLoHi[rEnd + 1] === -Infinity
    ) {
      rEnd++;
    }

    let curStartJ = rStart;
    let curStartLoHi = edgeLoHi[rStart];
    let curStartLoLo = edgeLoLo[rStart];
    const maxJ = rEnd + n;
    const targetMinJ = rStart + n;
    const targetMaxJ = rEnd + n;

    while (true) {
      const initJ: number[] = [curStartJ];
      const initLoHi: number[] = [curStartLoHi];
      const initLoLo: number[] = [curStartLoLo];
      const initHiHi: number[] = [edgeHiHi[curStartJ]];
      const initHiLo: number[] = [edgeHiLo[curStartJ]];
      let prevHi = edgeHiHi[curStartJ];
      for (let j = curStartJ + 1; j <= maxJ && prevHi === Infinity; j++) {
        const jm = j % n;
        if (!edgeFree[jm] || edgeLoHi[jm] !== -Infinity) break;
        initJ.push(j);
        initLoHi.push(edgeLoHi[jm]);
        initLoLo.push(edgeLoLo[jm]);
        initHiHi.push(edgeHiHi[jm]);
        initHiLo.push(edgeHiLo[jm]);
        prevHi = edgeHiHi[jm];
      }

      const res = propagateFreeSpace(
        p,
        q,
        n,
        maxJ,
        tol,
        initJ,
        initLoHi,
        initLoLo,
        initHiHi,
        initHiLo
      );
      if (res === null) break;

      let foundIdx = -1;
      for (let k = 0; k < res.j.length; k++) {
        const rj = res.j[k];
        if (rj >= targetMinJ && rj <= targetMaxJ) {
          foundIdx = k;
          break;
        }
      }
      if (foundIdx === -1) break;

      const nextStartJ = res.j[foundIdx] - n;
      const nextStartLoHi = res.loHi[foundIdx];
      const nextStartLoLo = res.loLo[foundIdx];
      if (
        nextStartJ < curStartJ ||
        (nextStartJ === curStartJ &&
          ddLe(nextStartLoHi, nextStartLoLo, curStartLoHi, curStartLoLo))
      ) {
        return true;
      }
      curStartJ = nextStartJ;
      curStartLoHi = nextStartLoHi;
      curStartLoLo = nextStartLoLo;
    }

    rStart = rEnd + 1;
  }
  return false;
}

function frechetClosedLessThan(
  r1: Position[],
  r2: Position[],
  tol: number,
  cache: CompareCache
): boolean {
  if (r1.length < 4 || r2.length < 4) return false;
  if (
    !coordsExactEqual(r1[0], r1[r1.length - 1]) ||
    !coordsExactEqual(r2[0], r2[r2.length - 1])
  ) {
    return false;
  }
  if (!bboxesWithinTol(r1, r2, tol, cache)) return false;

  // Canonicalize ring order so (r1, r2) and (r2, r1) evaluate identically,
  // preferring the longer ring as p and shorter ring as q (smaller 2n grid).
  let p = r1;
  let q = r2;
  if (r1.length < r2.length) {
    p = r2;
    q = r1;
  } else if (r1.length === r2.length) {
    const c1 = canonicalizeRingOpen(r1.slice(0, r1.length - 1));
    const c2 = canonicalizeRingOpen(r2.slice(0, r2.length - 1));
    if (comparePositionArraysLex(c1, c2) > 0) {
      p = r2;
      q = r1;
    }
  }

  if (frechetClosedOneDir(p, q, tol)) return true;
  return frechetClosedOneDir(p, q.slice().reverse(), tol);
}

function comparePathForward(
  p1: Position[],
  p2: Position[],
  tol: number
): boolean {
  for (let i = 0; i < p1.length; i++) {
    if (!curveVertexEqual(p1[i], p2[i], tol)) return false;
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
    if (!curveVertexEqual(p1[i], p2[last - i], tol)) return false;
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
    return r1.length === 0 || curveVertexEqual(r1[0], r2[0], tol);
  }
  for (let start = 0; start < m; start++) {
    if (!curveVertexEqual(r1[0], r2[start], tol)) continue;

    let matchFwd = true;
    for (let i = 1; i < m; i++) {
      if (!curveVertexEqual(r1[i], r2[(start + i) % m], tol)) {
        matchFwd = false;
        break;
      }
    }
    if (matchFwd) return true;

    let matchRev = true;
    for (let i = 1; i < m; i++) {
      if (!curveVertexEqual(r1[i], r2[(start - i + m) % m], tol)) {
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
  cache: CompareCache
): boolean {
  if (compareRingsDirect(r1, r2, tol)) return true;
  if (tol === 0) return false;
  return frechetClosedLessThan(r1, r2, tol, cache);
}

function compareLineStringsDirect(
  p1: Position[],
  p2: Position[],
  tol: number
): boolean {
  const len = p1.length;
  if (len !== p2.length) return false;
  if (len === 0) return true;
  if (len === 1) return curveVertexEqual(p1[0], p2[0], tol);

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
  cache: CompareCache
): boolean {
  if (compareLineStringsDirect(p1, p2, tol)) return true;
  if (tol === 0) return false;

  const p1Closed = p1.length >= 4 && coordsExactEqual(p1[0], p1[p1.length - 1]);
  const p2Closed = p2.length >= 4 && coordsExactEqual(p2[0], p2[p2.length - 1]);
  if (p1Closed && p2Closed) {
    return frechetClosedLessThan(p1, p2, tol, cache);
  }
  return frechetOpenLessThan(p1, p2, tol, cache);
}

function comparePolygons(
  poly1: Position[][],
  poly2: Position[][],
  tol: number,
  cache: CompareCache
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
  cache: CompareCache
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
