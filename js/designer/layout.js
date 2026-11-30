// Galleries emerge: gallery list, target areas, growth by annealing, and doors (docs/DESIGNER.md D9-D12).

import { KINDS, rng } from './program.js';
import { edgeKey, neighbours, walkDistance } from './sites.js';

export const MAX_GALLERY = 140;      // D9, m²
export const MIN_GALLERY = 24;       // D10, m²
export const DOOR_W = 1.6;           // D12
export const DEDICATED_DOOR_W = 2.4;
export const ENTRY_DOOR_W = 2.0;
export const MIN_SHARED = 2;         // D11: metres of wall consecutive narrative galleries must share

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** D10: the floor area a gallery needs for its pieces. */
export function galleryTarget(pieces, dedicated = false) {
  const top = Math.max(2, ...pieces.map((p) => p.priority));
  const boost = 1 + 0.15 * (top - 2);
  if (dedicated) {
    const p = pieces[0];
    if (KINDS[p.kind].wall) {
      const D = clamp(1.5 * Math.max(p.w, p.h), 3, 6);
      return Math.max(MIN_GALLERY, (p.w + 2 * D) * (D + 1) * boost);
    }
    const D = clamp(Math.max(p.w, p.d, p.h), 3, 5);
    return Math.max(MIN_GALLERY, (p.w + 2 * D) * (p.d + 2 * D) * boost);
  }
  let wallLen = 0, free = 0;
  for (const p of pieces) {
    if (KINDS[p.kind].wall) wallLen += p.w + 1.2;
    else {
      const c = Math.max(1, 0.5 * p.h);
      free += (p.w + 2 * c) * (p.d + 2 * c) * 2;
    }
  }
  const side = (wallLen + 3.2) / 4;
  return Math.max(MIN_GALLERY, (wallLen ? side * side : 0) + free) * boost;
}

/** D9: galleries in narrative order: one per section (split above MAX_GALLERY), plus one per priority-5 piece. */
export function galleriesFor(program) {
  const out = [];
  for (const s of program.sections) {
    const pieces = program.pieces.filter((p) => p.section === s.id);
    const regular = pieces.filter((p) => p.priority < 5), highlights = pieces.filter((p) => p.priority >= 5);
    const chunks = [];
    for (const p of regular) {
      const last = chunks[chunks.length - 1];
      if (last && galleryTarget([...last, p]) <= MAX_GALLERY) last.push(p);
      else chunks.push([p]);
    }
    chunks.forEach((c, i) => out.push({ section: s.id, sectionName: s.name, name: chunks.length > 1 ? `${s.name} ${'I'.repeat(i + 1)}` : s.name,
      pieceIds: c.map((p) => p.id), dedicated: false, priority: Math.max(...c.map((p) => p.priority)), target: galleryTarget(c) }));
    for (const p of highlights) {
      out.push({ section: s.id, sectionName: s.name, name: p.name, pieceIds: [p.id], dedicated: true, priority: p.priority, target: galleryTarget([p], true) });
    }
  }
  return out.map((g, i) => ({ ...g, index: i, id: `G${i + 1}`, baseTarget: g.target }));
}

/**
 * D10: targets scaled so the galleries fill the site. When the site is larger than the program,
 * dedicated galleries grow by at most 25% and the section galleries take the rest.
 */
export function scaledTargets(galleries, nCells) {
  const total = galleries.reduce((a, g) => a + g.target, 0);
  const f = nCells / total;
  if (f <= 1.25) return galleries.map((g) => g.target * f);
  const ded = galleries.filter((g) => g.dedicated).reduce((a, g) => a + g.target * 1.25, 0);
  const rest = galleries.filter((g) => !g.dedicated).reduce((a, g) => a + g.target, 0);
  const fr = rest ? (nCells - ded) / rest : f;
  return galleries.map((g) => g.target * (g.dedicated ? (rest ? 1.25 : f) : fr));
}

// --- growth --------------------------------------------------------------------------------

