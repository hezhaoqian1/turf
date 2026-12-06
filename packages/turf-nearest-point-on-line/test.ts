import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { along } from "@turf/along";
import { distance } from "@turf/distance";
import { truncate } from "@turf/truncate";
import { length } from "@turf/length";
import {
  lineString,
  multiLineString,
  point,
  featureCollection,
  round,
  degreesToRadians,
  radiansToDegrees,
  earthRadius,
} from "@turf/helpers";
import { nearestPointOnLine } from "./index.js";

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

test("turf-nearest-point-on-line", (t) => {
  for (const { name, filename, geojson } of fixtures) {
    const [line, point] = geojson.features;
    const onLine = nearestPointOnLine(line, point);
    onLine.geometry.coordinates[0] = round(onLine.geometry.coordinates[0], 6);
    onLine.geometry.coordinates[1] = round(onLine.geometry.coordinates[1], 6);
    onLine.properties.totalDistance = round(onLine.properties.totalDistance, 6);
    onLine.properties.lineDistance = round(onLine.properties.lineDistance, 6);
    onLine.properties.segmentDistance = round(
      onLine.properties.segmentDistance,
      6
    );
    onLine.properties.pointDistance = round(onLine.properties.pointDistance, 6);
    // deprecated properties START
    onLine.properties.dist = round(onLine.properties.dist, 6);
    onLine.properties.location = round(onLine.properties.location, 6);
    // deprecated properties END
    onLine.properties["marker-color"] = "#F0F";
    const between = lineString(
      [onLine.geometry.coordinates, point.geometry.coordinates],
      { stroke: "#F00", "stroke-width": 6 }
    );
    const results = truncate(featureCollection([line, between, point, onLine]));

    if (process.env.REGEN)
      writeJsonFileSync(directories.out + filename, results);
    t.deepEqual(results, loadJsonFileSync(directories.out + filename), name);
  }
  t.end();
});

test("turf-nearest-point-on-line - throws error if invalid arguments", (t) => {
  t.throws(() => {
    nearestPointOnLine(undefined, undefined);
  });
  t.end();
});

test("turf-nearest-point-on-line - first point", (t) => {
  const line = lineString([
    [-122.457175, 37.720033],
    [-122.457175, 37.718242],
  ]);
  const pt = point([-122.457175, 37.720033]);

  const snapped = truncate(nearestPointOnLine(line, pt));

  t.deepEqual(
    pt.geometry.coordinates,
    snapped.geometry.coordinates,
    "pt on start does not move"
  );
  t.equal(
    Number(snapped.properties.totalDistance.toFixed(6)),
    0,
    "properties.totalDistance"
  );

  t.end();
});

test("turf-nearest-point-on-line - points behind first point", (t) => {
  const line = lineString([
    [-122.457175, 37.720033],
    [-122.457175, 37.718242],
  ]);
  const first = point(line.geometry.coordinates[0]);
  const pts = [
    point([-122.457175, 37.720093]),
    point([-122.457175, 37.820093]),
    point([-122.457165, 37.720093]),
    point([-122.455165, 37.720093]),
  ];
  const expectedLocation = [0, 0, 0, 0];

  pts.forEach((pt) => {
    const snapped = truncate(nearestPointOnLine(line, pt));
    t.deepEqual(
      snapped.geometry.coordinates,
      first.geometry.coordinates,
      "pt behind start moves to first vertex"
    );
    expectedLocation.push(Number(snapped.properties.totalDistance.toFixed(6)));
  });

  const filepath =
    directories.out + "expectedLocation - points behind first point.json";
  if (process.env.REGEN) writeJsonFileSync(filepath, expectedLocation);
  t.deepEqual(
    loadJsonFileSync(filepath),
    expectedLocation,
    "properties.totalDistance"
  );
  t.end();
});

test("turf-nearest-point-on-line - points in front of last point", (t) => {
  const line = lineString([
    [-122.456161, 37.721259],
    [-122.457175, 37.720033],
    [-122.457175, 37.718242],
  ]);
  const last = point(
    line.geometry.coordinates[line.geometry.coordinates.length - 1]
  );
  const pts = [
    point([-122.45696, 37.71814]),
    point([-122.457363, 37.718132]),
    point([-122.457309, 37.717979]),
    point([-122.45718, 37.717045]),
  ];
  const expectedLocation: number[] = [];

  pts.forEach((pt) => {
    const snapped = truncate(nearestPointOnLine(line, pt));
    t.deepEqual(
      snapped.geometry.coordinates,
      last.geometry.coordinates,
      "pt behind start moves to last vertex"
    );
    expectedLocation.push(Number(snapped.properties.totalDistance.toFixed(6)));
  });

  const filepath =
    directories.out + "expectedLocation - points in front of last point.json";
  if (process.env.REGEN) writeJsonFileSync(filepath, expectedLocation);
  t.deepEqual(
    loadJsonFileSync(filepath),
    expectedLocation,
    "properties.totalDistance"
  );
  t.end();
});

