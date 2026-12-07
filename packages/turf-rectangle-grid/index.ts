import type * as G from "geojson";
import { convertLength, featureCollection, polygon } from "@turf/helpers";
import type { Units } from "@turf/helpers";

const MAX_CELLS = 1_000_000;
const BAD_MASK = "options.mask must be a Polygon or MultiPolygon";
const BAD_COORDS = "Coordinates must be arrays of at least two finite numbers";
type MaskPoly = [number[][][], number, number, number, number];
type MaskInput =
  G.Feature<G.Polygon | G.MultiPolygon | null> | G.Polygon | G.MultiPolygon;

/**
 * Creates a grid of rectangular polygons with width and height consistent in degrees
 *
 * @function
 * @param {BBox} bbox extent of grid in [minX, minY, maxX, maxY] order.  If the grid does not fill the bbox perfectly, it is centered.
 * @param {number} cellWidth width of each cell, in units
 * @param {number} cellHeight height of each cell, in units
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units='kilometers'] the units of the cell width and height value.
 * Supports all valid Turf {@link https://github.com/Turfjs/turf/blob/master/packages/turf-helpers/README_UNITS.md Units}.
 * If you are looking for rectangles with equal width and height in linear units (e.g. kilometers) this is not the module for you.
 * The cellWidth and cellHeight is converted from units provided to degrees internally, so the width and height of resulting polygons will be consistent only in degrees.
 * @param {Feature<Polygon|MultiPolygon>} [options.mask] if passed a Polygon or MultiPolygon,
 * the grid Points will be created only inside it
 * @param {Object} [options.properties={}] passed to each point of the grid
 * @returns {FeatureCollection<Polygon>} a grid of polygons
 * @example
 * var bbox = [-95, 30 ,-85, 40];
 * var cellWidth = 50;
 * var cellHeight = 20;
 * var options = {units: 'miles'};
 *
 * var rectangleGrid = turf.rectangleGrid(bbox, cellWidth, cellHeight, options);
 *
 * //addToMap
 * var addToMap = [rectangleGrid]
 */
function rectangleGrid<P extends G.GeoJsonProperties = G.GeoJsonProperties>(
  bbox: G.BBox,
  cellWidth: number,
  cellHeight: number,
  options: { units?: Units; properties?: P; mask?: MaskInput } = {}
): G.FeatureCollection<G.Polygon, P> {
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
  // Unwrap RFC 7946 antimeridian bbox; preserve south > north (A2 hold: australia-mask)
  if (west > east) east += 360;
  if (west > east) throw new Error("bbox west must be <= east");
  const [bboxW, bboxH] = [east - west, north - south];
  const absH = Math.abs(bboxH);
  if (!Number.isFinite(bboxW) || !Number.isFinite(absH))
    throw new Error("bbox span not finite");
  if (!Number.isFinite(cellWidth) || cellWidth <= 0)
    throw new Error("cellWidth must be a finite positive number");
  if (!Number.isFinite(cellHeight) || cellHeight <= 0)
    throw new Error("cellHeight must be a finite positive number");
  const w = convertLength(cellWidth, options.units, "degrees");
  if (w <= 0 || Number.isNaN(w)) throw new Error("cellWidth is too small");
  const h = convertLength(cellHeight, options.units, "degrees");
  if (h <= 0 || Number.isNaN(h)) throw new Error("cellHeight is too small");
  const mask = prepareMask(options.mask, west, east);
  const res: G.Feature<G.Polygon, P>[] = [];
  if (!bboxW || !absH || !Number.isFinite(w) || !Number.isFinite(h))
    return featureCollection(res);
  const steps = (span: number, a: number, b: number, step: number) => {
    const q = span / step;
    const u = (4 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b))) / step;
    return Math.floor(q + Math.max(q * 1e-12, Math.min(u, 1e-6)));
  };
  const [cols, rows] = [
    steps(bboxW, west, east, w),
    steps(absH, south, north, h),
  ];
  if (!Number.isFinite(cols * rows) || cols * rows > MAX_CELLS)
    throw new Error(`grid size exceeds maximum allowed cells (${MAX_CELLS})`);
  if (!cols || !rows || mask === null) return featureCollection(res);
  const dx = cols * w > bboxW ? 0 : (bboxW - cols * w) / 2;
  const dy = rows * h > absH ? 0 : (absH - rows * h) / 2;
  const props = options.properties;
  const [x0, y0] = [west + dx, (bboxH < 0 ? north : south) + dy];
  for (let col = 0; col < cols; col++) {
    const [x, x1] = [x0 + col * w, x0 + (col + 1) * w];
    const xs = [x, x, x1, x1, x];
    for (let row = 0; row < rows; row++) {
      const [y, y1] = [y0 + row * h, y0 + (row + 1) * h];
      if (!mask || (x + w > x && y + h > y && inMask(mask, x, y, x1, y1))) {
        const ys = [y, y1, y1, y, y];
        const p = props ? structuredClone(props) : undefined;
        res.push(polygon<P>([xs.map((cx, i) => [cx, ys[i]])], p));
      }
    }
  }
  return featureCollection(res);
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

