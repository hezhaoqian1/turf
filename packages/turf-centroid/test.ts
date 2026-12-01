import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { glob } from "glob";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { featureEach } from "@turf/meta";
import { featureCollection, lineString } from "@turf/helpers";
import { centroid } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

const fixtures = glob.sync(directories.in + "*.geojson").map((input) => {
  const name = path.parse(input).name;
  const base = path.parse(input).base;
  return {
    name,
    filename: base,
    geojson: loadJsonFileSync(input),
    out: directories.out + base,
  };
});

test("centroid", (t) => {
  fixtures.forEach((fixture) => {
    const name = fixture.name;
    const geojson = fixture.geojson;
    const out = fixture.out;
    const centered = centroid(geojson, {
      properties: { "marker-symbol": "circle" },
    });
    const result = featureCollection([centered]);
    featureEach(geojson, (feature) => result.features.push(feature));

    if (process.env.REGEN) writeJsonFileSync(out, result);
    t.deepEqual(result, loadJsonFileSync(out), name);
  });
  t.end();
});

test("centroid -- properties", (t) => {
  const line = lineString([
    [0, 0],
    [1, 1],
  ]);
  const pt = centroid(line, { properties: { foo: "bar" } });
  t.equal(pt.properties.foo, "bar", "translate properties");
  t.end();
});

import fs from "fs";
import type {
  Feature,
  FeatureCollection,
  GeoJsonProperties,
  Geometry,
} from "geojson";
import type { AllGeoJSON } from "@turf/helpers";
import {
  feature,
  geometryCollection,
  multiLineString,
  multiPoint,
  multiPolygon,
  point,
  polygon,
} from "@turf/helpers";

