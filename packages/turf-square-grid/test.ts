import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { bboxPolygon as bboxPoly } from "@turf/bbox-polygon";
import { truncate } from "@turf/truncate";
import type { BBox, Feature, MultiPolygon, Polygon } from "geojson";
import { squareGrid } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

let fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    json: loadJsonFileSync(directories.in + filename),
  };
});

test("square-grid", (t) => {
  for (const { name, json } of fixtures) {
    const { bbox, cellSide, units, properties, mask } = json;
    const options = {
      mask,
      units,
      properties,
    };
    const result = truncate(squareGrid(bbox, cellSide, options));

    // Add styled GeoJSON to the result
    const poly = bboxPoly(bbox);
    poly.properties = {
      stroke: "#F00",
      "stroke-width": 6,
      "fill-opacity": 0,
    };
    result.features.push(poly);
    if (options.mask) {
      options.mask.properties = {
        stroke: "#00F",
        "stroke-width": 6,
        "fill-opacity": 0,
      };
      result.features.push(options.mask);
    }

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + name + ".geojson", result);
    t.deepEqual(
      result,
      loadJsonFileSync(directories.out + name + ".geojson"),
      name
    );
  }
  t.end();
});

test("square-grid -- properties deep cloning and ring closure non-aliasing", (t) => {
  const created = new Date("2026-01-01T00:00:00Z");
  const props = Object.freeze({
    foo: "bar",
    nested: Object.freeze({ x: 1 }),
    id: 42n,
    created,
    missing: NaN,
  });
  const grid = squareGrid([0, 0, 2, 2], 1, {
    units: "degrees",
    properties: props,
  });
  t.equal(grid.features.length, 4);
  t.notEqual(grid.features[0].properties, props, "does not alias caller");
  t.notEqual(
    grid.features[0].properties,
    grid.features[1].properties,
    "does not alias sibling cells"
  );
  const p0 = grid.features[0].properties as {
    foo: string;
    nested: { x: number };
    id: bigint;
    created: Date;
    missing: number;
  };
  p0.foo = "changed";
  p0.nested.x = 99;
  t.equal(props.foo, "bar");
  t.equal(grid.features[1].properties.foo, "bar");
  t.equal(grid.features[1].properties.nested.x, 1);
  t.equal(p0.id, 42n, "preserves BigInt");
  t.ok(p0.created instanceof Date, "preserves Date");
  t.ok(Number.isNaN(p0.missing), "preserves NaN");

  const ring = grid.features[0].geometry.coordinates[0];
  t.notEqual(ring[0], ring[4], "opening and closing positions not aliased");
  ring[0][0] = 999;
  t.notEqual(ring[4][0], 999);
  t.end();
});

test("square-grid -- 6D RFC 7946 bbox support", (t) => {
  const g6 = squareGrid([0, 0, -100, 5, 5, 200], 1, { units: "degrees" });
  const g4 = squareGrid([0, 0, 5, 5], 1, { units: "degrees" });
  t.deepEqual(g6, g4, "6D bbox matches 4D bbox");
  t.equal(g6.features.length, 25);
  t.throws(
    () => squareGrid([0, 0, NaN, 5, 5, 200], 1, { units: "degrees" }),
    /finite/
  );
  t.end();
});

