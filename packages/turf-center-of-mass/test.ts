import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { glob } from "glob";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import {
  Feature,
  FeatureCollection,
  Geometry,
  GeometryCollection,
  LineString,
  MultiLineString,
  MultiPoint,
  MultiPolygon,
  Point,
  Polygon,
} from "geojson";
import { centroid } from "@turf/centroid";
import { featureEach } from "@turf/meta";
import {
  point,
  lineString,
  polygon,
  multiPolygon,
  featureCollection,
} from "@turf/helpers";
import { centerOfMass } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const directories = {
  in: path.join(__dirname, "test", "in") + path.sep,
  out: path.join(__dirname, "test", "out") + path.sep,
};

const fixtures = glob.sync(directories.in + "*.geojson").map((input) => {
  const base = path.parse(input).base;
  return {
    name: path.parse(input).name,
    filename: base,
    geojson: loadJsonFileSync(input),
    out: directories.out + base,
  };
});

test("center of mass", (t) => {
  fixtures.forEach((fixture) => {
    const name = fixture.name;
    const out = fixture.out;
    const geojson = fixture.geojson;
    const centered = centerOfMass(geojson, { "marker-symbol": "circle" });
    const result = featureCollection([centered]);
    featureEach(geojson, (feature) => result.features.push(feature));

    if (process.env.REGEN) writeJsonFileSync(out, result);
    t.deepEqual(result, loadJsonFileSync(out), name);
  });
  t.end();
});

test("center of mass -- Geometry Support", (t) => {
  const line = lineString([
    [0, 0],
    [1, 1],
  ]);
  const poly = polygon([
    [
      [0, 0],
      [3, 3],
      [-5, -5],
      [0, 0],
    ],
  ]);

  t.deepEqual(
    centerOfMass(poly.geometry),
    centerOfMass(poly),
    "polygon geometry/feature should be equal"
  );
  t.deepEqual(
    centerOfMass(line.geometry),
    centerOfMass(line),
    "lineString geometry/feature should be equal"
  );
  t.end();
});

test("center of mass -- no area", (t) => {
  const poly = polygon([
    [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ],
  ]);
  const pt = centerOfMass(poly);
  t.deepEqual(pt, point([0, 0]), "polygon has no area");
  t.end();
});

test("center of mass -- point", (t) => {
  const p = point([0, 0]);
  const pt = centerOfMass(p);
  t.deepEqual(pt, point([0, 0]), "point returns pt");
  t.end();
});

test("center of mass -- point geom", (t) => {
  const geomPoint = { type: "Point", coordinates: [0, 0] };
  const pt = centerOfMass(geomPoint);
  t.deepEqual(pt, point([0, 0]), "point geom returns pt");
  t.end();
});

test("center of mass -- properties", (t) => {
  const line = lineString([
    [0, 0],
    [1, 1],
  ]);
  const pt = centerOfMass(line, { properties: { foo: "bar" } });
  t.equal(pt.properties.foo, "bar", "translate properties");
  t.end();
});

