import {
  BBox,
  Feature,
  FeatureCollection,
  GeoJSON,
  Geometry,
  GeometryCollection,
  Polygon,
  Position,
} from "geojson";
import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { center } from "@turf/center";
import { hexGrid } from "@turf/hex-grid";
import { truncate } from "@turf/truncate";
import { bbox as turfBBox } from "@turf/bbox";
import { bboxPolygon } from "@turf/bbox-polygon";
import { centroid } from "@turf/centroid";
import { featureEach } from "@turf/meta";
import { getCoord } from "@turf/invariant";
import {
  point,
  multiPoint,
  lineString,
  polygon,
  multiPolygon,
  feature,
  geometryCollection,
  featureCollection,
  Coord,
  Corners,
} from "@turf/helpers";
import { transformScale as scale } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

const fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename) as
      FeatureCollection | Feature,
  };
});

test("scale", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    let factor: number = 2,
      origin: Coord | Corners = "centroid",
      mutate = false;
    if (geojson.type === "Feature") {
      // Override any test options specified in the feature's properties.
      factor = geojson.properties?.factor ?? factor;
      origin = geojson.properties?.origin ?? origin;
      mutate = geojson.properties?.mutate ?? mutate;
    }

    const scaled = scale(geojson, factor, {
      origin: origin,
      mutate: mutate,
    });
    const result = featureCollection([]);
    featureEach(
      colorize(truncate(scaled, { precision: 6, coordinates: 3 })),
      (feature) => result.features.push(feature)
    );
    featureEach(geojson, (feature) => result.features.push(feature));
    featureEach(geojson, (feature) =>
      result.features.push(markedOrigin(feature, origin))
    );

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, result);
    t.deepEqual(result, loadJsonFileSync(directories.out + filename), name);
  }

  t.end();
});

test("scale -- throws", (t) => {
  const line = lineString([
    [10, 10],
    [12, 15],
  ]);

  // @ts-expect-error testing JS runtime for mis-typed option
  t.throws(() => scale(null, 1.5), /geojson required/);
  // @ts-expect-error testing JS runtime for mis-typed option
  t.throws(() => scale(line, null), /invalid factor/);
  t.throws(() => scale(line, 0), /invalid factor/);
  // @ts-expect-error testing JS runtime for mis-typed option
  t.throws(() => scale(line, 1.5, { origin: "foobar" }), /invalid origin/);
  // @ts-expect-error testing JS runtime for mis-typed option
  t.throws(() => scale(line, 1.5, { origin: 2 }), /invalid origin/);

  t.end();
});

test("scale -- additional params", (t) => {
  const line = lineString([
    [10, 10],
    [12, 15],
  ]);
  const bbox: BBox = [-180, -90, 180, 90];

  t.assert(scale(line, 1.5, { origin: "sw" }));
  t.assert(scale(line, 1.5, { origin: "se" }));
  t.assert(scale(line, 1.5, { origin: "nw" }));
  t.assert(scale(line, 1.5, { origin: "ne" }));
  t.assert(scale(line, 1.5, { origin: "center" }));
  t.assert(scale(line, 1.5, { origin: "centroid" }));
  // @ts-expect-error testing JS runtime for mis-typed option
  t.assert(scale(line, 1.5, { origin: null }));
  line.bbox = bbox;
  t.assert(scale(line, 1.5));
  t.end();
});

test("scale -- bbox provided", (t) => {
  const line = lineString([
    [10, 10],
    [12, 15],
  ]);
  line.bbox = [-180, -90, 180, 90];

  t.assert(scale(line, 1.5));
  t.end();
});

test("scale -- mutated input", (t) => {
  const line = lineString([
    [10, 10],
    [12, 15],
  ]);
  const lineBefore = JSON.parse(JSON.stringify(line));

  scale(line, 1.5);
  t.deepEqual(
    line,
    lineBefore,
    "mutate = undefined - input should NOT be mutated"
  );
  scale(line, 1.5, { origin: "centroid", mutate: false });
  t.deepEqual(line, lineBefore, "mutate = false - input should NOT be mutated");
  // @ts-expect-error testing JS runtime for mis-typed option
  scale(line, 1.5, { origin: "centroid", mutate: "nonBoolean" });
  t.deepEqual(
    line,
    lineBefore,
    "non-boolean mutate - input should NOT be mutated"
  );

  scale(line, 1.5, { origin: "centroid", mutate: true });
  t.deepEqual(
    truncate(line, { precision: 1 }),
    lineString([
      [9.5, 8.8],
      [12.5, 16.2],
    ]),
    "mutate = true - input should be mutated"
  );
  t.end();
});

test("scale -- mutated FeatureCollection", (t) => {
  const line = featureCollection([
    lineString([
      [10, 10],
      [12, 15],
    ]),
    lineString([
      [15, 15],
      [22, 35],
    ]),
    lineString([
      [30, 30],
      [42, 45],
    ]),
  ]);
  const lineBefore = JSON.parse(JSON.stringify(line));
  scale(line, 1.5);
  t.deepEqual(
    line,
    lineBefore,
    "mutate = undefined - input should NOT be mutated"
  );
  scale(line, 1.5, { origin: "centroid", mutate: false });
  t.deepEqual(line, lineBefore, "mutate = false - input should NOT be mutated");
  // @ts-expect-error testing JS runtime for mis-typed option
  scale(line, 1.5, { origin: "centroid", mutate: "nonBoolean" });
  t.deepEqual(
    line,
    lineBefore,
    "non-boolean mutate - input should NOT be mutated"
  );
  t.end();
});

test("scale -- Issue #895", (t) => {
  const bbox: BBox = [-122.93, 45.385, -122.294, 45.772];
  const grid = hexGrid(bbox, 2, { units: "miles" });
  featureEach(grid, (feature, index) => {
    const factor = index % 2 === 0 ? 0.4 : 0.6;
    scale(feature, factor, { origin: "centroid", mutate: true });
  });
  // Add styled GeoJSON to the result
  const poly = bboxPolygon(bbox);
  poly.properties = {
    stroke: "#F00",
    "stroke-width": 6,
    "fill-opacity": 0,
  };
  grid.features.push(poly);
  const output = directories.out + "issue-#895.geojson";
  if (process.env.REGEN) writeJsonFileSync(output, grid);
  t.deepEqual(grid, loadJsonFileSync(output));
  t.end();
});

test("scale -- geometry support", (t) => {
  const pt = point([10, 10]);
  const line = lineString([
    [10, 10],
    [12, 15],
  ]);

  t.assert(
    scale(geometryCollection([line.geometry]), 1.5),
    "geometryCollection support"
  );
  t.assert(
    scale(geometryCollection([line.geometry]).geometry, 1.5),
    "geometryCollection support"
  );
  t.assert(scale(featureCollection([line]), 1.5), "featureCollection support");
  t.assert(scale(line.geometry, 1.5), "geometry line support");
  t.assert(scale(pt.geometry, 1.5), "geometry point support");
  t.assert(scale(pt, 1.5), "geometry point support");
  t.assert(scale(pt, 1.5, { origin: pt }), "feature point support");
  t.assert(scale(pt, 1.5, { origin: pt.geometry }), "geometry point support");
  t.assert(
    scale(pt, 1.5, { origin: pt.geometry.coordinates }),
    "coordinate point support"
  );

  t.end();
});

test("scale -- factor 0 or less throws error", (t) => {
  const pt = point([10, 10]);
  t.throws(() => {
    scale(pt, 0);
  }, "should throw for zero");

  t.throws(() => {
    scale(pt, -1);
  }, "should throw for negative");

  t.end();
});

// style result
function colorize(geojson: FeatureCollection | Feature) {
  featureEach(geojson, (feature, index) => {
    // We are going to add some properties, so make sure properties attribute is
    // present.
    feature.properties = feature.properties ?? {};
    if (
      feature.geometry.type === "Point" ||
      feature.geometry.type === "MultiPoint"
    ) {
      feature.properties["marker-color"] = "#F00";
      feature.properties["marker-symbol"] = "star";
    } else {
      feature.properties["stroke"] = "#F00";
      feature.properties["stroke-width"] = 4;
    }
    if (geojson.type === "Feature") return feature;
    geojson.features[index] = feature;
  });
  return geojson;
}

test("scale -- removes stale bbox values", (t) => {
  const input = nestedGeojsonWithBboxes();
  const scaled = scale(input, 2, { origin: [0, 0] });

  t.equal(countBboxes(scaled), 0, "removes bboxes from cloned output");
  t.ok(countBboxes(input) > 0, "does not alter input by default");

  scale(input, 2, { origin: [0, 0], mutate: true });
  t.equal(countBboxes(input), 0, "removes bboxes from mutated input");
  t.end();
});

function nestedGeojsonWithBboxes() {
  const geojson = featureCollection([
    geometryCollection([
      lineString([
        [0, 0],
        [1, 1],
      ]).geometry,
    ]),
  ]);
  addBboxes(geojson);
  return geojson;
}

function addBboxes(geojson: GeoJSON | GeometryCollection): void {
  geojson.bbox = [0, 0, 1, 1];
  if (geojson.type === "Feature" && geojson.geometry) {
    addBboxes(geojson.geometry);
  } else if (geojson.type === "FeatureCollection") {
    geojson.features.forEach(addBboxes);
  } else if (geojson.type === "GeometryCollection") {
    geojson.geometries.forEach(addBboxes);
  }
}

function countBboxes(geojson: GeoJSON | GeometryCollection): number {
  let count = geojson.bbox ? 1 : 0;
  if (geojson.type === "Feature" && geojson.geometry) {
    count += countBboxes(geojson.geometry);
  } else if (geojson.type === "FeatureCollection") {
    geojson.features.forEach((feature) => (count += countBboxes(feature)));
  } else if (geojson.type === "GeometryCollection") {
    geojson.geometries.forEach((geometry) => {
      count += countBboxes(geometry);
    });
  }
  return count;
}

// define origin, as defined in transform-scale, and style it
function markedOrigin(
  geojson: Feature,
  origin: Corners | Coord | undefined,
  properties = { "marker-color": "#00F", "marker-symbol": "circle" }
) {
  // Input Geometry|Feature<Point>|Array<number>
  if (Array.isArray(origin) || typeof origin === "object")
    return point(getCoord(origin), properties);

  // Define BBox
  const [west, south, east, north] = geojson.bbox
    ? geojson.bbox
    : turfBBox(geojson);

  // Having to disable eslint below for lines which fail the no-fallthrough
  // rule, though only because of the ts-expect-error rules. Once we remove
  // southeast, bottomright, rightbottom, etc we should be able to remove all
  // these supressions.
  /* eslint-disable no-fallthrough */
  switch (origin) {
    case "sw":
    // @ts-expect-error undocumented, to be removed for v8 #techdebt
    case "southwest":
    // @ts-expect-error undocumented, to be removed for v8 #techdebt
    case "westsouth":
    // @ts-expect-error undocumented, to be removed for v8 #techdebt
    case "bottomleft":
      return point([west, south], properties);
    case "se":
    // @ts-expect-error undocumented, to be removed for v8 #techdebt
    case "southeast":
    // @ts-expect-error undocumented, to be removed for v8 #techdebt
    case "eastsouth":
    // @ts-expect-error undocumented, to be removed for v8 #techdebt
    case "bottomright":
      return point([east, south], properties);
    case "nw":
    // @ts-expect-error undocumented, to be removed for v8 #techdebt
    case "northwest":
    // @ts-expect-error undocumented, to be removed for v8 #techdebt
    case "westnorth":
    // @ts-expect-error undocumented, to be removed for v8 #techdebt
    case "topleft":
      return point([west, north], properties);
    case "ne":
    // @ts-expect-error undocumented, to be removed for v8 #techdebt
    case "northeast":
    // @ts-expect-error undocumented, to be removed for v8 #techdebt
    case "eastnorth":
    // @ts-expect-error undocumented, to be removed for v8 #techdebt
    case "topright":
      return point([east, north], properties);
    case "center":
      var cr = center(geojson);
      cr.properties = properties;
      return cr;
    default:
      var cid = centroid(geojson);
      cid.properties = properties;
      return cid;
  }
  /* eslint-enable no-fallthrough */
}

