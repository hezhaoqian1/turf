import { glob } from "glob";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { lineString } from "@turf/helpers";
import { booleanClockwise as isClockwise } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("isClockwise#fixtures", (t) => {
  // True Fixtures
  glob
    .sync(path.join(__dirname, "test", "true", "*.geojson"))
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync(filepath);
      const feature = geojson.features[0];
      t.true(isClockwise(feature), "[true] " + name);
    });
  // False Fixtures
  glob
    .sync(path.join(__dirname, "test", "false", "*.geojson"))
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync(filepath);
      const feature = geojson.features[0];
      t.false(isClockwise(feature), "[false] " + name);
    });
  t.end();
});

test("isClockwise", (t) => {
  const cwArray = [
    [0, 0],
    [1, 1],
    [1, 0],
    [0, 0],
  ];
  const ccwArray = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 0],
  ];

  t.equal(isClockwise(cwArray), true, "[true] clockwise array input");
  t.equal(
    isClockwise(ccwArray),
    false,
    "[false] counter-clockwise array input"
  );

  t.end();
});

test("isClockwise -- Geometry types", (t) => {
  const line = lineString([
    [0, 0],
    [1, 1],
    [1, 0],
    [0, 0],
  ]);

  t.equal(isClockwise(line), true, "Feature");
  t.equal(isClockwise(line.geometry), true, "Geometry Object");

  t.end();
});

// test('isClockwise -- throws', t => {
//     const pt = point([-10, -33]);
//     t.throws(() => isClockwise(pt), 'feature geometry not supported');

//     t.end();
// });

test("isClockwise -- antimeridian rings (REWIND-1)", (t) => {
  const amCCW = [
    [170, 0],
    [-170, 0],
    [-170, 10],
    [170, 10],
    [170, 0],
  ];
  const amCW = [...amCCW].reverse();

  t.equal(isClockwise(amCCW), false, "CCW antimeridian ring");
  t.equal(isClockwise(amCW), true, "CW antimeridian ring");

  // Vertex-rotation invariance around the antimeridian
  const verts = amCCW.slice(0, -1);
  for (let r = 0; r < verts.length; r++) {
    const rotated = [...verts.slice(r), ...verts.slice(0, r)];
    rotated.push(rotated[0]);
    t.equal(isClockwise(rotated), false, `CCW antimeridian rotation ${r}`);
    t.equal(
      isClockwise([...rotated].reverse()),
      true,
      `CW antimeridian rotation ${r}`
    );
  }

  // Seam-alias (+180 / -180) antimeridian ring
  const seamCCW = [
    [179, 0],
    [180, 0],
    [-180, 0],
    [-179, 0],
    [-179, 1],
    [179, 1],
    [179, 0],
  ];
  t.equal(isClockwise(seamCCW), false, "seam-alias CCW ring");
  t.equal(isClockwise([...seamCCW].reverse()), true, "seam-alias CW ring");

  // Razor-thin antimeridian sliver hitting exact BigInt fallback
  const sliverCCW = [
    [179.99999999999994, 10],
    [-179.99999999999994, 11],
    [179.99999999999997, 10.5 + 1e-13],
    [179.99999999999994, 10],
  ];
  t.equal(isClockwise(sliverCCW), false, "razor-thin antimeridian CCW sliver");
  t.equal(
    isClockwise([...sliverCCW].reverse()),
    true,
    "razor-thin antimeridian CW sliver"
  );

  // Unwrapped Fiji-style longitudes > 180 and 4-vertex world box
  const unwrappedCCW = [
    [170, 0],
    [190, 0],
    [190, 10],
    [170, 10],
    [170, 0],
  ];
  t.equal(isClockwise(unwrappedCCW), false, "unwrapped >180 CCW ring");
  t.equal(
    isClockwise([...unwrappedCCW].reverse()),
    true,
    "unwrapped >180 CW ring"
  );

  const worldBoxCCW = [
    [-180, -90],
    [180, -90],
    [180, 90],
    [-180, 90],
    [-180, -90],
  ];
  t.equal(isClockwise(worldBoxCCW), false, "4-vertex world box CCW");
  t.equal(
    isClockwise([...worldBoxCCW].reverse()),
    true,
    "4-vertex world box CW"
  );

  t.end();
});

