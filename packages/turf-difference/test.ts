import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { glob } from "glob";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { featureCollection, polygon } from "@turf/helpers";
import { difference } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

test("turf-difference", (t) => {
  glob.sync(directories.in + "*.geojson").forEach((filepath) => {
    const { name, base } = path.parse(filepath);
    const [polygon1, polygon2] = loadJsonFileSync(filepath).features;

    if (name.includes("skip")) return t.skip(name);

    // Red Polygon1
    polygon1.properties = Object.assign(polygon1.properties || {}, {
      "fill-opacity": 0.5,
      fill: "#F00",
    });
    // Blue Polygon2
    polygon2.properties = Object.assign(polygon2.properties || {}, {
      "fill-opacity": 0.5,
      fill: "#00F",
    });

    const results = featureCollection([polygon1, polygon2]);

    const result = difference(results);
    if (result) {
      // Green Polygon
      result.properties = { "fill-opacity": 1, fill: "#0F0" };
      results.features.push(result);
    }

    if (process.env.REGEN) writeJsonFileSync(directories.out + base, results);
    t.deepEqual(results, loadJsonFileSync(directories.out + base), name);
  });
  t.end();
});

test("turf-difference - support specific polygons", (t) => {
  const poly1 = polygon([
    [
      [121, -31],
      [144, -31],
      [144, -15],
      [121, -15],
      [121, -31],
    ],
  ]);
  const poly2 = polygon([
    [
      [126, -28],
      [140, -28],
      [140, -20],
      [126, -20],
      [126, -28],
    ],
  ]);

  t.assert(
    difference(featureCollection([poly1, poly2])),
    "geometry object support"
  );
  t.end();
});

test("turf-difference - prevent input mutation", (t) => {
  const poly1 = polygon([
    [
      [121, -31],
      [144, -31],
      [144, -15],
      [121, -15],
      [121, -31],
    ],
  ]);
  const poly2 = polygon([
    [
      [126, -28],
      [140, -28],
      [140, -20],
      [126, -20],
      [126, -28],
    ],
  ]);
  const before1 = JSON.parse(JSON.stringify(poly1));
  const before2 = JSON.parse(JSON.stringify(poly2));

  difference(featureCollection([poly1, poly2]));
  t.deepEqual(poly1, before1, "polygon1 should not mutate");
  t.deepEqual(poly2, before2, "polygon2 should not mutate");
  t.end();
});

test("turf-difference - complete overlap", (t) => {
  const poly = polygon([
    [
      [121, -31],
      [144, -31],
      [144, -15],
      [121, -15],
      [121, -31],
    ],
  ]);

  const result = difference(featureCollection([poly, poly]));
  t.deepEqual(result, null, "difference should be null");
  t.end();
});

test("difference - unable to complete output ring - issue 2409", (t) => {
  // Test examples copied from https://github.com/Turfjs/turf/issues/2409
  const area1 = polygon([
    [
      [11.79926, 59.307999],
      [18.80383, 60.15596],
      [18.73765340635914, 60.23951348693759],
      [18.58133, 60.34301],
      [11.79926, 59.307999],
    ],
  ]);

  const area1_subtract = polygon([
    [
      [11.79926, 59.307999],
      [18.80383, 60.15596],
      [
        18.73765340635913, // Subtract 1 to final digit
        60.23951348693759,
      ],
      [18.58133, 60.34301],
      [11.79926, 59.307999],
    ],
  ]);

  const area1_add = polygon([
    [
      [11.79926, 59.307999],
      [18.80383, 60.15596],
      [
        18.73765340635915, // Add 1 to final digit
        60.23951348693759,
      ],
      [18.58133, 60.34301],
      [11.79926, 59.307999],
    ],
  ]);

  const area2 = polygon([
    [
      [18.35554, 60.35768],
      [18.58133, 60.34301],
      [18.75959, 60.22499],
      [18.80383, 60.15596],
      [18.35554, 60.35768],
    ],
  ]);

  t.doesNotThrow(
    () => difference(featureCollection([area1, area2])),
    "[area1, area2] should not throw"
  );
  t.doesNotThrow(
    () => difference(featureCollection([area1_subtract, area2])),
    "[area1_subtract, area2] should not throw"
  );
  t.doesNotThrow(
    () => difference(featureCollection([area1_add, area2])),
    "[area1_add, area2] should not throw"
  );

  t.end();
});

