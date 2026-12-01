import test from "tape";
import { featureCollection, point, polygon } from "@turf/helpers";
import { collect } from "./index.js";

test("turf collect module", (t) => {
  const poly1 = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const poly2 = polygon([
    [
      [10, 0],
      [20, 10],
      [20, 20],
      [20, 0],
      [10, 0],
    ],
  ]);
  const poly3 = polygon([
    [
      [100, 0],
      [110, -10],
      [110, -20],
      [100, 0],
    ],
  ]);
  const polyFC = featureCollection([poly1, poly2, poly3]);
  const pt1 = point([5, 5], { population: 200 });
  const pt2 = point([1, 3], { population: 600 });
  const pt3 = point([14, 2], { population: 100 });
  const pt4 = point([13, 1], { population: 200 });
  const pt5 = point([19, 7], { population: 300 });
  const ptFC = featureCollection([pt1, pt2, pt3, pt4, pt5]);
  const aggregated = collect(polyFC, ptFC, "population", "values");
  // Check the same number of input and output polys are the same
  t.equal(polyFC.features.length, aggregated.features.length);
  // Check the right values have been assigned
  t.deepEqual(aggregated.features[0].properties.values, [200, 600]);
  t.deepEqual(aggregated.features[1].properties.values, [100, 200, 300]);

  // Check the property has been created even if no values have been assigned
  t.deepEqual(aggregated.features[2].properties.values, []);
  t.end();
});

