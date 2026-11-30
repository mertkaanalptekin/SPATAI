// DXF plan export (docs/DESIGNER.md D20): AutoCAD R12 ASCII, metres, AIA / US NCS layer names.

import { galleryLabelPoint, narrativeRoute, siteOutline, wallPieces, wallRect } from './geometry.js';
import { footprintPolygon, wallOutline } from './shapes.js';
import { summary } from './measure.js';
import { entryDoor, galleryWalls, removedEdges } from './placement.js';

export const LAYERS = [
  ['A-WALL', 7, 'Walls'],
  ['A-DOOR', 3, 'Doors and swings'],
  ['A-FLOR-OTLN', 8, 'Floor (site) outline'],
  ['A-AREA', 4, 'Gallery boundaries'],
  ['A-AREA-IDEN', 2, 'Gallery names, sections, areas'],
  ['A-EQPM-EXHB', 6, 'Exhibit footprints'],
  ['A-ANNO-TEXT', 7, 'Exhibit labels'],
  ['A-ANNO-SYMB', 1, 'Narrative route'],
  ['A-ANNO-DIMS', 7, 'Overall dimensions'],
];

const f = (x) => (Math.abs(x) < 1e-9 ? '0.0' : x.toFixed(4));

class Dxf {
  constructor() { this.out = []; }
  pair(code, value) { this.out.push(String(code), String(value)); }
  line(layer, [x1, y1], [x2, y2]) {
    this.pair(0, 'LINE'); this.pair(8, layer);
    this.pair(10, f(x1)); this.pair(20, f(y1)); this.pair(30, '0.0');
    this.pair(11, f(x2)); this.pair(21, f(y2)); this.pair(31, '0.0');
  }
  poly(layer, pts, closed = true) {
    this.pair(0, 'POLYLINE'); this.pair(8, layer); this.pair(66, 1); this.pair(10, '0.0'); this.pair(20, '0.0'); this.pair(30, '0.0');
    this.pair(70, closed ? 1 : 0);
    for (const [x, y] of pts) { this.pair(0, 'VERTEX'); this.pair(8, layer); this.pair(10, f(x)); this.pair(20, f(y)); this.pair(30, '0.0'); }
    this.pair(0, 'SEQEND'); this.pair(8, layer);
  }
  arc(layer, [cx, cy], r, a0, a1) {
    this.pair(0, 'ARC'); this.pair(8, layer); this.pair(10, f(cx)); this.pair(20, f(cy)); this.pair(30, '0.0');
    this.pair(40, f(r)); this.pair(50, f(a0)); this.pair(51, f(a1));
  }
  text(layer, [x, y], h, s, centred = true) {
    this.pair(0, 'TEXT'); this.pair(8, layer); this.pair(10, f(x)); this.pair(20, f(y)); this.pair(30, '0.0');
    this.pair(40, f(h)); this.pair(1, s.replace(/[\r\n]/g, ' '));
    if (centred) { this.pair(72, 1); this.pair(11, f(x)); this.pair(21, f(y)); this.pair(31, '0.0'); }
  }
}

const deg = (a) => (a * 180) / Math.PI;

/**
 * Door leaves as drawn on plan: { hinge, leaf (the open leaf's end), r, a0, a1 (swing arc, degrees,
 * anticlockwise) }. Leaves open 90° into the gallery entered; doors wider than 1.8 m have two.
 */
export function doorSwings(layout) {
  const out = [];
  for (const door of layout.doors) {
    const gi = door.b, e = entryDoor(layout, gi), into = e?.door === door ? e.inward : null;
    const n = into ?? (door.axis === 'v' ? [1, 0] : [0, 1]);
    const t = door.axis === 'v' ? [0, 1] : [1, 0];
    const leaves = door.width > 1.8 ? [[door.from, 1, door.width / 2], [door.to, -1, door.width / 2]] : [[door.from, 1, door.width]];
    for (const [s, dir, r] of leaves) {
      const hinge = door.axis === 'v' ? [door.at, s] : [s, door.at];
      let a0 = deg(Math.atan2(t[1] * dir, t[0] * dir)), a1 = deg(Math.atan2(n[1], n[0]));
      if ((((a1 - a0) % 360) + 360) % 360 > 180) [a0, a1] = [a1, a0];
      out.push({ hinge, leaf: [hinge[0] + n[0] * r, hinge[1] + n[1] * r], r, a0, a1 });
    }
  }
  return out;
}

