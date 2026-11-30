// Free walls (docs/DESIGNER.md D36): walls off the 1 m grid — angled, and curved.
// Galleries still grow on the grid; these walls are gestures laid over it after the pieces are placed:
//   rotunda   a curved wall around a gallery's central piece, open toward its doors;
//   splay     angled walls flaring from a passage into the gallery it leads to;
//   chamfer   a 45° wall across a gallery corner;
//   drawn     straight (polyline) or curved (three-point arc) walls drawn by the user.
// A free wall is { id, kind, gallery, pts: [[x, y]...] (its centre line), t (thickness), h (height) }.

import { KINDS } from './program.js';
import { footprintDistance } from './geometry.js';
import { distToRun, galleryWalls, removedEdges } from './placement.js';
import { KEEP_CLEAR, obstacleMask, simWalls } from './evaluate.js';
import { galleryPoints, pieceIssues, withPiece } from './edit.js';
import { arcPoints, footprintPolygon, polylineDistance, polylineLength, segmentDistance, segmentSegmentDistance, wallEdges } from './shapes.js';

export const FREE_T = 0.15;           // thickness of partitions
export const GESTURES = { straighten: true, rotunda: true, splay: true, chamfer: true };

const hyp = (x, y) => Math.hypot(x, y);
const cellOf = (layout, [x, y]) => {
  const { site } = layout, i = Math.floor(x), j = Math.floor(y);
  return i < 0 || j < 0 || i >= site.nx || j >= site.ny ? -1 : layout.cells[j * site.nx + i];
};
const doorSeg = (d) => (d.axis === 'v' ? [[d.at, d.from], [d.at, d.to]] : [[d.from, d.at], [d.to, d.at]]);

/** Points every `step` metres along a polyline, with their distance from the start. */
export function samples(pts, step = 0.2) {
  const out = [];
  let s0 = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = hyp(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(L / step));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) out.push({ p: [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n], s: s0 + (L * k) / n });
    s0 += L;
  }
  return out;
}

/**
 * Whether a gesture fits where it is: inside its gallery and clear of its walls (except at ends that
 * are meant to meet a wall), clear of pieces (free ones by their keep-clear zone), doors and other free walls.
 */
function pointOk(layout, placement, gi, runs, p, others, { atEnd = false, wallClear = 0.5, doorClear = 0.8, ownDoor = null, around = null } = {}) {
  if (!atEnd && cellOf(layout, p) !== gi) return false;
  if (!atEnd && runs.some((r) => distToRun(r, p) < wallClear)) return false;
  for (const q of placement.placed) {
    const need = q.id === around ? KEEP_CLEAR + 0.6 : KINDS[q.kind]?.wall ? 0.45 : KEEP_CLEAR;
    if (footprintDistance(p, q) < need) return false;
  }
  for (const d of layout.doors) {
    if (d === ownDoor) continue;
    const [a, b] = doorSeg(d);
    if (segmentDistance(p, a, b) < doorClear) return false;
  }
  return !others.some((o) => polylineDistance(p, o.pts) < 0.6);
}

function fits(layout, placement, w, others, { endSkip = [0, 0], ...opts } = {}) {
  const runs = galleryWalls(layout.site, layout.cells, w.gallery, removedEdges(layout));
  const len = polylineLength(w.pts);
  return samples(w.pts).every(({ p, s }) => pointOk(layout, placement, w.gallery, runs, p, others, { ...opts, atEnd: s < endSkip[0] || s > len - endSkip[1] }));
}

/**
 * Whether visitors can still do everything with these free walls: reach every gallery and the exit
 * from the entrance (outside keep-clear zones), and get near every piece.
 */
