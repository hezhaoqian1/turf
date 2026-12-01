import test from "tape";
import {
  point,
  polygon,
  feature,
  lineString,
  multiPolygon,
  multiLineString,
  featureCollection,
} from "@turf/helpers";
import { bbox } from "./index.js";

// Fixtures
const pt = point([102.0, 0.5]);
const line = lineString([
  [102.0, -10.0],
  [103.0, 1.0],
  [104.0, 0.0],
  [130.0, 4.0],
]);
const poly = polygon([
  [
    [101.0, 0.0],
    [101.0, 1.0],
    [100.0, 1.0],
    [100.0, 0.0],
    [101.0, 0.0],
  ],
]);
const multiLine = multiLineString([
  [
    [100.0, 0.0],
    [101.0, 1.0],
  ],
  [
    [102.0, 2.0],
    [103.0, 3.0],
  ],
]);
const multiPoly = multiPolygon([
  [
    [
      [102.0, 2.0],
      [103.0, 2.0],
      [103.0, 3.0],
      [102.0, 3.0],
      [102.0, 2.0],
    ],
  ],
  [
    [
      [100.0, 0.0],
      [101.0, 0.0],
      [101.0, 1.0],
      [100.0, 1.0],
      [100.0, 0.0],
    ],
    [
      [100.2, 0.2],
      [100.8, 0.2],
      [100.8, 0.8],
      [100.2, 0.8],
      [100.2, 0.2],
    ],
  ],
]);
const fc = featureCollection([pt, line, poly, multiLine, multiPoly]);

test("bbox", (t) => {
  // FeatureCollection
  const fcBBox = bbox(fc);
  t.deepEqual(fcBBox, [100, -10, 130, 4], "featureCollection");

  // Point
  const ptBBox = bbox(pt);
  t.deepEqual(ptBBox, [102, 0.5, 102, 0.5], "point");

  // Line
  const lineBBox = bbox(line);
  t.deepEqual(lineBBox, [102, -10, 130, 4], "lineString");

  // Polygon
  const polyExtent = bbox(poly);
  t.deepEqual(polyExtent, [100, 0, 101, 1], "polygon");

  // MultiLineString
  const multiLineBBox = bbox(multiLine);
  t.deepEqual(multiLineBBox, [100, 0, 103, 3], "multiLineString");

  // MultiPolygon
  const multiPolyBBox = bbox(multiPoly);
  t.deepEqual(multiPolyBBox, [100, 0, 103, 3], "multiPolygon");

  t.deepEqual(bbox({ ...pt, bbox: [] }), [], "uses built-in bbox by default");
  t.deepEqual(
    bbox({ ...pt, bbox: [] }, { recompute: true }),
    [102, 0.5, 102, 0.5],
    "recomputes bbox with recompute option"
  );

  t.end();
});

test("bbox -- throws", (t) => {
  t.throws(
    () => bbox({}),
    /Unknown Geometry Type/,
    "unknown geometry type error"
  );
  t.end();
});

test("bbox -- null geometries", (t) => {
  t.deepEqual(bbox(feature(null)), [Infinity, Infinity, -Infinity, -Infinity]);
  t.end();
});

