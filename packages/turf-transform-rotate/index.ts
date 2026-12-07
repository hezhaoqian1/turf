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
const POLE_DEG_EPS = POLE_RAD_EPS * RAD_TO_DEG;
const DELTA_PSI_EPS = 1e-11;
const POLE_RXY_EPS = 1e-15;
const RING_CLOSURE_EPS = 1e-6;
const SEG_EPS = 1e-12;
const NEAR_POLAR_PIVOT_RAD = 80 * DEG_TO_RAD;
const HIGH_LAT_WRAP_RAD = 80 * DEG_TO_RAD;

type PartKind = "point" | "line" | "polygon";

interface PositionEntry {
  pos: Position;
  origLon: number;
  origLat: number;
  partId: number;
}

interface PartInfo {
  kind: PartKind;
  unitId: number;
  allNeg: boolean;
  allNonNeg: boolean;
  amBbox: boolean;
  entryIndices: number[];
  rings: number[][];
}

interface UnitInfo {
  partIds: number[];
}

interface ScanResult {
  entries: PositionEntry[];
  parts: PartInfo[];
  units: UnitInfo[];
  allInStdRange: boolean;
  minLon: number;
  maxLon: number;
  minLon360: number;
  maxLon360: number;
  centroidLon360Sum: number;
  centroidLatSum: number;
  centroidCount: number;
}

interface EdgeSegment {
  ring: number;
  edge: number;
  ringEdgeCount: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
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

  const count = scan.entries.length;
  if (count === 0) {
    removeBbox(result);
    return result;
  }

  const antimeridianSplit = isAntimeridianSplit(scan);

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

  const outLons = new Float64Array(count);
  const outLats = new Float64Array(count);

  // Regime 1: Pivot at North or South Pole — exact rigid meridian rotation
  if (Math.abs(pivotLat) >= 90 - POLE_LAT_EPS) {
    const lonDelta = pivotLat > 0 ? -normAngle : normAngle;
    for (let i = 0; i < count; i++) {
      const entry = scan.entries[i];
      if (count === 1 && Math.abs(entry.origLat - pivotLat) <= POLE_LAT_EPS) {
        outLons[i] = entry.origLon;
        outLats[i] = entry.origLat;
        continue;
      }
      outLons[i] = getWorkLon(entry, antimeridianSplit) + lonDelta;
      outLats[i] = entry.origLat;
    }
    if (antimeridianSplit) {
      for (let p = 0; p < scan.parts.length; p++) {
        recenterPart(scan.parts[p], outLons);
      }
    }
    writeOutputs(scan.entries, outLons, outLats);
    removeBbox(result);
    return result;
  }

  // Precompute shared constants for Regime 2 (rhumb) and Regime 3 (3D spherical / planar fallback)
  const phi1 = pivotLat * DEG_TO_RAD;
  const absPhi1 = Math.abs(phi1);
  const tanHalfPhi1 = Math.tan(phi1 / 2 + QUARTER_PI);
  const cosPhi1 = Math.cos(phi1);
  const angleRad = normAngle * DEG_TO_RAD;
  const pivLam = pivotLon * DEG_TO_RAD;
  const kx = cosPhi1 * Math.cos(pivLam);
  const ky = cosPhi1 * Math.sin(pivLam);
  const kz = Math.sin(phi1);
  const cosA = exactCosDeg(normAngle, angleRad);
  const sinA = exactSinDeg(normAngle, angleRad);

  // Use one consistent rotation model across all units so shared vertices never
  // tear between rhumb (Regime 2) and 3D spherical Rodrigues (Regime 3A).
  // Keep Regime 3B planar fallback per-unit so a pole-enclosing polygon cannot
  // contaminate sibling units.
  let allRhumbOk = absPhi1 < NEAR_POLAR_PIVOT_RAD;
  if (allRhumbOk) {
    for (let u = 0; u < scan.units.length; u++) {
      if (
        !tryRhumbUnit(
          scan.units[u],
          scan,
          antimeridianSplit,
          pivotLon,
          pivotLat,
          phi1,
          tanHalfPhi1,
          cosPhi1,
          angleRad,
          outLons,
          outLats
        )
      ) {
        allRhumbOk = false;
        break;
      }
    }
  }

