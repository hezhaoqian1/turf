import { center } from "@turf/center";
// @ts-expect-error We're hopefully dropping @turf/jsts entirely soon, so lets just go without types for now
import jsts from "@turf/jsts";
import { featureEach } from "@turf/meta";
import { geoAzimuthalEquidistant, GeoProjection } from "d3-geo";
import {
  feature,
  featureCollection,
  radiansToLength,
  lengthToRadians,
  earthRadius,
  factors,
  Units,
} from "@turf/helpers";
import {
  Feature,
  FeatureCollection,
  Geometry,
  GeometryCollection,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";

const { BufferOp, GeoJSONReader, GeoJSONWriter } = jsts;

// Cap quadrant segments (100,000 = 400,000 vertices/circle, beyond JSTS vertex snapping limits)
const MAX_STEPS = 100000;

// Cap buffer distance at 1e12 m (25,000x Earth circumference) to prevent JSTS float absorption/overflow crashes
const MAX_BUFFER_DISTANCE_METERS = 1e12;

// Cap positive buffer radius below quarter Earth circumference (~10,007.557 km);
// radii >= pi * R / 2 exceed a hemisphere and invert winding around the antipode in planar lon/lat
const MAX_BUFFER_RADIUS_METERS = (Math.PI * earthRadius) / 2;

const HALF_PI = Math.PI / 2;
const TWO_PI = 2 * Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const DENSIFY_STEPS_DEG: readonly number[] = [1.0, 0.25];
const MAX_DENSIFIED_VERTICES = 20000;
const MAX_BISECT_ROUNDS = 20;

type CoordTree = Position | CoordTree[];
type BBox2D = [number, number, number, number]; // [minX, minY, maxX, maxY]

interface Seg2D {
  ringId: number;
  segIdx: number;
  origEdge: number;
  ringSegs: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  dx: number;
  dy: number;
  len: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

// Recursively verifies every coordinate array is non-empty and all position dimensions are finite numbers
function hasValidCoordinates(coords: unknown): boolean {
  if (!Array.isArray(coords) || coords.length === 0 || !(0 in coords)) {
    return false;
  }
  if (typeof coords[0] === "number") {
    if (coords.length < 2) return false;
    for (let i = 0; i < coords.length; i++) {
      if (
        !(i in coords) ||
        typeof coords[i] !== "number" ||
        !Number.isFinite(coords[i])
      ) {
        return false;
      }
    }
    return true;
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords) || !hasValidCoordinates(coords[i])) return false;
  }
  return true;
}

// Validates a Polygon/MultiPolygon LinearRing has >= 4 positions and matching start/end XY coordinates
function validateLinearRing(ring: unknown): void {
  if (!Array.isArray(ring) || ring.length < 4) {
    throw new Error(
      "Each LinearRing of a Polygon must have 4 or more Positions."
    );
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (
    !Array.isArray(first) ||
    !Array.isArray(last) ||
    typeof first[0] !== "number" ||
    typeof last[0] !== "number" ||
    first[0] !== last[0] ||
    first[1] !== last[1]
  ) {
    throw new Error("First and last Position are not equivalent.");
  }
}

// Validates Polygon/MultiPolygon ring structure and LineString/MultiLineString minimum vertex counts
function validateGeometryStructure(geometry: Geometry): void {
  if (geometry.type === "Polygon") {
    for (const ring of geometry.coordinates) validateLinearRing(ring);
  } else if (geometry.type === "MultiPolygon") {
    for (const poly of geometry.coordinates) {
      if (!Array.isArray(poly)) {
        throw new Error(
          "Each LinearRing of a Polygon must have 4 or more Positions."
        );
      }
      for (const ring of poly) validateLinearRing(ring);
    }
  } else if (geometry.type === "LineString") {
    if (
      geometry.coordinates.length < 2 ||
      !Array.isArray(geometry.coordinates[0])
    ) {
      throw new Error("coordinates must be an array of two or more positions");
    }
  } else if (geometry.type === "MultiLineString") {
    for (const line of geometry.coordinates) {
      if (!Array.isArray(line) || line.length < 2 || !Array.isArray(line[0])) {
        throw new Error(
          "coordinates must be an array of two or more positions"
        );
      }
    }
  }
}

// Recursively verifies every projected coordinate lies strictly inside the AEQD open disk (< pi * earthRadius)
function isWithinAzimuthalDisk(
  coords: unknown,
  tx: number,
  ty: number
): boolean {
  if (!Array.isArray(coords) || coords.length === 0) return false;
  if (typeof coords[0] === "number") {
    return (
      coords.length >= 2 &&
      Number.isFinite(coords[0]) &&
      typeof coords[1] === "number" &&
      Number.isFinite(coords[1]) &&
      Math.hypot(
        (coords[0] - tx) / earthRadius,
        (ty - coords[1]) / earthRadius
      ) < Math.PI
    );
  }
  for (let i = 0; i < coords.length; i++) {
    if (!isWithinAzimuthalDisk(coords[i], tx, ty)) return false;
  }
  return true;
}

// Computes maximum AEQD angular radius (in radians) over all vertices of a projected ring
function maxRingRho(projRing: Position[], tx: number, ty: number): number {
  let maxRho = 0;
  for (const pt of projRing) {
    const rho = Math.hypot(
      (pt[0] - tx) / earthRadius,
      (ty - pt[1]) / earthRadius
    );
    if (rho > maxRho) maxRho = rho;
  }
  return maxRho;
}

// Estimates spherical solid angle (steradians) of a projected AEQD ring via 3-point Simpson integration
function aeqdSolidAngle(ring: Position[], tx: number, ty: number): number {
  const weight = (rx: number, ry: number): number => {
    const r2 = rx * rx + ry * ry;
    return r2 < 1e-8 ? 0.5 : (1 - Math.cos(Math.sqrt(r2))) / r2;
  };
  let total = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const x1 = (ring[i][0] - tx) / earthRadius;
    const y1 = (ty - ring[i][1]) / earthRadius;
    const x2 = (ring[i + 1][0] - tx) / earthRadius;
    const y2 = (ty - ring[i + 1][1]) / earthRadius;
    const w =
      (weight(x1, y1) +
        4 * weight(0.5 * (x1 + x2), 0.5 * (y1 + y2)) +
        weight(x2, y2)) /
      6;
    total += (x1 * y2 - y1 * x2) * w;
  }
  return Math.abs(total);
}

function maxRingLonJump(ring: Position[]): number {
  let maxJump = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const jump = Math.abs(ring[i + 1][0] - ring[i][0]);
    if (jump > maxJump) maxJump = jump;
  }
  return maxJump;
}

function maxPolygonLonJump(rings: Position[][]): number {
  let maxJump = 0;
  for (const ring of rings) {
    const jump = maxRingLonJump(ring);
    if (jump > maxJump) maxJump = jump;
  }
  return maxJump;
}

