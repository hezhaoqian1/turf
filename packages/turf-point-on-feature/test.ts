import test from "tape";
import { glob } from "glob";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { truncate } from "@turf/truncate";
import { featureEach } from "@turf/meta";
import { featureCollection } from "@turf/helpers";
import { pointOnFeature } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("turf-point-on-feature", (t) => {
  glob
    .sync(path.join(__dirname, "test", "in", "*.json"))
    .forEach((filepath) => {
      const { name } = path.parse(filepath);
      const geojson = loadJsonFileSync(filepath);
      const ptOnFeature = pointOnFeature(geojson);

      // Style Results
      const results = featureCollection([]);
      featureEach(geojson, (feature) => results.features.push(feature));
      ptOnFeature.properties["marker-color"] = "#F00";
      ptOnFeature.properties["marker-style"] = "star";
      results.features.push(truncate(ptOnFeature));

      // Save Tests
      const out = filepath.replace(
        path.join("test", "in"),
        path.join("test", "out")
      );
      if (process.env.REGEN) writeJsonFileSync(out, results);
      t.deepEqual(results, loadJsonFileSync(out), name);
    });
  t.end();
});

import fs from "fs";
import type { AllGeoJSON } from "@turf/helpers";
import {
  feature,
  lineString,
  multiLineString,
  multiPoint,
  multiPolygon,
  point,
  polygon,
} from "@turf/helpers";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";

test("turf-point-on-feature -- all 6 fixtures via fs.readdirSync", (t) => {
  const inDir = path.join(__dirname, "test", "in");
  const outDir = path.join(__dirname, "test", "out");
  const files = fs
    .readdirSync(inDir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  t.equal(files.length, 6, "finds all 6 upstream fixtures");

  for (const filename of files) {
    const { name } = path.parse(filename);
    const geojson = loadJsonFileSync<AllGeoJSON>(path.join(inDir, filename));
    const ptOnFeature = pointOnFeature(geojson);

    const results = featureCollection([]);
    featureEach(geojson, (feat) => results.features.push(feat));
    ptOnFeature.properties["marker-color"] = "#F00";
    ptOnFeature.properties["marker-style"] = "star";
    results.features.push(truncate(ptOnFeature));

    t.deepEqual(
      results,
      loadJsonFileSync(path.join(outDir, filename)),
      `fixture ${name}`
    );
  }
  t.end();
});

test("turf-point-on-feature -- POF-1 exact segment inclusion", (t) => {
  // Parallel 10 deg lines 1e-7 deg apart: center [5, 5e-8] is strictly in the gap
  const p10 = multiLineString([
    [
      [0, 0],
      [10, 0],
    ],
    [
      [0, 1e-7],
      [10, 1e-7],
    ],
  ]);
  const [x10, y10] = pointOnFeature(p10).geometry.coordinates;
  t.ok(
    (y10 === 0 || y10 === 1e-7) && x10 >= 0 && x10 <= 10,
    "parallel 10 deg lines do not return off-line center"
  );

  // Parallel 100 deg lines 8e-7 deg apart: center [50, 4e-7] is ~4.5 cm off both lines
  const p100 = multiLineString([
    [
      [0, 0],
      [100, 0],
    ],
    [
      [0, 8e-7],
      [100, 8e-7],
    ],
  ]);
  const [x100, y100] = pointOnFeature(p100).geometry.coordinates;
  t.ok(
    (y100 === 0 || y100 === 8e-7) && x100 >= 0 && x100 <= 100,
    "parallel 100 deg lines do not return off-line center"
  );

  // LineString + Point 1e-7 deg off line
  const lineAndPt = featureCollection([
    lineString([
      [0, 0],
      [10, 0],
    ]),
    point([5, 1e-7]),
  ]);
  const [xlp, ylp] = pointOnFeature(lineAndPt).geometry.coordinates;
  t.ok(
    (ylp === 0 && xlp >= 0 && xlp <= 10) || (xlp === 5 && ylp === 1e-7),
    "LineString + Point returns point actually on feature"
  );

  // Overflow scale 1e200: ab === ap + pb previously evaluated Infinity === Infinity
  const hugeLinePt = featureCollection([
    lineString([
      [0, 0],
      [1e200, 0],
    ]),
    point([5e199, 1e199]),
  ]);
  const [xh, yh] = pointOnFeature(hugeLinePt).geometry.coordinates;
  t.ok(
    (yh === 0 && xh >= 0 && xh <= 1e200) || (xh === 5e199 && yh === 1e199),
    "1e200 LineString + Point does not overflow into off-surface point"
  );

  // Slanted 1e200 LineString + off-line point (exercises BigInt orient2d path)
  const hugeSlant = featureCollection([
    lineString([
      [0, 0],
      [1e200, 1e200],
    ]),
    point([5e199, 6e199]),
  ]);
  const [xs, ys] = pointOnFeature(hugeSlant).geometry.coordinates;
  t.ok(
    (xs === ys && xs >= 0 && xs <= 1e200) || (xs === 5e199 && ys === 6e199),
    "slanted 1e200 LineString + Point rejects off-line center via BigInt"
  );

  // Exact dyadic collinear midpoint previously missed by 1-ULP Math.sqrt rounding
  const dyadicLine = lineString([
    [0, 0],
    [1, 1],
    [5, 5],
  ]);
  t.deepEqual(
    pointOnFeature(dyadicLine).geometry.coordinates,
    [2.5, 2.5],
    "exact dyadic midpoint [2.5, 2.5] on diagonal LineString"
  );

  // 1-vertex LineString at center
  const oneVertLine = featureCollection([
    point([0, 0]),
    {
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: [[5, 5]] },
    },
    point([10, 10]),
  ]);
  t.deepEqual(
    pointOnFeature(oneVertLine).geometry.coordinates,
    [5, 5],
    "1-vertex LineString matches exact center"
  );

  // MultiLineString early exit when first line contains center
  const multiHit = multiLineString([
    [
      [0, 5],
      [10, 5],
    ],
    [
      [0, 0],
      [10, 10],
    ],
  ]);
  t.deepEqual(
    pointOnFeature(multiHit).geometry.coordinates,
    [5, 5],
    "MultiLineString returns exact center on line"
  );

  t.end();
});

