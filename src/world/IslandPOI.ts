/**
 * Isla Fortuna points of interest, part 1: Hotel Fortuna (IslandHotel.ts), Puerto Fortuna
 * (harbour with jetties -> city.rural.moorings) and Club Marea (beach club with neon). Geometry is merged per
 * material bucket through a Kit shared with IslandSites.ts; signs come from one canvas atlas.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { terrainHeight, SEA, type Rng } from './Layout';
import { HARBOUR, CLUB } from './IslandLayout';
import { buildHotel } from './IslandHotel';
import { clubInterior } from './RoomClub';
import type { TreeSpot } from './Props';
import { canvasTex, hook, baseHook, mergeGeos, xf } from './Materials';
import { waterMaterial } from './Water';
import { furniture } from './PropKit';
import type { Kit } from './RuralKit';
import type { RuralCtx } from './RuralWorld';

// ---------------------------------------------------------------- sign atlas (2 x 2 slots of 512 x 256)
const SIGNS = ['HOTEL FORTUNA', 'CLUB MAREA', 'PUERTO FORTUNA', 'FORTUNA AIR'];
export class SignAtlas {
  private geos: THREE.BufferGeometry[] = [];
  quad(slot: number, w: number, h: number, m: THREE.Matrix4) {
    const p = new THREE.PlaneGeometry(w, h), uv = p.getAttribute('uv') as THREE.BufferAttribute;
    const ox = (slot % 2) * 0.5, oy = slot < 2 ? 0.5 : 0;
    for (let v = 0; v < uv.count; v++) uv.setXY(v, ox + uv.getX(v) * 0.5, oy + uv.getY(v) * 0.5);
    this.geos.push(p.applyMatrix4(m));
  }
  flush(c: RuralCtx) {
    if (!this.geos.length) return;
    const tex = canvasTex(1024, 512, (g) => {
      const slot = (i: number, bg: string, fg: string, font: string, glow: string | null, under: string | null) => {
        const ox = (i % 2) * 512, oy = i < 2 ? 0 : 256;
        g.fillStyle = bg; g.fillRect(ox, oy, 512, 256);
        g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = font;
        if (glow) { g.shadowColor = glow; g.shadowBlur = 22; }
        g.fillStyle = fg; g.fillText(SIGNS[i], ox + 256, oy + 120);
        g.shadowBlur = 0;
        if (under) { g.fillStyle = under; g.fillRect(ox + 70, oy + 186, 372, 10); }
      };
      slot(0, '#121a2c', '#ffd98a', 'bold 64px Georgia, serif', '#ffb040', '#ffd98a');
      slot(1, '#0c0812', '#ff5ab8', 'italic bold 84px Georgia, serif', '#ff2a9a', '#36e6ff');
      slot(2, '#13585a', '#f4f1e6', 'bold 58px Arial, sans-serif', null, '#f2c230');
      slot(3, '#f2f2ee', '#1c2a3a', 'bold 72px Arial, sans-serif', null, '#d8402a');
    });
    const mat = hook(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, side: THREE.DoubleSide }), 'isle-signs-v1', baseHook, (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * smoothstep(0.35, 0.6, max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b))) * (0.05 + 1.6 * uNight);`);
    });
    const m = new THREE.Mesh(mergeGeos(this.geos), mat);
    m.name = 'isle-signs';
    c.group.add(m);
  }
}
const M = (x: number, y: number, z: number, yaw = 0) => new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z);

/** Lamp post (merged into the metal bucket) + warm head glow + pooled light. Faces `yaw` (arm toward -Z local). */
export function kitLamp(k: Kit, c: RuralCtx, x: number, z: number, yaw: number, y = terrainHeight(x, z)) {
  k.put('metal', furniture.lampPost(), 0x6c7176, M(x, y, z, yaw));
  const hx = x - Math.sin(yaw) * 2.4, hz = z - Math.cos(yaw) * 2.4;
  k.add('warm', xf(new THREE.BoxGeometry(0.34, 0.06, 0.9), hx, y + 8.08, hz, yaw));
  c.lamps.push(new THREE.Vector3(hx, y + 8.15, hz));
  c.world.createCollider(RAPIER.ColliderDesc.cylinder(4.1, 0.14).setTranslation(x, y + 4.1, z));
}

