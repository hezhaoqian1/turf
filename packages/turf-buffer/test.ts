import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { truncate } from "@turf/truncate";
import { featureEach } from "@turf/meta";
import {
  featureCollection,
  point,
  polygon,
  geometryCollection,
} from "@turf/helpers";
import { buffer } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

var fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename),
  };
});
// fixtures = fixtures.filter(({name}) => name === 'feature-collection-points');

test("turf-buffer", (t) => {
  fixtures.forEach((fixture) => {
    const filename = fixture.filename;
    const name = fixture.name;
    const geojson = fixture.geojson;
    const properties = geojson.properties || {};
    const radius = properties.radius || 50;
    const units = properties.units || "miles";
    const steps = properties.steps;

    const buffered = truncate(
      buffer(geojson, radius, { units: units, steps: steps })
    );

    // Add Results to FeatureCollection
    const results = featureCollection([]);
    featureEach(buffered, (feature) =>
      results.features.push(colorize(feature, "#F00"))
    );
    featureEach(geojson, (feature) =>
      results.features.push(colorize(feature, "#00F"))
    );

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEqual(results, loadJsonFileSync(directories.out + filename), name);
  });
  t.end();
});

// https://github.com/Turfjs/turf/pull/736
test("turf-buffer - Support Negative Buffer", (t) => {
  const poly = polygon([
    [
      [11, 0],
      [22, 4],
      [31, 0],
      [31, 11],
      [21, 15],
      [11, 11],
      [11, 0],
    ],
  ]);

  t.assert(buffer(poly, -50), "allow negative buffer param");
  t.end();
});

test("turf-buffer - Support Geometry Objects", (t) => {
  const pt = point([61, 5]);
  const poly = polygon([
    [
      [11, 0],
      [22, 4],
      [31, 0],
      [31, 11],
      [21, 15],
      [11, 11],
      [11, 0],
    ],
  ]);
  const gc = geometryCollection([pt.geometry, poly.geometry]);

  t.assert(buffer(gc, 10), "support Geometry Collection");
  t.assert(buffer(pt.geometry, 10), "support Point Geometry");
  t.assert(buffer(poly.geometry, 10), "support Polygon Geometry");
  t.end();
});

test("turf-buffer - Prevent Input Mutation", (t) => {
  const pt = point([61, 5]);
  const poly = polygon([
    [
      [11, 0],
      [22, 4],
      [31, 0],
      [31, 11],
      [21, 15],
      [11, 11],
      [11, 0],
    ],
  ]);
  const collection = featureCollection([pt, poly]);

  const beforePt = JSON.parse(JSON.stringify(pt));
  const beforePoly = JSON.parse(JSON.stringify(poly));
  const beforeCollection = JSON.parse(JSON.stringify(collection));

  buffer(pt, 10);
  buffer(poly, 10);
  buffer(collection, 10);

  t.deepEqual(pt, beforePt, "pt should not mutate");
  t.deepEqual(poly, beforePoly, "poly should not mutate");
  t.deepEqual(collection, beforeCollection, "collection should not mutate");
  t.end();
});

// https://github.com/Turfjs/turf/issues/745
// https://github.com/Turfjs/turf/pull/736#issuecomment-301937747
test("turf-buffer - morphological closing", (t) => {
  const poly = polygon([
    [
      [11, 0],
      [22, 4],
      [31, 0],
      [31, 11],
      [21, 15],
      [11, 11],
      [11, 0],
    ],
  ]);

  t.equal(
    buffer(poly, -500, { units: "miles" }),
    undefined,
    "empty geometry should be undefined"
  );
  t.deepEqual(
    buffer(featureCollection([poly]), -500, { units: "miles" }),
    featureCollection([]),
    "empty geometries should be an empty FeatureCollection"
  );
  t.end();
});

test("turf-buffer - undefined return", (t) => {
  const poly: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [-101.87842323574378, 52.250446362382775],
          [-101.87842323574378, 49.56446202085259],
          [-98.29404114999511, 49.56446202085259],
          [-98.29404114999511, 52.250446362382775],
          [-101.87842323574378, 52.250446362382775],
        ],
      ],
    },
  };

  t.equal(
    buffer(poly, -100000000),
    undefined,
    "empty geometry should be undefined if the resulting geometry is invalid"
  );
  t.end();
});

function colorize(feature, color) {
  color = color || "#F00";
  if (feature.properties) {
    feature.properties.stroke = color;
    feature.properties.fill = color;
    feature.properties["marker-color"] = color;
    feature.properties["fill-opacity"] = 0.3;
  }
  return feature;
}

test("turf-buffer -- entry validation for null, empty, and non-finite params", (t) => {
  const pt = point([0, 0]);
  const expectedPtBuffer = buffer(pt, 10);
  t.assert(expectedPtBuffer, "baseline point buffer succeeds");
  const validPoly = polygon([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ]);

  // 1. Feature(null), null collection members, and empty geometries return cleanly
  const nullFeat: GeoJSON.Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  t.equal(
    buffer(nullFeat as unknown as GeoJSON.Feature, 10),
    undefined,
    "Feature(null) returns undefined without crashing"
  );

  const fcWithNull = featureCollection([
    nullFeat as unknown as GeoJSON.Feature,
    pt,
  ]);
  const bufferedFc = buffer(fcWithNull, 10);
  t.equal(
    bufferedFc?.features.length,
    1,
    "FeatureCollection containing Feature(null) buffers valid sibling cleanly"
  );
  t.deepEqual(
    bufferedFc?.features[0],
    expectedPtBuffer,
    "FeatureCollection containing Feature(null) preserves valid sibling output"
  );

  const fcWithNullMember = featureCollection([
    null as unknown as GeoJSON.Feature,
    pt,
  ]);
  const bufferedFcNullMember = buffer(fcWithNullMember, 10);
  t.equal(
    bufferedFcNullMember?.features.length,
    1,
    "FeatureCollection containing null feature skips null member"
  );
  t.deepEqual(
    bufferedFcNullMember?.features[0],
    expectedPtBuffer,
    "FeatureCollection containing null feature preserves valid sibling output"
  );

  t.deepEqual(
    buffer(featureCollection([nullFeat as unknown as GeoJSON.Feature]), 10),
    featureCollection([]),
    "FeatureCollection of only Feature(null) returns empty FeatureCollection"
  );

  const gcWithNull = geometryCollection([
    null as unknown as GeoJSON.Geometry,
    pt.geometry,
  ]);
  const bufferedGc = buffer(gcWithNull, 10);
  t.equal(
    bufferedGc?.features.length,
    1,
    "GeometryCollection containing null geometry buffers valid sibling cleanly"
  );
  t.deepEqual(
    bufferedGc?.features[0],
    expectedPtBuffer,
    "GeometryCollection containing null geometry preserves valid sibling output"
  );
  t.deepEqual(
    buffer(geometryCollection([null as unknown as GeoJSON.Geometry]), 10),
    featureCollection([]),
    "GeometryCollection of only null returns empty FeatureCollection"
  );
  t.deepEqual(
    buffer(geometryCollection([]), 10),
    featureCollection([]),
    "empty GeometryCollection returns empty FeatureCollection"
  );

  const bareGcWithNull: GeoJSON.GeometryCollection = {
    type: "GeometryCollection",
    geometries: [
      null as unknown as GeoJSON.Geometry,
      { type: "Polygon", coordinates: [] },
      pt.geometry,
    ],
  };
  const bufferedBareGc = buffer(bareGcWithNull, 10);
  t.equal(
    bufferedBareGc?.features.length,
    1,
    "bare GeometryCollection with null and empty geometry buffers valid sibling"
  );
  t.deepEqual(
    bufferedBareGc?.features[0],
    expectedPtBuffer,
    "bare GeometryCollection preserves valid sibling output"
  );
  const bareGcAllEmpty: GeoJSON.GeometryCollection = {
    type: "GeometryCollection",
    geometries: [
      null as unknown as GeoJSON.Geometry,
      { type: "Polygon", coordinates: [[]] },
    ],
  };
  t.deepEqual(
    buffer(bareGcAllEmpty, 10),
    featureCollection([]),
    "bare GeometryCollection with only null/empty returns empty FeatureCollection"
  );

  const emptyPt: GeoJSON.Point = { type: "Point", coordinates: [] };
  const emptyMpPt: GeoJSON.MultiPoint = { type: "MultiPoint", coordinates: [] };
  const emptyLine: GeoJSON.LineString = { type: "LineString", coordinates: [] };
  const emptyMls: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [],
  };
  const emptyPoly: GeoJSON.Polygon = { type: "Polygon", coordinates: [] };
  const emptyRingPoly: GeoJSON.Polygon = { type: "Polygon", coordinates: [[]] };
  const emptyMp: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [],
  };

  t.equal(buffer(emptyPt, 10), undefined, "empty Point returns undefined");
  t.equal(
    buffer(emptyMpPt, 10),
    undefined,
    "empty MultiPoint returns undefined"
  );
  t.equal(
    buffer(emptyLine, 10),
    undefined,
    "empty LineString returns undefined"
  );
  t.equal(
    buffer(emptyMls, 10),
    undefined,
    "empty MultiLineString returns undefined"
  );
  t.equal(buffer(emptyPoly, 10), undefined, "empty Polygon returns undefined");
  t.equal(
    buffer(emptyRingPoly, 10),
    undefined,
    "Polygon with empty ring returns undefined"
  );
  t.equal(
    buffer(emptyMp, 10),
    undefined,
    "empty MultiPolygon returns undefined"
  );

  // 2. Empty hole ring, empty multi member, and non-finite/short vertices
  const polyWithEmptyHole: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
        [0, 0],
      ],
      [],
    ],
  };
  t.equal(
    buffer(polyWithEmptyHole, 10),
    undefined,
    "Polygon with empty hole ring returns undefined without crashing"
  );

  const mpWithEmptyMember: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ],
      ],
      [],
    ],
  };
  t.equal(
    buffer(mpWithEmptyMember, 10),
    undefined,
    "MultiPolygon with empty member returns undefined without crashing"
  );

  const polyWithNanVertex: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [Number.NaN, 1],
        [0, 1],
        [0, 0],
      ],
    ],
  };
  t.equal(
    buffer(polyWithNanVertex, 10),
    undefined,
    "Polygon with NaN vertex returns undefined"
  );

  const lineWithNanVertex: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [0, 0],
      [1, Number.NaN],
    ],
  };
  t.equal(
    buffer(lineWithNanVertex, 10),
    undefined,
    "LineString with NaN vertex returns undefined"
  );

  const shortPt: GeoJSON.Point = { type: "Point", coordinates: [1] };
  t.equal(
    buffer(shortPt, 10),
    undefined,
    "Point with <2 coordinates returns undefined"
  );

  const infPt: GeoJSON.Point = {
    type: "Point",
    coordinates: [0, Number.POSITIVE_INFINITY],
  };
  t.equal(
    buffer(infPt, 10),
    undefined,
    "Point with Infinity coordinate returns undefined"
  );

  // 3. Explicit steps: undefined and radius=0 preserve compatibility
  t.deepEqual(
    buffer(pt, 10, { steps: undefined }),
    buffer(pt, 10),
    "explicit { steps: undefined } falls back to default steps=8"
  );
  t.assert(buffer(validPoly, 0), "radius=0 remains allowed for polygons");
  t.equal(buffer(pt, 0), undefined, "radius=0 on point returns undefined");

  // 4. options validation (null, primitive, array)
  t.throws(
    () => buffer(pt, 10, null as unknown as Parameters<typeof buffer>[2]),
    /options must be an object/i,
    "options=null throws options validation error"
  );
  t.throws(
    () => buffer(pt, 10, "miles" as unknown as Parameters<typeof buffer>[2]),
    /options must be an object/i,
    "non-object options throws options validation error"
  );
  t.throws(
    () => buffer(pt, 10, [] as unknown as Parameters<typeof buffer>[2]),
    /options must be an object/i,
    "array options throws options validation error"
  );

  // 5. Non-finite radius and invalid steps throw clean domain errors
  const radiusErr = /radius must be a finite number/;
  const stepsErr = /steps must be a positive integer between 1 and 100000/;

  t.throws(
    () => buffer(pt, undefined),
    /radius is required/,
    "undefined radius throws radius is required"
  );
  t.throws(
    () => buffer(pt, Number.NaN),
    radiusErr,
    "NaN radius throws radius validation error"
  );
  t.throws(
    () => buffer(pt, Number.POSITIVE_INFINITY),
    radiusErr,
    "Infinity radius throws radius validation error"
  );
  t.throws(
    () => buffer(pt, Number.NEGATIVE_INFINITY),
    radiusErr,
    "-Infinity radius throws radius validation error"
  );
  t.throws(
    () => buffer(pt, "10" as unknown as number),
    radiusErr,
    "non-number radius throws radius validation error"
  );
  t.throws(
    () => buffer(pt, 10, { steps: 0 }),
    stepsErr,
    "steps=0 throws steps validation error (does not fall back to 8)"
  );
  t.throws(
    () => buffer(pt, 10, { steps: -1 }),
    stepsErr,
    "negative steps throws steps validation error"
  );
  t.throws(
    () => buffer(pt, 10, { steps: Number.NaN }),
    stepsErr,
    "steps=NaN throws steps validation error"
  );
  t.throws(
    () => buffer(pt, 10, { steps: Number.POSITIVE_INFINITY }),
    stepsErr,
    "steps=Infinity throws steps validation error"
  );
  t.throws(
    () => buffer(pt, 10, { steps: Number.NEGATIVE_INFINITY }),
    stepsErr,
    "steps=-Infinity throws steps validation error"
  );
  t.throws(
    () => buffer(pt, 10, { steps: "8" as unknown as number }),
    stepsErr,
    "non-number steps throws steps validation error"
  );
  t.throws(
    () => buffer(pt, 10, { steps: 0.5 }),
    stepsErr,
    "fractional steps=0.5 throws steps validation error"
  );
  t.throws(
    () => buffer(pt, 10, { steps: 1.5 }),
    stepsErr,
    "fractional steps=1.5 throws steps validation error"
  );
  t.throws(
    () => buffer(pt, 10, { steps: 1e-9 }),
    stepsErr,
    "tiny fractional steps=1e-9 throws steps validation error"
  );
  t.throws(
    () => buffer(pt, 10, { steps: 100001 }),
    stepsErr,
    "steps=100001 above cap throws steps validation error"
  );
  t.throws(
    () => buffer(pt, 10, { steps: 1e9 }),
    stepsErr,
    "steps=1e9 above cap throws steps validation error instantaneously"
  );
  t.throws(
    () => buffer(pt, 10, { steps: 1e308 }),
    stepsErr,
    "steps=1e308 above cap throws steps validation error instantaneously"
  );
  t.assert(buffer(pt, 10, { steps: 1 }), "steps=1 minimum integer stays valid");

  // 6. Huge finite radius causing proj.invert NaN or JSTS overflow returns undefined
  t.equal(
    buffer(pt, 1e200),
    undefined,
    "huge radius causing proj.invert NaN returns undefined instead of [NaN, NaN]"
  );
  t.equal(
    buffer(pt, 1e308),
    undefined,
    "huge radius overflowing meter distance returns undefined without crashing"
  );
  t.equal(
    buffer(pt, -1e308),
    undefined,
    "huge negative radius overflowing meter distance returns undefined"
  );
  t.equal(
    buffer(point([1e308, 0]), 10),
    undefined,
    "coordinate overflowing center projection returns undefined"
  );

  const lineGeom: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [0, 0],
      [1, 1],
    ],
  };
  const multiLineGeom: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [
      [
        [0, 0],
        [1, 1],
      ],
      [
        [2, 2],
        [3, 3],
      ],
    ],
  };
  const multiPolyGeom: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ],
      ],
    ],
  };
  const hugeRadiusGeoms: Array<[string, GeoJSON.GeoJSON]> = [
    ["Polygon", validPoly],
    ["LineString", lineGeom],
    ["MultiLineString", multiLineGeom],
    ["MultiPolygon", multiPolyGeom],
  ];
  const hugeRadii: Array<
    [string, number, { units?: "kilometers" | "meters" | "miles" } | undefined]
  > = [
    ["1e305 km", 1e305, undefined],
    ["1e301 km", 1e301, undefined],
    ["1e308 m", 1e308, { units: "meters" }],
    ["1e305 miles", 1e305, { units: "miles" }],
  ];
  for (const [geomName, geom] of hugeRadiusGeoms) {
    for (const [radiusLabel, radiusVal, opts] of hugeRadii) {
      t.equal(
        buffer(geom, radiusVal, opts),
        undefined,
        `${geomName} with ${radiusLabel} returns undefined without crashing JSTS`
      );
    }
  }

  // 7. Sparse coordinate arrays (holes) return undefined cleanly
  const sparseMultiPointCoords: GeoJSON.Position[] = new Array(2);
  sparseMultiPointCoords[1] = [0, 0];
  const sparseMultiPoint: GeoJSON.MultiPoint = {
    type: "MultiPoint",
    coordinates: sparseMultiPointCoords,
  };
  t.equal(
    buffer(sparseMultiPoint, 10),
    undefined,
    "MultiPoint with sparse hole [, [0, 0]] returns undefined"
  );
  const allHoleMultiPoint: GeoJSON.MultiPoint = {
    type: "MultiPoint",
    coordinates: new Array(2),
  };
  t.equal(
    buffer(allHoleMultiPoint, 10),
    undefined,
    "MultiPoint with new Array(2) returns undefined"
  );
  const allHolePoint: GeoJSON.Point = {
    type: "Point",
    coordinates: new Array(2),
  };
  t.equal(
    buffer(allHolePoint, 10),
    undefined,
    "Point with new Array(2) returns undefined"
  );

  t.end();
});

