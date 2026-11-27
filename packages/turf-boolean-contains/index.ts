import {
  BBox,
  Feature,
  Geometry,
  LineString,
  MultiLineString,
  MultiPoint,
  MultiPolygon,
  Point,
  Polygon,
  Position,
} from "geojson";
import { bbox as calcBbox } from "@turf/bbox";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import { booleanPointOnLine as isPointOnLine } from "@turf/boolean-point-on-line";
import { getGeom } from "@turf/invariant";

// ULP-scale relative tolerance used only on interpolated edge endpoints /
// collinear projections to absorb IEEE-754 double-precision rounding
// (~2.2e-16 * scale) without masking genuine small-scale geometric deviations.
const ULP_TOLERANCE = 1e-14;
// Slightly wider slack for detecting candidate split parameters on grazing
// crossings (extra interior split points only subdivide edges and never alter
// classification).
const SPLIT_PARAM_TOLERANCE = 1e-12;

/**
 * booleanContains returns True if the second geometry is completely contained by the first geometry.
 * The interiors of both geometries must intersect, and the interior and boundary of the second geometry must not intersect the exterior of the first geometry.
 *
 * booleanContains(a, b) is equivalent to booleanWithin(b, a)
 *
 * @function
 * @param {Geometry|Feature<any>} feature1 GeoJSON Feature or Geometry
 * @param {Geometry|Feature<any>} feature2 GeoJSON Feature or Geometry
 * @returns {boolean} true/false
 * @example
 * var line = turf.lineString([[1, 1], [1, 2], [1, 3], [1, 4]]);
 * var point = turf.point([1, 2]);
 *
 * turf.booleanContains(line, point);
 * //=true
 */
function booleanContains(
  feature1: Feature<Geometry | null> | Geometry,
  feature2: Feature<Geometry | null> | Geometry
): boolean {
  const geom1 = unwrapGeometry(feature1);
  const geom2 = unwrapGeometry(feature2);
  if (!geom1 || !geom2) {
    return false;
  }

  const type1 = geom1.type;
  const type2 = geom2.type;

  switch (type1) {
    case "Point":
      switch (type2) {
        case "Point":
          return compareCoords(geom1.coordinates, geom2.coordinates);
        default:
          throw new Error("feature2 " + type2 + " geometry not supported");
      }
    case "MultiPoint":
      switch (type2) {
        case "Point":
          return isPointInMultiPoint(geom1, geom2);
        case "MultiPoint":
          return isMultiPointInMultiPoint(geom1, geom2);
        default:
          throw new Error("feature2 " + type2 + " geometry not supported");
      }
    case "LineString":
      switch (type2) {
        case "Point":
          return isPointInLineInterior(geom2.coordinates, geom1);
        case "LineString":
          return isLineOnLine(geom1, geom2);
        case "MultiPoint":
          return isMultiPointOnLine(geom1, geom2);
        default:
          throw new Error("feature2 " + type2 + " geometry not supported");
      }
    case "Polygon":
      switch (type2) {
        case "Point":
          if (geom1.coordinates.length === 0) return false;
          return booleanPointInPolygon(geom2, withoutBBox(geom1), {
            ignoreBoundary: true,
          });
        case "LineString":
          return isLineInPoly(geom1, geom2);
        case "Polygon":
          return isPolyInPoly(geom1, geom2);
        case "MultiPoint":
          return isMultiPointInPoly(geom1, geom2);
        case "MultiPolygon":
          return isMultiPolyInPoly(geom1, geom2);
        default:
          throw new Error("feature2 " + type2 + " geometry not supported");
      }
    case "MultiPolygon":
      switch (type2) {
        case "Point":
          return isPointInMultiPolygon(geom1, geom2);
        case "MultiPoint":
          return isMultiPointInMultiPolygon(geom1, geom2);
        case "LineString":
          return isLineInMultiPolygon(geom1, geom2);
        case "MultiLineString":
          return isMultiLineStringInMultiPolygon(geom1, geom2);
        case "Polygon":
          return isPolygonInMultiPolygon(geom1, geom2);
        case "MultiPolygon":
          return isMultiPolygonInMultiPolygon(geom1, geom2);
        default:
          throw new Error("feature2 " + type2 + " geometry not supported");
      }
    default:
      throw new Error("feature1 " + type1 + " geometry not supported");
  }
}

function unwrapGeometry(
  input: Feature<Geometry | null> | Geometry
): Geometry | null {
  if (!input) return null;
  if (input.type === "Feature") {
    return input.geometry ?? null;
  }
  return getGeom(input);
}

