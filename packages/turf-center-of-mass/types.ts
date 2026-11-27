import { Feature, Polygon } from "geojson";
import { lineString } from "@turf/helpers";
import { centerOfMass } from "./index.js";

const line = lineString([
  [0, 0],
  [10, 10],
]);

centerOfMass(line);
centerOfMass(line, { properties: { foo: "bar" } });

interface MyProps {
  id: number;
}
const strictPoly: Feature<Polygon, MyProps> = {
  type: "Feature",
  properties: { id: 1 },
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
        [0, 0],
      ],
    ],
  },
};
centerOfMass(strictPoly);
