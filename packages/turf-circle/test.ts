import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { Feature, GeoJsonProperties, Point, Polygon } from "geojson";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { truncate } from "@turf/truncate";
import { featureCollection, Units } from "@turf/helpers";
import { check } from "@placemarkio/check-geojson";
import { circle } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

interface CircleFixtureProps {
  radius: number;
  steps?: number;
  units?: Units;
}

const fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync<Feature<Point, CircleFixtureProps>>(
      directories.in + filename
    ),
  };
});

test("turf-circle", (t) => {
  fixtures.forEach((fixture) => {
    const filename = fixture.filename;
    const name = fixture.name;
    const geojson = fixture.geojson;
    const properties = geojson.properties || { radius: 0 };
    const radius = properties.radius;
    const steps = properties.steps || 64;
    const units = properties.units;

    const C = truncate(circle(geojson, radius, { steps: steps, units: units }));
    const results = featureCollection<Point | Polygon, CircleFixtureProps>([
      geojson,
      C,
    ]);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEquals(results, loadJsonFileSync(directories.out + filename), name);
  });
  t.end();
});

test("turf-circle -- validate geojson", (t) => {
  const C = circle([0, 0], 100);
  try {
    check(JSON.stringify(C));
    t.pass();
  } catch (e) {
    t.fail(e instanceof Error ? e.message : String(e));
  }
  t.end();
});

// Planar signed area (positive = CCW, negative = CW).
function signedRingArea(ring: number[][]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return sum / 2;
}

// Planar ray-casting point-in-ring test (for strictly interior/exterior checks).
function pointInRing(pt: [number, number], ring: number[][]): boolean {
  let inside = false;
  const [px, py] = pt;
  for (let i = 0, j = ring.length - 2; i < ring.length - 1; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygon(pt: [number, number], rings: number[][][]): boolean {
  if (!pointInRing(pt, rings[0])) return false;
  for (let h = 1; h < rings.length; h++) {
    if (pointInRing(pt, rings[h])) return false;
  }
  return true;
}

function orient2d(a: number[], b: number[], c: number[]): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(a: number[], b: number[], c: number[]): boolean {
  return (
    c[0] >= Math.min(a[0], b[0]) - 1e-12 &&
    c[0] <= Math.max(a[0], b[0]) + 1e-12 &&
    c[1] >= Math.min(a[1], b[1]) - 1e-12 &&
    c[1] <= Math.max(a[1], b[1]) + 1e-12
  );
}

function segmentsIntersect(
  a: number[],
  b: number[],
  c: number[],
  d: number[]
): boolean {
  const o1 = orient2d(a, b, c);
  const o2 = orient2d(a, b, d);
  const o3 = orient2d(c, d, a);
  const o4 = orient2d(c, d, b);
  if (
    ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
  ) {
    return true;
  }
  if (Math.abs(o1) <= 1e-12 && onSegment(a, b, c)) return true;
  if (Math.abs(o2) <= 1e-12 && onSegment(a, b, d)) return true;
  if (Math.abs(o3) <= 1e-12 && onSegment(c, d, a)) return true;
  if (Math.abs(o4) <= 1e-12 && onSegment(c, d, b)) return true;
  return false;
}

// Check that a closed linear ring has no self-intersections between non-adjacent edges.
function hasRingSelfIntersection(ring: number[][]): boolean {
  const n = ring.length - 1;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsIntersect(ring[i], ring[i + 1], ring[j], ring[j + 1])) {
        return true;
      }
    }
  }
  return false;
}

// Spherical distance in radians (haversine).
function sphericalDistRad(a: [number, number], b: [number, number]): number {
  const toRad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toRad;
  const dLon = (b[0] - a[0]) * toRad;
  const lat1 = a[1] * toRad;
  const lat2 = b[1] * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(s)));
}

function assertValidCircleGeoJSON(
  t: test.Test,
  feat: ReturnType<typeof circle>,
  label: string
): void {
  try {
    check(JSON.stringify(feat));
  } catch (e) {
    t.fail(
      `${label}: check-geojson failed: ${e instanceof Error ? e.message : String(e)}`
    );
    return;
  }
  const rings = feat.geometry.coordinates;
  t.true(rings.length >= 1, `${label}: has exterior ring`);
  t.true(signedRingArea(rings[0]) > 0, `${label}: exterior ring is CCW`);
  t.false(
    hasRingSelfIntersection(rings[0]),
    `${label}: exterior ring has no self-intersection`
  );
  const seen = new Set<number[]>();
  for (const ring of rings) {
    t.notEqual(
      ring[0],
      ring[ring.length - 1],
      `${label}: closing vertex is not aliased to start vertex`
    );
    t.deepEqual(
      ring[0],
      ring[ring.length - 1],
      `${label}: ring is properly closed`
    );
    for (const pos of ring) {
      t.false(seen.has(pos), `${label}: no shared position references`);
      seen.add(pos);
    }
  }
  for (let h = 1; h < rings.length; h++) {
    t.true(signedRingArea(rings[h]) < 0, `${label}: hole ${h} is CW`);
    t.false(
      hasRingSelfIntersection(rings[h]),
      `${label}: hole ${h} has no self-intersection`
    );
  }
}

