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

test("isClockwise -- world boxes, full-lon bands, & subdivided >180 rings (71-1)", (t) => {
  const checkRotationsAndReverse = (ringCCW: number[][], label: string) => {
    const verts = ringCCW.slice(0, -1);
    for (let r = 0; r < verts.length; r++) {
      const rot = [...verts.slice(r), ...verts.slice(0, r)];
      rot.push(rot[0]);
      t.equal(isClockwise(rot), false, `${label} CCW rot ${r}`);
      t.equal(isClockwise([...rot].reverse()), true, `${label} CW rot ${r}`);
    }
  };

  // 5-vertex +-90 and Web Mercator +-85 world boxes (midpoint on bottom or top)
  checkRotationsAndReverse(
    [
      [-180, -90],
      [0, -90],
      [180, -90],
      [180, 90],
      [-180, 90],
      [-180, -90],
    ],
    "world5_90"
  );
  checkRotationsAndReverse(
    [
      [-180, -85],
      [0, -85],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85],
    ],
    "world5_85"
  );
  checkRotationsAndReverse(
    [
      [-180, -85],
      [180, -85],
      [180, 85],
      [0, 85],
      [-180, 85],
      [-180, -85],
    ],
    "world5_top"
  );

  // Asymmetric subdivided full-longitude bands (North & South)
  const bandN = [
    [-180, 10],
    [180, 10],
    [180, 50],
    [60, 50],
    [-60, 50],
    [-180, 50],
    [-180, 10],
  ];
  const bandS = [
    [-180, -50],
    [-60, -50],
    [60, -50],
    [180, -50],
    [180, -10],
    [-180, -10],
    [-180, -50],
  ];
  t.equal(isClockwise(bandN), false, "bandN CCW");
  t.equal(isClockwise([...bandN].reverse()), true, "bandN CW");
  t.equal(isClockwise(bandS), false, "bandS CCW");
  t.equal(isClockwise([...bandS].reverse()), true, "bandS CW");

  // Subdivided >180 deg wide boxes not touching +-180
  checkRotationsAndReverse(
    [
      [-120, -20],
      [0, -20],
      [120, -20],
      [120, -10],
      [-120, -10],
      [-120, -20],
    ],
    "rect240S"
  );
  const rect240N = [
    [-120, 10],
    [120, 10],
    [120, 20],
    [0, 20],
    [-120, 20],
    [-120, 10],
  ];
  t.equal(isClockwise(rect240N), false, "rect240N CCW");
  t.equal(isClockwise([...rect240N].reverse()), true, "rect240N CW");

  // 1-ULP FP-jittered 4-vertex and 5-vertex near-world boxes
  checkRotationsAndReverse(
    [
      [-180, -85],
      [179.99999999999997, -85],
      [179.99999999999997, 85],
      [-180, 85],
      [-180, -85],
    ],
    "nearWorld4"
  );
  const nearWorld4Both = [
    [-179.99999999999997, -85],
    [179.99999999999997, -85],
    [179.99999999999997, 85],
    [-179.99999999999997, 85],
    [-179.99999999999997, -85],
  ];
  t.equal(isClockwise(nearWorld4Both), false, "nearWorld4Both CCW");
  t.equal(
    isClockwise([...nearWorld4Both].reverse()),
    true,
    "nearWorld4Both CW"
  );
  checkRotationsAndReverse(
    [
      [-180, -85],
      [0, -85],
      [179.99999999999997, -85],
      [179.99999999999997, 85],
      [-180, 85],
      [-180, -85],
    ],
    "nearWorld5"
  );
  // Off-center midpoint (lon=50) where opposite >180 jumps cancel to totalShift=0
  checkRotationsAndReverse(
    [
      [-180, -85],
      [50, -85],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85],
    ],
    "world5_offcenter"
  );
  checkRotationsAndReverse(
    [
      [-180, -85],
      [50, -85],
      [179.99999999999997, -85],
      [179.99999999999997, 85],
      [-180, 85],
      [-180, -85],
    ],
    "nearWorld5_offcenter"
  );

  // Natural Earth pole-cut Antarctica, pole-cut Arctic, and subdivided-wall world mask
  const neAntarcticaCCW = [
    [180, -72],
    [120, -67],
    [60, -68],
    [0, -70],
    [-60, -64],
    [-120, -73],
    [-180, -72],
    [-180, -90],
    [180, -90],
    [180, -72],
  ];
  t.equal(isClockwise(neAntarcticaCCW), false, "Natural Earth Antarctica CCW");
  t.equal(
    isClockwise([...neAntarcticaCCW].reverse()),
    true,
    "Natural Earth Antarctica CW"
  );

  const poleCutArcticCCW = [
    [-180, 75],
    [-90, 76],
    [0, 74],
    [90, 77],
    [180, 75],
    [180, 90],
    [-180, 90],
    [-180, 75],
  ];
  t.equal(isClockwise(poleCutArcticCCW), false, "pole-cut Arctic CCW");
  t.equal(
    isClockwise([...poleCutArcticCCW].reverse()),
    true,
    "pole-cut Arctic CW"
  );

  checkRotationsAndReverse(
    [
      [-180, -85],
      [0, -85],
      [180, -85],
      [180, 0],
      [180, 85],
      [-180, 85],
      [-180, 0],
      [-180, -85],
    ],
    "world5_85_subdiv_walls"
  );

  // Antimeridian polygon touching both -180 and +180 vertically must remain AM (unwrapped span = 2)
  const twoOffsetGridCellsCCW = [
    [179, 0],
    [180, 0],
    [180, 1],
    [-180, 1],
    [-180, 2],
    [-179, 2],
    [-179, 3],
    [179, 3],
    [179, 0],
  ];
  t.equal(isClockwise(twoOffsetGridCellsCCW), false, "twoOffsetGridCells CCW");
  t.equal(
    isClockwise([...twoOffsetGridCellsCCW].reverse()),
    true,
    "twoOffsetGridCells CW"
  );

  // 100-vertex polar circles & multi-winding polar rings stay on spherical polar path
  const polarCircleN: number[][] = [];
  for (let i = 0; i < 100; i++) {
    const lon = -180 + i * 3.6;
    const lat = 75 + 2 * Math.sin((lon * Math.PI) / 90);
    polarCircleN.push([lon, lat]);
  }
  polarCircleN.push(polarCircleN[0]);
  t.equal(isClockwise(polarCircleN), false, "100-vtx North polar circle CCW");
  t.equal(
    isClockwise([...polarCircleN].reverse()),
    true,
    "100-vtx North polar circle CW"
  );

  const multiWindNorthCCW = [
    [0, 80],
    [120, 82],
    [-120, 78],
    [0, 80],
    [120, 82],
    [-120, 78],
    [0, 80],
  ];
  t.equal(isClockwise(multiWindNorthCCW), false, "multi-winding North cap CCW");
  t.equal(
    isClockwise([...multiWindNorthCCW].reverse()),
    true,
    "multi-winding North cap CW"
  );

  t.end();
});

