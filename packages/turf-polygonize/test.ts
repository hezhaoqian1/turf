import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { featureEach } from "@turf/meta";
import {
  feature,
  featureCollection,
  geometryCollection,
  lineString,
  multiLineString,
  point,
} from "@turf/helpers";
import type { Feature, Polygon, Position } from "geojson";
import { polygonize } from "./index.js";
import { EdgeRing } from "./lib/EdgeRing.js";
import { Graph } from "./lib/Graph.js";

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

test("turf-polygonize", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    const polygonized = polygonize(geojson);

    const results = featureCollection([]);
    featureEach(geojson, (feature) => results.features.push(colorize(feature)));
    featureEach(polygonized, (feature) =>
      results.features.push(colorize(feature, "#00F", 3))
    );

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEquals(results, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

test("turf-polygonize -- Geometry Support", (t) => {
  const line = lineString([
    [0, 0],
    [1, 1],
    [5, 2],
    [0, 0],
  ]);

  t.assert(polygonize(line.geometry), "line geometry");
  t.end();
});

test("turf-polygonize -- throws", (t) => {
  // const line = lineString([[0, 0], [1, 1]]);

  // t.throws(() => polygonize(line));
  t.end();
});

test("turf-polygonize -- input mutation", (t) => {
  const lines = featureCollection([
    lineString([
      [0, 0],
      [1, 1],
    ]),
    lineString([
      [1, 1],
      [-1, -1],
    ]),
    lineString([
      [-1, -1],
      [0, 0],
    ]),
  ]);
  const linesBefore = JSON.parse(JSON.stringify(lines));
  polygonize(lines);

  t.deepEquals(lines, linesBefore, "input does not mutate");
  t.end();
});

test("turf-polygonize -- duplicate segment", (t) => {
  const lines = featureCollection([
    lineString([
      [0, 0],
      [1, 0],
    ]),
    lineString([
      [1, 0],
      [1, 1],
    ]),
    lineString([
      [1, 1],
      [0, 1],
    ]),
    lineString([
      [0, 1],
      [0, 0],
    ]),
    // Duplicate boundary segment should not prevent polygonization.
    lineString([
      [0, 0],
      [1, 0],
    ]),
  ]);

  const polygonized = polygonize(lines);
  t.equal(
    polygonized.features.length,
    1,
    "returns one polygon for closed ring with duplicate edge"
  );
  t.end();
});

function colorize(feature, color = "#F00", width = 6) {
  feature.properties["fill"] = color;
  feature.properties["fill-opacity"] = 0.3;
  feature.properties["stroke"] = color;
  feature.properties["stroke-width"] = width;
  return feature;
}

function squareCoords(
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Position[] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
    [x0, y0],
  ];
}

function ringArea2D(ring: Position[]): number {
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum +=
      (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
      (ring[i + 1][0] - x0) * (ring[i][1] - y0);
  }
  return Math.abs(sum) / 2;
}

function polygonArea2D(poly: Feature<Polygon>): number {
  const rings = poly.geometry.coordinates;
  let area = ringArea2D(rings[0]);
  for (let i = 1; i < rings.length; i++) {
    area -= ringArea2D(rings[i]);
  }
  return area;
}

function buildManualRing(coords: Position[]): EdgeRing {
  const graph = new Graph();
  const ring = new EdgeRing();
  for (let i = 0; i < coords.length - 1; i++) {
    const from = graph.getNode(coords[i]);
    const to = graph.getNode(coords[i + 1]);
    graph.addEdge(from, to);
    const edge = from.getOuterEdges().find((e) => e.to === to)!;
    ring.push(edge);
  }
  return ring;
}

test("turf-polygonize -- holes attached to shells", (t) => {
  // Concentric 2 squares: outer shell with 1 hole (64) + inner square (36)
  const two = polygonize(
    featureCollection([
      lineString(squareCoords(0, 0, 10, 10)),
      lineString(squareCoords(2, 2, 8, 8)),
    ])
  );
  t.equal(two.features.length, 2, "2 concentric squares yield 2 polygons");
  t.deepEqual(
    two.features.map((f) => f.geometry.coordinates.length - 1).sort(),
    [0, 1],
    "outer polygon has 1 hole and inner polygon has 0 holes"
  );
  const twoAreas = two.features.map(polygonArea2D).sort((a, b) => a - b);
  t.ok(
    Math.abs(twoAreas[0] - 36) < 1e-9 && Math.abs(twoAreas[1] - 64) < 1e-9,
    "areas match 36 and 64"
  );

  // Concentric 3 squares: outer w/ hole (36) + middle w/ hole (48) + inner (16)
  const three = polygonize(
    featureCollection([
      lineString(squareCoords(0, 0, 10, 10)),
      lineString(squareCoords(1, 1, 9, 9)),
      lineString(squareCoords(3, 3, 7, 7)),
    ])
  );
  t.equal(three.features.length, 3, "3 concentric squares yield 3 polygons");
  t.deepEqual(
    three.features.map((f) => f.geometry.coordinates.length - 1).sort(),
    [0, 1, 1],
    "outer and middle shells each get 1 hole"
  );
  const threeTotal = three.features.reduce((s, f) => s + polygonArea2D(f), 0);
  t.ok(Math.abs(threeTotal - 100) < 1e-9, "total area equals 100");

  // Outer with 2 disjoint holes
  const twoHoles = polygonize(
    featureCollection([
      lineString(squareCoords(0, 0, 20, 10)),
      lineString(squareCoords(2, 2, 8, 8)),
      lineString(squareCoords(12, 2, 18, 8)),
    ])
  );
  t.equal(twoHoles.features.length, 3, "outer + 2 inner yield 3 polygons");
  t.deepEqual(
    twoHoles.features.map((f) => f.geometry.coordinates.length - 1).sort(),
    [0, 0, 2],
    "outer polygon attaches both disjoint holes"
  );

  // Bridge connecting outer shell to inner hole is removed cleanly
  const bridged = polygonize(
    featureCollection([
      lineString(squareCoords(0, 0, 10, 10)),
      lineString(squareCoords(2, 2, 8, 8)),
      lineString([
        [0, 0],
        [2, 2],
      ]),
    ])
  );
  t.equal(bridged.features.length, 2, "bridge between outer and inner removed");
  t.deepEqual(
    bridged.features.map((f) => f.geometry.coordinates.length - 1).sort(),
    [0, 1],
    "bridged outer shell still attaches inner hole"
  );

  // MultiLineString with 2 concentric rings
  const mls = polygonize(
    multiLineString([squareCoords(0, 0, 10, 10), squareCoords(2, 2, 8, 8)])
  );
  t.equal(mls.features.length, 2, "MultiLineString concentric yields 2 polys");
  t.end();
});

test("turf-polygonize -- vertex-touching faces and pinched holes", (t) => {
  // Two triangles touching at apex (5, 10)
  const apex = polygonize(
    featureCollection([
      lineString([
        [0, 0],
        [4, 0],
        [5, 10],
        [0, 0],
      ]),
      lineString([
        [5, 10],
        [6, 0],
        [10, 0],
        [5, 10],
      ]),
    ])
  );
  t.equal(
    apex.features.length,
    2,
    "two apex-touching triangles yield 2 polygons (no phantom figure-8)"
  );
  const apexArea = apex.features.reduce((s, f) => s + polygonArea2D(f), 0);
  t.ok(Math.abs(apexArea - 40) < 1e-9, "apex-touching total area is 40");

  // Hole touching outer shell at 1 vertex (0, 0)
  const touched = polygonize(
    featureCollection([
      lineString(squareCoords(0, 0, 10, 10)),
      lineString([
        [0, 0],
        [4, 2],
        [2, 4],
        [0, 0],
      ]),
    ])
  );
  t.equal(touched.features.length, 2, "pinched hole yields 2 polygons");
  const outer = touched.features.find(
    (f) => f.geometry.coordinates.length === 2
  );
  t.ok(outer, "outer shell has 1 separate hole ring");
  t.deepEqual(
    outer?.geometry.coordinates.map((r) => r.length),
    [5, 4],
    "outer and hole rings are minimal (not fused 8-vertex ring)"
  );

  // Two holes touching each other at (5, 5) inside outer shell
  const touchingHoles = polygonize(
    featureCollection([
      lineString(squareCoords(0, 0, 10, 10)),
      lineString(squareCoords(2, 2, 5, 5)),
      lineString(squareCoords(5, 5, 8, 8)),
    ])
  );
  t.equal(touchingHoles.features.length, 3, "two touching holes yield 3 polys");
  const outer2 = touchingHoles.features.find(
    (f) => f.geometry.coordinates.length === 3
  );
  t.ok(outer2, "outer shell has 2 separate minimal hole rings");
  t.deepEqual(
    outer2?.geometry.coordinates.map((r) => r.length),
    [5, 5, 5],
    "each ring has 5 positions"
  );

  // Three triangles meeting at single vertex (degree 6)
  const fan = polygonize(
    featureCollection([
      lineString([
        [0, 0],
        [2, 0],
        [5, 10],
        [0, 0],
      ]),
      lineString([
        [4, 0],
        [6, 0],
        [5, 10],
        [4, 0],
      ]),
      lineString([
        [8, 0],
        [10, 0],
        [5, 10],
        [8, 0],
      ]),
    ])
  );
  t.equal(fan.features.length, 3, "3 triangles at apex yield 3 polygons");
  t.end();
});

test("turf-polygonize -- consecutive duplicate coordinates and ring validity", (t) => {
  const dupVertex = polygonize(
    lineString([
      [0, 0],
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ])
  );
  t.equal(dupVertex.features.length, 1, "consecutive dup vertex ignored");
  t.ok(
    Math.abs(polygonArea2D(dupVertex.features[0]) - 100) < 1e-9,
    "square area is 100"
  );

  const zeroSeg = polygonize(
    lineString([
      [0, 0],
      [0, 0],
    ])
  );
  t.equal(zeroSeg.features.length, 0, "zero-length segment yields 0 polygons");

  const collinear = polygonize(
    lineString([
      [0, 0],
      [5, 5],
      [10, 10],
      [0, 0],
    ])
  );
  t.equal(
    collinear.features.length,
    0,
    "zero-area collinear cycle rejected by EdgeRing.isValid"
  );

  t.equal(new EdgeRing().isValid(), false, "empty EdgeRing is invalid");
  t.end();
});

test("turf-polygonize -- concave shell hole assignment and shared vertices", (t) => {
  const giantShell = buildManualRing([
    [-10, -10],
    [-10, 20],
    [20, 20],
    [20, -10],
    [-10, -10],
  ]);
  const uShell = buildManualRing([
    [0, 0],
    [0, 10],
    [3, 10],
    [3, 2],
    [7, 2],
    [7, 10],
    [10, 10],
    [10, 0],
    [0, 0],
  ]);
  const holeInBay = buildManualRing([
    [3, 4],
    [6, 4],
    [6, 8],
    [3, 8],
    [3, 4],
  ]);
  t.equal(
    EdgeRing.findEdgeRingContaining(holeInBay, [giantShell, uShell]),
    giantShell,
    "hole in concave U-bay assigned to giantShell ([giant, u] order)"
  );
  t.equal(
    EdgeRing.findEdgeRingContaining(holeInBay, [uShell, giantShell]),
    giantShell,
    "hole in concave U-bay assigned to giantShell ([u, giant] order)"
  );

  // Hole sharing all 3 vertices with outer hexagon shell
  const hexShell = buildManualRing([
    [0, 0],
    [2, 6],
    [5, 10],
    [8, 6],
    [10, 0],
    [5, -2],
    [0, 0],
  ]);
  const triHole = buildManualRing([
    [0, 0],
    [10, 0],
    [5, 10],
    [0, 0],
  ]);
  t.equal(
    EdgeRing.findEdgeRingContaining(triHole, [hexShell]),
    hexShell,
    "hole sharing all vertices with shell still matches containing shell"
  );

  // Full polygonize: concave C-shape + square inside its bay inside [0..20]
  const bay = polygonize(
    featureCollection([
      lineString(squareCoords(0, 0, 20, 20)),
      lineString([
        [2, 2],
        [18, 2],
        [18, 5],
        [5, 5],
        [5, 15],
        [18, 15],
        [18, 18],
        [2, 18],
        [2, 2],
      ]),
      lineString(squareCoords(8, 8, 14, 12)),
    ])
  );
  t.equal(bay.features.length, 3, "outer box + C-shape + bay square = 3 polys");
  t.deepEqual(
    bay.features.map((f) => f.geometry.coordinates.length - 1).sort(),
    [0, 0, 2],
    "both C-shape and bay square are holes of outer box (not of C-shape)"
  );

  // High-offset tiny nested squares (float64 origin-shift precision)
  const tiny = polygonize(
    featureCollection([
      lineString(squareCoords(100, 50, 100 + 1e-6, 50 + 1e-6)),
      lineString(squareCoords(100 + 2e-7, 50 + 2e-7, 100 + 8e-7, 50 + 8e-7)),
    ])
  );
  t.equal(tiny.features.length, 2, "high-offset tiny nested squares = 2 polys");
  t.deepEqual(
    tiny.features.map((f) => f.geometry.coordinates.length - 1).sort(),
    [0, 1],
    "high-offset tiny nested squares attach hole cleanly"
  );
  t.end();
});

test("turf-polygonize -- long open polylines without stack overflow", (t) => {
  const longCoords: Position[] = [];
  for (let i = 0; i <= 25000; i++) {
    longCoords.push([i * 0.001, 0]);
  }
  const empty = polygonize(lineString(longCoords));
  t.equal(empty.features.length, 0, "25,000-segment open polyline -> 0 polys");

  const tail: Position[] = [];
  for (let i = 0; i <= 20000; i++) {
    tail.push([10 + i * 0.001, 0]);
  }
  const withTail = polygonize(
    featureCollection([
      lineString([
        [0, 0],
        [10, 0],
        [5, 10],
        [0, 0],
      ]),
      lineString(tail),
    ])
  );
  t.equal(
    withTail.features.length,
    1,
    "triangle with 20,000-segment dangle tail still yields 1 triangle"
  );
  t.end();
});

test("turf-polygonize -- validation, non-finite coords, -0, and no aliasing", (t) => {
  const callBad = (val: unknown) => () =>
    polygonize(val as unknown as Parameters<typeof polygonize>[0]);

  t.throws(
    callBad(
      lineString([
        [0, 0],
        [NaN, 0],
        [1, 1],
        [0, 0],
      ])
    ),
    /finite/i,
    "rejects NaN coordinate"
  );
  t.throws(
    callBad(
      lineString([
        [0, 0],
        [Infinity, 0],
        [1, 1],
        [0, 0],
      ])
    ),
    /finite/i,
    "rejects Infinity coordinate"
  );
  t.throws(
    callBad(
      lineString([
        [0, 0],
        [-Infinity, 0],
        [1, 1],
        [0, 0],
      ])
    ),
    /finite/i,
    "rejects -Infinity coordinate"
  );
  t.throws(
    callBad({ type: "LineString", coordinates: [[NaN, 0]] }),
    /finite/i,
    "rejects single-point LineString with NaN"
  );
  t.throws(
    callBad(
      lineString([
        [0, 0, NaN],
        [1, 0, 1],
        [1, 1, 2],
        [0, 0, 0],
      ])
    ),
    /finite/i,
    "rejects non-finite 3D Z coordinate"
  );

  const sparse: Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 0],
  ];
  delete sparse[1];
  t.throws(
    callBad({ type: "LineString", coordinates: sparse }),
    Error,
    "rejects sparse coordinates array"
  );

  for (const bad of [
    null,
    undefined,
    feature(null),
    featureCollection([lineString(squareCoords(0, 0, 1, 1)), feature(null)]),
    point([0, 0]),
    { type: "FeatureCollection", features: null },
    { type: "GeometryCollection", geometries: null },
    { type: "LineString", coordinates: null },
    { type: "MultiLineString", coordinates: [null] },
  ]) {
    let caught: unknown;
    try {
      polygonize(bad as unknown as Parameters<typeof polygonize>[0]);
    } catch (e) {
      caught = e;
    }
    t.ok(
      caught instanceof Error && !(caught instanceof TypeError),
      `malformed input throws clean Error (not TypeError)`
    );
  }

  // Empty FeatureCollection & GeometryCollection with LineString
  t.equal(
    polygonize(featureCollection([])).features.length,
    0,
    "empty FeatureCollection yields 0 polygons"
  );
  const gcOut = polygonize(
    geometryCollection([
      lineString(squareCoords(0, 0, 10, 10)).geometry,
    ]) as unknown as Parameters<typeof polygonize>[0]
  );
  t.equal(gcOut.features.length, 1, "GeometryCollection of LineString works");

  // -0 normalization, 3D preservation, and zero coordinate aliasing
  const input3d = lineString([
    [-0, 0, 5],
    [10, -0, 6],
    [10, 10, 7],
    [0, 10, 8],
    [0, 0, 5],
  ]);
  const out = polygonize(input3d);
  t.equal(out.features.length, 1, "3D ring with -0 yields 1 polygon");
  const ring = out.features[0].geometry.coordinates[0];
  t.equal(
    ring.some((c) => input3d.geometry.coordinates.includes(c)),
    false,
    "output coordinates do not alias input coordinate arrays"
  );
  t.notEqual(
    ring[0],
    ring[ring.length - 1],
    "closing coordinate is a distinct array instance from opening coordinate"
  );
  t.equal(
    ring.some((c) => c.some((v) => Object.is(v, -0))),
    false,
    "output coordinates normalize -0 to 0"
  );
  t.equal(ring[0].length, 3, "3D Z coordinate preserved");
  t.end();
});

