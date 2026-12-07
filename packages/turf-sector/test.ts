import test from "tape";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { truncate } from "@turf/truncate";
import { coordEach } from "@turf/meta";
import { earthRadius, featureCollection, point, Position } from "@turf/helpers";
import { sector } from "./index.js";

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

function maxNonPoleDlon(ring: Position[]): number {
  let max = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    if (Math.abs(ring[i][1]) === 90 && Math.abs(ring[i + 1][1]) === 90)
      continue;
    const d = Math.abs(ring[i + 1][0] - ring[i][0]);
    if (d > max) max = d;
  }
  return max;
}

function pointInRing(pt: [number, number], ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const onSeg =
      Math.abs((xj - xi) * (pt[1] - yi) - (yj - yi) * (pt[0] - xi)) < 1e-12 &&
      pt[0] >= Math.min(xi, xj) - 1e-12 &&
      pt[0] <= Math.max(xi, xj) + 1e-12 &&
      pt[1] >= Math.min(yi, yj) - 1e-12 &&
      pt[1] <= Math.max(yi, yj) + 1e-12;
    if (onSeg) return true;
    const intersect =
      yi > pt[1] !== yj > pt[1] &&
      pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

test("turf-sector", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    const { radius, bearing1, bearing2 } = geojson.properties;
    const sectored = colorize(
      truncate(sector(geojson, radius, bearing1, bearing2))
    );
    const results = featureCollection([geojson, sectored]);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEquals(results, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

test("turf-sector -- coordinate cloning and 3D/4D homogeneity", (t) => {
  const center = point([10, 20], { tag: "orig" });
  const sec = sector(center, 5, 20, 60);
  const ring = sec.geometry.coordinates[0];
  t.notEqual(
    ring[0],
    center.geometry.coordinates,
    "ring[0] does not alias center"
  );
  t.notEqual(
    ring[ring.length - 1],
    center.geometry.coordinates,
    "ring[last] does not alias center"
  );
  t.notEqual(ring[0], ring[ring.length - 1], "ring[0] !== ring[last]");

  // Simulate in-place coordinate transformation (e.g. toMercator/transformTranslate)
  coordEach(sec, (coord) => {
    coord[0] += 100;
    coord[1] += 10;
  });
  t.deepEqual(center.geometry.coordinates, [10, 20], "caller center unmutated");
  t.deepEqual(ring[0], [110, 30], "ring[0] transformed exactly once");
  t.deepEqual(ring[ring.length - 1], [110, 30], "ring[last] transformed once");

  for (const [label, c, r] of [
    ["normal", [10, 20, 500, 99], 5],
    ["polar-center", [0, 90, 500, 99], 500],
    ["pole-crossing", [0, 89, 500, 99], 500],
    ["large-radius", [0, 0, 500, 99], 15000],
  ] as Array<[string, number[], number]>) {
    const out = sector(c, r, 330, 30);
    const r0 = out.geometry.coordinates[0];
    t.ok(
      r0.every((p) => p.length === 3 && p[2] === 500),
      `4D ${label} produces homogeneous 3D coordinates`
    );
    t.notEqual(r0[0], r0[r0.length - 1], `${label} ring ends distinct`);
  }
  t.end();
});

test("turf-sector -- properties cloning and 360 consistency", (t) => {
  const props = { color: "red" };
  const sOpt = sector(point([10, 20], { name: "radar1" }), 5, 20, 60, {
    properties: props,
  });
  t.deepEqual(sOpt.properties, { color: "red" });
  t.notEqual(sOpt.properties, props, "options.properties is shallow-cloned");

  const cp = point([10, 20], { name: "radar1" });
  const sPart = sector(cp, 5, 20, 60);
  const sFull = sector(cp, 5, 0, 360);
  t.deepEqual(
    sPart.properties,
    { name: "radar1" },
    "inherits Feature properties"
  );
  t.deepEqual(sPart.properties, sFull.properties, "matches 360 branch");
  t.notEqual(sPart.properties, cp.properties, "center.properties is cloned");

  const sNull = sector(cp, 5, 20, 60, { properties: null });
  t.deepEqual(sNull.properties, {}, "properties: null yields empty object");
  t.end();
});

test("turf-sector -- tiny negative bearings wrap cleanly to 0", (t) => {
  for (const eps of [-1e-17, -1e-16, -1e-15, -1e-14, -2.8e-14, -0]) {
    for (const [b1, b2] of [
      [0, eps],
      [360, eps],
      [eps, 0],
    ]) {
      const s = sector([0, 0], 100, b1, b2);
      const ring = s.geometry.coordinates[0];
      t.equal(ring.length, 65, `(${b1}, ${b2}) delegates to 64-step circle`);
      t.deepEqual(ring[0], ring[ring.length - 1], "circle ring closed");
    }
  }
  const sA = sector([0, 0], 100, -1e-15, 90);
  const sB = sector([0, 0], 100, 90, -1e-15);
  t.equal(sA.geometry.coordinates[0].length, 67, "(-1e-15, 90) partial sector");
  t.equal(sB.geometry.coordinates[0].length, 67, "(90, -1e-15) partial sector");
  // Positive tiny spans must retain full float64 precision (no +360 ULP collapse)
  const sTiny0 = sector([0, 0], 100, 0, 2e-14);
  const sTiny180 = sector([0, 0], 100, 180, 180 + 2.842170943040401e-14);
  t.equal(
    sTiny0.geometry.coordinates[0].length,
    67,
    "(0, 2e-14) stays partial sector"
  );
  t.equal(
    sTiny180.geometry.coordinates[0].length,
    67,
    "(180, 180 + 2.84e-14) stays partial sector"
  );
  t.end();
});

test("turf-sector -- polar centers, pole crossings, and >hemisphere radii", (t) => {
  const cases: Array<
    [string, Position, number, number, number, Record<string, unknown>?]
  > = [
    ["pole-N-0-90", [0, 90], 500, 0, 90],
    ["pole-N-350-10", [0, 90], 500, 350, 10],
    ["pole-N-0-359", [0, 90], 500, 0, 359],
    ["pole-N-180-179", [0, 90], 500, 180, 179],
    ["pole-N-lon120-350-10", [120, 90], 500, 350, 10],
    ["pole-S-170-190", [0, -90], 500, 170, 190],
    ["pole-S-0-359", [0, -90], 500, 0, 359],
    ["near-pole-N89-330-30", [0, 89], 500, 330, 30],
    ["near-pole-N89-0-180", [0, 89], 500, 0, 180],
    ["near-pole-N89-180-0", [0, 89], 500, 180, 0],
    ["near-pole-N89-0-359", [0, 89], 500, 0, 359],
    ["near-pole-N89-180-179", [0, 89], 500, 180, 179],
    ["near-pole-N89-lon170", [170, 89], 500, 330, 30],
    ["near-pole-S89-150-210", [0, -89], 500, 150, 210],
    ["near-pole-S89-0-180", [0, -89], 500, 0, 180],
    ["near-pole-S89-0-359", [0, -89], 500, 0, 359],
    ["touch-pole-N89-1deg", [0, 89], 1, 330, 30, { units: "degrees" }],
    ["hemi-eq-90deg", [0, 0], 90, 330, 30, { units: "degrees" }],
    ["large-r15000-0-359", [0, 0], 15000, 0, 359],
    ["large-r15000-0-90", [0, 0], 15000, 0, 90],
    ["large-r15000-330-30", [0, 0], 15000, 330, 30],
    ["large-r15000-150-210", [0, 0], 15000, 150, 210],
    ["large-r15000-270-269", [0, 0], 15000, 270, 269],
    ["large-lat30-r15000-0-359", [0, 30], 15000, 0, 359],
    ["steps-1-polar-cross", [0, 89], 500, 180, 0, { steps: 1 }],
    ["steps-1-polar-wrap", [0, 89], 500, 180, 179, { steps: 1 }],
    ["south-ulp-151.8-208.2", [0, -89], 500, 151.8, 208.2],
    ["south-ulp-100.3-259.7", [0, -89], 500, 100.3, 259.7],
    ["large-ulp-100.3-259.7", [0, 0], 15000, 100.3, 259.7],
    ["north-ulp-348.675-79.275", [0, 89], 500, 348.675, 79.275],
  ];
  for (const [name, c, r, b1, b2, opt] of cases) {
    const out = sector(c, r, b1, b2, opt);
    const ring = out.geometry.coordinates[0];
    t.ok(ring.length >= 4, `${name}: >= 4 vertices`);
    t.deepEqual(ring[0], ring[ring.length - 1], `${name}: closed`);
    t.ok(
      ring.every(
        (p, i) => i === 0 || p[0] !== ring[i - 1][0] || p[1] !== ring[i - 1][1]
      ),
      `${name}: no consecutive duplicate vertices`
    );
    t.ok(
      ring.every((p) => p.every(Number.isFinite) && Math.abs(p[1]) <= 90),
      `${name}: finite coords in [-90, 90]`
    );
    t.ok(
      maxNonPoleDlon(ring) < 180,
      `${name}: no >=180 non-pole seam jump (${maxNonPoleDlon(ring).toFixed(2)})`
    );
  }

  // Verify no [0, +-90] spike adjacent to arc vertices on ULP-near-meridian sectors
  const hasPoleSpike = (ring: Position[], poleLat: number): boolean =>
    ring.some(
      (p, i) =>
        p[0] === 0 &&
        p[1] === poleLat &&
        ((i > 0 && ring[i - 1][1] !== poleLat) ||
          (i + 1 < ring.length && ring[i + 1][1] !== poleLat))
    );
  const s151 = sector([0, -89], 500, 151.8, 208.2).geometry.coordinates[0];
  t.equal(hasPoleSpike(s151, -90), false, "S89 151.8..208.2 no [0, -90] spike");
  t.equal(
    pointInRing([-90, -88.25], s151),
    false,
    "S89 151.8..208.2 [-90, -88.25] outside"
  );
  t.equal(
    hasPoleSpike(
      sector([0, -89], 500, 100.3, 259.7).geometry.coordinates[0],
      -90
    ),
    false,
    "S89 100.3..259.7 no [0, -90] spike"
  );
  t.equal(
    hasPoleSpike(
      sector([0, 0], 15000, 100.3, 259.7).geometry.coordinates[0],
      -90
    ),
    false,
    "EQ 15000 100.3..259.7 no [0, -90] spike"
  );
  t.equal(
    hasPoleSpike(
      sector([0, 89], 500, 348.675, 79.275).geometry.coordinates[0],
      90
    ),
    false,
    "N89 348.675..79.275 no [0, 90] spike"
  );

  // Exact-pole ring has no redundant duplicate closing vertex
  const poleNStep1 = sector([0, 90], 500, 0, 90, { steps: 1 }).geometry
    .coordinates[0];
  t.equal(
    poleNStep1.length,
    5,
    "exact-pole steps=1 has 5 vertices (no duplicate closing vertex)"
  );
  t.notEqual(
    poleNStep1[0],
    poleNStep1[poleNStep1.length - 1],
    "exact-pole closing vertex is unaliased"
  );

  // Containment sanity on polar-crossing sectors (previously 100% inverted)
  const n89 = sector([0, 89], 500, 330, 30).geometry.coordinates[0];
  t.equal(pointInRing([0, 89.5], n89), true, "N89 [0, 89.5] inside");
  t.equal(pointInRing([180, 88], n89), true, "N89 [180, 88] inside over pole");
  t.equal(pointInRing([90, 87], n89), false, "N89 [90, 87] outside");
  t.equal(pointInRing([0, 87], n89), false, "N89 [0, 87] outside");

  const s89 = sector([0, -89], 500, 150, 210).geometry.coordinates[0];
  t.equal(pointInRing([0, -89.5], s89), true, "S89 [0, -89.5] inside");
  t.equal(
    pointInRing([180, -88], s89),
    true,
    "S89 [180, -88] inside over pole"
  );
  t.equal(pointInRing([90, -87], s89), false, "S89 [90, -87] outside");
  t.equal(pointInRing([0, -87], s89), false, "S89 [0, -87] outside");

  const poleN = sector([0, 90], 500, 0, 90).geometry.coordinates[0];
  t.equal(pointInRing([135, 87], poleN), true, "poleN 0..90 [135, 87] inside");
  t.equal(pointInRing([45, 87], poleN), false, "poleN 0..90 [45, 87] outside");

  const poleNAm = sector([0, 90], 500, 350, 10);
  t.ok(
    Array.isArray(poleNAm.bbox) && poleNAm.bbox[0] > poleNAm.bbox[2],
    "antimeridian-crossing polar sector sets RFC 7946 AM bbox"
  );
  t.end();
});

function hasCollinearReversal(ring: Position[]): boolean {
  const n = ring.length - 1;
  for (let i = 0; i < n; i++) {
    const a = ring[(i - 1 + n) % n];
    const b = ring[i];
    const c = ring[(i + 1) % n];
    const [ux, uy] = [b[0] - a[0], b[1] - a[1]];
    const [vx, vy] = [c[0] - b[0], c[1] - b[1]];
    if (ux * vy - uy * vx === 0 && ux * vx + uy * vy < 0) return true;
  }
  return false;
}

test("turf-sector -- no collinear seam fold-backs near meridians", (t) => {
  const ulp180 = 2.842170943040401e-14;
  const cases: Array<
    [string, Position, number, number, number, Record<string, unknown>?]
  > = [
    ["eq-17000-0.1-359.9", [0, 0], 17000, 0.1, 359.9],
    ["ant-1025-0.1-359.9", [150, -89], 1025, 0.1, 359.9],
    ["nyc-18000-0.1-359.9", [-74, 40.7], 18000, 0.1, 359.9],
    ["syd-18000-0.4-359.6", [151.2, -33.9], 18000, 0.4, 359.6],
    ["syd0-16150-30.1-329.9", [0, -33.9], 16150, 30.1, 329.9],
    ["lat30-179deg-0.1-359.9", [0, 30], 179, 0.1, 359.9, { units: "degrees" }],
    ["arc-1025-180.1-179.9", [150, 89], 1025, 180.1, 179.9],
    ["dual-eq-17000-90.1-89.9", [0, 0], 17000, 90.1, 89.9],
    ["dual-nyc-18000-270.1-269.9", [-74, 40.7], 18000, 270.1, 269.9],
    [
      "lat-30-179deg-180.1-179.9",
      [0, -30],
      179,
      180.1,
      179.9,
      { units: "degrees" },
    ],
    ["rad-eq-180m-270", [0, 0], 17000, 180 - ulp180, 270],
    ["rad-syd-180m-270", [151.2, -33.9], 18000, 180 - ulp180, 270],
    ["rad-syd-90-180p", [151.2, -33.9], 18000, 90, 180 + ulp180],
    ["tiny-start-0", [0, 0], 17000, 0, 1e-13],
    ["tiny-start-180", [0, 0], 17000, 180, 180 + 1e-13],
    ["tiny-end-180", [0, 0], 17000, 180 - 1e-13, 180],
    ["tiny-end-0", [0, 0], 17000, 360 - 1e-13, 0],
    ["wrap-270-1e-16", [0, 0], 17000, 270, 1e-16],
    ["wrap-270-180p", [0, 0], 17000, 270, 180 + ulp180],
    ["wrap-270-180m", [0, 0], 17000, 270, 180 - ulp180],
    [
      "near-anti-179.999999",
      [0, 0],
      179.999999,
      0.1,
      359.9,
      { units: "degrees" },
    ],
  ];
  for (const [name, c, r, b1, b2, opt] of cases) {
    const ring = sector(c, r, b1, b2, opt).geometry.coordinates[0];
    t.equal(hasCollinearReversal(ring), false, `${name}: no fold-back hairpin`);
    t.ok(
      ring.every(
        (p, i) => i === 0 || p[0] !== ring[i - 1][0] || p[1] !== ring[i - 1][1]
      ),
      `${name}: no consecutive duplicate vertices`
    );
    t.ok(maxNonPoleDlon(ring) < 180, `${name}: no >=180 non-pole seam jump`);
  }

  // Exact-pole tiny span retains valid >=4-vertex ring without throwing
  t.ok(
    sector([150, 90], 500, 0, 1e-16).geometry.coordinates[0].length >= 4,
    "exact-pole tiny span retains >=4 vertices"
  );

  // Symmetric 1-decimal sweep across default & odd/even step counts
  let sweepBad = 0;
  for (const [c, r] of [
    [[-74, 40.7], 18000],
    [[151.2, -33.9], 18000],
  ] as Array<[Position, number]>) {
    for (const steps of [4, 63, 64, 65]) {
      for (let k = 1; k <= 100; k++) {
        const d = k / 10;
        const ring = sector(c, r, d, Number((360 - d).toFixed(1)), { steps })
          .geometry.coordinates[0];
        if (hasCollinearReversal(ring) || maxNonPoleDlon(ring) >= 180)
          sweepBad++;
      }
    }
  }
  t.equal(sweepBad, 0, "800 NYC/Sydney 1-decimal sectors free of fold-backs");
  t.end();
});

test("turf-sector -- input validation parity with circle", (t) => {
  const halfCircKm = (Math.PI * earthRadius) / 1000;
  t.throws(() => sector([0, 0], -5, 20, 60), "negative radius");
  t.throws(() => sector([0, 0], 0, 20, 60), "zero radius");
  t.throws(() => sector([0, 0], NaN, 20, 60), "NaN radius");
  t.throws(() => sector([0, 0], Infinity, 20, 60), "Infinity radius");
  t.throws(() => sector([0, 0], "10" as never, 20, 60), "string radius");
  t.throws(() => sector([0, 0], halfCircKm, 0, 90), "radius >= pi*R partial");
  t.throws(() => sector([0, 0], halfCircKm, 0, 360), "radius >= pi*R full");
  t.throws(
    () => sector([0, 0], 180, 0, 90, { units: "degrees" }),
    "radius >= 180 deg"
  );
  t.throws(() => sector([0, 0], 25000, 0, 90), "radius > half circumference");
  t.throws(() => sector([0, 95], 100, 0, 90), "lat > 90");
  t.throws(() => sector([0, -95], 100, 0, 90), "lat < -90");
  t.throws(() => sector([NaN, 0], 100, 0, 90), "NaN center lon");
  t.throws(() => sector([0, Infinity], 100, 0, 90), "Infinity center lat");
  t.throws(() => sector([0, 0, NaN], 100, 0, 90), "NaN center elev");
  t.throws(() => sector([0, 0], 10, 0, 90, { steps: 0 }), "steps = 0");
  t.throws(() => sector([0, 0], 10, 0, 90, { steps: -5 }), "steps < 0");
  t.throws(() => sector([0, 0], 10, 0, 360, { steps: 1 }), "steps = 1 full");
  t.throws(() => sector([0, 0], 10, 0, 360, { steps: 2 }), "steps = 2 full");
  t.throws(() => sector([0, 0], 10, 0, 90, { steps: 1.5 }), "fractional steps");
  t.throws(() => sector([0, 0], 10, 0, 90, { steps: NaN }), "NaN steps");
  t.throws(() => sector([0, 0], 10, 0, 90, { steps: Infinity }), "Inf steps");
  t.throws(
    () => sector([0, 0], 10, 0, 90, { steps: 1_000_001 }),
    "steps > 1_000_000"
  );
  t.throws(() => sector([0, 0], 100, NaN, 90), "NaN bearing1");
  t.throws(() => sector([0, 0], 100, 0, Infinity), "Infinity bearing2");
  t.throws(
    () => sector([0, 0], 100, "20" as never, "60" as never),
    "string bearings"
  );
  t.throws(() => sector([0, 0], 100, 0, 90, null as never), "options null");
  t.throws(() => sector([0, 0], 100, 0, 90, [] as never), "options array");
  t.throws(() => sector([0, 0], 100, 0, 90, "bad" as never), "options string");
  t.throws(
    () => sector([0, 0], 100, 0, 90, { properties: "bad" as never }),
    "properties primitive"
  );
  t.throws(
    () => sector([0, 0], 100, 0, 90, { properties: [] as never }),
    "properties array"
  );
  t.equal(
    sector([0, 0], 10, 0, 90, { steps: 1 }).geometry.coordinates[0].length,
    4,
    "steps = 1 allowed for partial sector"
  );
  t.equal(
    sector([0, 0], 10, 0, 90, { steps: 2 }).geometry.coordinates[0].length,
    5,
    "steps = 2 allowed for partial sector"
  );
  t.end();
});

function colorize(feature, color = "#FF0", width = 10) {
  feature.properties = {
    stroke: "#000000",
    "stroke-width": width,
    "stroke-opacity": 1,
    fill: color,
    "fill-opacity": 0.8,
  };
  return feature;
}