export function reachable(layout, placement) {
  const walls = simWalls(layout), obst = obstacleMask(walls, placement.placed);
  const { site } = layout;
  const cell = (k) => walls.cellOf([(k % site.nx) + 0.5, Math.floor(k / site.nx) + 0.5]);
  const start = cell(site.entrance), seen = new Uint8Array(walls.nx * walls.ny), queue = [start];
  seen[start] = 1;
  for (let n = 0; n < queue.length; n++) {
    const k = queue[n], i = k % walls.nx;
    for (const b of [k + 1, k - 1, k + walls.nx, k - walls.nx]) {
      if (b < 0 || b >= seen.length || seen[b] || obst[b] || !walls.room[b]) continue;
      if ((b === k + 1 && i === walls.nx - 1) || (b === k - 1 && i === 0)) continue;
      if (!walls.openBetween(k, b)) continue;
      seen[b] = 1; queue.push(b);
    }
  }
  if (!seen[cell(site.exit)]) return false;
  const rooms = new Set();
  for (let k = 0; k < seen.length; k++) if (seen[k]) rooms.add(walls.room[k]);
  if (layout.galleries.some((g) => !rooms.has(g.id))) return false;
  for (const p of placement.placed) {
    const r = p.wall ? 2.2 : KEEP_CLEAR + 1.0;
    let ok = false;
    for (let k = 0; k < seen.length && !ok; k++) {
      if (!seen[k]) continue;
      const c = walls.centre(k);
      if (Math.abs(c[0] - p.x) > r + 3 || Math.abs(c[1] - p.y) > r + 3) continue;
      if (footprintDistance(c, p) <= r) ok = true;
    }
    if (!ok) return false;
  }
  return true;
}

/**
 * Rotunda: a curved wall around the central piece of a dedicated gallery, open toward its doors.
 * Where the full circle does not fit, the arcs that do (at least 1.5 m each, 40% of the circle in all)
 * still wrap the piece.
 */
export function rotundaFor(layout, placement, g, H, others) {
  const p0 = placement.placed.find((q) => q.gallery === g.index && !q.wall && q.priority >= 4);
  if (!p0) return null;
  // where it stands, or at the middle of its gallery (if allowed there)
  const pts = galleryPoints(layout, g.index);
  const mid = pts.reduce((a, q) => [a[0] + q[0] / pts.length, a[1] + q[1] / pts.length], [0, 0]);
  let best = null;
  for (const c of [[p0.x, p0.y], [Math.round(mid[0] * 2) / 2, Math.round(mid[1] * 2) / 2]]) {
    const p = { ...p0, x: c[0], y: c[1] };
    if ((c[0] !== p0.x || c[1] !== p0.y) && pieceIssues(layout, placement, p).length) continue;
    const pl = withPiece(placement, p);
    const r = ringAround(layout, pl, g, p, others);
    if (r && (!best || r.total > best.total + 0.3)) best = { ...r, piece: p };
  }
  if (!best) return null;
  const walls = best.keep.map(([i0, i1], k) => ({ id: `R${g.index + 1}${String.fromCharCode(97 + k)}`, kind: 'rotunda', gallery: g.index,
    pts: arcPoints([best.piece.x, best.piece.y], best.R, i0 * best.da, i1 * best.da, 0.3), t: FREE_T, h: Math.min(H, 3.2), around: p0.id }));
  return { walls, piece: best.piece };
}

export function ringAround(layout, placement, g, p, others) {
  const reach = Math.max(...footprintPolygon(p).map(([x, y]) => hyp(x - p.x, y - p.y)));
  const doors = layout.doors.filter((d) => d.a === g.index || d.b === g.index);
  const runs = galleryWalls(layout.site, layout.cells, g.index, removedEdges(layout));
  let best = null;
  for (const R of [reach + KEEP_CLEAR + 1.1, reach + KEEP_CLEAR + 1.5, reach + KEEP_CLEAR + 0.9]) {
    const half = Math.asin(Math.min(1, 1.3 / R)) + 0.08;
    const n = Math.ceil((2 * Math.PI * R) / 0.25), da = (2 * Math.PI) / n;
    const ok = Array.from({ length: n }, (_, i) => {
      const a = i * da, q = [p.x + R * Math.cos(a), p.y + R * Math.sin(a)];
      if (doors.some((d) => Math.abs(Math.atan2(Math.sin(a - Math.atan2(d.centre[1] - p.y, d.centre[0] - p.x)), Math.cos(a - Math.atan2(d.centre[1] - p.y, d.centre[0] - p.x)))) < half)) return false;
      return pointOk(layout, placement, g.index, runs, q, others, { around: p.id, wallClear: 0.6 });
    });
    if (ok.every(Boolean)) continue;   // no opening at all: never close a piece in
    // runs of allowed angles, going round from a forbidden one
    const first = ok.indexOf(false), arcs = [];
    let cur = null;
    for (let m = 1; m <= n; m++) {
      const i = (first + m) % n;
      if (ok[i]) { if (!cur) cur = [first + m, first + m]; else cur[1] = first + m; } else if (cur) { arcs.push(cur); cur = null; }
    }
    const keep = arcs.filter(([i0, i1]) => (i1 - i0) * da * R >= 1.5);
    const total = keep.reduce((acc, [i0, i1]) => acc + (i1 - i0) * da, 0);
    if (total < 0.4 * 2 * Math.PI) continue;
    if (!best || total > best.total) best = { R, keep, da, total };
  }
  return best;
}

