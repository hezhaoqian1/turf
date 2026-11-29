import type {
  BBox,
  Feature,
  FeatureCollection,
  Geometry,
  LineString,
  Point,
  Polygon,
  Position,
} from "geojson";

const SPLITTER = 134217729;
const F64_BUF = new ArrayBuffer(8);
const F64_VIEW = new DataView(F64_BUF);

type Dyadic = [bigint, number];
type SimpleGeom = Point | LineString | Polygon;
type DisjointInput =
  | Feature<Geometry | null, unknown>
  | FeatureCollection<Geometry | null, unknown>
  | Geometry;

interface AntimeridianInfo {
  readonly minX: number;
  readonly maxX: number;
}

interface FlattenedItem {
  readonly geom: SimpleGeom;
  readonly am: AntimeridianInfo | null;
}

interface Pt {
  readonly x: number;
  readonly y: number;
  readonly sx: number;
}

interface RingBox {
  readonly minX: Pt;
  readonly maxX: Pt;
  readonly minY: number;
  readonly maxY: number;
}

/**
 * Boolean-disjoint returns (TRUE) if the intersection of the two geometries is an empty set.
 *
 * @function
 * @param {Geometry|Feature<Geometry|null>|FeatureCollection<Geometry|null>} feature1 GeoJSON Feature, FeatureCollection, or Geometry
 * @param {Geometry|Feature<Geometry|null>|FeatureCollection<Geometry|null>} feature2 GeoJSON Feature, FeatureCollection, or Geometry
 * @param {Object} [options={}] Optional parameters
 * @param {boolean} [options.ignoreSelfIntersections=true] ignore self-intersections on input features
 * @returns {boolean} true if the intersection is an empty set, false otherwise
 * @example
 * var point = turf.point([2, 2]);
 * var line = turf.lineString([[1, 1], [1, 2], [1, 3], [1, 4]]);
 *
 * turf.booleanDisjoint(line, point);
 * //=true
 */