const scaleRaw = scale as unknown as (
  geojson: unknown,
  factor: unknown,
  options?: unknown
) => unknown;

function ringSignedArea(ring: Position[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return sum / 2;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

test("scale -- aliased closing vertex with mutate: true (SCALE-1)", (t) => {
  const steps = 32;
  const ringAliased: Position[] = [];
  for (let i = 0; i < steps; i++) {
    const theta = (i / steps) * 2 * Math.PI;
    ringAliased.push([0.1 * Math.cos(theta), 0.1 * Math.sin(theta), 10]);
  }
  ringAliased.push(ringAliased[0]);
  const aliasedPoly = polygon([ringAliased]);
  const unaliasedPoly = JSON.parse(
    JSON.stringify(aliasedPoly)
  ) as Feature<Polygon>;

  const mutated = scale(aliasedPoly, 2, { mutate: true });
  const cloned = scale(unaliasedPoly, 2, { mutate: false });

  t.deepEqual(
    mutated.geometry.coordinates,
    cloned.geometry.coordinates,
    "aliased closing vertex scaled once in XY and Z, matching mutate: false"
  );
  t.equal(
    mutated.geometry.coordinates[0][0][2],
    20,
    "aliased closing vertex Z scaled once (not factor^2)"
  );
  t.ok(
    ringSignedArea(mutated.geometry.coordinates[0]) > 0,
    "aliased closing vertex preserves CCW winding"
  );

  // Off-center origin reproducer (previously caused Self-intersection)
  const ringOffCenter: Position[] = [];
  for (let i = 0; i < steps; i++) {
    const theta = (i / steps) * 2 * Math.PI;
    ringOffCenter.push([0.09 * Math.cos(theta), 0.09 * Math.sin(theta)]);
  }
  ringOffCenter.push(ringOffCenter[0]);
  const aliasedOff = polygon([ringOffCenter]);
  const unaliasedOff = JSON.parse(
    JSON.stringify(aliasedOff)
  ) as Feature<Polygon>;
  const mutOff = scale(aliasedOff, 5, { origin: [0, 0.15], mutate: true });
  const clnOff = scale(unaliasedOff, 5, { origin: [0, 0.15], mutate: false });
  t.deepEqual(
    mutOff.geometry.coordinates,
    clnOff.geometry.coordinates,
    "off-center aliased closing vertex matches mutate: false without spike"
  );
  t.end();
});

test("scale -- strict validation on factor, options, origin, and coords (SCALE-2)", (t) => {
  const sq = polygon([
    [
      [9, 19],
      [11, 19],
      [11, 21],
      [9, 21],
      [9, 19],
    ],
  ]);
  const pt = point([10, 10]);
  const emptyFC = featureCollection([]);

  for (const target of [sq, pt, emptyFC]) {
    for (const badFactor of [NaN, Infinity, -Infinity, "2"]) {
      t.throws(
        () => scaleRaw(target, badFactor),
        /invalid factor/,
        `factor=${String(badFactor)} throws invalid factor on ${target.type}`
      );
    }
  }

  for (const badOpts of [null, [], false, 0, ""]) {
    t.throws(
      () => scaleRaw(sq, 2, badOpts),
      /options is invalid/,
      `options=${JSON.stringify(badOpts)} throws options is invalid`
    );
  }

  for (const badOrigin of ["", 0, false, NaN, "foobar", 2]) {
    t.throws(
      () => scaleRaw(sq, 2, { origin: badOrigin }),
      /invalid origin/,
      `origin=${String(badOrigin)} throws invalid origin`
    );
  }

  t.throws(
    () => scaleRaw(emptyFC, 2, { origin: "foobar" }),
    /invalid origin/,
    "empty FeatureCollection still validates origin"
  );
  t.throws(
    () => scaleRaw(sq, 1, { origin: "foobar" }),
    /invalid origin/,
    "factor === 1 still validates origin"
  );

  for (const badCoordOrigin of [
    [NaN, 0],
    [Infinity, 0],
    [0, 100],
    [0, -95],
  ]) {
    t.throws(
      () => scale(sq, 2, { origin: badCoordOrigin }),
      /origin/,
      `bad coordinate origin ${JSON.stringify(badCoordOrigin)} throws`
    );
    t.throws(
      () => scale(emptyFC, 2, { origin: badCoordOrigin }),
      /origin/,
      `bad coordinate origin ${JSON.stringify(badCoordOrigin)} throws on empty FC`
    );
  }

  // Non-finite input coordinate throws without partial mutation under mutate: true
  const badLine = lineString([
    [0, 0],
    [NaN, 0],
  ]);
  t.throws(
    () => scale(badLine, 2, { origin: [1, 1], mutate: true }),
    /coordinates must contain finite numbers/,
    "non-finite input coordinate throws"
  );
  t.deepEqual(
    badLine.geometry.coordinates[0],
    [0, 0],
    "input not partially mutated before validation error"
  );

  t.throws(
    () => scale(badLine, 1),
    /coordinates must contain finite numbers/,
    "factor === 1 validates NaN coordinates (mutate: false)"
  );
  t.throws(
    () => scale(badLine, 1, { origin: [0, 0] }),
    /coordinates must contain finite numbers/,
    "factor === 1 with explicit origin validates NaN coordinates"
  );
  t.throws(
    () => scale(badLine, 1, { mutate: true }),
    /coordinates must contain finite numbers/,
    "factor === 1 validates NaN coordinates (mutate: true)"
  );
  t.throws(
    () => scale(point([0, 95]), 1),
    /latitude must be between -90 and 90/,
    "factor === 1 validates out-of-range latitude"
  );
  t.throws(
    () => scale(point([0, 0, NaN]), 2),
    /coordinates must contain finite numbers/,
    "non-finite Z coordinate throws"
  );
  t.throws(
    () => scaleRaw({ type: "Invalid" }, 1, { mutate: true }),
    /unknown GeoJSON type/,
    "factor === 1 with mutate: true rejects unknown GeoJSON type"
  );

  // FeatureCollection with invalid second feature must not partially mutate first feature
  const goodFeat = lineString([
    [0, 0],
    [2, 2],
  ]);
  const badFeat = lineString([
    [0, 0],
    [NaN, 1],
  ]);
  const mixedFC = featureCollection([goodFeat, badFeat]);
  t.throws(
    () => scale(mixedFC, 2, { mutate: true }),
    /coordinates must contain finite numbers/,
    "FeatureCollection with invalid feature throws"
  );
  t.deepEqual(
    goodFeat.geometry.coordinates,
    [
      [0, 0],
      [2, 2],
    ],
    "earlier Feature in FeatureCollection is not partially mutated on error"
  );

  // Circular GeometryCollection throws cleanly without stack overflow
  const cyclicGC: GeometryCollection = {
    type: "GeometryCollection",
    geometries: [],
  };
  cyclicGC.geometries.push(cyclicGC);
  t.throws(
    () => scale(cyclicGC, 2),
    /Circular reference detected in GeometryCollection/,
    "circular GeometryCollection throws cleanly"
  );

  // Malformed bbox throws when used for bbox-based origin
  const badBboxPoly = polygon([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ]);
  badBboxPoly.bbox = [0, -95, 1, 1];
  t.throws(
    () => scale(badBboxPoly, 2, { origin: "sw" }),
    /bbox latitude must be between -90 and 90/,
    "out-of-range bbox latitude throws on bbox-based origin"
  );
  t.end();
});

test("scale -- 6D RFC 7946 bbox support in defineOrigin (SCALE-3)", (t) => {
  const mkPoly = (lon: number, bbox: BBox) => {
    const p = polygon([
      [
        [lon - 1, 19, 500],
        [lon + 1, 19, 500],
        [lon + 1, 21, 500],
        [lon - 1, 21, 500],
        [lon - 1, 19, 500],
      ],
    ]);
    p.bbox = bbox;
    return p;
  };

  const origins: Corners[] = ["sw", "se", "nw", "ne", "center"];
  for (const origin of origins) {
    const p4d = mkPoly(10, [9, 19, 11, 21]);
    const p6d = mkPoly(10, [9, 19, 500, 11, 21, 600]);
    t.deepEqual(
      scale(p6d, 2, { origin }).geometry.coordinates,
      scale(p4d, 2, { origin }).geometry.coordinates,
      `6D bbox matches 4D bbox for origin=${origin}`
    );

    // bbox[3] = 101 > 90 would previously crash when misread as north latitude
    const p4dEast = mkPoly(100, [99, 19, 101, 21]);
    const p6dEast = mkPoly(100, [99, 19, 500, 101, 21, 600]);
    t.deepEqual(
      scale(p6dEast, 2, { origin }).geometry.coordinates,
      scale(p4dEast, 2, { origin }).geometry.coordinates,
      `6D bbox with east=101 matches 4D bbox for origin=${origin}`
    );
  }
  t.end();
});

test("scale -- Point scaling with external origin, 3D/4D Z, and bbox removal (SCALE-4)", (t) => {
  const pt = point([10, 10]);
  const mp = multiPoint([[10, 10]]);
  const fc = featureCollection([point([10, 10])]);
  const gc = geometryCollection([point([10, 10]).geometry]);

  const ptScaled = scale(pt, 2, { origin: [0, 0] });
  const mpScaled = scale(mp, 2, { origin: [0, 0] });
  const fcScaled = scale(fc, 2, { origin: [0, 0] });
  const gcScaled = scale(gc, 2, { origin: [0, 0] });

  t.deepEqual(
    ptScaled.geometry.coordinates,
    mpScaled.geometry.coordinates[0],
    "Point with external origin matches MultiPoint"
  );
  t.deepEqual(
    ptScaled.geometry.coordinates,
    (fcScaled.features[0].geometry as { coordinates: Position }).coordinates,
    "Point with external origin matches FeatureCollection"
  );
  t.deepEqual(
    ptScaled.geometry.coordinates,
    (gcScaled.geometry.geometries[0] as { coordinates: Position }).coordinates,
    "Point with external origin matches GeometryCollection"
  );

  // 3D and 4D Point Z scaling without XY drift on self-origin
  const pt3d = point([10, 10, 50]);
  t.deepEqual(
    scale(pt3d, 2).geometry.coordinates,
    [10, 10, 100],
    "3D Point scales Z with zero XY drift under self-origin"
  );
  const pt4d = point([10, 10, 50, 99]);
  t.deepEqual(
    scale(pt4d, 2).geometry.coordinates,
    [10, 10, 100, 99],
    "4D Point scales Z and preserves M under self-origin"
  );

  // Stale bbox removed on Point when factor !== 1
  const ptBbox = point([10, 10], {}, { bbox: [10, 10, 10, 10] });
  t.equal(
    countBboxes(scale(ptBbox, 2, { origin: [0, 0] })),
    0,
    "Point with external origin removes stale bbox"
  );
  t.equal(
    countBboxes(scale(ptBbox, 2)),
    0,
    "Point with self-origin removes stale bbox when factor !== 1"
  );
  t.end();
});

test("scale -- South and North Pole singularities (SCALE-5)", (t) => {
  const line = lineString([
    [10, 10],
    [12, 15],
  ]);
  line.bbox = [-180, -90, 180, 90];
  for (const corner of ["sw", "se", "nw", "ne", "center"] as Corners[]) {
    const out = scale(line, 1.5, { origin: corner });
    t.ok(
      out.geometry.coordinates.every(
        (c) =>
          Number.isFinite(c[0]) &&
          Number.isFinite(c[1]) &&
          c[1] >= -90 &&
          c[1] <= 90
      ),
      `global bbox corner origin=${corner} produces valid finite coordinates`
    );
  }

  const spTri = polygon([
    [
      [0, -90],
      [10, -85],
      [0, -85],
      [0, -90],
    ],
  ]);
  const npTri = polygon([
    [
      [0, 90],
      [0, 85],
      [10, 85],
      [0, 90],
    ],
  ]);

  const spOrigin = scale(spTri, 2, { origin: [0, -90] });
  const npOrigin = scale(npTri, 2, { origin: [0, 90] });
  t.deepEqual(
    spOrigin.geometry.coordinates[0],
    [
      [0, -90],
      [10, -80],
      [0, -80],
      [0, -90],
    ],
    "South Pole origin scales meridionally without crash"
  );
  t.deepEqual(
    npOrigin.geometry.coordinates[0],
    [
      [0, 90],
      [0, 80],
      [10, 80],
      [0, 90],
    ],
    "North Pole origin scales meridionally, symmetric with South Pole"
  );

  // Centroid scaling of pole-touching triangle
  const spCentHalf = scale(spTri, 0.5);
  t.ok(
    ringSignedArea(spCentHalf.geometry.coordinates[0]) > 0,
    "South Pole triangle shrunk by 0.5x preserves CCW winding"
  );
  const spCentDouble = scale(spTri, 2);
  t.ok(
    spCentDouble.geometry.coordinates[0].every(
      (c) =>
        Number.isFinite(c[0]) &&
        Number.isFinite(c[1]) &&
        c[1] >= -90 &&
        c[1] <= 90
    ),
    "South Pole triangle scaled 2x around centroid produces valid finite coordinates"
  );
  t.ok(
    ringSignedArea(spCentDouble.geometry.coordinates[0]) > 0,
    "South Pole triangle scaled 2x around centroid preserves CCW winding"
  );

  // Holed polygon touching South Pole scaled around [0, -90]
  const spHoled = polygon([
    [
      [0, -90],
      [20, -90],
      [20, -84],
      [0, -84],
      [0, -90],
    ],
    [
      [4, -88],
      [4, -86],
      [16, -86],
      [16, -88],
      [4, -88],
    ],
  ]);
  const spHoledScaled = scale(spHoled, 2, { origin: [0, -90] });
  t.ok(
    ringSignedArea(spHoledScaled.geometry.coordinates[0]) > 0,
    "South Pole holed exterior preserves CCW winding"
  );
  t.ok(
    ringSignedArea(spHoledScaled.geometry.coordinates[1]) < 0,
    "South Pole holed interior preserves CW winding"
  );
  t.deepEqual(
    spHoledScaled.geometry.coordinates[0][1],
    [20, -90],
    "South Pole edge preserves longitude without collapsing"
  );

  // Exact arrival at South Pole from non-pole origin
  const spArriveMeridional = scale(point([0, -85]), 2, { origin: [0, -80] });
  t.deepEqual(
    spArriveMeridional.geometry.coordinates,
    [0, -90],
    "meridional arrival at South Pole succeeds cleanly"
  );
  const spArriveOblique = scale(point([5, -85]), 2, { origin: [0, -80] });
  t.equal(
    spArriveOblique.geometry.coordinates[1],
    -90,
    "oblique arrival at South Pole lands on -90"
  );
  t.ok(
    Number.isFinite(spArriveOblique.geometry.coordinates[0]),
    "oblique arrival at South Pole produces finite longitude"
  );
  t.end();
});

test("scale -- containers, null geometry, nested GC, 4D Z, and factor=1 bbox clone (SCALE-6)", (t) => {
  const nullFeat = feature(null, { name: "empty" });
  nullFeat.bbox = [0, 0, 1, 1];
  const scaledNull = scale(nullFeat, 2);
  t.equal(scaledNull.geometry, null, "Feature(null) succeeds under centroid");
  t.equal(scaledNull.bbox, undefined, "Feature(null) removes stale bbox");
  t.notEqual(scaledNull, nullFeat, "Feature(null) is cloned");

  const sq = polygon([
    [
      [9, 19],
      [11, 19],
      [11, 21],
      [9, 21],
      [9, 19],
    ],
  ]);
  const fcWithNull = featureCollection([feature(null), sq]);
  const scaledFCWithNull = scale(fcWithNull, 2);
  t.equal(
    scaledFCWithNull.features[0].geometry,
    null,
    "FeatureCollection containing Feature(null) preserves null geometry"
  );
  t.ok(
    ringSignedArea(
      (scaledFCWithNull.features[1].geometry as Polygon).coordinates[0]
    ) > 0,
    "FeatureCollection containing Feature(null) scales sibling polygon"
  );

  t.deepEqual(
    scale(featureCollection([]), 2).features,
    [],
    "empty FeatureCollection succeeds under centroid"
  );
  t.deepEqual(
    scale(geometryCollection([]), 2).geometry.geometries,
    [],
    "empty GeometryCollection succeeds under centroid"
  );

  // Nested GeometryCollection
  const nestedGC: GeometryCollection = {
    type: "GeometryCollection",
    bbox: [0, 0, 2, 2],
    geometries: [
      point([0, 0]).geometry,
      {
        type: "GeometryCollection",
        bbox: [0, 0, 2, 2],
        geometries: [
          lineString([
            [0, 0],
            [2, 0],
          ]).geometry,
        ],
      },
    ],
  };
  const scaledNested = scale(nestedGC, 2, { origin: [0, 0] });
  t.equal(
    countBboxes(scaledNested),
    0,
    "nested GeometryCollection removes all stale bboxes"
  );
  const innerLine = (scaledNested.geometries[1] as GeometryCollection)
    .geometries[0];
  t.equal(innerLine.type, "LineString", "nested GeometryCollection preserved");
  if (innerLine.type === "LineString") {
    t.ok(
      Math.abs(innerLine.coordinates[1][0] - 4) < 1e-6,
      "nested GeometryCollection coordinates scaled"
    );
  }

  // 4D coordinate Z scaling and M preservation
  const line4d = lineString([
    [0, 0, 10, 99],
    [2, 2, 20, 88],
  ]);
  const scaled4d = scale(line4d, 2);
  t.equal(scaled4d.geometry.coordinates[0][2], 20, "4D vertex 0 Z scaled");
  t.equal(scaled4d.geometry.coordinates[0][3], 99, "4D vertex 0 M preserved");
  t.equal(scaled4d.geometry.coordinates[1][2], 40, "4D vertex 1 Z scaled");
  t.equal(scaled4d.geometry.coordinates[1][3], 88, "4D vertex 1 M preserved");

  // factor === 1 deep-clones bbox arrays and returns unfrozen clone on frozen input
  const sqBbox = deepFreeze(
    polygon(
      [
        [
          [9, 19],
          [11, 19],
          [11, 21],
          [9, 21],
          [9, 19],
        ],
      ],
      {},
      { bbox: [9, 19, 11, 21] }
    )
  );
  const sameScale = scale(sqBbox, 1);
  t.notEqual(sameScale, sqBbox, "factor === 1 returns new object");
  t.notEqual(sameScale.bbox, sqBbox.bbox, "factor === 1 clones bbox array");
  t.notOk(
    Object.isFrozen(sameScale.bbox),
    "factor === 1 cloned bbox is unfrozen"
  );
  t.deepEqual(sameScale, sqBbox, "factor === 1 preserves value equality");

  const fcBbox = nestedGeojsonWithBboxes();
  const fcSame = scale(fcBbox, 1);
  t.notEqual(fcSame.bbox, fcBbox.bbox, "factor === 1 clones FC bbox");
  t.notEqual(
    fcSame.features[0].bbox,
    fcBbox.features[0].bbox,
    "factor === 1 clones nested Feature bbox"
  );
  t.end();
});

test("scale -- RFC 7946 antimeridian split and far-unwrapped longitudes (SCALE-7)", (t) => {
  const fijiSplit = multiPolygon([
    [
      [
        [179.4, -17.0],
        [180.0, -17.0],
        [180.0, -16.0],
        [179.4, -16.0],
        [179.4, -17.0],
      ],
    ],
    [
      [
        [-180.0, -17.0],
        [-179.4, -17.0],
        [-179.4, -16.0],
        [-180.0, -16.0],
        [-180.0, -17.0],
      ],
    ],
  ]);

  const fijiCentroid = scale(fijiSplit, 2);
  const p0 = fijiCentroid.geometry.coordinates[0][0];
  const p1 = fijiCentroid.geometry.coordinates[1][0];
  t.ok(ringSignedArea(p0) > 0, "Fiji east half preserves CCW winding");
  t.ok(ringSignedArea(p1) > 0, "Fiji west half preserves CCW winding");
  t.ok(
    p0.every((p) => p[0] > 178 && p[0] <= 180.01 && p[1] > -18 && p[1] < -15),
    "Fiji east half scales around antimeridian (not Null Island)"
  );
  t.ok(
    p1.every((p) => p[0] >= -180.01 && p[0] < -178 && p[1] > -18 && p[1] < -15),
    "Fiji west half scales around antimeridian (not Null Island)"
  );

  // With RFC 7946 §5.2 antimeridian bbox (4D and 6D)
  const fijiWithBbox = JSON.parse(
    JSON.stringify(fijiSplit)
  ) as typeof fijiSplit;
  fijiWithBbox.bbox = [179.4, -17.0, -179.4, -16.0];
  const fijiCenter = scale(fijiWithBbox, 2, { origin: "center" });
  t.deepEqual(
    fijiCenter.geometry.coordinates,
    fijiCentroid.geometry.coordinates,
    "Fiji RFC 7946 AM bbox center matches antimeridian centroid"
  );
  const fijiSw = scale(fijiWithBbox, 2, { origin: "sw" });
  t.ok(
    ringSignedArea(fijiSw.geometry.coordinates[0][0]) > 0 &&
      ringSignedArea(fijiSw.geometry.coordinates[1][0]) > 0,
    "Fiji RFC 7946 AM bbox sw origin preserves CCW winding on both halves"
  );
  const fijiWithBbox6D = JSON.parse(
    JSON.stringify(fijiSplit)
  ) as typeof fijiSplit;
  fijiWithBbox6D.bbox = [179.4, -17.0, 0, -179.4, -16.0, 100];
  t.deepEqual(
    scale(fijiWithBbox6D, 2, { origin: "center" }).geometry.coordinates,
    fijiCentroid.geometry.coordinates,
    "Fiji 6D RFC 7946 AM bbox center matches antimeridian centroid"
  );
  t.ok(
    fijiSw.geometry.coordinates[0][0].every((p) => p[0] > 179 && p[0] < 181),
    "Fiji sw origin keeps east half near 180"
  );
  t.ok(
    fijiSw.geometry.coordinates[1][0].every((p) => p[0] > -180 && p[0] < -178),
    "Fiji sw origin keeps west half near -180"
  );

  // Antimeridian split MultiPolygon WITH HOLES in both halves
  const fijiHoled = multiPolygon([
    [
      [
        [179.0, -17.5],
        [180.0, -17.5],
        [180.0, -15.5],
        [179.0, -15.5],
        [179.0, -17.5],
      ],
      [
        [179.2, -17.0],
        [179.2, -16.0],
        [179.8, -16.0],
        [179.8, -17.0],
        [179.2, -17.0],
      ],
    ],
    [
      [
        [-180.0, -17.5],
        [-179.0, -17.5],
        [-179.0, -15.5],
        [-180.0, -15.5],
        [-180.0, -17.5],
      ],
      [
        [-179.8, -17.0],
        [-179.8, -16.0],
        [-179.2, -16.0],
        [-179.2, -17.0],
        [-179.8, -17.0],
      ],
    ],
  ]);
  const fijiHoledScaled = scale(fijiHoled, 2);
  for (let i = 0; i < 2; i++) {
    const ext = fijiHoledScaled.geometry.coordinates[i][0];
    const hole = fijiHoledScaled.geometry.coordinates[i][1];
    t.ok(ringSignedArea(ext) > 0, `Fiji holed part ${i} exterior stays CCW`);
    t.ok(ringSignedArea(hole) < 0, `Fiji holed part ${i} hole stays CW`);
    const extMinX = Math.min(...ext.map((p) => p[0]));
    const extMaxX = Math.max(...ext.map((p) => p[0]));
    const holeMinX = Math.min(...hole.map((p) => p[0]));
    const holeMaxX = Math.max(...hole.map((p) => p[0]));
    t.ok(
      holeMinX > extMinX && holeMaxX < extMaxX,
      `Fiji holed part ${i} hole stays strictly inside exterior`
    );
  }

  // Multi-wrapped explicit origin lon=900 === 180 mod 360
  const fiji900 = scale(fijiSplit, 2, { origin: [900, -16.5] });
  const fiji180 = scale(fijiSplit, 2, { origin: [180, -16.5] });
  t.deepEqual(
    fiji900.geometry.coordinates,
    fiji180.geometry.coordinates,
    "multi-wrapped explicit origin lon=900 aligns with antimeridian cluster"
  );

  // Far-unwrapped holed polygon at lon = 540
  const far540 = polygon([
    [
      [539, 9],
      [541, 9],
      [541, 11],
      [539, 11],
      [539, 9],
    ],
    [
      [539.6, 9.6],
      [539.6, 10.4],
      [540.4, 10.4],
      [540.4, 9.6],
      [539.6, 9.6],
    ],
  ]);
  const scaled540 = scale(far540, 2);
  const lons540 = scaled540.geometry.coordinates.flat().map((p) => p[0]);
  t.ok(
    Math.max(...lons540) - Math.min(...lons540) < 5,
    "far-unwrapped lon=540 does not tear across 360 degrees"
  );
  t.ok(
    ringSignedArea(scaled540.geometry.coordinates[0]) > 0,
    "far-unwrapped outer ring stays CCW"
  );
  t.ok(
    ringSignedArea(scaled540.geometry.coordinates[1]) < 0,
    "far-unwrapped hole ring stays CW"
  );

  // Wide single polygon spanning [-100, 100] scaled 2x stays continuous & CCW
  const wideRect = polygon([
    [
      [-100, -10],
      [100, -10],
      [100, 10],
      [-100, 10],
      [-100, -10],
    ],
  ]);
  const scaledWide = scale(wideRect, 2);
  const wideOuter = scaledWide.geometry.coordinates[0];
  t.ok(
    ringSignedArea(wideOuter) > 0,
    "wide single polygon [-100..100] scaled 2x preserves CCW winding"
  );
  t.ok(
    Math.min(...wideOuter.map((p) => p[0])) < -190 &&
      Math.max(...wideOuter.map((p) => p[0])) > 190,
    "wide single polygon [-100..100] scaled 2x extends continuously past ±180"
  );
  t.end();
});

test("scale -- single-ring AM Polygon/LineString with RFC 7946 AM bbox (Blocker 1)", (t) => {
  const namedOrigins: Corners[] = [
    "centroid",
    "center",
    "sw",
    "se",
    "nw",
    "ne",
  ];
  const amBboxes: Array<{ label: string; bbox: BBox }> = [
    { label: "4D", bbox: [179.4, -17.0, -179.4, -16.0] },
    { label: "6D", bbox: [179.4, -17.0, 0, -179.4, -16.0, 100] },
  ];

  // Single-ring Polygon crossing ±180° directly with 4D and 6D RFC 7946 §5.2 AM bbox
  for (const { label, bbox } of amBboxes) {
    for (const origin of namedOrigins) {
      const singleAM = polygon([
        [
          [179.4, -17.0],
          [-179.4, -17.0],
          [-179.4, -16.0],
          [179.4, -16.0],
          [179.4, -17.0],
        ],
      ]);
      singleAM.bbox = bbox.slice() as BBox;
      const out = scale(singleAM, 2, { origin });
      const ring = out.geometry.coordinates[0];
      const lons = ring.map((p) => p[0]);
      const span = Math.max(...lons) - Math.min(...lons);
      t.ok(
        span > 2.0 && span < 3.0,
        `single-ring AM Polygon (${label} bbox, origin=${origin}) stays compact ~2.4° (got ${span.toFixed(2)}°)`
      );
      t.ok(
        ringSignedArea(ring) > 0,
        `single-ring AM Polygon (${label} bbox, origin=${origin}) preserves CCW winding`
      );
    }

    // Single LineString crossing ±180° with AM bbox
    for (const origin of namedOrigins) {
      const amLine = lineString([
        [179.4, -17.0],
        [-179.4, -16.0],
      ]);
      amLine.bbox = bbox.slice() as BBox;
      const outLine = scale(amLine, 2, { origin });
      const lons = outLine.geometry.coordinates.map((p) => p[0]);
      const span = Math.max(...lons) - Math.min(...lons);
      t.ok(
        span > 2.0 && span < 3.0,
        `AM LineString (${label} bbox, origin=${origin}) stays compact ~2.4° (got ${span.toFixed(2)}°)`
      );
    }
  }

  // Holed single-ring AM Polygon (including holes on both sides of ±180°)
  for (const origin of namedOrigins) {
    const holedAM = polygon([
      [
        [179.0, -17.5],
        [-179.0, -17.5],
        [-179.0, -15.5],
        [179.0, -15.5],
        [179.0, -17.5],
      ],
      [
        [179.5, -17.0],
        [179.5, -16.0],
        [-179.9, -16.0],
        [-179.9, -17.0],
        [179.5, -17.0],
      ],
      [
        [-179.7, -17.0],
        [-179.7, -16.0],
        [-179.3, -16.0],
        [-179.3, -17.0],
        [-179.7, -17.0],
      ],
    ]);
    holedAM.bbox = [179.0, -17.5, -179.0, -15.5];
    const out = scale(holedAM, 2, { origin });
    const ext = out.geometry.coordinates[0];
    const holeSpanning = out.geometry.coordinates[1];
    const holeNeg = out.geometry.coordinates[2];
    const extMinX = Math.min(...ext.map((p) => p[0]));
    const extMaxX = Math.max(...ext.map((p) => p[0]));
    t.ok(
      extMaxX - extMinX > 3.5 && extMaxX - extMinX < 4.5,
      `holed single-ring AM Polygon (origin=${origin}) exterior stays compact ~4°`
    );
    t.ok(
      ringSignedArea(ext) > 0,
      `holed single-ring AM Polygon (origin=${origin}) exterior stays CCW`
    );
    t.ok(
      ringSignedArea(holeSpanning) < 0 && ringSignedArea(holeNeg) < 0,
      `holed single-ring AM Polygon (origin=${origin}) holes stay CW`
    );
    t.ok(
      holeSpanning.every((p) => p[0] > extMinX && p[0] < extMaxX) &&
        holeNeg.every((p) => p[0] > extMinX && p[0] < extMaxX),
      `holed single-ring AM Polygon (origin=${origin}) keeps all holes strictly inside exterior`
    );
  }

  // Explicit Coord origins ([180, -16.5], [-180, -16.5], [900, -16.5]) on single-ring AM Polygon with AM bbox
  for (const explicitOrigin of [
    [180, -16.5],
    [-180, -16.5],
    [900, -16.5],
  ]) {
    const singleAM = polygon([
      [
        [179.4, -17.0],
        [-179.4, -17.0],
        [-179.4, -16.0],
        [179.4, -16.0],
        [179.4, -17.0],
      ],
    ]);
    singleAM.bbox = [179.4, -17.0, -179.4, -16.0];
    const out = scale(singleAM, 2, { origin: explicitOrigin });
    const ring = out.geometry.coordinates[0];
    const lons = ring.map((p) => p[0]);
    const span = Math.max(...lons) - Math.min(...lons);
    t.ok(
      span > 2.0 && span < 3.0 && ringSignedArea(ring) > 0,
      `single-ring AM Polygon with explicit origin ${JSON.stringify(explicitOrigin)} stays compact CCW`
    );
  }
  t.end();
});

test("scale -- overflow rejection and atomic mutate: true (Blocker 2)", (t) => {
  // 1. Polar origin/vertex rawLat overflow
  t.throws(
    () => scale(point([0, 10]), 1e308, { origin: [0, -90] }),
    /invalid factor/,
    "polar origin rawLat overflow throws invalid factor"
  );
  t.throws(
    () => scale(point([0, 90]), 1e308, { origin: [0, 0] }),
    /invalid factor/,
    "polar vertex rawLat overflow throws invalid factor"
  );

  // 2. Slow-path outDeltaLambda * RAD_TO_DEG and k * Math.PI overflow
  t.throws(
    () => scale(point([10, 10]), 1e308, { origin: [0, 0] }),
    /invalid factor/,
    "slow-path outDeltaLambda * RAD_TO_DEG overflow throws invalid factor"
  );
  t.throws(
    () => scale(point([10, 0]), 1e308, { origin: [0, 0] }),
    /invalid factor/,
    "equatorial slow-path overflow throws invalid factor"
  );
  t.throws(
    () => scale(point([0, 10]), 1e308, { origin: [0, 0] }),
    /invalid factor/,
    "meridional k * Math.PI overflow throws invalid factor"
  );

  // 3. 3D/4D Z overflow
  t.throws(
    () => scale(point([10, 10, 1e308]), 10),
    /invalid factor/,
    "3D Z overflow throws invalid factor"
  );
  t.throws(
    () => scale(point([10, 10, 1e308, 42]), 10),
    /invalid factor/,
    "4D Z overflow throws invalid factor"
  );

  // 4. Atomic mutate: true on LineString (vertex 0 must remain untouched if vertex 1 overflows)
  const lineAtomic = lineString(
    [
      [0.0001, 0],
      [80, 80],
    ],
    {},
    { bbox: [0.0001, 0, 80, 80] }
  );
  const lineBefore = JSON.parse(JSON.stringify(lineAtomic));
  t.throws(
    () => scale(lineAtomic, 1.5e308, { origin: [0, 0], mutate: true }),
    /invalid factor/,
    "LineString with vertex 1 overflow throws invalid factor"
  );
  t.deepEqual(
    lineAtomic,
    lineBefore,
    "LineString mutate: true is 100% atomic on overflow (vertex 0 and bbox untouched)"
  );

  // 5. Atomic mutate: true on 3D LineString when vertex 1 Z overflows
  const lineZAtomic = lineString(
    [
      [1, 1, 10],
      [2, 2, 1e308],
    ],
    {},
    { bbox: [1, 1, 2, 2] }
  );
  const lineZBefore = JSON.parse(JSON.stringify(lineZAtomic));
  t.throws(
    () => scale(lineZAtomic, 10, { mutate: true }),
    /invalid factor/,
    "LineString with Z overflow throws invalid factor"
  );
  t.deepEqual(
    lineZAtomic,
    lineZBefore,
    "LineString mutate: true is 100% atomic on Z overflow"
  );

  // 6. Atomic mutate: true on FeatureCollection (Feature 0 must remain untouched if Feature 1 overflows)
  const fcAtomic = featureCollection<Geometry>(
    [
      lineString(
        [
          [0, 0],
          [1, 1],
        ],
        {},
        { bbox: [0, 0, 1, 1] }
      ),
      point([10, 10, 1e308], {}, { bbox: [10, 10, 10, 10] }),
    ],
    { bbox: [0, 0, 10, 10] }
  );
  const fcBefore = JSON.parse(JSON.stringify(fcAtomic));
  t.throws(
    () => scale(fcAtomic, 10, { mutate: true }),
    /invalid factor/,
    "FeatureCollection with Feature 1 overflow throws invalid factor"
  );
  t.deepEqual(
    fcAtomic,
    fcBefore,
    "FeatureCollection mutate: true is 100% atomic on overflow (Feature 0 and bboxes untouched)"
  );
  t.end();
});

function lonDiffMod360(a: number, b: number): number {
  const d = ((((a - b + 180) % 360) + 360) % 360) - 180;
  return Math.abs(d);
}

test("scale -- nested geometry.bbox and per-feature bbox under explicit origin (125-1)", (t) => {
  const amCoords: Position[][] = [
    [
      [179.4, -17],
      [-179.4, -17],
      [-179.4, -16],
      [179.4, -16],
      [179.4, -17],
    ],
  ];
  const amBbox4D: BBox = [179.4, -17, -179.4, -16];
  const amBbox6D: BBox = [179.4, -17, 0, -179.4, -16, 100];
  const mkAmGeom = (bbox: BBox = amBbox4D): Polygon => ({
    type: "Polygon",
    bbox: bbox.slice() as BBox,
    coordinates: JSON.parse(JSON.stringify(amCoords)) as Position[][],
  });

  const expectedCentroid = scale(mkAmGeom(), 2).coordinates;
  const featScaled = scale(feature(mkAmGeom()), 2);
  t.deepEqual(
    featScaled.geometry.coordinates,
    expectedCentroid,
    "feature(amGeom) inherits geometry.bbox for default centroid scaling"
  );
  t.ok(
    ringSignedArea(featScaled.geometry.coordinates[0]) > 0,
    "feature(amGeom) preserves CCW winding"
  );

  const feat6D = scale(feature(mkAmGeom(amBbox6D)), 2);
  t.deepEqual(
    feat6D.geometry.coordinates,
    expectedCentroid,
    "feature(amGeom) inherits 6D geometry.bbox"
  );

  const gcFeatScaled = scale(geometryCollection([mkAmGeom()]), 2);
  const gcPoly = gcFeatScaled.geometry.geometries[0] as Polygon;
  t.deepEqual(
    gcPoly.coordinates,
    expectedCentroid,
    "geometryCollection([amGeom]) inherits nested geometry.bbox"
  );

  const bareNestedGC: GeometryCollection = {
    type: "GeometryCollection",
    geometries: [
      {
        type: "GeometryCollection",
        geometries: [mkAmGeom()],
      },
    ],
  };
  const nestedScaled = scale(bareNestedGC, 2);
  const innerPoly = (nestedScaled.geometries[0] as GeometryCollection)
    .geometries[0] as Polygon;
  t.deepEqual(
    innerPoly.coordinates,
    expectedCentroid,
    "nested GeometryCollection inherits child AM geometry.bbox"
  );

  // Named origins fall back to geometry.bbox on Feature when feature.bbox is absent
  for (const origin of ["sw", "se", "nw", "ne", "center"] as Corners[]) {
    t.deepEqual(
      scale(feature(mkAmGeom()), 2, { origin }).geometry.coordinates,
      scale(mkAmGeom(), 2, { origin }).coordinates,
      `feature(amGeom) matches raw amGeom for origin=${origin}`
    );
  }

  // Holed AM geometry wrapped in feature()
  const holedAMGeom: Polygon = {
    type: "Polygon",
    bbox: [179, -17.5, -179, -15.5],
    coordinates: [
      [
        [179, -17.5],
        [-179, -17.5],
        [-179, -15.5],
        [179, -15.5],
        [179, -17.5],
      ],
      [
        [179.5, -17],
        [179.5, -16],
        [-179.5, -16],
        [-179.5, -17],
        [179.5, -17],
      ],
    ],
  };
  const holedOut = scale(feature(holedAMGeom), 2);
  const hExt = holedOut.geometry.coordinates[0];
  const hHole = holedOut.geometry.coordinates[1];
  const hExtMinX = Math.min(...hExt.map((p) => p[0]));
  const hExtMaxX = Math.max(...hExt.map((p) => p[0]));
  t.ok(
    hExtMaxX - hExtMinX > 3.5 && hExtMaxX - hExtMinX < 4.5,
    "feature(holedAMGeom) exterior stays compact ~4 deg"
  );
  t.ok(ringSignedArea(hExt) > 0, "feature(holedAMGeom) exterior stays CCW");
  t.ok(ringSignedArea(hHole) < 0, "feature(holedAMGeom) hole stays CW");
  t.ok(
    hHole.every((p) => p[0] > hExtMinX && p[0] < hExtMaxX),
    "feature(holedAMGeom) hole stays strictly inside exterior"
  );

  // FeatureCollection with explicit origin: single AM feature & mixed [normal, AM]
  for (const origin of [
    [180, -16.5],
    [-180, -16.5],
    [900, -16.5],
    [0, 0],
  ] as Position[]) {
    const amFeat = polygon(amCoords, {}, { bbox: amBbox4D.slice() as BBox });
    const singleExpected = scale(amFeat, 2, { origin }).geometry.coordinates;
    const fcSingle = scale(featureCollection([amFeat]), 2, { origin });
    t.deepEqual(
      (fcSingle.features[0].geometry as Polygon).coordinates,
      singleExpected,
      `featureCollection([amFeat]) matches standalone amFeat for origin=${JSON.stringify(origin)}`
    );

    const normalFeat = polygon([
      [
        [-5, 0],
        [5, 0],
        [5, 10],
        [-5, 10],
        [-5, 0],
      ],
    ]);
    const normalExpected = scale(normalFeat, 2, { origin }).geometry
      .coordinates;
    const fcMixed = scale(featureCollection([normalFeat, amFeat]), 2, {
      origin,
    });
    const outNormal = (fcMixed.features[0].geometry as Polygon).coordinates[0];
    const outAm = (fcMixed.features[1].geometry as Polygon).coordinates[0];
    t.deepEqual(
      [outNormal],
      normalExpected,
      `mixed FC normalFeat matches standalone for origin=${JSON.stringify(origin)}`
    );
    t.ok(
      ringSignedArea(outNormal) > 0,
      `mixed FC normalFeat preserves CCW for origin=${JSON.stringify(origin)}`
    );
    t.deepEqual(
      [outAm],
      singleExpected,
      `mixed FC amFeat matches standalone for origin=${JSON.stringify(origin)}`
    );
    t.ok(
      ringSignedArea(outAm) > 0,
      `mixed FC amFeat preserves CCW for origin=${JSON.stringify(origin)}`
    );
  }

  // Mixed GeometryCollection([normalGeom, amGeom])
  const normalGeom: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [-5, 0],
        [5, 0],
        [5, 10],
        [-5, 10],
        [-5, 0],
      ],
    ],
  };
  const mixedGCOut = scale(geometryCollection([normalGeom, mkAmGeom()]), 2, {
    origin: [180, -16.5],
  });
  const mgNorm = (mixedGCOut.geometry.geometries[0] as Polygon).coordinates[0];
  const mgAm = (mixedGCOut.geometry.geometries[1] as Polygon).coordinates[0];
  const expectedMgNorm = scale(normalGeom, 2, { origin: [180, -16.5] })
    .coordinates[0];
  const expectedMgAm = scale(mkAmGeom(), 2, { origin: [180, -16.5] })
    .coordinates[0];
  t.deepEqual(
    mgNorm,
    expectedMgNorm,
    "mixed GC normalGeom matches standalone scaling without tearing"
  );
  t.ok(ringSignedArea(mgNorm) > 0, "mixed GC normalGeom stays CCW");
  t.deepEqual(
    mgAm,
    expectedMgAm,
    "mixed GC amGeom matches standalone AM scaling"
  );
  t.ok(
    ringSignedArea(mgAm) > 0 &&
      Math.max(...mgAm.map((p) => p[0])) - Math.min(...mgAm.map((p) => p[0])) <
        3,
    "mixed GC amGeom stays compact CCW"
  );

  // Mixed FC with heuristic AM-split MultiPolygon (no bbox) under explicit origin
  const fijiNoBbox = multiPolygon([
    [
      [
        [179.4, -17],
        [180, -17],
        [180, -16],
        [179.4, -16],
        [179.4, -17],
      ],
    ],
    [
      [
        [-180, -17],
        [-179.4, -17],
        [-179.4, -16],
        [-180, -16],
        [-180, -17],
      ],
    ],
  ]);
  const fcMixedHeuristic = scale(
    featureCollection<Geometry>([feature(normalGeom), fijiNoBbox]),
    2,
    { origin: [180, -16.5] }
  );
  const fijiMixedCoords = (
    fcMixedHeuristic.features[1].geometry as { coordinates: Position[][][] }
  ).coordinates;
  t.deepEqual(
    fijiMixedCoords,
    scale(fijiNoBbox, 2, { origin: [180, -16.5] }).geometry.coordinates,
    "mixed FC with heuristic AM-split MultiPolygon matches standalone"
  );

  // Non-AM geometry.bbox fallback in resolveOrigin
  const gNonAm: Polygon = {
    type: "Polygon",
    bbox: [0, 0, 10, 10],
    coordinates: [
      [
        [2, 2],
        [4, 2],
        [4, 4],
        [2, 4],
        [2, 2],
      ],
    ],
  };
  for (const origin of ["sw", "se", "nw", "ne", "center"] as Corners[]) {
    t.deepEqual(
      scale(feature(gNonAm), 2, { origin }).geometry.coordinates,
      scale(gNonAm, 2, { origin }).coordinates,
      `feature(nonAmGeom) falls back to geometry.bbox for origin=${origin}`
    );
  }

  // Malformed nested geometry.bbox still throws when feature.bbox is undefined
  const badNestedGeom: Polygon = {
    type: "Polygon",
    bbox: [0, -95, 1, 1],
    coordinates: gNonAm.coordinates,
  };
  t.throws(
    () => scale(feature(badNestedGeom), 2, { origin: "sw" }),
    /bbox latitude must be between -90 and 90/,
    "malformed geometry.bbox throws when used as Feature fallback origin"
  );
  const badFeatBbox = feature(gNonAm, {}, { bbox: [0, 95, 1, 1] });
  t.throws(
    () => scale(badFeatBbox, 2, { origin: "sw" }),
    /bbox latitude must be between -90 and 90/,
    "malformed feature.bbox takes precedence over valid geometry.bbox"
  );
  t.end();
});

