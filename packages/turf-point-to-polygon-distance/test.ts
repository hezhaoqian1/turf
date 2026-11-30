import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import { point } from "@turf/helpers";
import { polygon } from "@turf/helpers";
import { pointToPolygonDistance } from "./index.js";
import { featureCollection } from "@turf/helpers";
import {
  Feature,
  GeoJsonProperties,
  MultiPolygon,
  Point,
  Polygon,
} from "geojson";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const fixturesPath = path.join(__dirname, "test_fixtures") + path.sep;

const fixtures = fs.readdirSync(fixturesPath).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(fixturesPath + filename),
  };
});

test("turf-point-to-polygon-distance", (t) => {
  for (const { name, geojson } of fixtures) {
    // @ts-expect-error geojson
    const fc = featureCollection(geojson?.features || []);
    const points: Feature<Point, GeoJsonProperties>[] = fc.features.filter(
      (f): f is Feature<Point, GeoJsonProperties> => f.geometry.type === "Point"
    );
    const polygon = fc.features.find((f) =>
      ["Polygon", "MultiPolygon"].includes(f.geometry.type)
    ) as Feature<Polygon | MultiPolygon, GeoJsonProperties>;
    if (!polygon)
      throw new Error(`No polygon found in the feature collection in ${name}`);
    for (const point of points) {
      const expectedDistance = point.properties?.expected_distance;
      const units = point.properties?.units;
      const distance = pointToPolygonDistance(point, polygon, { units });
      t.equal(distance, expectedDistance, name, {
        message: `${name} - ${point.properties?.name}`,
      });
    }
  }
  // Handle Errors
  t.throws(
    // @ts-expect-error invalid geometry
    () => pointToPolygonDistance(polygon([]), polygon([])),
    "throws - invalid geometry"
  );
  t.throws(
    () => pointToPolygonDistance(point([0, 0]), polygon([])),
    "throws - empty coordinates"
  );
  t.end();
});

test("turf-point-to-polygon-distance -- geodesic spherical PIP sign & edge continuity", (t) => {
  // Wide mid-latitude polygon whose southern great-circle edge bows north to ~67.2395°
  const widePoly = polygon([
    [
      [-60, 50],
      [60, 50],
      [60, 70],
      [-60, 70],
      [-60, 50],
    ],
  ]);

  const d49999 = pointToPolygonDistance([0, 49.999], widePoly);
  const d50 = pointToPolygonDistance([0, 50], widePoly);
  const d60 = pointToPolygonDistance([0, 60], widePoly);
  const d6723 = pointToPolygonDistance([0, 67.23], widePoly);
  const gcMidLat =
    (Math.atan(
      Math.tan((50 * Math.PI) / 180) / Math.cos((60 * Math.PI) / 180)
    ) *
      180) /
    Math.PI;
  const dOnGc = pointToPolygonDistance([0, gcMidLat], widePoly);
  const d6725 = pointToPolygonDistance([0, 67.25], widePoly);
  const d6727 = pointToPolygonDistance([0, 67.27], widePoly);
  const d69 = pointToPolygonDistance([0, 69], widePoly);

  t.ok(
    d49999 > 1917 && d49999 < 1918,
    `[0, 49.999] is ~+1917 km outside spherical widePoly, got ${d49999}`
  );
  t.ok(
    d50 > 1916 && d50 < 1917,
    `[0, 50] is ~+1916.95 km outside spherical widePoly (no 3834 km cliff), got ${d50}`
  );
  t.ok(
    Math.abs(d49999 - d50) < 0.2,
    `no discontinuous jump across planar south edge [0, 50]: delta=${Math.abs(d49999 - d50)}`
  );
  t.ok(
    d60 > 804 && d60 < 806,
    `[0, 60] is ~+805 km outside spherical widePoly, got ${d60}`
  );
  t.ok(
    d6723 > 1.0 && d6723 < 1.2,
    `[0, 67.23] just south of great-circle edge is positive (~+1.06 km), got ${d6723}`
  );
  t.ok(
    Math.abs(dOnGc) < 1e-9,
    `[0, ${gcMidLat.toFixed(6)}] on great-circle midpoint is ~0 km, got ${dOnGc}`
  );
  t.ok(
    d6725 < -1.1 && d6725 > -1.3,
    `[0, 67.25] just north of great-circle edge is negative (~-1.16 km), got ${d6725}`
  );
  t.ok(
    d6727 < -3.3 && d6727 > -3.5,
    `[0, 67.27] north of great-circle edge is negative (~-3.39 km), got ${d6727}`
  );
  t.ok(
    d69 < -195 && d69 > -197,
    `[0, 69] inside spherical widePoly is ~-195.76 km, got ${d69}`
  );

  // Continuity sweep across the entire bowed southern great-circle edge
  const stepDeg = 0.005;
  const maxStepKm = 111.32 * stepDeg + 1e-3;
  let prev = pointToPolygonDistance([0, 67.2], widePoly);
  let maxJump = 0;
  for (let i = 1; i <= 16; i++) {
    const lat = 67.2 + i * stepDeg;
    const curr = pointToPolygonDistance([0, lat], widePoly);
    const jump = Math.abs(curr - prev);
    if (jump > maxJump) maxJump = jump;
    prev = curr;
  }
  t.ok(
    maxJump <= maxStepKm,
    `continuity sweep across widePoly great-circle edge: maxJump=${maxJump.toFixed(6)} km <= ${maxStepKm.toFixed(6)} km`
  );

  // Planar mode on widePoly stays purely planar (south edge at lat=50)
  const planar49999 = pointToPolygonDistance([0, 49.999], widePoly, {
    method: "planar",
  });
  const planar50 = pointToPolygonDistance([0, 50], widePoly, {
    method: "planar",
  });
  const planar50001 = pointToPolygonDistance([0, 50.001], widePoly, {
    method: "planar",
  });
  t.ok(planar49999 > 0 && planar49999 < 0.2, "planar [0, 49.999] is positive");
  t.ok(Object.is(planar50, 0), "planar [0, 50] on planar edge is +0");
  t.ok(planar50001 < 0 && planar50001 > -0.2, "planar [0, 50.001] is negative");

  // Narrow 0.2° polygon where geodesic south edge bows +4.85 m north of lat=45
  const tinyPoly = polygon([
    [
      [-0.1, 45],
      [0.1, 45],
      [0.1, 46],
      [-0.1, 46],
      [-0.1, 45],
    ],
  ]);
  const tinySouth = pointToPolygonDistance([0, 44.99999], tinyPoly, {
    units: "meters",
  });
  const tinyOnPlanar = pointToPolygonDistance([0, 45], tinyPoly, {
    units: "meters",
  });
  const tinyInLune = pointToPolygonDistance([0, 45.0000366], tinyPoly, {
    units: "meters",
  });
  const tinyInside = pointToPolygonDistance([0, 45.00005], tinyPoly, {
    units: "meters",
  });

  t.ok(
    tinySouth > 5.9 && tinySouth < 6.1,
    `tinyPoly [0, 44.99999] is ~+5.96 m, got ${tinySouth}`
  );
  t.ok(
    tinyOnPlanar > 4.8 && tinyOnPlanar < 4.9,
    `tinyPoly [0, 45] is ~+4.85 m outside geodesic edge, got ${tinyOnPlanar}`
  );
  t.ok(
    tinyInLune > 0.7 && tinyInLune < 0.85,
    `tinyPoly [0, 45.0000366] in lune is positive (~+0.78 m), got ${tinyInLune}`
  );
  t.ok(
    tinyInside < -0.65 && tinyInside > -0.75,
    `tinyPoly [0, 45.00005] inside geodesic edge is negative (~-0.71 m), got ${tinyInside}`
  );

  // Fine continuity sweep across tinyPoly geodesic south edge
  const tinyStepDeg = 0.000005;
  const tinyMaxStepM = 111320 * tinyStepDeg + 0.05;
  let tinyPrev = pointToPolygonDistance([0, 44.99999], tinyPoly, {
    units: "meters",
  });
  let tinyMaxJump = 0;
  for (let i = 1; i <= 18; i++) {
    const lat = 44.99999 + i * tinyStepDeg;
    const curr = pointToPolygonDistance([0, lat], tinyPoly, {
      units: "meters",
    });
    const jump = Math.abs(curr - tinyPrev);
    if (jump > tinyMaxJump) tinyMaxJump = jump;
    tinyPrev = curr;
  }
  t.ok(
    tinyMaxJump <= tinyMaxStepM,
    `continuity sweep across tinyPoly great-circle edge: maxJump=${tinyMaxJump.toFixed(4)} m <= ${tinyMaxStepM.toFixed(4)} m`
  );

  t.end();
});

