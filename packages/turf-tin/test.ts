import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { featureCollection, point } from "@turf/helpers";
import type { FeatureCollection, Point, Polygon, Position } from "geojson";
import { tin } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const points = loadJsonFileSync(path.join(__dirname, "test", "Points.json"));

test("tin - z property", (t) => {
  const expected = loadJsonFileSync(path.join(__dirname, "test", "Tin.json"));
  const tinned = tin(points, "elevation");
  t.equal(tinned.features[0].geometry.type, "Polygon");
  t.equal(tinned.features.length, 24);
  t.deepEqual(tinned, expected, "tinned polygons match");
  if (process.env.REGEN) {
    fs.writeFileSync(
      path.join(__dirname, "test", "Tin.json"),
      JSON.stringify(tinned, null, 2)
    );
  }
  t.end();
});

test("tin - z coordinate", (t) => {
  const expected = loadJsonFileSync(path.join(__dirname, "test", "Tin-z.json"));
  const tinned = tin(points);
  t.equal(tinned.features[0].geometry.type, "Polygon");
  t.equal(tinned.features.length, 24);
  t.deepEqual(tinned, expected, "tinned polygons match");
  if (process.env.REGEN) {
    fs.writeFileSync(
      path.join(__dirname, "test", "Tin-z.json"),
      JSON.stringify(tinned, null, 2)
    );
  }
  t.end();
});

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let r = Math.imul(a ^ (a >>> 15), 1 | a);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function keyXY(p: Position): string {
  return `${p[0] === 0 ? 0 : p[0]},${p[1] === 0 ? 0 : p[1]}`;
}

const T_SPLIT = 134217729;

function tDiff(a: number, b: number): [number, number] {
  const s = a - b;
  const bv = a - s;
  return [a - (s + bv) + (bv - b), s];
}

function tProd(a: number, b: number): [number, number] {
  const p = a * b;
  const ca = T_SPLIT * a;
  const ahi = ca - (ca - a);
  const alo = a - ahi;
  const cb = T_SPLIT * b;
  const bhi = cb - (cb - b);
  const blo = b - bhi;
  return [alo * blo - (p - ahi * bhi - alo * bhi - ahi * blo), p];
}

function tGrow(e: number[], b: number): number[] {
  const h: number[] = [];
  let q = b;
  for (let i = 0; i < e.length; i++) {
    const now = e[i];
    const qNew = q + now;
    const bv = qNew - q;
    const err = q - (qNew - bv) + (now - bv);
    if (err !== 0) h.push(err);
    q = qNew;
  }
  if (q !== 0 || h.length === 0) h.push(q);
  return h;
}

function tAdd(e: number[], f: number[], s = 1): number[] {
  let h = e;
  for (let i = 0; i < f.length; i++) if (f[i] !== 0) h = tGrow(h, s * f[i]);
  return h;
}

function tMul(e: number[], f: number[]): number[] {
  let h: number[] = [0];
  for (let i = 0; i < e.length; i++) {
    if (e[i] === 0) continue;
    for (let j = 0; j < f.length; j++) {
      if (f[j] === 0) continue;
      const [err, prod] = tProd(e[i], f[j]);
      if (err !== 0) h = tGrow(h, err);
      if (prod !== 0) h = tGrow(h, prod);
    }
  }
  return h;
}

function tCross(ax: number[], ay: number[], bx: number[], by: number[]) {
  return tAdd(tMul(ax, by), tMul(ay, bx), -1);
}

function exactOrientTest(a: Position, b: Position, c: Position): number {
  const l = (a[0] - c[0]) * (b[1] - c[1]);
  const r = (a[1] - c[1]) * (b[0] - c[0]);
  const det = l - r;
  if (Math.abs(det) > 3.3306690738754716e-16 * (Math.abs(l) + Math.abs(r))) {
    return det;
  }
  const res = tCross(
    tDiff(a[0], c[0]),
    tDiff(a[1], c[1]),
    tDiff(b[0], c[0]),
    tDiff(b[1], c[1])
  );
  return res[res.length - 1];
}

