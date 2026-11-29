import test from "tape";
import { glob } from "glob";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import shapely from "boolean-shapely";
import type {
  BBox,
  Feature,
  Geometry,
  LineString,
  MultiPoint,
  Polygon,
  Position,
} from "geojson";
import { booleanCrosses as crosses } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function lineFeat(coords: Position[], bbox?: BBox): Feature<LineString> {
  const f: Feature<LineString> = {
    type: "Feature",
    properties: {},
    geometry: { type: "LineString", coordinates: coords },
  };
  if (bbox) f.bbox = bbox;
  return f;
}

function polyFeat(coords: Position[][], bbox?: BBox): Feature<Polygon> {
  const f: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: coords },
  };
  if (bbox) f.bbox = bbox;
  return f;
}

function mpFeat(coords: Position[]): Feature<MultiPoint> {
  return {
    type: "Feature",
    properties: {},
    geometry: { type: "MultiPoint", coordinates: coords },
  };
}

test("turf-boolean-crosses", (t) => {
  // True Fixtures
  glob
    .sync(path.join(__dirname, "test", "true", "**", "*.geojson"), {
      windowsPathsNoEscape: true,
    })
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync<{
        features: [Feature<Geometry>, Feature<Geometry>];
      }>(filepath);
      const feature1 = geojson.features[0];
      const feature2 = geojson.features[1];
      if (process.env.SHAPELY)
        shapely
          .crosses(feature1, feature2)
          .then((result) => t.true(result, "[true] shapely - " + name));
      t.true(crosses(feature1, feature2), "[true] " + name);
    });
  // False Fixtures
  glob
    .sync(path.join(__dirname, "test", "false", "**", "*.geojson"), {
      windowsPathsNoEscape: true,
    })
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync<{
        features: [Feature<Geometry>, Feature<Geometry>];
      }>(filepath);
      const feature1 = geojson.features[0];
      const feature2 = geojson.features[1];
      if (process.env.SHAPELY)
        shapely
          .crosses(feature1, feature2)
          .then((result) => t.false(result, "[false] shapely - " + name));
      t.false(crosses(feature1, feature2), "[false] " + name);
    });
  t.end();
});

test("turf-boolean-crosses -- C-P0-1 exact rational midpoint on slanted 1/3 line", (t) => {
  const tri = polyFeat([
    [
      [0, 0],
      [3, 1],
      [0, 1],
      [0, 0],
    ],
  ]);
  const slantedOutside = lineFeat([
    [1, 1 / 3],
    [3, 1],
  ]);
  t.false(
    crosses(slantedOutside, tri),
    "C-P0-1: LineString([[1, 1/3], [3, 1]]) lies strictly outside hypotenuse and does not cross triangle"
  );
  t.false(
    crosses(tri, slantedOutside),
    "C-P0-1 (reversed): Polygon x slanted 1/3 LineString is false"
  );

  // Control: slightly above the hypotenuse enters interior and crosses when extended outside
  const slantedCrossing = lineFeat([
    [1, 1 / 3 + 1e-15],
    [4, 1],
  ]);
  t.true(
    crosses(slantedCrossing, tri),
    "C-P0-1 control: line starting 1e-15 inside triangle and exiting to [4, 1] crosses"
  );

  // Exact MultiPoint/LineString collinearity: [1, 0.3] is strictly below [[0, 0], [10, 3]]
  const diag10_3 = lineFeat([
    [0, 0],
    [10, 3],
  ]);
  t.false(
    crosses(
      mpFeat([
        [1, 0.3],
        [5, 5],
      ]),
      diag10_3
    ),
    "C-P0-1 exact segment: MultiPoint([[1, 0.3], [5, 5]]) does not cross [[0,0],[10,3]]"
  );
  t.true(
    crosses(
      lineFeat([
        [1, 0.3],
        [1, 1],
      ]),
      diag10_3
    ),
    "C-P0-1 exact segment: [[1, 0.3], [1, 1]] crosses [[0,0],[10,3]] strictly between endpoints"
  );
  t.end();
});

