import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { envelope } from "@turf/envelope";
import { truncate } from "@turf/truncate";
import { pointGrid } from "@turf/point-grid";
import { getCoords } from "@turf/invariant";
import { randomPolygon } from "@turf/random";
import { featureCollection, lineString, point } from "@turf/helpers";
import { matrixToGrid } from "./lib/matrix-to-grid.js";
import { gridToMatrix } from "./lib/grid-to-matrix.js";
import { isolines } from "./index.js";
import { FeatureCollection, Point } from "geojson";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

const fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    json: loadJsonFileSync(directories.in + filename),
  };
});

test("isolines", (t) => {
  fixtures.forEach(({ name, json }) => {
    const options = json.properties || json;
    const { breaks, matrix, cellSize, origin } = options;

    // allow GeoJSON featureCollection or matrix
    let points = json.properties
      ? json
      : matrixToGrid(matrix, origin, cellSize, options);

    // Results
    const results = truncate(isolines(points, breaks, options));

    // Add red line around point data
    results.features.push(
      lineString(getCoords(envelope(points))[0], {
        description: "Debug line for testing",
        stroke: "#F00",
        "stroke-width": 1,
      })
    );

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + name + ".geojson", results);
    t.deepEqual(
      results,
      loadJsonFileSync(directories.out + name + ".geojson"),
      name
    );
  });

  t.end();
});

test("isolines - skipping first break, from issue #2129", (t) => {
  const points = pointGrid([0, 10, 20, 30], 100);
  for (var i = 0; i < points.features.length; i++) {
    points.features[i].properties.temperature = Math.random() * 12;
  }

  const breaks = [5, 10];

  const lines = isolines(points, breaks, {
    zProperty: "temperature",
    breaksProperties: [
      { name: "break5", stroke: "#F00" },
      { name: "break10", stroke: "#0F0" },
    ],
  });

  lines.features.push(
    lineString(getCoords(envelope(points))[0], {
      description: "Debug line for testing",
      stroke: "#F00",
      "stroke-width": 1,
    })
  );

  // Make sure an isoline is created for each break, and that its
  // geometry isn't empty.
  t.equal(lines.features[0].properties.name, "break5");
  t.assert(lines.features[0].geometry.coordinates[0].length > 1);
  t.equal(lines.features[1].properties.name, "break10");
  t.assert(lines.features[1].geometry.coordinates[0].length > 1);
  t.end();
});

test("isolines -- throws", (t) => {
  const points = pointGrid([-70.823364, -33.553984, -70.473175, -33.302986], 5);

  t.throws(() => isolines(randomPolygon()), "invalid points");
  t.throws(() => isolines(points), /breaks is required/);
  t.throws(() => isolines(points, "string"), /breaks must be an Array/);
  t.throws(
    () => isolines(points, [1, 2, 3], { commonProperties: "foo" }),
    /commonProperties must be an Object/
  );
  t.throws(
    () => isolines(points, [1, 2, 3], { breaksProperties: "foo" }),
    /breaksProperties must be an Array/
  );

  // Updated tests since Turf 5.0
  t.assert(
    isolines(points, [1, 2, 3], { zProperty: 5 }),
    "zProperty can be a string"
  );
  t.end();
});

test("isolines -- handling properties", (t) => {
  const points = pointGrid([-70.823364, -33.553984, -70.473175, -33.302986], 5);
  const commonProperties = { name: "unknown", source: "foobar" };
  const breaksProperties = [
    { name: "break1" },
    { name: "break2" },
    { name: "break3" },
  ];

  const lines = isolines(points, [1, 2, 3], {
    zProperty: "z",
    commonProperties: commonProperties,
    breaksProperties: breaksProperties,
  });
  t.equal(lines.features[0].properties.name, "break1");
  t.equal(lines.features[0].properties.source, "foobar");
  t.end();
});

test("isolines -- checks for usable grid", (t) => {
  const input: FeatureCollection<Point> = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { z: 0 },
        geometry: {
          type: "Point",
          coordinates: [0, 0],
        },
      },
      {
        type: "Feature",
        properties: { z: 0 },
        geometry: {
          type: "Point",
          coordinates: [0, 1],
        },
      },
      {
        type: "Feature",
        properties: { z: 0 },
        geometry: {
          type: "Point",
          coordinates: [1, 1],
        },
      },
      {
        type: "Feature",
        properties: { z: 0 },
        geometry: {
          type: "Point",
          coordinates: [1e-10, 1],
        },
      },
    ],
  };
  t.throws(() => {
    isolines(input, [0, 1], { zProperty: "z" });
  });
  t.end();
});

function makePointGrid(
  matrix: unknown[][],
  lons?: number[],
  lats?: number[]
): FeatureCollection<Point> {
  const features = [];
  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix[r].length; c++) {
      features.push(
        point([lons ? lons[c] : c, lats ? lats[r] : r], {
          elevation: matrix[r][c],
        })
      );
    }
  }
  return featureCollection(features);
}

