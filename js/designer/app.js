// Exhibition designer page (docs/DESIGNER.md). Plan coordinates (x east, y north, metres) map to
// three.js as (x, height, -y), so north is away from the default camera.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

import { KINDS, demoProgram, normalizeProgram } from './program.js';
import { boundaryCells, makeSite, mockSites } from './sites.js';
import { parse3dm, parseOBJ, siteFromModel } from './importers.js';
import { buildLayout, galleriesFor, grow } from './layout.js';
import { placePieces } from './placement.js';
import { solids, galleryLabelPoint, narrativeRoute } from './geometry.js';
import { exportOBJ } from './export-obj.js';
import { exportDXF, LAYERS } from './export-dxf.js';
import { export3dm } from './export-3dm.js';
import { layoutAndPlace } from './emerge.js';
import { LiveView, LOG_CATEGORY } from './live.js';

const RHINO_URL = 'https://cdn.jsdelivr.net/npm/rhino3dm@8.17.0/rhino3dm.module.min.js';
const SECTION_COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767'];   // dataviz categorical, dark steps, fixed order
const OTHER_COLOR = '#8592a3';
const PRIO_COLORS = { 1: '#184f95', 2: '#256abf', 3: '#3987e5', 4: '#6da7ec', 5: '#b7d3f6' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel) => document.querySelector(sel);
const out = (name) => document.querySelector(`[data-out="${name}"]`);
const input = (name) => document.querySelector(`[data-in="${name}"]`);

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------
const state = {
  sites: mockSites(),
  site: null,
  programInput: demoProgram(),     // as edited: may have empty sizes
  program: null,                   // normalised (D6)
  layout: null, placement: null, result: null, evaluation: null, history: null,
  heat: 'none', picking: null, walk: null, busy: false,
};
state.site = state.sites[0];

// ---------------------------------------------------------------------------------------------
// Scene
// ---------------------------------------------------------------------------------------------
const viewport = $('#viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
viewport.append(renderer.domElement);
const labels = new CSS2DRenderer();
labels.setSize(window.innerWidth, window.innerHeight);
labels.domElement.className = 'label-layer';
viewport.append(labels.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0d1117);
const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 2000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.49;
scene.add(new THREE.HemisphereLight(0xdfe8f5, 0x1a1f27, 0.9));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(-30, 60, 40);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
scene.add(sun, sun.target);

const P = (x, y, h = 0) => new THREE.Vector3(x, h, -y);
const siteGroup = new THREE.Group(), layoutGroup = new THREE.Group();
scene.add(siteGroup, layoutGroup);
const pickables = [];

function clear(group) {
  for (const o of [...group.children]) {
    group.remove(o);
    o.traverse((c) => {
      if (c.isCSS2DObject) c.element.remove();
      c.geometry?.dispose?.();
      if (c.material) (Array.isArray(c.material) ? c.material : [c.material]).forEach((m) => { m.map?.dispose?.(); m.dispose?.(); });
    });
  }
}

function label(cls, html, pos) {
  const el = document.createElement('div');
  el.className = `lbl ${cls}`;
  el.innerHTML = html;
  const o = new CSS2DObject(el);
  o.position.copy(pos);
  return o;
}

/** Floor rectangles of a mask (row runs merged vertically). */
function maskRects(nx, ny, test) {
  const rows = [];
  for (let j = 0; j < ny; j++) {
    let i = 0;
    while (i < nx) {
      if (!test(j * nx + i)) { i++; continue; }
      const a = i;
      while (i < nx && test(j * nx + i)) i++;
      rows.push([a, j, i, j + 1]);
    }
  }
  const outR = [];
  for (const r of rows) {
    const prev = outR.find((o) => o[0] === r[0] && o[2] === r[2] && o[3] === r[1]);
    if (prev) prev[3] = r[3]; else outR.push([...r]);
  }
  return outR;
}

function rectMesh(r, y, material) {
  const [x0, y0, x1, y1] = r;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, y1 - y0), material);
  m.rotation.x = -Math.PI / 2;
  m.position.copy(P((x0 + x1) / 2, (y0 + y1) / 2, y));
  return m;
}