test("square-grid -- input validation and MAX_CELLS guard", (t) => {
  type Opts = Parameters<typeof squareGrid>[2];
  const sparse = [0, 0, 2, 2];
  delete sparse[1];
  const invalidCases: Array<[string, () => unknown, RegExp]> = [
    [
      "tiny cellSide OOM guard",
      () => squareGrid([0, 0, 1, 1], 1e-9, { units: "degrees" }),
      /maximum allowed cells/,
    ],
    ["cellSide = 0", () => squareGrid([0, 0, 1, 1], 0), /cellSide/],
    ["cellSide = -0", () => squareGrid([0, 0, 1, 1], -0), /cellSide/],
    ["cellSide < 0", () => squareGrid([0, 0, 1, 1], -0.5), /cellSide/],
    [
      "subnormal cellSide meters",
      () => squareGrid([0, 0, 1, 1], Number.MIN_VALUE, { units: "meters" }),
      /cellSide/,
    ],
    ["cellSide = NaN", () => squareGrid([0, 0, 1, 1], NaN), /cellSide/],
    [
      "cellSide = Infinity",
      () => squareGrid([0, 0, 1, 1], Infinity),
      /cellSide/,
    ],
    [
      "string cellSide",
      () =>
        squareGrid([0, 0, 1, 1], "0.5" as unknown as number, {
          units: "degrees",
        }),
      /cellSide/,
    ],
    [
      "invalid units",
      () => squareGrid([0, 0, 1, 1], 1, { units: "furlongs" as never }),
      /units is invalid/,
    ],
    [
      "prototype key units",
      () => squareGrid([0, 0, 1, 1], 1, { units: "toString" as never }),
      /units is invalid/,
    ],
    [
      "3-element bbox",
      () => squareGrid([0, 0, 2] as unknown as BBox, 1, { units: "degrees" }),
      /4 or 6/,
    ],
    ["null bbox", () => squareGrid(null as unknown as BBox, 1), /4 or 6/],
    [
      "sparse bbox",
      () => squareGrid(sparse as unknown as BBox, 1, { units: "degrees" }),
      /finite/,
    ],
    [
      "NaN bbox",
      () => squareGrid([0, NaN, 2, 2], 1, { units: "degrees" }),
      /finite/,
    ],
    [
      "-Infinity bbox",
      () => squareGrid([-Infinity, 0, 2, 2], 1, { units: "degrees" }),
      /finite/,
    ],
    [
      "overflow bbox span",
      () => squareGrid([-1e308, 0, 1e308, 1], 1, { units: "degrees" }),
      /span/,
    ],
    [
      "inverted latitude south > north",
      () => squareGrid([0, 5, 5, 0], 1, { units: "degrees" }),
      /south/,
    ],
    [
      "null options",
      () => squareGrid([0, 0, 2, 2], 1, null as unknown as Opts),
      /options must be an object/,
    ],
    [
      "array options",
      () => squareGrid([0, 0, 2, 2], 1, [] as unknown as Opts),
      /options must be an object/,
    ],
    [
      "non-object properties",
      () =>
        squareGrid([0, 0, 2, 2], 1, {
          properties: 123 as unknown as Record<string, unknown>,
        }),
      /options\.properties must be an object/,
    ],
  ];
  for (const [label, fn, re] of invalidCases) {
    t.throws(fn, re, label);
  }
  t.equal(
    squareGrid([0, 0, 0, 2], 1, { units: "degrees" }).features.length,
    0,
    "zero-width bbox returns empty"
  );
  t.equal(
    squareGrid([0, 0, 2, 0], 1, { units: "degrees" }).features.length,
    0,
    "zero-height bbox returns empty"
  );
  t.end();
});