test("isClockwise -- polar rings (REWIND-1)", (t) => {
  const northCapCW = [
    [0, 80],
    [-90, 80],
    [180, 80],
    [90, 80],
    [0, 80],
  ];
  t.equal(isClockwise(northCapCW), true, "symmetric CW North Pole cap");
  t.equal(
    isClockwise([...northCapCW].reverse()),
    false,
    "symmetric CCW North Pole cap"
  );

  const northAsymCCW = [
    [0, 80],
    [90, 82],
    [180, 80],
    [-90, 78],
    [0, 80],
  ];
  t.equal(isClockwise(northAsymCCW), false, "asymmetric CCW North Pole cap");
  t.equal(
    isClockwise([...northAsymCCW].reverse()),
    true,
    "asymmetric CW North Pole cap"
  );

  // Vertex-rotation invariance on polar triangle
  const tri1 = [
    [0, 81],
    [120, 80],
    [-120, 80],
    [0, 81],
  ];
  const tri2 = [
    [0, 80],
    [120, 81],
    [-120, 80],
    [0, 80],
  ];
  t.equal(isClockwise(tri1), false, "polar triangle rotation 1");
  t.equal(isClockwise(tri2), false, "polar triangle rotation 2");

  // Antarctica (South Pole cap)
  const southCapCCW = [
    [0, -80],
    [-90, -80],
    [180, -80],
    [90, -80],
    [0, -80],
  ];
  t.equal(isClockwise(southCapCCW), false, "Antarctica CCW");
  t.equal(isClockwise([...southCapCCW].reverse()), true, "Antarctica CW");

  // Micro polar caps & near-equator polar rings
  const microNorthCCW = [
    [0, 89.9999],
    [120, 89.9999],
    [-120, 89.9999],
    [0, 89.9999],
  ];
  const microSouthCCW = [
    [0, -89.9999],
    [-120, -89.9999],
    [120, -89.9999],
    [0, -89.9999],
  ];
  t.equal(isClockwise(microNorthCCW), false, "micro North Pole cap CCW");
  t.equal(isClockwise(microSouthCCW), false, "micro South Pole cap CCW");

  const nearEqNorthCCW = [
    [0, 1e-6],
    [90, 1e-6],
    [180, 1e-6],
    [-90, 1e-6],
    [0, 1e-6],
  ];
  const nearEqSouthCCW = [
    [0, -1e-6],
    [-90, -1e-6],
    [180, -1e-6],
    [90, -1e-6],
    [0, -1e-6],
  ];
  t.equal(isClockwise(nearEqNorthCCW), false, "near-equator North cap CCW");
  t.equal(isClockwise(nearEqSouthCCW), false, "near-equator South cap CCW");

  // Exact equatorial tie is deterministic and vertex-rotation invariant
  const eqBase = [
    [0, 0],
    [90, 0],
    [180, 0],
    [-90, 0],
  ];
  for (let r = 0; r < eqBase.length; r++) {
    const rot = [...eqBase.slice(r), ...eqBase.slice(0, r)];
    rot.push(rot[0]);
    t.equal(isClockwise(rot), false, `equator CCW tie-break rotation ${r}`);
    t.equal(
      isClockwise([...rot].reverse()),
      true,
      `equator CW tie-break rotation ${r}`
    );
  }

  // Single-pole-touching sectors across antimeridian
  t.equal(
    isClockwise([
      [0, 90],
      [170, 80],
      [-170, 80],
      [0, 90],
    ]),
    false,
    "North pole-touching CCW sector"
  );
  t.equal(
    isClockwise([
      [0, -90],
      [-170, -80],
      [170, -80],
      [0, -90],
    ]),
    false,
    "South pole-touching CCW sector"
  );

  t.end();
});

