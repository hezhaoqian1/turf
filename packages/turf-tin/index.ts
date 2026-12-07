// http://en.wikipedia.org/wiki/Delaunay_triangulation
// https://github.com/ironwallaby/delaunay
import { FeatureCollection, Point, Polygon } from "geojson";
import { featureCollection, polygon } from "@turf/helpers";

interface Pt {
  x: number;
  y: number;
  z?: number;
  __sentinel?: boolean;
}
interface Vertice {
  x: number;
  y: number;
}
interface WorkPt extends Pt {
  sx: number;
  sy: number;
}

const SPLITTER = 134217729;
const ORIENT_ERR = 3.3306690738754716e-16;
const INCIRCLE_ERR = 1.1102230246251565e-15;

/**
 * Takes a set of {@link Point|points} and creates a
 * [Triangulated Irregular Network](http://en.wikipedia.org/wiki/Triangulated_irregular_network),
 * or a TIN for short, returned as a collection of Polygons. These are often used
 * for developing elevation contour maps or stepped heat visualizations.
 *
 * If an optional z-value property is provided then it is added as properties called `a`, `b`,
 * and `c` representing its value at each of the points that represent the corners of the
 * triangle.
 *
 * @function
 * @param {FeatureCollection<Point>} points input points
 * @param {String} [z] name of the property from which to pull z values
 * This is optional: if not given, then there will be no extra data added to the derived triangles.
 * @returns {FeatureCollection<Polygon>} TIN output
 * @example
 * // generate some random point data
 * var points = turf.randomPoint(30, {bbox: [50, 30, 70, 50]});
 *
 * // add a random property to each point between 0 and 9
 * for (var i = 0; i < points.features.length; i++) {
 *   points.features[i].properties.z = ~~(Math.random() * 9);
 * }
 * var tin = turf.tin(points, 'z');
 *
 * //addToMap
 * var addToMap = [tin, points]
 * for (var i = 0; i < tin.features.length; i++) {
 *   var properties  = tin.features[i].properties;
 *   properties.fill = '#' + properties.a + properties.b + properties.c;
 * }
 */
function tin(
  points: FeatureCollection<Point, any>,
  z?: string
): FeatureCollection<Polygon> {
  if (!points || !Array.isArray(points.features)) {
    throw new Error("points must be a FeatureCollection");
  }
  const raw = points.features;
  const work: WorkPt[] = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    const coords = p?.geometry?.coordinates;
    if (
      p?.geometry?.type !== "Point" ||
      !Array.isArray(coords) ||
      coords.length < 2
    ) {
      throw new Error("points must only contain Point features");
    }
    const x = coords[0];
    const y = coords[1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error("point coordinates must be finite numbers");
    }
    const point: WorkPt = { x, y, sx: 0, sy: 0 };
    if (z) {
      point.z = p.properties?.[z];
    } else if (coords.length >= 3 && coords[2] !== undefined) {
      if (!Number.isFinite(coords[2])) {
        throw new Error("point coordinates must be finite numbers");
      }
      point.z = coords[2];
    }
    work[i] = point;
  }
  return featureCollection(
    triangulate(work).map((triangle: Triangle) => {
      const a = [triangle.a.x, triangle.a.y];
      const b = [triangle.b.x, triangle.b.y];
      const c = [triangle.c.x, triangle.c.y];
      let properties = {};

      if (z) {
        properties = { a: triangle.a.z, b: triangle.b.z, c: triangle.c.z };
      } else if (
        triangle.a.z !== undefined &&
        triangle.b.z !== undefined &&
        triangle.c.z !== undefined
      ) {
        a.push(triangle.a.z);
        b.push(triangle.b.z);
        c.push(triangle.c.z);
      }

      return polygon([[a, b, c, a.slice()]], properties);
    })
  );
}

class Triangle {
  public a: WorkPt;
  public b: WorkPt;
  public c: WorkPt;
  public x = 0;
  public y = 0;
  public r = Infinity;
  public hasSentinel: boolean;

