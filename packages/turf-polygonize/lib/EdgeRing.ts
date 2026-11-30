import { Polygon, Feature, GeoJsonProperties, Point, Position } from "geojson";
import {
  coordinatesEqual,
  ringSignedArea,
  ringSignedAreaExactSign,
} from "./util.js";
import { multiPoint, polygon, point } from "@turf/helpers";
import { envelope } from "@turf/envelope";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import { Edge } from "./Edge.js";

type BBox2D = [number, number, number, number];

function bboxEqual(a: BBox2D, b: BBox2D): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

function bboxContains(outer: BBox2D, inner: BBox2D): boolean {
  return (
    outer[0] <= inner[0] &&
    outer[1] <= inner[1] &&
    outer[2] >= inner[2] &&
    outer[3] >= inner[3]
  );
}

function tryScanlineSlab(
  ring: Position[],
  outerPoly: Feature<Polygon, GeoJsonProperties>,
  lo: number,
  hi: number,
  swapXY: boolean
): Position | undefined {
  const mid = lo + (hi - lo) / 2;
  if (!(mid > lo && mid < hi)) return undefined;
  const axis = swapXY ? 0 : 1;
  const cross = swapXY ? 1 : 0;
  const xs: number[] = [];
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const aA = a[axis];
    const bA = b[axis];
    if ((aA < mid && bA > mid) || (bA < mid && aA > mid)) {
      const t = (mid - aA) / (bA - aA);
      xs.push(a[cross] + t * (b[cross] - a[cross]));
    }
  }
  if (xs.length < 2) return undefined;
  xs.sort((a, b) => a - b);

  let bestIdx = -1;
  let bestWidth = -1;
  for (let k = 0; k + 1 < xs.length; k += 2) {
    const w = xs[k + 1] - xs[k];
    if (w > bestWidth) {
      bestWidth = w;
      bestIdx = k;
    }
  }
  if (bestIdx >= 0 && bestWidth > 0) {
    const c = xs[bestIdx] + bestWidth / 2;
    const cand: Position = swapXY ? [mid, c] : [c, mid];
    if (
      booleanPointInPolygon(point(cand), outerPoly, { ignoreBoundary: true })
    ) {
      return cand;
    }
  }
  for (let k = 0; k + 1 < xs.length; k += 2) {
    if (k === bestIdx) continue;
    const w = xs[k + 1] - xs[k];
    if (w <= 0) continue;
    const c = xs[k] + w / 2;
    const cand: Position = swapXY ? [mid, c] : [c, mid];
    if (
      booleanPointInPolygon(point(cand), outerPoly, { ignoreBoundary: true })
    ) {
      return cand;
    }
  }
  return undefined;
}

function findScanlineInteriorPoint(
  ring: Position[],
  outerPoly: Feature<Polygon, GeoJsonProperties>,
  swapXY: boolean
): Position | undefined {
  const n = ring.length - 1;
  if (n < 3) return undefined;
  const axis = swapXY ? 0 : 1;
  const vals = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    vals[i] = ring[i][axis];
  }
  vals.sort((a, b) => a - b);

  const uniq: number[] = [vals[0]];
  for (let i = 1; i < n; i++) {
    if (vals[i] !== uniq[uniq.length - 1]) {
      uniq.push(vals[i]);
    }
  }
  if (uniq.length < 2) return undefined;

  let bestJ = 0;
  let bestSpan = -1;
  for (let j = 0; j < uniq.length - 1; j++) {
    const span = uniq[j + 1] - uniq[j];
    if (span > bestSpan) {
      bestSpan = span;
      bestJ = j;
    }
  }

  const first = tryScanlineSlab(
    ring,
    outerPoly,
    uniq[bestJ],
    uniq[bestJ + 1],
    swapXY
  );
  if (first) return first;

  const slabs: Array<{ lo: number; hi: number; span: number }> = [];
  for (let j = 0; j < uniq.length - 1; j++) {
    if (j === bestJ) continue;
    slabs.push({ lo: uniq[j], hi: uniq[j + 1], span: uniq[j + 1] - uniq[j] });
  }
  slabs.sort((a, b) => b.span - a.span);
  for (let j = 0; j < slabs.length; j++) {
    const pt = tryScanlineSlab(
      ring,
      outerPoly,
      slabs[j].lo,
      slabs[j].hi,
      swapXY
    );
    if (pt) return pt;
  }
  return undefined;
}

