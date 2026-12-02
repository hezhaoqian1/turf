import { Feature, FeatureCollection, Geometry, Position } from "geojson";
import { earthRadius } from "@turf/helpers";

/**
 * Calculates the geodesic area in square meters of one or more polygons.
 *
 * @function
 * @param {GeoJSON} geojson input polygon(s) as {@link Geometry}, {@link Feature}, or {@link FeatureCollection}
 * @returns {number} area in square meters
 * @example
 * var polygon = turf.polygon([[[125, -15], [113, -22], [154, -27], [144, -15], [125, -15]]]);
 *
 * var area = turf.area(polygon);
 *
 * //addToMap
 * var addToMap = [polygon]
 * polygon.properties.area = area
 */
function area(
  geojson:
    | Feature<Geometry | null, unknown>
    | FeatureCollection<Geometry | null, unknown>
    | Geometry
): number {
  if (!geojson) {
    return 0;
  }
  if (geojson.type === "Feature") {
    return calculateArea(geojson.geometry);
  }
  if (geojson.type === "FeatureCollection") {
    let total = 0;
    for (let i = 0; i < geojson.features.length; i++) {
      const feature = geojson.features[i];
      if (feature) {
        total += calculateArea(feature.geometry);
      }
    }
    return total;
  }
  return calculateArea(geojson);
}

/**
 * Calculate Area
 *
 * @private
 * @param {Geometry} geom GeoJSON Geometries
 * @returns {number} area
 */
function calculateArea(geom: Geometry | null): number {
  if (!geom) {
    return 0;
  }
  let total = 0;
  switch (geom.type) {
    case "Polygon":
      return polygonArea(geom.coordinates);
    case "MultiPolygon":
      for (let i = 0; i < geom.coordinates.length; i++) {
        total += polygonArea(geom.coordinates[i]);
      }
      return total;
    case "GeometryCollection":
      for (let i = 0; i < geom.geometries.length; i++) {
        total += calculateArea(geom.geometries[i]);
      }
      return total;
    case "Point":
    case "MultiPoint":
    case "LineString":
    case "MultiLineString":
      return 0;
  }
  return 0;
}

interface RingMeta {
  coords: Position[];
  n: number;
  allGeo360: boolean;
  allInGeoRange: boolean;
  hasAntimeridianJump: boolean;
  isPolar: boolean;
  needsExactSphere: boolean;
  netWrappedLon: number;
  hitsNorth: boolean;
  hitsSouth: boolean;
  hasNorthPoleLonSweep: boolean;
  hasSouthPoleLonSweep: boolean;
}

function validatePositionFinite(pos: Position | undefined): boolean {
  if (!Array.isArray(pos) || pos.length < 2) {
    if (Array.isArray(pos)) {
      for (let k = 0; k < pos.length; k++) {
        if (typeof pos[k] === "number" && !Number.isFinite(pos[k])) {
          throw new Error("coordinates must contain finite numbers");
        }
      }
    }
    return false;
  }
  for (let k = 0; k < pos.length; k++) {
    if (typeof pos[k] === "number" && !Number.isFinite(pos[k])) {
      throw new Error("coordinates must contain finite numbers");
    }
  }
  return typeof pos[0] === "number" && typeof pos[1] === "number";
}

function emptyRingMeta(coords: Position[]): RingMeta {
  return {
    coords,
    n: 0,
    allGeo360: false,
    allInGeoRange: false,
    hasAntimeridianJump: false,
    isPolar: false,
    needsExactSphere: false,
    netWrappedLon: 0,
    hitsNorth: false,
    hitsSouth: false,
    hasNorthPoleLonSweep: false,
    hasSouthPoleLonSweep: false,
  };
}

