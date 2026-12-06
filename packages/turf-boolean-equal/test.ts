import { glob } from "glob";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import shapely from "boolean-shapely";
import { point, lineString, polygon } from "@turf/helpers";
import { booleanEqual as equal } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("turf-boolean-equal", (t) => {
  // True Fixtures
  glob
    .sync(path.join(__dirname, "test", "true", "**", "*.geojson"))
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync(filepath);
      const feature1 = geojson.features[0];
      const feature2 = geojson.features[1];
      const options = geojson.properties;
      const result = equal(feature1, feature2, options);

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
      const options = geojson.properties;
      const result = equal(feature1, feature2, options);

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
  [7, 50],
  [8, 50],
  [9, 50],
]);
const poly1 = polygon(
  [
    [
      [8.5, 50],
      [9.5, 50],
      [9.5, 49],
      [8.5, 49],
      [8.5, 50],
    ],
  ],
  { prop: "A" }
);
const poly2 = polygon(
  [
    [
      [8.5, 50],
      [9.5, 50],
      [9.5, 49],
      [8.5, 49],
      [8.5, 50],
    ],
  ],
  { prop: "B" }
);
const poly3 = polygon([
  [
    [10, 50],
    [10.5, 50],
    [10.5, 49],
    [10, 49],
    [10, 50],
  ],
]);
const poly4 = polygon(
  [
    [
      [8.5, 50],
      [9.5, 50],
      [9.5, 49],
      [8.5, 49],
      [8.5, 50],
    ],
  ],
  { prop: "A" }
);

test("turf-boolean-equal -- geometries", (t) => {
  t.true(equal(line1.geometry, line2.geometry), "[true] LineString geometry");
  t.true(equal(poly1.geometry, poly2.geometry), "[true] Polygon geometry");
  t.true(equal(poly1, poly4), "[true] Polygon feature");
  t.false(equal(poly1.geometry, poly3.geometry), "[false] Polygon geometry");
  t.false(equal(pt, line1), "[false] different types");
  t.false(equal(poly1, poly2), "[false] different properties");
  t.end();
});

test("turf-boolean-equal -- throws", (t) => {
  //t.throws(() => equal(null, line1), /feature1 is required/, 'missing feature1');
  //t.throws(() => equal(line1, null), /feature2 is required/, 'missing feature2');
  t.throws(
    () => equal(line1.geometry, line2.geometry, { precision: "1" }),
    "precision must be a number"
  );
  t.throws(
    () => equal(line1.geometry, line2.geometry, { precision: -1 }),
    "precision must be positive"
  );
  t.end();
});

import fs from "fs";
import type { Feature, Geometry } from "geojson";
import {
  degreesToRadians,
  feature,
  geometryCollection,
  lengthToRadians,
  multiLineString,
  multiPoint,
  multiPolygon,
  radiansToDegrees,
} from "@turf/helpers";

const equalRaw = equal as unknown as (
  f1: unknown,
  f2: unknown,
  opts?: unknown
) => boolean;

function deepFreeze<T>(obj: T): T {
  if (obj !== null && typeof obj === "object") {
    Object.freeze(obj);
    for (const val of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(val);
    }
  }
  return obj;
}

test("turf-boolean-equal -- explicit upstream fixture verification (Windows-safe)", (t) => {
  const trueDir = path.join(__dirname, "test", "true");
  const falseDir = path.join(__dirname, "test", "false");
  const trueFiles = fs
    .readdirSync(trueDir)
    .filter((f) => f.endsWith(".geojson"))
    .sort();
  const falseFiles = fs
    .readdirSync(falseDir)
    .filter((f) => f.endsWith(".geojson"))
    .sort();

  t.equal(trueFiles.length, 12, "all 12 true fixtures discovered");
  t.equal(falseFiles.length, 7, "all 7 false fixtures discovered");

  for (const file of trueFiles) {
    const geojson = loadJsonFileSync<{
      features: [Feature, Feature];
      properties?: { precision?: number };
    }>(path.join(trueDir, file));
    const [f1, f2] = geojson.features;
    const opts = geojson.properties;
    t.true(equal(f1, f2, opts), "[true-fs] " + file);
    t.true(equal(f2, f1, opts), "[true-fs-sym] " + file);
    t.true(equal(f1, f1, opts), "[true-fs-refl1] " + file);
    t.true(equal(f2, f2, opts), "[true-fs-refl2] " + file);
  }

  for (const file of falseFiles) {
    const geojson = loadJsonFileSync<{
      features: [Feature, Feature];
      properties?: { precision?: number };
    }>(path.join(falseDir, file));
    const [f1, f2] = geojson.features;
    const opts = geojson.properties;
    t.false(equal(f1, f2, opts), "[false-fs] " + file);
    t.false(equal(f2, f1, opts), "[false-fs-sym] " + file);
    t.true(equal(f1, f1, opts), "[false-fs-refl1] " + file);
    t.true(equal(f2, f2, opts), "[false-fs-refl2] " + file);
  }
  t.end();
});

test("turf-boolean-equal -- EQUAL-1 closed LineString and MultiLineString rotation/reversal", (t) => {
  const ring = lineString([
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 0],
  ]);
  const ringRev = lineString([
    [0, 0],
    [1, 1],
    [1, 0],
    [0, 0],
  ]);
  const ringRot = lineString([
    [1, 0],
    [1, 1],
    [0, 0],
    [1, 0],
  ]);
  const ringRevRot = lineString([
    [1, 0],
    [0, 0],
    [1, 1],
    [1, 0],
  ]);
  const ringOther = lineString([
    [0, 0],
    [2, 0],
    [1, 1],
    [0, 0],
  ]);

  t.true(equal(ring, ringRev), "reversed closed LineString");
  t.true(equal(ringRev, ring), "reversed closed LineString (sym)");
  t.true(equal(ring, ringRot), "rotated closed LineString");
  t.true(equal(ringRot, ring), "rotated closed LineString (sym)");
  t.true(equal(ring, ringRevRot), "reversed & rotated closed LineString");
  t.true(equal(ringRevRot, ring), "reversed & rotated closed LineString (sym)");
  t.false(equal(ring, ringOther), "distinct closed LineString");

  const mls1 = multiLineString([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
    ],
    [
      [10, 10],
      [12, 10],
    ],
  ]);
  const mls2 = multiLineString([
    [
      [12, 10],
      [10, 10],
    ],
    [
      [1, 0],
      [0, 0],
      [1, 1],
      [1, 0],
    ],
  ]);
  t.true(
    equal(mls1, mls2),
    "MultiLineString with closed rotated/reversed ring"
  );
  t.true(equal(mls2, mls1), "MultiLineString symmetry");

  const closedSeam = lineString([
    [5, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
    [5, 0],
  ]);
  const closedClean = lineString([
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ]);
  t.true(equal(closedSeam, closedClean), "closed LineString collinear seam");
  t.true(
    equal(closedSeam, closedClean, { precision: Infinity }),
    "closed LineString exact collinear seam at precision Infinity"
  );
  t.end();
});

test("turf-boolean-equal -- EQUAL-2 1-to-1 bipartite matching and symmetry", (t) => {
  const outer = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const outerCWRot = [
    [10, 10],
    [10, 0],
    [0, 0],
    [0, 10],
    [10, 10],
  ];
  const h1 = [
    [1, 1],
    [1, 3],
    [3, 3],
    [3, 1],
    [1, 1],
  ];
  const h1Close = [
    [1, 1],
    [1, 3],
    [3, 3],
    [3 + 1e-7, 1],
    [1, 1],
  ];
  const h1Rot = [
    [3, 3],
    [3, 1],
    [1, 1],
    [1, 3],
    [3, 3],
  ];
  const h2 = [
    [5, 5],
    [5, 8],
    [8, 8],
    [8, 5],
    [5, 5],
  ];
  const h2Rot = [
    [8, 8],
    [8, 5],
    [5, 5],
    [5, 8],
    [8, 8],
  ];

  t.true(
    equal(polygon([outer, h1, h2]), polygon([outerCWRot, h2Rot, h1Rot])),
    "polygon with permuted rotated/reversed holes"
  );
  t.false(
    equal(polygon([outer, h1]), polygon([h1, outer])),
    "swapped exterior ring and hole"
  );
  t.false(
    equal(polygon([outer, h1, h1]), polygon([outer, h1, h2])),
    "polygon [O, H1, H1] vs [O, H1, H2] AB"
  );
  t.false(
    equal(polygon([outer, h1, h2]), polygon([outer, h1, h1])),
    "polygon [O, H1, H1] vs [O, H1, H2] BA"
  );
  t.false(
    equal(polygon([outer, h1, h1Close]), polygon([outer, h1, h2])),
    "polygon [O, H1, H1+1e-7] vs [O, H1, H2] AB"
  );
  t.false(
    equal(polygon([outer, h1, h2]), polygon([outer, h1, h1Close])),
    "polygon [O, H1, H1+1e-7] vs [O, H1, H2] BA"
  );

  // MultiPoint bijection & Kuhn augmenting-path re-routing
  const mpA = multiPoint([
    [0, 0],
    [0, 1e-7],
  ]);
  const mpB = multiPoint([
    [0, 0],
    [100, 100],
  ]);
  t.false(equal(mpA, mpB), "MultiPoint near-dup vs distinct AB");
  t.false(equal(mpB, mpA), "MultiPoint near-dup vs distinct BA");

  const mpAug1 = multiPoint([
    [0, 0],
    [0, 8e-7],
  ]);
  const mpAug2 = multiPoint([
    [0, 0],
    [0, -8e-7],
  ]);
  t.true(equal(mpAug1, mpAug2), "MultiPoint augmenting-path match AB");
  t.true(equal(mpAug2, mpAug1), "MultiPoint augmenting-path match BA");

  // MultiLineString & MultiPolygon bijection
  const mlsDup = multiLineString([
    [
      [0, 0],
      [1, 1],
    ],
    [
      [0, 0],
      [1, 1],
    ],
  ]);
  const mlsDiff = multiLineString([
    [
      [0, 0],
      [1, 1],
    ],
    [
      [10, 10],
      [20, 20],
    ],
  ]);
  t.false(equal(mlsDup, mlsDiff), "MultiLineString [L1,L1] vs [L1,L2] AB");
  t.false(equal(mlsDiff, mlsDup), "MultiLineString [L1,L1] vs [L1,L2] BA");

  const sq2 = [
    [20, 20],
    [30, 20],
    [30, 30],
    [20, 30],
    [20, 20],
  ];
  const mpPolyDup = multiPolygon([[outer], [outer]]);
  const mpPolyDiff = multiPolygon([[outer], [sq2]]);
  t.false(equal(mpPolyDup, mpPolyDiff), "MultiPolygon [P1,P1] vs [P1,P2] AB");
  t.false(equal(mpPolyDiff, mpPolyDup), "MultiPolygon [P1,P1] vs [P1,P2] BA");

  t.end();
});

