import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { featureEach } from "@turf/meta";
import {
  point,
  lineString,
  multiPoint,
  multiLineString,
  polygon,
  multiPolygon,
  feature,
  featureCollection,
  round,
} from "@turf/helpers";
import { getCoords } from "@turf/invariant";
import { lineSplit } from "./index.js";
import type {
  Feature,
  FeatureCollection,
  LineString,
  MultiLineString,
  MultiPoint,
  MultiPolygon,
  Point,
  Polygon,
  Position,
} from "geojson";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

let fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename) as FeatureCollection,
  };
});
// fixtures = fixtures.filter(({ name }) => name === "issue-#1075");

test("turf-line-split", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    const line = geojson.features[0] as Feature<LineString>;
    const splitter = geojson.features[1] as Feature<
      Point | MultiPoint | LineString | MultiLineString | Polygon | MultiPolygon
    >;
    const results = colorize(lineSplit(line, splitter));
    featureEach(geojson, (feature) => results.features.push(feature));

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEquals(results, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

test("turf-line-split -- lines should split the same feature 1 with 2 as 2 with 1", (t) => {
  const featureOne = lineString([
    [114.58215786065353825, -14.82470576519326144],
    [137.21678649707752129, -16.71692980416107588],
  ]);
  const featureTwo = lineString([
    [119.1412061636556956, -19.83670052919270788],
    [133.06640625, -12.64033830684678961],
  ]);

  const resultsOne = lineSplit(featureOne, featureTwo);
  const resultsTwo = lineSplit(featureTwo, featureOne);

  const midCoordOne = getCoords(resultsOne.features[0])[1];
  const midCoordTwo = getCoords(resultsTwo.features[1])[0];

  // Round precision to 6 decimals
  midCoordOne[0] = round(midCoordOne[0], 6);
  midCoordOne[1] = round(midCoordOne[1], 6);
  midCoordTwo[0] = round(midCoordTwo[0], 6);
  midCoordTwo[1] = round(midCoordTwo[1], 6);
  t.deepEquals(
    midCoordOne,
    midCoordTwo,
    "Splits were made in different locations"
  );
  t.end();
});

test("turf-line-split -- throws", (t) => {
  const pt = point([9, 50]);
  const line = lineString([
    [7, 50],
    [8, 50],
    [9, 50],
  ]);

  // @ts-expect-error passing null for line
  t.throws(() => lineSplit(null, pt), "<geojson> is required");
  // @ts-expect-error passing null for splitter
  t.throws(() => lineSplit(line, null), "<geojson> is required");
  // @ts-expect-error passing wrong type for line
  t.throws(() => lineSplit(pt, pt), "<line> must be LineString");
  t.throws(
    // @ts-expect-error passing wrong type for splitter
    () => lineSplit(line, featureCollection([pt, line])),
    "<splitter> cannot be a FeatureCollection"
  );
  t.end();
});

test("turf-line-split -- splitter exactly on end of line", (t) => {
  const pt = point([9, 50]);
  const line = lineString([
    [7, 50],
    [8, 50],
    [9, 50],
  ]);
  const features = lineSplit(line, pt).features;

  t.deepEqual(features, [line], "should only contain 1 line of 3 vertices");
  t.end();
});

test("turf-line-split -- lines should only contain 2 vertices #688", (t) => {
  const middlePoint = point([8, 50]);
  const line = lineString([
    [7, 50],
    [8, 50],
    [9, 50],
  ]);
  const [line1, line2] = lineSplit(line, middlePoint).features;

  t.deepEqual(
    line1,
    lineString([
      [7, 50],
      [8, 50],
    ]),
    "line1 should have 2 vertices"
  );
  t.deepEqual(
    line2,
    lineString([
      [8, 50],
      [9, 50],
    ]),
    "line2 should have 2 vertices"
  );
  t.end();
});

test("turf-line-split -- precision issue #852", (t) => {
  const line = lineString([
    [9.2202022, 49.1438226],
    [9.2199531, 49.1439048],
    [9.2196177, 49.1440264],
  ]);
  const startPoint = point([9.2202022, 49.1438226]);
  const middlePoint = point([9.2199531, 49.1439048]);
  const endPoint = point([9.2196177, 49.1440264]);
  const [line1, line2] = lineSplit(line, middlePoint).features;

  t.deepEqual(
    line1,
    lineString([
      [9.2202022, 49.1438226],
      [9.2199531, 49.1439048],
    ]),
    "middlePoint: line1 should have 2 vertices"
  );
  t.deepEqual(
    line2,
    lineString([
      [9.2199531, 49.1439048],
      [9.2196177, 49.1440264],
    ]),
    "middlePoint: line2 should have 2 vertices"
  );
  t.deepEqual(
    lineSplit(line, startPoint).features,
    [line],
    "startPoint: should only contain 1 line of 3 vertices"
  );
  t.deepEqual(
    lineSplit(line, endPoint).features,
    [line],
    "endPoint: should only contain 1 line of 3 vertices"
  );
  t.end();
});

test("turf-line-split -- prevent input mutation", (t) => {
  const line = lineString([
    [9.2202022, 49.1438226],
    [9.2199531, 49.1439048],
    [9.2196177, 49.1440264],
  ]);
  const lineBefore = JSON.parse(JSON.stringify(line));
  lineSplit(line, point([9.2196177, 49.1440264]));

  t.deepEqual(line, lineBefore, "line should be the same");
  t.end();
});

test("turf-line-split -- issue #1075", (t) => {
  const line = lineString([
    [-87.168433, 37.946093],
    [-87.16851, 37.960085],
  ]);
  const splitter = multiPoint([
    [-87.168446, 37.947929],
    [-87.168445, 37.948301],
  ]);
  const split = lineSplit(line, splitter);
  t.assert(split);
  t.end();
});

test("lineSplit - incorrect split - issue #1075", (t) => {
  let line, splitter, split;

  // Example sourced from https://github.com/Turfjs/turf/issues/1232#issue-290515769
  line = lineString([
    [13.8716, 56.2783],
    [13.8715, 56.2785],
    [13.8743, 56.2794],
    [13.8796, 56.2746],
  ]);

  splitter = polygon([
    [
      [13.8726, 56.2786],
      [13.8716, 56.2786],
      [13.8713, 56.2784],
      [13.8726, 56.2786],
    ],
  ]);

  split = lineSplit(line, splitter);
  t.equal(split.features.length, 3, "Line split into 3 pieces example 1");

  // Example sourced from https://github.com/Turfjs/turf/issues/1232#issuecomment-361970429
  line = lineString([
    [10.424716, 50.024888],
    [10.417643, 50.029512],
  ]);

  splitter = polygon([
    [
      [10.41993839, 50.0301184],
      [10.42587086, 50.02630702],
      [10.41993839, 50.02249594],
      [10.41400592, 50.02630702],
      [10.41993839, 50.0301184],
    ],
  ]);

  split = lineSplit(line, splitter);
  t.equal(split.features.length, 3, "Line split into 3 pieces example 2");

  // Example sourced from https://github.com/Turfjs/turf/issues/1232#issuecomment-2033181347
  line = lineString([
    [-111.570323, 49.587462],
    [-111.570824, 49.587462],
    [-111.571218, 49.587212],
    [-111.571075, 49.587212],
    [-111.566432, 49.584359],
  ]);

  splitter = lineString([
    [-111.57071881384209, 49.58746705929172],
    [-111.57072743959235, 49.587462],
    [-111.57106608768505, 49.58726337153985],
    [-111.57109709453526, 49.587212],
    [-111.5711022620136, 49.58720343862349],
  ]);

  split = lineSplit(line, splitter);
  t.equal(split.features.length, 3, "Line split into 3 pieces example 3");

  // Example sourced from https://github.com/Turfjs/turf/issues/1232#issuecomment-2231554080
  line = lineString([
    [0, 44],
    [25, 38],
    [27, 40],
    [0, 62],
  ]);

  splitter = polygon([
    [
      [0, 20],
      [42, 20],
      [42, 39],
      [28, 39],
      [0, 52],
      [0, 20],
    ],
  ]);

  split = lineSplit(line, splitter);

  t.equal(split.features.length, 2, "Line split into 2 pieces example 4");
  t.end();
});

test("lineSplit - wavy lines - issue #2288", (t) => {
  // Example sourced from https://github.com/Turfjs/turf/issues/2288#issuecomment-1125555752
  const line = lineString([
    [-122.7779211637529, 38.46929673131614],
    [-122.78647173567292, 38.46208580491829],
  ]);

  const splitter = polygon([
    [
      [-122.784210824, 38.46577859000006, 0],
      [-122.783497375, 38.46577665500005, 0],
      [-122.78349775899989, 38.46574340700003, 0],
      [-122.78337219700002, 38.46574404700004, 0],
      [-122.7833724819999, 38.46570876200008, 0],
      [-122.783186362, 38.46571185100002, 0],
      [-122.78318417300001, 38.46569283300004, 0],
      [-122.782172859, 38.46568571000005, 0],
      [-122.7821622549999, 38.46587288700003, 0],
      [-122.783391339, 38.465877436, 0],
      [-122.78339171499998, 38.46589273900003, 0],
      [-122.78420487999992, 38.46590174800005, 0],
      [-122.784210824, 38.46577859000006, 0],
    ],
  ]);

  const split = lineSplit(line, splitter);

  t.equal(split.features.length, 3, "Line split into 3 pieces");
  t.end();
});

test("turf-line-split -- planar distance at high latitude (LSP-A1)", (t) => {
  const northLine = lineString([
    [0, 60],
    [60, 60],
    [30, 59],
  ]);
  const northSplitter = lineString([
    [30, 59.5],
    [30, 60.5],
  ]);
  const northSplit = lineSplit(northLine, northSplitter);
  t.deepEqual(
    northSplit.features.map((f) => f.geometry.coordinates),
    [
      [
        [0, 60],
        [30, 60],
      ],
      [
        [30, 60],
        [60, 60],
        [30, 59],
      ],
    ],
    "splits long high-latitude E-W segment rather than nearby return segment"
  );

  const southLine = lineString([
    [0, -60],
    [60, -60],
    [30, -59],
  ]);
  const southSplitter = lineString([
    [30, -60.5],
    [30, -59.5],
  ]);
  const southSplit = lineSplit(southLine, southSplitter);
  t.deepEqual(
    southSplit.features.map((f) => f.geometry.coordinates),
    [
      [
        [0, -60],
        [30, -60],
      ],
      [
        [30, -60],
        [60, -60],
        [30, -59],
      ],
    ],
    "splits southern-hemisphere high-latitude E-W segment accurately"
  );
  t.end();
});

test("turf-line-split -- 1-ULP horizontal and vertical intersection tolerance (LSP-A2)", (t) => {
  const hLine = lineString([
    [-3.94931, 3.22282],
    [12.3131, 3.22282],
  ]);
  const hSplitter = lineString([
    [2.39669, 0.51239],
    [4.22433, 3.57232],
  ]);
  t.equal(
    lineSplit(hLine, hSplitter).features.length,
    2,
    "splits horizontal line despite 1-ULP intersection rounding"
  );

  const vLine = lineString([
    [3.22282, -3.94931],
    [3.22282, 12.3131],
  ]);
  const vSplitter = lineString([
    [0.51239, 2.39669],
    [3.57232, 4.22433],
  ]);
  t.equal(
    lineSplit(vLine, vSplitter).features.length,
    2,
    "splits vertical line accurately"
  );

  let missed = 0;
  for (let i = 1; i <= 50; i++) {
    const y = i * 0.1 + 0.03;
    const sweepLine = lineString([
      [0, y],
      [10, y],
    ]);
    const sweepSplitter = lineString([
      [1.1, y - 0.37],
      [7.9, y + 0.51],
    ]);
    if (lineSplit(sweepLine, sweepSplitter).features.length !== 2) {
      missed++;
    }
  }
  t.equal(missed, 0, "0/50 horizontal sweep misses");

  const offLineRes = lineSplit(
    lineString([
      [0, 0],
      [10, 0],
    ]),
    point([5, 1e-6])
  );
  t.equal(
    offLineRes.features.length,
    1,
    "off-line Point outside horizontal bbox remains unsplit"
  );
  t.end();
});

test("turf-line-split -- self-intersecting and retracing lines (LSP-A3)", (t) => {
  const fig8 = lineString([
    [0, 0],
    [10, 10],
    [10, 0],
    [0, 10],
  ]);
  const expectedFig8 = [
    [
      [0, 0],
      [5, 5],
    ],
    [
      [5, 5],
      [10, 10],
      [10, 0],
      [5, 5],
    ],
    [
      [5, 5],
      [0, 10],
    ],
  ];
  t.deepEqual(
    lineSplit(
      fig8,
      lineString([
        [5, -2],
        [5, 12],
      ])
    ).features.map((f) => f.geometry.coordinates),
    expectedFig8,
    "figure-8 split by LineString at crossing splits both legs"
  );
  t.deepEqual(
    lineSplit(fig8, point([5, 5])).features.map((f) => f.geometry.coordinates),
    expectedFig8,
    "figure-8 split by Point at crossing splits both legs"
  );

  const retracing = lineString([
    [0, 0],
    [10, 0],
    [0, 0],
  ]);
  t.deepEqual(
    lineSplit(
      retracing,
      lineString([
        [5, -2],
        [5, 2],
      ])
    ).features.map((f) => f.geometry.coordinates),
    [
      [
        [0, 0],
        [5, 0],
      ],
      [
        [5, 0],
        [10, 0],
        [5, 0],
      ],
      [
        [5, 0],
        [0, 0],
      ],
    ],
    "retracing line split by LineString splits both outbound and return legs"
  );
  t.equal(
    lineSplit(
      retracing,
      multiPoint([
        [5, 0],
        [3, 0],
      ])
    ).features.length,
    5,
    "retracing line split by MultiPoint splits every matching piece"
  );

  const selfTouchAtStart = lineString([
    [0, 0],
    [10, 0],
    [0, 0],
    [0, 10],
  ]);
  t.deepEqual(
    lineSplit(selfTouchAtStart, point([0, 0])).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [
        [0, 0],
        [10, 0],
        [0, 0],
      ],
      [
        [0, 0],
        [0, 10],
      ],
    ],
    "splits interior vertex equal to startPoint without degenerate piece"
  );

  const closedLoop = lineString([
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 0],
  ]);
  t.equal(
    lineSplit(closedLoop, point([0, 0])).features.length,
    1,
    "closed loop split only at seam remains unsplit"
  );
  t.end();
});

