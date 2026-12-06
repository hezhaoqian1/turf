import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { point, feature, featureCollection } from "@turf/helpers";
import { featureEach } from "@turf/meta";
import type { Feature, MultiPolygon, Polygon, Position } from "geojson";
import { concave } from "./index.js";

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

test("turf-concave", (t) => {
  fixtures.forEach((fixture) => {
    const filename = fixture.filename;
    const name = fixture.name;
    const geojson = fixture.geojson;
    const properties = geojson.properties || {};
    const maxEdge = properties.maxEdge || 1;
    const units = properties.units;

    const hull = concave(geojson, { units, maxEdge });
    featureEach(geojson, stylePt);
    const results = featureCollection(geojson.features.concat(hull));

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEquals(results, loadJsonFileSync(directories.out + filename), name);
  });
  t.end();
});

const onePoint = featureCollection([point([0, 0])]);

test("concave -- throw", (t) => {
  t.equal(
    concave(onePoint, { maxEdge: 5.5, units: "miles" }),
    null,
    "too few polygons found to compute concave hull"
  );
  t.equal(
    concave(onePoint),
    null,
    "too few polygons found to compute concave hull -- maxEdge too small"
  );

  t.end();
});

function stylePt(pt) {
  pt.properties["marker-color"] = "#f0f";
  pt.properties["marker-size"] = "small";
}

function ringSignedArea(ring: Position[]): number {
  if (ring.length < 4) return 0;
  const ox = ring[0][0];
  const oy = ring[0][1];
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const x1 = ring[i][0] - ox;
    const y1 = ring[i][1] - oy;
    const x2 = ring[i + 1][0] - ox;
    const y2 = ring[i + 1][1] - oy;
    sum += x1 * y2 - x2 * y1;
  }
  return 0.5 * sum;
}

function geometryPlanarArea(geom: Polygon | MultiPolygon): number {
  const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
  let total = 0;
  for (const poly of polys) {
    total += Math.abs(ringSignedArea(poly[0]));
    for (let i = 1; i < poly.length; i++) {
      total -= Math.abs(ringSignedArea(poly[i]));
    }
  }
  return total;
}

function assertValidSimpleRings(
  t: test.Test,
  hull: Feature<Polygon | MultiPolygon> | null,
  label: string
): void {
  t.ok(hull !== null, `${label}: hull is not null`);
  if (!hull) return;
  const geom = hull.geometry;
  const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
  t.ok(polys.length >= 1, `${label}: at least one polygon`);
  for (let pi = 0; pi < polys.length; pi++) {
    const poly = polys[pi];
    t.ok(poly.length >= 1, `${label}: poly[${pi}] has exterior ring`);
    for (let ri = 0; ri < poly.length; ri++) {
      const ring = poly[ri];
      t.ok(ring.length >= 4, `${label}: poly[${pi}] ring[${ri}] has >= 4 pts`);
      const first = ring[0];
      const last = ring[ring.length - 1];
      t.ok(
        first[0] === last[0] && first[1] === last[1],
        `${label}: poly[${pi}] ring[${ri}] is closed`
      );
      const seen = new Set<string>();
      let allFinite = true;
      let duplicateInterior = false;
      for (let i = 0; i < ring.length; i++) {
        const c = ring[i];
        if (
          c.length < 2 ||
          c.some((v) => typeof v !== "number" || !Number.isFinite(v))
        ) {
          allFinite = false;
        }
        if (i < ring.length - 1) {
          const key = `${c[0]},${c[1]}`;
          if (seen.has(key)) duplicateInterior = true;
          seen.add(key);
        }
      }
      t.ok(allFinite, `${label}: poly[${pi}] ring[${ri}] finite coords only`);
      t.notOk(
        duplicateInterior,
        `${label}: poly[${pi}] ring[${ri}] has no pinch self-intersection`
      );
      const sa = ringSignedArea(ring);
      if (ri === 0) {
        t.ok(sa < 0, `${label}: poly[${pi}] exterior ring has non-zero area`);
      } else {
        t.ok(sa > 0, `${label}: poly[${pi}] hole[${ri}] has non-zero area`);
      }
    }
  }
}

