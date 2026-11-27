import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGES_DIR = path.resolve(__dirname, "..", "packages");

const SOURCE_ARG =
  process.argv.find((arg) => arg.startsWith("--source=")) ?? "--source=auto";
const SOURCE_MODE = SOURCE_ARG.split("=")[1] ?? "auto";

const OP_REGISTRY = {
  intersect: { pkg: "turf-intersect", exportName: "intersect" },
  union: { pkg: "turf-union", exportName: "union" },
  difference: { pkg: "turf-difference", exportName: "difference" },
  booleanPointInPolygon: {
    pkg: "turf-boolean-point-in-polygon",
    exportName: "booleanPointInPolygon",
  },
  booleanContains: {
    pkg: "turf-boolean-contains",
    exportName: "booleanContains",
  },
  booleanWithin: { pkg: "turf-boolean-within", exportName: "booleanWithin" },
  booleanIntersects: {
    pkg: "turf-boolean-intersects",
    exportName: "booleanIntersects",
  },
  booleanDisjoint: {
    pkg: "turf-boolean-disjoint",
    exportName: "booleanDisjoint",
  },
  booleanTouches: {
    pkg: "turf-boolean-touches",
    exportName: "booleanTouches",
  },
  booleanOverlap: {
    pkg: "turf-boolean-overlap",
    exportName: "booleanOverlap",
  },
  booleanCrosses: {
    pkg: "turf-boolean-crosses",
    exportName: "booleanCrosses",
  },
  booleanValid: { pkg: "turf-boolean-valid", exportName: "booleanValid" },
  lineIntersect: { pkg: "turf-line-intersect", exportName: "lineIntersect" },
  kinks: { pkg: "turf-kinks", exportName: "kinks" },
  unkinkPolygon: { pkg: "turf-unkink-polygon", exportName: "unkinkPolygon" },
  cleanCoords: { pkg: "turf-clean-coords", exportName: "cleanCoords" },
  simplify: { pkg: "turf-simplify", exportName: "simplify" },
  convex: { pkg: "turf-convex", exportName: "convex" },
  buffer: { pkg: "turf-buffer", exportName: "buffer" },
  distance: { pkg: "turf-distance", exportName: "distance" },
  area: { pkg: "turf-area", exportName: "area" },
  bearing: { pkg: "turf-bearing", exportName: "bearing" },
  destination: { pkg: "turf-destination", exportName: "destination" },
  pointToLineDistance: {
    pkg: "turf-point-to-line-distance",
    exportName: "pointToLineDistance",
  },
  pointToPolygonDistance: {
    pkg: "turf-point-to-polygon-distance",
    exportName: "pointToPolygonDistance",
  },
};

const loadedOps = new Map();
const loadedSources = new Map();

function decodeSpecial(value) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(decodeSpecial);
  }
  if (Object.prototype.hasOwnProperty.call(value, "$num")) {
    if (value.$num === "NaN") return Number.NaN;
    if (value.$num === "Infinity") return Number.POSITIVE_INFINITY;
    if (value.$num === "-Infinity") return Number.NEGATIVE_INFINITY;
  }
  if (value.$undef === true) {
    return undefined;
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = decodeSpecial(v);
  }
  return out;
}

function encodeSpecial(value) {
  if (value === undefined) {
    return { $undef: true };
  }
  if (typeof value === "number") {
    if (Number.isNaN(value)) return { $num: "NaN" };
    if (value === Number.POSITIVE_INFINITY) return { $num: "Infinity" };
    if (value === Number.NEGATIVE_INFINITY) return { $num: "-Infinity" };
    return value;
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(encodeSpecial);
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = encodeSpecial(v);
  }
  return out;
}

function asFeature(geojson) {
  if (
    geojson &&
    typeof geojson === "object" &&
    (geojson.type === "Feature" || geojson.type === "FeatureCollection")
  ) {
    return geojson;
  }
  return { type: "Feature", properties: {}, geometry: geojson };
}

async function loadOp(opName) {
  if (loadedOps.has(opName)) {
    return loadedOps.get(opName);
  }
  const spec = OP_REGISTRY[opName];
  if (!spec) {
    throw new Error(`Unknown Turf op: ${opName}`);
  }
  const distPath = path.join(PACKAGES_DIR, spec.pkg, "dist", "index.js");
  const tsPath = path.join(PACKAGES_DIR, spec.pkg, "index.ts");

  let targetPath;
  let kind;
  if (SOURCE_MODE === "ts") {
    targetPath = tsPath;
    kind = "ts";
  } else if (SOURCE_MODE === "dist") {
    targetPath = distPath;
    kind = "dist";
  } else if (fs.existsSync(distPath)) {
    targetPath = distPath;
    kind = "dist";
  } else {
    targetPath = tsPath;
    kind = "ts";
  }

  const mod = await import(pathToFileURL(targetPath).href);
  const fn = mod[spec.exportName] ?? mod.default;
  if (typeof fn !== "function") {
    throw new Error(
      `Export ${spec.exportName} not found in ${targetPath} (${Object.keys(mod).join(",")})`
    );
  }
  loadedOps.set(opName, fn);
  loadedSources.set(opName, kind);
  return fn;
}

