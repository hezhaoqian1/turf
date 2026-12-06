import test from "tape";
import { glob } from "glob";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { point, feature, featureCollection } from "@turf/helpers";
import { voronoi } from "./index.js";
import { BBox, FeatureCollection, Point, Polygon } from "geojson";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function assertDenseValidPolygons(
  t: test.Test,
  fc: FeatureCollection<Polygon>,
  expectedLength: number,
  label: string
) {
  t.equal(fc.type, "FeatureCollection", `${label}: FeatureCollection`);
  t.equal(fc.features.length, expectedLength, `${label}: expected length`);
  let holes = 0;
  for (let i = 0; i < fc.features.length; i++) {
    if (!(i in fc.features) || fc.features[i] == null) {
      holes++;
      continue;
    }
    const ring = fc.features[i].geometry.coordinates[0];
    t.ok(ring.length >= 4, `${label}: cell[${i}] has >= 4 positions`);
    t.deepEqual(
      ring[0],
      ring[ring.length - 1],
      `${label}: cell[${i}] ring closed`
    );
  }
  t.equal(holes, 0, `${label}: zero sparse/null holes`);
  const parsed = JSON.parse(JSON.stringify(fc)) as { features: unknown[] };
  t.ok(
    parsed.features.every((f) => f !== null),
    `${label}: no null entries after JSON round-trip`
  );
}

test("turf-voronoi", (t) => {
  glob
    .sync(path.join(__dirname, "test", "in", "*.json"))
    .forEach((filepath) => {
      const { name } = path.parse(filepath);
      const geojson = loadJsonFileSync(filepath) as FeatureCollection<Point>;
      const results = voronoi(geojson, { bbox: geojson.bbox });

      const out = filepath.replace(
        path.join("test", "in"),
        path.join("test", "out")
      );
      if (process.env.REGEN) writeJsonFileSync(out, results);
      t.deepEqual(results, loadJsonFileSync(out), name);
    });
  t.end();
});

test("turf-voronoi -- VORONOI-1 dense features without sparse holes", (t) => {
  // Exact duplicate points (2 of 3)
  const dup3 = voronoi(
    featureCollection([
      point([2, 2], { a: 1 }),
      point([2, 2], { a: 2 }),
      point([8, 8], { a: 3 }),
    ]),
    { bbox: [0, 0, 10, 10] }
  );
  assertDenseValidPolygons(t, dup3, 2, "exact duplicate (2 of 3)");
  t.ok(
    dup3.features.some((f) => f.properties?.a === 3),
    "exact duplicate (2 of 3): unique site properties retained"
  );

  // Exact duplicate points (2 of 4)
  const dup4 = voronoi(
    featureCollection([
      point([0, 0]),
      point([0, 0]),
      point([2, 0]),
      point([1, 2]),
    ]),
    { bbox: [-1, -1, 3, 3] }
  );
  assertDenseValidPolygons(t, dup4, 3, "exact duplicate (2 of 4)");

  // All identical points
  const allSame = voronoi(
    featureCollection([point([1, 1]), point([1, 1]), point([1, 1])]),
    { bbox: [0, 0, 2, 2] }
  );
  assertDenseValidPolygons(t, allSame, 1, "all identical points");

  // 3D points sharing (lon, lat) with distinct z
  const dup3d = voronoi(
    featureCollection([
      point([2, 2, 10], { id: "low" }),
      point([2, 2, 500], { id: "high" }),
      point([8, 8, 20], { id: "other" }),
    ]),
    { bbox: [0, 0, 10, 10] }
  );
  assertDenseValidPolygons(t, dup3d, 2, "3D duplicate (lon,lat)");

  // Near-duplicate points within d3-voronoi 1e-6 rounding grid
  const nearDup = voronoi(
    featureCollection([
      point([1, 1]),
      point([1 + 4e-7, 1]),
      point([3, 1]),
      point([2, 3]),
    ]),
    { bbox: [0, 0, 4, 4] }
  );
  assertDenseValidPolygons(t, nearDup, 3, "near-duplicate 4e-7 deg");

  // Single point far outside bbox
  const oneOut = voronoi(
    featureCollection([point([1, 1]), point([2, 2]), point([100, 100])]),
    { bbox: [0, 0, 3, 3] }
  );
  assertDenseValidPolygons(t, oneOut, 2, "1 point far outside bbox");

  // All points outside bbox (nearest covers extent)
  const allOut = voronoi(
    featureCollection([
      point([100, 100], { id: "near" }),
      point([200, 200], { id: "far" }),
    ]),
    { bbox: [0, 0, 3, 3] }
  );
  assertDenseValidPolygons(t, allOut, 1, "all points outside bbox");
  t.equal(
    allOut.features[0]?.properties?.id,
    "near",
    "all points outside bbox: nearest site wins"
  );

  // Two points outside bbox whose bisector intersects bbox
  const splitOut = voronoi(
    featureCollection([point([-10, 1.5]), point([13, 1.5])]),
    { bbox: [0, 0, 3, 3] }
  );
  assertDenseValidPolygons(t, splitOut, 2, "bisector crosses bbox");

  t.end();
});

