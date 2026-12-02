import { BBox, GeoJSON, Geometry, GeometryCollection, Position } from "geojson";
import { centroid } from "@turf/centroid";
import { clone } from "@turf/clone";
import { getCoord } from "@turf/invariant";
import { isObject, removeBbox, Coord } from "@turf/helpers";

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const HALF_PI = Math.PI / 2;
const QUARTER_PI = Math.PI / 4;
const POLE_LAT_EPS = 1e-12;
const POLE_RAD_EPS = 1e-10;
const MERIDIONAL_EPS = 1e-11;
const DELTA_PSI_EPS = 1e-11;

interface PositionEntry {
  pos: Position;
  origLon: number;
  origLat: number;
  partId: number;
}

interface PartInfo {
  allNeg: boolean;
  allNonNeg: boolean;
}

interface ScanResult {
  entries: PositionEntry[];
  parts: PartInfo[];
  allInStdRange: boolean;
  minLon: number;
  maxLon: number;
  minLon360: number;
  maxLon360: number;
  centroidLon360Sum: number;
  centroidLatSum: number;
  centroidCount: number;
}

/**
 * Rotates any geojson Feature or Geometry of a specified angle, around its `centroid` or a given `pivot` point.
 *
 * @function
 * @param {GeoJSON} geojson object to be rotated
 * @param {number} angle of rotation in decimal degrees, positive clockwise
 * @param {Object} [options={}] Optional parameters
 * @param {Coord} [options.pivot='centroid'] point around which the rotation will be performed
 * @param {boolean} [options.mutate=false] allows GeoJSON input to be mutated (significant performance increase if true)
 * @returns {GeoJSON} the rotated GeoJSON feature
 * @example
 * const poly = turf.polygon([[[0,29],[3.5,29],[2.5,32],[0,29]]]);
 * const options = {pivot: [0, 25]};
 * const rotatedPoly = turf.transformRotate(poly, 10, options);
 *
 * //addToMap
 * const addToMap = [poly, rotatedPoly];
 * rotatedPoly.properties = {stroke: '#F00', 'stroke-width': 4};
 */
