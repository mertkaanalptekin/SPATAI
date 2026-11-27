// OBJ export (docs/DESIGNER.md D18): metres, Y up; one named object per solid, grouped by layer.

import { solids } from './geometry.js';

/** OBJ text of a layout. Plan (x, y, z up) → OBJ (x, z, -y). */
export function exportOBJ(layout, placement, { title = layout.program.title } = {}) {
  const lines = [`# ${title}: exhibition layout from the SPATAI designer`, `# Site: ${layout.site.name}. Units: metres. Y up.`];
  let base = 1;
  const clean = (s) => s.replace(/[^\w.-]+/g, '_');
  for (const s of solids(layout, placement)) {
    lines.push(`o ${clean(s.name)}`, `g ${s.layer}`);
    for (const [x, y, z] of s.vertices) lines.push(`v ${x.toFixed(4)} ${z.toFixed(4)} ${(-y).toFixed(4)}`);
    for (const f of s.faces) lines.push(`f ${f.map((i) => i + base).join(' ')}`);
    base += s.vertices.length;
  }
  return `${lines.join('\n')}\n`;
}
