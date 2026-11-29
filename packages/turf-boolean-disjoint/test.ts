import { glob } from "glob";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import shapely from "boolean-shapely";
import { booleanDisjoint as disjoint } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("turf-boolean-disjoint", (t) => {
  // True Fixtures
  const trueFiles = glob.sync(
    path.join(__dirname, "test", "true", "**", "*.geojson"),
    { windowsPathsNoEscape: true }
  );
  t.ok(trueFiles.length > 0, "true fixtures discovered");
  trueFiles.forEach((filepath) => {
    const name = path.parse(filepath).name;
    const geojson: GeoJSON.FeatureCollection = loadJsonFileSync(filepath);
    const feature1 = geojson.features[0];
    const feature2 = geojson.features[1];
    const result = disjoint(feature1, feature2);

    if (process.env.SHAPELY)
      shapely
        .disjoint(feature1, feature2)
        .then((res) => t.true(res, "[true] shapely - " + name));
    t.true(result, "[true] " + name);
  });
  // False Fixtures
  const falseFiles = glob.sync(
    path.join(__dirname, "test", "false", "**", "*.geojson"),
    { windowsPathsNoEscape: true }
  );
  t.ok(falseFiles.length > 0, "false fixtures discovered");
  falseFiles.forEach((filepath) => {
    const name = path.parse(filepath).name;
    const geojson: GeoJSON.FeatureCollection = loadJsonFileSync(filepath);
    const feature1 = geojson.features[0];
    const feature2 = geojson.features[1];
    const result = disjoint(feature1, feature2);

    if (process.env.SHAPELY)
      shapely
        .disjoint(feature1, feature2)
        .then((res) => t.false(res, "[false] shapely - " + name));
    t.false(result, "[false] " + name);
  });
  t.end();
});

test("turf-boolean-disjoin with ignoreSelfIntersections option", (t) => {
  const selfIntersectingLineString: GeoJSON.Feature<GeoJSON.LineString> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: [
        [1, 1],
        [2, 2],
        [1, 2],
        [2, 1],
      ],
    },
  };

  const nonIntersectingLineString: GeoJSON.Feature<GeoJSON.LineString> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 1],
        [0, 0],
      ],
    },
  };

  const intersectingLineString: GeoJSON.Feature<GeoJSON.LineString> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 1],
        [4, 2],
      ],
    },
  };

  const intersectingPolygon: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [1.5, 1],
          [2, 1.5],

          [3, 0.5],
          [1.5, 1],
        ],
      ],
    },
  };

  const nonIntersectingPolygon: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0.5, 0],
          [1, 0.5],

          [2, -0.5],
          [0.5, 0],
        ],
      ],
    },
  };

  const selfIntersectingPolygon: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [1.5, 1],
          [2, 1.5],

          [3, 0.5],
          [-1, 3],
          [1.5, 1],
        ],
      ],
    },
  };

  // Test with ignoringSelfIntersections = true (default behavior)
  let result = disjoint(selfIntersectingLineString, nonIntersectingLineString);
  t.true(
    result,
    "[true] " +
      "selfIntersectingLineString-LineString (ignoreSelfIntersections=true)"
  );
  result = disjoint(selfIntersectingLineString, intersectingLineString);
  t.false(
    result,
    "[false] " +
      "selfIntersectingLineString-LineString (ignoreSelfIntersections=true)"
  );
  result = disjoint(selfIntersectingLineString, intersectingPolygon);
  t.false(
    result,
    "[false] " +
      "selfIntersectingLineString-Polygon (ignoreSelfIntersections=true)"
  );
  result = disjoint(selfIntersectingLineString, nonIntersectingPolygon);
  t.true(
    result,
    "[true] " +
      "selfIntersectingLineString-Polygon (ignoreSelfIntersections=true)"
  );
  result = disjoint(selfIntersectingPolygon, nonIntersectingPolygon);
  t.true(
    result,
    "[true] " + "selfIntersectingPolygon-Polygon (ignoreSelfIntersections=true)"
  );

  // Test with ignoringSelfIntersections option set to false
  result = disjoint(selfIntersectingLineString, nonIntersectingLineString, {
    ignoreSelfIntersections: false,
  });
  t.false(
    result,
    "[false] " +
      "selfIntersectingLineString-LineString (ignoreSelfIntersections=false)"
  );
  result = disjoint(selfIntersectingLineString, intersectingLineString, {
    ignoreSelfIntersections: false,
  });
  t.false(
    result,
    "[false] " +
      "selfIntersectingLineString-LineString (ignoreSelfIntersections=false)"
  );
  result = disjoint(selfIntersectingLineString, intersectingPolygon, {
    ignoreSelfIntersections: false,
  });
  t.false(
    result,
    "[false] " +
      "selfIntersectingLineString-Polygon (ignoreSelfIntersections=false)"
  );
  result = disjoint(selfIntersectingLineString, nonIntersectingPolygon, {
    ignoreSelfIntersections: false,
  });
  t.false(
    result,
    "[false] " +
      "selfIntersectingLineString-Polygon (ignoreSelfIntersections=false)"
  );
  result = disjoint(selfIntersectingPolygon, nonIntersectingPolygon, {
    ignoreSelfIntersections: false,
  });
  t.false(
    result,
    "[false] " +
      "selfIntersectingPolygon-Polygon (ignoreSelfIntersections=false)"
  );

  t.end();
});

