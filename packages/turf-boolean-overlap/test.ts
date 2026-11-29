import { glob } from "glob";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import shapely from "boolean-shapely";
import type {
  BBox,
  Feature,
  LineString,
  MultiLineString,
  MultiPoint,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";
import {
  point,
  multiPoint,
  lineString,
  polygon,
  multiLineString,
  multiPolygon,
  feature,
} from "@turf/helpers";
import { booleanOverlap as overlap } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("turf-boolean-overlap", (t) => {
  // True Fixtures
  glob
    .sync(path.join(__dirname, "test", "true", "**", "*.geojson"))
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync(filepath);
      const feature1 = geojson.features[0];
      const feature2 = geojson.features[1];
      const result = overlap(feature1, feature2);

      if (process.env.SHAPELY)
        shapely
          .contains(feature1, feature2)
          .then((result) => t.true(result, "[true] shapely - " + name));
      t.true(result, "[true] " + name);
    });
  // False Fixtures
  glob
    .sync(path.join(__dirname, "test", "false", "**", "*.geojson"))
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync(filepath);
      const feature1 = geojson.features[0];
      const feature2 = geojson.features[1];
      const result = overlap(feature1, feature2);

      if (process.env.SHAPELY)
        shapely
          .contains(feature1, feature2)
          .then((result) => t.false(result, "[false] shapely - " + name));
      t.false(result, "[false] " + name);
    });
  t.end();
});

const pt = point([9, 50]);
const line1 = lineString([
  [7, 50],
  [8, 50],
  [9, 50],
]);
const line2 = lineString([
  [8, 50],
  [9, 50],
  [10, 50],
]);
const poly1 = polygon([
  [
    [8.5, 50],
    [9.5, 50],
    [9.5, 49],
    [8.5, 49],
    [8.5, 50],
  ],
]);
const poly2 = polygon([
  [
    [8, 50],
    [9, 50],
    [9, 49],
    [8, 49],
    [8, 50],
  ],
]);
const poly3 = polygon([
  [
    [10, 50],
    [10.5, 50],
    [10.5, 49],
    [10, 49],
    [10, 50],
  ],
]);
const multiline1 = multiLineString([
  [
    [7, 50],
    [8, 50],
    [9, 50],
  ],
]);
const multipoly1 = multiPolygon([
  [
    [
      [8.5, 50],
      [9.5, 50],
      [9.5, 49],
      [8.5, 49],
      [8.5, 50],
    ],
  ],
]);

test("turf-boolean-overlap -- geometries", (t) => {
  t.true(overlap(line1.geometry, line2.geometry), "[true] LineString geometry");
  t.true(overlap(poly1.geometry, poly2.geometry), "[true] Polygon geometry");
  t.false(overlap(poly1.geometry, poly3.geometry), "[false] Polygon geometry");
  t.end();
});

test("turf-boolean-overlap -- throws", (t) => {
  // t.throws(() => overlap(null, line1), /feature1 is required/, 'missing feature1');
  // t.throws(() => overlap(line1, null), /feature2 is required/, 'missing feature2');
  t.throws(
    () => overlap(poly1, line1),
    /features must be of the same type/,
    "different types"
  );
  t.throws(
    () => overlap(pt, pt),
    /Point geometry not supported/,
    "geometry not supported"
  );

  t.doesNotThrow(
    () => overlap(line1, multiline1),
    "supports line and multiline comparison"
  );
  t.doesNotThrow(
    () => overlap(poly1, multipoly1),
    "supports polygon and multipolygon comparison"
  );

  t.end();
});

function boxRing(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  cw = false
): Position[] {
  const ring: Position[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
    [x0, y0],
  ];
  return cw ? ring.reverse() : ring;
}

test("turf-boolean-overlap -- DE-9IM MultiPoint semantics", (t) => {
  t.false(
    overlap(
      multiPoint([
        [0, 0],
        [1, 1],
        [2, 2],
      ]),
      multiPoint([
        [0, 0],
        [1, 1],
      ])
    ),
    "strict superset does not overlap"
  );
  t.false(
    overlap(
      multiPoint([
        [0, 0],
        [1, 1],
      ]),
      multiPoint([
        [0, 0],
        [1, 1],
        [2, 2],
      ])
    ),
    "strict subset does not overlap"
  );
  t.false(
    overlap(
      multiPoint([
        [0, 0],
        [1, 1],
      ]),
      multiPoint([
        [1, 1],
        [0, 0],
      ])
    ),
    "reordered equal MultiPoints do not overlap"
  );
  t.false(
    overlap(
      multiPoint([
        [0, 0],
        [1, 1],
        [0, 0],
      ]),
      multiPoint([
        [-0, 0],
        [1, 1],
      ])
    ),
    "duplicate and -0 equal MultiPoints do not overlap"
  );
  t.true(
    overlap(
      multiPoint([
        [0, 0],
        [1, 1],
      ]),
      multiPoint([
        [0, 0],
        [1, 1 + 1e-7],
      ])
    ),
    "sub-1e-6 distinct MultiPoints overlap"
  );
  t.false(
    overlap(
      multiPoint([]),
      multiPoint([
        [0, 0],
        [1, 1],
      ])
    ),
    "empty MultiPoint returns false"
  );
  t.false(
    overlap(
      feature(null),
      multiPoint([
        [0, 0],
        [1, 1],
      ])
    ),
    "Feature with null geometry returns false"
  );
  t.end();
});