test("isClockwise -- unwrapped [0,360]/[-360,0] rings & explicit RFC 7946 bbox (71-2)", (t) => {
  const unwrapped350 = [
    [0, 0],
    [350, 0],
    [350, 80],
    [0, 80],
    [0, 0],
  ];
  const unwrapped200 = [
    [10, 0],
    [200, 0],
    [200, 10],
    [10, 10],
    [10, 0],
  ];
  const unwrappedNeg = [
    [-350, 0],
    [0, 0],
    [0, 80],
    [-350, 80],
    [-350, 0],
  ];
  t.equal(isClockwise(unwrapped350), false, "[0..350] unwrapped CCW");
  t.equal(
    isClockwise([...unwrapped350].reverse()),
    true,
    "[0..350] unwrapped CW"
  );
  t.equal(isClockwise(unwrapped200), false, "[10..200] unwrapped CCW");
  t.equal(
    isClockwise([...unwrapped200].reverse()),
    true,
    "[10..200] unwrapped CW"
  );
  t.equal(isClockwise(unwrappedNeg), false, "[-350..0] unwrapped CCW");
  t.equal(
    isClockwise([...unwrappedNeg].reverse()),
    true,
    "[-350..0] unwrapped CW"
  );

  // Zero discontinuity cliff around lon = 360
  for (const east of [359.999, 360, 361]) {
    const ring = [
      [0, 0],
      [east, 0],
      [east, 10],
      [0, 10],
      [0, 0],
    ];
    t.equal(isClockwise(ring), false, `[0..${east}] CCW has no 360 cliff`);
    t.equal(
      isClockwise([...ring].reverse()),
      true,
      `[0..${east}] CW has no 360 cliff`
    );
  }

  // Explicit RFC 7946 bbox on LineString Geometry & Feature
  const wideBoxCCW = [
    [-170, -60],
    [170, -60],
    [170, 70],
    [-170, 70],
    [-170, -60],
  ];
  t.equal(
    isClockwise({
      type: "LineString",
      bbox: [-170, -60, 170, 70],
      coordinates: wideBoxCCW,
    }),
    false,
    "LineString.bbox non-antimeridian preserves CCW"
  );
  t.equal(
    isClockwise({
      type: "LineString",
      bbox: [-170, -60, 170, 70],
      coordinates: [...wideBoxCCW].reverse(),
    }),
    true,
    "LineString.bbox non-antimeridian preserves CW"
  );
  t.equal(
    isClockwise(
      lineString(wideBoxCCW, {}, { bbox: [-170, -60, 0, 170, 70, 1000] })
    ),
    false,
    "Feature.bbox 6D non-antimeridian preserves CCW"
  );

  // RFC 7946 §5.2 antimeridian bbox (west > east) unwraps across antimeridian
  const amCCW = [
    [170, 0],
    [-170, 0],
    [-170, 10],
    [170, 10],
    [170, 0],
  ];
  t.equal(
    isClockwise(lineString(amCCW, {}, { bbox: [170, 0, -170, 10] })),
    false,
    "antimeridian Feature.bbox preserves AM CCW"
  );
  t.equal(
    isClockwise(
      lineString([...amCCW].reverse(), {}, { bbox: [170, 0, -170, 10] })
    ),
    true,
    "antimeridian Feature.bbox preserves AM CW"
  );

  // Innermost valid bbox wins (geometry.bbox > feature.bbox); invalid geometry.bbox falls back
  t.equal(
    isClockwise({
      type: "Feature",
      bbox: [-170, 0, 170, 10],
      properties: {},
      geometry: {
        type: "LineString",
        bbox: [170, 0, -170, 10],
        coordinates: amCCW,
      },
    }),
    false,
    "innermost AM geometry.bbox overrides non-AM feature.bbox"
  );
  t.equal(
    isClockwise({
      type: "Feature",
      bbox: [170, -60, -170, 70],
      properties: {},
      geometry: {
        type: "LineString",
        bbox: [-170, -60, 170, 70],
        coordinates: wideBoxCCW,
      },
    }),
    false,
    "innermost non-AM geometry.bbox overrides AM feature.bbox"
  );
  t.equal(
    isClockwise({
      type: "Feature",
      bbox: [-170, -60, 170, 70],
      properties: {},
      geometry: {
        type: "LineString",
        bbox: [NaN, -60, 170, 70],
        coordinates: wideBoxCCW,
      },
    }),
    false,
    "invalid geometry.bbox falls back to valid feature.bbox"
  );

  // Genuine polar cap with RFC 7946 §5.2 polar bbox remains on spherical polar branch
  const northAsymCCW = [
    [0, 80],
    [90, 82],
    [180, 80],
    [-90, 78],
    [0, 80],
  ];
  t.equal(
    isClockwise(lineString(northAsymCCW, {}, { bbox: [-180, 78, 180, 90] })),
    false,
    "polar cap with RFC 7946 polar bbox stays CCW"
  );
  t.equal(
    isClockwise(
      lineString([...northAsymCCW].reverse(), {}, { bbox: [-180, 78, 180, 90] })
    ),
    true,
    "polar cap with RFC 7946 polar bbox stays CW"
  );

  t.end();
});

