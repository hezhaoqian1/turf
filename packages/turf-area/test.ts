import fs from "fs";
import test from "tape";
import path from "path";
import { fileURLToPath } from "url";
import { loadJsonFileSync } from "load-json-file";
import { writeJsonFileSync } from "write-json-file";
import { area } from "./index.js";
import { earthRadius, polygon } from "@turf/helpers";
import { Feature, FeatureCollection, Polygon } from "geojson";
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

test("turf-area", (t) => {
  for (const fixture of fixtures) {
    const name = fixture.name;
    const geojson = fixture.geojson;
    const results = Math.round(area(geojson));
    if (process.env.REGEN)
      writeJsonFileSync(directories.out + name + ".json", results);
    t.equal(results, loadJsonFileSync(directories.out + name + ".json"), name);
  }
  t.end();
});

test("turf-area-length-check", (t) => {
  const invalidPoly: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [101.0, 0.0],
        [101.0, 0.5],
        [101.5, 0.5],
      ],
    ],
  };
  const result = area(invalidPoly);
  t.equal(result, 0);

  t.end();
});

test("turf-area-rotation-consistency", (t) => {
  const rotatingPoly = polygon([
    [
      [28.321755510202507, 16.35627490376781],
      [20.424575867090823, 1.7575215418945476],
      [48.254218513706036, 20.42650462625916],
      [36.310934132380964, 14.226760576846956],
      [28.321755510202507, 16.35627490376781],
    ],
  ]);
  const result = area(rotatingPoly);
  const changingPoly = polygon([
    [
      [0.0, 0.0],
      [0.0, 0.0],
      [0.0, 0.0],
      [0.0, 0.0],
      [0.0, 0.0],
    ],
  ]);
  for (let i = 1; i < 5; i++) {
    changingPoly.geometry.coordinates[0][0] =
      rotatingPoly.geometry.coordinates[0][i];
    changingPoly.geometry.coordinates[0][1] =
      rotatingPoly.geometry.coordinates[0][(i + 1) % 4];
    changingPoly.geometry.coordinates[0][2] =
      rotatingPoly.geometry.coordinates[0][(i + 2) % 4];
    changingPoly.geometry.coordinates[0][3] =
      rotatingPoly.geometry.coordinates[0][(i + 3) % 4];
    changingPoly.geometry.coordinates[0][4] =
      rotatingPoly.geometry.coordinates[0][i];

    const curResult = area(changingPoly);
    t.equal(result, curResult);
  }
  t.end();
});

test("turf-area -- Feature(null), oversized hole, unclosed 4+ ring, and antimeridian polygons", (t) => {
  // 1. Feature with null geometry returns 0 without throwing TypeError
  const nullFeat: Feature<null> = {
    type: "Feature",
    properties: {},
    geometry: null,
  };
  t.equal(area(nullFeat), 0, "Feature(null) returns 0");

  // 2. Oversized hole larger than outer ring must never return negative area
  const oversizedHole = polygon([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
    [
      [-1, -1],
      [-1, 2],
      [2, 2],
      [2, -1],
      [-1, -1],
    ],
  ]);
  const clampedArea = area(oversizedHole);
  t.true(
    Number.isFinite(clampedArea) && clampedArea >= 0,
    `oversized hole does not produce negative area (got ${clampedArea})`
  );

  // 3. Unclosed 4-point square must not drop the 4th vertex and return half-area
  const closedSq: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
        [0, 0],
      ],
    ],
  };
  const unclosedSq: Polygon = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
    ],
  };
  const closedArea = area(closedSq);
  const unclosedArea = area(unclosedSq);
  t.true(
    Math.abs(unclosedArea - closedArea) / closedArea < 1e-9,
    `unclosed 4-point square computes full square area (${unclosedArea} vs ${closedArea})`
  );

  // 4. Antimeridian 2-degree rectangle vs shifted [179..181] equivalent (GeographicLib ~2.4730e10 m^2)
  const amRect = polygon([
    [
      [179, 0],
      [-179, 0],
      [-179, 1],
      [179, 1],
      [179, 0],
    ],
  ]);
  const shiftedRect = polygon([
    [
      [179, 0],
      [181, 0],
      [181, 1],
      [179, 1],
      [179, 0],
    ],
  ]);
  const amRectArea = area(amRect);
  const shiftedRectArea = area(shiftedRect);
  t.true(
    Math.abs(amRectArea - shiftedRectArea) / shiftedRectArea < 1e-6,
    `antimeridian 2 deg rect matches shifted [179..181] area (${amRectArea} vs ${shiftedRectArea})`
  );
  t.true(
    Math.abs(amRectArea - 2.4729946634e10) / 2.4729946634e10 < 5e-3,
    `antimeridian 2 deg rect agrees with GeographicLib sphere (${amRectArea})`
  );

  // 5. Antimeridian holed polygon vs shifted [176..184] equivalent (GeographicLib ~5.4417e11 m^2)
  const amHoled = polygon([
    [
      [176, -5],
      [-176, -5],
      [-176, 5],
      [176, 5],
      [176, -5],
    ],
    [
      [177, -3],
      [177, 3],
      [-177, 3],
      [-177, -3],
      [177, -3],
    ],
  ]);
  const shiftedHoled = polygon([
    [
      [176, -5],
      [184, -5],
      [184, 5],
      [176, 5],
      [176, -5],
    ],
    [
      [177, -3],
      [177, 3],
      [183, 3],
      [183, -3],
      [177, -3],
    ],
  ]);
  const amHoledArea = area(amHoled);
  const shiftedHoledArea = area(shiftedHoled);
  t.true(
    Math.abs(amHoledArea - shiftedHoledArea) / shiftedHoledArea < 1e-6,
    `antimeridian holed polygon matches shifted [176..184] area (${amHoledArea} vs ${shiftedHoledArea})`
  );
  t.true(
    Math.abs(amHoledArea - 5.4416951478e11) / 5.4416951478e11 < 5e-3,
    `antimeridian holed polygon agrees with GeographicLib sphere (${amHoledArea})`
  );

  t.end();
});