// Computes origin-translated 2D shoelace signed area of a closed ring
function ringSignedArea(ring: Position[]): number {
  if (ring.length < 4) return 0;
  const [x0, y0] = ring[0];
  let total = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    total +=
      (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
      (ring[i + 1][0] - x0) * (ring[i][1] - y0);
  }
  return 0.5 * total;
}

function anyExteriorRing(
  type: "Polygon" | "MultiPolygon",
  projCoords: Position[][] | Position[][][],
  unprojCoords: Position[][] | Position[][][],
  predicate: (projRing: Position[], unprojRing: Position[]) => boolean
): boolean {
  const pPolys =
    type === "Polygon"
      ? [projCoords as Position[][]]
      : (projCoords as Position[][][]);
  const uPolys =
    type === "Polygon"
      ? [unprojCoords as Position[][]]
      : (unprojCoords as Position[][][]);
  const count = Math.min(pPolys.length, uPolys.length);
  for (let i = 0; i < count; i++) {
    if (
      pPolys[i].length > 0 &&
      uPolys[i].length > 0 &&
      predicate(pPolys[i][0], uPolys[i][0])
    ) {
      return true;
    }
  }
  return false;
}

// Collapses consecutive duplicate XY vertices while recording each clean segment's original edge index
function dedupRingWithEdges(ring: Position[]): {
  clean: Position[];
  origEdges: number[];
} {
  const clean: Position[] = [];
  const origEdges: number[] = [];
  if (ring.length === 0) return { clean, origEdges };
  clean.push(ring[0]);
  for (let i = 0; i < ring.length - 1; i++) {
    const next = ring[i + 1];
    const prev = clean[clean.length - 1];
    if (prev[0] !== next[0] || prev[1] !== next[1]) {
      clean.push(next);
      origEdges.push(i);
    }
  }
  if (
    clean.length > 1 &&
    (clean[0][0] !== clean[clean.length - 1][0] ||
      clean[0][1] !== clean[clean.length - 1][1])
  ) {
    clean.push(clean[0]);
    origEdges.push(Math.max(0, ring.length - 2));
  }
  return { clean, origEdges };
}

function computeRingBBox(ring: Position[]): BBox2D {
  let minX = ring[0][0];
  let maxX = minX;
  let minY = ring[0][1];
  let maxY = minY;
  for (let i = 1; i < ring.length; i++) {
    const [x, y] = ring[i];
    if (x < minX) minX = x;
    else if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    else if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function boxContains(outer: BBox2D, inner: BBox2D): boolean {
  return (
    inner[0] >= outer[0] &&
    inner[2] <= outer[2] &&
    inner[1] >= outer[1] &&
    inner[3] <= outer[3]
  );
}

// Classifies 2D point (px, py) against a closed ring: 1 inside, 0 on boundary, -1 outside
function pointInRing(px: number, py: number, ring: Position[]): number {
  let winding = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) {
      if (px === x1 && py === y1) return 0;
      continue;
    }
    const t = Math.max(
      0,
      Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2)
    );
    const ex = px - (x1 + t * dx);
    const ey = py - (y1 + t * dy);
    if (ex * ex + ey * ey <= 1e-18 * len2) return 0;
    const cross = dx * (py - y1) - (px - x1) * dy;
    if (y1 <= py) {
      if (y2 > py && cross > 0) winding++;
    } else if (y2 <= py && cross < 0) {
      winding--;
    }
  }
  return winding !== 0 ? 1 : -1;
}

function pointInPolygon(
  px: number,
  py: number,
  rings: Position[][],
  boxes: BBox2D[]
): number {
  const b0 = boxes[0];
  if (px < b0[0] || px > b0[2] || py < b0[1] || py > b0[3]) return -1;
  const clsOuter = pointInRing(px, py, rings[0]);
  if (clsOuter <= 0) return clsOuter;
  for (let h = 1; h < rings.length; h++) {
    const bh = boxes[h];
    if (px < bh[0] || px > bh[2] || py < bh[1] || py > bh[3]) continue;
    const clsHole = pointInRing(px, py, rings[h]);
    if (clsHole > 0) return -1;
    if (clsHole === 0) return 0;
  }
  return 1;
}

function pointOnSeg(px: number, py: number, s: Seg2D, orient: number): boolean {
  const eps = 1e-12 * s.len;
  return (
    Math.abs(orient) <= eps * s.len &&
    px >= s.minX - eps &&
    px <= s.maxX + eps &&
    py >= s.minY - eps &&
    py <= s.maxY + eps
  );
}

// Tests whether two 2D ring segments have an invalid crossing, overlap, or intra-ring self-touch
function segmentsConflict(a: Seg2D, b: Seg2D): boolean {
  if (
    a.maxY < b.minY ||
    b.maxY < a.minY ||
    a.maxX < b.minX ||
    b.maxX < a.minX
  ) {
    return false;
  }
  const sameRing = a.ringId === b.ringId;
  if (sameRing) {
    const diff = Math.abs(a.segIdx - b.segIdx);
    if (diff === 1 || diff === a.ringSegs - 1) {
      const scale = a.len * b.len;
      return (
        scale > 0 &&
        Math.abs(a.dx * b.dy - a.dy * b.dx) <= 1e-12 * scale &&
        a.dx * b.dx + a.dy * b.dy < 0
      );
    }
  }
  const o1 = a.dx * (b.y1 - a.y1) - a.dy * (b.x1 - a.x1);
  const o2 = a.dx * (b.y2 - a.y1) - a.dy * (b.x2 - a.x1);
  const o3 = b.dx * (a.y1 - b.y1) - b.dy * (a.x1 - b.x1);
  const o4 = b.dx * (a.y2 - b.y1) - b.dy * (a.x2 - b.x1);

  if (
    ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
  ) {
    return true;
  }
  const eps = 1e-12 * a.len * b.len;
  if (
    Math.abs(o1) <= eps &&
    Math.abs(o2) <= eps &&
    Math.abs(o3) <= eps &&
    Math.abs(o4) <= eps
  ) {
    const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
    const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
    if (sameRing) return ox >= 0 && oy >= 0;
    const maxLen = Math.max(a.len, b.len);
    return ox > 1e-12 * maxLen || oy > 1e-12 * maxLen;
  }
  return (
    sameRing &&
    (pointOnSeg(b.x1, b.y1, a, o1) ||
      pointOnSeg(b.x2, b.y2, a, o2) ||
      pointOnSeg(a.x1, a.y1, b, o3) ||
      pointOnSeg(a.x2, a.y2, b, o4))
  );
}

