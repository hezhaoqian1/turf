import path from "path";
import { fileURLToPath } from "url";
import test from "tape";
import { loadJsonFileSync } from "load-json-file";
import { tag } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("tag", (t) => {
  const points = loadJsonFileSync(
    path.join(__dirname, "test", "tagPoints.geojson")
  );
  const polygons = loadJsonFileSync(
    path.join(__dirname, "test", "tagPolygons.geojson")
  );

  const taggedPoints = tag(points, polygons, "polyID", "containingPolyID");

  t.ok(taggedPoints.features, "features should be ok");
  t.equal(
    taggedPoints.features.length,
    points.features.length,
    "tagged points should have the same length as the input points"
  );

  const count = taggedPoints.features.filter(
    (pt) => pt.properties.containingPolyID === 4
  ).length;
  t.equal(count, 6, "polygon 4 should have tagged 6 points");
  t.end();
});

test("tag -- multipolygon support", (t) => {
  const points = loadJsonFileSync(
    path.join(__dirname, "test", "tagMultiPolygonsPoints.geojson")
  );
  const polygons = loadJsonFileSync(
    path.join(__dirname, "test", "tagMultiPolygons.geojson")
  );

  const taggedPoints = tag(points, polygons, "polyID", "containingPolyID");
  t.ok(taggedPoints.features, "features should be ok");

  t.equal(
    taggedPoints.features.length,
    points.features.length,
    "tagged points should have the same length as the input points"
  );

  const count1 = taggedPoints.features.filter(
    (pt) => pt.properties.containingPolyID === 1
  ).length;
  t.equal(count1, 2, "polygon 1 should have 2 points");

  const countUndefined = taggedPoints.features.filter(
    (pt) =>
      !Object.prototype.hasOwnProperty.call(pt.properties, "containingPolyID")
  ).length;
  t.equal(countUndefined, 1, "1 point should have no containingPolyID");

  t.end();
});

test("tag -- prototype-property keys on outField and field", (t) => {
  const squareGeom = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  };
  const makePts = () => ({
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { name: "p1" },
        geometry: { type: "Point" as const, coordinates: [5, 5] },
      },
    ],
  });
  const polyWithZone = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { zone: "A" },
        geometry: squareGeom,
      },
    ],
  };

  for (const key of ["constructor", "toString", "valueOf", "hasOwnProperty"]) {
    const out = tag(makePts(), polyWithZone, "zone", key);
    const props = out.features[0].properties!;
    t.ok(
      Object.prototype.hasOwnProperty.call(props, key),
      `sets own ${key} on point`
    );
    t.equal(props[key], "A", `stores value on own ${key}`);
  }

  const outProtoPrim = tag(makePts(), polyWithZone, "zone", "__proto__");
  const protoPrimProps = outProtoPrim.features[0].properties!;
  t.ok(
    Object.prototype.hasOwnProperty.call(protoPrimProps, "__proto__"),
    "sets own __proto__ for primitive value"
  );
  t.equal(
    Object.getOwnPropertyDescriptor(protoPrimProps, "__proto__")?.value,
    "A",
    "stores primitive value on own __proto__"
  );
  t.equal(
    Object.getPrototypeOf(protoPrimProps),
    Object.prototype,
    "preserves prototype when setting primitive __proto__"
  );

  const polyWithObj = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { zone: { nested: 42 } },
        geometry: squareGeom,
      },
    ],
  };
  const outProtoObj = tag(makePts(), polyWithObj, "zone", "__proto__");
  const protoObjProps = outProtoObj.features[0].properties!;
  t.ok(
    Object.prototype.hasOwnProperty.call(protoObjProps, "__proto__"),
    "sets own __proto__ for object value"
  );
  t.deepEqual(
    Object.getOwnPropertyDescriptor(protoObjProps, "__proto__")?.value,
    { nested: 42 },
    "stores object value on own __proto__"
  );
  t.equal(
    Object.getPrototypeOf(protoObjProps),
    Object.prototype,
    "does not mutate prototype when setting object __proto__"
  );

  for (const key of [
    "constructor",
    "toString",
    "valueOf",
    "hasOwnProperty",
    "__proto__",
  ]) {
    const out = tag(makePts(), polyWithZone, key, "out");
    t.notOk(
      Object.prototype.hasOwnProperty.call(out.features[0].properties, "out"),
      `does not leak inherited ${key} from polygon`
    );
  }

  const ownProtoPolyProps: Record<string, unknown> = {
    constructor: "Acme",
    toString: "Label",
  };
  Object.defineProperty(ownProtoPolyProps, "__proto__", {
    value: "OwnProtoVal",
    enumerable: true,
    writable: true,
    configurable: true,
  });
  const polyWithOwnProto = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: ownProtoPolyProps,
        geometry: squareGeom,
      },
    ],
  };
  t.equal(
    tag(makePts(), polyWithOwnProto, "constructor", "out").features[0]
      .properties?.out,
    "Acme",
    "copies own constructor property from polygon"
  );
  t.equal(
    tag(makePts(), polyWithOwnProto, "toString", "out").features[0].properties
      ?.out,
    "Label",
    "copies own toString property from polygon"
  );
  t.equal(
    tag(makePts(), polyWithOwnProto, "__proto__", "out").features[0].properties
      ?.out,
    "OwnProtoVal",
    "copies own __proto__ property from polygon"
  );

  const nullProtoPolyProps = Object.create(null) as Record<string, unknown>;
  nullProtoPolyProps.zone = "NULL_PROTO";
  const nullProtoPtProps = Object.create(null) as Record<string, unknown>;
  nullProtoPtProps.keep = 1;
  const outNullProto = tag(
    {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: nullProtoPtProps,
          geometry: { type: "Point", coordinates: [5, 5] },
        },
      ],
    },
    {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: nullProtoPolyProps,
          geometry: squareGeom,
        },
      ],
    },
    "zone",
    "out"
  );
  t.equal(
    outNullProto.features[0].properties?.out,
    "NULL_PROTO",
    "reads Object.create(null) polygon properties"
  );
  t.equal(
    outNullProto.features[0].properties?.keep,
    1,
    "preserves Object.create(null) point properties"
  );

  const polySecond = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { zone: "B" },
        geometry: squareGeom,
      },
    ],
  };
  const secondPassProto = tag(outProtoPrim, polySecond, "zone", "__proto__");
  t.equal(
    Object.getOwnPropertyDescriptor(
      secondPassProto.features[0].properties,
      "__proto__"
    )?.value,
    "A",
    "multi-pass preserves existing own __proto__ tag"
  );

  t.end();
});