// Strips any Geometry-level `bbox` before passing polygonal geometries to
// `@turf/boolean-point-in-polygon` or `@turf/bbox`, preventing 6-element 3D,
// antimeridian, or stale bboxes from triggering false negatives in planar ops.
function withoutBBox(geom: Polygon): Polygon;
function withoutBBox(geom: MultiPolygon): MultiPolygon;
function withoutBBox(geom: Polygon | MultiPolygon): Polygon | MultiPolygon;
function withoutBBox(geom: Polygon | MultiPolygon): Polygon | MultiPolygon {
  if (geom.bbox === undefined) {
    return geom;
  }
  return geom.type === "Polygon"
    ? { type: "Polygon", coordinates: geom.coordinates }
    : { type: "MultiPolygon", coordinates: geom.coordinates };
}

// Per OGC Simple Features, a closed non-degenerate LineString has an empty
// boundary; all-identical degenerate coordinate lists are not closed rings.
function isLineClosed(line: LineString): boolean {
  const coords = line.coordinates;
  if (
    coords.length < 3 ||
    !compareCoords(coords[0], coords[coords.length - 1])
  ) {
    return false;
  }
  for (let i = 1; i < coords.length - 1; i++) {
    if (!compareCoords(coords[i], coords[0])) {
      return true;
    }
  }
  return false;
}

// Checks whether `pt` lies in the topological interior of `line` under the OGC
// mod-2 boundary rule (closed non-degenerate lines have empty boundary; open
// lines exclude their start and end vertices even when revisited or repeated).
function isPointInLineInterior(pt: Position, line: LineString): boolean {
  const coords = line.coordinates;
  if (pt.length < 2 || coords.length < 2) {
    return false;
  }
  if (!isLineClosed(line)) {
    if (
      compareCoords(pt, coords[0]) ||
      compareCoords(pt, coords[coords.length - 1])
    ) {
      return false;
    }
  }
  return isPointOnLine(pt, line);
}

function isPolygonInMultiPolygon(
  multiPolygon: MultiPolygon,
  polygon: Polygon
): boolean {
  if (
    multiPolygon.coordinates.length === 0 ||
    polygon.coordinates.length === 0
  ) {
    return false;
  }
  const poly = withoutBBox(polygon);
  // Compute the polygon's bbox once instead of once per member polygon
  const polygonBbox = calcBbox(poly);
  return multiPolygon.coordinates.some((coords) =>
    isPolyInPoly({ type: "Polygon", coordinates: coords }, poly, polygonBbox)
  );
}

/**
 * Is Point inside MultiPolygon
 *
 * @private
 * @param {MultiPolygon} multiPolygon MultiPolygon geometry
 * @param {Point} point Point geometry
 * @returns {boolean} true if point is inside the interior of any polygon in the MultiPolygon
 */
function isPointInMultiPolygon(
  multiPolygon: MultiPolygon,
  point: Point
): boolean {
  if (multiPolygon.coordinates.length === 0) return false;
  // booleanPointInPolygon supports MultiPolygon natively - a single call is
  // significantly cheaper than one wrapped call per member polygon
  return booleanPointInPolygon(point, withoutBBox(multiPolygon), {
    ignoreBoundary: true,
  });
}

/**
 * Is MultiPoint inside MultiPolygon
 *
 * @private
 * @param {MultiPolygon} multiPolygon MultiPolygon geometry
 * @param {MultiPoint} multiPoint MultiPoint geometry
 * @returns {boolean} true if no point is outside the MultiPolygon and at least one point is in the interior of some polygon
 */
function isMultiPointInMultiPolygon(
  multiPolygon: MultiPolygon,
  multiPoint: MultiPoint
): boolean {
  if (
    multiPolygon.coordinates.length === 0 ||
    multiPoint.coordinates.length === 0
  ) {
    return false;
  }
  const mp = withoutBBox(multiPolygon);
  let oneInside = false;
  for (const coord of multiPoint.coordinates) {
    // All points must be inside the MultiPolygon (boundary OK)
    if (!booleanPointInPolygon(coord, mp)) {
      return false;
    }
    // Track if at least one point is strictly in the interior
    if (!oneInside) {
      oneInside = booleanPointInPolygon(coord, mp, {
        ignoreBoundary: true,
      });
    }
  }
  // At least one point must be in the interior (not just on boundary)
  return oneInside;
}

/**
 * Is LineString inside MultiPolygon
 *
 * @private
 * @param {MultiPolygon} multiPolygon MultiPolygon geometry
 * @param {LineString} lineString LineString geometry
 * @returns {boolean} true if the LineString lies within the MultiPolygon and intersects its interior
 */
function isLineInMultiPolygon(
  multiPolygon: MultiPolygon,
  lineString: LineString
): boolean {
  return lineInMultiPolyStatus(multiPolygon, lineString) === "interior";
}

/**
 * Is MultiLineString inside MultiPolygon
 *
 * @private
 * @param {MultiPolygon} multiPolygon MultiPolygon geometry
 * @param {MultiLineString} multiLineString MultiLineString geometry
 * @returns {boolean} true if no LineString has any part in the MultiPolygon's exterior (boundary OK) and at least one LineString has a segment in the interior of some polygon
 */