function exactInCircleCwTest(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  p: [number, number]
): boolean {
  const adx = a[0] - p[0];
  const ady = a[1] - p[1];
  const bdx = b[0] - p[0];
  const bdy = b[1] - p[1];
  const cdx = c[0] - p[0];
  const cdy = c[1] - p[1];
  const bc = bdx * cdy;
  const cb = cdx * bdy;
  const ca = cdx * ady;
  const ac = adx * cdy;
  const ab = adx * bdy;
  const ba = bdx * ady;
  const al = adx * adx + ady * ady;
  const bl = bdx * bdx + bdy * bdy;
  const cl = cdx * cdx + cdy * cdy;
  const det = al * (bc - cb) + bl * (ca - ac) + cl * (ab - ba);
  const perm =
    (Math.abs(bc) + Math.abs(cb)) * al +
    (Math.abs(ca) + Math.abs(ac)) * bl +
    (Math.abs(ab) + Math.abs(ba)) * cl;
  if (Math.abs(det) > 1.1102230246251565e-15 * perm) return det < 0;
  const lift = (u: [number, number]) => {
    const x = tDiff(u[0], p[0]);
    const y = tDiff(u[1], p[1]);
    return [x, y, tAdd(tMul(x, x), tMul(y, y))] as const;
  };
  const [ax, ay, alE] = lift(a);
  const [bx, by, blE] = lift(b);
  const [cx, cy, clE] = lift(c);
  const res = tAdd(
    tAdd(tMul(alE, tCross(bx, by, cx, cy)), tMul(blE, tCross(cx, cy, ax, ay))),
    tMul(clE, tCross(ax, ay, bx, by))
  );
  return res[res.length - 1] < 0;
}

function assertValidCwTin(
  t: test.Test,
  fc: FeatureCollection<Point>,
  out: FeatureCollection<Polygon>,
  label: string,
  expectedTris?: number
) {
  const uniq = new Map<string, [number, number]>();
  for (const f of fc.features) {
    const c = f.geometry.coordinates;
    const k = keyXY(c);
    if (!uniq.has(k)) uniq.set(k, [c[0], c[1]]);
  }
  const n = uniq.size;
  if (expectedTris !== undefined) {
    t.equal(out.features.length, expectedTris, `${label}: triangle count`);
  }
  const halfEdges = new Set<string>();
  const edgeOpp = new Map<string, [number, number]>();
  const visited = new Set<string>();
  let allCw = true;
  let noAlias = true;
  let noDupEdge = true;
  let triArea2 = 0;

  for (const f of out.features) {
    const ring = f.geometry.coordinates[0];
    if (ring.length !== 4 || ring[0] === ring[3]) noAlias = false;
    const [a, b, c] = ring;
    if (!(exactOrientTest(a, b, c) < 0)) allCw = false;
    triArea2 += -(
      (b[0] - a[0]) * (c[1] - a[1]) -
      (b[1] - a[1]) * (c[0] - a[0])
    );
    const ka = keyXY(a);
    const kb = keyXY(b);
    const kc = keyXY(c);
    visited.add(ka);
    visited.add(kb);
    visited.add(kc);
    const pa: [number, number] = [a[0], a[1]];
    const pb: [number, number] = [b[0], b[1]];
    const pc: [number, number] = [c[0], c[1]];
    const edges: [string, [number, number]][] = [
      [`${ka}|${kb}`, pc],
      [`${kb}|${kc}`, pa],
      [`${kc}|${ka}`, pb],
    ];
    for (const [e, opp] of edges) {
      if (halfEdges.has(e)) noDupEdge = false;
      halfEdges.add(e);
      edgeOpp.set(e, opp);
    }
  }
  let noDelViol = true;
  for (const [e, w] of edgeOpp) {
    const [ku, kv] = e.split("|");
    const opp = edgeOpp.get(`${kv}|${ku}`);
    if (!opp || ku > kv) continue;
    const u = uniq.get(ku)!;
    const v = uniq.get(kv)!;
    if (exactInCircleCwTest(u, v, w, opp)) noDelViol = false;
  }
  t.ok(noAlias, `${label}: closed rings without reference aliasing`);
  t.ok(allCw, `${label}: all triangles strictly CW`);
  t.ok(noDupEdge, `${label}: no duplicate half-edges (no overlap)`);
  t.ok(noDelViol, `${label}: no Delaunay circumcircle violations`);
  t.equal(visited.size, n, `${label}: all unique vertices covered`);

  const bNext = new Map<string, string>();
  for (const e of halfEdges) {
    const [u, v] = e.split("|");
    if (!halfEdges.has(`${v}|${u}`)) bNext.set(u, v);
  }
  t.equal(
    out.features.length,
    2 * n - bNext.size - 2,
    `${label}: satisfies Euler triangulation count`
  );

  const start = bNext.keys().next().value as string;
  const o = uniq.get(start)!;
  let cur = start;
  let hullArea2 = 0;
  let steps = 0;
  while (steps <= bNext.size) {
    const nxt = bNext.get(cur)!;
    const p1 = uniq.get(cur)!;
    const p2 = uniq.get(nxt)!;
    hullArea2 +=
      (p1[0] - o[0]) * (p2[1] - o[1]) - (p2[0] - o[0]) * (p1[1] - o[1]);
    cur = nxt;
    steps++;
    if (cur === start) break;
  }
  hullArea2 = -hullArea2;
  t.equal(steps, bNext.size, `${label}: single boundary cycle`);
  t.ok(
    Math.abs(triArea2 - hullArea2) <= 1e-9 * hullArea2,
    `${label}: triangle area matches convex hull area`
  );
}

