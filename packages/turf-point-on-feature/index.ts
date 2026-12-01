import type {
  BBox,
  Feature,
  LineString,
  MultiLineString,
  MultiPoint,
  MultiPolygon,
  Point,
  Polygon,
  Position,
} from "geojson";
import type { AllGeoJSON } from "@turf/helpers";
import { nearestPoint } from "@turf/nearest-point";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import { featureCollection, isObject, point } from "@turf/helpers";

type BBox2D = [number, number, number, number];
type Dyadic = [bigint, number];
type LeafGeometry =
  Point | MultiPoint | LineString | MultiLineString | Polygon | MultiPolygon;

interface LeafEntry {
  geometry: LeafGeometry;
  bbox: BBox2D | null;
}

interface ExtentState {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  count: number;
  hasAmBBox: boolean;
}

type WalkFrame =
  | { kind: "enter"; geom: unknown; inheritedBBox: BBox2D | null }
  | { kind: "exit"; gc: object };

const F64_VIEW = new DataView(new ArrayBuffer(8));

/**
 * Takes a Feature or FeatureCollection and returns a {@link Point} guaranteed to be on the surface of the feature.
 *
 * * Given a {@link Polygon}, the point will be in the area of the polygon
 * * Given a {@link LineString}, the point will be along the string
 * * Given a {@link Point}, the point will the same as the input
 *
 * @function
 * @param {GeoJSON} geojson any Feature or FeatureCollection
 * @returns {Feature<Point>} a point on the surface of `input`
 * @example
 * var polygon = turf.polygon([[
 *   [116, -36],
 *   [131, -32],
 *   [146, -43],
 *   [155, -25],
 *   [133, -9],
 *   [111, -22],
 *   [116, -36]
 * ]]);
 *
 * var pointOnPolygon = turf.pointOnFeature(polygon);
 *
 * //addToMap
 * var addToMap = [polygon, pointOnPolygon];
 */
function pointOnFeature(geojson: AllGeoJSON): Feature<Point> {
  if (!geojson) {
    throw new Error("geojson is required");
  }
  if (!isObject(geojson)) {
    throw new Error("Invalid GeoJSON input");
  }

  const leaves: LeafEntry[] = [];
  const state: ExtentState = {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    count: 0,
    hasAmBBox: false,
  };

  const rootRecord = geojson as unknown as Record<string, unknown>;
  const topBBox =
    rootRecord.type === "FeatureCollection"
      ? parseBBox2D(rootRecord.bbox)
      : null;
  const fcAmBBox = topBBox !== null && topBBox[0] > topBBox[2] ? topBBox : null;
  if (fcAmBBox !== null) {
    state.hasAmBBox = true;
  }

  collectLeaves(rootRecord, fcAmBBox, leaves, state);

  if (state.count === 0) {
    throw new Error("geojson must contain at least one coordinate");
  }

  const cent = computeCenter(leaves, state, fcAmBBox);
  const cx = cent.geometry.coordinates[0];
  const cy = cent.geometry.coordinates[1];

  for (let i = 0; i < leaves.length; i++) {
    if (isPointOnLeaf(cent, cx, cy, leaves[i])) {
      return cent;
    }
  }

  const vertices = collectVertexFeatures(leaves, state.count);
  // Remove distanceToPoint properties from nearestPoint() and avoid coordinate aliasing
  return point(nearestPoint(cent, vertices).geometry.coordinates.slice());
}

// Parse a 4-element 2D or 6-element 3D RFC 7946 bbox into [minX, minY, maxX, maxY].
function parseBBox2D(bbox: unknown): BBox2D | null {
  if (!Array.isArray(bbox)) {
    return null;
  }
  const len = bbox.length;
  if (len !== 4 && len !== 6) {
    return null;
  }
  const minX = bbox[0];
  const minY = bbox[1];
  const maxX = len === 6 ? bbox[3] : bbox[2];
  const maxY = len === 6 ? bbox[4] : bbox[3];
  if (
    typeof minX !== "number" ||
    typeof minY !== "number" ||
    typeof maxX !== "number" ||
    typeof maxY !== "number" ||
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY) ||
    minY > maxY
  ) {
    return null;
  }
  if (minX > maxX && (Math.abs(minX) > 180 || Math.abs(maxX) > 180)) {
    return null;
  }
  return [minX, minY, maxX, maxY];
}

