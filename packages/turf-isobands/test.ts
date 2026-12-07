import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { envelope } from "@turf/envelope";
import { pointGrid } from "@turf/point-grid";
import { truncate } from "@turf/truncate";
import { getCoords } from "@turf/invariant";
import { featureCollection, lineString, point } from "@turf/helpers";
import { randomPolygon } from "@turf/random";
import { gridToMatrix } from "./lib/grid-to-matrix.js";
import { matrixToGrid } from "./lib/matrix-to-grid.js";
import { isobands } from "./index.js";
import { FeatureCollection, Point, Position } from "geojson";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

const fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    json: loadJsonFileSync(directories.in + filename),
  };
});

test("isobands", (t) => {
  fixtures.forEach(({ name, json }) => {
    const options = json.properties || json;
    const { breaks, matrix, origin, cellSize } = options;

    // allow GeoJSON featureCollection or matrix
    let points = json.properties
      ? json
      : matrixToGrid(matrix, origin, cellSize, options);

    // Results
    const results = truncate(isobands(points, breaks, options));

    // Add line around point data
    results.features.push(
      lineString(getCoords(envelope(points))[0], {
        description: "Debug line for testing",
        stroke: "#F00",
        "stroke-width": 1,
      })
    );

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

test("isobands - flat data, from issue #1797", (t) => {
  const points = pointGrid(
    [-70.823364, -33.553984, -70.473175, -33.302986],
    5,
    {
      properties: { elevation: 1 },
    }
  );

  const lines = isobands(points, [0, 2]);
  t.assert(lines.features[0].geometry.coordinates[0][0].length > 4);
  t.end();
});

test("isobands -- throws", (t) => {
  const points = pointGrid([-70.823364, -33.553984, -70.473175, -33.302986], 5);

  t.throws(() => isobands(randomPolygon(), [1, 2, 3]), "invalid points");
  t.throws(() => isobands(points, ""), "invalid breaks");
  t.throws(
    () =>
      isobands(points, [1, 2, 3], {
        zProperty: "temp",
        breaksProperties: "hello",
      }),
    "invalid options"
  );

  t.end();
});

test("isobands -- checks for usable grid", (t) => {
  const input: FeatureCollection<Point> = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { z: 0 },
        geometry: {
          type: "Point",
          coordinates: [0, 0],
        },
      },
      {
        type: "Feature",
        properties: { z: 0 },
        geometry: {
          type: "Point",
          coordinates: [0, 1],
        },
      },
      {
        type: "Feature",
        properties: { z: 0 },
        geometry: {
          type: "Point",
          coordinates: [1, 1],
        },
      },
      {
        type: "Feature",
        properties: { z: 0 },
        geometry: {
          type: "Point",
          coordinates: [1e-10, 1], // almost the same lng as the first feature, but different enough to break everything
        },
      },
    ],
  };
  t.throws(() => {
    isobands(input, [0, 1], { zProperty: "z" });
  });
  t.end();
});

function makePointGrid(
  rows: unknown[][],
  lons?: number[],
  lats?: number[]
): FeatureCollection<Point> {
  const feats = [];
  for (let y = 0; y < rows.length; y++) {
    for (let x = 0; x < rows[y].length; x++) {
      feats.push(
        point([lons ? lons[x] : x, lats ? lats[y] : y], {
          elevation: rows[y][x],
        })
      );
    }
  }
  return featureCollection(feats);
}

function ringSignedArea(ring: Position[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return sum * 0.5;
}

function multiPolyArea(coords: Position[][][]): number {
  let total = 0;
  for (const poly of coords) {
    for (const ring of poly) total += ringSignedArea(ring);
  }
  return total;
}

test("isobands -- exterior grid border when perimeter is inside band", (t) => {
  const peak = makePointGrid([
    [1.2, 1.4, 1.1],
    [1.3, 7.3, 1.5],
    [1.0, 1.6, 1.2],
  ]);
  const peakRes = isobands(peak, [0, 5, 10]);
  const pBand0 = peakRes.features[0].geometry.coordinates;
  const pBand1 = peakRes.features[1].geometry.coordinates;
  t.equal(pBand0.length, 1, "peak lower band has 1 polygon");
  t.equal(pBand0[0].length, 2, "peak lower band has outer ring + hole");
  t.ok(ringSignedArea(pBand0[0][0]) > 0, "peak outer ring is CCW");
  t.ok(ringSignedArea(pBand0[0][1]) < 0, "peak hole ring is CW");
  t.ok(
    Math.abs(multiPolyArea(pBand0) + multiPolyArea(pBand1) - 4) < 1e-9,
    "peak bands partition grid area"
  );

  const basin = makePointGrid([
    [7.2, 7.4, 7.1],
    [7.3, 1.3, 7.5],
    [7.0, 7.6, 7.2],
  ]);
  const basinRes = isobands(basin, [0, 5, 10]);
  const bBand0 = basinRes.features[0].geometry.coordinates;
  const bBand1 = basinRes.features[1].geometry.coordinates;
  t.equal(bBand1.length, 1, "basin upper band has 1 polygon");
  t.equal(bBand1[0].length, 2, "basin upper band has outer ring + hole");
  t.ok(ringSignedArea(bBand1[0][0]) > 0, "basin outer ring is CCW");
  t.ok(ringSignedArea(bBand1[0][1]) < 0, "basin hole ring is CW");
  t.ok(
    Math.abs(multiPolyArea(bBand0) + multiPolyArea(bBand1) - 4) < 1e-9,
    "basin bands partition grid area"
  );

  const bullseye = makePointGrid([
    [1.1, 1.1, 1.1, 1.1, 1.1],
    [1.1, 6.2, 6.2, 6.2, 1.1],
    [1.1, 6.2, 1.2, 6.2, 1.1],
    [1.1, 6.2, 6.2, 6.2, 1.1],
    [1.1, 1.1, 1.1, 1.1, 1.1],
  ]);
  const bullRes = isobands(bullseye, [0, 4, 8]);
  const bull0 = bullRes.features[0].geometry.coordinates;
  const bull1 = bullRes.features[1].geometry.coordinates;
  t.deepEqual(
    bull0.map((p) => p.length),
    [2, 1],
    "bullseye emits holed frame and inner island"
  );
  t.ok(
    Math.abs(multiPolyArea(bull0) + multiPolyArea(bull1) - 16) < 1e-9,
    "bullseye bands partition grid area"
  );
  t.end();
});

test("isobands -- full-grid fallback checks entire matrix", (t) => {
  const emptyUpper = isobands(
    makePointGrid([
      [3, 0],
      [3, 1],
    ]),
    [0, 1, 2, 3, 4]
  );
  t.equal(
    emptyUpper.features[3].geometry.coordinates.length,
    0,
    "empty band 3-4 is not falsely filled"
  );

  const fullWithUpperCorner = isobands(
    makePointGrid([
      [2, 1],
      [1, 1],
    ]),
    [1, 2]
  );
  const fullCoords = fullWithUpperCorner.features[0].geometry.coordinates;
  t.equal(
    fullCoords.length,
    1,
    "full band not dropped when corner equals upper"
  );
  t.ok(Math.abs(multiPolyArea(fullCoords) - 1) < 1e-9, "full band covers grid");

  t.equal(
    isobands(
      makePointGrid([
        [2, 2],
        [2, 2],
      ]),
      [0, 2]
    ).features[0].geometry.coordinates.length,
    0,
    "flat grid equal to upperBreak is empty"
  );
  t.equal(
    isobands(
      makePointGrid([
        [0, 0],
        [0, 0],
      ]),
      [0, 2]
    ).features[0].geometry.coordinates.length,
    1,
    "flat grid equal to lowerBreak fills grid"
  );
  t.end();
});

test("isobands -- handles +-Infinity and extreme finite z-values", (t) => {
  const negInf = isobands(
    makePointGrid([
      [-Infinity, 10],
      [10, 10],
    ]),
    [0, 5, 15]
  );
  const negBig = isobands(
    makePointGrid([
      [-1e100, 10],
      [10, 10],
    ]),
    [0, 5, 15]
  );
  t.deepEqual(negInf, negBig, "-Infinity matches finite limit without hanging");

  const posInf = isobands(
    makePointGrid([
      [Infinity, 0],
      [0, 0],
    ]),
    [0, 5, 15]
  );
  const posBig = isobands(
    makePointGrid([
      [1e100, 0],
      [0, 0],
    ]),
    [0, 5, 15]
  );
  t.deepEqual(posInf, posBig, "+Infinity matches finite limit without hanging");

  const interiorInf = isobands(
    makePointGrid([
      [1, 1, 1, 1, 1],
      [1, 2, 2, 2, 1],
      [1, 2, Infinity, 2, 1],
      [1, 2, 2, 2, 1],
      [1, 1, 1, 1, 1],
    ]),
    [0, 5, 15]
  );
  t.equal(
    interiorInf.features[1].geometry.coordinates.length,
    0,
    "coincident opposite segments cancel cleanly for interior +Infinity"
  );
  t.ok(!JSON.stringify(interiorInf).includes("null"), "no NaN coordinates");

  const huge = isobands(
    makePointGrid([
      [-1e308, 1e308],
      [-1e308, 1e308],
    ]),
    [-0.5e308, 0, 0.5e308]
  );
  const xs = huge.features[0].geometry.coordinates.flat(2).map((p) => p[0]);
  t.ok(
    xs.some((x) => Math.abs(x - 0.5) < 1e-12),
    "extreme finite difference avoids overflow to NaN/0"
  );
  t.end();
});

test("isobands -- input validation, non-mutation, and numeric coercion", (t) => {
  try {
    isobands(featureCollection([]), [0, 1]);
    t.fail("empty FeatureCollection should throw");
  } catch (err) {
    t.notOk(err instanceof TypeError, "does not throw TypeError");
    t.ok(/2x2/.test((err as Error).message), "reports minimum 2x2 error");
  }

  const nullProps: FeatureCollection<Point> = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: null,
        geometry: { type: "Point", coordinates: [0, 0] },
      },
      {
        type: "Feature",
        properties: null,
        geometry: { type: "Point", coordinates: [1, 0] },
      },
      {
        type: "Feature",
        properties: null,
        geometry: { type: "Point", coordinates: [0, 1] },
      },
      {
        type: "Feature",
        properties: null,
        geometry: { type: "Point", coordinates: [1, 1] },
      },
    ],
  };
  isobands(nullProps, [-1, 1]);
  t.ok(
    nullProps.features.every((f) => f.properties === null),
    "properties: null is not mutated"
  );

  const flagged = structuredClone(nullProps);
  gridToMatrix(flagged, { flags: true });
  t.ok(
    flagged.features.every((f) => Array.isArray(f.properties?.matrixPosition)),
    "flags: true still records matrixPosition"
  );

  t.throws(
    () =>
      isobands(
        makePointGrid([
          [NaN, 1],
          [1, 1],
        ]),
        [0, 2]
      ),
    /Invalid z-value/,
    "NaN z-value throws"
  );
  t.throws(
    () =>
      isobands(
        makePointGrid([
          ["abc", 1],
          [1, 1],
        ]),
        [0, 2]
      ),
    /Invalid z-value/,
    "non-numeric string z-value throws"
  );

  t.deepEqual(
    isobands(
      makePointGrid([
        ["6", "2"],
        ["2", "6"],
      ]),
      [0, 5, 10]
    ),
    isobands(
      makePointGrid([
        [6, 2],
        [2, 6],
      ]),
      [0, 5, 10]
    ),
    "numeric string saddle matches numeric saddle"
  );

  const g = makePointGrid([
    [1, 2],
    [3, 4],
  ]);
  t.throws(
    () => isobands(g, [10, 5, 0]),
    /ascending/,
    "descending breaks throw"
  );
  t.throws(() => isobands(g, [0, 10, 5]), /ascending/, "unsorted breaks throw");
  t.throws(
    () => isobands(g, [0, 5, 5, 10]),
    /ascending/,
    "duplicate breaks throw"
  );
  t.throws(() => isobands(g, [0, NaN, 10]), /finite/, "NaN break throws");
  t.throws(() => isobands(g, [0, Infinity]), /finite/, "Infinity break throws");
  t.throws(
    () => isobands(g, [0, "" as unknown as number, 10]),
    /finite/,
    "empty string break throws"
  );
  t.equal(isobands(g, []).features.length, 0, "empty breaks yields empty FC");
  t.equal(isobands(g, [5]).features.length, 0, "single break yields empty FC");
  t.end();
});

