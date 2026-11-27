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
  if (!geom1 || !geom2) return false;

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
          return (
            geom1.coordinates.length > 0 &&
            booleanPointInPolygon(geom2, withoutBBox(geom1), {
              ignoreBoundary: true,
            })
          );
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
          return (
            geom1.coordinates.length > 0 &&
            booleanPointInPolygon(geom2, withoutBBox(geom1), {
              ignoreBoundary: true,
            })
          );
        case "MultiPoint":
          return isMultiPointInPoly(geom1, geom2);
        case "LineString":
          return lineInPolygonal(geom1, geom2) === "interior";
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
  return input.type === "Feature" ? (input.geometry ?? null) : getGeom(input);
}

// Strips any Geometry-level `bbox` before passing polygonal geometries to
// `@turf/boolean-point-in-polygon` or `@turf/bbox`, preventing 6-element 3D,
// antimeridian, or stale bboxes from triggering false negatives in planar ops.
function withoutBBox<T extends Polygon | MultiPolygon>(geom: T): T {
  if (geom.bbox === undefined) return geom;
  return { type: geom.type, coordinates: geom.coordinates } as T;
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
    if (!compareCoords(coords[i], coords[0])) return true;
  }
  return false;
}

// Checks whether `pt` lies in the topological interior of `line` under the OGC
// mod-2 boundary rule (closed non-degenerate lines have empty boundary; open
// lines exclude their start and end vertices even when revisited or repeated).
function isPointInLineInterior(pt: Position, line: LineString): boolean {
  const coords = line.coordinates;
  if (pt.length < 2 || coords.length < 2) return false;
  if (
    !isLineClosed(line) &&
    (compareCoords(pt, coords[0]) ||
      compareCoords(pt, coords[coords.length - 1]))
  ) {
    return false;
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
  const polygonBbox = calcBbox(poly);
  return multiPolygon.coordinates.some((coords) =>
    isPolyInPoly({ type: "Polygon", coordinates: coords }, poly, polygonBbox)
  );
}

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
  const allRings = mp.coordinates.flat(1);
  let oneInterior = false;
  for (const lineCoords of multiLineString.coordinates) {
    if (lineCoords.length < 2) return false;
    const status = lineInPolygonalStatus(mp, allRings, mpBbox, {
      type: "LineString",
      coordinates: lineCoords,
    });
    if (status === "outside") return false;
    if (status === "interior") oneInterior = true;
  }
  return oneInterior;
}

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
  return multiPolygon2.coordinates.every((coords) =>
    isPolygonInMultiPolygon(multiPolygon1, {
      type: "Polygon",
      coordinates: coords,
    })
  );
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
  return multiPoint.coordinates.some((c) => compareCoords(c, pt.coordinates));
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
  return multiPoint2.coordinates.every((c2) =>
    multiPoint1.coordinates.some((c1) => compareCoords(c2, c1))
  );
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
    if (coord.length < 2 || !isPointOnLine(coord, lineString)) return false;
    if (!haveFoundInteriorPoint && isPointInLineInterior(coord, lineString)) {
      haveFoundInteriorPoint = true;
    }
  }
  return haveFoundInteriorPoint;
}

function isMultiPointInPoly(
  polygonal: Polygon | MultiPolygon,
  multiPoint: MultiPoint
): boolean {
  if (
    polygonal.coordinates.length === 0 ||
    multiPoint.coordinates.length === 0
  ) {
    return false;
  }
  const poly = withoutBBox(polygonal);
  let oneInside = false;
  for (const coord of multiPoint.coordinates) {
    if (!booleanPointInPolygon(coord, poly)) return false;
    if (!oneInside) {
      oneInside = booleanPointInPolygon(coord, poly, { ignoreBoundary: true });
    }
  }
  return oneInside;
}

