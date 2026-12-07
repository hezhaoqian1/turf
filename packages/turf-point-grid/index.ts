import type * as G from "geojson";
import { booleanWithin as within } from "@turf/boolean-within";
import { distance } from "@turf/distance";
import * as H from "@turf/helpers";

const MAX_CELLS = 1_000_000;
const D2R = Math.PI / 180;
const BAD_MASK = "options.mask must be a Polygon or MultiPolygon";
const BAD_COORDS = "Coordinates must be arrays of at least two finite numbers";
const TOO_BIG = `grid size exceeds maximum allowed cells (${MAX_CELLS})`;
type Poly = G.Polygon | G.MultiPolygon;
type MP = G.Feature<G.MultiPolygon>;
type MaskIn = G.Feature<Poly | null> | Poly;
type Mask = [MP, number, number, number, number, MP?];

/**
 * Creates a grid of points
 *
 * @function
 * @param {BBox} bbox extent of grid in [minX, minY, maxX, maxY] order
 * @param {number} cellSide the distance between points
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units='kilometers'] the units of the cellSide value.  Supports all valid Turf {@link https://github.com/Turfjs/turf/blob/master/packages/turf-helpers/README_UNITS.md Units}
 * @param {Feature<Polygon|MultiPolygon>} [options.mask] if passed a Polygon or MultiPolygon, the grid Points will be created only inside it
 * @param {Object} [options.properties={}] passed to each point of the grid
 * @returns {FeatureCollection<Point>} grid of points
 * @example
 * var extent = [-70.823364, -33.553984, -70.473175, -33.302986];
 * var cellSide = 3;
 * var options = {units: 'miles'};
 *
 * var grid = turf.pointGrid(extent, cellSide, options);
 *
 * //addToMap
 * var addToMap = [grid];
 */
function pointGrid<P extends G.GeoJsonProperties = G.GeoJsonProperties>(
  bbox: G.BBox,
  cellSide: number,
  options: { units?: H.Units; mask?: MaskIn; properties?: P } = {}
): G.FeatureCollection<G.Point, P> {
  if (!isRecord(options)) throw new Error("options must be an object");
  if (options.properties != null && !isRecord(options.properties))
    throw new Error("options.properties must be an object");
  if (!Array.isArray(bbox) || (bbox.length !== 4 && bbox.length !== 6))
    throw new Error("bbox must be an array of 4 or 6 finite numbers");
  for (const v of bbox)
    if (!Number.isFinite(v)) throw new Error("bbox must be finite");
  const [west, south] = bbox;
  let east = bbox.length === 6 ? bbox[3] : bbox[2];
  const north = bbox.length === 6 ? bbox[4] : bbox[3];
  if (south > north) throw new Error("bbox south must be <= north");
  if (west > east) east += 360;
  if (west > east) throw new Error("bbox west must be <= east");
  const [bboxW, bboxH] = [east - west, north - south];
  if (!Number.isFinite(bboxW + bboxH)) throw new Error("bbox span not finite");
  if (!Number.isFinite(cellSide) || cellSide <= 0)
    throw new Error("cellSide must be a finite positive number");
  const units = options.units;
  H.radiansToLength(0, units);
  const mask = prepareMask(options.mask, west, east);
  // Preserve #1177 mutation on extensible options without failing on frozen objects
  if (options.mask && units === undefined && Object.isExtensible(options))
    options.units = "kilometers";

  const res: G.Feature<G.Point, P>[] = [];
  if (!bboxW || !bboxH) return H.featureCollection(res);
  const cos = (y: number) => Math.abs(Math.cos(y * D2R));
  const mid = (south + north) / 2;
  const ref = cos(south) >= 1e-12 ? south : cos(north) > cos(mid) ? north : mid;
  if (cos(ref) < 1e-12) return H.featureCollection(res);
  const dist = (a: G.Position, b: G.Position, span: number, k = 1) =>
    span >= 360
      ? H.radiansToLength(span * D2R * k, units)
      : distance(a, b, { units });
  const xDist = dist([west, ref], [east, ref], bboxW, cos(ref));
  const yDist = dist([west, south], [west, north], bboxH);
  if (!Number.isFinite(xDist + yDist)) throw new Error(TOO_BIG);
  if (!xDist || !yDist) return H.featureCollection(res);

  const [cw, ch] = [(cellSide / xDist) * bboxW, (cellSide / yDist) * bboxH];
  if (!(cw > 0 && ch > 0))
    throw new Error("cellSide is too small for the given bbox");
  const axis = (span: number, s: number, a: number, b: number) => {
    const q = span / s;
    const u = (4 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b))) / s;
    const n = Math.floor(q + Math.max(q * 1e-12, Math.min(u, 1e-6)));
    const fit = n > 0 && n * s >= span;
    const d = !n ? span / 2 : fit ? 0 : (span - n * s) / 2;
    return [n, !n ? 0 : fit ? span / n : s, a + d, d] as const;
  };
  const [cols, sx, x0, dx] = axis(bboxW, cw, west, east);
  const [rows, sy, y0, dy] = axis(bboxH, ch, south, north);
  const total = (cols + 1) * (rows + 1);
  if (!Number.isFinite(total) || total > MAX_CELLS) throw new Error(TOO_BIG);
  if (mask === null) return H.featureCollection(res);
  if ((cols && x0 + sx <= x0) || (rows && y0 + sy <= y0))
    throw new Error("cellSide is too small for the given bbox");

  const props = options.properties;
  for (let col = 0; col <= cols; col++) {
    const x = col === cols && !dx ? east : Math.min(x0 + col * sx, east);
    const am = mask && Math.abs(x) === 180 ? mask[5] : undefined;
    if (mask && !am && (x <= mask[1] || x >= mask[3])) continue;
    for (let row = 0; row <= rows; row++) {
      const y = row === rows && !dy ? north : Math.min(y0 + row * sy, north);
      if (mask && (y <= mask[2] || y >= mask[4])) continue;
      if (mask && !within(H.point([x, y]), am ?? mask[0])) continue;
      res.push(H.point<P>([x, y], props ? structuredClone(props) : undefined));
    }
  }
  return H.featureCollection(res);
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

