import { Feature, LineString, Position } from "geojson";

const F64_VIEW = new DataView(new ArrayBuffer(8));
const PI_OVER_180 = Math.PI / 180;
const TWO_PI = 2 * Math.PI;
const FOUR_PI = 4 * Math.PI;
const EQUATOR_TIE_TOL = 1e-12;

/**
 * Takes a ring and return true or false whether or not the ring is clockwise or counter-clockwise.
 *
 * @function
 * @param {Feature<LineString>|LineString|Array<Array<number>>} line to be evaluated
 * @returns {boolean} true/false
 * @example
 * var clockwiseRing = turf.lineString([[0,0],[1,1],[1,0],[0,0]]);
 * var counterClockwiseRing = turf.lineString([[0,0],[1,0],[1,1],[0,0]]);
 *
 * turf.booleanClockwise(clockwiseRing)
 * //=true
 * turf.booleanClockwise(counterClockwiseRing)
 * //=false
 */
function booleanClockwise(
  line: Feature<LineString> | LineString | Position[]
): boolean {
  const ring = extractAndValidateRing(line);
  const m = ring.length;
  if (m < 3) {
    return false;
  }

  const isClosed =
    ring[0][0] === ring[m - 1][0] && ring[0][1] === ring[m - 1][1];
  const n = isClosed ? m - 1 : m;
  if (n < 3) {
    return false;
  }

  let allGeo360 = true;
  for (let i = 0; i < n; i++) {
    if (Math.abs(ring[i][0]) > 360 || Math.abs(ring[i][1]) > 90) {
      allGeo360 = false;
      break;
    }
  }

  if (allGeo360) {
    let totalShift = 0;
    let hasAntimeridianJump = false;
    let unwrappedLon = ring[0][0];
    let minUnwrappedLon = unwrappedLon;
    let maxUnwrappedLon = unwrappedLon;

    for (let i = 0; i < n; i++) {
      const currLon = ring[i][0];
      const nextLon = ring[i + 1 === n ? 0 : i + 1][0];
      const shift = wrapLonShift(nextLon - currLon);
      if (shift !== 0) {
        hasAntimeridianJump = true;
        totalShift += shift;
      }
      if (i + 1 < n) {
        unwrappedLon = nextLon + 360 * totalShift;
        if (unwrappedLon < minUnwrappedLon) minUnwrappedLon = unwrappedLon;
        if (unwrappedLon > maxUnwrappedLon) maxUnwrappedLon = unwrappedLon;
      }
    }

    if (totalShift !== 0) {
      return isPolarRingClockwise(ring, n, totalShift);
    }

    if (hasAntimeridianJump && minUnwrappedLon !== maxUnwrappedLon) {
      return ringSignedAreaSign(ring, n, true) < 0;
    }
  }

  return ringSignedAreaSign(ring, n, false) < 0;
}

// Validates that input is a LineString Feature, LineString Geometry, or Position[] with finite numbers.
function extractAndValidateRing(line: unknown): Position[] {
  if (line === null || line === undefined) {
    throw new Error("line is required");
  }
  if (typeof line !== "object") {
    throw new Error(
      "line must be a LineString Feature, LineString Geometry, or an Array of positions"
    );
  }

  let coords: unknown;
  if (Array.isArray(line)) {
    coords = line;
  } else {
    const obj = line as {
      type?: unknown;
      geometry?: unknown;
      coordinates?: unknown;
    };
    if (obj.type === "Feature") {
      if (
        !obj.geometry ||
        typeof obj.geometry !== "object" ||
        (obj.geometry as { type?: unknown }).type !== "LineString"
      ) {
        throw new Error(
          "line must be a LineString Feature, LineString Geometry, or an Array of positions"
        );
      }
      coords = (obj.geometry as { coordinates?: unknown }).coordinates;
    } else if (obj.type === "LineString") {
      coords = obj.coordinates;
    } else {
      throw new Error(
        "line must be a LineString Feature, LineString Geometry, or an Array of positions"
      );
    }
  }

  if (!Array.isArray(coords)) {
    throw new Error("coordinates must be an Array of positions");
  }

  for (let i = 0; i < coords.length; i++) {
    if (!(i in coords)) {
      throw new Error("coordinates must not contain sparse entries");
    }
    const pos = coords[i];
    if (!Array.isArray(pos) || pos.length < 2) {
      throw new Error(
        "each position must be an Array of at least 2 finite numbers"
      );
    }
    if (
      typeof pos[0] !== "number" ||
      !Number.isFinite(pos[0]) ||
      typeof pos[1] !== "number" ||
      !Number.isFinite(pos[1])
    ) {
      throw new Error("coordinates must contain finite numbers");
    }
    for (let k = 2; k < pos.length; k++) {
      if (typeof pos[k] === "number" && !Number.isFinite(pos[k])) {
        throw new Error("coordinates must contain finite numbers");
      }
    }
  }

  return coords as Position[];
}

