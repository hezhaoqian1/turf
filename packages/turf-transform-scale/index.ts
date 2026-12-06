import {
  BBox,
  Feature,
  FeatureCollection,
  GeoJSON,
  Geometry,
  GeometryCollection,
  Position,
} from "geojson";
import { Corners, Coord, isObject, removeBbox } from "@turf/helpers";
import { clone } from "@turf/clone";
import { centroid } from "@turf/centroid";
import { rhumbBearing } from "@turf/rhumb-bearing";
import { rhumbDistance } from "@turf/rhumb-distance";
import { rhumbDestination } from "@turf/rhumb-destination";
import { getCoord, getCoords } from "@turf/invariant";

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const HALF_PI = Math.PI / 2;
const QUARTER_PI = Math.PI / 4;
const POLE_LAT_EPS = 1e-12;
const POLE_RAD_EPS = 1e-12;
const DELTA_PSI_EPS = 10e-12;
const MERIDIONAL_EPS = 1e-12;

type OriginKind = "sw" | "se" | "nw" | "ne" | "center" | "centroid" | "coord";

interface ParsedOrigin {
  kind: OriginKind;
  coord: [number, number] | null;
}

interface PositionEntry {
  pos: Position;
  origLon: number;
  origLat: number;
  partId: number;
}

interface PartInfo {
  groupId: number;
  allNeg: boolean;
  allNonNeg: boolean;
  allInStdRange: boolean;
  amBbox: boolean;
  minLon: number;
  maxLon: number;
  minLon360: number;
  maxLon360: number;
  entryIndices: number[];
}

interface GroupInfo {
  partIds: number[];
  allInStdRange: boolean;
  allInWrappedRange: boolean;
  allAmBbox: boolean;
  hasCoords: boolean;
  minLon: number;
  maxLon: number;
  minLon360: number;
  maxLon360: number;
}

interface ScaledBatch {
  scan: ScanResult;
  outLons: Float64Array;
  outLats: Float64Array;
  outZs: Float64Array;
  hasZ: Uint8Array;
}

interface ScanResult {
  entries: PositionEntry[];
  parts: PartInfo[];
  groups: GroupInfo[];
  allInStdRange: boolean;
  allInWrappedRange: boolean;
  allAmBbox: boolean;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  minLon360: number;
  maxLon360: number;
  centroidLonOffsetSum: number;
  centroidLatSum: number;
  centroidCount: number;
}

type WalkFrame =
  { kind: "enter"; geom: unknown } | { kind: "exit"; gc: object };

/**
 * Scale GeoJSON objects from a given point by a scaling factor e.g. factor=2
 * would make each object 200% larger.
 * If a FeatureCollection is provided, the origin point will be calculated
 * based on each individual feature _unless_ an exact
 *
 * @function
 * @param {GeoJSON|GeometryCollection} geojson objects to be scaled
 * @param {number} factor of scaling, positive values greater than 0. Numbers between 0 and 1 will shrink the geojson, numbers greater than 1 will expand it, a factor of 1 will not change the geojson.
 * @param {Object} [options={}] Optional parameters
 * @param {Corners|Coord} [options.origin='centroid'] Point from which the scaling will occur (string options: sw/se/nw/ne/center/centroid)
 * @param {boolean} [options.mutate=false] allows GeoJSON input to be mutated (significant performance improvement if true)
 * @returns {GeoJSON|GeometryCollection} scaled GeoJSON
 * @example
 * const poly = turf.polygon([[[0,29],[3.5,29],[2.5,32],[0,29]]]);
 * const scaledPoly = turf.transformScale(poly, 3);
 *
 * //addToMap
 * const addToMap = [poly, scaledPoly];
 * scaledPoly.properties = {stroke: '#F00', 'stroke-width': 4};
 */
