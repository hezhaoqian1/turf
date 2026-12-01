import {
  Feature,
  FeatureCollection,
  MultiLineString,
  LineString,
  GeoJsonProperties,
  BBox,
  Position,
} from "geojson";
import { getGeom } from "@turf/invariant";
import { polygon, multiPolygon } from "@turf/helpers";
import { clone } from "@turf/clone";

const PI_OVER_180 = Math.PI / 180;
const TWO_PI = 2 * Math.PI;
const FOUR_PI = 4 * Math.PI;

interface RingMeta {
  coords: Position[];
  n: number;
  bbox: BBox;
  allGeo360: boolean;
  isFullLonWorldRing: boolean;
  hasAntimeridianJump: boolean;
  isPolar: boolean;
  netWrappedLon: number;
  minUnwrappedLon: number;
  maxUnwrappedLon: number;
  unwrappedLonSpan: number;
  latSpan: number;
}

type AreaRegime = "planar" | "antimeridian" | "polar";

/**
 * Converts (Multi)LineString(s) to Polygon(s).
 *
 * @function
 * @param {FeatureCollection|Feature<LineString|MultiLineString>} lines Features to convert
 * @param {Object} [options={}] Optional parameters
 * @param {Object} [options.properties={}] translates GeoJSON properties to Feature
 * @param {boolean} [options.autoComplete=true] auto complete linestrings (matches first & last coordinates)
 * @param {boolean} [options.orderCoords=true] sorts linestrings to place outer ring at the first position of the coordinates
 * @param {boolean} [options.mutate=false] mutate the original linestring using autoComplete (matches first & last coordinates)
 * @returns {Feature<Polygon|MultiPolygon>} converted to Polygons
 * @example
 * var line = turf.lineString([[125, -30], [145, -30], [145, -20], [125, -20], [125, -30]]);
 *
 * var polygon = turf.lineToPolygon(line);
 *
 * //addToMap
 * var addToMap = [polygon];
 */
function lineToPolygon<G extends LineString | MultiLineString>(
  lines: Feature<G> | FeatureCollection<G> | G,
  options: {
    properties?: GeoJsonProperties;
    autoComplete?: boolean;
    orderCoords?: boolean;
    mutate?: boolean;
  } = {}
) {
  if (!isPlainObject(options)) {
    throw new Error("options is invalid");
  }
  const hasExplicitProperties = options.properties !== undefined;
  if (
    hasExplicitProperties &&
    options.properties !== null &&
    !isPlainObject(options.properties)
  ) {
    throw new Error("properties must be an object or null");
  }
  if (
    options.autoComplete !== undefined &&
    typeof options.autoComplete !== "boolean"
  ) {
    throw new Error("autoComplete must be a boolean");
  }
  if (
    options.orderCoords !== undefined &&
    typeof options.orderCoords !== "boolean"
  ) {
    throw new Error("orderCoords must be a boolean");
  }
  if (options.mutate !== undefined && typeof options.mutate !== "boolean") {
    throw new Error("mutate must be a boolean");
  }

  const autoComplete = options.autoComplete ?? true;
  const orderCoords = options.orderCoords ?? true;
  const mutate = options.mutate ?? false;

  // Validate all inputs before cloning or mutating caller data.
  validateInput(lines, autoComplete);

  const explicitProperties = hasExplicitProperties
    ? options.properties === null
      ? {}
      : clonePropertiesObject(options.properties)
    : undefined;

  if (!mutate) {
    lines = clone(lines);
  }

  switch (lines.type) {
    case "FeatureCollection": {
      const coords: Position[][][] = [];
      for (let i = 0; i < lines.features.length; i++) {
        coords.push(
          lineStringToPolygon(lines.features[i], {}, autoComplete, orderCoords)
            .geometry.coordinates
        );
      }
      return multiPolygon(coords, explicitProperties ?? {});
    }
    default:
      return lineStringToPolygon(
        lines,
        explicitProperties,
        autoComplete,
        orderCoords
      );
  }
}

// Convert a single Feature or Geometry of LineString / MultiLineString to a Polygon Feature.
function lineStringToPolygon<G extends LineString | MultiLineString>(
  line: Feature<G> | G,
  properties: GeoJsonProperties | undefined,
  autoComplete: boolean,
  orderCoords: boolean
) {
  const resolvedProperties =
    properties !== undefined
      ? properties
      : line.type === "Feature"
        ? clonePropertiesObject(line.properties)
        : {};
  const geom = getGeom(line);
  const type = geom.type;

  switch (type) {
    case "LineString": {
      const ring = autoComplete
        ? autoCompleteCoords(geom.coordinates)
        : geom.coordinates;
      return polygon([ring], resolvedProperties);
    }
    case "MultiLineString": {
      const rawRings = geom.coordinates;
      const rings: Position[][] = [];
      for (let i = 0; i < rawRings.length; i++) {
        rings.push(
          autoComplete ? autoCompleteCoords(rawRings[i]) : rawRings[i]
        );
      }
      const multiCoords = orderCoords ? orderMultiLineRings(rings) : rings;
      return polygon(multiCoords, resolvedProperties);
    }
    default:
      throw new Error("geometry type " + String(type) + " is not supported");
  }
}