test("turf-boolean-disjoint -- D-P0-1 uniform RFC 7946 ring validation", (t) => {
  const outer = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const unclosedHole3 = [
    [1, 1],
    [3, 1],
    [2, 3],
  ];
  const polyUnclosedHole3: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [outer, unclosedHole3],
  };
  const polyUnclosedOuter3: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [5, 10],
      ],
    ],
  };
  const polyUnclosedOuter4: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
    ],
  };
  const farPt: GeoJSON.Point = { type: "Point", coordinates: [50, 50] };
  const farLine: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [50, 50],
      [60, 60],
    ],
  };
  const farPoly: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [50, 50],
        [60, 50],
        [60, 60],
        [50, 60],
        [50, 50],
      ],
    ],
  };

  for (const other of [farPt, farLine, farPoly]) {
    t.throws(
      () => disjoint(polyUnclosedHole3, other),
      /First and last coordinates/,
      "unclosed 3-vertex hole throws vs " + other.type
    );
    t.throws(
      () => disjoint(other, polyUnclosedHole3),
      /First and last coordinates/,
      other.type + " throws vs unclosed 3-vertex hole"
    );
    t.throws(
      () => disjoint(polyUnclosedOuter3, other),
      /First and last coordinates/,
      "unclosed 3-vertex outer throws vs " + other.type
    );
    t.throws(
      () => disjoint(polyUnclosedOuter4, other),
      /First and last coordinates/,
      "unclosed 4-vertex outer throws vs " + other.type
    );
  }

  // Finite zero-area closed <4 holes and empty holes skip safely.
  const polyFiniteDegenerateHoles: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      outer,
      [
        [1, 1],
        [2, 2],
        [1, 1],
      ],
      [],
      [[3, 3]],
      [
        [4, 4],
        [4, 4],
      ],
    ],
  };
  t.false(
    disjoint({ type: "Point", coordinates: [5, 5] }, polyFiniteDegenerateHoles),
    "finite degenerate closed/empty holes skipped safely (point inside)"
  );
  t.true(
    disjoint(farPt, polyFiniteDegenerateHoles),
    "finite degenerate holes skipped safely (point outside)"
  );
  t.true(
    disjoint(farPt, {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1, 1],
          [0, 0],
        ],
      ],
    }),
    "degenerate closed 3-vertex outer ring treated as empty"
  );

  // P0-1: NaN / Infinity / null / sparse holes reject the entire polygon member.
  const sparseHole4 = [
    [2, 2],
    [8, 2],
    [8, 8],
    [2, 2],
  ] as GeoJSON.Position[];
  delete sparseHole4[1];
  const sparseHole3 = [
    [2, 2],
    [8, 8],
    [2, 2],
  ] as GeoJSON.Position[];
  delete sparseHole3[1];

  const badHoleCases: Array<[string, GeoJSON.Polygon]> = [
    [
      "NaN at hole index 0 & end",
      {
        type: "Polygon",
        coordinates: [
          outer,
          [
            [NaN, 2],
            [8, 2],
            [8, 8],
            [NaN, 2],
          ],
        ],
      },
    ],
    [
      "NaN in hole middle",
      {
        type: "Polygon",
        coordinates: [
          outer,
          [
            [2, 2],
            [NaN, 2],
            [8, 8],
            [2, 2],
          ],
        ],
      },
    ],
    [
      "Infinity at hole end",
      {
        type: "Polygon",
        coordinates: [
          outer,
          [
            [2, 2],
            [8, 2],
            [8, 8],
            [Infinity, 2],
          ],
        ],
      },
    ],
    [
      "Infinity in hole middle",
      {
        type: "Polygon",
        coordinates: [
          outer,
          [
            [2, 2],
            [Infinity, 2],
            [8, 8],
            [2, 2],
          ],
        ],
      },
    ],
    [
      "[null] hole",
      {
        type: "Polygon",
        coordinates: [outer, [null] as unknown as GeoJSON.Position[]],
      },
    ],
    [
      "null hole ring entry",
      {
        type: "Polygon",
        coordinates: [outer, null as unknown as GeoJSON.Position[]],
      },
    ],
    [
      "sparse 4-vertex hole",
      {
        type: "Polygon",
        coordinates: [outer, sparseHole4],
      },
    ],
    [
      "sparse 3-vertex hole",
      {
        type: "Polygon",
        coordinates: [outer, sparseHole3],
      },
    ],
  ];

  const holeInteriorPt: GeoJSON.Point = { type: "Point", coordinates: [5, 5] };
  const rimPt: GeoJSON.Point = { type: "Point", coordinates: [1, 1] };
  for (const [label, badPoly] of badHoleCases) {
    t.true(
      disjoint(holeInteriorPt, badPoly),
      label + " rejects polygon member vs hole-interior [5,5]"
    );
    t.true(
      disjoint(badPoly, holeInteriorPt),
      label + " rejects polygon member vs hole-interior [5,5] (rev)"
    );
    t.true(
      disjoint(rimPt, badPoly),
      label + " rejects polygon member vs rim [1,1]"
    );
    t.true(
      disjoint(badPoly, rimPt),
      label + " rejects polygon member vs rim [1,1] (rev)"
    );
  }

  // P0-1 AM double-whammy: antimeridian polygon with NaN hole must reject entire member.
  const amPolyNanHole: GeoJSON.Feature<GeoJSON.Polygon> = {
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
        [
          [175, -5],
          [NaN, -5],
          [-175, 5],
          [175, -5],
        ],
      ],
    },
  };
  t.true(
    disjoint(amPolyNanHole, { type: "Point", coordinates: [0, 0] }),
    "amPolyNanHole vs Point([0,0]) is disjoint"
  );
  t.true(
    disjoint({ type: "Point", coordinates: [0, 0] }, amPolyNanHole),
    "Point([0,0]) vs amPolyNanHole is disjoint"
  );
  t.true(
    disjoint(amPolyNanHole, { type: "Point", coordinates: [172, 0] }),
    "amPolyNanHole vs rim Point([172,0]) is disjoint"
  );

  // Corrupted MultiPolygon member is rejected without rejecting valid sibling member.
  const mpBadThenValid: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        outer,
        [
          [NaN, 2],
          [8, 2],
          [8, 8],
          [NaN, 2],
        ],
      ],
      [
        [
          [20, 20],
          [30, 20],
          [30, 30],
          [20, 30],
          [20, 20],
        ],
      ],
    ],
  };
  t.true(
    disjoint(mpBadThenValid, rimPt),
    "corrupted MultiPolygon member rejected vs its rim [1,1]"
  );
  t.false(
    disjoint(mpBadThenValid, { type: "Point", coordinates: [25, 25] }),
    "valid sibling MultiPolygon member still intersects [25,25]"
  );

  // Corrupted hole followed by unclosed hole still throws closure error.
  const polyNanThenUnclosed: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      outer,
      [
        [NaN, 2],
        [3, 2],
        [3, 3],
        [NaN, 2],
      ],
      unclosedHole3,
    ],
  };
  t.throws(
    () => disjoint(polyNanThenUnclosed, rimPt),
    /First and last coordinates/,
    "NaN hole followed by unclosed hole still throws"
  );
  t.throws(
    () => disjoint(rimPt, polyNanThenUnclosed),
    /First and last coordinates/,
    "NaN hole followed by unclosed hole still throws (rev)"
  );

  // P0-2: Eager unclosed ring validation across empty inputs and MultiPolygon members.
  const emptyInputs: Array<[string, Parameters<typeof disjoint>[0]]> = [
    ["empty FeatureCollection", { type: "FeatureCollection", features: [] }],
    [
      "empty GeometryCollection",
      { type: "GeometryCollection", geometries: [] },
    ],
    ["Feature(null)", { type: "Feature", properties: {}, geometry: null }],
    ["MultiPoint([])", { type: "MultiPoint", coordinates: [] }],
    ["MultiLineString([])", { type: "MultiLineString", coordinates: [] }],
    ["MultiPolygon([])", { type: "MultiPolygon", coordinates: [] }],
  ];
  for (const [label, emptyInput] of emptyInputs) {
    t.throws(
      () => disjoint(polyUnclosedOuter4, emptyInput),
      /First and last coordinates/,
      "unclosedOuter4 vs " + label + " throws"
    );
    t.throws(
      () => disjoint(emptyInput, polyUnclosedOuter4),
      /First and last coordinates/,
      label + " vs unclosedOuter4 throws"
    );
  }
  const mpValidThenUnclosed: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [outer],
      [
        [
          [20, 20],
          [30, 20],
          [30, 30],
          [20, 30],
        ],
      ],
    ],
  };
  t.throws(
    () => disjoint(mpValidThenUnclosed, holeInteriorPt),
    /First and last coordinates/,
    "MultiPolygon with valid intersecting member then unclosed member throws"
  );
  t.throws(
    () => disjoint(holeInteriorPt, mpValidThenUnclosed),
    /First and last coordinates/,
    "Point vs MultiPolygon with valid intersecting member then unclosed member throws"
  );
  const fcValidThenUnclosed: GeoJSON.FeatureCollection = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Polygon", coordinates: [outer] },
      },
      {
        type: "Feature",
        properties: {},
        geometry: polyUnclosedOuter4,
      },
    ],
  };
  t.throws(
    () => disjoint(fcValidThenUnclosed, holeInteriorPt),
    /First and last coordinates/,
    "FeatureCollection with valid intersecting member then unclosed member throws"
  );
  t.throws(
    () => disjoint(holeInteriorPt, fcValidThenUnclosed),
    /First and last coordinates/,
    "Point vs FeatureCollection with valid intersecting member then unclosed member throws"
  );
  t.end();
});

