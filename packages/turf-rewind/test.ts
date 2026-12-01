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

test("turf-rewind -- world boxes, full-lon bands, & holed world masks (71-1)", (t) => {
  const world5_90 = [
    [-180, -90],
    [0, -90],
    [180, -90],
    [180, 90],
    [-180, 90],
    [-180, -90],
  ];
  const world5_85 = [
    [-180, -85],
    [0, -85],
    [180, -85],
    [180, 85],
    [-180, 85],
    [-180, -85],
  ];
  const bandN = [
    [-180, 10],
    [180, 10],
    [180, 50],
    [60, 50],
    [-60, 50],
    [-180, 50],
    [-180, 10],
  ];
  const rect240S = [
    [-120, -20],
    [0, -20],
    [120, -20],
    [120, -10],
    [-120, -10],
    [-120, -20],
  ];
  const nearWorld4 = [
    [-180, -85],
    [179.99999999999997, -85],
    [179.99999999999997, 85],
    [-180, 85],
    [-180, -85],
  ];
  const nearWorld5 = [
    [-180, -85],
    [0, -85],
    [179.99999999999997, -85],
    [179.99999999999997, 85],
    [-180, 85],
    [-180, -85],
  ];
  const world5Offcenter = [
    [-180, -85],
    [50, -85],
    [180, -85],
    [180, 85],
    [-180, 85],
    [-180, -85],
  ];
  const neAntarcticaCCW = [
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
  ];

  for (const [label, ring] of [
    ["world5_90", world5_90],
    ["world5_85", world5_85],
    ["bandN", bandN],
    ["rect240S", rect240S],
    ["nearWorld4", nearWorld4],
    ["nearWorld5", nearWorld5],
    ["world5Offcenter", world5Offcenter],
    ["neAntarcticaCCW", neAntarcticaCCW],
  ] as Array<[string, number[][]]>) {
    t.deepEqual(
      rewind(polygon([ring])),
      polygon([ring]),
      `${label} CCW preserved`
    );
    t.deepEqual(
      rewind(polygon([[...ring].reverse()])),
      polygon([ring]),
      `${label} CW rewound to CCW`
    );
    t.deepEqual(
      rewind(polygon([ring]), { reverse: true }),
      polygon([[...ring].reverse()]),
      `${label} reverse:true flips to CW`
    );
  }

  // Holed Web Mercator world mask: CCW outer + CW hole preserved, inverted fixed
  const holeCW = [
    [0, 0],
    [0, 10],
    [10, 10],
    [10, 0],
    [0, 0],
  ];
  t.deepEqual(
    rewind(polygon([world5_85, holeCW])),
    polygon([world5_85, holeCW]),
    "holed 5-vtx Web Mercator world mask preserves CCW outer and CW hole"
  );
  t.deepEqual(
    rewind(polygon([[...world5_85].reverse(), [...holeCW].reverse()])),
    polygon([world5_85, holeCW]),
    "inverted holed 5-vtx Web Mercator world mask fixed to RFC 7946"
  );
  t.deepEqual(
    rewind(polygon([world5_85, holeCW]), { reverse: true }),
    polygon([[...world5_85].reverse(), [...holeCW].reverse()]),
    "holed 5-vtx Web Mercator world mask reverse:true flips both rings"
  );

  t.end();
});

