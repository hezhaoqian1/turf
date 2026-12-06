import { GeoJsonProperties, Feature, Point, Polygon, Position } from "geojson";
import { destination } from "@turf/destination";
import {
  degreesToRadians,
  lengthToRadians,
  polygon,
  Units,
} from "@turf/helpers";

const MAX_STEPS = 1_000_000;
const POLE_EPS = 1e-12;
const SEAM_EPS = 1e-12;
const MAX_EDGE_DLON = 180 - 1e-6;

// Check that a runtime value is a finite number.
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

// Validate and extract center Position from a Point, Feature<Point>, or Position array.
function extractCenterCoord(center: unknown): Position {
  let coords: unknown;
  if (Array.isArray(center)) {
    coords = center;
  } else if (center !== null && typeof center === "object") {
    const obj = center as {
      type?: unknown;
      geometry?: unknown;
      coordinates?: unknown;
    };
    if (obj.type === "Feature") {
      if (
        obj.geometry === null ||
        typeof obj.geometry !== "object" ||
        Array.isArray(obj.geometry)
      ) {
        throw new Error(
          "center must be a GeoJSON Point, Feature<Point>, or Position"
        );
      }
      const geom = obj.geometry as { type?: unknown; coordinates?: unknown };
      if (geom.type !== "Point") {
        throw new Error(
          "center must be a GeoJSON Point, Feature<Point>, or Position"
        );
      }
      coords = geom.coordinates;
    } else if (obj.type === "Point") {
      coords = obj.coordinates;
    } else {
      throw new Error(
        "center must be a GeoJSON Point, Feature<Point>, or Position"
      );
    }
  } else {
    throw new Error(
      "center must be a GeoJSON Point, Feature<Point>, or Position"
    );
  }

  if (!Array.isArray(coords) || coords.length < 2) {
    throw new Error(
      "center coordinates must contain at least 2 finite numbers"
    );
  }
  const lon = coords[0];
  const lat = coords[1];
  const elev = coords.length >= 3 ? coords[2] : undefined;
  if (
    !isFiniteNumber(lon) ||
    !isFiniteNumber(lat) ||
    (elev !== undefined && !isFiniteNumber(elev))
  ) {
    throw new Error("center coordinates must contain finite numbers");
  }
  if (lat < -90 || lat > 90) {
    throw new Error("center latitude must be between -90 and 90");
  }
  return elev !== undefined ? [lon, lat, elev] : [lon, lat];
}

// Build a 2D or 3D Position matching the center dimensionality.
function makePos(lon: number, lat: number, elev: number | undefined): Position {
  return elev !== undefined ? [lon, lat, elev] : [lon, lat];
}

// Push a Position only if its [lon, lat] differs from the previous Position in the ring.
function pushUniquePos(ring: Position[], pos: Position): void {
  const prev = ring[ring.length - 1];
  if (prev && prev[0] === pos[0] && prev[1] === pos[1]) {
    return;
  }
  ring.push(pos);
}

// Shift a longitude by multiples of 360 so it lies within +-180 of refLon.
function unwrapLonNear(lon: number, refLon: number): number {
  const diff = lon - refLon;
  if (diff >= -180 && diff <= 180) {
    return lon;
  }
  return lon - Math.round(diff / 360) * 360;
}

// Normalize a longitude into (-180, 180].
function normalizeLon(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
}

// Clamp a value into [min, max].
function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

// Compute the exact spherical boundary latitude at an arbitrary longitude lonRad
// for a single-pole-enclosing circle (Case B: poleSign = +1, Case C: poleSign = -1),
// using a cancellation-free atan2 formulation that stays exact near r = 0 and r = pi.
function computeBoundaryLatAtLon(
  lonRad: number,
  centerLonRad: number,
  centerLatDeg: number,
  rRad: number,
  poleSign: 1 | -1
): number {
  if (Math.abs(centerLatDeg) === 90) {
    return clamp(poleSign * (90 - (rRad * 180) / Math.PI), -90, 90);
  }
  const colatRad = degreesToRadians(90 - Math.abs(centerLatDeg));
  const cosLat = Math.sin(colatRad);
  const sinLat = (centerLatDeg < 0 ? -1 : 1) * Math.cos(colatRad);
  const dLon = lonRad - centerLonRad;
  const a = poleSign * sinLat;
  const b = cosLat * Math.cos(dLon);
  const sinR = Math.sin(rRad);
  const cosR = Math.cos(rRad);
  const sinDLon = Math.sin(dLon);
  const disc = Math.sqrt(
    Math.max(0, sinR * sinR - cosLat * cosLat * sinDLon * sinDLon)
  );
  const psi = Math.atan2(cosR, disc) - Math.atan2(b, a);
  return clamp((poleSign * psi * 180) / Math.PI, -90, 90);
}

