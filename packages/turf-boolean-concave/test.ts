import { glob } from "glob";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { polygon } from "@turf/helpers";
import { booleanConcave as isConcave } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("isConcave#fixtures", (t) => {
  // True Fixtures
  glob
    .sync(path.join(__dirname, "test", "true", "*.geojson"))
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync(filepath);
      const feature = geojson.features[0];
      t.true(isConcave(feature), "[true] " + name);
    });
  // False Fixtures
  glob
    .sync(path.join(__dirname, "test", "false", "*.geojson"))
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync(filepath);
      const feature = geojson.features[0];
      t.false(isConcave(feature), "[false] " + name);
    });
  t.end();
});

test("isConcave -- Geometry types", (t) => {
  const poly = polygon([
    [
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
    ],
  ]);

  t.equal(isConcave(poly), false, "Feature");
  t.equal(isConcave(poly.geometry), false, "Geometry Object");

  t.end();
});

import fs from "fs";
import type { Feature, FeatureCollection, Polygon, Position } from "geojson";

function deepFreeze<T>(obj: T): T {
  if (obj !== null && typeof obj === "object") {
    Object.freeze(obj);
    for (const val of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(val);
    }
  }
  return obj;
}

function reverseRing(ring: Position[]): Position[] {
  return [...ring].reverse();
}

function rotateRing(ring: Position[], shift: number): Position[] {
  const open = ring.slice(0, -1);
  const n = open.length;
  const k = ((shift % n) + n) % n;
  const rotated = [...open.slice(k), ...open.slice(0, k)];
  rotated.push([...rotated[0]]);
  return rotated;
}

function starRing(n: number, step: number, reverse = false): Position[] {
  const open: Position[] = [];
  for (let i = 0; i < n; i++) {
    const angle = (2 * Math.PI * ((i * step) % n)) / n;
    open.push([Math.cos(angle), Math.sin(angle)]);
  }
  if (reverse) {
    open.reverse();
  }
  open.push([...open[0]]);
  return open;
}

test("isConcave -- explicit fixtures (fs.readdirSync, frozen, all rotations & windings)", (t) => {
  const dirs: Array<[string, boolean]> = [
    ["true", true],
    ["false", false],
  ];
  let checkedCount = 0;

  for (const [dirName, expected] of dirs) {
    const dirPath = path.join(__dirname, "test", dirName);
    const files = fs
      .readdirSync(dirPath)
      .filter((f) => f.endsWith(".geojson"))
      .sort();
    for (const file of files) {
      const filepath = path.join(dirPath, file);
      const fc = loadJsonFileSync(
        filepath
      ) as unknown as FeatureCollection<Polygon>;
      const feature = deepFreeze(fc.features[0]);
      t.equal(isConcave(feature), expected, `[${dirName}] ${file} (frozen)`);
      t.equal(
        isConcave(feature.geometry),
        expected,
        `[${dirName}] ${file} geometry (frozen)`
      );

      const ring = feature.geometry.coordinates[0];
      const n = ring.length - 1;
      for (let s = 0; s < n; s++) {
        const rot = rotateRing(ring, s);
        t.equal(
          isConcave(polygon([rot])),
          expected,
          `[${dirName}] ${file} rot=${s}`
        );
        t.equal(
          isConcave(polygon([reverseRing(rot)])),
          expected,
          `[${dirName}] ${file} rot=${s} reversed`
        );
      }
      checkedCount++;
    }
  }

  t.equal(checkedCount, 5, "verified all 5 upstream fixtures explicitly");
  t.end();
});