test("turf-boolean-equal -- EQUAL-3 all candidate starts and near-closed lines", (t) => {
  const pA = polygon([
    [
      [0, 0],
      [1e-7, 2e-7],
      [5, 0],
      [5, 5],
      [0, 5],
      [2e-7, 1e-7],
      [0, 0],
    ],
  ]);
  const pB = polygon([
    [
      [0, 0],
      [2e-7, 1e-7],
      [0, 5],
      [5, 5],
      [5, 0],
      [1e-7, 2e-7],
      [0, 0],
    ],
  ]);
  t.true(equal(pA, pB), "reversed polygon with p[1] ~ p[n-2] AB");
  t.true(equal(pB, pA), "reversed polygon with p[1] ~ p[n-2] BA");

  const openNear1 = lineString([
    [0, 0],
    [5, 0],
    [5, 5],
    [1e-7, 1e-7],
  ]);
  const openNear2 = lineString([
    [1e-7, 1e-7],
    [5, 5],
    [5, 0],
    [0, 0],
  ]);
  t.true(equal(openNear1, openNear2), "reversed near-closed LineString AB");
  t.true(equal(openNear2, openNear1), "reversed near-closed LineString BA");

  const rA = polygon([
    [
      [0, 0],
      [5, 0],
      [5, 5],
      [1e-7, 1e-7],
      [0, 5],
      [0, 0],
    ],
  ]);
  const rB = polygon([
    [
      [5, 0],
      [5, 5],
      [1e-7, 1e-7],
      [0, 5],
      [0, 0],
      [5, 0],
    ],
  ]);
  t.true(equal(rA, rB), "rotated polygon with 2 near-start vertices AB");
  t.true(equal(rB, rA), "rotated polygon with 2 near-start vertices BA");

  const qA = polygon([
    [
      [0, 0],
      [2, 0],
      [1, 1],
      [2, 2],
      [0, 2],
      [1, 1],
      [0, 0],
    ],
  ]);
  const qB = polygon([
    [
      [1, 1],
      [0, 0],
      [2, 0],
      [1, 1],
      [2, 2],
      [0, 2],
      [1, 1],
    ],
  ]);
  t.true(equal(qA, qB), "pinched ring rotated AB");
  t.true(equal(qB, qA), "pinched ring rotated BA");
  t.end();
});

test("turf-boolean-equal -- EQUAL-4 precision Infinity, 325, 0, NaN, and boundaries", (t) => {
  const p = point([1, 2]);
  t.true(equal(p, p, { precision: Infinity }), "precision Infinity reflexive");
  t.true(equal(p, p, { precision: 325 }), "precision 325 reflexive");
  t.false(
    equal(point([1, 2]), point([1 + 1e-15, 2]), { precision: Infinity }),
    "precision Infinity strict"
  );
  t.false(
    equal(point([1, 2]), point([1 + 1e-15, 2]), { precision: 325 }),
    "precision 325 strict"
  );
  t.true(
    equal(point([-0, -0]), point([0, 0]), { precision: Infinity }),
    "-0 equals +0 at precision Infinity"
  );
  t.true(
    equal(point([0, 0]), point([0.9, 0.9]), { precision: 0 }),
    "precision 0 accepts < 1"
  );
  t.false(
    equal(point([0, 0]), point([1, 0]), { precision: 0 }),
    "precision 0 rejects === 1"
  );
  t.false(
    equal(point([0, 0]), point([1e-6, 0]), { precision: 6 }),
    "precision 6 strict < 1e-6 boundary"
  );
  t.true(
    equal(point([0, 0]), point([5e-7, 0]), { precision: NaN }),
    "precision NaN resets to 6"
  );
  t.end();
});

test("turf-boolean-equal -- EQUAL-5 mixed Feature/Geometry and property equality", (t) => {
  const ptFeat = point([1, 2], { prop: "A" });
  const ptGeom: Geometry = { type: "Point", coordinates: [1, 2] };
  t.true(equal(ptFeat, ptGeom), "Feature<Point> vs raw Point");
  t.true(equal(ptGeom, ptFeat), "raw Point vs Feature<Point>");
  t.true(equal(poly1, poly1.geometry), "Feature<Polygon> vs raw Polygon");
  t.true(equal(poly1.geometry, poly1), "raw Polygon vs Feature<Polygon>");

  // Feature properties deep equality edge cases (HOLD EQUAL-9)
  t.true(
    equal(
      point([1, 2], { a: { b: [1, 2] } }),
      point([1, 2], { a: { b: [1, 2] } })
    ),
    "nested properties match"
  );
  t.true(
    equal(point([1, 2], { a: NaN }), point([1, 2], { a: NaN })),
    "NaN property value is reflexive"
  );
  t.false(
    equal(point([1, 2], { a: null }), point([1, 2], { a: {} })),
    "nested null vs {} property"
  );
  t.false(
    equal(point([1, 2], { x: undefined }), point([1, 2], { y: undefined })),
    "different keys with undefined values"
  );
  t.false(
    equal(point([1, 2], { a: [1, 2] }), point([1, 2], { a: { 0: 1, 1: 2 } })),
    "array vs plain object with numeric keys"
  );
  t.true(
    equal(
      {
        type: "Feature",
        properties: null,
        geometry: { type: "Point", coordinates: [1, 2] },
      },
      point([1, 2])
    ),
    "top-level null properties equals empty {}"
  );

  // Cycle-safe property equality
  const cyc1: Record<string, unknown> = { a: 1 };
  cyc1.self = cyc1;
  const cyc2: Record<string, unknown> = { a: 1 };
  cyc2.self = cyc2;
  const cyc3: Record<string, unknown> = { a: 2 };
  cyc3.self = cyc3;
  t.true(equal(point([1, 2], cyc1), point([1, 2], cyc2)), "equal cyclic props");
  t.false(
    equal(point([1, 2], cyc1), point([1, 2], cyc3)),
    "unequal cyclic props"
  );
  t.end();
});

test("turf-boolean-equal -- EQUAL-6 GeometryCollection, Feature(null), options:null, validation, frozen", (t) => {
  const gPt1 = point([0, 0]).geometry;
  const gPt2 = point([5, 5]).geometry;
  const gLine = lineString([
    [0, 0],
    [1, 1],
  ]).geometry;

  t.true(
    equal(geometryCollection([gPt1, gLine]), geometryCollection([gPt1, gLine])),
    "identical GeometryCollection"
  );
  t.true(
    equal(geometryCollection([gPt1, gLine]), geometryCollection([gLine, gPt1])),
    "reordered GeometryCollection"
  );
  t.false(
    equal(geometryCollection([gPt1, gPt1]), geometryCollection([gPt1, gPt2])),
    "GeometryCollection 1-to-1 bijection AB"
  );
  t.false(
    equal(geometryCollection([gPt1, gPt2]), geometryCollection([gPt1, gPt1])),
    "GeometryCollection 1-to-1 bijection BA"
  );
  t.true(
    equal(geometryCollection([]), geometryCollection([])),
    "empty GeometryCollection"
  );

  const nestedA = geometryCollection([
    geometryCollection([gPt1, gPt2]).geometry,
    gLine,
  ]);
  const nestedB = geometryCollection([
    gLine,
    geometryCollection([gPt2, gPt1]).geometry,
  ]);
  t.true(equal(nestedA, nestedB), "nested GeometryCollection");

  const gcNullA = {
    type: "GeometryCollection",
    geometries: [gPt1, null],
  };
  const gcNullB = {
    type: "GeometryCollection",
    geometries: [null, gPt1],
  };
  t.true(equalRaw(gcNullA, gcNullB), "GeometryCollection with null entries");

  // Feature(null)
  t.true(equal(feature(null), feature(null)), "Feature(null) vs Feature(null)");
  t.true(
    equal(feature(null, { a: 1 }), feature(null, { a: 1 })),
    "Feature(null) matching properties"
  );
  t.false(
    equal(feature(null, { a: 1 }), feature(null, { a: 2 })),
    "Feature(null) differing properties"
  );
  t.false(equal(feature(null), point([0, 0])), "Feature(null) vs Point");
  t.false(
    equal(feature(null), point([0, 0]).geometry),
    "Feature(null) vs raw Point"
  );

  // options: null & invalid inputs
  t.true(equalRaw(point([0, 0]), point([0, 0]), null), "options: null");
  t.throws(
    () => equalRaw(point([0, 0]), point([0, 0]), "bad"),
    /options must be an object/,
    "invalid string options throws"
  );
  t.throws(
    () => equalRaw(null, point([0, 0])),
    /feature1 is required/,
    "null feature1 throws"
  );
  t.throws(
    () => equalRaw(point([0, 0]), null),
    /feature2 is required/,
    "null feature2 throws"
  );
  t.throws(
    () =>
      equalRaw(
        { type: "Point", coordinates: [NaN, 0] },
        { type: "Point", coordinates: [NaN, 0] }
      ),
    /finite/,
    "NaN raw coordinates throw"
  );
  t.throws(
    () =>
      equalRaw(
        { type: "Point", coordinates: [Infinity, 0] },
        { type: "Point", coordinates: [Infinity, 0] }
      ),
    /finite/,
    "Infinity raw coordinates throw"
  );

  // Deep-frozen inputs must never be mutated or throw
  const frozenPoly = deepFreeze(
    polygon([
      [
        [0, 0],
        [0.1, 0.3],
        [0.3, 0.9],
        [0.3, 2],
        [0, 2],
        [0, 0],
      ],
    ])
  );
  const frozenOpts = deepFreeze({ precision: 6 });
  t.true(
    equal(frozenPoly, frozenPoly, frozenOpts),
    "deep-frozen inputs do not throw"
  );
  t.end();
});