function findFallbackTestPoint(
  testEdgeRing: EdgeRing,
  shell: EdgeRing
): Position | undefined {
  // Prefer midpoint of longest edge of testEdgeRing
  let bestMid: Position | undefined;
  let bestLenSq = -1;
  for (let i = 0; i < testEdgeRing.length; i++) {
    const edge = testEdgeRing.get(i);
    const a = edge.from.coordinates;
    const b = edge.to.coordinates;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq > bestLenSq) {
      const mx = a[0] + dx / 2;
      const my = a[1] + dy / 2;
      if ((mx !== a[0] || my !== a[1]) && (mx !== b[0] || my !== b[1])) {
        bestLenSq = lenSq;
        bestMid = [mx, my];
      }
    }
  }
  if (bestMid) return bestMid;

  for (let i = 0; i < testEdgeRing.length; i++) {
    const pt = testEdgeRing.get(i).from.coordinates;
    if (!shell.some((edge) => coordinatesEqual(pt, edge.from.coordinates))) {
      return pt;
    }
  }
  return undefined;
}

/**
 * Ring of edges which form a polygon.
 *
 * The ring may be either an outer shell or a hole.
 *
 * This class is inspired in GEOS's geos::operation::polygonize::EdgeRing
 */
class EdgeRing {
  private edges: Edge[];
  private holes: EdgeRing[];
  private polygon?: Feature<Polygon, GeoJsonProperties>;
  private outerPolygon?: Feature<Polygon, GeoJsonProperties>;
  private envelope?: Feature<Polygon, GeoJsonProperties>;
  private bbox?: BBox2D;
  private cachedSignedArea?: number;
  private cachedSignedAreaSign?: -1 | 0 | 1;

  constructor() {
    this.edges = [];
    this.holes = [];
    this.polygon = undefined; //< Caches Polygon representation
    this.outerPolygon = undefined;
    this.envelope = undefined; //< Caches Envelope representation
    this.bbox = undefined;
    this.cachedSignedArea = undefined;
    this.cachedSignedAreaSign = undefined;
  }

  /**
   * Add an edge to the ring, inserting it in the last position.
   *
   * @memberof EdgeRing
   * @param {Edge} edge - Edge to be inserted
   */
  push(edge: Edge) {
    this.edges.push(edge);
    this.polygon = undefined;
    this.outerPolygon = undefined;
    this.envelope = undefined;
    this.bbox = undefined;
    this.cachedSignedArea = undefined;
    this.cachedSignedAreaSign = undefined;
  }

  // Attaches an interior hole EdgeRing to this shell EdgeRing.
  addHole(hole: EdgeRing) {
    this.holes.push(hole);
    this.polygon = undefined;
  }

  /**
   * Get Edge.
   *
   * @memberof EdgeRing
   * @param {number} i - Index
   * @returns {Edge} - Edge in the i position
   */
  get(i: number) {
    return this.edges[i];
  }

  /**
   * Getter of length property.
   *
   * @memberof EdgeRing
   * @returns {number} - Length of the edge ring.
   */
  get length() {
    return this.edges.length;
  }

  /**
   * Similar to Array.prototype.forEach for the list of Edges in the EdgeRing.
   *
   * @memberof EdgeRing
   * @param {Function} f - The same function to be passed to Array.prototype.forEach
   */
  forEach(f: (edge: Edge, index: number, array: Edge[]) => void) {
    this.edges.forEach(f);
  }

