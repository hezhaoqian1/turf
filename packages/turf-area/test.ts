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

  // 1. Unwrapped polar ring [360,30]..[0,30] CW (enclosing South complement) paired with -30S hole
  const areaUnwrapCrossWrapHole = area(polygon([unwrap30NCw, wrapM30SCw]));
  const areaUnwrapCrossUnwrapHole = area(polygon([unwrap30NCw, unwrapM30S]));
  const areaUnwrapSouthCrossNorthHole = area(polygon([unwrapM30S, wrap30NCw]));
  t.true(
    Math.abs(areaUnwrapCrossWrapHole - expectedBand30N30S) /
      expectedBand30N30S <
      1e-9,
    `unwrapped 30N CW + wrapped -30S band matches sphere within 1e-9 (got ${areaUnwrapCrossWrapHole})`
  );
  t.true(
    Math.abs(areaUnwrapCrossUnwrapHole - expectedBand30N30S) /
      expectedBand30N30S <
      1e-9,
    `unwrapped 30N CW + unwrapped -30S band matches sphere within 1e-9 (got ${areaUnwrapCrossUnwrapHole})`
  );
  t.true(
    Math.abs(areaUnwrapSouthCrossNorthHole - expectedBand30N30S) /
      expectedBand30N30S <
      1e-9,
    `unwrapped -30S CCW + wrapped 30N band matches sphere within 1e-9 (got ${areaUnwrapSouthCrossNorthHole})`
  );
  t.equal(
    area(polygon([unwrap30N, wrapM30SCw])),
    0,
    "unwrapped 30N CCW (North cap) + oversized -30S hole returns 0 consistently across equator"
  );
  t.equal(
    area(polygon([unwrap30N, unwrapM30S])),
    0,
    "unwrapped 30N CCW (North cap) + oversized unwrapped -30S hole returns 0 consistently"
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

test("turf-area -- >2*pi non-polar antimeridian rings, commutative multi-polar holes, and equator mirror symmetry", (t) => {
  // 1. >2*pi non-polar ring [-170..170]x[-80..80] (edges <= 110 deg) rotated +20 deg across +-180
  const makeHugeRing = (
    shiftDeg: number,
    wrapTo180: boolean,
    reverse = false
  ): [number, number][] => {
    const botLons = [-170, -60, 60, 170];
    const topLons = [170, 60, -60, -170];
    const norm = (x: number): number => {
      if (!wrapTo180) return x;
      const w = ((((x + 180) % 360) + 360) % 360) - 180;
      return w === -180 && x > 0 ? 180 : w;
    };
    const ring: [number, number][] = [
      ...botLons.map((x): [number, number] => [norm(x + shiftDeg), -80]),
      ...topLons.map((x): [number, number] => [norm(x + shiftDeg), 80]),
    ];
    ring.push([ring[0][0], ring[0][1]]);
    if (reverse) ring.reverse();
    return ring;
  };
  // Exact GeographicLib Geodesic(6371008.8, 0) areas:
  // huge3Seg = 478,306,849,783,635.6 m^2; hole [-40..40, -20..20] = 45,375,731,371,386.32 m^2
  const expectedHugeSphere = 478306849783635.6;
  const expectedHoleSphere = 45375731371386.32;
  const expectedHugeWithHole = expectedHugeSphere - expectedHoleSphere;
  const centerHole: [number, number][] = [
    [-40, -20],
    [-40, 20],
    [40, 20],
    [40, -20],
    [-40, -20],
  ];

  const hugeCrossAmCcw = polygon([makeHugeRing(20, true, false)]);
  const hugeCrossAmCw = polygon([makeHugeRing(20, true, true)]);
  const hugeUnwrapCcw = polygon([makeHugeRing(180, false, false)]);
  const hugeUnwrapCw = polygon([makeHugeRing(180, false, true)]);
  const hugeCrossAmHoled = polygon([makeHugeRing(20, true, false), centerHole]);

  for (const [label, feat, expected] of [
    ["hugeCrossAM CCW", hugeCrossAmCcw, expectedHugeSphere],
    ["hugeCrossAM CW", hugeCrossAmCw, expectedHugeSphere],
    ["hugeUnwrap [10..350] CCW", hugeUnwrapCcw, expectedHugeSphere],
    ["hugeUnwrap [10..350] CW", hugeUnwrapCw, expectedHugeSphere],
    ["hugeCrossAM with hole", hugeCrossAmHoled, expectedHugeWithHole],
  ] as const) {
    const got = area(feat);
    t.true(
      Math.abs(got - expected) / expected < 1e-9,
      `${label} preserves >2*pi non-polar area within 1e-9 (got ${got}, expected ${expected})`
    );
  }

  // 2. Multi-polar-hole combination must be strictly order-independent and N-S symmetric
  const ring30NCcw: [number, number][] = [
    [0, 30],
    [120, 30],
    [-120, 30],
    [0, 30],
  ];
  const ring30NCw: [number, number][] = [...ring30NCcw].reverse();
  const ring30SCw: [number, number][] = [
    [0, -30],
    [-120, -30],
    [120, -30],
    [0, -30],
  ];
  const ring30SCcw: [number, number][] = [...ring30SCw].reverse();
  const ring60NCw: [number, number][] = [
    [0, 60],
    [-120, 60],
    [120, 60],
    [0, 60],
  ];
  const ring60SCcw: [number, number][] = [
    [0, -60],
    [120, -60],
    [-120, -60],
    [0, -60],
  ];
  const ringEqCw: [number, number][] = [
    [0, 0],
    [-120, 0],
    [120, 0],
    [0, 0],
  ];
  const ringEqCcw: [number, number][] = [...ringEqCw].reverse();

  const orderA = area(polygon([ring30NCcw, ring60NCw, ring60SCcw]));
  const orderB = area(polygon([ring30NCcw, ring60SCcw, ring60NCw]));
  t.equal(
    orderA,
    orderB,
    `multi-polar-hole [30N, 60N, 60S] is strictly order-independent (${orderA} vs ${orderB})`
  );
  const mirrorOrderA = area(polygon([ring30SCw, ring60SCcw, ring60NCw]));
  const mirrorOrderB = area(polygon([ring30SCw, ring60NCw, ring60SCcw]));
  t.equal(
    mirrorOrderA,
    mirrorOrderB,
    `south multi-polar-hole [30S, 60S, 60N] is strictly order-independent (${mirrorOrderA} vs ${mirrorOrderB})`
  );
  t.true(
    Math.abs(orderA - mirrorOrderA) / orderA < 1e-12,
    `north and south multi-polar-hole mirrors match within 1e-12 (${orderA} vs ${mirrorOrderA})`
  );

  // 3. Equator holes must be strictly N-S mirror symmetric
  const expectedBandEq30 =
    2 * Math.PI * earthRadius * earthRadius - 81213562422433.625;
  t.equal(
    area(polygon([ring30NCcw, ringEqCw])),
    0,
    "[30N CCW, 0 deg CW] oversized equator hole returns 0"
  );
  t.equal(
    area(polygon([ring30SCw, ringEqCcw])),
    0,
    "exact N-S mirror [30S CW, 0 deg CCW] oversized equator hole also returns 0"
  );
  const compNorthEq = area(polygon([ring30NCw, ringEqCcw]));
  const compSouthEq = area(polygon([ring30SCcw, ringEqCw]));
  t.true(
    Math.abs(compNorthEq - expectedBandEq30) / expectedBandEq30 < 1e-9 &&
      Math.abs(compSouthEq - expectedBandEq30) / expectedBandEq30 < 1e-9 &&
      Math.abs(compNorthEq - compSouthEq) / expectedBandEq30 < 1e-12,
    `complement equator bands [30N CW, 0 CCW] and [30S CCW, 0 CW] are symmetric (${compNorthEq} vs ${compSouthEq})`
  );
  const eqOuterN = area(polygon([ringEqCcw, ring30NCw]));
  const eqOuterS = area(polygon([ringEqCw, ring30SCcw]));
  t.true(
    Math.abs(eqOuterN - expectedBandEq30) / expectedBandEq30 < 1e-9 &&
      Math.abs(eqOuterS - expectedBandEq30) / expectedBandEq30 < 1e-9 &&
      Math.abs(eqOuterN - eqOuterS) / expectedBandEq30 < 1e-12,
    `equator-outer bands [0 CCW, 30N CW] and [0 CW, 30S CCW] are symmetric (${eqOuterN} vs ${eqOuterS})`
  );

  t.end();
});

test("turf-area -- near-full-globe / full-globe 4*pi wrap guard and near-equator deadband alignment", (t) => {
  const fullSphereArea = 4 * Math.PI * earthRadius * earthRadius;
  const makeNearFullRing = (
    lons: number[],
    lat: number,
    reverse = false
  ): [number, number][] => {
    const ring: [number, number][] = [
      ...lons.map((x): [number, number] => [x, -lat]),
      ...[...lons].reverse().map((x): [number, number] => [x, lat]),
    ];
    ring.push([ring[0][0], ring[0][1]]);
    if (reverse) ring.reverse();
    return ring;
  };

  // 1. Strictly interior near-full-globe antimeridian polygons (4*pi and 4*pi + ULP must not wrap via % FOUR_PI)
  const nearFullLons9 = [
    -159.99999999999997, -120, -80, -40, 0, 40, 80, 120, 160,
    -160.00000000000003,
  ];
  const nearFullLons16: number[] = [-159.99999999999997];
  for (let i = 1; i < 16; i++) {
    let lon = -160 + (i * 360) / 16;
    if (lon > 180) lon -= 360;
    nearFullLons16.push(lon);
  }
  nearFullLons16.push(-160.00000000000003);

  for (const [label, lons] of [
    [
      "near-full-globe 9-seg [-159.99999999999997..80..-160.00000000000003]",
      nearFullLons9,
    ],
    ["near-full-globe 16-seg (4*pi + ULP)", nearFullLons16],
  ] as const) {
    const ccwArea = area(
      polygon([makeNearFullRing([...lons], 89.99999999999999, false)])
    );
    const cwArea = area(
      polygon([makeNearFullRing([...lons], 89.99999999999999, true)])
    );
    t.true(
      Math.abs(ccwArea - fullSphereArea) / fullSphereArea < 1e-12,
      `${label} CCW matches ~5.100659e14 m^2 (got ${ccwArea})`
    );
    t.true(
      Math.abs(cwArea - fullSphereArea) / fullSphereArea < 1e-12,
      `${label} CW matches ~5.100659e14 m^2 (got ${cwArea})`
    );
  }

  // 2. Full-globe [0..360] masks (4-seg & 6-seg) and full-globe-with-hole masks
  const world360_4seg = makeNearFullRing([0, 90, 180, 270, 360], 90, false);
  const world360_6seg = makeNearFullRing(
    [0, 60, 120, 180, 240, 300, 360],
    90,
    false
  );
  const world180_4seg = makeNearFullRing([-180, -90, 0, 90, 180], 90, false);
  const hole10x20: [number, number][] = [
    [10, -10],
    [10, 10],
    [20, 10],
    [20, -10],
    [10, -10],
  ];
  // Exact GeographicLib Geodesic(6371008.8, 0) area of full sphere minus [10..20]x[-10..10] hole
  const expectedWorldWithHole = 507599472494933.2;

  for (const [label, ring] of [
    ["world_360_4seg", world360_4seg],
    ["world_360_4seg CW", [...world360_4seg].reverse()],
    ["world_360_6seg", world360_6seg],
    ["world_180_4seg", world180_4seg],
  ] as const) {
    const got = area(polygon([ring]));
    t.true(
      Math.abs(got - fullSphereArea) / fullSphereArea < 1e-12,
      `${label} equals full sphere area (got ${got})`
    );
  }

  for (const [label, ring] of [
    ["world_360_4seg + hole", world360_4seg],
    ["world_360_6seg + hole", world360_6seg],
  ] as const) {
    const got = area(polygon([ring, hole10x20]));
    t.true(
      Math.abs(got - expectedWorldWithHole) / expectedWorldWithHole < 1e-9,
      `${label} equals ~5.076e14 m^2 within 1e-9 (got ${got}, expected ${expectedWorldWithHole})`
    );
  }

  // 3. Near-equator lat = -5e-11 hole must align with oracle eq_eps = 1e-12 * area0 (EQUATOR_CAP_EPS = 1e-12 * FOUR_PI)
  const ring30NCcw: [number, number][] = [
    [0, 30],
    [120, 30],
    [-120, 30],
    [0, 30],
  ];
  const ring30NCw: [number, number][] = [...ring30NCcw].reverse();
  const ring30SCw: [number, number][] = [
    [0, -30],
    [-120, -30],
    [120, -30],
    [0, -30],
  ];
  const ringNearEqNegCw: [number, number][] = [
    [0, -5e-11],
    [-120, -5e-11],
    [120, -5e-11],
    [0, -5e-11],
  ];
  const ringNearEqPosCcw: [number, number][] = [
    [0, 5e-11],
    [120, 5e-11],
    [-120, 5e-11],
    [0, 5e-11],
  ];
  t.equal(
    area(polygon([ring30NCcw, ringNearEqNegCw])),
    0,
    "[30N CCW, -5e-11 CW] near-equator hole returns 0 (aligned with oracle hemi=0)"
  );
  t.equal(
    area(polygon([ring30SCw, ringNearEqPosCcw])),
    0,
    "[30S CW, +5e-11 CCW] N-S mirror near-equator hole also returns 0"
  );
  const expectedBandEq30 =
    2 * Math.PI * earthRadius * earthRadius - 81213562422433.625;
  const compNearEq = area(polygon([ring30NCw, [...ringNearEqNegCw].reverse()]));
  t.true(
    Math.abs(compNearEq - expectedBandEq30) / expectedBandEq30 < 1e-9,
    `[30N CW, -5e-11 CCW] complement band stays accurate (${compNearEq})`
  );

  t.end();
});

test("turf-area -- equatorial continuity, hemisphere winding consistency, >180 lon-span shift invariance, and non-finite guards", (t) => {
  const makeTri = (lat: number, cw = false): [number, number][] => {
    const r: [number, number][] = [
      [0, lat],
      [120, lat],
      [-120, lat],
      [0, lat],
    ];
    return cw ? r.reverse() : r;
  };

  // C-4a: Strictly continuous across equator for both [30N CCW, lat] and [30N CW, lat] (zero 1.738e14 m^2 cliff)
  const r30nCcw = makeTri(30, false);
  const r30nCw = makeTri(30, true);
  const lats = [1e-10, 0, -5e-11, -6e-11, -7e-11, -1e-10];
  const valsCcw = lats.map((lat) =>
    area(polygon([r30nCcw, makeTri(lat, true)]))
  );
  const valsCw = lats.map((lat) =>
    area(polygon([r30nCw, makeTri(lat, false)]))
  );
  for (let i = 0; i < lats.length; i++) {
    t.equal(
      valsCcw[i],
      0,
      `[30N CCW, lat=${lats[i]} CW] stays smoothly 0 across equator`
    );
    if (i > 0) {
      t.true(
        valsCw[i] > valsCw[i - 1] && valsCw[i] - valsCw[i - 1] < 1e4,
        `[30N CW, lat=${lats[i]} CCW] increases smoothly across equator (${valsCw[i - 1]} -> ${valsCw[i]})`
      );
    }
  }

  // C-4b: Same-hemisphere and opposite-hemisphere polar rings obey the exact same RFC 7946 outer-winding rule
  const r60nCw = makeTri(60, true);
  const r60nCcw = makeTri(60, false);
  const r10sCw = makeTri(-10, true);
  const r10sCcw = makeTri(-10, false);
  t.true(
    area(polygon([r60nCw, r30nCcw])) > 6.5e13,
    "[60N CW, 30N CCW] encloses South complement band"
  );
  t.equal(
    area(polygon([r60nCcw, r30nCw])),
    0,
    "[60N CCW, 30N CW] oversized hole returns 0"
  );
  t.true(
    area(polygon([r30nCw, r10sCcw])) > 2.4e14,
    "[30N CW, 10S CCW] encloses South complement band"
  );
  t.equal(
    area(polygon([r30nCcw, r10sCw])),
    0,
    "[30N CCW, 10S CW] oversized opposite-hemisphere hole returns 0 consistently"
  );
  t.true(
    area(polygon([r10sCcw, r30nCw])) > 2.4e14,
    "[10S CCW, 30N CW] encloses North complement band"
  );
  t.equal(
    area(polygon([r10sCw, r30nCcw])),
    0,
    "[10S CW, 30N CCW] oversized opposite-hemisphere hole returns 0 consistently"
  );

  // Micro South Pole annulus matches North Pole mirror without 4*pi cancellation
  const southMicroAnn = area(
    polygon([makeTri(-89.9999, true), makeTri(-89.99999, false)])
  );
  const northMicroAnn = area(
    polygon([makeTri(89.9999, false), makeTri(89.99999, true)])
  );
  t.true(
    Math.abs(southMicroAnn - northMicroAnn) / northMicroAnn < 1e-12,
    `South pole micro annulus matches North pole mirror within 1e-12 (${southMicroAnn} vs ${northMicroAnn})`
  );

  // C-9a: +180 deg longitude shift invariance for >180 deg span polygons (zero +115% model cliff)
  const band180 = polygon([
    [
      [-180, 60],
      [-60, 60],
      [60, 60],
      [180, 60],
      [180, 80],
      [60, 80],
      [-60, 80],
      [-180, 80],
      [-180, 60],
    ],
  ]);
  const band360 = polygon([
    [
      [0, 60],
      [120, 60],
      [240, 60],
      [360, 60],
      [360, 80],
      [240, 80],
      [120, 80],
      [0, 80],
      [0, 60],
    ],
  ]);
  const aBand180 = area(band180);
  const aBand360 = area(band360);
  t.true(
    Math.abs(aBand180 - aBand360) / aBand360 < 1e-12 &&
      Math.abs(aBand180 - 14064269194738.477) / 14064269194738.477 < 1e-9,
    `band180 matches +180-shifted band360 exact sphere area (${aBand180} vs ${aBand360})`
  );

  const hugeNoAm = polygon([
    [
      [-170, -80],
      [-60, -80],
      [60, -80],
      [170, -80],
      [170, 80],
      [60, 80],
      [-60, 80],
      [-170, 80],
      [-170, -80],
    ],
  ]);
  const hugeShift20 = polygon([
    [
      [-150, -80],
      [-40, -80],
      [80, -80],
      [-170, -80],
      [-170, 80],
      [80, 80],
      [-40, 80],
      [-150, 80],
      [-150, -80],
    ],
  ]);
  const aHugeNoAm = area(hugeNoAm);
  const aHugeShift20 = area(hugeShift20);
  t.true(
    Math.abs(aHugeNoAm - aHugeShift20) / aHugeShift20 < 1e-12,
    `huge_no_am matches +20-shifted hugeCrossAM within 1e-12 (${aHugeNoAm} vs ${aHugeShift20})`
  );

  // C-9b: Non-finite coordinates (NaN / +-Infinity) throw clean domain Error instead of propagating NaN
  const assertFiniteError = (fn: () => unknown, label: string) => {
    try {
      fn();
      t.fail(`${label} should throw domain Error`);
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
    () =>
      area({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [Number.NaN, 0],
            [1, 1],
            [0, 1],
            [0, 0],
          ],
        ],
      }),
    "NaN in outer ring"
  );
  assertFiniteError(
    () =>
      area({
        type: "Polygon",
        coordinates: [
          [
            [179, 0],
            [-179, 0],
            [-179, 1],
            [179, 1],
            [179, 0],
          ],
          [
            [179.5, 0.2],
            [Number.NaN, 0.2],
            [-179.5, 0.8],
            [179.5, 0.8],
            [179.5, 0.2],
          ],
        ],
      }),
    "NaN in hole on antimeridian outer"
  );
  assertFiniteError(
    () =>
      area({
        type: "Polygon",
        coordinates: [
          [
            [400, 0],
            [401, 0],
            [Number.POSITIVE_INFINITY, 1],
            [400, 1],
            [400, 0],
          ],
        ],
      }),
    "Infinity after >360 vertex"
  );
  assertFiniteError(
    () =>
      area({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [Number.NEGATIVE_INFINITY, 0],
            [1, 1],
          ],
        ],
      }),
    "-Infinity in 3-vertex short ring"
  );
  assertFiniteError(
    () =>
      area({
        type: "Polygon",
        coordinates: [
          [
            [0, 0, Number.NaN],
            [1, 0, 0],
            [1, 1, 0],
            [0, 1, 0],
            [0, 0, Number.NaN],
          ],
        ],
      }),
    "NaN in 3D z coordinate"
  );
  t.equal(
    area({
      type: "Polygon",
      coordinates: [[[], [1, 0], [1, 1], []]],
    }),
    0,
    "malformed empty positions return 0 without TypeError"
  );

  t.end();
});