test("turf-boolean-equal -- EQUAL-7 precision-aligned collinearity and HOLD EQUAL-8/10", (t) => {
  t.true(
    equal(
      lineString([
        [0, 0],
        [0.1, 0.3],
        [0.3, 0.9],
      ]),
      lineString([
        [0, 0],
        [0.3, 0.9],
      ])
    ),
    "decimal collinear (0,0)-(0.1,0.3)-(0.3,0.9)"
  );
  t.true(
    equal(
      lineString([
        [0, 0],
        [0.1, 0.7],
        [0.3, 2.1],
      ]),
      lineString([
        [0, 0],
        [0.3, 2.1],
      ])
    ),
    "decimal collinear (0,0)-(0.1,0.7)-(0.3,2.1)"
  );
  t.true(
    equal(
      lineString([
        [0, 0],
        [1, 1e-8],
        [2, 0],
      ]),
      lineString([
        [0, 0],
        [2, 0],
      ]),
      { precision: 6 }
    ),
    "near-collinear 1e-8 equal at precision 6"
  );
  t.false(
    equal(
      lineString([
        [0, 0],
        [1, 1e-8],
        [2, 0],
      ]),
      lineString([
        [0, 0],
        [2, 0],
      ]),
      { precision: 9 }
    ),
    "near-collinear 1e-8 NOT equal at precision 9"
  );

  // Decimal collinear vertex at Polygon seam
  const decPolySeam = polygon([
    [
      [0.1, 0.3],
      [0.3, 0.9],
      [0.3, 2],
      [0, 2],
      [0, 0],
      [0.1, 0.3],
    ],
  ]);
  const decPolyClean = polygon([
    [
      [0, 0],
      [0.3, 0.9],
      [0.3, 2],
      [0, 2],
      [0, 0],
    ],
  ]);
  t.true(
    equal(decPolySeam, decPolyClean),
    "polygon decimal collinear midpoint at seam"
  );

  // Tiny valid polygon stays valid (>= 4 positions)
  const tinyTri = polygon([
    [
      [0, 0],
      [1e-7, 0],
      [0, 1e-7],
      [0, 0],
    ],
  ]);
  t.true(equal(tinyTri, tinyTri), "tiny triangle remains valid and reflexive");

  // Gradual curve deviating > tol overall must not collapse to chord
  const curve = lineString([
    [0, 0],
    [1, 6e-7],
    [2, 1.5e-6],
    [3, 6e-7],
    [4, 0],
  ]);
  const chord = lineString([
    [0, 0],
    [4, 0],
  ]);
  t.false(
    equal(curve, chord, { precision: 6 }),
    "gradual curve deviating > tol does not collapse to chord"
  );
  t.true(
    equal(curve, lineString(curve.geometry.coordinates.slice().reverse()), {
      precision: 6,
    }),
    "gradual curve equals its own reversal"
  );

  // HOLD EQUAL-8: 3D Z comparison and Z-spike preservation
  t.false(
    equal(point([0, 0, 10]), point([0, 0, 20])),
    "HOLD EQUAL-8: 3D different Z"
  );
  t.false(equal(point([0, 0, 0]), point([0, 0])), "HOLD EQUAL-8: 3D vs 2D");
  t.false(
    equal(
      lineString([
        [0, 0, 0],
        [1, 1 + 1e-8, 100],
        [2, 2, 0],
      ]),
      lineString([
        [0, 0, 0],
        [2, 2, 0],
      ])
    ),
    "HOLD EQUAL-8: near-collinear XY with Z-spike is preserved"
  );
  t.true(
    equal(
      lineString([
        [0, 0, 0],
        [0.1, 0.3, 1],
        [0.3, 0.9, 3],
      ]),
      lineString([
        [0, 0, 0],
        [0.3, 0.9, 3],
      ])
    ),
    "3D collinear decimal midpoint drops when Z is also collinear"
  );

  // HOLD EQUAL-10: same-type planar coordinate equality
  t.false(
    equal(
      lineString([
        [0, 0],
        [2, 0],
        [1, 0],
      ]),
      lineString([
        [0, 0],
        [2, 0],
      ])
    ),
    "HOLD EQUAL-10: backtracking LineString"
  );
  t.false(
    equal(point([180, 0]), point([-180, 0])),
    "HOLD EQUAL-10: antimeridian distinct coordinates"
  );
  t.end();
});

function makeCircleRing(
  center: [number, number],
  radiusKm: number,
  steps: number
): number[][] {
  const lon1 = degreesToRadians(center[0]);
  const lat1 = degreesToRadians(center[1]);
  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const rad = lengthToRadians(radiusKm, "kilometers");
  const sinRad = Math.sin(rad);
  const cosRad = Math.cos(rad);
  const coords: number[][] = [];
  for (let i = 0; i < steps; i++) {
    const brg = degreesToRadians((i * -360) / steps);
    const sinBrg = Math.sin(brg);
    const cosBrg = Math.cos(brg);
    const sinLat2 = sinLat1 * cosRad + cosLat1 * sinRad * cosBrg;
    const lat2 = Math.asin(sinLat2 > 1 ? 1 : sinLat2 < -1 ? -1 : sinLat2);
    const lon2 =
      lon1 +
      Math.atan2(sinBrg * sinRad, cosLat1 * cosRad - sinLat1 * sinRad * cosBrg);
    coords.push([radiansToDegrees(lon2), radiansToDegrees(lat2)]);
  }
  coords.push(coords[0].slice());
  return coords;
}

function truncateRingOrLine(coords: number[][], precision: number): number[][] {
  const factor = Math.pow(10, precision);
  return coords.map((p) =>
    p.map((v) => {
      const r = Math.round(v * factor) / factor;
      return r === 0 ? 0 : r;
    })
  );
}

function makeCircularArc(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  spanDeg: number,
  count: number
): number[][] {
  const coords: number[][] = [];
  for (let i = 0; i < count; i++) {
    const a = ((startDeg + (spanDeg * i) / (count - 1)) * Math.PI) / 180;
    coords.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
  }
  return coords;
}

function makeRegularRing(
  cx: number,
  cy: number,
  radius: number,
  sides: number
): number[][] {
  const coords: number[][] = [];
  for (let i = 0; i < sides; i++) {
    const a = (2 * Math.PI * i) / sides;
    coords.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
  }
  coords.push(coords[0].slice());
  return coords;
}

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("turf-boolean-equal -- R2 smooth circles, truncate, jitter, road arcs, and phase-flip", (t) => {
  // Exact Blocker #1 repro: 20m circle vs truncate(7) at default precision 6
  const c20m = polygon([makeCircleRing([-75.343, 39.984], 0.02, 64)]);
  const c20mTrunc = polygon([
    truncateRingOrLine(c20m.geometry.coordinates[0], 7),
  ]);
  t.true(equal(c20m, c20mTrunc), "20m circle vs truncate(7) AB");
  t.true(equal(c20mTrunc, c20m), "20m circle vs truncate(7) BA");

  // Grid across radii (5m..10km) and steps (32..256) with precision 6..8 vs truncate(prec + 1)
  const circleGrid: Array<[number, number, number]> = [
    [0.005, 32, 6],
    [0.005, 64, 6],
    [0.005, 256, 7],
    [0.02, 32, 5],
    [0.02, 64, 6],
    [0.02, 128, 6],
    [0.1, 64, 5],
    [0.1, 128, 5],
    [0.1, 256, 6],
    [0.5, 128, 5],
    [0.5, 256, 5],
    [2, 128, 6],
    [10, 256, 6],
  ];
  for (const [radiusKm, steps, prec] of circleGrid) {
    const baseRing = makeCircleRing([-75.343, 39.984], radiusKm, steps);
    const truncRing = truncateRingOrLine(baseRing, prec + 1);
    const p1 = polygon([baseRing]);
    const p2 = polygon([truncRing]);
    t.true(
      equal(p1, p2, { precision: prec }),
      `circle r=${radiusKm}km steps=${steps} prec=${prec} AB`
    );
    t.true(
      equal(p2, p1, { precision: prec }),
      `circle r=${radiusKm}km steps=${steps} prec=${prec} BA`
    );
  }

  // Jittered circles (+/- 5e-8 << 1e-6) across radii & steps at default precision 6
  const rng = mulberry32(424242);
  for (const radiusKm of [0.005, 0.02, 0.1, 1]) {
    for (const steps of [32, 64, 128]) {
      const baseRing = makeCircleRing([-75.343, 39.984], radiusKm, steps);
      const jittered = baseRing
        .slice(0, -1)
        .map(([x, y]) => [
          x + (rng() * 2 - 1) * 5e-8,
          y + (rng() * 2 - 1) * 5e-8,
        ]);
      jittered.push(jittered[0].slice());
      const p1 = polygon([baseRing]);
      const p2 = polygon([jittered]);
      t.true(
        equal(p1, p2),
        `jittered circle r=${radiusKm}km steps=${steps} AB`
      );
      t.true(
        equal(p2, p1),
        `jittered circle r=${radiusKm}km steps=${steps} BA`
      );
    }
  }

  // Smooth open circular road arcs vs truncate(7) at default precision 6
  const arcConfigs: Array<[number, number, number]> = [
    [0.005, 128, 60],
    [0.05, 200, 60],
  ];
  for (const [r, count, span] of arcConfigs) {
    const arc = makeCircularArc(-75.343, 39.984, r, 15, span, count);
    const arcTrunc = truncateRingOrLine(arc, 7);
    const l1 = lineString(arc);
    const l2 = lineString(arcTrunc);
    const l2Rev = lineString(arcTrunc.slice().reverse());
    t.true(equal(l1, l2), `road arc R=${r} n=${count} vs truncate(7) AB`);
    t.true(equal(l2, l1), `road arc R=${r} n=${count} vs truncate(7) BA`);
    t.true(equal(l1, l2Rev), `road arc R=${r} n=${count} reversed AB`);
    t.true(equal(l2Rev, l1), `road arc R=${r} n=${count} reversed BA`);
  }

  // Symmetric 64-gon with -1e-12 single-vertex min-X phase flip
  const phaseConfigs: Array<[number, number]> = [
    [1, 2],
    [0.0001, 6],
  ];
  for (const [r, prec] of phaseConfigs) {
    const ring1 = makeRegularRing(0, 0, r, 64);
    const ring2 = ring1.map((p) => p.slice());
    // Shift opposite vertex slightly negative in X to flip min-X canonical start
    ring2[32][0] -= 1e-12;
    const p1 = polygon([ring1]);
    const p2 = polygon([ring2]);
    t.true(
      equal(p1, p2, { precision: prec }),
      `64-gon phase-flip R=${r} prec=${prec} AB`
    );
    t.true(
      equal(p2, p1, { precision: prec }),
      `64-gon phase-flip R=${r} prec=${prec} BA`
    );
  }

  // Closed LineString with decimal collinear vertex at seam (Tier 2 ULP cleanup)
  const closedDecSeam = lineString([
    [0.1, 0.3],
    [0.3, 0.9],
    [0.3, 2],
    [0, 2],
    [0, 0],
    [0.1, 0.3],
  ]);
  const closedDecClean = lineString([
    [0, 0],
    [0.3, 0.9],
    [0.3, 2],
    [0, 2],
    [0, 0],
  ]);
  t.true(
    equal(closedDecSeam, closedDecClean),
    "closed LineString decimal collinear seam AB"
  );
  t.true(
    equal(closedDecClean, closedDecSeam),
    "closed LineString decimal collinear seam BA"
  );
  t.end();
});

