import { geojsonPolygonSelfIntersections as isects } from "./geojson-polygon-self-intersections.js";
import { featureCollection, polygon } from "@turf/helpers";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import rbush from "rbush";
import { Feature, FeatureCollection, Polygon, Position } from "geojson";

type SimplePolygonProps = {
  index?: number;
  parent: number;
  winding: number;
  netWinding: number | undefined;
};

type EdgeBox = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  edge: number;
};

type RingEdgeBox = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  ring: number;
  edge: number;
};

type SplitPoint = {
  param: number;
  coord: Position;
};

type PlanarSplit = {
  param: number;
  coord: Position;
  otherEdge: number;
};

type PlanarEdge = {
  start: Position;
  end: Position;
  splits: PlanarSplit[];
};

type DcelFace = {
  outer: Position[];
  outerArea: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  compId: number;
  holes: Position[][];
};

type DcelHoleRing = {
  ring: Position[];
  absArea: number;
  compId: number;
};

const f64Buf = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);

/**
 * Takes a complex (i.e. self-intersecting) geojson polygon, and breaks it down into its composite simple, non-self-intersecting one-ring polygons.
 *
 * @module simplepolygon
 * @param {Feature} feature Input polygon. This polygon may be unconform the {@link https://en.wikipedia.org/wiki/Simple_Features|Simple Features standard} in the sense that it's inner and outer rings may cross-intersect or self-intersect, that the outer ring must not contain the optional inner rings and that the winding number must not be positive for the outer and negative for the inner rings.
 * @return {FeatureCollection} Feature collection containing the simple, non-self-intersecting one-ring polygon features that the complex polygon is composed of. These simple polygons have properties such as their parent polygon, winding number and net winding number.
 *
 * @example
 * var poly = {
 *   "type": "Feature",
 *   "geometry": {
 *     "type": "Polygon",
 *     "coordinates": [[[0,0],[2,0],[0,2],[2,2],[0,0]]]
 *   }
 * };
 *
 * var result = simplepolygon(poly);
 *
 * // =result
 * // which will be a featureCollection of two polygons, one with coordinates [[[0,0],[2,0],[1,1],[0,0]]], parent -1, winding 1 and net winding 1, and one with coordinates [[[1,1],[0,2],[2,2],[1,1]]], parent -1, winding -1 and net winding -1
 */
export function simplepolygon(
  feature: Feature<Polygon>
): FeatureCollection<Polygon> {
  // Check input
  if (!feature || typeof feature !== "object" || feature.type !== "Feature")
    throw new Error("The input must a geojson object of type Feature");
  if (!feature.geometry || typeof feature.geometry !== "object")
    throw new Error(
      "The input must a geojson object with a non-empty geometry"
    );
  if (feature.geometry.type !== "Polygon")
    throw new Error("The input must be a geojson Polygon");
  if (!Array.isArray(feature.geometry.coordinates))
    throw new Error("The input polygon must have an array of coordinates");

  // Validate, clone, strip consecutive duplicates, and close rings without mutating caller input
  const clonedRings = normalizeAndCloneRings(feature.geometry.coordinates);

  // Split intra-ring T-junctions and pinched repeated vertices into simple-vertex rings
  const workingRings: Position[][] = [];
  let hadRingDecomp = false;
  for (let i = 0; i < clonedRings.length; i++) {
    const splitRing = splitIntraRingTJunctions(clonedRings[i]);
    const cycles = decomposePinchedRing(splitRing);
    if (cycles.length !== 1 || cycles[0] !== clonedRings[i]) {
      hadRingDecomp = true;
    }
    for (let c = 0; c < cycles.length; c++) {
      workingRings.push(cycles[c]);
    }
  }

  const numRings = workingRings.length;
  if (numRings === 0) {
    return featureCollection([]);
  }

  // If decomposing a pinched/slit ring produced nested sub-cycles (e.g. a single-ring
  // pinched CW hole or 0-width slit to a hole), route directly to general planar DCEL
  // extraction so interior holes are carved rather than promoted to solid polygons.
  if (hadRingDecomp && numRings > 1 && hasNestedWorkingRings(workingRings)) {
    return planarArrangeFallback(workingRings, clonedRings);
  }

  const workingFeature: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: workingRings,
    },
  };

  // Compute self-intersections
  const selfIsectsData = isects(
    workingFeature,
    function filterFn(
      isect,
      ring0,
      edge0,
      start0,
      end0,
      frac0,
      ring1,
      edge1,
      start1,
      end1,
      frac1,
      unique
    ) {
      return [
        isect,
        ring0,
        edge0,
        start0,
        end0,
        frac0,
        ring1,
        edge1,
        start1,
        end1,
        frac1,
        unique,
      ] as const;
    }
  );
  const numSelfIsect = selfIsectsData.length;

  // If no self-intersections are found, verify decomposed rings did not lose a
  // near-endpoint crossing or contact, and verify multi-ring inputs do not have
  // cross-ring collinear wall overlaps or straddling T-junction/vertex contacts.
  if (numSelfIsect === 0) {
    if (
      (hadRingDecomp &&
        hasMissedCrossingOrContact(workingRings, new Map<string, unknown>())) ||
      (numRings > 1 && hasCrossRingCollinearOrStraddlingContact(workingRings))
    ) {
      return planarArrangeFallback(workingRings, clonedRings);
    }
    const outputFeatureArray = [];
    for (let i = 0; i < numRings; i++) {
      outputFeatureArray.push(
        polygon<SimplePolygonProps>([workingRings[i]], {
          parent: -1,
          winding: windingOfRing(workingRings[i]),
          netWinding: undefined,
        })
      );
    }
    const output = featureCollection(outputFeatureArray);
    determineParents(output);
    setNetWinding(output);

    return output;
  }

  // Count total ring vertices and record each ring's starting index in isectList
  const ringStartIdx: number[] = [];
  let numvertices = 0;
  for (let i = 0; i < numRings; i++) {
    ringStartIdx.push(numvertices);
    numvertices += workingRings[i].length - 1;
  }

  // When a multi-ring polygon has crossings and contains a nested interior ring
  // or combines intra-ring self-crossings with cross-ring crossings, route
  // deterministically to general planar DCEL extraction rather than relying on
  // float64 isects() drift to trigger fallback.
  if (
    numRings > 1 &&
    hasContainedRingNeedingDcel(workingRings, selfIsectsData)
  ) {
    return planarArrangeFallback(workingRings, clonedRings);
  }

  // Check whether all crossings form a clean pairwise 2-edge graph.
  // Otherwise (triple/multi-way crossings, vertex crossings, 1-ULP unpaired crossings,
  // or cross-ring T-junctions combined with crossings), use general planar DCEL extraction.
  const pairwiseMap = buildPairwiseCrossingMap(
    workingRings,
    selfIsectsData,
    numvertices
  );
  if (pairwiseMap === null) {
    return planarArrangeFallback(workingRings, clonedRings);
  }

  // Build pseudo-vertex list and intersection list using direct isect indices (no coordinate collision)
  const pseudoVtxListByRingAndEdge: PseudoVtx[][][] = [];
  const isectList: Isect[] = [];
  for (let i = 0; i < numRings; i++) {
    pseudoVtxListByRingAndEdge.push([]);
    const ringLen = workingRings[i].length - 1;
    const baseIdx = ringStartIdx[i];
    for (let j = 0; j < ringLen; j++) {
      const nextV = modulo(j + 1, ringLen);
      pseudoVtxListByRingAndEdge[i].push([
        new PseudoVtx(
          workingRings[i][nextV],
          1,
          [i, j],
          [i, nextV],
          baseIdx + nextV,
          undefined
        ),
      ]);
      isectList.push(
        new Isect(
          workingRings[i][j],
          [i, modulo(j - 1, ringLen)],
          [i, j],
          undefined,
          undefined,
          false,
          true
        )
      );
    }
  }

  const addedPairs = new Set<string>();
  for (let i = 0; i < numSelfIsect; i++) {
    const row = selfIsectsData[i];
    const r0 = row[1];
    const e0 = row[2];
    const r1 = row[6];
    const e1 = row[7];
    const pairKey = canonicalEdgePairKey(r0, e0, r1, e1);
    const pairInfo = pairwiseMap.get(pairKey)!;
    pseudoVtxListByRingAndEdge[r0][e0].push(
      new PseudoVtx(
        pairInfo.coord,
        row[5],
        [r0, e0],
        [r1, e1],
        pairInfo.isectIdx,
        undefined
      )
    );
    if (!addedPairs.has(pairKey)) {
      addedPairs.add(pairKey);
      isectList.push(
        new Isect(
          pairInfo.coord,
          [r0, e0],
          [r1, e1],
          undefined,
          undefined,
          true,
          true
        )
      );
    }
  }

  // Sort edge arrays of pseudoVtxListByRingAndEdge by the fractional distance 'param'
  for (let i = 0; i < pseudoVtxListByRingAndEdge.length; i++) {
    for (let j = 0; j < pseudoVtxListByRingAndEdge[i].length; j++) {
      pseudoVtxListByRingAndEdge[i][j].sort(function (a, b) {
        return a.param - b.param;
      });
    }
  }

  // Link each pseudo-vertex to the next intersection along its incoming edge in O(1)
  for (let i = 0; i < pseudoVtxListByRingAndEdge.length; i++) {
    const ringLen = workingRings[i].length - 1;
    for (let j = 0; j < pseudoVtxListByRingAndEdge[i].length; j++) {
      const edgePvs = pseudoVtxListByRingAndEdge[i][j];
      for (let k = 0; k < edgePvs.length; k++) {
        const nextPv =
          k === edgePvs.length - 1
            ? pseudoVtxListByRingAndEdge[i][modulo(j + 1, ringLen)][0]
            : edgePvs[k + 1];
        edgePvs[k].nxtIsectAlongEdgeIn = nextPv.isectIdx;
      }
    }
  }

  // Port next-intersection links from pseudo-vertices to isectList using direct isectIdx
  for (let i = 0; i < pseudoVtxListByRingAndEdge.length; i++) {
    for (let j = 0; j < pseudoVtxListByRingAndEdge[i].length; j++) {
      const edgePvs = pseudoVtxListByRingAndEdge[i][j];
      for (let k = 0; k < edgePvs.length; k++) {
        const pv = edgePvs[k];
        const l = pv.isectIdx;
        if (l < numvertices) {
          isectList[l].nxtIsectAlongRingAndEdge2 = pv.nxtIsectAlongEdgeIn;
        } else if (equalPair(isectList[l].ringAndEdge1, pv.ringAndEdgeIn)) {
          isectList[l].nxtIsectAlongRingAndEdge1 = pv.nxtIsectAlongEdgeIn;
        } else {
          isectList[l].nxtIsectAlongRingAndEdge2 = pv.nxtIsectAlongEdgeIn;
        }
      }
    }
  }

  // Prepare walk queue with the left-most ring-vertex of each input ring
  const queue: { isect: number; parent: number; winding: number }[] = [];
  let vtxIdx = 0;
  for (let j = 0; j < numRings; j++) {
    let leftIsect = vtxIdx;
    for (let k = 0; k < workingRings[j].length - 1; k++) {
      if (isectList[vtxIdx].coord[0] < isectList[leftIsect].coord[0]) {
        leftIsect = vtxIdx;
      }
      vtxIdx++;
    }
    const isectAfterLeftIsect = isectList[leftIsect].nxtIsectAlongRingAndEdge2!;
    let isectBeforeLeftIsect = 0;
    for (let k = 0; k < isectList.length; k++) {
      if (
        isectList[k].nxtIsectAlongRingAndEdge1 === leftIsect ||
        isectList[k].nxtIsectAlongRingAndEdge2 === leftIsect
      ) {
        isectBeforeLeftIsect = k;
        break;
      }
    }
    const prevCoord = isectList[isectBeforeLeftIsect].coord;
    const leftCoord = isectList[leftIsect].coord;
    const afterCoord = isectList[isectAfterLeftIsect].coord;
    const crossLeft = orient2dSign(
      leftCoord[0],
      leftCoord[1],
      afterCoord[0],
      afterCoord[1],
      prevCoord[0],
      prevCoord[1]
    );
    const windingAtIsect =
      crossLeft !== 0 ? crossLeft : afterCoord[1] < leftCoord[1] ? 1 : -1;

    queue.push({ isect: leftIsect, parent: -1, winding: windingAtIsect });
  }

  // Sort descending by numeric (x, y) so left-most is last and popped first
  queue.sort(function (a, b) {
    const ca = isectList[a.isect].coord;
    const cb = isectList[b.isect].coord;
    if (ca[0] !== cb[0]) return cb[0] - ca[0];
    return cb[1] - ca[1];
  });

  // Walk intersections to build output rings
  const outputFeatureArray: Feature<Polygon, SimplePolygonProps>[] = [];
  const maxWalkSteps = isectList.length * 4 + 4;

  while (queue.length > 0) {
    const popped = queue.pop()!;
    const startIsect = popped.isect;
    const currentOutputRingParent = popped.parent;
    const currentOutputRingWinding = popped.winding;
    const currentOutputRing = outputFeatureArray.length;
    const currentOutputRingCoords: Position[] = [
      clonePos(isectList[startIsect].coord),
    ];

    let currentIsect = startIsect;
    let walkingRingAndEdge: [number, number];
    let nxtIsect: number;
    if (isectList[startIsect].ringAndEdge1Walkable) {
      walkingRingAndEdge = isectList[startIsect].ringAndEdge1;
      nxtIsect = isectList[startIsect].nxtIsectAlongRingAndEdge1!;
    } else {
      walkingRingAndEdge = isectList[startIsect].ringAndEdge2;
      nxtIsect = isectList[startIsect].nxtIsectAlongRingAndEdge2!;
    }

    let steps = 0;
    const visitedInRing = new Set<number>();
    const visitedCoordKeys = new Set<string>();
    visitedInRing.add(startIsect);
    const startCoord = isectList[startIsect].coord;
    visitedCoordKeys.add(coordKey2D(startCoord[0], startCoord[1]));
    while (nxtIsect !== startIsect && steps < maxWalkSteps) {
      const nxtCoord = isectList[nxtIsect].coord;
      const nxtCoordKey = coordKey2D(nxtCoord[0], nxtCoord[1]);
      if (visitedInRing.has(nxtIsect) || visitedCoordKeys.has(nxtCoordKey)) {
        return planarArrangeFallback(workingRings, clonedRings);
      }
      visitedInRing.add(nxtIsect);
      visitedCoordKeys.add(nxtCoordKey);
      steps++;
      currentOutputRingCoords.push(clonePos(nxtCoord));

      let nxtIsectInQueue: number | undefined = undefined;
      for (let i = 0; i < queue.length; i++) {
        if (queue[i].isect === nxtIsect) {
          nxtIsectInQueue = i;
          break;
        }
      }
      if (nxtIsectInQueue !== undefined) {
        queue.splice(nxtIsectInQueue, 1);
      }

      if (equalPair(walkingRingAndEdge, isectList[nxtIsect].ringAndEdge1)) {
        walkingRingAndEdge = isectList[nxtIsect].ringAndEdge2;
        isectList[nxtIsect].ringAndEdge2Walkable = false;
        if (isectList[nxtIsect].ringAndEdge1Walkable) {
          const convex = isConvex(
            [
              isectList[currentIsect].coord,
              isectList[nxtIsect].coord,
              isectList[isectList[nxtIsect].nxtIsectAlongRingAndEdge2!].coord,
            ],
            currentOutputRingWinding === 1
          );
          queue.push({
            isect: nxtIsect,
            parent: convex ? currentOutputRingParent : currentOutputRing,
            winding: convex
              ? -currentOutputRingWinding
              : currentOutputRingWinding,
          });
        }
        currentIsect = nxtIsect;
        nxtIsect = isectList[nxtIsect].nxtIsectAlongRingAndEdge2!;
      } else {
        walkingRingAndEdge = isectList[nxtIsect].ringAndEdge1;
        isectList[nxtIsect].ringAndEdge1Walkable = false;
        if (isectList[nxtIsect].ringAndEdge2Walkable) {
          const convex = isConvex(
            [
              isectList[currentIsect].coord,
              isectList[nxtIsect].coord,
              isectList[isectList[nxtIsect].nxtIsectAlongRingAndEdge1!].coord,
            ],
            currentOutputRingWinding === 1
          );
          queue.push({
            isect: nxtIsect,
            parent: convex ? currentOutputRingParent : currentOutputRing,
            winding: convex
              ? -currentOutputRingWinding
              : currentOutputRingWinding,
          });
        }
        currentIsect = nxtIsect;
        nxtIsect = isectList[nxtIsect].nxtIsectAlongRingAndEdge1!;
      }
    }

    if (nxtIsect !== startIsect) {
      return planarArrangeFallback(workingRings, clonedRings);
    }
    currentOutputRingCoords.push(clonePos(isectList[nxtIsect].coord));
    outputFeatureArray.push(
      polygon<SimplePolygonProps>([currentOutputRingCoords], {
        index: currentOutputRing,
        parent: currentOutputRingParent,
        winding: currentOutputRingWinding,
        netWinding: undefined,
      })
    );
  }

  const output = featureCollection(outputFeatureArray);
  determineParents(output);
  setNetWinding(output);

  return output;
}

