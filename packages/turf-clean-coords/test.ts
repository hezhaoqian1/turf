import fs from "fs";
import test from "tape";
import path from "path";
import { geojsonEquality } from "geojson-equality-ts";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { truncate } from "@turf/truncate";
import {
  point,
  multiPoint,
  lineString,
  multiPolygon,
  polygon,
} from "@turf/helpers";
import { writeJsonFileSync } from "write-json-file";
import { cleanCoords } from "./index.js";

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

test("turf-clean-coords", (t) => {
  fixtures.forEach((fixture) => {
    const filename = fixture.filename;
    const name = fixture.name;
    const geojson = fixture.geojson;
    const results = cleanCoords(geojson);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.true(
      geojsonEquality(results, loadJsonFileSync(directories.out + filename)),
      name
    );
  });
  t.end();
});

test("turf-clean-coords -- extras", (t) => {
  t.equal(cleanCoords(point([0, 0])).geometry.coordinates.length, 2, "point");
  t.equal(
    cleanCoords(
      lineString([
        [0, 0],
        [1, 1],
        [2, 2],
      ])
    ).geometry.coordinates.length,
    2,
    "lineString"
  );
  t.equal(
    cleanCoords(
      polygon([
        [
          [0, 0],
          [1, 1],
          [2, 2],
          [0, 2],
          [0, 0],
        ],
      ])
    ).geometry.coordinates[0].length,
    4,
    "polygon"
  );
  t.equal(
    cleanCoords(
      multiPoint([
        [0, 0],
        [0, 0],
        [2, 2],
      ])
    ).geometry.coordinates.length,
    2,
    "multiPoint"
  );
  t.end();
});

test("turf-clean-coords -- truncate", (t) => {
  t.equal(
    cleanCoords(
      truncate(
        lineString([
          [0, 0],
          [1.1, 1.123],
          [2.12, 2.32],
          [3, 3],
        ]),
        { precision: 0 }
      )
    ).geometry.coordinates.length,
    2
  );
  t.end();
});

test("turf-clean-coords -- throws", (t) => {
  t.throws(() => cleanCoords(null), /geojson is required/, "missing geojson");
  t.end();
});

test("turf-clean-coords -- prevent input mutation", (t) => {
  const line = lineString(
    [
      [0, 0],
      [1, 1],
      [2, 2],
    ],
    { foo: "bar" }
  );
  const lineBefore = JSON.parse(JSON.stringify(line));

  cleanCoords(line);
  t.deepEqual(lineBefore, line, "line should NOT be mutated");

  const multiPoly = multiPolygon(
    [
      [
        [
          [0, 0],
          [1, 1],
          [2, 2],
          [2, 0],
          [0, 0],
        ],
      ],
      [
        [
          [0, 0],
          [0, 5],
          [5, 5],
          [5, 5],
          [5, 0],
          [0, 0],
        ],
      ],
    ],
    { hello: "world" }
  );
  const multiPolyBefore = JSON.parse(JSON.stringify(multiPoly));
  cleanCoords(multiPoly);
  t.deepEqual(multiPolyBefore, multiPoly, "multiPolygon should NOT be mutated");
  t.end();
});

test("turf-clean-coords - north south lines - issue 2305", (t) => {
  // From https://github.com/Turfjs/turf/issues/2305#issue-1287442870
  t.deepEqual(
    cleanCoords(
      lineString([
        [0, 0],
        [0, 1],
        [0, 0],
      ])
    ),
    lineString([
      [0, 0],
      [0, 1],
      [0, 0],
    ]),
    "northern turnaround point is kept"
  );

  // From https://github.com/Turfjs/turf/issues/2305#issue-1287442870
  t.deepEqual(
    cleanCoords(
      lineString([
        [0, 0],
        [0, 0],
        [0, 2],
        [0, 2],
        [0, 0],
      ])
    ),
    lineString([
      [0, 0],
      [0, 2],
      [0, 0],
    ]),
    "northern turnaround point is kept"
  );

  t.end();
});