test("isClockwise -- wide open LineStrings stay strictly planar (71-3)", (t) => {
  const colS = [
    [-120, -10],
    [0, -10],
    [120, -10],
  ];
  const colN = [
    [-120, 10],
    [0, 10],
    [120, 10],
  ];
  t.equal(isClockwise(colS), false, "zero-area collinear open line in South");
  t.equal(isClockwise(colN), false, "zero-area collinear open line in North");
  t.equal(
    isClockwise([...colS].reverse()),
    false,
    "reversed collinear open line in South"
  );
  t.equal(
    isClockwise([...colN].reverse()),
    false,
    "reversed collinear open line in North"
  );

  const wideOpenArc = (y: number) => [
    [-120, y],
    [0, y],
    [120, y],
    [120, y + 10],
    [-120, y + 10],
  ];
  for (const y of [-60, -20, 0, 20, 60]) {
    t.equal(
      isClockwise(wideOpenArc(y)),
      false,
      `wide open CCW arc translation-invariant at y=${y}`
    );
    t.equal(
      isClockwise([...wideOpenArc(y)].reverse()),
      true,
      `wide open CW arc translation-invariant at y=${y}`
    );
  }

  t.end();
});

test("isClockwise -- seam-alias polar caps, gridded polar rings, & global/stale/6D bboxes (71-R2)", (t) => {
  // Blocker 1: Genuine polar rings with explicit [180, lat], [-180, lat] seam-alias vertices
  const offPoleNorthSeam = [
    [0, 80],
    [90, 75],
    [180, 70],
    [-180, 70],
    [-90, 75],
    [0, 80],
  ];
  t.equal(
    isClockwise(offPoleNorthSeam),
    false,
    "off-pole CCW North Pole cap with seam alias"
  );
  t.equal(
    isClockwise([...offPoleNorthSeam].reverse()),
    true,
    "off-pole CW North Pole cap with seam alias"
  );

  const offPoleSouthSeam = [
    [0, -80],
    [-90, -75],
    [-180, -70],
    [180, -70],
    [90, -75],
    [0, -80],
  ];
  t.equal(
    isClockwise(offPoleSouthSeam),
    false,
    "off-pole CCW South Pole cap with seam alias"
  );
  t.equal(
    isClockwise([...offPoleSouthSeam].reverse()),
    true,
    "off-pole CW South Pole cap with seam alias"
  );

  // 72-vtx Arctic & Antarctic seam-alias caps
  const arctic72: number[][] = [];
  for (let lon = -180; lon <= 180; lon += 5) {
    arctic72.push([lon, 75 + 5 * Math.cos((lon * Math.PI) / 180)]);
  }
  arctic72.push(arctic72[0]);
  t.equal(isClockwise(arctic72), false, "72-vtx Arctic seam-alias cap CCW");
  t.equal(
    isClockwise([...arctic72].reverse()),
    true,
    "72-vtx Arctic seam-alias cap CW"
  );

  const antarctic72: number[][] = [];
  for (let lon = 180; lon >= -180; lon -= 5) {
    antarctic72.push([lon, -75 - 5 * Math.cos((lon * Math.PI) / 180)]);
  }
  antarctic72.push(antarctic72[0]);
  t.equal(
    isClockwise(antarctic72),
    false,
    "72-vtx Antarctic seam-alias cap CCW"
  );
  t.equal(
    isClockwise([...antarctic72].reverse()),
    true,
    "72-vtx Antarctic seam-alias cap CW"
  );

  // Longitude-rotation invariance on 72-vtx spherical circle (r=10, lat0=84, seam-split at +-180)
  const makeSphericalCircle = (lon0Deg: number) => {
    const rad = Math.PI / 180;
    const deg = 180 / Math.PI;
    const phi0 = 84 * rad;
    const d = 10 * rad;
    const sinPhi0 = Math.sin(phi0);
    const cosPhi0 = Math.cos(phi0);
    const sinD = Math.sin(d);
    const cosD = Math.cos(d);
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < 72; i++) {
      const bearing = (2 * Math.PI * (72 - i)) / 72;
      const sinLat = sinPhi0 * cosD + cosPhi0 * sinD * Math.cos(bearing);
      const lat = Math.asin(Math.max(-1, Math.min(1, sinLat)));
      const lon =
        lon0Deg +
        Math.atan2(
          Math.sin(bearing) * sinD * cosPhi0,
          cosD - sinPhi0 * sinLat
        ) *
          deg;
      let normLon = ((((lon + 180) % 360) + 360) % 360) - 180;
      if (normLon === -180) normLon = 180;
      pts.push([normLon, lat * deg]);
    }
    pts.sort((a, b) => a[0] - b[0]);
    const latSeam =
      Math.asin(
        Math.max(
          -1,
          Math.min(1, sinPhi0 * cosD + cosPhi0 * sinD * Math.cos(lon0Deg * rad))
        )
      ) * deg;
    const ring: number[][] = [[-180, latSeam]];
    for (const p of pts) {
      if (Math.abs(p[0]) < 180 - 1e-9) ring.push(p);
    }
    ring.push([180, latSeam]);
    ring.push([-180, latSeam]);
    return ring;
  };
  t.equal(
    isClockwise(makeSphericalCircle(0)),
    false,
    "72-vtx spherical polar circle lon0=0 CCW"
  );
  t.equal(
    isClockwise(makeSphericalCircle(180)),
    false,
    "72-vtx spherical polar circle lon0=180 CCW"
  );

  // No 1e-12 discontinuity cliff on flat polar caps (North & South)
  for (const eps of [-1e-12, 0, 1e-12]) {
    t.equal(
      isClockwise([
        [-180, 80],
        [-90, 80],
        [0, 80 + eps],
        [90, 80],
        [180, 80],
        [-180, 80],
      ]),
      false,
      `flat North polar cap no cliff at eps=${eps}`
    );
    t.equal(
      isClockwise([
        [180, -80],
        [90, -80],
        [0, -80 + eps],
        [-90, -80],
        [-180, -80],
        [180, -80],
      ]),
      false,
      `flat South polar cap no cliff at eps=${eps}`
    );
  }

  // Blocker 2: Gridded/rasterized & meridian-stepped polar rings stay on polar branch
  const gridded1795 = [
    [-179.5, 70],
    [-179.5, 70.5],
    [-90, 75],
    [0, 80],
    [90, 75],
    [179.5, 70.5],
    [179.5, 70],
    [-179.5, 70],
  ];
  const gridded180 = [
    [-180, 70],
    [-180, 70.5],
    [-90, 75],
    [0, 80],
    [90, 75],
    [180, 70.5],
    [180, 70],
    [-180, 70],
  ];
  const gridded360: number[][] = [];
  for (let i = -180; i < 180; i++) {
    const lat =
      Math.round((75 + 5 * Math.cos(((i + 0.5) * Math.PI) / 180)) * 2) / 2;
    gridded360.push([i, lat]);
    gridded360.push([i + 1, lat]);
  }
  gridded360.push([-180, gridded360[0][1]]);
  const eezStepped = [
    [-170, 72],
    [-170, 74],
    [-90, 78],
    [0, 82],
    [90, 78],
    [170, 70],
    [170, 72],
    [-170, 72],
  ];
  t.equal(isClockwise(gridded1795), false, "gridded +-179.5 Arctic cap CCW");
  t.equal(
    isClockwise([...gridded1795].reverse()),
    true,
    "gridded +-179.5 Arctic cap CW"
  );
  t.equal(isClockwise(gridded180), false, "gridded +-180 Arctic cap CCW");
  t.equal(
    isClockwise([...gridded180].reverse()),
    true,
    "gridded +-180 Arctic cap CW"
  );
  t.equal(isClockwise(gridded360), false, "360-vtx 1-deg gridded Arctic CCW");
  t.equal(
    isClockwise([...gridded360].reverse()),
    true,
    "360-vtx 1-deg gridded Arctic CW"
  );
  t.equal(isClockwise(eezStepped), false, "polar EEZ stepped meridian CCW");
  t.equal(
    isClockwise([...eezStepped].reverse()),
    true,
    "polar EEZ stepped meridian CW"
  );

  // Gridded +-180 Arctic cap touching +90 at lon=0 (not on +-180 walls) stays polar
  const griddedTouchPole = [
    [-180, 70],
    [-180, 70.5],
    [-90, 75],
    [0, 90],
    [90, 75],
    [180, 70.5],
    [180, 70],
    [-180, 70],
  ];
  t.equal(
    isClockwise(griddedTouchPole),
    false,
    "gridded +-180 Arctic cap touching pole off-seam stays CCW"
  );

  // Blocker 3: Global 360-deg bbox, stale non-enclosing bbox, & invalid 6D minZ > maxZ bbox
  const fijiCCW = [
    [175, -18],
    [-175, -18],
    [-175, -16],
    [175, -16],
    [175, -18],
  ];
  const fijiCW = [...fijiCCW].reverse();
  t.equal(
    isClockwise(lineString(fijiCCW, {}, { bbox: [-180, -85, 180, 85] })),
    false,
    "global 360-deg bbox does not invert CCW Fiji AM ring"
  );
  t.equal(
    isClockwise(lineString(fijiCW, {}, { bbox: [-180, -85, 180, 85] })),
    true,
    "global 360-deg bbox does not invert CW Fiji AM ring"
  );
  t.equal(
    isClockwise(lineString(fijiCCW, {}, { bbox: [0, 0, 10, 10] })),
    false,
    "stale non-enclosing lon bbox does not invert CCW Fiji AM ring"
  );
  t.equal(
    isClockwise(lineString(fijiCCW, {}, { bbox: [-179, 50, 179, 60] })),
    false,
    "stale non-enclosing lat bbox does not invert CCW Fiji AM ring"
  );
  t.equal(
    isClockwise(
      lineString(fijiCCW, {}, { bbox: [-175, -18, 500, 175, -16, 100] })
    ),
    false,
    "invalid 6D minZ > maxZ bbox ignored for CCW Fiji AM ring"
  );

  // Non-AM bbox touching -180 on one side (span 350 < 360) still stays planar
  const wideWestEdgeCCW = [
    [-180, -60],
    [170, -60],
    [170, 70],
    [-180, 70],
    [-180, -60],
  ];
  t.equal(
    isClockwise(
      lineString(wideWestEdgeCCW, {}, { bbox: [-180, -60, 170, 70] })
    ),
    false,
    "non-AM bbox [-180,-60,170,70] preserves planar CCW"
  );
  t.equal(
    isClockwise(
      lineString(
        [...wideWestEdgeCCW].reverse(),
        {},
        { bbox: [-180, -60, 170, 70] }
      )
    ),
    true,
    "non-AM bbox [-180,-60,170,70] preserves planar CW"
  );

  // Invalid 6D geometry.bbox (minZ > maxZ) falls back to valid feature.bbox
  t.equal(
    isClockwise({
      type: "Feature",
      bbox: [-180, -60, 170, 70],
      properties: {},
      geometry: {
        type: "LineString",
        bbox: [-180, -60, 1000, 170, 70, 0],
        coordinates: wideWestEdgeCCW,
      },
    }),
    false,
    "invalid 6D minZ > maxZ geometry.bbox falls back to valid feature.bbox"
  );

  t.end();
});