  /**
   * Similar to Array.prototype.map for the list of Edges in the EdgeRing.
   *
   * @memberof EdgeRing
   * @param {Function} f - The same function to be passed to Array.prototype.map
   * @returns {Array} - The mapped values in the function
   */
  map<T>(f: (edge: Edge, index: number, array: Edge[]) => T): T[] {
    return this.edges.map(f);
  }

  /**
   * Similar to Array.prototype.some for the list of Edges in the EdgeRing.
   *
   * @memberof EdgeRing
   * @param {Function} f - The same function to be passed to Array.prototype.some
   * @returns {boolean} - True if an Edge check the condition
   */
  some(f: (edge: Edge, index: number, array: Edge[]) => boolean) {
    return this.edges.some(f);
  }

  // Returns origin-shifted signed 2D area (>0 for CCW, <0 for CW).
  signedArea(): number {
    if (this.cachedSignedArea !== undefined) return this.cachedSignedArea;
    if (this.edges.length < 3) {
      return (this.cachedSignedArea = 0);
    }
    const coords = this.edges.map((edge) => edge.from.coordinates);
    return (this.cachedSignedArea = ringSignedArea(coords));
  }

  private getSignedAreaSign(): -1 | 0 | 1 {
    if (this.cachedSignedAreaSign !== undefined) {
      return this.cachedSignedAreaSign;
    }
    if (this.edges.length < 3) {
      return (this.cachedSignedAreaSign = 0);
    }
    const coords = this.edges.map((edge) => edge.from.coordinates);
    return (this.cachedSignedAreaSign = ringSignedAreaExactSign(coords));
  }

  private getRingCoordinates(): Position[] {
    const coordinates = this.edges.map((edge) => edge.from.coordinates.slice());
    coordinates.push(this.edges[0].from.coordinates.slice());
    return coordinates;
  }

  private getOuterPolygon(): Feature<Polygon, GeoJsonProperties> {
    if (this.outerPolygon) return this.outerPolygon;
    return (this.outerPolygon = polygon([this.getRingCoordinates()]));
  }

