import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { truncate } from "@turf/truncate";
import {
  polygon,
  multiPolygon,
  lineString,
  featureCollection,
} from "@turf/helpers";
import type { Feature, Geometry, GeometryCollection } from "geojson";
import { simplify } from "./index.js";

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
// fixtures = fixtures.filter(({name}) => name.includes('#555'));

test("simplify", (t) => {
  for (const { filename, name, geojson } of fixtures) {
    let { tolerance, highQuality } = geojson.properties || {};
    tolerance = tolerance || 0.01;
    highQuality = highQuality || false;

    const simplified = truncate(
      simplify(geojson, {
        tolerance: tolerance,
        highQuality: highQuality,
      })
    );

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, simplified);
    t.deepEqual(simplified, loadJsonFileSync(directories.out + filename), name);
  }

  t.end();
});

test("simplify -- throw", (t) => {
  const poly = polygon([
    [
      [0, 0],
      [2, 2],
      [2, 0],
      [0, 0],
    ],
  ]);
  t.throws(() => simplify(null), /geojson is required/, "missing geojson");
  t.throws(
    () => simplify(poly, { tolerance: -1 }),
    /invalid tolerance/,
    "negative tolerance"
  );
  t.end();
});

test("simplify -- removes ID & BBox from properties", (t) => {
  const properties = { foo: "bar" };
  const id = 12345;
  const bbox = [0, 0, 2, 2];
  const poly = polygon(
    [
      [
        [0, 0],
        [2, 2],
        [2, 0],
        [0, 0],
      ],
    ],
    properties,
    { bbox, id }
  );
  const simple = simplify(poly, { tolerance: 0.1 });

  t.equal(simple.id, id);
  t.deepEqual(simple.bbox, bbox);
  t.deepEqual(simple.properties, properties);
  t.end();
});

test("simplify -- issue #555", (t) => {
  // polygons from issue #555
  const poly1 = polygon([
    [
      [-75.693254, 45.431144],
      [-75.693335, 45.431109],
      [-75.693335, 45.431109],
      [-75.693254, 45.431144],
    ],
  ]);
  const poly2 = polygon([
    [
      [-75.627178, 45.438106],
      [-75.627179, 45.438106],
      [-75.62718, 45.438106],
      [-75.627178, 45.438106],
    ],
  ]);
  const poly3 = polygon([
    [
      [-75.684722, 45.410083],
      [-75.684641, 45.409989],
      [-75.684641, 45.409989],
      [-75.684722, 45.410083],
      [-75.684722, 45.410083],
    ],
  ]);
  const poly4 = polygon([
    [
      [-75.885634, 45.272762],
      [-75.885482, 45.272641],
      [-75.885554, 45.272596],
      [-75.885534, 45.272581],
      [-75.885581, 45.272551],
      [-75.885703, 45.272647],
      [-75.885706, 45.272645],
      [-75.885709, 45.272647],
      [-75.885767, 45.272693],
      [-75.885759, 45.272698],
      [-75.885716, 45.272728],
      [-75.885716, 45.272728],
      [-75.885712, 45.272731],
      [-75.885712, 45.272731],
      [-75.885708, 45.272734],
      [-75.885684, 45.272749],
      [-75.885671, 45.272739],
      [-75.885634, 45.272762],
    ],
    [
      [-75.885708, 45.27273],
      [-75.885708, 45.272729],
      [-75.885708, 45.272729],
      [-75.885708, 45.27273],
    ],
  ]);
  const options = { tolerance: 0.000001, highQuality: true };

  t.throws(() => simplify(poly1, options), /invalid polygon/);
  t.throws(() => simplify(poly2, options), /invalid polygon/);
  t.throws(() => simplify(poly3, options), /invalid polygon/);
  t.throws(() => simplify(poly4, options), /invalid polygon/);
  t.end();
});

