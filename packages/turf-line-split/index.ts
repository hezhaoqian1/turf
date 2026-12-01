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
  BBox,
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
        coordScale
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
  options?: { bbox?: BBox; id?: string | number }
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

// Deep-clone a LineString Feature (coordinates, properties, id, bbox)
function cloneLineFeature(line: Feature<LineString>): Feature<LineString> {
  const coords = (getCoords(line) as Position[]).map((pos) => [...pos]);
  const options: { bbox?: BBox; id?: string | number } = {};
  if (line.id !== undefined) options.id = line.id;
  if (line.bbox !== undefined) options.bbox = [...line.bbox] as BBox;
  return createLineFeature(coords, line.properties, options);
}

// Scale-aware ULP tolerance for 2D planar intersection matching
function ulpTolerance(px: number, py: number, coordScale = 1): number {
  return Math.max(
    1e-12,
    64 * Number.EPSILON * Math.max(1, Math.abs(px), Math.abs(py), coordScale)
  );
}

// Split LineString with an ordered list of Point Features
function splitLineWithPoints(
  line: Feature<LineString>,
  points: Feature<Point>[],
  fromIntersection: boolean,
  coordScale = 1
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
        coordScale
      ).features;
      tree.load(featureCollection(results));
      // Split with remaining points - lines might need to be split multiple times
    } else {
      const ptCoords = getCoord(pt);
      const px = ptCoords[0];
      const py = ptCoords[1];
      const tol = ulpTolerance(px, py, fromIntersection ? coordScale : 1);
      const tolSq = tol * tol;

      // Find all lines within the splitter's bbox (ULP-padded for intersection points)
      const search = fromIntersection
        ? tree.search([px - tol, py - tol, px + tol, py + tol])
        : tree.search(pt);

      if (search.features.length) {
        const targetLines = findMatchingLines(
          ptCoords,
          search,
          fromIntersection,
          tolSq
        );

        if (targetLines.length === 1) {
          const targetLine = targetLines[0];
          results = results.filter((feat) => feat.id !== targetLine.id);
          tree.remove(targetLine);

          for (const piece of splitLineWithPoint(
            targetLine,
            pt,
            fromIntersection,
            coordScale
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
              coordScale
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
  coordScale = 1
): FeatureCollection<LineString> {
  const coords = getCoords(line) as Position[];
  const splitterCoords = getCoord(splitter);
  const px = splitterCoords[0];
  const py = splitterCoords[1];
  const tol = ulpTolerance(px, py, fromIntersection ? coordScale : 1);
  const tolSq = tol * tol;

  // Create spatial index of 2-vertex segments
  const tree = rbush<LineString>();
  const segments = lineSegment(line);
  tree.load(segments);

  // Find candidate segments within bbox (ULP-padded for intersection points)
  const search = fromIntersection
    ? tree.search([px - tol, py - tol, px + tol, py + tol])
    : tree.search(splitter);

  // Return input line if point is not within spatial index
  if (!search.features.length) {
    return featureCollection([line]);
  }

  const { matchedEntries, onLine } = findMatchingSegments(
    splitterCoords,
    search,
    fromIntersection,
    tolSq
  );

  if (!matchedEntries.length) {
    return featureCollection([line]);
  }

  const splitIndices = new Set<number>();
  const skippedZeroLenIndices = new Set<number>();

  if (!onLine) {
    for (const entry of matchedEntries) {
      splitIndices.add(entry.id);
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
        ) <= tolSq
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

      splitIndices.add(bestEntry.id);
      for (let k = clusterStart; k <= clusterEnd; k++) {
        const id = matchedEntries[k].id;
        if (id !== bestEntry.id && pointsEquals(coords[id], coords[id + 1])) {
          skippedZeroLenIndices.add(id);
        }
      }

      clusterStart = clusterEnd + 1;
    }
  }

  const results: Feature<LineString>[] = [];
  let currentPiece: Position[] = [[...coords[0]]];

  for (let i = 0; i < coords.length - 1; i++) {
    if (skippedZeroLenIndices.has(i)) {
      continue;
    }

    const segStart = coords[i];
    const segEnd = coords[i + 1];

    if (!splitIndices.has(i)) {
      currentPiece.push([...segEnd]);
      continue;
    }

    const dx = segEnd[0] - segStart[0];
    const dy = segEnd[1] - segStart[1];
    const segLenSq = dx * dx + dy * dy;
    const nearTolSq = onLine ? Math.min(tolSq, segLenSq * 0.01) : 0;
    const dot = (px - segStart[0]) * dx + (py - segStart[1]) * dy;

    const exactStart = pointsEquals(splitterCoords, segStart);
    const atStart =
      exactStart ||
      (onLine &&
        (segLenSq === 0 ||
          dot <= 0 ||
          pointDistanceSq(splitterCoords, segStart) <= nearTolSq));

    const exactEnd = !atStart && pointsEquals(splitterCoords, segEnd);
    const atEnd =
      !atStart &&
      (exactEnd ||
        (onLine &&
          (dot >= segLenSq ||
            pointDistanceSq(splitterCoords, segEnd) <= nearTolSq)));

    if (atStart) {
      const splitVertex = exactStart ? [...splitterCoords] : [...segStart];
      if (hasDistinctPosition(currentPiece)) {
        results.push(createLineFeature(currentPiece, line.properties));
      }
      currentPiece = [splitVertex];
      if (!pointsEquals(segStart, segEnd)) {
        currentPiece.push([...segEnd]);
      }
    } else if (atEnd) {
      const splitVertex = exactEnd ? [...splitterCoords] : [...segEnd];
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

// Find all candidate lines matching a split point in 2D planar space
function findMatchingLines(
  pt: Position,
  lines: FeatureCollection<LineString>,
  fromIntersection: boolean,
  tolSq: number
): Feature<LineString>[] {
  if (!lines.features.length) return [];

  if (fromIntersection) {
    const matched: Feature<LineString>[] = [];
    for (const candidate of lines.features) {
      if (
        pointToLineDistanceSq(pt, getCoords(candidate) as Position[]) <= tolSq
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
  const dists: Array<{ feature: Feature<LineString>; distSq: number }> = [];

  for (const candidate of lines.features) {
    const distSq = pointToLineDistanceSq(
      pt,
      getCoords(candidate) as Position[]
    );
    dists.push({ feature: candidate, distSq });
    if (distSq < minDistSq) {
      minDistSq = distSq;
      closestFeature = candidate;
    }
  }

  if (minDistSq <= tolSq) {
    return dists
      .filter((entry) => entry.distSq <= tolSq)
      .map((entry) => entry.feature);
  }
  return closestFeature ? [closestFeature] : [];
}

// Find all candidate segments matching a split point in 2D planar space, sorted by segment id
function findMatchingSegments(
  pt: Position,
  segments: FeatureCollection<LineString>,
  fromIntersection: boolean,
  tolSq: number
): { matchedEntries: Array<{ id: number; distSq: number }>; onLine: boolean } {
  let closestEntry: { id: number; distSq: number } | undefined;
  let minDistSq = Infinity;
  const distById: Array<{ id: number; distSq: number }> = [];

  for (const segment of segments.features) {
    const coords = getCoords(segment) as Position[];
    const distSq = pointToSegmentDistanceSq(
      pt[0],
      pt[1],
      coords[0][0],
      coords[0][1],
      coords[1][0],
      coords[1][1]
    );
    const id = typeof segment.id === "number" ? segment.id : -1;
    if (id >= 0) {
      const entry = { id, distSq };
      distById.push(entry);
      if (distSq < minDistSq) {
        minDistSq = distSq;
        closestEntry = entry;
      }
    }
  }

  if (fromIntersection || minDistSq <= tolSq) {
    const matchedEntries = distById.filter((entry) => entry.distSq <= tolSq);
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

// Exact 2D planar squared distance from point (px, py) to segment (x1, y1)-(x2, y2)
function pointToSegmentDistanceSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const wx = px - x1;
  const wy = py - y1;
  const maxMag = Math.max(
    Math.abs(dx),
    Math.abs(dy),
    Math.abs(wx),
    Math.abs(wy)
  );
  if (maxMag === 0) return 0;

  if (maxMag > 1e75 || maxMag < 1e-75) {
    const inv = 1 / maxMag;
    const sdx = dx * inv;
    const sdy = dy * inv;
    const swx = wx * inv;
    const swy = wy * inv;
    const slenSq = sdx * sdx + sdy * sdy;
    if (slenSq === 0) {
      const d = Math.hypot(swx, swy) * maxMag;
      return d * d;
    }
    const sdot = swx * sdx + swy * sdy;
    if (sdot <= 0) {
      const d = Math.hypot(swx, swy) * maxMag;
      return d * d;
    }
    if (sdot >= slenSq) {
      const d = Math.hypot((px - x2) * inv, (py - y2) * inv) * maxMag;
      return d * d;
    }
    const perp = (Math.abs(swx * sdy - swy * sdx) / Math.sqrt(slenSq)) * maxMag;
    return perp * perp;
  }

  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return wx * wx + wy * wy;
  }
  const dot = wx * dx + wy * dy;
  if (dot <= 0) {
    return wx * wx + wy * wy;
  }
  if (dot >= lenSq) {
    const ex = px - x2;
    const ey = py - y2;
    return ex * ex + ey * ey;
  }
  const cross = wx * dy - wy * dx;
  return (cross * cross) / lenSq;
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