test("turf-point-to-polygon-distance -- spherical winding, antipodes, poles, ribbons, and antimeridian", (t) => {
  const outerCCW = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const outerCW = [...outerCCW].reverse();
  const holeCCW = [
    [3, 3],
    [7, 3],
    [7, 7],
    [3, 7],
    [3, 3],
  ];
  const holeCW = [...holeCCW].reverse();

  // All 4 combinations of outer/hole winding must produce identical results
  const combos = [
    polygon([outerCCW, holeCW]),
    polygon([outerCCW, holeCCW]),
    polygon([outerCW, holeCW]),
    polygon([outerCW, holeCCW]),
  ];
  const probePts: [number, number][] = [
    [5, 5], // inside hole (positive)
    [1.5, 5], // solid interior (negative)
    [-5, 5], // exterior (positive)
    [-175, -5], // antipode of [5, 5] (positive)
    [-180, 0], // antipode of vertex [0, 0] (positive)
    [-175, 0], // antipode of edge midpoint [5, 0] (positive)
  ];
  for (const pt of probePts) {
    const ref = pointToPolygonDistance(pt, combos[0]);
    for (let i = 1; i < combos.length; i++) {
      const got = pointToPolygonDistance(pt, combos[i]);
      t.ok(
        Math.abs(got - ref) < 1e-9,
        `winding combo ${i} matches ref on ${JSON.stringify(pt)}: ${got} vs ${ref}`
      );
    }
  }
  t.ok(
    pointToPolygonDistance([5, 5], combos[0]) > 200,
    "inside hole is positive"
  );
  t.ok(
    pointToPolygonDistance([1.5, 5], combos[0]) < -150,
    "inside solid band is negative"
  );
  t.ok(
    pointToPolygonDistance([-175, -5], combos[0]) > 18000,
    "antipode of interior is positive (>18000 km)"
  );
  t.ok(
    pointToPolygonDistance([-180, 0], combos[0]) > 18000,
    "antipode of vertex is positive (>18000 km)"
  );
  t.ok(
    pointToPolygonDistance([-175, 0], combos[0]) > 18000,
    "antipode of edge midpoint is positive (>18000 km)"
  );

  // Wide equatorial ribbon (>180° span) where both [90, 0] and antipode [-90, 0] are inside
  const ribbon = polygon([
    [
      [-100, -1],
      [-50, -1],
      [0, -1],
      [50, -1],
      [100, -1],
      [100, 1],
      [50, 1],
      [0, 1],
      [-50, 1],
      [-100, 1],
      [-100, -1],
    ],
  ]);
  const ribbonIn = pointToPolygonDistance([90, 0], ribbon);
  const ribbonOut = pointToPolygonDistance([180, 0], ribbon);
  t.ok(
    ribbonIn < -118 && ribbonIn > -119,
    `[90, 0] inside >180° ribbon (with antipode also inside) is negative (~-118.51 km), got ${ribbonIn}`
  );
  t.ok(
    ribbonOut > 8000,
    `[180, 0] outside >180° ribbon is positive, got ${ribbonOut}`
  );

  // Polar caps & holed polar cap
  const northCap = polygon([
    [
      [0, 80],
      [90, 80],
      [180, 80],
      [-90, 80],
      [0, 80],
    ],
  ]);
  t.ok(
    pointToPolygonDistance([0, 90], northCap) < -700,
    "North Pole inside North Polar cap is negative"
  );
  t.ok(
    pointToPolygonDistance([0, -90], northCap) > 18000,
    "South Pole outside North Polar cap is positive"
  );

  const southCap = polygon([
    [
      [0, -80],
      [-90, -80],
      [180, -80],
      [90, -80],
      [0, -80],
    ],
  ]);
  t.ok(
    pointToPolygonDistance([0, -90], southCap) < -700,
    "South Pole inside South Polar cap is negative"
  );
  t.ok(
    pointToPolygonDistance([0, 90], southCap) > 18000,
    "North Pole outside South Polar cap is positive"
  );

  const holedNorthCap = polygon([
    [
      [0, 70],
      [90, 70],
      [180, 70],
      [-90, 70],
      [0, 70],
    ],
    [
      [0, 85],
      [-90, 85],
      [180, 85],
      [90, 85],
      [0, 85],
    ],
  ]);
  t.ok(
    pointToPolygonDistance([0, 90], holedNorthCap) > 300,
    "North Pole inside polar hole is positive"
  );
  // Great-circle edge [0, 70] -> [90, 70] bows poleward to ~75.565° at lon=45°
  t.ok(
    pointToPolygonDistance([45, 73], holedNorthCap) > 250,
    "[45, 73] south of bowed spherical polar edge is positive"
  );
  t.ok(
    pointToPolygonDistance([45, 81], holedNorthCap) < -500,
    "[45, 81] in polar annulus is negative"
  );
  t.ok(
    pointToPolygonDistance([45, 60], holedNorthCap) > 1000,
    "[45, 60] outside polar cap is positive"
  );

  // Antimeridian holed Polygon WITHOUT bbox works intrinsically in geodesic mode
  const amNoBBoxHoled = polygon([
    [
      [170, 0],
      [-170, 0],
      [-170, 10],
      [170, 10],
      [170, 0],
    ],
    [
      [175, 3],
      [175, 7],
      [-175, 7],
      [-175, 3],
      [175, 3],
    ],
  ]);
  const amNoBBoxHole = pointToPolygonDistance([180, 5], amNoBBoxHoled);
  const amNoBBoxSolid = pointToPolygonDistance([172, 5], amNoBBoxHoled);
  const amNoBBoxFar = pointToPolygonDistance([0, 5], amNoBBoxHoled);
  t.ok(
    amNoBBoxHole > 220 && amNoBBoxHole < 225,
    `geodesic antimeridian hole without bbox is positive (~+222 km), got ${amNoBBoxHole}`
  );
  t.ok(
    amNoBBoxSolid < -220 && amNoBBoxSolid > -225,
    `geodesic antimeridian solid band without bbox is negative, got ${amNoBBoxSolid}`
  );
  t.ok(
    amNoBBoxFar > 18000,
    `geodesic [0, 5] outside antimeridian polygon without bbox is >18000 km, got ${amNoBBoxFar}`
  );

  // Exact hemisphere tie-break follows RFC 7946 CCW (Northern Hemisphere)
  const northernHemisphere = polygon([
    [
      [0, 0],
      [120, 0],
      [-120, 0],
      [0, 0],
    ],
  ]);
  t.ok(
    pointToPolygonDistance([0, 45], northernHemisphere) < -4900,
    "CCW equatorial hemisphere contains [0, 45]"
  );
  t.ok(
    pointToPolygonDistance([0, -45], northernHemisphere) > 4900,
    "CCW equatorial hemisphere excludes [0, -45]"
  );

  t.end();
});