test("turf-nearest-point-on-line - points on joints", (t) => {
  const lines = [
    lineString([
      [-122.456161, 37.721259],
      [-122.457175, 37.720033],
      [-122.457175, 37.718242],
    ]),
    lineString([
      [26.279296, 31.728167],
      [21.796875, 32.694865],
      [18.808593, 29.993002],
      [12.919921, 33.137551],
      [10.195312, 35.603718],
      [4.921875, 36.527294],
      [-1.669921, 36.527294],
      [-5.449218, 34.741612],
      [-8.789062, 32.990235],
    ]),
    lineString([
      [-0.109198, 51.522042],
      [-0.10923, 51.521942],
      [-0.109165, 51.521862],
      [-0.109047, 51.521775],
      [-0.108865, 51.521601],
      [-0.108747, 51.521381],
      [-0.108554, 51.520687],
      [-0.108436, 51.520279],
      [-0.108393, 51.519952],
      [-0.108178, 51.519578],
      [-0.108146, 51.519285],
      [-0.107899, 51.518624],
      [-0.107599, 51.517782],
    ]),
  ];
  const expectedLocation: number[] = [];

  lines.forEach((line, i) => {
    line.geometry.coordinates
      .map((coord) => {
        return point(coord);
      })
      .forEach((pt, j) => {
        const snapped = truncate(nearestPointOnLine(line, pt));
        t.deepEqual(
          snapped.geometry.coordinates,
          pt.geometry.coordinates,
          "pt on joint stayed in place"
        );
        if (!expectedLocation[i]) expectedLocation[i] = [];
        expectedLocation[i][j] = Number(
          snapped.properties.totalDistance.toFixed(6)
        );
      });
  });

  const filepath = directories.out + "expectedLocation - points on joints.json";
  if (process.env.REGEN) writeJsonFileSync(filepath, expectedLocation);
  t.deepEqual(
    expectedLocation,
    loadJsonFileSync(filepath),
    "properties.totalDistance"
  );
  t.end();
});

test("turf-nearest-point-on-line - points on top of line", (t) => {
  const line = lineString([
    [-0.109198, 51.522042],
    [-0.10923, 51.521942],
    [-0.109165, 51.521862],
    [-0.109047, 51.521775],
    [-0.108865, 51.521601],
    [-0.108747, 51.521381],
    [-0.108554, 51.520687],
    [-0.108436, 51.520279],
    [-0.108393, 51.519952],
    [-0.108178, 51.519578],
    [-0.108146, 51.519285],
    [-0.107899, 51.518624],
    [-0.107599, 51.517782],
  ]);
  const expectedLocation = [];

  const dist = length(line, { units: "miles" });
  const increment = dist / 10;

  for (let i = 0; i < 10; i++) {
    const pt = along(line, increment * i, { units: "miles" });
    const snapped = nearestPointOnLine(line, pt, { units: "miles" });
    const shift = distance(pt, snapped, { units: "miles" });
    t.true(shift < 0.000001, "pt did not shift far");
    expectedLocation.push(Number(snapped.properties.totalDistance.toFixed(6)));
  }

  const filepath =
    directories.out + "expectedLocation - points on top of line.json";
  if (process.env.REGEN) writeJsonFileSync(filepath, expectedLocation);
  t.deepEqual(
    expectedLocation,
    loadJsonFileSync(filepath),
    "properties.totalDistance"
  );
  t.end();
});

test("turf-nearest-point-on-line - point along line", (t) => {
  const line = lineString([
    [-122.457175, 37.720033],
    [-122.457175, 37.718242],
  ]);

  const pt = along(line, 0.019, { units: "miles" });
  const snapped = nearestPointOnLine(line, pt);
  const shift = distance(pt, snapped, { units: "miles" });

  t.true(shift < 0.00001, "pt did not shift far");

  t.end();
});

test("turf-nearest-point-on-line - points on sides of lines", (t) => {
  const line = lineString([
    [-122.456161, 37.721259],
    [-122.457175, 37.718242],
  ]);
  const first = line.geometry.coordinates[0];
  const last = line.geometry.coordinates[line.geometry.coordinates.length - 1];
  const pts = [
    point([-122.457025, 37.71881]),
    point([-122.457336, 37.719235]),
    point([-122.456864, 37.72027]),
    point([-122.45652, 37.720635]),
  ];

  pts.forEach((pt) => {
    const snapped = nearestPointOnLine(line, pt);
    t.notDeepEqual(
      snapped.geometry.coordinates,
      first,
      "pt did not snap to first vertex"
    );
    t.notDeepEqual(
      snapped.geometry.coordinates,
      last,
      "pt did not snap to last vertex"
    );
  });

  t.end();
});

test("turf-nearest-point-on-line - segmentIndex and pointDistance", (t) => {
  const line = lineString([
    [-92.090492, 41.102897],
    [-92.191085, 41.079868],
    [-92.228507, 41.056055],
    [-92.237091, 41.008143],
    [-92.225761, 40.966937],
    [-92.15023, 40.936858],
    [-92.112464, 40.977565],
    [-92.062683, 41.034564],
    [-92.100791, 41.040002],
  ]);
  const pt = point([-92.110576, 41.040649]);
  const snapped = truncate(nearestPointOnLine(line, pt));

  t.equal(snapped.properties.segmentIndex, 8, "properties.segmentIndex");
  t.equal(
    Number(snapped.properties.pointDistance.toFixed(6)),
    0.823802,
    "properties.pointDistance"
  );
  t.deepEqual(
    snapped.geometry.coordinates,
    [-92.100791, 41.040002],
    "coordinates"
  );

  t.end();
});

test("turf-nearest-point-on-line -- Issue #691", (t) => {
  const line1 = lineString([
    [7, 50],
    [8, 50],
    [9, 50],
  ]);
  const pointAlong = along(line1, 10);
  const { totalDistance } = nearestPointOnLine(line1, pointAlong).properties;

  t.false(isNaN(totalDistance));
  t.end();
});