test("scale -- shared cluster wrapK and strict |dLon| > 180 tie (125-2)", (t) => {
  // 1. Chukotka AM-split MultiPolygon with origins across (-10, +5)
  const chukotka = multiPolygon([
    [
      [
        [160, 65],
        [180, 65],
        [180, 68],
        [160, 68],
        [160, 65],
      ],
    ],
    [
      [
        [-180, 65],
        [-170, 65],
        [-170, 68],
        [-180, 68],
        [-180, 65],
      ],
    ],
  ]);
  for (const oLon of [-9, -6, -5, 0, 4]) {
    const out = scale(chukotka, 0.5, { origin: [oLon, 65] });
    const seam0 = out.geometry.coordinates[0][0][1];
    const seam1 = out.geometry.coordinates[1][0][0];
    t.ok(
      lonDiffMod360(seam0[0], seam1[0]) < 1e-9 &&
        Math.abs(seam0[1] - seam1[1]) < 1e-9,
      `Chukotka seam stays joined for origin lon=${oLon} (got ${seam0[0]} vs ${seam1[0]})`
    );
    t.ok(
      ringSignedArea(out.geometry.coordinates[0][0]) > 0 &&
        ringSignedArea(out.geometry.coordinates[1][0]) > 0,
      `Chukotka both halves stay CCW for origin lon=${oLon}`
    );
  }

  // 2. Fiji AM-split MultiPolygon with turf.bbox(fiji) = [-180, -17, 180, -16]
  const fiji = multiPolygon([
    [
      [
        [179.4, -17],
        [180, -17],
        [180, -16],
        [179.4, -16],
        [179.4, -17],
      ],
    ],
    [
      [
        [-180, -17],
        [-179.4, -17],
        [-179.4, -16],
        [-180, -16],
        [-180, -17],
      ],
    ],
  ]);
  fiji.bbox = turfBBox(fiji);
  for (const factor of [0.5, 2]) {
    const out = scale(fiji, factor, { origin: "center" });
    const seam0 = out.geometry.coordinates[0][0][1];
    const seam1 = out.geometry.coordinates[1][0][0];
    t.ok(
      lonDiffMod360(seam0[0], seam1[0]) < 1e-9 &&
        Math.abs(seam0[1] - seam1[1]) < 1e-9,
      `Fiji with turf.bbox origin=center factor=${factor} keeps seam joined (${seam0[0]} vs ${seam1[0]})`
    );
  }
  const wideSplit = multiPolygon([
    [
      [
        [170, -17],
        [180, -17],
        [180, -16],
        [170, -16],
        [170, -17],
      ],
    ],
    [
      [
        [-180, -17],
        [-170, -17],
        [-170, -16],
        [-180, -16],
        [-180, -17],
      ],
    ],
  ]);
  wideSplit.bbox = turfBBox(wideSplit);
  const wideOut = scale(wideSplit, 2, { origin: "center" });
  t.ok(
    lonDiffMod360(
      wideOut.geometry.coordinates[0][0][1][0],
      wideOut.geometry.coordinates[1][0][0][0]
    ) < 1e-9,
    "wider AM-split [170..180]/[-180..-170] with turf.bbox keeps seam joined at factor=2"
  );

  // 3. Adjacent non-AM MultiPolygon at antipodal origin [-165, 0]
  const adjMP = multiPolygon([
    [
      [
        [10, 0],
        [15, 0],
        [15, 10],
        [10, 10],
        [10, 0],
      ],
    ],
    [
      [
        [15, 0],
        [20, 0],
        [20, 10],
        [15, 10],
        [15, 0],
      ],
    ],
  ]);
  for (const oLon of [-166, -165, -164]) {
    const out = scale(adjMP, 0.5, { origin: [oLon, 0] });
    const shared0 = out.geometry.coordinates[0][0][1];
    const shared1 = out.geometry.coordinates[1][0][0];
    t.ok(
      Math.abs(shared0[0] - shared1[0]) < 1e-9 &&
        Math.abs(shared0[1] - shared1[1]) < 1e-9,
      `adjacent non-AM MP shared vertex stays identical at origin lon=${oLon} (${shared0[0]} vs ${shared1[0]})`
    );
  }

  // 4. dLon = ±180° tie does not wrap to +270°
  const ptPos180 = scale(point([180, 10]), 0.5, { origin: [0, 10] });
  const linePos180 = scale(
    lineString([
      [0, 10],
      [180, 10],
    ]),
    0.5,
    { origin: [0, 10] }
  );
  const mpPos180 = scale(
    multiPoint([
      [0, 10],
      [180, 10],
    ]),
    0.5,
    { origin: [0, 10] }
  );
  t.ok(
    Math.abs(ptPos180.geometry.coordinates[0] - 90) < 1e-9,
    `point([180, 10]) scaled 0.5x from [0, 10] lands at 90 (got ${ptPos180.geometry.coordinates[0]})`
  );
  t.deepEqual(
    ptPos180.geometry.coordinates,
    linePos180.geometry.coordinates[1],
    "point([180, 10]) matches lineString endpoint"
  );
  t.deepEqual(
    ptPos180.geometry.coordinates,
    mpPos180.geometry.coordinates[1],
    "point([180, 10]) matches multiPoint vertex"
  );
  const ptNeg180 = scale(point([-180, 10]), 0.5, { origin: [0, 10] });
  t.ok(
    Math.abs(ptNeg180.geometry.coordinates[0] - -90) < 1e-9,
    `point([-180, 10]) scaled 0.5x from [0, 10] lands at -90 (got ${ptNeg180.geometry.coordinates[0]})`
  );
  t.end();
});

