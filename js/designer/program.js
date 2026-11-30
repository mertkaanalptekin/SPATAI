// Exhibition program: sections, pieces, their dimensions and priorities (docs/DESIGNER.md D5-D8).

export const KINDS = {
  painting: { wall: true, w: [0.6, 2.4], d: [0.05, 0.1], h: [0.5, 2.0] },
  screen: { wall: true, w: [1.6, 3.0], d: [0.1, 0.1], h: [1.0, 1.8] },
  sculpture: { wall: false, w: [0.5, 1.5], d: [0.5, 1.5], h: [0.8, 2.2] },
  installation: { wall: false, w: [2, 6], d: [2, 5], h: [2, 3.5] },
};
export const DEFAULT_PRIORITY = 2;

/** A small seeded random generator (mulberry32), so programs and layouts can be reproduced. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round2 = (x) => Math.round(x * 100) / 100;
const num = (x) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));

/**
 * D5-D6: a complete program. Missing dimensions are filled by kind, with the middle of the range
 * (mode 'default') or a seeded random value in it (mode 'random'); missing priorities are 2 and
 * missing sections the first. Every returned piece says which values were filled in.
 */
export function normalizeProgram(input, { mode = 'default', seed = 1 } = {}) {
  const r = rng(seed);
  const sections = (input.sections?.length ? input.sections : [{ id: 'S1', name: 'Exhibition' }])
    .map((s, i) => ({ id: String(s.id ?? `S${i + 1}`), name: String(s.name ?? `Section ${i + 1}`) }));
  const sectionIds = new Set(sections.map((s) => s.id));
  const seen = new Set();
  const pieces = (input.pieces ?? []).map((p, i) => {
    // D31: a free-standing piece can carry an imported 3D model; its size then comes from the model.
    const model = p.model && Array.isArray(p.model.hull) && p.model.hull.length >= 3 ? p.model : null;
    const kind = KINDS[p.kind] ? (model && KINDS[p.kind].wall ? 'installation' : p.kind) : (model ? 'installation' : 'painting');
    const k = KINDS[kind], filled = [];
    const dim = (key) => {
      if (model) return model[key];
      const v = num(p[key]);
      if (v !== null && v > 0) return v;
      filled.push(key);
      const [lo, hi] = k[key];
      return round2(mode === 'random' ? lo + (hi - lo) * r() : (lo + hi) / 2);
    };
    let id = String(p.id ?? `P${i + 1}`);
    while (seen.has(id)) id += "'";
    seen.add(id);
    const pr = num(p.priority);
    const priority = pr !== null ? Math.min(5, Math.max(1, Math.round(pr))) : (filled.push('priority'), DEFAULT_PRIORITY);
    const known = sectionIds.has(String(p.section));
    if (!known) filled.push('section');
    const section = known ? String(p.section) : sections[0].id;
    return { id, name: String(p.name ?? id), kind, w: dim('w'), d: dim('d'), h: dim('h'), priority, section, filled, model };
  });
  return { title: String(input.title ?? 'Untitled exhibition'), narrative: input.narrative !== false, sections, pieces };
}

/** D8: the demo program: five sections in a linear narrative, twenty pieces, two highlights. */
export function demoProgram() {
  const P = (id, name, kind, section, priority, w, d, h) => ({ id, name, kind, section, priority, w, d, h });
  return {
    title: 'Light and Matter',
    narrative: true,
    sections: [
      { id: 'S1', name: 'Prologue' }, { id: 'S2', name: 'Origins' }, { id: 'S3', name: 'Turning Point' },
      { id: 'S4', name: 'Legacy' }, { id: 'S5', name: 'Epilogue' },
    ],
    pieces: [
      P('P1', 'Welcome film', 'screen', 'S1', 2, 2.4, 0.1, 1.4),
      P('P2', 'Map of the voyage', 'painting', 'S1', 2, 2.0, 0.06, 1.2),
      P('P3', 'Early sketch I', 'painting', 'S2', 1, 0.6, 0.05, 0.8),
      P('P4', 'Early sketch II', 'painting', 'S2', 1),
      P('P5', 'Portrait of the founder', 'painting', 'S2', 3, 1.2, 0.08, 1.6),
      P('P6', 'Clay study', 'sculpture', 'S2', 2),
      P('P7', 'Workshop bench', 'installation', 'S2', 2, 3, 2, 2),
      P('P8', 'The Great Lens', 'installation', 'S3', 5, 4, 4, 3.2),          // the most popular installation
      P('P9', 'Letters', 'painting', 'S3', 2),
      P('P10', 'Storm at sea', 'painting', 'S3', 4, 2.4, 0.08, 1.8),
      P('P11', 'Bronze figure', 'sculpture', 'S3', 3, 0.8, 0.8, 1.9),
      P('P12', 'Night Garden', 'painting', 'S4', 5, 2.2, 0.08, 1.6),         // the fan favourite
      P('P13', 'Studies of light I', 'painting', 'S4', 2),
      P('P14', 'Studies of light II', 'painting', 'S4', 2),
      P('P15', 'Archive wall', 'screen', 'S4', 2),
      P('P16', 'Glass column', 'sculpture', 'S4', 3),
      P('P17', 'Late work I', 'painting', 'S5', 2),
      P('P18', 'Late work II', 'painting', 'S5', 2),
      P('P19', 'Reflection room', 'installation', 'S5', 3, 3, 3, 2.6),
      P('P20', 'Closing film', 'screen', 'S5', 1),
    ],
  };
}
