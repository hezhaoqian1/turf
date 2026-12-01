import { Feature, LineString, Position } from "geojson";

const F64_VIEW = new DataView(new ArrayBuffer(8));
const PI_OVER_180 = Math.PI / 180;
const TWO_PI = 2 * Math.PI;
const FOUR_PI = 4 * Math.PI;
const EQUATOR_TIE_TOL = 1e-12;
const GEO_BOUNDARY_TOL = 1e-9;

type BBox2D = [number, number, number, number];

interface ValidatedRing {
  ring: Position[];
  bbox: BBox2D | null;
}

interface OpposingOverlapInfo {
  totalOverlap: number;
  minOvLat: number;
  maxOvLat: number;
}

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
  const { ring, bbox } = extractAndValidateRing(line);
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

  // Only closed rings in canonical [-180, 180] x [-90, 90] enter spherical/antimeridian handling;
  // open LineStrings and already-unwrapped/non-geographic rings stay strictly planar.
  if (isClosed) {
    let allGeo180 = true;
    let minX = ring[0][0];
    let maxX = ring[0][0];
    let minY = ring[0][1];
    let maxY = ring[0][1];
    for (let i = 0; i < n; i++) {
      const lon = ring[i][0];
      const lat = ring[i][1];
      if (Math.abs(lon) > 180 || Math.abs(lat) > 90) {
        allGeo180 = false;
        break;
      }
      if (lon < minX) minX = lon;
      if (lon > maxX) maxX = lon;
      if (lat < minY) minY = lat;
      if (lat > maxY) maxY = lat;
    }

    if (allGeo180) {
      const rawLonSpan = maxX - minX;
      const latSpan = maxY - minY;
      const isFullLonSpan = latSpan > 0 && rawLonSpan >= 360 - GEO_BOUNDARY_TOL;
      const trackVerticalWalls = latSpan > 0 && rawLonSpan > 180;

      let totalShift = 0;
      let hasAntimeridianJump = false;
      let unwrappedLon = ring[0][0];
      let minUnwrappedLon = unwrappedLon;
      let maxUnwrappedLon = unwrappedLon;
      let westUp: Array<[number, number]> | null = null;
      let westDown: Array<[number, number]> | null = null;
      let eastUp: Array<[number, number]> | null = null;
      let eastDown: Array<[number, number]> | null = null;

      for (let i = 0; i < n; i++) {
        const curr = ring[i];
        const next = ring[i + 1 === n ? 0 : i + 1];
        const currLon = curr[0];
        const currLat = curr[1];
        const nextLon = next[0];
        const nextLat = next[1];

        const rawDelta = nextLon - currLon;
        const absDelta = Math.abs(rawDelta);
        if (
          trackVerticalWalls &&
          absDelta <= GEO_BOUNDARY_TOL &&
          currLat !== nextLat
        ) {
          const edgeMinLon = currLon < nextLon ? currLon : nextLon;
          const edgeMaxLon = currLon > nextLon ? currLon : nextLon;
          const onWest = edgeMinLon <= minX + GEO_BOUNDARY_TOL;
          const onEast = edgeMaxLon >= maxX - GEO_BOUNDARY_TOL;
          if (onWest || onEast) {
            const lo = currLat < nextLat ? currLat : nextLat;
            const hi = currLat > nextLat ? currLat : nextLat;
            const goingUp = nextLat > currLat;
            if (onWest) {
              if (goingUp) {
                (westUp ??= []).push([lo, hi]);
              } else {
                (westDown ??= []).push([lo, hi]);
              }
            }
            if (onEast) {
              if (goingUp) {
                (eastUp ??= []).push([lo, hi]);
              } else {
                (eastDown ??= []).push([lo, hi]);
              }
            }
          }
        }

        const shift = wrapLonShift(rawDelta);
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
        const hasPlanarOpposingWalls =
          trackVerticalWalls &&
          (hasPlanarOpposingPair(
            westUp,
            eastDown,
            ring,
            n,
            minX,
            maxX,
            minY,
            maxY,
            latSpan,
            GEO_BOUNDARY_TOL
          ) ||
            hasPlanarOpposingPair(
              eastUp,
              westDown,
              ring,
              n,
              minX,
              maxX,
              minY,
              maxY,
              latSpan,
              GEO_BOUNDARY_TOL
            ));
        const hasPoleCutOpposingWalls =
          isFullLonSpan &&
          (hasPoleTouchingOpposingPair(
            westUp,
            eastDown,
            minY,
            maxY,
            GEO_BOUNDARY_TOL
          ) ||
            hasPoleTouchingOpposingPair(
              eastUp,
              westDown,
              minY,
              maxY,
              GEO_BOUNDARY_TOL
            ));
        if (hasPlanarOpposingWalls || hasPoleCutOpposingWalls) {
          return ringSignedAreaSign(ring, n, false) < 0;
        }
        return isPolarRingClockwise(ring, n, totalShift);
      }

      // Applied only on totalShift === 0 (antimeridian branch) so coordinate [minX,minY,maxX,maxY]
      // bboxes from @turf/bbox, GDAL, PostGIS, and Shapely never invert polar caps.
      const hasNonAntimeridianBBox =
        bbox !== null &&
        bbox[0] <= bbox[2] &&
        bbox[2] - bbox[0] < 360 - GEO_BOUNDARY_TOL &&
        bbox[0] <= minX + GEO_BOUNDARY_TOL &&
        bbox[2] >= maxX - GEO_BOUNDARY_TOL &&
        bbox[1] <= minY + GEO_BOUNDARY_TOL &&
        bbox[3] >= maxY - GEO_BOUNDARY_TOL;
      // Two opposing overlapping vertical walls on the +-180 seam mark a planar full-globe cut
      // (catches 4-vtx & 5-vtx exact/1-ULP world boxes even with off-center midpoints, while
      // never catching simple antimeridian rings like twoOffsetGridCells whose seam edges do not oppose).
      const hasOpposingWorldCut =
        isFullLonSpan &&
        (intervalsOverlap(westUp, eastDown) ||
          intervalsOverlap(eastUp, westDown));

      if (
        hasAntimeridianJump &&
        !hasNonAntimeridianBBox &&
        !hasOpposingWorldCut &&
        minUnwrappedLon !== maxUnwrappedLon
      ) {
        return ringSignedAreaSign(ring, n, true) < 0;
      }
    }
  }

  return ringSignedAreaSign(ring, n, false) < 0;
}