// ---------------------------------------------------------------- Puerto Fortuna
function harbour(c: RuralCtx, k: Kit, sg: SignAtlas, R: Rng) {
  const qz = HARBOUR.z + 50, ay = 1.7;
  // quay wall along the cove's south shore
  k.box('wall', HARBOUR.x, SEA - 6, qz, 110, ay + 0.1 - (SEA - 6), 4, 0x9a968c);
  k.box('wall', HARBOUR.x, ay, qz - 1.6, 110, 0.25, 0.6, 0xf2c230, 0, false);
  // No static jetties or mooring piles here: this merged build has no update
  // loop to hide them, and they piled up with IsleHarbourPbr's moorings on
  // the same shore. The jetty finger shows live-only from IsleHarbourPbr
  // while a boat, ferry or run is live. Only the berth data is kept, so
  // IslandMarine still spawns boats at the named Puerto Fortuna moorings.
  for (const jx of [-32, 0, 32]) {
    const z1 = qz - 46; // bow out of the cove = north
    for (const s of [-1, 1]) for (const mz of [z1 + 12, z1 + 28]) {
      const mx = HARBOUR.x + jx + s * 6.5;
      if (SEA - terrainHeight(mx, mz) >= 2.5) c.moorings.push({ name: `Puerto Fortuna ${c.moorings.length + 1}`, x: mx, z: mz, yaw: Math.PI });
    }
  }
  // harbour master's hut, fuel pump, crates, crane, sign, lamps
  const fl = k.building(HARBOUR.x - 44, qz + 6, 9, 6, 3.4, 0xe8dcc0, 0, 1.6, 0x2a6a70);
  k.windows(HARBOUR.x - 44, qz + 6, 9, 6, fl, 1, 0, R);
  k.box('wall', HARBOUR.x + 18, ay, qz - 0.4, 1.2, 1.8, 0.8, 0xd8402a);
  for (let i = 0; i < 7; i++) k.box('wall', HARBOUR.x + 30 + (R() - 0.5) * 14, ay, qz + 4 + (R() - 0.5) * 4, 1.2 + R(), 1 + R() * 0.8, 1.2 + R(), [0x8a6a42, 0x2a6a8a, 0xb04a2a][i % 3], R() * 3, true);
  k.box('metal', HARBOUR.x + 46, ay, qz + 1, 1.2, 9, 1.2, 0xe0b030);
  k.box('metal', HARBOUR.x + 41, ay + 8.4, qz + 1, 11, 0.8, 0.8, 0xe0b030, 0, false);
  // double-sided: one face each way over a dark backing board (a single DoubleSide quad reads mirrored from the water)
  sg.quad(2, 7, 3.5, M(HARBOUR.x + 4, ay + 3.4, qz + 9.06, 0));
  sg.quad(2, 7, 3.5, M(HARBOUR.x + 4, ay + 3.4, qz + 8.94, Math.PI));
  k.box('wall', HARBOUR.x + 4, ay + 1.6, qz + 9, 7.2, 3.6, 0.08, 0x1a2230, 0, false);
  // At rest the POI shows only the PUERTO FORTUNA sign above and one 2.5 m
  // ring at the harbour POI itself (flat in the metal bucket, no collider).
  const ring = new THREE.TorusGeometry(2.5, 0.09, 6, 28);
  ring.rotateX(Math.PI / 2); ring.translate(HARBOUR.x, ay + 0.08, qz);
  k.put('metal', ring, 0xf2c230, new THREE.Matrix4());
  for (const s of [-1, 1]) k.box('metal', HARBOUR.x + 4 + s * 3.2, ay, qz + 9.05, 0.15, 5.1, 0.15, 0x3a3c40, 0, false);
  for (const x of [-48, -12, 16, 48]) kitLamp(k, c, HARBOUR.x + x, qz + 1.2, Math.PI, ay);
  // rubble breakwater narrowing the cove mouth from the east
  for (let t = 0; t <= 1; t += 0.035) {
    const x = HARBOUR.x + 58 - t * 34 + (R() - 0.5) * 3, z = HARBOUR.z + 2 - t * 30 + (R() - 0.5) * 3;
    k.put('wall', new THREE.DodecahedronGeometry(1, 0), 0x8a8580, new THREE.Matrix4().compose(new THREE.Vector3(x, SEA - 1.2 + R() * 0.8, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(R(), R() * 6, R())), new THREE.Vector3(3 + R() * 2, 2 + R() * 1.5, 3 + R() * 2)));
  }
  for (let t = 0; t < 1; t += 0.25) k.solid(HARBOUR.x + 58 - (t + 0.125) * 34, SEA, HARBOUR.z + 2 - (t + 0.125) * 30, 4, 2.2, 4);
  c.pois.push({ name: 'Puerto Fortuna', x: HARBOUR.x, z: Math.round(qz), kind: 'harbour' });
  c.landmarks.push({ name: 'Puerto Fortuna', position: new THREE.Vector3(HARBOUR.x, ay, qz) });
}