/** Splayed passage: two angled walls flaring from a door's jambs into the gallery it leads to. */
function splaysFor(layout, placement, d, H, others) {
  if (d.a < 0 || d.b < 0) return [];
  const gi = d.b;
  const n = d.axis === 'v' ? (cellOf(layout, [d.at + 0.25, d.centre[1]]) === gi ? [1, 0] : [-1, 0]) : (cellOf(layout, [d.centre[0], d.at + 0.25]) === gi ? [0, 1] : [0, -1]);
  const t = d.axis === 'v' ? [0, 1] : [1, 0], L = 1.3, s = Math.SQRT1_2;
  const out = [];
  for (const [jamb, sign] of [[d.from, -1], [d.to, 1]]) {
    const j = d.axis === 'v' ? [d.at, jamb] : [jamb, d.at];
    const dir = [(n[0] + sign * t[0]) * s, (n[1] + sign * t[1]) * s];
    const w = { id: `S${d.id}${sign < 0 ? 'a' : 'b'}`, kind: 'splay', gallery: gi, pts: [j, [j[0] + dir[0] * L, j[1] + dir[1] * L]], t: FREE_T, h: Math.min(H, 3.2) };
    if (fits(layout, placement, w, [...others, ...out], { endSkip: [0.6, 0], ownDoor: d, wallClear: 0.3 })) out.push(w);
  }
  return out;
}

/** Chamfered corners: a 45° wall across each convex corner of a gallery larger than 24 m². */
function chamfersFor(layout, placement, g, H, others) {
  if (g.area < 24) return [];
  const { site } = layout, L = 1.2, out = [];
  for (let y = 1; y < site.ny; y++) for (let x = 1; x < site.nx; x++) {
    const around = [[x - 1, y - 1], [x, y - 1], [x - 1, y], [x, y]].map(([i, j]) => layout.cells[j * site.nx + i] === g.index);
    if (around.filter(Boolean).length !== 1) continue;
    const k = around.indexOf(true), sx = k % 2 ? 1 : -1, sy = k >= 2 ? 1 : -1;
    const A = [x + sx * L, y], B = [x, y + sy * L];
    // both walls run straight for L from the corner
    const straight = [[x + sx * (L - 0.05), y], [x, y + sy * (L - 0.05)]].every(([px, py], m) => (m === 0
      ? cellOf(layout, [px, py + sy * 0.05]) === g.index && cellOf(layout, [px, py - sy * 0.05]) !== g.index
      : cellOf(layout, [px + sx * 0.05, py]) === g.index && cellOf(layout, [px - sx * 0.05, py]) !== g.index));
    if (!straight) continue;
    const w = { id: `C${g.index + 1}-${x}-${y}`, kind: 'chamfer', gallery: g.index, pts: [A, B], t: 0.2, h: H };
    if (layout.doors.some((d) => segmentSegmentDistance(A, B, ...doorSeg(d)) < 1.0)) continue;
    if (fits(layout, placement, w, [...others, ...out], { endSkip: [0.3, 0.3], wallClear: 0.25, doorClear: 1.0 })) out.push(w);
  }
  return out;
}

/**
 * D39: stepped walls straightened. Where two grid-grown galleries meet on a slant, their shared wall
 * zigzags in 1-2 m steps. Each such staircase (3 or more alternating steps, none longer than 2 m,
 * no door on it, no wall piece hung on it) becomes one straight wall from its first corner to its last,
 * if that wall stays within 1 m of the steps, inside the two galleries and clear of pieces.
 * Returns [{ zone, wall }]: the zone (edges removed, cells re-sided) and the new wall.
 */
