import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { geojsonRbush } from "@turf/geojson-rbush";
import { featureEach } from "@turf/meta";
import {
  featureCollection,
  lineString,
  multiLineString,
  multiPolygon,
  point,
  polygon,
} from "@turf/helpers";
import { lineOverlap } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

let fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename),
  };
});
// fixtures = fixtures.filter(({name}) => name.includes('#901'));

test("turf-line-overlap", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    const [source, target] = geojson.features;
    const shared = colorize(
      lineOverlap(source, target, geojson.properties),
      "#0F0"
    );
    const results = featureCollection(shared.features.concat([source, target]));

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEquals(results, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

test("turf-line-overlap - Geometry Object", (t) => {
  const line1 = lineString([
    [115, -35],
    [125, -30],
    [135, -30],
    [145, -35],
  ]);
  const line2 = lineString([
    [135, -30],
    [145, -35],
  ]);

  t.true(
    lineOverlap(line1.geometry, line2.geometry).features.length > 0,
    "support geometry object"
  );
  t.end();
});

test("turf-line-overlap - multiple segments on same line", (t) => {
  const line1 = lineString([
    [0, 1],
    [1, 1],
    [1, 0],
    [2, 0],
    [2, 1],
    [3, 1],
    [3, 0],
    [4, 0],
    [4, 1],
    [4, 0],
  ]);
  const line2 = lineString([
    [0, 0],
    [6, 0],
  ]);

  t.true(
    lineOverlap(line1.geometry, line2.geometry).features.length === 2,
    "multiple segments on same line"
  );
  t.true(
    lineOverlap(line2.geometry, line1.geometry).features.length === 2,
    "multiple segments on same line - swapped order"
  );
  t.end();
});

function colorize(features, color = "#F00", width = 25) {
  const results = [];
  featureEach(features, (feature) => {
    feature.properties = {
      stroke: color,
      fill: color,
      "stroke-width": width,
    };
    results.push(feature);
  });
  if (features.type === "Feature") return results[0];
  return featureCollection(results);
}

function totalPlanarLength(fc) {
  let total = 0;
  for (const f of fc.features) {
    const c = f.geometry.coordinates;
    for (let i = 1; i < c.length; i++) {
      total += Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]);
    }
  }
  return total;
}

test("turf-line-overlap - partial collinear overlaps (LOVL-1)", (t) => {
  const horiz = lineOverlap(
    lineString([
      [0, 0],
      [4, 0],
    ]),
    lineString([
      [2, 0],
      [6, 0],
    ])
  );
  t.equal(horiz.features.length, 1, "horizontal partial overlap count");
  t.true(
    Math.abs(totalPlanarLength(horiz) - 2) < 1e-12,
    "horizontal partial overlap length = 2"
  );

  const horizRev = lineOverlap(
    lineString([
      [4, 0],
      [0, 0],
    ]),
    lineString([
      [6, 0],
      [2, 0],
    ])
  );
  t.equal(horizRev.features.length, 1, "reversed partial overlap count");
  t.true(
    Math.abs(totalPlanarLength(horizRev) - 2) < 1e-12,
    "reversed partial overlap length = 2"
  );

  const diag = lineOverlap(
    lineString([
      [0, 0],
      [4, 4],
    ]),
    lineString([
      [2, 2],
      [6, 6],
    ])
  );
  t.equal(diag.features.length, 1, "diagonal partial overlap count");
  t.true(
    Math.abs(totalPlanarLength(diag) - Math.hypot(2, 2)) < 1e-12,
    "diagonal partial overlap length = sqrt(8)"
  );

  const vert = lineOverlap(
    lineString([
      [1, 0],
      [1, 4],
    ]),
    lineString([
      [1, 2],
      [1, 6],
    ])
  );
  t.equal(vert.features.length, 1, "vertical partial overlap count");
  t.true(
    Math.abs(totalPlanarLength(vert) - 2) < 1e-12,
    "vertical partial overlap length = 2"
  );

  const withTol = lineOverlap(
    lineString([
      [0, 0],
      [4, 0],
    ]),
    lineString([
      [2, 0],
      [6, 0],
    ]),
    { tolerance: 1 }
  );
  t.equal(withTol.features.length, 1, "partial collinear with tolerance count");
  t.true(
    Math.abs(totalPlanarLength(withTol) - 2) < 1e-12,
    "partial collinear with tolerance length = 2"
  );

  const staggered = lineOverlap(
    lineString([
      [0, 0],
      [2, 0],
      [4, 0],
    ]),
    lineString([
      [1, 0],
      [3, 0],
      [5, 0],
    ])
  );
  t.equal(staggered.features.length, 1, "staggered vertices merge into 1 line");
  t.true(
    Math.abs(totalPlanarLength(staggered) - 3) < 1e-12,
    "staggered vertices overlap length = 3"
  );

  const touchOnly = lineOverlap(
    lineString([
      [0, 0],
      [2, 0],
    ]),
    lineString([
      [2, 0],
      [4, 0],
    ])
  );
  t.equal(touchOnly.features.length, 0, "endpoint touch is not an overlap");
  t.end();
});