test("turf-circle -- CIRCLE-1: closing vertex is not aliased under in-place mutation", (t) => {
  const cases: Array<{ label: string; center: number[]; radius: number }> = [
    { label: "normal", center: [0, 0], radius: 100 },
    { label: "north-polar", center: [0, 90], radius: 200 },
    { label: "south-polar", center: [0, -90], radius: 200 },
    { label: "both-poles-hole", center: [180, 0], radius: 15000 },
    { label: "both-poles-notched", center: [0, 0], radius: 15000 },
  ];

  for (const c of cases) {
    const poly = circle(c.center, c.radius, { steps: 16 });
    const ring = poly.geometry.coordinates[0];
    t.notEqual(
      ring[0],
      ring[ring.length - 1],
      `${c.label}: first and last vertex are distinct arrays`
    );
    // Simulate coordEach in-place transformTranslate/transformScale({ mutate: true })
    for (const r of poly.geometry.coordinates) {
      for (const pos of r) {
        pos[0] = pos[0] * 1.1 + 2.5;
        pos[1] = pos[1] * 0.9 - 1.25;
      }
    }
    t.deepEqual(
      ring[0],
      ring[ring.length - 1],
      `${c.label}: stays closed without double-transform after mutate`
    );
    t.false(
      hasRingSelfIntersection(ring),
      `${c.label}: no self-intersection after mutate`
    );
  }
  t.end();
});

test("turf-circle -- CIRCLE-2: properties cloning, null override, and extra options", (t) => {
  const inputProps = { name: "origin", count: 1 };
  const centerFeat: Feature<Point, GeoJsonProperties> = {
    type: "Feature",
    properties: { fromCenter: true },
    geometry: { type: "Point", coordinates: [-75, 40] },
  };

  // options.properties is shallow-cloned
  const c1 = circle(centerFeat, 5, { steps: 10, properties: inputProps });
  t.deepEqual(c1.properties, { name: "origin", count: 1 });
  t.notEqual(c1.properties, inputProps, "options.properties is cloned");
  inputProps.count = 99;
  t.equal(
    c1.properties?.count,
    1,
    "mutating input options.properties does not affect result"
  );

  // center.properties is shallow-cloned when options.properties omitted
  const c2 = circle(centerFeat, 5, { steps: 10 });
  t.deepEqual(c2.properties, { fromCenter: true });
  t.notEqual(
    c2.properties,
    centerFeat.properties,
    "center.properties is cloned"
  );
  if (centerFeat.properties) {
    centerFeat.properties.fromCenter = false;
  }
  t.equal(
    c2.properties?.fromCenter,
    true,
    "mutating center.properties does not affect result"
  );

  // options.properties: null does NOT fall back to center.properties
  const c3 = circle(centerFeat, 5, { steps: 10, properties: null });
  t.deepEqual(
    c3.properties,
    {},
    "options.properties: null yields {} instead of center.properties"
  );

  // options.properties: {} does NOT fall back to center.properties
  const c4 = circle(centerFeat, 5, { steps: 10, properties: {} });
  t.deepEqual(c4.properties, {}, "options.properties: {} yields {}");

  // Frozen center feature produces unfrozen mutable output properties
  const frozenCenter: Feature<Point, GeoJsonProperties> = Object.freeze({
    type: "Feature" as const,
    properties: Object.freeze({ tag: "frozen" }),
    geometry: { type: "Point" as const, coordinates: [0, 0] },
  });
  const cFrozen = circle(frozenCenter, 5, { steps: 8 });
  t.false(
    Object.isFrozen(cFrozen.properties),
    "frozen center yields unfrozen output properties"
  );

  // Extra unknown options keys (e.g. from @turf/ellipse) must be accepted
  const extraOpts = {
    steps: 12,
    units: "kilometers" as const,
    angle: 45,
    accuracy: 1,
  };
  t.doesNotThrow(
    () => circle([0, 0], 10, extraOpts),
    "allows extra keys on options"
  );

  // Non-object options.properties rejected
  t.throws(
    () =>
      circle([0, 0], 5, {
        properties: [] as unknown as Record<string, unknown>,
      }),
    /properties/,
    "rejects array properties"
  );
  t.throws(
    () =>
      circle([0, 0], 5, {
        properties: "bad" as unknown as Record<string, unknown>,
      }),
    /properties/,
    "rejects primitive properties"
  );

  t.end();
});

test("turf-circle -- CIRCLE-3: strict input validation & DoS/OOM guard", (t) => {
  // Invalid options
  for (const badOpts of [null, [], "kilometers", 42, true]) {
    t.throws(
      () => circle([0, 0], 5, badOpts as unknown as { steps?: number }),
      /options/,
      `rejects invalid options: ${JSON.stringify(badOpts)}`
    );
  }

  // Invalid centers
  const sparse: number[] = [];
  sparse[1] = 10;
  const badCenters: unknown[] = [
    null,
    undefined,
    {},
    42,
    "point",
    [],
    [0],
    sparse,
    [NaN, 0],
    [0, NaN],
    [Infinity, 0],
    [0, -Infinity],
    [0, 91],
    [0, -90.001],
    [0, 0, NaN],
    ["0", "0"],
    { type: "Feature", geometry: null, properties: {} },
    {
      type: "LineString",
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    },
    {
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [] },
      properties: {},
    },
    { type: "Point", coordinates: [0, 95] },
  ];
  for (const badCenter of badCenters) {
    t.throws(
      () => circle(badCenter as number[], 5),
      Error,
      `rejects invalid center: ${JSON.stringify(badCenter)}`
    );
  }

  // Valid centers: Point geometry, Feature<Point>, Position, 3D Position
  t.doesNotThrow(
    () => circle({ type: "Point", coordinates: [10, 20] }, 5),
    "accepts Point geometry"
  );
  t.doesNotThrow(
    () => circle([10, 20, 500], 5, { steps: 8 }),
    "accepts 3D Position"
  );

  // Invalid radius
  for (const badRadius of [
    0,
    -5,
    NaN,
    Infinity,
    -Infinity,
    "5",
    null,
    undefined,
  ]) {
    t.throws(
      () => circle([0, 0], badRadius as number),
      /radius/,
      `rejects invalid radius: ${String(badRadius)}`
    );
  }

  // Invalid steps
  for (const badSteps of [0, -5, 1, 2, 3.5, NaN, -Infinity, "10", null]) {
    t.throws(
      () => circle([0, 0], 5, { steps: badSteps as number }),
      /steps/,
      `rejects invalid steps: ${String(badSteps)}`
    );
  }

  // Minimum valid steps = 3
  const tri = circle([0, 0], 5, { steps: 3 });
  t.equal(tri.geometry.coordinates[0].length, 4, "steps: 3 yields 4 positions");

  // Invalid units
  for (const badUnits of ["parsecs", "toString", "__proto__", null, 123]) {
    t.throws(
      () => circle([0, 0], 5, { units: badUnits as unknown as "kilometers" }),
      /units/,
      `rejects invalid units: ${String(badUnits)}`
    );
  }

  t.end();
});

