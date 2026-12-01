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
  lo: number[];
  hi: number[];
}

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

// Computes the strict open interval (out[0], out[1]) intersected with [0, 1] where
// ||a + t*(c - a) - p||_2 < tol. Uses -1 to represent 0 strictly inside and 2 for 1 strictly inside.
function segmentFreeInterval(
  p: Position,
  a: Position,
  c: Position,
  tol: number,
  out: [number, number]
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

  let scale = 1;
  let len = distND(a, c, 1);
  if (!Number.isFinite(len)) {
    scale = 0.25;
    len = distND(a, c, scale);
  }

  if (len === 0) {
    if (!inA && !inC) return false;
    out[0] = -1;
    out[1] = 2;
    return true;
  }

  const tolS = tol * scale;
  let tLo: number;
  let tHi: number;
  let strictOverlap = false;

  if (dim === 2) {
    const dx = scale === 1 ? c[0] - a[0] : c[0] * scale - a[0] * scale;
    const dy = scale === 1 ? c[1] - a[1] : c[1] * scale - a[1] * scale;
    const nx = dx / len;
    const ny = dy / len;
    const ux = scale === 1 ? p[0] - a[0] : p[0] * scale - a[0] * scale;
    const uy = scale === 1 ? p[1] - a[1] : p[1] * scale - a[1] * scale;
    const sPar = ux * nx + uy * ny;
    if (sPar <= len * 0.5) {
      const dPerp = Math.abs(ux * ny - uy * nx);
      if (!(dPerp < tolS)) {
        if (!inA && !inC) return false;
        tLo = sPar / len;
        tHi = tLo;
      } else {
        const deltaS = Math.sqrt((tolS - dPerp) * (tolS + dPerp));
        strictOverlap = deltaS > 0 && sPar + deltaS > 0 && sPar - deltaS < len;
        tLo = (sPar - deltaS) / len;
        tHi = (sPar + deltaS) / len;
      }
    } else {
      const vx = scale === 1 ? p[0] - c[0] : p[0] * scale - c[0] * scale;
      const vy = scale === 1 ? p[1] - c[1] : p[1] * scale - c[1] * scale;
      const sFromC = vx * nx + vy * ny;
      const dPerp = Math.abs(vx * ny - vy * nx);
      if (!(dPerp < tolS)) {
        if (!inA && !inC) return false;
        tLo = 1 + sFromC / len;
        tHi = tLo;
      } else {
        const deltaS = Math.sqrt((tolS - dPerp) * (tolS + dPerp));
        strictOverlap =
          deltaS > 0 && sFromC + deltaS > -len && sFromC - deltaS < 0;
        tLo = 1 + (sFromC - deltaS) / len;
        tHi = 1 + (sFromC + deltaS) / len;
      }
    }
  } else {
    let sPar = 0;
    for (let k = 0; k < dim; k++) {
      const dk = scale === 1 ? c[k] - a[k] : c[k] * scale - a[k] * scale;
      const uk = scale === 1 ? p[k] - a[k] : p[k] * scale - a[k] * scale;
      sPar += uk * (dk / len);
    }
    const useC = sPar > len * 0.5;
    let sRef = sPar;
    if (useC) {
      sRef = 0;
      for (let k = 0; k < dim; k++) {
        const dk = scale === 1 ? c[k] - a[k] : c[k] * scale - a[k] * scale;
        const vk = scale === 1 ? p[k] - c[k] : p[k] * scale - c[k] * scale;
        sRef += vk * (dk / len);
      }
    }
    let maxAbs = 0;
    for (let k = 0; k < dim; k++) {
      const dk = scale === 1 ? c[k] - a[k] : c[k] * scale - a[k] * scale;
      const rkBase = useC
        ? scale === 1
          ? p[k] - c[k]
          : p[k] * scale - c[k] * scale
        : scale === 1
          ? p[k] - a[k]
          : p[k] * scale - a[k] * scale;
      const rk = Math.abs(rkBase - sRef * (dk / len));
      if (rk > maxAbs) maxAbs = rk;
    }
    let dPerp = 0;
    if (maxAbs > 0) {
      let sumSq = 0;
      for (let k = 0; k < dim; k++) {
        const dk = scale === 1 ? c[k] - a[k] : c[k] * scale - a[k] * scale;
        const rkBase = useC
          ? scale === 1
            ? p[k] - c[k]
            : p[k] * scale - c[k] * scale
          : scale === 1
            ? p[k] - a[k]
            : p[k] * scale - a[k] * scale;
        const q = (rkBase - sRef * (dk / len)) / maxAbs;
        sumSq += q * q;
      }
      dPerp = maxAbs * Math.sqrt(sumSq);
    }
    if (!(dPerp < tolS)) {
      if (!inA && !inC) return false;
      tLo = useC ? 1 + sRef / len : sRef / len;
      tHi = tLo;
    } else {
      const deltaS = Math.sqrt((tolS - dPerp) * (tolS + dPerp));
      if (useC) {
        strictOverlap = deltaS > 0 && sRef + deltaS > -len && sRef - deltaS < 0;
        tLo = 1 + (sRef - deltaS) / len;
        tHi = 1 + (sRef + deltaS) / len;
      } else {
        strictOverlap = deltaS > 0 && sRef + deltaS > 0 && sRef - deltaS < len;
        tLo = (sRef - deltaS) / len;
        tHi = (sRef + deltaS) / len;
      }
    }
  }

  if (!strictOverlap && !inA && !inC) return false;

  if (inA) {
    tLo = -1;
    if (!(tHi > 0)) tHi = Number.MIN_VALUE;
  } else if (tLo < 0) {
    tLo = 0;
  }
  if (inC) {
    tHi = 2;
    if (!(tLo < 1)) tLo = 1 - Number.EPSILON;
  } else if (tHi > 1) {
    tHi = 1;
  }

  if (strictOverlap && !(tLo < tHi && tHi > 0 && tLo < 1)) {
    if (tLo >= 1) {
      tLo = 1 - Number.EPSILON;
      tHi = inC ? 2 : 1;
    } else if (tHi <= 0) {
      tLo = inA ? -1 : 0;
      tHi = Number.MIN_VALUE;
    } else {
      tHi = tLo + Math.max(Number.MIN_VALUE, tLo * Number.EPSILON);
      if (!inC && tHi > 1) tHi = 1;
    }
  }

  if (!(tLo < tHi && tHi > 0 && tLo < 1)) return false;

  if (swapped) {
    let sLo = inC ? -1 : 1 - tHi;
    let sHi = inA ? 2 : 1 - tLo;
    if (!inC && sLo < 0) sLo = 0;
    if (!inA && sHi > 1) sHi = 1;
    if (inC && !(sHi > 0)) sHi = Number.MIN_VALUE;
    if (inA && !(sLo < 1)) sLo = 1 - Number.EPSILON;
    if (!(sLo < sHi && sHi > 0 && sLo < 1)) {
      if (sLo >= 1) {
        sLo = 1 - Number.EPSILON;
        sHi = inA ? 2 : 1;
      } else if (sHi <= 0) {
        sLo = inC ? -1 : 0;
        sHi = Number.MIN_VALUE;
      } else {
        sHi = sLo + Math.max(Number.MIN_VALUE, sLo * Number.EPSILON);
        if (!inA && sHi > 1) sHi = 1;
      }
    }
    if (!(sLo < sHi && sHi > 0 && sLo < 1)) return false;
    out[0] = sLo;
    out[1] = sHi;
    return true;
  }

  out[0] = tLo;
  out[1] = tHi;
  return true;
}