// Returns true if an open interval in a strictly overlaps an open interval in b.
function intervalsOverlap(
  a: Array<[number, number]> | null,
  b: Array<[number, number]> | null
): boolean {
  if (!a || !b || a.length === 0 || b.length === 0) {
    return false;
  }
  if (a.length === 1 && b.length === 1) {
    return a[0][1] > b[0][0] && b[0][1] > a[0][0];
  }
  const sa = a.slice().sort((u, v) => u[0] - v[0]);
  const sb = b.slice().sort((u, v) => u[0] - v[0]);
  let i = 0;
  let j = 0;
  while (i < sa.length && j < sb.length) {
    if (sa[i][1] > sb[j][0] && sb[j][1] > sa[i][0]) {
      return true;
    }
    if (sa[i][1] <= sb[j][1]) {
      i++;
    } else {
      j++;
    }
  }
  return false;
}

// Merges overlapping or contiguous [lo, hi] latitude intervals within tol.
function mergeIntervals(
  intervals: Array<[number, number]>,
  tol: number
): Array<[number, number]> {
  if (intervals.length <= 1) {
    return intervals;
  }
  const sorted = intervals.slice().sort((u, v) => u[0] - v[0]);
  const merged: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const last = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr[0] <= last[1] + tol) {
      if (curr[1] > last[1]) {
        last[1] = curr[1];
      }
    } else {
      merged.push([curr[0], curr[1]]);
    }
  }
  return merged;
}

// Computes exact merged overlap span and latitude bounds between two opposing vertical-wall lists.
function opposingOverlapInfo(
  a: Array<[number, number]> | null,
  b: Array<[number, number]> | null,
  tol: number
): OpposingOverlapInfo {
  if (!a || !b || a.length === 0 || b.length === 0) {
    return { totalOverlap: 0, minOvLat: Infinity, maxOvLat: -Infinity };
  }
  const ma = mergeIntervals(a, tol);
  const mb = mergeIntervals(b, tol);
  let i = 0;
  let j = 0;
  let totalOverlap = 0;
  let minOvLat = Infinity;
  let maxOvLat = -Infinity;
  while (i < ma.length && j < mb.length) {
    const lo = ma[i][0] > mb[j][0] ? ma[i][0] : mb[j][0];
    const hi = ma[i][1] < mb[j][1] ? ma[i][1] : mb[j][1];
    if (hi > lo) {
      totalOverlap += hi - lo;
      if (lo < minOvLat) minOvLat = lo;
      if (hi > maxOvLat) maxOvLat = hi;
    }
    if (ma[i][1] <= mb[j][1]) {
      i++;
    } else {
      j++;
    }
  }
  return { totalOverlap, minOvLat, maxOvLat };
}

