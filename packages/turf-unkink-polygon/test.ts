import { Feature, FeatureCollection, Polygon, Position } from "geojson";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { featureEach } from "@turf/meta";
import { featureCollection } from "@turf/helpers";
import { kinks } from "@turf/kinks";
import { unkinkPolygon } from "./index.js";
import { simplepolygon } from "./lib/simplepolygon.js";
import { geojsonPolygonSelfIntersections } from "./lib/geojson-polygon-self-intersections.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

const fixtures = fs.readdirSync(directories.in).map((filename) => {
  const geojson: FeatureCollection<Polygon> | Feature<Polygon> =
    loadJsonFileSync(directories.in + filename);
  return { filename, geojson };
});

test("unkink-polygon", (t) => {
  for (const { filename, geojson } of fixtures) {
    const unkinked = unkinkPolygon(geojson);

    // Detect if kinks exists
    featureEach(unkinked, (feature) => {
      // Throw Error when Issue #1094 is fixed
      if (kinks(feature).features.length) t.skip(filename + " has kinks");
    });

    colorize(unkinked);
    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, unkinked);

    const expected = loadJsonFileSync(directories.out + filename);
    t.deepEquals(unkinked, expected, path.parse(filename).name);
  }
  t.end();
});

test("issue #2504", (t) => {
  // fill coords with a circle with an arbitrary number of points
  const coords = [];
  const points = 1000000;
  for (let i = 0; i < points; i++) {
    const theta = (i / points) * (2 * Math.PI);
    coords.push([Math.sin(theta), Math.cos(theta)]);
  }
  coords.push(coords[0]);

  try {
    unkinkPolygon({ type: "Polygon", coordinates: [coords] });
    t.pass(
      "large number of coordinates in a single ring should not cause an error"
    );
  } catch (e: any) {
    t.fail(e);
  }

  t.end();
});

test("unkink-polygon -- throws", (t) => {
  var array = [1, 2, 3, 4, 5];
  for (const value in array) {
    t.true(value !== "isUnique", "isUnique");
    t.true(value !== "getUnique", "getUnique");
  }
  // @ts-expect-error intentional non-existent function
  t.throws(() => Array.isUnique(), "isUnique()");
  // @ts-expect-error intentional non-existent function
  t.throws(() => Array.getUnique(), "getUnique()");
  t.end();
});

function colorize(
  features: FeatureCollection,
  colors = ["#F00", "#00F", "#0F0", "#F0F", "#FFF"],
  width = 6
) {
  const results: Feature[] = [];
  featureEach(features, (feature, index) => {
    const color = colors[index % colors.length];
    feature.properties = Object.assign(
      {
        stroke: color,
        fill: color,
        "stroke-width": width,
        "fill-opacity": 0.5,
      },
      feature.properties
    );
    results.push(feature);
  });
  return featureCollection(results);
}

function ringSignedArea(ring: Position[]): number {
  if (ring.length < 4) return 0;
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const ax = ring[i][0] - x0;
    const ay = ring[i][1] - y0;
    const bx = ring[i + 1][0] - x0;
    const by = ring[i + 1][1] - y0;
    sum += ax * by - ay * bx;
  }
  return 0.5 * sum;
}

function assertDomainError(
  t: test.Test,
  fn: () => void,
  message: string
): void {
  try {
    fn();
    t.fail(`${message} (did not throw)`);
  } catch (err: unknown) {
    t.true(
      err instanceof Error && !(err instanceof TypeError),
      `${message} (got ${err instanceof Error ? err.name : String(err)})`
    );
  }
}

test("unkink-polygon -- UNK-A5 input validation, non-mutation, and properties isolation", (t) => {
  // Invalid top-level & container inputs throw clean domain Errors (not TypeError)
  const badInputs: unknown[] = [
    null,
    undefined,
    "invalid",
    42,
    [],
    { type: "Unknown" },
    { type: "Feature", properties: {} },
    { type: "FeatureCollection", features: null },
    { type: "FeatureCollection", features: [null] },
    { type: "GeometryCollection", geometries: null },
    { type: "GeometryCollection", geometries: [null] },
    { type: "Polygon", coordinates: null },
    { type: "MultiPolygon", coordinates: null },
    { type: "MultiPolygon", coordinates: [null] },
  ];
  for (let i = 0; i < badInputs.length; i++) {
    assertDomainError(
      t,
      () => unkinkPolygon(badInputs[i] as unknown as Feature<Polygon>),
      `rejects malformed input #${i}`
    );
  }

  // Feature with null geometry returns empty FeatureCollection cleanly
  const nullFeat = {
    type: "Feature" as const,
    properties: {},
    geometry: null,
  };
  const nullOut = unkinkPolygon(nullFeat as unknown as Feature<Polygon>);
  t.deepEquals(
    nullOut,
    featureCollection([]),
    "Feature(null) returns empty FeatureCollection"
  );

  // FeatureCollection with null geometry skips null feature and unkinks remaining polygons
  const mixedFc = {
    type: "FeatureCollection" as const,
    features: [
      nullFeat,
      {
        type: "Feature" as const,
        properties: { id: 1 },
        geometry: {
          type: "Polygon" as const,
          coordinates: [
            [
              [0, 0],
              [2, 0],
              [0, 2],
              [2, 2],
              [0, 0],
            ],
          ],
        },
      },
    ],
  };
  const mixedOut = unkinkPolygon(
    mixedFc as unknown as FeatureCollection<Polygon>
  );
  t.equals(mixedOut.features.length, 2, "FC with Feature(null) unkinks bowtie");

  // Empty ring, degenerate < 3 distinct vertex rings, and non-finite/sparse coordinates throw domain Error
  const sparsePos: number[] = new Array(2);
  sparsePos[0] = 10;
  const badPolys: Feature<Polygon>[] = [
    {
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[]] },
    },
    {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [0, 0],
          ],
        ],
      },
    },
    {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [0, 0],
            [0, 0],
            [0, 0],
          ],
        ],
      },
    },
    {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [NaN, 0],
            [2, 2],
            [0, 2],
            [0, 0],
          ],
        ],
      },
    },
    {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [Infinity, 0],
            [2, 2],
            [0, 2],
            [0, 0],
          ],
        ],
      },
    },
    {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [0, 0, -Infinity],
            [2, 0, 0],
            [2, 2, 0],
            [0, 0, -Infinity],
          ],
        ],
      },
    },
    {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [[[0, 0], sparsePos, [10, 10], [0, 10], [0, 0]]],
      },
    },
  ];
  for (let i = 0; i < badPolys.length; i++) {
    assertDomainError(
      t,
      () => unkinkPolygon(badPolys[i]),
      `rejects invalid polygon #${i}`
    );
  }

  // Does not mutate caller's unclosed input ring and clones properties per output feature
  const origProps = { tag: "orig" };
  const unclosed: Feature<Polygon> = {
    type: "Feature",
    properties: origProps,
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [2, 0],
          [0, 2],
          [2, 2],
        ],
      ],
    },
  };
  const unclosedOut = unkinkPolygon(unclosed);
  t.equals(
    unclosed.geometry.coordinates[0].length,
    4,
    "unclosed caller ring is not mutated"
  );
  t.equals(unclosedOut.features.length, 2, "unclosed bowtie splits into 2");
  t.notEquals(
    unclosedOut.features[0].properties,
    origProps,
    "output properties do not alias input properties"
  );
  t.notEquals(
    unclosedOut.features[0].properties,
    unclosedOut.features[1].properties,
    "sibling output properties do not alias each other"
  );
  t.deepEquals(
    unclosedOut.features[0].properties,
    { tag: "orig" },
    "cloned properties preserve values"
  );

  // 3D closing Z-mismatch does not mutate input or append duplicate XY vertex
  const poly3d: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0, 10],
          [10, 0, 10],
          [10, 10, 10],
          [0, 10, 10],
          [0, 0, 99],
        ],
      ],
    },
  };
  const out3d = unkinkPolygon(poly3d);
  t.equals(
    poly3d.geometry.coordinates[0].length,
    5,
    "3D input ring not mutated"
  );
  t.equals(
    poly3d.geometry.coordinates[0][4][2],
    99,
    "3D input Z value untouched"
  );
  t.equals(out3d.features.length, 1, "3D closing Z-mismatch emits 1 polygon");
  t.equals(
    out3d.features[0].geometry.coordinates[0].length,
    5,
    "3D closing Z-mismatch does not append duplicate XY vertex"
  );

  t.end();
});

test("unkink-polygon -- UNK-A4 simplepolygon queue.sort, determineParents, and windingOfRing", (t) => {
  // Numeric queue.sort: outer leftmost x=2 must be popped before crossing ring x=10
  const c1: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [2, 0],
          [20, 0],
          [20, 20],
          [2, 20],
          [2, 0],
        ],
        [
          [10, 5],
          [10, 15],
          [25, 15],
          [25, 5],
          [10, 5],
        ],
      ],
    },
  };
  const sp1 = simplepolygon(c1);
  t.equals(sp1.features.length, 2, "C1 splits into 2 polygons");
  t.deepEquals(
    sp1.features.map((f) => [
      f.properties?.parent,
      f.properties?.winding,
      f.properties?.netWinding,
    ]),
    [
      [-1, 1, 1],
      [-1, -1, -1],
    ],
    "numeric queue.sort assigns correct parent and netWinding"
  );

  // determineParents updates parentArea across 4 nested rings [100x100, 50x50, 10x10, 200x200]
  const c2: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [100, 0],
          [100, 100],
          [0, 100],
          [0, 0],
        ],
        [
          [10, 10],
          [10, 60],
          [60, 60],
          [60, 10],
          [10, 10],
        ],
        [
          [20, 20],
          [30, 20],
          [30, 30],
          [20, 30],
          [20, 20],
        ],
        [
          [-50, -50],
          [150, -50],
          [150, 150],
          [-50, 150],
          [-50, -50],
        ],
      ],
    },
  };
  const sp2 = simplepolygon(c2);
  t.deepEquals(
    sp2.features.map((f) => f.properties?.parent),
    [3, 0, 1, -1],
    "determineParents selects tightest enclosing parent"
  );
  t.deepEquals(
    sp2.features.map((f) => f.properties?.netWinding),
    [2, 1, 2, 1],
    "netWinding matches 4-level nesting"
  );

  // determineParents detects parent even when all child vertices lie on parent boundary
  const inscribed: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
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
          [5, 0],
          [0, 5],
          [10, 5],
          [5, 0],
        ],
      ],
    },
  };
  const spIns = simplepolygon(inscribed);
  t.deepEquals(
    spIns.features.map((f) => f.properties?.parent),
    [-1, 0],
    "interior point check finds parent when child vertices touch parent boundary"
  );

  // windingOfRing on CW and CCW rings starting at vertical left-edge midpoint
  const verticalCw: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 5],
          [0, 10],
          [10, 10],
          [10, 0],
          [0, 0],
          [0, 5],
        ],
      ],
    },
  };
  const verticalCcw: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 5],
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 5],
        ],
      ],
    },
  };
  t.equals(
    simplepolygon(verticalCw).features[0].properties?.winding,
    -1,
    "vertical-start CW ring has winding -1"
  );
  t.equals(
    simplepolygon(verticalCcw).features[0].properties?.winding,
    1,
    "vertical-start CCW ring has winding +1"
  );

  t.end();
});

