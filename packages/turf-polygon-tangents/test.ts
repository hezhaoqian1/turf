import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { polygon, point } from "@turf/helpers";
import { polygonTangents } from "./index.js";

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

test("turf-polygon-tangents", (t) => {
  for (const { name, filename, geojson } of fixtures) {
    const [poly, pt] = geojson.features;
    const results = polygonTangents(pt, poly);
    results.features = results.features.concat(geojson.features);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEqual(loadJsonFileSync(directories.out + filename), results, name);
  }
  t.end();
});

test("turf-polygon-tangents - Geometry Objects", (t) => {
  const pt = point([61, 5]);
  const poly = polygon([
    [
      [11, 0],
      [22, 4],
      [31, 0],
      [31, 11],
      [21, 15],
      [11, 11],
      [11, 0],
    ],
  ]);
  t.assert(polygonTangents(pt.geometry, poly.geometry));
  t.end();
});

test("turf-polygon-tangents - Prevent Input Mutation", (t) => {
  const pt = point([61, 5]);
  const poly = polygon([
    [
      [11, 0],
      [22, 4],
      [31, 0],
      [31, 11],
      [21, 15],
      [11, 11],
      [11, 0],
    ],
  ]);
  const beforePoly = JSON.parse(JSON.stringify(poly));
  const beforePt = JSON.parse(JSON.stringify(pt));
  polygonTangents(pt.geometry, poly.geometry);
  t.deepEqual(poly, beforePoly, "pt should not mutate");
  t.deepEqual(pt, beforePt, "poly should not mutate");
  t.end();
});

test("turf-polygon-tangents - Issue #1050", (t) => {
  const pt = [8.725, 51.57];
  const poly = polygon([
    [
      [8.788482103824089, 51.56063487730164],
      [8.788583, 51.561554],
      [8.78839, 51.562241],
      [8.78705, 51.563616],
      [8.785483, 51.564445],
      [8.785481, 51.564446],
      [8.785479, 51.564447],
      [8.785479, 51.564449],
      [8.785478, 51.56445],
      [8.785478, 51.564452],
      [8.785479, 51.564454],
      [8.78548, 51.564455],
      [8.785482, 51.564457],
      [8.786358, 51.565053],
      [8.787022, 51.565767],
      [8.787024, 51.565768],
      [8.787026, 51.565769],
      [8.787028, 51.56577],
      [8.787031, 51.565771],
      [8.787033, 51.565771],
      [8.789951649580397, 51.56585502173034],
      [8.789734, 51.563604],
      [8.788482103824089, 51.56063487730164],
    ],
  ]);
  try {
    t.assert(polygonTangents(pt, poly));
  } catch (e) {
    t.skip("issue #1050 failed");
  }
  t.end();
});

test("turf-polygon-tangents - Holed Polygon with Point Inside BBox (PT-1)", (t) => {
  const poly = polygon([
    [
      [0, 10],
      [10, 0],
      [20, 10],
      [10, 20],
      [0, 10],
    ],
    [
      [5.1, 5.1],
      [10, 5],
      [10, 10],
      [5.1, 5.1],
    ],
  ]);
  const res = polygonTangents([3, 3], poly);
  t.deepEqual(
    res.features.map((f) => f.geometry.coordinates),
    [
      [10, 0],
      [0, 10],
    ],
    "point outside outer diamond inside bbox ignores hole vertices"
  );

  // Multi-hole polygon where hole vertices outnumber exterior vertices
  const multiHole = polygon([
    [
      [0, 10],
      [10, 0],
      [20, 10],
      [10, 20],
      [0, 10],
    ],
    [
      [6, 8],
      [8, 6],
      [9, 8],
      [8, 9],
      [7, 9],
      [6, 8],
    ],
    [
      [11, 11],
      [13, 11],
      [13, 13],
      [11, 13],
      [11, 11],
    ],
  ]);
  const resMulti = polygonTangents([2, 2], multiHole);
  t.deepEqual(
    resMulti.features.map((f) => f.geometry.coordinates),
    [
      [10, 0],
      [0, 10],
    ],
    "multi-hole polygon ignores all hole vertices"
  );
  t.end();
});