/** DXF text of a layout's plan. */
export function exportDXF(layout, placement, { measures = [] } = {}) {
  const { site } = layout;
  const d = new Dxf();
  // HEADER
  d.pair(0, 'SECTION'); d.pair(2, 'HEADER');
  d.pair(9, '$ACADVER'); d.pair(1, 'AC1009');
  d.pair(9, '$INSUNITS'); d.pair(70, 6);          // metres
  d.pair(9, '$MEASUREMENT'); d.pair(70, 1);       // metric
  d.pair(9, '$EXTMIN'); d.pair(10, f(-3)); d.pair(20, f(-3)); d.pair(30, '0.0');
  d.pair(9, '$EXTMAX'); d.pair(10, f(site.nx + 3)); d.pair(20, f(site.ny + 3)); d.pair(30, '0.0');
  d.pair(0, 'ENDSEC');
  // TABLES: line type and layers
  d.pair(0, 'SECTION'); d.pair(2, 'TABLES');
  d.pair(0, 'TABLE'); d.pair(2, 'LTYPE'); d.pair(70, 1);
  d.pair(0, 'LTYPE'); d.pair(2, 'CONTINUOUS'); d.pair(70, 0); d.pair(3, 'Solid line'); d.pair(72, 65); d.pair(73, 0); d.pair(40, '0.0');
  d.pair(0, 'ENDTAB');
  d.pair(0, 'TABLE'); d.pair(2, 'LAYER'); d.pair(70, LAYERS.length);
  for (const [name, color] of LAYERS) { d.pair(0, 'LAYER'); d.pair(2, name); d.pair(70, 0); d.pair(62, color); d.pair(6, 'CONTINUOUS'); }
  d.pair(0, 'ENDTAB');
  d.pair(0, 'ENDSEC');
  // ENTITIES
  d.pair(0, 'SECTION'); d.pair(2, 'ENTITIES');
  for (const l of siteOutline(layout)) d.line('A-FLOR-OTLN', l.axis === 'v' ? [l.at, l.from] : [l.from, l.at], l.axis === 'v' ? [l.at, l.to] : [l.to, l.at]);
  for (const w of wallPieces(layout)) { const [x0, y0, x1, y1] = wallRect(w); d.poly('A-WALL', [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]); }
  for (const w of layout.freeWalls ?? []) d.poly('A-WALL', wallOutline(w.pts, w.t));   // D36: angled and curved walls
  // Doors: leaves open 90° into the gallery entered, with their swings (two leaves above 1.8 m).
  for (const l of doorSwings(layout)) {
    d.line('A-DOOR', l.hinge, l.leaf);
    d.arc('A-DOOR', l.hinge, l.r, l.a0, l.a1);
  }
  // Gallery boundaries and names
  for (const g of layout.galleries) {
    for (const r of galleryWalls(site, layout.cells, g.index, removedEdges(layout))) {
      d.line('A-AREA', r.axis === 'v' ? [r.at, r.from] : [r.from, r.at], r.axis === 'v' ? [r.at, r.to] : [r.to, r.at]);
    }
    const [x, y] = galleryLabelPoint(layout, g.index);
    d.text('A-AREA-IDEN', [x, y + 0.3], 0.4, `${g.id} ${g.name}`);
    d.text('A-AREA-IDEN', [x, y - 0.3], 0.25, `${g.sectionName} - ${g.area} m2${g.dedicated ? ' - dedicated' : ''}`);
  }
  // Exhibits
  const names = new Map(layout.program.pieces.map((p) => [p.id, p.name]));
  for (const p of placement.placed) {
    d.poly('A-EQPM-EXHB', footprintPolygon(p));   // D31: a model's hull, or the w × d rectangle
    const off = p.wall ? 0.5 : Math.max(p.w, p.d) / 2 + 0.35;
    d.text('A-ANNO-TEXT', [p.x + Math.cos(p.rot) * off, p.y + Math.sin(p.rot) * off], 0.18, `${p.id} ${names.get(p.id)} (P${p.priority})`);
  }
  // Narrative route with arrowheads at each door
  const route = narrativeRoute(layout);
  if (route.length > 1) {
    d.poly('A-ANNO-SYMB', route, false);
    for (let i = 1; i < route.length; i++) {
      const [x0, y0] = route[i - 1], [x1, y1] = route[i];
      const a = Math.atan2(y1 - y0, x1 - x0), L = 0.6;
      for (const s of [-1, 1]) d.line('A-ANNO-SYMB', [x1, y1], [x1 - L * Math.cos(a + s * 0.4), y1 - L * Math.sin(a + s * 0.4)]);
    }
  }
  // D35: the user's measurements, as dimension lines with their values
  for (const m of measures) {
    if (m.pts.length < 2) continue;
    const s = summary(m);
    if (m.type === 'area') {
      d.poly('A-ANNO-DIMS', m.pts);
      const c = m.pts.reduce((a, p) => [a[0] + p[0] / m.pts.length, a[1] + p[1] / m.pts.length], [0, 0]);
      d.text('A-ANNO-DIMS', c, 0.3, `${s.area.toFixed(2)} m2 (perimeter ${s.perimeter.toFixed(2)} m)`);
    } else {
      for (let i = 1; i < m.pts.length; i++) {
        const a = m.pts[i - 1], b = m.pts[i];
        d.line('A-ANNO-DIMS', a, b);
        const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        d.text('A-ANNO-DIMS', [mid[0], mid[1] + 0.25], 0.25, `${s.segments[i - 1].toFixed(2)}`);
      }
      if (m.pts.length > 2) d.text('A-ANNO-DIMS', [m.pts.at(-1)[0], m.pts.at(-1)[1] - 0.4], 0.25, `total ${s.total.toFixed(2)} m`);
    }
  }
  // Overall dimensions below and left of the site
  const W = site.nx, H = site.ny;
  d.line('A-ANNO-DIMS', [0, -1.5], [W, -1.5]);
  for (const x of [0, W]) d.line('A-ANNO-DIMS', [x, -1.2], [x, -1.8]);
  d.text('A-ANNO-DIMS', [W / 2, -1.2], 0.35, `${W.toFixed(2)} m`);
  d.line('A-ANNO-DIMS', [-1.5, 0], [-1.5, H]);
  for (const y of [0, H]) d.line('A-ANNO-DIMS', [-1.2, y], [-1.8, y]);
  d.text('A-ANNO-DIMS', [-2.2, H / 2], 0.35, `${H.toFixed(2)} m`);
  d.pair(0, 'ENDSEC');
  d.pair(0, 'EOF');
  return `${d.out.join('\n')}\n`;
}