// Validate Polygon/MultiPolygon mask and align parts across +/-180 into [west, east]
function prepareMask(raw: unknown, west: number, east: number) {
  if (raw === undefined) return undefined;
  const isFeat = isRecord(raw) && raw.type === "Feature";
  const g = isFeat ? raw.geometry : raw;
  if (isFeat && g === null) return null;
  const c = isRecord(g) && Array.isArray(g.coordinates) ? g.coordinates : null;
  if (!c || !isRecord(g) || (g.type !== "Polygon" && g.type !== "MultiPolygon"))
    throw new Error(BAD_MASK);
  if (!c.length) return null;
  const polys = (g.type === "Polygon" ? [c] : c) as G.Position[][][];
  const [aligned, rawUsed]: [G.Position[][][], G.Position[][][]] = [[], []];
  let [ax0, ay0, ax1, ay1] = [Infinity, Infinity, -Infinity, -Infinity];
  let [am, maxNeg, minPos] = [0, -Infinity, Infinity];
  for (const poly of polys) {
    if (!Array.isArray(poly) || !poly.length) throw new Error(BAD_MASK);
    let [px0, py0, px1, py1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const ring of poly) {
      if (!Array.isArray(ring) || ring.length < 4) throw new Error(BAD_MASK);
      for (const p of ring) {
        if (!Array.isArray(p) || p.length < 2) throw new Error(BAD_COORDS);
        for (const v of p) if (!Number.isFinite(v)) throw new Error(BAD_COORDS);
        [px0, px1] = [Math.min(px0, p[0]), Math.max(px1, p[0])];
        [py0, py1] = [Math.min(py0, p[1]), Math.max(py1, p[1])];
      }
      const [f, l] = [ring[0], ring[ring.length - 1]];
      if (f[0] !== l[0] || f[1] !== l[1]) throw new Error("Ring not closed");
    }
    if (!Number.isFinite(px1 - px0 + (py1 - py0))) throw new Error(BAD_COORDS);
    const geo = west >= -540 && east <= 540 && px0 >= -540 && px1 <= 540;
    const k0 = geo ? Math.ceil((west - px1) / 360) : 0;
    const k1 = geo ? Math.floor((east - px0) / 360) : 0;
    let used = false;
    for (let k = k0; k <= k1; k++) {
      const d = k * 360;
      if (px1 + d < west || px0 + d > east) continue;
      used = true;
      aligned.push(k ? poly.map((r) => r.map((p) => [p[0] + d, p[1]])) : poly);
      [ax0, ax1] = [Math.min(ax0, px0 + d), Math.max(ax1, px1 + d)];
    }
    if (!used) continue;
    [ay0, ay1] = [Math.min(ay0, py0), Math.max(ay1, py1)];
    rawUsed.push(poly);
    am |= (px0 === -180 ? 1 : 0) | (px1 === 180 ? 2 : 0);
    if (px0 < -180 || px1 > 180) am |= 4;
    else if (px1 <= 0) maxNeg = Math.max(maxNeg, px1);
    else if (px0 >= 0) minPos = Math.min(minPos, px0);
    else am |= 4;
  }
  if (!aligned.length) return null;
  const amFeat =
    am === 3 && minPos > maxNeg && west >= -360 && east <= 360
      ? H.multiPolygon(rawUsed, {}, { bbox: [minPos, ay0, maxNeg, ay1] })
      : undefined;
  return [H.multiPolygon(aligned), ax0, ay0, ax1, ay1, amFeat] as Mask;
}

export { pointGrid };
export default pointGrid;