test("turf-boolean-equal -- R2 cumulative seam-drift prevention in cleanRingTol", (t) => {
  const quad = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);

  // Exact Blocker #2 pop-direction repro: pts[4] deviates 1.5966e-6 (1.60x tol)
  // from edge (0,10)-(0,0), while pts[4] is < 1e-6 from (0,10)-(0.95e-6,2.5)
  // and pts[5] is < 1e-6 from (0,10)-(0,0).
  const popDrift = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [1.5966e-6, 5],
      [0.95e-6, 2.5],
      [0, 0],
    ],
  ]);
  t.false(
    equal(popDrift, quad, { precision: 6 }),
    "Blocker #2 pop-direction seam drift (1.60x tol) rejected AB"
  );
  t.false(
    equal(quad, popDrift, { precision: 6 }),
    "Blocker #2 pop-direction seam drift (1.60x tol) rejected BA"
  );

  // Complementary shift-direction repro across lex-min vertex open[0]=[0,2]:
  // open[1]=[0.05e-6,6] deviates 1.35e-6 (> tol) from chord ([0.5e-6,0], [2.0e-6,10]).
  const shiftDrift = polygon([
    [
      [0, 2],
      [0.05e-6, 6],
      [2.0e-6, 10],
      [10, 10],
      [10, 0],
      [0.5e-6, 0],
      [0, 2],
    ],
  ]);
  const shiftQuad = polygon([
    [
      [0.5e-6, 0],
      [2.0e-6, 10],
      [10, 10],
      [10, 0],
      [0.5e-6, 0],
    ],
  ]);
  t.false(
    equal(shiftDrift, shiftQuad, { precision: 6 }),
    "shift-direction seam drift (1.35x tol) rejected AB"
  );
  t.false(
    equal(shiftQuad, shiftDrift, { precision: 6 }),
    "shift-direction seam drift (1.35x tol) rejected BA"
  );

  // Randomized seam-drift invariant fuzz (100 cases): bowed edges near seam with
  // peak deviation > tol must NEVER collapse to the chord quad.
  const rng = mulberry32(991122);
  let violations = 0;
  for (let i = 0; i < 100; i++) {
    const peak = (1.15 + rng() * 1.35) * 1e-6; // 1.15x..2.50x tol
    const shoulder = (0.7 + rng() * 0.28) * 1e-6; // < tol
    const midY = 4 + rng() * 2;
    const lowY = 1.5 + rng() * 1.5;
    const ring: number[][] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [peak, midY],
      [shoulder, lowY],
      [0, 0],
    ];
    const open = ring.slice(0, -1);
    const rot = Math.floor(rng() * open.length);
    const rotated = open.slice(rot).concat(open.slice(0, rot));
    if (rng() < 0.5) rotated.reverse();
    rotated.push(rotated[0].slice());
    const pBowed = polygon([rotated]);
    if (
      equal(pBowed, quad, { precision: 6 }) ||
      equal(quad, pBowed, { precision: 6 }) ||
      !equal(pBowed, polygon([ring]), { precision: 6 })
    ) {
      violations++;
    }
  }
  t.equal(violations, 0, "0/100 randomized seam-drift invariant violations");
  t.end();
});

test("turf-boolean-equal -- C92-F1 3D/4D Z/M spike preservation and rotation invariance", (t) => {
  const l3dInt = lineString([
    [0, 0, 0],
    [5, 0, 100],
    [10, 0, 0],
    [10, 10, 0],
    [0, 10, 0],
    [0, 0, 0],
  ]);
  const l3dSeam = lineString([
    [5, 0, 100],
    [10, 0, 0],
    [10, 10, 0],
    [0, 10, 0],
    [0, 0, 0],
    [5, 0, 100],
  ]);
  const l3dFlat = lineString([
    [0, 0, 0],
    [10, 0, 0],
    [10, 10, 0],
    [0, 10, 0],
    [0, 0, 0],
  ]);

  t.true(
    equal(l3dInt, l3dSeam),
    "closed 3D LineString Z-spike rotation invariance (default)"
  );
  t.true(
    equal(l3dSeam, l3dInt),
    "closed 3D LineString Z-spike rotation invariance (default sym)"
  );
  t.true(
    equal(l3dInt, l3dSeam, { precision: Infinity }),
    "closed 3D LineString Z-spike rotation invariance (precision Infinity)"
  );
  t.false(
    equal(l3dInt, l3dFlat, { precision: Infinity }),
    "closed 3D LineString Z-spike vs flat (precision Infinity)"
  );
  t.false(
    equal(l3dInt, l3dFlat),
    "closed 3D LineString Z-spike vs flat (default)"
  );
  t.false(
    equal(
      lineString([
        [0, 0, 0],
        [1, 1, 100],
        [2, 2, 0],
      ]),
      lineString([
        [0, 0, 0],
        [2, 2, 0],
      ])
    ),
    "open 3D LineString exact-XY-collinear Z-spike preserved"
  );

  const polySpikeInt = polygon([
    [
      [0, 0, 0],
      [5, 0, 100],
      [10, 0, 0],
      [10, 10, 0],
      [0, 10, 0],
      [0, 0, 0],
    ],
  ]);
  const polySpikeSeam = polygon([
    [
      [5, 0, 100],
      [10, 0, 0],
      [10, 10, 0],
      [0, 10, 0],
      [0, 0, 0],
      [5, 0, 100],
    ],
  ]);
  const polyFlat = polygon([
    [
      [0, 0, 0],
      [10, 0, 0],
      [10, 10, 0],
      [0, 10, 0],
      [0, 0, 0],
    ],
  ]);
  t.true(
    equal(polySpikeInt, polySpikeSeam, { precision: Infinity }),
    "3D Polygon Z-spike interior vs seam (precision Infinity)"
  );
  t.false(
    equal(polySpikeInt, polyFlat, { precision: Infinity }),
    "3D Polygon exact-XY-collinear Z-spike vs flat (precision Infinity)"
  );
  t.false(
    equal(polySpikeSeam, polyFlat),
    "3D Polygon Z-spike at seam vs flat (default)"
  );

  // Genuinely 3D-collinear midpoints still collapse (interior & seam)
  t.true(
    equal(
      lineString([
        [0, 0, 0],
        [5, 0, 50],
        [10, 0, 100],
      ]),
      lineString([
        [0, 0, 0],
        [10, 0, 100],
      ]),
      { precision: Infinity }
    ),
    "exact 3D-collinear LineString midpoint drops at precision Infinity"
  );
  const poly3dColSeam = polygon([
    [
      [5, 0, 50],
      [10, 0, 100],
      [10, 10, 100],
      [0, 10, 0],
      [0, 0, 0],
      [5, 0, 50],
    ],
  ]);
  const poly3dClean = polygon([
    [
      [0, 0, 0],
      [10, 0, 100],
      [10, 10, 100],
      [0, 10, 0],
      [0, 0, 0],
    ],
  ]);
  t.true(
    equal(poly3dColSeam, poly3dClean, { precision: Infinity }),
    "exact 3D-collinear Polygon seam vertex drops at precision Infinity"
  );

  // 4D M-spike preservation and 4D exact collinear drop
  t.false(
    equal(
      lineString([
        [0, 0, 0, 10],
        [5, 0, 50, 999],
        [10, 0, 100, 20],
      ]),
      lineString([
        [0, 0, 0, 10],
        [10, 0, 100, 20],
      ]),
      { precision: Infinity }
    ),
    "4D M-spike on XY+Z-collinear segment preserved"
  );
  t.true(
    equal(
      lineString([
        [0, 0, 0, 10],
        [5, 0, 50, 15],
        [10, 0, 100, 20],
      ]),
      lineString([
        [0, 0, 0, 10],
        [10, 0, 100, 20],
      ]),
      { precision: Infinity }
    ),
    "4D exact collinear midpoint drops at precision Infinity"
  );

  // 3D MultiPoint preserves distinct Z coordinates
  t.false(
    equal(
      multiPoint([
        [0, 0, 10],
        [0, 0, 20],
      ]),
      multiPoint([[0, 0, 10]])
    ),
    "3D MultiPoint does not drop distinct Z at same XY"
  );
  t.true(
    equal(
      multiPoint([
        [0, 0, 10],
        [0, 0, 20],
      ]),
      multiPoint([
        [0, 0, 20],
        [0, 0, 10],
      ])
    ),
    "3D MultiPoint reordered distinct Z equals"
  );

  // Mixed-dimension vertices are never dropped as collinear
  t.false(
    equal(
      lineString([
        [0, 0, 0],
        [5, 0],
        [10, 0, 0],
      ]),
      lineString([
        [0, 0, 0],
        [10, 0, 0],
      ]),
      { precision: Infinity }
    ),
    "mixed-dimension 2D vertex inside 3D LineString preserved"
  );

  // Vertical 3D collinear vs backtracking & directional symmetry on 1/3
  t.true(
    equal(
      lineString([
        [0, 0, 0],
        [0, 0, 50],
        [0, 0, 100],
      ]),
      lineString([
        [0, 0, 0],
        [0, 0, 100],
      ]),
      { precision: Infinity }
    ),
    "vertical 3D collinear midpoint drops"
  );
  t.false(
    equal(
      lineString([
        [0, 0, 0],
        [0, 0, 100],
        [0, 0, 50],
      ]),
      lineString([
        [0, 0, 0],
        [0, 0, 50],
      ]),
      { precision: Infinity }
    ),
    "vertical 3D backtracking preserved"
  );
  const thirdFwd = lineString([
    [0, 0, 0],
    [1, 0, 1 / 3],
    [3, 0, 1],
  ]);
  const thirdRev = lineString([
    [3, 0, 1],
    [1, 0, 1 / 3],
    [0, 0, 0],
  ]);
  const thirdShort = lineString([
    [0, 0, 0],
    [3, 0, 1],
  ]);
  t.equal(
    equal(thirdFwd, thirdShort, { precision: Infinity }),
    equal(thirdRev, thirdShort, { precision: Infinity }),
    "directional symmetry for non-dyadic 1/3 Z at precision Infinity"
  );
  t.true(
    equal(thirdFwd, thirdShort, { precision: 6 }),
    "1/3 Z collapses at precision 6 (fwd)"
  );
  t.true(
    equal(thirdRev, thirdShort, { precision: 6 }),
    "1/3 Z collapses at precision 6 (rev)"
  );

  // Validation parity & frozen 3D inputs
  t.throws(
    () =>
      equalRaw(
        {
          type: "LineString",
          coordinates: [
            [0, 0, 0],
            [1, 1, NaN],
            [2, 2, 0],
          ],
        },
        {
          type: "LineString",
          coordinates: [
            [0, 0, 0],
            [2, 2, 0],
          ],
        }
      ),
    /finite/,
    "3D NaN Z throws"
  );
  t.throws(
    () =>
      equalRaw(
        {
          type: "Polygon",
          coordinates: [
            [
              [0, 0, 0],
              [10, 0, 0],
              [10, 10, 0],
              [0, 10, 0],
              [0, 0, 50],
            ],
          ],
        },
        polyFlat
      ),
    /first and last points not equal/,
    "3D polygon mismatched closing Z throws"
  );
  const frozen3d = deepFreeze(
    polygon([
      [
        [0, 0, 0],
        [5, 0, 100],
        [10, 0, 0],
        [10, 10, 0],
        [0, 10, 0],
        [0, 0, 0],
      ],
    ])
  );
  t.true(
    equal(frozen3d, polySpikeSeam, { precision: Infinity }),
    "deep-frozen 3D polygon equals rotated seam copy"
  );

  // Randomized 3D/4D closed LineString & Polygon rotation/reversal/symmetry fuzz
  const rng = mulberry32(20261201);
  let fuzzViolations = 0;
  for (let i = 0; i < 100; i++) {
    const is4D = i % 3 === 0;
    const z0 = Math.floor(rng() * 50) - 25;
    const z1 = Math.floor(rng() * 50) - 25;
    const z2 = Math.floor(rng() * 50) - 25;
    const z3 = Math.floor(rng() * 50) - 25;
    const spikeDelta = (rng() < 0.5 ? 1 : -1) * (10 + Math.floor(rng() * 90));
    const mk = (x: number, y: number, z: number, m: number): number[] =>
      is4D ? [x, y, z, m] : [x, y, z];
    const c0 = mk(0, 0, z0, 10);
    const c1 = mk(10, 0, z1, 20);
    const c2 = mk(10, 10, z2, 30);
    const c3 = mk(0, 10, z3, 40);
    const colMid = mk(10, 5, (z1 + z2) / 2, 25);
    const spike = mk(5, 0, (z0 + z1) / 2 + spikeDelta, 15);
    const openBase = [c0, spike, c1, colMid, c2, c3];
    const rot = Math.floor(rng() * openBase.length);
    const rotated = openBase.slice(rot).concat(openBase.slice(0, rot));
    if (rng() < 0.5) rotated.reverse();
    rotated.push(rotated[0].slice());
    const expected = [c0, spike, c1, c2, c3, c0.slice()];
    const flat = [c0, c1, c2, c3, c0.slice()];
    const opts = i % 2 === 0 ? { precision: Infinity } : { precision: 6 };
    if (
      !equal(lineString(rotated), lineString(expected), opts) ||
      !equal(lineString(expected), lineString(rotated), opts) ||
      equal(lineString(rotated), lineString(flat), opts) ||
      !equal(polygon([rotated]), polygon([expected]), opts) ||
      !equal(polygon([expected]), polygon([rotated]), opts) ||
      equal(polygon([rotated]), polygon([flat]), opts)
    ) {
      fuzzViolations++;
    }
  }
  t.equal(
    fuzzViolations,
    0,
    "0/100 randomized 3D/4D rotation/reversal/symmetry violations"
  );
  t.end();
});

