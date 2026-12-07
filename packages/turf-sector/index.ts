import { Feature, Polygon, GeoJsonProperties, Position } from "geojson";
import { circle } from "@turf/circle";
import { lineArc } from "@turf/line-arc";
import { Units, Coord, lengthToRadians, polygon } from "@turf/helpers";
import { getCoord } from "@turf/invariant";

const [RAD, HPI, EPS] = [Math.PI / 180, Math.PI / 2, 1e-12];
const isFin = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const clampLat = (v: number): number => (v < -90 ? -90 : v > 90 ? 90 : v);
// Normalize degrees into [0, 360), snapping -0 and float64 360 to 0.
const mod360 = (a: number): number => {
  const b = a % 360;
  const r = b < 0 ? b + 360 : b;
  return r === 360 || r === 0 ? 0 : r;
};
const normLon = (l: number): number => mod360(l + 180) - 180;

// Build a valid polygon for polar-centered or pole-reaching/crossing sectors.
function poleSector(
  c: Position,
  rRad: number,
  a1: number,
  a2: number,
  steps: number,
  props: GeoJsonProperties
): Feature<Polygon> {
  const ring: Position[] = [];
  let lon0 = NaN;
  const push = (lon: number, lat: number): void => {
    while (ring.length >= 2 && (lon === lon0 + 180 || lon === lon0 - 180)) {
      const [a, b] = [ring[ring.length - 2], ring[ring.length - 1]];
      if (a[0] !== lon || b[0] !== lon || b[1] > a[1] === lat > b[1]) break;
      ring.pop();
    }
    const prev = ring[ring.length - 1];
    if (!prev || prev[0] !== lon || prev[1] !== lat)
      ring.push(c[2] !== undefined ? [lon, lat, c[2]] : [lon, lat]);
  };
  const poleEdge = (a: number, b: number, y: number): void => {
    const n = Math.max(1, Math.ceil(Math.abs(b - a) / 90));
    for (let i = 0; i <= n; i++) push(i === n ? b : a + ((b - a) * i) / n, y);
  };
  const [rDeg, end] = [rRad / RAD, a1 < a2 ? a2 : a2 + 360];
  if (Math.abs(c[1]) === 90) {
    const [p, span] = [c[1] > 0 ? 1 : -1, end - a1];
    const [pLat, aLat] = [90 * p, clampLat(p * (90 - rDeg))];
    const mid = normLon(c[0] + (p > 0 ? 180 - a1 - span / 2 : a1 + span / 2));
    const [l0, l1] = [mid + (p * span) / 2, mid - (p * span) / 2];
    const n = Math.max(steps, Math.ceil(span / 120));
    const dl = (l1 - l0) / n;
    push(l0, pLat);
    for (let i = 0; i <= n; i++) push(i === n ? l1 : l0 + dl * i, aLat);
    poleEdge(l1, l0, pLat);
    if (ring.length < 4) ring.push(ring[0].slice());
    const [lo, hi] = l0 < l1 ? [l0, l1] : [l1, l0];
    const [w, e] = [normLon(lo), normLon(hi)];
    if ((lo < -180 || hi > 180) && w > e)
      return polygon([ring], props, {
        bbox: [w, Math.min(aLat, pLat), e, Math.max(aLat, pLat)],
      });
    return polygon([ring], props);
  }

  lon0 = Math.abs(c[0]) <= 180 ? c[0] : normLon(c[0]);
  const [lat0, latRad] = [c[1], c[1] * RAD];
  const crossN = latRad + rRad > HPI + EPS;
  const crossS = rRad - latRad > HPI + EPS;
  const [colat, maxT] = [(90 - Math.abs(lat0)) * RAD, Math.min(0.2, rRad / 8)];
  const [c1, s1] = [Math.sin(colat), (lat0 < 0 ? -1 : 1) * Math.cos(colat)];
  const phiN = crossN ? clampLat(180 - lat0 - rDeg) : 90;
  const phiS = crossS ? clampLat(-180 - lat0 + rDeg) : -90;
  const pushRel = (p: [number, number]): void => push(lon0 + p[0], p[1]);
  const dest = (d: number, brg: number): [number, number] => {
    const a = mod360(brg);
    if (a === 0 || a === 180) return [0, clampLat(lat0 + (a ? -d : d) / RAD)];
    const q = a <= 90 ? a : a < 180 ? 180 - a : a <= 270 ? a - 180 : 360 - a;
    const [sd, cd] = [Math.sin(d), Math.cos(d)];
    const cb = (a <= 90 || a > 270 ? 1 : -1) * Math.cos(q * RAD);
    const [z, x] = [s1 * cd + c1 * sd * cb, c1 * cd - s1 * sd * cb];
    const y = sd * (a < 180 ? 1 : -1) * Math.sin(q * RAD);
    const col2 = Math.atan2(Math.hypot(x, y), Math.abs(z)) / RAD;
    const raw = clampLat((z < 0 ? -1 : 1) * (90 - col2));
    const lat = d === rRad ? Math.min(phiN, Math.max(phiS, raw)) : raw;
    return [Math.atan2(y, x) / RAD, lat];
  };
  const radial = (brg: number, rev: boolean): void => {
    if ((brg === 0 && crossN) || (brg === 180 && crossS)) {
      const isN = brg === 0;
      const seam = lon0 + (isN !== rev ? 180 : -180);
      const phi = isN ? phiN : phiS;
      if (rev) push(seam, phi);
      poleEdge(rev ? seam : lon0, rev ? lon0 : seam, isN ? 90 : -90);
      if (!rev) push(seam, phi);
    } else if (brg === 0 || brg === 180) {
      if (!rev) pushRel(dest(rRad, brg));
    } else {
      const sub = (a: number[], b: number[], d: number): void => {
        const big = Math.abs(b[0] - a[0]) > maxT || Math.abs(b[1] - a[1]) > 45;
        if (d < 18 && big) {
          const m = 0.5 * (a[0] + b[0]);
          const pm = [m, ...dest(m, brg)];
          sub(a, pm, d + 1);
          sub(pm, b, d + 1);
        } else push(lon0 + b[1], b[2]);
      };
      const ePt = [rRad, ...dest(rRad, brg)];
      sub(rev ? ePt : [0, 0, lat0], rev ? [0, 0, lat0] : ePt, 0);
    }
  };

  push(lon0, lat0);
  radial(a1, false);
  const endCut = (a2 === 0 && crossN) || (a2 === 180 && crossS);
  for (let i = 1, prev = a1; i <= steps; i++) {
    const al = i === steps ? end : a1 + ((end - a1) * i) / steps;
    if (al === prev) continue;
    let hit = false;
    let ev = Math.floor(prev / 180) * 180 + 180;
    for (; ev <= al && (ev < end || a2 > (ev === 360 ? 0 : 180)); ev += 180) {
      const isN = ev === 360;
      if ((isN ? latRad + rRad : rRad - latRad) < HPI - EPS) continue;
      if (isN ? crossN : crossS) {
        const [s, phi] = isN ? [-180, phiN] : [180, phiS];
        if (Math.abs(lon0 + s - ring[ring.length - 1][0]) >= 180)
          pushRel(dest(rRad, 0.5 * (prev + ev)));
        push(lon0 + s, phi);
        poleEdge(lon0 + s, lon0 - s, isN ? 90 : -90);
        push(lon0 - s, phi);
      } else push(lon0, isN ? 90 : -90);
      prev = ev;
      if (ev === al) hit = true;
    }
    if (!hit) {
      const p: [number, number] =
        al === end && endCut
          ? [a2 === 0 ? -180 : 180, a2 === 0 ? phiN : phiS]
          : dest(rRad, al === end ? a2 : al);
      if (Math.abs(lon0 + p[0] - ring[ring.length - 1][0]) >= 180)
        pushRel(dest(rRad, 0.5 * (prev + al)));
      pushRel(p);
    }
    prev = al;
  }
  radial(a2, true);
  push(ring[0][0], ring[0][1]);
  return polygon([ring], props);
}