test("turf-line-split -- prevent input mutation across splitters and frozen inputs (LSP-A4)", (t) => {
  const deepFreeze = <T>(obj: T): T => {
    if (obj && typeof obj === "object") {
      Object.freeze(obj);
      for (const value of Object.values(obj as Record<string, unknown>)) {
        deepFreeze(value);
      }
    }
    return obj;
  };

  const line1 = lineString(
    [
      [0, 0],
      [10, 0],
    ],
    { name: "Main St" },
    { id: "way-42" }
  );
  const before1 = JSON.stringify(line1);
  const res1 = lineSplit(
    line1,
    multiPoint([
      [5, 5],
      [5, 0],
    ])
  );
  t.equal(res1.features.length, 2, "splits on second point");
  t.equal(JSON.stringify(line1), before1, "caller line is not mutated");
  t.equal(line1.id, "way-42", "caller line.id preserved");
  t.notOk("bbox" in line1, "caller line has no injected bbox");

  const line2 = lineString(
    [
      [0, 0],
      [10, 0],
    ],
    { name: "Side St" },
    { id: 0 }
  );
  const before2 = JSON.stringify(line2);
  lineSplit(
    line2,
    multiPoint([
      [5, 5],
      [6, 6],
    ])
  );
  t.equal(
    JSON.stringify(line2),
    before2,
    "unsplit MultiPoint does not mutate caller line"
  );

  const frozenLine = deepFreeze(
    lineString(
      [
        [0, 0],
        [10, 0],
      ],
      { name: "Frozen" },
      { id: "frz-1" }
    )
  );
  t.equal(
    lineSplit(frozenLine, deepFreeze(point([5, 5]))).features.length,
    1,
    "frozen line with non-splitting Point does not throw"
  );
  t.equal(
    lineSplit(frozenLine, deepFreeze(point([5, 0]))).features.length,
    2,
    "frozen line with splitting Point does not throw"
  );
  t.equal(
    lineSplit(
      frozenLine,
      deepFreeze(
        multiPoint([
          [5, 5],
          [5, 0],
        ])
      )
    ).features.length,
    2,
    "frozen line with MultiPoint does not throw"
  );
  t.equal(
    lineSplit(
      frozenLine,
      deepFreeze(
        polygon([
          [
            [2, -2],
            [8, -2],
            [8, 2],
            [2, 2],
            [2, -2],
          ],
        ])
      )
    ).features.length,
    3,
    "frozen line with Polygon does not throw"
  );
  t.end();
});