test("turf-voronoi -- VORONOI-2 6D bbox normalization and input validation", (t) => {
  const fc3 = featureCollection([
    point([2, 2], { id: 1 }),
    point([8, 2], { id: 2 }),
    point([5, 8], { id: 3 }),
  ]);
  const expected4d = voronoi(fc3, { bbox: [0, 0, 10, 10] });

  // Valid RFC 7946 6D bboxes
  t.deepEqual(
    voronoi(fc3, { bbox: [0, 0, -100, 10, 10, 500] }),
    expected4d,
    "6D bbox with negative minZ matches 4D bbox"
  );
  t.deepEqual(
    voronoi(fc3, { bbox: [0, 0, 50, 10, 10, 500] }),
    expected4d,
    "6D bbox with positive minZ matches 4D bbox"
  );
  t.deepEqual(
    voronoi(fc3, { bbox: [0, 0, 25, 10, 10, 25] }),
    expected4d,
    "6D bbox with equal minZ/maxZ matches 4D bbox"
  );

  // Invalid bbox lengths
  const badLengthBboxes: unknown[] = [
    [],
    [0, 0],
    [0, 0, 10],
    [0, 0, 10, 10, 20],
    [0, 0, 0, 10, 10, 10, 20],
  ];
  for (const bbox of badLengthBboxes) {
    t.throws(
      () => voronoi(fc3, { bbox: bbox as BBox }),
      /bbox is invalid/,
      `rejects bbox of length ${(bbox as unknown[]).length}`
    );
  }

  // Non-array bboxes
  const nonArrayBboxes: unknown[] = [null, false, 0, "", 123, "0,0,10,10", {}];
  for (const bbox of nonArrayBboxes) {
    t.throws(
      () => voronoi(fc3, { bbox: bbox as BBox }),
      /bbox is invalid/,
      `rejects non-array bbox ${JSON.stringify(bbox)}`
    );
  }

  // Non-finite / sparse / non-numeric bbox entries
  const sparseBbox: unknown[] = [0, 0, 10, 10];
  delete sparseBbox[2];
  const nonFiniteBboxes: unknown[] = [
    [NaN, 0, 10, 10],
    [0, Infinity, 10, 10],
    [0, 0, -Infinity, 10],
    [0, 0, 10, NaN],
    [0, 0, NaN, 10, 10, 500],
    [0, 0, 0, 10, 10, Infinity],
    ["0", 0, 10, 10],
    sparseBbox,
  ];
  for (const bbox of nonFiniteBboxes) {
    t.throws(
      () => voronoi(fc3, { bbox: bbox as BBox }),
      /bbox is invalid/,
      `rejects non-finite/malformed bbox ${String(bbox)}`
    );
  }

  // Degenerate, inverted, antimeridian, and overflowing bboxes
  const degenerateBboxes: BBox[] = [
    [5, 0, 5, 10],
    [0, 5, 10, 5],
    [5, 5, 5, 5],
    [10, 0, 0, 10],
    [0, 10, 10, 0],
    [170, -10, -170, 10],
    [10, 0, 0, 0, 10, 100],
    [0, 10, 0, 10, 0, 100],
    [-1e308, 0, 1e308, 10],
  ];
  for (const bbox of degenerateBboxes) {
    t.throws(
      () => voronoi(fc3, { bbox }),
      /bbox is invalid/,
      `rejects degenerate/inverted bbox ${JSON.stringify(bbox)}`
    );
  }

  // Empty FC still validates bbox
  t.throws(
    () => voronoi(featureCollection([]), { bbox: [5, 0, 5, 10] }),
    /bbox is invalid/,
    "validates bbox even for empty FeatureCollection"
  );

  // Non-finite & malformed point coordinates
  const badCoords: unknown[] = [
    [NaN, 5],
    [5, NaN],
    [Infinity, 5],
    [5, -Infinity],
    [5],
    [],
    ["1", "2"],
    null,
  ];
  for (const coords of badCoords) {
    const badFc = {
      type: "FeatureCollection",
      features: [
        point([2, 2]),
        point([8, 2]),
        {
          type: "Feature",
          properties: {},
          geometry: { type: "Point", coordinates: coords },
        },
      ],
    } as unknown as FeatureCollection<Point>;
    t.throws(
      () => voronoi(badFc, { bbox: [0, 0, 10, 10] }),
      /finite coordinates/,
      `rejects invalid point coordinates ${String(coords)}`
    );
  }

  // Missing / invalid points & options
  t.throws(
    () => voronoi(null as unknown as FeatureCollection<Point>),
    /points is required/,
    "rejects null points"
  );
  t.throws(
    () =>
      voronoi({
        type: "FeatureCollection",
      } as unknown as FeatureCollection<Point>),
    /FeatureCollection required/,
    "rejects FeatureCollection without features array"
  );
  t.throws(
    () =>
      voronoi(
        featureCollection([
          point([1, 1]),
          feature(null) as unknown as ReturnType<typeof point>,
        ]),
        { bbox: [0, 0, 10, 10] }
      ),
    /Feature with geometry required/,
    "rejects null geometry feature"
  );

  t.doesNotThrow(
    () => voronoi(fc3, null as unknown as { bbox?: BBox }),
    "accepts options: null"
  );
  t.doesNotThrow(
    () => voronoi(fc3, { bbox: undefined }),
    "accepts options.bbox: undefined"
  );
  for (const badOpts of [false, 0, "", [], "bad", 42]) {
    t.throws(
      () => voronoi(fc3, badOpts as unknown as { bbox?: BBox }),
      /options is invalid/,
      `rejects invalid options ${JSON.stringify(badOpts)}`
    );
  }

  t.end();
});