test("simplify -- issue #918", (t) => {
  // simplify hangs on this input #918
  t.throws(
    () =>
      simplify(
        multiPolygon([
          [
            [
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
              [0, 90],
            ],
          ],
        ])
      ),
    /invalid polygon/,
    "invalid polygon"
  );
  t.throws(
    () =>
      simplify(
        multiPolygon([
          [
            [
              [0, 1],
              [0, 2],
              [0, 3],
              [0, 2.5],
              [0, 1],
            ],
          ],
        ])
      ),
    /invalid polygon/,
    "invalid polygon"
  );
  t.throws(
    () =>
      simplify(
        multiPolygon([
          [
            [
              [0, 1],
              [0, 1],
              [1, 2],
              [0, 1],
            ],
          ],
        ])
      ),
    /invalid polygon/,
    "invalid polygon"
  );
  t.end();
});

test("simplify - issue 1788 - infinite loop", (t) => {
  // For particularly small polygons simplify was getting stuck in an
  // infinite loop.

  // https://github.com/Turfjs/turf/issues/1788#issue-521052548
  const poly1 = polygon([
    [
      [11.662180661499999, 50.1081498005],
      [11.662192661499999, 50.108041800500004],
      [11.6621866615, 50.1080958005],
      [11.662180661499999, 50.1081498005],
    ],
  ]);
  simplify(poly1, {
    tolerance: 0.000001,
    highQuality: true,
    mutate: false,
  });
  t.pass("issue 1788 test 1 didn't hang");

  // https://github.com/Turfjs/turf/issues/1788#issuecomment-951109683
  const poly2 = polygon([
    [
      [4.0881641, 6.8121605],
      [4.0881639, 6.8121607],
      [4.0881638, 6.8121608],
      [4.0881641, 6.8121605],
    ],
  ]);
  simplify(poly2);
  t.pass("issue 1788 test 2 didn't hang");

  // https://github.com/Turfjs/turf/issues/1788#issuecomment-1362073785
  const poly3 = multiPolygon([
    [
      [
        [-10.06762725, -17.428977611],
        [-10.067626613, -17.428977323],
        [-10.067625943, -17.428976957],
        [-10.06762725, -17.428977611],
      ],
    ],
    [
      [
        [-10.067625943, -17.428976957],
        [-10.067599027, -17.428963499],
        [-10.067625941, -17.428976956],
        [-10.067625943, -17.428976957],
      ],
    ],
  ]);
  simplify(poly3, { tolerance: 0.00001, highQuality: true });
  t.pass("issue 1788 test 3 didn't hang");

  t.end();
});

function signedArea2(ring: number[][]): number {
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let sum = 0;
  for (let i = 1; i < ring.length - 1; i++) {
    sum +=
      (ring[i][0] - x0) * (ring[i + 1][1] - y0) -
      (ring[i][1] - y0) * (ring[i + 1][0] - x0);
  }
  return sum;
}

