import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { truncate } from "@turf/truncate";
import { bboxPolygon as bboxPoly } from "@turf/bbox-polygon";
import { BBox, Feature, MultiPolygon, Polygon, Position } from "geojson";
import { hexGrid } from "./index.js";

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

function signedArea(ring: Position[]): number {
  let area = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return area / 2;
}

test("hex-grid", (t) => {
  fixtures.forEach(({ name, json }) => {
    const { bbox, cellSide } = json;
    const options = json;

    const result = truncate(hexGrid(bbox, cellSide, options));
    const poly = bboxPoly(bbox);
    t.assert(poly.bbox);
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
  });
  t.end();
});

test("grid tiles count", (t) => {
  const bbox1 = loadJsonFileSync(directories.in + "bbox1.json").bbox;
  t.equal(hexGrid(bbox1, 50, { units: "miles" }).features.length, 52);
  t.equal(
    hexGrid(bbox1, 50, { units: "miles", triangles: true }).features.length,
    312
  );

  t.end();
});

test("Property mutation", (t) => {
  const bbox1 = loadJsonFileSync(directories.in + "bbox1.json").bbox;
  const grid = hexGrid(bbox1, 50, {
    units: "miles",
    properties: { foo: "bar" },
  });
  t.equal(grid.features[0].properties.foo, "bar");
  t.equal(grid.features[1].properties.foo, "bar");

  grid.features[0].properties.foo = "baz";
  t.equal(grid.features[0].properties.foo, "baz");
  t.equal(grid.features[1].properties.foo, "bar");
  t.end();
});

test("longitude (13141439571036224) - issue #758", (t) => {
  const bbox = [-179, -90, 179, 90];
  const grid = hexGrid(bbox, 250, { units: "kilometers" });

  const coords = [];
  grid.features.forEach((feature) =>
    feature.geometry.coordinates[0].forEach((coord) => coords.push(coord))
  );

  for (const coord of coords) {
    const lng = coord[0];
    const lat = coord[1];
    if (lng > 1000 || lng < -1000) {
      t.fail(`longitude is +- 1000 [${lng},${lat}]`);
      break;
    }
  }
  t.end();
});

test("antimeridian bbox unwrapping (west > east)", (t) => {
  const fiji = hexGrid([175, -20, -175, -15], 100, { units: "kilometers" });
  const fijiRef = hexGrid([175, -20, 185, -15], 100, { units: "kilometers" });
  t.deepEqual(fiji, fijiRef, "Fiji antimeridian matches unwrapped bbox");
  t.equal(fiji.features.length, 15);
  t.ok(
    fiji.features.every((f) => signedArea(f.geometry.coordinates[0]) > 0),
    "all antimeridian hexagons are CCW"
  );

  const highLat = hexGrid([170, 55, -170, 65], 200, { units: "kilometers" });
  const highLatRef = hexGrid([170, 55, 190, 65], 200, { units: "kilometers" });
  t.deepEqual(highLat, highLatRef, "high-latitude antimeridian matches ref");
  t.equal(
    hexGrid([180, -10, -180, 10], 100, { units: "kilometers" }).features.length,
    0,
    "[180, s, -180, n] has zero width"
  );
  t.end();
});

test("triangles mode non-aliasing for vertices and properties", (t) => {
  const props = Object.freeze({
    tag: "orig",
    nested: Object.freeze({ v: 1 }),
  });
  const grid = hexGrid([0, 0, 5, 5], 1, {
    units: "degrees",
    triangles: true,
    properties: props,
  });
  const r0 = grid.features[0].geometry.coordinates[0];
  const r1 = grid.features[1].geometry.coordinates[0];
  t.notEqual(r0[0], r0[3], "opening and closing center vertex not aliased");
  t.notEqual(r0[0], r1[0], "adjacent triangle centers not aliased");
  r0[0][0] = 999;
  t.notEqual(r0[3][0], 999, "mutating r0[0] does not affect r0[3]");
  t.notEqual(r1[0][0], 999, "mutating r0[0] does not affect sibling triangle");

  t.notEqual(
    grid.features[0].properties,
    grid.features[1].properties,
    "triangle properties not shared"
  );
  (grid.features[0].properties as { tag: string; nested: { v: number } }).tag =
    "changed";
  (
    grid.features[0].properties as { tag: string; nested: { v: number } }
  ).nested.v = 99;
  t.equal(grid.features[1].properties.tag, "orig");
  t.equal(grid.features[1].properties.nested.v, 1);
  t.end();
});

test("6D RFC 7946 bbox support", (t) => {
  const g6 = hexGrid([0, 0, -100, 5, 5, 200], 1, { units: "degrees" });
  const g4 = hexGrid([0, 0, 5, 5], 1, { units: "degrees" });
  t.deepEqual(g6, g4, "6D bbox matches 4D bbox");

  const am6 = hexGrid([175, -20, 0, -175, -15, 500], 100, {
    units: "kilometers",
  });
  const am4 = hexGrid([175, -20, 185, -15], 100, { units: "kilometers" });
  t.deepEqual(am6, am4, "6D antimeridian bbox unwraps cleanly");

  t.throws(
    () => hexGrid([0, 0, NaN, 5, 5, 200], 1, { units: "degrees" }),
    /finite numbers/
  );
  t.end();
});

