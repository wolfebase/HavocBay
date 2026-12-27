import * as THREE from 'three';
import { HALF_Z, HOOP_X, RIM_Y } from './CourtMatch';

type Part = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx?: number, ry?: number, rz?: number, hex?: number) => THREE.BufferGeometry;
const CLAY = 0xb9583a, SEA = 0x1f5c66, KEY = 0x174a54, SUN = 0xf0b545, WHITE = 0xf4f2ea, POLE = 0x22303a;

/** floor, lines and the two baskets of the court by the sea, as parts for the merged kit; cx, cz = centre spot, b = ground height */
export function courtParts(part: Part, cx: number, cz: number, b: number): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [], L = HOOP_X + 1.2, W = HALF_Z, y = b + 0.1; // y = playing surface; every layer of paint 5 mm higher
  const box = (w: number, h: number, d: number, x: number, yy: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) => out.push(part(new THREE.BoxGeometry(w, h, d), cx + x, yy, cz + z, rx, ry, rz, hex));
  const paint = (w: number, d: number, x: number, z: number, layer: number, hex: number) => out.push(part(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), cx + x, y + layer * 0.005, cz + z, 0, 0, 0, hex));
  const ring = (r0: number, r1: number, x: number, layer: number, hex: number, from = 0, len = Math.PI * 2) => out.push(part(new THREE.RingGeometry(r0, r1, 48, 1, from, len).rotateX(-Math.PI / 2), cx + x, y + layer * 0.005, cz, 0, 0, 0, hex));
  box(34, 0.7, 15.6, 0, b - 0.25, 0, 0x55595f); // concrete slab, top edge at y
  paint(33.4, 15, 0, 0, 1, SEA); paint(L * 2, W * 2, 0, 0, 2, CLAY);
  // the setting sun in the centre circle
  ring(0, 1.8, 0, 3, SUN); for (let i = 0; i < 4; i++) { const z = 0.35 + i * 0.4, w = 2 * Math.sqrt(Math.max(0, 1.75 ** 2 - (z + 0.08) ** 2)); paint(w, 0.09 + i * 0.035, 0, z, 4, CLAY); }
  ring(1.8, 1.9, 0, 5, WHITE); paint(0.1, W - 1.9, 0, -(W + 1.9) / 2, 5, WHITE); paint(0.1, W - 1.9, 0, (W + 1.9) / 2, 5, WHITE);
  for (const s of [1, -1]) {
    paint(L * 2 + 0.1, 0.1, 0, s * W, 5, WHITE); paint(0.1, W * 2, s * L, 0, 5, WHITE); // side and base lines
    const h = s * HOOP_X, line = s * (HOOP_X - 4.6), len = L - (HOOP_X - 4.6), mid = s * (L - len / 2);
    paint(len, 4.6, mid, 0, 3, KEY); for (const z of [-2.3, 2.3]) paint(len, 0.1, mid, z, 5, WHITE); paint(0.1, 4.7, line, 0, 5, WHITE);
    ring(1.75, 1.85, line, 5, WHITE, s > 0 ? Math.PI / 2 : -Math.PI / 2, Math.PI); ring(5.95, 6.05, h, 5, WHITE, s > 0 ? Math.PI / 2 : -Math.PI / 2, Math.PI);
    for (const z of [-6, 6]) paint(1.2, 0.1, s * (HOOP_X + 0.6), z, 5, WHITE); for (const x of [1.2, 2.2, 3.2]) for (const z of [-2.5, 2.5]) paint(0.1, 0.3, s * (HOOP_X - x), z, 5, WHITE);
    // basket: padded post, arm, glass-white board with frame and target, rim, net of crossed cords
    const post = s * (HOOP_X + 2), face = s * (HOOP_X + 0.38), team = s > 0 ? 0xc62f36 : 0x2450c4;
    out.push(part(new THREE.CylinderGeometry(0.1, 0.12, 3.6, 12), cx + post, b + 1.9, cz, 0, 0, 0, POLE)); out.push(part(new THREE.CylinderGeometry(0.24, 0.24, 1.7, 14), cx + post, y + 0.87, cz, 0, 0, 0, team));
    box(1.75, 0.13, 0.13, s * (HOOP_X + 1.2), b + 3.62, 0, POLE, 0, 0, 0); box(1.6, 0.08, 0.08, s * (HOOP_X + 1.2), b + 3.2, 0, POLE, 0, 0, s * 0.42);
    const by = y + 3.42; box(0.05, 1.05, 1.8, face, by, 0, 0xe9eef0);
    const f = face - s * 0.032; for (const e of [-1, 1]) { box(0.02, 0.06, 1.8, f, by + e * 0.5, 0, team); box(0.02, 1.05, 0.06, f, by, e * 0.87, team); box(0.02, 0.45, 0.05, f, by - 0.08, e * 0.28, 0xd8541e); } box(0.02, 0.05, 0.6, f, by + 0.14, 0, 0xd8541e); box(0.02, 0.05, 0.6, f, by - 0.3, 0, 0xd8541e);
    out.push(part(new THREE.TorusGeometry(0.235, 0.018, 8, 28), cx + h, y + RIM_Y, cz, Math.PI / 2, 0, 0, 0xe0561c)); box(0.16, 0.04, 0.12, s * (HOOP_X + 0.3), y + RIM_Y - 0.01, 0, 0xe0561c);
    const cord = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion(), p0 = new THREE.Vector3(), p1 = new THREE.Vector3(), rad = [0.23, 0.17, 0.125, 0.115];
    for (let r = 0; r < 3; r++) for (let i = 0; i < 12; i++) for (const e of [-1, 1]) {
      const a0 = (i + r * 0.5) * Math.PI / 6, a1 = a0 + e * Math.PI / 12; p0.set(Math.cos(a0) * rad[r], -r * 0.15, Math.sin(a0) * rad[r]); p1.set(Math.cos(a1) * rad[r + 1], -(r + 1) * 0.15, Math.sin(a1) * rad[r + 1]);
      cord.subVectors(p1, p0); const g = new THREE.CylinderGeometry(0.006, 0.006, cord.length(), 3, 1, true).applyQuaternion(q.setFromUnitVectors(up, cord.normalize())); g.translate((p0.x + p1.x) / 2, (p0.y + p1.y) / 2, (p0.z + p1.z) / 2);
      out.push(part(g, cx + h, y + RIM_Y - 0.01, cz, 0, 0, 0, WHITE));
    }
  }
  return out;
}
