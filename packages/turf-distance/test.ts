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
