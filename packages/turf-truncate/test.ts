import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { point } from "@turf/helpers";
import { truncate } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

let fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename),
  };
});
// fixtures = fixtures.filter(fixture => fixture.name === 'points');

test("turf-truncate", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    const { precision, coordinates } = geojson.properties || {};
    const results = truncate(geojson, {
      precision: precision,
      coordinates: coordinates,
    });

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEqual(results, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

test("turf-truncate - precision & coordinates", (t) => {
  t.deepEqual(
    truncate(point([50.1234567, 40.1234567]), { precision: 3 }).geometry
      .coordinates,
    [50.123, 40.123],
    "precision 3"
  );
  t.deepEqual(
    truncate(point([50.1234567, 40.1234567]), { precision: 0 }).geometry
      .coordinates,
    [50, 40],
    "precision 0"
  );
  t.deepEqual(
    truncate(point([50, 40, 1100]), { precision: 6 }).geometry.coordinates,
    [50, 40, 1100],
    "coordinates default to 3"
  );
  t.deepEqual(
    truncate(point([50, 40, 1100]), { precision: 6, coordinates: 2 }).geometry
      .coordinates,
    [50, 40],
    "coordinates 2"
  );
  t.end();
});

test("turf-truncate - prevent input mutation", (t) => {
  const pt = point([120.123, 40.123, 3000]);
  const ptBefore = JSON.parse(JSON.stringify(pt));

  truncate(pt, { precision: 0 });
  t.deepEqual(ptBefore, pt, "does not mutate input");

  truncate(pt, { precision: 0, coordinates: 2, mutate: true });
  t.deepEqual(pt, point([120, 40]), "does mutate input");
  t.end();
});

test("turf-truncate - precision validation, overflow/underflow, and -0 normalization", (t) => {
  const sample = point([50.1234567, 40.1234567]);

  for (const bad of [
    "abc",
    "3",
    null,
    true,
    false,
    NaN,
    Infinity,
    -Infinity,
    1.5,
    -2.5,
    {},
    [],
  ]) {
    t.throws(
      () =>
        truncate(sample, {
          precision: bad as unknown as number,
        }),
      /precision/i,
      `rejects invalid precision: ${String(bad)}`
    );
  }

  // Extreme positive precision must never produce NaN/Infinity or corrupt float64
  const highPrecPt = point([50.123456789012344, -75.69992065429688]);
  for (const p of [16, 22, 23, 100, 308, 309, 323, 324, 350]) {
    const res = truncate(highPrecPt, { precision: p });
    t.deepEqual(
      res.geometry.coordinates,
      [50.123456789012344, -75.69992065429688],
      `precision ${p} preserves full float64 without overflow`
    );
  }

  // Subnormal coordinates at precision 309..350
  const subnormal = point([1e-320, 5e-324]);
  t.deepEqual(
    truncate(subnormal, { precision: 319 }).geometry.coordinates,
    [0, 0],
    "subnormals round to 0 at precision 319"
  );
  t.deepEqual(
    truncate(subnormal, { precision: 320 }).geometry.coordinates,
    [1e-320, 0],
    "1e-320 preserved and 5e-324 rounded to 0 at precision 320"
  );
  t.deepEqual(
    truncate(subnormal, { precision: 324 }).geometry.coordinates,
    [1e-320, 5e-324],
    "subnormals preserved at precision 324"
  );

  // Large finite coordinate at positive precision must not overflow to Infinity
  const huge = point([1e305, -1e305]);
  t.deepEqual(
    truncate(huge, { precision: 6 }).geometry.coordinates,
    [1e305, -1e305],
    "large coordinate does not overflow at precision 6"
  );

  // Negative integer precision (including underflow boundary)
  t.deepEqual(
    truncate(point([123.45, -125]), { precision: -1 }).geometry.coordinates,
    [120, -120],
    "precision -1"
  );
  t.deepEqual(
    truncate(point([1234, -1250]), { precision: -2 }).geometry.coordinates,
    [1200, -1200],
    "precision -2"
  );
  t.deepEqual(
    truncate(point([7e14, -7e14]), { precision: -14 }).geometry.coordinates,
    [7e14, -7e14],
    "precision -14 avoids 1e-14 binary drift"
  );
  t.deepEqual(
    truncate(point([50.123, -75.699]), { precision: -324 }).geometry
      .coordinates,
    [0, 0],
    "precision -324 returns [0, 0] instead of NaN"
  );
  t.deepEqual(
    truncate(point([50.123, -75.699]), { precision: -400 }).geometry
      .coordinates,
    [0, 0],
    "precision -400 returns [0, 0]"
  );
  const maxValRes = truncate(point([Number.MAX_VALUE, -Number.MAX_VALUE]), {
    precision: -308,
  });
  t.ok(
    Number.isFinite(maxValRes.geometry.coordinates[0]) &&
      Number.isFinite(maxValRes.geometry.coordinates[1]),
    "Number.MAX_VALUE at precision -308 stays finite"
  );

  // -0 normalization across all precision regimes
  const negZeroCases: Array<[number[], number]> = [
    [[-0, -1e-7], 6],
    [[-0.1, -0.5], 0],
    [[-4, -0], -1],
    [[-0, -5e-324], 323],
    [[-0, -0], 350],
  ];
  for (const [coords, p] of negZeroCases) {
    const out = truncate(point(coords), { precision: p }).geometry.coordinates;
    for (const c of out) {
      t.notOk(
        Object.is(c, -0),
        `no -0 for ${JSON.stringify(coords)} at precision ${p}`
      );
    }
  }
  t.end();
});

test("turf-truncate - coordinates option validation", (t) => {
  const pt4d = point([50.1234567, 40.1234567, 1100.1234567, 9.8765432]);

  for (const bad of [
    "abc",
    "2",
    null,
    true,
    false,
    NaN,
    Infinity,
    -Infinity,
    2.5,
    1,
    0,
    -0,
    -1,
    {},
    [],
  ]) {
    t.throws(
      () =>
        truncate(pt4d, {
          coordinates: bad as unknown as number,
        }),
      /coordinates/i,
      `rejects invalid coordinates: ${String(bad)}`
    );
  }

  t.deepEqual(
    truncate(pt4d, { precision: 2, coordinates: 4 }).geometry.coordinates,
    [50.12, 40.12, 1100.12, 9.88],
    "coordinates 4 preserves 4D positions"
  );
  t.deepEqual(
    truncate(pt4d, { precision: 2 }).geometry.coordinates,
    [50.12, 40.12, 1100.12],
    "default coordinates trims 4D to 3D"
  );
  t.deepEqual(
    truncate(pt4d, { precision: 2, coordinates: 2 }).geometry.coordinates,
    [50.12, 40.12],
    "coordinates 2 trims 4D to 2D"
  );
  t.end();
});

test("turf-truncate - options, mutate, validation, and atomic mutate", (t) => {
  const sample = point([50.1234567, 40.1234567]);

  // Invalid options objects
  for (const badOpts of [
    null,
    [],
    6,
    "abc",
    true,
    new Date(),
    new Map(),
    /re/,
  ]) {
    t.throws(
      () => truncate(sample, badOpts as unknown as { precision?: number }),
      /options is invalid/i,
      `rejects invalid options: ${Object.prototype.toString.call(badOpts)}`
    );
  }

  // Frozen options work without mutation
  const frozenOpts = Object.freeze({ precision: 2, coordinates: 2 });
  t.deepEqual(
    truncate(point([1.2345, 2.3456, 99]), frozenOpts).geometry.coordinates,
    [1.23, 2.35],
    "frozen options work"
  );
  t.deepEqual(
    truncate(sample, Object.freeze({})).geometry.coordinates,
    [50.123457, 40.123457],
    "empty frozen options work"
  );

  // Invalid mutate values throw (including null, which previously mutated input!)
  for (const badMutate of [null, 0, 1, "false", "true", {}, []]) {
    const pt = point([1.2345678, 2.3456789]);
    t.throws(
      () =>
        truncate(pt, {
          precision: 2,
          mutate: badMutate as unknown as boolean,
        }),
      /mutate/i,
      `rejects invalid mutate: ${String(badMutate)}`
    );
    t.deepEqual(
      pt.geometry.coordinates,
      [1.2345678, 2.3456789],
      `invalid mutate ${String(badMutate)} does not mutate input`
    );
  }

  // Invalid GeoJSON structures and non-finite / sparse coordinates
  const sparsePos: number[] = [];
  sparsePos[0] = 1.2345;
  sparsePos[2] = 3.4567;
  const sparseFeatures: GeoJSON.Feature[] = [];
  sparseFeatures[1] = point([1.2345, 2.3456]);

  const invalidInputs: Array<[string, unknown, { coordinates?: number }?]> = [
    ["null", null],
    ["undefined", undefined],
    ["number", 42],
    ["string", "Point"],
    ["array", []],
    ["unknown type", { type: "Circle", coordinates: [0, 0] }],
    ["Feature with undefined geometry", { type: "Feature", properties: {} }],
    [
      "Feature with Feature geometry",
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Feature", properties: {}, geometry: null },
      },
    ],
    [
      "FeatureCollection with null feature",
      { type: "FeatureCollection", features: [null] },
    ],
    [
      "FeatureCollection with bare geometry",
      {
        type: "FeatureCollection",
        features: [{ type: "Point", coordinates: [1, 2] }],
      },
    ],
    [
      "FeatureCollection with sparse features",
      { type: "FeatureCollection", features: sparseFeatures },
    ],
    ["1D Point position", { type: "Point", coordinates: [1] }],
    ["NaN coordinate", { type: "Point", coordinates: [NaN, 1] }],
    ["Infinity coordinate", { type: "Point", coordinates: [1, Infinity] }],
    ["-Infinity coordinate", { type: "Point", coordinates: [-Infinity, 1] }],
    [
      "NaN in trimmed z coordinate",
      { type: "Point", coordinates: [1, 2, NaN] },
      { coordinates: 2 },
    ],
    ["string coordinate", { type: "Point", coordinates: [1, "2"] }],
    ["sparse coordinate array", { type: "Point", coordinates: sparsePos }],
  ];

  for (const [label, badInput, opts] of invalidInputs) {
    t.throws(
      () => truncate(badInput as GeoJSON.GeoJSON, opts),
      Error,
      `rejects invalid input: ${label}`
    );
  }

  // Atomic validate-before-mutate: error in feature 2 leaves feature 1 untouched
  const fcInvalid = {
    type: "FeatureCollection" as const,
    features: [
      point([1.23456789, 2.3456789, 3.456789]),
      {
        type: "Feature" as const,
        properties: {},
        geometry: {
          type: "Point" as const,
          coordinates: [4.56789, NaN],
        },
      },
    ],
  };
  t.throws(
    () => truncate(fcInvalid, { precision: 2, coordinates: 2, mutate: true }),
    /finite numbers/i,
    "mutate: true throws on invalid second feature"
  );
  t.deepEqual(
    fcInvalid.features[0].geometry.coordinates,
    [1.23456789, 2.3456789, 3.456789],
    "atomic mutate leaves first feature untouched on validation failure"
  );

  // Atomic validate-before-mutate on partially frozen input
  const frozenSecond = {
    type: "FeatureCollection" as const,
    features: [
      point([1.23456789, 2.3456789]),
      {
        type: "Feature" as const,
        properties: {},
        geometry: {
          type: "Point" as const,
          coordinates: Object.freeze([3.456789, 4.56789]) as number[],
        },
      },
    ],
  };
  t.throws(
    () => truncate(frozenSecond, { precision: 2, mutate: true }),
    TypeError,
    "mutate: true throws on frozen second feature"
  );
  t.deepEqual(
    frozenSecond.features[0].geometry.coordinates,
    [1.23456789, 2.3456789],
    "atomic mutate leaves first feature untouched when second feature is frozen"
  );
  t.end();
});

test("turf-truncate - structural clone preserves Date, BigInt, foreign members, and frozen inputs", (t) => {
  const createdAt = new Date("2025-01-02T03:04:05.678Z");
  const bigId = 900719925474099312345n;
  const nestedMeta = { tags: ["a", "b"], nested: { count: 1 } };
  const bbox = [1, 2, 3, 4] as [number, number, number, number];
  const foreignObj = { source: "survey", weights: [10, 20] };

  const feat = {
    type: "Feature" as const,
    id: 12345,
    bbox,
    extra: foreignObj,
    properties: {
      createdAt,
      bigId,
      meta: nestedMeta,
      pattern: /abc/gi,
      bytes: new Uint8Array([1, 2, 3]),
      lookup: new Map([["k", { v: 1 }]]),
      unique: new Set([1, 2]),
    },
    geometry: {
      type: "Point" as const,
      coordinates: [-75.69992065429688, 45.42509718349142, 100.1234567],
    },
  };

  const out = truncate(feat, { precision: 3, coordinates: 2 });

  t.deepEqual(out.geometry.coordinates, [-75.7, 45.425], "truncates coords");
  t.equal(out.id, 12345, "preserves id");
  t.deepEqual(out.bbox, [1, 2, 3, 4], "preserves bbox");
  t.notEqual(out.bbox, feat.bbox, "clones bbox without aliasing");
  t.deepEqual(
    out.extra,
    { source: "survey", weights: [10, 20] },
    "preserves foreign member"
  );
  t.notEqual(out.extra, feat.extra, "clones foreign member without aliasing");
  t.ok(out.properties.createdAt instanceof Date, "preserves Date instance");
  t.notEqual(out.properties.createdAt, createdAt, "clones Date instance");
  t.equal(
    out.properties.createdAt.getTime(),
    createdAt.getTime(),
    "preserves Date timestamp"
  );
  t.equal(out.properties.bigId, bigId, "preserves BigInt value");
  t.ok(out.properties.pattern instanceof RegExp, "preserves RegExp");
  t.notEqual(out.properties.pattern, feat.properties.pattern, "clones RegExp");
  t.ok(out.properties.bytes instanceof Uint8Array, "preserves Uint8Array");
  t.notEqual(out.properties.bytes, feat.properties.bytes, "clones Uint8Array");
  t.ok(out.properties.lookup instanceof Map, "preserves Map");
  t.notEqual(out.properties.lookup, feat.properties.lookup, "clones Map");
  t.ok(out.properties.unique instanceof Set, "preserves Set");
  t.notEqual(out.properties.unique, feat.properties.unique, "clones Set");

  // Verify zero aliasing on nested properties and foreign members
  out.properties.meta.tags.push("c");
  out.properties.meta.nested.count = 99;
  out.extra.weights.push(30);
  out.bbox![0] = 999;
  t.deepEqual(nestedMeta.tags, ["a", "b"], "caller nested array unmutated");
  t.equal(nestedMeta.nested.count, 1, "caller nested object unmutated");
  t.deepEqual(foreignObj.weights, [10, 20], "caller foreign member unmutated");
  t.equal(bbox[0], 1, "caller bbox unmutated");

  // properties: null preserved
  const nullPropsFeat: GeoJSON.Feature<GeoJSON.Point> = {
    type: "Feature",
    properties: null,
    geometry: { type: "Point", coordinates: [1.2345678, 2.3456789] },
  };
  const nullPropsOut = truncate(nullPropsFeat, { precision: 3 });
  t.equal(nullPropsOut.properties, null, "preserves properties: null");

  // Deeply frozen input works when mutate is false
  const frozenCoords = Object.freeze([1.2345678, 2.3456789, 3.456789]);
  const frozenGeom = Object.freeze({
    type: "Point" as const,
    coordinates: frozenCoords as unknown as number[],
  });
  const frozenProps = Object.freeze({ nested: Object.freeze({ a: 1 }) });
  const frozenFeat = Object.freeze({
    type: "Feature" as const,
    properties: frozenProps,
    geometry: frozenGeom,
  });
  const frozenOut = truncate(frozenFeat, { precision: 2, coordinates: 2 });
  t.deepEqual(
    frozenOut.geometry.coordinates,
    [1.23, 2.35],
    "deeply frozen GeoJSON succeeds when mutate: false"
  );
  t.notOk(Object.isFrozen(frozenOut), "output clone is not frozen");

  // __proto__ own property does not pollute prototype
  const protoProps = JSON.parse('{"__proto__": {"polluted": true}, "ok": 1}');
  const protoFeat = {
    type: "Feature" as const,
    properties: protoProps,
    geometry: { type: "Point" as const, coordinates: [1.1234567, 2.1234567] },
  };
  const protoOut = truncate(protoFeat, { precision: 2 });
  t.equal(
    ({} as Record<string, unknown>).polluted,
    undefined,
    "no global prototype pollution"
  );
  t.ok(
    Object.prototype.hasOwnProperty.call(protoOut.properties, "__proto__"),
    "preserves own __proto__ property safely"
  );

  // Circular properties object clones safely without stack overflow
  const cyclicProps: Record<string, unknown> = { name: "cycle" };
  cyclicProps.self = cyclicProps;
  const cyclicPropsFeat = point([1.2345678, 2.3456789], cyclicProps);
  const cyclicPropsOut = truncate(cyclicPropsFeat, { precision: 2 });
  t.notEqual(
    cyclicPropsOut.properties,
    cyclicProps,
    "cyclic properties cloned"
  );
  t.equal(
    cyclicPropsOut.properties.self,
    cyclicPropsOut.properties,
    "cyclic properties self-link preserved on clone"
  );

  // Empty RFC 7946 geometries
  const emptyGeoms: GeoJSON.Geometry[] = [
    { type: "Point", coordinates: [] },
    { type: "MultiPoint", coordinates: [] },
    { type: "LineString", coordinates: [] },
    { type: "MultiLineString", coordinates: [] },
    { type: "Polygon", coordinates: [] },
    { type: "MultiPolygon", coordinates: [] },
    { type: "GeometryCollection", geometries: [] },
  ];
  for (const g of emptyGeoms) {
    t.deepEqual(truncate(g), g, `empty ${g.type} (mutate: false)`);
    const clonedForMutate = JSON.parse(JSON.stringify(g)) as GeoJSON.Geometry;
    t.deepEqual(
      truncate(clonedForMutate, { mutate: true }),
      g,
      `empty ${g.type} (mutate: true)`
    );
  }
  t.end();
});

test("turf-truncate - nested GeometryCollection, null geometries, DAG vs cycle", (t) => {
  // Depth-6 nested GeometryCollection
  let nested: GeoJSON.Geometry = {
    type: "Point",
    coordinates: [1.23456789, 2.34567891, 3.45678912],
  };
  for (let d = 0; d < 6; d++) {
    nested = { type: "GeometryCollection", geometries: [nested] };
  }
  const nestedOut = truncate(nested, { precision: 3, coordinates: 2 });
  let cursor: GeoJSON.Geometry = nestedOut;
  for (let d = 0; d < 6; d++) {
    t.equal(cursor.type, "GeometryCollection", `depth ${d} preserved`);
    cursor = (cursor as GeoJSON.GeometryCollection).geometries[0];
  }
  t.deepEqual(
    (cursor as GeoJSON.Point).coordinates,
    [1.235, 2.346],
    "depth-6 nested GeometryCollection leaf truncated"
  );

  // Deep nesting (depth 500) verifies iterative traversal without recursion overflow
  let deep: GeoJSON.Geometry = {
    type: "Point",
    coordinates: [10.987654321, -20.123456789],
  };
  for (let d = 0; d < 500; d++) {
    deep = { type: "GeometryCollection", geometries: [deep] };
  }
  const deepOut = truncate(deep, { precision: 4 });
  let deepCursor: GeoJSON.Geometry = deepOut;
  for (let d = 0; d < 500; d++) {
    deepCursor = (deepCursor as GeoJSON.GeometryCollection).geometries[0];
  }
  t.deepEqual(
    (deepCursor as GeoJSON.Point).coordinates,
    [10.9877, -20.1235],
    "depth-500 nested GeometryCollection truncated iteratively"
  );

  // Feature(null) and FeatureCollection containing Feature(null)
  const nullFeat: GeoJSON.Feature = {
    type: "Feature",
    id: "null-geom",
    properties: { tag: "unlocated" },
    geometry: null as unknown as GeoJSON.Geometry,
  };
  const nullFeatOut = truncate(nullFeat, { precision: 3 });
  t.deepEqual(nullFeatOut, nullFeat, "Feature(null) preserved (mutate: false)");
  t.notEqual(nullFeatOut, nullFeat, "Feature(null) cloned");
  t.equal(
    truncate(nullFeat, { precision: 3, mutate: true }),
    nullFeat,
    "Feature(null) preserved (mutate: true)"
  );

  const mixedFC: GeoJSON.FeatureCollection = {
    type: "FeatureCollection",
    features: [nullFeat, point([1.2345678, 2.3456789])],
  };
  const mixedFCOut = truncate(mixedFC, { precision: 3 });
  t.equal(mixedFCOut.features[0].geometry, null, "FC keeps null geometry");
  t.deepEqual(
    (mixedFCOut.features[1].geometry as GeoJSON.Point).coordinates,
    [1.235, 2.346],
    "FC truncates located sibling"
  );

  // GeometryCollection containing null elements
  const gcWithNull = {
    type: "GeometryCollection" as const,
    geometries: [
      null as unknown as GeoJSON.Geometry,
      { type: "Point" as const, coordinates: [1.2345678, 2.3456789] },
      null as unknown as GeoJSON.Geometry,
    ],
  };
  const gcWithNullOut = truncate(gcWithNull, { precision: 2 });
  t.equal(gcWithNullOut.geometries[0], null, "GC preserves leading null");
  t.deepEqual(
    (gcWithNullOut.geometries[1] as GeoJSON.Point).coordinates,
    [1.23, 2.35],
    "GC truncates non-null sibling"
  );
  t.equal(gcWithNullOut.geometries[2], null, "GC preserves trailing null");

  // DAG-shared geometries: independent clones on mutate:false, single mutation on mutate:true
  const sharedPt: GeoJSON.Point = {
    type: "Point",
    coordinates: [1.2345678, 2.3456789, 3.456789],
  };
  const sharedSubGC: GeoJSON.GeometryCollection = {
    type: "GeometryCollection",
    geometries: [sharedPt],
  };
  const dagGC: GeoJSON.GeometryCollection = {
    type: "GeometryCollection",
    geometries: [sharedSubGC, sharedSubGC, sharedPt],
  };

  const dagOut = truncate(dagGC, { precision: 3, coordinates: 2 });
  t.notEqual(
    dagOut.geometries[0],
    dagOut.geometries[1],
    "DAG sub-collections cloned independently"
  );
  const ptA = (dagOut.geometries[0] as GeoJSON.GeometryCollection)
    .geometries[0] as GeoJSON.Point;
  const ptB = (dagOut.geometries[1] as GeoJSON.GeometryCollection)
    .geometries[0] as GeoJSON.Point;
  const ptC = dagOut.geometries[2] as GeoJSON.Point;
  t.notEqual(ptA, ptB, "DAG shared point cloned independently");
  t.notEqual(ptA.coordinates, ptC.coordinates, "DAG coordinates not aliased");
  t.deepEqual(ptA.coordinates, [1.235, 2.346], "DAG branch A truncated");
  t.deepEqual(ptB.coordinates, [1.235, 2.346], "DAG branch B truncated");
  t.deepEqual(ptC.coordinates, [1.235, 2.346], "DAG branch C truncated");
  t.deepEqual(
    sharedPt.coordinates,
    [1.2345678, 2.3456789, 3.456789],
    "DAG mutate:false preserves caller input"
  );

  truncate(dagGC, { precision: 3, coordinates: 2, mutate: true });
  t.deepEqual(
    sharedPt.coordinates,
    [1.235, 2.346],
    "DAG mutate:true truncates shared point cleanly"
  );

  // Cyclic GeometryCollection throws cleanly (self-cycle and 2-node cycle)
  const siblingBeforeCycle: GeoJSON.Point = {
    type: "Point",
    coordinates: [9.8765432, 8.7654321],
  };
  const selfCycle: GeoJSON.GeometryCollection = {
    type: "GeometryCollection",
    geometries: [siblingBeforeCycle],
  };
  selfCycle.geometries.push(selfCycle);

  t.throws(
    () => truncate(selfCycle, { precision: 2 }),
    /circular/i,
    "rejects self-cyclic GeometryCollection (mutate: false)"
  );
  t.throws(
    () => truncate(selfCycle, { precision: 2, mutate: true }),
    /circular/i,
    "rejects self-cyclic GeometryCollection (mutate: true)"
  );
  t.deepEqual(
    siblingBeforeCycle.coordinates,
    [9.8765432, 8.7654321],
    "atomic mutate leaves sibling untouched when cycle detected"
  );

  const gcA: GeoJSON.GeometryCollection = {
    type: "GeometryCollection",
    geometries: [],
  };
  const gcB: GeoJSON.GeometryCollection = {
    type: "GeometryCollection",
    geometries: [gcA],
  };
  gcA.geometries.push(gcB);
  t.throws(
    () => truncate(gcA, { precision: 2 }),
    /circular/i,
    "rejects 2-node cyclic GeometryCollection"
  );
  t.end();
});

test("turf-truncate - exact Dekker and BigInt rounding prevents double-rounding and drift", (t) => {
  // Exact 1- and 2-decimal WGS84 coordinates at precision 14 & 15 ([2^51, 2^52))
  t.deepEqual(
    truncate(point([35.7, 37.77]), { precision: 14 }).geometry.coordinates,
    [35.7, 37.77],
    "precision 14 preserves exact [35.7, 37.77]"
  );
  t.deepEqual(
    truncate(point([-4.1, 4.4]), { precision: 15 }).geometry.coordinates,
    [-4.1, 4.4],
    "precision 15 preserves exact [-4.1, 4.4]"
  );
  t.equal(
    truncate(point([40.7127753123, 0]), { precision: 14 }).geometry
      .coordinates[0],
    40.7127753123,
    "precision 14 preserves exact 10-decimal NYC latitude"
  );

  // Full 1-decimal WGS84 sweep in [-180, 180] at precision 14
  let corruptedOneDec = 0;
  for (let k = -1800; k <= 1800; k++) {
    const v = k / 10;
    if (
      truncate(point([v, 0]), { precision: 14 }).geometry.coordinates[0] !== v
    ) {
      corruptedOneDec++;
    }
  }
  t.equal(
    corruptedOneDec,
    0,
    "precision 14 preserves all 3,601 1-decimal coords in [-180, 180]"
  );

  // Distinct exact 14-decimal coordinates must not collapse onto each other
  t.deepEqual(
    truncate(point([35.7, 35.70000000000001]), { precision: 14 }).geometry
      .coordinates,
    [35.7, 35.70000000000001],
    "precision 14 keeps distinct exact 14-decimal coordinates distinct"
  );

  // [2^50, 2^51) double-rounding at precision 13 & WebMercator half-circ at precision 8
  t.equal(
    truncate(point([120.00000000000004, 0]), { precision: 13 }).geometry
      .coordinates[0],
    120,
    "precision 13 rounds 120.00000000000004 (exact frac 0.4263 < 0.5) down to 120"
  );
  t.equal(
    truncate(point([20037508.342789244, 0]), { precision: 8 }).geometry
      .coordinates[0],
    20037508.34278924,
    "precision 8 rounds WebMercator half-circumference without double-rounding"
  );

  // Exact [2^52, 2^53) half-tie boundaries (hi integer, lo === +-0.5)
  t.deepEqual(
    truncate(point([562949953421312.25, -562949953421312.25]), {
      precision: 1,
    }).geometry.coordinates,
    [5629499534213123 / 10, -5629499534213122 / 10],
    "Dekker exact half-towards-+Infinity at [2^52, 2^53) lo=+0.5 and lo=-0.5"
  );
  t.equal(
    truncate(point([-562949953421312.75, 0]), { precision: 1 }).geometry
      .coordinates[0],
    -5629499534213127 / 10,
    "Dekker exact half-towards-+Infinity for negative hi even with lo=+0.5"
  );

  // Multi-step idempotence on WebMercator/UTM (p=9), WGS84 -4.45 (p=15), and p=4
  let wmPt = point([-4474781.86806001, 0]);
  for (let step = 0; step < 4; step++) {
    wmPt = truncate(wmPt, { precision: 9 });
    t.equal(
      wmPt.geometry.coordinates[0],
      -4474781.86806001,
      `WebMercator p=9 call ${step + 1} stays unchanged`
    );
  }
  const p4r1 = truncate(point([-281834204021.59644, 0]), { precision: 4 })
    .geometry.coordinates[0];
  const p4r2 = truncate(point([p4r1, 0]), { precision: 4 }).geometry
    .coordinates[0];
  t.equal(p4r1, p4r2, "precision 4 idempotent in [2^51, 2^52)");

  let p15Bad = 0;
  for (let i = 0; i < 200; i++) {
    const v = Number("-4.45000000000" + String(i).padStart(4, "0"));
    const r1 = truncate(point([v, 0]), { precision: 15 }).geometry
      .coordinates[0];
    const r2 = truncate(point([r1, 0]), { precision: 15 }).geometry
      .coordinates[0];
    if (r1 !== v || r2 !== r1) p15Bad++;
  }
  t.equal(
    p15Bad,
    0,
    "precision 15 exact-decimal preservation & idempotence near -4.45"
  );

  // High-precision p >= 23 exact dyadic BigInt rounding (including subnormals)
  t.equal(
    truncate(point([3.5e-8, 0]), { precision: 23 }).geometry.coordinates[0],
    3.5e-8,
    "precision 23 preserves exact 3.5e-8"
  );
  t.equal(
    truncate(point([5e-24, 0]), { precision: 23 }).geometry.coordinates[0],
    0,
    "precision 23 rounds 5e-24 (< 0.5 * 10^-23 in float64) to 0"
  );
  t.deepEqual(
    truncate(point([2.9744488384957534e-9, -1.2534703553222996e-9]), {
      precision: 24,
    }).geometry.coordinates,
    [2.974448838495753e-9, -1.2534703553223e-9],
    "precision 24 matches exact rational rounding without double-rounding"
  );
  t.deepEqual(
    truncate(point([5e-324, 1e-323]), { precision: 323 }).geometry.coordinates,
    [0, 1e-323],
    "precision 323 subnormal rounding matches exact rational rounding"
  );

  // Negative precision p <= -1 exact dyadic BigInt rounding & idempotence
  let negP2Fail = 0;
  for (let i = 0; i <= 200; i++) {
    for (const sgn of [1, -1]) {
      const v = sgn * (3e17 + i * 64);
      const r1 = truncate(point([v, 0]), { precision: -2 }).geometry
        .coordinates[0];
      const r2 = truncate(point([r1, 0]), { precision: -2 }).geometry
        .coordinates[0];
      if (!Object.is(r1, r2)) negP2Fail++;
    }
  }
  t.equal(negP2Fail, 0, "precision -2 idempotent near +-3e17");

  t.equal(
    truncate(point([-1.5e23, 0]), { precision: -23 }).geometry.coordinates[0],
    -2e23,
    "precision -23 rounds -1.5e23 (< -1.5 * 10^23 in float64) to -2e23"
  );
  t.equal(
    truncate(point([-5e307, 0]), { precision: -308 }).geometry.coordinates[0],
    -1e308,
    "precision -308 rounds -5e307 (< -0.5 * 10^308 in float64) to -1e308"
  );
  for (const p of [-308, -307, -293, -292]) {
    const out = truncate(point([Number.MAX_VALUE, -Number.MAX_VALUE]), {
      precision: p,
    }).geometry.coordinates;
    const out2 = truncate(point(out), { precision: p }).geometry.coordinates;
    t.ok(
      Number.isFinite(out[0]) && Number.isFinite(out[1]),
      `precision ${p} keeps +-Number.MAX_VALUE finite`
    );
    t.deepEqual(
      out2,
      out,
      `precision ${p} is idempotent on +-Number.MAX_VALUE`
    );
  }

  // Fast-path (< 2^50) 0-bit parity with upstream decimal midpoints
  t.deepEqual(
    truncate(point([0.15, 123.4567895]), { precision: 1 }).geometry.coordinates,
    [0.2, 123.5],
    "fast path preserves upstream decimal midpoint rounding at p=1"
  );
  t.equal(
    truncate(point([123.4567895, 0]), { precision: 6 }).geometry.coordinates[0],
    123.45679,
    "fast path preserves upstream decimal midpoint rounding at p=6"
  );
  t.end();
});

test("turf-truncate - exact rounding in [2^45, 2^50) eliminates double-rounding cliff (C86-F1)", (t) => {
  // Positive-precision non-midpoint coordinates right below 2^50 (WGS84 & WebMercator)
  const posCases: Array<[number, number, number, string]> = [
    [
      9.999999999996454,
      14,
      9.99999999999645,
      "WGS84 lat ~10 deg at p=14 (exact frac +0.439) rounds down",
    ],
    [
      -99.99999999997306,
      13,
      -99.9999999999731,
      "WGS84 lon ~-100 deg at p=13 (exact frac -0.562) rounds away from 0",
    ],
    [
      -9999999.999996426,
      8,
      -9999999.99999643,
      "WebMercator -10,000 km at p=8 (exact frac -0.558) rounds away from 0",
    ],
    [
      999999.9999997684,
      9,
      999999.999999768,
      "WebMercator +1,000 km at p=9 (exact frac +0.450) rounds down",
    ],
    [
      112589990684262.34,
      1,
      112589990684262.3,
      "p=1 right below 2^50 (exact frac +0.4375) rounds down",
    ],
    [
      28147497671075.547,
      1,
      28147497671075.5,
      "p=1 in [2^48, 2^49) (exact frac +0.46875) rounds down",
    ],
    [
      7036874417776.449,
      1,
      7036874417776.4,
      "p=1 in [2^46, 2^47) (exact frac +0.4921875) rounds down",
    ],
    [
      3518437.2088932497,
      7,
      3518437.2088932,
      "WebMercator at p=7 right above 2^45 (exact frac +0.4974) rounds down",
    ],
  ];
  for (const [val, precision, expected, label] of posCases) {
    const out = truncate(point([val, 0]), { precision }).geometry
      .coordinates[0];
    t.equal(out, expected, label);
    t.equal(
      truncate(point([out, 0]), { precision }).geometry.coordinates[0],
      out,
      `${label} (idempotent)`
    );
  }

  // Negative-precision double-rounding in [2^45, 2^50) routed to exact BigInt
  const negCases: Array<[number, number, number, string]> = [
    [
      5.6294995342254744e16,
      -2,
      5.62949953422547e16,
      "p=-2 in [2^49, 2^50) (exact frac +0.44) rounds down",
    ],
    [
      -5.6294995342254656e17,
      -3,
      -5.62949953422547e17,
      "p=-3 in [2^49, 2^50) (exact frac -0.56) rounds away from 0",
    ],
    [
      2.814749767105545e20,
      -6,
      2.81474976710554e20,
      "p=-6 in [2^48, 2^49) (exact frac +0.4847) rounds down",
    ],
    [
      7.03687441775635e23,
      -10,
      7.0368744177563e23,
      "p=-10 in [2^45, 2^46) (exact frac +0.4978) rounds down",
    ],
    [
      1.1258999068425214e29,
      -14,
      1.125899906842521e29,
      "p=-14 right below 2^50 (exact frac +0.4376) rounds down",
    ],
    [
      -5.629499534225486e36,
      -22,
      -5.62949953422549e36,
      "p=-22 in [2^49, 2^50) (exact frac -0.5517) rounds away from 0",
    ],
  ];
  for (const [val, precision, expected, label] of negCases) {
    const out = truncate(point([val, 0]), { precision }).geometry
      .coordinates[0];
    t.equal(out, expected, label);
    t.equal(
      truncate(point([out, 0]), { precision }).geometry.coordinates[0],
      out,
      `${label} (idempotent)`
    );
  }

  // Upstream 0-bit fast-path parity across full WGS84 p=0..11 and WebMercator p=0..6
  t.equal(
    truncate(point([179.000000000035, 0]), { precision: 11 }).geometry
      .coordinates[0],
    179.00000000004,
    "WGS84 p=11 near +-180 deg preserves upstream fast-path midpoint parity"
  );
  t.equal(
    truncate(point([18000000.0000005, 0]), { precision: 6 }).geometry
      .coordinates[0],
    18000000.000001,
    "WebMercator default p=6 near +-20,037 km preserves upstream fast-path midpoint parity"
  );

  // Idempotence and monotonicity across +-2^45, +-2^50, and +-2^53 boundaries
  const buf = new ArrayBuffer(8);
  const f64 = new Float64Array(buf);
  const u64 = new BigUint64Array(buf);
  const stepUlp = (x: number, delta: number): number => {
    f64[0] = x;
    const bits = u64[0];
    u64[0] = x >= 0 ? bits + BigInt(delta) : bits - BigInt(delta);
    return f64[0];
  };

  let boundaryIdempFail = 0;
  let boundaryMonoFail = 0;
  const scales = [2 ** 45, 2 ** 50, 2 ** 53];
  for (const precision of [1, 8, 9, 13, 14, 22, -1, -2, -6, -14, -22]) {
    const mult = Math.pow(10, Math.abs(precision));
    for (const s of scales) {
      const anchorMag = precision > 0 ? s / mult : s * mult;
      for (const sgn of [1, -1]) {
        const base = sgn * anchorMag;
        const vals: number[] = [];
        for (let d = -8; d <= 8; d++) {
          const v = stepUlp(base, d);
          if (Number.isFinite(v)) vals.push(v);
        }
        vals.sort((a, b) => a - b);
        let prev = -Infinity;
        for (const v of vals) {
          const r1 = truncate(point([v, 0]), { precision }).geometry
            .coordinates[0];
          const r2 = truncate(point([r1, 0]), { precision }).geometry
            .coordinates[0];
          if (!Object.is(r1, r2)) boundaryIdempFail++;
          if (r1 < prev) boundaryMonoFail++;
          prev = r1;
        }
      }
    }
  }
  t.equal(
    boundaryIdempFail,
    0,
    "idempotent across +-2^45, +-2^50, and +-2^53 for positive and negative precisions"
  );
  t.equal(
    boundaryMonoFail,
    0,
    "monotonic across +-2^45, +-2^50, and +-2^53 for positive and negative precisions"
  );
  t.end();
});
