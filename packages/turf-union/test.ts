import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import {
  type FeatureCollection,
  type Polygon,
  type MultiPolygon,
} from "geojson";
import { union } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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

test("union", function (t) {
  for (const { name, geojson, filename } of fixtures) {
    // Only test the input fixture this way if there is a corresponding output
    // fixture to compare.
    if (fs.existsSync(path.join(directories.out, filename))) {
      const result = union(geojson);
      if (result === null) {
        t.fail("result was null");
      }

      if (process.env.REGEN)
        writeJsonFileSync(directories.out + filename, result);
      t.deepEqual(result, loadJsonFileSync(directories.out + filename), name);
    }
  }
  t.end();
});

test("union - unable to complete output ring ex 1 - issue 1983", function (t) {
  const polys = loadJsonFileSync(
    directories.in + "unable-to-complete-output-ring-1983-1.geojson"
  ) as FeatureCollection<Polygon>;

  // This used to fail with "Unable to complete output ring starting at ..."
  t.doesNotThrow(() => union(polys), "does not throw");

  t.end();
});

test("union - unable to complete output ring ex 2 - issue 1983", function (t) {
  const polys = loadJsonFileSync(
    directories.in + "unable-to-complete-output-ring-1983-2.geojson"
  ) as FeatureCollection<Polygon>;

  // This used to fail with "Unable to complete output ring starting at ..."
  t.doesNotThrow(() => union(polys), "does not throw");

  t.end();
});

test("union - maximum call stack size exceeded - issue 2317", function (t) {
  const polys = loadJsonFileSync(
    directories.in + "maximum-callstack-size-exceeded-2317.geojson"
  ) as FeatureCollection<MultiPolygon>;

  // This used to fail with "Maximum call stack size exceeded ..."
  t.doesNotThrow(() => union(polys), "does not throw");

  t.end();
});

test("union - unable to find segment ex 1 - issue 2258", function (t) {
  // Example from https://github.com/Turfjs/turf/issues/2258#issue-1125017544
  const polys = loadJsonFileSync(
    directories.in + "unable-to-find-segment-2258-1.geojson"
  ) as FeatureCollection<MultiPolygon>;

  // This used to fail with "Unable to find segment ..."
  t.doesNotThrow(() => union(polys), "does not throw");

  t.end();
});

test("union - unable to find segment ex 2 - issue 2258", function (t) {
  // Example from https://github.com/Turfjs/turf/issues/2258#issuecomment-1635573555
  const polys = loadJsonFileSync(
    directories.in + "unable-to-find-segment-2258-2.geojson"
  ) as FeatureCollection<MultiPolygon>;

  // This used to fail with "Unable to find segment ..."
  t.doesNotThrow(() => union(polys), "does not throw");

  t.end();
});

