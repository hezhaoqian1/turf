import {
  Feature,
  GeoJSON,
  GeometryCollection,
  Point,
  Polygon,
  Position,
} from "geojson";
import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { centroid } from "@turf/centroid";
import { truncate } from "@turf/truncate";
import { getCoord } from "@turf/invariant";
import {
  point,
  lineString,
  polygon,
  multiPolygon,
  feature,
  featureCollection,
  geometryCollection,
  Coord,
} from "@turf/helpers";
import { transformRotate as rotate } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

const fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename) as Feature,
  };
});

test("rotate", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    const { angle, pivot } = geojson.properties || {};

    const rotated = rotate(geojson, angle, { pivot: pivot });
    const result = featureCollection([
      colorize(truncate(rotated, { precision: 6, coordinates: 3 })),
      geojson,
      makePivot(pivot, geojson),
    ]);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, result);
    t.deepEqual(result, loadJsonFileSync(directories.out + filename), name);
  }

  t.end();
});

test("rotate -- throws", (t) => {
  const line = lineString([
    [10, 10],
    [12, 15],
  ]);

  // @ts-expect-error testing JS runtime for mis-typed option
  t.throws(() => rotate(null, 100), /geojson is required/, "missing geojson");
  // @ts-expect-error testing JS runtime for mis-typed option
  t.throws(() => rotate(line, null), /angle is required/, "missing angle");
  t.throws(
    // @ts-expect-error testing JS runtime for mis-typed option
    () => rotate(line, 56, { pivot: "notApoint" }),
    /coord must be GeoJSON Point or an Array of numbers/,
    "coord must be GeoJSON Point or an Array of numbers"
  );
  t.end();
});

test("rotate -- mutated input", (t) => {
  const line = lineString([
    [10, 10],
    [12, 15],
  ]);
  const lineBefore = JSON.parse(JSON.stringify(line));

  rotate(line, 100);
  t.deepEqual(line, lineBefore, "input should NOT be mutated");

  rotate(line, 100, { mutate: true });
  t.deepEqual(
    truncate(line, { precision: 1 }),
    lineString([
      [8.6, 13.9],
      [13.3, 11.1],
    ]),
    "input should be mutated"
  );
  t.end();
});

test("rotate -- geometry support", (t) => {
  const line = lineString([
    [10, 10],
    [12, 15],
  ]);
  const pt = point([10, 10]);

  t.assert(
    rotate(geometryCollection([line.geometry]), 100),
    "geometryCollection support"
  );
  t.assert(
    rotate(geometryCollection([line.geometry]).geometry, 100),
    "geometryCollection support"
  );
  t.assert(rotate(featureCollection([line]), 100), "featureCollection support");
  t.assert(rotate(line.geometry, 100), "geometry line support");
  t.assert(
    rotate(line.geometry, 100, { pivot: pt.geometry }),
    "geometry pt support"
  );
  t.assert(
    rotate(line.geometry, 100, { pivot: pt.geometry.coordinates }),
    "pt coordinate support"
  );
  t.end();
});

// style result
function colorize(geojson: Feature) {
  // We are going to add some properties, so make sure properties attribute is
  // present.
  geojson.properties = geojson.properties ?? {};
  if (
    geojson.geometry.type === "Point" ||
    geojson.geometry.type === "MultiPoint"
  ) {
    geojson.properties["marker-color"] = "#F00";
    geojson.properties["marker-symbol"] = "star";
  } else {
    geojson.properties["stroke"] = "#F00";
    geojson.properties["stroke-width"] = 4;
  }
  return geojson;
}

function makePivot(pivot: Coord, geojson: GeoJSON | GeometryCollection) {
  if (!pivot) {
    const pt = centroid(geojson);
    pt.properties = pt.properties ?? {};
    pt.properties["marker-symbol"] = "circle";
    return pt;
  }
  return point(getCoord(pivot), { "marker-symbol": "circle" });
}