test("tag -- missing field, falsy values, multi-pass, and early exit", (t) => {
  const squareGeom = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  };
  const makePt = (props: Record<string, unknown> = {}) => ({
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: props,
        geometry: { type: "Point" as const, coordinates: [5, 5] },
      },
    ],
  });

  const missingFieldPolys = [
    {
      type: "Feature" as const,
      properties: { other: 1 },
      geometry: squareGeom,
    },
    { type: "Feature" as const, properties: null, geometry: squareGeom },
    {
      type: "Feature" as const,
      properties: { zone: undefined },
      geometry: squareGeom,
    },
  ];
  for (const poly of missingFieldPolys) {
    const out = tag(
      makePt(),
      { type: "FeatureCollection", features: [poly] },
      "zone",
      "outZone"
    );
    t.notOk(
      Object.prototype.hasOwnProperty.call(
        out.features[0].properties,
        "outZone"
      ),
      "does not create own outField=undefined when polygon lacks defined field"
    );
  }

  const polySecond = {
    type: "Feature" as const,
    properties: { zone: "second" },
    geometry: squareGeom,
  };
  const outOverlap = tag(
    makePt(),
    {
      type: "FeatureCollection",
      features: [missingFieldPolys[0], polySecond],
    },
    "zone",
    "outZone"
  );
  t.equal(
    outOverlap.features[0].properties?.outZone,
    "second",
    "tags from overlapping polygon carrying defined field"
  );

  for (const falsyVal of [null, 0, "", false]) {
    const polyFalsy = {
      type: "Feature" as const,
      properties: { zone: falsyVal },
      geometry: squareGeom,
    };
    const out = tag(
      makePt(),
      { type: "FeatureCollection", features: [polyFalsy, polySecond] },
      "zone",
      "outZone"
    );
    t.ok(
      Object.prototype.hasOwnProperty.call(
        out.features[0].properties,
        "outZone"
      ),
      `creates own outZone for falsy value ${String(falsyVal)}`
    );
    t.equal(
      out.features[0].properties?.outZone,
      falsyVal,
      `preserves falsy value ${String(falsyVal)} without later polygon overwrite`
    );
  }

  const multiPassPts = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { zone: "old" },
        geometry: { type: "Point" as const, coordinates: [5, 5] },
      },
      {
        type: "Feature" as const,
        properties: { zone: null },
        geometry: { type: "Point" as const, coordinates: [5, 5] },
      },
      {
        type: "Feature" as const,
        properties: { zone: "" },
        geometry: { type: "Point" as const, coordinates: [5, 5] },
      },
      {
        type: "Feature" as const,
        properties: { zone: 0 },
        geometry: { type: "Point" as const, coordinates: [5, 5] },
      },
      {
        type: "Feature" as const,
        properties: { zone: false },
        geometry: { type: "Point" as const, coordinates: [5, 5] },
      },
      {
        type: "Feature" as const,
        properties: { zone: undefined },
        geometry: { type: "Point" as const, coordinates: [5, 5] },
      },
    ],
  };
  const outMultiPass = tag(
    multiPassPts,
    { type: "FeatureCollection", features: [polySecond] },
    "zone",
    "zone"
  );
  t.deepEqual(
    outMultiPass.features.map((f) => f.properties?.zone),
    ["old", null, "", 0, false, "second"],
    "multi-pass preserves defined own outField values and tags explicit undefined"
  );

  let trailingPolyReads = 0;
  const trailingPoly = {
    type: "Feature" as const,
    properties: { zone: "trailing" },
    geometry: {
      type: "Polygon" as const,
      get coordinates() {
        trailingPolyReads++;
        return squareGeom.coordinates;
      },
    },
  };
  const firstPoly = {
    type: "Feature" as const,
    properties: { zone: "first" },
    geometry: squareGeom,
  };
  const outShortCircuit = tag(
    makePt(),
    { type: "FeatureCollection", features: [firstPoly, trailingPoly] },
    "zone",
    "outZone"
  );
  t.equal(
    outShortCircuit.features[0].properties?.outZone,
    "first",
    "tags from first matching polygon"
  );
  t.equal(
    trailingPolyReads,
    0,
    "short-circuits immediately after first match without scanning remaining polygons"
  );

  t.end();
});

