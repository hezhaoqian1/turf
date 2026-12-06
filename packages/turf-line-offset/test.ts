import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { truncate } from "@turf/truncate";
import {
  featureCollection,
  lengthToDegrees,
  lineString,
  multiLineString,
  point,
  polygon,
} from "@turf/helpers";
import type { Feature, LineString, MultiLineString, Position } from "geojson";
import { lineOffset } from "./index.js";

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
// fixtures = fixtures.filter(fixture => fixture.name === 'polygon');

test("turf-line-offset", (t) => {
  fixtures.forEach((fixture) => {
    const name = fixture.name;
    const geojson = fixture.geojson as any;
    const properties = geojson.properties || {};
    const distance = properties.distance || 50;
    const units = properties.units;

    const output = truncate(lineOffset(geojson, distance, { units: units }), {
      precision: 4,
    });
    output.properties!.stroke = "#00F";
    const results = featureCollection([output, geojson]);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + name + ".geojson", results);
    t.deepEqual(
      results,
      loadJsonFileSync(directories.out + name + ".geojson"),
      name
    );
  });
  t.end();
});

test("turf-line-offset - Throws Errors", (t) => {
  const line = lineString([
    [10, 10],
    [0, 0],
  ]);
  t.throws(() => (lineOffset as any)(), /geojson is required/);
  t.throws(() => (lineOffset as any)(line), /distance is required/);
  t.end();
});

test("turf-line-offset - Support Geometry Objects", (t) => {
  const line = lineString([
    [10, 10],
    [0, 0],
  ]);
  t.ok(lineOffset(line.geometry, 10), "Geometry Object");
  t.end();
});

test("turf-line-offset - Prevent Input Mutation", (t) => {
  const line = lineString([
    [10, 10],
    [0, 0],
  ]);
  const before = JSON.parse(JSON.stringify(line));
  lineOffset(line.geometry, 10);

  t.deepEqual(line, before, "input does not mutate");
  t.end();
});

const callRaw = lineOffset as unknown as (...args: unknown[]) => unknown;

function allFinitePositions(coords: Position[]): boolean {
  return coords.every(
    (pos) =>
      Array.isArray(pos) &&
      pos.length >= 2 &&
      pos.every((v) => typeof v === "number" && Number.isFinite(v))
  );
}

function posClose(a: Position, b: Position, tol = 1e-12): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;
}

