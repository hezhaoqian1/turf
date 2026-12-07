import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { bboxPolygon as bboxPoly } from "@turf/bbox-polygon";
import { truncate } from "@turf/truncate";
import { BBox, Feature, MultiPolygon, Polygon } from "geojson";
import { triangleGrid } from "./index.js";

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

test("triangle-grid", (t) => {
  for (const { name, json } of fixtures) {
    const { bbox, cellSide } = json;
    const options = json;
    const result = truncate(triangleGrid(bbox, cellSide, options));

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

test("properties cloning and non-aliasing", (t) => {
  const props = Object.freeze({
    tag: "orig",
    nested: Object.freeze({ v: 1 }),
  });
  const grid = triangleGrid([0, 0, 2, 2], 1, {
    units: "degrees",
    properties: props,
  });
  t.notEqual(
    grid.features[0].properties,
    grid.features[1].properties,
    "adjacent triangles have distinct properties objects"
  );
  t.notEqual(
    grid.features[0].properties,
    props,
    "triangle properties do not alias caller object"
  );
  (grid.features[0].properties as { tag: string; nested: { v: number } }).tag =
    "changed";
  (
    grid.features[0].properties as { tag: string; nested: { v: number } }
  ).nested.v = 99;
  t.equal(grid.features[1].properties.tag, "orig");
  t.equal(grid.features[1].properties.nested.v, 1);

  const when = new Date("2025-01-02T03:04:05.000Z");
  const circ: { label: string; self?: unknown } = { label: "x" };
  circ.self = circ;
  const rich = triangleGrid([0, 0, 2, 2], 1, {
    units: "degrees",
    properties: { when, bad: NaN, undef: undefined, circ },
  });
  const p0 = rich.features[0].properties;
  const p1 = rich.features[1].properties;
  t.ok(p0.when instanceof Date && p0.when !== when && p0.when !== p1.when);
  t.equal(p0.when.getTime(), when.getTime());
  t.ok(Number.isNaN(p0.bad));
  t.ok(Object.prototype.hasOwnProperty.call(p0, "undef"));
  t.equal(p0.undef, undefined);
  t.equal(p0.circ.self, p0.circ);
  t.notEqual(p0.circ, circ);
  t.notEqual(p0.circ, p1.circ);
  t.end();
});

test("antimeridian bbox unwrapping (west > east)", (t) => {
  const fiji = triangleGrid([175, -20, -175, -15], 100, {
    units: "kilometers",
  });
  const fijiRef = triangleGrid([175, -20, 185, -15], 100, {
    units: "kilometers",
  });
  t.ok(fiji.features.length > 0, "Fiji antimeridian emits triangles");
  t.deepEqual(fiji, fijiRef, "Fiji antimeridian matches unwrapped bbox");

  const highLat = triangleGrid([170, 55, -170, 65], 200, {
    units: "kilometers",
  });
  const highLatRef = triangleGrid([170, 55, 190, 65], 200, {
    units: "kilometers",
  });
  t.deepEqual(highLat, highLatRef, "high-latitude antimeridian matches ref");

  t.equal(
    triangleGrid([180, -10, -180, 10], 100, { units: "kilometers" }).features
      .length,
    0,
    "[180, s, -180, n] has zero width"
  );
  t.end();
});

test("6D RFC 7946 bbox support", (t) => {
  const g4 = triangleGrid([0, 0, 5, 5], 1, { units: "degrees" });
  t.deepEqual(
    triangleGrid([0, 0, -100, 5, 5, 200], 1, { units: "degrees" }),
    g4,
    "6D bbox with negative minZ matches 4D bbox"
  );
  t.deepEqual(
    triangleGrid([0, 0, 10, 5, 5, 200], 1, { units: "degrees" }),
    g4,
    "6D bbox with positive minZ matches 4D bbox"
  );
  t.deepEqual(
    triangleGrid([175, -20, 0, -175, -15, 500], 100, { units: "kilometers" }),
    triangleGrid([175, -20, 185, -15], 100, { units: "kilometers" }),
    "6D antimeridian bbox unwraps cleanly"
  );
  t.throws(
    () => triangleGrid([0, 0, NaN, 5, 5, 200], 1, { units: "degrees" }),
    /finite numbers/
  );
  t.end();
});

test("input validation, degenerate bboxes, and max cell-count guard", (t) => {
  type Opts = Parameters<typeof triangleGrid>[2];
  const sparseBBox = [0, 0, 2, 2];
  delete sparseBBox[1];
  const bad = [
    () => triangleGrid([0, 0, 1, 1], 0, { units: "degrees" }),
    () => triangleGrid([0, 0, 1, 1], -0, { units: "degrees" }),
    () => triangleGrid([0, 0, 1, 1], -0.5, { units: "degrees" }),
    () => triangleGrid([0, 0, 1, 1], -Infinity, { units: "degrees" }),
    () => triangleGrid([0, 0, 1, 1], Infinity, { units: "degrees" }),
    () => triangleGrid([0, 0, 1, 1], NaN),
    () => triangleGrid([0, 0, 1, 1], 1e-9, { units: "degrees" }),
    () => triangleGrid([0, 0, 1, 1], Number.MIN_VALUE, { units: "degrees" }),
    () => triangleGrid([0, 0, 1, 1], "0.5" as unknown as number),
    () => triangleGrid([1e15, 0, 1e15 + 1, 1], 1e-5, { units: "degrees" }),
    () =>
      triangleGrid([4503599627370497, 0, 4503599627370499, 3], 0.5, {
        units: "degrees",
      }),
    () =>
      triangleGrid(
        [128.00000000000003, 0, 128.00000000000009, 8.526512829121202e-14],
        1.4210854715202004e-14,
        { units: "degrees" }
      ),
    () => triangleGrid([0, 5, 5, 0], 1, { units: "degrees" }),
    () => triangleGrid([500, 0, 10, 10], 1, { units: "degrees" }),
    () => triangleGrid([0, NaN, 2, 2], 1, { units: "degrees" }),
    () => triangleGrid([-Infinity, 0, 2, 2], 1, { units: "degrees" }),
    () => triangleGrid([0, 0, 2] as unknown as BBox, 1),
    () => triangleGrid([0, 0, 2, 2, 5] as unknown as BBox, 1),
    () => triangleGrid(sparseBBox as unknown as BBox, 1),
    () => triangleGrid(null as unknown as BBox, 1),
    () => triangleGrid([0, 0, 2, 2], 1, null as unknown as Opts),
    () => triangleGrid([0, 0, 2, 2], 1, [] as unknown as Opts),
    () =>
      triangleGrid([0, 0, 2, 2], 1, { properties: "bad" as unknown as never }),
    () =>
      triangleGrid([0, 0, 0, 0], 1, {
        units: "furlongs" as unknown as "kilometers",
      }),
    () =>
      triangleGrid([0, 0, 0, 0], 1, {
        units: "degrees",
        mask: "NOT_A_GEOJSON" as unknown as Feature<Polygon>,
      }),
  ];
  for (const fn of bad) {
    t.throws(fn, Error);
  }

  for (const [label, bbox] of [
    ["zero-width", [0, 0, 0, 2] as BBox],
    ["zero-height", [0, 0, 2, 0] as BBox],
    ["zero-point", [0, 0, 0, 0] as BBox],
    ["south-pole-line", [-10, -90, 10, -90] as BBox],
  ] as const) {
    t.equal(
      triangleGrid(bbox, 1, { units: "degrees" }).features.length,
      0,
      `${label} bbox returns empty FeatureCollection`
    );
  }
  t.equal(
    triangleGrid([0, 0, 1, 1], 1e308, { units: "degrees" }).features.length,
    0,
    "huge finite cellSide returns empty FeatureCollection"
  );
  t.equal(
    triangleGrid([0, 0, 1, 1], 1e308, { units: "radians" }).features.length,
    0,
    "overflowing cellWidth returns empty FeatureCollection instead of throwing"
  );
  t.end();
});

test("full 360-degree longitude span and pole bboxes", (t) => {
  const allFinite = (fc: ReturnType<typeof triangleGrid>) =>
    fc.features.every((f) =>
      f.geometry.coordinates[0].every(
        ([x, y]) => Number.isFinite(x) && Number.isFinite(y)
      )
    );

  const band = triangleGrid([-180, -10, 180, 10], 500, { units: "kilometers" });
  t.ok(band.features.length > 0, "equatorial 360-deg band emits triangles");
  t.ok(allFinite(band), "equatorial 360-deg band coordinates are finite");

  const globe = triangleGrid([-180, -90, 180, 90], 1000, {
    units: "kilometers",
  });
  t.ok(globe.features.length > 0, "full globe emits triangles");
  t.ok(allFinite(globe), "full globe coordinates are finite");
  t.ok(
    globe.features.every((f) =>
      f.geometry.coordinates[0].every(([, y]) => y >= -90 && y <= 90)
    ),
    "full globe latitudes stay within [-90, 90]"
  );

  const southPole = triangleGrid([-10, -90, 10, -85], 100, {
    units: "kilometers",
  });
  t.ok(southPole.features.length > 0, "south pole bbox emits triangles");
  t.ok(
    southPole.features.every((f) =>
      f.geometry.coordinates[0].every(([x]) => Math.abs(x) < 100)
    ),
    "south pole bbox does not explode longitude"
  );

  const southToEq = triangleGrid([0, -90, 10, 0], 500, {
    units: "kilometers",
  });
  t.ok(southToEq.features.length > 0, "south pole to equator emits triangles");
  t.ok(
    southToEq.features.every((f) =>
      f.geometry.coordinates[0].every(([x]) => Math.abs(x) < 100)
    ),
    "south pole to equator does not explode longitude"
  );

  const northPole = triangleGrid([-10, 85, 10, 90], 100, {
    units: "kilometers",
  });
  t.ok(northPole.features.length > 0, "north pole bbox emits triangles");
  t.ok(
    northPole.features.every((f) =>
      f.geometry.coordinates[0].every(([, y]) => y <= 90)
    ),
    "north pole bbox does not exceed 90 deg latitude"
  );

  t.equal(
    triangleGrid([0, 89.5, 5, 90], 100, { units: "kilometers" }).features
      .length,
    0,
    "polar strip narrower than cellHeight returns empty without >90 lat"
  );

  const rowStats = (fc: ReturnType<typeof triangleGrid>) => {
    const rowStarts = new Set<number>();
    let maxY = -Infinity;
    for (const f of fc.features) {
      let cellMinY = Infinity;
      for (const [, y] of f.geometry.coordinates[0]) {
        if (y < cellMinY) cellMinY = y;
        if (y > maxY) maxY = y;
      }
      rowStarts.add(cellMinY);
    }
    return { rows: rowStarts.size, maxY };
  };
  for (const [label, bbox, step, expectedRows] of [
    ["[89,90] @ 0.2 deg", [0, 89, 5, 90] as BBox, 0.2, 5],
    ["[-10,90] @ 10 deg", [0, -10, 10, 90] as BBox, 10, 10],
    ["[-10,90] @ 100 deg", [0, -10, 5, 90] as BBox, 100, 1],
    ["[-90,90] @ 0.2 deg", [0, -90, 1, 90] as BBox, 0.2, 900],
  ] as const) {
    const stats = rowStats(triangleGrid(bbox, step, { units: "degrees" }));
    t.equal(
      stats.rows,
      expectedRows,
      `${label} keeps exact ${expectedRows} rows`
    );
    t.equal(stats.maxY, 90, `${label} clamps top edge strictly to 90 deg`);
  }
  t.equal(
    rowStats(northPole).rows,
    5,
    "[-10,85,10,90] @ 100 km keeps 5 rows without exceeding 90 deg"
  );
  t.end();
});

test("mask validation, bare geometries, Feature(null), holes, and antimeridian split", (t) => {
  const barePoly: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [1, 1],
        [4, 1],
        [4, 4],
        [1, 4],
        [1, 1],
      ],
    ],
  };
  const bareMP: MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [barePoly.coordinates],
  };
  const featPoly: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: barePoly,
  };
  const refPoly = triangleGrid([0, 0, 5, 5], 1, {
    units: "degrees",
    mask: featPoly,
  });
  t.deepEqual(
    triangleGrid([0, 0, 5, 5], 1, { units: "degrees", mask: barePoly }),
    refPoly,
    "bare Polygon mask matches Feature<Polygon>"
  );
  t.deepEqual(
    triangleGrid([0, 0, 5, 5], 1, { units: "degrees", mask: bareMP }),
    refPoly,
    "bare MultiPolygon mask matches Feature<Polygon>"
  );
  t.equal(
    triangleGrid([0, 0, 5, 5], 1, {
      units: "degrees",
      mask: { type: "Feature", properties: {}, geometry: null },
    }).features.length,
    0,
    "Feature(null) mask returns empty FeatureCollection"
  );

  const holedMask: Polygon = {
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
  const holed = triangleGrid([0, 0, 10, 10], 1, {
    units: "degrees",
    mask: holedMask,
  });
  t.ok(holed.features.length > 0, "holed Polygon mask produces triangles");
  t.ok(
    holed.features.every((f) =>
      f.geometry.coordinates[0].some(
        ([x, y]) => x <= 3 || x >= 7 || y <= 3 || y >= 7
      )
    ),
    "no triangle lies strictly inside polygon hole"
  );

  const mpHoleIsland: MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      holedMask.coordinates,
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
  const withIsland = triangleGrid([0, 0, 10, 10], 1, {
    units: "degrees",
    mask: mpHoleIsland,
  });
  t.ok(
    withIsland.features.length > holed.features.length,
    "MultiPolygon mask includes island inside hole"
  );

  t.throws(
    () =>
      triangleGrid([0, 0, 5, 5], 1, {
        units: "degrees",
        mask: {
          type: "Feature",
          properties: {},
          geometry: { type: "GeometryCollection", geometries: [barePoly] },
        } as unknown as Feature<Polygon>,
      }),
    /Polygon or MultiPolygon/
  );
  t.throws(
    () =>
      triangleGrid([0, 0, 5, 5], 1, {
        units: "degrees",
        mask: {
          type: "Point",
          coordinates: [2, 2],
        } as unknown as Feature<Polygon>,
      }),
    /Polygon or MultiPolygon/
  );
  t.throws(
    () =>
      triangleGrid([0, 0, 0.01, 0.01], 10, {
        units: "degrees",
        mask: {
          type: "Polygon",
          coordinates: [
            [
              [1, 1],
              [4, 1],
              [4, NaN],
              [1, 1],
            ],
          ],
        },
      }),
    /finite numbers/
  );

  const splitMask: Feature<MultiPolygon> = {
    type: "Feature",
    properties: {},
    geometry: {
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
    },
  };
  const continuousMask: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [176, -4],
          [184, -4],
          [184, 4],
          [176, 4],
          [176, -4],
        ],
      ],
    },
  };
  const ref = triangleGrid([175, -5, 185, 5], 1, {
    units: "degrees",
    mask: continuousMask,
  });
  t.deepEqual(
    triangleGrid([175, -5, 185, 5], 1, { units: "degrees", mask: splitMask }),
    ref,
    "split antimeridian MultiPolygon matches continuous mask (unwrapped bbox)"
  );
  t.deepEqual(
    triangleGrid([175, -5, -175, 5], 1, { units: "degrees", mask: splitMask }),
    ref,
    "split antimeridian MultiPolygon matches continuous mask (RFC 7946 bbox)"
  );
  const westSide = triangleGrid([-185, -5, -175, 5], 1, {
    units: "degrees",
    mask: splitMask,
  });
  t.equal(
    westSide.features.length,
    ref.features.length,
    "split antimeridian MultiPolygon aligns on negative-side bbox [-185,-175]"
  );

  for (const x of [1e19, -3.25e18]) {
    const hugeMask: Polygon = {
      type: "Polygon",
      coordinates: [
        [
          [x, 0],
          [x + 1024, 0],
          [x + 1024, 4],
          [x, 4],
          [x, 0],
        ],
      ],
    };
    t.throws(
      () => triangleGrid([0, 0, 5, 5], 1, { units: "degrees", mask: hugeMask }),
      /too large for mask alignment/,
      `huge mask longitude ${x} throws instead of looping`
    );
  }
  t.end();
});

