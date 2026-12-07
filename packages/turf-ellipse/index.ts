import {
  polygon,
  isObject,
  Coord,
  Units,
  point,
  lengthToRadians,
  radiansToDegrees,
} from "@turf/helpers";
import { destination } from "@turf/destination";
import { transformRotate } from "@turf/transform-rotate";
import { getCoord } from "@turf/invariant";
import { GeoJsonProperties, Feature, Polygon, Position } from "geojson";

type Pt = [number, number];
const [RAD, HPI, EPS, MAX_S] = [Math.PI / 180, Math.PI / 2, 1e-12, 1_000_000];
const isFin = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const cLat = (y: number) => (y < -90 ? -90 : y > 90 ? 90 : y);
// Normalize degrees into [0, 360), snapping -0 and float64 360 to 0.
const mod360 = (a: number) => {
  const b = a % 360;
  const r = b < 0 ? b + 360 : b;
  return r === 360 || r === 0 ? 0 : r;
};
const wrapD = (d: number) => {
  const w = mod360(d + 180) - 180;
  return w === -180 && d > 0 ? 180 : w;
};
const checkC = (c: Coord): Position => {
  const p = getCoord(c);
  const k = p[2] === undefined ? 2 : 3;
  if (p.length < 2 || !p.slice(0, k).every(isFin) || Math.abs(p[1]) > 90)
    throw new Error("coordinates are invalid");
  return p;
};
const tanY = (y: number) =>
  Math.abs(y) > 45
    ? Math.sign(y) / Math.tan((90 - Math.abs(y)) * RAD)
    : Math.tan(y * RAD);

