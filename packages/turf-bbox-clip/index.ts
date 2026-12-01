import {
  BBox,
  Feature,
  LineString,
  MultiLineString,
  MultiPolygon,
  GeoJsonProperties,
  Polygon,
  Position,
} from "geojson";

import {
  lineString,
  multiLineString,
  multiPolygon,
  polygon,
} from "@turf/helpers";
import { getGeom } from "@turf/invariant";
import {
  BBox2D,
  lineclip,
  normalizeBBox,
  polygonclip,
} from "./lib/lineclip.js";

const INVALID_COORDS =
  "coordinates must contain arrays of at least two finite numbers";

const SAFE_COORD_MAX = 1e120;
const SAFE_SPAN_MIN = 1e-120;
const SAFE_ERR_SCALE_MIN = 1e-240;
const SAFE_ERR_SCALE_MAX = 1e290;

const floatBuf = new ArrayBuffer(8);
const floatView = new DataView(floatBuf);

type ExactDyadic = {
  num: bigint;
  exp: number;
};

type RingArea2 = {
  ring: Position[];
  pts: Position[];
  safe: boolean;
  absFloat: number;
  errFloat: number;
  exact: ExactDyadic | null;
};

/**
 * Takes a {@link Feature} and a bbox and clips the feature to the bbox using
 * [lineclip](https://github.com/mapbox/lineclip).
 * May result in degenerate edges when clipping Polygons.
 *
 * @function
 * @param {Feature<LineString|MultiLineString|Polygon|MultiPolygon>} feature feature to clip to the bbox
 * @param {BBox} bbox extent in [minX, minY, maxX, maxY] order
 * @returns {Feature<LineString|MultiLineString|Polygon|MultiPolygon>} clipped Feature
 * @example
 * var bbox = [0, 0, 10, 10];
 * var poly = turf.polygon([[[2, 2], [8, 4], [12, 8], [3, 7], [2, 2]]]);
 *
 * var clipped = turf.bboxClip(poly, bbox);
 *
 * //addToMap
 * var addToMap = [bbox, poly, clipped]
 */
function bboxClip<
  G extends Polygon | MultiPolygon | LineString | MultiLineString,
  P extends GeoJsonProperties = GeoJsonProperties,
>(feature: Feature<G, P> | G, bbox: BBox) {
  if (!isObject(feature)) {
    throw new Error("feature must be a GeoJSON Feature or Geometry object");
  }
  const geom = getGeom(feature);
  if (!isObject(geom) || typeof geom.type !== "string") {
    throw new Error("feature must contain a valid Geometry object");
  }
  const type = geom.type;
  if (
    type !== "LineString" &&
    type !== "MultiLineString" &&
    type !== "Polygon" &&
    type !== "MultiPolygon"
  ) {
    throw new Error("geometry " + type + " not supported");
  }

  const normalizedBBox = normalizeBBox(bbox);
  const properties =
    feature.type === "Feature" ? cloneProperties(feature.properties) : {};

  switch (type) {
    case "LineString": {
      const line = validateLineCoords(geom.coordinates);
      const lines = lineclip(line, normalizedBBox);
      if (lines.length === 1) {
        return lineString(lines[0], properties);
      }
      return multiLineString(lines, properties);
    }
    case "MultiLineString": {
      const inputLines = validateMultiLineCoords(geom.coordinates);
      const lines: Position[][] = [];
      for (const line of inputLines) {
        lineclip(line, normalizedBBox, lines);
      }
      if (lines.length === 1) {
        return lineString(lines[0], properties);
      }
      return multiLineString(lines, properties);
    }
    case "Polygon": {
      const rings = validatePolygonCoords(geom.coordinates);
      return polygon(clipPolygon(rings, normalizedBBox), properties);
    }
    case "MultiPolygon": {
      const polys = validateMultiPolygonCoords(geom.coordinates);
      const clippedPolys: Position[][][] = [];
      for (const poly of polys) {
        const clipped = clipPolygon(poly, normalizedBBox);
        if (clipped.length > 0) {
          clippedPolys.push(clipped);
        }
      }
      return multiPolygon(clippedPolys, properties);
    }
  }
}