test("difference - unable to complete output ring - issue 2277", (t) => {
  // Test example copied from https://github.com/Turfjs/turf/issues/2277
  const poly1 = polygon([
    [
      [54.56658645236534, 24.445194105819738],
      [54.56658654953498, 24.441605817571325],
      [54.57000000000001, 24.43981171174874],
      [54.57341345046501, 24.441605817571325],
      [54.573413547634665, 24.445194105819738],
      [54.57000000000001, 24.44698828825126],
      [54.56658645236534, 24.445194105819738],
    ],
    [
      [54.56795530519258, 24.44447467409078],
      [54.57000000000001, 24.4455493756693],
      [54.57204469480743, 24.44447467409078],
      [54.57204465994316, 24.442325298422087],
      [54.57000000000001, 24.441250624330703],
      [54.56795534005685, 24.442325298422087],
      [54.56795530519258, 24.44447467409078],
    ],
  ]);

  const poly2 = polygon([
    [
      [54.569778932416476, 24.441366817541834],
      [54.56977894449294, 24.441074136738756],
      [54.57000000000001, 24.441190327160086],
      [54.57084694057397, 24.440745161222193],
      [54.57084693745136, 24.44028034081218],
      [54.571147760242575, 24.44043845608456],
      [54.57114771720956, 24.441853864959285],
      [54.57080496898934, 24.4416737163564],
      [54.57080502276297, 24.441026402022757],
      [54.57074511559248, 24.441057889217532],
      [54.57074509421786, 24.441642246152345],
      [54.57000000000001, 24.441250624330703],
      [54.569778932416476, 24.441366817541834],
    ],
  ]);

  t.doesNotThrow(
    () => difference(featureCollection([poly1, poly2])),
    "[poly1, poly2] should not throw"
  );

  t.end();
});

test("difference - maximum call stack size exceeded - issue 2479", (t) => {
  // Test example copied from https://github.com/Turfjs/turf/issues/2479
  const poly1 = polygon([
    [
      [49.93317115095019, 20.170898437500004],
      [49.93927561914192, 20.16278743743897],
      [49.941126142253154, 20.165448188781742],
      [49.934096538617936, 20.174009799957275],
      [49.93317115095019, 20.170898437500004],
    ],
  ]);

  const poly2 = polygon([
    [
      [49.93317115095019, 20.170898437500004],
      [49.933680058500165, 20.170222252607346],
      [49.933758735535065, 20.170222252607346],
      [49.933803934349285, 20.170152112841606],
      [49.933803934349285, 20.170057658905122],
      [49.934306839656294, 20.169389449185992],
      [49.93434632011994, 20.16945071518421],
      [49.93434632011994, 20.16959099471569],
      [49.93448191656261, 20.16980141401291],
      [49.93457231419105, 20.16980141401291],
      [49.93466271181949, 20.16966113448143],
      [49.93484350707638, 20.16966113448143],
      [49.93520509759015, 20.169100016355515],
      [49.93529549521859, 20.169100016355515],
      [49.935928278617695, 20.168118059635166],
      [49.936018676246135, 20.168118059635166],
      [49.93660626083101, 20.167206242680553],
      [49.93660626083101, 20.167065963149074],
      [49.9367870560879, 20.166785404086117],
      [49.9367870560879, 20.166645124554638],
      [49.93714864660167, 20.166084006428722],
      [49.93714864660167, 20.165613543475054],
      [49.93742361679489, 20.16524819088677],
      [49.93755543592966, 20.165452748537067],
      [49.938504611028314, 20.16397981345654],
      [49.938504611028314, 20.163811875057462],
      [49.93927561914192, 20.16278743743897],
      [49.941126142253154, 20.165448188781742],
      [49.93988364085967, 20.16696147663808],
      [49.93981537664073, 20.166855543851856],
      [49.93958938256963, 20.167206242680553],
      [49.93958938256963, 20.167319864563666],
      [49.934096538617936, 20.174009799957275],
      [49.93317115095019, 20.170898437500004],
    ],
  ]);

  t.doesNotThrow(
    () => difference(featureCollection([poly1, poly2])),
    "[poly1, poly2] should not throw"
  );

  t.end();
});