test("turf-boolean-crosses -- C-P0-2 zero-tolerance crossing params & 1e16 collapse", (t) => {
  // 1. Near-endpoint crossing (5e-16 inside)
  const thinPoly = polyFeat([
    [
      [0, 0],
      [5e-16, 0],
      [5e-16, 1],
      [0, 1],
      [0, 0],
    ],
  ]);
  const unitLine = lineFeat([
    [0, 0.5],
    [1, 0.5],
  ]);
  t.true(
    crosses(unitLine, thinPoly),
    "C-P0-2a: line crossing 5e-16 wide strip near start endpoint returns true"
  );

  // 2. Long-edge 1-ULP parameter collapse at 1e16
  const unitSq = polyFeat([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ]);
  const hugeLine = lineFeat([
    [-1e16, 0.5],
    [1e16, 0.5],
  ]);
  t.true(
    crosses(hugeLine, unitSq),
    "C-P0-2b: [-1e16, 0.5]->[1e16, 0.5] across unit square does not collapse crossing params"
  );

  // 3. Nearly-parallel edges where float64 denom === 0 while exact det !== 0
  const eps = 2 ** -52;
  const eps2 = 2 ** -105;
  const nearParallelPoly = polyFeat([
    [
      [0, -eps2],
      [1 + 2 * eps, 1 + eps],
      [1 + eps, 1],
      [0, -eps2],
    ],
  ]);
  const nearParallelLine = lineFeat([
    [0, 0],
    [1 + eps, 1],
  ]);
  t.true(
    crosses(nearParallelLine, nearParallelPoly),
    "C-P0-2c: nearly-parallel edge with float64 denom === 0 and exact det !== 0 crosses polygon"
  );
  t.end();
});

test("turf-boolean-crosses -- C-P0-3 exact PIP & out-of-bounds holes", (t) => {
  const e = 2 ** -52;
  const poly1 = polyFeat([
    [
      [1 + e, -1],
      [-1 - 2 * e, 1 + e],
      [-2, -1],
      [1 + e, -1],
    ],
  ]);
  t.true(
    crosses(
      mpFeat([
        [0, 0],
        [5, 5],
      ]),
      poly1
    ),
    "C-P0-3a: [0,0] is strictly inside 1-ULP triangle, [5,5] outside -> true"
  );

  const poly2 = polyFeat([
    [
      [1 + e, -1],
      [-1 - 2 * e, 1 + e],
      [2, 2],
      [1 + e, -1],
    ],
  ]);
  t.true(
    crosses(
      mpFeat([
        [0, 0],
        [1, 1],
      ]),
      poly2
    ),
    "C-P0-3b: [0,0] strictly outside 1-ULP triangle, [1,1] strictly inside -> true"
  );

  // Out-of-bounds hole must never register as solid interior
  const oobHolePoly = polyFeat([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
    [
      [5, 0],
      [6, 0],
      [6, 1],
      [5, 1],
      [5, 0],
    ],
  ]);
  t.false(
    crosses(
      mpFeat([
        [5.5, 0.5],
        [10, 10],
      ]),
      oobHolePoly
    ),
    "C-P0-3c: point inside out-of-bounds hole is exterior -> false"
  );
  t.false(
    crosses(
      lineFeat([
        [4.5, 0.5],
        [6.5, 0.5],
      ]),
      oobHolePoly
    ),
    "C-P0-3d: line crossing out-of-bounds hole only -> false"
  );
  t.end();
});