test("turf-line-split -- input validation and bare geometry splitters (LSP-A5)", (t) => {
  const callRaw = (lineArg: unknown, splitterArg: unknown) =>
    lineSplit(
      lineArg as Parameters<typeof lineSplit>[0],
      splitterArg as Parameters<typeof lineSplit>[1]
    );

  const bareLine: LineString = {
    type: "LineString",
    coordinates: [
      [0, 0],
      [10, 0],
    ],
  };
  t.equal(
    lineSplit(bareLine, { type: "Point", coordinates: [5, 0] }).features.length,
    2,
    "bare Point splitter splits bare LineString"
  );
  t.equal(
    lineSplit(bareLine, {
      type: "MultiPoint",
      coordinates: [
        [3, 0],
        [7, 0],
      ],
    }).features.length,
    3,
    "bare MultiPoint splitter works"
  );
  t.equal(
    lineSplit(bareLine, {
      type: "LineString",
      coordinates: [
        [5, -1],
        [5, 1],
      ],
    }).features.length,
    2,
    "bare LineString splitter works"
  );
  t.equal(
    lineSplit(
      bareLine,
      multiLineString([
        [
          [3, -1],
          [3, 1],
        ],
        [
          [7, -1],
          [7, 1],
        ],
      ]).geometry
    ).features.length,
    3,
    "bare MultiLineString splitter works"
  );
  t.equal(
    lineSplit(bareLine, {
      type: "Polygon",
      coordinates: [
        [
          [2, -1],
          [8, -1],
          [8, 1],
          [2, 1],
          [2, -1],
        ],
      ],
    }).features.length,
    3,
    "bare Polygon splitter works"
  );
  t.equal(
    lineSplit(
      bareLine,
      multiPolygon([
        [
          [
            [2, -1],
            [8, -1],
            [8, 1],
            [2, 1],
            [2, -1],
          ],
        ],
      ]).geometry
    ).features.length,
    3,
    "bare MultiPolygon splitter works"
  );

  const validLine = lineString([
    [0, 0],
    [10, 0],
  ]);
  const validPt = point([5, 0]);

  t.throws(
    () => callRaw(validLine, feature(null)),
    /splitter geometry is required/,
    "rejects Feature(null) splitter"
  );
  t.throws(
    () => callRaw(feature(null), validPt),
    /line must be LineString/,
    "rejects Feature(null) line"
  );
  t.throws(
    () =>
      callRaw(validLine, {
        type: "GeometryCollection",
        geometries: [],
      }),
    /splitter cannot be a GeometryCollection/,
    "rejects GeometryCollection splitter"
  );
  t.throws(
    () =>
      callRaw(
        validLine,
        feature({
          type: "GeometryCollection",
          geometries: [],
        })
      ),
    /splitter cannot be a GeometryCollection/,
    "rejects Feature<GeometryCollection> splitter"
  );
  t.throws(
    () => callRaw({ type: "LineString", coordinates: [] }, validPt),
    /at least 2 positions/,
    "rejects empty LineString cleanly"
  );
  t.throws(
    () => callRaw({ type: "LineString", coordinates: [[5, 0]] }, validPt),
    /at least 2 positions/,
    "rejects 1-position LineString"
  );
  t.throws(
    () => callRaw(validLine, { type: "LineString", coordinates: [] }),
    /at least 2 positions/,
    "rejects empty LineString splitter"
  );
  t.throws(
    () => callRaw(validLine, { type: "Polygon", coordinates: [] }),
    /at least one ring/,
    "rejects empty Polygon splitter"
  );
  t.throws(
    () =>
      callRaw(validLine, {
        type: "Polygon",
        coordinates: [
          [
            [0, -1],
            [5, -1],
            [5, 1],
            [0, 1],
            [0, -1],
          ],
          [],
        ],
      }),
    /at least 4 positions/,
    "rejects empty hole ring in Polygon splitter"
  );
  t.throws(
    () =>
      callRaw(validLine, {
        type: "Polygon",
        coordinates: [
          [
            [0, -1],
            [5, -1],
            [5, 1],
            [0, 1],
          ],
        ],
      }),
    /first and last Position/,
    "rejects unclosed Polygon ring"
  );
  t.throws(
    () =>
      callRaw(
        validLine,
        lineString([
          [5, NaN],
          [5, 1],
        ])
      ),
    /finite numbers/,
    "rejects NaN in splitter before truncate"
  );
  t.throws(
    () =>
      callRaw(
        validLine,
        lineString([
          [5, Infinity],
          [5, 1],
        ])
      ),
    /finite numbers/,
    "rejects Infinity in splitter before truncate"
  );
  t.throws(
    () =>
      callRaw(
        lineString([
          [0, 0],
          [NaN, 0],
          [10, 0],
        ]),
        validPt
      ),
    /finite numbers/,
    "rejects NaN in line"
  );
  t.throws(
    () =>
      callRaw(
        lineString([
          [0, 0, NaN],
          [10, 0, 1],
        ]),
        validPt
      ),
    /finite numbers/,
    "rejects non-finite Z coordinate in line"
  );
  t.throws(
    () =>
      callRaw(
        validLine,
        lineString([
          [5, -1, Infinity],
          [5, 1, 0],
        ])
      ),
    /finite numbers/,
    "rejects non-finite Z coordinate in splitter"
  );

  const sparseLine: Position[] = [];
  sparseLine[0] = [0, 0];
  sparseLine[2] = [10, 0];
  t.throws(
    () => callRaw({ type: "LineString", coordinates: sparseLine }, validPt),
    /sparse/,
    "rejects sparse coordinates in line"
  );
  const sparsePos: number[] = [];
  sparsePos[0] = 5;
  sparsePos[2] = 0;
  t.throws(
    () => callRaw(validLine, { type: "Point", coordinates: sparsePos }),
    /finite numbers/,
    "rejects sparse Position in splitter"
  );
  t.end();
});