test("unkink-polygon -- UNK-A3 shared vertices, duplicates, T-junctions, and multi-way crossings", (t) => {
  // Line 158 fix: shared end0 === end1 does not emit phantom self-intersection
  const sharedEnd: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [-122.41816673299999, 37.7748993],
          [-122.418165433, 37.7749],
          [-122.41816673299999, 37.7748985],
          [-122.41816673299999, 37.7748993],
        ],
        [
          [-122.418166333, 37.7749011],
          [-122.418165433, 37.7749],
          [-122.418166833, 37.7749004],
          [-122.418166333, 37.7749011],
        ],
      ],
    },
  };
  t.equals(
    geojsonPolygonSelfIntersections(sharedEnd, (...a) => a).length,
    0,
    "equalArrays(end0, end1) prevents phantom crossing at shared endpoint"
  );

  // Consecutive duplicate vertices are stripped cleanly on cloned rings
  const dupBowtie: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [2, 0],
          [2, 0],
          [0, 2],
          [2, 2],
          [0, 0],
        ],
      ],
    },
  };
  const dupOut = unkinkPolygon(dupBowtie);
  t.equals(dupOut.features.length, 2, "bowtie with consecutive dup splits");
  t.equals(
    dupBowtie.geometry.coordinates[0].length,
    6,
    "consecutive dup input ring not mutated"
  );

  // OGC-valid hole touching outer shell at 1 vertex & two holes touching at 1 vertex
  const touchOuter: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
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
          [0, 0],
          [2, 6],
          [6, 2],
          [0, 0],
        ],
      ],
    },
  };
  const spTouchOuter = simplepolygon(touchOuter);
  t.equals(spTouchOuter.features.length, 2, "hole touching outer succeeds");
  t.deepEquals(
    spTouchOuter.features.map((f) => f.properties?.parent),
    [-1, 0],
    "hole touching outer gets parent 0"
  );

  const touchTwoHoles: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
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
          [1, 1],
          [1, 5],
          [5, 5],
          [5, 1],
          [1, 1],
        ],
        [
          [5, 5],
          [5, 9],
          [9, 9],
          [9, 5],
          [5, 5],
        ],
      ],
    },
  };
  const spTwoHoles = simplepolygon(touchTwoHoles);
  t.equals(spTwoHoles.features.length, 3, "two touching holes succeed");
  t.deepEquals(
    spTwoHoles.features.map((f) => f.properties?.parent),
    [-1, 0, 0],
    "both touching holes get parent 0"
  );

  // Outer pinched figure-8, outer T-junction, and outer collinear overlap
  const fig8: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [4, 0],
          [2, 2],
          [4, 4],
          [0, 4],
          [2, 2],
          [0, 0],
        ],
      ],
    },
  };
  const fig8Out = unkinkPolygon(fig8);
  t.equals(fig8Out.features.length, 2, "pinched figure-8 splits into 2");
  t.true(
    Math.abs(
      fig8Out.features.reduce(
        (acc, f) => acc + Math.abs(ringSignedArea(f.geometry.coordinates[0])),
        0
      ) - 8
    ) < 1e-9,
    "pinched figure-8 preserves exact area"
  );

  const tJunc: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [5, 0],
          [0, 10],
          [0, 0],
        ],
      ],
    },
  };
  const tJuncOut = unkinkPolygon(tJunc);
  t.equals(tJuncOut.features.length, 2, "outer T-junction splits into 2");
  t.true(
    tJuncOut.features.every((f) => kinks(f).features.length === 0),
    "outer T-junction outputs have no kinks"
  );
  t.true(
    Math.abs(
      tJuncOut.features.reduce(
        (acc, f) => acc + Math.abs(ringSignedArea(f.geometry.coordinates[0])),
        0
      ) - 50
    ) < 1e-9,
    "outer T-junction preserves exact area 50"
  );

  const colOverlap: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [5, 10],
          [5, 0],
          [2, 0],
          [2, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    },
  };
  const colOut = unkinkPolygon(colOverlap);
  t.equals(colOut.features.length, 2, "collinear overlap splits into 2");
  t.true(
    Math.abs(
      colOut.features.reduce(
        (acc, f) => acc + Math.abs(ringSignedArea(f.geometry.coordinates[0])),
        0
      ) - 70
    ) < 1e-9,
    "collinear overlap preserves exact area 70"
  );

  // Triple crossing (3 edges meeting at [3, 3]) & 4-way crossing
  const triple: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [6, 6],
          [0, 6],
          [6, 0],
          [3, 7],
          [3, -1],
          [0, 0],
        ],
      ],
    },
  };
  const tripleOut = unkinkPolygon(triple);
  t.equals(tripleOut.features.length, 6, "triple crossing emits 6 valid faces");
  t.true(
    tripleOut.features.every((f) => kinks(f).features.length === 0),
    "triple crossing outputs have no kinks"
  );
  t.true(
    Math.abs(
      tripleOut.features.reduce(
        (acc, f) => acc + Math.abs(ringSignedArea(f.geometry.coordinates[0])),
        0
      ) -
        (18 + 57 / 70)
    ) < 1e-9,
    "triple crossing preserves exact non-zero area"
  );

  const fourWay: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 10],
          [10, 0],
          [0, 10],
          [5, 12],
          [5, -2],
          [-2, 5],
          [12, 5],
          [0, 0],
        ],
      ],
    },
  };
  const fourWayOut = unkinkPolygon(fourWay);
  t.true(fourWayOut.features.length > 0, "4-way crossing succeeds");
  t.true(
    fourWayOut.features.every((f) => kinks(f).features.length === 0),
    "4-way crossing outputs have no kinks"
  );

  t.end();
});

function polygonPlanarArea(geom: Polygon): number {
  let total = Math.abs(ringSignedArea(geom.coordinates[0]));
  for (let i = 1; i < geom.coordinates.length; i++) {
    total -= Math.abs(ringSignedArea(geom.coordinates[i]));
  }
  return total;
}

test("unkink-polygon -- planarArrangeFallback holes, slits, pinched cavities, nested islands, and planar determineParents", (t) => {
  const b4Shifted: Position[] = [
    [20, 0],
    [26, 6],
    [20, 6],
    [26, 0],
    [23, 7],
    [23, -1],
    [20, 0],
  ];
  const b4Area = 18 + 57 / 70;

  // 1. Realistic GIS building: outer [0,0]..[10,10] with corner bowtie + centered CW courtyard
  //    + small CW hole touching bottom edge midpoint [5,0] (triggers cross-ring T-junction fallback)
  const gisBuilding: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [11.5, 9],
          [11.5, 11],
          [9, 9],
          [0, 10],
          [0, 0],
        ],
        [
          [2, 2],
          [2, 8],
          [8, 8],
          [8, 2],
          [2, 2],
        ],
        [
          [5, 0],
          [4.5, 1],
          [5.5, 1],
          [5, 0],
        ],
      ],
    },
  };
  const bldgOut = unkinkPolygon(gisBuilding);
  const bldgArea = bldgOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  const expectedBldgArea = 59 + 171 / 220; // 59.777272727272724
  t.equals(bldgOut.features.length, 3, "GIS building emits 3 valid faces");
  t.true(
    bldgOut.features.some((f) => f.geometry.coordinates.length === 3),
    "GIS building preserves both courtyard and touching hole on outer face"
  );
  t.true(
    bldgOut.features.every(
      (f) => geojsonPolygonSelfIntersections(f, (...a) => a).length === 0
    ),
    "GIS building outputs have 0 self-intersections"
  );
  t.true(
    Math.abs(bldgArea - expectedBldgArea) < 1e-9,
    "GIS building preserves exact area (outer + bowtie - courtyard - touching hole)"
  );

  // 2. Triple-crossing outer + centered CW hole [2,2]..[8,8] in left lobe
  const tripleOuter: Position[] = [
    [0, 0],
    [10, 0],
    [16, 6],
    [10, 6],
    [16, 0],
    [13, 7],
    [13, -1],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const tripleCenteredHole: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        tripleOuter,
        [
          [2, 2],
          [2, 8],
          [8, 8],
          [8, 2],
          [2, 2],
        ],
      ],
    },
  };
  const tripleHoleOut = unkinkPolygon(tripleCenteredHole);
  const tripleHoleArea = tripleHoleOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  const tripleNoHoleArea = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [tripleOuter] },
  }).features.reduce((acc, f) => acc + polygonPlanarArea(f.geometry), 0);
  t.true(
    Math.abs(tripleHoleArea - (tripleNoHoleArea - 36)) < 1e-9,
    "triple-crossing outer preserves left lobe minus centered CW hole (36)"
  );
  t.true(
    tripleHoleOut.features.every((f) => kinks(f).features.length === 0),
    "triple-crossing with centered CW hole outputs have 0 kinks"
  );

  // 3. Valid square [0,10]^2 + centered CW hole [2,8]^2 + separate triple-crossing ring
  const holedPlusTriple: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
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
          [2, 8],
          [8, 8],
          [8, 2],
          [2, 2],
        ],
        b4Shifted,
      ],
    },
  };
  const holedPlusTripleOut = unkinkPolygon(holedPlusTriple);
  const holedPlusTripleArea = holedPlusTripleOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  t.equals(
    holedPlusTripleOut.features.length,
    7,
    "valid holed square + triple emits 7 faces"
  );
  t.true(
    Math.abs(holedPlusTripleArea - (64 + b4Area)) < 1e-9,
    "valid holed square + triple preserves exact area 64 + (18 + 57/70)"
  );
  t.true(
    holedPlusTripleOut.features.every((f) => kinks(f).features.length === 0),
    "valid holed square + triple outputs have 0 kinks"
  );

  // 4. Single-ring polygon with 0-width collinear slit to centered CW hole + triple crossing
  const slitTriple: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [16, 6],
          [10, 6],
          [16, 0],
          [13, 7],
          [13, -1],
          [10, 10],
          [0, 10],
          [0, 5],
          [2, 5],
          [2, 8],
          [8, 8],
          [8, 2],
          [2, 2],
          [2, 5],
          [0, 5],
          [0, 0],
        ],
      ],
    },
  };
  const slitOut = unkinkPolygon(slitTriple);
  const slitArea = slitOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  t.true(
    Math.abs(slitArea - (tripleNoHoleArea - 36)) < 1e-9,
    "single-ring 0-width slit to CW hole + triple preserves exact area"
  );
  t.true(
    slitOut.features.every((f) => kinks(f).features.length === 0),
    "single-ring slit to CW hole + triple outputs have 0 kinks"
  );

  // 5. Single-ring pinched CW hole touching outer boundary + triple crossing (hole NOT filled in)
  const pinchedTriple: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [5, 0],
          [3, 4],
          [7, 4],
          [5, 0],
          [10, 0],
          [16, 6],
          [10, 6],
          [16, 0],
          [13, 7],
          [13, -1],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    },
  };
  const pinchedOut = unkinkPolygon(pinchedTriple);
  const pinchedArea = pinchedOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  t.true(
    Math.abs(pinchedArea - (tripleNoHoleArea - 8)) < 1e-9,
    "single-ring pinched CW hole + triple preserves hole (does not fill in)"
  );
  t.true(
    pinchedOut.features.every(
      (f) => geojsonPolygonSelfIntersections(f, (...a) => a).length === 0
    ),
    "single-ring pinched CW hole + triple outputs have 0 self-intersections"
  );

  // 6. Nested islands: square (100) + centered CW hole (36) + off-center CCW island (2.25) + triple,
  //    and 5-level concentric target + triple
  const islandPlusTriple: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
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
          [2, 8],
          [8, 8],
          [8, 2],
          [2, 2],
        ],
        [
          [3, 3],
          [4.5, 3],
          [4.5, 4.5],
          [3, 4.5],
          [3, 3],
        ],
        b4Shifted,
      ],
    },
  };
  const islOut = unkinkPolygon(islandPlusTriple);
  const islArea = islOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  t.equals(islOut.features.length, 8, "holed square + island + triple emits 8");
  t.true(
    Math.abs(islArea - (66.25 + b4Area)) < 1e-9,
    "holed square + off-center CCW island + triple preserves exact area"
  );
  t.true(
    islOut.features.every((f) => kinks(f).features.length === 0),
    "holed square + island + triple outputs have 0 kinks"
  );

  const concentric5: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [-10, -10],
          [10, -10],
          [10, 10],
          [-10, 10],
          [-10, -10],
        ],
        [
          [-8, -8],
          [-8, 8],
          [8, 8],
          [8, -8],
          [-8, -8],
        ],
        [
          [-6, -6],
          [6, -6],
          [6, 6],
          [-6, 6],
          [-6, -6],
        ],
        [
          [-4, -4],
          [-4, 4],
          [4, 4],
          [4, -4],
          [-4, -4],
        ],
        [
          [-2, -2],
          [2, -2],
          [2, 2],
          [-2, 2],
          [-2, -2],
        ],
        b4Shifted,
      ],
    },
  };
  const c5Out = unkinkPolygon(concentric5);
  const c5Area = c5Out.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  // 400 - 256 + 144 - 64 + 16 = 240
  t.equals(c5Out.features.length, 9, "5-level concentric + triple emits 9");
  t.true(
    Math.abs(c5Area - (240 + b4Area)) < 1e-9,
    "5-level concentric target + triple preserves all nested rings and center island"
  );
  t.true(
    c5Out.features.every((f) => kinks(f).features.length === 0),
    "5-level concentric target + triple outputs have 0 kinks"
  );

  // 7. Blocker 2: Planar determineParents on [0,0]..[180,180] enclosing [10,10]..[90,90]
  const planarLarge: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [180, 0],
          [180, 180],
          [0, 180],
          [0, 0],
        ],
        [
          [10, 10],
          [10, 90],
          [90, 90],
          [90, 10],
          [10, 10],
        ],
      ],
    },
  };
  const spPlanar = simplepolygon(planarLarge);
  t.deepEquals(
    spPlanar.features.map((f) => [
      f.properties?.parent,
      f.properties?.netWinding,
    ]),
    [
      [-1, 1],
      [0, 0],
    ],
    "determineParents uses 2D planar area for [0,0]..[180,180] enclosing [10,10]..[90,90]"
  );

  // 8. Minor 3: interiorPointOfRing overflow guard on 1e308-scale coordinates
  const extremeScale: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 1e308],
          [1, 1e308],
          [1, 1.4e308],
          [0, 1.4e308],
          [0, 1e308],
        ],
        [
          [0.5, 1e308],
          [0, 1.2e308],
          [1, 1.2e308],
          [0.5, 1e308],
        ],
      ],
    },
  };
  const spExtreme = simplepolygon(extremeScale);
  t.deepEquals(
    spExtreme.features.map((f) => [
      f.properties?.parent,
      f.properties?.netWinding,
    ]),
    [
      [-1, 1],
      [0, 0],
    ],
    "interiorPointOfRing avoids 1e308 midpoint overflow"
  );

  t.end();
});