test("turf-clean-coords - overly aggressive removal - issue 2740", (t) => {
  // Issue 2740 is cleanCoords was too aggresive at removing points.
  t.deepEqual(
    cleanCoords(
      lineString([
        [0, 0],
        [0, 2],
        [0, 0],
      ])
    ),
    lineString([
      [0, 0],
      [0, 2],
      [0, 0],
    ]),
    "north-south retraced line turnaround point kept"
  );

  t.deepEqual(
    cleanCoords(
      lineString([
        [0, 0],
        [0, 1],
        [0, 2],
        [0, 3],
        [0, 0],
      ])
    ),
    lineString([
      [0, 0],
      [0, 3],
      [0, 0],
    ]),
    "north-south retraced line properly cleaned"
  );

  t.deepEqual(
    cleanCoords(
      lineString([
        [0, 0],
        [0, 1],
        [0, 2],
        [0, -2],
        [0, -1],
        [0, 0],
      ])
    ),
    lineString([
      [0, 0],
      [0, 2],
      [0, -2],
      [0, 0],
    ]),
    "north-south retraced past origin and back to start line properly cleaned"
  );

  t.end();
});

test("turf-clean-coords - start point protected - issue 2406", (t) => {
  t.true(
    geojsonEquality(
      cleanCoords(
        polygon([
          [
            [1, 3], // a
            [3, 3], // b
            [3, 1], // c
            [3, -3], // d
            [-3, -3], // e
            [-3, 3], // f
            [1, 3], // a
          ],
        ])
      ),
      polygon([
        [
          [-3, 3], // f
          [3, 3], // b
          [3, -3], // d
          [-3, -3], // e
          [-3, 3], // f
        ],
      ])
    ),
    "polygon start point (a) was also removed"
  );

  t.end();
});

test("turf-clean-coords - multipolygon - issue #918", (t) => {
  // Copied from turf-simplify as (at heart) it's cleanCoords that's being
  // tested here.
  // simplify hangs on this input #918
  t.throws(
    () =>
      cleanCoords(
        multiPolygon([
          [
            [
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
            ],
          ],
        ])
      ),
    /invalid polygon/,
    "invalid polygon"
  );

  t.end();
});

test("turf-clean-coords -- exact collinearity preserves non-collinear vertices (CC-A1)", (t) => {
  // Valid holed polygon where [1, 4/3] is not mathematically collinear with [0,0]-[3,4]
  const holed = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [1, 4 / 3],
        [3, 4],
        [0, 4],
        [0, 0],
      ],
      [
        [1, 4 / 3],
        [0.5, 2],
        [1.5, 2.5],
        [1, 4 / 3],
      ],
    ],
  };
  const cleanedHoled = cleanCoords(holed);
  t.equal(
    cleanedHoled.coordinates[0].length,
    5,
    "holed polygon keeps non-collinear [1, 4/3] vertex"
  );
  t.deepEqual(cleanedHoled.coordinates[0][1], [1, 4 / 3]);
  t.equal(cleanedHoled.coordinates[1].length, 4, "hole ring preserved");

  // Valid triangle that float64 cross product falsely collapsed to 3 points
  const tri = polygon([
    [
      [0, 0],
      [1, 4 / 3],
      [3, 4],
      [0, 0],
    ],
  ]);
  const cleanedTri = cleanCoords(tri);
  t.equal(
    cleanedTri.geometry.coordinates[0].length,
    4,
    "valid [1, 4/3] triangle does not throw"
  );

  // Extreme scale 2^1000 (~1e301) and subnormal 1e-308 exact checks
  const S = 2 ** 1000;
  const bigNonCollinear = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [S, (4 / 3) * S],
        [3 * S, 4 * S],
        [0, 4 * S],
        [0, 0],
      ],
    ],
  };
  t.equal(
    cleanCoords(bigNonCollinear).coordinates[0].length,
    5,
    "2^1000 non-collinear vertex preserved"
  );
  t.equal(
    cleanCoords(
      lineString([
        [0, 0],
        [1e300, 1e300],
        [2e300, 2e300],
      ])
    ).geometry.coordinates.length,
    2,
    "1e300 truly collinear vertex removed"
  );

  const tinyNonCollinear = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [1e-308, (4 / 3) * 1e-308],
        [3e-308, 4e-308],
        [0, 4e-308],
        [0, 0],
      ],
    ],
  };
  t.equal(
    cleanCoords(tinyNonCollinear).coordinates[0].length,
    5,
    "1e-308 subnormal non-collinear vertex preserved"
  );
  t.equal(
    cleanCoords(
      lineString([
        [0, 0],
        [1e-308, 1e-308],
        [2e-308, 2e-308],
      ])
    ).geometry.coordinates.length,
    2,
    "1e-308 subnormal truly collinear vertex removed"
  );

  // Antimeridian split MultiPolygon with holes + extended-lon [170..190] holed polygon
  const amSplit = multiPolygon([
    [
      [
        [170, -10],
        [175, -10],
        [180, -10],
        [180, 0],
        [180, 10],
        [170, 10],
        [170, -10],
      ],
      [
        [172, -5],
        [172, 0],
        [172, 5],
        [178, 5],
        [178, -5],
        [172, -5],
      ],
    ],
    [
      [
        [-180, -10],
        [-175, -10],
        [-170, -10],
        [-170, 10],
        [-180, 10],
        [-180, 0],
        [-180, -10],
      ],
    ],
  ]);
  const cleanedAm = cleanCoords(amSplit);
  t.equal(cleanedAm.geometry.coordinates.length, 2, "AM halves preserved");
  t.equal(cleanedAm.geometry.coordinates[0].length, 2, "AM hole preserved");
  t.equal(cleanedAm.geometry.coordinates[0][0].length, 5);
  t.equal(cleanedAm.geometry.coordinates[0][1].length, 5);
  t.equal(cleanedAm.geometry.coordinates[1][0].length, 5);

  // 3D coordinates: 2D collinearity on LineString, distinct Z preserved on MultiPoint
  t.deepEqual(
    cleanCoords(
      lineString([
        [0, 0, 10],
        [1, 1, 20],
        [2, 2, 30],
      ])
    ).geometry.coordinates,
    [
      [0, 0, 10],
      [2, 2, 30],
    ],
    "3D collinear line keeps endpoint elevations"
  );
  t.deepEqual(
    cleanCoords(
      multiPoint([
        [0, 0, 1],
        [0, 0, 2],
        [0, 0, 1],
      ])
    ).geometry.coordinates,
    [
      [0, 0, 1],
      [0, 0, 2],
    ],
    "3D multiPoint preserves distinct Z and deduplicates identical 3D points"
  );

  t.end();
});