test("input validation and max cell-count guard", (t) => {
  type Opts = Parameters<typeof hexGrid>[2];
  const sparseBBox = [0, 0, 2, 2];
  delete sparseBBox[1];
  const bad = [
    () => hexGrid([0, 0, 1, 1], 1e-9, { units: "degrees" }),
    () => hexGrid([0, 0, 1, 1], 0),
    () => hexGrid([0, 0, 1, 1], -0),
    () => hexGrid([0, 0, 1, 1], Number.MIN_VALUE),
    () => hexGrid([0, 0, 1, 1], -0.5),
    () => hexGrid([0, 0, 1, 1], NaN),
    () => hexGrid([0, 0, 1, 1], Infinity),
    () => hexGrid([0, 0, 1, 1], "0.5" as unknown as number),
    () => hexGrid([0, 5, 5, 0], 1e-9, { units: "degrees" }),
    () => hexGrid([0, 5, 5, 0], Number.MIN_VALUE),
    () => hexGrid([500, 0, 10, 10], 1, { units: "degrees" }),
    () => hexGrid([0, NaN, 2, 2], 1, { units: "degrees" }),
    () => hexGrid([-Infinity, 0, 2, 2], 1, { units: "degrees" }),
    () => hexGrid([0, 0, 2] as unknown as BBox, 1),
    () => hexGrid([0, 0, 2, 2, 5] as unknown as BBox, 1),
    () => hexGrid(sparseBBox as unknown as BBox, 1),
    () => hexGrid(null as unknown as BBox, 1),
    () => hexGrid([0, 0, 2, 2], 1, null as unknown as Opts),
    () => hexGrid([0, 0, 2, 2], 1, [] as unknown as Opts),
    () => hexGrid([0, 0, 2, 2], 1, { properties: "bad" as unknown as never }),
    () =>
      hexGrid([0, 0, 0.001, 0.001], 500, {
        units: "degrees",
        mask: "NOT_A_GEOJSON" as unknown as Feature<Polygon>,
      }),
    () =>
      hexGrid([0, 0, 0, 0], 1, {
        units: "furlongs" as unknown as "kilometers",
      }),
  ];
  for (const fn of bad) {
    t.throws(fn, Error);
  }
  t.equal(
    hexGrid([0, 0, 0, 2], 1, { units: "degrees" }).features.length,
    0,
    "zero-width bbox returns empty FeatureCollection"
  );
  t.equal(
    hexGrid([0, 0, 1, 1e-10], 1e-9, { units: "degrees" }).features.length,
    0,
    "thin strip with 0 rows exits immediately"
  );
  t.equal(
    hexGrid([0, 0, 1, 1], 1e308, { units: "degrees" }).features.length,
    0,
    "huge finite cellSide returns empty FeatureCollection"
  );
  t.end();
});

test("full 360-degree longitude span", (t) => {
  const band = hexGrid([-180, -10, 180, 10], 500, { units: "kilometers" });
  t.ok(band.features.length > 0, "equatorial 360-deg band produces hexes");
  t.ok(
    band.features.every((f) => signedArea(f.geometry.coordinates[0]) > 0),
    "all band hexes are CCW"
  );

  const globe = hexGrid([-180, -90, 180, 90], 1000, { units: "kilometers" });
  t.ok(globe.features.length > 0, "full globe produces hexes");
  t.ok(
    globe.features.every((f) =>
      f.geometry.coordinates[0].every(
        ([x, y]) => x >= -180 && x <= 180 && y >= -90 && y <= 90
      )
    ),
    "all globe vertices lie inside [-180,180] x [-90,90]"
  );
  t.end();
});