function booleanDisjoint(
  feature1: DisjointInput,
  feature2: DisjointInput,
  {
    ignoreSelfIntersections = true,
  }: {
    ignoreSelfIntersections?: boolean;
  } = { ignoreSelfIntersections: true }
): boolean {
  if (!feature1 || !feature2) {
    return true;
  }
  const items1: FlattenedItem[] = [];
  const items2: FlattenedItem[] = [];
  collectSimpleGeoms(feature1, null, items1);
  collectSimpleGeoms(feature2, null, items2);
  if (items1.length === 0 || items2.length === 0) {
    return true;
  }
  for (let i = 0; i < items1.length; i++) {
    const item1 = items1[i];
    for (let j = 0; j < items2.length; j++) {
      const item2 = items2[j];
      if (
        !disjointWithAntimeridian(
          item1.geom,
          item1.am,
          item2.geom,
          item2.am,
          ignoreSelfIntersections
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

function isFinitePos(p: unknown): p is Position {
  return (
    Array.isArray(p) &&
    p.length >= 2 &&
    typeof p[0] === "number" &&
    typeof p[1] === "number" &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1])
  );
}

function isSafeFloatCoord(x: number): boolean {
  const ax = Math.abs(x);
  return ax === 0 || (ax >= 1e-120 && ax <= 1e120);
}

// Extracts exact IEEE-754 dyadic rational [m, e] representing m * 2^e for finite x.
function floatToDyadic(x: number): Dyadic {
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

// Exact dyadic rational for x + sx where sx is an exact integer longitude shift.
function toDyadicShifted(x: number, sx: number): Dyadic {
  if (sx === 0) return floatToDyadic(x);
  if (x === 0) return [BigInt(sx), 0];
  const [m, e] = floatToDyadic(x);
  if (e >= 0) {
    return [(m << BigInt(e)) + BigInt(sx), 0];
  }
  return [m + (BigInt(sx) << BigInt(-e)), e];
}

function scaleDyadic(m: bigint, e: number, minE: number): bigint {
  return m === 0n ? 0n : m << BigInt(e - minE);
}

function cmpXVal(ax: number, asx: number, bx: number, bsx: number): -1 | 0 | 1 {
  if (asx === bsx) {
    return ax < bx ? -1 : ax > bx ? 1 : 0;
  }
  const ds = asx - bsx;
  if (isSafeFloatCoord(ax) && isSafeFloatCoord(bx)) {
    const approx = ax - bx + ds;
    const bound =
      16 * Number.EPSILON * (Math.abs(ax) + Math.abs(bx) + Math.abs(ds));
    if (Math.abs(approx) > bound) {
      return approx > 0 ? 1 : -1;
    }
  }
  const [am, ae] = toDyadicShifted(ax, asx);
  const [bm, be] = toDyadicShifted(bx, bsx);
  let minE = Infinity;
  if (am !== 0n && ae < minE) minE = ae;
  if (bm !== 0n && be < minE) minE = be;
  if (minE === Infinity) return 0;
  const ai = scaleDyadic(am, ae, minE);
  const bi = scaleDyadic(bm, be, minE);
  return ai < bi ? -1 : ai > bi ? 1 : 0;
}

function cmpX(a: Pt, b: Pt): -1 | 0 | 1 {
  return cmpXVal(a.x, a.sx, b.x, b.sx);
}

function comparePt(a: Pt, b: Pt): boolean {
  return a.y === b.y && cmpXVal(a.x, a.sx, b.x, b.sx) === 0;
}

function growExp(e: number[], b: number): number[] {
  if (b === 0) return e;
  const out: number[] = [];
  let q = b;
  for (const a of e) {
    const sum = q + a;
    const bv = sum - q;
    const err = q - (sum - bv) + (a - bv);
    if (err !== 0) out.push(err);
    q = sum;
  }
  if (q !== 0) out.push(q);
  return out;
}

function addProd(e: number[], a: number, b: number, sign: 1 | -1): number[] {
  if (a === 0 || b === 0) return e;
  const x = a * b;
  const ca = SPLITTER * a;
  const ahi = ca - (ca - a);
  const cb = SPLITTER * b;
  const bhi = cb - (cb - b);
  const err =
    (a - ahi) * (b - bhi) - (x - ahi * bhi - (a - ahi) * bhi - ahi * (b - bhi));
  return growExp(growExp(e, sign * err), sign * x);
}

function align4Y(
  v0: number,
  v1: number,
  v2: number,
  v3: number
): [bigint, bigint, bigint, bigint] {
  const [m0, e0] = floatToDyadic(v0);
  const [m1, e1] = floatToDyadic(v1);
  const [m2, e2] = floatToDyadic(v2);
  const [m3, e3] = floatToDyadic(v3);
  let minE = Infinity;
  if (m0 !== 0n && e0 < minE) minE = e0;
  if (m1 !== 0n && e1 < minE) minE = e1;
  if (m2 !== 0n && e2 < minE) minE = e2;
  if (m3 !== 0n && e3 < minE) minE = e3;
  if (minE === Infinity) return [0n, 0n, 0n, 0n];
  return [
    scaleDyadic(m0, e0, minE),
    scaleDyadic(m1, e1, minE),
    scaleDyadic(m2, e2, minE),
    scaleDyadic(m3, e3, minE),
  ];
}

function align4X(a: Pt, b: Pt, c: Pt, d: Pt): [bigint, bigint, bigint, bigint] {
  const [m0, e0] = toDyadicShifted(a.x, a.sx);
  const [m1, e1] = toDyadicShifted(b.x, b.sx);
  const [m2, e2] = toDyadicShifted(c.x, c.sx);
  const [m3, e3] = toDyadicShifted(d.x, d.sx);
  let minE = Infinity;
  if (m0 !== 0n && e0 < minE) minE = e0;
  if (m1 !== 0n && e1 < minE) minE = e1;
  if (m2 !== 0n && e2 < minE) minE = e2;
  if (m3 !== 0n && e3 < minE) minE = e3;
  if (minE === Infinity) return [0n, 0n, 0n, 0n];
  return [
    scaleDyadic(m0, e0, minE),
    scaleDyadic(m1, e1, minE),
    scaleDyadic(m2, e2, minE),
    scaleDyadic(m3, e3, minE),
  ];
}

function det2BigSign(a: Pt, b: Pt, c: Pt, d: Pt): -1 | 0 | 1 {
  const [ax, bx, cx, dx] = align4X(a, b, c, d);
  const [ay, by, cy, dy] = align4Y(a.y, b.y, c.y, d.y);
  const det = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  return det > 0n ? 1 : det < 0n ? -1 : 0;
}

// Exact sign of (b - a) x (d - c): fast filter -> Shewchuk expansion on safe
// unshifted differences -> exact dyadic BigInt for shifted ties and extreme scales.
function det2Sign(a: Pt, b: Pt, c: Pt, d: Pt): -1 | 0 | 1 {
  if (
    !isSafeFloatCoord(a.x) ||
    !isSafeFloatCoord(a.y) ||
    !isSafeFloatCoord(b.x) ||
    !isSafeFloatCoord(b.y) ||
    !isSafeFloatCoord(c.x) ||
    !isSafeFloatCoord(c.y) ||
    !isSafeFloatCoord(d.x) ||
    !isSafeFloatCoord(d.y)
  ) {
    return det2BigSign(a, b, c, d);
  }
  const ds1 = b.sx - a.sx;
  const ds2 = d.sx - c.sx;
  if (ds1 === 0 && ds2 === 0) {
    const ux = b.x - a.x;
    const uy = b.y - a.y;
    const vx = d.x - c.x;
    const vy = d.y - c.y;
    const p1 = ux * vy;
    const p2 = uy * vx;
    const det = p1 - p2;
    const z1 = ux === 0 || vy === 0;
    const z2 = uy === 0 || vx === 0;
    if (z1 && z2) return 0;
    if (
      det !== 0 &&
      (z1 ||
        z2 ||
        p1 > 0 !== p2 > 0 ||
        Math.abs(det) > 4 * Number.EPSILON * (Math.abs(p1) + Math.abs(p2)))
    ) {
      return det > 0 ? 1 : -1;
    }
    let e = addProd([], b.x, d.y, 1);
    e = addProd(e, b.x, c.y, -1);
    e = addProd(e, a.x, d.y, -1);
    e = addProd(e, a.x, c.y, 1);
    e = addProd(e, b.y, d.x, -1);
    e = addProd(e, b.y, c.x, 1);
    e = addProd(e, a.y, d.x, 1);
    e = addProd(e, a.y, c.x, -1);
    if (e.length === 0) return 0;
    const lead = e[e.length - 1];
    if (!Number.isFinite(lead)) return det2BigSign(a, b, c, d);
    return lead > 0 ? 1 : -1;
  }
  const ux = b.x - a.x + ds1;
  const uy = b.y - a.y;
  const vx = d.x - c.x + ds2;
  const vy = d.y - c.y;
  const det = ux * vy - uy * vx;
  const mux = Math.abs(a.x) + Math.abs(b.x) + Math.abs(ds1);
  const muy = Math.abs(a.y) + Math.abs(b.y);
  const mvx = Math.abs(c.x) + Math.abs(d.x) + Math.abs(ds2);
  const mvy = Math.abs(c.y) + Math.abs(d.y);
  const errBound = 16 * Number.EPSILON * (mux * mvy + muy * mvx);
  if (Math.abs(det) > errBound) {
    return det > 0 ? 1 : -1;
  }
  return det2BigSign(a, b, c, d);
}

function orient2dSign(a: Pt, b: Pt, c: Pt): -1 | 0 | 1 {
  return det2Sign(a, b, a, c);
}

// Returns exact (a + b) / 2 in float64 via Knuth TwoSum when zero rounding occurs.
function exactMidFloat(a: number, b: number): number | null {
  const sum = a + b;
  if (!Number.isFinite(sum)) return null;
  const bv = sum - a;
  if (a - (sum - bv) + (b - bv) !== 0) return null;
  const mid = sum * 0.5;
  return Number.isFinite(mid) && mid * 2 === sum ? mid : null;
}

// Returns AntimeridianInfo for a valid antimeridian bbox, null for a valid
// normal bbox (clearing an inherited AM bbox), or undefined when missing/malformed.
function parseBBoxOverride(
  bbox: BBox | undefined
): AntimeridianInfo | null | undefined {
  if (!Array.isArray(bbox) || (bbox.length !== 4 && bbox.length !== 6)) {
    return undefined;
  }
  const minX = bbox[0];
  const minY = bbox[1];
  const maxX = bbox.length === 6 ? bbox[3] : bbox[2];
  const maxY = bbox.length === 6 ? bbox[4] : bbox[3];
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY) ||
    minY > maxY
  ) {
    return undefined;
  }
  if (minX <= maxX) {
    return null;
  }
  if (Math.abs(minX) > 180 || Math.abs(maxX) > 180) {
    return undefined;
  }
  return { minX, maxX };
}

function fitsAntimeridian(node: unknown, info: AntimeridianInfo): boolean {
  if (!Array.isArray(node)) return true;
  if (node.length === 0) return true;
  if (typeof node[0] === "number") {
    if (node.length < 2) return true;
    const x = node[0];
    if (!Number.isFinite(x)) return false;
    const inEast = x >= info.minX && cmpXVal(x, 0, info.maxX, 360) <= 0;
    const inWest = x <= info.maxX && cmpXVal(x, 0, info.minX, -360) >= 0;
    return inEast || inWest;
  }
  for (let i = 0; i < node.length; i++) {
    if (!fitsAntimeridian(node[i], info)) return false;
  }
  return true;
}

function resolveLeafAm(
  coords: unknown,
  candidateAm: AntimeridianInfo | null
): AntimeridianInfo | null {
  if (!candidateAm || !Array.isArray(coords)) return null;
  return fitsAntimeridian(coords, candidateAm) ? candidateAm : null;
}

// Recursively flattens FeatureCollection, Feature, GeometryCollection, and Multi*
// geometries into Point/LineString/Polygon items while propagating antimeridian bbox.
function collectSimpleGeoms(
  input: unknown,
  inheritedAm: AntimeridianInfo | null,
  out: FlattenedItem[]
): void {
  if (!input || typeof input !== "object") return;
  const obj = input as {
    type?: unknown;
    bbox?: BBox;
    geometry?: unknown;
    geometries?: unknown;
    features?: unknown;
    coordinates?: unknown;
  };
  const bboxOverride = parseBBoxOverride(obj.bbox);
  const effectiveAm = bboxOverride !== undefined ? bboxOverride : inheritedAm;

  switch (obj.type) {
    case "FeatureCollection": {
      if (!Array.isArray(obj.features)) return;
      for (let i = 0; i < obj.features.length; i++) {
        collectSimpleGeoms(obj.features[i], effectiveAm, out);
      }
      return;
    }
    case "Feature": {
      if (obj.geometry) {
        collectSimpleGeoms(obj.geometry, effectiveAm, out);
      }
      return;
    }
    case "GeometryCollection": {
      if (!Array.isArray(obj.geometries)) return;
      for (let i = 0; i < obj.geometries.length; i++) {
        collectSimpleGeoms(obj.geometries[i], effectiveAm, out);
      }
      return;
    }
    case "Point": {
      if (!Array.isArray(obj.coordinates)) return;
      const geom = obj as Point;
      out.push({
        geom,
        am: resolveLeafAm(geom.coordinates, effectiveAm),
      });
      return;
    }
    case "LineString": {
      if (!Array.isArray(obj.coordinates)) return;
      const geom = obj as LineString;
      out.push({
        geom,
        am: resolveLeafAm(geom.coordinates, effectiveAm),
      });
      return;
    }
    case "Polygon": {
      if (!Array.isArray(obj.coordinates)) return;
      validatePolygonClosure(obj.coordinates);
      const geom = obj as Polygon;
      out.push({
        geom,
        am: resolveLeafAm(geom.coordinates, effectiveAm),
      });
      return;
    }
    case "MultiPoint": {
      if (!Array.isArray(obj.coordinates)) return;
      for (let i = 0; i < obj.coordinates.length; i++) {
        const coords = obj.coordinates[i];
        if (!Array.isArray(coords)) continue;
        const geom: Point = { type: "Point", coordinates: coords };
        out.push({ geom, am: resolveLeafAm(coords, effectiveAm) });
      }
      return;
    }
    case "MultiLineString": {
      if (!Array.isArray(obj.coordinates)) return;
      for (let i = 0; i < obj.coordinates.length; i++) {
        const coords = obj.coordinates[i];
        if (!Array.isArray(coords)) continue;
        const geom: LineString = { type: "LineString", coordinates: coords };
        out.push({ geom, am: resolveLeafAm(coords, effectiveAm) });
      }
      return;
    }
    case "MultiPolygon": {
      if (!Array.isArray(obj.coordinates)) return;
      for (let i = 0; i < obj.coordinates.length; i++) {
        const coords = obj.coordinates[i];
        if (!Array.isArray(coords)) continue;
        validatePolygonClosure(coords);
        const geom: Polygon = { type: "Polygon", coordinates: coords };
        out.push({ geom, am: resolveLeafAm(coords, effectiveAm) });
      }
      return;
    }
    default:
      return;
  }
}

// Shift modes: 0 = unshifted, 1 = east [minX, maxX + 360], -1 = west [minX - 360, maxX].
type ShiftMode = -1 | 0 | 1;

function makePt(
  pos: Position,
  am: AntimeridianInfo | null,
  mode: ShiftMode
): Pt {
  const x = pos[0];
  let sx = 0;
  if (am !== null) {
    if (mode === 1 && x <= am.maxX) {
      sx = 360;
    } else if (mode === -1 && x >= am.minX) {
      sx = -360;
    }
  }
  return { x, y: pos[1], sx };
}

// Validates linear ring closure per RFC 7946 §3.1.6 matching @turf/boolean-contains
// and @turf/boolean-point-in-polygon.
function validateRingClosure(ring: unknown): void {
  if (!Array.isArray(ring) || ring.length < 3) return;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (!isFinitePos(first) || !isFinitePos(last)) {
    return;
  }
  if (first[0] !== last[0] || first[1] !== last[1]) {
    throw new Error("First and last coordinates in a ring must be the same");
  }
}

function validatePolygonClosure(coords: unknown): void {
  if (!Array.isArray(coords)) return;
  for (let r = 0; r < coords.length; r++) {
    validateRingClosure(coords[r]);
  }
}

function isFiniteClosedDegenerateRing(ring: unknown[]): boolean {
  if (ring.length === 0) return true;
  if (ring.length >= 4) return false;
  for (let i = 0; i < ring.length; i++) {
    if (!isFinitePos(ring[i])) return false;
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  return (
    isFinitePos(first) &&
    isFinitePos(last) &&
    first[0] === last[0] &&
    first[1] === last[1]
  );
}

function convertRing(
  ring: unknown[],
  am: AntimeridianInfo | null,
  mode: ShiftMode
): Pt[] | null {
  const pts: Pt[] = new Array(ring.length);
  for (let i = 0; i < ring.length; i++) {
    const pos = ring[i];
    if (!isFinitePos(pos)) return null;
    pts[i] = makePt(pos, am, mode);
  }
  return pts;
}

function preparePolygonRings(
  poly: Polygon,
  am: AntimeridianInfo | null,
  mode: ShiftMode
): Pt[][] | null {
  const raw = poly.coordinates;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  validatePolygonClosure(raw);
  const outer = raw[0];
  if (!Array.isArray(outer) || outer.length < 4) return null;
  const outerPts = convertRing(outer, am, mode);
  if (outerPts === null) return null;
  const rings: Pt[][] = [outerPts];
  for (let h = 1; h < raw.length; h++) {
    const hole = raw[h];
    if (!Array.isArray(hole)) return null;
    if (hole.length < 4) {
      if (isFiniteClosedDegenerateRing(hole)) continue;
      return null;
    }
    const holePts = convertRing(hole, am, mode);
    if (holePts === null) return null;
    rings.push(holePts);
  }
  return rings;
}

function prepareLinePoints(
  line: LineString,
  am: AntimeridianInfo | null,
  mode: ShiftMode
): Pt[] | null {
  const raw = line.coordinates;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const pts: Pt[] = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const pos = raw[i];
    if (!isFinitePos(pos)) return null;
    pts[i] = makePt(pos, am, mode);
  }
  return pts;
}

function preparePoint(
  pt: Point,
  am: AntimeridianInfo | null,
  mode: ShiftMode
): Pt | null {
  return isFinitePos(pt.coordinates) ? makePt(pt.coordinates, am, mode) : null;
}

function disjointWithAntimeridian(
  geom1: SimpleGeom,
  am1: AntimeridianInfo | null,
  geom2: SimpleGeom,
  am2: AntimeridianInfo | null,
  ignoreSelfIntersections: boolean
): boolean {
  if (am1 && am2) {
    if (
      !disjointSimple(geom1, am1, 1, geom2, am2, 1, ignoreSelfIntersections)
    ) {
      return false;
    }
    if (
      am1.minX <= am2.maxX &&
      !disjointSimple(geom1, am1, 1, geom2, am2, -1, ignoreSelfIntersections)
    ) {
      return false;
    }
    if (
      am1.maxX >= am2.minX &&
      !disjointSimple(geom1, am1, -1, geom2, am2, 1, ignoreSelfIntersections)
    ) {
      return false;
    }
    return true;
  }
  if (am1) {
    return (
      disjointSimple(geom1, am1, 1, geom2, null, 0, ignoreSelfIntersections) &&
      disjointSimple(geom1, am1, -1, geom2, null, 0, ignoreSelfIntersections)
    );
  }
  if (am2) {
    return (
      disjointSimple(geom1, null, 0, geom2, am2, 1, ignoreSelfIntersections) &&
      disjointSimple(geom1, null, 0, geom2, am2, -1, ignoreSelfIntersections)
    );
  }
  return disjointSimple(
    geom1,
    null,
    0,
    geom2,
    null,
    0,
    ignoreSelfIntersections
  );
}

function disjointSimple(
  geom1: SimpleGeom,
  am1: AntimeridianInfo | null,
  mode1: ShiftMode,
  geom2: SimpleGeom,
  am2: AntimeridianInfo | null,
  mode2: ShiftMode,
  ignoreSelfIntersections: boolean
): boolean {
  switch (geom1.type) {
    case "Point": {
      const p1 = preparePoint(geom1, am1, mode1);
      switch (geom2.type) {
        case "Point": {
          const p2 = preparePoint(geom2, am2, mode2);
          return p1 === null || p2 === null || !comparePt(p1, p2);
        }
        case "LineString": {
          const l2 = prepareLinePoints(geom2, am2, mode2);
          return p1 === null || l2 === null || !isPointOnLineExact(p1, l2);
        }
        case "Polygon": {
          const r2 = preparePolygonRings(geom2, am2, mode2);
          return (
            p1 === null || r2 === null || classifyPointInPolygon(p1, r2) < 0
          );
        }
      }
      return true;
    }
    case "LineString": {
      const l1 = prepareLinePoints(geom1, am1, mode1);
      switch (geom2.type) {
        case "Point": {
          const p2 = preparePoint(geom2, am2, mode2);
          return l1 === null || p2 === null || !isPointOnLineExact(p2, l1);
        }
        case "LineString": {
          const l2 = prepareLinePoints(geom2, am2, mode2);
          if (l1 === null || l2 === null) return true;
          return !linesIntersect(l1, l2, ignoreSelfIntersections);
        }
        case "Polygon": {
          const r2 = preparePolygonRings(geom2, am2, mode2);
          if (l1 === null || r2 === null) return true;
          return !lineIntersectsPolygon(l1, r2, ignoreSelfIntersections);
        }
      }
      return true;
    }
    case "Polygon": {
      const r1 = preparePolygonRings(geom1, am1, mode1);
      switch (geom2.type) {
        case "Point": {
          const p2 = preparePoint(geom2, am2, mode2);
          return (
            r1 === null || p2 === null || classifyPointInPolygon(p2, r1) < 0
          );
        }
        case "LineString": {
          const l2 = prepareLinePoints(geom2, am2, mode2);
          if (r1 === null || l2 === null) return true;
          return !lineIntersectsPolygon(l2, r1, ignoreSelfIntersections);
        }
        case "Polygon": {
          const r2 = preparePolygonRings(geom2, am2, mode2);
          if (r1 === null || r2 === null) return true;
          return !polygonsIntersect(r1, r2, ignoreSelfIntersections);
        }
      }
      return true;
    }
  }
}

function isInAABB(p: Pt, a: Pt, b: Pt): boolean {
  const minY = a.y <= b.y ? a.y : b.y;
  const maxY = a.y >= b.y ? a.y : b.y;
  if (p.y < minY || p.y > maxY) return false;
  if (p.sx === a.sx && a.sx === b.sx) {
    const minX = a.x <= b.x ? a.x : b.x;
    const maxX = a.x >= b.x ? a.x : b.x;
    return p.x >= minX && p.x <= maxX;
  }
  const ab = cmpX(a, b);
  const minPt = ab <= 0 ? a : b;
  const maxPt = ab <= 0 ? b : a;
  return cmpX(p, minPt) >= 0 && cmpX(p, maxPt) <= 0;
}

function isPointOnSegmentExact(pt: Pt, a: Pt, b: Pt): boolean {
  return isInAABB(pt, a, b) && orient2dSign(a, b, pt) === 0;
}

function isPointOnLineExact(pt: Pt, line: Pt[]): boolean {
  if (line.length === 0) return false;
  if (line.length === 1) return comparePt(pt, line[0]);
  for (let i = 0; i < line.length - 1; i++) {
    if (isPointOnSegmentExact(pt, line[i], line[i + 1])) return true;
  }
  return false;
}

function segmentsBBoxOverlap(a1: Pt, a2: Pt, b1: Pt, b2: Pt): boolean {
  const aMaxY = a1.y >= a2.y ? a1.y : a2.y;
  const bMinY = b1.y <= b2.y ? b1.y : b2.y;
  if (aMaxY < bMinY) return false;
  const bMaxY = b1.y >= b2.y ? b1.y : b2.y;
  const aMinY = a1.y <= a2.y ? a1.y : a2.y;
  if (bMaxY < aMinY) return false;
  if (a1.sx === a2.sx && a1.sx === b1.sx && a1.sx === b2.sx) {
    const aMaxX = a1.x >= a2.x ? a1.x : a2.x;
    const bMinX = b1.x <= b2.x ? b1.x : b2.x;
    if (aMaxX < bMinX) return false;
    const bMaxX = b1.x >= b2.x ? b1.x : b2.x;
    const aMinX = a1.x <= a2.x ? a1.x : a2.x;
    return bMaxX >= aMinX;
  }
  const aMaxX = cmpX(a1, a2) >= 0 ? a1 : a2;
  const aMinX = aMaxX === a1 ? a2 : a1;
  const bMaxX = cmpX(b1, b2) >= 0 ? b1 : b2;
  const bMinX = bMaxX === b1 ? b2 : b1;
  return cmpX(aMaxX, bMinX) >= 0 && cmpX(bMaxX, aMinX) >= 0;
}

// Exact closed-segment intersection test: [a1, a2] ∩ [b1, b2] !== ∅.
function segmentsIntersectExact(a1: Pt, a2: Pt, b1: Pt, b2: Pt): boolean {
  if (!segmentsBBoxOverlap(a1, a2, b1, b2)) return false;
  if (comparePt(a1, a2)) return isPointOnSegmentExact(a1, b1, b2);
  if (comparePt(b1, b2)) return isPointOnSegmentExact(b1, a1, a2);
  const o1 = orient2dSign(a1, a2, b1);
  const o2 = orient2dSign(a1, a2, b2);
  if (o1 === o2 && o1 !== 0) return false;
  const o3 = orient2dSign(b1, b2, a1);
  const o4 = orient2dSign(b1, b2, a2);
  if (o3 === o4 && o3 !== 0) return false;
  return true;
}

// Exact test for proper crossing or positive-length collinear shared overlap
// between two non-degenerate segments (single-point touches return false).
function segmentsProperCrossOrCollinearOverlap(
  a1: Pt,
  a2: Pt,
  b1: Pt,
  b2: Pt
): boolean {
  if (!segmentsBBoxOverlap(a1, a2, b1, b2)) return false;
  const o1 = orient2dSign(a1, a2, b1);
  const o2 = orient2dSign(a1, a2, b2);
  const o3 = orient2dSign(b1, b2, a1);
  const o4 = orient2dSign(b1, b2, a2);
  if (o1 * o2 < 0 && o3 * o4 < 0) return true;
  if (o1 === 0 && o2 === 0 && o3 === 0 && o4 === 0) {
    const abX = cmpX(a1, a2);
    if (abX !== 0) {
      const aMin = abX < 0 ? a1 : a2;
      const aMax = abX < 0 ? a2 : a1;
      const cdX = cmpX(b1, b2);
      const bMin = cdX < 0 ? b1 : b2;
      const bMax = cdX < 0 ? b2 : b1;
      const lo = cmpX(aMin, bMin) >= 0 ? aMin : bMin;
      const hi = cmpX(aMax, bMax) <= 0 ? aMax : bMax;
      return cmpX(lo, hi) < 0;
    }
    const loY = Math.max(Math.min(a1.y, a2.y), Math.min(b1.y, b2.y));
    const hiY = Math.min(Math.max(a1.y, a2.y), Math.max(b1.y, b2.y));
    return loY < hiY;
  }
  return false;
}

// Exact point-in-ring: 1 = interior, 0 = boundary, -1 = exterior.
function classifyPointInRing(pt: Pt, ring: Pt[]): -1 | 0 | 1 {
  const py = pt.y;
  let inside = false;
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const ay = a.y;
    const by = b.y;
    const straddle = ay > py !== by > py;
    const inY = ay <= by ? py >= ay && py <= by : py >= by && py <= ay;
    if (!straddle && !inY) continue;
    const abX = cmpX(a, b);
    const minXPt = abX <= 0 ? a : b;
    const maxXPt = abX <= 0 ? b : a;
    if (cmpX(pt, maxXPt) > 0) continue;
    const cmpMin = cmpX(pt, minXPt);
    if (straddle && cmpMin < 0) {
      inside = !inside;
      continue;
    }
    const inBox = inY && cmpMin >= 0;
    if (!straddle && !inBox) continue;
    const o = orient2dSign(a, b, pt);
    if (inBox && o === 0) return 0;
    if (straddle && (ay < by ? o > 0 : o < 0)) {
      inside = !inside;
    }
  }
  return inside ? 1 : -1;
}

// Exact classification of midpoint (u + v) / 2 against a ring, using float64
// fast-path when TwoSum midpoint is exact and dyadic BigInt otherwise.
function classifyMidpointInRing(u: Pt, v: Pt, ring: Pt[]): -1 | 0 | 1 {
  if (u.sx === v.sx) {
    const mx = exactMidFloat(u.x, v.x);
    const my = exactMidFloat(u.y, v.y);
    if (mx !== null && my !== null) {
      return classifyPointInRing({ x: mx, y: my, sx: u.sx }, ring);
    }
  }
  const [uxm, uxe] = toDyadicShifted(u.x, u.sx);
  const [vxm, vxe] = toDyadicShifted(v.x, v.sx);
  let ex = Infinity;
  if (uxm !== 0n && uxe < ex) ex = uxe;
  if (vxm !== 0n && vxe < ex) ex = vxe;
  const mxNum =
    ex === Infinity
      ? 0n
      : scaleDyadic(uxm, uxe, ex) + scaleDyadic(vxm, vxe, ex);
  const mxExp = ex === Infinity ? 0 : ex - 1;

  const [uym, uye] = floatToDyadic(u.y);
  const [vym, vye] = floatToDyadic(v.y);
  let ey = Infinity;
  if (uym !== 0n && uye < ey) ey = uye;
  if (vym !== 0n && vye < ey) ey = vye;
  const myNum =
    ey === Infinity
      ? 0n
      : scaleDyadic(uym, uye, ey) + scaleDyadic(vym, vye, ey);
  const myExp = ey === Infinity ? 0 : ey - 1;

  let inside = false;
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const [aym, aye] = floatToDyadic(a.y);
    const [bym, bye] = floatToDyadic(b.y);
    let eY = myNum === 0n ? Infinity : myExp;
    if (aym !== 0n && aye < eY) eY = aye;
    if (bym !== 0n && bye < eY) eY = bye;
    if (eY === Infinity) eY = 0;
    const myI = scaleDyadic(myNum, myExp, eY);
    const ayI = scaleDyadic(aym, aye, eY);
    const byI = scaleDyadic(bym, bye, eY);
    const straddle = ayI > myI !== byI > myI;
    const inY =
      ayI <= byI ? myI >= ayI && myI <= byI : myI >= byI && myI <= ayI;
    if (!straddle && !inY) continue;

    const [axm, axe] = toDyadicShifted(a.x, a.sx);
    const [bxm, bxe] = toDyadicShifted(b.x, b.sx);
    let eX = mxNum === 0n ? Infinity : mxExp;
    if (axm !== 0n && axe < eX) eX = axe;
    if (bxm !== 0n && bxe < eX) eX = bxe;
    if (eX === Infinity) eX = 0;
    const mxI = scaleDyadic(mxNum, mxExp, eX);
    const axI = scaleDyadic(axm, axe, eX);
    const bxI = scaleDyadic(bxm, bxe, eX);
    const minXI = axI <= bxI ? axI : bxI;
    const maxXI = axI >= bxI ? axI : bxI;
    if (mxI > maxXI) continue;
    if (straddle && mxI < minXI) {
      inside = !inside;
      continue;
    }
    const inBox = inY && mxI >= minXI;
    if (!straddle && !inBox) continue;
    const o = (bxI - axI) * (myI - ayI) - (byI - ayI) * (mxI - axI);
    if (inBox && o === 0n) return 0;
    if (straddle && (ayI < byI ? o > 0n : o < 0n)) {
      inside = !inside;
    }
  }
  return inside ? 1 : -1;
}