// Overflow-safe midpoint that is bit-for-bit identical to (a + b) / 2 whenever a + b is finite.
function midpoint(a: number, b: number): number {
  const sum = a + b;
  if (Number.isFinite(sum)) {
    return sum / 2;
  }
  return a / 2 + b / 2;
}

// Walk top-level GeoJSON, validating all coordinates and flattening arbitrary-depth GeometryCollections.
function collectLeaves(
  root: Record<string, unknown>,
  fcAmBBox: BBox2D | null,
  leaves: LeafEntry[],
  state: ExtentState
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
      collectFeature(features[i], fcAmBBox, leaves, state);
    }
    return;
  }

  if (type === "Feature") {
    collectFeature(root, null, leaves, state);
    return;
  }

  collectGeometry(root, null, leaves, state);
}

// Validate a GeoJSON Feature (skipping RFC 7946 geometry: null) and extract its leaf geometries.
function collectFeature(
  value: unknown,
  inheritedAmBBox: BBox2D | null,
  leaves: LeafEntry[],
  state: ExtentState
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
  if (record.geometry === undefined) {
    throw new Error("Invalid GeoJSON Feature: missing geometry");
  }
  const featBBox = parseBBox2D(record.bbox) ?? inheritedAmBBox;
  if (featBBox !== null && featBBox[0] > featBBox[2]) {
    state.hasAmBBox = true;
  }
  collectGeometry(record.geometry, featBBox, leaves, state);
}

// Iteratively flatten arbitrary-depth, cycle-checked GeometryCollections in document order.
function collectGeometry(
  rootGeom: unknown,
  rootInheritedBBox: BBox2D | null,
  leaves: LeafEntry[],
  state: ExtentState
): void {
  const ancestors = new Set<object>();
  const stack: WalkFrame[] = [
    { kind: "enter", geom: rootGeom, inheritedBBox: rootInheritedBBox },
  ];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.kind === "exit") {
      ancestors.delete(frame.gc);
      continue;
    }

    const geom = frame.geom;
    if (!isObject(geom)) {
      throw new Error("Invalid GeoJSON geometry");
    }
    const record = geom as Record<string, unknown>;
    const type = record.type;
    const ownBBox = parseBBox2D(record.bbox);
    const effectiveBBox = ownBBox ?? frame.inheritedBBox;
    if (effectiveBBox !== null && effectiveBBox[0] > effectiveBBox[2]) {
      state.hasAmBBox = true;
    }

    if (type === "GeometryCollection") {
      if (ancestors.has(record)) {
        throw new Error("Circular reference detected in GeometryCollection");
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
        stack.push({
          kind: "enter",
          geom: child,
          inheritedBBox: effectiveBBox,
        });
      }
      continue;
    }

    switch (type) {
      case "Point":
        validatePosition(record.coordinates, true, state);
        leaves.push({
          geometry: record as unknown as Point,
          bbox: effectiveBBox,
        });
        break;
      case "MultiPoint":
        validatePositionArray(record.coordinates, state);
        leaves.push({
          geometry: record as unknown as MultiPoint,
          bbox: effectiveBBox,
        });
        break;
      case "LineString":
        validatePositionArray(record.coordinates, state);
        leaves.push({
          geometry: record as unknown as LineString,
          bbox: effectiveBBox,
        });
        break;
      case "MultiLineString":
        validatePositionArray2D(record.coordinates, state);
        leaves.push({
          geometry: record as unknown as MultiLineString,
          bbox: effectiveBBox,
        });
        break;
      case "Polygon":
        validatePositionArray2D(record.coordinates, state);
        leaves.push({
          geometry: record as unknown as Polygon,
          bbox: effectiveBBox,
        });
        break;
      case "MultiPolygon":
        validatePositionArray3D(record.coordinates, state);
        leaves.push({
          geometry: record as unknown as MultiPolygon,
          bbox: effectiveBBox,
        });
        break;
      default:
        throw new Error("Invalid GeoJSON geometry type");
    }
  }
}