test("turf-line-offset - LOFF-1 duplicate consecutive and degenerate vertices", (t) => {
  const clean = lineOffset(
    lineString([
      [0, 0],
      [1, 0],
      [2, 0],
    ]),
    10
  ).geometry.coordinates;
  const dupMid = lineOffset(
    lineString([
      [0, 0],
      [1, 0],
      [1, 0],
      [2, 0],
    ]),
    10
  ).geometry.coordinates;
  t.ok(allFinitePositions(dupMid), "mid duplicate produces finite coordinates");
  t.deepEqual(dupMid, clean, "mid duplicate matches deduplicated offset");

  const cleanSeg = lineOffset(
    lineString([
      [0, 0],
      [1, 0],
    ]),
    10
  ).geometry.coordinates;
  const dupStart = lineOffset(
    lineString([
      [0, 0],
      [0, 0],
      [1, 0],
    ]),
    10
  ).geometry.coordinates;
  const dupEnd = lineOffset(
    lineString([
      [0, 0],
      [1, 0],
      [1, 0],
    ]),
    10
  ).geometry.coordinates;
  t.deepEqual(dupStart, cleanSeg, "leading duplicate collapsed");
  t.deepEqual(dupEnd, cleanSeg, "trailing duplicate collapsed");

  const dupMultiConsec = lineOffset(
    lineString([
      [0, 0],
      [0, 0],
      [0, 0],
      [1, 0],
      [1, 0],
    ]),
    1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.deepEqual(
    dupMultiConsec,
    [
      [0, -1],
      [1, -1],
    ],
    "multiple consecutive duplicates collapsed"
  );

  const dupCorner = lineOffset(
    lineString([
      [0, 0],
      [1, 0],
      [1, 0],
      [1, 1],
    ]),
    0.1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.equal(dupCorner.length, 3, "duplicate at corner collapses to 3 vertices");
  t.ok(
    posClose(dupCorner[0], [0, -0.1]) &&
      posClose(dupCorner[1], [1.1, -0.1]) &&
      posClose(dupCorner[2], [1.1, 1]),
    "duplicate at corner preserves miter"
  );

  const dupZeroInput = lineString([
    [0, 0],
    [0, 0],
    [1, 0],
  ]);
  const dupZero = lineOffset(dupZeroInput, 0).geometry.coordinates;
  t.deepEqual(
    dupZero,
    [
      [0, 0],
      [1, 0],
    ],
    "duplicate vertices with distance 0 emit no NaN"
  );
  t.notEqual(
    dupZero[0],
    dupZeroInput.geometry.coordinates[0],
    "distance 0 clones position arrays"
  );

  const degen2Input = lineString([
    [5, 5],
    [5, 5],
  ]);
  const degen2 = lineOffset(degen2Input, 10).geometry.coordinates;
  t.deepEqual(
    degen2,
    [
      [5, 5],
      [5, 5],
    ],
    "all-identical 2-vertex line returns finite degenerate line"
  );
  t.notEqual(
    degen2[0],
    degen2Input.geometry.coordinates[0],
    "degenerate line clones coordinates"
  );
  t.notEqual(degen2[0], degen2[1], "degenerate line uses distinct arrays");

  const degen3 = lineOffset(
    lineString([
      [5, 5],
      [5, 5],
      [5, 5],
    ]),
    10
  ).geometry.coordinates;
  t.deepEqual(
    degen3,
    [
      [5, 5],
      [5, 5],
    ],
    "all-identical 3-vertex line collapses safely without NaN"
  );

  const mlsDup = lineOffset(
    multiLineString([
      [
        [0, 0],
        [0, 0],
        [1, 0],
      ],
      [
        [5, 5],
        [5, 5],
      ],
      [
        [2, 0],
        [3, 0],
      ],
    ]),
    1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.deepEqual(
    mlsDup,
    [
      [
        [0, -1],
        [1, -1],
      ],
      [
        [5, 5],
        [5, 5],
      ],
      [
        [2, -1],
        [3, -1],
      ],
    ],
    "MultiLineString collapses duplicates and handles degenerate sub-line"
  );

  const negZeroDup = lineOffset(
    lineString([
      [-0, 0],
      [0, 0],
      [1, 0],
    ]),
    1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.deepEqual(
    negZeroDup,
    [
      [0, -1],
      [1, -1],
    ],
    "-0 and +0 treated as identical"
  );
  t.ok(Object.is(negZeroDup[0][0], 0), "normalizes -0 to +0");

  const dup3d = lineOffset(
    lineString([
      [0, 0, 10],
      [0, 0, 20],
      [1, 0, 30],
    ]),
    1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.deepEqual(
    dup3d,
    [
      [0, -1],
      [1, -1],
    ],
    "duplicate XY with distinct Z collapses without NaN"
  );

  t.end();
});

test("turf-line-offset - LOFF-2 collinear diagonal lines without miter spikes", (t) => {
  const slope3 = lineOffset(
    lineString([
      [0, 0],
      [0.1, 0.3],
      [0.3, 0.9],
    ]),
    0.1,
    { units: "degrees" }
  ).geometry.coordinates;
  const s3Len = Math.hypot(0.3, 0.9);
  const s3ExpectedMid: Position = [
    0.1 + (0.1 * 0.9) / s3Len,
    0.3 - (0.1 * 0.3) / s3Len,
  ];
  t.ok(
    posClose(slope3[1], s3ExpectedMid, 1e-12),
    "slope-3 collinear line has no midpoint jump"
  );

  const fuzzCoords: Position[] = [
    [97.53999999999999, -57.82000000000001],
    [97.53618925328998, -57.81075455736528],
    [97.53123528256695, -57.79873548194013],
  ];
  const fuzzOut = lineOffset(lineString(fuzzCoords), 0.5, {
    units: "degrees",
  }).geometry.coordinates;
  const fDx = fuzzCoords[2][0] - fuzzCoords[0][0];
  const fDy = fuzzCoords[2][1] - fuzzCoords[0][1];
  const fLen = Math.hypot(fDx, fDy);
  const fExpectedMid: Position = [
    fuzzCoords[1][0] + (0.5 * fDy) / fLen,
    fuzzCoords[1][1] - (0.5 * fDx) / fLen,
  ];
  t.ok(
    posClose(fuzzOut[1], fExpectedMid, 1e-11),
    "4.27-deg fuzz collinear hit has no backtracking spike"
  );

  const bigTinyCoords: Position[] = [
    [100, 50],
    [100 + 1e-7, 50 + 3e-7],
    [100 + 3e-7, 50 + 9e-7],
  ];
  const bigTinyOut = lineOffset(lineString(bigTinyCoords), 1e-4, {
    units: "degrees",
  }).geometry.coordinates;
  const btExpectedMid: Position = [
    bigTinyCoords[1][0] + (1e-4 * 3) / Math.hypot(1, 3),
    bigTinyCoords[1][1] - (1e-4 * 1) / Math.hypot(1, 3),
  ];
  t.ok(
    posClose(bigTinyOut[1], btExpectedMid, 1e-10),
    "large-coord tiny-segment collinear line stays accurate"
  );

  let maxErr = 0;
  for (let k = 1; k <= 200; k++) {
    const x0 = -120 + ((k * 0.73) % 240);
    const y0 = -60 + ((k * 0.41) % 120);
    const ang = k * 0.6180339887;
    const dx = Math.cos(ang) * 0.01;
    const dy = Math.sin(ang) * 0.01;
    const c: Position[] = [
      [x0, y0],
      [x0 + dx, y0 + dy],
      [x0 + dx * 2.3, y0 + dy * 2.3],
    ];
    for (const d of [1e-5, 1e-2, 0.5, -0.5]) {
      const out = lineOffset(lineString(c), d, { units: "degrees" }).geometry
        .coordinates;
      const ex = c[1][0] + (d * dy) / Math.hypot(dx, dy);
      const ey = c[1][1] - (d * dx) / Math.hypot(dx, dy);
      const err = Math.hypot(out[1][0] - ex, out[1][1] - ey);
      if (err > maxErr) maxErr = err;
    }
  }
  t.ok(maxErr < 1e-10, `collinear sweep max error < 1e-10 (got ${maxErr})`);

  t.end();
});

test("turf-line-offset - LOFF-3 180-degree hairpin reversals", (t) => {
  const hpPos = lineOffset(
    lineString([
      [0, 0],
      [1, 0],
      [0, 0],
    ]),
    1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.deepEqual(
    hpPos,
    [
      [0, -1],
      [1, -1],
      [1, 1],
      [0, 1],
    ],
    "positive offset 180-deg hairpin emits perpendicular bevel cap"
  );

  const hpNeg = lineOffset(
    lineString([
      [0, 0],
      [1, 0],
      [0, 0],
    ]),
    -1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.deepEqual(
    hpNeg,
    [
      [0, 1],
      [1, 1],
      [1, -1],
      [0, -1],
    ],
    "negative offset 180-deg hairpin emits perpendicular bevel cap"
  );

  const hpDiag = lineOffset(
    lineString([
      [0, 0],
      [0.1, 0.3],
      [0, 0],
    ]),
    0.1,
    { units: "degrees" }
  ).geometry.coordinates;
  const dLen = Math.hypot(0.1, 0.3);
  const nx = (0.1 * 0.3) / dLen;
  const ny = (-0.1 * 0.1) / dLen;
  t.equal(hpDiag.length, 4, "diagonal hairpin emits 4 vertices");
  t.ok(
    posClose(hpDiag[0], [nx, ny]) &&
      posClose(hpDiag[1], [0.1 + nx, 0.3 + ny]) &&
      posClose(hpDiag[2], [0.1 - nx, 0.3 - ny]) &&
      posClose(hpDiag[3], [-nx, -ny]),
    "diagonal hairpin matches exact offset bevel"
  );

  const zigzag = lineOffset(
    lineString([
      [0, 0],
      [2, 0],
      [1, 0],
      [3, 0],
    ]),
    0.5,
    { units: "degrees" }
  ).geometry.coordinates;
  t.deepEqual(
    zigzag,
    [
      [0, -0.5],
      [2, -0.5],
      [2, 0.5],
      [1, 0.5],
      [1, -0.5],
      [3, -0.5],
    ],
    "double backtracking zigzag preserves both bevel caps"
  );

  const hpZero = lineOffset(
    lineString([
      [0, 0],
      [1, 0],
      [0, 0],
    ]),
    0,
    { units: "degrees" }
  ).geometry.coordinates;
  t.deepEqual(
    hpZero,
    [
      [0, 0],
      [1, 0],
      [0, 0],
    ],
    "hairpin at distance 0 emits no extra duplicate vertex"
  );

  t.end();
});

test("turf-line-offset - LOFF-4 acute-corner miter limit", (t) => {
  for (const dy of [0.1, 0.01, 1e-3, 1e-6, 1e-12]) {
    const out = lineOffset(
      lineString([
        [0, 0],
        [1, 0],
        [0, dy],
      ]),
      0.1,
      { units: "degrees" }
    ).geometry.coordinates;
    t.ok(allFinitePositions(out), `outer acute dy=${dy} finite`);
    t.equal(out.length, 4, `outer acute dy=${dy} bevelled to 4 vertices`);
    const d1 = Math.hypot(out[1][0] - 1, out[1][1]);
    const d2 = Math.hypot(out[2][0] - 1, out[2][1]);
    t.ok(
      d1 <= 0.1 + 1e-12 && d2 <= 0.1 + 1e-12,
      `outer acute dy=${dy} bevel vertices stay within offset distance`
    );
  }

  for (const dy of [1e-3, 1e-6, 1e-12]) {
    const outInner = lineOffset(
      lineString([
        [0, 0],
        [1, 0],
        [0, -dy],
      ]),
      0.1,
      { units: "degrees" }
    ).geometry.coordinates;
    t.ok(allFinitePositions(outInner), `inner acute dy=-${dy} finite`);
    const d1 = Math.hypot(outInner[1][0] - 1, outInner[1][1]);
    const d2 = Math.hypot(outInner[2][0] - 1, outInner[2][1]);
    t.ok(
      d1 <= 0.1 + 1e-12 && d2 <= 0.1 + 1e-12,
      `inner acute dy=-${dy} does not explode`
    );
  }

  const outNegOuter = lineOffset(
    lineString([
      [0, 0],
      [1, 0],
      [0, -1e-6],
    ]),
    -0.1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.equal(outNegOuter.length, 4, "negative-offset outer acute bevelled");
  t.ok(
    Math.hypot(outNegOuter[1][0] - 1, outNegOuter[1][1]) <= 0.1 + 1e-12 &&
      Math.hypot(outNegOuter[2][0] - 1, outNegOuter[2][1]) <= 0.1 + 1e-12,
    "negative-offset outer acute stays within offset distance"
  );

  // Moderate acute corner with miterRatio ~4.35 (< 10) remains mitered
  const moderate = lineOffset(
    lineString([
      [0, 0],
      [1, 0],
      [0, 0.5],
    ]),
    0.1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.equal(moderate.length, 3, "moderate acute corner (< miterLimit) mitered");
  t.ok(
    posClose(moderate[1], [1.423606797749979, -0.1], 1e-12),
    "moderate acute corner matches exact miter"
  );

  // Sharp inner acute corners (< 11.48 deg) whose intersection lies on both legs stay mitered
  const rampDistDeg = lengthToDegrees(0.01, "kilometers");
  const rampExpectedX = 0.1 - rampDistDeg / Math.tan((5 * Math.PI) / 180);
  const rampInPos = lineOffset(
    lineString([
      [0, 0],
      [0.1, 0],
      [0, -0.017632698070846498],
    ]),
    0.01
  ).geometry.coordinates;
  t.equal(
    rampInPos.length,
    3,
    "10-deg inner ramp (d > 0) stays 3-vertex miter"
  );
  t.ok(
    posClose(rampInPos[1], [rampExpectedX, -rampDistDeg], 1e-11),
    "10-deg inner ramp (d > 0) matches exact inner intersection"
  );
  t.ok(
    rampInPos.every((p) => p[1] < 0),
    "10-deg inner ramp (d > 0) stays on right side of centerline"
  );

  const rampInNeg = lineOffset(
    lineString([
      [0, 0],
      [0.1, 0],
      [0, 0.017632698070846498],
    ]),
    -0.01
  ).geometry.coordinates;
  t.equal(
    rampInNeg.length,
    3,
    "10-deg inner ramp (d < 0) stays 3-vertex miter"
  );
  t.ok(
    posClose(rampInNeg[1], [rampExpectedX, rampDistDeg], 1e-11),
    "10-deg inner ramp (d < 0) matches exact inner intersection"
  );
  t.ok(
    rampInNeg.every((p) => p[1] > 0),
    "10-deg inner ramp (d < 0) stays on left side of centerline"
  );

  const vBackDist = 0.05 * (Math.hypot(10, 1) + 10);
  const vInPos = lineOffset(
    lineString([
      [0, 0],
      [10, 0],
      [0, -1],
    ]),
    0.05,
    { units: "degrees" }
  ).geometry.coordinates;
  t.equal(
    vInPos.length,
    3,
    "5.71-deg inner V-turn (d > 0) stays 3-vertex miter"
  );
  t.ok(
    posClose(vInPos[1], [10 - vBackDist, -0.05], 1e-11),
    "5.71-deg inner V-turn (d > 0) matches exact inner intersection"
  );
  t.ok(
    vInPos.every((p) => p[1] < 0),
    "5.71-deg inner V-turn (d > 0) does not cross centerline"
  );

  const vInNeg = lineOffset(
    lineString([
      [0, 0],
      [10, 0],
      [0, 1],
    ]),
    -0.05,
    { units: "degrees" }
  ).geometry.coordinates;
  t.equal(
    vInNeg.length,
    3,
    "5.71-deg inner V-turn (d < 0) stays 3-vertex miter"
  );
  t.ok(
    posClose(vInNeg[1], [10 - vBackDist, 0.05], 1e-11),
    "5.71-deg inner V-turn (d < 0) matches exact inner intersection"
  );
  t.ok(
    vInNeg.every((p) => p[1] > 0),
    "5.71-deg inner V-turn (d < 0) does not cross centerline"
  );

  // Sharp inner acute corners where intersection falls past a finite leg remain bevelled
  const vShortBoth = lineOffset(
    lineString([
      [0, 0],
      [10, 0],
      [0, -1],
    ]),
    0.6,
    { units: "degrees" }
  ).geometry.coordinates;
  t.equal(
    vShortBoth.length,
    4,
    "5.71-deg inner V-turn bevels when backDist > both legs"
  );
  t.ok(
    Math.hypot(vShortBoth[1][0] - 10, vShortBoth[1][1]) <= 0.6 + 1e-12 &&
      Math.hypot(vShortBoth[2][0] - 10, vShortBoth[2][1]) <= 0.6 + 1e-12,
    "5.71-deg inner V-turn short-leg bevel stays within offset distance"
  );

  const vAsymLeg = lineOffset(
    lineString([
      [0, 0],
      [10, 0],
      [9.5, -0.05],
    ]),
    0.05,
    { units: "degrees" }
  ).geometry.coordinates;
  t.equal(
    vAsymLeg.length,
    4,
    "5.71-deg inner V-turn bevels when backDist exceeds shorter leg"
  );
  t.ok(
    Math.hypot(vAsymLeg[1][0] - 10, vAsymLeg[1][1]) <= 0.05 + 1e-12 &&
      Math.hypot(vAsymLeg[2][0] - 10, vAsymLeg[2][1]) <= 0.05 + 1e-12,
    "5.71-deg inner V-turn asymmetric-leg bevel stays within offset distance"
  );

  const innerShortNeg = lineOffset(
    lineString([
      [0, 0],
      [1, 0],
      [0, 1e-3],
    ]),
    -0.1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.equal(
    innerShortNeg.length,
    4,
    "negative-offset short-leg inner acute bevels cleanly"
  );
  t.ok(
    Math.hypot(innerShortNeg[1][0] - 1, innerShortNeg[1][1]) <= 0.1 + 1e-12 &&
      Math.hypot(innerShortNeg[2][0] - 1, innerShortNeg[2][1]) <= 0.1 + 1e-12,
    "negative-offset short-leg inner acute stays within offset distance"
  );

  t.end();
});

test("turf-line-offset - LOFF-5 deep-clone properties", (t) => {
  const date = new Date("2025-01-01T00:00:00Z");
  const regex = /abc/gi;
  const nullProto = Object.create(null) as Record<string, unknown>;
  nullProto.k = "v";
  const line = lineString(
    [
      [-83, 30],
      [-84, 36],
      [-78, 41],
    ],
    {
      stroke: "#F00",
      nested: { arr: [1, { deep: "orig" }], date, regex, nullProto },
    }
  );
  const out = lineOffset(line, 2, { units: "miles" });
  t.notEqual(out.properties, line.properties, "LineString properties cloned");
  out.properties!.stroke = "#00F";
  const outNested = out.properties!.nested as {
    arr: [number, { deep: string }];
    date: Date;
    regex: RegExp;
    nullProto: Record<string, unknown>;
  };
  outNested.arr.push(99 as unknown as number);
  outNested.arr[1].deep = "mutated";
  outNested.date.setUTCFullYear(1999);
  outNested.regex.lastIndex = 5;
  outNested.nullProto.k = "changed";

  t.equal(line.properties!.stroke, "#F00", "top-level property unmutated");
  t.equal(line.properties!.nested.arr.length, 2, "nested array unmutated");
  t.equal(
    (line.properties!.nested.arr[1] as { deep: string }).deep,
    "orig",
    "deep nested object unmutated"
  );
  t.equal(
    line.properties!.nested.date.getUTCFullYear(),
    2025,
    "Date property cloned"
  );
  t.equal(line.properties!.nested.regex.lastIndex, 0, "RegExp property cloned");
  t.equal(
    line.properties!.nested.nullProto.k,
    "v",
    "null-prototype property cloned"
  );
  t.equal(
    Object.getPrototypeOf(outNested.nullProto),
    null,
    "null prototype preserved"
  );

  const mls = multiLineString(
    [
      [
        [0, 0],
        [1, 0],
      ],
      [
        [0, 1],
        [1, 1],
      ],
    ],
    { stroke: "#F00", meta: { tag: "a" } }
  );
  const mlsOut = lineOffset(mls, 10);
  t.notEqual(
    mlsOut.properties,
    mls.properties,
    "MultiLineString properties cloned"
  );
  mlsOut.properties!.stroke = "#00F";
  (mlsOut.properties!.meta as { tag: string }).tag = "b";
  t.equal(mls.properties!.stroke, "#F00", "MLS top-level unmutated");
  t.equal(mls.properties!.meta.tag, "a", "MLS nested unmutated");

  const nullPropLine: Feature<LineString> = {
    type: "Feature",
    properties: null,
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 0],
        [1, 0],
      ],
    },
  };
  t.deepEqual(
    lineOffset(nullPropLine, 10).properties,
    {},
    "LineString properties: null returns {}"
  );

  const nullPropMls: Feature<MultiLineString> = {
    type: "Feature",
    properties: null,
    geometry: {
      type: "MultiLineString",
      coordinates: [
        [
          [0, 0],
          [1, 0],
        ],
      ],
    },
  };
  t.deepEqual(
    lineOffset(nullPropMls, 10).properties,
    {},
    "MultiLineString properties: null returns {}"
  );

  const circular: Record<string, unknown> = { name: "loop" };
  circular.self = circular;
  const circOut = lineOffset(
    lineString(
      [
        [0, 0],
        [1, 0],
      ],
      circular
    ),
    10
  );
  t.notEqual(circOut.properties, circular, "circular properties cloned");
  t.equal(
    circOut.properties!.self,
    circOut.properties,
    "circular reference preserved on clone"
  );

  const protoProps = JSON.parse('{"__proto__":{"polluted":true},"ok":1}');
  const protoOut = lineOffset(
    lineString(
      [
        [0, 0],
        [1, 0],
      ],
      protoProps
    ),
    10
  );
  t.equal(
    ({} as Record<string, unknown>).polluted,
    undefined,
    "does not pollute Object.prototype"
  );
  t.equal(protoOut.properties!.ok, 1, "sibling property preserved");

  t.end();
});

test("turf-line-offset - LOFF-6 strict validation and hypot scale safety", (t) => {
  const validLine = lineString([
    [0, 0],
    [1, 0],
  ]);

  // distance validation
  for (const badDist of [
    NaN,
    Infinity,
    -Infinity,
    "",
    true,
    false,
    [],
    "50",
    {},
  ]) {
    t.throws(
      () => callRaw(validLine, badDist),
      /distance must be a finite number/,
      `rejects distance=${
        typeof badDist === "number" ? String(badDist) : JSON.stringify(badDist)
      }`
    );
  }
  t.throws(
    () => callRaw(validLine, null),
    /distance is required/,
    "rejects distance=null"
  );
  t.ok(
    allFinitePositions(
      lineOffset(validLine, 1e308, { units: "radians" }).geometry.coordinates
    ),
    "large finite distance wraps cleanly via lengthToDegrees"
  );
  t.deepEqual(
    lineOffset(validLine, -0, { units: "degrees" }).geometry.coordinates,
    [
      [0, 0],
      [1, 0],
    ],
    "handles -0 distance cleanly"
  );

  // options validation
  for (const badOpts of [null, [], "bad", 123, false, 0, ""]) {
    t.throws(
      () => callRaw(validLine, 10, badOpts),
      /options is invalid/,
      `rejects options=${JSON.stringify(badOpts)}`
    );
  }
  t.ok(lineOffset(validLine, 10, undefined), "accepts options=undefined");
  t.ok(
    lineOffset(validLine, 10, { units: undefined }),
    "accepts options.units=undefined"
  );

  // units validation (including empty MultiLineString)
  t.throws(
    () => callRaw(validLine, 10, { units: "parsecs" }),
    /units is invalid/,
    "rejects unknown units"
  );
  t.throws(
    () => callRaw(validLine, 10, { units: null }),
    /units is invalid/,
    "rejects null units"
  );
  const emptyMls: MultiLineString = {
    type: "MultiLineString",
    coordinates: [],
  };
  t.throws(
    () => callRaw(emptyMls, 10, { units: "parsecs" }),
    /units is invalid/,
    "validates units on empty MultiLineString"
  );
  t.deepEqual(
    lineOffset(emptyMls, 10).geometry.coordinates,
    [],
    "empty MultiLineString with valid inputs returns []"
  );

  // geojson validation
  for (const badGeo of [null, undefined, "", 0, false]) {
    t.throws(
      () => callRaw(badGeo, 10),
      /geojson is required/,
      `rejects falsy geojson=${String(badGeo)}`
    );
  }
  for (const badGeo of [123, "str", true, []]) {
    t.throws(
      () => callRaw(badGeo, 10),
      /geojson/,
      `rejects non-object geojson=${JSON.stringify(badGeo)}`
    );
  }
  t.throws(
    () => callRaw(point([0, 0]), 10),
    /is not supported/,
    "rejects Point"
  );
  t.throws(
    () =>
      callRaw(
        polygon([
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ]),
        10
      ),
    /is not supported/,
    "rejects Polygon"
  );
  t.throws(
    () => callRaw({ type: "Feature", properties: {}, geometry: null }, 10),
    /is not supported/,
    "rejects Feature with null geometry"
  );

  // coordinate validation (finite, length, sparse)
  const sparseLine: Position[] = [];
  sparseLine[0] = [0, 0];
  sparseLine[2] = [1, 0];

  const sparsePos: number[] = [];
  sparsePos[0] = 0;
  sparsePos[2] = 1;

  const sparseMls: Position[][] = [];
  sparseMls[1] = [
    [0, 0],
    [1, 0],
  ];

  const badCoordInputs: [string, unknown][] = [
    ["empty LineString", { type: "LineString", coordinates: [] }],
    ["1-point LineString", { type: "LineString", coordinates: [[0, 0]] }],
    [
      "NaN lon",
      {
        type: "LineString",
        coordinates: [
          [0, 0],
          [NaN, 0],
        ],
      },
    ],
    [
      "NaN lat",
      {
        type: "LineString",
        coordinates: [
          [0, NaN],
          [1, 0],
        ],
      },
    ],
    [
      "NaN z",
      {
        type: "LineString",
        coordinates: [
          [0, 0, NaN],
          [1, 0, 0],
        ],
      },
    ],
    [
      "Infinity lon",
      {
        type: "LineString",
        coordinates: [
          [0, 0],
          [Infinity, 0],
        ],
      },
    ],
    [
      "-Infinity lat",
      {
        type: "LineString",
        coordinates: [
          [0, -Infinity],
          [1, 0],
        ],
      },
    ],
    [
      "string coord",
      {
        type: "LineString",
        coordinates: [
          ["0", 0],
          [1, 0],
        ],
      },
    ],
    [
      "1-element position",
      {
        type: "LineString",
        coordinates: [[0], [1, 0]],
      },
    ],
    ["sparse LineString", { type: "LineString", coordinates: sparseLine }],
    [
      "sparse position",
      { type: "LineString", coordinates: [sparsePos, [1, 0]] },
    ],
    [
      "sparse MultiLineString",
      { type: "MultiLineString", coordinates: sparseMls },
    ],
    [
      "MultiLineString with 1-pt subline",
      {
        type: "MultiLineString",
        coordinates: [
          [
            [0, 0],
            [1, 0],
          ],
          [[2, 0]],
        ],
      },
    ],
  ];
  for (const [label, geom] of badCoordInputs) {
    t.throws(() => callRaw(geom, 10), /coordinates/, `rejects ${label}`);
  }

  // Math.hypot underflow / overflow safety
  const under = lineOffset(
    lineString([
      [0, 0],
      [1e-165, 0],
    ]),
    1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.deepEqual(
    under,
    [
      [0, -1],
      [1e-165, -1],
    ],
    "1e-165 segment avoids underflow NaN/Infinity"
  );

  const tinyBoth = lineOffset(
    lineString([
      [0, 0],
      [1e-165, 0],
    ]),
    1e-200,
    { units: "degrees" }
  ).geometry.coordinates;
  t.ok(
    Math.abs(tinyBoth[0][1] + 1e-200) <= 1e-214 &&
      Math.abs(tinyBoth[1][1] + 1e-200) <= 1e-214,
    "1e-165 segment with 1e-200 offset avoids product underflow"
  );

  const subnormal = lineOffset(
    lineString([
      [0, 0],
      [5e-324, 5e-324],
    ]),
    1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.ok(
    posClose(subnormal[0], [Math.SQRT1_2, -Math.SQRT1_2], 1e-12),
    "subnormal diagonal segment retains full normal precision"
  );

  const over = lineOffset(
    lineString([
      [0, 0],
      [1e155, 0],
    ]),
    1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.deepEqual(
    over,
    [
      [0, -1],
      [1e155, -1],
    ],
    "1e155 segment avoids overflow zero-offset"
  );

  const hugeSpan = lineOffset(
    lineString([
      [-1e308, 0],
      [1e308, 0],
    ]),
    1,
    { units: "degrees" }
  ).geometry.coordinates;
  t.deepEqual(
    hugeSpan,
    [
      [-1e308, -1],
      [1e308, -1],
    ],
    "[-1e308, 1e308] span avoids dx overflow"
  );

  t.ok(
    allFinitePositions(
      lineOffset(
        lineString([
          [0, 1e308],
          [1, 1e308],
        ]),
        -10,
        { units: "degrees" }
      ).geometry.coordinates
    ),
    "extreme finite latitude remains finite after offset"
  );

  t.end();
});