test("isolines -- handles +/-Infinity and extreme float64 z-values", (t) => {
  t.deepEqual(
    isolines(
      makePointGrid([
        [-Infinity, 10],
        [10, 10],
      ]),
      [5]
    ).features[0].geometry.coordinates,
    [
      [
        [0, 1],
        [1, 0],
      ],
    ],
    "-Infinity z0 limit"
  );
  t.deepEqual(
    isolines(
      makePointGrid([
        [Infinity, 0],
        [0, 0],
      ]),
      [5]
    ).features[0].geometry.coordinates,
    [
      [
        [1, 0],
        [0, 1],
      ],
    ],
    "+Infinity z0 limit"
  );
  t.deepEqual(
    isolines(
      makePointGrid([
        [10, -Infinity],
        [10, 10],
      ]),
      [5]
    ).features[0].geometry.coordinates,
    [
      [
        [0, 0],
        [1, 1],
      ],
    ],
    "-Infinity z1 limit"
  );
  t.deepEqual(
    isolines(
      makePointGrid([
        [-Infinity, Infinity],
        [Infinity, Infinity],
      ]),
      [5]
    ).features[0].geometry.coordinates,
    [
      [
        [0, 0.5],
        [0.5, 0],
      ],
    ],
    "opposite infinities midpoint"
  );
  t.deepEqual(
    isolines(
      makePointGrid([
        [-1e308, 1e308],
        [1e308, 1e308],
      ]),
      [0]
    ).features[0].geometry.coordinates,
    [
      [
        [0, 0.5],
        [0.5, 0],
      ],
    ],
    "+/-1e308 overflow scaling at 0"
  );
  t.deepEqual(
    isolines(
      makePointGrid([
        [-1e308, 1e308],
        [1e308, 1e308],
      ]),
      [5e307]
    ).features[0].geometry.coordinates,
    [
      [
        [0, 0.75],
        [0.75, 0],
      ],
    ],
    "+/-1e308 overflow scaling at 5e307"
  );

  const scaled = isolines(
    makePointGrid([
      [0.5, 1],
      [1, 0.5],
    ]),
    [0.8]
  ).features[0].geometry.coordinates;
  const huge = isolines(
    makePointGrid([
      [0.5e308, 1e308],
      [1e308, 0.5e308],
    ]),
    [0.8e308]
  ).features[0].geometry.coordinates;
  t.equal(huge.length, scaled.length, "1e308 saddle segment count");
  for (let i = 0; i < scaled.length; i++) {
    for (let j = 0; j < scaled[i].length; j++) {
      t.ok(
        Math.abs(huge[i][j][0] - scaled[i][j][0]) < 1e-12 &&
          Math.abs(huge[i][j][1] - scaled[i][j][1]) < 1e-12,
        "1e308 saddle connectivity matches scaled"
      );
    }
  }
  t.end();
});

test("isolines -- empty grid, non-mutation, and numeric coercion", (t) => {
  try {
    isolines(featureCollection([]), [1]);
    t.fail("empty FeatureCollection should throw");
  } catch (err) {
    const e = err as Error;
    t.notEqual(e.name, "TypeError", "empty FC does not throw TypeError");
    t.ok(/at least 2x2/.test(e.message), "empty FC throws 2x2 message");
  }

  const nullPropsGrid: FeatureCollection<Point> = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: null,
        geometry: { type: "Point", coordinates: [0, 0] },
      },
      {
        type: "Feature",
        properties: null,
        geometry: { type: "Point", coordinates: [1, 0] },
      },
      {
        type: "Feature",
        properties: null,
        geometry: { type: "Point", coordinates: [0, 1] },
      },
      {
        type: "Feature",
        properties: null,
        geometry: { type: "Point", coordinates: [1, 1] },
      },
    ],
  };
  isolines(nullPropsGrid, [0]);
  t.ok(
    nullPropsGrid.features.every((f) => f.properties === null),
    "isolines does not mutate properties: null"
  );
  gridToMatrix(nullPropsGrid, { flags: false });
  t.ok(
    nullPropsGrid.features.every((f) => f.properties === null),
    "gridToMatrix does not mutate properties: null when flags=false"
  );
  gridToMatrix(nullPropsGrid, { flags: true });
  t.ok(
    nullPropsGrid.features.every((f) =>
      Array.isArray(f.properties?.matrixPosition)
    ),
    "gridToMatrix populates matrixPosition when flags=true"
  );

  for (const bad of [NaN, "", "   ", "abc", true, false, [], {}]) {
    t.throws(
      () =>
        isolines(
          makePointGrid([
            [bad, 10],
            [10, 10],
          ]),
          [5]
        ),
      `rejects invalid z-value ${String(bad)}`
    );
  }

  const numSaddle = isolines(
    makePointGrid([
      [6, 2],
      [2, 6],
    ]),
    [5]
  );
  const strSaddle = isolines(
    makePointGrid([
      ["6", "2"],
      ["2", "6"],
    ]),
    [5]
  );
  t.deepEqual(
    strSaddle.features[0].geometry.coordinates,
    numSaddle.features[0].geometry.coordinates,
    "numeric strings produce identical saddle contours"
  );
  t.end();
});