// Checks ring segments for invalid crossings/overlaps via X-sorted sweep-and-prune;
// when badEdges is provided, records all violating (ringId, origEdge) pairs
function findSegmentConflicts(
  rings: Position[][],
  origEdgesByRing?: number[][],
  badEdges?: Set<number>[]
): boolean {
  const segs: Seg2D[] = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    const ringSegs = ring.length - 1;
    const orig = origEdgesByRing?.[r];
    for (let i = 0; i < ringSegs; i++) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[i + 1];
      const dx = x2 - x1;
      const dy = y2 - y1;
      segs.push({
        ringId: r,
        segIdx: i,
        origEdge: orig ? orig[i] : i,
        ringSegs,
        x1,
        y1,
        x2,
        y2,
        dx,
        dy,
        len: Math.hypot(dx, dy),
        minX: x1 < x2 ? x1 : x2,
        maxX: x1 > x2 ? x1 : x2,
        minY: y1 < y2 ? y1 : y2,
        maxY: y1 > y2 ? y1 : y2,
      });
    }
  }
  segs.sort((a, b) => a.minX - b.minX);
  let conflict = false;
  for (let i = 0; i < segs.length; i++) {
    const a = segs[i];
    for (let j = i + 1; j < segs.length; j++) {
      const b = segs[j];
      if (b.minX > a.maxX) break;
      if (segmentsConflict(a, b)) {
        if (!badEdges) return true;
        badEdges[a.ringId].add(a.origEdge);
        badEdges[b.ringId].add(b.origEdge);
        conflict = true;
      }
    }
  }
  return conflict;
}

// Classifies ringA against ringB using the first vertex or edge midpoint not on ringB's boundary
function classifyRingVsRing(
  ringA: Position[],
  ringB: Position[],
  boxB: BBox2D
): number {
  const n = ringA.length - 1;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      const px =
        pass === 0 ? ringA[i][0] : 0.5 * (ringA[i][0] + ringA[i + 1][0]);
      const py =
        pass === 0 ? ringA[i][1] : 0.5 * (ringA[i][1] + ringA[i + 1][1]);
      if (px < boxB[0] || px > boxB[2] || py < boxB[1] || py > boxB[3]) {
        return -1;
      }
      const cls = pointInRing(px, py, ringB);
      if (cls !== 0) return cls;
    }
  }
  return 0;
}

function prepareAndCheckPolygon(
  rings: Position[][]
): { clean: Position[][]; boxes: BBox2D[] } | null {
  if (rings.length === 0) return null;
  const clean: Position[][] = [];
  const boxes: BBox2D[] = [];
  const areas: number[] = [];
  for (let r = 0; r < rings.length; r++) {
    const { clean: c } = dedupRingWithEdges(rings[r]);
    if (c.length < 4) return null;
    const area = Math.abs(ringSignedArea(c));
    if (area === 0) return null;
    const box = computeRingBBox(c);
    if (r > 0 && (area >= areas[0] || !boxContains(boxes[0], box))) return null;
    clean.push(c);
    boxes.push(box);
    areas.push(area);
  }
  for (let h = 1; h < clean.length; h++) {
    if (classifyRingVsRing(clean[h], clean[0], boxes[0]) <= 0) return null;
    for (let k = 1; k < clean.length; k++) {
      if (
        k !== h &&
        areas[h] < areas[k] &&
        boxContains(boxes[k], boxes[h]) &&
        classifyRingVsRing(clean[h], clean[k], boxes[k]) >= 0
      ) {
        return null;
      }
    }
  }
  return { clean, boxes };
}

function isPolygonValid2d(rings: Position[][]): boolean {
  const prep = prepareAndCheckPolygon(rings);
  return prep !== null && !findSegmentConflicts(prep.clean);
}

// Verifies 2D topology for a MultiPolygon: valid members, no edge conflicts, and disjoint interiors
function isMultiPolygonValid2d(polys: Position[][][]): boolean {
  if (polys.length === 0) return false;
  if (polys.length === 1) return isPolygonValid2d(polys[0]);
  const cleanPolys: Position[][][] = [];
  const polyBoxes: BBox2D[][] = [];
  const allRings: Position[][] = [];
  for (const poly of polys) {
    const prep = prepareAndCheckPolygon(poly);
    if (prep === null) return false;
    cleanPolys.push(prep.clean);
    polyBoxes.push(prep.boxes);
    allRings.push(...prep.clean);
  }
  if (findSegmentConflicts(allRings)) return false;

  for (let a = 0; a < cleanPolys.length; a++) {
    const ringA = cleanPolys[a][0];
    const bA = polyBoxes[a][0];
    for (let b = 0; b < cleanPolys.length; b++) {
      const bB = polyBoxes[b][0];
      if (
        a === b ||
        bA[2] < bB[0] ||
        bB[2] < bA[0] ||
        bA[3] < bB[1] ||
        bB[3] < bA[1]
      ) {
        continue;
      }
      let anyOutside = false;
      for (let i = 0; i < ringA.length - 1; i++) {
        for (const [px, py] of [
          ringA[i],
          [
            0.5 * (ringA[i][0] + ringA[i + 1][0]),
            0.5 * (ringA[i][1] + ringA[i + 1][1]),
          ],
        ]) {
          const cls = pointInPolygon(px, py, cleanPolys[b], polyBoxes[b]);
          if (cls > 0) return false;
          if (cls < 0) anyOutside = true;
        }
      }
      if (!anyOutside) return false;
    }
  }
  return true;
}

// Checks whether a ring flips orientation between lon/lat and AEQD (Y-down screen coords invert sign)
function hasOrientationFlipped(
  lonlatRings: Position[][],
  projRings: Position[][]
): boolean {
  const count = Math.min(lonlatRings.length, projRings.length);
  for (let r = 0; r < count; r++) {
    const llArea = ringSignedArea(lonlatRings[r]);
    const aeqdArea = -ringSignedArea(projRings[r]);
    if ((llArea !== 0 || aeqdArea !== 0) && llArea * aeqdArea <= 0) return true;
  }
  return false;
}

function countPolygonVertices(rings: Position[][]): number {
  let total = 0;
  for (const ring of rings) total += ring.length;
  return total;
}

// Uniformly subdivides lon/lat edges exceeding maxStepDeg when total vertices stay within maxVerts
function densifyPolygonUniform(
  rings: Position[][],
  maxStepDeg: number,
  maxVerts: number
): Position[][] | null {
  let total = 0;
  let subdivided = false;
  const outRings: Position[][] = [];
  for (const ring of rings) {
    const out: Position[] = [ring[0]];
    total += 1;
    for (let i = 0; i < ring.length - 1; i++) {
      const [ax, ay] = ring[i];
      const [bx, by] = ring[i + 1];
      const span = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
      const n = span > maxStepDeg ? Math.ceil(span / maxStepDeg) : 1;
      if (n > 1) subdivided = true;
      total += n;
      if (total > maxVerts) return null;
      for (let k = 1; k < n; k++) {
        out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
      }
      out.push(ring[i + 1]);
    }
    outRings.push(out);
  }
  return subdivided ? outRings : null;
}