test("turf-boolean-crosses -- C-P0-4 extreme scales 1e-170 underflow & 1e160 overflow", (t) => {
  t.true(
    crosses(
      lineFeat([
        [0, 0],
        [1e-170, 1e-170],
      ]),
      lineFeat([
        [0, 1e-170],
        [1e-170, 0],
      ])
    ),
    "C-P0-4a: Line x Line crossing at 1e-170 scale"
  );
  t.true(
    crosses(
      lineFeat([
        [1e160, 1e160],
        [4e160, 5e160],
      ]),
      lineFeat([
        [3e160, 3e160],
        [2e160, 5e160],
      ])
    ),
    "C-P0-4b: Line x Line crossing at 1e160 scale"
  );
  const tinySq = polyFeat([
    [
      [0, 0],
      [1e-170, 0],
      [1e-170, 1e-170],
      [0, 1e-170],
      [0, 0],
    ],
  ]);
  t.true(
    crosses(
      lineFeat([
        [-1e-170, 5e-171],
        [2e-170, 5e-171],
      ]),
      tinySq
    ),
    "C-P0-4c: Line x Polygon crossing at 1e-170 scale"
  );
  t.true(
    crosses(
      mpFeat([
        [5e-171, 5e-171],
        [2e-170, 5e-171],
      ]),
      tinySq
    ),
    "C-P0-4d: MultiPoint x Polygon crossing at 1e-170 scale"
  );
  const hugeSq = polyFeat([
    [
      [0, 0],
      [1e160, 0],
      [1e160, 1e160],
      [0, 1e160],
      [0, 0],
    ],
  ]);
  t.true(
    crosses(
      lineFeat([
        [-1e160, 5e159],
        [2e160, 5e159],
      ]),
      hugeSq
    ),
    "C-P0-4e: Line x Polygon crossing at 1e160 scale"
  );
  t.end();
});

test("turf-boolean-crosses -- C-P0-5 antimeridian Fiji alignment", (t) => {
  const fiji = polyFeat(
    [
      [
        [170, -10],
        [-170, -10],
        [-170, 10],
        [170, 10],
        [170, -10],
      ],
    ],
    [170, -10, -170, 10]
  );

  // 1. Atlantic planar line must NOT wrap across Pacific
  t.false(
    crosses(
      lineFeat([
        [-100, 0],
        [100, 0],
      ]),
      fiji
    ),
    "C-P0-5a: Atlantic line [-100,0]->[100,0] does not cross Fiji"
  );
  t.false(
    crosses(
      fiji,
      lineFeat([
        [-100, 0],
        [100, 0],
      ])
    ),
    "C-P0-5a (reversed): Fiji does not cross Atlantic line"
  );

  // 2. Already-unwrapped [0, 360] and [-360, 0] lines
  t.true(
    crosses(
      lineFeat([
        [160, 0],
        [350, 0],
      ]),
      fiji
    ),
    "C-P0-5b: already-unwrapped [160,0]->[350,0] crosses Fiji"
  );
  t.true(
    crosses(
      lineFeat([
        [-200, 0],
        [-160, 0],
      ]),
      fiji
    ),
    "C-P0-5b (west-unwrapped): [-200,0]->[-160,0] crosses Fiji"
  );
  t.false(
    crosses(
      lineFeat([
        [175, 0],
        [185, 0],
      ]),
      fiji
    ),
    "C-P0-5b (unwrapped interior): [175,0]->[185,0] stays inside Fiji -> false"
  );

  // 3. Genuine antimeridian-crossing lines
  t.false(
    crosses(
      lineFeat([
        [175, 0],
        [-175, 0],
      ]),
      fiji
    ),
    "C-P0-5c: [175,0]->[-175,0] lies strictly inside Fiji -> false"
  );
  t.true(
    crosses(
      lineFeat([
        [165, 0],
        [-175, 0],
      ]),
      fiji
    ),
    "C-P0-5d: [165,0]->[-175,0] enters Fiji across 170 -> true"
  );
  t.true(
    crosses(
      lineFeat([
        [175, 0],
        [-165, 0],
      ]),
      fiji
    ),
    "C-P0-5e: [175,0]->[-165,0] exits Fiji across -170 -> true"
  );
  t.true(
    crosses(
      lineFeat(
        [
          [160, 0],
          [-160, 0],
        ],
        [160, 0, -160, 0]
      ),
      fiji
    ),
    "C-P0-5f: [160,0]->[-160,0] with antimeridian bbox crosses Fiji -> true"
  );
  t.false(
    crosses(
      lineFeat([
        [160, 0],
        [-160, 0],
      ]),
      fiji
    ),
    "C-P0-5g: [160,0]->[-160,0] without antimeridian bbox stays planar -> false"
  );

  // 4. MultiPoint x Fiji & 6D antimeridian bbox
  const fiji6d = polyFeat(
    [
      [
        [170, -10],
        [-170, -10],
        [-170, 10],
        [170, 10],
        [170, -10],
      ],
    ],
    [170, -10, 0, -170, 10, 100]
  );
  t.true(
    crosses(
      mpFeat([
        [-175, 0],
        [0, 0],
      ]),
      fiji6d
    ),
    "C-P0-5h: MultiPoint with [-175,0] inside Fiji and [0,0] outside -> true"
  );
  t.false(
    crosses(
      mpFeat([
        [175, 0],
        [-175, 0],
      ]),
      fiji6d
    ),
    "C-P0-5i: MultiPoint with both points inside Fiji -> false"
  );
  t.end();
});