test("tin - duplicate (x, y) points deduplicate without overlap", (t) => {
  for (let seed = 1; seed <= 20; seed++) {
    const rng = mulberry32(seed);
    const feats = Array.from({ length: 15 }, (_, i) =>
      point([-75 + rng(), 40 + rng()], { z: i })
    );
    feats.push(point([...feats[5].geometry.coordinates], { z: 99 }));
    const fc = featureCollection(feats);
    assertValidCwTin(t, fc, tin(fc, "z"), `dup seed ${seed}`);
  }

  const rng7 = mulberry32(7);
  const cloud = Array.from({ length: 20 }, (_, i) =>
    point([-75 + rng7(), 40 + rng7()], { z: i })
  );
  cloud.push(
    point([...cloud[3].geometry.coordinates], { z: 99 }),
    point([...cloud[7].geometry.coordinates], { z: 100 }),
    point([...cloud[12].geometry.coordinates], { z: 101 })
  );
  const dup3 = featureCollection(cloud);
  assertValidCwTin(t, dup3, tin(dup3, "z"), "dup 3pts in 20pt cloud", 32);

  // Interleaved duplicate on shared X preserves first occurrence's z
  const sharedX = featureCollection([
    point([0, 0], { z: 1 }),
    point([0, 10], { z: 2 }),
    point([5, 2], { z: 3 }),
    point([5, 8], { z: 4 }),
    point([5, 2], { z: 999 }),
    point([10, 0], { z: 5 }),
    point([10, 10], { z: 6 }),
  ]);
  const sharedOut = tin(sharedX, "z");
  assertValidCwTin(t, sharedX, sharedOut, "shared X interleaved dup", 6);
  const has999 = sharedOut.features.some((f) => {
    const p = f.properties ?? {};
    return p.a === 999 || p.b === 999 || p.c === 999;
  });
  t.notOk(has999, "duplicate keeps first input point z value");

  // -0 vs +0 deduplication and all-identical inputs
  const negZero = featureCollection([
    point([0, 0]),
    point([-0, -0]),
    point([1, 0]),
    point([0, 1]),
  ]);
  assertValidCwTin(t, negZero, tin(negZero), "neg zero dup", 1);

  const allSame = featureCollection([
    point([1, 2]),
    point([1, 2]),
    point([1, 2]),
  ]);
  t.equal(tin(allSame).features.length, 0, "all identical points -> 0 tris");
  t.end();
});