test("isClockwise -- bowed world masks, perturbation continuity, & RFC 7946 non-AM bbox precedence (75-1, 75-2)", (t) => {
  const checkRotationsAndReverse = (
    ringCCW: number[][],
    label: string,
    bbox?: [number, number, number, number]
  ) => {
    const verts = ringCCW.slice(0, -1);
    for (let r = 0; r < verts.length; r++) {
      const rot = [...verts.slice(r), ...verts.slice(0, r)];
      rot.push(rot[0]);
      const cwRot = [...rot].reverse();
      if (bbox) {
        t.equal(
          isClockwise({ type: "LineString", coordinates: rot, bbox }),
          false,
          `${label} CCW bbox rot ${r}`
        );
        t.equal(
          isClockwise({ type: "LineString", coordinates: cwRot, bbox }),
          true,
          `${label} CW bbox rot ${r}`
        );
      } else {
        t.equal(isClockwise(rot), false, `${label} CCW rot ${r}`);
        t.equal(isClockwise(cwRot), true, `${label} CW rot ${r}`);
      }
    }
  };

  // 75-1: Bowed/curved world masks & world-minus-Arctic ocean masks (all rotations & reversals)
  checkRotationsAndReverse(
    [
      [-180, -85],
      [-60, -85.5],
      [60, -85.5],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85],
    ],
    "world6Bowed"
  );
  checkRotationsAndReverse(
    [
      [-180, -85],
      [0, -85.5],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85],
    ],
    "world5Bowed"
  );
  checkRotationsAndReverse(
    [
      [-180, -85],
      [180, -85],
      [180, 65],
      [90, 72],
      [0, 75],
      [-90, 70],
      [-180, 65],
      [-180, -85],
    ],
    "worldMinusArctic"
  );
  checkRotationsAndReverse(
    [
      [-180, -85],
      [180, -85],
      [180, 65],
      [90, 72],
      [0, 55],
      [-90, 70],
      [-180, 65],
      [-180, -85],
    ],
    "worldMinusArcticBay"
  );
  checkRotationsAndReverse(
    [
      [-180, -85],
      [120, -85],
      [180, -85],
      [180, 65],
      [90, 72],
      [0, 75],
      [-90, 70],
      [-180, 65],
      [-180, -85],
    ],
    "worldMinusArcticExtraBotVtx"
  );
  checkRotationsAndReverse(
    [
      [-180, -80],
      [0, -88],
      [180, -80],
      [180, 80],
      [-180, 80],
      [-180, 79.5],
      [-170, 79.5],
      [-170, 75],
      [-180, 75],
      [-180, -80],
    ],
    "worldNotchedWestNearTopBotBow"
  );

  // 75-1: < 5-deg full-height planar strips & > 180-deg rectangles with bays/waves/notches
  checkRotationsAndReverse(
    [
      [-120, 10],
      [120, 10],
      [120, 14],
      [0, 13],
      [-120, 14],
      [-120, 10],
    ],
    "rect240_4deg_bay1"
  );
  checkRotationsAndReverse(
    [
      [-120, -14],
      [0, -13],
      [120, -14],
      [120, -10],
      [-120, -10],
      [-120, -14],
    ],
    "rect240_4deg_SouthBay"
  );
  const band3Bay = [
    [-180, 10],
    [180, 10],
    [180, 13],
    [60, 12],
    [-60, 13],
    [-180, 13],
    [-180, 10],
  ];
  checkRotationsAndReverse(band3Bay, "band3Bay_10_13_bay1");
  checkRotationsAndReverse(
    band3Bay,
    "band3Bay_10_13_bay1_360bbox",
    [-180, 10, 180, 13]
  );
  checkRotationsAndReverse(
    [
      [-180, -13],
      [0, -11.5],
      [180, -13],
      [180, -10],
      [-180, -10],
      [-180, -13],
    ],
    "band3Bay_SouthMirror"
  );
  checkRotationsAndReverse(
    [
      [-180, 30],
      [180, 30],
      [180, 34],
      [120, 33.2],
      [60, 32.5],
      [0, 33.0],
      [-60, 32.8],
      [-120, 33.5],
      [-180, 34],
      [-180, 30],
    ],
    "zonalBand30_34_coast"
  );
  checkRotationsAndReverse(
    [
      [-180, 10],
      [180, 10],
      [180, 14],
      [90, 14],
      [90, 12],
      [-90, 12],
      [-90, 14],
      [-180, 14],
      [-180, 10],
    ],
    "uShapedStrip4deg"
  );
  checkRotationsAndReverse(
    [
      [-180, 10],
      [180, 10],
      [180, 14],
      [0, 14],
      [-180, 14],
      [-180, 12.25],
      [-175, 12.25],
      [-175, 11.75],
      [-180, 11.75],
      [-180, 10],
    ],
    "notchedWest4deg"
  );
  checkRotationsAndReverse(
    [
      [-180, 10],
      [180, 10],
      [180, 13],
      [60, 12],
      [-60, 13.1],
      [-180, 13],
      [-180, 10],
    ],
    "band3Wave_outward_and_bay"
  );
  checkRotationsAndReverse(
    [
      [-180, 10],
      [180, 10],
      [180, 13],
      [60, 12],
      [-60, 13 + 2e-9],
      [-180, 13],
      [-180, 10],
    ],
    "band3BayPlus2e9"
  );

  // 75-1: Zero discontinuity cliff across 1e-9 on bandN, bandS, rect240S, rect240N, world6
  for (const eps of [0, 1e-12, 1e-9, 2e-9, 1e-6, 1e-3, 0.5, 2, 5]) {
    const bandN = [
      [-180, 10],
      [180, 10],
      [180, 50],
      [60, 50 + eps],
      [-60, 50],
      [-180, 50],
      [-180, 10],
    ];
    const bandS = [
      [-180, -50],
      [-60, -50 - eps],
      [60, -50],
      [180, -50],
      [180, -10],
      [-180, -10],
      [-180, -50],
    ];
    const world6 = [
      [-180, -85],
      [-60, -85 - eps],
      [60, -85 - eps],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85],
    ];
    t.equal(isClockwise(bandN), false, `bandN CCW eps=${eps}`);
    t.equal(isClockwise([...bandN].reverse()), true, `bandN CW eps=${eps}`);
    t.equal(isClockwise(bandS), false, `bandS CCW eps=${eps}`);
    t.equal(isClockwise([...bandS].reverse()), true, `bandS CW eps=${eps}`);
    t.equal(isClockwise(world6), false, `world6 CCW eps=${eps}`);
    t.equal(isClockwise([...world6].reverse()), true, `world6 CW eps=${eps}`);
    if (eps <= 2) {
      const rect240S = [
        [-120, -20],
        [0, -20 - eps],
        [120, -20],
        [120, -10],
        [-120, -10],
        [-120, -20],
      ];
      const rect240N = [
        [-120, 10],
        [120, 10],
        [120, 20],
        [0, 20 + eps],
        [-120, 20],
        [-120, 10],
      ];
      t.equal(isClockwise(rect240S), false, `rect240S CCW eps=${eps}`);
      t.equal(
        isClockwise([...rect240S].reverse()),
        true,
        `rect240S CW eps=${eps}`
      );
      t.equal(isClockwise(rect240N), false, `rect240N CCW eps=${eps}`);
      t.equal(
        isClockwise([...rect240N].reverse()),
        true,
        `rect240N CW eps=${eps}`
      );
    }
  }

  // Full inward & outward sweeps on tinyBand (0.01 deg) and rect240_1deg (1 deg): zero 15% or 1e-9 cliff
  for (const eps of [
    -0.005, -0.003, -0.002, -0.0016, -0.0015, -0.0014, -0.001, -2e-9, 0, 2e-9,
    0.001, 0.002,
  ]) {
    const tinyBand = [
      [-180, 10],
      [180, 10],
      [180, 10.01],
      [60, 10.01 + eps],
      [-60, 10.01],
      [-180, 10.01],
      [-180, 10],
    ];
    t.equal(isClockwise(tinyBand), false, `tinyBand CCW eps=${eps}`);
    t.equal(
      isClockwise([...tinyBand].reverse()),
      true,
      `tinyBand CW eps=${eps}`
    );
  }
  for (const eps of [
    -0.5, -0.3, -0.2, -0.16, -0.15, -0.14, -0.1, -2e-9, 0, 2e-9, 0.1, 0.2,
  ]) {
    const rect240OneDeg = [
      [-120, -20],
      [0, -20 - eps],
      [120, -20],
      [120, -19],
      [-120, -19],
      [-120, -20],
    ];
    t.equal(isClockwise(rect240OneDeg), false, `rect240_1deg CCW eps=${eps}`);
    t.equal(
      isClockwise([...rect240OneDeg].reverse()),
      true,
      `rect240_1deg CW eps=${eps}`
    );
  }

  // Zero H=5-deg wall-height cliff & zero equator-crossing cliff
  for (const h of [0.5, 1, 2, 4, 4.9, 4.999999, 5.0, 5.000001, 6, 10]) {
    const bandBay25 = [
      [-180, 10],
      [180, 10],
      [180, 10 + h],
      [0, 10 + 0.75 * h],
      [-180, 10 + h],
      [-180, 10],
    ];
    t.equal(isClockwise(bandBay25), false, `bandBay25pct CCW H=${h}`);
    t.equal(
      isClockwise([...bandBay25].reverse()),
      true,
      `bandBay25pct CW H=${h}`
    );
  }
  for (const y0 of [-3.5, -3.0, -2.999, -1.5, -0.001, 0.0, 0.001, 1.0, 10.0]) {
    const bandBay3 = [
      [-180, y0],
      [180, y0],
      [180, y0 + 3],
      [0, y0 + 1.5],
      [-180, y0 + 3],
      [-180, y0],
    ];
    t.equal(isClockwise(bandBay3), false, `bandBay3 CCW y0=${y0}`);
    t.equal(isClockwise([...bandBay3].reverse()), true, `bandBay3 CW y0=${y0}`);
  }

  // Scale-invariant gridded polar caps (micro, ultra-flat, coarse step 2..6 deg, N/S, phase-shifted)
  const makeGriddedPolar = (
    baseLat: number,
    amp: number,
    step: number,
    north = true,
    phiDeg = 0
  ): number[][] => {
    const pts: number[][] = [];
    const phi = (phiDeg * Math.PI) / 180;
    if (north) {
      const low = baseLat - amp;
      pts.push([-180, low], [-180, low + step]);
      for (let lon = -170; lon < 180; lon += 10) {
        pts.push([
          lon,
          Math.round(
            (baseLat + amp * Math.cos((lon * Math.PI) / 180 - phi)) * 10000
          ) / 10000,
        ]);
      }
      pts.push([180, low + step], [180, low], [-180, low]);
    } else {
      const hi = baseLat + amp;
      pts.push([180, hi], [180, hi - step]);
      for (let lon = 170; lon > -180; lon -= 10) {
        pts.push([
          lon,
          Math.round(
            (baseLat - amp * Math.cos((lon * Math.PI) / 180 - phi)) * 10000
          ) / 10000,
        ]);
      }
      pts.push([-180, hi - step], [-180, hi], [180, hi]);
    }
    return pts;
  };

  for (const [label, ring] of [
    ["griddedArctic (74-1)", makeGriddedPolar(70.5, 0.5, 0.5, true)],
    ["ultraFlatGriddedN", makeGriddedPolar(70.3, 0.3, 0.5, true)],
    ["ultraFlatGriddedS", makeGriddedPolar(-70.3, 0.3, 0.5, false)],
    ["microGriddedN_0.06", makeGriddedPolar(70.03, 0.03, 0.05, true)],
    ["coarseGriddedN_step2", makeGriddedPolar(71.2, 1.2, 2.0, true)],
    ["coarseGriddedN_step4.9", makeGriddedPolar(73.0, 3.0, 4.9, true)],
    ["coarseGriddedN_step5.0", makeGriddedPolar(73.0, 3.0, 5.0, true)],
    ["coarseGriddedS_step5.0", makeGriddedPolar(-73.0, 3.0, 5.0, false)],
    ["coarseGriddedN_step6.0", makeGriddedPolar(73.5, 3.5, 6.0, true)],
    ["phaseShiftedGriddedN_30", makeGriddedPolar(73.0, 3.0, 5.0, true, 30)],
    ["phaseShiftedGriddedN_90", makeGriddedPolar(73.0, 3.0, 5.0, true, 90)],
  ] as Array<[string, number[][]]>) {
    t.equal(isClockwise(ring), false, `${label} stays polar CCW`);
    t.equal(
      isClockwise([...ring].reverse()),
      true,
      `${label} reversed stays polar CW`
    );
  }

  // 75-2: Explicit RFC 7946 §5.2 non-AM bbox takes precedence even when totalShift !== 0
  const wideTrapCCW = [
    [-170, 10],
    [170, 10],
    [165, 70],
    [0, 70],
    [-165, 70],
    [-170, 10],
  ];
  const wideTriCCW = [
    [-170, 10],
    [170, 10],
    [0, 70],
    [-170, 10],
  ];
  const wide5Bowed = [
    [-170, -60],
    [0, -61],
    [170, -60],
    [170, 70],
    [-170, 70],
    [-170, -60],
  ];
  checkRotationsAndReverse(wideTrapCCW, "wideTrapCCW", [-170, 10, 170, 70]);
  checkRotationsAndReverse(wideTriCCW, "wideTriCCW", [-170, 10, 170, 70]);
  checkRotationsAndReverse(wide5Bowed, "wide5Bowed", [-170, -61, 170, 70]);

  t.equal(
    isClockwise(
      lineString(wideTrapCCW, {}, { bbox: [-170, 10, 0, 170, 70, 1000] })
    ),
    false,
    "wideTrapCCW Feature 6D non-AM bbox stays CCW"
  );
  t.equal(
    isClockwise(
      lineString(
        [...wideTriCCW].reverse(),
        {},
        { bbox: [-170, 10, 0, 170, 70, 1000] }
      )
    ),
    true,
    "wideTriCW Feature 6D non-AM bbox stays CW"
  );
  t.equal(
    isClockwise(
      lineString(wide5Bowed, {}, { bbox: [-170, -61, -50, 170, 70, 500] })
    ),
    false,
    "wide5Bowed Feature 6D non-AM bbox stays CCW"
  );

  // South polar cap with RFC 7946 §5.2 polar bbox stays polar
  const southAsymCCW = [
    [0, -80],
    [-90, -82],
    [180, -80],
    [90, -78],
    [0, -80],
  ];
  t.equal(
    isClockwise(lineString(southAsymCCW, {}, { bbox: [-180, -90, 180, -78] })),
    false,
    "South polar cap with RFC 7946 polar bbox stays CCW"
  );
  t.equal(
    isClockwise(
      lineString(
        [...southAsymCCW].reverse(),
        {},
        { bbox: [-180, -90, 180, -78] }
      )
    ),
    true,
    "South polar cap with RFC 7946 polar bbox stays CW"
  );

  t.end();
});
