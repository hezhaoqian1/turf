import type {
  Feature,
  FeatureCollection,
  Geometry,
  GeometryCollection,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";
import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import {
  degreesToRadians,
  featureCollection,
  multiPolygon,
  point,
  polygon,
  radiansToDegrees,
} from "@turf/helpers";
import { toMercator } from "@turf/projection";
import { truncate } from "@turf/truncate";
import { orthogonalize } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
  unchanged: path.join(__dirname, "test", "unchanged") + path.sep,
};

const fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename) as Feature<
      Polygon | MultiPolygon
    >,
  };
});

const unchangedFixtures = fs
  .readdirSync(directories.unchanged)
  .map((filename) => ({
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.unchanged + filename) as Feature<
      Polygon | MultiPolygon
    >,
  }));

const nearSquare = polygon([
  [
    [0, 0],
    [0.001, 0.00005],
    [0.00095, 0.001],
    [-0.00005, 0.00095],
    [0, 0],
  ],
]);

const nearSquareShifted = nearSquare.geometry.coordinates[0].map(([x, y]) => [
  x + 1,
  y,
]);

const getAngles = (ring: Position[]) =>
  ring.slice(0, -1).map((position, i) => {
    const previous = ring[(i + ring.length - 2) % (ring.length - 1)];
    const [ax, ay] = [previous[0] - position[0], previous[1] - position[1]];
    const [bx, by] = [
      ring[i + 1][0] - position[0],
      ring[i + 1][1] - position[1],
    ];
    return radiansToDegrees(
      Math.atan2(Math.abs(ax * by - ay * bx), ax * bx + ay * by)
    );
  });

const getErrorDegrees = (before: number[], after: number[]) =>
  after.reduce(
    (sum, angle, i) =>
      Math.abs(before[i] - 90) < 15 ? sum + Math.abs(angle - 90) : sum,
    0
  );

const assertSquare = (t: test.Test, ring: Position[]) => {
  getAngles(ring).forEach((angle, i) => {
    t.ok(Math.abs(angle - 90) < 0.5, `corner ${i} is within 0.5° of square`);
  });
};

