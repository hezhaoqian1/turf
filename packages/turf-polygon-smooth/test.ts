import { polygon } from "@turf/helpers";
import { glob } from "glob";
import { loadJsonFileSync } from "load-json-file";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { writeJsonFileSync } from "write-json-file";
import { polygonSmooth } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("turf-polygon-smooth", (t) => {
  glob
    .sync(path.join(__dirname, "test", "in", "*.json"))
    .forEach((filepath) => {
      // Inputs
      const geojson = loadJsonFileSync(filepath);
      const options = geojson.options || {};
      const iterations = options.iterations || 3;

      // Results
      const results = polygonSmooth(geojson, { iterations });

      // Save Results
      const out = filepath.replace(
        path.join("test", "in"),
        path.join("test", "out")
      );
      if (process.env.REGEN) writeJsonFileSync(out, results);
      t.deepEqual(results, loadJsonFileSync(out), path.parse(filepath).name);
    });
  t.end();
});

test("turf-polygon-smooth -- options are optional", (t) => {
  t.doesNotThrow(() =>
    polygonSmooth(
      polygon([
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ],
      ])
    )
  );
  t.end();
});

type SmoothInput = Parameters<typeof polygonSmooth>[0];
type SmoothOptions = Parameters<typeof polygonSmooth>[1];

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const val of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(val);
    }
  }
  return obj;
}

const unitSquareRing = [
  [0, 0],
  [10, 0],
  [10, 10],
  [0, 10],
  [0, 0],
];

const unitHoleRing = [
  [2, 2],
  [8, 2],
  [8, 8],
  [2, 8],
  [2, 2],
];

