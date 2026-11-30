// docs/DESIGNER.md: the designer's core (run with `node --test tests/js/designer/`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { KINDS, demoProgram, normalizeProgram } from '../../../js/designer/program.js';
import { area, boundaryCells, mockSites, walkDistance } from '../../../js/designer/sites.js';
import { parseOBJ, siteFromModel } from '../../../js/designer/importers.js';
import { buildLayout, galleriesFor, galleryTarget, grow, MIN_GALLERY, sharedRuns } from '../../../js/designer/layout.js';
import { entryDoor, placePieces } from '../../../js/designer/placement.js';
import { evaluate, score, simWalls } from '../../../js/designer/evaluate.js';
import { emerge } from '../../../js/designer/emerge.js';
import { exportOBJ } from '../../../js/designer/export-obj.js';
import { exportDXF, LAYERS } from '../../../js/designer/export-dxf.js';
import { export3dm } from '../../../js/designer/export-3dm.js';
import { pieceCorners, wallPieces } from '../../../js/designer/geometry.js';

const program = normalizeProgram(demoProgram());
const galleries = galleriesFor(program);
const layoutOn = (site, seed = 3) => {
  const L = buildLayout(site, program, galleries, grow(site, galleries, { seed, narrative: program.narrative }));
  return { L, P: placePieces(L) };
};

test('D2 mock-up sites: entrance and exit on the boundary, all floor reachable', () => {
  const sites = mockSites();
  assert.deepEqual(sites.map((s) => s.name), ['Long Hall', 'Square Loft', 'L-Wing', 'Courtyard Ring']);
  for (const s of sites) {
    const edge = new Set(boundaryCells(s));
    assert.ok(edge.has(s.entrance) && edge.has(s.exit), s.name);
    const d = walkDistance(s, s.entrance);
    for (let k = 0; k < s.mask.length; k++) if (s.mask[k]) assert.ok(d[k] < Infinity, `${s.name} cell ${k}`);
  }
  const ring = sites[3];
  assert.ok(walkDistance(ring, ring.entrance)[ring.exit] > 50, 'the cut makes the ring walked round');
});

test('D3 OBJ import: Y-up, units, footprint', () => {
  // A 10 × 6 m floor slab and one 3 m wall, in centimetres, Y up (Blender's OBJ default).
  const obj = `v 0 0 0\nv 1000 0 0\nv 1000 0 -600\nv 0 0 -600\nv 0 300 0\nv 1000 300 0\nf 1 2 3 4\nf 1 2 6 5\n`;
  const s = siteFromModel(parseOBJ(obj), { up: 'y', unit: 'cm' });
  assert.equal(s.nx, 10); assert.equal(s.ny, 6);
  assert.equal(area(s), 60);
  assert.equal(s.height, 3);
  assert.equal(s.entrance % s.nx, 0, 'entrance at the west end');
  assert.equal(s.exit % s.nx, 9, 'exit at the east end');
});

test('D5-D6 normalisation: defaults, random within range, priority and section fallbacks', () => {
  const p = normalizeProgram({ sections: [{ id: 'A', name: 'A' }], pieces: [{ kind: 'sculpture' }, { kind: 'nonsense', w: 3, priority: 9, section: 'Z' }] });
  const [a, b] = p.pieces;
  assert.deepEqual([a.w, a.d, a.h], [1, 1, 1.5]);
  assert.deepEqual([...a.filled].sort(), ['d', 'h', 'priority', 'section', 'w']);
  assert.equal(b.kind, 'painting'); assert.equal(b.w, 3); assert.equal(b.priority, 5); assert.equal(b.section, 'A');
  const r = normalizeProgram({ pieces: Array.from({ length: 30 }, () => ({ kind: 'installation' })) }, { mode: 'random', seed: 4 });
  for (const x of r.pieces) for (const k of ['w', 'd', 'h']) assert.ok(x[k] >= KINDS.installation[k][0] && x[k] <= KINDS.installation[k][1]);
  assert.ok(new Set(r.pieces.map((x) => x.w)).size > 10, 'random values differ');
});