// D1-D4: the site — floor, imported mesh, entrance and exit
function renderSite() {
  clear(siteGroup);
  const s = state.site;
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x1d242e, roughness: 0.95 });
  for (const r of maskRects(s.nx, s.ny, (k) => s.mask[k])) {
    const m = rectMesh(r, 0, floorMat);
    m.receiveShadow = true;
    m.userData.ground = true;
    siteGroup.add(m);
  }
  // The 1 m grid, on the floor only.
  const grid = [];
  for (const [x0, y0, x1, y1] of maskRects(s.nx, s.ny, (k) => s.mask[k])) {
    for (let x = x0; x <= x1; x++) grid.push(x, 0.003, -y0, x, 0.003, -y1);
    for (let y = y0; y <= y1; y++) grid.push(x0, 0.003, -y, x1, 0.003, -y);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(grid, 3));
  siteGroup.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x232a35 })));
  if (s.mesh) {
    const pos = [];
    for (const [a, b, c] of s.mesh.triangles) for (const i of [a, b, c]) { const [x, y, z] = s.mesh.positions[i]; pos.push(x, z, -y); }
    const mg = new THREE.BufferGeometry();
    mg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    siteGroup.add(new THREE.Mesh(mg, new THREE.MeshBasicMaterial({ color: 0x8592a3, wireframe: true, transparent: true, opacity: 0.12 })));
  }
  for (const [cell, text] of [[s.entrance, 'IN'], [s.exit, 'OUT']]) {
    const [x, y] = [(cell % s.nx) + 0.5, Math.floor(cell / s.nx) + 0.5];
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.35, 0.8, 16), new THREE.MeshStandardMaterial({ color: 0x38d0ff, emissive: 0x0b3a48 }));
    cone.position.copy(P(x, y, 0.4));
    siteGroup.add(cone, label('door', text, P(x, y, 1.2)));
  }
  out('site-name').textContent = `${s.name} · ${s.nx} × ${s.ny} m`;
  const area = s.mask.reduce((a, b) => a + b, 0);
  out('site-facts').innerHTML = `<b>${esc(s.name)}</b> · ${area} m² of floor · ${s.nx} × ${s.ny} m · clear height <b>${s.height.toFixed(1)} m</b>${
    s.cuts.size ? ` · ${s.cuts.size} m of fixed wall (cut)` : ''} · source: ${esc(s.source)}`;
  renderSiteCards();
  frame();
}

function frame() {
  const s = state.site, cx = s.nx / 2, cy = s.ny / 2;
  // Step back further when the drawer leaves only part of the screen for the view.
  const drawer = $('#drawer'), w = window.innerWidth;
  const free = w > 900 && !drawer.classList.contains('collapsed') ? w - drawer.offsetWidth - 20 : w;
  const R = Math.max(s.nx, s.ny) * Math.min(1.8, Math.max(1, (w / Math.max(320, free)) * 0.85));
  controls.target.copy(P(cx, cy, 0));
  camera.position.copy(P(cx - R * 0.1, cy - R * 0.95, R * 0.85));
  sun.position.copy(P(cx - 30, cy - 40, 60));
  sun.target.position.copy(P(cx, cy, 0));
  const half = R * 0.8;
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, far: 300 });
  sun.shadow.camera.updateProjectionMatrix();
}

function renderSiteCards() {
  out('site-cards').innerHTML = state.sites.map((s, i) => {
    const sc = 64 / Math.max(s.nx, s.ny);
    const rects = maskRects(s.nx, s.ny, (k) => s.mask[k]).map(([x0, y0, x1, y1]) =>
      `<rect x="${x0 * sc}" y="${(s.ny - y1) * sc}" width="${(x1 - x0) * sc}" height="${(y1 - y0) * sc}"/>`).join('');
    const dot = (k, c) => `<circle cx="${((k % s.nx) + 0.5) * sc}" cy="${(s.ny - Math.floor(k / s.nx) - 0.5) * sc}" r="2.2" fill="${c}"/>`;
    return `<button class="site-card${s === state.site ? ' on' : ''}" data-site="${i}" aria-pressed="${s === state.site}">
      <svg viewBox="-2 -2 ${s.nx * sc + 4} ${s.ny * sc + 4}" preserveAspectRatio="xMidYMid meet" aria-hidden="true"><g fill="#3a4350">${rects}</g>${dot(s.entrance, '#38d0ff')}${dot(s.exit, '#ffb547')}</svg>
      <span class="nm">${esc(s.name)}</span><span class="dim">${s.nx} × ${s.ny} m · h ${s.height.toFixed(1)} m${s.source !== 'mock-up' ? ' · imported' : ''}</span></button>`;
  }).join('');
}