/**
 * Creates a circular sector of a circle of given radius and center {@link Point},
 * between (clockwise) bearing1 and bearing2; 0 bearing is North of center point, positive clockwise.
 *
 * @function
 * @param {Coord} center center point
 * @param {number} radius radius of the circle
 * @param {number} bearing1 angle, in decimal degrees, of the first radius of the sector
 * @param {number} bearing2 angle, in decimal degrees, of the second radius of the sector
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units='kilometers'] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}
 * @param {number} [options.steps=64] number of steps
 * @param {Properties} [options.properties={}] Translate properties to Feature Polygon
 * @returns {Feature<Polygon>} sector polygon
 * @example
 * var center = turf.point([-75, 40]);
 * var radius = 5;
 * var bearing1 = 25;
 * var bearing2 = 45;
 *
 * var sector = turf.sector(center, radius, bearing1, bearing2);
 *
 * //addToMap
 * var addToMap = [center, sector];
 */
function sector(
  center: Coord,
  radius: number,
  bearing1: number,
  bearing2: number,
  options: {
    steps?: number;
    units?: Units;
    properties?: GeoJsonProperties;
  } = {}
): Feature<Polygon> {
  if (!isObj(options)) throw new Error("options is invalid");
  if (!center) throw new Error("center is required");
  if (!isFin(radius) || radius <= 0) throw new Error("radius is invalid");
  if (!isFin(bearing1) || !isFin(bearing2)) throw new Error("invalid bearing");
  const raw = getCoord(center);
  const c: Position = raw.slice(0, raw[2] !== undefined ? 3 : 2);
  if (c.length < 2 || !c.every(isFin) || Math.abs(c[1]) > 90)
    throw new Error("center is invalid");
  const { units, steps = 64, properties: optP } = options;
  const rRad = lengthToRadians(radius, units);
  if (!isFin(rRad) || rRad >= Math.PI - EPS)
    throw new Error("radius too large");
  const [a1, a2] = [mod360(bearing1), mod360(bearing2)];
  if (!Number.isInteger(steps) || steps < (a1 === a2 ? 3 : 1) || steps > 1e6)
    throw new Error("steps is invalid");
  if (optP != null && !isObj(optP)) throw new Error("properties is invalid");
  const featP =
    !Array.isArray(center) && center.type === "Feature" ? center.properties : 0;
  const srcP = optP !== undefined ? optP : featP;
  const props: GeoJsonProperties = isObj(srcP) ? { ...srcP } : {};
  if (a1 === a2) return circle(c, radius, { steps, units, properties: props });
  if (Math.abs(c[1]) * RAD + rRad >= HPI - EPS)
    return poleSector(c, rRad, a1, a2, steps, props);
  const arc = lineArc(c, radius, a1, a2, { steps, units });
  return polygon([[c.slice(), ...arc.geometry.coordinates, c.slice()]], props);
}

export { sector };
export default sector;