test("mask validation, bare geometries, Feature(null), and antimeridian split", (t) => {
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
  const featPoly: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: barePoly,
  };
  t.deepEqual(
    hexGrid([0, 0, 5, 5], 0.5, { units: "degrees", mask: barePoly }),
    hexGrid([0, 0, 5, 5], 0.5, { units: "degrees", mask: featPoly }),
    "bare Polygon mask matches Feature<Polygon>"
  );
  t.equal(
    hexGrid([0, 0, 5, 5], 0.5, {
      units: "degrees",
      mask: { type: "Feature", properties: {}, geometry: null },
    }).features.length,
    0,
    "Feature(null) mask returns empty FeatureCollection"
  );
  t.throws(
    () =>
      hexGrid([0, 0, 5, 5], 0.5, {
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
      hexGrid([0, 0, 0.01, 0.01], 10, {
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
  const ref = hexGrid([175, -5, 185, 5], 1, {
    units: "degrees",
    mask: continuousMask,
  });
  t.deepEqual(
    hexGrid([175, -5, 185, 5], 1, { units: "degrees", mask: splitMask }),
    ref,
    "split antimeridian MultiPolygon matches continuous mask (unwrapped bbox)"
  );
  t.deepEqual(
    hexGrid([175, -5, -175, 5], 1, { units: "degrees", mask: splitMask }),
    ref,
    "split antimeridian MultiPolygon matches continuous mask (RFC 7946 bbox)"
  );
  const westSide = hexGrid([-185, -5, -175, 5], 1, {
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
    t.equal(
      hexGrid([0, 0, 5, 5], 1, { units: "degrees", mask: hugeMask }).features
        .length,
      0,
      `huge mask longitude ${x} keeps k=0 and returns empty without throwing`
    );
  }
  t.end();
});

test("geo-gated mask alignment, yDist >= 360 guard, and holed triangle masking", (t) => {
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

  // Large UTM masked bbox does not throw and keeps k = 0
  const bigUtm = hexGrid([500000, 4000000, 600000, 4100000], 5000, {
    units: "degrees",
    mask: rect(510000, 4010000, 540000, 4040000),
  });
  t.ok(bigUtm.features.length > 0, "large UTM masked bbox succeeds");
  t.ok(
    bigUtm.features.every((f) =>
      f.geometry.coordinates[0].some(([x]) => x >= 510000 && x <= 540000)
    ),
    "large UTM masked bbox has no wrapped ghost hexes"
  );

  // 1 km UTM mask produces no +/-360 or +/-720 ghost hexes
  const utm1k = hexGrid([500000, 4000000, 501000, 4001000], 15, {
    units: "degrees",
    mask: rect(500050, 4000050, 500200, 4000950),
  });
  t.ok(utm1k.features.length > 0, "1 km UTM masked bbox produces hexes");
  t.ok(
    utm1k.features.every((f) =>
      f.geometry.coordinates[0].some(([x]) => x <= 500200)
    ),
    "1 km UTM mask emits no +360/+720 ghost hexes"
  );

  // Disjoint geographic mask does not wrap onto planar/huge longitude bbox
  t.equal(
    hexGrid([500040, 0, 500050, 10], 1, {
      units: "degrees",
      mask: rect(0, 0, 10, 10),
    }).features.length,
    0,
    "disjoint geo mask does not wrap at k=1389"
  );
  t.equal(
    hexGrid([360e14, 0, 360e14 + 100, 100], 10, {
      units: "degrees",
      mask: rect(0, 0, 100, 100),
    }).features.length,
    0,
    "non-safe k0*360 shift does not wrap disjoint mask"
  );

  // Local planar [0,0,500,500] (y > 90) emits no +360 ghost hexes
  const planar = hexGrid([0, 0, 500, 500], 10, {
    units: "degrees",
    mask: rect(10, 10, 80, 80),
  });
  t.ok(planar.features.length > 0, "local planar masked bbox produces hexes");
  t.ok(
    planar.features.every((f) =>
      f.geometry.coordinates[0].some(([x]) => x <= 80)
    ),
    "local planar mask (y > 90) emits no +360 ghost hexes"
  );

  // yDist absH >= 360 guard (normal and south > north A2 hold)
  const y360 = hexGrid([500000, 4000000, 500360, 4000360], 40, {
    units: "degrees",
  });
  const y360Inv = hexGrid([500000, 4000360, 500360, 4000000], 40, {
    units: "degrees",
  });
  t.ok(y360.features.length > 0, "360-deg Y span produces cells");
  t.ok(
    y360Inv.features.length > 0,
    "inverted 360-deg Y span (south > north) preserves A2 hold"
  );
  t.ok(
    y360Inv.features.every((f) => signedArea(f.geometry.coordinates[0]) < 0),
    "inverted 360-deg Y span preserves signed cell orientation"
  );

  // Holed antimeridian-split mask with triangles: true
  const amHoled: MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [175, -5],
          [180, -5],
          [180, 5],
          [175, 5],
          [175, -5],
        ],
        [
          [177, -2],
          [177, 2],
          [179, 2],
          [179, -2],
          [177, -2],
        ],
      ],
      [
        [
          [-180, -5],
          [-175, -5],
          [-175, 5],
          [-180, 5],
          [-180, -5],
        ],
        [
          [-179, -2],
          [-179, 2],
          [-177, 2],
          [-177, -2],
          [-179, -2],
        ],
      ],
    ],
  };
  const triGrid = hexGrid([-180, -10, 180, 10], 1, {
    units: "degrees",
    mask: amHoled,
    triangles: true,
  });
  t.equal(triGrid.features.length, 192, "AM-split holed triangle grid count");
  t.end();
});

test("structured property cloning preserves Date, NaN, undefined, bigint, circular", (t) => {
  const when = new Date("2025-01-02T03:04:05.000Z");
  const circ: { label: string; self?: unknown } = { label: "x" };
  circ.self = circ;
  const grid = hexGrid([0, 0, 5, 5], 1, {
    units: "degrees",
    properties: { id: 42n, when, bad: NaN, undef: undefined, circ },
  });
  const p0 = grid.features[0].properties;
  const p1 = grid.features[1].properties;
  t.equal(p0.id, 42n);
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
