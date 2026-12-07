import { glob } from "glob";
import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { point, lineString, polygon, multiLineString } from "@turf/helpers";
import booleanPointOnLine, {
  booleanPointOnLine as pointOnLine,
} from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("turf-boolean-point-on-line", (t) => {
  // True Fixtures
  glob
    .sync(
      path
        .join(__dirname, "test", "true", "**", "*.geojson")
        .replace(/\\/g, "/")
    )
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync(filepath);
      const options = geojson.properties;
      const feature1 = geojson.features[0];
      const feature2 = geojson.features[1];
      const result = pointOnLine(feature1, feature2, options);

      t.true(result, "[true] " + name);
    });
  // False Fixtures
  glob
    .sync(
      path
        .join(__dirname, "test", "false", "**", "*.geojson")
        .replace(/\\/g, "/")
    )
    .forEach((filepath) => {
      const name = path.parse(filepath).name;
      const geojson = loadJsonFileSync(filepath);
      const options = geojson.properties;
      const feature1 = geojson.features[0];
      const feature2 = geojson.features[1];
      const result = pointOnLine(feature1, feature2, options);

      t.false(result, "[false] " + name);
    });
  t.end();
});

test("turf-boolean-point-on-line - issue 2750", (t) => {
  // Issue 2750 was that in the first test below where point is on a different
  // longitude to a zero length line booleanPointOnLine gave the correct result,
  // while the second test where a point on the SAME longitude, but nowhere
  // near, that zero length line incorrectly returned true.
  t.false(
    booleanPointOnLine(
      point([2, 13]),
      lineString([
        [1, 1],
        [1, 1],
      ])
    ),
    "#2750 different longitude point not on zero length line"
  );

  t.false(
    booleanPointOnLine(
      point([1, 13]),
      lineString([
        [1, 1],
        [1, 1],
      ])
    ),
    "#2750 same longitude point not on zero length line"
  );

  t.end();
});