  private getBBox(): BBox2D {
    if (this.bbox) return this.bbox;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < this.edges.length; i++) {
      const c = this.edges[i].from.coordinates;
      if (c[0] < minX) minX = c[0];
      if (c[1] < minY) minY = c[1];
      if (c[0] > maxX) maxX = c[0];
      if (c[1] > maxY) maxY = c[1];
    }
    return (this.bbox = [minX, minY, maxX, maxY]);
  }

  private getInteriorPoint(): Position | undefined {
    if (this.edges.length < 3) return undefined;
    const outerPoly = this.getOuterPolygon();
    const ring = outerPoly.geometry.coordinates[0];
    return (
      findScanlineInteriorPoint(ring, outerPoly, false) ??
      findScanlineInteriorPoint(ring, outerPoly, true)
    );
  }

  /**
   * Check if the ring is valid in geomtry terms.
   *
   * A ring must have either 0 or 4 or more points. The first and the last must be
   * equal (in 2D)
   * geos::geom::LinearRing::validateConstruction
   *
   * @memberof EdgeRing
   * @returns {boolean} - Validity of the EdgeRing
   */
  isValid() {
    if (this.edges.length < 3) return false;
    if (this.edges[0].from !== this.edges[this.edges.length - 1].to) {
      return false;
    }
    for (let i = 0; i < this.edges.length - 1; i++) {
      if (this.edges[i].to !== this.edges[i + 1].from) {
        return false;
      }
    }
    return this.getSignedAreaSign() !== 0;
  }

  /**
   * Tests whether this ring is a hole.
   *
   * A ring is a hole if it is oriented counter-clockwise.
   * Similar implementation of geos::algorithm::CGAlgorithms::isCCW
   *
   * @memberof EdgeRing
   * @returns {boolean} - true: if it is a hole
   */
  isHole() {
    return this.getSignedAreaSign() > 0;
  }

  /**
   * Creates a MultiPoint representing the EdgeRing (discarts edges directions).
   *
   * @memberof EdgeRing
   * @returns {Feature<MultiPoint>} - Multipoint representation of the EdgeRing
   */
  toMultiPoint() {
    return multiPoint(this.edges.map((edge) => edge.from.coordinates.slice()));
  }

  /**
   * Creates a Polygon representing the EdgeRing.
   *
   * @memberof EdgeRing
   * @returns {Feature<Polygon>} - Polygon representation of the Edge Ring
   */
  toPolygon() {
    if (this.polygon) return this.polygon;
    const rings: Position[][] = [this.getRingCoordinates()];
    for (let i = 0; i < this.holes.length; i++) {
      rings.push(this.holes[i].getRingCoordinates());
    }
    return (this.polygon = polygon(rings));
  }

  /**
   * Calculates the envelope of the EdgeRing.
   *
   * @memberof EdgeRing
   * @returns {Feature<Polygon>} - envelope
   */
  getEnvelope() {
    if (this.envelope) return this.envelope;
    return (this.envelope = envelope(this.getOuterPolygon()));
  }

  /**
   * `geos::operation::polygonize::EdgeRing::findEdgeRingContaining`
   *
   * @param {EdgeRing} testEdgeRing - EdgeRing to look in the list
   * @param {EdgeRing[]} shellList - List of EdgeRing in which to search
   *
   * @returns {EdgeRing} - EdgeRing which contains the testEdgeRing
   */
  static findEdgeRingContaining(
    testEdgeRing: EdgeRing,
    shellList: EdgeRing[]
  ): EdgeRing | undefined {
    const testBBox = testEdgeRing.getBBox();
    const testAbsArea = Math.abs(testEdgeRing.signedArea());
    const interiorPt = testEdgeRing.getInteriorPoint();

    let minShell: EdgeRing | undefined;
    let minShellAbsArea = Infinity;

    for (let i = 0; i < shellList.length; i++) {
      const shell = shellList[i];
      if (shell === testEdgeRing) continue;
      if (
        testEdgeRing.edges.length > 0 &&
        testEdgeRing.edges[0].symetric?.ring === shell
      ) {
        continue;
      }

      const shellBBox = shell.getBBox();
      if (
        bboxEqual(shellBBox, testBBox) ||
        !bboxContains(shellBBox, testBBox)
      ) {
        continue;
      }

      const shellAbsArea = Math.abs(shell.signedArea());
      if (shellAbsArea <= testAbsArea) {
        continue;
      }
      if (minShell && shellAbsArea > minShellAbsArea) {
        continue;
      }

      const testPt = interiorPt ?? findFallbackTestPoint(testEdgeRing, shell);
      if (!testPt) continue;

      if (
        booleanPointInPolygon(point(testPt), shell.getOuterPolygon(), {
          ignoreBoundary: true,
        })
      ) {
        if (!minShell || shellAbsArea < minShellAbsArea) {
          minShell = shell;
          minShellAbsArea = shellAbsArea;
        } else if (shellAbsArea === minShellAbsArea) {
          const shellPt = shell.getInteriorPoint();
          if (
            shellPt &&
            booleanPointInPolygon(point(shellPt), minShell.getOuterPolygon(), {
              ignoreBoundary: true,
            })
          ) {
            minShell = shell;
            minShellAbsArea = shellAbsArea;
          }
        }
      }
    }

    return minShell;
  }

  /**
   * Checks if the point is inside the edgeRing
   *
   * @param {Feature<Point>} pt - Point to check if it is inside the edgeRing
   * @returns {boolean} - True if it is inside, False otherwise
   */
  inside(pt: Feature<Point>) {
    return booleanPointInPolygon(pt, this.toPolygon());
  }
}

export { EdgeRing };
export default EdgeRing;
