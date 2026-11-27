// Perception: simulated visitors walk a layout (docs/DESIGNER.md D15-D16).
// The visitors are the simulation's own (js/explorer.js: vision cone, own map, place memory),
// moved with simple kinematics and without proximity rules.

import * as X from '../exploration.js';
import { Explorer } from '../explorer.js';
import { rng } from './program.js';
import { edgeKey } from './sites.js';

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
  return new X.Walls(0, 0, nx, ny, blockE, blockN, room, doorEdges);
}

/** Cells nobody can walk on: the footprints of free-standing pieces (plus 0.2 m). */
function obstacleMask(walls, placed) {
  const out = new Uint8Array(walls.nx * walls.ny);
  for (const p of placed) {
    if (p.wall) continue;
    const r = Math.max(p.w, p.d) / 2 + 0.2;
    for (let j = Math.floor((p.y - r) * SUB); j <= Math.floor((p.y + r) * SUB); j++) {
      for (let i = Math.floor((p.x - r) * SUB); i <= Math.floor((p.x + r) * SUB); i++) {
        if (i >= 0 && j >= 0 && i < walls.nx && j < walls.ny) out[j * walls.nx + i] = 1;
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
    viewRadius.set(p.id, Math.max(X.VIEW_DISTANCE, Math.max(p.w, p.d) / 2 + 1.2));
  }
  // D15: popular pieces draw everyone a little more (taste × 0.4 + 0.3 × priority).
  const popularity = new Map(placement.placed.map((p) => [p.id, 0.4 + 0.3 * p.priority]));
  const keepoutIds = new Set(placement.placed.filter((p) => !p.wall).map((p) => p.id));
  const start = cellPoint(layout.site, layout.site.entrance), exit = cellPoint(layout.site, layout.site.exit);
  const exitRoom = layout.galleries[layout.cells[layout.site.exit]].id;
  const narrativeIdx = new Map(layout.galleries.map((g) => [g.id, g.index]));
  const newVisitor = (id, r, emit) => new Explorer({ id, walls, artworks, screens, rng: r, start, exit, exitRoom, obstacles,
    viewRadius, popularity, keepoutIds, emit });
  return { walls, start, exit, newVisitor, narrativeIdx };
}

/**
 * D15: walk `visitors` simulated visitors through run 1 (explore) and run 2 (interest route).
 * Returns per-piece, per-gallery and per-cell records.
 */
export function evaluate(layout, placement, { visitors = 6, seed = 1, onProgress = null } = {}) {
  const r = rng(seed);
  const { walls, start, newVisitor, narrativeIdx } = visitorSetup(layout, placement);

  const piece = new Map(placement.placed.map((p) => [p.id, { firstSeen: [], viewTime: 0, interest: 0, memory: 0, peakCrowd: 0 }]));
  const seenHeat = new Float32Array(walls.nx * walls.ny), walkHeat = new Float32Array(walls.nx * walls.ny);
  const gallery = layout.galleries.map(() => ({ entries: 0, memory: 0 }));
  let inversions = 0, run1Time = 0, finished = 0, trapped = 0;

  const agents = Array.from({ length: visitors }, (_, n) => {
    const ex = newVisitor(`v${n}`, r);
    return { ex, n, pos: [...start], heading: 0, wps: [], pause: 0, clock: 0, t0: n * START_EVERY, done: false,
      speed: 0.8 + 0.4 * r(), firstEntry: new Map(), lastRoom: null, run1End: null, run2Start: null, seen: new Set(),
      anchor: [...start], anchorT: n * START_EVERY };
  });
  const insideDir = (() => { // the first heading points into the building
    const i = Math.floor(start[0]), j = Math.floor(start[1]), { site } = layout;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ii = i + dx, jj = j + dy;
      if (ii >= 0 && jj >= 0 && ii < site.nx && jj < site.ny && site.mask[jj * site.nx + ii]) return Math.atan2(dy, dx);
    }
    return 0;
  })();

  let t = 0;
  const tEnd = START_EVERY * visitors + RUN1_LIMIT + RUN2_LIMIT + REVISIT_GAP;
  let crowdClock = 0;
  while (t < tEnd && finished < visitors) {
    t += DT;
    for (const a of agents) {
      if (a.done || t < a.t0) continue;
      const { ex } = a;
      if (!a.started) {
        a.started = true; a.heading = insideDir;
        ex.runStart = t; ex.look(a.pos, a.heading, 0, t);
        const res = ex.next(a.pos, a.heading, t); a.wps = res.waypoints.slice(); a.pause = res.dwell;
      }
      // move
      if (a.pause > 0) a.pause -= DT;
      else if (a.wps.length) {
        let rem = a.speed * DT;
        while (rem > 0 && a.wps.length) {
          const dx = a.wps[0][0] - a.pos[0], dy = a.wps[0][1] - a.pos[1], d = Math.hypot(dx, dy);
          if (d > 1e-9) a.heading = Math.atan2(dy, dx);
          if (d <= rem) { a.pos = a.wps.shift(); rem -= d; } else { a.pos = [a.pos[0] + (dx / d) * rem, a.pos[1] + (dy / d) * rem]; rem = 0; }
        }
      } else {
        const res = ex.next(a.pos, a.heading, t); a.wps = res.waypoints.slice(); a.pause = res.dwell;
      }
      // D16: a visitor that has not moved 0.5 m in 30 s (pauses aside) is trapped by the layout.
      if (a.pause <= 0 && Math.hypot(a.pos[0] - a.anchor[0], a.pos[1] - a.anchor[1]) > 0.5) { a.anchor = [...a.pos]; a.anchorT = t; }
      else if (a.pause > 0) a.anchorT = t;
      if (t - a.anchorT > TRAPPED_S) {
        trapped++;
        if (a.run1End === null) { a.run1End = t; run1Time += t - a.t0; }
        a.done = true; finished++; continue;
      }
      // run boundaries: leaving through the exit ends a run; run 2 starts back at the entrance later
      if (ex.phase === 'reset' && ex.run === 1 && a.run1End === null) {
        a.run1End = t; run1Time += t - a.t0;
        for (const [id, s] of piece) s.memory += ex.landmarkStrength(id, t) / visitors;
        for (const g of layout.galleries) gallery[g.index].memory += ex.roomStrength(g.id, t) / visitors;
        a.pos = [...start]; a.wps = []; a.pause = REVISIT_GAP;   // a later visit
      } else if (ex.phase === 'reset' && ex.run >= 2) { a.done = true; finished++; continue; }
      if (ex.run === 1 && t - a.t0 > RUN1_LIMIT && a.run1End === null) { ex.finishExploring(); }
      if (ex.run === 2 && a.run2Start === null) {
        a.run2Start = t;
        for (const s of ex.stops) if (piece.has(s.id)) piece.get(s.id).interest += 1 / visitors;
      }
      if (a.run2Start !== null && t - a.run2Start > RUN2_LIMIT) { a.done = true; finished++; continue; }
      // look
      a.clock += DT;
      if (a.clock >= LOOK_EVERY) {
        a.clock -= LOOK_EVERY;
        const gaze = a.pause > 0 || !a.wps.length ? a.heading + Math.sin(t * 2.5) : a.heading;
        const o = ex.look(a.pos, gaze, LOOK_EVERY, t);
        for (const k of o.visible) seenHeat[k] += LOOK_EVERY;
        walkHeat[walls.cellOf(a.pos)] += LOOK_EVERY;
        for (const id of o.inView) {
          const s = piece.get(id);
          if (!s) continue;
          s.viewTime += LOOK_EVERY / visitors;
          if (ex.run === 1 && !a.seen.has(id)) { a.seen.add(id); s.firstSeen.push(t - a.t0); }
        }
        const room = walls.room[walls.cellOf(a.pos)];
        if (room && room !== a.lastRoom) {
          a.lastRoom = room;
          const gi = narrativeIdx.get(room);
          gallery[gi].entries++;
          if (ex.run === 1 && !a.firstEntry.has(gi)) a.firstEntry.set(gi, t);
        }
        if (o.replan) { const res = ex.next(a.pos, a.heading, t); a.wps = res.waypoints.slice(); a.pause = res.dwell; }
      }
    }
    // crowding near the pieces that matter most
    crowdClock += DT;
    if (crowdClock >= 1) {
      crowdClock = 0;
      for (const p of placement.placed) {
        if (p.priority < 4) continue;
        const n = agents.filter((a) => a.started && !a.done && Math.hypot(a.pos[0] - p.x, a.pos[1] - p.y) <= CROWD_R).length;
        const s = piece.get(p.id);
        s.peakCrowd = Math.max(s.peakCrowd, n);
      }
    }
    if (onProgress && Math.round(t / DT) % 2000 === 0) onProgress(t / tEnd);
  }
  for (const a of agents) {
    // D16: narrative order of first entries in run 1 (pairs entered out of order)
    const order = [...a.firstEntry].sort((x, y) => x[1] - y[1]).map(([gi]) => gi);
    for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) if (order[i] > order[j]) inversions++;
  }
  return {
    walls, piece, gallery, seenHeat, walkHeat,
    narrativeViolations: layout.program.narrative ? inversions / visitors : 0,
    meanRun1: run1Time / visitors, simulatedSeconds: t, trapped,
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
  };
  const total = base - Object.values(penalties).reduce((a, b) => a + b, 0);
  return { total, base, penalties, rows };
}
