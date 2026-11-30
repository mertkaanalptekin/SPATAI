// Perception: simulated visitors walk a layout (docs/DESIGNER.md D15-D16).
// The visitors are the simulation's own (js/explorer.js: vision cone, own map, place memory),
// moved with simple kinematics and without proximity rules.

import * as X from '../exploration.js';
import { Explorer } from '../explorer.js';
import { Crowd } from './crowd.js';
import { footprintDistance } from './geometry.js';
import { rng } from './program.js';
import { edgeKey } from './sites.js';
import { segmentSegmentDistance } from './shapes.js';

export const SUB = 2;                // simulation cells per layout cell along each axis (0.5 m)
const DT = 0.1;
const LOOK_EVERY = 0.25;
const START_EVERY = 8;               // seconds between visitors entering
const RUN1_LIMIT = 900, RUN2_LIMIT = 600, REVISIT_GAP = 120;
const CROWD_R = 3, CROWD_LIMIT = 4;
const TRAPPED_S = 30;

/** The simulation's Walls for a layout: 0.5 m cells, walls between galleries except at doors. */
export function simWalls(layout) {
  const { site, cells, doors, galleries } = layout;
  const nx = site.nx * SUB, ny = site.ny * SUB;
  const room = new Array(nx * ny).fill(null);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k0 = Math.floor(j / SUB) * site.nx + Math.floor(i / SUB);
    room[j * nx + i] = site.mask[k0] && cells[k0] >= 0 ? galleries[cells[k0]].id : null;
  }
  // D39: around a straightened step wall, each 0.5 m cell belongs to the gallery on its side of the new wall
  for (const z of layout.smooth ?? []) {
    const zone = new Set(z.cells), [[x0, y0], [x1, y1]] = z.line;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (!zone.has(Math.floor(j / SUB) * site.nx + Math.floor(i / SUB))) continue;
      const cx = (i + 0.5) / SUB, cy = (j + 0.5) / SUB;
      const side = Math.sign((x1 - x0) * (cy - y0) - (y1 - y0) * (cx - x0));
      room[j * nx + i] = galleries[side === z.sideA ? z.a : z.b].id;
    }
  }
  const blockE = new Uint8Array(nx * ny), blockN = new Uint8Array(nx * ny), doorEdges = new Map();
  const doorAt = (axis, at, t) => doors.find((d) => d.axis === axis && Math.abs(d.at - at) < 1e-9 && t > d.from && t < d.to && d.a >= 0);
  const layoutCell = (i, j) => Math.floor(j / SUB) * site.nx + Math.floor(i / SUB);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    for (const vertical of [true, false]) {
      const last = vertical ? i === nx - 1 : j === ny - 1;
      if (last) { (vertical ? blockE : blockN)[k] = 1; continue; }
      const b = vertical ? k + 1 : k + nx;
      const ra = room[k], rb = room[b];
      const ka = layoutCell(i, j), kb = vertical ? layoutCell(i + 1, j) : layoutCell(i, j + 1);
      const cut = ka !== kb && site.cuts.has(edgeKey(ka, kb));
      if (ra === rb && ra !== null && !cut) continue;
      const at = vertical ? (i + 1) / SUB : (j + 1) / SUB, t = vertical ? (j + 0.5) / SUB : (i + 0.5) / SUB;
      const d = ra && rb && !cut ? doorAt(vertical ? 'v' : 'h', at, t) : null;
      if (!d) { (vertical ? blockE : blockN)[k] = 1; continue; }
      if (!doorEdges.has(d.id)) doorEdges.set(d.id, []);
      doorEdges.get(d.id).push([k, b]);
    }
  }
  blockFreeWalls(nx, ny, blockE, blockN, layout.freeWalls ?? []);
  return new X.Walls(0, 0, nx, ny, blockE, blockN, room, doorEdges);
}

