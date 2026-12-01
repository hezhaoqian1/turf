import test from "tape";
import { multiPoint, point, points } from "@turf/helpers";
import { polygon } from "@turf/helpers";
import { featureCollection } from "@turf/helpers";
import { pointsWithinPolygon } from "./index.js";

test("turf-points-within-polygon -- point", (t) => {
  t.plan(4);

  // test with a single point
  var poly = polygon([
    [
      [0, 0],
      [0, 100],
      [100, 100],
      [100, 0],
      [0, 0],
    ],
  ]);
  var pt = point([50, 50]);
  var polyFC = featureCollection([poly]);
  var ptFC = featureCollection([pt]);

  var counted = pointsWithinPolygon(ptFC, polyFC);

  t.ok(counted, "returns a featurecollection");
  t.equal(counted.features.length, 1, "1 point in 1 polygon");

  // test with multiple points and multiple polygons
  var poly1 = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  var poly2 = polygon([
    [
      [10, 0],
      [20, 10],
      [20, 20],
      [20, 0],
      [10, 0],
    ],
  ]);
  var polyFC = featureCollection([poly1, poly2]);
  var pt1 = point([1, 1], { population: 500 });
  var pt2 = point([1, 3], { population: 400 });
  var pt3 = point([14, 2], { population: 600 });
  var pt4 = point([13, 1], { population: 500 });
  var pt5 = point([19, 7], { population: 200 });
  var pt6 = point([100, 7], { population: 200 });
  var ptFC = featureCollection([pt1, pt2, pt3, pt4, pt5, pt6]);

  var counted = pointsWithinPolygon(ptFC, polyFC);
  t.ok(counted, "returns a featurecollection");
  t.equal(counted.features.length, 5, "multiple points in multiple polygons");
});

test("turf-points-within-polygon -- multipoint", (t) => {
  t.plan(12);

  var poly1 = polygon([
    [
      [0, 0],
      [0, 100],
      [100, 100],
      [100, 0],
      [0, 0],
    ],
  ]);

  var mpt1 = multiPoint([[50, 50]]); // inside poly1
  var mpt2 = multiPoint([[150, 150]]); // outside poly1
  var mpt3 = multiPoint([
    [50, 50],
    [150, 150],
  ]); // inside and outside poly1
  var mpt1FC = featureCollection([mpt1]);
  var polyFC = featureCollection([poly1]);

  // multipoint within
  var mpWithin = pointsWithinPolygon(mpt1, polyFC);
  t.ok(
    mpWithin && mpWithin.type === "FeatureCollection",
    "returns a featurecollection"
  );
  t.equal(mpWithin.features.length, 1, "1 multipoint in 1 polygon");
  t.equal(
    mpWithin.features[0].geometry.type,
    "MultiPoint",
    "1 multipoint with correct type"
  );

  // multipoint fc within
  var fcWithin = pointsWithinPolygon(mpt1FC, polyFC);
  t.ok(
    fcWithin && fcWithin.type === "FeatureCollection",
    "returns a featurecollection"
  );
  t.equal(fcWithin.features.length, 1, "1 multipoint in 1 polygon");

  // multipoint not within
  var mpNotWithin = pointsWithinPolygon(mpt2, polyFC);
  t.ok(
    mpNotWithin && mpNotWithin.type === "FeatureCollection",
    "returns an empty featurecollection"
  );
  t.equal(mpNotWithin.features.length, 0, "0 multipoint in 1 polygon");

  // multipoint with point coords both within and not within
  var mpPartWithin = pointsWithinPolygon(mpt3, polyFC);
  t.ok(mpPartWithin, "returns a featurecollection");
  var partCoords = mpPartWithin.features[0].geometry.coordinates;
  t.equal(
    partCoords.length,
    1,
    "multipoint result should have 1 remaining coord that was within polygon"
  );
  t.equal(
    partCoords[0][0] === mpt3.geometry.coordinates[0][0] &&
      partCoords[0][1] === mpt3.geometry.coordinates[0][1],
    true,
    "remaining coord should have expected values"
  );

  // multiple multipoints and multiple polygons

  var poly2 = polygon([
    [
      [10, 0],
      [20, 10],
      [20, 20],
      [20, 0],
      [10, 0],
    ],
  ]);
  var mptFC = featureCollection([mpt1, mpt2, mpt3]);
  var poly2FC = featureCollection([poly1, poly2]);

  var fcMultiWithin = pointsWithinPolygon(mptFC, poly2FC);
  t.ok(fcMultiWithin, "returns a featurecollection");
  t.equal(
    fcMultiWithin.features.length,
    2,
    "multiple points in multiple polygons"
  );
});