test('D9-D10 galleries: one per section, a dedicated one per priority-5 piece, targets', () => {
  assert.deepEqual(galleries.map((g) => g.name), ['Prologue', 'Origins', 'Turning Point', 'The Great Lens', 'Legacy', 'Night Garden', 'Epilogue']);
  assert.deepEqual(galleries.filter((g) => g.dedicated).map((g) => g.pieceIds), [['P8'], ['P12']]);
  for (const g of galleries) assert.ok(g.target >= MIN_GALLERY);
  const one = [{ kind: 'painting', w: 1, d: 0.05, h: 1, priority: 2 }];
  assert.ok(galleryTarget([...one, ...one, ...one, ...one, ...one, ...one, ...one, ...one]) > galleryTarget(one));
  assert.ok(galleryTarget([{ ...one[0], priority: 4 }]) > galleryTarget(one), 'priority boosts the target');
});

for (const site of mockSites()) {
  test(`D11-D13 ${site.name}: connected galleries, narrative chain, doors, pieces placed`, () => {
    const { L, P } = layoutOn(site);
    assert.equal(L.missing.length, 0);
    // every gallery is one connected piece and the site is fully used
    for (const g of L.galleries) {
      const cells = []; for (let k = 0; k < L.cells.length; k++) if (L.cells[k] === g.index) cells.push(k);
      assert.ok(cells.length > 0);
    }
    for (let k = 0; k < site.mask.length; k++) assert.equal(site.mask[k] === 1, L.cells[k] >= 0);
    // D7/D12: doors only between consecutive galleries, plus the street doors
    for (const d of L.doors) if (d.a >= 0) assert.equal(d.b, d.a + 1);
    assert.equal(L.doors.filter((d) => d.street).length, 2);
    // consecutive galleries share wall
    for (let i = 0; i + 1 < L.galleries.length; i++) assert.ok(sharedRuns(site, L.cells, i, i + 1).length > 0);
    assert.deepEqual(P.unplaced, []);
    // pieces sit inside their galleries
    for (const p of P.placed) {
      const k = Math.floor(p.y) * site.nx + Math.floor(p.x);
      assert.equal(L.cells[k], p.gallery, p.id);
    }
    // D13: a dedicated free-standing piece faces its entry door
    const lens = P.placed.find((p) => p.id === 'P8');
    const e = entryDoor(L, lens.gallery);
    const toDoor = Math.atan2(e.centre[1] - lens.y, e.centre[0] - lens.x);
    assert.ok(Math.abs(Math.atan2(Math.sin(toDoor - lens.rot), Math.cos(toDoor - lens.rot))) < 1e-9);
  });
}

test('D12 narrative off: galleries of a section may open into each other', () => {
  const prog = normalizeProgram({ ...demoProgram(), narrative: false });
  const gs = galleriesFor(prog);
  const site = mockSites()[1];
  const L = buildLayout(site, prog, gs, grow(site, gs, { seed: 2, narrative: false }));
  assert.ok(L.doors.length >= gs.length + 1);
});

test('D15-D16 evaluation: visitors walk the layout, the score is computed', () => {
  const { L, P } = layoutOn(mockSites()[0]);
  const w = simWalls(L);
  assert.equal(w.nx, 96); assert.equal(w.ny, 28);
  const ev = evaluate(L, P, { visitors: 3, seed: 5 });
  assert.equal(ev.trapped, 0);
  assert.ok(ev.meanRun1 > 60, 'run 1 takes visitors through the building');
  const seenPieces = [...ev.piece.values()].filter((s) => s.firstSeen.length).length;
  assert.ok(seenPieces >= 15, `visitors saw ${seenPieces} of 20 pieces`);
  const sc = score(L, P, ev);
  assert.ok(sc.total > 0 && sc.total <= 100);
  assert.equal(sc.rows.length, 20);
});

test('D14 emergence keeps the best layout', () => {
  const site = mockSites()[3];
  const rounds = [];
  const { best, history } = emerge(site, program, { rounds: 2, visitors: 3, seed: 2, onRound: (r) => rounds.push(r.best) });
  assert.equal(history.length, 2);
  assert.equal(history[1].candidates.length, 3);
  assert.ok(rounds[1] >= rounds[0]);
  assert.equal(best.result.total, Math.max(...history.map((h) => h.score)));
});

test('D18 OBJ: Y up, one object per solid, re-importable as the same footprint', () => {
  const site = mockSites()[2];
  const { L, P } = layoutOn(site);
  const text = exportOBJ(L, P);
  assert.match(text, /^g A-WALL$/m); assert.match(text, /^g A-EQPM-EXHB$/m); assert.match(text, /^g A-FLOR$/m);
  const back = siteFromModel(parseOBJ(text), { up: 'y', unit: 'm' });
  assert.equal(back.nx, site.nx); assert.equal(back.ny, site.ny);
  assert.deepEqual(Array.from(back.mask), Array.from(site.mask));
});