test("mask alignment covers overshooting last column across +/-180", (t) => {
  const shiftPoly = (poly: Polygon, dx: number): Polygon => ({
    type: "Polygon",
    coordinates: poly.coordinates.map((r) => r.map(([x, y]) => [x + dx, y])),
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
  const lastColTri = (fc: ReturnType<typeof triangleGrid>) =>
    fc.features.reduce((best, f) =>
      Math.max(...f.geometry.coordinates[0].map(([x]) => x)) >
      Math.max(...best.geometry.coordinates[0].map(([x]) => x))
        ? f
        : best
    );

  // Exact emitted last-column triangle on AM & unwrapped bbox
  const fullAM = triangleGrid([175, 0, -175, 2], 1, { units: "degrees" });
  const lastTri = lastColTri(fullAM);
  const wrappedLast = shiftPoly(lastTri.geometry, -360);
  for (const [label, bbox, mask] of [
    ["AM wrapped(-360)", [175, 0, -175, 2] as BBox, wrappedLast],
    ["AM unwrapped", [175, 0, -175, 2] as BBox, lastTri.geometry],
    ["unwrapped bbox wrapped(-360)", [175, 0, 185, 2] as BBox, wrappedLast],
    ["unwrapped bbox unwrapped", [175, 0, 185, 2] as BBox, lastTri.geometry],
  ] as const) {
    const res = triangleGrid(bbox, 1, { units: "degrees", mask });
    t.deepEqual(res.features, [lastTri], `${label} retains last-col triangle`);
  }

  // Longitude-translation invariance on 10 km grid
  const ref10 = triangleGrid([0, 0, 0.1, 0.1], 10, {
    units: "kilometers",
    mask: rect(0.11, 0.02, 0.15, 0.08),
  });
  t.equal(ref10.features.length, 2, "10 km reference last-col emits 2");
  t.equal(
    triangleGrid([179.95, 0, -179.95, 0.1], 10, {
      units: "kilometers",
      mask: rect(-179.94, 0.02, -179.9, 0.08),
    }).features.length,
    2,
    "10 km AM wrapped last-col mask matches reference"
  );
  t.equal(
    triangleGrid([179.95, 0, -179.95, 0.1], 10, {
      units: "kilometers",
      mask: rect(180.06, 0.02, 180.1, 0.08),
    }).features.length,
    2,
    "10 km AM unwrapped last-col mask matches reference"
  );

  // Equatorial AM degree spans 2, 4, 8
  for (const span of [2, 4, 8]) {
    const bbox: BBox = [180 - span / 2, 0, -180 + span / 2, 2];
    const lt = lastColTri(triangleGrid(bbox, 1, { units: "degrees" }));
    t.equal(
      triangleGrid(bbox, 1, {
        units: "degrees",
        mask: shiftPoly(lt.geometry, -360),
      }).features.length,
      1,
      `equatorial AM span=${span} wrapped last-col mask emits 1`
    );
  }

  // West-extended [-190, 0, -175, 2] last column
  const westLast = lastColTri(
    triangleGrid([-190, 0, -175, 2], 1, { units: "degrees" })
  );
  t.equal(
    triangleGrid([-190, 0, -175, 2], 1, {
      units: "degrees",
      mask: westLast.geometry,
    }).features.length,
    1,
    "west-extended direct last-col mask emits 1"
  );
  t.equal(
    triangleGrid([-190, 0, -175, 2], 1, {
      units: "degrees",
      mask: shiftPoly(westLast.geometry, 360),
    }).features.length,
    1,
    "west-extended +360-shifted last-col mask emits 1"
  );

  // Holed mask strictly inside overshooting last column
  const holeRef: Polygon = {
    type: "Polygon",
    coordinates: [
      rect(15.1, 0.1, 15.9, 3.9).coordinates[0],
      rect(15.2, 1.0, 15.8, 3.0).coordinates[0],
    ],
  };
  const refHoled = triangleGrid([5, 0, 15, 4], 1, {
    units: "degrees",
    mask: holeRef,
  });
  const amHoled = triangleGrid([175, 0, -175, 4], 1, {
    units: "degrees",
    mask: shiftPoly(holeRef, -190),
  });
  t.equal(
    amHoled.features.length,
    refHoled.features.length,
    "holed last-col mask matches translated reference"
  );

  // In-range bbox whose overshooting last column crosses +180
  const refEdge = triangleGrid([5, 0, 15, 2], 1, {
    units: "degrees",
    mask: rect(15.2, 0.2, 15.8, 0.8),
  });
  t.equal(
    triangleGrid([170, 0, 180, 2], 1, {
      units: "degrees",
      mask: rect(-179.8, 0.2, -179.2, 0.8),
    }).features.length,
    refEdge.features.length,
    "[170,0,180,2] wrapped mask in overshooting [180..181] col matches ref"
  );
  t.equal(
    triangleGrid([170, 0, 180, 2], 1, {
      units: "degrees",
      mask: rect(180.2, 0.2, 180.8, 0.8),
    }).features.length,
    refEdge.features.length,
    "[170,0,180,2] unwrapped mask in overshooting [180..181] col matches ref"
  );

  // Full 360-deg band covers both first col and overshooting last col consistently
  t.equal(
    triangleGrid([-180, 0, 180, 2], 1, {
      units: "degrees",
      mask: rect(-179.8, 0.2, -179.2, 0.8),
    }).features.length,
    triangleGrid([0, 0, 360, 2], 1, {
      units: "degrees",
      mask: rect(0.2, 0.2, 0.8, 0.8),
    }).features.length,
    "360-deg band mask matches longitude-translated [0,360] band"
  );

  // Upfront mask validation stays ahead of early empty returns; huge shift/cellWidth stay bounded
  t.throws(
    () =>
      triangleGrid([0, 0, 1, 1], 1e308, {
        units: "radians",
        mask: "BAD" as unknown as Feature<Polygon>,
      }),
    /Polygon or MultiPolygon/,
    "invalid mask still throws when cellWidth overflows"
  );
  t.throws(
    () =>
      triangleGrid([0, 89.5, 5, 90], 100, {
        units: "kilometers",
        mask: "BAD" as unknown as Feature<Polygon>,
      }),
    /Polygon or MultiPolygon/,
    "invalid mask still throws on empty polar strip"
  );
  t.throws(
    () =>
      triangleGrid([0, 0, 5, 5], 1, {
        units: "degrees",
        mask: rect(1e16, 0, 1e16 + 10, 4),
      }),
    /too large for mask alignment/,
    "mask longitude with unsafe k*360 throws"
  );
  t.throws(
    () =>
      triangleGrid([0, -89.99, 1, 0], 2, {
        units: "degrees",
        mask: rect(0.2, -10, 0.8, -1),
      }),
    /too large for mask alignment/,
    "near-pole huge cellWidth respects 16-wrap mask alignment cap"
  );
  t.end();
});