// Build valid CW ring(s) for near-pole (0), single-pole (+1/-1), or dual-pole (2).
function nearPole(c: Position, ab: number[], ts: number[], mode: number) {
  const [[lon0, lat0, z], [aR, bR, ang], isP] = [c, ab, mode !== 0];
  const col0 = (90 - Math.abs(lat0)) * RAD;
  const hi0 = Math.abs(lat0) > 45;
  const s1 = hi0 ? Math.sign(lat0) * Math.cos(col0) : Math.sin(lat0 * RAD);
  const c1 = hi0 ? Math.sin(col0) : Math.cos(lat0 * RAD);
  const exp = mode === 2 ? 0 : -mode * 360;
  const put = (r: Position[], ...xy: number[]) => {
    for (let i = 0; i < xy.length; i += 2) {
      const p = r[r.length - 1];
      if (!p || p[0] !== xy[i] || p[1] !== xy[i + 1])
        r.push(z === undefined ? [xy[i], xy[i + 1]] : [xy[i], xy[i + 1], z]);
    }
  };
  const close = (r: Position[]) => {
    const l = r[r.length - 1];
    if (r.length > 1 && l[0] === r[0][0] && l[1] === r[0][1]) r.pop();
    r.push(r[0].slice());
    return r;
  };
  const ev = (t: number): Pt => {
    const [ca, sb0] = [aR * Math.cos(t), bR * Math.sin(t)];
    const r = Math.hypot(ca, sb0);
    const brg = mod360(ang + Math.atan2(sb0, ca) / RAD);
    if (Math.abs(lat0) === 90) {
      const s = Math.sign(lat0);
      return [lon0 + (s > 0 ? 180 - brg : brg), cLat(s * (90 - r / RAD))];
    }
    const q = Math.min(brg % 180, 180 - (brg % 180)) * RAD;
    const [sr, cr] = [Math.sin(r), Math.cos(r)];
    const cb = (brg <= 90 || brg > 270 ? 1 : -1) * Math.cos(q);
    const [zv, xv] = [s1 * cr + c1 * sr * cb, c1 * cr - s1 * sr * cb];
    const yv = sr * (brg < 180 ? 1 : -1) * Math.sin(q);
    const lat = cLat(Math.atan2(zv, Math.hypot(xv, yv)) / RAD);
    const atP = !isP && Math.abs(lat) >= 90 - 1e-9;
    return [atP ? lon0 : lon0 + Math.atan2(yv, xv) / RAD, lat];
  };
  let pts: Pt[] = [];
  const u: number[] = [];
  const sub = (tA: number, pA: Pt, tB: number, pB: Pt, d: number) => {
    const sp = Math.abs(isP ? wrapD(pB[0] - pA[0]) : pB[0] - pA[0]);
    if (d < 24 && tB - tA > 1e-14 && sp >= 90) {
      const tM = 0.5 * (tA + tB);
      const pM = ev(tM);
      sub(tA, pA, tM, pM, d + 1);
      sub(tM, pM, tB, pB, d + 1);
    } else pts.push(pA);
  };
  for (let pass = 0; pass < 8; pass++) {
    pts = [];
    const [base, m] = [ts.map(ev), ts.length];
    const nt = (i: number) => (i + 1 < m ? ts[i + 1] : 2 * Math.PI);
    for (let i = 0; i < m; i++)
      sub(ts[i], base[i], nt(i), base[(i + 1) % m], 0);
    if (!isP) {
      const r: Position[] = [];
      pts.forEach(([x, y]) => put(r, x, y));
      return [close(r)];
    }
    u.length = pts.length + 1;
    u[0] = pts[0][0];
    for (let i = 1; i <= pts.length; i++)
      u[i] = u[i - 1] + wrapD(pts[i % pts.length][0] - pts[i - 1][0]);
    if (Math.abs(u[pts.length] - u[0] - exp) <= 1) break;
    ts = ts.flatMap((t, i) => [t, 0.5 * (t + nt(i))]);
  }
  const n = pts.length;
  u[n] = u[0] + exp;
  const scan = (lo: number): [number[], number[]] => {
    const k = u.map((v) => Math.floor((v - lo) / 360));
    return [k, k.slice(0, n).flatMap((v, i) => (v !== k[i + 1] ? [i] : []))];
  };
  const sAt = (i: number, s: number) => {
    const [x1, y1, x2, y2] = [u[i], pts[i][1], u[i + 1], pts[(i + 1) % n][1]];
    if (x1 === s || x1 === x2 || Math.abs(y1) === 90) return y1;
    if (x2 === s || Math.abs(y2) === 90) return y2;
    const t = tanY(y1) * Math.sin((x2 - s) * RAD);
    const num = t - tanY(y2) * Math.sin((x1 - s) * RAD);
    return cLat(Math.atan(num / Math.sin((x2 - x1) * RAD)) / RAD);
  };
  const slice = (st: number, en: number, kv: number, lo: number, ys: Pt) => {
    const out: Pt[] = [];
    for (let s = 1; s <= n; s++) {
      const i = (st + s) % n;
      const x = (st + s < n ? u[st + s] : u[i] + exp) - kv * 360;
      const y = pts[i][1];
      if (x > lo + EPS && x < lo + 360 - EPS) out.push([x, y]);
      else if (ys[0] <= 90 && s < n && i !== en)
        if (Math.abs(y - ys[0]) > EPS && Math.abs(y - ys[1]) > EPS) return null;
      if (i === en) break;
    }
    return out;
  };
  const cands = [180, mod360(lon0 + 180), mod360(lon0)];
  for (let ci = 0; mode !== 2 && ci < 3; ci++) {
    const [hi, lo] = [cands[ci], cands[ci] - 360];
    const [k, xs] = scan(lo);
    if (xs.length !== 1 || k[xs[0] + 1] !== k[xs[0]] - mode) continue;
    const e = xs[0];
    const sL = sAt(e, lo + 360 * Math.max(k[e], k[e + 1]));
    const inner = slice(e, e, k[e + 1], lo, ci < 2 ? [sL, sL] : [99, 99]);
    if (!inner) continue;
    const r: Position[] = [];
    if (mode > 0) put(r, lo, 90, lo + 120, 90, lo + 240, 90, hi, 90, hi, sL);
    else put(r, lo, sL);
    inner.forEach(([x, y]) => put(r, x, y));
    if (mode > 0) put(r, lo, sL);
    else put(r, hi, sL, hi, -90, lo + 240, -90, lo + 120, -90, lo, -90);
    return [close(r)];
  }
  let [minU, maxU] = [u[0], u[0]];
  for (let i = 1; i < n; i++)
    [minU, maxU] = [Math.min(minU, u[i]), Math.max(maxU, u[i])];
  const holeAt = (lo: number, hi: number): Position[][] => {
    const sh = -Math.floor((minU - lo) / 360) * 360;
    const [w, h]: Position[][] = [[], []];
    put(w, lo, -90, lo, 90, lo + 120, 90, lo + 240, 90, hi, 90);
    put(w, hi, -90, lo + 240, -90, lo + 120, -90);
    pts.forEach((p, i) => put(h, Math.min(hi, Math.max(lo, u[i] + sh)), p[1]));
    return [close(w), close(h)];
  };
  const s0 = -360 * Math.round((minU + maxU) / 720);
  if (minU + s0 > -180 + EPS && maxU + s0 < 180 - EPS) return holeAt(-180, 180);
  const [k, xs] = scan(-180);
  if (xs.length === 2 && Math.abs(k[xs[0]] - k[xs[0] + 1]) === 1) {
    const [cU, cD] = k[xs[0]] < k[xs[0] + 1] ? xs : [xs[1], xs[0]];
    const cut = -180 + 360 * k[cU + 1];
    const ys: Pt = [sAt(cU, cut), sAt(cD, cut)];
    const e = ys[1] > ys[0] + EPS ? slice(cU, cD, k[cU + 1], -180, ys) : null;
    const w = e ? slice(cD, cU, k[cU], -180, ys) : null;
    if (e && w) {
      const r: Position[] = [];
      put(r, -180, -90, -180, ys[0]);
      e.forEach(([x, y]) => put(r, x, y));
      put(r, -180, ys[1], -180, 90, 0, 90, 180, 90, 180, ys[1]);
      w.forEach(([x, y]) => put(r, x, y));
      put(r, 180, ys[0], 180, -90, 0, -90);
      return [close(r)];
    }
  }
  return holeAt(mod360(lon0) - 360, mod360(lon0));
}

