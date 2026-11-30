import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { glob } from "glob";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { getCoords } from "@turf/invariant";
import {
  degreesToRadians,
  featureCollection,
  lineString,
  point,
  radiansToLength,
} from "@turf/helpers";
import { truncate } from "@turf/truncate";
import { destination } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

test("turf-destination", (t) => {
  glob.sync(directories.in + "*.geojson").forEach((filepath) => {
    const geojson = loadJsonFileSync(filepath);
    const name = path.parse(filepath).name;
    const base = path.parse(filepath).base;

    // Params
    const properties = geojson.properties || {};
    const bearing = properties.bearing !== undefined ? properties.bearing : 180;
    const dist = properties.dist !== undefined ? properties.dist : 100;
    let testProperties = {};
    if (properties.units !== undefined) {
      testProperties.units = properties.units;
    }
    const dest = truncate(destination(geojson, dist, bearing, testProperties));
    const result = featureCollection([
      geojson,
      dest,
      lineString([getCoords(geojson), getCoords(dest)]),
    ]);

    if (process.env.REGEN) writeJsonFileSync(directories.out + base, result);
    t.deepEqual(result, loadJsonFileSync(directories.out + base), name);
  });
  t.end();
});

test("turf-destination -- pole departure multi-bearing and 3D elevation", (t) => {
  const expectedLat = 81.00679636275461;

  // North pole departures: longitude = lon1 + (180 - bearing) wrapped to [-180, 180]
  const northBearings: Array<[number, number]> = [
    [180, 0],
    [45, 135],
    [-45, -135],
    [0, 180],
  ];
  for (const [bearing, expectedLon] of northBearings) {
    const res = destination(point([0, 90]), 1000, bearing);
    const [lon, lat] = res.geometry.coordinates;
    t.true(
      Math.abs(lon - expectedLon) < 1e-9,
      `north pole bearing ${bearing} -> lon ${expectedLon} (got ${lon})`
    );
    t.true(
      Math.abs(lat - expectedLat) < 1e-9,
      `north pole bearing ${bearing} -> lat ${expectedLat} (got ${lat})`
    );
  }

  // South pole departures: longitude = lon1 + bearing
  const southBearings: Array<[number, number]> = [
    [180, 180],
    [45, 45],
    [-45, -45],
    [0, 0],
  ];
  for (const [bearing, expectedLon] of southBearings) {
    const res = destination(point([0, -90]), 1000, bearing);
    const [lon, lat] = res.geometry.coordinates;
    t.true(
      Math.abs(lon - expectedLon) < 1e-9,
      `south pole bearing ${bearing} -> lon ${expectedLon} (got ${lon})`
    );
    t.true(
      Math.abs(lat + expectedLat) < 1e-9,
      `south pole bearing ${bearing} -> lat ${-expectedLat} (got ${lat})`
    );
  }

  // 3D elevation passthrough from pole
  const elevRes = destination(point([0, 90, 500]), 1000, 180);
  t.equal(
    elevRes.geometry.coordinates.length,
    3,
    "3D coordinate length preserved from pole"
  );
  t.equal(
    elevRes.geometry.coordinates[2],
    500,
    "elevation preserved on pole departure"
  );
  t.true(
    Math.abs(elevRes.geometry.coordinates[0] - 0) < 1e-9,
    "3D pole departure longitude accurate"
  );

  t.end();
});

test("turf-destination -- exact pole arrival does not produce NaN", (t) => {
  // Arriving at south pole where un-clamped sin(lat2) overshoots -1 in IEEE-754
  const southArrival = destination(point([10, 30]), 13343.409628023945, 180);
  const [sLon, sLat] = southArrival.geometry.coordinates;
  t.true(Number.isFinite(sLon), "south pole arrival longitude is finite");
  t.true(
    Number.isFinite(sLat) && Math.abs(sLat + 90) < 1e-9,
    `south pole arrival latitude is -90 (got ${sLat})`
  );

  // Arriving at north pole (-8 deg + 98 deg = +90 deg) where un-clamped sin(lat2) > 1
  const northArrival = destination(point([0, -8]), 98, 0, {
    units: "degrees",
  });
  const [nLon, nLat] = northArrival.geometry.coordinates;
  t.true(Number.isFinite(nLon), "north pole arrival longitude is finite");
  t.true(
    Number.isFinite(nLat) && Math.abs(nLat - 90) < 1e-9,
    `north pole arrival latitude is +90 (got ${nLat})`
  );

  t.end();
});

test("turf-destination -- zero distance at pole preserves coordinates", (t) => {
  const npZero = destination(point([0, 90]), 0, 45);
  t.deepEqual(
    npZero.geometry.coordinates,
    [0, 90],
    "zero distance at north pole keeps [0, 90]"
  );

  const spZero = destination(point([0, -90]), 0, 180);
  t.deepEqual(
    spZero.geometry.coordinates,
    [0, -90],
    "zero distance at south pole keeps [0, -90]"
  );

  t.end();
});