test("turf-boolean-point-on-line - input & epsilon validation", (t) => {
  const line = lineString([
    [0, 0],
    [1, 0],
  ]);
  const vline = lineString([
    [0, 0],
    [0, 1],
  ]);
  const assertDomainThrow = (fn: () => unknown, msg: string) => {
    try {
      fn();
      t.fail(`${msg}: did not throw`);
    } catch (err) {
      t.true(
        err instanceof Error && !(err instanceof TypeError),
        `${msg}: threw clean Error`
      );
    }
  };

  // NaN / Infinity / sparse / 3D z=NaN coordinates
  const sparsePt: number[] = [0.5];
  sparsePt.length = 2;
  const sparseLine: number[][] = [];
  sparseLine[0] = [0, 0];
  sparseLine[2] = [1, 0];
  assertDomainThrow(
    () => booleanPointOnLine([0.5, NaN], line, { epsilon: 1e-6 }),
    "pt [0.5, NaN] with eps"
  );
  assertDomainThrow(
    () => booleanPointOnLine([0.5, NaN], line, { epsilon: 0 }),
    "pt [0.5, NaN] with eps=0"
  );
  assertDomainThrow(
    () => booleanPointOnLine([NaN, 0.5], vline, { epsilon: 1e-6 }),
    "pt [NaN, 0.5] vertical"
  );
  assertDomainThrow(
    () => booleanPointOnLine([0.5, Infinity], line),
    "pt [0.5, Infinity]"
  );
  assertDomainThrow(
    () => booleanPointOnLine([0.5, 0, NaN], line),
    "pt 3D z=NaN"
  );
  assertDomainThrow(() => booleanPointOnLine(sparsePt, line), "pt sparse");
  assertDomainThrow(
    () =>
      booleanPointOnLine([0.5, 0], {
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 0],
          [2, NaN],
        ],
      }),
    "line trailing NaN vertex"
  );
  assertDomainThrow(
    () =>
      booleanPointOnLine([0.5, 0], {
        type: "LineString",
        coordinates: [
          [0, 0, 0],
          [1, 0, NaN],
        ],
      }),
    "line 3D z=NaN"
  );
  assertDomainThrow(
    () =>
      booleanPointOnLine([0.5, 0], {
        type: "LineString",
        coordinates: [
          [0, 0],
          [Infinity, 0],
        ],
      }),
    "line Infinity vertex"
  );
  assertDomainThrow(
    () =>
      booleanPointOnLine([0.5, 0], {
        type: "LineString",
        coordinates: sparseLine,
      }),
    "line sparse coords"
  );

  // Invalid epsilon values
  for (const badEps of [
    NaN,
    Infinity,
    -Infinity,
    -1e-6,
    "0.5",
    true,
    {},
    null,
  ]) {
    assertDomainThrow(
      () =>
        booleanPointOnLine([0.5, 0], line, {
          epsilon: badEps as unknown as number,
        }),
      `epsilon=${String(badEps)}`
    );
  }
  t.true(booleanPointOnLine([0.5, 0], line, { epsilon: 0 }), "epsilon=0 true");
  t.false(
    booleanPointOnLine([0.5, 1e-16], line, { epsilon: 0 }),
    "epsilon=0 false"
  );
  t.true(
    booleanPointOnLine([0.5, 0], line, { epsilon: undefined }),
    "epsilon=undefined true"
  );

  // Invalid options & malformed geometries
  for (const badOpts of [null, [], "bad", 123]) {
    assertDomainThrow(
      () =>
        booleanPointOnLine(
          [0.5, 0],
          line,
          badOpts as unknown as { epsilon?: number }
        ),
      `options=${JSON.stringify(badOpts)}`
    );
  }
  assertDomainThrow(
    () => booleanPointOnLine(null as unknown as number[], line),
    "pt=null"
  );
  assertDomainThrow(
    () =>
      booleanPointOnLine(
        {
          type: "Feature",
          properties: {},
          geometry: null,
        } as unknown as number[],
        line
      ),
    "pt=Feature(null)"
  );
  assertDomainThrow(
    () =>
      booleanPointOnLine(
        { type: "Point", coordinates: null } as unknown as number[],
        line
      ),
    "pt=Point(null coords)"
  );
  assertDomainThrow(
    () => booleanPointOnLine([0.5, 0], null as unknown as typeof line),
    "line=null"
  );
  assertDomainThrow(
    () =>
      booleanPointOnLine([0.5, 0], {
        type: "Feature",
        properties: {},
        geometry: null,
      } as unknown as typeof line),
    "line=Feature(null)"
  );
  assertDomainThrow(
    () =>
      booleanPointOnLine(
        [0.5, 0],
        polygon([
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ]) as unknown as typeof line
      ),
    "line=Polygon"
  );
  assertDomainThrow(
    () =>
      booleanPointOnLine(
        [0.5, 0],
        multiLineString([
          [
            [0, 0],
            [1, 0],
          ],
        ]) as unknown as typeof line
      ),
    "line=MultiLineString"
  );
  assertDomainThrow(
    () => booleanPointOnLine([0, 0], point([0, 0]) as unknown as typeof line),
    "line=Point"
  );
  assertDomainThrow(
    () =>
      booleanPointOnLine([0, 0], {
        type: "LineString",
        coordinates: [[0, 0]],
      }),
    "line <2 coords"
  );

  t.end();
});

