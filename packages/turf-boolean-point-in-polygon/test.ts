import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import {
  Feature,
  GeometryCollection,
  LineString,
  MultiPolygon,
  Point,
  Polygon,
} from "geojson";
import { multiPolygon, point } from "@turf/helpers";
import { polygon } from "@turf/helpers";
import { booleanPointInPolygon } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("boolean-point-in-polygon -- featureCollection", function (t) {
  // test for a simple polygon
  var poly = polygon([
    [
      [0, 0],
      [0, 100],
      [100, 100],
      [100, 0],
      [0, 0],
    ],
  ]);
  var ptIn = point([50, 50]);
  var ptOut = point([140, 150]);

  t.true(booleanPointInPolygon(ptIn, poly), "point inside simple polygon");
  t.false(booleanPointInPolygon(ptOut, poly), "point outside simple polygon");

  // test for a concave polygon
  var concavePoly = polygon([
    [
      [0, 0],
      [50, 50],
      [0, 100],
      [100, 100],
      [100, 0],
      [0, 0],
    ],
  ]);
  var ptConcaveIn = point([75, 75]);
  var ptConcaveOut = point([25, 50]);

  t.true(
    booleanPointInPolygon(ptConcaveIn, concavePoly),
    "point inside concave polygon"
  );
  t.false(
    booleanPointInPolygon(ptConcaveOut, concavePoly),
    "point outside concave polygon"
  );

  t.end();
});

test("boolean-point-in-polygon -- poly with hole", function (t) {
  var ptInHole = point([-86.69208526611328, 36.20373274711739]);
  var ptInPoly = point([-86.72229766845702, 36.20258997094334]);
  var ptOutsidePoly = point([-86.75079345703125, 36.18527313913089]);
  var polyHole = JSON.parse(
    fs.readFileSync(__dirname + "/test/in/poly-with-hole.geojson")
  );

  t.false(booleanPointInPolygon(ptInHole, polyHole));
  t.true(booleanPointInPolygon(ptInPoly, polyHole));
  t.false(booleanPointInPolygon(ptOutsidePoly, polyHole));

  t.end();
});

test("boolean-point-in-polygon -- multipolygon with hole", function (t) {
  var ptInHole = point([-86.69208526611328, 36.20373274711739]);
  var ptInPoly = point([-86.72229766845702, 36.20258997094334]);
  var ptInPoly2 = point([-86.75079345703125, 36.18527313913089]);
  var ptOutsidePoly = point([-86.75302505493164, 36.23015046460186]);
  var multiPolyHole = JSON.parse(
    fs.readFileSync(__dirname + "/test/in/multipoly-with-hole.geojson")
  );

  t.false(booleanPointInPolygon(ptInHole, multiPolyHole));
  t.true(booleanPointInPolygon(ptInPoly, multiPolyHole));
  t.true(booleanPointInPolygon(ptInPoly2, multiPolyHole));
  t.true(booleanPointInPolygon(ptInPoly, multiPolyHole));
  t.false(booleanPointInPolygon(ptOutsidePoly, multiPolyHole));

  t.end();
});

