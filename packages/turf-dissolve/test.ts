import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { polygon, point, featureCollection } from "@turf/helpers";
import { dissolve } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SKIP = [];

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

const fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename),
  };
});

test("turf-dissolve", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    if (-1 !== SKIP.indexOf(filename)) {
      continue;
    }
    const propertyName = geojson.propertyName;
    const results = dissolve(geojson, { propertyName });

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEquals(results, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

test("dissolve -- throw", (t) => {
  const poly = polygon([
    [
      [-61, 27],
      [-59, 27],
      [-59, 29],
      [-61, 29],
      [-61, 27],
    ],
  ]);
  const pt = point([-62, 29]);

  t.throws(
    () => dissolve(null),
    /No featureCollection passed/,
    "missing featureCollection"
  );
  t.throws(
    () => dissolve(poly),
    /Invalid input to dissolve, FeatureCollection required/,
    "invalid featureCollection"
  );
  t.throws(
    () => dissolve(featureCollection([poly, pt])),
    /Invalid input to dissolve: must be a Polygon, given Point/,
    "invalid collection type"
  );
  t.end();
});

test("dissolve -- properties", (t) => {
  var features = featureCollection([
    polygon(
      [
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [1, 0],
          [0, 0],
        ],
      ],
      { combine: "yes" }
    ),
    polygon(
      [
        [
          [0, -1],
          [0, 0],
          [1, 0],
          [1, -1],
          [0, -1],
        ],
      ],
      { combine: "yes" }
    ),
    polygon(
      [
        [
          [1, -1],
          [1, 0],
          [2, 0],
          [2, -1],
          [1, -1],
        ],
      ],
      { combine: "no" }
    ),
  ]);

  var results = dissolve(features, { propertyName: "combine" });
  t.equals(results.features[0].properties.combine, "yes");
  t.equals(results.features[1].properties.combine, "no");

  t.end();
});

test("dissolve - unable to complete output ring - issue 2420", (t) => {
  // Test example copied from https://github.com/Turfjs/turf/issues/2420

  const poly1 = polygon([
    [
      [54.674471560746106, -2.669669459403366],
      [54.66827243056676, -2.590808846502601],
      [54.61818656347785, -2.5731465650016876],
      [54.59479733372542, -2.5582148982951005],
      [54.52907798654607, -2.5983186383573154],
      [54.533564730328536, -2.68329182348515],
      [54.58040270977906, -2.713147336590615],
      [54.60545643615633, -2.7220126907386035],
      [54.674471560746106, -2.669669459403366],
    ],
  ]);

  const poly2 = polygon([
    [
      [54.59029423717366, -2.4733591205361],
      [54.59479733372542, -2.5582148982951005],
      [54.61818656347788, -2.573146565001703],
      [54.66827243056676, -2.590808846502601],
      [54.73723247700517, -2.538498282632361],
      [54.730995571183335, -2.4597687064449976],
      [54.655899262660675, -2.433377660227877],
      [54.59029423717366, -2.4733591205361],
    ],
  ]);

  // This used to fail with "Unable to complete output ring ..."
  t.doesNotThrow(
    () => dissolve(featureCollection([poly1, poly2])),
    "does not throw"
  );

  t.end();
});

test("dissolve -- empty collection and chunked large inputs (DIS-A1)", (t) => {
  const sq = (x0: number, y0: number, x1: number, y1: number) => [
    [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0],
    ],
  ];

  // Empty FeatureCollection returns empty FeatureCollection in both modes
  t.deepEquals(
    dissolve(featureCollection([])),
    featureCollection([]),
    "DIS-A1: empty FC without propertyName returns empty FC"
  );
  t.deepEquals(
    dissolve(featureCollection([]), { propertyName: "g" }),
    featureCollection([]),
    "DIS-A1: empty FC with propertyName returns empty FC"
  );

  // Degenerate zero-area valid polygons return empty FeatureCollection cleanly
  const degen = polygon(
    [
      [
        [0, 0],
        [0, 0],
        [0, 0],
        [0, 0],
      ],
    ],
    { g: "d" }
  );
  t.deepEquals(
    dissolve(featureCollection([degen])),
    featureCollection([]),
    "DIS-A1: single degenerate polygon returns empty FC"
  );
  t.deepEquals(
    dissolve(featureCollection(new Array(16385).fill(degen))),
    featureCollection([]),
    "DIS-A1: 16,385 degenerate polygons across chunk boundary return empty FC"
  );

  // 16,385 real contiguous unit squares cross the 16,384 chunk boundary
  const boundaryFeats = new Array(16385);
  for (let i = 0; i < 16385; i++) {
    boundaryFeats[i] = polygon(sq(i, 0, i + 1, 1));
  }
  const boundaryRes = dissolve(featureCollection(boundaryFeats));
  t.equal(
    boundaryRes.features.length,
    1,
    "DIS-A1: 16,385 contiguous squares dissolve into 1 polygon"
  );
  const boundaryXs = boundaryRes.features[0].geometry.coordinates[0].map(
    (p) => p[0]
  );
  t.equal(Math.min(...boundaryXs), 0, "DIS-A1: chunk boundary minX = 0");
  t.equal(
    Math.max(...boundaryXs),
    16385,
    "DIS-A1: chunk boundary maxX = 16385"
  );

  // 150,000 polygons exceed V8 Function.prototype.apply stack limit (~130k)
  const hugeFeats = new Array(150000).fill(degen);
  hugeFeats[0] = polygon(sq(0, 0, 1, 1), { g: "d" });
  hugeFeats[149999] = polygon(sq(1, 0, 2, 1), { g: "d" });

  const hugeRes = dissolve(featureCollection(hugeFeats));
  t.equal(
    hugeRes.features.length,
    1,
    "DIS-A1: 150,000 polygons (!propertyName) dissolve without RangeError"
  );
  const hugeXs = hugeRes.features[0].geometry.coordinates[0].map((p) => p[0]);
  t.equal(Math.min(...hugeXs), 0, "DIS-A1: 150k !propertyName minX = 0");
  t.equal(Math.max(...hugeXs), 2, "DIS-A1: 150k !propertyName maxX = 2");

  const hugeGrouped = dissolve(featureCollection(hugeFeats), {
    propertyName: "g",
  });
  t.equal(
    hugeGrouped.features.length,
    1,
    "DIS-A1: 150,000 polygons (propertyName) dissolve without RangeError"
  );
  t.equal(
    hugeGrouped.features[0].properties?.g,
    "d",
    "DIS-A1: 150k propertyName preserved"
  );

  t.end();
});

