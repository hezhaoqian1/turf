import {
  Feature,
  FeatureCollection,
  GeoJsonProperties,
  Geometry,
  Point,
  Position,
} from "geojson";
import { convex } from "@turf/convex";
import { centroid } from "@turf/centroid";
import { AllGeoJSON, featureCollection, point } from "@turf/helpers";
import { getCoord } from "@turf/invariant";

type GeoJSONInput =
  | Feature<Geometry | null, unknown>
  | FeatureCollection<Geometry | null, unknown>
  | Geometry
  | null
  | undefined;

type Inspection = { hasValidCoord: boolean; needsSanitize: boolean };

// Higham floating-point rounding bound for float64 shoelace collinearity (~1.42e-14).
const COLLINEAR_EPS = 64 * Number.EPSILON;
// Input coordinate quantization bound for decimal-to-float64 collinearity (~4.44e-16).
// Worst-case ±0.5-ULP perturbation per vertex shifts 2*area by at most 0.5 * EPS * coordErrScale.
const COORD_QUANT_EPS = 2 * Number.EPSILON;
// 106-bit double-double zero-area tolerance (far above ~1e-31 DD rounding, below 1-ULP strips).
const DD_ZERO_EPS = 1e-26;
// Veltkamp float64 splitting factor (2^27 + 1) for error-free double-double products.
const DD_SPLIT = 134217729;
// Operand magnitude limit below Number.MAX_VALUE / DD_SPLIT where twoProd stays error-free.
const DD_SAFE_MAX = 1e299;

type DD = [number, number];

function twoSum(a: number, b: number): DD {
  const s = a + b;
  const bb = s - a;
  return [s, a - (s - bb) + (b - bb)];
}

function twoDiff(a: number, b: number): DD {
  const s = a - b;
  const bb = s - a;
  return [s, a - (s - bb) - (b + bb)];
}

function twoProd(a: number, b: number): DD {
  const p = a * b;
  const ca = DD_SPLIT * a;
  const cb = DD_SPLIT * b;
  if (!Number.isFinite(p) || !Number.isFinite(ca) || !Number.isFinite(cb)) {
    return [p, 0];
  }
  const ah = ca - (ca - a);
  const al = a - ah;
  const bh = cb - (cb - b);
  const bl = b - bh;
  const e = ah * bh - p + ah * bl + al * bh + al * bl;
  return [p, Number.isFinite(e) ? e : 0];
}

function ddAdd(a: DD, b: DD): DD {
  const [s1, s2] = twoSum(a[0], b[0]);
  const [t1, t2] = twoSum(a[1], b[1]);
  const [vHi, vLo] = twoSum(s1, s2 + t1);
  return twoSum(vHi, vLo + t2);
}

function ddMul(a: DD, b: DD): DD {
  const [pHi, pLo] = twoProd(a[0], b[0]);
  return twoSum(pHi, pLo + (a[0] * b[1] + a[1] * b[0]));
}

function isValidPos(c: unknown): c is Position {
  return (
    Array.isArray(c) &&
    typeof c[0] === "number" &&
    typeof c[1] === "number" &&
    Number.isFinite(c[0]) &&
    Number.isFinite(c[1])
  );
}

// Compute overflow-safe vertex average of a ring (excluding duplicate closing vertex).
function ringMean(ring: Position[]): [number, number] | null {
  if (!Array.isArray(ring) || ring.length < 3) return null;
  const last = ring.length - 1;
  if (!isValidPos(ring[0]) || !isValidPos(ring[last])) return null;
  const isClosed = ring[0][0] === ring[last][0] && ring[0][1] === ring[last][1];
  const n = isClosed ? last : ring.length;
  if (n < 3) return null;
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let dx = 0;
  let dy = 0;
  let overflow = false;
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    if (!isValidPos(p)) return null;
    dx += p[0] - x0;
    dy += p[1] - y0;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) overflow = true;
  }
  if (!overflow) {
    const mx = x0 + dx / n;
    const my = y0 + dy / n;
    if (Number.isFinite(mx) && Number.isFinite(my)) return [mx, my];
  }
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += ring[i][0] / n;
    my += ring[i][1] / n;
  }
  return Number.isFinite(mx) && Number.isFinite(my) ? [mx, my] : [x0, y0];
}

