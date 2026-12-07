import fs from "fs";
import test from "tape";
import path from "path";
import { Feature, LineString, Point } from "geojson";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { circle } from "@turf/circle";
import { point, lineString, round } from "@turf/helpers";
import { pointToLineDistance } from "./index.js";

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

test("turf-point-to-line-distance", (t) => {
  const results = {};
  fixtures.forEach((fixture) => {
    const filename = fixture.filename;
    const name = fixture.name;
    const geojson = fixture.geojson;
    const point = geojson.features[0];
    const line = geojson.features[1];
    const properties = geojson.properties || {};
    const units = properties.units || "kilometers";
    // main method
    const options = { units: units };
    options.method = "geodesic";
    const distance = pointToLineDistance(point, line, options);

    // Store results
    results[name] = round(distance, 10);

    // debug purposes
    geojson.features.push(
      circle(point, distance, { steps: 200, units: units })
    );
    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, geojson);
  });
  if (process.env.REGEN)
    writeJsonFileSync(directories.out + "distances.json", results);
  t.deepEqual(loadJsonFileSync(directories.out + "distances.json"), results);
  t.end();
});

test("turf-point-to-line-distance -- throws", (t) => {
  const pt = point([0, 0]);
  const line = lineString([
    [1, 1],
    [-1, 1],
  ]);

  t.throws(
    () => pointToLineDistance(null, line),
    /pt is required/,
    "missing point"
  );
  t.throws(
    () => pointToLineDistance(pt, null),
    /line is required/,
    "missing line"
  );
  t.throws(
    () => pointToLineDistance(pt, line, { units: "invalid" }),
    /units is invalid/,
    "invalid units"
  );
  t.throws(
    () => pointToLineDistance(line, line),
    /Invalid input to point: must be a Point, given LineString/,
    "invalid line"
  );
  t.throws(
    () => pointToLineDistance(pt, pt),
    /Invalid input to line: must be a LineString, given Point/,
    "invalid point"
  );

  t.end();
});

test("turf-point-to-line-distance -- Geometry", (t) => {
  const pt = point([0, 0]);
  const line = lineString([
    [1, 1],
    [-1, 1],
  ]);

  t.assert(pointToLineDistance(pt.geometry, line.geometry));
  t.end();
});

test("turf-point-to-line-distance -- Check planar and geodesic results are different", (t) => {
  const pt = point([0, 0]);
  const line = lineString([
    [10, 10],
    [-1, 1],
  ]);

  const geoOut = pointToLineDistance(pt.geometry, line.geometry, {
    method: "geodesic",
  });
  const planarOut = pointToLineDistance(pt.geometry, line.geometry, {
    method: "planar",
  });
  t.notEqual(geoOut, planarOut);
  t.end();
});

test("turf-point-to-line-distance -- issue 2270", (t) => {
  let pt: Feature<Point>;
  let line: Feature<LineString>;
  let d: number;

  // This point should be about 3.4m from the line. Definitely not 4.3!
  // https://github.com/Turfjs/turf/issues/2270#issuecomment-1073787691
  pt = point([10.748363481687537, 59.94785299224352]);
  line = lineString([
    [10.7482034954027, 59.9477463357725],
    [10.7484686179823, 59.9480515133037],
  ]);

  d = round(pointToLineDistance(pt, line, { units: "meters" }), 1);
  t.equal(d, 3.4, "Point is approx 3.4m from line");

  // This point should be about 1000m from the line. Definitely not 1017!
  // https://github.com/Turfjs/turf/issues/2270#issuecomment-2307907374
  pt = point([11.991689565382663, 34.00578044047174]);
  line = lineString([
    [12, 34],
    [11.993027757380355, 33.99311060965808],
  ]);

  d = round(pointToLineDistance(pt, line, { units: "meters" }));
  t.equal(d, 1000, "Point is approx 1000m from line");

  t.end();
});

test("turf-point-to-line-distance -- issue 1156", (t) => {
  // According to issue 1156 the result of pointToLineDistance varies suddenly
  // at a certain longitude. Code below

  // When the error occurs we would expect to see 'd' jump from about 188 to
  // over 800
  // ...
  // [ 11.028347, 41 ] 188.9853459755496 189.00642024172396
  // [ 11.028348, 41 ] 842.5784253401666 189.08988164279026
  //                   ^^^

  // https://github.com/Turfjs/turf/issues/1156#issue-279806209
  let lineCoords = [
    [10.964832305908203, 41.004681939880314],
    [10.977363586425781, 40.99096148527727],
    [10.983200073242188, 40.97075154073346],
    [11.02834701538086, 40.98372150040732],
    [11.02508544921875, 41.00716631272605],
    [10.994186401367188, 41.01947819666632],
    [10.964832305908203, 41.004681939880314],
  ];

  let line = lineString(lineCoords);

  let x0 = 11.02834;
  let x1 = 11.02835;
  let dx = 0.000001;
  for (let i = 0, x = x0; x <= x1; i++, x = x0 + i * dx) {
    let p = point([x, 41.0]);
    let d = pointToLineDistance(p, line, { units: "meters" });
    t.true(d < 190, "pointToLineDistance never jumps past 190");
  }

  t.end();
});

