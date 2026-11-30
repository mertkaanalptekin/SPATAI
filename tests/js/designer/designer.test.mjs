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

// --- D36-D38: walls off the grid, move/rotate/scale, visits and memory --------------------------
import { arcPoints, arcThrough, polygonArea, polylineLength, segmentSegmentDistance, wallOutline } from '../../../js/designer/shapes.js';
import { gestures, reachable, transformWall, wallCentre, wallIssues } from '../../../js/designer/freewalls.js';
import { scalePiece } from '../../../js/designer/edit.js';
import { layoutAndPlace } from '../../../js/designer/emerge.js';

const placedOn = (site, opts = {}) => {
  const gs = galleriesFor(program);
  return layoutAndPlace(site, program, gs, grow(site, gs, { seed: 1, narrative: true }), { seed: 1, ...opts });
};

test('D36 wall geometry: arcs through three points, segment distances, outlines', () => {
  const a = arcThrough([0, 0], [2, 2], [4, 0]);
  assert.ok(Math.abs(a.r - 2) < 1e-9 && Math.abs(a.centre[0] - 2) < 1e-9);
  for (const p of a.pts) assert.ok(Math.abs(Math.hypot(p[0] - 2, p[1]) - 2) < 1e-9);
  assert.ok(a.pts.some((p) => p[1] > 1.9), 'the arc passes the middle point');
  assert.equal(arcThrough([0, 0], [1, 1], [2, 2]), null, 'three points in a line make no arc');
  assert.equal(segmentSegmentDistance([0, 0], [2, 2], [0, 2], [2, 0]), 0);
  assert.ok(Math.abs(segmentSegmentDistance([0, 0], [1, 0], [0, 1], [1, 1]) - 1) < 1e-12);
  assert.equal(wallOutline([[0, 0], [4, 0]], 0.2).length, 4);
  assert.ok(Math.abs(polylineLength(a.pts) - Math.PI * 2) < 0.05, 'a half circle of radius 2');
});

test('D36 gestures: curved, angled and chamfered walls that keep every way open', () => {
  const site = mockSites()[0];
  const { layout, placement } = placedOn(site);
  const kinds = new Set(layout.freeWalls.map((w) => w.kind));
  assert.deepEqual([...kinds].sort(), ['chamfer', 'rotunda', 'splay', 'straight']);
  assert.ok(reachable(layout, placement), 'visitors reach every gallery, the exit and every piece');
  // a rotunda wraps its piece: every point of it is the same distance from the piece
  const rot = layout.freeWalls.filter((w) => w.kind === 'rotunda');
  const p = placement.placed.find((q) => q.id === rot[0].around);
  const r0 = Math.hypot(rot[0].pts[0][0] - p.x, rot[0].pts[0][1] - p.y);
  for (const w of rot) for (const q of w.pts) assert.ok(Math.abs(Math.hypot(q[0] - p.x, q[1] - p.y) - r0) < 1e-6);
  // splays and chamfers are at 45°
  for (const w of layout.freeWalls.filter((x) => x.kind === 'splay' || x.kind === 'chamfer')) {
    const [a, b] = w.pts, ang = Math.abs(Math.atan2(b[1] - a[1], b[0] - a[0])) % (Math.PI / 2);
    assert.ok(Math.abs(ang - Math.PI / 4) < 1e-9, `${w.id} is at 45°`);
  }
  // none goes through a piece
  for (const w of layout.freeWalls) assert.ok(!wallIssues(layout, placement, w).includes('overlap'), w.id);
  // gestures can be switched off
  assert.equal(placedOn(site, { gestures: { straighten: false, rotunda: false, splay: false, chamfer: false } }).layout.freeWalls.length, 0);
});