function transformScale<T extends GeoJSON | GeometryCollection>(
  geojson: T,
  factor: number,
  options?: {
    origin?: Corners | Coord;
    mutate?: boolean;
  }
): T {
  // Input validation
  if (!geojson) throw new Error("geojson required");
  if (!isObject(geojson)) throw new Error("geojson must be a GeoJSON object");
  if (options !== undefined && !isObject(options)) {
    throw new Error("options is invalid");
  }
  if (typeof factor !== "number" || !Number.isFinite(factor) || factor <= 0) {
    throw new Error("invalid factor");
  }

  const opts = options ?? {};
  const parsedOrigin = parseOrigin(opts.origin);
  const mutate = opts.mutate === true;

  // Validate container structure and check for circular GeometryCollections before cloning
  assertValidStructure(geojson);

  // Clone geojson to avoid side effects when mutate !== true
  const result: T = mutate ? geojson : clone(geojson);

  // Scale each Feature separately if a FeatureCollection AND the user didn't
  // pass a single explicit point to scale the whole collection from.
  if (result.type === "FeatureCollection" && parsedOrigin.kind !== "coord") {
    const fc = result as FeatureCollection;
    const plans: Array<{
      feature: Feature;
      scan: ScanResult;
      antimeridianSplit: boolean;
      originPos: [number, number] | null;
    }> = [];

    for (let i = 0; i < fc.features.length; i++) {
      const feat = fc.features[i];
      const scan = scanGeoJSON(feat);
      const antimeridianSplit =
        scan.entries.length > 0 && isAntimeridianSplit(scan);
      const originPos =
        scan.entries.length > 0
          ? resolveOrigin(feat, scan, parsedOrigin, antimeridianSplit)
          : null;
      plans.push({ feature: feat, scan, antimeridianSplit, originPos });
    }

    if (factor === 1) {
      if (!mutate) cloneBboxes(result);
      return result;
    }

    // Compute and validate every scaled coordinate across all features before mutating
    const batches: Array<ScaledBatch | null> = new Array<ScaledBatch | null>(
      plans.length
    );
    for (let i = 0; i < plans.length; i++) {
      const plan = plans[i];
      batches[i] =
        plan.originPos !== null
          ? computeScaledBatch(
              plan.scan,
              plan.originPos,
              factor,
              plan.antimeridianSplit
            )
          : null;
    }

    for (let i = 0; i < plans.length; i++) {
      const batch = batches[i];
      if (batch !== null) {
        commitScaledBatch(batch);
      }
      removeBbox(plans[i].feature);
    }
    delete fc.bbox;
    return result;
  }

  // Scale single Feature, Geometry, or whole FeatureCollection around an explicit origin
  const scan = scanGeoJSON(result);
  if (scan.entries.length === 0) {
    if (factor === 1) {
      if (!mutate) cloneBboxes(result);
      return result;
    }
    removeBbox(result);
    return result;
  }

  const antimeridianSplit = isAntimeridianSplit(scan);
  const originPos = resolveOrigin(
    result,
    scan,
    parsedOrigin,
    antimeridianSplit
  );

  if (factor === 1) {
    if (!mutate) cloneBboxes(result);
    return result;
  }

  const batch = computeScaledBatch(scan, originPos, factor, antimeridianSplit);
  commitScaledBatch(batch);
  removeBbox(result);
  return result;
}

function parseOrigin(
  rawOrigin: Corners | Coord | null | undefined
): ParsedOrigin {
  if (rawOrigin === undefined || rawOrigin === null) {
    return { kind: "centroid", coord: null };
  }

  if (typeof rawOrigin === "string") {
    const key: string = rawOrigin;
    switch (key) {
      case "sw":
      case "southwest":
      case "westsouth":
      case "bottomleft":
        return { kind: "sw", coord: null };
      case "se":
      case "southeast":
      case "eastsouth":
      case "bottomright":
        return { kind: "se", coord: null };
      case "nw":
      case "northwest":
      case "westnorth":
      case "topleft":
        return { kind: "nw", coord: null };
      case "ne":
      case "northeast":
      case "eastnorth":
      case "topright":
        return { kind: "ne", coord: null };
      case "center":
        return { kind: "center", coord: null };
      case "centroid":
        return { kind: "centroid", coord: null };
      default:
        throw new Error("invalid origin");
    }
  }

  if (Array.isArray(rawOrigin) || typeof rawOrigin === "object") {
    const coord = getCoord(rawOrigin);
    if (
      coord.length < 2 ||
      typeof coord[0] !== "number" ||
      !Number.isFinite(coord[0]) ||
      typeof coord[1] !== "number" ||
      !Number.isFinite(coord[1])
    ) {
      throw new Error("origin coordinates must be finite numbers");
    }
    if (Math.abs(coord[1]) > 90) {
      throw new Error("origin latitude must be between -90 and 90");
    }
    return { kind: "coord", coord: [coord[0], coord[1]] };
  }

  throw new Error("invalid origin");
}

function resolveOrigin(
  geojson: GeoJSON,
  scan: ScanResult,
  parsedOrigin: ParsedOrigin,
  antimeridianSplit: boolean
): [number, number] {
  if (parsedOrigin.kind === "coord" && parsedOrigin.coord !== null) {
    return parsedOrigin.coord;
  }

  if (parsedOrigin.kind === "centroid") {
    if (antimeridianSplit) {
      return [
        180 + scan.centroidLonOffsetSum / scan.centroidCount,
        scan.centroidLatSum / scan.centroidCount,
      ];
    }
    const c = centroid(geojson).geometry.coordinates;
    return [c[0], c[1]];
  }

  let west: number;
  let south: number;
  let east: number;
  let north: number;

  const effectiveBbox =
    geojson.bbox !== undefined
      ? geojson.bbox
      : geojson.type === "Feature" && geojson.geometry != null
        ? geojson.geometry.bbox
        : undefined;

  if (effectiveBbox !== undefined) {
    [west, south, east, north] = extractBbox2D(effectiveBbox);
  } else if (antimeridianSplit) {
    west = scan.minLon360;
    south = scan.minLat;
    east = scan.maxLon360;
    north = scan.maxLat;
  } else {
    west = scan.minLon;
    south = scan.minLat;
    east = scan.maxLon;
    north = scan.maxLat;
  }

  switch (parsedOrigin.kind) {
    case "sw":
      return [west, south];
    case "se":
      return [east, south];
    case "nw":
      return [west, north];
    case "ne":
      return [east, north];
    case "center":
      return [(west + east) / 2, (south + north) / 2];
    default:
      throw new Error("invalid origin");
  }
}

