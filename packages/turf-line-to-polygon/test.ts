import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import {
  feature,
  featureCollection,
  geometryCollection,
  lineString,
  multiLineString,
  point,
} from "@turf/helpers";
import type {
  Feature,
  LineString,
  MultiLineString,
  Polygon,
  Position,
} from "geojson";
import { clone } from "@turf/clone";
import { lineToPolygon } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

let fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename),
  };
});
// fixtures = fixtures.filter(fixture => fixture.name === 'multi-linestrings-with-holes');

test("turf-linestring-to-polygon", (t) => {
  for (const { name, filename, geojson } of fixtures) {
    const originalInput = clone(geojson);
    let { autoComplete, properties, orderCoords } = geojson.properties || {};
    properties = properties || { stroke: "#F0F", "stroke-width": 6 };
    const results = lineToPolygon(geojson, {
      properties: properties,
      autoComplete: autoComplete,
      orderCoords: orderCoords,
    });

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEqual(loadJsonFileSync(directories.out + filename), results, name);
    t.deepEqual(originalInput, geojson);
  }
  // Handle Errors
  t.throws(() => lineToPolygon(point([10, 5])), "throws - invalid geometry");
  t.throws(() => lineToPolygon(lineString([])), "throws - empty coordinates");
  t.assert(
    lineToPolygon(
      lineString([
        [10, 5],
        [20, 10],
        [30, 20],
      ]),
      { autocomplete: false }
    ),
    "is valid - autoComplete=false"
  );
  t.end();
});

function assertCleanError(
  t: test.Test,
  fn: () => unknown,
  message: string
): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  t.ok(caught instanceof Error, `${message} (throws Error)`);
  t.notOk(caught instanceof TypeError, `${message} (not TypeError)`);
}

test("turf-line-to-polygon -- antimeridian and polar ring ordering", (t) => {
  // Antimeridian outer [175..-175] x [0..10] + narrow hole [179..-179] x [0.1..9.9]
  const amOuter = [
    [175, 0],
    [-175, 0],
    [-175, 10],
    [175, 10],
    [175, 0],
  ];
  const amHole = [
    [179, 0.1],
    [179, 9.9],
    [-179, 9.9],
    [-179, 0.1],
    [179, 0.1],
  ];
  const am1 = lineToPolygon(multiLineString([amOuter, amHole]));
  t.deepEqual(
    am1.geometry.coordinates[0],
    amOuter,
    "AM [outer, hole] keeps outer at index 0"
  );
  t.deepEqual(
    am1.geometry.coordinates[1],
    amHole,
    "AM [outer, hole] keeps hole at index 1"
  );

  const am2 = lineToPolygon(multiLineString([amHole, amOuter]));
  t.deepEqual(
    am2.geometry.coordinates[0],
    amOuter,
    "AM [hole, outer] moves outer to index 0"
  );
  t.deepEqual(
    am2.geometry.coordinates[1],
    amHole,
    "AM [hole, outer] keeps hole at index 1"
  );

  // Wide antimeridian outer + narrow antimeridian hole + east/west holes
  const wideOuter = [
    [100, 0],
    [-100, 0],
    [-100, 10],
    [100, 10],
    [100, 0],
  ];
  const narrowHole = [
    [179, 2],
    [179, 8],
    [-179, 8],
    [-179, 2],
    [179, 2],
  ];
  const eastHole = [
    [120, 2],
    [130, 2],
    [130, 8],
    [120, 8],
    [120, 2],
  ];
  const westHole = [
    [-130, 2],
    [-120, 2],
    [-120, 8],
    [-130, 8],
    [-130, 2],
  ];
  const amMulti = lineToPolygon(
    multiLineString([narrowHole, eastHole, wideOuter, westHole])
  );
  t.deepEqual(
    amMulti.geometry.coordinates[0],
    wideOuter,
    "AM multi-hole puts wide outer at index 0"
  );

  // Rotated start vertex + seam-alias vertices (180 / -180)
  const rotOuter = [
    [-175, 10],
    [175, 10],
    [175, 0],
    [-175, 0],
    [-175, 10],
  ];
  const seamHole = [
    [179, 0.1],
    [180, 0.1],
    [-180, 0.1],
    [-179, 0.1],
    [-179, 9.9],
    [-180, 9.9],
    [180, 9.9],
    [179, 9.9],
    [179, 0.1],
  ];
  const amSeam = lineToPolygon(multiLineString([seamHole, rotOuter]));
  t.deepEqual(
    amSeam.geometry.coordinates[0],
    rotOuter,
    "AM rotated outer + seam-alias hole keeps outer at index 0"
  );

  // Mixed extended longitude [175..185] outer + wrapped [179..-179] hole
  const extOuter = [
    [175, 0],
    [185, 0],
    [185, 10],
    [175, 10],
    [175, 0],
  ];
  const amMixed = lineToPolygon(multiLineString([amHole, extOuter]));
  t.deepEqual(
    amMixed.geometry.coordinates[0],
    extOuter,
    "AM mixed extended outer + wrapped hole keeps outer at index 0"
  );

  // Concentric North polar cap outer (lat=75, naive bbox area = 0) + wavy polar hole (lat=84..86)
  const northOuter = [
    [0, 75],
    [90, 75],
    [180, 75],
    [-90, 75],
    [0, 75],
  ];
  const northPolarHole = [
    [0, 84],
    [90, 86],
    [180, 84],
    [-90, 86],
    [0, 84],
  ];
  t.deepEqual(
    lineToPolygon(multiLineString([northOuter, northPolarHole])).geometry
      .coordinates[0],
    northOuter,
    "North polar [outer, hole] keeps outer at index 0"
  );
  t.deepEqual(
    lineToPolygon(multiLineString([northPolarHole, northOuter])).geometry
      .coordinates[0],
    northOuter,
    "North polar [hole, outer] moves outer to index 0"
  );

  // Concentric South polar cap outer (lat=-75) + wavy polar hole (lat=-84..-86)
  const southOuter = [
    [0, -75],
    [-90, -75],
    [180, -75],
    [90, -75],
    [0, -75],
  ];
  const southPolarHole = [
    [0, -84],
    [-90, -86],
    [180, -84],
    [90, -86],
    [0, -84],
  ];
  t.deepEqual(
    lineToPolygon(multiLineString([southPolarHole, southOuter])).geometry
      .coordinates[0],
    southOuter,
    "South polar [hole, outer] moves outer to index 0"
  );

  // North polar cap outer + non-polar hole + antimeridian non-polar hole
  const nonPolarHole = [
    [10, 80],
    [20, 80],
    [20, 85],
    [10, 85],
    [10, 80],
  ];
  const amNonPolarHole = [
    [175, 80],
    [-175, 80],
    [-175, 85],
    [175, 85],
    [175, 80],
  ];
  t.deepEqual(
    lineToPolygon(multiLineString([nonPolarHole, amNonPolarHole, northOuter]))
      .geometry.coordinates[0],
    northOuter,
    "North polar outer beats non-polar and antimeridian non-polar holes"
  );

  // Non-geo planar (UTM) coordinates stay in planar regime
  const utmOuter = [
    [500000, 4000000],
    [501000, 4000000],
    [501000, 4001000],
    [500000, 4001000],
    [500000, 4000000],
  ];
  const utmHole = [
    [500200, 4000200],
    [500800, 4000200],
    [500800, 4000800],
    [500200, 4000800],
    [500200, 4000200],
  ];
  t.deepEqual(
    lineToPolygon(multiLineString([utmHole, utmOuter])).geometry.coordinates[0],
    utmOuter,
    "Planar UTM coordinates order outer ring first"
  );

  // orderCoords: false preserves ring order verbatim
  t.deepEqual(
    lineToPolygon(multiLineString([amHole, amOuter]), { orderCoords: false })
      .geometry.coordinates[0],
    amHole,
    "orderCoords=false preserves input ring order"
  );

  t.end();
});

test("turf-line-to-polygon -- 3D and mixed-dimension autoComplete and non-aliasing", (t) => {
  const res3d = lineToPolygon(
    lineString([
      [0, 0, 10],
      [10, 0, 15],
      [10, 10, 20],
      [0, 0, 12],
    ])
  ) as Feature<Polygon>;
  const ring3d = res3d.geometry.coordinates[0];
  t.equal(ring3d.length, 5, "3D differing-z ring closed with 5 positions");
  t.deepEqual(ring3d[4], [0, 0, 10], "3D closing position matches first");
  t.notEqual(ring3d[0], ring3d[4], "3D first and last positions not aliased");

  const resMixed1 = lineToPolygon(
    lineString([
      [0, 0, 10],
      [10, 0, 15],
      [10, 10, 20],
      [0, 0],
    ])
  ) as Feature<Polygon>;
  t.equal(resMixed1.geometry.coordinates[0].length, 5, "mixed 3D/2D closed");
  t.deepEqual(resMixed1.geometry.coordinates[0][4], [0, 0, 10]);

  const resMixed2 = lineToPolygon(
    lineString([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 0, 10],
    ])
  ) as Feature<Polygon>;
  t.equal(resMixed2.geometry.coordinates[0].length, 5, "mixed 2D/3D closed");
  t.deepEqual(resMixed2.geometry.coordinates[0][4], [0, 0]);

  const res4d = lineToPolygon(
    lineString([
      [0, 0, 10, 1],
      [10, 0, 15, 2],
      [10, 10, 20, 3],
      [0, 0, 10, 4],
    ])
  ) as Feature<Polygon>;
  t.equal(res4d.geometry.coordinates[0].length, 5, "4D differing-m closed");
  t.deepEqual(res4d.geometry.coordinates[0][4], [0, 0, 10, 1]);

  // Open 2D line does not alias ring[0] === ring[last]
  const res2d = lineToPolygon(
    lineString([
      [0, 0],
      [10, 0],
      [10, 10],
    ])
  ) as Feature<Polygon>;
  const ring2d = res2d.geometry.coordinates[0];
  t.notEqual(
    ring2d[0],
    ring2d[ring2d.length - 1],
    "2D autoComplete (mutate:false) does not alias first and last"
  );

  const openMut = lineString([
    [0, 0],
    [10, 0],
    [10, 10],
  ]);
  const resMut = lineToPolygon(openMut, { mutate: true }) as Feature<Polygon>;
  const ringMut = resMut.geometry.coordinates[0];
  t.notEqual(
    ringMut[0],
    ringMut[ringMut.length - 1],
    "2D autoComplete (mutate:true) does not alias first and last"
  );

  // autoComplete: false rejects unclosed or differing-z rings
  assertCleanError(
    t,
    () =>
      lineToPolygon(
        lineString([
          [0, 0],
          [10, 0],
          [10, 10],
        ]),
        { autoComplete: false }
      ),
    "autoComplete=false rejects 3-point open line"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon(
        lineString([
          [0, 0, 10],
          [10, 0, 15],
          [10, 10, 20],
          [0, 0, 12],
        ]),
        { autoComplete: false }
      ),
    "autoComplete=false rejects 3D z-mismatched ring"
  );

  t.end();
});

test("turf-line-to-polygon -- input, options, and coordinate validation", (t) => {
  const validSquare = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const validLine = lineString(validSquare);

  // Invalid options
  assertCleanError(
    t,
    () => lineToPolygon(validLine, null as unknown as Record<string, never>),
    "options=null"
  );
  assertCleanError(
    t,
    () => lineToPolygon(validLine, "bad" as unknown as Record<string, never>),
    "options=string"
  );
  assertCleanError(
    t,
    () => lineToPolygon(validLine, [] as unknown as Record<string, never>),
    "options=array"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon(validLine, {
        autoComplete: "yes" as unknown as boolean,
      }),
    "options.autoComplete non-boolean"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon(validLine, {
        orderCoords: 1 as unknown as boolean,
      }),
    "options.orderCoords non-boolean"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon(validLine, {
        mutate: null as unknown as boolean,
      }),
    "options.mutate non-boolean"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon(validLine, {
        properties: [] as unknown as Record<string, unknown>,
      }),
    "options.properties array"
  );

  // Invalid lines / geometries
  assertCleanError(
    t,
    () => lineToPolygon(null as unknown as Feature<LineString>),
    "lines=null"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon(null as unknown as Feature<LineString>, { mutate: true }),
    "lines=null with mutate:true"
  );
  assertCleanError(
    t,
    () => lineToPolygon(feature(null) as unknown as Feature<LineString>),
    "Feature(null)"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon(
        featureCollection([
          validLine,
          feature(null) as unknown as Feature<LineString>,
        ])
      ),
    "FeatureCollection containing Feature(null)"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon({
        type: "FeatureCollection",
        features: null,
      } as unknown as ReturnType<typeof featureCollection>),
    "FeatureCollection with non-array features"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon(
        geometryCollection([
          validLine.geometry,
        ]) as unknown as Feature<LineString>
      ),
    "GeometryCollection"
  );
  assertCleanError(
    t,
    () => lineToPolygon(multiLineString([[], validSquare])),
    "MultiLineString with empty sub-line (orderCoords:true)"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon(multiLineString([[], validSquare]), {
        orderCoords: false,
        autoComplete: false,
      }),
    "MultiLineString with empty sub-line (orderCoords:false)"
  );

  // Atomic mutate:true does not partially mutate on later failure
  const mlsAtom = multiLineString([
    [
      [0, 0],
      [10, 0],
      [10, 10],
    ],
    [],
  ]);
  const mlsBefore = JSON.stringify(mlsAtom);
  assertCleanError(
    t,
    () => lineToPolygon(mlsAtom, { mutate: true }),
    "mutate:true rejects invalid later sub-line"
  );
  t.equal(
    JSON.stringify(mlsAtom),
    mlsBefore,
    "mutate:true leaves earlier sub-line untouched on validation failure"
  );

  // Non-finite and malformed coordinates
  assertCleanError(
    t,
    () =>
      lineToPolygon(
        lineString([
          [0, 0],
          [NaN, 0],
          [10, 10],
          [0, 0],
        ])
      ),
    "NaN coordinate"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon(
        lineString([
          [0, 0, 1],
          [10, 0, NaN],
          [10, 10, 1],
          [0, 0, 1],
        ])
      ),
    "NaN z coordinate"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon(
        lineString([
          [0, 0],
          [Infinity, 0],
          [10, 10],
          [0, 0],
        ])
      ),
    "Infinity coordinate"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon(
        multiLineString([
          validSquare,
          [
            [2, 2],
            [-Infinity, 2],
            [8, 8],
            [2, 2],
          ],
        ])
      ),
    "-Infinity in MultiLineString"
  );
  const sparsePos: number[] = [];
  sparsePos[0] = 0;
  sparsePos[2] = 10;
  assertCleanError(
    t,
    () =>
      lineToPolygon({
        type: "LineString",
        coordinates: [[0, 0], sparsePos, [10, 10], [0, 0]],
      }),
    "sparse position array"
  );
  assertCleanError(
    t,
    () =>
      lineToPolygon({
        type: "LineString",
        coordinates: [[0, 0], [5], [10, 10], [0, 0]],
      }),
    "short position (<2 numbers)"
  );

  // Empty FeatureCollection stays valid
  const emptyFc = lineToPolygon(
    featureCollection<LineString | MultiLineString>([])
  );
  t.equal(emptyFc.geometry.type, "MultiPolygon", "empty FC -> MultiPolygon");
  t.deepEqual(
    emptyFc.geometry.coordinates,
    [],
    "empty FC -> empty coordinates"
  );

  // Frozen input & options work with mutate:false
  const frozenLine = Object.freeze({
    type: "Feature" as const,
    properties: Object.freeze({ tag: "frozen" }),
    geometry: Object.freeze({
      type: "LineString" as const,
      coordinates: Object.freeze(validSquare.map((p) => Object.freeze([...p]))),
    }),
  });
  const frozenOpts = Object.freeze({});
  const frozenRes = lineToPolygon(
    frozenLine as unknown as Feature<LineString>,
    frozenOpts
  );
  t.deepEqual(frozenRes.properties, { tag: "frozen" }, "frozen input works");

  t.end();
});