test("turf-circle -- CIRCLE-4: unnormalized center longitude unwrap", (t) => {
  const centers: Array<[number, number]> = [
    [359.9, 0],
    [-359.9, 0],
    [-540, 0],
    [720, 40],
    [180, -17],
    [-180, -17],
  ];
  for (const center of centers) {
    const C = circle(center, 50, { steps: 64 });
    const ring = C.geometry.coordinates[0];
    t.true(signedRingArea(ring) > 0, `center ${center}: CCW`);
    t.false(
      hasRingSelfIntersection(ring),
      `center ${center}: no self-intersection`
    );
    t.true(pointInRing(center, ring), `center ${center}: contains center`);
    t.true(
      Math.abs(ring[0][0] - center[0]) <= 180,
      `center ${center}: vertex 0 within 180 deg of centerLon`
    );
    let maxStep = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      maxStep = Math.max(maxStep, Math.abs(ring[i + 1][0] - ring[i][0]));
    }
    t.true(
      maxStep < 180,
      `center ${center}: no modulo-360 jump (maxStep=${maxStep})`
    );
  }
  t.end();
});

test("turf-circle -- CIRCLE-6: over-circumference radius rejected", (t) => {
  t.throws(
    () => circle([0, 0], Math.PI, { units: "radians" }),
    /circumference|radius/,
    "rejects radius === pi radians"
  );
  t.throws(
    () => circle([0, 0], 180, { units: "degrees" }),
    /circumference|radius/,
    "rejects radius === 180 degrees"
  );
  t.throws(
    () => circle([0, 0], 25000, { units: "kilometers" }),
    /circumference|radius/,
    "rejects radius > pi * R"
  );
  t.end();
});

test("turf-circle -- CIRCLE-5: Case A pole tangency & equatorial hemisphere", (t) => {
  const tangentCases: Array<{
    label: string;
    center: [number, number];
    rDeg: number;
  }> = [
    { label: "tangent-NP-45", center: [0, 45], rDeg: 45 },
    { label: "tangent-NP-30", center: [10, 30], rDeg: 60 },
    { label: "tangent-NP-85", center: [0, 85], rDeg: 5 },
    { label: "tangent-SP-30", center: [0, -30], rDeg: 60 },
    { label: "tangent-SP-85", center: [0, -85], rDeg: 5 },
    { label: "equatorial-hemisphere", center: [0, 0], rDeg: 90 },
  ];
  for (const tc of tangentCases) {
    const C = circle(tc.center, tc.rDeg, { units: "degrees", steps: 64 });
    assertValidCircleGeoJSON(t, C, tc.label);
    const ring = C.geometry.coordinates[0];
    t.true(pointInRing(tc.center, ring), `${tc.label}: contains center`);
    for (const pos of ring) {
      t.true(
        Math.abs(pos[0] - tc.center[0]) <= 90 + 1e-9,
        `${tc.label}: vertex lon within +-90 of centerLon (got ${pos[0]})`
      );
    }
  }
  t.end();
});

