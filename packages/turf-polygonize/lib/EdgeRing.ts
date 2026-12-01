import { Polygon, Feature, GeoJsonProperties, Point, Position } from "geojson";
import {
  ExactDyadic,
  FloatArea2Estimate,
  classifyMidpointInRingExact,
  classifyPointInRingExact,
  compareExactDyadic,
  pointInRingExact,
  ringSignedArea,
  ringSignedArea2Exact,
  ringSignedArea2Float,
} from "./util.js";
import { multiPoint, polygon } from "@turf/helpers";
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

function safeMidpoint(a: number, b: number): number {
  const diff = b - a;
  return Number.isFinite(diff) ? a + diff * 0.5 : a * 0.5 + b * 0.5;
}

function compareSpans(
  loA: number,
  hiA: number,
  loB: number,
  hiB: number
): number {
  const dA = hiA - loA;
  const dB = hiB - loB;
  if (dA !== dB) {
    return dA > dB ? 1 : -1;
  }
  if (!Number.isFinite(dA)) {
    const hA = hiA * 0.5 - loA * 0.5;
    const hB = hiB * 0.5 - loB * 0.5;
    return hA > hB ? 1 : hA < hB ? -1 : 0;
  }
  return 0;
}

function tryScanlineSlab(
  ring: Position[],
  lo: number,
  hi: number,
  swapXY: boolean
): Position | undefined {
  const mid = safeMidpoint(lo, hi);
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
      const denom = bA - aA;
      const t =
        Number.isFinite(denom) && denom !== 0
          ? (mid - aA) / denom
          : (mid * 0.5 - aA * 0.5) / (bA * 0.5 - aA * 0.5);
      const aC = a[cross];
      const bC = b[cross];
      const dC = bC - aC;
      const x = Number.isFinite(dC) ? aC + t * dC : (1 - t) * aC + t * bC;
      if (Number.isFinite(x)) {
        xs.push(x);
      }
    }
  }
  if (xs.length < 2) return undefined;
  xs.sort((a, b) => a - b);

  let bestIdx = -1;
  for (let k = 0; k + 1 < xs.length; k += 2) {
    if (xs[k + 1] <= xs[k]) continue;
    if (
      bestIdx < 0 ||
      compareSpans(xs[k], xs[k + 1], xs[bestIdx], xs[bestIdx + 1]) > 0
    ) {
      bestIdx = k;
    }
  }
  if (bestIdx >= 0) {
    const c = safeMidpoint(xs[bestIdx], xs[bestIdx + 1]);
    const cand: Position = swapXY ? [mid, c] : [c, mid];
    if (pointInRingExact(cand, ring, true)) {
      return cand;
    }
  }
  for (let k = 0; k + 1 < xs.length; k += 2) {
    if (k === bestIdx || xs[k + 1] <= xs[k]) continue;
    const c = safeMidpoint(xs[k], xs[k + 1]);
    const cand: Position = swapXY ? [mid, c] : [c, mid];
    if (pointInRingExact(cand, ring, true)) {
      return cand;
    }
  }
  return undefined;
}