test("square-grid -- positive-area mask overlap, holes, MultiPolygon, antimeridian", (t) => {
  const exactTouch: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [2, 2],
          [4, 2],
          [4, 4],
          [2, 4],
          [2, 2],
        ],
      ],
    },
  };
  t.equal(
    squareGrid([0, 0, 10, 10], 1, { units: "degrees", mask: exactTouch })
      .features.length,
    4,
    "excludes 0-area edge and corner touches"
  );

  const holed: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [1, 1],
        [9, 1],
        [9, 9],
        [1, 9],
        [1, 1],
      ],
      [
        [3, 3],
        [3, 7],
        [7, 7],
        [7, 3],
        [3, 3],
      ],
    ],
  };
  t.equal(
    squareGrid([0, 0, 10, 10], 1, { units: "degrees", mask: holed }).features
      .length,
    48,
    "bare holed Polygon excludes hole and rim-touching interior cells"
  );

  // Reversed winding (CW outer + CCW hole)
  const reversedHoled: Polygon = {
    type: "Polygon",
    coordinates: [
      [...holed.coordinates[0]].reverse(),
      [...holed.coordinates[1]].reverse(),
    ],
  };
  t.equal(
    squareGrid([0, 0, 10, 10], 1, { units: "degrees", mask: reversedHoled })
      .features.length,
    48,
    "reversed winding holed mask matches"
  );

  // MultiPolygon with hole + island inside hole
  const mpIsland: MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      holed.coordinates,
      [
        [
          [4, 4],
          [6, 4],
          [6, 6],
          [4, 6],
          [4, 4],
        ],
      ],
    ],
  };
  t.equal(
    squareGrid([0, 0, 10, 10], 1, { units: "degrees", mask: mpIsland }).features
      .length,
    52,
    "MultiPolygon includes island inside hole (48 + 4 = 52)"
  );

  // Degenerate zero-area spike
  const spike: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [2, 2],
        [8, 2],
        [5, 2],
        [2, 2],
      ],
    ],
  };
  t.equal(
    squareGrid([0, 0, 10, 10], 1, { units: "degrees", mask: spike }).features
      .length,
    0,
    "zero-area spike returns 0 cells"
  );

  // Drift tolerance on decimal grid steps
  const decMask: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0.3, 0.3],
        [0.7, 0.3],
        [0.7, 0.7],
        [0.3, 0.7],
        [0.3, 0.3],
      ],
    ],
  };
  t.equal(
    squareGrid([0, 0, 1, 1], 0.1, { units: "degrees", mask: decMask }).features
      .length,
    16,
    "0.1 deg grid over [0.3, 0.7]^2 has no FP-drift sliver leaks"
  );

  // RFC 7946 antimeridian-split MultiPolygon mask over unwrapped bboxes
  const amMask: MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [176, -4],
          [180, -4],
          [180, 4],
          [176, 4],
          [176, -4],
        ],
      ],
      [
        [
          [-180, -4],
          [-176, -4],
          [-176, 4],
          [-180, 4],
          [-180, -4],
        ],
      ],
    ],
  };
  t.equal(
    squareGrid([175, -5, 185, 5], 1, { units: "degrees", mask: amMask })
      .features.length,
    64,
    "antimeridian-split mask aligned over [175, 185]"
  );
  t.equal(
    squareGrid([-185, -5, -175, 5], 1, { units: "degrees", mask: amMask })
      .features.length,
    64,
    "antimeridian-split mask aligned over [-185, -175]"
  );

  // Feature(null) and empty geometries
  const nullFeat: Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  t.equal(
    squareGrid([0, 0, 5, 5], 1, { units: "degrees", mask: nullFeat }).features
      .length,
    0,
    "Feature(null) mask returns empty"
  );
  t.equal(
    squareGrid([0, 0, 5, 5], 1, {
      units: "degrees",
      mask: { type: "Polygon", coordinates: [] },
    }).features.length,
    0,
    "empty Polygon mask returns empty"
  );
  t.end();
});