function isLineOnLine(
  lineString1: LineString,
  lineString2: LineString
): boolean {
  const coords1 = lineString1.coordinates;
  const coords2 = lineString2.coordinates;
  if (coords1.length < 2 || coords2.length < 2) return false;
  if (!coords2.every((pt) => isPointOnLine(pt, lineString1))) return false;

  let hasNonZeroSegment = false;
  for (let i = 0; i < coords2.length - 1; i++) {
    const a = coords2[i];
    const b = coords2[i + 1];
    if (compareCoords(a, b)) continue;
    hasNonZeroSegment = true;
    if (!isSegmentCoveredByLine(a, b, coords1)) return false;
  }

  // Non-degenerate covered segments share 1D interior with lineString1;
  // zero-length lineString2 must lie strictly in lineString1's interior.
  return hasNonZeroSegment || isPointInLineInterior(coords2[0], lineString1);
}

function coordsScale(
  a: Position,
  b: Position,
  c: Position,
  d: Position
): number {
  return Math.max(
    Math.abs(a[0]),
    Math.abs(a[1]),
    Math.abs(b[0]),
    Math.abs(b[1]),
    Math.abs(c[0]),
    Math.abs(c[1]),
    Math.abs(d[0]),
    Math.abs(d[1])
  );
}

// Checks whether segment a->b is completely covered by the union of collinear
// segments of `lineCoords`, using 1D parametric interval merging on [0, 1].
function isSegmentCoveredByLine(
  a: Position,
  b: Position,
  lineCoords: Position[]
): boolean {
  const [ax, ay] = a;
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

    const crossTol =
      ULP_TOLERANCE *
      Math.min(coordsScale(a, b, c, d), Math.max(segLen, edgeLen)) *
      segLen;
    if (
      Math.abs((c[0] - ax) * dy - (c[1] - ay) * dx) > crossTol ||
      Math.abs((d[0] - ax) * dy - (d[1] - ay) * dx) > crossTol
    ) {
      continue;
    }

    const tc = ((c[0] - ax) * dx + (c[1] - ay) * dy) / lenSq;
    const td = ((d[0] - ax) * dx + (d[1] - ay) * dy) / lenSq;
    const lo = Math.max(0, Math.min(tc, td));
    const hi = Math.min(1, Math.max(tc, td));
    if (hi > lo) intervals.push([lo, hi]);
  }

  if (intervals.length === 0) return false;
  intervals.sort((u, v) => u[0] - v[0]);
  if (intervals[0][0] > ULP_TOLERANCE) return false;

  let covered = intervals[0][1];
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i][0] > covered + ULP_TOLERANCE) return false;
    if (intervals[i][1] > covered) covered = intervals[i][1];
  }
  return covered >= 1 - ULP_TOLERANCE;
}

// Splits segment a->b parametrically at every intersection with `rings` (and
// at endpoints of collinear ring edges), returning sorted parameters spanning
// [0, 1] in full double precision without coordinate truncation.
function splitEdgeParamsByRings(
  a: Position,
  b: Position,
  rings: Position[][]
): number[] {
  const [ax, ay] = a;
  const [bx, by] = b;
  const dx1 = bx - ax;
  const dy1 = by - ay;
  const segLenSq = dx1 * dx1 + dy1 * dy1;
  if (segLenSq === 0) return [0, 1];

  const segMinX = Math.min(ax, bx);
  const segMaxX = Math.max(ax, bx);
  const segMinY = Math.min(ay, by);
  const segMaxY = Math.max(ay, by);
  const params: number[] = [0, 1];

  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      const c = ring[i];
      const d = ring[i + 1];
      const [cx, cy] = c;
      const [dx, dy] = d;
      if (
        Math.max(cx, dx) < segMinX ||
        Math.min(cx, dx) > segMaxX ||
        Math.max(cy, dy) < segMinY ||
        Math.min(cy, dy) > segMaxY
      ) {
        continue;
      }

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
        const crossTol =
          ULP_TOLERANCE * coordsScale(a, b, c, d) * Math.sqrt(segLenSq);
        if (Math.abs(cross) <= crossTol) {
          const tc = ((cx - ax) * dx1 + (cy - ay) * dy1) / segLenSq;
          const td = ((dx - ax) * dx1 + (dy - ay) * dy1) / segLenSq;
          if (tc > ULP_TOLERANCE && tc < 1 - ULP_TOLERANCE) params.push(tc);
          if (td > ULP_TOLERANCE && td < 1 - ULP_TOLERANCE) params.push(td);
        }
      }
    }
  }

  if (params.length > 2) params.sort((p, q) => p - q);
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
    if (
      booleanPointInPolygon([a[0] + tm * dx, a[1] + tm * dy], polygonal, {
        ignoreBoundary: true,
      })
    ) {
      hasInterior = true;
      if (stopOn === "interior") return { hasInterior, hasOutside };
    } else {
      hasOutside = true;
      if (stopOn === "outside") return { hasInterior, hasOutside };
    }
  }

  return { hasInterior, hasOutside };
}