test("tin - co-circular polygons and regular grids", (t) => {
  const circles: [string, number, number, number, number][] = [
    ["circle8_midlat", -75, 40, 0.1, 8],
    ["cocircular_16_unit", 0, 0, 1, 16],
    ["cocircular_16_sf_100m", -122.4194, 37.7749, 0.001, 16],
    ["cocircular_32_unit", 0, 0, 1, 32],
    ["cocircular_32_sf_1m", -122.4194, 37.7749, 1e-5, 32],
  ];
  for (const [label, cx, cy, r, n] of circles) {
    const fc = featureCollection(
      Array.from({ length: n }, (_, k) => {
        const th = (2 * Math.PI * k) / n;
        return point([cx + r * Math.cos(th), cy + r * Math.sin(th)], { z: k });
      })
    );
    assertValidCwTin(t, fc, tin(fc, "z"), label, n - 2);
  }

  const grid = featureCollection(
    Array.from({ length: 5 }, (_, ix) =>
      Array.from({ length: 5 }, (_, iy) =>
        point([-122.4 + ix * 1e-6, 37.7 + iy * 1e-6], { z: ix + iy })
      )
    ).flat()
  );
  assertValidCwTin(t, grid, tin(grid, "z"), "grid 5x5 sf 1e-6", 32);
  t.end();
});

test("tin - high-aspect-ratio corridors cover full convex hull", (t) => {
  const rngRoad = mulberry32(77);
  const road = featureCollection(
    Array.from({ length: 25 }, (_, i) =>
      point(
        [-122.4 + i * 0.004 + rngRoad() * 0.0005, 37.7 + rngRoad() * 0.0001],
        { z: i }
      )
    )
  );
  assertValidCwTin(t, road, tin(road, "z"), "road_10km_x_10m", 40);

  const rngStrip = mulberry32(123);
  const strip = featureCollection(
    Array.from({ length: 20 }, (_, i) =>
      point([i * 0.5 + rngStrip() * 0.1, rngStrip() * 0.001], { z: i })
    )
  );
  assertValidCwTin(t, strip, tin(strip, "z"), "strip_10deg_x_0p001deg", 29);

  const rngVert = mulberry32(124);
  const vstrip = featureCollection(
    Array.from({ length: 20 }, (_, i) =>
      point([rngVert() * 0.001, i * 0.5 + rngVert() * 0.1], { z: i })
    )
  );
  assertValidCwTin(t, vstrip, tin(vstrip, "z"), "strip_vert_10000_to_1", 30);

  const rngDiag = mulberry32(125);
  const c = Math.SQRT1_2;
  const dstrip = featureCollection(
    Array.from({ length: 20 }, (_, i) => {
      const u = i * 0.5 + rngDiag() * 0.1;
      const v = rngDiag() * 0.001;
      return point([-75 + u * c - v * c, 40 + u * c + v * c], { z: i });
    })
  );
  assertValidCwTin(t, dstrip, tin(dstrip, "z"), "strip_diag_10000_to_1", 33);
  t.end();
});

test("tin - sub-meter and large-offset survey clouds", (t) => {
  const specs: [string, number, number, number][] = [
    ["sf_1m", -122.4194, 37.7749, 1e-5],
    ["sf_20cm", -122.4194, 37.7749, 2e-6],
    ["sf_10cm", -122.4194, 37.7749, 1e-6],
    ["sf_5cm", -122.4194, 37.7749, 5e-7],
    ["origin_10cm", 0, 0, 1e-6],
    ["utm_1cm", 500000, 4500000, 0.01],
  ];
  for (const [label, x0, y0, span] of specs) {
    const rng = mulberry32(42);
    const fc = featureCollection(
      Array.from({ length: 25 }, (_, i) =>
        point([x0 + rng() * span, y0 + rng() * span], { z: i })
      )
    );
    assertValidCwTin(t, fc, tin(fc, "z"), label, 38);
  }
  t.end();
});