test("turf-point-to-polygon-distance -- no -0 on boundaries and holed polygons", (t) => {
  const sq = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const holed = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [3, 3],
      [7, 3],
      [7, 7],
      [3, 7],
      [3, 3],
    ],
  ]);
  const holedOnPrimeMeridian = polygon([
    [
      [-5, -5],
      [5, -5],
      [5, 5],
      [-5, 5],
      [-5, -5],
    ],
    [
      [0, -2],
      [3, -2],
      [3, 2],
      [0, 2],
      [0, -2],
    ],
  ]);
  const mp: Feature<MultiPolygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [0, 0],
            [4, 0],
            [4, 4],
            [0, 4],
            [0, 0],
          ],
        ],
        [
          [
            [10, 0],
            [14, 0],
            [14, 4],
            [10, 4],
            [10, 0],
          ],
        ],
      ],
    },
  };

  for (const method of ["geodesic", "planar"] as const) {
    const onOuterEdge = pointToPolygonDistance(point([0, 5]), sq, { method });
    t.ok(
      Object.is(onOuterEdge, 0),
      `exact outer edge returns +0 (${method}), got ${onOuterEdge}`
    );

    const onOuterVertex = pointToPolygonDistance(point([0, 0]), sq, { method });
    t.ok(
      Object.is(onOuterVertex, 0),
      `exact outer vertex returns +0 (${method}), got ${onOuterVertex}`
    );

    const onHoledOuterEdge = pointToPolygonDistance(point([0, 5]), holed, {
      method,
    });
    t.ok(
      Object.is(onHoledOuterEdge, 0),
      `exact holed outer edge returns +0 (${method}), got ${onHoledOuterEdge}`
    );

    const onHoleEdgeExact = pointToPolygonDistance(
      point([0, 0]),
      holedOnPrimeMeridian,
      { method }
    );
    t.ok(
      Object.is(onHoleEdgeExact, 0),
      `exact hole edge returns +0 (${method}), got ${onHoleEdgeExact}`
    );

    const onHoleVertex = pointToPolygonDistance(point([3, 3]), holed, {
      method,
    });
    t.ok(
      Object.is(onHoleVertex, 0),
      `exact hole vertex returns +0 (${method}), got ${onHoleVertex}`
    );

    const onMpEdge = pointToPolygonDistance(point([0, 2]), mp, { method });
    t.ok(
      Object.is(onMpEdge, 0),
      `exact MultiPolygon edge returns +0 (${method}), got ${onMpEdge}`
    );

    const insideHole = pointToPolygonDistance(point([5, 5]), holed, {
      method,
    });
    t.ok(insideHole > 0, `point inside hole is positive (${method})`);

    const solidNearHole = pointToPolygonDistance(point([2.5, 5]), holed, {
      method,
    });
    const solidNearOuter = pointToPolygonDistance(point([0.5, 5]), holed, {
      method,
    });
    t.ok(
      solidNearHole < 0 && solidNearOuter < 0,
      `points in solid ring between outer and hole are negative (${method})`
    );
    t.ok(
      Math.abs(solidNearHole) < 100 && Math.abs(solidNearOuter) < 100,
      `solid ring distances measure to nearest edge (${method})`
    );
  }
  t.end();
});

test("turf-point-to-polygon-distance -- input guards", (t) => {
  const callP2P = pointToPolygonDistance as unknown as (
    ...args: unknown[]
  ) => unknown;
  const sq = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);

  t.throws(
    () =>
      callP2P(point([5, 5]), {
        type: "Feature",
        properties: {},
        geometry: null,
      }),
    /geometry is required/
  );
  t.throws(
    () => callP2P({ type: "Feature", properties: {}, geometry: null }, sq),
    /GeoJSON Point or Position/
  );
  t.throws(
    () =>
      callP2P(point([5, 5]), {
        type: "LineString",
        coordinates: [
          [0, 0],
          [10, 10],
        ],
      }),
    /polygon or multi-polygon is required/
  );
  t.throws(
    () =>
      callP2P(
        {
          type: "LineString",
          coordinates: [
            [0, 0],
            [10, 10],
          ],
        },
        sq
      ),
    /GeoJSON Point or Position/
  );
  t.throws(
    () =>
      callP2P(point([5, 5]), {
        type: "MultiPolygon",
        coordinates: [],
      }),
    /at least one polygon/
  );
  t.throws(() => callP2P([NaN, 5], sq), /finite numbers/);
  t.throws(() => callP2P([Infinity, 5], sq), /finite numbers/);
  t.throws(() => callP2P([5, 5, NaN], sq), /finite numbers/);
  t.throws(
    () =>
      callP2P(point([5, 5]), {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [Infinity, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
        ],
      }),
    /finite numbers/
  );
  t.throws(
    () =>
      callP2P(point([5, 5]), {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [0, 0],
          ],
        ],
      }),
    /4 or more Positions/
  );
  t.throws(
    () =>
      callP2P(point([5, 5]), {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ],
        ],
      }),
    /not equivalent/
  );
  t.throws(() => callP2P(point([5, 5]), sq, null), /options must be an object/);
  t.throws(() => callP2P(point([5, 5]), sq, []), /options must be an object/);
  t.throws(
    () => callP2P(point([5, 5]), sq, "meters"),
    /options must be an object/
  );
  t.throws(
    () => callP2P(point([5, 5]), sq, { method: "invalid" }),
    /method must be/
  );
  t.throws(
    () => callP2P(point([5, 5]), sq, { units: "invalid" }),
    /units is invalid/
  );
  t.throws(
    () => callP2P(point([5, 5]), sq, { units: "toString" }),
    /units is invalid/
  );
  t.end();
});

