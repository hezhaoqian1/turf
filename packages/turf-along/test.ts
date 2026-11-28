import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { Units, featureCollection, lineString, point } from "@turf/helpers";
import { distance } from "@turf/distance";
import { along } from "./index.js";
import { Feature, LineString } from "geojson";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const line: Feature<LineString> = loadJsonFileSync(
  path.join(__dirname, "test", "fixtures", "dc-line.geojson")
);

test("turf-along", (t) => {
  const options: { units: Units } = { units: "miles" };
  const pt1 = along(line, 1, options);
  const pt2 = along(line.geometry, 1.2, options);
  const pt3 = along(line, 1.4, options);
  const pt4 = along(line.geometry, 1.6, options);
  const pt5 = along(line, 1.8, options);
  const pt6 = along(line.geometry, 2, options);
  const pt7 = along(line, 100, options);
  const pt8 = along(line.geometry, 0, options);
  const fc = featureCollection([pt1, pt2, pt3, pt4, pt5, pt6, pt7, pt8]);

  fc.features.forEach((f) => {
    t.ok(f);
    t.equal(f.type, "Feature");
    t.equal(f.geometry.type, "Point");
  });
  t.equal(fc.features.length, 8);
  t.equal(fc.features[7].geometry.coordinates[0], pt8.geometry.coordinates[0]);
  t.equal(fc.features[7].geometry.coordinates[1], pt8.geometry.coordinates[1]);

  t.end();
});

test("turf-along -- negative/non-finite distance, guards, options=null, 3D z, and immutability", (t) => {
  const seg = lineString([
    [0, 0],
    [1, 0],
    [2, 0],
  ]);
  const assertCleanError = (
    fn: () => unknown,
    label: string,
    pattern?: RegExp
  ) => {
    try {
      fn();
      t.fail(`${label} should throw`);
    } catch (err) {
      const isDomainError = err instanceof Error && !(err instanceof TypeError);
      const msg = err instanceof Error ? err.message : String(err);
      t.true(
        isDomainError && (!pattern || pattern.test(msg)),
        `${label} throws clean domain Error (not TypeError): ${msg}`
      );
    }
  };

  // 1. Negative / -Infinity clamp to start; +Infinity clamps to end; NaN/non-number throws distance error
  t.deepEqual(
    along(seg, -5).geometry.coordinates,
    [0, 0],
    "negative distance clamps to start coordinate [0, 0]"
  );
  t.deepEqual(
    along(seg, Number.NEGATIVE_INFINITY).geometry.coordinates,
    [0, 0],
    "-Infinity distance clamps to start coordinate [0, 0]"
  );
  t.deepEqual(
    along(seg, Number.POSITIVE_INFINITY).geometry.coordinates,
    [2, 0],
    "+Infinity distance clamps to end coordinate [2, 0]"
  );
  assertCleanError(() => along(seg, Number.NaN), "NaN distance", /distance/i);
  assertCleanError(
    () => along(seg, "5" as unknown as number),
    "string distance",
    /distance/i
  );

  // 2. options = null and non-object primitives fall back to defaults without crashing in distance/destination
  t.deepEqual(
    along(seg, 50, null as unknown as Parameters<typeof along>[2]),
    along(seg, 50),
    "options = null falls back to default kilometers without throwing TypeError"
  );
  t.deepEqual(
    along(seg, 50, 42 as unknown as Parameters<typeof along>[2]),
    along(seg, 50),
    "options = number safely falls back to default kilometers"
  );
  t.deepEqual(
    along(seg, 50, "miles" as unknown as Parameters<typeof along>[2]),
    along(seg, 50),
    "options = string safely falls back to default kilometers"
  );

  // 3. null, Feature(null), empty LineString, and non-LineString throw clean domain Error
  const emptyLine: LineString = { type: "LineString", coordinates: [] };
  const nullFeat: Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  assertCleanError(() => along(null as unknown as LineString, 1), "null line");
  assertCleanError(() => along(emptyLine, 1), "empty LineString");
  assertCleanError(
    () => along(nullFeat as unknown as LineString, 1),
    "Feature(null)"
  );
  assertCleanError(
    () => along(point([0, 0]) as unknown as LineString, 1),
    "Point feature"
  );

  // 4. 1-vertex line and consecutive duplicate vertices remain supported
  const singlePt: LineString = {
    type: "LineString",
    coordinates: [[5, 6, 77]],
  };
  const pSingle = along(singlePt, 10);
  t.deepEqual(
    pSingle.geometry.coordinates,
    [5, 6, 77],
    "1-vertex line preserves coordinates and 3D z"
  );
  pSingle.geometry.coordinates[0] = -1;
  t.equal(
    singlePt.coordinates[0][0],
    5,
    "1-vertex return does not alias input array"
  );
  const dupSeg = lineString([
    [0, 0],
    [0, 0],
    [1, 0],
    [1, 0],
    [2, 0],
  ]);
  t.deepEqual(
    along(dupSeg, 50),
    along(seg, 50),
    "adjacent duplicate vertices match deduplicated line"
  );

  // 5. All vertex-return branches preserve 3D z and do not alias caller's input arrays
  const mutable3d = lineString([
    [10, 20, 100],
    [11, 20, 200],
    [12, 20, 300],
  ]);
  const firstLegKm = distance([10, 20], [11, 20]);
  const pNeg = along(mutable3d, -1);
  const p0 = along(mutable3d, 0);
  const pMid = along(mutable3d, firstLegKm);
  const pEnd = along(mutable3d, 10000);
  const pInf = along(mutable3d, Number.POSITIVE_INFINITY);
  t.deepEqual(
    pNeg.geometry.coordinates,
    [10, 20, 100],
    "negative preserves 3D z"
  );
  t.deepEqual(
    p0.geometry.coordinates,
    [10, 20, 100],
    "distance=0 preserves 3D z"
  );
  t.deepEqual(
    pMid.geometry.coordinates,
    [11, 20, 200],
    "exact vertex preserves 3D z"
  );
  t.deepEqual(
    pEnd.geometry.coordinates,
    [12, 20, 300],
    "past-end preserves 3D z"
  );
  t.deepEqual(
    pInf.geometry.coordinates,
    [12, 20, 300],
    "+Infinity preserves 3D z"
  );
  pNeg.geometry.coordinates[0] = -777;
  p0.geometry.coordinates[0] = -999;
  pMid.geometry.coordinates[0] = -666;
  pEnd.geometry.coordinates[0] = -888;
  pInf.geometry.coordinates[0] = -555;
  t.equal(
    mutable3d.geometry.coordinates[0][0],
    10,
    "mutating returned start/negative point does not corrupt input LineString"
  );
  t.equal(
    mutable3d.geometry.coordinates[1][0],
    11,
    "mutating returned exact-vertex point does not corrupt input LineString"
  );
  t.equal(
    mutable3d.geometry.coordinates[2][0],
    12,
    "mutating returned end/+Infinity point does not corrupt input LineString"
  );

  t.end();
});