test("orthogonalize", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    const squared = orthogonalize(geojson, geojson.properties ?? {});
    squared.properties = { stroke: "#F00", "stroke-width": 4 };
    const result = featureCollection([
      truncate(squared, { precision: 7 }),
      geojson,
    ]);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, result);
    t.deepEqual(result, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

test("orthogonalize -- squares corners on the ground", (t) => {
  const rectangle = fixtures.find(({ name }) => name === "rectangle")!.geojson;
  assertSquare(
    t,
    toMercator(orthogonalize(rectangle)).geometry.coordinates[0] as Position[]
  );
  t.end();
});

test("orthogonalize -- squares a ring running past the antimeridian", (t) => {
  const expected = orthogonalize(nearSquare).geometry.coordinates[0];
  for (const offset of [179.9995, -180.0005, 181]) {
    const translated = polygon([
      nearSquare.geometry.coordinates[0].map(([longitude, latitude]) => [
        longitude + offset,
        latitude,
      ]),
    ]);
    const actual = orthogonalize(translated).geometry.coordinates[0];
    actual.forEach(([longitude, latitude], i) => {
      t.ok(
        Math.abs(longitude - expected[i][0] - offset) < 1e-8 &&
          Math.abs(latitude - expected[i][1]) < 1e-8,
        `corner ${i} keeps its longitude range at ${offset}°`
      );
    });
  }
  t.end();
});

test("orthogonalize -- merges a very short edge wherever it is", (t) => {
  const [a, b, c, d] = nearSquare.geometry.coordinates[0];
  const toward = (x: number, y: number) => [
    b[0] + (4.5e-7 * x) / Math.hypot(x, y),
    b[1] + (4.5e-7 * y) / Math.hypot(x, y),
  ];
  const short = [-0.00000045, 0.00000045];
  const rings: Record<string, Position[]> = {
    "repeated vertex": [a, b, b, c, d, a],
    "along the previous wall": [a, b, toward(1, 0.05), c, d, a],
    "along the next wall": [a, b, toward(-0.05, 0.95), c, d, a],
    "at a diagonal": [a, b, toward(1, 1 / 3), c, d, a],
    "at a backward diagonal": [a, b, toward(-1, 1 / 3), c, d, a],
    "first edge": [a, short, b, c, d, a],
    "closing edge": [a, b, c, d, short, a],
  };
  for (const [name, ring] of Object.entries(rings)) {
    const { coordinates } = orthogonalize(polygon([ring])).geometry;
    t.equal(coordinates[0].length, 5, `merges the ${name}`);
    t.deepEqual(coordinates[0][0], coordinates[0][4], `${name} stays closed`);
    assertSquare(t, toMercator(polygon(coordinates)).geometry.coordinates[0]);
  }
  t.end();
});

test("orthogonalize -- squares a corner within both the right and flat tolerances", (t) => {
  const { coordinates } = orthogonalize(
    polygon([
      [
        [0, 0],
        [0.001, 0],
        [0.001176, 0.001],
        [0.000176, 0.001],
        [0, 0],
      ],
    ]),
    { toleranceDegrees: 45, flatToleranceDegrees: 90 }
  ).geometry;
  assertSquare(t, toMercator(polygon(coordinates)).geometry.coordinates[0]);
  t.end();
});

test("orthogonalize -- does not fold a sharp spike flat", (t) => {
  const ring = toMercator(
    orthogonalize(
      polygon([
        [
          [0, 0],
          [0.001, 0],
          [0.001, 0.00055],
          [0.00055, 0.001],
          [0.0005, 0.003],
          [0.00045, 0.001],
          [0, 0.00055],
          [0, 0],
        ],
      ])
    )
  ).geometry.coordinates[0];
  t.ok(getAngles(ring)[4] > 0.57, "spike keeps its width");
  t.end();
});

test("orthogonalize -- leaves a ring unchanged if squaring would damage it", (t) => {
  for (const { name, geojson } of unchangedFixtures) {
    t.deepEqual(
      orthogonalize(geojson, geojson.properties ?? {}),
      geojson,
      name
    );
    const reversed = structuredClone(geojson);
    const { geometry } = reversed;
    const rings =
      geometry.type === "Polygon"
        ? geometry.coordinates
        : geometry.coordinates.flat();
    for (const ring of rings) ring.reverse();
    t.deepEqual(
      orthogonalize(reversed, reversed.properties ?? {}),
      reversed,
      `${name} reversed`
    );
  }
  t.end();
});

test("orthogonalize -- compromises on a ring it can't square", (t) => {
  const triangle = polygon([
    [
      [0, 0],
      [0.0005, 0],
      [0.00025, 0.003],
      [0, 0],
    ],
  ]);
  const squared = orthogonalize(triangle);
  t.notDeepEqual(squared, triangle, "moves the ring");
  const start = toMercator(triangle).geometry.coordinates[0];
  const end = toMercator(squared).geometry.coordinates[0];
  const [before, after] = [getAngles(start), getAngles(end)];
  t.ok(
    getErrorDegrees(before, after) < getErrorDegrees(before, before) + 1e-6,
    "gets no further from square"
  );
  t.ok(
    after.every((angle) => angle > 0.1),
    "does not fold"
  );
  const moved = Math.max(
    ...end.map((position, i) =>
      Math.hypot(position[0] - start[i][0], position[1] - start[i][1])
    )
  );
  t.ok(moved < 40, `stays near its input, moved ${moved} m`);
  t.end();
});

test("orthogonalize -- squares a building near the pole", (t) => {
  // Longitude degrees shrink with latitude, so a square on the ground at 89° is wide in degrees.
  const stretch = 1 / Math.cos(degreesToRadians(89));
  const squared = orthogonalize(
    polygon([
      nearSquare.geometry.coordinates[0].map(([longitude, latitude]) => [
        10 + longitude * stretch,
        89 + latitude,
      ]),
    ])
  );
  assertSquare(
    t,
    squared.geometry.coordinates[0].map(([longitude, latitude]) => [
      longitude / stretch,
      latitude,
    ])
  );
  t.end();
});

test("orthogonalize -- FeatureCollection", (t) => {
  const location = point([1, 2]);
  const nothing: Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  const { features } = orthogonalize({
    type: "FeatureCollection",
    features: [nearSquare, location, nothing],
  });
  t.deepEqual(features[0], orthogonalize(nearSquare), "squares polygons");
  t.deepEqual(features[1], location, "copies other geometries");
  t.deepEqual(features[2], nothing, "copies null geometries");
  t.end();
});

test("orthogonalize -- keeps elevation", (t) => {
  const [a, b, c, d] = nearSquare.geometry.coordinates[0];
  for (const ring of [
    [a, b, c, d, a],
    [a, b, [0.0010000999, 0.000050005], c, d, a],
  ]) {
    const squared = orthogonalize(polygon([ring.map(([x, y]) => [x, y, 7])]))
      .geometry.coordinates[0];
    t.equal(squared.length, 5, "keeps every vertex");
    t.ok(
      squared.every(([, , z]) => z === 7),
      "keeps the elevation of every vertex"
    );
  }
  t.end();
});

test("orthogonalize -- rejects bad input", (t) => {
  const limits = {
    toleranceDegrees: 45,
    flatToleranceDegrees: 90,
    diagonalToleranceDegrees: 22.5,
  };
  for (const [name, limit] of Object.entries(limits)) {
    for (const value of [-1, limit + 1, NaN]) {
      t.throws(
        () => orthogonalize(nearSquare, { [name]: value }),
        new RegExp(`${name} must be between 0 and ${limit}`),
        `${name} ${value}`
      );
    }
  }
  t.throws(
    () => orthogonalize(point([0, 0]) as any),
    /Point geometry is not supported/
  );
  t.throws(
    () =>
      orthogonalize({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [0.001, 0],
            [0.001, 0.001],
            [0, 0.001],
          ],
        ],
      }),
    /First and last Position are not equivalent/
  );
  t.throws(
    () =>
      orthogonalize({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [0.001, 0],
            [0, 0],
          ],
        ],
      }),
    /must have 4 or more Positions/
  );
  t.end();
});

