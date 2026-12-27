import * as THREE from 'three';
import { rng } from './Layout';
import type { Part } from './BlockPlan';
import { STYLE } from './Facade';
import { DressKit, dressMaterial } from './DressKit';
import { lodBuild } from './Materials';

/**
 * Low/mid-rise roof detail for the bridge / helicopter view (flat roofs under 45 m): framed skylights (warm at night),
 * roof hatches, vent stacks + mushroom vents, duct runs, condenser fans, satellite dishes, cable trays and a coping
 * line on the parapet. One merged non-casting mesh per 256 m chunk, hidden beyond 320 m. Own RNG (layout-stable).
 */
export function buildRoofDetail(group: THREE.Group, parts: Part[]) {
  const R = rng(0x2f0f), k = new DressKit(256);
  // distance tiers (64 m chunks): vents / pipes / rails under 0.8 m end at 120 m, AC units / hatches under 2 m at 200 m
  if (lodBuild()) { k.fine = 0.8; k.mid = 2; }
  let n = 0;
  for (const p of parts) {
    const top = p.y0 + p.h;
    if (!p.top || p.roof || p.round || p.style === STYLE.HOUSE || top > 45 || p.w < 9 || p.d < 9) continue;
    const y = p.y0 + p.h - Math.min(0.95, 0.3 * p.h); // roof deck (inside the parapet)
    const iw = p.w / 2 - 2.0, id = p.d / 2 - 2.0;
    const rx = () => p.x + (R() * 2 - 1) * iw, rz = () => p.z + (R() * 2 - 1) * id;
    // coping cap on the parapet (light line that reads from above)
    for (const [cx, cz, w, d] of [[p.x, p.z - p.d / 2 + 0.15, p.w, 0.36], [p.x, p.z + p.d / 2 - 0.15, p.w, 0.36], [p.x - p.w / 2 + 0.15, p.z, 0.36, p.d], [p.x + p.w / 2 - 0.15, p.z, 0.36, p.d]])
      k.box(cx, top, cz, w + 0.04, 0.08, d + 0.04, 0x8f887b);
    // skylights: a row of framed glass boxes
    if (R() < 0.6) {
      const along = p.w > p.d, cnt = 2 + Math.floor(R() * 3), sx = rx(), sz = rz();
      for (let i = 0; i < cnt; i++) {
        const x = along ? p.x + (i - (cnt - 1) / 2) * 3.2 : sx, z = along ? sz : p.z + (i - (cnt - 1) / 2) * 3.2;
        if (Math.abs(x - p.x) > iw || Math.abs(z - p.z) > id) continue;
        k.box(x, y, z, 2.0, 0.35, 1.4, 0x6a6e72);
        k.box(x, y + 0.35, z, 1.8, 0.12, 1.2, 0x8ab0c0, 0, R() < 0.55 ? 0.35 : 0);
      }
    }
    // hatch, vent stacks, mushroom vents
    k.box(rx(), y, rz(), 1.0, 0.55, 1.0, 0x7a7c7e);
    for (let i = 0, m = 2 + Math.floor(R() * 4); i < m; i++) {
      const x = rx(), z = rz(), h = 0.8 + R() * 1.6;
      k.prism(x, y, z, 0.12, h, 0x5a5e62, 6);
      if (R() < 0.5) k.prism(x, y + h, z, 0.26, 0.12, 0x6a6e72, 6);
    }
    // duct run between two points + condenser fans
    if (R() < 0.55) {
      const x0 = rx(), z0 = rz(), x1 = rx(), z1 = rz();
      k.box((x0 + x1) / 2, y + 0.5, z0, Math.abs(x1 - x0) + 0.6, 0.6, 0.6, 0x9aa0a4);
      k.box(x1, y + 0.5, (z0 + z1) / 2, 0.6, 0.6, Math.abs(z1 - z0) + 0.6, 0x9aa0a4);
      for (const [x, z] of [[x0, z0], [x1, z1]]) { k.box(x, y, z, 0.3, 0.5, 0.3, 0x6a6e72); }
    }
    for (let i = 0, m = Math.floor(R() * 3); i < m; i++) {
      const x = rx(), z = rz();
      k.box(x, y, z, 1.3, 1.0, 1.3, 0x9a9d9e);
      k.prism(x, y + 1.0, z, 0.5, 0.04, 0x2a2c2e, 8);
    }
    if (R() < 0.35) { const x = rx(), z = rz(); k.prism(x, y, z, 0.05, 1.2, 0x8a8f94, 4); k.lump(x, y + 1.1, z, 0.45, 0.12, 0.45, 0xb4b2aa, R() * 6); }
    n++;
  }
  const verts = k.flush(group, 'roof-detail', dressMaterial(), 320, false, 120, 200);
  return { roofs: n, verts };
}