test("difference - unable to find segment - issue 2306", (t) => {
  // Test example copied from https://github.com/Turfjs/turf/issues/2306
  const poly1 = polygon([
    [
      [10.299138347373786, 48.460352133145804],
      [10.299142854373908, 48.46034913552448],
      [10.299142854373908, 48.460339214732976],
      [10.299225267807545, 48.46033958029495],
      [10.29927355737747, 48.46034017606536],
      [10.29927355737747, 48.46034613790316],
      [10.299266796877285, 48.46035363195647],
      [10.299257782877039, 48.46035363195647],
      [10.299251022376856, 48.46035812838846],
      [10.299251022376856, 48.46036507625937],
      [10.299195961284822, 48.4603647734974],
      [10.299201445375504, 48.46036112600978],
      [10.29919468487532, 48.460356629577795],
      [10.299187924375136, 48.46035812838846],
      [10.299187924375136, 48.46036112600978],
      [10.299193387184792, 48.460364759343314],
      [10.299138347373786, 48.460364456698365],
      [10.299138347373786, 48.460352133145804],
    ],
    [
      [10.299142854373908, 48.46035812838846],
      [10.299145107873969, 48.46035962719912],
      [10.2991608823744, 48.46035812838846],
      [10.299158628874338, 48.46035363195647],
      [10.299149614874093, 48.46035363195647],
      [10.299142854373908, 48.46035812838846],
    ],
  ]);

  const poly2 = polygon([
    [
      [10.299138347373786, 48.46036049139952],
      [10.299187924375136, 48.46036028454162],
      [10.299187924375136, 48.46036112600978],
      [10.29919468487532, 48.46036562244176],
      [10.299201445375504, 48.46036112600978],
      [10.299200103800315, 48.46036023372349],
      [10.299208777179729, 48.46036019753419],
      [10.299209806197382, 48.46031596598246],
      [10.299250947482829, 48.460316111877646],
      [10.299251022376856, 48.460316161689924],
      [10.299251022376856, 48.46031915931125],
      [10.299257677970186, 48.46032358596932],
      [10.299256707063519, 48.46035434748375],
      [10.299251022376856, 48.46035812838846],
      [10.299251022376856, 48.4603761141164],
      [10.299246515376732, 48.46037911173772],
      [10.299246515376732, 48.4603872476338],
      [10.29919425093356, 48.460374326689575],
      [10.299190177875197, 48.460371617684416],
      [10.299188312254989, 48.46037285851485],
      [10.299138347373786, 48.460360506074],
      [10.299138347373786, 48.46036049139952],
    ],
  ]);

  t.doesNotThrow(
    () => difference(featureCollection([poly1, poly2])),
    "[poly1, poly2] should not throw"
  );

  t.end();
});

