import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { point } from "@turf/helpers";
import { polygon } from "@turf/helpers";
import { polygonToLine } from "./index.js";
import {
  feature,
  featureCollection,
  geometryCollection,
  lineString,
  multiPolygon,
} from "@turf/helpers";
import type {
  Feature,
  FeatureCollection,
  GeoJsonProperties,
  LineString,
  MultiLineString,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";
import {
  coordsToLine,
  multiPolygonToLine,
  singlePolygonToLine,
} from "./index.js";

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

test("turf-polygon-to-linestring", (t) => {
  for (const { name, filename, geojson } of fixtures) {
    const results = polygonToLine(geojson);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEqual(loadJsonFileSync(directories.out + filename), results, name);
  }
  // Handle Errors
  t.throws(() => polygonToLine(point([10, 5])), "throws - invalid geometry");
  t.throws(() => polygonToLine(polygon([])), "throws - empty coordinates");
  t.end();
});

function makeSquare(
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Position[] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
    [x0, y0],
  ];
}

function assertCleanError(t: test.Test, fn: () => unknown, message: string) {
  let caught: unknown;
  let threw = false;
  try {
    fn();
  } catch (err) {
    threw = true;
    caught = err;
  }
  t.ok(threw, `${message} (throws)`);
  t.ok(
    caught instanceof Error &&
      !(caught instanceof TypeError) &&
      !(caught instanceof RangeError),
    `${message} (clean Error, got ${caught instanceof Error ? caught.name : typeof caught})`
  );
}