test("center of mass -- holed polygons (rotated start, eccentric, same-winding, multi-hole, oversized hole)", (t) => {
  // 1. Symmetric centered RFC 7946 hole with rotated start vertex [3, 7]
  //    Exact centroid = [5, 5] (avoids phantom bridge edge from flattened rings)
  const centeredRotated = polygon([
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
      [3, 3],
      [3, 7],
    ],
  ]);
  const [cx1, cy1] = centerOfMass(centeredRotated).geometry.coordinates;
  t.true(
    Math.abs(cx1 - 5) < 1e-9 && Math.abs(cy1 - 5) < 1e-9,
    `symmetric centered RFC 7946 hole with rotated start vertex -> [5, 5] (got [${cx1}, ${cy1}])`
  );

  // 2. Eccentric hole (RFC 7946 CW): outer [0..10]^2 (area 100, c=[5,5]), hole [5..9]x[1..9] (area 32, c=[7,5])
  //    Exact 2D area centroid = [(100*5 - 32*7)/68, 5] = [69/17, 5]
  const expectedEccX = 69 / 17;
  const eccentricCw = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [5, 1],
      [5, 9],
      [9, 9],
      [9, 1],
      [5, 1],
    ],
  ]);
  const [cx2, cy2] = centerOfMass(eccentricCw).geometry.coordinates;
  t.true(
    Math.abs(cx2 - expectedEccX) < 1e-9 && Math.abs(cy2 - 5) < 1e-9,
    `eccentric hole (CW) -> [69/17, 5] (got [${cx2}, ${cy2}])`
  );

  // 3. Same eccentric hole with same winding (CCW outer + CCW hole): must still subtract hole
  const eccentricCcw = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [5, 1],
      [9, 1],
      [9, 9],
      [5, 9],
      [5, 1],
    ],
  ]);
  const [cx3, cy3] = centerOfMass(eccentricCcw).geometry.coordinates;
  t.true(
    Math.abs(cx3 - expectedEccX) < 1e-9 && Math.abs(cy3 - 5) < 1e-9,
    `eccentric hole (same-winding CCW) -> [69/17, 5] (got [${cx3}, ${cy3}])`
  );

  // 4. Multi-hole polygon (3 asymmetric holes; verified via Shapely 2.2 / GEOS 3.14.1)
  //    Net area = 101; exact centroid = [540.5/101, 632.5/101]
  const multiHole = polygon([
    [
      [0, 0],
      [12, 0],
      [12, 12],
      [0, 12],
      [0, 0],
    ],
    [
      [1, 1],
      [1, 5],
      [3, 5],
      [3, 1],
      [1, 1],
    ],
    [
      [6, 1],
      [6, 4],
      [11, 4],
      [11, 1],
      [6, 1],
    ],
    [
      [7, 6],
      [7, 11],
      [11, 11],
      [11, 6],
      [7, 6],
    ],
  ]);
  const [cx4, cy4] = centerOfMass(multiHole).geometry.coordinates;
  t.true(
    Math.abs(cx4 - 540.5 / 101) < 1e-9 && Math.abs(cy4 - 632.5 / 101) < 1e-9,
    `multi-hole 3 asymmetric polygon -> [540.5/101, 632.5/101] (got [${cx4}, ${cy4}])`
  );

  // 5. Remaining winding combinations (CW outer + CW hole, CW outer + CCW hole)
  const cwOuter = [
    [0, 0],
    [0, 10],
    [10, 10],
    [10, 0],
    [0, 0],
  ];
  const cwHole = [
    [5, 1],
    [5, 9],
    [9, 9],
    [9, 1],
    [5, 1],
  ];
  const ccwHole = [
    [5, 1],
    [9, 1],
    [9, 9],
    [5, 9],
    [5, 1],
  ];
  const [cxCwCw, cyCwCw] = centerOfMass(polygon([cwOuter, cwHole])).geometry
    .coordinates;
  t.true(
    Math.abs(cxCwCw - expectedEccX) < 1e-9 && Math.abs(cyCwCw - 5) < 1e-9,
    `eccentric hole (CW outer + CW hole) -> [69/17, 5] (got [${cxCwCw}, ${cyCwCw}])`
  );
  const [cxCwCcw, cyCwCcw] = centerOfMass(polygon([cwOuter, ccwHole])).geometry
    .coordinates;
  t.true(
    Math.abs(cxCwCcw - expectedEccX) < 1e-9 && Math.abs(cyCwCcw - 5) < 1e-9,
    `eccentric hole (CW outer + CCW hole) -> [69/17, 5] (got [${cxCwCcw}, ${cyCwCcw}])`
  );

  // 6. Oversized hole (netArea <= 0) falls back precisely to symmetric centroid [5, 5]
  const oversizedHole = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [-2, -2],
      [-2, 12],
      [12, 12],
      [12, -2],
      [-2, -2],
    ],
  ]);
  const [ox, oy] = centerOfMass(oversizedHole).geometry.coordinates;
  t.true(
    Math.abs(ox - 5) < 1e-9 && Math.abs(oy - 5) < 1e-9,
    `oversized hole (netArea <= 0) falls back to symmetric centroid [5, 5] (got [${ox}, ${oy}])`
  );

  // 7. Coincident rotated non-axis-aligned hole & 100%-tiled dual holes (guards float cancellation blowup)
  const coincidentRotated = polygon([
    [
      [0.1, 0.2],
      [10.3, 0.7],
      [5.9, 8.3],
      [0.1, 0.2],
    ],
    [
      [10.3, 0.7],
      [5.9, 8.3],
      [0.1, 0.2],
      [10.3, 0.7],
    ],
  ]);
  const [rx, ry] = centerOfMass(coincidentRotated).geometry.coordinates;
  const [expRx, expRy] = centroid(coincidentRotated).geometry.coordinates;
  t.true(
    Math.abs(rx - expRx) < 1e-9 && Math.abs(ry - expRy) < 1e-9,
    `coincident rotated hole falls back to centroid [${expRx}, ${expRy}] without denominator blowup (got [${rx}, ${ry}])`
  );

  const tiledDualHole = polygon([
    [
      [0.1, 0.2],
      [10.3, 0.7],
      [9.8, 8.3],
      [0.4, 7.9],
      [0.1, 0.2],
    ],
    [
      [0.1, 0.2],
      [10.3, 0.7],
      [9.8, 8.3],
      [0.1, 0.2],
    ],
    [
      [0.1, 0.2],
      [9.8, 8.3],
      [0.4, 7.9],
      [0.1, 0.2],
    ],
  ]);
  const [tx, ty] = centerOfMass(tiledDualHole).geometry.coordinates;
  const [expTx, expTy] = centroid(tiledDualHole).geometry.coordinates;
  t.true(
    Math.abs(tx - expTx) < 1e-9 && Math.abs(ty - expTy) < 1e-9,
    `100%-tiled dual holes fall back to centroid [${expTx}, ${expTy}] without denominator blowup (got [${tx}, ${ty}])`
  );

  // 8. Holed polygon preserves options.properties
  const withProps = centerOfMass(eccentricCw, { properties: { id: 1 } });
  t.deepEqual(
    withProps.properties,
    { id: 1 },
    "holed polygon forwards options.properties to result Point"
  );

  // 9. Unclosed holed polygon (outer and hole omit closing vertex) still yields exact [69/17, 5]
  const unclosedHoled: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
      [
        [5, 1],
        [5, 9],
        [9, 9],
        [9, 1],
      ],
    ],
  };
  const [ux, uy] = centerOfMass(unclosedHoled).geometry.coordinates;
  t.true(
    Math.abs(ux - expectedEccX) < 1e-9 && Math.abs(uy - 5) < 1e-9,
    `unclosed holed polygon yields exact [69/17, 5] (got [${ux}, ${uy}])`
  );

  t.end();
});