test("dissolve -- RFC 7946 properties: null preservation (DIS-A2)", (t) => {
  type DissolveInput = Parameters<typeof dissolve>[0];
  const asInput = (value: unknown): DissolveInput => value as DissolveInput;
  const sq = (x0: number, y0: number, x1: number, y1: number) => [
    [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0],
    ],
  ];

  // properties: null feature alongside keyed feature is preserved (not dropped)
  const mixed = asInput({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: null,
        geometry: { type: "Polygon", coordinates: sq(0, 0, 5, 5) },
      },
      {
        type: "Feature",
        properties: { g: "a" },
        geometry: { type: "Polygon", coordinates: sq(10, 0, 15, 5) },
      },
    ],
  });
  const mixedRes = dissolve(mixed, { propertyName: "g" });
  t.equal(
    mixedRes.features.length,
    2,
    "DIS-A2: properties: null feature is not dropped"
  );
  t.deepEqual(
    mixedRes.features.map((f) => f.properties?.g),
    ["undefined", "a"],
    "DIS-A2: properties: null grouped under 'undefined' alongside keyed feature"
  );

  // Adjacent properties: null and missing-key {} dissolve together into 'undefined'
  const adjacent = asInput({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: null,
        geometry: { type: "Polygon", coordinates: sq(0, 0, 5, 5) },
      },
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Polygon", coordinates: sq(5, 0, 10, 5) },
      },
    ],
  });
  const adjRes = dissolve(adjacent, { propertyName: "g" });
  t.equal(
    adjRes.features.length,
    1,
    "DIS-A2: adjacent properties: null and missing property merge into 1 polygon"
  );
  t.equal(
    adjRes.features[0].properties?.g,
    "undefined",
    "DIS-A2: merged group preserves 'undefined' compat key"
  );

  // Without propertyName, properties: null features also dissolve cleanly
  const ungroupedRes = dissolve(adjacent);
  t.equal(
    ungroupedRes.features.length,
    1,
    "DIS-A2: properties: null dissolves cleanly when propertyName is omitted"
  );

  t.end();
});