test("turf-point-to-line-distance -- planar high-latitude, meridian, pole, non-unimodal, and symmetry", (t) => {
  t.ok(
    Math.abs(
      pointToLineDistance(
        [1, 60],
        lineString([
          [0, 60],
          [1, 61],
        ]),
        { method: "planar" }
      ) - 49.6074
    ) < 0.01,
    "planar 60N diagonal matches true minimum rhumb distance"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [1, 70],
        lineString([
          [0, 70],
          [1, 71],
        ]),
        { method: "planar" }
      ) - 35.903
    ) < 0.01,
    "planar 70N diagonal matches true minimum rhumb distance"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [1, 80],
        lineString([
          [0, 80],
          [1, 81],
        ]),
        { method: "planar" }
      ) - 18.9968
    ) < 0.01,
    "planar 80N diagonal matches true minimum rhumb distance"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [10.748363481687537, 59.94785299224352],
        lineString([
          [10.7482034954027, 59.9477463357725],
          [10.7484686179823, 59.9480515133037],
        ]),
        { method: "planar", units: "meters" }
      ) - 3.438
    ) < 0.01,
    "planar Oslo #2270 matches true minimum rhumb distance (~3.438 m)"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [10, 75],
        lineString([
          [0, 0],
          [60, 80],
        ]),
        { method: "planar" }
      ) - 1297.4162
    ) < 0.05,
    "planar wide diagonal [0,0]->[60,80] finds global minimum"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [-44.01, 80.88],
        lineString([
          [0, 52.64],
          [92.47, 72.07],
        ]),
        { method: "planar" }
      ) - 3504.632502
    ) < 1e-4,
    "planar non-unimodal cusp-free segment finds global minimum"
  );
  t.ok(
    pointToLineDistance(
      [170 / 13, 80 / 13],
      lineString([
        [0, 0],
        [170, 80],
      ]),
      { method: "planar" }
    ) < 1e-9,
    "planar 1-ULP oblique diagonal is < 1e-9 km"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [0, 0],
        lineString([
          [170, 0],
          [170, 60],
        ]),
        { method: "planar" }
      ) - 16445.2451
    ) < 0.05,
    "planar meridian does not exceed closer endpoint distance"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [0, 90],
        lineString([
          [170, 0],
          [180, 0],
        ]),
        { method: "planar" }
      ) - 10007.5572
    ) < 0.05,
    "planar North Pole to equator is exact colatitude"
  );
  t.ok(
    Object.is(
      pointToLineDistance(
        [0, 90],
        lineString([
          [10, 90],
          [170, 90],
        ]),
        { method: "planar" }
      ),
      0
    ),
    "planar same-pole segment returns +0"
  );
  t.equal(
    pointToLineDistance(
      [1, 60],
      lineString([
        [0, 60],
        [1, 61],
      ]),
      { method: "planar" }
    ),
    pointToLineDistance(
      [1, 60],
      lineString([
        [1, 61],
        [0, 60],
      ]),
      { method: "planar" }
    ),
    "planar distance is invariant to segment orientation"
  );
  t.end();
});