test("concave -- input and options validation", (t) => {
  const square = featureCollection([
    point([0, 0]),
    point([1, 0]),
    point([1, 1]),
    point([0, 1]),
    point([0.5, 0.5]),
  ]);

  t.throws(
    () => concave(square, { maxEdge: 0 }),
    /maxEdge must be a positive number/,
    "maxEdge: 0 throws"
  );
  t.throws(
    () => concave(square, { maxEdge: -1 }),
    /maxEdge must be a positive number/,
    "maxEdge: -1 throws"
  );
  t.throws(
    () => concave(square, { maxEdge: -Infinity }),
    /maxEdge must be a positive number/,
    "maxEdge: -Infinity throws"
  );
  t.throws(
    () => concave(square, { maxEdge: Number.NaN }),
    /maxEdge must be a positive number/,
    "maxEdge: NaN throws"
  );
  t.throws(
    () => concave(square, { maxEdge: "5" as unknown as number }),
    /maxEdge must be a positive number/,
    "non-numeric maxEdge throws"
  );
  t.throws(
    () => concave(square, null as unknown as { maxEdge?: number }),
    /options must be an object/,
    "options: null throws"
  );
  t.throws(
    () => concave(square, [] as unknown as { maxEdge?: number }),
    /options must be an object/,
    "options: array throws"
  );
  t.throws(
    () =>
      concave(square, {
        units: "furlongs" as unknown as "kilometers",
      }),
    /units is invalid/,
    "invalid units throws"
  );
  t.throws(
    () =>
      concave(onePoint, {
        units: "furlongs" as unknown as "kilometers",
      }),
    /units is invalid/,
    "invalid units throws even with fewer than 3 points"
  );

  t.throws(
    () =>
      concave(
        featureCollection([
          point([0, 0]),
          point([1, 0]),
          point([0, 1]),
          {
            type: "Feature",
            properties: {},
            geometry: { type: "Point", coordinates: [Number.NaN, 0.5] },
          },
        ])
      ),
    /finite numbers/,
    "NaN coordinate throws"
  );
  t.throws(
    () =>
      concave(
        featureCollection([
          point([0, 0]),
          point([1, 0]),
          point([0, 1]),
          {
            type: "Feature",
            properties: {},
            geometry: { type: "Point", coordinates: [0.5, Infinity] },
          },
        ])
      ),
    /finite numbers/,
    "Infinity coordinate throws"
  );

  t.equal(
    concave(featureCollection([])),
    null,
    "empty FeatureCollection -> null"
  );
  t.equal(
    concave(featureCollection([feature(null), feature(null), feature(null)])),
    null,
    "all Feature(null) -> null"
  );
  t.equal(
    concave(featureCollection([point([0, 0]), point([1, 0]), point([2, 0])])),
    null,
    "collinear points -> null"
  );

  const infHull = concave(square, { maxEdge: Infinity });
  assertValidSimpleRings(t, infHull, "maxEdge=Infinity");
  t.end();
});