test("turf-points-within-polygon -- point and multipoint", (t) => {
  t.plan(4);

  var poly = polygon([
    [
      [0, 0],
      [0, 100],
      [100, 100],
      [100, 0],
      [0, 0],
    ],
  ]);
  var polyFC = featureCollection([poly]);

  var pt = point([50, 50]);
  var mpt1 = multiPoint([[50, 50]]); // inside poly1
  var mpt2 = multiPoint([[150, 150]]); // outside poly1
  var mixedFC = featureCollection([pt, mpt1, mpt2]);

  var counted = pointsWithinPolygon(mixedFC, polyFC);

  t.ok(counted, "returns a featurecollection");
  t.equal(counted.features.length, 2, "1 point and 1 multipoint in 1 polygon");
  t.equal(counted.features[0].geometry.type, "Point");
  t.equal(counted.features[1].geometry.type, "MultiPoint");
});

test("turf-points-within-polygon -- support extra point geometry", (t) => {
  const pts = points([
    [-46.6318, -23.5523],
    [-46.6246, -23.5325],
    [-46.6062, -23.5513],
    [-46.663, -23.554],
    [-46.643, -23.557],
  ]);
  const searchWithin = polygon([
    [
      [-46.653, -23.543],
      [-46.634, -23.5346],
      [-46.613, -23.543],
      [-46.614, -23.559],
      [-46.631, -23.567],
      [-46.653, -23.56],
      [-46.653, -23.543],
    ],
  ]);
  t.assert(pointsWithinPolygon(pts, searchWithin));
  t.assert(pointsWithinPolygon(pts.features[0], searchWithin));
  t.assert(pointsWithinPolygon(pts, searchWithin.geometry));
  t.end();
});

test("turf-points-within-polygon -- no duplicates when multiple geometry contain a point", (t) => {
  const poly1 = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const poly2 = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const polyFC = featureCollection([poly1, poly2]);
  const pt1 = point([5, 5]);
  const ptFC = featureCollection([pt1]);

  const counted = pointsWithinPolygon(ptFC, polyFC);
  t.equal(
    counted.features.length,
    1,
    "although point is contained by two polygons it is only counted once"
  );
  t.end();
});

test("turf-points-within-polygon -- multipoint with properties", (t) => {
  t.plan(5);

  var poly1 = polygon([
    [
      [0, 0],
      [0, 100],
      [100, 100],
      [100, 0],
      [0, 0],
    ],
  ]);

  var mpt1 = multiPoint(
    [
      [50, 50],
      [150, 150],
    ],
    { prop: "yes" }
  ); // inside and outside poly1
  var polyFC = featureCollection([poly1]);

  // multipoint within
  var mpWithin = pointsWithinPolygon(mpt1, polyFC);
  t.ok(mpWithin, "returns a featurecollection");
  t.equal(mpWithin.features.length, 1, "1 multipoint in 1 polygon");
  t.equal(
    mpWithin.features[0].properties.constructor,
    Object,
    "properties found"
  );
  t.ok("prop" in mpWithin.features[0].properties, "1 property key found");
  t.equal(
    mpWithin.features[0].properties.prop,
    "yes",
    "1 property value found"
  );
});

