import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { bboxPolygon as bboxPoly } from "@turf/bbox-polygon";
import {
  feature,
  featureCollection,
  geometryCollection,
  lineString,
  multiPolygon,
  point,
  polygon,
} from "@turf/helpers";
import { truncate } from "@turf/truncate";
import { pointGrid } from "./index.js";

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

test("turf-point-grid", (t) => {
  for (const { name, json } of fixtures) {
    const { bbox, cellSide } = json;
    const options = json;
    const result = truncate(pointGrid(bbox, cellSide, options));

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

test("point-grid -- #1177", (t) => {
  const bbox = [0, 0, 1, 1];
  const mask = bboxPoly([0.2, 0.2, 0.8, 0.8]);
  let options = { mask: mask };
  t.doesNotThrow(() => pointGrid(bbox, 1, options));
  t.equal(options.units, "kilometers");

  let options2 = { mask: mask, units: "miles" };
  t.doesNotThrow(() => pointGrid(bbox, 1, options2));
  t.equal(options2.units, "miles");

  t.doesNotThrow(() => pointGrid(bbox, 1, Object.freeze({ mask })));

  t.end();
});

test("point-grid -- input validation and cell limit", (t) => {
  for (const bad of [0, -0, -0.5, NaN, Infinity, -Infinity, undefined, "0.5"]) {
    t.throws(
      () => pointGrid([0, 0, 1, 1], bad as number, { units: "degrees" }),
      `rejects cellSide=${String(bad)}`
    );
  }
  t.throws(
    () => pointGrid([0, 0, 1, 1], 1e-9, { units: "degrees" }),
    /maximum allowed cells/
  );
  t.throws(
    () => pointGrid([0, 0, 1, 1], Number.MIN_VALUE, { units: "kilometers" }),
    /too small/
  );
  t.throws(
    () => pointGrid([1e16, 0, 1e16 + 10, 1], 0.5, { units: "degrees" }),
    /too small/
  );
  t.throws(
    () => pointGrid([0, 0, 1e305, 1], 1, { units: "millimeters" }),
    /maximum allowed cells/
  );
  t.throws(() => pointGrid([0, 0, 1, 1], 1, null as never));
  t.throws(() => pointGrid([0, 0, 1, 1], 1, { properties: 42 as never }));
  t.throws(() => pointGrid([0, 0, 2] as never, 1));
  t.throws(() => pointGrid([0, NaN, 2, 2], 1));
  t.throws(() => pointGrid([0, 5, 5, 0], 1, { units: "degrees" }));
  t.throws(() => pointGrid([500, 0, 0, 5], 1, { units: "degrees" }));
  t.throws(() => pointGrid([0, 0, 0, 1], 1, { units: "furlongs" as never }));
  t.throws(() =>
    pointGrid([0, 0, 1, 1], 1, {
      mask: bboxPoly([0, 0, 1, 1]),
      units: "" as never,
    })
  );
  t.equal(
    pointGrid([0, 0, 0, 2], 1, { units: "degrees" }).features.length,
    0,
    "zero-width bbox returns empty"
  );
  const huge = pointGrid([0, 0, 1, 1], 1e308, { units: "degrees" });
  t.deepEqual(
    huge.features.map((f) => f.geometry.coordinates),
    [[0.5, 0.5]],
    "huge finite cellSide emits 1 centered point"
  );
  t.end();
});

test("point-grid -- properties cloned per point", (t) => {
  const props = { tag: "orig", nested: { v: 1 }, id: 7n, at: new Date(1000) };
  const grid = pointGrid([0, 0, 2, 2], 1, {
    units: "degrees",
    properties: props,
  });
  t.equal(grid.features.length, 9);
  grid.features[0].properties.tag = "changed";
  grid.features[0].properties.nested.v = 99;
  t.equal(grid.features[1].properties.tag, "orig");
  t.equal(grid.features[1].properties.nested.v, 1);
  t.equal(props.tag, "orig");
  t.equal(props.nested.v, 1);
  t.equal(grid.features[0].properties.id, 7n);
  t.equal(grid.features[0].properties.at.getTime(), 1000);

  const frozen = Object.freeze({ tag: "ok" });
  const gf = pointGrid([0, 0, 1, 1], 1, {
    units: "degrees",
    properties: frozen,
  });
  t.doesNotThrow(() => {
    (gf.features[0].properties as { tag: string }).tag = "mut";
  });
  t.equal(gf.features[1].properties.tag, "ok");
  t.end();
});

test("point-grid -- 6D, antimeridian, 360-deg, and polar bboxes", (t) => {
  const ref = pointGrid([0, 0, 5, 5], 1, { units: "degrees" });
  t.deepEqual(
    pointGrid([0, 0, -100, 5, 5, 200], 1, { units: "degrees" }),
    ref,
    "6D bbox matches 4D"
  );

  const am = pointGrid([175, -20, -175, -15], 100, { units: "kilometers" });
  const unwrapped = pointGrid([175, -20, 185, -15], 100, {
    units: "kilometers",
  });
  t.equal(am.features.length, 66);
  t.deepEqual(am, unwrapped, "antimeridian bbox matches unwrapped");

  const band = pointGrid([-180, -10, 180, 10], 500, { units: "kilometers" });
  const globe = pointGrid([-180, -90, 180, 90], 1000, { units: "kilometers" });
  t.ok(band.features.length > 100, "full 360 band non-empty");
  t.ok(globe.features.length > 400, "full 360 globe non-empty");

  const sp = pointGrid([-10, -90, 10, -85], 100, { units: "kilometers" });
  const np = pointGrid([-10, 85, 10, 90], 100, { units: "kilometers" });
  t.equal(
    sp.features.length,
    np.features.length,
    "South Pole mirrors North Pole"
  );
  t.ok(
    new Set(sp.features.map((f) => f.geometry.coordinates[0])).size >= 2,
    "South Pole does not collapse to 1 column"
  );
  t.end();
});

test("point-grid -- mask validation, holes, and antimeridian-split masks", (t) => {
  const box = bboxPoly([0, 0, 2, 2]);
  t.throws(() => pointGrid([0, 0, 2, 2], 1, { mask: point([1, 1]) as never }));
  t.throws(() =>
    pointGrid([0, 0, 2, 2], 1, {
      mask: lineString([
        [-1, 1],
        [3, 1],
      ]) as never,
    })
  );
  t.throws(() =>
    pointGrid([0, 0, 2, 2], 1, { mask: featureCollection([box]) as never })
  );
  t.throws(() =>
    pointGrid([0, 0, 2, 2], 1, {
      mask: geometryCollection([box.geometry]) as never,
    })
  );
  t.throws(() =>
    pointGrid([0, 0, 0, 1], 1, { mask: "NOT_A_GEOJSON" as never })
  );
  t.throws(() =>
    pointGrid([0, 0, 2, 2], 1, {
      mask: {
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
    })
  );
  t.equal(
    pointGrid([0, 0, 2, 2], 1, { units: "degrees", mask: feature(null) })
      .features.length,
    0,
    "Feature(null) mask returns empty"
  );

  const bare = polygon([
    [
      [0.5, 0.5],
      [2.5, 0.5],
      [2.5, 2.5],
      [0.5, 2.5],
      [0.5, 0.5],
    ],
  ]).geometry;
  t.equal(
    pointGrid([0, 0, 3, 3], 1, { units: "degrees", mask: bare }).features
      .length,
    4,
    "bare Polygon mask supported"
  );

  // Antimeridian-split C-shape holed mask across x=180 without .bbox
  const amHoled = multiPolygon([
    [
      [
        [176, -4],
        [180, -4],
        [180, -2],
        [178, -2],
        [178, 2],
        [180, 2],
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
        [-180, 2],
        [-178, 2],
        [-178, -2],
        [-180, -2],
        [-180, -4],
      ],
    ],
  ]);
  const amPts = pointGrid([175, 0, -175, 4], 1, {
    units: "degrees",
    mask: amHoled,
  });
  t.equal(amPts.features.length, 13, "AM-split holed mask keeps 13 points");
  t.ok(
    amPts.features.some(
      (f) =>
        f.geometry.coordinates[0] === 180 && f.geometry.coordinates[1] === 3
    ),
    "includes seam point outside hole"
  );
  t.notOk(
    amPts.features.some(
      (f) => f.geometry.coordinates[0] === 180 && f.geometry.coordinates[1] <= 2
    ),
    "excludes seam points inside/on hole"
  );

  // Off-seam & seam parity on west-shifted Fiji bbox [-185, 0, -175, 4]
  const fijiShift = pointGrid([-185, 0, -175, 4], 1, {
    units: "degrees",
    mask: amHoled,
  });
  t.equal(
    fijiShift.features.length,
    13,
    "west-shifted AM-split holed mask keeps 13 points"
  );
  t.ok(
    fijiShift.features.some(
      (f) =>
        f.geometry.coordinates[0] === -180 && f.geometry.coordinates[1] === 3
    ),
    "includes -180 seam point outside hole"
  );

  // UTM / projected masks must not trigger +/-360 wrapping or throw
  const utmLarge = pointGrid([500000, 4000000, 600000, 4100000], 10000, {
    units: "degrees",
    mask: bboxPoly([520000, 4020000, 580000, 4080000]),
  });
  t.ok(utmLarge.features.length > 0, "large UTM masked grid succeeds");
  t.ok(
    utmLarge.features.every((f) => {
      const [x, y] = f.geometry.coordinates;
      return x > 520000 && x < 580000 && y > 4020000 && y < 4080000;
    }),
    "large UTM masked grid has zero points outside mask"
  );
  const utm1k = pointGrid([500000, 4000000, 501000, 4001000], 100, {
    units: "degrees",
    mask: bboxPoly([500200, 4000200, 500800, 4000800]),
  });
  t.ok(utm1k.features.length > 0, "1km UTM masked grid has interior points");
  t.ok(
    utm1k.features.every((f) => {
      const [x, y] = f.geometry.coordinates;
      return x > 500200 && x < 500800 && y > 4000200 && y < 4000800;
    }),
    "1km UTM masked grid has zero ghost-wrapped false positives"
  );
  t.equal(
    pointGrid([500040, 0, 500050, 10], 1, {
      units: "degrees",
      mask: bboxPoly([0, 0, 10, 10]),
    }).features.length,
    0,
    "disjoint geo mask does not wrap onto UTM bbox"
  );
  t.end();
});

test("point-grid -- exact degree subdivisions and fine grids at high longitude", (t) => {
  const cases: [[number, number, number, number], number, number][] = [
    [[0, 0, 10, 10], 1, 121],
    [[0, 0, 0.3, 0.3], 0.1, 16],
    [[0, 0, 0.6, 0.6], 0.1, 49],
    [[0, 0, 0.7, 0.7], 0.1, 64],
    [[0, 0, 1.4, 1.4], 0.2, 64],
    [[0, 0, 3, 3], 0.3, 121],
    [[151, 0, 151.02, 0.02], 0.001, 441],
    [[151, 0, 151.001, 0.001], 0.0001, 121],
  ];
  for (const [bbox, step, expected] of cases) {
    const g = pointGrid(bbox, step, { units: "degrees" });
    t.equal(
      g.features.length,
      expected,
      `${JSON.stringify(bbox)} @ ${step} deg`
    );
    t.ok(
      g.features.every((f) => {
        const [x, y] = f.geometry.coordinates;
        return x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3];
      }),
      `all points stay within ${JSON.stringify(bbox)}`
    );
  }
  t.end();
});