// Construct a valid CCW RFC 7946 polar-cap ring enclosing exactly one pole.
function buildSinglePoleCap(
  centerCoord: Position,
  radius: number,
  rRad: number,
  steps: number,
  destOptions: { units?: Units },
  poleSign: 1 | -1
): Position[][] {
  const centerLon = centerCoord[0];
  const centerLat = centerCoord[1];
  const elev = centerCoord[2];
  const centerLonRad = degreesToRadians(centerLon);
  const centerLonNorm = normalizeLon(centerLon);
  const oppLonNorm = normalizeLon(centerLon + 180);
  const rDeg = (rRad * 180) / Math.PI;

  const interior: Array<[number, number]> = [];
  if (Math.abs(centerLat) === 90) {
    // Exact polar center: emit the constant-latitude parallel directly without asin loss.
    const capLat = clamp(poleSign * (90 - rDeg), -90, 90);
    for (let i = 0; i < steps; i++) {
      const lon = normalizeLon(centerLon - (i * 360) / steps);
      if (Math.abs(lon) < 180 - SEAM_EPS) {
        interior.push([lon, capLat]);
      }
    }
  } else {
    for (let i = 0; i < steps; i++) {
      let rawLon: number;
      let lat: number;
      if (i === 0) {
        // Due North along center meridian (folds over North Pole in Case B).
        const latN = centerLat + rDeg;
        if (poleSign === 1) {
          rawLon = oppLonNorm;
          lat = clamp(180 - latN, -90, 90);
        } else {
          rawLon = centerLonNorm;
          lat = clamp(latN, -90, 90);
        }
      } else if (2 * i === steps) {
        // Due South along center meridian (folds over South Pole in Case C).
        const latS = centerLat - rDeg;
        if (poleSign === -1) {
          rawLon = oppLonNorm;
          lat = clamp(-180 - latS, -90, 90);
        } else {
          rawLon = centerLonNorm;
          lat = clamp(latS, -90, 90);
        }
      } else {
        const pos = destination(
          centerCoord,
          radius,
          (i * -360) / steps,
          destOptions
        ).geometry.coordinates;
        rawLon = normalizeLon(pos[0]);
        lat = clamp(pos[1], -90, 90);
        // Never allow float64 asin rounding to place a boundary vertex onto the enclosed pole.
        if (poleSign * lat >= 90) {
          lat = computeBoundaryLatAtLon(
            degreesToRadians(rawLon),
            centerLonRad,
            centerLat,
            rRad,
            poleSign
          );
        }
      }

      if (Math.abs(rawLon) < 180 - SEAM_EPS && poleSign * lat < 90) {
        interior.push([rawLon, lat]);
      }
    }
  }

  interior.sort((a, b) => a[0] - b[0]);

  const seamLat = computeBoundaryLatAtLon(
    Math.PI,
    centerLonRad,
    centerLat,
    rRad,
    poleSign
  );

  // Build boundary chain from -180 to +180 and subdivide spans >= 180 deg
  // so spherical area algorithms never wrap an edge onto the complementary arc.
  const rawBoundary: Array<[number, number]> = [
    [-180, seamLat],
    ...interior,
    [180, seamLat],
  ];
  const boundary: Array<[number, number]> = [rawBoundary[0]];
  for (let i = 0; i < rawBoundary.length - 1; i++) {
    const [lonA] = rawBoundary[i];
    const [lonB, latB] = rawBoundary[i + 1];
    const span = lonB - lonA;
    if (span >= MAX_EDGE_DLON) {
      const k = Math.ceil(span / 120);
      for (let j = 1; j < k; j++) {
        const midLon = lonA + (j * span) / k;
        const midLat = computeBoundaryLatAtLon(
          degreesToRadians(midLon),
          centerLonRad,
          centerLat,
          rRad,
          poleSign
        );
        boundary.push([midLon, midLat]);
      }
    }
    boundary.push([lonB, latB]);
  }

  const ring: Position[] = [];
  if (poleSign === 1) {
    // North Pole cap (CCW): west->east along boundary, up +180, west along +90, down -180.
    // Include midpoint [0, 90] so spherical area algorithms resolve >hemisphere caps unambiguously.
    for (let i = 0; i < boundary.length; i++) {
      pushUniquePos(ring, makePos(boundary[i][0], boundary[i][1], elev));
    }
    pushUniquePos(ring, makePos(180, 90, elev));
    pushUniquePos(ring, makePos(0, 90, elev));
    pushUniquePos(ring, makePos(-180, 90, elev));
  } else {
    // South Pole cap (CCW): west->east along -90, up +180, east->west along boundary, down -180.
    pushUniquePos(ring, makePos(-180, -90, elev));
    pushUniquePos(ring, makePos(0, -90, elev));
    pushUniquePos(ring, makePos(180, -90, elev));
    for (let i = boundary.length - 1; i >= 0; i--) {
      pushUniquePos(ring, makePos(boundary[i][0], boundary[i][1], elev));
    }
  }
  ring.push(ring[0].slice());
  return [ring];
}