// Validate a dense finite Position and update 2D coordinate extent.
function validatePosition(
  value: unknown,
  allowEmpty: boolean,
  state: ExtentState
): void {
  if (!Array.isArray(value)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  const len = value.length;
  if (len === 0) {
    if (allowEmpty) return;
    throw new Error("Invalid GeoJSON position: must have at least 2 elements");
  }
  if (len < 2) {
    throw new Error("Invalid GeoJSON position: must have at least 2 elements");
  }
  if (!(0 in value) || !(1 in value)) {
    throw new Error("Invalid GeoJSON coordinates: sparse array");
  }
  const x = value[0];
  const y = value[1];
  if (
    typeof x !== "number" ||
    !Number.isFinite(x) ||
    typeof y !== "number" ||
    !Number.isFinite(y)
  ) {
    throw new Error("Invalid GeoJSON coordinates: must be finite numbers");
  }
  for (let i = 2; i < len; i++) {
    if (!(i in value)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    const coord = value[i];
    if (typeof coord !== "number" || !Number.isFinite(coord)) {
      throw new Error("Invalid GeoJSON coordinates: must be finite numbers");
    }
  }
  if (x < state.minX) state.minX = x;
  if (y < state.minY) state.minY = y;
  if (x > state.maxX) state.maxX = x;
  if (y > state.maxY) state.maxY = y;
  state.count++;
}

function validatePositionArray(value: unknown, state: ExtentState): void {
  if (!Array.isArray(value)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    validatePosition(value[i], false, state);
  }
}

function validatePositionArray2D(value: unknown, state: ExtentState): void {
  if (!Array.isArray(value)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    validatePositionArray(value[i], state);
  }
}

function validatePositionArray3D(value: unknown, state: ExtentState): void {
  if (!Array.isArray(value)) {
    throw new Error("Invalid GeoJSON coordinates: expected an array");
  }
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) {
      throw new Error("Invalid GeoJSON coordinates: sparse array");
    }
    validatePositionArray2D(value[i], state);
  }
}

// Iterate all validated positions across flattened leaves in document order.
function forEachLeafPos(
  leaves: LeafEntry[],
  cb: (pos: Position) => void
): void {
  for (let i = 0; i < leaves.length; i++) {
    const geom = leaves[i].geometry;
    switch (geom.type) {
      case "Point":
        if (geom.coordinates.length >= 2) {
          cb(geom.coordinates);
        }
        break;
      case "MultiPoint":
      case "LineString": {
        const coords = geom.coordinates;
        for (let k = 0; k < coords.length; k++) {
          cb(coords[k]);
        }
        break;
      }
      case "MultiLineString":
      case "Polygon": {
        const rings = geom.coordinates;
        for (let r = 0; r < rings.length; r++) {
          const ring = rings[r];
          for (let k = 0; k < ring.length; k++) {
            cb(ring[k]);
          }
        }
        break;
      }
      case "MultiPolygon": {
        const polys = geom.coordinates;
        for (let p = 0; p < polys.length; p++) {
          const rings = polys[p];
          for (let r = 0; r < rings.length; r++) {
            const ring = rings[r];
            for (let k = 0; k < ring.length; k++) {
              cb(ring[k]);
            }
          }
        }
        break;
      }
    }
  }
}

function isSafeFloatCoord(x: number): boolean {
  const ax = Math.abs(x);
  return ax === 0 || (ax >= 1e-120 && ax <= 1e120);
}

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