test("turf-line-overlap - disjoint overlaps preserved (LOVL-2)", (t) => {
  const mls = multiLineString([
    [
      [0, 0],
      [1, 0],
    ],
    [
      [5, 0],
      [6, 0],
    ],
    [
      [10, 0],
      [11, 0],
    ],
  ]);
  const mlsRes = lineOverlap(mls, mls);
  t.equal(
    mlsRes.features.length,
    3,
    "MultiLineString self-overlap keeps all 3"
  );
  t.true(
    Math.abs(totalPlanarLength(mlsRes) - 3) < 1e-12,
    "MultiLineString self-overlap length = 3"
  );

  const holed = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [2, 2],
      [8, 2],
      [8, 8],
      [2, 8],
      [2, 2],
    ],
  ]);
  const holedRes = lineOverlap(holed, holed);
  t.equal(holedRes.features.length, 2, "holed Polygon keeps exterior and hole");
  t.true(
    Math.abs(totalPlanarLength(holedRes) - 64) < 1e-12,
    "holed Polygon self-overlap length = 64"
  );

  const mp = multiPolygon([
    [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
        [0, 0],
      ],
    ],
    [
      [
        [5, 0],
        [6, 0],
        [6, 1],
        [5, 1],
        [5, 0],
      ],
    ],
  ]);
  const mpRes = lineOverlap(mp, mp);
  t.equal(mpRes.features.length, 2, "MultiPolygon self-overlap keeps both");
  t.true(
    Math.abs(totalPlanarLength(mpRes) - 8) < 1e-12,
    "MultiPolygon self-overlap length = 8"
  );

  const b2Res = lineOverlap(
    multiLineString([
      [
        [0, 0],
        [2, 0],
      ],
      [
        [5, 0],
        [7, 0],
      ],
    ]),
    multiLineString([
      [
        [0.5, 0],
        [1.5, 0],
      ],
      [
        [5.5, 0],
        [6.5, 0],
      ],
    ])
  );
  t.equal(b2Res.features.length, 2, "branch 2 preserves disjoint matches");

  const b3ToB1 = lineOverlap(
    multiLineString([
      [
        [0.2, 0],
        [0.4, 0],
      ],
      [
        [0, 0],
        [1, 0],
      ],
    ]),
    lineString([
      [0, 0],
      [1, 0],
    ])
  );
  t.equal(
    b3ToB1.features.length,
    2,
    "branch 3 then branch 1 keeps exact match"
  );
  t.true(
    b3ToB1.features.some(
      (f) =>
        Math.abs(
          Math.hypot(
            f.geometry.coordinates[1][0] - f.geometry.coordinates[0][0],
            f.geometry.coordinates[1][1] - f.geometry.coordinates[0][1]
          ) - 1
        ) < 1e-12
    ),
    "branch 3 then branch 1 retains full [0,0]->[1,0] match"
  );

  const zLine1 = lineString([
    [0, 0, 10],
    [1, 0, 10],
    [2, 0, 10],
  ]);
  const zLine2 = multiLineString([
    [
      [0, 0, 10],
      [1, 0, 20],
    ],
    [
      [1, 0, 30],
      [2, 0, 40],
    ],
  ]);
  const zRes = lineOverlap(zLine1, zLine2);
  t.equal(zRes.features.length, 2, "3D mixed-Z joint preserves both segments");
  t.true(
    Math.abs(totalPlanarLength(zRes) - 2) < 1e-12,
    "3D mixed-Z joint total 2D length = 2"
  );
  t.end();
});

test("turf-line-overlap - additionalSegments flushed at end (LOVL-3)", (t) => {
  const l1 = multiLineString([
    [
      [1, 0],
      [2, 0],
    ],
    [
      [3, 0],
      [4, 0],
    ],
    [
      [0, 0],
      [6, 0],
    ],
  ]);
  const lastSeg = lineOverlap(
    l1,
    lineString([
      [0, 0],
      [6, 0],
    ])
  );
  const nonLastSeg = lineOverlap(
    l1,
    lineString([
      [0, 0],
      [6, 0],
      [6, 5],
    ])
  );
  t.equal(lastSeg.features.length, 3, "flushes additionalSegments on last seg");
  t.equal(
    nonLastSeg.features.length,
    3,
    "matches non-last segment count (branch 1)"
  );

  const l1b = multiLineString([
    [
      [1, 0],
      [2, 0],
    ],
    [
      [4, 0],
      [5, 0],
    ],
    [
      [0, 0],
      [10, 0],
    ],
  ]);
  const lastSegB2 = lineOverlap(
    l1b,
    lineString([
      [0, 0],
      [6, 0],
    ])
  );
  t.equal(
    lastSegB2.features.length,
    3,
    "flushes additionalSegments on last seg (branch 2)"
  );
  t.end();
});

test("turf-line-overlap - tolerance bbox latitude scaling and wrap (LOVL-4)", (t) => {
  const lat45 = lineOverlap(
    lineString([
      [0, 45],
      [0, 46],
    ]),
    lineString([
      [0.011, 45],
      [0.011, 46],
    ]),
    { tolerance: 1 }
  );
  t.equal(
    lat45.features.length,
    1,
    "matches parallel lines at 45N within 1 km"
  );

  const lat70 = lineOverlap(
    lineString([
      [0, 70],
      [0, 71],
    ]),
    lineString([
      [0.02, 70],
      [0.02, 71],
    ]),
    { tolerance: 1 }
  );
  t.equal(
    lat70.features.length,
    1,
    "matches parallel lines at 70N within 1 km"
  );

  const polar = lineOverlap(
    lineString([
      [0, 89.99],
      [10, 89.99],
    ]),
    lineString([
      [170, 89.99],
      [175, 89.99],
    ]),
    { tolerance: 5 }
  );
  t.equal(polar.features.length, 1, "matches across North Pole safely");

  const am1 = lineString([
    [179.999, 0],
    [179.999, 1],
  ]);
  const am2 = lineString([
    [-179.999, 0],
    [-179.999, 1],
  ]);
  t.equal(
    lineOverlap(am1, am2, { tolerance: 1 }).features.length,
    1,
    "matches across antimeridian within 1 km"
  );
  t.equal(
    lineOverlap(am2, am1, { tolerance: 1 }).features.length,
    1,
    "matches across antimeridian within 1 km (swapped)"
  );
  t.end();
});