test("turf-clean-coords -- degenerate 2-pt polygons and holes rejected (CC-A2)", (t) => {
  t.throws(
    () =>
      cleanCoords({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [1, 1],
          ],
        ],
      }),
    /invalid polygon, fewer than 4 points/,
    "2-pt polygon throws"
  );

  t.throws(
    () =>
      cleanCoords({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
          [
            [2, 2],
            [5, 5],
          ],
        ],
      }),
    /invalid polygon, fewer than 4 points/,
    "2-pt hole in Polygon throws"
  );

  t.throws(
    () =>
      cleanCoords({
        type: "MultiPolygon",
        coordinates: [
          [
            [
              [0, 0],
              [10, 0],
              [10, 10],
              [0, 10],
              [0, 0],
            ],
            [
              [2, 2],
              [5, 5],
            ],
          ],
        ],
      }),
    /invalid polygon, fewer than 4 points/,
    "2-pt hole in MultiPolygon throws"
  );

  t.throws(
    () =>
      cleanCoords({
        type: "Polygon",
        coordinates: [
          [
            [1, 0],
            [2, 0],
            [0, 0],
            [1, 0],
          ],
        ],
      }),
    /invalid polygon, fewer than 4 points/,
    "degenerate 4-pt collinear ring collapsed by #2406 throws"
  );

  t.end();
});

test("turf-clean-coords -- unclosed polygon rings rejected before #2406 shift (CC-A3)", (t) => {
  t.throws(
    () =>
      cleanCoords({
        type: "Polygon",
        coordinates: [
          [
            [5, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
            [2, 0],
          ],
        ],
      }),
    /invalid polygon, first and last points not equal/,
    "unclosed outer ring with collinear start is not auto-closed"
  );

  t.throws(
    () =>
      cleanCoords({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
          [
            [5, 2],
            [2, 2],
            [2, 8],
            [8, 8],
            [8, 2],
            [7, 2],
          ],
        ],
      }),
    /invalid polygon, first and last points not equal/,
    "unclosed hole ring with collinear start is not auto-closed"
  );

  t.throws(
    () =>
      cleanCoords({
        type: "MultiPolygon",
        coordinates: [
          [
            [
              [0, 0],
              [10, 0],
              [10, 10],
              [0, 10],
              [0, 0],
            ],
            [
              [5, 2],
              [2, 2],
              [2, 8],
              [8, 8],
              [8, 2],
              [7, 2],
            ],
          ],
        ],
      }),
    /invalid polygon, first and last points not equal/,
    "unclosed MultiPolygon hole ring throws"
  );

  t.end();
});