function isMultiLineStringInMultiPolygon(
  multiPolygon: MultiPolygon,
  multiLineString: MultiLineString
): boolean {
  if (
    multiPolygon.coordinates.length === 0 ||
    multiLineString.coordinates.length === 0
  ) {
    return false;
  }
  const mp = withoutBBox(multiPolygon);
  const mpBbox = calcBbox(mp);
  const allRings = collectMultiPolygonRings(mp);
  let oneInterior = false;
  for (const lineCoords of multiLineString.coordinates) {
    if (lineCoords.length < 2) {
      return false;
    }
    const line: LineString = { type: "LineString", coordinates: lineCoords };
    const lineStatus = lineInPolygonalStatus(mp, allRings, mpBbox, line);
    if (lineStatus === "outside") {
      return false;
    }
    if (lineStatus === "interior") {
      oneInterior = true;
    }
  }
  return oneInterior;
}

/**
 * Is MultiPolygon inside MultiPolygon
 *
 * @private
 * @param {MultiPolygon} multiPolygon1 MultiPolygon geometry (container)
 * @param {MultiPolygon} multiPolygon2 MultiPolygon geometry (contained)
 * @returns {boolean} true if every polygon of multiPolygon2 is fully contained within some single polygon of multiPolygon1
 */
function isMultiPolygonInMultiPolygon(
  multiPolygon1: MultiPolygon,
  multiPolygon2: MultiPolygon
): boolean {
  if (
    multiPolygon1.coordinates.length === 0 ||
    multiPolygon2.coordinates.length === 0
  ) {
    return false;
  }
  for (const poly2Coords of multiPolygon2.coordinates) {
    const poly2: Polygon = { type: "Polygon", coordinates: poly2Coords };
    // Compute the candidate polygon's bbox once instead of per member polygon
    const poly2Bbox = calcBbox(poly2);
    const polyInside = multiPolygon1.coordinates.some((poly1Coords) =>
      isPolyInPoly(
        { type: "Polygon", coordinates: poly1Coords },
        poly2,
        poly2Bbox
      )
    );
    if (!polyInside) {
      return false;
    }
  }
  return true;
}

function isMultiPolyInPoly(
  polygon: Polygon,
  multiPolygon: MultiPolygon
): boolean {
  if (
    polygon.coordinates.length === 0 ||
    multiPolygon.coordinates.length === 0
  ) {
    return false;
  }
  const poly = withoutBBox(polygon);
  return multiPolygon.coordinates.every((coords) =>
    isPolyInPoly(poly, { type: "Polygon", coordinates: coords })
  );
}

function isPointInMultiPoint(multiPoint: MultiPoint, pt: Point): boolean {
  for (let i = 0; i < multiPoint.coordinates.length; i++) {
    if (compareCoords(multiPoint.coordinates[i], pt.coordinates)) {
      return true;
    }
  }
  return false;
}

function isMultiPointInMultiPoint(
  multiPoint1: MultiPoint,
  multiPoint2: MultiPoint
): boolean {
  if (
    multiPoint1.coordinates.length === 0 ||
    multiPoint2.coordinates.length === 0
  ) {
    return false;
  }
  for (const coord2 of multiPoint2.coordinates) {
    let matchFound = false;
    for (const coord1 of multiPoint1.coordinates) {
      if (compareCoords(coord2, coord1)) {
        matchFound = true;
        break;
      }
    }
    if (!matchFound) {
      return false;
    }
  }
  return true;
}

function isMultiPointOnLine(
  lineString: LineString,
  multiPoint: MultiPoint
): boolean {
  if (
    lineString.coordinates.length < 2 ||
    multiPoint.coordinates.length === 0
  ) {
    return false;
  }
  let haveFoundInteriorPoint = false;
  for (const coord of multiPoint.coordinates) {
    // Membership check first so points not on the line exit early
    if (coord.length < 2 || !isPointOnLine(coord, lineString)) {
      return false;
    }
    // Only probe for an interior point until one has been found
    if (!haveFoundInteriorPoint && isPointInLineInterior(coord, lineString)) {
      haveFoundInteriorPoint = true;
    }
  }
  return haveFoundInteriorPoint;
}

function isMultiPointInPoly(polygon: Polygon, multiPoint: MultiPoint): boolean {
  if (polygon.coordinates.length === 0 || multiPoint.coordinates.length === 0) {
    return false;
  }
  const poly = withoutBBox(polygon);
  let oneInside = false;
  for (const coord of multiPoint.coordinates) {
    // All points must be inside polygon (boundary OK)
    if (!booleanPointInPolygon(coord, poly)) {
      return false;
    }
    // Track if at least one point is strictly in the interior
    if (!oneInside) {
      oneInside = booleanPointInPolygon(coord, poly, {
        ignoreBoundary: true,
      });
    }
  }
  // At least one point must be in the interior (not just on boundary)
  return oneInside;
}