test("turf-buffer -- huge buffer distance cap prevents JSTS absorption/overflow crashes", (t) => {
  const makeLineFeature = (
    coordinates: GeoJSON.Position[]
  ): GeoJSON.Feature<GeoJSON.LineString> => ({
    type: "Feature",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates,
    },
  });

  const squareLine = makeLineFeature([
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ]);
  const diamondLine = makeLineFeature([
    [0, 0],
    [1, 1],
    [2, 0],
    [1, -1],
  ]);
  const microDiamondLine = makeLineFeature([
    [0, 0],
    [1e-6, 1e-6],
    [2e-6, 0],
    [1e-6, -1e-6],
  ]);

  // Former unit-mismatch escape band ([1.34e154, 8.54e160] m)
  t.equal(
    buffer(squareLine, 3e152),
    undefined,
    "LineString with 3e152 km returns undefined without JSTS getEdge crash"
  );
  t.equal(
    buffer(diamondLine, 2e152),
    undefined,
    "diamond LineString with 2e152 km returns undefined without JSTS getEdge crash"
  );

  // IEEE-754 coordinate absorption band
  t.equal(
    buffer(diamondLine, 4.5e23, { units: "meters", steps: 2 }),
    undefined,
    "diamond LineString with 4.5e23 m (steps=2) returns undefined without JSTS crash"
  );
  t.equal(
    buffer(diamondLine, 1e58, { units: "meters", steps: 2 }),
    undefined,
    "diamond LineString with 1e58 m (steps=2) returns undefined without JSTS crash"
  );
  t.equal(
    buffer(microDiamondLine, 4.5e17, { units: "meters", steps: 2 }),
    undefined,
    "micro LineString with 4.5e17 m (steps=2) returns undefined without JSTS crash"
  );

  // Distance cap boundary and valid large geographic distance
  t.equal(
    buffer(diamondLine, 1e12 + 1, { units: "meters" }),
    undefined,
    "distance just above 1e12 m cap returns undefined"
  );
  t.equal(
    buffer(diamondLine, -(1e12 + 1), { units: "meters" }),
    undefined,
    "negative distance beyond -1e12 m cap returns undefined"
  );
  const validLarge = buffer(point([0, 0]), 10000);
  t.assert(
    validLarge,
    "valid large geographic distance below quarter-circumference (10000 km) still buffers"
  );
  if (validLarge && validLarge.geometry.type === "Polygon") {
    const ring = validLarge.geometry.coordinates[0];
    let signedArea = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      signedArea += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    }
    t.true(
      signedArea > 0,
      `10000 km point buffer keeps positive CCW winding (signedArea=${signedArea / 2})`
    );
  }
  t.equal(
    buffer(point([0, 0]), 19000),
    undefined,
    "19000 km (> pi * R / 2) returns undefined instead of antipodal complement"
  );
  t.equal(
    buffer(point([0, 0]), 25000),
    undefined,
    "25000 km (> pi * R) returns undefined instead of antipodal fold-over"
  );
  t.equal(
    buffer(point([0, 0]), 40030.22888407185),
    undefined,
    "2 * pi * R (~40030.228 km) returns undefined instead of collapsing to [0, 0]"
  );
  t.equal(
    buffer(point([0, 0]), 1e8),
    undefined,
    "1e8 km returns undefined instead of periodic fold-over"
  );

  t.end();
});

test("turf-buffer -- hemispherical/AEQD domain guard, GC properties, ring validation, and empty units", (t) => {
  const pt = point([0, 0]);
  const pt90 = point([90, 0]);
  const quarterCircumferenceKm = (Math.PI * 6371008.8) / 2000;
  const halfCircumferenceKm = (Math.PI * 6371008.8) / 1000;

  const ringSignedArea = (ring: GeoJSON.Position[]) => {
    const [x0, y0] = ring[0];
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      sum +=
        (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
        (ring[i + 1][0] - x0) * (ring[i][1] - y0);
    }
    return sum / 2;
  };

  // 1. Just below pi * R / 2 (~10,007.557 km) succeeds with positive CCW winding at any longitude
  for (const [label, p] of [
    ["[0, 0]", pt],
    ["[90, 0]", pt90],
  ] as const) {
    const nearHemi = buffer(p, 10007);
    t.assert(
      nearHemi && nearHemi.geometry.type === "Polygon",
      `${label} + 10007 km (~557 m shy of pi * R / 2) buffers cleanly`
    );
    if (nearHemi && nearHemi.geometry.type === "Polygon") {
      t.true(
        ringSignedArea(nearHemi.geometry.coordinates[0]) > 0,
        `${label} + 10007 km keeps positive CCW winding`
      );
    }
  }

  // 2. At or beyond pi * R / 2 returns undefined (prevents CW antipodal inversion at all longitudes)
  t.equal(
    buffer(pt, quarterCircumferenceKm),
    undefined,
    "exact pi * R / 2 (~10007.557 km) at [0, 0] returns undefined"
  );
  t.equal(
    buffer(pt90, quarterCircumferenceKm),
    undefined,
    "exact pi * R / 2 (~10007.557 km) at [90, 0] returns undefined"
  );
  t.equal(
    buffer(pt90, 10008),
    undefined,
    "[90, 0] + 10008 km returns undefined instead of CW antipodal ring"
  );
  t.equal(
    buffer(pt90, 19000),
    undefined,
    "[90, 0] + 19000 km returns undefined instead of CW antipodal complement around [-90, 0]"
  );
  t.equal(
    buffer(point([45, 30]), 18000),
    undefined,
    "[45, 30] + 18000 km returns undefined instead of CW antipodal complement"
  );
  t.equal(
    buffer(point([-90, -20]), 19000),
    undefined,
    "[-90, -20] + 19000 km returns undefined instead of CW antipodal complement"
  );
  t.equal(
    buffer(pt, 20015),
    undefined,
    "20015 km returns undefined instead of antimeridian-wrapping complement"
  );
  t.equal(
    buffer(pt, halfCircumferenceKm),
    undefined,
    "exact pi * R (~20015.114 km) returns undefined"
  );
  t.equal(
    buffer(pt, 25000),
    undefined,
    "25000 km returns undefined instead of inverted ring"
  );
  t.equal(
    buffer(pt, halfCircumferenceKm * 2),
    undefined,
    "2 * pi * R (~40030.228 km) returns undefined instead of [0, 0] collapse"
  );
  t.equal(
    buffer(pt, 1e8),
    undefined,
    "1e8 km returns undefined instead of periodic wrap"
  );
  t.deepEqual(
    buffer(featureCollection([pt, pt90]), 19000),
    featureCollection([]),
    "FeatureCollection exceeding pi * R / 2 returns empty FeatureCollection"
  );

  // 3. Wide geometries buffered by small radius (< pi * R / 2) remain valid (isWithinAzimuthalDisk stays < pi * R)
  const wideLine: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-120, 0],
      [120, 0],
    ],
  };
  const wideLineBuf = buffer(wideLine, 10);
  t.assert(
    wideLineBuf && wideLineBuf.geometry.type === "Polygon",
    "wide LineString [-120..120] + 10 km stays valid within AEQD open disk"
  );
  const wideMultiPt: GeoJSON.MultiPoint = {
    type: "MultiPoint",
    coordinates: [
      [0, 51],
      [151, -33],
    ],
  };
  const wideMultiPtBuf = buffer(wideMultiPt, 100);
  t.assert(
    wideMultiPtBuf && wideMultiPtBuf.geometry.type === "MultiPolygon",
    "wide MultiPoint [[0, 51], [151, -33]] + 100 km stays valid within AEQD open disk"
  );

  // 4. Large polygon + positive distance < pi * R / 2 that crosses pi * R or inverts CW -> undefined
  const widePolyCrossDisk = polygon([
    [
      [-160, -40],
      [160, -40],
      [160, 40],
      [-160, 40],
      [-160, -40],
    ],
  ]);
  t.equal(
    buffer(widePolyCrossDisk, 5000),
    undefined,
    "wide polygon + 5000 km crossing AEQD antipodal disk (< pi * R) returns undefined"
  );
  const hemiOverflowPoly = polygon([
    [
      [10, -40],
      [170, -40],
      [170, 40],
      [10, 40],
      [10, -40],
    ],
  ]);
  t.equal(
    buffer(hemiOverflowPoly, 5000),
    undefined,
    "large polygon [10..170, -40..40] + 5000 km inverting CW around antipode returns undefined"
  );
  const mixedFc = buffer(featureCollection([pt, hemiOverflowPoly]), 5000);
  t.equal(
    mixedFc?.features.length,
    1,
    "FeatureCollection keeps valid member and drops member whose buffer inverts CW"
  );

  // 5. Feature<GeometryCollection> preserves parent Feature.properties without mutating input
  const gcProps = { name: "zone-a", tier: 2 };
  const featGc = geometryCollection(
    [pt.geometry, point([1, 1]).geometry],
    gcProps
  );
  const featGcBuf = buffer(featGc, 10);
  t.equal(
    featGcBuf?.features.length,
    2,
    "Feature<GeometryCollection> buffers both child geometries"
  );
  t.deepEqual(
    featGcBuf?.features.map((f) => f.properties),
    [
      { name: "zone-a", tier: 2 },
      { name: "zone-a", tier: 2 },
    ],
    "Feature<GeometryCollection> preserves parent Feature.properties on every buffered output"
  );
  if (featGcBuf && featGcBuf.features.length === 2) {
    featGcBuf.features[0].properties.name = "mutated";
    t.equal(
      gcProps.name,
      "zone-a",
      "mutating buffered GC feature properties does not mutate input properties"
    );
    t.equal(
      featGcBuf.features[1].properties.name,
      "zone-a",
      "buffered GC sibling features do not share a single mutable properties object"
    );
  }
  const fcWithFeatGc = buffer(
    featureCollection([
      featGc as unknown as GeoJSON.Feature,
      point([2, 2], { name: "pt" }),
    ]),
    10
  );
  t.deepEqual(
    fcWithFeatGc?.features.map((f) => f.properties),
    [{ name: "zone-a", tier: 2 }, { name: "zone-a", tier: 2 }, { name: "pt" }],
    "FeatureCollection containing Feature<GeometryCollection> preserves properties"
  );
  const nestedFeatGc: GeoJSON.Feature<GeoJSON.GeometryCollection> = {
    type: "Feature",
    properties: { tag: "nested" },
    geometry: {
      type: "GeometryCollection",
      geometries: [
        {
          type: "GeometryCollection",
          geometries: [
            {
              type: "GeometryCollection",
              geometries: [pt.geometry],
            },
            point([3, 3]).geometry,
          ],
        },
        null as unknown as GeoJSON.Geometry,
      ],
    },
  };
  const nestedFeatGcBuf = buffer(
    nestedFeatGc,
    10
  ) as unknown as GeoJSON.FeatureCollection;
  t.deepEqual(
    nestedFeatGcBuf?.features.map((f) => f.properties),
    [{ tag: "nested" }, { tag: "nested" }],
    "nested Feature<GeometryCollection> preserves parent Feature.properties and skips null members"
  );
  const emptyFeatGc: GeoJSON.Feature<GeoJSON.GeometryCollection> = {
    type: "Feature",
    properties: { tag: "empty" },
    geometry: { type: "GeometryCollection", geometries: [] },
  };
  t.deepEqual(
    buffer(emptyFeatGc, 10) as unknown as GeoJSON.FeatureCollection,
    featureCollection([]),
    "empty Feature<GeometryCollection> returns empty FeatureCollection"
  );
  const nullPropsFeatGc: GeoJSON.Feature<GeoJSON.GeometryCollection> = {
    type: "Feature",
    properties: null,
    geometry: { type: "GeometryCollection", geometries: [pt.geometry] },
  };
  const nullPropsFeatGcBuf = buffer(
    nullPropsFeatGc,
    10
  ) as unknown as GeoJSON.FeatureCollection;
  t.deepEqual(
    nullPropsFeatGcBuf?.features.map((f) => f.properties),
    [{}],
    "Feature<GeometryCollection> with null properties defaults cleanly to empty properties"
  );

  // 6. Malformed Polygon/MultiPolygon rings and short LineStrings throw clean Turf Error (not JSTS IllegalArgumentException)
  const unclosedPoly: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
    ],
  };
  const unclosedHolePoly: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [2, 0],
        [2, 2],
        [0, 2],
        [0, 0],
      ],
      [
        [0.5, 0.5],
        [1.5, 0.5],
        [1.5, 1.5],
        [0.5, 1.5],
      ],
    ],
  };
  const unclosedMp: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [unclosedPoly.coordinates],
  };
  const shortRingPoly: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [0, 0],
      ],
    ],
  };
  const singlePtLine: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [[0, 0]],
  };
  const singlePtMultiLine: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [
      [
        [0, 0],
        [1, 1],
      ],
      [[2, 2]],
    ],
  };
  for (const [label, geom, pattern] of [
    [
      "unclosed Polygon",
      unclosedPoly,
      /First and last Position are not equivalent/,
    ],
    [
      "Polygon with unclosed hole",
      unclosedHolePoly,
      /First and last Position are not equivalent/,
    ],
    [
      "unclosed MultiPolygon",
      unclosedMp,
      /First and last Position are not equivalent/,
    ],
    ["3-position LinearRing", shortRingPoly, /4 or more Positions/],
    ["1-position LineString", singlePtLine, /two or more positions/],
    [
      "1-position MultiLineString member",
      singlePtMultiLine,
      /two or more positions/,
    ],
  ] as Array<[string, GeoJSON.GeoJSON, RegExp]>) {
    try {
      buffer(geom, 10);
      t.fail(`${label} should throw clean Turf Error`);
    } catch (err) {
      t.equal(
        (err as Error).name,
        "Error",
        `${label} throws standard Error instead of JSTS ${(err as Error).name}`
      );
      t.match(
        (err as Error).message,
        pattern,
        `${label} throws clear Turf validation message`
      );
    }
  }

  // 7. Empty string / invalid units throw domain Error (no silent fallback to kilometers)
  t.throws(
    () => buffer(pt, 10, { units: "" as unknown as "kilometers" }),
    /units is invalid/i,
    'options.units="" throws units is invalid instead of falling back to kilometers'
  );
  t.throws(
    () =>
      buffer(featureCollection([]), 10, {
        units: "" as unknown as "kilometers",
      }),
    /units is invalid/i,
    'options.units="" on empty FeatureCollection throws units is invalid'
  );
  const nullFeat: GeoJSON.Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  t.throws(
    () =>
      buffer(nullFeat as unknown as GeoJSON.Feature, 10, {
        units: "" as unknown as "kilometers",
      }),
    /units is invalid/i,
    'options.units="" on Feature(null) throws units is invalid'
  );
  t.throws(
    () => buffer(pt, 10, { units: "bogus" as unknown as "kilometers" }),
    /units is invalid/i,
    "unknown units string throws units is invalid"
  );
  t.throws(
    () => buffer(pt, 10, { units: null as unknown as "kilometers" }),
    /units is invalid/i,
    "options.units=null throws units is invalid"
  );
  t.deepEqual(
    buffer(pt, 10, { units: undefined }),
    buffer(pt, 10),
    "explicit { units: undefined } still defaults to kilometers"
  );

  t.end();
});

