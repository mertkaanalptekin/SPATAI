// Replay the memory parity spec (JSON on stdin) with js/memory.js and print the results as JSON.
// tests/test_js_parity.py runs the same spec through spatai.memory.
import { buildFloorplan } from '../../js/exhibition.js';
import * as X from '../../js/exploration.js';
import * as M from '../../js/memory.js';

let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  const spec = JSON.parse(input);
  const walls = X.buildWalls(buildFloorplan());
  const out = { traces: [], beliefs: [], maps: [] };
  for (const ops of spec.traces) {
    const tr = new M.Trace(), seq = [];
    for (const [t, amount] of ops) { if (amount === null) seq.push(M.strengthAt(tr, t)); else { M.reinforce(tr, t, amount); if (amount > 0.05) tr.visits += 1; seq.push(tr.strength); } }
    out.traces.push(seq);
  }
  const traceMap = new Map(Object.entries(spec.forgetTraces).map(([r, [s, v, l]]) => [r, new M.Trace(s, v, l)]));
  out.toForget = M.toForget(traceMap, spec.forgetAt, new Set(spec.keep));
  for (const b of spec.beliefs) {
    const bel = M.believedPositions(new Map(Object.entries(b.true)), new Map(Object.entries(b.strength)), new Map(Object.entries(b.noise)), b.origin);
    out.beliefs.push(Object.fromEntries(bel));
  }
  for (const m of spec.maps) {
    const cmap = X.newMap(walls);
    for (const s of m.looks) X.observe(walls, cmap, s.pos, s.gaze, new Map());
    const forgotten = M.forgetRooms(walls, cmap, m.forget, new Set(m.keep));
    const blocked = new Uint8Array(cmap.size);
    out.maps.push({
      forgotten, rooms: cmap.rooms, doors: cmap.doors, seenCount: cmap.seenCount,
      search: m.targets.map((t) => M.searchFrontier(walls, cmap, m.looks.at(-1).pos, t, blocked)),
      near: m.targets.map((t) => M.nearestKnown(walls, cmap, blocked, t)),
    });
  }
  process.stdout.write(JSON.stringify(out));
});
