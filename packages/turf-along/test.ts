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

  // 2. Non-object options (null, primitives) throw clean domain Error instead of silently ignoring options
  assertCleanError(
    () => along(seg, 50, null as unknown as Parameters<typeof along>[2]),
    "options = null",
    /options/i
  );
  assertCleanError(
    () => along(seg, 50, 42 as unknown as Parameters<typeof along>[2]),
    "options = number",
    /options/i
  );
  assertCleanError(
    () => along(seg, 50, "miles" as unknown as Parameters<typeof along>[2]),
    "options = string",
    /options/i
  );
  assertCleanError(
    () => along(seg, 50, true as unknown as Parameters<typeof along>[2]),
    "options = boolean",
    /options/i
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

  // 6. Array options throw clean domain Error
  assertCleanError(
    () => along(seg, 50, [] as unknown as Parameters<typeof along>[2]),
    "options = []",
    /options/i
  );
  const arrayWithUnits = Object.assign([] as unknown[], { units: "bogus" });
  assertCleanError(
    () =>
      along(seg, 50, arrayWithUnits as unknown as Parameters<typeof along>[2]),
    "options = Array with units property",
    /options/i
  );

  // 7. Eager coordinate validation rejects trailing invalid/non-finite positions even at distance <= 0 or < segLen
  const eagerInvalidLines: Array<[string, LineString]> = [
    [
      "trailing NaN",
      {
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 0],
          [Number.NaN, 0],
        ],
      },
    ],
    [
      "trailing Infinity",
      {
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 0],
          [Number.POSITIVE_INFINITY, 0],
        ],
      },
    ],
    [
      "trailing null position",
      {
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 0],
          null,
        ] as unknown as LineString["coordinates"],
      },
    ],
    [
      "trailing string coordinate",
      {
        type: "LineString",
        coordinates: [
          [0, 0],
          ["1", 0],
        ] as unknown as LineString["coordinates"],
      },
    ],
    [
      "trailing non-finite 3D z",
      {
        type: "LineString",
        coordinates: [
          [0, 0, 0],
          [1, 0, Number.POSITIVE_INFINITY],
        ],
      },
    ],
  ];
  for (const [label, badLine] of eagerInvalidLines) {
    assertCleanError(
      () => along(badLine, -5),
      `${label} with distance = -5`,
      /finite/i
    );
    assertCleanError(
      () => along(badLine, 0),
      `${label} with distance = 0`,
      /finite/i
    );
    assertCleanError(
      () => along(badLine, 10),
      `${label} with distance = 10 (< segLen)`,
      /finite/i
    );
  }

  // 8. Invalid units (including Object.prototype keys) consistently throw /units is invalid/ across all code paths
  const bogusOpts = { units: "bogus" as unknown as Units };
  const protoToStringOpts = { units: "toString" as unknown as Units };
  const protoValueOfOpts = { units: "valueOf" as unknown as Units };
  const protoConstructorOpts = { units: "constructor" as unknown as Units };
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
  assertCleanError(
    () => along(seg, 0, protoToStringOpts),
    "toString units with distance = 0",
    /^toString units is invalid$/
  );
  assertCleanError(
    () => along(seg, -5, protoToStringOpts),
    "toString units with distance = -5",
    /^toString units is invalid$/
  );
  assertCleanError(
    () => along(seg, 50, protoToStringOpts),
    "toString units with distance = 50",
    /^toString units is invalid$/
  );
  assertCleanError(
    () => along(singlePt, 10, protoToStringOpts),
    "toString units with 1-vertex line",
    /^toString units is invalid$/
  );
  assertCleanError(
    () => along(seg, 0, protoValueOfOpts),
    "valueOf units with distance = 0",
    /^valueOf units is invalid$/
  );
  assertCleanError(
    () => along(seg, 50, protoConstructorOpts),
    "constructor units with distance = 50",
    /^constructor units is invalid$/
  );

  // 9. BLOCKER-A1: 4D/5D non-finite/non-numeric & sparse 3D/5D coordinates at leading and trailing vertices
  const sparse3dPos: unknown[] = new Array(3);
  sparse3dPos[0] = 0;
  sparse3dPos[1] = 0;
  const sparse5dInfPos: unknown[] = new Array(5);
  sparse5dInfPos[0] = 0;
  sparse5dInfPos[1] = 0;
  sparse5dInfPos[4] = Number.POSITIVE_INFINITY;

  const badHigherDimCoords: Array<[string, unknown]> = [
    ["4D NaN", [0, 0, 10, Number.NaN]],
    ["4D +Infinity", [0, 0, 10, Number.POSITIVE_INFINITY]],
    ["4D -Infinity", [0, 0, 10, Number.NEGATIVE_INFINITY]],
    ['4D "bad"', [0, 0, 10, "bad"]],
    ["sparse 3D [0, 0, <empty>]", sparse3dPos],
    ["sparse 5D [0, 0, <2 empty>, Infinity]", sparse5dInfPos],
    ["5D trailing Infinity", [0, 0, 1, 2, Number.POSITIVE_INFINITY]],
    ["4D [0, 0, undefined, NaN]", [0, 0, undefined, Number.NaN]],
    ["3D [0, 0, undefined]", [0, 0, undefined]],
  ];
  const probeDistances = [-5, 0, 10, Number.POSITIVE_INFINITY];
  for (const [label, badPos] of badHigherDimCoords) {
    const leadingBad: LineString = {
      type: "LineString",
      coordinates: [
        badPos,
        [1, 0, 10, 100],
        [2, 0, 20, 200],
      ] as unknown as LineString["coordinates"],
    };
    const trailingBad: LineString = {
      type: "LineString",
      coordinates: [
        [0, 0, 0, 0],
        [1, 0, 10, 100],
        badPos,
      ] as unknown as LineString["coordinates"],
    };
    for (const d of probeDistances) {
      assertCleanError(
        () => along(leadingBad, d),
        `leading ${label} with distance = ${d}`,
        /finite/i
      );
      assertCleanError(
        () => along(trailingBad, d),
        `trailing ${label} with distance = ${d}`,
        /finite/i
      );
    }
  }

  // Valid finite 4D coordinates continue to succeed
  const valid4d: LineString = {
    type: "LineString",
    coordinates: [
      [0, 0, 10, 100],
      [1, 0, 20, 200],
      [2, 0, 30, 300],
    ],
  };
  t.deepEqual(
    along(valid4d, 0).geometry.coordinates,
    [0, 0, 10, 100],
    "valid finite 4D line succeeds at distance = 0"
  );
  t.deepEqual(
    along(valid4d, Number.POSITIVE_INFINITY).geometry.coordinates,
    [2, 0, 30, 300],
    "valid finite 4D line succeeds at distance = Infinity"
  );

  t.end();
});