test("turf-rewind -- unwrapped [0,360] rings & explicit RFC 7946 bbox (71-2)", (t) => {
  const unwrapped350 = [
    [0, 0],
    [350, 0],
    [350, 80],
    [0, 80],
    [0, 0],
  ];
  const unwrapped200 = [
    [10, 0],
    [200, 0],
    [200, 10],
    [10, 10],
    [10, 0],
  ];
  const unwrappedNeg = [
    [-350, 0],
    [0, 0],
    [0, 80],
    [-350, 80],
    [-350, 0],
  ];
  for (const [label, ring] of [
    ["unwrapped350", unwrapped350],
    ["unwrapped200", unwrapped200],
    ["unwrappedNeg", unwrappedNeg],
  ] as Array<[string, number[][]]>) {
    t.deepEqual(
      rewind(polygon([ring])),
      polygon([ring]),
      `${label} CCW preserved`
    );
    t.deepEqual(
      rewind(polygon([[...ring].reverse()])),
      polygon([ring]),
      `${label} CW rewound to CCW`
    );
  }

  // Wide planar bboxPolygon-style Features ([-170,-60,170,70] and [-100,-50,100,50])
  const bp170Ring = [
    [-170, -60],
    [170, -60],
    [170, 70],
    [-170, 70],
    [-170, -60],
  ];
  const bp170 = polygon([bp170Ring], {}, { bbox: [-170, -60, 170, 70] });
  t.deepEqual(
    rewind(bp170),
    bp170,
    "wide non-antimeridian bboxPolygon([-170,-60,170,70]) preserved CCW"
  );
  t.deepEqual(
    rewind(
      polygon([[...bp170Ring].reverse()], {}, { bbox: [-170, -60, 170, 70] })
    ),
    bp170,
    "CW wide non-antimeridian bbox polygon rewound to CCW"
  );
  t.deepEqual(
    rewind(bp170, { reverse: true }),
    polygon([[...bp170Ring].reverse()], {}, { bbox: [-170, -60, 170, 70] }),
    "wide non-antimeridian bboxPolygon reverse:true flips to CW"
  );

  const bp100Ring = [
    [-100, -50],
    [100, -50],
    [100, 50],
    [-100, 50],
    [-100, -50],
  ];
  const bp100 = polygon([bp100Ring], {}, { bbox: [-100, -50, 100, 50] });
  t.deepEqual(
    rewind(bp100),
    bp100,
    "wide non-antimeridian bboxPolygon([-100,-50,100,50]) preserved CCW"
  );

  // Holed wide planar polygon with explicit non-antimeridian bbox & wide CW hole
  const wideHoleCW = [
    [-150, -40],
    [-150, 40],
    [150, 40],
    [150, -40],
    [-150, -40],
  ];
  const wideHoled = polygon(
    [bp170Ring, wideHoleCW],
    {},
    { bbox: [-170, -60, 170, 70] }
  );
  t.deepEqual(
    rewind(wideHoled),
    wideHoled,
    "holed wide non-antimeridian bbox polygon preserves CCW outer & CW hole"
  );

  // Bare Polygon geometry with 4D & 6D bbox
  const bareWideGeom = {
    type: "Polygon" as const,
    bbox: [-170, -60, 0, 170, 70, 500] as [
      number,
      number,
      number,
      number,
      number,
      number,
    ],
    coordinates: [bp170Ring],
  };
  t.deepEqual(
    rewind(bareWideGeom),
    bareWideGeom,
    "bare Polygon with 6D non-antimeridian geometry.bbox preserved CCW"
  );

  // Explicit RFC 7946 §5.2 antimeridian bbox (west > east)
  const amCCW = [
    [170, 0],
    [-170, 0],
    [-170, 10],
    [170, 10],
    [170, 0],
  ];
  const amBBoxPoly = polygon([amCCW], {}, { bbox: [170, 0, -170, 10] });
  t.deepEqual(
    rewind(amBBoxPoly),
    amBBoxPoly,
    "antimeridian bboxPolygon([170,0,-170,10]) preserved CCW"
  );
  t.deepEqual(
    rewind(polygon([[...amCCW].reverse()], {}, { bbox: [170, 0, -170, 10] })),
    amBBoxPoly,
    "CW antimeridian bbox polygon rewound to CCW"
  );

  // Innermost geometry.bbox overrides feature.bbox
  const overrideFeat = {
    type: "Feature" as const,
    bbox: [170, -60, -170, 70] as [number, number, number, number],
    properties: {},
    geometry: {
      type: "Polygon" as const,
      bbox: [-170, -60, 170, 70] as [number, number, number, number],
      coordinates: [bp170Ring],
    },
  };
  t.deepEqual(
    rewind(overrideFeat),
    overrideFeat,
    "innermost non-AM geometry.bbox overrides AM feature.bbox"
  );

  // Container bboxes (FC / GC) do NOT leak into antimeridian children without own bbox
  const mixedFc = {
    type: "FeatureCollection" as const,
    bbox: [-170, -60, 170, 70] as [number, number, number, number],
    features: [polygon([amCCW]), bp170],
  };
  t.deepEqual(
    rewind(mixedFc),
    mixedFc,
    "FeatureCollection bbox does not corrupt antimeridian child feature"
  );
  const mixedGc = {
    type: "GeometryCollection" as const,
    bbox: [-170, -60, 170, 70] as [number, number, number, number],
    geometries: [polygon([amCCW]).geometry],
  };
  t.deepEqual(
    rewind(mixedGc),
    mixedGc,
    "GeometryCollection bbox does not corrupt antimeridian child geometry"
  );

  // Genuine polar cap with RFC 7946 §5.2 polar bbox still preserved CCW
  const northAsymCCW = [
    [0, 80],
    [90, 82],
    [180, 80],
    [-90, 78],
    [0, 80],
  ];
  const polarWithBBox = polygon(
    [northAsymCCW],
    {},
    { bbox: [-180, 78, 180, 90] }
  );
  t.deepEqual(
    rewind(polarWithBBox),
    polarWithBBox,
    "polar cap with RFC 7946 polar bbox preserved CCW"
  );

  t.end();
});