test("turf-circle -- CIRCLE-5: Case B (North Pole enclosed) & Case C (South Pole enclosed)", (t) => {
  const northCases: Array<{
    label: string;
    center: [number, number];
    radius: number;
    units: "kilometers" | "degrees";
    steps?: number;
  }> = [
    {
      label: "NP-exact-200km",
      center: [0, 90],
      radius: 200,
      units: "kilometers",
    },
    {
      label: "NP-near-200km",
      center: [0, 89.5],
      radius: 200,
      units: "kilometers",
    },
    {
      label: "NP-midlat-6000km",
      center: [0, 45],
      radius: 6000,
      units: "kilometers",
    },
    {
      label: "NP-shifted-6000km",
      center: [100, 45],
      radius: 6000,
      units: "kilometers",
    },
    {
      label: "NP-over-hemisphere-100deg",
      center: [0, 45],
      radius: 100,
      units: "degrees",
    },
    {
      label: "NP-midlat-15000km-near-SP",
      center: [0, 45],
      radius: 15000,
      units: "kilometers",
    },
    {
      label: "NP-tangent-SP-135deg",
      center: [0, 45],
      radius: 135,
      units: "degrees",
    },
    {
      label: "NP-seam-tangent-SP-135deg",
      center: [180, 45],
      radius: 135,
      units: "degrees",
    },
    {
      label: "NP-unnormalized-lon-359.9",
      center: [359.9, 89.5],
      radius: 200,
      units: "kilometers",
    },
    {
      label: "NP-min-steps-3",
      center: [175, 89],
      radius: 200,
      units: "kilometers",
      steps: 3,
    },
  ];

  for (const nc of northCases) {
    const C = circle(nc.center, nc.radius, {
      units: nc.units,
      steps: nc.steps ?? 64,
    });
    assertValidCircleGeoJSON(t, C, nc.label);
    const rings = C.geometry.coordinates;
    t.equal(rings.length, 1, `${nc.label}: single ring`);
    for (const pos of rings[0]) {
      t.true(
        pos[0] >= -180 && pos[0] <= 180 && pos[1] >= -90 && pos[1] <= 90,
        `${nc.label}: vertex in [-180,180]x[-90,90]`
      );
    }
    t.true(
      pointInPolygon([0, 89.99], rings),
      `${nc.label}: encloses North Pole`
    );
    const oppLonN =
      Math.abs(((((nc.center[0] + 180 + 180) % 360) + 360) % 360) - 180) >=
      179.5
        ? 179
        : ((((nc.center[0] + 180 + 180) % 360) + 360) % 360) - 180;
    t.false(
      pointInPolygon([oppLonN, -89.99], rings),
      `${nc.label}: excludes opposite-side South Pole`
    );
    if (nc.center[1] < 90 && nc.center[0] > -180 && nc.center[0] < 180) {
      t.true(pointInPolygon(nc.center, rings), `${nc.label}: contains center`);
    }
  }

  const southCases: Array<{
    label: string;
    center: [number, number];
    radius: number;
    units: "kilometers" | "degrees";
    steps?: number;
  }> = [
    {
      label: "SP-exact-200km",
      center: [0, -90],
      radius: 200,
      units: "kilometers",
    },
    {
      label: "SP-near-200km",
      center: [0, -89.5],
      radius: 200,
      units: "kilometers",
    },
    {
      label: "SP-shifted-6000km",
      center: [-100, -45],
      radius: 6000,
      units: "kilometers",
    },
    {
      label: "SP-over-hemisphere-100deg",
      center: [0, -45],
      radius: 100,
      units: "degrees",
    },
    {
      label: "SP-tangent-NP-135deg",
      center: [0, -45],
      radius: 135,
      units: "degrees",
    },
    {
      label: "SP-min-steps-3",
      center: [-175, -89],
      radius: 200,
      units: "kilometers",
      steps: 3,
    },
  ];

  for (const sc of southCases) {
    const C = circle(sc.center, sc.radius, {
      units: sc.units,
      steps: sc.steps ?? 64,
    });
    assertValidCircleGeoJSON(t, C, sc.label);
    const rings = C.geometry.coordinates;
    t.equal(rings.length, 1, `${sc.label}: single ring`);
    for (const pos of rings[0]) {
      t.true(
        pos[0] >= -180 && pos[0] <= 180 && pos[1] >= -90 && pos[1] <= 90,
        `${sc.label}: vertex in [-180,180]x[-90,90]`
      );
    }
    t.true(
      pointInPolygon([0, -89.99], rings),
      `${sc.label}: encloses South Pole`
    );
    const oppLonS =
      Math.abs(((((sc.center[0] + 180 + 180) % 360) + 360) % 360) - 180) >=
      179.5
        ? 179
        : ((((sc.center[0] + 180 + 180) % 360) + 360) % 360) - 180;
    t.false(
      pointInPolygon([oppLonS, 89.99], rings),
      `${sc.label}: excludes opposite-side North Pole`
    );
    if (sc.center[1] > -90) {
      t.true(pointInPolygon(sc.center, rings), `${sc.label}: contains center`);
    }
  }

  t.end();
});

