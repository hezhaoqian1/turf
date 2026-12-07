import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { circle } from "@turf/circle";
import { truncate } from "@turf/truncate";
import { check } from "@placemarkio/check-geojson";
import { featureCollection, Units } from "@turf/helpers";
import { intersect } from "@turf/intersect";
import { area } from "@turf/area";
import { ellipse } from "./index.js";
import fs from "fs";
import type { Position, GeoJsonProperties } from "geojson";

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

test("turf-ellipse", (t) => {
  fixtures.forEach((fixture) => {
    console.log(fixture.filename);
    const filename = fixture.filename;
    const name = fixture.name;
    const geojson = fixture.geojson;
    const center = geojson.geometry.coordinates;
    let { xSemiAxis, ySemiAxis, steps, angle, units, accuracy } =
      geojson.properties;
    angle = angle || 0;
    const options = {
      steps: steps,
      angle: angle,
      units: units,
      accuracy: accuracy,
    };
    const maxAxis = Math.max(xSemiAxis, ySemiAxis);

    const results = featureCollection([
      geojson,
      truncate(colorize(circle(center, maxAxis, options), "#F00")),
      truncate(
        colorize(ellipse(center, xSemiAxis, ySemiAxis, options), "#00F")
      ),
      truncate(
        colorize(
          ellipse(center, xSemiAxis, ySemiAxis, {
            steps,
            angle: angle + 90,
            units,
            accuracy: accuracy,
          }),
          "#0F0"
        )
      ),
    ]);

    // Save to file
    const out = path.join(directories.out, filename);
    if (process.env.REGEN) writeJsonFileSync(out, results);
    t.deepEqual(results, loadJsonFileSync(out), name);
  });
  t.end();
});

test("turf-ellipse -- circle consistency", (t) => {
  const ellipseGeom = truncate(ellipse([0, 60], 2000, 2000, { steps: 300 }));
  const circleGeom = truncate(circle([0, 60], 2000, { steps: 300 }));
  const intersectionGeom = intersect(
    featureCollection([ellipseGeom, circleGeom])
  );
  const areaIntersection =
    intersectionGeom != null ? area(intersectionGeom.geometry) : 0;
  const areaCircle = circleGeom != null ? area(circleGeom.geometry) : 0;
  t.true(
    Math.abs(areaIntersection - areaCircle) / areaCircle < 0.00001,
    "both areas are equal"
  );
  t.end();
});

test("turf-ellipse -- rotation consistency", (t) => {
  const ellipseGeom = ellipse([0, 60], 2000, 2000, { angle: 0 });
  const ellipseTurnedGeom = ellipse([0, 60], 2000, 2000, { angle: 90 });
  const intersectionGeom = intersect(
    featureCollection([ellipseGeom, ellipseTurnedGeom])
  );
  const areaIntersection =
    intersectionGeom != null ? area(intersectionGeom.geometry) : 0;
  const areaEllipse = ellipseGeom != null ? area(ellipseGeom.geometry) : 0;
  t.true(
    Math.abs(areaIntersection - areaEllipse) / areaEllipse < 0.00001,
    "both areas are equal"
  );
  t.end();
});

test("turf-ellipse -- with coordinates", (t) => {
  t.assert(ellipse([-100, 75], 5, 1));
  t.end();
});

test("turf-ellipse -- validate geojson", (t) => {
  const E = ellipse([0, 0], 10, 20);
  try {
    check(JSON.stringify(E));
    t.pass();
  } catch (e) {
    t.fail(e.message);
  }
  t.end();
});

function signedArea(ring: Position[]): number {
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return s / 2;
}

function assertValidRings(
  t: test.Test,
  rings: Position[][],
  label: string,
  expectedDim = 2
): void {
  t.true(rings.length >= 1, `${label}: has exterior ring`);
  t.true(signedArea(rings[0]) < 0, `${label}: exterior ring is CW`);
  for (let r = 1; r < rings.length; r++) {
    t.true(signedArea(rings[r]) > 0, `${label}: hole ${r} is CCW`);
  }
  for (const ring of rings) {
    t.true(ring.length >= 4, `${label}: ring has >= 4 positions`);
    t.notEqual(
      ring[0],
      ring[ring.length - 1],
      `${label}: closing vertex unaliased`
    );
    t.deepEqual(ring[0], ring[ring.length - 1], `${label}: ring closed`);
    let maxDLon = 0;
    let consecDups = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i];
      const b = ring[i + 1];
      if (a[0] === b[0] && a[1] === b[1]) consecDups++;
      maxDLon = Math.max(maxDLon, Math.abs(b[0] - a[0]));
    }
    t.equal(consecDups, 0, `${label}: no consecutive duplicate vertices`);
    t.true(maxDLon <= 180, `${label}: max_dlon <= 180 (${maxDLon})`);
    t.true(
      ring.every(
        (p) =>
          p.length === expectedDim &&
          p.every(Number.isFinite) &&
          Math.abs(p[1]) <= 90
      ),
      `${label}: finite ${expectedDim}D coords with |lat| <= 90`
    );
  }
}

