import { geojsonRbush as rbush } from "@turf/geojson-rbush";
import { truncate } from "@turf/truncate";
import { lineSegment } from "@turf/line-segment";
import { lineIntersect } from "@turf/line-intersect";
import { getCoords, getCoord } from "@turf/invariant";
import {
  lineString,
  featureCollection,
  feature,
  point as turfPoint,
} from "@turf/helpers";
import {
  Feature,
  FeatureCollection,
  GeoJsonProperties,
  LineString,
  MultiLineString,
  MultiPoint,
  MultiPolygon,
  Point,
  Polygon,
  Position,
} from "geojson";

const SPLITTER = 134217729;
const EXP_A = new Float64Array(24);
const EXP_B = new Float64Array(24);
const F64_VIEW = new DataView(new ArrayBuffer(8));
const POW2_512 = 2 ** 512;
const POW2_NEG512 = 2 ** -512;

type SplitterGeometry =
  Point | MultiPoint | LineString | MultiLineString | Polygon | MultiPolygon;

type Splitter = Feature<SplitterGeometry>;

/**
 * Split a LineString by another GeoJSON Feature.
 *
 * @function
 * @param {Feature<LineString>} line LineString Feature to split
 * @param {Feature<any>} splitter Feature used to split line
 * @returns {FeatureCollection<LineString>} Split LineStrings
 * @example
 * var line = turf.lineString([[120, -25], [145, -25]]);
 * var splitter = turf.lineString([[130, -15], [130, -35]]);
 *
 * var split = turf.lineSplit(line, splitter);
 *
 * //addToMap
 * var addToMap = [line, splitter, split]
 *
 * split.features[0].properties.stroke = "red";
 * split.features[1].properties.stroke = "blue";
 */
function lineSplit<T extends LineString>(
  line: Feature<T> | T,
  splitter: Splitter | SplitterGeometry
): FeatureCollection<T> {
  if (!line) throw new Error("line is required");
  if (!splitter) throw new Error("splitter is required");

  const { feature: lineFeature, maxCoordAbs: lineScale } = validateLine(line);
  const { type: splitterType, maxCoordAbs: splitterScale } =
    validateSplitter(splitter);
  const coordScale = Math.max(1, lineScale, splitterScale);

  // remove excessive decimals from splitter
  // to avoid possible approximation issues in rbush
  const truncatedRaw = truncate(splitter, { precision: 7 });
  const truncatedSplitter: Splitter =
    truncatedRaw.type === "Feature" ? truncatedRaw : feature(truncatedRaw);

  switch (splitterType) {
    case "Point":
      return splitLineWithPoint(
        lineFeature,
        truncatedSplitter as Feature<Point>,
        false,
        1,
        1
      ) as FeatureCollection<T>;
    case "MultiPoint": {
      const mp = truncatedSplitter as Feature<MultiPoint>;
      const points = mp.geometry.coordinates.map((coord) =>
        turfPoint([...coord])
      );
      return splitLineWithPoints(
        cloneLineFeature(lineFeature),
        points,
        false,
        1,
        1
      ) as FeatureCollection<T>;
    }
    case "LineString":
    case "MultiLineString":
    case "Polygon":
    case "MultiPolygon": {
      const workingLine = cloneLineFeature(lineFeature);
      const intersections = lineIntersect(
        workingLine,
        truncatedSplitter as Feature<
          LineString | MultiLineString | Polygon | MultiPolygon
        >,
        {
          ignoreSelfIntersections: true,
        }
      );
      return splitLineWithPoints(
        workingLine,
        intersections.features,
        true,
        coordScale,
        splitterScale
      ) as FeatureCollection<T>;
    }
  }
}

// Type guard for plain/object records (excluding null and arrays)
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Validate a GeoJSON Position: non-sparse array of >= 2 finite numbers, returning 2D scale
function validatePosition(pos: unknown, label: string): number {
  if (!Array.isArray(pos) || pos.length < 2) {
    throw new Error(`${label} coordinates must contain valid positions`);
  }
  for (let i = 0; i < pos.length; i++) {
    if (!(i in pos) || typeof pos[i] !== "number" || !Number.isFinite(pos[i])) {
      throw new Error(`${label} coordinates must only contain finite numbers`);
    }
  }
  return Math.max(Math.abs(pos[0]), Math.abs(pos[1]));
}

// Validate a non-sparse array of Positions with minimum length, returning max 2D coord magnitude
function validatePositionsArray(
  coords: unknown,
  label: string,
  minLength: number
): number {
  if (!Array.isArray(coords) || coords.length < minLength) {
    throw new Error(
      `${label} coordinates must be an array of at least ${minLength} positions`
    );
  }
  let maxCoordAbs = 0;
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error(`${label} coordinates must not be sparse`);
    }
    const scale = validatePosition(coords[i], label);
    if (scale > maxCoordAbs) maxCoordAbs = scale;
  }
  return maxCoordAbs;
}