function isLineOnLine(
  lineString1: LineString,
  lineString2: LineString
): boolean {
  const coords1 = lineString1.coordinates;
  const coords2 = lineString2.coordinates;
  if (coords1.length < 2 || coords2.length < 2) {
    return false;
  }

  for (let i = 0; i < coords2.length; i++) {
    if (!isPointOnLine(coords2[i], lineString1)) {
      return false;
    }
  }

  let hasNonZeroSegment = false;
  for (let i = 0; i < coords2.length - 1; i++) {
    const a = coords2[i];
    const b = coords2[i + 1];
    if (compareCoords(a, b)) {
      continue;
    }
    hasNonZeroSegment = true;
    if (!isSegmentCoveredByLine(a, b, coords1)) {
      return false;
    }
  }

  if (hasNonZeroSegment) {
    // Any non-degenerate 1D segment covered by lineString1 shares 1D interior
    // with lineString1 (whose boundary has at most two 0D endpoints).
    return true;
  }

  // Degenerate zero-length lineString2 (all vertices identical): must lie in
  // the interior of lineString1.
  return isPointInLineInterior(coords2[0], lineString1);
}

// Checks whether segment a->b is completely covered by the union of collinear
// segments of `lineCoords`, using 1D parametric interval merging on [0, 1].
function isSegmentCoveredByLine(
  a: Position,
  b: Position,
  lineCoords: Position[]
): boolean {
  const ax = a[0];
  const ay = a[1];
  const dx = b[0] - ax;
  const dy = b[1] - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return true;
  const segLen = Math.sqrt(lenSq);

  const intervals: [number, number][] = [];
  for (let i = 0; i < lineCoords.length - 1; i++) {
    const c = lineCoords[i];
    const d = lineCoords[i + 1];
    if (compareCoords(c, d)) continue;

    const dx2 = d[0] - c[0];
    const dy2 = d[1] - c[1];
    const edgeLen = Math.hypot(dx2, dy2);
    if (Math.abs(dx * dy2 - dy * dx2) > ULP_TOLERANCE * segLen * edgeLen) {
      continue;
    }

    const scale = Math.max(
      Math.abs(ax),
      Math.abs(ay),
      Math.abs(b[0]),
      Math.abs(b[1]),
      Math.abs(c[0]),
      Math.abs(c[1]),
      Math.abs(d[0]),
      Math.abs(d[1])
    );
    const crossTol =
      ULP_TOLERANCE * Math.min(scale, Math.max(segLen, edgeLen)) * segLen;

    const crossC = Math.abs((c[0] - ax) * dy - (c[1] - ay) * dx);
    if (crossC > crossTol) continue;
    const crossD = Math.abs((d[0] - ax) * dy - (d[1] - ay) * dx);
    if (crossD > crossTol) continue;

    const tc = ((c[0] - ax) * dx + (c[1] - ay) * dy) / lenSq;
    const td = ((d[0] - ax) * dx + (d[1] - ay) * dy) / lenSq;
    const lo = Math.max(0, Math.min(tc, td));
    const hi = Math.min(1, Math.max(tc, td));
    if (hi > lo) {
      intervals.push([lo, hi]);
    }
  }

  if (intervals.length === 0) return false;
  intervals.sort((u, v) => u[0] - v[0]);

  if (intervals[0][0] > ULP_TOLERANCE) return false;
  let covered = intervals[0][1];
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i][0] > covered + ULP_TOLERANCE) {
      return false;
    }
    if (intervals[i][1] > covered) {
      covered = intervals[i][1];
    }
  }
  return covered >= 1 - ULP_TOLERANCE;
}

function collectMultiPolygonRings(multiPolygon: MultiPolygon): Position[][] {
  const rings: Position[][] = [];
  for (let i = 0; i < multiPolygon.coordinates.length; i++) {
    const poly = multiPolygon.coordinates[i];
    for (let j = 0; j < poly.length; j++) {
      rings.push(poly[j]);
    }
  }
  return rings;
}