test("turf-line-overlap - float-collinear diagonal segments (LOVL-7)", (t) => {
  const d1 = lineOverlap(
    lineString([
      [0, 0],
      [0.3, 0.9],
    ]),
    lineString([
      [0.1, 0.3],
      [0.2, 0.6],
    ])
  );
  t.equal(d1.features.length, 1, "slope-3 diagonal contained overlap");

  const d1Swap = lineOverlap(
    lineString([
      [0.1, 0.3],
      [0.2, 0.6],
    ]),
    lineString([
      [0, 0],
      [0.3, 0.9],
    ])
  );
  t.equal(d1Swap.features.length, 1, "slope-3 diagonal overlap (swapped)");

  const d2 = lineOverlap(
    lineString([
      [0, 0],
      [3, 1],
    ]),
    lineString([
      [0.3, 0.1],
      [0.6, 0.2],
    ])
  );
  t.equal(d2.features.length, 1, "slope-1/3 diagonal overlap");

  const dBig = lineOverlap(
    lineString([
      [1e6, 2e6],
      [1e6 + 0.3, 2e6 + 0.9],
    ]),
    lineString([
      [1e6 + 0.1, 2e6 + 0.3],
      [1e6 + 0.2, 2e6 + 0.6],
    ])
  );
  t.equal(dBig.features.length, 1, "projected 1e6 scale diagonal overlap");

  const dPartial = lineOverlap(
    lineString([
      [0, 0],
      [0.2, 0.6],
    ]),
    lineString([
      [0.1, 0.3],
      [0.3, 0.9],
    ])
  );
  t.equal(dPartial.features.length, 1, "diagonal partial collinear overlap");
  t.true(
    Math.abs(totalPlanarLength(dPartial) - Math.hypot(0.1, 0.3)) < 1e-12,
    "diagonal partial overlap length"
  );

  const nearParallel = lineOverlap(
    lineString([
      [0, 0],
      [1, 1],
    ]),
    lineString([
      [0, 1e-9],
      [1, 1 + 1e-9],
    ])
  );
  t.equal(nearParallel.features.length, 0, "rejects offset parallel 1e-9");

  const microPerp = lineOverlap(
    lineString([
      [0, 10],
      [1, 10],
    ]),
    lineString([
      [0.5, 10],
      [0.5, 10 + 1e-15],
    ])
  );
  t.equal(microPerp.features.length, 0, "rejects 1-ULP perpendicular stub");
  t.end();
});

test("turf-line-overlap - zero-length degenerate segments (LOVL-8)", (t) => {
  const base = lineString([
    [0, 0],
    [5, 0],
  ]);
  t.equal(
    lineOverlap(
      base,
      lineString([
        [2, 0],
        [2, 0],
      ])
    ).features.length,
    0,
    "skips standalone zero-length segment"
  );
  t.equal(
    lineOverlap(
      base,
      lineString([
        [0, 1],
        [2, 0],
        [2, 0],
        [4, 1],
      ])
    ).features.length,
    0,
    "skips duplicated touching vertex"
  );
  t.equal(
    lineOverlap(
      lineString([
        [1, 1],
        [1, 1],
      ]),
      lineString([
        [1, 1],
        [1, 1],
      ])
    ).features.length,
    0,
    "skips matching zero-length segments"
  );

  const midDup = lineOverlap(
    lineString([
      [0, 0],
      [4, 0],
    ]),
    lineString([
      [0, 0],
      [2, 0],
      [2, 0],
      [4, 0],
    ])
  );
  t.equal(midDup.features.length, 1, "zero-length mid-vertex does not split");
  t.true(
    Math.abs(totalPlanarLength(midDup) - 4) < 1e-12,
    "zero-length mid-vertex preserves length = 4"
  );
  t.end();
});

test("turf-line-overlap - out-of-order and ring-seam merging (LOVL-9)", (t) => {
  const oo = lineOverlap(
    multiLineString([
      [
        [0, 0],
        [1, 0],
      ],
      [
        [2, 0],
        [3, 0],
      ],
      [
        [1, 0],
        [2, 0],
      ],
    ]),
    lineString([
      [0, 0],
      [3, 0],
    ])
  );
  t.equal(oo.features.length, 1, "merges out-of-order sub-segments into 1");
  t.true(
    Math.abs(totalPlanarLength(oo) - 3) < 1e-12,
    "merged out-of-order length = 3"
  );

  const oo5 = lineOverlap(
    multiLineString([
      [
        [0, 0],
        [1, 0],
      ],
      [
        [4, 0],
        [5, 0],
      ],
      [
        [2, 0],
        [3, 0],
      ],
      [
        [1, 0],
        [2, 0],
      ],
      [
        [3, 0],
        [4, 0],
      ],
    ]),
    lineString([
      [0, 0],
      [5, 0],
    ])
  );
  t.equal(oo5.features.length, 1, "merges 5 scrambled sub-segments into 1");
  t.true(
    Math.abs(totalPlanarLength(oo5) - 5) < 1e-12,
    "merged 5 scrambled length = 5"
  );

  const sq = polygon([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ]);
  const seamLine = lineString([
    [0, 1],
    [0, 0],
    [1, 0],
  ]);
  const seamAB = lineOverlap(seamLine, sq);
  const seamBA = lineOverlap(sq, seamLine);
  t.equal(seamAB.features.length, 1, "merges across polygon closing seam");
  t.equal(
    seamBA.features.length,
    1,
    "merges across polygon closing seam (swapped)"
  );
  t.true(
    Math.abs(totalPlanarLength(seamAB) - 2) < 1e-12,
    "seam wrap overlap length = 2"
  );
  t.end();
});