test("isConcave -- BC-1 collinear vertices, duplicates, foldbacks, and CW/CCW invariance", (t) => {
  const convexWithCollinearAndDups: Array<[string, Position[]]> = [
    [
      "CCW square + collinear midpoint",
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
        [0, 0.5],
        [0, 0],
      ],
    ],
    [
      "CCW square + multiple collinear midpoints on every edge",
      [
        [0, 0],
        [0.25, 0],
        [0.5, 0],
        [1, 0],
        [1, 0.5],
        [1, 1],
        [0.5, 1],
        [0, 1],
        [0, 0.5],
        [0, 0],
      ],
    ],
    [
      "CCW triangle + collinear midpoint",
      [
        [0, 0],
        [1, 0],
        [0, 1],
        [0, 0.5],
        [0, 0],
      ],
    ],
    [
      "CCW square + duplicate consecutive start vertex",
      [
        [0, 0],
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
        [0, 0],
      ],
    ],
    [
      "CCW square + duplicate closing seam vertex",
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
        [0, 0],
        [0, 0],
      ],
    ],
    [
      "CCW square + interior duplicate + collinear vertices",
      [
        [0, 0],
        [0.5, 0],
        [0.5, 0],
        [1, 0],
        [1, 1],
        [1, 1],
        [0, 1],
        [0, 0],
      ],
    ],
  ];

  for (const [label, ring] of convexWithCollinearAndDups) {
    const n = ring.length - 1;
    for (let s = 0; s < n; s++) {
      const rot = rotateRing(ring, s);
      t.equal(isConcave(polygon([rot])), false, `${label} CCW rot=${s}`);
      t.equal(
        isConcave(polygon([reverseRing(rot)])),
        false,
        `${label} CW rot=${s}`
      );
    }
  }

  // Degenerate zero-area 0D point & 1D collinear polygons (zero strict turns)
  t.equal(
    isConcave(
      polygon([
        [
          [0, 0],
          [0, 0],
          [0, 0],
          [0, 0],
        ],
      ])
    ),
    false,
    "collapsed 0D point ring is not concave"
  );
  t.equal(
    isConcave(
      polygon([
        [
          [0, 0],
          [5, 0],
          [10, 0],
          [0, 0],
        ],
      ])
    ),
    false,
    "1D collinear segment ring is not concave"
  );
  t.equal(
    isConcave(
      polygon([
        [
          [0, 0],
          [5, 0],
          [10, 0],
          [5, 0],
          [0, 0],
        ],
      ])
    ),
    false,
    "1D collinear back-and-forth ring is not concave"
  );

  // 180-degree foldback spikes on non-degenerate polygons must be detected as concave
  const foldbackRings: Array<[string, Position[]]> = [
    [
      "square with outward antenna spike",
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [15, 10],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
    [
      "square with collinear edge backtrack",
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [5, 10],
        [7, 10],
        [0, 10],
        [0, 0],
      ],
    ],
    [
      "triangle with extended collinear spike",
      [
        [0, 0],
        [10, 0],
        [15, 0],
        [10, 0],
        [0, 10],
        [0, 0],
      ],
    ],
    [
      "square with inward slit spike",
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [5, 10],
        [5, 5],
        [5, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  ];

  for (const [label, ring] of foldbackRings) {
    t.equal(isConcave(polygon([ring])), true, `${label} CCW`);
    t.equal(isConcave(polygon([reverseRing(ring)])), true, `${label} CW`);
  }

  t.end();
});

test("isConcave -- BC-2 holed polygons (including holed triangles & zero-area holes)", (t) => {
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
      [3, 7],
      [7, 7],
      [7, 3],
      [3, 3],
    ],
  ]);
  t.equal(isConcave(deepFreeze(holedSquare)), true, "square with hole");

  const holedTriangle = polygon([
    [
      [0, 0],
      [10, 0],
      [5, 10],
      [0, 0],
    ],
    [
      [4, 2],
      [4, 4],
      [6, 2],
      [4, 2],
    ],
  ]);
  t.equal(isConcave(holedTriangle), true, "triangle with hole");
  t.equal(
    isConcave(
      polygon([
        reverseRing(holedTriangle.geometry.coordinates[0]),
        reverseRing(holedTriangle.geometry.coordinates[1]),
      ])
    ),
    true,
    "CW triangle with CCW hole"
  );

  // Zero-area degenerate hole inside convex outer ring does not make it concave
  const squareWithPointHole = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [5, 5],
      [5, 5],
      [5, 5],
      [5, 5],
    ],
  ]);
  t.equal(
    isConcave(squareWithPointHole),
    false,
    "convex square with collapsed 0D point hole"
  );

  const squareWithCollinearHole = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [2, 2],
      [5, 2],
      [8, 2],
      [2, 2],
    ],
  ]);
  t.equal(
    isConcave(squareWithCollinearHole),
    false,
    "convex square with 1D collinear zero-area hole"
  );

  // Tiny-area Shewchuk hole that collapses in naive float64 shoelace still has exact non-zero area
  const e27 = 2 ** -27;
  const e26 = 2 ** -26;
  const tinyHolePoly = polygon([
    [
      [-10, -10],
      [10, -10],
      [10, 10],
      [-10, 10],
      [-10, -10],
    ],
    [
      [0, 0],
      [1 + e27, 1],
      [1 + e26, 1 + e27],
      [0, 0],
    ],
  ]);
  t.equal(
    isConcave(tinyHolePoly),
    true,
    "square with exact tiny Shewchuk-area hole"
  );

  t.end();
});