function isNonCollinearRing(
  twoArea: number,
  absAreaSum: number,
  coordErrScale: number,
  areaEps: number
): boolean {
  const absArea = Math.abs(twoArea);
  return (
    absArea > absAreaSum * areaEps && absArea > coordErrScale * COORD_QUANT_EPS
  );
}

// Computes raw signed (2*area, 6*Mx, 6*My) and summed absolute edge terms of a
// single ring translated by (tx, ty). Automatically closes unclosed 3+ rings.
function ringMoments(
  ring: Position[],
  tx: number,
  ty: number
): {
  twoArea: number;
  sixMx: number;
  sixMy: number;
  absAreaSum: number;
  coordErrScale: number;
} {
  if (!Array.isArray(ring) || ring.length < 3) {
    return { twoArea: 0, sixMx: 0, sixMy: 0, absAreaSum: 0, coordErrScale: 0 };
  }
  const last = ring.length - 1;
  if (!isValidPos(ring[0]) || !isValidPos(ring[last])) {
    return { twoArea: 0, sixMx: 0, sixMy: 0, absAreaSum: 0, coordErrScale: 0 };
  }
  const isClosed = ring[0][0] === ring[last][0] && ring[0][1] === ring[last][1];
  const edgeCount = isClosed ? last : ring.length;
  if (edgeCount < 3) {
    return { twoArea: 0, sixMx: 0, sixMy: 0, absAreaSum: 0, coordErrScale: 0 };
  }

  let twoArea = 0;
  let sixMx = 0;
  let sixMy = 0;
  let absAreaSum = 0;
  let coordErrScale = 0;

  for (let i = 0; i < edgeCount; i++) {
    const pi = ring[i];
    const pj = ring[i + 1 === edgeCount ? 0 : i + 1];
    if (!isValidPos(pi) || !isValidPos(pj)) {
      return {
        twoArea: 0,
        sixMx: 0,
        sixMy: 0,
        absAreaSum: 0,
        coordErrScale: 0,
      };
    }
    const xi = pi[0] - tx;
    const yi = pi[1] - ty;
    const xj = pj[0] - tx;
    const yj = pj[1] - ty;
    const a = xi * yj - xj * yi;
    twoArea += a;
    absAreaSum += Math.abs(xi * yj) + Math.abs(xj * yi);
    const absDx = Math.abs(xj - xi);
    const absDy = Math.abs(yj - yi);
    coordErrScale +=
      Math.abs(pi[0]) * absDy +
      Math.abs(pj[0]) * absDy +
      Math.abs(pi[1]) * absDx +
      Math.abs(pj[1]) * absDx;
    sixMx += (xi + xj) * a;
    sixMy += (yi + yj) * a;
  }

  return {
    twoArea,
    sixMx,
    sixMy,
    absAreaSum,
    coordErrScale,
  };
}