test("concave -- degree-4 pinch vertices stay OGC-valid", (t) => {
  // Hole touching exterior at a single pinch vertex (1, 0)
  const annulusPinchPts = [];
  const n = 16;
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    if (i === 0) {
      annulusPinchPts.push(point([1.0, 0.0]));
    } else {
      annulusPinchPts.push(point([Math.cos(a), Math.sin(a)]));
      annulusPinchPts.push(point([1.6 * Math.cos(a), 1.6 * Math.sin(a)]));
    }
  }
  const annulusHull = concave(featureCollection(annulusPinchPts), {
    maxEdge: 100,
  });
  assertValidSimpleRings(t, annulusHull, "annulus pinch vertex");

  // Perforated grid (perf_grid_27) with hole touching exterior at pinch (0.6, 1)
  const pinchedGrid = featureCollection(
    [
      [0, 0],
      [0, 0.4],
      [0, 0.6],
      [0, 1],
      [0.2, 0.2],
      [0.2, 0.4],
      [0.2, 0.6],
      [0.2, 0.8],
      [0.2, 1],
      [0.4, 0],
      [0.4, 0.2],
      [0.4, 0.6],
      [0.4, 0.8],
      [0.4, 1],
      [0.6, 0.2],
      [0.6, 0.4],
      [0.6, 0.6],
      [0.6, 1],
      [0.8, 0],
      [0.8, 0.2],
      [0.8, 0.4],
      [0.8, 0.6],
      [0.8, 0.8],
      [0.8, 1],
      [1, 0.2],
      [1, 0.4],
      [1, 0.6],
      [1, 0.8],
      [1, 1],
    ].map((c) => point(c))
  );
  const pinchedHull = concave(pinchedGrid, { maxEdge: 32.78 });
  assertValidSimpleRings(t, pinchedHull, "hole touching exterior pinch");
  if (pinchedHull && pinchedHull.geometry.type === "Polygon") {
    t.equal(
      pinchedHull.geometry.coordinates.length,
      3,
      "pinched perforated grid emits separate exterior + 2 simple hole rings"
    );
  }

  // Two holes touching at single central pinch vertex (0, 0)
  const twoHolePts = [];
  for (let ix = -10; ix <= 10; ix++) {
    for (let iy = -6; iy <= 6; iy++) {
      const x = ix * 0.2;
      const y = iy * 0.2;
      if (Math.hypot(x + 0.6, y) >= 0.59 && Math.hypot(x - 0.6, y) >= 0.59) {
        twoHolePts.push(point([x, y]));
      }
    }
  }
  const twoHoleHull = concave(featureCollection(twoHolePts), { maxEdge: 40 });
  assertValidSimpleRings(t, twoHoleHull, "two holes touching at pinch");

  // Bow-tie: two edge-disconnected squares touching at single vertex (0.6, 0.4)
  const bowtiePts = [];
  for (let ix = 0; ix <= 6; ix++) {
    for (let iy = 0; iy <= 4; iy++) {
      if (ix === 3 && iy !== 2) continue;
      bowtiePts.push(point([ix * 0.2, iy * 0.2]));
    }
  }
  const bowtieHull = concave(featureCollection(bowtiePts), { maxEdge: 35 });
  assertValidSimpleRings(t, bowtieHull, "bowtie pinch");
  t.equal(
    bowtieHull?.geometry.type,
    "MultiPolygon",
    "bowtie pinch splits into MultiPolygon"
  );

  // Island inside a hole
  const islandPts = [];
  for (let ix = -10; ix <= 10; ix++) {
    for (let iy = -10; iy <= 10; iy++) {
      const x = ix * 0.2;
      const y = iy * 0.2;
      const r = Math.hypot(x, y);
      if (r <= 0.45 || r >= 1.2) {
        islandPts.push(point([x, y]));
      }
    }
  }
  const islandHull = concave(featureCollection(islandPts), { maxEdge: 40 });
  assertValidSimpleRings(t, islandHull, "island inside a hole");
  t.equal(
    islandHull?.geometry.type,
    "MultiPolygon",
    "island inside hole emits MultiPolygon"
  );

  t.end();
});