function determineParents(
  output: FeatureCollection<Polygon, SimplePolygonProps>
): void {
  const featuresWithoutParent: number[] = [];
  for (let i = 0; i < output.features.length; i++) {
    if (output.features[i].properties.parent === -1) {
      featuresWithoutParent.push(i);
    }
  }
  if (featuresWithoutParent.length > 1) {
    const featureAreas: number[] = new Array(output.features.length);
    for (let j = 0; j < output.features.length; j++) {
      featureAreas[j] = Math.abs(
        signedAreaOfRing(output.features[j].geometry.coordinates[0])
      );
    }
    for (let i = 0; i < featuresWithoutParent.length; i++) {
      const childIdx = featuresWithoutParent[i];
      const childPt = interiorPointOfRing(
        output.features[childIdx].geometry.coordinates[0]
      );
      const childArea = featureAreas[childIdx];
      let parent = -1;
      let parentArea = Infinity;
      for (let j = 0; j < output.features.length; j++) {
        if (childIdx === j) continue;
        if (
          booleanPointInPolygon(childPt, output.features[j], {
            ignoreBoundary: true,
          })
        ) {
          const candArea = featureAreas[j];
          if (
            (candArea > childArea ||
              (candArea === childArea && j < childIdx)) &&
            candArea < parentArea
          ) {
            parentArea = candArea;
            parent = j;
          }
        }
      }
      output.features[childIdx].properties.parent = parent;
    }
  }
}

function setNetWinding(
  output: FeatureCollection<Polygon, SimplePolygonProps>
): void {
  for (let i = 0; i < output.features.length; i++) {
    if (output.features[i].properties.parent === -1) {
      const netWinding = output.features[i].properties.winding;
      output.features[i].properties.netWinding = netWinding;
      setNetWindingOfChildren(output, i, netWinding);
    }
  }
}

function setNetWindingOfChildren(
  output: FeatureCollection<Polygon, SimplePolygonProps>,
  parent: number,
  parentNetWinding: number
): void {
  for (let i = 0; i < output.features.length; i++) {
    if (output.features[i].properties.parent === parent) {
      const netWinding =
        parentNetWinding + output.features[i].properties.winding;
      output.features[i].properties.netWinding = netWinding;
      setNetWindingOfChildren(output, i, netWinding);
    }
  }
}

class PseudoVtx {
  coord: Position;
  param: number;
  ringAndEdgeIn: [number, number];
  ringAndEdgeOut: [number, number];
  isectIdx: number;
  nxtIsectAlongEdgeIn: number | undefined;

  constructor(
    coord: Position,
    param: number,
    ringAndEdgeIn: [number, number],
    ringAndEdgeOut: [number, number],
    isectIdx: number,
    nxtIsectAlongEdgeIn?: number
  ) {
    this.coord = coord;
    this.param = param;
    this.ringAndEdgeIn = ringAndEdgeIn;
    this.ringAndEdgeOut = ringAndEdgeOut;
    this.isectIdx = isectIdx;
    this.nxtIsectAlongEdgeIn = nxtIsectAlongEdgeIn;
  }
}

class Isect {
  coord: Position;
  ringAndEdge1: [number, number];
  ringAndEdge2: [number, number];
  nxtIsectAlongRingAndEdge1?: number;
  nxtIsectAlongRingAndEdge2?: number;
  ringAndEdge1Walkable: boolean;
  ringAndEdge2Walkable: boolean;

  constructor(
    coord: Position,
    ringAndEdge1: [number, number],
    ringAndEdge2: [number, number],
    nxtIsectAlongRingAndEdge1: number | undefined,
    nxtIsectAlongRingAndEdge2: number | undefined,
    ringAndEdge1Walkable: boolean,
    ringAndEdge2Walkable: boolean
  ) {
    this.coord = coord;
    this.ringAndEdge1 = ringAndEdge1;
    this.ringAndEdge2 = ringAndEdge2;
    this.nxtIsectAlongRingAndEdge1 = nxtIsectAlongRingAndEdge1;
    this.nxtIsectAlongRingAndEdge2 = nxtIsectAlongRingAndEdge2;
    this.ringAndEdge1Walkable = ringAndEdge1Walkable;
    this.ringAndEdge2Walkable = ringAndEdge2Walkable;
  }
}

function clonePos(pos: Position): Position {
  return pos.length === 2 ? [pos[0], pos[1]] : pos.slice();
}

function coordKey2D(x: number, y: number): string {
  const nx = x === 0 ? 0 : x;
  const ny = y === 0 ? 0 : y;
  return `${nx},${ny}`;
}

function sameXY(a: Position, b: Position): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function equalPair(a: [number, number], b: [number, number]): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function canonicalEdgePairKey(
  r0: number,
  e0: number,
  r1: number,
  e1: number
): string {
  if (r0 < r1 || (r0 === r1 && e0 < e1)) {
    return `${r0}:${e0}|${r1}:${e1}`;
  }
  return `${r1}:${e1}|${r0}:${e0}`;
}