// Evaluates and memoizes a mapped edge midpoint; returns "skip" on underflow or null on domain violation
function evalEdgeMidpoint(
  k: number,
  i: number,
  sR: Position[],
  dR: Position[],
  mapPoint: (pt: Position) => Position | null,
  checkLonJump: boolean,
  midCache: Map<string, [Position, Position]>
): [Position, Position] | "skip" | null {
  const key = `${k}:${i}`;
  const hit = midCache.get(key);
  if (hit !== undefined) return hit;
  const [ax, ay] = sR[i];
  const [bx, by] = sR[i + 1];
  const mx = 0.5 * (ax + bx);
  const my = 0.5 * (ay + by);
  if ((mx === ax && my === ay) || (mx === bx && my === by)) return "skip";
  const mD = mapPoint([mx, my]);
  if (!mD || !Number.isFinite(mD[0]) || !Number.isFinite(mD[1])) return null;
  if (
    checkLonJump &&
    (Math.abs(mD[0] - dR[i][0]) > 180 || Math.abs(dR[i + 1][0] - mD[0]) > 180)
  ) {
    return null;
  }
  const res: [Position, Position] = [[mx, my], mD];
  midCache.set(key, res);
  return res;
}

// Marks sagitta edges of one ring (overlapping targetBox when given, else >= 0.25 * maxSag);
// returns false if any midpoint evaluation fails domain/lon-jump validation
function markRingSagitta(
  k: number,
  sR: Position[],
  dR: Position[],
  mapPoint: (pt: Position) => Position | null,
  checkLonJump: boolean,
  targetBox: BBox2D | null,
  edgeSet: Set<number>,
  midCache: Map<string, [Position, Position]>
): boolean {
  const n = sR.length - 1;
  const sags = new Float64Array(n);
  let maxSag = 0;
  let markedTarget = false;
  for (let i = 0; i < n; i++) {
    const ev = evalEdgeMidpoint(k, i, sR, dR, mapPoint, checkLonJump, midCache);
    if (ev === null) return false;
    if (ev === "skip") continue;
    const [ax, ay] = dR[i];
    const [bx, by] = dR[i + 1];
    const [mx, my] = ev[1];
    const sag = Math.hypot(mx - 0.5 * (ax + bx), my - 0.5 * (ay + by));
    sags[i] = sag;
    if (sag > maxSag) maxSag = sag;
    if (targetBox !== null && sag > 0) {
      if (
        Math.max(ax, bx, mx) + sag >= targetBox[0] &&
        targetBox[2] >= Math.min(ax, bx, mx) - sag &&
        Math.max(ay, by, my) + sag >= targetBox[1] &&
        targetBox[3] >= Math.min(ay, by, my) - sag
      ) {
        edgeSet.add(i);
        markedTarget = true;
      }
    }
  }
  if (!markedTarget && maxSag > 0) {
    const thresh = 0.25 * maxSag;
    for (let i = 0; i < n; i++) {
      if (sags[i] >= thresh) edgeSet.add(i);
    }
  }
  return true;
}

// Mirrors inverse bisection marks between close anti-parallel sibling-ring edges
function mirrorSiblingEdges(
  base: number,
  src: Position[][],
  dst: Position[][],
  sets: Set<number>[],
  mapPt: (pt: Position) => Position | null,
  cache: Map<string, [Position, Position]>,
  matchLen: boolean,
  fh: number
): boolean {
  const rb = src.map(computeRingBBox);
  const ax = rb[0][3] - rb[0][1] > rb[0][2] - rb[0][0] ? 1 : 0;
  // [ring, edge, midX, midY, dx, dy, len, lo, hi, marked(0|1)]
  const edges: number[][] = [];
  for (let r = 0; r < src.length; r++) {
    const sR = src[r];
    for (let i = 0; i < sR.length - 1; i++) {
      const [x1, y1] = sR[i];
      const [x2, y2] = sR[i + 1];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len === 0) continue;
      const mx = 0.5 * (x1 + x2);
      const my = 0.5 * (y1 + y2);
      const mc = ax ? my : mx;
      const h = 0.5 * Math.abs(ax ? dy : dx) + len;
      const m = sets[base + r].has(i) ? 1 : 0;
      edges.push([r, i, mx, my, dx, dy, len, mc - h, mc + h, m]);
    }
  }
  edges.sort((a, b) => a[7] - b[7]);
  const needMark = (r: number, i: number, dp: number): boolean | null => {
    const dR = dst[r];
    const ev = evalEdgeMidpoint(base + r, i, src[r], dR, mapPt, true, cache);
    if (ev === null || ev === "skip") return ev === null ? null : false;
    const [x0, y0] = dR[i];
    const [x1, y1] = dR[i + 1];
    const dl = (ev[1][0] - 0.5 * (x0 + x1)) * Math.cos(ev[1][1] * DEG_TO_RAD);
    const s = Math.hypot(dl, ev[1][1] - 0.5 * (y0 + y1));
    return s * DEG_TO_RAD * earthRadius > 0.25 * dp;
  };
  const isBlocked = (s: number[], l: number[]): boolean => {
    const [sr, si, sx, sy] = s;
    const [lr, li, , , ldx, ldy, ll] = l;
    const [lx1, ly1] = src[lr][li];
    const t = ((sx - lx1) * ldx + (sy - ly1) * ldy) / (ll * ll);
    const fx = t <= 0 ? lx1 : t >= 1 ? src[lr][li + 1][0] : lx1 + t * ldx;
    const fy = t <= 0 ? ly1 : t >= 1 ? src[lr][li + 1][1] : ly1 + t * ldy;
    const xLo = sx < fx ? sx : fx;
    const xHi = sx > fx ? sx : fx;
    const yLo = sy < fy ? sy : fy;
    const yHi = sy > fy ? sy : fy;
    const mx = 0.5 * (sx + fx);
    const my = 0.5 * (sy + fy);
    for (let k = 0; k < src.length; k++) {
      const b = rb[k];
      if (b[2] < xLo || b[0] > xHi || b[3] < yLo || b[1] > yHi) continue;
      const ring = src[k];
      if (k >= fh && mx >= b[0] && mx <= b[2] && my >= b[1] && my <= b[3])
        if (pointInRing(mx, my, ring) > 0) return true;
      for (let i = 0; i < ring.length - 1; i++) {
        if ((k === sr && i === si) || (k === lr && i === li)) continue;
        const [x1, y1] = ring[i];
        const [x2, y2] = ring[i + 1];
        if ((x1 < xLo && x2 < xLo) || (x1 > xHi && x2 > xHi)) continue;
        if ((y1 < yLo && y2 < yLo) || (y1 > yHi && y2 > yHi)) continue;
        const p1 = (fx - sx) * (y1 - sy) - (fy - sy) * (x1 - sx);
        const p2 = (fx - sx) * (y2 - sy) - (fy - sy) * (x2 - sx);
        const q1 = (x2 - x1) * (sy - y1) - (y2 - y1) * (sx - x1);
        const q2 = (x2 - x1) * (fy - y1) - (y2 - y1) * (fx - x1);
        if (Math.sign(p1) * p2 < 0 && Math.sign(q1) * q2 < 0) return true;
      }
    }
    return false;
  };
  for (let u = 0; u < edges.length; u++) {
    const a = edges[u];
    const [ar, ai, amx, amy, adx, ady, al] = a;
    for (let v = u + 1; v < edges.length; v++) {
      const b = edges[v];
      if (b[7] > a[8]) break;
      const [br, bi, bmx, bmy, bdx, bdy, bl] = b;
      if (ar === br) continue;
      const near = al <= 4 * bl && bl <= 4 * al;
      const mB =
        ((a[9] > 0 && near) || (matchLen && bl > 1.75 * al)) &&
        !sets[base + br].has(bi);
      const mA =
        ((b[9] > 0 && near) || (matchLen && al > 1.75 * bl)) &&
        !sets[base + ar].has(ai);
      const dot = adx * bdx + ady * bdy;
      if ((!mA && !mB) || dot > -0.9 * al * bl) continue;
      const rx = bmx - amx;
      const ry = bmy - amy;
      const mn = al < bl ? al : bl;
      const ov = 0.5 * (al - dot / al) - Math.abs(rx * adx + ry * ady) / al;
      if (ov <= 0.1 * mn) continue;
      const dp = Math.abs(
        al >= bl ? (rx * ady - ry * adx) / al : (rx * bdy - ry * bdx) / bl
      );
      if (dp > (near ? 2 * mn : 0.5 * Math.max(al, bl))) continue;
      const nB = mB ? needMark(br, bi, dp) : false;
      const nA = mA ? needMark(ar, ai, dp) : false;
      if (nB === false && nA === false) continue;
      if (dp > 0.05 * mn && (al <= bl ? isBlocked(a, b) : isBlocked(b, a)))
        continue;
      if (nB === null || nA === null) return false;
      if (nB) sets[base + br].add(bi);
      if (nA) sets[base + ar].add(ai);
    }
  }
  return true;
}