  if (allRhumbOk) {
    if (antimeridianSplit) {
      for (let p = 0; p < scan.parts.length; p++) {
        recenterPart(scan.parts[p], outLons);
      }
    }
  } else {
    for (let u = 0; u < scan.units.length; u++) {
      const unit = scan.units[u];

      // Regime 3A: Exact 3D spherical rotation (Rodrigues) with continuous ring unwrapping
      if (
        tryRodriguesUnit(
          unit,
          scan,
          antimeridianSplit,
          pivotLon,
          pivotLat,
          kx,
          ky,
          kz,
          cosA,
          sinA,
          outLons,
          outLats
        )
      ) {
        continue;
      }

      // Regime 3B: Per-unit orientation-preserving planar fallback for pole-enclosing
      // or topologically folded polygons strictly within (-90, 90)
      applyPlanarFallbackUnit(
        unit,
        scan,
        antimeridianSplit,
        pivotLon,
        pivotLat,
        phi1,
        cosA,
        sinA,
        outLons,
        outLats
      );
      if (antimeridianSplit) {
        for (let k = 0; k < unit.partIds.length; k++) {
          recenterPart(scan.parts[unit.partIds[k]], outLons);
        }
      }
    }
  }

  writeOutputs(scan.entries, outLons, outLats);
  removeBbox(result);
  return result;
}

function exactCosDeg(normAngle: number, angleRad: number): number {
  if (
    normAngle === 90 ||
    normAngle === -90 ||
    normAngle === 270 ||
    normAngle === -270
  ) {
    return 0;
  }
  if (normAngle === 180 || normAngle === -180) {
    return -1;
  }
  return Math.cos(angleRad);
}

function exactSinDeg(normAngle: number, angleRad: number): number {
  if (normAngle === 180 || normAngle === -180) {
    return 0;
  }
  if (normAngle === 90 || normAngle === -270) {
    return 1;
  }
  if (normAngle === -90 || normAngle === 270) {
    return -1;
  }
  return Math.sin(angleRad);
}

function wrapDelta180(dLon: number): number {
  let d = ((((dLon + 180) % 360) + 360) % 360) - 180;
  if (d === -180 && dLon > 0) {
    d = 180;
  }
  return d;
}

function wrapLon180(lon: number): number {
  const w = ((((lon + 180) % 360) + 360) % 360) - 180;
  return w === 0 ? 0 : w;
}

function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

function writeOutputs(
  entries: PositionEntry[],
  outLons: Float64Array,
  outLats: Float64Array
): void {
  for (let i = 0; i < entries.length; i++) {
    const pos = entries[i].pos;
    pos[0] = outLons[i];
    pos[1] = outLats[i];
  }
}

function recenterPart(part: PartInfo, outLons: Float64Array): void {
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
  const outShift = Math.round(midLon / 360) * 360;
  if (outShift !== 0) {
    for (let i = 0; i < indices.length; i++) {
      outLons[indices[i]] -= outShift;
    }
  }
}

function tryRhumbUnit(
  unit: UnitInfo,
  scan: ScanResult,
  antimeridianSplit: boolean,
  pivotLon: number,
  pivotLat: number,
  phi1: number,
  tanHalfPhi1: number,
  cosPhi1: number,
  angleRad: number,
  outLons: Float64Array,
  outLats: Float64Array
): boolean {
  for (let k = 0; k < unit.partIds.length; k++) {
    const part = scan.parts[unit.partIds[k]];
    const indices = part.entryIndices;
    for (let j = 0; j < indices.length; j++) {
      const idx = indices[j];
      const entry = scan.entries[idx];
      const workLon = getWorkLon(entry, antimeridianSplit);
      const lat = entry.origLat;

      if (workLon === pivotLon && lat === pivotLat) {
        outLons[idx] = workLon;
        outLats[idx] = lat;
        continue;
      }

      if (Math.abs(lat) >= 90 - POLE_LAT_EPS) {
        return false;
      }

      const phi2 = lat * DEG_TO_RAD;
      const deltaPhi = phi2 - phi1;
      let dLonDeg = workLon - pivotLon;
      if (dLonDeg > 180 || dLonDeg < -180) {
        dLonDeg = ((((dLonDeg + 180) % 360) + 360) % 360) - 180;
      }
      const deltaLambda = dLonDeg * DEG_TO_RAD;
      const deltaPsi = Math.log(Math.tan(phi2 / 2 + QUARTER_PI) / tanHalfPhi1);
      const initialTheta = Math.atan2(deltaLambda, deltaPsi);
      const q =
        Math.abs(deltaPsi) > DELTA_PSI_EPS ? deltaPhi / deltaPsi : cosPhi1;
      const delta = Math.sqrt(
        deltaPhi * deltaPhi + q * q * deltaLambda * deltaLambda
      );

      const finalTheta = initialTheta + angleRad;
      const outDeltaPhi = delta * Math.cos(finalTheta);
      const outPhi = phi1 + outDeltaPhi;

      if (Math.abs(outPhi) >= HALF_PI - POLE_RAD_EPS) {
        return false;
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
        (Math.abs(outDeltaLambda) > Math.PI &&
          Math.abs(outPhi) > HIGH_LAT_WRAP_RAD)
      ) {
        return false;
      }

      outLons[idx] = outLon;
      outLats[idx] = outLat;
    }
  }
  return true;
}

