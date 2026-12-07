import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { bboxPolygon as bboxPoly } from "@turf/bbox-polygon";
import { truncate } from "@turf/truncate";
import type { BBox, Feature, MultiPolygon, Polygon } from "geojson";
import { rectangleGrid } from "./index.js";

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

test("rectangle-grid", (t) => {
  for (const { name, json } of fixtures) {
    const { bbox, cellWidth, cellHeight, units, properties, mask } = json;
    const options = {
      mask,
      units,
      properties,
    };
    const result = truncate(
      rectangleGrid(bbox, cellWidth, cellHeight, options)
    );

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

test("rectangle-grid -- properties deep cloning and ring closure non-aliasing", (t) => {
  const created = new Date("2026-01-01T00:00:00Z");
  const props = Object.freeze({
    foo: "bar",
    nested: Object.freeze({ x: 1 }),
    id: 42n,
    created,
    missing: NaN,
  });
  const grid = rectangleGrid([0, 0, 4, 2], 2, 1, {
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

test("rectangle-grid -- antimeridian and 6D RFC 7946 bbox support", (t) => {
  const amSq = rectangleGrid([175, -20, -175, -15], 100, 100, {
    units: "kilometers",
  });
  const amSqRef = rectangleGrid([175, -20, 185, -15], 100, 100, {
    units: "kilometers",
  });
  t.equal(amSq.features.length, 55, "AM 100x100km yields 55 cells in Fiji");
  t.deepEqual(amSq, amSqRef, "AM 100x100km matches unwrapped bbox");

  const amRect = rectangleGrid([175, -20, -175, -15], 200, 100, {
    units: "kilometers",
  });
  const amRectRef = rectangleGrid([175, -20, 185, -15], 200, 100, {
    units: "kilometers",
  });
  t.equal(amRect.features.length, 25, "AM 200x100km yields 25 cells");
  t.deepEqual(amRect, amRectRef, "AM 200x100km matches unwrapped bbox");

  t.equal(
    rectangleGrid([180, 0, -180, 10], 1, 1, { units: "degrees" }).features
      .length,
    0,
    "[180, 0, -180, 10] unwraps to zero-width empty FC"
  );
  t.throws(
    () => rectangleGrid([500, 0, 100, 10], 1, 1, { units: "degrees" }),
    /west/,
    "rejects west - east > 360"
  );

  const g6 = rectangleGrid([0, 0, -100, 6, 4, 200], 2, 1, { units: "degrees" });
  const g4 = rectangleGrid([0, 0, 6, 4], 2, 1, { units: "degrees" });
  t.deepEqual(g6, g4, "6D bbox matches 4D bbox");
  t.equal(g6.features.length, 12);

  const g6Am = rectangleGrid([175, -20, 0, -175, -15, 100], 200, 100, {
    units: "kilometers",
  });
  t.deepEqual(g6Am, amRectRef, "6D antimeridian bbox unwraps cleanly");

  t.throws(
    () => rectangleGrid([0, 0, NaN, 6, 4, 200], 2, 1, { units: "degrees" }),
    /finite/
  );
  t.end();
});

test("rectangle-grid -- input validation, MAX_CELLS, and convertLength overflow", (t) => {
  type Opts = Parameters<typeof rectangleGrid>[3];
  const sparse = [0, 0, 2, 2];
  delete sparse[1];
  const invalidCases: Array<[string, () => unknown, RegExp]> = [
    [
      "tiny cellWidth/cellHeight OOM guard",
      () => rectangleGrid([0, 0, 1, 1], 1e-9, 1e-9, { units: "degrees" }),
      /maximum allowed cells/,
    ],
    [
      "rectangular MAX_CELLS guard",
      () => rectangleGrid([0, 0, 1, 1], 1e-7, 1, { units: "degrees" }),
      /maximum allowed cells/,
    ],
    ["cellWidth = 0", () => rectangleGrid([0, 0, 1, 1], 0, 1), /cellWidth/],
    ["cellWidth = -0", () => rectangleGrid([0, 0, 1, 1], -0, 1), /cellWidth/],
    ["cellWidth < 0", () => rectangleGrid([0, 0, 1, 1], -0.5, 1), /cellWidth/],
    [
      "subnormal cellWidth meters",
      () =>
        rectangleGrid([0, 0, 1, 1], Number.MIN_VALUE, 1, { units: "meters" }),
      /cellWidth/,
    ],
    ["cellWidth = NaN", () => rectangleGrid([0, 0, 1, 1], NaN, 1), /cellWidth/],
    [
      "cellWidth = Infinity",
      () => rectangleGrid([0, 0, 1, 1], Infinity, 1),
      /cellWidth/,
    ],
    [
      "string cellWidth",
      () =>
        rectangleGrid([0, 0, 1, 1], "0.5" as unknown as number, 1, {
          units: "degrees",
        }),
      /cellWidth/,
    ],
    ["cellHeight = 0", () => rectangleGrid([0, 0, 1, 1], 1, 0), /cellHeight/],
    ["cellHeight = -0", () => rectangleGrid([0, 0, 1, 1], 1, -0), /cellHeight/],
    [
      "cellHeight < 0",
      () => rectangleGrid([0, 0, 1, 1], 1, -0.5),
      /cellHeight/,
    ],
    [
      "subnormal cellHeight meters",
      () =>
        rectangleGrid([0, 0, 1, 1], 1, Number.MIN_VALUE, { units: "meters" }),
      /cellHeight/,
    ],
    [
      "cellHeight = NaN",
      () => rectangleGrid([0, 0, 1, 1], 1, NaN),
      /cellHeight/,
    ],
    [
      "cellHeight = Infinity",
      () => rectangleGrid([0, 0, 1, 1], 1, Infinity),
      /cellHeight/,
    ],
    [
      "string cellHeight",
      () =>
        rectangleGrid([0, 0, 1, 1], 1, "0.5" as unknown as number, {
          units: "degrees",
        }),
      /cellHeight/,
    ],
    [
      "invalid units",
      () => rectangleGrid([0, 0, 1, 1], 1, 1, { units: "furlongs" as never }),
      /units is invalid/,
    ],
    [
      "prototype key units",
      () => rectangleGrid([0, 0, 1, 1], 1, 1, { units: "toString" as never }),
      /units is invalid/,
    ],
    [
      "3-element bbox",
      () =>
        rectangleGrid([0, 0, 2] as unknown as BBox, 1, 1, {
          units: "degrees",
        }),
      /4 or 6/,
    ],
    ["null bbox", () => rectangleGrid(null as unknown as BBox, 1, 1), /4 or 6/],
    [
      "sparse bbox",
      () =>
        rectangleGrid(sparse as unknown as BBox, 1, 1, { units: "degrees" }),
      /finite/,
    ],
    [
      "NaN bbox",
      () => rectangleGrid([0, NaN, 2, 2], 1, 1, { units: "degrees" }),
      /finite/,
    ],
    [
      "-Infinity bbox",
      () => rectangleGrid([-Infinity, 0, 2, 2], 1, 1, { units: "degrees" }),
      /finite/,
    ],
    [
      "overflow width span",
      () => rectangleGrid([-1e308, 0, 1e308, 1], 1, 1, { units: "degrees" }),
      /span/,
    ],
    [
      "overflow height span",
      () => rectangleGrid([0, -1e308, 1, 1e308], 1, 1, { units: "degrees" }),
      /span/,
    ],
    [
      "null options",
      () => rectangleGrid([0, 0, 2, 2], 1, 1, null as unknown as Opts),
      /options must be an object/,
    ],
    [
      "array options",
      () => rectangleGrid([0, 0, 2, 2], 1, 1, [] as unknown as Opts),
      /options must be an object/,
    ],
    [
      "non-object properties",
      () =>
        rectangleGrid([0, 0, 2, 2], 1, 1, {
          properties: 123 as unknown as Record<string, unknown>,
        }),
      /options\.properties must be an object/,
    ],
  ];
  for (const [label, fn, re] of invalidCases) {
    t.throws(fn, re, label);
  }
  t.equal(
    rectangleGrid([0, 0, 0, 2], 1, 1, { units: "degrees" }).features.length,
    0,
    "zero-width bbox returns empty"
  );
  t.equal(
    rectangleGrid([0, 0, 2, 0], 1, 1, { units: "degrees" }).features.length,
    0,
    "zero-height bbox returns empty"
  );
  t.equal(
    rectangleGrid([0, 0, 1, 1], 1e308, 1, { units: "radians" }).features.length,
    0,
    "huge cellWidth overflowing convertLength returns empty FC"
  );
  t.equal(
    rectangleGrid([0, 0, 1, 1], 1, 1e308, { units: "radians" }).features.length,
    0,
    "huge cellHeight overflowing convertLength returns empty FC"
  );
  t.throws(
    () =>
      rectangleGrid([0, 0, 1, 1], 1e308, 1, {
        units: "radians",
        mask: { type: "Point", coordinates: [0, 0] } as unknown as Polygon,
      }),
    /options\.mask/,
    "mask validated even when convertLength overflows to Infinity"
  );
  t.end();
});

test("rectangle-grid -- positive-area mask overlap, holes, MultiPolygon, antimeridian", (t) => {
  const exactTouch: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: rect(2, 2, 4, 4),
  };
  t.equal(
    rectangleGrid([0, 0, 10, 10], 1, 1, { units: "degrees", mask: exactTouch })
      .features.length,
    4,
    "excludes 0-area edge and corner touches (1x1)"
  );
  t.equal(
    rectangleGrid([0, 0, 10, 10], 2, 1, {
      units: "degrees",
      mask: rect(2, 2, 6, 4),
    }).features.length,
    4,
    "excludes 0-area edge and corner touches (2x1)"
  );

  const holeSq = holed(1, 1, 9, 9, 3, 3, 7, 7);
  t.equal(
    rectangleGrid([0, 0, 10, 10], 1, 1, { units: "degrees", mask: holeSq })
      .features.length,
    48,
    "bare holed Polygon excludes hole and rim-touching interior cells"
  );
  t.equal(
    rectangleGrid([0, 0, 10, 10], 2, 1, {
      units: "degrees",
      mask: holed(0, 0, 10, 10, 2, 3, 8, 7),
    }).features.length,
    38,
    "rectangular 2x1 holed Polygon excludes hole rim cells"
  );

  const reversedHoled: Polygon = {
    type: "Polygon",
    coordinates: [
      [...holeSq.coordinates[0]].reverse(),
      [...holeSq.coordinates[1]].reverse(),
    ],
  };
  t.equal(
    rectangleGrid([0, 0, 10, 10], 1, 1, {
      units: "degrees",
      mask: reversedHoled,
    }).features.length,
    48,
    "reversed winding holed mask matches"
  );

  const mpIsland: MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [holeSq.coordinates, rect(4, 4, 6, 6).coordinates],
  };
  t.equal(
    rectangleGrid([0, 0, 10, 10], 1, 1, { units: "degrees", mask: mpIsland })
      .features.length,
    52,
    "MultiPolygon includes island inside hole (48 + 4 = 52)"
  );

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
    rectangleGrid([0, 0, 10, 10], 1, 1, { units: "degrees", mask: spike })
      .features.length,
    0,
    "zero-area spike returns 0 cells"
  );

  t.equal(
    rectangleGrid([0, 0, 1, 1], 0.1, 0.2, {
      units: "degrees",
      mask: rect(0.3, 0.2, 0.7, 0.8),
    }).features.length,
    12,
    "0.1x0.2 deg grid over [0.3,0.7]x[0.2,0.8] has no FP-drift sliver leaks"
  );

  const amMask: MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      rect(176, -4, 180, 4).coordinates,
      rect(-180, -4, -176, 4).coordinates,
    ],
  };
  t.equal(
    rectangleGrid([175, -5, -175, 5], 2, 1, { units: "degrees", mask: amMask })
      .features.length,
    40,
    "AM bbox + AM-split mask (2x1, 5x8)"
  );
  t.equal(
    rectangleGrid([174, -5, -174, 5], 2, 1, { units: "degrees", mask: amMask })
      .features.length,
    32,
    "AM bbox + AM-split mask exact edge touch excluded (2x1, 4x8)"
  );
  t.equal(
    rectangleGrid([175, -5, 185, 5], 2, 1, { units: "degrees", mask: amMask })
      .features.length,
    40,
    "unwrapped [175, 185] + AM-split mask"
  );
  t.equal(
    rectangleGrid([-185, -5, -175, 5], 2, 1, { units: "degrees", mask: amMask })
      .features.length,
    40,
    "unwrapped [-185, -175] + AM-split mask"
  );

  const nullFeat: Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  t.equal(
    rectangleGrid([0, 0, 5, 5], 1, 1, { units: "degrees", mask: nullFeat })
      .features.length,
    0,
    "Feature(null) mask returns empty"
  );
  t.equal(
    rectangleGrid([0, 0, 5, 5], 1, 1, {
      units: "degrees",
      mask: { type: "Polygon", coordinates: [] },
    }).features.length,
    0,
    "empty Polygon mask returns empty"
  );
  t.end();
});

test("rectangle-grid -- mask validation and safe-integer alignment guard", (t) => {
  type MaskArg = NonNullable<Parameters<typeof rectangleGrid>[3]>["mask"];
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
        rectangleGrid([0, 0, 10, 10], 1, 1, {
          units: "degrees",
          mask: mask as MaskArg,
        }),
      re,
      label
    );
  }
  t.throws(
    () =>
      rectangleGrid([0, 0, 0.001, 0.001], 500, 500, {
        units: "degrees",
        mask: "NOT_A_GEOJSON" as unknown as MaskArg,
      }),
    /options\.mask/,
    "invalid mask rejected even when 0 cells fit"
  );
  t.throws(
    () =>
      rectangleGrid([-1e20, 0, 1e20, 1], 1e20, 1, {
        units: "degrees",
        mask: rect(0, 0, 1, 1),
      }),
    /mask alignment/,
    "rejects extreme longitude span outside safe integer shift range"
  );
  t.end();
});

