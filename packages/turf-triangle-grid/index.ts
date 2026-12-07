import {
  BBox,
  Feature,
  FeatureCollection,
  GeoJsonProperties,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";
import { distance } from "@turf/distance";
import {
  featureCollection,
  polygon,
  radiansToLength,
  Units,
} from "@turf/helpers";

const MAX_CELLS = 1_000_000;
const INVALID_MASK =
  "options.mask must be a Polygon or MultiPolygon Feature or Geometry";
const INVALID_COORDS =
  "Coordinates must contain arrays of at least two finite numbers";

/**
 * Creates a grid of triangular polygons.
 *
 * @function
 * @param {BBox} bbox extent of grid in [minX, minY, maxX, maxY] order
 * @param {number} cellSide dimension of each grid cell.  Two triangles are created in each cell.
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units='kilometers'] used in calculating cellSide.  Supports all valid Turf {@link https://github.com/Turfjs/turf/blob/master/packages/turf-helpers/README_UNITS.md Units}
 * @param {Feature<Polygon>} [options.mask] if passed a Polygon or MultiPolygon, the grid Points will be created only inside it
 * @param {Object} [options.properties={}] passed to each point of the grid
 * @returns {FeatureCollection<Polygon>} grid of polygons
 * @example
 * var bbox = [-95, 30 ,-85, 40];
 * var cellSide = 50;
 * var options = {units: 'miles'};
 *
 * var triangleGrid = turf.triangleGrid(bbox, cellSide, options);
 *
 * //addToMap
 * var addToMap = [triangleGrid];
 */
function triangleGrid<P extends GeoJsonProperties = GeoJsonProperties>(
  bbox: BBox,
  cellSide: number,
  options: {
    units?: Units;
    properties?: P;
    mask?: Feature<Polygon | MultiPolygon | null> | Polygon | MultiPolygon;
  } = {}
): FeatureCollection<Polygon, P> {
  if (!isRecord(options)) throw new Error("options must be an object");
  if (options.properties != null && !isRecord(options.properties))
    throw new Error("options.properties must be an object");
  const [west, south, east, north] = parseBBox(bbox);
  if (!Number.isFinite(cellSide) || cellSide <= 0)
    throw new Error("cellSide must be a finite positive number");
  radiansToLength(0, options.units);
  const maskParts =
    options.mask !== undefined ? parseMask(options.mask) : undefined;
  const baseProperties = options.properties ?? null;
  const empty = () => featureCollection([]) as FeatureCollection<Polygon, P>;

  const boxWidth = east - west;
  const boxHeight = north - south;
  if (boxWidth === 0 || boxHeight === 0) return empty();

  const distOpts = { units: options.units };
  // Avoid degenerate zero-radius parallel at +/-90 deg latitude
  const refLat =
    Math.abs(Math.cos((south * Math.PI) / 180)) < 1e-12
      ? (south + north) / 2
      : south;
  const cosRefLat = Math.abs(Math.cos((refLat * Math.PI) / 180));
  if (cosRefLat < 1e-12) return empty();

  // Arc length for >= 360 deg spans where distance() wraps modulo 360 to 0
  const spanDist = (a: Position, b: Position, span: number, k = 1) =>
    span >= 360
      ? radiansToLength(span * (Math.PI / 180) * k, options.units)
      : distance(a, b, distOpts);
  const xDist = spanDist([west, refLat], [east, refLat], boxWidth, cosRefLat);
  const yDist = spanDist([west, south], [west, north], boxHeight);
  if (!Number.isFinite(xDist) || !Number.isFinite(yDist))
    throw new Error(`grid size exceeds maximum allowed cells (${MAX_CELLS})`);
  if (xDist === 0 || yDist === 0) return empty();

  const cellWidth = (cellSide / xDist) * boxWidth;
  const cellHeight = (cellSide / yDist) * boxHeight;
  if (
    !Number.isFinite(cellWidth) ||
    !Number.isFinite(cellHeight) ||
    !Number.isFinite(east + cellWidth) ||
    !Number.isFinite(north + cellHeight)
  )
    return empty();
  const stalls = (v: number, s: number) => {
    const n = v + s;
    return n <= v || n + s <= n;
  };
  if (
    cellWidth <= 0 ||
    cellHeight <= 0 ||
    stalls(west, cellWidth) ||
    stalls(east, cellWidth) ||
    stalls(south, cellHeight) ||
    stalls(north, cellHeight)
  )
    throw new Error("cellSide is too small for the given bbox");

  const maxY = north <= 90 ? 90 : Infinity;
  const xEps = Math.min(1e-12 * Math.max(1, boxWidth), cellWidth * 1e-6);
  const yEps = Math.min(1e-12 * Math.max(1, boxHeight), cellHeight * 1e-6);
  const maxSpanY =
    north <= 90
      ? Math.min(boxHeight + yEps, 90 - south - cellHeight + yEps)
      : boxHeight + yEps;
  if (maxSpanY < 0) return empty();

  const cols = Math.floor((boxWidth + xEps) / cellWidth) + 1;
  const rows = Math.floor(maxSpanY / cellHeight) + 1;
  const cellCount = cols * rows * 2;
  if (!Number.isFinite(cellCount) || cellCount > MAX_CELLS)
    throw new Error(`grid size exceeds maximum allowed cells (${MAX_CELLS})`);
  const mask = maskParts
    ? alignMask(maskParts, [
        west,
        south,
        north,
        west + cols * cellWidth,
        Math.min(maxY, south + rows * cellHeight),
      ])
    : maskParts;
  if (mask === null) return empty();

  const results: Feature<Polygon>[] = [];
  for (let xi = 0; xi < cols; xi++) {
    const [x, x1] = [west + xi * cellWidth, west + (xi + 1) * cellWidth];
    if (x1 <= x) continue;
    const colMask = mask?.filter((p) => p[3] > x && p[1] < x1);
    if (colMask?.length === 0) continue;
    for (let yi = 0; yi < rows; yi++) {
      const y = south + yi * cellHeight;
      const y1 = Math.min(maxY, south + (yi + 1) * cellHeight);
      if (y1 <= y) continue;
      const pushCell = (ring: [number, number][], diag: number) => {
        if (!colMask || inMask(colMask, [x, y, x1, y1], diag)) {
          const cell = polygon([ring.map(([px, py]) => [px, py])]);
          if (baseProperties !== null)
            cell.properties = structuredClone(baseProperties);
          results.push(cell);
        }
      };
      const a: [number, number] = [x, y];
      const b: [number, number] = [x, y1];
      const c: [number, number] = [x1, y1];
      const d: [number, number] = [x1, y];
      if (xi % 2 === yi % 2) {
        pushCell([a, b, d, a], 0);
        pushCell([b, c, d, b], 1);
      } else if (xi % 2 === 0) {
        pushCell([a, c, d, a], 2);
        pushCell([a, b, c, a], 3);
      } else {
        pushCell([a, b, c, a], 3);
        pushCell([a, c, d, a], 2);
      }
    }
  }
  return featureCollection(results) as FeatureCollection<Polygon, P>;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

// Parse 4D/6D RFC 7946 bbox and unwrap antimeridian spans (west > east)
function parseBBox(bbox: unknown): [number, number, number, number] {
  if (!Array.isArray(bbox) || (bbox.length !== 4 && bbox.length !== 6))
    throw new Error("bbox must be an array of 4 or 6 finite numbers");
  for (let i = 0; i < bbox.length; i++) {
    if (!Number.isFinite(bbox[i]))
      throw new Error("bbox must contain only finite numbers");
  }
  const nums = bbox as number[];
  const west = nums[0];
  const south = nums[1];
  let east = nums.length === 6 ? nums[3] : nums[2];
  const north = nums.length === 6 ? nums[4] : nums[3];
  if (south > north)
    throw new Error("bbox south must be less than or equal to north");
  if (west > east) east += 360;
  if (west > east)
    throw new Error("bbox west must be less than or equal to east");
  if (!Number.isFinite(east - west) || !Number.isFinite(north - south))
    throw new Error("bbox span must be finite");
  return [west, south, east, north];
}

type MaskPart = [Position[][], number, number, number, number];

// Validate Polygon/MultiPolygon mask and extract per-part bounding boxes
function parseMask(rawMask: unknown): MaskPart[] | null {
  if (!isRecord(rawMask)) throw new Error(INVALID_MASK);
  const geom = rawMask.type === "Feature" ? rawMask.geometry : rawMask;
  if (rawMask.type === "Feature" && geom === null) return null;
  if (
    !isRecord(geom) ||
    (geom.type !== "Polygon" && geom.type !== "MultiPolygon") ||
    !Array.isArray(geom.coordinates)
  )
    throw new Error(INVALID_MASK);
  if (geom.coordinates.length === 0) return null;

  const polys = (
    geom.type === "MultiPolygon" ? geom.coordinates : [geom.coordinates]
  ) as Position[][][];
  const parts: MaskPart[] = [];
  for (const poly of polys) {
    if (!Array.isArray(poly) || poly.length === 0)
      throw new Error(INVALID_MASK);
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const ring of poly) {
      if (!Array.isArray(ring) || ring.length < 4)
        throw new Error(
          "Each LinearRing of a Polygon must have 4 or more Positions."
        );
      for (const pos of ring) {
        if (!Array.isArray(pos) || pos.length < 2)
          throw new Error(INVALID_COORDS);
        for (let c = 0; c < pos.length; c++) {
          if (!Number.isFinite(pos[c])) throw new Error(INVALID_COORDS);
        }
        [minX, maxX] = [Math.min(minX, pos[0]), Math.max(maxX, pos[0])];
        [minY, maxY] = [Math.min(minY, pos[1]), Math.max(maxY, pos[1])];
      }
      const last = ring[ring.length - 1];
      if (ring[0][0] !== last[0] || ring[0][1] !== last[1])
        throw new Error("First and last Position are not equivalent.");
    }
    if (!Number.isFinite(maxX - minX + (maxY - minY)))
      throw new Error(INVALID_COORDS);
    parts.push([poly, minX, minY, maxX, maxY]);
  }
  return parts;
}

// Shift geographic mask parts by 360 deg into [west, gridMaxX] across +/-180
function alignMask(parts: MaskPart[], ext: number[]): MaskPart[] | null {
  const [west, south, north, gridMaxX, gridMaxY] = ext;
  const boxGeo = west >= -540 && gridMaxX <= 540 && south >= -90 && north <= 90;
  const aligned: MaskPart[] = [];
  for (const [poly, px0, py0, px1, py1] of parts) {
    if (py1 <= south || py0 >= gridMaxY) continue;
    const geo = boxGeo && px0 >= -540 && px1 <= 540 && py0 >= -90 && py1 <= 90;
    const k0 = geo ? Math.ceil((west - px1) / 360) : 0;
    const k1 = geo ? Math.floor((gridMaxX - px0) / 360) : 0;
    for (let k = k0; k <= k1; k++) {
      const shift = k * 360;
      if (px1 + shift <= west || px0 + shift >= gridMaxX) continue;
      const shifted =
        k === 0 ? poly : poly.map((r) => r.map((p) => [p[0] + shift, p[1]]));
      aligned.push([shifted, px0 + shift, py0, px1 + shift, py1]);
    }
  }
  return aligned.length === 0 ? null : aligned;
}

// Positive-area overlap between right triangle in [x, x1] x [y, y1] and mask
function inMask(m: MaskPart[], box: number[], diag: number) {
  const [x, y, x1, y1] = box;
  const [w, h] = [x1 - x, y1 - y];
  const ux = Math.max(Math.abs(x), Math.abs(x1)) / w;
  const uy = Math.max(Math.abs(y), Math.abs(y1)) / h;
  const tol = Math.max(1e-12, Math.min(2 * Number.EPSILON * (ux + uy), 1e-6));
  const [sy, off] = diag < 2 ? [1, 1] : [-1, 0];
  const sgn = diag === 0 || diag === 3 ? -1 : 1;
  // Sutherland-Hodgman clip of shifted ring to right triangle in [0, w] x [0, h]
  const clipRing = (r: Position[]) => {
    let pts = r.slice(0, -1).map((p) => [p[0] - x, p[1] - y]);
    for (let e = 0; e < 5 && pts.length >= 3; e++) {
      const next: number[][] = [];
      const ax = e >> 1;
      const c = (e & 1) * (ax ? h : w);
      const sd =
        e < 4
          ? (p: number[]) => (e & 1 ? c - p[ax] : p[ax])
          : (p: number[]) => sgn * (p[0] / w + sy * (p[1] / h) - off);
      let a = pts[pts.length - 1];
      let da = sd(a);
      for (const b of pts) {
        const db = sd(b);
        if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
          const t = da / (da - db);
          next.push([
            e < 4 && !ax ? c : a[0] + (b[0] - a[0]) * t,
            e < 4 && ax ? c : a[1] + (b[1] - a[1]) * t,
          ]);
        }
        if (db >= 0) next.push(b);
        [a, da] = [b, db];
      }
      pts = next;
    }
    let area = 0;
    for (let i = 0, n = pts.length; n >= 3 && i < n; i++) {
      const [p, q] = [pts[i], pts[(i + 1) % n]];
      area += (p[0] / w) * (q[1] / h) - (q[0] / w) * (p[1] / h);
    }
    return Math.abs(area) * 0.5;
  };
  for (const [rings, bx0, by0, bx1, by1] of m) {
    if (bx1 <= x || bx0 >= x1 || by1 <= y || by0 >= y1) continue;
    let frac = clipRing(rings[0]);
    for (let r = 1; r < rings.length && frac > tol; r++)
      frac -= clipRing(rings[r]);
    if (frac > tol) return true;
  }
  return false;
}

export { triangleGrid };
export default triangleGrid;