test("turf-polygon-tangents - Concave Bays, Winding & Rotation Invariance (PT-2)", (t) => {
  const rotateRing = (ring: number[][], k: number): number[][] => {
    const open = ring.slice(0, -1);
    const rotated = open.slice(k).concat(open.slice(0, k));
    rotated.push(rotated[0]);
    return rotated;
  };

  // Cardinal U-bays facing West, East, North, South (both CW and CCW)
  const bays: Array<{
    name: string;
    ring: number[][];
    pt: number[];
    expected: [number[], number[]];
  }> = [
    {
      name: "uWest",
      ring: [
        [0, 0],
        [20, 0],
        [20, 20],
        [0, 20],
        [0, 16],
        [16, 16],
        [16, 4],
        [0, 4],
        [0, 0],
      ],
      pt: [10, 10],
      expected: [
        [0, 4],
        [0, 16],
      ],
    },
    {
      name: "uEast",
      ring: [
        [0, 0],
        [20, 0],
        [20, 4],
        [4, 4],
        [4, 16],
        [20, 16],
        [20, 20],
        [0, 20],
        [0, 0],
      ],
      pt: [10, 10],
      expected: [
        [20, 16],
        [20, 4],
      ],
    },
    {
      name: "uNorth",
      ring: [
        [0, 0],
        [20, 0],
        [20, 20],
        [16, 20],
        [16, 4],
        [4, 4],
        [4, 20],
        [0, 20],
        [0, 0],
      ],
      pt: [10, 10],
      expected: [
        [4, 20],
        [16, 20],
      ],
    },
    {
      name: "uSouth",
      ring: [
        [0, 0],
        [4, 0],
        [4, 16],
        [16, 16],
        [16, 0],
        [20, 0],
        [20, 20],
        [0, 20],
        [0, 0],
      ],
      pt: [10, 10],
      expected: [
        [16, 0],
        [4, 0],
      ],
    },
  ];

  for (const { name, ring, pt, expected } of bays) {
    for (let k = 0; k < ring.length - 1; k++) {
      const fwd = rotateRing(ring, k);
      const rev = fwd.slice().reverse();
      t.deepEqual(
        polygonTangents(pt, polygon([fwd])).features.map(
          (f) => f.geometry.coordinates
        ),
        expected,
        `${name} CCW rotation ${k}`
      );
      t.deepEqual(
        polygonTangents(pt, polygon([rev])).features.map(
          (f) => f.geometry.coordinates
        ),
        expected,
        `${name} CW rotation ${k}`
      );
    }
  }

  // Full cyclic rotation & reversal invariance on issue#1032 and issue#785
  for (const fname of ["issue#1032.geojson", "issue#785.geojson"]) {
    const geojson = loadJsonFileSync(directories.in + fname) as {
      features: [
        GeoJSON.Feature<GeoJSON.Polygon>,
        GeoJSON.Feature<GeoJSON.Point>,
      ];
    };
    const expectedOut = loadJsonFileSync(directories.out + fname) as {
      features: GeoJSON.Feature<GeoJSON.Point>[];
    };
    const expectedCoords = [
      expectedOut.features[0].geometry.coordinates,
      expectedOut.features[1].geometry.coordinates,
    ];
    const [polyFeat, ptFeat] = geojson.features;
    const outer = polyFeat.geometry.coordinates[0];
    const n = outer.length - 1;
    let rotMatches = 0;
    let revMatches = 0;
    for (let k = 0; k < n; k++) {
      const fwd = rotateRing(outer, k);
      const rev = fwd.slice().reverse();
      const gotFwd = polygonTangents(ptFeat, polygon([fwd])).features.map(
        (f) => f.geometry.coordinates
      );
      const gotRev = polygonTangents(ptFeat, polygon([rev])).features.map(
        (f) => f.geometry.coordinates
      );
      if (
        gotFwd[0][0] === expectedCoords[0][0] &&
        gotFwd[0][1] === expectedCoords[0][1] &&
        gotFwd[1][0] === expectedCoords[1][0] &&
        gotFwd[1][1] === expectedCoords[1][1]
      ) {
        rotMatches++;
      }
      if (
        gotRev[0][0] === expectedCoords[0][0] &&
        gotRev[0][1] === expectedCoords[0][1] &&
        gotRev[1][0] === expectedCoords[1][0] &&
        gotRev[1][1] === expectedCoords[1][1]
      ) {
        revMatches++;
      }
    }
    t.equal(rotMatches, n, `${fname}: all ${n} cyclic rotations match`);
    t.equal(revMatches, n, `${fname}: all ${n} reversed rotations match`);
  }

  // Shewchuk 2^-27 near-collinear precision
  const step = Math.pow(2, -26);
  const ulp = Math.pow(2, -52);
  const nearCollinear = polygon([
    [
      [1, 1],
      [1 + step, 1 + step + ulp],
      [10, 0],
      [10, -5],
      [1, 1],
    ],
  ]);
  t.deepEqual(
    polygonTangents([0, 0], nearCollinear).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [10, -5],
      [1 + step, 1 + step + ulp],
    ],
    "exact orientation resolves 2^-52 perturbation above diagonal"
  );

  // Collinear tie-breaking picks nearest vertex on ray regardless of winding
  const colPoly = [
    [0, 0],
    [5, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  t.deepEqual(
    polygonTangents([-5, 0], polygon([colPoly])).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [0, 0],
      [0, 10],
    ],
    "collinear tangent picks nearest vertex (CCW)"
  );
  t.deepEqual(
    polygonTangents([-5, 0], polygon([colPoly.slice().reverse()])).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [0, 0],
      [0, 10],
    ],
    "collinear tangent picks nearest vertex (CW)"
  );

  // Boundary points (on edge and on concave reflex vertex)
  const lShape = [
    [0, 0],
    [10, 0],
    [10, 5],
    [5, 5],
    [5, 10],
    [0, 10],
    [0, 0],
  ];
  t.deepEqual(
    polygonTangents([5, 5], polygon([lShape])).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [5, 10],
      [10, 5],
    ],
    "point on reflex vertex of L-shape"
  );
  t.deepEqual(
    polygonTangents([5, 0], polygon([lShape])).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [10, 0],
      [0, 0],
    ],
    "point on exterior edge of L-shape"
  );

  t.end();
});

