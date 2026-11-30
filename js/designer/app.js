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
import { solids, pieceSolid, galleryLabelPoint, narrativeRoute, siteOutline, wallPieces, wallRect } from './geometry.js';
import { exportOBJ } from './export-obj.js';
import { exportDXF, LAYERS, doorSwings } from './export-dxf.js';
import { export3dm } from './export-3dm.js';
import { layoutAndPlace } from './emerge.js';
import { LiveView, LOG_CATEGORY } from './live.js';
import { SCREEN_RADIUS } from './crowd.js';
import { PERSONAL_SPACE_M } from '../proximity.js';
import { arcThrough, footprintPolygon, freeWallMesh, offsetOutline, pieceModel, polygonArea, polylineLength } from './shapes.js';
import { FREE_T, GESTURES, WALL_KIND_TEXT, transformWall, wallCentre, wallIssues } from './freewalls.js';
import { ISSUE_TEXT, galleryAt, movePiece, pieceIssues, scalePiece, withPiece } from './edit.js';
import { label as measureLabel, snapToGrid, snapToPoints, summary as measureSummary } from './measure.js';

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
  // D32-D35: views, layers, snapping, selection, measurements, undo
  view: 'persp', orthoH: 20, ppm: 20,
  layers: null, snapOn: true, snapEnds: true, grid: 0.5,
  selected: null, drag: null, tool: null, draft: null, hover: null, measures: [],
  undo: [], redo: [], modelFor: null,
  mode: 'move', selWall: null, gestures: { ...GESTURES },   // D36-D37
};
const BLOCKING = ['outside', 'overlap'];   // D32: a move with these issues is not allowed; 'passage' only warns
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
// D33: a perspective camera and an orthographic one (plan and axonometric views)
const perspCam = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 2000);
const orthoCam = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 4000);
let cam = perspCam;
const controls = new OrbitControls(perspCam, renderer.domElement);
controls.enableDamping = true;
controls.screenSpacePanning = true;
controls.maxPolarAngle = Math.PI * 0.49;
scene.add(new THREE.HemisphereLight(0xdfe8f5, 0x1a1f27, 0.9));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(-30, 60, 40);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.03;
scene.add(sun, sun.target);

const P = (x, y, h = 0) => new THREE.Vector3(x, h, -y);
const siteGroup = new THREE.Group();
scene.add(siteGroup);
const pickables = [];

// D33: layers, as in a CAD program. Each has its own group; CSS2D labels are hidden by class.
const LAYER_DEFS = [
  ['floors', 'Gallery floors'], ['walls', 'Walls'], ['doors', 'Doors and swings'], ['exhibits', 'Exhibits'],
  ['labels', 'Gallery labels'], ['route', 'Narrative route'], ['guard', 'Guard rings (1 m)'], ['screens', 'Screen ranges (2.5 m)'],
  ['dims', 'Measurements'], ['grid', 'Grid on the floor (1 m)'], ['backdrop', 'Backdrop grid'], ['model', 'Imported building model'], ['agents', 'Agents'],
  ['section', 'Section cut at 1.2 m'],
];
state.layers = Object.fromEntries(LAYER_DEFS.map(([k]) => [k, k !== 'section']));
const groups = Object.fromEntries(LAYER_DEFS.filter(([k]) => !['agents', 'section'].includes(k)).map(([k]) => [k, new THREE.Group()]));
for (const g of Object.values(groups)) scene.add(g);
const LAYOUT_GROUPS = ['floors', 'walls', 'doors', 'exhibits', 'labels', 'route', 'guard', 'screens'];
const cutPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1.2);   // keeps what is below 1.2 m

// D37: a faint backdrop grid beyond the building (1 m and 5 m lines, fading with distance)
const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.ShaderMaterial({
  transparent: true, depthWrite: false,
  uniforms: { uCentre: { value: new THREE.Vector3() }, uRadius: { value: 80 }, uColor: { value: new THREE.Color(0x8592a3) } },
  vertexShader: 'varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
  fragmentShader: `
    uniform vec3 uCentre; uniform float uRadius; uniform vec3 uColor; varying vec3 vW;
    float line(float size) { vec2 c = vW.xz / size; vec2 g = abs(fract(c - 0.5) - 0.5) / fwidth(c); return 1.0 - min(min(g.x, g.y), 1.0); }
    void main() {
      float fade = 1.0 - smoothstep(uRadius * 0.35, uRadius, distance(vW.xz, uCentre.xz));
      float a = (line(1.0) * 0.07 + line(5.0) * 0.16) * fade;
      if (a < 0.004) discard;
      gl_FragColor = vec4(uColor, a);
    }`,
}));
backdrop.rotation.x = -Math.PI / 2;
backdrop.position.y = -0.02;
backdrop.renderOrder = -1;
groups.backdrop.add(backdrop);

function applyLayers() {
  for (const [k, g] of Object.entries(groups)) g.visible = state.layers[k];
  for (const [k] of LAYER_DEFS) labels.domElement.classList.toggle(`off-${k}`, !state.layers[k]);
  if (state.walk) state.walk.group.visible = state.layers.agents;
  renderer.clippingPlanes = state.layers.section ? [cutPlane] : [];
  wallMat.side = state.layers.section ? THREE.DoubleSide : THREE.FrontSide;   // cut walls show their inside
  wallMat.needsUpdate = true;
  document.querySelectorAll('[data-layer]').forEach((b) => {
    const on = state.layers[b.dataset.layer];
    b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on));
  });
}
function renderLayersMenu() {
  out('layers-menu').innerHTML = LAYER_DEFS.map(([k, name], i) => `${k === 'section' ? '<hr>' : ''}<button role="menuitemcheckbox" data-layer="${k}" aria-checked="true">${esc(name)}</button>`).join('');
  applyLayers();
}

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
  clear(groups.grid); clear(groups.model);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(grid, 3));
  groups.grid.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x232a35 })));
  if (s.mesh) {
    const pos = [];
    for (const [a, b, c] of s.mesh.triangles) for (const i of [a, b, c]) { const [x, y, z] = s.mesh.positions[i]; pos.push(x, z, -y); }
    const mg = new THREE.BufferGeometry();
    mg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    groups.model.add(new THREE.Mesh(mg, new THREE.MeshBasicMaterial({ color: 0x8592a3, wireframe: true, transparent: true, opacity: 0.12 })));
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
  zoomExtents();
}

/** The panels at the sides of the view (wide screens only): the tool palette left, the drawer right. */
function sidePanels() {
  const drawer = $('#drawer'), w = window.innerWidth;
  if (w <= 900) return { left: 0, right: 0 };
  return { left: 56, right: drawer.classList.contains('collapsed') ? 0 : drawer.offsetWidth + 20 };
}
/** The width of the view the side panels leave free. */
function freeWidth() {
  const { left, right } = sidePanels();
  return window.innerWidth - left - right;
}

/** D33: zoom extents — the whole site in view, from the current view's direction. */
function zoomExtents() {
  const s = state.site, cx = s.nx / 2, cy = s.ny / 2;
  const w = window.innerWidth, h = window.innerHeight, free = freeWidth();
  controls.target.copy(P(cx, cy, 0));
  if (state.view === 'persp') {
    // Step back further when the drawer leaves only part of the screen for the view.
    const R = Math.max(s.nx, s.ny) * Math.min(1.8, Math.max(1, (w / Math.max(320, free)) * 0.85));
    perspCam.position.copy(P(cx - R * 0.1, cy - R * 0.95, R * 0.85));
  } else {
    const dist = Math.max(s.nx, s.ny) * 2 + 30;
    const dir = state.view === 'plan' ? new THREE.Vector3(0, 1, 1e-4) : new THREE.Vector3(-1, 1.15, 1);
    orthoCam.position.copy(controls.target).addScaledVector(dir.normalize(), dist);
    orthoCam.zoom = 1;
    const ext = state.view === 'plan' ? [s.nx / 2, s.ny / 2] : [Math.hypot(s.nx, s.ny) / 2, Math.hypot(s.nx, s.ny) * 0.36];
    state.orthoH = Math.max(ext[1], ext[0] / (Math.max(320, free) / h)) * 1.15 + 1;
  }
  fitView();
  controls.update();
  backdrop.material.uniforms.uCentre.value.copy(P(cx, cy, 0));
  backdrop.material.uniforms.uRadius.value = Math.max(s.nx, s.ny) * 2.2 + 20;
  sun.position.copy(P(cx - 30, cy - 40, 60));
  sun.target.position.copy(P(cx, cy, 0));
  const half = Math.max(s.nx, s.ny) * 0.9;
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

// D9-D17: the layout — gallery floors, walls, doors, pieces, labels, route — on their layers (D33)
const pieceMeshes = new Map();     // id → piece mesh
const pieceObjs = new Map();       // id → { mesh, label, ring, range }
const screenRings = new Map();     // id → its 2.5 m range (D34)
const wallMat = new THREE.MeshStandardMaterial({ color: 0x9aa5b4, roughness: 0.8, transparent: true, opacity: 0.9 });
const loopLine = (pts, h, material) => {
  const l = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts.map(([x, y]) => P(x, y, h))), material);
  if (material.isLineDashedMaterial) l.computeLineDistances();
  return l;
};
const circlePts = ([cx, cy], r, n = 48) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos((i / n) * 2 * Math.PI), cy + r * Math.sin((i / n) * 2 * Math.PI)]);