test("isobands -- antimeridian-wrapped pointGrid", (t) => {
  const z = [
    [1.2, 8.3, 8.1, 1.4],
    [1.1, 8.5, 8.2, 1.3],
    [1.5, 8.0, 8.4, 1.1],
  ];
  const wrapped = makePointGrid(z, [178, 179, -179, -178], [0, 1, 2]);
  wrapped.features.reverse();
  const snapshot = JSON.stringify(wrapped);
  const res = isobands(wrapped, [0, 5, 10]);
  const total =
    multiPolyArea(res.features[0].geometry.coordinates) +
    multiPolyArea(res.features[1].geometry.coordinates);
  t.ok(Math.abs(total - 8) < 1e-9, "unwrapped 4x2 grid area equals 8 deg^2");
  t.equal(JSON.stringify(wrapped), snapshot, "input coordinates not mutated");

  const z3 = [
    [1.2, 1.4, 1.1],
    [1.3, 7.8, 1.5],
    [1.0, 1.6, 1.2],
  ];
  t.deepEqual(
    isobands(makePointGrid(z3, [179, -180, -179], [10, 11, 12]), [0, 5, 10]),
    isobands(makePointGrid(z3, [179, 180, 181], [10, 11, 12]), [0, 5, 10]),
    "wrapped [179, -180, -179] matches extended [179, 180, 181]"
  );

  const global = isobands(
    makePointGrid(
      [
        [1, 8],
        [1, 8],
      ],
      [-180, 180],
      [0, 1]
    ),
    [0, 5, 10]
  );
  const globalArea =
    multiPolyArea(global.features[0].geometry.coordinates) +
    multiPolyArea(global.features[1].geometry.coordinates);
  t.ok(Math.abs(globalArea - 360) < 1e-9, "[-180, 180] is not collapsed");
  t.end();
});