test("turf-clean-coords -- empty and 1-pt lines and polygon rings (CC-A4)", (t) => {
  t.deepEqual(
    cleanCoords({ type: "LineString", coordinates: [] }),
    { type: "LineString", coordinates: [] },
    "empty LineString preserved without undefined"
  );
  t.deepEqual(
    cleanCoords({ type: "LineString", coordinates: [[1, 2]] }),
    { type: "LineString", coordinates: [[1, 2]] },
    "1-pt LineString preserved without undefined"
  );
  t.deepEqual(
    cleanCoords({
      type: "LineString",
      coordinates: [
        [0, 0],
        [0, 0],
      ],
    }),
    {
      type: "LineString",
      coordinates: [
        [0, 0],
        [0, 0],
      ],
    },
    "2-pt duplicate LineString preserved"
  );
  t.deepEqual(
    cleanCoords({
      type: "MultiLineString",
      coordinates: [
        [
          [0, 0],
          [1, 1],
          [2, 2],
        ],
        [],
        [[5, 6]],
      ],
    }),
    {
      type: "MultiLineString",
      coordinates: [
        [
          [0, 0],
          [2, 2],
        ],
        [],
        [[5, 6]],
      ],
    },
    "MultiLineString empty and 1-pt members preserved cleanly"
  );

  t.throws(
    () => cleanCoords({ type: "Polygon", coordinates: [[]] }),
    /invalid polygon, fewer than 4 points/,
    "empty polygon ring throws cleanly"
  );
  t.throws(
    () => cleanCoords({ type: "Polygon", coordinates: [[[0, 0]]] }),
    /invalid polygon, fewer than 4 points/,
    "1-pt polygon ring throws cleanly"
  );
  t.throws(
    () =>
      cleanCoords({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
          [],
        ],
      }),
    /invalid polygon, fewer than 4 points/,
    "empty polygon hole throws cleanly"
  );

  t.deepEqual(
    cleanCoords({ type: "Polygon", coordinates: [] }),
    { type: "Polygon", coordinates: [] },
    "empty Polygon preserved"
  );
  t.deepEqual(
    cleanCoords({ type: "MultiPolygon", coordinates: [] }),
    { type: "MultiPolygon", coordinates: [] },
    "empty MultiPolygon preserved"
  );
  t.deepEqual(
    cleanCoords({ type: "MultiPoint", coordinates: [] }),
    { type: "MultiPoint", coordinates: [] },
    "empty MultiPoint preserved"
  );

  t.end();
});

test("turf-clean-coords -- options and finite/dense coordinate validation (CC-A5)", (t) => {
  const sampleLine = {
    type: "LineString" as const,
    coordinates: [
      [0, 0],
      [1, 1],
      [2, 2],
    ],
  };

  for (const badOpt of [null, [], "bad", 123]) {
    t.throws(
      () => cleanCoords(sampleLine, badOpt as unknown as { mutate?: boolean }),
      /options must be an object/,
      `invalid options ${JSON.stringify(badOpt)} throws domain Error`
    );
  }

  // Legacy v4.0 boolean mutate option preserved
  const nonMutated = cleanCoords(
    sampleLine,
    false as unknown as { mutate?: boolean }
  );
  t.notEqual(nonMutated, sampleLine, "boolean false does not mutate");
  t.equal(sampleLine.coordinates.length, 3);
  const mutated = cleanCoords(
    sampleLine,
    true as unknown as { mutate?: boolean }
  );
  t.equal(mutated, sampleLine, "boolean true mutates in place");
  t.equal(sampleLine.coordinates.length, 2);

  // Sparse arrays and non-finite / non-numeric coordinates
  const sparsePos: number[] = [];
  sparsePos[0] = 0;
  sparsePos[2] = 0;
  const sparseLine: number[][] = [[0, 0]];
  sparseLine.length = 2;

  const invalidInputs: unknown[] = [
    { type: "Point", coordinates: [NaN, 0] },
    { type: "Point", coordinates: [0, Infinity] },
    { type: "Point", coordinates: [0, 0, -Infinity] },
    { type: "Point", coordinates: [0, 0, NaN] },
    { type: "Point", coordinates: [1] },
    { type: "Point", coordinates: sparsePos },
    {
      type: "MultiPoint",
      coordinates: [
        [0, 0],
        [1, NaN],
      ],
    },
    {
      type: "LineString",
      coordinates: [
        [0, 0],
        ["1", 1],
      ],
    },
    { type: "LineString", coordinates: sparseLine },
    {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 0, NaN],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    },
    { type: "Feature", properties: {}, geometry: null },
    { type: "Feature", properties: {}, geometry: undefined },
    { type: "FeatureCollection", features: [] },
    { type: "GeometryCollection", geometries: [] },
  ];

  for (const input of invalidInputs) {
    let caught: unknown;
    try {
      cleanCoords(input as unknown as Parameters<typeof cleanCoords>[0]);
    } catch (err) {
      caught = err;
    }
    t.ok(
      caught instanceof Error && !(caught instanceof TypeError),
      `invalid input throws domain Error: ${caught instanceof Error ? caught.message : String(caught)}`
    );
  }

  t.end();
});