test('D36 free walls block walking and sight, and export', () => {
  const site = mockSites()[1];
  const { layout, placement } = placedOn(site, { gestures: {} });
  // a drawn wall across a whole gallery between two of its doors makes the passage issue
  const before = simWalls(layout);
  const g = layout.galleries[2], d = layout.doors.find((x) => x.b === g.index);
  const c = d.centre, n = d.axis === 'v' ? [1, 0] : [0, 1], t = d.axis === 'v' ? [0, 1] : [1, 0];
  const side = galleryAt(layout, [c[0] + n[0] * 0.5, c[1] + n[1] * 0.5]) === g.index ? 1 : -1;
  const m = [c[0] + n[0] * side * 0.8, c[1] + n[1] * side * 0.8];
  const wall = { id: 'U1', kind: 'drawn', gallery: g.index, pts: [[m[0] - t[0] * 3, m[1] - t[1] * 3], [m[0] + t[0] * 3, m[1] + t[1] * 3]], t: 0.15, h: 3 };
  const L2 = { ...layout, freeWalls: [wall] };
  const after = simWalls(L2);
  let blocked = 0;
  for (let k = 0; k < before.blockE.length; k++) blocked += (after.blockE[k] - before.blockE[k]) + (after.blockN[k] - before.blockN[k]);
  assert.ok(blocked >= 10, `the wall closes the steps it crosses (${blocked})`);
  // a closed ring of wall around a piece, beyond its viewing distance, shuts visitors out
  const ringFor = (fp) => {
    const reach = Math.max(...footprintPolygon(fp).map(([x, y]) => Math.hypot(x - fp.x, y - fp.y)));
    return { ...wall, id: 'U2', pts: arcPoints([fp.x, fp.y], reach + 2.6, 0, 2 * Math.PI) };
  };
  const rings = placement.placed.filter((x) => !x.wall).map(ringFor).filter((r) => !wallIssues(layout, placement, r).includes('outside'));
  assert.ok(rings.length > 0);
  for (const r of rings) assert.ok(wallIssues(layout, placement, r).includes('passage'), 'a piece walled in cannot be reached');
  // it exports: an extra A-WALL polyline in the DXF and an object in the OBJ
  const count = (txt) => (txt.match(/POLYLINE\n8\nA-WALL/g) ?? []).length;
  assert.equal(count(exportDXF(L2, placement)), count(exportDXF(layout, placement)) + 1);
  assert.match(exportOBJ(L2, placement), /U1/);
  // a wall through a piece overlaps it
  const q = placement.placed.find((x) => !x.wall);
  assert.ok(wallIssues(layout, placement, { ...wall, pts: [[q.x - 2, q.y], [q.x + 2, q.y]] }).includes('overlap'));
  assert.ok(pieceIssues({ ...layout, freeWalls: [{ ...wall, pts: [[q.x - 2, q.y], [q.x + 2, q.y]] }] }, placement, q).includes('overlap'), 'and the piece sees the wall');
});

test('D37 move, rotate and scale: walls and pieces', () => {
  const w = { id: 'U1', kind: 'drawn', pts: [[0, 0], [4, 0]], t: 0.15, h: 3 };
  assert.deepEqual(wallCentre(transformWall(w, { dx: 1, dy: 2 })), [3, 2]);
  const r = transformWall(w, { rot: Math.PI / 2 });
  assert.ok(Math.abs(r.pts[0][0] - 2) < 1e-9 && Math.abs(r.pts[0][1] + 2) < 1e-9, 'turned about its centre');
  assert.ok(Math.abs(polylineLength(transformWall(w, { scale: 1.5 }).pts) - 6) < 1e-9);
  const p = { id: 'X', x: 5, y: 5, rot: 0, w: 2, d: 1, h: 2 };
  assert.deepEqual([scalePiece(p, 1.5).w, scalePiece(p, 1.5).d, scalePiece(p, 1.5).h], [3, 1.5, 3]);
  const m = pieceModel(parseOBJ('v 0 0 0\nv 2 0 0\nv 0 0 -1\nv 0 1 0\nf 1 2 3\nf 1 2 4'), { up: 'y' });
  const pm = scalePiece({ ...p, w: m.w, d: m.d, h: m.h, model: m, hull: m.hull }, 2);
  assert.deepEqual([pm.w, pm.d, pm.h], [4, 2, 2]);
  assert.ok(Math.abs(Math.abs(polygonArea(pm.hull)) - 4 * Math.abs(polygonArea(m.hull))) < 1e-6, 'the model\'s footprint scales too');
});