test("isobands -- 1-ULP IEEE-754 decimal breaks and collinear +-Infinity rings", (t) => {
  const linPeak = makePointGrid([
    [0.5, 0.5, 0.5, 0.5],
    [0.5, 0.9, 0.5, 0.5],
    [0.5, 0.5, 0.5, 0.5],
    [0.5, 0.5, 0.5, 0.3],
  ]);
  const lpBand1 = isobands(linPeak, [0, 3 * 0.1, 0.7, 1.0]).features[1].geometry
    .coordinates;
  t.equal(lpBand1.length, 1, "3*0.1 peak band has 1 polygon");
  t.equal(lpBand1[0].length, 2, "3*0.1 peak band keeps CCW border + CW hole");
  t.ok(
    Math.abs(multiPolyArea(lpBand1) - 8.5) < 1e-9,
    "3*0.1 peak band area is 8.5"
  );

  const g3 = makePointGrid([
    [0.5, 0.5, 0.5],
    [0.5, 1.5, 0.5],
    [0.5, 0.5, 0.3 - 0.2],
  ]);
  const g3Band0 = isobands(g3, [0.1, 1.0, 2.0]).features[0].geometry
    .coordinates;
  t.equal(g3Band0[0].length, 2, "0.3-0.2 vs 0.1 keeps CCW border + CW hole");
  t.ok(Math.abs(multiPolyArea(g3Band0) - 3.5) < 1e-9, "0.3-0.2 band area 3.5");

  const g4 = makePointGrid([
    [0.1, 0.1, 0.1, 0.1],
    [0.1, 0.8, 0.1, 0.1],
    [0.1, 0.1, 0.1, 0.1],
    [0.1, 0.1, 0.1, 0.1 + 0.2],
  ]);
  const g4Res = isobands(g4, [0, 0.3, 1.0]);
  t.equal(
    g4Res.features[0].geometry.coordinates[0].length,
    2,
    "0.1+0.2 vs 0.3 keeps CCW border + CW hole"
  );
  t.ok(
    Math.abs(
      multiPolyArea(g4Res.features[0].geometry.coordinates) +
        multiPolyArea(g4Res.features[1].geometry.coordinates) -
        9
    ) < 1e-9,
    "0.1+0.2 bands partition 3x3 area"
  );

  const cleanFlat = makePointGrid([
    [0.5, 0.5, 0.5, 0.5],
    [0.5, 0.5, 0.5, 0.5],
    [0.5, 0.5, 0.5, 0.5],
    [0.5, 0.5, 0.5, 0.3],
  ]);
  const cfRes = isobands(cleanFlat, [0, 3 * 0.1, 6 * 0.1, 1.0]);
  t.equal(cfRes.features[0].geometry.coordinates.length, 0, "band 0 empty");
  t.ok(
    Math.abs(multiPolyArea(cfRes.features[1].geometry.coordinates) - 9) < 1e-9,
    "cleanFlat 3*0.1..6*0.1 fills full grid"
  );
  t.equal(cfRes.features[2].geometry.coordinates.length, 0, "band 2 empty");

  const epsFlat = isobands(
    makePointGrid([
      [1.2, 1.2],
      [1.2, 0.3 - 0.1 - 0.2],
    ]),
    [0, 5]
  );
  t.ok(
    Math.abs(multiPolyArea(epsFlat.features[0].geometry.coordinates) - 1) <
      1e-9,
    "0.3-0.1-0.2 vs [0, 5] fills full 1x1 grid"
  );

  // Collinear +-Infinity ring must not trigger a false outer grid border (area 2)
  const colRes = isobands(
    makePointGrid([
      [Infinity, 3, 0],
      [-Infinity, -Infinity, 4.3],
    ]),
    [0, 1, 2, 3, 4]
  );
  const maxOuter = Math.max(
    0,
    ...colRes.features.flatMap((f) =>
      f.geometry.coordinates.map((p) => Math.abs(ringSignedArea(p[0])))
    )
  );
  t.ok(maxOuter < 1.99, "collinear +-Infinity ring emits no false full border");

  // Extreme non-band values still rejected by full-grid fallback
  t.equal(
    isobands(
      makePointGrid([
        [1.2, Infinity],
        [Infinity, Infinity],
      ]),
      [0, 5]
    ).features[0].geometry.coordinates.length,
    0,
    "Infinity mix does not emit full band"
  );
  t.equal(
    isobands(
      makePointGrid([
        [1e100, 1e100],
        [1e100, 1.2],
      ]),
      [0, 5]
    ).features[0].geometry.coordinates.length,
    0,
    "1e100 mix with collapsed corner does not emit full band"
  );
  t.equal(
    isobands(
      makePointGrid([
        [-1e100, 1e100],
        [-1e100, 1e100],
      ]),
      [0, 5]
    ).features[0].geometry.coordinates.length,
    0,
    "cancelled opposite +-1e100 segments do not emit full band"
  );
  t.end();
});