function findScanlineInteriorPoint(
  ring: Position[],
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
  for (let j = 1; j < uniq.length - 1; j++) {
    if (compareSpans(uniq[j], uniq[j + 1], uniq[bestJ], uniq[bestJ + 1]) > 0) {
      bestJ = j;
    }
  }

  const first = tryScanlineSlab(ring, uniq[bestJ], uniq[bestJ + 1], swapXY);
  if (first) return first;

  const slabs: Array<{ lo: number; hi: number }> = [];
  for (let j = 0; j < uniq.length - 1; j++) {
    if (j === bestJ) continue;
    slabs.push({ lo: uniq[j], hi: uniq[j + 1] });
  }
  slabs.sort((a, b) => compareSpans(b.lo, b.hi, a.lo, a.hi));
  for (let j = 0; j < slabs.length; j++) {
    const pt = tryScanlineSlab(ring, slabs[j].lo, slabs[j].hi, swapXY);
    if (pt) return pt;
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
  private ringView?: Position[];
  private cachedSignedArea?: number;
  private cachedArea2Est?: FloatArea2Estimate;
  private cachedExactSignedArea2?: ExactDyadic;
  private cachedSignedAreaSign?: -1 | 0 | 1;
  private cachedInteriorPoint?: Position | null;

  constructor() {
    this.edges = [];
    this.holes = [];
    this.polygon = undefined; //< Caches Polygon representation
    this.outerPolygon = undefined;
    this.envelope = undefined; //< Caches Envelope representation
    this.bbox = undefined;
    this.ringView = undefined;
    this.cachedSignedArea = undefined;
    this.cachedArea2Est = undefined;
    this.cachedExactSignedArea2 = undefined;
    this.cachedSignedAreaSign = undefined;
    this.cachedInteriorPoint = undefined;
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
    this.ringView = undefined;
    this.cachedSignedArea = undefined;
    this.cachedArea2Est = undefined;
    this.cachedExactSignedArea2 = undefined;
    this.cachedSignedAreaSign = undefined;
    this.cachedInteriorPoint = undefined;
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

  private getArea2Estimate(): FloatArea2Estimate {
    if (this.cachedArea2Est !== undefined) return this.cachedArea2Est;
    if (this.edges.length < 3) {
      return (this.cachedArea2Est = {
        signedArea2: 0,
        errBound: 0,
        reliable: true,
      });
    }
    const coords = this.edges.map((edge) => edge.from.coordinates);
    return (this.cachedArea2Est = ringSignedArea2Float(coords));
  }

  private getExactSignedArea2(): ExactDyadic {
    if (this.cachedExactSignedArea2 !== undefined) {
      return this.cachedExactSignedArea2;
    }
    if (this.edges.length < 3) {
      return (this.cachedExactSignedArea2 = { num: 0n, exp: 0 });
    }
    const coords = this.edges.map((edge) => edge.from.coordinates);
    return (this.cachedExactSignedArea2 = ringSignedArea2Exact(coords));
  }

  private getExactAbsArea2(): ExactDyadic {
    const exact = this.getExactSignedArea2();
    return exact.num < 0n ? { num: -exact.num, exp: exact.exp } : exact;
  }

  private getSignedAreaSign(): -1 | 0 | 1 {
    if (this.cachedSignedAreaSign !== undefined) {
      return this.cachedSignedAreaSign;
    }
    if (this.edges.length < 3) {
      return (this.cachedSignedAreaSign = 0);
    }
    const est = this.getArea2Estimate();
    if (est.reliable && Math.abs(est.signedArea2) > est.errBound) {
      return (this.cachedSignedAreaSign = est.signedArea2 > 0 ? 1 : -1);
    }
    const exact = this.getExactSignedArea2();
    return (this.cachedSignedAreaSign =
      exact.num > 0n ? 1 : exact.num < 0n ? -1 : 0);
  }

  private static compareAbsArea(a: EdgeRing, b: EdgeRing): -1 | 0 | 1 {
    const estA = a.getArea2Estimate();
    const estB = b.getArea2Estimate();
    if (estA.reliable && estB.reliable) {
      const absA = Math.abs(estA.signedArea2);
      const absB = Math.abs(estB.signedArea2);
      const margin = 2 * (estA.errBound + estB.errBound);
      if (absA - absB > margin) return 1;
      if (absB - absA > margin) return -1;
    }
    return compareExactDyadic(a.getExactAbsArea2(), b.getExactAbsArea2());
  }

  private getRingView(): Position[] {
    if (this.ringView) return this.ringView;
    if (this.edges.length === 0) return (this.ringView = []);
    const coords = new Array<Position>(this.edges.length + 1);
    for (let i = 0; i < this.edges.length; i++) {
      coords[i] = this.edges[i].from.coordinates;
    }
    coords[this.edges.length] = this.edges[0].from.coordinates;
    return (this.ringView = coords);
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
    if (this.cachedInteriorPoint !== undefined) {
      return this.cachedInteriorPoint ?? undefined;
    }
    if (this.edges.length < 3) {
      this.cachedInteriorPoint = null;
      return undefined;
    }
    const ring = this.getRingView();
    const pt =
      findScanlineInteriorPoint(ring, false) ??
      findScanlineInteriorPoint(ring, true);
    this.cachedInteriorPoint = pt ?? null;
    return pt;
  }

  private static isRingContainedInShell(
    testEdgeRing: EdgeRing,
    testInteriorPt: Position | undefined,
    shell: EdgeRing
  ): boolean {
    const shellRing = shell.getRingView();
    if (testInteriorPt) {
      return classifyPointInRingExact(testInteriorPt, shellRing) > 0;
    }

    // Fallback when scanline found no float64 interior point (e.g. thin sliver):
    // First classify actual vertices of testEdgeRing against shell.
    for (let i = 0; i < testEdgeRing.edges.length; i++) {
      const cls = classifyPointInRingExact(
        testEdgeRing.edges[i].from.coordinates,
        shellRing
      );
      if (cls !== 0) {
        return cls > 0;
      }
    }

    // All vertices lie on shell's boundary (e.g. inscribed thin hole):
    // Classify exact dyadic edge midpoints of testEdgeRing against shell.
    for (let i = 0; i < testEdgeRing.edges.length; i++) {
      const edge = testEdgeRing.edges[i];
      const cls = classifyMidpointInRingExact(
        edge.from.coordinates,
        edge.to.coordinates,
        shellRing
      );
      if (cls !== 0) {
        return cls > 0;
      }
    }

    return false;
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
    const interiorPt = testEdgeRing.getInteriorPoint();

    let minShell: EdgeRing | undefined;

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

      if (EdgeRing.compareAbsArea(shell, testEdgeRing) <= 0) {
        continue;
      }
      const cmpMin = minShell ? EdgeRing.compareAbsArea(shell, minShell) : -1;
      if (cmpMin > 0) {
        continue;
      }

      if (EdgeRing.isRingContainedInShell(testEdgeRing, interiorPt, shell)) {
        if (!minShell || cmpMin < 0) {
          minShell = shell;
        } else {
          const shellPt = shell.getInteriorPoint();
          if (EdgeRing.isRingContainedInShell(shell, shellPt, minShell)) {
            minShell = shell;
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