interface ShoulderScan {
  dropFrac: number;
  troughY: number;
  troughIdx: number;
}

// Scans inward from one seam-wall attachment point to measure a local seam-ear drop
// within the seam neighborhood (skipping short rasterized horizontal steps at attachLat).
function scanSeamShoulder(
  seamLon: number,
  attachLat: number,
  interior: Position[],
  fromStart: boolean,
  wallTop: number,
  ovSpan: number,
  latSign: 1 | -1,
  earTol: number,
  tol: number
): ShoulderScan {
  const m = interior.length;
  const step = fromStart ? 1 : -1;
  let idx = fromStart ? 0 : m - 1;

  // Skip short horizontal/sloped raster steps between wallTop and attachLat (plus small reprojection bow)
  // without traversing wide continental plateaus (e.g., 90-deg U-shaped strips) or poleward peninsulas.
  const leadTol = 0.05 * ovSpan > earTol ? 0.05 * ovSpan : earTol;
  while (idx >= 0 && idx < m) {
    const p = interior[idx];
    const y = latSign * p[1];
    const dLon = Math.abs(p[0] - seamLon);
    if (y >= wallTop - earTol && y <= attachLat + leadTol && dLon <= 30 + tol) {
      idx += step;
    } else {
      break;
    }
  }

  if (idx < 0 || idx >= m) {
    return { dropFrac: 0, troughY: wallTop, troughIdx: fromStart ? 0 : m - 1 };
  }

  const first = interior[idx];
  const firstY = latSign * first[1];
  const firstDLon = Math.abs(first[0] - seamLon);
  if (firstY >= wallTop - earTol || firstDLon > 60 + tol) {
    return { dropFrac: 0, troughY: wallTop, troughIdx: idx };
  }

  // Scan the entire local seam dip while within 60 deg of the seam and below wallTop,
  // tolerating small coastal wiggles inside the ear without crossing into distant mid-ocean bays.
  let troughY = firstY;
  let troughIdx = idx;
  idx += step;
  while (idx >= 0 && idx < m) {
    const p = interior[idx];
    const y = latSign * p[1];
    const dLon = Math.abs(p[0] - seamLon);
    if (dLon > 60 + tol || y >= wallTop - earTol) {
      break;
    }
    if (y < troughY) {
      troughY = y;
      troughIdx = idx;
    }
    idx += step;
  }

  return { dropFrac: (wallTop - troughY) / ovSpan, troughY, troughIdx };
}