test("orthogonalize -- keeps exact coordinates when nothing needs squaring", (t) => {
  const rectangle = polygon([
    [
      [-122.4194155, 37.7749295],
      [-122.4184155, 37.7749295],
      [-122.4184155, 37.7759295],
      [-122.4194155, 37.7759295],
      [-122.4194155, 37.7749295],
    ],
  ]);
  t.deepEqual(orthogonalize(rectangle), rectangle);
  const roundTower = fixtures.find(
    ({ name }) => name === "round-tower"
  )!.geojson;
  t.notDeepEqual(
    orthogonalize(roundTower, { flatToleranceDegrees: 15 }),
    roundTower,
    "a wider flat tolerance flattens the tower"
  );
  t.end();
});

test("orthogonalize -- drops every bbox", (t) => {
  const bbox: [number, number, number, number] = [0, 0, 1, 1];
  const collection: Feature<GeometryCollection<Polygon>> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "GeometryCollection",
      bbox,
      geometries: [nearSquare.geometry],
    },
  };
  t.equal(orthogonalize({ ...nearSquare, bbox }).bbox, undefined, "Feature");
  t.equal(
    orthogonalize({ ...nearSquare.geometry, bbox }).bbox,
    undefined,
    "Polygon"
  );
  const bowtie = unchangedFixtures.find(({ name }) => name === "bowtie")!;
  t.equal(
    orthogonalize({ ...bowtie.geojson, bbox }).bbox,
    undefined,
    "ring it leaves unchanged"
  );
  t.equal(
    orthogonalize(collection).geometry.bbox,
    undefined,
    "bare Feature's GeometryCollection"
  );
  const { features } = orthogonalize(
    featureCollection<any>([
      { ...nearSquare, bbox },
      { ...point([1, 2]), bbox },
      collection,
    ])
  );
  t.equal(features[0].bbox, undefined, "polygon in a FeatureCollection");
  t.equal(features[1].bbox, undefined, "other geometry in a FeatureCollection");
  t.equal(
    features[2].geometry.bbox,
    undefined,
    "GeometryCollection in a FeatureCollection"
  );
  t.end();
});

test("orthogonalize -- squares polygons inside a GeometryCollection", (t) => {
  const geometries = [
    { ...point([1, 2]).geometry, bbox: [1, 2, 1, 2] },
    nearSquare.geometry,
  ] as Geometry[];
  const { features } = orthogonalize(
    featureCollection([
      {
        type: "Feature",
        properties: {},
        geometry: { type: "GeometryCollection", geometries },
      },
    ]) as FeatureCollection<GeometryCollection<Polygon>>
  );
  const [location, squared] = features[0].geometry.geometries;
  t.deepEqual(
    squared,
    orthogonalize(nearSquare.geometry),
    "squares the polygon"
  );
  t.deepEqual(location, point([1, 2]).geometry, "drops the sibling's bbox");
  t.end();
});

test("orthogonalize -- rejects a bare Feature holding a GeometryCollection with a Point", (t) => {
  t.throws(
    () =>
      orthogonalize({
        type: "Feature",
        properties: {},
        geometry: {
          type: "GeometryCollection",
          geometries: [point([1, 2]).geometry],
        },
      } as any),
    /Point geometry is not supported/
  );
  t.end();
});