test("difference -- input validation guards (DIF-A1, DIF-A3) and valid edge cases", (t) => {
  type DiffInput = Parameters<typeof difference>[0];
  const asInput = (value: unknown): DiffInput => value as unknown as DiffInput;
  const polyFeat = (
    coordinates: unknown,
    properties: Record<string, unknown> | null = {}
  ) => ({
    type: "Feature",
    properties,
    geometry: { type: "Polygon", coordinates },
  });
  const mpFeat = (coordinates: unknown) => ({
    type: "Feature",
    properties: {},
    geometry: { type: "MultiPolygon", coordinates },
  });
  const fc = (features: unknown[]) =>
    asInput({ type: "FeatureCollection", features });

  const sq = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const sq2 = polygon([
    [
      [5, 5],
      [15, 5],
      [15, 15],
      [5, 15],
      [5, 5],
    ],
  ]);

  const assertCleanDomainError = (
    fn: () => unknown,
    label: string,
    pattern?: RegExp
  ) => {
    let caught: unknown;
    let threw = false;
    try {
      fn();
    } catch (err) {
      caught = err;
      threw = true;
    }
    if (!threw) {
      t.fail(`${label} should throw`);
      return;
    }
    const isDomainError =
      caught instanceof Error &&
      !(caught instanceof TypeError) &&
      !(caught instanceof RangeError);
    const msg = caught instanceof Error ? caught.message : String(caught);
    t.true(
      isDomainError && (!pattern || pattern.test(msg)),
      `${label} throws clean domain Error (not TypeError): ${msg}`
    );
  };

  // DIF-A1 (Critical): Non-finite coordinates (incl. Infinity fabrication repro)
  const sparse3dPos: unknown[] = new Array(3);
  sparse3dPos[0] = 0;
  sparse3dPos[1] = 0;
  const sparse4dPos: unknown[] = new Array(4);
  sparse4dPos[0] = 0;
  sparse4dPos[1] = 0;
  sparse4dPos[2] = 1;

  const badPositions: Array<[string, unknown]> = [
    ["DIF-A1: +Infinity (must not fabricate [Infinity,0])", [Infinity, 0]],
    ["DIF-A1: -Infinity", [-Infinity, 0]],
    ["DIF-A1: NaN", [Number.NaN, 0]],
    ["DIF-A1: 3D NaN", [0, 0, Number.NaN]],
    ["DIF-A1: 3D +Infinity", [0, 0, Number.POSITIVE_INFINITY]],
    ["DIF-A1: 3D -Infinity", [0, 0, Number.NEGATIVE_INFINITY]],
    ["DIF-A1: 3D string", [0, 0, "5"]],
    ["DIF-A1: 3D null", [0, 0, null]],
    ["DIF-A1: 3D undefined", [0, 0, undefined]],
    ["DIF-A1: 3D sparse hole", sparse3dPos],
    ["DIF-A1: 4D NaN", [0, 0, 1, Number.NaN]],
    ["DIF-A1: 4D +Infinity", [0, 0, 1, Number.POSITIVE_INFINITY]],
    ["DIF-A1: 4D sparse hole", sparse4dPos],
  ];
  for (const [label, badPos] of badPositions) {
    assertCleanDomainError(
      () =>
        difference(
          fc([polyFeat([[[0, 0], badPos, [10, 10], [0, 10], [0, 0]]]), sq2])
        ),
      `${label} (Polygon)`,
      /finite/i
    );
    assertCleanDomainError(
      () =>
        difference(
          fc([
            mpFeat([
              [
                [
                  [0, 0],
                  [2, 0],
                  [2, 2],
                  [0, 2],
                  [0, 0],
                ],
              ],
              [[[3, 3], badPos, [4, 4], [3, 4], [3, 3]]],
            ]),
            sq2,
          ])
        ),
      `${label} (MultiPolygon)`,
      /finite/i
    );
  }

  // DIF-A1: Malformed positions & depth checks
  const sparseRing: unknown[] = [
    [0, 0],
    [2, 0],
    [2, 2],
    [0, 2],
    [0, 0],
  ];
  delete sparseRing[2];

  const malformedCoords: Array<[string, unknown]> = [
    [
      "DIF-A1: null position at idx 1",
      [[[0, 0], null, [2, 2], [0, 2], [0, 0]]],
    ],
    [
      "DIF-A1: null position at idx 0",
      [[null, [2, 0], [2, 2], [0, 2], [0, 0]]],
    ],
    ["DIF-A1: sparse ring array", [sparseRing]],
    ["DIF-A1: 1-element position", [[[0, 0], [2], [2, 2], [0, 2], [0, 0]]]],
    [
      "DIF-A1: string coordinate",
      [
        [
          [0, 0],
          ["2", 0],
          [2, 2],
          [0, 2],
          [0, 0],
        ],
      ],
    ],
    ["DIF-A1: null coordinates", null],
    ["DIF-A1: empty ring [[]]", [[]]],
  ];
  for (const [label, coords] of malformedCoords) {
    assertCleanDomainError(
      () => difference(fc([polyFeat(coords), sq2])),
      label
    );
  }

  assertCleanDomainError(
    () =>
      difference(
        fc([
          mpFeat([
            [
              [0, 0],
              [10, 0],
              [10, 10],
              [0, 10],
              [0, 0],
            ],
          ]),
          sq2,
        ])
      ),
    "DIF-A1: MultiPolygon with 3D Polygon coordinates",
    /polygon/i
  );

  // DIF-A1: RFC 7946 LinearRing length >= 4 and XY closure
  const RING_LEN_RE =
    /^Each LinearRing of a Polygon must have 4 or more Positions\.$/;
  const RING_CLOSE_RE = /^First and last Position are not equivalent\.$/;

  const shortRingCases: Array<[string, unknown]> = [
    [
      "DIF-A1: 2-pt degenerate hole",
      polyFeat([
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [2, 2],
          [4, 4],
        ],
      ]),
    ],
    [
      "DIF-A1: 3-pt unclosed hole",
      polyFeat([
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [2, 2],
          [3, 4],
          [4, 2],
        ],
      ]),
    ],
    [
      "DIF-A1: 3-pt closed degenerate outer ring",
      polyFeat([
        [
          [0, 0],
          [4, 0],
          [0, 0],
        ],
      ]),
    ],
    [
      "DIF-A1: MultiPolygon 2-pt hole",
      mpFeat([
        [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
          [
            [2, 2],
            [4, 4],
          ],
        ],
      ]),
    ],
  ];
  for (const [label, badFeat] of shortRingCases) {
    assertCleanDomainError(
      () => difference(fc([badFeat, sq2])),
      label,
      RING_LEN_RE
    );
  }

  const unclosedRingCases: Array<[string, unknown]> = [
    [
      "DIF-A1: 4-pt unclosed outer ring",
      polyFeat([
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
        ],
      ]),
    ],
    [
      "DIF-A1: 4-pt unclosed hole (X mismatch)",
      polyFeat([
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [2, 2],
          [3, 4],
          [4, 2],
          [2.5, 2],
        ],
      ]),
    ],
    [
      "DIF-A1: 4-pt unclosed hole (Y mismatch)",
      polyFeat([
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [2, 2],
          [3, 4],
          [4, 2],
          [2, 2.5],
        ],
      ]),
    ],
    [
      "DIF-A1: MultiPolygon unclosed outer ring",
      mpFeat([
        [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ],
        ],
      ]),
    ],
    [
      "DIF-A1: 4D-nested Polygon unclosed ring",
      polyFeat([
        [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ],
        ],
      ]),
    ],
  ];
  for (const [label, badFeat] of unclosedRingCases) {
    assertCleanDomainError(
      () => difference(fc([badFeat, sq2])),
      label,
      RING_CLOSE_RE
    );
  }

  // DIF-A3: Top-level null/undefined/non-object, malformed containers, Feature(null), non-polygons
  assertCleanDomainError(
    () => difference(asInput(null)),
    "DIF-A3: features = null",
    /features/i
  );
  assertCleanDomainError(
    () => difference(asInput(undefined)),
    "DIF-A3: features = undefined",
    /features/i
  );
  assertCleanDomainError(
    () => difference(asInput(42)),
    "DIF-A3: features = 42",
    /features/i
  );
  assertCleanDomainError(
    () => difference(asInput([])),
    "DIF-A3: features = []",
    /features/i
  );

  const sparseFeatures: unknown[] = [sq, sq2];
  delete sparseFeatures[1];
  const malformedContainers: Array<[string, unknown]> = [
    [
      "DIF-A3: FeatureCollection missing features",
      { type: "FeatureCollection" },
    ],
    [
      "DIF-A3: FeatureCollection features=null",
      { type: "FeatureCollection", features: null },
    ],
    [
      "DIF-A3: FeatureCollection features=[sq, null]",
      { type: "FeatureCollection", features: [sq, null] },
    ],
    [
      "DIF-A3: FeatureCollection sparse features array",
      { type: "FeatureCollection", features: sparseFeatures },
    ],
    [
      "DIF-A3: FeatureCollection features=[sq, barePolygon]",
      { type: "FeatureCollection", features: [sq, sq2.geometry] },
    ],
    [
      "DIF-A3: GeometryCollection missing geometries",
      { type: "GeometryCollection" },
    ],
    [
      "DIF-A3: GeometryCollection geometries=[poly, null]",
      { type: "GeometryCollection", geometries: [sq.geometry, null] },
    ],
  ];
  for (const [label, input] of malformedContainers) {
    assertCleanDomainError(() => difference(asInput(input)), label);
  }

  const nullFeat = { type: "Feature", properties: {}, geometry: null };
  const closedMls = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "MultiLineString",
      coordinates: [
        [
          [5, 5],
          [15, 5],
          [15, 15],
          [5, 15],
          [5, 5],
        ],
      ],
    },
  };
  const ptFeat = {
    type: "Feature",
    properties: {},
    geometry: { type: "Point", coordinates: [1, 1] },
  };
  const lineFeat = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 0],
        [4, 4],
      ],
    },
  };

  assertCleanDomainError(
    () => difference(fc([sq, nullFeat])),
    "DIF-A3: 2-feature [Polygon, Feature(null)]",
    /polygon/i
  );
  assertCleanDomainError(
    () => difference(fc([sq, sq2, nullFeat])),
    "DIF-A3: 3-feature [Polygon, Polygon, Feature(null)]",
    /polygon/i
  );
  assertCleanDomainError(
    () => difference(fc([sq, closedMls])),
    "DIF-A3: closed MultiLineString + Polygon",
    /polygon/i
  );
  assertCleanDomainError(
    () => difference(fc([sq, ptFeat])),
    "DIF-A3: Point feature",
    /polygon/i
  );
  assertCleanDomainError(
    () => difference(fc([sq, lineFeat])),
    "DIF-A3: LineString feature",
    /polygon/i
  );
  assertCleanDomainError(
    () => difference(fc([])),
    "DIF-A3: empty FeatureCollection",
    /^Must have at least two features$/
  );
  assertCleanDomainError(
    () => difference(fc([sq])),
    "DIF-A3: 1-feature FeatureCollection",
    /^Must have at least two features$/
  );

  // Finite-position check runs before ring length/closure checks
  assertCleanDomainError(
    () =>
      difference(
        fc([
          polyFeat([
            [
              [Number.NaN, 0],
              [10, 0],
              [10, 10],
              [0, 10],
              [Number.NaN, 0],
            ],
          ]),
          sq2,
        ])
      ),
    "DIF-A1: NaN at first/last reports finite error before closure",
    /finite/i
  );
  assertCleanDomainError(
    () =>
      difference(
        fc([
          polyFeat([
            [
              [0, 0],
              [Number.NaN, 0],
            ],
          ]),
          sq2,
        ])
      ),
    "DIF-A1: 2-pt ring with NaN reports finite error before ring length",
    /finite/i
  );

  // Valid edge cases: 4D coords, -0/+0 closure, holed polygon, empty Polygon/MultiPolygon
  const baseResult = difference(featureCollection([sq, sq2]));
  const poly4d = polyFeat([
    [
      [0, 0, 10, 100],
      [10, 0, 20, 200],
      [10, 10, 30, 300],
      [0, 10, 40, 400],
      [0, 0, 10, 100],
    ],
  ]);
  t.deepEqual(
    difference(fc([poly4d, sq2]))?.geometry,
    baseResult?.geometry,
    "DIF-A1: valid 4D coordinates difference cleanly"
  );
  const negZeroClosed = polyFeat([
    [
      [-0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, -0],
    ],
  ]);
  t.equal(
    difference(fc([negZeroClosed, sq2]))?.geometry.type,
    "Polygon",
    "DIF-A1: -0/+0 closed ring differences cleanly"
  );
  const innerCut = polygon([
    [
      [3, 3],
      [7, 3],
      [7, 7],
      [3, 7],
      [3, 3],
    ],
  ]);
  const holedDiff = difference(featureCollection([sq, innerCut]));
  t.equal(
    holedDiff?.geometry.type,
    "Polygon",
    "DIF-A1: interior difference creates holed Polygon"
  );
  t.equal(
    holedDiff?.geometry.coordinates.length,
    2,
    "DIF-A1: interior difference produces outer ring + hole"
  );
  t.equal(
    difference(fc([sq, polyFeat([])]))?.geometry.type,
    "Polygon",
    "DIF-A1: Polygon minus empty Polygon([]) returns Polygon"
  );
  t.equal(
    difference(fc([polyFeat([]), sq2])),
    null,
    "DIF-A1: empty Polygon([]) minus Polygon returns null"
  );
  t.equal(
    difference(fc([mpFeat([]), sq2])),
    null,
    "DIF-A1: empty MultiPolygon([]) minus Polygon returns null"
  );

  t.end();
});

