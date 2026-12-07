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
import { intersect } from "@turf/intersect";
import {
  feature,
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

  // Parallel arc length for >= 360 deg spans where distance() wraps modulo 360 to 0
  const xDist =
    boxWidth >= 360
      ? radiansToLength(boxWidth * (Math.PI / 180) * cosRefLat, options.units)
      : distance([west, refLat], [east, refLat], distOpts);
  const yDist = distance([west, south], [west, north], distOpts);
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
  const polarEps =
    north <= 90
      ? Math.min(1e-12 * Math.max(1, boxHeight), cellHeight * 1e-6)
      : 0;
  const yLimit = Math.min(north, maxY - cellHeight + polarEps);
  if (yLimit < south) return empty();

  const cols = Math.floor(boxWidth / cellWidth) + 1;
  const rows = Math.floor((yLimit - south) / cellHeight) + 1;
  const cellCount = cols * rows * 2;
  if (!Number.isFinite(cellCount) || cellCount > MAX_CELLS)
    throw new Error(`grid size exceeds maximum allowed cells (${MAX_CELLS})`);
  const maskFeature = maskParts
    ? alignMask(maskParts, west, east + cellWidth)
    : maskParts;
  if (maskFeature === null) return empty();

  const results: Feature<Polygon>[] = [];
  const pushCell = (ring: Position[]) => {
    const cell = polygon([ring]);
    if (!maskFeature || intersect(featureCollection([maskFeature, cell]))) {
      if (baseProperties !== null) {
        cell.properties = structuredClone(baseProperties);
      }
      results.push(cell);
    }
  };

  let xi = 0;
  let currentX = west;
  while (currentX <= east) {
    let yi = 0;
    let currentY = south;
    const x1 = currentX + cellWidth;
    while (
      currentY <= north &&
      (maxY === Infinity || south + (yi + 1) * cellHeight <= maxY + polarEps)
    ) {
      const rawY1 = currentY + cellHeight;
      const y1 = rawY1 > maxY ? maxY : rawY1;
      if (y1 <= currentY) break;
      if (xi % 2 === yi % 2) {
        pushCell([
          [currentX, currentY],
          [currentX, y1],
          [x1, currentY],
          [currentX, currentY],
        ]);
        pushCell([
          [currentX, y1],
          [x1, y1],
          [x1, currentY],
          [currentX, y1],
        ]);
      } else if (xi % 2 === 0) {
        pushCell([
          [currentX, currentY],
          [x1, y1],
          [x1, currentY],
          [currentX, currentY],
        ]);
        pushCell([
          [currentX, currentY],
          [currentX, y1],
          [x1, y1],
          [currentX, currentY],
        ]);
      } else {
        pushCell([
          [currentX, currentY],
          [currentX, y1],
          [x1, y1],
          [currentX, currentY],
        ]);
        pushCell([
          [currentX, currentY],
          [x1, y1],
          [x1, currentY],
          [currentX, currentY],
        ]);
      }
      currentY += cellHeight;
      yi++;
    }
    xi++;
    currentX += cellWidth;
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

type MaskPart = [poly: Position[][], minX: number, maxX: number];

// Validate Polygon/MultiPolygon mask and extract per-part longitude bounds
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
    let minX = Infinity;
    let maxX = -Infinity;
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
        if (pos[0] < minX) minX = pos[0];
        if (pos[0] > maxX) maxX = pos[0];
      }
      const last = ring[ring.length - 1];
      if (ring[0][0] !== last[0] || ring[0][1] !== last[1])
        throw new Error("First and last Position are not equivalent.");
    }
    parts.push([poly, minX, maxX]);
  }
  return parts;
}

// Shift validated mask parts by 360 deg into [west, gridMaxX] across +/-180
function alignMask(
  parts: MaskPart[],
  west: number,
  gridMaxX: number
): Feature<Polygon | MultiPolygon> | null {
  const inRange = west >= -180 && gridMaxX <= 180;
  const aligned: Position[][][] = [];
  for (const [poly, minX, maxX] of parts) {
    if (inRange && minX >= -180 && maxX <= 180) {
      aligned.push(poly);
      continue;
    }
    const kMin = Math.ceil((west - maxX) / 360);
    const kMax = Math.floor((gridMaxX - minX) / 360);
    if (
      !Number.isSafeInteger(kMin * 360) ||
      !Number.isSafeInteger(kMax * 360) ||
      kMax - kMin > 16
    )
      throw new Error("bbox longitude span is too large for mask alignment");
    for (let k = kMin; k <= kMax; k++) {
      const shift = k * 360;
      if (maxX + shift <= west || minX + shift >= gridMaxX) continue;
      aligned.push(
        k === 0 ? poly : poly.map((r) => r.map((p) => [p[0] + shift, p[1]]))
      );
    }
  }
  if (aligned.length === 0) return null;
  return aligned.length === 1
    ? feature({ type: "Polygon", coordinates: aligned[0] })
    : feature({ type: "MultiPolygon", coordinates: aligned });
}

export { triangleGrid };
export default triangleGrid;