// Computes compensated double-double (2*area, 6*Mx, 6*My) of a single ring translated
// by (tx, ty) so outer-minus-hole subtraction keeps full float64 precision down to DD_ZERO_EPS.
function ringMomentsDD(
  ring: Position[],
  tx: number,
  ty: number
): {
  twoArea: DD;
  sixMx: DD;
  sixMy: DD;
  absAreaSum: number;
  coordErrScale: number;
  ddExact: boolean;
} {
  if (!Array.isArray(ring) || ring.length < 3) {
    return {
      twoArea: [0, 0],
      sixMx: [0, 0],
      sixMy: [0, 0],
      absAreaSum: 0,
      coordErrScale: 0,
      ddExact: true,
    };
  }
  const last = ring.length - 1;
  if (!isValidPos(ring[0]) || !isValidPos(ring[last])) {
    return {
      twoArea: [0, 0],
      sixMx: [0, 0],
      sixMy: [0, 0],
      absAreaSum: 0,
      coordErrScale: 0,
      ddExact: true,
    };
  }
  const isClosed = ring[0][0] === ring[last][0] && ring[0][1] === ring[last][1];
  const edgeCount = isClosed ? last : ring.length;
  if (edgeCount < 3) {
    return {
      twoArea: [0, 0],
      sixMx: [0, 0],
      sixMy: [0, 0],
      absAreaSum: 0,
      coordErrScale: 0,
      ddExact: true,
    };
  }

  let twoArea: DD = [0, 0];
  let sixMx: DD = [0, 0];
  let sixMy: DD = [0, 0];
  let absAreaSum = 0;
  let coordErrScale = 0;
  let ddExact = true;

  for (let i = 0; i < edgeCount; i++) {
    const pi = ring[i];
    const pj = ring[i + 1 === edgeCount ? 0 : i + 1];
    if (!isValidPos(pi) || !isValidPos(pj)) {
      return {
        twoArea: [0, 0],
        sixMx: [0, 0],
        sixMy: [0, 0],
        absAreaSum: 0,
        coordErrScale: 0,
        ddExact: true,
      };
    }
    const xi = twoDiff(pi[0], tx);
    const yi = twoDiff(pi[1], ty);
    const xj = twoDiff(pj[0], tx);
    const yj = twoDiff(pj[1], ty);
    const p1 = ddMul(xi, yj);
    const p2 = ddMul(xj, yi);
    const a = ddAdd(p1, [-p2[0], -p2[1]]);
    if (
      Math.abs(xi[0]) > DD_SAFE_MAX ||
      Math.abs(yi[0]) > DD_SAFE_MAX ||
      Math.abs(xj[0]) > DD_SAFE_MAX ||
      Math.abs(yj[0]) > DD_SAFE_MAX ||
      Math.abs(p1[0]) > DD_SAFE_MAX ||
      Math.abs(p2[0]) > DD_SAFE_MAX ||
      Math.abs(a[0]) > DD_SAFE_MAX
    ) {
      ddExact = false;
    }
    twoArea = ddAdd(twoArea, a);
    absAreaSum += Math.abs(xi[0] * yj[0]) + Math.abs(xj[0] * yi[0]);
    const absDx = Math.abs(xj[0] - xi[0]);
    const absDy = Math.abs(yj[0] - yi[0]);
    coordErrScale +=
      Math.abs(pi[0]) * absDy +
      Math.abs(pj[0]) * absDy +
      Math.abs(pi[1]) * absDx +
      Math.abs(pj[1]) * absDx;
    sixMx = ddAdd(sixMx, ddMul(ddAdd(xi, xj), a));
    sixMy = ddAdd(sixMy, ddMul(ddAdd(yi, yj), a));
  }

  return {
    twoArea,
    sixMx,
    sixMy,
    absAreaSum,
    coordErrScale,
    ddExact,
  };
}