// D9-D17: the layout — gallery floors, walls, doors, pieces, labels, route
const pieceMeshes = new Map();
function renderLayout() {
  clear(layoutGroup);
  pickables.length = 0;
  pieceMeshes.clear();
  const L = state.layout;
  if (!L) { updateHeat(); renderStatus(); return; }
  const sectionIdx = new Map(state.program.sections.map((s, i) => [s.id, i]));
  for (const g of L.galleries) {
    const ci = sectionIdx.get(g.section);
    const color = ci < SECTION_COLORS.length ? SECTION_COLORS[ci] : OTHER_COLOR;
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: g.dedicated ? 0.3 : 0.17, depthWrite: false });
    for (const r of maskRects(L.site.nx, L.site.ny, (k) => L.cells[k] === g.index)) layoutGroup.add(rectMesh(r, 0.01, mat));
    const [x, y] = galleryLabelPoint(L, g.index);
    layoutGroup.add(label(`gal${g.dedicated ? ' ded' : ''}`, `${esc(g.id)} ${esc(g.name)}<small>${esc(g.sectionName)} · ${g.area} m²</small>`, P(x, y, 0.2)));
  }
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x9aa5b4, roughness: 0.8, transparent: true, opacity: 0.9 });
  const names = new Map(state.program.pieces.map((p) => [p.id, p]));
  for (const s of solids(L, state.placement)) {
    if (s.layer === 'A-FLOR') continue;
    const geo = new THREE.BufferGeometry();
    const pos = [];
    for (const f of s.faces) {
      const [a, b, c, d] = f.map((i) => s.vertices[i]);
      for (const v of [a, b, c, a, c, d]) pos.push(v[0], v[2], -v[1]);
    }
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    if (s.layer === 'A-WALL') {
      const m = new THREE.Mesh(geo, wallMat);
      m.castShadow = true; m.receiveShadow = true;
      layoutGroup.add(m);
    } else {
      const id = s.name.split(' ')[0];
      const p = state.placement.placed.find((x) => x.id === id);
      const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: PRIO_COLORS[p.priority], roughness: 0.5,
        emissive: p.priority >= 5 ? 0x24364d : 0x000000 }));
      m.castShadow = true;
      m.userData.piece = { ...p, name: names.get(id)?.name ?? id };
      pickables.push(m);
      pieceMeshes.set(id, m);
      layoutGroup.add(m);
      if (p.priority >= 4) layoutGroup.add(label('piece', `${esc(m.userData.piece.name)}`, P(p.x, p.y, p.h + 0.5)));
    }
  }
  // Narrative route
  const route = narrativeRoute(L);
  if (route.length > 1) {
    const geo = new THREE.BufferGeometry().setFromPoints(route.map(([x, y]) => P(x, y, 0.08)));
    const line = new THREE.Line(geo, new THREE.LineDashedMaterial({ color: 0xffb547, dashSize: 0.6, gapSize: 0.35 }));
    line.computeLineDistances();
    layoutGroup.add(line);
  }
  updateHeat();
  renderStatus();
}