function solidGeometry(sol) {
  const geo = new THREE.BufferGeometry(), pos = [];
  for (const f of sol.faces) {
    const [a, b, c, d] = f.map((i) => sol.vertices[i]);
    for (const v of (d ? [a, b, c, a, c, d] : [a, b, c])) pos.push(v[0], v[2], -v[1]);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

function renderLayout() {
  for (const k of LAYOUT_GROUPS) clear(groups[k]);
  pickables.length = 0;
  pieceMeshes.clear(); pieceObjs.clear(); screenRings.clear();
  snapCache = null;
  const L = state.layout;
  if (!L) { updateHeat(); renderStatus(); renderProps(); return; }
  const sectionIdx = new Map(state.program.sections.map((s, i) => [s.id, i]));
  const zoneOf = new Map();   // D39: cells cut by a straightened wall
  for (const z of L.smooth ?? []) for (const k of z.cells) zoneOf.set(k, z);
  const floorMats = [];
  for (const g of L.galleries) {
    const ci = sectionIdx.get(g.section);
    const color = ci < SECTION_COLORS.length ? SECTION_COLORS[ci] : OTHER_COLOR;
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: g.dedicated ? 0.3 : 0.17, depthWrite: false, side: THREE.DoubleSide });
    floorMats[g.index] = mat;
    for (const r of maskRects(L.site.nx, L.site.ny, (k) => L.cells[k] === g.index && !zoneOf.has(k))) groups.floors.add(rectMesh(r, 0.01, mat));
    const [x, y] = galleryLabelPoint(L, g.index);
    groups.labels.add(label(`gal ly-labels${g.dedicated ? ' ded' : ''}`, `${esc(g.id)} ${esc(g.name)}<small>${esc(g.sectionName)} · ${g.area} m²</small>`, P(x, y, 0.2)));
  }
  // D39: each cell by a straightened wall is split along it, each part coloured as the gallery on its side
  for (const [k, z] of zoneOf) {
    const i = k % L.site.nx, j = Math.floor(k / L.site.nx), sq = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
    const [[x0, y0], [x1, y1]] = z.line, f = ([x, y]) => (x1 - x0) * (y - y0) - (y1 - y0) * (x - x0);
    for (const [gi, sign] of [[z.a, z.sideA], [z.b, -z.sideA]]) {
      const poly = clipHalf(sq, (p) => sign * f(p));
      if (poly.length < 3) continue;
      const m = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(poly.map(([x, y]) => new THREE.Vector2(x, y)))), floorMats[gi]);
      m.rotation.x = -Math.PI / 2; m.position.y = 0.01;
      groups.floors.add(m);
    }
  }
  for (const sol of solids({ ...L, freeWalls: [] }, { placed: [] })) {
    if (sol.layer !== 'A-WALL') continue;
    const m = new THREE.Mesh(solidGeometry(sol), wallMat);
    m.castShadow = true; m.receiveShadow = true;
    groups.walls.add(m);
  }
  // Doors: leaves and swings on plan, as in the DXF (A-DOOR)
  const swing = [];
  const seg = (p, q, h = 0.03) => { const A = P(p[0], p[1], h), B = P(q[0], q[1], h); swing.push(A.x, A.y, A.z, B.x, B.y, B.z); };
  for (const d of doorSwings(L)) {
    seg(d.hinge, d.leaf);
    let a1 = d.a1;
    while (a1 < d.a0) a1 += 360;
    const n = 12;
    for (let i = 0; i < n; i++) {
      const t0 = ((d.a0 + ((a1 - d.a0) * i) / n) * Math.PI) / 180, t1 = ((d.a0 + ((a1 - d.a0) * (i + 1)) / n) * Math.PI) / 180;
      seg([d.hinge[0] + d.r * Math.cos(t0), d.hinge[1] + d.r * Math.sin(t0)], [d.hinge[0] + d.r * Math.cos(t1), d.hinge[1] + d.r * Math.sin(t1)]);
    }
  }
  const dg = new THREE.BufferGeometry();
  dg.setAttribute('position', new THREE.Float32BufferAttribute(swing, 3));
  groups.doors.add(new THREE.LineSegments(dg, new THREE.LineBasicMaterial({ color: 0x7fe0a0, transparent: true, opacity: 0.8 })));
  wallObjs.clear(); wallPickables.length = 0;
  for (const w of L.freeWalls ?? []) addWallObjs(w);
  for (const p of state.placement.placed) addPieceObjs(p);
  // Narrative route
  const route = narrativeRoute(L);
  if (route.length > 1) {
    const geo = new THREE.BufferGeometry().setFromPoints(route.map(([x, y]) => P(x, y, 0.08)));
    const line = new THREE.Line(geo, new THREE.LineDashedMaterial({ color: 0xffb547, dashSize: 0.6, gapSize: 0.35 }));
    line.computeLineDistances();
    groups.route.add(line);
  }
  updateHeat();
  renderStatus();
  renderProps();
}

/** The part of a convex polygon where f(p) >= 0 (one Sutherland-Hodgman pass). */
function clipHalf(poly, f) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], fa = f(a), fb = f(b);
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) { const t = fa / (fa - fb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  return out;
}

// D36: free walls (angled, curved, drawn): their own meshes, so they can be picked and edited
const wallObjs = new Map(), wallPickables = [];
const FREE_COLOR = { straight: 0x9aa5b4, rotunda: 0xc9b99a, splay: 0xb4bfcc, chamfer: 0xa8b3c1, drawn: 0xd0c4ad };
function addWallObjs(w) {
  const m = new THREE.Mesh(solidGeometry(freeWallMesh(w)), new THREE.MeshStandardMaterial({ color: FREE_COLOR[w.kind] ?? 0xb4bfcc, roughness: 0.8, transparent: true, opacity: 0.92 }));
  m.material.userData.own = 0x000000;
  m.castShadow = true; m.receiveShadow = true;
  m.userData.wall = w.id;
  groups.walls.add(m);
  wallObjs.set(w.id, m);
  wallPickables.push(m);
  if (w.id === state.selWall) m.material.emissive.setHex(0x1f6f9a);
}
function refreshWall(w) {
  const m = wallObjs.get(w.id);
  if (m) { groups.walls.remove(m); m.geometry.dispose(); m.material.dispose(); wallPickables.splice(wallPickables.indexOf(m), 1); wallObjs.delete(w.id); }
  if (w.pts) addWallObjs(w);
}
function tintWall(id, how) {
  const m = wallObjs.get(id);
  if (m) m.material.emissive.setHex({ selected: 0x1f6f9a, bad: 0x8a1c28, warn: 0x8a5a10 }[how] ?? 0x000000);
}
const wallById = (id) => state.layout?.freeWalls?.find((w) => w.id === id);

/** A piece's mesh, label, guard ring (1 m outside its footprint) and, for screens, its 2.5 m range. */
function addPieceObjs(p) {
  const name = state.program.pieces.find((x) => x.id === p.id)?.name ?? p.id;
  const m = new THREE.Mesh(solidGeometry(pieceSolid(p)), new THREE.MeshStandardMaterial({ color: PRIO_COLORS[p.priority], roughness: 0.5,
    emissive: p.priority >= 5 ? 0x24364d : 0x000000, side: p.model ? THREE.DoubleSide : THREE.FrontSide }));
  m.material.userData.own = m.material.emissive.getHex();
  m.castShadow = true;
  m.userData.piece = { ...p, name };
  pickables.push(m);
  pieceMeshes.set(p.id, m);
  groups.exhibits.add(m);
  const o = { mesh: m, label: null, ring: null, range: null };
  if (p.priority >= 4) { o.label = label('piece ly-exhibits', esc(name), P(p.x, p.y, p.h + 0.5)); groups.exhibits.add(o.label); }
  if (!p.wall) {
    o.ring = loopLine(offsetOutline(footprintPolygon(p), 1), 0.02, new THREE.LineBasicMaterial({ color: 0xff5d6c, transparent: true, opacity: 0.4 }));
    groups.guard.add(o.ring);
  }
  if (p.kind === 'screen') {
    o.range = loopLine(circlePts([p.x, p.y], SCREEN_RADIUS), 0.02, new THREE.LineDashedMaterial({ color: 0x7fb6ff, dashSize: 0.25, gapSize: 0.18, transparent: true, opacity: 0.35 }));
    groups.screens.add(o.range);
    screenRings.set(p.id, o.range);
  }
  pieceObjs.set(p.id, o);
  if (p.id === state.selected) tint(p.id, 'selected');
}

/** Replace one piece's objects (while it is dragged or edited). */
function refreshPiece(p) {
  const o = pieceObjs.get(p.id);
  if (o) {
    for (const obj of [o.mesh, o.label, o.ring, o.range]) {
      if (!obj) continue;
      obj.parent?.remove(obj);
      if (obj.isCSS2DObject) obj.element.remove();
      obj.geometry?.dispose?.(); obj.material?.dispose?.();
    }
    pickables.splice(pickables.indexOf(o.mesh), 1);
  }
  addPieceObjs(p);
}

/** Highlight a piece: selected (blue), not allowed (red), blocks a passage (amber), or none. */
function tint(id, how) {
  const m = pieceMeshes.get(id);
  if (!m) return;
  const c = { selected: 0x1f6f9a, bad: 0x8a1c28, warn: 0x8a5a10 }[how] ?? m.material.userData.own;
  m.material.emissive.setHex(c);
  const ring = pieceObjs.get(id)?.ring;
  if (ring) ring.material.opacity = how ? 0.9 : 0.4;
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
  out('pieces').innerHTML = `<thead><tr><th>Name</th><th>Kind</th><th>W</th><th>D</th><th>H</th><th>Prio</th><th>Section</th><th title="3D model (D31)">3D</th><th></th></tr></thead><tbody>${
    (pi.pieces ?? []).map((p, i) => {
      const n = pn.pieces[i];
      const num = (key) => `<input class="num" type="number" step="0.05" min="0.01" data-pc="${i}" data-key="${key}" value="${p.model ? n[key] : p[key] ?? ''}" placeholder="${n[key]}" aria-label="${key} of ${esc(n.name)}"${
        p.model ? ' disabled title="from the 3D model"' : n.filled.includes(key) ? ` title="filled in: ${n[key]} m"` : ''}>`;
      return `<tr><td><input class="name" data-pc="${i}" data-key="name" value="${esc(p.name ?? '')}" placeholder="${esc(n.id)}" aria-label="Name"></td>
        <td><select data-pc="${i}" data-key="kind" aria-label="Kind">${kindOpts(n.kind)}</select></td>
        <td>${num('w')}</td><td>${num('d')}</td><td>${num('h')}</td>
        <td><select data-pc="${i}" data-key="priority" aria-label="Priority" class="p${n.priority}">${[1, 2, 3, 4, 5].map((v) => `<option${v === n.priority ? ' selected' : ''}>${v}</option>`).join('')}</select></td>
        <td><select data-pc="${i}" data-key="section" aria-label="Section">${secOpts(n.section)}</select></td>
        <td>${p.model ? `<span class="mdl" title="${esc(p.model.name)}: ${p.model.w} × ${p.model.d} × ${p.model.h} m, footprint from its hull">◆ ${esc(p.model.name)}<button data-pc-model-del="${i}" title="Remove the model" aria-label="Remove the model of ${esc(n.name)}">×</button></span>`
          : KINDS[n.kind].wall ? '' : `<button class="up" data-pc-model="${i}" title="Import a 3D model (.obj, .3dm) of this piece" aria-label="Import a 3D model of ${esc(n.name)}">⬆</button>`}</td>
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
  const lp = layoutAndPlace(state.site, state.program, gals, cells, { seed, gestures: state.gestures });
  state.layout = lp.layout;
  state.placement = lp.placement;
  state.result = null; state.evaluation = null; state.history = null;
  newLayout();
  out('emerge-msg').innerHTML = `<span class="ok">Laid out ${state.layout.galleries.length} galleries${wallSummary()} without evaluation.</span>${warnings()}`;
  out('score').innerHTML = '';
  out('pieces-result').innerHTML = ''; renderGalleries();
  renderLayout();
}

/** " with 2 curved, 9 splayed and 10 chamfer walls" */
function wallSummary() {
  const n = { straight: 0, rotunda: 0, splay: 0, chamfer: 0, drawn: 0 };
  for (const w of state.layout?.freeWalls ?? []) n[w.kind]++;
  const parts = [n.straight && `${n.straight} straightened`, n.rotunda && `${n.rotunda} curved`, n.splay && `${n.splay} splayed`, n.chamfer && `${n.chamfer} chamfer`, n.drawn && `${n.drawn} drawn`].filter(Boolean);
  return parts.length ? ` with ${parts.join(', ')} wall${parts.length > 1 || Object.values(n).reduce((a, b) => a + b) > 1 ? 's' : ''} off the grid` : '';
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
      state.layout = { site: s, program: state.program, cells: Int16Array.from(b.cells), doors: b.doors, missing: b.missing, galleries: b.galleries, freeWalls: b.freeWalls ?? [], smooth: b.smooth ?? [] };
      state.placement = b.placement;
      newLayout();
      state.result = b.result;
      state.evaluation = b.evaluation;
      state.history = m.history;
      state.bestRound = b.round;
      out('emerge-msg').innerHTML = `<span class="ok">${wallSummary() ? `Galleries${wallSummary()}. ` : ''}Done in ${((performance.now() - t0) / 1000).toFixed(1)} s: best of ${1 + 3 * (rounds - 1)} layouts (round ${b.round + 1}).</span>${warnings()}`;
      renderLayout(); renderResults();
    }
  };
  worker.postMessage({ site: { name: s.name, nx: s.nx, ny: s.ny, mask: Array.from(s.mask), height: s.height, entrance: s.entrance, exit: s.exit, cuts: [...s.cuts], source: s.source },
    program: state.program, opts: { rounds, visitors, seed, gestures: state.gestures } });
}