test("boolean-point-in-polygon -- Boundary test", function (t) {
  var poly1 = polygon([
    [
      [10, 10],
      [30, 20],
      [50, 10],
      [30, 0],
      [10, 10],
    ],
  ]);
  var poly2 = polygon([
    [
      [10, 0],
      [30, 20],
      [50, 0],
      [30, 10],
      [10, 0],
    ],
  ]);
  var poly3 = polygon([
    [
      [10, 0],
      [30, 20],
      [50, 0],
      [30, -20],
      [10, 0],
    ],
  ]);
  var poly4 = polygon([
    [
      [0, 0],
      [0, 20],
      [50, 20],
      [50, 0],
      [40, 0],
      [30, 10],
      [30, 0],
      [20, 10],
      [10, 10],
      [10, 0],
      [0, 0],
    ],
  ]);
  var poly5 = polygon([
    [
      [0, 20],
      [20, 40],
      [40, 20],
      [20, 0],
      [0, 20],
    ],
    [
      [10, 20],
      [20, 30],
      [30, 20],
      [20, 10],
      [10, 20],
    ],
  ]);
  var poly6 = multiPolygon([
    [
      [
        [10, 20],
        [20, 10],
        [30, 20],
        [20, 30],
        [10, 20],
      ],
    ],
    [
      [
        [0, 20],
        [20, 0],
        [40, 20],
        [20, 40],
        [0, 20],
      ],
    ],
  ]);
  function runTest(t, ignoreBoundary) {
    var isBoundaryIncluded = ignoreBoundary === false;
    var tests = [
      [poly1, point([10, 10]), isBoundaryIncluded], //0
      [poly1, point([30, 20]), isBoundaryIncluded],
      [poly1, point([50, 10]), isBoundaryIncluded],
      [poly1, point([30, 10]), true],
      [poly1, point([0, 10]), false],
      [poly1, point([60, 10]), false],
      [poly1, point([30, -10]), false],
      [poly1, point([30, 30]), false],
      [poly2, point([30, 0]), false],
      [poly2, point([0, 0]), false],
      [poly2, point([60, 0]), false], //10
      [poly3, point([30, 0]), true],
      [poly3, point([0, 0]), false],
      [poly3, point([60, 0]), false],
      [poly4, point([0, 20]), isBoundaryIncluded],
      [poly4, point([10, 20]), isBoundaryIncluded],
      [poly4, point([50, 20]), isBoundaryIncluded],
      [poly4, point([0, 10]), isBoundaryIncluded],
      [poly4, point([5, 10]), true],
      [poly4, point([25, 10]), true],
      [poly4, point([35, 10]), true], //20
      [poly4, point([0, 0]), isBoundaryIncluded],
      [poly4, point([20, 0]), false],
      [poly4, point([35, 0]), false],
      [poly4, point([50, 0]), isBoundaryIncluded],
      [poly4, point([50, 10]), isBoundaryIncluded],
      [poly4, point([5, 0]), isBoundaryIncluded],
      [poly4, point([10, 0]), isBoundaryIncluded],
      [poly5, point([20, 30]), isBoundaryIncluded],
      [poly5, point([25, 25]), isBoundaryIncluded],
      [poly5, point([30, 20]), isBoundaryIncluded], //30
      [poly5, point([25, 15]), isBoundaryIncluded],
      [poly5, point([20, 10]), isBoundaryIncluded],
      [poly5, point([15, 15]), isBoundaryIncluded],
      [poly5, point([10, 20]), isBoundaryIncluded],
      [poly5, point([15, 25]), isBoundaryIncluded],
      [poly5, point([20, 20]), false],
      [poly6, point([25, 25]), true], // Point on the boundary of the first polygon, but inside the second polygon
    ];

    var testTitle =
      "Boundary " + (ignoreBoundary ? "ignored " : "") + "test number ";
    for (var i = 0; i < tests.length; i++) {
      var item = tests[i];
      t.true(
        booleanPointInPolygon(item[1], item[0], {
          ignoreBoundary: ignoreBoundary,
        }) == item[2],
        testTitle + i
      );
    }
  }
  runTest(t, false);
  runTest(t, true);
  t.end();
});

// https://github.com/Turfjs/turf-inside/issues/15
test("boolean-point-in-polygon -- issue #15", (t) => {
  var pt1 = point([-9.9964077, 53.8040989]);
  var poly = polygon([
    [
      [5.080336744095521, 67.89398938540765],
      [0.35070899909145403, 69.32470003971179],
      [-24.453622256504122, 41.146696777884564],
      [-21.6445524714804, 40.43225902006474],
      [5.080336744095521, 67.89398938540765],
    ],
  ]);

  t.true(booleanPointInPolygon(pt1, poly));
  t.end();
});