  constructor(a: WorkPt, b: WorkPt, c: WorkPt) {
    this.a = a;
    this.b = b;
    this.c = c;
    this.hasSentinel = Boolean(a.__sentinel || b.__sentinel || c.__sentinel);
    if (this.hasSentinel) return;

    const A = b.sx - a.sx;
    const B = b.sy - a.sy;
    const C = c.sx - a.sx;
    const D = c.sy - a.sy;
    const E = A * A + B * B;
    const F = C * C + D * D;
    const G = 2 * (A * D - B * C);
    if (!(Math.abs(G) > 1e-5 * (E + F))) return;
    const ux = (D * E - B * F) / G;
    const uy = (A * F - C * E) / G;
    const r = ux * ux + uy * uy;
    if (r > 1e-12 && r < 100) {
      this.x = a.sx + ux;
      this.y = a.sy + uy;
      this.r = r;
    }
  }
}

function byX(a: Pt, b: Pt) {
  return b.x - a.x;
}

// Exact float64 expansion arithmetic (Shewchuk 1997).
function twoDiff(a: number, b: number): [number, number] {
  const s = a - b;
  const bv = a - s;
  return [a - (s + bv) + (bv - b), s];
}

function twoProd(a: number, b: number): [number, number] {
  const p = a * b;
  const ca = SPLITTER * a;
  const ahi = ca - (ca - a);
  const alo = a - ahi;
  const cb = SPLITTER * b;
  const bhi = cb - (cb - b);
  const blo = b - bhi;
  return [alo * blo - (p - ahi * bhi - alo * bhi - ahi * blo), p];
}

function growExp(e: number[], b: number): number[] {
  const h: number[] = [];
  let q = b;
  for (let i = 0; i < e.length; i++) {
    const now = e[i];
    const qNew = q + now;
    const bv = qNew - q;
    const err = q - (qNew - bv) + (now - bv);
    if (err !== 0) h.push(err);
    q = qNew;
  }
  if (q !== 0 || h.length === 0) h.push(q);
  return h;
}

function addExp(e: number[], f: number[], s = 1): number[] {
  let h = e;
  for (let i = 0; i < f.length; i++) if (f[i] !== 0) h = growExp(h, s * f[i]);
  return h;
}

function mulExp(e: number[], f: number[]): number[] {
  let h: number[] = [0];
  for (let i = 0; i < e.length; i++) {
    if (e[i] === 0) continue;
    for (let j = 0; j < f.length; j++) {
      if (f[j] === 0) continue;
      const [err, prod] = twoProd(e[i], f[j]);
      if (err !== 0) h = growExp(h, err);
      if (prod !== 0) h = growExp(h, prod);
    }
  }
  return h;
}

function crossExp(ax: number[], ay: number[], bx: number[], by: number[]) {
  return addExp(mulExp(ax, by), mulExp(ay, bx), -1);
}

// Adaptive exact orientation for 3 finite points (< 0 CW, > 0 CCW, 0 collinear).
function orientExact(a: WorkPt, b: WorkPt, c: WorkPt): number {
  const l = (a.sx - c.sx) * (b.sy - c.sy);
  const r = (a.sy - c.sy) * (b.sx - c.sx);
  const det = l - r;
  if (Math.abs(det) > ORIENT_ERR * (Math.abs(l) + Math.abs(r))) return det;
  const res = crossExp(
    twoDiff(a.sx, c.sx),
    twoDiff(a.sy, c.sy),
    twoDiff(b.sx, c.sx),
    twoDiff(b.sy, c.sy)
  );
  return res[res.length - 1];
}

// Adaptive exact sign of (p - q) x (vx, vy) for exact sentinel vector (vx, vy).
function crossDiffExact(p: WorkPt, q: WorkPt, vx: number, vy: number): number {
  const l = (p.sx - q.sx) * vy;
  const r = (p.sy - q.sy) * vx;
  const det = l - r;
  if (Math.abs(det) > ORIENT_ERR * (Math.abs(l) + Math.abs(r))) return det;
  const res = crossExp(twoDiff(p.sx, q.sx), twoDiff(p.sy, q.sy), [vx], [vy]);
  return res[res.length - 1];
}

