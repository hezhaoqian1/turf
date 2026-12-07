import { Feature, LineString, Position } from "geojson";
import { Coord } from "@turf/helpers";
import { getCoord, getCoords, getType } from "@turf/invariant";

type ExcludeBoundary = false | "start" | "end" | "both";

/**
 * Returns true if a point is on a line. Accepts a optional parameter to ignore the
 * start and end vertices of the linestring.
 *
 * @function
 * @param {Coord} pt GeoJSON Point
 * @param {Feature<LineString>} line GeoJSON LineString
 * @param {Object} [options={}] Optional parameters
 * @param {boolean} [options.ignoreEndVertices=false] whether to ignore the start and end vertices.
 * @param {number} [options.epsilon] Fractional number to compare with the cross product result. Useful for dealing with floating points such as lng/lat points
 * @returns {boolean} true/false
 * @example
 * var pt = turf.point([0, 0]);
 * var line = turf.lineString([[-1, -1],[1, 1],[1.5, 2.2]]);
 * var isPointOnLine = turf.booleanPointOnLine(pt, line);
 * //=true
 */
function booleanPointOnLine(
  pt: Coord,
  line: Feature<LineString> | LineString,
  options: {
    ignoreEndVertices?: boolean;
    epsilon?: number;
  } = {}
): boolean {
  if (!isRecord(options)) throw new Error("options must be an object");
  const rawEps: unknown = options.epsilon;
  if (
    rawEps !== undefined &&
    (typeof rawEps !== "number" || !Number.isFinite(rawEps) || rawEps < 0)
  ) {
    throw new Error("epsilon must be a non-negative finite number");
  }
  const epsilon = rawEps === undefined ? null : rawEps;

  const ptCoords = extractPointCoords(pt);
  const lineCoords = extractLineCoords(line);

  // Trim consecutive leading/trailing duplicates so ignoreEndVertices excludes
  // repeated endpoints and all-coincident zero-length lines consistently.
  let startIdx = 0;
  let endIdx = lineCoords.length - 1;
  const first = lineCoords[0];
  const last = lineCoords[endIdx];
  while (startIdx < endIdx && sameXY(lineCoords[startIdx + 1], first)) {
    startIdx++;
  }
  while (endIdx > startIdx && sameXY(lineCoords[endIdx - 1], last)) {
    endIdx--;
  }

  // Degenerate zero-length line where all vertices coincide (issue #2750)
  if (startIdx === endIdx) {
    return !options.ignoreEndVertices && sameXY(ptCoords, first);
  }

  for (let i = startIdx; i < endIdx; i++) {
    const ignoreBoundary: ExcludeBoundary = !options.ignoreEndVertices
      ? false
      : i === startIdx && i + 1 === endIdx
        ? "both"
        : i === startIdx
          ? "start"
          : i + 1 === endIdx
            ? "end"
            : false;
    if (
      isPointOnLineSegment(
        lineCoords[i],
        lineCoords[i + 1],
        ptCoords,
        ignoreBoundary,
        epsilon
      )
    ) {
      return true;
    }
  }
  return false;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function sameXY(a: Position, b: Position): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function validatePosition(pos: unknown): Position {
  if (!Array.isArray(pos) || pos.length < 2) {
    throw new Error("coordinates must have at least two finite numbers");
  }
  for (let i = 0; i < pos.length; i++) {
    if (!(i in pos) || !Number.isFinite(pos[i])) {
      throw new Error("coordinates must contain finite numbers");
    }
  }
  return pos as Position;
}

function extractPointCoords(pt: Coord): Position {
  const raw: unknown = pt;
  if (Array.isArray(raw)) return validatePosition(raw);
  const coords = !isRecord(raw)
    ? null
    : raw.type === "Feature"
      ? isRecord(raw.geometry)
        ? raw.geometry.coordinates
        : null
      : raw.coordinates;
  if (!Array.isArray(coords)) {
    throw new Error("pt must be a Point or coordinate array");
  }
  return validatePosition(getCoord(pt));
}

function extractLineCoords(line: Feature<LineString> | LineString): Position[] {
  const raw: unknown = line;
  if (
    !isRecord(raw) ||
    (raw.type === "Feature" && !isRecord(raw.geometry)) ||
    getType(line) !== "LineString"
  ) {
    throw new Error("line must be a LineString");
  }
  const coords = getCoords(line);
  if (!Array.isArray(coords) || coords.length < 2) {
    throw new Error("line must have at least two coordinates");
  }
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error("coordinates must contain finite numbers");
    }
    validatePosition(coords[i]);
  }
  return coords as Position[];
}

// See http://stackoverflow.com/a/4833823/1979085
// See https://stackoverflow.com/a/328122/1048847
function isPointOnLineSegment(
  lineSegmentStart: Position,
  lineSegmentEnd: Position,
  pt: Position,
  excludeBoundary: ExcludeBoundary,
  epsilon: number | null
): boolean {
  const [x, y] = pt;
  const [x1, y1] = lineSegmentStart;
  const [x2, y2] = lineSegmentEnd;
  const dxl = x2 - x1;
  const dyl = y2 - y1;

  // Special case for zero-length segments (https://github.com/Turfjs/turf/issues/2750)
  if (dxl === 0 && dyl === 0) {
    return !excludeBoundary && x === x1 && y === y1;
  }

  const ignStart = excludeBoundary === "start" || excludeBoundary === "both";
  const ignEnd = excludeBoundary === "end" || excludeBoundary === "both";
  if (x === x1 && y === y1) return !ignStart;
  if (x === x2 && y === y2) return !ignEnd;

  const dxc = x - x1;
  const dyc = y - y1;
  const cross = dxc * dyl - dyc * dxl;
  if (!Number.isFinite(cross)) return false;
  if (epsilon !== null ? Math.abs(cross) > epsilon : cross !== 0) return false;

  // Exact collinearity: 2D bounding box is symmetric and avoids overflow/underflow
  if (cross === 0) {
    return (
      x >= Math.min(x1, x2) &&
      x <= Math.max(x1, x2) &&
      y >= Math.min(y1, y2) &&
      y <= Math.max(y1, y2)
    );
  }

  // Non-zero cross within epsilon: normalized dot-product projection along segment
  const scale = Math.max(Math.abs(dxl), Math.abs(dyl));
  const ux = dxl / scale;
  const uy = dyl / scale;
  const dot = (dxc / scale) * ux + (dyc / scale) * uy;
  const lenSq = ux * ux + uy * uy;
  return (
    (ignStart ? dot > 0 : dot >= 0) && (ignEnd ? dot < lenSq : dot <= lenSq)
  );
}

export { booleanPointOnLine };
export default booleanPointOnLine;
