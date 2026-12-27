/**
 * S687 - Farmers Market Cook: stall, taste, sell out.
 * An outdoor cooking stall at (-369, -70), on the pavement north of the z=-82 street (fallback for the Saturday Rows
 * hall at -123, 369, consulted with ?. for flavour only). An interact.offer
 * opens a 3-minute shift: 5 blipped crates in order, hold to work 1 s to
 * cook a tasting, each accepted tasting pays PAY.petty and all 5 pay
 * PAY.gig. A picky customer ped rejects a tasting 30% of the time (guaranteed
 * on the 2nd tasting so the shift always shows one): hold to work 1 s to
 * re-season inside 15 s, or the crate is lost. One blip, one ped, idle
 * when no shift is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const SX = -369, SZ = -70; // 12 m north of the z=-82 street, on the pavement (stall edge 9.7 m clear)
const SHIFT_SECONDS = 180;
const RESEASON_SECONDS = 15;
const NEAR = 300;
const COUNT = 5;
const PRODUCE = ['tomato', 'corn', 'herb', 'pepper', 'melon'];
const PRODUCE_COL: number[] = [0xe8483a, 0xf2d23a, 0x4aa84e, 0xff7a3a, 0x9ad23a];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class FarmersMarketCook implements System {
  static anchor = { x: SX, z: SZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private plate!: InstHandle;
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private rejected = false;
  private rejectLeft = 0;
  private order: number[] = [0, 1, 2, 3, 4];
  private done = 0;
  private served = 0;
  private lost = 0;
  private timeLeft = 0;
  private shifts = 0;
  private ped: CharacterModel | null = null;
  private signMat = mats.unique({ color: 0x5e4426, emissive: 0xffd23f, emissiveIntensity: 0.35, roughness: 0.6 });
  private crates: { x: number; z: number }[] = [];

  constructor(private game: Game) {
    (game as any).farmersMarketCook = this;
    this.group.name = 'farmers-market-cook';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < COUNT; i++) this.crates.push({ x: SX - 8 + i * 4, z: SZ + 6 });
    this.buildStall();
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
    this.plate = inst.add('sphere', { x: SX, y: 1.15, z: SZ, scale: 0.22, color: 0xfff2c0, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'farmers-cook', name: 'MARKET COOK', glyph: 'C', bg: '#c0392b',
        rows: () => [
          { t: 'Farmers Market Cook', s: this.active ? `Crate ${this.done + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '3 minutes, 5 crates, re-season the picky one', c: '#ffd23f' },
          { t: 'Start a shift', s: this.active ? 'Shift live' : `All 5 pay ${PAY.gig} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
    this.spawnPed();
  }

  private marketInfo(): unknown {
    try { return (this.game as any).farmersmarket?.debug?.() ?? (this.game as any).farmersMarket?.debug?.() ?? null; } catch { return null; }
  }

  private buildStall() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(14, 1.05, 1.3), 0x8a6238, SX, 0.53, SZ - 1.2);
    part(parts, new THREE.BoxGeometry(14.4, 0.08, 1.5), 0xf2e6c8, SX, 1.09, SZ - 1.2);
    part(parts, new THREE.BoxGeometry(14.6, 0.08, 3.2), 0xc0392b, SX, 3.1, SZ - 0.9);
    for (const dx of [-7.1, 7.1]) part(parts, new THREE.BoxGeometry(0.14, 3.1, 0.14), 0x5e4426, SX + dx, 1.55, SZ - 2.2);
    for (const dx of [-3.5, 3.5]) part(parts, new THREE.BoxGeometry(0.1, 3.1, 0.1), 0x5e4426, SX + dx, 1.55, SZ + 0.4);
    part(parts, new THREE.BoxGeometry(4.6, 0.9, 0.12), 0x3a2a14, SX, 2.25, SZ - 2.3);
    part(parts, new THREE.BoxGeometry(1.6, 0.5, 1.0), 0x222222, SX - 5, 1.35, SZ - 1.2); // grill
    part(parts, new THREE.BoxGeometry(0.7, 0.35, 0.7), 0xb87333, SX + 5.5, 1.28, SZ - 1.2); // honey pot
    // 5 crates in front of the counter, produce lumps on top
    for (let i = 0; i < COUNT; i++) {
      const c = this.crates[i];
      part(parts, new THREE.BoxGeometry(2.2, 0.7, 1.1), 0x8a6238, c.x, 0.35, c.z);
      part(parts, new THREE.BoxGeometry(2.3, 0.08, 1.2), 0x5e4426, c.x, 0.74, c.z);
      for (let j = 0; j < 5; j++) {
        part(parts, new THREE.SphereGeometry(0.13, 8, 6), PRODUCE_COL[i], c.x - 0.8 + j * 0.4, 0.86, c.z + (j % 2 ? 0.22 : -0.22));
      }
      part(parts, new THREE.BoxGeometry(1.6, 0.45, 0.08), 0xf2e6c8, c.x, 1.25, c.z - 0.55);
    }
    // two barrel stools for the customer side
    for (const dx of [-6, 6]) {
      part(parts, new THREE.CylinderGeometry(0.42, 0.42, 0.9, 12), 0x9a6a3a, SX + dx, 0.45, SZ + 2.6);
      part(parts, new THREE.CylinderGeometry(0.14, 0.14, 0.1, 8), 0x5e4426, SX + dx, 0.95, SZ + 2.6);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.name = 'farmers-cook-stall'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 0.85), this.signMat);
    sign.position.set(SX, 2.25, SZ - 2.22); sign.name = 'farmers-cook-sign';
    this.group.add(sign);
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('casual', true, () => 0.31));
      m.object.position.set(SX, 0, SZ + 8.6);
      m.object.rotation.y = Math.PI;
      m.object.visible = false;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private currentCrate() { return this.crates[this.order[this.done]] ?? this.crates[0]; }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - SX, p.z - SZ) > 7) { this.game.hud.toast('MARKET COOK', 'Go to the cooking stall first'); return; }
    this.active = true; this.rejected = false; this.done = 0; this.served = 0; this.lost = 0;
    this.timeLeft = SHIFT_SECONDS;
    this.order = [0, 1, 2, 3, 4];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.showCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'farmers-market-cook', text: 'Cook 5 tastings - re-season the picky customer' });
    this.game.hud.toast('COOK SHIFT!', `5 crates in 3 minutes - all 5 pay ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5, position: new THREE.Vector3(SX, 1, SZ) }); } catch { /* optional */ }
  }

  private showCurrent() {
    const c = this.currentCrate();
    this.blip.x = c.x; this.blip.z = c.z; this.blip.color = this.rejected ? '#ff5a3a' : '#ffd23f'; this.blip.size = 9;
    this.ring.set(c.x, 0.06, c.z, 2); this.ring.setColor(this.rejected ? 0xff5a3a : 0xffd23f); this.ring.setVisible(true);
    this.plate.set(c.x, 1.15, c.z + 0.4, 0.22); this.plate.setVisible(true);
    if (this.ped) {
      this.ped.object.position.set(c.x, 0, c.z + 1.7);
      this.ped.object.rotation.y = Math.PI;
      this.ped.object.visible = true;
    }
  }

  private advance() {
    this.done++;
    this.rejected = false;
    if (this.done >= COUNT) { this.finishAll(); return; }
    this.showCurrent();
  }

  private cook() {
    if (!this.active || this.rejected) return;
    const idx = this.order[this.done];
    // Picky customer: 30% rejection, guaranteed on the 2nd tasting.
    if (this.done === 1 || Math.random() < 0.3) {
      this.rejected = true; this.rejectLeft = RESEASON_SECONDS;
      this.showCurrent();
      this.game.hud.toast('PICKY CUSTOMER!', `${PRODUCE[idx]} tasting rejected - hold to re-season in ${RESEASON_SECONDS}s or lose the crate`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
      return;
    }
    this.serve(`${PRODUCE[idx]} tasting served`);
  }

  private reseason() {
    if (!this.active || !this.rejected) return;
    this.serve('Re-seasoned - customer happy');
  }

  private serve(why: string) {
    const idx = this.order[this.done];
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'farmers market tasting' });
    this.game.hud.toast(`${this.done + 1}/${COUNT} TASTING`, `${why} - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
    this.served++;
    this.advance();
  }

  private loseCrate() {
    const idx = this.order[this.done];
    this.lost++;
    this.game.hud.toast('CRATE LOST', `The ${PRODUCE[idx]} tasting walked away - no pay`);
    this.advance();
  }

  private finishAll() {
    if (this.served >= COUNT) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'farmers market cook shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'farmers-market-cook', text: `5 tastings sold out - +${PAY.gig} dollars` });
      this.game.hud.toast('SOLD OUT!', `5 tastings - +${PAY.gig} dollars gig payout`);
      this.endShift(true);
    } else {
      this.endShift(false, `Shift over - ${this.served}/${COUNT} served, ${this.lost} lost`);
    }
  }

  private endShift(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false; this.rejected = false;
    this.ring.setVisible(false); this.plate.setVisible(false);
    if (this.ped) this.ped.object.visible = false;
    this.setHud('');
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'farmers-market-cook', text: why });
      this.game.hud.toast('SHIFT OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - SX, cam.z - SZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    const p = this.game.player.position;
    if (!this.active) {
      this.ring.set(SX, 0.06, SZ, 2.6 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = SX; this.blip.z = SZ; this.blip.color = '#ffd23f'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'farmers-cook-start', x: SX, y: 1, z: SZ, r: 7, priority: 4,
          label: `Start cook shift - 5 tastings, all 5 pay ${PAY.gig} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, `Out of time on tasting ${this.done + 1} of ${COUNT}`); return; }
    if (this.rejected) {
      this.rejectLeft -= dt;
      if (this.rejectLeft <= 0) { this.loseCrate(); return; }
    }
    this.game.frameBlips.push(this.blip);
    this.ring.set(this.blip.x, 0.06, this.blip.z, 2 + Math.sin(this.game.time * 5) * 0.25);
    this.plate.set(this.blip.x, 1.15 + Math.sin(this.game.time * 4) * 0.05, this.blip.z + 0.4, 0.22 + Math.sin(this.game.time * 4) * 0.02);
    const near = (p.x - this.blip.x) ** 2 + (p.z - this.blip.z) ** 2 < 12.25;
    if (near && !this.game.player.vehicle) {
      if (this.rejected) {
        (this.game as any).interact?.offer({
          id: 'farmers-cook-reseason', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 6, hold: 1,
          label: `Re-season the tasting - hold to work - ${Math.ceil(this.rejectLeft)}s left`,
          act: () => this.reseason(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'farmers-cook-cook', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 5, hold: 1,
          label: `Cook ${PRODUCE[this.order[this.done] ?? 0]} tasting ${this.done + 1}/${COUNT} - hold to work, +${PAY.petty} dollars`,
          act: () => this.cook(),
        });
      }
    }
    if (this.ped && Math.hypot(cam.x - SX, cam.z - SZ) < 120) { try { this.ped.update(dt); } catch { /* not ready */ } }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.rejected
      ? `PICKY CUSTOMER - RE-SEASON - ${Math.ceil(this.rejectLeft)}s - ${this.served}/${COUNT} served`
      : `${PRODUCE[this.order[this.done] ?? 0].toUpperCase()} ${this.done + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z))}m to the crate`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, done: this.done, served: this.served,
      lost: this.lost, rejected: this.rejected, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      shifts: this.shifts, ped: !!this.ped, market: !!this.marketInfo(), x: SX, z: SZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.plate.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).farmersMarketCook;
  }
}