test("tin - properties, dimensions, validation, and non-aliasing", (t) => {
  // 2D without z prop emits empty properties (no { a, b, c: undefined })
  const out2d = tin(
    featureCollection([point([0, 0]), point([1, 0]), point([0, 1])])
  );
  t.equal(out2d.features.length, 1);
  t.deepEqual(Object.keys(out2d.features[0].properties ?? {}), []);
  const ring2d = out2d.features[0].geometry.coordinates[0];
  t.notEqual(ring2d[0], ring2d[3], "closing coordinate is not aliased");

  // Mixed 2D/3D without z emits clean 2D on mixed triangle, 3D on full-3D triangle
  const outMixed = tin(
    featureCollection([
      point([0, 0, 10]),
      point([0, 1, 20]),
      point([1, 0, 30]),
      point([1, 1]),
    ])
  );
  t.equal(outMixed.features.length, 2);
  for (const f of outMixed.features) {
    const ring = f.geometry.coordinates[0];
    const dims = new Set(ring.map((c) => c.length));
    t.equal(dims.size, 1, "triangle ring has uniform coordinate dimension");
    t.ok(
      ring.every((c) => c.every((v) => typeof v === "number")),
      "no undefined values in mixed 2D/3D coordinates"
    );
  }

  // 4D XYZM preserves z coordinate
  const out4d = tin(
    featureCollection([
      point([0, 0, 10, 1]),
      point([1, 0, 20, 2]),
      point([0, 1, 30, 3]),
    ])
  );
  t.ok(
    out4d.features[0].geometry.coordinates[0].every((c) => c.length === 3),
    "4D XYZM retains z coordinate"
  );

  // properties: null with z prop does not throw TypeError
  const nullProps = featureCollection([
    {
      type: "Feature",
      properties: { elevation: 10 },
      geometry: { type: "Point", coordinates: [0, 0] },
    },
    {
      type: "Feature",
      properties: null,
      geometry: { type: "Point", coordinates: [1, 0] },
    },
    {
      type: "Feature",
      properties: { elevation: 30 },
      geometry: { type: "Point", coordinates: [0, 1] },
    },
  ]);
  const outNullProps = tin(nullProps, "elevation");
  t.equal(outNullProps.features.length, 1);
  t.equal(outNullProps.features[0].properties?.c, undefined);

  // Zero z-property value preserved
  const outZero = tin(
    featureCollection([
      point([0, 0], { elev: 0 }),
      point([1, 0], { elev: 10 }),
      point([0, 1], { elev: 20 }),
    ]),
    "elev"
  );
  t.equal(outZero.features[0].properties?.a, 0);

  // Non-finite coordinates throw cleanly instead of returning 0 triangles
  for (const bad of [
    [NaN, 0.5],
    [Infinity, 0.5],
    [0.5, -Infinity],
    [0.5, 0.5, NaN],
  ]) {
    t.throws(
      () =>
        tin(
          featureCollection([
            point([0, 0]),
            point([1, 0]),
            point([0, 1]),
            {
              type: "Feature",
              properties: {},
              geometry: { type: "Point", coordinates: bad },
            },
          ])
        ),
      /finite numbers/,
      `rejects non-finite coord [${bad.join(", ")}]`
    );
  }

  t.throws(
    () =>
      tin({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: {},
            geometry: {
              type: "LineString",
              coordinates: [
                [0, 0],
                [1, 1],
              ],
            },
          },
        ],
      } as unknown as FeatureCollection<Point>),
    /Point features/,
    "rejects non-Point geometry"
  );

  t.throws(
    () => tin(null as unknown as FeatureCollection<Point>),
    /FeatureCollection/,
    "rejects null input"
  );

  // Collinear and < 3 points return empty FeatureCollection
  t.equal(tin(featureCollection([])).features.length, 0);
  t.equal(
    tin(featureCollection([point([0, 0]), point([1, 1]), point([2, 2])]))
      .features.length,
    0,
    "collinear points -> 0 tris"
  );

  // Sparse features array holes throw a validation Error instead of TypeError
  const sparse = new Array(4);
  sparse[0] = point([0, 0]);
  sparse[2] = point([1, 0]);
  sparse[3] = point([0, 1]);
  t.throws(
    () =>
      tin({
        type: "FeatureCollection",
        features: sparse,
      } as unknown as FeatureCollection<Point>),
    /^Error: points must only contain Point features$/,
    "rejects sparse features array holes"
  );
  t.end();
});