test("square-grid -- mask validation and safe-integer alignment guard", (t) => {
  type MaskArg = NonNullable<Parameters<typeof squareGrid>[2]>["mask"];
  const badMasks: Array<[string, unknown, RegExp]> = [
    ["Point mask", { type: "Point", coordinates: [5, 5] }, /options\.mask/],
    [
      "LineString mask",
      {
        type: "LineString",
        coordinates: [
          [0, 5],
          [10, 5],
        ],
      },
      /options\.mask/,
    ],
    [
      "GeometryCollection mask",
      { type: "GeometryCollection", geometries: [] },
      /options\.mask/,
    ],
    [
      "FeatureCollection mask",
      { type: "FeatureCollection", features: [] },
      /options\.mask/,
    ],
    ["null mask", null, /options\.mask/],
    ["number mask", 123, /options\.mask/],
    [
      "unclosed ring",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [2, 0],
            [2, 2],
            [0, 2],
          ],
        ],
      },
      /closed/,
    ],
    [
      "too-short ring",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [2, 0],
            [0, 0],
          ],
        ],
      },
      /options\.mask/,
    ],
    [
      "NaN coordinate",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [NaN, 0],
            [2, 2],
            [0, 0],
          ],
        ],
      },
      /finite/,
    ],
    [
      "infinite coord span",
      {
        type: "Polygon",
        coordinates: [
          [
            [0, -1e308],
            [1, -1e308],
            [1, 1e308],
            [0, -1e308],
          ],
        ],
      },
      /finite/,
    ],
  ];
  for (const [label, mask, re] of badMasks) {
    t.throws(
      () =>
        squareGrid([0, 0, 10, 10], 1, {
          units: "degrees",
          mask: mask as MaskArg,
        }),
      re,
      label
    );
  }
  t.throws(
    () =>
      squareGrid([0, 0, 0.001, 0.001], 500, {
        units: "degrees",
        mask: "NOT_A_GEOJSON" as unknown as MaskArg,
      }),
    /options\.mask/,
    "invalid mask rejected even when 0 cells fit"
  );
  t.throws(
    () =>
      squareGrid([-1e20, 0, 1e20, 1], 1e20, {
        units: "degrees",
        mask: {
          type: "Polygon",
          coordinates: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 1],
              [0, 0],
            ],
          ],
        },
      }),
    /mask alignment/,
    "rejects extreme longitude span outside safe integer shift range"
  );
  t.end();
});

test("square-grid -- exact decimal subdivisions, full-360, and A2 downstream hold", (t) => {
  const g3 = squareGrid([0, 0, 0.3, 0.3], 0.1, { units: "degrees" });
  t.equal(g3.features.length, 9, "[0,0,0.3,0.3] @ 0.1 deg -> 3x3");
  t.deepEqual(
    g3.features[0].geometry.coordinates[0][0],
    [0, 0],
    "no negative overshoot on exact subdivision"
  );
  t.equal(
    squareGrid([0, 0, 0.6, 0.6], 0.1, { units: "degrees" }).features.length,
    36,
    "[0,0,0.6,0.6] @ 0.1 deg -> 6x6"
  );
  t.equal(
    squareGrid([0, 0, 0.7, 0.7], 0.1, { units: "degrees" }).features.length,
    49,
    "[0,0,0.7,0.7] @ 0.1 deg -> 7x7"
  );
  t.equal(
    squareGrid([0, 0, 0.299999, 0.299999], 0.1, { units: "degrees" }).features
      .length,
    4,
    "genuinely smaller bbox not over-counted"
  );
  t.equal(
    squareGrid([-180, -10, 180, 10], 500, { units: "kilometers" }).features
      .length,
    320,
    "full 360-deg bbox generates 320 squares"
  );
  // A2 downstream hold: turf-interpolate data-1km-bbox & data-500m-bbox pass west > east
  t.equal(
    squareGrid(
      [
        9.416249084472655, 45.3391764115696, 9.031605529785155,
        45.63689620055365,
      ],
      1
    ).features.length,
    1386,
    "preserves inverted longitude bbox for downstream turf-interpolate snapshots"
  );
  // convertLength overflow to +Infinity returns empty FC (and still validates mask)
  t.equal(
    squareGrid([0, 0, 1, 1], 1e308, { units: "radians" }).features.length,
    0,
    "huge cellSide overflowing convertLength returns empty FC"
  );
  t.throws(
    () =>
      squareGrid([0, 0, 1, 1], 1e308, {
        units: "radians",
        mask: { type: "Point", coordinates: [0, 0] } as unknown as Polygon,
      }),
    /options\.mask/,
    "mask still validated when converted cellSide overflows to Infinity"
  );
  t.end();
});