function extractBbox2D(rawBbox: unknown): [number, number, number, number] {
  if (
    !Array.isArray(rawBbox) ||
    (rawBbox.length !== 4 && rawBbox.length !== 6)
  ) {
    throw new Error("invalid bbox");
  }
  const west: unknown = rawBbox[0];
  const south: unknown = rawBbox[1];
  const east: unknown = rawBbox.length === 6 ? rawBbox[3] : rawBbox[2];
  const north: unknown = rawBbox.length === 6 ? rawBbox[4] : rawBbox[3];

  if (
    typeof west !== "number" ||
    !Number.isFinite(west) ||
    typeof south !== "number" ||
    !Number.isFinite(south) ||
    typeof east !== "number" ||
    !Number.isFinite(east) ||
    typeof north !== "number" ||
    !Number.isFinite(north)
  ) {
    throw new Error("invalid bbox");
  }
  if (Math.abs(south) > 90 || Math.abs(north) > 90) {
    throw new Error("bbox latitude must be between -90 and 90");
  }
  const unwrappedEast =
    west > east && west <= 180 && east >= -180 ? east + 360 : east;
  return [west, south, unwrappedEast, north];
}

function alignOriginLon(refLon: number, originLon: number): number {
  const diff = refLon - originLon;
  if (Math.abs(diff) > 180) {
    return originLon + Math.round(diff / 360) * 360;
  }
  return originLon;
}

function recenterAMPart(
  part: PartInfo,
  outLons: Float64Array,
  isMixed: boolean
): void {
  const indices = part.entryIndices;
  if (indices.length === 0) return;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (let i = 0; i < indices.length; i++) {
    const lon = outLons[indices[i]];
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  const midLon = (minLon + maxLon) / 2;
  let outShift = 0;
  if (isMixed) {
    if (minLon < 180 && maxLon > -180) {
      return;
    }
    outShift = Math.round(midLon / 360) * 360;
  } else {
    const tieEps = 1e-12;
    if (midLon > 180 + tieEps) {
      outShift = Math.round(midLon / 360) * 360;
    } else if (part.allNeg && midLon >= 180 - tieEps) {
      outShift = 360;
    } else if (midLon < -180 - tieEps) {
      outShift = Math.round(midLon / 360) * 360;
    } else if (part.allNonNeg && midLon <= -180 + tieEps) {
      outShift = -360;
    }
  }
  if (outShift !== 0) {
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      const shifted = outLons[idx] - outShift;
      outLons[idx] = shifted === 0 ? 0 : shifted;
    }
  }
}

function computeScaledBatch(
  scan: ScanResult,
  originPos: [number, number],
  factor: number,
  antimeridianSplit: boolean
): ScaledBatch {
  const originLon = originPos[0];
  const originLat = originPos[1];

  // Align originLon once per cluster (or per AM group in mixed collections),
  // using strict |diff| > 180 so dLon = ±180° stays unwrapped and multi-part
  // seams always share the exact same origin frame.
  const partCount = scan.parts.length;
  const partOriginLons = new Float64Array(partCount);
  const partUnwrap = new Uint8Array(partCount);

  if (antimeridianSplit) {
    const clusterMid360 = (scan.minLon360 + scan.maxLon360) / 2;
    const alignedOriginLon = alignOriginLon(clusterMid360, originLon);
    for (let i = 0; i < partCount; i++) {
      partOriginLons[i] = alignedOriginLon;
      partUnwrap[i] = 1;
    }
  } else {
    const groupCount = scan.groups.length;
    const groupIsAM = new Uint8Array(groupCount);
    let amGroupCount = 0;
    for (let g = 0; g < groupCount; g++) {
      const grp = scan.groups[g];
      if (
        grp.hasCoords &&
        isPartsAntimeridianSplit(
          scan.parts,
          grp.partIds,
          grp.allInStdRange,
          grp.allInWrappedRange,
          grp.allAmBbox,
          grp.minLon,
          grp.maxLon,
          grp.minLon360,
          grp.maxLon360
        )
      ) {
        groupIsAM[g] = 1;
        amGroupCount += 1;
      }
    }

    if (amGroupCount === 0) {
      const clusterMid = (scan.minLon + scan.maxLon) / 2;
      const alignedOriginLon = alignOriginLon(clusterMid, originLon);
      for (let i = 0; i < partCount; i++) {
        partOriginLons[i] = alignedOriginLon;
      }
    } else {
      let normalMinLon = Infinity;
      let normalMaxLon = -Infinity;
      for (let i = 0; i < partCount; i++) {
        const part = scan.parts[i];
        if (groupIsAM[part.groupId] === 0 && part.minLon <= part.maxLon) {
          if (part.minLon < normalMinLon) normalMinLon = part.minLon;
          if (part.maxLon > normalMaxLon) normalMaxLon = part.maxLon;
        }
      }
      const normalAlignedOrigin =
        normalMinLon <= normalMaxLon
          ? alignOriginLon((normalMinLon + normalMaxLon) / 2, originLon)
          : originLon;

      for (let g = 0; g < groupCount; g++) {
        const grp = scan.groups[g];
        if (groupIsAM[g] === 1) {
          const grpOrigin = alignOriginLon(
            (grp.minLon360 + grp.maxLon360) / 2,
            originLon
          );
          for (let k = 0; k < grp.partIds.length; k++) {
            const pid = grp.partIds[k];
            partOriginLons[pid] = grpOrigin;
            partUnwrap[pid] = 1;
          }
        } else {
          for (let k = 0; k < grp.partIds.length; k++) {
            partOriginLons[grp.partIds[k]] = normalAlignedOrigin;
          }
        }
      }
    }
  }

  const count = scan.entries.length;
  const outLons = new Float64Array(count);
  const outLats = new Float64Array(count);
  const outZs = new Float64Array(count);
  const hasZ = new Uint8Array(count);

  for (let i = 0; i < count; i++) {
    const entry = scan.entries[i];
    const effOriginLon = partOriginLons[entry.partId];
    const workLon =
      partUnwrap[entry.partId] === 1 && entry.origLon < 0
        ? entry.origLon + 360
        : entry.origLon;
    const [newLon, newLat] = scaleCoord(
      workLon,
      entry.origLat,
      effOriginLon,
      originLat,
      factor
    );
    outLons[i] = newLon;
    outLats[i] = newLat;
    if (entry.pos.length >= 3 && typeof entry.pos[2] === "number") {
      const newZ = entry.pos[2] * factor;
      if (!Number.isFinite(newZ)) {
        throw new Error("invalid factor");
      }
      outZs[i] = newZ;
      hasZ[i] = 1;
    }
  }

  for (let i = 0; i < partCount; i++) {
    if (partUnwrap[i] === 1) {
      const part = scan.parts[i];
      recenterAMPart(part, outLons, !part.allNeg && !part.allNonNeg);
    }
  }

  return { scan, outLons, outLats, outZs, hasZ };
}