function fitsAntimeridianX(x: number, minX: number, maxX: number): boolean {
  return (
    (x >= minX && cmpXVal(x, 0, maxX, 360) <= 0) ||
    (x <= maxX && cmpXVal(x, 0, minX, -360) >= 0)
  );
}

function allLeavesFitAntimeridian(
  leaves: LeafEntry[],
  minX: number,
  maxX: number
): boolean {
  let fits = true;
  for (let i = 0; i < leaves.length && fits; i++) {
    const geom = leaves[i].geometry;
    switch (geom.type) {
      case "Point":
        if (
          geom.coordinates.length >= 2 &&
          !fitsAntimeridianX(geom.coordinates[0], minX, maxX)
        ) {
          fits = false;
        }
        break;
      case "MultiPoint":
      case "LineString":
        for (let k = 0; k < geom.coordinates.length; k++) {
          if (!fitsAntimeridianX(geom.coordinates[k][0], minX, maxX)) {
            fits = false;
            break;
          }
        }
        break;
      case "MultiLineString":
      case "Polygon":
        for (let r = 0; r < geom.coordinates.length && fits; r++) {
          const ring = geom.coordinates[r];
          for (let k = 0; k < ring.length; k++) {
            if (!fitsAntimeridianX(ring[k][0], minX, maxX)) {
              fits = false;
              break;
            }
          }
        }
        break;
      case "MultiPolygon":
        for (let p = 0; p < geom.coordinates.length && fits; p++) {
          const rings = geom.coordinates[p];
          for (let r = 0; r < rings.length && fits; r++) {
            const ring = rings[r];
            for (let k = 0; k < ring.length; k++) {
              if (!fitsAntimeridianX(ring[k][0], minX, maxX)) {
                fits = false;
                break;
              }
            }
          }
        }
        break;
    }
  }
  return fits;
}

function lineFitsAntimeridian(
  line: Position[],
  minX: number,
  maxX: number
): boolean {
  for (let i = 0; i < line.length; i++) {
    if (!fitsAntimeridianX(line[i][0], minX, maxX)) {
      return false;
    }
  }
  return true;
}

function multiLineFitsAntimeridian(
  lines: Position[][],
  minX: number,
  maxX: number
): boolean {
  for (let i = 0; i < lines.length; i++) {
    if (!lineFitsAntimeridian(lines[i], minX, maxX)) {
      return false;
    }
  }
  return true;
}

function polygonFitsAntimeridian(
  geom: Polygon | MultiPolygon,
  minX: number,
  maxX: number
): boolean {
  const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
  for (let p = 0; p < polys.length; p++) {
    const rings = polys[p];
    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r];
      for (let i = 0; i < ring.length; i++) {
        if (!fitsAntimeridianX(ring[i][0], minX, maxX)) {
          return false;
        }
      }
    }
  }
  return true;
}

function resolveGlobalAmBBox(
  leaves: LeafEntry[],
  fcAmBBox: BBox2D | null
): BBox2D | null {
  if (
    fcAmBBox !== null &&
    allLeavesFitAntimeridian(leaves, fcAmBBox[0], fcAmBBox[2])
  ) {
    return fcAmBBox;
  }
  let amWest = Infinity;
  let amEast = -Infinity;
  let found = false;
  for (let i = 0; i < leaves.length; i++) {
    const b = leaves[i].bbox;
    if (b !== null && b[0] > b[2]) {
      if (b[0] < amWest) amWest = b[0];
      if (b[2] > amEast) amEast = b[2];
      found = true;
    }
  }
  if (
    found &&
    amWest > amEast &&
    allLeavesFitAntimeridian(leaves, amWest, amEast)
  ) {
    return [amWest, 0, amEast, 0];
  }
  return null;
}