test("isobands -- interior upperBand, 1-ULP edge cancellations, and pinch vertices", (t) => {
  // 144-1: zero-area interior rings at upperBand or 1-ULP decimal breaks
  const intPeak = isobands(
    makePointGrid([
      [1, 1, 1],
      [1, 5, 1],
      [1, 1, 1],
    ]),
    [0, 5, 10]
  );
  t.ok(
    Math.abs(multiPolyArea(intPeak.features[0].geometry.coordinates) - 4) <
      1e-9,
    "interior upperBand point fills full 3x3 grid"
  );
  t.equal(
    intPeak.features[1].geometry.coordinates.length,
    0,
    "empty band above interior upperBand point drops zero-area ring"
  );

  const dem5 = isobands(
    makePointGrid([
      [20, 30, 40, 30, 20],
      [30, 60, 80, 60, 30],
      [40, 80, 100, 80, 40],
      [30, 60, 80, 60, 30],
      [20, 30, 40, 30, 20],
    ]),
    [0, 100, 200]
  );
  t.ok(
    Math.abs(multiPolyArea(dem5.features[0].geometry.coordinates) - 16) < 1e-9,
    "5x5 DEM with interior peak equal to upperBand fills full grid"
  );

  const intRidge = isobands(
    makePointGrid([
      [1, 1, 1, 1],
      [1, 1, 5, 1],
      [1, 1, 5, 1],
      [1, 1, 1, 1],
    ]),
    [0, 5, 10]
  );
  t.ok(
    Math.abs(multiPolyArea(intRidge.features[0].geometry.coordinates) - 9) <
      1e-9,
    "4x4 interior 1D upperBand ridge fills full grid"
  );

  const decInt = isobands(
    makePointGrid([
      [0.5, 0.5, 0.5],
      [0.5, 0.3 - 0.2, 0.5],
      [0.5, 0.5, 0.5],
    ]),
    [0.1, 1.0]
  );
  t.ok(
    Math.abs(multiPolyArea(decInt.features[0].geometry.coordinates) - 4) < 1e-9,
    "3x3 interior 0.3-0.2 fills full grid"
  );

  const g6 = Array.from({ length: 6 }, () => Array(6).fill(0.5));
  g6[4][4] = 0.3;
  const g6Res = isobands(makePointGrid(g6), [0, 3 * 0.1, 0.7, 1.0]);
  t.equal(
    g6Res.features[0].geometry.coordinates.length,
    0,
    "6x6 interior 0.3 band 0 is empty"
  );
  t.ok(
    Math.abs(multiPolyArea(g6Res.features[1].geometry.coordinates) - 25) < 1e-9,
    "6x6 interior 0.3 vs 3*0.1 fills full grid"
  );

  const holePlusPoint = isobands(
    makePointGrid([
      [1, 1, 1, 1, 1],
      [1, 7, 1, 1, 1],
      [1, 1, 1, 5, 1],
      [1, 1, 1, 1, 1],
    ]),
    [0, 5, 10]
  );
  t.ok(
    ringSignedArea(holePlusPoint.features[0].geometry.coordinates[0][0]) > 0 &&
      Math.abs(
        multiPolyArea(holePlusPoint.features[0].geometry.coordinates) +
          multiPolyArea(holePlusPoint.features[1].geometry.coordinates) -
          12
      ) < 1e-9,
    "real CW hole plus interior upperBand point preserves partition area"
  );

  // 144-2: same-threshold self-cancelling segments on all 4 boundary edges & interior ridge
  const edgeCases: [string, number[][], number[], number, number][] = [
    [
      "bottom edge 0.3-0.2",
      [
        [0.5, 0.3 - 0.2, 0.5],
        [0.5, 0.5, 0.5],
      ],
      [0.1, 1.0],
      0,
      2,
    ],
    [
      "top edge 0.3 vs 3*0.1",
      [
        [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
        [0.5, 0.5, 0.5, 0.5, 0.3, 0.5],
      ],
      [0, 3 * 0.1, 0.7, 1.0],
      1,
      5,
    ],
    [
      "left edge 0.3-0.2",
      [
        [0.5, 0.5],
        [0.3 - 0.2, 0.5],
        [0.5, 0.5],
      ],
      [0.1, 1.0],
      0,
      2,
    ],
    [
      "right edge 0.3 vs 3*0.1",
      [
        [0.5, 0.5],
        [0.5, 0.5],
        [0.5, 0.5],
        [0.5, 0.5],
        [0.5, 0.3],
        [0.5, 0.5],
      ],
      [0, 3 * 0.1, 0.7, 1.0],
      1,
      5,
    ],
    [
      "bottom edge 0.3-0.1-0.2",
      [
        [1.2, 0.3 - 0.1 - 0.2, 1.2],
        [1.2, 1.2, 1.2],
      ],
      [0, 5],
      0,
      2,
    ],
    [
      "bottom edge 0.1+0.2 vs 0.3",
      [
        [0.1, 0.1, 0.1, 0.1, 0.1 + 0.2, 0.1],
        [0.1, 0.1, 0.1, 0.1, 0.1, 0.1],
      ],
      [0, 0.3, 1.0],
      0,
      5,
    ],
    [
      "4x3 interior ridge 0.3-0.2",
      [
        [0.5, 0.5, 0.5, 0.5],
        [0.5, 0.3 - 0.2, 0.3 - 0.2, 0.5],
        [0.5, 0.5, 0.5, 0.5],
      ],
      [0.1, 1.0],
      0,
      6,
    ],
  ];
  for (const [label, rows, breaks, band, expArea] of edgeCases) {
    const res = isobands(makePointGrid(rows), breaks);
    t.ok(
      Math.abs(
        multiPolyArea(res.features[band].geometry.coordinates) - expArea
      ) < 1e-9,
      `1-ULP cancellation (${label}) fills full grid`
    );
  }

  // 144-3: pinch vertex winding, hole retention, spike stripping, and GDAL Float32 NoData
  const rot90 = (m: number[][]) =>
    m[0].map((_, x) => m.map((row) => row[x]).reverse());
  for (const [label, nd] of [
    ["-Infinity", -Infinity],
    ["GDAL -3.4028235e38", -3.4028235e38],
  ] as const) {
    let cur = [
      [2, 5, 2, 0, nd],
      [1, 0, 10, 5, 5],
      [5, 3, 1, nd, 1],
    ];
    for (let r = 0; r < 4; r++) {
      const b25 = isobands(makePointGrid(cur), [0, 2, 5, 8]).features[1]
        .geometry.coordinates;
      const areas = b25.map((p) => p.map(ringSignedArea));
      t.ok(
        areas.every((ra) => ra[0] > 0 && ra.slice(1).every((a) => a <= 0)) &&
          areas.some((ra) => ra.slice(1).some((a) => a < -0.8)) &&
          Math.abs(multiPolyArea(b25) - 3.74125) < 1e-6,
        `pinch vertex ${label} rot ${r * 90}deg keeps CCW outer + CW hole`
      );
      cur = rot90(cur);
    }
  }

  const spikedHole = isobands(
    makePointGrid([
      [5, -Infinity, 0, -Infinity, 1],
      [0, 5, 10, 2, 1],
      [0, -Infinity, 2, 3, 2],
    ]),
    [0, 2, 5, 8]
  ).features[1].geometry.coordinates;
  t.ok(
    spikedHole.every((p) => ringSignedArea(p[0]) >= 0) &&
      spikedHole.some((p) => p.length > 1 && ringSignedArea(p[1]) < -0.9),
    "zero-area spike on CW hole does not drop hole to CW exterior"
  );

  const gdalSliver = isobands(
    makePointGrid([
      [1, 2, 2, 5, 0, 5],
      [
        -3.4028235e38, 3.4028235e38, 2, 3.4028235e38, 3.4028235e38,
        3.4028235e38,
      ],
    ]),
    [0, 2, 5, 8]
  ).features[2].geometry.coordinates;
  t.equal(
    gdalSliver.length,
    0,
    "GDAL Float32 NoData roundoff sliver emits no false full-grid border"
  );

  const adjTri = isobands(
    makePointGrid([
      [5, -0.6, -0.1, Infinity],
      [8, Infinity, -2, Infinity],
      [Infinity, 8.1, 0, -1.2],
      [5.7, -Infinity, 4.1, Infinity],
    ]),
    [0, 2, 5, 8]
  ).features[0].geometry.coordinates;
  t.ok(
    adjTri.every((p) => p.slice(1).every((h) => ringSignedArea(h) <= 0)),
    "adjacent CCW triangle sharing boundary vertices is not grouped as hole"
  );
  t.end();
});

test("isobands -- hole/outer area inversions, multi-visit pinch stack, and narrow large-grid bands", (t) => {
  const trapArea = (ring: Position[]) => {
    const x0 = ring[0][0];
    let [sum, comp] = [0, 0];
    for (let i = 0; i < ring.length - 1; i++) {
      const term =
        (ring[i][0] - x0 + (ring[i + 1][0] - x0)) *
        (ring[i + 1][1] - ring[i][1]);
      const next = sum + term;
      comp +=
        Math.abs(sum) >= Math.abs(term) ? sum - next + term : term - next + sum;
      sum = next;
    }
    return 0.5 * (sum + comp);
  };
  const mpTrapArea = (mp: Position[][][]) =>
    mp.reduce((a, p) => a + p.reduce((b, r) => b + trapArea(r), 0), 0);
  const rot90 = (m: number[][]) =>
    m[0].map((_, x) => m.map((row) => row[x]).reverse());
  const isSimple = (ring: Position[]) => {
    const seen = new Set<string>();
    for (let i = 0; i < ring.length - 1; i++) {
      const k = `${ring[i][0]},${ring[i][1]}`;
      if (seen.has(k)) return false;
      seen.add(k);
    }
    return true;
  };

  // ISOB-1: GDAL Float32 NoData & antimeridian outer/hole area inversion
  for (const [label, grid, breaks, bi] of [
    [
      "GDAL +3.4e38",
      makePointGrid([
        [1, 2, 1],
        [3, 3.4028235e38, 1],
        [2, 1, 8],
      ]),
      [0, 2, 5, 8],
      2,
    ],
    [
      "GDAL -3.4e38 3*0.1",
      makePointGrid([
        [9, 8, 9],
        [7, -3.4028235e38, 9],
        [8, 9, 0.3],
      ]),
      [3 * 0.1, 5, 8],
      0,
    ],
    [
      "antimeridian [179,180,-179]",
      makePointGrid(
        [
          [1, 2, 1],
          [3, 3.4028235e38, 1],
          [2, 1, 8],
        ],
        [179, 180, -179],
        [0, 1, 2]
      ),
      [0, 2, 5, 8],
      2,
    ],
  ] as const) {
    const mp = isobands(grid, [...breaks]).features[bi].geometry.coordinates;
    t.ok(
      mp.length === 1 &&
        mp[0].length === 2 &&
        trapArea(mp[0][0]) > 0 &&
        trapArea(mp[0][1]) < 0 &&
        Math.abs(mpTrapArea(mp)) < 1e-12,
      `ISOB-1 ${label} groups CW hole inside CCW outer without inflating area`
    );
  }

  // ISOB-1: 100x100 rings straddling y=90 (asymmetric hole & 5-level bullseye)
  const polarHole = Array.from({ length: 100 }, (_, y) =>
    Array.from({ length: 100 }, (_, x) =>
      x >= 45 && x <= 55 && y >= 84 && y <= 94
        ? 9
        : x >= 42 && x <= 58 && y >= 82 && y <= 98
          ? 5
          : 1
    )
  );
  const phRes = isobands(makePointGrid(polarHole), [0, 3, 7, 10]);
  const phBand = phRes.features[1].geometry.coordinates;
  t.ok(
    phBand.length === 1 &&
      phBand[0].length === 2 &&
      trapArea(phBand[0][0]) > 0 &&
      trapArea(phBand[0][1]) < 0,
    "ISOB-1 100x100 y=82..98 straddling y=90 keeps CW hole inside CCW outer"
  );

  const bull90 = Array.from({ length: 100 }, (_, y) =>
    Array.from({ length: 100 }, (_, x) => {
      const d = Math.max(Math.abs(x - 50), Math.abs(y - 90));
      return d <= 1 || (d > 3 && d <= 5) || (d > 7 && d <= 9) ? 5 : 1;
    })
  );
  const b90 = isobands(makePointGrid(bull90), [0, 3, 7]).features[1].geometry
    .coordinates;
  t.deepEqual(
    b90.map((p) => p.length).sort((a, b) => b - a),
    [2, 2, 1],
    "ISOB-1 100x100 5-level bullseye straddling y=90 preserves nested hole ownership"
  );
  t.ok(
    b90.every(
      (p) => trapArea(p[0]) > 0 && p.slice(1).every((h) => trapArea(h) < 0)
    ),
    "ISOB-1 5-level bullseye straddling y=90 keeps valid CCW/CW winding"
  );

  // ISOB-2: 2-step zero-area spike preceding crossing loop across all 4 rotations
  for (const [label, big] of [
    ["GDAL 3.4e38", 3.4028235e38],
    ["Infinity", Infinity],
    ["1e17", 1e17],
  ] as const) {
    let cur = [
      [big, 0, big],
      [1, 2, 5],
      [8, big, big],
    ];
    for (let r = 0; r < 4; r++) {
      const b25 = isobands(makePointGrid(cur), [0, 2, 5, 8]).features[1]
        .geometry.coordinates;
      t.ok(
        b25.length === 3 &&
          b25.every(
            (p) =>
              p.length === 1 &&
              p[0].length === 4 &&
              trapArea(p[0]) > 0 &&
              isSimple(p[0])
          ),
        `ISOB-2 ${label} rot ${r * 90}deg emits 3 simple CCW triangles`
      );
      cur = rot90(cur);
    }
  }

  // #159-A: strip folded zero-area remainder slit on CCW exterior ring across all 4 rotations
  for (const [label, nd] of [
    ["GDAL -3.4e38", -3.4028235e38],
    ["-Infinity", -Infinity],
  ] as const) {
    let cur = [
      [9, nd, 2],
      [2, 8, 1],
      [nd, 8, nd],
    ];
    for (let r = 0; r < 4; r++) {
      const b58 = isobands(makePointGrid(cur), [0, 2, 5, 8]).features[2]
        .geometry.coordinates;
      const ring = b58[0][0];
      t.ok(
        ring.length === 5 &&
          isSimple(ring) &&
          Math.abs(trapArea(ring) - 13 / 28) < 1e-12,
        `#159-A ${label} rot ${r * 90}deg strips folded slit on CCW outer ring`
      );
      cur = rot90(cur);
    }
  }

  // CW hole with internal zero-area spike plus duplicate closing vertex
  const dupClosedHole = isobands(
    makePointGrid([
      [1, 2, 3, 5, 8],
      [-2, -2, 8, 0, 9],
      [5, 5, 5, 1, 3],
      [2, 1, 2, 9.2, 1],
    ]),
    [0, 2, 5, 8]
  ).features[1].geometry.coordinates[0][1];
  t.ok(
    dupClosedHole.length === 6 &&
      isSimple(dupClosedHole) &&
      trapArea(dupClosedHole) < 0,
    "#159-A strips internal spike on CW hole with duplicate closing vertex"
  );

  // ISOB-3: narrow meandering sine and straight diagonal bands on large grids
  for (const [n, w] of [
    [50, 1.5e-10],
    [100, 4e-9],
    [200, 1.3e-7],
  ] as const) {
    const sine = Array.from({ length: n }, (_, y) =>
      Array.from({ length: n }, (_, x) => y - 0.3 * n * Math.sin(x * 0.4))
    );
    const mp = isobands(makePointGrid(sine), [n / 2, n / 2 + w]).features[0]
      .geometry.coordinates;
    const exp = (n - 1) * w;
    t.ok(
      mp.length === 1 && Math.abs(mpTrapArea(mp) - exp) / exp < 1e-3,
      `ISOB-3 sine ${n}x${n} w=${w} retains narrow band with accurate area`
    );
  }
  for (const [n, w] of [
    [50, 1e-10],
    [100, 1e-9],
  ] as const) {
    const diag = Array.from({ length: n }, (_, y) =>
      Array.from({ length: n }, (_, x) => x + y)
    );
    const mp = isobands(makePointGrid(diag), [n - 1, n - 1 + w]).features[0]
      .geometry.coordinates;
    const exp = (n - 1) * w - 0.5 * w * w;
    t.ok(
      mp.length === 1 && Math.abs(mpTrapArea(mp) - exp) / exp < 1e-3,
      `ISOB-3 diag ${n}x${n} w=${w} retains narrow diagonal band with accurate area`
    );
  }
  t.end();
});