test("scale -- post-scale AM recentering and chained scaling roundtrips (125-3)", (t) => {
  // 1. Asymmetric Fiji default centroid roundtrip (2x -> 0.5x and 2x -> 2x -> 0.25x)
  const fijiAsym = multiPolygon([
    [
      [
        [179.0, -17],
        [180.0, -17],
        [180.0, -16],
        [179.0, -16],
        [179.0, -17],
      ],
    ],
    [
      [
        [-180.0, -17],
        [-179.6, -17],
        [-179.6, -16],
        [-180.0, -16],
        [-180.0, -17],
      ],
    ],
  ]);
  const a1 = scale(fijiAsym, 2);
  const a2 = scale(a1, 0.5);
  t.ok(
    lonDiffMod360(a2.geometry.coordinates[0][0][1][0], 180) < 1e-6 &&
      lonDiffMod360(a2.geometry.coordinates[1][0][0][0], -180) < 1e-6,
    `fijiAsym 2x -> 0.5x stays at ±180 (got ${a2.geometry.coordinates[0][0][1][0]} and ${a2.geometry.coordinates[1][0][0][0]})`
  );
  t.ok(
    ringSignedArea(a2.geometry.coordinates[0][0]) > 0 &&
      ringSignedArea(a2.geometry.coordinates[1][0]) > 0,
    "fijiAsym 2x -> 0.5x preserves CCW winding on both halves"
  );
  const a3 = scale(scale(a1, 2), 0.25);
  t.ok(
    lonDiffMod360(a3.geometry.coordinates[0][0][1][0], 180) < 1e-6 &&
      lonDiffMod360(a3.geometry.coordinates[1][0][0][0], -180) < 1e-6,
    "fijiAsym 3-step 2x -> 2x -> 0.25x stays at ±180"
  );

  // 2. Symmetric Fiji sw/ne chained scaling
  const fiji = multiPolygon([
    [
      [
        [179.4, -17],
        [180.0, -17],
        [180.0, -16],
        [179.4, -16],
        [179.4, -17],
      ],
    ],
    [
      [
        [-180.0, -17],
        [-179.4, -17],
        [-179.4, -16],
        [-180.0, -16],
        [-180.0, -17],
      ],
    ],
  ]);
  const sw1 = scale(fiji, 2, { origin: "sw" });
  const sw2Centroid = scale(sw1, 0.5);
  t.ok(
    lonDiffMod360(
      sw2Centroid.geometry.coordinates[0][0][1][0],
      sw2Centroid.geometry.coordinates[1][0][0][0]
    ) < 1e-9 &&
      lonDiffMod360(sw2Centroid.geometry.coordinates[0][0][1][0], 180.6) < 0.1,
    "fiji sw 2x -> centroid 0.5x stays near antimeridian (not Null Island)"
  );
  const sw2Back = scale(sw1, 0.5, { origin: "sw" });
  t.ok(
    lonDiffMod360(sw2Back.geometry.coordinates[0][0][1][0], 180) < 1e-6 &&
      lonDiffMod360(sw2Back.geometry.coordinates[1][0][0][0], -180) < 1e-6,
    "fiji sw 2x -> sw 0.5x roundtrips to ±180"
  );

  const ne1 = scale(fiji, 2, { origin: "ne" });
  const ne2 = scale(ne1, 0.5);
  t.ok(
    lonDiffMod360(
      ne2.geometry.coordinates[0][0][1][0],
      ne2.geometry.coordinates[1][0][0][0]
    ) < 1e-9 &&
      lonDiffMod360(ne2.geometry.coordinates[0][0][1][0], 179.4) < 0.1,
    "fiji ne 2x -> centroid 0.5x stays near antimeridian"
  );

  // 3. Pulling split Fiji completely into eastern / western hemisphere
  const pullEast = scale(fiji, 0.5, { origin: [175, -16.5] });
  const pe0 = pullEast.geometry.coordinates[0][0];
  const pe1 = pullEast.geometry.coordinates[1][0];
  t.ok(
    pe0.every((p) => p[0] > 177 && p[0] < 178) &&
      pe1.every((p) => p[0] > 177 && p[0] < 178),
    `pulling fiji east places both halves in [177, 178] (part1[0]=${pe1[0][0]})`
  );
  t.ok(
    Math.abs(pe0[1][0] - pe1[0][0]) < 1e-9,
    "pulling fiji east joins seam seamlessly in planar space"
  );

  const pullWest = scale(fiji, 0.5, { origin: [-175, -16.5] });
  const pw0 = pullWest.geometry.coordinates[0][0];
  const pw1 = pullWest.geometry.coordinates[1][0];
  t.ok(
    pw0.every((p) => p[0] > -178 && p[0] < -177) &&
      pw1.every((p) => p[0] > -178 && p[0] < -177),
    `pulling fiji west places both halves in [-178, -177] (part0[0]=${pw0[0][0]})`
  );
  t.ok(
    Math.abs(pw0[1][0] - pw1[0][0]) < 1e-9,
    "pulling fiji west joins seam seamlessly in planar space"
  );

  // 4. Disjoint far-unwrapped MultiPolygon is not misclassified as AM split
  const farDisjoint = multiPolygon([
    [
      [
        [-360, 0],
        [-350, 0],
        [-350, 10],
        [-360, 10],
        [-360, 0],
      ],
    ],
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  ]);
  const farOut = scale(farDisjoint, 0.5, { origin: [-175, 5] });
  t.ok(
    farOut.geometry.coordinates[0][0][0][0] < -200 &&
      farOut.geometry.coordinates[1][0][0][0] > -100,
    "disjoint far-unwrapped MultiPolygon keeps separate non-AM coordinates"
  );
  t.end();
});