// Compute sin(deg) without cancellation near +-180 deg for deg in [-180, 180].
function sinDeg(deg: number): number {
  if (deg > 90) {
    return Math.sin(degreesToRadians(180 - deg));
  }
  if (deg < -90) {
    return -Math.sin(degreesToRadians(180 + deg));
  }
  return Math.sin(degreesToRadians(deg));
}

// Compute the exact latitude where the spherical great-circle arc a->b crosses longitude 180.
function interpLatAt180(a: [number, number], b: [number, number]): number {
  let x1 = a[0];
  let y1 = a[1];
  let x2 = b[0];
  let y2 = b[1];
  if (x1 === x2) {
    return clamp(y1, -90, 90);
  }
  if (x1 > x2) {
    x1 = b[0];
    y1 = b[1];
    x2 = a[0];
    y2 = a[1];
  }
  if (x1 === 180) {
    return clamp(y1, -90, 90);
  }
  if (x2 === 180) {
    return clamp(y2, -90, 90);
  }
  const dLonDeg = x2 - x1;
  if (dLonDeg >= 180) {
    return clamp(y1 + ((180 - x1) / dLonDeg) * (y2 - y1), -90, 90);
  }

  let sin1: number;
  let cos1: number;
  if (Math.abs(y1) > 45) {
    const c1 = degreesToRadians(90 - Math.abs(y1));
    sin1 = (y1 < 0 ? -1 : 1) * Math.cos(c1);
    cos1 = Math.sin(c1);
  } else {
    const r1 = degreesToRadians(y1);
    sin1 = Math.sin(r1);
    cos1 = Math.cos(r1);
  }

  let sin2: number;
  let cos2: number;
  if (Math.abs(y2) > 45) {
    const c2 = degreesToRadians(90 - Math.abs(y2));
    sin2 = (y2 < 0 ? -1 : 1) * Math.cos(c2);
    cos2 = Math.sin(c2);
  } else {
    const r2 = degreesToRadians(y2);
    sin2 = Math.sin(r2);
    cos2 = Math.cos(r2);
  }

  const num = sin1 * cos2 * sinDeg(x2 - 180) - cos1 * sin2 * sinDeg(x1 - 180);
  const den = cos1 * cos2 * sinDeg(dLonDeg);
  if (den <= 0 && num === 0) {
    return clamp(y1 + ((180 - x1) / dLonDeg) * (y2 - y1), -90, 90);
  }
  if (Math.abs(num) > den) {
    const colat = Math.atan2(den, Math.abs(num));
    return clamp((num < 0 ? -1 : 1) * (90 - (colat * 180) / Math.PI), -90, 90);
  }
  return clamp((Math.atan2(num, den) * 180) / Math.PI, -90, 90);
}