function isObject(val: unknown): val is object {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function cloneProperties<P extends GeoJsonProperties>(properties: P): P {
  if (isObject(properties)) {
    return { ...properties };
  }
  return properties;
}

function clonePosition(pos: Position): Position {
  return pos.length === 2 ? [pos[0], pos[1]] : pos.slice();
}

function validatePosition(pos: unknown): Position {
  if (!Array.isArray(pos) || pos.length < 2) {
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
  for (let i = 0; i < len; i++) {
    const v = pos[i];
    if (!(i in pos) || typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error(INVALID_COORDS);
    }
  }
  return pos as Position;
}

function validateLineCoords(coords: unknown): Position[] {
  if (!Array.isArray(coords) || coords.length < 2) {
    throw new Error("LineString coordinates must contain at least 2 positions");
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error(INVALID_COORDS);
    }
    validatePosition(coords[i]);
  }
  return coords as Position[];
}

function validateMultiLineCoords(coords: unknown): Position[][] {
  if (!Array.isArray(coords)) {
    throw new Error(INVALID_COORDS);
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error(INVALID_COORDS);
    }
    validateLineCoords(coords[i]);
  }
  return coords as Position[][];
}

function positionsEqual(a: Position, b: Position): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function validateRingCoords(ring: unknown): Position[] {
  if (!Array.isArray(ring) || ring.length < 4) {
    throw new Error(
      "Each LinearRing of a Polygon must have 4 or more Positions."
    );
  }
  for (let i = 0; i < ring.length; i++) {
    if (!(i in ring)) {
      throw new Error(INVALID_COORDS);
    }
    validatePosition(ring[i]);
  }
  const positions = ring as Position[];
  if (!positionsEqual(positions[0], positions[positions.length - 1])) {
    throw new Error("First and last Position are not equivalent.");
  }
  return positions;
}

function validatePolygonCoords(coords: unknown): Position[][] {
  if (!Array.isArray(coords)) {
    throw new Error(INVALID_COORDS);
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error(INVALID_COORDS);
    }
    validateRingCoords(coords[i]);
  }
  return coords as Position[][];
}

function validateMultiPolygonCoords(coords: unknown): Position[][][] {
  if (!Array.isArray(coords)) {
    throw new Error(INVALID_COORDS);
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error(INVALID_COORDS);
    }
    validatePolygonCoords(coords[i]);
  }
  return coords as Position[][][];
}

function floatToDyadic(x: number): { mant: bigint; exp: number } {
  if (x === 0) {
    return { mant: 0n, exp: 0 };
  }
  floatView.setFloat64(0, x, false);
  const bits = floatView.getBigUint64(0, false);
  const sign = bits >> 63n !== 0n;
  const rawExp = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & 0xfffffffffffffn;
  const mant = rawExp === 0 ? frac : (1n << 52n) | frac;
  const exp = rawExp === 0 ? -1074 : rawExp - 1075;
  return { mant: sign ? -mant : mant, exp };
}

function exactRingArea2(pts: Position[]): ExactDyadic {
  const n = pts.length;
  if (n < 3) {
    return { num: 0n, exp: 0 };
  }
  const dxMant: bigint[] = new Array(n);
  const dxExp: number[] = new Array(n);
  const dyMant: bigint[] = new Array(n);
  const dyExp: number[] = new Array(n);
  let minExpX = Infinity;
  let minExpY = Infinity;

  for (let i = 0; i < n; i++) {
    const px = floatToDyadic(pts[i][0]);
    const py = floatToDyadic(pts[i][1]);
    dxMant[i] = px.mant;
    dxExp[i] = px.exp;
    dyMant[i] = py.mant;
    dyExp[i] = py.exp;
    if (px.mant !== 0n && px.exp < minExpX) minExpX = px.exp;
    if (py.mant !== 0n && py.exp < minExpY) minExpY = py.exp;
  }

  if (!Number.isFinite(minExpX) || !Number.isFinite(minExpY)) {
    return { num: 0n, exp: 0 };
  }

  const xs: bigint[] = new Array(n);
  const ys: bigint[] = new Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = dxMant[i] === 0n ? 0n : dxMant[i] << BigInt(dxExp[i] - minExpX);
    ys[i] = dyMant[i] === 0n ? 0n : dyMant[i] << BigInt(dyExp[i] - minExpY);
  }

  const x0 = xs[0];
  const y0 = ys[0];
  let sum = 0n;
  for (let i = 1; i < n - 1; i++) {
    const ax = xs[i] - x0;
    const ay = ys[i] - y0;
    const bx = xs[i + 1] - x0;
    const by = ys[i + 1] - y0;
    sum += ax * by - bx * ay;
  }

  if (sum === 0n) {
    return { num: 0n, exp: 0 };
  }
  return { num: sum < 0n ? -sum : sum, exp: minExpX + minExpY };
}