test("turf-buffer -- longitude-invariant hemisphere overflow rejection across antimeridian and poles", (t) => {
  const shiftRect = (lon0: number, halfW: number, halfH: number) =>
    polygon([
      [
        [lon0 - halfW, -halfH],
        [lon0 + halfW, -halfH],
        [lon0 + halfW, halfH],
        [lon0 - halfW, halfH],
        [lon0 - halfW, -halfH],
      ],
    ]);

  const allLongitudes = [
    -180, -135, -90, -45, 0, 10, 45, 60, 90, 135, 179, 180,
  ];

  // 1. sq60 (r=9500 km, steps=16 and 64) and sq20 (r=9500 km, steps=16) reject cleanly at EVERY longitude
  for (const lon0 of allLongitudes) {
    t.equal(
      buffer(shiftRect(lon0, 30, 30), 9500, {
        units: "kilometers",
        steps: 16,
      }),
      undefined,
      `sq60 at lon0=${lon0} + 9500 km (steps=16) returns undefined`
    );
    t.equal(
      buffer(shiftRect(lon0, 30, 30), 9500, {
        units: "kilometers",
        steps: 64,
      }),
      undefined,
      `sq60 at lon0=${lon0} + 9500 km (steps=64) returns undefined`
    );
    t.equal(
      buffer(shiftRect(lon0, 10, 10), 9500, {
        units: "kilometers",
        steps: 16,
      }),
      undefined,
      `sq20 at lon0=${lon0} + 9500 km (steps=16) returns undefined`
    );
  }

  // 2. rect120 (120x20 deg, r=8000 km, steps=16, incl. [0..120, -10..10] at lon0=60) rejects at EVERY longitude
  for (const lon0 of allLongitudes) {
    t.equal(
      buffer(shiftRect(lon0, 60, 10), 8000, {
        units: "kilometers",
        steps: 16,
      }),
      undefined,
      `rect120 at lon0=${lon0} + 8000 km (steps=16) returns undefined`
    );
  }

  // 3. hemiPoly (160x80 deg, r=5000 km) and coarse-steps tiny square (0.4x0.4 deg, r=10000 km, steps=1 & 8)
  for (const lon0 of [0, 10, 45, 60, 90, 135, 180]) {
    t.equal(
      buffer(shiftRect(lon0, 80, 40), 5000, { units: "kilometers", steps: 8 }),
      undefined,
      `hemiPoly 160x80 at lon0=${lon0} + 5000 km returns undefined`
    );
  }

  // FeatureCollection drops overflowing sq60_lon0_r9500 while preserving valid sibling point
  const mixedFc = buffer(
    featureCollection([point([0, 0]), shiftRect(0, 30, 30)]),
    9500,
    { units: "kilometers", steps: 16 }
  );
  t.equal(
    mixedFc?.features.length,
    1,
    "FeatureCollection keeps valid 9500 km point buffer and drops hemisphere-overflowing sq60"
  );

  // 4. Valid antimeridian, polar, wide LineString, and wide MultiPoint buffers MUST remain valid
  const amPtBuf = buffer(point([179.9, 0]), 500, {
    units: "kilometers",
    steps: 16,
  });
  t.assert(
    amPtBuf && amPtBuf.geometry.type === "Polygon",
    "antimeridian point [179.9, 0] + 500 km remains valid"
  );
  const northPoleBuf = buffer(point([0, 89]), 500, {
    units: "kilometers",
    steps: 16,
  });
  t.assert(
    northPoleBuf && northPoleBuf.geometry.type === "Polygon",
    "near-North-Pole point [0, 89] + 500 km remains valid"
  );
  const southPoleBuf = buffer(point([0, -89]), 500, {
    units: "kilometers",
    steps: 16,
  });
  t.assert(
    southPoleBuf && southPoleBuf.geometry.type === "Polygon",
    "near-South-Pole point [0, -89] + 500 km remains valid"
  );
  const wideLine90Buf = buffer(
    {
      type: "LineString",
      coordinates: [
        [-90, 0],
        [90, 0],
      ],
    },
    10
  );
  t.assert(
    wideLine90Buf && wideLine90Buf.geometry.type === "Polygon",
    "wide LineString [-90..90] + 10 km remains valid"
  );
  const wideLine170Buf = buffer(
    {
      type: "LineString",
      coordinates: [
        [0, 0],
        [170, 0],
      ],
    },
    100
  );
  t.assert(
    wideLine170Buf && wideLine170Buf.geometry.type === "Polygon",
    "wide LineString [0..170] + 100 km remains valid"
  );
  const wideMpFarBuf = buffer(
    {
      type: "MultiPoint",
      coordinates: [
        [-110, 0],
        [110, 0],
      ],
    },
    500
  );
  t.assert(
    wideMpFarBuf && wideMpFarBuf.geometry.type === "MultiPolygon",
    "wide MultiPoint [[-110, 0], [110, 0]] + 500 km remains valid"
  );
  const wideMpMicroBuf = buffer(
    {
      type: "MultiPoint",
      coordinates: [
        [-170, 0],
        [170, 0],
      ],
    },
    0.01,
    { units: "meters" }
  );
  t.assert(
    wideMpMicroBuf && wideMpMicroBuf.geometry.type === "MultiPolygon",
    "wide MultiPoint [[-170, 0], [170, 0]] + 1 cm remains valid without float cancellation"
  );

  // 5. Long AEQD edges (< 2*pi sr) must not be falsely rejected by geodesic bowing (Blocker 1)
  const longEdgeValidCases: Array<[string, GeoJSON.Geometry, number]> = [
    [
      "LineString [-80..80] + 4000 km",
      {
        type: "LineString",
        coordinates: [
          [-80, 0],
          [80, 0],
        ],
      },
      4000,
    ],
    [
      "Polygon 160x40 + 2000 km",
      {
        type: "Polygon",
        coordinates: [
          [
            [-80, -20],
            [80, -20],
            [80, 20],
            [-80, 20],
            [-80, -20],
          ],
        ],
      },
      2000,
    ],
    [
      "Polygon 160x10 + 3500 km",
      {
        type: "Polygon",
        coordinates: [
          [
            [-80, -5],
            [80, -5],
            [80, 5],
            [-80, 5],
            [-80, -5],
          ],
        ],
      },
      3500,
    ],
    [
      "Polygon 200x80 + 0 km",
      {
        type: "Polygon",
        coordinates: [
          [
            [-100, -40],
            [100, -40],
            [100, 40],
            [-100, 40],
            [-100, -40],
          ],
        ],
      },
      0,
    ],
    [
      "Polygon 200x80 - 500 km",
      {
        type: "Polygon",
        coordinates: [
          [
            [-100, -40],
            [100, -40],
            [100, 40],
            [-100, 40],
            [-100, -40],
          ],
        ],
      },
      -500,
    ],
    [
      "LineString [-90..90] + 6000 km",
      {
        type: "LineString",
        coordinates: [
          [-90, 0],
          [90, 0],
        ],
      },
      6000,
    ],
  ];
  for (const [label, geom, radKm] of longEdgeValidCases) {
    const out = buffer(geom, radKm, { units: "kilometers", steps: 8 });
    t.assert(
      out && out.geometry.type === "Polygon",
      `${label} returns valid CCW Polygon instead of false rejection`
    );
    if (out && out.geometry.type === "Polygon") {
      const ring = out.geometry.coordinates[0];
      const [x0, y0] = ring[0];
      let twiceArea = 0;
      for (let i = 0; i < ring.length - 1; i++) {
        twiceArea +=
          (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
          (ring[i + 1][0] - x0) * (ring[i][1] - y0);
      }
      t.true(twiceArea > 0, `${label} keeps positive CCW winding`);
    }
  }

  // 6. Exact 2D AEQD bipolar boundary check without ~9 m false-rejection dead zone (Blocker 2)
  const touchLat = 90 - ((1000000 / 6371008.8) * 180) / Math.PI;
  const nearPoleNonBipolar = buffer(
    {
      type: "LineString",
      coordinates: [
        [0, -89],
        [0, touchLat - 1e-5],
      ],
    },
    1000,
    { units: "kilometers", steps: 16 }
  );
  t.assert(
    nearPoleNonBipolar && nearPoleNonBipolar.geometry.type === "Polygon",
    "LineString ending 1.1 m south of North Pole buffer boundary remains valid Polygon"
  );

  // 7. Off-axis micro rings preserve exact shifted-Stokes sign without cancellation (Blocker 3)
  const offAxisMicroMp = buffer(
    {
      type: "MultiPoint",
      coordinates: [
        [-150, -30],
        [150, 30],
      ],
    },
    0.001,
    { units: "meters", steps: 16 }
  );
  t.assert(
    offAxisMicroMp && offAxisMicroMp.geometry.type === "MultiPolygon",
    "off-axis 1 mm MultiPoint [[-150, -30], [150, 30]] remains valid without Stokes cancellation"
  );

  t.end();
});

test("turf-buffer -- Audit B high-latitude bowed rings, hole preservation, and validation hardening", (t) => {
  // B-1: Valid high-latitude bowed CCW polygons and closed LineStrings must not falsely return undefined
  const ccwArcticPoly: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [-85, 75],
        [85, 75],
        [0, 86],
        [-85, 75],
      ],
    ],
  };
  const ccwSubArcticPoly: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [-80, 60],
        [80, 60],
        [0, 78],
        [-80, 60],
      ],
    ],
  };
  const triNP: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [-89, 80],
        [0, 89],
        [89, 80],
        [-89, 80],
      ],
    ],
  };
  const triSP: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [-89, -80],
        [89, -80],
        [0, -89],
        [-89, -80],
      ],
    ],
  };
  const arcticLoop: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-85, 75],
      [85, 75],
      [0, 86],
      [-85, 75],
    ],
  };

  for (const rad of [-5, 0, 1, 10, 50, 100]) {
    const out = buffer(ccwArcticPoly, rad);
    t.assert(
      out && out.geometry.type === "Polygon",
      `ccwArcticPoly rad=${rad} km returns valid Polygon`
    );
  }
  for (const rad of [0, 10, 50, 100]) {
    const out = buffer(ccwSubArcticPoly, rad);
    t.assert(
      out && out.geometry.type === "Polygon",
      `ccwSubArcticPoly rad=${rad} km returns valid Polygon`
    );
  }
  for (const rad of [1, 10]) {
    const out = buffer(arcticLoop, rad);
    t.assert(
      out && out.geometry.type === "Polygon",
      `closed arcticLoop rad=${rad} km returns valid Polygon`
    );
  }
  for (const [label, geom] of [
    ["triNP", triNP],
    ["triSP", triSP],
  ] as const) {
    for (const rad of [0, 10]) {
      const out = buffer(geom, rad);
      t.assert(
        out && out.geometry.type === "Polygon",
        `${label} rad=${rad} km returns valid Polygon`
      );
    }
  }

  // B-2: Valid holed high-latitude polygons preserve interior holes under AEQD bowing;
  // self-intersecting bowtie buffer(0) repair stays intact.
  const holedArctic86: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [-88, 70],
        [88, 70],
        [88, 89],
        [-88, 89],
        [-88, 70],
      ],
      [
        [-85, 75],
        [0, 86],
        [85, 75],
        [-85, 75],
      ],
    ],
  };
  const holedWideArcticHoleBow: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [-85, 50],
        [85, 50],
        [85, 88],
        [-85, 88],
        [-85, 50],
      ],
      [
        [-80, 60],
        [0, 78],
        [80, 60],
        [-80, 60],
      ],
    ],
  };
  const bowHoleValid: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [-85, 50],
        [0, 50],
        [85, 50],
        [85, 88],
        [-85, 88],
        [-85, 50],
      ],
      [
        [-80, 60],
        [0, 78],
        [80, 60],
        [-80, 60],
      ],
    ],
  };

  const signedArea2d = (ring: GeoJSON.Position[]): number => {
    const [x0, y0] = ring[0];
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      sum +=
        (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
        (ring[i + 1][0] - x0) * (ring[i][1] - y0);
    }
    return 0.5 * sum;
  };

  for (const [label, geom, radii] of [
    ["holedArctic86", holedArctic86, [-10, 0, 10]],
    ["holedWideArctic_holeBow", holedWideArcticHoleBow, [0, 10]],
    ["bowHole_valid", bowHoleValid, [0, 10]],
  ] as Array<[string, GeoJSON.Polygon, number[]]>) {
    for (const rad of radii) {
      const out = buffer(geom, rad);
      t.equal(
        out?.geometry.type === "Polygon" ? out.geometry.coordinates.length : 0,
        2,
        `${label} rad=${rad} km preserves interior hole`
      );
      if (out && out.geometry.type === "Polygon") {
        t.true(
          signedArea2d(out.geometry.coordinates[0]) > 0,
          `${label} rad=${rad} km preserves CCW outer lon/lat winding`
        );
        t.true(
          signedArea2d(out.geometry.coordinates[1]) < 0,
          `${label} rad=${rad} km preserves CW hole lon/lat winding`
        );
      }
    }
  }

  // B-BUF-4: ccwSubArcticPoly at r=0 preserves positive CCW lon/lat winding
  const subArcticZero = buffer(ccwSubArcticPoly, 0);
  t.assert(
    subArcticZero &&
      subArcticZero.geometry.type === "Polygon" &&
      signedArea2d(subArcticZero.geometry.coordinates[0]) > 0,
    "ccwSubArcticPoly r=0 preserves CCW lon/lat winding"
  );

  // B-BUF-1: Antipodal seam-wrap buffers with maxRho >= pi/2 must return undefined
  const eastRect30: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [10, -30],
        [170, -30],
        [170, 30],
        [10, 30],
        [10, -30],
      ],
    ],
  };
  const eastRect10: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [10, -10],
        [170, -10],
        [170, 10],
        [10, 10],
        [10, -10],
      ],
    ],
  };
  const eastThin: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [60, -0.2],
        [120, -0.2],
        [120, 0.2],
        [60, 0.2],
        [60, -0.2],
      ],
    ],
  };
  t.equal(
    buffer(eastRect30, 3000),
    undefined,
    "eastRect [10..170,-30..30] + 3000 km antipodal seam-wrap returns undefined"
  );
  for (const steps of [1, 2, 8]) {
    t.equal(
      buffer(eastRect10, 5000, { steps }),
      undefined,
      `eastRect [10..170,-10..10] + 5000 km (steps=${steps}) returns undefined`
    );
  }
  t.equal(
    buffer(eastThin, 9500, { steps: 1 }),
    undefined,
    "eastThin [60..120,-0.2..0.2] + 9500 km (steps=1) returns undefined"
  );

  // B-BUF-2: Polar/antimeridian polygon with >180 deg lon jump is not corrupted across lon=0
  const polarD: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 50],
        [110, 60],
        [170, 70],
        [-110, 60],
        [0, 50],
      ],
      [
        [50, 58],
        [60, 58],
        [55, 65],
        [50, 58],
      ],
    ],
  };
  const polarDZero = buffer(polarD, 0);
  t.assert(
    polarDZero &&
      polarDZero.geometry.type === "Polygon" &&
      polarDZero.geometry.coordinates[0].length === 5,
    "polarD (>180 deg lon jump) r=0 does not densify across lon=0"
  );

  // B-BUF-3 / Medium-1 & Medium-2: island-in-hole touching hole vertex stays valid without densifying;
  // 2-vertex hole-to-outer touch (disconnected interior) vs valid 1-vertex touch
  const islandInHole: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [0, 0],
          [20, 0],
          [20, 20],
          [0, 20],
          [0, 0],
        ],
        [
          [2, 2],
          [10, 5],
          [18, 2],
          [18, 18],
          [2, 18],
          [2, 2],
        ],
      ],
      [
        [
          [6, 5],
          [14, 5],
          [14, 15],
          [6, 15],
          [6, 5],
        ],
      ],
    ],
  };
  const islandOut = buffer(islandInHole, 0);
  t.equal(
    islandOut?.geometry.type === "MultiPolygon"
      ? islandOut.geometry.coordinates[0][0].length
      : 0,
    5,
    "valid island-in-hole touching hole vertex is accepted without unnecessary densification"
  );
  const twoTouchHole: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [5, 0],
        [10, 0],
        [10, 10],
        [5, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [5, 0],
        [2, 5],
        [5, 10],
        [8, 5],
        [5, 0],
      ],
    ],
  };
  const twoTouchOut = buffer(twoTouchHole, 0);
  t.assert(
    twoTouchOut &&
      twoTouchOut.geometry.type === "MultiPolygon" &&
      twoTouchOut.geometry.coordinates.length === 2,
    "disconnected-interior 2-pt hole-to-outer touch splits cleanly into MultiPolygon under buffer(0)"
  );
  const oneTouchHole: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [5, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [5, 0],
        [2, 5],
        [5, 8],
        [8, 5],
        [5, 0],
      ],
    ],
  };
  const oneTouchOut = buffer(oneTouchHole, 0);
  t.assert(
    oneTouchOut &&
      oneTouchOut.geometry.type === "Polygon" &&
      oneTouchOut.geometry.coordinates.length === 2 &&
      oneTouchOut.geometry.coordinates[0].length === 6,
    "valid 1-pt hole-to-outer touch stays single Polygon without unnecessary densification"
  );

  const bowtie: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 10],
        [10, 0],
        [0, 10],
        [0, 0],
      ],
    ],
  };
  const repairedBowtie = buffer(bowtie, 0);
  t.assert(
    repairedBowtie &&
      (repairedBowtie.geometry.type === "Polygon" ||
        repairedBowtie.geometry.type === "MultiPolygon"),
    "self-intersecting bowtie buffer(0) repair continues to succeed"
  );

  // B-5: Prototype-key & non-string units, null collection arrays, 3D non-finite/sparse coords,
  // and single-Feature properties cloning
  const pt = point([0, 0], { label: "origin" });
  const fc = featureCollection([pt]);

  for (const protoKey of ["toString", "valueOf", "constructor", "__proto__"]) {
    try {
      buffer(pt, 10, { units: protoKey as unknown as "kilometers" });
      t.fail(`units=${protoKey} on Point should throw`);
    } catch (err) {
      t.equal((err as Error).name, "Error", `units=${protoKey} throws Error`);
      t.match(
        (err as Error).message,
        /units is invalid/i,
        `units=${protoKey} matches /units is invalid/i`
      );
    }
    try {
      buffer(fc, 10, { units: protoKey as unknown as "kilometers" });
      t.fail(`units=${protoKey} on FeatureCollection should throw`);
    } catch (err) {
      t.equal(
        (err as Error).name,
        "Error",
        `FC units=${protoKey} throws Error`
      );
      t.match(
        (err as Error).message,
        /units is invalid/i,
        `FC units=${protoKey} matches /units is invalid/i`
      );
    }
  }

  for (const [label, badUnits] of [
    ["Object.create(null)", Object.create(null)],
    ["Symbol('km')", Symbol("km")],
    ["number 42", 42],
    ["null", null],
  ] as Array<[string, unknown]>) {
    try {
      buffer(pt, 10, { units: badUnits as "kilometers" });
      t.fail(`units=${label} should throw`);
    } catch (err) {
      t.equal(
        (err as Error).name,
        "Error",
        `units=${label} throws domain Error (not ${(err as Error).name})`
      );
      t.match(
        (err as Error).message,
        /units is invalid/i,
        `units=${label} matches /units is invalid/i`
      );
    }
  }

  const malformedContainers: Array<[string, unknown]> = [
    ["FC features=null", { type: "FeatureCollection", features: null }],
    ["GC geometries=null", { type: "GeometryCollection", geometries: null }],
    [
      "Feature<GC> geometries=null",
      {
        type: "Feature",
        properties: {},
        geometry: { type: "GeometryCollection", geometries: null },
      },
    ],
    [
      "nested GC geometries=null",
      {
        type: "GeometryCollection",
        geometries: [{ type: "GeometryCollection", geometries: null }],
      },
    ],
  ];
  for (const [label, badContainer] of malformedContainers) {
    try {
      buffer(badContainer as GeoJSON.GeoJSON, 10);
      t.fail(`${label} should throw`);
    } catch (err) {
      t.equal(
        (err as Error).name,
        "Error",
        `${label} throws domain Error (not ${(err as Error).name})`
      );
    }
  }

  const sparse3d: number[] = new Array(3);
  sparse3d[0] = 0;
  sparse3d[1] = 0;
  t.equal(
    buffer({ type: "Point", coordinates: [0, 0, Number.NaN] }, 10),
    undefined,
    "3D Point with NaN altitude returns undefined"
  );
  t.equal(
    buffer(
      { type: "Point", coordinates: [0, 0, Number.POSITIVE_INFINITY] },
      10
    ),
    undefined,
    "3D Point with Infinity altitude returns undefined"
  );
  t.equal(
    buffer({ type: "Point", coordinates: sparse3d }, 10),
    undefined,
    "3D Point with sparse hole returns undefined"
  );
  t.assert(
    buffer({ type: "Point", coordinates: [0, 0, 100] }, 10),
    "3D Point with finite altitude still buffers cleanly"
  );

  const srcProps = { label: "keep-me", count: 1 };
  const srcFeat = point([0, 0], srcProps);
  const bufferedSingle = buffer(srcFeat, 10);
  t.assert(bufferedSingle, "single Feature buffers cleanly");
  if (bufferedSingle) {
    bufferedSingle.properties.label = "mutated";
    t.equal(
      srcFeat.properties.label,
      "keep-me",
      "mutating buffered Feature.properties does not mutate input Feature.properties"
    );
  }

  t.end();
});