test("tag -- deep-clones tagged values without aliasing or mutating inputs", (t) => {
  const squareGeom = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  };
  const origPoly = {
    type: "Feature" as const,
    properties: {
      meta: { tag: "orig", nested: { count: 1 } },
      arr: [{ id: 1 }, [{ deep: "ok" }]],
    },
    geometry: squareGeom,
  };
  const pts = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { ptArr: [{ x: 1 }] },
        geometry: { type: "Point" as const, coordinates: [2, 2] },
      },
      {
        type: "Feature" as const,
        properties: {},
        geometry: { type: "Point" as const, coordinates: [8, 8] },
      },
    ],
  };

  const outObj = tag(
    pts,
    { type: "FeatureCollection", features: [origPoly] },
    "meta",
    "outMeta"
  );
  t.notEqual(
    outObj.features[0].properties?.outMeta,
    outObj.features[1].properties?.outMeta,
    "does not alias object values across points in same polygon"
  );
  outObj.features[0].properties!.outMeta.nested.count = 999;
  outObj.features[0].properties!.ptArr[0].x = 777;
  t.equal(
    outObj.features[1].properties?.outMeta.nested.count,
    1,
    "mutating one point does not affect another point"
  );
  t.equal(
    origPoly.properties.meta.nested.count,
    1,
    "mutating tagged object does not mutate input polygon"
  );
  t.equal(
    pts.features[0].properties.ptArr[0].x,
    1,
    "mutating tagged point nested array does not mutate input points"
  );

  const outArr = tag(
    pts,
    { type: "FeatureCollection", features: [origPoly] },
    "arr",
    "outArr"
  );
  t.notEqual(
    outArr.features[0].properties?.outArr[0],
    outArr.features[1].properties?.outArr[0],
    "does not alias objects inside arrays across points"
  );
  outArr.features[0].properties!.outArr[0].id = 999;
  outArr.features[0].properties!.outArr[1][0].deep = "changed";
  t.equal(
    origPoly.properties.arr[0].id,
    1,
    "mutating nested object in tagged array does not mutate input polygon"
  );
  t.equal(
    (origPoly.properties.arr[1] as Array<{ deep: string }>)[0].deep,
    "ok",
    "mutating doubly nested array element does not mutate input polygon"
  );

  const deepFreeze = <T>(obj: T): T => {
    if (obj !== null && typeof obj === "object" && !Object.isFrozen(obj)) {
      Object.freeze(obj);
      for (const k of Object.keys(obj as Record<string, unknown>)) {
        deepFreeze((obj as Record<string, unknown>)[k]);
      }
    }
    return obj;
  };
  const frozenPolys = deepFreeze({
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { meta: { items: [{ id: 1 }] } },
        geometry: squareGeom,
      },
    ],
  });
  const frozenPts = deepFreeze({
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { existing: [{ n: 1 }] },
        geometry: { type: "Point" as const, coordinates: [5, 5] },
      },
    ],
  });
  const outFrozen = tag(frozenPts, frozenPolys, "meta", "out");
  outFrozen.features[0].properties!.out.items[0].id = 42;
  outFrozen.features[0].properties!.existing[0].n = 43;
  t.equal(
    frozenPolys.features[0].properties.meta.items[0].id,
    1,
    "deeply frozen polygons succeed without mutation"
  );
  t.equal(
    frozenPts.features[0].properties.existing[0].n,
    1,
    "deeply frozen points succeed without mutation"
  );

  const cyclic: Record<string, unknown> = { label: "loop" };
  cyclic.self = cyclic;
  const dateVal = new Date("2025-06-01T00:00:00Z");
  const mapVal = new Map<string, { v: number }>([["k", { v: 1 }]]);
  const setVal = new Set<{ v: number }>([{ v: 2 }]);
  const nestedProtoObj = JSON.parse(
    '{"__proto__":{"polluted":true},"ok":1}'
  ) as Record<string, unknown>;
  const specialPoly = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { cyclic, dateVal, mapVal, setVal, nestedProtoObj },
        geometry: squareGeom,
      },
    ],
  };
  const outCyclic = tag(pts, specialPoly, "cyclic", "out");
  const c0 = outCyclic.features[0].properties!.out;
  const c1 = outCyclic.features[1].properties!.out;
  t.equal(c0.self, c0, "preserves cycle within cloned value");
  t.notEqual(c0, c1, "does not alias cyclic clones across points");
  t.notEqual(c0, cyclic, "does not alias cyclic clone to input polygon");

  const outDate = tag(pts, specialPoly, "dateVal", "out");
  t.ok(outDate.features[0].properties!.out instanceof Date, "clones Date");
  t.equal(
    outDate.features[0].properties!.out.getTime(),
    dateVal.getTime(),
    "preserves Date timestamp"
  );

  const outMap = tag(pts, specialPoly, "mapVal", "out");
  outMap.features[0].properties!.out.get("k").v = 99;
  t.equal(mapVal.get("k")?.v, 1, "deep-clones Map entries");

  const outSet = tag(pts, specialPoly, "setVal", "out");
  [...outSet.features[0].properties!.out][0].v = 99;
  t.equal([...setVal][0].v, 2, "deep-clones Set entries");

  const outNestedProto = tag(pts, specialPoly, "nestedProtoObj", "out");
  const clonedNested = outNestedProto.features[0].properties!.out as Record<
    string,
    unknown
  >;
  t.equal(
    Object.getPrototypeOf(clonedNested),
    Object.prototype,
    "clones nested __proto__ safely without prototype mutation"
  );
  t.ok(
    Object.prototype.hasOwnProperty.call(clonedNested, "__proto__"),
    "preserves own nested __proto__ property"
  );

  t.end();
});