// Validate a Polygon LinearRing: >= 4 finite positions, closed first === last
function validateLinearRing(ring: unknown, label: string): number {
  const maxCoordAbs = validatePositionsArray(ring, label, 4);
  const positions = ring as Position[];
  const first = positions[0];
  const last = positions[positions.length - 1];
  if (
    first.length !== last.length ||
    !first.every((value, index) => value === last[index])
  ) {
    throw new Error(
      `${label} LinearRing first and last Position must be equivalent`
    );
  }
  return maxCoordAbs;
}

// Validate Polygon coordinates: >= 1 valid closed LinearRing
function validatePolygonCoords(coords: unknown, label: string): number {
  if (!Array.isArray(coords) || coords.length === 0) {
    throw new Error(
      `${label} Polygon coordinates must contain at least one ring`
    );
  }
  let maxCoordAbs = 0;
  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error(`${label} coordinates must not be sparse`);
    }
    const scale = validateLinearRing(coords[i], label);
    if (scale > maxCoordAbs) maxCoordAbs = scale;
  }
  return maxCoordAbs;
}

// Validate input line (Feature<LineString> or LineString) without mutating it
function validateLine(line: unknown): {
  feature: Feature<LineString>;
  maxCoordAbs: number;
} {
  if (!isRecord(line)) {
    throw new Error("line must be LineString");
  }

  if (line.type === "Feature") {
    if (!isRecord(line.geometry) || line.geometry.type !== "LineString") {
      throw new Error("line must be LineString");
    }
    const maxCoordAbs = validatePositionsArray(
      line.geometry.coordinates,
      "line",
      2
    );
    return {
      feature: line as unknown as Feature<LineString>,
      maxCoordAbs,
    };
  }

  if (line.type === "LineString") {
    const maxCoordAbs = validatePositionsArray(line.coordinates, "line", 2);
    const clonedCoords = (line.coordinates as Position[]).map((pos) => [
      ...pos,
    ]);
    return {
      feature: createLineFeature(clonedCoords, {}),
      maxCoordAbs,
    };
  }

  throw new Error("line must be LineString");
}

// Validate input splitter before truncation so NaN/Infinity/invalid shapes are rejected
function validateSplitter(splitter: unknown): {
  type: SplitterGeometry["type"];
  maxCoordAbs: number;
} {
  if (!isRecord(splitter)) {
    throw new Error("splitter must be a valid GeoJSON Feature or Geometry");
  }

  if (splitter.type === "FeatureCollection") {
    throw new Error("splitter cannot be a FeatureCollection");
  }
  if (splitter.type === "GeometryCollection") {
    throw new Error("splitter cannot be a GeometryCollection");
  }

  let geom: Record<string, unknown> = splitter;
  if (splitter.type === "Feature") {
    if (!isRecord(splitter.geometry)) {
      throw new Error("splitter geometry is required");
    }
    geom = splitter.geometry;
    if (geom.type === "FeatureCollection") {
      throw new Error("splitter cannot be a FeatureCollection");
    }
    if (geom.type === "GeometryCollection") {
      throw new Error("splitter cannot be a GeometryCollection");
    }
  }

  if (typeof geom.type !== "string") {
    throw new Error("splitter must be a valid GeoJSON Feature or Geometry");
  }

  const coords = geom.coordinates;
  switch (geom.type) {
    case "Point":
      return {
        type: "Point",
        maxCoordAbs: validatePosition(coords, "splitter"),
      };
    case "MultiPoint":
      return {
        type: "MultiPoint",
        maxCoordAbs: validatePositionsArray(coords, "splitter", 0),
      };
    case "LineString":
      return {
        type: "LineString",
        maxCoordAbs: validatePositionsArray(coords, "splitter", 2),
      };
    case "MultiLineString": {
      if (!Array.isArray(coords)) {
        throw new Error(
          "splitter MultiLineString coordinates must be an array"
        );
      }
      let maxCoordAbs = 0;
      for (let i = 0; i < coords.length; i++) {
        if (!(i in coords)) {
          throw new Error("splitter coordinates must not be sparse");
        }
        const scale = validatePositionsArray(coords[i], "splitter", 2);
        if (scale > maxCoordAbs) maxCoordAbs = scale;
      }
      return { type: "MultiLineString", maxCoordAbs };
    }
    case "Polygon":
      return {
        type: "Polygon",
        maxCoordAbs: validatePolygonCoords(coords, "splitter"),
      };
    case "MultiPolygon": {
      if (!Array.isArray(coords)) {
        throw new Error("splitter MultiPolygon coordinates must be an array");
      }
      let maxCoordAbs = 0;
      for (let i = 0; i < coords.length; i++) {
        if (!(i in coords)) {
          throw new Error("splitter coordinates must not be sparse");
        }
        const scale = validatePolygonCoords(coords[i], "splitter");
        if (scale > maxCoordAbs) maxCoordAbs = scale;
      }
      return { type: "MultiPolygon", maxCoordAbs };
    }
    default:
      throw new Error(
        "splitter must be a Point, MultiPoint, LineString, MultiLineString, Polygon, or MultiPolygon"
      );
  }
}