function classifyPointInPolygon(pt: Pt, rings: Pt[][]): -1 | 0 | 1 {
  const outer = classifyPointInRing(pt, rings[0]);
  if (outer <= 0) return outer;
  let onHoleBoundary = false;
  for (let h = 1; h < rings.length; h++) {
    const holeLoc = classifyPointInRing(pt, rings[h]);
    if (holeLoc > 0) return -1;
    if (holeLoc === 0) onHoleBoundary = true;
  }
  return onHoleBoundary ? 0 : 1;
}

function dedupConsecutive(pts: Pt[]): Pt[] {
  if (pts.length <= 1) return pts;
  const out: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (!comparePt(pts[i], out[out.length - 1])) {
      out.push(pts[i]);
    }
  }
  return out;
}

// For collinear non-degenerate adjacent segments (p0 -> p1 -> p2), returns true
// iff p0 -> p1 -> p2 folds back 180 degrees ((p0 - p1) · (p2 - p1) > 0).
function isFoldBack(p0: Pt, p1: Pt, p2: Pt): boolean {
  if (orient2dSign(p0, p1, p2) !== 0) return false;
  const sx1 = cmpX(p0, p1);
  if (sx1 !== 0) {
    return sx1 === cmpX(p2, p1);
  }
  return p0.y > p1.y === p2.y > p1.y;
}