function rodriguesPoint(
  lon: number,
  lat: number,
  pivotLon: number,
  pivotLat: number,
  kx: number,
  ky: number,
  kz: number,
  cosA: number,
  sinA: number
): [number, number] {
  if (
    lat === pivotLat &&
    Math.abs(wrapDelta180(lon - pivotLon)) <= POLE_LAT_EPS
  ) {
    return [wrapLon180(pivotLon), pivotLat];
  }

  const phi = lat * DEG_TO_RAD;
  const lam = lon * DEG_TO_RAD;
  const cosPhi = Math.cos(phi);
  const vx = cosPhi * Math.cos(lam);
  const vy = cosPhi * Math.sin(lam);
  const vz = Math.sin(phi);

  const dot = kx * vx + ky * vy + kz * vz;
  const cx = ky * vz - kz * vy;
  const cy = kz * vx - kx * vz;
  const cz = kx * vy - ky * vx;
  const oneMinusCos = 1 - cosA;

  // Clockwise-positive angle corresponds to right-hand rotation by -angleRad around k
  const rx = vx * cosA - cx * sinA + kx * dot * oneMinusCos;
  const ry = vy * cosA - cy * sinA + ky * dot * oneMinusCos;
  const rz = vz * cosA - cz * sinA + kz * dot * oneMinusCos;

  const rxy = Math.hypot(rx, ry);
  if (rxy <= POLE_RXY_EPS) {
    return [wrapLon180(pivotLon), rz >= 0 ? 90 : -90];
  }
  const outLon = normalizeZero(Math.atan2(ry, rx) * RAD_TO_DEG);
  const outLat = normalizeZero(Math.atan2(rz, rxy) * RAD_TO_DEG);
  return [outLon, outLat];
}