/** D36: a free wall (straight, angled or curved) closes every cell-to-cell step it crosses. */
function blockFreeWalls(nx, ny, blockE, blockN, freeWalls) {
  const c = (i, j) => [(i + 0.5) / SUB, (j + 0.5) / SUB];
  for (const w of freeWalls) {
    const lim = (w.t ?? 0.15) / 2 + 0.01;
    for (let s = 1; s < w.pts.length; s++) {
      const a = w.pts[s - 1], b = w.pts[s];
      const i0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) * SUB) - 1), i1 = Math.min(nx - 1, Math.floor(Math.max(a[0], b[0]) * SUB) + 1);
      const j0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) * SUB) - 1), j1 = Math.min(ny - 1, Math.floor(Math.max(a[1], b[1]) * SUB) + 1);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const k = j * nx + i;
        if (i < nx - 1 && !blockE[k] && segmentSegmentDistance(c(i, j), c(i + 1, j), a, b) < lim) blockE[k] = 1;
        if (j < ny - 1 && !blockN[k] && segmentSegmentDistance(c(i, j), c(i, j + 1), a, b) < lim) blockN[k] = 1;
      }
    }
  }
}

/**
 * Cells visitors keep off: everything within KEEP_CLEAR of a free-standing piece's footprint, just
 * outside its 1 m guard ring (PROXIMITY_RULES.md P6), so walking past never sets off the guard.
 */
export const KEEP_CLEAR = 1.2;
export function obstacleMask(walls, placed) {
  const out = new Uint8Array(walls.nx * walls.ny);
  for (const p of placed) {
    if (p.wall) continue;
    const r = Math.max(p.w, p.d) / 2 + KEEP_CLEAR + 0.5;
    for (let j = Math.floor((p.y - r) * SUB); j <= Math.floor((p.y + r) * SUB); j++) {
      for (let i = Math.floor((p.x - r) * SUB); i <= Math.floor((p.x + r) * SUB); i++) {
        if (i < 0 || j < 0 || i >= walls.nx || j >= walls.ny) continue;
        if (footprintDistance([(i + 0.5) / SUB, (j + 0.5) / SUB], p) < KEEP_CLEAR) out[j * walls.nx + i] = 1;
      }
    }
  }
  return out;
}

const cellPoint = (site, k) => [(k % site.nx) + 0.5, Math.floor(k / site.nx) + 0.5];

/** D15: the walls and the visitor factory for a layout (shared by evaluate() and the live walk). */
export function visitorSetup(layout, placement) {
  const walls = simWalls(layout);
  const obstacles = obstacleMask(walls, placement.placed);
  const artworks = new Map(), screens = new Map(), viewRadius = new Map();
  for (const p of placement.placed) {
    if (p.kind === 'screen') screens.set(p.id, { xy: [p.x, p.y], forward: [Math.cos(p.rot), Math.sin(p.rot)] });
    else artworks.set(p.id, [p.x, p.y]);
    // E9: viewing circles stay clear of the 1 m guard ring, also at the corners of large pieces.
    viewRadius.set(p.id, p.wall ? X.VIEW_DISTANCE : Math.max(X.VIEW_DISTANCE, Math.hypot(p.w, p.d) / 2 + KEEP_CLEAR + 0.1));
  }
  // D15: popular pieces draw everyone a little more (taste × 0.4 + 0.3 × priority).
  const popularity = new Map(placement.placed.map((p) => [p.id, 0.4 + 0.3 * p.priority]));
  const keepoutIds = new Set(placement.placed.filter((p) => !p.wall).map((p) => p.id));
  const start = cellPoint(layout.site, layout.site.entrance), exit = cellPoint(layout.site, layout.site.exit);
  const exitRoom = layout.galleries[layout.cells[layout.site.exit]].id;
  const narrativeIdx = new Map(layout.galleries.map((g) => [g.id, g.index]));
  const newVisitor = (id, r, emit) => new Explorer({ id, walls, artworks, screens, rng: r, start, exit, exitRoom, obstacles,
    viewRadius, popularity, keepoutIds, emit });
  return { walls, start, exit, newVisitor, narrativeIdx, obstacles, artworks, screens };
}