test("isConcave -- BC-3 self-intersecting star polygons, double-wound rings, and bowties", (t) => {
  const intPentagram: Position[] = [
    [0, 10],
    [6, -8],
    [-9, 3],
    [9, 3],
    [-6, -8],
    [0, 10],
  ];
  t.equal(isConcave(polygon([intPentagram])), true, "integer pentagram CCW");
  t.equal(
    isConcave(polygon([reverseRing(intPentagram)])),
    true,
    "integer pentagram CW"
  );

  const starCases: Array<[number, number]> = [
    [5, 2],
    [7, 2],
    [7, 3],
    [9, 2],
    [9, 4],
  ];
  for (const [n, step] of starCases) {
    t.equal(
      isConcave(polygon([starRing(n, step, false)])),
      true,
      `star {${n}/${step}} CCW`
    );
    t.equal(
      isConcave(polygon([starRing(n, step, true)])),
      true,
      `star {${n}/${step}} CW`
    );
  }

  // Double-wound square & double-wound triangle (constant turn sign, winding number 2)
  const doubleSquare: Position[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
    [0, 0],
  ];
  t.equal(isConcave(polygon([doubleSquare])), true, "double-wound square CCW");
  t.equal(
    isConcave(polygon([reverseRing(doubleSquare)])),
    true,
    "double-wound square CW"
  );

  const doubleTri: Position[] = [
    [0, 0],
    [1, 0],
    [0, 1],
    [0, 0],
    [1, 0],
    [0, 1],
    [0, 0],
  ];
  t.equal(isConcave(polygon([doubleTri])), true, "double-wound triangle CCW");
  t.equal(
    isConcave(polygon([reverseRing(doubleTri)])),
    true,
    "double-wound triangle CW"
  );

  // Bowtie
  const bowtie: Position[] = [
    [0, 0],
    [10, 10],
    [10, 0],
    [0, 10],
    [0, 0],
  ];
  t.equal(isConcave(polygon([bowtie])), true, "bowtie CCW");
  t.equal(isConcave(polygon([reverseRing(bowtie)])), true, "bowtie CW");

  t.end();
});