test("turf-boolean-overlap -- DE-9IM LineString & MultiLineString semantics", (t) => {
  t.false(
    overlap(
      lineString([
        [0, 0],
        [6, 0],
      ]),
      lineString([
        [1, 0],
        [4, 0],
      ])
    ),
    "line containing subline returns false"
  );
  t.false(
    overlap(
      lineString([
        [0, 0],
        [4, 0],
      ]),
      lineString([
        [0, 0],
        [2, 0],
        [4, 0],
      ])
    ),
    "line equal with extra collinear vertex returns false"
  );
  t.true(
    overlap(
      lineString([
        [0, 0],
        [4, 0],
      ]),
      lineString([
        [2, 0],
        [6, 0],
      ])
    ),
    "partial collinear overlap returns true"
  );
  t.false(
    overlap(
      lineString([
        [0, 0],
        [4, 4],
      ]),
      lineString([
        [0, 4],
        [4, 0],
      ])
    ),
    "crossing lines intersect at 0D point only"
  );
  t.false(
    overlap(
      lineString([
        [0, 0],
        [2, 0],
      ]),
      lineString([
        [2, 0],
        [4, 0],
      ])
    ),
    "endpoint-touching lines return false"
  );
  t.true(
    overlap(
      multiLineString([
        [
          [0, 0],
          [4, 0],
        ],
        [
          [0, 5],
          [4, 5],
        ],
      ]),
      lineString([
        [2, 0],
        [6, 0],
      ])
    ),
    "MultiLineString partially overlapping LineString returns true"
  );
  t.false(
    overlap(
      multiLineString([
        [
          [0, 0],
          [4, 0],
        ],
        [
          [0, 5],
          [4, 5],
        ],
      ]),
      lineString([
        [1, 0],
        [3, 0],
      ])
    ),
    "MultiLineString containing LineString returns false"
  );
  t.end();
});

test("turf-boolean-overlap -- O-P0-1 shared-edge MultiPolygon, zero-area rings, invalid holes", (t) => {
  const splitVert = multiPolygon([
    [boxRing(0, 0, 1, 2)],
    [boxRing(1, 0, 2, 2)],
  ]);
  const splitHoriz = multiPolygon([
    [boxRing(0, 0, 2, 1)],
    [boxRing(0, 1, 2, 2)],
  ]);
  const innerSquare = polygon([boxRing(0.5, 0.5, 1.5, 1.5)]);

  t.false(
    overlap(splitVert, innerSquare),
    "adjacent MultiPolygon strictly containing Polygon returns false"
  );
  t.false(
    overlap(innerSquare, splitVert),
    "Polygon strictly contained in adjacent MultiPolygon returns false"
  );
  t.false(
    overlap(splitVert, splitHoriz),
    "identical square partitioned vertically vs horizontally returns false"
  );
  t.false(
    overlap(splitHoriz, splitVert),
    "identical square partitioned horizontally vs vertically returns false"
  );

  const unitSq = polygon([boxRing(0, 0, 1, 1)]);
  const collinearPoly = polygon([
    [
      [0, 0],
      [2, 0],
      [4, 0],
      [0, 0],
    ],
  ]);
  const slantedCollinear = polygon([
    [
      [0, 0],
      [1, 1],
      [2, 2],
      [0, 0],
    ],
  ]);
  const threePtRing: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [0, 0],
      ],
    ],
  };
  t.false(overlap(collinearPoly, unitSq), "zero-area horizontal ring -> false");
  t.false(overlap(slantedCollinear, unitSq), "zero-area slanted ring -> false");
  t.false(overlap(threePtRing, unitSq), "3-point closed ring -> false");

  const oversizedHolePoly = polygon([
    boxRing(0, 0, 4, 4),
    boxRing(-1, -1, 5, 5, true),
  ]);
  const shiftSq = polygon([boxRing(2, 2, 6, 6)]);
  t.false(
    overlap(oversizedHolePoly, shiftSq),
    "hole larger than outer ring -> false"
  );
  t.false(
    overlap(shiftSq, oversizedHolePoly),
    "hole larger than outer ring (reversed) -> false"
  );

  const exteriorHolePoly = polygon([
    boxRing(0, 0, 1, 1),
    boxRing(5, 0, 6, 1, true),
  ]);
  const farSq = polygon([boxRing(4, 0, 7, 1)]);
  t.false(overlap(exteriorHolePoly, farSq), "hole outside outer ring -> false");
  t.false(
    overlap(farSq, exteriorHolePoly),
    "hole outside outer ring (reversed) -> false"
  );

  const holed = polygon([boxRing(0, 0, 10, 10), boxRing(3, 3, 7, 7, true)]);
  t.true(
    overlap(holed, polygon([boxRing(2, 2, 8, 8)])),
    "holed polygon vs solid covering hole and rim -> true"
  );
  t.false(
    overlap(holed, polygon([boxRing(3, 4, 5, 6)])),
    "polygon inside hole touching hole edge -> false"
  );
  t.end();
});