// Adaptively bisects conflicting or highest-sagitta edges across eligible Polygon members until valid
function bisectPolygonsAdaptive(
  startSrc: Position[][][],
  startDst: Position[][][],
  eligible: boolean[],
  mapPoint: (pt: Position) => Position | null,
  checkLonJump: boolean,
  maxVerts: number,
  isValid: (src: Position[][][], dst: Position[][][]) => boolean,
  includeIneligible = false,
  mirrorFlat = false
): { src: Position[][][]; dst: Position[][][]; verts: number } | null {
  let curSrc = startSrc.slice();
  let curDst = startDst.slice();
  let curVerts = curSrc.reduce((acc, p) => acc + countPolygonVertices(p), 0);
  let lastValid: ReturnType<typeof bisectPolygonsAdaptive> = null;

  for (let round = 0; round <= MAX_BISECT_ROUNDS; round++) {
    const valid = isValid(curSrc, curDst);
    if (valid) {
      lastValid = { src: curSrc, dst: curDst, verts: curVerts };
      if (!mirrorFlat || !checkLonJump) return lastValid;
    }
    if (round === MAX_BISECT_ROUNDS) return lastValid;

    const midCache = new Map<string, [Position, Position]>();
    const polyFlatStart = new Int32Array(curDst.length).fill(-1);
    const owner: Array<[number, number]> = [];
    let edgeSets: Set<number>[];
    if (valid) {
      for (let p = 0; p < curDst.length; p++) owner.push([p, 0]);
      edgeSets = curDst.map(() => new Set<number>());
    } else {
      // Collect flat ring list (including valid ineligible obstacles when requested) and pinpoint conflicts
      const cleanRings: Position[][] = [];
      const origEdges: number[][] = [];
      for (let p = 0; p < curDst.length; p++) {
        if (!eligible[p] && !includeIneligible) continue;
        polyFlatStart[p] = cleanRings.length;
        for (let r = 0; r < curDst[p].length; r++) {
          const d = dedupRingWithEdges(curDst[p][r]);
          cleanRings.push(d.clean);
          origEdges.push(d.origEdges);
          owner.push([p, r]);
        }
      }
      edgeSets = cleanRings.map(() => new Set<number>());
      findSegmentConflicts(cleanRings, origEdges, edgeSets);
      for (let k = 0; k < owner.length; k++) {
        if (!eligible[owner[k][0]]) edgeSets[k].clear();
      }

      // In the same round, also mark sagitta edges for flipped rings and holes failing outer containment
      const markSag = (k: number, p: number, r: number, box: BBox2D | null) =>
        markRingSagitta(
          k,
          curSrc[p][r],
          curDst[p][r],
          mapPoint,
          checkLonJump,
          box,
          edgeSets[k],
          midCache
        );
      for (let p = 0; p < curDst.length; p++) {
        if (!eligible[p] || polyFlatStart[p] < 0) continue;
        const base = polyFlatStart[p];
        const nRings = curDst[p].length;
        for (let r = 0; r < nRings; r++) {
          const sA = ringSignedArea(curSrc[p][r]);
          const dA = ringSignedArea(curDst[p][r]);
          if (cleanRings[base + r].length < 4 || dA === 0 || sA * dA >= 0) {
            if (!markSag(base + r, p, r, null)) return lastValid;
          }
        }
        if (nRings > 1 && cleanRings[base].length >= 4) {
          const outer = cleanRings[base];
          const outerBox = computeRingBBox(outer);
          const outerArea = Math.abs(ringSignedArea(outer));
          for (let h = 1; h < nRings; h++) {
            const hole = cleanRings[base + h];
            if (hole.length < 4) continue;
            const holeBox = computeRingBBox(hole);
            let holeFails =
              outerArea === 0 ||
              Math.abs(ringSignedArea(hole)) >= outerArea ||
              !boxContains(outerBox, holeBox);
            if (!holeFails) {
              for (let i = 0; i < hole.length - 1; i++) {
                if (pointInRing(hole[i][0], hole[i][1], outer) < 0) {
                  holeFails = true;
                  break;
                }
              }
            }
            if (
              holeFails &&
              (!markSag(base, p, 0, holeBox) || !markSag(base + h, p, h, null))
            ) {
              return lastValid;
            }
          }
        }
      }

      // Fallback when no direct conflicts/flipped rings/outer-hole failures were marked
      if (edgeSets.every((s) => s.size === 0)) {
        for (let k = 0; k < owner.length; k++) {
          const [p, r] = owner[k];
          if (eligible[p] && !markSag(k, p, r, null)) return lastValid;
        }
      }
    }
    if (checkLonJump) {
      const fh = mirrorFlat ? 0 : 1;
      const mirror = (
        b: number,
        s: Position[][],
        d: Position[][],
        ml: boolean
      ) => mirrorSiblingEdges(b, s, d, edgeSets, mapPoint, midCache, ml, fh);
      if (mirrorFlat) {
        if (
          !mirror(
            0,
            curSrc.map((p) => p[0]),
            curDst.map((p) => p[0]),
            valid || round === 0
          )
        ) {
          return lastValid;
        }
      } else {
        for (let p = 0; p < curDst.length; p++) {
          const b = polyFlatStart[p];
          if (
            eligible[p] &&
            b >= 0 &&
            curDst[p].length >= 2 &&
            !mirror(b, curSrc[p], curDst[p], round === 0)
          ) {
            return lastValid;
          }
        }
      }
    }
    const markedCount = edgeSets.reduce((acc, s) => acc + s.size, 0);
    if (markedCount === 0 || curVerts + markedCount > maxVerts) {
      return lastValid;
    }

    let added = 0;
    const nextSrc = curSrc.slice();
    const nextDst = curDst.slice();
    for (let k = 0; k < owner.length; k++) {
      if (edgeSets[k].size === 0) continue;
      const [p, r] = owner[k];
      if (nextSrc[p] === curSrc[p]) {
        nextSrc[p] = curSrc[p].slice();
        nextDst[p] = curDst[p].slice();
      }
      const sR = curSrc[p][r];
      const dR = curDst[p][r];
      const outS: Position[] = [sR[0]];
      const outD: Position[] = [dR[0]];
      for (let i = 0; i < sR.length - 1; i++) {
        if (edgeSets[k].has(i)) {
          const ev = evalEdgeMidpoint(
            k,
            i,
            sR,
            dR,
            mapPoint,
            checkLonJump,
            midCache
          );
          if (ev === null) return lastValid;
          if (ev !== "skip") {
            outS.push(ev[0]);
            outD.push(ev[1]);
            added++;
          }
        }
        outS.push(sR[i + 1]);
        outD.push(dR[i + 1]);
      }
      nextSrc[p][r] = outS;
      nextDst[p][r] = outD;
    }
    if (added === 0) return lastValid;
    curSrc = nextSrc;
    curDst = nextDst;
    curVerts += added;
  }
  return lastValid;
}

