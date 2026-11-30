// Importing building models as sites (docs/DESIGNER.md D3): OBJ text and Rhino .3dm (via rhino3dm.js).
// A model becomes a triangle soup in metres, Z up, then a 1 m footprint grid.

import { makeSite, boundaryCells } from './sites.js';

export const UNITS = { m: 1, cm: 0.01, mm: 0.001, ft: 0.3048, in: 0.0254 };

/** OBJ → { positions: [[x,y,z]...], triangles: [[a,b,c]...] } (polygons fan-triangulated). */
export function parseOBJ(text) {
  const positions = [], triangles = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('v ')) {
      const [, x, y, z] = line.split(/\s+/).map(Number);
      positions.push([x, y, z]);
    } else if (line.startsWith('f ')) {
      const idx = line.split(/\s+/).slice(1).map((t) => {
        const n = parseInt(t.split('/')[0], 10);
        return n < 0 ? positions.length + n : n - 1;
      });
      for (let i = 1; i + 1 < idx.length; i++) triangles.push([idx[0], idx[i], idx[i + 1]]);
    }
  }
  return { positions, triangles };
}

/** .3dm (ArrayBuffer) → triangle soup, using a loaded rhino3dm module. Meshes, extrusions and breps. */
export function parse3dm(buffer, rhino) {
  const doc = rhino.File3dm.fromByteArray(new Uint8Array(buffer));
  if (!doc) throw new Error('Not a readable .3dm file');
  const positions = [], triangles = [];
  const addMesh = (mesh) => {
    if (!mesh) return;
    const base = positions.length, vs = mesh.vertices(), fs = mesh.faces();
    for (let i = 0; i < vs.count; i++) positions.push(vs.get(i));
    for (let i = 0; i < fs.count; i++) {
      const [a, b, c, d] = fs.get(i);
      triangles.push([base + a, base + b, base + c]);
      if (d !== c) triangles.push([base + a, base + c, base + d]);
    }
  };
  // rhino3dm enums are objects: compare their values.
  const is = (a, b) => a === b || (a?.value !== undefined && a.value === b?.value);
  const objs = doc.objects();
  for (let i = 0; i < objs.count; i++) {
    const g = objs.get(i).geometry();
    const type = g.objectType;
    if (is(type, rhino.ObjectType.Mesh)) addMesh(g);
    else if (is(type, rhino.ObjectType.Extrusion)) addMesh(g.getMesh(rhino.MeshType.Any) ?? meshFromBrep(rhino, g.toBrep(true)));
    else if (is(type, rhino.ObjectType.Brep)) addMesh(meshFromBrep(rhino, g));
  }
  const unit = doc.settings().modelUnitSystem, U = rhino.UnitSystem;
  const scales = [[U.Millimeters, 0.001], [U.Centimeters, 0.01], [U.Meters, 1], [U.Feet, 0.3048], [U.Inches, 0.0254]];
  const scale = scales.find(([u]) => is(unit, u))?.[1] ?? 1;
  return { positions, triangles, unitScale: scale };
}

function meshFromBrep(rhino, brep) {
  if (!brep) return null;
  try {
    const meshes = rhino.Mesh.createFromBrep(brep, rhino.MeshingParameters.default ?? rhino.MeshingParameters.coarse);
    if (meshes?.length) {
      const m = new rhino.Mesh();
      for (const x of meshes) m.append(x);
      return m;
    }
  } catch { /* older rhino3dm: fall back to the render meshes stored with the faces */ }
  const out = new rhino.Mesh();
  const faces = brep.faces();
  for (let i = 0; i < faces.count; i++) { const m = faces.get(i).getMesh(rhino.MeshType.Any); if (m) out.append(m); }
  return out;
}

/** Positions in the file's axes and unit → metres, Z up. */
export function toZUp(positions, up = 'y', scale = 1) {
  return positions.map(([x, y, z]) => (up === 'y' ? [x * scale, -z * scale, y * scale] : [x * scale, y * scale, z * scale]));
}

/** [min, max] without spreading (models can have millions of vertices). */
function range(values) {
  let lo = Infinity, hi = -Infinity;
  for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return [lo, hi];
}

