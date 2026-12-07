import { geojsonRbush as rbush } from "@turf/geojson-rbush";
import { nearestPointOnLine } from "@turf/nearest-point-on-line";
import { bbox } from "@turf/bbox";
import type {
  BBox,
  Feature,
  FeatureCollection,
  GeoJsonProperties,
  LineString,
  MultiLineString,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";
import {
  featureCollection,
  isObject,
  lengthToDegrees,
  lineString,
} from "@turf/helpers";
import equal from "fast-deep-equal";

type Pt = [number, number, Position];
type Rel = "sInM" | "mInS" | [Position, Position] | null;
type Seg = Feature<LineString>;
type InputGeom = LineString | MultiLineString | Polygon | MultiPolygon;

/**
 * Takes any LineString or Polygon and returns the overlapping lines between both features.
 *
 * @function
 * @param {Geometry|Feature<LineString|MultiLineString|Polygon|MultiPolygon>} line1 any LineString or Polygon
 * @param {Geometry|Feature<LineString|MultiLineString|Polygon|MultiPolygon>} line2 any LineString or Polygon
 * @param {Object} [options={}] Optional parameters
 * @param {number} [options.tolerance=0] Tolerance distance to match overlapping line segments (in kilometers)
 * @returns {FeatureCollection<LineString>} lines(s) that are overlapping between both features
 * @example
 * var line1 = turf.lineString([[115, -35], [125, -30], [135, -30], [145, -35]]);
 * var line2 = turf.lineString([[115, -25], [125, -30], [135, -30], [145, -25]]);
 *
 * var overlapping = turf.lineOverlap(line1, line2);
 *
 * //addToMap
 * var addToMap = [line1, line2, overlapping]
 */
function lineOverlap<G1 extends InputGeom, G2 extends InputGeom>(
  line1: Feature<G1> | G1,
  line2: Feature<G2> | G2,
  options: { tolerance?: number } = {}
): FeatureCollection<LineString> {
  if (!line1 || !line2)
    throw new Error(`${!line1 ? "line1" : "line2"} is required`);
  if (!isObject(options)) throw new Error("options is invalid");
  const rawTol = options.tolerance;
  if (rawTol !== undefined && (!Number.isFinite(rawTol) || rawTol < 0)) {
    throw new Error("tolerance must be a non-negative finite number");
  }
  const tolerance = rawTol || 0;
  const [lines1, props1] = extractLines(line1, "line1");
  const [lines2, props2] = extractLines(line2, "line2");
  const mkSeg = (a: Position, b: Position, p: GeoJsonProperties) =>
    lineString([a.slice(), b.slice()], isObject(p) ? structuredClone(p) : {});

  // Index line1 segments, splitting antimeridian-crossing bboxes into east/west proxies
  const tree = rbush<LineString>();
  const items: Seg[] = [];
  const proxies = new Map<Seg, Seg>();
  let segId = 0;
  for (const coords of lines1) {
    for (let j = 1; j < coords.length; j++) {
      const [a, b] = [coords[j - 1], coords[j]];
      const id = segId++;
      if (a[0] === b[0] && a[1] === b[1]) continue;
      const seg = mkSeg(a, b, props1);
      const [x0, x1] = a[0] < b[0] ? [a[0], b[0]] : [b[0], a[0]];
      const [y0, y1] = a[1] < b[1] ? [a[1], b[1]] : [b[1], a[1]];
      seg.bbox = [x0, y0, x1, y1];
      seg.id = id;
      if (crossesAm(a, b)) {
        const east: Seg = { ...seg, bbox: [x1, y0, 180, y1] };
        const west: Seg = { ...seg, bbox: [-180, y0, x0, y1] };
        proxies.set(east, seg).set(west, seg);
        items.push(east, west);
      } else items.push(seg);
    }
  }
  if (!items.length) return featureCollection([]);
  tree.load(items);

  const raw: Seg[] = [];
  const live = new Set<Seg>();
  const rehit = new Set<Seg>();
  let overlap: Seg | undefined;
  let extra: Seg[] = [];
  const flush = () => {
    if (overlap) raw.push(overlap);
    for (const e of extra) raw.push(e);
    overlap = undefined;
    extra = [];
  };
  const append = (piece: Seg, disjointFlush: boolean) => {
    if (!overlap) overlap = piece;
    else if (
      !concatSegment(overlap, piece, !(rehit.has(overlap) && rehit.has(piece)))
    ) {
      if (disjointFlush) {
        flush();
        overlap = piece;
      } else extra.push(piece);
    } else if (!live.has(piece)) rehit.delete(overlap);
  };
  const withinTol = (line: Seg, pts: Position[]) =>
    nearestPointOnLine(line, pts[0]).properties.pointDistance <= tolerance &&
    nearestPointOnLine(line, pts[1]).properties.pointDistance <= tolerance;

  for (const coords of lines2) {
    for (let j = 1; j < coords.length; j++) {
      const [a, b] = [coords[j - 1], coords[j]];
      if (a[0] === b[0] && a[1] === b[1]) continue;
      const segment = mkSeg(a, b, props2);
      const boxes = searchBoxes(a, b, tolerance);
      const seen =
        boxes.length > 1 || proxies.size ? new Set<Seg>() : undefined;
      let doesOverlaps = false;

      for (const box of boxes) {
        if (doesOverlaps) break;
        for (const hit of tree.search(box).features) {
          const match = proxies.get(hit) ?? hit;
          if (seen?.has(match)) continue;
          seen?.add(match);
          // Preserve upstream .sort() order (Bucket A2 hold: LOVL-6)
          const cs = segment.geometry.coordinates.sort();
          const cm = match.geometry.coordinates.sort();
          let rel: Rel = null;
          if (equal(cs, cm) || (tolerance > 0 && withinTol(match, cs)))
            rel = "sInM";
          else if (tolerance === 0) rel = classifySegs(cs, cm);
          else if (withinTol(segment, cm)) {
            if (live.has(match)) rehit.add(match);
            live.add(match);
            append(match, false); // Held Bucket A2 (LOVL-5) for tolerance > 0
            continue;
          } else if (cm.length === 2) rel = classifySegs(cs, cm);

          if (rel === "sInM") {
            doesOverlaps = true;
            append(segment, true);
            break;
          }
          if (rel === "mInS") append(structuredClone(match), false);
          else if (rel) append(mkSeg(rel[0], rel[1], props2), false);
        }
      }
      if (!doesOverlaps && (overlap || extra.length)) flush();
    }
  }
  flush();
  return featureCollection(mergeChains(raw, live));
}

function extractLines(
  input: unknown,
  name: string
): [Position[][], GeoJsonProperties] {
  const err = (msg: string): never => {
    throw new Error(`${name} ${msg}`);
  };
  if (!isObject(input)) err("must be a GeoJSON object");
  const r = input as Record<string, unknown>;
  const isF = r.type === "Feature";
  const g = (isF ? r.geometry : r) as Record<string, unknown>;
  const t = isObject(g) && typeof g.type === "string" ? g.type : "";
  if (!/^(Multi)?(LineString|Polygon)$/.test(t))
    err(
      "must be LineString, MultiLineString, Polygon, or MultiPolygon geometry"
    );
  const c = g.coordinates;
  if (!Array.isArray(c)) err("geometry coordinates must be an array");
  const ca = c as unknown[];
  if (t === "MultiPolygon" && ca.some((p) => !Array.isArray(p)))
    err("geometry coordinates must be an array");
  const lines =
    t === "LineString" ? [ca] : t === "MultiPolygon" ? ca.flat(1) : ca;
  for (const line of lines) {
    if (!Array.isArray(line)) err("geometry coordinates must be an array");
    for (const p of line as unknown[]) {
      if (!Array.isArray(p) || p.length < 2) err("coordinates must be finite");
      for (let k = 0; k < (p as unknown[]).length; k++)
        if (!Number.isFinite((p as unknown[])[k]))
          err("coordinates must contain finite numbers");
    }
  }
  const props = (isF ? r.properties : {}) as GeoJsonProperties;
  return [lines as Position[][], props];
}

function crossesAm(a: Position, b: Position): boolean {
  const dx = Math.abs(b[0] - a[0]);
  return Math.abs(a[0]) <= 180 && Math.abs(b[0]) <= 180 && dx > 180 && dx < 360;
}

function searchBoxes(a: Position, b: Position, tolerance: number): BBox[] {
  const [minX, maxX] = a[0] < b[0] ? [a[0], b[0]] : [b[0], a[0]];
  const [minY, maxY] = a[1] < b[1] ? [a[1], b[1]] : [b[1], a[1]];
  const latPad = tolerance ? lengthToDegrees(tolerance, "kilometers") : 0;
  const geoLat = minY >= -90 && maxY <= 90;
  const minLat = geoLat ? Math.max(-90, minY - latPad) : minY - latPad;
  const maxLat = geoLat ? Math.min(90, maxY + latPad) : maxY + latPad;
  let lonPad = latPad;
  if (latPad && geoLat) {
    const maxAbs = Math.max(Math.abs(minLat), Math.abs(maxLat));
    const cos = maxAbs < 90 ? Math.cos((maxAbs * Math.PI) / 180) : 0;
    lonPad = cos > 0 ? Math.min(180, latPad / cos) : 180;
  }
  const full: BBox[] = [[-Infinity, minLat, Infinity, maxLat]];
  if (geoLat && lonPad >= 180) return full;
  if (crossesAm(a, b)) {
    const [eMin, wMax] = [maxX - lonPad, minX + lonPad];
    if (eMin <= wMax) return full;
    return [
      [eMin, minLat, 180, maxLat],
      [-180, minLat, wMax, maxLat],
    ];
  }
  const [l, r] = [minX - lonPad, maxX + lonPad];
  const geoLon = minX >= -180 && maxX <= 180;
  if (geoLon && r - l >= 360) return full;
  const boxes: BBox[] = [[l, minLat, r, maxLat]];
  if (geoLon && l <= -180) boxes.push([l + 360, minLat, r + 360, maxLat]);
  if (geoLon && r >= 180) boxes.push([l - 360, minLat, r - 360, maxLat]);
  return boxes;
}

function classifyPair(s0: Pt, s1: Pt, m0: Pt, m1: Pt): Rel {
  const [sdx, sdy] = [s1[0] - s0[0], s1[1] - s0[1]];
  const [mdx, mdy] = [m1[0] - m0[0], m1[1] - m0[1]];
  const [sLen, mLen] = [Math.hypot(sdx, sdy), Math.hypot(mdx, mdy)];
  if (!sLen || !mLen) return null;
  let [mx, my] = [0, 0];
  for (const p of [s0, s1, m0, m1]) {
    mx = Math.max(mx, Math.abs(p[0]));
    my = Math.max(my, Math.abs(p[1]));
  }
  const ok = (ax: number, ay: number, bx: number, by: number) => {
    const c = Math.abs(ax * by - ay * bx);
    const e =
      (Math.abs(ax) + Math.abs(bx)) * my + (Math.abs(ay) + Math.abs(by)) * mx;
    return c === 0 || (Number.isFinite(c) && c <= 8 * Number.EPSILON * e);
  };
  const dir = Math.abs(sdx * mdy - sdy * mdx);
  if (dir !== 0 && (!ok(sdx, sdy, mdx, mdy) || dir > 1e-3 * sLen * mLen))
    return null;
  const [r0, r1, q0, q1] = sLen >= mLen ? [s0, s1, m0, m1] : [m0, m1, s0, s1];
  const [rdx, rdy] = [r1[0] - r0[0], r1[1] - r0[1]];
  if (!ok(q0[0] - r0[0], q0[1] - r0[1], rdx, rdy)) return null;
  if (!ok(q1[0] - r0[0], q1[1] - r0[1], rdx, rdy)) return null;
  const ax = Math.abs(rdx) >= Math.abs(rdy) ? 0 : 1;
  const [sMin, sMax] = s0[ax] <= s1[ax] ? [s0, s1] : [s1, s0];
  const [mMin, mMax] = m0[ax] <= m1[ax] ? [m0, m1] : [m1, m0];
  if (sMin[ax] >= mMin[ax] && sMax[ax] <= mMax[ax]) return "sInM";
  if (mMin[ax] >= sMin[ax] && mMax[ax] <= sMax[ax]) return "mInS";
  const lo = sMin[ax] >= mMin[ax] ? sMin : mMin;
  const hi = sMax[ax] <= mMax[ax] ? sMax : mMax;
  return lo[ax] < hi[ax] ? [lo[2], hi[2]] : null;
}

function classifySegs(cs: Position[], cm: Position[]): Rel {
  const [[s0, s1], [m0, m1]] = [cs, cm];
  const [sAm, mAm] = [crossesAm(s0, s1), crossesAm(m0, m1)];
  const x = (v: number, d: number) => (d < 0 ? (v < 0 ? v + 360 : v) : v + d);
  const mp = (p: Position, d: number): Pt => [x(p[0], d), p[1], p];
  const run = (sd: number, md: number) =>
    classifyPair(mp(s0, sd), mp(s1, sd), mp(m0, md), mp(m1, md));
  if (sAm || mAm) {
    const first = run(sAm ? -1 : 0, mAm ? -1 : 0);
    return first ?? (sAm && mAm ? null : run(sAm ? -1 : 360, mAm ? -1 : 360));
  }
  const r = run(0, 0);
  const opp = s0[0] === s1[0] && m0[0] === m1[0] && s0[0] === -m0[0];
  if (r || !opp || Math.abs(s0[0]) !== 180) return r;
  const ds = s0[0] < 0 ? 360 : 0;
  const mr = run(ds, 360 - ds);
  if (!Array.isArray(mr)) return mr;
  const [a, b] = [mr[0].slice(), mr[1].slice()];
  a[0] = b[0] = s0[0];
  return [a, b];
}

function concatSegment(line: Seg, seg: Seg, noFold: boolean): boolean {
  const [c0, c1] = seg.geometry.coordinates;
  const g = line.geometry.coordinates;
  const end = g.length - 1;
  if (g.length >= 3 && equal(g[0], g[end])) return false;
  const ok = (atEnd: boolean, pt: Position) =>
    (!noFold && g.length > 2) ||
    !(atEnd ? sameRay(g[end], g[end - 1], pt) : sameRay(g[0], g[1], pt));
  if (equal(c0, g[0]) && ok(false, c1)) g.unshift(c1);
  else if (equal(c0, g[end]) && ok(true, c1)) g.push(c1);
  else if (equal(c1, g[0]) && ok(false, c0)) g.unshift(c0);
  else if (equal(c1, g[end]) && ok(true, c0)) g.push(c0);
  else return false;
  return true;
}

function sameRay(p: Position, u: Position, v: Position): boolean {
  if (equal(u, v)) return true;
  let [ux, vx] = [u[0] - p[0], v[0] - p[0]];
  if (crossesAm(p, u)) ux += ux > 0 ? -360 : 360;
  if (crossesAm(p, v)) vx += vx > 0 ? -360 : 360;
  const [uy, vy] = [u[1] - p[1], v[1] - p[1]];
  const { abs, hypot, max } = Math;
  const [cross, prod] = [abs(ux * vy - uy * vx), hypot(ux, uy) * hypot(vx, vy)];
  const mx = max(abs(p[0]), abs(u[0]), abs(v[0]));
  const my = max(abs(p[1]), abs(u[1]), abs(v[1]));
  const e = (abs(ux) + abs(vx)) * my + (abs(uy) + abs(vy)) * mx;
  return (
    ux * vx + uy * vy > 0 &&
    cross <= 1e-3 * prod &&
    cross <= max(1e-12 * prod, 8 * Number.EPSILON * e)
  );
}

function tryJoin(a: Position[], b: Position[]): Position[] | null {
  const [aE, bE] = [a[a.length - 1], b[b.length - 1]];
  const [aP, bP] = [a[a.length - 2], b[b.length - 2]];
  if (equal(aE, b[0]) && !sameRay(aE, aP, b[1])) {
    for (let k = 1; k < b.length; k++) a.push(b[k]);
    return a;
  }
  if (equal(aE, bE) && !sameRay(aE, aP, bP)) {
    for (let k = b.length - 2; k >= 0; k--) a.push(b[k]);
    return a;
  }
  if (equal(a[0], bE) && !sameRay(a[0], a[1], bP))
    return b.slice(0, -1).concat(a);
  if (equal(a[0], b[0]) && !sameRay(a[0], a[1], b[1]))
    return b.slice(1).reverse().concat(a);
  return null;
}

function mergeChains(raw: Seg[], live: Set<Seg>): Seg[] {
  const feats = raw.map((f) => structuredClone(f));
  const isClosed = (c: Position[]) =>
    c.length >= 3 && equal(c[0], c[c.length - 1]);
  const alive = new Uint8Array(feats.length).fill(1);
  const byEnd = new Map<string, Set<number>>();
  const add = (i: number) => {
    const c = feats[i].geometry.coordinates;
    if (isClosed(c)) return;
    for (const p of [c[0], c[c.length - 1]])
      byEnd.set(p.join(","), (byEnd.get(p.join(",")) ?? new Set()).add(i));
  };
  feats.forEach((_, i) => add(i));
  const step = (i: number): boolean => {
    const ac = feats[i].geometry.coordinates;
    if (isClosed(ac)) return false;
    for (const p of [ac[ac.length - 1], ac[0]]) {
      const set = byEnd.get(p.join(","));
      if (!set) continue;
      for (const j of set) {
        if (!alive[j]) set.delete(j);
        else if (j !== i && raw[j] !== raw[i]) {
          const bc = feats[j].geometry.coordinates;
          const next = isClosed(bc) ? null : tryJoin(ac, bc);
          if (!next) continue;
          feats[i].geometry.coordinates = next;
          alive[j] = 0;
          set.delete(j);
          add(i);
          return true;
        }
      }
    }
    return false;
  };
  for (let i = 0; i < feats.length; i++) {
    let merged = false;
    while (alive[i] && step(i)) merged = true;
    if (
      feats[i].bbox &&
      (merged ||
        (!live.has(raw[i]) && feats[i].geometry.coordinates.length > 2))
    )
      feats[i].bbox = bbox(feats[i], { recompute: true });
  }
  return feats.filter((_, i) => alive[i]);
}

export { lineOverlap };
export default lineOverlap;