// Computes winding-invariant net (2*area, 6*Mx, 6*My) of a polygon with holes
// (exterior ring added as positive mass; all holes subtracted regardless of winding).
// Uses double-double accumulation and per-hole local neutralization so eccentric and
// near-100% holes preserve full float64 precision without cancellation overshoot.
function polygonMoments(
  rings: Position[][],
  tx: number,
  ty: number
): {
  twoArea: number;
  sixMx: number;
  sixMy: number;
  absAreaSum: number;
  coordErrScale: number;
  ddExact: boolean;
} {
  if (!Array.isArray(rings) || rings.length === 0) {
    return {
      twoArea: 0,
      sixMx: 0,
      sixMy: 0,
      absAreaSum: 0,
      coordErrScale: 0,
      ddExact: true,
    };
  }
  const outer = ringMomentsDD(rings[0], tx, ty);
  const outerTwoAreaVal = outer.twoArea[0] + outer.twoArea[1];
  const outerAreaEps = outer.ddExact ? DD_ZERO_EPS : COLLINEAR_EPS;
  if (
    !isNonCollinearRing(
      outerTwoAreaVal,
      outer.absAreaSum,
      outer.coordErrScale,
      outerAreaEps
    )
  ) {
    return {
      twoArea: 0,
      sixMx: 0,
      sixMy: 0,
      absAreaSum: 0,
      coordErrScale: 0,
      ddExact: true,
    };
  }
  const outerSign =
    outer.twoArea[0] < 0 || (outer.twoArea[0] === 0 && outer.twoArea[1] < 0)
      ? -1
      : 1;
  let netTwoArea: DD = [
    outerSign * outer.twoArea[0],
    outerSign * outer.twoArea[1],
  ];
  let netSixMx: DD = [outerSign * outer.sixMx[0], outerSign * outer.sixMx[1]];
  let netSixMy: DD = [outerSign * outer.sixMy[0], outerSign * outer.sixMy[1]];
  let absAreaSum = Math.max(netTwoArea[0] + netTwoArea[1], outer.absAreaSum);
  let coordErrScale = outer.coordErrScale;
  let ddExact = outer.ddExact;

  for (let r = 1; r < rings.length; r++) {
    const holeRing = rings[r];
    const mean = ringMean(holeRing);
    if (!mean) continue;
    const [htx, hty] = mean;
    const hole = ringMomentsDD(holeRing, htx, hty);
    const holeTwoAreaVal = hole.twoArea[0] + hole.twoArea[1];
    const holeAreaEps = hole.ddExact ? DD_ZERO_EPS : COLLINEAR_EPS;
    if (
      !isNonCollinearRing(
        holeTwoAreaVal,
        hole.absAreaSum,
        hole.coordErrScale,
        holeAreaEps
      )
    ) {
      continue;
    }
    const dtx = twoDiff(htx, tx);
    const dty = twoDiff(hty, ty);
    if (
      !hole.ddExact ||
      Math.abs(dtx[0]) > DD_SAFE_MAX ||
      Math.abs(dty[0]) > DD_SAFE_MAX ||
      Math.abs(holeTwoAreaVal) > DD_SAFE_MAX / 3
    ) {
      ddExact = false;
    }
    const holeSign =
      hole.twoArea[0] < 0 || (hole.twoArea[0] === 0 && hole.twoArea[1] < 0)
        ? -1
        : 1;
    const threeArea = ddMul([3, 0], hole.twoArea);
    const holeSixMxRel = ddAdd(hole.sixMx, ddMul(threeArea, dtx));
    const holeSixMyRel = ddAdd(hole.sixMy, ddMul(threeArea, dty));
    absAreaSum += hole.absAreaSum;
    coordErrScale += hole.coordErrScale;
    netTwoArea = ddAdd(netTwoArea, [
      -holeSign * hole.twoArea[0],
      -holeSign * hole.twoArea[1],
    ]);
    netSixMx = ddAdd(netSixMx, [
      -holeSign * holeSixMxRel[0],
      -holeSign * holeSixMxRel[1],
    ]);
    netSixMy = ddAdd(netSixMy, [
      -holeSign * holeSixMyRel[0],
      -holeSign * holeSixMyRel[1],
    ]);
  }

  return {
    twoArea: netTwoArea[0] + netTwoArea[1],
    sixMx: netSixMx[0] + netSixMx[1],
    sixMy: netSixMy[0] + netSixMy[1],
    absAreaSum,
    coordErrScale,
    ddExact,
  };
}

function scanCoordTree(
  node: unknown,
  depth: number,
  isRing: boolean,
  state: Inspection,
  out?: Position[]
): void {
  if (depth === 0) {
    if (Array.isArray(node)) {
      for (let k = 0; k < node.length; k++) {
        if (typeof node[k] === "number" && !Number.isFinite(node[k])) {
          throw new Error("coordinates must contain finite numbers");
        }
      }
    }
    if (isValidPos(node)) {
      state.hasValidCoord = true;
      if (out) out.push(node);
    } else {
      state.needsSanitize = true;
    }
    return;
  }
  if (!Array.isArray(node)) {
    state.needsSanitize = true;
    return;
  }
  let end = node.length;
  if (depth === 1 && isRing) {
    if (end === 1) state.needsSanitize = true;
    else if (out && end > 1) {
      const first = node[0];
      const last = node[end - 1];
      if (
        isValidPos(first) &&
        isValidPos(last) &&
        first[0] === last[0] &&
        first[1] === last[1]
      ) {
        end--;
      }
    }
  }
  for (let i = 0; i < end; i++) {
    scanCoordTree(node[i], depth - 1, isRing, state, out);
  }
}

