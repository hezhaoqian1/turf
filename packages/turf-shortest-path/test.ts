import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { truncate } from "@turf/truncate";
import { featureCollection, point } from "@turf/helpers";
import { getCoord } from "@turf/invariant";
import { featureEach } from "@turf/meta";
import { shortestPath } from "./index.js";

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

test("turf-shortest-path", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    // First two features from Collection are Start & End Points
    const start = geojson.features.shift();
    const end = geojson.features.shift();
    // Any remaining features from Collection are obstacles
    const obstacles = geojson;
    const options = geojson.properties;
    options.obstacles = obstacles;

    const path = truncate(shortestPath(start, end, options));
    path.properties["stroke"] = "#F00";
    path.properties["stroke-width"] = 5;

    const results = featureCollection([]);
    if (obstacles) {
      featureEach(obstacles, (obstacle) => {
        results.features.push(obstacle);
      });
    }
    results.features.push(point(getCoord(start), start.properties));
    results.features.push(point(getCoord(end), end.properties));
    results.features.push(path);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEqual(results, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

test("turf-shortest-path -- with polygon feature as obstacle", (t) => {
  const filename = "simple.json";
  const geojson = loadJsonFileSync(directories.in + filename);

  const start = geojson.features.shift();
  const end = geojson.features.shift();
  const obstacle = geojson.features.shift();

  const path = truncate(
    shortestPath(start, end, {
      ...geojson.properties,
      obstacles: obstacle,
    })
  );
  path.properties["stroke"] = "#F00";
  path.properties["stroke-width"] = 5;

  const results = featureCollection([]);
  results.features.push(obstacle);
  results.features.push(point(getCoord(start), start.properties));
  results.features.push(point(getCoord(end), end.properties));
  results.features.push(path);

  t.deepEqual(results, loadJsonFileSync(directories.out + filename), "simple");
  t.end();
});

type ShortestPathOptions = NonNullable<Parameters<typeof shortestPath>[2]>;
type ObstaclesInput = NonNullable<ShortestPathOptions["obstacles"]>;

function makePolygonFeature(rings: number[][][]) {
  return {
    type: "Feature" as const,
    properties: {},
    geometry: {
      type: "Polygon" as const,
      coordinates: rings,
    },
  };
}

function haversinePathKm(coords: number[][]): number {
  const rad = Math.PI / 180;
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const [lon1, lat1] = coords[i];
    const [lon2, lat2] = coords[i + 1];
    const dLat = (lat2 - lat1) * rad;
    const dLon = (lon2 - lon1) * rad;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
    total += 6371.0088 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  return total;
}

test("turf-shortest-path -- unreachable target and blocked endpoints (SHP-1)", (t) => {
  const donut = makePolygonFeature([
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

  t.throws(
    () => shortestPath([5, 5], [15, 5], { obstacles: donut, resolution: 50 }),
    /no path found/,
    "throws when target is unreachable across a holed-polygon donut"
  );

  const reachableDonut = makePolygonFeature([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [2, 2],
      [2, 8],
      [8, 8],
      [8, 2],
      [2, 2],
    ],
  ]);
  const holePath = shortestPath([3, 5], [7, 5], {
    obstacles: reachableDonut,
    resolution: 50,
  });
  t.equal(holePath.geometry.type, "LineString", "routes inside free hole");

  const block = makePolygonFeature([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  t.throws(
    () => shortestPath([5, 5], [15, 5], { obstacles: block, resolution: 50 }),
    /inside an obstacle/,
    "throws when start is inside an obstacle"
  );
  t.throws(
    () => shortestPath([15, 5], [5, 5], { obstacles: block, resolution: 50 }),
    /inside an obstacle/,
    "throws when end is inside an obstacle"
  );

  const offsetSmallBlock = makePolygonFeature([
    [
      [0.15, -0.1],
      [0.22, -0.1],
      [0.22, 0.1],
      [0.15, 0.1],
      [0.15, -0.1],
    ],
  ]);
  t.throws(
    () => shortestPath([0, 0], [0.5, 0], { obstacles: offsetSmallBlock }),
    /no unobstructed path found/,
    "throws when coarse resolution collapses endpoints onto one cell across obstacle"
  );

  t.end();
});

test("turf-shortest-path -- stale/6D obstacles.bbox, no mutation, frozen obstacles (SHP-2)", (t) => {
  const poly = makePolygonFeature([
    [
      [2, 2],
      [4, 2],
      [4, 4],
      [2, 4],
      [2, 2],
    ],
  ]);
  const cleanFc = featureCollection([poly]);
  const expected = shortestPath([0, 3], [10, 3], {
    obstacles: cleanFc,
    resolution: 50,
  });

  const staleFc = featureCollection([poly], { bbox: [2, 2, 4, 4] });
  const stalePath = shortestPath([0, 3], [10, 3], {
    obstacles: staleFc,
    resolution: 50,
  });
  t.deepEqual(
    stalePath.geometry.coordinates,
    expected.geometry.coordinates,
    "ignores stale obstacles.bbox"
  );
  t.equal(staleFc.features.length, 1, "does not mutate obstacles.features");

  const fc6d = featureCollection([poly], {
    bbox: [0, 0, 0, 10, 10, 500],
  });
  const path6d = shortestPath([0, 3], [10, 3], {
    obstacles: fc6d,
    resolution: 50,
  });
  t.deepEqual(
    path6d.geometry.coordinates,
    expected.geometry.coordinates,
    "ignores 6D obstacles.bbox"
  );
  t.equal(fc6d.features.length, 1, "does not leak endpoints into 6D obstacles");

  const frozenFc = featureCollection([poly]);
  Object.freeze(frozenFc.features);
  const frozenPath = shortestPath([0, 3], [10, 3], {
    obstacles: frozenFc,
    resolution: 50,
  });
  t.deepEqual(
    frozenPath.geometry.coordinates,
    expected.geometry.coordinates,
    "handles frozen obstacles.features cleanly"
  );

  t.end();
});

test("turf-shortest-path -- resolution validation and ULP guard (SHP-3)", (t) => {
  const block = makePolygonFeature([
    [
      [2, -2],
      [6, -2],
      [6, 2],
      [2, 2],
      [2, -2],
    ],
  ]);

  const badResolutions: unknown[] = [
    0,
    -1,
    NaN,
    Infinity,
    -Infinity,
    true,
    false,
    "50",
    null,
  ];
  for (const res of badResolutions) {
    t.throws(
      () =>
        shortestPath([0, 0], [10, 0], {
          obstacles: block,
          resolution: res as number,
        }),
      /options\.resolution must be a number, greater than 0/,
      `rejects invalid resolution ${String(res)}`
    );
  }

  const tinyBlock = makePolygonFeature([
    [
      [100.3, -0.2],
      [100.7, -0.2],
      [100.7, 0.2],
      [100.3, 0.2],
      [100.3, -0.2],
    ],
  ]);
  t.throws(
    () =>
      shortestPath([100, 0], [101, 0], {
        obstacles: tinyBlock,
        resolution: 1e-13,
      }),
    /resolution is too small/,
    "rejects ULP-underflow resolution without hanging"
  );

  t.end();
});

test("turf-shortest-path -- null geometry, city-scale, zero-span, non-finite, polar, cloning (SHP-4)", (t) => {
  const nullFeature = {
    type: "Feature" as const,
    properties: {},
    geometry: null,
  };
  const startCoord = [0, 0];
  const endCoord = [10, 0];
  const nullPath = shortestPath(startCoord, endCoord, {
    obstacles: nullFeature as unknown as ObstaclesInput,
    resolution: 50,
  });
  t.deepEqual(
    nullPath.geometry.coordinates,
    [
      [0, 0],
      [10, 0],
    ],
    "Feature(null) obstacle returns direct path"
  );
  t.notEqual(
    nullPath.geometry.coordinates[0],
    startCoord,
    "clones start coordinate"
  );
  t.notEqual(
    nullPath.geometry.coordinates[1],
    endCoord,
    "clones end coordinate"
  );

  const nullFcSame = shortestPath([5, 5], [5, 5], {
    obstacles: {
      type: "FeatureCollection",
      features: [nullFeature],
    } as unknown as ObstaclesInput,
    resolution: 50,
  });
  t.deepEqual(
    nullFcSame.geometry.coordinates,
    [
      [5, 5],
      [5, 5],
    ],
    "FeatureCollection([Feature(null)]) with identical endpoints succeeds"
  );

  const mixedPath = shortestPath([0, 5], [10, 5], {
    obstacles: {
      type: "FeatureCollection",
      features: [
        makePolygonFeature([
          [
            [4, 2],
            [6, 2],
            [6, 8],
            [4, 8],
            [4, 2],
          ],
        ]),
        nullFeature,
      ],
    } as unknown as ObstaclesInput,
    resolution: 50,
  });
  t.ok(
    mixedPath.geometry.coordinates.length > 2,
    "filters Feature(null) inside FeatureCollection and routes around valid polygons"
  );

  const centeredSmallBlock = makePolygonFeature([
    [
      [0.1, -0.1],
      [0.4, -0.1],
      [0.4, 0.1],
      [0.1, 0.1],
      [0.1, -0.1],
    ],
  ]);
  t.throws(
    () => shortestPath([0, 0], [0.5, 0], { obstacles: centeredSmallBlock }),
    /no unobstructed path found/,
    "city-scale default resolution throws clean Error rather than TypeError"
  );

  const vertDegenerate = makePolygonFeature([
    [
      [0, 2],
      [0, 5],
      [0, 8],
      [0, 2],
    ],
  ]);
  const zeroSpanPath = shortestPath([0, 0], [0, 10], {
    obstacles: vertDegenerate,
    resolution: 50,
  });
  t.deepEqual(
    zeroSpanPath.geometry.coordinates,
    [
      [0, 0],
      [0, 10],
    ],
    "handles zero-span vertical bounding box cleanly"
  );

  t.throws(
    () => shortestPath([Infinity, 0], [10, 0]),
    /finite numbers/,
    "rejects non-finite start coordinates"
  );
  t.throws(
    () => shortestPath([0, 0], [10, NaN]),
    /finite numbers/,
    "rejects non-finite end coordinates"
  );

  const sExact = (-90 + 0.075 * -80) / 1.075;
  const southPolePoly = makePolygonFeature([
    [
      [2, sExact],
      [8, sExact],
      [8, -80],
      [2, -80],
      [2, sExact],
    ],
  ]);
  const southPolarPath = shortestPath([0, sExact], [10, -80], {
    obstacles: southPolePoly,
    resolution: 50,
  });
  t.ok(
    southPolarPath.geometry.coordinates.length > 2,
    "handles exact -90 scaled latitude without rhumbDestination crash"
  );

  const nExact = (90 + 0.075 * 80) / 1.075;
  const northPolePoly = makePolygonFeature([
    [
      [2, 80],
      [8, 80],
      [8, nExact],
      [2, nExact],
      [2, 80],
    ],
  ]);
  const northPolarPath = shortestPath([0, 80], [10, nExact], {
    obstacles: northPolePoly,
    resolution: 50,
  });
  t.ok(
    northPolarPath.geometry.coordinates.length > 2,
    "handles exact +90 scaled latitude without polar fold-back crash"
  );

  t.end();
});

test("turf-shortest-path -- admissible diagonal heuristic optimality (SHP-5)", (t) => {
  const obstacles = featureCollection([
    makePolygonFeature([
      [
        [2, 0],
        [3, 0],
        [3, 6],
        [2, 6],
        [2, 0],
      ],
    ]),
    makePolygonFeature([
      [
        [4, 3],
        [8, 3],
        [8, 4],
        [4, 4],
        [4, 3],
      ],
    ]),
    makePolygonFeature([
      [
        [4, 4],
        [5, 4],
        [5, 9],
        [4, 9],
        [4, 4],
      ],
    ]),
  ]);

  const path = shortestPath([0, 1], [9, 8], {
    obstacles,
    resolution: 50,
  });
  const km = haversinePathKm(path.geometry.coordinates);
  t.ok(
    km < 1730,
    `diagonal heuristic finds shorter path (${km.toFixed(2)} km < 1730 km vs 1738.95 km Manhattan)`
  );

  t.end();
});
