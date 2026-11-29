import { glob } from "glob";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { booleanValid as isValid } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("turf-boolean-valid", (t) => {
  // True Fixtures
  glob
    .sync(path.join(__dirname, "test", "true", "**", "*.geojson"), {
      windowsPathsNoEscape: true,
    })
    .forEach((filepath) => {
      const name = path.parse(filepath).name;

      if (name === "multipolygon-touch") return t.skip("multipolygon-touch");

      const geojson = loadJsonFileSync(filepath);
      const feature1 = geojson.features[0];
      const result = isValid(feature1);

      // if (process.env.SHAPELY) shapely.contains(feature1).then(result => t.true(result, '[true] shapely - ' + name));
      t.true(result, "[true] " + name);
    });
  // False Fixtures
  glob
    .sync(path.join(__dirname, "test", "false", "**", "*.geojson"), {
      windowsPathsNoEscape: true,
    })
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync(filepath);
      const feature1 = geojson.features[0];
      const result = isValid(feature1);

      // if (process.env.SHAPELY) shapely.contains(feature1, feature2).then(result => t.false(result, '[false] shapely - ' + name));
      t.false(result, "[false] " + name);
    });
  t.end();
});

test("turf-boolean-valid -- obvious fails", (t) => {
  t.false(isValid({ foo: "bar" }));
  t.end();
});

const asInput = (value: unknown): Parameters<typeof isValid>[0] =>
  value as Parameters<typeof isValid>[0];

test("turf-boolean-valid -- polygon & hole topology", (t) => {
  const outer = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];

  // Bowtie self-intersection (edge-edge crossing)
  t.false(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [4, 4],
          [4, 0],
          [0, 4],
          [0, 0],
        ],
      ],
    }),
    "bowtie edge-edge crossing"
  );

  // Collinear zero-area ring
  t.false(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [2, 0],
          [0, 0],
        ],
      ],
    }),
    "collinear zero-area ring"
  );

  // Valid ring with consecutive duplicate vertex and collinear vertex
  t.true(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [2, 0],
          [4, 0],
          [4, 0],
          [4, 4],
          [0, 4],
          [0, 0],
        ],
      ],
    }),
    "valid ring with duplicate and collinear vertices"
  );

  // 3D polygon with 2D-matching closure and distinct Z
  t.true(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0, 1],
          [4, 0, 2],
          [4, 4, 3],
          [0, 4, 4],
          [0, 0, 5],
        ],
      ],
    }),
    "3D polygon closing 2D match"
  );

  // Hole outside shell
  t.false(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [4, 0],
          [4, 4],
          [0, 4],
          [0, 0],
        ],
        [
          [6, 6],
          [6, 8],
          [8, 8],
          [8, 6],
          [6, 6],
        ],
      ],
    }),
    "hole outside shell"
  );

  // Hole enclosing shell
  t.false(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [2, 2],
          [4, 2],
          [4, 4],
          [2, 4],
          [2, 2],
        ],
        [
          [0, 0],
          [0, 6],
          [6, 6],
          [6, 0],
          [0, 0],
        ],
      ],
    }),
    "hole encloses shell"
  );

  // Overlapping holes
  t.false(
    isValid({
      type: "Polygon",
      coordinates: [
        outer,
        [
          [2, 2],
          [2, 6],
          [6, 6],
          [6, 2],
          [2, 2],
        ],
        [
          [4, 4],
          [4, 8],
          [8, 8],
          [8, 4],
          [4, 4],
        ],
      ],
    }),
    "overlapping holes"
  );

  // Nested holes
  t.false(
    isValid({
      type: "Polygon",
      coordinates: [
        outer,
        [
          [1, 1],
          [1, 9],
          [9, 9],
          [9, 1],
          [1, 1],
        ],
        [
          [3, 3],
          [3, 7],
          [7, 7],
          [7, 3],
          [3, 3],
        ],
      ],
    }),
    "nested holes"
  );

  // 3-hole star sharing a single point (interior stays connected)
  t.true(
    isValid({
      type: "Polygon",
      coordinates: [
        outer,
        [
          [5, 5],
          [4, 6],
          [6, 6],
          [5, 5],
        ],
        [
          [5, 5],
          [4, 4],
          [3, 5],
          [5, 5],
        ],
        [
          [5, 5],
          [7, 5],
          [6, 4],
          [5, 5],
        ],
      ],
    }),
    "3-hole star sharing single point is valid"
  );

  // 3-hole cycle disconnecting interior
  t.false(
    isValid({
      type: "Polygon",
      coordinates: [
        outer,
        [
          [2, 2],
          [5, 2],
          [3.5, 4],
          [2, 2],
        ],
        [
          [5, 2],
          [8, 2],
          [6.5, 4],
          [5, 2],
        ],
        [
          [3.5, 4],
          [6.5, 4],
          [5, 7],
          [3.5, 4],
        ],
      ],
    }),
    "3-hole cycle disconnects interior"
  );

  // 2-hole chain bridging opposite walls of outer ring
  t.false(
    isValid({
      type: "Polygon",
      coordinates: [
        outer,
        [
          [5, 0],
          [3, 5],
          [7, 5],
          [5, 0],
        ],
        [
          [5, 5],
          [3, 10],
          [7, 10],
          [5, 5],
        ],
      ],
    }),
    "2-hole chain disconnects interior"
  );

  t.end();
});