test("turf-point-to-line-distance -- planar wrapping, wide/360/multi-rev segments, RFC 7946 AM bbox, and geodesic micro-segments", (t) => {
  t.ok(
    Object.is(
      pointToLineDistance(
        [180, 0],
        lineString([
          [-180, 0],
          [-170, 0],
        ]),
        { method: "planar" }
      ),
      0
    ),
    "planar [180,0] on [-180,0] vertex is +0"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [179, 0],
        lineString([
          [-179, 0],
          [-170, 0],
        ]),
        { method: "planar" }
      ) - 222.3902
    ) < 0.01,
    "planar wraps point longitude across antimeridian"
  );
  t.ok(
    Object.is(
      pointToLineDistance(
        [-179, 0],
        lineString([
          [179, 0],
          [181, 0],
        ]),
        { method: "planar" }
      ),
      0
    ),
    "planar wraps [-179,0] onto [181,0] endpoint"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [360, 1],
        lineString([
          [0, 0],
          [10, 0],
        ]),
        { method: "planar" }
      ) - 111.1951
    ) < 0.01,
    "planar wraps 360-deg longitude"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [1080, 1],
        lineString([
          [0, 0],
          [10, 0],
        ]),
        { method: "planar" }
      ) - 111.1951
    ) < 0.01,
    "planar wraps multi-revolution 1080-deg longitude"
  );
  // Wide and 360-deg unwrapped planar segments stay unwrapped
  t.ok(
    Object.is(
      pointToLineDistance(
        [0, 0],
        lineString([
          [-180, 0],
          [180, 0],
        ]),
        { method: "planar" }
      ),
      0
    ),
    "planar 360-deg equator segment is not collapsed"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [0, 59],
        lineString([
          [-180, 60],
          [180, 60],
        ]),
        { method: "planar" }
      ) - 111.19508
    ) < 1e-4,
    "planar 360-deg high-lat parallel segment stays unwrapped"
  );
  t.ok(
    Object.is(
      pointToLineDistance(
        [0, 0],
        lineString([
          [-100, 0],
          [100, 0],
        ]),
        { method: "planar" }
      ),
      0
    ),
    "planar 200-deg wide segment [-100,100] contains [0,0]"
  );
  t.ok(
    Object.is(
      pointToLineDistance(
        [0, -10],
        lineString([
          [-120, -10],
          [120, -10],
        ]),
        { method: "planar" }
      ),
      0
    ),
    "planar 240-deg wide segment [-120,120] contains [0,-10]"
  );
  t.ok(
    Object.is(
      pointToLineDistance(
        [135, 0],
        lineString([
          [10, 0],
          [260, 0],
        ]),
        { method: "planar" }
      ),
      0
    ),
    "planar unwrapped >180-deg AM edge [10,260] contains [135,0]"
  );
  // RFC 7946 §5.2 AM bbox vs bare 358-deg planar line vs unwrapped [179, 181]
  const amWithBBox = lineString(
    [
      [179, 0],
      [-179, 0],
    ],
    {},
    { bbox: [179, 0, -179, 0] }
  );
  const amWithBBox6 = lineString(
    [
      [179, 0],
      [-179, 0],
    ],
    {},
    { bbox: [179, 0, 0, -179, 0, 100] }
  );
  const amInnerOverride: Feature<LineString> = {
    type: "Feature",
    bbox: [179, 0, -179, 0],
    properties: {},
    geometry: {
      type: "LineString",
      bbox: [-180, -90, 180, 90],
      coordinates: [
        [179, 0],
        [-179, 0],
      ],
    },
  };
  const bareAm = lineString([
    [179, 0],
    [-179, 0],
  ]);
  const unwrappedAm = lineString([
    [179, 0],
    [181, 0],
  ]);
  t.ok(
    Math.abs(
      pointToLineDistance([180, 1], amWithBBox, { method: "planar" }) - 111.1951
    ) < 0.01,
    "planar AM bbox takes 2-deg arc across +-180"
  );
  t.ok(
    Math.abs(
      pointToLineDistance([0, 1], amWithBBox, { method: "planar" }) - 19903.2194
    ) < 0.05,
    "planar AM bbox prime meridian point measures to 2-deg arc"
  );
  t.equal(
    pointToLineDistance([180, 1], amWithBBox6, { method: "planar" }),
    pointToLineDistance([180, 1], amWithBBox, { method: "planar" }),
    "planar 6-element AM bbox matches 4-element AM bbox"
  );
  t.ok(
    Math.abs(
      pointToLineDistance([0, 1], bareAm, { method: "planar" }) - 111.1951
    ) < 0.01 &&
      Math.abs(
        pointToLineDistance([180, 1], bareAm, { method: "planar" }) - 157.2496
      ) < 0.01,
    "planar bare [[179,0],[-179,0]] without bbox stays 358-deg planar segment"
  );
  t.equal(
    pointToLineDistance([0, 1], amInnerOverride, { method: "planar" }),
    pointToLineDistance([0, 1], bareAm, { method: "planar" }),
    "innermost valid Geometry.bbox overrides Feature.bbox"
  );
  t.equal(
    pointToLineDistance([180, 1], unwrappedAm, { method: "planar" }),
    pointToLineDistance([180, 1], amWithBBox, { method: "planar" }),
    "planar unwrapped [[179,0],[181,0]] matches AM bbox 2-deg arc"
  );
  // Multi-revolution sloped segments stay fast and exact
  t.ok(
    Math.abs(
      pointToLineDistance(
        [45, 30],
        lineString([
          [0, 0],
          [720, 60],
        ]),
        { method: "planar" }
      ) - 414.98776
    ) < 1e-4,
    "planar 720-deg sloped multi-rev segment is exact"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [137, 22],
        lineString([
          [-180, -40],
          [3420, 50],
        ]),
        { method: "planar" }
      ) - 8.336603
    ) < 1e-4,
    "planar 3600-deg sloped multi-rev segment is exact"
  );
  const d1e6 = pointToLineDistance(
    [12, 34],
    lineString([
      [0, 0],
      [1e6, 60],
    ]),
    { method: "planar" }
  );
  t.ok(
    Number.isFinite(d1e6) && Math.abs(d1e6 - 0.097852) < 1e-3,
    "planar 1e6-deg sloped multi-rev segment is fast and exact"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [11, 20],
        lineString([
          [10, 20],
          [10, 20],
        ]),
        { method: "planar" }
      ) - 104.4892
    ) < 0.01,
    "planar zero-length segment returns endpoint distance"
  );
  t.ok(
    Number.isFinite(
      pointToLineDistance(
        [0, 0, 100],
        lineString([
          [1, 1, 50],
          [-1, 1, 200],
        ]),
        { method: "planar" }
      )
    ),
    "planar accepts finite 3D coordinates"
  );
  t.ok(
    Object.is(
      pointToLineDistance(
        [-0, -0],
        lineString([
          [-0, -0],
          [1, 0],
        ]),
        { method: "planar" }
      ),
      0
    ) &&
      Object.is(
        pointToLineDistance(
          [-0, -0],
          lineString([
            [-0, -0],
            [1, 0],
          ]),
          { method: "geodesic" }
        ),
        0
      ),
    "returns +0, never -0"
  );
  t.ok(
    Math.abs(
      pointToLineDistance(
        [10.5, 12.30001],
        lineString([
          [10.5, 12.3],
          [10.500000000000002, 12.3],
        ]),
        { units: "meters" }
      ) - 1.11195
    ) < 0.01,
    "geodesic 1-ULP short segment avoids cancellation"
  );
  t.ok(
    Object.is(
      pointToLineDistance(
        [90, 45],
        lineString([
          [0, 0],
          [180, 0],
        ])
      ),
      0
    ),
    "geodesic antipodal segment returns +0"
  );
  t.end();
});