test("union -- input validation guards (UNI-A1..A3) and valid edge cases", (t) => {
  type UnionInput = FeatureCollection<Polygon | MultiPolygon>;
  type UnionOptions = Parameters<typeof union>[1];

  const asInput = (value: unknown): UnionInput =>
    value as unknown as UnionInput;
  const polyFeat = (
    coordinates: unknown,
    properties: Record<string, unknown> | null = {}
  ) => ({
    type: "Feature",
    properties,
    geometry: { type: "Polygon", coordinates },
  });
  const mpFeat = (coordinates: unknown) => ({
    type: "Feature",
    properties: {},
    geometry: { type: "MultiPolygon", coordinates },
  });
  const fc = (features: unknown[]) =>
    asInput({ type: "FeatureCollection", features });

  const sq = polyFeat([
    [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
      [0, 0],
    ],
  ]);
  const sq2 = polyFeat([
    [
      [2, 0],
      [6, 0],
      [6, 4],
      [2, 4],
      [2, 0],
    ],
  ]);
  const sqDisjoint = polyFeat([
    [
      [10, 0],
      [12, 0],
      [12, 2],
      [10, 2],
      [10, 0],
    ],
  ]);

  const assertCleanDomainError = (
    fn: () => unknown,
    label: string,
    pattern?: RegExp
  ) => {
    let caught: unknown;
    let threw = false;
    try {
      fn();
    } catch (err) {
      caught = err;
      threw = true;
    }
    if (!threw) {
      t.fail(`${label} should throw`);
      return;
    }
    const isDomainError =
      caught instanceof Error &&
      !(caught instanceof TypeError) &&
      !(caught instanceof RangeError);
    const msg = caught instanceof Error ? caught.message : String(caught);
    t.true(
      isDomainError && (!pattern || pattern.test(msg)),
      `${label} throws clean domain Error (not TypeError): ${msg}`
    );
  };

  // UNI-A1: Top-level null/undefined/non-object features
  assertCleanDomainError(
    () => union(asInput(null)),
    "UNI-A1: features = null",
    /features/i
  );
  assertCleanDomainError(
    () => union(asInput(undefined)),
    "UNI-A1: features = undefined",
    /features/i
  );
  assertCleanDomainError(
    () => union(asInput(42)),
    "UNI-A1: features = 42",
    /features/i
  );
  assertCleanDomainError(
    () => union(asInput([])),
    "UNI-A1: features = []",
    /features/i
  );
  assertCleanDomainError(
    () => union(asInput("bad")),
    "UNI-A1: features = 'bad'",
    /features/i
  );

  // UNI-A1: Malformed FeatureCollection / GeometryCollection / Feature containers
  const sparseFeatures: unknown[] = [sq, sq2];
  delete sparseFeatures[1];

  const malformedContainers: Array<[string, unknown]> = [
    [
      "UNI-A1: FeatureCollection missing features",
      { type: "FeatureCollection" },
    ],
    [
      "UNI-A1: FeatureCollection features=null",
      { type: "FeatureCollection", features: null },
    ],
    [
      "UNI-A1: FeatureCollection features=[sq, null]",
      { type: "FeatureCollection", features: [sq, null] },
    ],
    [
      "UNI-A1: FeatureCollection features=[sq, undefined]",
      { type: "FeatureCollection", features: [sq, undefined] },
    ],
    [
      "UNI-A1: FeatureCollection sparse features array",
      { type: "FeatureCollection", features: sparseFeatures },
    ],
    [
      "UNI-A1: FeatureCollection features=[sq, 42]",
      { type: "FeatureCollection", features: [sq, 42] },
    ],
    [
      "UNI-A1: FeatureCollection features=[sq, {}]",
      { type: "FeatureCollection", features: [sq, {}] },
    ],
    [
      "UNI-A1: FeatureCollection features=[sq, barePolygon]",
      { type: "FeatureCollection", features: [sq, sq2.geometry] },
    ],
    [
      "UNI-A1: Feature missing geometry",
      {
        type: "FeatureCollection",
        features: [sq, { type: "Feature", properties: {} }],
      },
    ],
    [
      "UNI-A1: GeometryCollection missing geometries",
      { type: "GeometryCollection" },
    ],
    [
      "UNI-A1: GeometryCollection geometries=null",
      { type: "GeometryCollection", geometries: null },
    ],
    [
      "UNI-A1: GeometryCollection geometries=[poly, null]",
      { type: "GeometryCollection", geometries: [sq.geometry, null] },
    ],
    [
      "UNI-A1: Feature with malformed GeometryCollection",
      {
        type: "FeatureCollection",
        features: [
          sq,
          {
            type: "Feature",
            properties: {},
            geometry: { type: "GeometryCollection" },
          },
        ],
      },
    ],
    [
      "UNI-A1: Nested malformed GeometryCollection",
      {
        type: "GeometryCollection",
        geometries: [sq.geometry, { type: "GeometryCollection" }],
      },
    ],
  ];
  for (const [label, input] of malformedContainers) {
    assertCleanDomainError(() => union(asInput(input)), label);
  }

  // UNI-A1: Feature(null) and non-polygon geometries (incl. closed MultiLineString)
  const nullFeat = { type: "Feature", properties: {}, geometry: null };
  const closedMls = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "MultiLineString",
      coordinates: [
        [
          [2, 0],
          [6, 0],
          [6, 4],
          [2, 4],
          [2, 0],
        ],
      ],
    },
  };
  const ptFeat = {
    type: "Feature",
    properties: {},
    geometry: { type: "Point", coordinates: [1, 1] },
  };
  const lineFeat = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 0],
        [4, 4],
      ],
    },
  };

  assertCleanDomainError(
    () => union(fc([sq, nullFeat])),
    "UNI-A1: 2-feature [Polygon, Feature(null)]",
    /polygon/i
  );
  assertCleanDomainError(
    () => union(fc([sq, sq2, nullFeat])),
    "UNI-A1: 3-feature [Polygon, Polygon, Feature(null)]",
    /polygon/i
  );
  assertCleanDomainError(
    () => union(fc([sq, closedMls])),
    "UNI-A1: closed MultiLineString + Polygon",
    /polygon/i
  );
  assertCleanDomainError(
    () => union(fc([closedMls, closedMls])),
    "UNI-A1: closed MultiLineString x2",
    /polygon/i
  );
  assertCleanDomainError(
    () => union(fc([sq, ptFeat])),
    "UNI-A1: Point feature",
    /polygon/i
  );
  assertCleanDomainError(
    () => union(fc([sq, lineFeat])),
    "UNI-A1: LineString feature",
    /polygon/i
  );

  // Preserves existing < 2 geometries error and valid GeometryCollection support
  assertCleanDomainError(
    () => union(fc([])),
    "UNI-A1: empty FeatureCollection",
    /^Must have at least 2 geometries$/
  );
  assertCleanDomainError(
    () => union(fc([sq])),
    "UNI-A1: 1-feature FeatureCollection",
    /^Must have at least 2 geometries$/
  );
  const baseResult = union(fc([sq, sq2]));
  const gcResult = union(
    asInput({
      type: "GeometryCollection",
      geometries: [sq.geometry, sq2.geometry],
    })
  );
  t.deepEqual(
    gcResult?.geometry,
    baseResult?.geometry,
    "UNI-A1: valid GeometryCollection returns expected union"
  );

  // UNI-A2: Non-finite 2D/3D/4D coordinates, malformed positions, and depth checks
  const sparse3dPos: unknown[] = new Array(3);
  sparse3dPos[0] = 0;
  sparse3dPos[1] = 0;
  const sparse4dPos: unknown[] = new Array(4);
  sparse4dPos[0] = 0;
  sparse4dPos[1] = 0;
  sparse4dPos[2] = 1;

  const badPositions: Array<[string, unknown]> = [
    ["UNI-A2: +Infinity", [Number.POSITIVE_INFINITY, 0]],
    ["UNI-A2: -Infinity", [Number.NEGATIVE_INFINITY, 0]],
    ["UNI-A2: NaN", [Number.NaN, 0]],
    ["UNI-A2: 3D NaN", [0, 0, Number.NaN]],
    ["UNI-A2: 3D +Infinity", [0, 0, Number.POSITIVE_INFINITY]],
    ["UNI-A2: 3D -Infinity", [0, 0, Number.NEGATIVE_INFINITY]],
    ["UNI-A2: 3D string", [0, 0, "5"]],
    ["UNI-A2: 3D null", [0, 0, null]],
    ["UNI-A2: 3D undefined", [0, 0, undefined]],
    ["UNI-A2: 3D sparse hole", sparse3dPos],
    ["UNI-A2: 4D NaN", [0, 0, 1, Number.NaN]],
    ["UNI-A2: 4D +Infinity", [0, 0, 1, Number.POSITIVE_INFINITY]],
    ["UNI-A2: 4D sparse hole", sparse4dPos],
  ];
  for (const [label, badPos] of badPositions) {
    assertCleanDomainError(
      () =>
        union(fc([polyFeat([[badPos, [4, 0], [4, 4], [0, 4], badPos]]), sq2])),
      `${label} (Polygon)`,
      /finite/i
    );
    assertCleanDomainError(
      () =>
        union(
          fc([
            mpFeat([
              [
                [
                  [0, 0],
                  [1, 0],
                  [1, 1],
                  [0, 1],
                  [0, 0],
                ],
              ],
              [[[2, 2], badPos, [4, 4], [2, 4], [2, 2]]],
            ]),
            sq2,
          ])
        ),
      `${label} (MultiPolygon)`,
      /finite/i
    );
  }

  const sparseRing: unknown[] = [
    [0, 0],
    [2, 0],
    [2, 2],
    [0, 2],
    [0, 0],
  ];
  delete sparseRing[2];

  const malformedCoords: Array<[string, unknown]> = [
    [
      "UNI-A2: null position at idx 1",
      [[[0, 0], null, [2, 2], [0, 2], [0, 0]]],
    ],
    [
      "UNI-A2: null position at idx 0",
      [[null, [2, 0], [2, 2], [0, 2], [0, 0]]],
    ],
    ["UNI-A2: sparse ring array", [sparseRing]],
    ["UNI-A2: 1-element position", [[[0, 0], [2], [2, 2], [0, 2], [0, 0]]]],
    [
      "UNI-A2: string coordinate",
      [
        [
          [0, 0],
          ["2", 0],
          [2, 2],
          [0, 2],
          [0, 0],
        ],
      ],
    ],
    ["UNI-A2: null coordinates", null],
    ["UNI-A2: empty ring [[]]", [[]]],
  ];
  for (const [label, coords] of malformedCoords) {
    assertCleanDomainError(() => union(fc([polyFeat(coords), sq2])), label);
  }

  assertCleanDomainError(
    () =>
      union(
        fc([
          mpFeat([
            [
              [0, 0],
              [4, 0],
              [4, 4],
              [0, 4],
              [0, 0],
            ],
          ]),
          sq2,
        ])
      ),
    "UNI-A2: MultiPolygon with 3D Polygon coordinates",
    /polygon/i
  );

  // UNI-A2: RFC 7946 LinearRing length >= 4 and XY closure
  const RING_LEN_RE =
    /^Each LinearRing of a Polygon must have 4 or more Positions\.$/;
  const RING_CLOSE_RE = /^First and last Position are not equivalent\.$/;

  const shortRingCases: Array<[string, unknown]> = [
    [
      "UNI-A2: 2-pt degenerate hole",
      polyFeat([
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [3, 3],
          [7, 7],
        ],
      ]),
    ],
    [
      "UNI-A2: 3-pt unclosed hole",
      polyFeat([
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [3, 3],
          [5, 7],
          [7, 3],
        ],
      ]),
    ],
    [
      "UNI-A2: 3-pt closed degenerate outer ring",
      polyFeat([
        [
          [0, 0],
          [4, 0],
          [0, 0],
        ],
      ]),
    ],
    [
      "UNI-A2: MultiPolygon 2-pt hole",
      mpFeat([
        [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
          [
            [3, 3],
            [7, 7],
          ],
        ],
      ]),
    ],
  ];
  for (const [label, badFeat] of shortRingCases) {
    assertCleanDomainError(() => union(fc([badFeat, sq2])), label, RING_LEN_RE);
  }

  const unclosedRingCases: Array<[string, unknown]> = [
    [
      "UNI-A2: 4-pt unclosed outer ring",
      polyFeat([
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
        ],
      ]),
    ],
    [
      "UNI-A2: 4-pt unclosed hole (X mismatch)",
      polyFeat([
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [3, 3],
          [5, 7],
          [7, 3],
          [4, 3],
        ],
      ]),
    ],
    [
      "UNI-A2: 4-pt unclosed hole (Y mismatch)",
      polyFeat([
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [3, 3],
          [5, 7],
          [7, 3],
          [3, 4],
        ],
      ]),
    ],
    [
      "UNI-A2: MultiPolygon unclosed outer ring",
      mpFeat([
        [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ],
        ],
      ]),
    ],
    [
      "UNI-A2: 4D-nested Polygon unclosed ring",
      polyFeat([
        [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ],
        ],
      ]),
    ],
  ];
  for (const [label, badFeat] of unclosedRingCases) {
    assertCleanDomainError(
      () => union(fc([badFeat, sq2])),
      label,
      RING_CLOSE_RE
    );
  }

  // Finite-position check runs before ring length/closure checks
  assertCleanDomainError(
    () =>
      union(
        fc([
          polyFeat([
            [
              [Number.NaN, 0],
              [10, 0],
              [10, 10],
              [0, 10],
              [Number.NaN, 0],
            ],
          ]),
          sq2,
        ])
      ),
    "UNI-A2: NaN at first/last reports finite error before closure",
    /finite/i
  );
  assertCleanDomainError(
    () =>
      union(
        fc([
          polyFeat([
            [
              [0, 0],
              [Number.NaN, 0],
            ],
          ]),
          sq2,
        ])
      ),
    "UNI-A2: 2-pt ring with NaN reports finite error before ring length",
    /finite/i
  );

  // Valid edge cases: 3D/4D positions, 4D-nested Polygon, -0/+0 closure, empty Polygon/MultiPolygon
  const poly4d = polyFeat([
    [
      [0, 0, 10, 100],
      [4, 0, 20, 200],
      [4, 4, 30, 300],
      [0, 4, 40, 400],
      [0, 0, 10, 100],
    ],
  ]);
  t.deepEqual(
    union(fc([poly4d, sq2]))?.geometry,
    baseResult?.geometry,
    "UNI-A2: valid 4D coordinates union cleanly"
  );
  const negZeroClosed = polyFeat([
    [
      [-0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
      [0, -0],
    ],
  ]);
  t.equal(
    union(fc([negZeroClosed, sq2]))?.geometry.type,
    "Polygon",
    "UNI-A2: -0/+0 closed ring unions cleanly"
  );
  const holed = polyFeat([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [3, 3],
      [3, 7],
      [7, 7],
      [7, 3],
      [3, 3],
    ],
  ]);
  const sideWing = polyFeat([
    [
      [10, 0],
      [14, 0],
      [14, 10],
      [10, 10],
      [10, 0],
    ],
  ]);
  const holedUnion = union(fc([holed, sideWing]));
  t.equal(
    holedUnion?.geometry.type,
    "Polygon",
    "UNI-A2: holed polygon union returns Polygon"
  );
  t.equal(
    holedUnion?.geometry.coordinates.length,
    2,
    "UNI-A2: holed polygon union preserves interior hole"
  );
  t.equal(
    union(fc([polyFeat([]), sq]))?.geometry.type,
    "Polygon",
    "UNI-A2: empty Polygon([]) + Polygon returns Polygon"
  );
  t.equal(
    union(fc([mpFeat([]), sq]))?.geometry.type,
    "Polygon",
    "UNI-A2: empty MultiPolygon([]) + Polygon returns Polygon"
  );
  t.equal(
    union(fc([polyFeat([]), mpFeat([])])),
    null,
    "UNI-A2: two empty geometries return null"
  );

  // UNI-A3: options guard & shallow clone of options.properties
  const invalidOptions: Array<[string, unknown]> = [
    ["UNI-A3: options = null", null],
    ["UNI-A3: options = []", []],
    [
      "UNI-A3: options = Array with properties",
      Object.assign([] as unknown[], { properties: { leaked: 1 } }),
    ],
    ['UNI-A3: options = "bad"', "bad"],
    ["UNI-A3: options = 123", 123],
    ["UNI-A3: options = true", true],
  ];
  for (const [label, badOpts] of invalidOptions) {
    assertCleanDomainError(
      () => union(fc([sq, sq2]), badOpts as unknown as UnionOptions),
      `${label} (Polygon)`,
      /^options must be an object$/
    );
    assertCleanDomainError(
      () => union(fc([sq, sqDisjoint]), badOpts as unknown as UnionOptions),
      `${label} (MultiPolygon)`,
      /^options must be an object$/
    );
  }

  t.deepEqual(
    union(fc([sq, sq2]), undefined),
    baseResult,
    "UNI-A3: options = undefined matches default"
  );
  t.deepEqual(
    union(fc([sq, sq2]), Object.create(null) as UnionOptions),
    baseResult,
    "UNI-A3: options = Object.create(null) succeeds"
  );

  const callerPropsPoly = { fill: "#f00" };
  const polyOut = union(fc([sq, sq2]), { properties: callerPropsPoly });
  t.notEqual(
    polyOut?.properties,
    callerPropsPoly,
    "UNI-A3: Polygon output clones options.properties"
  );
  t.deepEqual(polyOut?.properties, { fill: "#f00" });
  if (polyOut && polyOut.properties) polyOut.properties.fill = "#0f0";
  t.equal(
    callerPropsPoly.fill,
    "#f00",
    "UNI-A3: mutating Polygon output properties does not mutate caller options"
  );

  const callerPropsMp = { fill: "#00f" };
  const mpOut = union(fc([sq, sqDisjoint]), { properties: callerPropsMp });
  t.equal(mpOut?.geometry.type, "MultiPolygon");
  t.notEqual(
    mpOut?.properties,
    callerPropsMp,
    "UNI-A3: MultiPolygon output clones options.properties"
  );
  if (mpOut && mpOut.properties) mpOut.properties.fill = "#0f0";
  t.equal(
    callerPropsMp.fill,
    "#00f",
    "UNI-A3: mutating MultiPolygon output properties does not mutate caller options"
  );

  t.end();
});