test("turf-polygon-tangents - MultiPolygon Bays & Indexing (PT-3)", (t) => {
  const smallPoly: GeoJSON.Position[][] = [
    [
      [30, 4],
      [32, 4],
      [32, 6],
      [30, 6],
      [30, 4],
    ],
  ];
  const cBay: GeoJSON.Position[][] = [
    [
      [0, 0],
      [20, 0],
      [20, 20],
      [0, 20],
      [0, 16],
      [16, 16],
      [16, 4],
      [0, 4],
      [0, 0],
    ],
  ];
  const holedCBay: GeoJSON.Position[][] = [
    cBay[0],
    [
      [17, 7],
      [19, 7],
      [19, 13],
      [17, 13],
      [17, 7],
    ],
  ];

  const mpBay: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [smallPoly, cBay],
  };
  const mpBayReversed: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [cBay, smallPoly],
  };
  t.deepEqual(
    polygonTangents([10, 10], mpBay).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [0, 4],
      [0, 16],
    ],
    "mpBay finds C-bay tangents when occluded polygon is index 0"
  );
  t.deepEqual(
    polygonTangents([10, 10], mpBayReversed).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [0, 4],
      [0, 16],
    ],
    "mpBay invariant to sub-polygon order"
  );

  const mpPoly0HoledBay: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [holedCBay, smallPoly],
  };
  t.deepEqual(
    polygonTangents([10, 10], mpPoly0HoledBay).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [0, 4],
      [0, 16],
    ],
    "mpPoly0HoledBay ignores holes in poly 0 and occluded poly 1"
  );

  // Disjoint MultiPolygon straddling +X axis
  const mpStraddle: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [10, 2],
          [15, 2],
          [15, 6],
          [10, 6],
          [10, 2],
        ],
      ],
      [
        [
          [10, -6],
          [15, -6],
          [15, -2],
          [10, -2],
          [10, -6],
        ],
      ],
    ],
  };
  t.deepEqual(
    polygonTangents([0, 0], mpStraddle).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [10, -6],
      [10, 6],
    ],
    "disjoint MultiPolygon straddling +X axis returns outer hull tangents"
  );
  t.end();
});

test("turf-polygon-tangents - No Output Aliasing & 3D Coords (PT-4)", (t) => {
  const poly = polygon([
    [
      [0, 0, 10],
      [10, 0, 20],
      [10, 10, 30],
      [0, 10, 40],
      [0, 0, 10],
    ],
  ]);
  const res = polygonTangents([20, 5, 15], poly);
  const rtan = res.features[0].geometry.coordinates;
  const ltan = res.features[1].geometry.coordinates;

  t.deepEqual(rtan, [10, 10, 30], "preserves 3D coordinates on rtan");
  t.deepEqual(ltan, [10, 0, 20], "preserves 3D coordinates on ltan");
  for (const v of poly.geometry.coordinates[0]) {
    t.notEqual(rtan, v, "rtan does not alias input polygon vertex");
    t.notEqual(ltan, v, "ltan does not alias input polygon vertex");
  }
  t.notEqual(rtan, ltan, "rtan and ltan do not alias each other");

  rtan[0] = 9999;
  ltan[1] = -9999;
  t.deepEqual(
    poly.geometry.coordinates[0][2],
    [10, 10, 30],
    "mutating rtan does not mutate input polygon"
  );
  t.deepEqual(
    poly.geometry.coordinates[0][1],
    [10, 0, 20],
    "mutating ltan does not mutate input polygon"
  );
  t.end();
});