test("turf-line-overlap - aliasing and input validation (LOVL-10)", (t) => {
  const a1 = lineString(
    [
      [0, 0],
      [2, 0],
    ],
    { tag: "a1", nested: { k: 1 } }
  );
  const a2 = lineString(
    [
      [0, 0],
      [2, 0],
    ],
    { tag: "a2", nested: { k: 2 } }
  );
  const r1 = lineOverlap(a1, a2);
  t.notEqual(
    r1.features[0].geometry.coordinates[0],
    a2.geometry.coordinates[0],
    "branch 1 coord is cloned"
  );
  t.notEqual(r1.features[0].properties, a2.properties, "branch 1 props cloned");
  t.notEqual(
    r1.features[0].properties.nested,
    a2.properties.nested,
    "branch 1 nested props cloned"
  );

  const aSub = lineString(
    [
      [0.5, 0],
      [1.5, 0],
    ],
    { tag: "sub", nested: { k: 3 } }
  );
  const r3 = lineOverlap(aSub, a2);
  t.notEqual(
    r3.features[0].geometry.coordinates[0],
    aSub.geometry.coordinates[0],
    "branch 3 coord is cloned"
  );
  t.notEqual(
    r3.features[0].properties,
    aSub.properties,
    "branch 3 props cloned"
  );
  t.notEqual(
    r3.features[0].properties.nested,
    aSub.properties.nested,
    "branch 3 nested props cloned"
  );

  const emptyLs = { type: "LineString" as const, coordinates: [] };
  const onePtLs = { type: "LineString" as const, coordinates: [[0, 0]] };
  const emptyMls = { type: "MultiLineString" as const, coordinates: [] };
  const emptyPoly = { type: "Polygon" as const, coordinates: [] };
  const emptyMp = { type: "MultiPolygon" as const, coordinates: [] };
  t.doesNotThrow(
    () =>
      t.equal(lineOverlap(emptyLs, a1).features.length, 0, "empty line1 => []"),
    "empty line1 does not throw"
  );
  t.equal(lineOverlap(a1, emptyLs).features.length, 0, "empty line2 => []");
  t.equal(lineOverlap(onePtLs, a1).features.length, 0, "1-pt line1 => []");
  t.equal(lineOverlap(emptyMls, a1).features.length, 0, "empty MLS => []");
  t.equal(lineOverlap(emptyPoly, a1).features.length, 0, "empty Polygon => []");
  t.equal(lineOverlap(emptyMp, a1).features.length, 0, "empty MP => []");

  const callUnsafe = (x: unknown, y?: unknown, opts?: unknown) =>
    lineOverlap(
      x as Parameters<typeof lineOverlap>[0],
      y as Parameters<typeof lineOverlap>[1],
      opts as Parameters<typeof lineOverlap>[2]
    );

  t.throws(
    () => callUnsafe(undefined, a1),
    /line1 is required/,
    "missing line1"
  );
  t.throws(
    () => callUnsafe(a1, undefined),
    /line2 is required/,
    "missing line2"
  );
  t.throws(
    () => callUnsafe(point([0, 0]), a1),
    /LineString|MultiLineString|Polygon|MultiPolygon/,
    "rejects Point input"
  );
  t.throws(
    () => callUnsafe({ type: "Feature", properties: {}, geometry: null }, a1),
    /geometry/,
    "rejects Feature with null geometry"
  );
  t.throws(
    () => callUnsafe(a1, a1, null),
    /options is invalid/,
    "rejects null options"
  );
  t.throws(
    () => callUnsafe(a1, a1, []),
    /options is invalid/,
    "rejects array options"
  );
  t.throws(
    () => callUnsafe(a1, a1, "bad"),
    /options is invalid/,
    "rejects string options"
  );
  t.throws(
    () => callUnsafe(a1, a1, { tolerance: -1 }),
    /tolerance/,
    "rejects negative tolerance"
  );
  t.throws(
    () => callUnsafe(a1, a1, { tolerance: NaN }),
    /tolerance/,
    "rejects NaN tolerance"
  );
  t.throws(
    () => callUnsafe(a1, a1, { tolerance: Infinity }),
    /tolerance/,
    "rejects Infinity tolerance"
  );
  t.throws(
    () => callUnsafe(a1, a1, { tolerance: "0.5" }),
    /tolerance/,
    "rejects string tolerance"
  );
  t.throws(
    () =>
      callUnsafe(
        lineString([
          [0, 0],
          [NaN, 0],
        ]),
        a1
      ),
    /finite/,
    "rejects NaN coordinate"
  );
  t.throws(
    () =>
      callUnsafe(
        a1,
        lineString([
          [0, 0],
          [Infinity, 0],
        ])
      ),
    /finite/,
    "rejects Infinity coordinate"
  );
  t.end();
});

test("turf-line-overlap - antimeridian crossings (LOVL-11 A1)", (t) => {
  const amCross = lineString([
    [179, 0],
    [-179, 0],
  ]);
  const prime = lineString([
    [0, 0],
    [10, 0],
  ]);
  t.equal(
    lineOverlap(amCross, prime).features.length,
    0,
    "antimeridian does not match prime meridian"
  );
  t.equal(
    lineOverlap(prime, amCross).features.length,
    0,
    "prime meridian does not match antimeridian"
  );
  t.equal(
    lineOverlap(amCross, prime, { tolerance: 1 }).features.length,
    0,
    "antimeridian does not match prime meridian with tolerance"
  );

  const amInner = lineString([
    [179.5, 0],
    [-179.5, 0],
  ]);
  t.equal(
    lineOverlap(amCross, amInner).features.length,
    1,
    "antimeridian contains inner antimeridian crossing"
  );

  const amEast = lineOverlap(
    amCross,
    lineString([
      [178, 0],
      [179.5, 0],
    ])
  );
  t.equal(amEast.features.length, 1, "antimeridian east partial overlap");
  t.deepEqual(
    amEast.features[0]?.geometry.coordinates,
    [
      [179, 0],
      [179.5, 0],
    ],
    "antimeridian east partial exact coords"
  );

  const amWest = lineOverlap(
    amCross,
    lineString([
      [-179.5, 0],
      [-178, 0],
    ])
  );
  t.equal(amWest.features.length, 1, "antimeridian west partial overlap");
  t.deepEqual(
    amWest.features[0]?.geometry.coordinates,
    [
      [-179.5, 0],
      [-179, 0],
    ],
    "antimeridian west partial exact coords"
  );

  const amStraddle = lineOverlap(
    amCross,
    lineString([
      [179.5, 0],
      [-178.5, 0],
    ])
  );
  t.equal(
    amStraddle.features.length,
    1,
    "antimeridian straddling partial overlap"
  );
  t.deepEqual(
    amStraddle.features[0]?.geometry.coordinates,
    [
      [179.5, 0],
      [-179, 0],
    ],
    "antimeridian straddling partial exact coords"
  );

  const meridian = lineOverlap(
    lineString([
      [180, 0],
      [180, 1],
    ]),
    lineString([
      [-180, 0],
      [-180, 1],
    ])
  );
  t.equal(
    meridian.features.length,
    1,
    "+180 and -180 meridians overlap identically"
  );

  const meridianPartial = lineOverlap(
    lineString([
      [180, -5],
      [180, 5],
    ]),
    lineString([
      [-180, -2],
      [-180, 8],
    ])
  );
  t.equal(
    meridianPartial.features.length,
    1,
    "+180 and -180 partial overlap count"
  );
  t.deepEqual(
    meridianPartial.features[0]?.geometry.coordinates,
    [
      [-180, -2],
      [-180, 5],
    ],
    "+180 and -180 partial overlap keeps consistent meridian lon"
  );
  t.end();
});