test("boolean-point-in-polygon -- unclosed ring closure validation and 3-point degenerate rings", (t) => {
  const closureError = /First and last coordinates in a ring must be the same/;

  // Unclosed 4-point rectangle sharing x only ([0, 0] vs [0, 2])
  const unclosedSharedX: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [2, 0],
        [2, 2],
        [0, 2],
      ],
    ],
  };
  t.throws(
    () => booleanPointInPolygon(point([1, 1]), unclosedSharedX),
    closureError,
    "unclosed ring sharing x throws for interior point [1, 1]"
  );
  t.throws(
    () => booleanPointInPolygon(point([-100, 1]), unclosedSharedX),
    closureError,
    "unclosed ring sharing x throws consistently for distant point [-100, 1]"
  );

  // Unclosed 4-point ring sharing y only ([0, 0] vs [1, 0])
  const unclosedSharedY: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [2, 0],
        [2, 2],
        [1, 0],
      ],
    ],
  };
  t.throws(
    () => booleanPointInPolygon(point([1, 1]), unclosedSharedY),
    closureError,
    "unclosed ring sharing y throws closure error"
  );

  // Valid outer ring with unclosed hole sharing x only ([2, 2] vs [2, 6])
  const unclosedHolePoly: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [2, 2],
        [6, 2],
        [6, 6],
        [2, 6],
      ],
    ],
  };
  t.throws(
    () => booleanPointInPolygon(point([1, 1]), unclosedHolePoly),
    closureError,
    "unclosed hole ring sharing x throws closure error"
  );

  // 3-point zero-area degenerate closed rings
  const degenerateOuter: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [0, 0],
      ],
    ],
  };
  t.false(
    booleanPointInPolygon(point([5, 0]), degenerateOuter),
    "3-point zero-area degenerate outer ring returns false for [5, 0]"
  );

  const degenerateHolePoly: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [2, 5],
        [8, 5],
        [2, 5],
      ],
    ],
  };
  t.true(
    booleanPointInPolygon(point([5, 5]), degenerateHolePoly, {
      ignoreBoundary: true,
    }),
    "3-point zero-area degenerate hole is ignored under ignoreBoundary: true"
  );

  t.end();
});