test("turf-line-split -- preserve cloned properties and isolate coordinates (LSP-A6)", (t) => {
  const props = { name: "Main St", lanes: 2 };
  const line = lineString(
    [
      [0, 0],
      [10, 0],
    ],
    props
  );

  const pointSplit = lineSplit(line, point([5, 0])).features;
  t.equal(pointSplit.length, 2, "point split produces 2 pieces");
  t.deepEqual(pointSplit[0].properties, props, "piece 0 preserves properties");
  t.deepEqual(pointSplit[1].properties, props, "piece 1 preserves properties");
  t.notEqual(pointSplit[0].properties, props, "piece 0 properties cloned");
  t.notEqual(
    pointSplit[0].properties,
    pointSplit[1].properties,
    "sibling pieces do not alias properties"
  );
  t.notEqual(
    pointSplit[0].geometry.coordinates[0],
    line.geometry.coordinates[0],
    "output coordinates do not alias input line"
  );
  t.notEqual(
    pointSplit[0].geometry.coordinates[1],
    pointSplit[1].geometry.coordinates[0],
    "adjacent split pieces do not alias shared split coordinate"
  );

  const multiSplit = lineSplit(
    line,
    lineString([
      [3, -1],
      [3, 1],
      [7, 1],
      [7, -1],
    ])
  ).features;
  t.equal(multiSplit.length, 3, "line splitter produces 3 pieces");
  for (let i = 0; i < multiSplit.length; i++) {
    t.deepEqual(
      multiSplit[i].properties,
      props,
      `multiSplit piece ${i} preserves properties`
    );
    t.notEqual(
      multiSplit[i].properties,
      props,
      `multiSplit piece ${i} properties cloned`
    );
  }
  t.notEqual(
    multiSplit[0].properties,
    multiSplit[1].properties,
    "multiSplit sibling properties isolated"
  );

  const nullPropsLine: Feature<LineString> = {
    type: "Feature",
    properties: null,
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 0],
        [10, 0],
      ],
    },
  };
  const nullPropsSplit = lineSplit(nullPropsLine, point([5, 0])).features;
  t.equal(nullPropsSplit.length, 2, "null properties line splits into 2");
  t.equal(nullPropsSplit[0].properties, null, "piece 0 preserves null props");
  t.equal(nullPropsSplit[1].properties, null, "piece 1 preserves null props");
  t.end();
});