test("scale -- explicit RFC 7946 AM bbox >= 180 deg wide (125-4)", (t) => {
  const wideAMCoords: Position[][] = [
    [
      [100, -10],
      [-70, -10],
      [-70, 10],
      [100, 10],
      [100, -10],
    ],
  ];
  const wideBbox4D: BBox = [100, -10, -70, 10];
  const wideBbox6D: BBox = [100, -10, 0, -70, 10, 50];

  for (const origin of [
    "center",
    "centroid",
    "sw",
    "se",
    "nw",
    "ne",
  ] as Corners[]) {
    const wideAM = polygon(
      wideAMCoords,
      {},
      { bbox: wideBbox4D.slice() as BBox }
    );
    const out = scale(wideAM, 0.5, { origin });
    const ring = out.geometry.coordinates[0];
    const lons = ring.map((p) => p[0]);
    const span = Math.max(...lons) - Math.min(...lons);
    t.ok(
      span > 92 && span < 98,
      `190-deg wideAM 0.5x origin=${origin} span is ~95 deg (got ${span.toFixed(2)})`
    );
    t.ok(
      ringSignedArea(ring) > 800,
      `190-deg wideAM 0.5x origin=${origin} preserves CCW winding (area=${ringSignedArea(ring).toFixed(2)})`
    );
  }

  const wideCenter = scale(
    polygon(wideAMCoords, {}, { bbox: wideBbox4D.slice() as BBox }),
    0.5,
    { origin: "center" }
  ).geometry.coordinates[0];
  t.ok(
    Math.abs(Math.min(...wideCenter.map((p) => p[0])) - 147.5) < 1 &&
      Math.abs(Math.max(...wideCenter.map((p) => p[0])) - 242.5) < 1,
    "190-deg wideAM 0.5x center lands in ~[147.5, 242.5]"
  );

  t.deepEqual(
    scale(
      polygon(wideAMCoords, {}, { bbox: wideBbox6D.slice() as BBox }),
      0.5,
      { origin: "center" }
    ).geometry.coordinates,
    [wideCenter],
    "190-deg wideAM 6D bbox matches 4D bbox"
  );

  // Exact 180-deg wide AM polygon
  const exact180Coords: Position[][] = [
    [
      [170, -10],
      [-10, -10],
      [-10, 10],
      [170, 10],
      [170, -10],
    ],
  ];
  for (const origin of ["center", "centroid"] as Corners[]) {
    const p180 = polygon(exact180Coords, {}, { bbox: [170, -10, -10, 10] });
    const ring = scale(p180, 0.5, { origin }).geometry.coordinates[0];
    const span =
      Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0]));
    t.ok(
      span > 88 && span < 92 && ringSignedArea(ring) > 800,
      `exact 180-deg wideAM 0.5x origin=${origin} stays ~90 deg CCW (span=${span.toFixed(2)}, area=${ringSignedArea(ring).toFixed(2)})`
    );
  }

  // 190-deg wide AM-split MultiPolygon
  const wideAMMP = multiPolygon(
    [
      [
        [
          [100, -10],
          [180, -10],
          [180, 10],
          [100, 10],
          [100, -10],
        ],
      ],
      [
        [
          [-180, -10],
          [-70, -10],
          [-70, 10],
          [-180, 10],
          [-180, -10],
        ],
      ],
    ],
    {},
    { bbox: [100, -10, -70, 10] }
  );
  for (const origin of ["centroid", "center"] as Corners[]) {
    const out = scale(wideAMMP, 0.5, { origin });
    const seam0 = out.geometry.coordinates[0][0][1];
    const seam1 = out.geometry.coordinates[1][0][0];
    t.ok(
      lonDiffMod360(seam0[0], seam1[0]) < 1e-9 &&
        Math.abs(seam0[1] - seam1[1]) < 1e-9,
      `190-deg wideAMMP 0.5x origin=${origin} keeps seam joined (${seam0[0]} vs ${seam1[0]})`
    );
    t.ok(
      ringSignedArea(out.geometry.coordinates[0][0]) > 0 &&
        ringSignedArea(out.geometry.coordinates[1][0]) > 0,
      `190-deg wideAMMP 0.5x origin=${origin} preserves CCW winding`
    );
  }

  // Holed 190-deg wideAM polygon
  const holedWide = polygon(
    [
      [
        [100, -10],
        [-70, -10],
        [-70, 10],
        [100, 10],
        [100, -10],
      ],
      [
        [150, -5],
        [150, 5],
        [-150, 5],
        [-150, -5],
        [150, -5],
      ],
    ],
    {},
    { bbox: [100, -10, -70, 10] }
  );
  const hwOut = scale(holedWide, 0.5, { origin: "center" });
  const hwExt = hwOut.geometry.coordinates[0];
  const hwHole = hwOut.geometry.coordinates[1];
  t.ok(ringSignedArea(hwExt) > 800, "holed wideAM exterior stays CCW");
  t.ok(ringSignedArea(hwHole) < -100, "holed wideAM hole stays CW");
  t.ok(
    Math.min(...hwHole.map((p) => p[0])) >
      Math.min(...hwExt.map((p) => p[0])) &&
      Math.max(...hwHole.map((p) => p[0])) <
        Math.max(...hwExt.map((p) => p[0])),
    "holed wideAM hole stays strictly inside exterior"
  );
  t.end();
});