test("square-grid -- emitted float64 cell bounds for exact holes and disjoint partitions", (t) => {
  // Sydney 1000m grid: every single-cell exact hole must exclude its cell (24, not 25)
  const sydBbox: BBox = [151.2, -33.9, 151.25, -33.85];
  const sydBase = squareGrid(sydBbox, 1000, { units: "meters" });
  t.equal(sydBase.features.length, 25, "Sydney 1000m baseline is 5x5 = 25");
  const sydOuter = [
    [151.0, -34.1],
    [151.5, -34.1],
    [151.5, -33.6],
    [151.0, -33.6],
    [151.0, -34.1],
  ];
  let sydLeaks = 0;
  for (const cell of sydBase.features) {
    const hole = cell.geometry.coordinates[0];
    const masked = squareGrid(sydBbox, 1000, {
      units: "meters",
      mask: { type: "Polygon", coordinates: [sydOuter, hole] },
    });
    if (masked.features.length !== 24) sydLeaks++;
  }
  t.equal(sydLeaks, 0, "Sydney 1000m exact single-cell holes: 0/25 leaks");

  // SF 100m disjoint 2-region partition: 2x2 regA + L-shaped regB = 4 + 21 = 25, zero overlap
  const sfBbox: BBox = [-122.4, 37.7, -122.395, 37.705];
  const sfBase = squareGrid(sfBbox, 100, { units: "meters" });
  t.equal(sfBase.features.length, 25, "SF 100m baseline is 5x5 = 25");
  const x0 = sfBase.features[0].geometry.coordinates[0][0][0];
  const x2 = sfBase.features[5].geometry.coordinates[0][2][0];
  const x5 = sfBase.features[20].geometry.coordinates[0][2][0];
  const y0 = sfBase.features[0].geometry.coordinates[0][0][1];
  const y2 = sfBase.features[1].geometry.coordinates[0][1][1];
  const y5 = sfBase.features[4].geometry.coordinates[0][1][1];
  const regA: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [x0, y0],
        [x2, y0],
        [x2, y2],
        [x0, y2],
        [x0, y0],
      ],
    ],
  };
  const regB: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [x2, y0],
        [x5, y0],
        [x5, y5],
        [x0, y5],
        [x0, y2],
        [x2, y2],
        [x2, y0],
      ],
    ],
  };
  const gA = squareGrid(sfBbox, 100, { units: "meters", mask: regA });
  const gB = squareGrid(sfBbox, 100, { units: "meters", mask: regB });
  const key = (f: Feature<Polygon>) =>
    JSON.stringify(f.geometry.coordinates[0]);
  const keysA = new Set(gA.features.map(key));
  const keysB = new Set(gB.features.map(key));
  const overlap = [...keysA].filter((k) => keysB.has(k)).length;
  t.equal(gA.features.length, 4, "SF 100m regA (2x2) has 4 cells");
  t.equal(gB.features.length, 21, "SF 100m regB (L-complement) has 21 cells");
  t.equal(overlap, 0, "SF 100m disjoint partition has 0 double-emitted cells");

  // Multi-city exact-hole sweep across 1000m..1m -> 0 leaks
  const cities: Array<[string, number, number]> = [
    ["Sydney", 151.2, -33.9],
    ["Tokyo", 139.7, 35.7],
    ["Anchorage", -149.9, 61.2],
    ["Fiji", 178.4, -18.1],
    ["SF", -122.4, 37.7],
    ["NYC", -74.0, 40.7],
    ["London", -0.12, 51.5],
  ];
  const scalesMeters = [1000, 500, 100, 10, 1];
  let totalChecked = 0;
  let totalLeaks = 0;
  for (const [, lon, lat] of cities) {
    for (const m of scalesMeters) {
      const span = (m / 111000) * 3.5;
      const box: BBox = [lon, lat, lon + span, lat + span];
      const base = squareGrid(box, m, { units: "meters" });
      const pad = span * 2;
      const outer = [
        [lon - pad, lat - pad],
        [lon + pad, lat - pad],
        [lon + pad, lat + pad],
        [lon - pad, lat + pad],
        [lon - pad, lat - pad],
      ];
      for (const cell of base.features) {
        totalChecked++;
        const out = squareGrid(box, m, {
          units: "meters",
          mask: {
            type: "Polygon",
            coordinates: [outer, cell.geometry.coordinates[0]],
          },
        });
        if (out.features.length !== base.features.length - 1) totalLeaks++;
      }
    }
  }
  t.ok(totalChecked > 200, `checked ${totalChecked} city-scale exact holes`);
  t.equal(totalLeaks, 0, "multi-city exact-hole sweep (1000m..1m): 0 leaks");

  // Precision-exhausted zero-width cell guard (no 0/0 = NaN leak)
  const hugeMask: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [1e15 - 1, -1],
        [1e15 + 2, -1],
        [1e15 + 2, 2],
        [1e15 - 1, 2],
        [1e15 - 1, -1],
      ],
    ],
  };
  t.equal(
    squareGrid([1e15, 0, 1e15 + 1, 1], 0.01, {
      units: "degrees",
      mask: hugeMask,
    }).features.length,
    0,
    "precision-exhausted zero-width cells return empty without NaN"
  );
  t.end();
});