test("turf-polygon-to-line -- P2L-A1: options immutability and property resolution", (t) => {
  const p1 = polygon([makeSquare(0, 0, 10, 10)], { name: "p1" });
  const p2 = polygon([makeSquare(20, 20, 30, 30)], { name: "p2" });

  // Shared options object must not be mutated or leak p1.properties into p2
  const sharedOpts: { properties?: GeoJsonProperties } = {};
  const r1 = polygonToLine(p1, sharedOpts) as Feature<LineString>;
  const r2 = polygonToLine(p2, sharedOpts) as Feature<LineString>;
  t.false("properties" in sharedOpts, "shared options not mutated");
  t.deepEqual(r1.properties, { name: "p1" }, "r1 keeps p1 properties");
  t.deepEqual(
    r2.properties,
    { name: "p2" },
    "r2 keeps p2 properties (no leak)"
  );

  // Frozen options must succeed across all entrypoints
  const frozenOpts = Object.freeze({});
  const rFrozen = polygonToLine(p1, frozenOpts) as Feature<LineString>;
  t.deepEqual(rFrozen.properties, { name: "p1" }, "polygonToLine frozen opts");
  const rSingleFrozen = singlePolygonToLine(p1, frozenOpts);
  t.deepEqual(
    rSingleFrozen.properties,
    { name: "p1" },
    "singlePolygonToLine frozen opts"
  );
  const mp = multiPolygon(
    [[makeSquare(0, 0, 10, 10)], [makeSquare(20, 20, 30, 30)]],
    { group: "g1" }
  );
  const rMpFrozen = multiPolygonToLine(mp, frozenOpts);
  t.deepEqual(
    rMpFrozen.features[0].properties,
    { group: "g1" },
    "multiPolygonToLine frozen opts"
  );

  // { properties: null } must not mutate options or leak feature properties
  const nullPropsOpts: { properties: null } = { properties: null };
  const rNull = polygonToLine(p1, nullPropsOpts) as Feature<LineString>;
  t.equal(nullPropsOpts.properties, null, "null options.properties unmutated");
  t.deepEqual(
    rNull.properties,
    {},
    "options.properties: null yields {} without leaking poly.properties"
  );
  t.deepEqual(
    singlePolygonToLine(p1, { properties: null }).properties,
    {},
    "singlePolygonToLine { properties: null } yields {}"
  );
  const rMpNull = multiPolygonToLine(mp, { properties: null });
  t.deepEqual(rMpNull.features[0].properties, {}, "mp null opts f0 -> {}");
  t.deepEqual(rMpNull.features[1].properties, {}, "mp null opts f1 -> {}");
  t.notEqual(
    rMpNull.features[0].properties,
    rMpNull.features[1].properties,
    "mp null opts features have distinct {} objects"
  );

  // Explicit { properties: {} } overrides feature properties without aliasing
  const emptyOverride = {};
  const rOverride = polygonToLine(p1, {
    properties: emptyOverride,
  }) as Feature<LineString>;
  t.deepEqual(rOverride.properties, {}, "empty override yields {}");
  t.notEqual(rOverride.properties, emptyOverride, "empty override cloned");

  // { properties: undefined } falls back to feature properties
  const rUndef = polygonToLine(p1, {
    properties: undefined,
  }) as Feature<LineString>;
  t.deepEqual(
    rUndef.properties,
    { name: "p1" },
    "undefined options.properties falls back to feature properties"
  );

  // Feature with null or missing properties yields {}
  const featNullProps: Feature<Polygon> = {
    type: "Feature",
    properties: null,
    geometry: { type: "Polygon", coordinates: [makeSquare(0, 0, 5, 5)] },
  };
  t.deepEqual(
    (polygonToLine(featNullProps) as Feature<LineString>).properties,
    {},
    "Feature with properties: null yields {}"
  );
  const featMissingProps = {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [makeSquare(0, 0, 5, 5)] },
  } as unknown as Feature<Polygon>;
  t.deepEqual(
    (polygonToLine(featMissingProps) as Feature<LineString>).properties,
    {},
    "Feature with missing properties yields {}"
  );

  // Invalid properties types rejected cleanly
  assertCleanError(
    t,
    () =>
      polygonToLine(p1, {
        properties: 42 as unknown as GeoJsonProperties,
      }),
    "options.properties number"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine(p1, {
        properties: "bad" as unknown as GeoJsonProperties,
      }),
    "options.properties string"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine(p1, {
        properties: [1, 2] as unknown as GeoJsonProperties,
      }),
    "options.properties array"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Feature",
        properties: "bad",
        geometry: { type: "Polygon", coordinates: [makeSquare(0, 0, 5, 5)] },
      } as unknown as Feature<Polygon>),
    "feature.properties string"
  );
  assertCleanError(
    t,
    () =>
      coordsToLine([makeSquare(0, 0, 5, 5)], [
        1,
      ] as unknown as GeoJsonProperties),
    "coordsToLine array properties"
  );
  t.deepEqual(
    coordsToLine([makeSquare(0, 0, 5, 5)]).properties,
    {},
    "coordsToLine omitted properties yields {}"
  );
  t.deepEqual(
    coordsToLine([makeSquare(0, 0, 5, 5)], null).properties,
    {},
    "coordsToLine null properties yields {}"
  );
  t.end();
});