test("rectangle-grid -- exact decimals, inverted-lat A2 hold, and lon=151 fine grids", (t) => {
  const g3 = rectangleGrid([0, 0, 0.3, 0.6], 0.1, 0.2, { units: "degrees" });
  t.equal(g3.features.length, 9, "[0,0,0.3,0.6] @ 0.1x0.2 deg -> 3x3");
  t.deepEqual(
    g3.features[0].geometry.coordinates[0][0],
    [0, 0],
    "no negative overshoot on exact subdivision"
  );

  // A2 hold: south > north preserved (australia-mask compatibility) without overshoot
  const invLat = rectangleGrid([0, 0.3, 0.6, 0], 0.2, 0.1, {
    units: "degrees",
  });
  t.equal(
    invLat.features.length,
    9,
    "inverted-lat [0,0.3,0.6,0] @ 0.2x0.1 -> 9"
  );
  t.deepEqual(
    invLat.features[0].geometry.coordinates[0][0],
    [0, 0],
    "inverted-lat exact subdivision starts at [0, 0]"
  );

  t.equal(
    rectangleGrid([151, 0, 151.003, 0.006], 0.001, 0.002, { units: "degrees" })
      .features.length,
    9,
    "[151,0,151.003,0.006] @ 0.001x0.002 deg -> 3x3"
  );
  t.equal(
    rectangleGrid([151, 0, 151.002999, 0.006], 0.001, 0.002, {
      units: "degrees",
    }).features.length,
    6,
    "genuinely smaller bbox at lon=151 not over-counted"
  );

  let under = 0;
  let over = 0;
  for (const [w, h, dec] of [
    [0.002, 0.001, 3],
    [0.0001, 0.0005, 4],
    [0.0001, 0.00001, 5],
  ] as const) {
    for (let off = 0; off < 10; off++) {
      const west = Number((151 + off * w * 7).toFixed(dec));
      for (let n = 1; n <= 20; n++) {
        const east = Number((west + n * w).toFixed(dec));
        const north = Number((n * h).toFixed(dec));
        const got = rectangleGrid([west, 0, east, north], w, h, {
          units: "degrees",
        }).features.length;
        if (got < n * n) under++;
        if (got > n * n) over++;
      }
    }
  }
  t.equal(under, 0, "0/600 under-counts near lon=151 across 2:1, 1:5, 10:1");
  t.equal(over, 0, "0/600 over-counts near lon=151 across 2:1, 1:5, 10:1");

  t.equal(
    rectangleGrid([1e15, 0, 1e15 + 1, 1], 0.01, 0.02, { units: "degrees" })
      .features.length,
    5000,
    "1e15 bbox step tolerance capped (100x50)"
  );
  t.equal(
    rectangleGrid([1e15, 0, 1e15 + 1, 1], 0.01, 0.02, {
      units: "degrees",
      mask: rect(1e15 - 1, -1, 1e15 + 2, 2),
    }).features.length,
    0,
    "precision-exhausted zero-width cells return empty without NaN"
  );
  t.equal(
    rectangleGrid([0, 0, 1.797693134862315e308, 1], 1.797693134862315e308, 2, {
      units: "degrees",
    }).features.length,
    0,
    "near-MAX_VALUE bbox does not overflow cols to Infinity"
  );
  t.end();
});