test("turf-buffer -- Audit B Round-2 per-member <=180 densification, multi-touch validation, and Shamos-Hoey edge cases", (t) => {
  const signedArea2d = (ring: GeoJSON.Position[]): number => {
    const [x0, y0] = ring[0];
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      sum +=
        (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
        (ring[i + 1][0] - x0) * (ring[i][1] - y0);
    }
    return 0.5 * sum;
  };

  // R2-BUF-2: MultiPolygon mixing valid <=180 deg high-latitude holed member with >180 deg antimeridian member
  const antimeridianMember: GeoJSON.Position[][] = [
    [
      [170, -10],
      [-170, -10],
      [-170, -5],
      [170, -5],
      [170, -10],
    ],
  ];
  const mpHoledAndWide: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [-88, 70],
          [88, 70],
          [88, 89],
          [-88, 89],
          [-88, 70],
        ],
        [
          [-85, 75],
          [0, 86],
          [85, 75],
          [-85, 75],
        ],
      ],
      antimeridianMember,
    ],
  };
  const mpBowMixed: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [-85, 50],
          [0, 50],
          [85, 50],
          [85, 88],
          [-85, 88],
          [-85, 50],
        ],
        [
          [-80, 60],
          [0, 78],
          [80, 60],
          [-80, 60],
        ],
      ],
      antimeridianMember,
    ],
  };
  for (const [label, geom] of [
    ["mpHoledAndWide", mpHoledAndWide],
    ["mpBowMixed", mpBowMixed],
  ] as const) {
    for (const rad of [0, 10]) {
      const out = buffer(geom, rad);
      t.equal(
        out?.geometry.type,
        "MultiPolygon",
        `${label} r=${rad} returns MultiPolygon`
      );
      if (out && out.geometry.type === "MultiPolygon") {
        const ringCounts = out.geometry.coordinates
          .map((p) => p.length)
          .sort((a, b) => b - a);
        t.deepEqual(
          ringCounts,
          [2, 1],
          `${label} r=${rad} preserves interior hole alongside >180 deg sibling`
        );
        const holedPoly = out.geometry.coordinates.find((p) => p.length === 2);
        t.assert(holedPoly, `${label} r=${rad} contains 2-ring holed polygon`);
        if (holedPoly) {
          t.true(
            signedArea2d(holedPoly[0]) > 0,
            `${label} r=${rad} holed member keeps CCW outer ring`
          );
          t.true(
            signedArea2d(holedPoly[1]) < 0,
            `${label} r=${rad} holed member keeps CW hole ring`
          );
        }
      }
    }
  }

  // R2-BUF-2 output-side per-member densification alongside >180 deg sibling
  const mpSubArcticAndWide: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [-80, 60],
          [80, 60],
          [0, 78],
          [-80, 60],
        ],
      ],
      antimeridianMember,
    ],
  };
  for (const rad of [0, 10]) {
    const out = buffer(mpSubArcticAndWide, rad);
    t.equal(
      out?.geometry.type,
      "MultiPolygon",
      `mpSubArcticAndWide r=${rad} returns MultiPolygon`
    );
    if (out && out.geometry.type === "MultiPolygon") {
      const subArcticPoly = out.geometry.coordinates.find((p) =>
        p[0].every((pt) => pt[1] > 40)
      );
      t.assert(
        subArcticPoly && signedArea2d(subArcticPoly[0]) > 0,
        `mpSubArcticAndWide r=${rad} preserves CCW lon/lat winding on <=180 deg member`
      );
    }
  }

  // R2-BUF-3: Valid MultiPolygons touching at 2 vertices stay un-densified MultiPolygon;
  // overlapping 2-touch holed MultiPolygon repairs cleanly under buffer(0)
  const validCWrap: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [0, 0],
          [10, 0],
          [10, 3],
          [6, 3],
          [3, 3],
          [3, 7],
          [6, 7],
          [10, 7],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
      [
        [
          [6, 3],
          [9, 5],
          [6, 7],
          [4, 5],
          [6, 3],
        ],
      ],
    ],
  };
  const validCWrapOut = buffer(validCWrap, 0);
  t.equal(
    validCWrapOut?.geometry.type === "MultiPolygon"
      ? validCWrapOut.geometry.coordinates.length
      : 0,
    2,
    "valid C-shaped MultiPolygon touching disjoint member at 2 vertices stays 2-member MultiPolygon"
  );
  if (validCWrapOut && validCWrapOut.geometry.type === "MultiPolygon") {
    const vertCounts = validCWrapOut.geometry.coordinates
      .map((p) => p[0].length)
      .sort((a, b) => a - b);
    t.deepEqual(
      vertCounts,
      [5, 11],
      "valid 2-touch C-shaped MultiPolygon is not unnecessarily densified"
    );
  }

  const overlapQuarter: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [0, 0],
          [20, 0],
          [20, 20],
          [0, 20],
          [0, 0],
        ],
        [
          [8, 10],
          [18, 8],
          [18, 18],
          [8, 13],
          [8, 10],
        ],
      ],
      [
        [
          [0, 10],
          [16, 10],
          [16, 16],
          [0, 10],
        ],
      ],
    ],
  };
  const overlapOut = buffer(overlapQuarter, 0);
  t.assert(
    overlapOut &&
      (overlapOut.geometry.type === "Polygon" ||
        overlapOut.geometry.type === "MultiPolygon"),
    "overlapping 2-touch holed MultiPolygon repairs cleanly under buffer(0)"
  );

  // R2-BUF-1: High-vertex near-yEps vertical self-intersection & micro-scale two-touch polygon
  const yEps = 1e-8;
  const selfIntRing: GeoJSON.Position[] = [
    [0, 0.9 * yEps],
    [10, 0.9 * yEps - 2e-10],
    [12, 1.8 * yEps - 4e-10],
    [10, 1.8 * yEps - 4e-10],
    [0, 1.8 * yEps],
    [-2, 10],
  ];
  for (let i = 0; i < 70; i++) {
    selfIntRing.push([-2 + (16 * i) / 69, 60 - (i % 2)]);
  }
  selfIntRing.push(
    [14, -5],
    [10, 0],
    [0, 0],
    [-1, -2],
    [5, -2],
    [5, 0.2 * yEps],
    [6, -3],
    [-3, -3],
    [-3, 0.9 * yEps],
    [0, 0.9 * yEps]
  );
  const repairedSelfInt = buffer(
    { type: "Polygon", coordinates: [selfIntRing] },
    0
  );
  t.assert(
    repairedSelfInt &&
      (repairedSelfInt.geometry.type === "Polygon" ||
        repairedSelfInt.geometry.type === "MultiPolygon"),
    "85-vertex near-yEps self-intersecting polygon with vertical crossing buffers cleanly"
  );

  const s = 1e-6;
  const microTwoTouch: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [5 * s, 0],
        [10 * s, 0],
        [10 * s, 10 * s],
        [5 * s, 10 * s],
        [0, 10 * s],
        [0, 0],
      ],
      [
        [5 * s, 0],
        [2 * s, 5 * s],
        [5 * s, 10 * s],
        [8 * s, 5 * s],
        [5 * s, 0],
      ],
    ],
  };
  const microOut = buffer(microTwoTouch, 0);
  t.assert(
    microOut &&
      microOut.geometry.type === "MultiPolygon" &&
      microOut.geometry.coordinates.length === 2,
    "small-scale (1e-6 deg) two-touch holed polygon splits cleanly into MultiPolygon"
  );

  t.end();
});