// D17: heatmaps of where visitors looked and walked
let heatMesh = null;
function updateHeat() {
  if (heatMesh) { siteGroup.remove(heatMesh); heatMesh.geometry.dispose(); heatMesh.material.map.dispose(); heatMesh.material.dispose(); heatMesh = null; }
  document.querySelectorAll('[data-heat]').forEach((b) => b.classList.toggle('on', b.dataset.heat === state.heat));
  const ev = state.evaluation;
  if (state.heat === 'none' || !ev) return;
  const data = state.heat === 'seen' ? ev.seenHeat : ev.walkHeat;
  const nx = ev.heatNx, ny = ev.heatNy;
  let max = 0;
  for (const v of data) max = Math.max(max, v);
  const px = new Uint8Array(nx * ny * 4);
  const [r, g, b] = [217, 89, 38];   // dataviz slot 2 (orange): the second sequential context
  for (let k = 0; k < nx * ny; k++) {
    const v = max ? Math.sqrt(data[k] / max) : 0;
    px.set([r, g, b, Math.round(v * 200)], k * 4);
  }
  const tex = new THREE.DataTexture(px, nx, ny, THREE.RGBAFormat);
  tex.needsUpdate = true;
  tex.magFilter = THREE.LinearFilter;
  heatMesh = new THREE.Mesh(new THREE.PlaneGeometry(nx / 2, ny / 2), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  heatMesh.rotation.x = -Math.PI / 2;
  heatMesh.position.copy(P(nx / 4, ny / 4, 0.03));
  heatMesh.renderOrder = 2;
  siteGroup.add(heatMesh);
}

// ---------------------------------------------------------------------------------------------
// D5-D8: program editing
// ---------------------------------------------------------------------------------------------
function normalize() {
  state.program = normalizeProgram(state.programInput, { mode: input('fill-mode').value, seed: Number(input('fill-seed').value) || 1 });
}

function renderProgram() {
  normalize();
  const pi = state.programInput, pn = state.program;
  input('title').value = pi.title ?? '';
  input('narrative').checked = pi.narrative !== false;
  out('sections').innerHTML = (pi.sections ?? []).map((s, i) => `<li><input value="${esc(s.name)}" data-sec="${i}" aria-label="Section ${i + 1} name">
    <button data-sec-up="${i}" title="Earlier" aria-label="Move earlier">↑</button><button data-sec-down="${i}" title="Later" aria-label="Move later">↓</button><button data-sec-del="${i}" title="Remove" aria-label="Remove section">×</button></li>`).join('');
  const secOpts = (cur) => pn.sections.map((s) => `<option value="${esc(s.id)}"${s.id === cur ? ' selected' : ''}>${esc(s.name)}</option>`).join('');
  const kindOpts = (cur) => Object.keys(KINDS).map((k) => `<option${k === cur ? ' selected' : ''}>${k}</option>`).join('');
  out('pieces').innerHTML = `<thead><tr><th>Name</th><th>Kind</th><th>W</th><th>D</th><th>H</th><th>Prio</th><th>Section</th><th></th></tr></thead><tbody>${
    (pi.pieces ?? []).map((p, i) => {
      const n = pn.pieces[i];
      const num = (key) => `<input class="num" type="number" step="0.05" min="0.01" data-pc="${i}" data-key="${key}" value="${p[key] ?? ''}" placeholder="${n[key]}" aria-label="${key} of ${esc(n.name)}"${n.filled.includes(key) ? ` title="filled in: ${n[key]} m"` : ''}>`;
      return `<tr><td><input class="name" data-pc="${i}" data-key="name" value="${esc(p.name ?? '')}" placeholder="${esc(n.id)}" aria-label="Name"></td>
        <td><select data-pc="${i}" data-key="kind" aria-label="Kind">${kindOpts(n.kind)}</select></td>
        <td>${num('w')}</td><td>${num('d')}</td><td>${num('h')}</td>
        <td><select data-pc="${i}" data-key="priority" aria-label="Priority" class="p${n.priority}">${[1, 2, 3, 4, 5].map((v) => `<option${v === n.priority ? ' selected' : ''}>${v}</option>`).join('')}</select></td>
        <td><select data-pc="${i}" data-key="section" aria-label="Section">${secOpts(n.section)}</select></td>
        <td><button class="x" data-pc-del="${i}" title="Remove" aria-label="Remove piece">×</button></td></tr>`;
    }).join('')}</tbody>`;
}

function programChanged() {
  normalize();
  stale('The program changed: emerge again to update the layout.');
}

function stale(msg) {
  if (state.layout) out('emerge-msg').innerHTML = `<span class="warn">${esc(msg)}</span>`;
}

// ---------------------------------------------------------------------------------------------
// D9-D17: emerge, results
// ---------------------------------------------------------------------------------------------
function quickLayout() {
  normalize();
  const gals = galleriesFor(state.program);
  const seed = Number(input('seed').value) || 1;
  const cells = grow(state.site, gals, { seed, narrative: state.program.narrative });
  const lp = layoutAndPlace(state.site, state.program, gals, cells, { seed });
  state.layout = lp.layout;
  state.placement = lp.placement;
  state.result = null; state.evaluation = null; state.history = null;
  out('emerge-msg').innerHTML = `<span class="ok">Laid out ${state.layout.galleries.length} galleries without evaluation.</span>${warnings()}`;
  out('score').innerHTML = '';
  out('pieces-result').innerHTML = ''; renderGalleries();
  renderLayout();
}

function warnings() {
  const w = [];
  if (state.layout?.missing.length) w.push(`${state.layout.missing.length} narrative link(s) could not be made`);
  if (state.placement?.unplaced.length) w.push(`unplaced: ${state.placement.unplaced.join(', ')}`);
  const need = galleriesFor(state.program).reduce((a, g) => a + g.target, 0), have = state.site.mask.reduce((a, b) => a + b, 0);
  if (need > have) w.push(`the program asks for ${need.toFixed(0)} m², the site has ${have} m²`);
  return w.length ? `<br><span class="warn">${esc(w.join(' · '))}</span>` : '';
}

let worker = null;
function emergeLayout() {
  if (state.busy) return;
  normalize();
  stopWalk();
  state.busy = true;
  const bar = out('progress');
  bar.hidden = false; bar.firstElementChild.style.width = '0%';
  out('emerge-msg').textContent = 'Growing galleries and walking visitors through them…';
  const s = state.site;
  worker?.terminate();
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const rounds = Math.max(1, Math.min(12, Number(input('rounds').value) || 4));
  const visitors = Math.max(2, Math.min(20, Number(input('visitors').value) || 6));
  const seed = Number(input('seed').value) || 1;
  const t0 = performance.now();
  const lines = [];
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'progress') bar.firstElementChild.style.width = `${Math.round(m.f * 100)}%`;
    else if (m.type === 'round') { lines.push(`round ${m.round + 1}: ${m.score.toFixed(1)} (best ${m.best.toFixed(1)})`); out('emerge-msg').textContent = lines.join(' · '); }
    else if (m.type === 'error') { state.busy = false; bar.hidden = true; out('emerge-msg').innerHTML = `<span class="no">Failed: ${esc(m.message)}</span>`; }
    else if (m.type === 'done') {
      state.busy = false; bar.hidden = true;
      const b = m.best;
      state.layout = { site: s, program: state.program, cells: Int16Array.from(b.cells), doors: b.doors, missing: b.missing, galleries: b.galleries };
      state.placement = b.placement;
      state.result = b.result;
      state.evaluation = b.evaluation;
      state.history = m.history;
      state.bestRound = b.round;
      out('emerge-msg').innerHTML = `<span class="ok">Done in ${((performance.now() - t0) / 1000).toFixed(1)} s: best of ${1 + 3 * (rounds - 1)} layouts (round ${b.round + 1}).</span>${warnings()}`;
      renderLayout(); renderResults();
    }
  };
  worker.postMessage({ site: { name: s.name, nx: s.nx, ny: s.ny, mask: Array.from(s.mask), height: s.height, entrance: s.entrance, exit: s.exit, cuts: [...s.cuts], source: s.source },
    program: state.program, opts: { rounds, visitors, seed } });
}

