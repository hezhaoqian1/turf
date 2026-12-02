import { Feature, GeoJSON, GeometryCollection, Position } from "geojson";
import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { truncate } from "@turf/truncate";
import {
  point,
  lineString,
  polygon,
  feature,
  geometryCollection,
  featureCollection,
} from "@turf/helpers";
import { transformTranslate as translate } from "./index.js";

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

test("translate", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    let { distance, direction, units, zTranslation } = geojson.properties || {};

    const translated = translate(geojson, distance, direction, {
      units,
      zTranslation,
    });
    const result = featureCollection([
      colorize(truncate(translated, { precision: 6, coordinates: 3 })),
      geojson,
    ]);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, result);
    t.deepLooseEqual(
      result,
      loadJsonFileSync(directories.out + filename),
      name
    );
  }

  t.end();
});

test("translate -- throws", (t) => {
  const pt = point([-70.823364, -33.553984]);

  // @ts-expect-error intentional invalid parameter
  t.throws(() => translate(null, 100, -29), "missing geojson");
  // @ts-expect-error intentional invalid parameter
  t.throws(() => translate(pt, null, 98), "missing distance");
  // @ts-expect-error intentional invalid parameter
  t.throws(() => translate(pt, 23, null), "missing direction");
  // @ts-expect-error intentional invalid parameter
  t.throws(() => translate(pt, 56, 57, { units: "foo" }), "invalid units");
  t.throws(
    // @ts-expect-error intentional invalid parameter
    () => translate(pt, 56, 57, { zTranslation: "foo" }),
    "invalid zTranslation"
  );

  t.end();
});

test("negative distance handling", (t) => {
  const result = translate(point([0, 0]), 10, 0);
  const result2 = translate(point([0, 0]), -10, 0);
  t.deepEqual(result, {
    type: "Feature",
    properties: {},
    geometry: { type: "Point", coordinates: [0, 0.08993203637245381] },
  });
  t.deepEqual(result2, {
    type: "Feature",
    properties: {},
    geometry: { type: "Point", coordinates: [0, -0.08993203637245381] },
  });
  t.end();
});