test("turf-area -- non-geo outer with wide hole (44-1) and narrow equatorial polar bands (44-2)", (t) => {
  // Raw Chamberlain-Duquette reference (no longitude unwrapping) for non-geographic rings
  const rawCdRing = (ring: [number, number][]): number => {
    const isClosed =
      ring[0][0] === ring[ring.length - 1][0] &&
      ring[0][1] === ring[ring.length - 1][1];
    const n = isClosed ? ring.length - 1 : ring.length;
    const d2r = Math.PI / 180;
    const factor = (earthRadius * earthRadius) / 2;
    let total = 0;
    for (let i = 0; i < n; i++) {
      const lo = ring[i][0] * d2r;
      const mid = ring[(i + 1) % n][1] * d2r;
      const hi = ring[(i + 2) % n][0] * d2r;
      total += (hi - lo) * Math.sin(mid);
    }
    return Math.abs(total * factor);
  };

  // Finding 44-1: Non-geographic outer ring (|lon| > 360 or |lat| > 90) paired with
  // a geographic hole whose span > 180 deg must stay on CD instead of collapsing to 0.
  const nonGeoCases: Array<{
    label: string;
    outer: [number, number][];
    hole: [number, number][];
  }> = [
    {
      label: "[-400..400,0..80] + hole [-95..95,10..70]",
      outer: [
        [-400, 0],
        [400, 0],
        [400, 80],
        [-400, 80],
        [-400, 0],
      ],
      hole: [
        [-95, 10],
        [0, 10],
        [95, 10],
        [95, 70],
        [0, 70],
        [-95, 70],
        [-95, 10],
      ],
    },
    {
      label: "[0..400,0..80] + hole [10..200,10..70]",
      outer: [
        [0, 0],
        [400, 0],
        [400, 80],
        [0, 80],
        [0, 0],
      ],
      hole: [
        [10, 10],
        [105, 10],
        [200, 10],
        [200, 70],
        [105, 70],
        [10, 70],
        [10, 10],
      ],
    },
    {
      label: "[0..250,0..100] + hole [10..200,10..80]",
      outer: [
        [0, 0],
        [250, 0],
        [250, 100],
        [0, 100],
        [0, 0],
      ],
      hole: [
        [10, 10],
        [105, 10],
        [200, 10],
        [200, 80],
        [105, 80],
        [10, 80],
        [10, 10],
      ],
    },
  ];
  for (const { label, outer, hole } of nonGeoCases) {
    const got = area(polygon([outer, hole]));
    const expected = rawCdRing(outer) - rawCdRing(hole);
    const rel = Math.abs(got - expected) / expected;
    t.true(
      got > 0 && rel < 1e-12,
      `44-1 ${label} preserves positive CD area within 1e-12 (got ${got}, expected ${expected})`
    );
  }

  // Empty hole (n === 0) on geographic antimeridian outer must NOT disable exact sphere path
  const amRing: [number, number][] = [
    [179, 0],
    [-179, 0],
    [-179, 1],
    [179, 1],
    [179, 0],
  ];
  t.equal(
    area({ type: "Polygon", coordinates: [amRing, []] }),
    area({ type: "Polygon", coordinates: [amRing] }),
    "44-1 empty hole does not disable exact sphere on geographic antimeridian outer"
  );

  // Finding 44-2: Narrow cross-equator and same-side near-equator polar bands must avoid
  // 2*pi - 2*pi catastrophic cancellation across eps = 1e-6 .. 1e-14 deg.
  const make6 = (lat: number, cw = false): [number, number][] => {
    const ring: [number, number][] = [0, 60, 120, 180, -120, -60].map(
      (lon): [number, number] => [lon, lat]
    );
    if (cw) ring.reverse();
    ring.push(ring[0]);
    return ring;
  };
  const r2 = earthRadius * earthRadius;
  for (const eps of [1e-6, 1e-7, 1e-8, 1e-10, 1e-12, 1e-14]) {
    const s = Math.sin((eps * Math.PI) / 180);
    const exactCross = 24 * Math.atan(s / Math.sqrt(3)) * r2;
    const gotCross = area(polygon([make6(-eps, false), make6(eps, true)]));
    const gotRev = area(polygon([make6(eps, true), make6(-eps, false)]));
    const gotOversized = area(polygon([make6(eps, false), make6(-eps, true)]));
    t.true(
      Math.abs(gotCross - exactCross) / exactCross < 1e-14,
      `44-2 cross-equator [-${eps}, +${eps}] matches analytic within 1e-14 (got ${gotCross}, exact ${exactCross})`
    );
    t.true(
      Math.abs(gotRev - exactCross) / exactCross < 1e-14,
      `44-2 reversed cross-equator [+${eps} CW, -${eps} CCW] matches analytic within 1e-14`
    );
    t.equal(
      gotOversized,
      0,
      `44-2 oversized cross-equator [+${eps} CCW, -${eps} CW] returns 0`
    );

    const s2 = Math.sin((2 * eps * Math.PI) / 180);
    const exactSame =
      12 * (Math.atan(s2 / Math.sqrt(3)) - Math.atan(s / Math.sqrt(3))) * r2;
    const gotNorthSame = area(
      polygon([make6(eps, false), make6(2 * eps, true)])
    );
    const gotSouthSame = area(
      polygon([make6(-2 * eps, false), make6(-eps, true)])
    );
    t.true(
      Math.abs(gotNorthSame - exactSame) / exactSame < 1e-14 &&
        Math.abs(gotSouthSame - exactSame) / exactSame < 1e-14,
      `44-2 same-side near-equator [${eps}, ${2 * eps}] matches analytic within 1e-14`
    );
  }

  t.end();
});

