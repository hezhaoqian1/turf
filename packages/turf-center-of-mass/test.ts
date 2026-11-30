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

test("center-of-mass -- eccentric micro-hole precision and thin 45-degree wedge non-collinearity", (t) => {
  const outer100 = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
    [0, 0],
  ];
  const regularRing = (
    cx: number,
    cy: number,
    r: number,
    n: number,
    cw: boolean
  ): number[][] => {
    const ring: number[][] = [];
    for (let i = 0; i < n; i++) {
      const angle = (cw ? -1 : 1) * ((2 * Math.PI * i) / n);
      ring.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)]);
    }
    ring.push([ring[0][0], ring[0][1]]);
    return ring;
  };

  // 1. [0,100]^2 MultiPolygon & Polygon with eccentric 128-gon lake hole at (90, 90), r = 0.0005 deg
  const lakeRadius = 0.0005;
  const lakeSides = 128;
  const lakeHoleCw = regularRing(90, 90, lakeRadius, lakeSides, true);
  const lakeHoleCcw = regularRing(90, 90, lakeRadius, lakeSides, false);
  const lakeArea =
    0.5 *
    lakeSides *
    lakeRadius *
    lakeRadius *
    Math.sin((2 * Math.PI) / lakeSides);
  const expectedLakeCoord = (10000 * 50 - lakeArea * 90) / (10000 - lakeArea);

  const mpLakeCw = multiPolygon([[outer100, lakeHoleCw]]);
  const [mpLx, mpLy] = centerOfMass(mpLakeCw).geometry.coordinates;
  t.true(
    Math.abs(mpLx - 50) > 1e-9 &&
      Math.abs(mpLy - 50) > 1e-9 &&
      Math.abs(mpLx - expectedLakeCoord) < 1e-12 &&
      Math.abs(mpLy - expectedLakeCoord) < 1e-12,
    `MultiPolygon with eccentric (90,90) r=0.0005 128-gon lake hole shifts precisely from [50,50] to [${expectedLakeCoord}, ${expectedLakeCoord}] (got [${mpLx}, ${mpLy}])`
  );

  const polyLakeCw = polygon([outer100, lakeHoleCw]);
  const [pLx, pLy] = centerOfMass(polyLakeCw).geometry.coordinates;
  t.true(
    Math.abs(pLx - 50) > 1e-9 &&
      Math.abs(pLy - 50) > 1e-9 &&
      Math.abs(pLx - expectedLakeCoord) < 1e-12 &&
      Math.abs(pLy - expectedLakeCoord) < 1e-12,
    `Polygon with eccentric (90,90) r=0.0005 128-gon lake hole shifts precisely from [50,50] to [${expectedLakeCoord}, ${expectedLakeCoord}] (got [${pLx}, ${pLy}])`
  );

  // 2. Polygon with 2 holes: dense large hole at (10,10) + eccentric small lake hole at (90,90)
  //    Dense large hole pulls vertex centroid near (11,11), ~79 deg from the (90,90) hole,
  //    reproducing the silent-drop bug on Polygon as well as MultiPolygon without local hole origin.
  const largeHoleRadius = 5;
  const largeHoleSides = 8192;
  const largeHoleAt10 = regularRing(
    10,
    10,
    largeHoleRadius,
    largeHoleSides,
    true
  );
  const largeHoleArea =
    0.5 *
    largeHoleSides *
    largeHoleRadius *
    largeHoleRadius *
    Math.sin((2 * Math.PI) / largeHoleSides);
  const noSmallCoord =
    (10000 * 50 - largeHoleArea * 10) / (10000 - largeHoleArea);
  const expectedTwoHoleCoord =
    (10000 * 50 - largeHoleArea * 10 - lakeArea * 90) /
    (10000 - largeHoleArea - lakeArea);
  const twoHolePoly = polygon([outer100, largeHoleAt10, lakeHoleCw]);
  const [thx, thy] = centerOfMass(twoHolePoly).geometry.coordinates;
  t.true(
    Math.abs(thx - noSmallCoord) > 1e-9 &&
      Math.abs(thy - noSmallCoord) > 1e-9 &&
      Math.abs(thx - expectedTwoHoleCoord) < 1e-12 &&
      Math.abs(thy - expectedTwoHoleCoord) < 1e-12,
    `Polygon with large hole at (10,10) + eccentric small hole at (90,90) preserves exact small-hole contribution [${expectedTwoHoleCoord}, ${expectedTwoHoleCoord}] (got [${thx}, ${thy}])`
  );

  // 3. Valid 4-vertex 45-degree thin wedge (h = 1e-11) must compute area COM near [200/3, 200/3], never fall back to [74.75, 74.75]
  const h = 1e-11;
  const thinWedge = polygon([
    [
      [0, 0],
      [99 - h, 99 + h],
      [100 - h, 100 + h],
      [100 + h, 100 - h],
      [0, 0],
    ],
  ]);
  const [wx, wy] = centerOfMass(thinWedge).geometry.coordinates;
  t.true(
    Math.abs(wx - 200 / 3) < 1e-2 && Math.abs(wy - 200 / 3) < 1e-2,
    `4-vertex 45-degree thin wedge (h=1e-11) computes area COM near [200/3, 200/3] (got [${wx}, ${wy}])`
  );

  // 4. Non-regression locks: collinear slanted polygon & reversed-winding (CW vs CCW) eccentric hole parity
  const slantedCollinear = polygon([
    [
      [0.3, 0.7],
      [30.3, 10.7],
      [90.3, 30.7],
      [60.3, 20.7],
      [0.3, 0.7],
    ],
  ]);
  const [scx, scy] = centerOfMass(slantedCollinear).geometry.coordinates;
  const [expScx, expScy] = centroid(slantedCollinear).geometry.coordinates;
  t.true(
    Math.abs(scx - expScx) < 1e-12 && Math.abs(scy - expScy) < 1e-12,
    `non-regression lock: slanted collinear polygon falls back cleanly to centroid [${expScx}, ${expScy}] (got [${scx}, ${scy}])`
  );

  const [mpCcwX, mpCcwY] = centerOfMass(multiPolygon([[outer100, lakeHoleCcw]]))
    .geometry.coordinates;
  t.true(
    Math.abs(mpCcwX - mpLx) < 1e-12 &&
      Math.abs(mpCcwY - mpLy) < 1e-12 &&
      Math.abs(mpCcwX - expectedLakeCoord) < 1e-12 &&
      Math.abs(mpCcwY - expectedLakeCoord) < 1e-12,
    `non-regression lock: MultiPolygon CW vs CCW eccentric lake hole agree (CW=[${mpLx}, ${mpLy}], CCW=[${mpCcwX}, ${mpCcwY}])`
  );

  const [pCcwX, pCcwY] = centerOfMass(polygon([outer100, lakeHoleCcw])).geometry
    .coordinates;
  t.true(
    Math.abs(pCcwX - pLx) < 1e-12 &&
      Math.abs(pCcwY - pLy) < 1e-12 &&
      Math.abs(pCcwX - expectedLakeCoord) < 1e-12 &&
      Math.abs(pCcwY - expectedLakeCoord) < 1e-12,
    `non-regression lock: Polygon CW vs CCW eccentric lake hole agree (CW=[${pLx}, ${pLy}], CCW=[${pCcwX}, ${pCcwY}])`
  );

  t.end();
});