test("union -- large FeatureCollection chunked reduction (UNI-A4)", (t) => {
  type UnionInput = FeatureCollection<Polygon | MultiPolygon>;
  const asInput = (value: unknown): UnionInput =>
    value as unknown as UnionInput;
  const polyFeat = (coordinates: unknown) => ({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates },
  });
  const emptyPoly = polyFeat([]);

  // Boundary: 16,385 features (CHUNK_SIZE + 1) merging index 0 and index 16384
  const boundaryFeats = new Array(16385).fill(emptyPoly);
  boundaryFeats[0] = polyFeat([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ]);
  boundaryFeats[16384] = polyFeat([
    [
      [1, 0],
      [2, 0],
      [2, 1],
      [1, 1],
      [1, 0],
    ],
  ]);
  const boundaryRes = union(
    asInput({ type: "FeatureCollection", features: boundaryFeats })
  );
  t.equal(
    boundaryRes?.geometry.type,
    "Polygon",
    "UNI-A4: 16,385-feature FC merges across chunk boundary"
  );
  const boundaryXs = (boundaryRes?.geometry as Polygon).coordinates[0].map(
    (p) => p[0]
  );
  t.equal(Math.min(...boundaryXs), 0, "UNI-A4: boundary minX = 0");
  t.equal(Math.max(...boundaryXs), 2, "UNI-A4: boundary maxX = 2");

  // 150,000 features: would throw RangeError: Maximum call stack size exceeded without chunking
  const hugeFeats = new Array(150000).fill(emptyPoly);
  hugeFeats[0] = polyFeat([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ]);
  hugeFeats[149999] = polyFeat([
    [
      [1, 0],
      [2, 0],
      [2, 1],
      [1, 1],
      [1, 0],
    ],
  ]);
  const hugeRes = union(
    asInput({ type: "FeatureCollection", features: hugeFeats })
  );
  t.equal(
    hugeRes?.geometry.type,
    "Polygon",
    "UNI-A4: 150,000-feature FC succeeds without RangeError"
  );
  const hugeXs = (hugeRes?.geometry as Polygon).coordinates[0].map((p) => p[0]);
  t.equal(Math.min(...hugeXs), 0, "UNI-A4: 150k minX = 0");
  t.equal(Math.max(...hugeXs), 2, "UNI-A4: 150k maxX = 2");

  // 16,385 all-empty features returns null cleanly
  const allEmpty = new Array(16385).fill(emptyPoly);
  t.equal(
    union(asInput({ type: "FeatureCollection", features: allEmpty })),
    null,
    "UNI-A4: 16,385 empty polygons return null"
  );

  t.end();
});
