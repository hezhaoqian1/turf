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

function signedRingArea2(ring: Position[]): number {
  if (ring.length < 4) {
    return 0;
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
      return 0;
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

  if (pts.length < 3) {
    return 0;
  }

  let minX = pts[0][0];
  let minY = pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (pts[i][0] < minX) minX = pts[i][0];
    if (pts[i][1] < minY) minY = pts[i][1];
  }

  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const ax = a[0] - minX;
    const ay = a[1] - minY;
    const bx = b[0] - minX;
    const by = b[1] - minY;
    sum += ax * by - bx * ay;
  }
  return sum;
}

function finalizeRing(clipped: Position[]): Position[] | null {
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
  if (Math.abs(signedRingArea2(clipped)) === 0) {
    return null;
  }
  return clipped;
}

function clipPolygon(rings: Position[][], bbox: BBox2D): Position[][] {
  if (rings.length === 0) {
    return [];
  }
  const outer = finalizeRing(polygonclip(rings[0], bbox));
  if (!outer) {
    return [];
  }
  const outerArea2 = Math.abs(signedRingArea2(outer));
  const outRings: Position[][] = [outer];
  let totalHoleArea2 = 0;

  for (let i = 1; i < rings.length; i++) {
    const hole = finalizeRing(polygonclip(rings[i], bbox));
    if (!hole) {
      continue;
    }
    const holeArea2 = Math.abs(signedRingArea2(hole));
    if (holeArea2 >= outerArea2) {
      return [];
    }
    totalHoleArea2 += holeArea2;
    if (totalHoleArea2 >= outerArea2) {
      return [];
    }
    outRings.push(hole);
  }
  return outRings;
}

export { bboxClip };
export default bboxClip;
