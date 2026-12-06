import { Feature, Point, Position, LineString, MultiLineString } from "geojson";
import { distance } from "@turf/distance";
import { flattenEach } from "@turf/meta";
import {
  point,
  azimuthToBearing,
  degreesToRadians,
  radiansToDegrees,
  radiansToLength,
  isObject,
  Coord,
  Units,
} from "@turf/helpers";
import { getCoord, getCoords } from "@turf/invariant";

/**
 * Returns the nearest point on a line to a given point.
 *
 * If any of the segments in the input line string are antipodal and therefore
 * have an undefined arc, this function will instead return that the point lies
 * on the line.
 *
 * ⚠️ We have begun the process of migrating to different return properties for
 * this function. The new properties we recommend using as of v7.4 are:
 * - lineStringIndex - point was found on the nth LineString of an input MultiLineString. Previously `multiFeatureIndex`
 * - segmentIndex - point was found on the nth segment of the above LineString. Previously `index`
 * - totalDistance - distance from the start of the overall MultiLineString. Previously `location`
 * - lineDistance - distance from the start of the relevant LineString
 * - segmentDistance - distance from the start of the relevant segment
 * - pointDistance - distance between found point is from input reference point. Previously `dist`
 *
 * multiFeatureIndex, index, location, and dist continue to work as previously
 * until at least the next major release.
 *
 * @function
 * @param {Geometry|Feature<LineString|MultiLineString>} lines Lines to snap to
 * @param {Geometry|Feature<Point>|number[]} inputPoint Point to snap from
 * @param {Object} [options={}] Optional parameters
 * @param {Units} [options.units='kilometers'] Supports all valid Turf {@link https://turfjs.org/docs/api/types/Units Units}
 * @returns {Feature<Point>} closest point on the `lines` to the `inputPoint`. The point will have the following properties: `lineStringIndex`: closest point was found on the nth LineString (only relevant if input is MultiLineString), `segmentIndex`: closest point was found on nth line segment of the LineString, `totalDistance`: distance along the line from the absolute start of the MultiLineString, `lineDistance`: distance along the line from the start of the LineString where the closest point was found, `segmentDistance`: distance along the line from the start of the line segment where the closest point was found, `pointDistance`: distance to the input point.
 * @example
 * var line = turf.lineString([
 *     [-77.031669, 38.878605],
 *     [-77.029609, 38.881946],
 *     [-77.020339, 38.884084],
 *     [-77.025661, 38.885821],
 *     [-77.021884, 38.889563],
 *     [-77.019824, 38.892368]
 * ]);
 * var inputPoint = turf.point([-77.037076, 38.884017]);
 *
 * var snapped = turf.nearestPointOnLine(line, inputPoint, {units: 'miles'});
 *
 * //addToMap
 * var addToMap = [line, inputPoint, snapped];
 * snapped.properties['marker-color'] = '#00f';
 */
function nearestPointOnLine<G extends LineString | MultiLineString>(
  lines: Feature<G> | G,
  inputPoint: Coord,
  options: { units?: Units } = {}
): Feature<
  Point,
  {
    lineStringIndex: number;
    segmentIndex: number;
    totalDistance: number;
    lineDistance: number;
    segmentDistance: number;
    pointDistance: number;
    // deprecated properties START
    /** @deprecated use `lineStringIndex` instead */
    multiFeatureIndex: number;
    /** @deprecated use `segmentIndex` instead */
    index: number;
    /** @deprecated use `totalDistance` instead */
    location: number;
    /** @deprecated use `pointDistance` instead */
    dist: number;
    // deprecated properties END
    [key: string]: unknown;
  }