/** A new layout: the selection and the undo history belong to the old one. Measurements stay. */
function newLayout() {
  state.selected = null; state.drag = null;
  state.undo = []; state.redo = [];
  updateUndoButtons();
}

/** D32: score the layout as it stands, with the user's moves, in the worker. */
function evaluateLayout() {
  if (state.busy || !state.layout) return;
  const ids = new Set(state.program.pieces.map((p) => p.id));
  if (state.placement.placed.some((p) => !ids.has(p.id))) {
    out('emerge-msg').innerHTML = '<span class="warn">The program changed since this layout was made: lay it out or emerge again first.</span>';
    return;
  }
  stopWalk();
  state.busy = true;
  const bar = out('progress');
  bar.hidden = false; bar.firstElementChild.style.width = '0%';
  out('emerge-msg').textContent = 'Walking visitors through the layout as it is now…';
  const s = state.site, L = state.layout;
  worker?.terminate();
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const visitors = Math.max(2, Math.min(20, Number(input('visitors').value) || 6));
  const seed = Number(input('seed').value) || 1;
  const t0 = performance.now();
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'progress') bar.firstElementChild.style.width = `${Math.round(m.f * 100)}%`;
    else if (m.type === 'error') { state.busy = false; bar.hidden = true; out('emerge-msg').innerHTML = `<span class="no">Failed: ${esc(m.message)}</span>`; }
    else if (m.type === 'evaluated') {
      state.busy = false; bar.hidden = true;
      state.result = m.best.result; state.evaluation = m.best.evaluation; state.history = null;
      out('emerge-msg').innerHTML = `<span class="ok">Evaluated this layout in ${((performance.now() - t0) / 1000).toFixed(1)} s with ${visitors} visitors.</span>${warnings()}`;
      updateHeat(); renderResults(); renderStatus();
    }
  };
  worker.postMessage({ type: 'evaluate', site: { name: s.name, nx: s.nx, ny: s.ny, mask: Array.from(s.mask), height: s.height, entrance: s.entrance, exit: s.exit, cuts: [...s.cuts], source: s.source },
    program: state.program, layout: { cells: Array.from(L.cells), doors: L.doors, missing: L.missing, galleries: L.galleries, freeWalls: L.freeWalls ?? [], smooth: L.smooth ?? [] },
    placement: state.placement, opts: { visitors, seed } });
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
    parts.push(`${s.visitors} visitors${s.away ? ` (+${s.away} away)` : ''} · ${s.staff} staff · ${s.stopped} stopped · ${s.calls} artwork call${s.calls === 1 ? '' : 's'} · ${s.screensOn}/${s.screens} screens on · ${s.exploring} exploring, ${s.onRoute} on a route · ${s.forgotten} galleries forgotten, ${s.mixedUp} mix-ups${state.walk.paused ? ' · paused' : ''}`);
  }
  out('status').innerHTML = parts.map(esc).join('<span class="sep">·</span>');
  out('export-hint').textContent = L ? `Exports the ${L.galleries.length} galleries of the current layout, with walls ${state.site.height.toFixed(1)} m high.` : 'Emerge or lay out galleries first.';
}

// D17, D29: the crowd walking the layout live, with every agent behaviour of the simulation
function startWalk() {
  if (!state.layout) return;
  stopWalk();
  deselect(); cancelDrag();
  state.walk = new LiveView({ scene, layout: state.layout, placement: state.placement, pieceMeshes, screenRings,
    visitors: Math.max(1, Math.min(60, Number(input('walk-n').value) || 10)), windowsEl: $('#windows'),
    visits: Number(input('walk-visits').value) || 4, away: Math.max(10, Number(input('walk-away').value) || 90), flow: input('walk-flow').checked });
  state.walk.conesForAll = input('cones-all').checked;
  state.walk.linesForAll = input('lines-all').checked;
  state.walk.spaceForAll = input('space-all').checked;
  applyLayers();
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
  renderRules();
}