test("square-grid -- multiplicative steps eliminate mask drift leaks (SQR-148-1)", (t) => {
  const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => ({
    type: "Polygon",
    coordinates: [
      [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
        [x0, y0],
      ],
    ],
  });
  const holed = (
    ox0: number,
    oy0: number,
    ox1: number,
    oy1: number,
    hx0: number,
    hy0: number,
    hx1: number,
    hy1: number
  ): Polygon => ({
    type: "Polygon",
    coordinates: [
      rect(ox0, oy0, ox1, oy1).coordinates[0],
      [
        [hx0, hy0],
        [hx0, hy1],
        [hx1, hy1],
        [hx1, hy0],
        [hx0, hy0],
      ],
    ],
  });
  const cases: Array<[string, BBox, number, Polygon, number]> = [
    [
      "SF 10x10 @ 0.01 deg",
      [-122.1, 37.0, -122.0, 37.1],
      0.01,
      rect(-122.07, 37.03, -122.03, 37.07),
      16,
    ],
    [
      "Sydney 10x10 @ 0.01 deg",
      [151.0, -34.0, 151.1, -33.9],
      0.01,
      rect(151.03, -33.97, 151.07, -33.93),
      16,
    ],
    [
      "Fiji 10x10 @ 0.001 deg",
      [178.0, -18.0, 178.01, -17.99],
      0.001,
      rect(178.003, -17.997, 178.007, -17.993),
      16,
    ],
    [
      "Fiji offset 10x10 @ 0.0001 deg",
      [178.4, -18.1, 178.401, -18.099],
      0.0001,
      rect(178.4003, -18.0997, 178.4007, -18.0993),
      16,
    ],
    [
      "Sydney 100x100 holed @ 0.01 deg",
      [151, -34, 152, -33],
      0.01,
      holed(151.1, -33.9, 151.9, -33.1, 151.3, -33.7, 151.7, -33.3),
      4800,
    ],
    [
      "SF offset 100x100 holed @ 0.001 deg",
      [-122.4, 37.7, -122.3, 37.8],
      0.001,
      holed(-122.39, 37.71, -122.31, 37.79, -122.37, 37.73, -122.33, 37.77),
      4800,
    ],
    [
      "US [-125,25,-65,50] @ 0.1 deg",
      [-125, 25, -65, 50],
      0.1,
      rect(-100, 30, -90, 40),
      10000,
    ],
    [
      "Japan [130,30,145,45] @ 0.05 deg",
      [130, 30, 145, 45],
      0.05,
      rect(135, 35, 140, 40),
      10000,
    ],
    [
      "Origin [0,0,5,5] @ 0.01 deg",
      [0, 0, 5, 5],
      0.01,
      rect(1, 1, 4, 4),
      90000,
    ],
  ];
  for (const [label, box, side, mask, expected] of cases) {
    t.equal(
      squareGrid(box, side, { units: "degrees", mask }).features.length,
      expected,
      label
    );
  }
  // Adjacent cells share bit-exact vertical and horizontal edges
  const adj = squareGrid([151.0, -34.0, 151.02, -33.98], 0.001, {
    units: "degrees",
  });
  let edgeMismatches = 0;
  for (let c = 0; c < 20; c++) {
    for (let r = 0; r < 20; r++) {
      const ring = adj.features[c * 20 + r].geometry.coordinates[0];
      if (
        c + 1 < 20 &&
        ring[2][0] !==
          adj.features[(c + 1) * 20 + r].geometry.coordinates[0][0][0]
      )
        edgeMismatches++;
      if (
        r + 1 < 20 &&
        ring[1][1] !==
          adj.features[c * 20 + r + 1].geometry.coordinates[0][0][1]
      )
        edgeMismatches++;
    }
  }
  t.equal(edgeMismatches, 0, "adjacent cells share bit-exact coordinates");
  t.end();
});