test("turf-buffer -- Audit #51 adaptive sub-0.0625 deg holes, polar output repair, and maxRho >= pi/2 ordering", (t) => {
  const signedArea2d = (ring: GeoJSON.Position[]): number => {
    const [x0, y0] = ring[0];
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      sum +=
        (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
        (ring[i + 1][0] - x0) * (ring[i][1] - y0);
    }
    return 0.5 * sum;
  };
  const maxLonJump = (ring: GeoJSON.Position[]): number => {
    let m = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const d = Math.abs(ring[i + 1][0] - ring[i][0]);
      if (d > m) m = d;
    }
    return m;
  };
  const deepFreeze = <T>(obj: T): T => {
    if (obj && typeof obj === "object") {
      Object.freeze(obj);
      for (const val of Object.values(obj as Record<string, unknown>)) {
        deepFreeze(val);
      }
    }
    return obj;
  };

  // Finding #1a: Sub-0.0625 deg mid-latitude valid polygons with near-edge holes at 30N, 45N, 60N, -45S,
  // plus 2x2 deg regional polygon and tiny 0-crossing bowed hole (r = 0 and r = -0.05 m)
  for (const lat of [30, 45, 60]) {
    const cityPoly: GeoJSON.Polygon = deepFreeze({
      type: "Polygon",
      coordinates: [
        [
          [0, lat],
          [0.06, lat],
          [0.06, lat + 0.06],
          [0, lat + 0.06],
          [0, lat],
        ],
        [
          [0.012, lat + 0.048],
          [0.048, lat + 0.048],
          [0.03, lat + 0.000002],
          [0.012, lat + 0.048],
        ],
      ],
    });
    for (const radM of [0, -0.05]) {
      const out = buffer(cityPoly, radM, { units: "meters" });
      t.equal(
        out?.geometry.type === "Polygon" ? out.geometry.coordinates.length : 0,
        2,
        `cityPoly ${lat}N (0.06 deg) r=${radM}m preserves interior hole`
      );
      if (out && out.geometry.type === "Polygon") {
        t.true(
          signedArea2d(out.geometry.coordinates[0]) > 0,
          `cityPoly ${lat}N r=${radM}m outer is CCW`
        );
        t.true(
          signedArea2d(out.geometry.coordinates[1]) < 0,
          `cityPoly ${lat}N r=${radM}m hole is CW`
        );
      }
    }
  }

  const southCityPoly: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, -45.06],
        [0.06, -45.06],
        [0.06, -45],
        [0, -45],
        [0, -45.06],
      ],
      [
        [0.012, -45.048],
        [0.03, -45.000002],
        [0.048, -45.048],
        [0.012, -45.048],
      ],
    ],
  };
  for (const radM of [0, -0.05]) {
    const out = buffer(southCityPoly, radM, { units: "meters" });
    t.equal(
      out?.geometry.type === "Polygon" ? out.geometry.coordinates.length : 0,
      2,
      `southCityPoly -45S r=${radM}m preserves interior hole`
    );
  }

  const regionalPoly: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 45],
        [2, 45],
        [2, 47],
        [0, 47],
        [0, 45],
      ],
      [
        [0.01, 45.1],
        [0.05, 45.1],
        [0.03125, 45.000002],
        [0.01, 45.1],
      ],
    ],
  };
  for (const radM of [0, -0.05]) {
    const out = buffer(regionalPoly, radM, { units: "meters" });
    t.equal(
      out?.geometry.type === "Polygon" ? out.geometry.coordinates.length : 0,
      2,
      `regional 2x2 deg 45N r=${radM}m preserves interior hole`
    );
  }

  const tinyNoCrossHole: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 45],
        [0.06, 45],
        [0.06, 45.06],
        [0, 45.06],
        [0, 45],
      ],
      [
        [0.0299995, 45.000001],
        [0.0299995, 45.000002],
        [0.0300005, 45.000002],
        [0.0300005, 45.000001],
        [0.0299995, 45.000001],
      ],
    ],
  };
  const tinyNoCrossOut = buffer(tinyNoCrossHole, 0, { units: "meters" });
  t.equal(
    tinyNoCrossOut?.geometry.type === "Polygon"
      ? tinyNoCrossOut.geometry.coordinates.length
      : 0,
    2,
    "tiny hole wholly outside bowed AEQD chord (0 crossings) is preserved"
  );

  // MultiPolygon Step B: inter-member sub-0.0625 deg bowing at 45N
  const mpStepB: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [0, 45],
          [0.06, 45],
          [0.06, 45.06],
          [0, 45.06],
          [0, 45],
        ],
      ],
      [
        [
          [0.012, 45.1],
          [0.03, 45.060002],
          [0.048, 45.1],
          [0.012, 45.1],
        ],
      ],
    ],
  };
  const mpStepBOut = buffer(mpStepB, 0, { units: "meters" });
  t.equal(
    mpStepBOut?.geometry.type === "MultiPolygon"
      ? mpStepBOut.geometry.coordinates.length
      : 0,
    2,
    "disjoint 0.06 deg MultiPolygon members separated by 22 cm stay disjoint MultiPolygon"
  );

  // Finding #1b: 16-hole Arctic polygon exceeding 20k uniform-0.25 deg budget preserves all 16 holes
  const outer16: GeoJSON.Position[] = [
    [-88, 70],
    [88, 70],
    [88, 89],
    [-88, 89],
    [-88, 70],
  ];
  const holes16: GeoJSON.Position[][] = [];
  for (let k = 0; k < 16; k++) {
    const y = 71 + k * 1.05;
    if (k < 8) {
      holes16.push([
        [-86, y],
        [0, y + 0.8],
        [86, y],
        [-86, y],
      ]);
    } else {
      holes16.push([
        [-86, y],
        [-86, y + 0.00015],
        [0.5, y + 0.00015],
        [86, y + 0.00015],
        [86, y],
        [-86, y],
      ]);
    }
  }
  const poly16: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [outer16, ...holes16],
  };
  for (const radM of [0, -0.05]) {
    const out16 = buffer(poly16, radM, { units: "meters" });
    t.equal(
      out16?.geometry.type === "Polygon"
        ? out16.geometry.coordinates.length - 1
        : 0,
      16,
      `16-hole Arctic polygon r=${radM}m preserves all 16 interior holes within vertex budget`
    );
    if (out16 && out16.geometry.type === "Polygon") {
      t.true(
        signedArea2d(out16.geometry.coordinates[0]) > 0,
        `16-hole Arctic polygon r=${radM}m outer is CCW`
      );
      t.true(
        out16.geometry.coordinates.slice(1).every((h) => signedArea2d(h) < 0),
        `16-hole Arctic polygon r=${radM}m all 16 holes are CW`
      );
    }
  }

  // Finding #2a: Thin high-latitude and near-pole output buffers keep CCW outer + CW hole
  const loop80: GeoJSON.LineString = deepFreeze({
    type: "LineString",
    coordinates: [
      [-85, 80],
      [85, 80],
      [0, 89],
      [-85, 80],
    ],
  });
  for (const radM of [2, 5, 10]) {
    const out = buffer(loop80, radM, { units: "meters" });
    t.equal(
      out?.geometry.type === "Polygon" ? out.geometry.coordinates.length : 0,
      2,
      `loop80 r=${radM}m returns 2-ring Polygon`
    );
    if (out && out.geometry.type === "Polygon") {
      t.true(
        signedArea2d(out.geometry.coordinates[0]) > 0,
        `loop80 r=${radM}m outer ring is CCW`
      );
      t.true(
        signedArea2d(out.geometry.coordinates[1]) < 0,
        `loop80 r=${radM}m hole ring is CW`
      );
    }
  }

  const loop898: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-85, 89.8],
      [85, 89.8],
      [0, 89.82],
      [-85, 89.8],
    ],
  };
  const out898 = buffer(loop898, 1, { units: "kilometers" });
  t.assert(
    out898 &&
      out898.geometry.type === "Polygon" &&
      out898.geometry.coordinates.length === 2 &&
      signedArea2d(out898.geometry.coordinates[0]) > 0 &&
      signedArea2d(out898.geometry.coordinates[1]) < 0,
    "near-pole 89.8N r=1km returns CCW outer + CW hole"
  );

  const loop8997: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-85, 89.97],
      [85, 89.97],
      [0, 89.99],
      [-85, 89.97],
    ],
  };
  const out8997 = buffer(loop8997, 150, { units: "meters" });
  t.assert(
    out8997 &&
      out8997.geometry.type === "Polygon" &&
      out8997.geometry.coordinates.length === 2 &&
      signedArea2d(out8997.geometry.coordinates[0]) > 0 &&
      signedArea2d(out8997.geometry.coordinates[1]) < 0,
    "near-pole 89.97N r=150m returns CCW outer + CW hole"
  );

  // Finding #2b: >180 deg polar outer ring stays untouched while <=180 deg interior hole repairs to CW
  const loop85: GeoJSON.LineString = deepFreeze({
    type: "LineString",
    coordinates: [
      [-85, 85],
      [85, 85],
      [0, 87.5],
      [-85, 85],
    ],
  });
  const out85 = buffer(loop85, 55.6, { units: "kilometers" });
  t.assert(
    out85 &&
      out85.geometry.type === "Polygon" &&
      out85.geometry.coordinates.length === 2,
    "loop85 r=55.6km returns 2-ring Polygon"
  );
  if (out85 && out85.geometry.type === "Polygon") {
    t.true(
      maxLonJump(out85.geometry.coordinates[0]) > 180,
      "loop85 r=55.6km polar outer ring (>180 deg) remains untouched"
    );
    t.true(
      maxLonJump(out85.geometry.coordinates[1]) <= 180 &&
        signedArea2d(out85.geometry.coordinates[1]) < 0,
      "loop85 r=55.6km <=180 deg interior hole is repaired to CW winding"
    );
  }

  // Finding #3: Valid maxRho >= pi/2 MultiLineString buffer repairs before antipodal seam-wrap check
  const mlsBipolarHemis: GeoJSON.MultiLineString = deepFreeze({
    type: "MultiLineString",
    coordinates: [
      [
        [-85, 75],
        [85, 75],
        [0, 78],
        [-85, 75],
      ],
      [
        [0, -85],
        [1, -85],
      ],
    ],
  });
  const mlsOut = buffer(mlsBipolarHemis, 50, { units: "kilometers" });
  t.equal(
    mlsOut?.geometry.type === "MultiPolygon"
      ? mlsOut.geometry.coordinates.length
      : 0,
    2,
    "valid maxRho >= pi/2 MultiLineString + 50 km returns 2-member MultiPolygon instead of undefined"
  );
  if (mlsOut && mlsOut.geometry.type === "MultiPolygon") {
    for (let i = 0; i < mlsOut.geometry.coordinates.length; i++) {
      const poly = mlsOut.geometry.coordinates[i];
      t.true(
        signedArea2d(poly[0]) > 0,
        `mlsOut member[${i}] outer ring is CCW`
      );
      for (let h = 1; h < poly.length; h++) {
        t.true(
          signedArea2d(poly[h]) < 0,
          `mlsOut member[${i}] hole[${h - 1}] is CW`
        );
      }
    }
  }

  t.end();
});