// Splits segment a->b parametrically at every intersection with `rings` (and
// at endpoints of collinear ring edges), returning sorted parameters spanning
// [0, 1] in full double precision without coordinate truncation.
function splitEdgeParamsByRings(
  a: Position,
  b: Position,
  rings: Position[][]
): number[] {
  const ax = a[0];
  const ay = a[1];
  const bx = b[0];
  const by = b[1];
  const dx1 = bx - ax;
  const dy1 = by - ay;
  const segLenSq = dx1 * dx1 + dy1 * dy1;
  if (segLenSq === 0) return [0, 1];

  const segMinX = ax < bx ? ax : bx;
  const segMaxX = ax < bx ? bx : ax;
  const segMinY = ay < by ? ay : by;
  const segMaxY = ay < by ? by : ay;

  const params: number[] = [0, 1];

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length - 1; i++) {
      const c = ring[i];
      const d = ring[i + 1];
      const cx = c[0];
      const cy = c[1];
      const dx = d[0];
      const dy = d[1];

      const edgeMinX = cx < dx ? cx : dx;
      const edgeMaxX = cx < dx ? dx : cx;
      if (edgeMaxX < segMinX || edgeMinX > segMaxX) continue;
      const edgeMinY = cy < dy ? cy : dy;
      const edgeMaxY = cy < dy ? dy : cy;
      if (edgeMaxY < segMinY || edgeMinY > segMaxY) continue;

      const dx2 = dx - cx;
      const dy2 = dy - cy;
      const edgeLenSq = dx2 * dx2 + dy2 * dy2;
      const denom = dx1 * dy2 - dy1 * dx2;

      if (Math.abs(denom) > ULP_TOLERANCE * Math.sqrt(segLenSq * edgeLenSq)) {
        const diffX = cx - ax;
        const diffY = cy - ay;
        const t = (diffX * dy2 - diffY * dx2) / denom;
        const u = (diffX * dy1 - diffY * dx1) / denom;
        if (
          u >= -SPLIT_PARAM_TOLERANCE &&
          u <= 1 + SPLIT_PARAM_TOLERANCE &&
          t > ULP_TOLERANCE &&
          t < 1 - ULP_TOLERANCE
        ) {
          params.push(t);
        }
      } else {
        // Parallel edges: if collinear, project ring edge endpoints onto a->b
        const cross = (cx - ax) * dy1 - (cy - ay) * dx1;
        const scale = Math.max(
          Math.abs(ax),
          Math.abs(ay),
          Math.abs(bx),
          Math.abs(by),
          Math.abs(cx),
          Math.abs(cy),
          Math.abs(dx),
          Math.abs(dy)
        );
        const crossTol = ULP_TOLERANCE * scale * Math.sqrt(segLenSq);
        if (Math.abs(cross) <= crossTol) {
          const tc = ((cx - ax) * dx1 + (cy - ay) * dy1) / segLenSq;
          const td = ((dx - ax) * dx1 + (dy - ay) * dy1) / segLenSq;
          if (tc > ULP_TOLERANCE && tc < 1 - ULP_TOLERANCE) {
            params.push(tc);
          }
          if (td > ULP_TOLERANCE && td < 1 - ULP_TOLERANCE) {
            params.push(td);
          }
        }
      }
    }
  }

  if (params.length > 2) {
    params.sort((p, q) => p - q);
  }
  return params;
}

// Splits edge a->b against `rings` and classifies every non-degenerate
// sub-segment against `polygonal`, stopping early when `stopOn` is observed.
function classifyEdgeInPolygonal(
  a: Position,
  b: Position,
  polygonal: Polygon | MultiPolygon,
  rings: Position[][],
  stopOn: "outside" | "interior"
): { hasInterior: boolean; hasOutside: boolean } {
  const params = splitEdgeParamsByRings(a, b, rings);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const origLenSq = dx * dx + dy * dy;

  // If the original edge had no interior split points and either endpoint is
  // strictly inside `polygonal`, the edge cannot lie along any boundary edge.
  const unsplitStrictlyInterior =
    params.length === 2 &&
    (booleanPointInPolygon(a, polygonal, { ignoreBoundary: true }) ||
      booleanPointInPolygon(b, polygonal, { ignoreBoundary: true }));

  let hasInterior = false;
  let hasOutside = false;

  for (let k = 0; k < params.length - 1; k++) {
    const t0 = params[k];
    const t1 = params[k + 1];
    if (t1 - t0 <= ULP_TOLERANCE) continue;

    if (!unsplitStrictlyInterior) {
      const p0: Position = t0 === 0 ? a : [a[0] + t0 * dx, a[1] + t0 * dy];
      const p1: Position = t1 === 1 ? b : [a[0] + t1 * dx, a[1] + t1 * dy];
      if (isSubSegmentOnRingsBoundary(p0, p1, dx, dy, origLenSq, rings)) {
        continue;
      }
    }

    const tm = (t0 + t1) / 2;
    const midpoint: Position = [a[0] + tm * dx, a[1] + tm * dy];
    if (booleanPointInPolygon(midpoint, polygonal, { ignoreBoundary: true })) {
      hasInterior = true;
      if (stopOn === "interior") {
        return { hasInterior, hasOutside };
      }
    } else {
      hasOutside = true;
      if (stopOn === "outside") {
        return { hasInterior, hasOutside };
      }
    }
  }

  return { hasInterior, hasOutside };
}

function isLineInPoly(polygon: Polygon, linestring: LineString): boolean {
  return lineInPolyStatus(polygon, linestring) === "interior";
}

