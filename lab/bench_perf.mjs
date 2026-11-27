import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGES_DIR = path.resolve(__dirname, "..", "packages");

async function loadTurfFn(pkgName, exportName) {
  const distPath = path.join(PACKAGES_DIR, pkgName, "dist", "index.js");
  const mod = await import(pathToFileURL(distPath).href);
  const fn = mod[exportName] ?? mod.default;
  if (typeof fn !== "function") {
    throw new Error(`Could not load ${exportName} from ${distPath}`);
  }
  return fn;
}

// Deterministic Mulberry32 PRNG
function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function float64ToHex(val) {
  const buf = Buffer.allocUnsafe(8);
  buf.writeDoubleBE(val, 0);
  return buf.toString("hex");
}

function hashCoords(geojson) {
  const hash = crypto.createHash("sha256");
  const buf = Buffer.allocUnsafe(8);
  let vertexCount = 0;
  let ringCount = 0;

  function writePos(pos) {
    vertexCount += 1;
    buf.writeDoubleBE(pos[0], 0);
    hash.update(buf);
    buf.writeDoubleBE(pos[1], 0);
    hash.update(buf);
  }

  function walkGeom(geom) {
    if (!geom) return;
    switch (geom.type) {
      case "Feature":
        walkGeom(geom.geometry);
        break;
      case "FeatureCollection":
        for (const f of geom.features) walkGeom(f);
        break;
      case "LineString":
        ringCount += 1;
        for (const p of geom.coordinates) writePos(p);
        break;
      case "MultiLineString":
        for (const line of geom.coordinates) {
          ringCount += 1;
          for (const p of line) writePos(p);
        }
        break;
      case "Polygon":
        for (const ring of geom.coordinates) {
          ringCount += 1;
          for (const p of ring) writePos(p);
        }
        break;
      case "MultiPolygon":
        for (const poly of geom.coordinates) {
          for (const ring of poly) {
            ringCount += 1;
            for (const p of ring) writePos(p);
          }
        }
        break;
      default:
        break;
    }
  }

  walkGeom(geojson);
  return {
    ringCount,
    vertexCount,
    coordsSha256: hash.digest("hex").slice(0, 16),
  };
}

function makeStarRing(cx, cy, rMin, rMax, nUnique, ccw, rng) {
  const ring = new Array(nUnique + 1);
  const step = (2 * Math.PI) / nUnique;
  for (let i = 0; i < nUnique; i++) {
    const idx = ccw ? i : nUnique - 1 - i;
    const angle = idx * step;
    // Smooth multi-frequency modulation + tiny jitter -> realistic complex polygon
    const wave =
      0.5 +
      0.25 * Math.sin(angle * 17) +
      0.15 * Math.cos(angle * 73) +
      0.1 * (rng() - 0.5);
    const rad = rMin + (rMax - rMin) * Math.max(0, Math.min(1, wave));
    ring[i] = [cx + rad * Math.cos(angle), cy + rad * Math.sin(angle)];
  }
  ring[nUnique] = [ring[0][0], ring[0][1]];
  return ring;
}

function makeHoledPolygon(cx, cy, outerUnique, holeUnique, rng) {
  const outer = makeStarRing(cx, cy, 4.0, 8.0, outerUnique, true, rng);
  const hole = makeStarRing(cx, cy, 1.0, 2.5, holeUnique, false, rng);
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [outer, hole],
    },
  };
}

function makeNoisyCollinearCoords(totalPts, closed, rng) {
  // Construct 100k vertices using exact dyadic-rational & axis-aligned segments so
  // intermediate collinear points have exact zero cross-product in IEEE-754 and
  // heavily exercise cleanCoords' collinear-removal hot path alongside duplicates.
  const pts = [];
  const corners = 2000;
  const step = (2 * Math.PI) / corners;
  const target = closed ? totalPts - 1 : totalPts;

  const snapDyadic = (v) => Math.round(v * 64) / 64;
  const baseCorners = [];
  for (let i = 0; i < corners; i++) {
    const ang = i * step;
    const rad = 5.0 + 1.8 * Math.sin(ang * 13) + 0.6 * Math.cos(ang * 41);
    const x = snapDyadic(10.0 + rad * Math.cos(ang));
    const y = snapDyadic(20.0 + rad * Math.sin(ang));
    if (i > 0 && i % 2 === 1) {
      // Alternate axis-aligned stair steps and exact dyadic diagonal segments
      baseCorners.push([x, baseCorners[i - 1][1]]);
    } else {
      baseCorners.push([x, y]);
    }
  }

  let segIdx = 0;
  const subdiv = 32; // power of 2 -> k / 32 is exact in IEEE-754
  while (pts.length < target) {
    const a = baseCorners[segIdx % corners];
    const b = baseCorners[(segIdx + 1) % corners];
    pts.push([a[0], a[1]]);
    const r = rng();
    if (r < 0.25 && pts.length < target) {
      pts.push([a[0], a[1]]);
    }
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    for (let k = 1; k < subdiv && pts.length < target; k++) {
      const t = k / subdiv;
      const p = [a[0] + t * dx, a[1] + t * dy];
      pts.push(p);
      if (k % 8 === 0 && pts.length < target) {
        pts.push([p[0], p[1]]);
      }
    }
    segIdx += 1;
  }

  if (closed) {
    pts.push([pts[0][0], pts[0][1]]);
  }
  return pts;
}