function commitScaledBatch(batch: ScaledBatch): void {
  const { entries } = batch.scan;
  for (let i = 0; i < entries.length; i++) {
    const pos = entries[i].pos;
    pos[0] = batch.outLons[i];
    pos[1] = batch.outLats[i];
    if (batch.hasZ[i] === 1) {
      pos[2] = batch.outZs[i];
    }
  }
}

function foldLatDeg(rawLat: number): number {
  if (!Number.isFinite(rawLat)) {
    throw new Error("invalid factor");
  }
  if (rawLat >= -90 && rawLat <= 90) {
    return rawLat;
  }
  const k = Math.round(rawLat / 180);
  if (!Number.isFinite(k) || Math.abs(k) > Number.MAX_SAFE_INTEGER) {
    throw new Error("invalid factor");
  }
  const k180 = k * 180;
  const folded = Math.abs(k % 2) === 1 ? k180 - rawLat : rawLat - k180;
  if (!Number.isFinite(folded)) {
    throw new Error("invalid factor");
  }
  return Math.max(-90, Math.min(90, folded));
}

function scaleCoord(
  origLon: number,
  origLat: number,
  effOriginLon: number,
  originLat: number,
  factor: number
): [number, number] {
  // Exact coincident point: avoid 1-ULP floating-point drift
  if (origLon === effOriginLon && origLat === originLat) {
    return [origLon, origLat];
  }

  // Origin at North or South Pole: purely meridional scaling along each vertex's meridian
  if (Math.abs(originLat) >= 90 - POLE_LAT_EPS) {
    if (Math.abs(origLat - originLat) <= POLE_LAT_EPS) {
      return [origLon, originLat];
    }
    const rawLat = originLat + (origLat - originLat) * factor;
    return [origLon, foldLatDeg(rawLat)];
  }

  // Vertex at North or South Pole (with non-pole origin): purely meridional rhumb line
  if (Math.abs(origLat) >= 90 - POLE_LAT_EPS) {
    const rawLat = originLat + (origLat - originLat) * factor;
    return [effOriginLon, foldLatDeg(rawLat)];
  }

  const dLonDeg = origLon - effOriginLon;
  const phi1 = originLat * DEG_TO_RAD;
  const phi2 = origLat * DEG_TO_RAD;
  const deltaPhi = phi2 - phi1;
  const deltaLambda = dLonDeg * DEG_TO_RAD;
  const tanHalfPhi1 = Math.tan(phi1 / 2 + QUARTER_PI);
  const deltaPsi = Math.log(Math.tan(phi2 / 2 + QUARTER_PI) / tanHalfPhi1);
  const cosPhi1 = Math.cos(phi1);
  const qIn =
    Math.abs(deltaPsi) > DELTA_PSI_EPS ? deltaPhi / deltaPsi : cosPhi1;
  const deltaIn = Math.sqrt(
    deltaPhi * deltaPhi + qIn * qIn * deltaLambda * deltaLambda
  );
  const theta = Math.atan2(deltaLambda, deltaPsi);
  const deltaOut = deltaIn * factor;
  if (!Number.isFinite(deltaOut)) {
    throw new Error("invalid factor");
  }
  const outDeltaPhi = deltaOut * Math.cos(theta);
  const rawPhi = phi1 + outDeltaPhi;
  if (!Number.isFinite(rawPhi)) {
    throw new Error("invalid factor");
  }

  // Fast exact upstream rhumb path when safely inside non-wrapping, non-singular bounds
  if (Math.abs(dLonDeg) <= 180 && Math.abs(effOriginLon) <= 185) {
    if (Math.abs(rawPhi) < HALF_PI - POLE_RAD_EPS) {
      const outDeltaPsi = Math.log(
        Math.tan(rawPhi / 2 + QUARTER_PI) / tanHalfPhi1
      );
      const qOut =
        Math.abs(outDeltaPsi) > DELTA_PSI_EPS
          ? outDeltaPhi / outDeltaPsi
          : cosPhi1;
      const outDeltaLonDeg = ((deltaOut * Math.sin(theta)) / qOut) * RAD_TO_DEG;
      if (Math.abs(outDeltaLonDeg) < 175) {
        const originTuple: Position = [effOriginLon, originLat];
        const coordTuple: Position = [origLon, origLat];
        const originalDistance = rhumbDistance(originTuple, coordTuple);
        const bearing = rhumbBearing(originTuple, coordTuple);
        const newDistance = originalDistance * factor;
        if (!Number.isFinite(newDistance)) {
          throw new Error("invalid factor");
        }
        const newCoord = getCoords(
          rhumbDestination(originTuple, newDistance, bearing)
        );
        if (!Number.isFinite(newCoord[0]) || !Number.isFinite(newCoord[1])) {
          throw new Error("invalid factor");
        }
        return [newCoord[0], newCoord[1]];
      }
    } else if (
      Math.abs(rawPhi) > HALF_PI + POLE_RAD_EPS &&
      Math.abs(rawPhi) < 3 * HALF_PI - POLE_RAD_EPS
    ) {
      const reflectedPhi = rawPhi > 0 ? Math.PI - rawPhi : -Math.PI - rawPhi;
      if (Math.abs(reflectedPhi) < HALF_PI - POLE_RAD_EPS) {
        const originTuple: Position = [effOriginLon, originLat];
        const coordTuple: Position = [origLon, origLat];
        const originalDistance = rhumbDistance(originTuple, coordTuple);
        const bearing = rhumbBearing(originTuple, coordTuple);
        const newDistance = originalDistance * factor;
        if (!Number.isFinite(newDistance)) {
          throw new Error("invalid factor");
        }
        const newCoord = getCoords(
          rhumbDestination(originTuple, newDistance, bearing)
        );
        if (!Number.isFinite(newCoord[0]) || !Number.isFinite(newCoord[1])) {
          throw new Error("invalid factor");
        }
        return [newCoord[0], newCoord[1]];
      }
    }
  }

  // Continuous unwrapped and pole-safe rhumb scaling
  let outPhi: number;
  if (Math.abs(rawPhi) <= HALF_PI) {
    outPhi = rawPhi;
  } else {
    const k = Math.round(rawPhi / Math.PI);
    if (!Number.isFinite(k) || Math.abs(k) > Number.MAX_SAFE_INTEGER) {
      throw new Error("invalid factor");
    }
    const kPi = k * Math.PI;
    outPhi = Math.abs(k % 2) === 1 ? kPi - rawPhi : rawPhi - kPi;
    if (!Number.isFinite(outPhi)) {
      throw new Error("invalid factor");
    }
  }
  const atPole = Math.abs(outPhi) >= HALF_PI - POLE_RAD_EPS;
  const outLat = atPole
    ? outPhi > 0
      ? 90
      : -90
    : Math.max(-90, Math.min(90, outPhi * RAD_TO_DEG));

  let outLon: number;
  const sinTheta = Math.sin(theta);
  if (deltaLambda === 0 || Math.abs(sinTheta) < MERIDIONAL_EPS) {
    outLon = effOriginLon;
  } else if (atPole) {
    const qSafe = Math.cos((phi1 + outPhi) / 2);
    const outDeltaLambda =
      Math.abs(qSafe) >= POLE_RAD_EPS ? (deltaOut * sinTheta) / qSafe : 0;
    outLon = effOriginLon + outDeltaLambda * RAD_TO_DEG;
  } else {
    const outDeltaPsi = Math.log(
      Math.tan(outPhi / 2 + QUARTER_PI) / tanHalfPhi1
    );
    const phiNumerator =
      Math.abs(rawPhi) <= HALF_PI ? outDeltaPhi : outPhi - phi1;
    const qOut =
      Math.abs(outDeltaPsi) > DELTA_PSI_EPS
        ? phiNumerator / outDeltaPsi
        : cosPhi1;
    const outDeltaLambda = (deltaOut * sinTheta) / qOut;
    outLon = effOriginLon + outDeltaLambda * RAD_TO_DEG;
  }

  if (!Number.isFinite(outLon) || !Number.isFinite(outLat)) {
    throw new Error("invalid factor");
  }

  return [outLon, outLat];
}