// Check if a value is a non-null, non-array object.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Check if a value is a plain object (Object.prototype or null prototype).
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Deep-clone plain JSON-style property values to avoid aliasing caller objects.
function clonePropertyValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(clonePropertyValue);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const clonedVal = clonePropertyValue(value[key]);
      if (key === "__proto__") {
        Object.defineProperty(out, key, {
          value: clonedVal,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        out[key] = clonedVal;
      }
    }
    return out;
  }
  return value;
}

// Clone a GeoJsonProperties object (falling back to {} for null/undefined).
function clonePropertiesObject(
  properties: GeoJsonProperties | undefined
): GeoJsonProperties {
  if (!properties || !isPlainObject(properties)) {
    return {};
  }
  return clonePropertyValue(properties) as GeoJsonProperties;
}

// Validate a single GeoJSON Position across all dimensions (dense, length >= 2, finite numbers).
function validatePosition(pos: unknown): void {
  if (!Array.isArray(pos) || pos.length < 2) {
    throw new Error("coordinates must contain finite numbers");
  }
  for (let i = 0; i < pos.length; i++) {
    if (!(i in pos)) {
      throw new Error("coordinates must contain finite numbers");
    }
    const v = pos[i];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error("coordinates must contain finite numbers");
    }
  }
}

// Validate a candidate LinearRing coordinate array before cloning/mutation.
function validateRingCandidate(coords: unknown, autoComplete: boolean): void {
  if (!Array.isArray(coords) || coords.length === 0) {
    throw new Error("line must contain coordinates");
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error("coordinates must contain finite numbers");
    }
    validatePosition(coords[i]);
  }
  const ring = coords as Position[];
  const isClosed = positionsEqual(ring[0], ring[ring.length - 1]);
  if (autoComplete) {
    const finalLength = isClosed ? ring.length : ring.length + 1;
    if (finalLength < 4) {
      throw new Error(
        "Each LinearRing of a Polygon must have 4 or more Positions."
      );
    }
  } else {
    if (ring.length < 4) {
      throw new Error(
        "Each LinearRing of a Polygon must have 4 or more Positions."
      );
    }
    if (!isClosed) {
      throw new Error("First and last Position are not equivalent.");
    }
  }
}

// Validate a LineString or MultiLineString Geometry object.
function validateGeometry(geom: unknown, autoComplete: boolean): void {
  if (!isRecord(geom)) {
    throw new Error("feature geometry is required");
  }
  const type = geom.type;
  if (typeof type !== "string") {
    throw new Error("feature geometry is required");
  }
  if (type !== "LineString" && type !== "MultiLineString") {
    throw new Error("geometry type " + type + " is not supported");
  }
  const coords = geom.coordinates;
  if (!Array.isArray(coords) || coords.length === 0) {
    throw new Error("line must contain coordinates");
  }
  if (type === "LineString") {
    validateRingCandidate(coords, autoComplete);
    return;
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error("line must contain coordinates");
    }
    validateRingCandidate(coords[i], autoComplete);
  }
}

// Validate top-level GeoJSON input (Feature, FeatureCollection, LineString, or MultiLineString).
function validateInput(lines: unknown, autoComplete: boolean): void {
  if (lines === null || lines === undefined) {
    throw new Error("lines is required");
  }
  if (!isRecord(lines)) {
    throw new Error("lines must be a valid GeoJSON object");
  }
  const type = lines.type;
  if (typeof type !== "string") {
    throw new Error("lines must be a valid GeoJSON object");
  }
  switch (type) {
    case "FeatureCollection": {
      const features = lines.features;
      if (!Array.isArray(features)) {
        throw new Error("features must be an Array");
      }
      for (let i = 0; i < features.length; i++) {
        if (!(i in features)) {
          throw new Error("feature must be a valid GeoJSON Feature");
        }
        const feat = features[i];
        if (!isRecord(feat) || feat.type !== "Feature") {
          throw new Error("feature must be a valid GeoJSON Feature");
        }
        validateGeometry(feat.geometry, autoComplete);
      }
      return;
    }
    case "Feature":
      validateGeometry(lines.geometry, autoComplete);
      return;
    case "LineString":
    case "MultiLineString":
      validateGeometry(lines, autoComplete);
      return;
    default:
      throw new Error("geometry type " + type + " is not supported");
  }
}