test("isClockwise -- float64 cancellation & extreme scales (REWIND-2)", (t) => {
  const thinCCW = [
    [150.4, 55.7],
    [160.1, 54.730000000000004],
    [153.31, 55.40900000000001],
    [150.4, 55.7],
  ];
  const thinCW = [
    [143.63, 81.21],
    [152.32999999999998, 83.82],
    [146.24, 81.99299999999998],
    [143.63, 81.21],
  ];
  t.equal(isClockwise(thinCCW), false, "high-lat thin CCW triangle");
  t.equal(
    isClockwise([...thinCCW].reverse()),
    true,
    "high-lat thin CCW triangle reversed"
  );
  t.equal(isClockwise(thinCW), true, "high-lat thin CW triangle");
  t.equal(
    isClockwise([...thinCW].reverse()),
    false,
    "high-lat thin CW triangle reversed"
  );

  // Overflow, underflow, subnormal, non-geo planar, and collinear zero-area
  t.equal(
    isClockwise([
      [0, 0],
      [1e308, 0],
      [1e308, 1e308],
      [0, 0],
    ]),
    false,
    "1e308 overflow-safe CCW"
  );
  t.equal(
    isClockwise([
      [0, 0],
      [1e308, 1e308],
      [1e308, 0],
      [0, 0],
    ]),
    true,
    "1e308 overflow-safe CW"
  );
  t.equal(
    isClockwise([
      [0, 0],
      [1e-300, 0],
      [1e-300, 1e-300],
      [0, 0],
    ]),
    false,
    "1e-300 underflow-safe CCW"
  );
  t.equal(
    isClockwise([
      [0, 0],
      [5e-324, 5e-324],
      [5e-324, 0],
      [0, 0],
    ]),
    true,
    "subnormal 5e-324 CW"
  );
  t.equal(
    isClockwise([
      [500, 100],
      [1000, 100],
      [1000, 500],
      [500, 500],
      [500, 100],
    ]),
    false,
    "non-geo planar CCW"
  );
  t.equal(
    isClockwise([
      [0, 0],
      [1, 1],
      [2, 2],
      [0, 0],
    ]),
    false,
    "collinear zero-area returns false"
  );

  t.end();
});

test("isClockwise -- open LineString translation invariance (REWIND-3)", (t) => {
  const makeArc = (y: number) => [
    [0, y],
    [10, y],
    [10, y + 10],
    [5, y + 10],
  ];
  for (const y of [-60, -30, 0, 30, 60]) {
    t.equal(isClockwise(makeArc(y)), false, `open CCW arc at y=${y}`);
    t.equal(
      isClockwise([...makeArc(y)].reverse()),
      true,
      `open CW arc at y=${y}`
    );
  }
  t.end();
});

test("isClockwise -- validation & short/empty inputs (REWIND-4)", (t) => {
  t.equal(isClockwise([]), false, "empty array returns false");
  t.equal(isClockwise([[0, 0]]), false, "1-point array returns false");
  t.equal(
    isClockwise([
      [0, 0],
      [1, 1],
    ]),
    false,
    "2-point array returns false"
  );
  t.equal(
    isClockwise([
      [0, 0],
      [1, 1],
      [0, 0],
    ]),
    false,
    "closed 2-unique-point ring returns false"
  );
  t.equal(
    isClockwise([
      [0, 0, 10],
      [1, 1, 20],
      [1, 0, 30],
      [0, 0, 10],
    ]),
    true,
    "3D finite positions supported"
  );

  const asInput = (v: unknown) => v as Parameters<typeof isClockwise>[0];
  const sparse = new Array(4);
  sparse[0] = [0, 0];
  sparse[2] = [1, 0];
  sparse[3] = [0, 0];

  const invalidInputs: Array<[string, unknown]> = [
    ["null", null],
    ["undefined", undefined],
    ["number", 42],
    ["string", "line"],
    ["Feature(null)", { type: "Feature", properties: {}, geometry: null }],
    ["Point geometry", { type: "Point", coordinates: [0, 0] }],
    [
      "Point feature",
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Point", coordinates: [0, 0] },
      },
    ],
    [
      "Polygon geometry",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      },
    ],
    [
      "NaN in ring",
      [
        [NaN, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ],
    ],
    ["Infinity in short array", [[0, Infinity]]],
    [
      "NaN in 3rd coord",
      [
        [0, 0, NaN],
        [1, 0, 0],
        [1, 1, 0],
        [0, 0, 0],
      ],
    ],
    ["short <2 position", [[0], [1, 0], [1, 1]]],
    ["sparse array", sparse],
  ];

  for (const [label, bad] of invalidInputs) {
    let threw: unknown = null;
    try {
      isClockwise(asInput(bad));
    } catch (err) {
      threw = err;
    }
    t.ok(threw instanceof Error, `throws Error on ${label}`);
    t.notEqual(
      (threw as Error)?.name,
      "TypeError",
      `does not throw TypeError on ${label}`
    );
  }

  t.end();
});
