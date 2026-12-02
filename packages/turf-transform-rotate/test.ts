import {
  Feature,
  GeoJSON,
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