test("turf-boolean-overlap -- O-P0-2/3/4/5 exact precision & extreme scale", (t) => {
  // O-P0-2: 1-ULP thin overlap
  const eps = 2 ** -52;
  const ulpA = polygon([
    [
      [1, 1],
      [2, 1],
      [2, 2],
      [1.5, 2],
      [1.5, 1 + eps],
      [1, 1 + eps],
      [1, 1],
    ],
  ]);
  const ulpB = polygon([
    [
      [0.5, 1],
      [1.5, 1],
      [1.5, 1 + eps],
      [1, 1 + eps],
      [1, 2],
      [0.5, 2],
      [0.5, 1],
    ],
  ]);
  t.true(overlap(ulpA, ulpB), "O-P0-2 1-ULP thin overlap returns true");
  t.true(overlap(ulpB, ulpA), "O-P0-2 1-ULP thin overlap (reversed) -> true");

  // O-P0-3: Slanted 1/3 float64 midpoint false positive
  const y1 = 1 / 3;
  const y1Hi = 0.33333333333333337;
  const slantA = polygon([
    [
      [1, y1],
      [0, 0],
      [0, 1],
      [3, 1],
      [1, y1Hi],
      [1, y1],
    ],
  ]);
  const slantB = polygon([
    [
      [1, y1],
      [3, 1],
      [3, 0],
      [1, 0],
      [1, y1],
    ],
  ]);
  t.false(overlap(slantA, slantB), "O-P0-3 slanted 1/3 returns false");
  t.false(overlap(slantB, slantA), "O-P0-3 slanted 1/3 (reversed) -> false");

  // O-P0-4: 1e16 +-shaped polygons with unit-square overlap
  const crossH = polygon([
    [
      [-1e16, 0],
      [1e16, 0],
      [1e16, 1],
      [-1e16, 1],
      [-1e16, 0],
    ],
  ]);
  const crossV = polygon([
    [
      [0, -1e16],
      [1, -1e16],
      [1, 1e16],
      [0, 1e16],
      [0, -1e16],
    ],
  ]);
  t.true(overlap(crossH, crossV), "O-P0-4 1e16 +-shaped overlap -> true");
  t.true(
    overlap(crossV, crossH),
    "O-P0-4 1e16 +-shaped overlap (reversed) -> true"
  );

  // O-P0-5: Extreme-scale 1e-170 underflow and 1e160 overflow
  t.false(
    overlap(
      lineString([
        [0, 0],
        [2e-170, 2e-170],
      ]),
      lineString([
        [-1e-170, 2e-170],
        [1e-170, 0],
      ])
    ),
    "O-P0-5 1e-170 crossing lines return false"
  );
  t.false(
    overlap(
      lineString([
        [0, 0],
        [2e160, 2e160],
      ]),
      lineString([
        [1e160, 1e160 + 1e158],
        [3e160, 3e160 + 2e158],
      ])
    ),
    "O-P0-5 1e160 skewed lines return false"
  );
  t.true(
    overlap(
      lineString([
        [0, 0],
        [2e-165, 2e-165],
      ]),
      lineString([
        [1e-165, 1e-165],
        [3e-165, 3e-165],
      ])
    ),
    "O-P0-5 1e-165 collinear line overlap -> true"
  );
  t.true(
    overlap(
      lineString([
        [0, 0],
        [2e160, 2e160],
      ]),
      lineString([
        [1e160, 1e160],
        [3e160, 3e160],
      ])
    ),
    "O-P0-5 1e160 collinear line overlap -> true"
  );
  t.true(
    overlap(
      polygon([boxRing(0, 0, 2e-165, 2e-165)]),
      polygon([boxRing(1e-165, 1e-165, 3e-165, 3e-165)])
    ),
    "O-P0-5 1e-165 polygon overlap -> true"
  );
  t.true(
    overlap(
      polygon([boxRing(0, 0, 2e160, 2e160)]),
      polygon([boxRing(1e160, 1e160, 3e160, 3e160)])
    ),
    "O-P0-5 1e160 polygon overlap -> true"
  );
  t.false(
    overlap(
      polygon([boxRing(0, 0, 1e-170, 1e-170)]),
      polygon([boxRing(1e-170, 0, 2e-170, 1e-170)])
    ),
    "O-P0-5 1e-170 touching polygons -> false"
  );
  t.end();
});