function tryRodriguesUnit(
  unit: UnitInfo,
  scan: ScanResult,
  antimeridianSplit: boolean,
  pivotLon: number,
  pivotLat: number,
  kx: number,
  ky: number,
  kz: number,
  cosA: number,
  sinA: number,
  outLons: Float64Array,
  outLats: Float64Array
): boolean {
  const staged = new Map<number, [number, number]>();

  const getRaw = (
    idx: number,
    rawCache: Map<number, [number, number]>
  ): [number, number] => {
    const cached = rawCache.get(idx);
    if (cached !== undefined) return cached;
    const entry = scan.entries[idx];
    const pt = rodriguesPoint(
      getWorkLon(entry, antimeridianSplit),
      entry.origLat,
      pivotLon,
      pivotLat,
      kx,
      ky,
      kz,
      cosA,
      sinA
    );
    rawCache.set(idx, pt);
    return pt;
  };

  const rawCache = new Map<number, [number, number]>();

  for (let k = 0; k < unit.partIds.length; k++) {
    const part = scan.parts[unit.partIds[k]];

    if (part.kind === "point") {
      for (let i = 0; i < part.entryIndices.length; i++) {
        const idx = part.entryIndices[i];
        const pt = getRaw(idx, rawCache);
        staged.set(idx, pt);
      }
      continue;
    }

    if (part.kind === "line") {
      if (part.rings.length === 0) continue;
      const verts = part.rings[0];
      const n = verts.length;
      if (n === 0) continue;

      let maxInputEdgeDLon = 0;
      for (let i = 1; i < n; i++) {
        const dLon = Math.abs(
          getWorkLon(scan.entries[verts[i]], antimeridianSplit) -
            getWorkLon(scan.entries[verts[i - 1]], antimeridianSplit)
        );
        if (dLon > maxInputEdgeDLon) maxInputEdgeDLon = dLon;
      }

      const firstEntry = scan.entries[verts[0]];
      const lastEntry = scan.entries[verts[n - 1]];
      const isClosedLine =
        n >= 3 &&
        getWorkLon(firstEntry, antimeridianSplit) ===
          getWorkLon(lastEntry, antimeridianSplit) &&
        firstEntry.origLat === lastEntry.origLat;

      const uLons = new Float64Array(n);
      const uLats = new Float64Array(n);
      const first = getRaw(verts[0], rawCache);
      uLons[0] = first[0];
      uLats[0] = first[1];

      for (let i = 1; i < n; i++) {
        const raw = getRaw(verts[i], rawCache);
        const lon =
          maxInputEdgeDLon <= 180
            ? raw[0] + Math.round((uLons[i - 1] - raw[0]) / 360) * 360
            : raw[0];
        uLons[i] = lon;
        uLats[i] = raw[1];
      }

      const closedPoleLoop =
        isClosedLine &&
        maxInputEdgeDLon <= 180 &&
        Math.abs(uLons[n - 1] - uLons[0]) > RING_CLOSURE_EPS;
      if (closedPoleLoop) {
        for (let i = 0; i < n; i++) {
          const raw = getRaw(verts[i], rawCache);
          staged.set(verts[i], [normalizeZero(raw[0]), raw[1]]);
        }
      } else {
        if (isClosedLine) {
          uLons[n - 1] = uLons[0];
          uLats[n - 1] = uLats[0];
        }
        let minLon = uLons[0];
        let maxLon = uLons[0];
        const boundCount = isClosedLine ? n - 1 : n;
        for (let i = 1; i < boundCount; i++) {
          if (uLons[i] < minLon) minLon = uLons[i];
          if (uLons[i] > maxLon) maxLon = uLons[i];
        }
        const shift =
          maxInputEdgeDLon <= 180
            ? Math.round((minLon + maxLon) / 2 / 360) * 360
            : 0;
        for (let i = 0; i < n; i++) {
          staged.set(verts[i], [normalizeZero(uLons[i] - shift), uLats[i]]);
        }
      }
      continue;
    }

    // Polygon part: unwrap each ring, verify pole non-enclosure & planar validity
    const ringCount = part.rings.length;
    if (ringCount === 0) continue;
    const inRings: [number, number][][] = [];
    const outRings: [number, number][][] = [];

    for (let r = 0; r < ringCount; r++) {
      const verts = part.rings[r];
      const m = verts.length;
      const inRing: [number, number][] = new Array(m);
      const outRing: [number, number][] = new Array(m);

      let maxInputEdgeDLon = 0;
      for (let i = 0; i < m; i++) {
        const e = scan.entries[verts[i]];
        const wl = getWorkLon(e, antimeridianSplit);
        inRing[i] = [wl, e.origLat];
        if (i > 0) {
          const dLon = Math.abs(wl - inRing[i - 1][0]);
          if (dLon > maxInputEdgeDLon) maxInputEdgeDLon = dLon;
        }
      }

      if (m > 0) {
        const firstRaw = getRaw(verts[0], rawCache);
        if (
          Math.abs(firstRaw[1]) >= 90 - POLE_DEG_EPS &&
          Math.abs(inRing[0][1]) < 90 - POLE_DEG_EPS
        ) {
          return false;
        }
        outRing[0] = [firstRaw[0], firstRaw[1]];

        for (let i = 1; i < m; i++) {
          const raw = getRaw(verts[i], rawCache);
          if (
            Math.abs(raw[1]) >= 90 - POLE_DEG_EPS &&
            Math.abs(inRing[i][1]) < 90 - POLE_DEG_EPS
          ) {
            return false;
          }
          const lon =
            maxInputEdgeDLon <= 180
              ? raw[0] + Math.round((outRing[i - 1][0] - raw[0]) / 360) * 360
              : raw[0];
          outRing[i] = [lon, raw[1]];
        }

        const isClosed =
          m >= 4 &&
          inRing[0][0] === inRing[m - 1][0] &&
          inRing[0][1] === inRing[m - 1][1];
        if (isClosed && maxInputEdgeDLon <= 180) {
          if (Math.abs(outRing[m - 1][0] - outRing[0][0]) > RING_CLOSURE_EPS) {
            // Rotated ring encloses a pole (winding number != 0)
            return false;
          }
          outRing[m - 1][0] = outRing[0][0];
          outRing[m - 1][1] = outRing[0][1];
        }
      }

      inRings.push(inRing);
      outRings.push(outRing);
    }

    // Center outer ring in [-180, 180] and align all holes to outer ring frame
    if (outRings[0].length > 0) {
      let minLon0 = Infinity;
      let maxLon0 = -Infinity;
      for (let i = 0; i < outRings[0].length; i++) {
        const lon = outRings[0][i][0];
        if (lon < minLon0) minLon0 = lon;
        if (lon > maxLon0) maxLon0 = lon;
      }
      if (maxLon0 - minLon0 >= 360 - RING_CLOSURE_EPS) {
        return false;
      }
      const mid0 = (minLon0 + maxLon0) / 2;
      const shift0 = Math.round(mid0 / 360) * 360;
      if (shift0 !== 0) {
        for (let i = 0; i < outRings[0].length; i++) {
          outRings[0][i][0] = normalizeZero(outRings[0][i][0] - shift0);
        }
      }
      const outerMid = mid0 - shift0;

      for (let r = 1; r < ringCount; r++) {
        const ring = outRings[r];
        if (ring.length === 0) continue;
        let minH = Infinity;
        let maxH = -Infinity;
        for (let i = 0; i < ring.length; i++) {
          if (ring[i][0] < minH) minH = ring[i][0];
          if (ring[i][0] > maxH) maxH = ring[i][0];
        }
        if (maxH - minH >= 360 - RING_CLOSURE_EPS) {
          return false;
        }
        const midH = (minH + maxH) / 2;
        const shiftH = Math.round((midH - outerMid) / 360) * 360;
        if (shiftH !== 0) {
          for (let i = 0; i < ring.length; i++) {
            ring[i][0] = normalizeZero(ring[i][0] - shiftH);
          }
        }
      }
    }

    if (!isRodriguesPolygonValid(inRings, outRings)) {
      return false;
    }

    for (let r = 0; r < ringCount; r++) {
      const verts = part.rings[r];
      const outRing = outRings[r];
      for (let i = 0; i < verts.length; i++) {
        staged.set(verts[i], [normalizeZero(outRing[i][0]), outRing[i][1]]);
      }
    }
  }

  for (const [idx, pt] of staged) {
    outLons[idx] = pt[0];
    outLats[idx] = pt[1];
  }
  return true;
}