function transformRotate<T extends GeoJSON | GeometryCollection>(
  geojson: T,
  angle: number,
  options?: {
    pivot?: Coord;
    mutate?: boolean;
  }
): T {
  // Input validation
  if (!geojson) throw new Error("geojson is required");
  if (!isObject(geojson)) throw new Error("geojson must be a GeoJSON object");

  if (angle === undefined || angle === null || Number.isNaN(angle)) {
    throw new Error("angle is required");
  }
  if (typeof angle !== "number" || !Number.isFinite(angle)) {
    throw new Error("angle must be a finite number");
  }

  if (options !== undefined && !isObject(options)) {
    throw new Error("options is invalid");
  }
  const opts = options ?? {};
  const mutate = opts.mutate === true;

  let explicitPivot: [number, number] | null = null;
  if (opts.pivot !== undefined && opts.pivot !== null) {
    const rawPivot = getCoord(opts.pivot);
    if (
      typeof rawPivot[0] !== "number" ||
      !Number.isFinite(rawPivot[0]) ||
      typeof rawPivot[1] !== "number" ||
      !Number.isFinite(rawPivot[1])
    ) {
      throw new Error("pivot coordinates must be finite numbers");
    }
    if (Math.abs(rawPivot[1]) > 90) {
      throw new Error("pivot latitude must be between -90 and 90");
    }
    explicitPivot = [rawPivot[0], rawPivot[1]];
  }

  // Clone geojson to avoid side effects when mutate !== true
  const result: T = mutate ? geojson : clone(geojson);

  // Scan and validate all positions before shortcutting or mutating
  const scan = scanGeoJSON(result);

  // Shortcut no-rotation (0, -0, 360, -360, ...)
  const normAngle = angle % 360;
  if (normAngle === 0) {
    if (!mutate) {
      cloneBboxes(result);
    }
    return result;
  }

  if (scan.entries.length === 0) {
    removeBbox(result);
    return result;
  }

  const antimeridianSplit = isAntimeridianSplit(result, scan);
  const partShifts = computePartShifts(scan.parts, antimeridianSplit);

  // Resolve pivot coordinate (unwrap to [0, 360) cluster if antimeridian-split)
  let pivotLon: number;
  let pivotLat: number;
  if (explicitPivot !== null) {
    pivotLon = explicitPivot[0];
    pivotLat = explicitPivot[1];
    if (antimeridianSplit) {
      const center360 = (scan.minLon360 + scan.maxLon360) / 2;
      if (Math.abs(center360 - pivotLon) > 180) {
        pivotLon += Math.round((center360 - pivotLon) / 360) * 360;
      }
    }
  } else if (antimeridianSplit) {
    pivotLon = scan.centroidLon360Sum / scan.centroidCount;
    pivotLat = scan.centroidLatSum / scan.centroidCount;
  } else {
    const c = centroid(result).geometry.coordinates;
    pivotLon = c[0];
    pivotLat = c[1];
  }

  // Regime 1: Pivot at North or South Pole — exact rigid meridian rotation
  if (Math.abs(pivotLat) >= 90 - POLE_LAT_EPS) {
    const lonDelta = pivotLat > 0 ? -normAngle : normAngle;
    for (let i = 0; i < scan.entries.length; i++) {
      const entry = scan.entries[i];
      if (
        scan.entries.length === 1 &&
        Math.abs(entry.origLat - pivotLat) <= POLE_LAT_EPS
      ) {
        continue;
      }
      const workLon = unwrapLon(entry, antimeridianSplit, partShifts);
      entry.pos[0] = workLon + lonDelta - partShifts[entry.partId];
      entry.pos[1] = entry.origLat;
    }
    removeBbox(result);
    return result;
  }

  // Regime 2: Standard rhumb-line rotation (buffered so polar crossing can cleanly fall back)
  const count = scan.entries.length;
  const outLons = new Float64Array(count);
  const outLats = new Float64Array(count);
  const phi1 = pivotLat * DEG_TO_RAD;
  const tanHalfPhi1 = Math.tan(phi1 / 2 + QUARTER_PI);
  const cosPhi1 = Math.cos(phi1);
  const angleRad = normAngle * DEG_TO_RAD;
  let crossesPole = false;

  for (let i = 0; i < count; i++) {
    const entry = scan.entries[i];
    const workLon = unwrapLon(entry, antimeridianSplit, partShifts);
    const lat = entry.origLat;

    if (workLon === pivotLon && lat === pivotLat) {
      outLons[i] = entry.origLon;
      outLats[i] = lat;
      continue;
    }

    let initialTheta: number;
    let delta: number;

    if (lat >= 90) {
      initialTheta = 0;
      delta = HALF_PI - phi1;
    } else if (lat <= -90) {
      initialTheta = Math.PI;
      delta = phi1 + HALF_PI;
    } else {
      const phi2 = lat * DEG_TO_RAD;
      const deltaPhi = phi2 - phi1;
      let dLonDeg = workLon - pivotLon;
      if (dLonDeg > 180 || dLonDeg < -180) {
        dLonDeg = ((((dLonDeg + 180) % 360) + 360) % 360) - 180;
      }
      const deltaLambda = dLonDeg * DEG_TO_RAD;
      const deltaPsi = Math.log(Math.tan(phi2 / 2 + QUARTER_PI) / tanHalfPhi1);
      initialTheta = Math.atan2(deltaLambda, deltaPsi);
      const q =
        Math.abs(deltaPsi) > DELTA_PSI_EPS ? deltaPhi / deltaPsi : cosPhi1;
      delta = Math.sqrt(
        deltaPhi * deltaPhi + q * q * deltaLambda * deltaLambda
      );
    }

    const finalTheta = initialTheta + angleRad;
    const outDeltaPhi = delta * Math.cos(finalTheta);
    const outPhi = phi1 + outDeltaPhi;

    if (Math.abs(outPhi) > HALF_PI + POLE_LAT_EPS) {
      crossesPole = true;
      break;
    }

    if (Math.abs(outPhi) >= HALF_PI - POLE_RAD_EPS) {
      if (Math.abs(Math.sin(finalTheta)) < MERIDIONAL_EPS) {
        outLons[i] = pivotLon - partShifts[entry.partId];
        outLats[i] = outPhi > 0 ? 90 : -90;
        continue;
      }
      crossesPole = true;
      break;
    }

    const outDeltaPsi = Math.log(
      Math.tan(outPhi / 2 + QUARTER_PI) / tanHalfPhi1
    );
    const outQ =
      Math.abs(outDeltaPsi) > DELTA_PSI_EPS
        ? outDeltaPhi / outDeltaPsi
        : cosPhi1;
    const outDeltaLambda = (delta * Math.sin(finalTheta)) / outQ;
    const outLon = pivotLon + outDeltaLambda * RAD_TO_DEG;
    const outLat = outPhi * RAD_TO_DEG;

    if (
      !Number.isFinite(outLon) ||
      !Number.isFinite(outLat) ||
      Math.abs(outDeltaLambda) > 2 * Math.PI ||
      (Math.abs(outDeltaLambda) > Math.PI && Math.abs(outPhi) > 80 * DEG_TO_RAD)
    ) {
      crossesPole = true;
      break;
    }

    outLons[i] = outLon - partShifts[entry.partId];
    outLats[i] = outLat;
  }

  // Regime 3: Polar-crossing safe orientation-preserving affine rotation
  // Preserves planar topology, ring winding, and hole containment strictly within (-90, 90).
  if (crossesPole) {
    let workLonSum = 0;
    let latSum = 0;
    for (let i = 0; i < count; i++) {
      workLonSum += unwrapLon(scan.entries[i], antimeridianSplit, partShifts);
      latSum += scan.entries[i].origLat;
    }
    const meanWorkLon = workLonSum / count;
    const meanLat = latSum / count;
    const baseShift = Math.round((meanWorkLon - pivotLon) / 360) * 360;

    const cosScale = Math.max(
      Math.cos(phi1),
      Math.cos(meanLat * DEG_TO_RAD),
      1e-2
    );
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    const rxArr = new Float64Array(count);
    const ryArr = new Float64Array(count);

    let maxInputLonOffset = 0;
    let minRy = Infinity;
    let maxRy = -Infinity;

    for (let i = 0; i < count; i++) {
      const entry = scan.entries[i];
      const workLon = unwrapLon(entry, antimeridianSplit, partShifts);
      const dLon = workLon - baseShift - pivotLon;
      const absDLon = Math.abs(dLon);
      if (absDLon > maxInputLonOffset) {
        maxInputLonOffset = absDLon;
      }
      const dx = dLon * cosScale;
      const dy = entry.origLat - pivotLat;
      const rx = dx * cosA + dy * sinA;
      const ry = -dx * sinA + dy * cosA;
      rxArr[i] = rx;
      ryArr[i] = ry;
      if (ry < minRy) minRy = ry;
      if (ry > maxRy) maxRy = ry;
    }

    const limitLat = 90 - 1e-6;
    const rySpan = maxRy - minRy;
    let scale = rySpan > 2 * limitLat ? (2 * limitLat) / rySpan : 1;

    const maxLonDelta = Math.max(180, maxInputLonOffset);
    for (let i = 0; i < count; i++) {
      const lonExcursion = Math.abs(rxArr[i]) / cosScale;
      if (lonExcursion > maxLonDelta) {
        scale = Math.min(scale, maxLonDelta / lonExcursion);
      }
    }

    const minOutLat = pivotLat + scale * minRy;
    const maxOutLat = pivotLat + scale * maxRy;
    let latShift = 0;
    if (maxOutLat > limitLat) {
      latShift = limitLat - maxOutLat;
    } else if (minOutLat < -limitLat) {
      latShift = -limitLat - minOutLat;
    }

    for (let i = 0; i < count; i++) {
      const entry = scan.entries[i];
      entry.pos[0] =
        pivotLon + (scale * rxArr[i]) / cosScale - partShifts[entry.partId];
      entry.pos[1] = pivotLat + scale * ryArr[i] + latShift;
    }
  } else {
    for (let i = 0; i < count; i++) {
      const pos = scan.entries[i].pos;
      pos[0] = outLons[i];
      pos[1] = outLats[i];
    }
  }

  removeBbox(result);
  return result;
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

function unwrapLon(
  entry: PositionEntry,
  antimeridianSplit: boolean,
  partShifts: number[]
): number {
  if (!antimeridianSplit) {
    return entry.origLon;
  }
  const shift = partShifts[entry.partId];
  if (shift !== 0) {
    return entry.origLon + shift;
  }
  return entry.origLon < 0 ? entry.origLon + 360 : entry.origLon;
}

function hasAntimeridianBbox(geojson: GeoJSON): boolean {
  const b = geojson.bbox;
  if (!Array.isArray(b)) {
    return false;
  }
  if (b.length === 4) {
    return b[0] > b[2];
  }
  if (b.length === 6) {
    return b[0] > b[3];
  }
  return false;
}

function isAntimeridianSplit(geojson: GeoJSON, scan: ScanResult): boolean {
  if (!scan.allInStdRange) {
    return false;
  }
  const span = scan.maxLon - scan.minLon;
  const span360 = scan.maxLon360 - scan.minLon360;
  if (span <= 180 || span360 >= 180) {
    return false;
  }
  if (hasAntimeridianBbox(geojson)) {
    return true;
  }
  let hasPosPart = false;
  let hasNegPart = false;
  for (let i = 0; i < scan.parts.length; i++) {
    const p = scan.parts[i];
    if (p.allNeg && p.allNonNeg) {
      continue;
    }
    if (!p.allNeg && !p.allNonNeg) {
      // A single ring or line spans across 0° longitude — not an RFC 7946 split.
      return false;
    }
    if (p.allNeg) {
      hasNegPart = true;
    } else {
      hasPosPart = true;
    }
  }
  return hasPosPart && hasNegPart;
}

function computePartShifts(
  parts: PartInfo[],
  antimeridianSplit: boolean
): number[] {
  const shifts = new Array<number>(parts.length).fill(0);
  if (!antimeridianSplit) {
    return shifts;
  }
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].allNeg && !parts[i].allNonNeg) {
      shifts[i] = 360;
    }
  }
  return shifts;
}