test("turf-point-to-line-distance -- strict input validation", (t) => {
  const call = pointToLineDistance as unknown as (...args: unknown[]) => number;
  const pt = point([0, 0]);
  const line = lineString([
    [0, 0],
    [1, 0],
  ]);

  t.throws(() => call(pt, line, null), /options must be an object/);
  t.throws(() => call(pt, line, []), /options must be an object/);
  t.throws(() => call(pt, line, "meters"), /options must be an object/);
  t.throws(
    () => call(pt, line, { method: "geodesci" }),
    /method must be 'geodesic' or 'planar'/
  );
  t.throws(
    () => call(pt, line, { method: null }),
    /method must be 'geodesic' or 'planar'/
  );
  t.throws(() => call(pt, line, { units: null }), /units is invalid/);
  t.throws(() => call(pt, line, { units: "toString" }), /units is invalid/);
  t.throws(
    () => call(pt, { type: "LineString", coordinates: [] }),
    /at least 2 positions/
  );
  t.throws(
    () => call(pt, { type: "LineString", coordinates: [[0, 0]] }),
    /at least 2 positions/
  );
  t.throws(
    () => call(pt, { type: "LineString", coordinates: null }),
    /at least 2 positions/
  );
  for (const method of ["geodesic", "planar"] as const) {
    t.throws(
      () => call({ type: "Point", coordinates: [NaN, 0] }, line, { method }),
      /finite numbers/
    );
    t.throws(() => call([Infinity, 0], line, { method }), /finite numbers/);
    t.throws(() => call([0, 0, NaN], line, { method }), /finite numbers/);
    t.throws(() => call(["0", "0"], line, { method }), /finite numbers/);
    t.throws(() => call(new Array(2), line, { method }), /finite numbers/);
    t.throws(
      () =>
        call(
          [2.5, 0],
          {
            type: "LineString",
            coordinates: [
              [0, 0],
              [Infinity, 0],
              [2, 0],
              [3, 0],
            ],
          },
          { method }
        ),
      /finite numbers/
    );
    const sparse = new Array(3);
    sparse[0] = [0, 0];
    sparse[2] = [2, 0];
    t.throws(
      () =>
        call([0, 0], { type: "LineString", coordinates: sparse }, { method }),
      /valid positions/
    );
  }
  t.end();
});