test("turf-boolean-overlap -- O-P0-6 RFC 7946 §5.2 antimeridian alignment", (t) => {
  const fiji: Feature<Polygon> = {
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
      ],
    },
  };
  const atlantic = polygon([boxRing(-10, -5, 10, 15)]);
  const fijiOverlap: Feature<Polygon> = {
    type: "Feature",
    bbox: [175, -5, -165, 5],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [175, -5],
          [-165, -5],
          [-165, 5],
          [175, 5],
          [175, -5],
        ],
      ],
    },
  };
  const unwrappedOverlap = polygon([boxRing(175, -5, 195, 5)]);
  const unwrappedNorthOverlap = polygon([boxRing(175, -5, 185, 15)]);
  const unwrappedContained = polygon([boxRing(175, -5, 185, 5)]);
  const eastHalfOverlap = polygon([boxRing(165, -5, 180, 5)]);
  const eastHalfNorthOverlap = polygon([boxRing(175, -5, 180, 15)]);
  const eastHalfContained = polygon([boxRing(175, -5, 180, 5)]);
  const westHalfOverlap = polygon([boxRing(-175, -5, -165, 5)]);
  const globalBand = polygon([boxRing(-180, -10, 180, 10)]);

  t.false(overlap(fiji, atlantic), "Fiji vs Atlantic -> false");
  t.false(overlap(atlantic, fiji), "Atlantic vs Fiji -> false");
  t.true(overlap(fiji, fijiOverlap), "Fiji vs antimeridian overlap -> true");
  t.true(overlap(fijiOverlap, fiji), "Fiji vs antimeridian (reversed) -> true");
  t.true(
    overlap(fiji, unwrappedOverlap),
    "Fiji vs unwrapped [175..195] -> true"
  );
  t.true(
    overlap(unwrappedOverlap, fiji),
    "unwrapped [175..195] vs Fiji -> true"
  );
  t.true(
    overlap(fiji, unwrappedNorthOverlap),
    "Fiji vs unwrapped [175..185]x[-5..15] -> true"
  );
  t.false(
    overlap(fiji, unwrappedContained),
    "Fiji strictly contains unwrapped [175..185]x[-5..5] -> false"
  );
  t.true(overlap(fiji, eastHalfOverlap), "Fiji vs east [165..180] -> true");
  t.true(
    overlap(fiji, eastHalfNorthOverlap),
    "Fiji vs east [175..180]x[-5..15] -> true"
  );
  t.false(
    overlap(fiji, eastHalfContained),
    "Fiji strictly contains east [175..180]x[-5..5] -> false"
  );
  t.true(overlap(fiji, westHalfOverlap), "Fiji vs west [-175..-165] -> true");
  t.true(overlap(westHalfOverlap, fiji), "west [-175..-165] vs Fiji -> true");
  t.false(
    overlap(fiji, globalBand),
    "global band [-180..180] contains Fiji -> false"
  );

  // Antimeridian LineString / MultiLineString
  const amLine1 = {
    type: "Feature" as const,
    bbox: [170, 0, -170, 0] as [number, number, number, number],
    properties: {},
    geometry: lineString([
      [170, 0],
      [-170, 0],
    ]).geometry,
  };
  const amLine2 = {
    type: "Feature" as const,
    bbox: [175, 0, -165, 0] as [number, number, number, number],
    properties: {},
    geometry: lineString([
      [175, 0],
      [-165, 0],
    ]).geometry,
  };
  t.false(
    overlap(
      amLine1,
      lineString([
        [-10, 0],
        [10, 0],
      ])
    ),
    "antimeridian line vs Atlantic line -> false"
  );
  t.true(overlap(amLine1, amLine2), "antimeridian lines overlapping -> true");
  t.true(
    overlap(
      amLine1,
      lineString([
        [-175, 0],
        [-165, 0],
      ])
    ),
    "antimeridian line vs west-hemisphere overlapping line -> true"
  );
  t.false(
    overlap(
      amLine1,
      lineString([
        [175, 0],
        [185, 0],
      ])
    ),
    "antimeridian line containing unwrapped subline -> false"
  );

  // Antimeridian MultiPoint
  const amMp = {
    type: "Feature" as const,
    bbox: [170, -10, -170, 10] as [number, number, number, number],
    properties: {},
    geometry: multiPoint([
      [175, 0],
      [-175, 0],
    ]).geometry,
  };
  t.false(
    overlap(
      amMp,
      multiPoint([
        [175, 0],
        [185, 0],
      ])
    ),
    "antimeridian MultiPoint equal to unwrapped MultiPoint -> false"
  );
  t.true(
    overlap(
      amMp,
      multiPoint([
        [-175, 0],
        [178, 0],
      ])
    ),
    "antimeridian MultiPoint partially overlapping normal MultiPoint -> true"
  );
  t.false(
    overlap(
      amMp,
      multiPoint([
        [0, 0],
        [10, 0],
      ])
    ),
    "antimeridian MultiPoint disjoint from Atlantic MultiPoint -> false"
  );
  t.end();
});

test("turf-boolean-overlap -- O-P1-1 non-finite coordinates & self-intersecting rings", (t) => {
  const nanPoly: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [2, 0],
        [2, 2],
        [NaN, NaN],
        [0, 2],
        [0, 0],
      ],
    ],
  };
  const infPoly: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [2, 0],
        [2, 2],
        [Infinity, 0],
        [0, 2],
        [0, 0],
      ],
    ],
  };
  const sq13 = polygon([boxRing(1, 1, 3, 3)]);
  t.false(overlap(nanPoly, sq13), "O-P1-1 NaN vertex in polygon ring -> false");
  t.false(
    overlap(infPoly, sq13),
    "O-P1-1 Infinity vertex in polygon ring -> false"
  );
  t.false(
    overlap(
      lineString([
        [0, 0],
        [2, 0],
        [NaN, 0],
      ]),
      lineString([
        [1, 0],
        [3, 0],
      ])
    ),
    "O-P1-1 NaN vertex in LineString -> false"
  );

  // Self-intersecting bowtie + holed polygon
  const bowtie = polygon([
    [
      [0, 0],
      [4, 4],
      [4, 0],
      [0, 4],
      [0, 0],
    ],
  ]);
  const lobeOnly = polygon([
    [
      [0, 0],
      [2, 2],
      [0, 4],
      [0, 0],
    ],
  ]);
  const crossBowtie = polygon([boxRing(1, 1, 3, 3)]);
  t.false(
    overlap(bowtie, lobeOnly),
    "bowtie strictly contains single lobe -> false"
  );
  t.true(
    overlap(bowtie, crossBowtie),
    "bowtie partially overlaps central box -> true"
  );
  t.end();
});