test("turf-point-to-polygon-distance -- RFC 7946 antimeridian bbox preservation and planar non-mutation", (t) => {
  const amFeature: Feature<Polygon> = {
    type: "Feature",
    bbox: [170, 0, -170, 10],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [170, 0],
          [-170, 0],
          [-170, 10],
          [170, 10],
          [170, 0],
        ],
      ],
    },
  };

  const insideCenter = pointToPolygonDistance([180, 5], amFeature);
  t.ok(
    insideCenter < -555 && insideCenter > -557,
    `dead center [180, 5] is inside (~-555.975 km), got ${insideCenter}`
  );

  const farExterior = pointToPolygonDistance([0, 5], amFeature);
  t.ok(
    farExterior > 18000,
    `far point [0, 5] is outside (~+18012.877 km), got ${farExterior}`
  );

  const amGeomWithBbox: Polygon = {
    type: "Polygon",
    bbox: [170, 0, -170, 10],
    coordinates: amFeature.geometry.coordinates,
  };
  t.equal(
    pointToPolygonDistance([180, 5], amGeomWithBbox),
    insideCenter,
    "bare Polygon with RFC 7946 bbox matches Feature with bbox"
  );

  const amHoled: Feature<Polygon> = {
    type: "Feature",
    bbox: [170, 0, -170, 10],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [170, 0],
          [-170, 0],
          [-170, 10],
          [170, 10],
          [170, 0],
        ],
        [
          [175, 3],
          [-175, 3],
          [-175, 7],
          [175, 7],
          [175, 3],
        ],
      ],
    },
  };
  const inAmHole = pointToPolygonDistance([180, 5], amHoled);
  t.ok(
    inAmHole > 220 && inAmHole < 225,
    `[180, 5] inside antimeridian hole is positive (~+222.39 km), got ${inAmHole}`
  );
  const inAmSolid = pointToPolygonDistance([172, 5], amHoled);
  t.ok(
    inAmSolid < -220 && inAmSolid > -225,
    `[172, 5] in solid band of antimeridian polygon is negative, got ${inAmSolid}`
  );

  // Planar mode with RFC 7946 §5.2 antimeridian bbox
  const planarFar00 = pointToPolygonDistance([0, 0], amFeature, {
    method: "planar",
  });
  t.ok(
    Math.abs(planarFar00 - 18839.791) < 0.01,
    `planar [0, 0] to amFeature is ~+18839.79 km, got ${planarFar00}`
  );

  const planarEdge180 = pointToPolygonDistance([180, 0], amFeature, {
    method: "planar",
  });
  t.ok(
    Object.is(planarEdge180, 0),
    `planar [180, 0] on amFeature south edge is +0, got ${planarEdge180}`
  );

  const planarEdgeNeg180 = pointToPolygonDistance([-180, 0], amFeature, {
    method: "planar",
  });
  t.ok(
    Object.is(planarEdgeNeg180, 0),
    `planar [-180, 0] on amFeature south edge is +0, got ${planarEdgeNeg180}`
  );

  const planarCenter = pointToPolygonDistance([180, 5], amFeature, {
    method: "planar",
  });
  t.ok(
    Math.abs(planarCenter + 555.975) < 0.01,
    `planar [180, 5] inside amFeature is ~-555.98 km, got ${planarCenter}`
  );

  t.equal(
    pointToPolygonDistance([-179, 5], amFeature, { method: "planar" }),
    pointToPolygonDistance([179, 5], amFeature, { method: "planar" }),
    "planar [-179, 5] and [179, 5] are symmetric"
  );
  t.equal(
    pointToPolygonDistance([-10, 0], amFeature, { method: "planar" }),
    pointToPolygonDistance([10, 0], amFeature, { method: "planar" }),
    "planar [-10, 0] and [10, 0] are symmetric"
  );

  // 6-element 3D antimeridian bbox in planar mode
  const amFeature3d: Feature<Polygon> = {
    ...amFeature,
    bbox: [170, 0, -10, -170, 10, 200],
  };
  t.equal(
    pointToPolygonDistance([180, 5], amFeature3d, { method: "planar" }),
    planarCenter,
    "planar 6-element 3D antimeridian bbox matches 4-element bbox"
  );

  // Holed antimeridian polygon in planar mode
  const planarInHole = pointToPolygonDistance([180, 5], amHoled, {
    method: "planar",
  });
  t.ok(
    Math.abs(planarInHole - 222.39) < 0.01,
    `planar [180, 5] inside amHoled hole is ~+222.39 km, got ${planarInHole}`
  );
  const planarInSolid = pointToPolygonDistance([172, 5], amHoled, {
    method: "planar",
  });
  t.ok(
    planarInSolid < -220 && planarInSolid > -225,
    `planar [172, 5] in solid band of amHoled is negative, got ${planarInSolid}`
  );

  // Antimeridian MultiPolygon (with holed member) in both geodesic and planar modes
  const amMultiPolygon: Feature<MultiPolygon> = {
    type: "Feature",
    bbox: [170, -8, -170, 10],
    properties: {},
    geometry: {
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [170, 0],
            [-170, 0],
            [-170, 10],
            [170, 10],
            [170, 0],
          ],
          [
            [175, 3],
            [-175, 3],
            [-175, 7],
            [175, 7],
            [175, 3],
          ],
        ],
        [
          [
            [175, -8],
            [-175, -8],
            [-175, -2],
            [175, -2],
            [175, -8],
          ],
        ],
      ],
    },
  };
  for (const method of ["geodesic", "planar"] as const) {
    const mpInHole = pointToPolygonDistance([180, 5], amMultiPolygon, {
      method,
    });
    t.ok(
      mpInHole > 220 && mpInHole < 225,
      `${method} [180, 5] in AM MultiPolygon hole is positive (~+222.39 km), got ${mpInHole}`
    );
    const mpInsideSecond = pointToPolygonDistance([180, -5], amMultiPolygon, {
      method,
    });
    t.ok(
      mpInsideSecond < -330 && mpInsideSecond > -340,
      `${method} [180, -5] inside second AM MultiPolygon member is negative, got ${mpInsideSecond}`
    );
    t.ok(
      Object.is(
        pointToPolygonDistance([180, 0], amMultiPolygon, { method }),
        0
      ),
      `${method} [180, 0] on AM MultiPolygon boundary is +0`
    );
  }

  // Asymmetric antimeridian bbox [170, 0, -160, 10] verified against translated oracle
  const asymAm: Feature<Polygon> = {
    type: "Feature",
    bbox: [170, 0, -160, 10],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [170, 0],
          [-160, 0],
          [-160, 10],
          [170, 10],
          [170, 0],
        ],
      ],
    },
  };
  const asymOracle = polygon([
    [
      [-15, 0],
      [15, 0],
      [15, 10],
      [-15, 10],
      [-15, 0],
    ],
  ]);
  const asymPoints: [number, number][] = [
    [-179, 5],
    [179, 5],
    [180, 0],
    [0, 0],
    [0, 5],
    [-10, 0],
    [10, 0],
  ];
  for (const pt of asymPoints) {
    let shiftedLon = pt[0] - 185;
    while (shiftedLon < -180) shiftedLon += 360;
    while (shiftedLon > 180) shiftedLon -= 360;
    const got = pointToPolygonDistance(pt, asymAm, { method: "planar" });
    const expected = pointToPolygonDistance([shiftedLon, pt[1]], asymOracle, {
      method: "planar",
    });
    t.ok(
      Math.abs(got - expected) < 1e-9,
      `planar asymmetric AM ${JSON.stringify(pt)}: got ${got}, expected ${expected}`
    );
  }

  // Mixed antimeridian + non-antimeridian MultiPolygon (valid enclosing AM bbox)
  const mixedEnclosingMp: Feature<MultiPolygon> = {
    type: "Feature",
    bbox: [10, 0, -170, 10],
    properties: {},
    geometry: {
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [170, 0],
            [-170, 0],
            [-170, 10],
            [170, 10],
            [170, 0],
          ],
        ],
        [
          [
            [10, 0],
            [20, 0],
            [20, 10],
            [10, 10],
            [10, 0],
          ],
        ],
      ],
    },
  };
  const standaloneNonAm = polygon([
    [
      [10, 0],
      [20, 0],
      [20, 10],
      [10, 10],
      [10, 0],
    ],
  ]);
  const mixedInAm = pointToPolygonDistance([180, 5], mixedEnclosingMp, {
    method: "planar",
  });
  const mixedInNonAm = pointToPolygonDistance([15, 5], mixedEnclosingMp, {
    method: "planar",
  });
  const expectedInNonAm = pointToPolygonDistance([15, 5], standaloneNonAm, {
    method: "planar",
  });
  t.ok(
    Math.abs(mixedInAm + 555.975) < 0.01 &&
      Math.abs(mixedInNonAm - expectedInNonAm) < 1e-9,
    `mixed AM+non-AM MultiPolygon inside distances match exact planar values, got ${mixedInAm}, ${mixedInNonAm}`
  );

  // Planar mode must not mutate input polygon coordinates when |lon - pt[0]| > 180
  const polyNoMutate = polygon([
    [
      [10, 0],
      [20, 0],
      [20, 10],
      [10, 10],
      [10, 0],
    ],
  ]);
  const snapshot = JSON.stringify(polyNoMutate);
  pointToPolygonDistance([-175, -5], polyNoMutate, { method: "planar" });
  t.equal(
    JSON.stringify(polyNoMutate),
    snapshot,
    "planar mode does not mutate caller polygon coordinates when |dlon| > 180"
  );

  // Innermost valid bbox wins (Geometry.bbox > Feature.bbox) in planar mode
  const innerBboxFeature: Feature<Polygon> = {
    type: "Feature",
    bbox: [-180, -90, 180, 90],
    properties: {},
    geometry: {
      type: "Polygon",
      bbox: [170, 0, -170, 10],
      coordinates: amFeature.geometry.coordinates,
    },
  };
  t.equal(
    pointToPolygonDistance([180, 5], innerBboxFeature, { method: "planar" }),
    planarCenter,
    "Geometry.bbox takes precedence over Feature.bbox in planar mode"
  );

  // Overlapping MultiPolygon members (geodesic & planar)
  const overlappingMp: Feature<MultiPolygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
          [
            [3, 3],
            [7, 3],
            [7, 7],
            [3, 7],
            [3, 3],
          ],
        ],
        [
          [
            [4, 4],
            [6, 4],
            [6, 6],
            [4, 6],
            [4, 4],
          ],
        ],
      ],
    },
  };
  for (const method of ["geodesic", "planar"] as const) {
    const inIsland = pointToPolygonDistance([5, 5], overlappingMp, { method });
    t.ok(
      inIsland < -100 && inIsland > -115,
      `${method} [5, 5] inside island inside hole is negative (~-111 km), got ${inIsland}`
    );
    const inMoat = pointToPolygonDistance([3.5, 5], overlappingMp, { method });
    t.ok(
      inMoat > 50 && inMoat < 60,
      `${method} [3.5, 5] in moat between hole and island is positive (~+55.4 km), got ${inMoat}`
    );
  }

  t.end();
});