// Compute the 2D center directly from finite coordinates (unwrapping when a valid AM bbox covers all inputs).
function computeCenter(
  leaves: LeafEntry[],
  state: ExtentState,
  fcAmBBox: BBox2D | null
): Feature<Point> {
  if (state.hasAmBBox) {
    const activeAm = resolveGlobalAmBBox(leaves, fcAmBBox);
    if (activeAm !== null) {
      let uMinX = Infinity;
      let uMaxX = -Infinity;
      const amEast = activeAm[2];
      forEachLeafPos(leaves, (pos) => {
        const x = pos[0];
        const ux = x <= amEast ? x + 360 : x;
        if (ux < uMinX) uMinX = ux;
        if (ux > uMaxX) uMaxX = ux;
      });
      const uMidX = midpoint(uMinX, uMaxX);
      const midX = uMidX > 180 ? uMidX - 360 : uMidX;
      return point([midX, midpoint(state.minY, state.maxY)]);
    }
  }
  return point([
    midpoint(state.minX, state.maxX),
    midpoint(state.minY, state.maxY),
  ]);
}

function orient2dBigSign(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): -1 | 0 | 1 {
  const [axm, axe] = floatToDyadic(ax);
  const [bxm, bxe] = floatToDyadic(bx);
  const [cxm, cxe] = floatToDyadic(cx);
  let minEx = Infinity;
  if (axm !== 0n && axe < minEx) minEx = axe;
  if (bxm !== 0n && bxe < minEx) minEx = bxe;
  if (cxm !== 0n && cxe < minEx) minEx = cxe;
  if (minEx === Infinity) return 0;
  const aix = scaleDyadic(axm, axe, minEx);
  const bix = scaleDyadic(bxm, bxe, minEx);
  const cix = scaleDyadic(cxm, cxe, minEx);

  const [aym, aye] = floatToDyadic(ay);
  const [bym, bye] = floatToDyadic(by);
  const [cym, cye] = floatToDyadic(cy);
  let minEy = Infinity;
  if (aym !== 0n && aye < minEy) minEy = aye;
  if (bym !== 0n && bye < minEy) minEy = bye;
  if (cym !== 0n && cye < minEy) minEy = cye;
  if (minEy === Infinity) return 0;
  const aiy = scaleDyadic(aym, aye, minEy);
  const biy = scaleDyadic(bym, bye, minEy);
  const ciy = scaleDyadic(cym, cye, minEy);

  const det = (bix - aix) * (ciy - aiy) - (biy - aiy) * (cix - aix);
  return det > 0n ? 1 : det < 0n ? -1 : 0;
}

// Exact 2D orientation sign via error-bounded float64 filter with dyadic BigInt fallback.
function orient2dSign(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): -1 | 0 | 1 {
  if (
    isSafeFloatCoord(ax) &&
    isSafeFloatCoord(ay) &&
    isSafeFloatCoord(bx) &&
    isSafeFloatCoord(by) &&
    isSafeFloatCoord(cx) &&
    isSafeFloatCoord(cy)
  ) {
    const ux = bx - ax;
    const uy = by - ay;
    const vx = cx - ax;
    const vy = cy - ay;
    const det = ux * vy - uy * vx;
    const mux = Math.abs(ax) + Math.abs(bx);
    const muy = Math.abs(ay) + Math.abs(by);
    const mvx = Math.abs(ax) + Math.abs(cx);
    const mvy = Math.abs(ay) + Math.abs(cy);
    const errBound = 16 * Number.EPSILON * (mux * mvy + muy * mvx);
    if (Math.abs(det) > errBound) {
      return det > 0 ? 1 : -1;
    }
  }
  return orient2dBigSign(ax, ay, bx, by, cx, cy);
}

// Exact closed 2D segment inclusion check (zero overflow, zero false positives/negatives).
function pointOnSegment(
  x: number,
  y: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): boolean {
  const minX = x1 <= x2 ? x1 : x2;
  const maxX = x1 >= x2 ? x1 : x2;
  if (x < minX || x > maxX) return false;
  const minY = y1 <= y2 ? y1 : y2;
  const maxY = y1 >= y2 ? y1 : y2;
  if (y < minY || y > maxY) return false;
  if (x1 === x2 || y1 === y2) return true;
  if ((x === x1 && y === y1) || (x === x2 && y === y2)) return true;
  return orient2dSign(x1, y1, x2, y2, x, y) === 0;
}