test("center-of-mass -- WGS84 decimal collinear polygons and holes", (t) => {
  const sf5Ring = [
    [-122.44, 37.75],
    [-122.43, 37.76],
    [-122.42, 37.77],
    [-122.41, 37.78],
    [-122.4, 37.79],
    [-122.44, 37.75],
  ];
  const sf5 = polygon([sf5Ring]);
  const sfRes = centerOfMass(sf5);
  const [sfx, sfy] = sfRes.geometry.coordinates;
  t.true(
    sfx >= -122.44 &&
      sfx <= -122.4 &&
      sfy >= 37.75 &&
      sfy <= 37.79 &&
      Math.abs(sfx - -122.42) < 1e-12 &&
      Math.abs(sfy - 37.77) < 1e-12,
    `SF 5-vertex 45-degree collinear polygon falls back to [-122.42, 37.77] within BBox (got [${sfx}, ${sfy}])`
  );
  t.deepEqual(
    sfRes,
    centroid(sf5),
    "SF 5-vertex collinear polygon matches centroid exactly"
  );

  const tokyo8Ring: number[][] = [];
  for (let k = 0; k <= 7; k++) {
    tokyo8Ring.push([139.69 + 0.001 * k, 35.68 + 0.007 * k]);
  }
  tokyo8Ring.push([tokyo8Ring[0][0], tokyo8Ring[0][1]]);
  const tokyo8 = polygon([tokyo8Ring]);
  const tokyoRes = centerOfMass(tokyo8);
  const [tkx, tky] = tokyoRes.geometry.coordinates;
  t.true(
    tkx >= 139.69 &&
      tkx <= 139.697 &&
      tky >= 35.68 &&
      tky <= 35.729 &&
      Math.abs(tkx - 139.6935) < 1e-12 &&
      Math.abs(tky - 35.7045) < 1e-12,
    `Tokyo 8-vertex 1:7 collinear polygon falls back to [139.6935, 35.7045] within BBox (got [${tkx}, ${tky}])`
  );
  t.deepEqual(
    tokyoRes,
    centroid(tokyo8),
    "Tokyo 8-vertex collinear polygon matches centroid exactly"
  );

  const translatedRing = [
    [100.1, 40.2],
    [100.4, 40.3],
    [100.7, 40.4],
    [101.0, 40.5],
    [100.1, 40.2],
  ];
  const translated = polygon([translatedRing]);
  const transRes = centerOfMass(translated);
  const [trx, tryCoord] = transRes.geometry.coordinates;
  t.true(
    trx >= 100.1 &&
      trx <= 101.0 &&
      tryCoord >= 40.2 &&
      tryCoord <= 40.5 &&
      Math.abs(trx - 100.55) < 1e-12 &&
      Math.abs(tryCoord - 40.35) < 1e-12,
    `Translated [100.1,40.2]..[101.0,40.5] collinear polygon falls back to [100.55, 40.35] (got [${trx}, ${tryCoord}])`
  );
  t.deepEqual(
    transRes,
    centroid(translated),
    "Translated collinear polygon matches centroid exactly"
  );

  const outerSfRect = [
    [-123, 37],
    [-122, 37],
    [-122, 38],
    [-123, 38],
    [-123, 37],
  ];
  const outerOnly = centerOfMass(polygon([outerSfRect]));
  const [ox, oy] = outerOnly.geometry.coordinates;
  const [hx, hy] = centerOfMass(polygon([outerSfRect, sf5Ring])).geometry
    .coordinates;
  t.true(
    Math.abs(hx - -122.5) < 1e-12 &&
      Math.abs(hy - 37.5) < 1e-12 &&
      Math.abs(hx - ox) < 1e-12 &&
      Math.abs(hy - oy) < 1e-12,
    `SF collinear hole inside large rectangle is ignored with unchanged COM [-122.5, 37.5] (got [${hx}, ${hy}])`
  );

  const allCollinearMp = multiPolygon([[tokyo8Ring], [sf5Ring]]);
  t.deepEqual(
    centerOfMass(allCollinearMp),
    centroid(allCollinearMp),
    "All-collinear multiPolygon([[tokyo8], [sf5]]) falls back to centroid"
  );

  t.end();
});