test("turf-points-within-polygon -- antimeridian bbox and nested GeometryCollection", (t) => {
  const amCoords = [
    [
      [170, -10],
      [-170, -10],
      [-170, 10],
      [170, 10],
      [170, -10],
    ],
  ];
  const amFeat = polygon(amCoords, {}, { bbox: [170, -10, -170, 10] });
  const testPts = featureCollection([
    point([175, 0], { label: "east" }),
    point([-175, 0], { label: "west" }),
    point([180, 0], { label: "seam" }),
    point([0, 0], { label: "pm" }),
  ]);

  // Single AM Feature and FC of AM Feature
  t.deepEqual(
    pointsWithinPolygon(testPts, amFeat).features.map(
      (f) => f.properties.label
    ),
    ["east", "west", "seam"],
    "AM Feature.bbox matches east, west, and seam points"
  );
  t.deepEqual(
    pointsWithinPolygon(testPts, featureCollection([amFeat])).features.map(
      (f) => f.properties.label
    ),
    ["east", "west", "seam"],
    "AM Feature inside FeatureCollection preserves Feature.bbox"
  );

  // MultiPoint against AM Feature.bbox
  const amMP = multiPoint([
    [175, 0],
    [-175, 0],
    [180, 0],
    [0, 0],
  ]);
  t.deepEqual(
    pointsWithinPolygon(amMP, amFeat).features[0].geometry.coordinates,
    [
      [175, 0],
      [-175, 0],
      [180, 0],
    ],
    "MultiPoint against AM Feature.bbox preserves inside coordinates"
  );

  // Holed AM polygon with asymmetric hole in eastern lobe
  const amHoled = polygon(
    [
      [
        [170, -10],
        [-170, -10],
        [-170, 10],
        [170, 10],
        [170, -10],
      ],
      [
        [172, -4],
        [175, -4],
        [175, 4],
        [172, 4],
        [172, -4],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  const holedPts = featureCollection([
    point([173.5, 0], { label: "hole" }),
    point([178, 0], { label: "solid_east" }),
    point([-175, 0], { label: "solid_west" }),
    point([0, 0], { label: "pm" }),
  ]);
  t.deepEqual(
    pointsWithinPolygon(holedPts, amHoled).features.map(
      (f) => f.properties.label
    ),
    ["solid_east", "solid_west"],
    "holed AM polygon excludes hole interior and prime meridian"
  );

  // 6D AM Feature.bbox
  const am6d = polygon(
    [
      [
        [170, -10, 0],
        [-170, -10, 0],
        [-170, 10, 500],
        [170, 10, 500],
        [170, -10, 0],
      ],
    ],
    {},
    { bbox: [170, -10, 0, -170, 10, 500] }
  );
  t.deepEqual(
    pointsWithinPolygon(testPts, am6d).features.map((f) => f.properties.label),
    ["east", "west", "seam"],
    "6D AM Feature.bbox matches antimeridian strip"
  );

  // AM FeatureCollection.bbox inherited by child polygons without bbox
  const amFC = featureCollection([polygon(amCoords)], {
    bbox: [170, -10, -170, 10],
  });
  t.deepEqual(
    pointsWithinPolygon(testPts, amFC).features.map((f) => f.properties.label),
    ["east", "west", "seam"],
    "valid AM FeatureCollection.bbox applies to child polygons without bbox"
  );

  // Geometry.bbox > Feature.bbox precedence and fallback on invalid Geometry.bbox
  const invalidGeomBBoxFeat = {
    type: "Feature" as const,
    properties: {},
    bbox: [170, -10, -170, 10] as [number, number, number, number],
    geometry: {
      type: "Polygon" as const,
      bbox: [NaN, -10, -170, 10] as [number, number, number, number],
      coordinates: amCoords,
    },
  };
  t.deepEqual(
    pointsWithinPolygon(testPts, invalidGeomBBoxFeat).features.map(
      (f) => f.properties.label
    ),
    ["east", "west", "seam"],
    "invalid Geometry.bbox falls back to valid AM Feature.bbox"
  );

  const validGeomBBoxOverridesFeat = {
    type: "Feature" as const,
    properties: {},
    bbox: [50, 50, 60, 60] as [number, number, number, number],
    geometry: {
      type: "Polygon" as const,
      bbox: [0, 0, 10, 10] as [number, number, number, number],
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    },
  };
  t.equal(
    pointsWithinPolygon(point([5, 5]), validGeomBBoxOverridesFeat).features
      .length,
    1,
    "valid Geometry.bbox takes precedence over conflicting Feature.bbox"
  );

  // AM MultiPolygon (RFC 7946 split across +/-180 seam)
  const amMultiPoly = {
    type: "Feature" as const,
    properties: {},
    bbox: [170, -10, -170, 10] as [number, number, number, number],
    geometry: {
      type: "MultiPolygon" as const,
      coordinates: [
        [
          [
            [170, -10],
            [180, -10],
            [180, 10],
            [170, 10],
            [170, -10],
          ],
        ],
        [
          [
            [-180, -10],
            [-170, -10],
            [-170, 10],
            [-180, 10],
            [-180, -10],
          ],
        ],
      ],
    },
  };
  t.deepEqual(
    pointsWithinPolygon(testPts, amMultiPoly).features.map(
      (f) => f.properties.label
    ),
    ["east", "west", "seam"],
    "AM MultiPolygon split across seam matches east, west, and seam points"
  );

  // Nested GeometryCollection (3 levels deep) with AM Feature.bbox and bare GC bbox
  const callLoose = pointsWithinPolygon as unknown as (
    pts: unknown,
    polys: unknown
  ) => ReturnType<typeof pointsWithinPolygon>;
  const nestedGCFeat = {
    type: "Feature" as const,
    properties: {},
    bbox: [170, -10, -170, 10] as [number, number, number, number],
    geometry: {
      type: "GeometryCollection" as const,
      geometries: [
        {
          type: "GeometryCollection" as const,
          geometries: [
            {
              type: "GeometryCollection" as const,
              geometries: [{ type: "Polygon" as const, coordinates: amCoords }],
            },
          ],
        },
      ],
    },
  };
  t.deepEqual(
    callLoose(testPts, nestedGCFeat).features.map(
      (f) => (f.properties as { label: string }).label
    ),
    ["east", "west", "seam"],
    "nested GeometryCollection preserves AM Feature.bbox"
  );

  const bareAMGC = {
    type: "GeometryCollection" as const,
    bbox: [170, -10, -170, 10] as [number, number, number, number],
    geometries: [{ type: "Polygon" as const, coordinates: amCoords }],
  };
  t.deepEqual(
    callLoose(testPts, bareAMGC).features.map(
      (f) => (f.properties as { label: string }).label
    ),
    ["east", "west", "seam"],
    "bare GeometryCollection preserves AM bbox"
  );

  t.end();
});

test("turf-points-within-polygon -- multipoint deduplication and coordinate order", (t) => {
  const poly1 = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const polyOverlap = polygon([
    [
      [2, 2],
      [12, 2],
      [12, 12],
      [2, 12],
      [2, 2],
    ],
  ]);
  const polyTouch = polygon([
    [
      [10, 0],
      [20, 0],
      [20, 10],
      [10, 10],
      [10, 0],
    ],
  ]);
  const polyDisjoint = polygon([
    [
      [20, 0],
      [30, 0],
      [30, 10],
      [20, 10],
      [20, 0],
    ],
  ]);

  // Overlapping polygons: no duplicates, original order preserved
  const mpOverlap = multiPoint([
    [5, 5],
    [1, 1],
    [11, 11],
    [50, 50],
  ]);
  const resOverlap = pointsWithinPolygon(
    mpOverlap,
    featureCollection([poly1, polyOverlap])
  );
  t.deepEqual(
    resOverlap.features[0].geometry.coordinates,
    [
      [5, 5],
      [1, 1],
      [11, 11],
    ],
    "overlapping polygons do not duplicate MultiPoint coordinates"
  );

  // Touching polygons (shared boundary): boundary coord counted once in original order
  const mpTouch = multiPoint([
    [10, 5],
    [15, 5],
    [5, 5],
  ]);
  const resTouch = pointsWithinPolygon(
    mpTouch,
    featureCollection([poly1, polyTouch])
  );
  t.deepEqual(
    resTouch.features[0].geometry.coordinates,
    [
      [10, 5],
      [15, 5],
      [5, 5],
    ],
    "touching polygons do not duplicate boundary coord or reorder coordinates"
  );

  // Disjoint polygons: preserves original MultiPoint coordinate order
  const mpDisjoint = multiPoint([
    [25, 5],
    [5, 5],
  ]);
  const resDisjoint = pointsWithinPolygon(
    mpDisjoint,
    featureCollection([poly1, polyDisjoint])
  );
  t.deepEqual(
    resDisjoint.features[0].geometry.coordinates,
    [
      [25, 5],
      [5, 5],
    ],
    "disjoint polygons preserve original MultiPoint coordinate order"
  );

  // Intentional duplicate positions in input MultiPoint retain original multiplicity
  const mpInputDup = multiPoint([
    [5, 5],
    [5, 5],
  ]);
  const resInputDup = pointsWithinPolygon(
    mpInputDup,
    featureCollection([poly1, polyOverlap])
  );
  t.deepEqual(
    resInputDup.features[0].geometry.coordinates,
    [
      [5, 5],
      [5, 5],
    ],
    "input duplicate coordinates are not multiplied by overlapping polygons"
  );

  t.end();
});

test("turf-points-within-polygon -- Feature(null), empty inputs, and validation", (t) => {
  const poly = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const pt = point([5, 5], { ok: true });
  const mp = multiPoint([[5, 5]]);
  const nullFeat = { type: "Feature" as const, properties: {}, geometry: null };
  const callLoose = pointsWithinPolygon as unknown as (
    pts: unknown,
    polys: unknown
  ) => ReturnType<typeof pointsWithinPolygon>;

  // Feature(null) in points FC and as single point Feature
  const resNullInPts = callLoose(
    { type: "FeatureCollection", features: [pt, nullFeat] },
    poly
  );
  t.equal(
    resNullInPts.features.length,
    1,
    "skips Feature(null) inside points FeatureCollection"
  );
  t.equal(
    resNullInPts.features[0],
    pt,
    "retains valid point feature reference"
  );
  t.equal(
    callLoose(nullFeat, poly).features.length,
    0,
    "single Feature(null) in points returns empty FeatureCollection"
  );

  // Feature(null) in polygons FC and as single polygon Feature
  const polyWithNullFC = {
    type: "FeatureCollection",
    features: [poly, nullFeat],
  };
  t.equal(
    callLoose(featureCollection([pt]), polyWithNullFC).features.length,
    1,
    "skips Feature(null) inside polygons FeatureCollection for Point"
  );
  t.equal(
    callLoose(mp, polyWithNullFC).features.length,
    1,
    "skips Feature(null) inside polygons FeatureCollection for MultiPoint"
  );
  t.equal(
    callLoose(pt, nullFeat).features.length,
    0,
    "single Feature(null) in polygons returns empty FeatureCollection"
  );

  // Empty / non-finite coordinates and empty FeatureCollections
  const emptyPt = {
    type: "Feature",
    properties: {},
    geometry: { type: "Point", coordinates: [] },
  };
  const nanPt = {
    type: "Feature",
    properties: {},
    geometry: { type: "Point", coordinates: [NaN, 0] },
  };
  const mpMixedInvalid = {
    type: "Feature",
    properties: {},
    geometry: { type: "MultiPoint", coordinates: [[], [NaN, 5], [5, 5]] },
  };
  t.equal(
    callLoose(emptyPt, poly).features.length,
    0,
    "empty Point coordinates excluded without error"
  );
  t.equal(
    callLoose(nanPt, poly).features.length,
    0,
    "non-finite Point excluded without error"
  );
  t.equal(
    pointsWithinPolygon(multiPoint([]), poly).features.length,
    0,
    "empty MultiPoint excluded without error"
  );
  t.deepEqual(
    callLoose(mpMixedInvalid, poly).features[0].geometry.coordinates,
    [[5, 5]],
    "MultiPoint skips empty and non-finite coordinates while keeping valid ones"
  );
  t.equal(
    pointsWithinPolygon(featureCollection([]), poly).features.length,
    0,
    "empty points FeatureCollection returns empty FeatureCollection"
  );
  t.equal(
    pointsWithinPolygon(pt, featureCollection([])).features.length,
    0,
    "empty polygons FeatureCollection returns empty FeatureCollection"
  );

  // Validation errors on null/invalid inputs and non-Point/non-Polygon types
  t.throws(
    () => callLoose(null, poly),
    /points is required/,
    "null points throws clean Error"
  );
  t.throws(
    () => callLoose(featureCollection([]), null),
    /polygons is required/,
    "null polygons throws clean Error"
  );
  const lineFeat = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 0],
        [5, 5],
      ],
    },
  };
  t.throws(
    () => callLoose(lineFeat, poly),
    /Input geometry must be a Point or MultiPoint/,
    "LineString in points throws expected Error"
  );
  t.throws(
    () => callLoose(lineFeat, featureCollection([])),
    /Input geometry must be a Point or MultiPoint/,
    "LineString in points still throws when polygons is empty"
  );
  t.throws(
    () => callLoose(pt, lineFeat),
    /polygon must be a Polygon or MultiPolygon/,
    "LineString in polygons throws clean Error"
  );

  t.end();
});