test("tag -- null geometries, degenerate points, antimeridian/6D bboxes, and validation", (t) => {
  const squareGeom = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  };
  const mixedPts = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { name: "valid" },
        geometry: { type: "Point" as const, coordinates: [5, 5] },
      },
      {
        type: "Feature" as const,
        properties: { name: "nullGeom" },
        geometry: null,
      },
      {
        type: "Feature" as const,
        properties: { name: "emptyCoords" },
        geometry: { type: "Point" as const, coordinates: [] },
      },
      {
        type: "Feature" as const,
        properties: { name: "nanCoords" },
        geometry: { type: "Point" as const, coordinates: [NaN, 5] },
      },
    ],
  };
  const mixedPolys = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { zone: "NULL" },
        geometry: null,
      },
      {
        type: "Feature" as const,
        properties: { zone: "HIT" },
        geometry: squareGeom,
      },
    ],
  };
  const outMixed = tag(
    mixedPts as unknown as Parameters<typeof tag>[0],
    mixedPolys as unknown as Parameters<typeof tag>[1],
    "zone",
    "out"
  );
  t.equal(outMixed.features[0].properties?.out, "HIT", "tags valid point");
  t.equal(outMixed.features[1].geometry, null, "preserves Feature(null)");
  t.notOk(
    Object.prototype.hasOwnProperty.call(
      outMixed.features[1].properties,
      "out"
    ),
    "leaves Feature(null) untagged"
  );
  t.notOk(
    Object.prototype.hasOwnProperty.call(
      outMixed.features[2].properties,
      "out"
    ),
    "leaves empty Point([]) untagged"
  );
  t.notOk(
    Object.prototype.hasOwnProperty.call(
      outMixed.features[3].properties,
      "out"
    ),
    "leaves NaN Point untagged"
  );

  const amHoledCoords = [
    [
      [170, -10],
      [-170, -10],
      [-170, 10],
      [170, 10],
      [170, -10],
    ],
    [
      [172, -4],
      [175, -4],
      [175, 4],
      [172, 4],
      [172, -4],
    ],
  ];
  const amPts = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { name: "east" },
        geometry: { type: "Point" as const, coordinates: [178, 0] },
      },
      {
        type: "Feature" as const,
        properties: { name: "west" },
        geometry: { type: "Point" as const, coordinates: [-175, 0] },
      },
      {
        type: "Feature" as const,
        properties: { name: "seam" },
        geometry: { type: "Point" as const, coordinates: [180, 0] },
      },
      {
        type: "Feature" as const,
        properties: { name: "hole" },
        geometry: { type: "Point" as const, coordinates: [173.5, 0] },
      },
      {
        type: "Feature" as const,
        properties: { name: "pm" },
        geometry: { type: "Point" as const, coordinates: [0, 0] },
      },
    ],
  };
  const amFcBBox = {
    type: "FeatureCollection" as const,
    bbox: [170, -10, -170, 10] as [number, number, number, number],
    features: [
      {
        type: "Feature" as const,
        properties: { zone: "AM" },
        geometry: { type: "Polygon" as const, coordinates: amHoledCoords },
      },
    ],
  };
  const outAmFc = tag(amPts, amFcBBox, "zone", "out");
  t.deepEqual(
    outAmFc.features
      .filter((f) => f.properties?.out === "AM")
      .map((f) => f.properties?.name),
    ["east", "west", "seam"],
    "inherits valid antimeridian FeatureCollection.bbox on holed AM polygon"
  );

  const am6dPolys = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        bbox: [170, -10, 0, -170, 10, 500] as [
          number,
          number,
          number,
          number,
          number,
          number,
        ],
        properties: { zone: "AM6D" },
        geometry: { type: "Polygon" as const, coordinates: amHoledCoords },
      },
    ],
  };
  const outAm6d = tag(amPts, am6dPolys, "zone", "out");
  t.deepEqual(
    outAm6d.features
      .filter((f) => f.properties?.out === "AM6D")
      .map((f) => f.properties?.name),
    ["east", "west", "seam"],
    "supports 6D antimeridian Feature.bbox on holed AM polygon"
  );

  const validPolys = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { zone: "A" },
        geometry: squareGeom,
      },
    ],
  };
  t.throws(
    () =>
      tag(
        null as unknown as Parameters<typeof tag>[0],
        validPolys,
        "zone",
        "out"
      ),
    /points is required/,
    "throws descriptive error when points is null"
  );
  t.throws(
    () =>
      tag(
        { type: "FeatureCollection" } as unknown as Parameters<typeof tag>[0],
        validPolys,
        "zone",
        "out"
      ),
    /points must be a FeatureCollection/,
    "throws descriptive error when points lacks features"
  );
  t.throws(
    () =>
      tag(amPts, null as unknown as Parameters<typeof tag>[1], "zone", "out"),
    /polygons is required/,
    "throws descriptive error when polygons is null"
  );
  t.throws(
    () =>
      tag(
        amPts,
        { type: "FeatureCollection" } as unknown as Parameters<typeof tag>[1],
        "zone",
        "out"
      ),
    /polygons must be a FeatureCollection/,
    "throws descriptive error when polygons lacks features"
  );

  t.end();
});