test("center-of-mass -- reject non-finite ±Infinity/NaN coordinates and bound near-100% hole cancellation", (t) => {
  const assertFiniteError = (fn: () => unknown, label: string) => {
    try {
      fn();
      t.fail(`${label} should throw clean domain Error`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      t.true(
        err instanceof Error &&
          !(err instanceof TypeError) &&
          /finite/i.test(msg),
        `${label} throws clean domain Error (not TypeError): ${msg}`
      );
    }
  };

  assertFiniteError(
    () => centerOfMass(point([Number.POSITIVE_INFINITY, 0])),
    "Point([Infinity, 0])"
  );
  assertFiniteError(
    () => centerOfMass(point([Number.NEGATIVE_INFINITY, 0])),
    "Point([-Infinity, 0])"
  );
  assertFiniteError(
    () => centerOfMass({ type: "Point", coordinates: [Number.NaN, 0] }),
    "Point([NaN, 0])"
  );
  assertFiniteError(
    () => centerOfMass(point([1, 2, Number.POSITIVE_INFINITY])),
    "Point([1, 2, Infinity])"
  );
  assertFiniteError(
    () =>
      centerOfMass(
        lineString([
          [0, 0],
          [Number.POSITIVE_INFINITY, 0],
        ])
      ),
    "LineString with Infinity"
  );
  assertFiniteError(
    () =>
      centerOfMass(
        polygon([
          [
            [0, 0],
            [1, 0],
            [Number.POSITIVE_INFINITY, 1],
            [0, 0],
          ],
        ])
      ),
    "Polygon with Infinity"
  );
  assertFiniteError(
    () =>
      centerOfMass(
        polygon([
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
            [Number.NEGATIVE_INFINITY, 5],
            [1, 1],
          ],
        ])
      ),
    "Polygon with -Infinity in hole"
  );
  assertFiniteError(
    () =>
      centerOfMass(
        multiPolygon([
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
              [Number.POSITIVE_INFINITY, 0],
              [1, 0],
              [1, 1],
              [Number.POSITIVE_INFINITY, 0],
            ],
          ],
        ])
      ),
    "MultiPolygon with valid member + Infinity member"
  );
  assertFiniteError(
    () =>
      centerOfMass(
        featureCollection([point([Number.POSITIVE_INFINITY, 0]), point([1, 2])])
      ),
    "FeatureCollection with Infinity point + valid point"
  );
  assertFiniteError(
    () =>
      centerOfMass({
        type: "Point",
        coordinates: [1, 2, 3, Number.POSITIVE_INFINITY],
      }),
    "4D Point([1, 2, 3, Infinity])"
  );
  assertFiniteError(
    () =>
      centerOfMass({
        type: "MultiPoint",
        coordinates: [
          [null as unknown as number, null as unknown as number, Infinity],
          [1, 2],
        ],
      }),
    "Malformed MultiPoint with non-finite z"
  );

  // Near-100% hole slivers (eps=1e-7..1e-12) must compute exact strip COM without cancellation overshoot or false fallback
  for (const eps of [1e-7, 1e-8, 1e-9, 1e-10, 1e-11, 1e-12]) {
    const nearFullHole = polygon([
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [0, 0],
        [0, 10],
        [10 - eps, 10],
        [10 - eps, 0],
        [0, 0],
      ],
    ]);
    const [sx, sy] = centerOfMass(nearFullHole).geometry.coordinates;
    const expectedX = 10 - eps / 2;
    t.true(
      Math.abs(sx - expectedX) < 1e-12 && Math.abs(sy - 5) < 1e-12,
      `near-100% hole sliver (eps=${eps}) matches exact strip COM [${expectedX}, 5] (got [${sx}, ${sy}])`
    );
    const [mx, my] = centerOfMass(
      multiPolygon([nearFullHole.geometry.coordinates])
    ).geometry.coordinates;
    t.true(
      Math.abs(mx - sx) < 1e-12 && Math.abs(my - sy) < 1e-12,
      `Polygon/MultiPolygon parity on thin-strip sliver (eps=${eps})`
    );
  }

  // Below COLLINEAR_EPS (eps=1e-13, 1e-14) falls back cleanly inside outer bbox [0, 10]^2
  for (const eps of [1e-13, 1e-14]) {
    const nearFullHole = polygon([
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [0, 0],
        [0, 10],
        [10 - eps, 10],
        [10 - eps, 0],
        [0, 0],
      ],
    ]);
    const [sx, sy] = centerOfMass(nearFullHole).geometry.coordinates;
    t.true(
      Number.isFinite(sx) &&
        Number.isFinite(sy) &&
        sx >= 0 &&
        sx <= 10 &&
        sy >= 0 &&
        sy <= 10,
      `sub-threshold hole sliver (eps=${eps}) stays finite inside outer bbox [0,10]^2 (got [${sx}, ${sy}])`
    );
  }

  // Dominant 10:1 holed thin-strip member in MultiPolygon must be retained accurately (no silent drop)
  const x0 = -137.5;
  const y0 = -20;
  const stripEps = 1e-9;
  const hx = x0 + 10 - stripEps;
  const actualEps = x0 + 10 - hx;
  const w2 = Math.sqrt(1e-9);
  const actualW2 = 100 + w2 - 100;
  const dominantMp = multiPolygon([
    [
      [
        [x0, y0],
        [x0 + 10, y0],
        [x0 + 10, y0 + 10],
        [x0, y0 + 10],
        [x0, y0],
      ],
      [
        [x0, y0],
        [x0, y0 + 10],
        [hx, y0 + 10],
        [hx, y0],
        [x0, y0],
      ],
    ],
    [
      [
        [100, 100],
        [100 + w2, 100],
        [100 + w2, 100 + w2],
        [100, 100 + w2],
        [100, 100],
      ],
    ],
  ]);
  const [dmx, dmy] = centerOfMass(dominantMp).geometry.coordinates;
  const a1 = 10 * actualEps;
  const a2 = actualW2 * actualW2;
  const expDmx =
    (a1 * (x0 + 10 - actualEps / 2) + a2 * (100 + actualW2 / 2)) / (a1 + a2);
  const expDmy = (a1 * (y0 + 5) + a2 * (100 + actualW2 / 2)) / (a1 + a2);
  t.true(
    Math.abs(dmx - expDmx) < 1e-11 && Math.abs(dmy - expDmy) < 1e-11,
    `MultiPolygon retains 10:1 dominant thin-strip member (got [${dmx}, ${dmy}] vs [${expDmx}, ${expDmy}])`
  );

  // High-vertex-count hole at 1e305 coordinates must not overflow ringMean and silently drop the hole
  const base = 1e305;
  const span = 1e295;
  const h = 1e-300;
  const m0Ring: number[][] = [];
  for (let i = 0; i < 1000; i++) m0Ring.push([-base, i * 1e-303]);
  m0Ring.push([-base, 0]);
  const outer1 = [
    [base, 0],
    [base + span, 0],
    [base + span, h],
    [base, h],
    [base, 0],
  ];
  const hole1: number[][] = [];
  for (let i = 0; i < 1000; i++) {
    hole1.push([base + span * 0.5 + (span * 0.5 * i) / 999, 0]);
  }
  for (let i = 0; i < 1000; i++) {
    hole1.push([base + span - (span * 0.5 * i) / 999, h]);
  }
  hole1.push(hole1[0]);
  const [hx305] = centerOfMass(multiPolygon([[m0Ring], [outer1, hole1]]))
    .geometry.coordinates;
  const [noHx305] = centerOfMass(multiPolygon([[m0Ring], [outer1]])).geometry
    .coordinates;
  t.true(
    hx305 !== noHx305 && Math.abs(hx305 - (base + span * 0.25)) < span * 1e-4,
    `2000-vertex hole at 1e305 is preserved without ringMean overflow (got ${hx305} vs no-hole ${noHx305})`
  );

  t.end();
});

