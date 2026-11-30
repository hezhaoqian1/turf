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

test("boolean-point-in-polygon -- #5A unclosed 3-pt hole and #2A antimeridian bbox/rings", (t) => {
  // #5A: 3-point UNCLOSED triangle hole must throw ring-closure error (never silently dropped)
  const unclosedTriHole: Polygon = {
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
        [8, 2],
        [5, 8],
      ],
    ],
  };
  t.throws(
    () => booleanPointInPolygon(point([5, 4]), unclosedTriHole),
    /first and last coordinates in a ring must be the same/i,
    "#5A 3-point unclosed triangle hole throws closure error instead of being silently dropped"
  );

  // Non-regression lock for test.ts:320-358: 3-point CLOSED zero-area degenerate hole is still safely ignored
  const closedDegenerateHole: Polygon = {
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
    booleanPointInPolygon(point([5, 5]), closedDegenerateHole, {
      ignoreBoundary: true,
    }),
    "3-point closed degenerate hole remains safely ignored"
  );

  // #2A: Antimeridian polygon with RFC 7946 §5.2 west > east bbox [178, -5, -178, 5]
  const pacificPoly = polygon(
    [
      [
        [178, -5],
        [-178, -5],
        [-178, 5],
        [178, 5],
        [178, -5],
      ],
    ],
    {},
    { bbox: [178, -5, -178, 5] }
  );
  t.false(
    booleanPointInPolygon(point([0, 0]), pacificPoly),
    "#2A pacificPoly with antimeridian bbox rejects Atlantic point [0, 0]"
  );
  t.true(
    booleanPointInPolygon(point([179, 0]), pacificPoly),
    "#2A pacificPoly with antimeridian bbox contains east-side [179, 0]"
  );
  t.true(
    booleanPointInPolygon(point([-179, 0]), pacificPoly),
    "#2A pacificPoly with antimeridian bbox contains west-side [-179, 0]"
  );

  // Shifted unwrapped [175..185] polygon with RFC 7946 antimeridian bbox [175, -5, -175, 5]
  const shiftedOuter = polygon(
    [
      [
        [175, -5],
        [185, -5],
        [185, 5],
        [175, 5],
        [175, -5],
      ],
    ],
    {},
    { bbox: [175, -5, -175, 5] }
  );
  t.true(
    booleanPointInPolygon(point([182, 0]), shiftedOuter),
    "#2A shifted [175..185] polygon with antimeridian bbox contains unwrapped [182, 0]"
  );
  t.false(
    booleanPointInPolygon(point([0, 0]), shiftedOuter),
    "#2A shifted [175..185] polygon with antimeridian bbox rejects [0, 0]"
  );

  // Holed antimeridian polygon: hole interior points [180, 0] and [-179.5, 0] return false
  const holedPacific = polygon(
    [
      [
        [176, -5],
        [-176, -5],
        [-176, 5],
        [176, 5],
        [176, -5],
      ],
      [
        [179, -2],
        [179, 2],
        [-179, 2],
        [-179, -2],
        [179, -2],
      ],
    ],
    {},
    { bbox: [176, -5, -176, 5] }
  );
  t.false(
    booleanPointInPolygon(point([180, 0]), holedPacific),
    "#2A holed antimeridian polygon excludes hole interior [180, 0]"
  );
  t.false(
    booleanPointInPolygon(point([-179.5, 0]), holedPacific),
    "#2A holed antimeridian polygon excludes hole interior [-179.5, 0]"
  );
  t.true(
    booleanPointInPolygon(point([177, 0]), holedPacific),
    "#2A holed antimeridian polygon contains outer ring east point [177, 0]"
  );
  t.true(
    booleanPointInPolygon(point([-177, 0]), holedPacific),
    "#2A holed antimeridian polygon contains outer ring west point [-177, 0]"
  );
  t.true(
    booleanPointInPolygon(point([177, 3]), holedPacific),
    "#2A holed antimeridian polygon contains outer-only east point [177, 3] north of hole"
  );
  t.true(
    booleanPointInPolygon(point([-177, 3]), holedPacific),
    "#2A holed antimeridian polygon contains outer-only west point [-177, 3] north of hole"
  );
  t.false(
    booleanPointInPolygon(point([0, 3]), holedPacific),
    "#2A holed antimeridian polygon rejects Atlantic point [0, 3] north of hole"
  );
  t.false(
    booleanPointInPolygon(point([0, 0]), holedPacific),
    "#2A holed antimeridian polygon rejects Atlantic [0, 0]"
  );

  // Antimeridian outer ring with non-crossing east-side hole: hole interior [178, 0] must be false
  const pacificEastHole = polygon(
    [
      [
        [176, -5],
        [-176, -5],
        [-176, 5],
        [176, 5],
        [176, -5],
      ],
      [
        [177, -2],
        [177, 2],
        [178.5, 2],
        [178.5, -2],
        [177, -2],
      ],
    ],
    {},
    { bbox: [176, -5, -176, 5] }
  );
  t.false(
    booleanPointInPolygon(point([178, 0]), pacificEastHole),
    "#2A antimeridian outer with non-crossing east hole excludes hole interior [178, 0]"
  );
  t.true(
    booleanPointInPolygon(point([179.5, 0]), pacificEastHole),
    "#2A antimeridian outer with non-crossing east hole contains [179.5, 0]"
  );

  // Non-regression lock: 200-deg wide non-antimeridian planar rectangle MUST NOT be mis-unwrapped
  const widePlanarRect = polygon([
    [
      [-100, -10],
      [100, -10],
      [100, 10],
      [-100, 10],
      [-100, -10],
    ],
  ]);
  t.true(
    booleanPointInPolygon(point([0, 0]), widePlanarRect),
    "200-deg wide non-antimeridian planar rectangle still contains [0, 0]"
  );
  t.false(
    booleanPointInPolygon(point([150, 0]), widePlanarRect),
    "200-deg wide non-antimeridian planar rectangle still rejects [150, 0]"
  );

  t.end();
});

