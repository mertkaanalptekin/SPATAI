// Sites: the building shell as a 1 m grid of usable floor (docs/DESIGNER.md D1-D2).
// Cell (i, j) covers x in [i, i+1), y in [j, j+1) metres; its index is j*nx + i.

export const SITE_CELL = 1.0;

/** A site from a mask. `cuts` are [cellA, cellB] pairs whose shared edge must stay a wall. */
export function makeSite({ name, nx, ny, mask, height, entrance, exit, cuts = [], source = 'mock-up', mesh = null }) {
  const cutSet = new Set(cuts.map(([a, b]) => edgeKey(a, b)));
  return { name, nx, ny, mask, height, entrance, exit, cuts: cutSet, source, mesh };
}

export const edgeKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
export const cellIndex = (site, i, j) => j * site.nx + i;
export const cellCentre = (site, k) => [(k % site.nx) + 0.5, Math.floor(k / site.nx) + 0.5];
export const inside = (site, k) => k >= 0 && k < site.mask.length && site.mask[k] === 1;
export const area = (site) => site.mask.reduce((a, b) => a + b, 0);

/** 4-neighbours of k inside the site and not across a cut. */
export function neighbours(site, k) {
  const i = k % site.nx, j = Math.floor(k / site.nx), out = [];
  if (i + 1 < site.nx) out.push(k + 1);
  if (i > 0) out.push(k - 1);
  if (j + 1 < site.ny) out.push(k + site.nx);
  if (j > 0) out.push(k - site.nx);
  return out.filter((n) => site.mask[n] && !site.cuts.has(edgeKey(k, n)));
}

/** Walking distance (in cells) from `start` to every cell, respecting cuts; Infinity outside. */
export function walkDistance(site, start) {
  const d = new Float64Array(site.mask.length).fill(Infinity);
  d[start] = 0;
  const queue = [start];
  for (let q = 0; q < queue.length; q++) {
    const k = queue[q];
    for (const n of neighbours(site, k)) if (d[n] === Infinity) { d[n] = d[k] + 1; queue.push(n); }
  }
  return d;
}

function paint(nx, ny, rects, holes = []) {
  const mask = new Uint8Array(nx * ny);
  const fill = ([x0, y0, x1, y1], v) => {
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) mask[j * nx + i] = v;
  };
  for (const r of rects) fill(r, 1);
  for (const r of holes) fill(r, 0);
  return mask;
}

/** D2: the mock-up sites. */
export function mockSites() {
  const long = { nx: 48, ny: 14 };
  const loft = { nx: 32, ny: 32 };
  const lw = { nx: 40, ny: 40 };
  const ring = { nx: 36, ny: 30 };
  // The ring is walked round: a cut runs from the void to the south wall between entrance and exit.
  const ringCuts = [];
  for (let j = 0; j < 9; j++) ringCuts.push([j * ring.nx + 17, j * ring.nx + 18]);
  return [
    makeSite({ name: 'Long Hall', ...long, height: 4.5, mask: paint(long.nx, long.ny, [[0, 0, 48, 14]]),
      entrance: 7 * long.nx + 0, exit: 7 * long.nx + 47 }),
    makeSite({ name: 'Square Loft', ...loft, height: 6, mask: paint(loft.nx, loft.ny, [[0, 0, 32, 32]]),
      entrance: 0 * loft.nx + 2, exit: 0 * loft.nx + 29 }),
    makeSite({ name: 'L-Wing', ...lw, height: 4.5, mask: paint(lw.nx, lw.ny, [[0, 0, 40, 14], [26, 14, 40, 40]]),
      entrance: 7 * lw.nx + 0, exit: 39 * lw.nx + 33 }),
    makeSite({ name: 'Courtyard Ring', ...ring, height: 5, mask: paint(ring.nx, ring.ny, [[0, 0, 36, 30]], [[10, 9, 26, 21]]),
      entrance: 0 * ring.nx + 15, exit: 0 * ring.nx + 20, cuts: ringCuts }),
  ];
}

/** Cells on the boundary of the site (a side touching outside). */
export function boundaryCells(site) {
  const out = [];
  for (let k = 0; k < site.mask.length; k++) {
    if (!site.mask[k]) continue;
    const i = k % site.nx, j = Math.floor(k / site.nx);
    if (i === 0 || j === 0 || i === site.nx - 1 || j === site.ny - 1
        || !site.mask[k - 1] || !site.mask[k + 1] || !site.mask[k - site.nx] || !site.mask[k + site.nx]) out.push(k);
  }
  return out;
}

/** The side of boundary cell k that faces outside, as a unit vector (for doors to the street). */
export function outwardSide(site, k) {
  const i = k % site.nx, j = Math.floor(k / site.nx);
  const out = (ii, jj) => ii < 0 || jj < 0 || ii >= site.nx || jj >= site.ny || !site.mask[jj * site.nx + ii];
  if (out(i - 1, j)) return [-1, 0];
  if (out(i + 1, j)) return [1, 0];
  if (out(i, j - 1)) return [0, -1];
  if (out(i, j + 1)) return [0, 1];
  return null;
}
