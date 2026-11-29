import { glob } from "glob";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { Feature, MultiPoint, MultiPolygon, Point, Polygon } from "geojson";
import {
  geometryCollection,
  lineString,
  multiLineString,
  multiPoint,
  multiPolygon,
  point,
  polygon,
} from "@turf/helpers";
import booleanJSTS from "boolean-jsts";
import shapely from "boolean-shapely";
import {
  booleanContains as contains,
  doBBoxOverlap,
  isLineInPoly,
  isMultiPointInPoly,
  isMultiPointOnLine,
  isMultiPolyInPoly,
  isPolyInPoly,
  isPolygonInMultiPolygon,
} from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("turf-boolean-contains", (t) => {
  // True Fixtures
  glob
    .sync(path.join(__dirname, "test", "true", "**", "*.geojson"))
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync(filepath);
      const feature1 = geojson.features[0];
      const feature2 = geojson.features[1];
      const result = contains(feature1, feature2);

      if (process.env.JSTS)
        t.true(
          booleanJSTS("contains", feature1, feature2),
          "[true] JSTS - " + name
        );
      if (process.env.SHAPELY)
        shapely
          .contains(feature1, feature2)
          .then((result) => t.true(result, "[true] shapely - " + name));
      t.true(result, "[true] " + name);
    });
  // False Fixtures
  glob
    .sync(path.join(__dirname, "test", "false", "**", "*.geojson"))
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync(filepath);
      const feature1 = geojson.features[0];
      const feature2 = geojson.features[1];
      const result = contains(feature1, feature2);

      if (process.env.JSTS)
        t.false(
          booleanJSTS("contains", feature1, feature2),
          "[false] JSTS - " + name
        );
      if (process.env.SHAPELY)
        shapely
          .contains(feature1, feature2)
          .then((result) => t.false(result, "[false] shapely - " + name));
      t.false(result, "[false] " + name);
    });
  t.end();
});

test("turf-boolean-contains -- Geometry Objects", (t) => {
  const pt1 = point([0, 0]);
  const pt2 = point([0, 0]);

  t.assert(contains(pt1.geometry, pt2.geometry));
  t.end();
});

test("turf-boolean-contains -- holed polygon containment", (t) => {
  const outerWithHole = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [3, 3],
      [3, 7],
      [7, 7],
      [7, 3],
      [3, 3],
    ],
  ]);

  // Solid polygon covering the entire hole while all vertices/edges lie in outer ring material
  const solidCoveringHole = polygon([
    [
      [2, 2],
      [8, 2],
      [8, 8],
      [2, 8],
      [2, 2],
    ],
  ]);
  t.false(
    contains(outerWithHole, solidCoveringHole),
    "holed polygon does not contain solid polygon covering its hole"
  );

  // Minimal triangular repro covering a triangular hole
  const triHoled = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [3, 7],
      [7, 7],
      [7, 3],
      [3, 7],
    ],
  ]);
  const triCoveringHole = polygon([
    [
      [8, 2],
      [8, 8],
      [2, 8],
      [8, 2],
    ],
  ]);
  t.false(
    contains(triHoled, triCoveringHole),
    "minimal triangle repro: holed polygon does not contain solid triangle covering hole"
  );

  // Polygon exactly matching the hole (interiors are disjoint)
  const exactHoleFill = polygon([
    [
      [3, 3],
      [7, 3],
      [7, 7],
      [3, 7],
      [3, 3],
    ],
  ]);
  t.false(
    contains(outerWithHole, exactHoleFill),
    "holed polygon does not contain polygon equal to its hole"
  );

  // Inner polygon with matching hole (stays strictly in ring material)
  const innerMatchingHole = polygon([
    [
      [1, 1],
      [9, 1],
      [9, 9],
      [1, 9],
      [1, 1],
    ],
    [
      [3, 3],
      [3, 7],
      [7, 7],
      [7, 3],
      [3, 3],
    ],
  ]);
  t.true(
    contains(outerWithHole, innerMatchingHole),
    "holed polygon contains inner polygon with matching hole"
  );

  // Inner polygon with larger hole (stays strictly in ring material)
  const innerLargerHole = polygon([
    [
      [1, 1],
      [9, 1],
      [9, 9],
      [1, 9],
      [1, 1],
    ],
    [
      [2.5, 2.5],
      [2.5, 7.5],
      [7.5, 7.5],
      [7.5, 2.5],
      [2.5, 2.5],
    ],
  ]);
  t.true(
    contains(outerWithHole, innerLargerHole),
    "holed polygon contains inner polygon with larger hole"
  );

  // Inner polygon with smaller hole overlaps outer polygon's hole void
  const innerSmallerHole = polygon([
    [
      [1, 1],
      [9, 1],
      [9, 9],
      [1, 9],
      [1, 1],
    ],
    [
      [4, 4],
      [4, 6],
      [6, 6],
      [6, 4],
      [4, 4],
    ],
  ]);
  t.false(
    contains(outerWithHole, innerSmallerHole),
    "holed polygon does not contain inner polygon whose hole is smaller"
  );

  t.end();
});

test("turf-boolean-contains -- LineString shortcut chord vs valid collinear subline", (t) => {
  const lShaped = lineString([
    [0, 0],
    [5, 0],
    [5, 5],
  ]);
  const shortcutChord = lineString([
    [1, 0],
    [5, 4],
  ]);
  const validSubpath = lineString([
    [1, 0],
    [5, 0],
    [5, 4],
  ]);

  t.false(
    contains(lShaped, shortcutChord),
    "bent LineString does not contain diagonal shortcut chord"
  );
  t.true(
    contains(lShaped, validSubpath),
    "bent LineString contains valid subpath following the bend"
  );

  // Subline spanning multiple consecutive collinear segments
  const segmented = lineString([
    [0, 0],
    [2, 0],
    [4, 0],
    [6, 0],
  ]);
  const spanningSubline = lineString([
    [1, 0],
    [5, 0],
  ]);
  t.true(
    contains(segmented, spanningSubline),
    "LineString contains subline spanning multiple collinear segments"
  );

  t.end();
});

test("turf-boolean-contains -- small-scale notch breaks legacy 1e-6 tolerance", (t) => {
  const notchedOuter = polygon([
    [
      [0, 0],
      [5e-6, 5e-7],
      [1e-5, 0],
      [0, 1e-5],
      [0, 0],
    ],
  ]);
  const solidTriangle = polygon([
    [
      [0, 0],
      [1e-5, 0],
      [0, 1e-5],
      [0, 0],
    ],
  ]);

  t.false(
    contains(notchedOuter, solidTriangle),
    "polygon with 5e-7 notch does not contain triangle bridging the notch"
  );
  t.true(
    contains(solidTriangle, notchedOuter),
    "solid triangle contains the smaller notched polygon"
  );

  t.end();
});

test("turf-boolean-contains -- closed LineString ring contains start/end vertex", (t) => {
  const closedRing = lineString([
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 0],
  ]);
  const openLine = lineString([
    [0, 0],
    [4, 0],
    [4, 4],
  ]);
  const startPt = point([0, 0]);

  t.true(
    contains(closedRing, startPt),
    "closed LineString has empty boundary and contains its start/end vertex"
  );
  t.true(
    contains(
      closedRing,
      multiPoint([
        [0, 0],
        [4, 0],
      ])
    ),
    "closed LineString contains MultiPoint on its vertices"
  );
  t.false(
    contains(openLine, startPt),
    "open LineString does not contain its boundary endpoint"
  );

  t.end();
});

test("turf-boolean-contains -- MultiPolygon crossing touching vertex vs disjoint gap", (t) => {
  const touchingMp = multiPolygon([
    [
      [
        [4, 0],
        [4, 4],
        [0, 4],
        [4, 0],
      ],
    ],
    [
      [
        [4, 4],
        [8, 8],
        [4, 8],
        [4, 4],
      ],
    ],
  ]);
  const crossingLine = lineString([
    [2, 2],
    [6, 6],
  ]);
  t.true(
    contains(touchingMp, crossingLine),
    "vertex-touching MultiPolygon contains LineString crossing shared vertex"
  );

  const disjointMp = multiPolygon([
    [
      [
        [0, 0],
        [2, 0],
        [2, 2],
        [0, 2],
        [0, 0],
      ],
    ],
    [
      [
        [4, 0],
        [6, 0],
        [6, 2],
        [4, 2],
        [4, 0],
      ],
    ],
  ]);
  const gapCrossingLine = lineString([
    [1, 1],
    [5, 1],
  ]);
  t.false(
    contains(disjointMp, gapCrossingLine),
    "disjoint MultiPolygon does not contain LineString crossing the gap"
  );

  t.end();
});

test("turf-boolean-contains -- empty geometries, null Feature, and 3D/antimeridian BBox", (t) => {
  const unitSq = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const emptyPoly: Polygon = { type: "Polygon", coordinates: [] };
  const emptyMp: MultiPolygon = { type: "MultiPolygon", coordinates: [] };
  const emptyMPt: MultiPoint = { type: "MultiPoint", coordinates: [] };
  const nullFeat: Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };

  t.false(contains(emptyPoly, point([1, 1])), "empty Polygon contains nothing");
  t.false(
    contains(unitSq, emptyPoly),
    "Polygon does not contain empty Polygon"
  );
  t.false(contains(emptyMp, unitSq), "empty MultiPolygon contains nothing");
  t.false(
    contains(unitSq, emptyMp),
    "Polygon does not contain empty MultiPolygon"
  );
  t.false(
    contains(unitSq, emptyMPt),
    "Polygon does not contain empty MultiPoint"
  );
  t.false(
    contains(emptyMPt, point([1, 1])),
    "empty MultiPoint contains nothing"
  );
  t.false(contains(nullFeat, point([1, 1])), "Feature(null) returns false");
  t.false(
    contains(unitSq, nullFeat),
    "contains(poly, Feature(null)) returns false"
  );

  // RFC 7946 6-element 3D BBox [west, south, minElev, east, north, maxElev]
  const outer3d = polygon(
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
    { bbox: [0, 0, -100, 10, 10, 500] }
  );
  const inner3d = polygon(
    [
      [
        [2, 2],
        [8, 2],
        [8, 8],
        [2, 8],
        [2, 2],
      ],
    ],
    {},
    { bbox: [2, 2, 0, 8, 8, 200] }
  );
  t.true(
    contains(outer3d, inner3d),
    "contains handles Features with RFC 7946 6-element 3D BBox"
  );
  t.true(
    isPolyInPoly(outer3d, inner3d),
    "isPolyInPoly handles 6-element 3D BBox with negative minElevation"
  );
  t.true(
    doBBoxOverlap([0, 0, -100, 10, 10, 500], [2, 2, 0, 8, 8, 200]),
    "doBBoxOverlap parses 6-element 3D BBox [w,s,minZ,e,n,maxZ]"
  );

  // RFC 7946 §5.2 antimeridian-crossing BBox (west > east)
  const amOuter = polygon(
    [
      [
        [175, -5],
        [180, -5],
        [180, 5],
        [175, 5],
        [175, -5],
      ],
    ],
    {},
    { bbox: [175, -5, -175, 5] }
  );
  const amInnerEast = polygon(
    [
      [
        [176, -2],
        [179, -2],
        [179, 2],
        [176, 2],
        [176, -2],
      ],
    ],
    {},
    { bbox: [176, -2, 179, 2] }
  );
  t.true(
    isPolyInPoly(amOuter, amInnerEast),
    "isPolyInPoly accepts polygon inside east half of antimeridian-crossing BBox"
  );
  t.true(
    doBBoxOverlap([175, -5, -175, 5], [-179, -2, -176, 2]),
    "doBBoxOverlap accepts west half of antimeridian-crossing BBox"
  );
  t.false(
    doBBoxOverlap([175, -5, -175, 5], [170, -2, 179, 2]),
    "doBBoxOverlap rejects bbox extending outside antimeridian-crossing BBox"
  );

  t.end();
});