test("turf-line-to-polygon -- properties cloning and null handling", (t) => {
  const sq = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];

  // options.properties is cloned (not aliased)
  const optsProps = { a: 1, nested: { k: "v" }, items: [{ x: 1 }] };
  const rLine = lineToPolygon(lineString(sq), { properties: optsProps });
  t.notEqual(rLine.properties, optsProps, "LineString properties not aliased");
  t.notEqual(
    rLine.properties?.nested,
    optsProps.nested,
    "LineString nested property object not aliased"
  );
  t.deepEqual(rLine.properties, optsProps);

  const rFc = lineToPolygon(featureCollection([lineString(sq)]), {
    properties: optsProps,
  });
  t.notEqual(rFc.properties, optsProps, "FC properties not aliased");
  t.notEqual(
    rFc.properties?.nested,
    optsProps.nested,
    "FC nested property object not aliased"
  );
  t.deepEqual(rFc.properties, optsProps);

  // { properties: null } clears input feature properties instead of inheriting them
  const lineWithProps = lineString(sq, { secret: 123 });
  const rNull = lineToPolygon(lineWithProps, { properties: null });
  t.deepEqual(
    rNull.properties,
    {},
    "{ properties: null } returns {} without falling back to feature.properties"
  );

  // Omitted options.properties clones input feature properties (both mutate false & true)
  const lineNested = lineString(sq, { meta: { id: 7 } });
  const rInheritFalse = lineToPolygon(lineNested);
  t.notEqual(
    rInheritFalse.properties,
    lineNested.properties,
    "inherited properties cloned when mutate:false"
  );
  t.deepEqual(rInheritFalse.properties, { meta: { id: 7 } });

  const rInheritTrue = lineToPolygon(lineNested, { mutate: true });
  t.notEqual(
    rInheritTrue.properties,
    lineNested.properties,
    "inherited properties cloned when mutate:true"
  );
  t.deepEqual(rInheritTrue.properties, { meta: { id: 7 } });

  // Input Feature with properties: null returns {}
  const featNullProps: Feature<LineString> = {
    type: "Feature",
    properties: null,
    geometry: { type: "LineString", coordinates: sq },
  };
  t.deepEqual(
    lineToPolygon(featNullProps).properties,
    {},
    "Feature with properties:null returns {}"
  );

  t.end();
});

test("turf-line-to-polygon -- world-box, unwrapped [0, 360], and wide geographic ring ordering", (t) => {
  const france = [
    [-5, 42],
    [8, 42],
    [8, 51],
    [-5, 51],
    [-5, 42],
  ];
  const eqHole = [
    [-5, -10],
    [8, -10],
    [8, 10],
    [-5, 10],
    [-5, -10],
  ];
  const amHole = [
    [175, 0],
    [-175, 0],
    [-175, 10],
    [175, 10],
    [175, 0],
  ];
  const polarHole = [
    [0, 80],
    [90, 80],
    [180, 80],
    [-90, 80],
    [0, 80],
  ];

  // @turf/mask default world shell + France hole
  const maskWorld = [
    [180, 90],
    [-180, 90],
    [-180, -90],
    [180, -90],
    [180, 90],
  ];
  t.deepEqual(
    lineToPolygon(multiLineString([maskWorld, france])).geometry.coordinates[0],
    maskWorld,
    "@turf/mask world shell [world, hole] keeps world shell first"
  );
  t.deepEqual(
    lineToPolygon(multiLineString([france, maskWorld])).geometry.coordinates[0],
    maskWorld,
    "@turf/mask world shell [hole, world] moves world shell first"
  );

  // 4-vertex standard world box, Web Mercator world box, [0, 360] world box, and 5-vertex world boxes
  const world4 = [
    [-180, -90],
    [180, -90],
    [180, 90],
    [-180, 90],
    [-180, -90],
  ];
  const wm4 = [
    [-180, -85.051129],
    [180, -85.051129],
    [180, 85.051129],
    [-180, 85.051129],
    [-180, -85.051129],
  ];
  const world360 = [
    [0, -90],
    [360, -90],
    [360, 90],
    [0, 90],
    [0, -90],
  ];
  const world5 = [
    [-180, -90],
    [0, -90],
    [180, -90],
    [180, 90],
    [-180, 90],
    [-180, -90],
  ];
  const wm5 = [
    [-180, -85.051129],
    [0, -85.051129],
    [180, -85.051129],
    [180, 85.051129],
    [-180, 85.051129],
    [-180, -85.051129],
  ];

  for (const [label, shell] of [
    ["4-vtx world", world4],
    ["4-vtx Web Mercator", wm4],
    ["4-vtx [0, 360] world", world360],
    ["5-vtx world", world5],
    ["5-vtx Web Mercator", wm5],
  ] as const) {
    for (const [holeLabel, hole] of [
      ["normal hole", france],
      ["AM hole", amHole],
      ["polar hole", polarHole],
    ] as const) {
      t.deepEqual(
        lineToPolygon(multiLineString([shell, hole])).geometry.coordinates[0],
        shell,
        `${label} + ${holeLabel} [outer, hole] keeps outer first`
      );
      t.deepEqual(
        lineToPolygon(multiLineString([hole, shell])).geometry.coordinates[0],
        shell,
        `${label} + ${holeLabel} [hole, outer] moves outer first`
      );
    }
    t.deepEqual(
      lineToPolygon(multiLineString([polarHole, amHole, france, shell]))
        .geometry.coordinates[0],
      shell,
      `${label} + combined normal/AM/polar holes moves outer first`
    );
  }

  // 4-vertex full-longitude latitude band and 6-vertex northern full-longitude band
  const band4 = [
    [-180, -30],
    [180, -30],
    [180, 30],
    [-180, 30],
    [-180, -30],
  ];
  for (const hole of [eqHole, amHole]) {
    t.deepEqual(
      lineToPolygon(multiLineString([band4, hole])).geometry.coordinates[0],
      band4,
      "4-vtx full-lon band [outer, hole] keeps band first"
    );
    t.deepEqual(
      lineToPolygon(multiLineString([hole, band4])).geometry.coordinates[0],
      band4,
      "4-vtx full-lon band [hole, outer] moves band first"
    );
  }

  const world6North = [
    [-180, 10],
    [0, 10],
    [180, 10],
    [180, 85],
    [0, 85],
    [-180, 85],
    [-180, 10],
  ];
  const amHoleNorth = [
    [175, 20],
    [-175, 20],
    [-175, 30],
    [175, 30],
    [175, 20],
  ];
  t.deepEqual(
    lineToPolygon(multiLineString([polarHole, amHoleNorth, world6North]))
      .geometry.coordinates[0],
    world6North,
    "6-vtx northern [-180..180]x[10..85] box beats polar & AM holes"
  );

  // Unwrapped [0, 360] and [-360, 0] planar boxes
  const box350 = [
    [0, 0],
    [350, 0],
    [350, 80],
    [0, 80],
    [0, 0],
  ];
  const hole350 = [
    [50, 10],
    [200, 10],
    [200, 70],
    [50, 70],
    [50, 10],
  ];
  t.deepEqual(
    lineToPolygon(multiLineString([box350, hole350])).geometry.coordinates[0],
    box350,
    "Unwrapped [0, 360] box [outer, hole] keeps outer first"
  );
  t.deepEqual(
    lineToPolygon(multiLineString([hole350, box350])).geometry.coordinates[0],
    box350,
    "Unwrapped [0, 360] box [hole, outer] moves outer first"
  );

  const boxNeg350 = [
    [-350, 0],
    [0, 0],
    [0, 80],
    [-350, 80],
    [-350, 0],
  ];
  const holeNeg350 = [
    [-200, 10],
    [-50, 10],
    [-50, 70],
    [-200, 70],
    [-200, 10],
  ];
  t.deepEqual(
    lineToPolygon(multiLineString([holeNeg350, boxNeg350])).geometry
      .coordinates[0],
    boxNeg350,
    "Unwrapped [-360, 0] box [hole, outer] moves outer first"
  );

  // Wide geographic [-180, 180] (> 180 deg wide) boxes with non-AM holes vs AM hole
  const wideOuter = [
    [-170, -60],
    [170, -60],
    [170, 70],
    [-170, 70],
    [-170, -60],
  ];
  const wideHole = [
    [-50, -30],
    [50, -30],
    [50, 30],
    [-50, 30],
    [-50, -30],
  ];
  const narrowAtlanticHole = [
    [-10, -30],
    [5, -30],
    [5, 30],
    [-10, 30],
    [-10, -30],
  ];
  t.deepEqual(
    lineToPolygon(multiLineString([wideOuter, wideHole])).geometry
      .coordinates[0],
    wideOuter,
    "Wide [-170..170] box + non-AM hole [outer, hole] keeps outer first"
  );
  t.deepEqual(
    lineToPolygon(multiLineString([wideHole, wideOuter])).geometry
      .coordinates[0],
    wideOuter,
    "Wide [-170..170] box + non-AM hole [hole, outer] moves outer first"
  );
  t.deepEqual(
    lineToPolygon(multiLineString([narrowAtlanticHole, wideOuter])).geometry
      .coordinates[0],
    wideOuter,
    "Wide [-170..170] box + narrow Atlantic hole keeps outer first"
  );
  t.deepEqual(
    lineToPolygon(multiLineString([amHole, wideOuter])).geometry.coordinates[0],
    wideOuter,
    "Same [-170..170] ring + Pacific AM hole still places outer first"
  );

  // 5-vertex and 6-vertex wide geographic boxes
  const wide5v = [
    [-170, -60],
    [0, -60],
    [170, -60],
    [170, 70],
    [-170, 70],
    [-170, -60],
  ];
  const wide6VertMid = [
    [-170, -60],
    [170, -60],
    [170, 0],
    [170, 70],
    [-170, 70],
    [-170, 0],
    [-170, -60],
  ];
  const wide6FullWorld = [
    [-180, -85],
    [0, -85],
    [180, -85],
    [180, 85],
    [0, 85],
    [-180, 85],
    [-180, -85],
  ];
  t.deepEqual(
    lineToPolygon(multiLineString([wideHole, wide5v])).geometry.coordinates[0],
    wide5v,
    "5-vtx wide [-170..170] box + non-AM hole moves outer first"
  );
  t.deepEqual(
    lineToPolygon(multiLineString([wideHole, wide6VertMid])).geometry
      .coordinates[0],
    wide6VertMid,
    "6-vtx vert-mid wide [-170..170] box + non-AM hole moves outer first"
  );
  t.deepEqual(
    lineToPolygon(multiLineString([polarHole, amHole, wide6FullWorld])).geometry
      .coordinates[0],
    wide6FullWorld,
    "6-vtx [-180..180]x[-85..85] box + polar & AM holes moves outer first"
  );

  t.end();
});

test("turf-line-to-polygon -- slanted/jittered wide polygons, AM seam walls, and polar guards", (t) => {
  const assertOuterFirstBothOrders = (
    outer: Position[],
    hole: Position[],
    label: string
  ): void => {
    const fwd = lineToPolygon(multiLineString([outer, hole]));
    t.deepEqual(
      fwd.geometry.coordinates[0],
      outer,
      `${label} [outer, hole] keeps outer at index 0`
    );
    t.deepEqual(
      fwd.geometry.coordinates[1],
      hole,
      `${label} [outer, hole] keeps hole coordinates untouched at index 1`
    );

    const rev = lineToPolygon(multiLineString([hole, outer]));
    t.deepEqual(
      rev.geometry.coordinates[0],
      outer,
      `${label} [hole, outer] moves outer to index 0`
    );
    t.deepEqual(
      rev.geometry.coordinates[1],
      hole,
      `${label} [hole, outer] keeps hole coordinates untouched at index 1`
    );
  };

  const rotateRing = (ring: Position[], deg: number): Position[] => {
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    return ring.map(([x, y]) => [x * c - y * s, x * s + y * c]);
  };

  const france: Position[] = [
    [-5, 42],
    [8, 42],
    [8, 51],
    [-5, 51],
    [-5, 42],
  ];
  const rectHole50: Position[] = [
    [-50, -30],
    [50, -30],
    [50, 30],
    [-50, 30],
    [-50, -30],
  ];

  // 1. EPSG:3857->4326 1-ULP FP-jittered 5-vtx Web Mercator world mask + France
  assertOuterFirstBothOrders(
    [
      [-180, -85.051129],
      [0, -85.051129],
      [180, -85.051129],
      [179.99999999999997, 85.051129],
      [-180, 85.051129],
      [-180, -85.051129],
    ],
    france,
    "1-ULP jittered 5-vtx Web Mercator world mask + France"
  );

  // 2. Slanted 5-vtx custom mask + France
  assertOuterFirstBothOrders(
    [
      [-180, -85],
      [0, -85],
      [180, -85],
      [179.9, 85],
      [-179.9, 85],
      [-180, -85],
    ],
    france,
    "slanted 5-vtx custom mask + France"
  );

  // 3. 5-vtx wide geographic trapezoid + interior hole
  assertOuterFirstBothOrders(
    [
      [-170, -60],
      [0, -60],
      [170, -60],
      [165, 70],
      [-165, 70],
      [-170, -60],
    ],
    rectHole50,
    "5-vtx wide geographic trapezoid + interior hole"
  );

  // 4. 5-vtx unwrapped [0, 360] trapezoid + interior hole
  assertOuterFirstBothOrders(
    [
      [0, -80],
      [175, -80],
      [350, -80],
      [345, 80],
      [5, 80],
      [0, -80],
    ],
    [
      [50, -30],
      [200, -30],
      [200, 30],
      [50, 30],
      [50, -30],
    ],
    "5-vtx unwrapped [0, 360] trapezoid + interior hole"
  );

  // 5. Multi-vtx wide polygon with latitude-clipped south edge + irregular north + interior hole
  assertOuterFirstBothOrders(
    [
      [-170, -60],
      [170, -60],
      [160, 20],
      [120, 65],
      [60, 70],
      [0, 60],
      [-60, 68],
      [-120, 55],
      [-160, 10],
      [-170, -60],
    ],
    rectHole50,
    "multi-vtx clipped wide polygon + interior hole"
  );

  // 6. 3-vtx wide triangle + interior hole
  assertOuterFirstBothOrders(
    [
      [-170, 80],
      [170, 80],
      [0, -60],
      [-170, 80],
    ],
    [
      [-50, 0],
      [50, 0],
      [50, 50],
      [-50, 50],
      [-50, 0],
    ],
    "3-vtx wide triangle + interior hole"
  );

  // 7. 1-deg rotated 5-vtx wide box + rotated interior hole
  assertOuterFirstBothOrders(
    rotateRing(
      [
        [-170, -60],
        [0, -60],
        [170, -60],
        [170, 70],
        [-170, 70],
        [-170, -60],
      ],
      1
    ),
    rotateRing(rectHole50, 1),
    "1-deg rotated 5-vtx wide box + rotated interior hole"
  );

  // 8. Near-world masks (4-vtx & 5-vtx) + polar hole, & FP-jittered 4-vtx/5-vtx world box + polar hole
  const polarHole179: Position[] = [
    [0, 80],
    [90, 80],
    [179, 80],
    [-90, 80],
    [0, 80],
  ];
  const polarHole180: Position[] = [
    [0, 80],
    [90, 80],
    [180, 80],
    [-90, 80],
    [0, 80],
  ];
  assertOuterFirstBothOrders(
    [
      [-179.99, -85],
      [179.99, -85],
      [179.99, 85],
      [-179.99, 85],
      [-179.99, -85],
    ],
    polarHole179,
    "4-vtx near-world mask [-179.99..179.99] + polar hole"
  );
  assertOuterFirstBothOrders(
    [
      [-179.99, -85],
      [0, -85],
      [179.99, -85],
      [179.99, 85],
      [-179.99, 85],
      [-179.99, -85],
    ],
    polarHole179,
    "5-vtx near-world mask [-179.99..179.99] + polar hole"
  );
  assertOuterFirstBothOrders(
    [
      [-180, -85],
      [180, -85],
      [179.99999999999997, 85],
      [-180, 85],
      [-180, -85],
    ],
    polarHole180,
    "4-vtx FP-jittered world box + polar hole"
  );
  assertOuterFirstBothOrders(
    [
      [-179.99999999999997, -85.051129],
      [179.99999999999997, -85.051129],
      [179.99999999999997, 85.051129],
      [-179.99999999999997, 85.051129],
      [-179.99999999999997, -85.051129],
    ],
    polarHole180,
    "4-vtx EPSG:3857->4326 all-corners 1-ULP jittered world box + polar hole"
  );
  assertOuterFirstBothOrders(
    [
      [-179.99999999999997, -85.051129],
      [0, -85.051129],
      [179.99999999999997, -85.051129],
      [179.99999999999997, 85.051129],
      [-179.99999999999997, 85.051129],
      [-179.99999999999997, -85.051129],
    ],
    polarHole180,
    "5-vtx EPSG:3857->4326 all-corners 1-ULP jittered world box + polar hole"
  );

  // 9. 4-vtx wide box [-175..175] + 5-vtx trapezoidal hole [-150..150]
  assertOuterFirstBothOrders(
    [
      [-175, -70],
      [175, -70],
      [175, 70],
      [-175, 70],
      [-175, -70],
    ],
    [
      [-150, -60],
      [0, -60],
      [150, -60],
      [145, 60],
      [-145, 60],
      [-150, -60],
    ],
    "4-vtx wide box [-175..175] + 5-vtx trapezoidal hole [-150..150]"
  );

  // 10-12. Narrow antimeridian-crossing holes with vertical edges along +180 and -180
  const twoOffsetGridCells: Position[] = [
    [179, 2],
    [180, 2],
    [180, 4],
    [-180, 4],
    [-179, 4],
    [-179, 10],
    [-180, 10],
    [-180, 8],
    [180, 8],
    [179, 8],
    [179, 2],
  ];
  const steppedSeamHole: Position[] = [
    [179, 0],
    [180, 0],
    [180, 5],
    [-180, 5],
    [-180, 10],
    [-179, 10],
    [-179, 12],
    [179, 12],
    [179, 0],
  ];
  assertOuterFirstBothOrders(
    [
      [170, 0],
      [-170, 0],
      [-170, 20],
      [170, 20],
      [170, 0],
    ],
    twoOffsetGridCells,
    "amOuter20 + twoOffsetGridCells (2 deg AM seam-wall hole)"
  );
  assertOuterFirstBothOrders(
    [
      [150, -10],
      [-150, -10],
      [-150, 20],
      [150, 20],
      [150, -10],
    ],
    twoOffsetGridCells,
    "amOuter60 + twoOffsetGridCells (2 deg AM seam-wall hole)"
  );
  assertOuterFirstBothOrders(
    [
      [165, -10],
      [-165, -10],
      [-165, 20],
      [165, 20],
      [165, -10],
    ],
    steppedSeamHole,
    "amOuter30 + steppedSeamHole (2 deg AM seam-wall hole)"
  );

  // [0..360] concentric polar caps
  assertOuterFirstBothOrders(
    [
      [0, 70],
      [90, 70],
      [180, 70],
      [270, 70],
      [0, 70],
    ],
    [
      [0, 85],
      [90, 85],
      [180, 85],
      [270, 85],
      [0, 85],
    ],
    "[0..360] concentric polar caps (lat 70 outer + lat 85 hole)"
  );

  // Wavy polar outer + interior non-polar holes (above and inside planar lat span)
  const wavyPolarOuter: Position[] = [
    [0, 70],
    [90, 76],
    [180, 70],
    [-90, 76],
    [0, 70],
  ];
  assertOuterFirstBothOrders(
    wavyPolarOuter,
    [
      [10, 80],
      [20, 80],
      [20, 85],
      [10, 85],
      [10, 80],
    ],
    "wavy polar outer + interior non-polar hole (lat 80..85)"
  );
  assertOuterFirstBothOrders(
    wavyPolarOuter,
    [
      [10, 73],
      [20, 73],
      [20, 75],
      [10, 75],
      [10, 73],
    ],
    "wavy polar outer + interior non-polar hole inside bbox (lat 73..75)"
  );

  // Flat polar outer + touching wavy polar hole (OGC single-vertex touch)
  assertOuterFirstBothOrders(
    [
      [0, 75],
      [90, 75],
      [180, 75],
      [-90, 75],
      [0, 75],
    ],
    [
      [0, 75],
      [90, 85],
      [180, 85],
      [-90, 85],
      [0, 75],
    ],
    "flat polar outer (lat 75) + touching wavy polar hole (lat 75..85)"
  );

  t.end();
});