// Shallow-clone Feature properties so output pieces never alias caller or sibling properties
function cloneProperties(properties: GeoJsonProperties): GeoJsonProperties {
  if (isRecord(properties)) {
    return { ...properties };
  }
  return properties;
}

// Construct a LineString Feature with cloned properties, preserving null properties if present
function createLineFeature(
  coordinates: Position[],
  properties: GeoJsonProperties,
  options?: { id?: string | number }
): Feature<LineString> {
  const clonedProps = cloneProperties(properties);
  const feat: Feature<LineString> = lineString<GeoJsonProperties>(
    coordinates,
    clonedProps ?? {},
    options
  );
  if (clonedProps === null) {
    feat.properties = null;
  }
  return feat;
}

// Deep-clone a LineString Feature without copying bbox so rbush computes a fresh 2D bbox
function cloneLineFeature(line: Feature<LineString>): Feature<LineString> {
  const coords = (getCoords(line) as Position[]).map((pos) => [...pos]);
  const options: { id?: string | number } = {};
  if (line.id !== undefined) options.id = line.id;
  return createLineFeature(coords, line.properties, options);
}

// Scale-aware ULP tolerance for 2D planar point/intersection matching
function ulpTolerance(scale: number, multiplier = 8): number {
  return Math.max(1e-12, multiplier * Number.EPSILON * Math.max(1, scale));
}

// Per-segment tolerance: local segment + splitter scale for intersections, segment scale for Points
function segmentTolerance(
  pt: Position,
  a: Position,
  b: Position,
  fromIntersection: boolean,
  splitterScale: number
): number {
  const segScale = Math.max(
    Math.abs(pt[0]),
    Math.abs(pt[1]),
    Math.abs(a[0]),
    Math.abs(a[1]),
    Math.abs(b[0]),
    Math.abs(b[1])
  );
  if (!fromIntersection) {
    return ulpTolerance(segScale, 4);
  }
  return ulpTolerance(Math.max(segScale, splitterScale), 8);
}

// Split LineString with an ordered list of Point Features
function splitLineWithPoints(
  line: Feature<LineString>,
  points: Feature<Point>[],
  fromIntersection: boolean,
  coordScale = 1,
  splitterScale = 1
): FeatureCollection<LineString> {
  let results: Feature<LineString>[] = [];
  const tree = rbush<LineString>();

  for (const pt of points) {
    // Add index/id to features (needed for filter)
    results.forEach((feat, index) => {
      feat.id = index;
    });

    // First Point - doesn't need to handle any previous line results
    if (!results.length) {
      results = splitLineWithPoint(
        line,
        pt,
        fromIntersection,
        coordScale,
        splitterScale
      ).features;
      tree.load(featureCollection(results));
      // Split with remaining points - lines might need to be split multiple times
    } else {
      const ptCoords = getCoord(pt);
      const px = ptCoords[0];
      const py = ptCoords[1];
      const searchTol = fromIntersection
        ? ulpTolerance(Math.max(Math.abs(px), Math.abs(py), coordScale))
        : 0;

      // Always search with an explicit 4-element 2D bbox to ignore 6D/antimeridian Feature.bbox
      const search = fromIntersection
        ? tree.search([
            px - searchTol,
            py - searchTol,
            px + searchTol,
            py + searchTol,
          ])
        : tree.search([px, py, px, py]);

      if (search.features.length) {
        const targetLines = findMatchingLines(
          ptCoords,
          search,
          fromIntersection,
          splitterScale
        );

        if (targetLines.length === 1) {
          const targetLine = targetLines[0];
          results = results.filter((feat) => feat.id !== targetLine.id);
          tree.remove(targetLine);

          for (const piece of splitLineWithPoint(
            targetLine,
            pt,
            fromIntersection,
            coordScale,
            splitterScale
          ).features) {
            results.push(piece);
            tree.insert(piece);
          }
        } else if (targetLines.length > 1) {
          for (const targetLine of targetLines) {
            const splitPieces = splitLineWithPoint(
              targetLine,
              pt,
              fromIntersection,
              coordScale,
              splitterScale
            ).features;
            if (splitPieces.length > 1) {
              results = results.filter((feat) => feat.id !== targetLine.id);
              tree.remove(targetLine);
              for (const piece of splitPieces) {
                results.push(piece);
                tree.insert(piece);
              }
            }
          }
        }
      }
    }
  }
  return featureCollection(results);
}

