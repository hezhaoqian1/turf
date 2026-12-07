// Taken from http://geomalgorithms.com/a02-_lines.html
import { Feature, LineString, Position } from "geojson";
import {
  azimuthToBearing,
  convertLength,
  Coord,
  isObject,
  Units,
} from "@turf/helpers";
import { nearestPointOnLine } from "@turf/nearest-point-on-line";
import { featureOf } from "@turf/invariant";

const { abs, min, max } = Math;
const [DEG2RAD, PHI_INV] = [Math.PI / 180, 0.6180339887498949];

/**
 * Calculates the distance between a given point and the nearest point on a
 * line. Sometimes referred to as the cross track distance.
 *
 * @function
 * @param {Feature<Point>|Array<number>} pt Feature or Geometry
 * @param {Feature<LineString>} line GeoJSON Feature or Geometry
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units="kilometers"] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}
 * @param {string} [options.method="geodesic"] whether to calculate the distance based on geodesic (spheroid) or
 * planar (flat) method. Valid options are 'geodesic' or 'planar'.
 * @returns {number} distance between point and line
 * @example
 * var pt = turf.point([0, 0]);
 * var line = turf.lineString([[1, 1],[-1, 1]]);
 *
 * var distance = turf.pointToLineDistance(pt, line, {units: 'miles'});
 * //=69.11854715938406
 */
function pointToLineDistance(
  pt: Coord,
  line: Feature<LineString> | LineString,
  options: { units?: Units; method?: "geodesic" | "planar" } = {}
): number {
  if (!isObject(options)) throw new Error("options must be an object");
  const method = options.method === undefined ? "geodesic" : options.method;
  if (method !== "geodesic" && method !== "planar")
    throw new Error("method must be 'geodesic' or 'planar'");
  const units = options.units === undefined ? "kilometers" : options.units;
  convertLength(0, "degrees", units);
  if (!pt) throw new Error("pt is required");
  let p: Position;
  if (Array.isArray(pt)) p = pt;
  else if (typeof pt === "object" && pt.type === "Point") p = pt.coordinates;
  else {
    featureOf(pt, "Point", "point");
    p = pt.geometry.coordinates;
  }
  assertPos(p);
  if (!line) throw new Error("line is required");
  let coords: Position[];
  let am: [number, number] | null | undefined;
  if (Array.isArray(line)) coords = line as Position[];
  else if (typeof line === "object" && line.type === "LineString") {
    coords = line.coordinates;
    am = parseAmBBox(line.bbox);
  } else {
    featureOf(line, "LineString", "line");
    coords = line.geometry.coordinates;
    am = parseAmBBox(line.geometry.bbox);
    if (am === undefined) am = parseAmBBox(line.bbox);
  }
  if (!Array.isArray(coords) || coords.length < 2)
    throw new Error("LineString coordinates must have at least 2 positions");
  for (let i = 0; i < coords.length; i++) assertPos(coords[i]);
  let dist = Infinity;
  if (method === "geodesic") {
    const geom: LineString = { type: "LineString", coordinates: coords };
    dist = nearestPointOnLine(geom, p, { units: "degrees" }).properties
      .pointDistance;
  } else {
    const segs =
      am && coords.every((c) => fitsAm(c[0], am[0], am[1]))
        ? coords.map((c) => (c[0] <= am[1] ? [c[0] + 360, c[1]] : c))
        : coords;
    for (let i = 0; i < segs.length - 1; i++) {
      const d = planarSegDeg(p, segs[i], segs[i + 1]);
      if (d < dist) dist = d;
      if (dist === 0) break;
    }
  }
  return convertLength(dist || 0, "degrees", units) || 0;
}

function assertPos(pos: unknown): void {
  if (!Array.isArray(pos) || pos.length < 2)
    throw new Error("coordinates must contain valid positions");
  for (let i = 0; i < pos.length; i++)
    if (typeof pos[i] !== "number" || !Number.isFinite(pos[i]))
      throw new Error("coordinates must contain finite numbers");
}
// Parse RFC 7946 §5.2 bbox: [minX, maxX] if AM, null if regular, undefined if invalid.
function parseAmBBox(b: unknown): [number, number] | null | undefined {
  if (!Array.isArray(b) || (b.length !== 4 && b.length !== 6)) return;
  const v = b.length === 6 ? [b[0], b[1], b[3], b[4]] : b;
  if (v.some((n) => typeof n !== "number" || !Number.isFinite(n))) return;
  const [x0, y0, x1, y1] = v as number[];
  if (y0 > y1 || (x0 > x1 && (abs(x0) > 180 || abs(x1) > 180))) return;
  return x0 > x1 ? [x0, x1] : null;
}
function fitsShift(x: number, b: number, s: number, le: boolean): boolean {
  const sum = b + s;
  if (x !== sum) return le ? x < sum : x > sum;
  const v = sum - b;
  return le ? b - (sum - v) + (s - v) >= 0 : b - (sum - v) + (s - v) <= 0;
}
const fitsAm = (x: number, x0: number, x1: number) =>
  (x >= x0 && fitsShift(x, x1, 360, true)) ||
  (x <= x1 && fitsShift(x, x0, -360, false));