test("turf-line-split -- duplicate vertices and micro-segments near crossing", (t) => {
  const isMonotoneNoDup = (coords: Position[]) => {
    for (let i = 0; i < coords.length - 1; i++) {
      if (coords[i + 1][0] < coords[i][0]) return false;
      if (
        coords[i][0] === coords[i + 1][0] &&
        coords[i][1] === coords[i + 1][1]
      ) {
        return false;
      }
    }
    return true;
  };

  const dupLine = lineString([
    [0, 0.3],
    [5, 0.3],
    [5, 0.3],
    [10, 0.3],
  ]);
  const dupSplitter = lineString([
    [4.3, -0.4],
    [5.7, 1.0],
  ]);
  t.deepEqual(
    lineSplit(dupLine, dupSplitter).features.map((f) => f.geometry.coordinates),
    [
      [
        [0, 0.3],
        [5, 0.3],
      ],
      [
        [5, 0.3],
        [10, 0.3],
      ],
    ],
    "duplicate interior vertex produces 2 clean pieces"
  );

  const tripleDupLine = lineString([
    [0, 0.3],
    [5, 0.3],
    [5, 0.3],
    [5, 0.3],
    [10, 0.3],
  ]);
  t.deepEqual(
    lineSplit(tripleDupLine, dupSplitter).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [
        [0, 0.3],
        [5, 0.3],
      ],
      [
        [5, 0.3],
        [10, 0.3],
      ],
    ],
    "triple duplicate interior vertex produces 2 clean pieces"
  );

  let horizBad = 0;
  for (let i = 1; i <= 50; i++) {
    const y = i * 0.1 + 0.03;
    const res = lineSplit(
      lineString([
        [0, y],
        [5, y],
        [5, y],
        [10, y],
      ]),
      lineString([
        [4.3, y - 0.7],
        [5.7, y + 0.7],
      ])
    ).features;
    if (
      res.length !== 2 ||
      !res.every((f) => isMonotoneNoDup(f.geometry.coordinates))
    ) {
      horizBad++;
    }
  }
  t.equal(horizBad, 0, "0/50 horizontal duplicate-vertex sweep failures");

  let diagBad = 0;
  for (let i = 1; i <= 100; i++) {
    const mx = Number((1.1 + i * 0.13).toFixed(2));
    const my = Number((0.3 + i * 0.11).toFixed(2));
    const res = lineSplit(
      lineString([
        [mx - 5, my - 3],
        [mx, my],
        [mx, my],
        [mx + 5, my + 3],
      ]),
      lineString([
        [mx - 0.7, my + 0.9],
        [mx + 0.7, my - 0.9],
      ])
    ).features;
    if (
      res.length !== 2 ||
      !res.every((f) => isMonotoneNoDup(f.geometry.coordinates))
    ) {
      diagBad++;
    }
  }
  t.equal(diagBad, 0, "0/100 diagonal duplicate-vertex sweep failures");

  t.equal(
    lineSplit(
      lineString([
        [-3.94931, 3.22282],
        [4.015580067812009, 3.22282],
        [4.015580067812009, 3.22282],
      ]),
      lineString([
        [2.39669, 0.51239],
        [4.22433, 3.57232],
      ])
    ).features.length,
    1,
    "duplicate endpoint touch stays unsplit"
  );

  t.equal(
    lineSplit(
      lineString([
        [5, 0.3],
        [5, 0.3],
        [0, 0.3],
      ]),
      dupSplitter
    ).features.length,
    1,
    "duplicate startpoint touch stays unsplit"
  );

  const clampedMicro = lineSplit(
    lineString([
      [0, 0],
      [5 - 5e-13, 0],
      [5 - 1e-13, 0],
      [10, 0],
    ]),
    lineString([
      [4.3, -0.7],
      [5.7, 0.7],
    ])
  ).features;
  t.equal(
    clampedMicro.length,
    2,
    "clamped-endpoint micro-segment near crossing produces 2 pieces"
  );
  t.ok(
    clampedMicro.every((f) => isMonotoneNoDup(f.geometry.coordinates)),
    "clamped-endpoint micro-segment pieces have no backwards fold"
  );

  const straddlingMicro = lineSplit(
    lineString([
      [0, 0],
      [5 - 5e-13, 0],
      [5 + 5e-13, 0],
      [10, 0],
    ]),
    lineString([
      [4.3, -0.7],
      [5.7, 0.7],
    ])
  ).features;
  t.equal(
    straddlingMicro.length,
    2,
    "straddling micro-segment produces 2 pieces"
  );
  t.ok(
    straddlingMicro.every((f) => isMonotoneNoDup(f.geometry.coordinates)),
    "straddling micro-segment pieces are forward-monotone"
  );

  t.equal(
    lineSplit(
      lineString([
        [1e-7 - 5e-13, 1e-7 - 5e-13],
        [1e-7 - 5e-13, 1e-7 - 5e-13],
        [10, 10],
      ]),
      point([1e-7, 1e-7])
    ).features.length,
    1,
    "near-start Point on duplicate start vertex does not emit degenerate piece"
  );
  t.end();
});