test("tag -- cyclic multi-pass, self-referential point properties, and point shell metadata", (t) => {
  const squareGeom = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  };

  const cyclic: Record<string, unknown> = { label: "pass1-loop" };
  cyclic.self = cyclic;

  const poly1 = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { cyclic },
        geometry: squareGeom,
      },
    ],
  };
  const poly2 = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { zone: "SECOND" },
        geometry: squareGeom,
      },
    ],
  };

  const basePts = {
    type: "FeatureCollection" as const,
    bbox: [1, 1, 9, 9] as [number, number, number, number],
    customFcMeta: { version: 1 },
    features: [
      {
        type: "Feature" as const,
        id: "pt-1",
        bbox: [2, 2, 2, 2] as [number, number, number, number],
        customPtMeta: { nested: "orig" },
        properties: { name: "p1" },
        geometry: {
          type: "Point" as const,
          bbox: [2, 2, 2, 2] as [number, number, number, number],
          coordinates: [2, 2],
        },
      },
      {
        type: "Feature" as const,
        id: "pt-2",
        properties: { name: "p2" },
        geometry: { type: "Point" as const, coordinates: [8, 8] },
      },
    ],
  };

  const pass1 = tag(basePts, poly1, "cyclic", "out");
  const pass2Same = tag(pass1, poly2, "zone", "out");
  const pass2Next = tag(pass1, poly2, "zone", "out2");

  const p1Cyclic = pass1.features[0].properties!.out as Record<string, unknown>;
  const p2SameCyclic = pass2Same.features[0].properties!.out as Record<
    string,
    unknown
  >;
  const p2NextCyclic = pass2Next.features[0].properties!.out as Record<
    string,
    unknown
  >;

  t.equal(
    p2SameCyclic.self,
    p2SameCyclic,
    "pass2 on same outField preserves cyclic structure without RangeError"
  );
  t.notEqual(
    p2SameCyclic,
    p1Cyclic,
    "pass2 deep-clones cyclic property independently from pass1"
  );
  p2SameCyclic.label = "mutated-in-pass2";
  t.equal(
    p1Cyclic.label,
    "pass1-loop",
    "mutating pass2 cyclic output does not mutate pass1"
  );
  t.equal(
    cyclic.label,
    "pass1-loop",
    "mutating pass2 cyclic output does not mutate original polygon property"
  );

  t.equal(
    pass2Next.features[0].properties!.out2,
    "SECOND",
    "pass2 on new outField tags cyclic pass1 output cleanly"
  );
  t.equal(
    p2NextCyclic.self,
    p2NextCyclic,
    "pass2 on new outField preserves pass1 cyclic property"
  );
  t.notOk(
    Object.prototype.hasOwnProperty.call(pass1.features[0].properties, "out2"),
    "pass2 does not mutate pass1 properties"
  );

  const selfRefProps: Record<string, unknown> = { name: "self-ref" };
  selfRefProps.self = selfRefProps;
  const selfRefPts = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: selfRefProps,
        geometry: { type: "Point" as const, coordinates: [5, 5] },
      },
    ],
  };
  const outSelfRef = tag(selfRefPts, poly2, "zone", "out");
  const clonedSelfProps = outSelfRef.features[0].properties as Record<
    string,
    unknown
  >;
  t.equal(
    clonedSelfProps.self,
    clonedSelfProps,
    "direct self-referential pt.properties.self preserves cycle without RangeError"
  );
  t.notEqual(
    clonedSelfProps,
    selfRefProps,
    "self-referential pt.properties is cloned to a new object"
  );
  t.equal(
    clonedSelfProps.out,
    "SECOND",
    "tags point with direct self-referential properties"
  );
  t.notOk(
    Object.prototype.hasOwnProperty.call(selfRefProps, "out"),
    "does not mutate direct self-referential input pt.properties"
  );

  const outMeta = pass1 as unknown as {
    bbox: number[];
    customFcMeta: { version: number };
    features: Array<{
      id?: string;
      bbox?: number[];
      customPtMeta?: { nested: string };
      geometry: { bbox?: number[] };
    }>;
  };
  t.deepEqual(outMeta.bbox, [1, 1, 9, 9], "preserves FeatureCollection bbox");
  t.equal(outMeta.features[0].id, "pt-1", "preserves Feature id");
  t.deepEqual(outMeta.features[0].bbox, [2, 2, 2, 2], "preserves Feature bbox");
  outMeta.bbox[0] = -999;
  outMeta.customFcMeta.version = 99;
  outMeta.features[0].bbox![0] = -888;
  outMeta.features[0].customPtMeta!.nested = "changed";
  outMeta.features[0].geometry.bbox![0] = -777;
  t.equal(
    basePts.bbox[0],
    1,
    "mutating output FC bbox does not mutate input FC bbox"
  );
  t.equal(
    basePts.customFcMeta.version,
    1,
    "mutating output FC foreign member does not mutate input"
  );
  t.equal(
    basePts.features[0].bbox![0],
    2,
    "mutating output Feature bbox does not mutate input"
  );
  t.equal(
    basePts.features[0].customPtMeta!.nested,
    "orig",
    "mutating output Feature foreign member does not mutate input"
  );
  t.equal(
    basePts.features[0].geometry.bbox![0],
    2,
    "mutating output Geometry bbox does not mutate input"
  );

  t.end();
});