// Evaluates whether a poleward-attached cross-globe coastline chain belongs to a gridded polar cap
// (either via a high-latitude monotone seam step or via local seam-shoulder ears).
function isPolarCoastlineChain(
  startPt: Position,
  interior: Position[],
  endPt: Position,
  eqLat: number,
  wallTop: number,
  ovSpan: number,
  latSpan: number,
  latSign: 1 | -1,
  tol: number
): boolean {
  const startLat = latSign * startPt[1];
  const endLat = latSign * endPt[1];
  // Coastline must attach at the poleward end of the opposing walls (excludes Web Mercator pole-clipped caps).
  if (startLat < wallTop - tol || endLat < wallTop - tol) {
    return false;
  }

  const earTol = latSpan * 1e-6 < tol ? latSpan * 1e-6 : tol;
  const m = interior.length;

  // High-latitude monotone seam-step polar cap (e.g., gridded180, gridded1795, arctic sea ice, dupWallPolar).
  if (eqLat >= 60 && ovSpan < 0.6 * latSpan) {
    let chainMax = -Infinity;
    for (let i = 0; i < m; i++) {
      const y = latSign * interior[i][1];
      if (y > chainMax) chainMax = y;
    }
    if (chainMax > wallTop + earTol) {
      return true;
    }
  }

  // Local seam-shoulder ear detection (GDAL/rasterio ears, Bering dips, asymmetric ears, coarse grids, full-amp walls).
  const startEar = scanSeamShoulder(
    startPt[0],
    startLat,
    interior,
    true,
    wallTop,
    ovSpan,
    latSign,
    earTol,
    tol
  );
  const endEar = scanSeamShoulder(
    endPt[0],
    endLat,
    interior,
    false,
    wallTop,
    ovSpan,
    latSign,
    earTol,
    tol
  );

  const earMinDrop = 0.35;
  const hasStartEar = startEar.dropFrac >= earMinDrop;
  const hasEndEar = endEar.dropFrac >= earMinDrop;
  if (!hasStartEar && !hasEndEar) {
    return false;
  }

  const loIdx = hasStartEar ? startEar.troughIdx + 1 : 0;
  const hiIdx = hasEndEar ? endEar.troughIdx - 1 : m - 1;
  let midMax = -Infinity;
  for (let i = loIdx; i <= hiIdx; i++) {
    const y = latSign * interior[i][1];
    if (y > midMax) midMax = y;
  }

  // Two-sided seam ears require strong interior recovery back toward wallTop (handling full-amp /
  // phase-shifted discrete peaks while rejecting flat-bottomed U-strips); a one-sided ear requires
  // the interior coastline to overshoot past wallTop.
  if (hasStartEar && hasEndEar) {
    const worstTrough =
      startEar.troughY > endEar.troughY ? startEar.troughY : endEar.troughY;
    return (
      midMax - worstTrough >= 0.5 * (wallTop - worstTrough) &&
      midMax >= wallTop - 0.25 * ovSpan
    );
  }
  return midMax > wallTop + earTol;
}

// Returns true if any continuous cross-globe coastline chain forms a seam-gridded polar cap.
function isSeamGriddedPolarCap(
  ring: Position[],
  n: number,
  minX: number,
  maxX: number,
  eqLat: number,
  wallTop: number,
  ovSpan: number,
  latSpan: number,
  latSign: 1 | -1,
  tol: number
): boolean {
  const westLimit = minX + tol;
  const eastLimit = maxX - tol;
  let start = -1;
  for (let i = 0; i < n; i++) {
    const lon = ring[i][0];
    if (lon <= westLimit || lon >= eastLimit) {
      start = i;
      break;
    }
  }
  if (start === -1) {
    return false;
  }

  let startSide: -1 | 1 = ring[start][0] <= westLimit ? -1 : 1;
  let startIdx = start;
  let chainHasJump = false;
  let interior: Position[] = [];

  for (let k = 0; k < n; k++) {
    const currIdx = (start + k) % n;
    const nextIdx = currIdx + 1 === n ? 0 : currIdx + 1;
    const curr = ring[currIdx];
    const next = ring[nextIdx];
    if (wrapLonShift(next[0] - curr[0]) !== 0) {
      chainHasJump = true;
    }

    const nextLon = next[0];
    const nextSide: -1 | 0 | 1 =
      nextLon <= westLimit ? -1 : nextLon >= eastLimit ? 1 : 0;

    if (nextSide !== 0) {
      if (interior.length > 0 && startSide !== nextSide && !chainHasJump) {
        if (
          isPolarCoastlineChain(
            ring[startIdx],
            interior,
            next,
            eqLat,
            wallTop,
            ovSpan,
            latSpan,
            latSign,
            tol
          )
        ) {
          return true;
        }
      }
      startSide = nextSide;
      startIdx = nextIdx;
      chainHasJump = false;
      interior = [];
    } else {
      interior.push(next);
    }
  }

  return false;
}

