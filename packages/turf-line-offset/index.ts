import { getCoords, getType } from "@turf/invariant";
import {
  isObject,
  lineString,
  multiLineString,
  lengthToDegrees,
  Units,
} from "@turf/helpers";
import {
  Feature,
  GeoJsonProperties,
  LineString,
  MultiLineString,
  Position,
} from "geojson";

const COLLINEAR_SIN_TOL = 1e-10;
const MITER_LIMIT = 10;
const MIN_MITER_BISECTOR_LEN = 2 / MITER_LIMIT;
const SUBNORMAL_THRESHOLD = 1e-300;
const SUBNORMAL_SCALE = 2 ** 200;

interface OffsetSegment {
  len: number;
  ux: number;
  uy: number;
  nx: number;
  ny: number;
  start: [number, number];
  end: [number, number];
}

/**
 * Takes a {@link LineString|line} and returns a {@link LineString|line} at offset by the specified distance.
 *
 * @function
 * @param {Geometry|Feature<LineString|MultiLineString>} geojson input GeoJSON
 * @param {number} distance distance to offset the line (can be of negative value)
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units='kilometers'] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}.
 * @returns {Feature<LineString|MultiLineString>} Line offset from the input line
 * @example
 * var line = turf.lineString([[-83, 30], [-84, 36], [-78, 41]], { "stroke": "#F00" });
 *
 * var offsetLine = turf.lineOffset(line, 2, {units: 'miles'});
 *
 * //addToMap
 * var addToMap = [offsetLine, line]
 * offsetLine.properties.stroke = "#00F"
 */