test("turf-point-on-feature -- POF-2 RFC 7946 Feature(null)", (t) => {
  const fcNullFirst = featureCollection([
    { type: "Feature", properties: {}, geometry: null },
    polygon([
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ]),
  ]);
  t.deepEqual(
    pointOnFeature(fcNullFirst).geometry.coordinates,
    [5, 5],
    "skips Feature(null) before valid feature"
  );

  const fcNullMiddle = featureCollection([
    polygon([
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
        [0, 0],
      ],
    ]),
    { type: "Feature", properties: {}, geometry: null },
    point([10, 10]),
  ]);
  const resMid = pointOnFeature(fcNullMiddle);
  t.ok(
    booleanPointInPolygon(resMid, fcNullMiddle.features[0]) ||
      (resMid.geometry.coordinates[0] === 10 &&
        resMid.geometry.coordinates[1] === 10),
    "skips Feature(null) when earlier feature does not cover center"
  );

  t.throws(
    () =>
      pointOnFeature({
        type: "Feature",
        properties: {},
        geometry: null,
      } as unknown as AllGeoJSON),
    /coordinate/i,
    "standalone Feature(null) throws descriptive empty-geometry Error"
  );
  t.end();
});

test("turf-point-on-feature -- POF-3 antimeridian bbox & 6-element 3D bbox", (t) => {
  // Antimeridian polygon with Feature.bbox
  const amPoly = polygon(
    [
      [
        [170, 0],
        [-170, 0],
        [-170, 10],
        [170, 10],
        [170, 0],
      ],
    ],
    {},
    { bbox: [170, 0, -170, 10] }
  );
  const resAm = pointOnFeature(amPoly);
  t.deepEqual(
    resAm.geometry.coordinates,
    [180, 5],
    "AM Polygon with Feature.bbox returns interior center [180, 5]"
  );
  t.true(
    booleanPointInPolygon(resAm, amPoly),
    "AM Polygon result lies inside polygon"
  );

  // Antimeridian polygon with Geometry.bbox
  const amGeom: AllGeoJSON = {
    type: "Polygon",
    bbox: [170, 0, -170, 10],
    coordinates: [
      [
        [170, 0],
        [-170, 0],
        [-170, 10],
        [170, 10],
        [170, 0],
      ],
    ],
  };
  const resAmGeom = pointOnFeature(amGeom);
  t.deepEqual(
    resAmGeom.geometry.coordinates,
    [180, 5],
    "AM Polygon with Geometry.bbox returns [180, 5]"
  );
  t.true(booleanPointInPolygon(resAmGeom, amGeom));

  // Antimeridian polygon with 6-element 3D AM bbox
  const amPoly3d = polygon(
    [
      [
        [170, 0, 100],
        [-170, 0, 100],
        [-170, 10, 200],
        [170, 10, 200],
        [170, 0, 100],
      ],
    ],
    {},
    { bbox: [170, 0, 100, -170, 10, 200] }
  );
  const resAm3d = pointOnFeature(amPoly3d);
  t.deepEqual(
    resAm3d.geometry.coordinates,
    [180, 5],
    "AM Polygon with 6-element 3D AM bbox returns [180, 5]"
  );
  t.true(booleanPointInPolygon(resAm3d, amPoly3d));

  // Holed AM donut (center [180, 5] falls inside hole)
  const amDonut = polygon(
    [
      [
        [170, 0],
        [-170, 0],
        [-170, 10],
        [170, 10],
        [170, 0],
      ],
      [
        [175, 2],
        [175, 8],
        [-175, 8],
        [-175, 2],
        [175, 2],
      ],
    ],
    {},
    { bbox: [170, 0, -170, 10] }
  );
  const resDonut = pointOnFeature(amDonut);
  t.true(
    booleanPointInPolygon(resDonut, amDonut),
    "holed AM donut rejects hole center and returns point on donut"
  );
  t.ok(
    (resDonut.geometry.coordinates[0] === 175 ||
      resDonut.geometry.coordinates[0] === -175) &&
      (resDonut.geometry.coordinates[1] === 2 ||
        resDonut.geometry.coordinates[1] === 8),
    "holed AM donut snaps to nearest hole-boundary vertex"
  );

  // RFC 7946 split AM MultiPolygon with AM bbox
  const amSplitMp = multiPolygon(
    [
      [
        [
          [170, 0],
          [180, 0],
          [180, 10],
          [170, 10],
          [170, 0],
        ],
      ],
      [
        [
          [-180, 0],
          [-170, 0],
          [-170, 10],
          [-180, 10],
          [-180, 0],
        ],
      ],
    ],
    {},
    { bbox: [170, 0, -170, 10] }
  );
  const resSplit = pointOnFeature(amSplitMp);
  t.deepEqual(resSplit.geometry.coordinates, [180, 5]);
  t.true(booleanPointInPolygon(resSplit, amSplitMp));

  // Mixed FeatureCollection: normal polygon + AM polygon
  const normalPoly = polygon([
    [
      [20, 0],
      [30, 0],
      [30, 10],
      [20, 10],
      [20, 0],
    ],
  ]);
  const resMixed = pointOnFeature(featureCollection([normalPoly, amPoly]));
  t.ok(
    booleanPointInPolygon(resMixed, normalPoly) ||
      booleanPointInPolygon(resMixed, amPoly),
    "mixed normal + AM FeatureCollection returns point strictly on one polygon"
  );

  // 6-element 3D bbox on FeatureCollection and Polygon
  const fc3d: AllGeoJSON = {
    type: "FeatureCollection",
    bbox: [0, 0, 100, 10, 10, 200],
    features: [
      polygon([
        [
          [0, 0, 100],
          [10, 0, 100],
          [10, 10, 200],
          [0, 10, 200],
          [0, 0, 100],
        ],
      ]),
    ],
  };
  t.deepEqual(
    pointOnFeature(fc3d).geometry.coordinates,
    [5, 5],
    "6-element 3D bbox on FeatureCollection returns [5, 5]"
  );

  const poly3d = polygon(
    [
      [
        [0, 0, 100],
        [10, 0, 100],
        [10, 10, 200],
        [0, 10, 200],
        [0, 0, 100],
      ],
    ],
    {},
    { bbox: [0, 0, 100, 10, 10, 200] }
  );
  t.deepEqual(
    pointOnFeature(poly3d).geometry.coordinates,
    [5, 5],
    "6-element 3D bbox on Polygon returns [5, 5]"
  );

  // Overflow-safe midpoint at 1e308
  const hugePoly = polygon([
    [
      [1e308, 1e308],
      [1.5e308, 1e308],
      [1.5e308, 1.5e308],
      [1e308, 1.5e308],
      [1e308, 1e308],
    ],
  ]);
  t.deepEqual(
    pointOnFeature(hugePoly).geometry.coordinates,
    [1.25e308, 1.25e308],
    "overflow-safe midpoint returns finite interior center at 1e308"
  );

  // 1e200 slanted triangle with external center does not overflow PIP
  const hugeSlantTri = featureCollection([
    polygon([
      [
        [-1e200, 0],
        [1e200, 1e200],
        [1e200, -1e200],
        [-1e200, 0],
      ],
    ]),
    point([-1e200, 1e200]),
  ]);
  const resHugeTri = pointOnFeature(hugeSlantTri);
  t.ok(
    Number.isFinite(resHugeTri.geometry.coordinates[0]) &&
      Number.isFinite(resHugeTri.geometry.coordinates[1]),
    "1e200 slanted polygon stays finite and exact"
  );

  // Shewchuk 2^-27 sliver triangle where center [0, 0] is strictly outside
  const e27 = 2 ** -27;
  const e26 = 2 ** -26;
  const shewchukFC = featureCollection([
    polygon([
      [
        [1 + e27, 1],
        [-(1 + e26), -(1 + e27)],
        [1 + e27, -2],
        [1 + e27, 1],
      ],
    ]),
    point([-(1 + e27), 2]),
  ]);
  const resShewchuk = pointOnFeature(shewchukFC);
  t.notDeepEqual(
    resShewchuk.geometry.coordinates,
    [0, 0],
    "Shewchuk sliver triangle rejects strictly-outside [0, 0] center"
  );

  t.end();
});

