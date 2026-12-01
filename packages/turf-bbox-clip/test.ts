import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { point, feature, featureCollection } from "@turf/helpers";
import { bbox as turfBBox } from "@turf/bbox";
import { bboxClip } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

const fixtures = fs.readdirSync(directories.in).map((filename) => {
  return {
    filename,
    name: path.parse(filename).name,
    geojson: loadJsonFileSync(directories.in + filename),
  };
});

test("turf-bbox-clip", (t) => {
  for (const fixture of fixtures) {
    const filename = fixture.filename;
    const name = fixture.name;
    const geojson = fixture.geojson;
    const feature = geojson.features[0];
    const bbox = turfBBox(geojson.features[1]);
    const clipped = bboxClip(feature, bbox);
    const results = featureCollection([
      colorize(feature, "#080"),
      colorize(clipped, "#F00"),
      colorize(geojson.features[1], "#00F", 3),
    ]);

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEquals(results, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

test("turf-bbox-clip -- throws", (t) => {
  t.throws(
    () => bboxClip(point([5, 10]), [-180, -90, 180, 90]),
    /geometry Point not supported/
  );
  t.end();
});

function colorize(feature, color, width) {
  color = color || "#F00";
  width = width || 6;
  feature.properties = {
    stroke: color,
    fill: color,
    "stroke-width": width,
    "fill-opacity": 0.1,
  };
  return feature;
}

test("turf-bbox-clip -- null geometries", (t) => {
  t.throws(
    () => bboxClip(feature(null), [-180, -90, 180, 90]),
    "coords must be GeoJSON Feature, Geometry Object or an Array"
  );
  t.end();
});

const squareRing = (
  x0: number,
  y0: number,
  x1: number,
  y1: number
): number[][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];

const squareRingCW = (
  x0: number,
  y0: number,
  x1: number,
  y1: number
): number[][] => [
  [x0, y0],
  [x0, y1],
  [x1, y1],
  [x1, y0],
  [x0, y0],
];

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function assertCleanError(t: test.Test, fn: () => unknown, label: string) {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  t.ok(
    caught instanceof Error && !(caught instanceof TypeError),
    `${label} throws clean Error`
  );
}

test("turf-bbox-clip -- MultiPolygon filters empty clipped sub-polygons", (t) => {
  const partial = feature(
    {
      type: "MultiPolygon",
      coordinates: [[squareRing(0, 0, 5, 5)], [squareRing(20, 20, 25, 25)]],
    },
    { id: 1 }
  );
  const clippedPartial = bboxClip(partial, [0, 0, 10, 10]);
  t.equal(clippedPartial.geometry.type, "MultiPolygon");
  t.deepEqual(clippedPartial.geometry.coordinates, [[squareRing(0, 0, 5, 5)]]);
  t.deepEqual(clippedPartial.properties, { id: 1 });

  const allOutside = feature(
    {
      type: "MultiPolygon",
      coordinates: [[squareRing(20, 20, 25, 25)], [squareRing(30, 30, 35, 35)]],
    },
    { id: 2 }
  );
  const clippedAllOutside = bboxClip(allOutside, [0, 0, 10, 10]);
  t.equal(clippedAllOutside.geometry.type, "MultiPolygon");
  t.deepEqual(clippedAllOutside.geometry.coordinates, []);
  t.deepEqual(clippedAllOutside.properties, { id: 2 });

  const emptyMulti = feature({
    type: "MultiPolygon",
    coordinates: [],
  });
  t.deepEqual(
    bboxClip(emptyMulti, [0, 0, 10, 10]).geometry.coordinates,
    [],
    "empty MultiPolygon stays empty"
  );
  t.end();
});

test("turf-bbox-clip -- degenerate edge/corner touches, holes, and tangent lines", (t) => {
  const unitPoly = feature({
    type: "Polygon",
    coordinates: [squareRing(0, 0, 10, 10)],
  });
  t.deepEqual(
    bboxClip(unitPoly, [10, 0, 20, 10]).geometry.coordinates,
    [],
    "adjacent edge-touching polygon returns empty Polygon"
  );
  t.deepEqual(
    bboxClip(unitPoly, [10, 10, 20, 20]).geometry.coordinates,
    [],
    "corner-touching polygon returns empty Polygon"
  );

  const collinearEdgePoly = feature({
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 5],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  });
  t.deepEqual(
    bboxClip(collinearEdgePoly, [10, 0, 20, 10]).geometry.coordinates,
    [],
    "edge-touching polygon with extra collinear vertex returns empty Polygon"
  );

  const degeneratePointPoly = feature({
    type: "Polygon",
    coordinates: [
      [
        [5, 5],
        [5, 5],
        [5, 5],
        [5, 5],
      ],
    ],
  });
  t.deepEqual(
    bboxClip(degeneratePointPoly, [0, 0, 10, 10]).geometry.coordinates,
    [],
    "zero-area point-collapsed polygon returns empty Polygon"
  );

  const touchingHolePoly = feature({
    type: "Polygon",
    coordinates: [squareRing(0, 0, 20, 20), squareRingCW(10, 2, 18, 8)],
  });
  t.deepEqual(
    bboxClip(touchingHolePoly, [0, 0, 10, 10]).geometry.coordinates,
    [squareRing(0, 0, 10, 10)],
    "outside hole touching bbox edge is dropped"
  );

  const bboxInsideHolePoly = feature({
    type: "Polygon",
    coordinates: [squareRing(0, 0, 20, 20), squareRingCW(2, 2, 18, 18)],
  });
  t.deepEqual(
    bboxClip(bboxInsideHolePoly, [5, 5, 15, 15]).geometry.coordinates,
    [],
    "bbox strictly inside hole returns empty Polygon"
  );

  const tangent3 = feature({
    type: "LineString",
    coordinates: [
      [0, 20],
      [10, 10],
      [20, 0],
    ],
  });
  t.deepEqual(
    bboxClip(tangent3, [0, 0, 10, 10]).geometry,
    { type: "MultiLineString", coordinates: [] },
    "3-point corner-tangent LineString returns empty MultiLineString"
  );

  const tangent2 = feature({
    type: "LineString",
    coordinates: [
      [0, 20],
      [20, 0],
    ],
  });
  t.deepEqual(
    bboxClip(tangent2, [0, 0, 10, 10]).geometry,
    { type: "MultiLineString", coordinates: [] },
    "2-point corner-tangent LineString returns empty MultiLineString"
  );

  const tangentThenReenter = feature({
    type: "LineString",
    coordinates: [
      [0, 20],
      [10, 10],
      [20, 0],
      [20, 5],
      [5, 5],
    ],
  });
  t.deepEqual(
    bboxClip(tangentThenReenter, [0, 0, 10, 10]).geometry,
    {
      type: "LineString",
      coordinates: [
        [10, 5],
        [5, 5],
      ],
    },
    "corner touch followed by re-entry emits only valid segment"
  );

  const midEdgeLine = feature({
    type: "LineString",
    coordinates: [
      [5, 5],
      [10, 5],
      [15, 5],
    ],
  });
  t.deepEqual(
    bboxClip(midEdgeLine, [0, 0, 10, 10]).geometry,
    {
      type: "LineString",
      coordinates: [
        [5, 5],
        [10, 5],
      ],
    },
    "mid-vertex on bbox edge produces no consecutive duplicates"
  );

  const enterEdgeLine = feature({
    type: "LineString",
    coordinates: [
      [-5, 5],
      [0, 5],
      [5, 5],
    ],
  });
  t.deepEqual(
    bboxClip(enterEdgeLine, [0, 0, 10, 10]).geometry,
    {
      type: "LineString",
      coordinates: [
        [0, 5],
        [5, 5],
      ],
    },
    "entry vertex on bbox edge produces no consecutive duplicates"
  );

  const cwPoly = feature({
    type: "Polygon",
    coordinates: [squareRingCW(0, 0, 20, 20)],
  });
  t.deepEqual(
    bboxClip(cwPoly, [0, 0, 10, 10]).geometry.coordinates,
    [squareRingCW(0, 0, 10, 10)],
    "CW outer ring winding preserved"
  );

  const extLonHoled = feature({
    type: "Polygon",
    coordinates: [squareRing(175, 0, 195, 10), squareRingCW(178, 2, 182, 8)],
  });
  t.deepEqual(
    bboxClip(extLonHoled, [170, 0, 190, 10]).geometry.coordinates,
    [squareRing(175, 0, 190, 10), squareRingCW(178, 2, 182, 8)],
    "extended-lon holed polygon clips accurately"
  );
  t.end();
});

test("turf-bbox-clip -- 6-element 3D bbox and 3D Z interpolation", (t) => {
  const poly = feature({
    type: "Polygon",
    coordinates: [squareRing(0, 0, 20, 20)],
  });
  t.deepEqual(
    bboxClip(poly, [0, 0, 0, 10, 10, 100]).geometry.coordinates,
    [squareRing(0, 0, 10, 10)],
    "6-element RFC 7946 bbox maps [minX, minY, maxX, maxY]"
  );

  const poly3d = feature({
    type: "Polygon",
    coordinates: [
      [
        [0, 0, 100],
        [20, 0, 200],
        [20, 20, 300],
        [0, 20, 400],
        [0, 0, 100],
      ],
    ],
  });
  t.deepEqual(
    bboxClip(poly3d, [0, 0, 10, 10]).geometry.coordinates,
    [
      [
        [0, 0, 100],
        [10, 0, 150],
        [10, 10, 250],
        [0, 10, 250],
        [0, 0, 100],
      ],
    ],
    "3D polygon linearly interpolates Z at all clipped intersections"
  );

  const line3d = feature({
    type: "LineString",
    coordinates: [
      [-10, 5, 0],
      [20, 5, 300],
    ],
  });
  t.deepEqual(
    bboxClip(line3d, [0, 0, -50, 10, 10, 500]).geometry.coordinates,
    [
      [0, 5, 100],
      [10, 5, 200],
    ],
    "3D line with 6-element bbox interpolates Z at entry and exit"
  );

  assertCleanError(
    t,
    () => bboxClip(poly, [0, 0, 100, 10, 10, 0]),
    "inverted 6-element bbox Z"
  );
  assertCleanError(
    t,
    () => bboxClip(poly, [0, 0, 0, 10, 10, Number.NaN]),
    "non-finite 6-element bbox Z"
  );
  t.end();
});

test("turf-bbox-clip -- validation and clean errors", (t) => {
  const validPoly = feature({
    type: "Polygon",
    coordinates: [squareRing(0, 0, 5, 5)],
  });
  const callUnsafe = bboxClip as unknown as (a: unknown, b: unknown) => unknown;

  assertCleanError(t, () => callUnsafe(null, [0, 0, 10, 10]), "null feature");
  assertCleanError(
    t,
    () => callUnsafe(undefined, [0, 0, 10, 10]),
    "undefined feature"
  );
  assertCleanError(
    t,
    () => callUnsafe(feature(null), [0, 0, 10, 10]),
    "Feature(null)"
  );
  assertCleanError(t, () => callUnsafe({}, [0, 0, 10, 10]), "empty object");
  t.throws(
    () =>
      callUnsafe(
        { type: "GeometryCollection", geometries: [] },
        [0, 0, 10, 10]
      ),
    /geometry GeometryCollection not supported/
  );

  assertCleanError(t, () => callUnsafe(validPoly, null), "null bbox");
  assertCleanError(t, () => callUnsafe(validPoly, [0, 0, 10]), "3-elem bbox");
  assertCleanError(
    t,
    () => callUnsafe(validPoly, [0, 0, 10, 10, 20]),
    "5-elem bbox"
  );
  assertCleanError(
    t,
    () => callUnsafe(validPoly, [10, 0, 0, 10]),
    "inverted X bbox"
  );
  assertCleanError(
    t,
    () => callUnsafe(validPoly, [0, 10, 10, 0]),
    "inverted Y bbox"
  );
  assertCleanError(
    t,
    () => callUnsafe(validPoly, [Number.NaN, 0, 10, 10]),
    "NaN bbox"
  );
  assertCleanError(
    t,
    () => callUnsafe(validPoly, [0, 0, Number.POSITIVE_INFINITY, 10]),
    "Infinity bbox"
  );
  const sparseBBox: unknown[] = [0, 0, 10, 10];
  delete sparseBBox[1];
  assertCleanError(t, () => callUnsafe(validPoly, sparseBBox), "sparse bbox");

  assertCleanError(
    t,
    () => callUnsafe({ type: "LineString", coordinates: [] }, [0, 0, 10, 10]),
    "empty LineString"
  );
  assertCleanError(
    t,
    () =>
      callUnsafe({ type: "LineString", coordinates: [[5, 5]] }, [0, 0, 10, 10]),
    "1-point LineString"
  );
  assertCleanError(
    t,
    () =>
      callUnsafe(
        {
          type: "MultiLineString",
          coordinates: [
            [],
            [
              [0, 5],
              [10, 5],
            ],
          ],
        },
        [0, 0, 10, 10]
      ),
    "MultiLineString containing empty line"
  );
  assertCleanError(
    t,
    () => callUnsafe({ type: "Polygon", coordinates: [[]] }, [0, 0, 10, 10]),
    "Polygon with empty ring"
  );
  assertCleanError(
    t,
    () =>
      callUnsafe(
        {
          type: "Polygon",
          coordinates: [
            [
              [0, 0],
              [10, 0],
              [10, 10],
              [0, 10],
            ],
          ],
        },
        [0, 0, 10, 10]
      ),
    "Polygon with unclosed ring"
  );
  assertCleanError(
    t,
    () =>
      callUnsafe(
        {
          type: "Polygon",
          coordinates: [
            [
              [0, 0],
              [Number.NaN, 0],
              [10, 10],
              [0, 10],
              [0, 0],
            ],
          ],
        },
        [0, 0, 10, 10]
      ),
    "Polygon with NaN coord"
  );
  assertCleanError(
    t,
    () =>
      callUnsafe(
        {
          type: "LineString",
          coordinates: [
            [5, 5],
            [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
          ],
        },
        [0, 0, 10, 10]
      ),
    "LineString with Infinity coord"
  );
  assertCleanError(
    t,
    () =>
      callUnsafe(
        {
          type: "LineString",
          coordinates: [
            [0, 5, Number.NaN],
            [10, 5, 10],
          ],
        },
        [0, 0, 10, 10]
      ),
    "LineString with NaN Z coord"
  );
  const sparseLine: unknown[] = [
    [0, 5],
    [5, 5],
    [10, 5],
  ];
  delete sparseLine[1];
  assertCleanError(
    t,
    () =>
      callUnsafe(
        { type: "LineString", coordinates: sparseLine },
        [0, 0, 10, 10]
      ),
    "sparse LineString coordinates"
  );

  t.deepEqual(
    bboxClip({ type: "Polygon", coordinates: [] }, [0, 0, 10, 10]).geometry,
    { type: "Polygon", coordinates: [] },
    "empty Polygon container returns empty Polygon"
  );
  t.deepEqual(
    bboxClip({ type: "MultiLineString", coordinates: [] }, [0, 0, 10, 10])
      .geometry,
    { type: "MultiLineString", coordinates: [] },
    "empty MultiLineString container returns empty MultiLineString"
  );
  t.end();
});

test("turf-bbox-clip -- non-aliasing and deeply frozen inputs", (t) => {
  const polyProps = { tag: "poly" };
  const inputPoly = feature(
    {
      type: "Polygon",
      coordinates: [squareRing(2, 2, 8, 8)],
    },
    polyProps
  );
  const clippedPoly = bboxClip(inputPoly, [0, 0, 10, 10]);
  t.notEqual(clippedPoly.properties, polyProps, "polygon properties cloned");
  const outRing = clippedPoly.geometry.coordinates[0] as number[][];
  t.notEqual(
    outRing[0],
    outRing[outRing.length - 1],
    "closing ring vertex is not aliased to first vertex"
  );
  t.notOk(
    outRing.some((pt) => inputPoly.geometry.coordinates[0].includes(pt)),
    "polygon output vertices are not aliased to input"
  );
  outRing[0][0] = 999;
  (clippedPoly.properties as Record<string, unknown>).tag = "mutated";
  t.equal(inputPoly.geometry.coordinates[0][0][0], 2, "input coords intact");
  t.equal(polyProps.tag, "poly", "input properties intact");

  const lineProps = { tag: "line" };
  const inputLine = feature(
    {
      type: "LineString",
      coordinates: [
        [2, 2],
        [8, 8],
      ],
    },
    lineProps
  );
  const clippedLine = bboxClip(inputLine, [0, 0, 10, 10]);
  t.notEqual(clippedLine.properties, lineProps, "line properties cloned");
  t.notOk(
    (clippedLine.geometry.coordinates as number[][]).some((pt) =>
      inputLine.geometry.coordinates.includes(pt)
    ),
    "line output vertices are not aliased to input"
  );

  const frozenPoly = deepFreeze(
    feature(
      {
        type: "Polygon",
        coordinates: [squareRing(-5, -5, 15, 15), squareRingCW(2, 2, 8, 8)],
      },
      { frozen: true }
    )
  );
  const frozenBBox = deepFreeze([0, 0, 10, 10] as [
    number,
    number,
    number,
    number,
  ]);
  const clippedFrozen = bboxClip(frozenPoly, frozenBBox);
  t.deepEqual(clippedFrozen.geometry.coordinates, [
    [
      [0, 10],
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ],
    squareRingCW(2, 2, 8, 8),
  ]);
  t.deepEqual(clippedFrozen.properties, { frozen: true });

  const bareGeom = bboxClip(
    {
      type: "Polygon",
      coordinates: [squareRing(0, 0, 20, 20)],
    },
    [0, 0, 10, 10]
  );
  t.deepEqual(bareGeom.properties, {}, "bare geometry gets fresh empty props");
  t.end();
});

test("turf-bbox-clip -- bbox-covering holes with edge vertices, thin frames, and extreme coordinates", (t) => {
  const outer = squareRing(-2, -2, 3, 3);
  const decBBox: [number, number, number, number] = [0, 0, 0.7, 0.7];

  const collinearEdgeHole = [
    [0, 0],
    [0, 0.7],
    [0.3, 0.7],
    [0.7, 0.7],
    [0.7, 0],
    [0, 0],
  ];
  t.deepEqual(
    bboxClip(
      feature({ type: "Polygon", coordinates: [outer, collinearEdgeHole] }),
      decBBox
    ).geometry.coordinates,
    [],
    "bbox-covering hole with collinear edge vertex returns empty Polygon"
  );

  const concaveHole = [
    [-1, -1],
    [-1, 2],
    [0.3, 0.7],
    [2, 2],
    [2, -1],
    [-1, -1],
  ];
  t.deepEqual(
    bboxClip(
      feature({ type: "Polygon", coordinates: [outer, concaveHole] }),
      decBBox
    ).geometry.coordinates,
    [],
    "concave 5-vertex hole touching top bbox edge returns empty Polygon"
  );

  const topBottomOpen = [
    [10.1, -20.3],
    [10.1, -19.6],
    [10.4, -19.6],
    [10.8, -19.6],
    [10.8, -20.3],
    [10.5, -20.3],
  ];
  const offsetOuter = squareRing(8, -22, 13, -17);
  const offsetBBox: [number, number, number, number] = [
    10.1, -20.3, 10.8, -19.6,
  ];
  for (let shift = 0; shift < topBottomOpen.length; shift++) {
    const rot = [
      ...topBottomOpen.slice(shift),
      ...topBottomOpen.slice(0, shift),
    ];
    rot.push([rot[0][0], rot[0][1]]);
    t.deepEqual(
      bboxClip(
        feature({ type: "Polygon", coordinates: [offsetOuter, rot] }),
        offsetBBox
      ).geometry.coordinates,
      [],
      `cyclic-start rotated CW hole (shift=${shift}) returns empty Polygon`
    );
    const rev = rot.slice(0, -1).reverse();
    rev.push([rev[0][0], rev[0][1]]);
    t.deepEqual(
      bboxClip(
        feature({ type: "Polygon", coordinates: [offsetOuter, rev] }),
        offsetBBox
      ).geometry.coordinates,
      [],
      `cyclic-start rotated CCW hole (shift=${shift}) returns empty Polygon`
    );
  }

  const eps = 1e-14;
  const thinFrame = feature({
    type: "Polygon",
    coordinates: [
      squareRing(-1, -1, 2, 2),
      squareRingCW(eps, eps, 1 - eps, 1 - eps),
    ],
  });
  const clippedThin = bboxClip(thinFrame, [0, 0, 1, 1]);
  t.equal(
    clippedThin.geometry.coordinates.length,
    2,
    "1e-14 thin valid frame preserves outer and hole rings"
  );
  t.deepEqual(
    clippedThin.geometry.coordinates[1],
    squareRingCW(eps, eps, 1 - eps, 1 - eps),
    "1e-14 thin frame hole coordinates preserved intact"
  );

  const thinStripHole = [
    [eps, 0],
    [eps, 1],
    [0.5, 1],
    [1, 1],
    [1, 0],
    [eps, 0],
  ];
  const clippedThinStrip = bboxClip(
    feature({
      type: "Polygon",
      coordinates: [squareRing(-1, -1, 2, 2), thinStripHole],
    }),
    [0, 0, 1, 1]
  );
  t.equal(
    clippedThinStrip.geometry.coordinates.length,
    2,
    "1e-14 single-strip valid frame with edge vertex is preserved"
  );

  const hiEdge = 1e308 - 1e300;
  const hiBBox: [number, number, number, number] = [
    hiEdge,
    hiEdge,
    1e308,
    1e308,
  ];
  const extremeLine = bboxClip(
    feature({
      type: "LineString",
      coordinates: [
        [-1e308, -1e308],
        [1e308, 1e308],
      ],
    }),
    hiBBox
  );
  t.equal(extremeLine.geometry.type, "LineString", "extreme 2D line clipped");
  const extCoords = extremeLine.geometry.coordinates as number[][];
  t.equal(extCoords.length, 2, "extreme 2D line has 2 endpoints");
  t.ok(
    extCoords.every(
      (p) =>
        p.every(Number.isFinite) &&
        p[0] >= hiEdge &&
        p[0] <= 1e308 &&
        p[1] >= hiEdge &&
        p[1] <= 1e308
    ),
    "extreme 2D clipped coordinates are finite and inside bbox"
  );
  t.ok(
    Math.abs(extCoords[0][0] - hiEdge) <= 1e-12 * 1e308 &&
      Math.abs(extCoords[0][1] - hiEdge) <= 1e-12 * 1e308,
    "extreme 2D entry endpoint lies accurately on diagonal"
  );
  t.deepEqual(extCoords[1], [1e308, 1e308], "extreme 2D exit endpoint exact");

  const extremeLine3d = bboxClip(
    feature({
      type: "LineString",
      coordinates: [
        [-1e308, -1e308, -1e308],
        [1e308, 1e308, 1e308],
      ],
    }),
    hiBBox
  );
  const ext3d = extremeLine3d.geometry.coordinates as number[][];
  t.equal(ext3d.length, 2, "extreme 3D line has 2 endpoints");
  t.ok(
    ext3d.every((p) => p.length === 3 && p.every(Number.isFinite)),
    "extreme 3D clipped coordinates including Z are finite"
  );
  t.ok(
    Math.abs(ext3d[0][2] - hiEdge) <= 1e-12 * 1e308,
    "extreme 3D interpolated Z lies accurately on diagonal"
  );

  const loEdge = -1e308 + 1e300;
  const extremeNegLine = bboxClip(
    feature({
      type: "LineString",
      coordinates: [
        [-1e308, -1e308],
        [1e308, 1e308],
      ],
    }),
    [-1e308, -1e308, loEdge, loEdge]
  );
  const extNeg = extremeNegLine.geometry.coordinates as number[][];
  t.equal(extNeg.length, 2, "extreme negative-corner line has 2 endpoints");
  t.ok(
    extNeg.every((p) => p.every(Number.isFinite)) &&
      Math.abs(extNeg[1][0] - loEdge) <= 1e-12 * 1e308 &&
      Math.abs(extNeg[1][1] - loEdge) <= 1e-12 * 1e308,
    "extreme negative-corner exit lies accurately on diagonal"
  );
  t.end();
});

test("turf-bbox-clip -- exact dyadic ring area for pinched holes, extreme scales, and collinear rings", (t) => {
  const pinchedOuter = [
    [0, 1],
    [180, 90],
    [100, 0],
    [0, 1],
  ];
  const pinchedHole = [
    [1e-16, 1],
    [100, 1e-16],
    [180, 90],
    [1e-16, 1],
  ];
  const pinchedClipped = bboxClip(
    feature({ type: "Polygon", coordinates: [pinchedOuter, pinchedHole] }),
    [-180, -90, 180, 90]
  );
  t.deepEqual(
    pinchedClipped.geometry.coordinates,
    [pinchedOuter, pinchedHole],
    "WGS84 valid OGC holed polygon with 1e-16 pinched hole is preserved"
  );

  const bigOuter = squareRing(0, 0, 1e160, 1e160);
  const bigHole = squareRingCW(1e158, 1e158, 2e158, 2e158);
  const bigClipped = bboxClip(
    feature({ type: "Polygon", coordinates: [bigOuter, bigHole] }),
    [-1e161, -1e161, 1e161, 1e161]
  );
  t.deepEqual(
    bigClipped.geometry.coordinates,
    [bigOuter, bigHole],
    "1e160 valid holed polygon inside bbox is preserved without overflow"
  );

  const tinyOuter = squareRing(0, 0, 1e-170, 1e-170);
  const tinyClipped = bboxClip(
    feature({ type: "Polygon", coordinates: [tinyOuter] }),
    [-1e-169, -1e-169, 1e-169, 1e-169]
  );
  t.deepEqual(
    tinyClipped.geometry.coordinates,
    [tinyOuter],
    "1e-170 valid polygon inside bbox is preserved without underflow"
  );

  const subnormalOuter = squareRing(0, 0, 1e-315, 1e-315);
  const subnormalClipped = bboxClip(
    feature({ type: "Polygon", coordinates: [subnormalOuter] }),
    [-1e-314, -1e-314, 1e-314, 1e-314]
  );
  t.deepEqual(
    subnormalClipped.geometry.coordinates,
    [subnormalOuter],
    "subnormal 1e-315 valid polygon inside bbox is preserved"
  );

  const collinearHuge = [
    [0, 0],
    [1e200, 1e200],
    [2e200, 2e200],
    [0, 0],
  ];
  t.deepEqual(
    bboxClip(
      feature({ type: "Polygon", coordinates: [collinearHuge] }),
      [0, 0, 2e200, 2e200]
    ).geometry.coordinates,
    [],
    "1e200 collinear zero-area ring is rejected instead of passing via NaN"
  );

  const diamondHugeOuter = [
    [1e200, 0],
    [2e200, 1e200],
    [1e200, 2e200],
    [0, 1e200],
    [1e200, 0],
  ];
  const diamondHugeHole = diamondHugeOuter.slice().reverse();
  t.deepEqual(
    bboxClip(
      feature({
        type: "Polygon",
        coordinates: [diamondHugeOuter, diamondHugeHole],
      }),
      [0, 0, 2e200, 2e200]
    ).geometry.coordinates,
    [],
    "1e200 diamond with identical reversed covering hole returns empty Polygon"
  );

  const exactCollinearDiag = [
    [0.4, 0.7],
    [0.5, 0.5],
    [0.3, 0.9],
    [0.4, 0.7],
  ];
  t.deepEqual(
    bboxClip(
      feature({ type: "Polygon", coordinates: [exactCollinearDiag] }),
      [0, 0, 1, 1]
    ).geometry.coordinates,
    [],
    "exact-collinear diagonal ring with non-zero float64 shoelace is rejected"
  );

  const exactPartitionOuter = squareRing(0, 0, 0.7, 0.3);
  const exactPart1 = squareRingCW(0, 0, 0.1, 0.3);
  const exactPart2 = squareRingCW(0.1, 0, 0.3, 0.3);
  const exactPart3 = squareRingCW(0.3, 0, 0.7, 0.3);
  t.deepEqual(
    bboxClip(
      feature({
        type: "Polygon",
        coordinates: [exactPartitionOuter, exactPart1, exactPart2, exactPart3],
      }),
      [0, 0, 1, 1]
    ).geometry.coordinates,
    [],
    "three contiguous holes whose exact sum equals outer area return empty Polygon"
  );

  const nearCoverOuter = squareRing(0, 0, 1, 1);
  const nearCoverHalf1 = squareRingCW(0, 0, 0.3, 1);
  const nearCoverHalf2 = squareRingCW(0.3 + 1e-16, 0, 1, 1);
  const nearCoverClipped = bboxClip(
    feature({
      type: "Polygon",
      coordinates: [nearCoverOuter, nearCoverHalf1, nearCoverHalf2],
    }),
    [0, 0, 1, 1]
  );
  t.equal(
    nearCoverClipped.geometry.coordinates.length,
    3,
    "two holes leaving 1e-16 strip preserve outer and both hole rings"
  );
  t.end();
});

test("turf-bbox-clip -- underflow-safe and subnormal-safe coordinate interpolation", (t) => {
  const line2dUnderflow = bboxClip(
    feature({
      type: "LineString",
      coordinates: [
        [0, 0],
        [1e-200, 2e-200],
      ],
    }),
    [5e-201, 0, 1e-200, 2e-200]
  );
  t.deepEqual(
    line2dUnderflow.geometry,
    {
      type: "LineString",
      coordinates: [
        [5e-201, 1e-200],
        [1e-200, 2e-200],
      ],
    },
    "2D line at 1e-200 scale interpolates Y without underflowing to 0"
  );

  const line3dUnderflow = bboxClip(
    feature({
      type: "LineString",
      coordinates: [
        [0, 0, 0],
        [1e-160, 0, 1e-170],
      ],
    }),
    [5e-161, -1, 1e-160, 1]
  );
  const coords3d = line3dUnderflow.geometry.coordinates as number[][];
  t.equal(coords3d.length, 2, "3D line at 1e-160/1e-170 has 2 endpoints");
  t.ok(
    Math.abs(coords3d[0][2] - 5e-171) <= 1e-15 * 5e-171,
    "3D line Z at 1e-170 interpolates accurately without underflowing to 0"
  );

  const lineSubnormalProd = bboxClip(
    feature({
      type: "LineString",
      coordinates: [
        [0, 0],
        [1e-160, 2e-160],
      ],
    }),
    [5e-161, 0, 1e-160, 2e-160]
  );
  const coordsSub = lineSubnormalProd.geometry.coordinates as number[][];
  t.ok(
    Math.abs(coordsSub[0][1] - 1e-160) <= 1e-15 * 1e-160,
    "2D line with subnormal diff*num preserves full float64 precision"
  );

  const tinyPolyClip = bboxClip(
    feature({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [2e-200, 0],
          [2e-200, 2e-200],
          [0, 0],
        ],
      ],
    }),
    [1e-200, 0, 2e-200, 2e-200]
  );
  t.deepEqual(
    tinyPolyClip.geometry.coordinates,
    [
      [
        [1e-200, 0],
        [2e-200, 0],
        [2e-200, 2e-200],
        [1e-200, 1e-200],
        [1e-200, 0],
      ],
    ],
    "1e-200 polygon clip interpolates clipped edge vertices accurately"
  );

  const tinyTHugeDiff = bboxClip(
    feature({
      type: "LineString",
      coordinates: [
        [0, 0],
        [1e200, 1e300],
      ],
    }),
    [1e-200, 0, 1e200, 1e300]
  );
  const coordsTinyT = tinyTHugeDiff.geometry.coordinates as number[][];
  t.ok(
    Math.abs(coordsTinyT[0][1] - 1e-100) <= 1e-15 * 1e-100,
    "huge diff with tiny t keeps prod/denom path accurate at 1e-100"
  );
  t.end();
});