test("turf-boolean-valid -- multipolygon topology", (t) => {
  // Single-point vertex-on-vertex touch
  t.true(
    isValid({
      type: "MultiPolygon",
      coordinates: [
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
            [2, 2],
            [4, 2],
            [4, 4],
            [2, 4],
            [2, 2],
          ],
        ],
      ],
    }),
    "multipolygon single-point vertex touch"
  );

  // Single-point vertex-on-edge touch
  t.true(
    isValid({
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [0, 0],
            [4, 0],
            [4, 4],
            [0, 4],
            [0, 0],
          ],
        ],
        [
          [
            [2, 4],
            [3, 6],
            [1, 6],
            [2, 4],
          ],
        ],
      ],
    }),
    "multipolygon vertex-on-edge single-point touch"
  );

  // Island inside hole touching hole at 2 points (valid MultiPolygon)
  t.true(
    isValid({
      type: "MultiPolygon",
      coordinates: [
        [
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
        ],
        [
          [
            [5, 2],
            [6, 5],
            [5, 8],
            [4, 5],
            [5, 2],
          ],
        ],
      ],
    }),
    "island inside hole touching at 2 points"
  );

  // Shared 1D edge between MultiPolygon members
  t.false(
    isValid({
      type: "MultiPolygon",
      coordinates: [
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
            [2, 0],
            [4, 0],
            [4, 2],
            [2, 2],
            [2, 0],
          ],
        ],
      ],
    }),
    "multipolygon shared 1D edge"
  );

  // Nested MultiPolygon member without boundary crossing
  t.false(
    isValid({
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [0, 0],
            [6, 0],
            [6, 6],
            [0, 6],
            [0, 0],
          ],
        ],
        [
          [
            [1, 1],
            [4, 1],
            [4, 4],
            [1, 4],
            [1, 1],
          ],
        ],
      ],
    }),
    "multipolygon nested member"
  );

  // Inscribed diamond inside square
  t.false(
    isValid({
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [0, 0],
            [4, 0],
            [4, 4],
            [0, 4],
            [0, 0],
          ],
        ],
        [
          [
            [2, 0],
            [4, 2],
            [2, 4],
            [0, 2],
            [2, 0],
          ],
        ],
      ],
    }),
    "multipolygon inscribed diamond"
  );

  t.end();
});