test("turf-point-on-feature -- POF-4 GeometryCollection & nested GC", (t) => {
  const sqGeom = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  };

  // Bare GeometryCollection
  const bareGC: AllGeoJSON = {
    type: "GeometryCollection",
    geometries: [sqGeom],
  };
  t.deepEqual(
    pointOnFeature(bareGC).geometry.coordinates,
    [5, 5],
    "bare GeometryCollection returns interior center [5, 5]"
  );

  // Feature(GeometryCollection)
  t.deepEqual(
    pointOnFeature(feature(bareGC)).geometry.coordinates,
    [5, 5],
    "Feature(GeometryCollection) returns interior center [5, 5]"
  );

  // Depth-5 nested GeometryCollection
  let nested: AllGeoJSON = sqGeom;
  for (let d = 0; d < 5; d++) {
    nested = { type: "GeometryCollection", geometries: [nested] };
  }
  t.deepEqual(
    pointOnFeature(nested).geometry.coordinates,
    [5, 5],
    "depth-5 nested GeometryCollection returns interior center [5, 5]"
  );

  // Feature.bbox preserved onto AM Polygon inside GeometryCollection
  const amGCFeature = feature(
    {
      type: "GeometryCollection",
      geometries: [
        {
          type: "Polygon",
          coordinates: [
            [
              [170, 0],
              [-170, 0],
              [-170, 10],
              [170, 10],
              [170, 0],
            ],
          ],
        },
      ],
    },
    {},
    { bbox: [170, 0, -170, 10] }
  );
  t.deepEqual(
    pointOnFeature(amGCFeature).geometry.coordinates,
    [180, 5],
    "AM Feature.bbox preserved through GeometryCollection"
  );

  // Shared DAG GeometryCollection (non-cyclic)
  const dagGC: AllGeoJSON = {
    type: "GeometryCollection",
    geometries: [bareGC, bareGC],
  };
  t.deepEqual(
    pointOnFeature(dagGC).geometry.coordinates,
    [5, 5],
    "DAG GeometryCollection is accepted"
  );

  // Cyclic GeometryCollection throws clean Error
  const cyclicGC: { type: "GeometryCollection"; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [],
  };
  cyclicGC.geometries.push(cyclicGC);
  t.throws(
    () => pointOnFeature(cyclicGC as unknown as AllGeoJSON),
    /Circular reference/i,
    "cyclic GeometryCollection throws clean Error"
  );

  // GC([null]) throws clean Error (not TypeError)
  try {
    pointOnFeature({
      type: "GeometryCollection",
      geometries: [null],
    } as unknown as AllGeoJSON);
    t.fail("GC([null]) should throw");
  } catch (err) {
    t.ok(
      err instanceof Error && !(err instanceof TypeError),
      "GC([null]) throws clean Error, not TypeError"
    );
  }

  // GC([null, Square]) skips null geometry
  const gcWithNull = {
    type: "GeometryCollection",
    geometries: [null, sqGeom],
  } as unknown as AllGeoJSON;
  t.deepEqual(
    pointOnFeature(gcWithNull).geometry.coordinates,
    [5, 5],
    "GC([null, Square]) skips null and returns [5, 5]"
  );

  t.end();
});