function ringSignedArea(ring: [number, number][]): number {
  if (ring.length < 3) return 0;
  const [x0, y0] = ring[0];
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum +=
      (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
      (ring[i + 1][0] - x0) * (ring[i][1] - y0);
  }
  return sum / 2;
}

function ringMeanLat(ring: [number, number][]): number {
  const n =
    ring.length > 1 &&
    ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1]
      ? ring.length - 1
      : ring.length;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += ring[i][1];
  }
  return sum / n;
}

function orient2d(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function pointOnSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): boolean {
  const minX = ax < bx ? ax : bx;
  const maxX = ax > bx ? ax : bx;
  const minY = ay < by ? ay : by;
  const maxY = ay > by ? ay : by;
  if (
    px < minX - SEG_EPS ||
    px > maxX + SEG_EPS ||
    py < minY - SEG_EPS ||
    py > maxY + SEG_EPS
  ) {
    return false;
  }
  const len = Math.hypot(bx - ax, by - ay);
  if (len <= SEG_EPS) {
    return Math.hypot(px - ax, py - ay) <= SEG_EPS;
  }
  return Math.abs(orient2d(ax, ay, bx, by, px, py)) <= SEG_EPS * len;
}

function pointStrictlyInRing(
  px: number,
  py: number,
  ring: [number, number][]
): boolean {
  const n = ring.length;
  if (n < 4) return false;
  const m =
    ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1] ? n - 1 : n;
  let inside = false;
  for (let i = 0, j = m - 1; i < m; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if (pointOnSegment(px, py, xi, yi, xj, yj)) {
      return false;
    }
    const crosses =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (crosses) {
      inside = !inside;
    }
  }
  return inside;
}

function segmentsIntersect(
  a: EdgeSegment,
  b: EdgeSegment,
  properOnly: boolean
): boolean {
  const o1 = orient2d(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1);
  const o2 = orient2d(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2);
  const o3 = orient2d(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1);
  const o4 = orient2d(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2);

  if (
    ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
  ) {
    return true;
  }
  if (properOnly) {
    return false;
  }
  if (
    pointOnSegment(b.x1, b.y1, a.x1, a.y1, a.x2, a.y2) ||
    pointOnSegment(b.x2, b.y2, a.x1, a.y1, a.x2, a.y2) ||
    pointOnSegment(a.x1, a.y1, b.x1, b.y1, b.x2, b.y2) ||
    pointOnSegment(a.x2, a.y2, b.x1, b.y1, b.x2, b.y2)
  ) {
    return true;
  }
  return false;
}