function cloneBboxes(node: GeoJSON): void {
  if (Array.isArray(node.bbox)) {
    node.bbox = node.bbox.slice() as BBox;
  }
  if (node.type === "Feature") {
    if (node.geometry != null) {
      cloneBboxes(node.geometry);
    }
  } else if (node.type === "FeatureCollection") {
    for (let i = 0; i < node.features.length; i++) {
      cloneBboxes(node.features[i]);
    }
  } else if (node.type === "GeometryCollection") {
    for (let i = 0; i < node.geometries.length; i++) {
      cloneBboxes(node.geometries[i]);
    }
  }
}

function isAntimeridianBbox(rawBbox: unknown): boolean {
  if (
    !Array.isArray(rawBbox) ||
    (rawBbox.length !== 4 && rawBbox.length !== 6)
  ) {
    return false;
  }
  const west: unknown = rawBbox[0];
  const east: unknown = rawBbox.length === 6 ? rawBbox[3] : rawBbox[2];
  return (
    typeof west === "number" &&
    Number.isFinite(west) &&
    typeof east === "number" &&
    Number.isFinite(east) &&
    west > east &&
    west <= 180 &&
    east >= -180 &&
    west >= 0 &&
    east < 0
  );
}

function isPartsAntimeridianSplit(
  parts: PartInfo[],
  partIds: number[] | null,
  allInStdRange: boolean,
  allInWrappedRange: boolean,
  allAmBbox: boolean,
  minLon: number,
  maxLon: number,
  minLon360: number,
  maxLon360: number
): boolean {
  if (allInStdRange && allAmBbox) {
    return true;
  }
  if (!allInWrappedRange) {
    return false;
  }
  const span = maxLon - minLon;
  const span360 = maxLon360 - minLon360;
  if (span <= 180 || span360 >= 180) {
    return false;
  }
  let hasPosPart = false;
  let hasNegPart = false;
  const len = partIds === null ? parts.length : partIds.length;
  for (let i = 0; i < len; i++) {
    const p = partIds === null ? parts[i] : parts[partIds[i]];
    if (p.allNeg && p.allNonNeg) {
      continue;
    }
    if (!p.allNeg && !p.allNonNeg) {
      return false;
    }
    if (!allInStdRange) {
      if (p.allNonNeg && p.minLon > 180) {
        return false;
      }
      if (p.allNeg && p.maxLon < -180) {
        return false;
      }
    }
    if (p.allNeg) {
      hasNegPart = true;
    } else {
      hasPosPart = true;
    }
  }
  return hasPosPart && hasNegPart;
}