function validatePosition(pos: Position): void {
  if (
    !Array.isArray(pos) ||
    pos.length < 2 ||
    typeof pos[0] !== "number" ||
    !Number.isFinite(pos[0]) ||
    typeof pos[1] !== "number" ||
    !Number.isFinite(pos[1])
  ) {
    throw new Error("coordinates must contain finite numbers");
  }
  if (Math.abs(pos[1]) > 90) {
    throw new Error("latitude must be between -90 and 90");
  }
}

function scanGeoJSON(root: GeoJSON): ScanResult {
  const scan: ScanResult = {
    entries: [],
    parts: [],
    allInStdRange: true,
    minLon: Infinity,
    maxLon: -Infinity,
    minLon360: Infinity,
    maxLon360: -Infinity,
    centroidLon360Sum: 0,
    centroidLatSum: 0,
    centroidCount: 0,
  };
  const seen = new Set<Position>();

  const startPart = (): number => {
    const id = scan.parts.length;
    scan.parts.push({ allNeg: true, allNonNeg: true });
    return id;
  };

  const recordPosition = (
    pos: Position,
    partId: number,
    includeInCentroid: boolean
  ): void => {
    validatePosition(pos);
    const lon = pos[0];
    const lat = pos[1];
    const lon360 = lon < 0 ? lon + 360 : lon;

    const part = scan.parts[partId];
    if (lon < 0) {
      part.allNonNeg = false;
    } else {
      part.allNeg = false;
    }

    if (lon < -180 || lon > 180) {
      scan.allInStdRange = false;
    }
    if (lon < scan.minLon) scan.minLon = lon;
    if (lon > scan.maxLon) scan.maxLon = lon;
    if (lon360 < scan.minLon360) scan.minLon360 = lon360;
    if (lon360 > scan.maxLon360) scan.maxLon360 = lon360;

    if (includeInCentroid) {
      scan.centroidLon360Sum += lon360;
      scan.centroidLatSum += lat;
      scan.centroidCount += 1;
    }

    if (!seen.has(pos)) {
      seen.add(pos);
      scan.entries.push({ pos, origLon: lon, origLat: lat, partId });
    }
  };

  const scanRing = (ring: Position[], partId: number): void => {
    const len = ring.length;
    if (len === 0) return;
    let isClosed = false;
    if (len >= 2) {
      validatePosition(ring[0]);
      validatePosition(ring[len - 1]);
      isClosed =
        ring[0][0] === ring[len - 1][0] && ring[0][1] === ring[len - 1][1];
    }
    for (let i = 0; i < len; i++) {
      const includeInCentroid = !(isClosed && i === len - 1);
      recordPosition(ring[i], partId, includeInCentroid);
    }
  };

  const scanPolygonRings = (rings: Position[][]): void => {
    if (rings.length === 0) return;
    const partId = startPart();
    for (let r = 0; r < rings.length; r++) {
      scanRing(rings[r], partId);
    }
  };

  const scanLine = (coords: Position[]): void => {
    if (coords.length === 0) return;
    const partId = startPart();
    for (let i = 0; i < coords.length; i++) {
      recordPosition(coords[i], partId, true);
    }
  };

  const scanGeometry = (rootGeom: Geometry): void => {
    const stack: Geometry[] = [rootGeom];
    while (stack.length > 0) {
      const geom = stack.pop();
      if (!geom) continue;
      switch (geom.type) {
        case "Point": {
          if (geom.coordinates.length > 0) {
            const partId = startPart();
            recordPosition(geom.coordinates, partId, true);
          }
          break;
        }
        case "MultiPoint": {
          for (let i = 0; i < geom.coordinates.length; i++) {
            const partId = startPart();
            recordPosition(geom.coordinates[i], partId, true);
          }
          break;
        }
        case "LineString": {
          scanLine(geom.coordinates);
          break;
        }
        case "MultiLineString": {
          for (let i = 0; i < geom.coordinates.length; i++) {
            scanLine(geom.coordinates[i]);
          }
          break;
        }
        case "Polygon": {
          scanPolygonRings(geom.coordinates);
          break;
        }
        case "MultiPolygon": {
          for (let i = 0; i < geom.coordinates.length; i++) {
            scanPolygonRings(geom.coordinates[i]);
          }
          break;
        }
        case "GeometryCollection": {
          for (let i = geom.geometries.length - 1; i >= 0; i--) {
            stack.push(geom.geometries[i]);
          }
          break;
        }
        default: {
          throw new Error("unknown GeoJSON type");
        }
      }
    }
  };

  if (root.type === "FeatureCollection") {
    for (let i = 0; i < root.features.length; i++) {
      const feat = root.features[i];
      if (feat && feat.geometry != null) {
        scanGeometry(feat.geometry);
      }
    }
  } else if (root.type === "Feature") {
    if (root.geometry != null) {
      scanGeometry(root.geometry);
    }
  } else {
    scanGeometry(root);
  }

  return scan;
}

export { transformRotate };
export default transformRotate;