function renderResults() {
  const r = state.result;
  if (!r) return;
  const pen = Object.entries(r.penalties).filter(([, v]) => v > 0.01);
  out('score').innerHTML = `<div class="score-big">${r.total.toFixed(1)}<small>score (D16) · perception ${r.base.toFixed(1)}${pen.length ? ` − ${pen.map(([k, v]) => `${k} ${v.toFixed(1)}`).join(' − ')}` : ''}</small></div>
    <div class="score-hist">${(state.history ?? []).map((h) => `<span>round ${h.round + 1}: <b>${h.score.toFixed(1)}</b>${h.candidates.length > 1 ? ` (tried ${h.candidates.map((c) => c.toFixed(0)).join(', ')})` : ''}</span>`).join('')}</div>
    <div class="pen">Visitors' first run took ${(state.evaluation.meanRun1 / 60).toFixed(1)} min on average${state.evaluation.trapped ? ` · <span class="bad">${state.evaluation.trapped} trapped</span>` : ''}${state.evaluation.narrativeViolations ? ` · <span class="bad">${state.evaluation.narrativeViolations.toFixed(1)} narrative inversions per visitor</span>` : ''}.</div>`;
  const names = new Map(state.program.pieces.map((p) => [p.id, p.name]));
  const rows = [...r.rows].sort((a, b) => b.priority - a.priority || b.perception - a.perception);
  out('pieces-result').innerHTML = `<table class="res"><thead><tr><th>Piece</th><th>Prio</th><th>Perception <span class="rel">vs expected</span></th><th class="num">View s</th><th class="num">Interest</th><th class="num">Memory</th></tr></thead><tbody>${
    rows.map((x) => `<tr data-piece="${esc(x.id)}"><td>${esc(names.get(x.id) ?? x.id)}</td><td><span class="prio-dot p${x.priority}"></span>${x.priority}</td>
      <td>${x.unplaced ? '<span class="no">unplaced</span>' : `<div class="bar2" title="${x.perception.toFixed(2)} of ${x.expected.toFixed(2)}"><i style="width:${Math.min(100, x.perception * 100)}%"></i><b style="left:${x.expected * 100}%"></b></div>`}</td>
      <td class="num">${x.viewTime?.toFixed(1) ?? '—'}</td><td class="num">${x.interest !== undefined ? Math.round(x.interest * 100) + '%' : '—'}</td><td class="num">${x.memory?.toFixed(2) ?? '—'}</td></tr>`).join('')}</tbody></table>`;
  renderGalleries();
}

function renderGalleries() {
  const L = state.layout;
  if (!L) { out('galleries-result').innerHTML = ''; return; }
  const ev = state.evaluation;
  out('galleries-result').innerHTML = `<table class="res"><thead><tr><th>Gallery</th><th>Section</th><th class="num">m²</th><th class="num">Prio</th>${ev ? '<th class="num">Memory</th>' : ''}</tr></thead><tbody>${
    L.galleries.map((g) => `<tr><td>${esc(g.id)} ${esc(g.name)}${g.dedicated ? ' ★' : ''}</td><td>${esc(g.sectionName)}</td><td class="num">${g.area}</td><td class="num">${g.priority}</td>${
      ev ? `<td class="num">${ev.galleryMemory[g.index].toFixed(2)}</td>` : ''}</tr>`).join('')}</tbody></table>`;
}

function renderStatus() {
  const L = state.layout;
  const parts = [`${state.site.name}`, `${state.program.pieces.length} pieces in ${state.program.sections.length} sections${state.program.narrative ? ' (linear narrative)' : ''}`];
  if (L) parts.push(`${L.galleries.length} galleries, ${L.doors.length} doors`);
  if (state.result) parts.push(`score ${state.result.total.toFixed(1)}`);
  if (state.walk) {
    const s = state.walk.crowd.summary();
    parts.push(`${s.visitors} visitors · ${s.staff} staff · ${s.stopped} stopped · ${s.calls} artwork call${s.calls === 1 ? '' : 's'} · ${s.screensOn}/${s.screens} screens on · ${s.exploring} exploring, ${s.onRoute} on a route${state.walk.paused ? ' · paused' : ''}`);
  }
  out('status').innerHTML = parts.map(esc).join('<span class="sep">·</span>');
  out('export-hint').textContent = L ? `Exports the ${L.galleries.length} galleries of the current layout, with walls ${state.site.height.toFixed(1)} m high.` : 'Emerge or lay out galleries first.';
}