test("turf-line-to-polygon -- gridded polar caps, off-center world masks, and touching non-flat polar holes (74-1, 74-2)", (t) => {
  const assertOuterFirstBothOrders = (
    outer: Position[],
    hole: Position[],
    label: string
  ): void => {
    const fwd = lineToPolygon(multiLineString([outer, hole]));
    t.deepEqual(
      fwd.geometry.coordinates[0],
      outer,
      `${label} [outer, hole] keeps outer at index 0`
    );
    t.deepEqual(
      fwd.geometry.coordinates[1],
      hole,
      `${label} [outer, hole] keeps hole coordinates untouched at index 1`
    );

    const rev = lineToPolygon(multiLineString([hole, outer]));
    t.deepEqual(
      rev.geometry.coordinates[0],
      outer,
      `${label} [hole, outer] moves outer to index 0`
    );
    t.deepEqual(
      rev.geometry.coordinates[1],
      hole,
      `${label} [hole, outer] keeps hole coordinates untouched at index 1`
    );
  };

  // 74-1: Gridded Arctic sea-ice polar cap (lat 70..71, 0.5-deg vertical seam steps at +-180)
  const griddedArctic: Position[] = [
    [-180, 70],
    [-180, 70.5],
  ];
  for (let lon = -170; lon < 180; lon += 10) {
    griddedArctic.push([
      lon,
      Math.round((70.5 + 0.5 * Math.cos((lon * Math.PI) / 180)) * 10000) /
        10000,
    ]);
  }
  griddedArctic.push([180, 70.5], [180, 70], [-180, 70]);

  const polarHole78: Position[] = [];
  for (let lon = -180; lon < 180; lon += 10) {
    polarHole78.push([lon, 78]);
  }
  polarHole78.push([-180, 78]);

  const polynyaNorth: Position[] = [
    [-60, 75],
    [0, 75],
    [60, 75],
    [60, 85],
    [0, 85],
    [-60, 85],
    [-60, 75],
  ];

  const griddedPolarHoleNorth: Position[] = [
    [-180, 80],
    [-180, 80.5],
  ];
  for (let lon = -170; lon < 180; lon += 10) {
    griddedPolarHoleNorth.push([
      lon,
      Math.round((81.25 + 1.25 * Math.cos((lon * Math.PI) / 180)) * 10000) /
        10000,
    ]);
  }
  griddedPolarHoleNorth.push([180, 80.5], [180, 80], [-180, 80]);

  assertOuterFirstBothOrders(
    griddedArctic,
    polarHole78,
    "griddedArctic (lat 70..71) + smooth polarHole78"
  );
  assertOuterFirstBothOrders(
    griddedArctic,
    polynyaNorth,
    "griddedArctic (lat 70..71) + non-polar interior polynya"
  );
  assertOuterFirstBothOrders(
    griddedArctic,
    griddedPolarHoleNorth,
    "griddedArctic (lat 70..71) + gridded polar hole (lat 80..82.5)"
  );

  // Flat gridded Arctic cap (lat 70..70.6, 0.5-deg seam step, coastline dipping into (70, 70.5))
  const griddedArcticFlat: Position[] = [
    [-180, 70],
    [-180, 70.5],
  ];
  for (let lon = -170; lon < 180; lon += 10) {
    griddedArcticFlat.push([
      lon,
      Math.round((70.35 + 0.25 * Math.cos((lon * Math.PI) / 180)) * 10000) /
        10000,
    ]);
  }
  griddedArcticFlat.push([180, 70.5], [180, 70], [-180, 70]);
  assertOuterFirstBothOrders(
    griddedArcticFlat,
    polarHole78,
    "flat griddedArctic (lat 70..70.6, dipping interior) + polarHole78"
  );
  assertOuterFirstBothOrders(
    griddedArcticFlat,
    polynyaNorth,
    "flat griddedArctic (lat 70..70.6, dipping interior) + polynyaNorth"
  );

  // Gridded +-180, +-179.5, off-seam pole-touching, stepped EEZ, and seam-alias polar caps
  assertOuterFirstBothOrders(
    [
      [-180, 70],
      [-180, 70.5],
      [-90, 71],
      [0, 72],
      [90, 71],
      [180, 70.5],
      [180, 70],
      [-180, 70],
    ],
    polarHole78,
    "gridded180 Arctic cap + polarHole78"
  );
  assertOuterFirstBothOrders(
    [
      [-179.5, 70],
      [-179.5, 70.5],
      [-90, 71],
      [0, 72],
      [90, 71],
      [179.5, 70.5],
      [179.5, 70],
      [-179.5, 70],
    ],
    polarHole78,
    "gridded1795 Arctic cap + polarHole78"
  );
  assertOuterFirstBothOrders(
    [
      [-180, 70],
      [-180, 70.5],
      [-90, 75],
      [0, 90],
      [90, 75],
      [180, 70.5],
      [180, 70],
      [-180, 70],
    ],
    [
      [-170, 75],
      [-110, 75],
      [-110, 85],
      [-170, 85],
      [-170, 75],
    ],
    "griddedTouchPole (off-seam +90) + interior polynya"
  );
  assertOuterFirstBothOrders(
    [
      [-170, 72],
      [-170, 74],
      [-90, 78],
      [0, 82],
      [90, 78],
      [170, 70],
      [170, 72],
      [-170, 72],
    ],
    [
      [0, 84],
      [90, 84],
      [180, 84],
      [-90, 84],
      [0, 84],
    ],
    "eezStepped polar cap + polar hole (lat 84)"
  );
  assertOuterFirstBothOrders(
    [
      [0, 80],
      [90, 75],
      [180, 70],
      [-180, 70],
      [-90, 75],
      [0, 80],
    ],
    [
      [0, 84],
      [90, 84],
      [180, 84],
      [-90, 84],
      [0, 84],
    ],
    "offPoleNorthSeam + polar hole (lat 84)"
  );

  // South Pole gridded Antarctic cap + smooth, polynya, and gridded South holes
  const griddedAntarctic: Position[] = [
    [180, -70],
    [180, -70.5],
  ];
  for (let lon = 170; lon > -180; lon -= 10) {
    griddedAntarctic.push([
      lon,
      Math.round((-70.5 - 0.5 * Math.cos((lon * Math.PI) / 180)) * 10000) /
        10000,
    ]);
  }
  griddedAntarctic.push([-180, -70.5], [-180, -70], [180, -70]);

  const southPolarHole78: Position[] = [];
  for (let lon = 180; lon > -180; lon -= 10) {
    southPolarHole78.push([lon, -78]);
  }
  southPolarHole78.push([180, -78]);

  const polynyaSouth: Position[] = [
    [-60, -85],
    [0, -85],
    [60, -85],
    [60, -75],
    [0, -75],
    [-60, -75],
    [-60, -85],
  ];

  const griddedPolarHoleSouth: Position[] = [
    [180, -80],
    [180, -80.5],
  ];
  for (let lon = 170; lon > -180; lon -= 10) {
    griddedPolarHoleSouth.push([
      lon,
      Math.round((-81.25 - 1.25 * Math.cos((lon * Math.PI) / 180)) * 10000) /
        10000,
    ]);
  }
  griddedPolarHoleSouth.push([-180, -80.5], [-180, -80], [180, -80]);

  assertOuterFirstBothOrders(
    griddedAntarctic,
    southPolarHole78,
    "griddedAntarctic (lat -71..-70) + smooth southPolarHole78"
  );
  assertOuterFirstBothOrders(
    griddedAntarctic,
    polynyaSouth,
    "griddedAntarctic (lat -71..-70) + polynyaSouth"
  );
  assertOuterFirstBothOrders(
    griddedAntarctic,
    griddedPolarHoleSouth,
    "griddedAntarctic (lat -71..-70) + griddedPolarHoleSouth"
  );

  // Off-center 5-vtx, 1-ULP jittered, bowed, world-minus-Arctic, near-world, and pole-cut masks
  const polarHoleAtTop85: Position[] = [
    [0, 85],
    [90, 85],
    [180, 85],
    [-90, 85],
    [0, 85],
  ];
  const polarHoleAtBottom85: Position[] = [
    [0, -85],
    [-90, -85],
    [180, -85],
    [90, -85],
    [0, -85],
  ];

  assertOuterFirstBothOrders(
    [
      [-180, -85],
      [50, -85],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85],
    ],
    polarHoleAtTop85,
    "world5_offcenter (-85..85) + top-touching polar hole (lat 85)"
  );
  assertOuterFirstBothOrders(
    [
      [-180, -85],
      [50, -85],
      [179.99999999999997, -85],
      [179.99999999999997, 85],
      [-180, 85],
      [-180, -85],
    ],
    polarHoleAtTop85,
    "nearWorld5_offcenter (1-ULP) + top-touching polar hole (lat 85)"
  );
  assertOuterFirstBothOrders(
    [
      [-179.99, -86],
      [0, -86],
      [179.99, -86],
      [179.99, 85],
      [-179.99, 85],
      [-179.99, -86],
    ],
    [
      [0, 85],
      [90, 85],
      [179, 85],
      [-90, 85],
      [0, 85],
    ],
    "5-vtx near-world mask [-179.99..179.99]x[-86..85] + top-touching polar hole"
  );
  assertOuterFirstBothOrders(
    [
      [-180, -85],
      [-60, -85.5],
      [60, -85.5],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85],
    ],
    polarHoleAtTop85,
    "world6Bowed (-85.5..85) + top-touching polar hole (lat 85)"
  );
  assertOuterFirstBothOrders(
    [
      [-180, -85],
      [180, -85],
      [180, 65],
      [90, 72],
      [0, 75],
      [-90, 70],
      [-180, 65],
      [-180, -85],
    ],
    polarHoleAtBottom85,
    "worldMinusArctic (-85..75) + bottom-touching South polar hole (lat -85)"
  );
  assertOuterFirstBothOrders(
    [
      [180, -72],
      [120, -67],
      [60, -68],
      [0, -70],
      [-60, -64],
      [-120, -73],
      [-180, -72],
      [-180, -90],
      [180, -90],
      [180, -72],
    ],
    polarHoleAtBottom85,
    "Natural Earth pole-cut Antarctica + South polar hole (lat -85)"
  );
  assertOuterFirstBothOrders(
    [
      [-180, 75],
      [-90, 76],
      [0, 74],
      [90, 77],
      [180, 75],
      [180, 90],
      [-180, 90],
      [-180, 75],
    ],
    polarHoleAtTop85,
    "pole-cut Arctic + North polar hole (lat 85)"
  );

  // 74-2: Non-flat polar outer caps + OGC single-vertex touching polar holes (36-vtx & 4-vtx, N & S, [0..360])
  const wavyPolar36: Position[] = [];
  for (let lon = -180; lon < 180; lon += 10) {
    wavyPolar36.push([
      lon,
      Math.round((75.5 - 0.5 * Math.cos((lon * Math.PI) / 180)) * 10000) /
        10000,
    ]);
  }
  wavyPolar36.push(wavyPolar36[0]);

  const touchingHole36: Position[] = [];
  for (let lon = -180; lon < 180; lon += 10) {
    touchingHole36.push([lon, lon === 0 ? 75.0 : 85.0]);
  }
  touchingHole36.push(touchingHole36[0]);

  assertOuterFirstBothOrders(
    wavyPolar36,
    touchingHole36,
    "36-vtx wavyPolar (lat 75..76) + OGC single-vertex touching polar hole (lat 75..85)"
  );

  assertOuterFirstBothOrders(
    [
      [0, 75],
      [90, 76],
      [180, 75],
      [-90, 76],
      [0, 75],
    ],
    [
      [0, 75],
      [90, 85],
      [180, 85],
      [-90, 85],
      [0, 75],
    ],
    "4-vtx wavyPolar (lat 75..76) + OGC single-vertex touching polar hole (lat 75..85)"
  );

  const wavySouth36: Position[] = [];
  for (let lon = 180; lon > -180; lon -= 10) {
    wavySouth36.push([
      lon,
      Math.round((-75.5 + 0.5 * Math.cos((lon * Math.PI) / 180)) * 10000) /
        10000,
    ]);
  }
  wavySouth36.push(wavySouth36[0]);

  const touchingSouth36: Position[] = [];
  for (let lon = 180; lon > -180; lon -= 10) {
    touchingSouth36.push([lon, lon === 0 ? -75.0 : -85.0]);
  }
  touchingSouth36.push(touchingSouth36[0]);

  assertOuterFirstBothOrders(
    wavySouth36,
    touchingSouth36,
    "36-vtx South wavyPolar (-76..-75) + OGC single-vertex touching South polar hole (-85..-75)"
  );

  assertOuterFirstBothOrders(
    [
      [0, -75],
      [-90, -76],
      [180, -75],
      [90, -76],
      [0, -75],
    ],
    [
      [0, -75],
      [-90, -85],
      [180, -85],
      [90, -85],
      [0, -75],
    ],
    "4-vtx South wavyPolar (-76..-75) + OGC single-vertex touching South polar hole (-85..-75)"
  );

  assertOuterFirstBothOrders(
    [
      [0, 75],
      [90, 76],
      [180, 75],
      [270, 76],
      [0, 75],
    ],
    [
      [0, 75],
      [90, 85],
      [180, 85],
      [270, 85],
      [0, 75],
    ],
    "[0..360] 4-vtx wavyPolar (75..76) + OGC single-vertex touching polar hole (75..85)"
  );

  t.end();
});