test("tag -- preserves TypedArrays, DataView, and Buffer with non-zero byteOffset", (t) => {
  const squareGeom = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  };

  const u8Base = new Uint8Array([10, 20, 30, 40, 50]);
  const u8View = u8Base.subarray(1, 4);
  const f64Base = new Float64Array([1.5, 2.5, 3.5, 4.5]);
  const f64View = f64Base.subarray(1, 3);
  const i32Base = new Int32Array([100, -200, 300, -400]);
  const i32View = i32Base.subarray(1, 3);
  const dvRaw = new ArrayBuffer(16);
  const dvFull = new DataView(dvRaw);
  dvFull.setInt32(4, 0x12345678, false);
  dvFull.setFloat32(8, 3.25, true);
  const dvView = new DataView(dvRaw, 4, 8);
  const bufBase = Buffer.from([1, 2, 3, 4, 5]);
  const bufView = bufBase.subarray(1, 4);

  const ptU8Base = new Uint8Array([7, 8, 9, 10]);
  const ptU8View = ptU8Base.subarray(1, 3);

  const makePts = () => ({
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { ptBytes: ptU8View },
        geometry: { type: "Point" as const, coordinates: [2, 2] },
      },
      {
        type: "Feature" as const,
        properties: {},
        geometry: { type: "Point" as const, coordinates: [8, 8] },
      },
    ],
  });

  const binaryPoly = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: {
          u8: u8View,
          f64: f64View,
          i32: i32View,
          dv: dvView,
          buf: bufView,
        },
        geometry: squareGeom,
      },
    ],
  };

  const outU8 = tag(makePts(), binaryPoly, "u8", "out");
  const u8Out0 = outU8.features[0].properties!.out as Uint8Array;
  const u8Out1 = outU8.features[1].properties!.out as Uint8Array;
  const ptBytesOut = outU8.features[0].properties!.ptBytes as Uint8Array;
  t.ok(
    u8Out0 instanceof Uint8Array && !Buffer.isBuffer(u8Out0),
    "clones Uint8Array subarray as Uint8Array"
  );
  t.deepEqual(
    Array.from(u8Out0),
    [20, 30, 40],
    "preserves exact Uint8Array subarray values with non-zero byteOffset"
  );
  t.notEqual(
    u8Out0.buffer,
    u8View.buffer,
    "Uint8Array clone uses independent backing buffer from input"
  );
  t.notEqual(
    u8Out0.buffer,
    u8Out1.buffer,
    "Uint8Array clones across points do not share backing buffers"
  );
  u8Out0[0] = 255;
  t.equal(u8View[0], 20, "mutating output Uint8Array does not mutate input");
  t.equal(
    u8Out1[0],
    20,
    "mutating one point Uint8Array does not mutate sibling point"
  );
  t.ok(
    ptBytesOut instanceof Uint8Array && !Buffer.isBuffer(ptBytesOut),
    "preserves pre-existing point Uint8Array subarray"
  );
  t.deepEqual(
    Array.from(ptBytesOut),
    [8, 9],
    "preserves pre-existing point Uint8Array values"
  );
  ptBytesOut[0] = 200;
  t.equal(
    ptU8View[0],
    8,
    "mutating pre-existing point Uint8Array clone does not mutate input"
  );

  const outF64 = tag(makePts(), binaryPoly, "f64", "out");
  const f64Out0 = outF64.features[0].properties!.out as Float64Array;
  const f64Out1 = outF64.features[1].properties!.out as Float64Array;
  t.ok(f64Out0 instanceof Float64Array, "clones Float64Array as Float64Array");
  t.deepEqual(
    Array.from(f64Out0),
    [2.5, 3.5],
    "preserves exact Float64Array subarray values with non-zero byteOffset"
  );
  f64Out0[0] = 999.5;
  t.equal(
    f64View[0],
    2.5,
    "mutating output Float64Array does not mutate input"
  );
  t.equal(
    f64Out1[0],
    2.5,
    "mutating one point Float64Array does not mutate sibling point"
  );

  const outI32 = tag(makePts(), binaryPoly, "i32", "out");
  const i32Out0 = outI32.features[0].properties!.out as Int32Array;
  const i32Out1 = outI32.features[1].properties!.out as Int32Array;
  t.ok(i32Out0 instanceof Int32Array, "clones Int32Array as Int32Array");
  t.deepEqual(
    Array.from(i32Out0),
    [-200, 300],
    "preserves exact Int32Array subarray values with non-zero byteOffset"
  );
  i32Out0[1] = -9999;
  t.equal(i32View[1], 300, "mutating output Int32Array does not mutate input");
  t.equal(
    i32Out1[1],
    300,
    "mutating one point Int32Array does not mutate sibling point"
  );

  const outDv = tag(makePts(), binaryPoly, "dv", "out");
  const dvOut0 = outDv.features[0].properties!.out as DataView;
  const dvOut1 = outDv.features[1].properties!.out as DataView;
  t.ok(dvOut0 instanceof DataView, "clones DataView as DataView");
  t.equal(dvOut0.byteLength, 8, "preserves DataView byteLength");
  t.equal(
    dvOut0.getInt32(0, false),
    0x12345678,
    "preserves DataView int32 payload with non-zero byteOffset"
  );
  t.equal(
    dvOut0.getFloat32(4, true),
    3.25,
    "preserves DataView float32 payload with non-zero byteOffset"
  );
  t.notEqual(
    dvOut0.buffer,
    dvView.buffer,
    "DataView clone uses independent backing buffer from input"
  );
  dvOut0.setInt32(0, 0, false);
  t.equal(
    dvView.getInt32(0, false),
    0x12345678,
    "mutating output DataView does not mutate input"
  );
  t.equal(
    dvOut1.getInt32(0, false),
    0x12345678,
    "mutating one point DataView does not mutate sibling point"
  );

  const outBuf = tag(makePts(), binaryPoly, "buf", "out");
  const bufOut0 = outBuf.features[0].properties!.out as Buffer;
  const bufOut1 = outBuf.features[1].properties!.out as Buffer;
  t.ok(
    Buffer.isBuffer(bufOut0) && bufOut0 instanceof Buffer,
    "clones Buffer subarray as Buffer"
  );
  t.deepEqual(
    Array.from(bufOut0),
    [2, 3, 4],
    "preserves exact Buffer subarray bytes with non-zero byteOffset"
  );
  t.notEqual(
    bufOut0.buffer,
    bufView.buffer,
    "Buffer clone uses independent backing buffer from input"
  );
  t.notEqual(
    bufOut0.buffer,
    bufOut1.buffer,
    "Buffer clones across points do not share backing buffers"
  );
  bufOut0[0] = 0xff;
  t.equal(bufView[0], 2, "mutating output Buffer does not mutate input");
  t.equal(
    bufOut1[0],
    2,
    "mutating one point Buffer does not mutate sibling point"
  );

  t.end();
});