function clonePolygonFeature(feat) {
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: feat.geometry.coordinates.map((ring) =>
        ring.map((pt) => [pt[0], pt[1]])
      ),
    },
  };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return sorted[idx];
}

function summarizeTimings(samplesMs) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianMs =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const meanMs = sorted.reduce((acc, v) => acc + v, 0) / sorted.length;
  return {
    rounds: samplesMs.length,
    min_ms: Number(sorted[0].toFixed(4)),
    median_ms: Number(medianMs.toFixed(4)),
    mean_ms: Number(meanMs.toFixed(4)),
    p95_ms: Number(percentile(sorted, 95).toFixed(4)),
    max_ms: Number(sorted[sorted.length - 1].toFixed(4)),
    ops_per_sec: medianMs > 0 ? Number((1000 / medianMs).toFixed(2)) : null,
  };
}

function runScenario(scenario, warmupRounds, measureRounds) {
  // Warmup
  for (let i = 0; i < warmupRounds; i++) {
    const input = scenario.prepare ? scenario.prepare() : undefined;
    scenario.run(input);
  }

  // Measured rounds
  const samples = [];
  let lastDigest = null;
  for (let i = 0; i < measureRounds; i++) {
    const input = scenario.prepare ? scenario.prepare() : undefined;
    const t0 = performance.now();
    const out = scenario.run(input);
    const t1 = performance.now();
    samples.push(t1 - t0);
    const digest = scenario.digest(out);
    if (lastDigest !== null) {
      const a = JSON.stringify(lastDigest);
      const b = JSON.stringify(digest);
      if (a !== b) {
        throw new Error(
          `Non-deterministic output in ${scenario.id}: ${a} !== ${b}`
        );
      }
    }
    lastDigest = digest;
  }

  return {
    id: scenario.id,
    op: scenario.op,
    description: scenario.description,
    ...summarizeTimings(samples),
    checksum: lastDigest,
  };
}

