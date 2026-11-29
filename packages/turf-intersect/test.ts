import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { glob } from "glob";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { featureCollection, polygon } from "@turf/helpers";
import { intersect } from "./index.js";
import { FeatureCollection, MultiPolygon, Polygon } from "geojson";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

const fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename) as FeatureCollection<
      Polygon | MultiPolygon
    >,
  };
});

test("intersect", (t) => {
  for (const { name, geojson, filename } of fixtures) {
    if (name.includes("skip")) {
      t.skip(name);
      continue;
    }

    // Only test the input fixture this way if there is a corresponding output
    // fixture to compare.
    if (fs.existsSync(path.join(directories.out, filename))) {
      const [polygon1, polygon2] = geojson.features;

      // Red Polygon1
      polygon1.properties = Object.assign(polygon1.properties || {}, {
        "fill-opacity": 0.5,
        fill: "#F00",
      });
      // Blue Polygon2
      polygon2.properties = Object.assign(polygon2.properties || {}, {
        "fill-opacity": 0.5,
        fill: "#00F",
      });

      const fc = featureCollection([polygon1, polygon2]);
      const result = intersect(fc);
      if (result) {
        // Green Polygon
        result.properties = { "fill-opacity": 1, fill: "#0F0" };
        fc.features.push(result);
      }

      if (process.env.REGEN)
        writeJsonFileSync(directories.out + filename, result);
      t.deepEqual(fc, loadJsonFileSync(directories.out + filename), name);
    }
  }

  t.end();
});

test("intersect - unable to complete output ring - issue 2048", (t) => {
  // Test examples copied from https://github.com/Turfjs/turf/issues/2048
  let polys: FeatureCollection<Polygon>;

  polys = loadJsonFileSync(
    directories.in + "unable-to-complete-output-ring-2048-1.geojson"
  ) as FeatureCollection<Polygon>;

  // This used to fail with "Unable to complete output ring ..."
  t.doesNotThrow(() => intersect(polys), "does not throw ex 1");

  polys = loadJsonFileSync(
    directories.in + "unable-to-complete-output-ring-2048-2.geojson"
  ) as FeatureCollection<Polygon>;

  // This used to fail with "Unable to complete output ring ..."
  t.doesNotThrow(() => intersect(polys), "does not throw ex 2");

  t.end();
});

test("intersect - infinite loop - issue 2705", (t) => {
  // Test examples copied from https://github.com/Turfjs/turf/issues/2705
  let polys: FeatureCollection<Polygon>;

  polys = loadJsonFileSync(
    directories.in + "infinite-loop-2705.geojson"
  ) as FeatureCollection<Polygon>;

  // This used to get stuck in an infinite loop
  intersect(polys);

  t.ok(true, "should not get stuck in an infinite loop");

  t.end();
});

test.skip("intersect - infinite loop - issue 2601", (t) => {
  // Not actually going to commit the fixture file for this test as it's 76MB!
  // Tested locally though and it produces an identical result with no
  // workarounds: https://github.com/Turfjs/turf/issues/2601#issuecomment-2558307811

  // Test examples copied from https://github.com/Turfjs/turf/issues/2601
  let polys: FeatureCollection<Polygon>;

  polys = loadJsonFileSync(
    directories.in + "infinite-loop-2601.geojson"
  ) as FeatureCollection<Polygon>;

  // This used to get stuck in an infinite loop
  intersect(polys);

  t.ok(true, "should not get stuck in an infinite loop");

  t.end();
});

test.skip("intersect - missing islands - issue 2084", (t) => {
  // Unfortunately still broken, even with upgrade to polyclip-ts. Committing
  // now so we can enable when a fix is available.

  // Test example copied from https://github.com/Turfjs/turf/issues/2084
  let polys: FeatureCollection<Polygon>;

  polys = loadJsonFileSync(
    directories.in + "missing-islands-2084.geojson"
  ) as FeatureCollection<Polygon>;

  // "Islands" in the multipolygon aren't being included in the result.
  // TODO establish geojson file of expected output. For now clearly visually
  // not the same as https://github.com/Turfjs/turf/issues/2084#issuecomment-849975182
  const result = intersect(polys);
  t.ok(true, "islands included in intersection result");

  t.end();
});