function analyzeRing(coords: Position[]): RingMeta {
  if (!Array.isArray(coords) || coords.length === 0) {
    return emptyRingMeta(coords);
  }
  if (coords.length < 4) {
    for (let i = 0; i < coords.length; i++) {
      validatePositionFinite(coords[i]);
    }
    return emptyRingMeta(coords);
  }
  const last = coords.length - 1;
  let allValidPos =
    validatePositionFinite(coords[0]) && validatePositionFinite(coords[last]);
  const isClosed =
    allValidPos &&
    coords[0][0] === coords[last][0] &&
    coords[0][1] === coords[last][1];
  const n = isClosed ? last : coords.length;

  let allGeo360 = allValidPos;
  let allInGeoRange = allValidPos;
  let hasAntimeridianJump = false;
  let netWrappedLon = 0;
  let unwrappedLon = allValidPos ? coords[0][0] : 0;
  let minLon = unwrappedLon;
  let maxLon = unwrappedLon;
  let touchesNorthPole = false;
  let touchesSouthPole = false;
  let crossesNorthPole = false;
  let crossesSouthPole = false;
  let hasAntipodalEdge = false;
  let hasNorthPoleLonSweep = false;
  let hasSouthPoleLonSweep = false;

  for (let i = 0; i < n; i++) {
    const curr = coords[i];
    if (!validatePositionFinite(curr)) {
      allValidPos = false;
      allGeo360 = false;
      allInGeoRange = false;
      continue;
    }
    if (!allGeo360) {
      continue;
    }
    const currLon = curr[0];
    const currLat = curr[1];
    if (Math.abs(currLon) > 360 || Math.abs(currLat) > 90) {
      allGeo360 = false;
      allInGeoRange = false;
      continue;
    }
    const next = coords[i + 1 === n ? 0 : i + 1];
    if (!validatePositionFinite(next)) {
      allValidPos = false;
      allGeo360 = false;
      allInGeoRange = false;
      continue;
    }
    const nextLon = next[0];
    const nextLat = next[1];
    if (Math.abs(nextLon) > 360 || Math.abs(nextLat) > 90) {
      allGeo360 = false;
      allInGeoRange = false;
      continue;
    }
    if (Math.abs(currLon) > 180 || Math.abs(nextLon) > 180) {
      allInGeoRange = false;
    }

    const currNorth = currLat === 90;
    const currSouth = currLat === -90;
    const nextNorth = nextLat === 90;
    const nextSouth = nextLat === -90;
    if (currNorth) touchesNorthPole = true;
    if (currSouth) touchesSouthPole = true;

    const rawDelta = nextLon - currLon;
    const delta = wrapLonDeltaDeg(rawDelta);
    if (delta !== rawDelta) {
      hasAntimeridianJump = true;
    }
    if (currNorth && nextNorth && delta !== 0) {
      hasNorthPoleLonSweep = true;
    }
    if (currSouth && nextSouth && delta !== 0) {
      hasSouthPoleLonSweep = true;
    }
    if (
      !currNorth &&
      !currSouth &&
      !nextNorth &&
      !nextSouth &&
      Math.abs(Math.abs(delta) - 180) <= OPP_MERIDIAN_EPS
    ) {
      const latSum = currLat + nextLat;
      if (latSum > 0) {
        crossesNorthPole = true;
      } else if (latSum < 0) {
        crossesSouthPole = true;
      } else {
        hasAntipodalEdge = true;
      }
    }

    netWrappedLon += delta;
    if (i + 1 < n) {
      unwrappedLon = stepUnwrappedLon(unwrappedLon, nextLon);
      if (unwrappedLon < minLon) minLon = unwrappedLon;
      if (unwrappedLon > maxLon) maxLon = unwrappedLon;
    }
  }

  if (!allValidPos) {
    return emptyRingMeta(coords);
  }

  const hitsNorth = allGeo360 && (touchesNorthPole || crossesNorthPole);
  const hitsSouth = allGeo360 && (touchesSouthPole || crossesSouthPole);
  const hitsAnyPole = hitsNorth || hitsSouth;
  const isPolar =
    allGeo360 &&
    !hitsAnyPole &&
    !hasAntipodalEdge &&
    Math.abs(netWrappedLon) > 180;
  const crossesAntimeridian =
    allGeo360 &&
    ((minLon < 180 && maxLon > 180) ||
      (minLon < -180 && maxLon > -180) ||
      maxLon - minLon > 180 ||
      (!allInGeoRange && hasAntimeridianJump));

  return {
    coords,
    n,
    allGeo360,
    allInGeoRange,
    hasAntimeridianJump,
    isPolar,
    needsExactSphere:
      isPolar || crossesAntimeridian || (hitsAnyPole && !hasAntipodalEdge),
    netWrappedLon,
    hitsNorth,
    hitsSouth,
    hasNorthPoleLonSweep,
    hasSouthPoleLonSweep,
  };
}