// Repairs a single <= 180 deg Polygon in forward (lon/lat -> AEQD) or inverse (AEQD -> lon/lat) projection
function repairSinglePolygon(
  srcRings: Position[][],
  dstRings: Position[][],
  projection: GeoProjection,
  mapPt: (pt: Position) => Position | null,
  isForward: boolean,
  maxVerts: number
): { src: Position[][]; dst: Position[][]; verts: number } | null {
  const isFlipped = (s: Position[][], d: Position[][]): boolean =>
    isForward ? hasOrientationFlipped(s, d) : hasOrientationFlipped(d, s);
  const isOk = (s: Position[][][], d: Position[][][]): boolean =>
    !isFlipped(s[0], d[0]) && isPolygonValid2d(d[0]);
  const adapt = (
    s: Position[][][],
    d: Position[][][],
    bud: number,
    ok: (s: Position[][][], d: Position[][][]) => boolean,
    mirrorFlat = false
  ) =>
    bisectPolygonsAdaptive(
      s,
      d,
      s.map(() => true),
      mapPt,
      !isForward,
      bud,
      ok,
      false,
      mirrorFlat
    );
  const llRings = isForward ? srcRings : dstRings;

  if (maxPolygonLonJump(llRings) <= 180) {
    if (isOk([srcRings], [dstRings])) return null;
    if (isForward && !isPolygonValid2d(srcRings)) return null;

    let baseSrc = srcRings;
    let baseDst = dstRings;
    if (isForward) {
      for (const stepDeg of DENSIFY_STEPS_DEG) {
        const denseLl = densifyPolygonUniform(srcRings, stepDeg, maxVerts);
        if (denseLl === null) continue;
        const denseProj = projectCoords(denseLl, projection) as Position[][];
        if (coordsIsNaN(denseProj)) continue;
        if (isOk([denseLl], [denseProj])) {
          return {
            src: denseLl,
            dst: denseProj,
            verts: countPolygonVertices(denseLl),
          };
        }
        baseSrc = denseLl;
        baseDst = denseProj;
      }
    }

    const adapted =
      adapt([baseSrc], [baseDst], maxVerts, isOk) ??
      (baseSrc !== srcRings
        ? adapt([srcRings], [dstRings], maxVerts, isOk)
        : null);
    return adapted !== null
      ? { src: adapted.src[0], dst: adapted.dst[0], verts: adapted.verts }
      : null;
  }

  // For > 180 deg polar/antimeridian outer rings, repair <= 180 deg holes individually and jointly
  if (llRings.length <= 1 || maxRingLonJump(llRings[0]) <= 180) return null;
  const curSrc = srcRings.slice();
  const curDst = dstRings.slice();
  let curVerts = countPolygonVertices(curDst);
  let modified = false;
  const elig: number[] = [];
  for (let r = 1; r < curDst.length; r++) {
    if (maxRingLonJump(llRings[r]) > 180) continue;
    if (isForward && !isPolygonValid2d([curSrc[r]])) continue;
    if (isOk([[curSrc[r]]], [[curDst[r]]])) {
      elig.push(r);
      continue;
    }
    const bud = maxVerts - (curVerts - curDst[r].length);
    const rep = adapt([[curSrc[r]]], [[curDst[r]]], bud, isOk);
    if (rep !== null) {
      curVerts += rep.verts - curDst[r].length;
      curSrc[r] = rep.src[0][0];
      curDst[r] = rep.dst[0][0];
      elig.push(r);
      modified = true;
    }
  }
  if (elig.length >= 2) {
    const hSrc = elig.map((r) => [curSrc[r]]);
    const hDst = elig.map((r) => [curDst[r]]);
    if (
      !isForward ||
      (isMultiPolygonValid2d(hSrc) && !isMultiPolygonValid2d(hDst))
    ) {
      const hV = elig.reduce((a, r) => a + curDst[r].length, 0);
      const hBud = maxVerts - (curVerts - hV);
      const jointOk = (s: Position[][][], d: Position[][][]) =>
        d.every((p, i) => !isFlipped(s[i], p)) && isMultiPolygonValid2d(d);
      const rep =
        adapt(hSrc, hDst, hBud, jointOk, !isForward) ??
        (!isForward ? adapt(hSrc, hDst, hBud, jointOk, false) : null);
      if (rep !== null && rep.verts > hV) {
        for (let i = 0; i < elig.length; i++) {
          curSrc[elig[i]] = rep.src[i][0];
          curDst[elig[i]] = rep.dst[i][0];
        }
        curVerts += rep.verts - hV;
        modified = true;
      }
    }
  }
  return modified ? { src: curSrc, dst: curDst, verts: curVerts } : null;
}