test("turf-boolean-disjoint -- D-P0-2 exact zero-tolerance predicates and extreme scales", (t) => {
  // Normal-scale float64 rounding false positives / false negatives
  t.true(
    disjoint(
      { type: "Point", coordinates: [0.6, 3.1999999999999997] },
      {
        type: "LineString",
        coordinates: [
          [0.1, 0.2],
          [1.1, 6.2],
        ],
      }
    ),
    "1-ULP off slanted segment [0.1,0.2]-[1.1,6.2] is disjoint"
  );
  t.true(
    disjoint(
      { type: "Point", coordinates: [0.2, 0.3] },
      {
        type: "LineString",
        coordinates: [
          [-0.2, 0.1],
          [0.8, 0.6],
        ],
      }
    ),
    "binary-float off-line point [0.2,0.3] vs [-0.2,0.1]-[0.8,0.6] is disjoint"
  );
  t.false(
    disjoint(
      { type: "Point", coordinates: [0.2, 0.3] },
      {
        type: "Polygon",
        coordinates: [
          [
            [-0.2, 0.1],
            [0.8, 0.6],
            [0.8, 0.1],
            [-0.2, 0.1],
          ],
        ],
      }
    ),
    "binary-float point [0.2,0.3] strictly inside lower triangle [-0.2,0.1]-[0.8,0.6]-[0.8,0.1]"
  );
  t.true(
    disjoint(
      { type: "Point", coordinates: [0.2, 0.3] },
      {
        type: "Polygon",
        coordinates: [
          [
            [-0.2, 0.1],
            [0.8, 0.6],
            [-0.2, 0.6],
            [-0.2, 0.1],
          ],
        ],
      }
    ),
    "binary-float point [0.2,0.3] strictly outside upper triangle [-0.2,0.1]-[0.8,0.6]-[-0.2,0.6]"
  );
  t.true(
    disjoint(
      { type: "Point", coordinates: [0.5 + 2 * Number.EPSILON, 0.5] },
      {
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      }
    ),
    "2-ULP off diagonal [0,0]-[1,1] is disjoint"
  );
  t.false(
    disjoint(
      { type: "Point", coordinates: [0.5, 0.5] },
      {
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      }
    ),
    "exact midpoint [0.5,0.5] on diagonal intersects"
  );

  // Extreme scales: 1e-165 (product underflows float64) & 1e160 (product overflows float64)
  for (const s of [1e-165, 1e160]) {
    const tri: GeoJSON.Polygon = {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [4 * s, 0],
          [0, 4 * s],
          [0, 0],
        ],
      ],
    };
    t.false(
      disjoint({ type: "Point", coordinates: [s, s] }, tri),
      "extreme scale " + s + " point inside polygon"
    );
    t.true(
      disjoint({ type: "Point", coordinates: [3 * s, 3 * s] }, tri),
      "extreme scale " + s + " point outside polygon"
    );
    t.false(
      disjoint(
        {
          type: "LineString",
          coordinates: [
            [-s, 2 * s],
            [3 * s, 2 * s],
          ],
        },
        tri
      ),
      "extreme scale " + s + " crossing line intersects polygon"
    );
    t.true(
      disjoint(
        {
          type: "LineString",
          coordinates: [
            [0, 5 * s],
            [5 * s, 0],
          ],
        },
        tri
      ),
      "extreme scale " + s + " parallel outer line disjoint from polygon"
    );
    t.false(
      disjoint(
        {
          type: "LineString",
          coordinates: [
            [0, 0],
            [2 * s, 2 * s],
          ],
        },
        {
          type: "LineString",
          coordinates: [
            [0, 2 * s],
            [2 * s, 0],
          ],
        }
      ),
      "extreme scale " + s + " X-crossing lines intersect"
    );
    t.true(
      disjoint(
        {
          type: "LineString",
          coordinates: [
            [0, 0],
            [2 * s, 2 * s],
          ],
        },
        {
          type: "LineString",
          coordinates: [
            [0, s],
            [2 * s, 3 * s],
          ],
        }
      ),
      "extreme scale " + s + " parallel lines disjoint"
    );
  }
  t.end();
});