test("intersect -- input validation guards (A1-A6) and valid geometry edge cases", (t) => {
  type IntersectInput = FeatureCollection<Polygon | MultiPolygon>;
  type IntersectOptions = Parameters<typeof intersect>[1];

  const asInput = (value: unknown): IntersectInput =>
    value as unknown as IntersectInput;
  const polyFeat = (coordinates: unknown) => ({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates },
  });
  const mpFeat = (coordinates: unknown) => ({
    type: "Feature",
    properties: {},
    geometry: { type: "MultiPolygon", coordinates },
  });

  const sq = polygon([
    [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
      [0, 0],
    ],
  ]);
  const sq2 = polygon([
    [
      [2, 0],
      [6, 0],
      [6, 4],
      [2, 4],
      [2, 0],
    ],
  ]);
  const sq3 = polygon([
    [
      [1, 1],
      [5, 1],
      [5, 3],
      [1, 3],
      [1, 1],
    ],
  ]);

  const assertCleanDomainError = (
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

  // A1: Non-finite coordinates (Infinity, -Infinity, NaN) in outer ring, hole, and MultiPolygon
  const infPoly = polyFeat([
    [
      [0, 0],
      [Infinity, 0],
      [2, 2],
      [0, 2],
      [0, 0],
    ],
  ]);
  const infSharedPoly = polyFeat([
    [
      [0, 0],
      [Infinity, 0],
      [3, 3],
      [0, 3],
      [0, 0],
    ],
  ]);
  const infV0Poly = polyFeat([
    [
      [Infinity, 0],
      [2, 0],
      [2, 2],
      [0, 2],
      [Infinity, 0],
    ],
  ]);
  const negInfPoly = polyFeat([
    [
      [0, 0],
      [-Infinity, 0],
      [2, 2],
      [0, 2],
      [0, 0],
    ],
  ]);
  const nanPoly = polyFeat([
    [
      [0, 0],
      [NaN, 0],
      [2, 2],
      [0, 2],
      [0, 0],
    ],
  ]);
  const infHolePoly = polyFeat([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [2, 2],
      [Infinity, 2],
      [4, 4],
      [2, 4],
      [2, 2],
    ],
  ]);
  const nanMultiPoly = mpFeat([
    [
      [
        [0, 0],
        [2, 0],
        [2, 2],
        [0, 2],
        [0, 0],
      ],
    ],
    [
      [
        [3, 3],
        [4, NaN],
        [4, 4],
        [3, 4],
        [3, 3],
      ],
    ],
  ]);

  assertCleanDomainError(
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [infPoly, sq] })
      ),
    "A1: Infinity coordinate (robust_028)",
    /finite/i
  );
  assertCleanDomainError(
    () =>
      intersect(
        asInput({
          type: "FeatureCollection",
          features: [infPoly, infSharedPoly],
        })
      ),
    "A1: shared Infinity edge",
    /finite/i
  );
  assertCleanDomainError(
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [infV0Poly, sq] })
      ),
    "A1: Infinity at vertex 0",
    /finite/i
  );
  assertCleanDomainError(
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [negInfPoly, sq] })
      ),
    "A1: -Infinity coordinate",
    /finite/i
  );
  assertCleanDomainError(
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [nanPoly, sq] })
      ),
    "A1: NaN coordinate",
    /finite/i
  );
  assertCleanDomainError(
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [infHolePoly, sq] })
      ),
    "A1: Infinity in hole ring",
    /finite/i
  );
  assertCleanDomainError(
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [nanMultiPoly, sq] })
      ),
    "A1: NaN in MultiPolygon",
    /finite/i
  );

  // A2: Malformed FeatureCollection / GeometryCollection / Feature containers
  const sparseFeatures: unknown[] = [sq, sq2];
  delete sparseFeatures[1];

  const malformedContainers: Array<[string, unknown]> = [
    ["A2: FeatureCollection missing features", { type: "FeatureCollection" }],
    [
      "A2: FeatureCollection features=null",
      { type: "FeatureCollection", features: null },
    ],
    [
      "A2: FeatureCollection features=[sq, null]",
      { type: "FeatureCollection", features: [sq, null] },
    ],
    [
      "A2: FeatureCollection features=[sq, undefined]",
      { type: "FeatureCollection", features: [sq, undefined] },
    ],
    [
      "A2: FeatureCollection sparse features array",
      { type: "FeatureCollection", features: sparseFeatures },
    ],
    [
      "A2: FeatureCollection features=[sq, 42]",
      { type: "FeatureCollection", features: [sq, 42] },
    ],
    [
      "A2: FeatureCollection features=[sq, {}]",
      { type: "FeatureCollection", features: [sq, {}] },
    ],
    [
      "A2: FeatureCollection features=[sq, barePolygon]",
      { type: "FeatureCollection", features: [sq, sq2.geometry] },
    ],
    [
      "A2: Feature missing geometry",
      {
        type: "FeatureCollection",
        features: [sq, { type: "Feature", properties: {} }],
      },
    ],
    [
      "A2: GeometryCollection missing geometries",
      { type: "GeometryCollection" },
    ],
    [
      "A2: GeometryCollection geometries=null",
      { type: "GeometryCollection", geometries: null },
    ],
    [
      "A2: GeometryCollection geometries=[poly, null]",
      { type: "GeometryCollection", geometries: [sq.geometry, null] },
    ],
    [
      "A2: Feature with malformed GeometryCollection",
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
      "A2: Nested malformed GeometryCollection",
      {
        type: "GeometryCollection",
        geometries: [sq.geometry, { type: "GeometryCollection" }],
      },
    ],
  ];
  for (const [label, input] of malformedContainers) {
    assertCleanDomainError(() => intersect(asInput(input)), label);
  }

  // Valid GeometryCollection continues to work
  const gcResult = intersect(
    asInput({
      type: "GeometryCollection",
      geometries: [sq.geometry, sq2.geometry],
    })
  );
  t.deepEqual(
    gcResult?.geometry,
    intersect(featureCollection([sq, sq2]))?.geometry,
    "A2: valid GeometryCollection returns expected intersection"
  );

  // A3: Malformed positions at index 0, index >= 1, and sparse arrays
  const sparseRing: unknown[] = [
    [0, 0],
    [2, 0],
    [2, 2],
    [0, 2],
    [0, 0],
  ];
  delete sparseRing[2];

  const malformedCoords: Array<[string, unknown]> = [
    ["A3: null position at index 1", [[[0, 0], null, [2, 2], [0, 2], [0, 0]]]],
    [
      "A3: undefined position at index 1",
      [[[0, 0], undefined, [2, 2], [0, 2], [0, 0]]],
    ],
    ["A3: sparse ring array", [sparseRing]],
    ["A3: null position at index 0", [[null, [2, 0], [2, 2], [0, 2], [0, 0]]]],
    ["A3: 1-element position", [[[0, 0], [2], [2, 2], [0, 2], [0, 0]]]],
    [
      "A3: string coordinate",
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
    ["A3: null coordinates", null],
    ["A3: empty inner ring [[]]", [[]]],
  ];
  for (const [label, coords] of malformedCoords) {
    assertCleanDomainError(
      () =>
        intersect(
          asInput({
            type: "FeatureCollection",
            features: [polyFeat(coords), sq],
          })
        ),
      label
    );
  }

  // A4: Null / undefined / non-object top-level features
  assertCleanDomainError(
    () => intersect(asInput(null)),
    "A4: features = null",
    /features/i
  );
  assertCleanDomainError(
    () => intersect(asInput(undefined)),
    "A4: features = undefined",
    /features/i
  );
  assertCleanDomainError(
    () => intersect(asInput(42)),
    "A4: features = 42",
    /features/i
  );
  assertCleanDomainError(
    () => intersect(asInput([])),
    "A4: features = []",
    /features/i
  );

  // A5: Non-polygon geometries and Feature(null)
  const nullFeat = { type: "Feature", properties: {}, geometry: null };
  const mlsFeat = {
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
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [sq, nullFeat] })
      ),
    "A5: 2-feature [Polygon, Feature(null)]",
    /polygon/i
  );
  assertCleanDomainError(
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [sq, sq2, nullFeat] })
      ),
    "A5: 3-feature [Polygon, Polygon, Feature(null)]",
    /polygon/i
  );
  assertCleanDomainError(
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [sq, mlsFeat] })
      ),
    "A5: 2-feature closed MultiLineString",
    /polygon/i
  );
  assertCleanDomainError(
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [sq, sq2, mlsFeat] })
      ),
    "A5: 3-feature [Polygon, Polygon, closed MultiLineString]",
    /polygon/i
  );
  assertCleanDomainError(
    () =>
      intersect(asInput({ type: "FeatureCollection", features: [sq, ptFeat] })),
    "A5: Point feature",
    /polygon/i
  );
  assertCleanDomainError(
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [sq, lineFeat] })
      ),
    "A5: LineString feature",
    /polygon/i
  );

  // A6: Non-object options (null, array, primitives) throw clean Error; undefined, {}, Object.create(null) succeed
  const twoSquares = mpFeat([
    [
      [
        [0, 0],
        [1, 0],
        [1, 4],
        [0, 4],
        [0, 0],
      ],
    ],
    [
      [
        [3, 0],
        [4, 0],
        [4, 4],
        [3, 4],
        [3, 0],
      ],
    ],
  ]);
  const invalidOptions: Array<[string, unknown]> = [
    ["A6: options = null", null],
    ["A6: options = []", []],
    [
      "A6: options = Array with properties",
      Object.assign([] as unknown[], { properties: { leaked: 1 } }),
    ],
    ['A6: options = "foo"', "foo"],
    ["A6: options = 123", 123],
    ["A6: options = true", true],
  ];
  for (const [label, badOpts] of invalidOptions) {
    assertCleanDomainError(
      () =>
        intersect(
          featureCollection([sq, sq2]),
          badOpts as unknown as IntersectOptions
        ),
      `${label} (Polygon)`,
      /^options must be an object$/
    );
    assertCleanDomainError(
      () =>
        intersect(
          asInput({ type: "FeatureCollection", features: [sq, twoSquares] }),
          badOpts as unknown as IntersectOptions
        ),
      `${label} (MultiPolygon)`,
      /^options must be an object$/
    );
  }

  const basePolyResult = intersect(featureCollection([sq, sq2]));
  t.deepEqual(
    intersect(featureCollection([sq, sq2]), undefined),
    basePolyResult,
    "A6: options = undefined matches default Polygon intersection"
  );
  t.deepEqual(
    intersect(featureCollection([sq, sq2]), {}),
    basePolyResult,
    "A6: options = {} matches default Polygon intersection"
  );
  t.deepEqual(
    intersect(
      featureCollection([sq, sq2]),
      Object.create(null) as IntersectOptions
    ),
    basePolyResult,
    "A6: options = Object.create(null) matches default Polygon intersection"
  );
  const nullProtoWithProps = Object.assign(
    Object.create(null) as Record<string, unknown>,
    { properties: { tag: "null-proto" } }
  );
  t.deepEqual(
    intersect(
      featureCollection([sq, sq2]),
      nullProtoWithProps as IntersectOptions
    )?.properties,
    { tag: "null-proto" },
    "A6: options = Object.create(null) preserves properties"
  );

  // BLOCKER-I1: 3D/4D NaN, +/-Infinity, non-numeric, null/undefined, and sparse position elements
  const sparse3dPos: unknown[] = new Array(3);
  sparse3dPos[0] = 0;
  sparse3dPos[1] = 0;
  const sparse4dPos: unknown[] = new Array(4);
  sparse4dPos[0] = 0;
  sparse4dPos[1] = 0;
  sparse4dPos[2] = 1;

  const badHigherDimPositions: Array<[string, unknown]> = [
    ["I1: 3D NaN", [0, 0, Number.NaN]],
    ["I1: 3D +Infinity", [0, 0, Number.POSITIVE_INFINITY]],
    ["I1: 3D -Infinity", [0, 0, Number.NEGATIVE_INFINITY]],
    ["I1: 3D string", [0, 0, "5"]],
    ["I1: 3D null", [0, 0, null]],
    ["I1: 3D undefined", [0, 0, undefined]],
    ["I1: 3D sparse hole [0, 0, ,]", sparse3dPos],
    ["I1: 4D NaN", [0, 0, 1, Number.NaN]],
    ["I1: 4D +Infinity", [0, 0, 1, Number.POSITIVE_INFINITY]],
    ["I1: 4D -Infinity", [0, 0, 1, Number.NEGATIVE_INFINITY]],
    ["I1: 4D string", [0, 0, 1, "bad"]],
    ["I1: 4D sparse hole [0, 0, 1, ,]", sparse4dPos],
  ];
  for (const [label, badPos] of badHigherDimPositions) {
    const badPoly = polyFeat([[badPos, [4, 0], [4, 4], [0, 4], badPos]]);
    assertCleanDomainError(
      () =>
        intersect(
          asInput({ type: "FeatureCollection", features: [badPoly, sq] })
        ),
      `${label} (Polygon)`,
      /finite/i
    );
    const badMp = mpFeat([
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
    ]);
    assertCleanDomainError(
      () =>
        intersect(
          asInput({ type: "FeatureCollection", features: [badMp, sq] })
        ),
      `${label} (MultiPolygon)`,
      /finite/i
    );
  }

  // Valid finite 3D and 4D positions remain accepted
  const poly3d = polyFeat([
    [
      [0, 0, 10],
      [4, 0, 20],
      [4, 4, 30],
      [0, 4, 40],
      [0, 0, 10],
    ],
  ]);
  const poly4d = polyFeat([
    [
      [2, 0, 10, 100],
      [6, 0, 20, 200],
      [6, 4, 30, 300],
      [2, 4, 40, 400],
      [2, 0, 10, 100],
    ],
  ]);
  t.deepEqual(
    intersect(
      asInput({ type: "FeatureCollection", features: [poly3d, poly4d] })
    )?.geometry,
    basePolyResult?.geometry,
    "I1: valid finite 3D and 4D positions intersect cleanly"
  );

  // BLOCKER-I3: MultiPolygon with 3D Polygon coordinates rejected cleanly
  const mpWith3dPolyCoords = mpFeat([
    [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
      [0, 0],
    ],
  ]);
  assertCleanDomainError(
    () =>
      intersect(
        asInput({
          type: "FeatureCollection",
          features: [mpWith3dPolyCoords, sq],
        })
      ),
    "I3: MultiPolygon with 3D Polygon coordinates",
    /polygon/i
  );
  const mpMixedDepth = mpFeat([
    [
      [
        [0, 0],
        [2, 0],
        [2, 2],
        [0, 2],
        [0, 0],
      ],
    ],
    [
      [2, 2],
      [4, 2],
      [4, 4],
      [2, 4],
      [2, 2],
    ],
  ]);
  assertCleanDomainError(
    () =>
      intersect(
        asInput({
          type: "FeatureCollection",
          features: [mpMixedDepth, sq],
        })
      ),
    "I3: MultiPolygon with mixed 4D and 3D elements"
  );

  // Valid edge cases: empty Polygon/MultiPolygon, 3-feature, holed, antimeridian-split MultiPolygon
  t.equal(
    intersect(
      asInput({ type: "FeatureCollection", features: [sq, polyFeat([])] })
    ),
    null,
    "empty Polygon([]) returns null"
  );
  t.equal(
    intersect(
      asInput({ type: "FeatureCollection", features: [sq, mpFeat([])] })
    ),
    null,
    "empty MultiPolygon([]) returns null"
  );

  const tri = intersect(featureCollection([sq, sq2, sq3]));
  t.deepEqual(
    tri?.geometry,
    {
      type: "Polygon",
      coordinates: [
        [
          [2, 1],
          [4, 1],
          [4, 3],
          [2, 3],
          [2, 1],
        ],
      ],
    },
    "3-polygon intersection preserves exact shared region"
  );

  const holed = polygon([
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
  const innerWindow = polygon([
    [
      [2, 2],
      [8, 2],
      [8, 8],
      [2, 8],
      [2, 2],
    ],
  ]);
  const holedResult = intersect(featureCollection([holed, innerWindow]));
  t.equal(
    holedResult?.geometry.type,
    "Polygon",
    "holed polygon intersection returns Polygon"
  );
  t.equal(
    holedResult?.geometry.coordinates.length,
    2,
    "holed polygon intersection preserves interior ring"
  );

  const amSplitA = mpFeat([
    [
      [
        [178, 0],
        [180, 0],
        [180, 2],
        [178, 2],
        [178, 0],
      ],
    ],
    [
      [
        [-180, 0],
        [-178, 0],
        [-178, 2],
        [-180, 2],
        [-180, 0],
      ],
    ],
  ]);
  const amSplitB = mpFeat([
    [
      [
        [179, 0],
        [180, 0],
        [180, 2],
        [179, 2],
        [179, 0],
      ],
    ],
    [
      [
        [-180, 0],
        [-179, 0],
        [-179, 2],
        [-180, 2],
        [-180, 0],
      ],
    ],
  ]);
  const amResult = intersect(
    asInput({ type: "FeatureCollection", features: [amSplitA, amSplitB] }),
    { properties: { zone: "antimeridian" } }
  );
  t.equal(
    amResult?.geometry.type,
    "MultiPolygon",
    "antimeridian-split MultiPolygon intersection returns MultiPolygon"
  );
  t.equal(
    amResult?.geometry.coordinates.length,
    2,
    "antimeridian-split MultiPolygon intersection retains both hemisphere parts"
  );
  t.deepEqual(
    amResult?.properties,
    { zone: "antimeridian" },
    "options.properties preserved on MultiPolygon output"
  );

  t.end();
});

