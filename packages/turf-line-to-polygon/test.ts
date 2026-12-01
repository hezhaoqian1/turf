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