test("turf-boolean-valid -- exact arithmetic & extreme scales", (t) => {
  const E = Number.EPSILON;

  // V-P0-1: 0.5-ULP nested MultiPolygon (A subset B)
  t.false(
    isValid({
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [1, 1],
            [1 + E, 2],
            [1 + 2 * E, 1 + E],
            [1, 1],
          ],
        ],
        [
          [
            [1, 1],
            [1, 1.5],
            [1 + E, 2],
            [1 + 2 * E, 1.5],
            [1 + 2 * E, 1 + E],
            [1 + E, 1],
            [1, 1],
          ],
        ],
      ],
    }),
    "V-P0-1: 0.5-ULP nested MultiPolygon"
  );

  // V-P0-2a: 1e-165 triangle (underflow)
  t.true(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1e-165, 0],
          [0, 1e-165],
          [0, 0],
        ],
      ],
    }),
    "V-P0-2a: 1e-165 triangle"
  );

  // V-P0-2b: 1e-155 1-ULP thin triangle
  t.true(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1e-155, 1e-155],
          [2e-155, 2e-155 * (1 + E)],
          [0, 0],
        ],
      ],
    }),
    "V-P0-2b: 1e-155 1-ULP thin triangle"
  );

  // V-P0-2c: 1e160 triangle (overflow)
  t.true(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [1e160, 1e160],
          [2e160, 1.5e160],
          [3e160, 2.5e160],
          [1e160, 1e160],
        ],
      ],
    }),
    "V-P0-2c: 1e160 triangle"
  );

  // V-P0-2d: 1e305 triangle (extreme overflow)
  t.true(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [1e305, 1e305],
          [2e305, 2e305],
          [2e305, 2e305 + 1e290],
          [1e305, 1e305],
        ],
      ],
    }),
    "V-P0-2d: 1e305 triangle"
  );

  // V-P1-1a: 1e-165 180-deg fold-back spike (pure small scale)
  t.false(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [2e-165, 0],
          [1e-165, 0],
          [1e-165, 1e-165],
          [0, 0],
        ],
      ],
    }),
    "V-P1-1a: 1e-165 fold-back spike"
  );

  // V-P1-1b: mixed-scale 1e-165 180-deg fold-back spike
  t.false(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [2e-165, 0],
          [1e-165, 0],
          [0, 1],
          [0, 0],
        ],
      ],
    }),
    "V-P1-1b: mixed-scale 1e-165 fold-back spike"
  );

  // Extreme scale invalid bowtie & collinear ring
  t.false(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1e305, 1e305],
          [1e305, 0],
          [0, 1e305],
          [0, 0],
        ],
      ],
    }),
    "1e305 bowtie"
  );
  t.false(
    isValid({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1e-165, 1e-165],
          [2e-165, 2e-165],
          [0, 0],
        ],
      ],
    }),
    "1e-165 collinear ring"
  );

  t.end();
});

test("turf-boolean-valid -- linestring & empty collections", (t) => {
  // Collapsed single-point LineString / MultiLineString / GeometryCollection
  t.false(
    isValid({
      type: "LineString",
      coordinates: [
        [1, 1],
        [1, 1],
      ],
    }),
    "collapsed 2-point LineString"
  );
  t.false(
    isValid({
      type: "LineString",
      coordinates: [
        [1, 1],
        [1, 1],
        [1, 1],
      ],
    }),
    "collapsed 3-point LineString"
  );
  t.false(
    isValid({
      type: "LineString",
      coordinates: [
        [1, 1, 0],
        [1, 1, 5],
      ],
    }),
    "3D LineString collapsed in 2D planar XY"
  );
  t.false(
    isValid({
      type: "LineString",
      coordinates: [
        [-0, 0],
        [0, -0],
      ],
    }),
    "signed-zero collapsed LineString"
  );
  t.false(
    isValid({
      type: "MultiLineString",
      coordinates: [
        [
          [1, 1],
          [1, 1],
        ],
      ],
    }),
    "collapsed MultiLineString"
  );
  t.false(
    isValid({
      type: "GeometryCollection",
      geometries: [
        { type: "Point", coordinates: [0, 1] },
        {
          type: "LineString",
          coordinates: [
            [1, 0],
            [1, 0],
          ],
        },
      ],
    }),
    "GeometryCollection with collapsed LineString"
  );

  // Valid backtracking and repeated-vertex LineStrings
  t.true(
    isValid({
      type: "LineString",
      coordinates: [
        [0, 0],
        [1, 1],
        [0, 0],
      ],
    }),
    "backtracking LineString is valid"
  );
  t.true(
    isValid({
      type: "LineString",
      coordinates: [
        [1, 1],
        [1, 1],
        [2, 2],
      ],
    }),
    "LineString with duplicate then distinct point is valid"
  );

  // Empty Multi* collections (true) vs empty GeometryCollection (false per fixture)
  t.true(
    isValid({ type: "MultiLineString", coordinates: [] }),
    "empty MultiLineString is valid"
  );
  t.true(
    isValid({ type: "MultiPoint", coordinates: [] }),
    "empty MultiPoint is valid"
  );
  t.true(
    isValid({ type: "MultiPolygon", coordinates: [] }),
    "empty MultiPolygon is valid"
  );
  t.false(
    isValid({ type: "GeometryCollection", geometries: [] }),
    "empty GeometryCollection is invalid"
  );

  t.end();
});