/** D11 start: cells in order along the way from entrance to exit, handed out by cumulative target. */
function bands(site, galleries) {
  const dE = walkDistance(site, site.entrance), dX = walkDistance(site, site.exit);
  const cells = [];
  for (let k = 0; k < site.mask.length; k++) if (site.mask[k] && dE[k] < Infinity) cells.push(k);
  const s = (k) => (dE[k] + dX[k] > 0 ? dE[k] / (dE[k] + dX[k]) : 0);
  cells.sort((a, b) => s(a) - s(b) || dE[a] - dE[b] || a - b);
  const T = scaledTargets(galleries, cells.length), total = T.reduce((a, b) => a + b, 0);
  const g = new Int16Array(site.mask.length).fill(-1);
  let acc = 0, gi = 0;
  cells.forEach((k, n) => {
    while (gi < galleries.length - 1 && n >= ((acc + T[gi]) / total) * cells.length) { acc += T[gi]; gi++; }
    g[k] = gi;
  });
  return g;
}

/** Keep each gallery's largest connected part; hand stray parts to the neighbour they touch most. */
export function repairConnectivity(site, g, nGal) {
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    const seen = new Uint8Array(g.length);
    const parts = Array.from({ length: nGal }, () => []);
    for (let k = 0; k < g.length; k++) {
      if (g[k] < 0 || seen[k]) continue;
      const comp = [k];
      seen[k] = 1;
      for (let q = 0; q < comp.length; q++) for (const n of neighbours(site, comp[q])) if (!seen[n] && g[n] === g[k]) { seen[n] = 1; comp.push(n); }
      parts[g[k]].push(comp);
    }
    for (let gi = 0; gi < nGal; gi++) {
      const ps = parts[gi].sort((a, b) => b.length - a.length || a[0] - b[0]);
      for (const comp of ps.slice(1)) {
        const votes = new Map();
        for (const k of comp) for (const n of neighbours(site, k)) if (g[n] !== gi && g[n] >= 0) votes.set(g[n], (votes.get(g[n]) ?? 0) + 1);
        const to = [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
        if (to !== undefined) { for (const k of comp) g[k] = to; changed = true; }
      }
    }
    if (!changed) break;
  }
  return g;
}

/**
 * D11 growth: simulated annealing on cell ownership. Energy: weighted area error, perimeter,
 * and a large penalty when consecutive narrative galleries share less than MIN_SHARED of wall.
 * Starts from `init` (a previous layout's cells) when given, else from the bands.
 */