// Repairs <= 180 deg Polygon/MultiPolygon members in forward (input) or inverse (output) projection
function repairPolygonalCoords(
  type: "Polygon" | "MultiPolygon",
  srcCoords: Position[][] | Position[][][],
  dstCoords: Position[][] | Position[][][],
  projection: GeoProjection,
  isForward: boolean
): Position[][] | Position[][][] {
  const mapPt = isForward
    ? (pt: Position): Position | null => projection([pt[0], pt[1]])
    : (pt: Position): Position | null => projection.invert!([pt[0], pt[1]]);

  if (type === "Polygon") {
    const rep = repairSinglePolygon(
      srcCoords as Position[][],
      dstCoords as Position[][],
      projection,
      mapPt,
      isForward,
      MAX_DENSIFIED_VERTICES
    );
    return rep !== null ? rep.dst : dstCoords;
  }

  const curSrc = (srcCoords as Position[][][]).slice();
  const curDst = (dstCoords as Position[][][]).slice();
  const memberVerts = curSrc.map(countPolygonVertices);
  let totalVerts = memberVerts.reduce((a, b) => a + b, 0);
  let modified = false;

  for (let p = 0; p < curSrc.length; p++) {
    const rep = repairSinglePolygon(
      curSrc[p],
      curDst[p],
      projection,
      mapPt,
      isForward,
      MAX_DENSIFIED_VERTICES - (totalVerts - memberVerts[p])
    );
    if (rep !== null) {
      totalVerts = totalVerts - memberVerts[p] + rep.verts;
      memberVerts[p] = rep.verts;
      curSrc[p] = rep.src;
      curDst[p] = rep.dst;
      modified = true;
    }
  }

  const eligible = (isForward ? curSrc : curDst).map(
    (poly) => maxPolygonLonJump(poly) <= 180
  );
  const eligibleCount = eligible.filter(Boolean).length;
  const includeIneligible =
    isForward &&
    curDst.every((poly, p) => eligible[p] || isPolygonValid2d(poly));
  const pick = (polys: Position[][][]) =>
    includeIneligible ? polys : polys.filter((_, p) => eligible[p]);
  if (eligibleCount > 0 && pick(curDst).length > 1) {
    const srcValid =
      !isForward ||
      eligibleCount <= 1 ||
      isMultiPolygonValid2d(curSrc.filter((_, p) => eligible[p]));
    if (srcValid && !isMultiPolygonValid2d(pick(curDst))) {
      const adapted = bisectPolygonsAdaptive(
        curSrc,
        curDst,
        eligible,
        mapPt,
        !isForward,
        MAX_DENSIFIED_VERTICES,
        (s, d) =>
          d.every(
            (poly, p) =>
              !eligible[p] ||
              !(isForward
                ? hasOrientationFlipped(s[p], poly)
                : hasOrientationFlipped(poly, s[p]))
          ) && isMultiPolygonValid2d(pick(d)),
        includeIneligible
      );
      if (adapted !== null) return adapted.dst;
    }
  }
  return modified ? curDst : dstCoords;
}

// Recursively buffers every leaf geometry inside a GeometryCollection while validating array structure
function bufferGeometryCollection(
  gc: GeometryCollection,
  properties: GeoJSON.GeoJsonProperties | undefined,
  radius: number,
  units: Units,
  steps: number,
  results: Feature<Polygon | MultiPolygon>[]
): void {
  if (!Array.isArray(gc.geometries)) {
    throw new Error("GeometryCollection geometries must be an array");
  }
  for (let i = 0; i < gc.geometries.length; i++) {
    if (!(i in gc.geometries)) continue;
    const geom = gc.geometries[i];
    if (!geom) continue;
    if (geom.type === "GeometryCollection") {
      bufferGeometryCollection(geom, properties, radius, units, steps, results);
      continue;
    }
    const input =
      properties !== undefined
        ? feature(geom, properties ? { ...properties } : undefined)
        : geom;
    const buffered = bufferFeature(input, radius, units, steps);
    if (buffered) {
      featureEach(buffered, function (sub) {
        if (sub) results.push(sub);
      });
    }
  }
}

/**
 * Calculates a buffer for input features for a given radius.
 *
 * When using a negative radius, the resulting geometry may be invalid if
 * it's too small compared to the radius magnitude. If the input is a
 * FeatureCollection, only valid members will be returned in the output
 * FeatureCollection - i.e., the output collection may have fewer members than
 * the input, or even be empty.
 *
 * @function
 * @param {FeatureCollection|Geometry|Feature<any>} geojson input to be buffered
 * @param {number} radius distance to draw the buffer (negative values are allowed)
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units="kilometers"] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}.
 * @param {number} [options.steps=8] number of steps
 * @returns {FeatureCollection|Feature<Polygon|MultiPolygon>|undefined} buffered features
 * @example
 * var point = turf.point([-90.548630, 14.616599]);
 * var buffered = turf.buffer(point, 500, {units: 'miles'});
 *
 * //addToMap
 * var addToMap = [point, buffered]
 */
function buffer<T extends GeoJSON.GeoJSON>(
  geojson: T,
  radius?: number,
  options?: { units?: Units; steps?: number }
): T extends FeatureCollection | GeometryCollection
  ? FeatureCollection<Polygon | MultiPolygon> | undefined
  : Feature<Polygon | MultiPolygon> | undefined {
  type ReturnType = T extends FeatureCollection | GeometryCollection
    ? FeatureCollection<Polygon | MultiPolygon> | undefined
    : Feature<Polygon | MultiPolygon> | undefined;

  options = options === undefined ? {} : options;

  if (!geojson) throw new Error("geojson is required");
  if (
    typeof options !== "object" ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new Error("options must be an object");
  }

  const units = options.units === undefined ? "kilometers" : options.units;
  const steps = options.steps === undefined ? 8 : options.steps;

  if (
    typeof steps !== "number" ||
    !Number.isInteger(steps) ||
    steps <= 0 ||
    steps > MAX_STEPS
  ) {
    throw new Error(
      `steps must be a positive integer between 1 and ${MAX_STEPS}`
    );
  }

  // Allow negative buffers ("erosion") or zero-sized buffers ("repair geometry")
  if (radius === undefined) throw new Error("radius is required");
  if (typeof radius !== "number" || !Number.isFinite(radius)) {
    throw new Error("radius must be a finite number");
  }
  if (
    typeof units !== "string" ||
    !Object.prototype.hasOwnProperty.call(factors, units)
  ) {
    throw new Error(
      typeof units === "string"
        ? `${units} units is invalid`
        : "units is invalid"
    );
  }

  const results: Feature<Polygon | MultiPolygon>[] = [];
  switch (geojson.type) {
    case "GeometryCollection":
      bufferGeometryCollection(
        geojson,
        undefined,
        radius,
        units,
        steps,
        results
      );
      return featureCollection(results) as unknown as ReturnType;
    case "FeatureCollection":
      if (!Array.isArray(geojson.features)) {
        throw new Error("FeatureCollection features must be an array");
      }
      for (let i = 0; i < geojson.features.length; i++) {
        if (!(i in geojson.features)) continue;
        const multiBuffered = bufferFeature(
          geojson.features[i],
          radius,
          units,
          steps
        );
        if (multiBuffered) {
          featureEach(multiBuffered, function (buffered) {
            if (buffered) results.push(buffered);
          });
        }
      }
      return featureCollection(results) as unknown as ReturnType;
  }
  return bufferFeature(geojson, radius, units, steps) as unknown as ReturnType;
}