test("dissolve -- typed property grouping and __proto__ safety (DIS-A3)", (t) => {
  const sq = (x0: number, y0: number, x1: number, y1: number) => [
    [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0],
    ],
  ];

  // Number 1 vs string "1" stay distinct and keep original types
  const numVsStr = dissolve(
    featureCollection([
      polygon(sq(0, 0, 5, 5), { g: 1 }),
      polygon(sq(5, 0, 10, 5), { g: "1" }),
      polygon(sq(0, 5, 5, 10), { g: 1 }),
    ]),
    { propertyName: "g" }
  );
  t.equal(
    numVsStr.features.length,
    2,
    "DIS-A3: adjacent { g: 1 } and { g: '1' } do not collide"
  );
  t.strictEqual(
    numVsStr.features[0].properties?.g,
    1,
    "DIS-A3: numeric property value preserved as number"
  );
  t.strictEqual(
    numVsStr.features[1].properties?.g,
    "1",
    "DIS-A3: string property value preserved as string"
  );

  // Boolean true vs string "true" vs boolean false
  const boolVsStr = dissolve(
    featureCollection([
      polygon(sq(0, 0, 5, 5), { g: true }),
      polygon(sq(5, 0, 10, 5), { g: "true" }),
      polygon(sq(10, 0, 15, 5), { g: false }),
    ]),
    { propertyName: "g" }
  );
  t.equal(
    boolVsStr.features.length,
    3,
    "DIS-A3: true, 'true', and false stay distinct"
  );
  t.strictEqual(boolVsStr.features[0].properties?.g, true);
  t.strictEqual(boolVsStr.features[1].properties?.g, "true");
  t.strictEqual(boolVsStr.features[2].properties?.g, false);

  // null vs "null" vs missing ("undefined")
  const nullVsStr = dissolve(
    featureCollection([
      polygon(sq(0, 0, 5, 5), { g: null }),
      polygon(sq(5, 0, 10, 5), { g: "null" }),
      polygon(sq(10, 0, 15, 5), {}),
    ]),
    { propertyName: "g" }
  );
  t.equal(
    nullVsStr.features.length,
    3,
    "DIS-A3: null, 'null', and missing property stay distinct"
  );
  t.strictEqual(nullVsStr.features[0].properties?.g, null);
  t.strictEqual(nullVsStr.features[1].properties?.g, "null");
  t.strictEqual(nullVsStr.features[2].properties?.g, "undefined");

  // SameValueZero edge values: -0 merges with 0, NaN merges with NaN
  const specialNums = dissolve(
    featureCollection([
      polygon(sq(0, 0, 2, 2), { g: -0 }),
      polygon(sq(2, 0, 4, 2), { g: 0 }),
      polygon(sq(10, 0, 12, 2), { g: NaN }),
      polygon(sq(12, 0, 14, 2), { g: NaN }),
    ]),
    { propertyName: "g" }
  );
  t.equal(
    specialNums.features.length,
    2,
    "DIS-A3: -0/0 and NaN/NaN group cleanly via Map SameValueZero"
  );
  t.ok(
    Object.is(specialNums.features[0].properties?.g, 0),
    "DIS-A3: -0 normalized to +0"
  );
  t.ok(
    Number.isNaN(specialNums.features[1].properties?.g),
    "DIS-A3: NaN key preserved"
  );

  // Value "__proto__", "constructor", "toString" are preserved, never dropped
  const protoVals = dissolve(
    featureCollection([
      polygon(sq(0, 0, 5, 5), { g: "__proto__" }),
      polygon(sq(5, 0, 10, 5), { g: "__proto__" }),
      polygon(sq(10, 0, 15, 5), { g: "constructor" }),
    ]),
    { propertyName: "g" }
  );
  t.equal(
    protoVals.features.length,
    2,
    "DIS-A3: '__proto__' and 'constructor' values preserved"
  );
  t.strictEqual(protoVals.features[0].properties?.g, "__proto__");
  t.strictEqual(protoVals.features[1].properties?.g, "constructor");

  // Prototype-inherited propertyName ('toString') is not read from Object.prototype
  const protoPropName = dissolve(
    featureCollection([
      polygon(sq(0, 0, 5, 5), {}),
      polygon(sq(5, 0, 10, 5), { toString: "own" }),
    ]),
    { propertyName: "toString" }
  );
  t.equal(
    protoPropName.features.length,
    2,
    "DIS-A3: inherited Object.prototype.toString is ignored"
  );
  t.strictEqual(protoPropName.features[0].properties?.toString, "undefined");
  t.strictEqual(protoPropName.features[1].properties?.toString, "own");

  // propertyName === "__proto__" defines own enumerable key safely without prototype mutation
  const protoKey1: Record<string, unknown> = {};
  Object.defineProperty(protoKey1, "__proto__", {
    value: "k1",
    writable: true,
    enumerable: true,
    configurable: true,
  });
  const protoKey2: Record<string, unknown> = {};
  Object.defineProperty(protoKey2, "__proto__", {
    value: "k1",
    writable: true,
    enumerable: true,
    configurable: true,
  });
  const protoNameRes = dissolve(
    featureCollection([
      polygon(sq(0, 0, 5, 5), protoKey1),
      polygon(sq(5, 0, 10, 5), protoKey2),
    ]),
    { propertyName: "__proto__" }
  );
  t.equal(protoNameRes.features.length, 1);
  const outProps = protoNameRes.features[0].properties;
  t.ok(
    outProps !== null &&
      Object.prototype.hasOwnProperty.call(outProps, "__proto__"),
    "DIS-A3: own __proto__ property defined on output"
  );
  t.strictEqual(outProps?.["__proto__"], "k1");
  t.equal(
    Object.getPrototypeOf(outProps),
    Object.prototype,
    "DIS-A3: output properties prototype is unpolluted"
  );

  // Null-prototype feature.properties works cleanly
  const nullProtoProps = Object.create(null) as Record<string, unknown>;
  nullProtoProps.g = "np";
  const nullProtoRes = dissolve(
    featureCollection([polygon(sq(0, 0, 2, 2), nullProtoProps)]),
    { propertyName: "g" }
  );
  t.equal(nullProtoRes.features.length, 1);
  t.strictEqual(nullProtoRes.features[0].properties?.g, "np");

  t.end();
});