export function grow(site, galleries, { seed = 1, init = null, narrative = true, iterations = null } = {}) {
  const r = rng(seed);
  const nG = galleries.length, nC = site.mask.length;
  const nCells = site.mask.reduce((a, b) => a + b, 0);
  const T = scaledTargets(galleries, nCells);
  const wA = galleries.map((g) => 1 + 0.5 * (g.priority - 1));
  const LAMBDA = 0.6, MU = 40, KAPPA = 2;     // perimeter, narrative adjacency, corners
  const g = init ? Int16Array.from(init) : bands(site, galleries);
  repairConnectivity(site, g, nG);
  const fixed = new Set([site.entrance, site.exit]);
  const { nx } = site;

  // Per-gallery area, perimeter; shared non-cut wall between consecutive galleries.
  const A = new Float64Array(nG), P = new Float64Array(nG), S = new Float64Array(Math.max(0, nG - 1));
  const sideOf = (k, dir) => {   // the cell across side `dir` of k, or -1 outside; and whether that side is a cut
    const i = k % nx, j = Math.floor(k / nx);
    let n = -1;
    if (dir === 0 && i + 1 < nx) n = k + 1;
    else if (dir === 1 && i > 0) n = k - 1;
    else if (dir === 2 && j + 1 < site.ny) n = k + nx;
    else if (dir === 3 && j > 0) n = k - nx;
    if (n >= 0 && !site.mask[n]) n = -1;
    return [n, n >= 0 && site.cuts.has(edgeKey(k, n))];
  };
  const edgeTerms = (ga, gb, cut, sign) => {   // contribution of one edge between galleries ga, gb (gb may be -1)
    if (ga === gb && !cut) return;
    if (ga >= 0) P[ga] += sign;
    if (gb >= 0) P[gb] += sign;
    if (!cut && ga >= 0 && gb >= 0 && Math.abs(ga - gb) === 1) S[Math.min(ga, gb)] += sign;
  };
  for (let k = 0; k < nC; k++) {
    if (g[k] < 0) continue;
    A[g[k]]++;
    for (let dir = 0; dir < 4; dir++) {
      const [n, cut] = sideOf(k, dir);
      if (n < 0) { P[g[k]]++; continue; }
      if (n > k) edgeTerms(g[k], g[n], cut, 1);
    }
  }
  const areaE = (gi, a) => (wA[gi] * (a - T[gi]) ** 2) / T[gi];
  const sharedE = (s) => (narrative ? MU * Math.max(0, MIN_SHARED - s) ** 2 : 0);

  // Can k leave its gallery without splitting it (8-neighbourhood test)?
  const ring = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const simple = (k, gi) => {
    const i = k % nx, j = Math.floor(k / nx);
    const own = ring.map(([di, dj]) => {
      const a = i + di, b = j + dj;
      return a >= 0 && b >= 0 && a < nx && b < site.ny && g[b * nx + a] === gi;
    });
    // Components of own cells around the ring (neighbours on the ring share an edge); k may go
    // only if exactly one component touches its sides, so the gallery stays in one piece.
    const seen = new Array(8).fill(false);
    let comps = 0;
    for (let t = 0; t < 8; t++) {
      if (!own[t] || seen[t]) continue;
      let side = false;
      const stack = [t];
      seen[t] = true;
      while (stack.length) {
        const u = stack.pop();
        if (u % 2 === 0) side = true;
        for (const v of [(u + 1) % 8, (u + 7) % 8]) if (own[v] && !seen[v]) { seen[v] = true; stack.push(v); }
      }
      if (side) comps++;
    }
    return comps === 1;
  };

  // Corners: a grid point is a corner of gallery x when 1 or 3 of the 4 cells around it are x's,
  // or 2 diagonally. KAPPA × corners pulls galleries towards rectangles.
  const cornersAround = (k) => {
    const i = k % nx, j = Math.floor(k / nx);
    let sum = 0;
    for (let wj = j - 1; wj <= j; wj++) for (let wi = i - 1; wi <= i; wi++) {
      const q = [[wi, wj], [wi + 1, wj], [wi, wj + 1], [wi + 1, wj + 1]].map(([a, b]) =>
        (a >= 0 && b >= 0 && a < nx && b < site.ny ? g[b * nx + a] : -1));
      for (const x of new Set(q)) {
        if (x < 0) continue;
        const c = q.filter((y) => y === x).length;
        if (c === 1 || c === 3 || (c === 2 && q[0] === q[3])) sum++;
      }
    }
    return sum;
  };

  // Slivers: a cell is thin when its gallery stops on both its left and right, or both above and below.
  const NU = 3;
  const own = (k2, x) => k2 >= 0 && g[k2] === x;
  const thin = (k2) => {
    if (k2 < 0 || g[k2] < 0) return 0;
    const x = g[k2], i = k2 % nx, j = Math.floor(k2 / nx);
    const L = i > 0 && own(k2 - 1, x), R = i + 1 < nx && own(k2 + 1, x);
    const D = j > 0 && own(k2 - nx, x), U = j + 1 < site.ny && own(k2 + nx, x);
    return (!L && !R) || (!D && !U) ? 1 : 0;
  };
  const thinAround = (k) => {
    let sum = thin(k);
    for (let d2 = 0; d2 < 4; d2++) { const [m] = sideOf(k, d2); if (m >= 0) sum += thin(m); }
    return sum;
  };

  const iters = iterations ?? 150 * nCells;
  const t0 = 3, t1 = 0.02;
  const cellsList = [];
  for (let k = 0; k < nC; k++) if (g[k] >= 0) cellsList.push(k);
  const touched = new Map();
  for (let it = 0; it < iters; it++) {
    const temp = t0 * (t1 / t0) ** (it / iters);
    const k = cellsList[Math.floor(r() * cellsList.length)];
    if (fixed.has(k)) continue;
    const ga = g[k];
    const dir = Math.floor(r() * 4);
    const [n, cut] = sideOf(k, dir);
    if (n < 0 || cut || g[n] === ga || g[n] < 0) continue;
    const gb = g[n];
    if (A[ga] <= 4 || !simple(k, ga)) continue;
    // energy before/after over the galleries and pairs this move touches
    touched.clear();
    const note = (gi) => { if (gi >= 0 && !touched.has(gi)) touched.set(gi, [P[gi], gi < nG - 1 ? S[gi] : 0, gi > 0 ? S[gi - 1] : 0]); };
    note(ga); note(gb);
    for (let d2 = 0; d2 < 4; d2++) { const [m] = sideOf(k, d2); if (m >= 0) note(g[m]); }
    let before = areaE(ga, A[ga]) + areaE(gb, A[gb]);
    const pairs = new Set();
    for (const gi of touched.keys()) { before += LAMBDA * P[gi]; if (gi < nG - 1) pairs.add(gi); if (gi > 0) pairs.add(gi - 1); }
    for (const p of pairs) before += sharedE(S[p]);
    before += KAPPA * cornersAround(k) + NU * thinAround(k);
    for (let d2 = 0; d2 < 4; d2++) { const [m, c2] = sideOf(k, d2); if (m < 0) { P[ga]--; P[gb]++; } else { edgeTerms(ga, g[m], c2, -1); edgeTerms(gb, g[m], c2, 1); } }
    g[k] = gb;
    let after = areaE(ga, A[ga] - 1) + areaE(gb, A[gb] + 1) + KAPPA * cornersAround(k) + NU * thinAround(k);
    for (const gi of touched.keys()) after += LAMBDA * P[gi];
    for (const p of pairs) after += sharedE(S[p]);
    const dE = after - before;
    if (dE <= 0 || r() < Math.exp(-dE / temp)) {
      A[ga]--; A[gb]++;
    } else {
      g[k] = ga;
      for (let d2 = 0; d2 < 4; d2++) { const [m, c2] = sideOf(k, d2); if (m < 0) { P[ga]++; P[gb]--; } else { edgeTerms(gb, g[m], c2, -1); edgeTerms(ga, g[m], c2, 1); } }
    }
  }
  // Straighten: a cell with three sides in one other gallery joins it, when both stay within 25% of target.
  for (let pass = 0; pass < 8; pass++) {
    let moved = 0;
    for (const k of cellsList) {
      if (fixed.has(k)) continue;
      const ga = g[k], votes = new Map();
      for (let dir = 0; dir < 4; dir++) {
        const [n, cut] = sideOf(k, dir);
        if (n >= 0 && !cut && g[n] !== ga) votes.set(g[n], (votes.get(g[n]) ?? 0) + 1);
      }
      for (const [gb, v] of votes) {
        if (v < 3 || A[ga] <= 4) continue;
        if (Math.abs(A[ga] - 1 - T[ga]) > 0.25 * T[ga] || Math.abs(A[gb] + 1 - T[gb]) > 0.25 * T[gb]) continue;
        if (!simple(k, ga)) continue;
        for (let d2 = 0; d2 < 4; d2++) { const [m, c2] = sideOf(k, d2); if (m < 0) { P[ga]--; P[gb]++; } else { edgeTerms(ga, g[m], c2, -1); edgeTerms(gb, g[m], c2, 1); } }
        g[k] = gb; A[ga]--; A[gb]++; moved++;
        break;
      }
    }
    if (!moved) break;
  }
  repairConnectivity(site, g, nG);
  return g;
}

