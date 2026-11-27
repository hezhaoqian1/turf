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
