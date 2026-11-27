import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { area } from "./index.js";
import { polygon } from "@turf/helpers";
import { Feature, Polygon } from "geojson";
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

test("turf-area", (t) => {
  for (const fixture of fixtures) {
    const name = fixture.name;
    const geojson = fixture.geojson;
    const results = Math.round(area(geojson));
    if (process.env.REGEN)
      writeJsonFileSync(directories.out + name + ".json", results);
    t.equal(results, loadJsonFileSync(directories.out + name + ".json"), name);
  }
  t.end();
});

test("turf-area-length-check", (t) => {
  const invalidPoly: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [101.0, 0.0],
        [101.0, 0.5],
        [101.5, 0.5],
      ],
    ],
  };
  const result = area(invalidPoly);
  t.equal(result, 0);

  t.end();
});

test("turf-area-rotation-consistency", (t) => {
  const rotatingPoly = polygon([
    [
      [28.321755510202507, 16.35627490376781],
      [20.424575867090823, 1.7575215418945476],
      [48.254218513706036, 20.42650462625916],
      [36.310934132380964, 14.226760576846956],
      [28.321755510202507, 16.35627490376781],
    ],
  ]);
  const result = area(rotatingPoly);
  const changingPoly = polygon([
    [
      [0.0, 0.0],
      [0.0, 0.0],
      [0.0, 0.0],
      [0.0, 0.0],
      [0.0, 0.0],
    ],
  ]);
  for (let i = 1; i < 5; i++) {
    changingPoly.geometry.coordinates[0][0] =
      rotatingPoly.geometry.coordinates[0][i];
    changingPoly.geometry.coordinates[0][1] =
      rotatingPoly.geometry.coordinates[0][(i + 1) % 4];
    changingPoly.geometry.coordinates[0][2] =
      rotatingPoly.geometry.coordinates[0][(i + 2) % 4];
    changingPoly.geometry.coordinates[0][3] =
      rotatingPoly.geometry.coordinates[0][(i + 3) % 4];
    changingPoly.geometry.coordinates[0][4] =
      rotatingPoly.geometry.coordinates[0][i];

    const curResult = area(changingPoly);
    t.equal(result, curResult);
  }
  t.end();
});

test("turf-area -- Feature(null), oversized hole, unclosed 4+ ring, and antimeridian polygons", (t) => {
  // 1. Feature with null geometry returns 0 without throwing TypeError
  const nullFeat: Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  t.equal(area(nullFeat), 0, "Feature(null) returns 0");

  // 2. Oversized hole larger than outer ring must never return negative area
  const oversizedHole = polygon([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
    [
      [-1, -1],
      [-1, 2],
      [2, 2],
      [2, -1],
      [-1, -1],
    ],
  ]);
  const clampedArea = area(oversizedHole);
  t.true(
    Number.isFinite(clampedArea) && clampedArea >= 0,
    `oversized hole does not produce negative area (got ${clampedArea})`
  );

  // 3. Unclosed 4-point square must not drop the 4th vertex and return half-area
  const closedSq: Polygon = {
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
  };
  const unclosedSq: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
    ],
  };
  const closedArea = area(closedSq);
  const unclosedArea = area(unclosedSq);
  t.true(
    Math.abs(unclosedArea - closedArea) / closedArea < 1e-9,
    `unclosed 4-point square computes full square area (${unclosedArea} vs ${closedArea})`
  );

  // 4. Antimeridian 2-degree rectangle vs shifted [179..181] equivalent (GeographicLib ~2.4730e10 m^2)
  const amRect = polygon([
    [
      [179, 0],
      [-179, 0],
      [-179, 1],
      [179, 1],
      [179, 0],
    ],
  ]);
  const shiftedRect = polygon([
    [
      [179, 0],
      [181, 0],
      [181, 1],
      [179, 1],
      [179, 0],
    ],
  ]);
  const amRectArea = area(amRect);
  const shiftedRectArea = area(shiftedRect);
  t.true(
    Math.abs(amRectArea - shiftedRectArea) / shiftedRectArea < 1e-6,
    `antimeridian 2 deg rect matches shifted [179..181] area (${amRectArea} vs ${shiftedRectArea})`
  );
  t.true(
    Math.abs(amRectArea - 2.4729946634e10) / 2.4729946634e10 < 5e-3,
    `antimeridian 2 deg rect agrees with GeographicLib sphere (${amRectArea})`
  );

  // 5. Antimeridian holed polygon vs shifted [176..184] equivalent (GeographicLib ~5.4417e11 m^2)
  const amHoled = polygon([
    [
      [176, -5],
      [-176, -5],
      [-176, 5],
      [176, 5],
      [176, -5],
    ],
    [
      [177, -3],
      [177, 3],
      [-177, 3],
      [-177, -3],
      [177, -3],
    ],
  ]);
  const shiftedHoled = polygon([
    [
      [176, -5],
      [184, -5],
      [184, 5],
      [176, 5],
      [176, -5],
    ],
    [
      [177, -3],
      [177, 3],
      [183, 3],
      [183, -3],
      [177, -3],
    ],
  ]);
  const amHoledArea = area(amHoled);
  const shiftedHoledArea = area(shiftedHoled);
  t.true(
    Math.abs(amHoledArea - shiftedHoledArea) / shiftedHoledArea < 1e-6,
    `antimeridian holed polygon matches shifted [176..184] area (${amHoledArea} vs ${shiftedHoledArea})`
  );
  t.true(
    Math.abs(amHoledArea - 5.4416951478e11) / 5.4416951478e11 < 5e-3,
    `antimeridian holed polygon agrees with GeographicLib sphere (${amHoledArea})`
  );

  t.end();
});