test("center-of-mass -- preserve micro-scale holes, eccentric thin-strip DD centroids, and micro trapezoids", (t) => {
  const sq = (x0: number, y0: number, s: number): number[][] => [
    [x0, y0],
    [x0 + s, y0],
    [x0 + s, y0 + s],
    [x0, y0 + s],
    [x0, y0],
  ];

  // 1. Micro-scale holed squares at [170, 80] (49%, 36%, 21.8% area holes) must NOT silently drop holes
  const cases = [
    {
      label: "49% area hole (os=1e-11, hs=7e-12 @ [170,80])",
      os: 1e-11,
      hs: 7e-12,
      expected: [170.00000000000645, 80.00000000000644],
    },
    {
      label: "36% area hole (os=1e-11, hs=6e-12 @ [170,80])",
      os: 1e-11,
      hs: 6e-12,
      expected: [170.00000000000614, 80.00000000000612],
    },
    {
      label: "21.8% area hole (os=1.5e-11, hs=7e-12 @ [170,80])",
      os: 1.5e-11,
      hs: 7e-12,
      expected: [170.0000000000086, 80.00000000000861],
    },
  ];
  for (const c of cases) {
    const outer = sq(170, 80, c.os);
    const hole = sq(170, 80, c.hs);
    const holeCw = [...hole].reverse();
    const unholed = centerOfMass(polygon([outer])).geometry.coordinates;
    const [px, py] = centerOfMass(polygon([outer, hole])).geometry.coordinates;
    const [pcwx, pcwy] = centerOfMass(polygon([outer, holeCw])).geometry
      .coordinates;
    const [mpx, mpy] = centerOfMass(multiPolygon([[outer, hole]])).geometry
      .coordinates;
    t.true(
      (px !== unholed[0] || py !== unholed[1]) &&
        Math.abs(px - c.expected[0]) < 1e-13 &&
        Math.abs(py - c.expected[1]) < 1e-13,
      `${c.label} preserves hole contribution (got [${px}, ${py}] vs expected [${c.expected[0]}, ${c.expected[1]}])`
    );
    t.true(
      Math.abs(pcwx - px) < 1e-15 && Math.abs(pcwy - py) < 1e-15,
      `${c.label} CW vs CCW hole parity`
    );
    t.true(
      Math.abs(mpx - px) < 1e-15 && Math.abs(mpy - py) < 1e-15,
      `${c.label} Polygon vs MultiPolygon parity`
    );
  }

  // 2. Eccentric near-100% holes leaving thin strips must keep exact 16-digit DD COM (never 0.5-deg fallback)
  const strip170Rings = [
    [
      [170, 80],
      [171, 80],
      [171, 81],
      [170, 81],
      [170, 80],
    ],
    [
      [170, 80],
      [171 - 1e-11, 80],
      [171 - 1e-11, 81],
      [170, 81],
      [170, 80],
    ],
  ];
  const [s170x, s170y] = centerOfMass(polygon(strip170Rings)).geometry
    .coordinates;
  t.true(
    Math.abs(s170x - 170.999999999995) < 1e-12 &&
      Math.abs(s170y - 80.5) < 1e-12,
    `eccentric 1e-11 strip @ [170,80] Polygon yields exact [170.999999999995, 80.5] (got [${s170x}, ${s170y}])`
  );
  const [mp170x, mp170y] = centerOfMass(multiPolygon([strip170Rings])).geometry
    .coordinates;
  t.true(
    Math.abs(mp170x - 170.999999999995) < 1e-12 &&
      Math.abs(mp170y - 80.5) < 1e-12,
    `eccentric 1e-11 strip @ [170,80] MultiPolygon yields exact [170.999999999995, 80.5] (got [${mp170x}, ${mp170y}])`
  );

  const strip0Rings = [
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
    [
      [0, 0],
      [1 - 1e-14, 0],
      [1 - 1e-14, 1],
      [0, 1],
      [0, 0],
    ],
  ];
  const [s0x, s0y] = centerOfMass(polygon(strip0Rings)).geometry.coordinates;
  t.true(
    Math.abs(s0x - 0.999999999999995) < 1e-12 && Math.abs(s0y - 0.5) < 1e-12,
    `eccentric 1e-14 strip @ [0,0] Polygon yields exact [0.999999999999995, 0.5] (got [${s0x}, ${s0y}])`
  );
  const [mp0x, mp0y] = centerOfMass(multiPolygon([strip0Rings])).geometry
    .coordinates;
  t.true(
    Math.abs(mp0x - 0.999999999999995) < 1e-12 && Math.abs(mp0y - 0.5) < 1e-12,
    `eccentric 1e-14 strip @ [0,0] MultiPolygon yields exact [0.999999999999995, 0.5] (got [${mp0x}, ${mp0y}])`
  );

  // 3. Single-ring 1e-12 trapezoid at [100, 50] computes area COM instead of vertex centroid fallback
  const microTrap = polygon([
    [
      [100, 50],
      [100 + 1e-12, 50],
      [100 + 1e-12, 50 + 2e-12],
      [100, 50 + 1e-12],
      [100, 50],
    ],
  ]);
  const [tx, ty] = centerOfMass(microTrap).geometry.coordinates;
  const [cx, cy] = centroid(microTrap).geometry.coordinates;
  t.true(
    tx !== cx &&
      ty !== cy &&
      Math.abs(tx - 100.00000000000055) < 2e-14 &&
      Math.abs(ty - 50.000000000000774) < 2e-14,
    `single-ring 1e-12 trapezoid @ [100,50] yields area COM [100.00000000000055, 50.000000000000774] (got [${tx}, ${ty}])`
  );

  // 4. Non-regression: coincident rotated hole at [170, 80] and collinear outer+hole still fall back cleanly
  const coincident170 = polygon([
    [
      [170.1, 80.2],
      [180.3, 80.7],
      [175.9, 88.3],
      [170.1, 80.2],
    ],
    [
      [180.3, 80.7],
      [175.9, 88.3],
      [170.1, 80.2],
      [180.3, 80.7],
    ],
  ]);
  t.deepEqual(
    centerOfMass(coincident170),
    centroid(coincident170),
    "coincident rotated hole at [170, 80] falls back cleanly to centroid"
  );

  const sfCollinear = [
    [-122.44, 37.75],
    [-122.43, 37.76],
    [-122.42, 37.77],
    [-122.41, 37.78],
    [-122.4, 37.79],
    [-122.44, 37.75],
  ];
  const holedCollinearOuter = polygon([sfCollinear, sfCollinear]);
  t.deepEqual(
    centerOfMass(holedCollinearOuter),
    centroid(holedCollinearOuter),
    "holed polygon with decimal-collinear outer ring falls back cleanly to centroid"
  );

  // Pure-decimal 100%-tiled 2-hole quad & subdivided coincident hole must fall back cleanly (no 34.9-deg blowup)
  const qA = [170.1, 80.1];
  const qB = [171.1, 80.2];
  const qC = [171.3, 81.9];
  const qD = [170.3, 81.1];
  const qM1 = [170.6, 80.15];
  const qM2 = [171.2, 81.82];
  const tiledDecimalQuad = polygon([
    [qA, qB, qC, qD, qA],
    [qA, qM1, qM2, qD, qA],
    [qM1, qB, qC, qM2, qM1],
  ]);
  t.deepEqual(
    centerOfMass(tiledDecimalQuad),
    centroid(tiledDecimalQuad),
    "pure-decimal 100%-tiled 2-hole quad falls back cleanly to centroid"
  );
  const subdividedCoincident = polygon([
    [qA, qB, qC, qD, qA],
    [qA, qM1, qB, qC, qM2, qD, qA],
  ]);
  t.deepEqual(
    centerOfMass(subdividedCoincident),
    centroid(subdividedCoincident),
    "pure-decimal 1-hole subdivided coincident quad falls back cleanly to centroid"
  );
  const mpUnpoisoned = multiPolygon([
    subdividedCoincident.geometry.coordinates,
    [
      [
        [10, 10],
        [10 + 1e-8, 10],
        [10 + 1e-8, 10 + 1e-8],
        [10, 10 + 1e-8],
        [10, 10],
      ],
    ],
  ]);
  const [upx, upy] = centerOfMass(mpUnpoisoned).geometry.coordinates;
  t.true(
    Math.abs(upx - (10 + 5e-9)) < 1e-12 && Math.abs(upy - (10 + 5e-9)) < 1e-12,
    `zero-area subdivided decimal member does not poison 1e-8 MultiPolygon island (got [${upx}, ${upy}])`
  );

  t.end();
});