test("turf-polygon-to-line -- P2L-A2: coordinate and property non-aliasing + 3D/4D preservation", (t) => {
  // MultiPolygon independent property clones across all features
  const mp = multiPolygon(
    [[makeSquare(0, 0, 10, 10)], [makeSquare(20, 20, 30, 30)]],
    { label: "orig" }
  );
  const mpRes = polygonToLine(mp) as FeatureCollection<
    LineString | MultiLineString
  >;
  t.notEqual(
    mpRes.features[0].properties,
    mpRes.features[1].properties,
    "MultiPolygon features do not share properties reference"
  );
  t.notEqual(
    mpRes.features[0].properties,
    mp.properties,
    "f0 properties not aliased to input"
  );
  t.notEqual(
    mpRes.features[1].properties,
    mp.properties,
    "f1 properties not aliased to input"
  );
  mpRes.features[0].properties!.label = "mutated";
  t.equal(
    mpRes.features[1].properties!.label,
    "orig",
    "mutating f0 properties does not affect f1"
  );
  t.equal(
    mp.properties!.label,
    "orig",
    "mutating f0 properties does not affect input"
  );

  // Options properties not aliased to output
  const customProps = { k: "v" };
  const customRes = polygonToLine(mp, {
    properties: customProps,
  }) as FeatureCollection<LineString | MultiLineString>;
  t.notEqual(
    customRes.features[0].properties,
    customProps,
    "options.properties not aliased to f0"
  );
  t.notEqual(
    customRes.features[0].properties,
    customRes.features[1].properties,
    "options.properties cloned per MultiPolygon feature"
  );
  customRes.features[0].properties!.k = "changed";
  t.equal(customProps.k, "v", "caller options.properties unmutated");
  t.equal(
    customRes.features[1].properties!.k,
    "v",
    "sibling feature unmutated"
  );

  // Single-ring 3D/4D Polygon with caller-aliased closure position
  const p0: Position = [0, 0, 10, 1];
  const ring3d: Position[] = [
    p0,
    [10, 0, 20, 2],
    [10, 10, 30, 3],
    [0, 10, 40, 4],
    p0,
  ];
  const poly3d: Polygon = { type: "Polygon", coordinates: [ring3d] };
  const lineRes = polygonToLine(poly3d) as Feature<LineString>;
  const outCoords = lineRes.geometry.coordinates;
  t.notEqual(outCoords, ring3d, "LineString coordinates array cloned");
  for (let i = 0; i < ring3d.length; i++) {
    t.notEqual(outCoords[i], ring3d[i], `position ${i} cloned`);
    t.deepEqual(outCoords[i], ring3d[i], `position ${i} 4D values preserved`);
  }
  t.notEqual(
    outCoords[0],
    outCoords[outCoords.length - 1],
    "closing position un-aliased from opening position"
  );
  outCoords[0][0] = 999;
  t.equal(ring3d[0][0], 0, "mutating output coord leaves input unmutated");
  t.equal(
    outCoords[outCoords.length - 1][0],
    0,
    "mutating opening coord leaves closing coord unmutated"
  );

  // Holed Polygon coordinate non-aliasing
  const outer = makeSquare(0, 0, 10, 10);
  const hole = makeSquare(2, 2, 8, 8);
  const holed = polygon([outer, hole], { kind: "holed" });
  const holedRes = polygonToLine(holed) as Feature<MultiLineString>;
  t.notEqual(
    holedRes.geometry.coordinates,
    holed.geometry.coordinates,
    "MultiLineString outer array cloned"
  );
  t.notEqual(holedRes.geometry.coordinates[0], outer, "outer ring cloned");
  t.notEqual(holedRes.geometry.coordinates[1], hole, "hole ring cloned");
  holedRes.geometry.coordinates[1][0][0] = -777;
  t.equal(hole[0][0], 2, "mutating output hole coord leaves input unmutated");
  t.end();
});