test("turf-ellipse -- polar and pole-enclosing caps", (t) => {
  const cases: Array<{
    name: string;
    center: Position;
    a: number;
    b: number;
    opts?: Parameters<typeof ellipse>[3];
    expKm2?: number;
  }> = [
    {
      name: "north pole circle",
      center: [0, 90],
      a: 500,
      b: 500,
      expKm2: area(circle([0, 90], 500, { steps: 64 })) / 1e6,
    },
    {
      name: "north pole ellipse",
      center: [0, 90],
      a: 500,
      b: 200,
      expKm2: 314065.8,
    },
    {
      name: "south pole ellipse",
      center: [0, -90],
      a: 500,
      b: 200,
      expKm2: 314065.8,
    },
    {
      name: "north pole rotated 45",
      center: [0, 90],
      a: 500,
      b: 200,
      opts: { angle: 45 },
      expKm2: 314065.8,
    },
    {
      name: "enclosing NP 89",
      center: [0, 89],
      a: 500,
      b: 200,
      expKm2: 314065.8,
    },
    {
      name: "enclosing NP 89 rot 90",
      center: [0, 89],
      a: 500,
      b: 200,
      opts: { angle: 90 },
      expKm2: 314065.8,
    },
    {
      name: "enclosing SP -89 rot 90",
      center: [-175, -89],
      a: 500,
      b: 200,
      opts: { angle: 90 },
      expKm2: 314065.8,
    },
    {
      name: "super-hemispherical NP cap",
      center: [0, 90],
      a: 12000,
      b: 12000,
      expKm2: 333497120.3,
    },
    {
      name: "exact NP tangent",
      center: [0, 85],
      a: 10,
      b: 5,
      opts: { units: "degrees" },
      expKm2: 1939107.8,
    },
    {
      name: "near-tangent NP +1e-11 deg",
      center: [0, 85],
      a: 10,
      b: 5 + 1e-11,
      opts: { units: "degrees" },
      expKm2: 1939107.8,
    },
    {
      name: "non-monotonic 1-pole",
      center: [-58.83, -73.31],
      a: 18.22,
      b: 151.85,
      opts: { angle: 108.67, units: "degrees" },
    },
    {
      name: "coarse polar steps=4",
      center: [-42.63, -80.21],
      a: 178.13,
      b: 116.21,
      opts: { angle: 116.68, steps: 4, units: "degrees" },
    },
  ];
  for (const tc of cases) {
    const out = ellipse(tc.center, tc.a, tc.b, tc.opts);
    assertValidRings(t, out.geometry.coordinates, tc.name);
    if (tc.expKm2 !== undefined) {
      const gotKm2 = area(out) / 1e6;
      const rel = Math.abs(gotKm2 - tc.expKm2) / tc.expKm2;
      t.true(
        rel < 0.01,
        `${tc.name}: area within 1% (${gotKm2} vs ${tc.expKm2})`
      );
    }
  }
  const out3d = ellipse([0, 90, 100], 500, 200);
  assertValidRings(t, out3d.geometry.coordinates, "polar 3d", 3);
  t.true(
    out3d.geometry.coordinates[0].every((p) => p[2] === 100),
    "polar 3d preserves elevation"
  );
  t.end();
});