test("turf-boolean-disjoint -- D-P0-3 exact antimeridian alignment & collection propagation", (t) => {
  // Zero (x + 360) - 360 round-trip loss around x = -100 +/- 2^-46
  const delta = Math.pow(2, -46);
  const amPoly100: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    bbox: [100, -10, -100, 10],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [100, -10],
          [-100, -10],
          [-100, 10],
          [100, 10],
          [100, -10],
        ],
      ],
    },
  };
  t.false(
    disjoint(amPoly100, { type: "Point", coordinates: [-100 - delta, 0] }),
    "point at -100 - 2^-46 is strictly inside antimeridian polygon [100,-100]"
  );
  t.true(
    disjoint(amPoly100, { type: "Point", coordinates: [-100 + delta, 0] }),
    "point at -100 + 2^-46 is strictly outside antimeridian polygon [100,-100]"
  );

  // Even when a vertex itself has -100 + 2^-46 and gets +360 shift, exact BigInt keeps 0-bit loss
  const amPolyEdge: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    bbox: [100, -10, -99, 10],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [100, -10],
          [-100 + delta, -10],
          [-100 + delta, 10],
          [100, 10],
          [100, -10],
        ],
      ],
    },
  };
  t.false(
    disjoint(amPolyEdge, { type: "Point", coordinates: [260, 0] }),
    "point at 260 lies strictly inside shifted edge 260 + 2^-46"
  );
  const amPolyEdgeIn: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    bbox: [100, -10, -99, 10],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [100, -10],
          [-100 - delta, -10],
          [-100 - delta, 10],
          [100, 10],
          [100, -10],
        ],
      ],
    },
  };
  t.true(
    disjoint(amPolyEdgeIn, { type: "Point", coordinates: [260, 0] }),
    "point at 260 lies strictly outside shifted edge 260 - 2^-46"
  );

  // 1e-10 precision near 0 / antimeridian seam
  const amTiny: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    bbox: [170, -5, -170, 5],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [170, -5],
          [-170, -5],
          [-170, 5],
          [170, 5],
          [170, -5],
        ],
      ],
    },
  };
  t.true(
    disjoint(amTiny, { type: "Point", coordinates: [-170 + 1e-10, 0] }),
    "point 1e-10 east of -170 is disjoint from [170,-170]"
  );
  t.false(
    disjoint(amTiny, { type: "Point", coordinates: [-170 - 1e-10, 0] }),
    "point 1e-10 west of -170 intersects [170,-170]"
  );

  // Dual antimeridian wrap (+/-360 period overlap)
  const amWrap1: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    bbox: [170, -5, 10, 5],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [170, -5],
          [10, -5],
          [10, 5],
          [170, 5],
          [170, -5],
        ],
      ],
    },
  };
  const amWrap2: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    bbox: [-10, -5, -20, 5],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [-10, -5],
          [-20, -5],
          [-20, 5],
          [-10, 5],
          [-10, -5],
        ],
      ],
    },
  };
  t.false(
    disjoint(amWrap1, amWrap2),
    "dual antimeridian polygons overlapping across 0 deg intersect"
  );
  t.false(disjoint(amWrap2, amWrap1), "dual antimeridian overlap is symmetric");

  // FeatureCollection and GeometryCollection antimeridian bbox propagation (no TypeError)
  const amFC: GeoJSON.FeatureCollection = {
    type: "FeatureCollection",
    bbox: [170, -5, -170, 5],
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [170, -5],
              [-170, -5],
              [-170, 5],
              [170, 5],
              [170, -5],
            ],
          ],
        },
      },
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Point", coordinates: [0, 0] },
      },
    ],
  };
  t.false(
    disjoint(amFC, { type: "Point", coordinates: [180, 0] }),
    "FeatureCollection propagates antimeridian bbox to straddling child"
  );
  t.false(
    disjoint(amFC, { type: "Point", coordinates: [0, 0] }),
    "FeatureCollection keeps non-fitting child [0,0] unshifted"
  );
  t.true(
    disjoint(amFC, { type: "Point", coordinates: [50, 0] }),
    "FeatureCollection disjoint from exterior point [50,0]"
  );

  const amGC: GeoJSON.Feature<GeoJSON.GeometryCollection> = {
    type: "Feature",
    bbox: [170, -5, -170, 5],
    properties: {},
    geometry: {
      type: "GeometryCollection",
      geometries: [
        {
          type: "GeometryCollection",
          geometries: [
            {
              type: "Polygon",
              coordinates: [
                [
                  [170, -5],
                  [-170, -5],
                  [-170, 5],
                  [170, 5],
                  [170, -5],
                ],
              ],
            },
          ],
        },
      ],
    },
  };
  t.false(
    disjoint(amGC, { type: "Point", coordinates: [-175, 0] }),
    "nested GeometryCollection propagates Feature antimeridian bbox"
  );
  t.true(
    disjoint(amGC, { type: "Point", coordinates: [0, 0] }),
    "nested GeometryCollection antimeridian polygon excludes [0,0]"
  );
  t.end();
});