// Single-pass scan validating geometry types, non-emptiness, and slow-path need;
// when `out` is provided, reuses the same walk to collect valid 2D coordinates.
function scanGeoJSON(
  node: GeoJSONInput,
  state: Inspection,
  out?: Position[]
): void {
  if (!node) return;
  if (node.type === "FeatureCollection" || node.type === "GeometryCollection") {
    const items =
      node.type === "FeatureCollection" ? node.features : node.geometries;
    if (!Array.isArray(items)) {
      state.needsSanitize = true;
      return;
    }
    for (const item of items) {
      if (!item) state.needsSanitize = true;
      else scanGeoJSON(item, state, out);
    }
    return;
  }
  if (node.type === "Feature") {
    if (node.geometry) scanGeoJSON(node.geometry, state, out);
    return;
  }
  if (node.type === "Point") {
    scanCoordTree(node.coordinates, 0, false, state, out);
  } else if (node.type === "MultiPoint" || node.type === "LineString") {
    scanCoordTree(node.coordinates, 1, false, state, out);
  } else if (node.type === "MultiLineString") {
    scanCoordTree(node.coordinates, 2, false, state, out);
  } else if (node.type === "Polygon") {
    scanCoordTree(node.coordinates, 2, true, state, out);
  } else if (node.type === "MultiPolygon") {
    scanCoordTree(node.coordinates, 3, true, state, out);
  } else {
    throw new Error("Unknown Geometry Type");
  }
}

function fallbackCenter<P extends GeoJsonProperties>(
  input: AllGeoJSON,
  needsSanitize: boolean,
  useHull: boolean,
  properties?: P
): Feature<Point, P> {
  if (!needsSanitize) {
    const hull = useHull ? convex(input) : null;
    return hull
      ? centerOfMass(hull, { properties })
      : centroid(input, { properties });
  }
  const coords: Position[] = [];
  scanGeoJSON(input, { hasValidCoord: false, needsSanitize: false }, coords);
  if (useHull && coords.length >= 3) {
    const hull = convex(featureCollection(coords.map((c) => point(c))));
    if (hull) return centerOfMass(hull, { properties });
  }
  let x = 0;
  let y = 0;
  for (const [cx, cy] of coords) {
    x += cx;
    y += cy;
  }
  return point([x / coords.length, y / coords.length], properties);
}

/**
 * Takes any {@link Feature} or a {@link FeatureCollection} and returns its [center of mass](https://en.wikipedia.org/wiki/Center_of_mass) using this formula: [Centroid of Polygon](https://en.wikipedia.org/wiki/Centroid#Centroid_of_polygon).
 *
 * @function
 * @param {GeoJSON} geojson GeoJSON to be centered
 * @param {Object} [options={}] Optional Parameters
 * @param {Object} [options.properties={}] Translate Properties to Feature
 * @returns {Feature<Point>} the center of mass
 * @example
 * var polygon = turf.polygon([[[-81, 41], [-88, 36], [-84, 31], [-80, 33], [-77, 39], [-81, 41]]]);
 *
 * var center = turf.centerOfMass(polygon);
 *
 * //addToMap
 * var addToMap = [polygon, center]
 */