// Split a single LineString with a single Point Feature
function splitLineWithPoint(
  line: Feature<LineString>,
  splitter: Feature<Point>,
  fromIntersection = false,
  coordScale = 1,
  splitterScale = 1
): FeatureCollection<LineString> {
  const coords = getCoords(line) as Position[];
  const splitterCoords = getCoord(splitter);
  const px = splitterCoords[0];
  const py = splitterCoords[1];
  const searchTol = fromIntersection
    ? ulpTolerance(Math.max(Math.abs(px), Math.abs(py), coordScale))
    : 0;

  // Create spatial index of 2-vertex segments
  const tree = rbush<LineString>();
  const segments = lineSegment(line);
  tree.load(segments);

  // Always search with an explicit 4-element 2D bbox to ignore 6D/antimeridian Feature.bbox
  const search = fromIntersection
    ? tree.search([
        px - searchTol,
        py - searchTol,
        px + searchTol,
        py + searchTol,
      ])
    : tree.search([px, py, px, py]);

  // Return input line if point is not within spatial index
  if (!search.features.length) {
    return featureCollection([line]);
  }

  const { matchedEntries, onLine } = findMatchingSegments(
    splitterCoords,
    search,
    fromIntersection,
    splitterScale
  );

  if (!matchedEntries.length) {
    return featureCollection([line]);
  }

  const splitTolSqByIndex = new Map<number, number>();
  const skippedZeroLenIndices = new Set<number>();

  if (!onLine) {
    for (const entry of matchedEntries) {
      splitTolSqByIndex.set(entry.id, entry.tolSq);
    }
  } else {
    let clusterStart = 0;
    while (clusterStart < matchedEntries.length) {
      let clusterEnd = clusterStart;
      while (
        clusterEnd + 1 < matchedEntries.length &&
        matchedEntries[clusterEnd + 1].id ===
          matchedEntries[clusterEnd].id + 1 &&
        pointDistanceSq(
          splitterCoords,
          coords[matchedEntries[clusterEnd + 1].id]
        ) <=
          Math.max(
            matchedEntries[clusterEnd].tolSq,
            matchedEntries[clusterEnd + 1].tolSq
          )
      ) {
        clusterEnd++;
      }

      // Select one representative segment per contiguous visit through the tol-ball:
      // prefer non-zero-length segments, then smallest distance to the split point
      let bestEntry = matchedEntries[clusterStart];
      let bestZeroLen = pointsEquals(
        coords[bestEntry.id],
        coords[bestEntry.id + 1]
      );
      for (let k = clusterStart + 1; k <= clusterEnd; k++) {
        const entry = matchedEntries[k];
        const isZeroLen = pointsEquals(coords[entry.id], coords[entry.id + 1]);
        if (
          (bestZeroLen && !isZeroLen) ||
          (bestZeroLen === isZeroLen && entry.distSq < bestEntry.distSq)
        ) {
          bestEntry = entry;
          bestZeroLen = isZeroLen;
        }
      }

      splitTolSqByIndex.set(bestEntry.id, bestEntry.tolSq);
      for (let k = clusterStart; k <= clusterEnd; k++) {
        const id = matchedEntries[k].id;
        if (id !== bestEntry.id && pointsEquals(coords[id], coords[id + 1])) {
          skippedZeroLenIndices.add(id);
        }
      }

      clusterStart = clusterEnd + 1;
    }
  }

  const pointSnapTol = ulpTolerance(Math.max(Math.abs(px), Math.abs(py)), 4);
  const pointSnapTolSq = pointSnapTol * pointSnapTol;
  const results: Feature<LineString>[] = [];
  let currentPiece: Position[] = [[...coords[0]]];

  for (let i = 0; i < coords.length - 1; i++) {
    if (skippedZeroLenIndices.has(i)) {
      continue;
    }

    const segStart = coords[i];
    const segEnd = coords[i + 1];

    const segTolSq = splitTolSqByIndex.get(i);
    if (segTolSq === undefined) {
      currentPiece.push([...segEnd]);
      continue;
    }

    const dx = segEnd[0] - segStart[0];
    const dy = segEnd[1] - segStart[1];
    const segLenSq = dx * dx + dy * dy;
    const snapTolSq = fromIntersection ? segTolSq : pointSnapTolSq;
    const nearTolSq = onLine ? Math.min(snapTolSq, segLenSq * 0.01) : 0;

    const exactStart = pointsEquals(splitterCoords, segStart);
    const atStart =
      exactStart ||
      (onLine &&
        (pointsEquals(segStart, segEnd) ||
          dotProductSign(
            px,
            py,
            segStart[0],
            segStart[1],
            segEnd[0],
            segEnd[1]
          ) <= 0 ||
          pointDistanceSq(splitterCoords, segStart) <= nearTolSq));

    const exactEnd = !atStart && pointsEquals(splitterCoords, segEnd);
    const atEnd =
      !atStart &&
      (exactEnd ||
        (onLine &&
          (dotProductSign(
            px,
            py,
            segEnd[0],
            segEnd[1],
            segStart[0],
            segStart[1]
          ) <= 0 ||
            pointDistanceSq(splitterCoords, segEnd) <= nearTolSq)));

    if (atStart) {
      const splitVertex =
        exactStart && splitterCoords.length >= segStart.length
          ? [...splitterCoords]
          : [...segStart];
      if (hasDistinctPosition(currentPiece)) {
        results.push(createLineFeature(currentPiece, line.properties));
      }
      currentPiece = [splitVertex];
      if (!pointsEquals(segStart, segEnd)) {
        currentPiece.push([...segEnd]);
      }
    } else if (atEnd) {
      const splitVertex =
        exactEnd && splitterCoords.length >= segEnd.length
          ? [...splitterCoords]
          : [...segEnd];
      if (!pointsEquals(currentPiece[currentPiece.length - 1], splitVertex)) {
        currentPiece.push(splitVertex);
      }
      if (hasDistinctPosition(currentPiece)) {
        results.push(createLineFeature(currentPiece, line.properties));
        currentPiece = [[...splitVertex]];
      }
    } else {
      currentPiece.push([...splitterCoords]);
      results.push(createLineFeature(currentPiece, line.properties));
      currentPiece = [[...splitterCoords], [...segEnd]];
    }
  }

  // Append last line to final split results
  if (hasDistinctPosition(currentPiece)) {
    results.push(createLineFeature(currentPiece, line.properties));
  }

  if (results.length <= 1) {
    return featureCollection([line]);
  }

  return featureCollection(results);
}