test("turf-polygon-smooth -- PSM-A1 options immutability, frozen inputs, iterations=0, validation, OOM guard", (t) => {
  const poly = polygon([unitSquareRing.map((p) => [...p])], { name: "sq" });

  // Caller options object must not be mutated
  const opts: { iterations?: number } = {};
  const resDefault = polygonSmooth(poly, opts);
  t.deepEqual(Object.keys(opts), [], "empty options object is not mutated");
  t.equal(
    resDefault.features[0].geometry.coordinates[0].length,
    9,
    "default iterations=1 produces 9 vertices for square"
  );

  const undefIterOpts = Object.freeze({ iterations: undefined });
  const resUndefIter = polygonSmooth(poly, undefIterOpts);
  t.equal(
    resUndefIter.features[0].geometry.coordinates[0].length,
    9,
    "frozen { iterations: undefined } defaults to 1"
  );

  // Frozen options and deeply frozen inputs must work
  const frozenPoly = deepFreeze(
    polygon([unitSquareRing.map((p) => [...p])], { frozen: true })
  );
  const resFrozenEmpty = polygonSmooth(frozenPoly, Object.freeze({}));
  t.equal(
    resFrozenEmpty.features[0].geometry.coordinates[0].length,
    9,
    "Object.freeze({}) succeeds"
  );
  const resFrozen2 = polygonSmooth(
    frozenPoly,
    Object.freeze({ iterations: 2 })
  );
  t.equal(
    resFrozen2.features[0].geometry.coordinates[0].length,
    17,
    "Object.freeze({ iterations: 2 }) succeeds"
  );

  // iterations: 0 returns cloned unsmoothed geometry with no aliasing
  const resZero = polygonSmooth(poly, Object.freeze({ iterations: 0 }));
  t.equal(resZero.features.length, 1);
  const zeroRing = resZero.features[0].geometry.coordinates[0];
  t.deepEqual(zeroRing, unitSquareRing, "iterations=0 preserves exact ring");
  t.notEqual(
    zeroRing,
    poly.geometry.coordinates[0],
    "iterations=0 clones ring array"
  );
  t.notEqual(
    zeroRing[0],
    poly.geometry.coordinates[0][0],
    "iterations=0 clones positions"
  );
  t.notEqual(
    zeroRing[0],
    zeroRing[zeroRing.length - 1],
    "iterations=0 clones closing vertex"
  );
  t.notEqual(
    resZero.features[0].properties,
    poly.properties,
    "iterations=0 clones properties"
  );

  // Reject non-plain options
  for (const badOpts of [null, 2, "1", [], true, new Date()]) {
    t.throws(
      () => polygonSmooth(poly, badOpts as unknown as SmoothOptions),
      /options is invalid/,
      `rejects invalid options: ${String(badOpts)}`
    );
  }

  // Reject invalid iterations values
  for (const badIter of [
    -1,
    -0.5,
    0.5,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    "abc",
    "1",
    null,
    true,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    t.throws(
      () =>
        polygonSmooth(poly, {
          iterations: badIter,
        } as unknown as SmoothOptions),
      /iterations must be a non-negative integer/,
      `rejects invalid iterations: ${String(badIter)}`
    );
  }

  // OOM vertex-budget guard prevents exponential blowup
  t.throws(
    () => polygonSmooth(poly, { iterations: 25 }),
    /maximum output vertex budget/,
    "rejects iterations=25 before OOM"
  );
  t.throws(
    () => polygonSmooth(poly, { iterations: 100 }),
    /maximum output vertex budget/,
    "rejects iterations=100 before OOM"
  );

  t.end();
});

test("turf-polygon-smooth -- PSM-A2 null geometries, GeometryCollection, empty containers, malformed rings/sub-polygons", (t) => {
  const sqGeom = {
    type: "Polygon" as const,
    coordinates: [unitSquareRing.map((p) => [...p])],
  };
  const sq2Ring = [
    [20, 0],
    [30, 0],
    [30, 10],
    [20, 10],
    [20, 0],
  ];

  // RFC 7946 Feature(null)
  const nullFeatRes = polygonSmooth({
    type: "Feature",
    properties: { a: 1 },
    geometry: null,
  } as unknown as SmoothInput);
  t.deepEqual(nullFeatRes, { type: "FeatureCollection", features: [] });

  // FeatureCollection mixing valid Feature and Feature(null)
  const mixedFcRes = polygonSmooth({
    type: "FeatureCollection",
    features: [
      { type: "Feature", properties: { id: 1 }, geometry: sqGeom },
      { type: "Feature", properties: { id: 2 }, geometry: null },
    ],
  } as unknown as SmoothInput);
  t.equal(mixedFcRes.features.length, 1);
  t.deepEqual(mixedFcRes.features[0].properties, { id: 1 });

  // GeometryCollection([null]) and deeply nested GeometryCollection
  const gcNullRes = polygonSmooth({
    type: "GeometryCollection",
    geometries: [null],
  } as unknown as SmoothInput);
  t.deepEqual(gcNullRes, { type: "FeatureCollection", features: [] });

  const nestedProps = { group: "nested" };
  const nestedGcRes = polygonSmooth({
    type: "Feature",
    properties: nestedProps,
    geometry: {
      type: "GeometryCollection",
      geometries: [
        null,
        sqGeom,
        {
          type: "GeometryCollection",
          geometries: [
            {
              type: "MultiPolygon",
              coordinates: [[sq2Ring]],
            },
            null,
          ],
        },
      ],
    },
  } as unknown as SmoothInput);
  t.equal(nestedGcRes.features.length, 2);
  t.equal(nestedGcRes.features[0].geometry.type, "Polygon");
  t.equal(nestedGcRes.features[1].geometry.type, "MultiPolygon");
  t.notEqual(nestedGcRes.features[0].properties, nestedProps);
  t.notEqual(nestedGcRes.features[1].properties, nestedProps);
  t.notEqual(
    nestedGcRes.features[0].properties,
    nestedGcRes.features[1].properties,
    "sibling GeometryCollection features do not alias properties"
  );

  // Cyclic GeometryCollection throws clean Error
  const cyclicGc: { type: "GeometryCollection"; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [],
  };
  cyclicGc.geometries.push(cyclicGc);
  t.throws(
    () => polygonSmooth(cyclicGc as unknown as SmoothInput),
    /circular reference/,
    "rejects cyclic GeometryCollection"
  );

  // Shared non-cyclic DAG GeometryCollection succeeds cleanly
  const sharedGc = { type: "GeometryCollection", geometries: [sqGeom] };
  const dagRes = polygonSmooth({
    type: "GeometryCollection",
    geometries: [sharedGc, sharedGc],
  } as unknown as SmoothInput);
  t.equal(dagRes.features.length, 2, "DAG GeometryCollection succeeds");

  // Feature with null properties normalizes cleanly without crashing
  const nullPropsRes = polygonSmooth({
    type: "Feature",
    properties: null,
    geometry: sqGeom,
  } as unknown as SmoothInput);
  t.deepEqual(nullPropsRes.features[0].properties, {});

  // Feature with missing/undefined geometry throws clean Error
  t.throws(
    () =>
      polygonSmooth({
        type: "Feature",
        properties: {},
      } as unknown as SmoothInput),
    /geometry is invalid/,
    "rejects Feature with undefined geometry"
  );

  // Valid empty Polygon([]) and MultiPolygon([]) succeed cleanly
  const emptyPolyRes = polygonSmooth(
    { type: "Polygon", coordinates: [] },
    { iterations: 2 }
  );
  t.deepEqual(emptyPolyRes.features[0].geometry, {
    type: "Polygon",
    coordinates: [],
  });
  const emptyMpRes = polygonSmooth(
    { type: "MultiPolygon", coordinates: [] },
    { iterations: 2 }
  );
  t.deepEqual(emptyMpRes.features[0].geometry, {
    type: "MultiPolygon",
    coordinates: [],
  });

  // Empty ring inside Polygon throws Error (not TypeError)
  try {
    polygonSmooth({
      type: "Polygon",
      coordinates: [unitSquareRing, [], unitHoleRing],
    });
    t.fail("expected Polygon with empty ring to throw");
  } catch (err) {
    t.ok(err instanceof Error && !(err instanceof TypeError));
  }

  // Empty sub-polygon inside MultiPolygon throws Error (not TypeError)
  try {
    polygonSmooth({
      type: "MultiPolygon",
      coordinates: [[unitSquareRing], [], [sq2Ring]],
    });
    t.fail("expected MultiPolygon with empty sub-polygon to throw");
  } catch (err) {
    t.ok(err instanceof Error && !(err instanceof TypeError));
  }

  // Sparse arrays and missing/invalid inputs throw clean Error
  const sparseRings = new Array<number[][]>(3);
  sparseRings[0] = unitSquareRing;
  sparseRings[2] = unitHoleRing;
  t.throws(
    () =>
      polygonSmooth({
        type: "Polygon",
        coordinates: sparseRings,
      }),
    /4 or more Positions/
  );

  t.throws(
    () => polygonSmooth(null as unknown as SmoothInput),
    /inputPolys is required/
  );
  t.throws(
    () => polygonSmooth(undefined as unknown as SmoothInput),
    /inputPolys is required/
  );
  t.throws(
    () =>
      polygonSmooth({
        type: "Point",
        coordinates: [0, 0],
      } as unknown as SmoothInput),
    /geometry is invalid, must be Polygon or MultiPolygon/
  );
  t.throws(
    () =>
      polygonSmooth({
        type: "FeatureCollection",
        features: null,
      } as unknown as SmoothInput),
    /features must be an array/
  );

  t.end();
});

test("turf-polygon-smooth -- PSM-A3 non-finite coordinates, sparse positions, unclosed rings", (t) => {
  t.throws(
    () =>
      polygonSmooth({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [NaN, 10],
            [0, 10],
            [0, 0],
          ],
        ],
      }),
    /finite numbers/,
    "rejects NaN X coordinate"
  );

  t.throws(
    () =>
      polygonSmooth({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [Infinity, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
        ],
      }),
    /finite numbers/,
    "rejects Infinity X coordinate"
  );

  t.throws(
    () =>
      polygonSmooth({
        type: "Polygon",
        coordinates: [
          [
            [0, 0, 1],
            [10, 0, -Infinity],
            [10, 10, 1],
            [0, 10, 1],
            [0, 0, 1],
          ],
        ],
      }),
    /finite numbers/,
    "rejects non-finite Z coordinate"
  );

  const sparsePos = [0, 0];
  sparsePos.length = 3;
  t.throws(
    () =>
      polygonSmooth({
        type: "Polygon",
        coordinates: [
          [sparsePos, [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 0]],
        ],
      }),
    /at least 2 finite numbers/,
    "rejects sparse position array"
  );

  t.throws(
    () =>
      polygonSmooth({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ],
        ],
      }),
    /First and last Position are not equivalent/,
    "rejects unclosed ring"
  );

  t.throws(
    () =>
      polygonSmooth(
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
        { iterations: 0 }
      ),
    /First and last Position are not equivalent/,
    "rejects unclosed ring even when iterations=0"
  );

  t.end();
});