// Build a world exterior + CW hole polygon (Subcase D1).
function buildWorldWithHole(
  antiPts: Array<[number, number]>,
  lonShift: number,
  elev: number | undefined
): Position[][] {
  const worldRing: Position[] = [
    makePos(-180, -90, elev),
    makePos(0, -90, elev),
    makePos(180, -90, elev),
    makePos(180, 90, elev),
    makePos(0, 90, elev),
    makePos(-180, 90, elev),
  ];
  worldRing.push(worldRing[0].slice());

  const holeRing: Position[] = [];
  for (let i = 0; i < antiPts.length; i++) {
    pushUniquePos(
      holeRing,
      makePos(clamp(antiPts[i][0] + lonShift, -180, 180), antiPts[i][1], elev)
    );
  }
  holeRing.push(holeRing[0].slice());
  return [worldRing, holeRing];
}

// Construct a valid CCW RFC 7946 punctured-sphere polygon when both poles are enclosed.
function buildPuncturedSphere(
  centerCoord: Position,
  rRad: number,
  steps: number
): Position[][] {
  const elev = centerCoord[2];
  const antiLon = normalizeLon(centerCoord[0] + 180);
  const antiLat = -centerCoord[1];
  const rAntiRad = Math.PI - rRad;
  const rAntiDeg = (rAntiRad * 180) / Math.PI;

  // Compute the CW boundary of the strictly pole-free antipodal complement using
  // a pole-accurate atan2 formulation (no Math.asin cancellation near +-90 deg).
  const colat1 = degreesToRadians(90 - Math.abs(antiLat));
  const cosPhi1 = Math.sin(colat1);
  const sinPhi1 = (antiLat < 0 ? -1 : 1) * Math.cos(colat1);
  const sinR = Math.sin(rAntiRad);
  const cosR = Math.cos(rAntiRad);

  const antiPts: Array<[number, number]> = [];
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (let i = 0; i < steps; i++) {
    let lon: number;
    let lat: number;
    if (i === 0) {
      lon = antiLon;
      lat = clamp(antiLat + rAntiDeg, -90, 90);
    } else if (2 * i === steps) {
      lon = antiLon;
      lat = clamp(antiLat - rAntiDeg, -90, 90);
    } else {
      const brgRad = degreesToRadians((i * 360) / steps);
      const sinBrg = Math.sin(brgRad);
      const cosBrg = Math.cos(brgRad);
      const z = sinPhi1 * cosR + cosPhi1 * sinR * cosBrg;
      const x = cosPhi1 * cosR - sinPhi1 * sinR * cosBrg;
      const y = sinR * sinBrg;
      const colat2 = Math.atan2(Math.hypot(x, y), Math.abs(z));
      lat = clamp((z < 0 ? -1 : 1) * (90 - (colat2 * 180) / Math.PI), -90, 90);
      lon = antiLon + (Math.atan2(y, x) * 180) / Math.PI;
    }
    antiPts.push([lon, lat]);
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }

  // Subcase D1: antipodal complement stays inside [-180, 180] -> world exterior + CW hole.
  if (minLon >= -180 && maxLon <= 180) {
    return buildWorldWithHole(antiPts, 0, elev);
  }

  // Subcase D2: antipodal complement crosses +-180 -> shift to straddle +180.
  const shift = minLon < -180 ? 360 : 0;
  const shifted: Array<[number, number]> = antiPts.map(([lon, lat]) => [
    lon + shift,
    lat,
  ]);

  let minIdx = 0;
  let maxIdx = 0;
  for (let i = 1; i < shifted.length; i++) {
    if (shifted[i][0] < shifted[minIdx][0]) minIdx = i;
    if (shifted[i][0] > shifted[maxIdx][0]) maxIdx = i;
  }
  const minX = shifted[minIdx][0];
  const maxX = shifted[maxIdx][0];

  // If all shifted points sit on one side of x = 180, emit D1 cleanly.
  if (minX >= 180) {
    return buildWorldWithHole(shifted, -360, elev);
  }
  if (maxX <= 180) {
    return buildWorldWithHole(shifted, 0, elev);
  }

  const n = shifted.length;

  // Bracket the contiguous < 180 run starting from maxIdx (strictly > 180).
  let firstW = -1;
  let lastW = -1;
  for (let d = 1; d < n; d++) {
    const idx = (maxIdx + d) % n;
    if (shifted[idx][0] < 180) {
      if (firstW === -1) firstW = d;
      lastW = d;
    }
  }
  const prevW = shifted[(maxIdx + firstW - 1) % n];
  const startW = shifted[(maxIdx + firstW) % n];
  const endW = shifted[(maxIdx + lastW) % n];
  const nextW = shifted[(maxIdx + lastW + 1) % n];
  const westEntry: [number, number] =
    prevW[0] === 180 ? [180, prevW[1]] : [180, interpLatAt180(prevW, startW)];
  const westExit: [number, number] =
    nextW[0] === 180 ? [180, nextW[1]] : [180, interpLatAt180(endW, nextW)];

  // Bracket the contiguous > 180 run starting from minIdx (strictly < 180).
  let firstE = -1;
  let lastE = -1;
  for (let d = 1; d < n; d++) {
    const idx = (minIdx + d) % n;
    if (shifted[idx][0] > 180) {
      if (firstE === -1) firstE = d;
      lastE = d;
    }
  }
  const prevE = shifted[(minIdx + firstE - 1) % n];
  const startE = shifted[(minIdx + firstE) % n];
  const endE = shifted[(minIdx + lastE) % n];
  const nextE = shifted[(minIdx + lastE + 1) % n];
  const eastEntry: [number, number] =
    prevE[0] === 180 ? [180, prevE[1]] : [180, interpLatAt180(prevE, startE)];
  const eastExit: [number, number] =
    nextE[0] === 180 ? [180, nextE[1]] : [180, interpLatAt180(endE, nextE)];

  // Guard against sub-ULP grazing where crossing latitudes collapse to a point.
  if (westExit[1] <= westEntry[1] || eastEntry[1] <= eastExit[1]) {
    const fallbackShift = 180 - minX < maxX - 180 ? -360 : 0;
    return buildWorldWithHole(shifted, fallbackShift, elev);
  }

  const ring: Position[] = [];
  pushUniquePos(ring, makePos(-180, -90, elev));
  pushUniquePos(ring, makePos(0, -90, elev));
  pushUniquePos(ring, makePos(180, -90, elev));
  pushUniquePos(ring, makePos(180, westEntry[1], elev));
  for (let d = firstW; d <= lastW; d++) {
    const pt = shifted[(maxIdx + d) % n];
    if (pt[0] < 180) {
      pushUniquePos(ring, makePos(pt[0], pt[1], elev));
    }
  }
  pushUniquePos(ring, makePos(180, westExit[1], elev));
  pushUniquePos(ring, makePos(180, 90, elev));
  pushUniquePos(ring, makePos(0, 90, elev));
  pushUniquePos(ring, makePos(-180, 90, elev));
  pushUniquePos(ring, makePos(-180, eastEntry[1], elev));
  for (let d = firstE; d <= lastE; d++) {
    const pt = shifted[(minIdx + d) % n];
    if (pt[0] > 180) {
      pushUniquePos(ring, makePos(pt[0] - 360, pt[1], elev));
    }
  }
  pushUniquePos(ring, makePos(-180, eastExit[1], elev));
  ring.push(ring[0].slice());
  return [ring];
}