// Exact integer 360-degree shift bringing rawDelta in [-720, 720] into [-180, 180], preserving +-180 signs.
function wrapLonShift(rawDelta: number): number {
  if (rawDelta >= -180 && rawDelta <= 180) {
    return 0;
  }
  if (rawDelta > 180) {
    return rawDelta <= 540 ? -1 : -2;
  }
  return rawDelta >= -540 ? 1 : 2;
}

// Selects the nearer pole (+1 north, -1 south) for Eriksson colatitude conditioning.
function ringFlip(coords: Position[], n: number): 1 | -1 {
  let latSum = 0;
  for (let i = 0; i < n; i++) {
    latSum += coords[i][1];
  }
  return latSum < 0 ? -1 : 1;
}

// Exact spherical excess (Eriksson / D3-geo colatitude half-angle formula) anchored at `flip` pole.
function erikssonTotal(coords: Position[], n: number, flip: 1 | -1): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[i + 1 === n ? 0 : i + 1];
    const rawDelta = p2[0] - p1[0];
    const dLonDeg = rawDelta + 360 * wrapLonShift(rawDelta);
    const dLon = dLonDeg * PI_OVER_180;
    const halfColat1 = ((90 - flip * p1[1]) * PI_OVER_180) / 2;
    const halfColat2 = ((90 - flip * p2[1]) * PI_OVER_180) / 2;
    const s1 = Math.sin(halfColat1);
    const c1 = Math.cos(halfColat1);
    const s2 = Math.sin(halfColat2);
    const c2 = Math.cos(halfColat2);
    const prod = s1 * s2;
    total +=
      2 * Math.atan2(prod * Math.sin(dLon), c1 * c2 + prod * Math.cos(dLon));
  }
  return total;
}

// Exact signed spherical excess between great-circle edges and the equator (avoids 2*pi cancellation near equator).
function eqExcessTotal(coords: Position[], n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[i + 1 === n ? 0 : i + 1];
    const rawDelta = p2[0] - p1[0];
    const dLonDeg = rawDelta + 360 * wrapLonShift(rawDelta);
    const halfDLon = (dLonDeg * PI_OVER_180) / 2;
    const sinHalfDLon =
      dLonDeg === 180 ? 1 : dLonDeg === -180 ? -1 : Math.sin(halfDLon);
    const cosHalfDLon =
      dLonDeg === 180 || dLonDeg === -180 ? 0 : Math.cos(halfDLon);
    const halfLatSum = ((p1[1] + p2[1]) * PI_OVER_180) / 2;
    const halfLatDiff = ((p1[1] - p2[1]) * PI_OVER_180) / 2;
    total +=
      2 *
      Math.atan2(
        sinHalfDLon * Math.sin(halfLatSum),
        cosHalfDLon * Math.cos(halfLatDiff)
      );
  }
  return total;
}

// Determines RFC 7946 clockwise orientation for a polar-enclosing geographic ring.
function isPolarRingClockwise(
  coords: Position[],
  n: number,
  totalShift: number
): boolean {
  const flip = ringFlip(coords, n);
  const sign = totalShift > 0 ? 1 : -1;
  let raw = (sign * erikssonTotal(coords, n, flip)) / Math.abs(totalShift);
  raw = raw < 0 ? ((raw % FOUR_PI) + FOUR_PI) % FOUR_PI : raw % FOUR_PI;
  const north = flip === 1 ? raw : FOUR_PI - raw;

  if (Math.abs(totalShift) === 1 && Math.abs(north - TWO_PI) < 0.5) {
    const eqExcess = sign * eqExcessTotal(coords, n);
    if (Math.abs(eqExcess) <= EQUATOR_TIE_TOL) {
      return totalShift < 0;
    }
    return eqExcess > 0 ? totalShift < 0 : totalShift > 0;
  }

  if (Math.abs(north - TWO_PI) <= EQUATOR_TIE_TOL) {
    return totalShift < 0;
  }
  return north < TWO_PI ? totalShift < 0 : totalShift > 0;
}