test("turf-line-to-polygon -- wide-in-wide planar pairs, near-world touching polar holes, narrow bumped bands, and coarse/monotone/tiny gridded polar caps", (t) => {
  const assertOuterFirstBothOrders = (
    outer: Position[],
    holes: Position[][],
    label: string
  ): void => {
    const fwd = lineToPolygon(multiLineString([outer, ...holes]));
    t.deepEqual(
      fwd.geometry.coordinates[0],
      outer,
      `${label} [outer, ...holes] keeps outer at index 0`
    );
    t.equal(
      fwd.geometry.coordinates.length,
      1 + holes.length,
      `${label} [outer, ...holes] preserves ring count`
    );
    for (let i = 0; i < holes.length; i++) {
      t.deepEqual(
        fwd.geometry.coordinates[i + 1],
        holes[i],
        `${label} [outer, ...holes] preserves hole ${i} untouched`
      );
    }

    const rev = lineToPolygon(multiLineString([...holes, outer]));
    t.deepEqual(
      rev.geometry.coordinates[0],
      outer,
      `${label} [...holes, outer] moves outer to index 0`
    );
    t.equal(
      rev.geometry.coordinates.length,
      1 + holes.length,
      `${label} [...holes, outer] preserves ring count`
    );
    for (let i = 0; i < holes.length; i++) {
      t.deepEqual(
        rev.geometry.coordinates[i + 1],
        holes[i],
        `${label} [...holes, outer] preserves hole ${i} untouched`
      );
    }
  };

  const rotateRing = (ring: Position[], deg: number): Position[] => {
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    return ring.map(([x, y]) => [x * c - y * s, x * s + y * c]);
  };

  const makePolarCircle = (
    hemi: 1 | -1,
    lat: number,
    n = 36,
    offset360 = false
  ): Position[] => {
    const pts: Position[] = [];
    for (let i = 0; i < n; i++) {
      const lon =
        hemi === 1
          ? offset360
            ? (i * 360) / n
            : -180 + (i * 360) / n
          : offset360
            ? (360 - (i * 360) / n) % 360
            : 180 - (i * 360) / n;
      pts.push([lon, hemi * lat]);
    }
    pts.push(pts[0]);
    return pts;
  };

  const makeWavyTopCircle = (
    hemi: 1 | -1,
    baseLat: number,
    touchLat: number,
    n = 36,
    offset360 = false
  ): Position[] => {
    const pts: Position[] = [];
    for (let i = 0; i < n; i++) {
      const lon = offset360 ? (i * 360) / n : -180 + (i * 360) / n;
      const isTouch = Math.abs(lon) < 1e-6;
      pts.push([lon, hemi * (isTouch ? touchLat : baseLat)]);
    }
    pts.push(pts[0]);
    return pts;
  };

  // Wide (>180 deg) planar non-wall polygons + wide planar holes
  assertOuterFirstBothOrders(
    [
      [-170, -60],
      [0, -60],
      [170, -60],
      [165, 70],
      [-165, 70],
      [-170, -60],
    ],
    [
      [
        [-150, -50],
        [0, -50],
        [150, -50],
        [145, 50],
        [-145, 50],
        [-150, -50],
      ],
    ],
    "5-vtx wide trapezoid [-170..170]x[-60..70] + 5-vtx wide trapezoid hole"
  );
  assertOuterFirstBothOrders(
    [
      [-175, -70],
      [0, -70],
      [175, -70],
      [170, 70],
      [-170, 70],
      [-175, -70],
    ],
    [
      [
        [-150, -60],
        [0, -60],
        [150, -60],
        [145, 60],
        [-145, 60],
        [-150, -60],
      ],
    ],
    "5-vtx wide trapezoid [-175..175]x[-70..70] + 5-vtx wide trapezoid hole [-150..150]"
  );
  assertOuterFirstBothOrders(
    [
      [-180, -85],
      [0, -85],
      [180, -85],
      [179.9, 85],
      [-179.9, 85],
      [-180, -85],
    ],
    [
      [
        [-150, -60],
        [0, -60],
        [150, -60],
        [145, 60],
        [-145, 60],
        [-150, -60],
      ],
    ],
    "slanted 5-vtx custom mask [-180..180]x[-85..85] + 5-vtx wide trapezoid hole"
  );
  assertOuterFirstBothOrders(
    rotateRing(
      [
        [-170, -60],
        [0, -60],
        [170, -60],
        [170, 70],
        [-170, 70],
        [-170, -60],
      ],
      1
    ),
    [
      rotateRing(
        [
          [-150, -50],
          [0, -50],
          [150, -50],
          [150, 50],
          [-150, 50],
          [-150, -50],
        ],
        1
      ),
    ],
    "1-deg rotated 5-vtx wide box + 1-deg rotated 5-vtx wide hole"
  );
  assertOuterFirstBothOrders(
    [
      [-170, 80],
      [170, 80],
      [0, -60],
      [-170, 80],
    ],
    [
      [
        [-120, 70],
        [120, 70],
        [0, -40],
        [-120, 70],
      ],
    ],
    "3-vtx wide triangle [-170..170] + 3-vtx wide triangle hole [-120..120]"
  );
  assertOuterFirstBothOrders(
    [
      [0, -80],
      [175, -80],
      [350, -80],
      [345, 80],
      [5, 80],
      [0, -80],
    ],
    [
      [
        [20, -60],
        [175, -60],
        [330, -60],
        [325, 60],
        [25, 60],
        [20, -60],
      ],
    ],
    "unwrapped [0..360] 5-vtx trapezoid + [0..360] 5-vtx trapezoid hole"
  );
  assertOuterFirstBothOrders(
    [
      [-170, -60],
      [170, -60],
      [160, 20],
      [120, 65],
      [60, 70],
      [0, 60],
      [-60, 68],
      [-120, 55],
      [-160, 10],
      [-170, -60],
    ],
    [
      [
        [-140, -50],
        [0, -50],
        [140, -50],
        [130, 30],
        [-130, 30],
        [-140, -50],
      ],
    ],
    "multi-vtx clipped wide polygon + 5-vtx wide trapezoid hole"
  );

  // Near-world 4-vtx, off-center 5-vtx, and slanted masks + flat & wavy top/bottom-touching polar holes
  const wavyTop179: Position[] = [
    [0, 85],
    [90, 80],
    [179, 80],
    [-90, 80],
    [0, 85],
  ];
  const flatTop179: Position[] = [
    [0, 85],
    [90, 85],
    [179, 85],
    [-90, 85],
    [0, 85],
  ];
  const wavyBot179: Position[] = [
    [0, -85],
    [-90, -80],
    [179, -80],
    [90, -80],
    [0, -85],
  ];
  const flatBot179: Position[] = [
    [0, -85],
    [-90, -85],
    [179, -85],
    [90, -85],
    [0, -85],
  ];
  const nearWorld4: Position[] = [
    [-179.99, -85],
    [179.99, -85],
    [179.99, 85],
    [-179.99, 85],
    [-179.99, -85],
  ];
  const nearWorld4Asym: Position[] = [
    [-179.99, -86],
    [179.99, -86],
    [179.99, 85],
    [-179.99, 85],
    [-179.99, -86],
  ];
  const nearWorld5Off: Position[] = [
    [-179.99, -85],
    [50, -85],
    [179.99, -85],
    [179.99, 85],
    [-179.99, 85],
    [-179.99, -85],
  ];
  const nearWorld5OffAsym: Position[] = [
    [-179.99, -86],
    [50, -86],
    [179.99, -86],
    [179.99, 85],
    [-179.99, 85],
    [-179.99, -86],
  ];

  assertOuterFirstBothOrders(
    nearWorld4,
    [wavyTop179],
    "4-vtx [-179.99..179.99]x[-85..85] + wavy top-touching polarHole179"
  );
  assertOuterFirstBothOrders(
    [
      [-179.99, -85, 10, 1],
      [179.99, -85, 20, 2],
      [179.99, 85, 30, 3],
      [-179.99, 85, 40, 4],
      [-179.99, -85, 10, 1],
    ],
    [
      [
        [0, 85, 5, 9],
        [90, 80, 6, 9],
        [179, 80, 7, 9],
        [-90, 80, 8, 9],
        [0, 85, 5, 9],
      ],
    ],
    "4-vtx 4D [-179.99..179.99]x[-85..85] + wavy top-touching 4D polarHole179"
  );
  assertOuterFirstBothOrders(
    nearWorld4Asym,
    [flatTop179],
    "4-vtx [-179.99..179.99]x[-86..85] + flat top-touching polarHole179"
  );
  assertOuterFirstBothOrders(
    nearWorld5Off,
    [wavyTop179],
    "5-vtx off-center [-179.99..179.99] (mid=50) + wavy top-touching polarHole179"
  );
  assertOuterFirstBothOrders(
    nearWorld5OffAsym,
    [flatTop179],
    "5-vtx off-center [-179.99..179.99] (mid=50) + flat top-touching polarHole179"
  );
  assertOuterFirstBothOrders(
    nearWorld4,
    [wavyBot179],
    "4-vtx [-179.99..179.99]x[-85..85] + wavy bottom-touching South polarHole179"
  );
  assertOuterFirstBothOrders(
    nearWorld4,
    [flatBot179],
    "4-vtx [-179.99..179.99]x[-85..85] + flat bottom-touching South polarHole179"
  );
  assertOuterFirstBothOrders(
    nearWorld5Off,
    [wavyTop179, wavyBot179],
    "5-vtx off-center near-world + simultaneous North and South touching polar holes"
  );
  assertOuterFirstBothOrders(
    [
      [-179, -85],
      [179, -85],
      [179, 85],
      [-179, 85],
      [-179, -85],
    ],
    [
      makeWavyTopCircle(1, 78, 85, 36).map(([x, y]) => [
        x === -180 ? -178 : x,
        y,
      ]),
    ],
    "4-vtx [-179..179]x[-85..85] + 36-vtx wavy top-touching polar hole"
  );
  const wavyTop360 = makeWavyTopCircle(1, 80, 85, 36, true).map(([x, y]) => [
    x === 0 ? 1 : x,
    y,
  ]);
  assertOuterFirstBothOrders(
    [
      [0.01, -85],
      [359.99, -85],
      [359.99, 85],
      [0.01, 85],
      [0.01, -85],
    ],
    [wavyTop360],
    "4-vtx [0.01..359.99]x[-85..85] + wavy top-touching [0..360] polar hole"
  );
  assertOuterFirstBothOrders(
    [
      [0.01, -85],
      [230, -85],
      [359.99, -85],
      [359.99, 85],
      [0.01, 85],
      [0.01, -85],
    ],
    [wavyTop360],
    "5-vtx off-center [0.01..359.99] (mid=230) + wavy top-touching [0..360] polar hole"
  );
  assertOuterFirstBothOrders(
    [
      [-180, -85],
      [0, -85],
      [180, -85],
      [179.9, 85],
      [-179.9, 85],
      [-180, -85],
    ],
    [wavyTop179],
    "slanted 5-vtx custom mask [-180..180]x[-85..85] + wavy top-touching polarHole179"
  );
  assertOuterFirstBothOrders(
    [
      [0, -85],
      [230, -85],
      [360, -85],
      [360, 85],
      [0, 85],
      [0, -85],
    ],
    [makePolarCircle(1, 85, 4, true)],
    "[0..360] off-center 5-vtx world mask + top-touching [0..360] polar hole"
  );

  // <5-deg tall single-hemisphere full-lon bands with 2e-9 inward bumps
  assertOuterFirstBothOrders(
    [
      [0, 10],
      [180, 10 + 2e-9],
      [360, 10],
      [360, 14],
      [0, 14],
      [0, 10],
    ],
    [
      [
        [-10, 11],
        [10, 11],
        [10, 13],
        [-10, 13],
        [-10, 11],
      ],
    ],
    "4-deg tall [0..360]x[10..14] 5-vtx band with 2e-9 bump + mixed-frame [-10..10] hole"
  );
  assertOuterFirstBothOrders(
    [
      [-180, 10],
      [0, 10 + 2e-9],
      [180, 10],
      [180, 14],
      [-180, 14],
      [-180, 10],
    ],
    [
      [
        [-150, 11],
        [0, 11],
        [150, 11],
        [145, 13],
        [-145, 13],
        [-150, 11],
      ],
    ],
    "4-deg tall [-180..180]x[10..14] 5-vtx band with 2e-9 bump + 5-vtx wide trapezoid hole"
  );
  assertOuterFirstBothOrders(
    [
      [-180, 70],
      [180, 70],
      [180, 74],
      [60, 74 - 2e-9],
      [-60, 74 - 2e-9],
      [-180, 74],
      [-180, 70],
    ],
    [
      [
        [-150, 71],
        [-50, 71],
        [50, 71],
        [150, 71],
        [145, 73],
        [-145, 73],
        [-150, 71],
      ],
    ],
    "4-deg tall [-180..180]x[70..74] 6-vtx band with 2e-9 bump + 6-vtx wide trapezoid hole"
  );
  assertOuterFirstBothOrders(
    [
      [-180, -74],
      [-60, -74 + 2e-9],
      [60, -74 + 2e-9],
      [180, -74],
      [180, -70],
      [-180, -70],
      [-180, -74],
    ],
    [
      [
        [-150, -73],
        [-50, -73],
        [50, -73],
        [150, -73],
        [145, -71],
        [-145, -71],
        [-150, -73],
      ],
    ],
    "4-deg tall [-180..180]x[-74..-70] 6-vtx band with 2e-9 bump + 6-vtx wide trapezoid hole"
  );
  assertOuterFirstBothOrders(
    [
      [-180, 70],
      [0, 70 + 2e-9],
      [180, 70],
      [180, 74],
      [-180, 74],
      [-180, 70],
    ],
    [
      [
        [0, 74],
        [90, 74],
        [180, 74],
        [-90, 74],
        [0, 74],
      ],
    ],
    "4-deg tall [-180..180]x[70..74] 5-vtx band with 2e-9 bump + top-touching polar hole"
  );

  // Coarse 5-deg GCM, monotone, unequal-seam, and tiny-latSpan gridded polar caps
  const gcm5Arctic: Position[] = [
    [-180, 60],
    [-180, 65],
  ];
  for (let lon = -170; lon < 180; lon += 10) {
    gcm5Arctic.push([
      lon,
      Math.round((63.5 + 2.5 * Math.cos((lon * Math.PI) / 180)) * 10000) /
        10000,
    ]);
  }
  gcm5Arctic.push([180, 65], [180, 60], [-180, 60]);
  assertOuterFirstBothOrders(
    gcm5Arctic,
    [makePolarCircle(1, 70, 36)],
    "5-deg GCM gridded Arctic cap (60..66, 5-deg seam step) + polarHole70"
  );

  const gcm5Antarctic: Position[] = [
    [180, -60],
    [180, -65],
  ];
  for (let lon = 170; lon > -180; lon -= 10) {
    gcm5Antarctic.push([
      lon,
      Math.round((-63.5 - 2.5 * Math.cos((lon * Math.PI) / 180)) * 10000) /
        10000,
    ]);
  }
  gcm5Antarctic.push([-180, -65], [-180, -60], [180, -60]);
  assertOuterFirstBothOrders(
    gcm5Antarctic,
    [makePolarCircle(-1, 70, 36)],
    "5-deg GCM gridded Antarctic cap (-66..-60, 5-deg seam step) + southPolarHole70"
  );

  const monotoneGridded05: Position[] = [
    [-180, 70],
    [-180, 70.5],
  ];
  for (let lon = -170; lon < 180; lon += 10) {
    monotoneGridded05.push([
      lon,
      Math.round((70.55 + 0.05 * Math.cos((lon * Math.PI) / 180)) * 10000) /
        10000,
    ]);
  }
  monotoneGridded05.push([180, 70.5], [180, 70], [-180, 70]);
  assertOuterFirstBothOrders(
    monotoneGridded05,
    [makePolarCircle(1, 78, 36)],
    "0.5-deg monotone gridded Arctic cap (70..70.6, no interior dip) + polarHole78"
  );
  assertOuterFirstBothOrders(
    monotoneGridded05,
    [
      [
        [-60, 75],
        [0, 75],
        [60, 75],
        [60, 85],
        [0, 85],
        [-60, 85],
        [-60, 75],
      ],
    ],
    "0.5-deg monotone gridded Arctic cap (70..70.6, no interior dip) + polynya [75..85]"
  );

  const monotoneGridded2: Position[] = [
    [-180, 70],
    [-180, 72],
  ];
  for (let lon = -170; lon < 180; lon += 10) {
    monotoneGridded2.push([
      lon,
      Math.round((72.25 + 0.25 * Math.cos((lon * Math.PI) / 180)) * 10000) /
        10000,
    ]);
  }
  monotoneGridded2.push([180, 72], [180, 70], [-180, 70]);
  assertOuterFirstBothOrders(
    monotoneGridded2,
    [makePolarCircle(1, 78, 36)],
    "2-deg monotone gridded Arctic cap (70..72.5) + polarHole78"
  );

  const tinyLatSpanGridded: Position[] = [
    [-180, 70],
    [-180, 70 + 8e-11],
  ];
  for (let lon = -170; lon < 180; lon += 10) {
    tinyLatSpanGridded.push([
      lon,
      70 + 6e-11 + 4e-11 * Math.cos((lon * Math.PI) / 180),
    ]);
  }
  tinyLatSpanGridded.push([180, 70 + 8e-11], [180, 70], [-180, 70]);
  assertOuterFirstBothOrders(
    tinyLatSpanGridded,
    [
      [
        [0, 78],
        [90, 78],
        [180, 78],
        [-90, 78],
        [0, 78],
      ],
    ],
    "tiny latSpan=1e-10 gridded Arctic cap + polarHole78"
  );

  const wavyPolarOuter70: Position[] = [];
  for (let lon = -180; lon < 180; lon += 10) {
    wavyPolarOuter70.push([lon, 73 - 3 * Math.cos((lon * Math.PI) / 180)]);
  }
  wavyPolarOuter70.push([-180, 76]);
  const monotoneGriddedHole80: Position[] = [
    [-180, 80],
    [-180, 80.5],
  ];
  for (let lon = -170; lon < 180; lon += 10) {
    monotoneGriddedHole80.push([
      lon,
      80.55 + 0.05 * Math.cos((lon * Math.PI) / 180),
    ]);
  }
  monotoneGriddedHole80.push([180, 80.5], [180, 80], [-180, 80]);
  assertOuterFirstBothOrders(
    wavyPolarOuter70,
    [monotoneGriddedHole80],
    "wavy polar outer [70..76] + monotone gridded polar hole [80..80.6]"
  );

  t.end();
});