// ---------------------------------------------------------------- Club Marea
function beachClub(c: RuralCtx, k: Kit, sg: SignAtlas, R: Rng) {
  const x = CLUB.x + 4, z = CLUB.z, y = 1.9, dy = y + 0.6, W = 26, D = 20;
  k.box('wall', x, y - 0.4, z, W, 1.0, D, 0x9a7650);                               // timber deck
  for (let i = 0; i < 4; i++) for (const s of [-1, 1]) k.cyl('wall', x - W / 2 + 2 + i * ((W - 4) / 3), dy, z + s * (D / 2 - 1.2), 0.25, 4.2, 0xf2ead8, 8, true);
  k.box('wall', x, dy + 4.2, z, W + 4, 0.45, D + 4, 0xf6f0e2, 0, false);              // roof slab
  k.box('wall', x, dy + 4.65, z, W - 6, 0.9, D - 6, 0xe8dcc4, 0, false);
  // neon: pink along the roof edge, cyan underneath, sign both ways
  for (const [ox, oz, w, d] of [[0, -(D / 2 + 2), W + 4, 0.14], [0, D / 2 + 2, W + 4, 0.14], [-(W / 2 + 2), 0, 0.14, D + 4], [W / 2 + 2, 0, 0.14, D + 4]]) {
    k.add('pink', xf(new THREE.BoxGeometry(w + 0.1, 0.14, d + 0.1), x + ox, dy + 4.45, z + oz));
    k.add('cyan', xf(new THREE.BoxGeometry(w, 0.08, d), x + ox * 0.97, dy + 4.12, z + oz * 0.97));
  }
  sg.quad(1, 12, 6, M(x + W / 2 + 2.3, dy + 7.6, z, Math.PI / 2));
  sg.quad(1, 12, 6, M(x - W / 2 - 2.3, dy + 7.6, z, -Math.PI / 2));
  for (const s of [-1, 1]) k.box('metal', x + s * (W / 2 + 2.2), dy + 4.6, z, 0.2, 0.9, 12, 0x1a1c20, 0, false);
  // enclosed walk-in club (walls, doors, dance floor, DJ, bar, lounge, moving lights): RoomClub.clubInterior
  clubInterior(c, k, x, z, dy, W, D, y);
  // beach: cabanas, loungers, string lights
  for (let i = 0; i < 5; i++) {
    const cx = x + 22 + (i % 2) * 6, cz = z - 26 + i * 12, cy = terrainHeight(cx, cz);
    for (const [a, b] of [[-1.3, -1.3], [1.3, -1.3], [1.3, 1.3], [-1.3, 1.3]]) k.cyl('wall', cx + a, cy, cz + b, 0.06, 2.4, 0xf2ead8, 5);
    k.put('wall', new THREE.ConeGeometry(2.3, 1.4, 4, 1, true).rotateY(Math.PI / 4).translate(0, 3.0, 0), 0xffffff, M(cx, cy, cz));
    for (const s of [-1, 1]) k.box('wall', cx + 3.4, cy, cz + s * 1.2, 1.9, 0.35, 0.7, R() < 0.5 ? 0x2a8ad8 : 0xf27ab0, 0, false);
  }
  for (const s of [-1, 1]) {
    const z0 = z + s * (D / 2 + 2), x0 = x + W / 2 + 2, x1 = x + W / 2 + 26;
    k.cyl('metal', x1, terrainHeight(x1, z0), z0, 0.08, 4.5, 0x3a3c40, 6);
    for (let t = 0.05; t < 1; t += 0.05) {
      const bx = x0 + (x1 - x0) * t, by = dy + 4.3 - Math.sin(Math.PI * t) * 1.3 - t * (dy + 4.3 - terrainHeight(x1, z0) - 4.4);
      k.add('warm', xf(new THREE.BoxGeometry(0.16, 0.16, 0.16), bx, by, z0));
    }
  }
  kitLamp(k, c, x - W / 2 - 6, z - 8, -Math.PI / 2, y);
  c.spills.push({ x: x + 2, y: dy, z, r: 16, c: 0xff3aa8, k: 0.35 }, { x: x + 16, y: 1.5, z, r: 18, c: 0x36d8ff, k: 0.22 });
  c.pois.push({ name: 'Club Marea', x: Math.round(x), z: Math.round(z), kind: 'beachclub' });
  c.pois.push({ name: 'Playa Marea', x: Math.round(x + 30), z: Math.round(z), kind: 'beach' });
  c.landmarks.push({ name: 'Club Marea', position: new THREE.Vector3(x, dy, z) });
}

/** Builds the hotel, harbour and beach club; returns extra palm spots (hotel grounds) for the vegetation pass. */
export function buildIslandPOIs(c: RuralCtx, k: Kit, sg: SignAtlas, R: Rng): TreeSpot[] {
  const palms = buildHotel(c, k, sg, R);
  harbour(c, k, sg, R);
  beachClub(c, k, sg, R);
  return palms;
}