// Computes exact sign (+1 CCW, -1 CW, 0 zero area) of twice the cyclic ring's signed area.
// Uses origin-shifted float64 shoelace with a rigorous error bound and exact BigInt fallback.
function ringSignedAreaSign(
  ring: Position[],
  n: number,
  unwrap: boolean
): -1 | 0 | 1 {
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let area2 = 0;
  let absSum = 0;

  if (!unwrap) {
    let ux = ring[1][0] - x0;
    let uy = ring[1][1] - y0;
    for (let i = 1; i < n - 1; i++) {
      const vx = ring[i + 1][0] - x0;
      const vy = ring[i + 1][1] - y0;
      const p1 = ux * vy;
      const p2 = uy * vx;
      area2 += p1 - p2;
      absSum += Math.abs(p1) + Math.abs(p2);
      ux = vx;
      uy = vy;
    }
  } else {
    let k = wrapLonShift(ring[1][0] - x0);
    let ux = ring[1][0] + 360 * k - x0;
    let uy = ring[1][1] - y0;
    let uPad = 720 * (Math.abs(k) + 1);
    for (let i = 1; i < n - 1; i++) {
      k += wrapLonShift(ring[i + 1][0] - ring[i][0]);
      const vx = ring[i + 1][0] + 360 * k - x0;
      const vy = ring[i + 1][1] - y0;
      const vPad = 720 * (Math.abs(k) + 1);
      const p1 = ux * vy;
      const p2 = uy * vx;
      area2 += p1 - p2;
      absSum +=
        (Math.abs(ux) + uPad) * Math.abs(vy) +
        (Math.abs(vx) + vPad) * Math.abs(uy);
      ux = vx;
      uy = vy;
      uPad = vPad;
    }
  }

  const terms = n - 2;
  if (
    Number.isFinite(area2) &&
    Number.isFinite(absSum) &&
    absSum >= 1e-240 &&
    absSum <= 1e240 &&
    terms < 1e7 &&
    Math.abs(area2) > (2 * terms + 16) * Number.EPSILON * absSum
  ) {
    return area2 > 0 ? 1 : -1;
  }

  return ringSignedAreaSignExact(ring, n, unwrap);
}

// Extracts exact IEEE-754 dyadic rational [mantissa, exponent] representing mantissa * 2^exponent.
function floatToDyadic(x: number): [bigint, number] {
  if (x === 0) return [0n, 0];
  F64_VIEW.setFloat64(0, x, false);
  const bits = F64_VIEW.getBigUint64(0, false);
  const neg = bits >> 63n !== 0n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & 0xfffffffffffffn;
  const mag = expBits === 0 ? frac : (1n << 52n) | frac;
  const exp = expBits === 0 ? -1074 : expBits - 1075;
  return [neg ? -mag : mag, exp];
}

// Aligns a finite float64 onto an exact BigInt grid scaled by 2^(-minExp).
function toAlignedBigInt(val: number, minExp: number): bigint {
  if (val === 0) return 0n;
  const [mant, exp] = floatToDyadic(val);
  return mant << BigInt(exp - minExp);
}

// Overflow/underflow-proof exact signed area sign via IEEE-754 dyadic BigInt arithmetic.
function ringSignedAreaSignExact(
  ring: Position[],
  n: number,
  unwrap: boolean
): -1 | 0 | 1 {
  let minEx = Infinity;
  let minEy = Infinity;

  for (let i = 0; i < n; i++) {
    const x = ring[i][0];
    const y = ring[i][1];
    if (x !== 0) {
      const [, ex] = floatToDyadic(x);
      if (ex < minEx) minEx = ex;
    }
    if (y !== 0) {
      const [, ey] = floatToDyadic(y);
      if (ey < minEy) minEy = ey;
    }
  }

  if (minEy === Infinity) {
    return 0;
  }
  if (unwrap) {
    if (minEx === Infinity || minEx > 0) {
      minEx = 0;
    }
  } else if (minEx === Infinity) {
    return 0;
  }

  const x0 = toAlignedBigInt(ring[0][0], minEx);
  const y0 = toAlignedBigInt(ring[0][1], minEy);
  let sum = 0n;

  if (!unwrap) {
    let ux = toAlignedBigInt(ring[1][0], minEx) - x0;
    let uy = toAlignedBigInt(ring[1][1], minEy) - y0;
    for (let i = 1; i < n - 1; i++) {
      const vx = toAlignedBigInt(ring[i + 1][0], minEx) - x0;
      const vy = toAlignedBigInt(ring[i + 1][1], minEy) - y0;
      sum += ux * vy - uy * vx;
      ux = vx;
      uy = vy;
    }
  } else {
    const shiftUnit = 360n << BigInt(-minEx);
    let k = wrapLonShift(ring[1][0] - ring[0][0]);
    let ux = toAlignedBigInt(ring[1][0], minEx) + BigInt(k) * shiftUnit - x0;
    let uy = toAlignedBigInt(ring[1][1], minEy) - y0;
    for (let i = 1; i < n - 1; i++) {
      k += wrapLonShift(ring[i + 1][0] - ring[i][0]);
      const vx =
        toAlignedBigInt(ring[i + 1][0], minEx) + BigInt(k) * shiftUnit - x0;
      const vy = toAlignedBigInt(ring[i + 1][1], minEy) - y0;
      sum += ux * vy - uy * vx;
      ux = vx;
      uy = vy;
    }
  }

  return sum > 0n ? 1 : sum < 0n ? -1 : 0;
}

export { booleanClockwise };
export default booleanClockwise;