function hasRepeatedRingVertex(ring: Position[]): boolean {
  const seen = new Set<string>();
  for (let i = 0; i < ring.length - 1; i++) {
    const x = ring[i][0] === 0 ? 0 : ring[i][0];
    const y = ring[i][1] === 0 ? 0 : ring[i][1];
    const key = `${x},${y}`;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

const testF64Buf = new ArrayBuffer(8);
const testF64View = new DataView(testF64Buf);

function testFloatToME(x: number): [bigint, number] {
  if (x === 0) return [BigInt(0), 0];
  testF64View.setFloat64(0, x, false);
  const bits = testF64View.getBigUint64(0, false);
  const sign = bits >> BigInt(63) ? BigInt(-1) : BigInt(1);
  const expBits = Number((bits >> BigInt(52)) & BigInt(0x7ff));
  const frac = bits & BigInt("0xfffffffffffff");
  if (expBits === 0) return [sign * frac, -1074];
  return [sign * (BigInt("0x10000000000000") + frac), expBits - 1075];
}

function testExactSub(a: number, b: number): [bigint, number] {
  const [ma, ea] = testFloatToME(a);
  const [mb, eb] = testFloatToME(b);
  const zero = BigInt(0);
  if (ma === zero) return [-mb, eb];
  if (mb === zero) return [ma, ea];
  if (ea >= eb) return [(ma << BigInt(ea - eb)) - mb, eb];
  return [ma - (mb << BigInt(eb - ea)), ea];
}

function testExactOrientSign(
  a: Position,
  b: Position,
  p: Position
): -1 | 0 | 1 {
  const [m1, e1] = testExactSub(a[0], p[0]);
  const [m2, e2] = testExactSub(b[1], p[1]);
  const [m3, e3] = testExactSub(a[1], p[1]);
  const [m4, e4] = testExactSub(b[0], p[0]);
  const lhsM = m1 * m2;
  const rhsM = m3 * m4;
  const zero = BigInt(0);
  let diff: bigint;
  if (lhsM === zero) {
    diff = -rhsM;
  } else if (rhsM === zero) {
    diff = lhsM;
  } else {
    const lhsE = e1 + e2;
    const rhsE = e3 + e4;
    diff =
      lhsE >= rhsE
        ? (lhsM << BigInt(lhsE - rhsE)) - rhsM
        : lhsM - (rhsM << BigInt(rhsE - lhsE));
  }
  return diff > zero ? 1 : diff < zero ? -1 : 0;
}

function hasExactProperCrossing(rings: Position[][]): boolean {
  const segs: [Position, Position][] = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let e = 0; e < ring.length - 1; e++) {
      segs.push([ring[e], ring[e + 1]]);
    }
  }
  for (let i = 0; i < segs.length; i++) {
    const [a0, a1] = segs[i];
    const aMinX = a0[0] < a1[0] ? a0[0] : a1[0];
    const aMaxX = a0[0] > a1[0] ? a0[0] : a1[0];
    const aMinY = a0[1] < a1[1] ? a0[1] : a1[1];
    const aMaxY = a0[1] > a1[1] ? a0[1] : a1[1];
    for (let j = i + 1; j < segs.length; j++) {
      const [b0, b1] = segs[j];
      const bMinX = b0[0] < b1[0] ? b0[0] : b1[0];
      const bMaxX = b0[0] > b1[0] ? b0[0] : b1[0];
      const bMinY = b0[1] < b1[1] ? b0[1] : b1[1];
      const bMaxY = b0[1] > b1[1] ? b0[1] : b1[1];
      if (aMaxX < bMinX || bMaxX < aMinX || aMaxY < bMinY || bMaxY < aMinY) {
        continue;
      }
      if (
        (a0[0] === b0[0] && a0[1] === b0[1]) ||
        (a0[0] === b1[0] && a0[1] === b1[1]) ||
        (a1[0] === b0[0] && a1[1] === b0[1]) ||
        (a1[0] === b1[0] && a1[1] === b1[1])
      ) {
        continue;
      }
      const o1 = testExactOrientSign(a0, a1, b0);
      const o2 = testExactOrientSign(a0, a1, b1);
      if (o1 * o2 < 0) {
        const o3 = testExactOrientSign(b0, b1, a0);
        const o4 = testExactOrientSign(b0, b1, a1);
        if (o3 * o4 < 0) return true;
      }
    }
  }
  return false;
}

test("unkink-polygon -- shared-vertex crossing components and exact straddle splitting", (t) => {
  // Blocker 1: Shared vertex + crossing component (D1, D2, D3, D6, D9, D10)
  const sharedCrossCases: {
    name: string;
    rings: Position[][];
    expectedArea: number;
    checkPositiveWinding: boolean;
  }[] = [
    {
      name: "D1 single-ring pinch + CW crossing loop",
      rings: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
          [4, 12],
          [8, 4],
          [0, 0],
        ],
      ],
      expectedArea: 190 / 3,
      checkPositiveWinding: false,
    },
    {
      name: "D2 single-ring pinch + CCW crossing loop",
      rings: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
          [8, 4],
          [4, 12],
          [0, 0],
        ],
      ],
      expectedArea: 305 / 3,
      checkPositiveWinding: true,
    },
    {
      name: "D3 L-shape reflex corner [5,5] + crossing triangle",
      rings: [
        [
          [0, 0],
          [10, 0],
          [10, 5],
          [5, 5],
          [5, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [5, 5],
          [12, 2],
          [2, 12],
          [5, 5],
        ],
      ],
      expectedArea: 597 / 7,
      checkPositiveWinding: true,
    },
    {
      name: "D6 V-notch corner [5,5] + crossing triangle",
      rings: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [5, 5],
          [0, 10],
          [0, 0],
        ],
        [
          [5, 5],
          [12, 3],
          [3, -2],
          [5, 5],
        ],
      ],
      expectedArea: 5213 / 90,
      checkPositiveWinding: false,
    },
    {
      name: "D9 two rings crossing at shared [0,0] + 3 edge crossings",
      rings: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [-2, -2],
          [0, 0],
          [4, 12],
          [8, 4],
          [-2, -2],
        ],
      ],
      expectedArea: 62,
      checkPositiveWinding: false,
    },
    {
      name: "D10 3-ring transitive crossing chain sharing [0,0]",
      rings: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [1, -4],
          [7, -4],
          [7, 4],
          [1, 4],
          [1, -4],
        ],
        [
          [0, 0],
          [0, -6],
          [6, -6],
          [0, 0],
        ],
      ],
      expectedArea: 275 / 2,
      checkPositiveWinding: true,
    },
  ];

  for (let i = 0; i < sharedCrossCases.length; i++) {
    const tc = sharedCrossCases[i];
    const feat: Feature<Polygon> = {
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: tc.rings },
    };
    const sp = simplepolygon(feat);
    const out = unkinkPolygon(feat);
    const area = out.features.reduce(
      (acc, f) => acc + polygonPlanarArea(f.geometry),
      0
    );
    t.true(
      Math.abs(area - tc.expectedArea) < 1e-9,
      `${tc.name}: preserves exact planar area`
    );
    t.true(
      out.features.every(
        (f) =>
          kinks(f).features.length === 0 &&
          geojsonPolygonSelfIntersections(f, (...a) => a).length === 0 &&
          !hasExactProperCrossing(f.geometry.coordinates) &&
          f.geometry.coordinates.every((r) => !hasRepeatedRingVertex(r))
      ),
      `${tc.name}: emits simple kink-free polygons with no repeated ring vertices`
    );
    if (tc.checkPositiveWinding) {
      t.true(
        sp.features.every((f) => {
          const geomW = ringSignedArea(f.geometry.coordinates[0]) >= 0 ? 1 : -1;
          return (
            f.properties?.winding === geomW &&
            typeof f.properties?.netWinding === "number" &&
            f.properties.netWinding > 0
          );
        }),
        `${tc.name}: simplepolygon winding/netWinding match ring orientation`
      );
    }
  }

  // Verify non-crossing vertex-touching hole on a self-crossing bowtie stays on primary path
  const bowtieTouchHole: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [0, 10],
          [10, 10],
          [0, 0],
        ],
        [
          [0, 0],
          [2, 1],
          [4, 1],
          [0, 0],
        ],
      ],
    },
  };
  const spBowtieTouch = simplepolygon(bowtieTouchHole);
  t.equals(
    spBowtieTouch.features.length,
    3,
    "bowtie + non-crossing vertex-touching hole stays on primary path (3 rings)"
  );

  // Blocker 2: Exact straddle predicate on diagonal wall sweep (k=10..89, 80/80)
  const a0: Position = [0.1, 0.2];
  const a1: Position = [10.3, 7.9];
  const dx = a1[0] - a0[0];
  const dy = a1[1] - a0[1];
  const len = Math.hypot(dx, dy);
  const tx = dx / len;
  const ty = dy / len;
  const nx = -dy / len;
  const ny = dx / len;
  const diagOuter: Position[] = [
    [a0[0], a0[1]],
    [a1[0], a1[1]],
    [a1[0] + 10 * nx, a1[1] + 10 * ny],
    [a0[0] + 10 * nx, a0[1] + 10 * ny],
    [a0[0], a0[1]],
  ];
  const tripleFar: Position[] = [
    [30, 0],
    [36, 6],
    [30, 6],
    [36, 0],
    [33, 7],
    [33, -1],
    [30, 0],
  ];
  const expectedDiagArea = 10 * len - 1.2 + (18 + 57 / 70);
  let diagValidCount = 0;
  for (let k = 10; k < 90; k++) {
    const frac = k / 100;
    const px = a0[0] + frac * dx;
    const py = a0[1] + frac * dy;
    const hole: Position[] = [
      [px, py],
      [px + 2 * nx - 0.6 * tx, py + 2 * ny - 0.6 * ty],
      [px + 2 * nx + 0.6 * tx, py + 2 * ny + 0.6 * ty],
      [px, py],
    ];
    const out = unkinkPolygon({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [diagOuter, hole, tripleFar] },
    });
    const totalArea = out.features.reduce(
      (acc, f) => acc + polygonPlanarArea(f.geometry),
      0
    );
    const allClean = out.features.every(
      (f) =>
        !hasExactProperCrossing(f.geometry.coordinates) &&
        f.geometry.coordinates.every(
          (r) =>
            !hasRepeatedRingVertex(r) &&
            kinks({
              type: "Feature",
              properties: {},
              geometry: { type: "Polygon", coordinates: [r] },
            }).features.length === 0
        )
    );
    if (allClean && Math.abs(totalArea - expectedDiagArea) < 1e-6) {
      diagValidCount++;
    }
  }
  t.equals(
    diagValidCount,
    80,
    "diagonal wall + touching CW hole + triple passes 80/80 with 0 exact crossings"
  );

  // Blocker 2: Rotated triple-crossing GIS building (B1.2 + courtyard + touching hole at [3,0], i=1..50)
  const b12Outer: Position[] = [
    [0, 0],
    [10, 0],
    [16, 6],
    [10, 6],
    [16, 0],
    [13, 7],
    [13, -1],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const b12Courtyard: Position[] = [
    [2, 2],
    [2, 8],
    [8, 8],
    [8, 2],
    [2, 2],
  ];
  const b12Touch: Position[] = [
    [3, 0],
    [2.5, 1],
    [3.5, 1],
    [3, 0],
  ];
  const baseB12Area = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [b12Outer, b12Courtyard, b12Touch],
    },
  }).features.reduce((acc, f) => acc + polygonPlanarArea(f.geometry), 0);

  let rotValidCount = 0;
  for (let i = 1; i <= 50; i++) {
    const theta = i * 0.123;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const rot = (ring: Position[]): Position[] =>
      ring.map((p) => [p[0] * c - p[1] * s, p[0] * s + p[1] * c]);
    const out = unkinkPolygon({
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [rot(b12Outer), rot(b12Courtyard), rot(b12Touch)],
      },
    });
    const totalArea = out.features.reduce(
      (acc, f) => acc + polygonPlanarArea(f.geometry),
      0
    );
    const allClean = out.features.every(
      (f) =>
        !hasExactProperCrossing(f.geometry.coordinates) &&
        f.geometry.coordinates.every(
          (r) =>
            !hasRepeatedRingVertex(r) &&
            kinks({
              type: "Feature",
              properties: {},
              geometry: { type: "Polygon", coordinates: [r] },
            }).features.length === 0
        )
    );
    if (allClean && Math.abs(totalArea - baseB12Area) < 1e-6) {
      rotValidCount++;
    }
  }
  t.equals(
    rotValidCount,
    50,
    "rotated triple-crossing GIS building + courtyard + touching hole passes 50/50"
  );

  // Round-4: Exact half-plane + orient2dSign DCEL radial sort on rotated shared-edge geometries
  // (theta = i * 0.419, offset = (1.7, -2.3), i = 1..50; includes i = 5, 11, 19, 45, 50)
  const r4Sq: Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const r4NotchCw: Position[] = [
    [2, 0],
    [2, 4],
    [8, 4],
    [8, 0],
    [2, 0],
  ];
  const r4NotchCcw: Position[] = [
    [2, 0],
    [8, 0],
    [8, 4],
    [2, 4],
    [2, 0],
  ];
  const r4Ear: Position[] = [
    [10, 10],
    [12, 6],
    [6, 12],
    [10, 10],
  ];
  const r4AdjWall: Position[] = [
    [2, -4],
    [8, -4],
    [8, 0],
    [2, 0],
    [2, -4],
  ];
  const r4ColOverlap: Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [5, 10],
    [5, 0],
    [2, 0],
    [2, 10],
    [0, 10],
    [0, 0],
  ];
  const r4Triple: Position[] = [
    [20, 0],
    [26, 6],
    [20, 6],
    [26, 0],
    [23, 7],
    [23, -1],
    [20, 0],
  ];
  const r4TripleArea = 18 + 57 / 70;
  const r4Families: {
    name: string;
    rings: Position[][];
    expectedArea: number;
  }[] = [
    {
      name: "rotated building (square + shared-edge CW notch + corner ear)",
      rings: [r4Sq, r4NotchCw, r4Ear],
      expectedArea: 78,
    },
    {
      name: "rotated T11_shared_edge_notch_hole + triple",
      rings: [r4Sq, r4NotchCw, r4Triple],
      expectedArea: 76 + r4TripleArea,
    },
    {
      name: "rotated CCW overlapping shared-edge rectangles + triple",
      rings: [r4Sq, r4NotchCcw, r4Triple],
      expectedArea: 100 + r4TripleArea,
    },
    {
      name: "rotated adjacent wall rectangles + triple",
      rings: [r4Sq, r4AdjWall, r4Triple],
      expectedArea: 124 + r4TripleArea,
    },
    {
      name: "rotated colOverlap + triple",
      rings: [r4ColOverlap, r4Triple],
      expectedArea: 70 + r4TripleArea,
    },
  ];
  const rotOff = (ring: Position[], theta: number): Position[] => {
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    return ring.map((p) => [
      p[0] * c - p[1] * s + 1.7,
      p[0] * s + p[1] * c - 2.3,
    ]);
  };
  for (let fIdx = 0; fIdx < r4Families.length; fIdx++) {
    const fam = r4Families[fIdx];
    let passCount = 0;
    for (let i = 1; i <= 50; i++) {
      const theta = i * 0.419;
      const out = unkinkPolygon({
        type: "Feature",
        properties: {},
        geometry: {
          type: "Polygon",
          coordinates: fam.rings.map((r) => rotOff(r, theta)),
        },
      });
      const totalArea = out.features.reduce(
        (acc, f) => acc + polygonPlanarArea(f.geometry),
        0
      );
      const allClean =
        out.features.length > 0 &&
        out.features.every(
          (f) =>
            !hasExactProperCrossing(f.geometry.coordinates) &&
            polygonPlanarArea(f.geometry) > 0 &&
            f.geometry.coordinates.every(
              (r) =>
                r.length >= 4 &&
                r[0][0] === r[r.length - 1][0] &&
                r[0][1] === r[r.length - 1][1] &&
                !hasRepeatedRingVertex(r) &&
                Math.abs(ringSignedArea(r)) > 0
            )
        );
      if (allClean && Math.abs(totalArea - fam.expectedArea) < 1e-9) {
        passCount++;
      }
    }
    t.equals(
      passCount,
      50,
      `${fam.name}: passes 50/50 within 1e-9 exact area and 0 exact crossings`
    );
  }

  t.end();
});

