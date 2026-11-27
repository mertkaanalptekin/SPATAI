// The emergence loop: grow, place, walk visitors through, vary, keep the best (docs/DESIGNER.md D14).

import { galleriesFor, grow, buildLayout } from './layout.js';
import { placePieces } from './placement.js';
import { evaluate, score } from './evaluate.js';

const SHORTFALL = 0.15;     // a piece is under-perceived when it is this far below what it should be
const GROWTH = 1.2;         // D14: target × 1.2 for an under-performing gallery
const SHRINK = 0.9;         // D14: target × 0.9 for an over-performing low-priority gallery

/** One candidate: lay out, place, evaluate (with the same visitors every time), score. */
function trial(site, program, galleries, cells, { visitors, seed }) {
  const layout = buildLayout(site, program, galleries.map((g) => ({ ...g })), cells);
  const placement = placePieces(layout);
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
export function emerge(site, program, { rounds = 4, visitors = 6, seed = 1, onRound = null, onProgress = null } = {}) {
  const base = galleriesFor(program);
  const nCells = site.mask.reduce((a, b) => a + b, 0);
  const evalSeed = seed * 101;
  const total = 1 + 3 * (rounds - 1);
  let done = 0;
  const tick = () => { done++; onProgress?.(done / total); };

  let best = trial(site, program, base, grow(site, base, { seed, narrative: program.narrative }), { visitors, seed: evalSeed });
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
      trial(site, program, g1, grow(site, g1, { seed: seed + round, init: best.cells, narrative: program.narrative, iterations: 25 * nCells }), { visitors, seed: evalSeed }),
      trial(site, program, g2, grow(site, g2, { seed: seed + 7919 * round, narrative: program.narrative }), { visitors, seed: evalSeed }),
      trial(site, program, g3, grow(site, g3, { seed: seed + 104729 * round, narrative: program.narrative }), { visitors, seed: evalSeed }),
    ];
    candidates.forEach(tick);
    const top = candidates.reduce((a, b) => (b.result.total > a.result.total ? b : a));
    if (top.result.total > best.result.total) { best = top; best.round = round; }
    history.push({ round, score: best.result.total, candidates: candidates.map((c) => c.result.total) });
    onRound?.({ round, score: top.result.total, best: best.result.total, ...best });
  }
  return { best, history };
}