function hasLineSelfIntersectionDedup(dedup: Pt[]): boolean {
  const m = dedup.length - 1;
  if (m < 2) return false;
  const closed = comparePt(dedup[0], dedup[m]);
  // Check adjacent segments for 180-degree fold-back spikes.
  for (let i = 0; i < m - 1; i++) {
    if (isFoldBack(dedup[i], dedup[i + 1], dedup[i + 2])) {
      return true;
    }
  }
  if (closed && m >= 2 && isFoldBack(dedup[m - 1], dedup[0], dedup[1])) {
    return true;
  }
  // Check non-adjacent segments for crossings, overlaps, or vertex pinches.
  for (let i = 0; i < m; i++) {
    for (let k = i + 2; k < m; k++) {
      if (closed && i === 0 && k === m - 1) continue;
      if (
        segmentsIntersectExact(dedup[i], dedup[i + 1], dedup[k], dedup[k + 1])
      ) {
        return true;
      }
    }
  }
  return false;
}

function hasLineSelfIntersection(pts: Pt[]): boolean {
  return hasLineSelfIntersectionDedup(dedupConsecutive(pts));
}

// Checks every vertex and vertex-split sub-segment midpoint of ringA against
// ringB; returns true if a classification matches rejectSign (-1 for hole vs
// outer, +1 for hole vs hole).
function ringViolatesRing(
  ringA: Pt[],
  ringB: Pt[],
  rejectSign: -1 | 1
): boolean {
  const nA = ringA.length - 1;
  const nB = ringB.length - 1;
  for (let i = 0; i < nA; i++) {
    const u = ringA[i];
    if (classifyPointInRing(u, ringB) === rejectSign) return true;
    const v = ringA[i + 1];
    let splits: Pt[] | null = null;
    for (let k = 0; k < nB; k++) {
      const w = ringB[k];
      if (
        !comparePt(w, u) &&
        !comparePt(w, v) &&
        isPointOnSegmentExact(w, u, v)
      ) {
        if (splits === null) splits = [u, v];
        splits.push(w);
      }
    }
    if (splits === null) {
      if (classifyMidpointInRing(u, v, ringB) === rejectSign) return true;
    } else {
      splits.sort((a, b) => {
        const dx = cmpX(a, b);
        return dx !== 0 ? dx : a.y < b.y ? -1 : a.y > b.y ? 1 : 0;
      });
      for (let s = 0; s < splits.length - 1; s++) {
        if (
          classifyMidpointInRing(splits[s], splits[s + 1], ringB) === rejectSign
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function hasPolygonSelfIntersection(rings: Pt[][]): boolean {
  const dedupRings: Pt[][] = new Array(rings.length);
  for (let r = 0; r < rings.length; r++) {
    const dedup = dedupConsecutive(rings[r]);
    if (dedup.length < 4) return true;
    if (hasLineSelfIntersectionDedup(dedup)) return true;
    dedupRings[r] = dedup;
  }
  if (dedupRings.length < 2) return false;

  const ringBoxes = dedupRings.map(computeRingBox);

  // Distinct rings may touch tangentially at isolated vertices, but proper
  // crossings or positive-length collinear shared edges are self-intersections.
  for (let r1 = 0; r1 < dedupRings.length; r1++) {
    const ring1 = dedupRings[r1];
    for (let r2 = r1 + 1; r2 < dedupRings.length; r2++) {
      if (!boxesOverlap(ringBoxes[r1], ringBoxes[r2])) continue;
      const ring2 = dedupRings[r2];
      for (let i = 0; i < ring1.length - 1; i++) {
        for (let k = 0; k < ring2.length - 1; k++) {
          if (
            segmentsProperCrossOrCollinearOverlap(
              ring1[i],
              ring1[i + 1],
              ring2[k],
              ring2[k + 1]
            )
          ) {
            return true;
          }
        }
      }
    }
  }

  // Every hole vertex and vertex-split edge sub-segment must lie inside or on outer.
  const outer = dedupRings[0];
  for (let h = 1; h < dedupRings.length; h++) {
    if (!boxesOverlap(ringBoxes[0], ringBoxes[h])) return true;
    if (ringViolatesRing(dedupRings[h], outer, -1)) return true;
  }

  // Distinct holes must not enclose each other.
  for (let h1 = 1; h1 < dedupRings.length; h1++) {
    for (let h2 = h1 + 1; h2 < dedupRings.length; h2++) {
      if (!boxesOverlap(ringBoxes[h1], ringBoxes[h2])) continue;
      if (ringViolatesRing(dedupRings[h2], dedupRings[h1], 1)) return true;
      if (ringViolatesRing(dedupRings[h1], dedupRings[h2], 1)) return true;
    }
  }

  // OGC §6.1.11.1 interior connectedness: ring-contact bipartite graph must be a forest.
  const contactPts: Pt[] = [];
  const contactRings: Set<number>[] = [];
  const addContact = (pt: Pt, r1: number, r2: number): void => {
    for (let c = 0; c < contactPts.length; c++) {
      if (comparePt(contactPts[c], pt)) {
        contactRings[c].add(r1);
        contactRings[c].add(r2);
        return;
      }
    }
    contactPts.push(pt);
    contactRings.push(new Set([r1, r2]));
  };

  for (let r1 = 0; r1 < dedupRings.length; r1++) {
    const ring1 = dedupRings[r1];
    for (let r2 = r1 + 1; r2 < dedupRings.length; r2++) {
      if (!boxesOverlap(ringBoxes[r1], ringBoxes[r2])) continue;
      const ring2 = dedupRings[r2];
      for (let i = 0; i < ring1.length - 1; i++) {
        if (isPointOnLineExact(ring1[i], ring2)) {
          addContact(ring1[i], r1, r2);
        }
      }
      for (let k = 0; k < ring2.length - 1; k++) {
        if (isPointOnLineExact(ring2[k], ring1)) {
          addContact(ring2[k], r1, r2);
        }
      }
    }
  }

  if (contactPts.length === 0) return false;
  const nodeCount = dedupRings.length + contactPts.length;
  const parent: number[] = new Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (let c = 0; c < contactRings.length; c++) {
    const ptNode = dedupRings.length + c;
    for (const r of contactRings[c]) {
      const ra = find(r);
      const rb = find(ptNode);
      if (ra === rb) return true;
      parent[ra] = rb;
    }
  }

  return false;
}

function computeRingBox(pts: Pt[]): RingBox {
  let minX = pts[0];
  let maxX = pts[0];
  let minY = pts[0].y;
  let maxY = pts[0].y;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (cmpX(p, minX) < 0) minX = p;
    if (cmpX(p, maxX) > 0) maxX = p;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

function boxesOverlap(a: RingBox, b: RingBox): boolean {
  return (
    a.maxY >= b.minY &&
    b.maxY >= a.minY &&
    cmpX(a.maxX, b.minX) >= 0 &&
    cmpX(b.maxX, a.minX) >= 0
  );
}

function linesIntersect(
  line1: Pt[],
  line2: Pt[],
  ignoreSelfIntersections: boolean
): boolean {
  if (
    !ignoreSelfIntersections &&
    (hasLineSelfIntersection(line1) || hasLineSelfIntersection(line2))
  ) {
    return true;
  }
  if (!boxesOverlap(computeRingBox(line1), computeRingBox(line2))) {
    return false;
  }
  if (line1.length === 1) return isPointOnLineExact(line1[0], line2);
  if (line2.length === 1) return isPointOnLineExact(line2[0], line1);
  for (let i = 0; i < line1.length - 1; i++) {
    const a1 = line1[i];
    const a2 = line1[i + 1];
    for (let j = 0; j < line2.length - 1; j++) {
      if (segmentsIntersectExact(a1, a2, line2[j], line2[j + 1])) {
        return true;
      }
    }
  }
  return false;
}

function lineIntersectsPolygon(
  line: Pt[],
  rings: Pt[][],
  ignoreSelfIntersections: boolean
): boolean {
  if (
    !ignoreSelfIntersections &&
    (hasLineSelfIntersection(line) || hasPolygonSelfIntersection(rings))
  ) {
    return true;
  }
  const lineBox = computeRingBox(line);
  const outerBox = computeRingBox(rings[0]);
  if (!boxesOverlap(lineBox, outerBox)) return false;
  for (let i = 0; i < line.length; i++) {
    if (classifyPointInPolygon(line[i], rings) >= 0) {
      return true;
    }
  }
  if (line.length < 2) return false;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    const rBox = r === 0 ? outerBox : computeRingBox(ring);
    if (!boxesOverlap(lineBox, rBox)) continue;
    for (let i = 0; i < line.length - 1; i++) {
      const a1 = line[i];
      const a2 = line[i + 1];
      for (let j = 0; j < ring.length - 1; j++) {
        if (segmentsIntersectExact(a1, a2, ring[j], ring[j + 1])) {
          return true;
        }
      }
    }
  }
  return false;
}

function polygonsIntersect(
  rings1: Pt[][],
  rings2: Pt[][],
  ignoreSelfIntersections: boolean
): boolean {
  if (
    !ignoreSelfIntersections &&
    (hasPolygonSelfIntersection(rings1) || hasPolygonSelfIntersection(rings2))
  ) {
    return true;
  }
  const boxes1 = rings1.map(computeRingBox);
  const boxes2 = rings2.map(computeRingBox);
  if (!boxesOverlap(boxes1[0], boxes2[0])) return false;
  for (let r = 0; r < rings1.length; r++) {
    if (!boxesOverlap(boxes1[r], boxes2[0])) continue;
    const ring = rings1[r];
    for (let i = 0; i < ring.length - 1; i++) {
      if (classifyPointInPolygon(ring[i], rings2) >= 0) {
        return true;
      }
    }
  }
  for (let r = 0; r < rings2.length; r++) {
    if (!boxesOverlap(boxes2[r], boxes1[0])) continue;
    const ring = rings2[r];
    for (let i = 0; i < ring.length - 1; i++) {
      if (classifyPointInPolygon(ring[i], rings1) >= 0) {
        return true;
      }
    }
  }
  for (let r1 = 0; r1 < rings1.length; r1++) {
    const ring1 = rings1[r1];
    for (let r2 = 0; r2 < rings2.length; r2++) {
      if (!boxesOverlap(boxes1[r1], boxes2[r2])) continue;
      const ring2 = rings2[r2];
      for (let i = 0; i < ring1.length - 1; i++) {
        const a1 = ring1[i];
        const a2 = ring1[i + 1];
        for (let j = 0; j < ring2.length - 1; j++) {
          if (segmentsIntersectExact(a1, a2, ring2[j], ring2[j + 1])) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

export { booleanDisjoint };
export default booleanDisjoint;
