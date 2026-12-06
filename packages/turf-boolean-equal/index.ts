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

interface ParsedInput {
  isFeature: boolean;
  properties: unknown;
  geometry: Geometry | null;
}

const INVALID_COORDS =
  "Coordinates must contain arrays of at least two finite numbers";

const SUPPORTED_TYPES = new Set([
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
  options: { precision?: number } = {}
): boolean {
  const rawOptions: unknown = options;
  if (rawOptions != null && !isRecord(rawOptions)) {
    throw new Error("options must be an object");
  }

  const rawPrecision: unknown =
    rawOptions == null ? undefined : rawOptions.precision;
  let precision: number;
  if (rawPrecision == null || Number.isNaN(rawPrecision)) {
    precision = 6;
  } else if (typeof rawPrecision === "number" && rawPrecision >= 0) {
    precision = rawPrecision;
  } else {
    throw new Error("precision must be a positive number");
  }

  const p1 = parseGeoJsonInput(feature1, "feature1");
  const p2 = parseGeoJsonInput(feature2, "feature2");
  const g1 = p1.geometry;
  const g2 = p2.geometry;
  const propsEq = () =>
    isDeepEqualProperties(p1.properties ?? {}, p2.properties ?? {}, new Map());

  if (g1 === null || g2 === null) return g1 === g2 && propsEq();
  if (g1.type !== g2.type) return false;
  if (p1.isFeature && p2.isFeature && !propsEq()) return false;

  const tol = precision === Infinity ? 0 : Math.pow(10, -precision);
  return compareCleanedGeometries(
    normalizeGeometry(g1, new Set()),
    normalizeGeometry(g2, new Set()),
    tol
  );
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function parseGeoJsonInput(input: unknown, name: string): ParsedInput {
  if (input == null) throw new Error(name + " is required");
  if (!isRecord(input) || typeof input.type !== "string") {
    throw new Error(name + " must be a GeoJSON Feature or Geometry");
  }
  const isFeature = input.type === "Feature";
  const geom = isFeature ? input.geometry : input;
  if (isFeature && geom === null) {
    return { isFeature: true, properties: input.properties, geometry: null };
  }
  if (!isRecord(geom) || typeof geom.type !== "string") {
    throw new Error(name + " must contain a valid geometry");
  }
  if (!SUPPORTED_TYPES.has(geom.type)) {
    throw new Error(geom.type + " geometry not supported");
  }
  return {
    isFeature,
    properties: isFeature ? input.properties : undefined,
    geometry: geom as unknown as Geometry,
  };
}

function isDeepEqualProperties(
  a: unknown,
  b: unknown,
  seen: Map<object, Set<object>>
): boolean {
  if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
  if (
    a == null ||
    b == null ||
    typeof a !== "object" ||
    typeof b !== "object"
  ) {
    return false;
  }
  const aIsArr = Array.isArray(a);
  if (aIsArr !== Array.isArray(b)) return false;
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date &&
      b instanceof Date &&
      Object.is(a.getTime(), b.getTime())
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
  let visited = seen.get(a);
  if (visited?.has(b)) return true;
  if (!visited) seen.set(a, (visited = new Set()));
  visited.add(b);

  if (aIsArr) {
    const arrB = b as unknown[];
    if (a.length !== arrB.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (i in a !== i in arrB) return false;
      if (i in a && !isDeepEqualProperties(a[i], arrB[i], seen)) return false;
    }
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  return (
    keysA.length === Object.keys(recB).length &&
    keysA.every(
      (k) =>
        Object.prototype.hasOwnProperty.call(recB, k) &&
        isDeepEqualProperties(recA[k], recB[k], seen)
    )
  );
}

function mapDenseArray<T>(
  raw: unknown,
  fn: (item: unknown) => T,
  errMsg = INVALID_COORDS
): T[] {
  if (!Array.isArray(raw)) throw new Error(errMsg);
  const out: T[] = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    if (!(i in raw)) throw new Error(errMsg);
    out[i] = fn(raw[i]);
  }
  return out;
}

function normalizeGeometry(
  g: Geometry,
  ancestors: Set<object>
): CleanedGeometry {
  const cleanLine = (l: unknown) => cleanLineND(l, false);
  const cleanRing = (r: unknown) => cleanLineND(r, true);
  switch (g.type) {
    case "GeometryCollection": {
      if (!Array.isArray(g.geometries)) {
        throw new Error("GeometryCollection must have a geometries array");
      }
      if (ancestors.has(g)) {
        throw new Error("Circular GeometryCollection reference detected");
      }
      ancestors.add(g);
      try {
        const err = "GeometryCollection contains an invalid geometry";
        const norm = (c: unknown): CleanedGeometry => {
          if (c === null) return { type: "Null" };
          if (
            isRecord(c) &&
            typeof c.type === "string" &&
            SUPPORTED_TYPES.has(c.type)
          ) {
            return normalizeGeometry(c as unknown as Geometry, ancestors);
          }
          throw new Error(err);
        };
        return {
          type: "GeometryCollection",
          geometries: mapDenseArray(g.geometries, norm, err),
        };
      } finally {
        ancestors.delete(g);
      }
    }
    case "Point":
      return { type: "Point", coordinates: cleanCoords(g).coordinates };
    case "MultiPoint":
      return { type: "MultiPoint", coordinates: cleanCoords(g).coordinates };
    case "LineString":
      return { type: "LineString", coordinates: cleanLine(g.coordinates) };
    case "MultiLineString":
      return {
        type: "MultiLineString",
        coordinates: mapDenseArray(g.coordinates, cleanLine),
      };
    case "Polygon":
      return {
        type: "Polygon",
        coordinates: mapDenseArray(g.coordinates, cleanRing),
      };
    case "MultiPolygon":
      return {
        type: "MultiPolygon",
        coordinates: mapDenseArray(g.coordinates, (p) =>
          mapDenseArray(p, cleanRing)
        ),
      };
  }
}

function validatePosition(pos: unknown): Position {
  if (!Array.isArray(pos) || pos.length < 2) throw new Error(INVALID_COORDS);
  for (let i = 0; i < pos.length; i++) {
    const v: unknown = pos[i];
    if (!(i in pos) || typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error(INVALID_COORDS);
    }
  }
  return pos as Position;
}

function isPointOnSegmentND(b: Position, a: Position, c: Position): boolean {
  if (coordsExactEqual(a, b) || coordsExactEqual(b, c)) return true;
  const dim = a.length;
  if (b.length !== dim || c.length !== dim) return false;
  if (comparePositionsLex(a, c) > 0) [a, c] = [c, a];

  let drive = -1;
  let maxSpan = -1;
  for (let d = 0; d < dim; d++) {
    const lo = Math.min(a[d], c[d]);
    const hi = Math.max(a[d], c[d]);
    if (b[d] < lo || b[d] > hi) return false;
    if (a[d] !== c[d] && hi - lo > maxSpan) {
      maxSpan = hi - lo;
      drive = d;
    }
  }
  if (drive === -1) return true;
  const du = b[drive] - a[drive];
  const dv = c[drive] - a[drive];
  for (let d = 0; d < dim; d++) {
    if (d === drive || (a[d] === b[d] && b[d] === c[d])) continue;
    if (du * (c[d] - a[d]) !== (b[d] - a[d]) * dv) return false;
  }
  return true;
}

function cleanLineND(rawLine: unknown, isPolygon: boolean): Position[] {
  const points = mapDenseArray(rawLine, validatePosition);
  const len = points.length;
  if (isPolygon) {
    if (len < 4) throw new Error("invalid polygon, fewer than 4 points");
    if (!coordsExactEqual(points[0], points[len - 1])) {
      throw new Error("invalid polygon, first and last points not equal");
    }
  } else if (len <= 2) {
    return points.map((p) => p.slice());
  }

  const cleaned: Position[] = [points[0].slice()];
  let a = 0;
  let b = 1;
  for (let c = 2; c < len; c++) {
    if (isPointOnSegmentND(points[b], points[a], points[c])) {
      b = c;
    } else {
      cleaned.push(points[b].slice());
      a = b;
      b++;
      c = b;
    }
  }
  cleaned.push(points[b].slice());

  if (isPolygon && cleaned.length < 4) {
    throw new Error("invalid polygon, fewer than 4 points");
  }
  if (!isPolygon && !isClosedCurve(cleaned)) return cleaned;

  const open = cleaned.slice(0, -1);
  const minLen = isPolygon ? 3 : 4;
  while (open.length >= minLen) {
    const n = open.length;
    if (isPointOnSegmentND(open[0], open[n - 1], open[1])) open.shift();
    else if (isPointOnSegmentND(open[n - 1], open[n - 2], open[0])) open.pop();
    else break;
  }
  if (isPolygon && open.length < 3) {
    throw new Error("invalid polygon, fewer than 4 points");
  }
  open.push(open[0].slice());
  return open;
}

function isClosedCurve(coords: Position[]): boolean {
  return (
    coords.length >= 4 && coordsExactEqual(coords[0], coords[coords.length - 1])
  );
}

function coordsExactEqual(c1: Position, c2: Position): boolean {
  return c1.length === c2.length && c1.every((v, i) => v === c2[i]);
}

function coordsEqual(c1: Position, c2: Position, tol: number): boolean {
  return (
    c1.length === c2.length &&
    c1.every((v, i) => v === c2[i] || (tol !== 0 && Math.abs(v - c2[i]) < tol))
  );
}

function comparePositionsLex(a: Position, b: Position): number {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

function comparePositionArraysLex(a: Position[], b: Position[]): number {
  if (a.length !== b.length) return b.length - a.length;
  for (let i = 0; i < a.length; i++) {
    const cmp = comparePositionsLex(a[i], b[i]);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

function bboxesWithinTol(p1: Position[], p2: Position[], tol: number): boolean {
  const dim = p1[0].length;
  if (
    dim < 2 ||
    p1.some((p) => p.length !== dim) ||
    p2.some((p) => p.length !== dim)
  ) {
    return false;
  }
  for (let d = 0; d < dim; d++) {
    let min1 = Infinity;
    let max1 = -Infinity;
    let min2 = Infinity;
    let max2 = -Infinity;
    for (const p of p1) {
      if (p[d] < min1) min1 = p[d];
      if (p[d] > max1) max1 = p[d];
    }
    for (const p of p2) {
      if (p[d] < min2) min2 = p[d];
      if (p[d] > max2) max2 = p[d];
    }
    if (!(Math.abs(min1 - min2) < tol && Math.abs(max1 - max2) < tol)) {
      return false;
    }
  }
  return true;
}

function distWithinTol(a: Position, b: Position, tol: number): boolean {
  if (a.length !== b.length) return false;
  let sumSq = 0;
  for (let k = 0; k < a.length; k++) {
    const d = a[k] - b[k];
    if (!(Math.abs(d) < tol)) return false;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq) < tol;
}

function curveVertexEqual(a: Position, b: Position, tol: number): boolean {
  return tol === 0 ? coordsExactEqual(a, b) : distWithinTol(a, b, tol);
}

// Strict open parameter interval (lo, hi) in [0, 1] along segment a -> c where
// ||a + t*(c - a) - p||_2 < tol, using -Infinity/+Infinity when a/c is strictly inside.
function segmentFreeInterval(
  p: Position,
  a: Position,
  c: Position,
  tol: number,
  out: [number, number]
): boolean {
  const dim = a.length;
  if (p.length !== dim || c.length !== dim) return false;
  let swapped = false;
  if (comparePositionsLex(a, c) > 0) {
    [a, c] = [c, a];
    swapped = true;
  }
  const inA = distWithinTol(p, a, tol);
  const inC = distWithinTol(p, c, tol);
  if (inA && inC) {
    out[0] = -Infinity;
    out[1] = Infinity;
    return true;
  }

  let lenSq = 0;
  let dot = 0;
  for (let k = 0; k < dim; k++) {
    const dk = c[k] - a[k];
    lenSq += dk * dk;
    dot += (p[k] - a[k]) * dk;
  }
  if (lenSq === 0 || !Number.isFinite(lenSq)) return false;

  const t0 = dot / lenSq;
  const ref = t0 > 0.5 ? c : a;
  const tRef = t0 > 0.5 ? t0 - 1 : t0;
  let dPerpSq = 0;
  for (let k = 0; k < dim; k++) {
    const r = p[k] - ref[k] - tRef * (c[k] - a[k]);
    dPerpSq += r * r;
  }
  let dPerp = Math.sqrt(dPerpSq);
  if (!(dPerp < tol)) {
    if (!inA && !inC) return false;
    dPerp = tol;
  }

  const dt = Math.sqrt(((tol - dPerp) * (tol + dPerp)) / lenSq);
  const lo = inA ? -Infinity : Math.max(0, Math.min(1, t0 - dt));
  const hi = inC ? Infinity : Math.max(0, Math.min(1, t0 + dt));
  if (!(lo < hi)) return false;

  out[0] = swapped ? (inC ? -Infinity : 1 - hi) : lo;
  out[1] = swapped ? (inA ? Infinity : 1 - lo) : hi;
  return true;
}

function propagateFreeSpace(
  p: Position[],
  q: Position[],
  qMod: number,
  maxJ: number,
  tol: number,
  curLo: Float64Array,
  firstJ: number,
  lastJ: number
): { lo: Float64Array; firstJ: number; lastJ: number } | null {
  let nxtLo: Float64Array = new Float64Array(maxJ + 1);
  const iv: [number, number] = [0, 0];
  for (let i = 0; i < p.length - 1; i++) {
    let nextFirst = -1;
    let nextLast = -1;
    let botLo = Infinity;
    for (let j = firstJ; j <= maxJ; j++) {
      const lLo = j <= lastJ ? curLo[j] : Infinity;
      if (lLo === Infinity && botLo === Infinity) {
        if (j > lastJ) break;
        nxtLo[j] = Infinity;
        continue;
      }
      const qj = q[j % qMod];
      const qj1 = q[(j + 1) % qMod];
      const rLo = segmentFreeInterval(p[i + 1], qj, qj1, tol, iv)
        ? botLo < Infinity
          ? iv[0]
          : Math.max(lLo, iv[0])
        : Infinity;
      nxtLo[j] = rLo < iv[1] ? rLo : Infinity;
      if (nxtLo[j] < Infinity) {
        if (nextFirst === -1) nextFirst = j;
        nextLast = j;
      }
      const tLo =
        j < maxJ && segmentFreeInterval(qj1, p[i], p[i + 1], tol, iv)
          ? lLo < Infinity
            ? iv[0]
            : Math.max(botLo, iv[0])
          : Infinity;
      botLo = tLo < iv[1] ? tLo : Infinity;
    }
    if (nextFirst === -1) return null;
    [curLo, nxtLo] = [nxtLo, curLo];
    firstJ = nextFirst;
    lastJ = nextLast;
  }
  return { lo: curLo, firstJ, lastJ };
}

function canonicalizeRingOpen(open: Position[]): Position[] {
  const m = open.length;
  let bestS = 0;
  let bestD = 1;
  for (let s = 0; s < m; s++) {
    for (const d of [1, -1]) {
      for (let i = 0; i < m; i++) {
        const cmp = comparePositionsLex(
          open[(s + d * i + m) % m],
          open[(bestS + bestD * i + m) % m]
        );
        if (cmp !== 0) {
          if (cmp < 0) [bestS, bestD] = [s, d];
          break;
        }
      }
    }
  }
  return open.map((_, i) => open[(bestS + bestD * i + m) % m]);
}

function frechetOpenOneDir(p: Position[], q: Position[], tol: number): boolean {
  const n = q.length - 1;
  if (
    !distWithinTol(p[0], q[0], tol) ||
    !distWithinTol(p[p.length - 1], q[n], tol)
  ) {
    return false;
  }
  const initLo = new Float64Array(n).fill(Infinity);
  const iv: [number, number] = [0, 0];
  let lastJ = -1;
  for (let j = 0; j < n; j++) {
    if (
      !segmentFreeInterval(p[0], q[j], q[j + 1], tol, iv) ||
      iv[0] !== -Infinity
    ) {
      break;
    }
    initLo[j] = -Infinity;
    lastJ = j;
    if (iv[1] !== Infinity) break;
  }
  if (lastJ === -1) return false;
  const res = propagateFreeSpace(p, q, n + 1, n - 1, tol, initLo, 0, lastJ);
  return res !== null && res.lastJ === n - 1;
}

function frechetOpenLessThan(
  p1: Position[],
  p2: Position[],
  tol: number
): boolean {
  if (p1.length < 2 || p2.length < 2 || !bboxesWithinTol(p1, p2, tol)) {
    return false;
  }
  const canon = (line: Position[]) => {
    const rev = line.slice().reverse();
    return comparePositionArraysLex(rev, line) < 0 ? rev : line;
  };
  let p = canon(p1);
  let q = canon(p2);
  if (comparePositionArraysLex(p, q) > 0) [p, q] = [q, p];
  return (
    frechetOpenOneDir(p, q, tol) ||
    frechetOpenOneDir(p, q.slice().reverse(), tol)
  );
}

function frechetClosedOneDir(
  p: Position[],
  q: Position[],
  tol: number
): boolean {
  const n = q.length - 1;
  const edgeLo = new Float64Array(n);
  const edgeHi = new Float64Array(n).fill(-1);
  const iv: [number, number] = [0, 0];
  for (let j = 0; j < n; j++) {
    if (segmentFreeInterval(p[0], q[j], q[(j + 1) % n], tol, iv)) {
      edgeLo[j] = iv[0];
      edgeHi[j] = iv[1];
    }
  }

  const initLo = new Float64Array(2 * n);
  for (let rStart = 0; rStart < n; rStart++) {
    if (edgeHi[rStart] < 0) continue;
    let rEnd = rStart;
    while (
      rEnd + 1 < n &&
      edgeHi[rEnd] === Infinity &&
      edgeLo[rEnd + 1] === -Infinity
    ) {
      rEnd++;
    }
    let curJ = rStart;
    let curLo = edgeLo[rStart];
    const maxJ = rEnd + n;

    while (true) {
      initLo.fill(Infinity, curJ, maxJ + 1);
      initLo[curJ] = curLo;
      let lastJ = curJ;
      while (lastJ < maxJ && edgeHi[lastJ % n] === Infinity) {
        const jm = (lastJ + 1) % n;
        if (edgeHi[jm] < 0 || edgeLo[jm] !== -Infinity) break;
        initLo[++lastJ] = -Infinity;
      }

      const res = propagateFreeSpace(p, q, n, maxJ, tol, initLo, curJ, lastJ);
      if (res === null) break;
      let foundJ = Math.max(res.firstJ, rStart + n);
      while (foundJ <= res.lastJ && res.lo[foundJ] === Infinity) foundJ++;
      if (foundJ > res.lastJ) break;

      const nextJ = foundJ - n;
      const nextLo = res.lo[foundJ];
      if (nextJ < curJ || (nextJ === curJ && nextLo <= curLo)) return true;
      curJ = nextJ;
      curLo = nextLo;
    }
    rStart = rEnd;
  }
  return false;
}

function frechetClosedLessThan(
  r1: Position[],
  r2: Position[],
  tol: number
): boolean {
  if (
    !isClosedCurve(r1) ||
    !isClosedCurve(r2) ||
    !bboxesWithinTol(r1, r2, tol)
  ) {
    return false;
  }
  let p = r1;
  let q = r2;
  if (
    r1.length < r2.length ||
    (r1.length === r2.length &&
      comparePositionArraysLex(
        canonicalizeRingOpen(r1.slice(0, -1)),
        canonicalizeRingOpen(r2.slice(0, -1))
      ) > 0)
  ) {
    [p, q] = [r2, r1];
  }
  return (
    frechetClosedOneDir(p, q, tol) ||
    frechetClosedOneDir(p, q.slice().reverse(), tol)
  );
}

function compareRingsDirect(
  r1: Position[],
  r2: Position[],
  tol: number
): boolean {
  if (r1.length !== r2.length) return false;
  const m = r1.length - 1;
  if (m <= 0) return r1.length === 0 || curveVertexEqual(r1[0], r2[0], tol);
  for (let s = 0; s < m; s++) {
    if (!curveVertexEqual(r1[0], r2[s], tol)) continue;
    for (const dir of [1, -1]) {
      let ok = true;
      for (let i = 1; i < m && ok; i++) {
        ok = curveVertexEqual(r1[i], r2[(s + dir * i + m) % m], tol);
      }
      if (ok) return true;
    }
  }
  return false;
}

function compareRings(r1: Position[], r2: Position[], tol: number): boolean {
  return (
    compareRingsDirect(r1, r2, tol) ||
    (tol !== 0 && frechetClosedLessThan(r1, r2, tol))
  );
}

function compareLineStrings(
  p1: Position[],
  p2: Position[],
  tol: number
): boolean {
  const len = p1.length;
  if (len === p2.length) {
    if (
      len === 0 ||
      p1.every((v, i) => curveVertexEqual(v, p2[i], tol)) ||
      p1.every((v, i) => curveVertexEqual(v, p2[len - 1 - i], tol)) ||
      (isClosedCurve(p1) &&
        isClosedCurve(p2) &&
        compareRingsDirect(p1, p2, tol))
    ) {
      return true;
    }
  }
  if (tol === 0) return false;
  return isClosedCurve(p1) && isClosedCurve(p2)
    ? frechetClosedLessThan(p1, p2, tol)
    : frechetOpenLessThan(p1, p2, tol);
}

function comparePolygons(
  p1: Position[][],
  p2: Position[][],
  tol: number
): boolean {
  if (p1.length !== p2.length) return false;
  if (p1.length === 0) return true;
  if (!compareRings(p1[0], p2[0], tol)) return false;
  const ringEq = (a: Position[], b: Position[]) => compareRings(a, b, tol);
  return p1.length === 1 || matchUnordered(p1.slice(1), p2.slice(1), ringEq);
}

function matchUnordered<T>(
  list1: T[],
  list2: T[],
  itemEqual: (a: T, b: T) => boolean
): boolean {
  const n = list1.length;
  if (n !== list2.length) return false;
  if (n <= 1) return n === 0 || itemEqual(list1[0], list2[0]);

  const matchL = new Int32Array(n).fill(-1);
  const matchR = new Int32Array(n).fill(-1);
  let matched = 0;
  for (let i = 0; i < n; i++) {
    if (itemEqual(list1[i], list2[i])) {
      matchL[i] = matchR[i] = i;
      matched++;
    }
  }
  if (matched === n) return true;

  const cache = n <= 256 ? new Uint8Array(n * n) : null;
  const hasEdge = (u: number, v: number): boolean => {
    if (!cache) return itemEqual(list1[u], list2[v]);
    const idx = u * n + v;
    if (cache[idx]) return cache[idx] === 2;
    const eq = itemEqual(list1[u], list2[v]);
    cache[idx] = eq ? 2 : 1;
    return eq;
  };

  // Exact augmenting-path maximum bipartite matching (Kuhn's algorithm).
  const visited = new Int32Array(n);
  let stamp = 0;
  const augment = (u: number): boolean => {
    for (let v = 0; v < n; v++) {
      if (visited[v] === stamp || !hasEdge(u, v)) continue;
      visited[v] = stamp;
      if (matchR[v] === -1 || augment(matchR[v])) {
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
    if (!augment(u)) return false;
  }
  return true;
}

function compareCleanedGeometries(
  a: CleanedGeometry,
  b: CleanedGeometry,
  tol: number
): boolean {
  if (a.type !== b.type) return false;
  const ptEq = (x: Position, y: Position) => coordsEqual(x, y, tol);
  const lineEq = (x: Position[], y: Position[]) =>
    compareLineStrings(x, y, tol);
  const polyEq = (x: Position[][], y: Position[][]) =>
    comparePolygons(x, y, tol);
  const geomEq = (x: CleanedGeometry, y: CleanedGeometry) =>
    compareCleanedGeometries(x, y, tol);

  if (a.type === "Null") return true;
  if (a.type === "Point" && b.type === "Point") {
    return ptEq(a.coordinates, b.coordinates);
  }
  if (a.type === "MultiPoint" && b.type === "MultiPoint") {
    return matchUnordered(a.coordinates, b.coordinates, ptEq);
  }
  if (a.type === "LineString" && b.type === "LineString") {
    return lineEq(a.coordinates, b.coordinates);
  }
  if (a.type === "MultiLineString" && b.type === "MultiLineString") {
    return matchUnordered(a.coordinates, b.coordinates, lineEq);
  }
  if (a.type === "Polygon" && b.type === "Polygon") {
    return polyEq(a.coordinates, b.coordinates);
  }
  if (a.type === "MultiPolygon" && b.type === "MultiPolygon") {
    return matchUnordered(a.coordinates, b.coordinates, polyEq);
  }
  if (a.type === "GeometryCollection" && b.type === "GeometryCollection") {
    return matchUnordered(a.geometries, b.geometries, geomEq);
  }
  return false;
}

export { booleanEqual };
export default booleanEqual;