/** D34: the proximity rules and the screen rule, with what is happening under them right now. */
function renderRules() {
  const w = state.walk, L = state.layout;
  const free = state.placement?.placed.filter((p) => !p.wall) ?? [], screens = state.placement?.placed.filter((p) => p.kind === 'screen') ?? [];
  const name = (id) => esc(state.program.pieces.find((p) => p.id === id)?.name ?? id);
  if (!w) {
    out('rule-space').innerHTML = '';
    out('rule-guard').innerHTML = L ? `<p class="rule-text">${free.length} free-standing piece${free.length === 1 ? '' : 's'} with guard rings (red on the plan, layer “Guard rings”).</p>` : '';
    out('rule-screens').innerHTML = L ? `<p class="rule-text">${screens.length} screen${screens.length === 1 ? '' : 's'} with 2.5 m ranges (layer “Screen ranges”).</p>` : '';
    out('rule-memory').innerHTML = '';
    out('rule-hint').hidden = false;
    return;
  }
  out('rule-hint').hidden = true;
  const c = w.crowd, act = c.agents.filter((a) => c.active(a));
  const pairs = [];
  for (let i = 0; i < act.length; i++) for (let j = i + 1; j < act.length; j++) {
    const d = Math.hypot(act[i].pos[0] - act[j].pos[0], act[i].pos[1] - act[j].pos[1]);
    if (d < PERSONAL_SPACE_M) pairs.push([act[i], act[j], d]);
  }
  pairs.sort((x, y) => x[2] - y[2]);
  const stopped = act.filter((a) => a.stopFor);
  out('rule-space').innerHTML = `<p class="rule-text"><b>${pairs.length}</b> pair${pairs.length === 1 ? '' : 's'} closer than 1 m · <b>${stopped.length}</b> stopped</p>${
    pairs.length ? `<table class="rules"><tbody>${pairs.slice(0, 8).map(([a, b, d]) => `<tr><td>${esc(a.id)} ↔ ${esc(b.id)}</td><td class="num">${d.toFixed(2)} m</td><td>${
      a.stopFor === b ? `${esc(a.id)} stops` : b.stopFor === a ? `${esc(b.id)} stops` : 'passing'}</td></tr>`).join('')}</tbody></table>` : ''}`;
  const PH = { waiting: 'waiting for staff', dispatched: 'staff on the way', stepping: 'stepping back' };
  out('rule-guard').innerHTML = `<p class="rule-text"><b>${c.guard.calls.size}</b> open call${c.guard.calls.size === 1 ? '' : 's'} · ${c.stats.calls} so far</p>${
    c.guard.calls.size ? `<table class="rules"><tbody>${[...c.guard.calls].map(([vid, call]) => `<tr><td>${esc(vid)}</td><td>${name(call.artwork)}</td><td>${PH[call.phase] ?? esc(call.phase)}${call.staff ? ` (${esc(call.staff)})` : ''}</td></tr>`).join('')}</tbody></table>` : ''}`;
  {   // D38: memory, live
    const vis = c.agents.filter((a) => a.role === 'visitor' && !a.gone && a.ex);
    const rows = vis.map((a) => {
      const ex = a.ex, mem = ex.memoryStats(c.t);
      return { a, mem, weak: [...ex.traces.keys()].filter((r) => ex.map.rooms.includes(r) && ex.roomStrength(r, c.t) < 0.2).length };
    }).sort((x, y) => y.weak - x.weak || y.mem.mixed - x.mem.mixed).slice(0, 8);
    out('rule-memory').innerHTML = `<p class="rule-text"><b>${c.stats.forgotten}</b> galleries forgotten · <b>${c.stats.mixedUp}</b> mix-ups · <b>${c.stats.returns}</b> returns so far</p>${
      rows.length ? `<table class="rules"><tbody>${rows.map(({ a, mem, weak }) => `<tr><td>${esc(a.id)} <span class="rel">visit ${a.ex.run}${a.away ? ', away' : ''}</span></td><td>${mem.remembered}/${mem.known} remembered</td><td>${
        weak ? `<span class="warn">${weak} fading below 20%</span>` : mem.mixed ? `<span class="warn">${mem.mixed} mixed up</span>` : '—'}</td></tr>`).join('')}</tbody></table>` : ''}`;
  }
  out('rule-screens').innerHTML = c.screens.length ? `<table class="rules"><tbody>${c.screens.map((s) => {
    let best = null;
    for (const a of act) if (a.role === 'visitor') { const d = Math.hypot(a.pos[0] - s.piece.x, a.pos[1] - s.piece.y); if (!best || d < best.d) best = { a, d }; }
    return `<tr><td>${name(s.id)}</td><td>${s.on ? '<span class="ok">ON</span>' : 'off'}</td><td>${best ? `nearest ${esc(best.a.id)} ${best.d.toFixed(1)} m` : '—'}</td></tr>`;
  }).join('')}</tbody></table>` : '<p class="rule-text">No screens in this program.</p>';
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
  if (uiClock > 0.25) { uiClock = 0; w.uiTick(); renderLog(); renderStatus(); renderRules(); }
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
    if (kind === 'dxf') { download(`${fileBase()}.dxf`, exportDXF(state.layout, state.placement, { measures: state.measures }), 'application/dxf'); msg.innerHTML = '<span class="ok">Saved the .dxf.</span>'; }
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
  state.measures = []; if (state.draft) state.draft.pts = [];
  newLayout(); renderMeasures();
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
  if (t.closest('#toolbar') && t.closest('.menu-pop') && !(t.closest('[data-keep-open]') && /menuitem(checkbox|radio)/.test(t.getAttribute('role')))) closeMenus();
  if (t.classList.contains('menu-btn')) {
    const menu = t.closest('.menu'), pop = menu.querySelector('.menu-pop');
    closeMenus(menu);
    pop.hidden = !pop.hidden;
    t.setAttribute('aria-expanded', String(!pop.hidden));
    return;
  }
  if (t.dataset.view) return setView(t.dataset.view);
  if (t.dataset.mode) return setMode(t.dataset.mode);
  if (t.dataset.layer) { state.layers[t.dataset.layer] = !state.layers[t.dataset.layer]; return applyLayers(); }
  if (t.dataset.tool) return setTool(t.dataset.tool);
  if (t.dataset.snap) { state.snapEnds = !state.snapEnds; return renderSnapMenu(); }
  if (t.dataset.grid !== undefined) { state.grid = Number(t.dataset.grid); return renderSnapMenu(); }
  if (t.dataset.pcModel !== undefined) return chooseModel(Number(t.dataset.pcModel));
  if (t.dataset.pcModelDel !== undefined) return removeModel(Number(t.dataset.pcModelDel));
  if (t.dataset.prop) return propAction(t.dataset.prop);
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
    case 'evaluate': evaluateLayout(); break;
    case 'fit': zoomExtents(); break;
    case 'undo': undo(); break;
    case 'redo': redo(); break;
    case 'deselect': deselect(); break;
    case 'clear-measures': if (state.measures.length) { pushUndo(); state.measures = []; renderMeasures(); } break;
    case 'help': { const h = $('#help'); h.hidden = !h.hidden; t.setAttribute('aria-expanded', String(!h.hidden)); break; }
    case 'walk': if (state.walk) stopWalk(); else startWalk(); break;
    case 'walk-add-visitor': if (!state.walk) startWalk(); state.walk.addVisitor(); break;
    case 'walk-add-staff': if (!state.walk) startWalk(); state.walk.addStaff(); break;
    case 'walk-pause': if (state.walk) { state.walk.paused = !state.walk.paused; t.textContent = state.walk.paused ? '▶' : '⏸'; t.classList.toggle('on', state.walk.paused); } break;
    case 'walk-speed':
      state.walkSpeed = (state.walkSpeed ?? 1) >= 16 ? 1 : (state.walkSpeed ?? 1) * 2;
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
  if (t === input('space-all')) { if (state.walk) state.walk.spaceForAll = t.checked; return; }
  if (t.dataset.gesture) { state.gestures[t.dataset.gesture] = t.checked; return stale('Wall gestures changed: lay out or emerge again to apply them.'); }
  if (t.dataset.propIn) return propChanged(t);
  if (t === input('piece-model') && t.files[0]) { await loadPieceModel(t.files[0]); t.value = ''; return; }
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

// ---------------------------------------------------------------------------------------------
// D33: views, scale bar, north arrow
// ---------------------------------------------------------------------------------------------
function setView(v) {
  state.view = v;
  cam = v === 'persp' ? perspCam : orthoCam;
  controls.object = cam;
  controls.enableRotate = v !== 'plan';
  controls.minPolarAngle = 0;
  controls.maxPolarAngle = v === 'plan' ? 0 : Math.PI * 0.49;
  controls.mouseButtons.LEFT = v === 'plan' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  controls.touches.ONE = v === 'plan' ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  zoomExtents();
}

/** Centre the view in the space the drawer leaves free (wide screens only). */
function fitView() {
  const w = window.innerWidth, h = window.innerHeight, aspect = w / h;
  perspCam.aspect = aspect;
  const H = state.orthoH;
  Object.assign(orthoCam, { left: -H * aspect, right: H * aspect, top: H, bottom: -H });
  const { left, right } = sidePanels();
  const shift = (right - left) / 2;   // centre the view in the space between the side panels
  for (const c of [perspCam, orthoCam]) {
    if (shift) c.setViewOffset(w, h, shift, 0, w, h); else c.clearViewOffset();
    c.updateProjectionMatrix();
  }
  renderer.setSize(w, h);
  labels.setSize(w, h);
}

const NICE = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];
const scaleEl = $('#scalebar'), northEl = $('#north');
/** The scale bar (pixels per metre at the target) and the north arrow, every frame. */
function updateOverlay() {
  const r = renderer.domElement.getBoundingClientRect();
  const toPx = (v) => { const q = v.clone().project(cam); return [((q.x + 1) / 2) * r.width, ((1 - q.y) / 2) * r.height]; };
  const t = controls.target, right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).normalize();
  const a = toPx(t), b = toPx(t.clone().add(right));
  const ppm = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!Number.isFinite(ppm) || ppm <= 0) return;
  state.ppm = ppm;
  const len = [...NICE].reverse().find((m) => m * ppm <= 140) ?? NICE[0];
  scaleEl.firstElementChild.style.width = `${Math.round(len * ppm)}px`;
  const txt = `${len < 1 ? len.toFixed(1) : len} m`;
  if (scaleEl.lastElementChild.textContent !== txt) scaleEl.lastElementChild.textContent = txt;
  const n = toPx(t.clone().add(new THREE.Vector3(0, 0, -1)));
  northEl.lastElementChild.style.transform = `rotate(${Math.atan2(n[0] - a[0], -(n[1] - a[1]))}rad)`;
}

// ---------------------------------------------------------------------------------------------
// D33: snapping — grid steps, and wall ends, door edges and centres, piece corners and centres
// ---------------------------------------------------------------------------------------------
let snapCache = null;
function snapPoints() {
  if (snapCache) return snapCache;
  const pts = [], L = state.layout;
  const s = state.site;
  for (const l of L ? siteOutline(L) : []) pts.push(l.axis === 'v' ? [l.at, l.from] : [l.from, l.at], l.axis === 'v' ? [l.at, l.to] : [l.to, l.at]);
  if (!L) { for (const q of [[0, 0], [s.nx, 0], [s.nx, s.ny], [0, s.ny]]) pts.push(q); }
  if (L) {
    for (const w of wallPieces(L)) pts.push(w.axis === 'v' ? [w.at, w.from] : [w.from, w.at], w.axis === 'v' ? [w.at, w.to] : [w.to, w.at]);
    for (const d of L.doors) pts.push(d.centre, d.axis === 'v' ? [d.at, d.from] : [d.from, d.at], d.axis === 'v' ? [d.at, d.to] : [d.to, d.at]);
    for (const p of state.placement.placed) pts.push([p.x, p.y], ...footprintPolygon(p).filter((_, i, a) => a.length <= 8 || i % Math.ceil(a.length / 8) === 0));
  }
  for (const m of state.measures) pts.push(...m.pts);
  return (snapCache = pts);
}
/** { p, kind: 'end' | 'grid' | null } for a plan point. */
function snapPoint(p) {
  if (!state.snapOn) return { p, kind: null };
  if (state.snapEnds) {
    const q = snapToPoints(p, [...snapPoints(), ...(state.draft?.pts ?? [])], 12 / state.ppm);
    if (q) return { p: [...q], kind: 'end' };
  }
  if (state.grid > 0) return { p: snapToGrid(p, state.grid), kind: 'grid' };
  return { p, kind: null };
}
function renderSnapMenu() {
  document.querySelectorAll('[data-snap]').forEach((b) => { b.classList.toggle('on', state.snapEnds); b.setAttribute('aria-checked', String(state.snapEnds)); });
  document.querySelectorAll('[data-grid]').forEach((b) => { const on = Number(b.dataset.grid) === state.grid; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
}
const snapMark = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => new THREE.Vector3(x * 0.12, 0, z * 0.12))),
  new THREE.LineBasicMaterial({ color: 0xffe08a, depthTest: false }));
snapMark.renderOrder = 10; snapMark.visible = false;
scene.add(snapMark);
function showSnap(sp) {
  snapMark.visible = !!sp;
  if (!sp) return;
  snapMark.position.copy(P(sp.p[0], sp.p[1], 0.05));
  snapMark.scale.setScalar(Math.max(0.5, 14 / state.ppm / 0.12 / 2.5));
  snapMark.material.color.setHex(sp.kind === 'end' ? 0xffe08a : 0x8592a3);
  snapMark.rotation.y = sp.kind === 'end' ? Math.PI / 4 : 0;
}

// ---------------------------------------------------------------------------------------------
// D32: selection, moving and turning pieces, the Properties palette, undo
// ---------------------------------------------------------------------------------------------
const hint = $('#tool-hint');
let hintTimer = null;
function flash(html, ms = 3500) {
  hint.innerHTML = html; hint.hidden = false;
  clearTimeout(hintTimer);
  if (ms) hintTimer = setTimeout(() => { if (!state.tool) hint.hidden = true; else toolHint(); }, ms);
}
const issueText = (issues) => issues.map((i) => ISSUE_TEXT[i]).join('; ');

function select(id) {
  if (state.selected && state.selected !== id) tint(state.selected, null);
  if (state.selWall) { tintWall(state.selWall, null); state.selWall = null; }
  state.selected = id;
  if (id) tint(id, 'selected');
  renderProps(); updateGizmo();
}
function selectWall(id) {
  if (state.selected) { tint(state.selected, null); state.selected = null; }
  if (state.selWall && state.selWall !== id) tintWall(state.selWall, null);
  state.selWall = id;
  if (id) tintWall(id, 'selected');
  renderProps(); updateGizmo();
}
function deselect() { select(null); }

function snapshot() { return structuredClone({ placement: state.placement, measures: state.measures, programInput: state.programInput, freeWalls: state.layout?.freeWalls ?? [] }); }
function pushUndo() { state.undo.push(snapshot()); if (state.undo.length > 60) state.undo.shift(); state.redo = []; updateUndoButtons(); }
function restore(snap) {
  const progChanged = JSON.stringify(snap.programInput.pieces.map((p) => [p.w, p.d, p.h, p.priority, p.model?.name])) !== JSON.stringify(state.programInput.pieces.map((p) => [p.w, p.d, p.h, p.priority, p.model?.name]));
  state.placement = snap.placement; state.measures = snap.measures; state.programInput = snap.programInput;
  if (state.layout) state.layout.freeWalls = snap.freeWalls;
  if (state.selWall && !wallById(state.selWall)) state.selWall = null;
  if (progChanged) { renderProgram(); }
  if (state.selected && !state.placement?.placed.some((p) => p.id === state.selected)) state.selected = null;
  renderLayout(); renderMeasures(); updateUndoButtons(); updateGizmo();
}
function undo() { if (!state.undo.length || state.walk) return; state.redo.push(snapshot()); restore(state.undo.pop()); }
function redo() { if (!state.redo.length || state.walk) return; state.undo.push(snapshot()); restore(state.redo.pop()); }
function updateUndoButtons() {
  $('[data-act="undo"]').disabled = !state.undo.length;
  $('[data-act="redo"]').disabled = !state.redo.length;
}