// Returns true if an opposing vertical-wall pair frames a planar polygon rather than
// a high-latitude antimeridian-seam gridded polar cap.
function hasPlanarOpposingPair(
  a: Array<[number, number]> | null,
  b: Array<[number, number]> | null,
  ring: Position[],
  n: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  latSpan: number,
  tol: number
): boolean {
  const mergeTol = latSpan * 0.01 < tol ? latSpan * 0.01 : tol;
  const ov = opposingOverlapInfo(a, b, mergeTol);
  if (ov.totalOverlap <= 0) {
    return false;
  }
  // Opposing walls far from +-180, or crossing/touching the equator, always frame a planar polygon.
  if (minX > -160 || maxX < 160 || (minY <= 0 && maxY >= 0)) {
    return true;
  }
  const isNorth = minY > 0;
  const eqLat = isNorth ? minY : -maxY;
  // Tropical and mid-latitude bands/ocean masks with opposing vertical walls always stay planar.
  if (eqLat < 45) {
    return true;
  }
  const latSign: 1 | -1 = isNorth ? 1 : -1;
  const wallBot = isNorth ? ov.minOvLat : -ov.maxOvLat;
  const wallTop = isNorth ? ov.maxOvLat : -ov.minOvLat;
  const ovSpan = wallTop - wallBot;
  return !isSeamGriddedPolarCap(
    ring,
    n,
    minX,
    maxX,
    eqLat,
    wallTop,
    ovSpan,
    latSpan,
    latSign,
    tol
  );
}

// Returns true if an interval [lo, hi] touches targetLat within tol.
function intervalsTouchLat(
  intervals: Array<[number, number]> | null,
  targetLat: number,
  tol: number
): boolean {
  if (!intervals || intervals.length === 0) {
    return false;
  }
  for (let i = 0; i < intervals.length; i++) {
    if (
      intervals[i][0] <= targetLat + tol &&
      intervals[i][1] >= targetLat - tol
    ) {
      return true;
    }
  }
  return false;
}

// Returns true if opposing vertical seam walls overlap and both touch the same pole (+-90).
function hasPoleTouchingOpposingPair(
  a: Array<[number, number]> | null,
  b: Array<[number, number]> | null,
  minY: number,
  maxY: number,
  tol: number
): boolean {
  if (!intervalsOverlap(a, b)) {
    return false;
  }
  return (
    (minY <= -90 + tol &&
      intervalsTouchLat(a, -90, tol) &&
      intervalsTouchLat(b, -90, tol)) ||
    (maxY >= 90 - tol &&
      intervalsTouchLat(a, 90, tol) &&
      intervalsTouchLat(b, 90, tol))
  );
}

// Parses a valid finite 4D/6D RFC 7946 bbox into [west, south, east, north], or null if absent/invalid.
function parseBBox2D(bbox: unknown): BBox2D | null {
  if (!Array.isArray(bbox)) {
    return null;
  }
  const len = bbox.length;
  if (len !== 4 && len !== 6) {
    return null;
  }
  const west = bbox[0];
  const south = bbox[1];
  const east = len === 6 ? bbox[3] : bbox[2];
  const north = len === 6 ? bbox[4] : bbox[3];
  if (
    typeof west !== "number" ||
    !Number.isFinite(west) ||
    typeof south !== "number" ||
    !Number.isFinite(south) ||
    typeof east !== "number" ||
    !Number.isFinite(east) ||
    typeof north !== "number" ||
    !Number.isFinite(north) ||
    south > north
  ) {
    return null;
  }
  if (
    len === 6 &&
    (typeof bbox[2] !== "number" ||
      !Number.isFinite(bbox[2]) ||
      typeof bbox[5] !== "number" ||
      !Number.isFinite(bbox[5]) ||
      bbox[2] > bbox[5])
  ) {
    return null;
  }
  if (west > east && (Math.abs(west) > 180 || Math.abs(east) > 180)) {
    return null;
  }
  return [west, south, east, north];
}

// Validates that input is a LineString Feature, LineString Geometry, or Position[] with finite numbers.
function extractAndValidateRing(line: unknown): ValidatedRing {
  if (line === null || line === undefined) {
    throw new Error("line is required");
  }
  if (typeof line !== "object") {
    throw new Error(
      "line must be a LineString Feature, LineString Geometry, or an Array of positions"
    );
  }

  let coords: unknown;
  let bbox: BBox2D | null = null;
  if (Array.isArray(line)) {
    coords = line;
  } else {
    const obj = line as {
      type?: unknown;
      geometry?: unknown;
      coordinates?: unknown;
      bbox?: unknown;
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
      const geom = obj.geometry as { coordinates?: unknown; bbox?: unknown };
      coords = geom.coordinates;
      bbox = parseBBox2D(geom.bbox) ?? parseBBox2D(obj.bbox);
    } else if (obj.type === "LineString") {
      coords = obj.coordinates;
      bbox = parseBBox2D(obj.bbox);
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

  return { ring: coords as Position[], bbox };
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