test("orthogonalize -- keeps the corners square however densely a wall is drawn", (t) => {
  const corners = nearSquare.geometry.coordinates[0];
  for (const density of [4, 16, 64]) {
    const ring = corners
      .slice(0, -1)
      .flatMap(([x, y], i) =>
        Array.from({ length: density }, (_, step) => [
          x + ((corners[i + 1][0] - x) * step) / density,
          y + ((corners[i + 1][1] - y) * step) / density,
        ])
      );
    ring.push(ring[0]);
    const squared = toMercator(orthogonalize(polygon([ring]))).geometry
      .coordinates[0];
    t.equal(squared.length, ring.length, `keeps vertices at ${density}x`);
    assertSquare(t, [
      ...[0, 1, 2, 3].map((corner) => squared[corner * density]),
      squared[0],
    ]);
  }
  t.end();
});

test("orthogonalize -- squares any size of near-square", (t) => {
  for (const scale of [0.01, 0.1, 1, 10, 100]) {
    const scaled = nearSquare.geometry.coordinates[0].map(([x, y]) => [
      x * scale,
      y * scale,
    ]);
    assertSquare(
      t,
      toMercator(orthogonalize(polygon([scaled]))).geometry.coordinates[0]
    );
  }
  t.end();
});

test("orthogonalize -- ignores where a ring starts and which way it winds", (t) => {
  const ring = [
    [10.0000013, 49.9999904],
    [10.0004227, 50.0000046],
    [10.0004053, 50.0000977],
    [10.0002649, 50.0001183],
    [10.0002432, 50.0002136],
    [9.9999868, 50.0002182],
    [10.0000013, 49.9999904],
  ];
  const squared = orthogonalize(polygon([ring])).geometry.coordinates[0];
  const assertSame = (actual: Position[], name: string) =>
    t.ok(
      actual.every(
        (position, i) =>
          Math.hypot(position[0] - squared[i][0], position[1] - squared[i][1]) <
          1e-8
      ),
      name
    );
  const shifted = orthogonalize(
    polygon([[...ring.slice(2, -1), ...ring.slice(0, 2), ring[2]]])
  ).geometry.coordinates[0];
  assertSame(
    [...shifted.slice(4, -1), ...shifted.slice(0, 4), shifted[4]],
    "start vertex"
  );
  assertSame(
    orthogonalize(
      polygon([[...ring].reverse()])
    ).geometry.coordinates[0].reverse(),
    "winding"
  );
  t.end();
});

test("orthogonalize -- leaves only the MultiPolygon part whose rings would cross", (t) => {
  const crossing = unchangedFixtures.find(
    ({ name }) => name === "hole-crossing-wall"
  )!.geojson.geometry.coordinates as Position[][];
  const [leftAlone, squared] = orthogonalize(
    multiPolygon([crossing, [nearSquareShifted]])
  ).geometry.coordinates;
  t.deepEqual(leftAlone, crossing, "the crossing part stays unchanged");
  t.notDeepEqual(
    squared[0],
    nearSquareShifted,
    "the other part is still squared"
  );
  t.end();
});

test("orthogonalize -- squares a MultiPolygon whose other parts already overlap", (t) => {
  const square = (offset: number) => [
    [offset, offset],
    [offset + 0.001, offset],
    [offset + 0.001, offset + 0.001],
    [offset, offset + 0.001],
    [offset, offset],
  ];
  const [first, second, squared] = orthogonalize(
    multiPolygon([[square(0)], [square(0.0005)], [nearSquareShifted]])
  ).geometry.coordinates;
  t.deepEqual(
    [first[0], second[0]],
    [square(0), square(0.0005)],
    "the overlapping parts stay as they are"
  );
  t.notDeepEqual(squared[0], nearSquareShifted, "the far part is squared");
  t.end();
});

test("orthogonalize -- squares a MultiPolygon with a duplicated part", (t) => {
  const [first, second] = orthogonalize(
    multiPolygon([
      nearSquare.geometry.coordinates,
      nearSquare.geometry.coordinates,
    ])
  ).geometry.coordinates;
  const squared = orthogonalize(nearSquare).geometry.coordinates;
  t.deepEqual([first, second], [squared, squared]);
  t.end();
});

test("orthogonalize -- squares a polygon whose hole already crosses its wall", (t) => {
  const [outer] = nearSquare.geometry.coordinates;
  // An exact square straddling the right wall, starting inside it
  const hole = [
    [0.0009, 0.0004],
    [0.0009, 0.0006],
    [0.0011, 0.0006],
    [0.0011, 0.0004],
    [0.0009, 0.0004],
  ];
  const [squaredOuter, squaredHole] = orthogonalize(polygon([outer, hole]))
    .geometry.coordinates;
  t.notDeepEqual(squaredOuter, outer, "the outer ring is squared");
  t.deepEqual(squaredHole, hole, "the hole stays as it is");
  t.end();
});