> {
  if (!lines || !inputPoint) {
    throw new Error("lines and inputPoint are required arguments");
  }
  if (!isObject(options)) {
    throw new Error("options must be an object");
  }
  radiansToLength(0, options.units);

  const inputPos = getCoord(inputPoint);
  assertPosition(inputPos);
  validateLines(lines);

  let closestPt = point([Infinity, Infinity], {
    lineStringIndex: -1,
    segmentIndex: -1,
    totalDistance: -1,
    lineDistance: -1,
    segmentDistance: -1,
    pointDistance: Infinity,
    // deprecated properties START
    multiFeatureIndex: -1,
    index: -1,
    location: -1,
    dist: Infinity,
    // deprecated properties END
  });

  let totalDistance = 0.0;
  let lineDistance = 0.0;
  let currentFeatureIndex = -1;
  let currentLineStringIndex = -1;
  flattenEach(
    lines,
    function (line, featureIndex: number, lineStringIndex: number) {
      if (
        currentFeatureIndex !== featureIndex ||
        currentLineStringIndex !== lineStringIndex
      ) {
        currentFeatureIndex = featureIndex;
        currentLineStringIndex = lineStringIndex;
        lineDistance = 0.0;
      }

      const coords: Position[] = getCoords(line as Feature<LineString>);

      for (let i = 0; i < coords.length - 1; i++) {
        const startPos = coords[i];
        const stopPos = coords[i + 1];
        const segmentLength = distance(startPos, stopPos, options);
        let intersectPos: Position;
        let wasEnd: boolean;
        let isInterior = false;
        let usedLocal = true;

        // Short circuit if snap point matches an endpoint (end first for consistency)
        if (stopPos[0] === inputPos[0] && stopPos[1] === inputPos[1]) {
          [intersectPos, wasEnd] = [[...stopPos], true];
        } else if (startPos[0] === inputPos[0] && startPos[1] === inputPos[1]) {
          [intersectPos, wasEnd] = [[...startPos], false];
        } else {
          [intersectPos, wasEnd, isInterior, usedLocal] = nearestPointOnSegment(
            startPos,
            stopPos,
            inputPos
          );
        }

        let pointDistance = distance(inputPos, intersectPos, options);

        // Retry local ENU if the 3D fast path exceeded an endpoint before clamping
        if (isInterior) {
          const distA = distance(inputPos, startPos, options);
          const distB = distance(inputPos, stopPos, options);
          if (pointDistance > distA || pointDistance > distB) {
            if (!usedLocal) {
              [intersectPos, wasEnd, isInterior] = nearestPointOnSegmentLocal(
                startPos,
                stopPos,
                inputPos
              );
              pointDistance = distance(inputPos, intersectPos, options);
            }
            if (
              isInterior &&
              (pointDistance > distA || pointDistance > distB)
            ) {
              const pickA = distA < distB;
              intersectPos = pickA ? [...startPos] : [...stopPos];
              wasEnd = !pickA;
              pointDistance = pickA ? distA : distB;
            }
          }
        }

        if (pointDistance < closestPt.properties.pointDistance) {
          const segmentDistance = distance(startPos, intersectPos, options);
          // Legacy behaviour: index advances when snapping to segment end
          const segmentIndex = wasEnd ? i + 1 : i;
          const totalDist = totalDistance + segmentDistance;
          closestPt = point(intersectPos, {
            lineStringIndex,
            segmentIndex,
            totalDistance: totalDist,
            lineDistance: lineDistance + segmentDistance,
            segmentDistance,
            pointDistance,
            // deprecated properties START
            multiFeatureIndex: lineStringIndex,
            index: segmentIndex,
            location: totalDist,
            dist: pointDistance,
            // deprecated properties END
          });
        }

        totalDistance += segmentLength;
        lineDistance += segmentLength;
      }
    }
  );

  return closestPt;
}

function assertPosition(pos: unknown): void {
  if (!Array.isArray(pos) || pos.length < 2) {
    throw new Error("coordinates must contain valid positions");
  }
  for (let i = 0; i < pos.length; i++) {
    if (typeof pos[i] !== "number" || !Number.isFinite(pos[i])) {
      throw new Error("coordinates must contain finite numbers");
    }
  }
}