test("turf-line-to-polygon -- full-lon and wide planar boxes with touching wide holes, and narrow pole-touching antimeridian wedges (R2-A, R2-B, R2-C)", (t) => {
  const assertOuterFirstBothOrders = (
    outer: Position[],
    holes: Position[][],
    label: string
  ): void => {
    const fwd = lineToPolygon(multiLineString([outer, ...holes]));
    t.deepEqual(
      fwd.geometry.coordinates[0],
      outer,
      `${label} [outer, ...holes] keeps outer at index 0`
    );
    t.equal(
      fwd.geometry.coordinates.length,
      1 + holes.length,
      `${label} [outer, ...holes] preserves ring count`
    );
    for (let i = 0; i < holes.length; i++) {
      t.deepEqual(
        fwd.geometry.coordinates[i + 1],
        holes[i],
        `${label} [outer, ...holes] preserves hole ${i} untouched`
      );
    }

    const rev = lineToPolygon(multiLineString([...holes, outer]));
    t.deepEqual(
      rev.geometry.coordinates[0],
      outer,
      `${label} [...holes, outer] moves outer to index 0`
    );
    t.equal(
      rev.geometry.coordinates.length,
      1 + holes.length,
      `${label} [...holes, outer] preserves ring count`
    );
    for (let i = 0; i < holes.length; i++) {
      t.deepEqual(
        rev.geometry.coordinates[i + 1],
        holes[i],
        `${label} [...holes, outer] preserves hole ${i} untouched`
      );
    }
  };

  // R2-A: Full-lon world masks & latitude bands with single-vertex-touching wide/equatorial/polar holes
  const nHemiBox: Position[] = [
    [-180, 0],
    [180, 0],
    [180, 85],
    [-180, 85],
    [-180, 0],
  ];
  assertOuterFirstBothOrders(
    nHemiBox,
    [
      [
        [-150, 20],
        [0, 0],
        [150, 20],
        [145, 60],
        [-145, 60],
        [-150, 20],
      ],
    ],
    "4-vtx N-hemisphere mask [-180..180]x[0..85] + 5-vtx touching wide hole"
  );
  assertOuterFirstBothOrders(
    nHemiBox,
    [
      [
        [-150, 60],
        [150, 60],
        [0, 0],
        [-150, 60],
      ],
    ],
    "4-vtx N-hemisphere mask [-180..180]x[0..85] + 3-vtx touching wide triangle"
  );

  const world4Mask: Position[] = [
    [-180, -85],
    [180, -85],
    [180, 85],
    [-180, 85],
    [-180, -85],
  ];
  const nHeavyPeninsula: Position[] = [
    [-150, 50],
    [-10, 50],
    [0, -85],
    [10, 50],
    [150, 50],
    [145, 70],
    [-145, 70],
    [-150, 50],
  ];
  const sHeavyPeninsula: Position[] = [
    [-145, -70],
    [145, -70],
    [150, -50],
    [10, -50],
    [0, 85],
    [-10, -50],
    [-150, -50],
    [-145, -70],
  ];
  assertOuterFirstBothOrders(
    world4Mask,
    [nHeavyPeninsula],
    "4-vtx world mask [-180..180]x[-85..85] + N-heavy peninsula touching (0,-85)"
  );
  assertOuterFirstBothOrders(
    world4Mask,
    [sHeavyPeninsula],
    "4-vtx world mask [-180..180]x[-85..85] + S-heavy peninsula touching (0,85)"
  );
  assertOuterFirstBothOrders(
    [
      [-180, -85],
      [50, -85],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85],
    ],
    [nHeavyPeninsula],
    "5-vtx off-center (mid south) world mask + N-heavy peninsula touching (0,-85)"
  );
  assertOuterFirstBothOrders(
    [
      [-180, -85],
      [180, -85],
      [180, 85],
      [50, 85],
      [-180, 85],
      [-180, -85],
    ],
    [nHeavyPeninsula],
    "5-vtx off-center (mid north) world mask + N-heavy peninsula touching (0,-85)"
  );
  assertOuterFirstBothOrders(
    [
      [-180, -85],
      [0, -85 - 2e-9],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85],
    ],
    [
      [
        [-150, 50],
        [-10, 50],
        [0, -85 - 2e-9],
        [10, 50],
        [150, 50],
        [145, 70],
        [-145, 70],
        [-150, 50],
      ],
    ],
    "5-vtx outward-bowed (2e-9) world mask + touching N-heavy peninsula"
  );

  const wavyDippingNorthHole: Position[] = [];
  for (let lon = -180; lon < 180; lon += 10) {
    wavyDippingNorthHole.push([lon, lon === 0 ? -85 : 70]);
  }
  wavyDippingNorthHole.push([-180, 70]);
  assertOuterFirstBothOrders(
    [
      [-180, -85],
      [0, -85],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85],
    ],
    [wavyDippingNorthHole],
    "5-vtx world mask (mid=0) + 36-vtx wavy N polar hole dipping to (0,-85)"
  );

  assertOuterFirstBothOrders(
    [
      [-180, 10],
      [180, 10],
      [180, 60],
      [-180, 60],
      [-180, 10],
    ],
    [
      [
        [-150, 20],
        [0, 10],
        [150, 20],
        [145, 50],
        [-145, 50],
        [-150, 20],
      ],
    ],
    "4-vtx full-lon N band [-180..180]x[10..60] + touching 5-vtx wide hole"
  );
  assertOuterFirstBothOrders(
    [
      [-180, -60],
      [180, -60],
      [180, -10],
      [-180, -10],
      [-180, -60],
    ],
    [
      [
        [-145, -50],
        [145, -50],
        [150, -20],
        [0, -10],
        [-150, -20],
        [-145, -50],
      ],
    ],
    "4-vtx full-lon S band [-180..180]x[-60..-10] + touching 5-vtx wide hole"
  );
  assertOuterFirstBothOrders(
    [
      [0, 10],
      [360, 10],
      [360, 60],
      [0, 60],
      [0, 10],
    ],
    [
      [
        [30, 50],
        [330, 50],
        [180, 10],
        [30, 50],
      ],
    ],
    "4-vtx [0..360] N band [0..360]x[10..60] + touching wide triangle"
  );
  assertOuterFirstBothOrders(
    [
      [-180, -22.992786],
      [180, -22.992786],
      [180, 18.72797],
      [30, 18.72797],
      [-180, 18.72797],
      [-180, -22.992786],
    ],
    [
      [
        [-162.16, -17.992786],
        [162.16, -17.992786],
        [0, 18.72797],
        [-162.16, -17.992786],
      ],
    ],
    "5-vtx full-lon band [-180..180]x[-22.99..18.73] + touching wide triangle"
  );

  const wavyEquatorialHole: Position[] = [];
  for (let lon = -180; lon < 180; lon += 10) {
    wavyEquatorialHole.push([
      lon,
      Math.round(2 * Math.sin((lon * Math.PI) / 180) * 1e6) / 1e6,
    ]);
  }
  wavyEquatorialHole.push(wavyEquatorialHole[0]);
  assertOuterFirstBothOrders(
    [
      [-180, -2],
      [180, -2],
      [180, 85],
      [-180, 85],
      [-180, -2],
    ],
    [wavyEquatorialHole],
    "4-vtx band [-180..180]x[-2..85] + 36-vtx wavy equatorial hole touching (-90,-2)"
  );
  assertOuterFirstBothOrders(
    [
      [0, -85],
      [230, -85],
      [360, -85],
      [360, 85],
      [0, 85],
      [0, -85],
    ],
    [
      [
        [0, 85],
        [90, 85],
        [180, 85],
        [-90, 85],
        [0, 85],
      ],
    ],
    "[0..360] off-center 5-vtx world mask + [-180..180] polar hole (mixed lon frame)"
  );

  // R2-B: Wide non-full-lon planar boxes/trapezoids/clipped polygons + single-vertex-touching wide holes
  assertOuterFirstBothOrders(
    [
      [-100, 10],
      [100, 10],
      [100, 60],
      [-100, 60],
      [-100, 10],
    ],
    [
      [
        [-91, 50],
        [91, 50],
        [0, 10],
        [-91, 50],
      ],
    ],
    "4-vtx wide box [-100..100]x[10..60] + touching wide triangle [-91..91]"
  );
  assertOuterFirstBothOrders(
    [
      [-170, 10],
      [170, 10],
      [170, 60],
      [-170, 60],
      [-170, 10],
    ],
    [
      [
        [-150, 20],
        [0, 10],
        [150, 20],
        [145, 50],
        [-145, 50],
        [-150, 20],
      ],
    ],
    "4-vtx wide box [-170..170]x[10..60] + touching 5-vtx wide hole"
  );
  assertOuterFirstBothOrders(
    [
      [-175, 0],
      [175, 0],
      [175, 70],
      [-175, 70],
      [-175, 0],
    ],
    [
      [
        [-160, 20],
        [-120, 10],
        [-60, 5],
        [0, 0],
        [60, 5],
        [120, 10],
        [160, 20],
        [160, 65],
        [-160, 65],
        [-160, 20],
      ],
    ],
    "4-vtx wide box [-175..175]x[0..70] + touching clipped wide hole"
  );
  assertOuterFirstBothOrders(
    [
      [-179.99, -85],
      [179.99, -85],
      [179.99, 85],
      [-179.99, 85],
      [-179.99, -85],
    ],
    [nHeavyPeninsula],
    "4-vtx near-world [-179.99..179.99]x[-85..85] + touching N-heavy peninsula"
  );
  assertOuterFirstBothOrders(
    [
      [-170, 10],
      [170, 10],
      [170, 60],
      [0, 60],
      [-170, 60],
      [-170, 10],
    ],
    [
      [
        [-150, 20],
        [0, 10],
        [150, 20],
        [145, 50],
        [-145, 50],
        [-150, 20],
      ],
    ],
    "5-vtx wide box [-170..170]x[10..60] (mid north) + touching 5-vtx wide hole"
  );
  assertOuterFirstBothOrders(
    [
      [-170, 10],
      [0, 10],
      [170, 10],
      [165, 60],
      [-165, 60],
      [-170, 10],
    ],
    [
      [
        [-150, 20],
        [0, 10],
        [150, 20],
        [145, 50],
        [-145, 50],
        [-150, 20],
      ],
    ],
    "5-vtx wide trapezoid [-170..170]x[10..60] + touching 5-vtx wide hole"
  );
  assertOuterFirstBothOrders(
    [
      [-170, 10],
      [0, 10],
      [170, 10],
      [170, 60],
      [0, 60],
      [-170, 60],
      [-170, 10],
    ],
    [
      [
        [-150, 50],
        [150, 50],
        [0, 10],
        [-150, 50],
      ],
    ],
    "6-vtx subdivided wide box [-170..170]x[10..60] + touching 3-vtx wide triangle"
  );

  // R2-C & polar guards: narrow pole-touching antimeridian wedges, dipping gridded cap, Pair Y, and polar polynyas
  const wavyAntarcticCap: Position[] = [];
  for (let i = 0; i < 36; i++) {
    const lon = 180 - i * 10;
    const lat = -72.5 - 2.5 * Math.cos((lon * Math.PI) / 180);
    wavyAntarcticCap.push([lon, Math.round(lat * 1e6) / 1e6]);
  }
  wavyAntarcticCap.push(wavyAntarcticCap[0]);
  assertOuterFirstBothOrders(
    wavyAntarcticCap,
    [
      [
        [179, -85],
        [180, -85],
        [180, -90],
        [-180, -90],
        [-180, -85],
        [-179, -85],
        [-179, -71],
        [179, -71],
        [179, -85],
      ],
    ],
    "R2-C wavy Antarctic cap + 2-deg Ross Sea pole-touching antimeridian wedge"
  );
  assertOuterFirstBothOrders(
    wavyAntarcticCap,
    [
      [
        [179, -85],
        [179, -71],
        [180, -71],
        [180, -90],
        [-180, -90],
        [-180, -71],
        [-179, -71],
        [-179, -85],
        [179, -85],
      ],
    ],
    "R2-C wavy Antarctic cap + full-height 2-deg Ross Sea pole-touching wedge"
  );

  const polarCircle78: Position[] = [];
  for (let lon = -180; lon < 180; lon += 10) {
    polarCircle78.push([lon, 78]);
  }
  polarCircle78.push([-180, 78]);
  assertOuterFirstBothOrders(
    [
      [-180, 70],
      [-180, 70.5],
      [-90, 70.2],
      [0, 70],
      [90, 70.2],
      [180, 70.5],
      [180, 70],
      [-180, 70],
    ],
    [polarCircle78],
    "dipping gridded Arctic cap (full-height seam walls) + polarHole78"
  );

  const touchingHole36PairY: Position[] = [];
  for (let lon = -180; lon < 180; lon += 10) {
    touchingHole36PairY.push([lon, lon === 0 ? 75 : 85]);
  }
  touchingHole36PairY.push([-180, 85]);
  assertOuterFirstBothOrders(
    [
      [-120, 76],
      [0, 75],
      [120, 76],
      [-120, 76],
    ],
    [touchingHole36PairY],
    "Pair Y 3-vtx wavy polar outer + 36-vtx touching polar hole"
  );
  assertOuterFirstBothOrders(
    [
      [-120, 75],
      [0, 75],
      [120, 75],
      [-120, 75],
    ],
    [
      [
        [150, 75],
        [-150, 75],
        [-150, 85],
        [150, 85],
        [150, 75],
      ],
    ],
    "flat 3-vtx polar outer + touching antimeridian polynya"
  );
  assertOuterFirstBothOrders(
    [
      [-120, 75],
      [0, 75],
      [120, 75],
      [-120, 75],
    ],
    [
      [
        [-150, 78],
        [0, 75],
        [150, 78],
        [150, 85],
        [0, 85],
        [-150, 85],
        [-150, 78],
      ],
    ],
    "flat 3-vtx polar outer + touching C-shaped non-polar polynya"
  );

  t.end();
});