test("concave -- co-circular polygons (circle16/24/32)", (t) => {
  for (const n of [16, 24, 32]) {
    const circlePts = Array.from({ length: n }, (_, i) => {
      const a = (2 * Math.PI * i) / n;
      return point([Math.cos(a), Math.sin(a)]);
    });
    const hull = concave(featureCollection(circlePts));
    assertValidSimpleRings(t, hull, `circle${n}`);
    t.equal(hull?.geometry.type, "Polygon", `circle${n} is Polygon`);
    if (hull && hull.geometry.type === "Polygon") {
      t.equal(
        hull.geometry.coordinates.length,
        1,
        `circle${n} has exactly 1 ring (no sliver holes)`
      );
      t.equal(
        hull.geometry.coordinates[0].length,
        n + 1,
        `circle${n} exterior has ${n + 1} coordinates`
      );
      const expectedArea = 0.5 * n * Math.sin((2 * Math.PI) / n);
      const actualArea = geometryPlanarArea(hull.geometry);
      t.ok(
        Math.abs(actualArea - expectedArea) < 1e-9,
        `circle${n} area matches exact regular ${n}-gon`
      );
    }
  }
  t.end();
});

test("concave -- 3D deduplication and mixed 2D/3D points", (t) => {
  // Duplicate XY points with differing Z values must deduplicate cleanly
  const dup3d = featureCollection(
    [
      [0.521, 1.61, 10],
      [1.082, 1.38, 11],
      [0.002, 1.635, 12],
      [0.023, 0.211, 13],
      [0.793, 1.342, 14],
      [0.732, 0.129, 15],
      [0.678, 1.453, 16],
      [0.506, 0.375, 17],
      [0.916, 1.532, 18],
      [0.984, 0.546, 19],
      [0.521, 1.61, 500],
      [1.082, 1.38, 600],
      [0.002, 1.635, 700],
    ].map((c) => point(c))
  );
  const hullDup3d = concave(dup3d);
  assertValidSimpleRings(t, hullDup3d, "3D duplicate XY");
  t.equal(hullDup3d?.geometry.type, "Polygon", "3D duplicate XY is Polygon");
  if (hullDup3d && hullDup3d.geometry.type === "Polygon") {
    t.equal(
      hullDup3d.geometry.coordinates.length,
      1,
      "3D duplicate XY produces single clean exterior ring"
    );
    const all3dCoords = hullDup3d.geometry.coordinates[0].every(
      (c) => c.length === 3
    );
    t.ok(all3dCoords, "homogeneous 3D duplicate XY preserves finite Z coords");
  }

  // Mixed 2D and 3D points must not emit undefined/null Z coordinates
  const mixed = featureCollection([
    point([0, 0, 100]),
    point([1, 0]),
    point([1, 1]),
    point([0, 1]),
    point([0.5, 0.5]),
  ]);
  const hullMixed = concave(mixed, { maxEdge: 200 });
  assertValidSimpleRings(t, hullMixed, "mixed 2D/3D");
  if (hullMixed && hullMixed.geometry.type === "Polygon") {
    const all2d = hullMixed.geometry.coordinates[0].every(
      (c) => c.length === 2
    );
    t.ok(all2d, "mixed 2D/3D output emits clean 2D coordinates");
  }

  t.end();
});

test("concave -- RFC 7946 antimeridian unwrapping", (t) => {
  const fijiRFC7946 = featureCollection([
    point([179.8, -16.8]),
    point([179.9, -16.8]),
    point([179.9, -16.9]),
    point([179.8, -16.9]),
    point([-179.9, -16.8]),
    point([-179.8, -16.8]),
    point([-179.8, -16.9]),
    point([-179.9, -16.9]),
  ]);

  const mergedHull = concave(fijiRFC7946, {
    maxEdge: 50,
    units: "kilometers",
  });
  assertValidSimpleRings(t, mergedHull, "antimeridian Fiji maxEdge=50km");
  if (mergedHull) {
    const area = geometryPlanarArea(mergedHull.geometry);
    t.ok(
      Math.abs(area - 0.04) < 1e-9,
      `antimeridian hull area is 0.04 deg^2 (got ${area})`
    );
  }

  // Smaller maxEdge separates the two islands cleanly
  const splitHull = concave(fijiRFC7946, {
    maxEdge: 18,
    units: "kilometers",
  });
  assertValidSimpleRings(t, splitHull, "antimeridian Fiji split maxEdge=18km");
  t.equal(
    splitHull?.geometry.type,
    "MultiPolygon",
    "antimeridian split returns MultiPolygon"
  );
  if (splitHull) {
    const area = geometryPlanarArea(splitHull.geometry);
    t.ok(
      Math.abs(area - 0.02) < 1e-9,
      `antimeridian split area is 0.02 deg^2 (got ${area})`
    );
  }

  t.end();
});