test("turf-boolean-point-on-line - ignoreEndVertices duplicate endpoints & loops", (t) => {
  t.false(
    booleanPointOnLine(
      [0, 0],
      lineString([
        [0, 0],
        [0, 0],
        [10, 0],
      ]),
      { ignoreEndVertices: true }
    ),
    "duplicate start vertex excluded"
  );
  t.false(
    booleanPointOnLine(
      [10, 0],
      lineString([
        [0, 0],
        [10, 0],
        [10, 0],
      ]),
      { ignoreEndVertices: true }
    ),
    "duplicate end vertex excluded"
  );
  t.false(
    booleanPointOnLine(
      [1, 1],
      lineString([
        [1, 1],
        [1, 1],
        [1, 1],
        [1, 1],
      ]),
      { ignoreEndVertices: true }
    ),
    "4-pt zero-length line excluded when ignoreEndVertices=true"
  );
  t.true(
    booleanPointOnLine(
      [1, 1],
      lineString([
        [1, 1],
        [1, 1],
        [1, 1],
        [1, 1],
      ])
    ),
    "4-pt zero-length line included when ignoreEndVertices=false"
  );
  t.false(
    booleanPointOnLine(
      [0, 0],
      lineString([
        [0, 0],
        [0, 0],
      ]),
      { ignoreEndVertices: true, epsilon: 1e-6 }
    ),
    "2-pt zero-length line ignoreEndVertices=true with epsilon"
  );
  t.true(
    booleanPointOnLine(
      [0, 0],
      lineString([
        [0, 0],
        [0, 0],
      ]),
      { epsilon: 1e-6 }
    ),
    "2-pt zero-length line exact match with epsilon"
  );
  t.false(
    booleanPointOnLine(
      [1e-12, 0],
      lineString([
        [0, 0],
        [0, 0],
      ]),
      { epsilon: 1e-6 }
    ),
    "2-pt zero-length line off-point rejected even with epsilon"
  );
  t.true(
    booleanPointOnLine(
      [5, 0],
      lineString([
        [0, 0],
        [5, 0],
        [5, 0],
        [10, 0],
      ]),
      { ignoreEndVertices: true }
    ),
    "interior duplicate vertex still included"
  );
  t.false(
    booleanPointOnLine(
      [0, 0],
      lineString([
        [0, 0],
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
        [0, 0],
      ]),
      { ignoreEndVertices: true }
    ),
    "closed ring with duplicate closure excludes endpoint"
  );
  t.true(
    booleanPointOnLine(
      [0, 0],
      lineString([
        [0, 0],
        [10, 0],
        [0, 0],
        [0, 10],
      ]),
      { ignoreEndVertices: true }
    ),
    "self-intersecting interior revisit of start vertex included"
  );
  t.true(
    booleanPointOnLine(
      [0, 0],
      lineString([
        [0, 0],
        [10, 0],
        [10, 10],
        [-5, -5],
      ]),
      { ignoreEndVertices: true }
    ),
    "self-intersecting interior crossing of start vertex included"
  );

  t.end();
});

test("turf-boolean-point-on-line - epsilon symmetric segment bounds", (t) => {
  const diag = lineString([
    [0, 0],
    [10, 10],
  ]);
  t.false(
    booleanPointOnLine([0, -0.001], diag, { epsilon: 0.02 }),
    "45-deg outside y-bound rejected"
  );
  t.false(
    booleanPointOnLine([-0.001, 0], diag, { epsilon: 0.02 }),
    "45-deg outside x-bound rejected (mirror)"
  );
  t.false(
    booleanPointOnLine([10, 10.001], diag, { epsilon: 0.02 }),
    "45-deg past end y-bound rejected"
  );
  t.false(
    booleanPointOnLine([10.001, 10], diag, { epsilon: 0.02 }),
    "45-deg past end x-bound rejected (mirror)"
  );
  t.true(
    booleanPointOnLine([0, 0.001], diag, {
      ignoreEndVertices: true,
      epsilon: 0.02,
    }),
    "45-deg ignoreEndVertices symmetric [0, 0.001]"
  );
  t.true(
    booleanPointOnLine([0.001, 0], diag, {
      ignoreEndVertices: true,
      epsilon: 0.02,
    }),
    "45-deg ignoreEndVertices symmetric [0.001, 0]"
  );
  t.false(
    booleanPointOnLine(
      [0, -0.001],
      lineString([
        [0, 0],
        [10.01, 10],
      ]),
      { epsilon: 0.02 }
    ),
    "almost-45 outside minor axis rejected"
  );
  t.true(
    booleanPointOnLine(
      [5, 0.001],
      lineString([
        [0, 0],
        [10, 0],
      ]),
      { epsilon: 0.02 }
    ),
    "horizontal segment with epsilon accepts near-midpoint"
  );
  t.true(
    booleanPointOnLine(
      [0.001, 5],
      lineString([
        [0, 0],
        [0, 10],
      ]),
      { epsilon: 0.02 }
    ),
    "vertical segment with epsilon accepts near-midpoint"
  );
  t.false(
    booleanPointOnLine(
      [0, 0.001],
      lineString([
        [0, 0],
        [10, 0],
      ]),
      { ignoreEndVertices: true, epsilon: 0.02 }
    ),
    "horizontal segment with ignoreEndVertices rejects start projection"
  );

  t.end();
});