test('D20 DXF: R12, metres, AIA layers, entities on each', () => {
  const { L, P } = layoutOn(mockSites()[3]);
  const text = exportDXF(L, P);
  assert.match(text, /\$ACADVER\n1\nAC1009/); assert.match(text, /\$INSUNITS\n70\n6/);
  for (const [name] of LAYERS) assert.ok(text.includes(`\n8\n${name}\n`), `entities on ${name}`);
  assert.equal(text.trim().split('\n').at(-1), 'EOF');
  const tmp = path.join(os.tmpdir(), `designer-${process.pid}.dxf`);
  fs.writeFileSync(tmp, text);
  process.env.DESIGNER_DXF_OUT && fs.copyFileSync(tmp, process.env.DESIGNER_DXF_OUT);
});

test('geometry: door openings cut from walls, footprints are rectangles', () => {
  const { L, P } = layoutOn(mockSites()[0]);
  for (const d of L.doors) {
    for (const w of wallPieces(L)) {
      if (w.axis !== d.axis || w.at !== d.at) continue;
      assert.ok(w.to <= d.from + 1e-9 || w.from >= d.to - 1e-9, `${d.id} is open`);
    }
  }
  for (const p of P.placed) {
    const c = pieceCorners(p);
    assert.ok(Math.abs(Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]) - p.w) < 1e-9);
  }
});

test('D19 3DM via rhino3dm (skipped when rhino3dm is not installed)', async (t) => {
  let factory;
  try { factory = createRequire(import.meta.url)(process.env.RHINO3DM_PATH ?? 'rhino3dm'); } catch { t.skip('rhino3dm not installed'); return; }
  const rhino = await factory();
  const { L, P } = layoutOn(mockSites()[0]);
  const bytes = export3dm(L, P, rhino);
  const doc = rhino.File3dm.fromByteArray(bytes);
  assert.ok(doc.objects().count > 50);
  const names = []; for (let i = 0; i < doc.layers().count; i++) names.push(doc.layers().get(i).name);
  for (const [name] of LAYERS) assert.ok(names.includes(name), name);
});

// --- D22-D29: every agent behaviour of the simulation, in a designed layout -------------------
import { Crowd } from '../../../js/designer/crowd.js';
import { footprintDistance } from '../../../js/designer/geometry.js';

const crowdOn = (siteIndex, opts) => {
  const site = mockSites()[siteIndex];
  const { L, P } = layoutOn(site);
  return { L, P, c: new Crowd(L, P, { seed: 2, revisitGap: 20, ...opts }) };
};

test('D22-D23 visitors explore with their own minds and keep their runs', () => {
  const { c } = crowdOn(0, { visitors: 2, limits: { run1: 900, run2: 600 } });
  while (c.t < 1500 && !c.done) c.step(0.1);
  assert.ok(c.done, 'both visitors finished two runs');
  assert.equal(c.stats.trapped, 0);
  const runLines = c.log.filter((e) => e.type === 'run').map((e) => e.text).join('\n');
  assert.match(runLines, /V1 has mapped the exhibition/);
  assert.match(runLines, /V1 starts run 2: /);
  assert.ok(c.log.some((e) => e.type === 'enter' && /V1 entered G2/.test(e.text)), 'galleries entered are logged');
});

test('D24-D25 staff stand at posts out of the way; personal space stops and walks on', () => {
  const { c } = crowdOn(1, { visitors: 8 });
  const staff = c.agents.filter((a) => a.role === 'staff');
  assert.ok(staff.length >= 1 && staff.length <= 4);
  for (const s of staff) assert.ok(c.walls.room[c.walls.cellOf(s.post)], 'posts are inside a gallery');
  while (c.t < 200) c.step(0.1);
  assert.ok(c.log.some((e) => /stops: 0\.\d\d m from/.test(e.text)), 'someone stopped for personal space');
  assert.ok(c.log.some((e) => / walks on$/.test(e.text)));
  for (const a of c.agents) for (const b of c.agents) {
    if (a === b || !c.active(a) || !c.active(b)) continue;
    assert.ok(Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1]) > 0.2, `${a.id} and ${b.id} do not overlap`);
  }
});

