import {
  Feature,
  FeatureCollection,
  Polygon,
  Position,
  MultiPolygon,
} from "geojson";
import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { mask } from "./index.js";
import { clone } from "@turf/clone";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SKIP = ["multi-polygon.geojson", "overlapping.geojson"];

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

let fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(
      path.join(directories.in, filename)
    ) as FeatureCollection<Polygon | MultiPolygon>,
  };
});

test("turf-mask", (t) => {
  for (const { name, filename, geojson } of fixtures) {
    if (-1 !== SKIP.indexOf(filename)) {
      continue;
    }

    const [polygon, masking] = geojson.features;
    const results = mask(polygon, masking as Feature<Polygon>);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEquals(results, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

const getBasicPolygonAndMask = () => {
  const basicFixture = fixtures.find(
    ({ filename }) => filename === "basic.geojson"
  );
  if (!basicFixture) throw new Error("basic.geojson not found");
  return basicFixture.geojson.features;
};

test("turf-mask -- doesn't mutate inputs by default", (t) => {
  const [polygon, masking] = getBasicPolygonAndMask();
  const maskClone = clone(masking);

  mask(polygon, masking);

  t.deepEquals(masking, maskClone, "mask input should not be mutated");

  t.end();
});

test("turf-mask -- mutates mask input when mutate = true", (t) => {
  const [polygon, masking] = getBasicPolygonAndMask();
  const maskClone = clone(masking);

  mask(polygon, masking, { mutate: true });

  t.notDeepEqual(masking, maskClone, "mask input should be mutated");

  t.end();
});

test("turf-mask polygon geometry", (t) => {
  // A polygon somewhere
  const polyCoords: Position[] = [
    [9, 13],
    [68, 13],
    [68, 50],
    [9, 50],
    [9, 13],
  ];

  const polygonGeometry: Polygon = {
    type: "Polygon",
    coordinates: [polyCoords],
  };

  let expectedResult = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [180, 90],
          [-180, 90],
          [-180, -90],
          [180, -90],
          [180, 90],
        ],
        polyCoords,
      ],
    },
  };

  let result = mask(polygonGeometry);
  t.deepEquals(result, expectedResult, "default mask");

  // A slightly larger polygon surrounding the one above
  const customMaskCoords: Position[] = [
    [6, 10],
    [71, 10],
    [71, 53],
    [6, 53],
    [6, 10],
  ];

  const maskGeometry: Polygon = {
    type: "Polygon",
    coordinates: [customMaskCoords],
  };

  expectedResult = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [customMaskCoords, polyCoords],
    },
  };

  result = mask(polygonGeometry, maskGeometry);
  t.deepEquals(result, expectedResult, "custom mask");

  t.end();
});

const callMask = mask as unknown as (...args: unknown[]) => Feature<Polygon>;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function makeSquareFeature(
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Feature<Polygon> {
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
          [x0, y0],
        ],
      ],
    },
  };
}

function assertCleanError(
  t: test.Test,
  fn: () => unknown,
  label: string
): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  t.ok(
    caught instanceof Error && !(caught instanceof TypeError),
    `${label} throws clean Error`
  );
}