function addExactDyadic(a: ExactDyadic, b: ExactDyadic): ExactDyadic {
  if (a.num === 0n) return b;
  if (b.num === 0n) return a;
  if (a.exp === b.exp) {
    return { num: a.num + b.num, exp: a.exp };
  }
  if (a.exp > b.exp) {
    return { num: (a.num << BigInt(a.exp - b.exp)) + b.num, exp: b.exp };
  }
  return { num: a.num + (b.num << BigInt(b.exp - a.exp)), exp: a.exp };
}

function compareExactDyadic(a: ExactDyadic, b: ExactDyadic): number {
  if (a.num === 0n && b.num === 0n) return 0;
  if (a.num === 0n) return -1;
  if (b.num === 0n) return 1;
  let lhs = a.num;
  let rhs = b.num;
  if (a.exp > b.exp) {
    lhs <<= BigInt(a.exp - b.exp);
  } else if (b.exp > a.exp) {
    rhs <<= BigInt(b.exp - a.exp);
  }
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

function getExactArea2(area: RingArea2): ExactDyadic {
  if (area.exact === null) {
    area.exact = exactRingArea2(area.pts);
  }
  return area.exact;
}

function simplifyRingForArea(ring: Position[]): Position[] {
  if (ring.length < 4) {
    return [];
  }
  const end =
    ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1]
      ? ring.length - 1
      : ring.length;
  let pts: Position[] = ring.slice(0, end);

  let changed = true;
  while (changed && pts.length >= 3) {
    const dedup: Position[] = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (
        dedup.length === 0 ||
        dedup[dedup.length - 1][0] !== p[0] ||
        dedup[dedup.length - 1][1] !== p[1]
      ) {
        dedup.push(p);
      }
    }
    while (
      dedup.length > 1 &&
      dedup[0][0] === dedup[dedup.length - 1][0] &&
      dedup[0][1] === dedup[dedup.length - 1][1]
    ) {
      dedup.pop();
    }
    if (dedup.length < 3) {
      return [];
    }

    const filtered: Position[] = [];
    const n = dedup.length;
    for (let i = 0; i < n; i++) {
      const prev = dedup[(i + n - 1) % n];
      const curr = dedup[i];
      const next = dedup[(i + 1) % n];
      if (
        (prev[0] === curr[0] && curr[0] === next[0]) ||
        (prev[1] === curr[1] && curr[1] === next[1])
      ) {
        continue;
      }
      filtered.push(curr);
    }
    changed = filtered.length < pts.length;
    pts = filtered;
  }

  return pts.length >= 3 ? pts : [];
}

