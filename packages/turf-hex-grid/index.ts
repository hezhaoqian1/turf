import { distance } from "@turf/distance";
import { intersect } from "@turf/intersect";
import {
  Feature,
  FeatureCollection,
  GeoJsonProperties,
  Polygon,
  Position,
  BBox,
  MultiPolygon,
} from "geojson";
import {
  feature,
  polygon,
  featureCollection,
  radiansToLength,
  Units,
} from "@turf/helpers";

const MAX_CELLS = 1_000_000;
const INVALID_MASK =
  "options.mask must be a Polygon or MultiPolygon Feature or Geometry";
const INVALID_COORDS =
  "Coordinates must contain arrays of at least two finite numbers";
type MaskPart = [Feature<Polygon>, number, number, number, number];

/**
 * Takes a bounding box and the diameter of the cell and returns a {@link FeatureCollection} of flat-topped
 * hexagons or triangles ({@link Polygon} features) aligned in an "odd-q" vertical grid as
 * described in [Hexagonal Grids](http://www.redblobgames.com/grids/hexagons/).
 *
 * @function
 * @param {BBox} bbox extent in [minX, minY, maxX, maxY] order
 * @param {number} cellSide length of the side of the the hexagons or triangles, in units. It will also coincide with the
 * radius of the circumcircle of the hexagons.
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units='kilometers'] used in calculating cell size. Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}.
 * @param {Object} [options.properties={}] passed to each hexagon or triangle of the grid
 * @param {Feature<Polygon | MultiPolygon>} [options.mask] if passed a Polygon or MultiPolygon, the grid Points will be created only inside it
 * @param {boolean} [options.triangles=false] whether to return as triangles instead of hexagons
 * @returns {FeatureCollection<Polygon>} a hexagonal grid
 * @example
 * var bbox = [-96,31,-84,40];
 * var cellSide = 50;
 * var options = {units: 'miles'};
 *
 * var hexgrid = turf.hexGrid(bbox, cellSide, options);
 *
 * //addToMap
 * var addToMap = [hexgrid];
 */
