import { Feature, Geometry } from "geojson";
import { booleanContains } from "@turf/boolean-contains";

/**
 * booleanWithin returns true if the first geometry is completely within the second geometry.
 * The interiors of both geometries must intersect, and the interior and boundary of geometry a must not intersect the exterior of geometry b.
 *
 * booleanWithin(a, b) is equivalent to booleanContains(b, a)
 *
 * @function
 * @param {Geometry|Feature<any>} feature1 GeoJSON Feature or Geometry
 * @param {Geometry|Feature<any>} feature2 GeoJSON Feature or Geometry
 * @returns {boolean} true/false
 * @example
 * var line = turf.lineString([[1, 1], [1, 2], [1, 3], [1, 4]]);
 * var point = turf.point([1, 2]);
 *
 * turf.booleanWithin(point, line);
 * //=true
 */
function booleanWithin(
  feature1: Feature<any> | Geometry,
  feature2: Feature<any> | Geometry
): boolean {
  try {
    return booleanContains(feature2, feature1);
  } catch (err) {
    if (err instanceof Error) {
      if (err.message.startsWith("feature1 ")) {
        throw new Error("feature2 " + err.message.slice("feature1 ".length), {
          cause: err,
        });
      }
      if (err.message.startsWith("feature2 ")) {
        throw new Error("feature1 " + err.message.slice("feature2 ".length), {
          cause: err,
        });
      }
    }
    throw err;
  }
}

export { booleanWithin };
export default booleanWithin;