test("turf-line-overlap - R2 proxy dedup and tol=0 tree immutability", (t) => {
  // Single-box polar query covering both east/west antimeridian proxies (no 3-vertex loop)
  const polarAm = lineOverlap(
    lineString([
      [179, 89.99],
      [-179, 89.99],
    ]),
    lineString([
      [180, 89.99],
      [0, 89.94],
    ]),
    { tolerance: 5 }
  );
  t.equal(polarAm.features.length, 1, "polar AM proxy dedup emits 1 feature");
  t.equal(
    polarAm.features[0].geometry.coordinates.length,
    2,
    "polar AM proxy dedup emits 2 vertices (no backtracking loop)"
  );

  // High-latitude wide tolerance single-box fallback
  const highLatAm = lineOverlap(
    lineString([
      [179, 85],
      [-179, 85],
    ]),
    lineString([
      [179, 85],
      [179, 60],
    ]),
    { tolerance: 1800 }
  );
  t.equal(highLatAm.features.length, 1, "high-lat AM proxy dedup emits 1");
  t.equal(
    highLatAm.features[0].geometry.coordinates.length,
    2,
    "high-lat AM proxy dedup emits 2 vertices"
  );

  // Unwrapped wide line2 at tolerance === 0
  const wideAm = lineOverlap(
    lineString([
      [179, 0],
      [-179, 0],
    ]),
    lineString([
      [-181, 0],
      [181, 0],
    ])
  );
  t.equal(wideAm.features.length, 1, "wide AM tol=0 dedup emits 1");
  t.equal(
    wideAm.features[0].geometry.coordinates.length,
    2,
    "wide AM tol=0 dedup emits 2 vertices"
  );

  // Revisited line1 segment at tolerance === 0 must not mutate tree or drop partial overlaps
  const revisitDrop = lineOverlap(
    lineString([
      [0, 0],
      [2, 0],
      [4, 0],
    ]),
    multiLineString([
      [
        [0, 0],
        [3, 0],
      ],
      [
        [-1, 0],
        [1, 0],
      ],
    ])
  );
  t.equal(
    revisitDrop.features.length,
    2,
    "revisited tol=0 match keeps second partial overlap without folding"
  );
  t.deepEqual(
    revisitDrop.features.map((f) => f.geometry.coordinates),
    [
      [
        [0, 0],
        [2, 0],
        [3, 0],
      ],
      [
        [0, 0],
        [1, 0],
      ],
    ],
    "revisited tol=0 match exact coordinates (no dropped piece, no 180 fold)"
  );

  const revisitHalf = lineOverlap(
    lineString([
      [0, 0],
      [2, 0],
      [4, 0],
    ]),
    multiLineString([
      [
        [0, 0],
        [3, 0],
      ],
      [
        [1, 0],
        [5, 0],
      ],
    ])
  );
  t.equal(revisitHalf.features.length, 2, "revisited tol=0 half overlap count");
  t.deepEqual(
    revisitHalf.features.map((f) => f.geometry.coordinates),
    [
      [
        [0, 0],
        [2, 0],
        [3, 0],
      ],
      [
        [1, 0],
        [2, 0],
        [4, 0],
      ],
    ],
    "revisited tol=0 half overlap retains [1,0]->[2,0] piece"
  );

  t.end();
});