test("turf-area -- polar caps, concentric polar annulus, and antimeridian seam/rotation", (t) => {
  // 1. North pole 89N triangle (CCW & CW symmetric; GeographicLib ~1.6063e10, cap ~3.8843e10 m^2)
  const northPoleCcw = polygon([
    [
      [0, 89],
      [120, 89],
      [-120, 89],
      [0, 89],
    ],
  ]);
  const northPoleCw = polygon([
    [
      [0, 89],
      [-120, 89],
      [120, 89],
      [0, 89],
    ],
  ]);
  const northAreaCcw = area(northPoleCcw);
  const northAreaCw = area(northPoleCw);
  const expected89N = 16063183566.56;
  t.true(
    Math.abs(northAreaCcw - expected89N) / expected89N < 1e-4,
    `89N polar cap triangle matches GeographicLib sphere within 1e-4 (got ${northAreaCcw})`
  );
  t.true(
    Math.abs(northAreaCcw - northAreaCw) / northAreaCcw < 1e-12,
    `89N polar cap CW and CCW windings yield symmetric area (${northAreaCcw} vs ${northAreaCw})`
  );

  // 2. South pole 89.9S triangle (GeographicLib exact sphere = 160,617,707.03 m^2)
  const southPoleCcw = polygon([
    [
      [0, -89.9],
      [120, -89.9],
      [-120, -89.9],
      [0, -89.9],
    ],
  ]);
  const southPoleCw = polygon([
    [
      [0, -89.9],
      [-120, -89.9],
      [120, -89.9],
      [0, -89.9],
    ],
  ]);
  const southAreaCcw = area(southPoleCcw);
  const southAreaCw = area(southPoleCw);
  const expected899S = 160617707.03;
  t.true(
    Math.abs(southAreaCcw - expected899S) / expected899S < 1e-4,
    `89.9S polar cap triangle matches GeographicLib sphere within 1e-4 (got ${southAreaCcw})`
  );
  t.true(
    Math.abs(southAreaCcw - southAreaCw) / southAreaCcw < 1e-12,
    `89.9S polar cap CW and CCW windings yield symmetric area (${southAreaCcw} vs ${southAreaCw})`
  );

  // 3. Concentric 36-vertex polar annulus 80N..85N (GeographicLib exact sphere = 2.889739610473e12 m^2)
  const nPts = 36;
  const lons: number[] = [];
  for (let k = 0; k < nPts; k++) {
    lons.push(-180 + (360 * k) / nPts);
  }
  lons.push(-180);
  const polarAnnulus = polygon([
    lons.map((lon) => [lon, 80]),
    [...lons].reverse().map((lon) => [lon, 85]),
  ]);
  const annulusArea = area(polarAnnulus);
  const expectedAnnulus = 2889739610473.22;
  t.true(
    Math.abs(annulusArea - expectedAnnulus) / expectedAnnulus < 1e-4,
    `concentric 80N..85N polar annulus matches GeographicLib sphere within 1e-4 (got ${annulusArea})`
  );

  // 4. Micro polar caps (89.9999N ~11m radius & 89.999999N ~11cm radius): guards against +4*pi cancellation
  const microCcw = polygon([
    [
      [0, 89.9999],
      [120, 89.9999],
      [-120, 89.9999],
      [0, 89.9999],
    ],
  ]);
  const microCw = polygon([
    [
      [0, 89.9999],
      [-120, 89.9999],
      [120, 89.9999],
      [0, 89.9999],
    ],
  ]);
  const microAreaCcw = area(microCcw);
  const microAreaCw = area(microCw);
  const expectedMicro = 160.61756434;
  t.true(
    Math.abs(microAreaCcw - expectedMicro) / expectedMicro < 1e-3,
    `89.9999N micro polar cap matches analytic ~160.62 m^2 within 1e-3 (got ${microAreaCcw})`
  );
  t.true(
    Math.abs(microAreaCcw - microAreaCw) / microAreaCcw < 1e-12,
    `89.9999N micro polar cap CW and CCW windings match within 1e-12 (${microAreaCcw} vs ${microAreaCw})`
  );

  const nanoCcw = polygon([
    [
      [0, 89.999999],
      [120, 89.999999],
      [-120, 89.999999],
      [0, 89.999999],
    ],
  ]);
  const nanoCw = polygon([
    [
      [0, 89.999999],
      [-120, 89.999999],
      [120, 89.999999],
      [0, 89.999999],
    ],
  ]);
  const nanoAreaCcw = area(nanoCcw);
  const nanoAreaCw = area(nanoCw);
  const expectedNano = 0.0160617564;
  t.true(
    Number.isFinite(nanoAreaCcw) &&
      Math.abs(nanoAreaCcw - expectedNano) / expectedNano < 1e-2,
    `89.999999N 11cm polar cap stays accurate without +4*pi cancellation (got ${nanoAreaCcw})`
  );
  t.true(
    Math.abs(nanoAreaCcw - nanoAreaCw) / nanoAreaCcw < 1e-12,
    `89.999999N 11cm polar cap CW and CCW windings match within 1e-12 (${nanoAreaCcw} vs ${nanoAreaCw})`
  );

  // 5. Equator ring hemisphere (CCW and CW both equal 2 * pi * R^2)
  const hemisphereArea = 2 * Math.PI * earthRadius * earthRadius;
  const eqCcw = polygon([
    [
      [0, 0],
      [120, 0],
      [-120, 0],
      [0, 0],
    ],
  ]);
  const eqCw = polygon([
    [
      [0, 0],
      [-120, 0],
      [120, 0],
      [0, 0],
    ],
  ]);
  const eqAreaCcw = area(eqCcw);
  const eqAreaCw = area(eqCw);
  t.true(
    Math.abs(eqAreaCcw - hemisphereArea) / hemisphereArea < 1e-12,
    `equator CCW hemisphere equals 2*pi*R^2 within 1e-12 (got ${eqAreaCcw})`
  );
  t.true(
    Math.abs(eqAreaCw - hemisphereArea) / hemisphereArea < 1e-12,
    `equator CW hemisphere equals 2*pi*R^2 within 1e-12 (got ${eqAreaCw})`
  );

  // 6. Natural Earth-style Antarctica polygon with pole vertices + +-180 seam
  const antarcticaSeam = polygon([
    [
      [-180, -90],
      [-180, -70],
      [-120, -70],
      [-60, -70],
      [0, -70],
      [60, -70],
      [120, -70],
      [180, -70],
      [180, -90],
      [-180, -90],
    ],
  ]);
  const southHexCap = polygon([
    [
      [-180, -70],
      [-120, -70],
      [-60, -70],
      [0, -70],
      [60, -70],
      [120, -70],
      [-180, -70],
    ],
  ]);
  const antarcticaArea = area(antarcticaSeam);
  const southHexArea = area(southHexCap);
  t.true(
    Math.abs(antarcticaArea - southHexArea) / southHexArea < 1e-9,
    `Natural Earth-style Antarctica with +-180/pole seam matches pole-free hex cap (${antarcticaArea} vs ${southHexArea})`
  );

  // 4. FeatureCollection containing Feature(null) skips null and sums valid features
  const unitSq = polygon([
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ]);
  const fcWithNull: FeatureCollection<Polygon | null> = {
    type: "FeatureCollection",
    features: [{ type: "Feature", properties: {}, geometry: null }, unitSq],
  };
  t.equal(
    area(fcWithNull),
    area(unitSq),
    "FeatureCollection([nullFeat, poly]) skips null feature"
  );

  // 5. Exact antimeridian seam edge [180, 0] -> [-180, 1] (zero longitude jump)
  const seamRect = polygon([
    [
      [179, 0],
      [180, 0],
      [-180, 1],
      [179, 1],
      [179, 0],
    ],
  ]);
  const refSeamRect = polygon([
    [
      [179, 0],
      [180, 0],
      [180, 1],
      [179, 1],
      [179, 0],
    ],
  ]);
  const seamArea = area(seamRect);
  const refSeamArea = area(refSeamRect);
  t.true(
    Math.abs(seamArea - refSeamArea) / refSeamArea < 1e-9,
    `exact antimeridian seam [180,0]->[-180,1] matches [179..180] square (${seamArea} vs ${refSeamArea})`
  );

  // 6. Antimeridian polygon vertex rotation consistency across all 4 starting vertices
  const amVerts = [
    [179, 0],
    [-179, 0],
    [-179, 1],
    [179, 1],
  ];
  const baseAmArea = area(polygon([[...amVerts, amVerts[0]]]));
  let maxRotRelDiff = 0;
  for (let shift = 1; shift < amVerts.length; shift++) {
    const rot = [...amVerts.slice(shift), ...amVerts.slice(0, shift)];
    rot.push(rot[0]);
    const rotArea = area(polygon([rot]));
    const rel = Math.abs(rotArea - baseAmArea) / baseAmArea;
    if (rel > maxRotRelDiff) maxRotRelDiff = rel;
  }
  t.true(
    maxRotRelDiff < 1e-9,
    `antimeridian polygon area is invariant under vertex rotation (maxRelDiff=${maxRotRelDiff})`
  );

  t.end();
});

