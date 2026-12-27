/**
 * S512 — Magnet fishing. A reel on the west edge of the carnival deck (233, 676, deck y 2), over the water: lower a
 * magnet on a 12 m rope over the seabed, sweep it (it drifts in a slow
 * figure-eight, A/D + W/S steer), and hold at the rail when a lost item is
 * under the magnet to haul it in for cash. One InstancedMesh for the lost
 * items, one InstancedMesh for their surface ripple beacons, one Line for
 * the rope, one magnet mesh. Interact offers only; no assets.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';

const AX = 233, AZ = 676; // west edge of the carnival deck, over the water
const DECK_Y = 2;
const WATER_X0 = 82, WATER_X1 = 369, WATER_Z0 = 620, WATER_Z1 = 760;
const N = 12, MAX_DIST = 600, REACH = 3.4, RESPAWN_S = 1200;
const KIND_NAME = ['tin can', 'brass key', 'iron plate', 'brass bell'];
const KIND_COL = [0xb8bec4, 0xc9a227, 0x8d8d92, 0xffc93c];

function rng32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return tint(flat(g), hex);
}
function cyl(rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); g.translate(x, y, z); return tint(flat(g), hex);
}

export class MagnetFishing implements System {
  static anchor = { x: AX, z: AZ, r: 220 };
  private game: Game;
  private group = new THREE.Group();
  private itemsMesh!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private magnet!: THREE.Mesh;
  private rope!: THREE.Line;
  private ropePos = new Float32Array(18 * 3);
  private ix = new Float32Array(N); private iz = new Float32Array(N); private iy = new Float32Array(N);
  private ikind = new Uint8Array(N); private ivalue = new Float32Array(N);
  private ipresent = new Uint8Array(N); private irespawn = new Float32Array(N);
  private waterY = -0.6;
  private phase = 0; // 0 idle, 1 lowering, 2 sweeping, 3 hauling (rise)
  private depthT = 0; private haulT = 0; private haulItem = -1;
  private mx = AX; private mz = AZ + 58; private steerX = 0; private steerZ = 0;
  private elapsed = 0; private found = 0; private lastTod = 16.4; private dayKey = 0;
  private bellDay = -1; private blip: { x: number; z: number; color: string } | null = null;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private eul = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(); private tmp = new THREE.Color();

  constructor(game: Game) {
    this.game = game;
    (game as any).magnetFishing = this;
    this.group.name = 'magnet-fishing';
    try { const y = game.city.waterLevel(262, 700); if (y !== null && Number.isFinite(y)) this.waterY = y; } catch { /* sea fallback */ }
    const rng = rng32(512512);
    for (let i = 0; i < N; i++) {
      this.ikind[i] = i === 11 ? 3 : i % 3;
      this.ix[i] = 200 + rng() * 75; this.iz[i] = 705 + rng() * 45;
      this.iy[i] = this.waterY - (3 + rng() * 3);
      this.ivalue[i] = i === 11 ? 500 : 20 + Math.floor(rng() * 101);
      this.ipresent[i] = 1;
    }
    this.buildKit();
    this.buildItems();
    this.buildMagnet();
    game.gfx.scene.add(this.group);
    this.setBellBlip(true);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(cyl(0.09, 0.11, 1.5, 8, 0, 0.75, 0, 0x5a626b));
    parts.push(box(0.55, 0.4, 0.4, 0, 1.55, 0, 0xc23b22));
    parts.push(cyl(0.14, 0.14, 0.34, 10, 0, 1.85, 0, 0x33373c));
    parts.push(cyl(0.05, 0.05, 1.6, 6, 0, 1.1, -0.45, 0x9aa2ab));
    parts.push(box(0.5, 0.28, 0.05, 0, 1.5, -0.48, 0xffd24a));
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.6 }));
    mesh.name = 'magnet-fishing-rail'; mesh.position.set(AX, DECK_Y, AZ); mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildItems() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(flat(new THREE.CylinderGeometry(0.22, 0.22, 0.5, 10)), 0xffffff));
    const handle = new THREE.TorusGeometry(0.18, 0.035, 6, 12, Math.PI); handle.rotateZ(Math.PI / 2); handle.translate(0, 0.28, 0);
    parts.push(tint(flat(handle), 0xffffff));
    const geo = mergeGeometries(parts, false)!;
    this.itemsMesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.75 }), N);
    this.itemsMesh.name = 'magnet-fishing-items'; this.itemsMesh.frustumCulled = false; this.itemsMesh.castShadow = false;
    this.itemsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) this.setItemMatrix(i, true);
    for (let i = 0; i < N; i++) { this.tmp.setHex(KIND_COL[this.ikind[i]]); this.itemsMesh.setColorAt(i, this.tmp); }
    if (this.itemsMesh.instanceColor) this.itemsMesh.instanceColor.needsUpdate = true;
    this.group.add(this.itemsMesh);
    this.rings = inst.batch('ring', N, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1), color: 0xffd24a });
    this.rings.name = 'magnet-fishing-rings'; this.rings.frustumCulled = false; this.rings.renderOrder = 2;
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }

  private setItemMatrix(i: number, init = false) {
    if (this.ipresent[i]) {
      const k = this.ikind[i];
      const sx = k === 2 ? 2.2 : 1, sy = k === 2 ? 0.35 : 1, sz = k === 1 ? 2.4 : 1;
      this.eul.set(0, i * 1.7, k === 2 ? Math.PI / 2.4 : 0); this.quat.setFromEuler(this.eul);
      this.pos.set(this.ix[i], this.iy[i], this.iz[i]); this.scl.set(sx, sy, sz);
      this.mat.compose(this.pos, this.quat, this.scl);
      if (!init && this.tmp) { this.tmp.setHex(KIND_COL[k]); this.itemsMesh.setColorAt(i, this.tmp); }
    } else {
      this.mat.makeScale(0.001, 0.001, 0.001); this.pos.set(0, -50, 0); this.mat.setPosition(this.pos);
    }
    this.itemsMesh.setMatrixAt(i, this.mat);
    this.itemsMesh.instanceMatrix.needsUpdate = true;
  }

  private buildMagnet() {
    const parts: THREE.BufferGeometry[] = [];
    const shoe = new THREE.TorusGeometry(0.34, 0.13, 8, 14, Math.PI); shoe.rotateZ(0); shoe.translate(0, 0.2, 0);
    parts.push(tint(flat(shoe), 0xc23b22));
    parts.push(box(0.16, 0.5, 0.16, -0.34, 0.35, 0, 0xd8dde2));
    parts.push(box(0.16, 0.5, 0.16, 0.34, 0.35, 0, 0xd8dde2));
    parts.push(cyl(0.09, 0.11, 0.35, 8, 0, 0.75, 0, 0x33373c));
    const geo = mergeGeometries(parts, false);
    if (!geo) { this.magnet = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3)); } else {
      this.magnet = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.6 }));
    }
    this.magnet.name = 'magnet-fishing-magnet'; this.magnet.visible = false; this.magnet.castShadow = false;
    this.group.add(this.magnet);
    const ropeGeo = new THREE.BufferGeometry();
    ropeGeo.setAttribute('position', new THREE.BufferAttribute(this.ropePos, 3).setUsage(THREE.DynamicDrawUsage));
    this.rope = new THREE.Line(ropeGeo, new THREE.LineBasicMaterial({ color: 0x2a2d31 }));
    this.rope.name = 'magnet-fishing-rope'; this.rope.visible = false; this.rope.frustumCulled = false;
    this.group.add(this.rope);
  }

  private setBellBlip(on: boolean) {
    if (on && !this.blip && this.ipresent[11]) {
      this.blip = { x: this.ix[11], z: this.iz[11], color: '#ffd24a' };
      this.game.blips.push(this.blip);
    } else if (!on && this.blip) {
      const ix = this.game.blips.indexOf(this.blip); if (ix >= 0) this.game.blips.splice(ix, 1);
      this.blip = null;
    }
  }

  private nearItem(): number {
    let best = -1, bd = REACH * REACH;
    for (let i = 0; i < N; i++) {
      if (!this.ipresent[i]) continue;
      const dx = this.mx - this.ix[i], dz = this.mz - this.iz[i], d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  private lower() {
    if (this.phase !== 0) return;
    this.phase = 1; this.depthT = 0;
    this.game.hud.toast('MAGNET DOWN', 'Sweep the seabed - hold at the rail when a ripple is under the magnet');
  }

  private reelIn() {
    if (this.phase === 0) return;
    this.phase = 3; this.haulT = 0; this.haulItem = -1;
  }

  private haul(i: number) {
    if (i < 0 || !this.ipresent[i]) return;
    this.ipresent[i] = 0; this.irespawn[i] = this.elapsed + RESPAWN_S;
    this.setItemMatrix(i);
    this.found++;
    const pay = this.ivalue[i];
    this.game.bus.emit('cash', { amount: pay, reason: 'magnet-fishing' });
    if (this.ikind[i] === 3) {
      this.bellDay = this.dayKey; this.setBellBlip(false);
      this.game.hud.toast('BRASS BELL!', `500 dollars - the bell only surfaces once a day`);
    } else {
      this.game.hud.toast('HAULED UP', `${KIND_NAME[this.ikind[i]]} - ${pay} dollars`);
    }
    this.phase = 3; this.haulT = 0; this.haulItem = -1;
  }

  private updateRope() {
    const topY = DECK_Y + 1.9, topX = AX, topZ = AZ;
    for (let s = 0; s < 9; s++) {
      const f = s / 8;
      const x = topX + (this.mx - topX) * f;
      const z = topZ + (this.mz - topZ) * f;
      const y = topY + (this.magnet.position.y - topY) * f - Math.sin(f * Math.PI) * 0.35 * (1 - f);
      this.ropePos[s * 3] = x; this.ropePos[s * 3 + 1] = y; this.ropePos[s * 3 + 2] = z;
    }
    (this.rope.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  update(dt: number) {
    this.elapsed += dt;
    const p = this.game.player.position;
    const dx = p.x - AX, dz = p.z - (AZ + 30);
    if (dx * dx + dz * dz > MAX_DIST * MAX_DIST) { this.group.visible = false; return; }
    this.group.visible = true;
    const tod = this.game.gfx.timeOfDay;
    if (tod < this.lastTod) { this.dayKey++; if (!this.ipresent[11] && this.bellDay !== this.dayKey) { this.ipresent[11] = 1; this.ix[11] = 205 + ((this.dayKey * 47) % 65); this.iz[11] = 705 + ((this.dayKey * 31) % 45); this.iy[11] = this.waterY - 4.5; this.setItemMatrix(11); this.setBellBlip(true); } }
    this.lastTod = tod;
    for (let i = 0; i < N; i++) if (!this.ipresent[i] && i !== 11 && this.irespawn[i] > 0 && this.elapsed >= this.irespawn[i]) {
      this.ipresent[i] = 1; this.irespawn[i] = 0; this.ix[i] = 200 + ((this.elapsed * 7 + i * 53) % 75); this.iz[i] = 705 + ((i * 23) % 45); this.iy[i] = this.waterY - (3 + ((i * 13) % 30) / 10); this.setItemMatrix(i);
    }
    const input = this.game.input;
    if (this.phase === 1) {
      this.depthT = Math.min(1, this.depthT + dt / 3.5);
      this.mz = AZ + 58 + Math.sin(this.elapsed * 0.23) * 10; this.mx = AX + Math.sin(this.elapsed * 0.31) * 18;
      if (this.depthT >= 1) this.phase = 2;
    } else if (this.phase === 2) {
      if (input.down('KeyA')) this.steerX -= dt * 9; if (input.down('KeyD')) this.steerX += dt * 9;
      if (input.down('KeyW')) this.steerZ -= dt * 9; if (input.down('KeyS')) this.steerZ += dt * 9;
      this.steerX = Math.max(-26, Math.min(26, this.steerX)); this.steerZ = Math.max(-14, Math.min(14, this.steerZ));
      this.mx = AX + Math.sin(this.elapsed * 0.31) * 30 + this.steerX;
      this.mz = AZ + 58 + Math.sin(this.elapsed * 0.23 + 1.3) * 16 + this.steerZ;
      this.mx = Math.max(WATER_X0, Math.min(WATER_X1, this.mx)); this.mz = Math.max(WATER_Z0 + 10, Math.min(WATER_Z1, this.mz));
    } else if (this.phase === 3) {
      this.haulT += dt;
      if (this.haulT >= 1.1) { this.phase = 0; this.magnet.visible = false; this.rope.visible = false; }
    }
    if (this.phase > 0) {
      const bottomY = this.waterY - 2.6 + (this.phase === 2 ? Math.sin(this.elapsed * 2.1) * 0.15 : 0);
      const topY = DECK_Y + 1.9; const y = this.phase === 1 ? topY + (bottomY - topY) * this.depthT : this.phase === 2 ? bottomY : topY - (1 - Math.min(1, this.haulT / 1.1)) * (topY - bottomY);
      this.magnet.position.set(this.mx, y, this.mz);
      this.magnet.rotation.y = Math.sin(this.elapsed * 0.8) * 0.4;
      this.magnet.visible = true; this.rope.visible = true;
      this.updateRope();
    }
    for (let i = 0; i < N; i++) {
      if (this.ipresent[i]) {
        const s = 1 + 0.22 * Math.sin(this.elapsed * 3 + i * 1.3);
        this.eul.set(0, 0, 0); this.quat.setFromEuler(this.eul);
        this.pos.set(this.ix[i], this.waterY + 0.06, this.iz[i]); this.scl.set(s, 1, s);
        this.mat.compose(this.pos, this.quat, this.scl);
        this.rings.setMatrixAt(i, this.mat);
      } else {
        this.mat.makeScale(0.001, 0.001, 0.001); this.rings.setMatrixAt(i, this.mat);
      }
    }
    this.rings.instanceMatrix.needsUpdate = true;
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function') return;
    if (this.phase === 0) {
      inter.offer({ id: 'magnet-lower', x: AX, y: DECK_Y + 1.5, z: AZ, r: 3.2, priority: 4, label: 'Lower the magnet', act: () => this.lower() });
    } else if (this.phase === 2) {
      const near = this.nearItem();
      if (near >= 0) {
        inter.offer({ id: 'magnet-haul', x: AX, y: DECK_Y + 1.5, z: AZ, r: 3.2, priority: 6, hold: 2, label: `Haul the ${KIND_NAME[this.ikind[near]]} (${this.ivalue[near]} dollars)`, act: () => this.haul(near) });
      } else {
        inter.offer({ id: 'magnet-reel', x: AX, y: DECK_Y + 1.5, z: AZ, r: 3.2, priority: 3, label: 'Reel in the magnet', act: () => this.reelIn() });
      }
    }
  }

  debug() {
    let present = 0; for (let i = 0; i < N; i++) if (this.ipresent[i]) present++;
    return { active: this.phase > 0, visible: this.group.visible, lowering: this.phase > 0, found: this.found, items: present, bell: !!this.ipresent[11] };
  }
}