test("turf-nearest-point-on-line -- Geometry Support", (t) => {
  const pt = point([7, 55]);
  const line = lineString([
    [7, 50],
    [8, 50],
    [9, 50],
  ]);
  const multiLine = multiLineString([
    [
      [7, 50],
      [8, 50],
      [9, 50],
    ],
    [
      [17, 30],
      [4, 30],
      [2, 30],
    ],
  ]);
  t.assert(nearestPointOnLine(line.geometry, pt), "line Geometry");
  t.assert(nearestPointOnLine(multiLine.geometry, pt), "multiLine Geometry");
  t.assert(nearestPointOnLine(line, pt.geometry), "point Geometry");
  t.assert(
    nearestPointOnLine(line, pt.geometry.coordinates),
    "point Coordinates"
  );
  t.end();
});

test("turf-nearest-point-on-line -- lineStringIndex", (t) => {
  const pt = point([4, 30]);
  const multiLine = multiLineString([
    [
      [7, 50],
      [8, 50],
      [9, 50],
    ],
    [
      [17, 30],
      [4, 30],
      [2, 30],
    ],
  ]);
  t.equal(
    nearestPointOnLine(multiLine.geometry, pt).properties.lineStringIndex,
    1,
    "properties.lineStringIndex"
  );
  t.end();
});

test("turf-nearest-point-on-line -- issue 2753", (t) => {
  const multiLine = multiLineString([
    [
      [-122.3125, 47.6632],
      [-122.3102, 47.6646],
    ],
    [
      [-122.3116, 47.6623],
      [-122.3091, 47.6636],
    ],
  ]);

  const ptA = point([-122.3106, 47.6638], { name: "A" });
  const ptB = point([-122.3102, 47.6634], { name: "B" });

  const nearestToA = nearestPointOnLine(multiLine, ptA, { units: "meters" });
  const nearestToB = nearestPointOnLine(multiLine, ptB, { units: "meters" });

  t.equal(
    Number(nearestToA.properties.lineDistance.toFixed(6)),
    150.296465,
    "nearestToA lineDistance"
  );
  t.equal(
    Number(nearestToB.properties.lineDistance.toFixed(6)),
    157.738215,
    "nearestToB lineDistance"
  );
  t.end();
});

test("turf-nearest-point-on-line -- issue 1514", (t) => {
  const pt = point([-40.01, 56]);
  const line = lineString([
    [-40, 50],
    [-40, 60],
  ]);

  const nearest = nearestPointOnLine(line, pt, { units: "meters" });

  t.deepEqual(
    truncate(nearest, { precision: 8 }).geometry.coordinates,
    [-40, 56.0000004],
    "nearest point should be [-40, 56.0000004]"
  );
  t.end();
});

test("turf-nearest-point-on-line -- issue 965", (t) => {
  const pt = point([-1.75, 50.02876666663333]);
  const line = lineString([
    [-76.42916666666666, 36.967333333333336],
    [-76.43083333333334, 36.96516666666667],
    [-76.43033333333334, 36.962833333333336],
    [-76.416, 36.95466666666667],
    [-76.4075, 36.953833333333336],
    [-76.3555, 36.959],
    [-76.35083333333333, 36.96083333333333],
    [-76.3405, 36.96783333333333],
    [-76.29766666666667, 37.00066666666667],
    [-76.25, 37.00966666666667],
    [-76.015, 36.95],
    [-75.975, 36.94166666666667],
    [-75.92166666666667, 36.916666666666664],
    [-75.87, 36.87166666666667],
    [-75.78083333333333, 36.82666666666667],
    [-75.76333333333334, 36.81],
    [-75.64433333333334, 36.81],
    [-2.75, 49.81666666666667],
    [0.9866666666666667, 50.49333333333333],
    [1.335, 50.68],
    [1.4849999999999999, 50.89833333333333],
    [1.7516666666666667, 51.10333333333333],
    [2.1666666666666665, 51.25666666666667],
    [2.5, 51.36666666666667],
    [2.71, 51.36666666666667],
    [2.8116666666666665, 51.42333333333333],
    [2.881666666666667, 51.42166666666667],
    [2.965, 51.415],
    [3.046666666666667, 51.413333333333334],
    [3.1066666666666665, 51.39833333333333],
    [3.25, 51.41],
    [3.3033333333333332, 51.406666666666666],
    [3.3333333333333335, 51.406666666666666],
    [3.36, 51.40833333333333],
    [3.408333333333333, 51.4075],
    [3.6, 51.43],
    [3.6466666666666665, 51.43966666666667],
    [3.6683333333333334, 51.43866666666667],
    [3.71, 51.415333333333336],
    [3.711666666666667, 51.39083333333333],
    [3.720833333333333, 51.37833333333333],
    [3.751666666666667, 51.365],
    [3.8133333333333335, 51.346666666666664],
    [3.8466666666666667, 51.345],
    [3.888333333333333, 51.354166666666664],
    [3.9283333333333332, 51.37083333333333],
    [3.9466666666666668, 51.384166666666665],
    [3.9783333333333335, 51.435],
    [3.9966666666666666, 51.4375],
    [4.015, 51.43333333333333],
    [4.03, 51.4225],
    [4.035, 51.39],
    [4.045, 51.37833333333333],
    [4.069166666666667, 51.37166666666667],
    [4.101666666666667, 51.36866666666667],
    [4.133333333333334, 51.37166666666667],
    [4.147, 51.37416666666667],
    [4.181333333333333, 51.39666666666667],
    [4.190666666666667, 51.39833333333333],
    [4.200833333333334, 51.39833333333333],
    [4.2091666666666665, 51.39416666666666],
    [4.221333333333333, 51.36533333333333],
    [4.2396666666666665, 51.355],
    [4.261666666666667, 51.348333333333336],
    [4.275, 51.34466666666667],
    [4.293333333333333, 51.343333333333334],
    [4.2988333333333335, 51.34166666666667],
    [4.308333333333334, 51.325],
    [4.314666666666667, 51.329],
    [4.316666666666666, 51.32633333333333],
  ]);

  const nearest = nearestPointOnLine(line, pt, { units: "meters" });

  t.deepEqual(
    truncate(nearest, { precision: 8 }).geometry.coordinates,
    [-1.74267971, 50.01283081],
    "nearest point should be [-1.74267971, 50.01283081]"
  );
  t.end();
});