test("turf-polygonize -- nested GeometryCollection, DAG reuse, cycles, and deep nesting", (t) => {
  const callPolygonize = (val: unknown) =>
    polygonize(val as unknown as Parameters<typeof polygonize>[0]);

  const wrapGC = (inner: unknown, depth: number): Record<string, unknown> => {
    let cur: unknown = inner;
    for (let i = 0; i < depth; i++) {
      cur = { type: "GeometryCollection", geometries: [cur] };
    }
    return cur as Record<string, unknown>;
  };

  const outerGeom = lineString(squareCoords(0, 0, 10, 10)).geometry;
  const innerGeom = lineString(squareCoords(2, 2, 8, 8)).geometry;
  const extraGeom = lineString(squareCoords(20, 0, 25, 5)).geometry;

  // Depth-3 GeometryCollection
  const gc3 = callPolygonize(wrapGC(outerGeom, 3));
  t.equal(gc3.features.length, 1, "depth-3 GeometryCollection yields 1 poly");
  t.ok(
    Math.abs(polygonArea2D(gc3.features[0]) - 100) < 1e-9,
    "depth-3 GeometryCollection area is 100"
  );

  // Feature<GeometryCollection> at depth 3
  const featGc3 = callPolygonize({
    type: "Feature",
    properties: {},
    geometry: wrapGC(outerGeom, 3),
  });
  t.equal(
    featGc3.features.length,
    1,
    "Feature<GeometryCollection> depth-3 yields 1 poly"
  );

  // FeatureCollection containing depth-3 GeometryCollections forming holed polygon
  const fcGc3 = callPolygonize({
    type: "FeatureCollection",
    features: [
      { type: "Feature", properties: {}, geometry: wrapGC(outerGeom, 3) },
      { type: "Feature", properties: {}, geometry: wrapGC(innerGeom, 3) },
    ],
  });
  t.equal(
    fcGc3.features.length,
    2,
    "FeatureCollection with depth-3 GCs yields 2 polys"
  );
  t.deepEqual(
    fcGc3.features.map((f) => f.geometry.coordinates.length - 1).sort(),
    [0, 1],
    "FeatureCollection depth-3 GCs attach hole cleanly"
  );
  const fcAreas = fcGc3.features.map(polygonArea2D).sort((a, b) => a - b);
  t.ok(
    Math.abs(fcAreas[0] - 36) < 1e-9 && Math.abs(fcAreas[1] - 64) < 1e-9,
    "FeatureCollection depth-3 GC areas match 36 and 64"
  );

  // Depth-5 nested GeometryCollection with mixed LineString + MultiLineString
  const depth5Mixed = callPolygonize({
    type: "GeometryCollection",
    geometries: [
      wrapGC(outerGeom, 4),
      wrapGC(
        multiLineString([squareCoords(2, 2, 8, 8), squareCoords(20, 0, 25, 5)])
          .geometry,
        4
      ),
    ],
  });
  t.equal(
    depth5Mixed.features.length,
    3,
    "depth-5 mixed LineString + MultiLineString GC yields 3 polys"
  );
  t.deepEqual(
    depth5Mixed.features.map((f) => f.geometry.coordinates.length - 1).sort(),
    [0, 0, 1],
    "depth-5 mixed GC attaches inner hole cleanly"
  );
  const depth5Total = depth5Mixed.features.reduce(
    (s, f) => s + polygonArea2D(f),
    0
  );
  t.ok(
    Math.abs(depth5Total - 125) < 1e-9,
    "depth-5 mixed GC total area is 125"
  );

  // Empty nested GeometryCollections
  t.equal(
    callPolygonize(geometryCollection([])).features.length,
    0,
    "empty GeometryCollection yields 0 polys"
  );
  t.equal(
    callPolygonize(wrapGC({ type: "GeometryCollection", geometries: [] }, 3))
      .features.length,
    0,
    "depth-4 empty GeometryCollection yields 0 polys"
  );

  // Multi-branching nested GeometryCollection
  const multiBranch = callPolygonize({
    type: "GeometryCollection",
    geometries: [
      {
        type: "GeometryCollection",
        geometries: [
          { type: "GeometryCollection", geometries: [outerGeom] },
          { type: "GeometryCollection", geometries: [innerGeom] },
        ],
      },
      {
        type: "GeometryCollection",
        geometries: [{ type: "GeometryCollection", geometries: [extraGeom] }],
      },
    ],
  });
  t.equal(
    multiBranch.features.length,
    3,
    "multi-branching nested GC yields 3 polys"
  );
  t.deepEqual(
    multiBranch.features.map((f) => f.geometry.coordinates.length - 1).sort(),
    [0, 0, 1],
    "multi-branching nested GC preserves hole attachment"
  );

  // DAG reuse of GeometryCollection (siblings, diamond DAG, across features)
  const sharedGc = {
    type: "GeometryCollection",
    geometries: [{ type: "GeometryCollection", geometries: [outerGeom] }],
  };
  const siblingDag = callPolygonize({
    type: "GeometryCollection",
    geometries: [sharedGc, sharedGc],
  });
  t.equal(siblingDag.features.length, 1, "sibling DAG GC yields 1 poly");

  let diamond: Record<string, unknown> = {
    type: "GeometryCollection",
    geometries: [outerGeom],
  };
  for (let i = 0; i < 40; i++) {
    diamond = { type: "GeometryCollection", geometries: [diamond, diamond] };
  }
  const diamondOut = callPolygonize(diamond);
  t.equal(
    diamondOut.features.length,
    1,
    "40-level diamond DAG GC yields 1 poly without exponential blowup"
  );

  const fcDag = callPolygonize({
    type: "FeatureCollection",
    features: [
      { type: "Feature", properties: {}, geometry: sharedGc },
      { type: "Feature", properties: {}, geometry: sharedGc },
    ],
  });
  t.equal(
    fcDag.features.length,
    1,
    "shared GC across features in FeatureCollection yields 1 poly"
  );

  // Circular GeometryCollection references throw clean Error (not RangeError/TypeError)
  const selfCycle: { type: string; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [],
  };
  selfCycle.geometries.push(selfCycle);

  const cycleA: { type: string; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [],
  };
  const cycleB: { type: string; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [cycleA],
  };
  cycleA.geometries.push(cycleB);

  for (const cyclic of [
    selfCycle,
    cycleA,
    { type: "Feature", properties: {}, geometry: selfCycle },
    {
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: cycleA }],
    },
  ]) {
    let caught: unknown;
    try {
      callPolygonize(cyclic);
    } catch (e) {
      caught = e;
    }
    t.ok(
      caught instanceof Error &&
        !(caught instanceof RangeError) &&
        !(caught instanceof TypeError) &&
        /circular/i.test(caught.message),
      "cyclic GeometryCollection throws clean circular-reference Error"
    );
  }

  // Deeply nested GeometryCollection (depth 500 & depth 5000) without stack overflow
  const gc500 = callPolygonize(wrapGC(outerGeom, 500));
  t.equal(gc500.features.length, 1, "depth-500 nested GC yields 1 poly");
  const gc5000 = callPolygonize(wrapGC(outerGeom, 5000));
  t.equal(
    gc5000.features.length,
    1,
    "depth-5000 nested GC yields 1 poly without stack overflow"
  );

  // Invalid geometries & coords nested at depth 3 throw clean Error (not TypeError)
  const sparseGeoms: unknown[] = [outerGeom, innerGeom];
  delete sparseGeoms[1];
  for (const badNested of [
    wrapGC(point([0, 0]).geometry, 3),
    wrapGC(null, 3),
    wrapGC({ type: "GeometryCollection", geometries: null }, 3),
    wrapGC({ type: "GeometryCollection", geometries: sparseGeoms }, 2),
    wrapGC(
      {
        type: "LineString",
        coordinates: [
          [0, 0],
          [NaN, 0],
          [1, 1],
          [0, 0],
        ],
      },
      3
    ),
  ]) {
    let caught: unknown;
    try {
      callPolygonize(badNested);
    } catch (e) {
      caught = e;
    }
    t.ok(
      caught instanceof Error && !(caught instanceof TypeError),
      "malformed depth-3 GeometryCollection throws clean Error (not TypeError)"
    );
  }

  t.end();
});