export function staircases(layout, placement, others = []) {
  const { site, cells, doors } = layout, { nx, ny } = site;
  const gal = (i, j) => (i >= 0 && j >= 0 && i < nx && j < ny && site.mask[j * nx + i] ? cells[j * nx + i] : -1);
  const onDoor = (axis, at, s) => doors.some((d) => d.axis === axis && Math.abs(d.at - at) < 1e-9 && d.from < s + 1 && d.to > s);
  const hung = (axis, at, s) => placement.placed.some((p) => p.wall && segmentDistance([p.x, p.y], ...(axis === 'v' ? [[at, s], [at, s + 1]] : [[s, at], [s + 1, at]])) < p.d / 2 + 0.35
    && (axis === 'v' ? p.y > s - p.w / 2 && p.y < s + 1 + p.w / 2 : p.x > s - p.w / 2 && p.x < s + 1 + p.w / 2));
  // unit edges between two different galleries, by pair
  const pairs = new Map();
  const addEdge = (a, b, e) => {
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push(e);
  };
  for (let j = 0; j < ny; j++) for (let i = 1; i < nx; i++) {
    const a = gal(i - 1, j), b = gal(i, j);
    if (a >= 0 && b >= 0 && a !== b) addEdge(a, b, { axis: 'v', at: i, s: j, p: [i, j], q: [i, j + 1] });
  }
  for (let j = 1; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = gal(i, j - 1), b = gal(i, j);
    if (a >= 0 && b >= 0 && a !== b) addEdge(a, b, { axis: 'h', at: j, s: i, p: [i, j], q: [i + 1, j] });
  }
  const out = [];
  const vk = ([x, y]) => `${x},${y}`;
  for (const [key, edges] of pairs) {
    const [ga, gb] = key.split('|').map(Number);
    const usable = edges.filter((e) => !onDoor(e.axis, e.at, e.s) && !site.cuts.has(`${e.axis}${e.at}:${e.s}`));
    // chains of unit edges through vertices shared by exactly two of them
    const at = new Map();
    for (const e of usable) for (const v of [e.p, e.q]) { if (!at.has(vk(v))) at.set(vk(v), []); at.get(vk(v)).push(e); }
    const used = new Set();
    for (const e0 of usable) {
      if (used.has(e0)) continue;
      // walk back to an end of the chain, then forward collecting it
      let cur = e0, from = e0.p, guard = 0;
      for (;;) {
        const nxt = (at.get(vk(from)) ?? []).filter((x) => x !== cur);
        if (nxt.length !== 1 || nxt[0] === e0 || guard++ > 4000) break;
        cur = nxt[0]; from = vk(cur.p) === vk(from) ? cur.q : cur.p;
      }
      const chain = [], verts = [from];
      let v = from, e = cur;
      while (e && !used.has(e)) {
        used.add(e); chain.push(e);
        v = vk(e.p) === vk(v) ? e.q : e.p; verts.push(v);
        const nxt = (at.get(vk(v)) ?? []).filter((x) => x !== e && !used.has(x));
        e = (at.get(vk(v)) ?? []).length === 2 ? nxt[0] : null;
      }
      // runs: [dx, dy, length, first edge index]
      const runs = [];
      chain.forEach((ed, i) => {
        const a = verts[i], b = verts[i + 1], d = [b[0] - a[0], b[1] - a[1]];
        const last = runs.at(-1);
        if (last && last.d[0] === d[0] && last.d[1] === d[1]) { last.n++; last.to = i + 1; } else runs.push({ d, n: 1, from: i, to: i + 1 });
      });
      const taken = new Array(runs.length).fill(false);
      // 1. zigzags: windows of 3+ runs that keep going one way in x and one way in y, with jogs of 2 m or
      //    less inside, become one straight wall if it stays within 1 m of the steps (the longest first)
      let i = 0;
      while (i < runs.length) {
        let k = i;
        const dirs = new Set([runs[i].d.join()]);
        while (k + 1 < runs.length) {
          const nd = runs[k + 1].d.join();
          if (!dirs.has(nd) && dirs.size === 2) break;
          dirs.add(nd); k++;
        }
        let took = false;
        for (let k2 = k; k2 >= i + 2 && !took; k2--) {
          if (runs.slice(i + 1, k2).filter((r) => r.n <= 2).length < 2) continue;   // a zigzag has 2+ short steps
          const S = verts[runs[i].from], E = verts[runs[k2].to], vs = verts.slice(runs[i].from, runs[k2].to + 1);
          if (Math.max(...vs.map((v) => segmentDistance(v, S, E))) > 1.0) continue;
          const zone = makeZone(layout, placement, ga, gb, S, E, chain.slice(runs[i].from, runs[k2].to), vs, others, hung);
          if (zone) { out.push(zone); for (let m = i; m <= k2; m++) taken[m] = true; i = k2 + 1; took = true; }
        }
        if (!took) i++;
      }
      // 2. jogs: a step of 2 m or less between two walls running the same way becomes a short ramp
      //    from 1-2 m before the step to 1-2 m after it; the long walls stay straight
      for (let r = 1; r + 1 < runs.length; r++) {
        if (taken[r - 1] || taken[r] || taken[r + 1] || runs[r].n > 2) continue;
        if (runs[r - 1].d.join() !== runs[r + 1].d.join()) continue;   // a notch, not a jog
        const L = Math.min(2, runs[r - 1].n, runs[r + 1].n);
        const a0 = runs[r - 1].to - L, b0 = runs[r + 1].from + L;
        const S = verts[a0], E = verts[b0], vs = verts.slice(a0, b0 + 1);
        if (Math.max(...vs.map((v) => segmentDistance(v, S, E))) > 1.0) continue;
        const zone = makeZone(layout, placement, ga, gb, S, E, chain.slice(a0, b0), vs, [...others, ...out.map((z) => z.wall)], hung);
        if (zone) { out.push(zone); taken[r - 1] = taken[r] = taken[r + 1] = true; }
      }
    }
  }
  return out;
}