test("rectangle-grid -- emitted float64 bounds: exact holes, disjoint partition, drift", (t) => {
  // Multi-city exact single-cell holes across 1000m..1m with rectangular cells
  const cities: Array<[string, number, number]> = [
    ["Sydney", 151.2, -33.9],
    ["Tokyo", 139.7, 35.7],
    ["SF", -122.4, 37.7],
    ["NYC", -74.0, 40.7],
    ["London", -0.12, 51.5],
  ];
  let totalChecked = 0;
  let totalLeaks = 0;
  for (const [, lon, lat] of cities) {
    for (const [m, rx, ry] of [
      [1000, 2, 1],
      [100, 1, 5],
      [10, 10, 1],
      [1, 2, 1],
    ] as const) {
      const w = m * rx;
      const h = m * ry;
      const spanX = (w / 111000) * 3.5;
      const spanY = (h / 111000) * 3.5;
      const box: BBox = [lon, lat, lon + spanX, lat + spanY];
      const base = rectangleGrid(box, w, h, { units: "meters" });
      const pad = Math.max(spanX, spanY) * 2;
      const outer = rect(lon - pad, lat - pad, lon + pad, lat + pad)
        .coordinates[0];
      for (const cell of base.features) {
        totalChecked++;
        const out = rectangleGrid(box, w, h, {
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
  t.ok(totalChecked >= 150, `checked ${totalChecked} city-scale exact holes`);
  t.equal(totalLeaks, 0, "multi-city exact-hole sweep (1000m..1m): 0 leaks");

  // SF 100m x 200m disjoint 2-region partition
  const sfBbox: BBox = [-122.4, 37.7, -122.395, 37.71];
  const sfBase = rectangleGrid(sfBbox, 100, 200, { units: "meters" });
  t.equal(sfBase.features.length, 25, "SF 100mx200m baseline is 5x5 = 25");
  const x0 = sfBase.features[0].geometry.coordinates[0][0][0];
  const x2 = sfBase.features[5].geometry.coordinates[0][2][0];
  const x5 = sfBase.features[20].geometry.coordinates[0][2][0];
  const y0 = sfBase.features[0].geometry.coordinates[0][0][1];
  const y2 = sfBase.features[1].geometry.coordinates[0][1][1];
  const y5 = sfBase.features[4].geometry.coordinates[0][1][1];
  const regA = rect(x0, y0, x2, y2);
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
  const gA = rectangleGrid(sfBbox, 100, 200, { units: "meters", mask: regA });
  const gB = rectangleGrid(sfBbox, 100, 200, { units: "meters", mask: regB });
  const key = (f: Feature<Polygon>) =>
    JSON.stringify(f.geometry.coordinates[0]);
  const keysA = new Set(gA.features.map(key));
  const overlap = gB.features.filter((f) => keysA.has(key(f))).length;
  t.equal(gA.features.length, 4, "SF regA (2x2) has 4 cells");
  t.equal(gB.features.length, 21, "SF regB (L-complement) has 21 cells");
  t.equal(overlap, 0, "SF disjoint partition has 0 double-emitted cells");

  // Sydney 100x100 holed grids (1:1 and 2:1): 0 ghost-cell drift
  t.equal(
    rectangleGrid([151, -34, 152, -33], 0.01, 0.01, {
      units: "degrees",
      mask: holed(151.1, -33.9, 151.9, -33.1, 151.3, -33.7, 151.7, -33.3),
    }).features.length,
    4800,
    "Sydney 100x100 1:1 holed grid has 0 ghost cells"
  );
  t.equal(
    rectangleGrid([151, -34, 153, -33], 0.02, 0.01, {
      units: "degrees",
      mask: holed(151.2, -33.9, 152.8, -33.1, 151.6, -33.7, 152.4, -33.3),
    }).features.length,
    4800,
    "Sydney 100x100 2:1 holed grid has 0 ghost cells"
  );

  // Adjacent cells share bit-exact vertical and horizontal edges
  const adj = rectangleGrid([151.0, -34.0, 151.04, -33.98], 0.002, 0.001, {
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
  t.equal(
    edgeMismatches,
    0,
    "adjacent rectangular cells share bit-exact edges"
  );
  t.end();
});
