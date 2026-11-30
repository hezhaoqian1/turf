import { glob } from "glob";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import shapely from "boolean-shapely";
import booleanJSTS from "boolean-jsts";
import type { Geometry } from "geojson";
import {
  featureCollection,
  geometryCollection,
  point,
  polygon,
} from "@turf/helpers";
import { booleanWithin as within } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("turf-boolean-within", (t) => {
  // True Fixtures
  glob
    .sync(path.join(__dirname, "test", "true", "**", "*.geojson"))
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      if (name.includes("skip")) return t.skip(name);

      const geojson = loadJsonFileSync(filepath);
      const feature1 = geojson.features[0];
      const feature2 = geojson.features[1];
      const result = within(feature1, feature2);
      if (process.env.JSTS)
        t.true(
          booleanJSTS("within", feature1, feature2),
          "[true] JSTS - " + name
        );

      if (process.env.SHAPELY)
        shapely
          .within(feature1, feature2)
          .then((result) => t.true(result, "[true] shapely - " + name));
      t.true(result, "[true] " + name);
    });
  // False Fixtures
  glob
    .sync(path.join(__dirname, "test", "false", "**", "*.geojson"))
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      if (name.includes("skip")) return t.skip(name);

      const geojson = loadJsonFileSync(filepath);
      const feature1 = geojson.features[0];
      const feature2 = geojson.features[1];
      const result = within(feature1, feature2);
      if (process.env.JSTS)
        t.false(
          booleanJSTS("within", feature1, feature2),
          "[false] JSTS - " + name
        );

      if (process.env.SHAPELY)
        shapely
          .within(feature1, feature2)
          .then((result) => t.false(result, "[false] shapely - " + name));
      t.false(result, "[false] " + name);
    });
  t.end();
});

test("turf-boolean-within -- Audit D-WITHIN-1 error parameter attribution", (t) => {
  const pt = point([5, 5]);
  const sq = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const gc = geometryCollection([pt.geometry]);

  t.throws(
    () => within(sq, pt),
    /feature1 Polygon geometry not supported/,
    "D-WITHIN-1: within(sq, pt) blames feature1 (Polygon)"
  );
  t.throws(
    () => within(pt, gc),
    /feature2 GeometryCollection geometry not supported/,
    "D-WITHIN-1: within(pt, gc) blames feature2 (GeometryCollection)"
  );
  t.throws(
    () => within(gc, sq),
    /feature1 GeometryCollection geometry not supported/,
    "D-WITHIN-1: within(gc, sq) blames feature1 (GeometryCollection)"
  );
  t.throws(
    () => within(featureCollection([pt]) as unknown as Geometry, sq),
    /feature1 FeatureCollection geometry not supported/,
    "D-WITHIN-1: within(fc, sq) blames feature1 (FeatureCollection)"
  );
  t.throws(
    () => within(pt, featureCollection([sq]) as unknown as Geometry),
    /feature2 FeatureCollection geometry not supported/,
    "D-WITHIN-1: within(pt, fc) blames feature2 (FeatureCollection)"
  );

  t.end();
});