test("turf-polygon-to-line -- P2L-A3: input validation, clean Errors, and helper type guards", (t) => {
  const validPoly = polygon([makeSquare(0, 0, 10, 10)]);
  const validMp = multiPolygon([[makeSquare(0, 0, 10, 10)]]);

  // Null / undefined / wrong-type inputs -> clean Error (never TypeError)
  assertCleanError(
    t,
    () => polygonToLine(null as unknown as Polygon),
    "polygonToLine(null)"
  );
  assertCleanError(
    t,
    () => polygonToLine(undefined as unknown as Polygon),
    "polygonToLine(undefined)"
  );
  assertCleanError(
    t,
    () => polygonToLine(123 as unknown as Polygon),
    "polygonToLine(number)"
  );
  assertCleanError(
    t,
    () => polygonToLine([] as unknown as Polygon),
    "polygonToLine(array)"
  );
  assertCleanError(
    t,
    () => polygonToLine(feature(null) as unknown as Feature<Polygon>),
    "polygonToLine(Feature(null))"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Feature",
        properties: {},
        geometry: validPoly,
      } as unknown as Feature<Polygon>),
    "polygonToLine(Feature wrapping Feature)"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine(
        lineString([
          [0, 0],
          [1, 1],
        ]) as unknown as Feature<Polygon>
      ),
    "polygonToLine(LineString)"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine(
        geometryCollection([validPoly.geometry]) as unknown as Polygon
      ),
    "polygonToLine(GeometryCollection)"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine(
        featureCollection([validPoly]) as unknown as Feature<Polygon>
      ),
    "polygonToLine(FeatureCollection)"
  );

  // Invalid options -> clean Error
  assertCleanError(
    t,
    () => polygonToLine(validPoly, null as unknown as Record<string, never>),
    "polygonToLine(poly, null)"
  );
  assertCleanError(
    t,
    () => polygonToLine(validPoly, 42 as unknown as Record<string, never>),
    "polygonToLine(poly, number)"
  );
  assertCleanError(
    t,
    () => polygonToLine(validPoly, [] as unknown as Record<string, never>),
    "polygonToLine(poly, array)"
  );
  assertCleanError(
    t,
    () =>
      singlePolygonToLine(validPoly, null as unknown as Record<string, never>),
    "singlePolygonToLine(poly, null)"
  );
  assertCleanError(
    t,
    () => multiPolygonToLine(validMp, null as unknown as Record<string, never>),
    "multiPolygonToLine(mp, null)"
  );

  // Empty Polygon & MultiPolygon containing empty Polygon -> clean Error
  assertCleanError(
    t,
    () => polygonToLine(polygon([])),
    "polygonToLine(Polygon([]))"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: null,
      } as unknown as Polygon),
    "polygonToLine(Polygon with null coordinates)"
  );
  assertCleanError(
    t,
    () => polygonToLine(multiPolygon([[]])),
    "polygonToLine(MultiPolygon([[]]))"
  );
  assertCleanError(
    t,
    () => polygonToLine(multiPolygon([[makeSquare(0, 0, 5, 5)], []])),
    "polygonToLine(MultiPolygon([valid, []]))"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "MultiPolygon",
        coordinates: null,
      } as unknown as MultiPolygon),
    "polygonToLine(MultiPolygon with null coordinates)"
  );

  // Empty MultiPolygon([]) preserves empty FeatureCollection([])
  t.deepEqual(
    polygonToLine(multiPolygon([])),
    featureCollection([]),
    "MultiPolygon([]) returns empty FeatureCollection([])"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine(multiPolygon([]), {
        properties: 123 as unknown as GeoJsonProperties,
      }),
    "MultiPolygon([]) still validates options.properties"
  );

  // Exported helper strict geometry type guards
  assertCleanError(
    t,
    () => singlePolygonToLine(point([0, 0]) as unknown as Feature<Polygon>),
    "singlePolygonToLine(Point)"
  );
  assertCleanError(
    t,
    () => singlePolygonToLine(validMp as unknown as Feature<Polygon>),
    "singlePolygonToLine(MultiPolygon)"
  );
  assertCleanError(
    t,
    () => singlePolygonToLine(feature(null) as unknown as Feature<Polygon>),
    "singlePolygonToLine(Feature(null))"
  );
  assertCleanError(
    t,
    () => multiPolygonToLine(point([0, 0]) as unknown as Feature<MultiPolygon>),
    "multiPolygonToLine(Point)"
  );
  assertCleanError(
    t,
    () => multiPolygonToLine(validPoly as unknown as Feature<MultiPolygon>),
    "multiPolygonToLine(Polygon)"
  );
  assertCleanError(
    t,
    () => multiPolygonToLine(feature(null) as unknown as Feature<MultiPolygon>),
    "multiPolygonToLine(Feature(null))"
  );
  assertCleanError(t, () => coordsToLine([]), "coordsToLine([])");
  assertCleanError(
    t,
    () => coordsToLine(null as unknown as Position[][]),
    "coordsToLine(null)"
  );
  t.end();
});