test("turf-point-to-polygon-distance -- >2pi world masks, polar bands, equatorial continuity, and exact AM bbox", (t) => {
  // 1. >2pi non-polar world-minus-hole mask (all 4 outer/hole winding combinations)
  const worldOuterCCW = [
    [-170, -80],
    [-60, -80],
    [60, -80],
    [170, -80],
    [170, 80],
    [60, 80],
    [-60, 80],
    [-170, 80],
    [-170, -80],
  ];
  const worldOuterCW = [...worldOuterCCW].reverse();
  const worldHoleCW = [
    [-10, -10],
    [-10, 10],
    [10, 10],
    [10, -10],
    [-10, -10],
  ];
  const worldHoleCCW = [...worldHoleCW].reverse();

  for (const [label, rings] of [
    ["CCW+CW", [worldOuterCCW, worldHoleCW]],
    ["CCW+CCW", [worldOuterCCW, worldHoleCCW]],
    ["CW+CW", [worldOuterCW, worldHoleCW]],
    ["CW+CCW", [worldOuterCW, worldHoleCCW]],
  ] as const) {
    const wm = polygon(rings.map((r) => r.map((p) => [...p])));
    const dHole = pointToPolygonDistance([0, 0], wm);
    const dSolid = pointToPolygonDistance([30, 0], wm);
    const dGap = pointToPolygonDistance([180, 0], wm);
    t.ok(
      Math.abs(dHole - 1111.9508) < 0.01,
      `worldMask(${label}) [0,0] inside hole is ~+1111.95 km, got ${dHole}`
    );
    t.ok(
      Math.abs(dSolid + 2223.9016) < 0.01,
      `worldMask(${label}) [30,0] solid interior is ~-2223.90 km, got ${dSolid}`
    );
    t.ok(
      Math.abs(dGap - 1111.9508) < 0.01,
      `worldMask(${label}) [180,0] outside Pacific gap is ~+1111.95 km, got ${dGap}`
    );
  }

  // Antimeridian-crossing >2pi non-polar world mask
  const worldCrossAm = polygon([
    [
      [-150, -80],
      [-40, -80],
      [80, -80],
      [-170, -80],
      [-170, 80],
      [80, 80],
      [-40, 80],
      [-150, 80],
      [-150, -80],
    ],
    [
      [-10, -10],
      [-10, 10],
      [10, 10],
      [10, -10],
      [-10, -10],
    ],
  ]);
  t.ok(
    Math.abs(pointToPolygonDistance([0, 0], worldCrossAm) - 1111.9508) < 0.01,
    "worldCrossAm [0,0] inside hole is ~+1111.95 km"
  );
  t.ok(
    Math.abs(pointToPolygonDistance([30, 0], worldCrossAm) + 2223.9016) < 0.01,
    "worldCrossAm [30,0] solid interior is ~-2223.90 km"
  );
  t.ok(
    Math.abs(pointToPolygonDistance([-160, 0], worldCrossAm) - 1111.9508) <
      0.01,
    "worldCrossAm [-160,0] outside gap is ~+1111.95 km"
  );

  // 2. Cross-equator tropical band [-30 CCW, +30 CW] (+ same-winding & flipped)
  const rM30CCW = [
    [0, -30],
    [120, -30],
    [-120, -30],
    [0, -30],
  ];
  const rM30CW = [...rM30CCW].reverse();
  const rP30CW = [
    [0, 30],
    [-120, 30],
    [120, 30],
    [0, 30],
  ];
  const rP30CCW = [...rP30CW].reverse();

  for (const [label, rings] of [
    ["[-30 CCW, +30 CW]", [rM30CCW, rP30CW]],
    ["[-30 CCW, +30 CCW]", [rM30CCW, rP30CCW]],
    ["[+30 CW, -30 CCW]", [rP30CW, rM30CCW]],
    ["[+30 CW, -30 CW]", [rP30CW, rM30CW]],
  ] as const) {
    const tb = polygon(rings.map((r) => r.map((p) => [...p])));
    const dEq = pointToPolygonDistance([0, 0], tb);
    const dS89 = pointToPolygonDistance([0, -89], tb);
    const dN89 = pointToPolygonDistance([0, 89], tb);
    t.ok(
      Math.abs(dEq + 3335.8524) < 0.01,
      `tropicalBand(${label}) [0,0] is ~-3335.85 km, got ${dEq}`
    );
    t.ok(
      Math.abs(dS89 - 4490.9233) < 0.01,
      `tropicalBand(${label}) [0,-89] is ~+4490.92 km, got ${dS89}`
    );
    t.ok(
      Math.abs(dN89 - 4490.9233) < 0.01,
      `tropicalBand(${label}) [0,89] is ~+4490.92 km to +30 hole, got ${dN89}`
    );
  }

  // Tropical band with an additional non-polar square hole
  const tropWithNonPolarHole = polygon([
    rM30CCW,
    rP30CW,
    [
      [10, -5],
      [10, 5],
      [20, 5],
      [20, -5],
      [10, -5],
    ],
  ]);
  t.ok(
    pointToPolygonDistance([15, 0], tropWithNonPolarHole) > 500,
    "point inside non-polar hole of tropical band is positive"
  );
  t.ok(
    pointToPolygonDistance([0, 0], tropWithNonPolarHole) < -1000,
    "point in solid tropical band outside non-polar hole is negative"
  );

  // 3. Same-hemisphere complement polar band [60N CW, 30N CCW] & same-winding [60N CW, 30N CW]
  const r60NCW = [
    [0, 60],
    [-120, 60],
    [120, 60],
    [0, 60],
  ];
  for (const [label, rings] of [
    ["[60N CW, 30N CCW]", [r60NCW, rP30CCW]],
    ["[60N CW, 30N CW]", [r60NCW, rP30CW]],
  ] as const) {
    const band = polygon(rings.map((r) => r.map((p) => [...p])));
    const d45 = pointToPolygonDistance([0, 45], band);
    const dN89 = pointToPolygonDistance([0, 89], band);
    const dEq = pointToPolygonDistance([0, 0], band);
    t.ok(
      d45 < -1254 && d45 > -1255,
      `band30_60(${label}) [0,45] inside band is ~-1254.57 km, got ${d45}`
    );
    t.ok(
      dN89 > 1734 && dN89 < 1735,
      `band30_60(${label}) [0,89] outside measures to 60N outer (~+1734.67 km), got ${dN89}`
    );
    t.ok(
      Math.abs(dEq - 3335.8524) < 0.01,
      `band30_60(${label}) [0,0] inside 30N hole is ~+3335.85 km, got ${dEq}`
    );
  }

  // 4. Equatorial continuity sweep (no 20,015 km tie-break cliff at lat = +-1e-11)
  const ccwLats = [1e-9, 1e-11, 0, -1e-11, -1e-10, -1e-9, -1];
  for (const lat of ccwLats) {
    const ccwRing = polygon([
      [
        [0, lat],
        [120, lat],
        [-120, lat],
        [0, lat],
      ],
    ]);
    const d = pointToPolygonDistance([0, 90], ccwRing);
    t.ok(
      d < -9900 && d > -10200,
      `CCW ring at lat=${lat} continuously contains [0,90] (no cliff), got ${d}`
    );
  }
  const cwLats = [1, 1e-9, 1e-11, 0, -1e-11, -1e-10, -1e-9];
  for (const lat of cwLats) {
    const cwRing = polygon([
      [
        [0, lat],
        [-120, lat],
        [120, lat],
        [0, lat],
      ],
    ]);
    const d = pointToPolygonDistance([0, 90], cwRing);
    t.ok(
      d > 9700 && d < 10200,
      `CW ring at lat=${lat} continuously excludes [0,90] (no cliff), got ${d}`
    );
  }

  // 5. Pole-touching edges/vertices and micro-scale CW/CCW polygons
  const overPolePoly = polygon([
    [
      [0, 45],
      [180, 45],
      [-90, 45],
      [0, 45],
    ],
  ]);
  t.ok(
    Math.abs(pointToPolygonDistance([0, 90], overPolePoly)) < 1e-9,
    "point at North Pole on over-pole edge is ~0 km"
  );
  t.ok(
    pointToPolygonDistance([-90, 60], overPolePoly) < -1000,
    "[-90, 60] inside overPolePoly is negative"
  );
  t.ok(
    pointToPolygonDistance([90, 60], overPolePoly) > 1000,
    "[90, 60] outside overPolePoly is positive"
  );

  const poleVertexPoly = polygon([
    [
      [0, 80],
      [10, 80],
      [10, 90],
      [0, 90],
      [0, 80],
    ],
  ]);
  t.ok(
    pointToPolygonDistance([5, 85], poleVertexPoly) < 0,
    "[5, 85] inside North-Pole-vertex polygon is negative"
  );
  t.ok(
    pointToPolygonDistance([5, 75], poleVertexPoly) > 0,
    "[5, 75] outside North-Pole-vertex polygon is positive"
  );

  const eps = 1e-10;
  const tinyCW = polygon([
    [
      [10, 45],
      [10, 45 + eps],
      [10 + eps, 45 + eps],
      [10 + eps, 45],
      [10, 45],
    ],
  ]);
  t.ok(
    pointToPolygonDistance([10 + eps * 0.5, 45 + eps * 0.5], tinyCW, {
      units: "meters",
    }) < 0,
    "micro-scale 1e-10 deg CW square center is negative"
  );
  t.ok(
    pointToPolygonDistance([10 - eps * 0.5, 45 + eps * 0.5], tinyCW, {
      units: "meters",
    }) > 0,
    "micro-scale 1e-10 deg CW square exterior is positive"
  );

  // 6. Planar fitsAntimeridianX exact dyadic match vs booleanPointInPolygon (56-2)
  const roundUpMaxX = -100 + 3 * 2 ** -46;
  const xOverflow = 260 + 2 ** -44;
  const polyMismatchMax: Feature<Polygon> = {
    type: "Feature",
    bbox: [175, -5, roundUpMaxX, 5],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [175, -5],
          [-170, -5],
          [-170, 5],
          [xOverflow, 5],
          [175, -5],
        ],
      ],
    },
  };
  const polyMismatchMaxRaw: Polygon = polyMismatchMax.geometry;
  for (const pt of [
    [0, 0],
    [180, 4],
  ] as [number, number][]) {
    const pip = booleanPointInPolygon(pt, polyMismatchMax);
    const got = pointToPolygonDistance(pt, polyMismatchMax, {
      method: "planar",
    });
    const expected = pointToPolygonDistance(pt, polyMismatchMaxRaw, {
      method: "planar",
    });
    t.ok(
      pip && got < 0 && Math.abs(got - expected) < 1e-9,
      `planar exact AM maxX+360 reject at ${JSON.stringify(pt)} matches raw planar & pip: got=${got}, exp=${expected}`
    );
  }

  const roundDownMinX = 100 - 3 * 2 ** -46;
  const xUnderflow = -260 - 2 ** -44;
  const polyMismatchMin: Feature<Polygon> = {
    type: "Feature",
    bbox: [roundDownMinX, -5, -175, 5],
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [-175, -5],
          [170, -5],
          [170, 5],
          [xUnderflow, 5],
          [-175, -5],
        ],
      ],
    },
  };
  const polyMismatchMinRaw: Polygon = polyMismatchMin.geometry;
  for (const pt of [
    [0, 0],
    [-180, 4],
  ] as [number, number][]) {
    const pip = booleanPointInPolygon(pt, polyMismatchMin);
    const got = pointToPolygonDistance(pt, polyMismatchMin, {
      method: "planar",
    });
    const expected = pointToPolygonDistance(pt, polyMismatchMinRaw, {
      method: "planar",
    });
    t.ok(
      pip && got < 0 && Math.abs(got - expected) < 1e-9,
      `planar exact AM minX-360 reject at ${JSON.stringify(pt)} matches raw planar & pip: got=${got}, exp=${expected}`
    );
  }

  t.end();
});