test("turf-boolean-contains -- floating-point precision, collinear vertices, 1-ULP needle, and antimeridian bounds", (t) => {
  // 1. Slanted hypotenuse with collinear intermediate vertex [1, 1/3]
  const poly1 = polygon([
    [
      [0, 0],
      [1, 1 / 3],
      [3, 1],
      [0, 3],
      [0, 0],
    ],
  ]);
  const poly2 = polygon([
    [
      [0, 0],
      [3, 1],
      [0, 3],
      [0, 0],
    ],
  ]);
  const poly1Down = polygon([
    [
      [0, 0],
      [1, 1 / 3],
      [3, 1],
      [3, 0],
      [0, 0],
    ],
  ]);
  const hypotenuse = lineString([
    [0, 0],
    [3, 1],
  ]);

  t.true(
    contains(poly1, poly2),
    "polygon with collinear vertex on slanted edge contains identical triangle"
  );
  t.false(
    contains(poly1Down, hypotenuse),
    "polygon does not contain boundary line along collinear slanted edge"
  );

  // 2. 100-degree scale: 5e-11 strictly interior line (true) vs 5e-11 outward notch (false)
  const outerGeo = polygon([
    [
      [100, 50],
      [101, 50],
      [101, 51],
      [100, 51],
      [100, 50],
    ],
  ]);
  const strictlyInsideGeo = lineString([
    [100.1, 50 + 5e-11],
    [100.9, 50 + 5e-11],
  ]);
  const notchedGeo = polygon([
    [
      [100, 50],
      [100.5, 50 + 5e-11],
      [101, 50],
      [101, 51],
      [100, 51],
      [100, 50],
    ],
  ]);
  const bridgingLineGeo = lineString([
    [100.2, 50 + 3e-11],
    [100.8, 50 + 3e-11],
  ]);

  t.true(
    contains(outerGeo, strictlyInsideGeo),
    "polygon at [100..101, 50..51] contains strictly interior line 5e-11 from edge"
  );
  t.false(
    contains(notchedGeo, bridgingLineGeo),
    "polygon at [100..101, 50..51] with 5e-11 notch rejects bridging line"
  );
  t.false(
    contains(notchedGeo, outerGeo),
    "polygon at [100..101, 50..51] with 5e-11 notch does not contain un-notched square"
  );

  const outer100 = polygon([
    [
      [100, 100],
      [101, 100],
      [101, 101],
      [100, 101],
      [100, 100],
    ],
  ]);
  const strictlyInside100 = lineString([
    [100.1, 100 + 5e-11],
    [100.9, 100 + 5e-11],
  ]);
  const notched100 = polygon([
    [
      [100, 100],
      [100.5, 100 + 5e-11],
      [101, 100],
      [101, 101],
      [100, 101],
      [100, 100],
    ],
  ]);
  const bridgingLine100 = lineString([
    [100.2, 100 + 3e-11],
    [100.8, 100 + 3e-11],
  ]);

  t.true(
    contains(outer100, strictlyInside100),
    "polygon at [100..101, 100..101] contains strictly interior line 5e-11 from edge"
  );
  t.false(
    contains(notched100, bridgingLine100),
    "polygon at [100..101, 100..101] with 5e-11 notch rejects bridging line"
  );
  t.false(
    contains(notched100, outer100),
    "polygon at [100..101, 100..101] with 5e-11 notch does not contain un-notched square"
  );

  // 3. 1-ULP thin needle polygon self-containment
  const needle100 = polygon([
    [
      [100, 0],
      [110, 0],
      [110, 1],
      [100 + 1.4210854715202004e-14, 1],
      [100, 10],
      [100, 0],
    ],
  ]);
  const needleUnit = polygon([
    [
      [0, 0],
      [1, 1],
      [1, 1 + Number.EPSILON],
      [0, 0],
    ],
  ]);

  t.true(
    contains(needle100, needle100),
    "1-ULP thin needle polygon at lon=100 contains itself"
  );
  t.true(
    contains(needleUnit, needleUnit),
    "1-ULP thin triangle polygon at unit scale contains itself"
  );

  // 4. doBBoxOverlap antimeridian bbox rejects unwrapped/overshooting extents
  t.false(
    doBBoxOverlap([175, -5, -175, 5], [176, -2, 186, 2]),
    "doBBoxOverlap rejects east-overshooting [176..186] against antimeridian [175..-175]"
  );
  t.false(
    doBBoxOverlap([175, -5, -175, 5], [-190, -2, -176, 2]),
    "doBBoxOverlap rejects west-overshooting [-190..-176] against antimeridian [175..-175]"
  );

  // 5. Empty Point does not contain itself or any non-empty Point
  const emptyPt: Point = { type: "Point", coordinates: [] };
  t.false(contains(emptyPt, emptyPt), "empty Point does not contain itself");
  t.false(
    contains(emptyPt, point([0, 0])),
    "empty Point does not contain a non-empty Point"
  );
  t.false(
    contains(point([0, 0]), emptyPt),
    "non-empty Point does not contain an empty Point"
  );

  // 6. isSegmentCoveredByLine rejects 5e-13 collinear gap
  const brokenLine = lineString([
    [0, 0],
    [1, 0],
    [1, 1],
    [1 + 5e-13, 1],
    [1 + 5e-13, 0],
    [2, 0],
  ]);
  const fullLine = lineString([
    [0, 0],
    [2, 0],
  ]);
  t.false(
    contains(brokenLine, fullLine),
    "LineString with 5e-13 collinear gap does not contain continuous segment"
  );

  t.end();
});

test("turf-boolean-contains -- open line Mod-2 boundary, Geometry.bbox, and large-coord small-scale geometry", (t) => {
  // 1. Open LineString OGC Mod-2 boundary rule and degenerate 3-point lines (4 assertions)
  t.false(
    contains(
      lineString([
        [0, 0],
        [0, 0],
        [4, 0],
      ]),
      point([0, 0])
    ),
    "open line with duplicated start vertex does not contain its boundary start point"
  );
  t.false(
    contains(
      lineString([
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
        [0, 0],
        [0, -4],
      ]),
      point([0, 0])
    ),
    "lasso line with degree-3 vertex [0, 0] treats odd-degree vertex as boundary (not contained)"
  );
  t.false(
    contains(
      lineString([
        [0, 0],
        [0, 0],
        [4, 0],
      ]),
      multiPoint([[0, 0]])
    ),
    "open line with duplicated start vertex does not contain MultiPoint at boundary endpoint"
  );
  t.false(
    contains(
      lineString([
        [0, 0],
        [0, 0],
        [0, 0],
      ]),
      point([0, 0])
    ),
    "degenerate zero-length 3-point line does not contain point"
  );

  // 2. RFC 7946 Geometry.bbox (6-elem 3D & antimeridian west > east) and booleanContains/isPolyInPoly parity (6 assertions)
  const poly3d: Polygon = {
    type: "Polygon",
    bbox: [0, 0, -100, 10, 10, 500],
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  };
  t.true(
    contains(poly3d, point([5, 5])),
    "Polygon Geometry with 6-element 3D bbox contains interior Point"
  );
  t.true(
    contains(
      poly3d,
      polygon([
        [
          [2, 2],
          [8, 2],
          [8, 8],
          [2, 8],
          [2, 2],
        ],
      ])
    ),
    "Polygon Geometry with 6-element 3D bbox contains interior Polygon"
  );

  const pacificMp: MultiPolygon = {
    type: "MultiPolygon",
    bbox: [175, -5, -175, 5],
    coordinates: [
      [
        [
          [175, -5],
          [180, -5],
          [180, 5],
          [175, 5],
          [175, -5],
        ],
      ],
      [
        [
          [-180, -5],
          [-175, -5],
          [-175, 5],
          [-180, 5],
          [-180, -5],
        ],
      ],
    ],
  };
  t.true(
    contains(pacificMp, point([177, 0])),
    "MultiPolygon Geometry with antimeridian bbox contains east-side Point"
  );
  t.true(
    contains(
      pacificMp,
      lineString([
        [176, 0],
        [179, 0],
      ])
    ),
    "MultiPolygon Geometry with antimeridian bbox contains east-side LineString"
  );

  const shiftedOuter = polygon(
    [
      [
        [175, -5],
        [185, -5],
        [185, 5],
        [175, 5],
        [175, -5],
      ],
    ],
    {},
    { bbox: [175, -5, -175, 5] }
  );
  const shiftedInner = polygon([
    [
      [176, -2],
      [184, -2],
      [184, 2],
      [176, 2],
      [176, -2],
    ],
  ]);
  t.true(
    contains(shiftedOuter, shiftedInner),
    "contains accepts unwrapped [176..184] inner polygon inside shifted [175..185] outer with antimeridian bbox"
  );
  t.true(
    isPolyInPoly(shiftedOuter, shiftedInner),
    "isPolyInPoly matches contains on shifted [175..185] outer with antimeridian bbox"
  );

  // 3. isSegmentCoveredByLine rejects 45-degree bent shortcut at large coordinates / tiny edge (1 assertion)
  t.false(
    contains(
      lineString([
        [100, 50],
        [100 + 5e-13, 50 + 5e-13],
        [100 + 5e-13, 50],
      ]),
      lineString([
        [100, 50],
        [100 + 5e-13, 50],
      ])
    ),
    "45-degree bent tiny LineString at [100, 50] does not contain shortcut chord"
  );

  // 4. isSubSegmentOnRingsBoundary direction-parallel check at large coordinates / small polygons (4 assertions)
  const cases: Array<{ label: string; base: number; eps: number }> = [
    { label: "scale=100, eps=1e-12", base: 100, eps: 1e-12 },
    { label: "Web Mercator scale=1e6, eps=5e-9", base: 1e6, eps: 5e-9 },
  ];
  for (const { label, base, eps } of cases) {
    const tri = polygon([
      [
        [base, base],
        [base + 2 * eps, base],
        [base, base + 2 * eps],
        [base, base],
      ],
    ]);
    const interiorChord = lineString([
      [base + eps, base],
      [base, base + eps],
    ]);
    const notched = polygon([
      [
        [base, base],
        [base + eps, base + 0.5 * eps],
        [base + 2 * eps, base],
        [base, base + 2 * eps],
        [base, base],
      ],
    ]);

    t.true(
      contains(tri, interiorChord),
      `triangle (${label}) contains 45-degree strictly interior chord`
    );
    t.false(
      contains(notched, tri),
      `26.6-degree notched polygon (${label}) does not contain un-notched triangle`
    );
  }

  // 5. LineString vs empty Point does not throw and returns false
  const emptyPt: Point = { type: "Point", coordinates: [] };
  t.false(
    contains(
      lineString([
        [0, 0],
        [4, 0],
      ]),
      emptyPt
    ),
    "LineString does not contain empty Point and does not throw"
  );

  // 6. 3.5 km holed triangle whose hole touches outer hypotenuse at a single vertex contains itself
  const holedTri3500m = polygon([
    [
      [100, 50],
      [100.03125, 50],
      [100.03125, 50.03125],
      [100, 50],
    ],
    [
      [100 + 0.03125 / 3, 50 + 0.03125 / 3],
      [100.03, 50 + 0.03125 / 3],
      [100.03, 50.001],
      [100 + 0.03125 / 3, 50 + 0.03125 / 3],
    ],
  ]);
  t.true(
    contains(holedTri3500m, holedTri3500m),
    "3.5 km holed triangle with hole touching outer hypotenuse contains itself"
  );

  t.end();
});

