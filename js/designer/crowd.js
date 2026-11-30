// Every agent behaviour of the simulation, in a designed layout (docs/DESIGNER.md D22-D29).
//
//   visitors: vision cone, own map, exploring, interest routes, place memory (EXPLORATION.md,
//             PLACE_MEMORY.md) through js/explorer.js;
//   everyone: personal space (PROXIMITY_RULES.md P2-P5), with re-planning around a blocker;
//   staff:    know the building, stand at posts, answer artwork calls (P6-P9, js/proximity.js);
//   screens:  the power-on rule (a visitor within 2.5 m, fewer than 20 in the gallery; 3 s standby);
//   logs:     movement prepositions (MOVEMENT_PREPOSITIONS.md), rooms entered, rules, calls, runs.
//
// Used headless by evaluate() and live by the designer page. No three.js here; plan metres.

import * as X from '../exploration.js';
import { MovementTracker, PREP_STYLE, SAMPLE_HZ, describe } from '../movement.js';
import {
  ARTWORK_DISTANCE_M, ArtworkGuard, PERSONAL_SPACE_M, REPLAN_AFTER_S, STAFF_STANDOFF_M, STEP_BACK_TO_M, yields,
} from '../proximity.js';
import { rng } from './program.js';
import { visitorSetup } from './evaluate.js';
import { footprintDistance, galleryLabelPoint } from './geometry.js';

export { footprintDistance };

export const SCREEN_RADIUS = 2.5;          // the simulation's rule radius
export const SCREEN_MAX_OCCUPANCY = 20;    // exclusive
export const STANDBY_S = 3;
const LOOK_EVERY = 0.25;
const GUARD_EVERY = 0.25;
const TRAPPED_S = 30;
const hyp = (x, y) => Math.sqrt(x * x + y * y);

export class Crowd {
  /**
   * @param visitors  how many visitors enter (8 s apart by default)
   * @param staff     staff count (default: one per three galleries, 1-4)
   * @param revisitGap seconds a visitor is away between run 1 and run 2
   * @param limits    { run1, run2 } seconds before a run is cut short (headless evaluation)
   * @param visits    visits per visitor before leaving for good (D38; Infinity: always comes back)
   * @param flow      a new visitor arrives for each one that leaves for good (D38, live view)
   */
  constructor(layout, placement, { seed = 1, visitors = 6, staff = null, every = 8, revisitGap = 120, limits = null, visits = 2, flow = false } = {}) {
    this.layout = layout;
    this.placement = placement;
    this.setup = visitorSetup(layout, placement);
    this.walls = this.setup.walls;
    this.r = rng(seed);
    this.t = 0;
    this.every = every;
    this.revisitGap = revisitGap;
    this.limits = limits;
    this.visits = visits;
    this.flow = flow;
    this.nextSpawn = 0;
    this.toSpawn = visitors;
    this.spawned = 0;
    this.agents = [];
    this.byId = new Map();
    this.log = [];                         // [{ t, type, text, who }]
    this.activity = new Map();             // id → [{ t, type, text }]
    this.guard = new ArtworkGuard();
    this.tracker = new MovementTracker();
    this.sampleClock = 0; this.guardClock = 0;
    this.galleryName = new Map(layout.galleries.map((g) => [g.id, `${g.id} ${g.name}`]));
    this.pieceName = new Map(layout.program.pieces.map((p) => [p.id, p.name]));
    // Staff know the building: their map is the whole floor (E1).
    this.fullMap = X.newMap(this.walls);
    this.fullMap.seen.fill(1);
    this.staffBlocked = this.setup.obstacles;
    this.guarded = placement.placed.filter((p) => !p.wall);   // free-standing pieces have a guard ring (P6)
    this.fixed = placement.placed.map((p) => ({ id: p.id, kind: p.kind === 'screen' ? 'screen' : 'artwork', x: p.x, y: p.y }));
    this.screens = placement.placed.filter((p) => p.kind === 'screen').map((p) => ({
      id: p.id, piece: p, gallery: layout.galleries[p.gallery].id, on: false, unmatched: 0, nearby: [],
    }));
    // Records for the evaluation (D15).
    this.stats = {
      piece: new Map(placement.placed.map((p) => [p.id, { firstSeen: [], viewTime: 0, interest: 0, memory: 0, peakCrowd: 0 }])),
      gallery: layout.galleries.map(() => ({ entries: 0, memory: 0 })),
      seenHeat: new Float32Array(this.walls.nx * this.walls.ny), walkHeat: new Float32Array(this.walls.nx * this.walls.ny),
      trapped: 0, run1Time: 0, run1Done: 0, finished: 0, inversions: 0, stops: 0, stopTime: 0, calls: 0, screenOn: 0,
      forgotten: 0, mixedUp: 0, returns: 0,
    };
    const nStaff = staff ?? Math.min(4, Math.max(1, Math.round(layout.galleries.length / 3)));
    for (let i = 0; i < nStaff; i++) this.addStaff();
  }