test("turf-area -- cross-equator zonal bands, south micro polar cap, and exact antimeridian geodesics", (t) => {
  const makeLatRing = (lat: number, reverse = false): [number, number][] => {
    const ring: [number, number][] = [];
    for (let k = 0; k < 36; k++) {
      ring.push([-180 + (360 * k) / 36, lat]);
    }
    ring.push([-180, lat]);
    if (reverse) {
      ring.reverse();
    }
    return ring;
  };

  // Exact GeographicLib Geodesic(earthRadius=6371008.8, f=0) areas for 36-vertex geodesic rings:
  // #1a Symmetric cross-equator zonal band [-10, +10] (CCW -10 outer + CW +10 hole)
  const expectedBandM10P10 = 88790705205789.25;
  const bandM10P10 = polygon([makeLatRing(-10, false), makeLatRing(10, true)]);
  const areaBandM10P10 = area(bandM10P10);
  t.true(
    Math.abs(areaBandM10P10 - expectedBandM10P10) / expectedBandM10P10 < 1e-9,
    `#1a symmetric cross-equator band [-10,+10] matches Geodesic sphere within 1e-9 (got ${areaBandM10P10}, expected ${expectedBandM10P10})`
  );

  // #1b Asymmetric cross-equator zonal bands [-10, +20] and [-20, +10]
  const expectedBandAsym = 131817768545645.84;
  const bandM10P20 = polygon([makeLatRing(-10, false), makeLatRing(20, true)]);
  const bandM20P10 = polygon([makeLatRing(-20, false), makeLatRing(10, true)]);
  const areaBandM10P20 = area(bandM10P20);
  const areaBandM20P10 = area(bandM20P10);
  t.true(
    Math.abs(areaBandM10P20 - expectedBandAsym) / expectedBandAsym < 1e-9,
    `#1b asymmetric cross-equator band [-10,+20] matches Geodesic sphere within 1e-9 (got ${areaBandM10P20}, expected ${expectedBandAsym})`
  );
  t.true(
    Math.abs(areaBandM20P10 - expectedBandAsym) / expectedBandAsym < 1e-9,
    `#1b asymmetric cross-equator band [-20,+10] matches Geodesic sphere within 1e-9 (got ${areaBandM20P10}, expected ${expectedBandAsym})`
  );

  // #1c Reversed-winding (CW +10 outer + CCW -10 hole) and same-winding (CCW -10 outer + CCW +10 hole)
  const bandRev = polygon([makeLatRing(10, true), makeLatRing(-10, false)]);
  const bandSameWinding = polygon([
    makeLatRing(-10, false),
    makeLatRing(10, false),
  ]);
  const areaBandRev = area(bandRev);
  const areaBandSameWinding = area(bandSameWinding);
  t.true(
    Math.abs(areaBandRev - expectedBandM10P10) / expectedBandM10P10 < 1e-9,
    `#1c reversed-winding band [+10 CW, -10 CCW] matches Geodesic sphere within 1e-9 (got ${areaBandRev}, expected ${expectedBandM10P10})`
  );
  t.true(
    Math.abs(areaBandSameWinding - expectedBandM10P10) / expectedBandM10P10 <
      1e-9,
    `#1c same-winding band [-10 CCW, +10 CCW] matches Geodesic sphere within 1e-9 (got ${areaBandSameWinding}, expected ${expectedBandM10P10})`
  );

  // #1d Southern hemisphere complementary zonal band [-50, -10]
  const expectedBandM50M10 = 151176196627964.75;
  const bandSouthComp = polygon([
    makeLatRing(-50, false),
    makeLatRing(-10, true),
  ]);
  const bandSouthStd = polygon([
    makeLatRing(-10, true),
    makeLatRing(-50, false),
  ]);
  const areaSouthComp = area(bandSouthComp);
  const areaSouthStd = area(bandSouthStd);
  t.true(
    Math.abs(areaSouthComp - expectedBandM50M10) / expectedBandM50M10 < 1e-9,
    `#1d south complementary band [-50 CCW, -10 CW] matches Geodesic sphere within 1e-9 (got ${areaSouthComp}, expected ${expectedBandM50M10})`
  );
  t.true(
    Math.abs(areaSouthStd - expectedBandM50M10) / expectedBandM50M10 < 1e-9,
    `#1d south standard band [-10 CW, -50 CCW] matches Geodesic sphere within 1e-9 (got ${areaSouthStd}, expected ${expectedBandM50M10})`
  );
  t.true(
    Math.abs(areaSouthComp - areaSouthStd) / expectedBandM50M10 < 1e-12,
    `#1d south complementary and standard bands agree within 1e-12 (${areaSouthComp} vs ${areaSouthStd})`
  );

  // #1e South pole 11cm micro polar cap (-89.999999S) CW & CCW without +4*pi cancellation
  const southNanoCcw = polygon([
    [
      [0, -89.999999],
      [120, -89.999999],
      [-120, -89.999999],
      [0, -89.999999],
    ],
  ]);
  const southNanoCw = polygon([
    [
      [0, -89.999999],
      [-120, -89.999999],
      [120, -89.999999],
      [0, -89.999999],
    ],
  ]);
  const expectedSouthNano = 0.0160617564;
  const southNanoAreaCcw = area(southNanoCcw);
  const southNanoAreaCw = area(southNanoCw);
  t.true(
    Number.isFinite(southNanoAreaCcw) &&
      Math.abs(southNanoAreaCcw - expectedSouthNano) / expectedSouthNano < 1e-4,
    `#1e -89.999999S 11cm south polar cap stays accurate without +4*pi cancellation (got ${southNanoAreaCcw})`
  );
  t.true(
    Number.isFinite(southNanoAreaCw) &&
      Math.abs(southNanoAreaCcw - southNanoAreaCw) / expectedSouthNano < 1e-12,
    `#1e -89.999999S south polar cap CW and CCW match within 1e-12 (${southNanoAreaCcw} vs ${southNanoAreaCw})`
  );

  // #4A High-latitude wide-span antimeridian triangle (exact geodesic vs CD +63% overshoot)
  const highLatAmTri = polygon([
    [
      [100, 80],
      [-100, 80],
      [180, 85],
      [100, 80],
    ],
  ]);
  const expectedHighLatTri = 396295244069.56;
  const areaHighLatTri = area(highLatAmTri);
  t.true(
    Math.abs(areaHighLatTri - expectedHighLatTri) / expectedHighLatTri < 1e-9,
    `#4A high-lat wide antimeridian triangle matches Geodesic sphere within 1e-9 (got ${areaHighLatTri}, expected ${expectedHighLatTri})`
  );

  // #4B Mid-latitude antimeridian rectangle (exact geodesic < 1e-6 vs CD ~2e-4 error)
  const midLatAmRect = polygon([
    [
      [178, 40],
      [-178, 40],
      [-178, 45],
      [178, 45],
      [178, 40],
    ],
  ]);
  const expectedMidLatRect = 182233943633.07;
  const areaMidLatRect = area(midLatAmRect);
  t.true(
    Math.abs(areaMidLatRect - expectedMidLatRect) / expectedMidLatRect < 1e-6,
    `#4B mid-lat antimeridian rect matches Geodesic sphere within 1e-6 (got ${areaMidLatRect}, expected ${expectedMidLatRect})`
  );

  t.end();
});