test("tag -- preserves Object.create(null) prototype on point properties", (t) => {
  const squareGeom = {
    type: "Polygon" as const,
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  };

  const nonEmptyNullProto = Object.create(null) as Record<string, unknown>;
  nonEmptyNullProto.keep = 1;
  const emptyNullProto = Object.create(null) as Record<string, unknown>;

  const pts = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: nonEmptyNullProto,
        geometry: { type: "Point" as const, coordinates: [2, 2] },
      },
      {
        type: "Feature" as const,
        properties: emptyNullProto,
        geometry: { type: "Point" as const, coordinates: [8, 8] },
      },
    ],
  };
  const polys = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { zone: "Z1" },
        geometry: squareGeom,
      },
    ],
  };

  const out = tag(pts, polys, "zone", "out");
  t.equal(
    Object.getPrototypeOf(out.features[0].properties),
    null,
    "preserves null prototype on non-empty Object.create(null) point properties"
  );
  t.equal(
    Object.getPrototypeOf(out.features[1].properties),
    null,
    "preserves null prototype on empty Object.create(null) point properties"
  );
  t.equal(
    out.features[0].properties!.keep,
    1,
    "preserves existing property on null-prototype point"
  );
  t.equal(
    out.features[0].properties!.out,
    "Z1",
    "tags non-empty null-prototype point"
  );
  t.equal(
    out.features[1].properties!.out,
    "Z1",
    "tags empty null-prototype point"
  );
  t.notOk(
    Object.prototype.hasOwnProperty.call(nonEmptyNullProto, "out"),
    "does not mutate input non-empty null-prototype properties"
  );
  t.notOk(
    Object.prototype.hasOwnProperty.call(emptyNullProto, "out"),
    "does not mutate input empty null-prototype properties"
  );

  const outProtoKey = tag(pts, polys, "zone", "__proto__");
  t.equal(
    Object.getPrototypeOf(outProtoKey.features[0].properties),
    null,
    "keeps null prototype when tagging outField='__proto__'"
  );
  t.equal(
    Object.getOwnPropertyDescriptor(
      outProtoKey.features[0].properties,
      "__proto__"
    )?.value,
    "Z1",
    "stores own '__proto__' value on null-prototype point properties"
  );

  t.end();
});