test("isConcave -- BC-4 exact orient2dSign against float64 cancellation and extreme scales", (t) => {
  // Geographic strict sign-flip (exact z = -4.279e-15 < 0, float64 z = +7.105e-15 > 0)
  const A: Position = [-5.07029980861398, -9.434899225240091];
  const B: Position = [0.002778269378523681, -0.0025520491454853753];
  const C: Position = [6.285301902484628, 11.678510835840838];

  const geoStrictConvex: Position[] = [A, B, C, [20, 0], [10, -20], A];
  t.equal(
    isConcave(polygon([geoStrictConvex])),
    false,
    "geographic sign-flip strictly convex"
  );
  t.equal(
    isConcave(polygon([reverseRing(geoStrictConvex)])),
    false,
    "geographic sign-flip strictly convex reversed"
  );

  const geoStrictConcave: Position[] = [A, B, C, [-10, 20], [-20, 0], A];
  t.equal(
    isConcave(polygon([geoStrictConcave])),
    true,
    "geographic sign-flip strictly concave"
  );
  t.equal(
    isConcave(polygon([reverseRing(geoStrictConcave)])),
    true,
    "geographic sign-flip strictly concave reversed"
  );

  // Shewchuk 2^-27 zero-collapse
  const e27 = 2 ** -27;
  const e26 = 2 ** -26;
  const shewchukConvex: Position[] = [
    [1 + e27, 1],
    [0, 0],
    [-(1 + e26), -(1 + e27)],
    [0, -3],
    [3, 0],
    [1 + e27, 1],
  ];
  t.equal(
    isConcave(polygon([shewchukConvex])),
    false,
    "Shewchuk 2^-27 strictly convex CCW"
  );
  t.equal(
    isConcave(polygon([reverseRing(shewchukConvex)])),
    false,
    "Shewchuk 2^-27 strictly convex CW"
  );

  const shewchukConcave: Position[] = [
    [1 + e27, 1],
    [0, 0],
    [-(1 + e26), -(1 + e27)],
    [-2, 1],
    [0, 2],
    [1 + e27, 1],
  ];
  t.equal(
    isConcave(polygon([shewchukConcave])),
    true,
    "Shewchuk 2^-27 strictly concave CCW"
  );
  t.equal(
    isConcave(polygon([reverseRing(shewchukConcave)])),
    true,
    "Shewchuk 2^-27 strictly concave CW"
  );

  // Extreme scales: ±1e308 overflow & ±1e-308 underflow
  for (const s of [1e308, 1e-308]) {
    const convexSq: Position[] = [
      [0, 0],
      [s, 0],
      [s, s],
      [0, s],
      [0, 0],
    ];
    const concavePent: Position[] = [
      [0, 0],
      [s, 0],
      [s, s],
      [0.5 * s, 0.25 * s],
      [0, s],
      [0, 0],
    ];
    t.equal(isConcave(polygon([convexSq])), false, `extreme scale ${s} convex`);
    t.equal(
      isConcave(polygon([concavePent])),
      true,
      `extreme scale ${s} concave`
    );
  }

  t.end();
});

test("isConcave -- BC-5 strict GeoJSON, empty Polygon, ring, and non-finite validation", (t) => {
  // Valid RFC 7946 empty Polygon returns false cleanly (never TypeError)
  t.equal(
    isConcave({ type: "Polygon", coordinates: [] }),
    false,
    "empty Polygon Geometry returns false"
  );
  t.equal(
    isConcave({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [] },
    }),
    false,
    "empty Polygon Feature returns false"
  );

  // Invalid inputs must throw clean Error (not TypeError)
  const sparseRing: unknown[] = new Array(4);
  sparseRing[0] = [0, 0];
  sparseRing[1] = [1, 0];
  sparseRing[3] = [0, 0];

  const sparsePos: unknown[] = new Array(3);
  sparsePos[0] = 0;
  sparsePos[1] = 0;

  const invalidInputs: Array<[string, unknown]> = [
    ["null", null],
    ["undefined", undefined],
    ["primitive number", 42],
    ["array", []],
    ["Feature(null)", { type: "Feature", properties: {}, geometry: null }],
    [
      "MultiPolygon",
      {
        type: "MultiPolygon",
        coordinates: [
          [
            [
              [0, 0],
              [10, 0],
              [10, 10],
              [5, 2],
              [0, 10],
              [0, 0],
            ],
          ],
        ],
      },
    ],
    ["Point", { type: "Point", coordinates: [0, 0] }],
    [
      "LineString",
      {
        type: "LineString",
        coordinates: [
          [0, 0],
          [10, 0],
          [5, 2],
          [0, 10],
        ],
      },
    ],
    ["FeatureCollection", { type: "FeatureCollection", features: [] }],
    ["GeometryCollection", { type: "GeometryCollection", geometries: [] }],
    ["non-array coordinates", { type: "Polygon", coordinates: "bad" }],
    ["empty ring [[]]", { type: "Polygon", coordinates: [[]] }],
    [
      "ring with < 4 positions",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [0, 0],
          ],
        ],
      },
    ],
    [
      "unclosed 4-vertex concave quad",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [2, 2],
            [0, 10],
          ],
        ],
      },
    ],
    [
      "unclosed 5-vertex concave pentagon",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [5, 5],
          ],
        ],
      },
    ],
    [
      "3D ring mismatched closing Z",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0, 1],
            [1, 0, 2],
            [1, 1, 3],
            [0, 0, 9],
          ],
        ],
      },
    ],
    [
      "NaN X coordinate",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [NaN, 10],
            [0, 10],
            [0, 0],
          ],
        ],
      },
    ],
    [
      "Infinity Y coordinate",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, Infinity],
            [0, 10],
            [0, 0],
          ],
        ],
      },
    ],
    [
      "NaN Z coordinate",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0, 0],
            [10, 0, NaN],
            [10, 10, 0],
            [0, 0, 0],
          ],
        ],
      },
    ],
    [
      "Infinity M coordinate",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0, 0, 1],
            [10, 0, 0, -Infinity],
            [10, 10, 0, 1],
            [0, 0, 0, 1],
          ],
        ],
      },
    ],
    [
      "sparse ring array",
      {
        type: "Polygon",
        coordinates: [sparseRing],
      },
    ],
    [
      "sparse position array",
      {
        type: "Polygon",
        coordinates: [[sparsePos, [1, 0, 0], [1, 1, 0], [0, 0, 0]]],
      },
    ],
    [
      "invalid hole inside valid triangle",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [5, 10],
            [0, 0],
          ],
          [
            [4, 2],
            [6, 2],
            [5, 4],
          ],
        ],
      },
    ],
  ];

  for (const [label, bad] of invalidInputs) {
    let caught: unknown = null;
    try {
      isConcave(bad as unknown as Feature<Polygon>);
    } catch (err) {
      caught = err;
    }
    t.ok(
      caught instanceof Error && !(caught instanceof TypeError),
      `throws clean Error (not TypeError) on ${label}`
    );
  }

  t.end();
});