test("isolines -- validates breaks and breaksProperties", (t) => {
  const grid = makePointGrid([
    [0, 10],
    [10, 0],
  ]);
  for (const bad of [
    NaN,
    Infinity,
    -Infinity,
    "abc",
    "",
    "   ",
    true,
    false,
    null,
    undefined,
    [],
    {},
  ]) {
    t.throws(
      () => isolines(grid, [bad as unknown as number]),
      `rejects invalid break ${String(bad)}`
    );
  }
  for (const bad of ["hello", "", 0, 42, false, true, []]) {
    t.throws(
      () =>
        isolines(grid, [5], {
          breaksProperties: [bad as unknown as Record<string, unknown>],
        }),
      `rejects invalid breaksProperties ${JSON.stringify(bad)}`
    );
  }
  const ok = isolines(grid, [3, 5, 7], {
    breaksProperties: [null, undefined, { name: "b3" }],
  });
  t.equal(ok.features.length, 3, "null/undefined breaksProperties allowed");
  t.equal(ok.features[2].properties.name, "b3");
  t.equal(isolines(grid, []).features.length, 0, "empty breaks returns empty");
  t.end();
});

test("isolines -- antimeridian-wrapped grids without mutating input", (t) => {
  const extended = makePointGrid(
    [
      [0, 10, 10, 0],
      [0, 10, 10, 0],
    ],
    [178, 179, 180, 181],
    [0, 1]
  );
  const expectedCoords = isolines(extended, [5]).features[0].geometry
    .coordinates;

  for (const lons of [
    [178, 179, 180, -179],
    [178, 179, -180, -179],
  ]) {
    const wrapped = makePointGrid(
      [
        [0, 10, 10, 0],
        [0, 10, 10, 0],
      ],
      lons,
      [0, 1]
    );
    const before = wrapped.features.map((f) => [...f.geometry.coordinates]);
    const res = isolines(wrapped, [5]);
    t.deepEqual(
      res.features[0].geometry.coordinates,
      expectedCoords,
      `wrapped ${lons.join(",")} matches extended`
    );
    t.deepEqual(
      wrapped.features.map((f) => f.geometry.coordinates),
      before,
      "does not mutate caller coordinates"
    );
  }

  const gapGrid = makePointGrid(
    [
      [0, 10, 10, 0],
      [0, 10, 10, 0],
    ],
    [178, 179, -179, -178],
    [0, 1]
  );
  const gapXs = isolines(gapGrid, [5])
    .features[0].geometry.coordinates.flat()
    .map((p) => p[0]);
  t.ok(
    Math.min(...gapXs) >= 178 && Math.max(...gapXs) <= 182,
    "wrapped [178,179,-179,-178] stays within [178,182]"
  );

  const horiz = makePointGrid(
    [
      [0, 0, 0, 0],
      [10, 10, 10, 10],
    ],
    [178, 179, -180, -179],
    [0, 1]
  );
  const horizLines = isolines(horiz, [5]).features[0].geometry.coordinates;
  t.equal(horizLines.length, 1, "continuous line across antimeridian");
  t.equal(Math.min(...horizLines[0].map((p) => p[0])), 178);
  t.equal(Math.max(...horizLines[0].map((p) => p[0])), 181);

  // Global, prime-meridian, and already-extended grids remain untouched
  const global2 = makePointGrid(
    [
      [0, 10],
      [0, 10],
    ],
    [-180, 180],
    [0, 1]
  );
  t.deepEqual(
    isolines(global2, [5]).features[0].geometry.coordinates,
    [
      [
        [0, 1],
        [0, 0],
      ],
    ],
    "[-180,180] global grid untouched"
  );

  const global5 = makePointGrid(
    [
      [0, 10, 0, 10, 0],
      [0, 10, 0, 10, 0],
    ],
    [-180, -90, 0, 90, 180],
    [0, 1]
  );
  const g5Xs = isolines(global5, [5])
    .features[0].geometry.coordinates.flat()
    .map((p) => p[0]);
  t.ok(
    Math.min(...g5Xs) < 0 && Math.max(...g5Xs) <= 180,
    "[-180..180] global grid untouched"
  );

  const pm = makePointGrid(
    [
      [0, 10, 0],
      [0, 10, 0],
    ],
    [-10, 0, 10],
    [0, 1]
  );
  const pmXs = isolines(pm, [5])
    .features[0].geometry.coordinates.flat()
    .map((p) => p[0]);
  t.equal(Math.min(...pmXs), -5, "prime-meridian min x untouched");
  t.equal(Math.max(...pmXs), 5, "prime-meridian max x untouched");

  const westExt = makePointGrid(
    [
      [0, 10, 10, 0],
      [0, 10, 10, 0],
    ],
    [-181, -180, -179, -178],
    [0, 1]
  );
  const wXs = isolines(westExt, [5])
    .features[0].geometry.coordinates.flat()
    .map((p) => p[0]);
  t.equal(Math.min(...wXs), -180.5, "west-extended min x untouched");
  t.equal(Math.max(...wXs), -178.5, "west-extended max x untouched");
  t.end();
});