test("unkink-polygon -- exact pairwise crossing verification across CRS scales and near-endpoint crossings", (t) => {
  const xform = (
    ring: Position[],
    theta: number,
    scale: number,
    ox: number,
    oy: number
  ): Position[] => {
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    return ring.map((p) => [
      (p[0] * c - p[1] * s) * scale + ox,
      (p[0] * s + p[1] * c) * scale + oy,
    ]);
  };

  const isCleanOutput = (out: FeatureCollection<Polygon>): boolean =>
    out.features.length > 0 &&
    out.features.every(
      (f) =>
        !hasExactProperCrossing(f.geometry.coordinates) &&
        polygonPlanarArea(f.geometry) > 0 &&
        f.geometry.coordinates.every(
          (r) =>
            r.length >= 4 &&
            r[0][0] === r[r.length - 1][0] &&
            r[0][1] === r[r.length - 1][1] &&
            !hasRepeatedRingVertex(r) &&
            Math.abs(ringSignedArea(r)) > 0
        )
    );

  const sq: Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const notchCw: Position[] = [
    [2, 0],
    [2, 4],
    [8, 4],
    [8, 0],
    [2, 0],
  ];
  const courtyard: Position[] = [
    [2, 6],
    [2, 9],
    [8, 9],
    [8, 6],
    [2, 6],
  ];
  const adjWall: Position[] = [
    [2, -4],
    [8, -4],
    [8, 0],
    [2, 0],
    [2, -4],
  ];
  const colOverlap: Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [5, 10],
    [5, 0],
    [2, 0],
    [2, 10],
    [0, 10],
    [0, 0],
  ];
  const tJunc: Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [5, 0],
    [0, 10],
    [0, 0],
  ];
  const triple: Position[] = [
    [20, 0],
    [26, 6],
    [20, 6],
    [26, 0],
    [23, 7],
    [23, -1],
    [20, 0],
  ];
  const tripleArea = 18 + 57 / 70;
  const dumbbellGap = 1e-6;
  const dumbbell: Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [5, 10],
    [5, dumbbellGap],
    [2, dumbbellGap],
    [2, 10],
    [0, 10],
    [0, 0],
  ];

  // Reproducer A: Valid rotated colOverlap with phantom crossing from unshifted isects()
  for (const idx of [24, 50]) {
    const ring = xform(colOverlap, idx * 0.419, 1.0, 1.7, -2.3);
    const feat: Feature<Polygon> = {
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [ring] },
    };
    t.false(
      hasExactProperCrossing([ring]),
      `Reproducer A (i=${idx}): rotated input has 0 exact proper crossings`
    );
    t.true(
      geojsonPolygonSelfIntersections(feat, (...a) => a).length > 0,
      `Reproducer A (i=${idx}): triggers phantom crossing in raw isects()`
    );
    const out = unkinkPolygon(feat);
    const totalArea = out.features.reduce(
      (acc, f) => acc + polygonPlanarArea(f.geometry),
      0
    );
    t.equals(
      out.features.length,
      1,
      `Reproducer A (i=${idx}): preserves valid single polygon without phantom split`
    );
    t.true(
      isCleanOutput(out) && Math.abs(totalArea - 70) < 1e-9,
      `Reproducer A (i=${idx}): emits clean polygon with exact area 70`
    );
  }

  // Reproducer B: Valid WebMercator dumbbell (3 um neck gap) standalone & + triple
  const wmScale = 3.0;
  const wmOx = -13627541.23;
  const wmOy = 4547675.12;
  let dbAlonePass = 0;
  let dbCombPass = 0;
  const expDbArea = (70 + 3 * dumbbellGap) * wmScale * wmScale;
  const expDbCombArea = expDbArea + tripleArea * wmScale * wmScale;
  for (let i = 1; i <= 25; i++) {
    const theta = i * 0.137;
    const dbRing = xform(dumbbell, theta, wmScale, wmOx, wmOy);
    const tfRing = xform(triple, theta, wmScale, wmOx, wmOy);
    const outAlone = unkinkPolygon({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [dbRing] },
    });
    const areaAlone = outAlone.features.reduce(
      (acc, f) => acc + polygonPlanarArea(f.geometry),
      0
    );
    if (
      isCleanOutput(outAlone) &&
      outAlone.features.length === 1 &&
      Math.abs(areaAlone - expDbArea) < 1e-5
    ) {
      dbAlonePass++;
    }
    const outComb = unkinkPolygon({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [dbRing, tfRing] },
    });
    const areaComb = outComb.features.reduce(
      (acc, f) => acc + polygonPlanarArea(f.geometry),
      0
    );
    if (
      isCleanOutput(outComb) &&
      outComb.features.length === 7 &&
      Math.abs(areaComb - expDbCombArea) < 1e-5
    ) {
      dbCombPass++;
    }
  }
  t.equals(
    dbAlonePass,
    25,
    "Reproducer B: valid WebMercator 3um-gap dumbbell standalone passes 25/25"
  );
  t.equals(
    dbCombPass,
    25,
    "Reproducer B: valid WebMercator 3um-gap dumbbell + triple passes 25/25"
  );

  // Reproducer C1: triple across WGS84 SF 10m, UTM 10N, WebMercator (30/30 each)
  const gisCrs: { name: string; scale: number; ox: number; oy: number }[] = [
    { name: "WGS84 SF 10m", scale: 1e-5, ox: -122.418165, oy: 37.774901 },
    { name: "UTM 10N", scale: 2.5, ox: 551234.567, oy: 4182345.678 },
    { name: "WebMercator", scale: 3.0, ox: -13627541.23, oy: 4547675.12 },
  ];
  for (const crs of gisCrs) {
    let triplePass = 0;
    const expArea = tripleArea * crs.scale * crs.scale;
    for (let i = 1; i <= 30; i++) {
      const ring = xform(triple, i * 0.137, crs.scale, crs.ox, crs.oy);
      const out = unkinkPolygon({
        type: "Feature",
        properties: {},
        geometry: { type: "Polygon", coordinates: [ring] },
      });
      const totalArea = out.features.reduce(
        (acc, f) => acc + polygonPlanarArea(f.geometry),
        0
      );
      if (
        isCleanOutput(out) &&
        out.features.length === 6 &&
        Math.abs(totalArea - expArea) < expArea * 1e-7
      ) {
        triplePass++;
      }
    }
    t.equals(
      triplePass,
      30,
      `Reproducer C1 (${crs.name}): rotated triple passes 30/30 with 6 clean triangles`
    );
  }

  // Reproducer C2: 0.1m symmetric bowtie in WGS84 SF (scale=1e-7, theta=0.137)
  const bowtie10: Position[] = [
    [0, 0],
    [10, 0],
    [0, 10],
    [10, 10],
    [0, 0],
  ];
  const bwRing = xform(bowtie10, 0.137, 1e-7, -122.418165, 37.774901);
  const bwOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [bwRing] },
  });
  const expLobeArea = 25 * 1e-14;
  t.equals(
    bwOut.features.length,
    2,
    "Reproducer C2: 0.1m WGS84 bowtie emits 2 triangles"
  );
  t.true(
    isCleanOutput(bwOut) &&
      bwOut.features.every(
        (f) =>
          Math.abs(polygonPlanarArea(f.geometry) - expLobeArea) <
          expLobeArea * 1e-5
      ),
    "Reproducer C2: 0.1m WGS84 bowtie preserves symmetric lobe areas (no 20% unshifted drift)"
  );

  // Reproducer C3: Combined real building rings across WGS84 SF, UTM 10N, WebMercator
  for (const crs of gisCrs) {
    let colCombPass = 0;
    let bldgCombPass = 0;
    const s2 = crs.scale * crs.scale;
    const expCol = (70 + tripleArea) * s2;
    const expBldg = (100 - 24 - 18 + 24 + tripleArea) * s2;
    for (let i = 1; i <= 15; i++) {
      const theta = i * 0.137;
      const outCol = unkinkPolygon({
        type: "Feature",
        properties: {},
        geometry: {
          type: "Polygon",
          coordinates: [
            xform(colOverlap, theta, crs.scale, crs.ox, crs.oy),
            xform(triple, theta, crs.scale, crs.ox, crs.oy),
          ],
        },
      });
      const areaCol = outCol.features.reduce(
        (acc, f) => acc + polygonPlanarArea(f.geometry),
        0
      );
      if (isCleanOutput(outCol) && Math.abs(areaCol - expCol) < expCol * 1e-7) {
        colCombPass++;
      }

      const outBldg = unkinkPolygon({
        type: "Feature",
        properties: {},
        geometry: {
          type: "Polygon",
          coordinates: [
            xform(sq, theta, crs.scale, crs.ox, crs.oy),
            xform(notchCw, theta, crs.scale, crs.ox, crs.oy),
            xform(courtyard, theta, crs.scale, crs.ox, crs.oy),
            xform(adjWall, theta, crs.scale, crs.ox, crs.oy),
            xform(triple, theta, crs.scale, crs.ox, crs.oy),
          ],
        },
      });
      const areaBldg = outBldg.features.reduce(
        (acc, f) => acc + polygonPlanarArea(f.geometry),
        0
      );
      if (
        isCleanOutput(outBldg) &&
        Math.abs(areaBldg - expBldg) < expBldg * 1e-7
      ) {
        bldgCombPass++;
      }
    }
    t.equals(
      colCombPass,
      15,
      `Reproducer C3 (${crs.name}): colOverlap + triple passes 15/15`
    );
    t.equals(
      bldgCombPass,
      15,
      `Reproducer C3 (${crs.name}): 5-ring building + triple passes 15/15`
    );
  }

  // Reproducers D, E, F: Standalone rotated tJunc, colOverlap, and [sq, notchCw] when numSelfIsect > 0
  const standaloneSpecs: {
    name: string;
    rings: Position[][];
    expectedUnitArea: number;
  }[] = [
    { name: "Reproducer D (tJunc)", rings: [tJunc], expectedUnitArea: 50 },
    {
      name: "Reproducer E (colOverlap)",
      rings: [colOverlap],
      expectedUnitArea: 70,
    },
    {
      name: "Reproducer F ([sq, notchCw])",
      rings: [sq, notchCw],
      expectedUnitArea: 76,
    },
  ];
  const standaloneCrs = [
    { name: "Planar", scale: 1.0, ox: 1.7, oy: -2.3 },
    { name: "WGS84 SF", scale: 1e-5, ox: -122.418165, oy: 37.774901 },
    { name: "WebMercator", scale: 3.0, ox: -13627541.23, oy: 4547675.12 },
  ];
  for (const spec of standaloneSpecs) {
    let checked = 0;
    let passed = 0;
    for (const crs of standaloneCrs) {
      const expArea = spec.expectedUnitArea * crs.scale * crs.scale;
      for (let i = 1; i <= 50; i++) {
        const theta = i * 0.419;
        const feat: Feature<Polygon> = {
          type: "Feature",
          properties: {},
          geometry: {
            type: "Polygon",
            coordinates: spec.rings.map((r) =>
              xform(r, theta, crs.scale, crs.ox, crs.oy)
            ),
          },
        };
        if (geojsonPolygonSelfIntersections(feat, (...a) => a).length === 0) {
          continue;
        }
        checked++;
        const out = unkinkPolygon(feat);
        const totalArea = out.features.reduce(
          (acc, f) => acc + polygonPlanarArea(f.geometry),
          0
        );
        if (
          isCleanOutput(out) &&
          Math.abs(totalArea - expArea) < expArea * 1e-6
        ) {
          passed++;
        }
      }
    }
    t.true(
      checked > 0 && passed === checked,
      `${spec.name}: passes ${passed}/${checked} across Planar/WGS84/WebMercator when numSelfIsect > 0`
    );
  }

  // Near-vertical edge frac0 precision guard (dx = 1e-12, dy = 10 crossed twice)
  const nearVert: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1e-12, 10],
          [6, 10],
          [6, 8],
          [-2, 6],
          [-2, 4],
          [6, 2],
          [6, 0],
          [0, 0],
        ],
      ],
    },
  };
  const nvOut = unkinkPolygon(nearVert);
  const nvArea = nvOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  // Top & bottom trapezoids (16.5 each) + left trapezoid [-2,0]x[3.5,6.5] (5) = 38
  t.equals(
    nvOut.features.length,
    3,
    "near-vertical edge double-crossing emits 3 polygons"
  );
  t.true(
    isCleanOutput(nvOut) && Math.abs(nvArea - 38) < 1e-9,
    "near-vertical edge double-crossing preserves exact area 38"
  );

  t.end();
});