test("turf-point-on-feature -- POF-5 validation, immutability & scalability", (t) => {
  // Empty containers (with and without bbox) throw clean empty-geometry Error
  const emptyInputs: Array<[string, unknown]> = [
    [
      "empty FC with bbox",
      { type: "FeatureCollection", bbox: [0, 0, 10, 10], features: [] },
    ],
    ["empty FC", featureCollection([])],
    ["empty Polygon", { type: "Polygon", coordinates: [] }],
    [
      "empty Polygon with bbox",
      { type: "Polygon", bbox: [0, 0, 10, 10], coordinates: [] },
    ],
    ["empty LineString", { type: "LineString", coordinates: [] }],
    ["empty MultiPoint", { type: "MultiPoint", coordinates: [] }],
    ["empty Point", { type: "Point", coordinates: [] }],
    ["empty GC", { type: "GeometryCollection", geometries: [] }],
  ];
  for (const [label, inp] of emptyInputs) {
    try {
      pointOnFeature(inp as AllGeoJSON);
      t.fail(`${label} should throw`);
    } catch (err) {
      t.ok(
        err instanceof Error &&
          !(err instanceof TypeError) &&
          !err.message.includes("geojson is required"),
        `${label} throws clean empty-geometry Error`
      );
    }
  }

  // Non-finite, sparse, short, and malformed inputs
  const sparsePos: number[] = [];
  sparsePos[1] = 5;
  const sparseLine: number[][] = [];
  sparseLine[1] = [0, 0];
  const badInputs: Array<[string, unknown]> = [
    ["null", null],
    ["undefined", undefined],
    ["number", 42],
    [
      "Infinity coord",
      featureCollection([point([0, 0]), point([Infinity, 0])]),
    ],
    ["NaN coord", { type: "Point", coordinates: [NaN, 0] }],
    ["NaN Z coord", { type: "Point", coordinates: [0, 0, NaN] }],
    ["short position", { type: "Point", coordinates: [1] }],
    ["string coord", { type: "Point", coordinates: ["0", 0] }],
    ["sparse position", { type: "Point", coordinates: sparsePos }],
    ["sparse LineString", { type: "LineString", coordinates: sparseLine }],
    ["FC([null])", { type: "FeatureCollection", features: [null] }],
  ];
  for (const [label, inp] of badInputs) {
    try {
      pointOnFeature(inp as AllGeoJSON);
      t.fail(`${label} should throw`);
    } catch (err) {
      t.ok(
        err instanceof Error && !(err instanceof TypeError),
        `${label} throws clean Error (not TypeError)`
      );
    }
  }

  // Deep-frozen inputs & zero coordinate aliasing
  const deepFreeze = <T>(obj: T): T => {
    if (obj && typeof obj === "object") {
      Object.freeze(obj);
      for (const k of Object.keys(obj as Record<string, unknown>)) {
        deepFreeze((obj as Record<string, unknown>)[k]);
      }
    }
    return obj;
  };
  const frozenMP = deepFreeze(
    multiPoint([
      [0, 0],
      [10, 0],
    ])
  );
  const resMP = pointOnFeature(frozenMP);
  t.false(
    frozenMP.geometry.coordinates.some((c) => c === resMP.geometry.coordinates),
    "MultiPoint output does not alias input coordinates"
  );
  resMP.geometry.coordinates[0] = 999;
  t.equal(frozenMP.geometry.coordinates[0][0], 0, "input remains untouched");

  const frozenPoly = deepFreeze(
    polygon([
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ])
  );
  const resPoly = pointOnFeature(frozenPoly);
  t.deepEqual(resPoly.geometry.coordinates, [5, 5]);
  t.false(
    frozenPoly.geometry.coordinates[0].some(
      (c) => c === resPoly.geometry.coordinates
    ),
    "Polygon output does not alias input coordinates"
  );

  // 100,000-vertex scalability (O(N), no stack overflow)
  const manyCoords: number[][] = [];
  for (let i = 0; i < 100000; i++) {
    const angle = (i / 100000) * 2 * Math.PI;
    manyCoords.push([Math.cos(angle) * 10, Math.sin(angle) * 10]);
  }
  const bigLine = lineString(manyCoords);
  const resBig = pointOnFeature(bigLine);
  t.ok(
    Number.isFinite(resBig.geometry.coordinates[0]) &&
      Number.isFinite(resBig.geometry.coordinates[1]),
    "handles 100,000-vertex LineString vertex fallback without stack overflow"
  );

  t.end();
});