function assertLineGeom(geom: unknown): void {
  const obj = isObject(geom)
    ? (geom as { type?: unknown; coordinates?: unknown })
    : null;
  const parts =
    obj?.type === "LineString"
      ? [obj.coordinates]
      : obj?.type === "MultiLineString" &&
          Array.isArray(obj.coordinates) &&
          obj.coordinates.length > 0
        ? obj.coordinates
        : null;
  if (!parts) {
    throw new Error("lines must be a LineString or MultiLineString");
  }
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p];
    if (!Array.isArray(part) || part.length < 2) {
      throw new Error("LineString coordinates must have at least 2 positions");
    }
    for (let i = 0; i < part.length; i++) {
      assertPosition(part[i]);
    }
  }
}

function validateLines(lines: unknown): void {
  const obj = isObject(lines)
    ? (lines as { type?: unknown; geometry?: unknown; features?: unknown })
    : null;
  if (obj?.type === "Feature") {
    assertLineGeom(obj.geometry);
  } else if (obj?.type === "FeatureCollection") {
    if (!Array.isArray(obj.features) || obj.features.length === 0) {
      throw new Error("FeatureCollection must have at least one feature");
    }
    for (let i = 0; i < obj.features.length; i++) {
      const f = obj.features[i];
      if (!isObject(f) || (f as { type?: unknown }).type !== "Feature") {
        throw new Error("lines must be a LineString or MultiLineString");
      }
      assertLineGeom((f as { geometry?: unknown }).geometry);
    }
  } else {
    assertLineGeom(lines);
  }
}

// Wrap longitude in degrees into [-180, 180], normalizing -0 to 0.
function wrapLonDeg(lon: number): number {
  const r = azimuthToBearing(lon);
  return r === 0 ? 0 : r;
}

// Cancellation-free signed shortest longitude delta in [-180, 180].
function wrapLonDeltaDeg(lon1: number, lon2: number): number {
  const raw = lon2 - lon1;
  let r: number;
  if (raw >= -180 && raw <= 180) {
    r = raw;
  } else if (lon1 >= -180 && lon1 < 0 && lon2 > 0 && lon2 <= 180) {
    r = lon2 - 180 - (lon1 + 180);
  } else if (lon2 >= -180 && lon2 < 0 && lon1 > 0 && lon1 <= 180) {
    r = lon2 + 180 - (lon1 - 180);
  } else {
    r = azimuthToBearing(
      Number.isFinite(raw) ? raw : (lon2 % 360) - (lon1 % 360)
    );
  }
  return r === 0 ? 0 : r;
}

// Exact sin/cos in degrees at quadrant boundaries (0, +-90, +-180) with
// colatitude/supplement folding so near-polar and near-antipodal deltas stay accurate.
function sinCosDeg(deg: number): [number, number] {
  const r = azimuthToBearing(deg);
  const absR = Math.abs(r);
  if (absR === 0) return [0, 1];
  if (absR === 90) return [r > 0 ? 1 : -1, 0];
  if (absR === 180) return [0, -1];
  if (absR <= 45) {
    const rad = degreesToRadians(r);
    return [Math.sin(rad), Math.cos(rad)];
  }
  if (absR <= 135) {
    const rad = degreesToRadians(90 - absR);
    return [r > 0 ? Math.cos(rad) : -Math.cos(rad), Math.sin(rad)];
  }
  const rad = degreesToRadians(180 - absR);
  return [r > 0 ? Math.sin(rad) : -Math.sin(rad), -Math.cos(rad)];
}

type Vector = [number, number, number];