  /** Log text with piece IDs replaced by their names, and gallery IDs by "G2 Origins". */
  named(text) {
    if (!this.idPattern) {
      this.nameOf = new Map([...this.pieceName, ...this.galleryName]);
      const ids = [...this.nameOf.keys()].sort((a, b) => b.length - a.length).map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      this.idPattern = ids.length ? new RegExp(`(?<![\\w'])(${ids.join('|')})(?![\\w'])`, 'g') : null;
    }
    return this.idPattern ? text.replace(this.idPattern, (m) => this.nameOf.get(m) ?? m) : text;
  }

  // --- logs ----------------------------------------------------------------------------------
  emit(type, text, who = []) {
    const e = { t: this.t, type, text, who };
    this.log.push(e);
    if (this.log.length > 600) this.log.splice(0, 100);
    for (const id of new Set(who)) {
      if (!id) continue;
      if (!this.activity.has(id)) this.activity.set(id, []);
      const list = this.activity.get(id);
      list.push(e);
      if (list.length > 150) list.splice(0, list.length - 150);
    }
  }

  // --- agents --------------------------------------------------------------------------------
  base(id, role, pos) {
    const a = {
      id, role, pos: [...pos], vel: [0, 0], intent: [0, 0], heading: 0, gaze: 0, wps: [], pause: 0, clock: 0,
      speed: 0.8 + 0.4 * this.r(), mode: null, post: null, stopFor: null, blocked: 0, stopTime: 0, stopLogged: false,
      lastStopLog: -Infinity, room: null, gone: false, started: true, anchor: [...pos], anchorT: this.t,
    };
    this.agents.push(a);
    this.byId.set(id, a);
    return a;
  }

  /** A visitor at the entrance (D22). */
  addVisitor() {
    let n = this.agents.filter((a) => a.role === 'visitor').length + 1;
    while (this.byId.has(`V${n}`)) n++;
    const id = `V${n}`;
    const a = this.base(id, 'visitor', this.setup.start);
    a.ex = this.setup.newVisitor(id, this.r, (kind, text) => {
      // D38: forgetting and mixing up, counted and flashed on the visitor
      const forgot = /^has forgotten (.*)$/.exec(text), mixed = /^mixes up (.*)$/.exec(text);
      if (forgot) { const n = forgot[1].split(', ').length; this.stats.forgotten += n; a.forgot = (a.forgot ?? 0) + n; a.flash = { t: this.t, kind: 'forgot', text: this.named(forgot[1]) }; }
      if (mixed && !(a.flash?.kind === 'forgot' && a.flash.t === this.t)) a.flash = { t: this.t, kind: 'mixed', text: this.named(mixed[1]) };
      if (mixed) this.stats.mixedUp += 1;
      this.emit(kind === 'run' ? 'run' : 'explore', this.named(`${id} ${text}`), [id]);
    });
    a.t0 = this.t; a.run1End = null; a.run2Start = null; a.firstEntry = new Map(); a.seen = new Set();
    a.heading = this.insideHeading();
    a.ex.runStart = this.t;
    a.ex.look(a.pos, a.heading, 0, this.t);
    this.replan(a);
    this.spawned++;
    this.emit('action', `${id} arrives at the entrance`, [id]);
    return a;
  }