function lineInMultiPolyStatus(
  multiPolygon: MultiPolygon,
  linestring: LineString
): "outside" | "boundary" | "interior" {
  if (
    multiPolygon.coordinates.length === 0 ||
    linestring.coordinates.length < 2
  ) {
    return "outside";
  }
  const mp = withoutBBox(multiPolygon);
  return lineInPolygonalStatus(
    mp,
    collectMultiPolygonRings(mp),
    calcBbox(mp),
    linestring
  );
}

/**
 * Determines how a LineString relates to a Polygon:
 * - "outside" if any part of the line lies in the polygon's exterior
 * - "interior" if no part lies in the exterior and at least one segment lies in the interior
 * - "boundary" if the entire line lies on the polygon's boundary
 *
 * @private
 * @param {Polygon} polygon Polygon geometry
 * @param {LineString} linestring LineString geometry
 * @returns {"outside"|"boundary"|"interior"} the line's relation to the polygon
 */
function lineInPolyStatus(
  polygon: Polygon,
  linestring: LineString
): "outside" | "boundary" | "interior" {
  if (polygon.coordinates.length === 0 || linestring.coordinates.length < 2) {
    return "outside";
  }
  const poly = withoutBBox(polygon);
  return lineInPolygonalStatus(
    poly,
    poly.coordinates,
    calcBbox(poly),
    linestring
  );
}

function lineInPolygonalStatus(
  polygonal: Polygon | MultiPolygon,
  rings: Position[][],
  polyBbox: BBox,
  linestring: LineString
): "outside" | "boundary" | "interior" {
  const lineBbox = calcBbox(linestring, { recompute: true });

  if (!doBBoxOverlap(polyBbox, lineBbox)) {
    return "outside";
  }

  const coords = linestring.coordinates;
  for (let i = 0; i < coords.length; i++) {
    if (!booleanPointInPolygon(coords[i], polygonal)) {
      return "outside";
    }
  }

  let hasInteriorSegment = false;
  let hasNonZeroEdge = false;

  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    if (compareCoords(a, b)) continue;
    hasNonZeroEdge = true;

    const { hasInterior, hasOutside } = classifyEdgeInPolygonal(
      a,
      b,
      polygonal,
      rings,
      "outside"
    );
    if (hasOutside) {
      return "outside";
    }
    if (hasInterior) {
      hasInteriorSegment = true;
    }
  }

  if (!hasNonZeroEdge) {
    return booleanPointInPolygon(coords[0], polygonal, { ignoreBoundary: true })
      ? "interior"
      : "boundary";
  }

  return hasInteriorSegment ? "interior" : "boundary";
}

// Finds a point guaranteed to lie strictly in the interior of a valid Polygon
// (inside the outer ring and outside all holes) by intersecting horizontal
// scanlines across consecutive unique vertex y-gaps in descending gap order
// and selecting the widest strictly interior horizontal span.
function findPolygonInteriorPoint(polygon: Polygon): Position | null {
  const poly = withoutBBox(polygon);
  const rings = poly.coordinates;
  if (rings.length === 0 || rings[0].length < 4) return null;

  const ys: number[] = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length - 1; i++) {
      ys.push(ring[i][1]);
    }
  }
  if (ys.length < 3) return null;
  ys.sort((a, b) => a - b);

  const gaps: { gap: number; ym: number }[] = [];
  for (let i = 0; i < ys.length - 1; i++) {
    const gap = ys[i + 1] - ys[i];
    if (gap > 0) {
      gaps.push({ gap, ym: (ys[i] + ys[i + 1]) / 2 });
    }
  }
  if (gaps.length === 0) return null;
  gaps.sort((a, b) => b.gap - a.gap);

  for (let g = 0; g < gaps.length; g++) {
    const ym = gaps[g].ym;
    const xs: number[] = [];
    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r];
      for (let i = 0; i < ring.length - 1; i++) {
        const p1 = ring[i];
        const p2 = ring[i + 1];
        const y1 = p1[1];
        const y2 = p2[1];
        if ((y1 < ym && y2 > ym) || (y2 < ym && y1 > ym)) {
          xs.push(p1[0] + ((ym - y1) / (y2 - y1)) * (p2[0] - p1[0]));
        }
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);

    let bestWidth = 0;
    let bestPoint: Position | null = null;
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xLeft = xs[i];
      const xRight = xs[i + 1];
      const width = xRight - xLeft;
      if (width <= bestWidth) continue;
      const xm = (xLeft + xRight) / 2;
      if (xm > xLeft && xm < xRight) {
        const candidate: Position = [xm, ym];
        if (booleanPointInPolygon(candidate, poly, { ignoreBoundary: true })) {
          bestWidth = width;
          bestPoint = candidate;
        }
      }
    }
    if (bestPoint !== null) {
      return bestPoint;
    }
  }
  return null;
}