test("turf-circle -- CIRCLE-5: Case D (both poles enclosed: D1 hole & D2 notched)", (t) => {
  // Subcase D1: antipodal complement inside [-180, 180]
  const d1Cases: Array<{
    label: string;
    center: [number, number];
    antipode: [number, number];
    radius: number;
    units: "kilometers" | "degrees";
  }> = [
    {
      label: "D1-antipode-origin",
      center: [180, 0],
      antipode: [0, 0],
      radius: 15000,
      units: "kilometers",
    },
    {
      label: "D1-antipode-midlat",
      center: [-120, 45],
      antipode: [60, -45],
      radius: 16000,
      units: "kilometers",
    },
    {
      label: "D1-antipode-south",
      center: [170, -30],
      antipode: [-10, 30],
      radius: 17000,
      units: "kilometers",
    },
    {
      label: "D1-antipode-tangent-180",
      center: [-45, 0],
      antipode: [135, 0],
      radius: 135,
      units: "degrees",
    },
  ];

  for (const dc of d1Cases) {
    const C = circle(dc.center, dc.radius, { units: dc.units, steps: 64 });
    assertValidCircleGeoJSON(t, C, dc.label);
    const rings = C.geometry.coordinates;
    t.equal(rings.length, 2, `${dc.label}: exterior + CW hole`);
    t.true(
      pointInPolygon([0, 89.99], rings),
      `${dc.label}: encloses North Pole`
    );
    t.true(
      pointInPolygon([0, -89.99], rings),
      `${dc.label}: encloses South Pole`
    );
    t.false(
      pointInPolygon(dc.antipode, rings),
      `${dc.label}: excludes antipode`
    );
    // Verify all hole vertices sit at exact spherical radius
    const expectedRad =
      dc.units === "degrees"
        ? (dc.radius * Math.PI) / 180
        : dc.radius / 6371.0088;
    for (const pos of rings[1]) {
      const d = sphericalDistRad(dc.center, [pos[0], pos[1]]);
      t.true(
        Math.abs(d - expectedRad) < 1e-6,
        `${dc.label}: hole vertex at exact spherical radius (err=${Math.abs(d - expectedRad)})`
      );
    }
  }

  // Subcase D2: antipodal complement strictly crosses +-180
  const d2Cases: Array<{
    label: string;
    center: [number, number];
    radiusKm: number;
    steps?: number;
  }> = [
    { label: "D2-origin-15000km", center: [0, 0], radiusKm: 15000 },
    { label: "D2-midlat-16000km", center: [0, 45], radiusKm: 16000 },
    { label: "D2-offcenter-pos", center: [10, 20], radiusKm: 15000 },
    { label: "D2-offcenter-neg", center: [-15, -25], radiusKm: 15000 },
    { label: "D2-min-steps-3", center: [0, 0], radiusKm: 15000, steps: 3 },
  ];

  for (const dc of d2Cases) {
    const C = circle(dc.center, dc.radiusKm, { steps: dc.steps ?? 64 });
    assertValidCircleGeoJSON(t, C, dc.label);
    const rings = C.geometry.coordinates;
    t.equal(rings.length, 1, `${dc.label}: single notched exterior ring`);
    for (const pos of rings[0]) {
      t.true(
        pos[0] >= -180 && pos[0] <= 180 && pos[1] >= -90 && pos[1] <= 90,
        `${dc.label}: vertex in [-180,180]x[-90,90]`
      );
    }
    t.true(pointInPolygon(dc.center, rings), `${dc.label}: contains center`);
    t.true(
      pointInPolygon([0, 89.99], rings),
      `${dc.label}: encloses North Pole`
    );
    t.true(
      pointInPolygon([0, -89.99], rings),
      `${dc.label}: encloses South Pole`
    );
  }

  t.end();
});

test("turf-circle -- 3D elevation preserved across all geometric cases", (t) => {
  const cases: Array<{ label: string; center: number[]; radius: number }> = [
    { label: "3D-CaseA", center: [-75, 40, 120], radius: 5 },
    { label: "3D-CaseB", center: [0, 90, 250], radius: 200 },
    { label: "3D-CaseC", center: [0, -90, 300], radius: 200 },
    { label: "3D-CaseD1", center: [180, 0, 400], radius: 15000 },
    { label: "3D-CaseD2", center: [0, 0, 500], radius: 15000 },
  ];
  for (const c of cases) {
    const poly = circle(c.center, c.radius, { steps: 16 });
    for (const ring of poly.geometry.coordinates) {
      for (const pos of ring) {
        t.equal(pos.length, 3, `${c.label}: preserves 3D position length`);
        t.equal(pos[2], c.center[2], `${c.label}: preserves elevation value`);
      }
    }
  }
  t.end();
});