test("turf-mask -- validates options and mutate flag", (t) => {
  const sq = makeSquareFeature(0, 0, 10, 10);
  const customMask = makeSquareFeature(-10, -10, 20, 20);

  class CustomOpts {
    mutate = false;
  }

  const badOptions: [string, unknown][] = [
    ["null options", null],
    ["number options", 42],
    ["string options", "mutate"],
    ["boolean options", true],
    ["array options", []],
    ["Date options", new Date()],
    ["RegExp options", /a/],
    ["Map options", new Map()],
    ["class instance options", new CustomOpts()],
    ["mutate null", { mutate: null }],
    ["mutate string", { mutate: "false" }],
    ["mutate number 1", { mutate: 1 }],
    ["mutate number 0", { mutate: 0 }],
    ["mutate object", { mutate: {} }],
  ];

  for (const [label, opts] of badOptions) {
    assertCleanError(t, () => callMask(sq, customMask, opts), label);
  }

  const expected = mask(sq, customMask);
  t.deepEquals(
    mask(sq, customMask, Object.freeze({})),
    expected,
    "accepts frozen empty options"
  );
  t.deepEquals(
    mask(sq, customMask, Object.freeze({ mutate: false })),
    expected,
    "accepts frozen { mutate: false }"
  );
  t.deepEquals(
    mask(sq, customMask, { mutate: undefined }),
    expected,
    "accepts { mutate: undefined }"
  );
  const nullProtoOpts = Object.create(null) as { mutate?: boolean };
  t.deepEquals(
    mask(sq, customMask, nullProtoOpts),
    expected,
    "accepts null-prototype options"
  );

  t.end();
});

test("turf-mask -- validates polygon container and geometry types", (t) => {
  const sq = makeSquareFeature(0, 0, 10, 10);
  const sparseFeatures: unknown[] = new Array(2);
  sparseFeatures[0] = sq;

  const badPolygons: [string, unknown][] = [
    ["null polygon", null],
    ["undefined polygon", undefined],
    ["number polygon", 123],
    ["string polygon", "Polygon"],
    ["array polygon", []],
    ["empty object polygon", {}],
    ["Point geometry", { type: "Point", coordinates: [0, 0] }],
    [
      "LineString geometry",
      {
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      },
    ],
    [
      "GeometryCollection",
      { type: "GeometryCollection", geometries: [sq.geometry] },
    ],
    [
      "Feature<Point>",
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Point", coordinates: [0, 0] },
      },
    ],
    [
      "Feature<GeometryCollection>",
      {
        type: "Feature",
        properties: {},
        geometry: { type: "GeometryCollection", geometries: [sq.geometry] },
      },
    ],
    [
      "Feature with undefined geometry",
      { type: "Feature", properties: {}, geometry: undefined },
    ],
    ["Feature missing geometry", { type: "Feature", properties: {} }],
    ["nested Feature", { type: "Feature", properties: {}, geometry: sq }],
    [
      "FeatureCollection non-array features",
      { type: "FeatureCollection", features: null },
    ],
    [
      "FeatureCollection sparse features",
      { type: "FeatureCollection", features: sparseFeatures },
    ],
    [
      "FeatureCollection with null element",
      { type: "FeatureCollection", features: [sq, null] },
    ],
    [
      "FeatureCollection with bare geometry",
      { type: "FeatureCollection", features: [sq.geometry] },
    ],
    [
      "FeatureCollection with undefined geometry",
      {
        type: "FeatureCollection",
        features: [{ type: "Feature", properties: {}, geometry: undefined }],
      },
    ],
    [
      "FeatureCollection with Point feature",
      {
        type: "FeatureCollection",
        features: [
          sq,
          {
            type: "Feature",
            properties: {},
            geometry: { type: "Point", coordinates: [0, 0] },
          },
        ],
      },
    ],
  ];

  for (const [label, badPoly] of badPolygons) {
    assertCleanError(t, () => callMask(badPoly), label);
  }

  t.end();
});