// --- doors ---------------------------------------------------------------------------------

/**
 * Straight runs of wall between galleries a and b (b = -1: the outside), as
 * { axis: 'v'|'h', at, from, to } in metres: 'v' runs lie on x = at, 'h' runs on y = at.
 */
export function sharedRuns(site, g, a, b) {
  const { nx } = site, edges = new Map();
  const add = (axis, at, s) => { const key = `${axis}${at}`; if (!edges.has(key)) edges.set(key, { axis, at, spans: [] }); edges.get(key).spans.push(s); };
  for (let k = 0; k < g.length; k++) {
    if (g[k] !== a) continue;
    const i = k % nx, j = Math.floor(k / nx);
    const sides = [[i + 1, j, 'v', i + 1, j], [i - 1, j, 'v', i, j], [i, j + 1, 'h', j + 1, i], [i, j - 1, 'h', j, i]];
    for (const [ii, jj, axis, at, s] of sides) {
      const inGrid = ii >= 0 && jj >= 0 && ii < nx && jj < site.ny;
      const m = inGrid ? jj * nx + ii : -1;
      const other = m >= 0 && site.mask[m] ? g[m] : -1;
      if (other !== b) continue;
      if (b >= 0 && site.cuts.has(edgeKey(k, m))) continue;
      add(axis, at, s);
    }
  }
  const runs = [];
  for (const { axis, at, spans } of edges.values()) {
    spans.sort((x, y) => x - y);
    let from = spans[0], to = spans[0] + 1;
    for (const s of spans.slice(1)) {
      if (s === to) to = s + 1;
      else { runs.push({ axis, at, from, to }); from = s; to = s + 1; }
    }
    runs.push({ axis, at, from, to });
  }
  return runs.sort((x, y) => (y.to - y.from) - (x.to - x.from) || x.at - y.at || x.from - y.from);
}