function pointOnLineCoords(x: number, y: number, line: Position[]): boolean {
  const len = line.length;
  if (len === 0) return false;
  if (len === 1) {
    return x === line[0][0] && y === line[0][1];
  }
  for (let k = 0; k < len - 1; k++) {
    if (
      pointOnSegment(
        x,
        y,
        line[k][0],
        line[k][1],
        line[k + 1][0],
        line[k + 1][1]
      )
    ) {
      return true;
    }
  }
  return false;
}

function orient2dBigSignShifted(
  ax: number,
  asx: number,
  ay: number,
  bx: number,
  bsx: number,
  by: number,
  cx: number,
  csx: number,
  cy: number
): -1 | 0 | 1 {
  const [axm, axe] = toDyadicShifted(ax, asx);
  const [bxm, bxe] = toDyadicShifted(bx, bsx);
  const [cxm, cxe] = toDyadicShifted(cx, csx);
  let minEx = Infinity;
  if (axm !== 0n && axe < minEx) minEx = axe;
  if (bxm !== 0n && bxe < minEx) minEx = bxe;
  if (cxm !== 0n && cxe < minEx) minEx = cxe;
  if (minEx === Infinity) return 0;
  const aix = scaleDyadic(axm, axe, minEx);
  const bix = scaleDyadic(bxm, bxe, minEx);
  const cix = scaleDyadic(cxm, cxe, minEx);

  const [aym, aye] = floatToDyadic(ay);
  const [bym, bye] = floatToDyadic(by);
  const [cym, cye] = floatToDyadic(cy);
  let minEy = Infinity;
  if (aym !== 0n && aye < minEy) minEy = aye;
  if (bym !== 0n && bye < minEy) minEy = bye;
  if (cym !== 0n && cye < minEy) minEy = cye;
  if (minEy === Infinity) return 0;
  const aiy = scaleDyadic(aym, aye, minEy);
  const biy = scaleDyadic(bym, bye, minEy);
  const ciy = scaleDyadic(cym, cye, minEy);

  const det = (bix - aix) * (ciy - aiy) - (biy - aiy) * (cix - aix);
  return det > 0n ? 1 : det < 0n ? -1 : 0;
}

// Exact shifted-longitude 2D orientation sign for antimeridian segment inclusion.
function orient2dSignShifted(
  ax: number,
  asx: number,
  ay: number,
  bx: number,
  bsx: number,
  by: number,
  cx: number,
  csx: number,
  cy: number
): -1 | 0 | 1 {
  if (asx === bsx && asx === csx) {
    return orient2dSign(ax, ay, bx, by, cx, cy);
  }
  if (
    isSafeFloatCoord(ax) &&
    isSafeFloatCoord(ay) &&
    isSafeFloatCoord(bx) &&
    isSafeFloatCoord(by) &&
    isSafeFloatCoord(cx) &&
    isSafeFloatCoord(cy)
  ) {
    const dsb = bsx - asx;
    const dsc = csx - asx;
    const ux = bx - ax + dsb;
    const uy = by - ay;
    const vx = cx - ax + dsc;
    const vy = cy - ay;
    const det = ux * vy - uy * vx;
    const mux = Math.abs(ax) + Math.abs(bx) + Math.abs(dsb);
    const muy = Math.abs(ay) + Math.abs(by);
    const mvx = Math.abs(ax) + Math.abs(cx) + Math.abs(dsc);
    const mvy = Math.abs(ay) + Math.abs(cy);
    const errBound = 16 * Number.EPSILON * (mux * mvy + muy * mvx);
    if (Math.abs(det) > errBound) {
      return det > 0 ? 1 : -1;
    }
  }
  return orient2dBigSignShifted(ax, asx, ay, bx, bsx, by, cx, csx, cy);
}