test("square-grid -- magnitude-scaled step tolerance and extreme bounds (SQR-148-2)", (t) => {
  t.equal(
    squareGrid([151, 0, 151.003, 0.003], 0.001, { units: "degrees" }).features
      .length,
    9,
    "[151,0,151.003,0.003] @ 0.001 deg -> 3x3"
  );
  const invExact = squareGrid([151.003, 0, 151, 0.003], 0.001, {
    units: "degrees",
  });
  t.equal(invExact.features.length, 9, "inverted lon exact 3x3 -> 9");
  t.equal(
    invExact.features[0].geometry.coordinates[0][0][0],
    151,
    "inverted lon exact 3x3 starts at east without overshoot"
  );

  let under = 0;
  let over = 0;
  for (const [s, dec] of [
    [0.001, 3],
    [0.0001, 4],
    [0.00001, 5],
  ] as const) {
    for (let off = 0; off < 10; off++) {
      const west = Number((151 + off * s * 7).toFixed(dec));
      for (let n = 1; n <= 25; n++) {
        const east = Number((west + n * s).toFixed(dec));
        const north = Number((n * s).toFixed(dec));
        const got = squareGrid([west, 0, east, north], s, {
          units: "degrees",
        }).features.length;
        if (got < n * n) under++;
        if (got > n * n) over++;
      }
    }
  }
  t.equal(under, 0, "0/750 under-counts near lon=151 at 1e-3..1e-5 deg");
  t.equal(over, 0, "0/750 over-counts near lon=151 at 1e-3..1e-5 deg");

  t.equal(
    squareGrid([151, 0, 151.002999, 0.003], 0.001, { units: "degrees" })
      .features.length,
    6,
    "genuinely smaller bbox at lon=151 not over-counted (0.001 deg)"
  );
  t.equal(
    squareGrid([151, 0, 151.0002999, 0.0003], 0.0001, { units: "degrees" })
      .features.length,
    6,
    "genuinely smaller bbox at lon=151 not over-counted (0.0001 deg)"
  );
  t.equal(
    squareGrid([1e15, 0, 1e15 + 1, 1], 0.01, { units: "degrees" }).features
      .length,
    10000,
    "1e15 bbox step tolerance capped (100x100, not 188x100)"
  );
  t.equal(
    squareGrid([1e15, 0, 1e15 + 0.25, 1], 1, { units: "degrees" }).features
      .length,
    0,
    "1e15 sub-cell bbox stays 0 cols"
  );
  t.equal(
    squareGrid([1e16, 0, 1e16 + 2, 1], 1, { units: "degrees" }).features.length,
    2,
    "1e16 bbox step tolerance capped (2x1, not 10x1)"
  );
  t.equal(
    squareGrid([0, 0, 1.797693134862315e308, 1], 1.797693134862315e308, {
      units: "degrees",
    }).features.length,
    0,
    "near-MAX_VALUE bbox does not overflow cols to Infinity"
  );
  t.end();
});