test("turf-along -- non-string units guard, antimeridian longitude normalization, and options.properties isolation", (t) => {
  const seg = lineString([
    [0, 0],
    [1, 0],
    [2, 0],
  ]);
  const singlePt: LineString = {
    type: "LineString",
    coordinates: [[5, 6, 77]],
  };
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

  // 1. Non-string options.units (Object.create(null), Symbol, primitives, objects) throw clean domain Error
  const nonStringUnits: Array<[string, unknown]> = [
    ["Object.create(null)", Object.create(null)],
    ['Symbol("km")', Symbol("km")],
    ["null", null],
    ["number 123", 123],
    ["boolean true", true],
    ["plain object", {}],
    ["object with toString", { toString: () => "kilometers" }],
  ];
  for (const [label, badUnits] of nonStringUnits) {
    const opts = { units: badUnits as Units };
    assertCleanError(
      () => along(seg, -5, opts),
      `units=${label} at distance = -5`,
      /^units is invalid$/
    );
    assertCleanError(
      () => along(seg, 0, opts),
      `units=${label} at distance = 0`,
      /^units is invalid$/
    );
    assertCleanError(
      () => along(seg, 50, opts),
      `units=${label} at distance = 50`,
      /^units is invalid$/
    );
    assertCleanError(
      () => along(singlePt, 10, opts),
      `units=${label} with 1-vertex line`,
      /^units is invalid$/
    );
  }

  // Null-prototype empty options object continues to work
  const nullProtoOpts = Object.create(null) as Parameters<typeof along>[2];
  t.deepEqual(
    along(seg, 50, nullProtoOpts),
    along(seg, 50),
    "options = Object.create(null) behaves identically to {}"
  );

  // 2. Antimeridian and polar segments normalize interpolated longitude into [-180, 180]
  const amEastToWest = lineString([
    [179, 0],
    [-179, 0],
  ]);
  const amEw1 = along(amEastToWest, 1);
  t.true(
    amEw1.geometry.coordinates[0] >= -180 &&
      amEw1.geometry.coordinates[0] <= 180,
    `[[179,0],[-179,0]] at 1km lon in [-180, 180]: ${amEw1.geometry.coordinates[0]}`
  );
  t.true(
    Math.abs(amEw1.geometry.coordinates[0] - 179.0089932) < 1e-5,
    `[[179,0],[-179,0]] at 1km stays near 179.009 (got ${amEw1.geometry.coordinates[0]})`
  );
  t.true(
    Math.abs(distance([179, 0], amEw1) - 1) < 1e-6,
    "[[179,0],[-179,0]] at 1km has accurate spherical distance from start"
  );

  const amEwHalfDist = distance([179, 0], [-179, 0]) / 2;
  const amEwHalf = along(amEastToWest, amEwHalfDist);
  t.true(
    amEwHalf.geometry.coordinates[0] >= -180 &&
      amEwHalf.geometry.coordinates[0] <= 180 &&
      Math.abs(Math.abs(amEwHalf.geometry.coordinates[0]) - 180) < 1e-9,
    `[[179,0],[-179,0]] midpoint lies on ±180 (got ${amEwHalf.geometry.coordinates[0]})`
  );

  const amEw150 = along(amEastToWest, 150);
  t.true(
    amEw150.geometry.coordinates[0] >= -180 &&
      amEw150.geometry.coordinates[0] <= 180 &&
      amEw150.geometry.coordinates[0] < -179,
    `[[179,0],[-179,0]] at 150km crosses into (-180, -179) (got ${amEw150.geometry.coordinates[0]})`
  );
  t.true(
    Math.abs(distance([179, 0], amEw150) - 150) < 1e-6,
    "[[179,0],[-179,0]] at 150km has accurate spherical distance from start"
  );

  const amWestToEast = lineString([
    [-179, 0],
    [179, 0],
  ]);
  const amWe1 = along(amWestToEast, 1);
  t.true(
    amWe1.geometry.coordinates[0] >= -180 &&
      amWe1.geometry.coordinates[0] <= 180,
    `[[-179,0],[179,0]] at 1km lon in [-180, 180]: ${amWe1.geometry.coordinates[0]}`
  );
  t.true(
    Math.abs(amWe1.geometry.coordinates[0] + 179.0089932) < 1e-5,
    `[[-179,0],[179,0]] at 1km stays near -179.009 (got ${amWe1.geometry.coordinates[0]})`
  );

  const amWide = lineString([
    [170, 0],
    [-170, 0],
  ]);
  const amWide10 = along(amWide, 10);
  t.true(
    amWide10.geometry.coordinates[0] >= -180 &&
      amWide10.geometry.coordinates[0] <= 180,
    `[[170,0],[-170,0]] at 10km lon in [-180, 180]: ${amWide10.geometry.coordinates[0]}`
  );
  t.true(
    Math.abs(amWide10.geometry.coordinates[0] - 170.089932) < 1e-5,
    `[[170,0],[-170,0]] at 10km stays near 170.090 (got ${amWide10.geometry.coordinates[0]})`
  );
  t.true(
    Math.abs(distance([170, 0], amWide10) - 10) < 1e-6,
    "[[170,0],[-170,0]] at 10km has accurate spherical distance from start"
  );

  const amDiag = lineString([
    [175, 20],
    [-175, 40],
  ]);
  const amDiag100 = along(amDiag, 100);
  t.true(
    amDiag100.geometry.coordinates[0] >= -180 &&
      amDiag100.geometry.coordinates[0] <= 180 &&
      Math.abs(distance([175, 20], amDiag100) - 100) < 1e-6,
    `diagonal antimeridian at 100km normalized cleanly (lon=${amDiag100.geometry.coordinates[0]})`
  );

  const polarCross = lineString([
    [0, 89],
    [180, 89],
  ]);
  const polar150 = along(polarCross, 150);
  t.true(
    polar150.geometry.coordinates[0] >= -180 &&
      polar150.geometry.coordinates[0] <= 180,
    `polar crossing at 150km lon strictly in [-180, 180] (got ${polar150.geometry.coordinates[0]})`
  );

  // 3D antimeridian preserves destination origin 3D z while normalizing longitude
  const am3d = lineString([
    [179, 0, 100],
    [-179, 0, 200],
  ]);
  const am3d1 = along(am3d, 1);
  t.true(
    am3d1.geometry.coordinates[0] >= -180 &&
      am3d1.geometry.coordinates[0] <= 180 &&
      am3d1.geometry.coordinates[2] === 200,
    "3D antimeridian normalizes longitude and preserves destination origin z"
  );

  // Unwrapped continuous input longitudes preserve caller's unwrapped frame
  const unwrapped = lineString([
    [190, 0],
    [192, 0],
  ]);
  const unwrappedMid = along(unwrapped, 50);
  t.true(
    unwrappedMid.geometry.coordinates[0] > 190 &&
      unwrappedMid.geometry.coordinates[0] < 192,
    `unwrapped [[190,0],[192,0]] stays continuous in (190, 192) (got ${unwrappedMid.geometry.coordinates[0]})`
  );

  // 3. options.properties is never leaked on any return path (including interpolated points)
  const firstLegKm = distance([0, 0], [1, 0]);
  const leakedOpts = {
    properties: { leaked: true },
  } as unknown as Parameters<typeof along>[2];
  const leakedWithUnitsOpts = {
    units: "miles" as Units,
    properties: { leaked: true },
  } as unknown as Parameters<typeof along>[2];
  t.deepEqual(
    along(seg, -1, leakedOpts).properties,
    {},
    "negative distance does not leak options.properties"
  );
  t.deepEqual(
    along(seg, 0, leakedOpts).properties,
    {},
    "distance = 0 does not leak options.properties"
  );
  t.deepEqual(
    along(seg, 50, leakedOpts).properties,
    {},
    "interpolated interior point does not leak options.properties"
  );
  t.deepEqual(
    along(seg, 30, leakedWithUnitsOpts).properties,
    {},
    "interpolated interior point with units does not leak options.properties"
  );
  t.deepEqual(
    along(seg, firstLegKm, leakedOpts).properties,
    {},
    "exact vertex does not leak options.properties"
  );
  t.deepEqual(
    along(seg, 10000, leakedOpts).properties,
    {},
    "past-end distance does not leak options.properties"
  );

  t.end();
});