/** The layout was edited by hand: the score shown is for the layout before. */
function edited(what) {
  if (state.result) out('emerge-msg').innerHTML = `<span class="warn">${esc(what)}: the score is for the layout before. Evaluate this layout to update it.</span>`;
}

/** Apply a changed piece if it is allowed; returns its issues. */
function commitPiece(piece, what) {
  if (state.walk) { flash('Stop the walk to edit pieces.'); return null; }
  const issues = pieceIssues(state.layout, state.placement, piece);
  const blocking = issues.filter((i) => BLOCKING.includes(i));
  if (blocking.length) { flash(`<span class="no">Not applied:</span> ${esc(issueText(blocking))}.`); renderProps(); return issues; }
  pushUndo();
  state.placement = withPiece(state.placement, piece);
  snapCache = null;
  refreshPiece(piece);
  if (issues.includes('passage')) flash(`<span class="warn">Allowed, but it ${esc(ISSUE_TEXT.passage)}.</span>`);
  edited(what);
  renderProps(); updateGizmo();
  return issues;
}
/** D36-D37: apply a changed (or new) free wall if allowed; null `w.pts` with `remove` deletes it. */
function commitWall(w, what, { remove = false } = {}) {
  if (state.walk) { flash('Stop the walk to edit walls.'); return null; }
  if (w.kind === 'straight') { flash(STRAIGHT_NOTE); renderProps(); return null; }
  const L = state.layout;
  if (remove) {
    pushUndo();
    L.freeWalls = L.freeWalls.filter((x) => x.id !== w.id);
    snapCache = null; refreshWall({ id: w.id }); selectWall(null); edited(what);
    return [];
  }
  const issues = wallIssues(L, state.placement, w);
  const blocking = issues.filter((i) => BLOCKING.includes(i));
  if (blocking.length) { flash(`<span class="no">Not applied:</span> the wall ${esc(blocking.map((i) => WALL_ISSUE[i]).join('; '))}.`); renderProps(); return issues; }
  pushUndo();
  L.freeWalls = L.freeWalls.some((x) => x.id === w.id) ? L.freeWalls.map((x) => (x.id === w.id ? w : x)) : [...L.freeWalls, w];
  snapCache = null;
  refreshWall(w);
  if (issues.includes('passage')) flash(`<span class="warn">Allowed, but ${esc(WALL_ISSUE.passage)}.</span>`);
  edited(what);
  if (state.selWall === w.id) tintWall(w.id, 'selected');
  renderProps(); updateGizmo();
  return issues;
}
const STRAIGHT_NOTE = 'This wall replaces a stepped (zigzag) wall between two galleries. It follows the galleries: switch off “Straighten zigzags” (Emerge tab) and lay out again to step it back.';
const WALL_ISSUE = {
  outside: 'leaves the floor of the site',
  overlap: 'runs through a piece',
  passage: 'visitors can no longer reach every gallery, the exit or every piece',
};

const placedById = (id) => state.placement?.placed.find((p) => p.id === id);
const programIndex = (id) => state.program.pieces.findIndex((p) => p.id === id);

function rotateSelected(deg) {
  const w = wallById(state.selWall);
  if (w) { commitWall(transformWall(w, { rot: (deg * Math.PI) / 180 }), `Wall ${w.id} turned`); return; }
  const p = placedById(state.selected);
  if (!p) return;
  if (p.wall) { flash('Wall pieces face into their gallery; drag them along a wall instead.'); return; }
  commitPiece({ ...p, rot: p.rot + (deg * Math.PI) / 180 }, `${state.program.pieces[programIndex(p.id)]?.name ?? p.id} turned`);
}

/** D37: a scaled piece, committed, with the program's sizes (or model) following. */
function commitScaledPiece(piece, what) {
  const before = state.undo.length;
  commitPiece(piece, what);
  if (state.undo.length === before) return;
  const i = programIndex(piece.id);
  if (i < 0) return;
  const pin = state.programInput.pieces[i];
  if (piece.model) pin.model = piece.model; else Object.assign(pin, { w: piece.w, d: piece.d, h: piece.h });
  normalize(); renderProgram();
}

const DEG = 180 / Math.PI;
const norm360 = (a) => Number(((((a * DEG) % 360) + 360) % 360).toFixed(1)) % 360;
function renderWallProps(w) {
  const box = $('#props');
  box.hidden = false;
  const issues = wallIssues(state.layout, state.placement, w), c = wallCentre(w);
  const g = state.layout.galleries[w.gallery];
  out('props-kind').textContent = ` ${WALL_KIND_TEXT[w.kind] ?? 'wall'}`;
  const num = (key, labelText, val, step, unit = 'm') => `<span>${labelText}</span><label class="pv"><input type="number" step="${step}" data-prop-in="${key}" value="${val}" aria-label="${labelText}"> <small>${unit}</small></label>`;
  out('props').innerHTML = `<div class="props-grid">
    <span>Wall</span><span class="ro">${esc(w.id)}${g ? ` <small class="rel">in ${esc(g.id)} ${esc(g.name)}</small>` : ''}</span>
    ${num('wx', 'Centre X', c[0].toFixed(2), 0.05)}${num('wy', 'Centre Y', c[1].toFixed(2), 0.05)}
    ${num('wt', 'Thickness', w.t.toFixed(2), 0.05)}${num('wh', 'Height', w.h.toFixed(2), 0.1)}
    <span>Length</span><span class="ro">${polylineLength(w.pts).toFixed(2)} m · ${w.pts.length} points${w.kind === 'rotunda' ? ' · curved' : ''}</span>
  </div>
  <div class="props-issues">${issues.length ? issues.map((i) => `<span class="${BLOCKING.includes(i) ? 'no' : 'warn'}">⚠ ${esc(WALL_ISSUE[i])}</span>`).join('') : '<span class="ok">✓ allowed here</span>'}</div>
  ${w.kind === 'straight' ? `<p class="rule-text">${esc(STRAIGHT_NOTE)}</p>` : '<div class="btns"><button data-prop="rot-">⟲ 15°</button><button data-prop="rot+">⟳ 15°</button><button data-prop="wall-del">Delete wall</button></div>'}`;
}

function renderProps() {
  const sw = wallById(state.selWall);
  if (sw) return renderWallProps(sw);
  const box = $('#props'), p = placedById(state.selected);
  if (!p) { box.hidden = true; return; }
  box.hidden = false;
  const n = state.program.pieces[programIndex(p.id)] ?? { name: p.id };
  const g = state.layout.galleries[p.gallery];
  const issues = pieceIssues(state.layout, state.placement, p);
  const area = Math.abs(polygonArea(footprintPolygon(p)));
  out('props-kind').textContent = ` ${p.kind}${p.model ? ' · 3D model' : ''}`;
  const num = (key, val, step, dis = false, unit = 'm') => `<span>${key === 'rot' ? 'Rotation' : { x: 'X', y: 'Y', w: 'Width', d: 'Depth', h: 'Height' }[key]}</span>
    <label class="pv"><input type="number" step="${step}" data-prop-in="${key}" value="${val}"${dis ? ' disabled' : ''} aria-label="${key}"> <small>${unit}</small></label>`;
  out('props').innerHTML = `<div class="props-grid">
    <span>Name</span><span class="ro">${esc(n.name)} <small class="rel">${esc(p.id)}</small></span>
    <span>Gallery</span><span class="ro">${g ? `${esc(g.id)} ${esc(g.name)}` : '—'}</span>
    ${num('x', p.x.toFixed(2), 0.05)}${num('y', p.y.toFixed(2), 0.05)}
    ${num('rot', norm360(p.rot), 15, p.wall, '°')}
    ${num('w', p.w.toFixed(2), 0.05, !!p.model)}${num('d', p.d.toFixed(2), 0.05, !!p.model)}${num('h', p.h.toFixed(2), 0.05, !!p.model)}
    <span>Priority</span><select data-prop-in="priority" aria-label="Priority">${[1, 2, 3, 4, 5].map((v) => `<option${v === p.priority ? ' selected' : ''}>${v}</option>`).join('')}</select>
    <span>Footprint</span><span class="ro">${area.toFixed(2)} m²${p.model ? ' (model hull)' : ''}${p.wall ? '' : ` · guard ring ${Math.abs(polygonArea(offsetOutline(footprintPolygon(p), 1))).toFixed(1)} m²`}</span>
  </div>
  <div class="props-issues">${issues.length ? issues.map((i) => `<span class="${BLOCKING.includes(i) ? 'no' : 'warn'}">⚠ ${esc(ISSUE_TEXT[i])}</span>`).join('') : '<span class="ok">✓ allowed here</span>'}</div>
  <div class="btns">${p.wall ? '' : '<button data-prop="rot-">⟲ 15°</button><button data-prop="rot+">⟳ 15°</button>'}
    ${p.wall ? '' : p.model ? '<button data-prop="model-del">Remove 3D model</button>' : '<button data-prop="model">Import 3D model…</button>'}
    <button data-prop="zoom">Zoom to</button></div>`;
}

function propChanged(t) {
  const w = wallById(state.selWall);
  if (w) {
    const v = Number(t.value), key = t.dataset.propIn, c = wallCentre(w);
    if (!Number.isFinite(v)) return renderProps();
    if (key === 'wx') commitWall(transformWall(w, { dx: v - c[0] }), `Wall ${w.id} moved`);
    if (key === 'wy') commitWall(transformWall(w, { dy: v - c[1] }), `Wall ${w.id} moved`);
    if (key === 'wt' && v >= 0.05 && v <= 1) commitWall({ ...w, t: v }, `Wall ${w.id} thickened`);
    if (key === 'wh' && v >= 0.3 && v <= state.site.height) commitWall({ ...w, h: v }, `Wall ${w.id} made ${v} m high`);
    return;
  }
  const p = placedById(state.selected);
  if (!p) return;
  const key = t.dataset.propIn, v = Number(t.value);
  const name = state.program.pieces[programIndex(p.id)]?.name ?? p.id;
  if (key === 'priority') {
    pushUndo();
    const i = programIndex(p.id);
    if (i >= 0) state.programInput.pieces[i].priority = v;
    state.placement = withPiece(state.placement, { ...p, priority: v });
    normalize(); renderProgram(); refreshPiece(placedById(p.id)); edited(`${name} is now priority ${v}`); renderProps();
    return;
  }
  if (!Number.isFinite(v)) return renderProps();
  if (key === 'x' || key === 'y') {
    const res = movePiece(state.layout, state.placement, p.id, key === 'x' ? [v, p.y] : [p.x, v]);
    commitPiece(res.piece, `${name} moved`);
  } else if (key === 'rot') {
    commitPiece({ ...p, rot: v / DEG }, `${name} turned`);
  } else if (['w', 'd', 'h'].includes(key) && v > 0.01) {
    const i = programIndex(p.id), before = state.undo.length;
    const issues = commitPiece({ ...p, [key]: v }, `${name} resized`);
    if (state.undo.length > before && i >= 0) { state.programInput.pieces[i][key] = v; normalize(); renderProgram(); }
    void issues;
  }
}