test("turf-rewind -- wide open LineStrings stay planar & translation-invariant (71-3)", (t) => {
  const colS = [
    [-120, -10],
    [0, -10],
    [120, -10],
  ];
  const colN = [
    [-120, 10],
    [0, 10],
    [120, 10],
  ];
  const rwColS = rewind(lineString(colS));
  const rwColN = rewind(lineString(colN));
  t.deepEqual(
    rwColS,
    lineString([...colS].reverse()),
    "collinear open LineString in South matches North rewind behavior"
  );
  t.deepEqual(
    rwColN,
    lineString([...colN].reverse()),
    "collinear open LineString in North rewound consistently"
  );
  t.deepEqual(
    rewind(lineString(colS), { reverse: true }),
    lineString(colS),
    "collinear open LineString in South untouched with reverse:true"
  );
  t.deepEqual(
    rewind(lineString(colN), { reverse: true }),
    lineString(colN),
    "collinear open LineString in North untouched with reverse:true"
  );

  const wideArc = (y: number) => [
    [-120, y],
    [0, y],
    [120, y],
    [120, y + 10],
    [-120, y + 10],
  ];
  for (const y of [-60, -20, 0, 20, 60]) {
    const ls = lineString(wideArc(y));
    t.deepEqual(
      rewind(ls),
      lineString([...wideArc(y)].reverse()),
      `wide open CCW LineString rewound to CW identically at y=${y}`
    );
    t.deepEqual(
      rewind(ls, { reverse: true }),
      ls,
      `wide open CCW LineString preserved CCW with reverse:true at y=${y}`
    );
  }

  t.end();
});