test("turf-boolean-contains -- #3A/#3B 5e-14 boundary tolerance and #2B antimeridian pacificPoly", (t) => {
  // #3A: Bottom edge with collinear mid-vertex [100.5, 50] + strictly interior line 5e-14 above
  const collinearBottomPoly = polygon([
    [
      [100, 50],
      [100.5, 50],
      [101, 50],
      [101, 51],
      [100, 51],
      [100, 50],
    ],
  ]);
  const interiorLine5e14 = lineString([
    [100.1, 50 + 5e-14],
    [100.9, 50 + 5e-14],
  ]);
  t.true(
    contains(collinearBottomPoly, interiorLine5e14),
    "#3A polygon with collinear edge vertex [100.5, 50] contains strictly interior line 5e-14 above bottom edge"
  );

  // #3A (45-deg diagonal): collinear mid-vertex and 5e-14 outward bulge
  const collinearDiagPoly = polygon([
    [
      [100, 50],
      [100.5, 50.5],
      [101, 51],
      [101, 50],
      [100, 50],
    ],
  ]);
  const interiorDiagLine = lineString([
    [100 + 5e-14, 50],
    [101, 51 - 5e-14],
  ]);
  t.true(
    contains(collinearDiagPoly, interiorDiagLine),
    "#3A 45-deg collinear diagonal polygon contains strictly interior diagonal line 5e-14 inside"
  );
  const bulgedDiagPoly = polygon([
    [
      [100, 50],
      [150, 100 + 5e-14],
      [200, 150],
      [200, 50],
      [100, 50],
    ],
  ]);
  const diagChord = lineString([
    [100, 50],
    [200, 150],
  ]);
  t.true(
    contains(bulgedDiagPoly, diagChord),
    "#3A 45-deg outward-bulged polygon (5e-14) contains diagonal chord"
  );

  // #3B: Bottom edge with 5e-14 inward concave notch + polyline bridging outside the notch returns false
  const notched5e14Poly = polygon([
    [
      [100, 50],
      [105, 50 + 5e-14],
      [110, 50],
      [110, 51],
      [100, 51],
      [100, 50],
    ],
  ]);
  const bridgingNotchLine = lineString([
    [101, 50.5],
    [101, 50 + 2e-14],
    [109, 50 + 2e-14],
  ]);
  const unnotchedRect = polygon([
    [
      [100, 50],
      [110, 50],
      [110, 51],
      [100, 51],
      [100, 50],
    ],
  ]);
  t.false(
    contains(notched5e14Poly, bridgingNotchLine),
    "#3B polygon with 5e-14 inward concave notch rejects polyline bridging outside notch"
  );
  t.false(
    contains(notched5e14Poly, unnotchedRect),
    "#3B polygon with 5e-14 inward concave notch does not contain un-notched rectangle"
  );

  // #3B (45-deg diagonal): 5e-14 inward concave notch on diagonal edge rejects unnotched triangle and bridging line
  const notchedDiagPoly = polygon([
    [
      [100, 50],
      [150, 100 - 5e-14],
      [200, 150],
      [200, 50],
      [100, 50],
    ],
  ]);
  const unnotchedDiagTri = polygon([
    [
      [100, 50],
      [200, 150],
      [200, 50],
      [100, 50],
    ],
  ]);
  const bridgingDiagLine = lineString([
    [110, 55],
    [110, 60 - 2e-14],
    [190, 140 - 2e-14],
  ]);
  t.false(
    contains(notchedDiagPoly, unnotchedDiagTri),
    "#3B 45-deg diagonal polygon with 5e-14 inward notch does not contain un-notched triangle"
  );
  t.false(
    contains(notchedDiagPoly, bridgingDiagLine),
    "#3B 45-deg diagonal polygon with 5e-14 inward notch rejects polyline bridging outside notch"
  );

  // #2B: Antimeridian pacificPoly with RFC 7946 bbox [178, -5, -178, 5] consistent with doBBoxOverlap
  const pacificPoly = polygon(
    [
      [
        [178, -5],
        [-178, -5],
        [-178, 5],
        [178, 5],
        [178, -5],
      ],
    ],
    {},
    { bbox: [178, -5, -178, 5] }
  );
  const atlanticSq = polygon([
    [
      [-10, -1],
      [10, -1],
      [10, 1],
      [-10, 1],
      [-10, -1],
    ],
  ]);
  const eastHalfSq = polygon([
    [
      [178.5, -2],
      [179.5, -2],
      [179.5, 2],
      [178.5, 2],
      [178.5, -2],
    ],
  ]);
  const westHalfSq = polygon([
    [
      [-179.5, -2],
      [-178.5, -2],
      [-178.5, 2],
      [-179.5, 2],
      [-179.5, -2],
    ],
  ]);
  t.false(
    doBBoxOverlap([178, -5, -178, 5], [-10, -1, 10, 1]),
    "#2B doBBoxOverlap rejects atlanticSq against antimeridian bbox"
  );
  t.true(
    doBBoxOverlap([178, -5, -178, 5], [178.5, -2, 179.5, 2]),
    "#2B doBBoxOverlap accepts eastHalfSq inside antimeridian bbox"
  );
  t.true(
    doBBoxOverlap([178, -5, -178, 5], [-179.5, -2, -178.5, 2]),
    "#2B doBBoxOverlap accepts westHalfSq inside antimeridian bbox"
  );
  t.false(
    contains(pacificPoly, atlanticSq),
    "#2B pacificPoly with antimeridian bbox does not contain atlanticSq"
  );
  t.true(
    contains(pacificPoly, eastHalfSq),
    "#2B pacificPoly with antimeridian bbox contains eastHalfSq"
  );
  t.true(
    contains(pacificPoly, westHalfSq),
    "#2B pacificPoly with antimeridian bbox contains westHalfSq"
  );
  t.true(
    contains(pacificPoly, point([179, 0])),
    "#2B pacificPoly with antimeridian bbox contains [179, 0]"
  );
  t.true(
    contains(pacificPoly, point([-179, 0])),
    "#2B pacificPoly with antimeridian bbox contains [-179, 0]"
  );
  t.false(
    contains(pacificPoly, point([0, 0])),
    "#2B pacificPoly with antimeridian bbox rejects [0, 0]"
  );

  // #2B: Unsupported feature2 types must still throw even with antimeridian bbox
  t.throws(
    () => contains(pacificPoly, geometryCollection([point([179, 0]).geometry])),
    /feature2 GeometryCollection geometry not supported/,
    "#2B pacificPoly throws on unsupported GeometryCollection feature2"
  );
  t.throws(
    () =>
      contains(
        pacificPoly,
        multiLineString([
          [
            [0, 0],
            [1, 1],
          ],
        ])
      ),
    /feature2 MultiLineString geometry not supported/,
    "#2B pacificPoly throws on unsupported MultiLineString feature2"
  );

  // #2B: Antimeridian-crossing geometries & direct named exports (isPolyInPoly / isMultiPolyInPoly)
  t.true(
    contains(
      pacificPoly,
      lineString([
        [179, 0],
        [-179, 0],
      ])
    ),
    "#2B pacificPoly contains antimeridian-crossing LineString [179, 0] -> [-179, 0]"
  );
  t.true(
    contains(
      pacificPoly,
      polygon([
        [
          [179, -1],
          [-179, -1],
          [-179, 1],
          [179, 1],
          [179, -1],
        ],
      ])
    ),
    "#2B pacificPoly contains antimeridian-crossing Polygon"
  );
  t.true(
    contains(pacificPoly, point([180, 0])),
    "#2B pacificPoly contains [180, 0] on the antimeridian"
  );
  t.true(
    contains(pacificPoly, point([-180, 0])),
    "#2B pacificPoly contains [-180, 0] on the antimeridian"
  );
  t.true(
    isPolyInPoly(pacificPoly, eastHalfSq.geometry),
    "#2B direct isPolyInPoly(pacificPoly, eastHalfSq.geometry) returns true"
  );
  t.false(
    isPolyInPoly(pacificPoly, atlanticSq.geometry),
    "#2B direct isPolyInPoly(pacificPoly, atlanticSq.geometry) returns false"
  );
  const pacificPolyGeom: Polygon = {
    ...pacificPoly.geometry,
    bbox: [178, -5, -178, 5],
  };
  t.true(
    isMultiPolyInPoly(
      pacificPolyGeom,
      multiPolygon([
        eastHalfSq.geometry.coordinates,
        westHalfSq.geometry.coordinates,
      ]).geometry
    ),
    "#2B direct isMultiPolyInPoly accepts east+west MultiPolygon inside pacificPoly Geometry.bbox"
  );
  t.false(
    isMultiPolyInPoly(
      pacificPolyGeom,
      multiPolygon([atlanticSq.geometry.coordinates]).geometry
    ),
    "#2B direct isMultiPolyInPoly rejects atlanticSq MultiPolygon outside pacificPoly Geometry.bbox"
  );

  // Non-regression locks: adv_large_coord_45deg_gap_in_1em14 / out_1em14
  const sz = 0.03125;
  const diagTri = polygon([
    [
      [100, 50],
      [100 + sz, 50],
      [100 + sz, 50 + sz],
      [100, 50],
    ],
  ]);
  const diagGapIn1e14 = lineString([
    [100 + sz * 0.25, 50 + sz * 0.25 - 1e-14],
    [100 + sz * 0.75, 50 + sz * 0.75 - 1e-14],
  ]);
  const diagGapOut1e14 = lineString([
    [100 + sz * 0.25, 50 + sz * 0.25 + 1e-14],
    [100 + sz * 0.75, 50 + sz * 0.75 + 1e-14],
  ]);
  t.true(
    contains(diagTri, diagGapIn1e14),
    "regression lock: adv_large_coord_45deg_gap_in_1em14 stays true"
  );
  t.false(
    contains(diagTri, diagGapOut1e14),
    "regression lock: adv_large_coord_45deg_gap_out_1em14 stays false"
  );

  t.end();
});