test("turf-boolean-crosses -- C-P1-1 NaN/Infinity guards & C-P1-2 ring validation", (t) => {
  const unitSq = polyFeat([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ]);

  // C-P1-1: NaN & Infinity never produce false positives
  t.false(
    crosses(
      mpFeat([
        [1, 0],
        [NaN, 0],
      ]),
      lineFeat([
        [0, 0],
        [2, 0],
      ])
    ),
    "C-P1-1a: MultiPoint with NaN vs LineString returns false"
  );
  t.false(
    crosses(
      mpFeat([
        [0.5, 0.5],
        [NaN, 0],
      ]),
      unitSq
    ),
    "C-P1-1b: MultiPoint with NaN vs Polygon returns false"
  );
  t.false(
    crosses(
      lineFeat([
        [0.5, 0.5],
        [NaN, 0],
      ]),
      unitSq
    ),
    "C-P1-1c: LineString with NaN vs Polygon returns false"
  );
  t.false(
    crosses(
      lineFeat([
        [0.5, 0.5],
        [Infinity, 0],
      ]),
      unitSq
    ),
    "C-P1-1d: LineString with Infinity vs Polygon returns false"
  );
  t.false(
    crosses(
      lineFeat([
        [0, 0],
        [2, 2],
        [NaN, 0],
      ]),
      lineFeat([
        [0, 2],
        [2, 0],
      ])
    ),
    "C-P1-1e: LineString with NaN vs LineString returns false"
  );

  // C-P1-2: Unclosed rings throw standard Turf error; malformed/null holes handled cleanly
  const unclosedOuter: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
    ],
  };
  t.throws(
    () =>
      crosses(
        lineFeat([
          [-1, 0.5],
          [2, 0.5],
        ]),
        unclosedOuter
      ),
    /First and last coordinates in a ring must be the same/,
    "C-P1-2a: LineString vs unclosed outer ring throws RFC 7946 closure error"
  );
  t.throws(
    () =>
      crosses(
        mpFeat([
          [0.5, 0.5],
          [2, 2],
        ]),
        unclosedOuter
      ),
    /First and last coordinates in a ring must be the same/,
    "C-P1-2b: MultiPoint vs unclosed outer ring throws RFC 7946 closure error"
  );

  const unclosedHole: Polygon = {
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
        [4, 2],
        [4, 4],
      ],
    ],
  };
  t.throws(
    () =>
      crosses(
        lineFeat([
          [-1, 5],
          [11, 5],
        ]),
        unclosedHole
      ),
    /First and last coordinates in a ring must be the same/,
    "C-P1-2c: LineString vs Polygon with unclosed hole throws RFC 7946 closure error"
  );

  const malformedHoles: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      null as unknown as Position[],
      [],
      [
        [2, 2],
        [3, 2],
        [2, 2],
      ],
    ],
  };
  t.true(
    crosses(
      lineFeat([
        [-1, 5],
        [5, 5],
      ]),
      malformedHoles
    ),
    "C-P1-2d: null/empty/3-point degenerate holes do not throw TypeError"
  );
  t.true(
    crosses(
      mpFeat([
        [5, 5],
        [15, 5],
      ]),
      malformedHoles
    ),
    "C-P1-2e: MultiPoint against Polygon with null/degenerate holes succeeds cleanly"
  );

  const antimeridianNullHole: Feature<Polygon> = {
    type: "Feature",
    bbox: [170, -10, -170, 10],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [170, -10],
          [-170, -10],
          [-170, 10],
          [170, 10],
          [170, -10],
        ],
        null as unknown as Position[],
      ],
    },
  };
  t.true(
    crosses(
      lineFeat([
        [165, 0],
        [-175, 0],
      ]),
      antimeridianNullHole
    ),
    "C-P1-2f: antimeridian Polygon with null hole does not throw TypeError"
  );
  t.end();
});