test("scale -- mixed AM cluster with single-ring AM-bbox feature (132-1)", (t) => {
  const eastAdj = polygon([
    [
      [178, -17],
      [179.4, -17],
      [179.4, -16],
      [178, -16],
      [178, -17],
    ],
  ]);
  const fijiAM = polygon(
    [
      [
        [179.4, -17],
        [-179.4, -17],
        [-179.4, -16],
        [179.4, -16],
        [179.4, -17],
      ],
    ],
    {},
    { bbox: [179.4, -17, -179.4, -16] }
  );
  const westAdj = polygon([
    [
      [-179.4, -17],
      [-178, -17],
      [-178, -16],
      [-179.4, -16],
      [-179.4, -17],
    ],
  ]);

  // 3-tile AM mosaic at factor=0.5 and factor=2
  for (const factor of [0.5, 2]) {
    const out = scale(featureCollection([eastAdj, fijiAM, westAdj]), factor, {
      origin: [180, -16.5],
    });
    const r0 = (out.features[0].geometry as Polygon).coordinates[0];
    const r1 = (out.features[1].geometry as Polygon).coordinates[0];
    const r2 = (out.features[2].geometry as Polygon).coordinates[0];
    t.ok(
      lonDiffMod360(r0[1][0], r1[0][0]) < 1e-9 &&
        lonDiffMod360(r1[1][0], r2[0][0]) < 1e-9,
      `3-tile AM mosaic factor=${factor} keeps both seams joined`
    );
    t.ok(
      ringSignedArea(r0) > 0 &&
        ringSignedArea(r1) > 0 &&
        ringSignedArea(r2) > 0,
      `3-tile AM mosaic factor=${factor} keeps all 3 tiles CCW`
    );
    t.ok(
      r2.every((p) => p[0] >= -180.01 && p[0] < -175),
      `3-tile AM mosaic factor=${factor} keeps westAdj near -180 (got ${r2[0][0]})`
    );
  }

  // Chained 2x -> 0.5x roundtrip after fijiAM.bbox is stripped
  const step1 = scale(featureCollection([eastAdj, fijiAM, westAdj]), 2, {
    origin: [180, -16.5],
  });
  const step2 = scale(step1, 0.5, { origin: [180, -16.5] });
  const c0 = (step2.features[0].geometry as Polygon).coordinates[0];
  const c1 = (step2.features[1].geometry as Polygon).coordinates[0];
  const c2 = (step2.features[2].geometry as Polygon).coordinates[0];
  t.ok(
    lonDiffMod360(c0[1][0], 179.4) < 1e-6 &&
      lonDiffMod360(c1[0][0], 179.4) < 1e-6 &&
      lonDiffMod360(c1[1][0], -179.4) < 1e-6 &&
      lonDiffMod360(c2[0][0], -179.4) < 1e-6,
    "3-tile AM mosaic roundtrips 2x -> 0.5x seamlessly after bbox removal"
  );

  // South Pacific cluster [vanuatu, fijiAM, tonga]
  const vanuatu = polygon([
    [
      [167, -17],
      [169, -17],
      [169, -16],
      [167, -16],
      [167, -17],
    ],
  ]);
  const tonga = polygon([
    [
      [-175, -17],
      [-173, -17],
      [-173, -16],
      [-175, -16],
      [-175, -17],
    ],
  ]);
  for (const origin of [
    [180, -16.5],
    [175, -16.5],
  ] as Position[]) {
    const withFiji = scale(featureCollection([vanuatu, fijiAM, tonga]), 0.5, {
      origin,
    });
    const withoutFiji = scale(featureCollection([vanuatu, tonga]), 0.5, {
      origin,
    });
    t.deepEqual(
      (withFiji.features[0].geometry as Polygon).coordinates,
      (withoutFiji.features[0].geometry as Polygon).coordinates,
      `South Pacific vanuatu matches without-fijiAM for origin=${JSON.stringify(origin)}`
    );
    t.deepEqual(
      (withFiji.features[2].geometry as Polygon).coordinates,
      (withoutFiji.features[1].geometry as Polygon).coordinates,
      `South Pacific tonga matches without-fijiAM for origin=${JSON.stringify(origin)}`
    );
  }

  // GeometryCollection 3-tile mosaic under default/named origins
  const fijiGeomWithBbox: Polygon = {
    type: "Polygon",
    bbox: [179.4, -17, -179.4, -16],
    coordinates: JSON.parse(
      JSON.stringify(fijiAM.geometry.coordinates)
    ) as Position[][],
  };
  for (const origin of ["centroid", "center", "sw"] as Corners[]) {
    const gcOut = scale(
      geometryCollection([
        eastAdj.geometry,
        fijiGeomWithBbox,
        westAdj.geometry,
      ]),
      0.5,
      { origin }
    );
    const g0 = (gcOut.geometry.geometries[0] as Polygon).coordinates[0];
    const g1 = (gcOut.geometry.geometries[1] as Polygon).coordinates[0];
    const g2 = (gcOut.geometry.geometries[2] as Polygon).coordinates[0];
    t.ok(
      lonDiffMod360(g0[1][0], g1[0][0]) < 1e-9 &&
        lonDiffMod360(g1[1][0], g2[0][0]) < 1e-9 &&
        g0[1][0] > 175,
      `3-tile AM GeometryCollection origin=${origin} stays near ±180 with joined seams`
    );
  }

  // 2-feature touching pairs [eastAdj, fijiAM] and [fijiAM, westAdj]
  const pairE = scale(featureCollection([eastAdj, fijiAM]), 0.5, {
    origin: [-1, -16.5],
  });
  t.ok(
    lonDiffMod360(
      (pairE.features[0].geometry as Polygon).coordinates[0][1][0],
      (pairE.features[1].geometry as Polygon).coordinates[0][0][0]
    ) < 1e-9,
    "2-tile pair [eastAdj, fijiAM] keeps seam joined for origin=[-1, -16.5]"
  );
  const pairW = scale(featureCollection([fijiAM, westAdj]), 0.5, {
    origin: [0, -16.5],
  });
  t.ok(
    lonDiffMod360(
      (pairW.features[0].geometry as Polygon).coordinates[0][1][0],
      (pairW.features[1].geometry as Polygon).coordinates[0][0][0]
    ) < 1e-9,
    "2-tile pair [fijiAM, westAdj] keeps seam joined for origin=[0, -16.5]"
  );
  t.end();
});