test("turf-rewind -- seam-alias/gridded polar rings & global/stale/6D bboxes (71-R2)", (t) => {
  // Blocker 1 & 2: Seam-alias & gridded polar polygons preserved CCW and rewound from CW
  const offPoleNorthSeam = [
    [0, 80],
    [90, 75],
    [180, 70],
    [-180, 70],
    [-90, 75],
    [0, 80],
  ];
  const offPoleSouthSeam = [
    [0, -80],
    [-90, -75],
    [-180, -70],
    [180, -70],
    [90, -75],
    [0, -80],
  ];
  const gridded1795 = [
    [-179.5, 70],
    [-179.5, 70.5],
    [-90, 75],
    [0, 80],
    [90, 75],
    [179.5, 70.5],
    [179.5, 70],
    [-179.5, 70],
  ];
  const gridded180 = [
    [-180, 70],
    [-180, 70.5],
    [-90, 75],
    [0, 80],
    [90, 75],
    [180, 70.5],
    [180, 70],
    [-180, 70],
  ];
  const eezStepped = [
    [-170, 72],
    [-170, 74],
    [-90, 78],
    [0, 82],
    [90, 78],
    [170, 70],
    [170, 72],
    [-170, 72],
  ];
  for (const [label, ring] of [
    ["offPoleNorthSeam", offPoleNorthSeam],
    ["offPoleSouthSeam", offPoleSouthSeam],
    ["gridded1795", gridded1795],
    ["gridded180", gridded180],
    ["eezStepped", eezStepped],
  ] as Array<[string, number[][]]>) {
    t.deepEqual(
      rewind(polygon([ring])),
      polygon([ring]),
      `${label} polar polygon preserved CCW`
    );
    t.deepEqual(
      rewind(polygon([[...ring].reverse()])),
      polygon([ring]),
      `${label} CW polar polygon rewound to CCW`
    );
  }

  // Subdivided-wall world mask preserved CCW
  const worldSubdivWalls = [
    [-180, -85],
    [0, -85],
    [180, -85],
    [180, 0],
    [180, 85],
    [-180, 85],
    [-180, 0],
    [-180, -85],
  ];
  t.deepEqual(
    rewind(polygon([worldSubdivWalls])),
    polygon([worldSubdivWalls]),
    "subdivided-wall world mask preserved CCW"
  );
  t.deepEqual(
    rewind(polygon([[...worldSubdivWalls].reverse()])),
    polygon([worldSubdivWalls]),
    "subdivided-wall CW world mask rewound to CCW"
  );

  // Blocker 3 Repro #8: Holed world mask with valid RFC 7946 bbox [-180,-85,180,85] + CW Fiji hole
  const worldMaskCCW = [
    [-180, -85],
    [180, -85],
    [180, 85],
    [-180, 85],
    [-180, -85],
  ];
  const fijiCW = [
    [175, -18],
    [175, -16],
    [-175, -16],
    [-175, -18],
    [175, -18],
  ];
  const fijiCCW = [...fijiCW].reverse();
  const holedWorldBBox = polygon(
    [worldMaskCCW, fijiCW],
    {},
    { bbox: [-180, -85, 180, 85] }
  );
  t.deepEqual(
    rewind(holedWorldBBox),
    holedWorldBBox,
    "holed world mask with global bbox preserves CCW outer & CW Fiji AM hole"
  );
  t.deepEqual(
    rewind(
      polygon(
        [[...worldMaskCCW].reverse(), fijiCCW],
        {},
        { bbox: [-180, -85, 180, 85] }
      )
    ),
    holedWorldBBox,
    "inverted holed world mask with global bbox fixed to CCW outer & CW Fiji hole"
  );

  // Blocker 3 Repro #9: Global MultiPolygon with bbox [-180,-85,180,85] + mainland + CCW Fiji island
  const mainlandCCW = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const globalMp = {
    type: "MultiPolygon" as const,
    bbox: [-180, -85, 180, 85] as [number, number, number, number],
    coordinates: [[mainlandCCW], [fijiCCW]],
  };
  t.deepEqual(
    rewind(globalMp),
    globalMp,
    "global MultiPolygon with full-360 bbox preserves CCW mainland & CCW Fiji"
  );
  t.deepEqual(
    rewind({
      ...globalMp,
      coordinates: [[[...mainlandCCW].reverse()], [fijiCW]],
    }),
    globalMp,
    "global MultiPolygon with full-360 bbox rewinds CW mainland & CW Fiji to CCW"
  );

  // Blocker 3 Repro #10: Global MultiLineString with bbox [-180,-85,180,85] + closed CCW Fiji ring
  const globalMls = {
    type: "MultiLineString" as const,
    bbox: [-180, -85, 180, 85] as [number, number, number, number],
    coordinates: [mainlandCCW, fijiCCW],
  };
  t.deepEqual(
    rewind(globalMls),
    {
      ...globalMls,
      coordinates: [[...mainlandCCW].reverse(), fijiCW],
    },
    "global MultiLineString with full-360 bbox rewinds closed CCW Fiji ring to CW"
  );

  // Blocker 3 Repro #11: Stale non-enclosing bbox [0,0,10,10] on CCW Fiji ring
  const staleBBoxFiji = polygon([fijiCCW], {}, { bbox: [0, 0, 10, 10] });
  t.deepEqual(
    rewind(staleBBoxFiji),
    staleBBoxFiji,
    "stale non-enclosing bbox does not invert CCW Fiji polygon"
  );

  // Non-AM bbox [-180,-60,170,70] & invalid 6D minZ > maxZ bbox
  const bpWestEdgeRing = [
    [-180, -60],
    [170, -60],
    [170, 70],
    [-180, 70],
    [-180, -60],
  ];
  const bpWestEdge = polygon(
    [bpWestEdgeRing],
    {},
    { bbox: [-180, -60, 170, 70] }
  );
  t.deepEqual(
    rewind(bpWestEdge),
    bpWestEdge,
    "wide non-AM bbox [-180,-60,170,70] preserved CCW"
  );
  const bad6DFiji = polygon(
    [fijiCCW],
    {},
    { bbox: [-175, -18, 500, 175, -16, 100] }
  );
  t.deepEqual(
    rewind(bad6DFiji),
    bad6DFiji,
    "invalid 6D minZ > maxZ bbox ignored so CCW Fiji polygon stays CCW"
  );

  t.end();
});