// Check whether any segment of a polyline lies within its per-segment tolerance
function matchesPolyline(
  pt: Position,
  coords: Position[],
  fromIntersection: boolean,
  splitterScale: number
): boolean {
  const px = pt[0];
  const py = pt[1];
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const segTol = segmentTolerance(pt, a, b, fromIntersection, splitterScale);
    if (
      pointToSegmentDistanceSq(px, py, a[0], a[1], b[0], b[1]) <=
      segTol * segTol
    ) {
      return true;
    }
  }
  return false;
}

// Find all candidate lines matching a split point in 2D planar space
function findMatchingLines(
  pt: Position,
  lines: FeatureCollection<LineString>,
  fromIntersection: boolean,
  splitterScale: number
): Feature<LineString>[] {
  if (!lines.features.length) return [];

  if (fromIntersection) {
    const matched: Feature<LineString>[] = [];
    for (const candidate of lines.features) {
      if (
        matchesPolyline(
          pt,
          getCoords(candidate) as Position[],
          true,
          splitterScale
        )
      ) {
        matched.push(candidate);
      }
    }
    return matched;
  }

  if (lines.features.length === 1) {
    return [lines.features[0]];
  }

  let closestFeature: Feature<LineString> | undefined;
  let minDistSq = Infinity;
  const withinTol: Feature<LineString>[] = [];

  for (const candidate of lines.features) {
    const coords = getCoords(candidate) as Position[];
    if (matchesPolyline(pt, coords, false, 1)) {
      withinTol.push(candidate);
    }
    const distSq = pointToLineDistanceSq(pt, coords);
    if (distSq < minDistSq) {
      minDistSq = distSq;
      closestFeature = candidate;
    }
  }

  if (withinTol.length > 0) {
    return withinTol;
  }
  return closestFeature ? [closestFeature] : [];
}

