import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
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