test("turf-polygon-tangents - Validation & 3D BBox (PT-5)", (t) => {
  type PtArg = Parameters<typeof polygonTangents>[0];
  type PolyArg = Parameters<typeof polygonTangents>[1];

  // 6-element RFC 7946 3D bbox does not corrupt tangent computation
  const poly3dBbox: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    bbox: [0, 0, 100, 20, 20, 500],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [20, 0],
          [20, 20],
          [0, 20],
          [0, 16],
          [16, 16],
          [16, 4],
          [0, 4],
          [0, 0],
        ],
      ],
    },
  };
  t.deepEqual(
    polygonTangents([10, 10], poly3dBbox).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [0, 4],
      [0, 16],
    ],
    "6-element 3D bbox handled cleanly"
  );

  // Strictly interior point (and point inside hole) returns finite non-aliased points without crashing
  const holedSquare = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [3, 3],
      [7, 3],
      [7, 7],
      [3, 7],
      [3, 3],
    ],
  ]);
  const interiorRes = polygonTangents([5, 5], holedSquare);
  t.equal(interiorRes.features.length, 2, "interior point returns 2 features");
  t.notEqual(
    interiorRes.features[0].geometry.coordinates,
    interiorRes.features[1].geometry.coordinates,
    "interior fallback coordinates do not alias each other"
  );

  const validPoly = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);

  const assertValidationError = (fn: () => unknown, msg: string) => {
    try {
      fn();
      t.fail(`${msg}: expected Error to be thrown`);
    } catch (err) {
      t.ok(
        err instanceof Error && !(err instanceof TypeError),
        `${msg}: throws descriptive Error (not TypeError)`
      );
    }
  };

  assertValidationError(
    () =>
      polygonTangents([20, 5], {
        type: "Polygon",
        coordinates: [],
      }),
    "empty Polygon([])"
  );
  assertValidationError(
    () =>
      polygonTangents([20, 5], {
        type: "MultiPolygon",
        coordinates: [],
      }),
    "empty MultiPolygon([])"
  );
  assertValidationError(
    () =>
      polygonTangents([20, 5], {
        type: "Polygon",
        coordinates: [[]],
      }),
    "empty Polygon ring"
  );
  assertValidationError(
    () =>
      polygonTangents([20, 5], {
        type: "MultiPolygon",
        coordinates: [[]],
      }),
    "empty MultiPolygon sub-polygon"
  );
  assertValidationError(
    () => polygonTangents([NaN, 5], validPoly),
    "NaN in pt"
  );
  assertValidationError(
    () => polygonTangents([Infinity, 5], validPoly),
    "Infinity in pt"
  );
  assertValidationError(
    () =>
      polygonTangents([20, 5], {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, Infinity],
            [10, 10],
            [0, 0],
          ],
        ],
      }),
    "Infinity in exterior ring"
  );
  assertValidationError(
    () =>
      polygonTangents([20, 5], {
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
            [NaN, 2],
            [4, 4],
            [2, 2],
          ],
        ],
      }),
    "NaN in hole ring"
  );
  assertValidationError(
    () =>
      polygonTangents([20, 5], {
        type: "LineString",
        coordinates: [
          [0, 0],
          [10, 10],
        ],
      } as unknown as PolyArg),
    "LineString geometry"
  );
  assertValidationError(
    () =>
      polygonTangents([20, 5], {
        type: "Point",
        coordinates: [0, 0],
      } as unknown as PolyArg),
    "Point geometry"
  );
  assertValidationError(
    () =>
      polygonTangents([20, 5], {
        type: "Feature",
        properties: {},
        geometry: null,
      } as unknown as PolyArg),
    "Feature with null geometry"
  );
  assertValidationError(
    () => polygonTangents(null as unknown as PtArg, validPoly),
    "null pt"
  );

  const sparseRing: GeoJSON.Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  delete sparseRing[1];
  assertValidationError(
    () =>
      polygonTangents([20, 5], {
        type: "Polygon",
        coordinates: [sparseRing],
      }),
    "sparse polygon ring"
  );

  t.end();
});