test("turf-mask -- handles RFC 7946 empty and null containers", (t) => {
  const sq = makeSquareFeature(0, 0, 10, 10);
  const customMask = makeSquareFeature(-20, -20, 30, 30);
  const nullFeature = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  const emptyPoly: Polygon = { type: "Polygon", coordinates: [] };
  const emptyMultiPoly: MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [],
  };
  const emptyFc: FeatureCollection<Polygon> = {
    type: "FeatureCollection",
    features: [],
  };

  const expectedWorldOnly: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [180, 90],
          [-180, 90],
          [-180, -90],
          [180, -90],
          [180, 90],
        ],
      ],
    },
  };

  t.deepEquals(mask(emptyFc), expectedWorldOnly, "empty FC default mask");
  t.deepEquals(mask(emptyFc, customMask), customMask, "empty FC custom mask");
  t.deepEquals(
    callMask(nullFeature),
    expectedWorldOnly,
    "Feature(null) default mask"
  );
  t.deepEquals(
    callMask(nullFeature, customMask),
    customMask,
    "Feature(null) custom mask"
  );
  t.deepEquals(mask(emptyPoly), expectedWorldOnly, "empty Polygon");
  t.deepEquals(mask(emptyMultiPoly), expectedWorldOnly, "empty MultiPolygon");
  t.deepEquals(
    callMask(
      { type: "FeatureCollection", features: [nullFeature] },
      customMask
    ),
    customMask,
    "FC with only Feature(null)"
  );
  const emptyMixedFc: FeatureCollection<Polygon | MultiPolygon> = {
    type: "FeatureCollection",
    features: [
      { type: "Feature", properties: {}, geometry: emptyPoly },
      { type: "Feature", properties: {}, geometry: emptyMultiPoly },
    ],
  };
  t.deepEquals(
    mask(emptyMixedFc, customMask),
    customMask,
    "FC with only empty geometries"
  );

  const expectedSqMasked = mask(sq, customMask);
  t.deepEquals(
    callMask(
      { type: "FeatureCollection", features: [sq, nullFeature] },
      customMask
    ),
    expectedSqMasked,
    "FC skipping trailing Feature(null)"
  );
  t.deepEquals(
    callMask(
      { type: "FeatureCollection", features: [nullFeature, sq] },
      customMask
    ),
    expectedSqMasked,
    "FC skipping leading Feature(null)"
  );

  t.end();
});

test("turf-mask -- validates optional mask input", (t) => {
  const sq = makeSquareFeature(0, 0, 10, 10);
  const validOuter: Position[] = [
    [-20, -20],
    [30, -20],
    [30, 30],
    [-20, 30],
    [-20, -20],
  ];

  const badMasks: [string, unknown][] = [
    ["null mask", null],
    ["number mask", 10],
    ["string mask", "mask"],
    ["array mask", []],
    ["Point mask", { type: "Point", coordinates: [0, 0] }],
    [
      "MultiPolygon mask",
      { type: "MultiPolygon", coordinates: [[validOuter]] },
    ],
    ["Feature(null) mask", { type: "Feature", properties: {}, geometry: null }],
    [
      "Feature(undefined) mask",
      { type: "Feature", properties: {}, geometry: undefined },
    ],
    [
      "Feature<MultiPolygon> mask",
      {
        type: "Feature",
        properties: {},
        geometry: { type: "MultiPolygon", coordinates: [[validOuter]] },
      },
    ],
    ["FeatureCollection mask", { type: "FeatureCollection", features: [sq] }],
    [
      "GeometryCollection mask",
      { type: "GeometryCollection", geometries: [sq.geometry] },
    ],
    ["empty Polygon mask", { type: "Polygon", coordinates: [] }],
    [
      "Feature with empty Polygon mask",
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Polygon", coordinates: [] },
      },
    ],
    ["mask with empty ring", { type: "Polygon", coordinates: [[]] }],
    [
      "mask with trailing empty ring",
      { type: "Polygon", coordinates: [validOuter, []] },
    ],
    [
      "mask with NaN coord",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [NaN, 0],
            [10, 10],
            [0, 0],
          ],
        ],
      },
    ],
    [
      "mask with Infinity Z",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0, 0],
            [10, 0, Infinity],
            [10, 10, 0],
            [0, 0, 0],
          ],
        ],
      },
    ],
    [
      "mask with mismatched 3D closure",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0, 1],
            [10, 0, 1],
            [10, 10, 1],
            [0, 0, 2],
          ],
        ],
      },
    ],
  ];

  for (const [label, badMask] of badMasks) {
    assertCleanError(t, () => callMask(sq, badMask), label);
  }

  // Feature<Polygon> mask with cyclic properties succeeds under mutate: false
  const cyclicProps: Record<string, unknown> = { name: "cyclic" };
  cyclicProps.self = cyclicProps;
  const cyclicMask: Feature<Polygon> = {
    type: "Feature",
    properties: cyclicProps,
    geometry: { type: "Polygon", coordinates: [validOuter] },
  };
  const cyclicResult = mask(sq, cyclicMask);
  t.equals(
    cyclicResult.geometry.coordinates.length,
    2,
    "cyclic mask properties handled cleanly"
  );

  t.end();
});

