import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { earthRadius, point } from "@turf/helpers";
import { distance } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

const fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename),
  };
});

test("distance", (t) => {
  fixtures.forEach((fixture) => {
    const name = fixture.name;
    const geojson = fixture.geojson;
    const pt1 = geojson.features[0];
    const pt2 = geojson.features[1];
    const distances = {
      miles: distance(pt1, pt2, { units: "miles" }),
      nauticalmiles: distance(pt1, pt2, { units: "nauticalmiles" }),
      kilometers: distance(pt1, pt2, { units: "kilometers" }),
      radians: distance(pt1, pt2, { units: "radians" }),
      degrees: distance(pt1, pt2, { units: "degrees" }),
    };
    if (process.env.REGEN)
      writeJsonFileSync(directories.out + name + ".json", distances);
    t.deepEqual(
      distances,
      loadJsonFileSync(directories.out + name + ".json"),
      name
    );
  });
  t.end();
});

// https://github.com/Turfjs/turf/issues/758
test("distance -- Issue #758", (t) => {
  t.equal(
    Math.round(distance(point([-180, -90]), point([180, -90]))),
    0,
    "should be 0"
  );
  t.end();
});

test("distance -- throws", (t) => {
  t.throws(
    () => distance(point([0, 0]), point([10, 10]), { units: "foo" }),
    /units is invalid/
  );
  t.end();
});

test("distance -- integer and floating-point antipodal pairs never return NaN and match pi*R within 1e-9 km", (t) => {
  const halfCircumferenceKm = (Math.PI * earthRadius) / 1000;

  // Integer and float antipodal pairs (including pairs that produce NaN on un-clamped Haversine)
  const antipodes: Array<[[number, number], [number, number]]> = [
    [
      [-180, -58],
      [0, 58],
    ],
    [
      [0, 8],
      [180, -8],
    ],
    [
      [-180, 8],
      [0, -8],
    ],
    [
      [-73, 40],
      [107, -40],
    ],
    [
      [35.123456, 42.654321],
      [-144.876544, -42.654321],
    ],
    [
      [0, 90],
      [0, -90],
    ],
    [
      [0, 0],
      [180, 0],
    ],
  ];

  for (const [p1, p2] of antipodes) {
    const dKm = distance(point(p1), point(p2));
    t.true(
      Number.isFinite(dKm) && Math.abs(dKm - halfCircumferenceKm) < 1e-9,
      `antipodes ${JSON.stringify(p1)} -> ${JSON.stringify(p2)} match pi*R within 1e-9 km (got ${dKm}, expected ${halfCircumferenceKm})`
    );
    const dRad = distance(point(p1), point(p2), { units: "radians" });
    t.true(
      Number.isFinite(dRad) && Math.abs(dRad - Math.PI) < 1e-12,
      `antipodes ${JSON.stringify(p1)} -> ${JSON.stringify(p2)} match pi rad within 1e-12 (got ${dRad})`
    );
  }

  // Near-antipodal pair (1e-12 deg offset from exact antipode)
  const dNear = distance(point([10, 20]), point([-170 + 1e-12, -20]));
  t.true(
    Number.isFinite(dNear) && Math.abs(dNear - halfCircumferenceKm) < 1e-6,
    `near-antipodal pair (1e-12 deg offset) is finite and accurate (got ${dNear})`
  );

  // NaN input must still propagate NaN
  t.true(
    Number.isNaN(distance([Number.NaN, 0], [0, 0])),
    "NaN coordinate still propagates NaN"
  );

  t.end();
});