function polygonArea(coords: Position[][]): number {
  if (!coords || coords.length === 0) {
    return 0;
  }
  const outer = analyzeRing(coords[0]);
  const rings: RingMeta[] = [outer];
  let allRingsGeo360 = outer.allGeo360;
  let needsExactSphere = outer.needsExactSphere;
  for (let i = 1; i < coords.length; i++) {
    const hole = analyzeRing(coords[i]);
    rings.push(hole);
    if (hole.n > 0 && !hole.allGeo360) {
      allRingsGeo360 = false;
    }
    if (hole.needsExactSphere) {
      needsExactSphere = true;
    }
  }
  if (outer.n === 0) {
    return 0;
  }

  if (!allRingsGeo360 || !needsExactSphere) {
    let total = Math.abs(chamberlainDuquetteRingArea(outer));
    for (let i = 1; i < rings.length; i++) {
      if (rings[i].n > 0) {
        total -= Math.abs(chamberlainDuquetteRingArea(rings[i]));
      }
    }
    return total < 0 ? 0 : total;
  }

  if (!outer.isPolar) {
    const outerInfo = outerNonPolarSolidInfo(outer);
    let total = outerInfo.solid;
    for (let i = 1; i < rings.length; i++) {
      const hole = rings[i];
      if (hole.n === 0) continue;
      total -= hole.isPolar
        ? polarCapInfo(hole.coords, hole.n, hole.netWrappedLon).cap
        : holeNonPolarSolidAngle(hole, outerInfo.enclosesPole);
    }
    return total <= 0 ? 0 : total * SPHERE_RADIUS_SQ;
  }

  const outerCap = polarCapInfo(outer.coords, outer.n, outer.netWrappedLon);
  let polarHoleCount = 0;
  let singlePolarHole: PolarCapInfo | null = null;
  let polarHolesSolid = 0;
  const nonPolarHoles: RingMeta[] = [];

  for (let i = 1; i < rings.length; i++) {
    const hole = rings[i];
    if (hole.n === 0) continue;
    if (!hole.isPolar) {
      nonPolarHoles.push(hole);
      continue;
    }
    const holeCap = polarCapInfo(hole.coords, hole.n, hole.netWrappedLon);
    polarHoleCount++;
    if (polarHoleCount === 1) {
      singlePolarHole = holeCap;
    }
    polarHolesSolid += holeCap.cap;
  }

  const outerEnclosesPole: 1 | -1 | 0 =
    polarHoleCount === 0 ? outerCap.nearPole : 0;
  let nonPolarHolesSolid = 0;
  for (let i = 0; i < nonPolarHoles.length; i++) {
    nonPolarHolesSolid += holeNonPolarSolidAngle(
      nonPolarHoles[i],
      outerEnclosesPole
    );
  }

  let bandSolid: number;
  if (polarHoleCount === 1 && singlePolarHole !== null) {
    // Continuous RFC 7946 spherical-cap subtraction across all latitudes (no equator cliff):
    // netWrappedLon > 0 (CCW around N pole) encloses North side; < 0 (CW) encloses South side.
    // Use pole-anchored excess near +-90 deg and equatorial excess near 0 deg so neither
    // polar micro-annuli nor narrow equatorial bands suffer 2*pi/4*pi cancellation.
    const bothSingleWinding =
      Math.abs(Math.abs(outerCap.netWrappedLon) - 360) < 1 &&
      Math.abs(Math.abs(singlePolarHole.netWrappedLon) - 360) < 1;
    let diffNorth: number;
    if (
      outerCap.nearPole === 1 &&
      singlePolarHole.nearPole === 1 &&
      outerCap.north < Math.PI &&
      singlePolarHole.north < Math.PI
    ) {
      diffNorth = outerCap.north - singlePolarHole.north;
    } else if (
      outerCap.nearPole === -1 &&
      singlePolarHole.nearPole === -1 &&
      outerCap.south < Math.PI &&
      singlePolarHole.south < Math.PI
    ) {
      diffNorth = singlePolarHole.south - outerCap.south;
    } else if (bothSingleWinding) {
      diffNorth = singlePolarHole.eqExcess - outerCap.eqExcess;
    } else {
      diffNorth =
        outerCap.nearPole === -1 && singlePolarHole.nearPole === -1
          ? singlePolarHole.south - outerCap.south
          : outerCap.north - singlePolarHole.north;
    }
    bandSolid = outerCap.netWrappedLon > 0 ? diffNorth : -diffNorth;
  } else {
    bandSolid = outerCap.cap - polarHolesSolid;
  }

  const total = bandSolid - nonPolarHolesSolid;
  return total <= 0 ? 0 : total * SPHERE_RADIUS_SQ;
}