// Orthonormal East-North-Up coordinates of target at origin using half-angle
// identities to avoid cancellation for coincident or antipodal points.
function toLocalENU(
  origin: Position,
  sinLat1: number,
  cosLat1: number,
  target: Position
): Vector {
  const lat1 = origin[1];
  const lat2 = target[1];
  const [sinLat2, cosLat2] = sinCosDeg(lat2);
  const dLon = wrapLonDeltaDeg(origin[0], target[0]);
  const [sinDLon, cosDLon] = sinCosDeg(dLon);
  const e = cosLat2 * sinDLon;
  const u = sinLat1 * sinLat2 + cosLat1 * cosLat2 * cosDLon;
  if (cosLat1 === 0) return [e, -sinLat1 * cosLat2 * cosDLon, u];
  if (cosLat2 === 0) return [0, sinLat2 * cosLat1, u];
  const absDLon = Math.abs(dLon);
  if (absDLon <= 90) {
    const raw = lat2 - lat1;
    const [sinDLat] = sinCosDeg(
      Number.isFinite(raw) ? raw : (lat2 % 360) - (lat1 % 360)
    );
    const [sh] = sinCosDeg(dLon * 0.5);
    return [e, sinDLat + 2 * cosLat2 * sinLat1 * sh * sh, u];
  }
  const sumLat =
    lat1 > 45 && lat1 <= 135 && lat2 > 45 && lat2 <= 135
      ? 90 - lat1 + (90 - lat2)
      : lat1 < -45 && lat1 >= -135 && lat2 < -45 && lat2 >= -135
        ? -(90 + lat1 + (90 + lat2))
        : Number.isFinite(lat1 + lat2)
          ? lat1 + lat2
          : (lat1 % 360) + (lat2 % 360);
  const [sh] = sinCosDeg((180 - absDLon) * 0.5);
  return [e, sinCosDeg(sumLat)[0] - 2 * cosLat2 * sinLat1 * sh * sh, u];
}

const dot = (a: Vector, b: Vector): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const cross = (a: Vector, b: Vector): Vector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

// Euclidean normalization for pre-guarded well-conditioned vectors (0-ULP legacy rounding).
function normalize(v: Vector): Vector {
  const mag = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  return [v[0] / mag, v[1] / mag, v[2] / mag];
}

function lngLatToVector(a: Position): Vector {
  const lat = degreesToRadians(a[1]);
  const lng = degreesToRadians(a[0]);
  return [
    Math.cos(lat) * Math.cos(lng),
    Math.cos(lat) * Math.sin(lng),
    Math.sin(lat),
  ];
}

function vectorToLngLat([x, y, z]: Vector): Position {
  return [
    radiansToDegrees(Math.atan2(y, x)),
    radiansToDegrees(Math.asin(Math.min(Math.max(z, -1), 1))),
  ];
}

// Cancellation-free local ENU spherical arc projection for short, polar,
// near-antipodal, or double-cancelled segments.
function nearestPointOnSegmentLocal(
  posA: Position,
  posB: Position,
  posC: Position
): [Position, boolean, boolean] {
  const [sinLatA, cosLatA] = sinCosDeg(posA[1]);
  const [bE, bN, bU] = toLocalENU(posA, sinLatA, cosLatA, posB);
  const segNorm = Math.hypot(bE, bN);
  if (segNorm === 0) {
    // Coincident -> endpoint B; antipodal -> input point C (per JSDoc).
    return bU > 0 ? [[...posB], true, false] : [[...posC], false, false];
  }

  const tE = bE / segNorm;
  const tN = bN / segNorm;
  const theta = Math.atan2(segNorm, bU);
  const [cE, cN, cU] = toLocalENU(posA, sinLatA, cosLatA, posC);

  const pT = cE * tE + cN * tN || 0;
  const pU = cU || 0;
  const pNorm = Math.hypot(pT, pU);
  if (pNorm === 0) return [[...posB], true, false];

  const alpha = Math.atan2(pT, pU);
  if (alpha === 0) return [[...posA], false, false];
  if (alpha === theta) return [[...posB], true, false];
  if (alpha > 0 && alpha < theta) {
    if (cE * -tN + cN * tE === 0) {
      return [[wrapLonDeg(posC[0]), posC[1] || 0], false, false];
    }
    const sinAlpha = pT / pNorm;
    const cosAlpha = pU / pNorm;
    const u = cosLatA * cosAlpha - sinLatA * sinAlpha * tN;
    const v = sinAlpha * tE;
    const r = Math.hypot(v, u);
    const z = sinLatA * cosAlpha + cosLatA * sinAlpha * tN;
    let lat: number;
    if (
      sinAlpha < 0.01 &&
      cosAlpha > 0.1 &&
      u > 0.1 &&
      Math.abs(posA[1]) < 89
    ) {
      const rMinusU = (v * v) / (r + u);
      const dLatRad = Math.atan2(
        sinAlpha * tN - rMinusU * sinLatA,
        cosAlpha + rMinusU * cosLatA
      );
      lat = posA[1] + radiansToDegrees(dLatRad);
    } else if (z > r) {
      lat = 90 - radiansToDegrees(Math.atan2(r, z));
    } else if (-z > r) {
      lat = -90 + radiansToDegrees(Math.atan2(r, -z));
    } else {
      lat = radiansToDegrees(Math.atan2(z, r));
    }
    const baseLon = Math.abs(posA[0]) > 360 ? wrapLonDeg(posA[0]) : posA[0];
    const lon = wrapLonDeg(baseLon + radiansToDegrees(Math.atan2(v, u)));
    return [[lon, lat || 0], false, true];
  }

  if (alpha < 0 && (pU >= 0 || Math.atan2(-pT, -pU) > theta * 0.5)) {
    return [[...posA], false, false];
  }
  return [[...posB], true, false];
}