function hasEdgeIntersections(
  rings: [number, number][][],
  properOnly: boolean
): boolean {
  const edges: EdgeSegment[] = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    if (ring.length < 4) continue;
    const edgeCount = ring.length - 1;
    for (let e = 0; e < edgeCount; e++) {
      const x1 = ring[e][0];
      const y1 = ring[e][1];
      const x2 = ring[e + 1][0];
      const y2 = ring[e + 1][1];
      edges.push({
        ring: r,
        edge: e,
        ringEdgeCount: edgeCount,
        x1,
        y1,
        x2,
        y2,
        minX: x1 < x2 ? x1 : x2,
        maxX: x1 > x2 ? x1 : x2,
        minY: y1 < y2 ? y1 : y2,
        maxY: y1 > y2 ? y1 : y2,
      });
    }
  }
  edges.sort((a, b) => a.minX - b.minX);

  for (let i = 0; i < edges.length; i++) {
    const a = edges[i];
    for (let j = i + 1; j < edges.length; j++) {
      const b = edges[j];
      if (b.minX > a.maxX + SEG_EPS) {
        break;
      }
      if (b.maxY < a.minY - SEG_EPS || b.minY > a.maxY + SEG_EPS) {
        continue;
      }
      if (a.ring === b.ring) {
        const diff = Math.abs(a.edge - b.edge);
        if (diff === 1 || diff === a.ringEdgeCount - 1) {
          continue;
        }
      }
      if (segmentsIntersect(a, b, properOnly)) {
        return true;
      }
    }
  }
  return false;
}

function isRodriguesPolygonValid(
  inRings: [number, number][][],
  outRings: [number, number][][]
): boolean {
  for (let r = 0; r < outRings.length; r++) {
    const inRing = inRings[r];
    const outRing = outRings[r];
    if (outRing.length < 4) continue;

    let hasWideInputEdge = false;
    for (let i = 1; i < inRing.length; i++) {
      if (Math.abs(inRing[i][0] - inRing[i - 1][0]) > 180) {
        hasWideInputEdge = true;
        break;
      }
    }
    if (hasWideInputEdge) {
      for (let i = 1; i < inRing.length; i++) {
        const inDLon = Math.abs(inRing[i][0] - inRing[i - 1][0]);
        const outDLon = Math.abs(outRing[i][0] - outRing[i - 1][0]);
        if (inDLon <= 180 && outDLon > 180) {
          return false;
        }
      }
    }

    const inArea = ringSignedArea(inRing);
    const outArea = ringSignedArea(outRing);
    if (Math.abs(inArea) > 1e-15) {
      if (outArea * inArea <= 0) {
        return false;
      }
      const inCos = Math.max(Math.cos(ringMeanLat(inRing) * DEG_TO_RAD), 1e-8);
      const outCos = Math.max(
        Math.cos(ringMeanLat(outRing) * DEG_TO_RAD),
        1e-8
      );
      const inSph = Math.abs(inArea) * inCos;
      const outSph = Math.abs(outArea) * outCos;
      if (outSph < inSph * 0.1 || outSph > inSph * 5) {
        return false;
      }
    }
  }

  const inputHadTouchingOrCrossing = hasEdgeIntersections(inRings, false);
  if (hasEdgeIntersections(outRings, inputHadTouchingOrCrossing)) {
    return false;
  }

  // Verify every hole stays inside the outer ring and outside sibling holes
  if (outRings.length > 1 && outRings[0].length >= 4) {
    const inOuter = inRings[0];
    const outOuter = outRings[0];
    for (let h = 1; h < outRings.length; h++) {
      const inHole = inRings[h];
      const outHole = outRings[h];
      if (outHole.length < 4) continue;
      const edgeCount = outHole.length - 1;
      for (let i = 0; i < edgeCount; i++) {
        if (pointStrictlyInRing(inHole[i][0], inHole[i][1], inOuter)) {
          if (!pointStrictlyInRing(outHole[i][0], outHole[i][1], outOuter)) {
            return false;
          }
        }
        const inMidX = (inHole[i][0] + inHole[i + 1][0]) / 2;
        const inMidY = (inHole[i][1] + inHole[i + 1][1]) / 2;
        if (pointStrictlyInRing(inMidX, inMidY, inOuter)) {
          const outMidX = (outHole[i][0] + outHole[i + 1][0]) / 2;
          const outMidY = (outHole[i][1] + outHole[i + 1][1]) / 2;
          if (!pointStrictlyInRing(outMidX, outMidY, outOuter)) {
            return false;
          }
        }
      }
      for (let h2 = 1; h2 < outRings.length; h2++) {
        if (h2 === h || outRings[h2].length < 4) continue;
        if (
          !pointStrictlyInRing(inHole[0][0], inHole[0][1], inRings[h2]) &&
          pointStrictlyInRing(outHole[0][0], outHole[0][1], outRings[h2])
        ) {
          return false;
        }
      }
    }
  }

  return true;
}