function isLineInPoly(polygon: Polygon, linestring: LineString): boolean {
  return lineInPolygonal(polygon, linestring) === "interior";
}

function lineInPolygonal(
  polygonal: Polygon | MultiPolygon,
  linestring: LineString
): "outside" | "boundary" | "interior" {
  if (polygonal.coordinates.length === 0 || linestring.coordinates.length < 2) {
    return "outside";
  }
  const geom = withoutBBox(polygonal);
  const rings =
    geom.type === "Polygon" ? geom.coordinates : geom.coordinates.flat(1);
  return lineInPolygonalStatus(geom, rings, calcBbox(geom), linestring);
}

function lineInPolygonalStatus(
  polygonal: Polygon | MultiPolygon,
  rings: Position[][],
  polyBbox: BBox,
  linestring: LineString
): "outside" | "boundary" | "interior" {
  if (!doBBoxOverlap(polyBbox, calcBbox(linestring, { recompute: true }))) {
    return "outside";
  }

  const coords = linestring.coordinates;
  if (!coords.every((pt) => booleanPointInPolygon(pt, polygonal))) {
    return "outside";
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
    if (hasOutside) return "outside";
    if (hasInterior) hasInteriorSegment = true;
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
  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) ys.push(ring[i][1]);
  }
  if (ys.length < 3) return null;
  ys.sort((a, b) => a - b);

  const gaps: { gap: number; ym: number }[] = [];
  for (let i = 0; i < ys.length - 1; i++) {
    const gap = ys[i + 1] - ys[i];
    if (gap > 0) gaps.push({ gap, ym: (ys[i] + ys[i + 1]) / 2 });
  }
  if (gaps.length === 0) return null;
  gaps.sort((a, b) => b.gap - a.gap);

  for (const { ym } of gaps) {
    const xs: number[] = [];
    for (const ring of rings) {
      for (let i = 0; i < ring.length - 1; i++) {
        const [x1, y1] = ring[i];
        const [x2, y2] = ring[i + 1];
        if ((y1 < ym && y2 > ym) || (y2 < ym && y1 > ym)) {
          xs.push(x1 + ((ym - y1) / (y2 - y1)) * (x2 - x1));
        }
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);

    let bestWidth = 0;
    let bestPoint: Position | null = null;
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const width = xs[i + 1] - xs[i];
      if (width <= bestWidth) continue;
      const xm = (xs[i] + xs[i + 1]) / 2;
      if (xm > xs[i] && xm < xs[i + 1]) {
        const candidate: Position = [xm, ym];
        if (booleanPointInPolygon(candidate, poly, { ignoreBoundary: true })) {
          bestWidth = width;
          bestPoint = candidate;
        }
      }
    }
    if (bestPoint !== null) return bestPoint;
  }
  return null;
}

// Checks whether any vertex or edge of `ring` enters the forbidden region
// ("outside" or strict "interior") of `target`.
function ringViolatesPolygonal(
  ring: Position[],
  target: Polygon,
  targetRings: Position[][],
  stopOn: "outside" | "interior"
): boolean {
  const forbidOutside = stopOn === "outside";
  for (const pt of ring) {
    const violated = forbidOutside
      ? !booleanPointInPolygon(pt, target)
      : booleanPointInPolygon(pt, target, { ignoreBoundary: true });
    if (violated) return true;
  }
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    if (compareCoords(a, b)) continue;
    const res = classifyEdgeInPolygonal(a, b, target, targetRings, stopOn);
    if (forbidOutside ? res.hasOutside : res.hasInterior) return true;
  }
  return false;
}

