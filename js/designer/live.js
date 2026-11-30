// The designer's live view of the crowd (docs/DESIGNER.md D29): agents, their marks, windows and logs.
// It shows everything the simulation page shows about its agents, inside a designed layout.

import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { Crowd, SCREEN_RADIUS, footprintDistance } from './crowd.js';
import { footprintPolygon, offsetOutline } from './shapes.js';
import { PREP_STYLE, PREPOSITIONS, describe } from '../movement.js';
import { PERSONAL_SPACE_M } from '../proximity.js';
import { PHASE_LABEL } from '../explorer.js';
import { FORGET_BELOW, HALF_LIFE } from '../memory.js';

export const LOG_CATEGORY = {
  rule: 'rules', off: 'rules', action: 'rules', warn: 'rules', prox: 'proximity', enter: 'location',
  move: 'movement', explore: 'exploration', run: 'exploration',
};
const MAX_WINDOWS = 3;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const P = (x, y, h = 0) => new THREE.Vector3(x, h, -y);

export class LiveView {
  constructor({ scene, layout, placement, pieceMeshes, screenRings = new Map(), visitors = 10, windowsEl, seed = 7, visits = 4, away = 90, flow = true }) {
    this.screenRings = screenRings;   // D34: the screens' 2.5 m ranges, lit while ON
    this.scene = scene;
    this.layout = layout;
    this.placement = placement;
    this.pieceMeshes = pieceMeshes;
    this.windowsEl = windowsEl;
    // D38: visitors come back for several visits (memory fading while they are away), and new ones keep arriving
    this.crowd = new Crowd(layout, placement, { seed, visitors, every: 4, revisitGap: away, visits, flow });
    this.group = new THREE.Group();
    scene.add(this.group);
    this.agentObj = new Map();     // id → { body, cone, ring, label }
    this.speed = 1;
    this.paused = false;
    this.conesForAll = false;
    this.linesForAll = false;
    this.spaceForAll = false;      // D34: personal-space rings for every agent, not only stopped ones
    this.wins = [];                // [{ id, el, shown }]
    this.pickables = [];
    this.pieceName = new Map(layout.program.pieces.map((p) => [p.id, p.name]));
    this.pieceById = new Map(placement.placed.map((p) => [p.id, p]));

    const lineMat = (color, dashed = false) => (dashed
      ? new THREE.LineDashedMaterial({ color, dashSize: 0.3, gapSize: 0.2, transparent: true, opacity: 0.9 })
      : new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
    this.mvLines = Object.fromEntries(Object.entries(PREP_STYLE).map(([k, st]) => {
      const l = new THREE.LineSegments(new THREE.BufferGeometry(), lineMat(st.color, k === 'away'));
      l.frustumCulled = false; this.group.add(l); return [k, l];
    }));
    this.dispatch = new THREE.LineSegments(new THREE.BufferGeometry(), lineMat(0xffb547, true));
    this.dispatch.frustumCulled = false;
    this.guardRings = new THREE.LineSegments(new THREE.BufferGeometry(), lineMat(0xff5d6c));
    this.guardRings.frustumCulled = false;
    this.group.add(this.dispatch, this.guardRings);
    this.buildMapOverlay();
  }

  dispose() {
    this.scene.remove(this.group);
    this.group.traverse((o) => {
      if (o.isCSS2DObject) o.element.remove();
      o.geometry?.dispose?.();
      if (o.material) { o.material.map?.dispose?.(); o.material.dispose?.(); }
    });
    for (const w of this.wins) w.el.remove();
    this.wins = [];
    for (const [id, m] of this.pieceMeshes) if (m.material.userData.base !== undefined) m.material.emissive.setHex(m.material.userData.base);
    for (const r of this.screenRings.values()) { r.material.opacity = 0.35; r.material.color.setHex(0x7fb6ff); }
  }

  // --- simulation ----------------------------------------------------------------------------
  update(dt) {
    if (!this.paused) {
      const steps = Math.max(1, Math.round((Math.min(dt, 0.05) * this.speed) / 0.05));
      const h = (Math.min(dt, 0.05) * this.speed) / steps;
      for (let i = 0; i < steps; i++) this.crowd.step(h);
    }
    this.render();
  }

  addVisitor() { return this.crowd.addVisitor(); }
  addStaff() { return this.crowd.addStaff(); }

  // --- drawing -------------------------------------------------------------------------------
  objFor(a) {
    let o = this.agentObj.get(a.id);
    if (o) return o;
    const staff = a.role === 'staff';
    const hue = staff ? 0.11 : ((this.agentObj.size * 47) % 360) / 360;
    const color = new THREE.Color().setHSL(hue, staff ? 0.9 : 0.6, staff ? 0.6 : 0.62);
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.9, 4, 10), new THREE.MeshStandardMaterial({ color, roughness: 0.6 }));
    body.userData.agent = a.id;
    body.castShadow = true;
    const cone = new THREE.Mesh(new THREE.CircleGeometry(6, 20, -Math.PI / 3, (2 * Math.PI) / 3),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.09, depthWrite: false, side: THREE.DoubleSide }));
    cone.renderOrder = 3;
    const ring = new THREE.Mesh(new THREE.RingGeometry(PERSONAL_SPACE_M / 2 - 0.05, PERSONAL_SPACE_M / 2, 32),
      new THREE.MeshBasicMaterial({ color: 0xffb547, transparent: true, opacity: 0.85, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    const el = document.createElement('div');
    el.className = `lbl visitor${staff ? ' staff' : ''}`;
    const label = new CSS2DObject(el);
    this.group.add(body, cone, ring, label);
    this.pickables.push(body);
    o = { body, cone, ring, label, el, color };
    this.agentObj.set(a.id, o);
    return o;
  }

  render() {
    const c = this.crowd;
    const open = new Set(this.wins.map((w) => w.id));
    if (this.agentObj.size > c.agents.length) {   // visitors dropped from the floor
      const live = new Set(c.agents.map((a) => a.id));
      for (const [id, o] of this.agentObj) {
        if (live.has(id)) continue;
        for (const m of [o.body, o.cone, o.ring, o.label]) { this.group.remove(m); if (m.isCSS2DObject) m.element.remove(); m.geometry?.dispose?.(); m.material?.dispose?.(); }
        this.pickables.splice(this.pickables.indexOf(o.body), 1);
        this.agentObj.delete(id);
      }
    }
    for (const a of c.agents) {
      const o = this.objFor(a);
      const show = c.active(a);
      o.body.visible = o.label.visible = show;
      if (!show) { o.cone.visible = o.ring.visible = false; continue; }
      o.body.position.copy(P(a.pos[0], a.pos[1], 0.67));
      o.label.position.copy(P(a.pos[0], a.pos[1], 1.75));
      o.cone.visible = a.role === 'visitor' && (this.conesForAll || open.has(a.id));
      o.cone.position.copy(P(a.pos[0], a.pos[1], 0.05));
      o.cone.rotation.set(-Math.PI / 2, 0, a.gaze);
      o.ring.visible = !!a.stopFor || this.spaceForAll;
      o.ring.material.color.setHex(a.stopFor ? 0xffb547 : 0x8592a3);
      o.ring.material.opacity = a.stopFor ? 0.85 : 0.35;
      o.ring.position.copy(P(a.pos[0], a.pos[1], 0.04));
      // label: the agent, and its primary movement relation (M10)
      const rel = c.tracker.primaryOf(a.id);
      const glyph = rel ? `<span class="mv-k ${rel.preposition}">${PREP_STYLE[rel.preposition].glyph}</span> ${esc(this.pieceName.get(rel.entity) ?? rel.entity)}` : '';
      // D38: for 8 s after a visitor forgets or mixes up places, its label says so
      const fl = a.flash && c.t - a.flash.t < 8 ? a.flash : null;
      const flash = fl ? `<span class="mem-flash ${fl.kind}">${fl.kind === 'forgot' ? '⌀ forgot' : '≈ mixed up'} ${esc(fl.text.length > 38 ? `${fl.text.slice(0, 36)}…` : fl.text)}</span>` : '';
      const html = `${esc(a.id)}${a.ex ? `<sup>${a.ex.run}</sup>` : ''}${a.stopFor ? ' ⏸' : ''}${a.mode === 'duty' ? ' ⚑' : ''}${glyph ? ` ${glyph}` : ''}${flash}`;
      if (o.el.innerHTML !== html) o.el.innerHTML = html;
    }
    // screens (the power-on rule)
    for (const s of c.screens) {
      const m = this.pieceMeshes.get(s.id);
      if (!m) continue;
      if (m.material.userData.base === undefined) m.material.userData.base = m.material.emissive.getHex();
      m.material.emissive.setHex(s.on ? 0x2f8f6a : m.material.userData.base);
      const ring = this.screenRings.get(s.id);
      if (ring) { ring.material.opacity = s.on ? 0.95 : 0.35; ring.material.color.setHex(s.on ? 0x4fe0a8 : 0x7fb6ff); }
    }
    this.drawMovementLines(open);
    this.drawGuard();
  }

  drawMovementLines(open) {
    const c = this.crowd;
    const pts = Object.fromEntries(PREPOSITIONS.map((k) => [k, []]));
    const posOf = (id) => this.pieceById.get(id) ? [this.pieceById.get(id).x, this.pieceById.get(id).y] : c.byId.get(id)?.pos;
    for (const a of c.agents) {
      if (!c.active(a) || !(this.linesForAll || open.has(a.id))) continue;
      for (const r of c.tracker.relationsOf(a.id)) {
        const e = posOf(r.entity);
        if (!e) continue;
        if (r.preposition === 'around') {
          const rad = Math.hypot(a.pos[0] - e[0], a.pos[1] - e[1]);
          const a0 = Math.atan2(a.pos[1] - e[1], a.pos[0] - e[0]), sweep = (r.direction === 'clockwise' ? -1 : 1) * Math.PI / 2;
          for (let i = 0; i < 12; i++) {
            const t0 = a0 + (sweep * i) / 12, t1 = a0 + (sweep * (i + 1)) / 12;
            const p0 = P(e[0] + rad * Math.cos(t0), e[1] + rad * Math.sin(t0), 0.1), p1 = P(e[0] + rad * Math.cos(t1), e[1] + rad * Math.sin(t1), 0.1);
            pts.around.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
          }
        } else {
          const p0 = P(a.pos[0], a.pos[1], 0.1), p1 = P(e[0], e[1], 0.1);
          pts[r.preposition].push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
        }
      }
    }
    for (const [k, l] of Object.entries(this.mvLines)) {
      l.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts[k], 3));
      if (k === 'away') l.computeLineDistances();
    }
  }

  drawGuard() {
    const c = this.crowd, d = [], rings = [];
    for (const [vid, call] of c.guard.calls) {
      const v = c.byId.get(vid), s = call.staff && c.byId.get(call.staff), p = this.pieceById.get(call.artwork);
      if (v && s) { const a = P(v.pos[0], v.pos[1], 0.12), b = P(s.pos[0], s.pos[1], 0.12); d.push(a.x, a.y, a.z, b.x, b.y, b.z); }
      if (p) {   // D34: the breached guard ring, 1 m outside the piece's footprint
        const ring = offsetOutline(footprintPolygon(p), 1);
        for (let i = 0; i < ring.length; i++) {
          const q0 = P(...ring[i], 0.06), q1 = P(...ring[(i + 1) % ring.length], 0.06);
          rings.push(q0.x, q0.y, q0.z, q1.x, q1.y, q1.z);
        }
      }
    }
    this.dispatch.geometry.setAttribute('position', new THREE.Float32BufferAttribute(d, 3));
    this.dispatch.computeLineDistances();
    this.guardRings.geometry.setAttribute('position', new THREE.Float32BufferAttribute(rings, 3));
  }

  // --- the selected visitor's map (EXPLORATION.md E11, PLACE_MEMORY.md PM9) ---------------------
  buildMapOverlay() {
    const w = this.crowd.walls;
    this.fogData = new Uint8Array(w.nx * w.ny * 4);
    this.fogTex = new THREE.DataTexture(this.fogData, w.nx, w.ny, THREE.RGBAFormat);
    this.fogTex.magFilter = THREE.NearestFilter;
    this.fog = new THREE.Mesh(new THREE.PlaneGeometry(w.nx / 2, w.ny / 2), new THREE.MeshBasicMaterial({ map: this.fogTex, transparent: true, depthWrite: false }));
    this.fog.rotation.x = -Math.PI / 2;
    this.fog.position.copy(P(w.nx / 4, w.ny / 4, 0.025));
    this.fog.renderOrder = 2;
    this.trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ transparent: true, opacity: 0.85 }));
    this.marks = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xe8edf3, transparent: true, opacity: 0.7 }));
    this.route = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ color: 0xe8edf3, dashSize: 0.35, gapSize: 0.2 }));
    for (const o of [this.trail, this.marks, this.route]) o.frustumCulled = false;
    this.mapGroup = new THREE.Group();
    this.mapGroup.add(this.fog, this.trail, this.marks, this.route);
    this.mapGroup.visible = false;
    this.group.add(this.mapGroup);
  }

  mapAgent() {
    for (let i = this.wins.length - 1; i >= 0; i--) { const a = this.crowd.byId.get(this.wins[i].id); if (a?.ex && this.crowd.active(a)) return a; }
    return null;
  }

  updateMapOverlay() {
    const a = this.mapAgent();
    this.mapGroup.visible = !!a;
    if (!a) return;
    const ex = a.ex, w = this.crowd.walls, t = this.crowd.t, o = this.agentObj.get(a.id);
    const col = o.color, [r, g, b] = [col.r, col.g, col.b].map((x) => Math.round(Math.min(1, x) * 255));
    const alpha = new Map([...ex.traces.keys()].map((room) => [room, Math.round(14 + 50 * ex.roomStrength(room, t))]));
    for (let k = 0; k < w.nx * w.ny; k++) {
      const q = k * 4;
      if (!w.room[k]) { this.fogData[q + 3] = 0; continue; }
      if (!ex.map.seen[k]) { this.fogData.set([9, 11, 15, 185], q); continue; }
      this.fogData.set([r, g, b, alpha.get(w.room[k]) ?? 30], q);
    }
    this.fogTex.needsUpdate = true;
    this.trail.geometry.setFromPoints(ex.trail.map(([x, y]) => P(x, y, 0.07)));
    this.trail.material.color.copy(col);
    const pts = [];
    const seg = (p, q) => { const A = P(p[0], p[1], 0.08), B = P(q[0], q[1], 0.08); pts.push(A.x, A.y, A.z, B.x, B.y, B.z); };
    const circle = (c0, rr, n = 16) => { for (let i = 0; i < n; i++) { const t0 = (i / n) * 2 * Math.PI, t1 = ((i + 1) / n) * 2 * Math.PI; seg([c0[0] + rr * Math.cos(t0), c0[1] + rr * Math.sin(t0)], [c0[0] + rr * Math.cos(t1), c0[1] + rr * Math.sin(t1)]); } };
    for (const [id, xy] of ex.entities) if (ex.map.viewTime.has(id)) circle(xy, 0.6);
    for (const [id, bxy] of ex.belief) {   // PM9: where it believes a landmark is, joined to the truth
      const txy = ex.entities.get(id);
      if (Math.hypot(bxy[0] - txy[0], bxy[1] - txy[1]) <= 0.3) continue;
      circle(bxy, 0.3, 10); seg(bxy, txy);
    }
    this.marks.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const stops = ex.phase === 'route' ? ex.routeAhead().filter((s) => !s.done) : [];
    const line = stops.length ? [a.pos, ...stops.map((s) => s.xy), ex.exit] : [];
    this.route.geometry.setFromPoints(line.map(([x, y]) => P(x, y, 0.09)));
    this.route.computeLineDistances();
  }

  // --- windows (MOVEMENT_PREPOSITIONS.md M11) --------------------------------------------------
  pick(raycaster) {
    const hit = raycaster.intersectObjects(this.pickables.filter((m) => m.visible))[0];
    return hit ? hit.object.userData.agent : null;
  }

  openWindow(id) {
    let w = this.wins.find((x) => x.id === id);
    if (w) { this.wins.splice(this.wins.indexOf(w), 1); this.wins.push(w); this.windowsEl.append(w.el); return; }
    if (this.wins.length >= MAX_WINDOWS) this.closeWindow(this.wins[0].id);
    const el = document.createElement('section');
    el.className = 'win panel';
    el.dataset.agent = id;
    el.setAttribute('aria-label', `${id} window`);
    el.innerHTML = `<header class="win-head"><span class="chip visitor" data-f="role"></span><b>${esc(id)}</b><span class="win-sub" data-f="sub"></span>
      <button class="x" data-win-close="${esc(id)}" title="Close (Esc)" aria-label="Close">×</button></header>
      <div class="win-prox" data-f="prox"></div><div class="win-move" data-f="move"></div><div class="win-mem" data-f="mem"></div><div class="win-explore" data-f="explore"></div>
      <div class="win-cap">Activity</div><ol class="act" data-act></ol>`;
    this.windowsEl.append(el);
    w = { id, el, shown: 0 };
    this.wins.push(w);
    this.renderWindow(w);
  }

  closeWindow(id) {
    const i = this.wins.findIndex((x) => x.id === id);
    if (i < 0) return;
    this.wins[i].el.remove();
    this.wins.splice(i, 1);
  }

  renderWindow(w) {
    const c = this.crowd, a = c.byId.get(w.id);
    if (!a) return;
    const f = {};
    f.role = a.role === 'staff' ? 'Staff' : 'Visitor';
    const call = [...c.guard.calls].find(([vid, x]) => vid === a.id || x.staff === a.id);
    f.sub = `${esc(c.galleryName.get(a.room) ?? (a.away ? 'away' : '—'))}${a.gone ? ' · left' : a.away ? ' · away until the next visit' : ''}${a.stopFor ? ` · ⏸ stopped for ${esc(a.stopFor.id)}` : ''}${
      a.mode === 'duty' ? ' · on call' : a.mode === 'step' ? ' · stepping back' : a.mode === 'aside' ? ' · giving way' : ''}`;
    f.prox = this.proximityLine(a);
    f.mem = this.memoryBars(a);
    const rels = [...c.tracker.relationsOf(a.id)].sort((x, y) => PREPOSITIONS.indexOf(x.preposition) - PREPOSITIONS.indexOf(y.preposition) || x.distance - y.distance);
    f.move = rels.length ? rels.slice(0, 6).map((r) => `<span class="mv-chip ${r.preposition}" title="${esc(describe(a.id, { ...r, entity: this.pieceName.get(r.entity) ?? r.entity }))}">${PREP_STYLE[r.preposition].glyph} ${esc(this.pieceName.get(r.entity) ?? r.entity)}</span>`).join('')
      : '<span class="rel">no movement relation right now</span>';
    if (a.ex) {
      const ex = a.ex, cnt = ex.counts, pct = Math.round(cnt.coverage * 100), mem = ex.memoryStats(c.t);
      f.explore = `<div class="ex-line"><b>Run ${ex.run}</b> · ${PHASE_LABEL[ex.phase]} · ${pct}% seen</div><div class="bar ex-bar"><i style="width:${pct}%"></i></div>
        <div class="ex-counts">galleries ${cnt.rooms}/${this.layout.galleries.length} · pieces ${ex.map.viewTime.size}/${this.placement.placed.length}</div>
        ${mem.known ? `<div class="ex-counts">memory: ${mem.remembered}/${mem.known} galleries remembered${mem.mixed ? ` · <span class="warn">${mem.mixed} mixed up</span>` : ''}</div>` : ''}
        ${ex.stops.length ? `<div class="ex-route">${ex.stops.map((s, i) => `<span class="${s.done || s.skipped ? 'done' : i === ex.stopIndex ? 'now' : ''}">${s.done ? '✓' : s.skipped ? '✗' : i + 1} ${esc(this.pieceName.get(s.id) ?? s.id)}${!s.done && i === ex.stopIndex && !s.found ? ' (looking)' : ''}</span>`).join('<i>→</i>')}</div>` : ''}`;
    } else {
      f.explore = `<span class="rel">staff: knows the building${call ? ` · on a call to ${esc(call[0])} at ${esc(this.pieceName.get(call[1].artwork) ?? call[1].artwork)}` : ''}</span>`;
    }
    for (const node of w.el.querySelectorAll('[data-f]')) if (node.innerHTML !== f[node.dataset.f]) node.innerHTML = f[node.dataset.f];
    const list = c.activity.get(a.id) ?? [];
    const ol = w.el.querySelector('[data-act]');
    if (w.shown > list.length) { w.shown = 0; ol.innerHTML = ''; }
    for (let i = w.shown; i < list.length; i++) {
      const li = document.createElement('li');
      li.className = list[i].type;
      li.innerHTML = `<time>${list[i].t.toFixed(1)}s</time>${esc(list[i].text)}`;
      ol.prepend(li);
    }
    while (ol.children.length > 80) ol.lastChild.remove();
    w.shown = list.length;
  }

  /**
   * D38: how strongly the visitor remembers each gallery it knows, fading as time passes, with the
   * forgetting line at 20%: below it, the gallery is forgotten when the next visit starts.
   */
  memoryBars(a) {
    if (!a.ex) return '';
    const ex = a.ex, t = this.crowd.t;
    const rows = this.layout.galleries.filter((g) => ex.traces.has(g.id)).map((g) => {
      const s = ex.roomStrength(g.id, t), known = ex.map.rooms.includes(g.id), tr = ex.traces.get(g.id);
      const half = HALF_LIFE * (1 + tr.visits);
      return `<div class="mem-row${known ? '' : ' gone'}${s < FORGET_BELOW && known ? ' weak' : ''}" title="${esc(g.name)}: ${Math.round(s * 100)}% · ${tr.visits} visit${tr.visits === 1 ? '' : 's'} · fades by half every ${Math.round(half)} s${known ? '' : ' · forgotten'}">
        <span>${esc(g.id)}</span><div class="mem-bar"><i style="width:${Math.round(s * 100)}%"></i><b style="left:${FORGET_BELOW * 100}%"></b></div><small>${known ? `${Math.round(s * 100)}%` : 'forgotten'}</small></div>`;
    });
    if (!rows.length) return '';
    const away = a.away && !a.gone ? ` · away, back in ${Math.max(0, Math.ceil(a.awayUntil - t))} s` : '';
    return `<div class="win-cap">Memory of galleries <span class="rel">visit ${ex.run}${away}</span></div>${rows.join('')}`;
  }

  /** D34: how close the agent is to the nearest agent, footprint and screen, against the rules. */
  proximityLine(a) {
    const c = this.crowd;
    if (!c.active(a)) return '';
    let na = null;
    for (const o of c.agents) {
      if (o === a || !c.active(o)) continue;
      const d = Math.hypot(o.pos[0] - a.pos[0], o.pos[1] - a.pos[1]);
      if (!na || d < na.d) na = { id: o.id, d };
    }
    let np = null;
    for (const p of this.placement.placed) {
      if (p.wall) continue;
      const d = footprintDistance(a.pos, p);
      if (!np || d < np.d) np = { id: p.id, d };
    }
    const sc = c.screens.map((s) => ({ s, d: Math.hypot(s.piece.x - a.pos[0], s.piece.y - a.pos[1]) })).sort((x, y) => x.d - y.d)[0];
    const bit = (txt, d, lim) => `<span class="${d < lim ? 'warn' : ''}">${txt} <b>${d.toFixed(2)} m</b></span>`;
    const parts = [];
    if (na) parts.push(bit(`nearest agent ${esc(na.id)}`, na.d, PERSONAL_SPACE_M));
    if (np && a.role === 'visitor') parts.push(bit(`${esc(this.pieceName.get(np.id) ?? np.id)} footprint`, np.d, 1));
    if (sc && a.role === 'visitor') parts.push(`<span class="${sc.d <= SCREEN_RADIUS ? 'ok' : ''}">${esc(this.pieceName.get(sc.s.id) ?? sc.s.id)} <b>${sc.d.toFixed(1)} m</b>${sc.s.on ? ' (on)' : ''}</span>`);
    return parts.join(' · ');
  }

  /** Called a few times a second: windows, the map overlay. */
  uiTick() {
    for (const w of this.wins) this.renderWindow(w);
    this.updateMapOverlay();
  }
}