test("concave -- dense small-scale clouds (1e-7 deg)", (t) => {
  for (const scale of [1e-7, 1e-9]) {
    const pts = [];
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        pts.push(point([10 + i * scale, 50 + j * scale]));
      }
    }
    const hull = concave(featureCollection(pts), { maxEdge: 100 });
    assertValidSimpleRings(t, hull, `dense 4x4 scale=${scale}`);
    if (hull) {
      const expected = 9 * scale * scale;
      const actual = geometryPlanarArea(hull.geometry);
      t.ok(
        Math.abs(actual - expected) <= 1e-5 * expected,
        `dense scale=${scale} exact planar area`
      );
    }
  }
  t.end();
});

test("concave -- outlier scale, convexity, and precision edge cases", (t) => {
  // Dense tiny cluster + distant outlier (Blocker 1 & Blocker 2 regressions)
  for (const delta of [1e-8, 1e-10]) {
    const clusterWithOutlier = featureCollection([
      point([10, 50]),
      point([19.7, 59.3]),
      point([19.7 + delta, 59.3]),
      point([19.7, 59.3 + delta]),
    ]);
    const hull = concave(clusterWithOutlier, { maxEdge: 1 });
    assertValidSimpleRings(t, hull, `dense cluster delta=${delta} + outlier`);
    t.equal(
      hull?.geometry.type,
      "Polygon",
      `dense cluster delta=${delta} + outlier returns Polygon`
    );
    if (hull) {
      const expected = 0.5 * delta * delta;
      const actual = geometryPlanarArea(hull.geometry);
      t.ok(
        Math.abs(actual - expected) <= 1e-5 * expected,
        `dense cluster delta=${delta} + outlier preserves triangle area`
      );
    }
  }

  // 5x5 holed dense grid (scale=1e-9) + distant outlier: exterior & hole must not swap
  {
    const scale = 1e-9;
    const pts = [point([10, 50])];
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) {
        if (i === 2 && j === 2) continue;
        pts.push(point([19.7 + i * scale, 59.3 + j * scale]));
      }
    }
    const maxEdgeMeters = scale * 111320 * 1.6;
    const hull = concave(featureCollection(pts), {
      maxEdge: maxEdgeMeters,
      units: "meters",
    });
    assertValidSimpleRings(t, hull, "dense 5x5 holed grid 1e-9 + outlier");
    t.equal(
      hull?.geometry.type,
      "Polygon",
      "dense 5x5 holed grid 1e-9 + outlier returns Polygon"
    );
    if (hull && hull.geometry.type === "Polygon") {
      t.equal(
        hull.geometry.coordinates.length,
        2,
        "dense 5x5 holed grid 1e-9 + outlier has exterior + 1 hole"
      );
      const extArea = Math.abs(ringSignedArea(hull.geometry.coordinates[0]));
      const holeArea = Math.abs(ringSignedArea(hull.geometry.coordinates[1]));
      t.ok(
        extArea > holeArea && holeArea > 0,
        "dense 5x5 holed grid 1e-9 + outlier keeps exterior strictly larger than hole"
      );
    }
  }

  // Near-boundary interior point must not produce a dented convex hull (Blocker 2)
  for (const eps of [1e-8, 1e-9]) {
    const unitWithNearEdge = featureCollection([
      point([0, 0]),
      point([1, 0]),
      point([1, 1]),
      point([0, 1]),
      point([0.5, eps]),
    ]);
    const hull = concave(unitWithNearEdge);
    assertValidSimpleRings(t, hull, `near-edge convex hull eps=${eps}`);
    t.equal(
      hull?.geometry.type,
      "Polygon",
      `near-edge eps=${eps} returns Polygon`
    );
    if (hull && hull.geometry.type === "Polygon") {
      t.equal(
        hull.geometry.coordinates[0].length,
        5,
        `near-edge eps=${eps} emits 4-vertex convex square (not dented pentagon)`
      );
      const area = geometryPlanarArea(hull.geometry);
      t.ok(
        Math.abs(area - 1.0) < 1e-12,
        `near-edge eps=${eps} convex hull has exact unit area`
      );
    }
  }

  // Non-origin thin diagonal needle must not cancel convexHullArea to 0 (Polish 1)
  {
    const needle = featureCollection([
      point([0, 1]),
      point([1, 0]),
      point([0.5, 0.5 + 1e-12]),
    ]);
    const hull = concave(needle);
    assertValidSimpleRings(t, hull, "non-origin thin needle");
    if (hull) {
      const expected = 0.5e-12;
      const actual = geometryPlanarArea(hull.geometry);
      t.ok(
        Math.abs(actual - expected) <= 1e-3 * expected,
        "non-origin thin needle preserves exact area"
      );
    }
  }

  t.end();
});