function isPolyInPoly(
  feature1: Feature<Polygon> | Polygon,
  feature2: Feature<Polygon> | Polygon,
  feature2Bbox?: BBox
): boolean {
  const raw1 = unwrapGeometry(feature1);
  const raw2 = unwrapGeometry(feature2);
  if (!raw1 || raw1.type !== "Polygon" || !raw2 || raw2.type !== "Polygon") {
    return false;
  }

  const poly1 = withoutBBox(raw1);
  const poly2 = withoutBBox(raw2);
  if (
    poly1.coordinates.length === 0 ||
    poly2.coordinates.length === 0 ||
    poly1.coordinates[0].length < 4 ||
    poly2.coordinates[0].length < 4
  ) {
    return false;
  }

  if (!doBBoxOverlap(calcBbox(poly1), feature2Bbox ?? calcBbox(poly2))) {
    return false;
  }

  const rings1 = poly1.coordinates;
  const rings2 = poly2.coordinates;

  // Step 1: Every point of boundary(poly2) must lie in poly1 (interior or boundary).
  for (const ring of rings2) {
    if (ringViolatesPolygonal(ring, poly1, rings1, "outside")) return false;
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
    if (ringViolatesPolygonal(holeRing, poly2, rings2, "interior")) {
      return false;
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
  const lenSq = dx * dx + dy * dy;
  const t =
    lenSq > 0
      ? Math.max(
          0,
          Math.min(
            1,
            ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lenSq
          )
        )
      : 0;
  const ox = point[0] - (start[0] + t * dx);
  const oy = point[1] - (start[1] + t * dy);
  return ox * ox + oy * oy;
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
  const subMinX = Math.min(p0[0], p1[0]);
  const subMaxX = Math.max(p0[0], p1[0]);
  const subMinY = Math.min(p0[1], p1[1]);
  const subMaxY = Math.max(p0[1], p1[1]);

  for (const ring of rings) {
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

      const scale = coordsScale(p0, p1, start, end);
      const tol = Math.max(
        4 * Number.EPSILON * scale,
        ULP_TOLERANCE * Math.min(scale, Math.max(edgeLen, ringLen))
      );
      if (
        subMinX < Math.min(start[0], end[0]) - tol ||
        subMaxX > Math.max(start[0], end[0]) + tol ||
        subMinY < Math.min(start[1], end[1]) - tol ||
        subMaxY > Math.max(start[1], end[1]) + tol
      ) {
        continue;
      }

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

function bbox2d(bbox: BBox): [number, number, number, number] | null {
  if (bbox.length === 4) return [bbox[0], bbox[1], bbox[2], bbox[3]];
  if (bbox.length === 6) return [bbox[0], bbox[1], bbox[3], bbox[4]];
  return null;
}

function doBBoxOverlap(bbox1: BBox, bbox2: BBox): boolean {
  const b1 = bbox2d(bbox1);
  const b2 = bbox2d(bbox2);
  if (!b1 || !b2) return true;
  if (!b1.every(Number.isFinite) || !b2.every(Number.isFinite)) return false;

  const [minX1, minY1, maxX1, maxY1] = b1;
  const [minX2, minY2, maxX2, maxY2] = b2;
  if (minY1 > minY2 || maxY1 < maxY2) return false;

  const wraps1 = minX1 > maxX1;
  const wraps2 = minX2 > maxX2;
  if (wraps1 === wraps2) {
    return minX1 <= minX2 && maxX1 >= maxX2;
  }
  if (wraps1) {
    // RFC 7946 §5.2: antimeridian-crossing bbox1 covers [minX1, 180] U [-180, maxX1]
    return (
      (minX2 >= minX1 && maxX2 <= 180) || (minX2 >= -180 && maxX2 <= maxX1)
    );
  }
  // Non-wrapping bbox1 only contains an antimeridian-crossing bbox2 if bbox1 spans [-180, 180]
  return minX1 <= -180 && maxX1 >= 180;
}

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