test("turf-boolean-contains -- exact Shewchuk predicates, narrow notches/holes, and exact line coverage", (t) => {
  const E = Number.EPSILON;
  const ULP_50 = 7.105427357601002e-15;

  // 1a: Strictly interior slanted line 3*EPS (and 1*EPS) inside diagonal edge
  const tri1 = polygon([
    [
      [0, 0],
      [2, 2],
      [0, 2],
      [0, 0],
    ],
  ]);
  t.true(
    contains(
      tri1,
      lineString([
        [0, 0],
        [1, 1 + 3 * E],
      ])
    ),
    "1a: triangle contains strictly interior line 3*EPS off diagonal"
  );
  t.true(
    contains(
      tri1,
      lineString([
        [0, 0],
        [1, 1 + E],
      ])
    ),
    "1a (1-EPS): triangle contains strictly interior line 1*EPS off diagonal"
  );
  t.true(
    contains(
      tri1,
      lineString([
        [1, 1 + 3 * E],
        [0, 0],
      ])
    ),
    "1a (reversed): triangle contains reversed strictly interior line"
  );
  t.true(
    contains(
      polygon([
        [
          [100, 50],
          [102, 52],
          [100, 52],
          [100, 50],
        ],
      ]),
      lineString([
        [100, 50],
        [101, 51 + 2 * ULP_50],
      ])
    ),
    "1a (large coord [100, 50]): triangle contains strictly interior line 2 ULPs off diagonal"
  );

  // 1b: Concave 2*EPS (and 1*EPS / 1/3) notch rejects chord passing outside
  const concave1 = polygon([
    [
      [0, 0],
      [1, 1 + 2 * E],
      [2, 2],
      [0, 2],
      [0, 0],
    ],
  ]);
  const lineOut = lineString([
    [0, 0],
    [2, 2],
    [1, 1.5],
  ]);
  t.false(
    contains(concave1, lineOut),
    "1b: concave 2*EPS notch rejects polyline whose first edge crosses exterior"
  );
  t.false(
    contains(concave1, tri1),
    "1b (poly-in-poly): concave 2*EPS notch rejects un-notched triangle"
  );
  t.false(
    contains(
      polygon([
        [
          [0, 0],
          [1, 1 + E],
          [2, 2],
          [0, 2],
          [0, 0],
        ],
      ]),
      lineOut
    ),
    "1b (1-EPS): concave 1*EPS notch rejects chord passing outside"
  );
  t.false(
    contains(
      polygon([
        [
          [0, 0],
          [1, 1 / 3],
          [3, 1],
          [3, 0],
          [0, 0],
        ],
      ]),
      polygon([
        [
          [0, 0],
          [3, 1],
          [3, 0],
          [0, 0],
        ],
      ])
    ),
    "1b (1/3 sub-ULP dent): dented lower triangle rejects un-dented triangle"
  );

  // 2a: Narrow V-notch (1e-12, 45-deg, near-endpoint, and 4-ULP ultra-narrow)
  const notched = polygon([
    [
      [0, 0],
      [100, 0],
      [100, 10],
      [50 + 1e-12, 10],
      [50, 4],
      [50 - 1e-12, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const crossNotch = lineString([
    [1, 5],
    [99, 5],
  ]);
  t.false(
    contains(notched, crossNotch),
    "2a: polygon with 1e-12 narrow V-notch rejects crossing line"
  );
  t.false(
    contains(
      notched,
      lineString([
        [99, 5],
        [1, 5],
      ])
    ),
    "2a (reversed): polygon with 1e-12 narrow V-notch rejects reversed crossing line"
  );
  t.true(
    contains(
      notched,
      lineString([
        [1, 4],
        [99, 4],
      ])
    ),
    "2a (grazing tip): polygon with narrow V-notch contains line grazing notch apex"
  );
  t.false(
    contains(
      polygon([
        [
          [0, 0],
          [100, 100],
          [90, 110],
          [45 + 1e-12, 65 + 1e-12],
          [50, 56],
          [45 - 1e-12, 65 - 1e-12],
          [-10, 10],
          [0, 0],
        ],
      ]),
      lineString([
        [1, 11],
        [91, 101],
      ])
    ),
    "2a (45-deg): rotated narrow V-notch rejects 45-deg crossing line"
  );
  t.false(
    contains(
      polygon([
        [
          [0, 0],
          [100, 0],
          [100, 10],
          [50 + 4 * ULP_50, 10],
          [50, 4],
          [50 - 4 * ULP_50, 10],
          [0, 10],
          [0, 0],
        ],
      ]),
      crossNotch
    ),
    "2a (4-ULP ultra-narrow): sub-ULP-t V-notch rejects crossing line"
  );

  // 2b: Narrow hole (8e-13, 1-ULP, MultiPolygon, and polygon-in-polygon)
  const holedNarrow = polygon([
    [
      [0, 0],
      [100, 0],
      [100, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [50 - 4e-13, 2],
      [50 + 4e-13, 2],
      [50 + 4e-13, 8],
      [50 - 4e-13, 8],
      [50 - 4e-13, 2],
    ],
  ]);
  t.false(
    contains(holedNarrow, crossNotch),
    "2b: polygon with 8e-13 narrow hole rejects crossing line"
  );
  t.false(
    contains(multiPolygon([holedNarrow.geometry.coordinates]), crossNotch),
    "2b (MultiPolygon): MultiPolygon with 8e-13 narrow hole rejects crossing line"
  );
  t.false(
    contains(
      polygon([
        [
          [0, 0],
          [100, 0],
          [100, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [50, 2],
          [50 + ULP_50, 2],
          [50 + ULP_50, 8],
          [50, 8],
          [50, 2],
        ],
      ]),
      crossNotch
    ),
    "2b (1-ULP hole): polygon with 1-ULP wide hole rejects crossing line"
  );
  t.false(
    contains(
      holedNarrow,
      polygon([
        [
          [1, 3],
          [99, 3],
          [99, 7],
          [1, 7],
          [1, 3],
        ],
      ])
    ),
    "2b (poly-in-poly): polygon with narrow hole rejects polygon cutting across hole"
  );

  // 3: Exact collinear segment coverage rejects 4e-12 (and 45-deg / vertical / 1-EPS bend) gaps
  const uLine = lineString([
    [0, 0],
    [499.999999999998, 0],
    [499.999999999998, 10],
    [500.000000000002, 10],
    [500.000000000002, 0],
    [1000, 0],
  ]);
  const straightLine = lineString([
    [0, 0],
    [1000, 0],
  ]);
  t.false(
    contains(uLine, straightLine),
    "3: U-shaped LineString with 4e-12 collinear gap does not contain straight line"
  );
  t.false(
    contains(
      uLine,
      lineString([
        [1000, 0],
        [0, 0],
      ])
    ),
    "3 (reversed): U-shaped LineString with 4e-12 gap rejects reversed straight line"
  );
  t.false(
    contains(
      lineString([
        [0, 0],
        [499.999999999998, 499.999999999998],
        [499.999999999998, 510],
        [500.000000000002, 510],
        [500.000000000002, 500.000000000002],
        [1000, 1000],
      ]),
      lineString([
        [0, 0],
        [1000, 1000],
      ])
    ),
    "3 (45-deg): 45-deg U-shaped LineString with 4e-12 gap rejects straight diagonal"
  );
  t.false(
    contains(
      lineString([
        [0, 0],
        [0, 499.999999999998],
        [10, 499.999999999998],
        [10, 500.000000000002],
        [0, 500.000000000002],
        [0, 1000],
      ]),
      lineString([
        [0, 0],
        [0, 1000],
      ])
    ),
    "3 (vertical): vertical U-shaped LineString with 4e-12 gap rejects vertical line"
  );
  t.true(
    contains(
      lineString([
        [0, 0],
        [500, 0],
        [500, 10],
        [500, 0],
        [1000, 0],
      ]),
      straightLine
    ),
    "3 (zero-gap control): continuous touching LineString contains straight line"
  );
  t.false(
    contains(
      lineString([
        [0, 0],
        [500, E],
        [1000, 0],
      ]),
      straightLine
    ),
    "3 (1-EPS bend): 1*EPS bent LineString does not contain straight chord"
  );

  // Reviewer Blocker 1 (0.5-ULP midpoint rounding & skipped loc === 0)
  // 1A: upperPoly with (14, 1 + 8*E) inward dent above chord (0, 1) -> (20, 1 + 11*E)
  const upperPoly1A = polygon([
    [
      [0, 2],
      [0, 1],
      [14, 1 + 8 * E],
      [20, 1 + 11 * E],
      [20, 2],
      [0, 2],
    ],
  ]);
  const chord1AB = lineString([
    [0, 1],
    [20, 1 + 11 * E],
  ]);
  t.false(
    contains(upperPoly1A, chord1AB),
    "1A (line): 0.3-ULP inward-dented upper polygon rejects chord whose float64 midpoint rounds inside"
  );
  t.false(
    contains(
      upperPoly1A,
      polygon([
        [
          [0, 2],
          [0, 1],
          [20, 1 + 11 * E],
          [20, 2],
          [0, 2],
        ],
      ])
    ),
    "1A (poly): 0.3-ULP inward-dented upper polygon rejects un-dented upper polygon"
  );

  // 1B: lowerPoly with (14, 1 + 8*E) outward bulge above chord (0, 1) -> (20, 1 + 11*E)
  const lowerPoly1B = polygon([
    [
      [0, 0],
      [20, 0],
      [20, 1 + 11 * E],
      [14, 1 + 8 * E],
      [0, 1],
      [0, 0],
    ],
  ]);
  t.true(
    contains(lowerPoly1B, chord1AB),
    "1B: 0.3-ULP outward-bulged lower polygon contains chord whose float64 midpoint rounds outside"
  );

  // 1C: 0.5-ULP chord (0, 1) -> (2, 1 + E) whose midpoint rounds onto boundary vertex (1, 1)
  const p1_1C = polygon([
    [
      [0, 0],
      [2, 0],
      [2, 1 + E],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ]);
  t.false(
    contains(
      p1_1C,
      polygon([
        [
          [0, 0],
          [2, 0],
          [2, 1 + E],
          [0, 1],
          [0, 0],
        ],
      ])
    ),
    "1C (poly): concave 0.5-ULP dented polygon rejects un-dented polygon"
  );
  t.false(
    contains(
      p1_1C,
      lineString([
        [0, 1],
        [2, 1 + E],
        [1, 0.5],
      ])
    ),
    "1C (line): concave 0.5-ULP dented polygon rejects polyline bridging dent"
  );
  const upper1C = polygon([
    [
      [0, 2],
      [0, 1],
      [1, 1],
      [2, 1 + E],
      [2, 2],
      [0, 2],
    ],
  ]);
  t.true(
    contains(
      upper1C,
      lineString([
        [0, 1],
        [2, 1 + E],
      ])
    ),
    "1C (upper): convex 0.5-ULP bulged upper polygon contains interior chord"
  );

  // Reviewer Blocker 2 (1-ULP interval collapse when proper-crossing shortcut does not fire)
  // 2A: MultiPolygon with 1-ULP wide hole
  const mpHole2A = multiPolygon([
    [
      [
        [0, 0],
        [100, 0],
        [100, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [50, 2],
        [50, 8],
        [50 + ULP_50, 8],
        [50 + ULP_50, 2],
        [50, 2],
      ],
    ],
  ]);
  t.false(
    contains(mpHole2A, crossNotch),
    "2A: MultiPolygon with 1-ULP wide hole rejects crossing line"
  );

  // 2B: Polygon with 1-ULP wide notch whose shoulder vertices lie on y = 5
  const vNotch2B = polygon([
    [
      [0, 0],
      [100, 0],
      [100, 10],
      [50 + ULP_50, 10],
      [50 + ULP_50, 5],
      [50, 3],
      [50, 5],
      [50, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  t.false(
    contains(vNotch2B, crossNotch),
    "2B: Polygon with 1-ULP wide notch touching line at shoulder vertices rejects crossing line"
  );

  // 2C: Polygon with 1-ULP wide bay along bottom boundary edge
  const bayPoly2C = polygon([
    [
      [0, 0],
      [50, 0],
      [50, 1],
      [50 + ULP_50, 1],
      [50 + ULP_50, 0],
      [100, 0],
      [100, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  t.false(
    contains(
      bayPoly2C,
      polygon([
        [
          [0, 0],
          [100, 0],
          [100, 10],
          [0, 10],
          [0, 0],
        ],
      ])
    ),
    "2C (poly): Polygon with 1-ULP bay along bottom edge rejects un-notched rectangle"
  );
  t.false(
    contains(
      bayPoly2C,
      lineString([
        [0, 0],
        [100, 0],
        [50, 5],
      ])
    ),
    "2C (line): Polygon with 1-ULP bay along bottom edge rejects polyline bridging bay mouth"
  );

  // Reviewer v2 Blocker (isSegmentCoveredByLine non-finite / overflow / underflow / subnormal coordinates)
  t.false(
    contains(
      lineString([
        [-1, 0],
        [0, 0],
        [5, NaN],
        [10, 0],
        [11, 0],
      ]),
      lineString([
        [0, 0],
        [10, 0],
      ])
    ),
    "v2 Blocker 1: LineString with NaN vertex does not contain bridging segment"
  );
  t.false(
    contains(
      lineString([
        [0, 0],
        [0.5e160, 0.4e160],
        [1e160, 1e160],
        [1e160, 1e160],
      ]),
      lineString([
        [0, 0],
        [1e160, 1e160],
      ])
    ),
    "v2 Blocker 2: 1e160 bent LineString (float64 det overflow) does not contain chord"
  );
  t.false(
    contains(
      lineString([
        [-1, -1],
        [0, 0],
        [Infinity, Infinity],
        [10, 10],
        [11, 11],
      ]),
      lineString([
        [0, 0],
        [10, 10],
      ])
    ),
    "v2 Blocker 3: LineString with Infinity vertex does not contain bridging segment"
  );
  t.false(
    contains(
      lineString([
        [0, 0],
        [5e-201, 1e-201],
        [1e-200, 0],
      ]),
      lineString([
        [0, 0],
        [1e-200, 0],
      ])
    ),
    "v2 Blocker 4: 1e-200 bent LineString (float64 det underflow) does not contain chord"
  );
  t.false(
    contains(
      lineString([
        [0, 0],
        [5e-323, 5e-323],
        [1e-322, 0],
      ]),
      lineString([
        [0, 0],
        [1e-322, 0],
      ])
    ),
    "v2 Blocker 5: subnormal bent LineString does not contain chord"
  );
  t.true(
    contains(
      lineString([
        [0, 0],
        [0.5e160, 0.5e160],
        [1e160, 1e160],
      ]),
      lineString([
        [0, 0],
        [1e160, 1e160],
      ])
    ),
    "v2 Positive 1: 1e160 collinear LineString contains spanning segment"
  );
  t.true(
    contains(
      lineString([
        [0, 0],
        [5e-323, 0],
        [1e-322, 0],
      ]),
      lineString([
        [0, 0],
        [1e-322, 0],
      ])
    ),
    "v2 Positive 2: subnormal collinear LineString contains spanning segment"
  );

  t.end();
});

test("turf-boolean-contains -- Bug 1: exact Shewchuk/BigInt point-in-polygon (1-decimal diagonal hole, strict interior/exterior, extreme scales)", (t) => {
  // 1A. 1-decimal diagonal hole penetration (point strictly inside hole)
  const holedPoly = polygon([
    [
      [-1, -1],
      [8, -1],
      [8, 8],
      [-1, 8],
      [-1, -1],
    ],
    [
      [0.1, 0.2],
      [1.1, 6.2],
      [0.1, 6.2],
      [0.1, 0.2],
    ],
  ]);
  const pInHole = point([0.6, 3.1999999999999997]);
  t.false(
    contains(holedPoly, pInHole),
    "Bug 1A (Point): 1-decimal diagonal hole rejects point strictly inside hole"
  );
  t.false(
    contains(
      holedPoly,
      multiPoint([
        [5, 5],
        [0.6, 3.1999999999999997],
      ])
    ),
    "Bug 1A (MultiPoint): 1-decimal diagonal hole rejects MultiPoint with point inside hole"
  );
  t.false(
    isMultiPointInPoly(
      holedPoly.geometry,
      multiPoint([
        [5, 5],
        [0.6, 3.1999999999999997],
      ]).geometry
    ),
    "Bug 1A (isMultiPointInPoly): rejects MultiPoint entering diagonal hole"
  );
  t.false(
    contains(
      holedPoly,
      lineString([
        [5, 5],
        [0.6, 3.1999999999999997],
      ])
    ),
    "Bug 1A (LineString): 1-decimal diagonal hole rejects line terminating inside hole"
  );

  // 1B. Strict interior FN on slanted diagonal edge (point, line, polygon)
  // Diagonal from [0.1, 0.2] to [1.1, 6.2]: at x = 0.6, exact y_edge = 3.2 - ...
  // Check exact orientation: tri = [[0.1, 0.2], [1.1, 6.2], [0.1, 6.2], [0.1, 0.2]]
  // Note: [0.6, 3.1999999999999997] is strictly ABOVE/LEFT of edge [0.1,0.2]->[1.1,6.2], i.e. strictly inside tri!
  const tri = polygon([
    [
      [0.1, 0.2],
      [1.1, 6.2],
      [0.1, 6.2],
      [0.1, 0.2],
    ],
  ]);
  t.true(
    contains(tri, pInHole),
    "Bug 1B (Point): triangle contains strictly interior point near 1-decimal diagonal"
  );
  t.true(
    contains(
      tri,
      lineString([
        [0.2, 5],
        [0.6, 3.1999999999999997],
      ])
    ),
    "Bug 1B (LineString): triangle contains strictly interior line ending near diagonal"
  );
  t.true(
    contains(
      tri,
      polygon([
        [
          [0.2, 5],
          [0.6, 3.1999999999999997],
          [0.2, 6],
          [0.2, 5],
        ],
      ])
    ),
    "Bug 1B (Polygon): triangle contains polygon with vertex strictly inside near diagonal"
  );
  t.true(
    contains(
      tri,
      lineString([
        [0.6, 3.1999999999999997],
        [0.6, 3.1999999999999997],
      ])
    ),
    "Bug 1B (zero-length LineString): triangle contains degenerate line at strictly interior point"
  );

  // 1C. Strict exterior FP on slanted diagonal edge (tri2 vs pOut = [0.2, 0.3])
  // For tri2 = [[-0.2, 0.1], [0.8, 0.6], [-0.2, 0.6], [-0.2, 0.1]]:
  // exact det = -5.551e-18 (strictly exterior, GEOS False), while point-in-polygon-hao gives +1.388e-17 (interior True)!
  const tri2 = polygon([
    [
      [-0.2, 0.1],
      [0.8, 0.6],
      [-0.2, 0.6],
      [-0.2, 0.1],
    ],
  ]);
  const pOut = point([0.2, 0.3]);
  t.false(
    contains(tri2, pOut),
    "Bug 1C (Point): tri2 rejects strictly exterior [0.2, 0.3] where point-in-polygon-hao flips sign"
  );
  t.false(
    contains(
      tri2,
      multiPoint([
        [0, 0.5],
        [0.2, 0.3],
      ])
    ),
    "Bug 1C (MultiPoint): tri2 rejects MultiPoint containing strictly exterior [0.2, 0.3]"
  );
  t.false(
    contains(
      tri2,
      lineString([
        [0.2, 0.3],
        [0.2, 0.3],
      ])
    ),
    "Bug 1C (zero-length LineString): tri2 rejects degenerate line at strictly exterior [0.2, 0.3]"
  );
  t.false(
    contains(
      tri2,
      lineString([
        [0, 0.5],
        [0.2, 0.3],
      ])
    ),
    "Bug 1C (LineString): tri2 rejects line reaching strictly exterior [0.2, 0.3]"
  );
  t.false(
    contains(
      tri2,
      polygon([
        [
          [0, 0.5],
          [0.2, 0.3],
          [0, 0.55],
          [0, 0.5],
        ],
      ])
    ),
    "Bug 1C (Polygon): tri2 rejects polygon with strictly exterior vertex [0.2, 0.3]"
  );
  // Boundary-alias FP: [[0, 0], [1, 1.5], [0, 1.5], [0, 0]] vs MultiPoint with [0.2, 0.3] (hao_f === 0!)
  const tri2Alias = polygon([
    [
      [0, 0],
      [1, 1.5],
      [0, 1.5],
      [0, 0],
    ],
  ]);
  t.false(
    contains(
      tri2Alias,
      multiPoint([
        [0.1, 1],
        [0.2, 0.3],
      ])
    ),
    "Bug 1C (boundary-alias MultiPoint): rejects MultiPoint where hao_f aliases exterior [0.2, 0.3] to boundary"
  );

  // 1D. Extreme scales (s = 1e-165 underflow and L = 1e160 overflow in float64 det)
  for (const [label, scale] of [
    ["tiny s=1e-165", 1e-165],
    ["huge L=1e160", 1e160],
  ] as const) {
    const extTri = polygon([
      [
        [0, 0],
        [2 * scale, 0],
        [0, 2 * scale],
        [0, 0],
      ],
    ]);
    const extIn = point([0.5 * scale, 0.5 * scale]);
    const extBnd = point([scale, scale]);
    const extOut = point([1.1 * scale, 1.1 * scale]);
    const extLine = lineString([
      [0.2 * scale, 0.2 * scale],
      [0.8 * scale, 0.8 * scale],
    ]);
    const extSubPoly = polygon([
      [
        [0.2 * scale, 0.2 * scale],
        [0.8 * scale, 0.2 * scale],
        [0.2 * scale, 0.8 * scale],
        [0.2 * scale, 0.2 * scale],
      ],
    ]);
    const extOutPoly = polygon([
      [
        [0.2 * scale, 0.2 * scale],
        [1.2 * scale, 1.2 * scale],
        [0.2 * scale, 0.8 * scale],
        [0.2 * scale, 0.2 * scale],
      ],
    ]);

    t.true(
      contains(extTri, extIn),
      `Bug 1D (${label}): triangle contains strictly interior Point`
    );
    t.false(
      contains(extTri, extBnd),
      `Bug 1D (${label}): triangle rejects boundary Point on hypotenuse`
    );
    t.false(
      contains(extTri, extOut),
      `Bug 1D (${label}): triangle rejects strictly exterior Point`
    );
    t.true(
      contains(extTri, extLine),
      `Bug 1D (${label}): triangle contains strictly interior LineString`
    );
    t.true(
      contains(extTri, extSubPoly),
      `Bug 1D (${label}): triangle contains strictly interior Polygon`
    );
    t.false(
      contains(extTri, extOutPoly),
      `Bug 1D (${label}): triangle rejects protruding Polygon`
    );
    t.true(
      contains(
        extTri,
        multiPoint([extIn.geometry.coordinates, extBnd.geometry.coordinates])
      ),
      `Bug 1D (${label}): triangle contains MultiPoint (interior + boundary)`
    );
    t.false(
      contains(
        extTri,
        multiPoint([extIn.geometry.coordinates, extOut.geometry.coordinates])
      ),
      `Bug 1D (${label}): triangle rejects MultiPoint with exterior point`
    );
  }

  // 1E. Malformed unclosed ring contract parity with booleanPointInPolygon
  const unclosedOuter: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
    ],
  };
  const unclosedHole: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [2, 2],
        [4, 2],
        [4, 4],
        [2, 4],
      ],
    ],
  };
  t.throws(
    () => contains(unclosedOuter, point([5, 5])),
    /First and last coordinates in a ring must be the same/,
    "Bug 1E: unclosed outer ring preserves standard ring-closure error"
  );
  t.throws(
    () => contains(unclosedHole, point([5, 5])),
    /First and last coordinates in a ring must be the same/,
    "Bug 1E: unclosed hole ring preserves standard ring-closure error"
  );
  const nullHolePoly = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      null as unknown as number[][],
    ],
  } as Polygon;
  t.true(
    contains(nullHolePoly, point([5, 5])),
    "Bug 1E (null hole): null hole is ignored cleanly without TypeError"
  );
  const malformedHolePoly: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      [[], [2, 2], [4, 2], [4, 4], [2, 4], []],
    ],
  };
  t.true(
    contains(malformedHolePoly, point([1, 3])),
    "Bug 1E (malformed-endpoint hole): hole with empty endpoints does not corrupt ray parity"
  );

  t.end();
});

test("turf-boolean-contains -- Bug 2: findPolygonInteriorPoint exact rational scanline for 1-ULP thin polygons and holes", (t) => {
  const E = Number.EPSILON;
  const big = polygon([
    [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
      [0, 0],
    ],
  ]);

  // 2A. 1-ULP thin horizontal rectangle
  const thinY = polygon([
    [
      [0.5, 1.0],
      [1.5, 1.0],
      [1.5, 1.0 + E],
      [0.5, 1.0 + E],
      [0.5, 1.0],
    ],
  ]);
  t.true(
    contains(big, thinY),
    "Bug 2A: big square contains 1-ULP thin horizontal polygon"
  );
  t.true(
    contains(thinY, thinY),
    "Bug 2A (self): 1-ULP thin horizontal polygon contains itself"
  );
  t.true(
    isPolyInPoly(big, thinY),
    "Bug 2A (isPolyInPoly): big square contains 1-ULP thin horizontal polygon"
  );

  // 2B. 1-ULP thin vertical rectangle
  const thinX = polygon([
    [
      [1.0, 0.5],
      [1.0 + E, 0.5],
      [1.0 + E, 1.5],
      [1.0, 1.5],
      [1.0, 0.5],
    ],
  ]);
  t.true(
    contains(big, thinX),
    "Bug 2B: big square contains 1-ULP thin vertical polygon"
  );
  t.true(
    contains(thinX, thinX),
    "Bug 2B (self): 1-ULP thin vertical polygon contains itself"
  );

  // 2C. 1-ULP x 1-ULP micro-triangle (both X and Y collapse in float64 midpoint!)
  const thinXY = polygon([
    [
      [1.0, 1.0],
      [1.0 + E, 1.0],
      [1.0 + E, 1.0 + E],
      [1.0, 1.0],
    ],
  ]);
  t.true(
    contains(big, thinXY),
    "Bug 2C: big square contains 1-ULP x 1-ULP micro-triangle"
  );
  t.true(
    contains(thinXY, thinXY),
    "Bug 2C (self): 1-ULP x 1-ULP micro-triangle contains itself"
  );

  // 2D. 1-ULP thin hole in outer polygon rejects polygon equal to the hole (interiors disjoint)
  const bigWithThinHole = polygon([
    [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
      [0, 0],
    ],
    [
      [0.5, 1.0],
      [1.5, 1.0],
      [1.5, 1.0 + E],
      [0.5, 1.0 + E],
      [0.5, 1.0],
    ],
  ]);
  t.false(
    contains(bigWithThinHole, thinY),
    "Bug 2D: polygon with 1-ULP thin hole does not contain polygon filling that hole"
  );
  t.true(
    contains(bigWithThinHole, bigWithThinHole),
    "Bug 2D (self): polygon with 1-ULP thin hole contains itself"
  );

  // 2E. Zero-area degenerate polygon still returns false
  const flatPoly = polygon([
    [
      [0.5, 1.0],
      [1.5, 1.0],
      [1.0, 1.0],
      [0.5, 1.0],
    ],
  ]);
  t.false(
    contains(big, flatPoly),
    "Bug 2E: zero-area collinear degenerate polygon has no interior -> false"
  );

  // 2F. Extreme-scale 1-ULP thin polygon (s = 1e-165)
  const s = 1e-165;
  const bigTiny = polygon([
    [
      [0, 0],
      [2 * s, 0],
      [2 * s, 2 * s],
      [0, 2 * s],
      [0, 0],
    ],
  ]);
  const thinTiny = polygon([
    [
      [0.5 * s, s],
      [1.5 * s, s],
      [1.5 * s, s * (1 + E)],
      [0.5 * s, s * (1 + E)],
      [0.5 * s, s],
    ],
  ]);
  t.true(
    contains(bigTiny, thinTiny),
    "Bug 2F: extreme-scale s=1e-165 square contains 1-ULP thin polygon"
  );

  t.end();
});

test("turf-boolean-contains -- Bug 3: exact segment membership for Point/MultiPoint on LineString", (t) => {
  // 3A. Exact repro: line [[0,0],[10,3]] vs [1, 0.3] (fl(0.3)*10 rounds to 3.0 in float64)
  const line = lineString([
    [0, 0],
    [10, 3],
  ]);
  const ptOff = point([1, 0.3]);
  t.false(
    contains(line, ptOff),
    "Bug 3A (Point): [[0,0],[10,3]] rejects [1, 0.3] matching GEOS and LineString containment"
  );
  t.false(
    contains(line, multiPoint([[1, 0.3]])),
    "Bug 3A (MultiPoint): [[0,0],[10,3]] rejects MultiPoint([[1, 0.3]])"
  );
  t.false(
    isMultiPointOnLine(line.geometry, multiPoint([[1, 0.3]]).geometry),
    "Bug 3A (isMultiPointOnLine): rejects [1, 0.3] on [[0,0],[10,3]]"
  );
  t.false(
    contains(
      line,
      lineString([
        [0, 0],
        [1, 0.3],
      ])
    ),
    "Bug 3A (consistency): LineString([[0,0],[1,0.3]]) stays false"
  );

  // 3B. Exact collinear controls remain true (exact dyadic midpoint & closed ring)
  t.true(
    contains(line, point([5, 1.5])),
    "Bug 3B (control): [[0,0],[10,3]] contains exact midpoint [5, 1.5]"
  );
  t.true(
    contains(
      line,
      multiPoint([
        [0, 0],
        [5, 1.5],
        [10, 3],
      ])
    ),
    "Bug 3B (control MultiPoint): [[0,0],[10,3]] contains endpoints + exact interior [5, 1.5]"
  );

  // 3C. Extreme scale Point/MultiPoint on LineString (s = 1e-165, L = 1e160)
  for (const [label, scale] of [
    ["tiny s=1e-165", 1e-165],
    ["huge L=1e160", 1e160],
  ] as const) {
    const extLine = lineString([
      [0, 0],
      [2 * scale, 2 * scale],
    ]);
    t.true(
      contains(extLine, point([scale, scale])),
      `Bug 3C (${label}): line contains exact interior midpoint`
    );
    t.false(
      contains(extLine, point([scale, scale * (1 + Number.EPSILON)])),
      `Bug 3C (${label}): line rejects 1-ULP off-line point`
    );
    t.false(
      contains(extLine, point([0, 0])),
      `Bug 3C (${label}): open line rejects boundary endpoint`
    );
    t.true(
      contains(
        extLine,
        multiPoint([
          [0, 0],
          [scale, scale],
        ])
      ),
      `Bug 3C (${label}): line contains MultiPoint with endpoint + exact interior`
    );
  }

  // 3D. MultiPolygon + MultiLineString uses exact point/line checks too
  const mp = multiPolygon([
    [
      [
        [0, 0],
        [1, 1.5],
        [0, 1.5],
        [0, 0],
      ],
    ],
  ]);
  t.false(
    contains(
      mp,
      multiLineString([
        [
          [0.1, 1],
          [0.2, 0.3],
        ],
      ])
    ),
    "Bug 3D (MultiPolygon/MultiLineString): rejects line ending at strictly exterior [0.2, 0.3]"
  );
  t.false(
    isLineInPoly(
      polygon([
        [
          [0, 0],
          [1, 1.5],
          [0, 1.5],
          [0, 0],
        ],
      ]).geometry,
      lineString([
        [0.1, 1],
        [0.2, 0.3],
      ]).geometry
    ),
    "Bug 3D (isLineInPoly): rejects line ending at strictly exterior [0.2, 0.3]"
  );

  t.end();
});

test("turf-boolean-contains -- Bug 4: doBBoxOverlap unwrapped sub-bboxes inside antimeridian bbox", (t) => {
  // 4A. East-unwrapped sub-bbox inside [170, 0, -170, 10] -> [170, 190]
  t.true(
    doBBoxOverlap([170, 0, -170, 10], [175, 1, 185, 9]),
    "Bug 4A: east-unwrapped [175..185] is inside antimeridian [170..-170]"
  );
  t.true(
    doBBoxOverlap([170, 0, -170, 10], [170, 0, 190, 10]),
    "Bug 4A (exact bounds): east-unwrapped [170..190] equals antimeridian [170..-170]"
  );
  t.false(
    doBBoxOverlap([170, 0, -170, 10], [175, 1, 191, 9]),
    "Bug 4A (overshoot): east-unwrapped [175..191] overshoots [170..190]"
  );

  // 4B. West-unwrapped sub-bbox inside [170, 0, -170, 10] -> [-190, -170]
  t.true(
    doBBoxOverlap([170, 0, -170, 10], [-185, 1, -175, 9]),
    "Bug 4B: west-unwrapped [-185..-175] is inside antimeridian [170..-170]"
  );
  t.true(
    doBBoxOverlap([170, 0, -170, 10], [-190, 0, -170, 10]),
    "Bug 4B (exact bounds): west-unwrapped [-190..-170] equals antimeridian [170..-170]"
  );
  t.false(
    doBBoxOverlap([170, 0, -170, 10], [-191, 1, -175, 9]),
    "Bug 4B (overshoot): west-unwrapped [-191..-175] overshoots [-190..-170]"
  );

  // 4C. Existing 6D antimeridian + east/west unwrapped
  t.true(
    doBBoxOverlap([170, 0, -100, -170, 10, 500], [175, 1, 0, 185, 9, 100]),
    "Bug 4C (6D): east-unwrapped 6D bbox inside 6D antimeridian bbox"
  );
  t.false(
    doBBoxOverlap([170, 0, -170, 10], [169, 1, 185, 9]),
    "Bug 4C (west overshoot on east-unwrapped): [169..185] extends west of 170"
  );
  t.false(
    doBBoxOverlap([170, 0, -170, 10], [-185, 1, -169, 9]),
    "Bug 4C (east overshoot on west-unwrapped): [-185..-169] extends east of -170"
  );
  t.true(
    doBBoxOverlap([170, 0, 190, 10], [175, 1, -175, 9]),
    "Bug 4D (symmetric unwrapped outer): [170..190] contains antimeridian [175..-175]"
  );
  t.true(
    doBBoxOverlap([-190, 0, -170, 10], [175, 1, -175, 9]),
    "Bug 4D (symmetric west-unwrapped outer): [-190..-170] contains antimeridian [175..-175]"
  );
  t.false(
    doBBoxOverlap([170, 0, 184, 10], [175, 1, -175, 9]),
    "Bug 4D (symmetric unwrapped outer too narrow): [170..184] rejects antimeridian [175..-175]"
  );

  t.end();
});

test("turf-boolean-contains -- RFC 7946 §3.1.9 antimeridian-split MultiPolygon seam stitching", (t) => {
  // Standard RFC 7946 §3.1.9 antimeridian-split MultiPolygon: [170..180] U [-180..-170] x [-10..10]
  const amMP = multiPolygon(
    [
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
    {},
    { bbox: [170, -10, -170, 10] }
  );

  // 1. Points on/near antimeridian seam
  t.true(
    contains(amMP, point([180, 0])),
    "amMP contains Point([180, 0]) on stitched seam interior"
  );
  t.true(
    contains(amMP, point([-180, 0])),
    "amMP contains Point([-180, 0]) on stitched seam interior"
  );
  t.false(
    contains(amMP, point([180, 10])),
    "amMP rejects Point([180, 10]) on outer boundary corner"
  );
  t.false(
    contains(amMP, point([180, -10])),
    "amMP rejects Point([180, -10]) on south outer boundary"
  );
  t.false(
    contains(amMP, point([180, 11])),
    "amMP rejects Point([180, 11]) strictly outside"
  );

  // 2. MultiPoint on/across seam (both contains and direct isMultiPointInPoly)
  t.true(
    contains(
      amMP,
      multiPoint([
        [180, 0],
        [180, 1],
      ])
    ),
    "amMP contains MultiPoint([[180, 0], [180, 1]]) along seam"
  );
  t.true(
    contains(
      amMP,
      multiPoint([
        [175, 0],
        [180, 0],
        [-175, 0],
      ])
    ),
    "amMP contains MultiPoint spanning east, seam, and west"
  );
  t.false(
    contains(
      amMP,
      multiPoint([
        [180, 10],
        [180, -10],
      ])
    ),
    "amMP rejects MultiPoint with all points on outer boundary"
  );
  const amMPGeom: MultiPolygon = {
    ...amMP.geometry,
    bbox: [170, -10, -170, 10],
  };
  t.true(
    isMultiPointInPoly(
      amMPGeom,
      multiPoint([
        [180, 0],
        [180, 1],
      ]).geometry
    ),
    "direct isMultiPointInPoly accepts seam MultiPoint on Geometry.bbox"
  );

  // 3. LineString / MultiLineString crossing & lying along seam
  t.true(
    contains(
      amMP,
      lineString([
        [175, 0],
        [-175, 0],
      ])
    ),
    "amMP contains horizontal LineString crossing seam"
  );
  t.true(
    contains(
      amMP,
      lineString([
        [180, -5],
        [180, 5],
      ])
    ),
    "amMP contains vertical LineString strictly inside seam"
  );
  t.true(
    contains(
      amMP,
      multiLineString([
        [
          [180, -5],
          [180, 5],
        ],
        [
          [175, 0],
          [-175, 0],
        ],
      ])
    ),
    "amMP contains MultiLineString with seam and crossing segments"
  );

  // 4. Polygon (wrapped and continuous) & MultiPolygon across seam
  const wrappedInnerPoly = polygon([
    [
      [175, -5],
      [-175, -5],
      [-175, 5],
      [175, 5],
      [175, -5],
    ],
  ]);
  const continuousInnerPoly = polygon([
    [
      [175, -5],
      [185, -5],
      [185, 5],
      [175, 5],
      [175, -5],
    ],
  ]);
  const extendingPoly = polygon([
    [
      [165, -5],
      [-175, -5],
      [-175, 5],
      [165, 5],
      [165, -5],
    ],
  ]);
  t.true(
    contains(amMP, wrappedInnerPoly),
    "amMP contains wrapped antimeridian-crossing Polygon [175..-175]"
  );
  t.true(
    contains(amMP, continuousInnerPoly),
    "amMP contains continuous unwrapped Polygon [175..185]"
  );
  t.true(
    isPolygonInMultiPolygon(amMPGeom, wrappedInnerPoly.geometry),
    "direct isPolygonInMultiPolygon accepts wrapped crossing Polygon"
  );
  t.false(
    contains(amMP, extendingPoly),
    "amMP rejects Polygon extending outside west/east bounds [165..-175]"
  );
  t.true(contains(amMP, amMP), "amMP contains itself");

  // 5A. Antimeridian-split MultiPolygon WITH seam-split hole (Rep A: RFC 7946 C-shape + reverse C-shape)
  const amMPHoleRepA = multiPolygon(
    [
      [
        [
          [170, -10],
          [180, -10],
          [180, -2],
          [178, -2],
          [178, 2],
          [180, 2],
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
          [-180, 2],
          [-178, 2],
          [-178, -2],
          [-180, -2],
          [-180, -10],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );

  // 5B. Antimeridian-split MultiPolygon WITH seam-split hole (Rep B: two half-holes [178..180,-2..2] + [-180..-178,-2..2])
  const amMPHoleRepB = multiPolygon(
    [
      [
        [
          [170, -10],
          [180, -10],
          [180, 10],
          [170, 10],
          [170, -10],
        ],
        [
          [178, -2],
          [178, 2],
          [180, 2],
          [180, -2],
          [178, -2],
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
        [
          [-180, -2],
          [-180, 2],
          [-178, 2],
          [-178, -2],
          [-180, -2],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );

  const polyAvoidingHole = polygon([
    [
      [175, 4],
      [-175, 4],
      [-175, 8],
      [175, 8],
      [175, 4],
    ],
  ]);
  const polyOverlappingHole = polygon([
    [
      [175, -5],
      [-175, -5],
      [-175, 5],
      [175, 5],
      [175, -5],
    ],
  ]);
  const lineCrossingHole = lineString([
    [175, 0],
    [-175, 0],
  ]);
  const lineAvoidingHole = lineString([
    [175, 5],
    [-175, 5],
  ]);

  for (const [label, mpHole] of [
    ["seam-split hole (C-shape)", amMPHoleRepA],
    ["seam-split hole (half-holes)", amMPHoleRepB],
  ] as const) {
    t.false(
      contains(mpHole, point([180, 0])),
      `${label}: Point([180, 0]) inside hole -> false`
    );
    t.false(
      contains(mpHole, point([-180, 0])),
      `${label}: Point([-180, 0]) inside hole -> false`
    );
    t.true(
      contains(mpHole, point([180, 5])),
      `${label}: Point([180, 5]) outside hole on seam -> true`
    );
    t.true(
      contains(mpHole, polyAvoidingHole),
      `${label}: Polygon covering seam avoiding hole -> true`
    );
    t.false(
      contains(mpHole, polyOverlappingHole),
      `${label}: Polygon overlapping seam-split hole -> false`
    );
    t.false(
      contains(mpHole, lineCrossingHole),
      `${label}: LineString crossing seam-split hole -> false`
    );
    t.true(
      contains(mpHole, lineAvoidingHole),
      `${label}: LineString crossing seam above hole -> true`
    );
  }

  // 6. Reversed windings (CW outer / CCW hole) -> winding invariance
  const amMPReversed = multiPolygon(
    [
      [
        [
          [170, -10],
          [170, 10],
          [180, 10],
          [180, -10],
          [170, -10],
        ],
        [
          [178, -2],
          [180, -2],
          [180, 2],
          [178, 2],
          [178, -2],
        ],
      ],
      [
        [
          [-180, -10],
          [-180, 10],
          [-170, 10],
          [-170, -10],
          [-180, -10],
        ],
        [
          [-180, -2],
          [-178, -2],
          [-178, 2],
          [-180, 2],
          [-180, -2],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -50, -170, 10, 50] }
  );
  t.false(
    contains(amMPReversed, point([180, 0])),
    "reversed CW outer / CCW hole (6D bbox): Point inside hole -> false"
  );
  t.true(
    contains(amMPReversed, point([180, 5])),
    "reversed CW outer / CCW hole (6D bbox): Point on seam outside hole -> true"
  );
  t.true(
    contains(amMPReversed, polyAvoidingHole),
    "reversed CW outer / CCW hole (6D bbox): Polygon avoiding hole -> true"
  );
  t.false(
    contains(amMPReversed, polyOverlappingHole),
    "reversed CW outer / CCW hole (6D bbox): Polygon overlapping hole -> false"
  );

  // 7. Nested island inside seam-split hole (plus hole inside island!)
  const amMPNestedIsland = multiPolygon(
    [
      [
        [
          [170, -10],
          [180, -10],
          [180, -5],
          [175, -5],
          [175, 5],
          [180, 5],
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
          [-180, 5],
          [-175, 5],
          [-175, -5],
          [-180, -5],
          [-180, -10],
        ],
      ],
      [
        [
          [177, -3],
          [180, -3],
          [180, -1],
          [179, -1],
          [179, 1],
          [180, 1],
          [180, 3],
          [177, 3],
          [177, -3],
        ],
      ],
      [
        [
          [-180, -3],
          [-177, -3],
          [-177, 3],
          [-180, 3],
          [-180, 1],
          [-179, 1],
          [-179, -1],
          [-180, -1],
          [-180, -3],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.true(
    contains(amMPNestedIsland, point([180, 7])),
    "nested island: Point on outer ring seam -> true"
  );
  t.false(
    contains(amMPNestedIsland, point([180, 4])),
    "nested island: Point in outer hole -> false"
  );
  t.true(
    contains(amMPNestedIsland, point([180, 2])),
    "nested island: Point on inner island seam -> true"
  );
  t.false(
    contains(amMPNestedIsland, point([180, 0])),
    "nested island: Point in island inner hole -> false"
  );

  // 8. Two seam-split holes touching at a single vertex [180, 0] (pinch vertex test)
  const amMPTouchingHoles = multiPolygon(
    [
      [
        [
          [170, -10],
          [180, -10],
          [180, -4],
          [178, -2],
          [180, 0],
          [178, 2],
          [180, 4],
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
          [-180, 4],
          [-178, 2],
          [-180, 0],
          [-178, -2],
          [-180, -4],
          [-180, -10],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.false(
    contains(amMPTouchingHoles, point([180, 0])),
    "touching holes pinch: Point at shared hole vertex [180, 0] -> false"
  );
  t.false(
    contains(amMPTouchingHoles, point([180, 2])),
    "touching holes pinch: Point inside upper diamond hole -> false"
  );
  t.false(
    contains(amMPTouchingHoles, point([180, -2])),
    "touching holes pinch: Point inside lower diamond hole -> false"
  );
  t.true(
    contains(amMPTouchingHoles, point([180, 6])),
    "touching holes pinch: Point on seam outside holes -> true"
  );

  // 9. Partial seam overlap (L-shaped stitched result: east [-10..10], west [-2..10])
  const amMPPartial = multiPolygon(
    [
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
          [-180, -2],
          [-170, -2],
          [-170, 10],
          [-180, 10],
          [-180, -2],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.true(
    contains(amMPPartial, point([180, 5])),
    "partial seam L-shape: Point on shared interior seam [180, 5] -> true"
  );
  t.false(
    contains(amMPPartial, point([180, -2])),
    "partial seam L-shape: Point at reflex corner [180, -2] -> false"
  );
  t.false(
    contains(amMPPartial, point([180, -6])),
    "partial seam L-shape: Point on exposed vertical boundary [180, -6] -> false"
  );

  // 10. Disjoint antimeridian MultiPolygon (gap around x = 180) -> unchanged!
  const amMPDisjoint = multiPolygon(
    [
      [
        [
          [170, -10],
          [179, -10],
          [179, 10],
          [170, 10],
          [170, -10],
        ],
      ],
      [
        [
          [-179, -10],
          [-170, -10],
          [-170, 10],
          [-179, 10],
          [-179, -10],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.false(
    contains(amMPDisjoint, point([180, 0])),
    "disjoint antimeridian MultiPolygon rejects Point([180, 0]) in gap"
  );
  t.false(
    contains(amMPDisjoint, wrappedInnerPoly),
    "disjoint antimeridian MultiPolygon rejects Polygon bridging gap"
  );
  t.true(
    contains(amMPDisjoint, point([175, 0])),
    "disjoint antimeridian MultiPolygon contains east interior Point"
  );
  t.true(
    contains(amMPDisjoint, point([-175, 0])),
    "disjoint antimeridian MultiPolygon contains west interior Point"
  );

  // 11. Vertex-touching-only antimeridian MultiPolygon at [180, 0] -> NOT stitched!
  const amMPVertexTouch = multiPolygon(
    [
      [
        [
          [170, -10],
          [180, -10],
          [180, 0],
          [170, 0],
          [170, -10],
        ],
      ],
      [
        [
          [-180, 0],
          [-170, 0],
          [-170, 10],
          [-180, 10],
          [-180, 0],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.false(
    contains(amMPVertexTouch, point([180, 0])),
    "vertex-touching-only antimeridian MultiPolygon rejects shared corner [180, 0]"
  );

  // 12. Non-antimeridian edge-sharing MultiPolygon ([0..10] + [10..20]) -> MUST NOT stitch!
  const nonAmEdgeShare = multiPolygon([
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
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
  ]);
  t.false(
    contains(nonAmEdgeShare, point([10, 5])),
    "non-antimeridian edge-sharing MultiPolygon keeps x=10 as boundary (false)"
  );
  t.false(
    contains(
      nonAmEdgeShare,
      polygon([
        [
          [5, 2],
          [15, 2],
          [15, 8],
          [5, 8],
          [5, 2],
        ],
      ])
    ),
    "non-antimeridian edge-sharing MultiPolygon rejects Polygon spanning shared edge"
  );

  // 13. Malformed overlapping same-side seam safely falls back without throwing
  const malformedOverlap: MultiPolygon = {
    type: "MultiPolygon",
    bbox: [170, -10, -170, 10],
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
          [172, -5],
          [180, -5],
          [180, 5],
          [172, 5],
          [172, -5],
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
  };
  t.true(
    contains(malformedOverlap, point([175, 0])),
    "malformed overlapping same-side seam falls back safely and still contains interior point"
  );
  t.false(
    contains(malformedOverlap, point([180, 0])),
    "malformed overlapping same-side seam genuinely falls back (seam x=180 not falsely stitched)"
  );

  // 14. Interior non-seam holes on east & west halves PLUS a seam-split hole
  const amMPMultiHoles = multiPolygon(
    [
      [
        [
          [170, -10],
          [180, -10],
          [180, -2],
          [178, -2],
          [178, 2],
          [180, 2],
          [180, 10],
          [170, 10],
          [170, -10],
        ],
        [
          [172, -3],
          [172, 3],
          [176, 3],
          [176, -3],
          [172, -3],
        ],
      ],
      [
        [
          [-180, -10],
          [-170, -10],
          [-170, 10],
          [-180, 10],
          [-180, 2],
          [-178, 2],
          [-178, -2],
          [-180, -2],
          [-180, -10],
        ],
        [
          [-176, -3],
          [-176, 3],
          [-172, 3],
          [-172, -3],
          [-176, -3],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.false(
    contains(amMPMultiHoles, point([174, 0])),
    "multi-hole stitched MP preserves east interior non-seam hole -> false"
  );
  t.false(
    contains(amMPMultiHoles, point([-174, 0])),
    "multi-hole stitched MP preserves west interior non-seam hole -> false"
  );
  t.false(
    contains(amMPMultiHoles, point([180, 0])),
    "multi-hole stitched MP preserves seam-split hole -> false"
  );
  t.true(
    contains(amMPMultiHoles, point([180, 5])),
    "multi-hole stitched MP contains seam point outside all holes -> true"
  );
  t.false(
    contains(
      amMPMultiHoles,
      polygon([
        [
          [173, -4],
          [-173, -4],
          [-173, 4],
          [173, 4],
          [173, -4],
        ],
      ])
    ),
    "multi-hole stitched MP rejects Polygon overlapping holes -> false"
  );
  t.true(
    contains(
      amMPMultiHoles,
      polygon([
        [
          [173, 5],
          [-173, 5],
          [-173, 8],
          [173, 8],
          [173, 5],
        ],
      ])
    ),
    "multi-hole stitched MP contains Polygon crossing seam above all holes -> true"
  );

  // 15. Interior hole touching seam x=180 at a single vertex [180, 0]
  const amMPHoleTouchSeamVertex = multiPolygon(
    [
      [
        [
          [170, -10],
          [180, -10],
          [180, 10],
          [170, 10],
          [170, -10],
        ],
        [
          [180, 0],
          [176, -2],
          [174, 0],
          [176, 2],
          [180, 0],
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
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.false(
    contains(amMPHoleTouchSeamVertex, point([180, 0])),
    "hole touching seam at vertex: Point([180, 0]) on hole vertex -> false"
  );
  t.false(
    contains(amMPHoleTouchSeamVertex, point([176, 0])),
    "hole touching seam at vertex: Point([176, 0]) inside hole -> false"
  );
  t.true(
    contains(amMPHoleTouchSeamVertex, point([180, 5])),
    "hole touching seam at vertex: Point([180, 5]) on stitched seam -> true"
  );
  t.true(
    contains(amMPHoleTouchSeamVertex, point([180, -5])),
    "hole touching seam at vertex: Point([180, -5]) on stitched seam -> true"
  );
  t.false(
    contains(
      amMPHoleTouchSeamVertex,
      lineString([
        [173, 0],
        [-175, 0],
      ])
    ),
    "hole touching seam at vertex: LineString crossing through hole -> false"
  );

  // 16. Seam-split hole touching outer boundary at a single vertex [180, 0]
  const amMPHoleTouchOuterSeam = multiPolygon(
    [
      [
        [
          [170, 0],
          [180, 0],
          [178, 2],
          [180, 4],
          [180, 10],
          [170, 10],
          [170, 0],
        ],
      ],
      [
        [
          [-180, 0],
          [-170, 0],
          [-170, 10],
          [-180, 10],
          [-180, 4],
          [-178, 2],
          [-180, 0],
        ],
      ],
    ],
    {},
    { bbox: [170, 0, -170, 10] }
  );
  t.false(
    contains(amMPHoleTouchOuterSeam, point([180, 0])),
    "hole touching outer edge at [180, 0]: pinch vertex -> false"
  );
  t.false(
    contains(amMPHoleTouchOuterSeam, point([180, 2])),
    "hole touching outer edge at [180, 0]: inside diamond hole -> false"
  );
  t.true(
    contains(amMPHoleTouchOuterSeam, point([180, 7])),
    "hole touching outer edge at [180, 0]: seam above hole -> true"
  );
  t.true(
    contains(amMPHoleTouchOuterSeam, point([175, 2])),
    "hole touching outer edge at [180, 0]: east interior -> true"
  );
  t.true(
    contains(amMPHoleTouchOuterSeam, point([-175, 2])),
    "hole touching outer edge at [180, 0]: west interior -> true"
  );

  // 17. Multi-band antimeridian split (2 separate stitched bands with holes) + 2-prong C-shape
  const amMPMultiBand = multiPolygon(
    [
      [
        [
          [170, 2],
          [180, 2],
          [180, 10],
          [170, 10],
          [170, 2],
        ],
        [
          [172, 4],
          [172, 8],
          [176, 8],
          [176, 4],
          [172, 4],
        ],
      ],
      [
        [
          [-180, 2],
          [-170, 2],
          [-170, 10],
          [-180, 10],
          [-180, 2],
        ],
      ],
      [
        [
          [170, -10],
          [180, -10],
          [180, -8],
          [178, -8],
          [178, -4],
          [180, -4],
          [180, -2],
          [170, -2],
          [170, -10],
        ],
      ],
      [
        [
          [-180, -10],
          [-170, -10],
          [-170, -2],
          [-180, -2],
          [-180, -4],
          [-178, -4],
          [-178, -8],
          [-180, -8],
          [-180, -10],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.true(
    contains(amMPMultiBand, point([180, 6])),
    "multi-band: Point on north band stitched seam -> true"
  );
  t.false(
    contains(amMPMultiBand, point([174, 6])),
    "multi-band: Point in north band east hole -> false"
  );
  t.false(
    contains(amMPMultiBand, point([180, -6])),
    "multi-band: Point in south band seam-split hole -> false"
  );
  t.true(
    contains(amMPMultiBand, point([180, -3])),
    "multi-band: Point on south band seam above hole -> true"
  );
  t.false(
    contains(amMPMultiBand, point([180, 0])),
    "multi-band: Point in gap between bands -> false"
  );

  const amMPTwoProngC = multiPolygon(
    [
      [
        [
          [170, -10],
          [180, -10],
          [180, -2],
          [170, -2],
          [170, -10],
        ],
      ],
      [
        [
          [170, 2],
          [180, 2],
          [180, 10],
          [170, 10],
          [170, 2],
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
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.true(
    contains(amMPTwoProngC, point([180, 5])),
    "2-prong C-shape: Point on upper stitched seam -> true"
  );
  t.true(
    contains(amMPTwoProngC, point([180, -5])),
    "2-prong C-shape: Point on lower stitched seam -> true"
  );
  t.false(
    contains(amMPTwoProngC, point([180, 0])),
    "2-prong C-shape: Point on exposed bay edge [180, 0] -> false"
  );
  t.true(
    contains(amMPTwoProngC, point([-175, 0])),
    "2-prong C-shape: Point in continuous west spine -> true"
  );

  // 18. Two stitched outer diamonds pinching at single vertex [180, 0] (figure-8 outer pinch)
  const amMPOuterPinchDiamonds = multiPolygon(
    [
      [
        [
          [175, 5],
          [180, 0],
          [180, 10],
          [175, 5],
        ],
      ],
      [
        [
          [-180, 0],
          [-175, 5],
          [-180, 10],
          [-180, 0],
        ],
      ],
      [
        [
          [175, -5],
          [180, -10],
          [180, 0],
          [175, -5],
        ],
      ],
      [
        [
          [-180, -10],
          [-175, -5],
          [-180, 0],
          [-180, -10],
        ],
      ],
    ],
    {},
    { bbox: [175, -10, -175, 10] }
  );
  t.true(
    contains(amMPOuterPinchDiamonds, point([180, 5])),
    "figure-8 outer pinch: Point on upper diamond seam -> true"
  );
  t.true(
    contains(amMPOuterPinchDiamonds, point([180, -5])),
    "figure-8 outer pinch: Point on lower diamond seam -> true"
  );
  t.false(
    contains(amMPOuterPinchDiamonds, point([180, 0])),
    "figure-8 outer pinch: Point at shared pinch vertex [180, 0] -> false"
  );

  // 19. geom2 itself is an RFC 7946 §3.1.9 seam-split MultiPolygon
  const innerSplitMP = multiPolygon(
    [
      [
        [
          [175, -5],
          [180, -5],
          [180, 5],
          [175, 5],
          [175, -5],
        ],
      ],
      [
        [
          [-180, -5],
          [-175, -5],
          [-175, 5],
          [-180, 5],
          [-180, -5],
        ],
      ],
    ],
    {},
    { bbox: [175, -5, -175, 5] }
  );
  const amOuterPoly = polygon(
    [
      [
        [170, -10],
        [-170, -10],
        [-170, 10],
        [170, 10],
        [170, -10],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.true(
    contains(amMP, innerSplitMP),
    "stitched amMP contains inner RFC 7946 split MultiPolygon -> true"
  );
  t.true(
    contains(amOuterPoly, innerSplitMP),
    "antimeridian Polygon contains inner RFC 7946 split MultiPolygon -> true"
  );
  t.true(
    contains(amMPHoleRepA, amMPHoleRepA),
    "seam-split holed MP (Rep A) contains itself -> true"
  );
  t.false(
    contains(amMPHoleRepA, innerSplitMP),
    "seam-split holed MP rejects inner split MultiPolygon overlapping hole -> false"
  );

  // 20. Extreme scale (1e-165 / 1e160) and 1-ULP thin seam-split hole (RationalPoint!)
  const amMPTinyY = multiPolygon(
    [
      [
        [
          [170, -1e-165],
          [180, -1e-165],
          [180, 1e-165],
          [170, 1e-165],
          [170, -1e-165],
        ],
      ],
      [
        [
          [-180, -1e-165],
          [-170, -1e-165],
          [-170, 1e-165],
          [-180, 1e-165],
          [-180, -1e-165],
        ],
      ],
    ],
    {},
    { bbox: [170, -1e-165, -170, 1e-165] }
  );
  t.true(
    contains(amMPTinyY, point([180, 0])),
    "extreme 1e-165 scale seam MP contains Point([180, 0])"
  );
  t.false(
    contains(amMPTinyY, point([180, 1e-165])),
    "extreme 1e-165 scale seam MP rejects boundary Point([180, 1e-165])"
  );

  const amMPHugeY = multiPolygon(
    [
      [
        [
          [170, -1e160],
          [180, -1e160],
          [180, -1e159],
          [178, -1e159],
          [178, 1e159],
          [180, 1e159],
          [180, 1e160],
          [170, 1e160],
          [170, -1e160],
        ],
      ],
      [
        [
          [-180, -1e160],
          [-170, -1e160],
          [-170, 1e160],
          [-180, 1e160],
          [-180, 1e159],
          [-178, 1e159],
          [-178, -1e159],
          [-180, -1e159],
          [-180, -1e160],
        ],
      ],
    ],
    {},
    { bbox: [170, -1e160, -170, 1e160] }
  );
  t.false(
    contains(amMPHugeY, point([180, 0])),
    "extreme 1e160 scale holed seam MP rejects Point inside hole"
  );
  t.true(
    contains(amMPHugeY, point([180, 5e159])),
    "extreme 1e160 scale holed seam MP contains Point on seam outside hole"
  );

  const y1Ulp = 1 + Number.EPSILON;
  const amMP1UlpHole = multiPolygon(
    [
      [
        [
          [170, -10],
          [180, -10],
          [180, 1],
          [178, 1],
          [178, y1Ulp],
          [180, y1Ulp],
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
          [-180, y1Ulp],
          [-178, y1Ulp],
          [-178, 1],
          [-180, 1],
          [-180, -10],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.true(
    contains(amMP1UlpHole, point([180, 0])),
    "1-ULP thin seam-split hole (RationalPoint): Point([180, 0]) outside hole -> true"
  );
  t.false(
    contains(amMP1UlpHole, point([180, 1])),
    "1-ULP thin seam-split hole (RationalPoint): Point([180, 1]) on hole boundary -> false"
  );
  t.false(
    contains(
      amMP1UlpHole,
      polygon([
        [
          [179, 0],
          [-179, 0],
          [-179, 2],
          [179, 2],
          [179, 0],
        ],
      ])
    ),
    "1-ULP thin seam-split hole (RationalPoint): Polygon crossing 1-ULP hole -> false"
  );
  t.true(
    contains(
      amMP1UlpHole,
      polygon([
        [
          [179, 2],
          [-179, 2],
          [-179, 5],
          [179, 5],
          [179, 2],
        ],
      ])
    ),
    "1-ULP thin seam-split hole (RationalPoint): Polygon above 1-ULP hole -> true"
  );

  // 21. Negative zero (-0) on seam + deepFreeze immutability
  const deepFreeze = <T>(obj: T): T => {
    if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
      Object.freeze(obj);
      for (const val of Object.values(obj as Record<string, unknown>))
        deepFreeze(val);
    }
    return obj;
  };
  const amMPNegZero = deepFreeze(
    multiPolygon(
      [
        [
          [
            [170, -10],
            [180, -10],
            [180, -0],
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
            [-180, 0],
            [-180, -10],
          ],
        ],
      ],
      {},
      { bbox: [170, -10, -170, 10] }
    )
  );
  const frozenInnerPoly = deepFreeze(wrappedInnerPoly);
  t.true(
    contains(amMPNegZero, deepFreeze(point([180, -0]))),
    "negative-zero seam & deepFreeze: Point([180, -0]) -> true without mutation"
  );
  t.true(
    contains(amMPNegZero, frozenInnerPoly),
    "negative-zero seam & deepFreeze: wrapped Polygon -> true without mutation"
  );

  // 22. Planar MultiPolygon touching at x=180 with normal bbox (s1 === false) -> MUST NOT stitch!
  const planarTouch180 = multiPolygon(
    [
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
          [180, -10],
          [190, -10],
          [190, 10],
          [180, 10],
          [180, -10],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, 190, 10] }
  );
  t.false(
    contains(planarTouch180, point([180, 0])),
    "planar MultiPolygon touching at x=180 with normal bbox [170..190] MUST NOT stitch -> false"
  );
  t.false(
    contains(planarTouch180, continuousInnerPoly),
    "planar MultiPolygon touching at x=180 rejects Polygon spanning shared edge -> false"
  );

  // 23. Single-side east half-hole + disjoint west half (no cross-antimeridian seam!) -> MUST NOT cancel
  const singleSideHalfHoleDisjoint = multiPolygon(
    [
      [
        [
          [170, -10],
          [180, -10],
          [180, 10],
          [170, 10],
          [170, -10],
        ],
        [
          [178, -2],
          [178, 2],
          [180, 2],
          [180, -2],
          [178, -2],
        ],
      ],
      [
        [
          [-175, -10],
          [-170, -10],
          [-170, 10],
          [-175, 10],
          [-175, -10],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.false(
    contains(singleSideHalfHoleDisjoint, point([180, 5])),
    "single-side half-hole + disjoint west half does not falsely stitch x=180"
  );
  t.true(
    contains(singleSideHalfHoleDisjoint, point([175, 0])),
    "single-side half-hole + disjoint west half still contains east interior point"
  );

  t.end();
});

test("turf-boolean-contains -- reject polygons with non-finite (NaN/Infinity) ring or hole vertices", (t) => {
  const polyInf = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [Infinity, 10],
      [0, 0],
    ],
  ]);
  const polyNaN = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [NaN, 10],
      [0, 0],
    ],
  ]);
  const innerLine = lineString([
    [1, 5],
    [9, 5],
  ]);
  const innerPoly = polygon([
    [
      [0.5, 4],
      [2, 4],
      [2, 6],
      [0.5, 6],
      [0.5, 4],
    ],
  ]);

  // 1. Polygon with Infinity vertex must not break ring closure and return true
  t.false(
    contains(polyInf, point([5, 5])),
    "Polygon with Infinity vertex rejects interior Point([5, 5])"
  );
  t.false(
    contains(polyInf, point([5, 0])),
    "Polygon with Infinity vertex rejects Point on earlier finite edge"
  );
  t.false(
    contains(polyInf, multiPoint([[5, 5]])),
    "Polygon with Infinity vertex rejects MultiPoint([[5, 5]])"
  );
  t.false(
    contains(polyInf, innerLine),
    "Polygon with Infinity vertex rejects LineString"
  );
  t.false(
    contains(polyInf, innerPoly),
    "Polygon with Infinity vertex rejects Polygon"
  );

  // 2. Polygon with NaN vertex rejects Point, LineString, Polygon, MultiPolygon
  t.false(
    contains(polyNaN, point([5, 5])),
    "Polygon with NaN vertex rejects Point([5, 5])"
  );
  t.false(
    contains(polyNaN, innerLine),
    "Polygon with NaN vertex rejects LineString([[1,5],[9,5]])"
  );
  t.false(
    contains(polyNaN, innerPoly),
    "Polygon with NaN vertex rejects Polygon([0.5..2, 4..6])"
  );
  t.false(
    contains(polyNaN, multiPolygon([innerPoly.geometry.coordinates])),
    "Polygon with NaN vertex rejects MultiPolygon"
  );
  t.false(
    isPolyInPoly(polyNaN, innerPoly),
    "isPolyInPoly directly rejects outer Polygon with NaN vertex"
  );

  // 3. Holed Polygon with NaN / ±Infinity in hole rejects entire polygon (no parity corruption, no silent hole drop)
  const cleanOuter = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const badHoles = [
    {
      label: "NaN hole",
      hole: [
        [3, 3],
        [7, 3],
        [7, 7],
        [NaN, 7],
        [3, 3],
      ],
    },
    {
      label: "Infinity hole",
      hole: [
        [3, 3],
        [7, 3],
        [7, 7],
        [Infinity, 7],
        [3, 3],
      ],
    },
    {
      label: "-Infinity hole",
      hole: [
        [3, 3],
        [7, 3],
        [7, 7],
        [-Infinity, 7],
        [3, 3],
      ],
    },
    {
      label: "NaN endpoint hole",
      hole: [
        [NaN, 3],
        [7, 3],
        [7, 7],
        [3, 7],
        [NaN, 3],
      ],
    },
  ];
  const cornerPoly = polygon([
    [
      [0.5, 0.5],
      [2, 0.5],
      [2, 2],
      [0.5, 2],
      [0.5, 0.5],
    ],
  ]);
  for (const { label, hole } of badHoles) {
    const holed: Polygon = { type: "Polygon", coordinates: [cleanOuter, hole] };
    t.false(
      contains(holed, point([1, 5])),
      `Holed Polygon (${label}) rejects Point([1, 5])`
    );
    t.false(
      contains(holed, point([5, 5])),
      `Holed Polygon (${label}) rejects Point([5, 5])`
    );
    t.false(
      contains(holed, point([8, 5])),
      `Holed Polygon (${label}) rejects Point([8, 5])`
    );
    t.false(
      contains(holed, point([1, 1])),
      `Holed Polygon (${label}) rejects Point([1, 1])`
    );
    t.false(
      contains(
        holed,
        lineString([
          [1, 1],
          [9, 1],
        ])
      ),
      `Holed Polygon (${label}) rejects LineString([[1,1],[9,1]])`
    );
    t.false(
      contains(holed, cornerPoly),
      `Holed Polygon (${label}) rejects Polygon([0.5..2, 0.5..2])`
    );
  }

  // 4. MultiPolygon with clean member + non-finite member keeps clean member valid and rejects bad member
  const mpCleanAndInf = multiPolygon([
    [cleanOuter],
    [
      [
        [20, 0],
        [30, 0],
        [30, 10],
        [Infinity, 10],
        [20, 0],
      ],
    ],
  ]);
  const mpBadHoleThenClean = multiPolygon([
    [
      [
        [20, 0],
        [30, 0],
        [30, 10],
        [20, 10],
        [20, 0],
      ],
      [
        [23, 3],
        [27, 3],
        [27, 7],
        [NaN, 7],
        [23, 3],
      ],
    ],
    [cleanOuter],
  ]);
  t.true(
    contains(mpCleanAndInf, point([5, 5])),
    "MP(clean + Inf member) still contains Point([5, 5]) in clean member"
  );
  t.false(
    contains(mpCleanAndInf, point([25, 5])),
    "MP(clean + Inf member) rejects Point([25, 5]) in Inf member"
  );
  t.true(
    contains(mpCleanAndInf, innerLine),
    "MP(clean + Inf member) still contains LineString in clean member"
  );
  t.false(
    contains(
      mpCleanAndInf,
      lineString([
        [21, 5],
        [29, 5],
      ])
    ),
    "MP(clean + Inf member) rejects LineString in Inf member"
  );
  t.true(
    contains(mpCleanAndInf, multiLineString([innerLine.geometry.coordinates])),
    "MP(clean + Inf member) still contains MultiLineString in clean member"
  );
  t.true(
    contains(mpCleanAndInf, innerPoly),
    "MP(clean + Inf member) still contains Polygon in clean member"
  );
  t.true(
    contains(mpBadHoleThenClean, point([5, 5])),
    "MP(NaN-hole member + clean member) still contains Point([5, 5]) in clean member"
  );
  t.false(
    contains(mpBadHoleThenClean, point([21, 1])),
    "MP(NaN-hole member + clean member) rejects Point([21, 1]) in NaN-hole member"
  );

  // 5. Clean outer Polygon rejects inner Polygon with NaN/Infinity in outer ring or hole
  const cleanPoly = polygon([cleanOuter]);
  t.false(
    contains(
      cleanPoly,
      polygon([
        [
          [2, 2],
          [8, 2],
          [8, 8],
          [NaN, 8],
          [2, 2],
        ],
      ])
    ),
    "clean Polygon rejects inner Polygon with NaN outer vertex"
  );
  t.false(
    contains(
      cleanPoly,
      polygon([
        [
          [1, 1],
          [9, 1],
          [9, 9],
          [1, 9],
          [1, 1],
        ],
        [
          [3, 3],
          [7, 3],
          [7, 7],
          [Infinity, 7],
          [3, 3],
        ],
      ])
    ),
    "clean Polygon rejects inner Polygon with Infinity hole vertex"
  );

  // 6. Antimeridian-bbox Polygon with NaN vertex is rejected cleanly without stitching
  const amBadPoly = polygon(
    [
      [
        [170, -10],
        [-170, -10],
        [-170, 10],
        [170, NaN],
        [170, -10],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.false(
    contains(amBadPoly, point([175, 0])),
    "antimeridian-bbox Polygon with NaN vertex rejects Point([175, 0])"
  );

  // 7. Unclosed finite-endpoint ring (length >= 3) still preserves standard ring-closure Error
  const unclosed3: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
      ],
    ],
  };
  t.throws(
    () => contains(unclosed3, point([5, 5])),
    /First and last coordinates in a ring must be the same/,
    "unclosed 3-vertex finite ring preserves standard ring-closure error"
  );

  // 8. Antimeridian MultiPolygon with clean Pacific member + NaN/Infinity member keeps AM alignment & seam stitching
  const amMpCleanAndNaN = multiPolygon(
    [
      [
        [
          [170, -10],
          [-170, -10],
          [-170, 10],
          [170, 10],
          [170, -10],
        ],
      ],
      [
        [
          [175, -5],
          [176, -5],
          [176, 5],
          [NaN, 5],
          [175, -5],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.false(
    contains(amMpCleanAndNaN, point([0, 0])),
    "AM MP(clean + NaN) rejects Prime Meridian Point([0, 0])"
  );
  t.false(
    contains(
      amMpCleanAndNaN,
      lineString([
        [0, 0],
        [1, 0],
      ])
    ),
    "AM MP(clean + NaN) rejects Prime Meridian LineString"
  );
  t.false(
    contains(
      amMpCleanAndNaN,
      polygon([
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ],
      ])
    ),
    "AM MP(clean + NaN) rejects Prime Meridian Polygon"
  );
  t.true(
    contains(amMpCleanAndNaN, point([175, 0])),
    "AM MP(clean + NaN) still contains Pacific Point([175, 0])"
  );

  const amSeamSplitPlusInf = multiPolygon(
    [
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
      [
        [
          [175, -5],
          [176, -5],
          [176, 5],
          [Infinity, 5],
          [175, -5],
        ],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  t.true(
    contains(amSeamSplitPlusInf, point([180, 0])),
    "AM seam-split MP + Infinity member still stitches seam for Point([180, 0])"
  );

  // 9. Antimeridian Polygon with Bug 1E null hole (container or containee) does not throw TypeError
  const amNullHole = {
    type: "Polygon",
    bbox: [170, -10, -170, 10],
    coordinates: [
      [
        [170, -10],
        [-170, -10],
        [-170, 10],
        [170, 10],
        [170, -10],
      ],
      null,
    ],
  } as unknown as Polygon;
  t.true(
    contains(amNullHole, point([175, 0])),
    "AM Polygon with null hole does not throw TypeError"
  );
  const amCleanPoly = polygon(
    [
      [
        [170, -10],
        [-170, -10],
        [-170, 10],
        [170, 10],
        [170, -10],
      ],
    ],
    {},
    { bbox: [170, -10, -170, 10] }
  );
  const innerNullHole = {
    type: "Polygon",
    coordinates: [
      [
        [172, -2],
        [174, -2],
        [174, 2],
        [172, 2],
        [172, -2],
      ],
      null,
    ],
  } as unknown as Polygon;
  t.true(
    contains(amCleanPoly, innerNullHole),
    "AM clean Polygon vs inner Polygon with null hole does not throw TypeError"
  );

  t.end();
});