test("turf-polygon-smooth -- PSM-A4 non-aliasing of closing vertex and properties, winding preservation", (t) => {
  const polyProps = { tag: "poly" };
  const polyRes = polygonSmooth(
    polygon([unitSquareRing, unitHoleRing], polyProps),
    { iterations: 2 }
  );
  t.notEqual(polyRes.features[0].properties, polyProps);
  t.deepEqual(polyRes.features[0].properties, polyProps);
  for (const ring of polyRes.features[0].geometry.coordinates) {
    t.notEqual(
      ring[0],
      ring[ring.length - 1],
      "Polygon ring[0] !== ring[last]"
    );
    t.deepEqual(ring[0], ring[ring.length - 1]);
  }

  const mpProps = { tag: "mp" };
  const mpRes = polygonSmooth(
    {
      type: "Feature",
      properties: mpProps,
      geometry: {
        type: "MultiPolygon",
        coordinates: [
          [unitSquareRing, unitHoleRing],
          [
            [
              [175, 0],
              [195, 0],
              [195, 10],
              [175, 10],
              [175, 0],
            ],
          ],
        ],
      },
    },
    { iterations: 2 }
  );
  t.notEqual(mpRes.features[0].properties, mpProps);
  t.deepEqual(mpRes.features[0].properties, mpProps);
  const mpCoords = mpRes.features[0].geometry.coordinates as number[][][][];
  for (const subPoly of mpCoords) {
    for (const ring of subPoly) {
      t.notEqual(
        ring[0],
        ring[ring.length - 1],
        "MultiPolygon ring[0] !== ring[last]"
      );
      t.deepEqual(ring[0], ring[ring.length - 1]);
    }
  }

  // Ring winding preserved verbatim (both CCW outer + CCW hole and CW hole)
  const signedArea2 = (ring: number[][]) => {
    let s = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    }
    return s;
  };
  const cwHole = [...unitHoleRing].reverse();
  const windingRes = polygonSmooth(
    polygon([unitSquareRing, unitHoleRing, cwHole]),
    { iterations: 2 }
  );
  const wRings = windingRes.features[0].geometry.coordinates as number[][][];
  t.ok(signedArea2(wRings[0]) > 0, "CCW outer ring stays CCW");
  t.ok(signedArea2(wRings[1]) > 0, "CCW hole ring stays CCW");
  t.ok(signedArea2(wRings[2]) < 0, "CW hole ring stays CW");

  // Extended-lon antimeridian holed polygon [175..195] smooths cleanly
  const amRes = polygonSmooth(
    polygon([
      [
        [175, 0],
        [195, 0],
        [195, 10],
        [175, 10],
        [175, 0],
      ],
      [
        [181, 3],
        [189, 3],
        [189, 7],
        [181, 7],
        [181, 3],
      ],
    ]),
    { iterations: 2 }
  );
  const amRings = amRes.features[0].geometry.coordinates as number[][][];
  t.equal(amRings.length, 2, "antimeridian holed polygon preserves hole");
  t.ok(
    amRings[0].every((p) => p[0] >= 175 && p[0] <= 195),
    "antimeridian smoothed coordinates stay inside [175, 195]"
  );

  // 3D polygon: iterations=0 clones 3D coordinates, iterations=1 smooths 2D
  const poly3d = polygon([
    [
      [0, 0, 5],
      [10, 0, 5],
      [10, 10, 5],
      [0, 10, 5],
      [0, 0, 5],
    ],
  ]);
  const res3dZero = polygonSmooth(poly3d, { iterations: 0 });
  t.deepEqual(
    res3dZero.features[0].geometry.coordinates[0][0],
    [0, 0, 5],
    "iterations=0 preserves 3D coordinate values"
  );
  const res3dOne = polygonSmooth(poly3d, { iterations: 1 });
  t.equal(
    res3dOne.features[0].geometry.coordinates[0].length,
    9,
    "iterations=1 smooths 3D polygon cleanly"
  );

  t.end();
});