test("turf-line-split -- large-extent projected lines crossing near origin", (t) => {
  const scales = [
    { label: "10km (1e4)", baseA: 1e4, baseB: 7e3 },
    { label: "100km (1e5)", baseA: 1e5, baseB: 7e4 },
    { label: "1000km (1e6)", baseA: 1e6, baseB: 7e5 },
    { label: "WebMercator (1.5e7)", baseA: 1.5e7, baseB: 1e7 },
  ];

  for (const sc of scales) {
    let diagMissed = 0;
    let horizMissed = 0;
    for (let i = 0; i < 100; i++) {
      const a = sc.baseA + i * 12.34;
      const b = sc.baseB + i * 5.43;
      const diagSplit = lineSplit(
        lineString([
          [-a, -b],
          [a + 0.3, b - 0.2],
        ]),
        lineString([
          [-a - 100, b + 17.3],
          [a + 100, -b - 19.1],
        ])
      );
      if (diagSplit.features.length !== 2) diagMissed++;

      const y = (i - 50) * 0.11 + 0.33000000000000007;
      const horizSplit = lineSplit(
        lineString([
          [-sc.baseA, y],
          [sc.baseA, y],
        ]),
        lineString([
          [-sc.baseA - sc.baseA * 0.06, -sc.baseB + 21.9 + i * 0.37],
          [sc.baseA + sc.baseA * 0.06, sc.baseB + 9.3 - i * 0.29],
        ])
      );
      if (horizSplit.features.length !== 2) horizMissed++;
    }
    t.equal(diagMissed, 0, `${sc.label} diagonal origin crossing 0/100 misses`);
    t.equal(
      horizMissed,
      0,
      `${sc.label} horizontal origin crossing 0/100 misses`
    );
  }

  t.equal(
    lineSplit(
      lineString([
        [-15000000, 0.33000000000000007],
        [15000000, 0.33000000000000007],
      ]),
      lineString([
        [-16000000, -10000000 + 21.9],
        [16000000, 10000000 + 9.3],
      ])
    ).features.length,
    2,
    "WebMercator exact horizontal line splits near origin"
  );

  t.equal(
    lineSplit(
      lineString([
        [-15000000, -10000000],
        [15000000, 10000000],
      ]),
      polygon([
        [
          [-5000, -5000],
          [5000, -5000],
          [5000, 5000],
          [-5000, 5000],
          [-5000, -5000],
        ],
      ])
    ).features.length,
    3,
    "WebMercator line split by polygon near origin produces 3 pieces"
  );

  const pointOnLarge = lineSplit(
    lineString([
      [-15000000, 0],
      [0, 0],
      [15000000, 0],
    ]),
    point([1e-7, 0])
  ).features;
  t.equal(pointOnLarge.length, 2, "user Point splits large-extent line");
  t.equal(
    pointOnLarge[1].geometry.coordinates[0][0],
    1e-7,
    "user Point on large-extent line is not over-snapped to vertex"
  );
  t.end();
});

/**
 * Colorize FeatureCollection
 *
 * @param {FeatureCollection|Feature<any>} geojson Feature or FeatureCollection
 * @returns {FeatureCollection<any>} colorized FeatureCollection
 */
function colorize(geojson: FeatureCollection) {
  const results: Feature[] = [];
  featureEach(geojson, (feature, index) => {
    const r = index % 2 === 0 ? "F" : "0";
    const g = "0";
    const b = index % 2 === 0 ? "0" : "F";
    feature.properties = Object.assign(
      {
        stroke: "#" + r + g + b,
        "stroke-width": 10,
      },
      feature.properties
    );
    results.push(feature);
  });
  return featureCollection(results);
}