function applyPlanarFallbackUnit(
  unit: UnitInfo,
  scan: ScanResult,
  antimeridianSplit: boolean,
  pivotLon: number,
  pivotLat: number,
  phi1: number,
  cosA: number,
  sinA: number,
  outLons: Float64Array,
  outLats: Float64Array
): void {
  const unitIndices: number[] = [];
  let workLonSum = 0;
  let latSum = 0;

  for (let k = 0; k < unit.partIds.length; k++) {
    const indices = scan.parts[unit.partIds[k]].entryIndices;
    for (let j = 0; j < indices.length; j++) {
      const idx = indices[j];
      unitIndices.push(idx);
      const entry = scan.entries[idx];
      workLonSum += getWorkLon(entry, antimeridianSplit);
      latSum += entry.origLat;
    }
  }

  const uCount = unitIndices.length;
  if (uCount === 0) return;

  const meanWorkLon = workLonSum / uCount;
  const meanLat = latSum / uCount;
  const baseShift = Math.round((meanWorkLon - pivotLon) / 360) * 360;

  const cosScale = Math.max(
    Math.cos(phi1),
    Math.cos(meanLat * DEG_TO_RAD),
    1e-2
  );
  const rxArr = new Float64Array(uCount);
  const ryArr = new Float64Array(uCount);

  let maxInputLonOffset = 0;
  let minRy = Infinity;
  let maxRy = -Infinity;

  for (let i = 0; i < uCount; i++) {
    const entry = scan.entries[unitIndices[i]];
    const workLon = getWorkLon(entry, antimeridianSplit);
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
  for (let i = 0; i < uCount; i++) {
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

  for (let i = 0; i < uCount; i++) {
    const idx = unitIndices[i];
    outLons[idx] = normalizeZero(pivotLon + (scale * rxArr[i]) / cosScale);
    outLats[idx] = normalizeZero(pivotLat + scale * ryArr[i] + latShift);
  }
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

function getWorkLon(entry: PositionEntry, antimeridianSplit: boolean): number {
  if (!antimeridianSplit) {
    return entry.origLon;
  }
  return entry.origLon < 0 ? entry.origLon + 360 : entry.origLon;
}

function parseAntimeridianBbox(rawBbox: unknown): boolean | null {
  if (
    !Array.isArray(rawBbox) ||
    (rawBbox.length !== 4 && rawBbox.length !== 6)
  ) {
    return null;
  }
  const w: unknown = rawBbox[0];
  const e: unknown = rawBbox.length === 6 ? rawBbox[3] : rawBbox[2];
  if (
    typeof w !== "number" ||
    !Number.isFinite(w) ||
    typeof e !== "number" ||
    !Number.isFinite(e) ||
    w < -180 ||
    w > 180 ||
    e < -180 ||
    e > 180
  ) {
    return null;
  }
  return w > e;
}

function isAntimeridianSplit(scan: ScanResult): boolean {
  if (!scan.allInStdRange) {
    return false;
  }
  const span = scan.maxLon - scan.minLon;
  const span360 = scan.maxLon360 - scan.minLon360;
  if (span <= 180 || span360 >= 180) {
    return false;
  }
  let hasPosPart = false;
  let hasNegPart = false;
  for (let i = 0; i < scan.parts.length; i++) {
    const p = scan.parts[i];
    if (p.allNeg && p.allNonNeg) {
      continue;
    }
    if (!p.allNeg && !p.allNonNeg) {
      if (p.amBbox) {
        hasPosPart = true;
        hasNegPart = true;
        continue;
      }
      // A single ring or line spans across 0 longitude — not an RFC 7946 split.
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
    units: [],
    allInStdRange: true,
    minLon: Infinity,
    maxLon: -Infinity,
    minLon360: Infinity,
    maxLon360: -Infinity,
    centroidLon360Sum: 0,
    centroidLatSum: 0,
    centroidCount: 0,
  };
  const seen = new Map<Position, number>();

  const startUnit = (): number => {
    const id = scan.units.length;
    scan.units.push({ partIds: [] });
    return id;
  };

  const startPart = (
    kind: PartKind,
    unitId: number,
    amBbox: boolean
  ): number => {
    const id = scan.parts.length;
    scan.parts.push({
      kind,
      unitId,
      allNeg: true,
      allNonNeg: true,
      amBbox,
      entryIndices: [],
      rings: [],
    });
    scan.units[unitId].partIds.push(id);
    return id;
  };

  const recordPosition = (
    pos: Position,
    partId: number,
    includeInCentroid: boolean
  ): number => {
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

    const existing = seen.get(pos);
    if (existing !== undefined) {
      return existing;
    }
    const entryIndex = scan.entries.length;
    seen.set(pos, entryIndex);
    scan.entries.push({ pos, origLon: lon, origLat: lat, partId });
    part.entryIndices.push(entryIndex);
    return entryIndex;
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
    const vertIndices: number[] = new Array(len);
    for (let i = 0; i < len; i++) {
      const includeInCentroid = !(isClosed && i === len - 1);
      vertIndices[i] = recordPosition(ring[i], partId, includeInCentroid);
    }
    scan.parts[partId].rings.push(vertIndices);
  };

  const scanPolygonRings = (
    rings: Position[][],
    unitId: number,
    amBbox: boolean
  ): void => {
    if (rings.length === 0) return;
    const partId = startPart("polygon", unitId, amBbox);
    for (let r = 0; r < rings.length; r++) {
      scanRing(rings[r], partId);
    }
  };

  const scanLine = (
    coords: Position[],
    unitId: number,
    amBbox: boolean
  ): void => {
    if (coords.length === 0) return;
    const partId = startPart("line", unitId, amBbox);
    const vertIndices: number[] = new Array(coords.length);
    for (let i = 0; i < coords.length; i++) {
      vertIndices[i] = recordPosition(coords[i], partId, true);
    }
    scan.parts[partId].rings.push(vertIndices);
  };

  const scanGeometry = (rootGeom: Geometry, inheritedAm: boolean): void => {
    const stack: Array<{ geom: Geometry; am: boolean }> = [
      { geom: rootGeom, am: inheritedAm },
    ];
    while (stack.length > 0) {
      const frame = stack.pop();
      if (!frame || !frame.geom) continue;
      const geom = frame.geom;
      const am = parseAntimeridianBbox(geom.bbox) ?? frame.am;
      switch (geom.type) {
        case "Point": {
          if (geom.coordinates.length > 0) {
            const unitId = startUnit();
            const partId = startPart("point", unitId, am);
            recordPosition(geom.coordinates, partId, true);
          }
          break;
        }
        case "MultiPoint": {
          if (geom.coordinates.length > 0) {
            const unitId = startUnit();
            for (let i = 0; i < geom.coordinates.length; i++) {
              const partId = startPart("point", unitId, am);
              recordPosition(geom.coordinates[i], partId, true);
            }
          }
          break;
        }
        case "LineString": {
          if (geom.coordinates.length > 0) {
            const unitId = startUnit();
            scanLine(geom.coordinates, unitId, am);
          }
          break;
        }
        case "MultiLineString": {
          if (geom.coordinates.length > 0) {
            const unitId = startUnit();
            for (let i = 0; i < geom.coordinates.length; i++) {
              scanLine(geom.coordinates[i], unitId, am);
            }
          }
          break;
        }
        case "Polygon": {
          if (geom.coordinates.length > 0) {
            const unitId = startUnit();
            scanPolygonRings(geom.coordinates, unitId, am);
          }
          break;
        }
        case "MultiPolygon": {
          if (geom.coordinates.length > 0) {
            const unitId = startUnit();
            for (let i = 0; i < geom.coordinates.length; i++) {
              scanPolygonRings(geom.coordinates[i], unitId, am);
            }
          }
          break;
        }
        case "GeometryCollection": {
          for (let i = geom.geometries.length - 1; i >= 0; i--) {
            stack.push({ geom: geom.geometries[i], am });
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
    const rootAm = parseAntimeridianBbox(root.bbox) ?? false;
    for (let i = 0; i < root.features.length; i++) {
      const feat = root.features[i];
      if (feat && feat.geometry != null) {
        scanGeometry(feat.geometry, parseAntimeridianBbox(feat.bbox) ?? rootAm);
      }
    }
  } else if (root.type === "Feature") {
    if (root.geometry != null) {
      scanGeometry(root.geometry, parseAntimeridianBbox(root.bbox) ?? false);
    }
  } else {
    scanGeometry(root, false);
  }

  return scan;
}

export { transformRotate };
export default transformRotate;
