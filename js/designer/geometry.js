// Built geometry of a layout, shared by the 3D view and the exports (docs/DESIGNER.md D18-D20).
// Plan coordinates: metres, x east, y north, z up; walls are centred on the grid lines.

import { KINDS } from './program.js';
import { edgeKey } from './sites.js';
import { sharedRuns } from './layout.js';
import { footprintPolygon, freeWallMesh, polygonDistance, toPlan } from './shapes.js';

export const WALL_T = 0.2;
export const DOOR_H = 2.4;
export const EYE = 1.55;          // centre height of pictures and screens

/** Straight wall lines (gallery/gallery, gallery/outside, and cuts), before door openings: { axis, at, from, to, outer }. */
export function wallLines(layout) {
  const { site, cells } = layout, { nx, ny } = site;
  const groups = new Map();
  const removed = new Set((layout.smooth ?? []).flatMap((z) => z.edges.map((e) => `${e.axis}${e.at}:${e.s}`)));   // D39
  const add = (axis, at, s, outer) => {
    if (removed.has(`${axis}${at}:${s}`)) return;
    const key = `${axis}${at}`;
    if (!groups.has(key)) groups.set(key, new Map());
    groups.get(key).set(s, (groups.get(key).get(s) ?? false) || outer);
  };
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const at = (ii, jj) => (ii >= 0 && jj >= 0 && ii < nx && jj < ny && site.mask[jj * nx + ii] ? jj * nx + ii : -1);
    const here = at(i, j);
    // vertical line x = i between (i-1, j) and (i, j)
    if (j < ny) {
      const l = at(i - 1, j);
      if (here >= 0 || l >= 0) {
        const outer = here < 0 || l < 0;
        if (outer || cells[here] !== cells[l] || site.cuts.has(edgeKey(here, l))) add('v', i, j, outer);
      }
    }
    if (i < nx) {
      const b = at(i, j - 1);
      if (here >= 0 || b >= 0) {
        const outer = here < 0 || b < 0;
        if (outer || cells[here] !== cells[b] || site.cuts.has(edgeKey(here, b))) add('h', j, i, outer);
      }
    }
  }
  const lines = [];
  for (const [key, spans] of groups) {
    const axis = key[0], at = Number(key.slice(1));
    const ss = [...spans.keys()].sort((a, b) => a - b);
    let from = ss[0], to = ss[0] + 1, outer = spans.get(ss[0]);
    for (const s of ss.slice(1)) {
      if (s === to && spans.get(s) === outer) to = s + 1;
      else { lines.push({ axis, at, from, to, outer }); from = s; to = s + 1; outer = spans.get(s); }
    }
    lines.push({ axis, at, from, to, outer });
  }
  return lines;
}

/** Wall pieces after cutting the door openings: { axis, at, from, to, outer }. */
export function wallPieces(layout) {
  const out = [];
  for (const line of wallLines(layout)) {
    let spans = [[line.from, line.to]];
    for (const d of layout.doors) {
      if (d.axis !== line.axis || Math.abs(d.at - line.at) > 1e-9) continue;
      spans = spans.flatMap(([a, b]) => (d.to <= a || d.from >= b ? [[a, b]] : [[a, d.from], [d.to, b]].filter(([u, v]) => v - u > 0.01)));
    }
    for (const [a, b] of spans) out.push({ ...line, from: a, to: b });
  }
  return out;
}

/** The plan rectangle [x0, y0, x1, y1] of a wall piece, thickened and lengthened by half a wall to close corners. */
export function wallRect(w) {
  const h = WALL_T / 2;
  return w.axis === 'v' ? [w.at - h, w.from - h, w.at + h, w.to + h] : [w.from - h, w.at - h, w.to + h, w.at + h];
}

/** The four plan corners of a piece's footprint, anticlockwise. */
export function pieceCorners(p) {
  // A piece faces direction `rot`: its width runs across that direction, its depth along it.
  const c = Math.cos(p.rot), s = Math.sin(p.rot);
  const ax = [-s, c], fw = [c, s];
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [
    p.x + (ax[0] * u * p.w) / 2 + (fw[0] * v * p.d) / 2, p.y + (ax[1] * u * p.w) / 2 + (fw[1] * v * p.d) / 2]);
}

/** Distance from point p to a piece's footprint (0 inside). */
export function footprintDistance(p, piece) {
  if (piece.hull) return polygonDistance(p, footprintPolygon(piece));   // D31: an imported model's footprint
  const c = Math.cos(piece.rot), s = Math.sin(piece.rot);
  const dx = p[0] - piece.x, dy = p[1] - piece.y;
  const along = dx * c + dy * s, across = -dx * s + dy * c;   // depth runs along `rot`, width across it
  const ex = Math.max(0, Math.abs(across) - piece.w / 2), ey = Math.max(0, Math.abs(along) - piece.d / 2);
  return Math.sqrt(ex * ex + ey * ey);
}