test("turf-line-split -- projected Point/MultiPoint cancellation & reversal symmetry (C76-F1)", (t) => {
  for (const [label, scale] of [
    ["10km", 1e4],
    ["100km", 1e5],
    ["1000km", 1e6],
    ["10000km", 1e7],
  ] as const) {
    const fig8 = lineString([
      [1.1 * scale, 0.7 * scale],
      [0, 0],
      [0.11, -scale],
      [0.11, scale],
    ]);
    t.equal(
      lineSplit(fig8, point([0.11, 0.07])).features.length,
      3,
      `${label} figure-8 split by exact collinear Point emits 3 pieces`
    );

    const retraceFwd = lineString([
      [0, 0],
      [1.1 * scale, 0.7 * scale],
      [0, 0],
    ]);
    const retraceRev = lineString([
      [1.1 * scale, 0.7 * scale],
      [0, 0],
      [1.1 * scale, 0.7 * scale],
    ]);
    t.equal(
      lineSplit(retraceFwd, point([0.11, 0.07])).features.length,
      3,
      `${label} forward retracing line split by exact Point emits 3 pieces`
    );
    t.equal(
      lineSplit(retraceRev, point([0.11, 0.07])).features.length,
      3,
      `${label} reversed retracing line split by exact Point emits 3 pieces`
    );
    t.equal(
      lineSplit(
        retraceRev,
        multiPoint([
          [0.11, 0.07],
          [0.22, 0.14],
        ])
      ).features.length,
      5,
      `${label} retracing line split by MultiPoint emits 5 pieces`
    );

    let sweepFails = 0;
    for (let i = 1; i <= 50; i++) {
      const px = Number((0.0011 * i).toFixed(7));
      const py = Number((0.0007 * i).toFixed(7));
      if (lineSplit(retraceFwd, point([px, py])).features.length !== 3) {
        sweepFails++;
      }
    }
    t.equal(sweepFails, 0, `${label} 0/50 single-Point retracing sweep misses`);
  }

  let wmFig8Fails = 0;
  let wmRetraceFails = 0;
  for (let i = 1; i <= 50; i++) {
    const a = 7000000 + i * 100000;
    const b = 3000000 + i * 70000;
    const px = Number((a * 1e-7).toFixed(7));
    const py = Number((b * 1e-7).toFixed(7));
    const fig8 = lineString([
      [a, b],
      [0, 0],
      [px, -b],
      [px, b],
    ]);
    if (lineSplit(fig8, point([px, py])).features.length !== 3) wmFig8Fails++;
    const retrace = lineString([
      [0, 0],
      [a, b],
      [0, 0],
    ]);
    if (lineSplit(retrace, point([px, py])).features.length !== 3) {
      wmRetraceFails++;
    }
  }
  t.equal(wmFig8Fails, 0, "WebMercator figure-8 exact Point 0/50 misses");
  t.equal(wmRetraceFails, 0, "WebMercator retracing exact Point 0/50 misses");

  const wmRetrace = lineString([
    [-15000000, -10000000],
    [15000000, 10000000],
    [-15000000, -10000000],
  ]);
  t.equal(
    lineSplit(
      wmRetrace,
      multiPoint([
        [0.3, 0.2],
        [0.6, 0.4],
      ])
    ).features.length,
    5,
    "WebMercator retracing diagonal + MultiPoint splits both legs cleanly"
  );

  const wmSymFig8 = lineString([
    [-12345679, -8765431],
    [12345679, 8765431],
    [1.2345679, -8765431],
    [1.2345679, 8765431],
  ]);
  t.equal(
    lineSplit(wmSymFig8, point([1.2345679, 0.8765431])).features.length,
    3,
    "WebMercator symmetric figure-8 splits both legs at exact crossing"
  );

  const wmOffsetFig8 = lineString([
    [-15000000 + 0.3, -10000000 + 0.2],
    [15000000 + 0.3, 10000000 + 0.2],
    [15000000 + 0.3, -10000000 + 0.2],
    [-15000000 + 0.3, 10000000 + 0.2],
  ]);
  t.equal(
    lineSplit(wmOffsetFig8, point([0.3, 0.2])).features.length,
    3,
    "WebMercator offset figure-8 splits both legs at [0.3, 0.2]"
  );
  t.end();
});

test("turf-line-split -- tight intersection tolerance prevents hairpin hallucination & preserves narrow crossings (C76-F1)", (t) => {
  const wmHairpin = lineString([
    [0, 0],
    [15000000, 0],
    [15000000, 2e-7],
    [0, 2e-7],
  ]);
  const wmStopShort = lineString([
    [7500000, -10],
    [7500000, 1e-7],
  ]);
  const hairpinOut = lineSplit(wmHairpin, wmStopShort).features;
  t.equal(
    hairpinOut.length,
    2,
    "WebMercator hairpin with 2e-7 gap only splits crossed leg"
  );
  t.deepEqual(
    hairpinOut[1].geometry.coordinates.slice(-2),
    [
      [15000000, 2e-7],
      [0, 2e-7],
    ],
    "non-intersecting parallel leg at y=2e-7 is not deformed"
  );

  const wmHoriz = lineString([
    [0, 0],
    [15000000, 0],
  ]);
  for (const width of [1e-5, 1e-6, 4e-7, 2e-7, 1e-7]) {
    const x0 = 5000000;
    const x1 = Number((x0 + width).toFixed(7));
    const narrowPoly = polygon([
      [
        [x0, -10],
        [x1, -10],
        [x1, 10],
        [x0, 10],
        [x0, -10],
      ],
    ]);
    t.equal(
      lineSplit(wmHoriz, narrowPoly).features.length,
      3,
      `WebMercator line + narrow polygon width ${width} preserves both crossings`
    );
  }

  t.equal(
    lineSplit(
      lineString([
        [-10, 0.33],
        [10, 0.33],
      ]),
      lineString([
        [0.1, -15000000],
        [1.7, 15000000],
      ])
    ).features.length,
    2,
    "short line crossed by right-entering WebMercator splitter still splits cleanly"
  );
  t.end();
});