test("turf-point-to-polygon-distance -- single-pole opposite-enclosing and both-poles >2pi RFC 7946 rings (58-1, 58-2)", (t) => {
  // 58-1 Repro 1: edge [0,-80]->[180,-80] crosses South Pole, encloses North Pole (< 0.24 sr, CCW)
  const repro1Ring = [
    [0, -80],
    [180, -80],
    [-179, 70],
    [-60, 70],
    [60, 70],
    [179, 70],
    [178, -79],
    [0, -80],
  ];
  const repro1 = polygon([repro1Ring]);
  const r1N = pointToPolygonDistance([0, 90], repro1);
  const r1N85 = pointToPolygonDistance([0, 85], repro1);
  const r1Eq = pointToPolygonDistance([0, 0], repro1);
  t.ok(
    Math.abs(r1N + 1146.88) < 0.05,
    `58-1 Repro1 [0,90] inside is ~-1146.88 km, got ${r1N}`
  );
  t.ok(
    Math.abs(r1N85 + 590.9) < 0.05,
    `58-1 Repro1 [0,85] inside is ~-590.90 km, got ${r1N85}`
  );
  t.ok(
    Math.abs(r1Eq - 8860.68) < 0.05,
    `58-1 Repro1 [0,0] outside is ~+8860.68 km, got ${r1Eq}`
  );

  // North-Pole-crossing mirror enclosing South Pole (CCW)
  const repro1NorthMirror = polygon([
    [
      [0, 80],
      [180, 80],
      [178, 79],
      [179, -70],
      [60, -70],
      [-60, -70],
      [-179, -70],
      [0, 80],
    ],
  ]);
  t.ok(
    Math.abs(pointToPolygonDistance([0, -90], repro1NorthMirror) + 1146.88) <
      0.05,
    "58-1 Repro1 NorthMirror [0,-90] inside is ~-1146.88 km"
  );
  t.ok(
    Math.abs(pointToPolygonDistance([0, 0], repro1NorthMirror) - 8860.68) <
      0.05,
    "58-1 Repro1 NorthMirror [0,0] outside is ~+8860.68 km"
  );

  // 58-1 Repro 2: vertex at South Pole, encloses North Pole (< 0.24 sr, CCW)
  const repro2Ring = [
    [0, -90],
    [1, 70],
    [120, 70],
    [-120, 70],
    [-1, 70],
    [0, -90],
  ];
  const repro2 = polygon([repro2Ring]);
  const r2N = pointToPolygonDistance([0, 90], repro2);
  const r2Out = pointToPolygonDistance([180, 0], repro2);
  t.ok(
    Math.abs(r2N + 1146.88) < 0.05,
    `58-1 Repro2 [0,90] inside is ~-1146.88 km, got ${r2N}`
  );
  t.ok(
    Math.abs(r2Out - 8860.68) < 0.05,
    `58-1 Repro2 [180,0] outside is ~+8860.68 km, got ${r2Out}`
  );

  // Repro 2 with polar hole (both CW and CCW) and with South-Pole-touching CW hole
  const polarHole85CW = [
    [0, 85],
    [-90, 85],
    [180, 85],
    [90, 85],
    [0, 85],
  ];
  for (const [label, hole] of [
    ["CW", polarHole85CW],
    ["CCW", [...polarHole85CW].reverse()],
  ] as const) {
    const holedR2 = polygon([repro2Ring, hole]);
    t.ok(
      pointToPolygonDistance([0, 90], holedR2) > 390,
      `Repro2+85N(${label}) [0,90] inside hole is positive`
    );
    t.ok(
      pointToPolygonDistance([0, 80], holedR2) < -550,
      `Repro2+85N(${label}) [0,80] solid annulus is negative`
    );
  }
  const repro2TouchSHoleCW = [
    [0, -90],
    [-0.5, 80],
    [-120, 80],
    [120, 80],
    [0.5, 80],
    [0, -90],
  ];
  for (const [label, hole] of [
    ["CW", repro2TouchSHoleCW],
    ["CCW", [...repro2TouchSHoleCW].reverse()],
  ] as const) {
    const repro2WithSTouchHole = polygon([repro2Ring, hole]);
    t.ok(
      Math.abs(pointToPolygonDistance([0, 90], repro2WithSTouchHole) - 560.24) <
        0.05,
      `Repro2+S-touch(${label}) hole [0,90] inside hole is ~+560.24 km`
    );
    t.ok(
      Math.abs(
        pointToPolygonDistance([120, 75], repro2WithSTouchHole) + 290.78
      ) < 0.05,
      `Repro2+S-touch(${label}) hole [120,75] solid annulus is ~-290.78 km`
    );
  }
  // Continuity across south vertex -89.9999 -> -90.0 on CCW opposite-enclosing hole
  const repro2TouchSHoleNearCCW = [
    [0, -89.9999],
    [-0.5, 80],
    [-120, 80],
    [120, 80],
    [0.5, 80],
    [0, -89.9999],
  ].reverse();
  t.ok(
    Math.abs(
      pointToPolygonDistance(
        [0, 90],
        polygon([repro2Ring, repro2TouchSHoleNearCCW])
      ) -
        pointToPolygonDistance(
          [0, 90],
          polygon([repro2Ring, [...repro2TouchSHoleCW].reverse()])
        )
    ) < 0.1,
    "Repro2+S-touch(CCW) is continuous across south vertex -89.9999 -> -90.0"
  );

  // North mirror: Repro 2 touching North Pole enclosing South Pole + N-touching CW & CCW holes
  const repro2NorthMirrorRing = [
    [0, 90],
    [-1, -70],
    [-120, -70],
    [120, -70],
    [1, -70],
    [0, 90],
  ];
  const repro2TouchNHoleCW = [
    [0, 90],
    [0.5, -80],
    [120, -80],
    [-120, -80],
    [-0.5, -80],
    [0, 90],
  ];
  for (const [label, hole] of [
    ["CW", repro2TouchNHoleCW],
    ["CCW", [...repro2TouchNHoleCW].reverse()],
  ] as const) {
    const repro2NWithNTouchHole = polygon([repro2NorthMirrorRing, hole]);
    t.ok(
      Math.abs(
        pointToPolygonDistance([0, -90], repro2NWithNTouchHole) - 560.24
      ) < 0.05,
      `Repro2N+N-touch(${label}) hole [0,-90] inside hole is ~+560.24 km`
    );
    t.ok(
      Math.abs(
        pointToPolygonDistance([120, -75], repro2NWithNTouchHole) + 290.78
      ) < 0.05,
      `Repro2N+N-touch(${label}) hole [120,-75] solid annulus is ~-290.78 km`
    );
  }
  const repro2TouchNHoleNearCCW = [
    [0, 89.9999],
    [0.5, -80],
    [120, -80],
    [-120, -80],
    [-0.5, -80],
    [0, 89.9999],
  ].reverse();
  t.ok(
    Math.abs(
      pointToPolygonDistance(
        [0, -90],
        polygon([repro2NorthMirrorRing, repro2TouchNHoleNearCCW])
      ) -
        pointToPolygonDistance(
          [0, -90],
          polygon([repro2NorthMirrorRing, [...repro2TouchNHoleCW].reverse()])
        )
    ) < 0.1,
    "Repro2N+N-touch(CCW) is continuous across north vertex 89.9999 -> 90.0"
  );

  // Repro 1 + South-Pole-touching opposite-enclosing hole (CW & CCW)
  const repro1TouchSHoleCW = [
    [0, -90],
    [179.4, 80],
    [60, 80],
    [-60, 80],
    [179.8, 80],
    [0, -90],
  ];
  for (const [label, hole] of [
    ["CW", repro1TouchSHoleCW],
    ["CCW", [...repro1TouchSHoleCW].reverse()],
  ] as const) {
    const repro1WithSTouchHole = polygon([repro1Ring, hole]);
    t.ok(
      Math.abs(pointToPolygonDistance([0, 90], repro1WithSTouchHole) - 558.56) <
        0.05 &&
        Math.abs(
          pointToPolygonDistance([60, 75], repro1WithSTouchHole) + 290.78
        ) < 0.05,
      `Repro1+S-touch(${label}) hole [0,90] is ~+558.56 km and [60,75] solid is ~-290.78 km`
    );
  }

  // 58-2: Full-latitude global mask [-170..170] x [-90..90] (3.78*pi > 2*pi, CCW)
  const globalMask90Ring = [
    [-170, -90],
    [-60, -90],
    [60, -90],
    [170, -90],
    [170, 0],
    [170, 90],
    [60, 90],
    [-60, 90],
    [-170, 90],
    [-170, 0],
    [-170, -90],
  ];
  const globalMask90 = polygon([globalMask90Ring]);
  const gmIn = pointToPolygonDistance([0, 0], globalMask90);
  const gmGap = pointToPolygonDistance([180, 0], globalMask90);
  t.ok(
    Math.abs(gmIn + 10007.56) < 0.05,
    `58-2 globalMask90 [0,0] inside is ~-10007.56 km, got ${gmIn}`
  );
  t.ok(
    Math.abs(gmGap - 1111.95) < 0.05,
    `58-2 globalMask90 [180,0] outside Pacific gap is ~+1111.95 km, got ${gmGap}`
  );
  t.ok(
    pointToPolygonDistance([0, 89.9999], globalMask90) < 0 &&
      pointToPolygonDistance([180, 89.9999], globalMask90) > 0,
    "58-2 globalMask90 preserves sign right up to North Pole"
  );

  // Global mask [-170..170]x[-90..90] with regular hole (CW & CCW) and CW meridian lune holes (60 & 240 deg)
  const sqHoleCW = [
    [-10, -10],
    [-10, 10],
    [10, 10],
    [10, -10],
    [-10, -10],
  ];
  for (const [label, hole] of [
    ["CW", sqHoleCW],
    ["CCW", [...sqHoleCW].reverse()],
  ] as const) {
    const holedGm = polygon([globalMask90Ring, hole]);
    t.ok(
      Math.abs(pointToPolygonDistance([0, 0], holedGm) - 1111.95) < 0.05,
      `globalMask90+sqHole(${label}) [0,0] inside hole is ~+1111.95 km`
    );
    t.ok(
      Math.abs(pointToPolygonDistance([30, 0], holedGm) + 2223.9) < 0.05,
      `globalMask90+sqHole(${label}) [30,0] solid interior is ~-2223.90 km`
    );
    t.ok(
      Math.abs(pointToPolygonDistance([180, 0], holedGm) - 1111.95) < 0.05,
      `globalMask90+sqHole(${label}) [180,0] outside Pacific gap is ~+1111.95 km`
    );
  }
  const gmLune60Hole = polygon([
    globalMask90Ring,
    [
      [0, -90],
      [-30, 0],
      [0, 90],
      [30, 0],
      [0, -90],
    ],
  ]);
  t.ok(
    Math.abs(pointToPolygonDistance([0, 0], gmLune60Hole) - 3335.85) < 0.05,
    "globalMask90+60deg CW lune hole [0,0] is ~+3335.85 km"
  );
  t.ok(
    Math.abs(pointToPolygonDistance([100, 0], gmLune60Hole) + 7783.66) < 0.05,
    "globalMask90+60deg CW lune hole [100,0] solid is ~-7783.66 km"
  );
  const gmLune240Hole = polygon([
    globalMask90Ring,
    [
      [0, -90],
      [-120, 0],
      [0, 90],
      [120, 0],
      [0, -90],
    ],
  ]);
  t.ok(
    Math.abs(pointToPolygonDistance([0, 0], gmLune240Hole) - 10007.56) < 0.05,
    "globalMask90+240deg CW lune hole [0,0] is ~+10007.56 km"
  );
  t.ok(
    Math.abs(pointToPolygonDistance([145, 0], gmLune240Hole) + 2779.88) < 0.05,
    "globalMask90+240deg CW lune hole [145,0] solid is ~-2779.88 km"
  );

  // 58-2: 240-deg CCW meridian lune (8*pi/3 > 2*pi), plus 60-deg & 180-deg CCW lunes and antipode probes
  const lune240 = polygon([
    [
      [0, -90],
      [-120, 0],
      [0, 90],
      [0, 0],
      [0, -90],
    ],
  ]);
  t.ok(
    Math.abs(pointToPolygonDistance([120, 0], lune240) + 10007.56) < 0.05,
    "58-2 240deg CCW lune [120,0] inside is ~-10007.56 km"
  );
  t.ok(
    Math.abs(pointToPolygonDistance([-60, 0], lune240) - 6671.7) < 0.05,
    "58-2 240deg CCW lune [-60,0] outside is ~+6671.70 km"
  );
  t.ok(
    pointToPolygonDistance([180, 0], lune240) < -6600 &&
      pointToPolygonDistance([60, 0], lune240) < -6600 &&
      pointToPolygonDistance([180, 45], lune240) < -4100,
    "58-2 240deg CCW lune antipode-of-vertex/edge probes stay strictly negative"
  );
  const lune60 = polygon([
    [
      [0, -90],
      [60, 0],
      [0, 90],
      [0, 0],
      [0, -90],
    ],
  ]);
  t.ok(
    Math.abs(pointToPolygonDistance([30, 0], lune60) + 3335.85) < 0.05 &&
      Math.abs(pointToPolygonDistance([180, 0], lune60) - 10007.56) < 0.05,
    "60deg CCW lune preserves exact inside/outside distances"
  );

  // World mask touching 1 pole [-170..170] x [-90..80] (CCW) with CW & CCW >2pi South-Pole-touching holes
  const worldTouchSRing = [
    [-170, -90],
    [-60, -90],
    [60, -90],
    [170, -90],
    [170, 80],
    [60, 80],
    [-60, 80],
    [-170, 80],
    [-170, -90],
  ];
  const worldTouchS = polygon([worldTouchSRing]);
  t.ok(
    pointToPolygonDistance([0, 0], worldTouchS) < -9000 &&
      pointToPolygonDistance([180, 0], worldTouchS) > 1100 &&
      pointToPolygonDistance([0, 90], worldTouchS) > 550,
    "worldMask touching South Pole [-170..170]x[-90..80] classifies interior/gap/NorthPole cleanly"
  );
  const worldTouchSHoleCW = [
    [0, -90],
    [-150, 0],
    [-150, 60],
    [-50, 60],
    [50, 60],
    [150, 60],
    [150, 0],
    [0, -90],
  ];
  for (const [label, hole] of [
    ["CW", worldTouchSHoleCW],
    ["CCW", [...worldTouchSHoleCW].reverse()],
  ] as const) {
    const holedS = polygon([worldTouchSRing, hole]);
    t.ok(
      pointToPolygonDistance([0, 0], holedS) > 7700 &&
        pointToPolygonDistance([160, 0], holedS) < -1100 &&
        pointToPolygonDistance([0, 75], holedS) < -590,
      `worldMaskTouchS + big S-touch hole (${label}) anchors North Pole as exterior`
    );
  }

  // Global mask [-170..170]x[-90..90] + 1-pole-touching >2*pi holes (CW & CCW, S-touch & N-touch) + continuity
  for (const [label, hole] of [
    ["CW", worldTouchSHoleCW],
    ["CCW", [...worldTouchSHoleCW].reverse()],
  ] as const) {
    const gmWithSHole = polygon([globalMask90Ring, hole]);
    t.ok(
      Math.abs(pointToPolygonDistance([0, 0], gmWithSHole) - 7743.56) < 0.05,
      `globalMask90+worldTouchSHole(${label}) [0,0] inside hole is ~+7743.56 km`
    );
    t.ok(
      Math.abs(pointToPolygonDistance([160, 0], gmWithSHole) + 1111.95) < 0.05,
      `globalMask90+worldTouchSHole(${label}) [160,0] solid is ~-1111.95 km`
    );
    t.ok(
      Math.abs(pointToPolygonDistance([0, 75], gmWithSHole) + 596.07) < 0.05,
      `globalMask90+worldTouchSHole(${label}) [0,75] solid is ~-596.07 km`
    );
  }
  const globalMask899999Ring = [
    [-170, -90],
    [-60, -90],
    [60, -90],
    [170, -90],
    [170, 0],
    [170, 89.9999],
    [60, 89.9999],
    [-60, 89.9999],
    [-170, 89.9999],
    [-170, 0],
    [-170, -90],
  ];
  t.ok(
    Math.abs(
      pointToPolygonDistance(
        [0, 0],
        polygon([globalMask899999Ring, [...worldTouchSHoleCW].reverse()])
      ) -
        pointToPolygonDistance(
          [0, 0],
          polygon([globalMask90Ring, [...worldTouchSHoleCW].reverse()])
        )
    ) < 0.1,
    "globalMask90+worldTouchSHole(CCW) is continuous across north edge 89.9999 -> 90.0"
  );

  const worldTouchNHoleCW = [
    [0, 90],
    [150, 0],
    [150, -60],
    [50, -60],
    [-50, -60],
    [-150, -60],
    [-150, 0],
    [0, 90],
  ];
  for (const [label, hole] of [
    ["CW", worldTouchNHoleCW],
    ["CCW", [...worldTouchNHoleCW].reverse()],
  ] as const) {
    const gmWithNHole = polygon([globalMask90Ring, hole]);
    t.ok(
      Math.abs(pointToPolygonDistance([0, 0], gmWithNHole) - 7743.56) < 0.05,
      `globalMask90+worldTouchNHole(${label}) [0,0] inside hole is ~+7743.56 km`
    );
    t.ok(
      Math.abs(pointToPolygonDistance([160, 0], gmWithNHole) + 1111.95) < 0.05,
      `globalMask90+worldTouchNHole(${label}) [160,0] solid is ~-1111.95 km`
    );
    t.ok(
      Math.abs(pointToPolygonDistance([0, -75], gmWithNHole) + 596.07) < 0.05,
      `globalMask90+worldTouchNHole(${label}) [0,-75] solid is ~-596.07 km`
    );
  }
  const globalMaskMinus899999Ring = [
    [-170, -89.9999],
    [-60, -89.9999],
    [60, -89.9999],
    [170, -89.9999],
    [170, 0],
    [170, 90],
    [60, 90],
    [-60, 90],
    [-170, 90],
    [-170, 0],
    [-170, -89.9999],
  ];
  t.ok(
    Math.abs(
      pointToPolygonDistance(
        [0, 0],
        polygon([globalMaskMinus899999Ring, [...worldTouchNHoleCW].reverse()])
      ) -
        pointToPolygonDistance(
          [0, 0],
          polygon([globalMask90Ring, [...worldTouchNHoleCW].reverse()])
        )
    ) < 0.1,
    "globalMask90+worldTouchNHole(CCW) is continuous across south edge -89.9999 -> -90.0"
  );

  // CW/CCW invariance preserved for < 2*pi 1-pole-touching rings (Antarctica & overPolePoly)
  const antarcticaCCW = [
    [0, -90],
    [-60, -75],
    [-120, -75],
    [180, -75],
    [120, -75],
    [60, -75],
    [0, -90],
  ];
  for (const [label, ring] of [
    ["CCW", antarcticaCCW],
    ["CW", [...antarcticaCCW].reverse()],
  ] as const) {
    const ant = polygon([ring]);
    t.ok(
      pointToPolygonDistance([180, -85], ant) < -550 &&
        pointToPolygonDistance([0, 0], ant) > 9000 &&
        pointToPolygonDistance([0, 90], ant) > 18000,
      `Antarctica (${label}) keeps <2pi CW/CCW invariance`
    );
  }
  const overPoleCW = polygon([
    [
      [0, 45],
      [-90, 45],
      [180, 45],
      [0, 45],
    ],
  ]);
  t.ok(
    pointToPolygonDistance([-90, 60], overPoleCW) < -1000 &&
      pointToPolygonDistance([90, 60], overPoleCW) > 1000,
    "overPolePoly CW keeps <2pi CW/CCW invariance"
  );

  t.end();
});