// Buffers a single Feature or Geometry in local Azimuthal Equidistant projection
function bufferFeature(
  geojson: GeoJSON.GeoJSON | null | undefined,
  radius: number,
  units: Units,
  steps: number
):
  | Feature<Polygon | MultiPolygon>
  | FeatureCollection<Polygon | MultiPolygon>
  | undefined {
  if (!geojson) return undefined;
  const rawProps = geojson.type === "Feature" ? geojson.properties : undefined;
  const properties =
    rawProps && typeof rawProps === "object" && !Array.isArray(rawProps)
      ? { ...rawProps }
      : {};
  const geometry = geojson.type === "Feature" ? geojson.geometry : geojson;
  if (!geometry || geometry.type === "FeatureCollection") return undefined;

  if (geometry.type === "GeometryCollection") {
    const results: Feature<Polygon | MultiPolygon>[] = [];
    bufferGeometryCollection(
      geometry,
      geojson.type === "Feature" ? properties : undefined,
      radius,
      units,
      steps,
      results
    );
    return featureCollection(results);
  }

  if (!hasValidCoordinates(geometry.coordinates)) return undefined;
  validateGeometryStructure(geometry);

  // JSTS buffer distance guard (before projection work when radius exceeds hemisphere/float limits)
  const distance = radiansToLength(lengthToRadians(radius, units), "meters");
  if (
    !Number.isFinite(distance) ||
    Math.abs(distance) > MAX_BUFFER_DISTANCE_METERS ||
    distance >= MAX_BUFFER_RADIUS_METERS
  ) {
    return undefined;
  }

  // Project GeoJSON to Azimuthal Equidistant projection (convert to Meters)
  const projection = defineProjection(geometry);
  if (!projection) return undefined;
  let projCoordinates = projectCoords(geometry.coordinates, projection);
  if (coordsIsNaN(projCoordinates)) return undefined;

  if (geometry.type === "Polygon" || geometry.type === "MultiPolygon") {
    projCoordinates = repairPolygonalCoords(
      geometry.type,
      geometry.coordinates,
      projCoordinates as Position[][] | Position[][][],
      projection,
      true
    );
  }

  // JSTS buffer operation
  const reader = new GeoJSONReader();
  const geom = reader.read({
    type: geometry.type,
    coordinates: projCoordinates,
  });
  const rawBuffered = BufferOp.bufferOp(geom, distance, steps);
  if (!rawBuffered) return undefined;
  const writer = new GeoJSONWriter();
  const buffered = writer.write(rawBuffered) as
    { type?: string; coordinates?: unknown } | null | undefined;

  if (
    !buffered ||
    (buffered.type !== "Polygon" && buffered.type !== "MultiPolygon") ||
    coordsIsNaN(buffered.coordinates)
  ) {
    return undefined;
  }

  // Guard Azimuthal Equidistant open-disk domain (< pi * earthRadius) to prevent antipodal fold-over
  const [tx, ty] = projection.translate();
  const bufferedCoords = buffered.coordinates as Position[][] | Position[][][];
  if (!isWithinAzimuthalDisk(bufferedCoords, tx, ty)) return undefined;

  // Reject rings whose spherical solid angle overflows a hemisphere (>= 2 * pi sr)
  if (
    anyExteriorRing(
      buffered.type,
      bufferedCoords,
      bufferedCoords,
      (projRing) =>
        projRing.length >= 4 &&
        maxRingRho(projRing, tx, ty) >= HALF_PI &&
        aeqdSolidAngle(projRing, tx, ty) >= TWO_PI
    )
  ) {
    return undefined;
  }

  // Unproject coordinates (convert to Degrees)
  let unprojCoordinates = unprojectCoords(bufferedCoords, projection) as
    Position[][] | Position[][][];
  if (coordsIsNaN(unprojCoordinates)) return undefined;

  unprojCoordinates = repairPolygonalCoords(
    buffered.type,
    bufferedCoords,
    unprojCoordinates,
    projection,
    false
  );

  // Reject non-antimeridian outer rings reaching rho >= pi/2 that inverted CW around the antipode
  if (
    anyExteriorRing(
      buffered.type,
      bufferedCoords,
      unprojCoordinates,
      (projRing, unprojRing) =>
        projRing.length >= 4 &&
        maxRingRho(projRing, tx, ty) >= HALF_PI &&
        maxRingLonJump(unprojRing) <= 180 &&
        ringSignedArea(unprojRing) < 0
    )
  ) {
    return undefined;
  }

  const result: Polygon | MultiPolygon =
    buffered.type === "Polygon"
      ? { type: "Polygon", coordinates: unprojCoordinates as Position[][] }
      : {
          type: "MultiPolygon",
          coordinates: unprojCoordinates as Position[][][],
        };
  return feature(result, properties);
}

function coordsIsNaN(coords: unknown): boolean {
  return !hasValidCoordinates(coords);
}

function projectCoords(coords: CoordTree, proj: GeoProjection): CoordTree {
  if (coords.length === 0) return [];
  if (!Array.isArray(coords[0])) {
    const pt = coords as Position;
    return proj([pt[0], pt[1]]) as Position;
  }
  return (coords as CoordTree[]).map((coord) => projectCoords(coord, proj));
}

function unprojectCoords(coords: CoordTree, proj: GeoProjection): CoordTree {
  if (coords.length === 0) return [];
  if (!Array.isArray(coords[0])) {
    const pt = coords as Position;
    return proj.invert!([pt[0], pt[1]]) as Position;
  }
  return (coords as CoordTree[]).map((coord) => unprojectCoords(coord, proj));
}

function defineProjection(geojson: GeoJSON.GeoJSON): GeoProjection | undefined {
  const coords = center(geojson).geometry.coordinates;
  if (!Number.isFinite(coords[0]) || !Number.isFinite(coords[1])) {
    return undefined;
  }
  return geoAzimuthalEquidistant()
    .rotate([-coords[0], -coords[1]])
    .scale(earthRadius);
}

export { buffer };
export default buffer;