test("turf-nearest-point-on-line -- issue 2808 redundant point support", (t) => {
  // include redundant points in line
  const line1 = lineString([
    [10.57846, 49.8463959],
    [10.57846, 49.8468386],
    [10.57846, 49.8468386],
    [10.57846, 49.8468386],
    [10.57846, 49.8472814],
    [10.57846, 49.8472814],
  ]);
  const thePoint = point([10.57846, 49.8468386]);

  const nearest = nearestPointOnLine(line1, thePoint); // should not throw
  t.equal(nearest.properties.pointDistance, 0, "redundant point support");

  t.end();
});

test("turf-nearest-point-on-line -- duplicate points on line string shouldn't break the function.", (t) => {
  // @jonmiles
  const line = lineString([
    [-80.191793, 25.885611],
    [-80.191793, 25.885611],
    [-80.191543, 25.885874],
  ]);
  const userPoint = point([-80.191762, 25.885587]);
  const nearest = nearestPointOnLine(line, userPoint, { units: "meters" });
  t.equal(nearest.properties.pointDistance > 4, true, "pointDistance be > 4");
  t.equal(nearest.properties.totalDistance, 0, "totalDistance be 0");
  t.end();
});

test("turf-nearest-point-on-line -- issue 2934 correct endpoint chosen when in opposite hemisphere", (t) => {
  // create a long line where the southern end point should be chosen, but the
  // northern endpoint is closer to the projected great circles
  const line = lineString([
    [25, 88],
    [25, -70],
  ]);
  const pt = point([-45, -88]);
  const nearest = nearestPointOnLine(line, pt);

  t.deepEqual(
    truncate(nearest, { precision: 8 }).geometry.coordinates,
    [25, -70],
    "nearest point is in the Southern Hemisphere"
  );

  t.end();
});

test("turf-nearest-point-on-line -- correctly reports external intersection for large arcs", (t) => {
  // create a test case where the arc is > 2Pi and the closest intersection
  // point is far from the arc - this case was failing due to an angular
  // comparison only working for small arcs; this test case checks this
  // regression
  const line = lineString([
    [25, 80],
    [25, -70],
  ]);
  const pt = point([-88, 13]);
  const nearest = nearestPointOnLine(line, pt);

  t.deepEqual(
    nearest.geometry.coordinates,
    [25, 80],
    "nearest point is at the northern end"
  );

  t.end();
});

test("turf-nearest-point-on-line -- issue 2939 nearestPointOnSegment handles tiny segments", (t) => {
  // create a test case where the line segment passed is small enough such that
  // a cross product used to generate its normal in nearestPointOnSegment ends
  // up as [0, 0, 0] but large enough so that the two points are not ===
  //
  // In v7.2.0 this test case was failing in browser (Chrome 141.0) but
  // succeeding on Node (v22.20.0) due to a bit difference in the cosine
  // implementation. To reproduce the same effect in Node, we monkey patch
  // Math.cos to temporarily return the browser value as it was too difficult to
  // find a repro case in node. This monkey patch version fails on v7.2.0 but
  // passes with degenerate point fixes.

  const lngA = 35.000102519989014;
  const lngB = 35.00010251998902;
  const line = lineString([
    [lngA, 32.00010141921075],
    [lngB, 32.00010141921075],
  ]);

  // WARN: Override cos function to give specific results for this test
  const originalCos = Math.cos;
  Math.cos = (x) => {
    // The cosine of lngA gives a different result in the tested browsers than
    // it does in node, therefore capturing here for this test run only.
    if (x === degreesToRadians(lngA)) {
      return originalCos(degreesToRadians(lngB));
    } else {
      return originalCos(x);
    }
  };

  const pt = point([35.0005, 32.0005]);
  const nearest = nearestPointOnLine(line, pt);

  // WARN: Reset cos function
  Math.cos = originalCos;

  t.deepEqual(
    nearest.geometry.coordinates,
    [35.00010251998902, 32.00010141921075],
    "nearest point should be the end point of the line string"
  );

  t.end();
});