test("turf-rewind -- bowed world masks, perturbation continuity, & non-AM bbox totalShift!=0 (75-1, 75-2)", (t) => {
  // 75-1: Bowed/curved world masks, world-minus-Arctic, < 5-deg strips with bays/waves, & 2e-9 bumped rings
  const world6Bowed = [
    [-180, -85],
    [-60, -85.5],
    [60, -85.5],
    [180, -85],
    [180, 85],
    [-180, 85],
    [-180, -85],
  ];
  const world5Bowed = [
    [-180, -85],
    [0, -85.5],
    [180, -85],
    [180, 85],
    [-180, 85],
    [-180, -85],
  ];
  const worldMinusArctic = [
    [-180, -85],
    [180, -85],
    [180, 65],
    [90, 72],
    [0, 75],
    [-90, 70],
    [-180, 65],
    [-180, -85],
  ];
  const bandNBumped = [
    [-180, 10],
    [180, 10],
    [180, 50],
    [60, 50.000000002],
    [-60, 50],
    [-180, 50],
    [-180, 10],
  ];
  const bandSBumped = [
    [-180, -50],
    [-60, -50.000000002],
    [60, -50],
    [180, -50],
    [180, -10],
    [-180, -10],
    [-180, -50],
  ];
  const rect240SBumped = [
    [-120, -20],
    [0, -20.000000002],
    [120, -20],
    [120, -10],
    [-120, -10],
    [-120, -20],
  ];
  const rect240NBumped = [
    [-120, 10],
    [120, 10],
    [120, 20],
    [0, 20.000000002],
    [-120, 20],
    [-120, 10],
  ];
  const rect240FourDegBay = [
    [-120, 10],
    [120, 10],
    [120, 14],
    [0, 13],
    [-120, 14],
    [-120, 10],
  ];
  const rect240FourDegSouthBay = [
    [-120, -14],
    [0, -13],
    [120, -14],
    [120, -10],
    [-120, -10],
    [-120, -14],
  ];
  const band3Bay = [
    [-180, 10],
    [180, 10],
    [180, 13],
    [60, 12],
    [-60, 13],
    [-180, 13],
    [-180, 10],
  ];
  const band3BaySouth = [
    [-180, -13],
    [0, -11.5],
    [180, -13],
    [180, -10],
    [-180, -10],
    [-180, -13],
  ];
  const zonalBandCoast = [
    [-180, 30],
    [180, 30],
    [180, 34],
    [120, 33.2],
    [60, 32.5],
    [0, 33.0],
    [-60, 32.8],
    [-120, 33.5],
    [-180, 34],
    [-180, 30],
  ];
  const uShapedStrip4deg = [
    [-180, 10],
    [180, 10],
    [180, 14],
    [90, 14],
    [90, 12],
    [-90, 12],
    [-90, 14],
    [-180, 14],
    [-180, 10],
  ];
  const notchedWest4deg = [
    [-180, 10],
    [180, 10],
    [180, 14],
    [0, 14],
    [-180, 14],
    [-180, 12.25],
    [-175, 12.25],
    [-175, 11.75],
    [-180, 11.75],
    [-180, 10],
  ];
  const band3Wave = [
    [-180, 10],
    [180, 10],
    [180, 13],
    [60, 12],
    [-60, 13.1],
    [-180, 13],
    [-180, 10],
  ];

  for (const [label, ring] of [
    ["world6Bowed", world6Bowed],
    ["world5Bowed", world5Bowed],
    ["worldMinusArctic", worldMinusArctic],
    ["bandNBumped", bandNBumped],
    ["bandSBumped", bandSBumped],
    ["rect240SBumped", rect240SBumped],
    ["rect240NBumped", rect240NBumped],
    ["rect240FourDegBay", rect240FourDegBay],
    ["rect240FourDegSouthBay", rect240FourDegSouthBay],
    ["band3Bay", band3Bay],
    ["band3BaySouth", band3BaySouth],
    ["zonalBandCoast", zonalBandCoast],
    ["uShapedStrip4deg", uShapedStrip4deg],
    ["notchedWest4deg", notchedWest4deg],
    ["band3Wave", band3Wave],
  ] as Array<[string, number[][]]>) {
    t.deepEqual(
      rewind(polygon([ring])),
      polygon([ring]),
      `${label} CCW preserved`
    );
    t.deepEqual(
      rewind(polygon([[...ring].reverse()])),
      polygon([ring]),
      `${label} CW rewound to CCW`
    );
    t.deepEqual(
      rewind(polygon([ring]), { reverse: true }),
      polygon([[...ring].reverse()]),
      `${label} reverse:true flips to CW`
    );
  }

  // Holed bowed world mask with mainland hole & AM Fiji hole
  const franceCW = [
    [-5, 42],
    [-5, 51],
    [8, 51],
    [8, 42],
    [-5, 42],
  ];
  const fijiCW = [
    [175, -18],
    [175, -16],
    [-175, -16],
    [-175, -18],
    [175, -18],
  ];
  t.deepEqual(
    rewind(polygon([world6Bowed, franceCW])),
    polygon([world6Bowed, franceCW]),
    "holed world6Bowed + franceCW preserves CCW outer and CW hole"
  );
  t.deepEqual(
    rewind(polygon([[...world6Bowed].reverse(), [...franceCW].reverse()])),
    polygon([world6Bowed, franceCW]),
    "inverted holed world6Bowed + france fixed to RFC 7946"
  );
  const bowedWorldFiji = polygon(
    [world6Bowed, fijiCW],
    {},
    { bbox: [-180, -85.5, 180, 85] }
  );
  t.deepEqual(
    rewind(bowedWorldFiji),
    bowedWorldFiji,
    "holed world6Bowed + CW Fiji with global 360 bbox preserved"
  );

  // Gridded Arctic (74-1) and coarse-step (5.0 & 6.0 deg) gridded polar caps preserved CCW and rewound from CW
  const makeGriddedNorth = (
    baseLat: number,
    amp: number,
    step: number
  ): number[][] => {
    const low = baseLat - amp;
    const pts: number[][] = [
      [-180, low],
      [-180, low + step],
    ];
    for (let lon = -170; lon < 180; lon += 10) {
      pts.push([
        lon,
        Math.round((baseLat + amp * Math.cos((lon * Math.PI) / 180)) * 10000) /
          10000,
      ]);
    }
    pts.push([180, low + step], [180, low], [-180, low]);
    return pts;
  };
  for (const [label, ring] of [
    ["griddedArctic (74-1)", makeGriddedNorth(70.5, 0.5, 0.5)],
    ["coarseGriddedN_step5.0", makeGriddedNorth(73.0, 3.0, 5.0)],
    ["coarseGriddedN_step6.0", makeGriddedNorth(73.5, 3.5, 6.0)],
  ] as Array<[string, number[][]]>) {
    t.deepEqual(
      rewind(polygon([ring])),
      polygon([ring]),
      `${label} CCW preserved`
    );
    t.deepEqual(
      rewind(polygon([[...ring].reverse()])),
      polygon([ring]),
      `${label} CW rewound to CCW`
    );
  }

  // 75-2: Explicit RFC 7946 §5.2 non-AM bbox on totalShift !== 0 Polygons & MultiPolygons
  const wideTrapCCW = [
    [-170, 10],
    [170, 10],
    [165, 70],
    [0, 70],
    [-165, 70],
    [-170, 10],
  ];
  const wideTriCCW = [
    [-170, 10],
    [170, 10],
    [0, 70],
    [-170, 10],
  ];
  const wide5Bowed = [
    [-170, -60],
    [0, -61],
    [170, -60],
    [170, 70],
    [-170, 70],
    [-170, -60],
  ];

  for (const [label, ring, bbox] of [
    ["wideTrapCCW", wideTrapCCW, [-170, 10, 170, 70]],
    ["wideTriCCW", wideTriCCW, [-170, 10, 170, 70]],
    ["wide5Bowed", wide5Bowed, [-170, -61, 170, 70]],
  ] as Array<[string, number[][], [number, number, number, number]]>) {
    const featCCW = polygon([ring], {}, { bbox });
    const featCW = polygon([[...ring].reverse()], {}, { bbox });
    t.deepEqual(rewind(featCCW), featCCW, `${label} with non-AM bbox kept CCW`);
    t.deepEqual(
      rewind(featCW),
      featCCW,
      `${label} CW with non-AM bbox rewound to CCW`
    );
    t.deepEqual(
      rewind(featCCW, { reverse: true }),
      featCW,
      `${label} reverse:true with non-AM bbox flipped to CW`
    );
    const mutTarget = polygon([[...ring].reverse()], {}, { bbox });
    const mutOut = rewind(mutTarget, { mutate: true });
    t.equal(mutOut, mutTarget, `${label} mutate:true returns same reference`);
    t.deepEqual(
      mutOut,
      featCCW,
      `${label} mutate:true rewinds CW to CCW in place`
    );
  }

  // Holed wide5Bowed with explicit non-AM bbox & CW hole
  const wideHoleCW = [
    [-150, -40],
    [-150, 40],
    [150, 40],
    [150, -40],
    [-150, -40],
  ];
  const wide5Holed = polygon(
    [wide5Bowed, wideHoleCW],
    {},
    { bbox: [-170, -61, 170, 70] }
  );
  t.deepEqual(
    rewind(wide5Holed),
    wide5Holed,
    "holed wide5Bowed with non-AM bbox preserves CCW outer & CW hole"
  );
  t.deepEqual(
    rewind(
      polygon(
        [[...wide5Bowed].reverse(), [...wideHoleCW].reverse()],
        {},
        { bbox: [-170, -61, 170, 70] }
      )
    ),
    wide5Holed,
    "inverted holed wide5Bowed with non-AM bbox fixed to RFC 7946"
  );

  // MultiPolygon with explicit 4D & 6D non-AM bbox
  const wideMp = {
    type: "MultiPolygon" as const,
    bbox: [-170, 10, 0, 170, 70, 500] as [
      number,
      number,
      number,
      number,
      number,
      number,
    ],
    coordinates: [[wideTrapCCW], [wideTriCCW]],
  };
  t.deepEqual(
    rewind(wideMp),
    wideMp,
    "MultiPolygon with 6D non-AM bbox preserves wideTrap & wideTri CCW"
  );
  t.deepEqual(
    rewind({
      ...wideMp,
      coordinates: [[[...wideTrapCCW].reverse()], [[...wideTriCCW].reverse()]],
    }),
    wideMp,
    "MultiPolygon with 6D non-AM bbox rewinds wideTrap & wideTri CW to CCW"
  );

  t.end();
});
