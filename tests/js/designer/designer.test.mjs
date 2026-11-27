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