// Validate Polygon/MultiPolygon mask and shift parts by 360 deg into [west, east]
function prepareMask(raw: unknown, west: number, east: number) {
  if (raw === undefined) return undefined;
  const isFeat = isRecord(raw) && raw.type === "Feature";
  const g = isFeat ? raw.geometry : raw;
  if (isFeat && g === null) return null;
  const c = isRecord(g) && Array.isArray(g.coordinates) ? g.coordinates : null;
  if (!c || !isRecord(g) || (g.type !== "Polygon" && g.type !== "MultiPolygon"))
    throw new Error(BAD_MASK);
  if (c.length === 0) return null;
  const polys = (g.type === "Polygon" ? [c] : c) as number[][][][];
  const out: MaskPoly[] = [];
  for (const poly of polys) {
    if (!Array.isArray(poly) || poly.length === 0) throw new Error(BAD_MASK);
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const ring of poly) {
      if (!Array.isArray(ring) || ring.length < 4) throw new Error(BAD_MASK);
      for (const p of ring) {
        if (!Array.isArray(p) || p.length < 2) throw new Error(BAD_COORDS);
        for (const v of p) if (!Number.isFinite(v)) throw new Error(BAD_COORDS);
        [x0, x1] = [Math.min(x0, p[0]), Math.max(x1, p[0])];
        [y0, y1] = [Math.min(y0, p[1]), Math.max(y1, p[1])];
      }
      const [f, l] = [ring[0], ring[ring.length - 1]];
      if (f[0] !== l[0] || f[1] !== l[1]) throw new Error("Ring not closed");
    }
    if (!Number.isFinite(x1 - x0 + (y1 - y0))) throw new Error(BAD_COORDS);
    const k0 = Math.ceil((west - x1) / 360);
    const k1 = Math.floor((east - x0) / 360);
    if (!Number.isSafeInteger(k0) || !Number.isSafeInteger(k1) || k1 - k0 > 16)
      throw new Error("bbox longitude span is too large for mask alignment");
    for (let k = k0; k <= k1; k++) {
      const d = k * 360;
      if (x1 + d <= west || x0 + d >= east) continue;
      const r = k ? poly.map((g) => g.map((p) => [p[0] + d, p[1]])) : poly;
      out.push([r, x0 + d, y0, x1 + d, y1]);
    }
  }
  return out.length === 0 ? null : out;
}

// Positive-area overlap between emitted cell [x, x1] x [y, y1] and mask polygons
function inMask(m: MaskPoly[], x: number, y: number, x1: number, y1: number) {
  const [w, h] = [x1 - x, y1 - y];
  if (w <= 0 || h <= 0) return false;
  const ux = Math.max(Math.abs(x), Math.abs(x1)) / w;
  const uy = Math.max(Math.abs(y), Math.abs(y1)) / h;
  const tol = Math.max(1e-12, Math.min(2 * Number.EPSILON * (ux + uy), 1e-6));
  for (const [rings, bx0, by0, bx1, by1] of m) {
    if (bx1 <= x || bx0 >= x1 || by1 <= y || by0 >= y1) continue;
    let frac = clipRing(rings[0], x, y, w, h);
    for (let r = 1; r < rings.length && frac > tol; r++)
      frac -= clipRing(rings[r], x, y, w, h);
    if (frac > tol) return true;
  }
  return false;
}

// Sutherland-Hodgman clip of shifted ring to [0, w] x [0, h]; returns fraction
function clipRing(r: number[][], x: number, y: number, w: number, h: number) {
  let pts = r.slice(0, -1).map((p) => [p[0] - x, p[1] - y]);
  for (let e = 0; e < 4 && pts.length >= 3; e++) {
    const [ax, c] = [e >> 1, (e & 1) * (e >> 1 ? h : w)];
    const next: number[][] = [];
    let a = pts[pts.length - 1];
    let aIn = e & 1 ? a[ax] <= c : a[ax] >= 0;
    for (const b of pts) {
      const bIn = e & 1 ? b[ax] <= c : b[ax] >= 0;
      if (aIn !== bIn) {
        const t = (c - a[ax]) / (b[ax] - a[ax]);
        const u = a[1 - ax] + (b[1 - ax] - a[1 - ax]) * t;
        next.push(ax ? [u, c] : [c, u]);
      }
      if (bIn) next.push(b);
      [a, aIn] = [b, bIn];
    }
    pts = next;
  }
  let area = 0;
  for (let i = 0, n = pts.length; n >= 3 && i < n; i++) {
    const [p, q] = [pts[i], pts[(i + 1) % n]];
    area += (p[0] / w) * (q[1] / h) - (q[0] / w) * (p[1] / h);
  }
  return Math.abs(area) * 0.5;
}

export { rectangleGrid };
export default rectangleGrid;