test("intersect -- GeoJSON LinearRing validation (length >= 4 and XY closure)", (t) => {
  type IntersectInput = FeatureCollection<Polygon | MultiPolygon>;
  const asInput = (value: unknown): IntersectInput =>
    value as unknown as IntersectInput;
  const polyFeat = (coordinates: unknown) => ({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates },
  });
  const mpFeat = (coordinates: unknown) => ({
    type: "Feature",
    properties: {},
    geometry: { type: "MultiPolygon", coordinates },
  });
  const sq = polygon([
    [
      [1, 1],
      [9, 1],
      [9, 9],
      [1, 9],
      [1, 1],
    ],
  ]);

  const assertCleanDomainError = (
    fn: () => unknown,
    label: string,
    pattern: RegExp
  ) => {
    try {
      fn();
      t.fail(`${label} should throw`);
    } catch (err) {
      const isDomainError = err instanceof Error && !(err instanceof TypeError);
      const msg = err instanceof Error ? err.message : String(err);
      t.true(
        isDomainError && pattern.test(msg),
        `${label} throws clean domain Error (not TypeError): ${msg}`
      );
    }
  };

  const RING_LEN_RE =
    /^Each LinearRing of a Polygon must have 4 or more Positions\.$/;
  const RING_CLOSE_RE = /^First and last Position are not equivalent\.$/;

  // 1. Rings with fewer than 4 positions (outer rings, holes, closed degenerate, MultiPolygon)
  const shortRingCases: Array<[string, unknown]> = [
    [
      "2-pt degenerate hole in valid outer",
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
      "unclosed 3-pt outer ring",
      polyFeat([
        [
          [0, 0],
          [10, 0],
          [5, 10],
        ],
      ]),
    ],
    [
      "unclosed 3-pt hole",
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
    ["1-pt outer ring", polyFeat([[[0, 0]]])],
    [
      "2-pt outer ring",
      polyFeat([
        [
          [0, 0],
          [4, 0],
        ],
      ]),
    ],
    [
      "3-pt closed degenerate outer ring",
      polyFeat([
        [
          [0, 0],
          [4, 0],
          [0, 0],
        ],
      ]),
    ],
    [
      "MultiPolygon with 2-pt degenerate hole",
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
    assertCleanDomainError(
      () =>
        intersect(
          asInput({ type: "FeatureCollection", features: [badFeat, sq] })
        ),
      label,
      RING_LEN_RE
    );
  }

  // 2. Rings with >= 4 positions whose first and last XY positions are not equivalent
  const unclosedRingCases: Array<[string, unknown]> = [
    [
      "4-pt unclosed outer ring",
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
      "4-pt unclosed hole (X mismatch)",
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
      "4-pt unclosed hole (Y mismatch)",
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
      "MultiPolygon with unclosed hole",
      mpFeat([
        [
          [
            [0, 0],
            [2, 0],
            [2, 2],
            [0, 2],
            [0, 0],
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
          [
            [3, 3],
            [5, 7],
            [7, 3],
            [4, 3],
          ],
        ],
      ]),
    ],
    [
      "MultiPolygon with unclosed outer ring",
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
      "4D-nested Polygon (issue-2705 shape) with unclosed ring",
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
      () =>
        intersect(
          asInput({ type: "FeatureCollection", features: [badFeat, sq] })
        ),
      label,
      RING_CLOSE_RE
    );
  }

  // 3. Finite-position check runs before ring length/closure checks
  const nanFirstLast = polyFeat([
    [
      [Number.NaN, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [Number.NaN, 0],
    ],
  ]);
  const shortWithNan = polyFeat([
    [
      [0, 0],
      [Number.NaN, 0],
    ],
  ]);
  assertCleanDomainError(
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [nanFirstLast, sq] })
      ),
    "NaN at first/last vertex reports non-finite error before closure check",
    /finite/i
  );
  assertCleanDomainError(
    () =>
      intersect(
        asInput({ type: "FeatureCollection", features: [shortWithNan, sq] })
      ),
    "2-pt ring with NaN reports non-finite error before ring length check",
    /finite/i
  );

  // 4. Valid 4-position closed triangle and -0/+0 closed ring succeed
  const tri = polyFeat([
    [
      [0, 0],
      [10, 0],
      [5, 10],
      [0, 0],
    ],
  ]);
  const triRes = intersect(
    asInput({ type: "FeatureCollection", features: [tri, sq] })
  );
  t.equal(
    triRes?.geometry.type,
    "Polygon",
    "valid 4-position closed triangle intersects cleanly"
  );

  const negZeroClosed = polyFeat([
    [
      [-0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, -0],
    ],
  ]);
  const negZeroRes = intersect(
    asInput({ type: "FeatureCollection", features: [negZeroClosed, sq] })
  );
  t.equal(
    negZeroRes?.geometry.type,
    "Polygon",
    "valid ring closed with -0/+0 intersects cleanly"
  );

  t.end();
});