test("scale -- heuristic AM-split Feature<GeometryCollection> in mixed FC (132-2)", (t) => {
  const normalFeat = polygon([
    [
      [-5, 0],
      [5, 0],
      [5, 10],
      [-5, 10],
      [-5, 0],
    ],
  ]);
  const fijiEast: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [179.4, -17],
        [180, -17],
        [180, -16],
        [179.4, -16],
        [179.4, -17],
      ],
    ],
  };
  const fijiWest: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [-180, -17],
        [-179.4, -17],
        [-179.4, -16],
        [-180, -16],
        [-180, -17],
      ],
    ],
  };
  const fijiGC = geometryCollection([fijiEast, fijiWest]);

  for (const factor of [2, 0.5]) {
    for (const origin of [
      [180, -16.5],
      [-180, -16.5],
    ] as Position[]) {
      const out = scale(
        featureCollection<Geometry>([normalFeat, fijiGC]),
        factor,
        { origin }
      );
      const outNormal = (out.features[0].geometry as Polygon).coordinates;
      const outGC = out.features[1].geometry as GeometryCollection;
      const expectedNormal = scale(normalFeat, factor, { origin }).geometry
        .coordinates;
      const expectedGC = scale(fijiGC, factor, { origin }).geometry;
      t.deepEqual(
        outNormal,
        expectedNormal,
        `mixed FC normalFeat matches standalone (factor=${factor}, origin=${JSON.stringify(origin)})`
      );
      t.deepEqual(
        outGC,
        expectedGC,
        `mixed FC fijiGC matches standalone without seam tear (factor=${factor}, origin=${JSON.stringify(origin)})`
      );
    }
  }

  // Nested GeometryCollection([normalGeom, fijiSubGC]) in both orders
  const fijiSubGC: GeometryCollection = {
    type: "GeometryCollection",
    geometries: [fijiEast, fijiWest],
  };
  for (const [label, geoms, normIdx, gcIdx] of [
    ["[normal, fijiSubGC]", [normalFeat.geometry, fijiSubGC], 0, 1],
    ["[fijiSubGC, normal]", [fijiSubGC, normalFeat.geometry], 1, 0],
  ] as Array<[string, Geometry[], number, number]>) {
    const out = scale(geometryCollection(geoms), 2, { origin: [180, -16.5] });
    const outNorm = (out.geometry.geometries[normIdx] as Polygon).coordinates;
    const outSub = out.geometry.geometries[gcIdx] as GeometryCollection;
    t.deepEqual(
      outNorm,
      scale(normalFeat, 2, { origin: [180, -16.5] }).geometry.coordinates,
      `nested mixed GC ${label} keeps normalGeom uncorrupted`
    );
    t.deepEqual(
      outSub,
      scale(fijiSubGC, 2, { origin: [180, -16.5] }),
      `nested mixed GC ${label} keeps fijiSubGC seamlessly joined`
    );
  }

  // Combined 132-1 + 132-2: mixed FC with 3-tile mosaic GC
  const mosaicGC = geometryCollection([
    polygon([
      [
        [178, -17],
        [179.4, -17],
        [179.4, -16],
        [178, -16],
        [178, -17],
      ],
    ]).geometry,
    {
      type: "Polygon",
      bbox: [179.4, -17, -179.4, -16],
      coordinates: [
        [
          [179.4, -17],
          [-179.4, -17],
          [-179.4, -16],
          [179.4, -16],
          [179.4, -17],
        ],
      ],
    },
    polygon([
      [
        [-179.4, -17],
        [-178, -17],
        [-178, -16],
        [-179.4, -16],
        [-179.4, -17],
      ],
    ]).geometry,
  ]);
  const combOut = scale(
    featureCollection<Geometry>([normalFeat, mosaicGC]),
    0.5,
    { origin: [180, -16.5] }
  );
  const combGC = combOut.features[1].geometry as GeometryCollection;
  const cm0 = (combGC.geometries[0] as Polygon).coordinates[0];
  const cm1 = (combGC.geometries[1] as Polygon).coordinates[0];
  const cm2 = (combGC.geometries[2] as Polygon).coordinates[0];
  t.ok(
    lonDiffMod360(cm0[1][0], cm1[0][0]) < 1e-9 &&
      lonDiffMod360(cm1[1][0], cm2[0][0]) < 1e-9,
    "mixed FC [normalFeat, 3-tile mosaicGC] keeps both mosaic seams joined"
  );
  t.deepEqual(
    (combOut.features[0].geometry as Polygon).coordinates,
    scale(normalFeat, 0.5, { origin: [180, -16.5] }).geometry.coordinates,
    "mixed FC [normalFeat, 3-tile mosaicGC] keeps normalFeat uncorrupted"
  );
  t.end();
});