test("turf-nearest-point-on-line -- NPOL-1 short and 1-ULP segments do not cancel onto equator", (t) => {
  // Upward 1-ULP cancellation (previously snapped to [10.5, 0], 1,367.7 km off)
  const tiny = lineString([
    [10.5, 12.3],
    [10.500000000000002, 12.3],
  ]);
  const nearPt = [10.5, 12.30001];
  const rTiny = nearestPointOnLine(tiny, nearPt, { units: "meters" });
  const tinySegLen = distance([10.5, 12.3], [10.500000000000002, 12.3], {
    units: "meters",
  });
  const tinyMinEnd = Math.min(
    distance(nearPt, [10.5, 12.3], { units: "meters" }),
    distance(nearPt, [10.500000000000002, 12.3], { units: "meters" })
  );
  t.equal(rTiny.geometry.coordinates[1], 12.3, "1-ULP snapped lat stays 12.3");
  t.true(
    rTiny.properties.pointDistance <= tinyMinEnd,
    "1-ULP pointDistance <= min endpoint distance"
  );
  t.true(
    Math.abs(rTiny.properties.pointDistance - tinyMinEnd) < 1e-6,
    "1-ULP pointDistance matches true ~1.112 m"
  );
  t.true(
    rTiny.properties.segmentDistance <= tinySegLen + 1e-12,
    "1-ULP segmentDistance within segment length"
  );

  // High-latitude 1-ULP segment
  const tinyHi = lineString([
    [10.5, 75.0],
    [10.500000000000002, 75.0],
  ]);
  const hiPt = [10.5, 75.00001];
  const rHi = nearestPointOnLine(tinyHi, hiPt, { units: "meters" });
  const hiMinEnd = Math.min(
    distance(hiPt, [10.5, 75.0], { units: "meters" }),
    distance(hiPt, [10.500000000000002, 75.0], { units: "meters" })
  );
  t.equal(rHi.geometry.coordinates[1], 75.0, "high-lat 1-ULP lat stays 75.0");
  t.true(
    rHi.properties.pointDistance <= hiMinEnd &&
      Math.abs(rHi.properties.pointDistance - hiMinEnd) < 1e-6,
    "high-lat 1-ULP distance accurate"
  );

  // Downward collapse on multi-segment road (previously reported 0 km at equator)
  const road = lineString([
    [10.4, 12.3],
    [10.5, 12.3],
    [10.500000000000002, 12.3],
    [10.6, 12.3],
  ]);
  const eqPt = point([10.5, 0]);
  const rRoad = nearestPointOnLine(road, eqPt, { units: "kilometers" });
  const trueRoadDist = distance(eqPt, [10.5, 12.3], { units: "kilometers" });
  t.equal(rRoad.geometry.coordinates[1], 12.3, "road snapped lat stays 12.3");
  t.true(
    Math.abs(rRoad.properties.pointDistance - trueRoadDist) < 1e-6,
    "road distance matches ~1,367.70 km instead of collapsing to 0"
  );

  // Realistic GeoJSON precision-7 (1e-7), 1 mm (1e-8), and 0.1 mm (1e-9) segments
  const shortCases: Array<{
    label: string;
    a: [number, number];
    b: [number, number];
    pt: [number, number];
  }> = [
    {
      label: "1e-7 deg (~7.8 mm)",
      a: [131.123, 45.456],
      b: [131.123 + 1e-7, 45.456],
      pt: [131.123, 45.457],
    },
    {
      label: "1e-8 deg (~1.0 mm)",
      a: [40.123, 25.456],
      b: [40.123 + 1e-8, 25.456],
      pt: [40.123, 25.457],
    },
    {
      label: "1e-9 deg (~0.1 mm)",
      a: [53.123, 20.456],
      b: [53.123 + 1e-9, 20.456],
      pt: [53.123, 20.457],
    },
  ];
  for (const { label, a, b, pt } of shortCases) {
    const res = nearestPointOnLine(lineString([a, b]), pt, { units: "meters" });
    const sp = res.geometry.coordinates;
    const segLen = distance(a, b, { units: "meters" });
    const dA = distance(sp, a, { units: "meters" });
    const dB = distance(sp, b, { units: "meters" });
    const minEnd = Math.min(
      distance(pt, a, { units: "meters" }),
      distance(pt, b, { units: "meters" })
    );
    t.true(
      Math.max(dA, dB) <= segLen + 1e-9,
      `${label}: snapped point stays on segment`
    );
    t.true(
      res.properties.pointDistance <= minEnd &&
        res.properties.pointDistance >= minEnd - segLen - 1e-9,
      `${label}: pointDistance satisfies triangle inequality`
    );
  }

  // Endpoint choice behind tiny segment (dot(A, C) cancellation)
  const behindTiny = nearestPointOnLine(
    lineString([
      [0, 0],
      [1e-12, 0],
    ]),
    [-1e-12, 0]
  );
  t.deepEqual(
    behindTiny.geometry.coordinates,
    [0, 0],
    "point behind tiny segment snaps to start endpoint"
  );
  t.equal(behindTiny.properties.segmentIndex, 0, "behind tiny segmentIndex 0");

  // Short segment crossing antimeridian
  const amRes = nearestPointOnLine(
    lineString([
      [179.9999999, 12.3],
      [-179.9999999, 12.3],
    ]),
    [180, 12.301],
    { units: "meters" }
  );
  const amExpected = distance([180, 12.301], [180, 12.3], { units: "meters" });
  t.true(
    Math.abs(amRes.properties.pointDistance - amExpected) < 1e-4,
    "short antimeridian segment preserves distance"
  );

  // Near-antipodal segment retains finite accurate projection
  const nearAnti = nearestPointOnLine(
    lineString([
      [10, 20],
      [-170 + 1e-14, -20],
    ]),
    [50, 40]
  );
  const nearAntiMinEnd = Math.min(
    distance([50, 40], [10, 20]),
    distance([50, 40], [-170 + 1e-14, -20])
  );
  t.true(
    Number.isFinite(nearAnti.properties.pointDistance) &&
      nearAnti.properties.pointDistance <= nearAntiMinEnd,
    "near-antipodal segment stays bounded by endpoints"
  );

  t.end();
});