test("turf-line-overlap - post-merge audit regressions (138-1..3)", (t) => {
  // 138-1: mInS concatSegment and mergeChains refresh bbox with { recompute: true }
  const mins4 = lineOverlap(
    lineString([
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
    ]),
    lineString([
      [0, 0],
      [3, 0],
    ])
  );
  t.equal(mins4.features.length, 1, "138-1 mInS 4-vertex count = 1");
  t.deepEqual(
    mins4.features[0].bbox,
    [0, 0, 3, 0],
    "138-1 mInS concatSegment refreshes bbox"
  );
  const tree4 = geojsonRbush();
  tree4.load(mins4);
  t.equal(
    tree4.search([2, -0.1, 3, 0.1]).features.length,
    1,
    "138-1 mInS feature indexed accurately in geojson-rbush"
  );

  const mins10 = lineOverlap(
    lineString(Array.from({ length: 11 }, (_, i) => [i, 0])),
    lineString([
      [0, 0],
      [10, 0],
    ])
  );
  t.deepEqual(
    mins10.features[0].bbox,
    [0, 0, 10, 0],
    "138-1 mInS 10-segment chain refreshes bbox"
  );
  const tree10 = geojsonRbush();
  tree10.load(mins10);
  t.equal(
    tree10.search([8, -0.1, 9, 0.1]).features.length,
    1,
    "138-1 mInS 10-segment tail found by geojson-rbush"
  );

  const minsMerged = lineOverlap(
    lineString([
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
    ]),
    multiLineString([
      [
        [0, 0],
        [1.5, 0],
      ],
      [
        [1.5, 0],
        [3, 0],
      ],
    ])
  );
  t.equal(minsMerged.features.length, 1, "138-1 mergeChains count = 1");
  t.deepEqual(
    minsMerged.features[0].bbox,
    [0, 0, 3, 0],
    "138-1 mergeChains recomputes bbox"
  );

  const minsTolPos = lineOverlap(
    lineString([
      [0, 45],
      [0.1, 45],
      [0.2, 45],
    ]),
    lineString([
      [0, 45],
      [0.2, 45],
    ]),
    { tolerance: 0.001 }
  );
  t.equal(minsTolPos.features.length, 1, "138-1+2 tol>0 planar mInS count = 1");
  t.deepEqual(
    minsTolPos.features[0].bbox,
    [0, 45, 0.2, 45],
    "138-1+2 tol>0 planar mInS concatSegment refreshes bbox"
  );

  // 138-2: monotonicity at tolerance > 0 when great-circle sagitta exceeds tolerance
  const ew15a = lineString([
    [0, 45],
    [0.2, 45],
  ]);
  const ew15b = lineString([
    [0.05, 45],
    [0.15, 45],
  ]);
  const ew15SInM = lineOverlap(ew15a, ew15b, { tolerance: 0.001 });
  const ew15MInS = lineOverlap(ew15b, ew15a, { tolerance: 0.001 });
  t.equal(
    ew15SInM.features.length,
    1,
    "138-2 45N 15.7km E-W sInM at tol=0.001"
  );
  t.deepEqual(
    ew15SInM.features[0].geometry.coordinates,
    [
      [0.05, 45],
      [0.15, 45],
    ],
    "138-2 45N 15.7km E-W sInM exact coords"
  );
  t.equal(
    ew15MInS.features.length,
    1,
    "138-2 45N 15.7km E-W mInS at tol=0.001"
  );
  t.deepEqual(
    ew15MInS.features[0].geometry.coordinates,
    [
      [0.05, 45],
      [0.15, 45],
    ],
    "138-2 45N 15.7km E-W mInS exact coords"
  );

  const ew2a = lineString([
    [0, 45],
    [2, 45],
  ]);
  const ew2b = lineString([
    [0.5, 45],
    [1.5, 45],
  ]);
  t.equal(
    lineOverlap(ew2a, ew2b, { tolerance: 0.1 }).features.length,
    1,
    "138-2 45N 2-deg E-W sInM at tol=0.1"
  );
  t.equal(
    lineOverlap(ew2b, ew2a, { tolerance: 0.1 }).features.length,
    1,
    "138-2 45N 2-deg E-W mInS at tol=0.1"
  );

  const obA = lineString([
    [0, 45],
    [2, 47],
  ]);
  const obB = lineString([
    [0.5, 45.5],
    [1.5, 46.5],
  ]);
  t.equal(
    lineOverlap(obA, obB, { tolerance: 0.1 }).features.length,
    1,
    "138-2 45N oblique sInM at tol=0.1"
  );
  t.equal(
    lineOverlap(obB, obA, { tolerance: 0.1 }).features.length,
    1,
    "138-2 45N oblique mInS at tol=0.1"
  );

  // Confirm 138-2 mInS fallback clones match and never mutates RBush tree on revisit
  const revisitTolPos = lineOverlap(
    lineString([
      [0.05, 45],
      [0.15, 45],
    ]),
    multiLineString([
      [
        [0, 45],
        [0.2, 45],
      ],
      [
        [0.02, 45],
        [0.18, 45],
      ],
    ]),
    { tolerance: 0.001 }
  );
  t.equal(
    revisitTolPos.features.length,
    2,
    "138-2 revisited tol>0 mInS emits 2 uncorrupted features"
  );
  t.true(
    revisitTolPos.features.every((f) => f.geometry.coordinates.length === 2),
    "138-2 revisited tol>0 mInS does not mutate RBush tree"
  );

  // 138-3: no 180-degree backtracking hairpin folds in concatSegment at tolerance === 0
  const adjPolys = lineOverlap(
    multiPolygon([
      [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ],
      ],
      [
        [
          [1, 0],
          [2, 0],
          [2, 1],
          [1, 1],
          [1, 0],
        ],
      ],
    ]),
    lineString([
      [1, -1],
      [1, 2],
    ])
  );
  t.equal(
    adjPolys.features.length,
    2,
    "138-3 adjacent polygons emit 2 segments"
  );
  t.true(
    adjPolys.features.every((f) => f.geometry.coordinates.length === 2),
    "138-3 adjacent polygons have no 3-vertex backtracking loop"
  );

  const sharedStart = lineOverlap(
    multiLineString([
      [
        [0, 0],
        [0.4, 0],
      ],
      [
        [0, 0],
        [1, 0],
      ],
    ]),
    lineString([
      [0, 0],
      [1, 0],
    ])
  );
  t.equal(
    sharedStart.features.length,
    2,
    "138-3 shared-start sub-segments stay separate"
  );
  t.true(
    sharedStart.features.every((f) => f.geometry.coordinates.length === 2),
    "138-3 shared-start sub-segments have no 180-deg hairpin"
  );

  const mlsRevisit = lineOverlap(
    lineString([
      [0, 0],
      [2, 0],
      [4, 0],
    ]),
    multiLineString([
      [
        [0, 0],
        [2, 0],
      ],
      [
        [0, 0],
        [1, 0],
      ],
    ])
  );
  t.equal(
    mlsRevisit.features.length,
    2,
    "138-3 MLS revisit from shared start stays separate"
  );
  t.true(
    mlsRevisit.features.every((f) => f.geometry.coordinates.length === 2),
    "138-3 MLS revisit has no 180-deg fold"
  );

  t.end();
});