/**
 * Takes a {@link Point} and calculates the ellipse polygon given two semi-axes expressed in variable units and steps for precision.
 *
 * @param {Coord} center center point
 * @param {number} xSemiAxis semi (major) axis of the ellipse along the x-axis
 * @param {number} ySemiAxis semi (minor) axis of the ellipse along the y-axis
 * @param {Object} [options={}] Optional parameters
 * @param {number} [options.angle=0] angle of rotation in decimal degrees, positive clockwise
 * @param {Coord} [options.pivot=center] point around which any rotation will be performed
 * @param {number} [options.steps=64] number of steps
 * @param {Units} [options.units='kilometers'] unit of measurement for axes. Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}
 * @param {Object} [options.properties={}] properties
 * @returns {Feature<Polygon>} ellipse polygon
 * @example
 * var center = [-75, 40];
 * var xSemiAxis = 5;
 * var ySemiAxis = 2;
 * var ellipse = turf.ellipse(center, xSemiAxis, ySemiAxis);
 *
 * //addToMap
 * var addToMap = [turf.point(center), ellipse]
 */
function ellipse(
  center: Coord,
  xSemiAxis: number,
  ySemiAxis: number,
  options: {
    steps?: number;
    units?: Units;
    angle?: number;
    pivot?: Coord;
    properties?: GeoJsonProperties;
  } = {}
): Feature<Polygon> {
  if (!isObject(options)) throw new Error("options must be an object");
  if (!center) throw new Error("center is required");
  const [rawC, a, b] = [checkC(center), xSemiAxis, ySemiAxis];
  if (!isFin(a) || a <= 0 || !isFin(b) || b <= 0)
    throw new Error("semi-axes must be positive finite numbers");
  const { steps: sO = 64, units = "kilometers", angle: aO = 0 } = options;
  const { properties: pO, pivot: piv } = options;
  if (!Number.isInteger(sO) || sO < 3 || sO > MAX_S)
    throw new Error(`steps must be an integer between 3 and ${MAX_S}`);
  if (!isFin(aO)) throw new Error("angle must be a finite number");
  const [aR, bR] = [lengthToRadians(a, units), lengthToRadians(b, units)];
  if (!isFin(aR) || !isFin(bR) || aR >= Math.PI - EPS || bR >= Math.PI - EPS)
    throw new Error("semi-axes must be < half Earth's circumference");
  if (pO != null && !isObject(pO)) throw new Error("properties is invalid");
  const props: GeoJsonProperties = pO ? { ...pO } : {};
  const c =
    piv === undefined
      ? rawC.slice()
      : getCoord(transformRotate(point(rawC), aO, { pivot: checkC(piv) }));
  const [ang, st] = [-90 + aO, Math.ceil(sO / 4)];
  const [m, A] = [(a - b) / HPI, ((a + b) * Math.PI) / 4];
  const qp: number[] = [];
  for (let i = 0, w = 0, x = 0; i < st; i++) {
    x += w;
    const t = m * x + b;
    const d = Math.sqrt(Math.max(0, t * t + (2 * m * A) / st));
    w = m === 0 ? A / st / b : (-t + d) / m;
    if (x !== 0) qp.push(x);
  }
  const [params, qLen] = [[0], qp.length];
  for (let q = 0; q < 4; q++) {
    const b0 = (q + (q & 1)) * HPI;
    for (let i = 0; i < qLen; i++)
      params.push(q & 1 ? b0 - qp[qLen - 1 - i] : b0 + qp[i]);
    params.push(q === 3 ? 0 : (q + 1) * HPI);
  }
  const [latR, angR] = [c[1] * RAD, aO * RAD];
  const rP = (aR * bR) / Math.hypot(aR * Math.cos(angR), bR * Math.sin(angR));
  const encN = c[1] === 90 || latR + rP > HPI + EPS;
  const encS = c[1] === -90 || rP - latR > HPI + EPS;
  const mode = encN && encS ? 2 : encN ? 1 : encS ? -1 : 0;
  if (mode || Math.abs(latR) + Math.max(aR, bR) >= HPI - EPS) {
    const rings = nearPole(c, [aR, bR, ang], params.slice(0, -1), mode);
    return polygon(rings, props);
  }
  const coords: Position[] = [];
  for (const p of params) {
    const [ca, sb] = [a * Math.cos(p), b * Math.sin(p)];
    const brg = ang + radiansToDegrees(Math.atan2(sb, ca));
    const p0 = getCoord(destination(c, Math.hypot(ca, sb), brg, { units }));
    p0[0] += Math.round((c[0] - p0[0]) / 360) * 360;
    coords.push(p0);
  }
  return polygon([coords], props);
}

export { ellipse };
export default ellipse;