  /**
   * A staff member at a post in every third gallery, from the second (D24). The post keeps out of
   * the way: about 0.8 m from a wall, far from the doors and the line between them, clear of pieces.
   */
  addStaff() {
    const n = this.agents.filter((a) => a.role === 'staff').length;
    const gals = this.layout.galleries;
    const gi = Math.min(gals.length - 1, 1 + 3 * n) % gals.length;
    const post = this.postIn(gi);
    const id = `S${n + 1}`;
    const a = this.base(id, 'staff', post);
    a.post = [...post];
    this.emit('action', `${id} (staff) takes a post in ${this.galleryName.get(gals[gi].id)}`, [id]);
    return a;
  }

  postIn(gi) {
    const { site, cells, doors } = this.layout;
    const ds = doors.filter((d) => d.a === gi || d.b === gi).map((d) => d.centre);
    const segDist = (p, a, b) => {
      const vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy || 1;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L2));
      return hyp(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy);
    };
    let best = null;
    for (let k = 0; k < cells.length; k++) {
      if (cells[k] !== gi) continue;
      const i = k % site.nx, j = Math.floor(k / site.nx);
      for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const p = [i + dx, j + dy], c = this.walls.cellOf(p);
        if (this.staffBlocked[c]) continue;
        if (this.placement.placed.some((q) => footprintDistance(p, q) < 1.5)) continue;
        // near a wall: some cell 1 m away in a straight line is behind a wall
        const nearWall = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([ux, uy]) => !X.clearLine(this.walls, this.fullMap, p, [p[0] + ux * 0.9, p[1] + uy * 0.9]));
        if (!nearWall) continue;
        let clear = Infinity;
        for (const d of ds) clear = Math.min(clear, hyp(p[0] - d[0], p[1] - d[1]));
        for (let x = 0; x < ds.length; x++) for (let y = x + 1; y < ds.length; y++) clear = Math.min(clear, segDist(p, ds[x], ds[y]) * 1.5);
        if (!best || clear > best[1]) best = [p, clear];
      }
    }
    return best ? best[0] : galleryLabelPoint(this.layout, gi);
  }

  insideHeading() {
    const [sx, sy] = this.setup.start;
    let best = 0, bestD = -1;
    for (const a of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const p = [sx + Math.cos(a), sy + Math.sin(a)];
      const k = this.walls.cellOf(p);
      if (this.walls.room[k] && X.clearLine(this.walls, this.fullMap, [sx, sy], p)) { const d = 1; if (d > bestD) { best = a; bestD = d; } }
    }
    return best;
  }

  /** A visitor asks its own mind for the next leg (E4-E10, PM6). */
  replan(a, avoid = null) {
    const res = a.ex.next(a.pos, a.heading, this.t, avoid && avoid.pos);
    a.wps = res.waypoints.slice();
    a.pause = res.dwell;
    a.face = res.face;
    return res;
  }

  /** Staff walk on the whole floor (they know the building). */
  route(from, to) {
    const goal = this.walls.cellOf(to);
    const p = X.pathCells(this.walls, this.fullMap, from, goal, this.staffBlocked);
    if (!p) return [[to[0], to[1]]];
    const legs = X.smooth(this.walls, this.fullMap, from, p[0], this.staffBlocked);
    legs.push([to[0], to[1]]);
    return legs;
  }

  active(a) { return !a.gone && a.started && !a.away; }

  /** P5: staff on a call and visitors stepping back follow the guard, not personal space. */
  exempt(a) { return a.mode === 'duty' || a.mode === 'step' || !this.active(a); }

  // --- the guard (P6-P9) on this building ----------------------------------------------------
  guardAdapter() {
    const get = (id) => this.byId.get(id);
    const pieceOf = new Map(this.guarded.map((p) => [p.id, p]));
    return {
      has: (id) => !!get(id) && this.active(get(id)),
      breaches: () => {
        const out = [];
        for (const a of this.agents) {
          if (a.role !== 'visitor' || !this.active(a)) continue;
          let best = null;
          for (const p of this.guarded) {
            const d = footprintDistance(a.pos, p);
            if (!best || d < best[0] || (d === best[0] && p.id < best[1])) best = [d, p.id];
          }
          if (best && best[0] < ARTWORK_DISTANCE_M - 1e-9) out.push({ visitor: a.id, artwork: best[1], distance: best[0] });
        }
        return out;
      },
      distToArtwork: (vid, art) => footprintDistance(get(vid).pos, pieceOf.get(art)),
      agentDistance: (x, y) => hyp(get(x).pos[0] - get(y).pos[0], get(x).pos[1] - get(y).pos[1]),
      nearestStaff: (vid, exclude) => {
        const { dist } = X.distances(this.walls, this.fullMap, this.walls.cellOf(get(vid).pos), this.staffBlocked);
        let best = null;
        for (const s of this.agents) {
          if (s.role !== 'staff' || !this.active(s) || exclude.has(s.id)) continue;
          const d = dist[this.walls.cellOf(s.pos)];
          if (d < Infinity && (!best || d < best[0] || (d === best[0] && s.id < best[1]))) best = [d, s.id];
        }
        return best && best[1];
      },
      approachPoint: (sid, vid) => {
        const s = get(sid), v = get(vid);
        const legs = this.route(s.pos, v.pos);
        const prev = legs.length >= 2 ? legs[legs.length - 2] : s.pos;
        const dx = prev[0] - v.pos[0], dy = prev[1] - v.pos[1], d = hyp(dx, dy);
        if (d < 1e-9) return [...v.pos];
        const k = Math.min(STAFF_STANDOFF_M, d) / d;
        return [v.pos[0] + dx * k, v.pos[1] + dy * k];
      },
      stepBackPoint: (art, vid) => {
        const p = pieceOf.get(art), v = get(vid);
        let dx = v.pos[0] - p.x, dy = v.pos[1] - p.y, d = hyp(dx, dy);
        if (d < 1e-9) { dx = 1; dy = 0; d = 1; }
        dx /= d; dy /= d;
        // walk out along the line from the piece through the visitor until 1.6 m clear of the footprint
        for (let t = 0.5; t < 12; t += 0.1) {
          const q = [p.x + dx * t, p.y + dy * t];
          if (footprintDistance(q, p) >= STEP_BACK_TO_M) {
            return X.clearLine(this.walls, this.fullMap, v.pos, q) ? q : [...v.pos];
          }
        }
        return [...v.pos];
      },
    };
  }

  runGuard() {
    const before = new Set(this.guard.calls.keys());
    const orders = this.guard.step(this.guardAdapter());
    for (const vid of this.guard.calls.keys()) if (!before.has(vid)) this.stats.calls++;
    for (const e of orders.events) this.emit('prox', this.named(e.text), e.agents);
    for (const [sid, goal] of orders.goTo) {
      const s = this.byId.get(sid);
      if (!s) continue;
      const g = goal;
      const last = s.goal;
      if (!last || hyp(last[0] - g[0], last[1] - g[1]) > 0.5 || s.mode !== 'duty') {
        s.mode = 'duty'; s.goal = [...g]; s.wps = this.route(s.pos, g); s.pause = 0;
      }
    }
    for (const sid of orders.release) {
      const s = this.byId.get(sid);
      if (!s) continue;
      s.mode = 'return'; s.goal = [...s.post]; s.wps = this.route(s.pos, s.post); s.pause = 0;
    }
    for (const [vid, goal] of orders.stepBack) {
      const v = this.byId.get(vid);
      if (v && v.mode !== 'step') { v.mode = 'step'; v.stepDone = false; v.wps = [[goal[0], goal[1]]]; v.pause = 0; }
    }
    for (const v of this.agents) if (v.mode === 'step' && !orders.stepBack.has(v.id)) v.stepDone = true;
  }

  // --- screens -------------------------------------------------------------------------------
  runScreens(dt) {
    const counts = new Map();
    for (const a of this.agents) if (a.role === 'visitor' && this.active(a) && a.room) counts.set(a.room, (counts.get(a.room) ?? 0) + 1);
    for (const s of this.screens) {
      s.nearby = this.agents.filter((a) => a.role === 'visitor' && this.active(a) && a.room === s.gallery
        && hyp(a.pos[0] - s.piece.x, a.pos[1] - s.piece.y) <= SCREEN_RADIUS);
      const match = s.nearby.length > 0 && (counts.get(s.gallery) ?? 0) < SCREEN_MAX_OCCUPANCY;
      if (match) {
        s.unmatched = 0;
        if (!s.on) {
          s.on = true; this.stats.screenOn++;
          this.emit('rule', `${this.pieceName.get(s.id)} turns ON (${s.nearby[0].id} within ${SCREEN_RADIUS} m)`, [s.id, s.nearby[0].id]);
        }
      } else if (s.on) {
        s.unmatched += dt;
        if (s.unmatched >= STANDBY_S) { s.on = false; this.emit('off', `${this.pieceName.get(s.id)} turns OFF (no visitor in range)`, [s.id]); }
      }
    }
  }

  // --- one step ------------------------------------------------------------------------------
  step(dt) {
    this.t += dt;
    if (this.spawned < this.toSpawn && this.t >= Math.max(this.spawned * this.every, this.nextSpawn)) this.addVisitor();
    for (const a of this.agents) {
      if (a.away && this.t >= a.awayUntil) { a.away = false; a.anchor = [...a.pos]; a.anchorT = this.t; this.replan(a); }
    }
    for (const a of this.agents) if (this.active(a)) this.moveIntent(a, dt);
    for (const a of this.agents) if (this.active(a)) this.personalSpace(a, dt);
    for (const a of this.agents) if (this.active(a)) this.move(a, dt);
    for (const a of this.agents) if (this.active(a)) this.afterMove(a, dt);
    // visitors who left for good a minute ago are dropped from the floor (they stay in byId for their logs)
    if (this.flow && Math.floor(this.t / 10) !== Math.floor((this.t - dt) / 10)) this.agents = this.agents.filter((a) => !(a.gone && this.t - a.goneT > 60));
    this.guardClock += dt;
    if (this.guardClock >= GUARD_EVERY) { this.guardClock = 0; this.runGuard(); this.runScreens(GUARD_EVERY); }
    this.sampleClock += dt;
    if (this.sampleClock >= 1 / SAMPLE_HZ) {
      this.sampleClock %= 1 / SAMPLE_HZ;
      const pts = this.agents.filter((a) => this.active(a)).map((a) => ({ id: a.id, x: a.pos[0], y: a.pos[1] }));
      for (const ev of this.tracker.sample(this.t, pts, this.fixed)) {
        const who = [ev.agent];
        if (this.byId.has(ev.entity)) who.push(ev.entity);
        this.emit('move', `${PREP_STYLE[ev.preposition].glyph} ${describe(ev.agent, { ...ev, entity: this.pieceName.get(ev.entity) ?? ev.entity })}`, who);
      }
      this.crowding();
    }
  }

  /** Where the agent wants to go this step, before personal space. */
  moveIntent(a, dt) {
    a.intent = [0, 0];
    if (a.pause > 0) { a.pause -= dt; return; }
    if (!a.wps.length) {
      if (a.role === 'visitor' && !a.mode) this.replan(a);
      else if (a.role === 'visitor' && a.mode === 'step' && a.stepDone) { a.mode = null; a.pause = 1; this.replan(a); }
      else if (a.role === 'staff' && a.mode === 'return') a.mode = null;
      else if (a.role === 'staff' && a.mode === 'aside' && this.t >= a.backAt) { a.mode = 'return'; a.wps = this.route(a.pos, a.post); }
      return;
    }
    const [tx, ty] = a.wps[0];
    const dx = tx - a.pos[0], dy = ty - a.pos[1], d = hyp(dx, dy);
    const speed = a.mode === 'step' ? 0.7 : a.mode === 'duty' ? Math.max(a.speed, 1.2) : a.speed;
    if (d < 1e-6) { a.wps.shift(); return; }
    const v = Math.min(speed, d / dt);
    a.intent = [(dx / d) * v, (dy / d) * v];
  }

  /** P2-P4: stop if closer than 1 m and closing in faster; re-plan around the agent after 2 s. */
  personalSpace(a, dt) {
    const was = a.stopFor;
    a.stopFor = null;
    if (!this.exempt(a) && (a.intent[0] || a.intent[1])) {
      for (const o of this.agents) {
        if (o === a || this.exempt(o)) continue;
        if (Math.abs(o.pos[0] - a.pos[0]) >= PERSONAL_SPACE_M || Math.abs(o.pos[1] - a.pos[1]) >= PERSONAL_SPACE_M) continue;
        if (yields(a.id, a.pos, a.intent, o.id, o.pos, o.intent)) { a.stopFor = o; break; }
      }
    }
    if (a.stopFor) {
      a.intent = [0, 0];
      a.blocked += dt;
      if (!was) { a.stopTime = 0; a.stopLogged = false; this.stats.stops++; }
      a.stopTime += dt;
      this.stats.stopTime += dt;
      if (!a.stopLogged && a.stopTime >= 0.5 && this.t - a.lastStopLog >= 5) {
        a.stopLogged = true; a.lastStopLog = this.t;
        const d = hyp(a.pos[0] - a.stopFor.pos[0], a.pos[1] - a.stopFor.pos[1]);
        this.emit('prox', `${a.id} stops: ${d.toFixed(2)} m from ${a.stopFor.id} (personal space)`, [a.id, a.stopFor.id]);
      }
      // Idle staff give way: step aside from a visitor stopped for them, back to the post later.
      const o = a.stopFor;
      if (o.role === 'staff' && !o.mode && a.blocked > 1) this.stepAside(o, a);
      if (a.blocked >= REPLAN_AFTER_S && !a.mode) {
        a.blocked = 0;
        if (a.role === 'visitor') {
          const res = this.replan(a, a.stopFor);
          if (!res.arrived) a.pause = 0;
          const leg = a.wps[0] ? [a.wps[0][0] - a.pos[0], a.wps[0][1] - a.pos[1]] : [0, 0];
          if (yields(a.id, a.pos, leg, a.stopFor.id, a.stopFor.pos, a.stopFor.intent)) {
            const p = a.ex.escapeFrom(a.pos, a.stopFor.pos, leg);
            if (p) a.wps.unshift(p);
          }
        }
      }
    } else {
      a.blocked = 0;
      if (was && a.stopLogged) { this.emit('prox', `${a.id} walks on`, [a.id]); a.stopLogged = false; }
    }
  }

  stepAside(s, from) {
    const dx = s.pos[0] - from.pos[0], dy = s.pos[1] - from.pos[1], d = hyp(dx, dy) || 1;
    const dirs = [[-dy / d, dx / d], [dy / d, -dx / d], [dx / d, dy / d]];   // sideways first, then onwards
    for (const [ux, uy] of dirs) {
      const q = [s.pos[0] + ux * 1.2, s.pos[1] + uy * 1.2];
      if (this.walls.room[this.walls.cellOf(q)] && !this.staffBlocked[this.walls.cellOf(q)] && X.clearLine(this.walls, this.fullMap, s.pos, q)) {
        s.mode = 'aside'; s.wps = [q]; s.pause = 0; s.backAt = this.t + 8;
        this.emit('prox', `${s.id} steps aside for ${from.id}`, [s.id, from.id]);
        return;
      }
    }
  }

  move(a, dt) {
    let vx = a.intent[0], vy = a.intent[1];
    // keep crowds from overlapping (as in the simulation), never through a wall
    for (const o of this.agents) {
      if (o === a || !this.active(o)) continue;
      const dx = a.pos[0] - o.pos[0], dy = a.pos[1] - o.pos[1], d2 = dx * dx + dy * dy;
      if (d2 < 0.36 && d2 > 1e-6) { const d = Math.sqrt(d2), push = ((0.6 - d) / 0.6) * 0.6; vx += (dx / d) * push; vy += (dy / d) * push; }
    }
    a.vel = [vx, vy];
    if (!vx && !vy) return;
    // Walls are solid: try the move, then slide along the wall (x only, y only).
    const ok = (q) => X.clearLine(this.walls, this.fullMap, a.pos, q) && this.walls.room[this.walls.cellOf(q)];
    const tries = [[a.pos[0] + vx * dt, a.pos[1] + vy * dt], [a.pos[0] + vx * dt, a.pos[1]], [a.pos[0], a.pos[1] + vy * dt]];
    const next = tries.find(ok);
    if (next) { a.vel = [(next[0] - a.pos[0]) / dt, (next[1] - a.pos[1]) / dt]; a.pos = next; a.wallStuck = 0; }
    else {
      a.vel = [0, 0];
      // Pushed off its path onto a wall: plan again from where it really is.
      a.wallStuck = (a.wallStuck ?? 0) + dt;
      if (a.wallStuck > 0.5) {
        a.wallStuck = 0;
        if (a.role === 'visitor' && !a.mode) this.replan(a);
        else if (a.wps.length) a.wps = this.route(a.pos, a.wps[a.wps.length - 1]);
      }
    }
    if (a.wps.length && hyp(a.wps[0][0] - a.pos[0], a.wps[0][1] - a.pos[1]) < 0.05) a.wps.shift();
    const sp = hyp(a.vel[0], a.vel[1]);
    if (sp > 0.15) a.heading = Math.atan2(a.vel[1], a.vel[0]);
    // Watchdog: wanting to walk but getting nowhere for 2 s (jostled, cornered): plan around the nearest agent.
    const want = hyp(a.intent[0], a.intent[1]);
    if (want > 0.1 && sp < 0.2 * want) a.noProgress = (a.noProgress ?? 0) + dt; else a.noProgress = 0;
    if (a.noProgress > REPLAN_AFTER_S && a.role === 'visitor' && !a.mode) {
      a.noProgress = 0;
      let near = null;
      for (const o of this.agents) if (o !== a && this.active(o)) { const d = hyp(o.pos[0] - a.pos[0], o.pos[1] - a.pos[1]); if (!near || d < near[1]) near = [o, d]; }
      this.replan(a, near && near[1] < 2 ? near[0] : null);
      a.pause = 0;
      if (near && near[1] < 2) {
        const leg = a.wps[0] ? [a.wps[0][0] - a.pos[0], a.wps[0][1] - a.pos[1]] : [1, 0];
        const q = a.ex.escapeFrom(a.pos, near[0].pos, leg);
        if (q) a.wps.unshift(q);
      }
    }
  }

  afterMove(a, dt) {
    // gaze: the way it walks; standing, it looks around (E2), or at what it came to see
    const sp = hyp(a.vel[0], a.vel[1]);
    if (sp > 0.15) a.gaze = a.heading;
    else if (a.face) a.gaze = Math.atan2(a.face[1] - a.pos[1], a.face[0] - a.pos[0]) + 0.35 * Math.sin(this.t * 2.5);
    else a.gaze = a.heading + (Math.PI / 3) * Math.sin((this.t * 2 * Math.PI) / 2.5);
    // rooms entered (location events)
    const room = this.walls.room[this.walls.cellOf(a.pos)];
    if (room && room !== a.room) {
      const from = a.room;
      a.room = room;
      this.emit('enter', `${a.id} entered ${this.galleryName.get(room)}${from ? '' : ''}`, [a.id]);
      if (a.role === 'visitor') {
        const gi = this.setup.narrativeIdx.get(room);
        this.stats.gallery[gi].entries++;
        if (a.ex.run === 1 && !a.firstEntry.has(gi)) a.firstEntry.set(gi, this.t);
      }
    }
    this.stats.walkHeat[this.walls.cellOf(a.pos)] += dt;
    if (a.role !== 'visitor') return;
    this.visitorRuns(a, dt);
  }

  /** Looking, run boundaries, trapped visitors (D15). */
  visitorRuns(a, dt) {
    const { ex } = a;
    if (a.pause <= 0 && hyp(a.pos[0] - a.anchor[0], a.pos[1] - a.anchor[1]) > 0.5) { a.anchor = [...a.pos]; a.anchorT = this.t; }
    else if (a.pause > 0 || a.stopFor || a.mode) a.anchorT = this.t;
    if (this.t - a.anchorT > TRAPPED_S) {
      this.stats.trapped++;
      this.emit('warn', `${a.id} is trapped by the layout and leaves`, [a.id]);
      if (a.run1End === null) { a.run1End = this.t; this.stats.run1Time += this.t - a.t0; this.stats.run1Done++; }
      return this.leave(a);
    }
    if (ex.phase === 'reset' && a.handledRun !== ex.run) {
      a.handledRun = ex.run;
      if (ex.run === 1 && a.run1End === null) {
        a.run1End = this.t; this.stats.run1Time += this.t - a.t0; this.stats.run1Done++;
        for (const [id, s] of this.stats.piece) s.memory += ex.landmarkStrength(id, this.t);
        for (const g of this.layout.galleries) this.stats.gallery[g.index].memory += ex.roomStrength(g.id, this.t);
        const order = [...a.firstEntry].sort((x, y) => x[1] - y[1]).map(([gi]) => gi);
        for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) if (order[i] > order[j]) this.stats.inversions++;
      }
      if (ex.run >= this.visits) return this.leave(a);
      // away for a while (off the floor, memory fading), then back at the entrance for the next visit
      a.pos = [...this.setup.start]; a.wps = []; a.pause = 0; a.room = null; a.stopFor = null; a.vel = [0, 0];
      a.away = true; a.awayUntil = this.t + this.revisitGap;
      this.stats.returns++;
      this.tracker.tracks.delete(a.id); this.tracker.current.delete(a.id);
      this.emit('run', `${a.id} leaves after visit ${ex.run}; back in ${Math.round(this.revisitGap)} s for visit ${ex.run + 1}`, [a.id]);
      return;
    }
    if (this.limits && ex.run === 1 && this.t - a.t0 > this.limits.run1 && a.run1End === null) ex.finishExploring();
    if (ex.run === 2 && a.run2Start === null) {
      a.run2Start = this.t;
      for (const s of ex.stops) if (this.stats.piece.has(s.id)) this.stats.piece.get(s.id).interest += 1;
    }
    if (this.limits && a.run2Start !== null && this.t - a.run2Start > this.limits.run2) return this.leave(a);
    a.clock += dt;
    if (a.clock < LOOK_EVERY) return;
    a.clock -= LOOK_EVERY;
    const o = ex.look(a.pos, a.gaze, LOOK_EVERY, this.t);
    for (const k of o.visible) this.stats.seenHeat[k] += LOOK_EVERY;
    for (const id of o.inView) {
      const s = this.stats.piece.get(id);
      if (!s) continue;
      s.viewTime += LOOK_EVERY;
      if (ex.run === 1 && !a.seen.has(id)) { a.seen.add(id); s.firstSeen.push(this.t - a.t0); }
    }
    if (o.replan && !a.mode && !a.stopFor) this.replan(a);
  }

  leave(a) {
    a.gone = true;
    a.goneT = this.t;
    this.stats.finished++;
    this.emit('action', `${a.id} leaves the exhibition${a.ex ? ` after ${a.ex.run} visit${a.ex.run === 1 ? '' : 's'}` : ''}`, [a.id]);
    if (this.flow && a.role === 'visitor') { this.toSpawn++; this.nextSpawn = this.t + this.every; }   // D38: someone new comes in
  }

  crowding() {
    for (const p of this.placement.placed) {
      if (p.priority < 4) continue;
      let n = 0;
      for (const a of this.agents) if (a.role === 'visitor' && this.active(a) && hyp(a.pos[0] - p.x, a.pos[1] - p.y) <= 3) n++;
      const s = this.stats.piece.get(p.id);
      s.peakCrowd = Math.max(s.peakCrowd, n);
    }
  }

  get done() { return this.spawned >= this.toSpawn && this.agents.every((a) => a.role !== 'visitor' || a.gone); }

  /** Live state for the page: who is stopped, the open calls, screens on. */
  summary() {
    const vis = this.agents.filter((a) => a.role === 'visitor' && this.active(a));
    return {
      visitors: vis.length, staff: this.agents.filter((a) => a.role === 'staff').length,
      stopped: this.agents.filter((a) => this.active(a) && a.stopFor).length, calls: this.guard.calls.size,
      screensOn: this.screens.filter((s) => s.on).length, screens: this.screens.length,
      exploring: vis.filter((a) => a.ex.phase === 'explore').length, onRoute: vis.filter((a) => a.ex.phase === 'route').length,
      away: this.agents.filter((a) => a.role === 'visitor' && a.away && !a.gone).length,
      forgotten: this.stats.forgotten, mixedUp: this.stats.mixedUp, returns: this.stats.returns,
    };
  }
}

export { STAFF_STANDOFF_M };