test("turf-line-to-polygon -- cyclic rotation and CW/CCW reversal invariance for multi-wrapping-edge wide planar quads and trapezoids (R3-A)", (t) => {
  const rotateClosedRing = (ring: Position[], shift: number): Position[] => {
    const n = ring.length - 1;
    const out: Position[] = [];
    for (let i = 0; i < n; i++) {
      out.push(ring[(i + shift) % n]);
    }
    out.push(out[0]);
    return out;
  };

  const assertAll16Orientations = (
    outer: Position[],
    hole: Position[],
    label: string
  ): void => {
    const n = outer.length - 1;
    t.equal(n, 4, `${label} outer has 4 unique vertices (16 orientations)`);
    let orientationCount = 0;
    for (let k = 0; k < n; k++) {
      const rot = rotateClosedRing(outer, k);
      for (const o of [rot, rot.slice().reverse()]) {
        for (const h of [hole, hole.slice().reverse()]) {
          orientationCount++;
          const fwd = lineToPolygon(multiLineString([o, h]));
          t.deepEqual(
            fwd.geometry.coordinates,
            [o, h],
            `${label} ori#${orientationCount} [outer, hole] keeps outer first`
          );
          const rev = lineToPolygon(multiLineString([h, o]));
          t.deepEqual(
            rev.geometry.coordinates,
            [o, h],
            `${label} ori#${orientationCount} [hole, outer] moves outer first`
          );
        }
      }
    }
    t.equal(
      orientationCount,
      16,
      `${label} verified all 16 rotation x reversal orientations`
    );
  };

  // 1. Northern Hemisphere convex quad + touching convex triangle
  assertAll16Orientations(
    [
      [-90, 60],
      [170, 60],
      [150, 10],
      [-170, 10],
      [-90, 60],
    ],
    [
      [-85, 20],
      [145, 20],
      [0, 10],
      [-85, 20],
    ],
    "North hemi convex quad + touching triangle"
  );

  // 2. [0..360] frame mirror
  assertAll16Orientations(
    [
      [90, 60],
      [350, 60],
      [330, 10],
      [10, 10],
      [90, 60],
    ],
    [
      [95, 20],
      [325, 20],
      [180, 10],
      [95, 20],
    ],
    "[0..360] frame convex quad + touching triangle"
  );

  // 3. Southern Hemisphere mirror
  assertAll16Orientations(
    [
      [-90, -60],
      [170, -60],
      [150, -10],
      [-170, -10],
      [-90, -60],
    ],
    [
      [-85, -20],
      [145, -20],
      [0, -10],
      [-85, -20],
    ],
    "South hemi convex quad + touching triangle"
  );

  // 4. Horizontal-top/bottom convex trapezoids with touching triangle holes (trap_10, trap_37)
  assertAll16Orientations(
    [
      [-92.33, 60],
      [167.7, 60],
      [139.83, 10],
      [-172.97, 10],
      [-92.33, 60],
    ],
    [
      [-85.08, 17.35],
      [135.82, 17.35],
      [69.54, 10],
      [-85.08, 17.35],
    ],
    "horizontal-top/bottom convex trapezoid trap_10 + touching triangle"
  );

  assertAll16Orientations(
    [
      [-81.17, 60],
      [134.14, 60],
      [144.82, 10],
      [-171.03, 10],
      [-81.17, 60],
    ],
    [
      [-74.46, 16.1],
      [127.61, 16.1],
      [-1.52, 10],
      [-74.46, 16.1],
    ],
    "horizontal-top/bottom convex trapezoid trap_37 + touching triangle"
  );

  t.end();
});