// D17, D29: the crowd walking the layout live, with every agent behaviour of the simulation
function startWalk() {
  if (!state.layout) return;
  stopWalk();
  state.walk = new LiveView({ scene, layout: state.layout, placement: state.placement, pieceMeshes,
    visitors: Math.max(1, Math.min(60, Number(input('walk-n').value) || 10)), windowsEl: $('#windows') });
  state.walk.conesForAll = input('cones-all').checked;
  state.walk.linesForAll = input('lines-all').checked;
  state.walk.speed = state.walkSpeed ?? 1;
  state.logShown = 0;
  out('log').innerHTML = '';
  $('[data-act="walk"]').textContent = '■ Stop';
}
function stopWalk() {
  state.walk?.dispose();
  state.walk = null;
  const b = $('[data-act="walk"]');
  if (b) b.textContent = '▶ Walk visitors';
  renderStatus();
}

/** The global log of the walking agents (M12 categories). */
function renderLog() {
  const w = state.walk;
  if (!w) return;
  const log = w.crowd.log, ol = out('log');
  let from = state.logShown ?? 0;
  if (from > log.length) { from = 0; ol.innerHTML = ''; }
  for (let i = Math.max(from, log.length - 200); i < log.length; i++) {
    const e = log[i], li = document.createElement('li');
    li.className = `${e.type} cat-${LOG_CATEGORY[e.type] ?? 'rules'}`;
    li.innerHTML = `<time>${e.t.toFixed(1)}s</time>${esc(e.text)}`;
    ol.prepend(li);
  }
  while (ol.children.length > 300) ol.lastChild.remove();
  state.logShown = log.length;
}
let uiClock = 0;
function updateWalk(dt) {
  const w = state.walk;
  if (!w) return;
  w.update(dt);
  uiClock += dt;
  if (uiClock > 0.25) { uiClock = 0; w.uiTick(); renderLog(); renderStatus(); }
}

// ---------------------------------------------------------------------------------------------
// D18-D20: exports
// ---------------------------------------------------------------------------------------------
function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const fileBase = () => `${(state.program.title || 'exhibition').replace(/[^\w-]+/g, '_')}_${state.site.name.replace(/[^\w-]+/g, '_')}`;
let rhinoPromise = null;
const loadRhino = () => (rhinoPromise ??= import(RHINO_URL).then((m) => m.default()));

async function exportAs(kind) {
  if (!state.layout) { out('export-msg').innerHTML = '<span class="no">Emerge or lay out galleries first.</span>'; return; }
  const msg = out('export-msg');
  try {
    if (kind === 'obj') { download(`${fileBase()}.obj`, exportOBJ(state.layout, state.placement), 'model/obj'); msg.innerHTML = '<span class="ok">Saved the .obj.</span>'; }
    if (kind === 'dxf') { download(`${fileBase()}.dxf`, exportDXF(state.layout, state.placement), 'application/dxf'); msg.innerHTML = '<span class="ok">Saved the .dxf.</span>'; }
    if (kind === '3dm') {
      msg.textContent = 'Loading rhino3dm…';
      const rhino = await loadRhino();
      download(`${fileBase()}.3dm`, export3dm(state.layout, state.placement, rhino), 'application/octet-stream');
      msg.innerHTML = '<span class="ok">Saved the .3dm.</span>';
    }
  } catch (err) {
    msg.innerHTML = `<span class="no">Export failed: ${esc(err.message ?? err)}</span>`;
  }
}

function renderLayers() {
  const ACI = { 1: '#ff0000', 2: '#ffff00', 3: '#00ff00', 4: '#00ffff', 6: '#ff00ff', 7: '#ffffff', 8: '#808080' };
  out('layers').innerHTML = [...LAYERS, ['A-FLOR', 8, 'Floor slabs (3D only)']].map(([n, c, d]) =>
    `<tr><td>${n}</td><td><span class="aci" style="background:${ACI[c]}"></span> ${c}</td><td>${esc(d)}</td></tr>`).join('');
}

// ---------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------
function setSite(site) {
  stopWalk();
  state.site = site;
  state.layout = null; state.placement = null; state.result = null; state.evaluation = null;
  out('score').innerHTML = ''; out('pieces-result').innerHTML = ''; out('galleries-result').innerHTML = '';
  out('emerge-msg').textContent = '';
  renderSite(); renderLayout();
}

