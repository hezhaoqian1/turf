import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { glob } from "glob";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { getCoords } from "@turf/invariant";
import { lineString, featureCollection, point } from "@turf/helpers";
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

test("turf-destination -- tiny distances at poles and |lat| > 90 quadrant", (t) => {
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

  // D-DEST-6: |lat1| > 90 preserves pre-cancellation atan2 spherical quadrant
  for (const [lat1, expectedLon] of [
    [91, -40.866415722065256],
    [100, -21.516524447722478],
    [-91, -130.16087082926873],
  ] as const) {
    const [lon] = destination([0, lat1], 1000, 45).geometry.coordinates;
    t.true(
      Math.abs(lon - expectedLon) < 1e-9,
      `lat1=${lat1} matches spherical quadrant (got ${lon}, expected ${expectedLon})`
    );
  }
  const zeroAt180 = destination([10, 180], 0, 45).geometry.coordinates;
  t.true(
    Math.abs(zeroAt180[0] - 10) < 1e-12,
    `zero distance at lat1=180 preserves longitude (got ${zeroAt180[0]})`
  );

  t.end();
});