test("turf-boolean-disjoint -- D-P1-1 exact ignoreSelfIntersections: false", (t) => {
  const farLine: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [100, 100],
      [101, 101],
    ],
  };
  const farPoly: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [100, 100],
        [102, 100],
        [102, 102],
        [100, 102],
        [100, 100],
      ],
    ],
  };

  // Figure-8 vertex pinch on LineString and Polygon
  const pinchLine: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [0, 0],
      [2, 0],
      [1, 1],
      [2, 2],
      [0, 2],
      [1, 1],
      [0, 0],
    ],
  };
  t.false(
    disjoint(pinchLine, farLine, { ignoreSelfIntersections: false }),
    "figure-8 vertex pinch LineString caught when ignoreSelfIntersections=false"
  );
  t.true(
    disjoint(pinchLine, farLine, { ignoreSelfIntersections: true }),
    "figure-8 vertex pinch LineString ignored when ignoreSelfIntersections=true"
  );

  // 3-vertex 180-degree fold-back spike
  const foldBack3: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [0, 0],
      [5, 0],
      [2, 0],
    ],
  };
  t.false(
    disjoint(foldBack3, farLine, { ignoreSelfIntersections: false }),
    "3-vertex 180-degree fold-back spike caught"
  );
  t.true(
    disjoint(foldBack3, farLine, { ignoreSelfIntersections: true }),
    "3-vertex 180-degree fold-back ignored by default"
  );

  // Valid 2-ULP parallel channel must NOT trigger false self-intersection
  const channel2Ulp: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [0, 0],
      [1, 1],
      [1, 1 + 2 * Number.EPSILON],
      [0.6, 0.6 + 2 * Number.EPSILON],
    ],
  };
  t.true(
    disjoint(channel2Ulp, farLine, { ignoreSelfIntersections: false }),
    "valid 2-ULP parallel channel is NOT self-intersecting"
  );

  // Hole piercing outer ring by 4*EPS near vertex
  const eps = Number.EPSILON;
  const polyHolePiercing4Eps: GeoJSON.Polygon = {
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
        [1, -4 * eps],
        [3, 2],
        [2, 3],
        [1, -4 * eps],
      ],
    ],
  };
  t.false(
    disjoint(polyHolePiercing4Eps, farPoly, { ignoreSelfIntersections: false }),
    "hole piercing outer ring by 4*EPS caught"
  );

  // Hole completely outside outer ring
  const polyHoleOutside: GeoJSON.Polygon = {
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
        [20, 20],
        [25, 20],
        [25, 25],
        [20, 25],
        [20, 20],
      ],
    ],
  };
  t.false(
    disjoint(polyHoleOutside, farPoly, { ignoreSelfIntersections: false }),
    "hole sticking outside outer ring caught"
  );

  // Hole sharing positive-length collinear edge with outer ring
  const polySharedEdgeHole: GeoJSON.Polygon = {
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
        [2, 0],
        [6, 0],
        [4, 4],
        [2, 0],
      ],
    ],
  };
  t.false(
    disjoint(polySharedEdgeHole, farPoly, { ignoreSelfIntersections: false }),
    "hole sharing collinear edge with outer ring caught"
  );

  // Valid single-vertex tangential hole touch MUST still be allowed
  const polyValidTangentHole: GeoJSON.Polygon = {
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
        [5, 0],
        [6, 3],
        [4, 3],
        [5, 0],
      ],
    ],
  };
  t.true(
    disjoint(polyValidTangentHole, farPoly, { ignoreSelfIntersections: false }),
    "valid single-vertex tangential hole touch is NOT self-intersecting"
  );
  t.end();
});