test("center-of-mass -- exact-binary holes, multi-hole split invariance, Polygon/MultiPolygon parity, and extreme scale robustness", (t) => {
  // C-2a: 80%-area and 50%-area exact-binary thin holes at [128, 128] must never be dropped
  const u128 = 2 ** -45;
  const outer80 = [
    [128, 128],
    [129, 128],
    [129, 128 + 5 * u128],
    [128, 128 + 5 * u128],
    [128, 128],
  ];
  const hole80 = [
    [128, 128],
    [128, 128 + 4 * u128],
    [129, 128 + 4 * u128],
    [129, 128],
    [128, 128],
  ];
  const [, unholed80Y] = centerOfMass(polygon([outer80])).geometry.coordinates;
  const [holed80X, holed80Y] = centerOfMass(polygon([outer80, hole80])).geometry
    .coordinates;
  const exp80Y = 128 + 4.5 * u128;
  t.true(
    Math.abs(holed80X - 128.5) < 1e-12 &&
      Math.abs(holed80Y - exp80Y) <= u128 &&
      holed80Y !== unholed80Y,
    `80%-area exact-binary hole @ [128,128] preserved (got [${holed80X}, ${holed80Y}], unholedY=${unholed80Y})`
  );

  // C-2b: 16%-area micro square hole at [170, 80] (os=5e-13, hs=2e-13) preserved
  const sq = (x0: number, y0: number, s: number): number[][] => [
    [x0, y0],
    [x0 + s, y0],
    [x0 + s, y0 + s],
    [x0, y0 + s],
    [x0, y0],
  ];
  const outer16 = sq(170, 80, 5e-13);
  const hole16 = sq(170, 80, 2e-13);
  const aOut16 =
    (outer16[1][0] - outer16[0][0]) * (outer16[2][1] - outer16[0][1]);
  const aHole16 = (hole16[1][0] - hole16[0][0]) * (hole16[2][1] - hole16[0][1]);
  const exp16X =
    (aOut16 * 0.5 * (outer16[0][0] + outer16[1][0]) -
      aHole16 * 0.5 * (hole16[0][0] + hole16[1][0])) /
    (aOut16 - aHole16);
  const exp16Y =
    (aOut16 * 0.5 * (outer16[0][1] + outer16[2][1]) -
      aHole16 * 0.5 * (hole16[0][1] + hole16[2][1])) /
    (aOut16 - aHole16);
  const unholed16 = centerOfMass(polygon([outer16])).geometry.coordinates;
  const holed16 = centerOfMass(polygon([outer16, hole16])).geometry.coordinates;
  t.true(
    holed16[0] !== unholed16[0] &&
      Math.abs(holed16[0] - exp16X) < 1e-13 &&
      Math.abs(holed16[1] - exp16Y) < 1e-13,
    `16%-area micro square hole @ [170,80] preserved (got ${JSON.stringify(holed16)} vs [${exp16X}, ${exp16Y}])`
  );

  // C-2c: 8-ULP, 16-ULP, and 35-ULP strips invariant under splitting hole into 1, 2, or 10 sub-holes
  const u170 = 2 ** -45;
  const outer170 = [
    [170, 80],
    [171, 80],
    [171, 81],
    [170, 81],
    [170, 80],
  ];
  const makeSplitStrip = (stripWidth: number, nHoles: number): number[][][] => {
    const rings: number[][][] = [outer170];
    const holeRight = 171 - stripWidth;
    for (let k = 0; k < nHoles; k++) {
      const y0 = 80 + k / nHoles;
      const y1 = 80 + (k + 1) / nHoles;
      rings.push([
        [170, y0],
        [170, y1],
        [holeRight, y1],
        [holeRight, y0],
        [170, y0],
      ]);
    }
    return rings;
  };
  for (const [wUlp, splits] of [
    [8, [1, 2]],
    [16, [1, 2, 8]],
    [35, [1, 10]],
  ] as const) {
    const w = wUlp * u170;
    const expX = 171 - w / 2;
    const results = splits.map(
      (n) => centerOfMass(polygon(makeSplitStrip(w, n))).geometry.coordinates
    );
    for (let i = 0; i < splits.length; i++) {
      t.true(
        Math.abs(results[i][0] - expX) < 1e-12 &&
          Math.abs(results[i][1] - 80.5) < 1e-12,
        `${wUlp}-ULP strip with ${splits[i]} hole(s) matches [${expX}, 80.5] (got ${JSON.stringify(results[i])})`
      );
    }
  }

  // C-3: Single-ring Polygon, MultiPolygon, and Polygon+0-area hole must agree identically
  const diagTrapRing = [
    [0, 0],
    [1, 1],
    [1, 1 + 2 ** -47],
    [0, 2 ** -48],
    [0, 0],
  ];
  const zeroHole = [
    [0.2, 0.2],
    [0.3, 0.3],
    [0.4, 0.4],
    [0.2, 0.2],
  ];
  const c3Poly = centerOfMass(polygon([diagTrapRing])).geometry.coordinates;
  const c3Mp = centerOfMass(multiPolygon([[diagTrapRing]])).geometry
    .coordinates;
  const c3Poly0 = centerOfMass(polygon([diagTrapRing, zeroHole])).geometry
    .coordinates;
  t.true(
    Math.abs(c3Poly[0] - 5 / 9) < 1e-12 &&
      c3Poly[0] === c3Mp[0] &&
      c3Poly[1] === c3Mp[1] &&
      c3Poly[0] === c3Poly0[0] &&
      c3Poly[1] === c3Poly0[1],
    `Polygon, MultiPolygon, and Poly+0hole agree bit-exactly on exact-binary diagonal trap (got ${JSON.stringify(c3Poly)})`
  );

  // C-6a: Finite 1e308 polygons & MultiPolygons never overflow to Infinity
  const bigPoly = polygon([
    [
      [1e308, 0],
      [1e308, 1e307],
      [0.9e308, 1e307],
      [0.9e308, 0],
      [1e308, 0],
    ],
  ]);
  const [bpx, bpy] = centerOfMass(bigPoly).geometry.coordinates;
  t.true(
    Number.isFinite(bpx) &&
      Number.isFinite(bpy) &&
      Math.abs(bpx - 0.95e308) / 0.95e308 < 1e-12 &&
      Math.abs(bpy - 0.5e307) / 0.5e307 < 1e-12,
    `finite 1e308 polygon returns finite exact COM [0.95e308, 0.5e307] (got [${bpx}, ${bpy}])`
  );
  const bigCollinear = polygon([
    [
      [1e308, 0],
      [1.1e308, 0],
      [1.2e308, 0],
      [1e308, 0],
    ],
  ]);
  const [bcx, bcy] = centerOfMass(bigCollinear).geometry.coordinates;
  t.true(
    Number.isFinite(bcx) &&
      Number.isFinite(bcy) &&
      Math.abs(bcx - 1.1e308) / 1.1e308 < 1e-12 &&
      bcy === 0,
    `finite 1e308 collinear polygon returns finite exact centroid [1.1e308, 0] (got [${bcx}, ${bcy}])`
  );
  const bigBipolarMp = multiPolygon([
    [
      [
        [-1e308, 0],
        [-0.9e308, 0],
        [-0.9e308, 1e307],
        [-1e308, 1e307],
        [-1e308, 0],
      ],
    ],
    [
      [
        [0.9e308, 0],
        [1e308, 0],
        [1e308, 2e307],
        [0.9e308, 2e307],
        [0.9e308, 0],
      ],
    ],
  ]);
  const [bmpx, bmpy] = centerOfMass(bigBipolarMp).geometry.coordinates;
  t.true(
    Number.isFinite(bmpx) &&
      Number.isFinite(bmpy) &&
      Math.abs(bmpx - (0.95 / 3) * 1e308) / 1e308 < 1e-12 &&
      Math.abs(bmpy - (2.5 / 3) * 1e307) / 1e307 < 1e-12,
    `finite 1e308 bipolar MultiPolygon returns finite area-weighted COM (got [${bmpx}, ${bmpy}])`
  );

  // C-6b: 1e-108 and 1e-300 trapezoids avoid subnormal underflow via power-of-two scaling
  for (const s of [1e-108, 1e-300]) {
    const tinyTrap = polygon([
      [
        [0, 0],
        [s, 0],
        [s, 2 * s],
        [0, s],
        [0, 0],
      ],
    ]);
    const [tx, ty] = centerOfMass(tinyTrap).geometry.coordinates;
    const expX = (5 / 9) * s;
    const expY = (7 / 9) * s;
    t.true(
      Math.abs(tx - expX) / expX < 1e-12 && Math.abs(ty - expY) / expY < 1e-12,
      `tiny scale=${s} trapezoid preserves exact [5/9*s, 7/9*s] COM (got [${tx}, ${ty}])`
    );
  }

  t.end();
});

