// Measurements (docs/DESIGNER.md D35): distances along a chain of points, and areas of polygons.

import { polygonArea } from './shapes.js';

const len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** { segments: [m...], total } for a distance chain, or { area, perimeter } for an area. */
export function summary(m) {
  if (m.type === 'area') {
    const pts = m.pts;
    let perimeter = 0;
    for (let i = 0; i < pts.length; i++) perimeter += len(pts[i], pts[(i + 1) % pts.length]);
    return { area: pts.length >= 3 ? Math.abs(polygonArea(pts)) : 0, perimeter: pts.length >= 2 ? perimeter : 0 };
  }
  const segments = [];
  for (let i = 1; i < m.pts.length; i++) segments.push(len(m.pts[i - 1], m.pts[i]));
  return { segments, total: segments.reduce((a, b) => a + b, 0) };
}

/** Text for a measurement: "4.25 m" or "12.40 m² · 14.10 m". */
export function label(m) {
  const s = summary(m);
  return m.type === 'area' ? `${s.area.toFixed(2)} m² · perimeter ${s.perimeter.toFixed(2)} m` : `${s.total.toFixed(2)} m`;
}

/** Grid snapping: the nearest multiple of `step` (metres). */
export const snapToGrid = ([x, y], step) => [Math.round(x / step) * step, Math.round(y / step) * step];

/** The nearest of `points` within `tol` of p, or null. */
export function snapToPoints(p, points, tol) {
  let best = null;
  for (const q of points) { const d = len(p, q); if (d <= tol && (!best || d < best[1])) best = [q, d]; }
  return best && best[0];
}