test("difference -- GeometryCollection & properties cloning (DIF-A2)", (t) => {
  type DiffInput = Parameters<typeof difference>[0];
  const asInput = (value: unknown): DiffInput => value as unknown as DiffInput;

  const sq1 = polygon(
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
    { fill: "#F00", id: 1 }
  );
  const sq2 = polygon([
    [
      [5, 5],
      [15, 5],
      [15, 15],
      [5, 15],
      [5, 5],
    ],
  ]);
  const sqSplit = polygon([
    [
      [4, -1],
      [6, -1],
      [6, 11],
      [4, 11],
      [4, -1],
    ],
  ]);

  const expected = difference(featureCollection([sq1, sq2]));

  // Bare GeometryCollection succeeds with empty properties
  const gcRes = difference(
    asInput({
      type: "GeometryCollection",
      geometries: [sq1.geometry, sq2.geometry],
    })
  );
  t.deepEqual(
    gcRes?.geometry,
    expected?.geometry,
    "DIF-A2: bare GeometryCollection returns expected geometry"
  );
  t.deepEqual(
    gcRes?.properties,
    {},
    "DIF-A2: bare GeometryCollection returns empty properties"
  );

  // Feature<GeometryCollection> succeeds and shallow-clones properties
  const gcProps = { tag: "gc-owner" };
  const featGcRes = difference(
    asInput({
      type: "Feature",
      properties: gcProps,
      geometry: {
        type: "GeometryCollection",
        geometries: [sq1.geometry, sq2.geometry],
      },
    })
  );
  t.deepEqual(
    featGcRes?.geometry,
    expected?.geometry,
    "DIF-A2: Feature<GeometryCollection> returns expected geometry"
  );
  t.deepEqual(featGcRes?.properties, { tag: "gc-owner" });
  t.notEqual(
    featGcRes?.properties,
    gcProps,
    "DIF-A2: Feature<GeometryCollection> shallow-clones properties"
  );

  // Leading empty GeometryCollection does not steal properties
  const emptyGcFeat = {
    type: "Feature",
    properties: { name: "WRONG" },
    geometry: { type: "GeometryCollection", geometries: [] },
  };
  const realProps = { name: "RIGHT" };
  const realPoly = polygon(sq1.geometry.coordinates, realProps);
  const afterEmptyGc = difference(
    asInput({
      type: "FeatureCollection",
      features: [emptyGcFeat, realPoly, sq2],
    })
  );
  t.deepEqual(
    afterEmptyGc?.properties,
    { name: "RIGHT" },
    "DIF-A2: leading empty GeometryCollection does not steal properties"
  );
  t.notEqual(
    afterEmptyGc?.properties,
    realProps,
    "DIF-A2: properties after empty GeometryCollection are cloned"
  );

  // Shallow-cloning prevents caller properties mutation (Polygon & MultiPolygon)
  const polyProps = { fill: "#F00" };
  const p1 = polygon(sq1.geometry.coordinates, polyProps);
  const polyOut = difference(featureCollection([p1, sq2]));
  t.notEqual(
    polyOut?.properties,
    polyProps,
    "DIF-A2: Polygon output does not alias caller properties"
  );
  if (polyOut && polyOut.properties) polyOut.properties.fill = "#0F0";
  t.equal(
    polyProps.fill,
    "#F00",
    "DIF-A2: mutating Polygon output properties leaves input untouched"
  );

  const mpProps = { fill: "#F00" };
  const p1mp = polygon(sq1.geometry.coordinates, mpProps);
  const mpOut = difference(featureCollection([p1mp, sqSplit]));
  t.equal(mpOut?.geometry.type, "MultiPolygon");
  t.notEqual(
    mpOut?.properties,
    mpProps,
    "DIF-A2: MultiPolygon output does not alias caller properties"
  );
  if (mpOut && mpOut.properties) mpOut.properties.fill = "#0F0";
  t.equal(
    mpProps.fill,
    "#F00",
    "DIF-A2: mutating MultiPolygon output properties leaves input untouched"
  );

  // Null properties yields {} and Object.create(null) properties copies cleanly
  const nullPropsFeat = {
    type: "Feature",
    properties: null,
    geometry: sq1.geometry,
  };
  t.deepEqual(
    difference(
      asInput({ type: "FeatureCollection", features: [nullPropsFeat, sq2] })
    )?.properties,
    {},
    "DIF-A2: null properties yields {}"
  );
  const nullProtoProps = Object.assign(
    Object.create(null) as Record<string, unknown>,
    { tag: "null-proto" }
  );
  const nullProtoOut = difference(
    asInput({
      type: "FeatureCollection",
      features: [
        { type: "Feature", properties: nullProtoProps, geometry: sq1.geometry },
        sq2,
      ],
    })
  );
  t.deepEqual(nullProtoOut?.properties, { tag: "null-proto" });
  t.notEqual(nullProtoOut?.properties, nullProtoProps);

  t.end();
});