function assertDescriptiveError(
  t: test.Test,
  fn: () => unknown,
  label: string,
  pattern?: RegExp
): void {
  let caught: unknown;
  let threw = false;
  try {
    fn();
  } catch (err) {
    threw = true;
    caught = err;
  }
  t.true(threw, `${label}: throws`);
  t.true(caught instanceof Error, `${label}: throws Error instance`);
  t.false(caught instanceof TypeError, `${label}: does not throw TypeError`);
  if (caught instanceof Error) {
    t.false(
      /coordinates must contain numbers/i.test(caught.message),
      `${label}: does not leak misleading helper error (${caught.message})`
    );
    if (pattern) {
      t.true(
        pattern.test(caught.message),
        `${label}: message matches ${pattern} (${caught.message})`
      );
    }
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

test("centroid -- all 5 upstream fixtures via fs.readdirSync", (t) => {
  const inDir = path.join(__dirname, "test", "in");
  const outDir = path.join(__dirname, "test", "out");
  const files = fs
    .readdirSync(inDir)
    .filter((f) => f.endsWith(".geojson"))
    .sort();
  t.equal(files.length, 5, "finds all 5 upstream fixtures");

  for (const filename of files) {
    const { name } = path.parse(filename);
    const geojson = loadJsonFileSync<Feature | FeatureCollection>(
      path.join(inDir, filename)
    );
    const centered = centroid(geojson, {
      properties: { "marker-symbol": "circle" },
    });
    const result = featureCollection<Geometry>([centered]);
    featureEach(geojson, (feat) => result.features.push(feat));

    const expected = loadJsonFileSync<{
      features: Array<{ geometry: { coordinates: number[] } }>;
    }>(path.join(outDir, filename));
    t.deepEqual(result, expected, `fixture ${name} deepEqual`);
    t.true(
      Object.is(
        centered.geometry.coordinates[0],
        expected.features[0].geometry.coordinates[0]
      ) &&
        Object.is(
          centered.geometry.coordinates[1],
          expected.features[0].geometry.coordinates[1]
        ),
      `fixture ${name} bit-for-bit exact`
    );
  }
  t.end();
});

test("centroid -- CEN-1 overflow, cancellation, subnormals, rounding & validation", (t) => {
  t.deepEqual(
    centroid(
      multiPoint([
        [1e308, 1e308],
        [1e308, 1e308],
      ])
    ).geometry.coordinates,
    [1e308, 1e308],
    "1e308 overflow prevented"
  );

  t.deepEqual(
    centroid(
      multiPoint([
        [Number.MAX_VALUE, -Number.MAX_VALUE],
        [Number.MAX_VALUE, -Number.MAX_VALUE],
      ])
    ).geometry.coordinates,
    [Number.MAX_VALUE, -Number.MAX_VALUE],
    "Number.MAX_VALUE mean exact"
  );

  t.deepEqual(
    centroid(
      multiPoint([
        [1e308, 0],
        [1e308, 0],
        [-1e308, 0],
        [-1e308, 0],
      ])
    ).geometry.coordinates,
    [0, 0],
    "+/-1e308 exact cancellation"
  );

  t.deepEqual(
    centroid(
      multiPoint([
        [1e16, 0],
        [1, 0],
        [-1e16, 0],
      ])
    ).geometry.coordinates,
    [1 / 3, 0],
    "1e16 + 1 - 1e16 cancellation exact"
  );

  t.deepEqual(
    centroid(
      multiPoint([
        [1e100, 0],
        [1e100, 0],
        [1, 0],
        [-1e100, 0],
        [-1e100, 0],
      ])
    ).geometry.coordinates,
    [0.2, 0],
    "1e100 + 1e100 + 1 - 1e100 - 1e100 exact"
  );

  t.deepEqual(
    centroid(
      multiPoint([
        [1e100, 0],
        [1e50, 0],
        [1, 0],
        [-1e100, 0],
        [-1e50, 0],
      ])
    ).geometry.coordinates,
    [0.2, 0],
    "multi-tier 1e100 + 1e50 + 1 cancellation exact"
  );

  t.deepEqual(
    centroid(
      multiPoint([
        [1e16, 0],
        [1, 0],
        [1, 0],
        [1, 0],
        [1, 0],
        [1, 0],
      ])
    ).geometry.coordinates,
    [1666666666666667.5, 0],
    "same-sign wide dynamic-range absorption (1e16 + 5*1)/6 exact"
  );

  t.deepEqual(
    centroid(
      multiPoint([
        [1e308, 0],
        [1e-322, 0],
        [-1e308, 0],
      ])
    ).geometry.coordinates,
    [3.5e-323, 0],
    "full 2098-bit exponent span (1e308 and 1e-322) exact"
  );

  t.deepEqual(
    centroid(
      multiPoint([
        [5e-324, 5e-324],
        [5e-324, 5e-324],
      ])
    ).geometry.coordinates,
    [5e-324, 5e-324],
    "5e-324 subnormals exact"
  );

  t.deepEqual(
    centroid(
      multiPoint([
        [5e-324, 0],
        [0, 0],
      ])
    ).geometry.coordinates,
    [0, 0],
    "subnormal tie-to-even 0.5*MIN_VALUE -> 0"
  );

  t.deepEqual(
    centroid(
      multiPoint([
        [1e-323, 0],
        [5e-324, 0],
      ])
    ).geometry.coordinates,
    [1e-323, 0],
    "subnormal tie-to-even 1.5*MIN_VALUE -> 2*MIN_VALUE"
  );

  // Subnormal-to-normal carry: (2^52 - 1 + 2^52) / 2 = 2^52 - 0.5 -> rounds to even 2^52 = 2^-1022
  const maxSubnormal = 2.225073858507201e-308;
  const minNormal = 2.2250738585072014e-308;
  t.deepEqual(
    centroid(
      multiPoint([
        [maxSubnormal, 0],
        [minNormal, 0],
      ])
    ).geometry.coordinates,
    [minNormal, 0],
    "subnormal-to-normal tie-to-even carry exact"
  );

  // Normal tie-breaker perturbed by 5e-324: (1.5 + 2^-53 + 5e-324) / 4 rounds UP above midpoint
  t.deepEqual(
    centroid(
      multiPoint([
        [1.5, 0],
        [2 ** -53, 0],
        [5e-324, 0],
        [0, 0],
      ])
    ).geometry.coordinates,
    [0.375 + 2 ** -54, 0],
    "5e-324 tie-breaker perturbation on normal midpoint exact"
  );

  // Negative zero normalization
  const negZeroSingle = centroid(point([-0, -0])).geometry.coordinates;
  t.true(
    Object.is(negZeroSingle[0], 0) && Object.is(negZeroSingle[1], 0),
    "-0 single point normalized to +0"
  );
  const negZeroSum = centroid(
    multiPoint([
      [-0, -1],
      [-0, 1],
    ])
  ).geometry.coordinates;
  t.true(
    Object.is(negZeroSum[0], 0) && Object.is(negZeroSum[1], 0),
    "-0 sum normalized to +0"
  );

  // Reject non-finite, non-numeric, <2-elem, and sparse coordinates
  assertDescriptiveError(
    t,
    () =>
      centroid({
        type: "MultiPoint",
        coordinates: [
          [0, 0],
          [Infinity, 0],
        ],
      }),
    "Infinity coordinate",
    /finite/i
  );
  assertDescriptiveError(
    t,
    () =>
      centroid({
        type: "Point",
        coordinates: [-Infinity, 0],
      }),
    "-Infinity coordinate",
    /finite/i
  );
  assertDescriptiveError(
    t,
    () =>
      centroid({
        type: "MultiPoint",
        coordinates: [
          [0, 0],
          [NaN, 0],
        ],
      }),
    "NaN coordinate",
    /finite/i
  );
  assertDescriptiveError(
    t,
    () =>
      centroid({
        type: "Point",
        coordinates: [1, 2, NaN],
      }),
    "NaN Z coordinate",
    /finite/i
  );
  assertDescriptiveError(
    t,
    () =>
      centroid({
        type: "Point",
        coordinates: ["1", 2],
      } as unknown as AllGeoJSON),
    "non-numeric coordinate",
    /finite/i
  );
  assertDescriptiveError(
    t,
    () =>
      centroid({
        type: "Point",
        coordinates: [1],
      }),
    "1-element position",
    /at least 2/i
  );
  assertDescriptiveError(
    t,
    () =>
      centroid({
        type: "Point",
        coordinates: [],
      }),
    "empty Point position",
    /at least 2/i
  );

  const sparsePos: number[] = [];
  sparsePos[1] = 2;
  assertDescriptiveError(
    t,
    () =>
      centroid({
        type: "Point",
        coordinates: sparsePos,
      }),
    "sparse position",
    /sparse/i
  );

  const sparseLine: number[][] = [];
  sparseLine[0] = [0, 0];
  sparseLine[2] = [2, 2];
  assertDescriptiveError(
    t,
    () =>
      centroid({
        type: "LineString",
        coordinates: sparseLine,
      }),
    "sparse LineString coordinates",
    /sparse/i
  );

  t.end();
});

test("centroid -- CEN-2 options validation", (t) => {
  const pt = point([3, 4]);
  const badOptions: Array<[string, unknown]> = [
    ["null", null],
    ["number", 42],
    ["string", "opts"],
    ["boolean", true],
    ["array", []],
    ["Date", new Date()],
    ["Map", new Map()],
    ["Set", new Set()],
    ["RegExp", /abc/],
    ["function", () => undefined],
  ];

  for (const [label, opt] of badOptions) {
    assertDescriptiveError(
      t,
      () => centroid(pt, opt as unknown as { properties?: GeoJsonProperties }),
      `options=${label}`,
      /options/i
    );
  }

  t.deepEqual(
    centroid(pt, undefined).geometry.coordinates,
    [3, 4],
    "options=undefined accepted"
  );
  t.deepEqual(
    centroid(pt, {}).geometry.coordinates,
    [3, 4],
    "options={} accepted"
  );
  const nullProto = Object.create(null) as { properties?: { tag: string } };
  nullProto.properties = { tag: "ok" };
  const fromNullProto = centroid(pt, nullProto);
  t.equal(
    fromNullProto.properties?.tag,
    "ok",
    "options=Object.create(null) accepted"
  );
  const frozenOpt = Object.freeze({ properties: Object.freeze({ a: 1 }) });
  t.equal(centroid(pt, frozenOpt).properties?.a, 1, "frozen options accepted");

  t.end();
});

test("centroid -- CEN-3 unclosed and closed rings", (t) => {
  t.deepEqual(
    centroid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
        ],
      ],
    }).geometry.coordinates,
    [5, 5],
    "unclosed square includes all 4 vertices"
  );

  t.deepEqual(
    centroid({
      type: "Polygon",
      coordinates: [[[5, 5]]],
    }).geometry.coordinates,
    [5, 5],
    "1-point polygon ring includes its only vertex"
  );

  t.deepEqual(
    centroid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 10],
        ],
      ],
    }).geometry.coordinates,
    [5, 5],
    "2-point unclosed ring includes both vertices"
  );

  t.deepEqual(
    centroid({
      type: "Polygon",
      coordinates: [
        [
          [5, 5],
          [5, 5],
        ],
      ],
    }).geometry.coordinates,
    [5, 5],
    "2-point closed ring excludes duplicate closing vertex"
  );

  t.deepEqual(
    centroid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0, 10],
          [10, 0, 20],
          [10, 10, 30],
          [0, 10, 40],
          [0, 0, 10],
        ],
      ],
    }).geometry.coordinates,
    [5, 5],
    "3D closed polygon ring excludes closing vertex"
  );

  t.deepEqual(
    centroid({
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ],
        ],
        [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
        ],
      ],
    }).geometry.coordinates,
    [5, 5],
    "MultiPolygon handles mix of unclosed and closed rings"
  );

  // Closed LineString must NOT drop final vertex
  t.deepEqual(
    centroid(
      lineString([
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 0],
      ])
    ).geometry.coordinates,
    [5, 2.5],
    "LineString does not drop closing vertex"
  );

  // Corrupt closing vertex in a closed ring must still be validated and rejected
  assertDescriptiveError(
    t,
    () =>
      centroid({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 0, NaN],
          ],
        ],
      }),
    "corrupt closing vertex rejected",
    /finite/i
  );

  t.end();
});