test("orthogonalize -- squares a polygon whose hole touches its wall", (t) => {
  const [outer] = nearSquare.geometry.coordinates;
  // A diamond whose bottom corner touches a stretch of the bottom wall that squaring lowers
  const hole = [
    [0.0002, 0.00001],
    [0.0001, 0.00021],
    [0.0002, 0.00041],
    [0.0003, 0.00021],
    [0.0002, 0.00001],
  ];
  const [squaredOuter] = orthogonalize(polygon([outer, hole])).geometry
    .coordinates;
  t.deepEqual(
    squaredOuter,
    orthogonalize(polygon([outer])).geometry.coordinates[0],
    "the outer ring is squared"
  );
  t.end();
});

test("orthogonalize -- leaves degenerate rings as they are", (t) => {
  const rings: Record<string, Position[]> = {
    "identical vertices": [
      [1, 1],
      [1, 1],
      [1, 1],
      [1, 1],
    ],
    "fewer than 3 distinct vertices": [
      [0, 0],
      [0.001, 0],
      [0.001, 0],
      [0, 0],
    ],
    "no area": [
      [0, 0],
      [0.001, 0],
      [0.002, 0],
      [0, 0],
    ],
    "all at the pole": [
      [0, 90],
      [90, 90],
      [180, 90],
      [-90, 90],
      [0, 90],
    ],
    "a NaN coordinate": [
      [0, 0],
      [NaN, 0.001],
      [0.001, 0.001],
      [0, 0],
    ],
  };
  for (const [name, ring] of Object.entries(rings)) {
    t.deepEqual(orthogonalize(polygon([ring])), polygon([ring]), name);
  }
  t.end();
});

test("orthogonalize -- copies empty input", (t) => {
  const empty: Polygon = { type: "Polygon", coordinates: [] };
  t.deepEqual(orthogonalize(empty), empty, "empty Polygon");
  t.deepEqual(
    orthogonalize(featureCollection([])),
    featureCollection([]),
    "empty FeatureCollection"
  );
  const nothing = { type: "Feature", properties: {}, geometry: null };
  t.deepEqual(orthogonalize(nothing as any), nothing, "null geometry");
  t.end();
});

test("orthogonalize -- does not mutate input", (t) => {
  const before = JSON.parse(JSON.stringify(nearSquare));
  orthogonalize(nearSquare);
  t.deepEqual(nearSquare, before);
  t.end();
});

test("orthogonalize -- leaves RFC 7946 polar-cap rings unchanged", (t) => {
  const northCap = polygon([
    [
      [-180, 89.20135927255093],
      [-102.07241749169935, 88.69950697286738],
      [-60.93624683385275, 87.9421419028383],
      [-29.24741534606642, 87.39642432395993],
      [0, 87.20135927255092],
      [29.24741534606642, 87.39642432395993],
      [60.93624683385269, 87.9421419028383],
      [102.0724174916993, 88.69950697286738],
      [180, 89.20135927255093],
      [180, 90],
      [0, 90],
      [-180, 90],
      [-180, 89.20135927255093],
    ],
  ]);
  const southCap = polygon([
    northCap.geometry.coordinates[0].map(([lon, lat]) => [lon, -lat]).reverse(),
  ]);
  const apexCap = polygon([
    [
      [-180, 85],
      [-60, 85.2],
      [60, 84.8],
      [180, 85],
      [0, 90],
      [-180, 85],
    ],
  ]);
  const twoVertexRimCap = polygon([
    [
      [-180, 85],
      [180, 85.5],
      [180, 90],
      [-180, 90],
      [-180, 85],
    ],
  ]);
  for (const [label, cap] of [
    ["north RFC 7946 cap", northCap],
    ["south RFC 7946 cap", southCap],
    ["single-pole-apex cap", apexCap],
    ["2-vertex-rim polar cap", twoVertexRimCap],
  ] as const) {
    t.deepEqual(orthogonalize(cap), cap, label);
    const reversed = polygon([[...cap.geometry.coordinates[0]].reverse()]);
    t.deepEqual(orthogonalize(reversed), reversed, `${label} reversed`);
  }
  t.end();
});