test("turf-nearest-point-on-line -- NPOL-2 exact antipodal segments return inputPoint at distance 0", (t) => {
  const cases: Array<{
    label: string;
    coords: [[number, number], [number, number]];
    pt: [number, number];
  }> = [
    {
      label: "equator 0 to 180",
      coords: [
        [0, 0],
        [180, 0],
      ],
      pt: [90, 45],
    },
    {
      label: "equator 0 to -180",
      coords: [
        [0, 0],
        [-180, 0],
      ],
      pt: [90, 45],
    },
    {
      label: "oblique 10,20 to -170,-20",
      coords: [
        [10, 20],
        [-170, -20],
      ],
      pt: [50, 40],
    },
    {
      label: "pole to pole",
      coords: [
        [0, 90],
        [0, -90],
      ],
      pt: [123, 0],
    },
    {
      label: "wrapped antipode 10,20 to 190,-20",
      coords: [
        [10, 20],
        [190, -20],
      ],
      pt: [50, 40],
    },
  ];

  for (const { label, coords, pt } of cases) {
    const res = nearestPointOnLine(lineString(coords), pt);
    t.deepEqual(res.geometry.coordinates, pt, `${label}: returns inputPoint`);
    t.notEqual(
      res.geometry.coordinates,
      pt,
      `${label}: clones inputPoint position`
    );
    t.equal(res.properties.pointDistance, 0, `${label}: pointDistance is 0`);
    t.equal(res.properties.dist, 0, `${label}: deprecated dist is 0`);
  }

  t.end();
});

test("turf-nearest-point-on-line -- NPOL-3 polar exactness and subnormal underflow safety", (t) => {
  // Same-pole degenerate segments must snap to endpoint, not phantom interior
  const northDup = nearestPointOnLine(
    lineString([
      [0, 90],
      [180, 90],
    ]),
    [90, 0]
  );
  t.deepEqual(
    northDup.geometry.coordinates,
    [180, 90],
    "same North Pole segment returns endpoint"
  );
  t.equal(northDup.properties.segmentIndex, 1, "North Pole segmentIndex 1");

  const southDup = nearestPointOnLine(
    lineString([
      [0, -90],
      [180, -90],
    ]),
    [45, 0]
  );
  t.deepEqual(
    southDup.geometry.coordinates,
    [180, -90],
    "same South Pole segment returns endpoint"
  );
  t.equal(southDup.properties.segmentIndex, 1, "South Pole segmentIndex 1");

  // North Pole query is equidistant to equatorial segment regardless of pole longitude
  const eqLine = lineString([
    [0, 0],
    [10, 0],
  ]);
  const poleSnap1 = nearestPointOnLine(eqLine, [5, 90]);
  const poleSnap2 = nearestPointOnLine(eqLine, [123, 90]);
  t.deepEqual(
    poleSnap1.geometry.coordinates,
    [10, 0],
    "North Pole query hits equidistant endpoint guard"
  );
  t.deepEqual(
    poleSnap2.geometry.coordinates,
    [10, 0],
    "North Pole query independent of pole longitude"
  );
  t.equal(poleSnap1.properties.segmentIndex, 1, "equidistant segmentIndex 1");

  // Underflow immunity for tiny segments down to 1e-300 deg
  for (const eps of [1e-80, 1e-100, 1e-150, 1e-200, 1e-300]) {
    const res = nearestPointOnLine(
      lineString([
        [0, 0],
        [eps, 0],
      ]),
      point([0.5 * eps, 1])
    );
    t.true(
      Number.isFinite(res.properties.pointDistance),
      `eps=${eps}: finite pointDistance`
    );
    t.equal(
      res.properties.segmentIndex,
      0,
      `eps=${eps}: stays interior segmentIndex 0`
    );
    t.true(
      Math.abs(res.geometry.coordinates[0] - 0.5 * eps) <= 1e-12 * eps,
      `eps=${eps}: snaps to midpoint`
    );
  }

  // Subnormal Number.MIN_VALUE and huge finite longitudes stay finite
  const subRes = nearestPointOnLine(
    lineString([
      [0, 0],
      [Number.MIN_VALUE, 0],
    ]),
    point([0, 1])
  );
  t.true(
    Number.isFinite(subRes.properties.pointDistance),
    "Number.MIN_VALUE stays finite"
  );

  const hugeRes = nearestPointOnLine(
    lineString([
      [-1e308, 0],
      [1e308, 0],
    ]),
    point([0, 1])
  );
  t.true(
    Number.isFinite(hugeRes.properties.pointDistance),
    "huge finite longitudes stay finite"
  );

  t.end();
});