test("turf-boolean-overlap -- cylindrical dual-AM, -360 wrap, MultiPoint precision, ring validation", (t) => {
  const amFeat = <
    G extends
      Polygon | MultiPolygon | LineString | MultiLineString | MultiPoint,
  >(
    geometry: G,
    bbox: BBox
  ): Feature<G> => ({
    type: "Feature",
    bbox,
    properties: {},
    geometry,
  });

  // P0-1 Polygon FN: both features carry valid antimeridian bboxes with distinct splitLon
  const amPolyEast = amFeat(
    polygon([
      [
        [180, 0],
        [10, 0],
        [10, 10],
        [180, 10],
        [180, 0],
      ],
    ]).geometry,
    [180, 0, 10, 10]
  );
  const amPolyWest = amFeat(
    polygon([
      [
        [-10, 5],
        [-180, 5],
        [-180, 15],
        [-10, 15],
        [-10, 5],
      ],
    ]).geometry,
    [-10, 5, -180, 15]
  );
  t.true(
    overlap(amPolyEast, amPolyWest),
    "P0-1 dual-AM polygons overlapping near 0 deg -> true"
  );
  t.true(
    overlap(amPolyWest, amPolyEast),
    "P0-1 dual-AM polygons overlapping near 0 deg (reversed) -> true"
  );

  // P0-1 Polygon FP: dual-AM MultiPolygon strictly inside dual-AM Polygon
  const amMpInner = amFeat(
    multiPolygon([[boxRing(170, 0, 180, 10)], [boxRing(0, 0, 10, 10)]])
      .geometry,
    [170, 0, 10, 10]
  );
  const amPolyOuter = amFeat(
    polygon([
      [
        [-10, 0],
        [-20, 0],
        [-20, 10],
        [-10, 10],
        [-10, 0],
      ],
    ]).geometry,
    [-10, 0, -20, 10]
  );
  t.false(
    overlap(amMpInner, amPolyOuter),
    "P0-1 dual-AM MultiPolygon strictly inside dual-AM Polygon -> false"
  );
  t.false(
    overlap(amPolyOuter, amMpInner),
    "P0-1 dual-AM MultiPolygon strictly inside dual-AM Polygon (reversed) -> false"
  );

  // P0-1 LineString FN & MultiLineString FP
  const amLineA = amFeat(
    lineString([
      [170, 10],
      [170, 0],
      [10, 0],
    ]).geometry,
    [170, 0, 10, 10]
  );
  const amLineB = amFeat(
    lineString([
      [0, 0],
      [-170, 0],
      [-170, 20],
    ]).geometry,
    [0, 0, -170, 20]
  );
  t.true(
    overlap(amLineA, amLineB),
    "P0-1 dual-AM LineStrings partially overlapping -> true"
  );
  t.true(
    overlap(amLineB, amLineA),
    "P0-1 dual-AM LineStrings partially overlapping (reversed) -> true"
  );

  const amMlsInner = amFeat(
    multiLineString([
      [
        [170, 0],
        [180, 0],
      ],
      [
        [0, 0],
        [10, 0],
      ],
    ]).geometry,
    [170, 0, 10, 0]
  );
  const amLineOuter = amFeat(
    lineString([
      [-10, 0],
      [-20, 0],
    ]).geometry,
    [-10, 0, -20, 0]
  );
  t.false(
    overlap(amMlsInner, amLineOuter),
    "P0-1 dual-AM MultiLineString inside dual-AM LineString -> false"
  );
  t.false(
    overlap(amLineOuter, amMlsInner),
    "P0-1 dual-AM MultiLineString inside dual-AM LineString (reversed) -> false"
  );

  // P0-1 MultiPoint dual-AM FN & FP
  const amMp1 = amFeat(
    multiPoint([
      [0, 0],
      [5, 0],
    ]).geometry,
    [180, 0, 10, 10]
  );
  const amMp2 = amFeat(
    multiPoint([
      [0, 0],
      [-5, 0],
    ]).geometry,
    [-10, 0, -180, 10]
  );
  t.true(
    overlap(amMp1, amMp2),
    "P0-1 dual-AM MultiPoints sharing [0,0] -> true"
  );
  t.true(
    overlap(amMp2, amMp1),
    "P0-1 dual-AM MultiPoints sharing [0,0] (reversed) -> true"
  );

  const amMpSub = amFeat(
    multiPoint([
      [-180, 0],
      [0, 0],
    ]).geometry,
    [170, 0, 10, 10]
  );
  const amMpSup = amFeat(
    multiPoint([
      [180, 0],
      [0, 0],
      [5, 0],
    ]).geometry,
    [-10, 0, -20, 10]
  );
  t.false(
    overlap(amMpSub, amMpSup),
    "P0-1 dual-AM MultiPoint subset across +-180 -> false"
  );
  t.false(
    overlap(amMpSup, amMpSub),
    "P0-1 dual-AM MultiPoint subset across +-180 (reversed) -> false"
  );

  // P1-1 MultiPoint precision preservation near 0 deg (1e-17 vs 2e-17 FN & FP)
  const amMpTinyA = amFeat(
    multiPoint([
      [175, 0],
      [1e-17, 0],
    ]).geometry,
    [170, -10, 10, 10]
  );
  const normMpTinyB = multiPoint([
    [175, 0],
    [2e-17, 0],
  ]);
  const normMpTinyDisjoint = multiPoint([
    [2e-17, 0],
    [20, 0],
  ]);
  t.true(
    overlap(amMpTinyA, normMpTinyB),
    "P1-1 MultiPoint 1e-17 vs 2e-17 distinct near 0 deg (FN fix) -> true"
  );
  t.true(
    overlap(normMpTinyB, amMpTinyA),
    "P1-1 MultiPoint 1e-17 vs 2e-17 distinct near 0 deg (reversed) -> true"
  );
  t.false(
    overlap(amMpTinyA, normMpTinyDisjoint),
    "P1-1 MultiPoint 1e-17 vs 2e-17 disjoint near 0 deg (FP fix) -> false"
  );
  t.false(
    overlap(normMpTinyDisjoint, amMpTinyA),
    "P1-1 MultiPoint 1e-17 vs 2e-17 disjoint near 0 deg (reversed) -> false"
  );
  t.false(
    overlap(
      amFeat(
        multiPoint([
          [-180, 0],
          [175, 0],
        ]).geometry,
        [170, -10, -170, 10]
      ),
      multiPoint([
        [-540, 0],
        [535, 0],
      ])
    ),
    "P1-1 MultiPoint -540 wraps to +180 matching -180 -> false"
  );

  // P1-2: -360 wrap for x > 180 and exterior-hole bounding in antimeridian mode
  const amWideNeg = amFeat(
    polygon([
      [
        [-100, -10],
        [-180, -10],
        [-180, 10],
        [-100, 10],
        [-100, -10],
      ],
    ]).geometry,
    [-100, -10, -180, 10]
  );
  const unwrappedGt180 = polygon([boxRing(180, -19, 280, -6)]);
  t.true(
    overlap(amWideNeg, unwrappedGt180),
    "P1-2 -360 wrap for normal polygon [180..280] -> true"
  );
  t.true(
    overlap(unwrappedGt180, amWideNeg),
    "P1-2 -360 wrap for normal polygon [180..280] (reversed) -> true"
  );

  const amLineWideNeg = amFeat(
    lineString([
      [-100, 0],
      [-180, 0],
    ]).geometry,
    [-100, 0, -180, 0]
  );
  const unwrappedLineGt180 = lineString([
    [180, 0],
    [280, 0],
  ]);
  t.true(
    overlap(amLineWideNeg, unwrappedLineGt180),
    "P1-2 -360 wrap for normal LineString [180..280] -> true"
  );
  t.true(
    overlap(unwrappedLineGt180, amLineWideNeg),
    "P1-2 -360 wrap for normal LineString [180..280] (reversed) -> true"
  );

  const fijiRect = amFeat(
    polygon([
      [
        [170, -10],
        [-170, -10],
        [-170, 10],
        [170, 10],
        [170, -10],
      ],
    ]).geometry,
    [170, -10, -170, 10]
  );
  const westWithExteriorHole = polygon([
    boxRing(-178, -5, -172, 5),
    boxRing(10, -5, 20, 5, true),
  ]);
  t.false(
    overlap(fijiRect, westWithExteriorHole),
    "P1-2 exterior hole does not cause false AM tiling copy -> false"
  );
  t.false(
    overlap(westWithExteriorHole, fijiRect),
    "P1-2 exterior hole does not cause false AM tiling copy (reversed) -> false"
  );
  t.false(
    overlap(
      fijiRect,
      polygon([boxRing(-180, -10, 180, 10), boxRing(-170, -10, 170, 10, true)])
    ),
    "global band with hole matching Fiji cylindrically -> false"
  );

  // P0-2: Unclosed ring/hole throws symmetrically; NaN/Infinity hole rejects polygon member
  const unclosedHolePoly: Polygon = {
    type: "Polygon",
    coordinates: [
      boxRing(0, 0, 10, 10),
      [
        [2, 2],
        [8, 2],
        [8, 8],
        [2, 8],
      ],
    ],
  };
  const unclosedOuterPoly: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [4, 0],
        [4, 4],
      ],
    ],
  };
  const disjointBox = polygon([boxRing(50, 50, 60, 60)]);
  const emptyMp = multiPolygon([]);
  t.throws(
    () => overlap(unclosedHolePoly, disjointBox),
    /First and last coordinates in a ring must be the same/,
    "P0-2 unclosed hole throws even when disjoint"
  );
  t.throws(
    () => overlap(disjointBox, unclosedHolePoly),
    /First and last coordinates in a ring must be the same/,
    "P0-2 unclosed hole throws symmetrically when second arg"
  );
  t.throws(
    () => overlap(emptyMp, unclosedHolePoly),
    /First and last coordinates in a ring must be the same/,
    "P0-2 unclosed hole throws even against empty MultiPolygon"
  );
  t.throws(
    () => overlap(unclosedOuterPoly, disjointBox),
    /First and last coordinates in a ring must be the same/,
    "P0-2 3-vertex unclosed outer ring throws"
  );

  const nanHolePoly: Polygon = {
    type: "Polygon",
    coordinates: [
      boxRing(0, 0, 10, 10),
      [
        [NaN, 2],
        [8, 2],
        [8, 8],
        [2, 8],
        [NaN, 2],
      ],
    ],
  };
  const infHolePoly: Polygon = {
    type: "Polygon",
    coordinates: [
      boxRing(0, 0, 10, 10),
      [
        [2, 2],
        [Infinity, 2],
        [8, 8],
        [2, 2],
      ],
    ],
  };
  const overlapBox = polygon([boxRing(5, 5, 15, 15)]);
  t.false(
    overlap(nanHolePoly, overlapBox),
    "P0-2 NaN hole rejects entire polygon member without throwing -> false"
  );
  t.false(
    overlap(overlapBox, nanHolePoly),
    "P0-2 NaN hole rejects entire polygon member (reversed) -> false"
  );
  t.false(
    overlap(infHolePoly, overlapBox),
    "P0-2 Infinity hole rejects entire polygon member -> false"
  );

  const zeroAreaHolePoly: Polygon = {
    type: "Polygon",
    coordinates: [
      boxRing(0, 0, 10, 10),
      [
        [2, 2],
        [4, 2],
        [2, 2],
      ],
    ],
  };
  t.true(
    overlap(zeroAreaHolePoly, overlapBox),
    "P0-2 3-vertex closed zero-area hole skipped, valid outer overlaps -> true"
  );

  // P2-1: 200-gon nested & overlapping check
  const makeNGon = (
    n: number,
    cx: number,
    cy: number,
    r: number,
    phase = 0
  ) => {
    const ring: Position[] = [];
    for (let i = 0; i < n; i++) {
      const a = phase + (2 * Math.PI * i) / n;
      ring.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    ring.push(ring[0]);
    return polygon([ring]);
  };
  const g200Outer = makeNGon(200, 0, 0, 10, 0);
  const g200Inner = makeNGon(200, 0, 0, 5, 0.01);
  const g200Shift = makeNGon(200, 6, 0, 10, 0.02);
  t.false(
    overlap(g200Outer, g200Inner),
    "P2-1 200-gon strictly nested -> false"
  );
  t.false(
    overlap(g200Inner, g200Outer),
    "P2-1 200-gon strictly nested (reversed) -> false"
  );
  t.true(overlap(g200Outer, g200Shift), "P2-1 200-gon overlapping -> true");

  t.end();
});