test("isConcave -- BC-6 explicit RFC 7946 antimeridian bbox unwrapping", (t) => {
  const amHexCoords: Position[][] = [
    [
      [170, 0],
      [180, -2],
      [-170, 0],
      [-170, 10],
      [180, 12],
      [170, 10],
      [170, 0],
    ],
  ];

  // With explicit 4D AM bbox -> unwrapped convex hexagon => false
  const amHex4D = deepFreeze(
    polygon(amHexCoords, {}, { bbox: [170, -2, -170, 12] })
  );
  t.equal(isConcave(amHex4D), false, "AM convex hexagon with 4D AM bbox");
  t.equal(
    isConcave(
      polygon([reverseRing(amHexCoords[0])], {}, { bbox: [170, -2, -170, 12] })
    ),
    false,
    "AM convex hexagon CW with 4D AM bbox"
  );

  // With valid 6D AM bbox -> unwrapped convex hexagon => false
  const amHex6D = polygon(
    amHexCoords,
    {},
    { bbox: [170, -2, 0, -170, 12, 50] }
  );
  t.equal(isConcave(amHex6D), false, "AM convex hexagon with valid 6D AM bbox");

  // With invalid 6D AM bbox (minZ > maxZ) -> rejected, stays planar => true
  const amHexBad6D = polygon(
    amHexCoords,
    {},
    { bbox: [170, -2, 100, -170, 12, 10] }
  );
  t.equal(
    isConcave(amHexBad6D),
    true,
    "AM hexagon with invalid 6D bbox (minZ > maxZ) falls back to planar"
  );

  // Without AM bbox -> stays strictly 2D planar Cartesian => true
  t.equal(
    isConcave(polygon(amHexCoords)),
    true,
    "AM hexagon without bbox stays 2D planar Cartesian"
  );

  // Innermost valid bbox wins: Geometry non-AM bbox overrides Feature AM bbox
  const geomOverride: Feature<Polygon> = {
    type: "Feature",
    bbox: [170, -2, -170, 12],
    properties: {},
    geometry: {
      type: "Polygon",
      bbox: [-180, -2, 180, 12],
      coordinates: amHexCoords,
    },
  };
  t.equal(
    isConcave(geomOverride),
    true,
    "innermost Geometry non-AM bbox overrides Feature AM bbox"
  );

  // Concave polygon crossing antimeridian with AM bbox => true
  const amConcave = polygon(
    [
      [
        [170, 0],
        [-170, 0],
        [-170, 10],
        [180, 3],
        [170, 10],
        [170, 0],
      ],
    ],
    {},
    { bbox: [170, 0, -170, 10] }
  );
  t.equal(isConcave(amConcave), true, "AM concave polygon with AM bbox");

  // Convex AM hexagon with interior hole => true
  const amHoled = polygon(
    [
      amHexCoords[0],
      [
        [176, 2],
        [-176, 2],
        [-176, 8],
        [176, 8],
        [176, 2],
      ],
    ],
    {},
    { bbox: [170, -2, -170, 12] }
  );
  t.equal(isConcave(amHoled), true, "AM convex hexagon with hole is concave");

  // Stale AM bbox on normal planar square must NOT corrupt planar evaluation
  const staleAmBBox = polygon(
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
    {},
    { bbox: [170, 0, -170, 10] }
  );
  t.equal(
    isConcave(staleAmBBox),
    false,
    "stale AM bbox on [0..10]^2 is ignored and stays planar convex"
  );

  // Stale AM bbox with out-of-range latitude (y > north) falls back to planar
  const staleLatAm = polygon(amHexCoords, {}, { bbox: [170, -2, -170, 5] });
  t.equal(
    isConcave(staleLatAm),
    true,
    "stale AM bbox with y outside [south, north] falls back to planar"
  );

  // Exact shift { x, y, sx: 360 } avoids float64 +360 rounding loss near x = 0 (east = 0)
  const eps = 2 ** -40;
  const exactShiftConvex = polygon(
    [
      [
        [-2 * eps, 0],
        [-eps, eps - 2 ** -52 * eps],
        [0, 2 * eps],
        [179, 5],
        [179, -5],
        [-2 * eps, 0],
      ],
    ],
    {},
    { bbox: [170, -10, 0, 10] }
  );
  t.equal(
    isConcave(exactShiftConvex),
    false,
    "exact AM +360 shift preserves sub-ULP precision for strictly convex corner"
  );

  const exactShiftConcave = polygon(
    [
      [
        [-2 * eps, 0],
        [-eps, eps + 2 ** -52 * eps],
        [0, 2 * eps],
        [179, 5],
        [179, -5],
        [-2 * eps, 0],
      ],
    ],
    {},
    { bbox: [170, -10, 0, 10] }
  );
  t.equal(
    isConcave(exactShiftConcave),
    true,
    "exact AM +360 shift preserves sub-ULP precision for strictly concave corner"
  );

  // Seam-adjacent [180, y] and [-180, y] deduplicate cleanly under AM unwrapping
  const seamDupAm = polygon(
    [
      [
        [170, 0],
        [180, -2],
        [-180, -2],
        [-170, 0],
        [-170, 10],
        [170, 10],
        [170, 0],
      ],
    ],
    {},
    { bbox: [170, -2, -170, 10] }
  );
  t.equal(
    isConcave(seamDupAm),
    false,
    "AM convex polygon with [180,-2] and [-180,-2] seam pair"
  );

  // 3D polygon with identical XY consecutive duplicate & -0/+0 closing equivalence
  t.equal(
    isConcave(
      polygon([
        [
          [0, 0, 10],
          [0, 0, 25],
          [1, 0, 30],
          [1, 1, 40],
          [0, 1, 50],
          [-0, 0, 10],
        ],
      ])
    ),
    false,
    "3D convex square with consecutive XY duplicate and -0 closing"
  );

  t.end();
});

