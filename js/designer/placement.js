// Placing pieces in their galleries (docs/DESIGNER.md D13).

import { KINDS } from './program.js';
import { edgeKey } from './sites.js';

const WALL_GAP = 0.6;        // metres kept clear beside doors and between wall pieces
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const hyp = (x, y) => Math.sqrt(x * x + y * y);

/** The straight wall runs around gallery gi, with the inward normal: { axis, at, from, to, normal }. */
export function galleryWalls(site, cells, gi) {
  const { nx } = site, groups = new Map();
  const add = (axis, at, s, normal) => {
    const key = `${axis}${at}${normal}`;
    if (!groups.has(key)) groups.set(key, { axis, at, normal, spans: [] });
    groups.get(key).spans.push(s);
  };
  for (let k = 0; k < cells.length; k++) {
    if (cells[k] !== gi) continue;
    const i = k % nx, j = Math.floor(k / nx);
    const sides = [[i + 1, j, 'v', i + 1, j, [-1, 0]], [i - 1, j, 'v', i, j, [1, 0]], [i, j + 1, 'h', j + 1, i, [0, -1]], [i, j - 1, 'h', j, i, [0, 1]]];
    for (const [ii, jj, axis, at, s, normal] of sides) {
      const m = ii >= 0 && jj >= 0 && ii < nx && jj < site.ny ? jj * nx + ii : -1;
      const same = m >= 0 && site.mask[m] && cells[m] === gi && !site.cuts.has(edgeKey(k, m));
      if (!same) add(axis, at, s, normal);
    }
  }
  const runs = [];
  for (const { axis, at, normal, spans } of groups.values()) {
    spans.sort((a, b) => a - b);
    let from = spans[0], to = spans[0] + 1;
    const flush = () => runs.push({ axis, at, from, to, normal });
    for (const s of spans.slice(1)) { if (s === to) to = s + 1; else { flush(); from = s; to = s + 1; } }
    flush();
  }
  return runs;
}

const pointOn = (run, t) => (run.axis === 'v' ? [run.at, t] : [t, run.at]);
const along = (run, p) => (run.axis === 'v' ? p[1] : p[0]);
function distToRun(run, p) {
  const t = clamp(along(run, p), run.from, run.to);
  const q = pointOn(run, t);
  return hyp(p[0] - q[0], p[1] - q[1]);
}

/** The door a visitor enters gallery gi by, and its inward direction. */
export function entryDoor(layout, gi) {
  const d = layout.doors.find((x) => x.b === gi) ?? layout.doors.find((x) => x.a === gi);
  if (!d) return null;
  const { site, cells } = layout;
  const probe = (dx, dy) => {
    const i = Math.floor(d.centre[0] + dx), j = Math.floor(d.centre[1] + dy);
    return i >= 0 && j >= 0 && i < site.nx && j < site.ny && cells[j * site.nx + i] === gi;
  };
  const inward = d.axis === 'v' ? (probe(0.5, 0) ? [1, 0] : [-1, 0]) : (probe(0, 0.5) ? [0, 1] : [0, -1]);
  return { door: d, centre: d.centre, inward };
}

/** Free intervals of a run once doors (± WALL_GAP) and the run's ends are taken out. */
function freeIntervals(run, doors) {
  let iv = [[run.from + 0.3, run.to - 0.3]];
  for (const d of doors) {
    if (d.axis !== run.axis || d.at !== run.at) continue;
    const a = d.from - WALL_GAP, b = d.to + WALL_GAP;
    iv = iv.flatMap(([x, y]) => (b <= x || a >= y ? [[x, y]] : [[x, a], [b, y]].filter(([u, v]) => v - u > 0.05)));
  }
  return iv.filter(([x, y]) => y > x);
}

function take(intervals, a, b) {
  return intervals.flatMap(([x, y]) => (b <= x || a >= y ? [[x, y]] : [[x, a], [b, y]].filter(([u, v]) => v - u > 0.05)));
}

/**
 * D13: place every piece. Returns { placed: [...], unplaced: [ids] }. A placed piece is
 * { id, gallery, x, y, rot, w, d, h, kind, priority, wall } with rot the direction it faces.
 */