test("turf-point-on-feature -- POF-3 antimeridian LineString & MultiLineString", (t) => {
  // Standalone horizontal AM LineString
  const amHoriz = lineString(
    [
      [170, 5],
      [-170, 5],
    ],
    {},
    { bbox: [170, 5, -170, 5] }
  );
  t.deepEqual(
    pointOnFeature(amHoriz).geometry.coordinates,
    [180, 5],
    "standalone horizontal AM LineString returns [180, 5]"
  );

  // Bare AM LineString geometry with Geometry.bbox
  const amLineGeom: AllGeoJSON = {
    type: "LineString",
    bbox: [170, 5, -170, 5],
    coordinates: [
      [170, 5],
      [-170, 5],
    ],
  };
  t.deepEqual(
    pointOnFeature(amLineGeom).geometry.coordinates,
    [180, 5],
    "bare AM LineString with Geometry.bbox returns [180, 5]"
  );

  // Standalone diagonal AM LineString (symmetric & asymmetric)
  const amDiag = lineString(
    [
      [170, 0],
      [-170, 10],
    ],
    {},
    { bbox: [170, 0, -170, 10] }
  );
  t.deepEqual(
    pointOnFeature(amDiag).geometry.coordinates,
    [180, 5],
    "standalone diagonal AM LineString returns [180, 5]"
  );

  const amDiagAsym = lineString(
    [
      [170, 0],
      [-160, 10],
    ],
    {},
    { bbox: [170, 0, -160, 10] }
  );
  t.deepEqual(
    pointOnFeature(amDiagAsym).geometry.coordinates,
    [-175, 5],
    "asymmetric diagonal AM LineString returns [-175, 5]"
  );

  // 6-element 3D AM bbox on LineString
  const amLine3d = lineString(
    [
      [170, 5, 100],
      [-170, 5, 200],
    ],
    {},
    { bbox: [170, 5, 100, -170, 5, 200] }
  );
  t.deepEqual(
    pointOnFeature(amLine3d).geometry.coordinates,
    [180, 5],
    "6-element 3D AM bbox LineString returns [180, 5]"
  );

  // +-180 seam-crossing AM LineStrings (vertical seam, split seam, and 1-vertex -180)
  const amVerticalSeam = lineString(
    [
      [180, 0],
      [-180, 10],
    ],
    {},
    { bbox: [170, 0, -170, 10] }
  );
  t.deepEqual(
    pointOnFeature(amVerticalSeam).geometry.coordinates,
    [180, 5],
    "+-180 vertical seam AM LineString returns [180, 5]"
  );

  const amSplitSeam = lineString(
    [
      [170, 5],
      [180, 5],
      [-180, 5],
      [-170, 5],
    ],
    {},
    { bbox: [170, 5, -170, 5] }
  );
  t.deepEqual(
    pointOnFeature(amSplitSeam).geometry.coordinates,
    [180, 5],
    "+-180 split seam AM LineString returns [180, 5]"
  );

  const amOneVertNeg180: AllGeoJSON = {
    type: "Feature",
    properties: {},
    bbox: [170, 5, -170, 5],
    geometry: { type: "LineString", coordinates: [[-180, 5]] },
  };
  t.deepEqual(
    pointOnFeature(amOneVertNeg180).geometry.coordinates,
    [-180, 5],
    "1-vertex -180 AM LineString returns exact vertex [-180, 5]"
  );

  // Mixed FC: normal Polygon + AM LineString (must NOT return off-surface [0, 5])
  const normalPoly = polygon([
    [
      [20, 0],
      [30, 0],
      [30, 10],
      [20, 10],
      [20, 0],
    ],
  ]);
  const resMixedLine = pointOnFeature(featureCollection([normalPoly, amHoriz]));
  const [mLx, mLy] = resMixedLine.geometry.coordinates;
  t.notDeepEqual(
    [mLx, mLy],
    [0, 5],
    "mixed FC (normalPoly + amLine) does not return off-surface [0, 5]"
  );
  const onAmHoriz =
    mLy === 5 && ((mLx >= 170 && mLx <= 180) || (mLx >= -180 && mLx <= -170));
  t.ok(
    booleanPointInPolygon(resMixedLine, normalPoly) || onAmHoriz,
    "mixed FC (normalPoly + amLine) returns point strictly on normalPoly or amLine"
  );

  // Mixed FC: AM MultiLineString + Point([0,0]) + Point([0,10]) (must NOT return [0, 5])
  const amMulti = multiLineString(
    [
      [
        [170, 5],
        [-170, 5],
      ],
    ],
    {},
    { bbox: [170, 5, -170, 5] }
  );
  const resMixedMulti = pointOnFeature(
    featureCollection([amMulti, point([0, 0]), point([0, 10])])
  );
  const [mMx, mMy] = resMixedMulti.geometry.coordinates;
  t.notDeepEqual(
    [mMx, mMy],
    [0, 5],
    "mixed FC (amMultiLineString + points) does not return off-surface [0, 5]"
  );
  t.ok(
    (mMx === 0 && (mMy === 0 || mMy === 10)) ||
      (mMy === 5 &&
        ((mMx >= 170 && mMx <= 180) || (mMx >= -180 && mMx <= -170))),
    "mixed FC (amMultiLineString + points) returns point strictly on surface"
  );

  // Parallel micro-gap AM MultiLineString rejects off-line center [180, 5e-8]
  const amMicroGap = multiLineString(
    [
      [
        [170, 0],
        [-170, 0],
      ],
      [
        [170, 1e-7],
        [-170, 1e-7],
      ],
    ],
    {},
    { bbox: [170, 0, -170, 1e-7] }
  );
  const [mgX, mgY] = pointOnFeature(amMicroGap).geometry.coordinates;
  t.ok(
    (mgY === 0 || mgY === 1e-7) &&
      ((mgX >= 170 && mgX <= 180) || (mgX >= -180 && mgX <= -170)),
    "parallel micro-gap AM MultiLineString rejects off-line center"
  );

  // Feature(GeometryCollection([amLine])) preserves Feature.bbox
  const amGCLine = feature(
    {
      type: "GeometryCollection",
      geometries: [
        {
          type: "LineString",
          coordinates: [
            [170, 5],
            [-170, 5],
          ],
        },
      ],
    },
    {},
    { bbox: [170, 5, -170, 5] }
  );
  t.deepEqual(
    pointOnFeature(amGCLine).geometry.coordinates,
    [180, 5],
    "Feature(GeometryCollection([amLine])) returns [180, 5]"
  );

  // FC.bbox-inherited AM LineString
  const fcAmLine: AllGeoJSON = {
    type: "FeatureCollection",
    bbox: [170, 5, -170, 5],
    features: [
      lineString([
        [170, 5],
        [-170, 5],
      ]),
    ],
  };
  t.deepEqual(
    pointOnFeature(fcAmLine).geometry.coordinates,
    [180, 5],
    "FC.bbox-inherited AM LineString returns [180, 5]"
  );

  // Standalone Feature with AM Feature.bbox explicitly overridden by normal Geometry.bbox
  const overriddenPolyFeat: AllGeoJSON = {
    type: "Feature",
    properties: {},
    bbox: [170, 0, -170, 10],
    geometry: {
      type: "Polygon",
      bbox: [-170, 0, 170, 10],
      coordinates: [
        [
          [-170, 0],
          [170, 0],
          [170, 10],
          [-170, 10],
          [-170, 0],
        ],
      ],
    },
  };
  t.deepEqual(
    pointOnFeature(overriddenPolyFeat).geometry.coordinates,
    [0, 5],
    "normal Geometry.bbox overrides AM Feature.bbox on Polygon"
  );

  const overriddenLineFeat: AllGeoJSON = {
    type: "Feature",
    properties: {},
    bbox: [170, 5, -170, 5],
    geometry: {
      type: "LineString",
      bbox: [-170, 5, 170, 5],
      coordinates: [
        [-170, 5],
        [170, 5],
      ],
    },
  };
  t.deepEqual(
    pointOnFeature(overriddenLineFeat).geometry.coordinates,
    [0, 5],
    "normal Geometry.bbox overrides AM Feature.bbox on LineString"
  );

  t.end();
});
