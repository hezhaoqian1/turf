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
    t.equal(
      buffer(shiftRect(lon0, 0.2, 0.2), 10000, {
        units: "kilometers",
        steps: 1,
      }),
      undefined,
      `coarse steps=1 tiny square at lon0=${lon0} + 10000 km returns undefined`
    );
    t.equal(
      buffer(shiftRect(lon0, 0.2, 0.2), 10000, {
        units: "kilometers",
        steps: 8,
      }),
      undefined,
      `steps=8 tiny square at lon0=${lon0} + 10000 km returns undefined`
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
  const nearPoleBipolar = buffer(
    {
      type: "LineString",
      coordinates: [
        [0, -89],
        [0, touchLat + 1e-5],
      ],
    },
    1000,
    { units: "kilometers", steps: 16 }
  );
  t.equal(
    nearPoleBipolar,
    undefined,
    "LineString crossing 1.1 m past North Pole (enclosing both poles) returns undefined"
  );
  for (const lon0 of allLongitudes) {
    t.equal(
      buffer(
        {
          type: "LineString",
          coordinates: [
            [lon0, -85],
            [lon0, 85],
          ],
        },
        1000,
        { units: "kilometers", steps: 16 }
      ),
      undefined,
      `bipolar LineString at lon0=${lon0} [-85..85] + 1000 km returns undefined`
    );
  }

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

test("turf-buffer -- Audit #65-1 non-antimeridian wide mid-latitude output chord repair", (t) => {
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
  const segsProperlyCross = (
    a: GeoJSON.Position,
    b: GeoJSON.Position,
    c: GeoJSON.Position,
    d: GeoJSON.Position
  ): boolean => {
    const orient = (
      p: GeoJSON.Position,
      q: GeoJSON.Position,
      r: GeoJSON.Position
    ): number => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const o1 = orient(a, b, c);
    const o2 = orient(a, b, d);
    const o3 = orient(c, d, a);
    const o4 = orient(c, d, b);
    return (
      ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
      ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
    );
  };
  const isSimpleRing = (ring: GeoJSON.Position[]): boolean => {
    const n = ring.length - 1;
    for (let i = 0; i < n; i++) {
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        if (segsProperlyCross(ring[i], ring[i + 1], ring[j], ring[j + 1])) {
          return false;
        }
      }
    }
    return true;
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

  // Non-polar mid-latitude inputs whose buffered AEQD chords exceed 180 deg across lon0
  // without crossing +/-180 deg or enclosing a pole must repair to simple CCW outer + CW hole.
  const nonPolarCases: Array<[string, GeoJSON.Geometry, number, number]> = [
    [
      "loop45 r=100km",
      deepFreeze({
        type: "LineString",
        coordinates: [
          [-89, 45],
          [89, 45],
          [0, 70],
          [-89, 45],
        ],
      }),
      100,
      2,
    ],
    [
      "loop60_lon40 r=150km",
      deepFreeze({
        type: "LineString",
        coordinates: [
          [-49, 60],
          [129, 60],
          [40, 75],
          [-49, 60],
        ],
      }),
      150,
      2,
    ],
    [
      "openL r=150km",
      deepFreeze({
        type: "LineString",
        coordinates: [
          [-89, 60],
          [89, 60],
          [0, 72],
        ],
      }),
      150,
      1,
    ],
    [
      "wide95_45N r=50km (both outer & hole >180 deg)",
      deepFreeze({
        type: "LineString",
        coordinates: [
          [-95, 45],
          [95, 45],
          [0, 65],
          [-95, 45],
        ],
      }),
      50,
      2,
    ],
    [
      "loopS45 southern mirror r=100km",
      deepFreeze({
        type: "LineString",
        coordinates: [
          [-89, -45],
          [89, -45],
          [0, -70],
          [-89, -45],
        ],
      }),
      100,
      2,
    ],
    [
      "holed mid-latitude Polygon expanding past 180 deg r=150km",
      deepFreeze({
        type: "Polygon",
        coordinates: [
          [
            [-89, 45],
            [89, 45],
            [89, 65],
            [-89, 65],
            [-89, 45],
          ],
          [
            [-40, 50],
            [-40, 60],
            [40, 60],
            [40, 50],
            [-40, 50],
          ],
        ],
      }),
      150,
      2,
    ],
  ];

  for (const [label, geom, radKm, expectedRings] of nonPolarCases) {
    const out = buffer(geom, radKm, { units: "kilometers", steps: 8 });
    t.equal(
      out?.geometry.type === "Polygon" ? out.geometry.coordinates.length : 0,
      expectedRings,
      `${label}: returns ${expectedRings}-ring Polygon`
    );
    if (out && out.geometry.type === "Polygon") {
      const rings = out.geometry.coordinates;
      t.true(
        maxLonJump(rings[0]) <= 180,
        `${label}: outer ring maxLonJump <= 180`
      );
      t.true(
        signedArea2d(rings[0]) > 0,
        `${label}: outer ring keeps CCW winding`
      );
      t.true(isSimpleRing(rings[0]), `${label}: outer ring is simple`);
      for (let h = 1; h < rings.length; h++) {
        t.true(
          maxLonJump(rings[h]) <= 180,
          `${label}: hole[${h - 1}] maxLonJump <= 180`
        );
        t.true(
          signedArea2d(rings[h]) < 0,
          `${label}: hole[${h - 1}] keeps CW winding`
        );
        t.true(isSimpleRing(rings[h]), `${label}: hole[${h - 1}] is simple`);
      }
    }
  }

  // MultiPolygon output with two wide non-antimeridian members (holed N-hemi + open S-hemi)
  const wideMls: GeoJSON.MultiLineString = deepFreeze({
    type: "MultiLineString",
    coordinates: [
      [
        [-95, 45],
        [95, 45],
        [0, 75],
        [-95, 45],
      ],
      [
        [-89, -45],
        [89, -45],
        [0, -65],
      ],
    ],
  });
  const wideMpOut = buffer(wideMls, 80, { units: "kilometers", steps: 8 });
  t.equal(
    wideMpOut?.geometry.type === "MultiPolygon"
      ? wideMpOut.geometry.coordinates.length
      : 0,
    2,
    "wide MultiLineString r=80km returns 2-member MultiPolygon"
  );
  if (wideMpOut && wideMpOut.geometry.type === "MultiPolygon") {
    let totalHoles = 0;
    for (let i = 0; i < wideMpOut.geometry.coordinates.length; i++) {
      const rings = wideMpOut.geometry.coordinates[i];
      totalHoles += rings.length - 1;
      t.true(
        maxLonJump(rings[0]) <= 180 &&
          signedArea2d(rings[0]) > 0 &&
          isSimpleRing(rings[0]),
        `wideMpOut member[${i}] outer ring is <=180, simple, and CCW`
      );
      for (let h = 1; h < rings.length; h++) {
        t.true(
          maxLonJump(rings[h]) <= 180 &&
            signedArea2d(rings[h]) < 0 &&
            isSimpleRing(rings[h]),
          `wideMpOut member[${i}] hole[${h - 1}] is <=180, simple, and CW`
        );
      }
    }
    t.equal(totalHoles, 1, "wideMpOut preserves interior hole in holed member");
  }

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

  t.end();
});

test("turf-buffer -- Audit #5 CRITICAL-1 wide (>180 deg) non-antimeridian polygon winding, holes, and MultiPolygon repair", (t) => {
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
  const segsProperlyCross = (
    a: GeoJSON.Position,
    b: GeoJSON.Position,
    c: GeoJSON.Position,
    d: GeoJSON.Position
  ): boolean => {
    const orient = (
      p: GeoJSON.Position,
      q: GeoJSON.Position,
      r: GeoJSON.Position
    ): number => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const o1 = orient(a, b, c);
    const o2 = orient(a, b, d);
    const o3 = orient(c, d, a);
    const o4 = orient(c, d, b);
    return (
      ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
      ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
    );
  };
  const isSimpleRing = (ring: GeoJSON.Position[]): boolean => {
    const n = ring.length - 1;
    for (let i = 0; i < n; i++) {
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        if (segsProperlyCross(ring[i], ring[i + 1], ring[j], ring[j + 1])) {
          return false;
        }
      }
    }
    return true;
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
  const assertValidPlanarPoly = (
    rings: GeoJSON.Position[][],
    expectedRingCount: number,
    label: string
  ) => {
    t.equal(
      rings.length,
      expectedRingCount,
      `${label}: has ${expectedRingCount} ring(s)`
    );
    t.true(maxLonJump(rings[0]) <= 180, `${label}: outer maxLonJump <= 180`);
    t.true(signedArea2d(rings[0]) > 0, `${label}: outer ring is CCW (> 0)`);
    t.true(isSimpleRing(rings[0]), `${label}: outer ring is simple`);
    for (let h = 1; h < rings.length; h++) {
      t.true(
        maxLonJump(rings[h]) <= 180,
        `${label}: hole[${h - 1}] maxLonJump <= 180`
      );
      t.true(
        signedArea2d(rings[h]) < 0,
        `${label}: hole[${h - 1}] is CW (< 0)`
      );
      t.true(isSimpleRing(rings[h]), `${label}: hole[${h - 1}] is simple`);
    }
  };

  // Reproducer 1: Wide Arctic rectangle [-100..100, 75..82] must keep CCW outer and stay simple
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
  for (const rad of [0, 10, -1, -100]) {
    const out = buffer(repro1, rad, { units: "kilometers", steps: 8 });
    t.assert(
      out && out.geometry.type === "Polygon",
      `repro1 r=${rad}km returns Polygon`
    );
    if (out && out.geometry.type === "Polygon") {
      assertValidPlanarPoly(out.geometry.coordinates, 1, `repro1 r=${rad}km`);
    }
  }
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

  // Reproducer 2a (Arctic cliff >180 deg) & 2b (Tropical >180 deg) preserve interior holes across r=0, +10, -1 km
  const repro2a: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-90.5, 75],
        [90.5, 75],
        [90.5, 82],
        [-90.5, 82],
        [-90.5, 75],
      ],
      [
        [-10, 76],
        [-10, 81],
        [10, 81],
        [10, 76],
        [-10, 76],
      ],
    ],
  });
  const repro2b: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-130, 15],
        [130, 15],
        [130, 25],
        [-130, 25],
        [-130, 15],
      ],
      [
        [-10, 17],
        [-10, 23],
        [10, 23],
        [10, 17],
        [-10, 17],
      ],
    ],
  });
  for (const [label, geom] of [
    ["repro2a Arctic 181deg", repro2a],
    ["repro2b Tropical 260deg", repro2b],
  ] as const) {
    for (const rad of [0, 10, -1]) {
      const out = buffer(geom, rad, { units: "kilometers", steps: 8 });
      t.assert(
        out && out.geometry.type === "Polygon",
        `${label} r=${rad}km returns Polygon`
      );
      if (out && out.geometry.type === "Polygon") {
        assertValidPlanarPoly(
          out.geometry.coordinates,
          2,
          `${label} r=${rad}km`
        );
      }
    }
  }

  // Pole-crossing cliff without hole (half=91.0, 91.5 deg) must not collapse under -5km erosion
  for (const half of [91.0, 91.5, 92.0]) {
    const cliffPoly: GeoJSON.Polygon = deepFreeze({
      type: "Polygon",
      coordinates: [
        [
          [-half, 75],
          [half, 75],
          [half, 82],
          [-half, 82],
          [-half, 75],
        ],
      ],
    });
    for (const rad of [0, 10, -5]) {
      const out = buffer(cliffPoly, rad, { units: "kilometers", steps: 8 });
      t.assert(
        out && out.geometry.type === "Polygon",
        `cliff half=${half} r=${rad}km returns valid Polygon`
      );
      if (out && out.geometry.type === "Polygon") {
        assertValidPlanarPoly(
          out.geometry.coordinates,
          1,
          `cliff half=${half} r=${rad}km`
        );
      }
    }
  }

  // Reproducer 3: MultiPolygon with wide Arctic member + equatorial member stays valid and CCW
  const repro3: GeoJSON.MultiPolygon = deepFreeze({
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [-100, 75],
          [100, 75],
          [100, 82],
          [-100, 82],
          [-100, 75],
        ],
      ],
      [
        [
          [0, 0],
          [5, 0],
          [5, 5],
          [0, 5],
          [0, 0],
        ],
      ],
    ],
  });
  for (const rad of [0, 10, -1]) {
    const out = buffer(repro3, rad, { units: "kilometers", steps: 8 });
    t.equal(
      out?.geometry.type === "MultiPolygon"
        ? out.geometry.coordinates.length
        : 0,
      2,
      `repro3 r=${rad}km returns 2-member MultiPolygon`
    );
    if (out && out.geometry.type === "MultiPolygon") {
      for (let i = 0; i < out.geometry.coordinates.length; i++) {
        assertValidPlanarPoly(
          out.geometry.coordinates[i],
          1,
          `repro3 r=${rad}km member[${i}]`
        );
      }
    }
  }

  // Southern hemisphere mirrors, multiple holes, wide >180 deg hole, and wide trapezoid
  const southernHoled: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-100, -82],
        [100, -82],
        [100, -75],
        [-100, -75],
        [-100, -82],
      ],
      [
        [-10, -81],
        [-10, -76],
        [10, -76],
        [10, -81],
        [-10, -81],
      ],
    ],
  });
  const multiHoleWide: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-120, 70],
        [120, 70],
        [120, 84],
        [-120, 84],
        [-120, 70],
      ],
      [
        [-80, 72],
        [-80, 82],
        [-40, 82],
        [-40, 72],
        [-80, 72],
      ],
      [
        [-10, 72],
        [-10, 82],
        [10, 82],
        [10, 72],
        [-10, 72],
      ],
      [
        [40, 72],
        [40, 82],
        [80, 82],
        [80, 72],
        [40, 72],
      ],
    ],
  });
  const wideHoleInWide: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-120, 60],
        [120, 60],
        [120, 80],
        [-120, 80],
        [-120, 60],
      ],
      [
        [-100, 65],
        [-100, 75],
        [100, 75],
        [100, 65],
        [-100, 65],
      ],
    ],
  });
  const wideTrapHoled: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-100, 75],
        [100, 75],
        [80, 82],
        [-80, 82],
        [-100, 75],
      ],
      [
        [-10, 76],
        [-10, 81],
        [10, 81],
        [10, 76],
        [-10, 76],
      ],
    ],
  });
  for (const [label, geom, ringsExpected] of [
    ["southernHoled", southernHoled, 2],
    ["multiHoleWide", multiHoleWide, 4],
    ["wideHoleInWide", wideHoleInWide, 2],
    ["wideTrapHoled", wideTrapHoled, 2],
  ] as const) {
    for (const rad of [0, 10, -1]) {
      const out = buffer(geom, rad, { units: "kilometers", steps: 8 });
      t.assert(
        out && out.geometry.type === "Polygon",
        `${label} r=${rad}km returns Polygon`
      );
      if (out && out.geometry.type === "Polygon") {
        assertValidPlanarPoly(
          out.geometry.coordinates,
          ringsExpected,
          `${label} r=${rad}km`
        );
      }
    }
  }

  // MultiPolygon Step B: disjoint wide member whose bowed AEQD chord overlaps a northern sibling
  const mpStepBWide: GeoJSON.MultiPolygon = deepFreeze({
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [-90.5, 75],
          [90.5, 75],
          [90.5, 82],
          [-90.5, 82],
          [-90.5, 75],
        ],
      ],
      [
        [
          [-10, 83],
          [10, 83],
          [10, 88],
          [-10, 88],
          [-10, 83],
        ],
      ],
    ],
  });
  const mpStepBWideOut = buffer(mpStepBWide, 0, {
    units: "kilometers",
    steps: 8,
  });
  t.equal(
    mpStepBWideOut?.geometry.type === "MultiPolygon"
      ? mpStepBWideOut.geometry.coordinates.length
      : 0,
    2,
    "mpStepBWide r=0 stays 2-member disjoint MultiPolygon"
  );

  // High-vertex budget-overflow wide polygons exercise BOTH Stage-2 splitWideLonEdges tiers:
  // nTop=19850 overflows Stage 1 (20065 > 20000) and hits 10-deg split (19873 <= 20000);
  // nTop=19985 overflows both Stage 1 and 10-deg split (20008 > 20000) and hits 45-deg split (19993 <= 20000).
  for (const [label, nTop, expectedVerts] of [
    ["19850-vert 10-deg splitWideLonEdges", 19850, 19873],
    ["19985-vert 45-deg splitWideLonEdges", 19985, 19993],
  ] as const) {
    const hiRing: GeoJSON.Position[] = [
      [-100, 75],
      [100, 75],
    ];
    for (let i = 0; i <= nTop; i++) {
      hiRing.push([100 - (200 * i) / nTop, 82]);
    }
    hiRing.push([-100, 75]);
    const hiVertOut = buffer({ type: "Polygon", coordinates: [hiRing] }, 0, {
      units: "kilometers",
      steps: 8,
    });
    t.assert(
      hiVertOut &&
        hiVertOut.geometry.type === "Polygon" &&
        hiVertOut.geometry.coordinates[0].length === expectedVerts &&
        maxLonJump(hiVertOut.geometry.coordinates[0]) <= 180 &&
        signedArea2d(hiVertOut.geometry.coordinates[0]) > 0,
      `${label} repairs cleanly within 20000-vertex budget`
    );
  }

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

  // Blocker 2 regression: concave L-shaped wide planar polygon whose [0, 360) transform self-intersects
  // must NOT be misclassified as antimeridian; hole and CCW outer must survive across r = 0, +10, -1 km
  const concaveWideL: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-100, 75],
        [100, 75],
        [170, 75],
        [170, 88],
        [90, 88],
        [90, 76],
        [-100, 76],
        [-100, 75],
      ],
      [
        [110, 78],
        [110, 84],
        [150, 84],
        [150, 78],
        [110, 78],
      ],
    ],
  });
  for (const rad of [0, 10, -1]) {
    const out = buffer(concaveWideL, rad, { units: "kilometers", steps: 8 });
    t.assert(
      out && out.geometry.type === "Polygon",
      `concaveWideL r=${rad}km returns Polygon`
    );
    if (out && out.geometry.type === "Polygon") {
      assertValidPlanarPoly(
        out.geometry.coordinates,
        2,
        `concaveWideL r=${rad}km`
      );
    }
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

  // Finding #110-1: Subdivided wide (>180 deg) CW holes inside non-polar wide planar outer rings
  // must NOT be misclassified as polar-enclosing (NH bent, NH collinear, SH bent, and MultiPolygons)
  const nhSubdividedWideHole: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-120, 60],
        [120, 60],
        [120, 80],
        [-120, 80],
        [-120, 60],
      ],
      [
        [-100, 65],
        [-100, 75],
        [100, 75],
        [100, 65],
        [0, 66],
        [-100, 65],
      ],
    ],
  });
  const nhCollinearWideHole: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-120, 60],
        [120, 60],
        [120, 80],
        [-120, 80],
        [-120, 60],
      ],
      [
        [-100, 65],
        [-100, 75],
        [100, 75],
        [100, 65],
        [0, 65],
        [-100, 65],
      ],
    ],
  });
  const shSubdividedWideHole: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-120, -80],
        [120, -80],
        [120, -60],
        [-120, -60],
        [-120, -80],
      ],
      [
        [-100, -75],
        [-100, -65],
        [0, -66],
        [100, -65],
        [100, -75],
        [-100, -75],
      ],
    ],
  });
  const nhSubdividedOuterAndHole: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-120, 60],
        [120, 60],
        [120, 80],
        [0, 80],
        [-120, 80],
        [-120, 60],
      ],
      [
        [-100, 65],
        [-100, 75],
        [100, 75],
        [100, 65],
        [0, 66],
        [-100, 65],
      ],
    ],
  });
  const shSubdividedOuterAndHole: GeoJSON.Polygon = deepFreeze({
    type: "Polygon",
    coordinates: [
      [
        [-120, -80],
        [0, -80],
        [120, -80],
        [120, -60],
        [-120, -60],
        [-120, -80],
      ],
      [
        [-100, -75],
        [-100, -65],
        [0, -66],
        [100, -65],
        [100, -75],
        [-100, -75],
      ],
    ],
  });
  for (const [label, geom] of [
    ["nhSubdividedWideHole", nhSubdividedWideHole],
    ["nhCollinearWideHole", nhCollinearWideHole],
    ["shSubdividedWideHole", shSubdividedWideHole],
    ["nhSubdividedOuterAndHole", nhSubdividedOuterAndHole],
    ["shSubdividedOuterAndHole", shSubdividedOuterAndHole],
  ] as const) {
    for (const rad of [0, 10, -1]) {
      const out = buffer(geom, rad, { units: "kilometers", steps: 8 });
      t.assert(
        out && out.geometry.type === "Polygon",
        `${label} r=${rad}km returns Polygon`
      );
      if (out && out.geometry.type === "Polygon") {
        assertValidPlanarPoly(
          out.geometry.coordinates,
          2,
          `${label} r=${rad}km`
        );
      }
    }
  }

  const mpNhSubdividedWideHole: GeoJSON.MultiPolygon = deepFreeze({
    type: "MultiPolygon",
    coordinates: [
      nhSubdividedWideHole.coordinates,
      [
        [
          [-10, 83],
          [10, 83],
          [10, 88],
          [-10, 88],
          [-10, 83],
        ],
      ],
    ],
  });
  const mpShSubdividedWideHole: GeoJSON.MultiPolygon = deepFreeze({
    type: "MultiPolygon",
    coordinates: [
      shSubdividedWideHole.coordinates,
      [
        [
          [-10, -88],
          [10, -88],
          [10, -83],
          [-10, -83],
          [-10, -88],
        ],
      ],
    ],
  });
  for (const [label, mpGeom] of [
    ["mpNhSubdividedWideHole", mpNhSubdividedWideHole],
    ["mpShSubdividedWideHole", mpShSubdividedWideHole],
  ] as const) {
    for (const rad of [0, 10, -1]) {
      const out = buffer(mpGeom, rad, { units: "kilometers", steps: 8 });
      t.equal(
        out?.geometry.type === "MultiPolygon"
          ? out.geometry.coordinates.length
          : 0,
        2,
        `${label} r=${rad}km returns 2-member MultiPolygon`
      );
      if (out && out.geometry.type === "MultiPolygon") {
        const ringCounts = out.geometry.coordinates
          .map((poly) => poly.length)
          .sort((a, b) => a - b);
        t.deepEqual(
          ringCounts,
          [1, 2],
          `${label} r=${rad}km preserves holed wide member and disjoint sibling`
        );
        for (let i = 0; i < out.geometry.coordinates.length; i++) {
          assertValidPlanarPoly(
            out.geometry.coordinates[i],
            out.geometry.coordinates[i].length,
            `${label} r=${rad}km member[${i}]`
          );
        }
      }
    }
  }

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