function propAction(act) {
  const w = wallById(state.selWall);
  if (w) {
    if (act === 'rot-') rotateSelected(-15);
    if (act === 'rot+') rotateSelected(15);
    if (act === 'wall-del') commitWall(w, `Wall ${w.id} deleted`, { remove: true });
    return;
  }
  const p = placedById(state.selected);
  if (!p) return;
  if (act === 'rot-') rotateSelected(-15);
  if (act === 'rot+') rotateSelected(15);
  if (act === 'model') chooseModel(programIndex(p.id));
  if (act === 'model-del') removeModel(programIndex(p.id));
  if (act === 'zoom') {
    const d = Math.max(p.w, p.d) * 3 + 4, target = P(p.x, p.y, 0), off = cam.position.clone().sub(controls.target).setLength(d * (state.view === 'persp' ? 1 : 3));
    controls.target.copy(target); cam.position.copy(target).add(off);
    if (state.view !== 'persp') { orthoCam.zoom = state.orthoH / d; orthoCam.updateProjectionMatrix(); }
    controls.update();
  }
}

function cancelDrag() {
  const d = state.drag;
  if (!d) return;
  state.drag = null;
  controls.enabled = true;
  if (d.piece) { refreshPiece(placedById(d.id)); tint(d.id, 'selected'); }
  if (d.wall) { refreshWall(wallById(d.id)); tintWall(d.id, 'selected'); }
  showSnap(null); updateGizmo();
}

// ---------------------------------------------------------------------------------------------
// D31: a 3D model for a piece
// ---------------------------------------------------------------------------------------------
function chooseModel(i) {
  if (i < 0) return;
  state.modelFor = i;
  input('piece-model').click();
}
async function loadPieceModel(file) {
  const i = state.modelFor, msg = out('program-msg');
  if (i === null || !state.programInput.pieces[i]) return;
  msg.className = 'msg'; msg.textContent = `Reading ${file.name}…`;
  try {
    let model;
    if (/\.3dm$/i.test(file.name)) { const rhino = await loadRhino(); model = parse3dm(await file.arrayBuffer(), rhino); }
    else model = parseOBJ(await file.text());
    const m = pieceModel(model, { up: input('piece-up').value, unit: input('piece-unit').value, name: file.name.replace(/\.[^.]+$/, '') });
    applyModel(i, m, `${file.name}: ${m.w} × ${m.d} × ${m.h} m, a ${m.hull.length}-sided footprint of ${Math.abs(polygonArea(m.hull)).toFixed(2)} m², ${m.triangles.length} triangles.`);
  } catch (err) {
    msg.className = 'msg err';
    msg.textContent = `Could not use ${file.name}: ${err.message ?? err}`;
  }
}
function removeModel(i) {
  if (i < 0 || !state.programInput.pieces[i]?.model) return;
  applyModel(i, null, 'Model removed: the piece is a box of its typed size again.');
}
/** Put a model on program piece i (or take it off), and on the placed piece if it can stay where it is. */
function applyModel(i, m, text) {
  const msg = out('program-msg'), pin = state.programInput.pieces[i];
  pushUndo();
  if (m) { pin.model = m; if (KINDS[pin.kind]?.wall) pin.kind = 'installation'; } else delete pin.model;
  normalize(); renderProgram();
  const n = state.program.pieces[i], p = placedById(n.id);
  let note = '';
  if (p && !p.wall) {
    const piece = { ...p, kind: n.kind, w: n.w, d: n.d, h: n.h, model: n.model, hull: n.model?.hull ?? null };
    const issues = pieceIssues(state.layout, state.placement, piece), blocking = issues.filter((x) => BLOCKING.includes(x));
    if (blocking.length) note = ` It does not fit where the piece stands (${issueText(blocking)}): move it, or lay out again.`;
    else {
      state.placement = withPiece(state.placement, piece); snapCache = null; refreshPiece(piece); renderProps();
      edited(`${n.name} has a new shape`);
      if (issues.includes('passage')) note = ` It ${ISSUE_TEXT.passage}.`;
    }
  } else if (p) note = ' Lay out again to place it as an installation.';
  msg.className = note ? 'msg' : 'msg ok';
  msg.innerHTML = `${esc(text)}${note ? ` <span class="warn">${esc(note)}</span>` : ''}`;
  programChanged();
}

// ---------------------------------------------------------------------------------------------
// D35: measuring distances and areas
// ---------------------------------------------------------------------------------------------
function toolHint() {
  if (!state.tool) { hint.hidden = true; return; }
  const n = state.draft?.pts.length ?? 0;
  if (state.tool === 'wall' || state.tool === 'arc') {
    const len = n >= 2 ? polylineLength(draftWallPts(state.draft.pts) ?? []) : 0;
    hint.innerHTML = state.tool === 'wall'
      ? `<b>Wall</b> · click points${len ? ` · <b>${len.toFixed(2)} m</b>` : ''} · double-click or Enter to finish · Backspace undoes a point · Esc ${n ? 'cancels' : 'exits'}`
      : `<b>Curved wall</b> · click its ${['start', 'end', 'bulge: a point on the curve'][Math.min(n, 2)]}${len ? ` · <b>${len.toFixed(2)} m</b>` : ''} · Esc ${n ? 'cancels' : 'exits'}`;
    hint.hidden = false;
    return;
  }
  hint.innerHTML = state.tool === 'dist'
    ? `<b>Distance</b> · click points${n >= 2 ? ` · <b>${measureLabel({ type: 'dist', pts: state.draft.pts })}</b>` : ''} · double-click or Enter to finish · Backspace undoes a point · Esc ${n ? 'cancels' : 'exits'}`
    : `<b>Area</b> · click corners${n >= 3 ? ` · <b>${measureLabel({ type: 'area', pts: state.draft.pts })}</b>` : ''} · double-click or Enter to close · Backspace undoes a point · Esc ${n ? 'cancels' : 'exits'}`;
  hint.hidden = false;
}
/** The centre line of the wall being drawn: a polyline, or (curved) the arc through start, bulge and end. */
function draftWallPts(pts) {
  if (state.tool !== 'arc' || pts.length < 3) return pts;
  return arcThrough(pts[0], pts[2], pts[1], 0.3)?.pts ?? pts;
}
function setTool(t) {
  if (state.tool === t) t = null;
  if (t) { gizmoKey = ''; clear(gizmo); gizmoPick.length = 0; }
  if ((t === 'wall' || t === 'arc') && !state.layout) { flash('Lay out galleries first, then draw walls in them.'); return; }
  if ((t === 'wall' || t === 'arc') && state.walk) { flash('Stop the walk to draw walls.'); return; }
  state.tool = t;
  state.draft = t ? { type: t, pts: [] } : null;
  if (t) deselect(); else updateGizmo();   // leaving a tool keeps what was just drawn selected
  renderer.domElement.style.cursor = t ? 'crosshair' : '';
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  if (!t) showSnap(null);
  toolHint(); renderMeasures();
}
function finishDraft() {
  const d = state.draft;
  if (!d) return;
  if ((d.type === 'wall' && d.pts.length >= 2) || (d.type === 'arc' && d.pts.length >= 3)) {
    const pts = draftWallPts(d.pts).map((q) => [Math.round(q[0] * 1000) / 1000, Math.round(q[1] * 1000) / 1000]);
    let n = 1;
    while (wallById(`U${n}`)) n++;
    const mid = pts[Math.floor(pts.length / 2)];
    const w = { id: `U${n}`, kind: 'drawn', gallery: galleryAt(state.layout, mid), pts, t: FREE_T, h: Math.min(state.site.height, 3) };
    state.draft = { type: d.type, pts: [] };
    if (commitWall(w, `Wall ${w.id} drawn`)?.filter((i) => BLOCKING.includes(i)).length === 0) selectWall(w.id);
    toolHint(); renderMeasures();
    return;
  }
  if ((d.type === 'dist' && d.pts.length >= 2) || (d.type === 'area' && d.pts.length >= 3)) {
    pushUndo();
    state.measures.push({ type: d.type, pts: d.pts.map((q) => [...q]) });
    snapCache = null;
  }
  state.draft = { type: d.type, pts: [] };
  toolHint(); renderMeasures();
}
const DIM = { dist: 0xffe08a, area: 0xa8f0d0 };
function renderMeasures() {
  clear(groups.dims);
  const all = [...state.measures];
  if (state.draft?.pts.length && (state.draft.type === 'wall' || state.draft.type === 'arc')) {   // the wall being drawn
    const pts = state.hover ? [...state.draft.pts, state.hover] : state.draft.pts;
    const line = draftWallPts(pts);
    if (line.length >= 2) {
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(line.map(([x, y]) => P(x, y, 0.07))), new THREE.LineBasicMaterial({ color: 0xd0c4ad, depthTest: false }));
      l.renderOrder = 9;
      groups.dims.add(l);
      const last = line.at(-1);
      groups.dims.add(label('dim ly-dims', `${polylineLength(line).toFixed(2)} m`, P(last[0], last[1], 0.3)));
    }
    if (state.tool) toolHint();
  } else if (state.draft?.pts.length) all.push({ ...state.draft, pts: state.hover ? [...state.draft.pts, state.hover] : state.draft.pts, draft: true });
  for (const m of all) {
    const segs = [], pts = m.pts;
    const seg = (a, b) => { const A = P(a[0], a[1], 0.06), B = P(b[0], b[1], 0.06); segs.push(A.x, A.y, A.z, B.x, B.y, B.z); };
    const n = m.type === 'area' && pts.length >= 3 ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      seg(a, b);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) continue;
      const nx = -(b[1] - a[1]) / len * 0.15, ny = (b[0] - a[0]) / len * 0.15;   // end ticks, as on a dimension line
      if (m.type === 'dist') for (const q of [a, b]) seg([q[0] - nx, q[1] - ny], [q[0] + nx, q[1] + ny]);
      if (m.type === 'dist' && len > 0.05) groups.dims.add(label('dim ly-dims', `${len.toFixed(2)} m`, P((a[0] + b[0]) / 2 + nx * 1.6, (a[1] + b[1]) / 2 + ny * 1.6, 0.1)));
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
    const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: DIM[m.type], depthTest: false, transparent: true, opacity: m.draft ? 0.7 : 1 }));
    line.renderOrder = 9;
    groups.dims.add(line);
    if (m.type === 'area' && pts.length >= 3) {
      const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
      const fill = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: DIM.area, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide }));
      fill.rotation.x = -Math.PI / 2; fill.position.y = 0.05;
      groups.dims.add(fill);
      const c = pts.reduce((acc, q) => [acc[0] + q[0] / pts.length, acc[1] + q[1] / pts.length], [0, 0]);
      groups.dims.add(label('dim area ly-dims', esc(measureLabel(m)), P(c[0], c[1], 0.1)));
    } else if (m.type === 'dist' && pts.length > 2) {
      groups.dims.add(label('dim ly-dims', `Σ ${measureSummary(m).total.toFixed(2)} m`, P(pts.at(-1)[0], pts.at(-1)[1], 0.4)));
    }
  }
  if (state.tool) toolHint();
}