function makeZone(layout, placement, ga, gb, S, E, steps, verts, others, hung) {
  if (Math.max(...verts.map((v) => segmentDistance(v, S, E))) > 1.0) return null;
  if (steps.some((e) => hung(e.axis, e.at, e.s))) return null;
  const { site } = layout;
  const line = [S, E], side = (x, y) => Math.sign((E[0] - S[0]) * (y - S[1]) - (E[1] - S[1]) * (x - S[0]));
  // the cells by the steps, and which side of the new wall gallery a is on
  const cells = new Set();
  for (const e of steps) {
    const [ci, cj] = e.axis === 'v' ? [[e.at - 1, e.s], [e.at, e.s]] : [[e.s, e.at - 1], [e.s, e.at]];
    for (const [i, j] of [ci, cj]) cells.add(j * site.nx + i);
  }
  let votes = 0;
  for (const k of cells) {
    const x = (k % site.nx) + 0.5, y = Math.floor(k / site.nx) + 0.5, sd = side(x, y);
    if (layout.cells[k] === ga) votes += sd; else votes -= sd;
  }
  const sideA = votes >= 0 ? 1 : -1;
  const wall = { id: `Z${ga + 1}-${gb + 1}-${S.join('-')}`, kind: 'straight', gallery: ga, pts: [[...S], [...E]], t: 0.2, h: layout.site.height };
  // inside the two galleries, clear of pieces, doors and other free walls
  for (const { p } of samples(wall.pts, 0.2)) {
    const c = cellOf(layout, p);
    if (c !== ga && c !== gb && segmentDistance(p, S, E) >= 0) {
      const near = [[0.05, 0.05], [-0.05, 0.05], [0.05, -0.05], [-0.05, -0.05]].map(([dx, dy]) => cellOf(layout, [p[0] + dx, p[1] + dy]));
      if (!near.every((n) => n === ga || n === gb)) return null;
    }
    for (const q of placement.placed) if (footprintDistance(p, q) < (KINDS[q.kind]?.wall ? 0.4 : KEEP_CLEAR)) return null;
    for (const d of layout.doors) { const [a, b] = doorSeg(d); if (segmentDistance(p, a, b) < 0.8) return null; }
    if (others.some((o) => polylineDistance(p, o.pts) < 0.5)) return null;
  }
  // pieces of a gallery must stay on their own side
  for (const q of placement.placed) {
    if (!cells.has(Math.floor(q.y) * site.nx + Math.floor(q.x)) && segmentDistance([q.x, q.y], S, E) > 2) continue;
    const want = q.gallery === ga ? sideA : q.gallery === gb ? -sideA : 0;
    if (want && side(q.x, q.y) !== want && segmentDistance([q.x, q.y], S, E) < 3) return null;
  }
  return { zone: { id: wall.id, a: ga, b: gb, line, sideA, cells: [...cells], edges: steps.map((e) => ({ axis: e.axis, at: e.at, s: e.s })) }, wall };
}