function makeHexGridPoints(
  bbox: [number, number, number, number],
  cellSideKm: number,
  includeCenters = false
): FeatureCollection<Point> {
  const [west, south, east, north] = bbox;
  const boxW = east - west;
  const boxH = north - south;
  const cy = (south + north) / 2;
  const rad = Math.PI / 180;
  const xDist =
    2 * 6371.0088 * Math.asin(Math.cos(cy * rad) * Math.sin((boxW * rad) / 2));
  const yDist = boxH * rad * 6371.0088;
  const cellW = ((cellSideKm * 2) / xDist) * boxW;
  const cellH = ((cellSideKm * 2) / yDist) * boxH;
  const radius = cellW / 2;
  const hexH = (Math.sqrt(3) / 2) * cellH;
  const xStep = 1.5 * radius;
  const xCount = Math.floor((boxW - cellW) / (cellW - radius / 2));
  const yCount = Math.floor((boxH - hexH) / hexH);
  const xAdj =
    (xCount * xStep - radius / 2 - boxW) / 2 - radius / 2 + xStep / 2;
  let yAdj = (boxH - yCount * hexH) / 2;
  const hasOffsetY = yCount * hexH - boxH > hexH / 2;
  if (hasOffsetY) yAdj -= hexH / 4;
  const cos = Array.from({ length: 6 }, (_, i) => Math.cos((Math.PI / 3) * i));
  const sin = Array.from({ length: 6 }, (_, i) => Math.sin((Math.PI / 3) * i));
  const feats = [];
  for (let x = 0; x <= xCount; x++) {
    for (let y = 0; y <= yCount; y++) {
      const isOdd = x % 2 === 1;
      if ((y === 0 && isOdd) || (y === 0 && hasOffsetY)) continue;
      const cx = x * xStep + west - xAdj;
      const centerY = y * hexH + south + yAdj - (isOdd ? hexH / 2 : 0);
      if (includeCenters) feats.push(point([cx, centerY]));
      for (let i = 0; i < 6; i++) {
        feats.push(
          point([cx + cos[i] * radius, centerY + sin[i] * (cellH / 2)])
        );
      }
    }
  }
  return featureCollection(feats);
}

function makeRotatedGrid(
  x0: number,
  y0: number,
  step: number,
  n: number,
  deg: number
): FeatureCollection<Point> {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const feats = [];
  for (let ix = 0; ix < n; ix++) {
    for (let iy = 0; iy < n; iy++) {
      feats.push(
        point([x0 + (ix * c - iy * s) * step, y0 + (ix * s + iy * c) * step])
      );
    }
  }
  return featureCollection(feats);
}

test("tin - hexagonal grids and rotated lattices preserve all vertices", (t) => {
  const hexCases: [string, [number, number, number, number], boolean][] = [
    ["hex_quito", [-78.55, -0.05, -78.45, 0.05], false],
    ["hex_origin", [0, 0, 0.1, 0.1], false],
    ["hex_tokyo", [139.7, 35.65, 139.8, 35.75], false],
    ["hex_london", [-0.15, 51.48, -0.05, 51.55], false],
    ["hex_london_triangles", [-0.15, 51.48, -0.05, 51.55], true],
  ];
  for (const [label, bbox, withCenters] of hexCases) {
    const fc = makeHexGridPoints(bbox, 1, withCenters);
    assertValidCwTin(t, fc, tin(fc), label);
  }

  const rotCases: [string, number, number, number, number, number][] = [
    ["rot10x10_30deg_london", -0.12, 51.5, 0.01, 10, 30],
    ["rot10x10_30deg_origin", 0, 0, 1, 10, 30],
    ["rot20x20_73p1deg_origin", 0, 0, 1, 20, 73.1],
    ["rot20x20_73p1deg_london", -0.12, 51.5, 0.01, 20, 73.1],
  ];
  for (const [label, x0, y0, step, n, deg] of rotCases) {
    const fc = makeRotatedGrid(x0, y0, step, n, deg);
    assertValidCwTin(t, fc, tin(fc), label);
  }
  t.end();
});