test("turf-unkink-polygon -- Round-6 crossing-order tightening, near-parallel exact BigInt accuracy, and 2-vertex spike guard", (t) => {
  const isCleanNonEmpty = (out: FeatureCollection<Polygon>): boolean =>
    out.features.length > 0 &&
    out.features.every(
      (f) =>
        !hasExactProperCrossing(f.geometry.coordinates) &&
        polygonPlanarArea(f.geometry) > 0 &&
        f.geometry.coordinates.every(
          (r) =>
            r.length >= 4 &&
            r[0][0] === r[r.length - 1][0] &&
            r[0][1] === r[r.length - 1][1] &&
            !hasRepeatedRingVertex(r) &&
            Math.abs(ringSignedArea(r)) > 0 &&
            kinks({
              type: "Feature",
              properties: {},
              geometry: { type: "Polygon", coordinates: [r] },
            }).features.length === 0
        )
    );

  // Blocker 1a & 1b: Close-pair crossings 1.2e-9 apart whose raw isects() frac0 order reverses
  // under opposite-sign ~9e-10 drift in WebMercator SF and WGS84 SF
  const swapCases: {
    name: string;
    L: number;
    ox: number;
    oy: number;
    theta: number;
  }[] = [
    {
      name: "WebMercator SF",
      L: 5000,
      ox: -13627541.23,
      oy: 4547675.12,
      theta: 3.19,
    },
    {
      name: "WGS84 SF",
      L: 0.1,
      ox: -122.418165,
      oy: 37.774901,
      theta: 2.86,
    },
  ];
  for (const sc of swapCases) {
    const c = Math.cos(sc.theta);
    const s = Math.sin(sc.theta);
    const pt = (x: number, y: number): Position => [
      (x * c - y * s) * sc.L + sc.ox,
      (x * s + y * c) * sc.L + sc.oy,
    ];
    const ring0: Position[] = [
      pt(0, 0),
      pt(1, 0),
      pt(2, 0.01),
      pt(2, 1),
      pt(-1, 1),
      pt(-1, 0.01),
      pt(0, 0),
    ];
    const ring1: Position[] = [
      pt(0.1, -0.02),
      pt(1.1, 0.03),
      pt(0.9 + 1.2e-9, 0.02),
      pt(-0.1 + 1.2e-9, -0.03),
      pt(0.1, -0.02),
    ];
    const feat: Feature<Polygon> = {
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [ring0, ring1] },
    };

    // Confirm raw isects() indeed swaps the frac0 order along ring0 edge0 (e1=2 before e1=0)
    const rows = geojsonPolygonSelfIntersections(
      feat,
      (_isect, r0, e0, _s0, _en0, frac0, r1, e1) => ({
        r0,
        e0,
        frac0,
        r1,
        e1,
      })
    );
    const onEdge0 = rows.filter((row) => row.r0 === 0 && row.e0 === 0);
    const rowE0 = onEdge0.find((row) => row.r1 === 1 && row.e1 === 0);
    const rowE2 = onEdge0.find((row) => row.r1 === 1 && row.e1 === 2);
    t.true(
      rowE0 !== undefined && rowE2 !== undefined && rowE2.frac0 < rowE0.frac0,
      `${sc.name}: raw isects() swaps frac0 order along edge0 (e1=2 before e1=0)`
    );

    const out = unkinkPolygon(feat);
    const totalArea = out.features.reduce(
      (acc, f) => acc + polygonPlanarArea(f.geometry),
      0
    );
    const expectedArea = 2.99 * sc.L * sc.L;
    t.equals(
      out.features.length,
      2,
      `${sc.name}: emits 2 clean polygons after rejecting drifted frac0 order`
    );
    t.true(
      isCleanNonEmpty(out) &&
        Math.abs(totalArea - expectedArea) < expectedArea * 1e-8,
      `${sc.name}: 0 exact crossings, 0 kinks, and exact union area`
    );
  }

  // Blocker 2: Near-parallel crossings (|det| ~ 18.6 * eps * detSum) must delegate to exact BigInt
  // orient2dExact + exactUnitRatio in both buildPairwiseCrossingMap and planarArrangeFallback
  const a0: Position = [0, 0];
  const a1: Position = [1.088, 1.188];
  const delta = 38 * Number.EPSILON * 1.188;
  const mid: Position = [0.544, 0.594];
  const b0: Position = [mid[0] - 0.544, mid[1] - 0.5 * (1.188 + delta)];
  const b1: Position = [mid[0] + 0.544, mid[1] + 0.5 * (1.188 + delta)];
  const dx = a1[0] - a0[0];
  const dy = a1[1] - a0[1];
  const b0Shifted: Position = [mid[0] - 0.8 * dx, mid[1] - 0.8 * (dy + delta)];
  const b1Shifted: Position = [mid[0] + 0.2 * dx, mid[1] + 0.2 * (dy + delta)];

  // Exact rational crossing points: t = 45/91 for (b0,b1) and t = 453/910 for (b0Shifted,b1Shifted)
  const exactPtB: Position = [(45 / 91) * dx, (45 / 91) * dy];
  const exactPtS: Position = [(453 / 910) * dx, (453 / 910) * dy];

  const extractNewVerts = (
    out: FeatureCollection<Polygon>,
    inputVerts: Position[]
  ): Position[] => {
    const newVerts: Position[] = [];
    for (const f of out.features) {
      for (const ring of f.geometry.coordinates) {
        for (let i = 0; i < ring.length - 1; i++) {
          const p = ring[i];
          const isInput = inputVerts.some(
            (v) => v[0] === p[0] && v[1] === p[1]
          );
          if (!isInput) newVerts.push(p);
        }
      }
    }
    return newVerts;
  };

  // Primary-path guard (exact prompt a0,a1,b0,b1 in non-sliver figure-8)
  const fig8PrimaryRing: Position[] = [a0, a1, [2, 0], b0, b1, [-1, 2], a0];
  const outPrimary = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [fig8PrimaryRing] },
  });
  const newPrimary = extractNewVerts(outPrimary, fig8PrimaryRing.slice(0, -1));
  const errPrimary = Math.max(
    ...newPrimary.map((v) => Math.hypot(v[0] - exactPtB[0], v[1] - exactPtB[1]))
  );
  t.true(
    outPrimary.features.length === 2 &&
      isCleanNonEmpty(outPrimary) &&
      newPrimary.length === 2 &&
      errPrimary <= 1e-12,
    `near-parallel primary guard: exact BigInt crossing vertex within 1e-12 (err=${errPrimary.toExponential(2)})`
  );

  // Fallback-path guard (shifted near-parallel wide figure-8 and 4-vertex bowtie)
  for (const [label, ring] of [
    [
      "wide figure-8",
      [a0, a1, [2, 0], b0Shifted, b1Shifted, [-1, 2], a0] as Position[],
    ],
    ["4-vertex bowtie", [a0, a1, b0Shifted, b1Shifted, a0] as Position[]],
  ] as const) {
    const out = unkinkPolygon({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [ring] },
    });
    const newVerts = extractNewVerts(out, ring.slice(0, -1));
    const maxErr = Math.max(
      ...newVerts.map((v) => Math.hypot(v[0] - exactPtS[0], v[1] - exactPtS[1]))
    );
    t.true(
      out.features.length === 2 &&
        isCleanNonEmpty(out) &&
        newVerts.length === 2 &&
        maxErr <= 1e-12,
      `near-parallel fallback (${label}): exact BigInt crossing vertex within 1e-12 (err=${maxErr.toExponential(2)})`
    );
  }

  // Exact prompt 4-vertex sliver bowtie must never emit a 1.55%-shifted primary crossing vertex
  const sliverRing: Position[] = [a0, a1, b0, b1, a0];
  const outSliver = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [sliverRing] },
  });
  const newSliver = extractNewVerts(outSliver, sliverRing.slice(0, -1));
  t.true(
    outSliver.features.every(
      (f) => !hasExactProperCrossing(f.geometry.coordinates)
    ) &&
      newSliver.every(
        (v) => Math.hypot(v[0] - exactPtB[0], v[1] - exactPtB[1]) <= 1e-12
      ),
    "near-parallel 4-vertex sliver bowtie never emits a cancellation-shifted crossing vertex"
  );

  // Minor cleanup: 2-vertex back-and-forth spike sets hadRingDecomp so shared-wall CW notch is subtracted
  const spikeOuter: Position[] = [
    [0, 0],
    [10, 0],
    [15, 5],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const notchCw: Position[] = [
    [2, 0],
    [2, 4],
    [8, 4],
    [8, 0],
    [2, 0],
  ];
  const spikeFeat: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [spikeOuter, notchCw] },
  };
  t.equals(
    geojsonPolygonSelfIntersections(spikeFeat, (...a) => a).length,
    0,
    "2-vertex spike + shared-wall notch produces 0 raw isects() rows"
  );
  const outSpike = unkinkPolygon(spikeFeat);
  const spikeArea = outSpike.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  t.equals(
    outSpike.features.length,
    1,
    "2-vertex spike + shared-wall CW notch emits 1 notched polygon (hadRingDecomp=true)"
  );
  t.true(
    isCleanNonEmpty(outSpike) && Math.abs(spikeArea - 76) < 1e-9,
    "2-vertex spike + shared-wall CW notch preserves exact area 76"
  );

  t.end();
});

