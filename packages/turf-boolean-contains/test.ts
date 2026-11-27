import { glob } from "glob";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { Feature, MultiPoint, MultiPolygon, Point, Polygon } from "geojson";
import {
  lineString,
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
  isPolyInPoly,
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
