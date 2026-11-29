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