// Strict CW orientation test for finite c and possibly symbolic-infinity a, b.
function isCW(a: WorkPt, b: WorkPt, c: WorkPt): boolean {
  if (a.__sentinel && b.__sentinel) return a.sx * b.sy - a.sy * b.sx < 0;
  if (a.__sentinel || b.__sentinel) {
    const s = a.__sentinel ? a : b;
    const p = a.__sentinel ? c : a;
    const q = a.__sentinel ? b : c;
    const cross = crossDiffExact(p, q, s.sx, s.sy);
    return cross !== 0
      ? cross < 0
      : (p.sx - q.sx) * s.sx + (p.sy - q.sy) * s.sy < 0;
  }
  return orientExact(a, b, c) < 0;
}

// Asymptotic incircle test for CW triangle (handles equal-radius sentinels at infinity).
function inCircumcircle(tri: Triangle, p: WorkPt): boolean {
  const { a, b, c } = tri;
  if (!tri.hasSentinel) {
    const adx = a.sx - p.sx;
    const ady = a.sy - p.sy;
    const bdx = b.sx - p.sx;
    const bdy = b.sy - p.sy;
    const cdx = c.sx - p.sx;
    const cdy = c.sy - p.sy;
    const bc = bdx * cdy;
    const cb = cdx * bdy;
    const ca = cdx * ady;
    const ac = adx * cdy;
    const ab = adx * bdy;
    const ba = bdx * ady;
    const al = adx * adx + ady * ady;
    const bl = bdx * bdx + bdy * bdy;
    const cl = cdx * cdx + cdy * cdy;
    const det = al * (bc - cb) + bl * (ca - ac) + cl * (ab - ba);
    const perm =
      (Math.abs(bc) + Math.abs(cb)) * al +
      (Math.abs(ca) + Math.abs(ac)) * bl +
      (Math.abs(ab) + Math.abs(ba)) * cl;
    if (Math.abs(det) > INCIRCLE_ERR * perm) return det < 0;
    const lift = (u: WorkPt) => {
      const x = twoDiff(u.sx, p.sx);
      const y = twoDiff(u.sy, p.sy);
      return [x, y, addExp(mulExp(x, x), mulExp(y, y))] as const;
    };
    const [ax, ay, alE] = lift(a);
    const [bx, by, blE] = lift(b);
    const [cx, cy, clE] = lift(c);
    const res = addExp(
      addExp(
        mulExp(alE, crossExp(bx, by, cx, cy)),
        mulExp(blE, crossExp(cx, cy, ax, ay))
      ),
      mulExp(clE, crossExp(ax, ay, bx, by))
    );
    return res[res.length - 1] < 0;
  }
  const sa = a.__sentinel ? 1 : 0;
  const sb = b.__sentinel ? 1 : 0;
  const sc = c.__sentinel ? 1 : 0;
  const count = sa + sb + sc;
  if (count === 3) return true;
  if (count === 2) {
    const u = !sa ? b : !sb ? c : a;
    const v = !sa ? c : !sb ? a : b;
    const f = !sa ? a : !sb ? b : c;
    const mx = u.sx - v.sx;
    const my = u.sy - v.sy;
    const cross = crossDiffExact(f, p, mx, my);
    return cross !== 0
      ? cross < 0
      : mx * (p.sx - f.sx) + my * (p.sy - f.sy) > 0;
  }
  const f1 = sa ? b : sb ? c : a;
  const f2 = sa ? c : sb ? a : b;
  const cross = orientExact(f1, f2, p);
  if (cross !== 0) return cross < 0;
  return (f1.sx - p.sx) * (f2.sx - p.sx) + (f1.sy - p.sy) * (f2.sy - p.sy) < 0;
}