// ---------------------------------------------------------------------------------------------
// Pointer: picking the entrance/exit, agents, pieces; dragging; measuring; hover tips; coordinates
// ---------------------------------------------------------------------------------------------
const raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
function ray(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, cam);
}
/** The plan point under the pointer, or null. */
function groundAt(e) {
  ray(e);
  const hit = new THREE.Vector3();
  return raycaster.ray.intersectPlane(ground, hit) ? [hit.x, -hit.z] : null;
}
// ---------------------------------------------------------------------------------------------
// D37: move, rotate, scale — the same three tools for pieces and walls, with on-canvas gizmos
// ---------------------------------------------------------------------------------------------
function setMode(m) {
  if (state.tool) setTool(null);
  state.mode = m;
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  updateGizmo();
  flash({ select: '<b>Select</b> · click a piece or a wall; drag to look around', move: '<b>Move</b> · drag a piece or a wall, or an arrow to move along one axis',
    rotate: '<b>Rotate</b> · drag around the selection (15° steps while snapping is on)', scale: '<b>Scale</b> · drag away from the centre to enlarge, toward it to shrink' }[m], 2500);
}

/** The selection's centre (plan), its footprint or wall outline, and what it is. */
function selectionInfo() {
  const w = wallById(state.selWall);
  if (w) return { type: 'wall', id: w.id, c: wallCentre(w), poly: w.pts, rot: 0, obj: w };
  const p = placedById(state.selected);
  if (p) return { type: 'piece', id: p.id, c: [p.x, p.y], poly: footprintPolygon(p), rot: p.rot, obj: p, wallPiece: !!p.wall };
  return null;
}

const gizmo = new THREE.Group(), gizmoPick = [];
scene.add(gizmo);
let gizmoKey = '';
/** Rebuild the gizmo of the current mode around the selection, sized in screen pixels. */
function updateGizmo(force = true) {
  const info = selectionInfo();
  const key = info ? `${state.mode}|${info.id}|${info.c.map((v) => v.toFixed(3))}|${info.rot.toFixed(3)}|${info.poly.length}|${Math.round(state.ppm * 10)}` : '';
  if (!force && key === gizmoKey) return;
  gizmoKey = key;
  clear(gizmo); gizmoPick.length = 0;
  if (!info || state.walk || state.mode === 'select' || state.tool || info.obj.kind === 'straight') return;
  const k = 1 / state.ppm;   // metres per pixel
  gizmo.position.copy(P(info.c[0], info.c[1], 0.09));
  const flat = (pts, color, opacity = 0.95, data = null) => {   // pts in pixels, relative to the centre
    const m = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x * k, y * k)))),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, side: THREE.DoubleSide }));
    m.rotation.x = -Math.PI / 2; m.renderOrder = 20;
    if (data) { m.userData.gizmo = data; gizmoPick.push(m); }
    gizmo.add(m);
    return m;
  };
  const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const ring = (r0, r1, n = 64) => {
    const sh = [];
    for (let i = 0; i <= n; i++) { const a = (i / n) * 2 * Math.PI; sh.push([r1 * Math.cos(a), r1 * Math.sin(a)]); }
    for (let i = n; i >= 0; i--) { const a = (i / n) * 2 * Math.PI; sh.push([r0 * Math.cos(a), r0 * Math.sin(a)]); }
    return sh;
  };
  const size = Math.max(...info.poly.map(([x, y]) => Math.hypot(x - info.c[0], y - info.c[1]))) * state.ppm;
  if (state.mode === 'move') {
    const L = 70;
    if (!info.wallPiece) {
      flat([...rect(14, -2.5, L, 2.5), [L, -9], [L + 18, 0], [L, 9]], 0xff5d6c);                 // X (east)
      flat([...rect(-2.5, 14, 2.5, L), [9, L], [0, L + 18], [-9, L]].map(([x, y]) => [x, y]), 0x4fe08a);   // Y (north)
      flat(rect(10, -12, L + 20, 12), 0xffffff, 0.001, { axis: 'x' });
      flat(rect(-12, 10, 12, L + 20), 0xffffff, 0.001, { axis: 'y' });
    }
    flat(rect(-8, -8, 8, 8), 0x38d0ff, 0.9, { axis: null });
  } else if (state.mode === 'rotate' && !info.wallPiece) {
    const r = Math.max(46, size + 16);
    flat(ring(r - 1.5, r + 1.5), 0xffb547);
    flat(ring(r - 12, r + 12), 0xffffff, 0.001, { op: 'rotate' });
    const a = info.rot;
    flat(ring(0, 7, 20).map(([x, y]) => [x + r * Math.cos(a), y + r * Math.sin(a)]), 0xffb547, 1, { op: 'rotate' });
  } else if (state.mode === 'scale') {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of info.poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const px = (v, c) => (v - c) * state.ppm;
    const X0 = px(x0, info.c[0]) - 6, X1 = px(x1, info.c[0]) + 6, Y0 = px(y0, info.c[1]) - 6, Y1 = px(y1, info.c[1]) + 6;
    for (const [ax, ay, bx, by] of [[X0, Y0, X1, Y0], [X1, Y0, X1, Y1], [X1, Y1, X0, Y1], [X0, Y1, X0, Y0]]) {
      const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 10));
      for (let i = 0; i < n; i += 2) {   // dashed box
        const t0 = i / n, t1 = Math.min(1, (i + 1) / n), sx = ax + (bx - ax) * t0, sy = ay + (by - ay) * t0, ex = ax + (bx - ax) * t1, ey = ay + (by - ay) * t1;
        flat(Math.abs(ex - sx) > Math.abs(ey - sy) ? rect(sx, sy - 0.75, ex, sy + 0.75) : rect(sx - 0.75, sy, sx + 0.75, ey), 0x38d0ff, 0.7);
      }
    }
    for (const [x, y] of [[X0, Y0], [X1, Y0], [X1, Y1], [X0, Y1]]) {
      flat(rect(x - 6, y - 6, x + 6, y + 6), 0x38d0ff, 1, { op: 'scale' });
      flat(rect(x - 14, y - 14, x + 14, y + 14), 0xffffff, 0.001, { op: 'scale' });
    }
  }
}

let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  downAt = [e.clientX, e.clientY];
  if (e.button !== 0 || state.tool || state.picking || state.walk || !state.layout) return;
  ray(e);
  const gh = state.mode !== 'select' ? raycaster.intersectObjects(gizmoPick)[0] : null;
  let axis = null;
  if (gh) axis = gh.object.userData.gizmo.axis ?? null;
  else {
    const hit = raycaster.intersectObjects([...(groups.exhibits.visible ? pickables : []), ...(groups.walls.visible ? wallPickables : [])])[0];
    if (!hit) return;
    if (hit.object.userData.wall) selectWall(hit.object.userData.wall); else select(hit.object.userData.piece.id);
  }
  if (state.mode === 'select') return;   // select only: dragging still turns and pans the view
  const info = selectionInfo(), g = groundAt(e);
  if (!info || !g) return;
  if (state.mode === 'rotate' && info.wallPiece) { flash('Wall pieces face into their gallery; move them along a wall instead.'); return; }
  if (info.obj.kind === 'straight') { flash(STRAIGHT_NOTE); return; }
  state.drag = { type: info.type, id: info.id, op: state.mode, axis, g0: g, c: info.c, base: structuredClone(info.obj),
    off: [info.c[0] - g[0], info.c[1] - g[1]], piece: null, wall: null, issues: [] };
  controls.enabled = false;
  renderer.domElement.setPointerCapture(e.pointerId);
});

/** D37: the selection as it would be with the drag so far (plan point g). */
function dragged(d, g) {
  const snap = state.snapOn;
  const angle = () => {
    let a = Math.atan2(g[1] - d.c[1], g[0] - d.c[0]) - Math.atan2(d.g0[1] - d.c[1], d.g0[0] - d.c[0]);
    const step = (snap ? 15 : 1) * (Math.PI / 180);
    return Math.round(a / step) * step;
  };
  const factor = () => {
    const f = Math.hypot(g[0] - d.c[0], g[1] - d.c[1]) / Math.max(0.2, Math.hypot(d.g0[0] - d.c[0], d.g0[1] - d.c[1]));
    return Math.min(5, Math.max(0.2, snap ? Math.round(f * 20) / 20 : Math.round(f * 100) / 100));
  };
  const moved = () => {
    let q = [g[0] + d.off[0], g[1] + d.off[1]];
    if (d.axis === 'x') q[1] = d.c[1];
    if (d.axis === 'y') q[0] = d.c[0];
    if (snap && state.grid > 0) {
      const sq = snapToGrid(q, state.grid);
      q = [d.axis === 'y' ? q[0] : sq[0], d.axis === 'x' ? q[1] : sq[1]];
    }
    return q;
  };
  if (d.type === 'piece') {
    if (d.op === 'move') return movePiece(state.layout, state.placement, d.id, moved());
    const piece = d.op === 'rotate' ? { ...d.base, rot: d.base.rot + angle() } : scalePiece(d.base, factor());
    return { piece, issues: pieceIssues(state.layout, state.placement, piece), note: d.op === 'rotate' ? `${norm360(piece.rot)}°` : `× ${factor().toFixed(2)} · ${piece.w.toFixed(2)} × ${piece.d.toFixed(2)} × ${piece.h.toFixed(2)} m` };
  }
  let w;
  if (d.op === 'move') { const q = moved(); w = transformWall(d.base, { dx: q[0] - d.c[0], dy: q[1] - d.c[1] }); }
  else if (d.op === 'rotate') w = transformWall(d.base, { rot: angle(), about: d.c });
  else w = transformWall(d.base, { scale: factor(), about: d.c });
  return { wall: w, issues: wallIssues(state.layout, state.placement, w), note: d.op === 'rotate' ? `${Math.round(angle() * DEG)}°` : d.op === 'scale' ? `× ${factor().toFixed(2)} · ${polylineLength(w.pts).toFixed(2)} m long` : '' };
}