test("turf-boolean-equal -- C92-F2 open near-closed LineString endpoint checking and symmetry", (t) => {
  const nc1 = lineString([
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [9e-7, 0],
  ]);
  const nc1Rev = lineString([
    [9e-7, 0],
    [0, 10],
    [10, 10],
    [10, 0],
    [0, 0],
  ]);
  const nc2 = lineString([
    [-9e-7, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [-9e-7, 0],
  ]);

  t.false(
    equal(nc1, nc2, { precision: 6 }),
    "open near-closed nc1 != closed nc2 when end diff >= tol (AB)"
  );
  t.false(
    equal(nc2, nc1, { precision: 6 }),
    "open near-closed nc1 != closed nc2 when end diff >= tol (BA)"
  );
  t.false(
    equal(nc1Rev, nc2, { precision: 6 }),
    "reversed open near-closed nc1_rev != closed nc2 (AB)"
  );
  t.false(
    equal(nc2, nc1Rev, { precision: 6 }),
    "reversed open near-closed nc1_rev != closed nc2 (BA)"
  );
  t.true(
    equal(nc1, nc1Rev, { precision: 6 }),
    "open near-closed LineString equals its own reversal"
  );

  const ncOpenB = lineString([
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [-9e-7, 0],
  ]);
  t.false(
    equal(nc1, ncOpenB, { precision: 6 }),
    "two open near-closed LineStrings with endpoint diff 1.8e-6 >= tol"
  );

  const closedRing = lineString([
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ]);
  const openSameSeam = lineString([
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [1e-7, 0],
  ]);
  const openRotatedGap = lineString([
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
    [10 + 1e-7, 0],
  ]);
  t.true(
    equal(closedRing, openSameSeam, { precision: 6 }),
    "same-seam open near-closed within tol matches closed"
  );
  t.true(
    equal(
      closedRing,
      lineString(openSameSeam.geometry.coordinates.slice().reverse()),
      { precision: 6 }
    ),
    "reversed same-seam open near-closed within tol matches closed"
  );
  t.false(
    equal(closedRing, openRotatedGap, { precision: 6 }),
    "open near-closed path is not rotation-invariant like a closed ring"
  );

  // Randomized near-closed open LineString reversal/symmetry fuzz
  const rng = mulberry32(77665544);
  let violations = 0;
  for (let i = 0; i < 100; i++) {
    const tol = 1e-6;
    const exceed = i % 2 === 0;
    const gap = exceed
      ? (0.55 + rng() * 0.4) * tol
      : (0.1 + rng() * 0.35) * tol;
    const end2 = exceed ? -gap : (rng() * 2 - 1) * 0.35 * tol;
    const p1 = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [gap, 0],
    ];
    const p2 =
      i % 4 < 2
        ? [
            [end2, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [end2, 0],
          ]
        : [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [end2, 0],
          ];
    const l1 = lineString(p1);
    const l1Rev = lineString(p1.slice().reverse());
    const l2 = lineString(p2);
    const expected =
      Math.abs(p1[0][0] - p2[0][0]) < tol &&
      Math.abs(p1[4][0] - p2[4][0]) < tol;
    if (
      equal(l1, l2, { precision: 6 }) !== expected ||
      equal(l2, l1, { precision: 6 }) !== expected ||
      equal(l1Rev, l2, { precision: 6 }) !== expected ||
      !equal(l1, l1Rev, { precision: 6 })
    ) {
      violations++;
    }
  }
  t.equal(
    violations,
    0,
    "0/100 randomized near-closed open LineString symmetry violations"
  );
  t.end();
});

function transformCoords(
  coords: number[][],
  fn: (pos: number[]) => number[]
): number[][] {
  return coords.map(fn);
}

function pointToSegmentDistND(p: number[], a: number[], b: number[]): number {
  const dim = a.length;
  let lenSq = 0;
  let dot = 0;
  for (let k = 0; k < dim; k++) {
    const dk = b[k] - a[k];
    lenSq += dk * dk;
    dot += (p[k] - a[k]) * dk;
  }
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, dot / lenSq));
  let distSq = 0;
  for (let k = 0; k < dim; k++) {
    const r = p[k] - (a[k] + t * (b[k] - a[k]));
    distSq += r * r;
  }
  return Math.sqrt(distSq);
}

function vertexHausdorffDist(p: number[][], q: number[][]): number {
  let maxD = 0;
  for (let i = 0; i < p.length; i++) {
    let minD = Infinity;
    for (let j = 0; j < q.length - 1; j++) {
      const d = pointToSegmentDistND(p[i], q[j], q[j + 1]);
      if (d < minD) minD = d;
    }
    if (minD > maxD) maxD = minD;
  }
  for (let i = 0; i < q.length; i++) {
    let minD = Infinity;
    for (let j = 0; j < p.length - 1; j++) {
      const d = pointToSegmentDistND(q[i], p[j], p[j + 1]);
      if (d < minD) minD = d;
    }
    if (minD > maxD) maxD = minD;
  }
  return maxD;
}