test("turf-mask -- dense finite RFC 7946 ring validation", (t) => {
  const validRing: Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const sparseRing: unknown[] = [[0, 0], undefined, [10, 10], [0, 0]];
  delete sparseRing[1];
  const sparsePos: unknown[] = [0, 0, 0];
  delete sparsePos[2];
  const sparseSubPolys: unknown[] = [[validRing], undefined];
  delete sparseSubPolys[1];

  const badRingInputs: [string, unknown][] = [
    [
      "short ring (<4 positions)",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [0, 0],
          ],
        ],
      },
    ],
    [
      "unclosed ring",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ],
        ],
      },
    ],
    ["empty ring [[]]", { type: "Polygon", coordinates: [[]] }],
    [
      "trailing empty hole [ring, []]",
      { type: "Polygon", coordinates: [validRing, []] },
    ],
    [
      "MultiPolygon empty sub-polygon [[]]",
      { type: "MultiPolygon", coordinates: [[]] },
    ],
    [
      "MultiPolygon trailing empty sub-polygon",
      { type: "MultiPolygon", coordinates: [[validRing], []] },
    ],
    [
      "MultiPolygon sparse sub-polygons",
      { type: "MultiPolygon", coordinates: sparseSubPolys },
    ],
    ["sparse ring", { type: "Polygon", coordinates: [sparseRing] }],
    [
      "sparse position Z slot",
      {
        type: "Polygon",
        coordinates: [[[0, 0, 0], sparsePos, [10, 10, 0], [0, 0, 0]]],
      },
    ],
    [
      "NaN X coord",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [NaN, 0],
            [10, 10],
            [0, 0],
          ],
        ],
      },
    ],
    [
      "Infinity Y coord",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, Infinity],
            [10, 10],
            [0, 0],
          ],
        ],
      },
    ],
    [
      "negative Infinity Z coord",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0, 0],
            [10, 0, -Infinity],
            [10, 10, 0],
            [0, 0, 0],
          ],
        ],
      },
    ],
    [
      "string coord",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            ["10", 0],
            [10, 10],
            [0, 0],
          ],
        ],
      },
    ],
    [
      "null coord",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [null, 0],
            [10, 10],
            [0, 0],
          ],
        ],
      },
    ],
    [
      "1D position",
      {
        type: "Polygon",
        coordinates: [[[0], [10, 0], [10, 10], [0]]],
      },
    ],
  ];

  for (const [label, badPoly] of badRingInputs) {
    assertCleanError(t, () => callMask(badPoly), label);
  }

  // Valid 3D closed Polygon passes
  const poly3d: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0, 5],
        [10, 0, 5],
        [10, 10, 5],
        [0, 10, 5],
        [0, 0, 5],
      ],
    ],
  };
  t.equals(
    mask(poly3d).geometry.coordinates.length,
    2,
    "valid 3D closed Polygon accepted"
  );

  t.end();
});