test("orthogonalize -- rejects shared-vertex overlaps and new shared walls", (t) => {
  // Pure flat-corner straightening (zero short edges) crossing into neighbor through shared vertices
  const bDip: Position[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
    [0, 0.563],
    [-0.001, 0.543],
    [0, 0.523],
    [0, 0.52],
    [-0.001, 0.5],
    [0, 0.48],
    [0, 0],
  ];
  const flatOpts = { toleranceDegrees: 0, diagonalToleranceDegrees: 0 };
  const bDipSq = orthogonalize(polygon([bDip]), flatOpts).geometry
    .coordinates[0];
  const pTop = bDipSq[6];
  const pBot = bDipSq[7];
  const aPlug: Position[] = [
    [-0.01, 0.5215],
    [...pBot],
    [-0.00005, 0.5215],
    [...pTop],
    [-0.01, 0.5215],
  ];
  const mpFlat = multiPolygon([[aPlug], [bDip]]);
  t.deepEqual(
    orthogonalize(mpFlat, flatOpts),
    mpFlat,
    "rejects MultiPolygon interior overlap crossing via shared vertices"
  );

  // MultiPolygon parts overlapping via shared vertices (single isolated short edge)
  const bSingle: Position[] = [
    [1, 1],
    [0, 1],
    [0, 0.01],
    [0.005, 0.006],
    [0.007, 0.0048],
    [0.01, 0],
    [1, 0],
    [1, 1],
  ];
  const aSingle: Position[] = [
    [-0.002, -0.002],
    [0.01, 0],
    [0.007, 0.0042],
    [0.005, 0.006],
    [-0.002, -0.002],
  ];
  const mpSingle = multiPolygon([[aSingle], [bSingle]]);
  t.deepEqual(
    orthogonalize(mpSingle, { diagonalToleranceDegrees: 0 }),
    mpSingle,
    "rejects MultiPolygon shared-vertex overlap after isolated short-edge merge"
  );

  const bDipRev = [...bDip].reverse();
  const bDipRevSq = orthogonalize(polygon([bDipRev]), flatOpts).geometry
    .coordinates[0];
  const rBot = bDipRevSq[3];
  const rTop = bDipRevSq[4];
  const aPlugRev: Position[] = [
    [-0.01, 0.5215],
    [...rTop],
    [-0.00005, 0.5215],
    [...rBot],
    [-0.01, 0.5215],
  ];
  const outerBox: Position[] = [
    [-0.2, -0.2],
    [1.2, -0.2],
    [1.2, 1.2],
    [-0.2, 1.2],
    [-0.2, -0.2],
  ];
  const twoHoles = polygon([outerBox, aPlugRev, bDipRev]);
  t.deepEqual(
    orthogonalize(twoHoles, flatOpts),
    twoHoles,
    "rejects two holes newly overlapping via shared vertices"
  );

  // Single hole starting inside concave outer ring and partially escaping through shared vertices
  const concaveOuter: Position[] = [
    [-0.2, -0.2],
    [1.2, -0.2],
    [1.2, 1.2],
    [-0.2, 1.2],
    [-0.2, 0.523],
    [...rTop],
    [-0.00005, 0.5215],
    [...rBot],
    [-0.2, 0.52],
    [-0.2, -0.2],
  ];
  const escapingHole = polygon([concaveOuter, bDipRev]);
  t.deepEqual(
    orthogonalize(escapingHole, flatOpts),
    escapingHole,
    "rejects hole partially escaping concave outer via shared vertices"
  );

  // Disjoint MultiPolygon parts moving onto a newly formed collinear shared wall
  const aWall: Position[] = [
    [-0.01, 0.52],
    [...pBot],
    [...pTop],
    [-0.01, 0.523],
    [-0.01, 0.52],
  ];
  const mpWall = multiPolygon([[aWall], [bDip]]);
  t.deepEqual(
    orthogonalize(mpWall, flatOpts),
    mpWall,
    "rejects newly formed collinear shared wall"
  );
  t.end();
});

test("orthogonalize -- preserves multi-segment curved bays", (t) => {
  const bigRing: Position[] = [
    [0, 0],
    [0.1, 0.001],
    [0.1, 0.1],
  ];
  for (let i = 0; i < 40; i++) {
    const theta = (i / 40) * Math.PI;
    bigRing.push([
      0.05 + 0.0005 * Math.cos(theta),
      0.1 + 0.0005 * Math.sin(theta),
    ]);
  }
  bigRing.push([0, 0.1], [0, 0]);
  const bigOut = orthogonalize(polygon([bigRing])).geometry.coordinates[0];
  t.ok(bigOut.length >= 20, `keeps 176m arc curve (${bigOut.length} verts)`);
  t.ok(
    Math.max(...bigOut.map((p) => p[1])) > 0.1004,
    "preserves 176m arc peak depth"
  );

  const jogRing: Position[] = [
    [0, 0],
    [0.01, 0.0001],
    [0.01, 0.01],
  ];
  for (let i = 1; i <= 20; i++) {
    const u = i / 20;
    jogRing.push([
      0.005 - (u - 0.5) * 0.00008,
      0.01 + Math.sin(u * Math.PI) * 0.00005,
    ]);
  }
  jogRing.push([0, 0.01], [0, 0]);
  const jogOut = orthogonalize(polygon([jogRing])).geometry.coordinates[0];
  t.ok(jogOut.length >= 12, `keeps 16m arc curve (${jogOut.length} verts)`);
  t.ok(
    Math.max(...jogOut.map((p) => p[1])) > 0.01004,
    "preserves 16m arc peak depth"
  );
  t.end();
});