test("turf collect -- antimeridian Feature.bbox, Geometry.bbox, 6D AM, holed, MultiPolygon, and stale AM fallback (COL-1)", (t) => {
  const amCoords = [
    [
      [170, -10],
      [-170, -10],
      [-170, 10],
      [170, 10],
      [170, -10],
    ],
  ];
  const pts = featureCollection([
    point([175, 0], { v: "east" }),
    point([-175, 0], { v: "west" }),
    point([180, 0], { v: "seam" }),
    point([-180, 0], { v: "seam_neg" }),
    point([185, 0], { v: "over180" }),
    point([-185, 0], { v: "under_neg180" }),
    point([0, 0], { v: "prime_meridian" }),
  ]);

  // 4D Feature.bbox
  const amFeat = polygon(amCoords, {}, { bbox: [170, -10, -170, 10] });
  const rFeat = collect(featureCollection([amFeat]), pts, "v", "vals");
  t.deepEqual(rFeat.features[0].properties.vals, [
    "east",
    "west",
    "seam",
    "seam_neg",
    "over180",
    "under_neg180",
  ]);

  // 4D Geometry.bbox
  const amGeom = polygon(amCoords, {});
  amGeom.geometry.bbox = [170, -10, -170, 10];
  const rGeom = collect(featureCollection([amGeom]), pts, "v", "vals");
  t.deepEqual(rGeom.features[0].properties.vals, [
    "east",
    "west",
    "seam",
    "seam_neg",
    "over180",
    "under_neg180",
  ]);

  // 6D AM Feature.bbox
  const am6d = polygon(amCoords, {}, { bbox: [170, -10, -50, -170, 10, 500] });
  const r6d = collect(featureCollection([am6d]), pts, "v", "vals");
  t.deepEqual(r6d.features[0].properties.vals, [
    "east",
    "west",
    "seam",
    "seam_neg",
    "over180",
    "under_neg180",
  ]);

  // Holed AM polygon (reversed CW outer / CCW hole winding)
  const amHoled = polygon(
    [
      [
        [170, -10],
        [170, 10],
        [-170, 10],
        [-170, -10],
        [170, -10],
      ],
      [
        [176, -4],
        [-176, -4],
        [-176, 4],
        [176, 4],
        [176, -4],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  const holedPts = featureCollection([
    point([172, 0], { v: "solid_east" }),
    point([-172, 0], { v: "solid_west" }),
    point([180, 0], { v: "in_hole_seam" }),
    point([178, 0], { v: "in_hole_east" }),
    point([176, 0], { v: "hole_boundary" }),
    point([0, 0], { v: "outside" }),
  ]);
  const rHoled = collect(featureCollection([amHoled]), holedPts, "v", "vals");
  t.deepEqual(rHoled.features[0].properties.vals, [
    "solid_east",
    "solid_west",
    "hole_boundary",
  ]);

  // AM MultiPolygon meeting along +/-180 seam (runtime MultiPolygon)
  const amMP = {
    type: "Feature",
    properties: {},
    bbox: [170, -10, -170, 10],
    geometry: {
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [170, -10],
            [180, -10],
            [180, 10],
            [170, 10],
            [170, -10],
          ],
        ],
        [
          [
            [-180, -10],
            [-170, -10],
            [-170, 10],
            [-180, 10],
            [-180, -10],
          ],
        ],
      ],
    },
  } as unknown as Parameters<typeof collect>[0]["features"][number];
  const rMP = collect(featureCollection([amMP]), pts, "v", "vals");
  t.deepEqual(rMP.features[0].properties.vals, [
    "east",
    "west",
    "seam",
    "seam_neg",
    "over180",
    "under_neg180",
  ]);

  // Stale AM Feature.bbox whose coords do not fit AM strip falls back to planar
  const staleAm = polygon(
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  const stalePts = featureCollection([
    point([5, 5], { v: "planar_inside" }),
    point([175, 0], { v: "stale_am_outside" }),
  ]);
  const rStale = collect(featureCollection([staleAm]), stalePts, "v", "vals");
  t.deepEqual(rStale.features[0].properties.vals, ["planar_inside"]);

  t.end();
});

test("turf collect -- 6D RFC 7946 bbox, Geometry.bbox precedence, and invalid bbox fallback (COL-2)", (t) => {
  const poly6dPos = polygon(
    [
      [
        [10, 40, 0],
        [20, 40, 0],
        [20, 50, 500],
        [10, 50, 500],
        [10, 40, 0],
      ],
    ],
    {},
    { bbox: [10, 40, 0, 20, 50, 500] }
  );
  const poly6dNegLon = polygon(
    [
      [
        [-80, 40, 0],
        [-70, 40, 0],
        [-70, 50, 500],
        [-80, 50, 500],
        [-80, 40, 0],
      ],
    ],
    {},
    { bbox: [-80, 40, 0, -70, 50, 500] }
  );
  const poly6dNegZ = polygon(
    [
      [
        [0, 0, -50],
        [10, 0, -50],
        [10, 10, 100],
        [0, 10, 100],
        [0, 0, -50],
      ],
    ],
    {},
    { bbox: [0, 0, -50, 10, 10, 100] }
  );
  const poly6dHighZ = polygon(
    [
      [
        [0, 0, 200],
        [10, 0, 200],
        [10, 10, 500],
        [0, 10, 500],
        [0, 0, 200],
      ],
    ],
    {},
    { bbox: [0, 0, 200, 10, 10, 500] }
  );
  const pts = featureCollection([
    point([15, 45], { v: "pos6d" }),
    point([-75, 45], { v: "negLon6d" }),
    point([5, 5], { v: "box0_10" }),
  ]);
  const r6d = collect(
    featureCollection([poly6dPos, poly6dNegLon, poly6dNegZ, poly6dHighZ]),
    pts,
    "v",
    "vals"
  );
  t.deepEqual(r6d.features[0].properties.vals, ["pos6d"]);
  t.deepEqual(r6d.features[1].properties.vals, ["negLon6d"]);
  t.deepEqual(r6d.features[2].properties.vals, ["box0_10"]);
  t.deepEqual(r6d.features[3].properties.vals, ["box0_10"]);

  // Geometry.bbox takes precedence over disagreeing Feature.bbox
  const polyGeomWins = polygon(
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
    {},
    { bbox: [50, 50, 60, 60] }
  );
  polyGeomWins.geometry.bbox = [0, 0, 10, 10];
  const rGeomWins = collect(
    featureCollection([polyGeomWins]),
    pts,
    "v",
    "vals"
  );
  t.deepEqual(rGeomWins.features[0].properties.vals, ["box0_10"]);

  // Invalid / NaN / wrong-length / inverted-Y Feature.bbox falls back to coordinates
  const sq = [
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ];
  const pNaN = polygon(sq, {}, { bbox: [NaN, 0, 10, 10] });
  const pInvY = polygon(sq, {}, { bbox: [0, 10, 10, 0] });
  const pBadAm = polygon(sq, {}, { bbox: [200, 0, -200, 10] });
  const rInvalid = collect(
    featureCollection([pNaN, pInvY, pBadAm]),
    pts,
    "v",
    "vals"
  );
  t.deepEqual(rInvalid.features[0].properties.vals, ["box0_10"]);
  t.deepEqual(rInvalid.features[1].properties.vals, ["box0_10"]);
  t.deepEqual(rInvalid.features[2].properties.vals, ["box0_10"]);

  t.end();
});

test("turf collect -- NaN/Infinity/empty/Feature(null) point filtering and input validation (COL-3)", (t) => {
  const box = [
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ];
  type PtFeat = Parameters<typeof collect>[1]["features"][number];
  type PolyFeat = Parameters<typeof collect>[0]["features"][number];

  const badPts: PtFeat[] = [
    {
      type: "Feature",
      properties: { v: "NAN" },
      geometry: { type: "Point", coordinates: [NaN, 5] },
    },
    {
      type: "Feature",
      properties: { v: "INF" },
      geometry: { type: "Point", coordinates: [Infinity, 5] },
    },
    {
      type: "Feature",
      properties: { v: "EMPTY" },
      geometry: { type: "Point", coordinates: [] },
    },
    {
      type: "Feature",
      properties: { v: "NULL_GEOM" },
      geometry: null,
    } as unknown as PtFeat,
  ];

  // Small (<6) batch with NaN does not poison R-tree
  const rSmall = collect(
    featureCollection([polygon(box)]),
    featureCollection([
      point([1, 1], { v: 1 }),
      badPts[0],
      point([2, 2], { v: 2 }),
    ]),
    "v",
    "vals"
  );
  t.deepEqual(rSmall.features[0].properties.vals, [1, 2]);

  // Bulk OMT (9 valid points + all bad points)
  const valid9 = Array.from({ length: 9 }, (_, i) =>
    point([i + 1, i + 1], { v: i + 1 })
  );
  const rBulk9 = collect(
    featureCollection([polygon(box)]),
    featureCollection([...valid9, ...badPts]),
    "v",
    "vals"
  );
  t.deepEqual(rBulk9.features[0].properties.vals, [1, 2, 3, 4, 5, 6, 7, 8, 9]);

  // Bulk OMT (120 valid points + all bad points)
  const valid120 = Array.from({ length: 120 }, (_, i) =>
    point([0.05 * (i + 1), 0.05 * (i + 1)], { v: i + 1 })
  );
  const rBulk120 = collect(
    featureCollection([polygon(box)]),
    featureCollection([badPts[0], ...valid120, ...badPts.slice(1)]),
    "v",
    "vals"
  );
  t.deepEqual(
    rBulk120.features[0].properties.vals,
    Array.from({ length: 120 }, (_, i) => i + 1)
  );

  // Feature(null) and empty Polygon([]) in polygons do not crash
  const nullPoly = {
    type: "Feature",
    properties: {},
    geometry: null,
  } as unknown as PolyFeat;
  const emptyPoly = {
    type: "Feature",
    properties: null,
    geometry: { type: "Polygon", coordinates: [] },
  } as unknown as PolyFeat;
  const rNullPolys = collect(
    featureCollection([polygon(box), nullPoly, emptyPoly]),
    featureCollection([point([5, 5], { v: 7 })]),
    "v",
    "vals"
  );
  t.deepEqual(rNullPolys.features[0].properties.vals, [7]);
  t.deepEqual(rNullPolys.features[1].properties.vals, []);
  t.deepEqual(rNullPolys.features[2].properties.vals, []);

  // Top-level invalid inputs throw clean Error (not raw TypeError)
  t.throws(
    () =>
      collect(
        null as unknown as Parameters<typeof collect>[0],
        featureCollection([]),
        "a",
        "b"
      ),
    /polygons must be a FeatureCollection/
  );
  t.throws(
    () =>
      collect(
        featureCollection([]),
        null as unknown as Parameters<typeof collect>[1],
        "a",
        "b"
      ),
    /points must be a FeatureCollection/
  );

  t.end();
});

test("turf collect -- prototype safety on inProperty and outProperty (COL-4)", (t) => {
  const box = [
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ];
  const ptNoOwn = point([3, 3], { a: 1 });
  const ptOwn = point([5, 5], {
    constructor: "BuilderCorp",
    toString: "LabelStr",
  });
  const nullProtoProps = Object.assign(
    Object.create(null) as Record<string, unknown>,
    {
      a: 2,
    }
  );
  const ptNullProto = point([7, 7], nullProtoProps);

  const rCtor = collect(
    featureCollection([polygon(box)]),
    featureCollection([ptNoOwn, ptOwn, ptNullProto]),
    "constructor",
    "vals"
  );
  t.deepEqual(rCtor.features[0].properties.vals, [
    undefined,
    "BuilderCorp",
    undefined,
  ]);

  const rToStr = collect(
    featureCollection([polygon(box)]),
    featureCollection([ptNoOwn, ptOwn]),
    "toString",
    "vals"
  );
  t.deepEqual(rToStr.features[0].properties.vals, [undefined, "LabelStr"]);

  const rHasOwn = collect(
    featureCollection([polygon(box)]),
    featureCollection([ptNoOwn]),
    "hasOwnProperty",
    "vals"
  );
  t.deepEqual(rHasOwn.features[0].properties.vals, [undefined]);

  const rNullProto = collect(
    featureCollection([polygon(box)]),
    featureCollection([ptNullProto]),
    "a",
    "vals"
  );
  t.deepEqual(rNullProto.features[0].properties.vals, [2]);

  // outProperty === "__proto__" creates own data property without mutating prototype
  const polyProto = polygon(box);
  const rProto = collect(
    featureCollection([polyProto]),
    featureCollection([ptNoOwn]),
    "a",
    "__proto__"
  );
  const props = rProto.features[0].properties;
  t.equal(Object.prototype.hasOwnProperty.call(props, "__proto__"), true);
  t.equal(Object.getPrototypeOf(props), Object.prototype);
  t.deepEqual(props["__proto__"], [1]);

  // COL-5 historical contract: assigns in place and returns polygons FC
  const polyKeep = polygon(box, { keep: true });
  const fcKeep = featureCollection([polyKeep]);
  const ret = collect(fcKeep, featureCollection([ptNoOwn]), "a", "out");
  t.equal(ret, fcKeep);
  t.deepEqual(polyKeep.properties.out, [1]);
  t.equal(polyKeep.properties.keep, true);

  t.end();
});

test("turf collect -- FeatureCollection.bbox antimeridian inheritance, precedence, and immutability (C95-F1)", (t) => {
  const amCoords = [
    [
      [170, -10],
      [-170, -10],
      [-170, 10],
      [170, 10],
      [170, -10],
    ],
  ];
  const pts = featureCollection([
    point([175, 0], { v: "east" }),
    point([-175, 0], { v: "west" }),
    point([180, 0], { v: "seam" }),
    point([-180, 0], { v: "seam_neg" }),
    point([185, 0], { v: "over180" }),
    point([-185, 0], { v: "under_neg180" }),
    point([0, 0], { v: "pm" }),
    point([5, 5], { v: "planar_5_5" }),
    point([5, 25], { v: "planar_5_25" }),
  ]);

  // 4D AM FeatureCollection.bbox inherited by child without bbox; no child mutation; in-place FC return
  const amChild4d = polygon(amCoords);
  const fc4d = featureCollection([amChild4d], { bbox: [170, -10, -170, 10] });
  const r4d = collect(fc4d, pts, "v", "vals");
  t.equal(r4d, fc4d);
  t.deepEqual(r4d.features[0].properties?.vals, [
    "east",
    "west",
    "seam",
    "seam_neg",
    "over180",
    "under_neg180",
  ]);
  t.equal("bbox" in amChild4d, false);
  t.equal("bbox" in amChild4d.geometry, false);

  // 6D AM FeatureCollection.bbox
  const amChild6d = polygon(amCoords);
  const fc6d = featureCollection([amChild6d], {
    bbox: [170, -10, -50, -170, 10, 500],
  });
  const r6d = collect(fc6d, pts, "v", "vals");
  t.deepEqual(r6d.features[0].properties?.vals, [
    "east",
    "west",
    "seam",
    "seam_neg",
    "over180",
    "under_neg180",
  ]);
  t.equal("bbox" in amChild6d, false);

  // Holed AM polygons (CCW outer/CW hole and CW outer/CCW hole) with 4D and 6D FC.bbox
  const ccwHoledCoords = [
    [
      [170, -10],
      [-170, -10],
      [-170, 10],
      [170, 10],
      [170, -10],
    ],
    [
      [176, -4],
      [176, 4],
      [-176, 4],
      [-176, -4],
      [176, -4],
    ],
  ];
  const cwHoledCoords = [
    [
      [170, -10],
      [170, 10],
      [-170, 10],
      [-170, -10],
      [170, -10],
    ],
    [
      [176, -4],
      [-176, -4],
      [-176, 4],
      [176, 4],
      [176, -4],
    ],
  ];
  const holedPts = featureCollection([
    point([172, 0], { v: "solid_east" }),
    point([-172, 0], { v: "solid_west" }),
    point([180, 0], { v: "in_hole_seam" }),
    point([178, 0], { v: "in_hole_east" }),
    point([176, 0], { v: "hole_boundary" }),
    point([0, 0], { v: "outside" }),
  ]);
  const rHoled4d = collect(
    featureCollection([polygon(ccwHoledCoords), polygon(cwHoledCoords)], {
      bbox: [170, -10, -170, 10],
    }),
    holedPts,
    "v",
    "vals"
  );
  t.deepEqual(rHoled4d.features[0].properties?.vals, [
    "solid_east",
    "solid_west",
    "hole_boundary",
  ]);
  t.deepEqual(rHoled4d.features[1].properties?.vals, [
    "solid_east",
    "solid_west",
    "hole_boundary",
  ]);
  const rHoled6d = collect(
    featureCollection([polygon(ccwHoledCoords), polygon(cwHoledCoords)], {
      bbox: [170, -10, 0, -170, 10, 200],
    }),
    holedPts,
    "v",
    "vals"
  );
  t.deepEqual(rHoled6d.features[0].properties?.vals, [
    "solid_east",
    "solid_west",
    "hole_boundary",
  ]);
  t.deepEqual(rHoled6d.features[1].properties?.vals, [
    "solid_east",
    "solid_west",
    "hole_boundary",
  ]);

  // Split AM MultiPolygon meeting at +/-180 seam with AM FC.bbox (no child bbox)
  type PolyFeat = Parameters<typeof collect>[0]["features"][number];
  const amMPNoBBox = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [170, -10],
            [180, -10],
            [180, 10],
            [170, 10],
            [170, -10],
          ],
        ],
        [
          [
            [-180, -10],
            [-170, -10],
            [-170, 10],
            [-180, 10],
            [-180, -10],
          ],
        ],
      ],
    },
  } as unknown as PolyFeat;
  const rMpFc = collect(
    featureCollection([amMPNoBBox], { bbox: [170, -10, -170, 10] }),
    pts,
    "v",
    "vals"
  );
  t.deepEqual(rMpFc.features[0].properties?.vals, [
    "east",
    "west",
    "seam",
    "seam_neg",
    "over180",
    "under_neg180",
  ]);
  t.equal("bbox" in amMPNoBBox, false);

  // Mixed FeatureCollection under AM FC.bbox: AM child, planar siblings, and innermost bbox precedence
  const mixedAm = polygon(amCoords);
  const mixedPlanarNoBBox = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const mixedPlanarHighY = polygon([
    [
      [0, 20],
      [10, 20],
      [10, 30],
      [0, 30],
      [0, 20],
    ],
  ]);
  const mixedEastPlanarFeatBBox = polygon(
    [
      [
        [172, -5],
        [178, -5],
        [178, 5],
        [172, 5],
        [172, -5],
      ],
    ],
    {},
    { bbox: [172, -5, 178, 5] }
  );
  const mixedEastGeomWins = polygon(
    [
      [
        [172, -5],
        [178, -5],
        [178, 5],
        [172, 5],
        [172, -5],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  mixedEastGeomWins.geometry.bbox = [172, -5, 178, 5];

  const rMixed = collect(
    featureCollection(
      [
        mixedAm,
        mixedPlanarNoBBox,
        mixedPlanarHighY,
        mixedEastPlanarFeatBBox,
        mixedEastGeomWins,
      ],
      { bbox: [170, -10, -170, 10] }
    ),
    pts,
    "v",
    "vals"
  );
  t.deepEqual(rMixed.features[0].properties?.vals, [
    "east",
    "west",
    "seam",
    "seam_neg",
    "over180",
    "under_neg180",
  ]);
  t.deepEqual(rMixed.features[1].properties?.vals, ["pm", "planar_5_5"]);
  t.deepEqual(rMixed.features[2].properties?.vals, ["planar_5_25"]);
  // Child's own valid planar Feature.bbox and Geometry.bbox win over AM FC.bbox (exclude wrapped -185)
  t.deepEqual(rMixed.features[3].properties?.vals, ["east"]);
  t.deepEqual(rMixed.features[4].properties?.vals, ["east"]);
  t.equal("bbox" in mixedAm, false);
  t.equal("bbox" in mixedPlanarNoBBox, false);

  // Invalid child Feature.bbox or Geometry.bbox falls back cleanly to valid AM FC.bbox without mutation
  const badChildFeatBBox = polygon(amCoords, {}, { bbox: [NaN, 0, 10, 10] });
  const badChildGeomBBox = polygon(amCoords);
  badChildGeomBBox.geometry.bbox = [200, -10, -200, 10];
  const rBadChild = collect(
    featureCollection([badChildFeatBBox, badChildGeomBBox], {
      bbox: [170, -10, -170, 10],
    }),
    pts,
    "v",
    "vals"
  );
  t.deepEqual(rBadChild.features[0].properties?.vals, [
    "east",
    "west",
    "seam",
    "seam_neg",
    "over180",
    "under_neg180",
  ]);
  t.deepEqual(rBadChild.features[1].properties?.vals, [
    "east",
    "west",
    "seam",
    "seam_neg",
    "over180",
    "under_neg180",
  ]);
  t.equal(Number.isNaN(badChildFeatBBox.bbox?.[0]), true);
  t.deepEqual(badChildGeomBBox.geometry.bbox, [200, -10, -200, 10]);

  // Planar FeatureCollection.bbox (even stale/disjoint) is NEVER inherited onto child polygons
  const rStalePlanarFc = collect(
    featureCollection(
      [
        polygon([
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
        ]),
      ],
      { bbox: [50, 50, 60, 60] }
    ),
    pts,
    "v",
    "vals"
  );
  t.deepEqual(rStalePlanarFc.features[0].properties?.vals, [
    "pm",
    "planar_5_5",
  ]);

  // Invalid AM FeatureCollection.bbox is ignored cleanly
  const rInvalidFc = collect(
    featureCollection([polygon(amCoords)], { bbox: [200, -10, -200, 10] }),
    pts,
    "v",
    "vals"
  );
  t.deepEqual(rInvalidFc.features[0].properties?.vals, ["pm", "planar_5_5"]);

  // Frozen child polygon feature/geometry (mutable properties) succeeds without mutation
  const frozenChild = polygon(amCoords, {});
  Object.freeze(frozenChild.geometry);
  Object.freeze(frozenChild);
  const rFrozen = collect(
    featureCollection([frozenChild], { bbox: [170, -10, -170, 10] }),
    pts,
    "v",
    "vals"
  );
  t.deepEqual(rFrozen.features[0].properties?.vals, [
    "east",
    "west",
    "seam",
    "seam_neg",
    "over180",
    "under_neg180",
  ]);

  t.end();
});