test("turf-boolean-disjoint -- D-P1-2 non-finite & malformed coord guards", (t) => {
  const infPt: GeoJSON.Point = { type: "Point", coordinates: [Infinity, 0] };
  const nanPt: GeoJSON.Point = { type: "Point", coordinates: [NaN, 0] };
  const nullLine = {
    type: "LineString",
    coordinates: [null],
  } as unknown as GeoJSON.LineString;
  const okPt: GeoJSON.Point = { type: "Point", coordinates: [1, 1] };

  t.true(
    disjoint(infPt, infPt),
    "Infinity point vs Infinity point is disjoint"
  );
  t.true(disjoint(nanPt, nanPt), "NaN point vs NaN point is disjoint");
  t.true(disjoint(nullLine, okPt), "[null] LineString never throws TypeError");
  t.true(disjoint(okPt, nullLine), "Point vs [null] LineString is disjoint");
  t.true(
    disjoint(
      { type: "LineString", coordinates: [] },
      { type: "LineString", coordinates: [] }
    ),
    "empty LineStrings are disjoint"
  );
  t.end();
});

test("turf-boolean-disjoint -- D-P2-1 nested collections & tri-axis holed+CW+antimeridian", (t) => {
  // Deeply nested GeometryCollection
  const nestedGC: GeoJSON.GeometryCollection = {
    type: "GeometryCollection",
    geometries: [
      {
        type: "GeometryCollection",
        geometries: [
          {
            type: "GeometryCollection",
            geometries: [{ type: "Point", coordinates: [5, 5] }],
          },
        ],
      },
    ],
  };
  const box: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  };
  t.false(
    disjoint(nestedGC, box),
    "deeply nested GeometryCollection point inside box intersects"
  );
  t.true(
    disjoint(nestedGC, { type: "Point", coordinates: [9, 9] }),
    "deeply nested GeometryCollection disjoint from [9,9]"
  );

  // Unknown geometry type returns true (not false)
  const unknownGeom = { type: "UnknownGeom" } as unknown as GeoJSON.Geometry;
  t.true(
    disjoint(unknownGeom, box),
    "unknown geometry fallthrough returns true"
  );

  // Tri-axis: CW outer + CCW hole + antimeridian straddle
  const cwHoledAm: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    bbox: [170, -10, -170, 10],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        // CW outer ring across 180
        [
          [170, -10],
          [170, 10],
          [-170, 10],
          [-170, -10],
          [170, -10],
        ],
        // CCW hole around 180 ([175..185] x [-5..5])
        [
          [175, -5],
          [-175, -5],
          [-175, 5],
          [175, 5],
          [175, -5],
        ],
      ],
    },
  };
  // Point strictly inside the antimeridian hole at [180, 0] -> disjoint!
  t.true(
    disjoint(cwHoledAm, { type: "Point", coordinates: [180, 0] }),
    "point strictly inside CW+antimeridian hole at [180,0] is disjoint"
  );
  // Point strictly inside the antimeridian hole at [-178, 0] -> disjoint!
  t.true(
    disjoint(cwHoledAm, { type: "Point", coordinates: [-178, 0] }),
    "point strictly inside CW+antimeridian hole at [-178,0] is disjoint"
  );
  // Point on hole boundary at [-175, 0] -> intersects (not disjoint)!
  t.false(
    disjoint(cwHoledAm, { type: "Point", coordinates: [-175, 0] }),
    "point on CW+antimeridian hole boundary intersects"
  );
  // Point in solid ring at [172, 0] -> intersects!
  t.false(
    disjoint(cwHoledAm, { type: "Point", coordinates: [172, 0] }),
    "point in CW+antimeridian solid shell intersects"
  );
  // Small polygon nested strictly inside the antimeridian hole -> disjoint!
  const insideHolePoly: GeoJSON.Feature<GeoJSON.Polygon> = {
    type: "Feature",
    bbox: [177, -2, -177, 2],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [177, -2],
          [-177, -2],
          [-177, 2],
          [177, 2],
          [177, -2],
        ],
      ],
    },
  };
  t.true(
    disjoint(cwHoledAm, insideHolePoly, { ignoreSelfIntersections: false }),
    "polygon strictly inside CW+antimeridian hole is disjoint even with ignoreSelfIntersections=false"
  );

  t.end();
});