/**
 * Takes a {@link Point} and calculates the circle polygon given a radius in {@link https://turfjs.org/docs/api/types/Units Units}; and steps for precision.
 *
 * @function
 * @param {Feature<Point>|number[]} center center point
 * @param {number} radius radius of the circle
 * @param {Object} [options={}] Optional parameters
 * @param {number} [options.steps=64] number of steps
 * @param {Units} [options.units='kilometers'] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}
 * @param {Object} [options.properties={}] properties
 * @returns {Feature<Polygon>} circle polygon
 * @example
 * var center = [-75.343, 39.984];
 * var radius = 5;
 * var options = {steps: 10, units: 'kilometers', properties: {foo: 'bar'}};
 * var circle = turf.circle(center, radius, options);
 *
 * //addToMap
 * var addToMap = [turf.point(center), circle]
 */
function circle<P extends GeoJsonProperties = GeoJsonProperties>(
  center: number[] | Point | Feature<Point, P>,
  radius: number,
  options: {
    steps?: number;
    units?: Units;
    properties?: P;
  } = {}
): Feature<Polygon, P> {
  // Validate options
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw new Error("options must be an object");
  }

  // Validate center
  const centerCoord = extractCenterCoord(center);

  // Validate radius
  if (!isFiniteNumber(radius) || radius <= 0) {
    throw new Error("radius must be a positive finite number");
  }

  // Validate steps
  const steps = options.steps === undefined ? 64 : options.steps;
  if (
    typeof steps !== "number" ||
    !Number.isInteger(steps) ||
    steps < 3 ||
    steps > MAX_STEPS
  ) {
    throw new Error(`steps must be an integer between 3 and ${MAX_STEPS}`);
  }

  // Validate units & radius upper bound (< pi * R)
  const rRad = lengthToRadians(radius, options.units);
  if (rRad >= Math.PI - POLE_EPS) {
    throw new Error("radius must be less than half the Earth's circumference");
  }

  // Resolve and shallow-clone properties without mutating caller inputs
  let properties: P;
  if (options.properties !== undefined) {
    if (options.properties === null) {
      properties = {} as P;
    } else if (
      typeof options.properties !== "object" ||
      Array.isArray(options.properties)
    ) {
      throw new Error("properties must be an object");
    } else {
      properties = { ...options.properties };
    }
  } else if (
    !Array.isArray(center) &&
    center.type === "Feature" &&
    center.properties !== null &&
    typeof center.properties === "object" &&
    !Array.isArray(center.properties)
  ) {
    properties = { ...center.properties };
  } else {
    properties = {} as P;
  }

  const destOptions: { units?: Units } =
    options.units !== undefined ? { units: options.units } : {};

  // Classify polar enclosure on S^2
  const centerLon = centerCoord[0];
  const centerLat = centerCoord[1];
  const latRad = degreesToRadians(centerLat);
  const enclosesNorth =
    centerLat === 90 || latRad + rRad > Math.PI / 2 + POLE_EPS;
  const enclosesSouth =
    centerLat === -90 || rRad - latRad > Math.PI / 2 + POLE_EPS;

  if (enclosesNorth && enclosesSouth) {
    return polygon(buildPuncturedSphere(centerCoord, rRad, steps), properties);
  }
  if (enclosesNorth) {
    return polygon(
      buildSinglePoleCap(centerCoord, radius, rRad, steps, destOptions, 1),
      properties
    );
  }
  if (enclosesSouth) {
    return polygon(
      buildSinglePoleCap(centerCoord, radius, rRad, steps, destOptions, -1),
      properties
    );
  }

  // Case A: neither pole strictly enclosed
  const rDeg = (rRad * 180) / Math.PI;
  const coordinates: Position[] = [];
  for (let i = 0; i < steps; i++) {
    const pos = destination(
      centerCoord,
      radius,
      (i * -360) / steps,
      destOptions
    ).geometry.coordinates;
    if (i === 0) {
      pos[0] = centerLon;
      if (centerLat + rDeg >= 90 - 1e-9) {
        pos[1] = 90;
      }
    } else if (2 * i === steps) {
      pos[0] = centerLon;
      if (centerLat - rDeg <= -90 + 1e-9) {
        pos[1] = -90;
      }
    } else if (Math.abs(pos[1]) === 90) {
      pos[0] = centerLon;
    } else {
      pos[0] = unwrapLonNear(pos[0], centerLon);
    }
    coordinates.push(pos);
  }
  coordinates.push(coordinates[0].slice());

  return polygon([coordinates], properties);
}

export { circle };
export default circle;