renderer.domElement.addEventListener('pointerup', (e) => {
  const d = state.drag;
  if (d) {
    state.drag = null;
    controls.enabled = true;
    showSnap(null);
    tip.style.display = 'none';
    const name = d.type === 'wall' ? `Wall ${d.id}` : state.program.pieces[programIndex(d.id)]?.name ?? d.id;
    const verb = { move: 'moved', rotate: 'turned', scale: 'scaled' }[d.op];
    const blocking = d.issues.filter((i) => BLOCKING.includes(i));
    if (d.piece) {
      if (blocking.length) { refreshPiece(placedById(d.id)); flash(`<span class="no">Put back:</span> the piece ${esc(issueText(blocking))}.`); }
      else if (d.op === 'scale') commitScaledPiece(d.piece, `${name} ${verb}`);
      else commitPiece(d.piece, `${name} ${verb}`);
      tint(d.id, 'selected');
    } else if (d.wall) {
      if (blocking.length) { refreshWall(wallById(d.id)); flash(`<span class="no">Put back:</span> the wall ${esc(blocking.map((i) => WALL_ISSUE[i]).join('; '))}.`); }
      else commitWall(d.wall, `${name} ${verb}`);
      tintWall(d.id, 'selected');
    }
    updateGizmo();
    return;
  }
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
  if (state.tool) {   // D35: add a point
    const g = groundAt(e);
    if (!g) return;
    const q = snapPoint(g).p, pts = state.draft.pts, last = pts.at(-1);
    if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) > 1e-6) pts.push(q);
    if (state.draft.type === 'arc' && pts.length === 3) return finishDraft();
    renderMeasures();
    return;
  }
  ray(e);
  if (state.walk && !state.picking) {   // M11: click an agent to open its window
    const id = state.walk.pick(raycaster);
    if (id) { state.walk.openWindow(id); state.walk.uiTick(); }
    return;
  }
  if (!state.picking) {   // a click on empty floor deselects
    if (!raycaster.intersectObjects(pickables)[0]) deselect();
    return;
  }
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
renderer.domElement.addEventListener('dblclick', (e) => { if (state.tool) { e.preventDefault(); finishDraft(); } });
const tip = $('#hover-tip');
renderer.domElement.addEventListener('pointermove', (e) => {
  const g = groundAt(e);
  out('coords').textContent = g ? `X ${g[0].toFixed(2)}  Y ${g[1].toFixed(2)} m` : '';
  if (state.drag && g) {   // D32, D37: drag with live validation
    const d = state.drag, res = dragged(d, g);
    if (!res) return;
    d.issues = res.issues;
    const bad = res.issues.some((i) => BLOCKING.includes(i)), how = bad ? 'bad' : res.issues.length ? 'warn' : 'selected';
    let at;
    if (d.type === 'piece') { d.piece = res.piece; refreshPiece(res.piece); tint(d.id, how); at = [res.piece.x, res.piece.y]; }
    else { d.wall = res.wall; refreshWall(res.wall); tintWall(d.id, how); at = wallCentre(res.wall); }
    gizmo.position.copy(P(at[0], at[1], 0.09));
    if (d.op === 'move') showSnap(state.snapOn && state.grid > 0 ? { p: at, kind: 'grid' } : null);
    const txt = d.type === 'piece' ? issueText(res.issues) : res.issues.map((i) => WALL_ISSUE[i]).join('; ');
    tip.innerHTML = `<b>${res.note || `${at[0].toFixed(2)}, ${at[1].toFixed(2)}`}</b>${res.issues.length ? ` · <span class="${bad ? 'no' : 'warn'}">${esc(txt)}</span>` : ''}`;
    tip.style.display = 'block'; tip.style.left = `${e.clientX + 14}px`; tip.style.top = `${e.clientY + 14}px`;
    return;
  }
  if (state.tool) {
    const sp = g ? snapPoint(g) : null;
    state.hover = sp?.p ?? null;
    showSnap(sp?.kind ? sp : null);
    if (state.draft?.pts.length) renderMeasures();
    tip.style.display = 'none';
    return;
  }
  ray(e);
  if (!state.walk && state.mode !== 'select' && raycaster.intersectObjects(gizmoPick)[0]) {
    renderer.domElement.style.cursor = state.mode === 'move' ? 'move' : state.mode === 'rotate' ? 'grab' : 'nwse-resize';
    tip.style.display = 'none';
    return;
  }
  const hit = raycaster.intersectObjects([...(groups.exhibits.visible ? pickables : []), ...(groups.walls.visible ? wallPickables : [])])[0];
  if (!hit) { tip.style.display = 'none'; renderer.domElement.style.cursor = ''; return; }
  renderer.domElement.style.cursor = state.walk ? '' : state.mode === 'select' ? 'pointer' : 'move';
  if (hit.object.userData.wall) {
    const w = wallById(hit.object.userData.wall);
    tip.innerHTML = `<b>${esc(WALL_KIND_TEXT[w.kind] ?? 'Wall')}</b> · ${polylineLength(w.pts).toFixed(2)} m long, ${w.h.toFixed(1)} m high`;
    tip.style.display = 'block'; tip.style.left = `${e.clientX + 14}px`; tip.style.top = `${e.clientY + 14}px`;
    return;
  }
  const p = hit.object.userData.piece;
  const row = state.result?.rows.find((x) => x.id === p.id);
  tip.innerHTML = `<b>${esc(p.name)}</b> · ${esc(p.kind)}${p.model ? ' (3D model)' : ''} · ${p.w.toFixed(2)} × ${p.d.toFixed(2)} × ${p.h.toFixed(2)} m · priority ${p.priority}${
    row ? `<br>perception ${row.perception.toFixed(2)} (expected ${row.expected.toFixed(2)}) · seen ${row.viewTime.toFixed(1)} s · interest ${Math.round(row.interest * 100)}%` : ''}`;
  tip.style.display = 'block';
  tip.style.left = `${e.clientX + 14}px`;
  tip.style.top = `${e.clientY + 14}px`;
});

// ---------------------------------------------------------------------------------------------
// Menus, keys
// ---------------------------------------------------------------------------------------------
function closeMenus(except = null) {
  for (const m of document.querySelectorAll('#toolbar .menu')) {
    if (m === except) continue;
    m.querySelector('.menu-pop').hidden = true;
    m.querySelector('.menu-btn').setAttribute('aria-expanded', 'false');
  }
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#toolbar .menu')) closeMenus();
  if (!e.target.closest('#help, [data-act="help"]')) { $('#help').hidden = true; $('[data-act="help"]').setAttribute('aria-expanded', 'false'); }
});

window.addEventListener('resize', fitView);
window.addEventListener('keydown', (e) => {
  if (e.target.closest('input:not([type=checkbox]):not([type=radio]), select, textarea')) return;
  const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
  if (mod && k === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (mod && k === 'y') { e.preventDefault(); return redo(); }
  if (mod || e.altKey) return;
  if (e.key === 'Escape') {
    closeMenus(); $('#help').hidden = true;
    if (state.drag) return cancelDrag();
    if (state.tool) { if (state.draft.pts.length) { state.draft.pts = []; renderMeasures(); toolHint(); } else setTool(null); return; }
    if (state.walk?.wins.length) return state.walk.closeWindow(state.walk.wins.at(-1).id);
    if (state.selected) return deselect();
    return;
  }
  if (e.key === 'Enter' && state.tool) { e.preventDefault(); return finishDraft(); }
  if ((e.key === 'Backspace' || e.key === 'Delete') && state.tool) { e.preventDefault(); state.draft.pts.pop(); return renderMeasures(); }
  if ((e.key === 'Backspace' || e.key === 'Delete') && state.selWall) { e.preventDefault(); return commitWall(wallById(state.selWall), `Wall ${state.selWall} deleted`, { remove: true }); }
  if (e.key === ' ' && state.walk) { e.preventDefault(); $('[data-act="walk-pause"]').click(); return; }
  if (k === 't') return setView('plan');
  if (k === 'i') return setView('axo');
  if (k === 'p') return setView('persp');
  if (k === 'z') return zoomExtents();
  if (k === 'd') return setTool('dist');
  if (k === 'a') return setTool('area');
  if (k === 'l') return setTool('wall');
  if (k === 'c') return setTool('arc');
  if (k === 'q') return setMode('select');
  if (k === 'w') return setMode('move');
  if (k === 'e') return setMode('rotate');
  if (k === 'r') return setMode('scale');
  if (e.key === '[' || e.key === ']') return rotateSelected(e.key === ']' ? 15 : -15);
  if (k === 's') { state.snapOn = !state.snapOn; flash(`Snapping ${state.snapOn ? 'on' : 'off'}.`, 1500); return; }
});
new ResizeObserver(fitView).observe($('#drawer'));

// ---------------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------------
renderProgram();
renderLayers();
renderLayersMenu();
renderSnapMenu();
updateUndoButtons();
fitView();
renderSite();
quickLayout();
renderRules();
const clock = new THREE.Clock();
(function loop() {
  requestAnimationFrame(loop);
  const dt = clock.getDelta();
  updateWalk(dt);
  controls.update();
  renderer.render(scene, cam);
  labels.render(scene, cam);
  updateOverlay();
  if (!state.drag) updateGizmo(false);   // follows zoom
})();

// Read-only handle for tests and the console.
window.designer = {
  state, setSite, quickLayout, emergeLayout, evaluateLayout, setView, setTool, select, undo, redo, zoomExtents,
  exportOBJ: () => exportOBJ(state.layout, state.placement),
  exportDXF: () => exportDXF(state.layout, state.placement, { measures: state.measures }),
  export3dm: async () => export3dm(state.layout, state.placement, await loadRhino()),
  walk: () => state.walk, crowd: () => state.walk?.crowd, makeSite, pieceIssues: (p) => pieceIssues(state.layout, state.placement, p),
  galleryAt: (x, y) => galleryAt(state.layout, [x, y]), cam: () => cam,
  wallIssues: (w) => wallIssues(state.layout, state.placement, w), setMode, selectWall,
  layerSize: (k) => groups[k].children.length, layerVisible: (k) => groups[k].visible, clipping: () => renderer.clippingPlanes.length,
  /** Screen pixel of plan point (x, y) at height h, e.g. to click it from a test. */
  screenOf(x, y, h = 0) {
    const v = P(x, y, h).project(cam), r = renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  },
};