function doorOn(run, width, centreHint = null) {
  const len = run.to - run.from;
  const w = Math.min(width, Math.max(0.9, len - 0.4));
  let c = centreHint ?? (run.from + run.to) / 2;
  c = clamp(c, run.from + w / 2 + 0.2, run.to - w / 2 - 0.2);
  if (len < w + 0.4) c = (run.from + run.to) / 2;
  const centre = run.axis === 'v' ? [run.at, c] : [c, run.at];
  return { axis: run.axis, at: run.at, from: c - w / 2, to: c + w / 2, width: w, centre };
}

/** D12: the doors of a layout, and the narrative links that could not be made. */
export function placeDoors(site, g, galleries, narrative = true) {
  const doors = [], missing = [];
  const n = galleries.length;
  const entryOf = (gi) => doors.find((d) => d.b === gi);
  const link = (a, b) => {
    const runs = sharedRuns(site, g, a, b);
    if (!runs.length) { missing.push([a, b]); return; }
    const width = galleries[a].dedicated || galleries[b].dedicated ? DEDICATED_DOOR_W : DOOR_W;
    // D12: out of a gallery holding a priority-4+ piece, leave by the wall farthest from the way in,
    // so the walk through passes the piece.
    let run = runs[0];
    const entry = entryOf(a);
    if (entry && galleries[a].priority >= 4) {
      const usable = runs.filter((rn) => rn.to - rn.from >= Math.min(width, 1.2) + 0.4);
      const far = (rn) => { const c = rn.axis === 'v' ? [rn.at, (rn.from + rn.to) / 2] : [(rn.from + rn.to) / 2, rn.at];
        return Math.hypot(c[0] - entry.centre[0], c[1] - entry.centre[1]); };
      if (usable.length) run = usable.sort((x, y) => far(y) - far(x))[0];
    }
    doors.push({ id: `D${doors.length + 1}`, a, b, ...doorOn(run, width) });
  };
  // The street doors, on the boundary run of the entrance (exit) cell.
  const street = (cell, gal, label) => {
    const i = cell % site.nx, j = Math.floor(cell / site.nx);
    const runs = sharedRuns(site, g, gal, -1).filter((rn) => (rn.axis === 'v' ? (rn.at === i || rn.at === i + 1) && rn.from <= j && rn.to >= j + 1
      : (rn.at === j || rn.at === j + 1) && rn.from <= i && rn.to >= i + 1));
    if (!runs.length) { missing.push([label, gal]); return; }
    const hint = runs[0].axis === 'v' ? j + 0.5 : i + 0.5;
    doors.push({ id: label === 'entrance' ? 'ENTRY' : 'EXIT', a: -1, b: gal, street: label, ...doorOn(runs[0], ENTRY_DOOR_W, hint) });
  };
  street(site.entrance, g[site.entrance], 'entrance');
  for (let i = 0; i + 1 < n; i++) link(i, i + 1);
  if (!narrative) {
    for (let a = 0; a < n; a++) for (let b = a + 2; b < n; b++) {
      if (galleries[a].section !== galleries[b].section) continue;
      const runs = sharedRuns(site, g, a, b);
      if (runs.length && runs[0].to - runs[0].from >= MIN_SHARED) doors.push({ id: `D${doors.length + 1}`, a, b, ...doorOn(runs[0], DOOR_W) });
    }
  }
  street(site.exit, g[site.exit], 'exit');
  return { doors, missing };
}

/** Everything about a layout but the pieces: galleries with their areas, cells and doors. */
export function buildLayout(site, program, galleries, g) {
  const { doors, missing } = placeDoors(site, g, galleries, program.narrative);
  const areaOf = new Array(galleries.length).fill(0);
  for (const x of g) if (x >= 0) areaOf[x]++;
  return {
    site, program, cells: g, doors, missing,
    galleries: galleries.map((gal, i) => ({ ...gal, area: areaOf[i] })),
  };
}