test("concave -- 1-ULP reprojection jitter never collapses hull or holes", (t) => {
  // Repro 1: toWgs84(toMercator(point([-28.25, 0]))) -> [-28.250000000000004, 0]
  // Previously collapsed under (x - minX) and returned empty MultiPolygon.
  {
    const hull = concave(
      featureCollection([
        point([-120, 0]),
        point([-28.25, 0]),
        point([-28.250000000000004, 0]),
        point([-27.25, 0]),
        point([-28.25, 1]),
      ]),
      { maxEdge: 200 }
    );
    assertValidSimpleRings(t, hull, "1-ULP Mercator round-trip triangle");
    t.equal(
      hull?.geometry.type,
      "Polygon",
      "1-ULP Mercator round-trip returns Polygon (not empty MultiPolygon)"
    );
    if (hull && hull.geometry.type === "Polygon") {
      t.equal(
        hull.geometry.coordinates.length,
        1,
        "1-ULP Mercator round-trip has 1 ring"
      );
      const area = geometryPlanarArea(hull.geometry);
      t.ok(
        Math.abs(area - 0.5) < 1e-12,
        `1-ULP Mercator round-trip area is 0.5 deg^2 (got ${area})`
      );
    }
  }

  // Repro 2a: pure convex hull with 1-ULP lon jitter must not tear 50% of area
  {
    const hull = concave(
      featureCollection([
        point([-120, -10]),
        point([-120, 10]),
        point([-28.25, 0]),
        point([-28.250000000000004, 0]),
        point([10, -10]),
        point([10, 10]),
      ])
    );
    assertValidSimpleRings(t, hull, "1-ULP lon jitter convex hull");
    t.equal(
      hull?.geometry.type,
      "Polygon",
      "1-ULP lon jitter convex hull is single Polygon"
    );
    if (hull && hull.geometry.type === "Polygon") {
      t.equal(
        hull.geometry.coordinates[0].length,
        5,
        "1-ULP lon jitter convex hull has 4 exterior vertices"
      );
      const area = geometryPlanarArea(hull.geometry);
      t.ok(
        Math.abs(area - 2600) < 1e-9,
        `1-ULP lon jitter convex hull area is 2600 deg^2 (got ${area})`
      );
    }
  }

  // Repro 2b: pure convex hull with 1-ULP lat jitter
  // toWgs84(toMercator(point([0, -12.9]))) -> [0, -12.899999999999999]
  {
    const hull = concave(
      featureCollection([
        point([-10, -60]),
        point([10, -60]),
        point([0, -12.9]),
        point([0, -12.899999999999999]),
        point([-10, 20]),
        point([10, 20]),
      ])
    );
    assertValidSimpleRings(t, hull, "1-ULP lat jitter convex hull");
    t.equal(
      hull?.geometry.type,
      "Polygon",
      "1-ULP lat jitter convex hull is single Polygon"
    );
    if (hull && hull.geometry.type === "Polygon") {
      t.equal(
        hull.geometry.coordinates[0].length,
        5,
        "1-ULP lat jitter convex hull has 4 exterior vertices"
      );
      const area = geometryPlanarArea(hull.geometry);
      t.ok(
        Math.abs(area - 1600) < 1e-9,
        `1-ULP lat jitter convex hull area is 1600 deg^2 (got ${area})`
      );
    }
  }

  // Repro 3: holed 5x5 grid + outlier + 1e-14 jitter on [10.4, 40.2] preserves hole
  {
    const pts = [point([-120, 40])];
    for (let ix = 0; ix < 5; ix++) {
      for (let iy = 0; iy < 5; iy++) {
        if (ix === 2 && iy === 2) continue;
        pts.push(point([10 + ix * 0.2, 40 + iy * 0.2]));
      }
    }
    pts.push(point([10.4 + 1e-14, 40.2]));
    const hull = concave(featureCollection(pts), { maxEdge: 35 });
    assertValidSimpleRings(t, hull, "holed 5x5 grid + outlier + 1e-14 jitter");
    t.equal(
      hull?.geometry.type,
      "Polygon",
      "holed 5x5 grid + jitter returns single Polygon"
    );
    if (hull && hull.geometry.type === "Polygon") {
      t.equal(
        hull.geometry.coordinates.length,
        2,
        "holed 5x5 grid + jitter preserves exterior + hole ring"
      );
      const area = geometryPlanarArea(hull.geometry);
      t.ok(
        Math.abs(area - 0.56) < 1e-9,
        `holed 5x5 grid + jitter area is 0.56 deg^2 (got ${area})`
      );
    }
  }

  // Repro 4: exterior vertex [20, 5] must not be dropped when [10, 10] has 1e-14 jitter
  {
    const hull = concave(
      featureCollection([
        point([-120, 0]),
        point([0, 0]),
        point([10, 0]),
        point([10, 10]),
        point([10 + 1e-14, 10]),
        point([0, 10]),
        point([20, 5]),
      ])
    );
    assertValidSimpleRings(t, hull, "1e-14 jitter with exterior vertex");
    t.equal(
      hull?.geometry.type,
      "Polygon",
      "1e-14 jitter with exterior vertex returns Polygon"
    );
    if (hull && hull.geometry.type === "Polygon") {
      const hasRightVertex = hull.geometry.coordinates[0].some(
        (c) => c[0] === 20 && c[1] === 5
      );
      t.ok(hasRightVertex, "exterior vertex [20, 5] is preserved on hull");
      const area = geometryPlanarArea(hull.geometry);
      t.ok(
        Math.abs(area - 750) < 1e-9,
        `hull area with [20, 5] is 750 deg^2 (got ${area})`
      );
    }
  }

  // Micro-triangle separated by 1e-14 near -28.25 with distant outlier [-120, 0]
  {
    const delta = 1e-14;
    const hull = concave(
      featureCollection([
        point([-120, 0]),
        point([-28.25, 0]),
        point([-28.25 + delta, 0]),
        point([-28.25, delta]),
      ]),
      { maxEdge: 1 }
    );
    assertValidSimpleRings(t, hull, "1e-14 micro-triangle + outlier");
    t.equal(
      hull?.geometry.type,
      "Polygon",
      "1e-14 micro-triangle + outlier returns Polygon"
    );
  }

  // Extreme +/-1e308 span with underflowing near-origin pair stays valid via normPts dedup
  {
    const hull = concave(
      featureCollection([
        point([-1e308, -1e308]),
        point([1e308, -1e308]),
        point([0, 1e308]),
        point([0, 0]),
        point([1e-300, 0]),
      ])
    );
    t.equal(
      hull?.geometry.type,
      "Polygon",
      "extreme +/-1e308 span with underflowing pair returns Polygon"
    );
    if (hull && hull.geometry.type === "Polygon") {
      t.equal(
        hull.geometry.coordinates[0].length,
        4,
        "extreme +/-1e308 triangle has 3 distinct vertices (closed length 4)"
      );
    }
  }

  t.end();
});