async function executeOne(op, rawArgs) {
  const fn = await loadOp(op);
  const args = decodeSpecial(rawArgs);

  switch (op) {
    case "intersect":
    case "union":
    case "difference": {
      const fc = args.features
        ? args.features
        : {
            type: "FeatureCollection",
            features: [asFeature(args.geom1), asFeature(args.geom2)],
          };
      return fn(fc);
    }
    case "booleanPointInPolygon": {
      const options =
        args.ignoreBoundary !== undefined
          ? { ignoreBoundary: args.ignoreBoundary }
          : {};
      return fn(args.point, args.polygon, options);
    }
    case "booleanContains":
    case "booleanWithin":
    case "booleanTouches":
    case "booleanOverlap":
    case "booleanCrosses": {
      return fn(args.geom1, args.geom2);
    }
    case "booleanIntersects":
    case "booleanDisjoint": {
      const options =
        args.ignoreSelfIntersections !== undefined
          ? { ignoreSelfIntersections: args.ignoreSelfIntersections }
          : {};
      return fn(args.geom1, args.geom2, options);
    }
    case "booleanValid": {
      return fn(args.geom);
    }
    case "lineIntersect": {
      const options = {};
      if (args.removeDuplicates !== undefined)
        options.removeDuplicates = args.removeDuplicates;
      if (args.ignoreSelfIntersections !== undefined)
        options.ignoreSelfIntersections = args.ignoreSelfIntersections;
      return fn(args.line1, args.line2, options);
    }
    case "kinks":
    case "unkinkPolygon": {
      return fn(args.geom);
    }
    case "cleanCoords": {
      const options = args.mutate !== undefined ? { mutate: args.mutate } : {};
      return fn(args.geom, options);
    }
    case "simplify": {
      const options = {};
      if (args.tolerance !== undefined) options.tolerance = args.tolerance;
      if (args.highQuality !== undefined)
        options.highQuality = args.highQuality;
      if (args.mutate !== undefined) options.mutate = args.mutate;
      return fn(args.geom, options);
    }
    case "convex": {
      const options = {};
      if (args.concavity !== undefined) options.concavity = args.concavity;
      return fn(args.geojson, options);
    }
    case "buffer": {
      const options = {};
      if (args.units !== undefined) options.units = args.units;
      if (args.steps !== undefined) options.steps = args.steps;
      return fn(args.geom, args.radius, options);
    }
    case "distance": {
      const options = args.units !== undefined ? { units: args.units } : {};
      return fn(args.from, args.to, options);
    }
    case "area": {
      return fn(args.geojson);
    }
    case "bearing": {
      const options = args.final !== undefined ? { final: args.final } : {};
      return fn(args.start, args.end, options);
    }
    case "destination": {
      const options = args.units !== undefined ? { units: args.units } : {};
      return fn(args.origin, args.distance, args.bearing, options);
    }
    case "pointToLineDistance": {
      const options = {};
      if (args.units !== undefined) options.units = args.units;
      if (args.method !== undefined) options.method = args.method;
      return fn(args.point, args.line, options);
    }
    case "pointToPolygonDistance": {
      const options = {};
      if (args.units !== undefined) options.units = args.units;
      if (args.method !== undefined) options.method = args.method;
      return fn(args.point, args.polygon, options);
    }
    default:
      throw new Error(`Unhandled op: ${op}`);
  }
}

async function safeExecute(op, args) {
  try {
    const result = await executeOne(op, args);
    return { ok: true, result: encodeSpecial(result) };
  } catch (err) {
    const isErr = err instanceof Error;
    return {
      ok: false,
      errorType: isErr ? err.name : typeof err,
      error: isErr ? err.message : String(err),
    };
  }
}

async function handleRequest(req) {
  if (req.ping === true) {
    return {
      id: req.id,
      ok: true,
      result: {
        nodeVersion: process.version,
        sourceMode: SOURCE_MODE,
        ops: Object.keys(OP_REGISTRY),
      },
    };
  }
  if (req.info === true) {
    return {
      id: req.id,
      ok: true,
      result: {
        loadedSources: Object.fromEntries(loadedSources.entries()),
      },
    };
  }
  if (Array.isArray(req.batch)) {
    const results = [];
    for (const item of req.batch) {
      results.push(await safeExecute(item.op, item.args));
    }
    return { id: req.id, ok: true, results };
  }
  const single = await safeExecute(req.op, req.args);
  return { id: req.id, ...single };
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Number.POSITIVE_INFINITY,
});

let chain = Promise.resolve();
rl.on("line", (line) => {
  if (!line.trim()) return;
  chain = chain.then(async () => {
    let req;
    try {
      req = JSON.parse(line);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stdout.write(
        `${JSON.stringify({ id: null, ok: false, errorType: "SyntaxError", error: msg })}\n`
      );
      return;
    }
    const resp = await handleRequest(req);
    process.stdout.write(`${JSON.stringify(resp)}\n`);
  });
});

rl.on("close", () => {
  chain.finally(() => {
    process.exit(0);
  });
});