// Exact full-dimension position equivalence (matching @turf/helpers polygon()).
function positionsEqual(a: Position, b: Position): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

// Auto-complete ring coordinates by appending a cloned copy of the first position when needed.
function autoCompleteCoords(coords: Position[]): Position[] {
  const first = coords[0];
  const last = coords[coords.length - 1];
  if (!positionsEqual(first, last)) {
    coords.push(first.slice());
  }
  return coords;
}

// Shortest signed longitude delta in [-180, 180], preserving +-180 edge signs.
function wrapLonDeltaDeg(rawDelta: number): number {
  if (rawDelta >= -180 && rawDelta <= 180) {
    return rawDelta;
  }
  if (rawDelta > 180 && rawDelta <= 540) {
    return rawDelta - 360;
  }
  if (rawDelta < -180 && rawDelta >= -540) {
    return rawDelta + 360;
  }
  const wrapped = ((((rawDelta + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && rawDelta > 0 ? 180 : wrapped;
}

// Analyze a closed ring for planar bbox, world-box span, antimeridian unwrapping, and polar winding.
function analyzeRing(coords: Position[]): RingMeta {
  const last = coords.length - 1;
  const isClosed =
    coords.length >= 2 &&
    coords[0][0] === coords[last][0] &&
    coords[0][1] === coords[last][1];
  const n = isClosed ? last : coords.length;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let allGeo360 = true;
  let hasAntimeridianJump = false;
  let netWrappedLon = 0;
  let unwrappedLon = coords[0][0];
  let minUnwrappedLon = unwrappedLon;
  let maxUnwrappedLon = unwrappedLon;
  let minVerticalEdgeLon = Infinity;
  let maxVerticalEdgeLon = -Infinity;

  for (let i = 0; i < n; i++) {
    const curr = coords[i];
    const currLon = curr[0];
    const currLat = curr[1];
    if (currLon < minX) minX = currLon;
    if (currLat < minY) minY = currLat;
    if (currLon > maxX) maxX = currLon;
    if (currLat > maxY) maxY = currLat;

    if (n >= 2) {
      const next = coords[i + 1 === n ? 0 : i + 1];
      const nextLon = next[0];
      const nextLat = next[1];
      if (Math.abs(currLon - nextLon) <= 1e-12 && currLat !== nextLat) {
        const edgeMin = currLon < nextLon ? currLon : nextLon;
        const edgeMax = currLon > nextLon ? currLon : nextLon;
        if (edgeMin < minVerticalEdgeLon) minVerticalEdgeLon = edgeMin;
        if (edgeMax > maxVerticalEdgeLon) maxVerticalEdgeLon = edgeMax;
      }

      if (allGeo360) {
        if (
          Math.abs(currLon) > 360 ||
          Math.abs(currLat) > 90 ||
          Math.abs(nextLon) > 360 ||
          Math.abs(nextLat) > 90
        ) {
          allGeo360 = false;
          hasAntimeridianJump = false;
          netWrappedLon = 0;
        } else {
          const rawDelta = nextLon - currLon;
          const delta = wrapLonDeltaDeg(rawDelta);
          if (delta !== rawDelta) {
            hasAntimeridianJump = true;
          }
          netWrappedLon += delta;
          if (i + 1 < n) {
            unwrappedLon += delta;
            if (unwrappedLon < minUnwrappedLon) minUnwrappedLon = unwrappedLon;
            if (unwrappedLon > maxUnwrappedLon) maxUnwrappedLon = unwrappedLon;
          }
        }
      }
    } else if (Math.abs(currLon) > 360 || Math.abs(currLat) > 90) {
      allGeo360 = false;
    }
  }

  const rawLonSpan = maxX - minX;
  const latSpan = maxY - minY;
  const rawUnwrappedSpan = maxUnwrappedLon - minUnwrappedLon;
  const hasVerticalLonWalls =
    Math.abs(minVerticalEdgeLon - minX) <= 1e-12 &&
    Math.abs(maxVerticalEdgeLon - maxX) <= 1e-12;
  const isFullLonWorldRing =
    allGeo360 &&
    n >= 4 &&
    rawLonSpan >= 360 - 1e-12 &&
    latSpan > 0 &&
    hasVerticalLonWalls &&
    (rawUnwrappedSpan <= 1e-12 ||
      Math.abs(netWrappedLon) > 180 ||
      rawUnwrappedSpan >= 360 - 1e-9);

  return {
    coords,
    n,
    bbox: [minX, minY, maxX, maxY],
    allGeo360,
    isFullLonWorldRing,
    hasAntimeridianJump: isFullLonWorldRing ? false : hasAntimeridianJump,
    isPolar: allGeo360 && !isFullLonWorldRing && Math.abs(netWrappedLon) > 180,
    netWrappedLon: isFullLonWorldRing ? 0 : netWrappedLon,
    minUnwrappedLon: isFullLonWorldRing ? minX : minUnwrappedLon,
    maxUnwrappedLon: isFullLonWorldRing ? maxX : maxUnwrappedLon,
    unwrappedLonSpan: isFullLonWorldRing ? 360 : rawUnwrappedSpan,
    latSpan,
  };
}

// Select hemisphere anchor pole (+1 north, -1 south) for numerically stable Eriksson summation.
function ringFlip(coords: Position[], n: number): 1 | -1 {
  let latSum = 0;
  for (let i = 0; i < n; i++) {
    latSum += coords[i][1];
  }
  return latSum < 0 ? -1 : 1;
}

// Exact spherical excess (Eriksson colatitude half-angle formula) anchored at `flip` pole.
function erikssonTotal(coords: Position[], n: number, flip: 1 | -1): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[i + 1 === n ? 0 : i + 1];
    const dLonDeg = wrapLonDeltaDeg(p2[0] - p1[0]);
    const dLon = dLonDeg * PI_OVER_180;
    const halfColat1 = ((90 - flip * p1[1]) * PI_OVER_180) / 2;
    const halfColat2 = ((90 - flip * p2[1]) * PI_OVER_180) / 2;
    const s1 = Math.sin(halfColat1);
    const c1 = Math.cos(halfColat1);
    const s2 = Math.sin(halfColat2);
    const c2 = Math.cos(halfColat2);
    const prod = s1 * s2;
    total +=
      2 * Math.atan2(prod * Math.sin(dLon), c1 * c2 + prod * Math.cos(dLon));
  }
  return total;
}

// Smaller spherical cap solid angle in [0, 2*pi] steradians for a pole-enclosing ring.
function polarCapSolidAngle(
  coords: Position[],
  n: number,
  netWrappedLon: number
): number {
  const flip = ringFlip(coords, n);
  let raw = (netWrappedLon > 0 ? 1 : -1) * erikssonTotal(coords, n, flip);
  raw = raw < 0 ? ((raw % FOUR_PI) + FOUR_PI) % FOUR_PI : raw % FOUR_PI;
  const north = flip === 1 ? raw : FOUR_PI - raw;
  const south = flip === -1 ? raw : FOUR_PI - raw;
  return north <= TWO_PI ? north : south;
}

// Exact solid angle in [0, 4*pi] steradians for a non-polar spherical ring.
function nonPolarSphereSolidAngle(coords: Position[], n: number): number {
  const flip = ringFlip(coords, n);
  return Math.min(Math.abs(erikssonTotal(coords, n, flip)), FOUR_PI);
}

// Check whether outer's planar bounding box contains inner's planar bounding box.
function bboxContains(outer: BBox, inner: BBox): boolean {
  return (
    outer[0] <= inner[0] &&
    outer[1] <= inner[1] &&
    outer[2] >= inner[2] &&
    outer[3] >= inner[3]
  );
}

// Check whether outer's unwrapped circular (longitude x latitude) bbox contains inner's.
function antimeridianBboxContains(outer: RingMeta, inner: RingMeta): boolean {
  if (outer.bbox[1] > inner.bbox[1] || outer.bbox[3] < inner.bbox[3]) {
    return false;
  }
  if (outer.isFullLonWorldRing || outer.unwrappedLonSpan >= 360) {
    return true;
  }
  if (
    inner.isFullLonWorldRing ||
    inner.unwrappedLonSpan > outer.unwrappedLonSpan + 1e-9
  ) {
    return false;
  }
  const outerMid = (outer.minUnwrappedLon + outer.maxUnwrappedLon) * 0.5;
  const innerMid = (inner.minUnwrappedLon + inner.maxUnwrappedLon) * 0.5;
  const baseShift = Math.round((outerMid - innerMid) / 360) * 360;
  for (let k = -1; k <= 1; k++) {
    const shift = baseShift + k * 360;
    if (
      inner.minUnwrappedLon + shift >= outer.minUnwrappedLon - 1e-9 &&
      inner.maxUnwrappedLon + shift <= outer.maxUnwrappedLon + 1e-9
    ) {
      return true;
    }
  }
  return false;
}

// Check whether some non-degenerate ring's planar bbox encloses all other rings' planar bboxes.
function hasPlanarEnclosingRing(metas: RingMeta[]): boolean {
  for (let i = 0; i < metas.length; i++) {
    if (calculateArea(metas[i].bbox) <= 0) {
      continue;
    }
    let enclosesAll = true;
    for (let j = 0; j < metas.length; j++) {
      if (i === j) {
        continue;
      }
      if (!bboxContains(metas[i].bbox, metas[j].bbox)) {
        enclosesAll = false;
        break;
      }
      if (
        metas[j].isPolar &&
        metas[j].latSpan === 0 &&
        !(
          metas[i].bbox[1] < metas[j].bbox[1] &&
          metas[i].bbox[3] > metas[j].bbox[3]
        )
      ) {
        enclosesAll = false;
        break;
      }
    }
    if (enclosesAll) {
      return true;
    }
  }
  return false;
}

// Check whether some ring's unwrapped antimeridian bbox encloses all other rings.
function hasAntimeridianEnclosingRing(metas: RingMeta[]): boolean {
  for (let i = 0; i < metas.length; i++) {
    let enclosesAll = true;
    for (let j = 0; j < metas.length; j++) {
      if (i !== j && !antimeridianBboxContains(metas[i], metas[j])) {
        enclosesAll = false;
        break;
      }
    }
    if (enclosesAll) {
      return true;
    }
  }
  return false;
}

// Compute unit-consistent ring area for ordering within a single MultiLineString.
function computeRingOrderArea(meta: RingMeta, regime: AreaRegime): number {
  if (regime === "polar") {
    if (meta.n < 3) {
      return 0;
    }
    if (meta.isFullLonWorldRing) {
      return (
        TWO_PI *
        (Math.sin(meta.bbox[3] * PI_OVER_180) -
          Math.sin(meta.bbox[1] * PI_OVER_180))
      );
    }
    return meta.isPolar
      ? polarCapSolidAngle(meta.coords, meta.n, meta.netWrappedLon)
      : nonPolarSphereSolidAngle(meta.coords, meta.n);
  }
  if (regime === "antimeridian") {
    if (meta.isFullLonWorldRing) {
      return 360 * meta.latSpan;
    }
    return meta.unwrappedLonSpan * meta.latSpan;
  }
  return calculateArea(meta.bbox);
}

// Order MultiLineString rings so the largest-area outer ring is placed first.
function orderMultiLineRings(rings: Position[][]): Position[][] {
  if (rings.length <= 1) {
    return rings;
  }
  const metas: RingMeta[] = [];
  let allRingsGeo360 = true;
  let anyPolar = false;
  let anyAntimeridianJump = false;
  let globalMinX = Infinity;
  let globalMaxX = -Infinity;

  for (let i = 0; i < rings.length; i++) {
    const meta = analyzeRing(rings[i]);
    metas.push(meta);
    if (meta.bbox[0] < globalMinX) globalMinX = meta.bbox[0];
    if (meta.bbox[2] > globalMaxX) globalMaxX = meta.bbox[2];
    if (!meta.allGeo360) allRingsGeo360 = false;
    if (meta.isPolar) anyPolar = true;
    if (meta.hasAntimeridianJump) anyAntimeridianJump = true;
  }

  let regime: AreaRegime = "planar";
  if (allRingsGeo360) {
    const isUnwrapped360Frame =
      (globalMinX >= 0 && globalMaxX > 180) ||
      (globalMaxX <= 0 && globalMinX < -180);
    if (anyPolar) {
      if (!hasPlanarEnclosingRing(metas)) {
        regime = "polar";
      }
    } else if (anyAntimeridianJump && !isUnwrapped360Frame) {
      if (
        !hasPlanarEnclosingRing(metas) ||
        hasAntimeridianEnclosingRing(metas)
      ) {
        regime = "antimeridian";
      }
    }
  }

  const multiCoords: Position[][] = [];
  let largestArea = 0;

  for (let i = 0; i < metas.length; i++) {
    const meta = metas[i];
    const area = computeRingOrderArea(meta, regime);
    if (area > largestArea) {
      multiCoords.unshift(meta.coords);
      largestArea = area;
    } else {
      multiCoords.push(meta.coords);
    }
  }

  return multiCoords;
}

// Quick approximate planar bounding-box area calculation (used in planar regime).
function calculateArea(bbox: BBox): number {
  const west = bbox[0];
  const south = bbox[1];
  const east = bbox[2];
  const north = bbox[3];
  return Math.abs(west - east) * Math.abs(south - north);
}

export { lineToPolygon };
export default lineToPolygon;