function parseArgs(argv) {
  const opts = {
    warmup: 2,
    rounds: 9,
    seed: 20261128,
    filter: null,
    out: path.join(__dirname, "artifacts", "bench_baseline.json"),
    compare: null,
  };
  for (const arg of argv) {
    if (arg.startsWith("--warmup=")) opts.warmup = Number(arg.split("=")[1]);
    else if (arg.startsWith("--rounds="))
      opts.rounds = Number(arg.split("=")[1]);
    else if (arg.startsWith("--seed=")) opts.seed = Number(arg.split("=")[1]);
    else if (arg.startsWith("--filter=")) opts.filter = arg.split("=")[1];
    else if (arg.startsWith("--out=")) opts.out = arg.split("=")[1];
    else if (arg.startsWith("--compare=")) opts.compare = arg.split("=")[1];
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const [booleanPointInPolygon, area, bbox, simplify, cleanCoords] =
    await Promise.all([
      loadTurfFn("turf-boolean-point-in-polygon", "booleanPointInPolygon"),
      loadTurfFn("turf-area", "area"),
      loadTurfFn("turf-bbox", "bbox"),
      loadTurfFn("turf-simplify", "simplify"),
      loadTurfFn("turf-clean-coords", "cleanCoords"),
    ]);

  const rng = createRng(opts.seed);

  // Fixture 1: 100,000-vertex holed polygon (89,999 outer + 9,999 hole unique -> 100,000 positions total)
  const poly100k = makeHoledPolygon(10.0, 20.0, 89999, 9999, rng);

  // Fixture 2: 100-vertex holed polygon (79 outer + 19 hole unique -> 100 positions total)
  const poly100 = makeHoledPolygon(10.0, 20.0, 79, 19, rng);

  // Fixture 3: 1,000 test points around (10, 20)
  const pts1k = Array.from({ length: 1000 }, () => [
    10.0 + (rng() - 0.5) * 18.0,
    20.0 + (rng() - 0.5) * 18.0,
  ]);

  // Fixture 4: 100,000 test points around (10, 20)
  const pts100k = Array.from({ length: 100000 }, () => [
    10.0 + (rng() - 0.5) * 18.0,
    20.0 + (rng() - 0.5) * 18.0,
  ]);

  // Fixture 5: 10,000 small polygons FeatureCollection
  const polys10kFc = {
    type: "FeatureCollection",
    features: Array.from({ length: 10000 }, (_, idx) => {
      const cx = -150 + (idx % 300);
      const cy = -60 + Math.floor(idx / 300) * 3.5;
      const outer = makeStarRing(cx, cy, 0.2, 0.4, 8, true, rng);
      if (idx % 4 === 0) {
        const hole = makeStarRing(cx, cy, 0.05, 0.1, 6, false, rng);
        return {
          type: "Feature",
          properties: {},
          geometry: { type: "Polygon", coordinates: [outer, hole] },
        };
      }
      return {
        type: "Feature",
        properties: {},
        geometry: { type: "Polygon", coordinates: [outer] },
      };
    }),
  };

  // Fixture 6: 100,000-point MultiPoint & FeatureCollection<Point>
  const multiPoint100k = {
    type: "MultiPoint",
    coordinates: pts100k,
  };
  const points100kFc = {
    type: "FeatureCollection",
    features: pts100k.map((c) => ({
      type: "Feature",
      properties: {},
      geometry: { type: "Point", coordinates: c },
    })),
  };

  // Fixture 7: 100,000-vertex noisy collinear/duplicate LineString and Polygon for cleanCoords
  const noisyLine100k = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: makeNoisyCollinearCoords(100000, false, rng),
    },
  };
  const noisyPolyOuter = makeNoisyCollinearCoords(90000, true, rng);
  const noisyPolyHole = makeStarRing(10.0, 20.0, 1.0, 2.0, 9999, false, rng);
  const noisyPoly100k = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [noisyPolyOuter, noisyPolyHole],
    },
  };

  function pipDigest(bits) {
    let insideCount = 0;
    const bytes = Buffer.alloc(Math.ceil(bits.length / 8));
    for (let i = 0; i < bits.length; i++) {
      if (bits[i]) {
        insideCount += 1;
        bytes[i >> 3] |= 1 << (i & 7);
      }
    }
    return {
      totalPoints: bits.length,
      insideCount,
      bitmaskSha256: crypto
        .createHash("sha256")
        .update(bytes)
        .digest("hex")
        .slice(0, 16),
    };
  }

  const scenarios = [
    {
      id: "pip_100k_poly_1k_pts",
      op: "booleanPointInPolygon",
      description: "100k-vertex holed polygon x 1,000 points",
      run: () => {
        const res = new Uint8Array(pts1k.length);
        for (let i = 0; i < pts1k.length; i++) {
          res[i] = booleanPointInPolygon(pts1k[i], poly100k) ? 1 : 0;
        }
        return res;
      },
      digest: pipDigest,
    },
    {
      id: "pip_100_poly_100k_pts",
      op: "booleanPointInPolygon",
      description: "100-vertex holed polygon x 100,000 points",
      run: () => {
        const res = new Uint8Array(pts100k.length);
        for (let i = 0; i < pts100k.length; i++) {
          res[i] = booleanPointInPolygon(pts100k[i], poly100) ? 1 : 0;
        }
        return res;
      },
      digest: pipDigest,
    },
    {
      id: "area_100k_poly_holed",
      op: "area",
      description: "100k-vertex holed polygon",
      run: () => area(poly100k),
      digest: (val) => ({ value: val, ieee754Hex: float64ToHex(val) }),
    },
    {
      id: "area_10k_polys_fc",
      op: "area",
      description: "FeatureCollection of 10,000 small polygons",
      run: () => area(polys10kFc),
      digest: (val) => ({ value: val, ieee754Hex: float64ToHex(val) }),
    },
    {
      id: "bbox_100k_poly",
      op: "bbox",
      description: "100k-vertex holed polygon",
      run: () => bbox(poly100k, { recompute: true }),
      digest: (b) => ({ bbox: b, ieee754Hex: b.map(float64ToHex) }),
    },
    {
      id: "bbox_100k_multipoint",
      op: "bbox",
      description: "100,000-point MultiPoint",
      run: () => bbox(multiPoint100k, { recompute: true }),
      digest: (b) => ({ bbox: b, ieee754Hex: b.map(float64ToHex) }),
    },
    {
      id: "bbox_100k_points_fc",
      op: "bbox",
      description: "FeatureCollection of 100,000 Point features",
      run: () => bbox(points100kFc, { recompute: true }),
      digest: (b) => ({ bbox: b, ieee754Hex: b.map(float64ToHex) }),
    },
    {
      id: "simplify_100k_poly_hq_false_clone",
      op: "simplify",
      description:
        "100k-vertex holed polygon (tol=0.01, highQuality=false, mutate=false)",
      run: () =>
        simplify(poly100k, {
          tolerance: 0.01,
          highQuality: false,
          mutate: false,
        }),
      digest: hashCoords,
    },
    {
      id: "simplify_100k_poly_hq_true_clone",
      op: "simplify",
      description:
        "100k-vertex holed polygon (tol=0.01, highQuality=true, mutate=false)",
      run: () =>
        simplify(poly100k, {
          tolerance: 0.01,
          highQuality: true,
          mutate: false,
        }),
      digest: hashCoords,
    },
    {
      id: "simplify_100k_poly_hq_false_mutate",
      op: "simplify",
      description:
        "100k-vertex holed polygon (tol=0.01, highQuality=false, mutate=true)",
      prepare: () => clonePolygonFeature(poly100k),
      run: (input) =>
        simplify(input, { tolerance: 0.01, highQuality: false, mutate: true }),
      digest: hashCoords,
    },
    {
      id: "simplify_100k_poly_hq_true_mutate",
      op: "simplify",
      description:
        "100k-vertex holed polygon (tol=0.01, highQuality=true, mutate=true)",
      prepare: () => clonePolygonFeature(poly100k),
      run: (input) =>
        simplify(input, { tolerance: 0.01, highQuality: true, mutate: true }),
      digest: hashCoords,
    },
    {
      id: "cleanCoords_100k_line_collinear_dups",
      op: "cleanCoords",
      description: "100k-vertex LineString with collinear & duplicate points",
      run: () => cleanCoords(noisyLine100k, { mutate: false }),
      digest: hashCoords,
    },
    {
      id: "cleanCoords_100k_poly_collinear_dups",
      op: "cleanCoords",
      description:
        "100k-vertex holed Polygon with collinear & duplicate points",
      run: () => cleanCoords(noisyPoly100k, { mutate: false }),
      digest: hashCoords,
    },
  ];

  const selected = opts.filter
    ? scenarios.filter((s) => s.id.includes(opts.filter))
    : scenarios;

  const results = [];
  for (const sc of selected) {
    results.push(runScenario(sc, opts.warmup, opts.rounds));
  }

  const report = {
    meta: {
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      platform: `${os.platform()} ${os.arch()}`,
      cpuModel: os.cpus()[0]?.model ?? "unknown",
      cpuCount: os.cpus().length,
      seed: opts.seed,
      warmupRounds: opts.warmup,
      measureRounds: opts.rounds,
    },
    benchmarks: results,
  };

  if (opts.out) {
    const outPath = path.resolve(opts.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  // Console table
  console.log(
    `Turf.js Performance Benchmark (node=${report.meta.nodeVersion}, rounds=${opts.rounds}, warmup=${opts.warmup}, seed=${opts.seed})`
  );
  console.log(`CPU: ${report.meta.cpuModel} (${report.meta.platform})\n`);
  console.log(
    `${"Scenario".padEnd(38)} ${"Med(ms)".padStart(9)} ${"P95(ms)".padStart(9)} ${"Min(ms)".padStart(9)} ${"Ops/s".padStart(9)}  Checksum`
  );
  console.log("-".repeat(105));
  for (const r of results) {
    const opsStr = r.ops_per_sec === null ? "N/A" : r.ops_per_sec.toFixed(2);
    console.log(
      `${r.id.padEnd(38)} ${r.median_ms.toFixed(3).padStart(9)} ${r.p95_ms.toFixed(3).padStart(9)} ${r.min_ms.toFixed(3).padStart(9)} ${opsStr.padStart(9)}  ${JSON.stringify(r.checksum)}`
    );
  }

  if (opts.compare) {
    const base = JSON.parse(fs.readFileSync(opts.compare, "utf8"));
    const baseById = new Map(base.benchmarks.map((b) => [b.id, b]));
    console.log(`\nComparison vs baseline (${opts.compare}):`);
    let mismatchCount = 0;
    for (const r of results) {
      const prev = baseById.get(r.id);
      if (!prev) continue;
      const speedupStr =
        r.median_ms > 0
          ? `${(prev.median_ms / r.median_ms).toFixed(2)}x`
          : "N/A";
      const exactMatch =
        JSON.stringify(prev.checksum) === JSON.stringify(r.checksum);
      if (!exactMatch) mismatchCount += 1;
      console.log(
        `  ${r.id.padEnd(38)} ${prev.median_ms.toFixed(4)}ms -> ${r.median_ms.toFixed(4)}ms (${speedupStr}) | output=${exactMatch ? "EXACT_MATCH" : "DIFF"}`
      );
    }
    if (mismatchCount > 0) {
      process.exitCode = 2;
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