test("turf-buffer -- genuine antimeridian/polar rings untouched and extreme longitudes terminate", (t) => {
  const maxLonJump = (ring: GeoJSON.Position[]): number => {
    let m = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const d = Math.abs(ring[i + 1][0] - ring[i][0]);
      if (d > m) m = d;
    }
    return m;
  };
  const deepFreeze = <T>(obj: T): T => {
    if (obj && typeof obj === "object") {
      Object.freeze(obj);
      for (const val of Object.values(obj as Record<string, unknown>)) {
        deepFreeze(val);
      }
    }
    return obj;
  };

  // Genuine polar wide95 at 60N (input chord [-95,60]->[95,60] passes past North Pole across +-180)
  // must stay untouched instead of being falsely split across lon=0.
  const polarWide95: GeoJSON.LineString = deepFreeze({
    type: "LineString",
    coordinates: [
      [-95, 60],
      [95, 60],
      [0, 75],
      [-95, 60],
    ],
  });
  const polarWide95Out = buffer(polarWide95, 50, {
    units: "kilometers",
    steps: 8,
  });
  t.assert(
    polarWide95Out &&
      polarWide95Out.geometry.type === "Polygon" &&
      polarWide95Out.geometry.coordinates.length === 2 &&
      maxLonJump(polarWide95Out.geometry.coordinates[0]) > 180 &&
      maxLonJump(polarWide95Out.geometry.coordinates[1]) > 180,
    "genuine North-Pole-enclosing wide95 at 60N keeps >180 deg polar rings untouched"
  );

  const repro1: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-100, 75],
        [100, 75],
        [100, 82],
        [-100, 82],
        [-100, 75],
      ],
    ],
  });
  t.equal(
    buffer(repro1, -1000, { units: "kilometers", steps: 8 }),
    undefined,
    "repro1 r=-1000km erodes cleanly to undefined"
  );
  t.equal(
    buffer(repro1, 9500, { units: "kilometers", steps: 8 }),
    undefined,
    "repro1 r=9500km hemisphere overflow returns undefined"
  );

  // Blocker 1 regression: extreme finite longitudes (|dlon| >= 1e19, up to 1e308) must not hang in ringNetWrappedLon
  for (const bigLon of [1e19, 1e308]) {
    const extremePoly: GeoJSON.Polygon = deepFreeze({
      type: "Polygon",
      coordinates: [
        [
          [-bigLon, 75],
          [bigLon, 75],
          [bigLon, 82],
          [-bigLon, 82],
          [-bigLon, 75],
        ],
      ],
    });
    t.doesNotThrow(
      () => buffer(extremePoly, 0, { units: "kilometers", steps: 8 }),
      `extreme longitude +-${bigLon} terminates in O(1) without hanging`
    );
  }

  // Genuine antimeridian and polar polygons MUST remain untouched (never densified across lon=0)
  const amWide: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [100, 75],
        [-100, 75],
        [-100, 82],
        [100, 82],
        [100, 75],
      ],
    ],
  });
  const amWideOut = buffer(amWide, 0);
  t.equal(
    amWideOut?.geometry.type === "Polygon"
      ? amWideOut.geometry.coordinates[0].length
      : 0,
    5,
    "genuine CCW antimeridian rectangle [100..-100, 75..82] r=0 is not densified across lon=0"
  );
  const southPolarD: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [0, -50],
        [-110, -60],
        [170, -70],
        [110, -60],
        [0, -50],
      ],
    ],
  });
  const southPolarDOut = buffer(southPolarD, 0);
  t.equal(
    southPolarDOut?.geometry.type === "Polygon"
      ? southPolarDOut.geometry.coordinates[0].length
      : 0,
    5,
    "genuine South Pole cap southPolarD r=0 is not densified across lon=0"
  );

  // Genuine polar caps WITH interior holes MUST remain untouched (never densified across lon=0)
  const polarDHoled: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [0, 50],
        [110, 60],
        [170, 70],
        [-110, 60],
        [0, 50],
      ],
      [
        [50, 58],
        [55, 65],
        [60, 58],
        [50, 58],
      ],
    ],
  });
  const polarDHoledOut = buffer(polarDHoled, 0);
  t.equal(
    polarDHoledOut?.geometry.type === "Polygon"
      ? polarDHoledOut.geometry.coordinates[0].length
      : 0,
    5,
    "genuine North Pole cap polarD with hole r=0 is not densified across lon=0"
  );
  const southPolarDHoled: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [0, -50],
        [-110, -60],
        [170, -70],
        [110, -60],
        [0, -50],
      ],
      [
        [50, -58],
        [60, -58],
        [55, -65],
        [50, -58],
      ],
    ],
  });
  const southPolarDHoledOut = buffer(southPolarDHoled, 0);
  t.equal(
    southPolarDHoledOut?.geometry.type === "Polygon"
      ? southPolarDHoledOut.geometry.coordinates[0].length
      : 0,
    5,
    "genuine South Pole cap southPolarD with hole r=0 is not densified across lon=0"
  );

  t.end();
});

test("turf-buffer -- closed loop symmetric outer/hole repair and mixed AM+disjoint MultiPolygon Step B", (t) => {
  const rad = Math.PI / 180;
  const R = 6371008.8;
  const sphericalRingAreaKm2 = (ring: GeoJSON.Position[]): number => {
    let total = 0;
    const n = ring.length - 1;
    for (let i = 0; i < n; i++) {
      const p1 = ring[(i - 1 + n) % n];
      const p2 = ring[i];
      const p3 = ring[(i + 1) % n];
      total += (p3[0] - p1[0]) * rad * Math.sin(p2[1] * rad);
    }
    return (Math.abs(total) * R * R) / 2e6;
  };
  const polyAreaKm2 = (coords: GeoJSON.Position[][]): number => {
    let total = sphericalRingAreaKm2(coords[0]);
    for (let h = 1; h < coords.length; h++) {
      total -= sphericalRingAreaKm2(coords[h]);
    }
    return total;
  };
  const pointInRing = (
    px: number,
    py: number,
    ring: GeoJSON.Position[]
  ): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 2; i < ring.length - 1; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (
        yi > py !== yj > py &&
        px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
      ) {
        inside = !inside;
      }
    }
    return inside;
  };
  const pointInPoly = (
    pt: [number, number],
    coords: GeoJSON.Position[][]
  ): boolean => {
    if (!pointInRing(pt[0], pt[1], coords[0])) return false;
    for (let h = 1; h < coords.length; h++) {
      if (pointInRing(pt[0], pt[1], coords[h])) return false;
    }
    return true;
  };

  // Finding #1: Closed mid-lat & Arctic triangle LineString buffers must bisect outer & hole
  // symmetrically without filling in the interior triangle
  const tri45: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-30, 45],
      [30, 45],
      [0, 52],
      [-30, 45],
    ],
  };
  const tri45Rot: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [0, 52],
      [-30, 45],
      [30, 45],
      [0, 52],
    ],
  };
  const loop80: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-85, 80],
      [85, 80],
      [0, 89],
      [-85, 80],
    ],
  };
  const loop898: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-85, 89.8],
      [85, 89.8],
      [0, 89.82],
      [-85, 89.8],
    ],
  };

  for (const [label, geom, radM, maxAreaKm2, interiorPt] of [
    ["tri45 r=5m", tri45, 5, 200, [0, 47] as [number, number]],
    ["tri45Rot r=5m", tri45Rot, 5, 200, [0, 47] as [number, number]],
    ["tri45 r=1000m", tri45, 1000, 30000, [0, 47] as [number, number]],
    ["loop80 r=5m", loop80, 5, 500, [0, 84] as [number, number]],
    ["loop898 r=1000m", loop898, 1000, 220, null],
  ] as const) {
    const out = buffer(geom, radM, { units: "meters" });
    t.equal(
      out?.geometry.type === "Polygon" ? out.geometry.coordinates.length : 0,
      2,
      `${label} returns 2-ring holed Polygon`
    );
    if (out && out.geometry.type === "Polygon") {
      const aKm2 = polyAreaKm2(out.geometry.coordinates);
      t.true(
        aKm2 > 0 && aKm2 < maxAreaKm2,
        `${label} spherical area (${aKm2.toFixed(2)} km2) stays tight (< ${maxAreaKm2} km2)`
      );
      if (interiorPt) {
        t.equal(
          pointInPoly(interiorPt, out.geometry.coordinates),
          false,
          `${label} interior point [${interiorPt.join(", ")}] stays outside buffered ribbon`
        );
      }
    }
  }

  // Finding #2: Mixed 2-member MultiPolygon (1 AM >180 deg member + 1 nearby disjoint <=180 deg member)
  // must run Step B against the valid AM obstacle instead of merging into a single Polygon
  const mp2b: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [170, 65.5],
          [-170, 65.5],
          [-170, 68],
          [170, 68],
          [170, 65.5],
        ],
      ],
      [
        [
          [120, 60],
          [179.9, 60],
          [179.9, 65.4],
          [120, 65.4],
          [120, 60],
        ],
      ],
    ],
  };
  const mp2bOut = buffer(mp2b, 1, { units: "meters" });
  t.equal(
    mp2bOut?.geometry.type === "MultiPolygon"
      ? mp2bOut.geometry.coordinates.length
      : 0,
    2,
    "mixed AM (>180 deg) + nearby disjoint (<=180 deg) MultiPolygon r=1m stays 2-member MultiPolygon"
  );

  t.end();
});