test("turf-area -- CD fallback does not unwrap polar rings mixed with non-geo rings (61-1)", (t) => {
  const rawCdRing = (ring: [number, number][]): number => {
    const isClosed =
      ring[0][0] === ring[ring.length - 1][0] &&
      ring[0][1] === ring[ring.length - 1][1];
    const n = isClosed ? ring.length - 1 : ring.length;
    const d2r = Math.PI / 180;
    const factor = (earthRadius * earthRadius) / 2;
    let total = 0;
    for (let i = 0; i < n; i++) {
      const lo = ring[i][0] * d2r;
      const mid = ring[(i + 1) % n][1] * d2r;
      const hi = ring[(i + 2) % n][0] * d2r;
      total += (hi - lo) * Math.sin(mid);
    }
    return Math.abs(total * factor);
  };

  const polarNorthCcw: [number, number][] = [
    [0, 80],
    [120, 85],
    [-120, 75],
    [0, 80],
  ];
  const polarNorthCw: [number, number][] = [...polarNorthCcw].reverse();
  const polarSouthCcw: [number, number][] = [
    [0, -80],
    [120, -85],
    [-120, -75],
    [0, -80],
  ];
  const polarSouthCw: [number, number][] = [...polarSouthCcw].reverse();

  const nonGeoLonHoleNorth: [number, number][] = [
    [500, 82],
    [501, 82],
    [501, 83],
    [500, 83],
    [500, 82],
  ];
  const nonGeoLatHoleNorth: [number, number][] = [
    [0, 95],
    [1, 95],
    [1, 96],
    [0, 96],
    [0, 95],
  ];
  const nonGeoLonHoleSouth: [number, number][] = [
    [500, -82],
    [501, -82],
    [501, -83],
    [500, -83],
    [500, -82],
  ];
  const nonGeoLatHoleSouth: [number, number][] = [
    [0, -95],
    [1, -95],
    [1, -96],
    [0, -96],
    [0, -95],
  ];

  // 1. [-180, 180] polar outer (North/South, CCW/CW) + non-geo hole (|lon| > 360 and |lat| > 90)
  const polarOuterCases: Array<{
    label: string;
    ccw: [number, number][];
    cw: [number, number][];
    hole: [number, number][];
  }> = [
    {
      label: "North polar outer + |lon|>360 hole",
      ccw: polarNorthCcw,
      cw: polarNorthCw,
      hole: nonGeoLonHoleNorth,
    },
    {
      label: "North polar outer + |lat|>90 hole",
      ccw: polarNorthCcw,
      cw: polarNorthCw,
      hole: nonGeoLatHoleNorth,
    },
    {
      label: "South polar outer + |lon|>360 hole",
      ccw: polarSouthCcw,
      cw: polarSouthCw,
      hole: nonGeoLonHoleSouth,
    },
    {
      label: "South polar outer + |lat|>90 hole",
      ccw: polarSouthCcw,
      cw: polarSouthCw,
      hole: nonGeoLatHoleSouth,
    },
  ];
  for (const { label, ccw, cw, hole } of polarOuterCases) {
    const gotCcw = area(polygon([ccw, hole]));
    const gotCw = area(polygon([cw, hole]));
    const expected = rawCdRing(ccw) - rawCdRing(hole);
    t.true(
      Math.abs(gotCcw - expected) / expected < 1e-14,
      `61-1 ${label} CCW matches raw CD within 1e-14 (got ${gotCcw}, expected ${expected})`
    );
    t.true(
      Math.abs(gotCw - expected) / expected < 1e-14,
      `61-1 ${label} CW matches raw CD within 1e-14 (got ${gotCw}, expected ${expected})`
    );
    t.true(
      Math.abs(gotCcw - gotCw) / expected < 1e-14,
      `61-1 ${label} preserves CW/CCW symmetry (${gotCcw} vs ${gotCw})`
    );
  }

  // 2. Non-geo outer (|lon| > 360 and |lat| > 90) + [-180, 180] polar hole (North/South, CCW/CW)
  const nonGeoLonOuterNorth: [number, number][] = [
    [0, 0],
    [500, 0],
    [500, 85],
    [0, 85],
    [0, 0],
  ];
  const nonGeoLatOuterNorth: [number, number][] = [
    [0, 0],
    [100, 0],
    [100, 95],
    [0, 95],
    [0, 0],
  ];
  const nonGeoLonOuterSouth: [number, number][] = [
    [-500, -85],
    [0, -85],
    [0, 0],
    [-500, 0],
    [-500, -85],
  ];
  const polarHoleCases: Array<{
    label: string;
    outer: [number, number][];
    ccwHole: [number, number][];
    cwHole: [number, number][];
  }> = [
    {
      label: "|lon|>360 outer + North polar hole",
      outer: nonGeoLonOuterNorth,
      ccwHole: polarNorthCcw,
      cwHole: polarNorthCw,
    },
    {
      label: "|lat|>90 outer + North polar hole",
      outer: nonGeoLatOuterNorth,
      ccwHole: polarNorthCcw,
      cwHole: polarNorthCw,
    },
    {
      label: "|lon|>360 outer + South polar hole",
      outer: nonGeoLonOuterSouth,
      ccwHole: polarSouthCcw,
      cwHole: polarSouthCw,
    },
  ];
  for (const { label, outer, ccwHole, cwHole } of polarHoleCases) {
    const gotCcw = area(polygon([outer, ccwHole]));
    const gotCw = area(polygon([outer, cwHole]));
    const expected = rawCdRing(outer) - rawCdRing(ccwHole);
    t.true(
      Math.abs(gotCcw - expected) / expected < 1e-14,
      `61-1 ${label} CCW matches raw CD within 1e-14 (got ${gotCcw}, expected ${expected})`
    );
    t.true(
      Math.abs(gotCw - expected) / expected < 1e-14,
      `61-1 ${label} CW matches raw CD within 1e-14 (got ${gotCw}, expected ${expected})`
    );
  }

  // 3. Non-polar antimeridian & +-180 seam-alias rings paired with non-geo rings still unwrap cleanly
  const amRectWrapped: [number, number][] = [
    [179, 0],
    [-179, 0],
    [-179, 1],
    [179, 1],
    [179, 0],
  ];
  const amRectUnwrapped: [number, number][] = [
    [179, 0],
    [181, 0],
    [181, 1],
    [179, 1],
    [179, 0],
  ];
  const tinyNonGeoHole: [number, number][] = [
    [500, 0],
    [500.1, 0],
    [500.1, 0.1],
    [500, 0.1],
    [500, 0],
  ];
  const gotAmOuter = area(polygon([amRectWrapped, tinyNonGeoHole]));
  const expectedAmOuter =
    rawCdRing(amRectUnwrapped) - rawCdRing(tinyNonGeoHole);
  t.true(
    Math.abs(gotAmOuter - expectedAmOuter) / expectedAmOuter < 1e-14,
    `61-1 non-polar antimeridian outer + non-geo hole still unwraps cleanly (got ${gotAmOuter}, expected ${expectedAmOuter})`
  );

  const gotAmHole = area(polygon([nonGeoLonOuterNorth, amRectWrapped]));
  const expectedAmHole =
    rawCdRing(nonGeoLonOuterNorth) - rawCdRing(amRectUnwrapped);
  t.true(
    Math.abs(gotAmHole - expectedAmHole) / expectedAmHole < 1e-14,
    `61-1 non-geo outer + non-polar antimeridian hole still unwraps cleanly (got ${gotAmHole}, expected ${expectedAmHole})`
  );

  const seamAliasHole: [number, number][] = [
    [179, 0],
    [180, 0],
    [-180, 1],
    [179, 1],
    [179, 0],
  ];
  const seamRefHole: [number, number][] = [
    [179, 0],
    [180, 0],
    [180, 1],
    [179, 1],
    [179, 0],
  ];
  const gotSeamHole = area(polygon([nonGeoLatOuterNorth, seamAliasHole]));
  const expectedSeamHole =
    rawCdRing(nonGeoLatOuterNorth) - rawCdRing(seamRefHole);
  t.true(
    Math.abs(gotSeamHole - expectedSeamHole) / expectedSeamHole < 1e-14,
    `61-1 non-geo outer + non-polar +-180 seam-alias hole still unwraps cleanly (got ${gotSeamHole}, expected ${expectedSeamHole})`
  );

  t.end();
});