test("turf-polygon-to-line -- P2L-A4: LinearRing, hole, finite-coordinate, and sparse-array validation", (t) => {
  const outer = makeSquare(0, 0, 10, 10);

  // Malformed holes and rings
  assertCleanError(
    t,
    () => polygonToLine({ type: "Polygon", coordinates: [outer, []] }),
    "empty hole ring []"
  );
  assertCleanError(
    t,
    () => polygonToLine({ type: "Polygon", coordinates: [outer, [[2, 2]]] }),
    "1-vertex hole ring [[2,2]]"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [
          outer,
          [
            [2, 2],
            [8, 2],
            [2, 2],
          ],
        ],
      }),
    "3-position hole ring"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [0, 0],
          ],
        ],
      }),
    "3-position outer ring"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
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
    "unclosed 4-position outer ring"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [
          outer,
          [
            [2, 2],
            [8, 2],
            [8, 8],
            [2, 8],
          ],
        ],
      }),
    "unclosed 4-position hole ring"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [
          [
            [0, 0, 10],
            [10, 0, 10],
            [10, 10, 10],
            [0, 0, 20],
          ],
        ],
      }),
    "mismatched 3D Z on closing position"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [
          [
            [0, 0, 10],
            [10, 0, 10],
            [10, 10, 10],
            [0, 0],
          ],
        ],
      }),
    "mismatched 3D/2D closing position"
  );

  // Non-finite and non-numeric coordinates
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [NaN, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
        ],
      }),
    "NaN x coordinate"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [
          outer,
          [
            [2, 2],
            [8, Infinity],
            [8, 8],
            [2, 8],
            [2, 2],
          ],
        ],
      }),
    "+Infinity in hole"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, -Infinity],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
        ],
      }),
    "-Infinity y coordinate"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [
          [
            [0, 0, 1],
            [10, 0, NaN],
            [10, 10, 1],
            [0, 0, 1],
          ],
        ],
      }),
    "3D NaN Z coordinate"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [[[0, 0], [5], [10, 10], [0, 0]]],
      }),
    "1D position"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [[[0, 0], null, [10, 10], [0, 0]]],
      } as unknown as Polygon),
    "null vertex"
  );
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            ["10", 0],
            [10, 10],
            [0, 0],
          ],
        ],
      } as unknown as Polygon),
    "string coordinate"
  );

  // Sparse arrays at every coordinate nesting level
  const sparsePos = new Array<number>(3);
  sparsePos[0] = 5;
  sparsePos[2] = 1;
  assertCleanError(
    t,
    () =>
      polygonToLine({
        type: "Polygon",
        coordinates: [[[0, 0], sparsePos, [10, 10], [0, 0]]],
      }),
    "sparse position array"
  );

  const sparseRing = new Array<Position>(5);
  sparseRing[0] = [0, 0];
  sparseRing[1] = [10, 0];
  sparseRing[3] = [0, 10];
  sparseRing[4] = [0, 0];
  assertCleanError(
    t,
    () => polygonToLine({ type: "Polygon", coordinates: [sparseRing] }),
    "sparse ring array"
  );

  const sparseRings = new Array<Position[]>(3);
  sparseRings[0] = outer;
  sparseRings[2] = makeSquare(2, 2, 8, 8);
  assertCleanError(
    t,
    () => polygonToLine({ type: "Polygon", coordinates: sparseRings }),
    "sparse polygon rings array"
  );

  const sparseMp = new Array<Position[][]>(2);
  sparseMp[1] = [outer];
  assertCleanError(
    t,
    () => polygonToLine({ type: "MultiPolygon", coordinates: sparseMp }),
    "sparse MultiPolygon array"
  );

  // Valid antimeridian RFC 7946 split MultiPolygon & extended-lon holed Polygon
  const amSplit = multiPolygon([
    [makeSquare(170, -10, 180, 10)],
    [makeSquare(-180, -10, -170, 10)],
  ]);
  const amSplitRes = polygonToLine(amSplit) as FeatureCollection<LineString>;
  t.equal(amSplitRes.features.length, 2, "antimeridian split emits 2 features");
  t.deepEqual(
    amSplitRes.features[0].geometry.coordinates,
    makeSquare(170, -10, 180, 10),
    "antimeridian east half preserved"
  );
  t.deepEqual(
    amSplitRes.features[1].geometry.coordinates,
    makeSquare(-180, -10, -170, 10),
    "antimeridian west half preserved"
  );

  const extLon = polygon([
    makeSquare(170, 0, 190, 20),
    makeSquare(175, 5, 185, 15),
  ]);
  const extLonRes = polygonToLine(extLon) as Feature<MultiLineString>;
  t.equal(
    extLonRes.geometry.type,
    "MultiLineString",
    "extended-lon holed -> MLS"
  );
  t.equal(extLonRes.geometry.coordinates.length, 2, "extended-lon keeps hole");
  t.end();
});
