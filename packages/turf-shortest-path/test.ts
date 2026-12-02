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
import { Graph, astar } from "./lib/javascript-astar.js";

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

function segmentCrossesRectInterior(
  a: number[],
  b: number[],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): boolean {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const checks: [number, number][] = [
    [-dx, a[0] - minX],
    [dx, maxX - a[0]],
    [-dy, a[1] - minY],
    [dy, maxY - a[1]],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q <= 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t1 - t0 > 1e-12;
}

function pathCrossesRectInterior(
  coords: number[][],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): boolean {
  for (let i = 0; i < coords.length - 1; i++) {
    if (
      segmentCrossesRectInterior(
        coords[i],
        coords[i + 1],
        minX,
        minY,
        maxX,
        maxY
      )
    ) {
      return true;
    }
  }
  return false;
}

test("turf-shortest-path -- wide longitude spans and antimeridian safety (SHP-6)", (t) => {
  // Repro 1A: 300-degree span across prime meridian
  const obs1a = makePolygonFeature([
    [
      [-10, -5],
      [10, -5],
      [10, 5],
      [-10, 5],
      [-10, -5],
    ],
  ]);
  const path1a = shortestPath([-150, 0], [150, 0], {
    obstacles: obs1a,
    resolution: 100,
  });
  const coords1a = path1a.geometry.coordinates;
  t.notOk(
    pathCrossesRectInterior(coords1a, -9.5, -4.5, 9.5, 4.5),
    "300-deg span routes around central obstacle without piercing obstacle core"
  );
  const detourPts1a = coords1a.filter(
    (c) => Math.abs(c[0]) <= 10 && Math.abs(c[1]) >= 5
  );
  t.ok(
    detourPts1a.length >= 2,
    `300-deg span routes along obstacle exterior at ~100km resolution (${detourPts1a.length} exterior waypoints)`
  );
  // Taller 300-deg obstacle where wrapped cellWidth on HEAD slices deep through core
  const obs1aTall = makePolygonFeature([
    [
      [-10, -20],
      [10, -20],
      [10, 20],
      [-10, 20],
      [-10, -20],
    ],
  ]);
  const path1aTall = shortestPath([-150, 0], [150, 0], {
    obstacles: obs1aTall,
    resolution: 100,
  });
  t.notOk(
    pathCrossesRectInterior(path1aTall.geometry.coordinates, -9, -18, 9, 18),
    "300-deg tall obstacle routes around without wrapped-width core piercing"
  );

  // Repro 1B: 313-degree high-latitude span where spherical snapping wraps across +/-180
  const obs1b = makePolygonFeature([
    [
      [-5, 84],
      [5, 84],
      [5, 86],
      [-5, 86],
      [-5, 84],
    ],
  ]);
  const path1b = shortestPath(
    [-156.52173913043478, 85],
    [156.52173913043478, 85],
    {
      obstacles: obs1b,
      resolution: 50,
    }
  );
  const coords1b = path1b.geometry.coordinates;
  t.ok(
    coords1b.length > 3 && coords1b[1][0] < 0,
    "313-deg high-lat span does not snap start across +/-180"
  );
  t.notOk(
    pathCrossesRectInterior(coords1b, -5, 84.3, 5, 85.7),
    "313-deg high-lat span routes around obstacle without slicing through its middle"
  );

  // Repro 1C: 313-degree polar-touching span (scaled width === 360 deg)
  const obs1c = makePolygonFeature([
    [
      [-5, 84],
      [5, 84],
      [5, 89.95],
      [-5, 89.95],
      [-5, 84],
    ],
  ]);
  let path1c: ReturnType<typeof shortestPath> | undefined;
  t.doesNotThrow(() => {
    path1c = shortestPath([-156.52173913043478, 85], [156.52173913043478, 85], {
      obstacles: obs1c,
      resolution: 50,
    });
  }, "polar 360-deg scaled span does not throw false zero-width error");
  t.ok(
    path1c !== undefined &&
      !pathCrossesRectInterior(path1c.geometry.coordinates, -5, 84, 5, 89.95),
    "polar 360-deg scaled span routes around obstacle without piercing interior"
  );

  // Repro 1D: exact 360-degree equatorial span [-180, 0] -> [180, 0]
  let path1d: ReturnType<typeof shortestPath> | undefined;
  t.doesNotThrow(() => {
    path1d = shortestPath([-180, 0], [180, 0], {
      obstacles: obs1a,
      resolution: 100,
    });
  }, "360-deg equatorial span does not throw false zero-width error");
  t.ok(
    path1d !== undefined &&
      path1d.geometry.coordinates.every((c) => c[0] >= -180 && c[0] <= 180),
    "360-deg equatorial span keeps all longitudes within [-180, 180]"
  );
  t.ok(
    path1d !== undefined &&
      !pathCrossesRectInterior(path1d.geometry.coordinates, -10, -5, 10, 5),
    "360-deg equatorial span routes around obstacle without piercing interior"
  );

  // Narrow box touching antimeridian [-179, -160]
  const obsAnti = makePolygonFeature([
    [
      [-172, -3],
      [-168, -3],
      [-168, 3],
      [-172, 3],
      [-172, -3],
    ],
  ]);
  const pathAnti = shortestPath([-179, 0], [-160, 0], {
    obstacles: obsAnti,
    resolution: 50,
  });
  t.ok(
    pathAnti.geometry.coordinates.every((c) => c[0] >= -180 && c[0] <= -150),
    "near-antimeridian box does not wrap across +/-180"
  );
  t.notOk(
    pathCrossesRectInterior(pathAnti.geometry.coordinates, -172, -3, -168, 3),
    "near-antimeridian box routes around obstacle without inflated wrapped cellWidth"
  );

  t.end();
});

test("turf-shortest-path -- enclosed holes, thin walls, pinch-points, connectors (SHP-7)", (t) => {
  // Repro 2A: trapped inside small enclosed donut hole at coarse resolution
  const coarseDonut = makePolygonFeature([
    [
      [-0.8, -0.8],
      [0.8, -0.8],
      [0.8, 0.8],
      [-0.8, 0.8],
      [-0.8, -0.8],
    ],
    [
      [-0.5, -0.5],
      [-0.5, 0.5],
      [0.5, 0.5],
      [0.5, -0.5],
      [-0.5, -0.5],
    ],
  ]);
  t.throws(
    () =>
      shortestPath([0, 0], [5, 0], {
        obstacles: coarseDonut,
        resolution: 100,
      }),
    /no (unobstructed )?path found/,
    "throws when start is trapped inside a coarse-grid enclosed polygon hole"
  );
  t.throws(
    () =>
      shortestPath([5, 0], [0, 0], {
        obstacles: coarseDonut,
        resolution: 100,
      }),
    /no (unobstructed )?path found/,
    "throws when end is trapped inside a coarse-grid enclosed polygon hole"
  );

  // Multi-polygon thin-walled closed room (no GeoJSON interior rings)
  const closedRoom = featureCollection([
    makePolygonFeature([
      [
        [-0.8, 0.5],
        [0.8, 0.5],
        [0.8, 0.8],
        [-0.8, 0.8],
        [-0.8, 0.5],
      ],
    ]),
    makePolygonFeature([
      [
        [-0.8, -0.8],
        [0.8, -0.8],
        [0.8, -0.5],
        [-0.8, -0.5],
        [-0.8, -0.8],
      ],
    ]),
    makePolygonFeature([
      [
        [-0.8, -0.8],
        [-0.5, -0.8],
        [-0.5, 0.8],
        [-0.8, 0.8],
        [-0.8, -0.8],
      ],
    ]),
    makePolygonFeature([
      [
        [0.5, -0.8],
        [0.8, -0.8],
        [0.8, 0.8],
        [0.5, 0.8],
        [0.5, -0.8],
      ],
    ]),
  ]);
  t.throws(
    () =>
      shortestPath([0, 0], [5, 0], {
        obstacles: closedRoom,
        resolution: 100,
      }),
    /no (unobstructed )?path found/,
    "throws when start is enclosed by multi-polygon thin walls"
  );

  // Thin vertical wall narrower than cell width
  const thinWall = makePolygonFeature([
    [
      [0.4, -2],
      [0.6, -2],
      [0.6, 2],
      [0.4, 2],
      [0.4, -2],
    ],
  ]);
  const thinWallPath = shortestPath([0, 0], [1, 0], {
    obstacles: thinWall,
    resolution: 100,
  });
  t.notOk(
    pathCrossesRectInterior(thinWallPath.geometry.coordinates, 0.4, -2, 0.6, 2),
    "routes around thin wall narrower than cell width instead of tunneling through"
  );

  // Endpoint close to thin wall: fallback picks unobstructed neighbor on start side
  const closeWall = makePolygonFeature([
    [
      [0.05, -2],
      [0.15, -2],
      [0.15, 2],
      [0.05, 2],
      [0.05, -2],
    ],
  ]);
  const closeWallPath = shortestPath([0, 0], [1, 0], {
    obstacles: closeWall,
    resolution: 100,
  });
  t.notOk(
    pathCrossesRectInterior(
      closeWallPath.geometry.coordinates,
      0.05,
      -2,
      0.15,
      2
    ),
    "endpoint adjacent to thin wall uses unobstructed connector and routes around wall"
  );

  // Repro 2B: diagonal pinch-point between two touching obstacle corners
  const pinchObstacles = featureCollection([
    makePolygonFeature([
      [
        [0, 0],
        [2, 0],
        [2, 2],
        [0, 2],
        [0, 0],
      ],
    ]),
    makePolygonFeature([
      [
        [-2, -2],
        [0, -2],
        [0, 0],
        [-2, 0],
        [-2, -2],
      ],
    ]),
  ]);
  const pinchPath = shortestPath([-1, 1], [1, -1], {
    obstacles: pinchObstacles,
    resolution: 150,
  });
  const pinchCoords = pinchPath.geometry.coordinates;
  t.ok(
    pinchCoords.length > 3 &&
      pinchCoords.some((c) => Math.abs(c[0]) > 1.5 || Math.abs(c[1]) > 1.5),
    "does not squeeze diagonally through touching obstacle pinch-point at (0,0)"
  );

  // Direct Graph pinch-point check
  const pinchGraph = new Graph(
    [
      [1, 0],
      [0, 1],
    ],
    { diagonal: true }
  );
  const pinchSearch = astar.search(
    pinchGraph,
    pinchGraph.grid[0][0],
    pinchGraph.grid[1][1]
  );
  t.equal(
    pinchSearch.length,
    0,
    "Graph.neighbors disallows diagonal move when both cardinal neighbors are walls"
  );

  t.end();
});

test("turf-shortest-path -- admissible diagonal heuristic matches exact step cost (SHP-8)", (t) => {
  const unitGraph = new Graph(
    [
      [1, 1],
      [1, 1],
    ],
    { diagonal: true }
  );
  const diagCost = unitGraph.grid[1][1].getCost(unitGraph.grid[0][0]);

  for (const n of [1, 100, 700, 10000]) {
    const h = astar.heuristics.diagonal({ x: 0, y: 0 }, { x: n, y: n });
    const exactCost = n * diagCost;
    t.ok(
      h <= exactCost + 1e-12 && h <= exactCost,
      `diagonal heuristic is admissible for ${n} diagonal steps (${h} <= ${exactCost})`
    );
  }

  // Verify A* matches exact Dijkstra optimal cost on an obstacle maze
  const size = 40;
  const grid: number[][] = Array.from({ length: size }, () =>
    Array(size).fill(1)
  );
  for (let i = 5; i < 35; i++) {
    grid[i][15] = 0;
    grid[39 - i][25] = 0;
  }
  const gAstar = new Graph(grid, { diagonal: true });
  const pathAstar = astar.search(
    gAstar,
    gAstar.grid[2][2],
    gAstar.grid[37][37]
  );
  const gDijkstra = new Graph(grid, { diagonal: true });
  const pathDijkstra = astar.search(
    gDijkstra,
    gDijkstra.grid[2][2],
    gDijkstra.grid[37][37],
    { heuristic: () => 0 }
  );
  const costAstar = pathAstar[pathAstar.length - 1].g;
  const costDijkstra = pathDijkstra[pathDijkstra.length - 1].g;
  t.ok(
    Math.abs(costAstar - costDijkstra) <= 1e-9,
    `A* cost (${costAstar.toFixed(6)}) matches Dijkstra optimal cost (${costDijkstra.toFixed(6)})`
  );

  t.end();
});

function isValidWgs84Path(coords: number[][]): boolean {
  return (
    coords.length >= 2 &&
    coords.every(
      (c) =>
        Number.isFinite(c[0]) &&
        Number.isFinite(c[1]) &&
        c[0] >= -180 &&
        c[0] <= 180 &&
        c[1] > -90 &&
        c[1] < 90
    )
  );
}

test("turf-shortest-path -- southern hemisphere and cross-equator reference latitude (SHP-9)", (t) => {
  // Repro 1: SH route [10, -85] -> [60, -20] where refLat=south collapses horizontal grid
  const obsSh = makePolygonFeature([
    [
      [30, -60],
      [40, -60],
      [40, -50],
      [30, -50],
      [30, -60],
    ],
  ]);
  let pathSh: ReturnType<typeof shortestPath> | undefined;
  t.doesNotThrow(() => {
    pathSh = shortestPath([10, -85], [60, -20], {
      obstacles: obsSh,
      resolution: 100,
    });
  }, "SH route [10,-85]->[60,-20] does not throw false no-path-found");
  t.ok(
    pathSh !== undefined &&
      isValidWgs84Path(pathSh.geometry.coordinates) &&
      !pathCrossesRectInterior(pathSh.geometry.coordinates, 30, -60, 40, -50),
    "SH route [10,-85]->[60,-20] stays within WGS84 bounds and avoids obstacle"
  );

  // Repro 2: Cross-equator route [-179, -73] -> [-179, 67] near antimeridian
  const obsCrossEq = makePolygonFeature([
    [
      [-179, -10],
      [-175, -10],
      [-175, 10],
      [-179, 10],
      [-179, -10],
    ],
  ]);
  let pathCrossEq: ReturnType<typeof shortestPath> | undefined;
  t.doesNotThrow(() => {
    pathCrossEq = shortestPath([-179, -73], [-179, 67], {
      obstacles: obsCrossEq,
      resolution: 100,
    });
  }, "cross-equator route [-179,-73]->[-179,67] does not throw false no-path-found");
  t.ok(
    pathCrossEq !== undefined &&
      isValidWgs84Path(pathCrossEq.geometry.coordinates) &&
      !pathCrossesRectInterior(
        pathCrossEq.geometry.coordinates,
        -179,
        -10,
        -175,
        10
      ),
    "cross-equator route [-179,-73]->[-179,67] stays within WGS84 bounds and avoids obstacle"
  );

  // Repro 3: Wide high-lat SH route [-150, -89] -> [150, -80] where hitsPole=false collapsed columns to 158 deg
  const obsShWide = makePolygonFeature([
    [
      [-10, -86],
      [10, -86],
      [10, -83],
      [-10, -83],
      [-10, -86],
    ],
  ]);
  let pathShWide: ReturnType<typeof shortestPath> | undefined;
  t.doesNotThrow(() => {
    pathShWide = shortestPath([-150, -89], [150, -80], {
      obstacles: obsShWide,
      resolution: 100,
    });
  }, "wide SH route [-150,-89]->[150,-80] does not throw");
  const shWideCoords = pathShWide?.geometry.coordinates ?? [];
  const maxLonShWide =
    shWideCoords.length > 0
      ? Math.max(...shWideCoords.map((c) => c[0]))
      : Infinity;
  t.ok(
    pathShWide !== undefined &&
      isValidWgs84Path(shWideCoords) &&
      !pathCrossesRectInterior(shWideCoords, -10, -86, 10, -83) &&
      maxLonShWide <= 155,
    `wide SH route [-150,-89]->[150,-80] avoids grid collapse overshoot and obstacle (maxLon=${maxLonShWide.toFixed(2)} deg)`
  );

  // Tight obstacle blocking the single interior column when SH refLat collapses to -89.675
  const obsShWideTall = makePolygonFeature([
    [
      [-10, -88.8],
      [10, -88.8],
      [10, -82],
      [-10, -82],
      [-10, -88.8],
    ],
  ]);
  let pathShWideTall: ReturnType<typeof shortestPath> | undefined;
  t.doesNotThrow(() => {
    pathShWideTall = shortestPath([-150, -89], [150, -80], {
      obstacles: obsShWideTall,
      resolution: 100,
    });
  }, "wide SH route [-150,-89]->[150,-80] with tall barrier does not collapse grid");
  t.ok(
    pathShWideTall !== undefined &&
      isValidWgs84Path(pathShWideTall.geometry.coordinates) &&
      !pathCrossesRectInterior(
        pathShWideTall.geometry.coordinates,
        -10,
        -88.8,
        10,
        -82
      ),
    "wide SH route with tall barrier stays within WGS84 bounds and avoids obstacle"
  );

  // Repro 4: [10, 0] -> [155, -83.5] combining SH/equator refLat and Mercator scale blowup
  const obsBlowup = makePolygonFeature([
    [
      [70, -50],
      [90, -50],
      [90, -30],
      [70, -30],
      [70, -50],
    ],
  ]);
  let pathBlowup: ReturnType<typeof shortestPath> | undefined;
  t.doesNotThrow(() => {
    pathBlowup = shortestPath([10, 0], [155, -83.5], {
      obstacles: obsBlowup,
      resolution: 100,
    });
  }, "route [10,0]->[155,-83.5] does not throw");
  t.ok(
    pathBlowup !== undefined &&
      isValidWgs84Path(pathBlowup.geometry.coordinates) &&
      !pathCrossesRectInterior(
        pathBlowup.geometry.coordinates,
        70,
        -50,
        90,
        -30
      ),
    "route [10,0]->[155,-83.5] stays within [-180,180]x(-90,90) and avoids obstacle"
  );

  t.end();
});

test("turf-shortest-path -- Mercator scale overflow fallback guards (SHP-10)", (t) => {
  // Repro 5: Bering/Chukchi Sea [-179, 70] -> [-179, 85] where scale(1.15) pushes west past -180
  const obsBering = makePolygonFeature([
    [
      [-179, 76],
      [-169, 76],
      [-169, 79],
      [-179, 79],
      [-179, 76],
    ],
  ]);
  let pathBering: ReturnType<typeof shortestPath> | undefined;
  t.doesNotThrow(() => {
    pathBering = shortestPath([-179, 70], [-179, 85], {
      obstacles: obsBering,
      resolution: 50,
    });
  }, "Bering/Chukchi route [-179,70]->[-179,85] does not throw");
  t.ok(
    pathBering !== undefined &&
      isValidWgs84Path(pathBering.geometry.coordinates) &&
      !pathCrossesRectInterior(
        pathBering.geometry.coordinates,
        -179,
        76,
        -169,
        79
      ),
    "Bering/Chukchi route [-179,70]->[-179,85] stays within [-180,180] and avoids obstacle"
  );

  // Repro 6: [10, 0] -> [155, -83.7205] where Mercator scale hits south=-90 and throws
  const obsSouth90 = makePolygonFeature([
    [
      [70, -50],
      [90, -50],
      [90, -30],
      [70, -30],
      [70, -50],
    ],
  ]);
  let pathSouth90: ReturnType<typeof shortestPath> | undefined;
  t.doesNotThrow(() => {
    pathSouth90 = shortestPath([10, 0], [155, -83.7205], {
      obstacles: obsSouth90,
      resolution: 100,
    });
  }, "route [10,0]->[155,-83.7205] does not hit south=-90 and throw");
  t.ok(
    pathSouth90 !== undefined &&
      isValidWgs84Path(pathSouth90.geometry.coordinates) &&
      !pathCrossesRectInterior(
        pathSouth90.geometry.coordinates,
        70,
        -50,
        90,
        -30
      ),
    "route [10,0]->[155,-83.7205] stays within [-180,180]x(-90,90) and avoids obstacle"
  );

  // Symmetric east-antimeridian and northern-pole Mercator overflow guards
  const obsEastAnti = makePolygonFeature([
    [
      [169, 76],
      [179, 76],
      [179, 79],
      [169, 79],
      [169, 76],
    ],
  ]);
  const pathEastAnti = shortestPath([179, 70], [179, 85], {
    obstacles: obsEastAnti,
    resolution: 50,
  });
  t.ok(
    isValidWgs84Path(pathEastAnti.geometry.coordinates) &&
      !pathCrossesRectInterior(
        pathEastAnti.geometry.coordinates,
        169,
        76,
        179,
        79
      ),
    "east-antimeridian high-lat route [179,70]->[179,85] stays within [-180,180] and avoids obstacle"
  );

  const obsNorth90 = makePolygonFeature([
    [
      [70, 30],
      [90, 30],
      [90, 50],
      [70, 50],
      [70, 30],
    ],
  ]);
  const pathNorth90 = shortestPath([10, 0], [155, 83.7205], {
    obstacles: obsNorth90,
    resolution: 100,
  });
  t.ok(
    isValidWgs84Path(pathNorth90.geometry.coordinates) &&
      !pathCrossesRectInterior(
        pathNorth90.geometry.coordinates,
        70,
        30,
        90,
        50
      ),
    "symmetric NH route [10,0]->[155,83.7205] stays within [-180,180]x(-90,90) and avoids obstacle"
  );

  t.end();
});