test("turf-unkink-polygon -- Post-Merge Audit Findings 77-1..77-4 regressions", (t) => {
  const isCleanAuditOut = (out: FeatureCollection<Polygon>): boolean =>
    out.features.length > 0 &&
    out.features.every(
      (f) =>
        !hasExactProperCrossing(f.geometry.coordinates) &&
        polygonPlanarArea(f.geometry) > 0 &&
        f.geometry.coordinates.every(
          (r) =>
            r.length >= 4 &&
            r[0][0] === r[r.length - 1][0] &&
            r[0][1] === r[r.length - 1][1] &&
            !hasRepeatedRingVertex(r) &&
            Math.abs(ringSignedArea(r)) > 0
        )
    );

  // Finding 77-1: Original input vertices of thin interior slots/frames must never
  // collapse under snapTol in planarArrangeFallback across WebMercator, WGS84, and Planar.
  const wmOx = 13627665.0;
  const wmOy = 4548000.0;
  const wmObliqueOuter: Position[] = [
    [wmOx, wmOy],
    [wmOx + 500, wmOy],
    [wmOx + 500, wmOy + 499.5],
    [wmOx + 500.5, wmOy + 500.2],
    [wmOx + 499.8, wmOy + 500.1],
    [wmOx + 500.4, wmOy + 499.6],
    [wmOx, wmOy + 500],
    [wmOx, wmOy],
  ];
  const wmNoSlotArea = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [wmObliqueOuter] },
  }).features.reduce((acc, f) => acc + polygonPlanarArea(f.geometry), 0);

  const wmSlotCases: { name: string; slot: Position[] }[] = [
    {
      name: "77-1 WebMercator 500m + 10um horizontal centered slot",
      slot: [
        [wmOx + 50, wmOy + 250],
        [wmOx + 50, wmOy + 250 + 1e-5],
        [wmOx + 450, wmOy + 250 + 1e-5],
        [wmOx + 450, wmOy + 250],
        [wmOx + 50, wmOy + 250],
      ],
    },
    {
      name: "77-1 WebMercator 500m + 10um vertical centered slot",
      slot: [
        [wmOx + 250, wmOy + 50],
        [wmOx + 250, wmOy + 450],
        [wmOx + 250 + 1e-5, wmOy + 450],
        [wmOx + 250 + 1e-5, wmOy + 50],
        [wmOx + 250, wmOy + 50],
      ],
    },
    {
      name: "77-1 WebMercator 500m + 10um off-center slot",
      slot: [
        [wmOx + 50, wmOy + 100],
        [wmOx + 50, wmOy + 100 + 1e-5],
        [wmOx + 450, wmOy + 100 + 1e-5],
        [wmOx + 450, wmOy + 100],
        [wmOx + 50, wmOy + 100],
      ],
    },
  ];
  for (const tc of wmSlotCases) {
    const out = unkinkPolygon({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [wmObliqueOuter, tc.slot] },
    });
    const totalArea = out.features.reduce(
      (acc, f) => acc + polygonPlanarArea(f.geometry),
      0
    );
    const slotArea = Math.abs(ringSignedArea(tc.slot));
    t.equals(out.features.length, 3, `${tc.name}: emits 3 faces`);
    t.true(
      out.features.some((f) => f.geometry.coordinates.length === 2),
      `${tc.name}: preserves interior 10um slot hole`
    );
    t.true(
      isCleanAuditOut(out) &&
        Math.abs(totalArea - (wmNoSlotArea - slotArea)) < 1e-5,
      `${tc.name}: preserves exact net area (no building deletion or dropped hole)`
    );
  }

  // 77-1 WGS84 San Francisco 1deg parcel + oblique corner bowtie + 1e-10deg slot
  const gx = -122.4194;
  const gy = 37.7749;
  const wgsOuter: Position[] = [
    [gx, gy],
    [gx + 1.0, gy],
    [gx + 1.0, gy + 0.9999],
    [gx + 1.0001, gy + 1.00004],
    [gx + 0.99996, gy + 1.00002],
    [gx + 1.00008, gy + 0.99992],
    [gx, gy + 1.0],
    [gx, gy],
  ];
  const wgsSlot: Position[] = [
    [gx + 0.1, gy + 0.5],
    [gx + 0.1, gy + 0.5 + 1e-10],
    [gx + 0.9, gy + 0.5 + 1e-10],
    [gx + 0.9, gy + 0.5],
    [gx + 0.1, gy + 0.5],
  ];
  const wgsNoSlotArea = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [wgsOuter] },
  }).features.reduce((acc, f) => acc + polygonPlanarArea(f.geometry), 0);
  const wgsOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [wgsOuter, wgsSlot] },
  });
  const wgsArea = wgsOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  t.equals(
    wgsOut.features.length,
    3,
    "77-1 WGS84 1deg parcel + 1e-10deg slot emits 3 faces"
  );
  t.true(
    wgsOut.features.some((f) => f.geometry.coordinates.length === 2),
    "77-1 WGS84 1deg parcel preserves 1e-10deg slot hole"
  );
  t.true(
    isCleanAuditOut(wgsOut) &&
      Math.abs(wgsArea - (wgsNoSlotArea - Math.abs(ringSignedArea(wgsSlot)))) <
        1e-12,
    "77-1 WGS84 1deg parcel preserves exact net area"
  );

  // 77-1 Planar 100x100 thin frame (gap=1e-12) + triple crossing
  const tfSpan = 100;
  const tfGap = 1e-12;
  const tfOuter: Position[] = [
    [0, 0],
    [tfSpan, 0],
    [tfSpan, tfSpan],
    [0, tfSpan],
    [0, 0],
  ];
  const tfHole: Position[] = [
    [tfGap, tfGap],
    [tfGap, tfSpan - tfGap],
    [tfSpan - tfGap, tfSpan - tfGap],
    [tfSpan - tfGap, tfGap],
    [tfGap, tfGap],
  ];
  const tfTriple: Position[] = [
    [150, 0],
    [210, 60],
    [150, 60],
    [210, 0],
    [180, 70],
    [180, -10],
    [150, 0],
  ];
  const tfOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [tfOuter, tfHole, tfTriple] },
  });
  t.equals(
    tfOut.features.length,
    7,
    "77-1 Planar 100x100 1e-12 thin frame + triple emits 7 faces"
  );
  t.true(
    tfOut.features.some((f) => f.geometry.coordinates.length === 2) &&
      isCleanAuditOut(tfOut),
    "77-1 Planar 100x100 1e-12 thin frame preserves holed frame cleanly"
  );

  // Finding 77-2: Single-ring pinched CW hole and 0-width slit CW hole (standalone & + bowtie)
  const f2Cases: {
    name: string;
    ring: Position[];
    expectedCount: number;
    expectedArea: number;
  }[] = [
    {
      name: "77-2 standalone single-ring pinched CW hole",
      ring: [
        [0, 0],
        [5, 0],
        [3, 4],
        [7, 4],
        [5, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      expectedCount: 1,
      expectedArea: 92,
    },
    {
      name: "77-2 standalone single-ring 0-width slit CW hole",
      ring: [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 5],
        [2, 5],
        [2, 8],
        [8, 8],
        [8, 2],
        [2, 2],
        [2, 5],
        [0, 5],
        [0, 0],
      ],
      expectedCount: 1,
      expectedArea: 64,
    },
    {
      name: "77-2 single-ring 0-width slit CW hole + simple corner bowtie",
      ring: [
        [0, 0],
        [10, 0],
        [10, 10],
        [11.5, 9],
        [11.5, 11],
        [9, 9],
        [0, 10],
        [0, 5],
        [2, 5],
        [2, 8],
        [8, 8],
        [8, 2],
        [2, 2],
        [2, 5],
        [0, 5],
        [0, 0],
      ],
      expectedCount: 3,
      expectedArea: 60 + 61 / 220,
    },
    {
      name: "77-2 single-ring pinched CW hole + simple corner bowtie",
      ring: [
        [0, 0],
        [5, 0],
        [3, 4],
        [7, 4],
        [5, 0],
        [10, 0],
        [10, 10],
        [11.5, 9],
        [11.5, 11],
        [9, 9],
        [0, 10],
        [0, 0],
      ],
      expectedCount: 3,
      expectedArea: 88 + 61 / 220,
    },
  ];
  for (const tc of f2Cases) {
    const out = unkinkPolygon({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [tc.ring] },
    });
    const totalArea = out.features.reduce(
      (acc, f) => acc + polygonPlanarArea(f.geometry),
      0
    );
    t.equals(
      out.features.length,
      tc.expectedCount,
      `${tc.name}: emits ${tc.expectedCount} feature(s)`
    );
    t.true(
      out.features.some((f) => f.geometry.coordinates.length === 2),
      `${tc.name}: carves interior hole rather than promoting CW hole`
    );
    t.true(
      isCleanAuditOut(out) && Math.abs(totalArea - tc.expectedArea) < 1e-9,
      `${tc.name}: preserves exact net area`
    );
  }

  // Finding 77-3: Standalone cross-ring shared-edge CW notch & cross-ring T-junction protruding hole
  const f3Cases: {
    name: string;
    rings: Position[][];
    expectedCount: number;
    expectedArea: number;
  }[] = [
    {
      name: "77-3 standalone shared-edge CW notch",
      rings: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [2, 0],
          [2, 4],
          [8, 4],
          [8, 0],
          [2, 0],
        ],
      ],
      expectedCount: 1,
      expectedArea: 76,
    },
    {
      name: "77-3 standalone exact shared-bottom-edge CW triangle notch",
      rings: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [0, 0],
          [5, 5],
          [10, 0],
          [0, 0],
        ],
      ],
      expectedCount: 1,
      expectedArea: 75,
    },
    {
      name: "77-3 standalone cross-ring T-junction protruding hole",
      rings: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [5, 0],
          [10, 5],
          [15, 0],
          [5, -5],
          [5, 0],
        ],
      ],
      expectedCount: 2,
      expectedArea: 125,
    },
    {
      name: "77-3 standalone shared-vertex diagonal protruding hole",
      rings: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [0, 0],
          [10, 10],
          [15, 0],
          [0, -5],
          [0, 0],
        ],
      ],
      expectedCount: 2,
      expectedArea: 112.5,
    },
  ];
  for (const tc of f3Cases) {
    const out = unkinkPolygon({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: tc.rings },
    });
    const totalArea = out.features.reduce(
      (acc, f) => acc + polygonPlanarArea(f.geometry),
      0
    );
    t.equals(
      out.features.length,
      tc.expectedCount,
      `${tc.name}: emits ${tc.expectedCount} disjoint feature(s)`
    );
    t.true(
      isCleanAuditOut(out) && Math.abs(totalArea - tc.expectedArea) < 1e-9,
      `${tc.name}: preserves exact planar area ${tc.expectedArea}`
    );
  }

  // Finding 77-4: Mixed-sign figure-8 outer ring with RFC 7946 CW holes in both lobes
  // (plus nested CCW island inside the CW-lobe hole)
  const fig8Outer: Position[] = [
    [0, 0],
    [10, 0],
    [12, 10],
    [22, 10],
    [22, 0],
    [12, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const fig8HoleLeft: Position[] = [
    [2, 2],
    [2, 8],
    [8, 8],
    [8, 2],
    [2, 2],
  ];
  const fig8HoleRight: Position[] = [
    [14, 2],
    [14, 8],
    [20, 8],
    [20, 2],
    [14, 2],
  ];
  const fig8IslandRight: Position[] = [
    [15, 3],
    [19, 3],
    [19, 7],
    [15, 7],
    [15, 3],
  ];
  const scWm = (r: Position[]): Position[] =>
    r.map((p) => [wmOx + p[0] * 0.1, wmOy + p[1] * 0.1]);

  const f4WmOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [scWm(fig8Outer), scWm(fig8HoleLeft), scWm(fig8HoleRight)],
    },
  });
  const f4WmArea = f4WmOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  t.equals(
    f4WmOut.features.length,
    2,
    "77-4 WebMercator figure-8 with CW holes in both lobes emits 2 holed polygons (no solid plug)"
  );
  t.true(
    f4WmOut.features.every((f) => f.geometry.coordinates.length === 2) &&
      isCleanAuditOut(f4WmOut) &&
      Math.abs(f4WmArea - 1.38) < 1e-6,
    "77-4 WebMercator figure-8 preserves both CW holes with exact area 1.38"
  );

  const fig8TouchLeft: Position[] = [
    [5, 0],
    [4, 2],
    [6, 2],
    [5, 0],
  ];
  const f4PlanarOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [fig8Outer, fig8TouchLeft, fig8HoleRight],
    },
  });
  const f4PlanarArea = f4PlanarOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  t.equals(
    f4PlanarOut.features.length,
    2,
    "77-4 Planar figure-8 + touching hole + CW-lobe hole emits 2 holed polygons"
  );
  t.true(
    f4PlanarOut.features.every((f) => f.geometry.coordinates.length === 2) &&
      isCleanAuditOut(f4PlanarOut) &&
      Math.abs(f4PlanarArea - 172) < 1e-9,
    "77-4 Planar figure-8 preserves exact area 172"
  );

  const f4IslandOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [fig8Outer, fig8TouchLeft, fig8HoleRight, fig8IslandRight],
    },
  });
  const f4IslandArea = f4IslandOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  t.equals(
    f4IslandOut.features.length,
    3,
    "77-4 Planar figure-8 + CW-lobe hole + nested CCW island emits 3 polygons"
  );
  t.true(
    f4IslandOut.features.filter((f) => f.geometry.coordinates.length === 2)
      .length === 2 &&
      isCleanAuditOut(f4IslandOut) &&
      Math.abs(f4IslandArea - 188) < 1e-9,
    "77-4 Planar figure-8 preserves CW-lobe hole AND nested CCW island (exact area 188)"
  );

  t.end();
});