test("bbox -- nested GeometryCollection, DAG, cycle, and null members (BBOX-1)", (t) => {
  const callBbox = (input: unknown, opts?: unknown) =>
    bbox(
      input as Parameters<typeof bbox>[0],
      opts as Parameters<typeof bbox>[1]
    );

  // Depth-2 nested GeometryCollection
  const depth2 = {
    type: "GeometryCollection" as const,
    geometries: [
      { type: "Point" as const, coordinates: [1, 2] },
      {
        type: "GeometryCollection" as const,
        geometries: [{ type: "Point" as const, coordinates: [10, 20] }],
      },
    ],
  };
  t.deepEqual(bbox(depth2), [1, 2, 10, 20], "depth-2 nested GC");

  // Depth-3 nested GeometryCollection inside Feature and FeatureCollection
  const depth3 = {
    type: "GeometryCollection" as const,
    geometries: [
      {
        type: "GeometryCollection" as const,
        geometries: [
          {
            type: "GeometryCollection" as const,
            geometries: [
              {
                type: "Polygon" as const,
                coordinates: [
                  [
                    [-5, -6],
                    [7, -6],
                    [7, 8],
                    [-5, 8],
                    [-5, -6],
                  ],
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  t.deepEqual(bbox(feature(depth3)), [-5, -6, 7, 8], "Feature(depth-3 GC)");
  t.deepEqual(
    bbox(featureCollection([feature(null), feature(depth3), point([15, -20])])),
    [-5, -20, 15, 8],
    "FeatureCollection with Feature(null) + depth-3 GC + Point"
  );

  // Depth-5 nested GC with mixed types
  let depth5: Record<string, unknown> = {
    type: "Point",
    coordinates: [-100, 50],
  };
  for (let i = 0; i < 5; i++) {
    depth5 = {
      type: "GeometryCollection",
      geometries: [{ type: "Point", coordinates: [i, -i] }, depth5],
    };
  }
  t.deepEqual(callBbox(depth5), [-100, -4, 4, 50], "depth-5 nested GC");

  // Depth-500 iterative nested GC (must not overflow call stack)
  let depth500: Record<string, unknown> = {
    type: "Point",
    coordinates: [42, -42],
  };
  for (let i = 0; i < 500; i++) {
    depth500 = { type: "GeometryCollection", geometries: [depth500] };
  }
  t.deepEqual(callBbox(depth500), [42, -42, 42, -42], "depth-500 nested GC");

  // DAG reuse of shared GeometryCollection (siblings and diamond DAG)
  const shared = {
    type: "GeometryCollection",
    geometries: [{ type: "Point", coordinates: [3, 4] }],
  };
  t.deepEqual(
    callBbox({
      type: "GeometryCollection",
      geometries: [shared, shared, { type: "Point", coordinates: [-1, 9] }],
    }),
    [-1, 4, 3, 9],
    "DAG reuse of shared GeometryCollection"
  );

  let diamond: Record<string, unknown> = {
    type: "GeometryCollection",
    geometries: [{ type: "Point", coordinates: [7, 8] }],
  };
  for (let i = 0; i < 30; i++) {
    diamond = { type: "GeometryCollection", geometries: [diamond, diamond] };
  }
  t.deepEqual(callBbox(diamond), [7, 8, 7, 8], "depth-30 diamond DAG GC");

  // Cyclic GeometryCollections throw clean Error
  const selfCycle: { type: "GeometryCollection"; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [],
  };
  selfCycle.geometries.push(selfCycle);
  t.throws(
    () => callBbox(selfCycle),
    /Circular/,
    "self-cyclic GeometryCollection throws"
  );

  const cycleA: { type: "GeometryCollection"; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [],
  };
  const cycleB = { type: "GeometryCollection", geometries: [cycleA] };
  cycleA.geometries.push(cycleB);
  t.throws(
    () => callBbox(cycleA),
    /Circular/,
    "mutually cyclic GeometryCollection throws"
  );

  // Null members inside GeometryCollection are skipped
  t.deepEqual(
    callBbox({ type: "GeometryCollection", geometries: [null] }),
    [Infinity, Infinity, -Infinity, -Infinity],
    "GeometryCollection([null]) returns empty extent"
  );
  t.deepEqual(
    callBbox({
      type: "GeometryCollection",
      geometries: [null, { type: "Point", coordinates: [2, 3] }, null],
    }),
    [2, 3, 2, 3],
    "GeometryCollection skips null members"
  );

  // Null / undefined / non-object root inputs throw clean Error (not TypeError)
  for (const bad of [null, undefined, 42, "Point", []]) {
    let caught: unknown;
    try {
      callBbox(bad);
    } catch (err) {
      caught = err;
    }
    t.ok(
      caught instanceof Error && !(caught instanceof TypeError),
      `rejects invalid root ${JSON.stringify(bad)} with clean Error`
    );
  }

  t.end();
});

test("bbox -- copies geojson.bbox without aliasing and keeps 6D/empty pass-through (BBOX-2)", (t) => {
  const callBbox = (input: unknown, opts?: unknown) =>
    bbox(
      input as Parameters<typeof bbox>[0],
      opts as Parameters<typeof bbox>[1]
    );

  const ptWithBbox = point([10, 20], {}, { bbox: [10, 20, 10, 20] });
  const returned = bbox(ptWithBbox);
  t.deepEqual(returned, [10, 20, 10, 20], "returns matching bbox values");
  t.notEqual(returned, ptWithBbox.bbox, "returns copy, not aliased reference");
  returned[0] = -999;
  t.deepEqual(
    ptWithBbox.bbox,
    [10, 20, 10, 20],
    "mutating return value does not mutate input geojson.bbox"
  );

  // Empty bbox pass-through is also copied
  const emptyArr: number[] = [];
  const emptyRes = callBbox({ ...pt, bbox: emptyArr });
  t.deepEqual(emptyRes, [], "preserves empty bbox pass-through");
  t.notEqual(emptyRes, emptyArr, "empty bbox pass-through is copied");

  // 6D bbox pass-through preserved verbatim (BBOX-5 hold) and copied
  const bbox6d: [number, number, number, number, number, number] = [
    10, 20, 300, 15, 25, 500,
  ];
  const pt6d = point([10, 20, 300], {}, { bbox: bbox6d });
  const res6d = bbox(pt6d);
  t.deepEqual(res6d, [10, 20, 300, 15, 25, 500], "preserves 6D bbox");
  t.notEqual(res6d, bbox6d, "6D bbox pass-through is copied");
  t.deepEqual(
    bbox(pt6d, { recompute: true }),
    [10, 20, 10, 20],
    "recompute:true computes 4D extent"
  );

  // Non-array bbox falls back to recomputing from coordinates
  t.deepEqual(
    callBbox({ ...point([1, 2]), bbox: "invalid" }),
    [1, 2, 1, 2],
    "non-array bbox recomputes cleanly"
  );

  t.end();
});

test("bbox -- handles null and undefined options identically (BBOX-3)", (t) => {
  const callBbox = (input: unknown, opts?: unknown) =>
    bbox(
      input as Parameters<typeof bbox>[0],
      opts as Parameters<typeof bbox>[1]
    );

  const ptWithBbox = point([1, 2], {}, { bbox: [1, 2, 1, 2] });
  const resNull = callBbox(ptWithBbox, null);
  t.deepEqual(resNull, [1, 2, 1, 2], "bbox(featWithBbox, null) succeeds");
  t.notEqual(resNull, ptWithBbox.bbox, "bbox(featWithBbox, null) copies bbox");
  t.deepEqual(
    callBbox(ptWithBbox, undefined),
    [1, 2, 1, 2],
    "bbox(featWithBbox, undefined) matches null"
  );
  t.deepEqual(
    callBbox(point([1, 2]), null),
    [1, 2, 1, 2],
    "bbox(featWithoutBbox, null) succeeds"
  );

  t.end();
});

test("bbox -- rejects non-finite/malformed coordinates and preserves empty geometries (BBOX-4)", (t) => {
  const callBbox = (input: unknown, opts?: unknown) =>
    bbox(
      input as Parameters<typeof bbox>[0],
      opts as Parameters<typeof bbox>[1]
    );

  // NaN coordinates must throw instead of silently corrupting one axis
  t.throws(
    () => callBbox({ type: "Point", coordinates: [NaN, 10] }),
    /finite/,
    "Point([NaN, 10]) throws"
  );
  t.throws(
    () => callBbox({ type: "Point", coordinates: [10, NaN] }),
    /finite/,
    "Point([10, NaN]) throws"
  );
  t.throws(
    () =>
      bbox(
        lineString([
          [0, 0],
          [NaN, 99],
          [10, 10],
        ])
      ),
    /finite/,
    "LineString with NaN X throws instead of leaking Y=99"
  );
  t.throws(
    () =>
      bbox(
        lineString([
          [0, 0],
          [99, NaN],
          [10, 10],
        ])
      ),
    /finite/,
    "LineString with NaN Y throws instead of leaking X=99"
  );

  // ±Infinity, non-finite Z, non-number, short position, and sparse arrays
  t.throws(
    () => callBbox({ type: "Point", coordinates: [Infinity, 0] }),
    /finite/,
    "Point([Infinity, 0]) throws"
  );
  t.throws(
    () => callBbox({ type: "Point", coordinates: [-Infinity, 0] }),
    /finite/,
    "Point([-Infinity, 0]) throws"
  );
  t.throws(
    () => callBbox({ type: "Point", coordinates: [1, 2, NaN] }),
    /finite/,
    "Point([1, 2, NaN]) throws"
  );
  t.throws(
    () => callBbox({ type: "Point", coordinates: [1, 2, Infinity] }),
    /finite/,
    "Point([1, 2, Infinity]) throws"
  );
  t.throws(
    () => callBbox({ type: "Point", coordinates: ["1", 2] }),
    /finite/,
    "non-number coordinate throws"
  );
  t.throws(
    () => callBbox({ type: "Point", coordinates: [1] }),
    /finite/,
    "1-element position throws"
  );

  const sparsePos = new Array<number>(2);
  sparsePos[1] = 2;
  t.throws(
    () => callBbox({ type: "Point", coordinates: sparsePos }),
    /finite/,
    "sparse position throws"
  );
  const sparseLine = new Array<number[]>(2);
  sparseLine[1] = [1, 1];
  t.throws(
    () => callBbox({ type: "LineString", coordinates: sparseLine }),
    /array/,
    "sparse coordinate list throws"
  );

  // Empty geometries preserve [Infinity, Infinity, -Infinity, -Infinity] (BBOX-6 hold)
  const emptyExtent = [Infinity, Infinity, -Infinity, -Infinity];
  t.deepEqual(
    bbox({ type: "Point", coordinates: [] }),
    emptyExtent,
    "empty Point([])"
  );
  t.deepEqual(
    bbox({ type: "MultiPoint", coordinates: [] }),
    emptyExtent,
    "empty MultiPoint([])"
  );
  t.deepEqual(
    bbox({ type: "LineString", coordinates: [] }),
    emptyExtent,
    "empty LineString([])"
  );
  t.deepEqual(
    bbox({ type: "MultiLineString", coordinates: [] }),
    emptyExtent,
    "empty MultiLineString([])"
  );
  t.deepEqual(
    bbox({ type: "MultiLineString", coordinates: [[]] }),
    emptyExtent,
    "empty MultiLineString([[]])"
  );
  t.deepEqual(
    bbox({ type: "Polygon", coordinates: [] }),
    emptyExtent,
    "empty Polygon([])"
  );
  t.deepEqual(
    bbox({ type: "Polygon", coordinates: [[]] }),
    emptyExtent,
    "empty Polygon([[]])"
  );
  t.deepEqual(
    bbox({ type: "MultiPolygon", coordinates: [] }),
    emptyExtent,
    "empty MultiPolygon([])"
  );
  t.deepEqual(
    bbox({ type: "MultiPolygon", coordinates: [[[]]] }),
    emptyExtent,
    "empty MultiPolygon([[[]]])"
  );
  t.deepEqual(
    bbox(featureCollection([])),
    emptyExtent,
    "empty FeatureCollection([])"
  );
  t.deepEqual(
    bbox({ type: "GeometryCollection", geometries: [] }),
    emptyExtent,
    "empty GeometryCollection([])"
  );

  // Valid 3D/4D finite coords, extreme finite values, and -0 normalization
  t.deepEqual(
    bbox(
      lineString([
        [1, 2, 100, 10],
        [5, 6, 500, 20],
      ])
    ),
    [1, 2, 5, 6],
    "3D/4D finite coordinates"
  );
  t.deepEqual(
    bbox(
      lineString([
        [-Number.MAX_VALUE, -Number.MAX_VALUE],
        [Number.MAX_VALUE, Number.MAX_VALUE],
      ])
    ),
    [-Number.MAX_VALUE, -Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE],
    "MAX_VALUE coordinates"
  );
  const negZero = bbox(point([-0, -0]));
  t.deepEqual(negZero, [0, 0, 0, 0], "-0 coordinates equal 0");
  t.ok(
    negZero.every((v) => !Object.is(v, -0)),
    "-0 normalized to +0"
  );

  t.end();
});