test("turf-boolean-crosses -- C-P2-1 topology, holed polygons, & error contracts", (t) => {
  // Feature(null) returns false
  const nullFeat: Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  t.false(
    crosses(
      nullFeat,
      lineFeat([
        [0, 0],
        [1, 1],
      ])
    ),
    "Feature(null) as feature1 returns false"
  );
  t.false(
    crosses(
      lineFeat([
        [0, 0],
        [1, 1],
      ]),
      nullFeat
    ),
    "Feature(null) as feature2 returns false"
  );

  // Preserved unsupported-type throw contracts
  t.throws(
    () =>
      crosses(
        lineFeat([
          [0, 0],
          [1, 1],
        ]),
        {
          type: "MultiPolygon",
          coordinates: [
            [
              [
                [0, 0],
                [1, 0],
                [1, 1],
                [0, 1],
                [0, 0],
              ],
            ],
          ],
        }
      ),
    /feature2 MultiPolygon geometry not supported/,
    "LineString x MultiPolygon throws expected error"
  );
  t.throws(
    () =>
      crosses(
        { type: "Point", coordinates: [0, 0] },
        lineFeat([
          [0, 0],
          [1, 1],
        ])
      ),
    /feature1 Point geometry not supported/,
    "Point as feature1 throws expected error"
  );

  // Open self-intersecting lasso: degree-3 start vertex [0,0] is boundary
  const lasso = lineFeat([
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
    [0, 0],
    [0, -4],
  ]);
  t.false(
    crosses(
      lasso,
      lineFeat([
        [-1, -1],
        [1, 1],
      ])
    ),
    "open lasso touched only at boundary start vertex [0,0] returns false"
  );
  t.true(
    crosses(
      lasso,
      lineFeat([
        [2, -1],
        [2, 1],
      ])
    ),
    "open lasso crossed at interior edge returns true"
  );

  // Closed ring LineString has empty boundary: seam vertex [0,0] is interior
  const closedRing = lineFeat([
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
    [0, 0],
  ]);
  t.true(
    crosses(
      closedRing,
      lineFeat([
        [-1, -1],
        [1, 1],
      ])
    ),
    "closed ring LineString crossed at seam vertex [0,0] returns true"
  );

  // Tri-axis: holed antimeridian polygon + hole touching outer at vertex + CW winding + self-intersecting line
  const holedFijiCW = polyFeat(
    [
      // CW outer ring [170..-170, -10..10] -> shifted [170..190, -10..10]
      [
        [170, -10],
        [170, 10],
        [-170, 10],
        [-170, -10],
        [170, -10],
      ],
      // Hole touching outer bottom edge at [180, -10]
      [
        [180, -10],
        [-175, -5],
        [-175, 5],
        [175, 5],
        [175, -5],
        [180, -10],
      ],
    ],
    [170, -10, -170, 10]
  );

  // Line purely inside outer shell that crosses through the hole across antimeridian -> true!
  t.true(
    crosses(
      lineFeat([
        [172, 0],
        [-172, 0],
      ]),
      holedFijiCW
    ),
    "tri-axis: line inside outer shell crossing hole across antimeridian returns true"
  );
  // Line passing strictly through hole-touching-outer vertex [180, -10] from hole to outside -> false!
  t.false(
    crosses(
      lineFeat([
        [180, -2],
        [180, -12],
      ]),
      holedFijiCW
    ),
    "tri-axis: line exiting hole straight through hole-outer vertex without entering shell material returns false"
  );
  // Self-intersecting line staying strictly inside shell material (around the hole) -> false!
  t.false(
    crosses(
      lineFeat([
        [172, 8],
        [-172, 8],
        [-172, 6],
        [172, 8],
      ]),
      holedFijiCW
    ),
    "tri-axis: self-intersecting line staying inside CW holed antimeridian shell returns false"
  );
  // MultiPoint: one point in shell material, one point inside hole -> true!
  t.true(
    crosses(
      mpFeat([
        [172, 0],
        [-178, 0],
      ]),
      holedFijiCW
    ),
    "tri-axis: MultiPoint with point in shell material and point inside hole returns true"
  );
  t.end();
});