test("turf-line-overlap - no 180-deg hairpins at tol>0 outside LOVL-5 (142-1)", (t) => {
  // Adjacent polygons sharing partially overlapped edge at tol = 0.001 km
  const adjPart = lineOverlap(
    multiPolygon([
      [
        [
          [0, 0],
          [1, 0],
          [1, 2],
          [0, 2],
          [0, 0],
        ],
      ],
      [
        [
          [1, 0],
          [2, 0],
          [2, 2],
          [1, 2],
          [1, 0],
        ],
      ],
    ]),
    lineString([
      [1, 1],
      [1, 3],
    ]),
    { tolerance: 0.001 }
  );
  t.equal(
    adjPart.features.length,
    2,
    "142-1 adjacent polygons partial overlap tol=0.001 emits 2 segments"
  );
  t.deepEqual(
    adjPart.features.map((f) => f.geometry.coordinates),
    [
      [
        [1, 1],
        [1, 2],
      ],
      [
        [1, 1],
        [1, 2],
      ],
    ],
    "142-1 adjacent polygons partial overlap has no 180-deg fold"
  );

  // Shared-start 45N collinear overlap hitting 138-2 mInS fallback + equal
  const shared45 = lineOverlap(
    multiLineString([
      [
        [0, 45],
        [0.1, 45],
      ],
      [
        [0, 45],
        [0.2, 45],
      ],
    ]),
    lineString([
      [0, 45],
      [0.2, 45],
    ]),
    { tolerance: 0.001 }
  );
  t.equal(
    shared45.features.length,
    2,
    "142-1 shared-start 45N collinear tol=0.001 emits 2 segments"
  );
  t.true(
    shared45.features.every((f) => f.geometry.coordinates.length === 2),
    "142-1 shared-start 45N collinear has no 180-deg fold"
  );

  // Repeated exact segment in line2 at tol = 0.001 km
  const repeated = lineOverlap(
    lineString([
      [0, 0],
      [1, 0],
    ]),
    multiLineString([
      [
        [0, 0],
        [1, 0],
      ],
      [
        [0, 0],
        [1, 0],
      ],
    ]),
    { tolerance: 0.001 }
  );
  t.equal(
    repeated.features.length,
    2,
    "142-1 repeated exact segment tol=0.001 emits 2 segments"
  );
  t.true(
    repeated.features.every((f) => f.geometry.coordinates.length === 2),
    "142-1 repeated exact segment has no 180-deg fold"
  );

  // Mixed live overlap + non-live piece (and reverse order) also reject hairpins
  const mixedLiveFirst = lineOverlap(
    multiLineString([
      [
        [0, 0],
        [0.4, 0],
      ],
      [
        [0, 0],
        [1, 0],
      ],
    ]),
    lineString([
      [0, 0],
      [1, 0],
    ]),
    { tolerance: 0.001 }
  );
  t.equal(
    mixedLiveFirst.features.length,
    2,
    "142-1 live overlap + non-live equal piece stays separate"
  );
  t.true(
    mixedLiveFirst.features.every((f) => f.geometry.coordinates.length === 2),
    "142-1 live overlap + non-live equal piece has no 180-deg fold"
  );

  const mixedNonLiveFirst = lineOverlap(
    multiLineString([
      [
        [-0.5, 0],
        [0.5, 0],
      ],
      [
        [0, 0],
        [0.4, 0],
      ],
    ]),
    lineString([
      [0, 0],
      [1, 0],
    ]),
    { tolerance: 0.001 }
  );
  t.equal(
    mixedNonLiveFirst.features.length,
    2,
    "142-1 non-live partial + live piece stays separate"
  );
  t.true(
    mixedNonLiveFirst.features.every(
      (f) => f.geometry.coordinates.length === 2
    ),
    "142-1 non-live partial + live piece has no 180-deg fold"
  );

  t.end();
});

test("turf-line-overlap - LOVL-A fresh live hits and revisited partial ext (149-A)", (t) => {
  // Adjacent polygons fully inside longer line2 at tol = 0.001 km
  const adjFull = lineOverlap(
    multiPolygon([
      [
        [
          [0, 0],
          [1, 0],
          [1, 2],
          [0, 2],
          [0, 0],
        ],
      ],
      [
        [
          [1, 0],
          [2, 0],
          [2, 2],
          [1, 2],
          [1, 0],
        ],
      ],
    ]),
    lineString([
      [1, -1],
      [1, 3],
    ]),
    { tolerance: 0.001 }
  );
  t.equal(
    adjFull.features.length,
    2,
    "LOVL-A adjacent polygons inside longer line2 emit 2 segments"
  );
  t.deepEqual(
    adjFull.features.map((f) => f.geometry.coordinates),
    [
      [
        [1, 0],
        [1, 2],
      ],
      [
        [1, 0],
        [1, 2],
      ],
    ],
    "LOVL-A adjacent polygons have no 180-deg hairpin"
  );

  // Shared-start fresh live hits on single line2 segment
  const sharedFresh = lineOverlap(
    multiLineString([
      [
        [0, 0],
        [0.4, 0],
      ],
      [
        [0, 0],
        [0.6, 0],
      ],
    ]),
    lineString([
      [0, 0],
      [1, 0],
    ]),
    { tolerance: 0.001 }
  );
  t.equal(
    sharedFresh.features.length,
    2,
    "LOVL-A shared-start fresh live hits stay separate"
  );
  t.true(
    sharedFresh.features.every((f) => f.geometry.coordinates.length === 2),
    "LOVL-A shared-start fresh live hits have no 180-deg fold"
  );

  // Repeated exact line1 segments (normal & antimeridian)
  const dupNorm = lineOverlap(
    multiLineString([
      [
        [0, 0],
        [0.5, 0],
      ],
      [
        [0, 0],
        [0.5, 0],
      ],
    ]),
    lineString([
      [-1, 0],
      [2, 0],
    ]),
    { tolerance: 0.001 }
  );
  t.equal(
    dupNorm.features.length,
    2,
    "LOVL-A repeated exact line1 segs emit 2 segments"
  );
  t.true(
    dupNorm.features.every((f) => f.geometry.coordinates.length === 2),
    "LOVL-A repeated exact line1 segs have no 180-deg fold"
  );

  const dupAm = lineOverlap(
    multiLineString([
      [
        [179.8, 0],
        [-179.8, 0],
      ],
      [
        [179.8, 0],
        [-179.8, 0],
      ],
    ]),
    lineString([
      [179.5, 0],
      [-179.5, 0],
    ]),
    { tolerance: 0.001 }
  );
  t.equal(
    dupAm.features.length,
    2,
    "LOVL-A repeated antimeridian line1 segs emit 2 segments"
  );
  t.true(
    dupAm.features.every((f) => f.geometry.coordinates.length === 2),
    "LOVL-A repeated antimeridian line1 segs have no 180-deg fold"
  );

  // Live partial-overlap continuation followed by fresh live hit
  const livePartFresh = lineOverlap(
    multiLineString([
      [
        [0, 0],
        [0.5, 0],
      ],
      [
        [0.5, 0],
        [1.5, 0],
      ],
      [
        [0.5, 0],
        [1, 0],
      ],
    ]),
    lineString([
      [0, 0],
      [1, 0],
    ]),
    { tolerance: 0.001 }
  );
  t.equal(
    livePartFresh.features.length,
    2,
    "LOVL-A live + partial continuation + fresh live hit stays separate"
  );
  t.deepEqual(
    livePartFresh.features.map((f) => f.geometry.coordinates.length),
    [3, 2],
    "LOVL-A live + partial continuation + fresh live hit has no fold"
  );

  // Revisited overlap extended by non-live partial overlap + revisited hit
  const revPartialExt = lineOverlap(
    multiLineString([
      [
        [0, 0],
        [0.3, 0],
      ],
      [
        [0.3, 0],
        [1.5, 0],
      ],
      [
        [0.6, 0],
        [1, 0],
      ],
    ]),
    multiLineString([
      [
        [-0.1, 0],
        [0.3, 0],
      ],
      [
        [0.5, 0],
        [1.6, 0],
      ],
      [
        [0, 0],
        [1, 0],
      ],
    ]),
    { tolerance: 0.001 }
  );
  t.true(
    revPartialExt.features.every((f) => f.geometry.coordinates.length <= 3),
    "LOVL-A revisited overlap + non-live partial ext + revisited hit has no fold"
  );

  t.end();
});