test("turf-buffer -- Audit #131 inter-hole polar repair, symmetric outer/hole inverse bisection, and forward polar holes", (t) => {
  const rad = Math.PI / 180;
  const R = 6371008.8;
  const ringArea2d = (ring: GeoJSON.Position[]): number => {
    const [x0, y0] = ring[0];
    let s = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      s +=
        (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
        (ring[i + 1][0] - x0) * (ring[i][1] - y0);
    }
    return 0.5 * s;
  };
  const sphericalRingAreaKm2 = (ring: GeoJSON.Position[]): number => {
    let total = 0;
    const n = ring.length - 1;
    for (let i = 0; i < n; i++) {
      const p1 = ring[(i - 1 + n) % n];
      const p2 = ring[i];
      const p3 = ring[(i + 1) % n];
      total += (p3[0] - p1[0]) * rad * Math.sin(p2[1] * rad);
    }
    return (Math.abs(total) * R * R) / 2e6;
  };
  const polyAreaKm2 = (coords: GeoJSON.Position[][]): number => {
    let total = sphericalRingAreaKm2(coords[0]);
    for (let h = 1; h < coords.length; h++) {
      total -= sphericalRingAreaKm2(coords[h]);
    }
    return total;
  };
  const pointInRing = (
    px: number,
    py: number,
    ring: GeoJSON.Position[]
  ): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 2; i < ring.length - 1; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (
        yi > py !== yj > py &&
        px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
      ) {
        inside = !inside;
      }
    }
    return inside;
  };
  const pointInPoly = (
    pt: [number, number],
    coords: GeoJSON.Position[][]
  ): boolean => {
    if (!pointInRing(pt[0], pt[1], coords[0])) return false;
    for (let h = 1; h < coords.length; h++) {
      if (pointInRing(pt[0], pt[1], coords[h])) return false;
    }
    return true;
  };
  const maxLonJump = (ring: GeoJSON.Position[]): number => {
    let m = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const d = Math.abs(ring[i + 1][0] - ring[i][0]);
      if (d > m) m = d;
    }
    return m;
  };
  const segsCrossProper = (
    a: GeoJSON.Position,
    b: GeoJSON.Position,
    c: GeoJSON.Position,
    d: GeoJSON.Position
  ): boolean => {
    const cr = (
      p: GeoJSON.Position,
      q: GeoJSON.Position,
      r: GeoJSON.Position
    ) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const o1 = cr(a, b, c);
    const o2 = cr(a, b, d);
    const o3 = cr(c, d, a);
    const o4 = cr(c, d, b);
    return (
      ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
      ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
    );
  };
  const countHoleCrossings = (rings: GeoJSON.Position[][]): number => {
    const elig = rings.slice(1).filter((r) => maxLonJump(r) <= 180);
    let crossings = 0;
    for (let a = 0; a < elig.length; a++) {
      for (let b = a + 1; b < elig.length; b++) {
        for (let i = 0; i < elig[a].length - 1; i++) {
          for (let j = 0; j < elig[b].length - 1; j++) {
            if (
              segsCrossProper(
                elig[a][i],
                elig[a][i + 1],
                elig[b][j],
                elig[b][j + 1]
              )
            ) {
              crossings++;
            }
          }
        }
      }
    }
    return crossings;
  };

  // 131-1: Sibling <= 180 deg holes inside a > 180 deg polar outer ring must not cross/overlap
  const polarMlsN: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [
      [
        [-120, 75],
        [0, 75],
        [120, 75],
        [-120, 75],
      ],
      [
        [-70, 79],
        [70, 79],
        [0, 81],
        [-70, 79],
      ],
      [
        [-70, 79],
        [70, 79],
        [0, 76],
        [-70, 79],
      ],
    ],
  };
  const polarMlsS: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: polarMlsN.coordinates.map((line) =>
      line.map(([x, y]) => [x, -y])
    ),
  };
  for (const [hemi, geom] of [
    ["North", polarMlsN],
    ["South", polarMlsS],
  ] as const) {
    for (const rM of [10, 100, 1000, 5000]) {
      const out = buffer(geom, rM, { units: "meters" });
      t.equal(
        out?.geometry.type,
        "Polygon",
        `131-1 ${hemi} polar MLS r=${rM}m returns Polygon`
      );
      if (out && out.geometry.type === "Polygon") {
        t.equal(
          countHoleCrossings(out.geometry.coordinates),
          0,
          `131-1 ${hemi} polar MLS r=${rM}m has 0 crossings between <=180 deg sibling holes`
        );
      }
    }
  }

  // 131-2: Inverted Arctic/Antarctic triangles, mid-lat European triangle, and concave M-loop
  // must keep outer and hole bisection symmetric without filling the interior hole
  const arcInv86: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-85, 86],
      [85, 86],
      [0, 80],
      [-85, 86],
    ],
  };
  const arcInv86S: GeoJSON.LineString = {
    type: "LineString",
    coordinates: arcInv86.coordinates.map(([x, y]) => [x, -y]),
  };
  const arcInv87: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-75, 87],
      [75, 87],
      [0, 85],
      [-75, 87],
    ],
  };
  const euTri34: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-17.2, 51.8],
      [17.2, 53.1],
      [-0.7, 54.2],
      [-17.2, 51.8],
    ],
  };
  const concaveM: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-50, 65],
      [-25, 72],
      [0, 67],
      [25, 72],
      [50, 65],
      [-50, 65],
    ],
  };
  for (const [label, geom, radM, maxAreaKm2, interiorPt] of [
    ["arcInv86 r=1m", arcInv86, 1, 10, [0, 88] as [number, number]],
    ["arcInv86 r=100m", arcInv86, 100, 700, [0, 88] as [number, number]],
    ["arcInv86 r=1000m", arcInv86, 1000, 7000, [0, 88] as [number, number]],
    ["arcInv86S r=100m", arcInv86S, 100, 700, [0, -88] as [number, number]],
    ["arcInv87 r=100m", arcInv87, 100, 400, [0, 86.5] as [number, number]],
    ["euTri34 r=5m", euTri34, 5, 60, [3.8, 54.13] as [number, number]],
    ["concaveM r=100m", concaveM, 100, 2200, [-25, 69] as [number, number]],
  ] as const) {
    const out = buffer(geom, radM, { units: "meters" });
    t.true(
      out?.geometry.type === "Polygon" && out.geometry.coordinates.length >= 2,
      `131-2 ${label} returns holed Polygon`
    );
    if (out && out.geometry.type === "Polygon") {
      const aKm2 = polyAreaKm2(out.geometry.coordinates);
      t.true(
        aKm2 > 0 && aKm2 < maxAreaKm2,
        `131-2 ${label} spherical area (${aKm2.toFixed(2)} km2) stays tight (< ${maxAreaKm2} km2)`
      );
      t.equal(
        pointInPoly(interiorPt, out.geometry.coordinates),
        false,
        `131-2 ${label} interior point [${interiorPt.join(", ")}] stays outside buffered ribbon`
      );
    }
  }

  // Budget-overflow guard: 0.03 m ribbon repairs cleanly symmetrically, and a true overflow
  // must never fall through into hole-only repair (CW outer + repaired hole)
  const budTri: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-50, 60],
      [50, 60],
      [0, 66],
      [-50, 60],
    ],
  };
  const budOut = buffer(budTri, 0.03, { units: "meters" });
  t.equal(
    budOut?.geometry.type === "Polygon"
      ? budOut.geometry.coordinates.length
      : 0,
    2,
    "budget repro r=0.03m returns 2-ring Polygon"
  );
  if (budOut && budOut.geometry.type === "Polygon") {
    t.true(
      ringArea2d(budOut.geometry.coordinates[0]) > 0 &&
        ringArea2d(budOut.geometry.coordinates[1]) < 0,
      "budget repro r=0.03m preserves CCW outer and CW hole"
    );
    const aKm2 = polyAreaKm2(budOut.geometry.coordinates);
    t.true(
      aKm2 > 0 && aKm2 < 1,
      `budget repro r=0.03m area (${aKm2.toFixed(3)} km2) stays tight (< 1 km2)`
    );
  }
  const ovfLoop: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-85, 80],
      [85, 80],
      [0, 89],
      [-85, 80],
    ],
  };
  const ovfOut = buffer(ovfLoop, 1e-8, { units: "meters" });
  if (ovfOut && ovfOut.geometry.type === "Polygon") {
    t.equal(
      ovfOut.geometry.coordinates[1].length,
      4,
      "true budget-overflow <=180 deg polygon does not fall through to hole-only repair"
    );
  }

  // Forward <= 180 deg hole repair inside a > 180 deg polar cap preserves disjoint holes
  // without touching the polar outer ring
  const polarCap2Holes: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 60],
        [110, 65],
        [170, 70],
        [-110, 65],
        [0, 60],
      ],
      [
        [-40, 75],
        [-40, 78],
        [40, 78],
        [40, 75],
        [-40, 75],
      ],
      [
        [-1, 78.01],
        [-1, 79],
        [1, 79],
        [1, 78.01],
        [-1, 78.01],
      ],
    ],
  };
  const polarCap2Out = buffer(polarCap2Holes, 0);
  t.equal(
    polarCap2Out?.geometry.type === "Polygon"
      ? polarCap2Out.geometry.coordinates.length
      : 0,
    3,
    "forward polar cap with 2 disjoint <=180 deg holes at r=0 preserves all 3 rings"
  );
  if (polarCap2Out && polarCap2Out.geometry.type === "Polygon") {
    t.equal(
      polarCap2Out.geometry.coordinates[0].length,
      5,
      "forward polar cap outer ring (>180 deg) remains untouched (5 verts)"
    );
  }

  t.end();
});