test("turf-boolean-disjoint -- P1-1 sub-segment split, interior connectedness, and collapsed rings", (t) => {
  const farPoly: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [100, 100],
        [102, 100],
        [102, 102],
        [100, 102],
        [100, 100],
      ],
    ],
  };

  // 1. C-shape outer with hole edge passing through outer vertex [6,5] and sticking outside
  const cShapeInvalid: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [12, 0],
        [12, 10],
        [9, 10],
        [9, 3],
        [6, 5],
        [6, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [1, 5],
        [9, 5],
        [10, 2],
        [5, 1],
        [1, 5],
      ],
    ],
  };
  t.false(
    disjoint(cShapeInvalid, farPoly, { ignoreSelfIntersections: false }),
    "C-shape hole sticking outside after outer vertex touch caught"
  );
  t.false(
    disjoint(farPoly, cShapeInvalid, { ignoreSelfIntersections: false }),
    "C-shape hole sticking outside caught (rev)"
  );

  // 2. W-shape outer with hole edge midpoint landing on outer vertex [25,8] while sub-segments lie outside
  const wShapeInvalid: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [50, 0],
        [50, 10],
        [35, 10],
        [30, 5],
        [25, 8],
        [20, 5],
        [15, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [10, 1],
        [40, 1],
        [33, 8],
        [17, 8],
        [10, 1],
      ],
    ],
  };
  t.false(
    disjoint(wShapeInvalid, farPoly, { ignoreSelfIntersections: false }),
    "W-shape hole edge with vertex-touch midpoint caught"
  );
  t.false(
    disjoint(farPoly, wShapeInvalid, { ignoreSelfIntersections: false }),
    "W-shape hole edge with vertex-touch midpoint caught (rev)"
  );

  // 2b. Hole-vs-hole sub-segment violation (edge passes through hole1 vertex [8,7] into hole1 interior while single midpoint [8.5,7] is outside hole1)
  const holeVsHoleSubsegInvalid: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [20, 0],
        [20, 20],
        [0, 20],
        [0, 0],
      ],
      [
        [6, 2],
        [14, 2],
        [14, 12],
        [11, 12],
        [11, 5],
        [8, 7],
        [8, 12],
        [6, 12],
        [6, 2],
      ],
      [
        [6, 7],
        [11, 7],
        [10, 15],
        [5, 15],
        [6, 7],
      ],
    ],
  };
  t.false(
    disjoint(holeVsHoleSubsegInvalid, farPoly, {
      ignoreSelfIntersections: false,
    }),
    "hole-vs-hole vertex-split sub-segment inside other hole caught"
  );
  t.false(
    disjoint(farPoly, holeVsHoleSubsegInvalid, {
      ignoreSelfIntersections: false,
    }),
    "hole-vs-hole vertex-split sub-segment inside other hole caught (rev)"
  );

  // 3. 2-touch hole disconnecting interior
  const twoTouchHole: GeoJSON.Polygon = {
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
        [5, 0],
        [7, 5],
        [5, 10],
        [3, 5],
        [5, 0],
      ],
    ],
  };
  t.false(
    disjoint(twoTouchHole, farPoly, { ignoreSelfIntersections: false }),
    "2-touch hole disconnecting interior caught"
  );
  t.false(
    disjoint(farPoly, twoTouchHole, { ignoreSelfIntersections: false }),
    "2-touch hole disconnecting interior caught (rev)"
  );

  // 4. Two holes bridging outer ring (disconnecting interior)
  const twoHoleBridge: GeoJSON.Polygon = {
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
        [5, 0],
        [7, 2],
        [5, 5],
        [3, 2],
        [5, 0],
      ],
      [
        [5, 5],
        [7, 8],
        [5, 10],
        [3, 8],
        [5, 5],
      ],
    ],
  };
  t.false(
    disjoint(twoHoleBridge, farPoly, { ignoreSelfIntersections: false }),
    "two holes bridging outer ring caught"
  );
  t.false(
    disjoint(farPoly, twoHoleBridge, { ignoreSelfIntersections: false }),
    "two holes bridging outer ring caught (rev)"
  );

  // 5. Two holes touching each other at 2 distinct points trapping an interior island
  const twoHolesTrapIsland: GeoJSON.Polygon = {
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
        [3, 5],
        [5, 8],
        [2, 8],
        [2, 2],
        [5, 2],
      ],
      [
        [5, 2],
        [8, 2],
        [8, 8],
        [5, 8],
        [7, 5],
        [5, 2],
      ],
    ],
  };
  t.false(
    disjoint(twoHolesTrapIsland, farPoly, { ignoreSelfIntersections: false }),
    "two holes touching at 2 points trapping island caught"
  );
  t.false(
    disjoint(farPoly, twoHolesTrapIsland, { ignoreSelfIntersections: false }),
    "two holes touching at 2 points trapping island caught (rev)"
  );

  // 6. Collapsed 1-point hole (and collapsed 1-point outer)
  const collapsedHoleOutside: GeoJSON.Polygon = {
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
        [50, 50],
        [50, 50],
        [50, 50],
        [50, 50],
      ],
    ],
  };
  const collapsedHoleInside: GeoJSON.Polygon = {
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
        [5, 5],
        [5, 5],
        [5, 5],
        [5, 5],
      ],
    ],
  };
  const collapsedOuter: GeoJSON.Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [5, 5],
        [5, 5],
        [5, 5],
        [5, 5],
      ],
    ],
  };
  for (const [label, poly] of [
    ["collapsed 1-point hole outside", collapsedHoleOutside],
    ["collapsed 1-point hole inside", collapsedHoleInside],
    ["collapsed 1-point outer", collapsedOuter],
  ] as Array<[string, GeoJSON.Polygon]>) {
    t.false(
      disjoint(poly, farPoly, { ignoreSelfIntersections: false }),
      label + " caught"
    );
    t.false(
      disjoint(farPoly, poly, { ignoreSelfIntersections: false }),
      label + " caught (rev)"
    );
  }

  // Valid single-point star / tree touches MUST remain valid (disjoint = true)
  const validTwoHolesTouchOnce: GeoJSON.Polygon = {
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
        [2, 4],
        [5, 5],
        [2, 6],
        [2, 4],
      ],
      [
        [5, 5],
        [8, 4],
        [8, 6],
        [5, 5],
      ],
    ],
  };
  const validTwoHolesTouchOuterSamePt: GeoJSON.Polygon = {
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
        [5, 0],
        [4, 4],
        [2, 2],
        [5, 0],
      ],
      [
        [5, 0],
        [8, 2],
        [6, 4],
        [5, 0],
      ],
    ],
  };
  const validThreeHoleStar: GeoJSON.Polygon = {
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
        [5, 5],
        [2, 4],
        [2, 6],
        [5, 5],
      ],
      [
        [5, 5],
        [8, 4],
        [8, 6],
        [5, 5],
      ],
      [
        [5, 5],
        [4, 8],
        [6, 8],
        [5, 5],
      ],
    ],
  };
  const validHoleChain: GeoJSON.Polygon = {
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
        [5, 0],
        [7, 2],
        [5, 4],
        [3, 2],
        [5, 0],
      ],
      [
        [5, 4],
        [7, 6],
        [5, 8],
        [3, 6],
        [5, 4],
      ],
    ],
  };
  for (const [label, poly] of [
    ["two holes touching at 1 point", validTwoHolesTouchOnce],
    [
      "two holes touching outer at same single point",
      validTwoHolesTouchOuterSamePt,
    ],
    ["three holes meeting at 1 star point", validThreeHoleStar],
    ["two-hole chain touching outer at 1 point", validHoleChain],
  ] as Array<[string, GeoJSON.Polygon]>) {
    t.true(
      disjoint(poly, farPoly, { ignoreSelfIntersections: false }),
      label + " is valid (disjoint=true)"
    );
    t.true(
      disjoint(farPoly, poly, { ignoreSelfIntersections: false }),
      label + " is valid (disjoint=true, rev)"
    );
  }
  t.end();
});