function wrapLon(lon1: number, lon2: number): number {
  const raw = lon2 - lon1;
  if (raw >= -180 && raw <= 180) return raw || 0;
  const d = Number.isFinite(raw) ? raw : (lon2 % 360) - (lon1 % 360);
  return azimuthToBearing(d) || 0;
}
const cosAbs = (a: number) =>
  a > 45 ? Math.sin((90 - a) * DEG2RAD) : Math.cos(a * DEG2RAD);
const psi = (a: number) =>
  (a < 0 ? 1 : -1) * Math.log(Math.tan((90 - abs(a)) * 0.5 * DEG2RAD));

// Spherical rhumb distance (deg), cancellation-free near dy = 0 and exact at +-90 poles.
function rhumbDeg(y1: number, y2: number, x1: number, x2: number): number {
  const dy = y2 - y1;
  const dx = abs(wrapLon(x1, x2));
  if (!dx || abs(y1) >= 90 || abs(y2) >= 90) return abs(dy);
  const dPhi = dy * DEG2RAD;
  let q = cosAbs(abs(y1));
  if (dy !== 0) {
    const u = Math.sin(dPhi * 0.5) / cosAbs(abs(y1 + y2) * 0.5);
    q = dPhi / (abs(u) < 0.5 ? 2 * Math.atanh(u) : psi(y2) - psi(y1));
  }
  return Math.hypot(dPhi, q * dx * DEG2RAD) / DEG2RAD;
}

function minSeg(f: (t: number) => number, a: number, b: number): number {
  let [c, d] = [b - PHI_INV * (b - a), a + PHI_INV * (b - a)];
  let [fc, fd] = [f(c), f(d)];
  for (let i = 0; i < 52; i++) {
    if (fc < fd) {
      [b, d, fd] = [d, c, fc];
      fc = f((c = b - PHI_INV * (b - a)));
    } else {
      [a, c, fc] = [c, d, fd];
      fd = f((d = a + PHI_INV * (b - a)));
    }
  }
  return fc < fd ? fc : fd;
}

// Minimum rhumb distance (deg) from p to unwrapped planar (lon, lat) segment ab.
function planarSegDeg(p: Position, a: Position, b: Position): number {
  if (a[1] > b[1]) [a, b] = [b, a];
  const [ax, ay, bx, by, px, py] = [a[0], a[1], b[0], b[1], p[0], p[1]];
  const [dx, dy] = [bx - ax, by - ay];
  if (!Number.isFinite(dx) || !Number.isFinite(dy))
    return py < ay ? ay - py : py > by ? py - by : 0;
  const absX = abs(dx);
  let best = min(rhumbDeg(py, ay, px, ax), rhumbDeg(py, by, px, bx));
  if (dy === 0) {
    const loX = min(ax, bx);
    const o = wrapLon(loX, px);
    if (absX >= 360 || (px >= loX && px <= max(ax, bx))) return abs(py - ay);
    return (o < 0 ? o + 360 : o) <= absX ? abs(py - ay) : best;
  }
  const tLat = (py - ay) / dy;
  if (tLat > 0 && tLat < 1) {
    best = min(best, rhumbDeg(py, py, px, ax + tLat * dx));
    if (best === 0) return 0;
  }
  if (absX >= 360) {
    const tc = min(1, max(0, tLat));
    const step = 360 / absX;
    const d0 = wrapLon(ax + tc * dx, px) / dx;
    const latC = tc === 0 ? ay : tc === 1 ? by : ay + tc * dy;
    for (const dt of [d0, d0 - step, d0 + step])
      if (dt > -tc && dt < 1 - tc) best = min(best, abs(latC + dt * dy - py));
    if (absX > 1e12) return best;
  }
  const eps = 1e-12 * (absX > 360 ? 360 / absX : 1);
  const lo = max(0, (py - best - ay) / dy - eps);
  const hi = min(1, (py + best - ay) / dy + eps);
  if (lo >= hi) return best;
  const evalT = (t: number) => rhumbDeg(py, ay + t * dy, px, ax + t * dx);
  const span = hi - lo;
  const n = min(16, max(dy * span > 10 ? 8 : 4, Math.ceil((absX * span) / 45)));
  const dt = span / n;
  for (let i = 0; i < n; i++) {
    const s0 = lo + i * dt;
    const s1 = i === n - 1 ? hi : s0 + dt;
    const u0 = wrapLon(px, ax + s0 * dx);
    const u1 = u0 + dt * dx;
    let tc = -1;
    if (u1 > 180) tc = s0 + (180 - u0) / dx;
    else if (u1 < -180) tc = s0 - (180 + u0) / dx;
    if (tc > s0 && tc < s1)
      best = min(best, minSeg(evalT, s0, tc), minSeg(evalT, tc, s1));
    else best = min(best, minSeg(evalT, s0, s1));
  }
  return best;
}

export { pointToLineDistance };
export default pointToLineDistance;