test("turf-boolean-overlap -- Round-2 AM safe-integer tiling, k=0 span truncation, NaN MultiLineString", (t) => {
  const amFeat = <
    G extends Polygon | MultiPolygon | LineString | MultiLineString,
  >(
    geometry: G,
    bbox: BBox
  ): Feature<G> => ({
    type: "Feature",
    bbox,
    properties: {},
    geometry,
  });

  const fiji = amFeat(
    polygon([
      [
        [170, -10],
        [-170, -10],
        [-170, 10],
        [170, 10],
        [170, -10],
      ],
    ]).geometry,
    [170, -10, -170, 10]
  );

  const amHoriz = amFeat(
    lineString([
      [170, 0],
      [-170, 0],
    ]).geometry,
    [170, 0, -170, 0]
  );

  // [P0] Extreme x coordinates must not stall computeTileKRange (both orders)
  const extremeXs = [1e19, -1e19, 4e18, 3.25e18, 1e308];
  for (const x of extremeXs) {
    const xFar = x * 1.1;
    const farPoly: Polygon = {
      type: "Polygon",
      coordinates: [
        [
          [x, 0],
          [xFar, 0],
          [xFar, 5],
          [x, 5],
          [x, 0],
        ],
      ],
    };
    const spanPoly: Polygon = {
      type: "Polygon",
      coordinates: [
        [
          [180, 0],
          [x, 0],
          [x, 5],
          [180, 5],
          [180, 0],
        ],
      ],
    };
    t.false(overlap(fiji, farPoly), `P0 extreme poly x=${x} disjoint -> false`);
    t.false(
      overlap(farPoly, fiji),
      `P0 extreme poly x=${x} disjoint (reversed) -> false`
    );
    t.true(
      overlap(fiji, spanPoly),
      `P0 extreme spanning poly [180..${x}] overlaps Fiji -> true`
    );
    t.true(
      overlap(spanPoly, fiji),
      `P0 extreme spanning poly [180..${x}] overlaps Fiji (reversed) -> true`
    );

    const farLine = lineString([
      [x, 0],
      [x, 5],
    ]);
    const spanLine = lineString([
      [180, 0],
      [x, 0],
    ]);
    t.false(
      overlap(amHoriz, farLine),
      `P0 extreme vertical line x=${x} -> false`
    );
    t.false(
      overlap(farLine, amHoriz),
      `P0 extreme vertical line x=${x} (reversed) -> false`
    );
    t.false(
      overlap(amHoriz, spanLine),
      `P0 extreme spanning line [180..${x}] wraps cylinder containing AM line -> false`
    );
    t.false(
      overlap(spanLine, amHoriz),
      `P0 extreme spanning line [180..${x}] wraps cylinder (reversed) -> false`
    );
  }

  // [P1] 2A: Fiji vs wide L-shaped Polygon [180..10000]
  const wideL2A = polygon([
    [
      [180, 0],
      [185, 0],
      [185, 20],
      [10000, 20],
      [10000, 25],
      [180, 25],
      [180, 0],
    ],
  ]);
  t.true(
    overlap(fiji, wideL2A),
    "P1 2A Fiji vs wide L-polygon [180..10000] -> true"
  );
  t.true(
    overlap(wideL2A, fiji),
    "P1 2A Fiji vs wide L-polygon [180..10000] (reversed) -> true"
  );

  // [P1] 2B: AM diagonal LineString vs collinear wide [180..10180] LineString
  const amDiag2B = amFeat(
    lineString([
      [170, -10],
      [-170, 10],
    ]).geometry,
    [170, -10, -170, 10]
  );
  const longDiag2B = lineString([
    [180, 0],
    [10180, 10000],
  ]);
  t.true(
    overlap(amDiag2B, longDiag2B),
    "P1 2B AM diagonal vs wide [180..10180] diagonal -> true"
  );
  t.true(
    overlap(longDiag2B, amDiag2B),
    "P1 2B AM diagonal vs wide [180..10180] diagonal (reversed) -> true"
  );

  // [P1] 2E: AM MultiPolygon strictly contained inside wide L-shaped Polygon [180..10000]
  const amMp2EUnwrapped = amFeat(
    multiPolygon([
      [
        [
          [181, 1],
          [-171, 1],
          [-171, 9],
          [181, 9],
          [181, 1],
        ],
      ],
      [
        [
          [181, 21],
          [-171, 21],
          [-171, 29],
          [181, 29],
          [181, 21],
        ],
      ],
    ]).geometry,
    [179, 1, -171, 29]
  );
  const amMp2EWrapped = amFeat(
    multiPolygon([
      [
        [
          [-179, 1],
          [-171, 1],
          [-171, 9],
          [-179, 9],
          [-179, 1],
        ],
      ],
      [
        [
          [-179, 21],
          [-171, 21],
          [-171, 29],
          [-179, 29],
          [-179, 21],
        ],
      ],
    ]).geometry,
    [170, 1, -171, 29]
  );
  const wideL2E = polygon([
    [
      [180, 0],
      [190, 0],
      [190, 20],
      [10000, 20],
      [10000, 30],
      [180, 30],
      [180, 0],
    ],
  ]);
  t.false(
    overlap(amMp2EUnwrapped, wideL2E),
    "P1 2E AM MultiPolygon contained in wide L-polygon [180..10000] -> false"
  );
  t.false(
    overlap(wideL2E, amMp2EUnwrapped),
    "P1 2E AM MultiPolygon contained in wide L-polygon [180..10000] (reversed) -> false"
  );
  t.false(
    overlap(amMp2EWrapped, wideL2E),
    "P1 2E AM MultiPolygon ([-179..-171]) contained in wide L-polygon -> false"
  );
  t.false(
    overlap(wideL2E, amMp2EWrapped),
    "P1 2E AM MultiPolygon ([-179..-171]) contained in wide L-polygon (reversed) -> false"
  );

  // Vertical segment right on amWindow lower bound (x === wLo)
  const amVert = amFeat(
    multiLineString([
      [
        [170, 0],
        [170, 10],
      ],
      [
        [170, 0],
        [-170, 0],
      ],
    ]).geometry,
    [170, 0, -170, 10]
  );
  const vertOnWLo = lineString([
    [170, 5],
    [170, 15],
  ]);
  t.true(
    overlap(amVert, vertOnWLo),
    "P1 vertical segment at x === wLo overlaps -> true"
  );
  t.true(
    overlap(vertOnWLo, amVert),
    "P1 vertical segment at x === wLo overlaps (reversed) -> true"
  );

  // [P2] NaN/Infinity member in AM MultiLineString must not discard valid AM bbox
  const amMlsWithNan = amFeat(
    multiLineString([
      [
        [170, 0],
        [-170, 0],
      ],
      [
        [NaN, 0],
        [0, 0],
      ],
    ]).geometry,
    [170, 0, -170, 0]
  );
  const atlanticL = lineString([
    [-10, 0],
    [10, 0],
    [10, 5],
  ]);
  const fijiLineOverlap = lineString([
    [175, 0],
    [195, 0],
  ]);
  t.false(
    overlap(amMlsWithNan, atlanticL),
    "P2 AM MultiLineString with NaN member vs Atlantic L-line -> false"
  );
  t.false(
    overlap(atlanticL, amMlsWithNan),
    "P2 AM MultiLineString with NaN member vs Atlantic L-line (reversed) -> false"
  );
  t.true(
    overlap(amMlsWithNan, fijiLineOverlap),
    "P2 AM MultiLineString with NaN member vs Fiji overlap -> true"
  );
  t.true(
    overlap(fijiLineOverlap, amMlsWithNan),
    "P2 AM MultiLineString with NaN member vs Fiji overlap (reversed) -> true"
  );

  const amMlsWithInf = amFeat(
    multiLineString([
      [
        [170, 0],
        [-170, 0],
      ],
      [
        [Infinity, 0],
        [0, 0],
      ],
    ]).geometry,
    [170, 0, -170, 0]
  );
  t.false(
    overlap(amMlsWithInf, atlanticL),
    "P2 AM MultiLineString with Infinity member vs Atlantic L-line -> false"
  );
  t.true(
    overlap(amMlsWithInf, fijiLineOverlap),
    "P2 AM MultiLineString with Infinity member vs Fiji overlap -> true"
  );

  t.end();
});