test("turf-along -- malformed/non-finite coordinates, interpolated 3D z, -0, Polygon, array options, and invalid units", (t) => {
  const seg = lineString([
    [0, 0],
    [1, 0],
    [2, 0],
  ]);
  const assertCleanError = (
    fn: () => unknown,
    label: string,
    pattern?: RegExp
  ) => {
    try {
      fn();
      t.fail(`${label} should throw`);
    } catch (err) {
      const isDomainError = err instanceof Error && !(err instanceof TypeError);
      const msg = err instanceof Error ? err.message : String(err);
      t.true(
        isDomainError && (!pattern || pattern.test(msg)),
        `${label} throws clean domain Error (not TypeError): ${msg}`
      );
    }
  };

  // 1. Malformed / sparse coordinates throw clean domain Error (not TypeError) for distance <= 0 and distance > 0
  const malformedLines: Array<[string, LineString]> = [
    [
      "LineString([null])",
      {
        type: "LineString",
        coordinates: [null] as unknown as LineString["coordinates"],
      },
    ],
    [
      "LineString([123])",
      {
        type: "LineString",
        coordinates: [123] as unknown as LineString["coordinates"],
      },
    ],
    [
      "LineString(new Array(1))",
      {
        type: "LineString",
        coordinates: new Array(1) as unknown as LineString["coordinates"],
      },
    ],
    [
      "LineString(new Array(2))",
      {
        type: "LineString",
        coordinates: new Array(2) as unknown as LineString["coordinates"],
      },
    ],
  ];
  for (const [label, badLine] of malformedLines) {
    assertCleanError(() => along(badLine, -1), `${label} with distance = -1`);
    assertCleanError(() => along(badLine, 0), `${label} with distance = 0`);
    assertCleanError(() => along(badLine, 10), `${label} with distance = 10`);
  }

  // 2. Non-finite coordinates (NaN / Infinity) throw clean /finite/i domain Error
  const nanMidLine: LineString = {
    type: "LineString",
    coordinates: [
      [0, 0],
      [Number.NaN, 0],
      [1, 0],
    ],
  };
  const nanEndLine: LineString = {
    type: "LineString",
    coordinates: [
      [0, 0],
      [Number.NaN, 0],
    ],
  };
  const infMidLine: LineString = {
    type: "LineString",
    coordinates: [
      [0, 0],
      [Number.POSITIVE_INFINITY, 0],
      [1, 0],
    ],
  };
  const infStartLine: LineString = {
    type: "LineString",
    coordinates: [
      [Number.POSITIVE_INFINITY, 0],
      [1, 0],
    ],
  };
  assertCleanError(
    () => along(nanMidLine, 10),
    "[[0, 0], [NaN, 0], [1, 0]] with distance = 10",
    /finite/i
  );
  assertCleanError(
    () => along(nanEndLine, 10),
    "[[0, 0], [NaN, 0]] with distance = 10",
    /finite/i
  );
  assertCleanError(
    () => along(infMidLine, 10),
    "[[0, 0], [Infinity, 0], [1, 0]] with distance = 10",
    /finite/i
  );
  assertCleanError(
    () => along(infStartLine, 0),
    "[[Infinity, 0], [1, 0]] with distance = 0",
    /finite/i
  );
  assertCleanError(
    () => along(infStartLine, 10),
    "[[Infinity, 0], [1, 0]] with distance = 10",
    /finite/i
  );

  // 3. Interpolated return path preserves 3D z and does not alias input arrays
  const line3d = lineString([
    [10, 20, 100],
    [11, 20, 200],
    [12, 20, 300],
  ]);
  const halfLegKm = distance([10, 20], [11, 20]) / 2;
  const pInterp = along(line3d, halfLegKm);
  t.equal(
    pInterp.geometry.coordinates.length,
    3,
    "interpolated point preserves 3D z coordinate"
  );
  t.equal(
    pInterp.geometry.coordinates[2],
    200,
    "interpolated point carries destination origin 3D z"
  );
  pInterp.geometry.coordinates[0] = -444;
  pInterp.geometry.coordinates[2] = -333;
  t.deepEqual(
    line3d.geometry.coordinates[0],
    [10, 20, 100],
    "mutating interpolated point does not corrupt input vertex 0"
  );
  t.deepEqual(
    line3d.geometry.coordinates[1],
    [11, 20, 200],
    "mutating interpolated point does not corrupt input vertex 1"
  );

  // 4. -0 distance clamps to start coordinate
  t.deepEqual(
    along(seg, -0).geometry.coordinates,
    [0, 0],
    "-0 distance returns start coordinate [0, 0]"
  );

  // 5. Polygon Geometry and Feature are rejected with clean domain Error
  const polyGeom = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ],
    ],
  };
  const polyFeat = {
    type: "Feature",
    properties: {},
    geometry: polyGeom,
  };
  assertCleanError(
    () => along(polyGeom as unknown as LineString, 10),
    "Polygon geometry",
    /LineString/i
  );
  assertCleanError(
    () => along(polyFeat as unknown as LineString, 10),
    "Polygon feature",
    /LineString/i
  );

  // 6. Array options are ignored and fall back to default kilometers
  t.deepEqual(
    along(seg, 50, [] as unknown as Parameters<typeof along>[2]),
    along(seg, 50),
    "options = [] falls back to default kilometers"
  );
  const arrayWithUnits = Object.assign([] as unknown[], { units: "bogus" });
  t.deepEqual(
    along(seg, 50, arrayWithUnits as unknown as Parameters<typeof along>[2]),
    along(seg, 50),
    "options = Array with units property is ignored"
  );

  // 7. Invalid units consistently throw /units is invalid/ across all code paths
  const bogusOpts = { units: "bogus" as unknown as Units };
  const singlePt: LineString = {
    type: "LineString",
    coordinates: [[5, 6, 77]],
  };
  assertCleanError(
    () => along(seg, 0, bogusOpts),
    "bogus units with distance = 0",
    /units is invalid/
  );
  assertCleanError(
    () => along(seg, -5, bogusOpts),
    "bogus units with distance = -5",
    /units is invalid/
  );
  assertCleanError(
    () => along(seg, 50, bogusOpts),
    "bogus units with distance = 50",
    /units is invalid/
  );
  assertCleanError(
    () => along(singlePt, 10, bogusOpts),
    "bogus units with 1-vertex line",
    /units is invalid/
  );

  t.end();
});