test("simplify -- preserves ring winding on concave polygons and holes", (t) => {
  const concaveCcw = [
    [0, 0],
    [18, 1],
    [2, 2],
    [0, 8],
    [-1, 1],
    [-16, -5],
    [0, -2],
    [0, 0],
  ];
  const concaveCw = [...concaveCcw].reverse();

  for (const highQuality of [false, true]) {
    const outCcw = simplify(polygon([concaveCcw]), {
      tolerance: 20,
      highQuality,
    });
    const ringCcw = outCcw.geometry.coordinates[0];
    t.ok(ringCcw.length >= 4, `CCW ring has >= 4 coords (hq=${highQuality})`);
    t.deepEqual(
      ringCcw[0],
      ringCcw[ringCcw.length - 1],
      `CCW ring closed (hq=${highQuality})`
    );
    t.ok(
      signedArea2(ringCcw) > 0,
      `CCW exterior winding preserved (hq=${highQuality})`
    );

    const outCw = simplify(polygon([concaveCw]), {
      tolerance: 20,
      highQuality,
    });
    const ringCw = outCw.geometry.coordinates[0];
    t.ok(
      signedArea2(ringCw) < 0,
      `CW exterior winding preserved (hq=${highQuality})`
    );

    const outer = [
      [-25, -15],
      [25, -15],
      [25, 15],
      [-25, 15],
      [-25, -15],
    ];
    const holed = simplify(polygon([outer, concaveCw]), {
      tolerance: 20,
      highQuality,
    });
    t.ok(
      signedArea2(holed.geometry.coordinates[0]) > 0,
      `holed outer remains CCW (hq=${highQuality})`
    );
    t.ok(
      signedArea2(holed.geometry.coordinates[1]) < 0,
      `holed interior remains CW (hq=${highQuality})`
    );

    const geoRing = concaveCcw.map(([x, y]) => [
      10 + x * 0.001,
      45 + y * 0.001,
    ]);
    const outGeo = simplify(polygon([geoRing]), {
      tolerance: 0.02,
      highQuality,
    });
    t.ok(
      signedArea2(outGeo.geometry.coordinates[0]) > 0,
      `geographic-scale CCW winding preserved (hq=${highQuality})`
    );

    const ring3d = concaveCcw.map(([x, y], idx) => [x, y, idx * 10]);
    const out3d = simplify(multiPolygon([[outer, concaveCw], [ring3d]]), {
      tolerance: 20,
      highQuality,
    });
    t.ok(
      signedArea2(out3d.geometry.coordinates[0][1]) < 0,
      `MultiPolygon hole remains CW (hq=${highQuality})`
    );
    t.ok(
      signedArea2(out3d.geometry.coordinates[1][0]) > 0,
      `MultiPolygon 3D ring remains CCW (hq=${highQuality})`
    );
    t.equal(
      out3d.geometry.coordinates[1][0][0].length,
      3,
      `3D Z coordinate preserved (hq=${highQuality})`
    );
  }

  t.end();
});

test("simplify -- prevents zero-area collinear polygon and hole collapse", (t) => {
  const collinearRiskRing = [
    [5, 0],
    [7, -2],
    [10, 0],
    [7, 2],
    [5, 0.1],
    [3, 2],
    [0, 0],
    [3, -2],
    [5, 0],
  ];
  const outer = [
    [-10, -10],
    [20, -10],
    [20, 10],
    [-10, 10],
    [-10, -10],
  ];
  const holeCw = [...collinearRiskRing].reverse();

  for (const tolerance of [2, 5, 10, 50]) {
    for (const highQuality of [false, true]) {
      const outPoly = simplify(polygon([collinearRiskRing]), {
        tolerance,
        highQuality,
      });
      const ring = outPoly.geometry.coordinates[0];
      t.ok(
        ring.length >= 4,
        `ring >= 4 pts (tol=${tolerance}, hq=${highQuality})`
      );
      t.ok(
        signedArea2(ring) > 0,
        `outer ring non-zero CCW area (tol=${tolerance}, hq=${highQuality})`
      );

      const outHoled = simplify(polygon([outer, holeCw]), {
        tolerance,
        highQuality,
      });
      t.ok(
        signedArea2(outHoled.geometry.coordinates[0]) > 0,
        `holed outer CCW (tol=${tolerance}, hq=${highQuality})`
      );
      t.ok(
        signedArea2(outHoled.geometry.coordinates[1]) < 0,
        `hole non-zero CW area (tol=${tolerance}, hq=${highQuality})`
      );
    }
  }

  t.end();
});