test("turf-boolean-crosses -- P0-1..4 & P1-1..3 antimeridian & hole-validation regressions", (t) => {
  const fiji = polyFeat(
    [
      [
        [170, -10],
        [-170, -10],
        [-170, 10],
        [170, 10],
        [170, -10],
      ],
    ],
    [170, -10, -170, 10]
  );

  // P0-1: extreme-magnitude lines beyond 2^53 and at 1e308 must terminate fast with exact results
  t.false(
    crosses(
      lineFeat([
        [1e19, -5],
        [1e19, 5],
      ]),
      fiji
    ),
    "P0-1a: [[1e19,-5],[1e19,5]] (1e19 mod 360 === 280) vs Fiji terminates cleanly as false"
  );
  t.true(
    crosses(
      lineFeat([
        [-150, -1e20],
        [3e20, 2e20],
      ]),
      fiji
    ),
    "P0-1b: [[-150,-1e20],[3e20,2e20]] passes exactly through (180,0) mod 360 -> true"
  );
  t.true(
    crosses(
      fiji,
      lineFeat([
        [-150, -1e20],
        [3e20, 2e20],
      ])
    ),
    "P0-1b (reversed): Fiji vs [[-150,-1e20],[3e20,2e20]] -> true"
  );
  t.true(
    crosses(
      lineFeat([
        [-1.5e308, -11],
        [1.5e308, 11],
      ]),
      fiji
    ),
    "P0-1c: [[-1.5e308,-11],[1.5e308,11]] passes through Fiji without ±Infinity corruption -> true"
  );
  t.true(
    crosses(
      fiji,
      lineFeat([
        [-1.5e308, -11],
        [1.5e308, 11],
      ])
    ),
    "P0-1c (reversed): Fiji vs [[-1.5e308,-11],[1.5e308,11]] -> true"
  );

  // P0-2: wide non-symmetric antimeridian polygons (positive-positive & negative-negative)
  const widePos = polyFeat(
    [
      [
        [170, 5],
        [120, 5],
        [120, -10],
        [160, -10],
        [160, 10],
        [170, 10],
        [170, 5],
      ],
    ],
    [170, -10, 160, 10]
  );
  t.true(
    crosses(
      lineFeat([
        [150, 0],
        [-40, 0],
      ]),
      widePos
    ),
    "P0-2a: wide positive-positive AM polygon vs [[150,0],[-40,0]] (no bbox) -> true"
  );
  t.true(
    crosses(
      lineFeat(
        [
          [150, 0],
          [-40, 0],
        ],
        [150, 0, -40, 0]
      ),
      widePos
    ),
    "P0-2b: wide positive-positive AM polygon vs [[150,0],[-40,0]] (with AM bbox) -> true"
  );
  const wideNeg = polyFeat(
    [
      [
        [-160, -10],
        [-120, -10],
        [-120, 5],
        [-170, 5],
        [-170, 10],
        [-160, 10],
        [-160, -10],
      ],
    ],
    [-160, -10, -170, 10]
  );
  t.true(
    crosses(
      lineFeat([
        [-150, 0],
        [40, 0],
      ]),
      wideNeg
    ),
    "P0-2c: wide negative-negative AM polygon vs [[-150,0],[40,0]] -> true"
  );
  t.true(
    crosses(
      wideNeg,
      lineFeat([
        [-150, 0],
        [40, 0],
      ])
    ),
    "P0-2c (reversed): wide negative-negative AM polygon vs [[-150,0],[40,0]] -> true"
  );

  // P0-3: multi-revolution unwrapped lines hitting interior revolutions of Fiji and diamond
  t.true(
    crosses(
      lineFeat([
        [0, -11],
        [7200, 11],
      ]),
      fiji
    ),
    "P0-3a: multi-revolution [[0,-11],[7200,11]] crosses Fiji at revolution k=-10 -> true"
  );
  const diamondFiji = polyFeat(
    [
      [
        [180, -10],
        [-170, 0],
        [180, 10],
        [170, 0],
        [180, -10],
      ],
    ],
    [170, -10, -170, 10]
  );
  t.true(
    crosses(
      lineFeat([
        [0, -11],
        [7200, 11],
      ]),
      diamondFiji
    ),
    "P0-3b: multi-revolution [[0,-11],[7200,11]] crosses diamond Fiji -> true"
  );
  t.true(
    crosses(
      lineFeat([
        [0, -11],
        [1e7, 11],
      ]),
      diamondFiji
    ),
    "P0-3c: >512-revolution [[0,-11],[1e7,11]] crosses diamond Fiji via slab targeting -> true"
  );

  // P0-4: near-360 wide AM polygons must not emit spurious exterior shifted copies
  const wideNearZero = polyFeat(
    [
      [
        [1e-15, -10],
        [0, -10],
        [0, 10],
        [1e-15, 10],
        [1e-15, -10],
      ],
    ],
    [1e-15, -10, 0, 10]
  );
  t.false(
    crosses(
      lineFeat([
        [2e-15, 0],
        [1, 0],
      ]),
      wideNearZero
    ),
    "P0-4a: strictly interior [[2e-15,0],[1,0]] inside [1e-15..360] AM polygon -> false"
  );
  const eps45 = 2 ** -45;
  const wideNear170 = polyFeat(
    [
      [
        [170, -10],
        [170 - eps45, -10],
        [170 - eps45, 10],
        [170, 10],
        [170, -10],
      ],
    ],
    [170, -10, 170 - eps45, 10]
  );
  t.false(
    crosses(
      lineFeat([
        [170 + eps45, 0],
        [175, 0],
      ]),
      wideNear170
    ),
    "P0-4b: strictly interior [[170+2^-45,0],[175,0]] inside [170..530-2^-45] AM polygon -> false"
  );

  // P1-1: non-finite hole endpoints must reject the polygon rather than silently dropping the hole
  const outer10: Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const probeLine = lineFeat([
    [-1, 5],
    [5, 5],
  ]);
  t.false(
    crosses(
      probeLine,
      polyFeat([
        outer10,
        [
          [NaN, 2],
          [2, 2],
          [4, 4],
          [NaN, 2],
        ],
      ])
    ),
    "P1-1a: hole with NaN at index 0 and last rejects polygon -> false"
  );
  t.false(
    crosses(
      probeLine,
      polyFeat([
        outer10,
        [
          [2, 2],
          [4, 2],
          [4, 4],
          [NaN, NaN],
        ],
      ])
    ),
    "P1-1b: hole with NaN at last vertex rejects polygon -> false"
  );
  t.false(
    crosses(
      probeLine,
      polyFeat([
        outer10,
        [
          [Infinity, 2],
          [2, 2],
          [4, 4],
          [Infinity, 2],
        ],
      ])
    ),
    "P1-1c: hole with Infinity at index 0 and last rejects polygon -> false"
  );

  // P1-2: MultiPoint periodic 360k alignment against AM polygons
  t.true(
    crosses(
      mpFeat([
        [-205, 0],
        [-195, 0],
      ]),
      widePos
    ),
    "P1-2a: MultiPoint([[-205,0],[-195,0]]) wraps periodically onto widePos -> true"
  );
  t.true(
    crosses(
      mpFeat([
        [535, 0],
        [0, 0],
      ]),
      fiji
    ),
    "P1-2b: MultiPoint([[535,0],[0,0]]) wraps periodically onto Fiji -> true"
  );
  t.true(
    crosses(
      mpFeat([
        [-545, 0],
        [0, 0],
      ]),
      fiji
    ),
    "P1-2c: MultiPoint([[-545,0],[0,0]]) wraps periodically onto Fiji -> true"
  );

  // P1-3: zero float64 +360 precision loss near x = 0 on antimeridian polygons
  const amZero = polyFeat(
    [
      [
        [170, -10],
        [0, -10],
        [0, 10],
        [170, 10],
        [170, -10],
      ],
    ],
    [170, -10, 0, 10]
  );
  t.true(
    crosses(
      mpFeat([
        [-1e-14, 0],
        [1e-14, 0],
      ]),
      amZero
    ),
    "P1-3a: MultiPoint([[-1e-14,0],[1e-14,0]]) distinguishes ±1e-14 across x=0 boundary -> true"
  );
  t.true(
    crosses(
      lineFeat([
        [-1e-14, 0],
        [1e-14, 0],
      ]),
      amZero
    ),
    "P1-3b: LineString([[-1e-14,0],[1e-14,0]]) crosses x=0 boundary of amZero -> true"
  );
  t.true(
    crosses(
      lineFeat([
        [-1e-14, 0],
        [10, 0],
      ]),
      amZero
    ),
    "P1-3c: LineString([[-1e-14,0],[10,0]]) crosses x=0 boundary of amZero -> true"
  );
  t.false(
    crosses(
      lineFeat([
        [1e-14, 0],
        [10, 0],
      ]),
      amZero
    ),
    "P1-3d control: LineString([[1e-14,0],[10,0]]) lies strictly outside amZero -> false"
  );
  t.false(
    crosses(
      lineFeat([
        [-10, 0],
        [-1e-14, 0],
      ]),
      amZero
    ),
    "P1-3e control: LineString([[-10,0],[-1e-14,0]]) lies strictly inside amZero -> false"
  );

  // Sparse coordinate arrays must return false without throwing TypeError across all 4 geometry pairs
  const sparseLineMid: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [[0, 0], undefined as unknown as GeoJSON.Position, [2, 2]],
  };
  delete sparseLineMid.coordinates[1];
  const sparseLineEmpty: GeoJSON.LineString = {
    type: "LineString",
    coordinates: new Array(2) as GeoJSON.Position[],
  };
  const sparseMpMid: GeoJSON.MultiPoint = {
    type: "MultiPoint",
    coordinates: [[0.5, 0.5], undefined as unknown as GeoJSON.Position, [5, 5]],
  };
  delete sparseMpMid.coordinates[1];
  const sparseMpEmpty: GeoJSON.MultiPoint = {
    type: "MultiPoint",
    coordinates: new Array(2) as GeoJSON.Position[],
  };
  const diagLine: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [0, 2],
      [2, 0],
    ],
  };
  const unitSq: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
        [0, 0],
      ],
    ],
  };
  const sparseOuterPoly: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [new Array(4) as GeoJSON.Position[]],
  };
  const sparseHoleRing: GeoJSON.Position[] = [
    [1, 1],
    undefined as unknown as GeoJSON.Position,
    [3, 3],
    [1, 1],
  ];
  delete sparseHoleRing[1];
  const sparseHolePoly: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [unitSq.coordinates[0], sparseHoleRing],
  };

  t.false(
    crosses(sparseLineMid, diagLine),
    "B-1a: sparse LineString (hole) x LineString -> false"
  );
  t.false(
    crosses(diagLine, sparseLineMid),
    "B-1a sym: LineString x sparse LineString (hole) -> false"
  );
  t.false(
    crosses(sparseLineEmpty, diagLine),
    "B-1b: sparse LineString new Array(2) x LineString -> false"
  );
  t.false(
    crosses(diagLine, sparseLineEmpty),
    "B-1b sym: LineString x sparse LineString new Array(2) -> false"
  );
  t.false(
    crosses(sparseMpMid, diagLine),
    "B-1c: sparse MultiPoint (hole) x LineString -> false"
  );
  t.false(
    crosses(diagLine, sparseMpMid),
    "B-1c sym: LineString x sparse MultiPoint (hole) -> false"
  );
  t.false(
    crosses(sparseMpEmpty, diagLine),
    "B-1d: sparse MultiPoint new Array(2) x LineString -> false"
  );
  t.false(
    crosses(diagLine, sparseMpEmpty),
    "B-1d sym: LineString x sparse MultiPoint new Array(2) -> false"
  );
  t.false(
    crosses(sparseLineMid, unitSq),
    "B-1e: sparse LineString x Polygon -> false"
  );
  t.false(
    crosses(sparseMpMid, unitSq),
    "B-1f: sparse MultiPoint x Polygon -> false"
  );
  t.false(
    crosses(diagLine, sparseOuterPoly),
    "B-1g: LineString x sparse outer Polygon -> false"
  );
  t.false(
    crosses(diagLine, sparseHolePoly),
    "B-1h: LineString x sparse hole Polygon -> false"
  );
  t.end();
});
