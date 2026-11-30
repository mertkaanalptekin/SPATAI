// The emergence loop: grow, place, walk visitors through, vary, keep the best (docs/DESIGNER.md D14).

import { galleriesFor, grow, buildLayout } from './layout.js';
import { placePieces } from './placement.js';
import { GESTURES, gestures as wallGestures } from './freewalls.js';
import { evaluate, score } from './evaluate.js';

const SHORTFALL = 0.15;     // a piece is under-perceived when it is this far below what it should be
const GROWTH = 1.2;         // D14: target × 1.2 for an under-performing gallery
const SHRINK = 0.9;         // D14: target × 0.9 for an over-performing low-priority gallery

/**
 * D13: lay out and place; when a piece does not fit, grow its gallery by 25% and re-grow from the
 * current cells (up to three times), so a candidate's pieces all have a place when possible.
 */
export function layoutAndPlace(site, program, galleries, cells, { seed = 1, gestures = GESTURES } = {}) {
  const gals = galleries.map((g) => ({ ...g }));
  const nCells = site.mask.reduce((a, b) => a + b, 0);
  let layout = buildLayout(site, program, gals, cells), placement = placePieces(layout);
  for (let k = 0; k < 3 && placement.unplaced.length; k++) {
    for (const id of placement.unplaced) { const g = gals.find((x) => x.pieceIds.includes(id)); if (g) g.target *= 1.25; }
    cells = grow(site, gals, { seed: seed + 31 * (k + 1), init: cells, narrative: program.narrative, iterations: 25 * nCells });
    layout = buildLayout(site, program, gals, cells);
    placement = placePieces(layout);
  }
  ({ freeWalls: layout.freeWalls, placement, smooth: layout.smooth } = wallGestures(layout, placement, gestures));   // D36: angled and curved walls
  return { layout, placement, cells, galleries: gals };
}

/** One candidate: lay out, place, evaluate (with the same visitors every time), score. */
function trial(site, program, galleries, cells0, { visitors, seed, gestures }) {
  const { layout, placement, cells, galleries: gals } = layoutAndPlace(site, program, galleries, cells0, { seed, gestures });
  galleries = gals;
  const evaluation = evaluate(layout, placement, { visitors, seed });
  const result = score(layout, placement, evaluation);
  return { layout, placement, evaluation, result, targets: galleries.map((g) => g.target), cells };
}

/** Galleries to grow (pieces under-perceived for their priority, or unplaced) and to shrink. */
function diagnose(galleries, result) {
  const grows = new Set(), shrinks = new Set();
  for (const row of result.rows) {
    if (row.unplaced) { const gi = galleries.findIndex((g) => g.pieceIds.includes(row.id)); if (gi >= 0) grows.add(gi); continue; }
    if (row.priority >= 3 && row.perception < row.expected * (1 - SHORTFALL)) grows.add(row.gallery);
    if (row.priority <= 2 && row.perception > row.expected * 1.5) shrinks.add(row.gallery);
  }
  for (const gi of grows) shrinks.delete(gi);
  return { grows, shrinks };
}

/**
 * D14: round 0 grows and evaluates one layout. Each later round makes three variants of the best
 * so far (grow the under-performing galleries in place; re-grow from scratch with a new seed; grow
 * the under-performers and shrink the over-performers, from scratch), evaluates them with the same
 * visitors, and keeps the best. `onRound` gets { round, score, best, ...the best candidate }.
 */
export function emerge(site, program, { rounds = 4, visitors = 6, seed = 1, gestures = GESTURES, onRound = null, onProgress = null } = {}) {
  const base = galleriesFor(program);
  const nCells = site.mask.reduce((a, b) => a + b, 0);
  const evalSeed = seed * 101;
  const total = 1 + 3 * (rounds - 1);
  let done = 0;
  const tick = () => { done++; onProgress?.(done / total); };

  let best = trial(site, program, base, grow(site, base, { seed, narrative: program.narrative }), { visitors, seed: evalSeed, gestures });
  best.round = 0;
  tick();
  const history = [{ round: 0, score: best.result.total, candidates: [best.result.total] }];
  onRound?.({ round: 0, score: best.result.total, best: best.result.total, ...best });

  for (let round = 1; round < rounds; round++) {
    const { grows, shrinks } = diagnose(best.layout.galleries, best.result);
    const variant = (scaleGrow, scaleShrink) => base.map((g, i) => ({
      ...g, target: best.targets[i] * (grows.has(i) ? scaleGrow : 1) * (shrinks.has(i) ? scaleShrink : 1),
    }));
    const g1 = variant(GROWTH, 1), g2 = variant(1, 1), g3 = variant(GROWTH, SHRINK);
    const candidates = [
      trial(site, program, g1, grow(site, g1, { seed: seed + round, init: best.cells, narrative: program.narrative, iterations: 25 * nCells }), { visitors, seed: evalSeed, gestures }),
      trial(site, program, g2, grow(site, g2, { seed: seed + 7919 * round, narrative: program.narrative }), { visitors, seed: evalSeed, gestures }),
      trial(site, program, g3, grow(site, g3, { seed: seed + 104729 * round, narrative: program.narrative }), { visitors, seed: evalSeed, gestures }),
    ];
    candidates.forEach(tick);
    const top = candidates.reduce((a, b) => (b.result.total > a.result.total ? b : a));
    if (top.result.total > best.result.total) { best = top; best.round = round; }
    history.push({ round, score: best.result.total, candidates: candidates.map((c) => c.result.total) });
    onRound?.({ round, score: top.result.total, best: best.result.total, ...best });
  }
  return { best, history };
}