test("turf-circle -- CIRCLE-5: single-pole boundary edges < 180 deg & near-pole precision", (t) => {
  // Blocker 1: boundary edges on polar caps must stay < 180 deg even at odd/small steps or opposite-pole tangency
  const capEdgeCases: Array<{
    label: string;
    center: [number, number];
    radius: number;
    units: Units;
    steps?: number;
  }> = [
    {
      label: "B1-10N-100deg",
      center: [0, 10],
      radius: 100,
      units: "degrees",
    },
    {
      label: "B1-51N-141deg",
      center: [0, 51],
      radius: 141,
      units: "degrees",
    },
    {
      label: "B1-87N-177deg",
      center: [0, 87],
      radius: 177,
      units: "degrees",
    },
    {
      label: "B1-87S-177deg",
      center: [0, -87],
      radius: 177,
      units: "degrees",
    },
    {
      label: "B1-45N-134.99deg-odd63",
      center: [0, 45],
      radius: 134.99,
      units: "degrees",
      steps: 63,
    },
    {
      label: "B1-89.5N-179.5deg-odd63",
      center: [0, 89.5],
      radius: 179.5,
      units: "degrees",
      steps: 63,
    },
    {
      label: "B1-45N-130deg-steps3",
      center: [0, 45],
      radius: 130,
      units: "degrees",
      steps: 3,
    },
  ];
  for (const tc of capEdgeCases) {
    const C = circle(tc.center, tc.radius, {
      units: tc.units,
      steps: tc.steps ?? 64,
    });
    assertValidCircleGeoJSON(t, C, tc.label);
    const ring = C.geometry.coordinates[0];
    for (let i = 0; i < ring.length - 1; i++) {
      // Polar closing edges run along lat === +-90 via midpoint [0, +-90] (delta = 180);
      // all boundary edges (not both at +-90) must span strictly < 180 deg in lon.
      if (Math.abs(ring[i][1]) < 90 || Math.abs(ring[i + 1][1]) < 90) {
        const dLon = Math.abs(ring[i + 1][0] - ring[i][0]);
        t.true(
          dLon < 180,
          `${tc.label}: boundary edge ${i} dLon < 180 (got ${dLon})`
        );
      }
    }
  }

  // Blocker 2: near-tangent +5cm cap and tiny/near-pi exact polar caps never collapse onto enclosed pole
  const b2Cases: Array<{
    label: string;
    center: [number, number];
    radius: number;
    units: Units;
  }> = [
    {
      label: "B2-30N-60deg-plus-5cm",
      center: [0, 30],
      radius: ((60 * Math.PI) / 180) * 6371.0088 + 5e-5,
      units: "kilometers",
    },
    {
      label: "B2-NP-5cm",
      center: [0, 90],
      radius: 0.05,
      units: "meters",
    },
    {
      label: "B2-NP-pi-minus-1e-9",
      center: [179.999, 90],
      radius: Math.PI - 1e-9,
      units: "radians",
    },
  ];
  for (const tc of b2Cases) {
    const C = circle(tc.center, tc.radius, { units: tc.units });
    assertValidCircleGeoJSON(t, C, tc.label);
    const ring = C.geometry.coordinates[0];
    t.true(signedRingArea(ring) > 0, `${tc.label}: strictly positive area`);
  }

  // Blocker 3: Case A South-Pole tangency with 1-ULP asin precision must not create longitude spikes
  const b3Cases: Array<{
    label: string;
    center: [number, number];
    rDeg: number;
  }> = [
    { label: "B3-tangent-SP-88.5", center: [0, -88.5], rDeg: 1.5 },
    { label: "B3-tangent-SP-83.5", center: [0, -83.5], rDeg: 6.5 },
    { label: "B3-tangent-SP-87.9", center: [0, -87.9], rDeg: 2.1 },
  ];
  for (const tc of b3Cases) {
    const C = circle(tc.center, tc.rDeg, { units: "degrees", steps: 64 });
    assertValidCircleGeoJSON(t, C, tc.label);
    const ring = C.geometry.coordinates[0];
    t.equal(
      ring[32][0],
      tc.center[0],
      `${tc.label}: due-South vertex on centerLon`
    );
    for (const pos of ring) {
      t.true(
        Math.abs(pos[0] - tc.center[0]) <= 90 + 1e-9,
        `${tc.label}: vertex lon within +-90 of centerLon (got ${pos[0]})`
      );
    }
  }

  // Blocker 4: punctured-sphere grazing antimeridian seam (D2) and near-pole holes (D1)
  {
    const d1NearEq = circle(
      [100, 0],
      ((90 * Math.PI) / 180) * 6371.0088 + 5e-5,
      { units: "kilometers" }
    );
    assertValidCircleGeoJSON(t, d1NearEq, "B4-D1-100E-90deg-plus-5cm");
    const hole = d1NearEq.geometry.coordinates[1];
    for (const pos of hole) {
      t.true(
        Math.abs(pos[1]) < 90,
        `B4-D1-100E-90deg-plus-5cm: hole stays strictly off +-90 (got ${pos[1]})`
      );
    }
  }
  {
    const d1NearPole = circle([180, 89.9999999], Math.PI - 1e-9, {
      units: "radians",
    });
    assertValidCircleGeoJSON(t, d1NearPole, "B4-D1-180-89.9999999-pi-1e-9");
    t.equal(
      d1NearPole.geometry.coordinates.length,
      2,
      "B4-D1-180-89.9999999-pi-1e-9: world exterior + CW hole"
    );
    for (const pos of d1NearPole.geometry.coordinates[1]) {
      t.true(
        Math.abs(pos[1]) < 90,
        `B4-D1-180-89.9999999-pi-1e-9: hole stays strictly off +-90 (got ${pos[1]})`
      );
    }
  }
  {
    const d2Grazing = circle([0.00005729577839019839, 0], Math.PI - 1e-6, {
      units: "radians",
      steps: 50000,
    });
    const rings = d2Grazing.geometry.coordinates;
    const ring = rings[0];
    t.true(signedRingArea(ring) > 0, "B4-D2-grazing-50000: CCW exterior");
    t.notEqual(
      ring[0],
      ring[ring.length - 1],
      "B4-D2-grazing-50000: closing vertex not aliased"
    );
    t.deepEqual(
      ring[0],
      ring[ring.length - 1],
      "B4-D2-grazing-50000: ring closed"
    );
    let maxLon = -Infinity;
    let minLon = Infinity;
    for (const pos of ring) {
      if (pos[0] > maxLon) maxLon = pos[0];
      if (pos[0] < minLon) minLon = pos[0];
    }
    t.true(
      minLon >= -180 && maxLon <= 180,
      `B4-D2-grazing-50000: all lons in [-180,180] (got [${minLon}, ${maxLon}])`
    );
  }

  // Polish: malformed array center.properties is ignored rather than spread into numeric keys
  {
    const badCenterFeat = {
      type: "Feature" as const,
      properties: [1, 2] as unknown as GeoJsonProperties,
      geometry: { type: "Point" as const, coordinates: [0, 0] },
    };
    const C = circle(badCenterFeat, 5, { steps: 8 });
    t.deepEqual(
      C.properties,
      {},
      "array center.properties is not spread into numeric keys"
    );
  }

  t.end();
});

test("turf-circle -- CIRCLE-3: DoS/OOM guard on extreme steps", (t) => {
  t.throws(
    () => circle([0, 0], 5, { steps: 1_000_001 }),
    /steps/,
    "rejects steps > 1_000_000"
  );
  t.throws(
    () => circle([0, 0], 5, { steps: Infinity }),
    /steps/,
    "rejects steps === Infinity without OOM"
  );
  t.end();
});