function setTab(name) {
  document.querySelectorAll('.drawer-tabs [role="tab"]').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
  document.querySelectorAll('.pane').forEach((p) => { p.hidden = p.dataset.pane !== name; });
  $('#drawer').classList.remove('collapsed');
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('button, [data-site]');
  if (!t) return;
  if (t.dataset.winClose) return state.walk?.closeWindow(t.dataset.winClose);
  if (t.dataset.tab) return setTab(t.dataset.tab);
  if (t.dataset.site) return setSite(state.sites[Number(t.dataset.site)]);
  if (t.dataset.heat) { state.heat = t.dataset.heat; return updateHeat(); }
  const pi = state.programInput;
  if (t.dataset.secUp || t.dataset.secDown) {
    const i = Number(t.dataset.secUp ?? t.dataset.secDown), j = t.dataset.secUp ? i - 1 : i + 1;
    if (j >= 0 && j < pi.sections.length) [pi.sections[i], pi.sections[j]] = [pi.sections[j], pi.sections[i]];
    renderProgram(); return programChanged();
  }
  if (t.dataset.secDel) {
    if (pi.sections.length <= 1) return;
    const [gone] = pi.sections.splice(Number(t.dataset.secDel), 1);
    for (const p of pi.pieces) if (p.section === gone.id) p.section = pi.sections[0].id;
    renderProgram(); return programChanged();
  }
  if (t.dataset.pcDel) { pi.pieces.splice(Number(t.dataset.pcDel), 1); renderProgram(); return programChanged(); }
  switch (t.dataset.act) {
    case 'collapse': $('#drawer').classList.toggle('collapsed'); break;
    case 'pick-entrance': case 'pick-exit':
      state.picking = t.dataset.act === 'pick-entrance' ? 'entrance' : 'exit';
      out('pick-hint').innerHTML = `<span class="warn">Click a cell on the edge of the site for the ${state.picking}.</span>`;
      break;
    case 'add-section': {
      let n = pi.sections.length + 1;
      while (pi.sections.some((s) => s.id === `S${n}`)) n++;
      pi.sections.push({ id: `S${n}`, name: `Section ${n}` });
      renderProgram(); programChanged(); break;
    }
    case 'add-piece': {
      let n = pi.pieces.length + 1;
      while (pi.pieces.some((p) => p.id === `P${n}`)) n++;
      pi.pieces.push({ id: `P${n}`, name: `New piece ${n}`, kind: 'painting', section: pi.sections.at(-1)?.id });
      renderProgram(); programChanged(); break;
    }
    case 'demo-program': state.programInput = demoProgram(); renderProgram(); programChanged(); break;
    case 'save-program': download(`${fileBase()}_program.json`, JSON.stringify(state.programInput, null, 2), 'application/json'); break;
    case 'emerge': emergeLayout(); break;
    case 'quick': stopWalk(); quickLayout(); break;
    case 'walk': if (state.walk) stopWalk(); else startWalk(); break;
    case 'walk-add-visitor': if (!state.walk) startWalk(); state.walk.addVisitor(); break;
    case 'walk-add-staff': if (!state.walk) startWalk(); state.walk.addStaff(); break;
    case 'walk-pause': if (state.walk) { state.walk.paused = !state.walk.paused; t.textContent = state.walk.paused ? '▶' : '⏸'; t.classList.toggle('on', state.walk.paused); } break;
    case 'walk-speed':
      state.walkSpeed = (state.walkSpeed ?? 1) >= 4 ? 1 : (state.walkSpeed ?? 1) * 2;
      t.textContent = `×${state.walkSpeed}`; t.classList.toggle('on', state.walkSpeed > 1);
      if (state.walk) state.walk.speed = state.walkSpeed;
      break;
    case 'export-obj': exportAs('obj'); break;
    case 'export-3dm': exportAs('3dm'); break;
    case 'export-dxf': exportAs('dxf'); break;
    default: break;
  }
});

document.addEventListener('change', async (e) => {
  const t = e.target;
  const pi = state.programInput;
  if (t.dataset.sec !== undefined) { pi.sections[Number(t.dataset.sec)].name = t.value; renderProgram(); return programChanged(); }
  if (t.dataset.pc !== undefined) {
    const p = pi.pieces[Number(t.dataset.pc)], key = t.dataset.key;
    if (['w', 'd', 'h'].includes(key)) p[key] = t.value === '' ? null : Number(t.value);
    else if (key === 'priority') p.priority = Number(t.value);
    else p[key] = t.value;
    renderProgram(); return programChanged();
  }
  if (t === input('title')) { pi.title = t.value; return renderStatus(); }
  if (t === input('cones-all')) { if (state.walk) state.walk.conesForAll = t.checked; return; }
  if (t === input('lines-all')) { if (state.walk) state.walk.linesForAll = t.checked; return; }
  if (t.dataset.logFilter) { out('log').classList.toggle(`hide-${t.dataset.logFilter}`, !t.checked); return; }
  if (t === input('narrative')) { pi.narrative = t.checked; return programChanged(); }
  if (t === input('fill-mode') || t === input('fill-seed')) { renderProgram(); return programChanged(); }
  if (t === input('program-file') && t.files[0]) {
    try {
      const data = JSON.parse(await t.files[0].text());
      if (!Array.isArray(data.pieces)) throw new Error('no "pieces" list');
      state.programInput = data; renderProgram(); programChanged();
    } catch (err) { out('emerge-msg').innerHTML = `<span class="no">Could not read the program: ${esc(err.message)}</span>`; }
    t.value = '';
  }
  if (t === input('model') && t.files[0]) {
    const file = t.files[0], msg = out('import-msg');
    msg.className = 'msg'; msg.textContent = `Reading ${file.name}…`;
    try {
      let model;
      if (/\.3dm$/i.test(file.name)) { const rhino = await loadRhino(); model = parse3dm(await file.arrayBuffer(), rhino); }
      else model = parseOBJ(await file.text());
      const site = siteFromModel(model, { up: input('up').value, unit: input('unit').value, name: file.name });
      state.sites = [...state.sites.filter((s) => s.source === 'mock-up'), site];
      setSite(site);
      msg.className = 'msg ok';
      msg.textContent = `Imported ${file.name}: ${site.nx} × ${site.ny} m, ${site.mask.reduce((a, b) => a + b, 0)} m² of floor. Check the entrance and exit.`;
    } catch (err) {
      msg.className = 'msg err';
      msg.textContent = `Could not import ${file.name}: ${err.message ?? err}`;
    }
    t.value = '';
  }
});

