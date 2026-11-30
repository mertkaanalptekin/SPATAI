// Runs the emergence loop off the page's main thread (docs/DESIGNER.md D14).

import { makeSite } from './sites.js';
import { emerge } from './emerge.js';
import { evaluate, score } from './evaluate.js';

self.onmessage = (e) => {
  const { site: s, program, opts } = e.data;
  const site = makeSite({ ...s, mask: Uint8Array.from(s.mask), cuts: [] });
  site.cuts = new Set(s.cuts);
  try {
    if (e.data.type === 'evaluate') {   // D32: score the layout as the user edited it
      const L = e.data.layout;
      const layout = { site, program, cells: Int16Array.from(L.cells), doors: L.doors, missing: L.missing, galleries: L.galleries, freeWalls: L.freeWalls ?? [], smooth: L.smooth ?? [] };
      const placement = e.data.placement;
      const evaluation = evaluate(layout, placement, { ...opts, onProgress: (f) => self.postMessage({ type: 'progress', f }) });
      const result = score(layout, placement, evaluation);
      self.postMessage({ type: 'evaluated', best: pack({ round: -1, layout, placement, evaluation, result }) });
      return;
    }
    const { best, history } = emerge(site, program, {
      ...opts,
      onProgress: (f) => self.postMessage({ type: 'progress', f }),
      onRound: (r) => self.postMessage({ type: 'round', round: r.round, score: r.score, best: r.best }),
    });
    self.postMessage({ type: 'done', history, best: pack(best) });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err?.message ?? err) });
  }
};

/** What the page needs of the best round (everything plain, heatmaps as typed arrays). */
export function pack(best) {
  const { layout, placement, evaluation, result } = best;
  return {
    round: best.round,
    cells: Array.from(layout.cells),
    galleries: layout.galleries,
    doors: layout.doors,
    missing: layout.missing,
    freeWalls: layout.freeWalls ?? [],
    smooth: layout.smooth ?? [],
    placement,
    result,
    evaluation: {
      seenHeat: evaluation.seenHeat, walkHeat: evaluation.walkHeat, heatNx: evaluation.walls.nx, heatNy: evaluation.walls.ny,
      trapped: evaluation.trapped, meanRun1: evaluation.meanRun1, narrativeViolations: evaluation.narrativeViolations,
      galleryMemory: evaluation.gallery.map((g) => g.memory), galleryEntries: evaluation.gallery.map((g) => g.entries),
    },
  };
}