test("turf-boolean-equal -- F4 strict tolerance bound and reflection/rotation invariance", (t) => {
  const tol = 1e-6;

  // Repro 4A: 2.97x, 1.5x, 1.01x, 1.001x tol stacking must all be rejected (Line & Polygon)
  for (const mult of [2.97, 1.5, 1.01, 1.001]) {
    const shift = (mult / 3) * tol;
    const l1 = lineString([
      [0, 0],
      [5, shift],
      [10, 0],
    ]);
    const l2 = lineString([
      [0, -shift],
      [5, -2 * shift],
      [10, -shift],
    ]);
    t.false(
      equal(l1, l2, { precision: 6 }),
      `F4A Line ${mult}x tol stacking rejected AB`
    );
    t.false(
      equal(l2, l1, { precision: 6 }),
      `F4A Line ${mult}x tol stacking rejected BA`
    );

    const p1 = polygon([
      [
        [0, 0],
        [5, shift],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ]);
    const p2 = polygon([
      [
        [0, -shift],
        [5, -2 * shift],
        [10, -shift],
        [10, 10],
        [0, 10],
        [0, -shift],
      ],
    ]);
    t.false(
      equal(p1, p2, { precision: 6 }),
      `F4A Polygon ${mult}x tol stacking rejected AB`
    );
    t.false(
      equal(p2, p1, { precision: 6 }),
      `F4A Polygon ${mult}x tol stacking rejected BA`
    );
  }

  // Positive control: total separation 0.96x tol < tol is accepted
  const sPos = 0.32e-6;
  t.true(
    equal(
      lineString([
        [0, 0],
        [5, sPos],
        [10, 0],
      ]),
      lineString([
        [0, -sPos],
        [5, -2 * sPos],
        [10, -sPos],
      ]),
      { precision: 6 }
    ),
    "F4A positive control 0.96x tol accepted"
  );
  t.false(
    equal(
      lineString([
        [0, 0],
        [5, tol],
        [10, 0],
      ]),
      lineString([
        [0, 0],
        [10, 0],
      ]),
      { precision: 6 }
    ),
    "F4 exact 1.0x tol boundary rejected"
  );

  // Repro 4B: non-monotonic intermediate vertices must be reflection, rotation, and reversal invariant
  const qACoords = [
    [0, 0],
    [5, 1.15e-6],
    [6, 0.35e-6],
    [10, 2.2e-6],
  ];
  const qBCoords = [
    [0, 0],
    [10, 2.2e-6],
  ];
  const pACoords = [
    [0, 0],
    [5, 1.5e-6],
    [6, 0.5e-6],
    [10, 2.2e-6],
  ];
  const pBCoords = [
    [0, 0],
    [10, 2.2e-6],
  ];

  const transforms: Array<[string, (pos: number[]) => number[]]> = [
    ["identity", (p) => [p[0], p[1]]],
    ["reflectX", (p) => [-p[0], p[1]]],
    ["reflectY", (p) => [p[0], -p[1]]],
    ["swapXY", (p) => [p[1], p[0]]],
    [
      "rotate37deg",
      (p) => {
        const a = (37 * Math.PI) / 180;
        const c = Math.cos(a);
        const s = Math.sin(a);
        return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
      },
    ],
    [
      "rotate143deg",
      (p) => {
        const a = (143 * Math.PI) / 180;
        const c = Math.cos(a);
        const s = Math.sin(a);
        return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
      },
    ],
  ];

  for (const [label, fn] of transforms) {
    const qa = lineString(transformCoords(qACoords, fn));
    const qb = lineString(transformCoords(qBCoords, fn));
    const pa = lineString(transformCoords(pACoords, fn));
    const pb = lineString(transformCoords(pBCoords, fn));
    t.true(equal(qa, qb, { precision: 6 }), `F4B qA vs qB (${label}) AB`);
    t.true(equal(qb, qa, { precision: 6 }), `F4B qA vs qB (${label}) BA`);
    t.true(equal(pa, pb, { precision: 6 }), `F4B pA vs pB (${label}) AB`);
    t.true(equal(pb, pa, { precision: 6 }), `F4B pA vs pB (${label}) BA`);
  }

  // Polygon analogue of F4B under reflection
  const poly4BA = [...pACoords, [10, 10], [0, 10], [0, 0]];
  const poly4BB = [...pBCoords, [10, 10], [0, 10], [0, 0]];
  t.true(
    equal(polygon([poly4BA]), polygon([poly4BB]), { precision: 6 }),
    "F4B Polygon pA vs pB"
  );
  t.true(
    equal(
      polygon([transformCoords(poly4BA, (p) => [-p[0], p[1]])]),
      polygon([transformCoords(poly4BB, (p) => [-p[0], p[1]])]),
      { precision: 6 }
    ),
    "F4B Polygon pA vs pB reflectX"
  );

  // Mutual different extra vertices on both curves & different mid-edge seams on both rings
  t.true(
    equal(
      lineString([
        [0, 0],
        [3, 0.2e-6],
        [10, 0],
      ]),
      lineString([
        [0, 0],
        [7, -0.2e-6],
        [10, 0],
      ]),
      { precision: 6 }
    ),
    "F4 extra vertices at distinct positions on both open lines"
  );
  const seamRing1 = [
    [3, 0.2e-6],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
    [3, 0.2e-6],
  ];
  const seamRing2 = [
    [7, -0.2e-6],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
    [7, -0.2e-6],
  ];
  t.true(
    equal(polygon([seamRing1]), polygon([seamRing2]), { precision: 6 }),
    "F4 distinct mid-edge seams on both polygon rings"
  );
  t.true(
    equal(polygon([seamRing1]), polygon([seamRing2.slice().reverse()]), {
      precision: 6,
    }),
    "F4 distinct mid-edge seams reversed"
  );

  // Interior backtracking and cyclic bottleneck fixed-point verification
  t.false(
    equal(
      lineString([
        [0, 0],
        [2, 0],
        [1, 0],
        [3, 0],
      ]),
      lineString([
        [0, 0],
        [3, 0],
      ]),
      { precision: 6 }
    ),
    "F4 interior backtracking along line rejected"
  );
  const unitBox = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const cyclicBottleneckFail = polygon([
    [
      [5, 0],
      [3.99, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
      [6.01, 0],
      [5, 0],
    ],
  ]);
  const cyclicBottleneckPass = polygon([
    [
      [5, 0],
      [4.05, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
      [5.95, 0],
      [5, 0],
    ],
  ]);
  t.false(
    equal(cyclicBottleneckFail, unitBox, { precision: 0 }),
    "F4 cyclic bottleneck d_F=1.01 > 1.0 rejected"
  );
  t.true(
    equal(cyclicBottleneckPass, unitBox, { precision: 0 }),
    "F4 cyclic bottleneck d_F=0.95 < 1.0 accepted"
  );

  // Randomized invariance & Hausdorff separation fuzz (300 LineString + Polygon cases)
  const rng = mulberry32(20261205);
  let violations = 0;
  for (let i = 0; i < 150; i++) {
    const base: number[][] = [
      [0, 0],
      [4 + rng() * 6, (rng() - 0.5) * 4],
      [10 + rng() * 6, (rng() - 0.5) * 4],
    ];
    const exceed = i % 2 === 0;
    const mid1 = [
      0.5 * (base[0][0] + base[1][0]),
      0.5 * (base[0][1] + base[1][1]) + (exceed ? 0.55e-6 : 0.2e-6),
    ];
    const mid2 = [
      0.5 * (base[0][0] + base[1][0]),
      0.5 * (base[0][1] + base[1][1]) - (exceed ? 0.55e-6 : 0.2e-6),
    ];
    const lA = [base[0], mid1, base[1], base[2]];
    const lB = exceed
      ? [
          [base[0][0], base[0][1] - 0.2e-6],
          mid2,
          [base[1][0], base[1][1] - 0.2e-6],
          [base[2][0], base[2][1] - 0.2e-6],
        ]
      : [base[0], base[1], base[2]];
    const fA = lineString(lA);
    const fB = lineString(lB);
    const ab = equal(fA, fB, { precision: 6 });
    const ba = equal(fB, fA, { precision: 6 });
    const rx = equal(
      lineString(transformCoords(lA, (p) => [-p[0], p[1]])),
      lineString(transformCoords(lB, (p) => [-p[0], p[1]])),
      { precision: 6 }
    );
    const rev = equal(lineString(lA.slice().reverse()), fB, { precision: 6 });
    const h = vertexHausdorffDist(lA, lB);
    if (ab !== ba || rx !== ab || rev !== ab || (h >= 1.001 * tol && ab)) {
      violations++;
    }

    const rA = [...lA, [base[2][0], 12], [0, 12], base[0].slice()];
    const rB = [...lB, [base[2][0], 12], [0, 12], lB[0].slice()];
    const pAB = equal(polygon([rA]), polygon([rB]), { precision: 6 });
    const pBA = equal(polygon([rB]), polygon([rA]), { precision: 6 });
    const pRX = equal(
      polygon([transformCoords(rA, (p) => [-p[0], p[1]])]),
      polygon([transformCoords(rB, (p) => [-p[0], p[1]])]),
      { precision: 6 }
    );
    const pH = vertexHausdorffDist(rA, rB);
    if (pAB !== pBA || pRX !== pAB || (pH >= 1.001 * tol && pAB)) {
      violations++;
    }
  }
  t.equal(
    violations,
    0,
    "0/300 randomized F4 symmetry/reflection/Hausdorff violations"
  );
  t.end();
});

test("turf-boolean-equal -- F5 full N-D vertical and near-vertical 3D/4D projection", (t) => {
  // Repro 5A: vertical 3D LineString with tiny XY perturbation at interior Z
  const v1 = lineString([
    [0, 0, 0],
    [0, 0, 10],
  ]);
  const v2 = lineString([
    [0, 0, 0],
    [1e-9, 0, 5],
    [0, 0, 10],
  ]);
  t.true(equal(v1, v2, { precision: 6 }), "F5A vertical 3D prec=6 AB");
  t.true(equal(v2, v1, { precision: 6 }), "F5A vertical 3D prec=6 BA");
  t.true(equal(v1, v2, { precision: 8 }), "F5A vertical 3D prec=8");
  t.false(equal(v1, v2, { precision: 9 }), "F5A vertical 3D prec=9 rejected");

  // Repro 5B: near-vertical 3D LineString (no XY-only len amplification)
  const nv1 = lineString([
    [0, 0, 0],
    [0, 1e-8, 10],
  ]);
  const nv2 = lineString([
    [0, 0, 0],
    [0, 0.5e-8 + 1e-12, 5],
    [0, 1e-8, 10],
  ]);
  t.true(equal(nv1, nv2, { precision: 6 }), "F5B near-vertical 3D prec=6 AB");
  t.true(equal(nv2, nv1, { precision: 6 }), "F5B near-vertical 3D prec=6 BA");
  t.true(equal(nv1, nv2, { precision: 11 }), "F5B near-vertical 3D prec=11");
  t.false(
    equal(nv1, nv2, { precision: 12 }),
    "F5B near-vertical 3D prec=12 rejected"
  );

  // Vertical 3D Polygon & 4D LineString
  const vp1 = polygon([
    [
      [0, 0, 0],
      [0, 0, 10],
      [10, 0, 10],
      [10, 0, 0],
      [0, 0, 0],
    ],
  ]);
  const vp2 = polygon([
    [
      [0, 0, 0],
      [1e-9, 0, 5],
      [0, 0, 10],
      [10, 0, 10],
      [10, 0, 0],
      [0, 0, 0],
    ],
  ]);
  t.true(equal(vp1, vp2, { precision: 6 }), "F5A vertical 3D Polygon AB");
  t.true(equal(vp2, vp1, { precision: 6 }), "F5A vertical 3D Polygon BA");

  const v4d1 = lineString([
    [0, 0, 0, 0],
    [0, 0, 0, 100],
  ]);
  const v4d2 = lineString([
    [0, 0, 0, 0],
    [1e-9, -1e-9, 1e-9, 50],
    [0, 0, 0, 100],
  ]);
  t.true(equal(v4d1, v4d2, { precision: 6 }), "F5A vertical 4D LineString AB");
  t.true(equal(v4d2, v4d1, { precision: 6 }), "F5A vertical 4D LineString BA");

  // Extreme coordinate scale safety (1e12 and 1e308)
  t.true(
    equal(
      lineString([
        [0, 0],
        [1e12, 0],
      ]),
      lineString([
        [0, 0],
        [5e11, 0.5e-6],
        [1e12, 0],
      ]),
      { precision: 6 }
    ),
    "F5 extreme 1e12 segment sub-ULP safety"
  );
  t.true(
    equal(
      lineString([
        [-1e308, 0],
        [1e308, 0],
      ]),
      lineString([
        [-1e308, 0],
        [0, 0.5e-6],
        [1e308, 0],
      ]),
      { precision: 6 }
    ),
    "F5 extreme 1e308 overflow safety"
  );
  t.end();
});

test("turf-boolean-equal -- F106-1 unified L2 curve metric and collinear-vertex invariance", (t) => {
  // 2D LineString shifted by [0.8e-6, 0.8e-6]: L_inf = 0.8e-6 < 1e-6, L_2 = 1.131e-6 >= 1e-6
  const base2d = lineString([
    [0, 0],
    [0.3, 0.9],
  ]);
  const col2d = lineString([
    [0, 0],
    [0.1, 0.3],
    [0.3, 0.9],
  ]);
  const shift2dFail = lineString([
    [0.8e-6, 0.8e-6],
    [0.3 + 0.8e-6, 0.9 + 0.8e-6],
  ]);
  const shift2dPass = lineString([
    [0.7e-6, 0.7e-6],
    [0.3 + 0.7e-6, 0.9 + 0.7e-6],
  ]);

  t.false(
    equal(base2d, shift2dFail, { precision: 6 }),
    "106-1 2D LineString [0.8e-6, 0.8e-6] rejected (L2 >= tol) AB"
  );
  t.false(
    equal(shift2dFail, base2d, { precision: 6 }),
    "106-1 2D LineString [0.8e-6, 0.8e-6] rejected (L2 >= tol) BA"
  );
  t.false(
    equal(col2d, shift2dFail, { precision: 6 }),
    "106-1 2D LineString with exact collinear midpoint rejected consistently"
  );
  t.equal(
    equal(base2d, shift2dFail, { precision: 6 }),
    equal(col2d, shift2dFail, { precision: 6 }),
    "106-1 2D LineString collinear-vertex invariance (reject)"
  );
  t.true(
    equal(base2d, shift2dPass, { precision: 6 }),
    "106-1 2D LineString [0.7e-6, 0.7e-6] accepted (L2 < tol)"
  );
  t.true(
    equal(col2d, shift2dPass, { precision: 6 }),
    "106-1 2D LineString collinear-vertex invariance (accept)"
  );

  // 3D LineString shifted by [0.6e-6, 0.6e-6, 0.6e-6]: L_2 = 1.039e-6 >= 1e-6
  const base3d = lineString([
    [0, 0, 0],
    [0.3, 0.9, 3],
  ]);
  const col3d = lineString([
    [0, 0, 0],
    [0.1, 0.3, 1],
    [0.3, 0.9, 3],
  ]);
  const shift3dFail = lineString([
    [0.6e-6, 0.6e-6, 0.6e-6],
    [0.3 + 0.6e-6, 0.9 + 0.6e-6, 3 + 0.6e-6],
  ]);
  const shift3dPass = lineString([
    [0.57e-6, 0.57e-6, 0.57e-6],
    [0.3 + 0.57e-6, 0.9 + 0.57e-6, 3 + 0.57e-6],
  ]);

  t.false(
    equal(base3d, shift3dFail, { precision: 6 }),
    "106-1 3D LineString [0.6e-6, 0.6e-6, 0.6e-6] rejected (L2 >= tol) AB"
  );
  t.false(
    equal(col3d, shift3dFail, { precision: 6 }),
    "106-1 3D LineString with exact collinear midpoint rejected consistently"
  );
  t.true(
    equal(base3d, shift3dPass, { precision: 6 }),
    "106-1 3D LineString [0.57e-6, 0.57e-6, 0.57e-6] accepted (L2 < tol)"
  );
  t.true(
    equal(col3d, shift3dPass, { precision: 6 }),
    "106-1 3D LineString collinear-vertex invariance (accept)"
  );

  // Polygon and closed LineString collinear-vertex invariance under unified L2
  const polyBase = [
    [0, 0],
    [0.3, 0.9],
    [0.3, 2],
    [0, 2],
    [0, 0],
  ];
  const polyCol = [
    [0, 0],
    [0.1, 0.3],
    [0.3, 0.9],
    [0.3, 2],
    [0, 2],
    [0, 0],
  ];
  const polyShiftFail = polyBase.map(([x, y]) => [x + 0.8e-6, y + 0.8e-6]);
  const polyShiftPass = polyBase.map(([x, y]) => [x + 0.7e-6, y + 0.7e-6]);

  t.false(
    equal(polygon([polyBase]), polygon([polyShiftFail]), { precision: 6 }),
    "106-1 Polygon [0.8e-6, 0.8e-6] rejected (L2 >= tol)"
  );
  t.false(
    equal(polygon([polyCol]), polygon([polyShiftFail]), { precision: 6 }),
    "106-1 Polygon with collinear midpoint rejected consistently"
  );
  t.false(
    equal(lineString(polyBase), lineString(polyShiftFail), { precision: 6 }),
    "106-1 closed LineString [0.8e-6, 0.8e-6] rejected (L2 >= tol)"
  );
  t.true(
    equal(polygon([polyBase]), polygon([polyShiftPass]), { precision: 6 }),
    "106-1 Polygon [0.7e-6, 0.7e-6] accepted (L2 < tol)"
  );
  t.true(
    equal(polygon([polyCol]), polygon([polyShiftPass]), { precision: 6 }),
    "106-1 Polygon collinear-vertex invariance (accept)"
  );

  // Rotation invariance on same-vertex-count direct path under unified L2
  const horiz = lineString([
    [0, 0],
    [10, 0],
  ]);
  const horizShift = lineString([
    [0.8e-6, 0.8e-6],
    [10 + 0.8e-6, 0.8e-6],
  ]);
  const rot45 = (p: number[]): number[] => {
    const s = Math.SQRT1_2;
    return [p[0] * s - p[1] * s, p[0] * s + p[1] * s];
  };
  t.false(
    equal(horiz, horizShift, { precision: 6 }),
    "106-1 direct horizontal [0.8e-6, 0.8e-6] rejected (L2 >= tol)"
  );
  t.false(
    equal(
      lineString(transformCoords(horiz.geometry.coordinates, rot45)),
      lineString(transformCoords(horizShift.geometry.coordinates, rot45)),
      { precision: 6 }
    ),
    "106-1 45deg-rotated [0.8e-6, 0.8e-6] rejected consistently (rotation invariance)"
  );

  // Holed Polygon & MultiPolygon 106-1 unified L2 check
  const holeBase = [
    [0.05, 0.5],
    [0.15, 0.5],
    [0.15, 1.5],
    [0.05, 1.5],
    [0.05, 0.5],
  ];
  const holeShiftFail = holeBase.map(([x, y]) => [x + 0.8e-6, y + 0.8e-6]);
  t.false(
    equal(polygon([polyBase, holeBase]), polygon([polyBase, holeShiftFail]), {
      precision: 6,
    }),
    "106-1 Polygon hole shifted by [0.8e-6, 0.8e-6] rejected (L2 >= tol)"
  );

  // Point/MultiPoint preserve existing per-coordinate L_inf semantics
  t.true(
    equal(point([0, 0]), point([0.8e-6, 0.8e-6]), { precision: 6 }),
    "106-1 Point preserves per-coordinate L_inf tolerance"
  );
  t.end();
});

test("turf-boolean-equal -- F106-2 diagonal dPerp cancellation and sub-ULP backtrack precision", (t) => {
  // Part A-1: 3D WebMercator diagonal [+/-13627665, +/-4548123, +/-5000] at precision 9
  const wm3A = [-13627665, -4548123, -5000];
  const wm3C = [13627665, 4548123, 5000];
  const wm3LenXY = Math.hypot(wm3C[0] - wm3A[0], wm3C[1] - wm3A[1]);
  const wm3Nx = -(wm3C[1] - wm3A[1]) / wm3LenXY;
  const wm3Ny = (wm3C[0] - wm3A[0]) / wm3LenXY;
  const tol9 = 1e-9;
  t.true(
    equal(
      lineString([wm3A, wm3C]),
      lineString([wm3A, [0.1 * tol9 * wm3Nx, 0.1 * tol9 * wm3Ny, 0], wm3C]),
      { precision: 9 }
    ),
    "106-2A 3D WebMercator diagonal d=0.1*tol accepted at prec=9 AB"
  );
  t.true(
    equal(
      lineString([wm3A, [0.1 * tol9 * wm3Nx, 0.1 * tol9 * wm3Ny, 0], wm3C]),
      lineString([wm3A, wm3C]),
      { precision: 9 }
    ),
    "106-2A 3D WebMercator diagonal d=0.1*tol accepted at prec=9 BA"
  );
  t.false(
    equal(
      lineString([wm3A, wm3C]),
      lineString([wm3A, [3 * tol9 * wm3Nx, 3 * tol9 * wm3Ny, 0], wm3C]),
      { precision: 9 }
    ),
    "106-2A 3D WebMercator diagonal d=3*tol rejected at prec=9"
  );

  // Part A-2: 2D WebMercator diagonals at precision 10
  const tol10 = 1e-10;
  for (const [ax, ay, label] of [
    [3123457, 2718283, "wm-3.1e6"],
    [13627665, 4548123, "wm-1.36e7"],
  ] as Array<[number, number, string]>) {
    const segLen = Math.hypot(2 * ax, 2 * ay);
    const nx = (-2 * ay) / segLen;
    const ny = (2 * ax) / segLen;
    const base = lineString([
      [-ax, -ay],
      [ax, ay],
    ]);
    const nearMid = lineString([
      [-ax, -ay],
      [0.1 * tol10 * nx, 0.1 * tol10 * ny],
      [ax, ay],
    ]);
    const farMid = lineString([
      [-ax, -ay],
      [3 * tol10 * nx, 3 * tol10 * ny],
      [ax, ay],
    ]);
    t.true(
      equal(base, nearMid, { precision: 10 }),
      `106-2A 2D WebMercator ${label} d=0.1*tol accepted at prec=10 AB`
    );
    t.true(
      equal(nearMid, base, { precision: 10 }),
      `106-2A 2D WebMercator ${label} d=0.1*tol accepted at prec=10 BA`
    );
    t.false(
      equal(base, farMid, { precision: 10 }),
      `106-2A 2D WebMercator ${label} d=3*tol rejected at prec=10`
    );
  }

  // Part A-3: WGS84 diagonals at precision 14 (audit FN on 256,214 and FP on 452,746)
  t.true(
    equal(
      lineString([
        [0, 0],
        [256, 214],
      ]),
      lineString([
        [0, 0],
        [110.08, 92.02],
        [256, 214],
      ]),
      { precision: 14 }
    ),
    "106-2A WGS84 [0,0]->[256,214] [110.08,92.02] d=0.196*tol accepted at prec=14"
  );
  t.false(
    equal(
      lineString([
        [0, 0],
        [452, 746],
      ]),
      lineString([
        [0, 0],
        [167.24, 276.02],
        [452, 746],
      ]),
      { precision: 14 }
    ),
    "106-2A WGS84 [0,0]->[452,746] [167.24,276.02] d=1.72*tol rejected at prec=14"
  );
  t.true(
    equal(
      lineString([
        [0, 0],
        [256, 214],
      ]),
      lineString([
        [0, 0],
        [(256 * 3) / 7, (214 * 3) / 7],
        [256, 214],
      ]),
      { precision: 14 }
    ),
    "106-2A WGS84 [0,0]->[256,214] d=0.077*tol accepted at prec=14"
  );
  t.false(
    equal(
      lineString([
        [0, 0],
        [452, 746],
      ]),
      lineString([
        [0, 0],
        [(452 * 5) / 6, (746 * 5) / 6],
        [452, 746],
      ]),
      { precision: 14 }
    ),
    "106-2A WGS84 [0,0]->[452,746] d=3.58*tol rejected at prec=14"
  );

  // Part A-4: Rotated [-5e10, -3e10] -> [5e10, 3e10] at default precision 6
  const bigLen = Math.hypot(1e11, 6e10);
  const bigNx = -6e10 / bigLen;
  const bigNy = 1e11 / bigLen;
  const bigBase = lineString([
    [-5e10, -3e10],
    [5e10, 3e10],
  ]);
  t.true(
    equal(
      bigBase,
      lineString([
        [-5e10, -3e10],
        [0.05e-6 * bigNx, 0.05e-6 * bigNy],
        [5e10, 3e10],
      ]),
      { precision: 6 }
    ),
    "106-2A rotated [-5e10,-3e10]->[5e10,3e10] d=0.05*tol accepted at prec=6"
  );
  t.false(
    equal(
      bigBase,
      lineString([
        [-5e10, -3e10],
        [3e-6 * bigNx, 3e-6 * bigNy],
        [5e10, 3e10],
      ]),
      { precision: 6 }
    ),
    "106-2A rotated [-5e10,-3e10]->[5e10,3e10] d=3*tol rejected at prec=6"
  );

  // Part A-5: 4D diagonal WebMercator at precision 9
  const wm4A = [-13627665, -4548123, -5000, -1000];
  const wm4C = [13627665, 4548123, 5000, 1000];
  t.true(
    equal(
      lineString([wm4A, wm4C]),
      lineString([wm4A, [0.1 * tol9 * wm3Nx, 0.1 * tol9 * wm3Ny, 0, 0], wm4C]),
      { precision: 9 }
    ),
    "106-2A 4D WebMercator diagonal d=0.1*tol accepted at prec=9"
  );
  t.false(
    equal(
      lineString([wm4A, wm4C]),
      lineString([wm4A, [3 * tol9 * wm3Nx, 3 * tol9 * wm3Ny, 0, 0], wm4C]),
      { precision: 9 }
    ),
    "106-2A 4D WebMercator diagonal d=3*tol rejected at prec=9"
  );

  // Part B-1: WebMercator [-1.5e7, 0] -> [1.5e7, 0] at precision 10 backtrack
  const wmLine = lineString([
    [-1.5e7, 0],
    [1.5e7, 0],
  ]);
  const wmOffBase = -0.01 * 1.5e7;
  const wmBacktrackFail = lineString([
    [-1.5e7, 0],
    [wmOffBase + 6.11e-10, 0],
    [wmOffBase - 6.11e-10, 0],
    [1.5e7, 0],
  ]);
  const wmBacktrackTightFail = lineString([
    [-1.5e7, 0],
    [0, 0],
    [-2.02e-10, 0],
    [1.5e7, 0],
  ]);
  const wmBacktrackTightPass = lineString([
    [-1.5e7, 0],
    [0, 0],
    [-1.98e-10, 0],
    [1.5e7, 0],
  ]);
  t.false(
    equal(wmLine, wmBacktrackFail, { precision: 10 }),
    "106-2B WebMercator prec=10 backtrack 1.222e-9 (6.11x tol) rejected AB"
  );
  t.false(
    equal(wmBacktrackFail, wmLine, { precision: 10 }),
    "106-2B WebMercator prec=10 backtrack 1.222e-9 (6.11x tol) rejected BA"
  );
  t.false(
    equal(wmLine, wmBacktrackTightFail, { precision: 10 }),
    "106-2B WebMercator prec=10 backtrack 2.02e-10 (dF=1.01*tol) rejected"
  );
  t.true(
    equal(wmLine, wmBacktrackTightPass, { precision: 10 }),
    "106-2B WebMercator prec=10 backtrack 1.98e-10 (dF=0.99*tol) accepted"
  );

  // Part B-2: Large-coord [-1e11, 0] -> [1e11, 0] at precision 6 backtrack
  const bigLine = lineString([
    [-1e11, 0],
    [1e11, 0],
  ]);
  const bigOffBase = -0.01 * 1e11;
  const bigBacktrackFail = lineString([
    [-1e11, 0],
    [bigOffBase + 4.44e-6, 0],
    [bigOffBase - 4.44e-6, 0],
    [1e11, 0],
  ]);
  const bigBacktrackSubUlpFail = lineString([
    [-1e11, 0],
    [0, 0],
    [-5e-6, 0],
    [1e11, 0],
  ]);
  const bigBacktrackPass = lineString([
    [-1e11, 0],
    [0, 0],
    [-1.9e-6, 0],
    [1e11, 0],
  ]);
  t.false(
    equal(bigLine, bigBacktrackFail, { precision: 6 }),
    "106-2B [-1e11,0]->[1e11,0] prec=6 backtrack 8.88e-6 (4.44x tol) rejected AB"
  );
  t.false(
    equal(bigBacktrackFail, bigLine, { precision: 6 }),
    "106-2B [-1e11,0]->[1e11,0] prec=6 backtrack 8.88e-6 (4.44x tol) rejected BA"
  );
  t.false(
    equal(bigLine, bigBacktrackSubUlpFail, { precision: 6 }),
    "106-2B [-1e11,0]->[1e11,0] prec=6 sub-ULP backtrack 5e-6 (2.5x tol) rejected"
  );
  t.true(
    equal(bigLine, bigBacktrackPass, { precision: 6 }),
    "106-2B [-1e11,0]->[1e11,0] prec=6 backtrack 1.9e-6 (0.95x tol) accepted"
  );

  // Part B-3: 1e12 61x-tol backtrack and diagonal 1e11 backtrack at prec=6
  t.false(
    equal(
      lineString([
        [-1e12, 0],
        [1e12, 0],
      ]),
      lineString([
        [-1e12, 0],
        [5e11 + 6.103515625e-5, 0],
        [5e11 - 6.103515625e-5, 0],
        [1e12, 0],
      ]),
      { precision: 6 }
    ),
    "106-2B [-1e12,0]->[1e12,0] prec=6 61x-tol backtrack rejected"
  );
  const diagUx = 1e11 / bigLen;
  const diagUy = 6e10 / bigLen;
  t.false(
    equal(
      bigBase,
      lineString([
        [-5e10, -3e10],
        [2.2e-6 * diagUx, 2.2e-6 * diagUy],
        [-2.2e-6 * diagUx, -2.2e-6 * diagUy],
        [5e10, 3e10],
      ]),
      { precision: 6 }
    ),
    "106-2B diagonal [-5e10,-3e10]->[5e10,3e10] prec=6 backtrack 4.4e-6 rejected"
  );
  t.true(
    equal(
      bigBase,
      lineString([
        [-5e10, -3e10],
        [0.9e-6 * diagUx, 0.9e-6 * diagUy],
        [-0.9e-6 * diagUx, -0.9e-6 * diagUy],
        [5e10, 3e10],
      ]),
      { precision: 6 }
    ),
    "106-2B diagonal [-5e10,-3e10]->[5e10,3e10] prec=6 backtrack 1.8e-6 accepted"
  );

  // Part B-4: Polygon analogue of WebMercator sub-ULP backtrack at precision 10
  const wmPolyBase = polygon([
    [
      [-1.5e7, 0],
      [1.5e7, 0],
      [1.5e7, 1e7],
      [-1.5e7, 1e7],
      [-1.5e7, 0],
    ],
  ]);
  const wmPolyBacktrackFail = polygon([
    [
      [-1.5e7, 0],
      [wmOffBase + 6.11e-10, 0],
      [wmOffBase - 6.11e-10, 0],
      [1.5e7, 0],
      [1.5e7, 1e7],
      [-1.5e7, 1e7],
      [-1.5e7, 0],
    ],
  ]);
  const wmPolyBacktrackPass = polygon([
    [
      [-1.5e7, 0],
      [0, 0],
      [-1.5e-10, 0],
      [1.5e7, 0],
      [1.5e7, 1e7],
      [-1.5e7, 1e7],
      [-1.5e7, 0],
    ],
  ]);
  t.false(
    equal(wmPolyBase, wmPolyBacktrackFail, { precision: 10 }),
    "106-2B WebMercator Polygon prec=10 backtrack 1.222e-9 rejected"
  );
  t.true(
    equal(wmPolyBase, wmPolyBacktrackPass, { precision: 10 }),
    "106-2B WebMercator Polygon prec=10 backtrack 1.5e-10 accepted"
  );

  // Part B-5: Extreme 1.3e308 (2D) & 1.1e308 (3D) finite-length segments (ddDot/ddAdd overflow guard)
  const ext2dBase = lineString([
    [1.3e308, 1.3e308],
    [0.2e308, 0.25e308],
    [0, 0],
  ]);
  const ext2dMid = lineString([
    [1.3e308, 1.3e308],
    [0.2e308, 0.25e308],
    [0, 0.5e-6],
    [0, 0],
  ]);
  const ext2dFar = lineString([
    [1.3e308, 1.3e308],
    [0.2e308, 0.25e308],
    [0, 2e-6],
    [0, 0],
  ]);
  t.true(
    equal(ext2dBase, ext2dMid, { precision: 6 }),
    "106-2B 2D 1.3e308 finite-length segment with 0.5*tol vertex accepted AB"
  );
  t.true(
    equal(ext2dMid, ext2dBase, { precision: 6 }),
    "106-2B 2D 1.3e308 finite-length segment with 0.5*tol vertex accepted BA"
  );
  t.false(
    equal(ext2dBase, ext2dFar, { precision: 6 }),
    "106-2B 2D 1.3e308 finite-length segment with 2*tol vertex rejected"
  );

  const ext3dBase = lineString([
    [1.1e308, 1.1e308, 1.1e308],
    [0.2e308, 0.25e308, 0.2e308],
    [0, 0, 0],
  ]);
  const ext3dMid = lineString([
    [1.1e308, 1.1e308, 1.1e308],
    [0.2e308, 0.25e308, 0.2e308],
    [0, 0, 0.5e-6],
    [0, 0, 0],
  ]);
  const ext3dFar = lineString([
    [1.1e308, 1.1e308, 1.1e308],
    [0.2e308, 0.25e308, 0.2e308],
    [0, 0, 2e-6],
    [0, 0, 0],
  ]);
  t.true(
    equal(ext3dBase, ext3dMid, { precision: 6 }),
    "106-2B 3D 1.1e308 finite-length segment with 0.5*tol vertex accepted AB"
  );
  t.true(
    equal(ext3dMid, ext3dBase, { precision: 6 }),
    "106-2B 3D 1.1e308 finite-length segment with 0.5*tol vertex accepted BA"
  );
  t.false(
    equal(ext3dBase, ext3dFar, { precision: 6 }),
    "106-2B 3D 1.1e308 finite-length segment with 2*tol vertex rejected"
  );
  t.end();
});