test("turf-line-split -- RFC 7946 6-element 3D bbox & antimeridian bbox safety (C76-F2)", (t) => {
  const plainLine = lineString([
    [0, 0],
    [10, 0],
  ]);
  const negZPt: Feature<Point> = {
    type: "Feature",
    bbox: [5, 0, -50, 5, 0, -50],
    properties: {},
    geometry: { type: "Point", coordinates: [5, 0, -50] },
  };
  t.equal(
    lineSplit(plainLine, negZPt).features.length,
    2,
    "3D Point with negative minZ 6-element bbox splits line"
  );

  const alpsLine = lineString([
    [0, 45],
    [20, 45],
  ]);
  const alpsPt: Feature<Point> = {
    type: "Feature",
    bbox: [10, 45, 500, 10, 45, 500],
    properties: {},
    geometry: { type: "Point", coordinates: [10, 45, 500] },
  };
  t.equal(
    lineSplit(alpsLine, alpsPt).features.length,
    2,
    "Alps 3D Point [10,45,500] with 6-element bbox splits line"
  );

  const nycLine2d = lineString([
    [-74.1, 40.7],
    [-73.9, 40.7],
  ]);
  const nycPt3d: Feature<Point> = {
    type: "Feature",
    bbox: [-74.0, 40.7, 12, -74.0, 40.7, 12],
    properties: {},
    geometry: { type: "Point", coordinates: [-74.0, 40.7, 12] },
  };
  t.equal(
    lineSplit(nycLine2d, nycPt3d).features.length,
    2,
    "NYC 3D Point [-74.0,40.7,12] with 6-element bbox splits 2D line"
  );

  const nycLine3d: Feature<LineString> = {
    type: "Feature",
    bbox: [-74.1, 40.7, 10, -73.9, 40.7, 15],
    properties: { route: "A" },
    geometry: {
      type: "LineString",
      coordinates: [
        [-74.1, 40.7, 10],
        [-73.9, 40.7, 15],
      ],
    },
  };
  const nycLineBefore = JSON.stringify(nycLine3d);
  t.equal(
    lineSplit(nycLine3d, nycPt3d).features.length,
    2,
    "NYC 3D LineString (6-element bbox) + 3D Point (6-element bbox) splits"
  );
  t.equal(
    lineSplit(
      nycLine3d,
      multiPoint([
        [-80, 30],
        [-74.0, 40.7],
      ])
    ).features.length,
    2,
    "NYC 3D LineString (6-element bbox) + MultiPoint with leading miss splits"
  );
  t.equal(
    lineSplit(
      nycLine3d,
      lineString([
        [-74.1, 40.6],
        [-74.1, 40.8],
        [-74.0, 40.8],
        [-74.0, 40.6],
      ])
    ).features.length,
    2,
    "NYC 3D LineString (6-element bbox) + LineString touching start & mid splits"
  );
  t.equal(
    lineSplit(
      nycLine3d,
      polygon([
        [
          [-74.1, 40.6],
          [-74.0, 40.6],
          [-74.0, 40.8],
          [-74.1, 40.8],
          [-74.1, 40.6],
        ],
      ])
    ).features.length,
    2,
    "NYC 3D LineString (6-element bbox) + Polygon touching start & mid splits"
  );
  t.equal(
    JSON.stringify(nycLine3d),
    nycLineBefore,
    "caller 3D LineString 6-element bbox is not mutated"
  );

  const amLine: Feature<LineString> = {
    type: "Feature",
    bbox: [175, -10, -175, 10],
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: [
        [175, 0],
        [185, 0],
      ],
    },
  };
  t.equal(
    lineSplit(
      amLine,
      multiPoint([
        [0, 0],
        [180, 0],
      ])
    ).features.length,
    2,
    "antimeridian-bbox LineString + MultiPoint splits cleanly"
  );
  t.equal(
    lineSplit(
      amLine,
      lineString([
        [175, -1],
        [175, 1],
        [180, 1],
        [180, -1],
      ])
    ).features.length,
    2,
    "antimeridian-bbox LineString + LineString touching start & mid splits"
  );
  t.end();
});

test("turf-line-split -- preserve 3D/4D vertex Z/M on exact vertex splits (C76-F3)", (t) => {
  const line3d = lineString([
    [0, 0, 100],
    [5, 0, 200],
    [10, 0, 300],
  ]);
  const expected3d = [
    [
      [0, 0, 100],
      [5, 0, 200],
    ],
    [
      [5, 0, 200],
      [10, 0, 300],
    ],
  ];

  const splitBy2dPt = lineSplit(line3d, point([5, 0])).features;
  t.deepEqual(
    splitBy2dPt.map((f) => f.geometry.coordinates),
    expected3d,
    "2D Point exact vertex split preserves line vertex Z"
  );
  t.notEqual(
    splitBy2dPt[0].geometry.coordinates[1],
    splitBy2dPt[1].geometry.coordinates[0],
    "adjacent 3D pieces do not alias split vertex array"
  );

  const splitBy2dLine = lineSplit(
    line3d,
    lineString([
      [5, -1],
      [5, 1],
    ])
  ).features;
  t.deepEqual(
    splitBy2dLine.map((f) => f.geometry.coordinates),
    expected3d,
    "2D LineString exact vertex split preserves line vertex Z consistently with 1-ULP split"
  );

  const splitBy3dPt = lineSplit(line3d, point([5, 0, 999])).features;
  t.deepEqual(
    splitBy3dPt.map((f) => f.geometry.coordinates),
    [
      [
        [0, 0, 100],
        [5, 0, 999],
      ],
      [
        [5, 0, 999],
        [10, 0, 300],
      ],
    ],
    "3D Point exact vertex split preserves explicit 3D splitter Z"
  );

  const line4d = lineString([
    [0, 0, 10, 1000],
    [5, 0, 20, 2000],
    [10, 0, 30, 3000],
  ]);
  t.deepEqual(
    lineSplit(line4d, point([5, 0])).features.map(
      (f) => f.geometry.coordinates
    ),
    [
      [
        [0, 0, 10, 1000],
        [5, 0, 20, 2000],
      ],
      [
        [5, 0, 20, 2000],
        [10, 0, 30, 3000],
      ],
    ],
    "2D Point exact vertex split on 4D line preserves Z and M"
  );
  t.end();
});
