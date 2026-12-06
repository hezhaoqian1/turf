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
