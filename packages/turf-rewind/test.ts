import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import {
  polygon,
  lineString,
  featureCollection,
  geometryCollection,
} from "@turf/helpers";
import { rewind } from "./index.js";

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
// fixtures = fixtures.filter(fixture => fixture.name === 'polygon-clockwise');

test("turf-rewind", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    const { reverse } = geojson.properties || {};
    const results = rewind(geojson, reverse);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEqual(results, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

test("turf-buffer - Support Geometry Objects", (t) => {
  const line = lineString([
    [11, 0],
    [22, 4],
    [31, 0],
    [31, 11],
  ]);
  const poly = polygon([
    [
      [11, 0],
      [22, 4],
      [31, 0],
      [31, 11],
      [21, 15],
      [11, 11],
      [11, 0],
    ],
  ]);
  const gc = geometryCollection([poly.geometry, line.geometry]);
  const fc = featureCollection([poly, line]);

  t.assert(rewind(line.geometry), "support LineString Geometry");
  t.assert(rewind(poly.geometry), "support Polygon Geometry");
  t.assert(rewind(fc), "support Feature Collection");
  t.assert(rewind(gc), "support Geometry Collection");
  t.end();
});

test("turf-buffer - Prevent Input Mutation", (t) => {
  const line = lineString([
    [11, 0],
    [22, 4],
    [31, 0],
    [31, 11],
  ]);
  const poly = polygon([
    [
      [11, 0],
      [22, 4],
      [31, 0],
      [31, 11],
      [21, 15],
      [11, 11],
      [11, 0],
    ],
  ]);
  const beforePoly = JSON.parse(JSON.stringify(poly));
  const beforeLine = JSON.parse(JSON.stringify(line));
  rewind(poly);
  rewind(line);

  t.deepEqual(poly, beforePoly, "poly should not mutate");
  t.deepEqual(line, beforeLine, "line should not mutate");
  t.end();
});

test("turf-rewind -- antimeridian & polar rings (REWIND-1)", (t) => {
  const amCCW = [
    [170, 0],
    [-170, 0],
    [-170, 10],
    [170, 10],
    [170, 0],
  ];
  const amCW = [...amCCW].reverse();

  t.deepEqual(
    rewind(polygon([amCCW])),
    polygon([amCCW]),
    "CCW antimeridian polygon preserved"
  );
  t.deepEqual(
    rewind(polygon([amCW])),
    polygon([amCCW]),
    "CW antimeridian polygon rewound to CCW"
  );
  t.deepEqual(
    rewind(polygon([amCCW]), { reverse: true }),
    polygon([amCW]),
    "reverse:true rewinds antimeridian polygon to CW"
  );

  // Holed antimeridian polygon
  const amOuterCCW = [
    [165, -10],
    [-165, -10],
    [-165, 10],
    [165, 10],
    [165, -10],
  ];
  const amHoleCW = [
    [175, -4],
    [175, 4],
    [-175, 4],
    [-175, -4],
    [175, -4],
  ];
  t.deepEqual(
    rewind(polygon([amOuterCCW, amHoleCW])),
    polygon([amOuterCCW, amHoleCW]),
    "holed antimeridian polygon keeps RFC 7946 winding"
  );
  t.deepEqual(
    rewind(polygon([[...amOuterCCW].reverse(), [...amHoleCW].reverse()])),
    polygon([amOuterCCW, amHoleCW]),
    "inverted holed antimeridian polygon fixed to RFC 7946"
  );

  // Symmetric CW North Pole cap & asymmetric CCW North Pole cap
  const northCW = [
    [0, 80],
    [-90, 80],
    [180, 80],
    [90, 80],
    [0, 80],
  ];
  const northCCW = [...northCW].reverse();
  t.deepEqual(
    rewind(polygon([northCW])),
    polygon([northCCW]),
    "CW North Pole cap rewound to CCW"
  );

  const northAsymCCW = [
    [0, 80],
    [90, 82],
    [180, 80],
    [-90, 78],
    [0, 80],
  ];
  t.deepEqual(
    rewind(polygon([northAsymCCW])),
    polygon([northAsymCCW]),
    "asymmetric CCW North Pole cap preserved"
  );

  // Antarctica CCW & CW
  const southCCW = [
    [0, -80],
    [-90, -80],
    [180, -80],
    [90, -80],
    [0, -80],
  ];
  const southCW = [...southCCW].reverse();
  t.deepEqual(
    rewind(polygon([southCCW])),
    polygon([southCCW]),
    "Antarctica CCW preserved"
  );
  t.deepEqual(
    rewind(polygon([southCW])),
    polygon([southCCW]),
    "Antarctica CW rewound to CCW"
  );

  // Polar holed annuli (North & South)
  const nOuterCCW = [
    [0, 75],
    [90, 75],
    [180, 75],
    [-90, 75],
    [0, 75],
  ];
  const nHoleCW = [
    [0, 85],
    [-90, 85],
    [180, 85],
    [90, 85],
    [0, 85],
  ];
  const sOuterCCW = [
    [0, -75],
    [-90, -75],
    [180, -75],
    [90, -75],
    [0, -75],
  ];
  const sHoleCW = [
    [0, -85],
    [90, -85],
    [180, -85],
    [-90, -85],
    [0, -85],
  ];
  const nAnnulus = rewind(
    polygon([[...nOuterCCW].reverse(), [...nHoleCW].reverse()])
  );
  const sAnnulus = rewind(
    polygon([[...sOuterCCW].reverse(), [...sHoleCW].reverse()])
  );
  t.deepEqual(
    nAnnulus,
    polygon([nOuterCCW, nHoleCW]),
    "North polar annulus normalized to RFC 7946"
  );
  t.deepEqual(
    sAnnulus,
    polygon([sOuterCCW, sHoleCW]),
    "South polar annulus normalized to RFC 7946"
  );
  t.deepEqual(
    rewind(nAnnulus),
    nAnnulus,
    "North polar annulus rewind idempotent"
  );
  t.deepEqual(
    rewind(sAnnulus),
    sAnnulus,
    "South polar annulus rewind idempotent"
  );

  t.end();
});

test("turf-rewind -- float64 cancellation precision (REWIND-2)", (t) => {
  const thinCCW = [
    [150.4, 55.7],
    [160.1, 54.730000000000004],
    [153.31, 55.40900000000001],
    [150.4, 55.7],
  ];
  const thinCW = [
    [143.63, 81.21],
    [152.32999999999998, 83.82],
    [146.24, 81.99299999999998],
    [143.63, 81.21],
  ];

  t.deepEqual(
    rewind(polygon([thinCCW])),
    polygon([thinCCW]),
    "thin CCW triangle at lat 55.7 preserved CCW"
  );
  t.deepEqual(
    rewind(polygon([thinCW])),
    polygon([[...thinCW].reverse()]),
    "thin CW triangle at lat 81.21 rewound to CCW"
  );

  // Thin CW ring as a hole inside a CCW outer ring stays CW
  const outerBox = [
    [140, 80],
    [160, 80],
    [160, 85],
    [140, 85],
    [140, 80],
  ];
  t.deepEqual(
    rewind(polygon([outerBox, thinCW])),
    polygon([outerBox, thinCW]),
    "thin CW hole at lat 81.21 preserved CW"
  );

  t.end();
});

test("turf-rewind -- open LineString & MultiLineString translation invariance (REWIND-3)", (t) => {
  const arcAt = (y: number) => [
    [0, y],
    [10, y],
    [10, y + 10],
    [5, y + 10],
  ];
  for (const y of [-30, 0, 30]) {
    const ls = lineString(arcAt(y));
    const expectedCW = [...arcAt(y)].reverse();
    t.deepEqual(
      rewind(ls),
      lineString(expectedCW),
      `open CCW LineString rewound to CW at y=${y}`
    );
    t.deepEqual(
      rewind(ls, { reverse: true }),
      lineString(arcAt(y)),
      `open CCW LineString kept CCW with reverse:true at y=${y}`
    );
  }

  const mls = {
    type: "MultiLineString" as const,
    coordinates: [arcAt(-30), arcAt(30)],
  };
  t.deepEqual(
    rewind(mls),
    {
      type: "MultiLineString",
      coordinates: [[...arcAt(-30)].reverse(), [...arcAt(30)].reverse()],
    },
    "MultiLineString open arcs rewound identically across hemispheres"
  );
  t.end();
});

test("turf-rewind -- reverse option across geometry types & 3D coords (REWIND-4)", (t) => {
  const outerCCW = [
    [0, 0, 10],
    [10, 0, 20],
    [10, 10, 30],
    [0, 10, 40],
    [0, 0, 10],
  ];
  const holeCW = [
    [2, 2, 1],
    [2, 8, 2],
    [8, 8, 3],
    [8, 2, 4],
    [2, 2, 1],
  ];
  const holed = polygon([outerCCW, holeCW]);
  const revHoled = rewind(holed, { reverse: true });
  t.deepEqual(
    revHoled,
    polygon([[...outerCCW].reverse(), [...holeCW].reverse()]),
    "reverse:true flips Polygon outer to CW and hole to CCW while preserving Z"
  );

  const mp = {
    type: "MultiPolygon" as const,
    coordinates: [[outerCCW, holeCW]],
  };
  t.deepEqual(
    rewind(mp, { reverse: true }),
    {
      type: "MultiPolygon",
      coordinates: [[[...outerCCW].reverse(), [...holeCW].reverse()]],
    },
    "reverse:true flips MultiPolygon"
  );

  const fc = featureCollection([holed]);
  const revFc = rewind(fc, { reverse: true });
  t.deepEqual(
    revFc,
    featureCollection([
      polygon([[...outerCCW].reverse(), [...holeCW].reverse()]),
    ]),
    "reverse:true flips FeatureCollection"
  );

  const gc = geometryCollection([holed.geometry]);
  const revGc = rewind(gc, { reverse: true });
  t.deepEqual(
    revGc,
    geometryCollection([
      polygon([[...outerCCW].reverse(), [...holeCW].reverse()]).geometry,
    ]),
    "reverse:true flips GeometryCollection"
  );

  t.end();
});

test("turf-rewind -- null, empty, nested GC, metadata & mutate contract (REWIND-4)", (t) => {
  // Feature(null) and FeatureCollection containing Feature(null)
  const nullFeat = {
    type: "Feature" as const,
    id: "f-null",
    properties: { keep: true },
    geometry: null,
  };
  const outNullFeat = rewind(nullFeat);
  t.notEqual(outNullFeat, nullFeat, "Feature(null) cloned when mutate:false");
  t.deepEqual(outNullFeat, nullFeat, "Feature(null) preserved cleanly");

  const fcWithNull = {
    type: "FeatureCollection" as const,
    bbox: [0, 0, 10, 10] as [number, number, number, number],
    id: "fc-1",
    name: "custom-foreign-member",
    features: [
      nullFeat,
      polygon([
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [1, 0],
          [0, 0],
        ],
      ]),
    ],
  };

  const outFcCopy = rewind(fcWithNull, { mutate: false }) as typeof fcWithNull;
  t.notEqual(outFcCopy, fcWithNull, "FC cloned when mutate:false");
  t.deepEqual(outFcCopy.bbox, [0, 0, 10, 10], "FC bbox preserved (copy)");
  t.notEqual(outFcCopy.bbox, fcWithNull.bbox, "FC bbox array cloned");
  t.equal(outFcCopy.id, "fc-1", "FC id preserved (copy)");
  t.equal(
    outFcCopy.name,
    "custom-foreign-member",
    "FC foreign member preserved (copy)"
  );
  t.equal(outFcCopy.features[0].geometry, null, "FC Feature(null) preserved");

  const outFcMut = rewind(fcWithNull, { mutate: true }) as typeof fcWithNull;
  t.equal(outFcMut, fcWithNull, "FC mutate:true returns exact same reference");
  t.deepEqual(outFcMut.bbox, [0, 0, 10, 10], "FC bbox preserved (mutate)");
  t.equal(outFcMut.id, "fc-1", "FC id preserved (mutate)");
  t.equal(
    outFcMut.name,
    "custom-foreign-member",
    "FC foreign member preserved (mutate)"
  );

  // Arbitrarily nested GeometryCollection (depth 5) containing null
  const cwPolyGeom = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [0, 2],
        [2, 2],
        [2, 0],
        [0, 0],
      ],
    ],
  };
  const expectedCCWGeom = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [2, 0],
        [2, 2],
        [0, 2],
        [0, 0],
      ],
    ],
  };
  const nestedGC = {
    type: "GeometryCollection" as const,
    bbox: [0, 0, 2, 2] as [number, number, number, number],
    geometries: [
      null,
      {
        type: "GeometryCollection" as const,
        geometries: [
          {
            type: "GeometryCollection" as const,
            geometries: [
              {
                type: "GeometryCollection" as const,
                geometries: [
                  {
                    type: "GeometryCollection" as const,
                    geometries: [null, cwPolyGeom],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  const outNestedGC = rewind(
    nestedGC as unknown as Parameters<typeof rewind>[0]
  ) as typeof nestedGC;
  t.notEqual(outNestedGC, nestedGC, "nested GC with null cloned");
  t.deepEqual(outNestedGC.bbox, [0, 0, 2, 2], "nested GC bbox preserved");
  t.equal(outNestedGC.geometries[0], null, "nested GC top null preserved");
  const leaf = (
    outNestedGC.geometries[1] as {
      geometries: [
        { geometries: [{ geometries: [{ geometries: [null, unknown] }] }] },
      ];
    }
  ).geometries[0].geometries[0].geometries[0].geometries[1];
  t.deepEqual(leaf, expectedCCWGeom, "depth-5 nested GC polygon rewound");

  // Empty coordinate containers noop cleanly
  const emptyGeoms = [
    { type: "Polygon" as const, coordinates: [] },
    { type: "Polygon" as const, coordinates: [[]] },
    { type: "MultiPolygon" as const, coordinates: [] },
    { type: "MultiPolygon" as const, coordinates: [[]] },
    { type: "LineString" as const, coordinates: [] },
    { type: "MultiLineString" as const, coordinates: [[]] },
    { type: "Point" as const, coordinates: [] },
    { type: "MultiPoint" as const, coordinates: [] },
  ];
  for (const g of emptyGeoms) {
    t.deepEqual(rewind(g), g, `empty ${g.type} is a clean noop`);
  }

  // Bare Point & MultiPoint MUST clone when mutate:false
  const pt = { type: "Point" as const, coordinates: [1, 2] };
  const mp = {
    type: "MultiPoint" as const,
    coordinates: [
      [1, 2],
      [3, 4],
    ],
  };
  const outPt = rewind(pt, { mutate: false }) as typeof pt;
  const outMp = rewind(mp, { mutate: false }) as typeof mp;
  t.notEqual(outPt, pt, "bare Point cloned on mutate:false");
  t.notEqual(
    outPt.coordinates,
    pt.coordinates,
    "bare Point coordinates cloned on mutate:false"
  );
  t.notEqual(outMp, mp, "bare MultiPoint cloned on mutate:false");
  t.notEqual(
    outMp.coordinates,
    mp.coordinates,
    "bare MultiPoint coordinates cloned on mutate:false"
  );
  t.equal(
    rewind(pt, { mutate: true }),
    pt,
    "bare Point returns same ref on mutate:true"
  );

  t.end();
});

test("turf-rewind -- validation & no pre-mutation on error (REWIND-4)", (t) => {
  const validPoly = polygon([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
    ],
  ]);
  const asGeo = (v: unknown) => v as Parameters<typeof rewind>[0];
  const asOpt = (v: unknown) => v as Parameters<typeof rewind>[1];

  // options === undefined still works
  t.deepEqual(rewind(validPoly, undefined), validPoly, "options undefined ok");

  const invalidCalls: Array<[string, unknown, unknown?]> = [
    ["null geojson", null],
    ["undefined geojson", undefined],
    ["primitive geojson", 123],
    ["unknown type", { type: "Bogus", coordinates: [] }],
    ["options null", validPoly, null],
    ["options false", validPoly, false],
    ["options array", validPoly, []],
    ["options string", validPoly, "reverse"],
    ["reverse null", validPoly, { reverse: null }],
    ["reverse string", validPoly, { reverse: "true" }],
    ["mutate null", validPoly, { mutate: null }],
    ["mutate number", validPoly, { mutate: 1 }],
    [
      "NaN in Polygon",
      {
        type: "Polygon",
        coordinates: [
          [
            [NaN, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      },
    ],
    ["Infinity in Point", { type: "Point", coordinates: [Infinity, 0] }],
    ["short position", { type: "LineString", coordinates: [[0]] }],
    ["non-array coords", { type: "Polygon", coordinates: "bad" }],
  ];

  for (const [label, g, opt] of invalidCalls) {
    let threw: unknown = null;
    try {
      rewind(asGeo(g), asOpt(opt));
    } catch (err) {
      threw = err;
    }
    t.ok(threw instanceof Error, `throws Error on ${label}`);
    t.notEqual(
      (threw as Error)?.name,
      "TypeError",
      `does not throw TypeError on ${label}`
    );
  }

  // mutate:true MUST NOT mutate feature[0] if feature[1] fails validation
  const cwRing = [
    [0, 0],
    [0, 1],
    [1, 1],
    [1, 0],
    [0, 0],
  ];
  const badFc = {
    type: "FeatureCollection" as const,
    features: [
      polygon([cwRing.map((p) => [...p])]),
      {
        type: "Feature" as const,
        properties: {},
        geometry: {
          type: "Polygon" as const,
          coordinates: [
            [
              [NaN, 0],
              [1, 0],
              [1, 1],
              [NaN, 0],
            ],
          ],
        },
      },
    ],
  };
  t.throws(
    () => rewind(badFc, { mutate: true }),
    /finite/,
    "invalid second feature throws"
  );
  t.deepEqual(
    badFc.features[0].geometry.coordinates[0],
    cwRing,
    "valid first feature was NOT mutated before validation error"
  );

  t.end();
});