test("center-of-mass -- MultiPolygon dominant-member neutralization, zero-weight overflow guard, and bipolar extreme weights", (t) => {
  // 1. Pure-geographic [-180,180]x[-90,90] 3-member MP: tiny far-away island must not cancel dominant pair
  const geoTiny = [
    [
      [100, 0],
      [100 + 1e-13, 0],
      [100 + 1e-13, 1e-100],
      [100, 1e-100],
      [100, 0],
    ],
  ];
  const geoA = [
    [
      [0, 0],
      [1e-18, 0],
      [1e-18, 1e-18],
      [0, 1e-18],
      [0, 0],
    ],
  ];
  const geoB = [
    [
      [1e-18, 0],
      [2e-18, 0],
      [2e-18, 1e-18],
      [1e-18, 1e-18],
      [1e-18, 0],
    ],
  ];
  for (const [label, polys] of [
    ["dominant first", [geoA, geoB, geoTiny]],
    ["negligible first", [geoTiny, geoA, geoB]],
  ] as const) {
    const [gx, gy] = centerOfMass(multiPolygon([...polys])).geometry
      .coordinates;
    t.true(
      Math.abs(gx - 1e-18) / 1e-18 < 1e-12 &&
        Math.abs(gy - 5e-19) / 5e-19 < 1e-12,
      `pure-geographic 3-member MP (${label}) preserves [1e-18, 5e-19] without cancellation (got [${gx}, ${gy}])`
    );
  }

  // 2. Mixed-scale 3-member MP: two 1e150^2 squares + negligible 1e306x5e-324 rect at 1e308
  const mixedScaleMp = multiPolygon([
    [
      [
        [0, 0],
        [1e150, 0],
        [1e150, 1e150],
        [0, 1e150],
        [0, 0],
      ],
    ],
    [
      [
        [2e150, 0],
        [3e150, 0],
        [3e150, 1e150],
        [2e150, 1e150],
        [2e150, 0],
      ],
    ],
    [
      [
        [1e308, 0],
        [1e308 + 1e306, 0],
        [1e308 + 1e306, 5e-324],
        [1e308, 5e-324],
        [1e308, 0],
      ],
    ],
  ]);
  const [msx, msy] = centerOfMass(mixedScaleMp).geometry.coordinates;
  t.true(
    Math.abs(msx - 1.5e150) / 1.5e150 < 1e-12 &&
      Math.abs(msy - 5e149) / 5e149 < 1e-12,
    `mixed-scale 3-member MP preserves [1.5e150, 5e149] without cancellation (got [${msx}, ${msy}])`
  );

  // 3. Two valid [10..20]^2 & [12..22]x[10..20] squares + degenerate 0-area ring at [1e308, 0]
  const degFarMp = multiPolygon([
    [
      [
        [10, 10],
        [20, 10],
        [20, 20],
        [10, 20],
        [10, 10],
      ],
    ],
    [
      [
        [12, 10],
        [22, 10],
        [22, 20],
        [12, 20],
        [12, 10],
      ],
    ],
    [
      [
        [1e308, 0],
        [1e308, 0],
        [1e308, 0],
        [1e308, 0],
      ],
    ],
  ]);
  const [dfx, dfy] = centerOfMass(degFarMp).geometry.coordinates;
  t.true(
    Math.abs(dfx - 16) < 1e-12 && Math.abs(dfy - 15) < 1e-12,
    `degenerate 0-area ring at [1e308, 0] does not poison valid MP centroid [16, 15] (got [${dfx}, ${dfy}])`
  );

  // 4a. Zero-weight (expDiff < -1075) far-opposite member avoids 0 * Infinity NaN poison
  const zeroWeightFarMp = multiPolygon([
    [
      [
        [-1e308, 0],
        [-0.99e308, 0],
        [-0.99e308, 1e306],
        [-1e308, 1e306],
        [-1e308, 0],
      ],
    ],
    [
      [
        [-0.99e308, 0],
        [-0.98e308, 0],
        [-0.98e308, 1e306],
        [-0.99e308, 1e306],
        [-0.99e308, 0],
      ],
    ],
    [
      [
        [1e308, 0],
        [1e308 + 1e293, 0],
        [1e308 + 1e293, 1e-100],
        [1e308, 1e-100],
        [1e308, 0],
      ],
    ],
  ]);
  const [zwx, zwy] = centerOfMass(zeroWeightFarMp).geometry.coordinates;
  t.true(
    Number.isFinite(zwx) &&
      Number.isFinite(zwy) &&
      Math.abs(zwx - -0.99e308) / 0.99e308 < 1e-12 &&
      Math.abs(zwy - 5e305) / 5e305 < 1e-12,
    `zero-weight far-opposite member avoids 0*Infinity NaN and preserves [-0.99e308, 5e305] (got [${zwx}, ${zwy}])`
  );

  // 4b. Bipolar [-1e308, +1e308] equal-area squares fall back cleanly to directX = 0
  const bipolarEqMp = multiPolygon([
    [
      [
        [-1e308, 0],
        [-0.9e308, 0],
        [-0.9e308, 1e307],
        [-1e308, 1e307],
        [-1e308, 0],
      ],
    ],
    [
      [
        [0.9e308, 0],
        [1e308, 0],
        [1e308, 1e307],
        [0.9e308, 1e307],
        [0.9e308, 0],
      ],
    ],
  ]);
  const [beqX, beqY] = centerOfMass(bipolarEqMp).geometry.coordinates;
  t.true(
    Number.isFinite(beqX) &&
      Number.isFinite(beqY) &&
      Math.abs(beqX) / 1e308 < 1e-12 &&
      Math.abs(beqY - 5e306) / 5e306 < 1e-12,
    `bipolar [-1e308, +1e308] equal-area MP returns [0, 5e306] via directX fallback (got [${beqX}, ${beqY}])`
  );

  // 4c. Bipolar [+1e308, -1e308] unequal weights 0.75 / 0.25 -> directX = 0.5e308
  const bipolarUneqMp = multiPolygon([
    [
      [
        [0.9e308, 0],
        [1.1e308, 0],
        [1.1e308, 3e306],
        [0.9e308, 3e306],
        [0.9e308, 0],
      ],
    ],
    [
      [
        [-1.1e308, 0],
        [-0.9e308, 0],
        [-0.9e308, 1e306],
        [-1.1e308, 1e306],
        [-1.1e308, 0],
      ],
    ],
  ]);
  const [buqX, buqY] = centerOfMass(bipolarUneqMp).geometry.coordinates;
  t.true(
    Number.isFinite(buqX) &&
      Number.isFinite(buqY) &&
      Math.abs(buqX - 0.5e308) / 0.5e308 < 1e-12 &&
      Math.abs(buqY - 1.25e306) / 1.25e306 < 1e-12,
    `bipolar [+1e308, -1e308] 0.75/0.25 unequal-weight MP returns [0.5e308, 1.25e306] (got [${buqX}, ${buqY}])`
  );

  // 4d. Same-sign extreme [+1e308, +1.1e308] preserves exact shiftedX [1.055e308, 5e305]
  const sameSignExtremeMp = multiPolygon([
    [
      [
        [1e308, 0],
        [1.01e308, 0],
        [1.01e308, 1e306],
        [1e308, 1e306],
        [1e308, 0],
      ],
    ],
    [
      [
        [1.1e308, 0],
        [1.11e308, 0],
        [1.11e308, 1e306],
        [1.1e308, 1e306],
        [1.1e308, 0],
      ],
    ],
  ]);
  const [ssx, ssy] = centerOfMass(sameSignExtremeMp).geometry.coordinates;
  t.true(
    Number.isFinite(ssx) &&
      Number.isFinite(ssy) &&
      Math.abs(ssx - 1.055e308) / 1.055e308 < 1e-12 &&
      Math.abs(ssy - 5e305) / 5e305 < 1e-12,
    `same-sign extreme [+1e308, +1.1e308] MP preserves shiftedX [1.055e308, 5e305] (got [${ssx}, ${ssy}])`
  );

  // 4e. Subnormal res.twoAreaScaled (< 2^-1023) in a normal-float64 valid OGC MultiPolygon must not overflow mantissa
  const makePlusRing = (arm: number, halfW: number) => [
    [-arm, -halfW],
    [-halfW, -halfW],
    [-halfW, -arm],
    [halfW, -arm],
    [halfW, -halfW],
    [arm, -halfW],
    [arm, halfW],
    [halfW, halfW],
    [halfW, arm],
    [-halfW, arm],
    [-halfW, halfW],
    [-arm, halfW],
    [-arm, -halfW],
  ];
  const subnormalAreaMp1 = multiPolygon([
    [makePlusRing(Math.pow(2, -90), Math.pow(2, -938))],
    [
      [
        [10, 10],
        [20, 10],
        [20, 20],
        [10, 20],
        [10, 10],
      ],
    ],
  ]);
  const [sa1x, sa1y] = centerOfMass(subnormalAreaMp1).geometry.coordinates;
  t.true(
    Math.abs(sa1x - 15) < 1e-12 && Math.abs(sa1y - 15) < 1e-12,
    `subnormal twoAreaScaled (2^-90 x 2^-938) plus-sign MP preserves [15, 15] (got [${sa1x}, ${sa1y}])`
  );
  const subnormalAreaMp2 = multiPolygon([
    [makePlusRing(1, Math.pow(2, -1028))],
    [
      [
        [10, 10],
        [20, 10],
        [20, 20],
        [10, 20],
        [10, 10],
      ],
    ],
  ]);
  const [sa2x, sa2y] = centerOfMass(subnormalAreaMp2).geometry.coordinates;
  t.true(
    Math.abs(sa2x - 15) < 1e-12 && Math.abs(sa2y - 15) < 1e-12,
    `subnormal twoAreaScaled (unit-arm x 2^-1028) plus-sign MP preserves [15, 15] (got [${sa2x}, ${sa2y}])`
  );

  // 4f. 11 dominant MAX_VALUE squares + 1 tiny opposite-sign -MAX_VALUE square avoids dx & directX overflow
  const uMax = Math.pow(2, 971);
  const maxDomSquare: GeoJSON.Position[][] = [
    [
      [Number.MAX_VALUE - 2 * uMax, 0],
      [Number.MAX_VALUE, 0],
      [Number.MAX_VALUE, 2 * uMax],
      [Number.MAX_VALUE - 2 * uMax, 2 * uMax],
      [Number.MAX_VALUE - 2 * uMax, 0],
    ],
  ];
  const tinyNegSquare: GeoJSON.Position[][] = [
    [
      [-Number.MAX_VALUE, 0],
      [-Number.MAX_VALUE + 2 * uMax, 0],
      [-Number.MAX_VALUE + 2 * uMax, Math.pow(2, 660)],
      [-Number.MAX_VALUE, Math.pow(2, 660)],
      [-Number.MAX_VALUE, 0],
    ],
  ];
  const dominantElevenMp = multiPolygon([
    ...Array.from({ length: 11 }, () => maxDomSquare),
    tinyNegSquare,
  ]);
  const [d11x, d11y] = centerOfMass(dominantElevenMp).geometry.coordinates;
  const expectedD11X = Number.MAX_VALUE - uMax;
  t.true(
    Number.isFinite(d11x) &&
      Number.isFinite(d11y) &&
      Math.abs(d11x - expectedD11X) / expectedD11X < 1e-12 &&
      Math.abs(d11y - uMax) / uMax < 1e-12,
    `11 MAX_VALUE squares + 1 tiny -MAX_VALUE square preserves [MAX_VALUE-u, u] without dx/directX overflow (got [${d11x}, ${d11y}])`
  );

  t.end();
});