test("turf-clean-coords -- mutate:false isolation and bbox preservation (CC-A6)", (t) => {
  // Point Feature cloning
  const ptFeat = {
    type: "Feature" as const,
    id: 0,
    bbox: [1, 2, 1, 2] as [number, number, number, number],
    properties: { name: "origin" },
    geometry: {
      type: "Point" as const,
      bbox: [1, 2, 1, 2] as [number, number, number, number],
      coordinates: [1, 2],
    },
  };
  const ptOut = cleanCoords(ptFeat);
  t.notEqual(ptOut, ptFeat, "Point Feature cloned");
  t.notEqual(ptOut.geometry, ptFeat.geometry, "Point geometry cloned");
  t.notEqual(
    ptOut.geometry.coordinates,
    ptFeat.geometry.coordinates,
    "Point coordinates cloned"
  );
  t.notEqual(ptOut.properties, ptFeat.properties, "Feature properties cloned");
  t.notEqual(ptOut.bbox, ptFeat.bbox, "Feature bbox cloned");
  t.notEqual(ptOut.geometry.bbox, ptFeat.geometry.bbox, "geometry.bbox cloned");
  t.equal(ptOut.id, 0, "numeric id 0 preserved");
  t.deepEqual(ptOut, ptFeat, "Point Feature values preserved");

  // 2-pt LineString cloning
  const seg2 = {
    type: "LineString" as const,
    coordinates: [
      [0, 0],
      [2, 2],
    ],
  };
  const seg2Out = cleanCoords(seg2);
  t.notEqual(seg2Out.coordinates, seg2.coordinates, "2-pt array cloned");
  t.notEqual(
    seg2Out.coordinates[0],
    seg2.coordinates[0],
    "2-pt tuple 0 cloned"
  );
  t.notEqual(
    seg2Out.coordinates[1],
    seg2.coordinates[1],
    "2-pt tuple 1 cloned"
  );

  // #2406 Polygon cloning and non-aliased closing position
  const poly2406 = {
    type: "Feature" as const,
    bbox: [-3, -3, 3, 3] as [number, number, number, number],
    properties: { tag: "poly" },
    geometry: {
      type: "Polygon" as const,
      coordinates: [
        [
          [1, 3],
          [3, 3],
          [3, 1],
          [3, -3],
          [-3, -3],
          [-3, 3],
          [1, 3],
        ],
      ],
    },
  };
  const polyOut = cleanCoords(poly2406);
  const ring = polyOut.geometry.coordinates[0];
  t.notEqual(polyOut.properties, poly2406.properties, "Polygon props cloned");
  t.notEqual(polyOut.bbox, poly2406.bbox, "Polygon bbox cloned");
  t.notEqual(
    ring[0],
    poly2406.geometry.coordinates[0][1],
    "#2406 start tuple cloned"
  );
  t.notEqual(
    ring[0],
    ring[ring.length - 1],
    "#2406 closing tuple is distinct from ring[0]"
  );

  // Bare Geometry preserves and clones RFC 7946 antimeridian bbox
  const bareAm = {
    type: "Polygon" as const,
    bbox: [170, -10, -170, 10] as [number, number, number, number],
    coordinates: [
      [
        [170, -10],
        [175, -10],
        [180, -10],
        [180, 10],
        [170, 10],
        [170, -10],
      ],
    ],
  };
  const bareOut = cleanCoords(bareAm);
  t.deepEqual(bareOut.bbox, [170, -10, -170, 10], "bare Geometry bbox kept");
  t.notEqual(bareOut.bbox, bareAm.bbox, "bare Geometry bbox cloned");

  // mutate:true atomicity: throwing on invalid hole leaves outer ring untouched
  const atomicPoly = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [5, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [2, 2],
        [5, 5],
      ],
    ],
  };
  t.throws(
    () => cleanCoords(atomicPoly, { mutate: true }),
    /invalid polygon, fewer than 4 points/
  );
  t.equal(
    atomicPoly.coordinates[0].length,
    6,
    "failed mutate:true call does not partially mutate outer ring"
  );

  t.end();
});