// Picking the entrance/exit, and hover tips on pieces
const raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
function ray(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
}
let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
  ray(e);
  if (state.walk && !state.picking) {   // M11: click an agent to open its window
    const id = state.walk.pick(raycaster);
    if (id) { state.walk.openWindow(id); state.walk.uiTick(); }
    return;
  }
  if (!state.picking) return;
  const hit = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(ground, hit)) return;
  const s = state.site, i = Math.floor(hit.x), j = Math.floor(-hit.z);
  const k = j * s.nx + i;
  if (i < 0 || j < 0 || i >= s.nx || j >= s.ny || !boundaryCells(s).includes(k)) {
    out('pick-hint').innerHTML = '<span class="no">That is not on the edge of the site; try again.</span>';
    return;
  }
  s[state.picking] = k;
  out('pick-hint').textContent = `The ${state.picking} moved. Emerge again to use it.`;
  state.picking = null;
  setSite(s);
});
const tip = $('#hover-tip');
renderer.domElement.addEventListener('pointermove', (e) => {
  ray(e);
  const hit = raycaster.intersectObjects(pickables)[0];
  if (!hit) { tip.style.display = 'none'; return; }
  const p = hit.object.userData.piece;
  const row = state.result?.rows.find((x) => x.id === p.id);
  tip.innerHTML = `<b>${esc(p.name)}</b> · ${esc(p.kind)} · ${p.w.toFixed(2)} × ${p.d.toFixed(2)} × ${p.h.toFixed(2)} m · priority ${p.priority}${
    row ? `<br>perception ${row.perception.toFixed(2)} (expected ${row.expected.toFixed(2)}) · seen ${row.viewTime.toFixed(1)} s · interest ${Math.round(row.interest * 100)}%` : ''}`;
  tip.style.display = 'block';
  tip.style.left = `${e.clientX + 14}px`;
  tip.style.top = `${e.clientY + 14}px`;
});

/** Centre the view in the space the drawer leaves free (wide screens only). */
function fitView() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  const drawer = $('#drawer');
  const shift = w > 900 && !drawer.classList.contains('collapsed') ? (drawer.offsetWidth + 20) / 2 : 0;
  if (shift) camera.setViewOffset(w, h, shift, 0, w, h); else camera.clearViewOffset();
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  labels.setSize(w, h);
}
window.addEventListener('resize', fitView);
window.addEventListener('keydown', (e) => {
  if (e.target.closest('input:not([type=checkbox]):not([type=radio]), select, textarea')) return;
  if (e.key === 'Escape' && state.walk?.wins.length) state.walk.closeWindow(state.walk.wins.at(-1).id);
  if (e.key === ' ' && state.walk) { e.preventDefault(); $('[data-act="walk-pause"]').click(); }
});
new ResizeObserver(fitView).observe($('#drawer'));

// ---------------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------------
renderProgram();
renderLayers();
fitView();
renderSite();
quickLayout();
const clock = new THREE.Clock();
(function loop() {
  requestAnimationFrame(loop);
  const dt = clock.getDelta();
  updateWalk(dt);
  controls.update();
  renderer.render(scene, camera);
  labels.render(scene, camera);
})();

// Read-only handle for tests and the console.
window.designer = {
  state, setSite, quickLayout, emergeLayout, exportOBJ: () => exportOBJ(state.layout, state.placement),
  exportDXF: () => exportDXF(state.layout, state.placement), export3dm: async () => export3dm(state.layout, state.placement, await loadRhino()),
  walk: () => state.walk, crowd: () => state.walk?.crowd, makeSite,
  /** Screen pixel of plan point (x, y) at height h, e.g. to click it from a test. */
  screenOf(x, y, h = 0) {
    const v = P(x, y, h).project(camera), r = renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  },
};