// Exact spherical solid angle (in steradians) of a closed ring via Eriksson half-angle excess anchored at the North Pole.
function sphericalRingSolidAngle(ring: number[][]): number {
  const toRad = Math.PI / 180;
  let total = 0;
  const n = ring.length - 1;
  for (let i = 0; i < n; i++) {
    const p1 = ring[i];
    const p2 = ring[i + 1];
    if (p1[1] === 90 || p2[1] === 90) continue;
    let dLonDeg = p2[0] - p1[0];
    if (dLonDeg > 180) dLonDeg -= 360;
    else if (dLonDeg < -180) dLonDeg += 360;
    const absDLon = Math.abs(dLonDeg);
    if (absDLon === 180) {
      if (p1[1] + p2[1] < 0) {
        total += dLonDeg < 0 ? -2 * Math.PI : 2 * Math.PI;
      }
      continue;
    }
    const sinDLon =
      absDLon > 90
        ? Math.sign(dLonDeg) * Math.sin((180 - absDLon) * toRad)
        : Math.sin(dLonDeg * toRad);
    const cosDLon = absDLon === 90 ? 0 : Math.cos(dLonDeg * toRad);
    const h1 = ((90 - p1[1]) * toRad) / 2;
    const h2 = ((90 - p2[1]) * toRad) / 2;
    const prod = Math.sin(h1) * Math.sin(h2);
    total +=
      2 *
      Math.atan2(prod * sinDLon, Math.cos(h1) * Math.cos(h2) + prod * cosDLon);
  }
  return Math.abs(total);
}

function sphericalPolygonSolidAngle(rings: number[][][]): number {
  let total = sphericalRingSolidAngle(rings[0]);
  for (let h = 1; h < rings.length; h++) {
    total -= sphericalRingSolidAngle(rings[h]);
  }
  return total;
}

