import {
  Point,
  FeatureCollection,
  Polygon,
  MultiPolygon,
  BBox,
  Feature,
  Position,
} from "geojson";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import { clone } from "@turf/clone";
import { featureEach } from "@turf/meta";

interface CandidatePolygon {
  readonly target: Feature<Polygon | MultiPolygon>;
  readonly value: unknown;
}

function hasOwn(target: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

function setOwnProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void {
  if (key === "__proto__") {
    Object.defineProperty(target, "__proto__", {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

function isFinitePosition(pos: unknown): pos is Position {
  return (
    Array.isArray(pos) &&
    pos.length >= 2 &&
    typeof pos[0] === "number" &&
    typeof pos[1] === "number" &&
    Number.isFinite(pos[0]) &&
    Number.isFinite(pos[1])
  );
}

function isValidBBox(bbox: unknown): bbox is BBox {
  if (!Array.isArray(bbox)) {
    return false;
  }
  const len = bbox.length;
  if (len !== 4 && len !== 6) {
    return false;
  }
  const minX: unknown = bbox[0];
  const minY: unknown = bbox[1];
  const maxX: unknown = len === 6 ? bbox[3] : bbox[2];
  const maxY: unknown = len === 6 ? bbox[4] : bbox[3];
  if (
    typeof minX !== "number" ||
    typeof minY !== "number" ||
    typeof maxX !== "number" ||
    typeof maxY !== "number" ||
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY) ||
    minY > maxY
  ) {
    return false;
  }
  if (minX > maxX && (Math.abs(minX) > 180 || Math.abs(maxX) > 180)) {
    return false;
  }
  return true;
}

function isValidAmBBox(bbox: unknown): bbox is BBox {
  if (!isValidBBox(bbox)) {
    return false;
  }
  const maxX = bbox.length === 6 ? bbox[3] : bbox[2];
  return bbox[0] > maxX;
}

interface BufferLikeConstructor {
  isBuffer(value: unknown): boolean;
  from(
    arrayBuffer: ArrayBufferLike,
    byteOffset?: number,
    length?: number
  ): Uint8Array;
}

function getBufferConstructor(): BufferLikeConstructor | undefined {
  const maybeBuffer = (globalThis as Record<string, unknown>).Buffer;
  if (
    typeof maybeBuffer === "function" &&
    typeof (maybeBuffer as unknown as Record<string, unknown>).isBuffer ===
      "function" &&
    typeof (maybeBuffer as unknown as Record<string, unknown>).from ===
      "function"
  ) {
    return maybeBuffer as unknown as BufferLikeConstructor;
  }
  return undefined;
}

function cloneArrayBufferView(value: ArrayBufferView): ArrayBufferView {
  const bytes = new Uint8Array(
    value.buffer,
    value.byteOffset,
    value.byteLength
  ).slice();
  if (value instanceof DataView) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  const BufferCtor = getBufferConstructor();
  if (BufferCtor !== undefined && BufferCtor.isBuffer(value)) {
    return BufferCtor.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  if (value instanceof Int8Array) {
    return new Int8Array(bytes.buffer, bytes.byteOffset, value.length);
  }
  if (value instanceof Uint8Array) {
    return bytes;
  }
  if (value instanceof Uint8ClampedArray) {
    return new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, value.length);
  }
  if (value instanceof Int16Array) {
    return new Int16Array(bytes.buffer, bytes.byteOffset, value.length);
  }
  if (value instanceof Uint16Array) {
    return new Uint16Array(bytes.buffer, bytes.byteOffset, value.length);
  }
  if (value instanceof Int32Array) {
    return new Int32Array(bytes.buffer, bytes.byteOffset, value.length);
  }
  if (value instanceof Uint32Array) {
    return new Uint32Array(bytes.buffer, bytes.byteOffset, value.length);
  }
  if (value instanceof Float32Array) {
    return new Float32Array(bytes.buffer, bytes.byteOffset, value.length);
  }
  if (value instanceof Float64Array) {
    return new Float64Array(bytes.buffer, bytes.byteOffset, value.length);
  }
  if (value instanceof BigInt64Array) {
    return new BigInt64Array(bytes.buffer, bytes.byteOffset, value.length);
  }
  if (value instanceof BigUint64Array) {
    return new BigUint64Array(bytes.buffer, bytes.byteOffset, value.length);
  }
  const rawCtor: unknown = value.constructor;
  if (typeof rawCtor === "function" && rawCtor !== Object) {
    const ctor = rawCtor as new (
      buffer: ArrayBufferLike,
      byteOffset: number,
      length?: number
    ) => ArrayBufferView;
    const typedLen = (value as { length?: unknown }).length;
    if (typeof typedLen === "number") {
      return new ctor(bytes.buffer, bytes.byteOffset, typedLen);
    }
    return new ctor(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  return bytes;
}

function clonePropertyValue(
  value: unknown,
  seen?: WeakMap<object, unknown>
): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  const map = seen ?? new WeakMap<object, unknown>();
  if (map.has(value)) {
    return map.get(value);
  }
  if (Array.isArray(value)) {
    const copy = new Array<unknown>(value.length);
    map.set(value, copy);
    for (let i = 0; i < value.length; i++) {
      if (hasOwn(value, i)) {
        copy[i] = clonePropertyValue(value[i], map);
      }
    }
    return copy;
  }
  if (value instanceof Date) {
    const copy = new Date(value.getTime());
    map.set(value, copy);
    return copy;
  }
  if (value instanceof RegExp) {
    const copy = new RegExp(value.source, value.flags);
    copy.lastIndex = value.lastIndex;
    map.set(value, copy);
    return copy;
  }
  if (value instanceof Map) {
    const copy = new Map<unknown, unknown>();
    map.set(value, copy);
    value.forEach((v, k) => {
      copy.set(clonePropertyValue(k, map), clonePropertyValue(v, map));
    });
    return copy;
  }
  if (value instanceof Set) {
    const copy = new Set<unknown>();
    map.set(value, copy);
    value.forEach((v) => {
      copy.add(clonePropertyValue(v, map));
    });
    return copy;
  }
  if (value instanceof ArrayBuffer) {
    const copy = value.slice(0);
    map.set(value, copy);
    return copy;
  }
  if (ArrayBuffer.isView(value)) {
    const copy = cloneArrayBufferView(value);
    map.set(value, copy);
    return copy;
  }
  const copy: Record<string, unknown> =
    Object.getPrototypeOf(value) === null
      ? (Object.create(null) as Record<string, unknown>)
      : {};
  map.set(value, copy);
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    setOwnProperty(copy, key, clonePropertyValue(record[key], map));
  }
  return copy;
}

function clonePropertiesRecord(
  props: Record<string, unknown>
): Record<string, unknown> {
  const copy: Record<string, unknown> =
    Object.getPrototypeOf(props) === null
      ? (Object.create(null) as Record<string, unknown>)
      : {};
  const keys = Object.keys(props);
  let seen: WeakMap<object, unknown> | undefined;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const val = props[key];
    if (val !== null && typeof val === "object") {
      if (seen === undefined) {
        seen = new WeakMap<object, unknown>();
        seen.set(props, copy);
      }
      setOwnProperty(copy, key, clonePropertyValue(val, seen));
    } else {
      setOwnProperty(copy, key, val);
    }
  }
  return copy;
}

function clonePointFeatureCollection(
  points: FeatureCollection<Point>
): FeatureCollection<Point> {
  const fcRecord = points as unknown as Record<string, unknown>;
  const clonedFc: Record<string, unknown> = { type: "FeatureCollection" };
  let fcSeen: WeakMap<object, unknown> | undefined;
  const fcKeys = Object.keys(fcRecord);
  for (let i = 0; i < fcKeys.length; i++) {
    const key = fcKeys[i];
    if (key === "type" || key === "features") {
      continue;
    }
    const val = fcRecord[key];
    if (key === "bbox" && Array.isArray(val)) {
      setOwnProperty(clonedFc, key, val.slice());
    } else if (val !== null && typeof val === "object") {
      if (fcSeen === undefined) {
        fcSeen = new WeakMap<object, unknown>();
        fcSeen.set(points, clonedFc);
      }
      setOwnProperty(clonedFc, key, clonePropertyValue(val, fcSeen));
    } else {
      setOwnProperty(clonedFc, key, val);
    }
  }

  const origFeatures = points.features;
  const clonedFeatures = new Array<Feature<Point>>(origFeatures.length);
  for (let i = 0; i < origFeatures.length; i++) {
    const origPt = origFeatures[i];
    if (!origPt || typeof origPt !== "object") {
      clonedFeatures[i] = origPt;
      continue;
    }
    const ptRecord = origPt as unknown as Record<string, unknown>;
    const clonedPt: Record<string, unknown> = { type: "Feature" };
    let ptSeen: WeakMap<object, unknown> | undefined;
    const ptKeys = Object.keys(ptRecord);
    for (let j = 0; j < ptKeys.length; j++) {
      const key = ptKeys[j];
      if (key === "type" || key === "properties" || key === "geometry") {
        continue;
      }
      const val = ptRecord[key];
      if (key === "bbox" && Array.isArray(val)) {
        setOwnProperty(clonedPt, key, val.slice());
      } else if (val !== null && typeof val === "object") {
        if (ptSeen === undefined) {
          ptSeen = new WeakMap<object, unknown>();
          ptSeen.set(origPt, clonedPt);
        }
        setOwnProperty(clonedPt, key, clonePropertyValue(val, ptSeen));
      } else {
        setOwnProperty(clonedPt, key, val);
      }
    }
    const origProps = origPt.properties;
    if (
      origProps !== null &&
      origProps !== undefined &&
      typeof origProps === "object"
    ) {
      clonedPt.properties = clonePropertiesRecord(
        origProps as Record<string, unknown>
      );
    } else {
      clonedPt.properties = {};
    }
    if (origPt.geometry == null) {
      clonedPt.geometry = null;
    } else {
      const clonedGeom = clone(origPt.geometry);
      if (Array.isArray(clonedGeom.bbox)) {
        clonedGeom.bbox = clonedGeom.bbox.slice() as BBox;
      }
      clonedPt.geometry = clonedGeom;
    }
    clonedFeatures[i] = clonedPt as unknown as Feature<Point>;
  }

  clonedFc.features = clonedFeatures;
  return clonedFc as unknown as FeatureCollection<Point>;
}

function collectCandidatePolygons(
  polygons: FeatureCollection<Polygon | MultiPolygon>,
  field: string
): CandidatePolygon[] {
  const fcAmBBox = isValidAmBBox(polygons.bbox) ? polygons.bbox : undefined;
  const candidates: CandidatePolygon[] = [];
  featureEach(polygons, function (poly) {
    if (
      !poly ||
      typeof poly !== "object" ||
      poly.geometry === null ||
      poly.geometry === undefined
    ) {
      return;
    }
    const polyProps = poly.properties;
    if (
      !polyProps ||
      typeof polyProps !== "object" ||
      !hasOwn(polyProps, field)
    ) {
      return;
    }
    const val = (polyProps as Record<string, unknown>)[field];
    if (val === undefined) {
      return;
    }
    const geomBBox =
      typeof poly.geometry === "object" ? poly.geometry.bbox : undefined;
    const target: Feature<Polygon | MultiPolygon> =
      fcAmBBox !== undefined &&
      !isValidBBox(geomBBox) &&
      !isValidBBox(poly.bbox)
        ? {
            type: "Feature",
            properties: null,
            geometry: poly.geometry,
            bbox: fcAmBBox,
          }
        : poly;
    candidates.push({ target, value: val });
  });
  return candidates;
}

/**
 * Takes a set of {@link Point|points} and a set of {@link Polygon|polygons} and/or {@link MultiPolygon|multipolygons} and performs a spatial join.
 *
 * @function
 * @param {FeatureCollection<Point>} points input points
 * @param {FeatureCollection<Polygon|MultiPolygon>} polygons input (multi)polygons
 * @param {string} field property in `polygons` to add to joined {<Point>} features
 * @param {string} outField property in `points` in which to store joined property from `polygons`
 * @returns {FeatureCollection<Point>} points with `containingPolyId` property containing values from `polyId`
 * @example
 * var pt1 = turf.point([-77, 44]);
 * var pt2 = turf.point([-77, 38]);
 * var poly1 = turf.polygon([[
 *   [-81, 41],
 *   [-81, 47],
 *   [-72, 47],
 *   [-72, 41],
 *   [-81, 41]
 * ]], {pop: 3000});
 * var poly2 = turf.polygon([[
 *   [-81, 35],
 *   [-81, 41],
 *   [-72, 41],
 *   [-72, 35],
 *   [-81, 35]
 * ]], {pop: 1000});
 *
 * var points = turf.featureCollection([pt1, pt2]);
 * var polygons = turf.featureCollection([poly1, poly2]);
 *
 * var tagged = turf.tag(points, polygons, 'pop', 'population');
 *
 * //addToMap
 * var addToMap = [tagged, polygons]
 */
function tag(
  points: FeatureCollection<Point>,
  polygons: FeatureCollection<Polygon | MultiPolygon>,
  field: string,
  outField: string
): FeatureCollection<Point> {
  if (!points || typeof points !== "object") {
    throw new Error("points is required");
  }
  if (points.type !== "FeatureCollection" || !Array.isArray(points.features)) {
    throw new Error("points must be a FeatureCollection");
  }
  if (!polygons || typeof polygons !== "object") {
    throw new Error("polygons is required");
  }
  if (
    polygons.type !== "FeatureCollection" ||
    !Array.isArray(polygons.features)
  ) {
    throw new Error("polygons must be a FeatureCollection");
  }

  // prevent mutations without cloning polygon geometries
  const taggedPoints = clonePointFeatureCollection(points);
  let candidates: CandidatePolygon[] | undefined;

  featureEach(taggedPoints, function (pt) {
    if (!pt || typeof pt !== "object") {
      return;
    }
    if (!pt.properties) {
      pt.properties = {};
    }
    const ptProps = pt.properties as Record<string, unknown>;

    if (hasOwn(ptProps, outField) && ptProps[outField] !== undefined) {
      return;
    }

    const geom = pt.geometry;
    if (geom === null || geom === undefined) {
      return;
    }
    if (
      typeof geom === "object" &&
      geom.type === "Point" &&
      !isFinitePosition(geom.coordinates)
    ) {
      return;
    }

    if (candidates === undefined) {
      candidates = collectCandidatePolygons(polygons, field);
    }

    const ptTarget =
      typeof geom === "object" && geom.type === "Point" ? geom.coordinates : pt;

    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      if (booleanPointInPolygon(ptTarget, candidate.target)) {
        setOwnProperty(ptProps, outField, clonePropertyValue(candidate.value));
        break;
      }
    }
  });

  return taggedPoints;
}

export { tag };
export default tag;