test("scale -- wide RFC 7946 AM bboxes with east >= 0 or west < 0 (132-3)", (t) => {
  const wideCases: Array<{
    name: string;
    bbox: [number, number, number, number];
    minSpan: number;
    maxSpan: number;
  }> = [
    {
      name: "190-deg [170,-10,0,10]",
      bbox: [170, -10, 0, 10],
      minSpan: 92,
      maxSpan: 98,
    },
    {
      name: "200-deg [170,-10,10,10]",
      bbox: [170, -10, 10, 10],
      minSpan: 97,
      maxSpan: 103,
    },
    {
      name: "350-deg [-10,-10,-20,10]",
      bbox: [-10, -10, -20, 10],
      minSpan: 170,
      maxSpan: 180,
    },
    {
      name: "203-deg [-1,20,-158,52]",
      bbox: [-1, 20, -158, 52],
      minSpan: 100,
      maxSpan: 114,
    },
    {
      name: "350-deg [170,-10,160,10]",
      bbox: [170, -10, 160, 10],
      minSpan: 170,
      maxSpan: 180,
    },
  ];

  for (const tc of wideCases) {
    const [w, s, e, n] = tc.bbox;
    const coords: Position[][] = [
      [
        [w, s],
        [e, s],
        [e, n],
        [w, n],
        [w, s],
      ],
    ];
    for (const origin of [
      "center",
      "centroid",
      "sw",
      "se",
      "nw",
      "ne",
    ] as Corners[]) {
      const p = polygon(coords, {}, { bbox: tc.bbox.slice() as BBox });
      const out = scale(p, 0.5, { origin });
      const ring = out.geometry.coordinates[0];
      const lons = ring.map((pt) => pt[0]);
      const span = Math.max(...lons) - Math.min(...lons);
      t.ok(
        span >= tc.minSpan && span <= tc.maxSpan,
        `${tc.name} 0.5x origin=${origin} span=${span.toFixed(2)} in [${tc.minSpan}, ${tc.maxSpan}]`
      );
      t.ok(
        ringSignedArea(ring) > 0,
        `${tc.name} 0.5x origin=${origin} preserves CCW winding`
      );
    }

    // 6D bbox parity
    const p4 = polygon(coords, {}, { bbox: tc.bbox.slice() as BBox });
    const p6 = polygon(coords, {}, { bbox: [w, s, 0, e, n, 100] });
    t.deepEqual(
      scale(p6, 0.5, { origin: "center" }).geometry.coordinates,
      scale(p4, 0.5, { origin: "center" }).geometry.coordinates,
      `${tc.name} 6D AM bbox matches 4D AM bbox`
    );

    // Chained 0.5x -> 2x roundtrip
    const rt = scale(
      scale(polygon(coords, {}, { bbox: tc.bbox.slice() as BBox }), 0.5, {
        origin: "center",
      }),
      2,
      { origin: "center" }
    ).geometry.coordinates[0];
    t.ok(
      lonDiffMod360(rt[0][0], w) < 1e-6 &&
        lonDiffMod360(rt[1][0], e) < 1e-6 &&
        ringSignedArea(rt) > 0,
      `${tc.name} chained 0.5x -> 2x roundtrips cleanly CCW`
    );
  }

  // Split MultiPolygons with wide AM bbox (east = 0 and west < 0)
  for (const [label, bb] of [
    ["190-deg [170,-10,0,10]", [170, -10, 0, 10]],
    ["350-deg [-10,-10,-20,10]", [-10, -10, -20, 10]],
  ] as Array<[string, [number, number, number, number]]>) {
    const [w, s, e, n] = bb;
    const mp = multiPolygon(
      [
        [
          [
            [w, s],
            [180, s],
            [180, n],
            [w, n],
            [w, s],
          ],
        ],
        [
          [
            [-180, s],
            [e, s],
            [e, n],
            [-180, n],
            [-180, s],
          ],
        ],
      ],
      {},
      { bbox: bb.slice() as BBox }
    );
    for (const origin of ["center", "centroid", "sw", "se"] as Corners[]) {
      const out = scale(mp, 0.5, { origin });
      const r0 = out.geometry.coordinates[0][0];
      const r1 = out.geometry.coordinates[1][0];
      t.ok(
        lonDiffMod360(r0[1][0], r1[0][0]) < 1e-9 &&
          Math.abs(r0[1][1] - r1[0][1]) < 1e-9,
        `split MP ${label} 0.5x origin=${origin} keeps seam joined`
      );
      t.ok(
        ringSignedArea(r0) > 0 && ringSignedArea(r1) > 0,
        `split MP ${label} 0.5x origin=${origin} preserves CCW on both halves`
      );
      // Chained 0.5x -> 2x roundtrip
      const back = scale(out, 2, { origin });
      const b0 = back.geometry.coordinates[0][0];
      const b1 = back.geometry.coordinates[1][0];
      t.ok(
        lonDiffMod360(b0[1][0], b1[0][0]) < 1e-6 &&
          lonDiffMod360(b0[0][0], w) < 1e-4 &&
          lonDiffMod360(b1[1][0], e) < 1e-4,
        `split MP ${label} chained 0.5x -> 2x origin=${origin} roundtrips seamlessly`
      );
    }
  }

  // Holed 350-deg wide AM polygon with holes across Prime Meridian and ±180°
  const holed350 = polygon(
    [
      [
        [-10, -10],
        [-20, -10],
        [-20, 10],
        [-10, 10],
        [-10, -10],
      ],
      [
        [-5, -5],
        [-5, 5],
        [5, 5],
        [5, -5],
        [-5, -5],
      ],
      [
        [170, -5],
        [170, 5],
        [-170, 5],
        [-170, -5],
        [170, -5],
      ],
      [
        [-100, -5],
        [-100, 5],
        [-50, 5],
        [-50, -5],
        [-100, -5],
      ],
    ],
    {},
    { bbox: [-10, -10, -20, 10] }
  );
  const h350Out = scale(holed350, 0.5, { origin: "center" });
  const ext350 = h350Out.geometry.coordinates[0];
  const extMinX = Math.min(...ext350.map((p) => p[0]));
  const extMaxX = Math.max(...ext350.map((p) => p[0]));
  t.ok(ringSignedArea(ext350) > 1500, "holed 350-deg exterior stays CCW");
  for (let h = 1; h <= 3; h++) {
    const hole = h350Out.geometry.coordinates[h];
    t.ok(ringSignedArea(hole) < 0, `holed 350-deg hole ${h} stays CW`);
    t.ok(
      hole.every((p) => p[0] > extMinX && p[0] < extMaxX),
      `holed 350-deg hole ${h} stays strictly inside exterior`
    );
  }
  t.end();
});

test("scale -- FeatureCollection root RFC 7946 AM bbox under default/named origins (132-4)", (t) => {
  const fijiNoBbox = polygon([
    [
      [179.4, -17],
      [-179.4, -17],
      [-179.4, -16],
      [179.4, -16],
      [179.4, -17],
    ],
  ]);
  const fcRootAm = featureCollection([fijiNoBbox], {
    bbox: [179.4, -17, -179.4, -16],
  });
  const explicitRef = scale(fcRootAm, 2, { origin: [180, -16.5] });
  const expectedRing = (explicitRef.features[0].geometry as Polygon)
    .coordinates[0];

  for (const origin of [
    undefined,
    "centroid",
    "center",
    "sw",
    "se",
    "nw",
    "ne",
  ] as Array<Corners | undefined>) {
    const out =
      origin === undefined
        ? scale(fcRootAm, 2)
        : scale(fcRootAm, 2, { origin });
    const ring = (out.features[0].geometry as Polygon).coordinates[0];
    const lons = ring.map((p) => p[0]);
    const span = Math.max(...lons) - Math.min(...lons);
    t.ok(
      span > 2.0 && span < 3.0 && ringSignedArea(ring) > 0,
      `FC root AM bbox origin=${String(origin)} stays compact CCW (span=${span.toFixed(2)})`
    );
    t.equal(
      countBboxes(out),
      0,
      `FC root AM bbox origin=${String(origin)} removes stale root bbox`
    );
    if (origin === undefined || origin === "centroid" || origin === "center") {
      t.deepEqual(
        ring,
        expectedRing,
        `FC root AM bbox origin=${String(origin)} matches explicit [180, -16.5]`
      );
    }
  }

  // Wide root AM bbox with child AM bbox cutLon override
  const wideChild = polygon([
    [
      [170, -10],
      [0, -10],
      [0, 10],
      [170, 10],
      [170, -10],
    ],
  ]);
  const ownAmChild = polygon(
    [
      [
        [175, -5],
        [-175, -5],
        [-175, 5],
        [175, 5],
        [175, -5],
      ],
    ],
    {},
    { bbox: [175, -5, -175, 5] }
  );
  const fcWide = featureCollection([wideChild, ownAmChild], {
    bbox: [170, -10, 0, 10],
  });
  for (const origin of [undefined, "centroid", "center", "sw", "se"] as Array<
    Corners | undefined
  >) {
    const out =
      origin === undefined
        ? scale(fcWide, 0.5)
        : scale(fcWide, 0.5, { origin });
    const r0 = (out.features[0].geometry as Polygon).coordinates[0];
    const r1 = (out.features[1].geometry as Polygon).coordinates[0];
    const span0 =
      Math.max(...r0.map((p) => p[0])) - Math.min(...r0.map((p) => p[0]));
    const span1 =
      Math.max(...r1.map((p) => p[0])) - Math.min(...r1.map((p) => p[0]));
    t.ok(
      span0 > 90 && span0 < 100 && ringSignedArea(r0) > 800,
      `FC wide root AM bbox child 0 origin=${String(origin)} inherits wide cutLon cleanly`
    );
    t.ok(
      span1 > 4.5 && span1 < 5.5 && ringSignedArea(r1) > 20,
      `FC wide root AM bbox child 1 origin=${String(origin)} uses own AM bbox override cleanly`
    );
  }
  t.end();
});