function dedup(edges: WorkPt[]) {
  let j = edges.length;
  outer: while (j) {
    const b = edges[--j];
    const a = edges[--j];
    let i = j;
    while (i) {
      const n = edges[--i];
      const m = edges[--i];
      if ((a === m && b === n) || (a === n && b === m)) {
        edges.splice(j, 2);
        edges.splice(i, 2);
        j -= 2;
        continue outer;
      }
    }
  }
}

function triangulate(vertices: WorkPt[]) {
  if (vertices.length < 3) return [];

  // Sort by descending X (stable on tied X) and deduplicate coincident (x, y).
  vertices.sort(byX);
  const seenY = new Set<number>();
  let prevX = NaN;
  let write = 0;
  for (let k = 0; k < vertices.length; k++) {
    const v = vertices[k];
    if (v.x !== prevX) {
      prevX = v.x;
      seenY.clear();
    }
    if (!seenY.has(v.y)) {
      seenY.add(v.y);
      vertices[write++] = v;
    }
  }
  vertices.length = write;
  if (vertices.length < 3) return [];

  let i = vertices.length - 1;
  const xmin = vertices[i].x;
  const xmax = vertices[0].x;
  let ymin = vertices[i].y;
  let ymax = ymin;
  while (i--) {
    if (vertices[i].y < ymin) ymin = vertices[i].y;
    if (vertices[i].y > ymax) ymax = vertices[i].y;
  }

  let dx = xmax - xmin;
  const dy = ymax - ymin;
  if (dx === 0 || dy === 0) return [];
  const dmax = dx > dy ? dx : dy;
  const xmid = xmin * 0.5 + xmax * 0.5;
  const ymid = ymin * 0.5 + ymax * 0.5;
  // Shift only when Sterbenz's lemma guarantees x - mid is bit-exact.
  const ox = Math.abs(xmid) >= 2 * dx ? xmid : 0;
  const oy = Math.abs(ymid) >= 2 * dy ? ymid : 0;
  const exp = Number.isFinite(dmax) ? -Math.floor(Math.log2(dmax)) : -1022;
  const pre = exp > 1023 ? Math.pow(2, 512) : 1;
  const inv =
    exp > 1023 ? Math.pow(2, exp - 512) : Math.pow(2, Math.max(exp, -1022));
  for (let k = 0; k < vertices.length; k++) {
    vertices[k].sx = (vertices[k].x - ox) * pre * inv;
    vertices[k].sy = (vertices[k].y - oy) * pre * inv;
  }

  // Equal-radius (840^2 + 41^2 = 841^2) symbolic CW supertriangle at infinity.
  const open = [
    new Triangle(
      { __sentinel: true, x: 0, y: 0, sx: -840, sy: -41 },
      { __sentinel: true, x: 0, y: 0, sx: 0, sy: 841 },
      { __sentinel: true, x: 0, y: 0, sx: 840, sy: -41 }
    ),
  ];
  const closed: Triangle[] = [];
  const edges: WorkPt[] = [];

  i = vertices.length;
  while (i--) {
    const p = vertices[i];
    edges.length = 0;
    let j = open.length;
    while (j--) {
      const tri = open[j];
      if (!tri.hasSentinel) {
        dx = p.sx - tri.x;
        if (dx > 0 && dx * dx > tri.r * (1 + 1e-7)) {
          closed.push(tri);
          open.splice(j, 1);
          continue;
        }
      }
      if (!inCircumcircle(tri, p)) continue;
      edges.push(tri.a, tri.b, tri.b, tri.c, tri.c, tri.a);
      open.splice(j, 1);
    }

    dedup(edges);

    j = edges.length;
    while (j) {
      const b = edges[--j];
      const a = edges[--j];
      if (isCW(a, b, p)) open.push(new Triangle(a, b, p));
    }
  }

  Array.prototype.push.apply(closed, open);
  return closed.filter((t) => !t.hasSentinel);
}

export { Pt, Vertice, tin };
export default tin;
