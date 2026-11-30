// Footprints of pieces: rectangles, or the convex hull of an imported 3D model (docs/DESIGNER.md D30-D31).
// A piece's local frame: u across it (its width), v along the way it faces (its depth), z up.

import { UNITS, toZUp } from './importers.js';

/** Convex hull of 2D points, anticlockwise (Andrew's monotone chain). */
export function convexHull(points) {
  const pts = [...new Map(points.map((p) => [`${p[0].toFixed(5)},${p[1].toFixed(5)}`, p])).values()]
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop(); lower.push(p); }
  for (const p of [...pts].reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop(); upper.push(p); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

export function polygonArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) { const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length]; a += x0 * y1 - x1 * y0; }
  return a / 2;
}

export function pointInPolygon([x, y], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function segmentDistance(p, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy;
  const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L2)) : 0;
  return Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy);
}

/** Distance from p to a polygon (0 inside). */
export function polygonDistance(p, poly) {
  if (pointInPolygon(p, poly)) return 0;
  let d = Infinity;
  for (let i = 0; i < poly.length; i++) d = Math.min(d, segmentDistance(p, poly[i], poly[(i + 1) % poly.length]));
  return d;
}

/** Local (u, v) of a piece → plan (x, y). */
export function toPlan(piece, [u, v]) {
  const c = Math.cos(piece.rot), s = Math.sin(piece.rot);
  return [piece.x - s * u + c * v, piece.y + c * u + s * v];
}

/** Plan (x, y) → local (u, v) of a piece. */
export function toLocal(piece, [x, y]) {
  const c = Math.cos(piece.rot), s = Math.sin(piece.rot), dx = x - piece.x, dy = y - piece.y;
  return [-s * dx + c * dy, c * dx + s * dy];
}

/** A piece's footprint in plan, anticlockwise: its model's hull, or its w × d rectangle. */
export function footprintPolygon(piece) {
  const local = piece.hull ?? [[-piece.w / 2, -piece.d / 2], [piece.w / 2, -piece.d / 2], [piece.w / 2, piece.d / 2], [-piece.w / 2, piece.d / 2]];
  const poly = local.map((q) => toPlan(piece, q));
  return polygonArea(poly) < 0 ? poly.reverse() : poly;
}

/**
 * The outline r metres outside a convex footprint: its edges pushed out, joined by arcs
 * (a Minkowski sum with a circle). This is the shape of the guard ring (P6) and the keep-clear zone.
 */
export function offsetOutline(poly, r, arcStep = Math.PI / 12) {
  const out = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const prev = poly[(i + n - 1) % n], p = poly[i], next = poly[(i + 1) % n];
    const nIn = [p[1] - prev[1], -(p[0] - prev[0])], nOut = [next[1] - p[1], -(next[0] - p[0])];   // outward normals (anticlockwise polygon)
    let a0 = Math.atan2(nIn[1], nIn[0]), a1 = Math.atan2(nOut[1], nOut[0]);
    while (a1 < a0) a1 += 2 * Math.PI;
    for (let a = a0; a < a1; a += arcStep) out.push([p[0] + r * Math.cos(a), p[1] + r * Math.sin(a)]);
    out.push([p[0] + r * Math.cos(a1), p[1] + r * Math.sin(a1)]);
  }
  return out;
}

/**
 * D31: a piece model from an imported mesh. Units and up axis as for sites (D3). The model is
 * centred on its footprint's bounding box and stood on the floor; its footprint is the convex hull of
 * its vertices seen from above. Its width runs along the model's x, its depth along its y (it faces +y).
 */
export function pieceModel(model, { up = 'y', unit = 'm', name = 'model', maxTriangles = 60000 } = {}) {
  const scale = model.unitScale ?? UNITS[unit] ?? 1;
  const P = toZUp(model.positions, model.unitScale ? 'z' : up, scale);
  if (!P.length || !model.triangles.length) throw new Error('The model has no faces');
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, y, z] of P) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  const w = x1 - x0, d = y1 - y0, h = z1 - z0;
  if (w > 40 || d > 40 || h > 20) throw new Error(`The model is ${w.toFixed(1)} × ${d.toFixed(1)} × ${h.toFixed(1)} m; check the unit`);
  if (w < 0.05 || d < 0.05) throw new Error('The model has no floor footprint');
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const positions = P.map(([x, y, z]) => [x - cx, y - cy, z - z0]);
  let triangles = model.triangles;
  if (triangles.length > maxTriangles) triangles = triangles.filter((_, i) => i % Math.ceil(triangles.length / maxTriangles) === 0);
  const hull = convexHull(positions.map(([x, y]) => [x, y]));
  const r3 = (v) => Math.round(v * 1000) / 1000;
  return { name, positions: positions.map((p) => p.map(r3)), triangles, hull: hull.map((p) => p.map(r3)), w: r3(w), d: r3(d), h: r3(h) };
}

// --- D36: free walls (straight, angled and curved), as polylines of their centre line ----------