test("turf-ellipse -- dual-pole enclosing", (t) => {
  const e1 = ellipse([0, 0], 5000, 12000, { steps: 64 });
  assertValidRings(t, e1.geometry.coordinates, "dual 5000x12000");
  t.equal(e1.geometry.coordinates.length, 1, "dual 5000x12000 single ring");
  t.true(
    Math.abs(area(e1) / 1e6 - 158484234.4) / 158484234.4 < 0.01,
    "dual 5000x12000 spherical area accurate (not complement)"
  );

  const e2 = ellipse([0, 0], 15000, 12000, { steps: 64 });
  assertValidRings(t, e2.geometry.coordinates, "dual 15000x12000");
  t.equal(e2.geometry.coordinates.length, 1, "dual 15000x12000 single ring");
  t.true(
    Math.abs(area(e2) / 1e6 - 381844769.2) / 381844769.2 < 0.01,
    "dual 15000x12000 spherical area accurate (not complement)"
  );

  const e3 = ellipse([180, 0], 5000, 12000, { steps: 64 });
  assertValidRings(t, e3.geometry.coordinates, "dual 180 world+hole");
  t.equal(e3.geometry.coordinates.length, 2, "dual 180 uses world + hole");
  t.true(
    Math.abs(area(e3) / 1e6 - 158484234.4) / 158484234.4 < 0.01,
    "dual 180 spherical area matches lon=0"
  );

  const e4 = ellipse([0, 0, 250], 15000, 12000, { steps: 64 });
  assertValidRings(t, e4.geometry.coordinates, "dual 3d", 3);

  const e5 = ellipse([-18.9, -18.52], 130.28, 175.97, {
    angle: 107.24,
    units: "degrees",
  });
  assertValidRings(t, e5.geometry.coordinates, "dual 4-crossing fallback");
  t.true(
    Math.abs(area(e5) / 1e6 - 468423229.3) / 468423229.3 < 0.01,
    "dual 4-crossing fallback area accurate (not collapsed)"
  );

  // Shifted dual-pole world+hole where lo in (-360, -256) used to overshoot 180 by 1 ULP
  const e6Km = ellipse([10.4, 33], 19570, 13566, { angle: 30 });
  assertValidRings(t, e6Km.geometry.coordinates, "dual shifted [10.4,33] km");
  t.true(
    Math.abs(area(e6Km) / 1e6 - 453278888.8) / 453278888.8 < 0.01,
    "dual shifted [10.4,33] km area accurate (~453.6M km2)"
  );
  const kmToDeg = 180 / Math.PI / 6371.0088;
  const e6Deg = ellipse([10.4, 33], 19570 * kmToDeg, 13566 * kmToDeg, {
    angle: 30,
    units: "degrees",
  });
  assertValidRings(t, e6Deg.geometry.coordinates, "dual shifted [10.4,33] deg");
  t.true(
    Math.abs(area(e6Deg) / 1e6 - 453278888.8) / 453278888.8 < 0.01,
    "dual shifted [10.4,33] deg area accurate (~453.6M km2)"
  );

  // Shifted single-pole caps with lo in (-360, -256) stay strictly <= 180 deg/edge
  for (const lat of [-73.31, 73.31]) {
    const sp = ellipse([10.4, lat], 18.22, 151.85, {
      angle: 108.67,
      units: "degrees",
    });
    assertValidRings(t, sp.geometry.coordinates, `single-pole shifted ${lat}`);
  }
  t.end();
});

function hasSelfIntersection(ring: Position[]): boolean {
  const n = ring.length - 1;
  const cross = (o: Position, a: Position, b: Position) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const onSeg = (a: Position, b: Position, p: Position) =>
    p[0] >= Math.min(a[0], b[0]) &&
    p[0] <= Math.max(a[0], b[0]) &&
    p[1] >= Math.min(a[1], b[1]) &&
    p[1] <= Math.max(a[1], b[1]);
  for (let i = 0; i < n; i++) {
    const a1 = ring[i];
    const a2 = ring[i + 1];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b1 = ring[j];
      const b2 = ring[j + 1];
      const d1 = cross(a1, a2, b1);
      const d2 = cross(a1, a2, b2);
      const d3 = cross(b1, b2, a1);
      const d4 = cross(b1, b2, a2);
      if (d1 * d2 < 0 && d3 * d4 < 0) return true;
      if (d1 === 0 && onSeg(a1, a2, b1)) return true;
      if (d2 === 0 && onSeg(a1, a2, b2)) return true;
      if (d3 === 0 && onSeg(b1, b2, a1)) return true;
      if (d4 === 0 && onSeg(b1, b2, a2)) return true;
    }
  }
  return false;
}