test("turf-area -- unwrapped polar rings and same-winding complement zonal bands", (t) => {
  const makeLatRing = (lat: number, reverse = false): [number, number][] => {
    const ring: [number, number][] = [];
    for (let k = 0; k < 36; k++) {
      ring.push([-180 + (360 * k) / 36, lat]);
    }
    ring.push([-180, lat]);
    if (reverse) {
      ring.reverse();
    }
    return ring;
  };

  // Exact GeographicLib Geodesic(earthRadius=6371008.8, f=0) areas for 3-vertex polar rings:
  // 30N cap = 81,213,562,422,433.62 m^2; 60N cap = 15,684,812,862,402.188 m^2;
  // Total sphere = 510,065,880,972,871.8 m^2.
  const expectedBand30N30S = 347638756128004.6;
  const expectedBand30N60N = 65528749560031.44;
  const expectedCap30N = 81213562422433.625;

  const unwrap30N: [number, number][] = [
    [0, 30],
    [120, 30],
    [240, 30],
    [360, 30],
    [0, 30],
  ];
  const unwrap30NCw: [number, number][] = [...unwrap30N].reverse();
  const unwrapNeg30NCw: [number, number][] = [
    [0, 30],
    [-120, 30],
    [-240, 30],
    [-360, 30],
    [0, 30],
  ];
  const unwrapM30S: [number, number][] = [
    [0, -30],
    [120, -30],
    [240, -30],
    [360, -30],
    [0, -30],
  ];
  const wrapM30SCw: [number, number][] = [
    [0, -30],
    [-120, -30],
    [120, -30],
    [0, -30],
  ];
  const wrap30NCcw: [number, number][] = [
    [0, 30],
    [120, 30],
    [-120, 30],
    [0, 30],
  ];
  const wrap30NCw: [number, number][] = [...wrap30NCcw].reverse();
  const wrap60NCw: [number, number][] = [
    [0, 60],
    [-120, 60],
    [120, 60],
    [0, 60],
  ];
  const wrap60NCcw: [number, number][] = [...wrap60NCw].reverse();
  const unwrap60NCw: [number, number][] = [
    [360, 60],
    [240, 60],
    [120, 60],
    [0, 60],
    [360, 60],
  ];

  // 1. Unwrapped polar ring [0,30]..[360,30] paired with -30S hole (wrapped & unwrapped)
  const areaUnwrapCrossWrapHole = area(polygon([unwrap30N, wrapM30SCw]));
  const areaUnwrapCrossUnwrapHole = area(polygon([unwrap30N, unwrapM30S]));
  t.true(
    Math.abs(areaUnwrapCrossWrapHole - expectedBand30N30S) /
      expectedBand30N30S <
      1e-9,
    `unwrapped 30N + wrapped -30S band matches sphere within 1e-9 (got ${areaUnwrapCrossWrapHole})`
  );
  t.true(
    Math.abs(areaUnwrapCrossUnwrapHole - expectedBand30N30S) /
      expectedBand30N30S <
      1e-9,
    `unwrapped 30N + unwrapped -30S band matches sphere within 1e-9 (got ${areaUnwrapCrossUnwrapHole})`
  );

  // 2. Negative unwrapped polar ring [0,30]..[-360,30] (+360 wrap in analyzeRing & erikssonTotal)
  const areaNegUnwrap = area(polygon([unwrapNeg30NCw]));
  const areaWrap30N = area(polygon([wrap30NCcw]));
  t.true(
    Math.abs(areaNegUnwrap - expectedCap30N) / expectedCap30N < 1e-9 &&
      Math.abs(areaNegUnwrap - areaWrap30N) / areaWrap30N < 1e-12,
    `negative unwrapped 30N cap matches wrapped 30N cap (${areaNegUnwrap} vs ${areaWrap30N})`
  );

  // 3. Unwrapped & wrapped complement northern band: 60N CW + 30N CCW and same-winding 60N CW + 30N CW
  const area60Cw30CcwWrap = area(polygon([wrap60NCw, wrap30NCcw]));
  const area60Cw30CwWrap = area(polygon([wrap60NCw, wrap30NCw]));
  const area60Cw30CcwUnwrap = area(polygon([unwrap60NCw, unwrap30N]));
  const area60Cw30CwUnwrap = area(polygon([unwrap60NCw, unwrap30NCw]));
  const area60Cw30NegCwUnwrap = area(polygon([unwrap60NCw, unwrapNeg30NCw]));
  for (const [label, got] of [
    ["wrapped [60N CW, 30N CCW]", area60Cw30CcwWrap],
    ["wrapped same-winding [60N CW, 30N CW]", area60Cw30CwWrap],
    ["unwrapped [60N CW, 30N CCW]", area60Cw30CcwUnwrap],
    ["unwrapped same-winding [60N CW, 30N CW]", area60Cw30CwUnwrap],
    [
      "unwrapped neg same-winding [60N CW, -360..0 30N CW]",
      area60Cw30NegCwUnwrap,
    ],
  ] as const) {
    t.true(
      Math.abs(got - expectedBand30N60N) / expectedBand30N60N < 1e-9,
      `${label} matches Geodesic sphere within 1e-9 (got ${got}, expected ${expectedBand30N60N})`
    );
  }
  t.true(
    Math.abs(area60Cw30CwWrap - area60Cw30CcwWrap) / expectedBand30N60N < 1e-12,
    `same-winding [60N CW, 30N CW] matches opposite-winding [60N CW, 30N CCW] within 1e-12`
  );

  // 4. Same-winding 36-vertex northern & southern complement zonal bands
  const expectedBandP80P85 = 2889739610473.1875;
  const expectedBandM50M10 = 151176196627964.75;
  const areaNorthSameCw = area(
    polygon([makeLatRing(85, true), makeLatRing(80, true)])
  );
  const areaSouthSameCcw = area(
    polygon([makeLatRing(-50, false), makeLatRing(-10, false)])
  );
  t.true(
    Math.abs(areaNorthSameCw - expectedBandP80P85) / expectedBandP80P85 < 1e-9,
    `same-winding 36-pt northern complement [85N CW, 80N CW] matches sphere within 1e-9 (got ${areaNorthSameCw})`
  );
  t.true(
    Math.abs(areaSouthSameCcw - expectedBandM50M10) / expectedBandM50M10 < 1e-9,
    `same-winding 36-pt southern complement [-50S CCW, -10S CCW] matches sphere within 1e-9 (got ${areaSouthSameCcw})`
  );

  // 5. Same-hemisphere oversized polar holes MUST still return 0 (never complement!)
  const oversizedCases: Array<
    [string, [number, number][], [number, number][]]
  > = [
    ["[+85N CCW, +80N CW]", makeLatRing(85, false), makeLatRing(80, true)],
    ["[+85N CCW, +80N CCW]", makeLatRing(85, false), makeLatRing(80, false)],
    ["[+60N CCW, +30N CW]", wrap60NCcw, wrap30NCw],
    ["[+60N CCW, +30N CCW]", wrap60NCcw, wrap30NCcw],
    ["[-85S CW, -80S CCW]", makeLatRing(-85, true), makeLatRing(-80, false)],
    ["[-85S CW, -80S CW]", makeLatRing(-85, true), makeLatRing(-80, true)],
    ["[-50S CW, -10S CCW]", makeLatRing(-50, true), makeLatRing(-10, false)],
    ["[-50S CW, -10S CW]", makeLatRing(-50, true), makeLatRing(-10, true)],
  ];
  for (const [label, outerRing, holeRing] of oversizedCases) {
    t.equal(
      area(polygon([outerRing, holeRing])),
      0,
      `oversized same-hemisphere polar hole ${label} returns 0`
    );
  }

  // 6. Half-hemisphere non-polar rectangle [0..180, 0..10] must NOT be misclassified as polar
  const halfHemiRect = polygon([
    [
      [0, 0],
      [180, 0],
      [180, 10],
      [0, 10],
      [0, 0],
    ],
  ]);
  const expectedHalfHemi =
    Math.PI * earthRadius * earthRadius * Math.sin((10 * Math.PI) / 180);
  const gotHalfHemi = area(halfHemiRect);
  t.true(
    Math.abs(gotHalfHemi - expectedHalfHemi) / expectedHalfHemi < 1e-6,
    `half-hemisphere [0..180, 0..10] rect is not misclassified as polar (got ${gotHalfHemi}, expected ${expectedHalfHemi})`
  );

  // 7. Non-polar [0,360] / [-360,0] / mixed-alias polygons with |rawDelta| > 180
  // Exact GeographicLib Geodesic(earthRadius=6371008.8, f=0) areas and [-180,180] equivalents
  const aliasCases: Array<{
    name: string;
    poly: Feature<Polygon>;
    equivPoly: Feature<Polygon>;
    expectedSphere: number;
    equivTol: number;
  }> = [
    {
      name: "pmBox",
      poly: polygon([
        [
          [359, 0],
          [1, 0],
          [1, 1],
          [359, 1],
          [359, 0],
        ],
      ]),
      equivPoly: polygon([
        [
          [-1, 0],
          [1, 0],
          [1, 1],
          [-1, 1],
          [-1, 0],
        ],
      ]),
      expectedSphere: 24729946633.95555,
      equivTol: 2e-4,
    },
    {
      name: "polyD",
      poly: polygon([
        [
          [10, 0],
          [350, 0],
          [350, 10],
          [10, 10],
          [10, 0],
        ],
      ]),
      equivPoly: polygon([
        [
          [10, 0],
          [-10, 0],
          [-10, 10],
          [10, 10],
          [10, 0],
        ],
      ]),
      expectedSphere: 2484847512744.7085,
      equivTol: 1e-2,
    },
    {
      name: "negPmBox",
      poly: polygon([
        [
          [-359, 0],
          [-1, 0],
          [-1, 1],
          [-359, 1],
          [-359, 0],
        ],
      ]),
      equivPoly: polygon([
        [
          [1, 0],
          [-1, 0],
          [-1, 1],
          [1, 1],
          [1, 0],
        ],
      ]),
      expectedSphere: 24729946633.95555,
      equivTol: 2e-4,
    },
    {
      name: "mixedAlias",
      poly: polygon([
        [
          [185, 0],
          [-174, 0],
          [-174, 1],
          [185, 1],
          [185, 0],
        ],
      ]),
      equivPoly: polygon([
        [
          [-175, 0],
          [-174, 0],
          [-174, 1],
          [-175, 1],
          [-175, 0],
        ],
      ]),
      expectedSphere: 12364031909.465616,
      equivTol: 2e-4,
    },
    {
      name: "holedPmBox",
      poly: polygon([
        [
          [-5, -5],
          [5, -5],
          [5, 5],
          [-5, 5],
          [-5, -5],
        ],
        [
          [359, 0],
          [1, 0],
          [1, 1],
          [359, 1],
          [359, 0],
        ],
      ]),
      equivPoly: polygon([
        [
          [-5, -5],
          [5, -5],
          [5, 5],
          [-5, 5],
          [-5, -5],
        ],
        [
          [-1, 0],
          [1, 0],
          [1, 1],
          [-1, 1],
          [-1, 0],
        ],
      ]),
      expectedSphere: 1213256172111.0908,
      equivTol: 5e-3,
    },
    {
      name: "wide250",
      poly: polygon([
        [
          [0, 0],
          [250, 0],
          [250, 10],
          [0, 10],
          [0, 0],
        ],
      ]),
      equivPoly: polygon([
        [
          [125, 0],
          [-125, 0],
          [-125, 10],
          [125, 10],
          [125, 0],
        ],
      ]),
      expectedSphere: 19734007143030.535,
      equivTol: 1e-12,
    },
    {
      name: "rawDelta718",
      poly: polygon([
        [
          [-359, 0],
          [359, 0],
          [359, 1],
          [-359, 1],
          [-359, 0],
        ],
      ]),
      equivPoly: polygon([
        [
          [1, 0],
          [-1, 0],
          [-1, 1],
          [1, 1],
          [1, 0],
        ],
      ]),
      expectedSphere: 24729946633.95555,
      equivTol: 2e-4,
    },
  ];
  for (const {
    name,
    poly,
    equivPoly,
    expectedSphere,
    equivTol,
  } of aliasCases) {
    const got = area(poly);
    const equiv = area(equivPoly);
    t.true(
      Math.abs(got - expectedSphere) / expectedSphere < 1e-9,
      `${name} matches GeographicLib sphere within 1e-9 (got ${got}, expected ${expectedSphere})`
    );
    t.true(
      Math.abs(got - equiv) / equiv < equivTol,
      `${name} matches [-180,180] equivalent within ${equivTol} (got ${got}, equiv ${equiv})`
    );
  }

  t.end();
});