test("orthogonalize -- handles null options, 180° non-polar rings, and vertex-0 NaN", (t) => {
  type Opts = Parameters<typeof orthogonalize>[1];
  t.deepEqual(
    orthogonalize(nearSquare, null as unknown as Opts),
    orthogonalize(nearSquare),
    "options = null uses defaults"
  );
  for (const bad of ["bad", 123, true, []]) {
    t.throws(
      () => orthogonalize(nearSquare, bad as unknown as Opts),
      /options must be an object/,
      `rejects non-object options: ${JSON.stringify(bad)}`
    );
  }
  t.throws(
    () =>
      orthogonalize(nearSquare, {
        toleranceDegrees: "15" as unknown as number,
      }),
    /toleranceDegrees must be between 0 and 45/,
    "rejects non-numeric tolerance"
  );

  const rect180 = polygon([
    [
      [-90, 0],
      [90, 0.5],
      [90, 10],
      [-90, 10],
      [-90, 0],
    ],
  ]);
  t.notDeepEqual(
    orthogonalize(rect180),
    rect180,
    "squares exact 180°-wide non-polar rectangle"
  );

  const nanV0: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [NaN, 0],
        [0, 0.001],
        [0.001, 0.001],
        [NaN, 0],
      ],
    ],
  };
  const nanV0Out = orthogonalize(nanV0);
  t.ok(
    Number.isNaN(nanV0Out.coordinates[0][0][0]) &&
      Number.isNaN(nanV0Out.coordinates[0][3][0]),
    "closed ring with vertex-0 NaN is returned unchanged"
  );

  const nanUnclosed: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [NaN, 0],
        [0, 0.001],
        [0.001, 0.001],
        [0, 0],
      ],
    ],
  };
  t.throws(
    () => orthogonalize(nanUnclosed),
    /First and last Position are not equivalent/,
    "unclosed ring with vertex-0 NaN still throws"
  );
  t.end();
});

test("orthogonalize -- allows clean separation and diagonal 7-decimal OSM touches", (t) => {
  // Slightly overlapping adjacent buildings straightened cleanly disjoint
  const clipA: Position[] = [
    [0, 0],
    [0.001, 0],
    [0.001, 0.001],
    [0, 0.001],
    [0, 0],
  ];
  const clipB: Position[] = [
    [0.00101, 0],
    [0.002, 0],
    [0.002, 0.001],
    [0.00101, 0.001],
    [0.00099, 0.0005],
    [0.00101, 0],
  ];
  const clipOut = orthogonalize(multiPolygon([[clipA], [clipB]])).geometry
    .coordinates;
  t.deepEqual(clipOut[0][0], clipA, "leaves already-square neighbor unchanged");
  t.notDeepEqual(
    clipOut[1][0],
    clipB,
    "squares slightly overlapping neighbor cleanly apart"
  );
  t.ok(
    clipOut[1][0].every(([x]) => x > 0.001),
    "separated neighbor stays strictly outside clipA"
  );

  // Valid 7-decimal OSM Berlin T-junction rowhouses (k = 147)
  const osmA: Position[] = [
    [13.404954, 52.520008],
    [13.4045054, 52.52097],
    [13.4037149, 52.5208336],
    [13.4041635, 52.5198715],
    [13.404954, 52.520008],
  ];
  const osmB: Position[] = [
    [13.404954, 52.520008],
    [13.4057333, 52.5201685],
    [13.4055314, 52.5206014],
    [13.4047297, 52.520489],
    [13.404954, 52.520008],
  ];
  const osmMp = multiPolygon([[osmA], [osmB]]);
  t.notDeepEqual(
    orthogonalize(osmMp),
    osmMp,
    "squares valid 7-decimal rotated OSM T-junction rowhouses (k=147)"
  );

  // Valid 7-decimal OSM courtyard hole touching rotated outer at 1 vertex (k = 312)
  const osmOuter: Position[] = [
    [13.404954, 52.520008],
    [13.4037846, 52.5193054],
    [13.4049394, 52.5185938],
    [13.4061088, 52.5192965],
    [13.404954, 52.520008],
  ];
  const osmHole: Position[] = [
    [13.404954, 52.520008],
    [13.4043693, 52.5196567],
    [13.4049759, 52.5193185],
    [13.4055021, 52.5196347],
    [13.404954, 52.520008],
  ];
  const osmCourt = polygon([osmOuter, osmHole]);
  t.notDeepEqual(
    orthogonalize(osmCourt),
    osmCourt,
    "squares valid 7-decimal rotated courtyard hole touching outer (k=312)"
  );
  t.end();
});