/** Bottom and top heights of a piece: wall pieces hang centred at eye level, others stand on the floor. */
export function pieceHeights(p) {
  if (!KINDS[p.kind].wall) return [0, p.h];
  const z0 = Math.max(0.3, EYE - p.h / 2);
  return [z0, z0 + p.h];
}

/** Floor rectangles of a gallery: its cells merged into row runs, then into stacked rectangles. */
export function floorRects(layout, gi) {
  const { site, cells } = layout, { nx, ny } = site;
  const rows = [];
  for (let j = 0; j < ny; j++) {
    let i = 0;
    while (i < nx) {
      if (cells[j * nx + i] !== gi) { i++; continue; }
      const a = i;
      while (i < nx && cells[j * nx + i] === gi) i++;
      rows.push([a, j, i, j + 1]);
    }
  }
  // merge vertically identical runs
  const out = [];
  for (const r of rows) {
    const prev = out.find((o) => o[0] === r[0] && o[2] === r[2] && o[3] === r[1]);
    if (prev) prev[3] = r[3]; else out.push([...r]);
  }
  return out;
}

/** A box as 8 corners and 6 quads (anticlockwise seen from outside), plan coordinates, z up. */
export function boxMesh(corners2d, z0, z1) {
  const v = [...corners2d.map(([x, y]) => [x, y, z0]), ...corners2d.map(([x, y]) => [x, y, z1])];
  const f = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  return { vertices: v, faces: f };
}

const rectCorners = ([x0, y0, x1, y1]) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/**
 * Every solid of the built layout, by layer: { layer, name, vertices, faces } (plan coordinates, z up).
 * Floors per gallery, walls with door openings and lintels, pieces.
 */
export function solids(layout, placement) {
  const H = layout.site.height, out = [];
  for (const g of layout.galleries) {
    floorRects(layout, g.index).forEach((r, n) => {
      out.push({ layer: 'A-FLOR', name: `${g.id} ${g.name} floor ${n + 1}`, ...boxMesh(rectCorners(r), -0.15, 0) });
    });
  }
  wallPieces(layout).forEach((w, n) => out.push({ layer: 'A-WALL', name: `Wall ${n + 1}`, ...boxMesh(rectCorners(wallRect(w)), 0, H) }));
  for (const d of layout.doors) {
    if (H <= DOOR_H) continue;
    const h = WALL_T / 2;
    const r = d.axis === 'v' ? [d.at - h, d.from, d.at + h, d.to] : [d.from, d.at - h, d.to, d.at + h];
    out.push({ layer: 'A-WALL', name: `Lintel ${d.id}`, ...boxMesh(rectCorners(r), DOOR_H, H) });
  }
  for (const w of layout.freeWalls ?? []) out.push({ layer: 'A-WALL', name: `Wall ${w.id} (${w.kind})`, ...freeWallMesh(w) });   // D36
  const names = new Map(layout.program.pieces.map((p) => [p.id, p.name]));
  for (const p of placement.placed) out.push(pieceSolid(p, `${p.id} ${names.get(p.id)}`));
  return out;
}

/** One piece's solid: its imported model (D31), placed and turned like the piece, or its box. */
export function pieceSolid(p, name = p.id) {
  if (p.model) {
    const vertices = p.model.positions.map(([u, v, z]) => [...toPlan(p, [u, v]), z]);
    return { layer: 'A-EQPM-EXHB', name, vertices, faces: p.model.triangles };
  }
  const [z0, z1] = pieceHeights(p);
  return { layer: 'A-EQPM-EXHB', name, ...boxMesh(pieceCorners(p), z0, z1) };
}

/** Gallery label points: the cell of the gallery nearest the mean of its cells. */
export function galleryLabelPoint(layout, gi) {
  const { site, cells } = layout;
  let sx = 0, sy = 0, n = 0;
  for (let k = 0; k < cells.length; k++) if (cells[k] === gi) { sx += (k % site.nx) + 0.5; sy += Math.floor(k / site.nx) + 0.5; n++; }
  const mx = sx / n, my = sy / n;
  let best = null;
  for (let k = 0; k < cells.length; k++) {
    if (cells[k] !== gi) continue;
    const p = [(k % site.nx) + 0.5, Math.floor(k / site.nx) + 0.5], d = Math.hypot(p[0] - mx, p[1] - my);
    if (!best || d < best[1]) best = [p, d];
  }
  return best[0];
}

/** Site outline as straight runs (cells inside against outside). */
export function siteOutline(layout) {
  return wallLines(layout).filter((l) => l.outer);
}

/** The narrative route: entrance door → each gallery-to-gallery door in order → exit door. */
export function narrativeRoute(layout) {
  const entry = layout.doors.find((d) => d.street === 'entrance'), exit = layout.doors.find((d) => d.street === 'exit');
  const links = layout.doors.filter((d) => d.a >= 0 && d.b === d.a + 1).sort((a, b) => a.a - b.a);
  return [entry, ...links, exit].filter(Boolean).map((d) => d.centre);
}

export { sharedRuns };