test("center-of-mass -- winding/rotation-invariant quantized collinearity and 1-midpoint decimal coincident holes", (t) => {
  // 4A: isQuantizedCollinear must not drop CW or rotated valid dart holes while keeping CCW
  for (const [B, s] of [
    [1e15, 0.125],
    [100, 2 ** -46],
  ] as const) {
    const outer = [
      [B - 10 * s, B - 10 * s],
      [B + 10010 * s, B + 9990 * s],
      [B + 10010 * s, B + 10010 * s],
      [B - 10 * s, B + 10 * s],
      [B - 10 * s, B - 10 * s],
    ];
    const holeCCW = [
      [B, B],
      [B + 10000 * s, B + 9998 * s],
      [B + 10000 * s, B + 10000 * s],
      [B + 5001 * s, B + 5000 * s],
      [B, B],
    ];
    const holeCW = [...holeCCW].reverse();
    const outerOnly = centerOfMass(polygon([outer])).geometry.coordinates;
    const withCCW = centerOfMass(polygon([outer, holeCCW])).geometry
      .coordinates;
    const withCW = centerOfMass(polygon([outer, holeCW])).geometry.coordinates;
    const dartCCW = centerOfMass(polygon([holeCCW])).geometry.coordinates;
    const dartCW = centerOfMass(polygon([holeCW])).geometry.coordinates;

    t.true(
      withCCW[0] !== outerOnly[0] &&
        Math.abs(withCCW[0] - withCW[0]) <= s &&
        Math.abs(withCCW[1] - withCW[1]) <= s,
      `4A B=${B}: CW and CCW dart holes both subtracted identically (CCW=${JSON.stringify(withCCW)}, CW=${JSON.stringify(withCW)})`
    );
    t.true(
      Math.abs(dartCCW[0] - dartCW[0]) <= s &&
        Math.abs(dartCCW[1] - dartCW[1]) <= s,
      `4A B=${B}: standalone CW and CCW darts agree identically (CCW=${JSON.stringify(dartCCW)}, CW=${JSON.stringify(dartCW)})`
    );

    if (B === 1e15) {
      t.deepEqual(
        withCW.map((v) => v - B),
        [614.375, 614.375],
        "4A B=1e15: CW hole matches exact [614.375, 614.375] offset"
      );
      t.deepEqual(
        dartCW.map((v) => v - B),
        [1041.625, 1041.5],
        "4A B=1e15: standalone CW dart matches exact [1041.625, 1041.5] offset"
      );
    }

    // All 4 rotations x 2 windings = 8 variants (and transposed x<->y) must keep the hole identically
    const swap = (ring: number[][]) => ring.map(([x, y]) => [y, x]);
    for (const [axisLabel, oRing, hRing] of [
      ["xy", outer, holeCCW],
      ["yx", swap(outer), swap(holeCCW)],
    ] as const) {
      const oRef = centerOfMass(polygon([oRing])).geometry.coordinates;
      const hRef = centerOfMass(polygon([oRing, hRing])).geometry.coordinates;
      const dRef = centerOfMass(polygon([hRing])).geometry.coordinates;
      t.true(
        hRef[0] !== oRef[0] || hRef[1] !== oRef[1],
        `4A B=${B} (${axisLabel}): valid dart hole is preserved`
      );
      const verts = hRing.slice(0, 4);
      for (let rot = 0; rot < 4; rot++) {
        const r = verts.slice(rot).concat(verts.slice(0, rot));
        const rClosed = [...r, r[0]];
        const rRevClosed = [...rClosed].reverse();
        for (const variant of [rClosed, rRevClosed]) {
          const hRes = centerOfMass(polygon([oRing, variant])).geometry
            .coordinates;
          const dRes = centerOfMass(polygon([variant])).geometry.coordinates;
          t.true(
            Math.abs(hRes[0] - hRef[0]) <= s &&
              Math.abs(hRes[1] - hRef[1]) <= s &&
              Math.abs(dRes[0] - dRef[0]) <= s &&
              Math.abs(dRes[1] - dRef[1]) <= s,
            `4A B=${B} (${axisLabel}) rot=${rot}: holed & standalone dart invariant to rotation and winding`
          );
        }
      }
    }
  }

  // Non-regression locks for netDiagQuantErr: 1-midpoint decimal coincident holes must fall back cleanly
  const island10 = [
    [
      [10, 10],
      [10 + 1e-8, 10],
      [10 + 1e-8, 10 + 1e-8],
      [10, 10 + 1e-8],
      [10, 10],
    ],
  ];

  // Repro A: San Francisco WGS84 1-midpoint decimal coincident diamond (standalone + MultiPolygon)
  const sfDiamondOuter = [
    [-122.42, 37.76],
    [-122.41, 37.77],
    [-122.42, 37.78],
    [-122.43, 37.77],
    [-122.42, 37.76],
  ];
  const sfDiamondHole1Mid = [
    [-122.42, 37.76],
    [-122.415, 37.765],
    [-122.41, 37.77],
    [-122.42, 37.78],
    [-122.43, 37.77],
    [-122.42, 37.76],
  ];
  const sfDiamond1Mid = polygon([sfDiamondOuter, sfDiamondHole1Mid]);
  t.deepEqual(
    centerOfMass(sfDiamond1Mid),
    centroid(sfDiamond1Mid),
    "Repro A: SF WGS84 1-midpoint decimal coincident diamond falls back cleanly to centroid"
  );
  const [sfMpX, sfMpY] = centerOfMass(
    multiPolygon([[sfDiamondOuter, sfDiamondHole1Mid], island10])
  ).geometry.coordinates;
  t.true(
    Math.abs(sfMpX - (10 + 5e-9)) < 1e-12 &&
      Math.abs(sfMpY - (10 + 5e-9)) < 1e-12,
    `Repro A: SF 1-midpoint decimal coincident diamond does not poison 1e-8 MultiPolygon island (got [${sfMpX}, ${sfMpY}])`
  );

  // Repro B: 1-midpoint subdividedCoincident quad (standalone + MultiPolygon)
  const qA = [170.1, 80.1];
  const qB = [171.1, 80.2];
  const qC = [171.3, 81.9];
  const qD = [170.3, 81.1];
  const qM1 = [170.6, 80.15];
  const subdiv1Mid = polygon([
    [qA, qB, qC, qD, qA],
    [qA, qM1, qB, qC, qD, qA],
  ]);
  t.deepEqual(
    centerOfMass(subdiv1Mid),
    centroid(subdiv1Mid),
    "Repro B: 1-midpoint subdividedCoincident falls back cleanly to centroid"
  );
  const [subMpX, subMpY] = centerOfMass(
    multiPolygon([subdiv1Mid.geometry.coordinates, island10])
  ).geometry.coordinates;
  t.true(
    Math.abs(subMpX - (10 + 5e-9)) < 1e-12 &&
      Math.abs(subMpY - (10 + 5e-9)) < 1e-12,
    `Repro B: 1-midpoint subdividedCoincident does not poison 1e-8 MultiPolygon island (got [${subMpX}, ${subMpY}])`
  );

  // Near-zero endpoint scale contrast (errA >> errB) must not cancel in endpoint bound interpolation
  const nearZeroCollinear = polygon([
    [
      [-180, -54],
      [-54, -16.2],
      [3e-15, 9e-16],
      [1e-14, 3e-15],
      [-180, -54],
    ],
  ]);
  t.deepEqual(
    centerOfMass(nearZeroCollinear),
    centroid(nearZeroCollinear),
    "near-zero WGS84 collinear ring falls back cleanly to centroid without errA-errB cancellation"
  );
  const [nzMpX, nzMpY] = centerOfMass(
    multiPolygon([nearZeroCollinear.geometry.coordinates, island10])
  ).geometry.coordinates;
  t.true(
    Math.abs(nzMpX - (10 + 5e-9)) < 1e-12 &&
      Math.abs(nzMpY - (10 + 5e-9)) < 1e-12,
    `near-zero WGS84 collinear ring does not poison 1e-8 MultiPolygon island (got [${nzMpX}, ${nzMpY}])`
  );

  t.end();
});