function computeRingArea2(ring: Position[]): RingArea2 | null {
  const pts = simplifyRingForArea(ring);
  const n = pts.length;
  if (n < 3) {
    return null;
  }

  let minX = pts[0][0];
  let maxX = minX;
  let minY = pts[0][1];
  let maxY = minY;
  for (let i = 1; i < n; i++) {
    const x = pts[i][0];
    const y = pts[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const absMax = Math.max(
    Math.abs(minX),
    Math.abs(maxX),
    Math.abs(minY),
    Math.abs(maxY)
  );
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const inSafeRange =
    absMax <= SAFE_COORD_MAX &&
    spanX >= SAFE_SPAN_MIN &&
    spanY >= SAFE_SPAN_MIN &&
    Number.isFinite(spanX) &&
    Number.isFinite(spanY);

  if (!inSafeRange) {
    return {
      ring,
      pts,
      safe: false,
      absFloat: 0,
      errFloat: 0,
      exact: null,
    };
  }

  let sum = 0;
  let errScale = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[i + 1 === n ? 0 : i + 1];
    const ax = a[0] - minX;
    const ay = a[1] - minY;
    const bx = b[0] - minX;
    const by = b[1] - minY;
    const p1 = ax * by;
    const p2 = bx * ay;
    sum += p1 - p2;
    errScale += p1 + p2;
  }

  const errFactor = (4 * n + 16) * Number.EPSILON;
  const safe =
    errFactor < 0.01 &&
    Number.isFinite(sum) &&
    Number.isFinite(errScale) &&
    errScale >= SAFE_ERR_SCALE_MIN &&
    errScale <= SAFE_ERR_SCALE_MAX;
  const absFloat = Math.abs(sum);
  const errFloat = safe ? errFactor * errScale : 0;

  return {
    ring,
    pts,
    safe,
    absFloat,
    errFloat,
    exact: null,
  };
}

function isRingAreaNonZero(area: RingArea2): boolean {
  if (area.safe && area.absFloat > area.errFloat) {
    return true;
  }
  return getExactArea2(area).num > 0n;
}

function finalizeRing(clipped: Position[]): RingArea2 | null {
  if (clipped.length < 3) {
    return null;
  }
  const first = clipped[0];
  const last = clipped[clipped.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) {
    clipped[clipped.length - 1] = clonePosition(first);
  } else {
    clipped.push(clonePosition(first));
  }
  if (clipped.length < 4) {
    return null;
  }
  const area = computeRingArea2(clipped);
  if (!area || !isRingAreaNonZero(area)) {
    return null;
  }
  return area;
}

function clipPolygon(rings: Position[][], bbox: BBox2D): Position[][] {
  if (rings.length === 0) {
    return [];
  }
  const outerArea = finalizeRing(polygonclip(rings[0], bbox));
  if (!outerArea) {
    return [];
  }
  const outRings: Position[][] = [outerArea.ring];
  const holeAreas: RingArea2[] = [];
  let allSafe = outerArea.safe;
  let totalHoleFloat = 0;
  let totalHoleErr = 0;
  let totalHoleExact: ExactDyadic = { num: 0n, exp: 0 };
  let exactSumCount = 0;

  for (let i = 1; i < rings.length; i++) {
    const holeArea = finalizeRing(polygonclip(rings[i], bbox));
    if (!holeArea) {
      continue;
    }
    holeAreas.push(holeArea);
    if (!holeArea.safe) {
      allSafe = false;
    }

    if (allSafe) {
      const nextTotal = totalHoleFloat + holeArea.absFloat;
      const nextErr =
        totalHoleErr + holeArea.errFloat + 4 * Number.EPSILON * nextTotal;
      if (Number.isFinite(nextTotal) && Number.isFinite(nextErr)) {
        totalHoleFloat = nextTotal;
        totalHoleErr = nextErr;
        if (
          totalHoleFloat + totalHoleErr <
          outerArea.absFloat - outerArea.errFloat
        ) {
          outRings.push(holeArea.ring);
          continue;
        }
        if (
          totalHoleFloat - totalHoleErr >
          outerArea.absFloat + outerArea.errFloat
        ) {
          return [];
        }
      } else {
        allSafe = false;
      }
    }

    while (exactSumCount < holeAreas.length) {
      totalHoleExact = addExactDyadic(
        totalHoleExact,
        getExactArea2(holeAreas[exactSumCount])
      );
      exactSumCount++;
    }
    if (compareExactDyadic(totalHoleExact, getExactArea2(outerArea)) >= 0) {
      return [];
    }
    outRings.push(holeArea.ring);
  }
  return outRings;
}

export { bboxClip };
export default bboxClip;