test("turf-destination -- options, units, input validation, and properties cloning", (t) => {
  type DestOrigin = Parameters<typeof destination>[0];
  type DestOptions = Parameters<typeof destination>[3];

  // D-DEST-1: non-object options throw
  for (const [label, badOpt] of [
    ["null", null],
    ["string", "miles"],
    ["array", []],
    ["number", 123],
    ["boolean", true],
  ] as const) {
    t.throws(
      () => destination([0, 0], 100, 90, badOpt as unknown as DestOptions),
      /^Error: options must be an object$/,
      `rejects ${label} options`
    );
  }

  // D-DEST-2: prototype-key, Symbol, and null-prototype units throw clean Error
  for (const key of [
    "toString",
    "constructor",
    "valueOf",
    "hasOwnProperty",
    "__proto__",
  ]) {
    t.throws(
      () =>
        destination([0, 0], 100, 90, {
          units: key,
        } as unknown as DestOptions),
      new RegExp(`^Error: ${key} units is invalid$`),
      `rejects prototype unit ${key}`
    );
  }
  for (const [label, badUnit] of [
    ["Symbol", Symbol("km")],
    ["Object.create(null)", Object.create(null)],
  ] as const) {
    let caught: unknown;
    try {
      destination([0, 0], 100, 90, {
        units: badUnit,
      } as unknown as DestOptions);
    } catch (err) {
      caught = err;
    }
    t.ok(
      caught instanceof Error && !(caught instanceof TypeError),
      `throws domain Error (not TypeError) for ${label} unit`
    );
    t.ok(
      caught instanceof Error && /units is invalid/.test(caught.message),
      `mentions units is invalid for ${label} unit`
    );
  }

  // D-DEST-3: non-finite / non-number coordinates, elevation, distance, bearing throw
  for (const [label, badOrigin] of [
    ["3D NaN", [0, 0, Number.NaN]],
    ["3D Infinity", [0, 0, Number.POSITIVE_INFINITY]],
    ["3D -Infinity", [0, 0, Number.NEGATIVE_INFINITY]],
    ["3D string", [0, 0, "bad"]],
    ["3D null", [0, 0, null]],
    ["2D null lon", [null, 0]],
    ["2D null lat", [0, null]],
    ["2D string", ["0", "0"]],
    ["2D NaN", [Number.NaN, 0]],
    ["2D Infinity", [Number.POSITIVE_INFINITY, 0]],
    ["empty Point", { type: "Point", coordinates: [] }],
  ] as const) {
    t.throws(
      () => destination(badOrigin as unknown as DestOrigin, 100, 90),
      /finite numbers/,
      `rejects invalid origin (${label})`
    );
  }
  for (const [label, badVal] of [
    ["null", null],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
    ["string", "100"],
  ] as const) {
    t.throws(
      () => destination([0, 0], badVal as unknown as number, 90),
      /^Error: distance must be a finite number$/,
      `rejects invalid distance (${label})`
    );
    t.throws(
      () => destination([0, 0], 100, badVal as unknown as number),
      /^Error: bearing must be a finite number$/,
      `rejects invalid bearing (${label})`
    );
  }

  // Valid negative distance remains supported (used by @turf/along, @turf/directional-mean, etc.)
  const negDist = destination([0, 0], -100, 90);
  const posOpp = destination([0, 0], 100, -90);
  t.true(
    Math.abs(negDist.geometry.coordinates[0] - posOpp.geometry.coordinates[0]) <
      1e-9,
    "negative distance moves along opposite bearing"
  );

  // D-DEST-4: options.properties is shallow-cloned and validated
  const props = { a: 1 };
  const res = destination([0, 0], 100, 90, { properties: props });
  t.notEqual(res.properties, props, "returned properties is a fresh copy");
  res.properties.a = 999;
  t.equal(props.a, 1, "mutating returned properties does not mutate caller");
  t.deepEqual(
    destination([0, 0], 100, 90, { properties: null }).properties,
    {},
    "properties: null yields empty properties object"
  );
  for (const [label, badProps] of [
    ["string", "bad"],
    ["number", 42],
    ["array", [1, 2]],
    ["boolean", true],
  ] as const) {
    t.throws(
      () =>
        destination([0, 0], 100, 90, {
          properties: badProps,
        } as unknown as DestOptions),
      /^Error: properties must be an object$/,
      `rejects non-object properties (${label})`
    );
  }

  t.end();
});

