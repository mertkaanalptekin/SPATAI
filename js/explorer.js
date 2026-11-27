// A visitor's mind (docs/EXPLORATION.md E1, E5-E10): what it has seen, which run it is on,
// and where it walks next, planned on its own map with js/exploration.js. No three.js here:
// positions are model (x, y) metres and angles are model radians (anticlockwise from +x).

import * as X from './exploration.js';
import * as M from './memory.js';
import { CHECKOUT, ENTRANCE } from './exhibition.js';

export const LOOK_HZ = 4;                                  // E2
export const LOOK_AROUND = (60 * Math.PI) / 180;           // gaze sweep while standing
export const LOOK_PERIOD = 2.5;
export const PHASE_LABEL = { explore: 'exploring', exit: 'to the Checkout', reset: 'to the Entrance', route: 'route' };
const EXIT_POINT = [2.25, 15.25];       // inside the Checkout
const START_POINT = [2.25, 4.25];       // inside the Entrance
const ARRIVED = 0.8;                    // metres from a leg's goal that count as there
const SCREEN_VIEW = 1.5;                // E9
const MIXED_M = 1.0;                    // PM6, PM9: a belief this far off counts as mixed up
const MAX_SEARCHES = 4;                 // PM6
const RECENT_S = 30;                    // PM4: rooms reinforced this recently are never forgotten
const AVOID_R = 1.4;                    // E10: metres kept from an agent it had to stop for
const ESCAPE_M = 0.75;                  // E10: side-step when even the new path closes in

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const fmtDuration = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`);

export class Explorer {
  /**
   * @param walls      shared Walls for visitors (X.buildWalls(plan))
   * @param artworks   Map id → [x, y]
   * @param screens    Map id → { xy: [x, y], forward: [fx, fy] }
   * @param emit       (kind, text) for the log: kind is 'discover', 'spot' or 'run'
   * Other buildings (docs/DESIGNER.md D15) pass their own `start` and `exit` points and `exitRoom`,
   * `obstacles` (cells nobody can walk on, e.g. large installations) and `viewRadius` (id → metres).
   */
  constructor({ id, walls, artworks, screens, rng = Math.random, emit = () => {},
    start = START_POINT, exit = EXIT_POINT, exitRoom = CHECKOUT, obstacles = null, viewRadius = new Map(), popularity = null, keepoutIds = null }) {
    Object.assign(this, { id, walls, artworks, screens, rng, emit, start, exit, exitRoom, obstacles, viewRadius });
    // E4 keep-outs apply to every artwork, or only to `keepoutIds` (e.g. free-standing pieces, not paintings on walls).
    this.keepoutArtworks = keepoutIds ? new Map([...artworks].filter(([id2]) => keepoutIds.has(id2))) : artworks;
    this.entities = new Map([...artworks, ...[...screens].map(([k, s]) => [k, s.xy])]);
    // E7: a taste per entity, fixed for this visitor.
    // DESIGNER.md D15: a designer can make popular pieces more appealing to everyone (`popularity`: id → factor).
    this.taste = new Map([...this.entities.keys()].map((e) => [e, (0.5 + rng()) * (popularity?.get(e) ?? 1)]));
    this.forget(0);
  }

  /** E1: an empty map, run 1. */
  forget(t) {
    this.map = X.newMap(this.walls);
    this.trail = [];
    this.phase = 'explore';
    this.run = 1;
    this.runStart = t;
    this.stops = [];        // [{ id, kind, done }] in visiting order
    this.stopIndex = 0;
    this.visits = new Map();
    this.leg = null;        // { kind, goal, stop? }
    this.blockedCache = null;
    this.avoid = null;      // E10: { me, other } while planning around an agent it yields to
    this.newRoom = false;
    this.noExit = false;    // set when it ran out of frontiers and could not plan to the Checkout
    // Place memory (docs/PLACE_MEMORY.md)
    this.traces = new Map();   // room → M.Trace (PM1)
    this.belief = new Map();   // landmark → [x, y] where it believes the landmark is (PM5)
    this.lastRoom = null;
  }

  /** PM1-PM3: how well a room (or a landmark's room) is remembered at time t. */
  roomStrength(room, t) {
    const tr = this.traces.get(room);
    return tr ? M.strengthAt(tr, t) : 0;
  }

  landmarkStrength(id, t) { return this.roomStrength(this.walls.room[this.walls.cellOf(this.entities.get(id))], t); }

  /** PM9: rooms remembered (of those known) and landmarks mixed up by more than MIXED_M. */
  memoryStats(t) {
    let remembered = 0;
    for (const tr of this.traces.values()) if (M.strengthAt(tr, t) >= M.FORGET_BELOW) remembered++;
    let mixed = 0;
    for (const [id, b] of this.belief) if (dist(b, this.entities.get(id)) > MIXED_M) mixed++;
    return { remembered, known: this.traces.size, mixed };
  }

  get counts() {
    const arts = [...this.artworks.keys()].filter((a) => this.map.viewTime.has(a)).length;
    const scr = [...this.screens.keys()].filter((s) => this.map.viewTime.has(s)).length;
    return { rooms: this.map.rooms.length, artworks: arts, screens: scr, coverage: X.coverage(this.map) };
  }

  /** E2-E3: look once from `pos` along `gaze`; logs discoveries and extends the trail. */
  look(pos, gaze, dt, t) {
    const o = X.observe(this.walls, this.map, pos, gaze, this.entities, dt);
    // PM1: reinforce the room it stands in and the rooms it can see.
    const here = this.walls.room[this.walls.cellOf(pos)];
    let replan = false;
    if (here) {
      if (!this.traces.has(here)) this.traces.set(here, new M.Trace());
      const tr = this.traces.get(here);
      if (here !== this.lastRoom) { tr.visits += 1; this.lastRoom = here; }
      M.reinforce(tr, t, M.IN_ROOM_RATE * dt);
    }
    const seenRooms = new Set();
    for (const k of o.visible) { const r = this.walls.room[k]; if (r && r !== here) seenRooms.add(r); }
    for (const r of seenRooms) {
      if (!this.traces.has(r)) this.traces.set(r, new M.Trace());
      M.reinforce(this.traces.get(r), t, M.IN_VIEW_RATE * dt);
    }
    // PM5-PM6: seeing a landmark puts it back where it really is.
    for (const e of o.inView) {
      const truth = this.entities.get(e), was = this.belief.get(e);
      const stop = this.stops.find((s) => s.id === e && !s.done && !s.found && !s.skipped);
      if (stop) {
        stop.found = true;
        replan = true;
        if (was && dist(was, truth) > MIXED_M) this.emit('run', `finds ${e}, ${dist(was, truth).toFixed(1)} m from where it remembered`);
      }
      this.belief.set(e, [truth[0], truth[1]]);
    }
    o.replan = replan;
    for (const r of o.rooms) this.emit('discover', `discovers ${r}`);
    if (o.rooms.length) this.newRoom = true;   // E5: look around at the end of this leg
    for (const e of o.spotted) this.emit('spot', `spots ${e}`);
    if (o.spotted.some((e) => this.artworks.has(e))) this.blockedCache = null;
    const last = this.trail[this.trail.length - 1];
    if (!last || dist(last, pos) >= 0.5) {
      this.trail.push([pos[0], pos[1]]);
      if (this.trail.length > 4000) this.trail.splice(0, 1000);
    }
    return o;
  }

  /** E4 keep-outs, plus (E10) the cells within AVOID_R of an agent it yields to, on that agent's side. */
  blocked() {
    if (!this.blockedCache) {
      this.blockedCache = X.keepout(this.walls, this.map, this.keepoutArtworks);
      if (this.obstacles) for (let k = 0; k < this.obstacles.length; k++) if (this.obstacles[k]) this.blockedCache[k] = 1;
    }
    if (!this.avoid) return this.blockedCache;
    const out = this.blockedCache.slice();
    const { me, other } = this.avoid, w = this.walls;
    const here = w.cellOf(me), ox = other[0] - me[0], oy = other[1] - me[1];
    const c = w.cellOf(other), ci = c % w.nx, cj = Math.floor(c / w.nx), r = Math.ceil(AVOID_R / X.CELL) + 1;
    for (let j = Math.max(0, cj - r); j <= Math.min(w.ny - 1, cj + r); j++) {
      for (let i = Math.max(0, ci - r); i <= Math.min(w.nx - 1, ci + r); i++) {
        const k = j * w.nx + i;
        if (k === here) continue;
        const [x, y] = w.centre(k);
        if (Math.hypot(x - other[0], y - other[1]) < AVOID_R && (x - me[0]) * ox + (y - me[1]) * oy > 0) out[k] = 1;
      }
    }
    return out;
  }

  /** E4: straight legs on the visitor's own map from `pos` to `goal`, or null. */
  plan(pos, goal) {
    const blocked = this.blocked();
    const g = this.walls.cellOf(goal);
    const p = X.pathCells(this.walls, this.map, pos, g, blocked);
    if (!p) return null;
    const legs = X.smooth(this.walls, this.map, pos, p[0], blocked);
    legs.push([goal[0], goal[1]]);
    return legs;
  }

  /**
   * The next leg, called when the visitor reaches the end of its current one (or must plan again).
   * Returns { waypoints, dwell, face }: stand `dwell` seconds here (looking at `face`, if set),
   * then walk the waypoints.
   */
  next(pos, heading, t, avoid = null) {
    this.avoid = avoid ? { me: pos, other: avoid } : null;
    try { return this.nextLeg(pos, heading, t); } finally { this.avoid = null; }
  }

  nextLeg(pos, heading, t) {
    let dwell = 0, face = null;
    const leg = this.leg;
    if (leg && dist(pos, leg.goal) < ARRIVED) {
      // E5: walk straight on, but stand and look around after discovering a room.
      if (leg.kind === 'frontier') { dwell = this.newRoom ? 1 + 0.5 * this.rng() : 0; this.newRoom = false; }
      else if (leg.kind === 'exit') {
        this.emit('run', `reaches the Checkout: run ${this.run} done`);
        this.phase = 'reset';
        dwell = 1;
      } else if (leg.kind === 'reset') {
        this.run += 1;
        this.runStart = t;
        this.consolidate(pos, t);
        this.startRoute(pos, t);
        dwell = 1;
      } else if (leg.kind === 'circuit' || leg.kind === 'screen') {
        const s = leg.stop;
        s.done = true;
        this.visits.set(s.id, (this.visits.get(s.id) ?? 0) + 1);
        this.stopIndex += 1;
        this.emit('run', `views ${s.id} (${this.stopIndex}/${this.stops.length})`);
        dwell = leg.kind === 'screen' ? 4 : 2 + 2 * this.rng();
        face = this.entities.get(s.id);
      }
    }
    const arrivedAt = leg && dist(pos, leg.goal) < ARRIVED ? leg.kind : null;
    this.leg = null;

    for (let tries = 0; tries < 8 && !this.leg; tries++) {
      if (this.phase === 'explore') {
        // One Dijkstra serves both the frontier choice and the path to it.
        const blocked = this.blocked(), start = this.walls.cellOf(pos);
        const { dist, prev } = X.distances(this.walls, this.map, start, blocked);
        const f = X.nextFrontier(this.walls, this.map, pos, heading, blocked, dist);
        if (f) {
          const cells = [f[0]];
          while (cells[cells.length - 1] !== start) cells.push(prev[cells[cells.length - 1]]);
          cells.reverse();
          const goal = this.walls.centre(f[0]);
          const wps = X.smooth(this.walls, this.map, pos, cells, blocked);
          wps.push(goal);
          this.noExit = false;
          return this.go({ kind: 'frontier', goal }, wps, dwell, face, arrivedAt);
        }
        if (this.avoid) { this.avoid = null; continue; }   // nothing around it: plan as usual
        if (this.noExit) break;   // nothing to explore and no way out known: stand and look
        this.emit('run', `has mapped the exhibition (run ${this.run}, ${fmtDuration(t - this.runStart)}, ${Math.round(X.coverage(this.map) * 100)}% seen)`);
        this.phase = 'exit';
      } else if (this.phase === 'exit' || this.phase === 'reset') {
        const goal = this.phase === 'exit' ? this.exit : this.start;
        const wps = this.plan(pos, goal);
        if (wps) { this.noExit = false; return this.go({ kind: this.phase, goal }, wps, dwell, face, arrivedAt); }
        if (this.avoid) { this.avoid = null; continue; }
        this.noExit = true;       // it does not know the way yet: keep exploring
        this.phase = 'explore';
      } else if (this.phase === 'route') {
        const s = this.stops[this.stopIndex];
        if (!s) { this.phase = 'exit'; continue; }
        if (!s.found) {   // PM6: head for where it believes the stop is, searching if need be
          const target = this.belief.get(s.id) ?? this.entities.get(s.id);
          const blocked = this.blocked();
          const k = M.nearestKnown(this.walls, this.map, blocked, target);
          if (k !== null && dist(pos, this.walls.centre(k)) > ARRIVED && !s.searches) {
            const wps = this.plan(pos, this.walls.centre(k));
            if (wps) return this.go({ kind: 'seek', goal: this.walls.centre(k), stop: s }, wps, dwell, face, arrivedAt);
          }
          s.searches = (s.searches ?? 0) + 1;
          if (s.searches <= MAX_SEARCHES) {
            if (s.searches === 1) this.emit('run', `is looking for ${s.id}`);
            // Explore towards the belief; with nothing left to explore, look around near it.
            const f = M.searchFrontier(this.walls, this.map, pos, target, blocked);
            let goal = f && this.walls.centre(f[0]);
            if (!goal) {
              const a = 2 * Math.PI * this.rng(), r = 3 + 3 * this.rng();
              const k2 = M.nearestKnown(this.walls, this.map, blocked, [target[0] + r * Math.cos(a), target[1] + r * Math.sin(a)]);
              goal = k2 !== null ? this.walls.centre(k2) : null;
            }
            const wps = goal && this.plan(pos, goal);
            if (wps) return this.go({ kind: 'seek', goal, stop: s }, wps, Math.max(dwell, 1), face, arrivedAt);
          }
          if (this.avoid) { this.avoid = null; s.searches -= 1; continue; }
          this.emit('run', `cannot find ${s.id}`);
          s.skipped = true;
          this.stopIndex += 1;
          continue;
        }
        if (s.kind === 'screen') {
          const sc = this.screens.get(s.id);
          const goal = [sc.xy[0] + SCREEN_VIEW * sc.forward[0], sc.xy[1] + SCREEN_VIEW * sc.forward[1]];
          const wps = this.map.seen[this.walls.cellOf(goal)] ? this.plan(pos, goal) : null;
          if (wps) return this.go({ kind: 'screen', goal, stop: s }, wps, dwell, face, arrivedAt);
        } else if (arrivedAt === 'view') {
          const wps = this.circuit(pos, this.artworks.get(s.id));
          return this.go({ kind: 'circuit', goal: wps[wps.length - 1], stop: s }, wps, dwell, face, arrivedAt);
        } else {
          const goal = X.viewpoint(this.walls, this.map, this.blocked(), this.artworks.get(s.id), pos, this.viewR(s.id));
          const wps = goal && this.plan(pos, goal);
          if (wps) return this.go({ kind: 'view', goal, stop: s }, wps, dwell, face, arrivedAt);
        }
        if (this.avoid) { this.avoid = null; continue; }
        this.emit('run', `cannot reach ${s.id}, skips it`);
        s.skipped = true;
        this.stopIndex += 1;
      }
    }
    return { waypoints: [], dwell: Math.max(dwell, 1), face, arrived: !!arrivedAt };
  }

  /** `arrived`: this call completed the previous leg (its dwell belongs to that arrival). */
  go(leg, waypoints, dwell, face, arrivedAt) {
    this.leg = leg;
    return { waypoints, dwell, face, arrived: !!arrivedAt };
  }

  /**
   * E10: a point ESCAPE_M away from an agent it is too close to, in a clear direction that does not
   * close in on that agent, keeping as much of `toward` (its planned direction) as it can; or null.
   */
  escapeFrom(pos, other, toward) {
    const ax = pos[0] - other[0], ay = pos[1] - other[1], n = Math.hypot(ax, ay) || 1;
    const tn = Math.hypot(toward[0], toward[1]) || 1;
    let best = null;
    for (const deg of [0, 30, -30, 60, -60]) {   // all clearly away (cos ≥ 0.5)
      const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      const dx = (ax * c - ay * s) / n, dy = (ax * s + ay * c) / n;
      const p = [pos[0] + ESCAPE_M * dx, pos[1] + ESCAPE_M * dy];
      if (!X.clearLine(this.walls, this.map, pos, p)) continue;
      const score = (dx * toward[0] + dy * toward[1]) / tn;
      if (!best || score > best[1]) best = [p, score];
    }
    return best && best[0];
  }

  /** E9: how far from a piece visitors stand to view it. */
  viewR(id) { return this.viewRadius.get(id) ?? X.VIEW_DISTANCE; }

  /** E9 / M7: part of a circle around an artwork, 120-240 degrees at VIEW_DISTANCE, in its room. */
  circuit(pos, art) {
    const r = this.viewR([...this.artworks].find(([, xy]) => xy === art)?.[0]), room = this.walls.room[this.walls.cellOf(art)];
    const a0 = Math.atan2(pos[1] - art[1], pos[0] - art[0]);
    const sweep = ((120 + 120 * this.rng()) * Math.PI) / 180 * (this.rng() < 0.5 ? 1 : -1);
    const n = Math.ceil(Math.abs(sweep) / ((20 * Math.PI) / 180));
    const out = [];
    for (let i = 1; i <= n; i++) {
      const a = a0 + (sweep * i) / n;
      const p = [art[0] + r * Math.cos(a), art[1] + r * Math.sin(a)];
      const c = this.walls.cellOf(p);
      if (this.walls.room[c] !== room || !this.map.seen[c]) break;
      out.push(p);
    }
    return out.length ? out : [[pos[0], pos[1]]];
  }

  /** E8: pick the interests and the shortest order through them, ending at the Checkout. */
  startRoute(pos, t = 0) {
    // PM7: what it remembers well is what it wants to see again.
    const weighted = new Map([...this.map.viewTime].map(([e, v]) => [e, v * this.landmarkStrength(e, t)]));
    const ids = X.chooseInterests(weighted, this.taste, this.visits);
    // PM7: ordered by straight lines between where it believes the stops are.
    const points = [pos, ...ids.map((id) => this.belief.get(id) ?? this.entities.get(id)), this.exit];
    const d = points.map((p) => points.map((q) => dist(p, q)));
    const [order] = ids.length ? X.orderRoute(d) : [[]];
    this.stops = order.map((i) => ({ id: ids[i - 1], kind: this.screens.has(ids[i - 1]) ? 'screen' : 'artwork', done: false, found: false, searches: 0 }));
    this.stopIndex = 0;
    this.phase = 'route';
    this.emit('run', this.stops.length
      ? `starts run ${this.run}: ${this.stops.map((s) => s.id).join(' → ')}`
      : `starts run ${this.run} with nothing in mind`);
  }

  /** PM4-PM5: between runs, forget weak rooms and rebuild where landmarks are believed to be. */
  consolidate(pos, t) {
    // PM4: never the room it stands in, nor one it has been in or seen in the last RECENT_S.
    const keep = new Set([...this.traces].filter(([, tr]) => t - tr.last < RECENT_S).map(([r]) => r));
    const here = this.walls.room[this.walls.cellOf(pos)];
    if (here) keep.add(here);
    const gone = M.toForget(this.traces, t, keep)
      .filter((r) => this.map.rooms.includes(r));
    if (gone.length) {
      M.forgetRooms(this.walls, this.map, gone);
      this.blockedCache = null;
      this.emit('run', `has forgotten ${gone.join(', ')}`);
    }
    const truth = new Map([...this.map.viewTime.keys()].map((e) => [e, this.entities.get(e)]));
    const strength = new Map([...truth.keys()].map((e) => [e, this.landmarkStrength(e, t)]));
    const noise = new Map([...truth.keys()].map((e) => [e, [2 * this.rng() - 1, 2 * this.rng() - 1]]));
    this.belief = M.believedPositions(truth, strength, noise, this.start);
    const mixed = [...this.belief].map(([e, b]) => [e, dist(b, truth.get(e))]).filter(([, d]) => d > MIXED_M).sort((a, b) => b[1] - a[1]);
    if (mixed.length) this.emit('run', `mixes up ${mixed.slice(0, 3).map(([e, d]) => `${e} (${d.toFixed(1)} m)`).join(', ')}${mixed.length > 3 ? ` and ${mixed.length - 3} more` : ''}`);
  }

  /** E12: head for the Checkout now, if this visitor has seen it. */
  finishExploring() {
    if (this.phase !== 'explore' || !this.map.rooms.includes(this.exitRoom)) return false;
    this.emit('run', `stops exploring (run ${this.run}, ${Math.round(X.coverage(this.map) * 100)}% seen)`);
    this.phase = 'exit';
    this.leg = null;
    return true;
  }

  /** The route still ahead, for drawing: [{ id, xy, done }]. */
  routeAhead() {
    // PM9: a stop not yet found is drawn where the visitor believes it is.
    return this.stops.map((s) => ({ id: s.id, xy: s.done || s.found ? this.entities.get(s.id) : (this.belief.get(s.id) ?? this.entities.get(s.id)), done: s.done }));
  }
}

export { CHECKOUT, ENTRANCE, EXIT_POINT, START_POINT };