test("turf-line-to-polygon -- spherical geodesic bulges, pole-cut solid angles, meridian tolerance/probes, and unwrapped [0, 360] wide pairs", (t) => {
  const rotateClosedRing = (ring: Position[], shift: number): Position[] => {
    const n = ring.length - 1;
    const s = ((shift % n) + n) % n;
    const out: Position[] = [];
    for (let i = 0; i < n; i++) {
      out.push(ring[(i + s) % n]);
    }
    out.push(out[0]);
    return out;
  };

  const assertOuterBothOrdersAndOrientations = (
    outer: Position[],
    hole: Position[],
    label: string
  ): void => {
    const rotOuter = rotateClosedRing(
      outer,
      Math.floor((outer.length - 1) / 2)
    );
    const rotHole = rotateClosedRing(hole, Math.floor((hole.length - 1) / 2));
    const pairs: Array<[string, Position[], Position[]]> = [
      ["orig", outer, hole],
      ["rev-outer", outer.slice().reverse(), hole],
      ["rev-hole", outer, hole.slice().reverse()],
      ["rot+rev", rotOuter.slice().reverse(), rotHole.slice().reverse()],
    ];
    for (const [tag, o, h] of pairs) {
      const fwd = lineToPolygon(multiLineString([o, h]));
      t.deepEqual(
        fwd.geometry.coordinates,
        [o, h],
        `${label} (${tag}) [outer, hole] keeps outer first and preserves winding`
      );
      const rev = lineToPolygon(multiLineString([h, o]));
      t.deepEqual(
        rev.geometry.coordinates,
        [o, h],
        `${label} (${tag}) [hole, outer] moves outer first and preserves winding`
      );
    }
  };

  // CRITICAL-1: Polar outer cap with equator-crossing geodesic bulge + disjoint interior AM holes
  const bulgingNorthCap: Position[] = [
    [-120, -10],
    [-60, 60],
    [0, 60],
    [60, 60],
    [120, -10],
    [-120, -10],
  ];
  assertOuterBothOrdersAndOrientations(
    bulgingNorthCap,
    [
      [130, 65],
      [-130, 65],
      [180, -15],
      [130, 65],
    ],
    "CRITICAL-1 North polar cap (geodesic bulge to -19.43) + interior AM triangle"
  );
  assertOuterBothOrdersAndOrientations(
    bulgingNorthCap,
    [
      [130, -12],
      [-130, -12],
      [-130, 65],
      [130, 65],
      [130, -12],
    ],
    "CRITICAL-1 North polar cap (geodesic bulge) + interior AM rectangle"
  );
  // Southern Hemisphere mirror of CRITICAL-1
  assertOuterBothOrdersAndOrientations(
    [
      [120, 10],
      [60, -60],
      [0, -60],
      [-60, -60],
      [-120, 10],
      [120, 10],
    ],
    [
      [130, -65],
      [-130, -65],
      [180, 15],
      [130, -65],
    ],
    "CRITICAL-1 South polar cap mirror (geodesic bulge to +19.43) + interior AM triangle"
  );
  // 180-deg longitude-rotated mirror with C-shaped non-AM hole inside geodesic bulge at lon=0
  assertOuterBothOrdersAndOrientations(
    [
      [-60, -10],
      [60, -10],
      [120, 60],
      [180, 60],
      [-120, 60],
      [-60, -10],
    ],
    [
      [-125, 65],
      [-60, 65],
      [0, -15],
      [60, 65],
      [180, 65],
      [180, 75],
      [0, 75],
      [-125, 75],
      [-125, 65],
    ],
    "CRITICAL-1 180-deg rotated polar cap + C-shaped non-AM hole inside bulge"
  );

  // CRITICAL-2: Polar outer cap + smaller strictly interior / touching pole-cut holes
  const southCapPeninsula: Position[] = [
    [-170, -70],
    [-120, -70],
    [-65, -70],
    [-60, -62],
    [-55, -70],
    [0, -70],
    [60, -70],
    [120, -70],
    [170, -70],
    [-170, -70],
  ];
  assertOuterBothOrdersAndOrientations(
    southCapPeninsula,
    [
      [-180, -90],
      [180, -90],
      [180, -85],
      [90, -85],
      [0, -85],
      [-59, -85],
      [-60, -63],
      [-61, -85],
      [-120, -85],
      [-180, -85],
      [-180, -90],
    ],
    "CRITICAL-2 South polar cap (0.335 sr) + interior pole-cut hole with 2-deg peninsula (0.018 sr)"
  );
  assertOuterBothOrdersAndOrientations(
    southCapPeninsula,
    [
      [-180, -90],
      [180, -90],
      [180, -85],
      [90, -85],
      [0, -85],
      [-59, -85],
      [-60, -62],
      [-61, -85],
      [-120, -85],
      [-180, -85],
      [-180, -90],
    ],
    "CRITICAL-2 South polar cap + single-vertex-touching pole-cut peninsula hole"
  );
  // North Pole mirror of CRITICAL-2 with subdivided pole edge
  assertOuterBothOrdersAndOrientations(
    [
      [-170, 70],
      [-120, 70],
      [-65, 70],
      [-60, 62],
      [-55, 70],
      [0, 70],
      [60, 70],
      [120, 70],
      [170, 70],
      [-170, 70],
    ],
    [
      [-180, 90],
      [0, 90],
      [180, 90],
      [180, 85],
      [90, 85],
      [0, 85],
      [-59, 85],
      [-60, 63],
      [-61, 85],
      [-120, 85],
      [-180, 85],
      [-180, 90],
    ],
    "CRITICAL-2 North polar cap mirror + pole-cut peninsula hole"
  );
  // Coarse 4-vertex South polar outer (-85) + coarse 4-vertex pole-cut inner (-85.1)
  assertOuterBothOrdersAndOrientations(
    [
      [-180, -85],
      [-90, -85],
      [0, -85],
      [90, -85],
      [-180, -85],
    ],
    [
      [-180, -90],
      [180, -90],
      [180, -85.1],
      [90, -85.1],
      [0, -85.1],
      [-90, -85.1],
      [-180, -85.1],
      [-180, -90],
    ],
    "CRITICAL-2 coarse 4-vtx South cap (-85) + interior 4-vtx pole-cut cap (-85.1)"
  );
  // Pole-cut outer + touching smaller pole-cut hole (identical bbox tie broken by solid angle)
  assertOuterBothOrdersAndOrientations(
    [
      [-180, -90],
      [180, -90],
      [180, -70],
      [120, -70],
      [60, -70],
      [0, -70],
      [-55, -70],
      [-60, -62],
      [-65, -70],
      [-120, -70],
      [-180, -70],
      [-180, -90],
    ],
    [
      [-180, -90],
      [180, -90],
      [180, -85],
      [90, -85],
      [0, -85],
      [-59, -85],
      [-60, -62],
      [-61, -85],
      [-120, -85],
      [-180, -85],
      [-180, -90],
    ],
    "CRITICAL-2 pole-cut outer + touching smaller pole-cut hole with identical bbox"
  );

  // CRITICAL-3A: Scaled tolerance in exceedsPolarCapAtMeridian for tiny latSpan (< 1e-9 deg)
  assertOuterBothOrdersAndOrientations(
    [
      [-175, 50],
      [0, 50],
      [175, 50],
      [175, 50 + 5e-10],
      [0, 50 + 5e-10],
      [-175, 50 + 5e-10],
      [-175, 50],
    ],
    [
      [-170, 50 + 2e-10],
      [0, 50],
      [170, 50 + 2e-10],
      [170, 50 + 4e-10],
      [-170, 50 + 4e-10],
      [-170, 50 + 2e-10],
    ],
    "CRITICAL-3A tiny latSpan=5e-10 planar box (0 AM jumps) + touching polar hole"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-175, -50 - 5e-12],
      [0, -50 - 5e-12],
      [175, -50 - 5e-12],
      [175, -50],
      [0, -50],
      [-175, -50],
      [-175, -50 - 5e-12],
    ],
    [
      [-170, -50 - 4e-12],
      [170, -50 - 4e-12],
      [170, -50 - 2e-12],
      [0, -50],
      [-170, -50 - 2e-12],
      [-170, -50 - 4e-12],
    ],
    "CRITICAL-3A South mirror tiny latSpan=5e-12 planar box + touching polar hole"
  );

  // CRITICAL-3B: Multi-touch zigzag touching all 5 hardcoded quantile probe longitudes
  assertOuterBothOrdersAndOrientations(
    [
      [-175, 50],
      [0, 50],
      [175, 50],
      [175, 71],
      [0, 71],
      [-175, 71],
      [-175, 50],
    ],
    [
      [-170, 50],
      [-125, 51],
      [-85, 50],
      [-40, 51],
      [0, 50],
      [40, 51],
      [85, 50],
      [125, 51],
      [170, 50],
      [170, 70],
      [-170, 70],
      [-170, 50],
    ],
    "CRITICAL-3B 5-probe-touching zigzag hole inside planar box [-175..175]x[50..71]"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-175, -71],
      [0, -71],
      [175, -71],
      [175, -50],
      [0, -50],
      [-175, -50],
      [-175, -71],
    ],
    [
      [-170, -70],
      [170, -70],
      [170, -50],
      [125, -51],
      [85, -50],
      [40, -51],
      [0, -50],
      [-40, -51],
      [-85, -50],
      [-125, -51],
      [-170, -50],
      [-170, -70],
    ],
    "CRITICAL-3B South mirror 5-probe-touching zigzag hole inside planar box"
  );

  // MAJOR-1: Unwrapped [0, 360] and [-360, 0] wide planar outer + subdivided touching hole
  assertOuterBothOrdersAndOrientations(
    [
      [10, 50],
      [350, 50],
      [350, 70],
      [10, 70],
      [10, 50],
    ],
    [
      [20, 50],
      [340, 50],
      [340, 65],
      [180, 65],
      [20, 65],
      [20, 50],
    ],
    "MAJOR-1 unwrapped [0, 360] box [10..350]x[50..70] + subdivided touching hole"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [10, 0],
      [350, 0],
      [350, 20],
      [10, 20],
      [10, 0],
    ],
    [
      [20, 0],
      [340, 0],
      [340, 15],
      [180, 15],
      [20, 15],
      [20, 0],
    ],
    "MAJOR-1 equator unwrapped [0, 360] box [10..350]x[0..20] + subdivided touching hole"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [10, -10],
      [350, -10],
      [350, 20],
      [10, 20],
      [10, -10],
    ],
    [
      [20, -10],
      [340, -10],
      [340, 15],
      [180, 15],
      [20, 15],
      [20, -10],
    ],
    "MAJOR-1 cross-equator [0, 360] box [10..350]x[-10..20] + subdivided touching hole"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-350, 50],
      [-10, 50],
      [-10, 70],
      [-350, 70],
      [-350, 50],
    ],
    [
      [-340, 50],
      [-20, 50],
      [-20, 65],
      [-180, 65],
      [-340, 65],
      [-340, 50],
    ],
    "MAJOR-1 unwrapped [-360, 0] mirror box + subdivided touching hole"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [10, 50],
      [350, 50],
      [350, 70],
      [180, 70],
      [10, 70],
      [10, 50],
    ],
    [
      [20, 50],
      [340, 50],
      [340, 65],
      [180, 65],
      [20, 65],
      [20, 50],
    ],
    "MAJOR-1 5-vtx unwrapped [0, 360] box + 5-vtx touching hole (both isPolar)"
  );

  // Blocker 1: Full-lon cylindrical solid-angle continuity (jittered/off-center bands & mixed-frame polar holes)
  const makePolarCircle36 = (lat: number): Position[] => {
    const pts: Position[] = [];
    for (let i = 0; i < 36; i++) {
      pts.push([-180 + i * 10, lat]);
    }
    pts.push(pts[0].slice());
    return pts;
  };
  assertOuterBothOrdersAndOrientations(
    [
      [-180, 10],
      [1e-5, 10],
      [180, 10],
      [180, 85],
      [1e-5, 85],
      [-180, 85],
      [-180, 10],
    ],
    [
      [-180, 30],
      [180, 30],
      [180, 80],
      [-180, 80],
      [-180, 30],
    ],
    "Blocker-1 same-frame 6-vtx jittered full-lon band [10..85] + inner band [30..80]"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-180, 50],
      [50, 50],
      [180, 50],
      [180, 85],
      [-180, 85],
      [-180, 50],
    ],
    [
      [-180, 51],
      [180, 51],
      [180, 84],
      [-180, 84],
      [-180, 51],
    ],
    "Blocker-1 same-frame 5-vtx off-center full-lon band [50..85] + inner band [51..84]"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [0, 10],
      [180.00001, 10],
      [360, 10],
      [360, 85],
      [180.00001, 85],
      [0, 85],
      [0, 10],
    ],
    makePolarCircle36(35),
    "Blocker-1 mixed-frame [0..360] jittered band [10..85] + [-180..180] polar(35)"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [0, 50],
      [230, 50],
      [360, 50],
      [360, 85],
      [0, 85],
      [0, 50],
    ],
    makePolarCircle36(54),
    "Blocker-1 mixed-frame [0..360] off-center band [50..85] + [-180..180] polar(54)"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-180, -90],
      [180, -90],
      [180, -85],
      [1e-5, -85],
      [-180, -85],
      [-180, -90],
    ],
    makePolarCircle36(-86),
    "Blocker-1 pole-cut cap with jittered 180-deg coastline split + interior polar(-86)"
  );

  // Blocker 2: Unwrapped [0, 360] / [-360, 0] geodesic-bulge guard & flat equator cap guard
  assertOuterBothOrdersAndOrientations(
    [
      [60, -10],
      [120, 60],
      [180, 60],
      [240, 60],
      [300, -10],
      [60, -10],
    ],
    [
      [310, -12],
      [50, -12],
      [50, 65],
      [310, 65],
      [310, -12],
    ],
    "Blocker-2 CRITICAL-1 shifted to [0, 360] polar cap + interior AM rectangle"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-300, -10],
      [-240, 60],
      [-180, 60],
      [-120, 60],
      [-60, -10],
      [-300, -10],
    ],
    [
      [-50, -12],
      [-310, -12],
      [-310, 65],
      [-50, 65],
      [-50, -12],
    ],
    "Blocker-2 CRITICAL-1 shifted to [-360, 0] polar cap + interior AM rectangle"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [300, 10],
      [240, -60],
      [180, -60],
      [120, -60],
      [60, 10],
      [300, 10],
    ],
    [
      [310, 12],
      [50, 12],
      [50, -65],
      [310, -65],
      [310, 12],
    ],
    "Blocker-2 CRITICAL-1 South Hemisphere mirror in [0, 360] + interior AM rectangle"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [10, 0],
      [100, 0],
      [190, 0],
      [280, 0],
      [10, 0],
    ],
    [
      [5, 0],
      [95, 60],
      [185, 60],
      [275, 60],
      [355, 0],
      [5, 0],
    ],
    "Blocker-2 flat [0, 360] equator cap (latSpan=0) + touching polar hole"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [10, 0],
      [100, 0],
      [190, 0],
      [280, 0],
      [10, 0],
    ],
    [
      [355, 0],
      [5, 0],
      [5, 60],
      [355, 60],
      [355, 0],
    ],
    "Blocker-2 flat [0, 360] equator cap (latSpan=0) + touching 4-vtx hole"
  );

  // Near-hemispheric polar caps where geodesic bulge flips smaller-cap polarPole across 2*pi
  assertOuterBothOrdersAndOrientations(
    [
      [-281.615, 20.728],
      [-230.808, -45.169],
      [-180, -45.169],
      [-129.192, -45.169],
      [-78.385, 20.728],
      [-281.615, 20.728],
    ],
    [
      [-71.891, 25.021],
      [-288.109, 25.021],
      [-288.109, -53.051],
      [-71.891, -53.051],
      [-71.891, 25.021],
    ],
    "Near-hemispheric [-360, 0] South polar cap (polarPole flipped to +1) + interior AM rect"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-103.933, 17.713],
      [-51.967, -41.94],
      [0, -41.94],
      [51.967, -41.94],
      [103.933, 17.713],
      [-103.933, 17.713],
    ],
    [
      [120.273, 24.451],
      [-120.273, 24.451],
      [-120.273, -55.571],
      [120.273, -55.571],
      [120.273, 24.451],
    ],
    "Near-hemispheric [-180, 180] South polar cap (polarPole flipped to +1) + interior AM rect"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [75, -18],
      [127.5, 43],
      [180, 43],
      [232.5, 43],
      [285, -18],
      [75, -18],
    ],
    [
      [295, -24],
      [65, -24],
      [65, 52],
      [295, 52],
      [295, -24],
    ],
    "Near-hemispheric [0, 360] North polar cap (polarPole flipped to -1) + interior AM rect"
  );

  // Cross-equator unwrapped [-360, 0] and [0, 360] wide planar boxes whose own geodesic exceeds hole's bulge
  assertOuterBothOrdersAndOrientations(
    [
      [-323.345, -11.569],
      [-46.405, -11.569],
      [-46.405, 14.518],
      [-323.345, 14.518],
      [-323.345, -11.569],
    ],
    [
      [-308.45, -7.881],
      [-57.917, -7.881],
      [-57.917, 10.566],
      [-183.184, 10.566],
      [-308.45, 10.566],
      [-308.45, -7.881],
    ],
    "Cross-equator [-360, 0] planar box exceeding subdivided hole's south geodesic bulge"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [22.884, -19.041],
      [314.928, -19.041],
      [314.928, 6.891],
      [22.884, 6.891],
      [22.884, -19.041],
    ],
    [
      [42.187, -15.413],
      [302.893, -15.413],
      [302.893, 6.891],
      [172.54, 6.891],
      [42.187, 6.891],
      [42.187, -15.413],
    ],
    "Cross-equator [0, 360] planar box exceeding top-touching subdivided hole's south geodesic bulge"
  );

  // Audit #113-1: Pole-cut polar holes whose equatorward coastline touches +/-180 (and [0, 360] star)
  assertOuterBothOrdersAndOrientations(
    bulgingNorthCap,
    [
      [-180, 90],
      [180, 90],
      [180, -15],
      [175, 80],
      [120, 80],
      [60, 80],
      [0, 80],
      [-60, 80],
      [-120, 80],
      [-175, 80],
      [-180, -15],
      [-180, 90],
    ],
    "#113-1 disjoint pole-cut hole (0.1135 sr) inside CRITICAL-1 North cap (3.8549 sr)"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [120, 10],
      [60, -60],
      [0, -60],
      [-60, -60],
      [-120, 10],
      [120, 10],
    ],
    [
      [-180, -90],
      [180, -90],
      [180, 15],
      [175, -80],
      [120, -80],
      [60, -80],
      [0, -80],
      [-60, -80],
      [-120, -80],
      [-175, -80],
      [-180, 15],
      [-180, -90],
    ],
    "#113-1 South Pole mirror disjoint pole-cut hole inside bulging South cap"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-180, 65],
      [-150, 65.724],
      [-120, 67.6285],
      [-90, 70.2007],
      [-60, 72.7351],
      [-30, 74.4326],
      [0, 75],
      [30, 74.4326],
      [60, 72.7351],
      [90, 70.2007],
      [120, 67.6285],
      [150, 65.724],
      [-180, 65],
    ],
    [
      [-180, 90],
      [180, 90],
      [180, 65],
      [150, 67.6109],
      [120, 73.1128],
      [90, 79.7765],
      [60, 85.2392],
      [30, 88.1449],
      [0, 89],
      [-30, 88.1449],
      [-60, 85.2392],
      [-90, 79.7765],
      [-120, 73.1128],
      [-150, 67.6109],
      [-180, 65],
      [-180, 90],
    ],
    "#113-1 internally tangent off-pole Arctic circles along +/-180 meridian"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-180, 62],
      [-175, 70],
      [-120, 70],
      [-60, 70],
      [0, 70],
      [60, 70],
      [120, 70],
      [175, 70],
      [-180, 62],
    ],
    [
      [-180, 90],
      [180, 90],
      [180, 62],
      [179, 85],
      [120, 85],
      [60, 85],
      [0, 85],
      [-60, 85],
      [-120, 85],
      [-179, 85],
      [-180, 62],
      [-180, 90],
    ],
    "#113-1 180-deg rotated CRITICAL-2 North cap + touching pole-cut peninsula at +/-180"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [60, 60],
      [180, 60.1],
      [300, 60],
      [60, 60],
    ],
    [
      [0, 90],
      [360, 90],
      [360, 85],
      [300, 60],
      [240, 85],
      [180, 60.1],
      [120, 85],
      [60, 60],
      [0, 85],
      [0, 90],
    ],
    "#113-1 unwrapped [0, 360] 3-vtx North cap + vertex-touching pole-cut star hole"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-180, -90],
      [0, -90],
      [180, -90],
      [180, 90],
      [0, 90],
      [-180, 90],
      [-180, -90],
    ],
    bulgingNorthCap,
    "#113-1 6-vtx full-globe world mask (4*pi) stays outer over bulging polar cap"
  );

  // Audit #113-2: Interior AM holes sharing outer polar cap's vertex latitude inside geodesic bulge
  assertOuterBothOrdersAndOrientations(
    [
      [-105, 20],
      [-52, -40],
      [0, -40],
      [52, -40],
      [105, 20],
      [-105, 20],
    ],
    [
      [120, 20],
      [-120, 20],
      [-120, -55],
      [120, -55],
      [120, 20],
    ],
    "#113-2 [-180, 180] near-hemispheric South cap + interior AM hole with maxLat === outer.bbox[3]"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [105, -20],
      [52, 40],
      [0, 40],
      [-52, 40],
      [-105, -20],
      [105, -20],
    ],
    [
      [120, -20],
      [-120, -20],
      [-120, 55],
      [120, 55],
      [120, -20],
    ],
    "#113-2 [-180, 180] near-hemispheric North cap + interior AM hole with minLat === outer.bbox[1]"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [60, -10],
      [120, 60],
      [180, 60],
      [240, 60],
      [300, -10],
      [60, -10],
    ],
    [
      [310, -10],
      [50, -10],
      [50, 65],
      [310, 65],
      [310, -10],
    ],
    "#113-2 [0, 360] North cap + interior AM hole with minLat === outer.bbox[1]"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [60, -10],
      [120, 60],
      [180, 60],
      [240, 60],
      [300, -10],
      [60, -10],
    ],
    [
      [310, -10],
      [50, -10],
      [50, 62],
      [310, 62],
      [310, -10],
    ],
    "#113-2 [0, 360] North cap + interior AM hole (maxLat <= maxGeoLat) with minLat === outer.bbox[1]"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-60, 10],
      [-120, -60],
      [-180, -60],
      [-240, -60],
      [-300, 10],
      [-60, 10],
    ],
    [
      [-310, 10],
      [-50, 10],
      [-50, -65],
      [-310, -65],
      [-310, 10],
    ],
    "#113-2 [-360, 0] South cap mirror + interior AM hole with maxLat === outer.bbox[3]"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [75, -20],
      [128, 40],
      [180, 40],
      [232, 40],
      [285, -20],
      [75, -20],
    ],
    [
      [300, -20],
      [60, -20],
      [60, 55],
      [300, 55],
      [300, -20],
    ],
    "#113-2 [0, 360] near-hemispheric North cap + interior AM hole with minLat === outer.bbox[1]"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [10, -20],
      [350, -20],
      [350, 10],
      [10, 10],
      [10, -20],
    ],
    [
      [20, -15],
      [180, -15],
      [340, -15],
      [340, 10],
      [20, 10],
      [20, -15],
    ],
    "#113-2 guard: cross-equator [0, 360] planar box + top-touching subdivided rectangular hole"
  );

  // L2P-AUDIT-1: Near-pole / Web-Mercator-clipped concave seam-cut polar collars & touching stars
  const makeNorthCollar = (topLat: number): Position[] => [
    [-180, topLat],
    [180, topLat],
    [180, -15],
    [175, 80],
    [120, 80],
    [60, 80],
    [0, 80],
    [-60, 80],
    [-120, 80],
    [-175, 80],
    [-180, -15],
    [-180, topLat],
  ];
  for (const topLat of [85.0511287798, 89.9, 89.999999]) {
    assertOuterBothOrdersAndOrientations(
      bulgingNorthCap,
      makeNorthCollar(topLat),
      `L2P-AUDIT-1 North collar clipped at ${topLat} stays hole inside bulgingNorthCap`
    );
  }
  const bulgingSouthCapAudit: Position[] = [
    [120, 10],
    [60, -60],
    [0, -60],
    [-60, -60],
    [-120, 10],
    [120, 10],
  ];
  const makeSouthCollar = (botLat: number): Position[] => [
    [-180, botLat],
    [180, botLat],
    [180, 15],
    [175, -80],
    [120, -80],
    [60, -80],
    [0, -80],
    [-60, -80],
    [-120, -80],
    [-175, -80],
    [-180, 15],
    [-180, botLat],
  ];
  for (const botLat of [-85.0511287798, -89.9, -89.999999]) {
    assertOuterBothOrdersAndOrientations(
      bulgingSouthCapAudit,
      makeSouthCollar(botLat),
      `L2P-AUDIT-1 South collar clipped at ${botLat} stays hole inside bulging South cap`
    );
  }
  const offPoleArcticOuter: Position[] = [
    [-180, 65],
    [-150, 65.724],
    [-120, 67.6285],
    [-90, 70.2007],
    [-60, 72.7351],
    [-30, 74.4326],
    [0, 75],
    [30, 74.4326],
    [60, 72.7351],
    [90, 70.2007],
    [120, 67.6285],
    [150, 65.724],
    [-180, 65],
  ];
  for (const topLat of [89.5, 89.9, 89.999999]) {
    assertOuterBothOrdersAndOrientations(
      offPoleArcticOuter,
      [
        [-180, topLat],
        [180, topLat],
        [180, 65],
        [150, 67.6109],
        [120, 73.1128],
        [90, 79.7765],
        [60, 85.2392],
        [30, 88.1449],
        [0, 89],
        [-30, 88.1449],
        [-60, 85.2392],
        [-90, 79.7765],
        [-120, 73.1128],
        [-150, 67.6109],
        [-180, 65],
        [-180, topLat],
      ],
      `L2P-AUDIT-1 off-pole Arctic circles collar clipped at ${topLat}`
    );
  }
  assertOuterBothOrdersAndOrientations(
    [
      [-180, 62],
      [-175, 70],
      [-120, 70],
      [-60, 70],
      [0, 70],
      [60, 70],
      [120, 70],
      [175, 70],
      [-180, 62],
    ],
    [
      [-180, 89.9],
      [180, 89.9],
      [180, 62],
      [179, 85],
      [120, 85],
      [60, 85],
      [0, 85],
      [-60, 85],
      [-120, 85],
      [-179, 85],
      [-180, 62],
      [-180, 89.9],
    ],
    "L2P-AUDIT-1 180-deg rotated CRITICAL-2 peninsula collar clipped at 89.9"
  );
  const starCap360: Position[] = [
    [60, 60],
    [180, 60.1],
    [300, 60],
    [60, 60],
  ];
  for (const topLat of [86, 89.9, 89.999999]) {
    assertOuterBothOrdersAndOrientations(
      starCap360,
      [
        [0, topLat],
        [360, topLat],
        [360, 85],
        [300, 60],
        [240, 85],
        [180, 60.1],
        [120, 85],
        [60, 60],
        [0, 85],
        [0, topLat],
      ],
      `L2P-AUDIT-1 [0, 360] 3-vtx North cap + vertex-touching star collar at ${topLat}`
    );
  }
  assertOuterBothOrdersAndOrientations(
    [
      [-180, 60],
      [-60, 60.1],
      [60, 60],
      [-180, 60],
    ],
    [
      [-180, 89.9],
      [180, 89.9],
      [180, 60],
      [120, 75],
      [60, 60],
      [0, 75],
      [-60, 60.1],
      [-120, 75],
      [-180, 60],
      [-180, 89.9],
    ],
    "L2P-AUDIT-1 [-180, 180] tight 75-deg bay collar at 89.9 uses exact Eriksson solid angle"
  );
  assertOuterBothOrdersAndOrientations(
    starCap360,
    [
      [0, 89.9],
      [360, 89.9],
      [360, 85],
      [300, 60],
      [270, 85],
      [240, 60.05],
      [210, 85],
      [180, 60.1],
      [150, 85],
      [120, 60.05],
      [90, 85],
      [60, 60],
      [0, 85],
      [0, 89.9],
    ],
    "L2P-AUDIT-1 [0, 360] star collar touching all vertices AND edge midpoints"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-180, 60],
      [180, 60],
      [180, 85],
      [-180, 85],
      [-180, 60],
    ],
    [
      [-180, 89.9],
      [180, 89.9],
      [180, 55],
      [175, 88],
      [120, 88],
      [60, 88],
      [0, 88],
      [-60, 88],
      [-120, 88],
      [-175, 88],
      [-180, 55],
      [-180, 89.9],
    ],
    "L2P-AUDIT-1 genuine full-lon band [60..85] stays outer over concave collar dipping to 55 at +/-180"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-180, -85],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85],
    ],
    bulgingNorthCap,
    "L2P-AUDIT-1 guard: genuine Web-Mercator-like world mask [-85..85] stays outer over bulgingNorthCap"
  );

  // L2P-AUDIT-2: Slanted, chamfered, and jittered wide [0, 360] / [-360, 0] cross-equator rings
  const auditGuardHole: Position[] = [
    [20, -15],
    [180, -15],
    [340, -15],
    [340, 10],
    [20, 10],
    [20, -15],
  ];
  const auditTrapOuter: Position[] = [
    [10, -20],
    [350, -20],
    [345, 10],
    [15, 10],
    [10, -20],
  ];
  assertOuterBothOrdersAndOrientations(
    auditTrapOuter,
    auditGuardHole,
    "L2P-AUDIT-2 [0, 360] trapezoid outer + top-touching subdivided hole"
  );
  assertOuterBothOrdersAndOrientations(
    auditTrapOuter.map(([x, y]) => [x - 360, y]),
    auditGuardHole.map(([x, y]) => [x - 360, y]),
    "L2P-AUDIT-2 [-360, 0] mirror trapezoid outer + top-touching subdivided hole"
  );
  const auditChamferOuter: Position[] = [
    [12, -20],
    [348, -20],
    [350, -18],
    [350, 8],
    [348, 10],
    [12, 10],
    [10, 8],
    [10, -18],
    [12, -20],
  ];
  assertOuterBothOrdersAndOrientations(
    auditChamferOuter,
    auditGuardHole,
    "L2P-AUDIT-2 [0, 360] chamfered box outer + top-touching subdivided hole"
  );
  assertOuterBothOrdersAndOrientations(
    auditChamferOuter.map(([x, y]) => [x - 360, y]),
    auditGuardHole.map(([x, y]) => [x - 360, y]),
    "L2P-AUDIT-2 [-360, 0] mirror chamfered box outer + top-touching subdivided hole"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [10, -20],
      [350, -20],
      [350, 10],
      [10, 10],
      [10, -20],
    ],
    [
      [25, -15],
      [180, -15],
      [335, -15],
      [340, 10],
      [20, 10],
      [25, -15],
    ],
    "L2P-AUDIT-2 [0, 360] rectangular outer + trapezoidal top-touching hole"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [10, -20],
      [350, -20],
      [350, 10],
      [10, 10],
      [10, -20],
    ],
    [
      [180, -15],
      [340, 10],
      [20, 10],
      [180, -15],
    ],
    "L2P-AUDIT-2 [0, 360] rectangular outer + triangular top-touching hole"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [10, -10],
      [350, -10],
      [345, 20],
      [15, 20],
      [10, -10],
    ],
    [
      [20, -10],
      [340, -10],
      [340, 15],
      [180, 15],
      [20, 15],
      [20, -10],
    ],
    "L2P-AUDIT-2 [0, 360] bottom-touching trapezoid outer + subdivided hole"
  );
  for (const jit of [1e-10, 1e-9, 1e-6, 1e-3, 1]) {
    assertOuterBothOrdersAndOrientations(
      [
        [10, -20],
        [350, -20],
        [350, 10],
        [10 + jit, 10],
        [10, -20],
      ],
      auditGuardHole,
      `L2P-AUDIT-2 [0, 360] corner x-jitter=${jit} has no 1e-9 cliff`
    );
  }
  for (const dy of [1e-10, 1e-9, 1e-6, 0.2, 0.5]) {
    assertOuterBothOrdersAndOrientations(
      [
        [10, -20],
        [350, -20],
        [350, 10 + dy],
        [10, 10 + dy],
        [10, -20],
      ],
      auditGuardHole,
      `L2P-AUDIT-2 [0, 360] top-edge y-offset=${dy} has no 1e-9 cliff`
    );
  }
  assertOuterBothOrdersAndOrientations(
    [
      [60, -10],
      [60, 60],
      [180, 60],
      [300, 60],
      [300, -10],
      [60, -10],
    ],
    [
      [310, -10],
      [50, -10],
      [50, 65],
      [310, 65],
      [310, -10],
    ],
    "L2P-AUDIT-2 [0, 360] 5-vtx rect North polar cap (span 240 <= 270) stays outer over AM hole"
  );

  // L2P-133-1: Top-midpoint-split and asymmetrically split constant-latitude polar collars
  const l2p133Cap60: Position[] = [
    [-180, 60],
    [-60, 60.1],
    [60, 60],
    [-180, 60],
  ];
  const makeL2p133Collar1 = (topPts: Position[]): Position[] => [
    ...topPts,
    [180, 60],
    [120, 75],
    [60, 60],
    [0, 75],
    [-60, 60.1],
    [-120, 75],
    [-180, 60],
    topPts[0].slice(),
  ];
  const mirrorLat = (ring: Position[]): Position[] =>
    ring.map(([x, y]) => [x, -y]);
  for (const topLat of [85.0511287798, 89.5, 89.9, 89.999999]) {
    assertOuterBothOrdersAndOrientations(
      l2p133Cap60,
      makeL2p133Collar1([
        [-180, topLat],
        [0, topLat],
        [180, topLat],
      ]),
      `L2P-133-1 vertex-touching cap60 + midpoint-split collar at ${topLat}`
    );
  }
  for (const topLat of [85.0511287798, 89.9]) {
    const midCollar = makeL2p133Collar1([
      [-180, topLat],
      [0, topLat],
      [180, topLat],
    ]);
    assertOuterBothOrdersAndOrientations(
      mirrorLat(l2p133Cap60),
      mirrorLat(midCollar),
      `L2P-133-1 South mirror cap-60 + midpoint-split collar at -${topLat}`
    );
    for (const splitLon of [10, -10]) {
      assertOuterBothOrdersAndOrientations(
        l2p133Cap60,
        makeL2p133Collar1([
          [-180, topLat],
          [splitLon, topLat],
          [180, topLat],
        ]),
        `L2P-133-1 cap60 + asymmetric split [${splitLon}, ${topLat}] collar`
      );
    }
  }
  assertOuterBothOrdersAndOrientations(
    l2p133Cap60,
    makeL2p133Collar1([
      [-180, 89.9],
      [0, 89.9],
      [90, 89.9],
      [180, 89.9],
    ]),
    "L2P-133-1 cap60 + 180+90+90 split collar at 89.9"
  );

  const l2p133Outer2: Position[] = [
    [120, -10],
    [60, 60],
    [0, 60],
    [-60, 60],
    [-120, -10],
    [120, -10],
  ];
  const makeL2p133Collar2 = (topPts: Position[]): Position[] => [
    ...topPts,
    [180, -18],
    [120, -8],
    [60, 65],
    [0, 65],
    [-60, 65],
    [-120, -8],
    [-180, -18],
    topPts[0].slice(),
  ];
  for (const topLat of [85.0511287798, 89.5, 89.9, 89.999999]) {
    assertOuterBothOrdersAndOrientations(
      l2p133Outer2,
      makeL2p133Collar2([
        [-180, topLat],
        [0, topLat],
        [180, topLat],
      ]),
      `L2P-133-1 strictly interior +2deg collar split at [0, ${topLat}]`
    );
  }
  for (const topLat of [85.0511287798, 89.9]) {
    assertOuterBothOrdersAndOrientations(
      mirrorLat(l2p133Outer2),
      mirrorLat(
        makeL2p133Collar2([
          [-180, topLat],
          [0, topLat],
          [180, topLat],
        ])
      ),
      `L2P-133-1 South mirror strictly interior collar split at [0, -${topLat}]`
    );
  }
  for (const splitLon of [10, -10]) {
    assertOuterBothOrdersAndOrientations(
      l2p133Outer2,
      makeL2p133Collar2([
        [-180, 89.9],
        [splitLon, 89.9],
        [180, 89.9],
      ]),
      `L2P-133-1 strictly interior collar split at [${splitLon}, 89.9]`
    );
  }

  const l2p133Cap30: Position[] = [
    [-180, 30],
    [-60, 30.1],
    [60, 30],
    [-180, 30],
  ];
  for (const bayLat of [50, 52, 55]) {
    assertOuterBothOrdersAndOrientations(
      l2p133Cap30,
      [
        [-180, 89.9],
        [0, 89.9],
        [180, 89.9],
        [180, 30],
        [120, bayLat],
        [60, 30],
        [0, bayLat],
        [-60, 30.1],
        [-120, bayLat],
        [-180, 30],
        [-180, 89.9],
      ],
      `L2P-133-1 mid-lat cap30 + midpoint-split collar bayLat=${bayLat}`
    );
  }
  assertOuterBothOrdersAndOrientations(
    l2p133Cap60.map(([x, y]) => [x + 180, y]),
    makeL2p133Collar1([
      [-180, 89.9],
      [0, 89.9],
      [180, 89.9],
    ]).map(([x, y]) => [x + 180, y]),
    "L2P-133-1 [0, 360] cap60 + midpoint-split [180, 89.9] collar"
  );
  assertOuterBothOrdersAndOrientations(
    l2p133Cap60,
    [
      [-180, 89.9],
      [0, 89.9],
      [180, 89.9],
      [180, 60.5],
      [60, 60.5],
      [-60, 60.5],
      [-180, 60.5],
      [-180, 89.9],
    ],
    "L2P-133-1 guard: flat 3x120 geodesic bay stays Eriksson inside cap60 with split top"
  );
  for (const sx of [179.99999, 180.00001]) {
    assertOuterBothOrdersAndOrientations(
      [
        [0, -90],
        [360, -90],
        [360, -85],
        [sx, -85],
        [0, -85],
        [0, -90],
      ],
      makePolarCircle36(-86),
      `L2P-133-1 guard: mixed-frame [0, 360] pole-cut South cap split at ${sx} stays cylindrical outer`
    );
  }

  // #155-A: Seam-wall partitioning keeps sloped, jittered, cliff, and cove pole-cut coastlines consistent
  const outerSlope155: Position[] = [
    [-180, -90],
    [180, -90],
    [180, -60],
    [90, -60],
    [0, -60.5],
    [-180, -60],
    [-180, -90],
  ];
  assertOuterBothOrdersAndOrientations(
    outerSlope155,
    makePolarCircle36(-62),
    "L2P-155-A sloped pole-cut South coastline stays outer over polarCircle36(-62)"
  );
  assertOuterBothOrdersAndOrientations(
    mirrorLat(outerSlope155),
    makePolarCircle36(62),
    "L2P-155-A sloped pole-cut North coastline stays outer over polarCircle36(62)"
  );
  assertOuterBothOrdersAndOrientations(
    outerSlope155.map(([x, y]) => [x + 180, y]),
    makePolarCircle36(-62).map(([x, y]) => [x + 180, y]),
    "L2P-155-A [0, 360] sloped pole-cut South coastline stays outer"
  );
  const outerJitter155: Position[] = [
    [-180, -90],
    [180, -90],
    [180, -65],
    [170, -65],
    [0, -65.00000001],
    [-180, -65],
    [-180, -90],
  ];
  assertOuterBothOrdersAndOrientations(
    outerJitter155,
    makePolarCircle36(-70),
    "L2P-155-A 1e-8 jittered pole-cut South coastline stays outer over polarCircle36(-70)"
  );
  assertOuterBothOrdersAndOrientations(
    mirrorLat(outerJitter155),
    makePolarCircle36(70),
    "L2P-155-A 1e-8 jittered pole-cut North coastline stays outer over polarCircle36(70)"
  );
  const outerGuard155: Position[] = [
    [0, -90],
    [360, -90],
    [360, -85],
    [179.99999, -85.00000001],
    [0, -85],
    [0, -90],
  ];
  assertOuterBothOrdersAndOrientations(
    outerGuard155,
    makePolarCircle36(-86),
    "L2P-155-A mixed-frame [0, 360] 1e-8 jittered South guard stays outer"
  );
  assertOuterBothOrdersAndOrientations(
    mirrorLat(outerGuard155),
    makePolarCircle36(86),
    "L2P-155-A mixed-frame [0, 360] 1e-8 jittered North guard stays outer"
  );
  // Mid-coastline meridian cliff (non-seam vertical edge at lon=0) and cove zigzag
  assertOuterBothOrdersAndOrientations(
    [
      [-180, -90],
      [180, -90],
      [180, -60],
      [0, -60],
      [0, -64],
      [-10, -64],
      [-180, -64],
      [-180, -90],
    ],
    makePolarCircle36(-66),
    "L2P-155-A non-seam meridian cliff mid-coastline stays cylindrical outer"
  );
  const coveWide155: Position[] = [
    [-180, -90],
    [180, -90],
    [180, -60],
    [0, -60.5],
    [10, -66],
    [-15, -67],
    [-180, -60],
    [-180, -90],
  ];
  assertOuterBothOrdersAndOrientations(
    coveWide155,
    makePolarCircle36(-68),
    "L2P-155-A re-entrant cove zigzag wide-edge South coastline stays outer"
  );
  assertOuterBothOrdersAndOrientations(
    mirrorLat(coveWide155).map(([x, y]) => [x + 180, y]),
    makePolarCircle36(68).map(([x, y]) => [x + 180, y]),
    "L2P-155-A [0, 360] re-entrant cove zigzag wide-edge North coastline stays outer"
  );
  // Collinear seam-wall vertices, duplicate seam-wall vertices, and tiny wall jitter
  assertOuterBothOrdersAndOrientations(
    [
      [-180, -90],
      [180, -90],
      [180, -80],
      [180, -70],
      [180, -60],
      [90, -60],
      [0, -60.5],
      [-180, -60],
      [-180, -75],
      [-180, -90],
    ],
    makePolarCircle36(-62),
    "L2P-155-A collinear seam-wall vertices on sloped coastline stay outer"
  );
  assertOuterBothOrdersAndOrientations(
    l2p133Cap60,
    [
      [-180, 89.9],
      [0, 89.9],
      [180, 89.9],
      [180, 89.9],
      [180, 75],
      [180, 60.5],
      [60, 60.5],
      [0, 89.9999999999],
      [0, 89.9999999999],
      [-60, 60.5],
      [-180, 60.5],
      [-180, 75],
      [-180, 89.9],
    ],
    "L2P-155-A collinear/duplicate seam walls and pole duplicate keep geodesic collar inner"
  );
  assertOuterBothOrdersAndOrientations(
    [
      [-180, -90],
      [180, -90],
      [180 - 5e-10, -60],
      [90, -60],
      [0, -60.5],
      [-180 + 5e-10, -60],
      [-180, -90],
    ],
    makePolarCircle36(-62),
    "L2P-155-A 5e-10 seam-wall longitude jitter preserves sloped coastline outer"
  );
  // Micro-wall and no-seam-wall triangle collars (N and S)
  const microTriN: Position[] = [
    [-180, 89.9],
    [180, 89.9],
    [180, 89.899999],
    [0, 60],
    [-180, 89.899999],
    [-180, 89.9],
  ];
  assertOuterBothOrdersAndOrientations(
    microTriN,
    makePolarCircle36(82),
    "L2P-155-A micro-wall triangle collar stays outer over polarCircle36(82)"
  );
  const noWallTriN: Position[] = [
    [-180, 89.9],
    [180, 89.9],
    [0, 60],
    [-180, 89.9],
  ];
  assertOuterBothOrdersAndOrientations(
    makePolarCircle36(60),
    noWallTriN,
    "L2P-155-A no-seam-wall North triangle collar stays inner inside polarCircle36(60)"
  );
  assertOuterBothOrdersAndOrientations(
    makePolarCircle36(-60),
    mirrorLat(noWallTriN),
    "L2P-155-A no-seam-wall South triangle collar stays inner inside polarCircle36(-60)"
  );

  t.end();
});