// Find all candidate segments matching a split point in 2D planar space, sorted by segment id
function findMatchingSegments(
  pt: Position,
  segments: FeatureCollection<LineString>,
  fromIntersection: boolean,
  splitterScale: number
): {
  matchedEntries: Array<{ id: number; distSq: number; tolSq: number }>;
  onLine: boolean;
} {
  let closestEntry: { id: number; distSq: number; tolSq: number } | undefined;
  let minDistSq = Infinity;
  let hasWithinTol = false;
  const distById: Array<{ id: number; distSq: number; tolSq: number }> = [];

  for (const segment of segments.features) {
    const coords = getCoords(segment) as Position[];
    const a = coords[0];
    const b = coords[1];
    const segTol = segmentTolerance(pt, a, b, fromIntersection, splitterScale);
    const tolSq = segTol * segTol;
    const distSq = pointToSegmentDistanceSq(
      pt[0],
      pt[1],
      a[0],
      a[1],
      b[0],
      b[1]
    );
    const id = typeof segment.id === "number" ? segment.id : -1;
    if (id >= 0) {
      const entry = { id, distSq, tolSq };
      distById.push(entry);
      if (distSq <= tolSq) hasWithinTol = true;
      if (distSq < minDistSq) {
        minDistSq = distSq;
        closestEntry = entry;
      }
    }
  }

  if (fromIntersection || hasWithinTol) {
    const matchedEntries = distById.filter(
      (entry) => entry.distSq <= entry.tolSq
    );
    matchedEntries.sort((a, b) => a.id - b.id);
    return { matchedEntries, onLine: true };
  }

  return {
    matchedEntries: closestEntry ? [closestEntry] : [],
    onLine: false,
  };
}

// Exact 2D planar squared distance between two points
function pointDistanceSq(pt1: Position, pt2: Position): number {
  const dx = pt1[0] - pt2[0];
  const dy = pt1[1] - pt2[1];
  return dx * dx + dy * dy;
}

// Check whether x is zero or safely inside Dekker twoProd normal range (no overflow/underflow)
function isSafeFloatCoord(x: number): boolean {
  const ax = Math.abs(x);
  return ax === 0 || (ax >= 1e-70 && ax <= 1e70);
}

// Error term of Dekker twoProd(a, b) given x = a * b (exact: a * b === x + err)
function twoProdErr(a: number, b: number, x: number): number {
  const ca = SPLITTER * a;
  const ahi = ca - (ca - a);
  const alo = a - ahi;
  const cb = SPLITTER * b;
  const bhi = cb - (cb - b);
  const blo = b - bhi;
  return alo * blo - (x - ahi * bhi - alo * bhi - ahi * blo);
}

// Shewchuk Grow-Expansion: exact non-overlapping sum of src[0..len) and scalar b into dst
function growExpBuf(
  src: Float64Array,
  len: number,
  dst: Float64Array,
  b: number
): number {
  if (b === 0) {
    for (let i = 0; i < len; i++) dst[i] = src[i];
    return len;
  }
  let outLen = 0;
  let q = b;
  for (let i = 0; i < len; i++) {
    const a = src[i];
    const sum = q + a;
    const bv = sum - q;
    const err = q - (sum - bv) + (a - bv);
    if (err !== 0) dst[outLen++] = err;
    q = sum;
  }
  if (q !== 0) dst[outLen++] = q;
  return outLen;
}

// Add sign * (a * b) exactly into EXP_A[0..len) using Dekker twoProd + Grow-Expansion
function addProdBuf(len: number, a: number, b: number, sign: 1 | -1): number {
  if (a === 0 || b === 0) return len;
  const x = a * b;
  const err = twoProdErr(a, b, x);
  const midLen = growExpBuf(EXP_A, len, EXP_B, sign * err);
  return growExpBuf(EXP_B, midLen, EXP_A, sign * x);
}

// Shewchuk Compress (Theorem 23): compress non-overlapping EXP_A[0..len) so top terms match exact sum to <= 1 ULP
function compressExpBuf(len: number): number {
  if (len <= 1) return len;
  let q = EXP_A[len - 1];
  let bottom = len - 1;
  for (let i = len - 2; i >= 0; i--) {
    const a = EXP_A[i];
    const sum = q + a;
    const bv = sum - q;
    const err = q - (sum - bv) + (a - bv);
    if (err !== 0) {
      EXP_B[bottom--] = sum;
      q = err;
    } else {
      q = sum;
    }
  }
  EXP_B[bottom] = q;

  let top = 0;
  q = EXP_B[bottom];
  for (let i = bottom + 1; i < len; i++) {
    const a = EXP_B[i];
    const sum = a + q;
    const bv = sum - a;
    const err = a - (sum - bv) + (q - bv);
    if (err !== 0) EXP_A[top++] = err;
    q = sum;
  }
  if (q !== 0 || top === 0) EXP_A[top++] = q;
  return top;
}

// Exact IEEE-754 dyadic rational [mantissa, exp2] representing m * 2^e for finite x
function floatToDyadic(x: number): [bigint, number] {
  if (x === 0) return [0n, 0];
  F64_VIEW.setFloat64(0, x, false);
  const bits = F64_VIEW.getBigUint64(0, false);
  const neg = bits >> 63n !== 0n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & 0xfffffffffffffn;
  const mag = expBits === 0 ? frac : (1n << 52n) | frac;
  const exp = expBits === 0 ? -1074 : expBits - 1075;
  return [neg ? -mag : mag, exp];
}