test("turf-buffer -- Audit #135-1 symmetric sibling hole mirroring inside >180 deg polar outer rings", (t) => {
  const rad = Math.PI / 180;
  const R = 6371008.8;
  const ringArea2d = (ring: GeoJSON.Position[]): number => {
    const [x0, y0] = ring[0];
    let s = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      s +=
        (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
        (ring[i + 1][0] - x0) * (ring[i][1] - y0);
    }
    return 0.5 * s;
  };
  const maxLonJump = (ring: GeoJSON.Position[]): number => {
    let m = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const d = Math.abs(ring[i + 1][0] - ring[i][0]);
      if (d > m) m = d;
    }
    return m;
  };
  const pointInRing = (
    px: number,
    py: number,
    ring: GeoJSON.Position[]
  ): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 2; i < ring.length - 1; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (
        yi > py !== yj > py &&
        px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
      ) {
        inside = !inside;
      }
    }
    return inside;
  };
  const segsCrossProper = (
    a: GeoJSON.Position,
    b: GeoJSON.Position,
    c: GeoJSON.Position,
    d: GeoJSON.Position
  ): boolean => {
    const cr = (
      p: GeoJSON.Position,
      q: GeoJSON.Position,
      r: GeoJSON.Position
    ) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const o1 = cr(a, b, c);
    const o2 = cr(a, b, d);
    const o3 = cr(c, d, a);
    const o4 = cr(c, d, b);
    return (
      ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
      ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
    );
  };
  const countHoleCrossings = (elig: GeoJSON.Position[][]): number => {
    let n = 0;
    for (let a = 0; a < elig.length; a++) {
      for (let b = a + 1; b < elig.length; b++) {
        for (let i = 0; i < elig[a].length - 1; i++) {
          for (let j = 0; j < elig[b].length - 1; j++) {
            if (
              segsCrossProper(
                elig[a][i],
                elig[a][i + 1],
                elig[b][j],
                elig[b][j + 1]
              )
            ) {
              n++;
            }
          }
        }
      }
    }
    return n;
  };
  const ysAtLon = (ring: GeoJSON.Position[], lon: number): number[] => {
    const ys: number[] = [];
    for (let i = 0; i < ring.length - 1; i++) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[i + 1];
      if (x1 !== x2 && ((x1 <= lon && lon <= x2) || (x2 <= lon && lon <= x1))) {
        ys.push(y1 + ((lon - x1) / (x2 - x1)) * (y2 - y1));
      }
    }
    return ys;
  };
  const maxGapDeg = (
    ra: GeoJSON.Position[],
    rb: GeoJSON.Position[],
    lo: number,
    hi: number
  ): number => {
    let best = 0;
    for (let k = 1; k < 100; k++) {
      const lon = lo + ((hi - lo) * k) / 100;
      const ya = ysAtLon(ra, lon);
      const yb = ysAtLon(rb, lon);
      if (ya.length === 0 || yb.length === 0) continue;
      let d = Infinity;
      for (const a of ya) {
        for (const b of yb) d = Math.min(d, Math.abs(a - b));
      }
      if (d > best) best = d;
    }
    return best;
  };
  const slitAreaKm2 = (
    ra: GeoJSON.Position[],
    rb: GeoJSON.Position[]
  ): number => {
    const xs = Array.from(
      new Set([...ra, ...rb].map((p) => Math.round(p[0] * 1e6) / 1e6))
    ).sort((a, b) => a - b);
    let area = 0;
    for (let k = 0; k < xs.length - 1; k++) {
      const xm = 0.5 * (xs[k] + xs[k + 1]);
      const ya = ysAtLon(ra, xm);
      const yb = ysAtLon(rb, xm);
      if (ya.length === 0 || yb.length === 0) continue;
      let best = Infinity;
      let yLo = 0;
      let yHi = 0;
      for (const a of ya) {
        for (const b of yb) {
          const d = Math.abs(a - b);
          if (d < best) {
            best = d;
            yLo = Math.min(a, b);
            yHi = Math.max(a, b);
          }
        }
      }
      area +=
        ((xs[k + 1] - xs[k]) *
          rad *
          (Math.sin(yHi * rad) - Math.sin(yLo * rad)) *
          R *
          R) /
        1e6;
    }
    return area;
  };
  const mirrorS = (mls: GeoJSON.MultiLineString): GeoJSON.MultiLineString => ({
    type: "MultiLineString",
    coordinates: mls.coordinates.map((l) => l.map(([x, y]) => [x, -y])),
  });
  const shiftLon = (
    mls: GeoJSON.MultiLineString,
    delta: number
  ): GeoJSON.MultiLineString => ({
    type: "MultiLineString",
    coordinates: mls.coordinates.map((l) =>
      l.map(([x, y]) => {
        let v = ((((x + delta + 180) % 360) + 360) % 360) - 180;
        if (v === -180 && x + delta > 0) v = 180;
        return [v, y];
      })
    ),
  });

  const polarClean: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [
      [
        [-120, 60],
        [0, 60],
        [120, 60],
        [-120, 60],
      ],
      [
        [-70, 78],
        [70, 78],
        [0, 85],
        [-70, 78],
      ],
      [
        [-70, 78],
        [70, 78],
        [0, 74],
        [-70, 78],
      ],
      [
        [0, 60],
        [0, 74],
      ],
    ],
  };
  const polar78: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [
      [
        [-120, 70],
        [0, 70],
        [120, 70],
        [-120, 70],
      ],
      [
        [-70, 78],
        [70, 78],
        [0, 86],
        [-70, 78],
      ],
      [
        [-70, 78],
        [70, 78],
        [0, 74],
        [-70, 78],
      ],
      [
        [0, 70],
        [0, 74],
      ],
    ],
  };

  // 1. polarClean (North & South, r=10m): eliminates 291.8 km / ~407k km2 false-filled gap
  for (const [label, geom, probe, lo, hi] of [
    ["polarClean North", polarClean, [35, 83], -69, 69],
    ["polarClean South", mirrorS(polarClean), [35, -83], -69, 69],
    [
      "polarClean +105 deg near-AM",
      shiftLon(polarClean, 105),
      [140, 83],
      36,
      174,
    ],
    [
      "polarClean -90 rotated +180 deg",
      shiftLon(shiftLon(polarClean, -90), 180),
      [125, 83],
      21,
      159,
    ],
  ] as const) {
    const out = buffer(geom, 10, { units: "meters" });
    t.equal(out?.geometry.type, "Polygon", `135-1 ${label} returns Polygon`);
    if (out && out.geometry.type === "Polygon") {
      const elig = out.geometry.coordinates
        .slice(1)
        .filter((r) => maxLonJump(r) <= 180);
      t.equal(elig.length, 2, `135-1 ${label} preserves 2 <=180 deg holes`);
      t.true(
        elig.every((r) => ringArea2d(r) < 0),
        `135-1 ${label} keeps CW winding on all <=180 deg holes`
      );
      t.equal(
        countHoleCrossings(elig),
        0,
        `135-1 ${label} has 0 inter-hole crossings`
      );
      const gap = maxGapDeg(elig[0], elig[1], lo, hi);
      t.true(
        gap < 0.005,
        `135-1 ${label} max gap (${gap.toFixed(4)} deg) stays tight (< 0.005 deg)`
      );
      const slit = slitAreaKm2(elig[0], elig[1]);
      t.true(
        slit < 100,
        `135-1 ${label} shared-ribbon slit area (${slit.toFixed(1)} km2) stays tight (< 100 km2)`
      );
      t.true(
        elig.some((r) => pointInRing(probe[0], probe[1], r)),
        `135-1 ${label} probe [${probe.join(", ")}] sits strictly inside a hole`
      );
    }
  }

  // +180 deg wrapped polarClean (all holes cross antimeridian >180 deg) remains safe
  const pcAm = buffer(shiftLon(polarClean, 180), 10, { units: "meters" });
  t.equal(
    pcAm?.geometry.type === "Polygon" ? pcAm.geometry.coordinates.length : 0,
    4,
    "135-1 polarClean +180 deg wrapped across antimeridian preserves all 4 rings"
  );

  // 2. polar78 (North & South, r=10m): eliminates 5.9837 deg / 668 km false-filled crescent
  for (const [label, geom, probe] of [
    ["polar78 North", polar78, [0, 82]],
    ["polar78 South", mirrorS(polar78), [0, -82]],
  ] as const) {
    const out = buffer(geom, 10, { units: "meters" });
    t.equal(out?.geometry.type, "Polygon", `135-1 ${label} returns Polygon`);
    if (out && out.geometry.type === "Polygon") {
      const elig = out.geometry.coordinates
        .slice(1)
        .filter((r) => maxLonJump(r) <= 180);
      t.true(
        elig.every((r) => ringArea2d(r) < 0),
        `135-1 ${label} keeps CW winding on all <=180 deg holes`
      );
      t.equal(
        countHoleCrossings(elig),
        0,
        `135-1 ${label} has 0 inter-hole crossings`
      );
      const wide = elig.filter(
        (r) =>
          Math.max(...r.map((p) => p[0])) - Math.min(...r.map((p) => p[0])) >
          100
      );
      t.equal(wide.length, 2, `135-1 ${label} has 2 wide sibling holes`);
      const gap = maxGapDeg(wide[0], wide[1], -65, 65);
      t.true(
        gap < 0.005,
        `135-1 ${label} wide sibling gap (${gap.toFixed(4)} deg) stays tight (< 0.005 deg)`
      );
      t.true(
        elig.some((r) => pointInRing(probe[0], probe[1], r)),
        `135-1 ${label} probe [${probe.join(", ")}] sits strictly inside a hole`
      );
    }
  }

  // 3. 3-hole sibling chain (North & South, r=10m) and >4x-ratio diagonal fan
  const polar3HoleChain: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [
      [
        [-120, 60],
        [0, 60],
        [120, 60],
        [-120, 60],
      ],
      [
        [-70, 78],
        [70, 78],
        [0, 85],
        [-70, 78],
      ],
      [
        [-70, 78],
        [70, 78],
        [70, 76],
        [-70, 76],
        [-70, 78],
      ],
      [
        [-70, 76],
        [70, 76],
        [0, 72],
        [-70, 76],
      ],
      [
        [0, 60],
        [0, 72],
      ],
    ],
  };
  for (const [label, geom, rM, probe] of [
    ["3-hole chain North r=10m", polar3HoleChain, 10, [35, 83]],
    ["3-hole chain North r=0.1m", polar3HoleChain, 0.1, [35, 83]],
    ["3-hole chain North r=0.01m", polar3HoleChain, 0.01, [35, 83]],
    ["3-hole chain South r=10m", mirrorS(polar3HoleChain), 10, [35, -83]],
    ["3-hole chain South r=0.01m", mirrorS(polar3HoleChain), 0.01, [35, -83]],
  ] as const) {
    const out = buffer(geom, rM, { units: "meters" });
    t.equal(out?.geometry.type, "Polygon", `135-1 ${label} returns Polygon`);
    if (out && out.geometry.type === "Polygon") {
      const totalVerts = out.geometry.coordinates.reduce(
        (acc, r) => acc + r.length,
        0
      );
      t.true(
        totalVerts < 500,
        `135-1 ${label} total vertices (${totalVerts}) stays compact (< 500, no non-adjacent cascade)`
      );
      const elig = out.geometry.coordinates
        .slice(1)
        .filter((r) => maxLonJump(r) <= 180);
      t.equal(elig.length, 3, `135-1 ${label} preserves 3 <=180 deg holes`);
      t.true(
        elig.every((r) => ringArea2d(r) < 0),
        `135-1 ${label} keeps CW winding on all 3 holes`
      );
      t.equal(
        countHoleCrossings(elig),
        0,
        `135-1 ${label} has 0 inter-hole crossings`
      );
      t.true(
        elig.some((r) => pointInRing(probe[0], probe[1], r)),
        `135-1 ${label} probe [${probe.join(", ")}] sits strictly inside a hole`
      );
    }
  }

  // Tight >4x edge-ratio sliver (apex 85.5 just below 85.67 great circle): Option B tight-dp mirroring
  const ultraSliver855: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [
      polarClean.coordinates[0],
      [
        [-70, 78],
        [70, 78],
        [0, 85.5],
        [-70, 78],
      ],
      polarClean.coordinates[2],
      polarClean.coordinates[3],
    ],
  };
  for (const [label, geom, probe] of [
    ["ultraSliver855 North", ultraSliver855, [35, 83.5]],
    ["ultraSliver855 South", mirrorS(ultraSliver855), [35, -83.5]],
  ] as const) {
    const out = buffer(geom, 10, { units: "meters" });
    t.equal(out?.geometry.type, "Polygon", `135-1 ${label} returns Polygon`);
    if (out && out.geometry.type === "Polygon") {
      const elig = out.geometry.coordinates
        .slice(1)
        .filter((r) => maxLonJump(r) <= 180);
      t.equal(elig.length, 2, `135-1 ${label} preserves 2 <=180 deg holes`);
      t.true(
        elig.every((r) => ringArea2d(r) < 0),
        `135-1 ${label} keeps CW winding on both holes`
      );
      t.equal(
        countHoleCrossings(elig),
        0,
        `135-1 ${label} has 0 inter-hole crossings`
      );
      const gap = maxGapDeg(elig[0], elig[1], -69, 69);
      t.true(
        gap < 0.005,
        `135-1 ${label} >4x-ratio sibling gap (${gap.toFixed(4)} deg) stays tight (< 0.005 deg)`
      );
      t.true(
        elig.some((r) => pointInRing(probe[0], probe[1], r)),
        `135-1 ${label} probe [${probe.join(", ")}] sits strictly inside a hole`
      );
    }
  }

  // 4. Joint-repair crossing variant inside >180 deg polar outer ring (r=10m)
  const polarCrossTight: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [
      [
        [-120, 70],
        [0, 70],
        [120, 70],
        [-120, 70],
      ],
      [
        [-80, 78],
        [80, 78],
        [0, 82],
        [-80, 78],
      ],
      [
        [-80, 78],
        [80, 78],
        [0, 77],
        [-80, 78],
      ],
      [
        [0, 70],
        [0, 77],
      ],
    ],
  };
  const pctOut = buffer(polarCrossTight, 10, { units: "meters" });
  t.equal(
    pctOut?.geometry.type,
    "Polygon",
    "135-1 joint-repair crossing variant returns Polygon"
  );
  if (pctOut && pctOut.geometry.type === "Polygon") {
    const elig = pctOut.geometry.coordinates
      .slice(1)
      .filter((r) => maxLonJump(r) <= 180);
    t.true(
      elig.every((r) => ringArea2d(r) < 0),
      "135-1 joint-repair crossing variant keeps CW winding on all holes"
    );
    t.equal(
      countHoleCrossings(elig),
      0,
      "135-1 joint-repair crossing variant has 0 inter-hole crossings"
    );
    const wide = elig.filter(
      (r) =>
        Math.max(...r.map((p) => p[0])) - Math.min(...r.map((p) => p[0])) > 120
    );
    t.equal(
      wide.length,
      2,
      "135-1 joint-repair crossing variant has 2 wide sibling holes"
    );
    const gap = maxGapDeg(wide[0], wide[1], -72, 72);
    t.true(
      gap < 0.005,
      `135-1 joint-repair crossing gap (${gap.toFixed(4)} deg) stays tight (< 0.005 deg)`
    );
  }

  // 5. Micro-radius budget overflow inside >180 deg polar outer ring never drops or flips holes
  const ovfPolar = buffer(polarClean, 1e-8, { units: "meters" });
  t.equal(
    ovfPolar?.geometry.type === "Polygon"
      ? ovfPolar.geometry.coordinates.length
      : 0,
    4,
    "135-1 polarClean r=1e-8m budget-overflow keeps all 4 rings without dropping holes"
  );
  if (ovfPolar && ovfPolar.geometry.type === "Polygon") {
    const elig = ovfPolar.geometry.coordinates
      .slice(1)
      .filter((r) => maxLonJump(r) <= 180);
    t.equal(
      elig.length,
      2,
      "135-1 polarClean r=1e-8m preserves both <=180 deg holes"
    );
    t.true(
      elig.every((r) => ringArea2d(r) < 0),
      "135-1 polarClean r=1e-8m keeps CW winding on both <=180 deg holes"
    );
  }

  // 6. Audit #154-A: >4x edge-ratio ribbons at km radii (ultraSliver855 r=5km, polarClean r=20km, ultraSliver3Hole r=5km)
  const ultraSliver3Hole: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [
      polar3HoleChain.coordinates[0],
      ultraSliver855.coordinates[1],
      polar3HoleChain.coordinates[2],
      polar3HoleChain.coordinates[3],
      polar3HoleChain.coordinates[4],
    ],
  };
  for (const [label, geom, rKm, expHoles, maxGap, maxSlit] of [
    ["ultraSliver855 North r=5km", ultraSliver855, 5, 2, 0.3, 30000],
    ["ultraSliver855 South r=5km", mirrorS(ultraSliver855), 5, 2, 0.3, 30000],
    ["polarClean North r=20km", polarClean, 20, 2, 0.7, 80000],
    ["polarClean South r=20km", mirrorS(polarClean), 20, 2, 0.7, 80000],
    ["ultraSliver3Hole North r=5km", ultraSliver3Hole, 5, 3, 0.3, 30000],
    [
      "ultraSliver3Hole South r=5km",
      mirrorS(ultraSliver3Hole),
      5,
      3,
      0.3,
      30000,
    ],
  ] as const) {
    const out = buffer(geom, rKm, { units: "kilometers" });
    t.equal(out?.geometry.type, "Polygon", `154-A ${label} returns Polygon`);
    if (out && out.geometry.type === "Polygon") {
      const totalVerts = out.geometry.coordinates.reduce(
        (acc, r) => acc + r.length,
        0
      );
      t.true(
        totalVerts < 500,
        `154-A ${label} total vertices (${totalVerts}) stays compact (< 500)`
      );
      const elig = out.geometry.coordinates
        .slice(1)
        .filter((r) => maxLonJump(r) <= 180);
      t.equal(
        elig.length,
        expHoles,
        `154-A ${label} preserves ${expHoles} <=180 deg holes`
      );
      t.true(
        elig.every((r) => ringArea2d(r) < 0),
        `154-A ${label} keeps CW winding on all holes`
      );
      t.equal(
        countHoleCrossings(elig),
        0,
        `154-A ${label} has 0 inter-hole crossings`
      );
      const byLat = elig
        .slice()
        .sort(
          (a, b) =>
            Math.max(...b.map((p) => Math.abs(p[1]))) -
            Math.max(...a.map((p) => Math.abs(p[1])))
        );
      const lo =
        Math.max(
          Math.min(...byLat[0].map((p) => p[0])),
          Math.min(...byLat[1].map((p) => p[0]))
        ) + 1;
      const hi =
        Math.min(
          Math.max(...byLat[0].map((p) => p[0])),
          Math.max(...byLat[1].map((p) => p[0]))
        ) - 1;
      const gap = maxGapDeg(byLat[0], byLat[1], lo, hi);
      const slit = slitAreaKm2(byLat[0], byLat[1]);
      t.true(
        gap < maxGap,
        `154-A ${label} sibling gap (${gap.toFixed(4)} deg) < ${maxGap} deg`
      );
      t.true(
        slit < maxSlit,
        `154-A ${label} slit area (${slit.toFixed(0)} km2) < ${maxSlit} km2`
      );
    }
  }

  // Intervening-hole & back-to-back far-edge blocking guards prevent cross-hole cascades at r=0.01m
  const polar3HoleChain84: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [
      polar3HoleChain.coordinates[0],
      [
        [-70, 78],
        [70, 78],
        [0, 84],
        [-70, 78],
      ],
      polar3HoleChain.coordinates[2],
      polar3HoleChain.coordinates[3],
      polar3HoleChain.coordinates[4],
    ],
  };
  const polar2RectStack: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [
      polarClean.coordinates[0],
      [
        [-70, 78],
        [70, 78],
        [70, 82],
        [-70, 82],
        [-70, 78],
      ],
      [
        [-70, 74],
        [70, 74],
        [70, 78],
        [-70, 78],
        [-70, 74],
      ],
      [
        [-70, 82],
        [70, 82],
        [0, 86.5],
        [-70, 82],
      ],
      [
        [0, 60],
        [0, 74],
      ],
    ],
  };
  for (const [label, geom] of [
    ["polar3HoleChain84 r=0.01m", polar3HoleChain84],
    ["polar2RectStack r=0.01m", polar2RectStack],
  ] as const) {
    const out = buffer(geom, 0.01, { units: "meters" });
    t.equal(out?.geometry.type, "Polygon", `154-A ${label} returns Polygon`);
    if (out && out.geometry.type === "Polygon") {
      const totalVerts = out.geometry.coordinates.reduce(
        (acc, r) => acc + r.length,
        0
      );
      t.true(
        totalVerts < 500,
        `154-A ${label} total vertices (${totalVerts}) avoids cross-hole cascade (< 500)`
      );
      const elig = out.geometry.coordinates
        .slice(1)
        .filter((r) => maxLonJump(r) <= 180);
      t.equal(
        countHoleCrossings(elig),
        0,
        `154-A ${label} has 0 inter-hole crossings`
      );
    }
  }

  // 7. Audit #154-B: individually valid non-crossing Arctic T-junction holes still run mirrorFlat
  const polarTJunction: GeoJSON.MultiLineString = {
    type: "MultiLineString",
    coordinates: [
      polarClean.coordinates[0],
      [
        [-70, 78],
        [70, 78],
        [0, 88],
        [-70, 78],
      ],
      [
        [0, 85.6881],
        [0, 88],
      ],
      polarClean.coordinates[2],
      polarClean.coordinates[3],
    ],
  };
  for (const [label, geom, rVal, units, maxGap, maxSlit] of [
    ["polarTJunction North r=1km", polarTJunction, 1, "kilometers", 0.1, 15000],
    [
      "polarTJunction South r=1km",
      mirrorS(polarTJunction),
      1,
      "kilometers",
      0.1,
      15000,
    ],
    ["polarTJunction North r=10m", polarTJunction, 10, "meters", 0.01, 500],
  ] as const) {
    const out = buffer(geom, rVal, { units });
    t.equal(out?.geometry.type, "Polygon", `154-B ${label} returns Polygon`);
    if (out && out.geometry.type === "Polygon") {
      const elig = out.geometry.coordinates
        .slice(1)
        .filter((r) => maxLonJump(r) <= 180);
      t.equal(elig.length, 3, `154-B ${label} preserves 3 <=180 deg holes`);
      t.true(
        elig.every((r) => ringArea2d(r) < 0),
        `154-B ${label} keeps CW winding on all 3 holes`
      );
      t.equal(
        countHoleCrossings(elig),
        0,
        `154-B ${label} has 0 inter-hole crossings`
      );
      const span = (r: GeoJSON.Position[]) =>
        Math.max(...r.map((p) => p[0])) - Math.min(...r.map((p) => p[0]));
      const wide = elig.find((r) => span(r) > 100)!;
      const halves = elig.filter((r) => span(r) <= 100);
      t.equal(halves.length, 2, `154-B ${label} has 2 half-span upper holes`);
      const gap = Math.max(
        ...halves.map((h) =>
          maxGapDeg(
            h,
            wide,
            Math.min(...h.map((p) => p[0])) + 1,
            Math.max(...h.map((p) => p[0])) - 1
          )
        )
      );
      const slit = halves.reduce((acc, h) => acc + slitAreaKm2(h, wide), 0);
      t.true(
        gap < maxGap,
        `154-B ${label} T-junction gap (${gap.toFixed(4)} deg) < ${maxGap} deg`
      );
      t.true(
        slit < maxSlit,
        `154-B ${label} T-junction slit (${slit.toFixed(0)} km2) < ${maxSlit} km2`
      );
    }
  }

  t.end();
});