function propagateFreeSpace(
  p: Position[],
  q: Position[],
  qMod: number,
  maxJ: number,
  tol: number,
  initJ: number[],
  initLo: number[],
  initHi: number[]
): FreeSpaceFront | null {
  const m = p.length - 1;
  let curJ = initJ;
  let curLo = initLo;
  let curHi = initHi;
  let nxtJ: number[] = [];
  let nxtLo: number[] = [];
  let nxtHi: number[] = [];
  const iv: [number, number] = [0, 0];

  for (let i = 0; i < m; i++) {
    const pi = p[i];
    const pi1 = p[i + 1];
    nxtJ.length = 0;
    nxtLo.length = 0;
    nxtHi.length = 0;

    const activeLen = curJ.length;
    let idx = 0;
    let hasBot = false;
    let botLo = 0;
    let j = curJ[0];

    while (true) {
      let hasLeft = false;
      let lLo = 0;
      if (idx < activeLen && curJ[idx] === j) {
        hasLeft = true;
        lLo = curLo[idx];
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
        const r0 = iv[0];
        const r1 = iv[1];
        if (hasBot) {
          nxtJ.push(j);
          nxtLo.push(r0);
          nxtHi.push(r1);
        } else {
          const rLo = r0 > lLo ? r0 : lLo;
          if (rLo < r1 && rLo < 1) {
            nxtJ.push(j);
            nxtLo.push(rLo);
            nxtHi.push(r1);
          }
        }
      }

      const prevBotLo = botLo;
      hasBot = false;
      if (j < maxJ && segmentFreeInterval(qj1, pi, pi1, tol, iv)) {
        const t0 = iv[0];
        const t1 = iv[1];
        if (hasLeft) {
          hasBot = true;
          botLo = t0;
        } else {
          const tLo = t0 > prevBotLo ? t0 : prevBotLo;
          if (tLo < t1 && tLo < 1) {
            hasBot = true;
            botLo = tLo;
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
    const tmpLo = curLo;
    curLo = nxtLo;
    nxtLo = tmpLo;
    const tmpHi = curHi;
    curHi = nxtHi;
    nxtHi = tmpHi;
  }

  return { j: curJ, lo: curLo, hi: curHi };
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
  const initLo: number[] = [];
  const initHi: number[] = [];
  const iv: [number, number] = [0, 0];
  for (let j = 0; j < n; j++) {
    if (!segmentFreeInterval(p[0], q[j], q[j + 1], tol, iv) || !(iv[0] < 0)) {
      break;
    }
    initJ.push(j);
    initLo.push(iv[0]);
    initHi.push(iv[1]);
    if (!(iv[1] > 1)) break;
  }
  if (initJ.length === 0) return false;

  const res = propagateFreeSpace(
    p,
    q,
    n + 1,
    n - 1,
    tol,
    initJ,
    initLo,
    initHi
  );
  if (res === null) return false;
  const last = res.j.length - 1;
  return res.j[last] === n - 1 && res.hi[last] > 1;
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
  const edgeLo = new Float64Array(n);
  const edgeHi = new Float64Array(n);
  const edgeFree = new Uint8Array(n);
  const iv: [number, number] = [0, 0];
  let anyFree = false;

  for (let j = 0; j < n; j++) {
    if (segmentFreeInterval(p0, q[j], q[(j + 1) % n], tol, iv)) {
      edgeFree[j] = 1;
      edgeLo[j] = iv[0];
      edgeHi[j] = iv[1];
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
      edgeHi[rEnd] > 1 &&
      edgeLo[rEnd + 1] < 0
    ) {
      rEnd++;
    }

    let curStartJ = rStart;
    let curStartLo = edgeLo[rStart];
    const maxJ = rEnd + n;
    const targetMinJ = rStart + n;
    const targetMaxJ = rEnd + n;

    while (true) {
      const initJ: number[] = [curStartJ];
      const initLo: number[] = [curStartLo];
      const initHi: number[] = [edgeHi[curStartJ]];
      let prevHi = edgeHi[curStartJ];
      for (let j = curStartJ + 1; j <= maxJ && prevHi > 1; j++) {
        const jm = j % n;
        if (!edgeFree[jm] || !(edgeLo[jm] < 0)) break;
        initJ.push(j);
        initLo.push(edgeLo[jm]);
        initHi.push(edgeHi[jm]);
        prevHi = edgeHi[jm];
      }

      const res = propagateFreeSpace(p, q, n, maxJ, tol, initJ, initLo, initHi);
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
      const nextStartLo = res.lo[foundIdx];
      if (
        nextStartJ < curStartJ ||
        (nextStartJ === curStartJ && nextStartLo <= curStartLo)
      ) {
        return true;
      }
      curStartJ = nextStartJ;
      curStartLo = nextStartLo;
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
