import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { truncate } from "@turf/truncate";
import { featureCollection, point, lineString } from "@turf/helpers";
import { lineSlice } from "./index.js";
import { Feature, FeatureCollection, LineString, Point } from "geojson";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

const fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename) as FeatureCollection,
  };
});

test("turf-line-slice", (t) => {
  for (const { filename, geojson, name } of fixtures) {
    const [linestring, start, stop] = geojson.features as [
      Feature<LineString>,
      Feature<Point>,
      Feature<Point>,
    ];
    const sliced = truncate(lineSlice(start, stop, linestring));
    sliced.properties!["stroke"] = "#f0f";
    sliced.properties!["stroke-width"] = 6;
    const results = featureCollection(geojson.features);
    results.features.push(sliced);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEquals(results, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

test("turf-nearest-point-on-line -- issue 2023", (t) => {
  const ptStart = point([3.69140625, 51.72702815704774]);
  const ptEnd = point([0.31936718356317106, 47.93913163509963]);
  const line = lineString([
    [3.69140625, 51.72702815704774],
    [-5.3173828125, 41.60722821271717],
  ]);

  const slice = lineSlice(ptStart, ptEnd, line);

  t.deepEqual(
    truncate(slice, { precision: 8 }).geometry.coordinates,
    [
      [3.69140625, 51.72702816],
      [-0.03079923, 48.08596086],
    ],
    "slice should be [[3.69140625, 51.72702816], [-0.03079923, 48.08596086]]"
  );
  t.end();
});

test("issue 2946 - lineSlice didn't introduce duplicate points", (t) => {
  // Test case copied from https://github.com/Turfjs/turf/issues/2946
  // Values rounded to lower precision for realism. Same behaviour as
  // originally reported though.
  const startPt = point([2, 0]);
  const endPt = point([2, 2]);
  const line = lineString([
    [2.999848, 0.000152],
    [2, -1],
    [2, 2],
  ]);

  const r1 = lineSlice(startPt, endPt, line);
  t.equal(
    r1.geometry.coordinates.length,
    2,
    "Two points only in the linestring"
  );

  // This part of the issue report should have already been fixed by the
  // recent PR #2940.
  t.doesNotThrow(() => {
    const r2 = lineSlice(startPt, endPt, r1);
  }, "Does not throw when called again on first result");

  t.end();
});

test("turf-line-slice -- interior vertex deduplication and degenerate slices", (t) => {
  const line3 = lineString([
    [0, 0],
    [5, 0],
    [10, 0],
  ]);
  t.deepEqual(lineSlice([0, 0], [5, 0], line3).geometry.coordinates, [
    [0, 0],
    [5, 0],
  ]);
  t.deepEqual(lineSlice([5, 0], [0, 0], line3).geometry.coordinates, [
    [0, 0],
    [5, 0],
  ]);
  const ring = lineString([
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ]);
  t.deepEqual(lineSlice([10, 0], [0, 10], ring).geometry.coordinates, [
    [10, 0],
    [10, 10],
    [0, 10],
  ]);
  const trailingDup = lineString([
    [0, 0],
    [5, 0],
    [10, 0],
    [10, 0],
  ]);
  t.equal(
    lineSlice([2, 0], [10, 0], trailingDup).geometry.coordinates.length,
    3
  );
  const leadingDup = lineString([
    [0, 0],
    [0, 0],
    [0, 0],
    [5, 0],
    [10, 0],
  ]);
  t.deepEqual(lineSlice([0, 0], [5, 0], leadingDup).geometry.coordinates, [
    [0, 0],
    [5, 0],
  ]);
  const sameVtx = lineSlice([5, 0], [5, 0], line3).geometry.coordinates;
  t.deepEqual(sameVtx, [
    [5, 0],
    [5, 0],
  ]);
  t.notEqual(sameVtx[0], sameVtx[1], "degenerate slice uses distinct arrays");
  t.end();
});

test("turf-line-slice -- consistent forward ordering on same-segment and final vertex", (t) => {
  const seg = lineString([
    [0, 0],
    [10, 0],
  ]);
  const rev = lineSlice([8, 0], [2, 0], seg).geometry.coordinates;
  t.ok(rev[0][0] < rev[1][0], "same-segment reversed normalizes forward");

  const line3 = lineString([
    [0, 0],
    [5, 0],
    [10, 0],
  ]);
  const fromEnd = lineSlice([10, 0], [8, 0], line3).geometry.coordinates;
  t.ok(
    Math.abs(fromEnd[0][0] - 8) < 1e-12 && fromEnd[1][0] === 10,
    "final vertex to same segment normalizes forward"
  );

  const longPrefix = lineString([
    [0, 0],
    [100, 0],
    [100 + 1e-13, 0],
  ]);
  const tiny = lineSlice([100 + 8e-14, 0], [100 + 2e-14, 0], longPrefix)
    .geometry.coordinates;
  t.ok(tiny[0][0] <= tiny[1][0], "tiny tail segment orders without saturation");

  const bowtie = lineString([
    [0, 0],
    [10, 10],
    [10, 0],
    [0, 10],
  ]);
  const bow = lineSlice([2, 8], [8, 2], bowtie).geometry.coordinates;
  t.ok(bow[0][0] > bow[1][0], "self-intersecting same-segment orders forward");
  t.end();
});

test("turf-line-slice -- antimeridian unwrapped and wrapped branches", (t) => {
  const unwrapped = lineString([
    [178, 0],
    [180.5, 0],
    [182, 0],
  ]);
  const uCoords = lineSlice([179, 0], [181, 0], unwrapped).geometry.coordinates;
  t.equal(uCoords.length, 3);
  t.ok(Math.abs(uCoords[0][0] - 179) < 1e-12);
  t.equal(uCoords[1][0], 180.5);
  t.ok(Math.abs(uCoords[2][0] - 181) < 1e-12, "no 359.5 deg wrap jump");

  const negUnwrapped = lineString([
    [-170, 0],
    [-190, 0],
  ]);
  const nCoords = lineSlice([-175, 0], [175, 0], negUnwrapped).geometry
    .coordinates;
  t.ok(Math.abs(nCoords[0][0] - -175) < 1e-12);
  t.ok(Math.abs(nCoords[1][0] - -185) < 1e-12);

  const wrappedE = lineString([
    [170, 0],
    [-170, 0],
  ]);
  const wECoords = lineSlice([-175, 0], [175, 0], wrappedE).geometry
    .coordinates;
  t.ok(Math.abs(wECoords[0][0] - 175) < 1e-12);
  t.ok(Math.abs(wECoords[1][0] - -175) < 1e-12);

  const wrappedW = lineString([
    [-170, 0],
    [170, 0],
  ]);
  const wWCoords = lineSlice([175, 0], [-175, 0], wrappedW).geometry
    .coordinates;
  t.ok(Math.abs(wWCoords[0][0] - -175) < 1e-12);
  t.ok(Math.abs(wWCoords[1][0] - 175) < 1e-12);

  const transPolar = lineString([
    [170, 85],
    [350, 85],
  ]);
  const tpCoords = lineSlice([170, 87], [-10, 87], transPolar).geometry
    .coordinates;
  t.ok(Math.abs(tpCoords[0][0] - 170) < 1e-9);
  t.ok(Math.abs(tpCoords[1][0] - 350) < 1e-9, "trans-polar stays unwrapped");

  for (const s of [1, -1]) {
    const p1 = lineSlice(
      [57, s * 0.1],
      [147.1, s * 30],
      lineString([
        [57, s * 0.1],
        [237, s * 0.1],
      ])
    ).geometry.coordinates;
    t.ok(Math.abs(p1[1][0] - 237) < 1e-6, `near-pole s=${s} no 360 jump (1)`);

    const p2 = lineSlice(
      [100.0001, s * 45],
      [192, s * 40],
      lineString([
        [10, s * 45],
        [190, s * 45],
        [195, s * 30],
      ])
    ).geometry.coordinates;
    t.ok(Math.abs(p2[0][0] - 190) < 1e-6, `near-pole s=${s} no 360 jump (2)`);

    const p3 = lineSlice(
      [176, s * 0.0573],
      [266.00000001, s],
      lineString([
        [176, s * 0.0573],
        [356, s * 0.0573],
      ])
    ).geometry.coordinates;
    t.ok(Math.abs(p3[1][0] - 356) < 1e-2, `near-pole s=${s} asin-floor unwrap`);
  }
  t.end();
});

test("turf-line-slice -- antipodal segments do not wrap-tear", (t) => {
  const antiPos = lineString([
    [0, 0],
    [180, 0],
  ]);
  t.deepEqual(lineSlice([-89, 0], [-91, 0], antiPos).geometry.coordinates, [
    [-89, 0],
    [-91, 0],
  ]);
  t.deepEqual(lineSlice([-120, 0], [-100, 0], antiPos).geometry.coordinates, [
    [-100, 0],
    [-120, 0],
  ]);
  const madridWellington = lineString([
    [-3.7, 40.4],
    [176.3, -40.4],
  ]);
  t.deepEqual(
    lineSlice([-100, 0], [0, 0], madridWellington).geometry.coordinates,
    [
      [0, 0],
      [-100, 0],
    ]
  );
  const antiNeg = lineString([
    [-180, 0],
    [0, 0],
  ]);
  t.deepEqual(lineSlice([89, 0], [91, 0], antiNeg).geometry.coordinates, [
    [91, 0],
    [89, 0],
  ]);
  for (const s of [1, -1]) {
    t.deepEqual(
      lineSlice([-89, s * 90], [-91, s * 90], antiPos).geometry.coordinates,
      [
        [-89, s * 90],
        [-91, s * 90],
      ]
    );
  }
  t.end();
});

test("turf-line-slice -- 3D elevation, non-aliasing, and input validation", (t) => {
  const line3d = lineString([
    [0, 0, 100],
    [5, 0, 200],
    [10, 0, 300],
  ]);
  const s3d = lineSlice([2, 0], [8, 0], line3d).geometry.coordinates;
  t.deepEqual(
    s3d.map((p) => p.length),
    [3, 3, 3]
  );
  t.ok(Math.abs(s3d[0][2] - 140) < 1e-9);
  t.equal(s3d[1][2], 200);
  t.ok(Math.abs(s3d[2][2] - 260) < 1e-9);

  const orig = lineString(
    [
      [0, 0],
      [5, 0],
      [10, 0],
    ],
    { tag: "orig" }
  );
  const sliced = lineSlice([2, 0], [8, 0], orig);
  sliced.properties!.tag = "changed";
  sliced.geometry.coordinates[1][0] = 999;
  t.equal(orig.properties!.tag, "orig", "properties are cloned");
  t.equal(orig.geometry.coordinates[1][0], 5, "coordinates are cloned");

  const nullProps: Feature<LineString> = {
    type: "Feature",
    properties: null,
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 0],
        [10, 0],
      ],
    },
  };
  t.deepEqual(lineSlice([2, 0], [8, 0], nullProps).properties, {});

  const assertDomainError = (fn: () => unknown, label: string) => {
    try {
      fn();
      t.fail(`${label}: expected error`);
    } catch (err) {
      t.ok(err instanceof Error && err.name !== "TypeError", label);
    }
  };
  assertDomainError(
    () => lineSlice([0, 0], [1, 0], null as unknown as Feature<LineString>),
    "null line"
  );
  assertDomainError(
    () =>
      lineSlice([0, 0], [1, 0], undefined as unknown as Feature<LineString>),
    "undefined line"
  );
  assertDomainError(
    () =>
      lineSlice([0, 0], [1, 0], {
        type: "Feature",
        properties: {},
      } as unknown as Feature<LineString>),
    "missing geometry"
  );
  assertDomainError(
    () =>
      lineSlice(
        { type: "Feature", properties: {} } as unknown as Feature<Point>,
        [1, 0],
        orig
      ),
    "missing point geometry"
  );
  assertDomainError(
    () =>
      lineSlice(
        [0, 0],
        { type: "Point", coordinates: null } as unknown as Point,
        orig
      ),
    "null point coordinates"
  );
  assertDomainError(() => lineSlice([NaN, 0], [1, 0], orig), "NaN startPt");
  t.end();
});
