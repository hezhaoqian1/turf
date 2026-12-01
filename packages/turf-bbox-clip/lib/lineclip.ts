// Cohen-Sutherland line clipping algorithm, adapted to efficiently
// handle polylines rather than just segments
import { BBox } from "geojson";

export type BBox2D = [number, number, number, number];

const MIN_NORMAL = 2.2250738585072014e-308;

export function normalizeBBox(bbox: BBox): BBox2D {
  if (!Array.isArray(bbox) || (bbox.length !== 4 && bbox.length !== 6)) {
    throw new Error("bbox must be an array of 4 or 6 finite numbers");
  }
  for (let i = 0; i < bbox.length; i++) {
    if (
      !(i in bbox) ||
      typeof bbox[i] !== "number" ||
      !Number.isFinite(bbox[i])
    ) {
      throw new Error("bbox must contain only finite numbers");
    }
  }
  if (bbox.length === 4) {
    const [minX, minY, maxX, maxY] = bbox;
    if (minX > maxX || minY > maxY) {
      throw new Error("bbox min values must not exceed max values");
    }
    return [minX, minY, maxX, maxY];
  }
  const [minX, minY, minZ, maxX, maxY, maxZ] = bbox;
  if (minX > maxX || minY > maxY || minZ > maxZ) {
    throw new Error("bbox min values must not exceed max values");
  }
  return [minX, minY, maxX, maxY];
}

function clonePosition(p: number[]): number[] {
  return p.length === 2 ? [p[0], p[1]] : p.slice();
}

function sameXY(a: number[], b: number[]): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function pushPoint(out: number[][], p: number[]): void {
  if (out.length === 0 || !sameXY(out[out.length - 1], p)) {
    out.push(p);
  }
}

export function lineclip(
  points: number[][],
  bbox: BBox,
  result?: number[][][]
): number[][][] {
  const b2d = normalizeBBox(bbox);
  if (!result) result = [];

  const len = points.length;
  if (len < 2) return result;

  let codeA = bitCode(points[0], b2d);
  let part: number[][] = [];
  let codeB: number;
  let lastCode: number;
  let a: number[];
  let b: number[];

  for (let i = 1; i < len; i++) {
    a = points[i - 1];
    b = points[i];
    codeB = lastCode = bitCode(b, b2d);

    let iter = 0;
    while (iter < 8) {
      iter++;
      if (!(codeA | codeB)) {
        // accept
        pushPoint(part, clonePosition(a));

        if (codeB !== lastCode) {
          // segment went outside
          pushPoint(part, clonePosition(b));

          if (i < len - 1) {
            // start a new line
            if (part.length >= 2) {
              result.push(part);
            }
            part = [];
          }
        } else if (i === len - 1) {
          pushPoint(part, clonePosition(b));
        }
        break;
      } else if (codeA & codeB) {
        // trivial reject
        break;
      } else if (codeA) {
        // a outside, intersect with clip edge
        const nextA = intersect(a, b, codeA, b2d);
        if (!nextA) break;
        a = nextA;
        codeA = bitCode(a, b2d);
      } else {
        // b outside
        const nextB = intersect(a, b, codeB, b2d);
        if (!nextB) break;
        b = nextB;
        codeB = bitCode(b, b2d);
      }
    }

    codeA = lastCode;
  }

  if (part.length >= 2) result.push(part);

  return result;
}

// Sutherland-Hodgeman polygon clipping algorithm

export function polygonclip(points: number[][], bbox: BBox): number[][] {
  const b2d = normalizeBBox(bbox);
  if (points.length === 0) return [];

  let current = points;

  // clip against each side of the clip rectangle
  for (let edge = 1; edge <= 8; edge *= 2) {
    const result: number[][] = [];
    let prev = current[current.length - 1];
    let prevInside = !(bitCode(prev, b2d) & edge);

    for (let i = 0; i < current.length; i++) {
      const p = current[i];
      const inside = !(bitCode(p, b2d) & edge);

      // if segment goes through the clip window, add an intersection
      if (inside !== prevInside) {
        const inter = intersect(prev, p, edge, b2d);
        if (inter) {
          pushPoint(result, inter);
        }
      }

      if (inside) {
        pushPoint(result, p); // add a point if it's inside
      }

      prev = p;
      prevInside = inside;
    }

    current = result;

    if (!current.length) break;
  }

  return current.map(clonePosition);
}

function interpCoord(
  aVal: number,
  bVal: number,
  num: number,
  denom: number
): number {
  if (aVal === bVal) {
    return aVal;
  }
  const diff = bVal - aVal;
  const prod = diff * num;
  if (Number.isFinite(prod) && Math.abs(prod) >= MIN_NORMAL) {
    const val = aVal + prod / denom;
    if (Number.isFinite(val)) {
      return val;
    }
  }
  const t = num / denom;
  if (Number.isFinite(diff)) {
    const byT = aVal + diff * t;
    if (Number.isFinite(byT)) {
      return byT;
    }
  }
  const linear = aVal * (1 - t) + bVal * t;
  if (Number.isFinite(linear)) {
    return linear;
  }
  return (aVal * 0.5 * (1 - t) + bVal * 0.5 * t) * 2;
}

function appendInterpolatedDims(
  out: number[],
  a: number[],
  b: number[],
  num: number,
  denom: number
): number[] {
  const minLen = a.length < b.length ? a.length : b.length;
  for (let k = 2; k < minLen; k++) {
    out.push(interpCoord(a[k], b[k], num, denom));
  }
  return out;
}

function intersectAxis(
  a: number[],
  b: number[],
  axis: 0 | 1,
  edgeCoord: number
): number[] {
  const aCoord = a[axis];
  const bCoord = b[axis];
  if (aCoord === edgeCoord) return clonePosition(a);
  if (bCoord === edgeCoord) return clonePosition(b);
  let num = edgeCoord - aCoord;
  let denom = bCoord - aCoord;
  if (!Number.isFinite(num) || !Number.isFinite(denom)) {
    num = edgeCoord * 0.5 - aCoord * 0.5;
    denom = bCoord * 0.5 - aCoord * 0.5;
  }
  const other = axis === 0 ? 1 : 0;
  const interp = interpCoord(a[other], b[other], num, denom);
  const out = axis === 0 ? [edgeCoord, interp] : [interp, edgeCoord];
  return appendInterpolatedDims(out, a, b, num, denom);
}

// intersect a segment against one of the 4 lines that make up the bbox

function intersect(
  a: number[],
  b: number[],
  edge: number,
  bbox: BBox2D
): number[] | null {
  if (edge & 8) return intersectAxis(a, b, 1, bbox[3]); // top
  if (edge & 4) return intersectAxis(a, b, 1, bbox[1]); // bottom
  if (edge & 2) return intersectAxis(a, b, 0, bbox[2]); // right
  if (edge & 1) return intersectAxis(a, b, 0, bbox[0]); // left
  return null;
}

// bit code reflects the point position relative to the bbox:

//         left  mid  right
//    top  1001  1000  1010
//    mid  0001  0000  0010
// bottom  0101  0100  0110

function bitCode(p: number[], bbox: BBox2D): number {
  let code = 0;

  if (p[0] < bbox[0]) code |= 1;
  // left
  else if (p[0] > bbox[2]) code |= 2; // right

  if (p[1] < bbox[1]) code |= 4;
  // bottom
  else if (p[1] > bbox[3]) code |= 8; // top

  return code;
}