/** D36: the wall gestures of a placed layout. Each is kept only if visitors can still do everything. */
export function gestures(layout0, placement0, opts = GESTURES) {
  const H = layout0.site.height, cand = [];
  let placement = placement0;
  const base0 = layout0.freeWalls?.filter((w) => w.kind === 'drawn') ?? [];
  let layout = { ...layout0, smooth: [] };
  if (!reachable({ ...layout, freeWalls: base0 }, placement)) return { freeWalls: base0, placement, smooth: [] };
  // D39 first: stepped walls straightened, one at a time, each kept only if everything stays reachable
  if (opts.straighten) {
    const taken = new Set();
    for (const { zone, wall } of staircases(layout, placement)) {
      if (zone.cells.some((k) => taken.has(k))) continue;
      const L = { ...layout, smooth: [...layout.smooth, zone] };
      if (!reachable({ ...L, freeWalls: [...base0, ...cand, wall] }, placement)) continue;
      layout = L; cand.push(wall);
      for (const k of zone.cells) taken.add(k);
    }
  }
  if (opts.rotunda) for (const g of layout.galleries) {
    if (!g.dedicated) continue;
    const r = rotundaFor(layout, placement, g, H, cand);
    if (!r) continue;
    const pl = withPiece(placement, r.piece);
    if (!reachable({ ...layout, freeWalls: [...base0, ...cand, ...r.walls] }, pl)) continue;
    placement = pl;
    cand.push(...r.walls);
  }
  if (opts.splay) for (const d of layout.doors) cand.push(...splaysFor(layout, placement, d, H, cand));
  if (opts.chamfer) for (const g of layout.galleries) cand.push(...chamfersFor(layout, placement, g, H, cand));
  const base = base0;
  const smooth = layout.smooth;
  if (reachable({ ...layout, freeWalls: [...base, ...cand] }, placement)) return { freeWalls: [...base, ...cand], placement, smooth };
  const keep = [...base, ...cand.filter((w) => w.kind === 'straight')];
  // a rotunda's arcs stand or fall together
  const groups = new Map();
  for (const w of cand.filter((x) => x.kind !== 'straight')) { const key = w.kind === 'rotunda' ? `R${w.gallery}` : w.id; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(w); }
  for (const ws of groups.values()) if (reachable({ ...layout, freeWalls: [...keep, ...ws] }, placement)) keep.push(...ws);
  return { freeWalls: keep, placement, smooth };
}

export { freeWallMesh as freeWallSolid } from './shapes.js';

/** A free wall moved by (dx, dy), turned by `rot` and scaled by `scale` about point `about` (default its centre). */
export function transformWall(w, { dx = 0, dy = 0, rot = 0, scale = 1, about = null } = {}) {
  const c = about ?? wallCentre(w), cs = Math.cos(rot), sn = Math.sin(rot);
  const pts = w.pts.map(([x, y]) => {
    const u = (x - c[0]) * scale, v = (y - c[1]) * scale;
    return [c[0] + cs * u - sn * v + dx, c[1] + sn * u + cs * v + dy];
  });
  return { ...w, pts };
}
export function wallCentre(w) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of w.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

/**
 * D36-D37: what is wrong with a free wall where it stands: 'outside' (off the floor), 'overlap' (through a
 * piece's footprint), 'passage' (visitors could no longer reach every gallery, the exit and every piece).
 */
export function wallIssues(layout, placement, w) {
  const issues = [];
  const { site } = layout;
  if (samples(w.pts, 0.25).some(({ p }) => { const i = Math.floor(p[0]), j = Math.floor(p[1]); return i < 0 || j < 0 || i >= site.nx || j >= site.ny || !site.mask[j * site.nx + i]; })) issues.push('outside');
  if (placement.placed.some((q) => samples(w.pts, 0.1).some(({ p }) => footprintDistance(p, q) < w.t / 2 + 0.05))) issues.push('overlap');
  const others = (layout.freeWalls ?? []).filter((o) => o.id !== w.id);
  if (!issues.includes('outside') && !reachable({ ...layout, freeWalls: [...others, w] }, placement)) issues.push('passage');
  return issues;
}

export const WALL_KIND_TEXT = { straight: 'Straightened step wall', rotunda: 'Rotunda (curved, around the central piece)', splay: 'Splayed passage', chamfer: 'Chamfered corner', drawn: 'Drawn wall' };