test("turf-distance -- options, units, input validation, overflow, and |lat| > 90", (t) => {
  type DistCoord = Parameters<typeof distance>[0];
  type DistOptions = Parameters<typeof distance>[2];

  // D-DIST-1: non-object options throw on both Haversine and Vincenty paths
  for (const [label, badOpt] of [
    ["null", null],
    ["string", "miles"],
    ["array", []],
    ["number", 123],
  ] as const) {
    t.throws(
      () => distance([0, 0], [1, 1], badOpt as unknown as DistOptions),
      /^Error: options must be an object$/,
      `Haversine rejects ${label} options`
    );
    t.throws(
      () => distance([0, 0], [180, 0], badOpt as unknown as DistOptions),
      /^Error: options must be an object$/,
      `Vincenty rejects ${label} options`
    );
  }

  // D-DIST-2: prototype-key, Symbol, and null-prototype units throw clean Error
  for (const key of [
    "toString",
    "constructor",
    "valueOf",
    "hasOwnProperty",
    "__proto__",
  ]) {
    t.throws(
      () => distance([0, 0], [1, 1], { units: key } as unknown as DistOptions),
      new RegExp(`^Error: ${key} units is invalid$`),
      `Haversine rejects prototype unit ${key}`
    );
    t.throws(
      () =>
        distance([0, 0], [180, 0], { units: key } as unknown as DistOptions),
      new RegExp(`^Error: ${key} units is invalid$`),
      `Vincenty rejects prototype unit ${key}`
    );
  }
  for (const [label, badUnit] of [
    ["Symbol", Symbol("km")],
    ["Object.create(null)", Object.create(null)],
  ] as const) {
    for (const [pathName, toPt] of [
      ["Haversine", [1, 1]],
      ["Vincenty", [180, 0]],
    ] as const) {
      let caught: unknown;
      try {
        distance([0, 0], [...toPt], {
          units: badUnit,
        } as unknown as DistOptions);
      } catch (err) {
        caught = err;
      }
      t.ok(
        caught instanceof Error && !(caught instanceof TypeError),
        `${pathName} throws domain Error (not TypeError) for ${label} unit`
      );
      t.ok(
        caught instanceof Error && /units is invalid/.test(caught.message),
        `${pathName} mentions units is invalid for ${label} unit`
      );
    }
  }

  // D-DIST-3: reject non-number coordinates while preserving NaN propagation
  for (const [label, badCoord] of [
    ["null lon", [null, 0]],
    ["null lat", [0, null]],
    ["string coords", ["0", "0"]],
    ["empty Point", { type: "Point", coordinates: [] }],
    ["1D Point", { type: "Point", coordinates: [0] }],
  ] as const) {
    t.throws(
      () => distance(badCoord as unknown as DistCoord, [1, 1]),
      /^Error: coordinates must contain numbers$/,
      `rejects invalid from coordinate (${label})`
    );
    t.throws(
      () => distance([1, 1], badCoord as unknown as DistCoord),
      /^Error: coordinates must contain numbers$/,
      `rejects invalid to coordinate (${label})`
    );
  }
  t.true(
    Number.isNaN(distance([Number.POSITIVE_INFINITY, 0], [0, 0])),
    "Infinity coordinate still returns NaN"
  );

  // D-DIST-3: +/-1e308 subtraction overflow reduces cleanly mod 360
  const dHugeLon = distance([-1e308, 0], [1e308, 0]);
  const dHugeLonRef = distance([-1e308 % 360, 0], [1e308 % 360, 0]);
  t.true(
    Number.isFinite(dHugeLon) && Math.abs(dHugeLon - dHugeLonRef) < 1e-9,
    `huge lon difference does not overflow to NaN (got ${dHugeLon}, ref ${dHugeLonRef})`
  );
  const dHugeLat = distance([0, -1e308], [0, 1e308]);
  const dHugeLatRef = distance([0, -1e308 % 360], [0, 1e308 % 360]);
  t.true(
    Number.isFinite(dHugeLat) && Math.abs(dHugeLat - dHugeLatRef) < 1e-9,
    `huge lat difference does not overflow to NaN (got ${dHugeLat}, ref ${dHugeLatRef})`
  );

  // D-DIST-4: |lat| > 90 pairs with lat1 + lat2 = +/-180 and dLon = 180 never return NaN
  for (const [p1, p2] of [
    [
      [0, 94],
      [180, 86],
    ],
    [
      [0, 95],
      [180, 85],
    ],
    [
      [0, 100],
      [180, 80],
    ],
    [
      [0, -94],
      [180, -86],
    ],
  ] as const) {
    const d = distance([...p1], [...p2]);
    t.true(
      Number.isFinite(d) && d >= 0 && d < 1e-4,
      `${JSON.stringify(p1)} -> ${JSON.stringify(p2)} is finite ~0 (got ${d})`
    );
  }
  let nanCount = 0;
  for (let lat = 91; lat <= 269; lat++) {
    if (!Number.isFinite(distance([0, lat], [180, 180 - lat]))) nanCount++;
    if (!Number.isFinite(distance([0, -lat], [180, -180 + lat]))) nanCount++;
  }
  t.equal(nanCount, 0, "no NaN across swept |lat| > 90 coincident pairs");

  t.end();
});