test("turf-line-overlap - LOVL-B scale-aware sameRay on WGS84/projected diagonals (149-B)", (t) => {
  // Literal 4-decimal WGS84 diagonal at tol=0 and tol=0.001, normal & swapped
  const a = [120.13, 45.07];
  const b = [120.1303, 45.0709];
  const c = [120.131, 45.073];
  for (const tolerance of [0, 0.001]) {
    for (const swapped of [false, true]) {
      const l1 = swapped
        ? lineString([a, c])
        : multiLineString([
            [a, b],
            [a, c],
          ]);
      const l2 = swapped
        ? multiLineString([
            [a, b],
            [a, c],
          ])
        : lineString([a, c]);
      const res = lineOverlap(l1, l2, { tolerance });
      t.equal(
        res.features.length,
        2,
        `LOVL-B WGS84 diag tol=${tolerance} swapped=${swapped} emits 2 segments`
      );
      t.true(
        res.features.every((f) => f.geometry.coordinates.length === 2),
        `LOVL-B WGS84 diag tol=${tolerance} swapped=${swapped} has no hairpin`
      );
    }
  }

  // SF 130 m diagonal street at tol=0 and tol=0.001
  const sfA = [-122.42, 37.77];
  const sfB = [-122.4196, 37.7703];
  const sfC = [-122.419, 37.77075];
  for (const tolerance of [0, 0.001]) {
    const sfRes = lineOverlap(
      multiLineString([
        [sfA, sfB],
        [sfA, sfC],
      ]),
      lineString([sfA, sfC]),
      { tolerance }
    );
    t.equal(
      sfRes.features.length,
      2,
      `LOVL-B SF 130m diagonal tol=${tolerance} emits 2 segments`
    );
    t.true(
      sfRes.features.every((f) => f.geometry.coordinates.length === 2),
      `LOVL-B SF 130m diagonal tol=${tolerance} has no hairpin`
    );
  }

  // Projected 1e6 10 cm diagonal at tol=0 and tol=0.001
  const pA = [2e6, 3e6];
  const pB = [2e6 + 0.03, 3e6 + 0.04];
  const pC = [2e6 + 0.06, 3e6 + 0.08];
  for (const tolerance of [0, 0.001]) {
    const pRes = lineOverlap(
      multiLineString([
        [pA, pB],
        [pA, pC],
      ]),
      lineString([pA, pC]),
      { tolerance }
    );
    t.equal(
      pRes.features.length,
      2,
      `LOVL-B projected 1e6 10cm diagonal tol=${tolerance} emits 2 segments`
    );
    t.true(
      pRes.features.every((f) => f.geometry.coordinates.length === 2),
      `LOVL-B projected 1e6 10cm diagonal tol=${tolerance} has no hairpin`
    );
  }

  // Genuine sharp non-collinear V-turns must still join smoothly as 1 polyline
  for (const [label, p, deg, len] of [
    ["WGS84 1deg 100m", [120.13, 45.07], 1, 0.0009],
    ["WGS84 0.1deg 100m", [120.13, 45.07], 0.1, 0.0009],
    ["WGS84 0.01deg 10m", [120.13, 45.07], 0.01, 0.00009],
    ["WGS84 0.1deg 1km", [120.13, 45.07], 0.1, 0.009],
    ["Origin 0.05deg", [0, 0], 0.05, 1e-4],
  ] as const) {
    const base = 0.6;
    const rad = (deg * Math.PI) / 180;
    const u = [p[0] + Math.cos(base) * len, p[1] + Math.sin(base) * len];
    const v = [
      p[0] + Math.cos(base + rad) * len,
      p[1] + Math.sin(base + rad) * len,
    ];
    const vTurn = lineOverlap(lineString([u, p, v]), lineString([u, p, v]));
    t.equal(
      vTurn.features.length,
      1,
      `LOVL-B sharp V-turn ${label} stays single polyline`
    );
    t.equal(
      vTurn.features[0].geometry.coordinates.length,
      3,
      `LOVL-B sharp V-turn ${label} preserves all 3 vertices`
    );
  }

  t.end();
});