function isAntimeridianSplit(scan: ScanResult): boolean {
  return isPartsAntimeridianSplit(
    scan.parts,
    null,
    scan.allInStdRange,
    scan.allInWrappedRange,
    scan.allAmBbox,
    scan.minLon,
    scan.maxLon,
    scan.minLon360,
    scan.maxLon360
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertValidGeometryStructure(rootGeom: unknown): void {
  if (!isRecord(rootGeom)) {
    throw new Error("Invalid GeoJSON geometry");
  }
  const ancestors = new Set<object>();
  const stack: WalkFrame[] = [{ kind: "enter", geom: rootGeom }];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    if (frame.kind === "exit") {
      ancestors.delete(frame.gc);
      continue;
    }
    const geom = frame.geom;
    if (!isRecord(geom)) {
      throw new Error("Invalid GeoJSON geometry");
    }
    switch (geom.type) {
      case "Point":
      case "MultiPoint":
      case "LineString":
      case "MultiLineString":
      case "Polygon":
      case "MultiPolygon":
        if (!Array.isArray(geom.coordinates)) {
          throw new Error("Invalid GeoJSON coordinates: expected an array");
        }
        break;
      case "GeometryCollection": {
        if (ancestors.has(geom)) {
          throw new Error("Circular reference detected in GeometryCollection");
        }
        const geometries = geom.geometries;
        if (!Array.isArray(geometries)) {
          throw new Error(
            "Invalid GeometryCollection: geometries must be an array"
          );
        }
        ancestors.add(geom);
        stack.push({ kind: "exit", gc: geom });
        for (let i = geometries.length - 1; i >= 0; i--) {
          if (!(i in geometries)) {
            throw new Error(
              "Invalid GeometryCollection: sparse geometries array"
            );
          }
          stack.push({ kind: "enter", geom: geometries[i] });
        }
        break;
      }
      default:
        throw new Error("unknown GeoJSON type");
    }
  }
}

function assertValidStructure(root: unknown): void {
  if (!isRecord(root)) {
    throw new Error("geojson must be a GeoJSON object");
  }
  if (root.type === "FeatureCollection") {
    const features = root.features;
    if (!Array.isArray(features)) {
      throw new Error("Invalid FeatureCollection: features must be an array");
    }
    for (let i = 0; i < features.length; i++) {
      if (!(i in features)) {
        throw new Error("Invalid FeatureCollection: sparse features array");
      }
      const feat: unknown = features[i];
      if (!isRecord(feat) || feat.type !== "Feature") {
        throw new Error("Invalid GeoJSON Feature");
      }
      if (feat.geometry === undefined) {
        throw new Error("Invalid GeoJSON Feature: missing geometry");
      }
      if (feat.geometry !== null) {
        assertValidGeometryStructure(feat.geometry);
      }
    }
    return;
  }
  if (root.type === "Feature") {
    if (root.geometry === undefined) {
      throw new Error("Invalid GeoJSON Feature: missing geometry");
    }
    if (root.geometry !== null) {
      assertValidGeometryStructure(root.geometry);
    }
    return;
  }
  assertValidGeometryStructure(root);
}

function validatePosition(pos: unknown): asserts pos is Position {
  if (!Array.isArray(pos) || pos.length < 2) {
    throw new Error("coordinates must contain finite numbers");
  }
  if (!(0 in pos) || !(1 in pos)) {
    throw new Error("coordinates must contain finite numbers");
  }
  const lon: unknown = pos[0];
  const lat: unknown = pos[1];
  if (
    typeof lon !== "number" ||
    !Number.isFinite(lon) ||
    typeof lat !== "number" ||
    !Number.isFinite(lat)
  ) {
    throw new Error("coordinates must contain finite numbers");
  }
  if (Math.abs(lat) > 90) {
    throw new Error("latitude must be between -90 and 90");
  }
  for (let i = 2; i < pos.length; i++) {
    if (!(i in pos)) {
      throw new Error("coordinates must contain finite numbers");
    }
    const extra: unknown = pos[i];
    if (typeof extra !== "number" || !Number.isFinite(extra)) {
      throw new Error("coordinates must contain finite numbers");
    }
  }
}

function scanGeoJSON(root: GeoJSON): ScanResult {
  const scan: ScanResult = {
    entries: [],
    parts: [],
    groups: [],
    allInStdRange: true,
    allInWrappedRange: true,
    allAmBbox: true,
    minLon: Infinity,
    maxLon: -Infinity,
    minLat: Infinity,
    maxLat: -Infinity,
    minLon360: Infinity,
    maxLon360: -Infinity,
    centroidLonOffsetSum: 0,
    centroidLatSum: 0,
    centroidCount: 0,
  };
  const seen = new Set<Position>();

  const startGroup = (): number => {
    const id = scan.groups.length;
    scan.groups.push({
      partIds: [],
      allInStdRange: true,
      allInWrappedRange: true,
      allAmBbox: true,
      hasCoords: false,
      minLon: Infinity,
      maxLon: -Infinity,
      minLon360: Infinity,
      maxLon360: -Infinity,
    });
    return id;
  };

  const startPart = (groupId: number, amBbox: boolean): number => {
    const id = scan.parts.length;
    scan.parts.push({
      groupId,
      allNeg: true,
      allNonNeg: true,
      allInStdRange: true,
      amBbox,
      minLon: Infinity,
      maxLon: -Infinity,
      minLon360: Infinity,
      maxLon360: -Infinity,
      entryIndices: [],
    });
    scan.groups[groupId].partIds.push(id);
    return id;
  };

  const recordPosition = (
    rawPos: unknown,
    partId: number,
    includeInCentroid: boolean
  ): void => {
    validatePosition(rawPos);
    const lon = rawPos[0];
    const lat = rawPos[1];
    const lon360 = lon < 0 ? lon + 360 : lon;

    const part = scan.parts[partId];
    const grp = scan.groups[part.groupId];
    if (lon < 0) {
      part.allNonNeg = false;
    } else {
      part.allNeg = false;
    }
    if (lon < part.minLon) part.minLon = lon;
    if (lon > part.maxLon) part.maxLon = lon;
    if (lon360 < part.minLon360) part.minLon360 = lon360;
    if (lon360 > part.maxLon360) part.maxLon360 = lon360;

    if (lon < -180 || lon > 180) {
      part.allInStdRange = false;
      grp.allInStdRange = false;
      scan.allInStdRange = false;
    }
    if (lon <= -360 || lon >= 360) {
      grp.allInWrappedRange = false;
      scan.allInWrappedRange = false;
    }
    if (!part.amBbox) {
      grp.allAmBbox = false;
      scan.allAmBbox = false;
    }
    grp.hasCoords = true;
    if (lon < grp.minLon) grp.minLon = lon;
    if (lon > grp.maxLon) grp.maxLon = lon;
    if (lon360 < grp.minLon360) grp.minLon360 = lon360;
    if (lon360 > grp.maxLon360) grp.maxLon360 = lon360;

    if (lon < scan.minLon) scan.minLon = lon;
    if (lon > scan.maxLon) scan.maxLon = lon;
    if (lat < scan.minLat) scan.minLat = lat;
    if (lat > scan.maxLat) scan.maxLat = lat;
    if (lon360 < scan.minLon360) scan.minLon360 = lon360;
    if (lon360 > scan.maxLon360) scan.maxLon360 = lon360;

    if (includeInCentroid) {
      scan.centroidLonOffsetSum += lon < 0 ? lon + 180 : lon - 180;
      scan.centroidLatSum += lat;
      scan.centroidCount += 1;
    }

    if (!seen.has(rawPos)) {
      seen.add(rawPos);
      const entryIndex = scan.entries.length;
      scan.entries.push({ pos: rawPos, origLon: lon, origLat: lat, partId });
      part.entryIndices.push(entryIndex);
    }
  };

  const scanRing = (ring: unknown, partId: number): void => {
    if (!Array.isArray(ring)) {
      throw new Error("Invalid GeoJSON coordinates: expected an array");
    }
    const len = ring.length;
    if (len === 0) return;
    let isClosed = false;
    if (len >= 2) {
      if (!(0 in ring) || !(len - 1 in ring)) {
        throw new Error("coordinates must contain finite numbers");
      }
      const first: unknown = ring[0];
      const last: unknown = ring[len - 1];
      validatePosition(first);
      validatePosition(last);
      isClosed = first[0] === last[0] && first[1] === last[1];
    }
    for (let i = 0; i < len; i++) {
      if (!(i in ring)) {
        throw new Error("coordinates must contain finite numbers");
      }
      const includeInCentroid = !(isClosed && i === len - 1);
      recordPosition(ring[i], partId, includeInCentroid);
    }
  };

  const scanPolygonRings = (
    rings: unknown,
    groupId: number,
    amBbox: boolean
  ): void => {
    if (!Array.isArray(rings)) {
      throw new Error("Invalid GeoJSON coordinates: expected an array");
    }
    if (rings.length === 0) return;
    const partId = startPart(groupId, amBbox);
    for (let r = 0; r < rings.length; r++) {
      if (!(r in rings)) {
        throw new Error("coordinates must contain finite numbers");
      }
      scanRing(rings[r], partId);
    }
  };

  const scanLine = (
    coords: unknown,
    groupId: number,
    amBbox: boolean
  ): void => {
    if (!Array.isArray(coords)) {
      throw new Error("Invalid GeoJSON coordinates: expected an array");
    }
    if (coords.length === 0) return;
    const partId = startPart(groupId, amBbox);
    for (let i = 0; i < coords.length; i++) {
      if (!(i in coords)) {
        throw new Error("coordinates must contain finite numbers");
      }
      recordPosition(coords[i], partId, true);
    }
  };

  const scanGeometry = (
    rootGeom: Geometry,
    inheritedAmBbox: boolean,
    inheritedGroupId: number
  ): void => {
    const stack: Array<{
      geom: Geometry;
      amBbox: boolean;
      groupId: number;
    }> = [
      {
        geom: rootGeom,
        amBbox: inheritedAmBbox,
        groupId: inheritedGroupId,
      },
    ];
    while (stack.length > 0) {
      const frame = stack.pop();
      if (!frame) continue;
      const geom = frame.geom;
      const geomAm = frame.amBbox || isAntimeridianBbox(geom.bbox);
      switch (geom.type) {
        case "Point": {
          if (geom.coordinates.length > 0) {
            const groupId = frame.groupId >= 0 ? frame.groupId : startGroup();
            const partId = startPart(groupId, geomAm);
            recordPosition(geom.coordinates, partId, true);
          }
          break;
        }
        case "MultiPoint": {
          if (geom.coordinates.length > 0) {
            const groupId = frame.groupId >= 0 ? frame.groupId : startGroup();
            for (let i = 0; i < geom.coordinates.length; i++) {
              if (!(i in geom.coordinates)) {
                throw new Error("coordinates must contain finite numbers");
              }
              const partId = startPart(groupId, geomAm);
              recordPosition(geom.coordinates[i], partId, true);
            }
          }
          break;
        }
        case "LineString": {
          if (geom.coordinates.length > 0) {
            const groupId = frame.groupId >= 0 ? frame.groupId : startGroup();
            scanLine(geom.coordinates, groupId, geomAm);
          }
          break;
        }
        case "MultiLineString": {
          if (geom.coordinates.length > 0) {
            const groupId = frame.groupId >= 0 ? frame.groupId : startGroup();
            for (let i = 0; i < geom.coordinates.length; i++) {
              if (!(i in geom.coordinates)) {
                throw new Error("coordinates must contain finite numbers");
              }
              scanLine(geom.coordinates[i], groupId, geomAm);
            }
          }
          break;
        }
        case "Polygon": {
          if (geom.coordinates.length > 0) {
            const groupId = frame.groupId >= 0 ? frame.groupId : startGroup();
            scanPolygonRings(geom.coordinates, groupId, geomAm);
          }
          break;
        }
        case "MultiPolygon": {
          if (geom.coordinates.length > 0) {
            const groupId = frame.groupId >= 0 ? frame.groupId : startGroup();
            for (let i = 0; i < geom.coordinates.length; i++) {
              if (!(i in geom.coordinates)) {
                throw new Error("coordinates must contain finite numbers");
              }
              scanPolygonRings(geom.coordinates[i], groupId, geomAm);
            }
          }
          break;
        }
        case "GeometryCollection": {
          const childGroupId =
            frame.groupId >= 0 ? frame.groupId : geomAm ? startGroup() : -1;
          for (let i = geom.geometries.length - 1; i >= 0; i--) {
            stack.push({
              geom: geom.geometries[i],
              amBbox: geomAm,
              groupId: childGroupId,
            });
          }
          break;
        }
        default: {
          throw new Error("unknown GeoJSON type");
        }
      }
    }
  };

  const rootAm = isAntimeridianBbox(root.bbox);
  if (root.type === "FeatureCollection") {
    for (let i = 0; i < root.features.length; i++) {
      const feat = root.features[i];
      if (feat && feat.geometry != null) {
        const featAm = rootAm || isAntimeridianBbox(feat.bbox);
        const featGroupId = featAm ? startGroup() : -1;
        scanGeometry(feat.geometry, featAm, featGroupId);
      }
    }
  } else if (root.type === "Feature") {
    if (root.geometry != null) {
      const featGroupId = rootAm ? startGroup() : -1;
      scanGeometry(root.geometry, rootAm, featGroupId);
    }
  } else {
    scanGeometry(root, false, -1);
  }

  if (scan.entries.length === 0) {
    scan.allAmBbox = false;
  }

  if (scan.minLon === 0) scan.minLon = 0;
  if (scan.maxLon === 0) scan.maxLon = 0;
  if (scan.minLat === 0) scan.minLat = 0;
  if (scan.maxLat === 0) scan.maxLat = 0;

  return scan;
}

export { transformScale };
export default transformScale;