export function placePieces(layout) {
  const { site, cells, program, galleries } = layout;
  const byId = new Map(program.pieces.map((p) => [p.id, p]));
  const placed = [], unplaced = [];
  for (const gal of galleries) {
    const gi = gal.index;
    const runs = galleryWalls(site, cells, gi).map((r) => ({ ...r, free: freeIntervals(r, layout.doors) }));
    const entry = entryDoor(layout, gi);
    const pieces = gal.pieceIds.map((id) => byId.get(id)).sort((a, b) => b.priority - a.priority || b.w - a.w || (a.id < b.id ? -1 : 1));
    const mine = [];

    for (const p of pieces.filter((x) => KINDS[x.kind].wall)) {
      // The best wall faces the entry door: its inward normal points back towards the door, far away.
      const score = (run) => {
        if (!entry) return 0;
        const mid = pointOn(run, (run.from + run.to) / 2);
        const v = [entry.centre[0] - mid[0], entry.centre[1] - mid[1]], n = hyp(v[0], v[1]) || 1;
        return ((run.normal[0] * v[0] + run.normal[1] * v[1]) / n) * Math.min(n, 12);
      };
      const ranked = runs.map((run) => ({ run, s: p.priority >= 4 ? score(run) : Math.max(0, ...run.free.map(([a, b]) => b - a)) }))
        .sort((a, b) => b.s - a.s);
      let done = false;
      for (const { run } of ranked) {
        const fits = run.free.filter(([a, b]) => b - a >= p.w);
        if (!fits.length) continue;
        const want = entry ? along(run, entry.centre) : (run.from + run.to) / 2;
        let best = null;
        for (const [a, b] of fits) {
          const t = clamp(want, a + p.w / 2, b - p.w / 2);
          if (!best || Math.abs(t - want) < Math.abs(best - want)) best = t;
        }
        const [x0, y0] = pointOn(run, best);
        const off = p.d / 2 + 0.1;
        const piece = { id: p.id, gallery: gi, x: x0 + run.normal[0] * off, y: y0 + run.normal[1] * off,
          rot: Math.atan2(run.normal[1], run.normal[0]), w: p.w, d: p.d, h: p.h, kind: p.kind, priority: p.priority, wall: true };
        run.free = take(run.free, best - p.w / 2 - WALL_GAP, best + p.w / 2 + WALL_GAP);
        placed.push(piece); mine.push(piece); done = true;
        break;
      }
      if (!done) unplaced.push(p.id);
    }

    // Free-standing pieces on a 0.5 m grid of points inside the gallery.
    const pts = [];
    for (let k = 0; k < cells.length; k++) {
      if (cells[k] !== gi) continue;
      const i = k % site.nx, j = Math.floor(k / site.nx);
      for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) pts.push([i + dx, j + dy]);
    }
    const doorPts = layout.doors.filter((d) => d.a === gi || d.b === gi).map((d) => d.centre);
    for (const p of pieces.filter((x) => !KINDS[x.kind].wall)) {
      const R = hyp(p.w, p.d) / 2, c = Math.max(1, 0.5 * p.h);
      const D = Math.min(5, Math.max(3, Math.max(p.w, p.d, p.h)));
      const target = gal.dedicated && entry ? [entry.centre[0] + entry.inward[0] * (D + R), entry.centre[1] + entry.inward[1] * (D + R)] : null;
      let best = null;
      // Clearances relax in steps when the gallery is tight: walls 0.8 → 0.2 m, doors 2 → 1 m (beyond the piece).
      for (const [wallGap, doorGap] of [[0.8, 2], [0.4, 2], [0.4, 1.2], [0.2, 1]]) {
        for (const q of pts) {
          const wallD = Math.min(...runs.map((r) => distToRun(r, q)));
          if (wallD < R + wallGap) continue;
          if (doorPts.some((dp) => hyp(q[0] - dp[0], q[1] - dp[1]) < R + doorGap)) continue;
          let clear = wallD - R;
          let ok = true;
          for (const o of mine) {
            const oR = o.wall ? Math.max(o.w, o.d) / 2 : hyp(o.w, o.d) / 2;
            const gap = hyp(q[0] - o.x, q[1] - o.y) - R - oR;
            if (gap < (o.wall ? 0.8 : c)) { ok = false; break; }
            clear = Math.min(clear, gap);
          }
          if (!ok) continue;
          const s = target ? -hyp(q[0] - target[0], q[1] - target[1]) : clear;
          if (!best || s > best[1]) best = [q, s];
        }
        if (best) break;
      }
      if (!best) { unplaced.push(p.id); continue; }
      const [x, y] = best[0];
      const face = entry ? Math.atan2(entry.centre[1] - y, entry.centre[0] - x) : 0;
      const piece = { id: p.id, gallery: gi, x, y, rot: face, w: p.w, d: p.d, h: p.h, kind: p.kind, priority: p.priority, wall: false };
      placed.push(piece); mine.push(piece);
    }
  }
  return { placed, unplaced };
}
