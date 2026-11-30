// Rhino .3dm export (docs/DESIGNER.md D19), written with rhino3dm.js: metres, Z up, meshes on AIA layers.

import { solids } from './geometry.js';
import { LAYERS } from './export-dxf.js';

const ACI_RGB = { 1: [255, 0, 0], 2: [255, 255, 0], 3: [0, 255, 0], 4: [0, 255, 255], 5: [0, 0, 255], 6: [255, 0, 255], 7: [40, 40, 40], 8: [128, 128, 128] };

/** The .3dm bytes of a layout, given a loaded rhino3dm module. */
export function export3dm(layout, placement, rhino) {
  const doc = new rhino.File3dm();
  doc.settings().modelUnitSystem = rhino.UnitSystem.Meters;
  const layerIndex = new Map();
  const allLayers = [...LAYERS, ['A-FLOR', 8, 'Floors']];
  for (const [name, aci] of allLayers) {
    const layer = new rhino.Layer();
    layer.name = name;
    const [r, g, b] = ACI_RGB[aci] ?? [0, 0, 0];
    layer.color = { r, g, b, a: 255 };
    layerIndex.set(name, doc.layers().add(layer));
  }
  for (const s of solids(layout, placement)) {
    const mesh = new rhino.Mesh();
    for (const [x, y, z] of s.vertices) mesh.vertices().add(x, y, z);
    for (const f of s.faces) {
      if (f.length === 4) mesh.faces().addQuadFace(f[0], f[1], f[2], f[3]);
      else mesh.faces().addTriFace(f[0], f[1], f[2]);
    }
    mesh.normals().computeNormals();
    mesh.compact();
    const attr = new rhino.ObjectAttributes();
    attr.layerIndex = layerIndex.get(s.layer);
    attr.name = s.name;
    doc.objects().add(mesh, attr);
  }
  return doc.toByteArray();
}