function hexGrid<P extends GeoJsonProperties = GeoJsonProperties>(
  bbox: BBox,
  cellSide: number,
  options: {
    units?: Units;
    triangles?: boolean;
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
    options.mask !== undefined
      ? prepareMask(options.mask, west, south, east, north)
      : undefined;
  // Issue => https://github.com/Turfjs/turf/issues/1284
  const baseProperties = options.properties ?? null;
  const empty = () => featureCollection([]) as FeatureCollection<Polygon, P>;

  const box_width = east - west;
  const box_height = north - south;
  if (box_width === 0 || box_height === 0) return empty();

  const centerY = (south + north) / 2;
  const centerX = (west + east) / 2;
  const distOpts = { units: options.units };

  // https://github.com/Turfjs/turf/issues/758
  // Parallel arc length for >= 360 deg spans where distance() wraps modulo 360 to 0.
  const xDist =
    box_width >= 360
      ? radiansToLength(
          ((box_width * Math.PI) / 180) *
            Math.abs(Math.cos((centerY * Math.PI) / 180)),
          options.units
        )
      : distance([west, centerY], [east, centerY], distOpts);
  const absH = Math.abs(box_height);
  const yDist =
    absH >= 360
      ? radiansToLength(absH * (Math.PI / 180), options.units)
      : distance([centerX, south], [centerX, north], distOpts);
  if (xDist === 0 || yDist === 0) return empty();

  const cellWidth = ((cellSide * 2) / xDist) * box_width;
  const cellHeight = ((cellSide * 2) / yDist) * box_height;
  if (!Number.isFinite(cellWidth) || !Number.isFinite(cellHeight))
    return empty();
  const radius = cellWidth / 2;

  const hex_width = radius * 2;
  const hex_height = (Math.sqrt(3) / 2) * cellHeight;
  if (hex_width <= 0 || hex_height === 0)
    throw new Error("cellSide is too small for the given bbox");

  const x_interval = (3 / 4) * hex_width;
  const y_interval = hex_height;

  // adjust box_width and box_height so all hexagons will be inside the bbox
  const x_count = Math.floor(
    (box_width - hex_width) / (hex_width - radius / 2)
  );
  const y_count = Math.floor((box_height - hex_height) / hex_height);
  if (x_count < 0 || y_count < 0) return empty();

  const cols = x_count + 1;
  const hexCount = cols * (y_count + 1) - Math.floor(cols / 2);
  const cellCount = options.triangles === true ? hexCount * 6 : hexCount;
  if (!Number.isFinite(cellCount) || cellCount > MAX_CELLS)
    throw new Error(`grid size exceeds maximum allowed cells (${MAX_CELLS})`);
  if (maskParts === null) return empty();

  const x_adjust =
    (x_count * x_interval - radius / 2 - box_width) / 2 -
    radius / 2 +
    x_interval / 2;
  let y_adjust = (box_height - y_count * hex_height) / 2;
  const hasOffsetY = y_count * hex_height - box_height > hex_height / 2;
  if (hasOffsetY) y_adjust -= hex_height / 4;

  // Precompute cosines and sines of angles used in hexagon creation for performance gain
  const cosines = [];
  const sines = [];
  for (let i = 0; i < 6; i++) {
    const angle = ((2 * Math.PI) / 6) * i;
    cosines.push(Math.cos(angle));
    sines.push(Math.sin(angle));
  }

  const results: Feature<Polygon>[] = [];
  const pushCell = (cell: Feature<Polygon>) => {
    if (!maskParts) return results.push(cell);
    const ring = cell.geometry.coordinates[0];
    let [cx0, cy0, cx1, cy1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < ring.length - 1; i++) {
      const p = ring[i];
      if (p[0] < cx0) cx0 = p[0];
      if (p[0] > cx1) cx1 = p[0];
      if (p[1] < cy0) cy0 = p[1];
      if (p[1] > cy1) cy1 = p[1];
    }
    for (const [part, bx0, by0, bx1, by1] of maskParts) {
      if (bx1 <= cx0 || bx0 >= cx1 || by1 <= cy0 || by0 >= cy1) continue;
      if (intersect(featureCollection([part, cell]))) return results.push(cell);
    }
  };
  for (let x = 0; x <= x_count; x++) {
    for (let y = 0; y <= y_count; y++) {
      const isOdd = x % 2 === 1;
      if (y === 0 && isOdd) continue;
      if (y === 0 && hasOffsetY) continue;

      const center_x = x * x_interval + west - x_adjust;
      let center_y = y * y_interval + south + y_adjust;
      if (isOdd) center_y -= hex_height / 2;

      if (options.triangles === true) {
        hexTriangles(
          [center_x, center_y],
          radius,
          cellHeight / 2,
          baseProperties,
          cosines,
          sines
        ).forEach(pushCell);
      } else {
        pushCell(
          hexagon(
            [center_x, center_y],
            radius,
            cellHeight / 2,
            cloneProperties(baseProperties),
            cosines,
            sines
          )
        );
      }
    }
  }

  return featureCollection(results) as FeatureCollection<Polygon, P>;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function cloneProperties(props: GeoJsonProperties): GeoJsonProperties {
  return props ? structuredClone(props) : {};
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
  // Preserve south > north (A2 hold: turf-interpolate hex-zValue-bbox.geojson)
  if (west > east) east += 360;
  if (west > east)
    throw new Error("bbox west must be less than or equal to east");
  if (!Number.isFinite(east - west) || !Number.isFinite(north - south))
    throw new Error("bbox span must be finite");
  return [west, south, east, north];
}

// Validate Polygon/MultiPolygon mask and shift geographic parts by 360 deg into [west, east]
function prepareMask(
  rawMask: unknown,
  west: number,
  south: number,
  east: number,
  north: number
): MaskPart[] | null {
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
  const loY = Math.min(south, north);
  const hiY = Math.max(south, north);
  const bboxGeo = west >= -540 && east <= 540 && loY >= -90 && hiY <= 90;
  const aligned: MaskPart[] = [];
  for (const poly of polys) {
    if (!Array.isArray(poly) || poly.length === 0)
      throw new Error(INVALID_MASK);
    let [px0, py0, px1, py1] = [Infinity, Infinity, -Infinity, -Infinity];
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
        if (pos[0] < px0) px0 = pos[0];
        if (pos[0] > px1) px1 = pos[0];
        if (pos[1] < py0) py0 = pos[1];
        if (pos[1] > py1) py1 = pos[1];
      }
      const last = ring[ring.length - 1];
      if (ring[0][0] !== last[0] || ring[0][1] !== last[1])
        throw new Error("First and last Position are not equivalent.");
    }
    if (py1 <= loY || py0 >= hiY) continue;
    const geo = bboxGeo && px0 >= -540 && px1 <= 540 && py0 >= -90 && py1 <= 90;
    const k0 = geo ? Math.ceil((west - px1) / 360) : 0;
    const k1 = geo ? Math.floor((east - px0) / 360) : 0;
    for (let k = k0; k <= k1; k++) {
      const shift = k * 360;
      const sx0 = px0 + shift;
      const sx1 = px1 + shift;
      if (sx1 <= west || sx0 >= east) continue;
      const coordinates =
        k === 0 ? poly : poly.map((r) => r.map((p) => [p[0] + shift, p[1]]));
      const part = feature({ type: "Polygon", coordinates });
      aligned.push([part, sx0, py0, sx1, py1]);
    }
  }
  return aligned.length ? aligned : null;
}

/**
 * Creates hexagon
 *
 * @private
 * @param {Array<number>} center of the hexagon
 * @param {number} rx half hexagon width
 * @param {number} ry half hexagon height
 * @param {Object} properties passed to each hexagon
 * @param {Array<number>} cosines precomputed
 * @param {Array<number>} sines precomputed
 * @returns {Feature<Polygon>} hexagon
 */
function hexagon(
  center: number[],
  rx: number,
  ry: number,
  properties: GeoJsonProperties,
  cosines: number[],
  sines: number[]
) {
  const vertices = [];
  for (let i = 0; i < 6; i++) {
    const x = center[0] + rx * cosines[i];
    const y = center[1] + ry * sines[i];
    vertices.push([x, y]);
  }
  //first and last vertex must be the same
  vertices.push(vertices[0].slice());
  return polygon([vertices], properties);
}

/**
 * Creates triangles composing an hexagon
 *
 * @private
 * @param {Array<number>} center of the hexagon
 * @param {number} rx half triangle width
 * @param {number} ry half triangle height
 * @param {Object} properties passed to each triangle
 * @param {Array<number>} cosines precomputed
 * @param {Array<number>} sines precomputed
 * @returns {Array<Feature<Polygon>>} triangles
 */
function hexTriangles(
  center: number[],
  rx: number,
  ry: number,
  properties: GeoJsonProperties,
  cosines: number[],
  sines: number[]
) {
  const triangles = [];
  for (let i = 0; i < 6; i++) {
    const vertices = [];
    vertices.push(center.slice());
    vertices.push([center[0] + rx * cosines[i], center[1] + ry * sines[i]]);
    vertices.push([
      center[0] + rx * cosines[(i + 1) % 6],
      center[1] + ry * sines[(i + 1) % 6],
    ]);
    vertices.push(center.slice());
    triangles.push(polygon([vertices], cloneProperties(properties)));
  }
  return triangles;
}

export { hexGrid };
export default hexGrid;