function inTriangle(px, py, a, b, c) {
  const d1 = (px - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (py - b[1]);
  const d2 = (px - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (py - c[1]);
  const d3 = (px - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (py - a[1]);
  const neg = d1 < 0 || d2 < 0 || d3 < 0, pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/**
 * D3: a site from a triangle soup (metres, Z up). The footprint is every triangle within 0.3 m of
 * the lowest level (or all triangles, flattened, if none is), rasterised on the 1 m grid.
 */
export function siteFromModel(model, { up = 'y', unit = 'm', name = 'Imported model' } = {}) {
  const scale = model.unitScale ?? UNITS[unit] ?? 1;
  const P = toZUp(model.positions, model.unitScale ? 'z' : up, scale);
  if (!P.length || !model.triangles.length) throw new Error('The model has no faces');
  const [zMin, zMax] = range(P.map((p) => p[2]));
  let tris = model.triangles.filter((t) => t.every((i) => P[i][2] <= zMin + 0.3));
  if (tris.length === 0) tris = model.triangles;
  const [xMin, xMax] = range(tris.flat().map((i) => P[i][0])), [yMin, yMax] = range(tris.flat().map((i) => P[i][1]));
  const x0 = Math.floor(xMin), y0 = Math.floor(yMin);
  const nx = Math.max(1, Math.ceil(xMax - x0)), ny = Math.max(1, Math.ceil(yMax - y0));
  if (nx * ny > 250000) throw new Error(`The footprint is ${nx} × ${ny} m; check the unit (it should be under 500 × 500 m)`);
  const mask = new Uint8Array(nx * ny);
  for (const [a, b, c] of tris) {
    const A = P[a], B = P[b], C = P[c];
    const i0 = Math.max(0, Math.floor(Math.min(A[0], B[0], C[0]) - x0)), i1 = Math.min(nx - 1, Math.floor(Math.max(A[0], B[0], C[0]) - x0));
    const j0 = Math.max(0, Math.floor(Math.min(A[1], B[1], C[1]) - y0)), j1 = Math.min(ny - 1, Math.floor(Math.max(A[1], B[1], C[1]) - y0));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (inTriangle(x0 + i + 0.5, y0 + j + 0.5, A, B, C)) mask[j * nx + i] = 1;
    }
  }
  // Trim to the occupied cells (wall thickness can spill past the floor).
  let iMin = nx, iMax = -1, jMin = ny, jMax = -1;
  for (let k = 0; k < mask.length; k++) if (mask[k]) { const i = k % nx, j = Math.floor(k / nx); iMin = Math.min(iMin, i); iMax = Math.max(iMax, i); jMin = Math.min(jMin, j); jMax = Math.max(jMax, j); }
  if (iMax < 0) throw new Error('No floor found in the model');
  const tx = iMax - iMin + 1, ty = jMax - jMin + 1, trimmed = new Uint8Array(tx * ty);
  for (let j = 0; j < ty; j++) for (let i = 0; i < tx; i++) trimmed[j * tx + i] = mask[(j + jMin) * nx + (i + iMin)];
  return finishSite(name, tx, ty, trimmed, zMax - zMin, P.map(([x, y, z]) => [x - x0 - iMin, y - y0 - jMin, z - zMin]), model.triangles);
}

function finishSite(name, nx, ny, mask, height, positions, triangles) {
  const site = makeSite({
    name, nx, ny, mask, height: Math.min(12, Math.max(3, height)), entrance: 0, exit: 0, source: name,
    mesh: { positions, triangles },
  });
  const edge = boundaryCells(site);
  if (!edge.length) throw new Error('No floor found in the model');
  const midY = ny / 2;
  const pick = (sign) => edge.reduce((best, k) => {
    const score = sign * (k % nx) * 1000 - Math.abs(Math.floor(k / nx) + 0.5 - midY);
    return score > best[1] ? [k, score] : best;
  }, [edge[0], -Infinity])[0];
  site.entrance = pick(-1);
  site.exit = pick(1);
  return site;
}