function lineOffset<T extends LineString | MultiLineString>(
  geojson: Feature<T> | T,
  distance: number,
  options: { units?: Units } = {}
): Feature<T> {
  // Optional parameters
  if (!isObject(options)) throw new Error("options is invalid");
  const { units = "kilometers" } = options;

  // Validation
  if (!geojson) throw new Error("geojson is required");
  if (!isObject(geojson)) {
    throw new Error("geojson must be a valid GeoJSON object");
  }
  if (distance === undefined || distance === null) {
    throw new Error("distance is required");
  }
  if (typeof distance !== "number" || !Number.isFinite(distance)) {
    throw new Error("distance must be a finite number");
  }

  const offsetDegrees = normalizeZero(lengthToDegrees(distance, units));
  const type = getType(geojson);
  const properties: GeoJsonProperties =
    geojson.type === "Feature" && isObject(geojson.properties)
      ? (cloneValue(geojson.properties, new WeakMap()) as GeoJsonProperties)
      : {};

  switch (type) {
    case "LineString":
      return lineString(
        offsetLineCoords(getCoords(geojson), offsetDegrees),
        properties
      ) as Feature<T>;
    case "MultiLineString": {
      const multiCoords: unknown = getCoords(geojson);
      if (!Array.isArray(multiCoords)) {
        throw new Error("coordinates must be an array of LineString positions");
      }
      const coords: Position[][] = [];
      for (let i = 0; i < multiCoords.length; i++) {
        if (!(i in multiCoords)) {
          throw new Error("coordinates must contain valid positions");
        }
        coords.push(offsetLineCoords(multiCoords[i], offsetDegrees));
      }
      return multiLineString(coords, properties) as Feature<T>;
    }
    default:
      throw new Error("geometry " + type + " is not supported");
  }
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function cloneValue(value: unknown, seen: WeakMap<object, unknown>): unknown {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) {
    const copy = new RegExp(value.source, value.flags);
    copy.lastIndex = value.lastIndex;
    return copy;
  }
  if (Array.isArray(value)) {
    const copy: unknown[] = new Array(value.length);
    seen.set(value, copy);
    for (let i = 0; i < value.length; i++) {
      if (i in value) copy[i] = cloneValue(value[i], seen);
    }
    return copy;
  }
  const copy: Record<string, unknown> =
    Object.getPrototypeOf(value) === null
      ? (Object.create(null) as Record<string, unknown>)
      : {};
  seen.set(value, copy);
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    Object.defineProperty(copy, key, {
      value: cloneValue(record[key], seen),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

function validateAndDeduplicateCoords(rawCoords: unknown): [number, number][] {
  if (!Array.isArray(rawCoords) || rawCoords.length < 2) {
    throw new Error("coordinates must be an array of two or more positions");
  }
  const deduped: [number, number][] = [];
  for (let i = 0; i < rawCoords.length; i++) {
    const pos: unknown = i in rawCoords ? rawCoords[i] : null;
    if (!Array.isArray(pos) || pos.length < 2) {
      throw new Error("coordinates must contain valid positions");
    }
    for (let j = 0; j < pos.length; j++) {
      const coord: unknown = j in pos ? pos[j] : NaN;
      if (typeof coord !== "number" || !Number.isFinite(coord)) {
        throw new Error("coordinates must contain finite numbers");
      }
    }
    const x = normalizeZero(pos[0] as number);
    const y = normalizeZero(pos[1] as number);
    const last = deduped[deduped.length - 1];
    if (!last || last[0] !== x || last[1] !== y) {
      deduped.push([x, y]);
    }
  }
  return deduped;
}

function pushBevel(
  out: Position[],
  end: [number, number],
  start: [number, number]
): void {
  out.push(end);
  if (end[0] !== start[0] || end[1] !== start[1]) {
    out.push(start);
  }
}

function offsetLineCoords(
  rawCoords: unknown,
  offsetDegrees: number
): Position[] {
  const coords = validateAndDeduplicateCoords(rawCoords);
  if (coords.length === 1) {
    const pt = coords[0];
    return [
      [pt[0], pt[1]],
      [pt[0], pt[1]],
    ];
  }
  if (offsetDegrees === 0) return coords;

  const finalCoords: Position[] = [];
  let prev = processSegment(coords[0], coords[1], offsetDegrees);
  finalCoords.push(prev.start);

  for (let i = 1; i < coords.length - 1; i++) {
    const curr = processSegment(coords[i], coords[i + 1], offsetDegrees);
    const sinTheta = prev.ux * curr.uy - prev.uy * curr.ux;
    const cosTheta = prev.ux * curr.ux + prev.uy * curr.uy;
    const vertex = coords[i];

    if (cosTheta >= 0) {
      const scale = offsetDegrees / (1 + cosTheta);
      finalCoords.push([
        normalizeZero(vertex[0] + scale * (prev.nx + curr.nx)),
        normalizeZero(vertex[1] + scale * (prev.ny + curr.ny)),
      ]);
    } else if (Math.abs(sinTheta) <= COLLINEAR_SIN_TOL) {
      pushBevel(finalCoords, prev.end, curr.start);
    } else {
      const backDist = (-offsetDegrees * (1 - cosTheta)) / sinTheta;
      const bisectorLen = Math.hypot(prev.ux + curr.ux, prev.uy + curr.uy);
      if (
        bisectorLen >= MIN_MITER_BISECTOR_LEN ||
        (backDist > 0 && backDist <= prev.len && backDist <= curr.len)
      ) {
        finalCoords.push([
          normalizeZero(prev.end[0] - backDist * prev.ux),
          normalizeZero(prev.end[1] - backDist * prev.uy),
        ]);
      } else {
        pushBevel(finalCoords, prev.end, curr.start);
      }
    }

    prev = curr;
  }

  finalCoords.push(prev.end);
  return finalCoords;
}

// Compute right-hand offset segment with overflow/underflow-safe unit tangent.
function processSegment(
  point1: [number, number],
  point2: [number, number],
  offset: number
): OffsetSegment {
  let dx = point2[0] - point1[0];
  let dy = point2[1] - point1[1];
  const segLen = Math.hypot(dx, dy);
  let normLen = segLen;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    dx = point2[0] * 0.25 - point1[0] * 0.25;
    dy = point2[1] * 0.25 - point1[1] * 0.25;
    normLen = Math.hypot(dx, dy);
  } else if (Math.max(Math.abs(dx), Math.abs(dy)) < SUBNORMAL_THRESHOLD) {
    dx *= SUBNORMAL_SCALE;
    dy *= SUBNORMAL_SCALE;
    normLen = Math.hypot(dx, dy);
  }
  if (!Number.isFinite(normLen)) {
    dx *= 0.5;
    dy *= 0.5;
    normLen = Math.hypot(dx, dy);
  }
  const ux = dx / normLen;
  const uy = dy / normLen;
  const nx = uy;
  const ny = -ux;
  const ox = offset * nx;
  const oy = offset * ny;
  return {
    len: segLen,
    ux,
    uy,
    nx,
    ny,
    start: [normalizeZero(point1[0] + ox), normalizeZero(point1[1] + oy)],
    end: [normalizeZero(point2[0] + ox), normalizeZero(point2[1] + oy)],
  };
}

export { lineOffset };
export default lineOffset;
