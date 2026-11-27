// Visitors walking a layout live in the 3D view (docs/DESIGNER.md D17), with the evaluation's minds.

import { rng } from './program.js';
import { visitorSetup } from './evaluate.js';

export class Walk {
  constructor(layout, placement, { visitors = 8, seed = 7, every = 4 } = {}) {
    this.setup = visitorSetup(layout, placement);
    this.r = rng(seed);
    this.t = 0;
    this.every = every;
    this.agents = [];
    this.total = visitors;
    this.log = [];
  }

  spawn() {
    const n = this.agents.length;
    const ex = this.setup.newVisitor(`V${n + 1}`, this.r, (kind, text) => { if (kind === 'run') this.log.push(`${this.t.toFixed(0)}s V${n + 1} ${text}`); });
    const pos = [...this.setup.start];
    ex.runStart = this.t;
    ex.look(pos, 0, 0, this.t);
    const a = { id: `V${n + 1}`, ex, pos, heading: 0, gaze: 0, wps: [], pause: 0, clock: 0, speed: 0.8 + 0.4 * this.r(), gone: false };
    this.plan(a);
    this.agents.push(a);
  }

  plan(a) {
    const res = a.ex.next(a.pos, a.heading, this.t);
    a.wps = res.waypoints.slice();
    a.pause = res.dwell;
  }

  /** Advance dt seconds. Visitors enter every `every` seconds and leave after run 2. */
  step(dt) {
    this.t += dt;
    if (this.agents.length < this.total && this.t >= this.agents.length * this.every) this.spawn();
    for (const a of this.agents) {
      if (a.gone) continue;
      if (a.pause > 0) a.pause -= dt;
      else if (a.wps.length) {
        let rem = a.speed * dt;
        while (rem > 0 && a.wps.length) {
          const dx = a.wps[0][0] - a.pos[0], dy = a.wps[0][1] - a.pos[1], d = Math.hypot(dx, dy);
          if (d > 1e-9) a.heading = Math.atan2(dy, dx);
          if (d <= rem) { a.pos = a.wps.shift(); rem -= d; } else { a.pos = [a.pos[0] + (dx / d) * rem, a.pos[1] + (dy / d) * rem]; rem = 0; }
        }
      } else this.plan(a);
      if (a.ex.phase === 'reset') {
        if (a.ex.run >= 2) { a.gone = true; continue; }
        a.pos = [...this.setup.start]; a.wps = []; a.pause = 3;   // back for a second visit
      }
      a.gaze = a.pause > 0 || !a.wps.length ? a.heading + Math.sin(this.t * 2.5) : a.heading;
      a.clock += dt;
      if (a.clock >= 0.25) {
        a.clock -= 0.25;
        const o = a.ex.look(a.pos, a.gaze, 0.25, this.t);
        if (o.replan) this.plan(a);
      }
    }
  }
}