test("concave -- antimeridian MultiPolygon keeps straddling hole-island coherent", (t) => {
  // Outer annulus straddling lon=180 + inner island strictly east of 180 inside the hole
  const pts = [];
  for (let ix = -10; ix <= 10; ix++) {
    for (let iy = -10; iy <= 10; iy++) {
      const dx = ix * 0.1;
      const dy = iy * 0.1;
      const r = Math.hypot(dx, dy);
      const inOuter = r >= 0.7;
      const inIsland = dx >= 0.1 && dx <= 0.3 && Math.abs(dy) <= 0.15;
      if (inOuter || inIsland) {
        const rawLon = 180 + dx;
        const lon = rawLon > 180 ? rawLon - 360 : rawLon;
        pts.push(point([lon, dy]));
      }
    }
  }
  const hull = concave(featureCollection(pts), { maxEdge: 20 });
  assertValidSimpleRings(t, hull, "antimeridian annulus + east hole-island");
  t.equal(
    hull?.geometry.type,
    "MultiPolygon",
    "antimeridian annulus + east island emits MultiPolygon"
  );
  if (hull && hull.geometry.type === "MultiPolygon") {
    t.equal(
      hull.geometry.coordinates.length,
      2,
      "antimeridian annulus + east island has 2 components"
    );
    const outerPoly = hull.geometry.coordinates.find((p) => p.length === 2);
    const islandPoly = hull.geometry.coordinates.find((p) => p.length === 1);
    t.ok(outerPoly && islandPoly, "has holed outer polygon and island polygon");
    if (outerPoly && islandPoly) {
      const holeLons = outerPoly[1].map((c) => c[0]);
      const islandLons = islandPoly[0].map((c) => c[0]);
      const allLons = hull.geometry.coordinates.flat(2).map((c) => c[0]);
      const span = Math.max(...allLons) - Math.min(...allLons);
      t.ok(
        span <= 2.01,
        `coherent unwrapped bbox lon span <= 2.01 deg (got ${span})`
      );
      t.ok(
        Math.min(...islandLons) >= Math.min(...holeLons) &&
          Math.max(...islandLons) <= Math.max(...holeLons),
        "east island remains inside straddling outer hole (not ejected by 360 deg)"
      );
    }
  }

  // Non-straddling antimeridian MultiPolygon (fijiRFC7946 at maxEdge=18) still restores to [-180, 180]
  const fijiRFC7946 = featureCollection([
    point([179.8, -16.8]),
    point([179.9, -16.8]),
    point([179.9, -16.9]),
    point([179.8, -16.9]),
    point([-179.9, -16.8]),
    point([-179.8, -16.8]),
    point([-179.8, -16.9]),
    point([-179.9, -16.9]),
  ]);
  const splitHull = concave(fijiRFC7946, {
    maxEdge: 18,
    units: "kilometers",
  });
  t.equal(
    splitHull?.geometry.type,
    "MultiPolygon",
    "non-straddling Fiji split returns MultiPolygon"
  );
  if (splitHull && splitHull.geometry.type === "MultiPolygon") {
    const lons = splitHull.geometry.coordinates.flat(2).map((c) => c[0]);
    const allWrapped = lons.every((lon) => lon >= -180 && lon <= 180);
    t.ok(
      allWrapped,
      "non-straddling Fiji split restores east island into [-180, 180]"
    );
    const hasWest = lons.some((lon) => lon > 179 && lon < 180);
    const hasEast = lons.some((lon) => lon > -180 && lon < -179);
    t.ok(
      hasWest && hasEast,
      "non-straddling Fiji split has both [179.8, 179.9] and [-179.9, -179.8]"
    );
  }

  t.end();
});