test("rotate -- mutated input", (t) => {
  const line = lineString([
    [10, 10],
    [12, 15],
  ]);
  const lineBefore = JSON.parse(JSON.stringify(line));

  translate(line, 100, 50);
  t.deepEqual(line, lineBefore, "input should NOT be mutated");

  translate(line, 100, 50, { units: "kilometers", mutate: true });
  t.deepEqual(
    truncate(line, { precision: 1 }),
    lineString([
      [10.7, 10.6],
      [12.7, 15.6],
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
  t.assert(
    translate(geometryCollection([line.geometry]), 100, 50),
    "geometryCollection support"
  );
  t.assert(
    translate(geometryCollection([line.geometry]).geometry, 100, 50),
    "geometryCollection support"
  );
  t.assert(
    translate(featureCollection([line]), 100, 50),
    "featureCollection support"
  );
  t.assert(translate(line.geometry, 100, 50), "geometry line support");
  t.assert(translate(line.geometry, 100, 50), "geometry pt support");
  t.assert(translate(line, 0, 100), "shortcut no-motion");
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

test("translate -- removes stale bbox values", (t) => {
  const input = nestedGeojsonWithBboxes();
  const translated = translate(input, 10, 45);

  t.equal(countBboxes(translated), 0, "removes bboxes from cloned output");
  t.ok(countBboxes(input) > 0, "does not alter input by default");

  translate(input, 10, 45, { mutate: true });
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

function ringSignedArea(ring: Position[]): number {
  let area = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return area / 2;
}

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === "object") {
    Object.freeze(obj);
    Object.values(obj).forEach((v) => deepFreeze(v));
  }
  return obj;
}

test("translate -- no-motion cloning and non-boolean mutate", (t) => {
  const sq = polygon(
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
  );
  const zeroMoved = translate(sq, 0, 45);
  t.notEqual(zeroMoved, sq, "distance=0 returns cloned GeoJSON");
  t.notEqual(zeroMoved.bbox, sq.bbox, "distance=0 clones bbox array");
  t.deepEqual(zeroMoved, sq, "distance=0 preserves coordinates and bbox");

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
  const unfrozen = translate(frozen, 0, 45);
  t.notOk(
    Object.isFrozen(unfrozen),
    "distance=0 clone of frozen input is mutable"
  );
  t.notOk(
    Object.isFrozen(unfrozen.bbox),
    "distance=0 cloned bbox of frozen input is mutable"
  );

  t.throws(
    () => Reflect.apply(translate, undefined, [sq, 0, null]),
    "distance=0 still validates direction"
  );
  t.throws(
    () => Reflect.apply(translate, undefined, [sq, 0, 45, { units: "bogus" }]),
    "distance=0 still validates units"
  );

  for (const mutateVal of [null, 0, "", "nonBoolean"]) {
    const input = polygon([
      [
        [9, 19],
        [11, 19],
        [11, 21],
        [9, 21],
        [9, 19],
      ],
    ]);
    const before = JSON.stringify(input);
    Reflect.apply(translate, undefined, [
      input,
      100,
      45,
      { mutate: mutateVal },
    ]);
    t.equal(
      JSON.stringify(input),
      before,
      `non-boolean mutate (${String(mutateVal)}) does not mutate input`
    );
  }

  t.end();
});

test("translate -- aliased closing vertex under mutate: true", (t) => {
  const p0: Position = [0, 0, 10];
  const aliased = polygon([[p0, [2, 0, 10], [2, 2, 10], [0, 2, 10], p0]]);
  const expected = translate(
    polygon([
      [
        [0, 0, 10],
        [2, 0, 10],
        [2, 2, 10],
        [0, 2, 10],
        [0, 0, 10],
      ],
    ]),
    100,
    180,
    { zTranslation: 5 }
  );
  const mutated = translate(aliased, 100, 180, {
    zTranslation: 5,
    mutate: true,
  });

  t.deepEqual(
    mutated.geometry.coordinates,
    expected.geometry.coordinates,
    "aliased closing vertex is translated only once (XY and Z)"
  );

  // Pure-Z translation with aliased closing vertex and mutate: true
  const p0z: Position = [1, 2, 10];
  const aliasedZ = polygon([[p0z, [2, 2, 10], [2, 3, 10], [1, 3, 10], p0z]]);
  translate(aliasedZ, 0, 0, { zTranslation: 5, mutate: true });
  t.equal(
    aliasedZ.geometry.coordinates[0][0][2],
    15,
    "pure-Z mutate: true shifts aliased closing vertex Z once"
  );

  t.end();
});

test("translate -- strict numeric validation", (t) => {
  const pt3d = point([10, 20, 10]);

  for (const badDist of [NaN, Infinity, -Infinity, "10", false]) {
    t.throws(
      () => Reflect.apply(translate, undefined, [pt3d, badDist, 45]),
      `invalid distance (${String(badDist)}) throws`
    );
  }
  for (const badDir of [NaN, Infinity, -Infinity, "90", "", false]) {
    t.throws(
      () => Reflect.apply(translate, undefined, [pt3d, -10, badDir]),
      `invalid direction (${String(badDir)}) throws`
    );
  }
  for (const badZ of ["10", [10], true, null, NaN, Infinity, -Infinity]) {
    t.throws(
      () =>
        Reflect.apply(translate, undefined, [
          pt3d,
          10,
          45,
          { zTranslation: badZ },
        ]),
      `invalid zTranslation (${String(badZ)}) throws`
    );
  }
  for (const badOpts of [null, [], false, 0, ""]) {
    t.throws(
      () => Reflect.apply(translate, undefined, [pt3d, 10, 45, badOpts]),
      `invalid options (${String(badOpts)}) throws`
    );
  }

  t.end();
});

test("translate -- polar singularity and polar crossing", (t) => {
  // South Pole departure and arrival symmetry with North Pole
  const spNorth = translate(point([0, -90]), 100, 0);
  const npSouth = translate(point([0, 90]), 100, 180);
  t.equal(
    spNorth.geometry.coordinates[0],
    0,
    "South Pole north stays on lon 0"
  );
  t.equal(
    npSouth.geometry.coordinates[0],
    0,
    "North Pole south stays on lon 0"
  );
  t.ok(
    Math.abs(
      spNorth.geometry.coordinates[1] + npSouth.geometry.coordinates[1]
    ) < 1e-12,
    "South Pole and North Pole meridional departure are symmetric"
  );

  const spEast = translate(point([0, -90]), 100, 90);
  t.deepEqual(
    spEast.geometry.coordinates,
    [0, -90],
    "eastward motion at South Pole stays finite at pole"
  );

  const deg10Km = ((10 * Math.PI) / 180) * 6371.0088;
  const arriveSP = translate(point([0, -80]), deg10Km, 180);
  t.ok(
    Number.isFinite(arriveSP.geometry.coordinates[0]) &&
      Math.abs(arriveSP.geometry.coordinates[1] - -90) < 1e-12,
    "arriving at South Pole succeeds without NaN"
  );

  // Holed polygon near North Pole: cross, straddle, and multi-pole wrap
  const northPoleHole = polygon([
    [
      [-10, 87],
      [10, 87],
      [10, 89],
      [-10, 89],
      [-10, 87],
    ],
    [
      [-4, 87.6],
      [-4, 88.4],
      [4, 88.4],
      [4, 87.6],
      [-4, 87.6],
    ],
  ]);

  for (const dist of [222, 500, 25000]) {
    const moved = translate(northPoleHole, dist, 0);
    const [ext, hole] = moved.geometry.coordinates;
    const lats = [...ext, ...hole].map((c) => c[1]);
    t.ok(
      lats.every((lat) => Number.isFinite(lat) && lat >= -90 && lat <= 90),
      `dist=${dist}km keeps all latitudes in [-90, 90]`
    );
    t.ok(
      ringSignedArea(ext) > 0 && ringSignedArea(hole) < 0,
      `dist=${dist}km preserves outer CCW and hole CW winding`
    );
  }

  // South Pole vertex polygon (including holed diagonal check)
  const spPoly = polygon([
    [
      [0, -90],
      [10, -85],
      [0, -85],
      [0, -90],
    ],
  ]);
  for (const dir of [0, 90, 180]) {
    const moved = translate(spPoly, 100, dir);
    const ring = moved.geometry.coordinates[0];
    t.ok(
      ring.every(
        (c) =>
          Number.isFinite(c[0]) &&
          Number.isFinite(c[1]) &&
          c[1] >= -90 &&
          c[1] <= 90
      ),
      `South Pole vertex polygon dir=${dir} stays finite and in-bounds`
    );
    t.ok(
      ringSignedArea(ring) > 0,
      `South Pole vertex polygon dir=${dir} preserves CCW winding`
    );
  }

  const spHoled = polygon([
    [
      [-5, -90],
      [5, -90],
      [5, -86],
      [-5, -86],
      [-5, -90],
    ],
    [
      [-2, -89],
      [-2, -87],
      [2, -87],
      [2, -89],
      [-2, -89],
    ],
  ]);
  const spHoledMoved = translate(spHoled, 300, 45);
  const [spExt, spHole] = spHoledMoved.geometry.coordinates;
  const spExtLons = spExt.map((c) => c[0]);
  const spHoleLons = spHole.map((c) => c[0]);
  t.ok(
    Math.min(...spHoleLons) > Math.min(...spExtLons) &&
      Math.max(...spHoleLons) < Math.max(...spExtLons),
    "South Pole holed polygon diagonal translation keeps hole inside shell"
  );
  t.ok(
    ringSignedArea(spExt) > 0 && ringSignedArea(spHole) < 0,
    "South Pole holed polygon diagonal translation preserves winding"
  );

  t.end();
});

test("translate -- high-latitude and unwrapped antimeridian continuity", (t) => {
  const highLatHole75 = polygon([
    [
      [-97, 74.5],
      [-93, 74.5],
      [-93, 75.5],
      [-97, 75.5],
      [-97, 74.5],
    ],
    [
      [-95.8, 74.8],
      [-95.8, 75.2],
      [-94.2, 75.2],
      [-94.2, 74.8],
      [-95.8, 74.8],
    ],
  ]);
  const movedHighLat = translate(highLatHole75, 5200, 90);
  const hlLons = movedHighLat.geometry.coordinates.flat().map((c) => c[0]);
  t.ok(
    Math.max(...hlLons) - Math.min(...hlLons) < 30,
    "high-latitude 5200 km E stays continuous without 360-degree tear"
  );
  t.ok(
    ringSignedArea(movedHighLat.geometry.coordinates[0]) > 0 &&
      ringSignedArea(movedHighLat.geometry.coordinates[1]) < 0,
    "high-latitude 5200 km E preserves outer CCW and hole CW winding"
  );

  const farUnwrapped = polygon([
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
  const movedFar = translate(farUnwrapped, 100, 90);
  const farLons = movedFar.geometry.coordinates.flat().map((c) => c[0]);
  t.ok(
    Math.min(...farLons) > 539 && Math.max(...farLons) < 543,
    "far-unwrapped longitude 540 translates continuously without tearing"
  );
  t.ok(
    ringSignedArea(movedFar.geometry.coordinates[0]) > 0 &&
      ringSignedArea(movedFar.geometry.coordinates[1]) < 0,
    "far-unwrapped longitude 540 preserves winding"
  );

  t.end();
});

test("translate -- nested GeometryCollection, Feature(null), 4D coords, pure Z", (t) => {
  const nestedGC: GeometryCollection = {
    type: "GeometryCollection",
    bbox: [0, 0, 1, 1],
    geometries: [
      point([0, 0]).geometry,
      {
        type: "GeometryCollection",
        bbox: [0, 0, 1, 1],
        geometries: [
          lineString([
            [0, 0],
            [1, 1],
          ]).geometry,
        ],
      },
    ],
  };
  const movedGC = translate(nestedGC, 10, 0);
  t.equal(countBboxes(movedGC), 0, "nested GeometryCollection removes bboxes");
  const innerGC = movedGC.geometries[1];
  t.equal(innerGC.type, "GeometryCollection");
  if (innerGC.type === "GeometryCollection") {
    const innerLine = innerGC.geometries[0];
    t.equal(innerLine.type, "LineString");
    if (innerLine.type === "LineString") {
      t.ok(
        innerLine.coordinates[0][1] > 0.08,
        "nested GeometryCollection coordinates are translated"
      );
    }
  }

  const nullFeat = feature(null);
  const movedNull = translate(nullFeat, 10, 45);
  t.notEqual(movedNull, nullFeat, "Feature(null) is cloned");
  t.deepEqual(movedNull, nullFeat, "Feature(null) succeeds cleanly");

  t.deepEqual(
    translate(featureCollection([]), 10, 45),
    featureCollection([]),
    "empty FeatureCollection succeeds"
  );
  t.deepEqual(
    translate(geometryCollection([]), 10, 45),
    geometryCollection([]),
    "empty GeometryCollection succeeds"
  );

  const line4d = lineString([
    [0, 0, 10, 99],
    [2, 2, 20, 88],
  ]);
  const moved4d = translate(line4d, 10, 45, { zTranslation: 5 });
  t.equal(moved4d.geometry.coordinates[0][2], 15, "4D Z coordinate translated");
  t.equal(moved4d.geometry.coordinates[0][3], 99, "4D M coordinate preserved");
  t.equal(moved4d.geometry.coordinates[1][2], 25, "4D Z coordinate translated");
  t.equal(moved4d.geometry.coordinates[1][3], 88, "4D M coordinate preserved");

  const ptPureZ = point(
    [12.3456789, 45.6789012, 10],
    {},
    {
      bbox: [12.3456789, 45.6789012, 10, 12.3456789, 45.6789012, 10],
    }
  );
  const movedPureZ = translate(ptPureZ, 0, 0, { zTranslation: 5 });
  t.deepEqual(
    movedPureZ.geometry.coordinates,
    [12.3456789, 45.6789012, 15],
    "pure Z translation (distance=0) introduces zero XY drift"
  );
  t.equal(countBboxes(movedPureZ), 0, "pure Z translation removes stale bbox");

  t.end();
});