test("turf-points-within-polygon -- multipoint preserves Feature.id", (t) => {
  const poly = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const mpStr = multiPoint([[5, 5]], { k: 1 }, { id: "mp-1" });
  const mpZero = multiPoint([[5, 5]], { k: 2 }, { id: 0 });
  const mpEmptyStr = {
    type: "Feature" as const,
    id: "",
    properties: { k: 3 },
    geometry: { type: "MultiPoint" as const, coordinates: [[5, 5]] },
  };
  const mpNoId = multiPoint([[5, 5]], { k: 4 });

  const res = pointsWithinPolygon(
    featureCollection([mpStr, mpZero, mpEmptyStr, mpNoId]),
    poly
  );
  t.equal(res.features.length, 4, "all 4 MultiPoint features matched");
  t.equal(res.features[0].id, "mp-1", "string Feature.id preserved");
  t.equal(res.features[1].id, 0, "numeric 0 Feature.id preserved");
  t.equal(res.features[2].id, "", "empty string Feature.id preserved");
  t.equal(
    "id" in res.features[3],
    false,
    "absent Feature.id does not add an id property"
  );
  t.equal(
    res.features[0].properties,
    mpStr.properties,
    "MultiPoint properties reference preserved (shallow filter)"
  );
  t.equal(
    res.features[0].geometry.coordinates[0],
    mpStr.geometry.coordinates[0],
    "MultiPoint matched coordinate reference preserved (shallow filter)"
  );

  t.end();
});