test("turf-unkink-polygon -- Audit Defects 1-5 regressions (ULP snapTol, deterministic holed figure-8, per-level outerSign, exact orient2dSign, cyclic GC)", (t) => {
  const isZeroKinkClean = (out: FeatureCollection<Polygon>): boolean =>
    out.features.length > 0 &&
    out.features.every(
      (f) =>
        !hasExactProperCrossing(f.geometry.coordinates) &&
        polygonPlanarArea(f.geometry) > 0 &&
        kinks(f).features.length === 0 &&
        f.geometry.coordinates.every(
          (r) =>
            r.length >= 4 &&
            r[0][0] === r[r.length - 1][0] &&
            r[0][1] === r[r.length - 1][1] &&
            !hasRepeatedRingVertex(r) &&
            Math.abs(ringSignedArea(r)) > 0
        )
    );

  // Defect 1: Tight ULP snapTol + mutual-concurrency guard preserves thin crossing slots
  // across WebMercator (1e-6 & 2-ULP 4e-9), single-ring WebMercator, WGS84 (1e-11), and Planar (5e-11)
  const wmOx = 13627665;
  const wmOy = 4548000;
  const wmOuter: Position[] = [
    [wmOx, wmOy],
    [wmOx + 500, wmOy],
    [wmOx + 500, wmOy + 500],
    [wmOx, wmOy + 500],
    [wmOx, wmOy],
  ];
  for (const [label, w] of [
    ["WebMercator 1e-6 crossing holes", 1e-6],
    ["WebMercator 4e-9 (2-ULP) crossing holes", 4e-9],
  ] as const) {
    const holeV: Position[] = [
      [wmOx + 250, wmOy + 100],
      [wmOx + 250, wmOy + 400],
      [wmOx + 250 + w, wmOy + 400],
      [wmOx + 250 + w, wmOy + 100],
      [wmOx + 250, wmOy + 100],
    ];
    const holeH: Position[] = [
      [wmOx + 100, wmOy + 200],
      [wmOx + 100, wmOy + 200 + w],
      [wmOx + 400, wmOy + 200 + w],
      [wmOx + 400, wmOy + 200],
      [wmOx + 100, wmOy + 200],
    ];
    const out = unkinkPolygon({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [wmOuter, holeV, holeH] },
    });
    const holedPoly = out.features.find(
      (f) => f.geometry.coordinates.length === 2
    );
    const actualHoleArea = holedPoly
      ? Math.abs(ringSignedArea(holedPoly.geometry.coordinates[1]))
      : 0;
    const dxQ = holeV[2][0] - holeV[0][0];
    const dyQ = holeH[1][1] - holeH[0][1];
    const expectedHoleArea =
      Math.abs(ringSignedArea(holeV)) +
      Math.abs(ringSignedArea(holeH)) -
      dxQ * dyQ;
    t.true(
      isZeroKinkClean(out) && holedPoly !== undefined,
      `Defect 1 (${label}): 0 kinks, 0 exact crossings, preserves merged cross hole`
    );
    t.true(
      Math.abs(actualHoleArea - expectedHoleArea) <= expectedHoleArea * 1e-6,
      `Defect 1 (${label}): preserves exact quantized crossing hole area without collapse`
    );
  }

  const wmSingleRibbon: Position[] = [
    [wmOx + 100, wmOy + 200],
    [wmOx + 400, wmOy + 200],
    [wmOx + 400, wmOy + 200 + 1e-6],
    [wmOx + 100, wmOy + 200 + 1e-6],
    [wmOx + 100, wmOy + 210],
    [wmOx + 250, wmOy + 400],
    [wmOx + 250, wmOy + 100],
    [wmOx + 250 + 1e-6, wmOy + 100],
    [wmOx + 250 + 1e-6, wmOy + 400],
    [wmOx + 100, wmOy + 200],
  ];
  const wmRibbonOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [wmSingleRibbon] },
  });
  t.true(
    isZeroKinkClean(wmRibbonOut),
    "Defect 1 (WebMercator single-ring 1e-6 crossing ribbon): 0 kinks and 0 exact crossings"
  );

  const gx = -122.4194;
  const gy = 37.7749;
  const wgsCrossOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [gx, gy],
          [gx + 1, gy],
          [gx + 1, gy + 1],
          [gx, gy + 1],
          [gx, gy],
        ],
        [
          [gx + 0.5, gy + 0.2],
          [gx + 0.5, gy + 0.8],
          [gx + 0.5 + 1e-11, gy + 0.8],
          [gx + 0.5 + 1e-11, gy + 0.2],
          [gx + 0.5, gy + 0.2],
        ],
        [
          [gx + 0.2, gy + 0.4],
          [gx + 0.2, gy + 0.4 + 1e-11],
          [gx + 0.8, gy + 0.4 + 1e-11],
          [gx + 0.8, gy + 0.4],
          [gx + 0.2, gy + 0.4],
        ],
      ],
    },
  });
  t.true(
    isZeroKinkClean(wgsCrossOut) &&
      wgsCrossOut.features.some((f) => f.geometry.coordinates.length === 2),
    "Defect 1 (WGS84 1e-11deg crossing holes): 0 kinks and preserves cross hole"
  );

  const plCrossOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1000, 0],
          [1000, 1000],
          [0, 1000],
          [0, 0],
        ],
        [
          [500, 200],
          [500, 800],
          [500 + 5e-11, 800],
          [500 + 5e-11, 200],
          [500, 200],
        ],
        [
          [200, 400],
          [200, 400 + 5e-11],
          [800, 400 + 5e-11],
          [800, 400],
          [200, 400],
        ],
      ],
    },
  });
  t.true(
    isZeroKinkClean(plCrossOut) &&
      plCrossOut.features.some((f) => f.geometry.coordinates.length === 2),
    "Defect 1 (Planar [0..1000] 5e-11 crossing holes): 0 kinks and preserves cross hole"
  );

  // Defect 2: Deterministic DCEL routing for holed figure-8 across Planar & WGS84 scales
  const d2BaseOuter: Position[] = [
    [0, 0],
    [1, 0],
    [1.2, 1],
    [2.2, 1],
    [2.2, 0],
    [1.2, 0],
    [1, 1],
    [0, 1],
    [0, 0],
  ];
  const d2BaseH1: Position[] = [
    [0.2, 0.2],
    [0.2, 0.8],
    [0.8, 0.8],
    [0.8, 0.2],
    [0.2, 0.2],
  ];
  const d2BaseH2: Position[] = [
    [1.4, 0.2],
    [1.4, 0.8],
    [2.0, 0.8],
    [2.0, 0.2],
    [1.4, 0.2],
  ];
  for (const [label, ox, oy, sc] of [
    ["WGS84 scale=0.01", -120, 30, 0.01],
    ["WGS84 scale=0.1", -120, 30, 0.1],
    ["WGS84 scale=1.0", -120, 30, 1.0],
    ["Planar [0,0]", 0, 0, 1.0],
  ] as const) {
    const tr = (r: Position[]): Position[] =>
      r.map((p) => [ox + p[0] * sc, oy + p[1] * sc]);
    const out = unkinkPolygon({
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [tr(d2BaseOuter), tr(d2BaseH1), tr(d2BaseH2)],
      },
    });
    const totalArea = out.features.reduce(
      (acc, f) => acc + polygonPlanarArea(f.geometry),
      0
    );
    const expectedArea = (2.1 - 0.72) * sc * sc;
    t.deepEquals(
      out.features.map((f) => f.geometry.coordinates.length),
      [2, 2],
      `Defect 2 (${label}): emits 2 holed polygons [2, 2] without dropping CW holes`
    );
    t.true(
      isZeroKinkClean(out) &&
        Math.abs(totalArea - expectedArea) < expectedArea * 1e-9,
      `Defect 2 (${label}): 0 kinks and exact net area`
    );
  }

  // Defect 3: outerSign normalization is independent of sibling hole defects or waist overhang
  const d3Fig8: Position[] = [
    [0, 0],
    [10, 0],
    [12, 10],
    [22, 10],
    [22, 0],
    [12, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const d3MixedH1: Position[] = [
    [5, 0],
    [8, 2],
    [2, 8],
    [8, 8],
    [5, 0],
  ];
  const d3ValidH2: Position[] = [
    [14, 2],
    [14, 8],
    [20, 8],
    [20, 2],
    [14, 2],
  ];
  const d3IslandH2: Position[] = [
    [15.5, 3.5],
    [18.5, 3.5],
    [18.5, 6.5],
    [15.5, 6.5],
    [15.5, 3.5],
  ];
  const d3aOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [d3Fig8, d3MixedH1, d3ValidH2],
    },
  });
  const d3aArea = d3aOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  t.equals(
    d3aOut.features.length,
    3,
    "Defect 3A: self-intersecting sibling in L1 does not emit solid area-36 plug in L2"
  );
  t.true(
    d3aOut.features.some(
      (f) =>
        f.geometry.coordinates.length === 2 &&
        Math.abs(polygonPlanarArea(f.geometry) - 69) < 1e-9
    ) &&
      d3aOut.features.every(
        (f) => !hasExactProperCrossing(f.geometry.coordinates)
      ) &&
      Math.abs(d3aArea - (210 - 144 / 11 - 36)) < 1e-9,
    "Defect 3A: L2 preserves valid CW hole (area 69) with exact total area"
  );

  const d3aIslOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [d3Fig8, d3MixedH1, d3ValidH2, d3IslandH2],
    },
  });
  const d3aIslArea = d3aIslOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  t.equals(
    d3aIslOut.features.length,
    4,
    "Defect 3A+island: preserves valid CW hole AND nested CCW island in L2"
  );
  t.true(
    Math.abs(d3aIslArea - (210 - 144 / 11 - 36 + 9)) < 1e-9,
    "Defect 3A+island: exact total area with nested island restored"
  );

  const d3WaistHole: Position[] = [
    [9, 2],
    [9, 8],
    [13, 8],
    [13, 2],
    [9, 2],
  ];
  for (const [label, shift] of [
    ["Planar", (p: Position): Position => p],
    ["WebMercator", (p: Position): Position => [wmOx + p[0], wmOy + p[1]]],
  ] as const) {
    const out = unkinkPolygon({
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [d3Fig8.map(shift), d3WaistHole.map(shift)],
      },
    });
    const areas = out.features
      .map((f) => polygonPlanarArea(f.geometry))
      .sort((a, b) => a - b);
    t.equals(
      out.features.length,
      4,
      `Defect 3B (${label} waist-straddling CW hole): emits 4 symmetric faces (no CW-lobe plug)`
    );
    t.true(
      isZeroKinkClean(out) &&
        Math.abs(areas[0] - 1.8) < 1e-6 &&
        Math.abs(areas[1] - 1.8) < 1e-6 &&
        Math.abs(areas[2] - 94.8) < 1e-6 &&
        Math.abs(areas[3] - 94.8) < 1e-6,
      `Defect 3B (${label} waist-straddling CW hole): symmetric lobe carving [1.8, 1.8, 94.8, 94.8]`
    );
  }

  // Defect 4: Exact orient2dSign in crossLeft and isConvex prevents Shewchuk 2^-27 sign inversion
  const e27 = 2 ** -27;
  const d4Ring: Position[] = [
    [0, 0],
    [1 + e27, 1],
    [3, 0],
    [3, 3],
    [2, 1],
    [4, 1],
    [2 + 3 * e27, 2 + e27],
    [0, 0],
  ];
  const sp4 = simplepolygon({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [d4Ring] },
  });
  t.deepEquals(
    sp4.features.map((f) => [
      f.properties?.parent,
      f.properties?.winding,
      f.properties?.netWinding,
    ]),
    [
      [-1, 1, 1],
      [0, 1, 2],
    ],
    "Defect 4 (CCW Shewchuk 2^-27): exact orient2dSign preserves winding +1 and netWinding [1, 2]"
  );
  const sp4Rev = simplepolygon({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [d4Ring.slice().reverse()] },
  });
  t.equals(
    sp4Rev.features[0].properties?.winding,
    -1,
    "Defect 4 (CW Shewchuk 2^-27): exact orient2dSign preserves winding -1"
  );

  // Defect 5: Iterative GeometryCollection validation/visitation with cycle detection
  const directCycle: { type: "GeometryCollection"; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [],
  };
  directCycle.geometries.push(directCycle);
  t.throws(
    () => unkinkPolygon(directCycle as unknown as Polygon),
    /Circular reference detected in GeometryCollection/,
    "Defect 5: direct cyclic GeometryCollection throws clean Error (no stack overflow)"
  );

  const cycleA: { type: "GeometryCollection"; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [],
  };
  const cycleB: { type: "GeometryCollection"; geometries: unknown[] } = {
    type: "GeometryCollection",
    geometries: [cycleA],
  };
  cycleA.geometries.push(cycleB);
  t.throws(
    () =>
      unkinkPolygon({
        type: "Feature",
        properties: {},
        geometry: cycleA,
      } as unknown as Feature<Polygon>),
    /Circular reference detected in GeometryCollection/,
    "Defect 5: indirect 2-cycle GeometryCollection inside Feature throws clean Error"
  );

  let deepGc: Record<string, unknown> = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [2, 0],
        [0, 2],
        [2, 2],
        [0, 0],
      ],
    ],
  };
  for (let i = 0; i < 5000; i++) {
    deepGc = { type: "GeometryCollection", geometries: [deepGc] };
  }
  t.equals(
    unkinkPolygon(deepGc as unknown as Polygon).features.length,
    2,
    "Defect 5: 5000-deep nested GeometryCollection succeeds iteratively"
  );

  const sharedGc = {
    type: "GeometryCollection",
    geometries: [
      {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [2, 0],
            [0, 2],
            [2, 2],
            [0, 0],
          ],
        ],
      },
    ],
  };
  const dagGc = {
    type: "GeometryCollection",
    geometries: [sharedGc, sharedGc],
  };
  t.equals(
    unkinkPolygon(dagGc as unknown as Polygon).features.length,
    4,
    "Defect 5: non-cyclic diamond DAG GeometryCollection visits both branches cleanly"
  );

  t.end();
});