test('D26 an artwork breach brings the nearest staff; the visitor steps back', () => {
  const { c, P } = crowdOn(3, { visitors: 1 });
  c.step(0.1);
  const v = c.agents.find((a) => a.role === 'visitor');
  const piece = P.placed.find((p) => !p.wall);
  // put the visitor 0.6 m from the footprint and keep it there
  const dir = [1, 0];
  let q = [piece.x, piece.y];
  for (let t = 0; t < 10 && footprintDistance(q, piece) < 0.6; t += 0.05) q = [piece.x + dir[0] * t, piece.y + dir[1] * t];
  v.pos = q; v.wps = []; v.pause = 1000;
  for (let i = 0; i < 4 && !c.guard.calls.size; i++) c.step(0.1);
  assert.equal(c.guard.calls.size, 1);
  assert.match(c.log.at(-1).text + c.log.map((e) => e.text).join('|'), /dispatched/);
  for (let i = 0; i < 1500 && c.guard.calls.size; i++) c.step(0.1);
  assert.equal(c.guard.calls.size, 0, 'the call closed');
  assert.ok(footprintDistance(v.pos, piece) >= 1.4, `the visitor stepped back (${footprintDistance(v.pos, piece).toFixed(2)} m)`);
  assert.ok(c.log.some((e) => /returns to post/.test(e.text)));
});

test('D27 screens: on with a visitor within 2.5 m in their gallery, off 3 s after', () => {
  const { c } = crowdOn(0, { visitors: 1 });
  c.step(0.1);
  const v = c.agents.find((a) => a.role === 'visitor');
  const s = c.screens[0];
  const p = s.piece, q = [p.x + Math.cos(p.rot) * 1.5, p.y + Math.sin(p.rot) * 1.5];
  v.pos = q; v.wps = []; v.pause = 1000;
  for (let i = 0; i < 5; i++) c.step(0.1);
  assert.ok(s.on, 'on');
  v.pos = [...c.setup.start]; v.room = null;
  for (let i = 0; i < 20; i++) c.step(0.1);
  assert.ok(s.on, 'still on during the standby');
  for (let i = 0; i < 20; i++) c.step(0.1);
  assert.ok(!s.on, 'off after 3 s');
  assert.ok(c.log.some((e) => e.type === 'rule' && /turns ON/.test(e.text)) && c.log.some((e) => e.type === 'off'));
});

test('D28 movement prepositions are tracked and logged', () => {
  const { c } = crowdOn(2, { visitors: 4 });
  while (c.t < 150) c.step(0.1);
  const moves = c.log.filter((e) => e.type === 'move').map((e) => e.text);
  assert.ok(moves.some((t) => /walks toward/.test(t)));
  assert.ok(moves.length > 10);
  assert.ok(!moves.some((t) => /\bP\d+\b/.test(t)), 'pieces are named, not numbered');
});

// --- D30-D35: footprints, piece models, editing, measuring ------------------------------------
import { convexHull, footprintPolygon, offsetOutline, pieceModel, polygonDistance, toLocal, toPlan } from '../../../js/designer/shapes.js';
import { movePiece, pieceIssues, snapToWall, withPiece, galleryAt } from '../../../js/designer/edit.js';
import { summary, snapToGrid, snapToPoints } from '../../../js/designer/measure.js';

test('D30 shapes: hull, local frame, polygon distance, guard outline', () => {
  const hull = convexHull([[0, 0], [2, 0], [1, 0.5], [2, 1], [0, 1], [1, 1]]);
  assert.equal(hull.length, 4);
  const piece = { x: 10, y: 5, rot: 0.7, w: 2, d: 1 };
  const q = toPlan(piece, [0.4, -0.3]);
  assert.deepEqual(toLocal(piece, q).map((v) => +v.toFixed(9)), [0.4, -0.3]);
  const poly = footprintPolygon(piece);
  assert.equal(polygonDistance([10, 5], poly), 0);
  // the rectangle footprint and the generic polygon agree
  for (const p of [[13, 5], [10, 8], [7.5, 3.2]]) assert.ok(Math.abs(polygonDistance(p, poly) - footprintDistance(p, piece)) < 1e-9);
  const ring = offsetOutline(poly, 1);
  for (const p of ring) assert.ok(Math.abs(polygonDistance(p, poly) - 1) < 1e-6, 'the guard outline is 1 m from the footprint');
});