test("turf-voronoi -- VORONOI-3 default bbox and JSDoc accuracy", (t) => {
  const single = voronoi(featureCollection([point([0, 0])]));
  assertDenseValidPolygons(t, single, 1, "default bbox single point");
  t.deepEqual(
    single.features[0].geometry.coordinates[0],
    [
      [-180, -85],
      [-180, 85],
      [180, 85],
      [180, -85],
      [-180, -85],
    ],
    "default bbox covers [-180, -85, 180, 85]"
  );

  const src = fs.readFileSync(path.join(__dirname, "index.ts"), "utf8");
  t.ok(
    src.includes("[options.bbox=[-180, -85, 180, 85]]"),
    "JSDoc documents default bbox [-180, -85, 180, 85]"
  );
  t.notOk(
    src.includes("[-180, -85, 180, -85]"),
    "JSDoc does not contain [-180, -85, 180, -85] typo"
  );
  t.end();
});

test("turf-voronoi -- valid edge cases and immutability", (t) => {
  // Empty FC
  const empty = voronoi(featureCollection([]), { bbox: [0, 0, 10, 10] });
  t.deepEqual(empty, featureCollection([]), "empty FC yields empty FC");

  // Collinear horizontal, vertical, diagonal
  const horiz = voronoi(
    featureCollection([point([1, 5]), point([5, 5]), point([9, 5])]),
    { bbox: [0, 0, 10, 10] }
  );
  assertDenseValidPolygons(t, horiz, 3, "collinear horizontal");

  const vert = voronoi(
    featureCollection([point([5, 1]), point([5, 5]), point([5, 9])]),
    { bbox: [0, 0, 10, 10] }
  );
  assertDenseValidPolygons(t, vert, 3, "collinear vertical");

  const diag = voronoi(
    featureCollection([point([1, 1]), point([5, 5]), point([9, 9])]),
    { bbox: [0, 0, 10, 10] }
  );
  assertDenseValidPolygons(t, diag, 3, "collinear diagonal");

  // Points on bbox corners and edges
  const corners = voronoi(
    featureCollection([
      point([0, 0]),
      point([10, 0]),
      point([10, 10]),
      point([0, 10]),
    ]),
    { bbox: [0, 0, 10, 10] }
  );
  assertDenseValidPolygons(t, corners, 4, "bbox corners");

  // properties: null on input points
  const nullProps = voronoi(
    {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: null,
          geometry: { type: "Point", coordinates: [2, 2] },
        },
        {
          type: "Feature",
          properties: null,
          geometry: { type: "Point", coordinates: [8, 8] },
        },
      ],
    },
    { bbox: [0, 0, 10, 10] }
  );
  assertDenseValidPolygons(t, nullProps, 2, "properties: null");
  t.deepEqual(nullProps.features[0].properties, {}, "null properties cloned");

  // Input immutability & output vertex isolation
  const bbox: BBox = [0, 0, 10, 10];
  const input = featureCollection([
    point([2, 5], { meta: { count: 1 } }),
    point([8, 5], { meta: { count: 2 } }),
  ]);
  const snapshot = JSON.stringify(input);
  const res = voronoi(input, { bbox });
  assertDenseValidPolygons(t, res, 2, "immutability case");

  // Mutate output properties and vertex coordinates
  (res.features[0].properties as { meta: { count: number } }).meta.count = 999;
  const ring0 = res.features[0].geometry.coordinates[0];
  const ring1Before = JSON.stringify(res.features[1].geometry.coordinates[0]);
  const closingBefore = ring0[ring0.length - 1][0];
  ring0[0][0] = -999;

  t.equal(
    ring0[ring0.length - 1][0],
    closingBefore,
    "mutating ring[0] does not mutate closing vertex"
  );

  // Also mutate shared bisector vertices (x === 5)
  for (const pos of ring0) {
    if (pos[0] === 5) pos[0] = 777;
  }

  t.equal(JSON.stringify(input), snapshot, "input FeatureCollection untouched");
  t.deepEqual(bbox, [0, 0, 10, 10], "input bbox untouched");
  t.equal(
    JSON.stringify(res.features[1].geometry.coordinates[0]),
    ring1Before,
    "mutating cell 0 shared vertices does not mutate cell 1"
  );

  t.end();
});