test("turf-mask -- atomic validate-before-mutate, frozen inputs, and non-aliasing", (t) => {
  const sq = makeSquareFeature(0, 0, 10, 10);
  const customMask = makeSquareFeature(-20, -20, 30, 30);
  const maskSnapshot = clone(customMask);

  // Invalid polygon with mutate: true must NOT mutate mask
  assertCleanError(
    t,
    () =>
      callMask(
        {
          type: "FeatureCollection",
          features: [
            sq,
            {
              type: "Feature",
              properties: {},
              geometry: {
                type: "Polygon",
                coordinates: [
                  [
                    [0, 0],
                    [NaN, 0],
                    [5, 5],
                    [0, 0],
                  ],
                ],
              },
            },
          ],
        },
        customMask,
        { mutate: true }
      ),
    "invalid FC with mutate: true"
  );
  t.deepEquals(
    customMask,
    maskSnapshot,
    "mask remains unmutated when polygon validation fails under mutate: true"
  );

  // Deeply frozen inputs succeed under mutate: false
  const frozenPoly = deepFreeze(makeSquareFeature(0, 0, 10, 10));
  const frozenMask = deepFreeze(makeSquareFeature(-20, -20, 30, 30));
  const frozenOpts = deepFreeze({ mutate: false });
  const frozenOut = mask(frozenPoly, frozenMask, frozenOpts);
  t.equals(
    frozenOut.geometry.coordinates.length,
    2,
    "deeply frozen inputs succeed"
  );

  // Non-aliased closing vertices on default world mask, cloned mask, and emitted hole
  const sharedCorner: Position = [2, 2];
  const aliasedPoly: Polygon = {
    type: "Polygon",
    coordinates: [[sharedCorner, [8, 2], [8, 8], [2, 8], sharedCorner]],
  };
  const worldMasked = mask(aliasedPoly);
  const worldRing = worldMasked.geometry.coordinates[0];
  const holeRing = worldMasked.geometry.coordinates[1];
  t.notEqual(
    worldRing[0],
    worldRing[worldRing.length - 1],
    "default world mask closing vertex is not reference-aliased"
  );
  t.notEqual(
    holeRing[0],
    holeRing[holeRing.length - 1],
    "emitted hole closing vertex is not reference-aliased"
  );
  t.notEqual(
    holeRing[0],
    sharedCorner,
    "emitted hole does not alias input position"
  );

  const sharedMaskCorner: Position = [-20, -20];
  const aliasedMask: Polygon = {
    type: "Polygon",
    coordinates: [
      [sharedMaskCorner, [30, -20], [30, 30], [-20, 30], sharedMaskCorner],
    ],
  };
  const customMasked = mask(aliasedPoly, aliasedMask);
  const outExterior = customMasked.geometry.coordinates[0];
  t.notEqual(
    outExterior[0],
    outExterior[outExterior.length - 1],
    "cloned custom mask closing vertex is not reference-aliased"
  );

  // Bare Polygon geometry mask mutates in place when mutate: true
  const mutableMaskGeom: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [-20, -20],
        [30, -20],
        [30, 30],
        [-20, 30],
        [-20, -20],
      ],
    ],
  };
  mask(sq, mutableMaskGeom, { mutate: true });
  t.equals(
    mutableMaskGeom.coordinates.length,
    2,
    "bare Polygon mask mutates in place under mutate: true"
  );

  t.end();
});

test("turf-mask -- balanced chunked union handles 150k features without stack overflow", (t) => {
  const collapsed: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [0, 0],
          [0, 0],
          [0, 0],
        ],
      ],
    },
  };
  const features: Feature<Polygon>[] = new Array(150002);
  features[0] = makeSquareFeature(0, 0, 10, 10);
  for (let i = 1; i <= 150000; i++) {
    features[i] = collapsed;
  }
  features[150001] = makeSquareFeature(5, 0, 15, 10);

  const bigFc: FeatureCollection<Polygon> = {
    type: "FeatureCollection",
    features,
  };
  const expected = mask({
    type: "FeatureCollection",
    features: [
      makeSquareFeature(0, 0, 10, 10),
      makeSquareFeature(5, 0, 15, 10),
    ],
  });
  const actual = mask(bigFc);
  t.deepEquals(
    actual,
    expected,
    "150,002-feature collection unions across balanced chunks without stack overflow"
  );

  t.end();
});