/** Whether segments ab and cd cross (touching counts). */
export function segmentsIntersect(a, b, c, d) {
  const cr = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = cr(c, d, a), d2 = cr(c, d, b), d3 = cr(a, b, c), d4 = cr(a, b, d);
  return ((d1 > 0) !== (d2 > 0) || d1 === 0 || d2 === 0) && ((d3 > 0) !== (d4 > 0) || d3 === 0 || d4 === 0)
    && Math.min(a[0], b[0]) <= Math.max(c[0], d[0]) + 1e-12 && Math.min(c[0], d[0]) <= Math.max(a[0], b[0]) + 1e-12
    && Math.min(a[1], b[1]) <= Math.max(c[1], d[1]) + 1e-12 && Math.min(c[1], d[1]) <= Math.max(a[1], b[1]) + 1e-12;
}

/** Distance between segments ab and cd (0 when they cross). */
export function segmentSegmentDistance(a, b, c, d) {
  if (segmentsIntersect(a, b, c, d)) return 0;
  return Math.min(segmentDistance(a, c, d), segmentDistance(b, c, d), segmentDistance(c, a, b), segmentDistance(d, a, b));
}

/** Distance from p to a polyline. */
export function polylineDistance(p, pts) {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, segmentDistance(p, pts[i - 1], pts[i]));
  return pts.length === 1 ? Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) : d;
}

/** Points on a circle arc from angle a0 to a1 (radians, anticlockwise when a1 > a0), about every `step` metres. */
export function arcPoints([cx, cy], r, a0, a1, step = 0.3) {
  const n = Math.max(2, Math.ceil((Math.abs(a1 - a0) * r) / step));
  return Array.from({ length: n + 1 }, (_, i) => { const a = a0 + ((a1 - a0) * i) / n; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
}

/** The arc through three points (start, a point on it, end), or null when they are in a line. */
export function arcThrough(p, q, r, step = 0.3) {
  const ax = p[0], ay = p[1], bx = q[0], by = q[1], cx = r[0], cy = r[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return null;
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
  const R = Math.hypot(ax - ux, ay - uy);
  const ang = (x, y) => Math.atan2(y - uy, x - ux);
  const a0 = ang(ax, ay), am = ang(bx, by);
  let a1 = ang(cx, cy);
  // go from a0 to a1 the way that passes am
  const norm = (a) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const ccw = norm(am - a0) < norm(a1 - a0);
  a1 = ccw ? a0 + norm(a1 - a0) : a0 - norm(a0 - a1);
  return { centre: [ux, uy], r: R, a0, a1, pts: arcPoints([ux, uy], R, a0, a1, step) };
}

/** Left and right edges of a wall of thickness t along a polyline (mitred joints, capped mitres). */
export function wallEdges(pts, t) {
  const h = t / 2, L = [], R = [];
  const nrm = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [-dy / l, dx / l]; };
  for (let i = 0; i < pts.length; i++) {
    const n0 = i > 0 ? nrm(pts[i - 1], pts[i]) : null, n1 = i < pts.length - 1 ? nrm(pts[i], pts[i + 1]) : null;
    let n = n0 && n1 ? [n0[0] + n1[0], n0[1] + n1[1]] : (n0 ?? n1);
    const l = Math.hypot(n[0], n[1]) || 1;
    n = [n[0] / l, n[1] / l];
    const k = n0 && n1 ? Math.min(3, 1 / Math.max(0.2, n[0] * n1[0] + n[1] * n1[1])) : 1;
    L.push([pts[i][0] + n[0] * h * k, pts[i][1] + n[1] * h * k]);
    R.push([pts[i][0] - n[0] * h * k, pts[i][1] - n[1] * h * k]);
  }
  return { L, R };
}

/** The closed plan outline of a wall along a polyline. */
export function wallOutline(pts, t) {
  const { L, R } = wallEdges(pts, t);
  return [...L, ...R.reverse()];
}

/** Length of a polyline. */
export function polylineLength(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return s;
}

/** The mesh of a free wall: { vertices, faces } in plan coordinates, z up. */
export function freeWallMesh(w) {
  const { L, R } = wallEdges(w.pts, w.t), n = w.pts.length, v = [];
  for (const [x, y] of L) v.push([x, y, 0]);
  for (const [x, y] of R) v.push([x, y, 0]);
  for (const [x, y] of L) v.push([x, y, w.h]);
  for (const [x, y] of R) v.push([x, y, w.h]);
  const l0 = (i) => i, r0 = (i) => n + i, l1 = (i) => 2 * n + i, r1 = (i) => 3 * n + i, f = [];
  for (let i = 0; i < n - 1; i++) {
    f.push([l0(i), l0(i + 1), l1(i + 1), l1(i)]);          // left face
    f.push([r0(i + 1), r0(i), r1(i), r1(i + 1)]);          // right face
    f.push([l1(i), l1(i + 1), r1(i + 1), r1(i)]);          // top
    f.push([l0(i + 1), l0(i), r0(i), r0(i + 1)]);          // bottom
  }
  f.push([r0(0), l0(0), l1(0), r1(0)], [l0(n - 1), r0(n - 1), r1(n - 1), l1(n - 1)]);   // ends
  return { vertices: v, faces: f };
}