test("simplify -- null geometries and nested GeometryCollections", (t) => {
  const nullFeat = {
    type: "Feature" as const,
    id: "null-feat",
    bbox: [0, 0, 1, 1] as [number, number, number, number],
    properties: { keep: true },
    geometry: null,
  } as unknown as Feature<Geometry>;

  const resNullClone = simplify(nullFeat, { tolerance: 1, mutate: false });
  t.equal(resNullClone.geometry, null, "Feature(null) geometry stays null");
  t.equal(resNullClone.id, "null-feat", "Feature(null) preserves id");
  t.deepEqual(resNullClone.bbox, [0, 0, 1, 1], "Feature(null) preserves bbox");
  t.deepEqual(
    resNullClone.properties,
    { keep: true },
    "Feature(null) preserves properties"
  );
  t.notEqual(resNullClone, nullFeat, "Feature(null) cloned when mutate=false");

  const resNullMut = simplify(nullFeat, { tolerance: 1, mutate: true });
  t.equal(
    resNullMut,
    nullFeat,
    "Feature(null) mutated in place when mutate=true"
  );

  const emptyFc = featureCollection([]);
  t.deepEqual(simplify(emptyFc), emptyFc, "empty FeatureCollection succeeds");

  const zigLine = lineString([
    [0, 0],
    [1, 0.05],
    [2, 0],
    [3, 0.05],
    [4, 0],
  ]);
  const fcWithNull = featureCollection([nullFeat, zigLine]);
  const outFc = simplify(fcWithNull, { tolerance: 0.5 });
  t.equal(outFc.features[0].geometry, null, "FC Feature(null) preserved");
  t.equal(
    outFc.features[1].geometry.type === "LineString"
      ? outFc.features[1].geometry.coordinates.length
      : -1,
    2,
    "FC sibling LineString simplified"
  );

  const sqPoly = polygon([
    [
      [0, 0],
      [5, 0.01],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ]).geometry;

  const gcNull = {
    type: "GeometryCollection" as const,
    geometries: [null, sqPoly] as unknown as Geometry[],
  };
  const outGcNull = simplify(gcNull, { tolerance: 0.5, mutate: false });
  t.equal(outGcNull.geometries[0], null, "GC([null, poly]) keeps null");
  t.equal(
    outGcNull.geometries[1].type === "Polygon"
      ? outGcNull.geometries[1].coordinates[0].length
      : -1,
    5,
    "GC([null, poly]) simplifies polygon"
  );
  t.equal(
    sqPoly.coordinates[0].length,
    6,
    "GC([null, poly]) mutate=false does not mutate input"
  );

  const gcNullOnly = {
    type: "GeometryCollection" as const,
    geometries: [null] as unknown as Geometry[],
  };
  const outGcNullOnlyMut = simplify(gcNullOnly, { tolerance: 1, mutate: true });
  t.equal(
    outGcNullOnlyMut,
    gcNullOnly,
    "GC([null]) mutate=true returns same ref"
  );
  t.equal(outGcNullOnlyMut.geometries[0], null, "GC([null]) keeps null");

  const makeNestedGc = (): GeometryCollection => ({
    type: "GeometryCollection",
    geometries: [
      {
        type: "GeometryCollection",
        geometries: [
          {
            type: "GeometryCollection",
            geometries: [
              null as unknown as Geometry,
              {
                type: "LineString",
                coordinates: [
                  [0, 0],
                  [1, 0.05],
                  [2, 0],
                  [3, 0.05],
                  [4, 0],
                ],
              },
              {
                type: "GeometryCollection",
                geometries: [
                  {
                    type: "Polygon",
                    coordinates: [
                      [
                        [0, 0],
                        [5, 0.01],
                        [10, 0],
                        [10, 10],
                        [0, 10],
                        [0, 0],
                      ],
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });

  const nestedOrig = makeNestedGc();
  const nestedOut = simplify(nestedOrig, { tolerance: 0.5, mutate: false });
  const depth3 = (
    (nestedOut.geometries[0] as GeometryCollection)
      .geometries[0] as GeometryCollection
  ).geometries;
  t.equal(depth3[0], null, "depth-3 GC preserves null element");
  t.equal(
    depth3[1].type === "LineString" ? depth3[1].coordinates.length : -1,
    2,
    "depth-3 GC LineString simplified"
  );
  const depth4Poly = (depth3[2] as GeometryCollection).geometries[0];
  t.equal(
    depth4Poly.type === "Polygon" ? depth4Poly.coordinates[0].length : -1,
    5,
    "depth-4 GC Polygon simplified"
  );
  const origDepth3 = (
    (nestedOrig.geometries[0] as GeometryCollection)
      .geometries[0] as GeometryCollection
  ).geometries;
  t.equal(
    origDepth3[1].type === "LineString" ? origDepth3[1].coordinates.length : -1,
    5,
    "nested GC mutate=false leaves input unmutated"
  );

  const nestedFeat: Feature<GeometryCollection> = {
    type: "Feature",
    id: "nested-1",
    properties: { tag: "deep" },
    geometry: makeNestedGc(),
  };
  const nestedFcOut = simplify(featureCollection([nullFeat, nestedFeat]), {
    tolerance: 0.5,
  });
  const fcDepth3 = (
    (
      (nestedFcOut.features[1].geometry as GeometryCollection)
        .geometries[0] as GeometryCollection
    ).geometries[0] as GeometryCollection
  ).geometries;
  t.equal(
    fcDepth3[1].type === "LineString" ? fcDepth3[1].coordinates.length : -1,
    2,
    "FeatureCollection nested depth-3 GC simplified"
  );

  const nestedMut = makeNestedGc();
  const nestedMutOut = simplify(nestedMut, { tolerance: 0.5, mutate: true });
  t.equal(nestedMutOut, nestedMut, "nested GC mutate=true mutates in place");
  const mutDepth3 = (
    (nestedMut.geometries[0] as GeometryCollection)
      .geometries[0] as GeometryCollection
  ).geometries;
  t.equal(
    mutDepth3[1].type === "LineString" ? mutDepth3[1].coordinates.length : -1,
    2,
    "nested GC mutate=true simplifies depth-3 LineString in place"
  );

  t.end();
});

test("simplify -- tolerance validation and extreme tolerance backoff", (t) => {
  const line = lineString([
    [0, 0],
    [1, 1],
    [2, 0],
    [3, 1],
    [4, 0],
  ]);
  const square = polygon([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ]);

  for (const badTol of [
    NaN,
    Infinity,
    -Infinity,
    -0.001,
    "abc",
    "1",
    null,
    true,
  ]) {
    t.throws(
      () => simplify(line, { tolerance: badTol as unknown as number }),
      /invalid tolerance/,
      `line rejects tolerance=${String(badTol)}`
    );
    t.throws(
      () => simplify(square, { tolerance: badTol as unknown as number }),
      /invalid tolerance/,
      `polygon rejects tolerance=${String(badTol)}`
    );
  }

  t.throws(
    () => simplify(line, { highQuality: "true" as unknown as boolean }),
    /highQuality/,
    "rejects non-boolean highQuality"
  );
  t.throws(
    () => simplify(line, { mutate: "true" as unknown as boolean }),
    /mutate/,
    "rejects non-boolean mutate"
  );

  const tol0Line = simplify(line, { tolerance: 0 });
  t.equal(
    tol0Line.geometry.coordinates.length,
    5,
    "tolerance=0 keeps all non-collinear line vertices"
  );
  const tol0Poly = simplify(square, { tolerance: 0 });
  t.equal(
    tol0Poly.geometry.coordinates[0].length,
    5,
    "tolerance=0 keeps square vertices"
  );

  const defaultTolLine = simplify(line, { tolerance: undefined });
  t.deepEqual(
    defaultTolLine,
    simplify(line),
    "tolerance=undefined matches default tolerance=1"
  );

  for (const highQuality of [false, true]) {
    const start = performance.now();
    const outHuge = simplify(square, { tolerance: 1e300, highQuality });
    const elapsed = performance.now() - start;
    t.ok(
      outHuge.geometry.coordinates[0].length >= 4,
      `tolerance=1e300 produces valid polygon (hq=${highQuality})`
    );
    t.ok(
      signedArea2(outHuge.geometry.coordinates[0]) > 0,
      `tolerance=1e300 preserves CCW winding (hq=${highQuality})`
    );
    t.ok(
      elapsed < 50,
      `tolerance=1e300 finishes fast (${elapsed.toFixed(2)} ms, hq=${highQuality})`
    );
  }

  t.end();
});