test("boolean-point-in-polygon -- empty, null, non-polygonal, and non-finite inputs", (t) => {
  const outerSq: Polygon = {
    type: "Polygon",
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

  // Feature(null) returns false cleanly
  const nullFeat: Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  t.false(
    booleanPointInPolygon(point([1, 1]), nullFeat as unknown as Polygon),
    "Feature(null) returns false without throwing"
  );

  // Non-Polygon/MultiPolygon geometries throw explicit domain error
  const lineGeom: LineString = {
    type: "LineString",
    coordinates: [
      [0, 0],
      [5, 5],
    ],
  };
  const gcGeom: GeometryCollection = {
    type: "GeometryCollection",
    geometries: [outerSq],
  };
  t.throws(
    () => booleanPointInPolygon(point([1, 1]), lineGeom as unknown as Polygon),
    /polygon must be a Polygon or MultiPolygon/,
    "LineString throws polygon type error"
  );
  t.throws(
    () => booleanPointInPolygon(point([1, 1]), gcGeom as unknown as Polygon),
    /polygon must be a Polygon or MultiPolygon/,
    "GeometryCollection throws polygon type error"
  );

  // Empty Polygon, empty outer ring, empty hole
  const emptyPoly: Polygon = { type: "Polygon", coordinates: [] };
  const emptyOuterRing: Polygon = { type: "Polygon", coordinates: [[]] };
  const emptyHolePoly: Polygon = {
    type: "Polygon",
    coordinates: [outerSq.coordinates[0], []],
  };
  t.false(
    booleanPointInPolygon(point([1, 1]), emptyPoly),
    "empty Polygon returns false"
  );
  t.false(
    booleanPointInPolygon(point([1, 1]), emptyOuterRing),
    "Polygon with empty outer ring returns false"
  );
  t.true(
    booleanPointInPolygon(point([5, 5]), emptyHolePoly),
    "Polygon with empty hole ignores empty hole and returns true for interior point"
  );

  // Empty Point, NaN, and Infinity coordinates return false
  const emptyPt: Point = { type: "Point", coordinates: [] };
  t.false(booleanPointInPolygon(emptyPt, outerSq), "empty Point returns false");
  t.false(
    booleanPointInPolygon([Number.NaN, 5], outerSq),
    "NaN point coordinate returns false"
  );
  t.false(
    booleanPointInPolygon([Number.POSITIVE_INFINITY, 5], outerSq),
    "Infinity point coordinate returns false"
  );

  t.end();
});

test("boolean-point-in-polygon -- RFC 7946 3D BBox, antimeridian BBox, Geometry.bbox, and non-finite BBox", (t) => {
  const sqRing = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];

  // 6-element 3D Feature BBox with negative minElevation
  const poly3dNeg = polygon([sqRing], {}, { bbox: [0, 0, -100, 10, 10, 500] });
  t.true(
    booleanPointInPolygon(point([5, 5]), poly3dNeg),
    "6-element 3D BBox (minZ=-100) accepts interior point [5, 5]"
  );
  t.false(
    booleanPointInPolygon(point([15, 5]), poly3dNeg),
    "6-element 3D BBox (minZ=-100) rejects out-of-range longitude [15, 5]"
  );
  t.false(
    booleanPointInPolygon(point([5, 15]), poly3dNeg),
    "6-element 3D BBox (minZ=-100) rejects out-of-range latitude [5, 15]"
  );

  // 6-element 3D Feature BBox with positive minElevation < maxX
  const poly3dPos = polygon([sqRing], {}, { bbox: [0, 0, 2, 10, 10, 500] });
  t.true(
    booleanPointInPolygon(point([5, 5]), poly3dPos),
    "6-element 3D BBox (minZ=2) accepts interior point [5, 5]"
  );
  t.false(
    booleanPointInPolygon(point([15, 5]), poly3dPos),
    "6-element 3D BBox (minZ=2) rejects out-of-range longitude [15, 5]"
  );
  t.false(
    booleanPointInPolygon(point([5, 15]), poly3dPos),
    "6-element 3D BBox (minZ=2) rejects out-of-range latitude [5, 15]"
  );

  // Antimeridian west > east BBox (4-element and 6-element)
  const pacificCoords = [
    [
      [
        [175, -5],
        [180, -5],
        [180, 5],
        [175, 5],
        [175, -5],
      ],
    ],
    [
      [
        [-180, -5],
        [-175, -5],
        [-175, 5],
        [-180, 5],
        [-180, -5],
      ],
    ],
  ];
  const pacific4d = multiPolygon(
    pacificCoords,
    {},
    { bbox: [175, -5, -175, 5] }
  );
  t.true(
    booleanPointInPolygon(point([177, 0]), pacific4d),
    "4-element antimeridian BBox accepts east half [177, 0]"
  );
  t.true(
    booleanPointInPolygon(point([-177, 0]), pacific4d),
    "4-element antimeridian BBox accepts west half [-177, 0]"
  );
  t.false(
    booleanPointInPolygon(point([0, 0]), pacific4d),
    "4-element antimeridian BBox rejects exterior [0, 0]"
  );
  t.false(
    booleanPointInPolygon(point([177, 20]), pacific4d),
    "4-element antimeridian BBox rejects out-of-range latitude [177, 20]"
  );

  const pacific6d = multiPolygon(
    pacificCoords,
    {},
    { bbox: [175, -5, -200, -175, 5, 400] }
  );
  t.true(
    booleanPointInPolygon(point([177, 0]), pacific6d),
    "6-element 3D antimeridian BBox accepts east half [177, 0]"
  );
  t.true(
    booleanPointInPolygon(point([-177, 0]), pacific6d),
    "6-element 3D antimeridian BBox accepts west half [-177, 0]"
  );
  t.false(
    booleanPointInPolygon(point([0, 0]), pacific6d),
    "6-element 3D antimeridian BBox rejects exterior [0, 0]"
  );
  t.false(
    booleanPointInPolygon(point([177, 20]), pacific6d),
    "6-element 3D antimeridian BBox rejects out-of-range latitude [177, 20]"
  );

  // Raw Geometry.bbox passthrough (6-element 3D Polygon & antimeridian MultiPolygon)
  const rawPoly3d: Polygon = {
    type: "Polygon",
    bbox: [0, 0, -100, 10, 10, 500],
    coordinates: [sqRing],
  };
  t.true(
    booleanPointInPolygon(point([5, 5]), rawPoly3d),
    "raw Polygon Geometry.bbox (6-element 3D) accepts [5, 5]"
  );
  t.false(
    booleanPointInPolygon(point([5, 15]), rawPoly3d),
    "raw Polygon Geometry.bbox (6-element 3D) rejects [5, 15]"
  );

  const rawPacificMp: MultiPolygon = {
    type: "MultiPolygon",
    bbox: [175, -5, -175, 5],
    coordinates: pacificCoords,
  };
  t.true(
    booleanPointInPolygon(point([177, 0]), rawPacificMp),
    "raw MultiPolygon Geometry.bbox crossing antimeridian accepts [177, 0]"
  );
  t.true(
    booleanPointInPolygon(point([-177, 0]), rawPacificMp),
    "raw MultiPolygon Geometry.bbox crossing antimeridian accepts [-177, 0]"
  );

  // Non-finite BBox falls back safely without rejecting interior point
  const nonFiniteBBoxPoly = polygon(
    [sqRing],
    {},
    { bbox: [Number.POSITIVE_INFINITY, 0, 10, 10] }
  );
  t.true(
    booleanPointInPolygon(point([5, 5]), nonFiniteBBoxPoly),
    "non-finite BBox does not falsely reject interior point [5, 5]"
  );

  t.end();
});