test("turf-unkink-polygon -- Finding 105-1 regression (figure-8 mixed-wound and uniform-wound top-level holes)", (t) => {
  const isZeroKinkClean = (out: FeatureCollection<Polygon>): boolean =>
    out.features.length > 0 &&
    out.features.every(
      (f) =>
        !hasExactProperCrossing(f.geometry.coordinates) &&
        polygonPlanarArea(f.geometry) > 0 &&
        kinks(f).features.length === 0 &&
        f.geometry.coordinates.every(
          (r) =>
            r.length >= 4 &&
            r[0][0] === r[r.length - 1][0] &&
            r[0][1] === r[r.length - 1][1] &&
            !hasRepeatedRingVertex(r) &&
            Math.abs(ringSignedArea(r)) > 0
        )
    );

  const fig8Outer: Position[] = [
    [0, 0],
    [10, 0],
    [12, 10],
    [22, 10],
    [22, 0],
    [12, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const cwHoleLeft: Position[] = [
    [2, 2],
    [2, 8],
    [8, 8],
    [8, 2],
    [2, 2],
  ];
  const ccwHoleLeft: Position[] = [
    [2, 2],
    [8, 2],
    [8, 8],
    [2, 8],
    [2, 2],
  ];
  const cwHoleRight: Position[] = [
    [14, 2],
    [14, 8],
    [20, 8],
    [20, 2],
    [14, 2],
  ];
  const ccwHoleRight: Position[] = [
    [14, 2],
    [20, 2],
    [20, 8],
    [14, 8],
    [14, 2],
  ];
  const cwIslandRight: Position[] = [
    [15.5, 3.5],
    [15.5, 6.5],
    [18.5, 6.5],
    [18.5, 3.5],
    [15.5, 3.5],
  ];

  const mixedCases: {
    label: string;
    rings: Position[][];
    scale: number;
  }[] = [
    {
      label: "Planar [cwLeft, ccwRight]",
      rings: [fig8Outer, cwHoleLeft, ccwHoleRight],
      scale: 1,
    },
    {
      label: "Planar [ccwRight, cwLeft] (swapped hole order)",
      rings: [fig8Outer, ccwHoleRight, cwHoleLeft],
      scale: 1,
    },
    {
      label: "Planar reversed outer [ccwLeft, cwRight]",
      rings: [fig8Outer.slice().reverse(), ccwHoleLeft, cwHoleRight],
      scale: 1,
    },
    {
      label: "WebMercator [cwLeft, ccwRight]",
      rings: [fig8Outer, cwHoleLeft, ccwHoleRight].map((r) =>
        r.map((p) => [13627665 + p[0] * 0.1, 4548000 + p[1] * 0.1])
      ),
      scale: 0.1,
    },
    {
      label: "WGS84 [cwLeft, ccwRight]",
      rings: [fig8Outer, cwHoleLeft, ccwHoleRight].map((r) =>
        r.map((p) => [-122.4194 + p[0] * 1e-4, 37.7749 + p[1] * 1e-4])
      ),
      scale: 1e-4,
    },
  ];

  for (const tc of mixedCases) {
    const out = unkinkPolygon({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: tc.rings },
    });
    const s2 = tc.scale * tc.scale;
    const expectedLobe = 69 * s2;
    const expectedTotal = 138 * s2;
    const areas = out.features
      .map((f) => polygonPlanarArea(f.geometry))
      .sort((a, b) => a - b);
    const totalArea = areas.reduce((acc, a) => acc + a, 0);
    t.deepEquals(
      out.features.map((f) => f.geometry.coordinates.length),
      [2, 2],
      `Finding 105-1 (${tc.label}): emits 2 holed polygons [2, 2] without turning CCW hole into solid plug`
    );
    t.true(
      isZeroKinkClean(out) &&
        areas.length === 2 &&
        Math.abs(areas[0] - expectedLobe) < expectedLobe * 1e-6 &&
        Math.abs(areas[1] - expectedLobe) < expectedLobe * 1e-6 &&
        Math.abs(totalArea - expectedTotal) < expectedTotal * 1e-6,
      `Finding 105-1 (${tc.label}): carves both lobes cleanly with exact areas [69, 69] and total 138`
    );
  }

  // Uniform CW holes in both lobes still set outerSign = 1 and carve both lobes
  const bothCwOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [fig8Outer, cwHoleLeft, cwHoleRight],
    },
  });
  const bothCwAreas = bothCwOut.features
    .map((f) => polygonPlanarArea(f.geometry))
    .sort((a, b) => a - b);
  t.deepEquals(
    bothCwOut.features.map((f) => f.geometry.coordinates.length),
    [2, 2],
    "Finding 105-1 (uniform CW holes in both lobes): emits 2 holed polygons [2, 2]"
  );
  t.true(
    isZeroKinkClean(bothCwOut) &&
      Math.abs(bothCwAreas[0] - 69) < 1e-9 &&
      Math.abs(bothCwAreas[1] - 69) < 1e-9,
    "Finding 105-1 (uniform CW holes in both lobes): carves both holes with exact areas [69, 69]"
  );

  // Uniform CCW holes in both lobes still set outerSign = -1 and carve both lobes
  const bothCcwOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [fig8Outer, ccwHoleLeft, ccwHoleRight],
    },
  });
  const bothCcwAreas = bothCcwOut.features
    .map((f) => polygonPlanarArea(f.geometry))
    .sort((a, b) => a - b);
  t.deepEquals(
    bothCcwOut.features.map((f) => f.geometry.coordinates.length),
    [2, 2],
    "Finding 105-1 (uniform CCW holes in both lobes): emits 2 holed polygons [2, 2]"
  );
  t.true(
    isZeroKinkClean(bothCcwOut) &&
      Math.abs(bothCcwAreas[0] - 69) < 1e-9 &&
      Math.abs(bothCcwAreas[1] - 69) < 1e-9,
    "Finding 105-1 (uniform CCW holes in both lobes): carves both holes with exact areas [69, 69]"
  );

  // Uniform CCW top-level holes + nested CW island inside right-lobe hole
  const ccwWithCwIslandOut = unkinkPolygon({
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [fig8Outer, ccwHoleLeft, ccwHoleRight, cwIslandRight],
    },
  });
  const ccwWithCwIslandArea = ccwWithCwIslandOut.features.reduce(
    (acc, f) => acc + polygonPlanarArea(f.geometry),
    0
  );
  t.equals(
    ccwWithCwIslandOut.features.length,
    3,
    "Finding 105-1 (uniform CCW holes + nested CW island): emits 3 polygons"
  );
  t.true(
    ccwWithCwIslandOut.features.filter(
      (f) => f.geometry.coordinates.length === 2
    ).length === 2 &&
      isZeroKinkClean(ccwWithCwIslandOut) &&
      Math.abs(ccwWithCwIslandArea - 147) < 1e-9,
    "Finding 105-1 (uniform CCW holes + nested CW island): preserves both CCW holes AND nested CW island (area 147)"
  );

  t.end();
});