test("turf-nearest-point-on-line -- NPOL-4 input validation and FeatureCollection lineDistance reset", (t) => {
  type LinesArg = Parameters<typeof nearestPointOnLine>[0];
  type PtArg = Parameters<typeof nearestPointOnLine>[1];
  type OptArg = Parameters<typeof nearestPointOnLine>[2];

  const validLine = lineString([
    [0, 0],
    [1, 0],
  ]);

  // Empty, 1-vertex, and non-line geometries must throw (never return [Infinity, Infinity])
  t.throws(
    () =>
      nearestPointOnLine(
        { type: "LineString", coordinates: [] } as unknown as LinesArg,
        [0, 0]
      ),
    "empty LineString throws"
  );
  t.throws(
    () =>
      nearestPointOnLine(
        { type: "LineString", coordinates: [[0, 0]] } as unknown as LinesArg,
        [0, 0]
      ),
    "1-vertex LineString throws"
  );
  t.throws(
    () =>
      nearestPointOnLine(
        { type: "MultiLineString", coordinates: [] } as unknown as LinesArg,
        [0, 0]
      ),
    "empty MultiLineString throws"
  );
  t.throws(
    () =>
      nearestPointOnLine(
        {
          type: "MultiLineString",
          coordinates: [
            [
              [0, 0],
              [1, 0],
            ],
            [[5, 5]],
          ],
        } as unknown as LinesArg,
        [0, 0]
      ),
    "MultiLineString with 1-vertex member throws"
  );
  t.throws(
    () =>
      nearestPointOnLine(
        {
          type: "Feature",
          properties: {},
          geometry: null,
        } as unknown as LinesArg,
        [0, 0]
      ),
    "Feature with null geometry throws"
  );
  t.throws(
    () =>
      nearestPointOnLine(
        {
          type: "Polygon",
          coordinates: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 0],
            ],
          ],
        } as unknown as LinesArg,
        [0.5, 0.5]
      ),
    "Polygon geometry throws"
  );
  t.throws(
    () => nearestPointOnLine(point([0, 0]) as unknown as LinesArg, [0, 0]),
    "Point feature throws"
  );
  t.throws(
    () =>
      nearestPointOnLine(featureCollection([]) as unknown as LinesArg, [0, 0]),
    "empty FeatureCollection throws"
  );
  t.throws(
    () =>
      nearestPointOnLine(
        featureCollection([validLine, point([0, 0])]) as unknown as LinesArg,
        [0, 0]
      ),
    "FeatureCollection with non-line feature throws"
  );

  // Non-finite and non-numeric coordinates in inputPoint and lines must throw
  for (const badCoord of [
    [NaN, 0],
    [0, NaN],
    [Infinity, 0],
    [0, -Infinity],
    ["1", 0],
    [0, null],
  ]) {
    t.throws(
      () => nearestPointOnLine(validLine, badCoord as unknown as PtArg),
      `invalid inputPoint ${JSON.stringify(badCoord)} throws`
    );
    t.throws(
      () =>
        nearestPointOnLine(
          {
            type: "LineString",
            coordinates: [[0, 0], badCoord, [2, 0], [3, 0]],
          } as unknown as LinesArg,
          [2.5, 0]
        ),
      `invalid line coord ${JSON.stringify(badCoord)} throws`
    );
  }

  // Invalid options and units must throw even on a 1-vertex line
  for (const badOpt of [
    null,
    [],
    "meters",
    123,
    { units: "bogus" },
    { units: "" },
    { units: null },
    { units: "__proto__" },
  ]) {
    t.throws(
      () =>
        nearestPointOnLine(validLine, [0.5, 0], badOpt as unknown as OptArg),
      `invalid options ${JSON.stringify(badOpt)} throws`
    );
    t.throws(
      () =>
        nearestPointOnLine(
          { type: "LineString", coordinates: [[0, 0]] } as unknown as LinesArg,
          [0, 0],
          badOpt as unknown as OptArg
        ),
      `invalid options ${JSON.stringify(badOpt)} throws on 1-vertex line`
    );
  }

  // FeatureCollection of LineStrings resets lineDistance per feature
  const fc = featureCollection([
    lineString([
      [0, 0],
      [1, 0],
    ]),
    lineString([
      [5, 0],
      [6, 0],
    ]),
  ]);
  const fcRes = nearestPointOnLine(fc as unknown as LinesArg, [5.5, 0]);
  const seg1Len = distance([0, 0], [1, 0]);
  const halfSeg2 = distance([5, 0], [5.5, 0]);
  t.true(
    Math.abs(fcRes.properties.lineDistance - halfSeg2) < 1e-9,
    "FeatureCollection resets lineDistance for second feature"
  );
  t.true(
    Math.abs(fcRes.properties.totalDistance - (seg1Len + halfSeg2)) < 1e-9,
    "FeatureCollection accumulates totalDistance across features"
  );

  t.end();
});