test("orthogonalize -- handles 3D z=NaN and non-finite sibling rings without crashing", (t) => {
  // 1. Valid 3D building with courtyard hole and missing elevation (z = NaN)
  const outer3D: Position[] = [
    [0, 0, 10],
    [0.002, 0.0001, NaN],
    [0.0019, 0.002, 10],
    [-0.0001, 0.0019, 10],
    [0, 0, 10],
  ];
  const hole3D: Position[] = [
    [0.0005, 0.0005, 10],
    [0.0005, 0.0015, 10],
    [0.0015, 0.0015, 10],
    [0.0015, 0.0005, 10],
    [0.0005, 0.0005, 10],
  ];
  const [sqOuter3D, sqHole3D] = orthogonalize(polygon([outer3D, hole3D]))
    .geometry.coordinates;
  assertSquare(t, toMercator(polygon([sqOuter3D])).geometry.coordinates[0]);
  t.ok(
    sqOuter3D.every(([, , z], i) => (i === 1 ? Number.isNaN(z) : z === 10)),
    "preserves z = NaN and finite z on holed 3D building"
  );
  t.deepEqual(sqHole3D, hole3D, "keeps square 3D courtyard hole intact");

  // 2 & 3. Holed polygons with 2D NaN hole (at vertex 1 and vertex 0)
  const validOuter: Position[] = [
    [0, 0],
    [0.002, 0.0001],
    [0.0019, 0.002],
    [-0.0001, 0.0019],
    [0, 0],
  ];
  const expectedOuter = orthogonalize(polygon([validOuter])).geometry
    .coordinates[0];
  const nanHoleV1: Position[] = [
    [0.0005, 0.0005],
    [NaN, 0.0015],
    [0.0015, 0.0015],
    [0.0005, 0.0005],
  ];
  const nanHoleV0: Position[] = [
    [NaN, 0.0005],
    [0.0005, 0.0015],
    [0.0015, 0.0015],
    [NaN, 0.0005],
  ];
  const outHoleV1 = orthogonalize({
    type: "Polygon",
    coordinates: [validOuter, nanHoleV1],
  }).coordinates;
  t.deepEqual(outHoleV1[0], expectedOuter, "squares outer with v1 NaN hole");
  t.ok(Number.isNaN(outHoleV1[1][1][0]), "keeps v1 NaN hole unchanged");

  const outHoleV0 = orthogonalize({
    type: "Polygon",
    coordinates: [validOuter, nanHoleV0],
  }).coordinates;
  t.deepEqual(outHoleV0[0], expectedOuter, "squares outer with v0 NaN hole");
  t.ok(
    Number.isNaN(outHoleV0[1][0][0]) && Number.isNaN(outHoleV0[1][3][0]),
    "keeps v0 NaN hole unchanged"
  );

  // 4 & 5. MultiPolygons with a 2D NaN or Infinity part alongside a valid building
  const expectedShifted = orthogonalize(polygon([nearSquareShifted])).geometry
    .coordinates[0];
  const nanPart: Position[] = [
    [0, 0],
    [NaN, 0.001],
    [0.001, 0.001],
    [0, 0],
  ];
  const [mpNanDeg, mpNanSq] = orthogonalize(
    multiPolygon([[nanPart], [nearSquareShifted]])
  ).geometry.coordinates;
  t.ok(
    Number.isNaN(mpNanDeg[0][1][0]),
    "keeps MultiPolygon NaN part unchanged"
  );
  t.deepEqual(
    mpNanSq[0],
    expectedShifted,
    "squares valid sibling next to MultiPolygon NaN part"
  );

  const infPart: Position[] = [
    [0, 0],
    [Infinity, 0.001],
    [0.001, 0.001],
    [0, 0],
  ];
  const [mpInfDeg, mpInfSq] = orthogonalize(
    multiPolygon([[infPart], [nearSquareShifted]])
  ).geometry.coordinates;
  t.deepEqual(
    mpInfDeg[0],
    infPart,
    "keeps MultiPolygon Infinity part unchanged"
  );
  t.deepEqual(
    mpInfSq[0],
    expectedShifted,
    "squares valid sibling next to MultiPolygon Infinity part"
  );
  t.end();
});