test("turf-ellipse -- +-360 unwrap and near-pole narrow subdivision", (t) => {
  const unwrapCases: Array<{
    name: string;
    center: Position;
    a: number;
    b: number;
    opts?: Parameters<typeof ellipse>[3];
    expKm2: number;
  }> = [
    {
      name: "pivot crossing +360",
      center: [170, 40],
      a: 500,
      b: 200,
      opts: { angle: -189, pivot: [0, 90] },
      expKm2: 314065.8,
    },
    {
      name: "pivot crossing -360 deg",
      center: [0, -37],
      a: 11,
      b: 22,
      opts: { angle: 160, pivot: [-180, 10], units: "degrees" },
      expKm2: 9328262.6,
    },
    {
      name: "direct center lon=359",
      center: [359, 0],
      a: 500,
      b: 200,
      expKm2: 314065.8,
    },
    {
      name: "direct center lon=-359",
      center: [-359, 0],
      a: 500,
      b: 200,
      expKm2: 314065.8,
    },
  ];
  for (const tc of unwrapCases) {
    const out = ellipse(tc.center, tc.a, tc.b, tc.opts);
    const ring = out.geometry.coordinates[0];
    assertValidRings(t, out.geometry.coordinates, tc.name);
    let maxDLon = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      maxDLon = Math.max(maxDLon, Math.abs(ring[i + 1][0] - ring[i][0]));
    }
    t.true(maxDLon <= 2, `${tc.name}: max_dlon <= 2 (${maxDLon})`);
    t.false(hasSelfIntersection(ring), `${tc.name}: no self-intersection`);
    const gotKm2 = area(out) / 1e6;
    t.true(
      Math.abs(gotKm2 - tc.expKm2) / tc.expKm2 < 0.01,
      `${tc.name}: area within 1% (${gotKm2} vs ${tc.expKm2})`
    );
  }

  const nearPoleCases: Array<{
    name: string;
    center: Position;
    a: number;
    b: number;
    opts: Parameters<typeof ellipse>[3];
  }> = [
    {
      name: "near-pole narrow 89.9 1000x10",
      center: [0, 89.9],
      a: 1000,
      b: 10,
      opts: { angle: 15 },
    },
    {
      name: "near-pole narrow 89.5 5000x50",
      center: [0, 89.5],
      a: 5000,
      b: 50,
      opts: { angle: 15 },
    },
    {
      name: "near-pole narrow 89.9 10x0.095 deg",
      center: [0, 89.9],
      a: 10,
      b: 0.095,
      opts: { angle: 15, units: "degrees" },
    },
  ];
  for (const tc of nearPoleCases) {
    const out = ellipse(tc.center, tc.a, tc.b, tc.opts);
    const ring = out.geometry.coordinates[0];
    assertValidRings(t, out.geometry.coordinates, tc.name);
    t.false(hasSelfIntersection(ring), `${tc.name}: no self-intersection`);
    t.true(area(out) > 0, `${tc.name}: positive area`);
  }
  t.end();
});