// Align 6 finite float64 values to a common binary exponent [v0..v5, minE]
function align6(
  v0: number,
  v1: number,
  v2: number,
  v3: number,
  v4: number,
  v5: number
): [bigint, bigint, bigint, bigint, bigint, bigint, number] {
  const [m0, e0] = floatToDyadic(v0);
  const [m1, e1] = floatToDyadic(v1);
  const [m2, e2] = floatToDyadic(v2);
  const [m3, e3] = floatToDyadic(v3);
  const [m4, e4] = floatToDyadic(v4);
  const [m5, e5] = floatToDyadic(v5);
  let minE = Infinity;
  if (m0 !== 0n && e0 < minE) minE = e0;
  if (m1 !== 0n && e1 < minE) minE = e1;
  if (m2 !== 0n && e2 < minE) minE = e2;
  if (m3 !== 0n && e3 < minE) minE = e3;
  if (m4 !== 0n && e4 < minE) minE = e4;
  if (m5 !== 0n && e5 < minE) minE = e5;
  if (minE === Infinity) return [0n, 0n, 0n, 0n, 0n, 0n, 0];
  return [
    m0 === 0n ? 0n : m0 << BigInt(e0 - minE),
    m1 === 0n ? 0n : m1 << BigInt(e1 - minE),
    m2 === 0n ? 0n : m2 << BigInt(e2 - minE),
    m3 === 0n ? 0n : m3 << BigInt(e3 - minE),
    m4 === 0n ? 0n : m4 << BigInt(e4 - minE),
    m5 === 0n ? 0n : m5 << BigInt(e5 - minE),
    minE,
  ];
}

// Exact bit length of a positive BigInt
function bigBitLength(n: bigint): number {
  const hex = n.toString(16);
  const first = parseInt(hex[0], 16);
  const leadBits = first >= 8 ? 4 : first >= 4 ? 3 : first >= 2 ? 2 : 1;
  return (hex.length - 1) * 4 + leadBits;
}

// Multiply finite val by 2^exp safely in steps avoiding intermediate overflow/underflow
function ldexp(val: number, exp: number): number {
  if (val === 0 || exp === 0) return val;
  let out = val;
  let rem = exp;
  while (rem > 512) {
    out *= POW2_512;
    if (!Number.isFinite(out)) return out;
    rem -= 512;
  }
  while (rem < -512) {
    out *= POW2_NEG512;
    if (out === 0) return 0;
    rem += 512;
  }
  return out * 2 ** rem;
}

// Convert exact non-negative rational (num / den) * 2^exp2 to float64 accurate to <= 1 ULP
function bigScaledRatioToFloat(num: bigint, den: bigint, exp2: number): number {
  if (num === 0n) return 0;
  const shift = bigBitLength(num) - bigBitLength(den);
  const k = 56 - shift;
  let scaledNum = num;
  let scaledDen = den;
  if (k > 0) {
    scaledNum = num << BigInt(k);
  } else if (k < 0) {
    scaledDen = den << BigInt(-k);
  }
  const q = scaledNum / scaledDen;
  return ldexp(Number(q), exp2 - k);
}

// Exact sign of (px - ax) * (bx - ax) + (py - ay) * (by - ay) across all finite float64
function dotProductSign(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): -1 | 0 | 1 {
  if (
    isSafeFloatCoord(px) &&
    isSafeFloatCoord(py) &&
    isSafeFloatCoord(ax) &&
    isSafeFloatCoord(ay) &&
    isSafeFloatCoord(bx) &&
    isSafeFloatCoord(by)
  ) {
    const ux = px - ax;
    const uy = py - ay;
    const dx = bx - ax;
    const dy = by - ay;
    const approx = ux * dx + uy * dy;
    const errBound =
      16 *
      Number.EPSILON *
      ((Math.abs(px) + Math.abs(ax)) * (Math.abs(bx) + Math.abs(ax)) +
        (Math.abs(py) + Math.abs(ay)) * (Math.abs(by) + Math.abs(ay)));
    if (Math.abs(approx) > errBound) {
      return approx > 0 ? 1 : -1;
    }
    let len = addProdBuf(0, px, bx, 1);
    len = addProdBuf(len, px, ax, -1);
    len = addProdBuf(len, ax, bx, -1);
    len = addProdBuf(len, ax, ax, 1);
    len = addProdBuf(len, py, by, 1);
    len = addProdBuf(len, py, ay, -1);
    len = addProdBuf(len, ay, by, -1);
    len = addProdBuf(len, ay, ay, 1);
    if (len === 0) return 0;
    const top = compressExpBuf(len);
    const val = EXP_A[top - 1];
    return val > 0 ? 1 : val < 0 ? -1 : 0;
  }

  const [PX, PY, AX, AY, BX, BY] = align6(px, py, ax, ay, bx, by);
  const dot = (PX - AX) * (BX - AX) + (PY - AY) * (BY - AY);
  return dot > 0n ? 1 : dot < 0n ? -1 : 0;
}