test("turf-destination -- tiny distances at poles and |lat| > 90 continuity", (t) => {
  // D-DEST-5: no 180-degree azimuth cliff at tiny distances from exact poles
  const tinyDistances = [1e-13, 3.9e-13, 4.0e-13, 1e-12, 1e-11];
  const northCases: Array<[number, number]> = [
    [0, 180],
    [45, 135],
    [-45, -135],
    [180, 0],
  ];
  for (const d of tinyDistances) {
    for (const [brg, expectedLon] of northCases) {
      const [lon, lat] = destination([0, 90], d, brg).geometry.coordinates;
      t.true(
        Math.abs(lon - expectedLon) < 1e-9,
        `north pole d=${d} brg=${brg} -> lon ${expectedLon} (got ${lon})`
      );
      t.true(
        Math.abs(lat - 90) < 1e-9,
        `north pole d=${d} brg=${brg} -> lat ~90 (got ${lat})`
      );
    }
  }

  const southCases: Array<[number, number]> = [
    [0, 0],
    [45, 45],
    [-45, -45],
    [180, 180],
  ];
  for (const d of tinyDistances) {
    for (const [brg, expectedLon] of southCases) {
      const [lon, lat] = destination([0, -90], d, brg).geometry.coordinates;
      t.true(
        Math.abs(lon - expectedLon) < 1e-9,
        `south pole d=${d} brg=${brg} -> lon ${expectedLon} (got ${lon})`
      );
      t.true(
        Math.abs(lat + 90) < 1e-9,
        `south pole d=${d} brg=${brg} -> lat ~-90 (got ${lat})`
      );
    }
  }

  // Zero distance at poles keeps exact coordinates across bearings
  t.deepEqual(
    destination([10, 90], 0, 0).geometry.coordinates,
    [10, 90],
    "zero distance at [10, 90] preserves coordinates"
  );
  t.deepEqual(
    destination([10, -90], 0, 45).geometry.coordinates,
    [10, -90],
    "zero distance at [10, -90] preserves coordinates"
  );

  // D-DEST-6: smooth pole continuity across +-90, exact d=0 non-teleport, and
  // S^2 great-circle roundtrip consistency for |lat1| > 90
  const sphericalDistKm = (a: number[], b: number[]): number => {
    const lon1 = degreesToRadians(a[0]);
    const lat1 = degreesToRadians(a[1]);
    const lon2 = degreesToRadians(b[0]);
    const lat2 = degreesToRadians(b[1]);
    const x1 = Math.cos(lat1) * Math.cos(lon1);
    const y1 = Math.cos(lat1) * Math.sin(lon1);
    const z1 = Math.sin(lat1);
    const x2 = Math.cos(lat2) * Math.cos(lon2);
    const y2 = Math.cos(lat2) * Math.sin(lon2);
    const z2 = Math.sin(lat2);
    const dot = x1 * x2 + y1 * y2 + z1 * z2;
    const cross = Math.hypot(
      y1 * z2 - z1 * y2,
      z1 * x2 - x1 * z2,
      x1 * y2 - y1 * x2
    );
    return radiansToLength(Math.atan2(cross, dot), "kilometers");
  };

  for (const brg of [45, -135, 0, 180]) {
    const nBefore = destination([0, 89.99], 1000, brg).geometry.coordinates;
    const nAt = destination([0, 90], 1000, brg).geometry.coordinates;
    const nAfter = destination([0, 90.01], 1000, brg).geometry.coordinates;
    const nJump = sphericalDistKm(nBefore, nAfter);
    t.true(
      nJump < 3 &&
        sphericalDistKm(nBefore, nAt) < 1.5 &&
        sphericalDistKm(nAt, nAfter) < 1.5,
      `north pole continuity brg=${brg}: 89.99->90->90.01 jump=${nJump.toFixed(4)} km`
    );

    const sBefore = destination([0, -89.99], 1000, brg).geometry.coordinates;
    const sAt = destination([0, -90], 1000, brg).geometry.coordinates;
    const sAfter = destination([0, -90.01], 1000, brg).geometry.coordinates;
    const sJump = sphericalDistKm(sBefore, sAfter);
    t.true(
      sJump < 3 &&
        sphericalDistKm(sBefore, sAt) < 1.5 &&
        sphericalDistKm(sAt, sAfter) < 1.5,
      `south pole continuity brg=${brg}: -89.99->-90->-90.01 jump=${sJump.toFixed(4)} km`
    );
  }

  for (const [origin, expectedLon, expectedLat] of [
    [[0, 180], 180, 0],
    [[10, 180], 190, 0],
    [[0, 95], 180, 85],
    [[0, -95], 180, -85],
  ] as const) {
    const dest = destination([...origin], 0, 45).geometry.coordinates;
    const d0 = sphericalDistKm([...origin], dest);
    t.true(
      d0 < 1e-9 &&
        Math.abs(dest[0] - expectedLon) < 1e-9 &&
        Math.abs(dest[1] - expectedLat) < 1e-9,
      `d=0 at [${origin[0]}, ${origin[1]}] stays at S^2 point [${expectedLon}, ${expectedLat}] (got [${dest[0]}, ${dest[1]}], dist=${d0})`
    );
  }

  for (const lat1 of [91, 95, 100, 180, -91, -95, -100, -180]) {
    for (const [d, brg] of [
      [1000, 45],
      [5000, -120],
    ] as const) {
      const origin: [number, number] = [0, lat1];
      const dest = destination(origin, d, brg).geometry.coordinates;
      const roundtrip = sphericalDistKm(origin, dest);
      t.true(
        Math.abs(roundtrip - d) < 1e-6,
        `lat1=${lat1} d=${d} brg=${brg} roundtrips to ${d} km (got ${roundtrip})`
      );
    }
  }

  t.end();
});