test("difference -- large FeatureCollection chunked reduction (DIF-A4)", (t) => {
  type DiffInput = Parameters<typeof difference>[0];
  const asInput = (value: unknown): DiffInput => value as unknown as DiffInput;

  const subject = polygon(
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
    { tag: "big" }
  );
  const clipLeft = polygon([
    [
      [0, 0],
      [2, 0],
      [2, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const clipRight = polygon([
    [
      [8, 0],
      [10, 0],
      [10, 10],
      [8, 10],
      [8, 0],
    ],
  ]);
  const farDisjoint = polygon([
    [
      [100, 0],
      [101, 0],
      [101, 1],
      [100, 1],
      [100, 0],
    ],
  ]);

  // Boundary: 16,385 features (CHUNK_SIZE + 1), clippers in chunk 1 & chunk 2
  const boundaryFeats = new Array(16385).fill(farDisjoint);
  boundaryFeats[0] = subject;
  boundaryFeats[1] = clipLeft;
  boundaryFeats[16384] = clipRight;
  const boundaryRes = difference(
    asInput({ type: "FeatureCollection", features: boundaryFeats })
  );
  t.equal(
    boundaryRes?.geometry.type,
    "Polygon",
    "DIF-A4: 16,385-feature FC clips across chunk boundary"
  );
  t.deepEqual(boundaryRes?.properties, { tag: "big" });
  const boundaryXs =
    boundaryRes?.geometry.type === "Polygon"
      ? boundaryRes.geometry.coordinates[0].map((p) => p[0])
      : [];
  t.equal(Math.min(...boundaryXs), 2, "DIF-A4: boundary minX = 2");
  t.equal(Math.max(...boundaryXs), 8, "DIF-A4: boundary maxX = 8");

  // 150,000 features: would throw RangeError: Maximum call stack size exceeded without chunking
  const hugeFeats = new Array(150000).fill(farDisjoint);
  hugeFeats[0] = subject;
  hugeFeats[1] = clipLeft;
  hugeFeats[149999] = clipRight;
  const hugeRes = difference(
    asInput({ type: "FeatureCollection", features: hugeFeats })
  );
  t.equal(
    hugeRes?.geometry.type,
    "Polygon",
    "DIF-A4: 150,000-feature FC succeeds without RangeError"
  );
  const hugeXs =
    hugeRes?.geometry.type === "Polygon"
      ? hugeRes.geometry.coordinates[0].map((p) => p[0])
      : [];
  t.equal(Math.min(...hugeXs), 2, "DIF-A4: 150k minX = 2");
  t.equal(Math.max(...hugeXs), 8, "DIF-A4: 150k maxX = 8");

  // Short-circuit when chunk 1 completely erases subject
  const fullCoverFeats = new Array(150000).fill(farDisjoint);
  fullCoverFeats[0] = subject;
  fullCoverFeats[1] = subject;
  t.equal(
    difference(
      asInput({ type: "FeatureCollection", features: fullCoverFeats })
    ),
    null,
    "DIF-A4: 150,000-feature FC short-circuits to null when fully clipped"
  );

  t.end();
});