test("turf-area -- +-180 aliasing, over-pole edges, pole-vertex wedges, and both-poles polygons (MAJOR-1)", (t) => {
  // Exact GeographicLib Geodesic(earthRadius=6371008.8, f=0) references:
  const expectedA = 113347973549527.06;
  const expectedA2 = 1242714840256.2363;
  const expectedC = 279538320684652.06;
  const expectedAHole = 108474535659322.08;
  const expectedCHole = 269758718743152.28;
  const expectedCap30A2Hole = 79970847582177.31;
  const expectedRepro2Holed = 6492205778651.762;
  const expectedL240 = 212527450405363.22;
  const expectedOverBoth = 240864443792745.03;

  // 1. Pair (A, B): over-North-Pole edge (0,10)->(+-180,10), rotations, and SH mirrors
  const polyA = polygon([
    [
      [0, 10],
      [180, 10],
      [-90, 0],
      [0, 10],
    ],
  ]);
  const polyB = polygon([
    [
      [0, 10],
      [-180, 10],
      [-90, 0],
      [0, 10],
    ],
  ]);
  const polyARev = polygon([
    [
      [0, 10],
      [-90, 0],
      [180, 10],
      [0, 10],
    ],
  ]);
  const polyARotPos = polygon([
    [
      [1, 10],
      [-179, 10],
      [-89, 0],
      [1, 10],
    ],
  ]);
  const polyARotNeg = polygon([
    [
      [-1, 10],
      [179, 10],
      [-91, 0],
      [-1, 10],
    ],
  ]);
  const polyAShift90 = polygon([
    [
      [-90, 10],
      [90, 10],
      [0, 0],
      [-90, 10],
    ],
  ]);
  const polyASouth = polygon([
    [
      [0, -10],
      [180, -10],
      [-90, 0],
      [0, -10],
    ],
  ]);
  const polyBSouth = polygon([
    [
      [0, -10],
      [-180, -10],
      [-90, 0],
      [0, -10],
    ],
  ]);
  const areaA = area(polyA);
  for (const [label, feat] of [
    ["A (+180)", polyA],
    ["B (-180)", polyB],
    ["A reversed", polyARev],
    ["A rotated +1 deg", polyARotPos],
    ["A rotated -1 deg", polyARotNeg],
    ["A shifted -90 deg", polyAShift90],
    ["A SH mirror (+180)", polyASouth],
    ["B SH mirror (-180)", polyBSouth],
  ] as const) {
    const got = area(feat);
    t.true(
      Math.abs(got - expectedA) / expectedA < 1e-12,
      `${label} matches exact sphere within 1e-12 (got ${got}, expected ${expectedA})`
    );
    t.true(
      Math.abs(got - areaA) / areaA < 1e-12,
      `${label} matches A within 1e-12 (${got} vs ${areaA})`
    );
  }

  // 2. Pair (A2, B2): constant-lat 80N / -80S over-pole triangles (no 0.0 m^2 cliff)
  const polyA2 = polygon([
    [
      [0, 80],
      [180, 80],
      [-90, 80],
      [0, 80],
    ],
  ]);
  const polyB2 = polygon([
    [
      [0, 80],
      [-180, 80],
      [-90, 80],
      [0, 80],
    ],
  ]);
  const polyA2South = polygon([
    [
      [0, -80],
      [180, -80],
      [-90, -80],
      [0, -80],
    ],
  ]);
  const polyB2South = polygon([
    [
      [0, -80],
      [-180, -80],
      [-90, -80],
      [0, -80],
    ],
  ]);
  const areaA2 = area(polyA2);
  for (const [label, feat] of [
    ["A2 (+180)", polyA2],
    ["B2 (-180)", polyB2],
    ["A2 SH mirror (+180)", polyA2South],
    ["B2 SH mirror (-180)", polyB2South],
  ] as const) {
    const got = area(feat);
    t.true(
      Math.abs(got - expectedA2) / expectedA2 < 1e-12,
      `${label} matches exact sphere within 1e-12 (got ${got}, expected ${expectedA2})`
    );
    t.true(
      Math.abs(got - areaA2) / areaA2 < 1e-12,
      `${label} matches A2 within 1e-12 (${got} vs ${areaA2})`
    );
  }

  // 3. Pair (C, D): 200-deg pole-vertex meridian wedge (>2*pi*R^2), pole-lon invariance, and SH mirrors
  const polyC = polygon([
    [
      [0, 90],
      [180, -60],
      [-150, -60],
      [20, -60],
      [0, 90],
    ],
  ]);
  const polyD = polygon([
    [
      [0, 90],
      [-180, -60],
      [-150, -60],
      [20, -60],
      [0, 90],
    ],
  ]);
  const polyCLon45 = polygon([
    [
      [45, 90],
      [180, -60],
      [-150, -60],
      [20, -60],
      [45, 90],
    ],
  ]);
  const polyCLonNeg90 = polygon([
    [
      [-90, 90],
      [180, -60],
      [-150, -60],
      [20, -60],
      [-90, 90],
    ],
  ]);
  const polyCSouth = polygon([
    [
      [0, -90],
      [20, 60],
      [-150, 60],
      [180, 60],
      [0, -90],
    ],
  ]);
  const polyDSouth = polygon([
    [
      [0, -90],
      [20, 60],
      [-150, 60],
      [-180, 60],
      [0, -90],
    ],
  ]);
  const areaC = area(polyC);
  for (const [label, feat] of [
    ["C (+180)", polyC],
    ["D (-180)", polyD],
    ["C pole lon=45", polyCLon45],
    ["C pole lon=-90", polyCLonNeg90],
    ["C SH mirror (+180)", polyCSouth],
    ["D SH mirror (-180)", polyDSouth],
  ] as const) {
    const got = area(feat);
    t.true(
      Math.abs(got - expectedC) / expectedC < 1e-12,
      `${label} preserves >2*pi wedge area without 49M km^2 complement flip (got ${got}, expected ${expectedC})`
    );
    t.true(
      Math.abs(got - areaC) / areaC < 1e-12,
      `${label} matches C within 1e-12 (${got} vs ${areaC})`
    );
  }

  // 4. +-180 aliases with holes and 1-pole opposite-enclosing holed caps
  const holeInA: [number, number][] = [
    [-120, 2],
    [-60, 2],
    [-60, 8],
    [-120, 8],
    [-120, 2],
  ];
  const aHoledPos = area(polygon([polyA.geometry.coordinates[0], holeInA]));
  const aHoledNeg = area(polygon([polyB.geometry.coordinates[0], holeInA]));
  t.true(
    Math.abs(aHoledPos - expectedAHole) / expectedAHole < 1e-12 &&
      Math.abs(aHoledPos - aHoledNeg) / expectedAHole < 1e-12,
    `holed A vs B match exact sphere within 1e-12 (${aHoledPos} vs ${aHoledNeg})`
  );

  const holeInC: [number, number][] = [
    [-100, -20],
    [-80, -20],
    [-80, 20],
    [-100, 20],
    [-100, -20],
  ];
  const cHoledPos = area(polygon([polyC.geometry.coordinates[0], holeInC]));
  const cHoledNeg = area(polygon([polyD.geometry.coordinates[0], holeInC]));
  t.true(
    Math.abs(cHoledPos - expectedCHole) / expectedCHole < 1e-12 &&
      Math.abs(cHoledPos - cHoledNeg) / expectedCHole < 1e-12,
    `holed C vs D match exact sphere within 1e-12 (${cHoledPos} vs ${cHoledNeg})`
  );

  const cap30N: [number, number][] = [
    [0, 30],
    [120, 30],
    [-120, 30],
    [0, 30],
  ];
  const cap30A2Pos = area(polygon([cap30N, polyA2.geometry.coordinates[0]]));
  const cap30A2Neg = area(polygon([cap30N, polyB2.geometry.coordinates[0]]));
  t.true(
    Math.abs(cap30A2Pos - expectedCap30A2Hole) / expectedCap30A2Hole < 1e-12 &&
      Math.abs(cap30A2Pos - cap30A2Neg) / expectedCap30A2Hole < 1e-12,
    `polar outer + over-pole A2/B2 hole match within 1e-12 (${cap30A2Pos} vs ${cap30A2Neg})`
  );

  const repro2Outer: [number, number][] = [
    [0, -90],
    [1, 70],
    [120, 70],
    [-120, 70],
    [-1, 70],
    [0, -90],
  ];
  const repro2HoleCw: [number, number][] = [
    [0, -90],
    [-0.5, 80],
    [-120, 80],
    [120, 80],
    [0.5, 80],
    [0, -90],
  ];
  const repro2AreaCw = area(polygon([repro2Outer, repro2HoleCw]));
  const repro2AreaCcw = area(
    polygon([repro2Outer, [...repro2HoleCw].reverse()])
  );
  t.true(
    Math.abs(repro2AreaCw - expectedRepro2Holed) / expectedRepro2Holed < 1e-9 &&
      Math.abs(repro2AreaCcw - expectedRepro2Holed) / expectedRepro2Holed <
        1e-9,
    `1-pole opposite-enclosing holed cap matches exact sphere for CW & CCW holes (${repro2AreaCw} vs ${repro2AreaCcw})`
  );

  // 5. Both-poles polygons with +-180 aliasing
  const l240Pos = area(
    polygon([
      [
        [0, -90],
        [180, 0],
        [-120, 0],
        [0, 90],
        [0, 0],
        [0, -90],
      ],
    ])
  );
  const l240Neg = area(
    polygon([
      [
        [0, -90],
        [-180, 0],
        [-120, 0],
        [0, 90],
        [0, 0],
        [0, -90],
      ],
    ])
  );
  t.true(
    Math.abs(l240Pos - expectedL240) / expectedL240 < 1e-12 &&
      Math.abs(l240Pos - l240Neg) / expectedL240 < 1e-12,
    `both-poles L240 is +-180 invariant (${l240Pos} vs ${l240Neg})`
  );

  const overBothPos = area(
    polygon([
      [
        [0, 10],
        [180, 10],
        [180, -10],
        [0, -10],
        [-90, 0],
        [0, 10],
      ],
    ])
  );
  const overBothNeg = area(
    polygon([
      [
        [0, 10],
        [-180, 10],
        [-180, -10],
        [0, -10],
        [-90, 0],
        [0, 10],
      ],
    ])
  );
  t.true(
    Math.abs(overBothPos - expectedOverBoth) / expectedOverBoth < 1e-12 &&
      Math.abs(overBothPos - overBothNeg) / expectedOverBoth < 1e-12,
    `over-both-poles polygon is +-180 invariant (${overBothPos} vs ${overBothNeg})`
  );

  // 6. Half-hemisphere antipodal [0..+-180, 0..10] aliases stay consistent
  const expectedHalfHemi =
    Math.PI * earthRadius * earthRadius * Math.sin((10 * Math.PI) / 180);
  for (const [label, ring] of [
    [
      "halfHemi +180",
      [
        [0, 0],
        [180, 0],
        [180, 10],
        [0, 10],
        [0, 0],
      ],
    ],
    [
      "halfHemi -180",
      [
        [0, 0],
        [-180, 0],
        [-180, 10],
        [0, 10],
        [0, 0],
      ],
    ],
    [
      "halfHemi mixed +180/-180",
      [
        [0, 0],
        [180, 0],
        [-180, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  ] as const) {
    const got = area(polygon([[...ring.map((p) => [...p])]]));
    t.true(
      Math.abs(got - expectedHalfHemi) / expectedHalfHemi < 1e-12,
      `${label} preserves Chamberlain-Duquette half-hemisphere area (${got})`
    );
  }

  // 7. Non-integer +-180 seam alias (guards against 1-ULP 180.00000000000003 drift flipping needsExactSphere)
  const seamFloatPos = area(
    polygon([
      [
        [154.6195255796, -43.8693267145103],
        [180, -43.8693267145103],
        [180, -35],
        [154.6195255796, -35],
        [154.6195255796, -43.8693267145103],
      ],
    ])
  );
  const seamFloatNeg = area(
    polygon([
      [
        [154.6195255796, -43.8693267145103],
        [-180, -43.8693267145103],
        [180, -35],
        [154.6195255796, -35],
        [154.6195255796, -43.8693267145103],
      ],
    ])
  );
  t.true(
    Math.abs(seamFloatPos - seamFloatNeg) / seamFloatPos < 1e-14,
    `non-integer +-180 seam alias avoids 1-ULP antimeridian flip (${seamFloatPos} vs ${seamFloatNeg})`
  );

  // 8. Round-2 Blocker 1: CW/CCW world360_3seg, lune270, lune210 (-180 edge sign), and antipodal [0,13]->[180,-13]
  const fullSphere = 4 * Math.PI * earthRadius * earthRadius;
  const world360Seg3Ccw: [number, number][] = [
    [0, -90],
    [180, -90],
    [270, -90],
    [360, -90],
    [360, 90],
    [270, 90],
    [180, 90],
    [0, 90],
    [0, -90],
  ];
  const lune270Ccw: [number, number][] = [
    [0, -90],
    [180, -90],
    [270, -90],
    [270, 90],
    [180, 90],
    [0, 90],
    [0, -90],
  ];
  const lune210Ccw: [number, number][] = [
    [0, -90],
    [180, -90],
    [210, -90],
    [210, 90],
    [180, 90],
    [0, 90],
    [0, -90],
  ];
  for (const [label, ring, expected] of [
    ["world360_3seg CCW", world360Seg3Ccw, fullSphere],
    ["world360_3seg CW", [...world360Seg3Ccw].reverse(), fullSphere],
    ["lune270 CCW", lune270Ccw, 0.75 * fullSphere],
    ["lune270 CW", [...lune270Ccw].reverse(), 0.75 * fullSphere],
    ["lune210 CCW", lune210Ccw, (210 / 360) * fullSphere],
    ["lune210 CW", [...lune210Ccw].reverse(), (210 / 360) * fullSphere],
  ] as const) {
    const got = area(polygon([ring]));
    t.true(
      Math.abs(got - expected) / expected < 1e-12,
      `${label} preserves exact -180 pole-sweep area (got ${got}, expected ${expected})`
    );
  }

  const antipodal13Pos = area(
    polygon([
      [
        [0, 13],
        [180, -13],
        [190, 0],
        [0, 13],
      ],
    ])
  );
  const antipodal13Neg = area(
    polygon([
      [
        [0, 13],
        [-180, -13],
        [190, 0],
        [0, 13],
      ],
    ])
  );
  t.true(
    antipodal13Pos > 5e13 &&
      antipodal13Pos < 6e13 &&
      Math.abs(antipodal13Pos - antipodal13Neg) / antipodal13Pos < 1e-12,
    `antipodal [0,13]->[+-180,-13] avoids 2*pi ULP flip (${antipodal13Pos} vs ${antipodal13Neg})`
  );

  // 9. Round-2 Blocker 2: full-globe outer (enclosesPole=2) with 1-pole CW holes (repro2HoleCw & polyC_CW/polyD_CW)
  const world360Seg4: [number, number][] = [
    [0, -90],
    [90, -90],
    [180, -90],
    [270, -90],
    [360, -90],
    [360, 90],
    [270, 90],
    [180, 90],
    [90, 90],
    [0, 90],
    [0, -90],
  ];
  const world180Seg4: [number, number][] = [
    [-180, -90],
    [-90, -90],
    [0, -90],
    [90, -90],
    [180, -90],
    [180, 90],
    [90, 90],
    [0, 90],
    [-90, 90],
    [-180, 90],
    [-180, -90],
  ];
  const expectedWorldMinusRepro2Hole = fullSphere - 3042731992529.6;
  const expectedWorldMinusPolyC = fullSphere - expectedC;
  const polyCCw: [number, number][] = [
    [0, 90],
    [20, -60],
    [-150, -60],
    [180, -60],
    [0, 90],
  ];
  const polyDCw: [number, number][] = [
    [0, 90],
    [20, -60],
    [-150, -60],
    [-180, -60],
    [0, 90],
  ];
  const repro2NHoleCw: [number, number][] = [
    [0, 90],
    [0.5, -80],
    [120, -80],
    [-120, -80],
    [-0.5, -80],
    [0, 90],
  ];
  for (const [label, outer, hole, expected] of [
    [
      "world360_4seg + repro2HoleCw",
      world360Seg4,
      repro2HoleCw,
      expectedWorldMinusRepro2Hole,
    ],
    [
      "world180_4seg + repro2HoleCw",
      world180Seg4,
      repro2HoleCw,
      expectedWorldMinusRepro2Hole,
    ],
    [
      "world360_4seg + repro2NHoleCw",
      world360Seg4,
      repro2NHoleCw,
      expectedWorldMinusRepro2Hole,
    ],
    [
      "world360_4seg + polyC_CW",
      world360Seg4,
      polyCCw,
      expectedWorldMinusPolyC,
    ],
    [
      "world360_4seg + polyD_CW",
      world360Seg4,
      polyDCw,
      expectedWorldMinusPolyC,
    ],
  ] as const) {
    const got = area(polygon([outer, hole]));
    t.true(
      Math.abs(got - expected) / expected < 1e-9,
      `${label} preserves exact full-globe minus 1-pole CW hole area (got ${got}, expected ${expected})`
    );
  }

  t.end();
});

test("turf-area -- Finding #111-1 CW/CCW pole-bounded bounding boxes, holed collapse guard, and 11m pole continuity", (t) => {
  const fullSphere = 4 * Math.PI * earthRadius * earthRadius;
  const makePoleBox = (
    lons: number[],
    latLo: number,
    latHi: number,
    cw = false
  ): [number, number][] => {
    const ring: [number, number][] = [
      ...lons.map((x): [number, number] => [x, latLo]),
      ...[...lons].reverse().map((x): [number, number] => [x, latHi]),
    ];
    ring.push([ring[0][0], ring[0][1]]);
    if (cw) ring.reverse();
    return ring;
  };

  // Exact GeographicLib Geodesic(earthRadius=6371008.8, f=0) areas for pole-bounded bounding boxes
  const expectedBox4SegM80To90 = 507580451292359.38;
  const expectedBox3SegM80To90 = 508445337305208.06;
  const expectedBox4SegM10To90 = 310862916241282.44;
  const expectedBox4SegM90To80 = 507580451292359.38;
  const expectedBox270M70To90 = 374979943342714.19;
  const expectedBox270M90To70 = 374979943342714.19;
  const expectedEqHole = 31653071758069.094;

  const boxCases: Array<[string, number[], number, number, number]> = [
    [
      "4seg [-180..180, -80..90]",
      [-180, -90, 0, 90, 180],
      -80,
      90,
      expectedBox4SegM80To90,
    ],
    [
      "3seg [-180..180, -80..90]",
      [-180, -60, 60, 180],
      -80,
      90,
      expectedBox3SegM80To90,
    ],
    [
      "4seg [-180..180, -10..90]",
      [-180, -90, 0, 90, 180],
      -10,
      90,
      expectedBox4SegM10To90,
    ],
    [
      "4seg [-180..180, -90..80]",
      [-180, -90, 0, 90, 180],
      -90,
      80,
      expectedBox4SegM90To80,
    ],
    [
      "270deg [-90..180, -70..90]",
      [-90, 0, 90, 180],
      -70,
      90,
      expectedBox270M70To90,
    ],
    [
      "270deg [-90..180, -90..70]",
      [-90, 0, 90, 180],
      -90,
      70,
      expectedBox270M90To70,
    ],
  ];

  // 1. CW and CCW pole-bounded boxes must match exact sphere area (never flip to 204x-314x smaller complement)
  for (const [label, lons, latLo, latHi, expected] of boxCases) {
    const ccwArea = area(polygon([makePoleBox(lons, latLo, latHi, false)]));
    const cwArea = area(polygon([makePoleBox(lons, latLo, latHi, true)]));
    t.true(
      Math.abs(ccwArea - expected) / expected < 1e-12,
      `${label} CCW matches exact sphere within 1e-12 (got ${ccwArea}, expected ${expected})`
    );
    t.true(
      Math.abs(cwArea - expected) / expected < 1e-12,
      `${label} CW matches exact sphere without complement flip (got ${cwArea}, expected ${expected})`
    );
    t.true(
      Math.abs(cwArea - ccwArea) / expected < 1e-12,
      `${label} CW equals CCW within 1e-12 (${cwArea} vs ${ccwArea})`
    );
  }

  // 2. Holed CW/CCW pole-bounded boxes with an equatorial hole must NOT collapse to 0 m^2
  const eqHoleCcw: [number, number][] = [
    [-30, -20],
    [30, -20],
    [30, 20],
    [-30, 20],
    [-30, -20],
  ];
  const eqHoleCw: [number, number][] = [...eqHoleCcw].reverse();
  for (const [label, lons, latLo, latHi, expectedOuter] of [
    boxCases[0],
    boxCases[1],
    boxCases[3],
    boxCases[4],
  ]) {
    const expectedHoled = expectedOuter - expectedEqHole;
    for (const [orientLabel, outerCw, hole] of [
      ["CCW outer + CW hole", false, eqHoleCw],
      ["CW outer + CCW hole", true, eqHoleCcw],
      ["CW outer + CW hole", true, eqHoleCw],
    ] as const) {
      const got = area(
        polygon([makePoleBox(lons, latLo, latHi, outerCw), hole])
      );
      t.true(
        got > 1e14 && Math.abs(got - expectedHoled) / expectedHoled < 1e-11,
        `${label} (${orientLabel}) preserves outer - hole without collapsing to 0 (got ${got}, expected ${expectedHoled})`
      );
    }
  }

  // 3. Pole-sweeping box used as a hole inside full-globe outer (enclosesPole=2) must NOT flip to complement
  const world360Seg4: [number, number][] = [
    [0, -90],
    [90, -90],
    [180, -90],
    [270, -90],
    [360, -90],
    [360, 90],
    [270, 90],
    [180, 90],
    [90, 90],
    [0, 90],
    [0, -90],
  ];
  for (const [label, lons, latLo, latHi, expectedHole] of [
    boxCases[0],
    boxCases[3],
    boxCases[4],
  ]) {
    const expectedRem = fullSphere - expectedHole;
    for (const holeCw of [false, true]) {
      const got = area(
        polygon([world360Seg4, makePoleBox(lons, latLo, latHi, holeCw)])
      );
      t.true(
        Math.abs(got - expectedRem) / expectedRem < 1e-9,
        `world360 minus ${label} (${holeCw ? "CW" : "CCW"} hole) matches exact remainder (got ${got}, expected ${expectedRem})`
      );
    }
  }

  // 4. 11m continuity at lat=89.9999 vs 90 (and -89.9999 vs -90) for both CW and CCW boxes
  for (const [label, lons, latLo, latHi, nearLo, nearHi] of [
    [
      "4seg [-180..180, -80..90]",
      [-180, -90, 0, 90, 180],
      -80,
      90,
      -80,
      89.9999,
    ],
    ["3seg [-180..180, -80..90]", [-180, -60, 60, 180], -80, 90, -80, 89.9999],
    [
      "4seg [-180..180, -90..80]",
      [-180, -90, 0, 90, 180],
      -90,
      80,
      -89.9999,
      80,
    ],
    ["270deg [-90..180, -70..90]", [-90, 0, 90, 180], -70, 90, -70, 89.9999],
  ] as const) {
    for (const cw of [false, true]) {
      const atPole = area(polygon([makePoleBox([...lons], latLo, latHi, cw)]));
      const nearPole = area(
        polygon([makePoleBox([...lons], nearLo, nearHi, cw)])
      );
      const diffM2 = Math.abs(atPole - nearPole);
      t.true(
        diffM2 < 1e3 && diffM2 / atPole < 1e-11,
        `${label} (${cw ? "CW" : "CCW"}) is continuous within 11m at pole (${atPole} vs ${nearPole}, diff=${diffM2} m^2)`
      );
    }
  }

  t.end();
});