test("centroid -- CEN-4 nested GCs, null/empty containers, cycles, frozen & 100k perf", (t) => {
  // Depth-500 nested GeometryCollection
  let nested: AllGeoJSON = { type: "Point", coordinates: [7, 11] };
  for (let i = 0; i < 500; i++) {
    nested = { type: "GeometryCollection", geometries: [nested] };
  }
  t.deepEqual(
    centroid(nested).geometry.coordinates,
    [7, 11],
    "depth-500 nested GeometryCollection succeeds"
  );

  // Non-cyclic shared DAG GeometryCollection
  const sharedSub = geometryCollection([
    { type: "Point", coordinates: [2, 6] },
  ]);
  const dag = {
    type: "GeometryCollection" as const,
    geometries: [
      sharedSub.geometry,
      sharedSub.geometry,
      { type: "Point" as const, coordinates: [8, 0] },
    ],
  };
  t.deepEqual(
    centroid(dag as unknown as AllGeoJSON).geometry.coordinates,
    [4, 4],
    "non-cyclic DAG GeometryCollection visits both branches"
  );

  // Direct and mutual cyclic GeometryCollections
  const selfCycle: { type: "GeometryCollection"; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [],
  };
  selfCycle.geometries.push(selfCycle);
  assertDescriptiveError(
    t,
    () => centroid(selfCycle as unknown as AllGeoJSON),
    "self-cyclic GeometryCollection",
    /circular/i
  );

  const cycA: { type: "GeometryCollection"; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [],
  };
  const cycB: { type: "GeometryCollection"; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [cycA],
  };
  cycA.geometries.push(cycB);
  assertDescriptiveError(
    t,
    () => centroid(cycA as unknown as AllGeoJSON),
    "mutual cyclic GeometryCollection",
    /circular/i
  );

  // RFC 7946 Feature(null) skipped inside FeatureCollection with valid sibling
  t.deepEqual(
    centroid(
      featureCollection([
        feature(null),
        point([4, 8]),
        feature(null),
      ]) as unknown as AllGeoJSON
    ).geometry.coordinates,
    [4, 8],
    "Feature(null) in FeatureCollection skipped cleanly"
  );

  // GC([null]) and FC([null]) throw descriptive Error (not TypeError)
  assertDescriptiveError(
    t,
    () =>
      centroid({
        type: "GeometryCollection",
        geometries: [null],
      } as unknown as AllGeoJSON),
    "GC([null])"
  );
  assertDescriptiveError(
    t,
    () =>
      centroid({
        type: "FeatureCollection",
        features: [null],
      } as unknown as AllGeoJSON),
    "FC([null])"
  );

  // Empty containers throw descriptive empty-coordinates Error
  const emptyCases: Array<[string, unknown]> = [
    ["FeatureCollection([])", { type: "FeatureCollection", features: [] }],
    ["Feature(null)", { type: "Feature", properties: {}, geometry: null }],
    [
      "FC([Feature(null)])",
      {
        type: "FeatureCollection",
        features: [{ type: "Feature", properties: {}, geometry: null }],
      },
    ],
    ["GeometryCollection([])", { type: "GeometryCollection", geometries: [] }],
    ["Polygon([])", { type: "Polygon", coordinates: [] }],
    ["Polygon([[]])", { type: "Polygon", coordinates: [[]] }],
    ["MultiPolygon([])", { type: "MultiPolygon", coordinates: [] }],
    ["LineString([])", { type: "LineString", coordinates: [] }],
    ["MultiPoint([])", { type: "MultiPoint", coordinates: [] }],
    ["MultiLineString([])", { type: "MultiLineString", coordinates: [] }],
  ];
  for (const [label, input] of emptyCases) {
    assertDescriptiveError(
      t,
      () => centroid(input as unknown as AllGeoJSON),
      `empty ${label}`,
      /no coordinates/i
    );
  }

  // Invalid top-level geojson
  for (const [label, bad] of [
    ["null", null],
    ["undefined", undefined],
    ["primitive", 123],
    ["array", []],
    ["unknown type", { type: "Mystery" }],
  ] as Array<[string, unknown]>) {
    assertDescriptiveError(
      t,
      () => centroid(bad as unknown as AllGeoJSON),
      `geojson=${label}`
    );
  }

  // Deep-frozen input
  const frozen = deepFreeze(
    featureCollection<Geometry>([
      polygon([
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ]),
      multiLineString([
        [
          [0, 0],
          [10, 10],
        ],
      ]),
    ])
  );
  t.deepEqual(
    centroid(frozen, Object.freeze({})).geometry.coordinates,
    [5, 5],
    "deep-frozen FeatureCollection succeeds without mutation"
  );

  // 100,000-vertex input exact and fast
  const n = 100000;
  const bigCoords: number[][] = new Array(n);
  for (let i = 0; i < n; i++) {
    bigCoords[i] = [i, -i * 2];
  }
  const t0 = Date.now();
  const bigRes = centroid(lineString(bigCoords)).geometry.coordinates;
  const elapsedMs = Date.now() - t0;
  t.deepEqual(
    bigRes,
    [(n - 1) / 2, -(n - 1)],
    `100k-vertex LineString exact (${elapsedMs}ms)`
  );

  t.end();
});

test("centroid -- CEN-5 unweighted vertex-mean & properties contract preserved", (t) => {
  // Holed polygon averages all exterior + hole vertices (unweighted vertex-mean contract)
  const holed = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [1, 1],
      [3, 1],
      [3, 3],
      [1, 3],
      [1, 1],
    ],
  ]);
  // Outer sum = (20, 20), hole sum = (8, 8), total 8 vertices -> (28/8, 28/8) = (3.5, 3.5)
  t.deepEqual(
    centroid(holed).geometry.coordinates,
    [3.5, 3.5],
    "holed polygon preserves unweighted vertex-mean contract"
  );

  const props = { id: 42 };
  const out = centroid(
    multiPolygon([
      [
        [
          [0, 0],
          [2, 0],
          [2, 2],
          [0, 2],
          [0, 0],
        ],
      ],
    ]),
    { properties: props }
  );
  t.equal(out.properties, props, "options.properties pass-through preserved");

  t.end();
});