/**
 * @private
 * A constant factor used to compute the area of a polygon.
 * It's derived from the square of the Earth's radius divided by 2.
 *
 * @type {number}
 */
const FACTOR = (earthRadius * earthRadius) / 2;

/**
 * @private
 * A constant used for converting degrees to radians.
 * Represents the ratio of PI to 180.
 *
 * @type {number}
 */
const PI_OVER_180 = Math.PI / 180;

const TWO_PI = 2 * Math.PI;
const FOUR_PI = 4 * Math.PI;
const SPHERE_RADIUS_SQ = earthRadius * earthRadius;
const OPP_MERIDIAN_EPS = 1e-12;

interface PolarCapInfo {
  north: number;
  south: number;
  eqExcess: number;
  cap: number;
  nearPole: 1 | -1;
  netWrappedLon: number;
}

interface NonPolarSolidInfo {
  solid: number;
  enclosesPole: 1 | -1 | 0 | 2;
}

// Shortest signed longitude delta in [-180, 180], preserving +-180 edge signs.
function wrapLonDeltaDeg(rawDelta: number): number {
  if (rawDelta >= -180 && rawDelta <= 180) {
    return rawDelta;
  }
  if (rawDelta > 180 && rawDelta <= 540) {
    return rawDelta - 360;
  }
  if (rawDelta < -180 && rawDelta >= -540) {
    return rawDelta + 360;
  }
  if (!Number.isFinite(rawDelta)) {
    return rawDelta;
  }
  const wrapped = ((((rawDelta + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && rawDelta > 0 ? 180 : wrapped;
}

// Advance unwrapped longitude to exact nextLon + 360*k (avoids 1-ULP drift across +-180).
function stepUnwrappedLon(prevUnwrapped: number, nextLon: number): number {
  const step = wrapLonDeltaDeg(nextLon - prevUnwrapped);
  const cycles = Math.round((prevUnwrapped + step - nextLon) / 360);
  return cycles === 0 ? nextLon : nextLon + cycles * 360;
}

function ringFlip(coords: Position[], n: number): 1 | -1 {
  let latSum = 0;
  for (let i = 0; i < n; i++) {
    latSum += coords[i][1];
  }
  return latSum < 0 ? -1 : 1;
}

// Exact spherical excess (Eriksson / D3-geo colatitude half-angle formula)
// anchored at the pole selected by `flip` (+1 north, -1 south).
function erikssonTotal(coords: Position[], n: number, flip: 1 | -1): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[i + 1 === n ? 0 : i + 1];
    if (flip * p1[1] === 90 || flip * p2[1] === 90) {
      continue;
    }
    const dLonDeg = wrapLonDeltaDeg(p2[0] - p1[0]);
    const absDLonDeg = Math.abs(dLonDeg);
    if (absDLonDeg === 180) {
      const signedLatSum = flip * (p1[1] + p2[1]);
      if (signedLatSum < 0) {
        total += dLonDeg < 0 ? -TWO_PI : TWO_PI;
      }
      continue;
    }
    // Near +-180 deg, Math.sin(Math.PI) leaves ~1.22e-16 residual error;
    // using sin(pi - |dLon|) yields full precision near +-180.
    const sinDLon =
      absDLonDeg > 90
        ? Math.sign(dLonDeg) * Math.sin((180 - absDLonDeg) * PI_OVER_180)
        : Math.sin(dLonDeg * PI_OVER_180);
    const cosDLon = absDLonDeg === 90 ? 0 : Math.cos(dLonDeg * PI_OVER_180);
    const halfColat1 = ((90 - flip * p1[1]) * PI_OVER_180) / 2;
    const halfColat2 = ((90 - flip * p2[1]) * PI_OVER_180) / 2;
    const s1 = Math.sin(halfColat1);
    const c1 = Math.cos(halfColat1);
    const s2 = Math.sin(halfColat2);
    const c2 = Math.cos(halfColat2);
    const prod = s1 * s2;
    total += 2 * Math.atan2(prod * sinDLon, c1 * c2 + prod * cosDLon);
  }
  return total;
}

// Convert (lon, lat) in degrees to a canonical 3D unit vector on S^2 invariant under +-180 & pole lon.
function toUnitSphereVec(lon: number, lat: number): [number, number, number] {
  if (lat === 90) {
    return [0, 0, 1];
  }
  if (lat === -90) {
    return [0, 0, -1];
  }
  let w = ((((lon + 180) % 360) + 360) % 360) - 180;
  if (w === -180) {
    w = 180;
  }
  const phi = lat * PI_OVER_180;
  const cph = Math.cos(phi);
  const sph = Math.sin(phi);
  if (w === 0) return [cph, 0, sph];
  if (w === 180) return [-cph, 0, sph];
  if (w === 90) return [0, cph, sph];
  if (w === -90) return [0, -cph, sph];
  const lam = w * PI_OVER_180;
  return [cph * Math.cos(lam), cph * Math.sin(lam), sph];
}

// Coordinate-free Gauss-Bonnet left-hand solid angle in [0, 4*pi) for rings touching/crossing both poles.
function gaussBonnetSolidAngle(coords: Position[], n: number): number {
  const pts: [number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    const v = toUnitSphereVec(coords[i][0], coords[i][1]);
    if (pts.length > 0) {
      const prev = pts[pts.length - 1];
      const dx = v[0] - prev[0];
      const dy = v[1] - prev[1];
      const dz = v[2] - prev[2];
      if (dx * dx + dy * dy + dz * dz <= 1e-30) {
        continue;
      }
    }
    pts.push(v);
  }
  if (pts.length > 1) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    const dx = first[0] - last[0];
    const dy = first[1] - last[1];
    const dz = first[2] - last[2];
    if (dx * dx + dy * dy + dz * dz <= 1e-30) {
      pts.pop();
    }
  }
  const m = pts.length;
  if (m < 3) {
    return 0;
  }
  const normals: [number, number, number][] = new Array(m);
  for (let i = 0; i < m; i++) {
    const a = pts[i];
    const b = pts[i + 1 === m ? 0 : i + 1];
    const cx = a[1] * b[2] - a[2] * b[1];
    const cy = a[2] * b[0] - a[0] * b[2];
    const cz = a[0] * b[1] - a[1] * b[0];
    const cn = Math.hypot(cx, cy, cz);
    if (cn <= 1e-15) {
      return Number.NaN;
    }
    normals[i] = [cx / cn, cy / cn, cz / cn];
  }
  let turnSum = 0;
  for (let i = 0; i < m; i++) {
    const np = normals[i === 0 ? m - 1 : i - 1];
    const nc = normals[i];
    const p = pts[i];
    const sx = np[1] * nc[2] - np[2] * nc[1];
    const sy = np[2] * nc[0] - np[0] * nc[2];
    const sz = np[0] * nc[1] - np[1] * nc[0];
    const sinTurn = sx * p[0] + sy * p[1] + sz * p[2];
    const cosTurn = np[0] * nc[0] + np[1] * nc[1] + np[2] * nc[2];
    turnSum += Math.atan2(sinTurn, cosTurn);
  }
  return (((TWO_PI - turnSum) % FOUR_PI) + FOUR_PI) % FOUR_PI;
}

// Exact signed spherical excess between each great-circle edge and the equator:
//   dLon - E_N(edge) = 2 * atan2(sin(dLon/2) * sin((lat1+lat2)/2), cos(dLon/2) * cos((lat1-lat2)/2))
// Summing around a single-winding polar ring gives 2*pi - north directly without 2*pi cancellation.
function eqExcessTotal(coords: Position[], n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[i + 1 === n ? 0 : i + 1];
    const dLonDeg = wrapLonDeltaDeg(p2[0] - p1[0]);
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

// Exact North/South solid angles in [0, 4*pi], equatorial excess 2*pi - north, and smaller cap in [0, 2*pi].
function polarCapInfo(
  coords: Position[],
  n: number,
  netWrappedLon: number
): PolarCapInfo {
  const flip = ringFlip(coords, n);
  let raw = (netWrappedLon > 0 ? 1 : -1) * erikssonTotal(coords, n, flip);
  raw = raw < 0 ? ((raw % FOUR_PI) + FOUR_PI) % FOUR_PI : raw % FOUR_PI;
  const north = flip === 1 ? raw : FOUR_PI - raw;
  const south = flip === -1 ? raw : FOUR_PI - raw;
  const eqExcess = (netWrappedLon > 0 ? 1 : -1) * eqExcessTotal(coords, n);
  const nearPole: 1 | -1 = north <= TWO_PI ? 1 : -1;
  const cap = nearPole === 1 ? north : south;
  return { north, south, eqExcess, cap, nearPole, netWrappedLon };
}

// Exact solid angle for a non-polar outer ring, anchoring at a hit pole (or Gauss-Bonnet if both poles hit)
// so +-180 aliasing and pole longitudes never trigger antipodal singularities or complement flips.
function outerNonPolarSolidInfo(ring: RingMeta): NonPolarSolidInfo {
  if (ring.hitsNorth && ring.hitsSouth) {
    if (ring.hasSouthPoleLonSweep) {
      const solid = Math.min(
        Math.abs(erikssonTotal(ring.coords, ring.n, 1)),
        FOUR_PI
      );
      return {
        solid,
        enclosesPole: solid > FOUR_PI - 1e-6 ? 2 : 0,
      };
    }
    if (ring.hasNorthPoleLonSweep) {
      const solid = Math.min(
        Math.abs(erikssonTotal(ring.coords, ring.n, -1)),
        FOUR_PI
      );
      return {
        solid,
        enclosesPole: solid > FOUR_PI - 1e-6 ? 2 : 0,
      };
    }
    const gb = gaussBonnetSolidAngle(ring.coords, ring.n);
    if (Number.isFinite(gb)) {
      return { solid: Math.min(gb, FOUR_PI - gb), enclosesPole: 0 };
    }
  }
  if (ring.hitsNorth !== ring.hitsSouth) {
    const flip: 1 | -1 = ring.hitsNorth ? 1 : -1;
    const sweepsHitPole = ring.hitsNorth
      ? ring.hasNorthPoleLonSweep
      : ring.hasSouthPoleLonSweep;
    const e = erikssonTotal(ring.coords, ring.n, flip);
    const absE = Math.min(Math.abs(e), FOUR_PI);
    if (!sweepsHitPole && absE > TWO_PI && flip * e < 0) {
      return {
        solid: FOUR_PI - absE,
        enclosesPole: flip === 1 ? -1 : 1,
      };
    }
    return { solid: absE, enclosesPole: 0 };
  }
  const flip = ringFlip(ring.coords, ring.n);
  return {
    solid: Math.min(
      Math.abs(erikssonTotal(ring.coords, ring.n, flip)),
      FOUR_PI
    ),
    enclosesPole: 0,
  };
}

// Exact solid angle for a non-polar hole ring, aligned with outer ring's enclosed pole if 1-pole-touching.
function holeNonPolarSolidAngle(
  ring: RingMeta,
  outerEnclosesPole: 1 | -1 | 0 | 2
): number {
  if (ring.hitsNorth && ring.hitsSouth) {
    if (ring.hasSouthPoleLonSweep) {
      return Math.min(Math.abs(erikssonTotal(ring.coords, ring.n, 1)), FOUR_PI);
    }
    if (ring.hasNorthPoleLonSweep) {
      return Math.min(
        Math.abs(erikssonTotal(ring.coords, ring.n, -1)),
        FOUR_PI
      );
    }
    const gb = gaussBonnetSolidAngle(ring.coords, ring.n);
    if (Number.isFinite(gb)) {
      return Math.min(gb, FOUR_PI - gb);
    }
  }
  if (ring.hitsNorth !== ring.hitsSouth) {
    const flip: 1 | -1 = ring.hitsNorth ? 1 : -1;
    const sweepsHitPole = ring.hitsNorth
      ? ring.hasNorthPoleLonSweep
      : ring.hasSouthPoleLonSweep;
    const e = erikssonTotal(ring.coords, ring.n, flip);
    const absE = Math.min(Math.abs(e), FOUR_PI);
    const oppPole: 1 | -1 = flip === 1 ? -1 : 1;
    if (
      !sweepsHitPole &&
      absE > TWO_PI &&
      (outerEnclosesPole === oppPole ||
        (outerEnclosesPole === 2 && flip * e > 0))
    ) {
      return FOUR_PI - absE;
    }
    return absE;
  }
  const flip = ringFlip(ring.coords, ring.n);
  return Math.min(Math.abs(erikssonTotal(ring.coords, ring.n, flip)), FOUR_PI);
}

/**
 * @private
 * Calculate the approximate area of the polygon were it projected onto the earth.
 * Note that this area will be positive if ring is oriented clockwise, otherwise it will be negative.
 *
 * Reference:
 * Robert. G. Chamberlain and William H. Duquette, "Some Algorithms for Polygons on a Sphere",
 * JPL Publication 07-03, Jet Propulsion
 * Laboratory, Pasadena, CA, June 2007 https://trs.jpl.nasa.gov/handle/2014/40409
 *
 * @param {RingMeta} ring Analyzed ring metadata
 * @returns {number} The approximate signed geodesic area of the polygon in square meters.
 */
function chamberlainDuquetteRingArea(ring: RingMeta): number {
  const { coords, n } = ring;
  let total = 0;

  // Normalize non-polar +-180 jumps/seam aliases so e.g. [180, 0] -> [-180, 1]
  // stays continuous, without unwrapping polar or non-closing rings whose open
  // longitudes corrupt cyclic wraparound terms.
  if (ring.allInGeoRange && !ring.isPolar && ring.hasAntimeridianJump) {
    const lons = new Array<number>(n);
    let lon = coords[0][0];
    lons[0] = lon;
    for (let i = 1; i < n; i++) {
      lon = stepUnwrappedLon(lon, coords[i][0]);
      lons[i] = lon;
    }
    const closeLon = stepUnwrappedLon(lon, coords[0][0]);
    if (Math.abs(closeLon - lons[0]) < 1) {
      for (let i = 0; i < n; i++) {
        const lowerX = lons[i] * PI_OVER_180;
        const middleY = coords[i + 1 === n ? 0 : i + 1][1] * PI_OVER_180;
        const upperX = lons[i + 2 >= n ? (i + 2) % n : i + 2] * PI_OVER_180;
        total += (upperX - lowerX) * Math.sin(middleY);
      }
      return total * FACTOR;
    }
  }

  let i = 0;
  while (i < n) {
    const lower = coords[i];
    const middle = coords[i + 1 === n ? 0 : i + 1];
    const upper = coords[i + 2 >= n ? (i + 2) % n : i + 2];

    const lowerX = lower[0] * PI_OVER_180;
    const middleY = middle[1] * PI_OVER_180;
    const upperX = upper[0] * PI_OVER_180;

    total += (upperX - lowerX) * Math.sin(middleY);

    i++;
  }

  return total * FACTOR;
}

export { area };
export default area;