// Exact closed 2D segment inclusion check in unwrapped antimeridian coordinates.
function pointOnSegmentAm(
  x: number,
  y: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  maxX: number
): boolean {
  const minY = y1 <= y2 ? y1 : y2;
  const maxY = y1 >= y2 ? y1 : y2;
  if (y < minY || y > maxY) return false;

  const sx = x <= maxX ? 360 : 0;
  const sx1 = x1 <= maxX ? 360 : 0;
  const sx2 = x2 <= maxX ? 360 : 0;

  const cmp12 = cmpXVal(x1, sx1, x2, sx2);
  let loX: number;
  let loSx: number;
  let hiX: number;
  let hiSx: number;
  if (cmp12 <= 0) {
    loX = x1;
    loSx = sx1;
    hiX = x2;
    hiSx = sx2;
  } else {
    loX = x2;
    loSx = sx2;
    hiX = x1;
    hiSx = sx1;
  }
  if (cmpXVal(x, sx, loX, loSx) < 0 || cmpXVal(x, sx, hiX, hiSx) > 0) {
    return false;
  }
  if (cmp12 === 0 || y1 === y2) return true;
  if (
    (cmpXVal(x, sx, x1, sx1) === 0 && y === y1) ||
    (cmpXVal(x, sx, x2, sx2) === 0 && y === y2)
  ) {
    return true;
  }
  return orient2dSignShifted(x1, sx1, y1, x2, sx2, y2, x, sx, y) === 0;
}

function pointOnLineCoordsAm(
  x: number,
  y: number,
  line: Position[],
  maxX: number
): boolean {
  const len = line.length;
  if (len === 0) return false;
  if (len === 1) {
    return x === line[0][0] && y === line[0][1];
  }
  for (let k = 0; k < len - 1; k++) {
    if (
      pointOnSegmentAm(
        x,
        y,
        line[k][0],
        line[k][1],
        line[k + 1][0],
        line[k + 1][1],
        maxX
      )
    ) {
      return true;
    }
  }
  return false;
}

function preparePolygonRings(rings: Position[][]): Position[][] | null {
  if (rings.length === 0) {
    return null;
  }
  const outer = rings[0];
  if (outer.length >= 3) {
    const first = outer[0];
    const last = outer[outer.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      throw new Error("First and last coordinates in a ring must be the same");
    }
  }
  const validOuter = outer.length >= 4;
  let filtered: Position[][] | null = null;
  for (let h = 1; h < rings.length; h++) {
    const hole = rings[h];
    if (hole.length >= 3) {
      const first = hole[0];
      const last = hole[hole.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        throw new Error(
          "First and last coordinates in a ring must be the same"
        );
      }
    }
    if (validOuter) {
      if (hole.length >= 4) {
        if (filtered !== null) {
          filtered.push(hole);
        }
      } else if (filtered === null) {
        filtered = rings.slice(0, h);
      }
    }
  }
  if (!validOuter) {
    return null;
  }
  return filtered ?? rings;
}

// Exact ray-casting point-in-ring test: 1 = interior, 0 = boundary, -1 = exterior.
function classifyPointInRingExact(
  px: number,
  py: number,
  ring: Position[]
): -1 | 0 | 1 {
  let inside = false;
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const ax = a[0];
    const ay = a[1];
    const bx = b[0];
    const by = b[1];
    const straddle = ay > py !== by > py;
    const inY = ay <= by ? py >= ay && py <= by : py >= by && py <= ay;
    if (!straddle && !inY) continue;
    const minX = ax <= bx ? ax : bx;
    const maxX = ax >= bx ? ax : bx;
    if (px > maxX) continue;
    if (straddle && px < minX) {
      inside = !inside;
      continue;
    }
    const inBox = inY && px >= minX;
    if (!straddle && !inBox) continue;
    const o = orient2dSign(ax, ay, bx, by, px, py);
    if (inBox && o === 0) return 0;
    if (straddle && (ay < by ? o > 0 : o < 0)) {
      inside = !inside;
    }
  }
  return inside ? 1 : -1;
}