test("tin - collinear lines, sentinel alignments, and Sterbenz boundary", (t) => {
  // 5pt_ang60 minimal repro
  const c60 = Math.cos(Math.PI / 3);
  const s60 = Math.sin(Math.PI / 3);
  const ang60 = featureCollection([
    point([0, 0]),
    point([c60, s60]),
    point([2 * c60, 2 * s60]),
    point([3 * c60, 3 * s60]),
    point([0, 1]),
  ]);
  assertValidCwTin(t, ang60, tin(ang60), "5pt_ang60");

  // 11-pt 6-decimal GPS line + 1 off-line point
  const cg = Math.cos(0.06283185307179587);
  const sg = Math.sin(0.06283185307179587);
  const gps6dec = featureCollection([
    ...Array.from({ length: 10 }, (_, k) =>
      point([
        Number((k * 0.001 * cg).toFixed(6)),
        Number((k * 0.001 * sg).toFixed(6)),
      ])
    ),
    point([0.005, 0.01]),
  ]);
  assertValidCwTin(t, gps6dec, tin(gps6dec), "gps_6dec_11pt");

  // London 10-pt 30-deg rotated rectangle
  const c30 = Math.cos(Math.PI / 6);
  const s30 = Math.sin(Math.PI / 6);
  const rectLocal = [
    [0, 0],
    [1, 0],
    [2, 0],
    [3, 0],
    [3, 1],
    [3, 2],
    [2, 2],
    [1, 2],
    [0, 2],
    [0, 1],
  ];
  const londonRect = featureCollection(
    rectLocal.map(([u, v]) =>
      point([
        -0.12 + (u * c30 - v * s30) * 0.01,
        51.5 + (u * s30 + v * c30) * 0.01,
      ])
    )
  );
  assertValidCwTin(t, londonRect, tin(londonRect), "london_rect_10pt");

  // SF linear slope span=0.1 across representative angles
  for (const ang of [17, 45, 73, 131]) {
    const th = (Math.PI * ang) / 200;
    const c = Math.cos(th);
    const s = Math.sin(th);
    const sfLine = featureCollection([
      ...Array.from({ length: 12 }, (_, k) =>
        point([-122.4194 + (k / 11) * 0.1 * c, 37.7749 + (k / 11) * 0.1 * s])
      ),
      point([-122.4194 - 0.01 * s, 37.7749 + 0.01 * c]),
    ]);
    assertValidCwTin(t, sfLine, tin(sfLine), `sf_line_0.1_ang_${ang}`);
  }

  // S0S1 sentinel-edge alignment sweep (scale=0.1)
  for (const [ox, oy] of [
    [0, 0],
    [-122.4, 37.7],
    [-0.12, 51.5],
  ]) {
    for (const [sx, sy] of [
      [1, 0],
      [-1, 0],
    ]) {
      const s0s1 = featureCollection([
        ...Array.from({ length: 6 }, (_, k) =>
          point([ox + k * 84, oy + k * 88.2])
        ),
        point([ox + sx, oy + sy]),
      ]);
      assertValidCwTin(t, s0s1, tin(s0s1), `s0s1_${ox}_${sx}`);
    }
  }

  // Sterbenz shift boundary: xmin = 1 - EPS/2, xmax = 3 must not collapse 1-EPS/2 onto 1
  const sterbenz = featureCollection([
    point([1 - Number.EPSILON / 2, 0]),
    point([1, 0]),
    point([3, 0]),
    point([2, 1]),
    point([1 - Number.EPSILON / 2, 1]),
    point([1, 1]),
    point([3, 1]),
  ]);
  assertValidCwTin(t, sterbenz, tin(sterbenz), "sterbenz_1_minus_half_eps", 5);
  t.end();
});
