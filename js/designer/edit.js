// Moving and turning pieces by hand (docs/DESIGNER.md D32). Pure functions: no three.js, no DOM.

import { KINDS } from './program.js';
import { distToRun, galleryWalls, passable, removedEdges } from './placement.js';
import { footprintPolygon, pointInPolygon, segmentSegmentDistance } from './shapes.js';

const WALL_CLEAR = 0.1;     // a free-standing piece keeps this far inside its gallery's walls

/** The gallery index under plan point p, or -1. */
export function galleryAt(layout, [x, y]) {
  const { site, cells } = layout;
  const i = Math.floor(x), j = Math.floor(y);
  if (i < 0 || j < 0 || i >= site.nx || j >= site.ny) return -1;
  return cells[j * site.nx + i];
}

/** 0.5 m points of a gallery (cell quarters), as placement uses them. */
export function galleryPoints(layout, gi) {
  const { site, cells } = layout, pts = [];
  for (let k = 0; k < cells.length; k++) {
    if (cells[k] !== gi) continue;
    const i = k % site.nx, j = Math.floor(k / site.nx);
    for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) pts.push([i + dx, j + dy]);
  }
  return pts;
}

/** A wall piece snapped to the nearest wall of the gallery under (x, y): on the wall, facing in. */
export function snapToWall(layout, piece, [x, y]) {
  const gi = galleryAt(layout, [x, y]);
  if (gi < 0) return null;
  let best = null;
  for (const run of galleryWalls(layout.site, layout.cells, gi, removedEdges(layout))) {
    const half = piece.w / 2 + 0.3;
    if (run.to - run.from < 2 * half) continue;
    const t = Math.max(run.from + half, Math.min(run.to - half, run.axis === 'v' ? y : x));
    const q = run.axis === 'v' ? [run.at, t] : [t, run.at];
    const d = Math.hypot(q[0] - x, q[1] - y);
    if (!best || d < best.d) best = { d, q, run };
  }
  if (!best) return null;
  const off = piece.d / 2 + 0.1, n = best.run.normal;
  return { ...piece, gallery: gi, x: best.q[0] + n[0] * off, y: best.q[1] + n[1] * off, rot: Math.atan2(n[1], n[0]) };
}

function polygonsOverlap(a, b) {
  if (a.some((p) => pointInPolygon(p, b)) || b.some((p) => pointInPolygon(p, a))) return true;
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    const p1 = a[i], p2 = a[(i + 1) % a.length], q1 = b[j], q2 = b[(j + 1) % b.length];
    if (cross(p1, p2, q1) * cross(p1, p2, q2) < 0 && cross(q1, q2, p1) * cross(q1, q2, p2) < 0) return true;
  }
  return false;
}

/**
 * D32: what is wrong with a piece where it stands. Issues: 'outside' (not wholly inside one
 * gallery, or within 0.1 m of its walls), 'overlap' (with another piece), 'passage' (no walkable
 * way left between the gallery's doors). An empty list means the place is fine.
 */
export function pieceIssues(layout, placement, piece) {
  const issues = [];
  const gi = galleryAt(layout, [piece.x, piece.y]);
  const poly = footprintPolygon(piece);
  if (gi < 0) return ['outside'];
  if (!KINDS[piece.kind]?.wall) {
    const runs = galleryWalls(layout.site, layout.cells, gi, removedEdges(layout));
    const samples = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      for (let t = 0; t <= 1; t += 0.25) samples.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    if (samples.some((q) => galleryAt(layout, q) !== gi || runs.some((r) => distToRun(r, q) < WALL_CLEAR))) issues.push('outside');
  }
  for (const o of placement.placed) {
    if (o.id === piece.id) continue;
    if (polygonsOverlap(poly, footprintPolygon(o))) { issues.push('overlap'); break; }
  }
  // D36: a piece may not stand in a free wall
  const fw = layout.freeWalls ?? [];
  if (!issues.includes('overlap') && fw.some((w) => w.pts.slice(1).some((b, i) => poly.some((a, j) => segmentSegmentDistance(a, poly[(j + 1) % poly.length], w.pts[i], b) < w.t / 2 + 0.05)))) issues.push('overlap');
  if (!KINDS[piece.kind]?.wall) {
    const doors = layout.doors.filter((d) => d.a === gi || d.b === gi).map((d) => d.centre);
    const others = placement.placed.filter((o) => !o.wall && o.id !== piece.id && o.gallery === gi);
    if (!passable(galleryPoints(layout, gi), doors, [...others, piece], fw)) issues.push('passage');
  }
  return issues;
}

/**
 * D32: the piece moved to (x, y) and turned to `rot` (wall pieces snap to a wall and face in).
 * Returns { piece, issues }; the placement itself is not changed.
 */
export function movePiece(layout, placement, id, [x, y], rot = null) {
  const old = placement.placed.find((p) => p.id === id);
  if (!old) return null;
  let piece;
  if (KINDS[old.kind]?.wall) piece = snapToWall(layout, old, [x, y]) ?? { ...old, x, y };
  else piece = { ...old, x, y, rot: rot ?? old.rot, gallery: galleryAt(layout, [x, y]) };
  return { piece, issues: pieceIssues(layout, placement, piece) };
}

/** A copy of the placement with one piece replaced. */
export function withPiece(placement, piece) {
  return { ...placement, placed: placement.placed.map((p) => (p.id === piece.id ? piece : p)) };
}

export const ISSUE_TEXT = {
  outside: 'must stand wholly inside one gallery, clear of its walls',
  overlap: 'overlaps another piece or a wall',
  passage: 'blocks the way between this gallery’s doors (with its 1.2 m keep-clear zone)',
};

/** D37: a piece scaled by f about its centre (all three dimensions; a model's mesh and hull too). */
export function scalePiece(piece, f) {
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const out = { ...piece, w: r3(piece.w * f), d: r3(piece.d * f), h: r3(piece.h * f) };
  if (piece.model) {
    const m = piece.model;
    out.model = { ...m, positions: m.positions.map((p) => p.map((v) => r3(v * f))), hull: m.hull.map((p) => p.map((v) => r3(v * f))), w: out.w, d: out.d, h: out.h };
    out.hull = out.model.hull;
  }
  return out;
}