function normalizeAndCloneRings(rawRings: Position[][]): Position[][] {
  const clonedRings: Position[][] = [];
  for (let i = 0; i < rawRings.length; i++) {
    const rawRing = rawRings[i];
    if (!Array.isArray(rawRing) || rawRing.length === 0) {
      throw new Error("Each LinearRing of a Polygon must be a non-empty array");
    }
    const cleaned: Position[] = [];
    for (let j = 0; j < rawRing.length; j++) {
      const pos = rawRing[j];
      if (!Array.isArray(pos) || pos.length < 2) {
        throw new Error(
          "Coordinates must contain arrays of at least two finite numbers"
        );
      }
      for (let k = 0; k < pos.length; k++) {
        if (typeof pos[k] !== "number" || !Number.isFinite(pos[k])) {
          throw new Error(
            "Coordinates must contain arrays of at least two finite numbers"
          );
        }
      }
      const px = pos[0] === 0 ? 0 : pos[0];
      const py = pos[1] === 0 ? 0 : pos[1];
      if (
        cleaned.length === 0 ||
        px !== cleaned[cleaned.length - 1][0] ||
        py !== cleaned[cleaned.length - 1][1]
      ) {
        const copy = pos.length === 2 ? [px, py] : pos.slice();
        copy[0] = px;
        copy[1] = py;
        cleaned.push(copy);
      }
    }
    // Close ring in 2D XY (handles 3D closing Z-mismatch without pushing a duplicate XY)
    if (
      cleaned.length > 1 &&
      cleaned[0][0] === cleaned[cleaned.length - 1][0] &&
      cleaned[0][1] === cleaned[cleaned.length - 1][1]
    ) {
      cleaned[cleaned.length - 1] = clonePos(cleaned[0]);
    } else {
      cleaned.push(clonePos(cleaned[0]));
    }
    if (cleaned.length < 4) {
      throw new Error(
        "Each LinearRing of a Polygon must have at least 3 distinct positions"
      );
    }
    clonedRings.push(cleaned);
  }
  return clonedRings;
}

function floatToMantissaExp(x: number): [bigint, number] {
  if (x === 0) return [BigInt(0), 0];
  f64View.setFloat64(0, x, false);
  const bits = f64View.getBigUint64(0, false);
  const sign = bits >> BigInt(63) ? BigInt(-1) : BigInt(1);
  const expBits = Number((bits >> BigInt(52)) & BigInt(0x7ff));
  const frac = bits & BigInt("0xfffffffffffff");
  if (expBits === 0) {
    return [sign * frac, -1074];
  }
  return [sign * (BigInt("0x10000000000000") + frac), expBits - 1075];
}

function exactSub(a: number, b: number): [bigint, number] {
  const [ma, ea] = floatToMantissaExp(a);
  const [mb, eb] = floatToMantissaExp(b);
  const zero = BigInt(0);
  if (ma === zero) return [-mb, eb];
  if (mb === zero) return [ma, ea];
  if (ea >= eb) {
    return [(ma << BigInt(ea - eb)) - mb, eb];
  }
  return [ma - (mb << BigInt(eb - ea)), ea];
}

function orient2dExact(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number
): [bigint, number] {
  const [m1, e1] = exactSub(ax, px);
  const [m2, e2] = exactSub(by, py);
  const [m3, e3] = exactSub(ay, py);
  const [m4, e4] = exactSub(bx, px);
  const lhsM = m1 * m2;
  const rhsM = m3 * m4;
  const zero = BigInt(0);
  if (lhsM === zero) return [-rhsM, e3 + e4];
  if (rhsM === zero) return [lhsM, e1 + e2];
  const lhsE = e1 + e2;
  const rhsE = e3 + e4;
  if (lhsE >= rhsE) {
    return [(lhsM << BigInt(lhsE - rhsE)) - rhsM, rhsE];
  }
  return [lhsM - (rhsM << BigInt(rhsE - lhsE)), lhsE];
}

function orient2dSign(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number
): -1 | 0 | 1 {
  const adx = ax - px;
  const ady = ay - py;
  const bdx = bx - px;
  const bdy = by - py;
  const left = adx * bdy;
  const right = ady * bdx;
  const det = left - right;
  const detSum = Math.abs(left) + Math.abs(right);
  if (
    Number.isFinite(detSum) &&
    detSum > 1e-290 &&
    Math.abs(det) > 4 * Number.EPSILON * detSum
  ) {
    return det > 0 ? 1 : -1;
  }
  const [m] = orient2dExact(ax, ay, bx, by, px, py);
  const zero = BigInt(0);
  return m > zero ? 1 : m < zero ? -1 : 0;
}

function orient2dIsZero(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number
): boolean {
  return orient2dSign(ax, ay, bx, by, px, py) === 0;
}

function exactUnitRatio(
  mA: bigint,
  eA: number,
  mB: bigint,
  eB: number
): number {
  const zero = BigInt(0);
  const aM = mA < zero ? -mA : mA;
  const bM = mB < zero ? -mB : mB;
  if (aM === zero) return 0;
  if (bM === zero) return 1;
  let num: bigint;
  let den: bigint;
  if (eA >= eB) {
    num = aM << BigInt(eA - eB);
    den = num + bM;
  } else {
    num = aM;
    den = aM + (bM << BigInt(eB - eA));
  }
  const numBits = num.toString(2).length;
  const denBits = den.toString(2).length;
  const shift = 60 + (denBits - numBits);
  if (shift > 1134) return 0;
  const q = Number((num << BigInt(shift)) / den);
  const res =
    shift <= 1022
      ? q * Math.pow(2, -shift)
      : q * Math.pow(2, -512) * Math.pow(2, -(shift - 512));
  return res < 0 ? 0 : res > 1 ? 1 : res;
}

function isPointStrictlyOnSegment(
  p: Position,
  a: Position,
  b: Position
): boolean {
  const px = p[0];
  const py = p[1];
  const ax = a[0];
  const ay = a[1];
  const bx = b[0];
  const by = b[1];
  if (
    px < (ax < bx ? ax : bx) ||
    px > (ax > bx ? ax : bx) ||
    py < (ay < by ? ay : by) ||
    py > (ay > by ? ay : by)
  ) {
    return false;
  }
  if ((px === ax && py === ay) || (px === bx && py === by)) {
    return false;
  }
  return orient2dIsZero(ax, ay, bx, by, px, py);
}

function segmentParam(p: Position, a: Position, b: Position): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx === 0 ? 0 : (p[0] - a[0]) / dx;
  }
  return dy === 0 ? 0 : (p[1] - a[1]) / dy;
}

function splitIntraRingTJunctions(ring: Position[]): Position[] {
  const m = ring.length - 1;
  if (m < 3) return ring;

  const splitsByEdge = new Map<number, SplitPoint[]>();

  if (m <= 16) {
    for (let v = 0; v < m; v++) {
      const p = ring[v];
      const prevEdge = v === 0 ? m - 1 : v - 1;
      for (let e = 0; e < m; e++) {
        if (e === v || e === prevEdge) continue;
        if (isPointStrictlyOnSegment(p, ring[e], ring[e + 1])) {
          let list = splitsByEdge.get(e);
          if (!list) {
            list = [];
            splitsByEdge.set(e, list);
          }
          list.push({
            param: segmentParam(p, ring[e], ring[e + 1]),
            coord: clonePos(p),
          });
        }
      }
    }
  } else {
    const items: EdgeBox[] = new Array(m);
    for (let e = 0; e < m; e++) {
      const a = ring[e];
      const b = ring[e + 1];
      items[e] = {
        minX: a[0] < b[0] ? a[0] : b[0],
        minY: a[1] < b[1] ? a[1] : b[1],
        maxX: a[0] > b[0] ? a[0] : b[0],
        maxY: a[1] > b[1] ? a[1] : b[1],
        edge: e,
      };
    }
    const tree = new rbush<EdgeBox>();
    tree.load(items);

    for (let v = 0; v < m; v++) {
      const p = ring[v];
      const prevEdge = v === 0 ? m - 1 : v - 1;
      const hits = tree.search({
        minX: p[0],
        minY: p[1],
        maxX: p[0],
        maxY: p[1],
      });
      for (let h = 0; h < hits.length; h++) {
        const e = hits[h].edge;
        if (e === v || e === prevEdge) continue;
        if (isPointStrictlyOnSegment(p, ring[e], ring[e + 1])) {
          let list = splitsByEdge.get(e);
          if (!list) {
            list = [];
            splitsByEdge.set(e, list);
          }
          list.push({
            param: segmentParam(p, ring[e], ring[e + 1]),
            coord: clonePos(p),
          });
        }
      }
    }
  }

  if (splitsByEdge.size === 0) return ring;

  const result: Position[] = [];
  for (let e = 0; e < m; e++) {
    result.push(ring[e]);
    const splits = splitsByEdge.get(e);
    if (splits) {
      splits.sort(function (a, b) {
        return a.param - b.param;
      });
      for (let s = 0; s < splits.length; s++) {
        const sc = splits[s].coord;
        const last = result[result.length - 1];
        if (!sameXY(sc, last) && !sameXY(sc, ring[e + 1])) {
          result.push(sc);
        }
      }
    }
  }
  result.push(clonePos(result[0]));
  return result;
}

function decomposePinchedRing(ring: Position[]): Position[][] {
  const m = ring.length - 1;
  if (m < 3) return [];

  const seen = new Map<string, number>();
  const stack: Position[] = [];
  const stackKeys: string[] = [];
  const cycles: Position[][] = [];
  let hadRepeat = false;

  for (let i = 0; i < m; i++) {
    const pos = ring[i];
    const key = coordKey2D(pos[0], pos[1]);
    const prevIdx = seen.get(key);
    if (prevIdx !== undefined) {
      hadRepeat = true;
      const cycleLen = stack.length - prevIdx;
      if (cycleLen >= 3) {
        const sub: Position[] = new Array(cycleLen + 1);
        for (let k = 0; k < cycleLen; k++) {
          sub[k] = clonePos(stack[prevIdx + k]);
        }
        sub[cycleLen] = clonePos(sub[0]);
        cycles.push(sub);
      }
      for (let k = prevIdx + 1; k < stack.length; k++) {
        seen.delete(stackKeys[k]);
      }
      stack.length = prevIdx + 1;
      stackKeys.length = prevIdx + 1;
    } else {
      seen.set(key, stack.length);
      stack.push(pos);
      stackKeys.push(key);
    }
  }

  if (!hadRepeat) {
    return [ring];
  }

  if (stack.length >= 3) {
    const sub: Position[] = new Array(stack.length + 1);
    for (let k = 0; k < stack.length; k++) {
      sub[k] = clonePos(stack[k]);
    }
    sub[stack.length] = clonePos(sub[0]);
    cycles.push(sub);
  }
  return cycles;
}

function isPointOnRingBoundary(
  px: number,
  py: number,
  ring: Position[]
): boolean {
  for (let i = 0; i < ring.length - 1; i++) {
    const ax = ring[i][0];
    const ay = ring[i][1];
    const bx = ring[i + 1][0];
    const by = ring[i + 1][1];
    if ((px === ax && py === ay) || (px === bx && py === by)) {
      return true;
    }
    if (
      px >= (ax < bx ? ax : bx) &&
      px <= (ax > bx ? ax : bx) &&
      py >= (ay < by ? ay : by) &&
      py <= (ay > by ? ay : by) &&
      orient2dIsZero(ax, ay, bx, by, px, py)
    ) {
      return true;
    }
  }
  return false;
}

function hasPositiveCollinearOverlap(
  a0: Position,
  a1: Position,
  b0: Position,
  b1: Position
): boolean {
  if (a0[0] !== a1[0]) {
    const aMin = a0[0] < a1[0] ? a0[0] : a1[0];
    const aMax = a0[0] > a1[0] ? a0[0] : a1[0];
    const bMin = b0[0] < b1[0] ? b0[0] : b1[0];
    const bMax = b0[0] > b1[0] ? b0[0] : b1[0];
    return (aMax < bMax ? aMax : bMax) > (aMin > bMin ? aMin : bMin);
  }
  const aMin = a0[1] < a1[1] ? a0[1] : a1[1];
  const aMax = a0[1] > a1[1] ? a0[1] : a1[1];
  const bMin = b0[1] < b1[1] ? b0[1] : b1[1];
  const bMax = b0[1] > b1[1] ? b0[1] : b1[1];
  return (aMax < bMax ? aMax : bMax) > (aMin > bMin ? aMin : bMin);
}