test("turf-polygon-tangents - Subnormal & Extreme Scale Gap Comparison (PT-3)", (t) => {
  const rad = (deg: number): number => (deg * Math.PI) / 180;
  const rotateRing = (
    ring: GeoJSON.Position[],
    k: number
  ): GeoJSON.Position[] => {
    const open = ring.slice(0, -1);
    const rotated = open.slice(k).concat(open.slice(0, k));
    rotated.push(rotated[0]);
    return rotated;
  };
  const perms: ReadonlyArray<readonly [number, number, number]> = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];

  const checkAllOrderings = (
    polys: [GeoJSON.Position[][], GeoJSON.Position[][], GeoJSON.Position[][]],
    expected: [GeoJSON.Position, GeoJSON.Position],
    label: string
  ) => {
    for (const [i, j, k] of perms) {
      const mp: GeoJSON.MultiPolygon = {
        type: "MultiPolygon",
        coordinates: [polys[i], polys[j], polys[k]],
      };
      t.deepEqual(
        polygonTangents([0, 0], mp).features.map((f) => f.geometry.coordinates),
        expected,
        `${label} perm[${i},${j},${k}]`
      );
    }
    for (let rot = 0; rot < 3; rot++) {
      const rotatedPolys: GeoJSON.Position[][][] = polys.map((p) => [
        rotateRing(p[0], rot),
      ]);
      const reversedPolys: GeoJSON.Position[][][] = rotatedPolys.map((p) => [
        p[0].slice().reverse(),
      ]);
      t.deepEqual(
        polygonTangents([0, 0], {
          type: "MultiPolygon",
          coordinates: rotatedPolys,
        }).features.map((f) => f.geometry.coordinates),
        expected,
        `${label} rot=${rot}`
      );
      t.deepEqual(
        polygonTangents([0, 0], {
          type: "MultiPolygon",
          coordinates: reversedPolys,
        }).features.map((f) => f.geometry.coordinates),
        expected,
        `${label} rev rot=${rot}`
      );
    }
  };

  const p2Huge: GeoJSON.Position[][] = [
    [
      [0, 1e50],
      [-1e50, 1e50],
      [-1, 0],
      [0, 1e50],
    ],
  ];

  // Reproducer 1: sub = Number.MIN_VALUE (5e-324) paired with 1e50 leg
  const sub = Number.MIN_VALUE;
  const p1Sub: GeoJSON.Position[][] = [
    [
      [10 * Math.cos(rad(-10)), 10 * Math.sin(rad(-10))],
      [12 * Math.cos(rad(5)), 12 * Math.sin(rad(5))],
      [2 * sub, sub],
      [10 * Math.cos(rad(-10)), 10 * Math.sin(rad(-10))],
    ],
  ];
  const p3Ref: GeoJSON.Position[][] = [
    [
      [10 * Math.cos(rad(242)), 10 * Math.sin(rad(242))],
      [12 * Math.cos(rad(270)), 12 * Math.sin(rad(270))],
      [10 * Math.cos(rad(300)), 10 * Math.sin(rad(300))],
      [10 * Math.cos(rad(242)), 10 * Math.sin(rad(242))],
    ],
  ];
  checkAllOrderings(
    [p1Sub, p2Huge, p3Ref],
    [
      [0, 1e50],
      [2 * sub, sub],
    ],
    "sub=MIN_VALUE vs 1e50"
  );

  // Reproducer 2: s = 1e-318 paired with 1e50 leg across tight angular deltas
  const s318 = 1e-318;
  const p1S318: GeoJSON.Position[][] = [
    [
      [10 * Math.cos(rad(-10)), 10 * Math.sin(rad(-10))],
      [12 * Math.cos(rad(5)), 12 * Math.sin(rad(5))],
      [2 * s318, s318],
      [10 * Math.cos(rad(-10)), 10 * Math.sin(rad(-10))],
    ],
  ];
  const exactGap1 = Math.atan2(2, 1);
  for (const dAng of [-1e-6, -2e-7, 2e-7, 1e-6]) {
    const ang3 = Math.PI + exactGap1 + dAng;
    const p3Start: GeoJSON.Position = [
      10 * Math.cos(ang3),
      10 * Math.sin(ang3),
    ];
    const p3Near: GeoJSON.Position[][] = [
      [
        p3Start,
        [12 * Math.cos(rad(270)), 12 * Math.sin(rad(270))],
        [10 * Math.cos(rad(300)), 10 * Math.sin(rad(300))],
        p3Start,
      ],
    ];
    const expected: [GeoJSON.Position, GeoJSON.Position] =
      dAng < 0
        ? [
            [0, 1e50],
            [2 * s318, s318],
          ]
        : [p3Start, [-1, 0]];
    checkAllOrderings(
      [p1S318, p2Huge, p3Near],
      expected,
      `s=1e-318 dAng=${dAng}`
    );
  }

  t.end();
});