test("center of mass -- MultiPolygon area-weighted islands, micro-scale neutralization, zero-area members, and empty/null guards", (t) => {
  // 1. Far-apart unequal-area solid islands:
  //    [0..10]^2 (area 100, c=[5,5]) + [100..101]x[0..1] (area 1, c=[100.5,0.5]) -> [600.5/101, 500.5/101]
  const farIslands = multiPolygon([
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
        [100, 0],
        [101, 0],
        [101, 1],
        [100, 1],
        [100, 0],
      ],
    ],
  ]);
  const [fx, fy] = centerOfMass(farIslands).geometry.coordinates;
  t.true(
    Math.abs(fx - 600.5 / 101) < 1e-9 && Math.abs(fy - 500.5 / 101) < 1e-9,
    `far-apart unequal-area islands -> [600.5/101, 500.5/101] (got [${fx}, ${fy}])`
  );

  // 2. Unequal-mass holed MultiPolygon -> exact [251/46, 227/46]
  const unequalHoledMp = multiPolygon([
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [5, 1],
        [5, 9],
        [9, 9],
        [9, 1],
        [5, 1],
      ],
    ],
    [
      [
        [100, 0],
        [101, 0],
        [101, 1],
        [100, 1],
        [100, 0],
      ],
    ],
  ]);
  const [mpx, mpy] = centerOfMass(unequalHoledMp).geometry.coordinates;
  t.true(
    Math.abs(mpx - 251 / 46) < 1e-9 && Math.abs(mpy - 227 / 46) < 1e-9,
    `unequal-mass holed MultiPolygon -> [251/46, 227/46] (got [${mpx}, ${mpy}])`
  );

  // 3. 200-deg separated 1e-5 deg micro twin islands (guards double local neutralization)
  //    Island A: [-100, 0] width 1e-5 height 1e-5 (area 1e-10, c=[-100+5e-6, 5e-6])
  //    Island B: [ 100, 0] width 2e-5 height 1e-5 (area 2e-10, c=[ 100+1e-5, 5e-6])
  //    Exact area-weighted centroid = [(100 + 2.5e-5) / 3, 5e-6]
  const microIslands = multiPolygon([
    [
      [
        [-100, 0],
        [-100 + 1e-5, 0],
        [-100 + 1e-5, 1e-5],
        [-100, 1e-5],
        [-100, 0],
      ],
    ],
    [
      [
        [100, 0],
        [100 + 2e-5, 0],
        [100 + 2e-5, 1e-5],
        [100, 1e-5],
        [100, 0],
      ],
    ],
  ]);
  const [mx, my] = centerOfMass(microIslands).geometry.coordinates;
  const expectedMicroX = (100 + 2.5e-5) / 3;
  t.true(
    Math.abs(mx - expectedMicroX) < 1e-9 && Math.abs(my - 5e-6) < 1e-9,
    `200-deg separated 1e-5 deg twin islands avoid cancellation -> [${expectedMicroX}, 5e-6] (got [${mx}, ${my}])`
  );

  // 4. MultiPolygon with zero-area (coincident-hole) member + positive member ignores zero-area member
  const mpWithZeroMember = multiPolygon([
    [
      [
        [0.1, 0.2],
        [10.3, 0.7],
        [5.9, 8.3],
        [0.1, 0.2],
      ],
      [
        [10.3, 0.7],
        [5.9, 8.3],
        [0.1, 0.2],
        [10.3, 0.7],
      ],
    ],
    [
      [
        [20, 2],
        [24, 2],
        [24, 6],
        [20, 6],
        [20, 2],
      ],
    ],
  ]);
  const [zx, zy] = centerOfMass(mpWithZeroMember).geometry.coordinates;
  t.true(
    Math.abs(zx - 22) < 1e-9 && Math.abs(zy - 4) < 1e-9,
    `MultiPolygon ignores zero-area coincident-hole member and returns [22, 4] (got [${zx}, ${zy}])`
  );

  // 5. All-zero-area MultiPolygon falls back safely to finite centroid without NaN
  const mpAllZero = multiPolygon([
    [
      [
        [0, 0],
        [2, 0],
        [2, 2],
        [0, 2],
        [0, 0],
      ],
      [
        [2, 0],
        [2, 2],
        [0, 2],
        [0, 0],
        [2, 0],
      ],
    ],
    [
      [
        [10, 0],
        [12, 0],
        [12, 2],
        [10, 2],
        [10, 0],
      ],
      [
        [12, 0],
        [12, 2],
        [10, 2],
        [10, 0],
        [12, 0],
      ],
    ],
  ]);
  const [azx, azy] = centerOfMass(mpAllZero).geometry.coordinates;
  t.true(
    Math.abs(azx - 6) < 1e-9 && Math.abs(azy - 1) < 1e-9,
    `all-zero-area MultiPolygon falls back to centroid [6, 1] (got [${azx}, ${azy}])`
  );

  // 6. MultiPolygon preserves options.properties
  const mpWithProps = centerOfMass(farIslands, {
    properties: { label: "mp" },
  });
  t.deepEqual(
    mpWithProps.properties,
    { label: "mp" },
    "MultiPolygon forwards options.properties to result Point"
  );

  // 7. Empty Polygon, empty-ring Polygon, empty MultiPolygon, and Feature(null)
  //    must throw a clean domain Error (never TypeError, never [NaN, NaN])
  const assertCleanDomainError = (fn: () => unknown, label: string) => {
    try {
      fn();
      t.fail(`${label} should throw an Error`);
    } catch (err) {
      t.true(
        err instanceof Error && !(err instanceof TypeError),
        `${label} throws clean domain Error (not TypeError): ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };
  const emptyPoly: Polygon = { type: "Polygon", coordinates: [] };
  const emptyRingPoly: Polygon = { type: "Polygon", coordinates: [[]] };
  const emptyMp: MultiPolygon = { type: "MultiPolygon", coordinates: [] };
  const nullFeat: Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  assertCleanDomainError(() => centerOfMass(emptyPoly), "empty Polygon");
  assertCleanDomainError(
    () => centerOfMass(emptyRingPoly),
    "empty-ring Polygon"
  );
  assertCleanDomainError(() => centerOfMass(emptyMp), "empty MultiPolygon");
  assertCleanDomainError(() => centerOfMass(nullFeat), "Feature(null)");

  t.end();
});

test("center-of-mass -- #5B empty collections/geometries and collinear single-ring polygon fallback", (t) => {
  const assertEmptyInputError = (fn: () => unknown, label: string) => {
    try {
      fn();
      t.fail(
        `${label} should throw domain Error instead of returning [NaN, NaN]`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      t.true(
        err instanceof Error &&
          !(err instanceof TypeError) &&
          /at least one coordinate|valid geometry/i.test(msg),
        `${label} throws explicit empty-input domain Error (not leaky NaN/TypeError): ${msg}`
      );
    }
  };

  // #5B: Empty collections/geometries must throw explicit empty-input domain Error
  // (never leak 0/0 into centroid -> point([NaN, NaN]))
  const emptyFc: FeatureCollection = {
    type: "FeatureCollection",
    features: [],
  };
  const fcWithNull: FeatureCollection<null> = {
    type: "FeatureCollection",
    features: [{ type: "Feature", properties: {}, geometry: null }],
  };
  const emptyPt: Point = { type: "Point", coordinates: [] };
  const emptyLine: LineString = { type: "LineString", coordinates: [] };
  const emptyMls: MultiLineString = {
    type: "MultiLineString",
    coordinates: [[]],
  };
  const emptyMpt: MultiPoint = { type: "MultiPoint", coordinates: [] };
  const emptyGc: GeometryCollection = {
    type: "GeometryCollection",
    geometries: [],
  };
  const nestedEmptyGc: GeometryCollection = {
    type: "GeometryCollection",
    geometries: [{ type: "GeometryCollection", geometries: [] }],
  };

  assertEmptyInputError(() => centerOfMass(emptyFc), "FeatureCollection([])");
  assertEmptyInputError(
    () => centerOfMass(fcWithNull),
    "FeatureCollection([Feature(null)])"
  );
  assertEmptyInputError(() => centerOfMass(emptyPt), "Point([])");
  assertEmptyInputError(() => centerOfMass(emptyLine), "LineString([])");
  assertEmptyInputError(() => centerOfMass(emptyMls), "MultiLineString([[]])");
  assertEmptyInputError(() => centerOfMass(emptyMpt), "MultiPoint([])");
  assertEmptyInputError(() => centerOfMass(emptyGc), "GeometryCollection([])");
  assertEmptyInputError(
    () => centerOfMass(nestedEmptyGc),
    "GeometryCollection([GeometryCollection([])])"
  );

  // Collinear diagonal single-ring polygon: exact area is 0, IEEE-754 dust must not cause 0/0 drift
  const collinearDiag = polygon([
    [
      [0.1, 0.2],
      [3.4, 1.3],
      [10.0, 3.5],
      [6.7, 2.4],
      [0.1, 0.2],
    ],
  ]);
  const expectedCentroid = centroid(collinearDiag).geometry.coordinates;
  const com = centerOfMass(collinearDiag).geometry.coordinates;
  t.true(
    Math.abs(com[0] - expectedCentroid[0]) < 1e-12 &&
      Math.abs(com[1] - expectedCentroid[1]) < 1e-12,
    `collinear diagonal single-ring polygon falls back cleanly to centroid (${JSON.stringify(com)} vs ${JSON.stringify(expectedCentroid)})`
  );

  // Non-regression locks: valid thin non-zero-area needle single-ring polygons must NOT
  // falsely fall back to vertex centroid (clustered vertices separate centroid ~3.58 from area COM 20/3)
  const axisNeedle = polygon([
    [
      [0, 0],
      [0.25, 0],
      [0.5, 0],
      [0.75, 0],
      [10, 0],
      [10, 1e-6],
      [0, 0],
    ],
  ]);
  const [anx, anyY] = centerOfMass(axisNeedle).geometry.coordinates;
  t.true(
    Math.abs(anx - 20 / 3) < 1e-9 && Math.abs(anyY - 1e-6 / 3) < 1e-9,
    `regression lock: thin 10x1e-6 axis-aligned needle computes exact area COM [20/3, 1e-6/3] (got [${anx}, ${anyY}])`
  );

  const diagNeedle = polygon([
    [
      [0, 0],
      [0.25, 0.25],
      [0.5, 0.5],
      [0.75, 0.75],
      [10, 10],
      [10, 10 + 1e-5],
      [0, 0],
    ],
  ]);
  const [dnx, dny] = centerOfMass(diagNeedle).geometry.coordinates;
  t.true(
    Math.abs(dnx - 20 / 3) < 1e-9 && Math.abs(dny - (20 + 1e-5) / 3) < 1e-9,
    `regression lock: thin 10x1e-5 diagonal needle computes exact area COM [20/3, (20+1e-5)/3] (got [${dnx}, ${dny}])`
  );

  // Red-team edge cases: mixed empty Point, 1-position rings, collinear hole, and unknown geometry type
  const mixedEmptyPtFc: FeatureCollection = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Point", coordinates: [] },
      },
      point([1, 2]),
    ],
  };
  t.deepEqual(
    centerOfMass(mixedEmptyPtFc).geometry.coordinates,
    [1, 2],
    "mixed FeatureCollection([Point([]), Point([1, 2])]) ignores empty Point and returns [1, 2]"
  );

  const singlePosPoly: Polygon = {
    type: "Polygon",
    coordinates: [[[1, 2]]],
  };
  const [sp1x, sp1y] = centerOfMass(singlePosPoly).geometry.coordinates;
  t.true(
    Number.isFinite(sp1x) && Number.isFinite(sp1y) && sp1x === 1 && sp1y === 2,
    `1-position Polygon returns finite [1, 2] without NaN leak (got [${sp1x}, ${sp1y}])`
  );

  const singlePosMp: MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [[[[1, 2]]]],
  };
  const [smp1x, smp1y] = centerOfMass(singlePosMp).geometry.coordinates;
  t.true(
    Number.isFinite(smp1x) &&
      Number.isFinite(smp1y) &&
      smp1x === 1 &&
      smp1y === 2,
    `1-position MultiPolygon returns finite [1, 2] without NaN leak (got [${smp1x}, ${smp1y}])`
  );

  const polyWithCollinearHole = polygon([
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [1, 1],
      [4, 2],
      [7, 3],
      [1, 1],
    ],
  ]);
  const [chx, chy] = centerOfMass(polyWithCollinearHole).geometry.coordinates;
  t.true(
    Math.abs(chx - 5) < 1e-12 && Math.abs(chy - 5) < 1e-12,
    `Polygon with collinear slanted degenerate hole returns exact [5, 5] (got [${chx}, ${chy}])`
  );

  const unknownGeom = {
    type: "Unknown",
    coordinates: [1, 2],
  } as unknown as Geometry;
  t.throws(
    () => centerOfMass(unknownGeom),
    /Unknown Geometry Type/i,
    "unknown geometry type preserves 'Unknown Geometry Type' error contract"
  );

  t.end();
});