function ringStraddlesRing(ringA: Position[], ringB: Position[]): boolean {
  let hasInside = false;
  let hasOutside = false;
  const checkPt = (px: number, py: number): boolean => {
    if (isPointOnRingBoundary(px, py, ringB)) return false;
    if (pointWindingNumber(px, py, ringB) !== 0) {
      hasInside = true;
    } else {
      hasOutside = true;
    }
    return hasInside && hasOutside;
  };
  const m = ringA.length - 1;
  for (let i = 0; i < m; i++) {
    const p = ringA[i];
    if (checkPt(p[0], p[1])) return true;
    const q = ringA[i + 1];
    const mx = safeMidpoint(p[0], q[0]);
    const my = safeMidpoint(p[1], q[1]);
    if (isPointOnRingBoundary(mx, my, ringB)) {
      if (checkPt(safeMidpoint(p[0], mx), safeMidpoint(p[1], my))) return true;
      if (checkPt(safeMidpoint(mx, q[0]), safeMidpoint(my, q[1]))) return true;
    } else if (checkPt(mx, my)) {
      return true;
    }
  }
  return false;
}

function canonicalRingPairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function hasContainedRingNeedingDcel(
  rings: Position[][],
  selfIsectsData: ReadonlyArray<
    readonly [
      number[],
      number,
      number,
      Position,
      Position,
      number,
      number,
      number,
      Position,
      Position,
      number,
      boolean,
    ]
  >
): boolean {
  const n = rings.length;
  if (n < 2) return false;

  const crossRingPairs = new Set<string>();
  const ringSelfCrosses = new Uint8Array(n);
  let hasSelfCrossingRing = false;
  for (let i = 0; i < selfIsectsData.length; i++) {
    const r0 = selfIsectsData[i][1];
    const r1 = selfIsectsData[i][6];
    if (r0 === r1) {
      ringSelfCrosses[r0] = 1;
      hasSelfCrossingRing = true;
    } else {
      crossRingPairs.add(canonicalRingPairKey(r0, r1));
    }
  }

  // Self-intersecting ring combined with cross-ring crossings (e.g. figure-8
  // outer with a waist-straddling hole) must always use planar DCEL extraction.
  if (hasSelfCrossingRing && crossRingPairs.size > 0) {
    return true;
  }

  // Track which ring pairs share at least one vertex coordinate
  const coordToRings = new Map<string, number[]>();
  const sharedVertPairs = new Set<string>();
  for (let r = 0; r < n; r++) {
    const ring = rings[r];
    for (let j = 0; j < ring.length - 1; j++) {
      const key = coordKey2D(ring[j][0], ring[j][1]);
      const list = coordToRings.get(key);
      if (!list) {
        coordToRings.set(key, [r]);
      } else if (list[list.length - 1] !== r) {
        for (let k = 0; k < list.length; k++) {
          sharedVertPairs.add(canonicalRingPairKey(list[k], r));
        }
        list.push(r);
      }
    }
  }

  const boxes = new Array<{
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    idx: number;
  }>(n);
  for (let i = 0; i < n; i++) {
    const bb = ringBBox(rings[i]);
    boxes[i] = {
      minX: bb.minX,
      minY: bb.minY,
      maxX: bb.maxX,
      maxY: bb.maxY,
      idx: i,
    };
  }
  const tree =
    n > 8
      ? new rbush<{
          minX: number;
          minY: number;
          maxX: number;
          maxY: number;
          idx: number;
        }>()
      : null;
  if (tree !== null) {
    tree.load(boxes);
  }

  for (let a = 0; a < n; a++) {
    const ringA = rings[a];
    const pt = findInteriorPointOfSingleRing(ringA);
    const probePts: Position[] = [];
    const wnAtPt = pt !== null ? pointWindingNumber(pt[0], pt[1], ringA) : 0;
    if (pt !== null) {
      probePts.push(pt);
    } else {
      for (let v = 0; v < ringA.length - 1; v++) {
        probePts.push(ringA[v]);
      }
    }
    for (let pIdx = 0; pIdx < probePts.length; pIdx++) {
      const p = probePts[pIdx];
      const candidates =
        tree !== null
          ? tree.search({
              minX: p[0],
              minY: p[1],
              maxX: p[0],
              maxY: p[1],
            })
          : boxes;
      for (let c = 0; c < candidates.length; c++) {
        const cand = candidates[c];
        const b = cand.idx;
        if (b === a) continue;
        if (
          p[0] < cand.minX ||
          p[0] > cand.maxX ||
          p[1] < cand.minY ||
          p[1] > cand.maxY
        ) {
          continue;
        }
        const pairKey = canonicalRingPairKey(a, b);
        if (crossRingPairs.has(pairKey)) continue;
        if (isPointOnRingBoundary(p[0], p[1], rings[b])) continue;
        const wnB = pointWindingNumber(p[0], p[1], rings[b]);
        if (wnB === 0) continue;

        if (!sharedVertPairs.has(pairKey)) {
          return true;
        }
        if (
          ringSelfCrosses[a] ||
          ringStraddlesRing(ringA, rings[b]) ||
          (wnAtPt !== 0 && wnAtPt * wnB > 0)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function hasNestedWorkingRings(rings: Position[][]): boolean {
  const n = rings.length;
  if (n < 2) return false;
  const boxes = new Array<{
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    idx: number;
  }>(n);
  for (let i = 0; i < n; i++) {
    const bb = ringBBox(rings[i]);
    boxes[i] = {
      minX: bb.minX,
      minY: bb.minY,
      maxX: bb.maxX,
      maxY: bb.maxY,
      idx: i,
    };
  }
  const tree =
    n > 8
      ? new rbush<{
          minX: number;
          minY: number;
          maxX: number;
          maxY: number;
          idx: number;
        }>()
      : null;
  if (tree !== null) {
    tree.load(boxes);
  }

  for (let a = 0; a < n; a++) {
    const ringA = rings[a];
    const pt = findInteriorPointOfSingleRing(ringA);
    const probePts: Position[] = [];
    if (pt !== null) {
      probePts.push(pt);
    } else {
      for (let v = 0; v < ringA.length - 1; v++) {
        probePts.push(ringA[v]);
      }
    }
    for (let pIdx = 0; pIdx < probePts.length; pIdx++) {
      const p = probePts[pIdx];
      const candidates =
        tree !== null
          ? tree.search({
              minX: p[0],
              minY: p[1],
              maxX: p[0],
              maxY: p[1],
            })
          : boxes;
      for (let c = 0; c < candidates.length; c++) {
        const cand = candidates[c];
        const b = cand.idx;
        if (b === a) continue;
        if (
          p[0] < cand.minX ||
          p[0] > cand.maxX ||
          p[1] < cand.minY ||
          p[1] > cand.maxY
        ) {
          continue;
        }
        if (
          !isPointOnRingBoundary(p[0], p[1], rings[b]) &&
          pointWindingNumber(p[0], p[1], rings[b]) !== 0
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function hasCrossRingCollinearOrStraddlingContact(
  rings: Position[][]
): boolean {
  const items: RingEdgeBox[] = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let e = 0; e < ring.length - 1; e++) {
      const a = ring[e];
      const b = ring[e + 1];
      items.push({
        minX: a[0] < b[0] ? a[0] : b[0],
        minY: a[1] < b[1] ? a[1] : b[1],
        maxX: a[0] > b[0] ? a[0] : b[0],
        maxY: a[1] > b[1] ? a[1] : b[1],
        ring: r,
        edge: e,
      });
    }
  }
  const tree = new rbush<RingEdgeBox>();
  tree.load(items);
  const checkedStraddlePairs = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const itA = items[i];
    const rA = itA.ring;
    const eA = itA.edge;
    const a0 = rings[rA][eA];
    const a1 = rings[rA][eA + 1];
    const hits = tree.search(itA);
    for (let h = 0; h < hits.length; h++) {
      const itB = hits[h];
      const rB = itB.ring;
      if (rB <= rA) continue;
      const eB = itB.edge;
      const b0 = rings[rB][eB];
      const b1 = rings[rB][eB + 1];

      if (
        orient2dIsZero(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1]) &&
        orient2dIsZero(a0[0], a0[1], a1[0], a1[1], b1[0], b1[1]) &&
        hasPositiveCollinearOverlap(a0, a1, b0, b1)
      ) {
        return true;
      }

      const touches =
        sameXY(a0, b0) ||
        sameXY(a0, b1) ||
        sameXY(a1, b0) ||
        sameXY(a1, b1) ||
        isPointStrictlyOnSegment(b0, a0, a1) ||
        isPointStrictlyOnSegment(b1, a0, a1) ||
        isPointStrictlyOnSegment(a0, b0, b1) ||
        isPointStrictlyOnSegment(a1, b0, b1);

      if (touches) {
        const pairKey = `${rA}:${rB}`;
        if (!checkedStraddlePairs.has(pairKey)) {
          checkedStraddlePairs.add(pairKey);
          if (
            ringStraddlesRing(rings[rA], rings[rB]) ||
            ringStraddlesRing(rings[rB], rings[rA])
          ) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function computeExactCrossingParams(
  a0: Position,
  a1: Position,
  b0: Position,
  b1: Position
): [number, number] | null {
  if (sameXY(a0, b0) || sameXY(a0, b1) || sameXY(a1, b0) || sameXY(a1, b1)) {
    return null;
  }
  const o1 = orient2dSign(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1]);
  const o2 = orient2dSign(a0[0], a0[1], a1[0], a1[1], b1[0], b1[1]);
  if (o1 * o2 >= 0) return null;
  const o3 = orient2dSign(b0[0], b0[1], b1[0], b1[1], a0[0], a0[1]);
  const o4 = orient2dSign(b0[0], b0[1], b1[0], b1[1], a1[0], a1[1]);
  if (o3 * o4 >= 0) return null;

  const dxA = a1[0] - a0[0];
  const dyA = a1[1] - a0[1];
  const dxB = b1[0] - b0[0];
  const dyB = b1[1] - b0[1];
  const rx = b0[0] - a0[0];
  const ry = b0[1] - a0[1];
  const p1 = dxA * dyB;
  const p2 = dyA * dxB;
  const det = p1 - p2;
  const detSum = Math.abs(p1) + Math.abs(p2);
  const numT1 = rx * dyB;
  const numT2 = ry * dxB;
  const numT = numT1 - numT2;
  const numTSum = Math.abs(numT1) + Math.abs(numT2);
  const numU1 = rx * dyA;
  const numU2 = ry * dxA;
  const numU = numU1 - numU2;
  const numUSum = Math.abs(numU1) + Math.abs(numU2);

  let t = NaN;
  let u = NaN;
  if (
    Number.isFinite(detSum) &&
    Number.isFinite(numTSum) &&
    Number.isFinite(numUSum) &&
    detSum > 1e-290 &&
    Math.abs(det) > 1e-3 * detSum &&
    numTSum <= 1e4 * Math.abs(det) &&
    numUSum <= 1e4 * Math.abs(det) &&
    Math.abs(numT) > 1e-3 * numTSum &&
    Math.abs(numU) > 1e-3 * numUSum
  ) {
    t = numT / det;
    u = numU / det;
  }
  if (
    !Number.isFinite(t) ||
    !Number.isFinite(u) ||
    t <= 0 ||
    t >= 1 ||
    u <= 0 ||
    u >= 1
  ) {
    const [mA0, eA0] = orient2dExact(b0[0], b0[1], b1[0], b1[1], a0[0], a0[1]);
    const [mA1, eA1] = orient2dExact(b0[0], b0[1], b1[0], b1[1], a1[0], a1[1]);
    t = exactUnitRatio(mA0, eA0, mA1, eA1);
    const [mB0, eB0] = orient2dExact(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1]);
    const [mB1, eB1] = orient2dExact(a0[0], a0[1], a1[0], a1[1], b1[0], b1[1]);
    u = exactUnitRatio(mB0, eB0, mB1, eB1);
  }
  return [t, u];
}

function hasMissedCrossingOrContact(
  rings: Position[][],
  pairMap: ReadonlyMap<string, unknown>
): boolean {
  const items: RingEdgeBox[] = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let e = 0; e < ring.length - 1; e++) {
      const a = ring[e];
      const b = ring[e + 1];
      items.push({
        minX: a[0] < b[0] ? a[0] : b[0],
        minY: a[1] < b[1] ? a[1] : b[1],
        maxX: a[0] > b[0] ? a[0] : b[0],
        maxY: a[1] > b[1] ? a[1] : b[1],
        ring: r,
        edge: e,
      });
    }
  }
  const tree = new rbush<RingEdgeBox>();
  tree.load(items);

  for (let i = 0; i < items.length; i++) {
    const itA = items[i];
    const rA = itA.ring;
    const eA = itA.edge;
    const a0 = rings[rA][eA];
    const a1 = rings[rA][eA + 1];
    const hits = tree.search(itA);
    for (let h = 0; h < hits.length; h++) {
      const itB = hits[h];
      const rB = itB.ring;
      const eB = itB.edge;
      if (rB < rA || (rB === rA && eB <= eA)) continue;

      const b0 = rings[rB][eB];
      const b1 = rings[rB][eB + 1];

      const s00 = sameXY(a0, b0);
      const s01 = sameXY(a0, b1);
      const s10 = sameXY(a1, b0);
      const s11 = sameXY(a1, b1);

      if ((s00 && s11) || (s01 && s10)) {
        return true;
      }

      if (
        (!s00 && !s10 && isPointStrictlyOnSegment(b0, a0, a1)) ||
        (!s01 && !s11 && isPointStrictlyOnSegment(b1, a0, a1)) ||
        (!s00 && !s01 && isPointStrictlyOnSegment(a0, b0, b1)) ||
        (!s10 && !s11 && isPointStrictlyOnSegment(a1, b0, b1))
      ) {
        return true;
      }

      if (s00 || s01 || s10 || s11) {
        continue;
      }

      const o1 = orient2dSign(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1]);
      const o2 = orient2dSign(a0[0], a0[1], a1[0], a1[1], b1[0], b1[1]);
      if (o1 * o2 < 0) {
        const o3 = orient2dSign(b0[0], b0[1], b1[0], b1[1], a0[0], a0[1]);
        const o4 = orient2dSign(b0[0], b0[1], b1[0], b1[1], a1[0], a1[1]);
        if (o3 * o4 < 0) {
          if (!pairMap.has(canonicalEdgePairKey(rA, eA, rB, eB))) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function ufFind(parent: Int32Array, x: number): number {
  let root = x;
  while (parent[root] !== root) {
    root = parent[root];
  }
  let cur = x;
  while (parent[cur] !== root) {
    const next = parent[cur];
    parent[cur] = root;
    cur = next;
  }
  return root;
}

function buildPairwiseCrossingMap(
  workingRings: Position[][],
  selfIsectsData: ReadonlyArray<
    readonly [
      number[],
      number,
      number,
      Position,
      Position,
      number,
      number,
      number,
      Position,
      Position,
      number,
      boolean,
    ]
  >,
  numvertices: number
): Map<string, { isectIdx: number; coord: Position }> | null {
  const coordToRings = new Map<string, number[]>();
  let hasSharedVertex = false;
  for (let i = 0; i < workingRings.length; i++) {
    const ring = workingRings[i];
    for (let j = 0; j < ring.length - 1; j++) {
      const key = coordKey2D(ring[j][0], ring[j][1]);
      const ringsAtCoord = coordToRings.get(key);
      if (!ringsAtCoord) {
        coordToRings.set(key, [i]);
      } else if (ringsAtCoord[ringsAtCoord.length - 1] !== i) {
        ringsAtCoord.push(i);
        hasSharedVertex = true;
      }
    }
  }

  const numRings = workingRings.length;
  const ufParent =
    hasSharedVertex && numRings > 1 ? new Int32Array(numRings) : null;
  if (ufParent !== null) {
    for (let i = 0; i < numRings; i++) {
      ufParent[i] = i;
    }
  }

  const pairMap = new Map<
    string,
    {
      isectIdx: number;
      coord: Position;
      count: number;
      dirs: Set<string>;
      firstR: number;
      firstE: number;
      tFirst: number;
      tSecond: number;
    }
  >();
  const coordToPair = new Map<string, string>();
  const edgeParams = new Map<string, number[]>();

  for (let i = 0; i < selfIsectsData.length; i++) {
    const row = selfIsectsData[i];
    const ix = row[0][0] === 0 ? 0 : row[0][0];
    const iy = row[0][1] === 0 ? 0 : row[0][1];
    if (!Number.isFinite(ix) || !Number.isFinite(iy)) return null;

    const cKey = coordKey2D(ix, iy);
    if (coordToRings.has(cKey)) return null;

    const r0 = row[1];
    const e0 = row[2];
    const frac0 = row[5];
    const r1 = row[6];
    const e1 = row[7];
    if (ufParent !== null && r0 !== r1) {
      const ra = ufFind(ufParent, r0);
      const rb = ufFind(ufParent, r1);
      if (ra !== rb) {
        ufParent[ra] = rb;
      }
    }
    const pairKey = canonicalEdgePairKey(r0, e0, r1, e1);
    const dirKey = `${r0}:${e0}->${r1}:${e1}`;

    const prevPairForCoord = coordToPair.get(cKey);
    if (prevPairForCoord !== undefined && prevPairForCoord !== pairKey) {
      return null;
    }
    coordToPair.set(cKey, pairKey);

    let tEdge: number;
    const existing = pairMap.get(pairKey);
    if (!existing) {
      const a0 = workingRings[r0][e0];
      const a1 = workingRings[r0][e0 + 1];
      const b0 = workingRings[r1][e1];
      const b1 = workingRings[r1][e1 + 1];
      const params = computeExactCrossingParams(a0, a1, b0, b1);
      if (params === null) return null;

      const t = params[0];
      const u = params[1];
      if (!(t >= 1e-9 && t <= 1 - 1e-9 && u >= 1e-9 && u <= 1 - 1e-9)) {
        return null;
      }

      const dxA = a1[0] - a0[0];
      const dyA = a1[1] - a0[1];
      const dxB = b1[0] - b0[0];
      const dyB = b1[1] - b0[1];
      const ax = Number.isFinite(dxA)
        ? a0[0] + t * dxA
        : (1 - t) * a0[0] + t * a1[0];
      const ay = Number.isFinite(dyA)
        ? a0[1] + t * dyA
        : (1 - t) * a0[1] + t * a1[1];
      const bx = Number.isFinite(dxB)
        ? b0[0] + u * dxB
        : (1 - u) * b0[0] + u * b1[0];
      const by = Number.isFinite(dyB)
        ? b0[1] + u * dyB
        : (1 - u) * b0[1] + u * b1[1];
      const lenA = Math.hypot(dxA, dyA);
      const lenB = Math.hypot(dxB, dyB);
      const minLen = lenA < lenB ? lenA : lenB;
      const driftA = Math.hypot(ix - ax, iy - ay);
      const driftB = Math.hypot(ix - bx, iy - by);
      if (
        !Number.isFinite(minLen) ||
        minLen <= 0 ||
        !(driftA <= 1e-12 * minLen) ||
        !(driftB <= 1e-12 * minLen)
      ) {
        return null;
      }

      tEdge = t;
      const dirs = new Set<string>();
      dirs.add(dirKey);
      pairMap.set(pairKey, {
        isectIdx: numvertices + pairMap.size,
        coord: [ix, iy],
        count: 1,
        dirs,
        firstR: r0,
        firstE: e0,
        tFirst: t,
        tSecond: u,
      });
    } else {
      if (existing.coord[0] !== ix || existing.coord[1] !== iy) return null;
      if (existing.dirs.has(dirKey)) return null;
      existing.dirs.add(dirKey);
      existing.count++;
      tEdge =
        r0 === existing.firstR && e0 === existing.firstE
          ? existing.tFirst
          : existing.tSecond;
    }

    if (!(Math.abs(frac0 - tEdge) <= 1e-12)) return null;

    const eKey = `${r0}:${e0}`;
    let pList = edgeParams.get(eKey);
    if (!pList) {
      pList = [];
      edgeParams.set(eKey, pList);
    }
    for (let p = 0; p < pList.length; p++) {
      if (Math.abs(pList[p] - tEdge) < 1e-9) return null;
    }
    pList.push(tEdge);
  }

  if (ufParent !== null) {
    for (const ringsAtCoord of coordToRings.values()) {
      if (ringsAtCoord.length < 2) continue;
      if (ringsAtCoord.length === 2) {
        if (
          ufFind(ufParent, ringsAtCoord[0]) ===
          ufFind(ufParent, ringsAtCoord[1])
        ) {
          return null;
        }
      } else {
        const seenRoots = new Set<number>();
        for (let k = 0; k < ringsAtCoord.length; k++) {
          const root = ufFind(ufParent, ringsAtCoord[k]);
          if (seenRoots.has(root)) return null;
          seenRoots.add(root);
        }
      }
    }
  }

  const cleanMap = new Map<string, { isectIdx: number; coord: Position }>();
  for (const [k, v] of pairMap.entries()) {
    if (v.count !== 2) return null;
    cleanMap.set(k, { isectIdx: v.isectIdx, coord: v.coord });
  }

  if (hasMissedCrossingOrContact(workingRings, pairMap)) {
    return null;
  }

  return cleanMap;
}

function planarArrangeFallback(
  workingRings: Position[][],
  origRings: Position[][]
): FeatureCollection<Polygon> {
  // Build initial list of undirected segments from workingRings and record exact
  // original input vertex coordinates so they never collapse onto each other.
  const origVertKeys = new Set<string>();
  let segments: [Position, Position][] = [];
  for (let r = 0; r < workingRings.length; r++) {
    const ring = workingRings[r];
    for (let e = 0; e < ring.length - 1; e++) {
      const a = ring[e];
      const b = ring[e + 1];
      origVertKeys.add(coordKey2D(a[0], a[1]));
      if (!sameXY(a, b)) {
        segments.push([clonePos(a), clonePos(b)]);
      }
    }
  }

  // Compute adaptive snap tolerance strictly at ULP-level concurrency noise
  // so genuine multi-way crossings merge without collapsing thin slots/holes.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxAbs = 0;
  for (let i = 0; i < segments.length; i++) {
    const a = segments[i][0];
    const b = segments[i][1];
    if (a[0] < minX) minX = a[0];
    if (a[0] > maxX) maxX = a[0];
    if (a[1] < minY) minY = a[1];
    if (a[1] > maxY) maxY = a[1];
    if (b[0] < minX) minX = b[0];
    if (b[0] > maxX) maxX = b[0];
    if (b[1] < minY) minY = b[1];
    if (b[1] > maxY) maxY = b[1];
    const aa = Math.max(Math.abs(a[0]), Math.abs(a[1]));
    const ba = Math.max(Math.abs(b[0]), Math.abs(b[1]));
    if (aa > maxAbs) maxAbs = aa;
    if (ba > maxAbs) maxAbs = ba;
  }
  const span = Math.max(maxX - minX, maxY - minY, 0);
  const snapTol = Math.min(span * 1e-6, 4 * Number.EPSILON * maxAbs);

  // Iteratively split segments at all crossings, T-junctions, and collinear overlaps
  const verts: Position[] = [];
  let undirectedEdges: [number, number][] = [];

  for (let pass = 0; pass < 6; pass++) {
    const edges: PlanarEdge[] = new Array(segments.length);
    const items: EdgeBox[] = new Array(segments.length);
    for (let i = 0; i < segments.length; i++) {
      const a = segments[i][0];
      const b = segments[i][1];
      edges[i] = { start: a, end: b, splits: [] };
      items[i] = {
        minX: a[0] < b[0] ? a[0] : b[0],
        minY: a[1] < b[1] ? a[1] : b[1],
        maxX: a[0] > b[0] ? a[0] : b[0],
        maxY: a[1] > b[1] ? a[1] : b[1],
        edge: i,
      };
    }

    const tree = new rbush<EdgeBox>();
    tree.load(items);
    const crossedPairs = new Set<string>();
    let foundSplit = false;

    for (let a = 0; a < edges.length; a++) {
      const edgeA = edges[a];
      const hits = tree.search(items[a]);
      for (let h = 0; h < hits.length; h++) {
        const b = hits[h].edge;
        if (b <= a) continue;
        const edgeB = edges[b];

        const a0 = edgeA.start;
        const a1 = edgeA.end;
        const b0 = edgeB.start;
        const b1 = edgeB.end;

        let touchedEndpointOrTJunc = false;
        if (isPointStrictlyOnSegment(b0, a0, a1)) {
          edgeA.splits.push({
            param: segmentParam(b0, a0, a1),
            coord: b0,
            otherEdge: -1,
          });
          foundSplit = true;
          touchedEndpointOrTJunc = true;
        }
        if (isPointStrictlyOnSegment(b1, a0, a1)) {
          edgeA.splits.push({
            param: segmentParam(b1, a0, a1),
            coord: b1,
            otherEdge: -1,
          });
          foundSplit = true;
          touchedEndpointOrTJunc = true;
        }
        if (isPointStrictlyOnSegment(a0, b0, b1)) {
          edgeB.splits.push({
            param: segmentParam(a0, b0, b1),
            coord: a0,
            otherEdge: -1,
          });
          foundSplit = true;
          touchedEndpointOrTJunc = true;
        }
        if (isPointStrictlyOnSegment(a1, b0, b1)) {
          edgeB.splits.push({
            param: segmentParam(a1, b0, b1),
            coord: a1,
            otherEdge: -1,
          });
          foundSplit = true;
          touchedEndpointOrTJunc = true;
        }
        if (
          touchedEndpointOrTJunc ||
          sameXY(a0, b0) ||
          sameXY(a0, b1) ||
          sameXY(a1, b0) ||
          sameXY(a1, b1)
        ) {
          if (touchedEndpointOrTJunc) {
            crossedPairs.add(`${a}:${b}`);
          }
          continue;
        }

        // Exact straddle test and crossing parameters for proper segment-segment crossing
        const params = computeExactCrossingParams(a0, a1, b0, b1);
        if (params === null) continue;
        let t = params[0];
        let u = params[1];
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        if (u < 0) u = 0;
        else if (u > 1) u = 1;

        const dx0 = a1[0] - a0[0];
        const dy0 = a1[1] - a0[1];
        const dx1 = b1[0] - b0[0];
        const dy1 = b1[1] - b0[1];

        const bxAtU = Number.isFinite(dx1)
          ? b0[0] + u * dx1
          : (1 - u) * b0[0] + u * b1[0];
        const byAtU = Number.isFinite(dy1)
          ? b0[1] + u * dy1
          : (1 - u) * b0[1] + u * b1[1];
        const axAtT = Number.isFinite(dx0)
          ? a0[0] + t * dx0
          : (1 - t) * a0[0] + t * a1[0];
        const ayAtT = Number.isFinite(dy0)
          ? a0[1] + t * dy0
          : (1 - t) * a0[1] + t * a1[1];

        let pt: Position;
        if (u === 0 || (bxAtU === b0[0] && byAtU === b0[1])) {
          pt = [b0[0] === 0 ? 0 : b0[0], b0[1] === 0 ? 0 : b0[1]];
        } else if (u === 1 || (bxAtU === b1[0] && byAtU === b1[1])) {
          pt = [b1[0] === 0 ? 0 : b1[0], b1[1] === 0 ? 0 : b1[1]];
        } else if (t === 0 || (axAtT === a0[0] && ayAtT === a0[1])) {
          pt = [a0[0] === 0 ? 0 : a0[0], a0[1] === 0 ? 0 : a0[1]];
        } else if (t === 1 || (axAtT === a1[0] && ayAtT === a1[1])) {
          pt = [a1[0] === 0 ? 0 : a1[0], a1[1] === 0 ? 0 : a1[1]];
        } else {
          pt = [axAtT === 0 ? 0 : axAtT, ayAtT === 0 ? 0 : ayAtT];
        }
        crossedPairs.add(`${a}:${b}`);
        edgeA.splits.push({ param: t, coord: pt, otherEdge: b });
        edgeB.splits.push({ param: u, coord: pt, otherEdge: a });
        foundSplit = true;
      }
    }

    // Rebuild vertex table and elementary undirected segments.
    // Segment endpoints merge strictly by exact coordinate equality; computed
    // crossing vertices may snap within snapTol ONLY to an endpoint of one of
    // the two crossing edges or to a mutually concurrent crossing vertex.
    verts.length = 0;
    const vertEdges: number[][] = [];
    const vertIsEndpoint: boolean[] = [];
    const exactVertMap = new Map<string, number>();
    const pairVertId = new Map<string, number>();
    const vertTree = new rbush<{
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      id: number;
    }>();
    const edgeSet = new Set<string>();
    const nextSegments: [Position, Position][] = [];
    undirectedEdges = [];
    let mergedVert = false;

    const addVertEdge = (id: number, edgeIdx: number): void => {
      const list = vertEdges[id];
      for (let k = 0; k < list.length; k++) {
        if (list[k] === edgeIdx) return;
      }
      list.push(edgeIdx);
    };

    const registerExactVert = (
      px: number,
      py: number,
      key: string,
      isEndpoint: boolean
    ): number => {
      const existing = exactVertMap.get(key);
      if (existing !== undefined) {
        if (isEndpoint) vertIsEndpoint[existing] = true;
        return existing;
      }
      const id = verts.length;
      verts.push([px, py]);
      vertEdges.push([]);
      vertIsEndpoint.push(isEndpoint);
      exactVertMap.set(key, id);
      vertTree.insert({ minX: px, minY: py, maxX: px, maxY: py, id });
      return id;
    };

    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i];
      const sx = edge.start[0] === 0 ? 0 : edge.start[0];
      const sy = edge.start[1] === 0 ? 0 : edge.start[1];
      const sId = registerExactVert(sx, sy, coordKey2D(sx, sy), true);
      addVertEdge(sId, i);
      const ex = edge.end[0] === 0 ? 0 : edge.end[0];
      const ey = edge.end[1] === 0 ? 0 : edge.end[1];
      const eId = registerExactVert(ex, ey, coordKey2D(ex, ey), true);
      addVertEdge(eId, i);
      for (let s = 0; s < edge.splits.length; s++) {
        const sp = edge.splits[s];
        const cx = sp.coord[0] === 0 ? 0 : sp.coord[0];
        const cy = sp.coord[1] === 0 ? 0 : sp.coord[1];
        const ck = coordKey2D(cx, cy);
        if (sp.otherEdge === -1 || origVertKeys.has(ck)) {
          const cId = registerExactVert(cx, cy, ck, true);
          addVertEdge(cId, i);
        }
      }
    }

    const canSnapCrossingToVert = (
      nid: number,
      edgeA: number,
      edgeB: number
    ): boolean => {
      const inc = vertEdges[nid];
      if (vertIsEndpoint[nid]) {
        for (let k = 0; k < inc.length; k++) {
          if (inc[k] === edgeA || inc[k] === edgeB) return true;
        }
        return false;
      }
      for (let k = 0; k < inc.length; k++) {
        const e = inc[k];
        if (e === edgeA || e === edgeB) continue;
        const kA = e < edgeA ? `${e}:${edgeA}` : `${edgeA}:${e}`;
        const kB = e < edgeB ? `${e}:${edgeB}` : `${edgeB}:${e}`;
        if (!crossedPairs.has(kA) || !crossedPairs.has(kB)) {
          return false;
        }
      }
      return inc.length > 0;
    };

    const getExactVertId = (p: Position): number => {
      const px = p[0] === 0 ? 0 : p[0];
      const py = p[1] === 0 ? 0 : p[1];
      return registerExactVert(px, py, coordKey2D(px, py), true);
    };

    const getCrossingVertId = (
      p: Position,
      edgeA: number,
      edgeB: number
    ): number => {
      const pKey = edgeA < edgeB ? `${edgeA}:${edgeB}` : `${edgeB}:${edgeA}`;
      const cached = pairVertId.get(pKey);
      if (cached !== undefined) return cached;

      const px = p[0] === 0 ? 0 : p[0];
      const py = p[1] === 0 ? 0 : p[1];
      const key = coordKey2D(px, py);
      const exact = exactVertMap.get(key);
      if (exact !== undefined) {
        addVertEdge(exact, edgeA);
        addVertEdge(exact, edgeB);
        pairVertId.set(pKey, exact);
        return exact;
      }
      if (origVertKeys.has(key)) {
        const id = registerExactVert(px, py, key, true);
        addVertEdge(id, edgeA);
        addVertEdge(id, edgeB);
        pairVertId.set(pKey, id);
        return id;
      }
      if (snapTol > 0) {
        const near = vertTree.search({
          minX: px - snapTol,
          minY: py - snapTol,
          maxX: px + snapTol,
          maxY: py + snapTol,
        });
        if (near.length > 0) {
          let bestId = -1;
          let bestDist = Infinity;
          for (let k = 0; k < near.length; k++) {
            const nid = near[k].id;
            const dx = verts[nid][0] - px;
            const dy = verts[nid][1] - py;
            const dist = Math.hypot(dx, dy);
            if (
              dist <= snapTol &&
              dist < bestDist &&
              canSnapCrossingToVert(nid, edgeA, edgeB)
            ) {
              bestDist = dist;
              bestId = nid;
            }
          }
          if (bestId !== -1) {
            addVertEdge(bestId, edgeA);
            addVertEdge(bestId, edgeB);
            pairVertId.set(pKey, bestId);
            if (bestDist > 0) {
              mergedVert = true;
            }
            return bestId;
          }
        }
      }
      const id = registerExactVert(px, py, key, false);
      addVertEdge(id, edgeA);
      addVertEdge(id, edgeB);
      pairVertId.set(pKey, id);
      return id;
    };

    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i];
      if (edge.splits.length > 1) {
        edge.splits.sort(function (x, y) {
          return x.param - y.param;
        });
      }
      let prevId = getExactVertId(edge.start);
      for (let s = 0; s < edge.splits.length; s++) {
        const sp = edge.splits[s];
        const curId =
          sp.otherEdge === -1
            ? getExactVertId(sp.coord)
            : getCrossingVertId(sp.coord, i, sp.otherEdge);
        if (curId !== prevId) {
          const lo = prevId < curId ? prevId : curId;
          const hi = prevId < curId ? curId : prevId;
          const ek = `${lo}:${hi}`;
          if (!edgeSet.has(ek)) {
            edgeSet.add(ek);
            undirectedEdges.push([lo, hi]);
            nextSegments.push([verts[lo], verts[hi]]);
          }
          prevId = curId;
        }
      }
      const endId = getExactVertId(edge.end);
      if (endId !== prevId) {
        const lo = prevId < endId ? prevId : endId;
        const hi = prevId < endId ? endId : prevId;
        const ek = `${lo}:${hi}`;
        if (!edgeSet.has(ek)) {
          edgeSet.add(ek);
          undirectedEdges.push([lo, hi]);
          nextSegments.push([verts[lo], verts[hi]]);
        }
      }
    }

    segments = nextSegments;
    if (!foundSplit && !mergedVert) break;
  }

  // Prune degree-1 dangling filaments (2-core reduction)
  const numVerts = verts.length;
  const degree = new Int32Array(numVerts);
  const adjEdges: number[][] = new Array(numVerts);
  for (let v = 0; v < numVerts; v++) adjEdges[v] = [];

  for (let e = 0; e < undirectedEdges.length; e++) {
    const u = undirectedEdges[e][0];
    const v = undirectedEdges[e][1];
    degree[u]++;
    degree[v]++;
    adjEdges[u].push(e);
    adjEdges[v].push(e);
  }

  const edgeRemoved = new Uint8Array(undirectedEdges.length);
  const pruneQueue: number[] = [];
  for (let v = 0; v < numVerts; v++) {
    if (degree[v] === 1) pruneQueue.push(v);
  }
  let qHead = 0;
  while (qHead < pruneQueue.length) {
    const v = pruneQueue[qHead++];
    if (degree[v] !== 1) continue;
    const inc = adjEdges[v];
    for (let i = 0; i < inc.length; i++) {
      const e = inc[i];
      if (edgeRemoved[e]) continue;
      edgeRemoved[e] = 1;
      const u =
        undirectedEdges[e][0] === v
          ? undirectedEdges[e][1]
          : undirectedEdges[e][0];
      degree[v]--;
      degree[u]--;
      if (degree[u] === 1) pruneQueue.push(u);
    }
  }

  // Build half-edge DCEL over surviving edges
  const heFrom: number[] = [];
  const heTo: number[] = [];
  const outgoing: number[][] = new Array(numVerts);
  for (let v = 0; v < numVerts; v++) outgoing[v] = [];

  for (let e = 0; e < undirectedEdges.length; e++) {
    if (edgeRemoved[e]) continue;
    const u = undirectedEdges[e][0];
    const v = undirectedEdges[e][1];
    const h0 = heFrom.length;
    heFrom.push(u);
    heTo.push(v);
    outgoing[u].push(h0);

    const h1 = heFrom.length;
    heFrom.push(v);
    heTo.push(u);
    outgoing[v].push(h1);
  }

  const numHalfEdges = heFrom.length;
  if (numHalfEdges === 0) {
    return featureCollection([]);
  }

  // Sort outgoing half-edges CCW around each vertex using exact half-plane + orient2dSign
  const posInOutgoing = new Int32Array(numHalfEdges);
  for (let v = 0; v < numVerts; v++) {
    const list = outgoing[v];
    if (list.length > 1) {
      const vx = verts[v][0];
      const vy = verts[v][1];
      list.sort(function (hA, hB) {
        const a = verts[heTo[hA]];
        const b = verts[heTo[hB]];
        const upperA = a[1] > vy || (a[1] === vy && a[0] > vx);
        const upperB = b[1] > vy || (b[1] === vy && b[0] > vx);
        if (upperA !== upperB) return upperA ? -1 : 1;
        const o = orient2dSign(vx, vy, a[0], a[1], b[0], b[1]);
        return o > 0 ? -1 : o < 0 ? 1 : 0;
      });
    }
    for (let i = 0; i < list.length; i++) {
      posInOutgoing[list[i]] = i;
    }
  }

  // Link next[h] by turning sharpest left (immediately CW from twin in CCW list)
  const heNext = new Int32Array(numHalfEdges);
  for (let h = 0; h < numHalfEdges; h++) {
    const twin = h ^ 1;
    const v = heTo[h];
    const list = outgoing[v];
    const pos = posInOutgoing[twin];
    heNext[h] = list[(pos - 1 + list.length) % list.length];
  }

  // Label connected components of the surviving 2-core graph so disconnected
  // CW outer boundaries can never falsely attach to faces in their own component
  const vertComp = new Int32Array(numVerts);
  vertComp.fill(-1);
  let numComps = 0;
  const compQueue: number[] = [];
  for (let v = 0; v < numVerts; v++) {
    if (vertComp[v] !== -1 || outgoing[v].length === 0) continue;
    const cid = numComps++;
    vertComp[v] = cid;
    compQueue.length = 0;
    compQueue.push(v);
    let head = 0;
    while (head < compQueue.length) {
      const u = compQueue[head++];
      const outs = outgoing[u];
      for (let i = 0; i < outs.length; i++) {
        const w = heTo[outs[i]];
        if (vertComp[w] === -1) {
          vertComp[w] = cid;
          compQueue.push(w);
        }
      }
    }
  }

  // Trace all DCEL cycles, assemble bounded faces with their holes,
  // and filter by non-zero winding number on origRings
  const visited = new Uint8Array(numHalfEdges);
  const faces: DcelFace[] = [];
  const disconnectedCwHoles: DcelHoleRing[] = [];

  for (let h = 0; h < numHalfEdges; h++) {
    if (visited[h]) continue;
    const cycleVerts: number[] = [];
    let cur = h;
    while (!visited[cur]) {
      visited[cur] = 1;
      cycleVerts.push(heFrom[cur]);
      cur = heNext[cur];
    }
    if (cycleVerts.length < 3) continue;

    const compId = vertComp[cycleVerts[0]];
    const ring: Position[] = new Array(cycleVerts.length + 1);
    for (let k = 0; k < cycleVerts.length; k++) {
      ring[k] = clonePos(verts[cycleVerts[k]]);
    }
    ring[cycleVerts.length] = clonePos(ring[0]);

    const cycleArea = signedAreaOfRing(ring);
    if (cycleArea === 0) continue;

    const simpleCycles = decomposePinchedRing(ring);

    if (cycleArea > 0) {
      const posSubs: { ring: Position[]; area: number }[] = [];
      const negSubs: Position[][] = [];
      for (let c = 0; c < simpleCycles.length; c++) {
        const sub = simpleCycles[c];
        const a = signedAreaOfRing(sub);
        if (a > 0) {
          posSubs.push({ ring: sub, area: a });
        } else if (a < 0) {
          negSubs.push(sub);
        }
      }
      if (posSubs.length === 1) {
        const outer = posSubs[0].ring;
        const bb = ringBBox(outer);
        faces.push({
          outer,
          outerArea: posSubs[0].area,
          minX: bb.minX,
          minY: bb.minY,
          maxX: bb.maxX,
          maxY: bb.maxY,
          compId,
          holes: negSubs,
        });
      } else if (posSubs.length > 1) {
        const baseFaceIdx = faces.length;
        for (let p = 0; p < posSubs.length; p++) {
          const outer = posSubs[p].ring;
          const bb = ringBBox(outer);
          faces.push({
            outer,
            outerArea: posSubs[p].area,
            minX: bb.minX,
            minY: bb.minY,
            maxX: bb.maxX,
            maxY: bb.maxY,
            compId,
            holes: [],
          });
        }
        for (let n = 0; n < negSubs.length; n++) {
          const hRing = negSubs[n];
          const hAbs = Math.abs(signedAreaOfRing(hRing));
          const hPt = findInteriorPointOfSingleRing(hRing);
          if (hPt === null) continue;
          let bestFace = -1;
          let bestArea = Infinity;
          for (let f = baseFaceIdx; f < faces.length; f++) {
            const cand = faces[f];
            if (cand.outerArea <= hAbs || cand.outerArea >= bestArea) continue;
            if (
              hPt[0] < cand.minX ||
              hPt[0] > cand.maxX ||
              hPt[1] < cand.minY ||
              hPt[1] > cand.maxY
            ) {
              continue;
            }
            if (pointWindingNumber(hPt[0], hPt[1], cand.outer) !== 0) {
              bestArea = cand.outerArea;
              bestFace = f;
            }
          }
          if (bestFace !== -1) {
            faces[bestFace].holes.push(hRing);
          }
        }
      }
    } else {
      for (let c = 0; c < simpleCycles.length; c++) {
        const sub = simpleCycles[c];
        const a = signedAreaOfRing(sub);
        if (a < 0) {
          disconnectedCwHoles.push({
            ring: sub,
            absArea: -a,
            compId,
          });
        }
      }
    }
  }

  // Assign every disconnected CW outer boundary of an inner component to its
  // tightest strictly-enclosing positive DCEL face (unbounded exterior has none)
  if (disconnectedCwHoles.length > 0 && faces.length > 0) {
    const faceBoxes = faces.map((f, idx) => ({
      minX: f.minX,
      minY: f.minY,
      maxX: f.maxX,
      maxY: f.maxY,
      faceIdx: idx,
    }));
    const faceTree = new rbush<{
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      faceIdx: number;
    }>();
    faceTree.load(faceBoxes);

    for (let i = 0; i < disconnectedCwHoles.length; i++) {
      const hole = disconnectedCwHoles[i];
      const hPt = findInteriorPointOfSingleRing(hole.ring);
      if (hPt === null) continue;
      const hits = faceTree.search({
        minX: hPt[0],
        minY: hPt[1],
        maxX: hPt[0],
        maxY: hPt[1],
      });
      let bestFace = -1;
      let bestArea = Infinity;
      for (let j = 0; j < hits.length; j++) {
        const fIdx = hits[j].faceIdx;
        const cand = faces[fIdx];
        if (cand.compId === hole.compId) continue;
        if (cand.outerArea <= hole.absArea || cand.outerArea >= bestArea) {
          continue;
        }
        if (pointWindingNumber(hPt[0], hPt[1], cand.outer) !== 0) {
          bestArea = cand.outerArea;
          bestFace = fIdx;
        }
      }
      if (bestFace !== -1) {
        faces[bestFace].holes.push(hole.ring);
      }
    }
  }

  // Emit every disjoint face with non-zero winding number on origRings,
  // sampling a point strictly inside (face.outer \ union(face.holes)).
  // When origRings[0] itself twists into both positive and negative lobes
  // (e.g. a figure-8 outer ring) and all top-level interior rings inside it
  // share one hole winding sign (standard RFC 7946 CW or uniform CCW), orient
  // origRings[0]'s contribution oppositely so holes in both lobes are carved.
  const facePts: (Position | null)[] = new Array(faces.length);
  const faceWn0: number[] = new Array(faces.length);
  let hasPosOuter = false;
  let hasNegOuter = false;
  for (let i = 0; i < faces.length; i++) {
    const pt = interiorPointOfFace(faces[i].outer, faces[i].holes);
    facePts[i] = pt;
    if (pt !== null) {
      const wn0 = pointWindingNumber(pt[0], pt[1], origRings[0]);
      faceWn0[i] = wn0;
      if (wn0 > 0) hasPosOuter = true;
      else if (wn0 < 0) hasNegOuter = true;
    } else {
      faceWn0[i] = 0;
    }
  }

  let outerSign = 0;
  let faceWns: number[][] | null = null;
  if (hasPosOuter && hasNegOuter && origRings.length > 1) {
    const numOrig = origRings.length;
    faceWns = new Array(faces.length);
    const hasInsideOuter = new Uint8Array(numOrig);
    const ringHasPosWn = new Uint8Array(numOrig);
    const ringHasNegWn = new Uint8Array(numOrig);
    const ringCoveredArea = new Float64Array(numOrig);
    const repFace = new Int32Array(numOrig);
    repFace.fill(-1);

    for (let i = 0; i < faces.length; i++) {
      const pt = facePts[i];
      if (pt === null) {
        faceWns[i] = [];
        continue;
      }
      let fArea = faces[i].outerArea;
      for (let h = 0; h < faces[i].holes.length; h++) {
        fArea -= Math.abs(signedAreaOfRing(faces[i].holes[h]));
      }
      if (fArea < 0) fArea = 0;
      const row = new Array<number>(numOrig);
      const wn0 = faceWn0[i];
      row[0] = wn0;
      for (let r = 1; r < numOrig; r++) {
        const wnr = pointWindingNumber(pt[0], pt[1], origRings[r]);
        row[r] = wnr;
        if (wnr !== 0) {
          ringCoveredArea[r] += fArea;
          if (wn0 !== 0) {
            hasInsideOuter[r] = 1;
            if (repFace[r] === -1) repFace[r] = i;
          }
          if (wnr > 0) ringHasPosWn[r] = 1;
          else ringHasNegWn[r] = 1;
        }
      }
      faceWns[i] = row;
    }

    // Collect every interior/overlapping ring intersecting origRings[0]
    // (regardless of sibling self-intersections or waist-straddling overhang)
    // and classify top-level rings by containment so outer shell occupancy is
    // normalized independently of sibling hole defects.
    const overlapping: number[] = [];
    for (let r = 1; r < numOrig; r++) {
      if (hasInsideOuter[r]) {
        overlapping.push(r);
      }
    }

    let hasCwTopHole = false;
    let hasCcwTopHole = false;
    for (let ci = 0; ci < overlapping.length; ci++) {
      const r = overlapping[ci];
      const rf = repFace[r];
      let enclosedByOther = false;
      for (let cj = 0; cj < overlapping.length; cj++) {
        const r2 = overlapping[cj];
        if (r2 === r) continue;
        if (
          ringCoveredArea[r2] < ringCoveredArea[r] ||
          (ringCoveredArea[r2] === ringCoveredArea[r] && r2 > r)
        ) {
          continue;
        }
        if (faceWns[rf][r2] === 0) continue;
        let coversAll = true;
        for (let i = 0; i < faces.length; i++) {
          if (
            facePts[i] !== null &&
            faceWns[i][r] !== 0 &&
            faceWns[i][r2] === 0
          ) {
            coversAll = false;
            break;
          }
        }
        if (coversAll) {
          enclosedByOther = true;
          break;
        }
      }
      if (!enclosedByOther) {
        if (ringHasNegWn[r] && !ringHasPosWn[r]) {
          hasCwTopHole = true;
        } else if (ringHasPosWn[r] && !ringHasNegWn[r]) {
          hasCcwTopHole = true;
        }
      }
    }

    if (overlapping.length > 0) {
      if (hasCcwTopHole && !hasCwTopHole) {
        outerSign = -1;
      } else {
        outerSign = 1;
      }
    }
  }

  const outputFeatureArray: Feature<Polygon, SimplePolygonProps>[] = [];
  for (let i = 0; i < faces.length; i++) {
    const face = faces[i];
    const pt = facePts[i];
    if (pt === null) continue;
    const rawWn0 = faceWn0[i];
    let wn =
      outerSign === 1
        ? Math.abs(rawWn0)
        : outerSign === -1
          ? -Math.abs(rawWn0)
          : rawWn0;
    if (faceWns !== null) {
      const row = faceWns[i];
      for (let r = 1; r < origRings.length; r++) {
        wn += row[r];
      }
    } else {
      for (let r = 1; r < origRings.length; r++) {
        wn += pointWindingNumber(pt[0], pt[1], origRings[r]);
      }
    }
    if (wn === 0) continue;

    const coords: Position[][] = new Array(1 + face.holes.length);
    coords[0] = face.outer;
    for (let h = 0; h < face.holes.length; h++) {
      coords[h + 1] = face.holes[h];
    }
    const idx = outputFeatureArray.length;
    outputFeatureArray.push(
      polygon<SimplePolygonProps>(coords, {
        index: idx,
        parent: -1,
        winding: 1,
        netWinding: 1,
      })
    );
  }

  return featureCollection(outputFeatureArray);
}

function ringBBox(ring: Position[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < ring.length - 1; i++) {
    const x = ring[i][0];
    const y = ring[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function safeMidpoint(a: number, b: number): number {
  const diff = b - a;
  if (Number.isFinite(diff)) {
    return a + 0.5 * diff;
  }
  return 0.5 * a + 0.5 * b;
}

function edgeXAtY(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  ym: number
): number {
  const dy = y2 - y1;
  const t = Number.isFinite(dy)
    ? (ym - y1) / dy
    : (0.5 * ym - 0.5 * y1) / (0.5 * y2 - 0.5 * y1);
  const dx = x2 - x1;
  if (Number.isFinite(dx)) {
    return x1 + t * dx;
  }
  return (1 - t) * x1 + t * x2;
}

function pointWindingNumber(px: number, py: number, ring: Position[]): number {
  let wn = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const x1 = ring[i][0];
    const y1 = ring[i][1];
    const x2 = ring[i + 1][0];
    const y2 = ring[i + 1][1];
    if (y1 <= py) {
      if (y2 > py && orient2dSign(x1, y1, x2, y2, px, py) > 0) {
        wn++;
      }
    } else {
      if (y2 <= py && orient2dSign(x1, y1, x2, y2, px, py) < 0) {
        wn--;
      }
    }
  }
  return wn;
}

function scanRingsAtY(
  rings: Position[][],
  ym: number,
  xs: number[],
  validate?: (pt: Position) => boolean
): Position | null {
  xs.length = 0;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length - 1; i++) {
      const y1 = ring[i][1];
      const y2 = ring[i + 1][1];
      if ((y1 < ym && y2 > ym) || (y2 < ym && y1 > ym)) {
        xs.push(edgeXAtY(ring[i][0], y1, ring[i + 1][0], y2, ym));
      }
    }
  }
  if (xs.length < 2) return null;

  xs.sort(function (a, b) {
    return a - b;
  });
  let bestHalfW = -1;
  let bestX = 0;
  let found = false;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const xLo = xs[i];
    const xHi = xs[i + 1];
    if (xHi > xLo) {
      const mid = safeMidpoint(xLo, xHi);
      if (mid > xLo && mid < xHi) {
        const halfW = 0.5 * xHi - 0.5 * xLo;
        if (halfW > bestHalfW && (!validate || validate([mid, ym]))) {
          bestHalfW = halfW;
          bestX = mid;
          found = true;
        }
      }
    }
  }
  return found ? [bestX, ym] : null;
}

function interiorPointByStrips(
  rings: Position[][],
  validate?: (pt: Position) => boolean
): Position | null {
  const ys: number[] = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length - 1; i++) {
      ys.push(ring[i][1]);
    }
  }
  if (ys.length < 3) return null;
  ys.sort(function (a, b) {
    return a - b;
  });

  const strips: { y0: number; y1: number; halfGap: number }[] = [];
  let prevY = ys[0];
  for (let i = 1; i < ys.length; i++) {
    const curY = ys[i];
    if (curY > prevY) {
      const ym = safeMidpoint(prevY, curY);
      if (ym > prevY && ym < curY) {
        strips.push({
          y0: prevY,
          y1: curY,
          halfGap: 0.5 * curY - 0.5 * prevY,
        });
      }
      prevY = curY;
    }
  }
  strips.sort(function (a, b) {
    return b.halfGap - a.halfGap;
  });

  const xs: number[] = [];
  for (let s = 0; s < strips.length; s++) {
    const ym = safeMidpoint(strips[s].y0, strips[s].y1);
    const pt = scanRingsAtY(rings, ym, xs, validate);
    if (pt !== null) return pt;
  }
  return null;
}

function findInteriorPointOfSingleRing(ring: Position[]): Position | null {
  const m = ring.length - 1;
  if (m < 3) return null;

  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < m; i++) {
    const y = ring[i][1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (minY === maxY) return null;

  const target = safeMidpoint(minY, maxY);
  let yBelow = -Infinity;
  let yAbove = Infinity;
  let hit = false;
  for (let i = 0; i < m; i++) {
    const y = ring[i][1];
    if (y === target) {
      hit = true;
    } else if (y < target) {
      if (y > yBelow) yBelow = y;
    } else if (y < yAbove) {
      yAbove = y;
    }
  }

  let ym: number | null = target;
  if (hit) {
    const cand1 = safeMidpoint(yBelow, target);
    if (cand1 > yBelow && cand1 < target) {
      ym = cand1;
    } else {
      const cand2 = safeMidpoint(target, yAbove);
      if (cand2 > target && cand2 < yAbove) {
        ym = cand2;
      } else {
        ym = null;
      }
    }
  }

  const single = [ring];
  const isInside = (pt: Position): boolean =>
    pointWindingNumber(pt[0], pt[1], ring) !== 0;
  if (ym !== null && ym > minY && ym < maxY) {
    const pt = scanRingsAtY(single, ym, [], isInside);
    if (pt !== null) return pt;
  }
  return interiorPointByStrips(single, isInside);
}

function interiorPointOfRing(ring: Position[]): Position {
  return findInteriorPointOfSingleRing(ring) ?? ring[0];
}

function isStrictFaceInterior(
  pt: Position,
  outer: Position[],
  holes: Position[][]
): boolean {
  if (pointWindingNumber(pt[0], pt[1], outer) === 0) return false;
  for (let h = 0; h < holes.length; h++) {
    if (pointWindingNumber(pt[0], pt[1], holes[h]) !== 0) return false;
  }
  return true;
}

function interiorPointOfFace(
  outer: Position[],
  holes: Position[][]
): Position | null {
  if (holes.length === 0) {
    return findInteriorPointOfSingleRing(outer);
  }
  return interiorPointByStrips([outer, ...holes], function (pt) {
    return isStrictFaceInterior(pt, outer, holes);
  });
}

// Function to determine if three consecutive points of a simple, non-self-intersecting ring make up a convex vertex, assuming the ring is right- or lefthanded
function isConvex(pts: Position[], righthanded?: boolean) {
  if (typeof righthanded === "undefined") righthanded = true;
  if (pts.length !== 3)
    throw new Error("This function requires an array of three points [x,y]");
  const d = orient2dSign(
    pts[1][0],
    pts[1][1],
    pts[2][0],
    pts[2][1],
    pts[0][0],
    pts[0][1]
  );
  return d >= 0 === righthanded;
}

// Exact shifted signed shoelace area of a closed ring
function signedAreaOfRing(ring: Position[]): number {
  if (ring.length < 4) return 0;
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const ax = ring[i][0] - x0;
    const ay = ring[i][1] - y0;
    const bx = ring[i + 1][0] - x0;
    const by = ring[i + 1][1] - y0;
    sum += ax * by - ay * bx;
  }
  return sum / 2;
}

// Function to compute winding of simple, non-self-intersecting ring via signed shoelace area
function windingOfRing(ring: Position[]): number {
  return signedAreaOfRing(ring) >= 0 ? 1 : -1;
}

// Fix Javascript modulo for negative number. From http://stackoverflow.com/questions/4467539/javascript-modulo-not-behaving
function modulo(n: number, m: number): number {
  return ((n % m) + m) % m;
}