test("turf-boolean-disjoint -- P1-2 explicit normal child bbox overrides parent AM bbox", (t) => {
  const fcChildNormalBBox: GeoJSON.FeatureCollection = {
    type: "FeatureCollection",
    bbox: [170, -10, -170, 10],
    features: [
      {
        type: "Feature",
        bbox: [-175, 0, 175, 0],
        properties: {},
        geometry: {
          type: "LineString",
          coordinates: [
            [-175, 0],
            [175, 0],
          ],
        },
      },
    ],
  };
  const ptOrigin: GeoJSON.Point = { type: "Point", coordinates: [0, 0] };
  const ptAnti: GeoJSON.Point = { type: "Point", coordinates: [180, 0] };

  t.false(
    disjoint(fcChildNormalBBox, ptOrigin),
    "FC AM bbox overridden by child Feature normal bbox intersects [0,0]"
  );
  t.false(
    disjoint(ptOrigin, fcChildNormalBBox),
    "FC AM bbox overridden by child Feature normal bbox intersects [0,0] (rev)"
  );
  t.true(
    disjoint(fcChildNormalBBox, ptAnti),
    "FC AM bbox overridden by child Feature normal bbox disjoint from [180,0]"
  );
  t.true(
    disjoint(ptAnti, fcChildNormalBBox),
    "FC AM bbox overridden by child Feature normal bbox disjoint from [180,0] (rev)"
  );

  // Geometry-level 6-element normal bbox inside Feature with AM bbox
  const featChildGeomNormalBBox: GeoJSON.Feature<GeoJSON.LineString> = {
    type: "Feature",
    bbox: [170, -10, -170, 10],
    properties: {},
    geometry: {
      type: "LineString",
      bbox: [-175, 0, 0, 175, 0, 10],
      coordinates: [
        [-175, 0],
        [175, 0],
      ],
    },
  };
  t.false(
    disjoint(featChildGeomNormalBBox, ptOrigin),
    "Feature AM bbox overridden by child Geometry 6-element normal bbox intersects [0,0]"
  );
  t.false(
    disjoint(ptOrigin, featChildGeomNormalBBox),
    "Feature AM bbox overridden by child Geometry 6-element normal bbox intersects [0,0] (rev)"
  );
  t.true(
    disjoint(featChildGeomNormalBBox, ptAnti),
    "Feature AM bbox overridden by child Geometry 6-element normal bbox disjoint from [180,0]"
  );
  t.true(
    disjoint(ptAnti, featChildGeomNormalBBox),
    "Feature AM bbox overridden by child Geometry 6-element normal bbox disjoint from [180,0] (rev)"
  );

  // Malformed child bbox falls back to inheriting parent AM bbox
  const fcChildMalformedBBox: GeoJSON.FeatureCollection = {
    type: "FeatureCollection",
    bbox: [170, -10, -170, 10],
    features: [
      {
        type: "Feature",
        bbox: [NaN, 0, 10, 10] as unknown as GeoJSON.BBox,
        properties: {},
        geometry: {
          type: "LineString",
          coordinates: [
            [-175, 0],
            [175, 0],
          ],
        },
      },
    ],
  };
  t.true(
    disjoint(fcChildMalformedBBox, ptOrigin),
    "malformed child bbox still inherits parent AM bbox (disjoint from [0,0])"
  );
  t.false(
    disjoint(fcChildMalformedBBox, ptAnti),
    "malformed child bbox still inherits parent AM bbox (intersects [180,0])"
  );
  t.end();
});
