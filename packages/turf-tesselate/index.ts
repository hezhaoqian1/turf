import {
  Feature,
  FeatureCollection,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";
import earcut from "earcut";
import { polygon } from "@turf/helpers";

/**
 * Tesselates a polygon or multipolygon into a collection of triangle polygons
 * using [earcut](https://github.com/mapbox/earcut).
 *
 * @function
 * @param {Feature<Polygon|MultiPolygon>} poly the polygon to tesselate
 * @returns {FeatureCollection<Polygon>} collection of polygon tesselations
 * @example
 * const poly = turf.polygon([[[11, 0], [22, 4], [31, 0], [31, 11], [21, 15], [11, 11], [11, 0]]]);
 * const triangles = turf.tesselate(poly);
 *
 * //addToMap
 * const addToMap = [poly, triangles]
 */
function tesselate(
  poly: Feature<Polygon | MultiPolygon>
): FeatureCollection<Polygon> {
  const candidate: unknown = poly;
  if (
    !isRecord(candidate) ||
    candidate.type !== "Feature" ||
    !isRecord(candidate.geometry) ||
    (candidate.geometry.type !== "Polygon" &&
      candidate.geometry.type !== "MultiPolygon")
  ) {
    throw new Error("input must be a Polygon or MultiPolygon");
  }

  const geometry = candidate.geometry;
  const fc: FeatureCollection<Polygon> = {
    type: "FeatureCollection",
    features: [],
  };

  if (geometry.type === "Polygon") {
    fc.features = processPolygon(geometry.coordinates);
  } else {
    const polyCoords = geometry.coordinates;
    if (!Array.isArray(polyCoords)) {
      throw new Error("MultiPolygon coordinates must be an Array.");
    }
    for (let i = 0; i < polyCoords.length; i++) {
      if (!hasOwn(polyCoords, i) || !Array.isArray(polyCoords[i])) {
        throw new Error(
          "Each Polygon in a MultiPolygon must be an Array of LinearRings."
        );
      }
      const triangles = processPolygon(polyCoords[i]);
      for (let t = 0; t < triangles.length; t++) {
        fc.features.push(triangles[t]);
      }
    }
  }

  return fc;
}

interface FlattenedPolygon {
  vertices: number[];
  elevations: (number | undefined)[];
  holes: number[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(arr: readonly unknown[], index: number): boolean {
  return Object.prototype.hasOwnProperty.call(arr, index);
}

function validatePosition(pos: unknown): readonly number[] {
  if (!Array.isArray(pos) || pos.length < 2) {
    throw new Error(
      "Each Position in a LinearRing must be an Array of at least 2 finite numbers."
    );
  }
  for (let k = 0; k < pos.length; k++) {
    if (!hasOwn(pos, k)) {
      throw new Error(
        "Each Position in a LinearRing must contain finite numbers."
      );
    }
    const coord: unknown = pos[k];
    if (typeof coord !== "number" || !Number.isFinite(coord)) {
      throw new Error(
        "Each Position in a LinearRing must contain finite numbers."
      );
    }
  }
  return pos;
}

function validateAndFlattenPolygon(coordinates: unknown): FlattenedPolygon {
  if (!Array.isArray(coordinates)) {
    throw new Error("Polygon coordinates must be an Array.");
  }

  const vertices: number[] = [];
  const elevations: (number | undefined)[] = [];
  const holes: number[] = [];
  let holeIndex = 0;

  for (let i = 0; i < coordinates.length; i++) {
    if (!hasOwn(coordinates, i)) {
      throw new Error(
        "Each LinearRing of a Polygon must be an Array of Positions."
      );
    }
    const ring: unknown = coordinates[i];
    if (!Array.isArray(ring)) {
      throw new Error(
        "Each LinearRing of a Polygon must be an Array of Positions."
      );
    }
    if (ring.length < 4) {
      throw new Error(
        "Each LinearRing of a Polygon must have 4 or more Positions."
      );
    }

    let firstPos: readonly number[] = [];
    let lastPos: readonly number[] = [];

    for (let j = 0; j < ring.length; j++) {
      if (!hasOwn(ring, j)) {
        throw new Error(
          "Each Position in a LinearRing must be an Array of at least 2 finite numbers."
        );
      }
      const pos = validatePosition(ring[j]);
      if (j === 0) {
        firstPos = pos;
      }
      if (j === ring.length - 1) {
        lastPos = pos;
      }
      vertices.push(pos[0], pos[1]);
      elevations.push(pos.length >= 3 ? pos[2] : undefined);
    }

    if (firstPos.length !== lastPos.length) {
      throw new Error("First and last Position are not equivalent.");
    }
    for (let k = 0; k < firstPos.length; k++) {
      if (firstPos[k] !== lastPos[k]) {
        throw new Error("First and last Position are not equivalent.");
      }
    }

    if (i > 0) {
      holes.push(holeIndex);
    }
    holeIndex += ring.length;
  }

  return { vertices, elevations, holes };
}

function buildPosition(data: FlattenedPolygon, index: number): Position {
  const x = data.vertices[index * 2];
  const y = data.vertices[index * 2 + 1];
  const z = data.elevations[index];
  return z !== undefined ? [x, y, z] : [x, y];
}

function processPolygon(coordinates: unknown): Feature<Polygon>[] {
  const data = validateAndFlattenPolygon(coordinates);
  if (data.vertices.length === 0) {
    return [];
  }

  const result = earcut(data.vertices, data.holes, 2);
  const features: Feature<Polygon>[] = [];

  for (let i = 0; i + 2 < result.length; i += 3) {
    const v0 = buildPosition(data, result[i]);
    const v1 = buildPosition(data, result[i + 1]);
    const v2 = buildPosition(data, result[i + 2]);
    const v3 = v0.slice();
    features.push(polygon([[v0, v1, v2, v3]]));
  }

  return features;
}

export { tesselate };
export default tesselate;