test("isConcave -- C83-F1 zero-signed-area 2D holes vs 0D/1D collinear holes (rotations & reversals)", (t) => {
  const sqOuter: Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];

  const nonCollinearZeroAreaHoles: Array<[string, Position[]]> = [
    [
      "Z-order rectangular bowtie hole [SW, SE, NW, NE, SW]",
      [
        [3, 3],
        [7, 3],
        [3, 7],
        [7, 7],
        [3, 3],
      ],
    ],
    [
      "asymmetric Z-order trapezoidal bowtie hole",
      [
        [3, 3],
        [7, 3],
        [3, 5],
        [7, 9],
        [3, 3],
      ],
    ],
    [
      "vertically perturbed Z-order bowtie hole (signed area still 0)",
      [
        [3, 3],
        [7, 3],
        [3, 7],
        [7, 7 + 1e-12],
        [3, 3],
      ],
    ],
    [
      "figure-8 balanced opposite-wound cancelling-area hole",
      [
        [2, 2],
        [5, 2],
        [5, 5],
        [2, 5],
        [2, 2],
        [5, 5],
        [5, 8],
        [8, 8],
        [8, 5],
        [5, 5],
        [2, 2],
      ],
    ],
    [
      "non-adjacent duplicate with non-collinear vertex hole",
      [
        [2, 2],
        [5, 2],
        [2, 2],
        [5, 5],
        [2, 2],
      ],
    ],
    [
      "L-shaped non-collinear slit hole",
      [
        [2, 2],
        [5, 2],
        [5, 5],
        [5, 2],
        [2, 2],
      ],
    ],
  ];

  // Frozen check on Z-order rectangular hole (Feature and Geometry)
  const frozenZPoly = deepFreeze(
    polygon([sqOuter, nonCollinearZeroAreaHoles[0][1]])
  );
  t.equal(isConcave(frozenZPoly), true, "frozen Z-order hole Feature");
  t.equal(
    isConcave(frozenZPoly.geometry),
    true,
    "frozen Z-order hole Geometry"
  );

  for (const [label, hole] of nonCollinearZeroAreaHoles) {
    const n = hole.length - 1;
    for (let s = 0; s < n; s++) {
      const rot = rotateRing(hole, s);
      t.equal(isConcave(polygon([sqOuter, rot])), true, `${label} rot=${s}`);
      t.equal(
        isConcave(polygon([reverseRing(sqOuter), reverseRing(rot)])),
        true,
        `${label} rot=${s} reversed`
      );
    }
  }

  // Antimeridian Z-order hole with 4D and 6D RFC 7946 AM bboxes
  const amOuter: Position[] = [
    [170, -10],
    [-170, -10],
    [-170, 10],
    [170, 10],
    [170, -10],
  ];
  const amZHole: Position[] = [
    [175, -5],
    [-175, -5],
    [175, 5],
    [-175, 5],
    [175, -5],
  ];
  const amBBoxes: Array<
    [
      string,
      (
        | [number, number, number, number]
        | [number, number, number, number, number, number]
      ),
    ]
  > = [
    ["4D AM bbox", [170, -10, -170, 10]],
    ["6D AM bbox", [170, -10, 0, -170, 10, 100]],
  ];

  for (const [bboxLabel, bbox] of amBBoxes) {
    const n = amZHole.length - 1;
    for (let s = 0; s < n; s++) {
      const rot = rotateRing(amZHole, s);
      t.equal(
        isConcave(polygon([amOuter, rot], {}, { bbox })),
        true,
        `AM Z-order hole (${bboxLabel}) rot=${s}`
      );
      t.equal(
        isConcave(
          polygon([reverseRing(amOuter), reverseRing(rot)], {}, { bbox })
        ),
        true,
        `AM Z-order hole (${bboxLabel}) rot=${s} reversed`
      );
    }
  }

  // Degenerate 0D point & 1D collinear holes must still return false
  const degenerateHoles: Array<[string, Position[]]> = [
    [
      "0D collapsed point hole",
      [
        [5, 5],
        [5, 5],
        [5, 5],
        [5, 5],
      ],
    ],
    [
      "1D collinear back-and-forth hole",
      [
        [2, 2],
        [5, 2],
        [8, 2],
        [5, 2],
        [2, 2],
      ],
    ],
    [
      "1D collinear diagonal hole with non-adjacent duplicate",
      [
        [2, 2],
        [4, 4],
        [2, 2],
        [6, 6],
        [2, 2],
      ],
    ],
  ];

  for (const [label, hole] of degenerateHoles) {
    const n = hole.length - 1;
    for (let s = 0; s < n; s++) {
      const rot = rotateRing(hole, s);
      t.equal(isConcave(polygon([sqOuter, rot])), false, `${label} rot=${s}`);
      t.equal(
        isConcave(polygon([reverseRing(sqOuter), reverseRing(rot)])),
        false,
        `${label} rot=${s} reversed`
      );
    }
  }

  // AM 1D collinear seam hole must still return false
  const amCollinearHole: Position[] = [
    [175, 0],
    [180, 0],
    [-180, 0],
    [-175, 0],
    [175, 0],
  ];
  for (let s = 0; s < amCollinearHole.length - 1; s++) {
    const rot = rotateRing(amCollinearHole, s);
    t.equal(
      isConcave(polygon([amOuter, rot], {}, { bbox: [170, -10, -170, 10] })),
      false,
      `AM 1D collinear seam hole rot=${s}`
    );
    t.equal(
      isConcave(
        polygon(
          [reverseRing(amOuter), reverseRing(rot)],
          {},
          { bbox: [170, -10, -170, 10] }
        )
      ),
      false,
      `AM 1D collinear seam hole rot=${s} reversed`
    );
  }

  // Tiny Shewchuk 2^-27 hole still returns true across all rotations & reversals
  const e27 = 2 ** -27;
  const e26 = 2 ** -26;
  const bigOuter: Position[] = [
    [-10, -10],
    [10, -10],
    [10, 10],
    [-10, 10],
    [-10, -10],
  ];
  const shewchukHole: Position[] = [
    [0, 0],
    [1 + e27, 1],
    [1 + e26, 1 + e27],
    [0, 0],
  ];
  for (let s = 0; s < shewchukHole.length - 1; s++) {
    const rot = rotateRing(shewchukHole, s);
    t.equal(
      isConcave(polygon([bigOuter, rot])),
      true,
      `Shewchuk 2^-27 hole rot=${s}`
    );
    t.equal(
      isConcave(polygon([reverseRing(bigOuter), reverseRing(rot)])),
      true,
      `Shewchuk 2^-27 hole rot=${s} reversed`
    );
  }

  // Extreme scales (1e308 overflow & 5e-324 subnormal) for Z-order and 1D holes
  const extremeCases: Array<[string, Position[], Position[], Position[]]> = [
    [
      "1e308",
      [
        [0, 0],
        [1e308, 0],
        [1e308, 1e308],
        [0, 1e308],
        [0, 0],
      ],
      [
        [3e307, 3e307],
        [7e307, 3e307],
        [3e307, 7e307],
        [7e307, 7e307],
        [3e307, 3e307],
      ],
      [
        [2e307, 5e307],
        [5e307, 5e307],
        [8e307, 5e307],
        [2e307, 5e307],
      ],
    ],
    [
      "5e-324",
      [
        [-5e-323, -5e-323],
        [5e-323, -5e-323],
        [5e-323, 5e-323],
        [-5e-323, 5e-323],
        [-5e-323, -5e-323],
      ],
      [
        [0, 0],
        [5e-324, 0],
        [0, 5e-324],
        [5e-324, 5e-324],
        [0, 0],
      ],
      [
        [0, 0],
        [5e-324, 0],
        [1e-323, 0],
        [5e-324, 0],
        [0, 0],
      ],
    ],
  ];

  for (const [label, outer, zHole, colHole] of extremeCases) {
    t.equal(
      isConcave(polygon([outer, zHole])),
      true,
      `extreme scale ${label} Z-order hole`
    );
    t.equal(
      isConcave(polygon([reverseRing(outer), reverseRing(zHole)])),
      true,
      `extreme scale ${label} Z-order hole reversed`
    );
    t.equal(
      isConcave(polygon([outer, colHole])),
      false,
      `extreme scale ${label} 1D collinear hole`
    );
    t.equal(
      isConcave(polygon([reverseRing(outer), reverseRing(colHole)])),
      false,
      `extreme scale ${label} 1D collinear hole reversed`
    );
  }

  t.end();
});