test("dissolve -- options, finite coordinate, and LinearRing validation (DIS-A4)", (t) => {
  type DissolveInput = Parameters<typeof dissolve>[0];
  type DissolveOptions = Parameters<typeof dissolve>[1];
  const asInput = (value: unknown): DissolveInput => value as DissolveInput;
  const asOpts = (value: unknown): DissolveOptions => value as DissolveOptions;

  const assertCleanError = (
    fn: () => void,
    label: string,
    expectedRe?: RegExp
  ) => {
    let caught: unknown;
    let threw = false;
    try {
      fn();
    } catch (err) {
      threw = true;
      caught = err;
    }
    t.ok(threw, `${label}: throws`);
    t.ok(caught instanceof Error, `${label}: throws Error`);
    t.notOk(
      caught instanceof TypeError,
      `${label}: not an unhandled TypeError`
    );
    if (caught instanceof Error) {
      t.notOk(
        /Tried to create degenerate segment/i.test(caught.message),
        `${label}: no leaked polyclip error`
      );
      if (expectedRe) {
        t.ok(
          expectedRe.test(caught.message),
          `${label}: error "${caught.message}" matches ${expectedRe}`
        );
      }
    }
  };

  const validOuter = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const validPoly = polygon([validOuter]);
  const validFc = featureCollection([validPoly]);
  const mkFc = (coordinates: unknown) =>
    asInput({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {},
          geometry: { type: "Polygon", coordinates },
        },
      ],
    });

  // Invalid options values
  for (const [label, badOpts] of [
    ["options=null", null],
    ["options=false", false],
    ["options=0", 0],
    ["options=123", 123],
    ["options='combine'", "combine"],
    ["options=[]", []],
  ] as Array<[string, unknown]>) {
    assertCleanError(
      () => dissolve(validFc, asOpts(badOpts)),
      `DIS-A4: ${label}`,
      /options is invalid/
    );
  }

  // Valid Object.create(null) and frozen options succeed
  t.doesNotThrow(
    () => dissolve(validFc, Object.create(null) as DissolveOptions),
    "DIS-A4: options = Object.create(null) succeeds"
  );
  t.doesNotThrow(
    () => dissolve(validFc, Object.freeze({ propertyName: "g" })),
    "DIS-A4: frozen options succeed"
  );

  // Invalid propertyName types
  for (const [label, badProp] of [
    ["propertyName=123", 123],
    ["propertyName=null", null],
    ["propertyName=true", true],
    ["propertyName={}", {}],
  ] as Array<[string, unknown]>) {
    assertCleanError(
      () => dissolve(validFc, asOpts({ propertyName: badProp })),
      `DIS-A4: ${label}`,
      /propertyName must be a string/
    );
  }

  // Malformed containers / sparse features / Feature(null)
  const sparseFeats: unknown[] = [validPoly];
  sparseFeats.length = 2;
  for (const [label, badFc] of [
    ["features=null", { type: "FeatureCollection", features: null }],
    ["features=undefined", { type: "FeatureCollection" }],
    ["features='abc'", { type: "FeatureCollection", features: "abc" }],
    [
      "Feature(null)",
      {
        type: "FeatureCollection",
        features: [{ type: "Feature", properties: {}, geometry: null }],
      },
    ],
    ["sparse features", { type: "FeatureCollection", features: sparseFeats }],
  ] as Array<[string, unknown]>) {
    assertCleanError(() => dissolve(asInput(badFc)), `DIS-A4: ${label}`);
  }

  // Non-finite, non-numeric, short, sparse coordinates
  const sparseRing: unknown[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 0],
  ];
  delete sparseRing[1];
  const sparsePos: unknown[] = [0, 0];
  delete sparsePos[1];
  const sparseRings: unknown[] = [validOuter];
  sparseRings.length = 2;

  for (const [label, badCoords] of [
    [
      "Infinity",
      [
        [
          [0, 0],
          [Infinity, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    ],
    [
      "-Infinity",
      [
        [
          [0, 0],
          [-Infinity, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    ],
    [
      "NaN",
      [
        [
          [0, 0],
          [NaN, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    ],
    [
      "3D NaN Z",
      [
        [
          [0, 0, 1],
          [10, 0, NaN],
          [10, 10, 1],
          [0, 0, 1],
        ],
      ],
    ],
    [
      "string coord",
      [
        [
          ["0", 0],
          [10, 0],
          [10, 10],
          ["0", 0],
        ],
      ],
    ],
    ["1-element position", [[[0], [10, 0], [10, 10], [0]]]],
    [
      "unclosed ring",
      [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
        ],
      ],
    ],
    [
      "<4 positions",
      [
        [
          [0, 0],
          [10, 0],
          [0, 0],
        ],
      ],
    ],
    ["1-vertex hole", [validOuter, [[2, 2]]]],
    ["empty hole", [validOuter, []]],
    ["empty Polygon coordinates", []],
    ["sparse rings array", sparseRings],
    ["sparse ring positions", [sparseRing]],
    ["sparse position coords", [[sparsePos, [10, 0], [10, 10], sparsePos]]],
    ["4D coords disguised as Polygon", [[validOuter]]],
  ] as Array<[string, unknown]>) {
    assertCleanError(() => dissolve(mkFc(badCoords)), `DIS-A4: ${label}`);
  }

  // Valid 3D coordinates (including differing closing Z) and extended-lon holed polygons succeed
  const res3d = dissolve(
    mkFc([
      [
        [0, 0, 10],
        [5, 0, 20],
        [5, 5, 30],
        [0, 5, 40],
        [0, 0, 99],
      ],
    ])
  );
  t.equal(res3d.features.length, 1, "DIS-A4: valid 3D XY-closed ring succeeds");

  // Extended-lon [170..190] holed polygon preserves hole and RFC 7946 winding
  const amRes = dissolve(
    featureCollection([
      polygon([
        [
          [170, 0],
          [190, 0],
          [190, 10],
          [170, 10],
          [170, 0],
        ],
        [
          [175, 2],
          [175, 8],
          [185, 8],
          [185, 2],
          [175, 2],
        ],
      ]),
    ])
  );
  t.equal(amRes.features.length, 1);
  t.equal(
    amRes.features[0].geometry.coordinates.length,
    2,
    "DIS-A4: extended-lon antimeridian polygon preserves interior hole"
  );

  t.end();
});

test("dissolve -- independent output properties and input immutability (DIS-A5)", (t) => {
  const sq = (x0: number, y0: number, x1: number, y1: number) => [
    [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0],
    ],
  ];

  // Grouped disjoint polygons have distinct properties objects
  const groupedFc = featureCollection([
    polygon(sq(0, 0, 1, 1), { g: "a", extra: 1 }),
    polygon(sq(10, 0, 11, 1), { g: "a", extra: 2 }),
  ]);
  const beforeGrouped = JSON.stringify(groupedFc);
  const groupedRes = dissolve(groupedFc, { propertyName: "g" });

  t.equal(groupedRes.features.length, 2);
  t.notEqual(
    groupedRes.features[0].properties,
    groupedRes.features[1].properties,
    "DIS-A5: sibling polygons in same property group have distinct properties objects"
  );
  if (groupedRes.features[0].properties) {
    groupedRes.features[0].properties.mutated = true;
  }
  t.equal(
    groupedRes.features[1].properties?.mutated,
    undefined,
    "DIS-A5: mutating one sibling property does not leak to another"
  );
  t.equal(
    JSON.stringify(groupedFc),
    beforeGrouped,
    "DIS-A5: grouped dissolve does not mutate caller input"
  );

  // Ungrouped disjoint polygons also have distinct properties objects
  const ungroupedFc = featureCollection([
    polygon(sq(0, 0, 1, 1)),
    polygon(sq(10, 0, 11, 1)),
  ]);
  const beforeUngrouped = JSON.stringify(ungroupedFc);
  const ungroupedRes = dissolve(ungroupedFc);

  t.equal(ungroupedRes.features.length, 2);
  t.notEqual(
    ungroupedRes.features[0].properties,
    ungroupedRes.features[1].properties,
    "DIS-A5: ungrouped sibling polygons have distinct properties objects"
  );
  if (ungroupedRes.features[0].properties) {
    ungroupedRes.features[0].properties.mutated = true;
  }
  t.equal(
    ungroupedRes.features[1].properties?.mutated,
    undefined,
    "DIS-A5: mutating ungrouped sibling property does not leak to another"
  );
  t.equal(
    JSON.stringify(ungroupedFc),
    beforeUngrouped,
    "DIS-A5: ungrouped dissolve does not mutate caller input"
  );

  t.end();
});