/**
 * Is Polygon2 in Polygon1
 *
 * @private
 * @param {Geometry|Feature<Polygon>} feature1 Polygon1
 * @param {Geometry|Feature<Polygon>} feature2 Polygon2
 * @returns {boolean} true/false
 */
function isPolyInPoly(
  feature1: Feature<Polygon> | Polygon,
  feature2: Feature<Polygon> | Polygon,
  feature2Bbox?: BBox
): boolean {
  // Handle Nulls
  if (
    !feature1 ||
    (feature1.type === "Feature" && feature1.geometry === null)
  ) {
    return false;
  }
  if (
    !feature2 ||
    (feature2.type === "Feature" && feature2.geometry === null)
  ) {
    return false;
  }

  const poly1 = withoutBBox(getGeom(feature1));
  const poly2 = withoutBBox(getGeom(feature2));
  if (
    poly1.coordinates.length === 0 ||
    poly2.coordinates.length === 0 ||
    poly1.coordinates[0].length < 4 ||
    poly2.coordinates[0].length < 4
  ) {
    return false;
  }

  const poly1Bbox = calcBbox(poly1);
  const poly2Bbox = feature2Bbox ?? calcBbox(poly2);
  if (!doBBoxOverlap(poly1Bbox, poly2Bbox)) {
    return false;
  }

  const rings1 = poly1.coordinates;
  const rings2 = poly2.coordinates;

  // Step 1: Every point of boundary(poly2) must lie in poly1 (interior or boundary).
  for (let r = 0; r < rings2.length; r++) {
    const ring = rings2[r];
    for (let i = 0; i < ring.length; i++) {
      if (!booleanPointInPolygon(ring[i], poly1)) {
        return false;
      }
    }
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i];
      const b = ring[i + 1];
      if (compareCoords(a, b)) continue;
      if (classifyEdgeInPolygonal(a, b, poly1, rings1, "outside").hasOutside) {
        return false;
      }
    }
  }

  // Step 2: Interior(poly2) must intersect Interior(poly1) (rejects e.g. poly2
  // exactly filling a hole of poly1 where all of boundary(poly2) lies on
  // boundary(poly1) but interiors are disjoint).
  const poly2Interior = findPolygonInteriorPoint(poly2);
  if (
    poly2Interior === null ||
    !booleanPointInPolygon(poly2Interior, poly1, { ignoreBoundary: true })
  ) {
    return false;
  }

  // Step 3: No hole of poly1 may overlap Interior(poly2).
  for (let h = 1; h < rings1.length; h++) {
    const holeRing = rings1[h];
    if (holeRing.length < 4) continue;

    for (let i = 0; i < holeRing.length; i++) {
      if (booleanPointInPolygon(holeRing[i], poly2, { ignoreBoundary: true })) {
        return false;
      }
    }

    for (let i = 0; i < holeRing.length - 1; i++) {
      const a = holeRing[i];
      const b = holeRing[i + 1];
      if (compareCoords(a, b)) continue;
      if (
        classifyEdgeInPolygonal(a, b, poly2, rings2, "interior").hasInterior
      ) {
        return false;
      }
    }

    const holeInterior = findPolygonInteriorPoint({
      type: "Polygon",
      coordinates: [holeRing],
    });
    if (
      holeInterior !== null &&
      booleanPointInPolygon(holeInterior, poly2, { ignoreBoundary: true })
    ) {
      return false;
    }
  }

  return true;
}

// Squared shortest distance from a point to a line segment on the plane, in
// the coordinate units of the inputs.
function pointToSegmentDistanceSq(
  point: Position,
  start: Position,
  end: Position
): number {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const segmentLengthSquared = dx * dx + dy * dy;

  let t = 0;
  if (segmentLengthSquared > 0) {
    t =
      ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) /
      segmentLengthSquared;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }

  const offsetX = point[0] - (start[0] + t * dx);
  const offsetY = point[1] - (start[1] + t * dy);
  return offsetX * offsetX + offsetY * offsetY;
}