test("rotate -- removes stale bbox values", (t) => {
  const input = nestedGeojsonWithBboxes();
  const rotated = rotate(input, 45);

  t.equal(countBboxes(rotated), 0, "removes bboxes from cloned output");
  t.ok(countBboxes(input) > 0, "does not alter input by default");

  rotate(input, 45, { mutate: true });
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

const rotateRaw = rotate as unknown as (
  geojson: unknown,
  angle: unknown,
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

test("rotate -- cloning and non-mutation contracts (ROTATE-1)", (t) => {
  const sq = polygon([
    [
      [9, 19],
      [11, 19],
      [11, 21],
      [9, 21],
      [9, 19],
    ],
  ]);
  sq.bbox = [9, 19, 11, 21];

  const r0 = rotate(sq, 0);
  t.notEqual(r0, sq, "angle === 0 clones input when mutate !== true");
  t.notEqual(r0.bbox, sq.bbox, "angle === 0 clones bbox array");
  t.deepEqual(r0, sq, "angle === 0 preserves geometry and bbox values");

  const rNeg0 = rotate(sq, -0);
  t.notEqual(rNeg0, sq, "angle === -0 clones input when mutate !== true");

  const r360 = rotate(sq, 360);
  t.notEqual(r360, sq, "angle === 360 clones input when mutate !== true");
  t.deepEqual(
    r360.geometry.coordinates,
    sq.geometry.coordinates,
    "angle === 360 preserves exact coordinates without drift"
  );

  const rNeg360 = rotate(sq, -360);
  t.deepEqual(
    rNeg360.geometry.coordinates,
    sq.geometry.coordinates,
    "angle === -360 preserves exact coordinates"
  );

  const frozen = deepFreeze(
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
  const unfrozen0 = rotate(frozen, 0);
  t.notOk(Object.isFrozen(unfrozen0), "angle === 0 clone is not frozen");
  t.notOk(
    Object.isFrozen(unfrozen0.bbox),
    "angle === 0 cloned bbox is not frozen"
  );

  t.throws(
    () => rotateRaw(sq, 0, { pivot: "notApoint" }),
    /coord must be GeoJSON Point or an Array of numbers/,
    "angle === 0 still validates pivot"
  );

  for (const badMutate of [null, 0, "", "nonBoolean"]) {
    const target = polygon([
      [
        [9, 19],
        [11, 19],
        [11, 21],
        [9, 21],
        [9, 19],
      ],
    ]);
    const before = JSON.stringify(target);
    const out = rotateRaw(target, 45, { mutate: badMutate });
    t.notEqual(
      out,
      target,
      `mutate=${JSON.stringify(badMutate)} returns a clone`
    );
    t.equal(
      JSON.stringify(target),
      before,
      `mutate=${JSON.stringify(badMutate)} does not mutate input`
    );
  }

  t.equal(
    rotate(sq, 0, { mutate: true }),
    sq,
    "angle === 0 with mutate: true returns input reference"
  );
  t.end();
});

test("rotate -- aliased closing vertex with mutate: true (ROTATE-2)", (t) => {
  // Simulate @turf/circle ring.push(ring[0]) closing vertex aliasing
  const steps = 32;
  const ringAliased: Position[] = [];
  for (let i = 0; i < steps; i++) {
    const theta = (i / steps) * 2 * Math.PI;
    ringAliased.push([0.1 * Math.cos(theta), 0.1 * Math.sin(theta)]);
  }
  ringAliased.push(ringAliased[0]);
  const aliasedPoly = polygon([ringAliased]);
  const unaliasedPoly = JSON.parse(
    JSON.stringify(aliasedPoly)
  ) as Feature<Polygon>;

  const mutated = rotate(aliasedPoly, 45, { mutate: true });
  const cloned = rotate(unaliasedPoly, 45, { mutate: false });

  t.deepEqual(
    mutated.geometry.coordinates,
    cloned.geometry.coordinates,
    "aliased closing vertex is rotated once, matching mutate: false"
  );
  t.ok(
    ringSignedArea(mutated.geometry.coordinates[0]) > 0,
    "aliased closing vertex preserves CCW winding"
  );
  t.end();
});

test("rotate -- strict finite argument and options validation (ROTATE-3)", (t) => {
  const sq = polygon([
    [
      [9, 19],
      [11, 19],
      [11, 21],
      [9, 21],
      [9, 19],
    ],
  ]);

  t.throws(
    () => rotateRaw(sq, undefined),
    /angle is required/,
    "undefined angle throws"
  );
  t.throws(() => rotate(sq, NaN), /angle is required/, "NaN angle throws");
  t.throws(
    () => rotateRaw(sq, "90"),
    /angle must be a finite number/,
    "string angle '90' throws instead of string-concatenating bearing"
  );
  t.throws(
    () => rotateRaw(sq, ""),
    /angle must be a finite number/,
    "empty string angle throws"
  );
  t.throws(
    () => rotateRaw(sq, false),
    /angle must be a finite number/,
    "boolean angle throws"
  );
  t.throws(
    () => rotate(sq, Infinity),
    /angle must be a finite number/,
    "Infinity angle throws"
  );
  t.throws(
    () => rotate(sq, -Infinity),
    /angle must be a finite number/,
    "-Infinity angle throws"
  );

  for (const badOpts of [null, [], false, 0, ""]) {
    t.throws(
      () => rotateRaw(sq, 45, badOpts),
      /options is invalid/,
      `options=${JSON.stringify(badOpts)} throws`
    );
  }

  t.throws(
    () => rotate(sq, 45, { pivot: [NaN, 0] }),
    /pivot coordinates must be finite numbers/,
    "NaN pivot throws"
  );
  t.throws(
    () => rotate(sq, 45, { pivot: [Infinity, 0] }),
    /pivot coordinates must be finite numbers/,
    "Infinity pivot throws"
  );
  t.throws(
    () => rotate(sq, 45, { pivot: [0, 95] }),
    /pivot latitude must be between -90 and 90/,
    "out-of-range pivot latitude throws"
  );

  // Non-finite input coordinate throws before partially mutating under mutate: true
  const badLine = lineString([
    [0, 0],
    [NaN, 0],
  ]);
  t.throws(
    () => rotate(badLine, 45, { pivot: [1, 1], mutate: true }),
    /coordinates must contain finite numbers/,
    "non-finite input coordinate throws"
  );
  t.deepEqual(
    badLine.geometry.coordinates[0],
    [0, 0],
    "input not partially mutated before validation error"
  );

  // Validation still runs at angle === 0 for both mutate: false and mutate: true
  t.throws(
    () => rotate(badLine, 0),
    /coordinates must contain finite numbers/,
    "angle === 0 validates NaN coordinates (mutate: false)"
  );
  t.throws(
    () => rotate(badLine, 0, { mutate: true }),
    /coordinates must contain finite numbers/,
    "angle === 0 validates NaN coordinates (mutate: true)"
  );
  t.throws(
    () => rotate(point([0, 95]), 0),
    /latitude must be between -90 and 90/,
    "angle === 0 validates out-of-range latitude"
  );
  t.throws(
    () => rotateRaw({ type: "Invalid" }, 0, { mutate: true }),
    /unknown GeoJSON type/,
    "angle === 0 with mutate: true rejects unknown GeoJSON type"
  );
  t.end();
});

test("rotate -- South and North Pole singularities (ROTATE-4)", (t) => {
  // Standalone pole point rotated around its own pole stays stationary
  t.deepEqual(
    rotate(point([0, -90]), 45, { pivot: [0, -90] }).geometry.coordinates,
    [0, -90],
    "standalone South Pole point stays stationary"
  );
  t.deepEqual(
    rotate(point([0, 90]), 45, { pivot: [0, 90] }).geometry.coordinates,
    [0, 90],
    "standalone North Pole point stays stationary"
  );

  const spTri = polygon([
    [
      [0, -90],
      [10, -85],
      [0, -85],
      [0, -90],
    ],
  ]);
  const spRot = rotate(spTri, 45, { pivot: [0, -90] });
  t.deepEqual(
    spRot.geometry.coordinates[0][0],
    [45, -90],
    "South Pole polygon shifts pole vertex uniformly without shear"
  );
  t.deepEqual(
    spRot.geometry.coordinates[0][1],
    [55, -85],
    "South Pole pivot rotates longitude cleanly"
  );
  t.ok(
    Math.abs(
      ringSignedArea(spRot.geometry.coordinates[0]) -
        ringSignedArea(spTri.geometry.coordinates[0])
    ) < 1e-12,
    "South Pole rotation preserves exact planar signed area"
  );

  const npTri = polygon([
    [
      [0, 90],
      [0, 85],
      [10, 85],
      [0, 90],
    ],
  ]);
  const npRot = rotate(npTri, 45, { pivot: [0, 90] });
  t.deepEqual(
    npRot.geometry.coordinates[0][0],
    [-45, 90],
    "North Pole polygon shifts pole vertex uniformly without shear"
  );
  t.deepEqual(
    npRot.geometry.coordinates[0][1],
    [-45, 85],
    "North Pole pivot rotates longitude cleanly"
  );
  t.ok(
    Math.abs(
      ringSignedArea(npRot.geometry.coordinates[0]) -
        ringSignedArea(npTri.geometry.coordinates[0])
    ) < 1e-12,
    "North Pole rotation preserves exact planar signed area"
  );

  // Pole-touching holed & concave polygons must not shear into self-intersection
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
  for (const ang of [45, 90]) {
    const out = rotate(spHoled, ang, { pivot: [0, -90] });
    const outer = out.geometry.coordinates[0];
    const hole = out.geometry.coordinates[1];
    t.ok(
      Math.abs(
        ringSignedArea(outer) - ringSignedArea(spHoled.geometry.coordinates[0])
      ) < 1e-12,
      `spHoled angle=${ang} preserves exact outer area without shear`
    );
    t.ok(
      Math.abs(
        ringSignedArea(hole) - ringSignedArea(spHoled.geometry.coordinates[1])
      ) < 1e-12,
      `spHoled angle=${ang} preserves exact hole area without shear`
    );
    t.ok(
      Math.min(...hole.map((p) => p[0])) >
        Math.min(...outer.map((p) => p[0])) &&
        Math.max(...hole.map((p) => p[0])) <
          Math.max(...outer.map((p) => p[0])),
      `spHoled angle=${ang} keeps hole strictly inside outer longitude bounds`
    );
  }

  // Purely meridional arrival at South Pole (-80 -> -90)
  const spArrive = rotate(point([0, -80]), 180, { pivot: [0, -85] });
  t.equal(
    spArrive.geometry.coordinates[1],
    -90,
    "arriving at South Pole succeeds"
  );
  t.ok(
    Number.isFinite(spArrive.geometry.coordinates[0]),
    "South Pole arrival longitude is finite"
  );
  t.end();
});

test("rotate -- containers, null geometry, nested GC, and 3D/4D preservation (ROTATE-5)", (t) => {
  const nullFeat = feature(null, { name: "empty" });
  nullFeat.bbox = [0, 0, 1, 1];
  const rotNull = rotate(nullFeat, 45);
  t.equal(
    rotNull.geometry,
    null,
    "Feature(null) succeeds without explicit pivot"
  );
  t.equal(rotNull.bbox, undefined, "Feature(null) removes stale bbox");
  t.notEqual(rotNull, nullFeat, "Feature(null) is cloned");

  const emptyFC = featureCollection([]);
  t.deepEqual(
    rotate(emptyFC, 45).features,
    [],
    "empty FeatureCollection succeeds without explicit pivot"
  );

  const emptyGC = geometryCollection([]);
  t.deepEqual(
    rotate(emptyGC, 45).geometry.geometries,
    [],
    "empty GeometryCollection succeeds without explicit pivot"
  );

  const nestedGC: GeometryCollection = {
    type: "GeometryCollection",
    geometries: [
      point([0, 0]).geometry,
      {
        type: "GeometryCollection",
        geometries: [
          lineString([
            [0, 0],
            [2, 0],
          ]).geometry,
        ],
      },
    ],
  };
  const rotNested = rotate(nestedGC, 90, { pivot: [0, 0] });
  const innerLine = (rotNested.geometries[1] as GeometryCollection)
    .geometries[0];
  t.equal(innerLine.type, "LineString", "nested GeometryCollection preserved");
  if (innerLine.type === "LineString") {
    t.ok(
      innerLine.coordinates[1][1] < -1.9,
      "nested GeometryCollection coordinates rotated"
    );
  }

  const line4d = lineString([
    [0, 0, 10, 99],
    [2, 2, 20, 88],
  ]);
  const rot4d = rotate(line4d, 45);
  t.equal(rot4d.geometry.coordinates[0][2], 10, "3D Z preserved");
  t.equal(rot4d.geometry.coordinates[0][3], 99, "4D M preserved");
  t.equal(rot4d.geometry.coordinates[1][2], 20, "second vertex 3D Z preserved");
  t.equal(rot4d.geometry.coordinates[1][3], 88, "second vertex 4D M preserved");
  t.end();
});

test("rotate -- RFC 7946 antimeridian split and far-unwrapped longitudes (ROTATE-6)", (t) => {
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
  const rotFiji = rotate(fijiSplit, 45);
  const poly0 = rotFiji.geometry.coordinates[0][0];
  const poly1 = rotFiji.geometry.coordinates[1][0];
  t.ok(ringSignedArea(poly0) > 0, "Fiji east half preserves CCW winding");
  t.ok(ringSignedArea(poly1) > 0, "Fiji west half preserves CCW winding");
  t.ok(
    poly0.every((p) => p[0] > 178 && p[0] < 182 && p[1] > -18 && p[1] < -15),
    "Fiji east half rotates around antimeridian (not Null Island)"
  );
  t.ok(
    poly1.every((p) => p[0] > -182 && p[0] < -178 && p[1] > -18 && p[1] < -15),
    "Fiji west half rotates around antimeridian (not Null Island)"
  );

  // Far-unwrapped polygon around lon = 540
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
  const rot540 = rotate(far540, 45);
  const all540 = rot540.geometry.coordinates.flat();
  const lons540 = all540.map((p) => p[0]);
  t.ok(
    Math.max(...lons540) - Math.min(...lons540) < 5,
    "far-unwrapped lon=540 does not tear across 360 degrees"
  );
  t.ok(
    ringSignedArea(rot540.geometry.coordinates[0]) > 0,
    "far-unwrapped outer ring stays CCW"
  );
  t.ok(
    ringSignedArea(rot540.geometry.coordinates[1]) < 0,
    "far-unwrapped hole stays CW"
  );

  // Multi-wrapped explicit pivot (lon=900 ≡ 180 mod 360) on antimeridian split
  const rotFiji900 = rotate(fijiSplit, 45, { pivot: [900, -16.5] });
  const rotFiji180 = rotate(fijiSplit, 45, { pivot: [180, -16.5] });
  t.deepEqual(
    rotFiji900.geometry.coordinates,
    rotFiji180.geometry.coordinates,
    "multi-wrapped explicit pivot lon=900 aligns with antimeridian cluster"
  );

  // Wide single polygon spanning [-100, 100] across 0° must NOT be treated as antimeridian-split
  const wideRect = polygon([
    [
      [-100, -10],
      [100, -10],
      [100, 10],
      [-100, 10],
      [-100, -10],
    ],
  ]);
  const rotWide = rotate(wideRect, 45);
  t.ok(
    ringSignedArea(rotWide.geometry.coordinates[0]) > 0,
    "wide non-antimeridian polygon stays CCW"
  );
  t.end();
});

test("rotate -- polar-crossing rotation preserves winding, holes, and bounds (ROTATE-7)", (t) => {
  const highBox = polygon([
    [
      [-10, 82],
      [10, 82],
      [10, 86],
      [-10, 86],
      [-10, 82],
    ],
    [
      [-4, 83],
      [-4, 85],
      [4, 85],
      [4, 83],
      [-4, 83],
    ],
  ]);

  for (const pivLat of [86.5, 88]) {
    const out = rotate(highBox, 180, { pivot: [0, pivLat] });
    const outer = out.geometry.coordinates[0];
    const hole = out.geometry.coordinates[1];
    const allPts = [...outer, ...hole];

    t.ok(
      allPts.every(
        (p) =>
          Number.isFinite(p[0]) &&
          Number.isFinite(p[1]) &&
          p[1] >= -90 &&
          p[1] <= 90
      ),
      `polar-crossing pivot=${pivLat} keeps all latitudes in [-90, 90]`
    );
    t.ok(
      ringSignedArea(outer) > 0,
      `polar-crossing pivot=${pivLat} preserves outer CCW winding`
    );
    t.ok(
      ringSignedArea(hole) < 0,
      `polar-crossing pivot=${pivLat} preserves hole CW winding`
    );

    const outerMinLat = Math.min(...outer.map((p) => p[1]));
    const outerMaxLat = Math.max(...outer.map((p) => p[1]));
    const holeMinLat = Math.min(...hole.map((p) => p[1]));
    const holeMaxLat = Math.max(...hole.map((p) => p[1]));
    t.ok(
      holeMinLat > outerMinLat && holeMaxLat < outerMaxLat,
      `polar-crossing pivot=${pivLat} keeps hole strictly within outer latitude bounds`
    );
  }

  // South Pole mirror
  const southBox = polygon([
    [
      [-10, -86],
      [10, -86],
      [10, -82],
      [-10, -82],
      [-10, -86],
    ],
    [
      [-4, -85],
      [-4, -83],
      [4, -83],
      [4, -85],
      [-4, -85],
    ],
  ]);
  const outSouth = rotate(southBox, 180, { pivot: [0, -88] });
  t.ok(
    ringSignedArea(outSouth.geometry.coordinates[0]) > 0,
    "South polar-crossing preserves outer CCW winding"
  );
  t.ok(
    ringSignedArea(outSouth.geometry.coordinates[1]) < 0,
    "South polar-crossing preserves hole CW winding"
  );
  t.ok(
    outSouth.geometry.coordinates
      .flat()
      .every((p) => p[1] >= -90 && p[1] <= 90),
    "South polar-crossing keeps all latitudes in [-90, 90]"
  );

  // Near-polar pivot (89.999999) must NOT blow up longitude to millions of degrees
  const nearPole45 = rotate(highBox, 45, { pivot: [0, 89.999999] });
  const nearPoleLons = nearPole45.geometry.coordinates.flat().map((p) => p[0]);
  t.ok(
    nearPoleLons.every((lon) => Math.abs(lon) <= 360),
    "near-polar pivot=89.999999 bounds longitude excursion (no -5.6M deg blowup)"
  );
  t.ok(
    ringSignedArea(nearPole45.geometry.coordinates[0]) > 0 &&
      ringSignedArea(nearPole45.geometry.coordinates[1]) < 0,
    "near-polar pivot=89.999999 preserves CCW outer and CW hole"
  );

  // 100 m building rotated 180° around pivot at 90 - 2e-12 must not collapse ring area
  const building = polygon([
    [
      [0, 89.99],
      [0.002, 89.99],
      [0.002, 89.991],
      [0, 89.991],
      [0, 89.99],
    ],
  ]);
  const bldgAreaIn = ringSignedArea(building.geometry.coordinates[0]);
  const bldgRot = rotate(building, 180, { pivot: [0, 90 - 2e-12] });
  const bldgAreaOut = ringSignedArea(bldgRot.geometry.coordinates[0]);
  t.ok(
    bldgAreaOut > bldgAreaIn * 0.5,
    "100m building at pivot=90-2e-12 preserves non-collapsed positive area"
  );
  t.ok(
    bldgRot.geometry.coordinates[0].every((p) => p[1] > -90 && p[1] < 90),
    "100m building at pivot=90-2e-12 stays strictly within (-90, 90)"
  );

  // South mirror: smallSouth at pivot = -90 + 2e-12
  const smallSouth = polygon([
    [
      [0, -89.991],
      [0.002, -89.991],
      [0.002, -89.99],
      [0, -89.99],
      [0, -89.991],
    ],
  ]);
  const ssAreaIn = ringSignedArea(smallSouth.geometry.coordinates[0]);
  const ssRot = rotate(smallSouth, 180, { pivot: [0, -90 + 2e-12] });
  t.ok(
    ringSignedArea(ssRot.geometry.coordinates[0]) > ssAreaIn * 0.5,
    "smallSouth at pivot=-90+2e-12 preserves non-collapsed positive area"
  );

  // Non-polar continuity: equatorial polygon far from pivot must not jump at |outDeltaLambda| > pi
  const farSmall = polygon([
    [
      [170, 0],
      [172, 0],
      [172, 2],
      [170, 2],
      [170, 0],
    ],
  ]);
  const rot11 = rotate(farSmall, 11, { pivot: [0, 0] });
  const rot12 = rotate(farSmall, 12, { pivot: [0, 0] });
  let maxJump = 0;
  for (let i = 0; i < rot11.geometry.coordinates[0].length; i++) {
    const p11 = rot11.geometry.coordinates[0][i];
    const p12 = rot12.geometry.coordinates[0][i];
    maxJump = Math.max(maxJump, Math.hypot(p12[0] - p11[0], p12[1] - p11[1]));
  }
  t.ok(
    maxJump < 5,
    "equatorial farSmall rotates continuously from 11 deg to 12 deg without backward jump"
  );
  t.end();
});

function sphericalAngleDeg(a: Position, b: Position): number {
  const d2r = Math.PI / 180;
  const p1 = a[1] * d2r;
  const l1 = a[0] * d2r;
  const p2 = b[1] * d2r;
  const l2 = b[0] * d2r;
  const dot =
    Math.cos(p1) * Math.cos(l1) * Math.cos(p2) * Math.cos(l2) +
    Math.cos(p1) * Math.sin(l1) * Math.cos(p2) * Math.sin(l2) +
    Math.sin(p1) * Math.sin(p2);
  return Math.acos(Math.max(-1, Math.min(1, dot))) * (180 / Math.PI);
}

test("rotate -- antimeridian-bbox pivot vertex stays in part frame (ROTATE-8 / 120-1)", (t) => {
  const amPoly = polygon(
    [
      [
        [175, -10],
        [-175, -10],
        [-175, 10],
        [175, 10],
        [175, -10],
      ],
    ],
    {},
    { bbox: [175, -10, -175, 10] }
  );
  const rotAmPoly = rotate(amPoly, 45, { pivot: [-175, -10] });
  const amRing = rotAmPoly.geometry.coordinates[0];
  const amLons = amRing.map((p) => p[0]);
  t.ok(
    ringSignedArea(amRing) > 150,
    "antimeridian-bbox Polygon around pivot vertex stays CCW without bowtie flip"
  );
  t.ok(
    Math.max(...amLons) - Math.min(...amLons) < 30,
    "antimeridian-bbox Polygon around pivot vertex has no 360-deg tear"
  );
  t.ok(
    Math.abs(amRing[1][1] - -10) < 1e-12 &&
      Math.abs(((((amRing[1][0] - -175 + 180) % 360) + 360) % 360) - 180) <
        1e-12,
    "antimeridian-bbox Polygon pivot vertex stays stationary"
  );

  const amHoled = polygon(
    [
      [
        [175, -10],
        [-175, -10],
        [-175, 10],
        [175, 10],
        [175, -10],
      ],
      [
        [178, -4],
        [178, 4],
        [-178, 4],
        [-178, -4],
        [178, -4],
      ],
    ],
    {},
    { bbox: [175, -10, -175, 10] }
  );
  const rotAmHoled = rotate(amHoled, 45, { pivot: [-178, -4] });
  const amOuter = rotAmHoled.geometry.coordinates[0];
  const amHole = rotAmHoled.geometry.coordinates[1];
  t.ok(
    ringSignedArea(amOuter) > 150,
    "antimeridian-bbox holed Polygon outer stays CCW"
  );
  t.ok(
    ringSignedArea(amHole) < -25,
    "antimeridian-bbox holed Polygon hole stays CW (not flipped positive)"
  );
  t.ok(
    Math.min(...amHole.map((p) => p[0])) >
      Math.min(...amOuter.map((p) => p[0])) &&
      Math.max(...amHole.map((p) => p[0])) <
        Math.max(...amOuter.map((p) => p[0])),
    "antimeridian-bbox holed Polygon hole stays strictly inside outer longitude bounds"
  );

  const amLine = lineString(
    [
      [175, 0],
      [-175, 0],
    ],
    {},
    { bbox: [175, 0, -175, 0] }
  );
  const rotAmLine = rotate(amLine, 45, { pivot: [-175, 0] });
  const lineLons = rotAmLine.geometry.coordinates.map((p) => p[0]);
  t.ok(
    Math.max(...lineLons) - Math.min(...lineLons) < 15,
    "antimeridian-bbox LineString around endpoint pivot has no 360-deg tear"
  );
  t.end();
});

test("rotate -- post-rotation part shifts on RFC 7946 antimeridian splits (ROTATE-9 / 120-2)", (t) => {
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

  // Regime 1 (North Pole pivot): halves join cleanly at [134.4..135.6]
  const fijiNP = rotate(fijiSplit, 45, { pivot: [0, 90] });
  const fijiNPAll = fijiNP.geometry.coordinates.flat(2);
  t.ok(
    fijiNPAll.every((p) => p[0] >= 134 && p[0] <= 136),
    "fijiSplit rotated 45 deg around North Pole joins seamlessly in [134, 136]"
  );

  // Regime 1 (South Pole pivot): halves join cleanly at [-135.6..-134.4]
  const fijiSP = rotate(fijiSplit, 45, { pivot: [0, -90] });
  const fijiSPAll = fijiSP.geometry.coordinates.flat(2);
  t.ok(
    fijiSPAll.every((p) => p[0] >= -136 && p[0] <= -134),
    "fijiSplit rotated 45 deg around South Pole joins seamlessly in [-136, -134]"
  );

  // Regime 2 (nearby off-180 pivot): halves join cleanly in [176..179]
  const fijiNear = rotate(fijiSplit, 45, { pivot: [170, -16.5] });
  const fijiNearAll = fijiNear.geometry.coordinates.flat(2);
  t.ok(
    fijiNearAll.every((p) => p[0] >= 176 && p[0] <= 179),
    "fijiSplit rotated 45 deg around [170, -16.5] joins seamlessly in [176, 179]"
  );

  // Regime 2 (180 deg rotation around default centroid): halves swap cleanly inside [-180, 180]
  const fiji180 = rotate(fijiSplit, 180);
  const fiji180P0 = fiji180.geometry.coordinates[0][0];
  const fiji180P1 = fiji180.geometry.coordinates[1][0];
  t.ok(
    fiji180P0.every((p) => p[0] >= -180.05 && p[0] <= -179.3),
    "fijiSplit 180 deg swaps east half cleanly into [-180, -179.3]"
  );
  t.ok(
    fiji180P1.every((p) => p[0] >= 179.3 && p[0] <= 180.05),
    "fijiSplit 180 deg swaps west half cleanly into [179.3, 180]"
  );
  t.ok(
    ringSignedArea(fiji180P0) > 0 && ringSignedArea(fiji180P1) > 0,
    "fijiSplit 180 deg preserves CCW winding on both halves"
  );

  // Regime 3 (Arctic antimeridian split around [170, 88])
  const arcticFiji = multiPolygon([
    [
      [
        [175, 82],
        [180, 82],
        [180, 86],
        [175, 86],
        [175, 82],
      ],
    ],
    [
      [
        [-180, 82],
        [-175, 82],
        [-175, 86],
        [-180, 86],
        [-180, 82],
      ],
    ],
  ]);
  const rotArctic170 = rotate(arcticFiji, 180, { pivot: [170, 88] });
  const aP0 = rotArctic170.geometry.coordinates[0][0];
  const aP1 = rotArctic170.geometry.coordinates[1][0];
  t.ok(
    [...aP0, ...aP1].every(
      (p) => p[0] >= -180 && p[0] <= 180 && p[1] > -90 && p[1] < 90
    ),
    "arcticFiji rotated 180 deg around [170, 88] stays strictly within [-180, 180] x (-90, 90)"
  );
  t.ok(
    Math.hypot(aP0[1][0] - aP1[0][0], aP0[1][1] - aP1[0][1]) < 1e-9 &&
      Math.hypot(aP0[2][0] - aP1[3][0], aP0[2][1] - aP1[3][1]) < 1e-9,
    "arcticFiji rotated 180 deg around [170, 88] keeps shared seam edge joined"
  );
  t.ok(
    ringSignedArea(aP0) > 0 && ringSignedArea(aP1) > 0,
    "arcticFiji rotated 180 deg around [170, 88] preserves CCW winding on both halves"
  );

  // Regime 3B (Arctic antimeridian split with pole-hitting vertex around [180, 88])
  const rotArctic180 = rotate(arcticFiji, 180, { pivot: [180, 88] });
  const a180P0 = rotArctic180.geometry.coordinates[0][0];
  const a180P1 = rotArctic180.geometry.coordinates[1][0];
  t.ok(
    [...a180P0, ...a180P1].every(
      (p) => p[0] >= -180 && p[0] <= 180 && p[1] > -90 && p[1] < 90
    ),
    "arcticFiji rotated 180 deg around [180, 88] stays inside [-180, 180] x (-90, 90)"
  );
  t.ok(
    ringSignedArea(a180P0) > 0 && ringSignedArea(a180P1) > 0,
    "arcticFiji rotated 180 deg around [180, 88] preserves CCW winding"
  );
  t.end();
});

test("rotate -- spherical polar-crossing rotation, feature independence, and continuity (ROTATE-10 / 120-3)", (t) => {
  // Single Point across North Pole preserves exact spherical position & geodesic distance
  const p85 = rotate(point([0, 85]), 180, { pivot: [0, 88] });
  t.ok(
    Math.abs(p85.geometry.coordinates[1] - 89) < 1e-9 &&
      Math.abs(Math.abs(p85.geometry.coordinates[0]) - 180) < 1e-9,
    "point([0, 85]) rotated 180 deg around [0, 88] lands at [+/-180, 89]"
  );

  const p50 = rotate(point([0, 50]), 180, { pivot: [0, 88] });
  t.ok(
    Math.abs(p50.geometry.coordinates[1] - 54) < 1e-9 &&
      Math.abs(Math.abs(p50.geometry.coordinates[0]) - 180) < 1e-9,
    "point([0, 50]) rotated 180 deg around [0, 88] lands at [+/-180, 54]"
  );

  // Involution R(180) o R(180) = Identity across the pole
  const p85Back = rotate(p85, 180, { pivot: [0, 88] });
  const p50Back = rotate(p50, 180, { pivot: [0, 88] });
  t.ok(
    sphericalAngleDeg(p85Back.geometry.coordinates, [0, 85]) < 1e-9 &&
      sphericalAngleDeg(p50Back.geometry.coordinates, [0, 50]) < 1e-9,
    "R(180) o R(180) = Identity for polar-crossing points"
  );

  // Smooth orbit across 0..180 deg (no jump between 120 deg and 130 deg)
  let maxOrbitStep = 0;
  let maxDistErr = 0;
  let prevPt = point([0, 85]).geometry.coordinates;
  for (let a = 10; a <= 180; a += 10) {
    const cur = rotate(point([0, 85]), a, { pivot: [0, 88] }).geometry
      .coordinates;
    maxOrbitStep = Math.max(maxOrbitStep, sphericalAngleDeg(prevPt, cur));
    maxDistErr = Math.max(
      maxDistErr,
      Math.abs(sphericalAngleDeg(cur, [0, 88]) - 3)
    );
    prevPt = cur;
  }
  t.ok(
    maxOrbitStep < 0.6,
    "point([0, 85]) orbits [0, 88] smoothly across 0..180 deg (no 120->130 jump)"
  );
  t.ok(
    maxDistErr < 1e-9,
    "point([0, 85]) preserves exact 3 deg geodesic distance to [0, 88] across 0..180 deg"
  );

  // LineString across pole: [0, 87] must reach [0, 89], not drag to 87.999999
  const polarLine = rotate(
    lineString([
      [0, 85],
      [0, 87],
    ]),
    180,
    { pivot: [0, 88] }
  );
  const pl0 = polarLine.geometry.coordinates[0];
  const pl1 = polarLine.geometry.coordinates[1];
  t.ok(
    Math.abs(pl0[1] - 89) < 1e-9 && Math.abs(Math.abs(pl0[0]) - 180) < 1e-9,
    "LineString vertex [0, 85] rotates over pole to [+/-180, 89]"
  );
  t.ok(
    Math.abs(pl1[1] - 89) < 1e-9 && Math.abs(pl1[0]) < 1e-9,
    "LineString vertex [0, 87] rotates cleanly to [0, 89] without being dragged onto pivot"
  );

  // FeatureCollection independence: 40N polygon must NOT teleport Arctic point
  const midPoly = polygon([
    [
      [0, 40],
      [2, 40],
      [2, 42],
      [0, 42],
      [0, 40],
    ],
  ]);
  const arcticPt = point([0, 85]);
  const fc = featureCollection<Polygon | Point>([midPoly, arcticPt]);
  const rotFC = rotate(fc, 180, { pivot: [0, 88] });
  const rotMidSolo = rotate(midPoly, 180, { pivot: [0, 88] });
  const rotPtSolo = rotate(arcticPt, 180, { pivot: [0, 88] });
  t.deepEqual(
    rotFC.features[0].geometry,
    rotMidSolo.geometry,
    "FeatureCollection rotates mid-latitude polygon identically to standalone call"
  );
  t.deepEqual(
    rotFC.features[1].geometry,
    rotPtSolo.geometry,
    "FeatureCollection rotates Arctic point identically to standalone call (no teleportation)"
  );
  const midOutRing = (rotFC.features[0].geometry as Polygon).coordinates[0];
  t.ok(
    ringSignedArea(midOutRing) > 0 &&
      midOutRing.every((p) => p[1] > 43.5 && p[1] < 46.5),
    "40N polygon rotated 180 deg around [0, 88] lands near 44..46N with CCW winding"
  );

  // Mixed FeatureCollection with pole-enclosing polygon + independent Arctic point
  const highBox = polygon([
    [
      [-10, 82],
      [10, 82],
      [10, 86],
      [-10, 86],
      [-10, 82],
    ],
    [
      [-4, 83],
      [-4, 85],
      [4, 85],
      [4, 83],
      [-4, 83],
    ],
  ]);
  const mixedFC = rotate(
    featureCollection<Polygon | Point>([highBox, arcticPt]),
    180,
    {
      pivot: [0, 88],
    }
  );
  t.deepEqual(
    mixedFC.features[1].geometry,
    rotPtSolo.geometry,
    "pole-enclosing polygon in FeatureCollection does not contaminate independent point"
  );

  // Regime 1 <-> Regime 3 continuity on building at pivot=[0, 90] vs [0, 90 - 2e-12]
  const building = polygon([
    [
      [0, 89.99],
      [0.002, 89.99],
      [0.002, 89.991],
      [0, 89.991],
      [0, 89.99],
    ],
  ]);
  const bldgPole = rotate(building, 180, { pivot: [0, 90] }).geometry
    .coordinates[0];
  const bldgNear = rotate(building, 180, { pivot: [0, 90 - 2e-12] }).geometry
    .coordinates[0];
  let maxBldgDiff = 0;
  for (let i = 0; i < bldgPole.length; i++) {
    maxBldgDiff = Math.max(
      maxBldgDiff,
      sphericalAngleDeg(bldgPole[i], bldgNear[i]),
      Math.abs(bldgPole[i][1] - bldgNear[i][1])
    );
  }
  t.ok(
    maxBldgDiff < 1e-8,
    "building rotated 180 deg converges continuously from pivot=[0, 90-2e-12] to pivot=[0, 90]"
  );

  // Regime 1 <-> Regime 3 continuity on smallSouth at pivot=[0, -90] vs [0, -90 + 2e-12]
  const smallSouth = polygon([
    [
      [0, -89.991],
      [0.002, -89.991],
      [0.002, -89.99],
      [0, -89.99],
      [0, -89.991],
    ],
  ]);
  const ssPole = rotate(smallSouth, 180, { pivot: [0, -90] }).geometry
    .coordinates[0];
  const ssNear = rotate(smallSouth, 180, { pivot: [0, -90 + 2e-12] }).geometry
    .coordinates[0];
  let maxSSDiff = 0;
  for (let i = 0; i < ssPole.length; i++) {
    maxSSDiff = Math.max(
      maxSSDiff,
      sphericalAngleDeg(ssPole[i], ssNear[i]),
      Math.abs(ssPole[i][1] - ssNear[i][1])
    );
  }
  t.ok(
    maxSSDiff < 1e-8,
    "smallSouth rotated 180 deg converges continuously from pivot=[0, -90+2e-12] to pivot=[0, -90]"
  );

  // Huge tallHoled polygon across polar-crossing pivot stays valid CCW outer / CW hole in (-90, 90)
  const tallHoled = polygon([
    [
      [-10, -89],
      [10, -89],
      [10, 89],
      [-10, 89],
      [-10, -89],
    ],
    [
      [-4, -40],
      [-4, 40],
      [4, 40],
      [4, -40],
      [-4, -40],
    ],
  ]);
  for (const [piv, ang] of [
    [[0, 88], 180],
    [[0, 20], 90],
  ] as [Position, number][]) {
    const out = rotate(tallHoled, ang, { pivot: piv });
    const oRing = out.geometry.coordinates[0];
    const hRing = out.geometry.coordinates[1];
    t.ok(
      [...oRing, ...hRing].every((p) => p[1] > -90 && p[1] < 90),
      `tallHoled pivot=[${piv}] angle=${ang} stays strictly inside (-90, 90)`
    );
    t.ok(
      ringSignedArea(oRing) > 0 && ringSignedArea(hRing) < 0,
      `tallHoled pivot=[${piv}] angle=${ang} preserves CCW outer and CW hole`
    );
  }
  t.end();
});

test("rotate -- closed LineString parity, wide polygon area bound, and mid-lat rhumb continuity (ROTATE-11 / R-1..R-3)", (t) => {
  // R-1: Pole-enclosing closed LineString stays closed and matches between mutate: true (aliased) and mutate: false
  const aliasedLoop: Position[] = [
    [-10, 82],
    [10, 82],
    [10, 86],
    [-10, 86],
  ];
  aliasedLoop.push(aliasedLoop[0]);
  const unaliasedLoop: Position[] = [
    [-10, 82],
    [10, 82],
    [10, 86],
    [-10, 86],
    [-10, 82],
  ];
  const rotLoopMut = rotate(lineString(aliasedLoop), 180, {
    pivot: [0, 86.5],
    mutate: true,
  }).geometry.coordinates;
  const rotLoopClone = rotate(lineString(unaliasedLoop), 180, {
    pivot: [0, 86.5],
    mutate: false,
  }).geometry.coordinates;
  t.deepEqual(
    rotLoopClone[0],
    rotLoopClone[rotLoopClone.length - 1],
    "R-1: unaliased pole-enclosing closed LineString stays exactly closed under mutate: false"
  );
  t.deepEqual(
    rotLoopClone,
    rotLoopMut,
    "R-1: pole-enclosing closed LineString matches identically between mutate: false and mutate: true"
  );
  t.ok(
    rotLoopClone.every((p) => p[0] >= -180 && p[0] <= 180),
    "R-1: pole-enclosing closed LineString stays inside [-180, 180]"
  );

  // R-1: Non-pole-enclosing closed LineString snaps closing vertex with zero drift
  const rotNonEnc = rotate(lineString(unaliasedLoop), 180, {
    pivot: [0, 89],
    mutate: false,
  }).geometry.coordinates;
  t.deepEqual(
    rotNonEnc[0],
    rotNonEnc[rotNonEnc.length - 1],
    "R-1: non-enclosing closed LineString snaps closing vertex exactly under mutate: false"
  );

  // R-2: Wide (>180 deg) polygons rotated 80..90 deg must not explode in area across antimeridian
  const wideRect = polygon([
    [
      [-100, -10],
      [100, -10],
      [100, 10],
      [-100, 10],
      [-100, -10],
    ],
  ]);
  for (const ang of [80, 90]) {
    const out = rotate(wideRect, ang);
    const area = ringSignedArea(out.geometry.coordinates[0]);
    t.ok(
      area > 1000 && area < 8000,
      `R-2: wideRect angle=${ang} stays compact CCW without 10x area explosion (area=${area.toFixed(1)})`
    );
  }
  const wideHoled = polygon([
    [
      [-100, -10],
      [100, -10],
      [100, 10],
      [-100, 10],
      [-100, -10],
    ],
    [
      [-50, -5],
      [-50, 5],
      [50, 5],
      [50, -5],
      [-50, -5],
    ],
  ]);
  for (const ang of [80, 90]) {
    const out = rotate(wideHoled, ang);
    const oArea = ringSignedArea(out.geometry.coordinates[0]);
    const hArea = ringSignedArea(out.geometry.coordinates[1]);
    t.ok(
      oArea > 1000 && oArea < 8000 && hArea < -200 && hArea > -2000,
      `R-2: wideHoled angle=${ang} keeps compact CCW outer and CW hole`
    );
  }

  // R-3: Mid-latitude touching squares around [0, 45] stay on exact rhumb with zero seam tear
  const sqN = polygon([
    [
      [0, 0.1],
      [2, 0.1],
      [2, 2.1],
      [0, 2.1],
      [0, 0.1],
    ],
  ]);
  const sqS = polygon([
    [
      [0, -1.9],
      [2, -1.9],
      [2, 0.1],
      [0, 0.1],
      [0, -1.9],
    ],
  ]);
  for (const ang of [10, 45, 90]) {
    const rotPair = rotate(featureCollection([sqN, sqS]), ang, {
      pivot: [0, 45],
    });
    const sharedN = rotPair.features[0].geometry.coordinates[0][0];
    const sharedS = rotPair.features[1].geometry.coordinates[0][3];
    t.ok(
      Math.hypot(sharedN[0] - sharedS[0], sharedN[1] - sharedS[1]) < 1e-12,
      `R-3: touching squares at pivot=[0, 45] angle=${ang} have zero seam tear`
    );
  }

  // R-3: Equatorial [89.9, 0] vs [90.1, 0] rotated 45 deg around [0, 0] stays continuous
  const eqA = rotate(point([89.9, 0]), 45, { pivot: [0, 0] }).geometry
    .coordinates;
  const eqB = rotate(point([90.1, 0]), 45, { pivot: [0, 0] }).geometry
    .coordinates;
  t.ok(
    sphericalAngleDeg(eqA, eqB) < 0.5,
    "R-3: equatorial points [89.9, 0] and [90.1, 0] rotate continuously around [0, 0]"
  );

  // R-3: 2.2 km pivot shift around [0, 44.99] vs [0, 45.01] for [0, 0] at 90 deg stays continuous
  const pivA = rotate(point([0, 0]), 90, { pivot: [0, 44.99] }).geometry
    .coordinates;
  const pivB = rotate(point([0, 0]), 90, { pivot: [0, 45.01] }).geometry
    .coordinates;
  t.ok(
    sphericalAngleDeg(pivA, pivB) < 0.5,
    "R-3: point([0, 0]) rotated 90 deg around [0, 44.99] vs [0, 45.01] stays continuous"
  );

  // R-3: farSmall stays smooth across 10..20 deg around [0, 0]
  const farSmall = polygon([
    [
      [170, 0],
      [172, 0],
      [172, 2],
      [170, 2],
      [170, 0],
    ],
  ]);
  let maxFarStep = 0;
  let prevRing = rotate(farSmall, 10, { pivot: [0, 0] }).geometry
    .coordinates[0];
  for (let a = 11; a <= 20; a++) {
    const curRing = rotate(farSmall, a, { pivot: [0, 0] }).geometry
      .coordinates[0];
    for (let i = 0; i < curRing.length; i++) {
      maxFarStep = Math.max(
        maxFarStep,
        Math.hypot(
          curRing[i][0] - prevRing[i][0],
          curRing[i][1] - prevRing[i][1]
        )
      );
    }
    prevRing = curRing;
  }
  t.ok(
    maxFarStep < 5,
    "R-3: farSmall rotates smoothly across 10..20 deg around [0, 0]"
  );
  t.end();
});

test("rotate -- consistent FC model, shifted polar area, pole degree eps, and recursive AM bbox (ROTATE-12 / 129-1..2)", (t) => {
  const shiftedArea = (ring: Position[]): number => {
    if (ring.length < 3) return 0;
    const [x0, y0] = ring[0];
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      sum +=
        (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
        (ring[i + 1][0] - x0) * (ring[i][1] - y0);
    }
    return sum / 2;
  };

  // 129-1: Touching Arctic squares FC at pivot=[0, 80], angle=90 have zero seam tear & standalone parity
  const sqN80 = polygon([
    [
      [0, 70.5],
      [1, 70.5],
      [1, 72.5],
      [0, 72.5],
      [0, 70.5],
    ],
  ]);
  const sqS80 = polygon([
    [
      [0, 68.5],
      [1, 68.5],
      [1, 70.5],
      [0, 70.5],
      [0, 68.5],
    ],
  ]);
  const rotFC80 = rotate(featureCollection([sqN80, sqS80]), 90, {
    pivot: [0, 80],
  });
  const rotMP80 = rotate(
    multiPolygon([sqN80.geometry.coordinates, sqS80.geometry.coordinates]),
    90,
    { pivot: [0, 80] }
  );
  t.deepEqual(
    rotFC80.features[0].geometry.coordinates[0][0],
    rotFC80.features[1].geometry.coordinates[0][3],
    "129-1: touching Arctic squares at pivot=[0, 80] angle=90 have exact zero seam tear"
  );
  t.deepEqual(
    rotFC80.features[0].geometry.coordinates,
    rotMP80.geometry.coordinates[0],
    "129-1: Arctic FC north square matches MultiPolygon identically"
  );
  t.deepEqual(
    rotFC80.features[0].geometry,
    rotate(sqN80, 90, { pivot: [0, 80] }).geometry,
    "129-1: Arctic FC preserves standalone parity at pivot=[0, 80]"
  );

  // 129-1: Touching Arctic squares FC at pivot=[0, 85], angle=10
  const sqN85 = polygon([
    [
      [0, 80.5],
      [1, 80.5],
      [1, 82.5],
      [0, 82.5],
      [0, 80.5],
    ],
  ]);
  const sqS85 = polygon([
    [
      [0, 78.5],
      [1, 78.5],
      [1, 80.5],
      [0, 80.5],
      [0, 78.5],
    ],
  ]);
  const rotFC85 = rotate(featureCollection([sqN85, sqS85]), 10, {
    pivot: [0, 85],
  });
  t.deepEqual(
    rotFC85.features[0].geometry.coordinates[0][0],
    rotFC85.features[1].geometry.coordinates[0][3],
    "129-1: touching Arctic squares at pivot=[0, 85] angle=10 have exact zero seam tear"
  );
  t.deepEqual(
    rotFC85.features[0].geometry,
    rotate(sqN85, 10, { pivot: [0, 85] }).geometry,
    "129-1: Arctic FC preserves standalone parity at pivot=[0, 85]"
  );

  // 129-1: Antarctic mirror at pivot=[0, -80], angle=90
  const sqAN = polygon([
    [
      [0, -70.5],
      [1, -70.5],
      [1, -68.5],
      [0, -68.5],
      [0, -70.5],
    ],
  ]);
  const sqAS = polygon([
    [
      [0, -72.5],
      [1, -72.5],
      [1, -70.5],
      [0, -70.5],
      [0, -72.5],
    ],
  ]);
  const rotFCA = rotate(featureCollection([sqAN, sqAS]), 90, {
    pivot: [0, -80],
  });
  t.deepEqual(
    rotFCA.features[0].geometry.coordinates[0][0],
    rotFCA.features[1].geometry.coordinates[0][3],
    "129-1: touching Antarctic squares at pivot=[0, -80] angle=90 have exact zero seam tear"
  );

  // 129-1: Mid-lat touching squares when one unit crosses pole at pivot=[0, 45], angle=170
  const sqMN = polygon([
    [
      [0, 1],
      [2, 1],
      [2, 3],
      [0, 3],
      [0, 1],
    ],
  ]);
  const sqMS = polygon([
    [
      [0, -1],
      [2, -1],
      [2, 1],
      [0, 1],
      [0, -1],
    ],
  ]);
  const rotFCM = rotate(featureCollection([sqMN, sqMS]), 170, {
    pivot: [0, 45],
  });
  const rotMPM = rotate(
    multiPolygon([sqMN.geometry.coordinates, sqMS.geometry.coordinates]),
    170,
    { pivot: [0, 45] }
  );
  t.deepEqual(
    rotFCM.features[0].geometry.coordinates[0][0],
    rotFCM.features[1].geometry.coordinates[0][3],
    "129-1: mid-lat touching squares crossing pole at pivot=[0, 45] angle=170 have exact zero seam tear"
  );
  t.deepEqual(
    rotFCM.features[0].geometry.coordinates,
    rotMPM.geometry.coordinates[0],
    "129-1: mid-lat pole-crossing FC matches MultiPolygon identically"
  );

  // 129-1: Regime 3B planar fallback stays strictly per-unit (no sibling contamination)
  const poleEnc80 = polygon([
    [
      [-5, 68],
      [5, 68],
      [5, 72],
      [-5, 72],
      [-5, 68],
    ],
  ]);
  const sibPt80 = point([0, 75]);
  const mixed80 = rotate(
    featureCollection<Polygon | Point>([poleEnc80, sibPt80]),
    180,
    { pivot: [0, 80] }
  );
  t.deepEqual(
    mixed80.features[1].geometry,
    rotate(sibPt80, 180, { pivot: [0, 80] }).geometry,
    "129-1: pole-enclosing polygon at pivot=[0, 80] does not contaminate sibling point"
  );

  // 129-2: Small 1e-6 deg Arctic footprint near (175, 85) stays in Rodrigues across 1..180 deg
  const tinyArctic = polygon([
    [
      [175.123, 85.456],
      [175.123001, 85.456],
      [175.123001, 85.456001],
      [175.123, 85.456001],
      [175.123, 85.456],
    ],
  ]);
  let maxTinyErr = 0;
  let allTinyCCW = true;
  for (let a = 1; a <= 180; a++) {
    const outRing = rotate(tinyArctic, a, { pivot: [175, 88] }).geometry
      .coordinates[0];
    const refPt = rotate(point([175.123, 85.456]), a, { pivot: [175, 88] })
      .geometry.coordinates;
    const dLon = ((((outRing[0][0] - refPt[0] + 180) % 360) + 360) % 360) - 180;
    const dLat = outRing[0][1] - refPt[1];
    maxTinyErr = Math.max(maxTinyErr, Math.hypot(dLon, dLat));
    if (shiftedArea(outRing) <= 0) allTinyCCW = false;
  }
  t.ok(
    maxTinyErr < 1e-12,
    `129-2: 1e-6 deg Arctic polygon matches point rotation across 1..180 deg (maxErr=${maxTinyErr})`
  );
  t.ok(
    allTinyCCW,
    "129-2: 1e-6 deg Arctic polygon preserves CCW winding across 1..180 deg"
  );

  // 129-2: South mirror 1e-7 deg footprint near (-175, -85)
  const tinySouth = polygon([
    [
      [-175.4, -85.2000001],
      [-175.3999999, -85.2000001],
      [-175.3999999, -85.2],
      [-175.4, -85.2],
      [-175.4, -85.2000001],
    ],
  ]);
  const tinySOut = rotate(tinySouth, 110, { pivot: [-175, -88] }).geometry
    .coordinates[0];
  const tinySRef = rotate(point([-175.4, -85.2000001]), 110, {
    pivot: [-175, -88],
  }).geometry.coordinates;
  const sDLon =
    ((((tinySOut[0][0] - tinySRef[0] + 180) % 360) + 360) % 360) - 180;
  t.ok(
    Math.hypot(sDLon, tinySOut[0][1] - tinySRef[1]) < 1e-12 &&
      shiftedArea(tinySOut) > 0,
    "129-2: 1e-7 deg Antarctic polygon stays in Rodrigues with CCW winding"
  );

  // 129-2: POLE_DEG_EPS consistency — 1e-8 deg (> 5.73e-9) stays Rodrigues, 2e-9 deg (< 5.73e-9) falls back cleanly
  const outsidePoleEps = polygon([
    [
      [0, 86 + 1e-8],
      [1e-9, 86 + 1e-8],
      [1e-9, 86 + 1.1e-8],
      [0, 86 + 1.1e-8],
      [0, 86 + 1e-8],
    ],
  ]);
  const insidePoleEps = polygon([
    [
      [0, 86 + 2e-9],
      [1e-9, 86 + 2e-9],
      [1e-9, 86 + 3e-9],
      [0, 86 + 3e-9],
      [0, 86 + 2e-9],
    ],
  ]);
  const outPoleLat = rotate(outsidePoleEps, 180, { pivot: [0, 88] }).geometry
    .coordinates[0][0][1];
  const inPoleOut = rotate(insidePoleEps, 180, { pivot: [0, 88] }).geometry
    .coordinates[0];
  t.ok(
    Math.abs(outPoleLat - (90 - 1e-8)) < 1e-11 &&
      inPoleOut.every((p) => p[1] > -90 && p[1] < 90 - 1e-7) &&
      shiftedArea(inPoleOut) > 0,
    "129-2: POLE_DEG_EPS scales radians to degrees (1e-8 stays Rodrigues, 2e-9 triggers planar fallback)"
  );

  // Pre-existing: hasAntimeridianBbox recurses into FeatureCollection and GeometryCollection
  const amFeat = polygon(
    [
      [
        [175, -20],
        [-175, -20],
        [-175, -10],
        [175, -10],
        [175, -20],
      ],
    ],
    {},
    { bbox: [175, -20, -175, -10] }
  );
  const amSoloRing = rotate(amFeat, 30).geometry.coordinates[0];
  const amFCRing = rotate(featureCollection([amFeat]), 30).features[0].geometry
    .coordinates[0];
  const amGeomWithBbox: Polygon = {
    type: "Polygon",
    bbox: [175, -20, -175, -10],
    coordinates: amFeat.geometry.coordinates,
  };
  const amGCOut = rotate(geometryCollection([amGeomWithBbox]), 30).geometry
    .geometries[0] as Polygon;
  const nestedAMGC: GeometryCollection = {
    type: "GeometryCollection",
    geometries: [{ type: "GeometryCollection", geometries: [amGeomWithBbox] }],
  };
  const nestedAMOut = (
    rotate(nestedAMGC, 30).geometries[0] as GeometryCollection
  ).geometries[0] as Polygon;
  t.deepEqual(
    amFCRing,
    amSoloRing,
    "AM-bbox Feature wrapped in FeatureCollection matches standalone rotation"
  );
  t.deepEqual(
    amGCOut.coordinates[0],
    amSoloRing,
    "AM-bbox Polygon wrapped in GeometryCollection matches standalone rotation"
  );
  t.deepEqual(
    nestedAMOut.coordinates[0],
    amSoloRing,
    "AM-bbox Polygon in nested GeometryCollection matches standalone rotation"
  );
  t.ok(
    shiftedArea(amFCRing) > 90 &&
      Math.max(...amFCRing.map((p) => p[0])) -
        Math.min(...amFCRing.map((p) => p[0])) <
        20,
    "AM-bbox in FeatureCollection preserves positive CCW area without 360-deg tear"
  );

  // Holed AM-bbox Feature wrapped in FeatureCollection (default centroid + vertex pivot)
  const amHoledFeat = polygon(
    [
      [
        [175, -20],
        [-175, -20],
        [-175, -10],
        [175, -10],
        [175, -20],
      ],
      [
        [178, -18],
        [178, -12],
        [-178, -12],
        [-178, -18],
        [178, -18],
      ],
    ],
    {},
    { bbox: [175, -20, 0, -175, -10, 100] }
  );
  for (const opts of [undefined, { pivot: [-178, -18] as Position }]) {
    const outFC = rotate(featureCollection([amHoledFeat]), 30, opts).features[0]
      .geometry.coordinates;
    t.ok(
      shiftedArea(outFC[0]) > 90 && shiftedArea(outFC[1]) < -20,
      `3D AM-bbox holed polygon in FC preserves CCW outer and CW hole (pivot=${opts ? "vertex" : "centroid"})`
    );
    t.ok(
      Math.min(...outFC[1].map((p) => p[0])) >
        Math.min(...outFC[0].map((p) => p[0])) &&
        Math.max(...outFC[1].map((p) => p[0])) <
          Math.max(...outFC[0].map((p) => p[0])),
      `3D AM-bbox holed polygon in FC keeps hole strictly inside outer (pivot=${opts ? "vertex" : "centroid"})`
    );
  }
  t.end();
});

test("rotate -- per-part antimeridian bbox ownership prevents sibling PM inversion (ROT-134-1)", (t) => {
  const shiftedArea = (ring: Position[]): number => {
    const [x0, y0] = ring[0];
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      sum +=
        (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
        (ring[i + 1][0] - x0) * (ring[i][1] - y0);
    }
    return sum / 2;
  };
  const lonSpan = (ring: Position[]): number =>
    Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0]));

  const fijiCoords: Position[][] = [
    [
      [175, -20],
      [-175, -20],
      [-175, -10],
      [175, -10],
      [175, -20],
    ],
  ];
  const widePMCoords: Position[][] = [
    [
      [-100, 0],
      [100, 0],
      [100, 10],
      [-100, 10],
      [-100, 0],
    ],
  ];
  const fijiAM = polygon(fijiCoords, {}, { bbox: [175, -20, -175, -10] });
  const fijiNoBbox = polygon(fijiCoords);
  const widePM = polygon(widePMCoords, {}, { bbox: [-100, 0, 100, 10] });
  const widePMNoBbox = polygon(widePMCoords);
  const fijiGeomAM: Polygon = {
    type: "Polygon",
    bbox: [175, -20, -175, -10],
    coordinates: fijiCoords,
  };
  const widePMGeom: Polygon = {
    type: "Polygon",
    bbox: [-100, 0, 100, 10],
    coordinates: widePMCoords,
  };

  const pivots: Array<[string, { pivot: Position } | undefined]> = [
    ["default", undefined],
    ["pivot:[0,80]", { pivot: [0, 80] }],
    ["pivot:[0,90]", { pivot: [0, 90] }],
    ["pivot:[0,-90]", { pivot: [0, -90] }],
  ];
  for (const [label, opts] of pivots) {
    const fcOut = rotate(featureCollection([fijiAM, widePM]), 15, opts);
    const wideRing = fcOut.features[1].geometry.coordinates[0];
    t.ok(
      shiftedArea(wideRing) > 1500,
      `FC([fijiAM, widePM]) keeps widePM CCW (${label})`
    );
    if (opts) {
      t.deepEqual(
        wideRing,
        rotate(widePM, 15, opts).geometry.coordinates[0],
        `FC([fijiAM, widePM]) widePM matches standalone (${label})`
      );
    }
    const fcNoBbox = rotate(
      featureCollection([fijiAM, widePMNoBbox]),
      15,
      opts
    );
    t.ok(
      shiftedArea(fcNoBbox.features[1].geometry.coordinates[0]) > 1500,
      `FC([fijiAM, widePMNoBbox]) keeps widePM CCW (${label})`
    );
    const gcOut = rotate(geometryCollection([fijiGeomAM, widePMGeom]), 15, opts)
      .geometry.geometries[1] as Polygon;
    t.ok(
      shiftedArea(gcOut.coordinates[0]) > 1500,
      `GC([fijiGeomAM, widePMGeom]) keeps widePM CCW (${label})`
    );
    const nestedOut = rotate(
      featureCollection([geometryCollection([fijiGeomAM, widePMGeom])]),
      15,
      opts
    ).features[0].geometry.geometries[1] as Polygon;
    t.ok(
      shiftedArea(nestedOut.coordinates[0]) > 1500,
      `FC([GC([fijiGeomAM, widePMGeom])]) keeps widePM CCW (${label})`
    );
  }

  // Null and empty geometries with AM bbox must not flip widePM
  const nullAM = feature(null, {}, { bbox: [175, -20, -175, -10] });
  const emptyPolyAM = feature(
    {
      type: "Polygon",
      coordinates: [],
      bbox: [175, -20, -175, -10],
    } as Polygon,
    {},
    { bbox: [175, -20, -175, -10] }
  );
  const emptyRingAM = feature({
    type: "Polygon",
    coordinates: [[]],
    bbox: [175, -20, -175, -10],
  } as Polygon);
  for (const [label, sib] of [
    ["null geometry", nullAM],
    ["empty Polygon", emptyPolyAM],
    ["empty ring", emptyRingAM],
  ] as const) {
    const out = rotate(featureCollection([sib, widePM]), 15);
    t.ok(
      shiftedArea((out.features[1].geometry as Polygon).coordinates[0]) > 1500,
      `AM-bbox ${label} sibling does not invert widePM`
    );
  }

  // Root FC 4D & 6D AM bbox inheritance and innermost-valid override precedence
  const fc4Out = rotate(
    featureCollection([fijiNoBbox], { bbox: [175, -20, -175, -10] }),
    30
  ).features[0].geometry.coordinates[0];
  const fc6Out = rotate(
    featureCollection([fijiNoBbox], { bbox: [175, -20, 0, -175, -10, 100] }),
    30
  ).features[0].geometry.coordinates[0];
  t.ok(
    shiftedArea(fc4Out) > 90 && lonSpan(fc4Out) < 20,
    "root FC 4D AM bbox is inherited by child without bbox"
  );
  t.ok(
    shiftedArea(fc6Out) > 90 && lonSpan(fc6Out) < 20,
    "root FC 6D AM bbox is inherited by child without bbox"
  );

  const widePM6D = polygon(
    widePMCoords,
    {},
    { bbox: [-100, 0, 0, 100, 10, 50] }
  );
  t.ok(
    shiftedArea(
      rotate(
        featureCollection([fijiNoBbox, widePM], {
          bbox: [175, -20, -175, -10],
        }),
        15
      ).features[1].geometry.coordinates[0]
    ) > 1500,
    "explicit 4D non-AM feature.bbox overrides parent FC AM bbox"
  );
  t.ok(
    shiftedArea(
      rotate(
        featureCollection([fijiNoBbox, widePM6D], {
          bbox: [175, -20, 0, -175, -10, 100],
        }),
        15
      ).features[1].geometry.coordinates[0]
    ) > 1500,
    "explicit 6D non-AM feature.bbox overrides parent FC AM bbox"
  );
  t.ok(
    shiftedArea(
      rotate(
        featureCollection([fijiNoBbox, feature(widePMGeom)], {
          bbox: [175, -20, -175, -10],
        }),
        15
      ).features[1].geometry.coordinates[0]
    ) > 1500,
    "explicit non-AM geom.bbox overrides parent FC AM bbox"
  );
  t.ok(
    shiftedArea(
      rotate(feature(widePMGeom, {}, { bbox: [175, -20, -175, -10] }), 15)
        .geometry.coordinates[0]
    ) > 1500,
    "explicit non-AM geom.bbox overrides parent feature.bbox"
  );
  const nestedGcOverride: GeometryCollection = {
    type: "GeometryCollection",
    bbox: [175, -20, -175, -10],
    geometries: [
      { type: "Polygon", coordinates: fijiCoords },
      {
        type: "GeometryCollection",
        bbox: [-100, 0, 100, 10],
        geometries: [{ type: "Polygon", coordinates: widePMCoords }],
      },
    ],
  };
  t.ok(
    shiftedArea(
      (
        (rotate(nestedGcOverride, 15).geometries[1] as GeometryCollection)
          .geometries[0] as Polygon
      ).coordinates[0]
    ) > 1500,
    "inner GC non-AM bbox overrides outer GC AM bbox"
  );
  const childAmRing = rotate(
    featureCollection([fijiAM], { bbox: [-175, -20, 175, -10] }),
    30
  ).features[0].geometry.coordinates[0];
  t.ok(
    shiftedArea(childAmRing) > 90 && lonSpan(childAmRing) < 20,
    "explicit child AM bbox overrides parent FC non-AM bbox"
  );

  // Invalid / out-of-range bboxes ignored (and invalid child falls back to valid parent)
  for (const [label, badBbox] of [
    ["w>180", [200, 0, -175, 10] as [number, number, number, number]],
    ["e<-180", [175, 0, -200, 10] as [number, number, number, number]],
    ["NaN", [Number.NaN, 0, -175, 10] as [number, number, number, number]],
  ]) {
    const out = rotate(polygon(widePMCoords, {}, { bbox: badBbox }), 15);
    t.ok(
      shiftedArea(out.geometry.coordinates[0]) > 1500,
      `invalid AM bbox (${label}) does not invert widePM`
    );
  }
  const fallbackRing = rotate(
    featureCollection(
      [polygon(fijiCoords, {}, { bbox: [Number.NaN, 0, 10, 10] })],
      { bbox: [175, -20, -175, -10] }
    ),
    30
  ).features[0].geometry.coordinates[0];
  t.ok(
    shiftedArea(fallbackRing) > 90 && lonSpan(fallbackRing) < 20,
    "invalid child bbox inherits valid parent FC AM bbox"
  );

  // RFC 7946 split MultiPolygon + fijiAM stays unwrapped; + widePM preserves all CCW rings
  const fijiSplitBbox = multiPolygon(
    [
      [
        [
          [179, -17],
          [180, -17],
          [180, -16],
          [179, -16],
          [179, -17],
        ],
      ],
      [
        [
          [-180, -17],
          [-179, -17],
          [-179, -16],
          [-180, -16],
          [-180, -17],
        ],
      ],
    ],
    {},
    { bbox: [179, -17, -179, -16] }
  );
  const pureAmOut = rotate(featureCollection([fijiSplitBbox, fijiAM]), 30);
  t.ok(
    shiftedArea(pureAmOut.features[0].geometry.coordinates[0][0]) > 0 &&
      shiftedArea(pureAmOut.features[0].geometry.coordinates[1][0]) > 0 &&
      shiftedArea(pureAmOut.features[1].geometry.coordinates[0]) > 90 &&
      lonSpan(pureAmOut.features[1].geometry.coordinates[0]) < 20,
    "FC([fijiSplitWithBbox, fijiAM]) stays unwrapped and tear-free"
  );
  const mixedSplitOut = rotate(featureCollection([fijiSplitBbox, widePM]), 15, {
    pivot: [0, 80],
  });
  t.ok(
    shiftedArea(mixedSplitOut.features[0].geometry.coordinates[0][0]) > 0 &&
      shiftedArea(mixedSplitOut.features[0].geometry.coordinates[1][0]) > 0 &&
      shiftedArea(mixedSplitOut.features[1].geometry.coordinates[0]) > 1500,
    "FC([fijiSplitWithBbox, widePM]) keeps all polygon rings CCW"
  );

  // Mixed LineString: AM LineString sibling must not wrap PM-crossing LineString
  const amLine = lineString(
    [
      [175, 0],
      [-175, 0],
    ],
    {},
    { bbox: [175, 0, -175, 0] }
  );
  const pmLine = lineString([
    [-100, 5],
    [100, 5],
  ]);
  const lineOut = rotate(featureCollection([amLine, pmLine]), 15, {
    pivot: [0, 90],
  }).features[1].geometry.coordinates;
  t.deepEqual(
    lineOut,
    [
      [-115, 5],
      [85, 5],
    ],
    "AM-bbox LineString sibling does not shift PM-crossing LineString by +360"
  );

  t.end();
});