test("turf-polygonize -- exact area and point-in-ring for pinched, nested, thin, and extreme-scale holes", (t) => {
  // Defect 1a: WGS84 1-vertex-pinch hole whose float64 signedArea rounds equal to shell
  const wgsShell: Position[] = [
    [0, 1],
    [180, 90],
    [100, 0],
    [0, 1],
  ];
  const wgsHole: Position[] = [
    [1e-16, 1],
    [100, 1e-16],
    [180, 90],
    [1e-16, 1],
  ];
  const wgsPinch = polygonize(
    featureCollection([lineString(wgsShell), lineString(wgsHole)])
  );
  t.equal(wgsPinch.features.length, 2, "WGS84 1-vertex-pinch yields 2 polys");
  t.deepEqual(
    wgsPinch.features.map((f) => f.geometry.coordinates.length).sort(),
    [1, 2],
    "WGS84 1-vertex-pinch attaches hole despite equal float64 signedArea"
  );

  // Defect 1b: Nested 3-level A > B > C with float64-indistinguishable A & B areas
  const wgsOuterA: Position[] = [
    [-1e-16, 1],
    [180, 90],
    [100, -1e-16],
    [-1e-16, 1],
  ];
  const wgsInnerC: Position[] = [
    [80, 30],
    [110, 30],
    [110, 40],
    [80, 30],
  ];
  const wgsNested = polygonize(
    featureCollection([
      lineString(wgsOuterA),
      lineString(wgsShell),
      lineString(wgsInnerC),
    ])
  );
  t.equal(
    wgsNested.features.length,
    3,
    "nested 3-level WGS84 pinch yields 3 polys"
  );
  t.deepEqual(
    wgsNested.features.map((f) => f.geometry.coordinates.length).sort(),
    [1, 2, 2],
    "nested 3-level WGS84 pinch attaches B to A and C to B"
  );

  // Defect 1c: Extreme scales where float64 area and point-in-polygon overflow/underflow
  const large = polygonize(
    featureCollection([
      lineString(squareCoords(0, 0, 1e160, 1e160)),
      lineString(squareCoords(2e159, 2e159, 8e159, 8e159)),
    ])
  );
  t.equal(large.features.length, 2, "1e160 concentric squares yield 2 polys");
  t.deepEqual(
    large.features.map((f) => f.geometry.coordinates.length).sort(),
    [1, 2],
    "1e160 concentric squares attach hole without float64 overflow"
  );

  const tinyScale = polygonize(
    featureCollection([
      lineString(squareCoords(0, 0, 1e-170, 1e-170)),
      lineString(squareCoords(2e-171, 2e-171, 8e-171, 8e-171)),
    ])
  );
  t.equal(
    tinyScale.features.length,
    2,
    "1e-170 concentric squares yield 2 polys"
  );
  t.deepEqual(
    tinyScale.features.map((f) => f.geometry.coordinates.length).sort(),
    [1, 2],
    "1e-170 concentric squares attach hole without float64 underflow"
  );

  const extremeRange = polygonize(
    featureCollection([
      lineString(squareCoords(-1e308, -1e308, 1e308, 1e308)),
      lineString(squareCoords(-9e307, -9e307, 9e307, 9e307)),
    ])
  );
  t.equal(
    extremeRange.features.length,
    2,
    "+/-1e308 concentric squares yield 2 polys"
  );
  t.deepEqual(
    extremeRange.features.map((f) => f.geometry.coordinates.length).sort(),
    [1, 2],
    "+/-1e308 concentric squares attach hole without midpoint overflow"
  );

  // Defect 3a: Thin diagonal hole whose longest-edge float64 midpoint rounds onto shell boundary
  const diagShell: Position[] = [
    [0, 0],
    [0, 7],
    [3, 7],
    [0, 0],
  ];
  const thinHole: Position[] = [
    [1, 7 / 3],
    [2, 14 / 3],
    [1, 7 / 3 + 2 * Number.EPSILON],
    [1, 7 / 3],
  ];
  const thinDiag = polygonize(
    featureCollection([lineString(diagShell), lineString(thinHole)])
  );
  t.equal(
    thinDiag.features.length,
    2,
    "thin diagonal hole at [0,0]..[3,7] yields 2 polys"
  );
  t.deepEqual(
    thinDiag.features.map((f) => f.geometry.coordinates.length).sort(),
    [1, 2],
    "thin diagonal hole is attached to containing shell"
  );

  // Defect 3b: Thin hole sharing all 3 vertices with shell (exact dyadic midpoint fallback)
  const inscribedShell = buildManualRing([
    [1, 7 / 3 + 2 * Number.EPSILON],
    [0, 5],
    [2, 14 / 3],
    [3, 2],
    [1, 7 / 3],
    [0.5, 2],
    [0.5, 3],
    [1, 7 / 3 + 2 * Number.EPSILON],
  ]);
  const thinManualHole = buildManualRing(thinHole);
  t.equal(
    EdgeRing.findEdgeRingContaining(thinManualHole, [inscribedShell]),
    inscribedShell,
    "thin hole sharing all vertices with shell resolves via exact dyadic midpoint"
  );

  // Thin hole sharing all 3 vertices with concave bay is excluded from concave shell
  const giantBox = buildManualRing([
    [-1, -1],
    [-1, 10],
    [10, 10],
    [10, -1],
    [-1, -1],
  ]);
  const concaveBayShell = buildManualRing([
    [0, 0],
    [0, 7],
    [3, 7],
    [2, 14 / 3],
    [1, 7 / 3 + 2 * Number.EPSILON],
    [1, 7 / 3],
    [3, 0],
    [0, 0],
  ]);
  t.equal(
    EdgeRing.findEdgeRingContaining(thinManualHole, [
      concaveBayShell,
      giantBox,
    ]),
    giantBox,
    "thin hole in concave bay sharing all vertices is assigned to outer box, not concave shell"
  );

  t.end();
});