// Exact float64 value (<= 1 ULP) of (ax - px) * (by - py) - (ay - py) * (bx - px) in safe range
function exactCrossSafe(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number
): number {
  let len = addProdBuf(0, ax, by, 1);
  len = addProdBuf(len, ax, py, -1);
  len = addProdBuf(len, px, by, -1);
  len = addProdBuf(len, ay, bx, -1);
  len = addProdBuf(len, ay, px, 1);
  len = addProdBuf(len, py, bx, 1);
  if (len === 0) return 0;
  const top = compressExpBuf(len);
  return top > 1 ? EXP_A[top - 1] + EXP_A[top - 2] : EXP_A[0];
}

// Overflow/underflow-proof exact squared distance via IEEE-754 dyadic BigInt arithmetic
function pointToSegmentDistanceSqBig(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const [PX, PY, AX, AY, BX, BY, minE] = align6(px, py, ax, ay, bx, by);
  const DX = BX - AX;
  const DY = BY - AY;
  const lenSq = DX * DX + DY * DY;
  const ux = PX - AX;
  const uy = PY - AY;
  if (lenSq === 0n || ux * DX + uy * DY <= 0n) {
    return bigScaledRatioToFloat(ux * ux + uy * uy, 1n, 2 * minE);
  }
  const vx = PX - BX;
  const vy = PY - BY;
  if (vx * -DX + vy * -DY <= 0n) {
    return bigScaledRatioToFloat(vx * vx + vy * vy, 1n, 2 * minE);
  }
  const cross = (AX - PX) * (BY - PY) - (AY - PY) * (BX - PX);
  return bigScaledRatioToFloat(cross * cross, lenSq, 2 * minE);
}

// Exact, reversal-symmetric 2D planar squared distance from (px, py) to segment (x1, y1)-(x2, y2)
function pointToSegmentDistanceSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  // Canonicalize endpoints lexicographically for bit-exact symmetry under segment reversal
  let ax = x1;
  let ay = y1;
  let bx = x2;
  let by = y2;
  if (ax > bx || (ax === bx && ay > by)) {
    ax = x2;
    ay = y2;
    bx = x1;
    by = y1;
  }

  if (
    !isSafeFloatCoord(px) ||
    !isSafeFloatCoord(py) ||
    !isSafeFloatCoord(ax) ||
    !isSafeFloatCoord(ay) ||
    !isSafeFloatCoord(bx) ||
    !isSafeFloatCoord(by)
  ) {
    return pointToSegmentDistanceSqBig(px, py, ax, ay, bx, by);
  }

  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ux = px - ax;
    const uy = py - ay;
    return ux * ux + uy * uy;
  }

  if (dotProductSign(px, py, ax, ay, bx, by) <= 0) {
    const ux = px - ax;
    const uy = py - ay;
    return ux * ux + uy * uy;
  }
  if (dotProductSign(px, py, bx, by, ax, ay) <= 0) {
    const vx = px - bx;
    const vy = py - by;
    return vx * vx + vy * vy;
  }

  const cross = exactCrossSafe(ax, ay, bx, by, px, py);
  const dist = Math.abs(cross) / Math.sqrt(lenSq);
  return dist * dist;
}

// Exact 2D planar squared distance from point to polyline
function pointToLineDistanceSq(pt: Position, coords: Position[]): number {
  const px = pt[0];
  const py = pt[1];
  let minDistSq = Infinity;
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const dSq = pointToSegmentDistanceSq(px, py, a[0], a[1], b[0], b[1]);
    if (dSq < minDistSq) {
      minDistSq = dSq;
      if (minDistSq === 0) return 0;
    }
  }
  return minDistSq;
}

// Check whether a coordinate sequence contains at least two distinct 2D positions
function hasDistinctPosition(coords: Position[]): boolean {
  if (coords.length < 2) return false;
  const first = coords[0];
  for (let i = 1; i < coords.length; i++) {
    if (!pointsEquals(first, coords[i])) return true;
  }
  return false;
}

// Compare two 2D points for exact coordinate equality
function pointsEquals(pt1: Position, pt2: Position): boolean {
  return pt1[0] === pt2[0] && pt1[1] === pt2[1];
}

export { Splitter, lineSplit };
export default lineSplit;