// Whether sub-segment [p0, p1] (derived from an edge with direction
// (edgeDx, edgeDy)) lies along a single parallel edge of `rings` within
// ULP-scale double-precision tolerance.
function isSubSegmentOnRingsBoundary(
  p0: Position,
  p1: Position,
  edgeDx: number,
  edgeDy: number,
  edgeLenSq: number,
  rings: Position[][]
): boolean {
  const edgeLen = Math.sqrt(edgeLenSq);
  const p0x = p0[0];
  const p0y = p0[1];
  const p1x = p1[0];
  const p1y = p1[1];
  const subMinX = p0x < p1x ? p0x : p1x;
  const subMaxX = p0x < p1x ? p1x : p0x;
  const subMinY = p0y < p1y ? p0y : p1y;
  const subMaxY = p0y < p1y ? p1y : p0y;
  const absSubMax = Math.max(
    Math.abs(p0x),
    Math.abs(p0y),
    Math.abs(p1x),
    Math.abs(p1y)
  );

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length - 1; i++) {
      const start = ring[i];
      const end = ring[i + 1];
      const ringDx = end[0] - start[0];
      const ringDy = end[1] - start[1];
      const ringLenSq = ringDx * ringDx + ringDy * ringDy;
      if (ringLenSq === 0) continue;
      const ringLen = Math.sqrt(ringLenSq);
      if (
        Math.abs(edgeDx * ringDy - edgeDy * ringDx) >
        ULP_TOLERANCE * edgeLen * ringLen
      ) {
        continue;
      }

      const scale = Math.max(
        absSubMax,
        Math.abs(start[0]),
        Math.abs(start[1]),
        Math.abs(end[0]),
        Math.abs(end[1])
      );
      const tol = Math.max(
        4 * Number.EPSILON * scale,
        ULP_TOLERANCE * Math.min(scale, Math.max(edgeLen, ringLen))
      );

      const edgeMinX = (start[0] < end[0] ? start[0] : end[0]) - tol;
      const edgeMaxX = (start[0] < end[0] ? end[0] : start[0]) + tol;
      if (subMinX < edgeMinX || subMaxX > edgeMaxX) continue;
      const edgeMinY = (start[1] < end[1] ? start[1] : end[1]) - tol;
      const edgeMaxY = (start[1] < end[1] ? end[1] : start[1]) + tol;
      if (subMinY < edgeMinY || subMaxY > edgeMaxY) continue;

      const tolSq = tol * tol;
      if (
        pointToSegmentDistanceSq(p0, start, end) <= tolSq &&
        pointToSegmentDistanceSq(p1, start, end) <= tolSq
      ) {
        return true;
      }
    }
  }
  return false;
}

function doBBoxOverlap(bbox1: BBox, bbox2: BBox): boolean {
  const len1 = bbox1.length;
  const len2 = bbox2.length;
  if ((len1 !== 4 && len1 !== 6) || (len2 !== 4 && len2 !== 6)) {
    return true;
  }

  const minX1 = bbox1[0];
  const minY1 = bbox1[1];
  const maxX1 = len1 === 6 ? bbox1[3] : bbox1[2];
  const maxY1 = len1 === 6 ? bbox1[4] : bbox1[3];

  const minX2 = bbox2[0];
  const minY2 = bbox2[1];
  const maxX2 = len2 === 6 ? bbox2[3] : bbox2[2];
  const maxY2 = len2 === 6 ? bbox2[4] : bbox2[3];

  if (
    !Number.isFinite(minX1) ||
    !Number.isFinite(minY1) ||
    !Number.isFinite(maxX1) ||
    !Number.isFinite(maxY1) ||
    !Number.isFinite(minX2) ||
    !Number.isFinite(minY2) ||
    !Number.isFinite(maxX2) ||
    !Number.isFinite(maxY2)
  ) {
    return false;
  }

  if (minY1 > minY2 || maxY1 < maxY2) {
    return false;
  }

  const wraps1 = minX1 > maxX1;
  const wraps2 = minX2 > maxX2;

  if (!wraps1 && !wraps2) {
    return minX1 <= minX2 && maxX1 >= maxX2;
  }
  if (wraps1 && wraps2) {
    return minX1 <= minX2 && maxX1 >= maxX2;
  }
  if (wraps1 && !wraps2) {
    // RFC 7946 §5.2: antimeridian-crossing bbox1 covers [minX1, 180] U [-180, maxX1]
    return (
      (minX2 >= minX1 && maxX2 <= 180) || (minX2 >= -180 && maxX2 <= maxX1)
    );
  }
  // Non-wrapping bbox1 only contains an antimeridian-crossing bbox2 if bbox1 spans [-180, 180]
  return minX1 <= -180 && maxX1 >= 180;
}

/**
 * compareCoords
 *
 * @private
 * @param {Position} pair1 point [x,y]
 * @param {Position} pair2 point [x,y]
 * @returns {boolean} true/false if coord pairs match
 */
function compareCoords(pair1: number[], pair2: number[]): boolean {
  return (
    pair1.length >= 2 &&
    pair2.length >= 2 &&
    pair1[0] === pair2[0] &&
    pair1[1] === pair2[1]
  );
}

function getMidpoint(pair1: number[], pair2: number[]): Position {
  return [(pair1[0] + pair2[0]) / 2, (pair1[1] + pair2[1]) / 2];
}

export {
  booleanContains,
  isPolygonInMultiPolygon,
  isPointInMultiPoint,
  isMultiPointInMultiPoint,
  isMultiPointOnLine,
  isMultiPointInPoly,
  isLineOnLine,
  isLineInPoly,
  isPolyInPoly,
  isMultiPolyInPoly,
  doBBoxOverlap,
  compareCoords,
  getMidpoint,
};

export default booleanContains;