/**
 * D15: walk `visitors` simulated visitors through run 1 (explore) and run 2 (interest route), with
 * every agent behaviour of the simulation (js/designer/crowd.js): personal space, staff and artwork
 * calls, screens, place memory. Returns per-piece, per-gallery and per-cell records.
 */
export function evaluate(layout, placement, { visitors = 6, seed = 1, onProgress = null } = {}) {
  const crowd = new Crowd(layout, placement, { seed, visitors, every: START_EVERY, revisitGap: REVISIT_GAP,
    limits: { run1: RUN1_LIMIT, run2: RUN2_LIMIT } });
  const tEnd = START_EVERY * visitors + RUN1_LIMIT + RUN2_LIMIT + REVISIT_GAP;
  let n = 0;
  while (crowd.t < tEnd && !crowd.done) {
    crowd.step(DT);
    if (onProgress && ++n % 2000 === 0) onProgress(crowd.t / tEnd);
  }
  const st = crowd.stats;
  const ran = Math.max(1, st.run1Done);
  const piece = new Map([...st.piece].map(([id, s]) => [id, {
    ...s, viewTime: s.viewTime / visitors, interest: s.interest / visitors, memory: s.memory / ran,
  }]));
  return {
    walls: crowd.walls, piece, gallery: st.gallery.map((g) => ({ entries: g.entries, memory: g.memory / ran })),
    seenHeat: st.seenHeat, walkHeat: st.walkHeat,
    narrativeViolations: layout.program.narrative ? st.inversions / visitors : 0,
    meanRun1: st.run1Time / ran, simulatedSeconds: crowd.t, trapped: st.trapped,
    calls: st.calls / visitors, stopSeconds: st.stopTime / visitors, screenOn: st.screenOn,
  };
}

/** D16: the score of an evaluated layout, with each piece's perception against its priority. */
export function score(layout, placement, ev) {
  const rows = [];
  const maxView = Math.max(1e-9, ...[...ev.piece.values()].map((s) => s.viewTime));
  let num = 0, den = 0, crowded = 0;
  for (const p of placement.placed) {
    const s = ev.piece.get(p.id);
    const perception = (s.viewTime / maxView + s.interest + s.memory) / 3;
    const expected = (p.priority / 5) * 0.8;
    num += p.priority * Math.min(1, perception / expected);
    den += p.priority;
    if (p.priority >= 4 && s.peakCrowd > CROWD_LIMIT) crowded++;
    const fs = s.firstSeen.length ? s.firstSeen.reduce((a, b) => a + b, 0) / s.firstSeen.length : null;
    rows.push({ id: p.id, gallery: p.gallery, priority: p.priority, perception, expected, viewTime: s.viewTime,
      interest: s.interest, memory: s.memory, firstSeen: fs, peakCrowd: s.peakCrowd });
  }
  for (const id of placement.unplaced) {
    const p = layout.program.pieces.find((x) => x.id === id);
    den += p.priority;
    rows.push({ id, gallery: null, priority: p.priority, perception: 0, expected: (p.priority / 5) * 0.8, unplaced: true });
  }
  const base = den ? (100 * num) / den : 0;
  const penalties = {
    narrative: 15 * ev.narrativeViolations,
    unplaced: 10 * placement.unplaced.length,
    crowding: 5 * crowded,
    missingLinks: 15 * layout.missing.length,
    trapped: 10 * ev.trapped,
    // D16: artwork calls a layout provokes, and time visitors spend stopped for personal space
    calls: 3 * (ev.calls ?? 0),
    congestion: Math.min(10, 0.25 * Math.max(0, (ev.stopSeconds ?? 0) - 10)),
  };
  const total = base - Object.values(penalties).reduce((a, b) => a + b, 0);
  return { total, base, penalties, rows };
}