// Returns [snappedPosition, wasEnd, isInterior, usedLocal].
function nearestPointOnSegment(
  posA: Position,
  posB: Position,
  posC: Position
): [Position, boolean, boolean, boolean] {
  if (
    Math.abs(posA[1]) > 89.9 ||
    Math.abs(posB[1]) > 89.9 ||
    Math.abs(posC[1]) > 89.9 ||
    Math.abs(posA[0]) > 1e150 ||
    Math.abs(posB[0]) > 1e150 ||
    Math.abs(posC[0]) > 1e150
  ) {
    return [...nearestPointOnSegmentLocal(posA, posB, posC), true];
  }

  // Fast 3D path preserves 0-ULP snapshots for well-conditioned segments while
  // delegating short, near-antipodal, and double-cancelled cases to local ENU.
  const A = lngLatToVector(posA);
  const B = lngLatToVector(posB);
  const C = lngLatToVector(posC);
  const segmentAxis = cross(A, B);
  const segMag = Math.hypot(segmentAxis[0], segmentAxis[1], segmentAxis[2]);
  const abDot = dot(A, B);

  if (segMag < 2e-6 || (abDot < 0 && segMag < 2e-3)) {
    return [...nearestPointOnSegmentLocal(posA, posB, posC), true];
  }

  const targetAxis = cross(segmentAxis, C);
  const targetMag = Math.hypot(targetAxis[0], targetAxis[1], targetAxis[2]);
  if (targetMag < 2e-6 || (targetMag < 1e-5 && targetMag < 0.99 * segMag)) {
    return [...nearestPointOnSegmentLocal(posA, posB, posC), true];
  }

  const I1 = normalize(cross(targetAxis, segmentAxis));
  const I2: Vector = [-I1[0], -I1[1], -I1[2]];
  const I = dot(C, I1) > dot(C, I2) ? I1 : I2;
  const axisNorm = normalize(segmentAxis);
  if (dot(cross(A, I), axisNorm) >= 0 && dot(cross(I, B), axisNorm) >= 0) {
    return [vectorToLngLat(I), false, true, false];
  }

  const acDot = dot(A, C);
  const bcDot = dot(B, C);
  if (acDot === bcDot) {
    return [...nearestPointOnSegmentLocal(posA, posB, posC), true];
  }
  return acDot > bcDot
    ? [[...posA], false, false, false]
    : [[...posB], true, false, false];
}

export { nearestPointOnLine };
export default nearestPointOnLine;