test("turf-nearest-point-on-line -- NPOL-R1/R2 hybrid 3D threshold and retry-before-clamp", (t) => {
  const destFromPoint = (
    lon0: number,
    lat0: number,
    azDeg: number,
    distRad: number
  ): [number, number] => {
    const lat1 = degreesToRadians(lat0);
    const az = degreesToRadians(azDeg);
    const s1 = Math.sin(lat1);
    const c1 = Math.cos(lat1);
    const sd = Math.sin(distRad);
    const cd = Math.cos(distRad);
    const sa = Math.sin(az);
    const ca = Math.cos(az);
    const z = s1 * cd + c1 * sd * ca;
    const u = c1 * cd - s1 * sd * ca;
    const v = sd * sa;
    const r = Math.hypot(v, u);
    let lat2: number;
    if (
      Math.abs(distRad) < 0.01 &&
      cd > 0.1 &&
      u > 0.1 &&
      Math.abs(lat0) < 89
    ) {
      const rMinusU = (v * v) / (r + u);
      lat2 =
        lat0 +
        radiansToDegrees(Math.atan2(sd * ca - rMinusU * s1, cd + rMinusU * c1));
    } else {
      lat2 = radiansToDegrees(Math.atan2(z, r));
    }
    const lon2 =
      ((((lon0 + radiansToDegrees(Math.atan2(v, u)) + 180) % 360) + 360) %
        360) -
      180;
    return [lon2, lat2];
  };

  // Ordinary 7.86 m OSM segment (segMag = 1.23e-6): must snap to interior midpoint,
  // not falsely clamp to endpoint B (3.93 m jump).
  const osmA: [number, number] = [10.5, 45.0];
  const osmB: [number, number] = [10.5001, 45.0];
  const osmPt: [number, number] = [10.50005, 55.0];
  const osmLen = distance(osmA, osmB, { units: "meters" });
  const osmMinEnd = Math.min(
    distance(osmPt, osmA, { units: "meters" }),
    distance(osmPt, osmB, { units: "meters" })
  );
  const osmRes = nearestPointOnLine(lineString([osmA, osmB]), point(osmPt), {
    units: "meters",
  });
  t.equal(osmRes.properties.segmentIndex, 0, "OSM 7.86 m stays segmentIndex 0");
  t.equal(osmRes.properties.index, 0, "OSM 7.86 m stays deprecated index 0");
  t.true(
    Math.abs(osmRes.properties.totalDistance - osmLen * 0.5) < 1e-4,
    "OSM 7.86 m location matches midpoint (~3.93 m)"
  );
  t.true(
    osmRes.properties.pointDistance < osmMinEnd,
    "OSM 7.86 m interior snap is strictly closer than both endpoints"
  );

  // Continuity across legacy segMag = 1e-6 (6.36 vs 6.40 m), segMag = 2e-6
  // (12.7 vs 12.8 m), and double-cancel segMag = 1e-5 (63.6 vs 64.0 m)
  // boundaries at d = 500 km.
  for (const segLenM of [6.36, 6.4, 12.7, 12.8, 63.6, 64.0]) {
    const a = destFromPoint(10.5, 45, 217, segLenM / 2 / earthRadius);
    const b = destFromPoint(10.5, 45, 37, segLenM / 2 / earthRadius);
    const c = destFromPoint(10.5, 45, -53, 500_000 / earthRadius);
    const res = nearestPointOnLine(lineString([a, b]), point(c), {
      units: "meters",
    });
    t.equal(
      res.properties.segmentIndex,
      0,
      `continuity L=${segLenM} m keeps interior segmentIndex 0`
    );
    t.true(
      Math.abs(res.properties.totalDistance - segLenM * 0.5) < 1e-3,
      `continuity L=${segLenM} m stays within 1 mm of midpoint`
    );
  }

  // Regional 100 km query on 6.4 m segment must not false-clamp to endpoint.
  const regA = destFromPoint(10.5, 35, 270, 3.2 / earthRadius);
  const regB = destFromPoint(10.5, 35, 90, 3.2 / earthRadius);
  const regC = destFromPoint(10.5, 35, 0, 100_000 / earthRadius);
  const regRes = nearestPointOnLine(lineString([regA, regB]), point(regC), {
    units: "meters",
  });
  t.equal(regRes.properties.segmentIndex, 0, "regional 100 km segmentIndex 0");
  t.true(
    Math.abs(regRes.properties.totalDistance - 3.2) < 1e-3,
    "regional 100 km stays within 1 mm of midpoint"
  );

  // Double-cancellation cross(cross(A, B), C) near segment pole (eps = 2e-6 rad,
  // d ~= 10,007.5 km) where targetMag / segMag = 2e-6 > 1e-6 but targetMag << 1e-5.
  for (const { lat, lenM } of [
    { lat: 35, lenM: 100 },
    { lat: 45, lenM: 100 },
    { lat: 45, lenM: 1000 },
  ]) {
    const a = destFromPoint(10.5, lat, 270, lenM / 2 / earthRadius);
    const b = destFromPoint(10.5, lat, 90, lenM / 2 / earthRadius);
    const c = destFromPoint(10.5, lat, 180, Math.PI / 2 - 2e-6);
    const res = nearestPointOnLine(lineString([a, b]), point(c), {
      units: "meters",
    });
    const posErr = distance(res.geometry.coordinates, [10.5, lat], {
      units: "meters",
    });
    t.equal(
      res.properties.segmentIndex,
      0,
      `double-cancel lat=${lat} L=${lenM} m stays interior`
    );
    t.true(
      posErr < 1e-3,
      `double-cancel lat=${lat} L=${lenM} m posErr < 1 mm (got ${posErr})`
    );
  }

  // Oblique high-latitude near-pole segment (targetMag ~= 2.0e-11, previously
  // 31.67 m off the true arc in non-clamped 3D fast path).
  const hiPoleA: [number, number] = [10.499150784646531, 84.99972376024215];
  const hiPoleB: [number, number] = [10.500849308954912, 85.0002762386649];
  const hiPoleC: [number, number] = [85.55451116414531, -1.2924487843937222];
  const hiPoleExact: [number, number] = [10.500709947893778, 85.00023091349058];
  const hiPoleRes = nearestPointOnLine(
    lineString([hiPoleA, hiPoleB]),
    point(hiPoleC),
    { units: "meters" }
  );
  t.equal(
    hiPoleRes.properties.segmentIndex,
    0,
    "high-lat double-cancel stays interior"
  );
  t.true(
    distance(hiPoleRes.geometry.coordinates, hiPoleExact, { units: "meters" }) <
      1e-3,
    "high-lat double-cancel matches 70-digit exact projection within 1 mm"
  );

  // Direct 3D fast-path retry-before-clamp case (segMag = 1.26e-5 >= 1e-5,
  // targetMag = 1.24e-5 >= 1e-5): raw 3D projection exceeds distA by +0.14 um,
  // while retrying local ENU rescues the exact interior projection (~0.114 m).
  const retryA: [number, number] = [10.499905459319052, 9.99965252928049];
  const retryB: [number, number] = [10.500094540883083, 10.000347470692834];
  const retryC: [number, number] = [19.261126976973628, 7.565780484145131];
  const retryMinEnd = Math.min(
    distance(retryC, retryA, { units: "meters" }),
    distance(retryC, retryB, { units: "meters" })
  );
  const retryRes = nearestPointOnLine(
    lineString([retryA, retryB]),
    point(retryC),
    { units: "meters" }
  );
  t.equal(
    retryRes.properties.segmentIndex,
    0,
    "3D retry-before-clamp preserves interior segmentIndex 0"
  );
  t.true(
    Math.abs(retryRes.properties.totalDistance - 0.11396617744041122) < 1e-6,
    "3D retry-before-clamp recovers exact interior location (~0.114 m)"
  );
  t.true(
    retryRes.properties.pointDistance <= retryMinEnd,
    "3D retry-before-clamp preserves pointDistance <= min endpoint distance"
  );

  t.end();
});