test("turf-circle -- CIRCLE-5 (117-1): Subcase D2 spherical antimeridian intersection", (t) => {
  const earthRadiusKm = 6371.0088;

  // 1) Default steps=64: [45, 0], r=10010 km — planar cut caused 220.07 km seam error and false point-in-polygon
  {
    const c45 = circle([45, 0], 10010);
    assertValidCircleGeoJSON(t, c45, "117-1-45E-10010km");
    const rings = c45.geometry.coordinates;
    t.equal(rings.length, 1, "117-1-45E-10010km: single notched ring (D2)");
    const seamVerts = rings[0].filter(
      (p) => Math.abs(p[0]) === 180 && Math.abs(p[1]) < 90
    );
    t.equal(seamVerts.length, 4, "117-1-45E-10010km: 4 interior seam vertices");
    for (const sv of seamVerts) {
      const distKm = sphericalDistRad([45, 0], [sv[0], sv[1]]) * earthRadiusKm;
      const errKm = Math.abs(distKm - 10010);
      t.true(
        errKm < 1,
        `117-1-45E-10010km: seam vertex [${sv[0]}, ${sv[1]}] within 1 km of radius (err=${errKm.toFixed(4)} km)`
      );
    }
    // Points 115.3 km OUTSIDE the 10010 km circle near the antimeridian must NOT test as inside
    t.false(
      pointInPolygon([179.9, 88.5], rings),
      "117-1-45E-10010km: excludes [179.9, 88.5] (115.3 km outside)"
    );
    t.false(
      pointInPolygon([179.9, -88.5], rings),
      "117-1-45E-10010km: excludes [179.9, -88.5] (115.3 km outside)"
    );
    const d1Ref = circle([180, 0], 10010);
    const areaD2 = sphericalPolygonSolidAngle(rings);
    const areaD1 = sphericalPolygonSolidAngle(d1Ref.geometry.coordinates);
    const relErr = Math.abs(areaD2 - areaD1) / areaD1;
    t.true(
      relErr < 1e-10,
      `117-1-45E-10010km: D2 vs D1 spherical area parity (relErr=${relErr})`
    );
  }

  // 2) Additional high-lat / odd-step D2 configs: every seam vertex must sit within the exact
  //    spherical chord sagitta of the inscribed antipodal polygon (no planar chord bow-out)
  const seamCases: Array<{
    label: string;
    center: [number, number];
    refCenter: [number, number];
    radiusKm: number;
    steps: number;
  }> = [
    {
      label: "117-1-45E-30N-13400km-s64",
      center: [45, 30],
      refCenter: [180, 30],
      radiusKm: 13400,
      steps: 64,
    },
    {
      label: "117-1-45E-30S-13400km-s64",
      center: [45, -30],
      refCenter: [180, -30],
      radiusKm: 13400,
      steps: 64,
    },
    {
      label: "117-1-0E-0N-10010km-s63",
      center: [0, 0],
      refCenter: [180, 0],
      radiusKm: 10010,
      steps: 63,
    },
  ];
  for (const sc of seamCases) {
    const cD2 = circle(sc.center, sc.radiusKm, { steps: sc.steps });
    const cD1 = circle(sc.refCenter, sc.radiusKm, { steps: sc.steps });
    assertValidCircleGeoJSON(t, cD2, sc.label);
    t.equal(cD2.geometry.coordinates.length, 1, `${sc.label}: D2 single ring`);
    const seamVerts = cD2.geometry.coordinates[0].filter(
      (p) => Math.abs(p[0]) === 180 && Math.abs(p[1]) < 90
    );
    t.true(seamVerts.length >= 2, `${sc.label}: has seam vertices`);
    const rAntiRad = Math.PI - sc.radiusKm / earthRadiusKm;
    const rChordMidRad = Math.atan(
      Math.tan(rAntiRad) * Math.cos(Math.PI / sc.steps)
    );
    const maxSagittaKm = (rAntiRad - rChordMidRad) * earthRadiusKm + 1e-3;
    for (const sv of seamVerts) {
      const distKm =
        sphericalDistRad(sc.center, [sv[0], sv[1]]) * earthRadiusKm;
      const errKm = Math.abs(distKm - sc.radiusKm);
      t.true(
        errKm <= maxSagittaKm,
        `${sc.label}: seam vertex [${sv[0]}, ${sv[1]}] within exact chord sagitta <= ${maxSagittaKm.toFixed(4)} km (got ${errKm.toFixed(4)} km)`
      );
    }
    const areaD2 = sphericalPolygonSolidAngle(cD2.geometry.coordinates);
    const areaD1 = sphericalPolygonSolidAngle(cD1.geometry.coordinates);
    const relErr = Math.abs(areaD2 - areaD1) / areaD1;
    t.true(
      relErr < 1e-10,
      `${sc.label}: D2 vs D1 spherical area parity (relErr=${relErr})`
    );
  }

  // 3) Low steps (3, 4, 5): exact great-circle chord cut preserves rotational area invariance vs D1
  {
    const c3D2 = circle([0, 0], 10010, { steps: 3 });
    const c3D1 = circle([180, 0], 10010, { steps: 3 });
    assertValidCircleGeoJSON(t, c3D2, "117-1-0E-10010km-s3");
    const southSeamVerts = c3D2.geometry.coordinates[0].filter(
      (p) => Math.abs(p[0]) === 180 && p[1] > -90 && p[1] < 0
    );
    t.equal(
      southSeamVerts.length,
      2,
      "117-1-0E-10010km-s3: 2 southern seam vertices"
    );
    for (const sv of southSeamVerts) {
      t.true(
        sv[1] < -89.9,
        `117-1-0E-10010km-s3: southern GC seam vertex near -89.956 deg (got ${sv[1]})`
      );
    }
    const areaD2 = sphericalPolygonSolidAngle(c3D2.geometry.coordinates);
    const areaD1 = sphericalPolygonSolidAngle(c3D1.geometry.coordinates);
    const relErr = Math.abs(areaD2 - areaD1) / areaD1;
    t.true(
      relErr < 1e-10,
      `117-1-0E-10010km-s3: D2 vs D1 spherical area parity (relErr=${relErr})`
    );
  }

  for (const steps of [3, 4, 5]) {
    const cD2 = circle([45, 0], 10010, { steps });
    const cD1 = circle([180, 0], 10010, { steps });
    assertValidCircleGeoJSON(t, cD2, `117-1-45E-10010km-s${steps}`);
    const areaD2 = sphericalPolygonSolidAngle(cD2.geometry.coordinates);
    const areaD1 = sphericalPolygonSolidAngle(cD1.geometry.coordinates);
    const relErr = Math.abs(areaD2 - areaD1) / areaD1;
    t.true(
      relErr < 1e-10,
      `117-1-45E-10010km-s${steps}: D2 vs D1 spherical area parity (relErr=${relErr})`
    );
  }

  // 4) Extreme high-lat and near-180-deg chord span edge cases (no pole hits, no NaN, area parity)
  {
    const nearPoleD2 = circle([0, 89.9999999], Math.PI - 1e-9, {
      units: "radians",
    });
    const nearPoleD1 = circle([180, 89.9999999], Math.PI - 1e-9, {
      units: "radians",
    });
    assertValidCircleGeoJSON(t, nearPoleD2, "117-1-D2-0E-89.9999999-pi-1e-9");
    t.equal(
      nearPoleD2.geometry.coordinates.length,
      1,
      "117-1-D2-0E-89.9999999-pi-1e-9: single notched ring"
    );
    const seamVerts = nearPoleD2.geometry.coordinates[0].filter(
      (p) => Math.abs(p[0]) === 180 && Math.abs(p[1]) < 90
    );
    t.equal(
      seamVerts.length,
      4,
      "117-1-D2-0E-89.9999999-pi-1e-9: seam vertices stay strictly off +-90"
    );
    const areaD2 = sphericalPolygonSolidAngle(nearPoleD2.geometry.coordinates);
    const areaD1 = sphericalPolygonSolidAngle(nearPoleD1.geometry.coordinates);
    const relErr = Math.abs(areaD2 - areaD1) / areaD1;
    t.true(
      relErr < 1e-10,
      `117-1-D2-0E-89.9999999-pi-1e-9: D2 vs D1 area parity (relErr=${relErr})`
    );
  }

  {
    const near180SpanD2 = circle([0, 0], Math.PI / 2 + 2e-12, {
      units: "radians",
      steps: 3,
    });
    const near180SpanD1 = circle([180, 0], Math.PI / 2 + 2e-12, {
      units: "radians",
      steps: 3,
    });
    assertValidCircleGeoJSON(t, near180SpanD2, "117-1-D2-near-180-span-s3");
    const areaD2 = sphericalPolygonSolidAngle(
      near180SpanD2.geometry.coordinates
    );
    const areaD1 = sphericalPolygonSolidAngle(
      near180SpanD1.geometry.coordinates
    );
    const relErr = Math.abs(areaD2 - areaD1) / areaD1;
    t.true(
      relErr < 1e-9,
      `117-1-D2-near-180-span-s3: D2 vs D1 area parity (relErr=${relErr})`
    );
  }

  t.end();
});