test("boolean-point-in-polygon -- Audit D regressions (D-PIP-1..D-PIP-6)", (t) => {
  // D-PIP-1: splitLon round-to-even collapse for 1-ULP-separated (maxX, minX) pairs
  const minX1 = 170 + 2 ** -45;
  const maxX1 = 170;
  const polyCollapsePos = polygon(
    [
      [
        [minX1, -5],
        [maxX1, -5],
        [maxX1, 5],
        [minX1, 5],
        [minX1, -5],
      ],
    ],
    {},
    { bbox: [minX1, -5, maxX1, 5] }
  );
  t.true(
    booleanPointInPolygon([180, 0], polyCollapsePos),
    "D-PIP-1: positive 1-ULP AM gap contains [180, 0]"
  );
  t.true(
    booleanPointInPolygon([0, 0], polyCollapsePos),
    "D-PIP-1: positive 1-ULP AM gap contains [0, 0]"
  );
  t.true(
    booleanPointInPolygon([169, 0], polyCollapsePos),
    "D-PIP-1: positive 1-ULP AM gap contains [169, 0]"
  );
  t.true(
    booleanPointInPolygon([170.5, 0], polyCollapsePos),
    "D-PIP-1: positive 1-ULP AM gap contains [170.5, 0]"
  );

  const nMinX = -170 - 2 ** -45;
  const nMaxX = -170 - 2 * 2 ** -45;
  const polyCollapseNeg = polygon(
    [
      [
        [nMinX, -5],
        [nMaxX, -5],
        [nMaxX, 5],
        [nMinX, 5],
        [nMinX, -5],
      ],
    ],
    {},
    { bbox: [nMinX, -5, nMaxX, 5] }
  );
  t.true(
    booleanPointInPolygon([0, 0], polyCollapseNeg),
    "D-PIP-1: negative 1-ULP AM gap contains [0, 0]"
  );
  t.true(
    booleanPointInPolygon([180, 0], polyCollapseNeg),
    "D-PIP-1: negative 1-ULP AM gap contains [180, 0]"
  );
  t.true(
    booleanPointInPolygon([-175, 0], polyCollapseNeg),
    "D-PIP-1: negative 1-ULP AM gap contains [-175, 0]"
  );

  const polyCollapseAt1 = polygon(
    [
      [
        [1 + Number.EPSILON, -5],
        [1, -5],
        [1, 5],
        [1 + Number.EPSILON, 5],
        [1 + Number.EPSILON, -5],
      ],
    ],
    {},
    { bbox: [1 + Number.EPSILON, -5, 1, 5] }
  );
  t.true(
    booleanPointInPolygon([180, 0], polyCollapseAt1),
    "D-PIP-1: AM gap at x=1 contains [180, 0]"
  );

  const polyCollapseAt0 = polygon(
    [
      [
        [Number.MIN_VALUE, -5],
        [0, -5],
        [0, 5],
        [Number.MIN_VALUE, 5],
        [Number.MIN_VALUE, -5],
      ],
    ],
    {},
    { bbox: [Number.MIN_VALUE, -5, 0, 5] }
  );
  t.true(
    booleanPointInPolygon([180, 0], polyCollapseAt0),
    "D-PIP-1: subnormal AM gap at x=0 contains [180, 0]"
  );

  // D-PIP-2: Float64 x + 360 rounding FP/FN in AM polygons, holes, and AM bbox
  const amHoled0 = polygon(
    [
      [
        [10, -10],
        [5, -10],
        [5, 10],
        [10, 10],
        [10, -10],
      ],
      [
        [-2, -5],
        [0, -5],
        [0, 5],
        [-2, 5],
        [-2, -5],
      ],
    ],
    {},
    { bbox: [10, -10, 5, 10] }
  );
  t.false(
    booleanPointInPolygon([-1e-14, 0], amHoled0),
    "D-PIP-2: point strictly inside AM hole near x=0 returns false"
  );
  t.true(
    booleanPointInPolygon([1e-14, 0], amHoled0),
    "D-PIP-2: point strictly outside AM hole near x=0 returns true"
  );

  const amEdge0 = polygon(
    [
      [
        [10, -10],
        [0, -10],
        [0, 10],
        [10, 10],
        [10, -10],
      ],
    ],
    {},
    { bbox: [10, -10, 0, 10] }
  );
  t.true(
    booleanPointInPolygon([-1e-14, 0], amEdge0, { ignoreBoundary: true }),
    "D-PIP-2: point strictly inside AM edge at x=0 returns true with ignoreBoundary"
  );

  const amEdge0Loose = polygon(
    [
      [
        [10, -10],
        [0, -10],
        [0, 10],
        [10, 10],
        [10, -10],
      ],
    ],
    {},
    { bbox: [10, -10, 1, 10] }
  );
  t.false(
    booleanPointInPolygon([1e-14, 0], amEdge0Loose),
    "D-PIP-2: point strictly outside AM edge at x=0 returns false"
  );

  const u46 = 2 ** -46;
  const am100 = polygon(
    [
      [
        [175, -10],
        [-100.5, -10],
        [-100.5, 10],
        [175, 10],
        [175, -10],
      ],
    ],
    {},
    { bbox: [175, -10, -100, 10] }
  );
  t.false(
    booleanPointInPolygon([-100.5 + u46, 0], am100),
    "D-PIP-2: point 1 ULP outside AM edge at -100.5 returns false"
  );
  t.true(
    booleanPointInPolygon([-100.5 - u46, 0], am100, { ignoreBoundary: true }),
    "D-PIP-2: point 1 ULP inside AM edge at -100.5 returns true with ignoreBoundary"
  );

  const roundUpMaxX = -100 + 3 * 2 ** -46;
  const amRoundUp = polygon(
    [
      [
        [175, -5],
        [roundUpMaxX, -5],
        [roundUpMaxX, 5],
        [175, 5],
        [175, -5],
      ],
    ],
    {},
    { bbox: [175, -5, roundUpMaxX, 5] }
  );
  t.false(
    booleanPointInPolygon([260 + 2 ** -44, 0], amRoundUp),
    "D-PIP-2: east-unwrapped point past exact maxX+360 is not admitted by float64 round-up"
  );

  // D-PIP-3: RFC 7946 §3.1.9 AM-split MultiPolygon at x = ±180 under ignoreBoundary: true
  const pacificSplit = multiPolygon(
    [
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
    ],
    {},
    { bbox: [175, -5, -175, 5] }
  );
  t.true(
    booleanPointInPolygon([180, 0], pacificSplit, { ignoreBoundary: true }),
    "D-PIP-3: [180, 0] on stitched AM seam is strictly interior"
  );
  t.true(
    booleanPointInPolygon([-180, 0], pacificSplit, { ignoreBoundary: true }),
    "D-PIP-3: [-180, 0] on stitched AM seam is strictly interior"
  );
  t.false(
    booleanPointInPolygon([180, 5], pacificSplit, { ignoreBoundary: true }),
    "D-PIP-3: [180, 5] on outer top seam corner is boundary under ignoreBoundary: true"
  );

  const pacificSplitHoled = multiPolygon(
    [
      [
        [
          [175, -5],
          [180, -5],
          [180, -2],
          [178, -2],
          [178, 2],
          [180, 2],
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
          [-180, 2],
          [-178, 2],
          [-178, -2],
          [-180, -2],
          [-180, -5],
        ],
      ],
    ],
    {},
    { bbox: [175, -5, -175, 5] }
  );
  t.true(
    booleanPointInPolygon([180, 3], pacificSplitHoled, {
      ignoreBoundary: true,
    }),
    "D-PIP-3: [180, 3] north of hole on AM seam is strictly interior"
  );
  t.true(
    booleanPointInPolygon([-180, 3], pacificSplitHoled, {
      ignoreBoundary: true,
    }),
    "D-PIP-3: [-180, 3] north of hole on AM seam is strictly interior"
  );
  t.false(
    booleanPointInPolygon([180, 0], pacificSplitHoled),
    "D-PIP-3: [180, 0] inside AM split hole returns false"
  );
  t.false(
    booleanPointInPolygon([180, 5], pacificSplitHoled, {
      ignoreBoundary: true,
    }),
    "D-PIP-3: [180, 5] on outer top corner returns false under ignoreBoundary: true"
  );
  t.false(
    booleanPointInPolygon([180, 2], pacificSplitHoled, {
      ignoreBoundary: true,
    }),
    "D-PIP-3: [180, 2] on hole boundary returns false under ignoreBoundary: true"
  );
  t.true(
    booleanPointInPolygon([180, 2], pacificSplitHoled, {
      ignoreBoundary: false,
    }),
    "D-PIP-3: [180, 2] on hole boundary returns true under ignoreBoundary: false"
  );

  // D-PIP-4: BBox precedence (Geometry.bbox > Feature.bbox), inverted/malformed/stale AM bbox
  const malformedFeatureShadow: Feature<Polygon> = {
    type: "Feature",
    bbox: [Number.NaN, -5, -175, 5],
    properties: {},
    geometry: {
      type: "Polygon",
      bbox: [175, -5, -175, 5],
      coordinates: [
        [
          [175, -5],
          [-175, -5],
          [-175, 5],
          [175, 5],
          [175, -5],
        ],
      ],
    },
  };
  t.true(
    booleanPointInPolygon([179, 0], malformedFeatureShadow),
    "D-PIP-4: malformed Feature.bbox does not shadow valid AM Geometry.bbox"
  );
  t.false(
    booleanPointInPolygon([0, 0], malformedFeatureShadow),
    "D-PIP-4: valid AM Geometry.bbox rejects Atlantic [0, 0]"
  );

  const invertedShadow: Feature<Polygon> = {
    type: "Feature",
    bbox: [175, 5, -175, -5],
    properties: {},
    geometry: {
      type: "Polygon",
      bbox: [175, -5, -175, 5],
      coordinates: [
        [
          [175, -5],
          [-175, -5],
          [-175, 5],
          [175, 5],
          [175, -5],
        ],
      ],
    },
  };
  t.true(
    booleanPointInPolygon([179, 0], invertedShadow),
    "D-PIP-4: inverted Feature.bbox does not shadow valid AM Geometry.bbox"
  );

  const invertedYFeat = polygon(
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
    {},
    { bbox: [0, 10, 10, 0] }
  );
  t.true(
    booleanPointInPolygon([5, 5], invertedYFeat),
    "D-PIP-4: inverted minY > maxY bbox is ignored instead of rejecting interior point"
  );

  const outOfRangeInvertedX = polygon(
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
    {},
    { bbox: [200, 0, 190, 10] }
  );
  t.true(
    booleanPointInPolygon([5, 5], outOfRangeInvertedX),
    "D-PIP-4: inverted minX > maxX outside [-180, 180] is ignored safely"
  );

  const staleAm = polygon(
    [
      [
        [-10, -5],
        [10, -5],
        [10, 5],
        [-10, 5],
        [-10, -5],
      ],
    ],
    {},
    { bbox: [175, -5, -175, 5] }
  );
  t.false(
    booleanPointInPolygon([180, 0], staleAm),
    "D-PIP-4: stale AM bbox on Atlantic polygon does not warp to include [180, 0]"
  );
  t.true(
    booleanPointInPolygon([0, 0], staleAm),
    "D-PIP-4: stale AM bbox on Atlantic polygon falls back to planar PIP for [0, 0]"
  );

  const arrayLikeBBoxFeat: Feature<Polygon> = {
    type: "Feature",
    bbox: { length: 4, 0: 100, 1: 100, 2: 200, 3: 200 } as unknown as [
      number,
      number,
      number,
      number,
    ],
    properties: {},
    geometry: {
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
    },
  };
  t.true(
    booleanPointInPolygon([5, 5], arrayLikeBBoxFeat),
    "D-PIP-4: non-array array-like bbox object is ignored"
  );

  // D-PIP-5: Full-ring coordinate validation (NaN, Infinity, null, sparse, string)
  const nanOuter: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [Number.NaN, 8],
        [0, 0],
      ],
    ],
  };
  t.false(
    booleanPointInPolygon([-999999, 5], nanOuter),
    "D-PIP-5: intermediate NaN in outer ring returns false instead of infinite half-plane"
  );

  const nanHole: Polygon = {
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
        [Number.NaN, 8],
        [8, 8],
        [8, 2],
        [2, 2],
      ],
    ],
  };
  t.false(
    booleanPointInPolygon([1, 5], nanHole),
    "D-PIP-5: intermediate NaN in hole invalidates polygon for [1, 5]"
  );
  t.false(
    booleanPointInPolygon([9, 5], nanHole),
    "D-PIP-5: intermediate NaN in hole invalidates polygon for [9, 5]"
  );

  const nanEndpoint: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [Number.NaN, 0],
        [10, 0],
        [10, 10],
        [Number.NaN, 0],
      ],
    ],
  };
  t.false(
    booleanPointInPolygon([5, 5], nanEndpoint),
    "D-PIP-5: NaN ring endpoint returns false instead of throwing closure error"
  );

  const infOuter: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [Number.POSITIVE_INFINITY, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  };
  t.false(
    booleanPointInPolygon([1e100, 5], infOuter),
    "D-PIP-5: intermediate Infinity in outer ring returns false"
  );

  const nullVertexPoly = {
    type: "Polygon",
    coordinates: [[[0, 0], null, [10, 10], [0, 0]]],
  } as unknown as Polygon;
  t.false(
    booleanPointInPolygon([5, 5], nullVertexPoly),
    "D-PIP-5: null intermediate vertex returns false without TypeError"
  );

  const sparseRing: unknown[] = [[0, 0], undefined, [10, 10], [0, 0]];
  delete sparseRing[1];
  const sparsePoly = {
    type: "Polygon",
    coordinates: [sparseRing],
  } as unknown as Polygon;
  t.false(
    booleanPointInPolygon([5, 5], sparsePoly),
    "D-PIP-5: sparse hole in ring returns false without TypeError"
  );

  const strAmPoly = {
    type: "Polygon",
    bbox: [175, -5, -175, 5],
    coordinates: [
      [
        [175, -5],
        ["-175", -5],
        [-175, 5],
        [175, 5],
        [175, -5],
      ],
    ],
  } as unknown as Polygon;
  t.false(
    booleanPointInPolygon([179, 0], strAmPoly),
    "D-PIP-5: string coordinate in AM ring returns false"
  );
  t.false(
    booleanPointInPolygon([-175000, 0], strAmPoly),
    "D-PIP-5: string coordinate in AM ring does not concatenate into -175360"
  );

  // D-PIP-6: options guard, eager MultiPolygon validation, Feature(null) point
  const sq = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  t.throws(
    () =>
      booleanPointInPolygon(
        [0, 5],
        sq,
        null as unknown as { ignoreBoundary?: boolean }
      ),
    /options must be an object/,
    "D-PIP-6: options = null on boundary throws clean domain Error"
  );
  t.throws(
    () =>
      booleanPointInPolygon(
        [5, 5],
        sq,
        null as unknown as { ignoreBoundary?: boolean }
      ),
    /options must be an object/,
    "D-PIP-6: options = null on interior throws clean domain Error"
  );
  t.throws(
    () =>
      booleanPointInPolygon(
        [20, 5],
        sq,
        [] as unknown as { ignoreBoundary?: boolean }
      ),
    /options must be an object/,
    "D-PIP-6: options = [] throws clean domain Error"
  );
  t.throws(
    () =>
      booleanPointInPolygon(
        [5, 5],
        sq,
        true as unknown as { ignoreBoundary?: boolean }
      ),
    /options must be an object/,
    "D-PIP-6: primitive boolean options throws clean domain Error"
  );

  const mpAmUnclosedHole: MultiPolygon = {
    type: "MultiPolygon",
    bbox: [175, -5, -175, 5],
    coordinates: [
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
        [
          [-179, -1],
          [-176, -1],
          [-177, 1],
        ],
      ],
    ],
  };
  t.throws(
    () => booleanPointInPolygon([177, 0], mpAmUnclosedHole),
    /First and last coordinates in a ring must be the same/,
    "D-PIP-6: eager MultiPolygon validation throws for unclosed hole in poly #2 even when point hits poly #1"
  );
  t.throws(
    () => booleanPointInPolygon([-177, 0], mpAmUnclosedHole),
    /First and last coordinates in a ring must be the same/,
    "D-PIP-6: eager MultiPolygon validation throws for unclosed hole in poly #2"
  );

  const nullPtFeat: Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  t.false(
    booleanPointInPolygon(nullPtFeat as unknown as Point, sq),
    "D-PIP-6: Feature(null) point returns false symmetrically with Feature(null) polygon"
  );

  t.end();
});
