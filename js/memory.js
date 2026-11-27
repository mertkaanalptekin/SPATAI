// Place memory: remembering places, forgetting them, and mixing them up (docs/PLACE_MEMORY.md).
// JavaScript port of spatai/memory.py; tests/test_js_parity.py checks the two agree.

import * as X from './exploration.js';

export const HALF_LIFE = 75.0;                     // PM2: seconds, times (1 + visits)
export const IN_ROOM_RATE = 0.025;                 // PM1: strength per second in the room
export const IN_VIEW_RATE = 0.006;                 // PM1: per second in view from elsewhere
export const FORGET_BELOW = 0.2;                   // PM4
export const MIX_ANGLE = (35 * Math.PI) / 180;     // PM5
export const MIX_SCALE = 0.35;
export const ANCHOR_RANGE = 12.0;
export const MAX_SHIFT = 4.0;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);   // Python's string order
const hyp = (x, y) => Math.sqrt(x * x + y * y);

/** PM1: what is left of one room in memory. */
export class Trace {
  constructor(strength = 0, visits = 0, last = 0) { Object.assign(this, { strength, visits, last }); }
}

/** PM2: exponential fading with half-life HALF_LIFE × (1 + visits). */
export function strengthAt(trace, t) {
  return trace.strength * 0.5 ** (Math.max(0, t - trace.last) / (HALF_LIFE * (1 + trace.visits)));
}

/** PM1: fade to `t`, then add `amount`, capped at 1. */
export function reinforce(trace, t, amount) {
  trace.strength = Math.min(1, strengthAt(trace, t) + amount);
  trace.last = t;
}

/** PM4: rooms (Map name → Trace) whose strength has fallen below FORGET_BELOW, in name order. */
export function toForget(traces, t, keep = new Set()) {
  return [...traces].filter(([r, tr]) => !keep.has(r) && strengthAt(tr, t) < FORGET_BELOW).map(([r]) => r).sort(cmp);
}

/** PM4: unsee every cell of `rooms` (except `keepCells`); drop those rooms and their doors. */
export function forgetRooms(walls, cmap, rooms, keepCells = new Set()) {
  const drop = new Set(rooms), out = [];
  for (let k = 0; k < cmap.size; k++) {
    if (cmap.seen[k] && drop.has(walls.room[k]) && !keepCells.has(k)) { cmap.seen[k] = 0; out.push(k); }
  }
  cmap.seenCount -= out.length;
  const remaining = new Set();
  for (let k = 0; k < cmap.size; k++) if (cmap.seen[k]) remaining.add(walls.room[k]);
  cmap.rooms = cmap.rooms.filter((r) => !drop.has(r) || remaining.has(r));
  cmap.doors = cmap.doors.filter((d) => walls.doorEdges.get(d).some(([a, b]) => cmap.seen[a] && cmap.seen[b]));
  return out;
}

/** PM5: where a visitor believes each landmark is. Maps in (id → [x, y], id → s, id → [n1, n2]), Map out. */
export function believedPositions(truePos, strength, noise, origin) {
  const order = [...truePos.keys()].sort((a, b) => ((strength.get(b) ?? 0) - (strength.get(a) ?? 0)) || cmp(a, b));
  const believed = new Map();
  order.forEach((e, idx) => {
    let anchor = null;
    for (const a of order.slice(0, idx)) {
      const ta = truePos.get(a), te = truePos.get(e);
      if (hyp(ta[0] - te[0], ta[1] - te[1]) <= ANCHOR_RANGE) { anchor = a; break; }
    }
    const baseTrue = anchor !== null ? truePos.get(anchor) : origin;
    const baseBel = anchor !== null ? believed.get(anchor) : origin;
    const te = truePos.get(e);
    const ox = te[0] - baseTrue[0], oy = te[1] - baseTrue[1];
    const w = 1.0 - (strength.get(e) ?? 0);
    const [n1, n2] = noise.get(e) ?? [0, 0];
    const th = MIX_ANGLE * w * n1, k = 1.0 + MIX_SCALE * w * n2;
    const c = Math.cos(th), s = Math.sin(th);
    let ex = k * (c * ox - s * oy) - ox, ey = k * (s * ox + c * oy) - oy;
    const n = hyp(ex, ey);
    if (n > MAX_SHIFT * w) { ex = (ex * MAX_SHIFT * w) / n; ey = (ey * MAX_SHIFT * w) / n; }
    believed.set(e, [baseBel[0] + ox + ex, baseBel[1] + oy + ey]);
  });
  return believed;
}

/** PM6: [cell, cost] of the reachable frontier with the lowest path length + distance to `target`, or null. */
export function searchFrontier(walls, cmap, pos, target, blocked) {
  const { dist } = X.distances(walls, cmap, walls.cellOf(pos), blocked);
  let best = null;
  for (const k of X.frontiers(walls, cmap, blocked)) {
    if (dist[k] === Infinity) continue;
    const [cx, cy] = walls.centre(k);
    const cost = dist[k] + Math.sqrt((cx - target[0]) ** 2 + (cy - target[1]) ** 2);
    if (best === null || cost < best[1]) best = [k, cost];
  }
  return best;
}

/** PM6: the seen, unblocked cell nearest `target` within `radius`, or null (ties by index). */
export function nearestKnown(walls, cmap, blocked, target, radius = 3.0) {
  const c = walls.cellOf(target), ci = c % walls.nx, cj = Math.floor(c / walls.nx);
  const r = Math.ceil(radius / X.CELL) + 1;
  let best = null;
  for (let j = Math.max(0, cj - r); j <= Math.min(walls.ny - 1, cj + r); j++) {
    for (let i = Math.max(0, ci - r); i <= Math.min(walls.nx - 1, ci + r); i++) {
      const k = j * walls.nx + i;
      if (!cmap.seen[k] || blocked[k]) continue;
      const [x, y] = walls.centre(k);
      const d = Math.sqrt((x - target[0]) ** 2 + (y - target[1]) ** 2);
      if (d <= radius && (best === null || d < best[1])) best = [k, d];
    }
  }
  return best && best[0];
}
