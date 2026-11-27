import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { glob } from "glob";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { Polygon } from "geojson";
import { centroid } from "@turf/centroid";
import { featureEach } from "@turf/meta";
import { point, lineString, polygon, featureCollection } from "@turf/helpers";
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