function centerOfMass<P extends GeoJsonProperties = GeoJsonProperties>(
  geojson:
    | Feature<Geometry | null, unknown>
    | FeatureCollection<Geometry | null, unknown>
    | Geometry,
  options: {
    properties?: P;
  } = {}
): Feature<Point, P> {
  if (!geojson) {
    throw new Error("geojson is required");
  }

  const target = geojson.type === "Feature" ? geojson.geometry : geojson;
  if (!target) {
    throw new Error("geojson must contain a valid geometry");
  }

  const info: Inspection = { hasValidCoord: false, needsSanitize: false };
  scanGeoJSON(target, info);
  if (!info.hasValidCoord) {
    throw new Error("geojson must contain at least one coordinate");
  }

  const input = geojson as AllGeoJSON;
  const props = options.properties;
  if (target.type === "FeatureCollection") {
    return fallbackCenter(input, info.needsSanitize, true, props);
  }

  switch (target.type) {
    case "Point":
      return point(getCoord(target), props);

    case "Polygon": {
      const rings = target.coordinates;
      // First, we neutralize the feature (set it around coordinates [0,0]) to prevent rounding errors
      // We take any point to translate all the points around 0
      const centre = fallbackCenter(input, info.needsSanitize, false, props);
      const [tx, ty] = centre.geometry.coordinates;

      if (rings.length === 1) {
        const m = ringMoments(rings[0], tx, ty);
        if (
          !isNonCollinearRing(
            m.twoArea,
            m.absAreaSum,
            m.coordErrScale,
            COLLINEAR_EPS
          )
        ) {
          return centre;
        }
        const areaFactor = 1 / (6 * (m.twoArea * 0.5));
        const cx = tx + areaFactor * m.sixMx;
        const cy = ty + areaFactor * m.sixMy;
        return Number.isFinite(cx) && Number.isFinite(cy)
          ? point([cx, cy], props)
          : centre;
      }

      // Multi-ring polygon with holes: integrate each ring independently and
      // subtract all hole moments regardless of hole winding order.
      const [ptx, pty] = ringMean(rings[0]) ?? [tx, ty];
      const m = polygonMoments(rings, ptx, pty);
      const netEps = m.ddExact ? DD_ZERO_EPS : COLLINEAR_EPS;
      if (!(
        m.twoArea > m.absAreaSum * netEps &&
        m.twoArea > m.coordErrScale * COORD_QUANT_EPS
      )) {
        return centre;
      }
      const invThreeArea = 1 / (3 * m.twoArea);
      const cx = ptx + m.sixMx * invThreeArea;
      const cy = pty + m.sixMy * invThreeArea;
      return Number.isFinite(cx) && Number.isFinite(cy)
        ? point([cx, cy], props)
        : centre;
    }

    case "MultiPolygon": {
      const polys = target.coordinates;
      const centre = fallbackCenter(input, info.needsSanitize, false, props);
      const [tx, ty] = centre.geometry.coordinates;

      let totalArea = 0;
      let weightedX = 0;
      let weightedY = 0;

      for (let p = 0; p < polys.length; p++) {
        const poly = polys[p];
        if (!Array.isArray(poly) || !Array.isArray(poly[0])) {
          continue;
        }
        const memberOrigin = ringMean(poly[0]);
        if (!memberOrigin) continue;
        // Local neutralization per member polygon avoids cancellation for small distant islands
        const [ltx, lty] = memberOrigin;
        const m = polygonMoments(poly, ltx, lty);
        const netEps = m.ddExact ? DD_ZERO_EPS : COLLINEAR_EPS;
        if (!(
          m.twoArea > m.absAreaSum * netEps &&
          m.twoArea > m.coordErrScale * COORD_QUANT_EPS
        )) {
          continue;
        }
        const polyArea = m.twoArea * 0.5;
        const invThreeArea = 1 / (3 * m.twoArea);
        const pcx = ltx + m.sixMx * invThreeArea;
        const pcy = lty + m.sixMy * invThreeArea;
        if (!Number.isFinite(pcx) || !Number.isFinite(pcy)) continue;
        totalArea += polyArea;
        weightedX += polyArea * (pcx - tx);
        weightedY += polyArea * (pcy - ty);
      }

      if (!(totalArea > 0)) return centre;
      const cx = tx + weightedX / totalArea;
      const cy = ty + weightedY / totalArea;
      return Number.isFinite(cx) && Number.isFinite(cy)
        ? point([cx, cy], props)
        : centre;
    }

    default:
      return fallbackCenter(input, info.needsSanitize, true, props);
  }
}

export { centerOfMass };
export default centerOfMass;