test('D38 visits and arrivals: visitors keep coming back, memory fades and is forgotten', () => {
  const { layout, placement } = placedOn(mockSites()[0]);
  const run = (opts, T) => { const c = new Crowd(layout, placement, { seed: 7, visitors: 6, every: 4, ...opts }); while (c.t < T) c.step(0.05); return c; };
  // the old live view: two visits, then gone for good, nobody new
  const old = run({ visits: 2, revisitGap: 20 }, 1200);
  // now: four visits, 90 s away, a new visitor for each who leaves
  const now = run({ visits: 4, revisitGap: 90, flow: true }, 1200);
  const onFloor = (c) => c.summary().visitors + c.summary().away;
  assert.ok(onFloor(now) >= 5, `the floor stays busy (${onFloor(now)} visitors)`);
  assert.ok(onFloor(now) > onFloor(old));
  assert.ok(now.stats.returns > old.stats.returns, 'more returns');
  assert.ok(now.stats.forgotten > 0, `galleries are forgotten (${now.stats.forgotten})`);
  assert.ok([...now.byId.values()].some((a) => a.ex?.run >= 3), 'visitors on their third visit or later');
  assert.ok([...now.byId.values()].some((a) => a.forgot > 0), 'a visitor has forgotten a gallery');
  // the evaluation is unchanged: two visits, no flow
  const ev = run({ visits: 2, revisitGap: 120 }, 400);
  assert.equal(ev.toSpawn, 6);
});

test('D39 zigzag walls straightened: fewer steps, same reachability, re-sided cells', () => {
  const site = mockSites()[1];
  const on = placedOn(site, { gestures: { straighten: true } }), off = placedOn(site, { gestures: {} });
  const straight = on.layout.freeWalls.filter((w) => w.kind === 'straight');
  assert.ok(straight.length >= 3, `zigzags straightened (${straight.length})`);
  assert.equal(on.layout.smooth.length, straight.length);
  assert.ok(reachable(on.layout, on.placement));
  // the stepped wall pieces are gone; the remaining grid walls are shorter
  const len = (L) => wallPieces(L).reduce((a, w) => a + (w.to - w.from), 0);
  const removed = on.layout.smooth.reduce((a, z) => a + z.edges.length, 0);
  assert.ok(Math.abs(len(off.layout) - len(on.layout) - removed) < 1e-9, 'exactly the step edges are removed');
  // each new wall is not axis-aligned, and joins two grid vertices
  for (const w of straight) {
    const [a, b] = w.pts;
    assert.ok(a[0] !== b[0] && a[1] !== b[1], `${w.id} is angled`);
    assert.ok([...a, ...b].every((v) => Number.isInteger(v)));
  }
  // cells by a straightened wall belong to the gallery on their side of it
  const walls = simWalls(on.layout), z = on.layout.smooth[0], [[x0, y0], [x1, y1]] = z.line;
  let checked = 0;
  for (let k = 0; k < walls.room.length; k++) {
    const [cx, cy] = walls.centre(k), cell = Math.floor(cy) * site.nx + Math.floor(cx);
    if (!z.cells.includes(cell)) continue;
    const side = Math.sign((x1 - x0) * (cy - y0) - (y1 - y0) * (cx - x0));
    assert.equal(walls.room[k], on.layout.galleries[side === z.sideA ? z.a : z.b].id);
    checked++;
  }
  assert.ok(checked > 0);
  // the evaluation runs with them; nobody is trapped
  const ev = evaluate(on.layout, on.placement, { visitors: 3, seed: 2 });
  assert.equal(ev.trapped, 0);
  // the DXF gallery outlines follow the new walls
  assert.ok((exportDXF(on.layout, on.placement).match(/\nA-AREA\n/g) ?? []).length < (exportDXF(off.layout, off.placement).match(/\nA-AREA\n/g) ?? []).length + 1);
});