function classifyPointInPolygonExact(
  px: number,
  py: number,
  rings: Position[][]
): -1 | 0 | 1 {
  const outer = classifyPointInRingExact(px, py, rings[0]);
  if (outer <= 0) return outer;
  let onHoleBoundary = false;
  for (let h = 1; h < rings.length; h++) {
    const holeLoc = classifyPointInRingExact(px, py, rings[h]);
    if (holeLoc > 0) return -1;
    if (holeLoc === 0) onHoleBoundary = true;
  }
  return onHoleBoundary ? 0 : 1;
}

function pointInPolygonExact(
  px: number,
  py: number,
  geom: Polygon | MultiPolygon
): boolean {
  const rawPolys =
    geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
  const prepared: Position[][][] = [];
  for (let i = 0; i < rawPolys.length; i++) {
    const rings = preparePolygonRings(rawPolys[i]);
    if (rings !== null) {
      prepared.push(rings);
    }
  }
  for (let i = 0; i < prepared.length; i++) {
    if (classifyPointInPolygonExact(px, py, prepared[i]) >= 0) {
      return true;
    }
  }
  return false;
}

function isPointOnLeaf(
  cent: Feature<Point>,
  x: number,
  y: number,
  leaf: LeafEntry
): boolean {
  const geom = leaf.geometry;
  switch (geom.type) {
    case "Point":
      return (
        geom.coordinates.length >= 2 &&
        x === geom.coordinates[0] &&
        y === geom.coordinates[1]
      );
    case "MultiPoint": {
      const coords = geom.coordinates;
      for (let k = 0; k < coords.length; k++) {
        if (x === coords[k][0] && y === coords[k][1]) {
          return true;
        }
      }
      return false;
    }
    case "LineString": {
      const b = leaf.bbox;
      if (
        b !== null &&
        b[0] > b[2] &&
        lineFitsAntimeridian(geom.coordinates, b[0], b[2])
      ) {
        return (
          fitsAntimeridianX(x, b[0], b[2]) &&
          pointOnLineCoordsAm(x, y, geom.coordinates, b[2])
        );
      }
      return pointOnLineCoords(x, y, geom.coordinates);
    }
    case "MultiLineString": {
      const lines = geom.coordinates;
      const b = leaf.bbox;
      if (
        b !== null &&
        b[0] > b[2] &&
        multiLineFitsAntimeridian(lines, b[0], b[2])
      ) {
        if (!fitsAntimeridianX(x, b[0], b[2])) {
          return false;
        }
        for (let j = 0; j < lines.length; j++) {
          if (pointOnLineCoordsAm(x, y, lines[j], b[2])) {
            return true;
          }
        }
        return false;
      }
      for (let j = 0; j < lines.length; j++) {
        if (pointOnLineCoords(x, y, lines[j])) {
          return true;
        }
      }
      return false;
    }
    case "Polygon":
    case "MultiPolygon": {
      const b = leaf.bbox;
      if (
        b !== null &&
        b[0] > b[2] &&
        polygonFitsAntimeridian(geom, b[0], b[2])
      ) {
        const amFeature: Feature<Polygon | MultiPolygon> = {
          type: "Feature",
          properties: {},
          geometry: geom,
          bbox: b as BBox,
        };
        return booleanPointInPolygon(cent, amFeature);
      }
      return pointInPolygonExact(x, y, geom);
    }
  }
}

// Collect all leaf vertices into a Point FeatureCollection in O(N) time and document order.
function collectVertexFeatures(leaves: LeafEntry[], count: number) {
  const features = new Array<Feature<Point>>(count);
  let idx = 0;
  forEachLeafPos(leaves, (pos) => {
    features[idx++] = point(pos);
  });
  return featureCollection(features);
}

export { pointOnFeature };
export default pointOnFeature;