test("turf-boolean-valid -- coordinates, sparse arrays & malformed inputs", (t) => {
  // Valid 3D & 4D positions
  t.true(isValid({ type: "Point", coordinates: [0, 0, 42.5] }), "valid 3D z");
  t.true(
    isValid({ type: "Point", coordinates: [0, 0, 10, 20] }),
    "valid 4D finite position"
  );

  // Invalid higher-dimensional coordinate values
  t.false(isValid({ type: "Point", coordinates: [0, 0, NaN] }), "3D NaN");
  t.false(
    isValid({ type: "Point", coordinates: [0, 0, Infinity] }),
    "3D Infinity"
  );
  t.false(
    isValid(asInput({ type: "Point", coordinates: [0, 0, undefined] })),
    "3D explicit undefined"
  );
  t.false(isValid({ type: "Point", coordinates: [0, 0, 0, NaN] }), "4D NaN");
  t.false(
    isValid({ type: "Point", coordinates: [0, 0, 0, Infinity] }),
    "4D Infinity"
  );
  t.false(
    isValid(asInput({ type: "Point", coordinates: [0, 0, 0, "str"] })),
    "4D string"
  );

  // Sparse position and sparse geometry arrays
  const sparsePos: unknown[] = [0, 0];
  sparsePos.length = 3;
  t.false(
    isValid(asInput({ type: "Point", coordinates: sparsePos })),
    "sparse position"
  );
  t.false(
    isValid(asInput({ type: "MultiPoint", coordinates: new Array(2) })),
    "sparse MultiPoint"
  );
  t.false(
    isValid(asInput({ type: "LineString", coordinates: new Array(2) })),
    "sparse LineString"
  );
  const sparseLineTail: unknown[] = [
    [0, 0],
    [1, 1],
  ];
  sparseLineTail.length = 3;
  t.false(
    isValid(asInput({ type: "LineString", coordinates: sparseLineTail })),
    "sparse LineString trailing hole"
  );
  t.false(
    isValid(asInput({ type: "MultiLineString", coordinates: new Array(2) })),
    "sparse MultiLineString outer"
  );
  t.false(
    isValid(asInput({ type: "MultiLineString", coordinates: [new Array(2)] })),
    "sparse MultiLineString inner"
  );
  t.false(
    isValid(asInput({ type: "GeometryCollection", geometries: new Array(1) })),
    "sparse GeometryCollection"
  );

  // Null / undefined / Feature(null) inputs never throw
  t.false(isValid(asInput(null)), "null input");
  t.false(isValid(asInput(undefined)), "undefined input");
  t.false(
    isValid({ type: "Feature", properties: {}, geometry: null }),
    "Feature with null geometry"
  );

  t.end();
});