test("turf-ellipse -- strict input validation", (t) => {
  // Semi-axes
  t.throws(() => ellipse([0, 0], -5, 2), "negative xSemiAxis");
  t.throws(() => ellipse([0, 0], 2, -5), "negative ySemiAxis");
  t.throws(() => ellipse([0, 0], -5, -2), "both semi-axes negative");
  t.throws(() => ellipse([0, 0], 0, 2), "zero xSemiAxis");
  t.throws(() => ellipse([0, 0], 2, 0), "zero ySemiAxis");
  t.throws(() => ellipse([0, 0], NaN, 2), "NaN xSemiAxis");
  t.throws(() => ellipse([0, 0], 2, Infinity), "Infinity ySemiAxis");
  t.throws(
    () => ellipse([0, 0], "5" as unknown as number, 2),
    "string xSemiAxis"
  );
  t.throws(() => ellipse([0, 0], 25000, 5000), "oversized axis >= pi*R");
  t.throws(
    () => ellipse([0, 0], 180, 10, { units: "degrees" }),
    "oversized axis 180 deg"
  );
  t.throws(
    () => ellipse([0, 0], Math.PI, 1, { units: "radians" }),
    "oversized axis pi rad"
  );

  // Steps
  t.throws(() => ellipse([0, 0], 5, 2, { steps: Infinity }), "steps Infinity");
  t.throws(() => ellipse([0, 0], 5, 2, { steps: -8 }), "steps negative");
  t.throws(() => ellipse([0, 0], 5, 2, { steps: 0 }), "steps zero");
  t.throws(() => ellipse([0, 0], 5, 2, { steps: 2 }), "steps < 3");
  t.throws(() => ellipse([0, 0], 5, 2, { steps: 4.5 }), "steps fractional");
  t.throws(() => ellipse([0, 0], 5, 2, { steps: 1_000_001 }), "steps > 1e6");
  t.throws(() => ellipse([0, 0], 5, 2, { steps: NaN }), "steps NaN");
  t.throws(
    () => ellipse([0, 0], 5, 2, { steps: null as unknown as number }),
    "steps null"
  );
  t.throws(
    () => ellipse([0, 0], 5, 2, { steps: "16" as unknown as number }),
    "steps string"
  );

  // Angle, center, pivot, units, options, properties
  t.throws(() => ellipse([0, 0], 5, 2, { angle: NaN }), "angle NaN");
  t.throws(() => ellipse([0, 0], 5, 2, { angle: Infinity }), "angle Infinity");
  t.throws(
    () => ellipse([0, 0], 5, 2, { angle: "45" as unknown as number }),
    "angle string"
  );
  t.throws(() => ellipse([0, 91], 5, 2), "center lat > 90");
  t.throws(() => ellipse([0, -91], 5, 2), "center lat < -90");
  t.throws(() => ellipse([NaN, 0], 5, 2), "center NaN");
  t.throws(() => ellipse([0, Infinity], 5, 2), "center Infinity");
  t.throws(() => ellipse([0, 0, NaN], 5, 2), "center z NaN");
  t.throws(
    () => ellipse([0, 0], 5, 2, { angle: 30, pivot: [0, 95] }),
    "pivot lat > 90"
  );
  t.throws(
    () => ellipse([0, 0], 5, 2, { units: "parsecs" as Units }),
    "invalid units"
  );
  t.throws(
    () =>
      ellipse([0, 0], 5, 2, null as unknown as Parameters<typeof ellipse>[3]),
    "options null"
  );
  t.throws(
    () => ellipse([0, 0], 5, 2, [] as unknown as Parameters<typeof ellipse>[3]),
    "options array"
  );
  t.throws(
    () => ellipse([0, 0], 5, 2, 42 as unknown as Parameters<typeof ellipse>[3]),
    "options primitive"
  );
  t.throws(
    () =>
      ellipse([0, 0], 5, 2, {
        properties: [] as unknown as GeoJsonProperties,
      }),
    "properties array"
  );
  t.throws(
    () =>
      ellipse([0, 0], 5, 2, {
        properties: "bad" as unknown as GeoJsonProperties,
      }),
    "properties primitive"
  );
  t.deepEqual(
    ellipse([0, 0], 5, 2, { properties: null }).properties,
    {},
    "properties null yields empty object"
  );
  t.end();
});

test("turf-ellipse -- properties cloning, non-aliasing, high eccentricity", (t) => {
  const inputProps = { name: "orig" };
  const center = [-75, 40];
  const out = ellipse(center, 5, 2, { properties: inputProps });
  if (out.properties) out.properties.name = "mutated";
  t.equal(inputProps.name, "orig", "options.properties is shallow-cloned");
  t.deepEqual(center, [-75, 40], "center is not mutated");
  const ring = out.geometry.coordinates[0];
  t.notEqual(ring[0], ring[ring.length - 1], "closing vertex is unaliased");
  t.deepEqual(ring[0], ring[ring.length - 1], "ring is properly closed");

  const bare = ellipse([-75, 40], 5, 2);
  t.equal(bare.geometry.type, "Polygon", "optional options omitted works");

  const hiEcc = ellipse([0, 0], 1e-14, 100);
  const maxLat = Math.max(...hiEcc.geometry.coordinates[0].map((p) => p[1]));
  const expectedDeg = (100 / 6371.0088) * (180 / Math.PI);
  t.true(
    Math.abs(maxLat - expectedDeg) < 1e-9,
    "extreme eccentricity preserves semi-major axis"
  );
  t.end();
});

function colorize(feature, color) {
  color = color || "#F00";
  feature.properties["stroke-width"] = 6;
  feature.properties.stroke = color;
  feature.properties.fill = color;
  feature.properties["fill-opacity"] = 0;
  return feature;
}