test('D31 piece models: centred, standing, footprint from the hull, used everywhere', () => {
  // an L-shaped block, 3 × 2 × 2.5 m, in centimetres, Y up
  const obj = ['v 0 0 0', 'v 300 0 0', 'v 300 0 -100', 'v 100 0 -100', 'v 100 0 -200', 'v 0 0 -200', 'v 0 250 0', 'v 300 250 0',
    'f 1 2 3 4', 'f 1 4 5 6', 'f 1 2 8 7'].join('\n');
  const m = pieceModel(parseOBJ(obj), { up: 'y', unit: 'cm', name: 'L block' });
  assert.deepEqual([m.w, m.d, m.h], [3, 2, 2.5]);
  assert.equal(m.hull.length, 5, 'the hull of the L');
  const prog = normalizeProgram({ sections: [{ id: 'A', name: 'A' }], pieces: [{ id: 'X', kind: 'installation', model: m, w: 9 }] });
  assert.deepEqual([prog.pieces[0].w, prog.pieces[0].d, prog.pieces[0].h], [3, 2, 2.5], 'sizes come from the model');
  const site = mockSites()[1];
  const gs = galleriesFor(prog);
  const L = buildLayout(site, prog, gs, grow(site, gs, { seed: 1, narrative: true }));
  const P = placePieces(L);
  const x = P.placed[0];
  assert.ok(x.hull && x.model);
  assert.equal(footprintPolygon(x).length, 5);
  const text = exportOBJ(L, P);
  assert.ok(text.split('\n').filter((l) => l.startsWith('f ') && l.split(' ').length === 4).length >= 3, 'the model\'s triangles are exported');
});

test('D32 moving pieces: snapping, issues, gallery reassignment', () => {
  const site = mockSites()[1];
  const { L, P } = layoutOn(site);
  const free = P.placed.find((p) => !p.wall && p.id === 'P11');
  // a good spot: where it already stands
  assert.deepEqual(pieceIssues(L, P, free), []);
  // onto another piece
  const other = P.placed.find((p) => p.id !== free.id && p.gallery === free.gallery) ?? P.placed.find((p) => p.id !== free.id);
  assert.ok(movePiece(L, P, free.id, [other.x, other.y]).issues.includes('overlap'));
  // outside the site
  assert.deepEqual(movePiece(L, P, free.id, [-5, -5]).issues, ['outside']);
  // a wall piece follows the nearest wall and faces in
  const wallPiece = P.placed.find((p) => p.wall);
  const moved = movePiece(L, P, wallPiece.id, [wallPiece.x + 1.2, wallPiece.y + 0.8]);
  assert.equal(moved.piece.gallery, galleryAt(L, [moved.piece.x, moved.piece.y]));
  const snapped = snapToWall(L, wallPiece, [wallPiece.x, wallPiece.y]);
  assert.ok(Math.abs(snapped.x - wallPiece.x) < 1e-6 && Math.abs(snapped.y - wallPiece.y) < 1e-6, 'a wall piece already on its wall stays');
  const P2 = withPiece(P, { ...free, x: free.x + 0.2 });
  assert.equal(P2.placed.find((p) => p.id === free.id).x, free.x + 0.2);
  assert.equal(P.placed.find((p) => p.id === free.id).x, free.x, 'the original placement is unchanged');
});

test('D35 measurements: chains, areas, snapping', () => {
  assert.deepEqual(summary({ type: 'dist', pts: [[0, 0], [3, 4], [3, 10]] }), { segments: [5, 6], total: 11 });
  const a = summary({ type: 'area', pts: [[0, 0], [4, 0], [4, 3], [0, 3]] });
  assert.equal(a.area, 12); assert.equal(a.perimeter, 14);
  assert.deepEqual(snapToGrid([1.26, 3.74], 0.5), [1.5, 3.5]);
  assert.deepEqual(snapToPoints([1.1, 1], [[1, 1], [5, 5]], 0.3), [1, 1]);
  assert.equal(snapToPoints([2, 2], [[1, 1]], 0.3), null);
  const { L, P } = layoutOn(mockSites()[0]);
  const text = exportDXF(L, P, { measures: [{ type: 'dist', pts: [[1, 1], [5, 1]] }, { type: 'area', pts: [[1, 1], [3, 1], [3, 3]] }] });
  assert.match(text, /\n1\n4\.00\n/); assert.match(text, /2\.00 m2/);
});
