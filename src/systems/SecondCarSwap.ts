/**
 * S1170 - Second Car Swap: mid-chase, change cars, keep the heat.
 * Night hours 18:00-04:00, from the home swap bay at (-287, 41) in a car.
 * A 4-minute run pre-loads 200 heat. Reach 3 blipped swap bays in order,
 * hold 1 s beside the fresh parked car to swap into it: heat transfers at
 * 70% per swap (30% bleeds off), each swap pays PAY.petty, a fast leg pays
 * a bonus, and finishing all three pays PAY.big. One patrol car shadows
 * you; spotted working a bay for 6 s costs +50 heat and 10 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const HOME = { x: -287, z: 41 };
const RUN_S = 240;
const HOLD_S = 1;
const SWAP_R = 8;
const OFFER_R = 9;
const KINDS = ['sedan', 'sports', 'muscle', 'suv', 'sedan-sports', 'hatchback-sports', 'van', 'taxi'];
const PAINTS = [0x1f6fd8, 0xd83a2e, 0x2ea86a, 0xe6c832, 0x8e44ad, 0xe67e22, 0xdfe6ea, 0x2a9d8f];
const NEAR = 320;

interface Bay { x: number; z: number; yaw: number; }
const BAYS: Bay[] = [
  { x: -215, z: 55, yaw: Math.PI / 2 },
  { x: -295, z: -45, yaw: Math.PI },
  { x: HOME.x, z: HOME.z, yaw: 0 },
];

interface WantedLike { level: number; heat: number; addHeat(h: number): void }

const _fwd = new THREE.Vector3();

export class SecondCarSwap implements System {
  static anchor = { x: HOME.x, z: HOME.z, r: 110 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private beams: InstHandle[] = [];
  private signMat: THREE.MeshBasicMaterial;
  private signTex: THREE.CanvasTexture;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HOME.x, z: HOME.z, color: '#ff9f1c', size: 9 };
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private legT = 0;
  private spotT = 0;
  private spotCd = 0;
  private acc = 0;
  private parked: (Vehicle | null)[] = [null, null, null];
  private patrol: Vehicle | null = null;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).secondCarSwap = this;
    this.group.name = 'second-car-swap';
    this.game.gfx.scene.add(this.group);
    this.signTex = new THREE.CanvasTexture(this.makeSign());
    this.signTex.colorSpace = THREE.SRGBColorSpace;
    this.signMat = mats.uniqueBasic({ map: this.signTex });
    this.build();
    for (const b of BAYS) {
      this.rings.push(inst.add('ring', { x: b.x, y: 0.06, z: b.z, scale: 3.4, color: 0xff9f1c, owner: this.group, visible: false }));
      this.beams.push(inst.add('beam', { x: b.x, y: 0, z: b.z, sx: 1.6, sy: 24, sz: 1.6, color: 0xff9f1c, owner: this.group, visible: false }));
    }
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      d.style.display = 'none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.abort(); });
  }

  private makeSign(): HTMLCanvasElement {
    const cv = document.createElement('canvas');
    cv.width = 512; cv.height = 128;
    const g = cv.getContext('2d');
    if (g) {
      g.fillStyle = '#120a04'; g.fillRect(0, 0, 512, 128);
      g.strokeStyle = '#ff9f1c'; g.lineWidth = 5; g.strokeRect(4, 4, 504, 120);
      g.fillStyle = '#ffb84d'; g.font = '900 44px Rajdhani, Arial, sans-serif'; g.textAlign = 'center';
      g.fillText('CAR SWAP', 256, 54);
      g.fillStyle = '#ffe0c8'; g.font = 'bold 28px Rajdhani, Arial, sans-serif';
      g.fillText('FRESH CARS - NIGHT ONLY', 256, 100);
    }
    return cv;
  }

  private build(): void {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const geo = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const c = new THREE.Color(color);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      geo.translate(x, y, z);
      parts.push(geo);
    };
    for (const b of BAYS) {
      const px = b.x + Math.sin(b.yaw + Math.PI / 2) * 4.2;
      const pz = b.z + Math.cos(b.yaw + Math.PI / 2) * 4.2;
      add(0.35, 3.4, 0.35, b.x - 4.5, 1.7, b.z - 4.5, 0x8a929a); // canopy posts
      add(0.35, 3.4, 0.35, b.x + 4.5, 1.7, b.z - 4.5, 0x8a929a);
      add(0.35, 3.4, 0.35, b.x - 4.5, 1.7, b.z + 4.5, 0x8a929a);
      add(0.35, 3.4, 0.35, b.x + 4.5, 1.7, b.z + 4.5, 0x8a929a);
      add(10.4, 0.25, 10.4, b.x, 3.5, b.z, 0xff9f1c);          // canopy slab
      add(1.1, 0.15, 3.8, b.x, 0.08, b.z + 2.6, 0xd8b13a);      // lift strip
      add(1.2, 0.95, 3.2, px, 0.48, pz, 0x5a4a38);              // workbench
      add(1.0, 0.08, 2.8, px, 1.0, pz, 0x8a7a5a);               // bench top
      add(0.6, 0.6, 0.6, px - 1, 0.3, pz + 1, 0xd83a2e);        // crates
      add(0.5, 0.5, 0.5, px + 0.9, 0.25, pz - 1, 0x2ea86a);
      add(0.5, 0.7, 0.5, b.x - 6, 0.35, b.z - 2, 0xe67e22);     // spare tyres stack
      add(0.5, 0.7, 0.5, b.x - 6, 1.05, b.z - 2, 0x111418);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'second-car-swap-kits';
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(7, 1.75), this.signMat);
    sign.position.set(HOME.x, 4.9, HOME.z + 5.2);
    sign.castShadow = false; sign.name = 'second-car-swap-sign';
    this.group.add(sign);
  }

  private wanted(): WantedLike | undefined { return (this.game as any).wanted as WantedLike | undefined; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 4; }
  private clock(): string { const h = this.game.gfx.timeOfDay; const hh = Math.floor(h); return `${String(hh).padStart(2, '0')}:${String(Math.floor((h - hh) * 60)).padStart(2, '0')}`; }

  private sound(name: string, vol: number): void {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: vol, position: this.game.player.position });
  }

  private safeSpawn(kind: string, x: number, z: number, yaw: number, color?: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, color);
      v.input.handbrake = true;
      return v;
    } catch { return null; }
  }

  private spawnParked(): void {
    this.clearParked();
    for (let i = 0; i < BAYS.length; i++) {
      const b = BAYS[i];
      const pool = KINDS.filter((k) => k in VEHICLE_SPECS);
      const kind = pool.length ? pool[Math.floor(Math.random() * pool.length)] : 'sedan';
      this.parked[i] = this.safeSpawn(kind, b.x + 4.5, b.z + 1.5, b.yaw, PAINTS[Math.floor(Math.random() * PAINTS.length)]);
    }
  }

  private clearParked(): void {
    for (let i = 0; i < this.parked.length; i++) {
      const v = this.parked[i];
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
      this.parked[i] = null;
    }
  }

  private spawnPatrol(): void {
    this.clearPatrol();
    const car = this.game.player.vehicle;
    if (!car) return;
    const f = car.forward(_fwd);
    const px = car.position.x - f.x * 26, pz = car.position.z - f.z * 26;
    const v = this.safeSpawn('police' in VEHICLE_SPECS ? 'police' : 'sedan', px, pz, car.yaw, 0x1a2a4a);
    if (v) { v.driver = 'ai'; (v as any).siren = true; v.input.handbrake = false; this.patrol = v; }
  }

  private clearPatrol(): void {
    if (this.patrol && !this.patrol.destroyed && this.game.player.vehicle !== this.patrol) {
      try { this.game.removeVehicle(this.patrol); } catch { /* already gone */ }
    }
    this.patrol = null;
  }

  private startRun(): void {
    const v = this.game.player.vehicle;
    const w = this.wanted();
    if (this.active || !v || v.destroyed || this.game.dead || !w || !this.open()) return;
    if (Math.abs(v.speed) > 3) { this.game.hud.toast('CAR SWAP', 'Stop in the bay first'); return; }
    if ((v.position.x - HOME.x) ** 2 + (v.position.z - HOME.z) ** 2 > OFFER_R * OFFER_R) return;
    this.active = true; this.idx = 0; this.timeLeft = RUN_S; this.legT = 0;
    this.spotT = 0; this.spotCd = 0;
    w.addHeat(200);
    this.spawnParked();
    this.spawnPatrol();
    this.game.bus.emit('mission', { kind: 'start', id: 'second-car-swap', text: 'Second car swap - 3 bays, 4 minutes, bleed the heat' });
    this.game.hud.toast('CAR SWAP RUN', '200 heat loaded - drive to the blipped bay');
    this.sound('bong_001.ogg', 0.55);
  }

  private atBay(v: Vehicle): boolean {
    const b = BAYS[this.idx];
    const fresh = this.parked[this.idx];
    if (fresh && !fresh.destroyed && (v.position.x - fresh.position.x) ** 2 + (v.position.z - fresh.position.z) ** 2 < SWAP_R * SWAP_R) return true;
    return (v.position.x - b.x) ** 2 + (v.position.z - b.z) ** 2 < SWAP_R * SWAP_R;
  }

  private doSwap(): void {
    const old = this.game.player.vehicle;
    const fresh = this.parked[this.idx];
    if (!this.active || !old || old.destroyed || this.game.dead) return;
    if (Math.abs(old.speed) > 3) { this.game.hud.toast('CAR SWAP', 'Stop beside the fresh car first'); return; }
    if (!this.atBay(old)) return;
    const bay = BAYS[this.idx];
    let target = fresh;
    if (!target || target.destroyed) {
      target = this.safeSpawn('sedan' in VEHICLE_SPECS ? 'sedan' : 'suv', bay.x + 4.5, bay.z + 1.5, bay.yaw, 0xdfe6ea);
    }
    if (target && !target.destroyed && target !== old) {
      this.game.player.exit();
      this.game.player.enter(target);
      target.input.handbrake = true;
      this.game.traffic?.release?.(target);
      if (!old.destroyed && this.game.player.vehicle !== old) {
        try { this.game.removeVehicle(old); } catch { /* already gone */ }
      }
    }
    this.parked[this.idx] = null;
    const w = this.wanted();
    if (w) {
      const cur = typeof w.heat === 'number' ? w.heat : w.level * 100;
      w.addHeat(Math.round(cur * 0.7) - cur);
    }
    const fast = this.legT < 30;
    let pay = PAY.petty;
    if (fast) pay += PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'second car swap' });
    this.game.hud.toast(`SWAP ${this.idx + 1}/3`, `+${pay} dollars${fast ? ' (fast bonus)' : ''} - heat bled to 70%`);
    this.sound('bong_001.ogg', 0.6);
    this.idx++; this.legT = 0; this.spotT = 0;
    if (this.idx >= BAYS.length) this.finish();
  }

  private finish(): void {
    this.active = false; this.idx = 0;
    this.clearPatrol(); this.clearParked();
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'second car swap complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'second-car-swap' });
    this.game.hud.toast('ALL SWAPPED', `Heat bled - banked +${PAY.big} dollars`);
    this.sound('bong_001.ogg', 0.7);
  }

  private fail(why: string): void {
    if (!this.active) return;
    this.active = false; this.idx = 0;
    this.clearPatrol(); this.clearParked();
    this.game.bus.emit('mission', { kind: 'fail', id: 'second-car-swap' });
    this.game.hud.toast('SWAP RUN LOST', why);
    this.sound('negative_001.ogg', 0.6);
  }

  private abort(): void {
    if (!this.active) return;
    this.active = false; this.idx = 0;
    this.clearPatrol(); this.clearParked();
    this.setHud('');
  }

  private steerPatrol(): void {
    const v = this.patrol;
    if (!v || v.destroyed) { this.patrol = null; return; }
    const pv = this.game.player.vehicle;
    if (!pv) return;
    const tx = pv.position.x - v.position.x, tz = pv.position.z - v.position.z;
    const dist = Math.hypot(tx, tz);
    const f = v.forward(_fwd);
    const ang = Math.atan2(f.x * tz - f.z * tx, f.x * tx + f.z * tz);
    const vmax = dist > 60 ? 30 : dist > 22 ? 24 : 15;
    let throttle = Math.abs(ang) > 2.2 && dist < 30 ? -0.7 : 1;
    v.input.steer = THREE.MathUtils.clamp(ang * 2.2, -1, 1);
    if (v.speed > vmax && throttle > 0) throttle = -0.3;
    if (dist < 8) throttle = v.speed > 3 ? -0.5 : 0;
    v.input.throttle = throttle;
    v.input.handbrake = false;
  }

  private spotCheck(): void {
    if (!this.patrol || this.patrol.destroyed || this.spotCd > 0) return;
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed || Math.abs(pv.speed) > 3 || !this.atBay(pv)) { this.spotT = Math.max(0, this.spotT - 1); return; }
    const d = (pv.position.x - this.patrol.position.x) ** 2 + (pv.position.z - this.patrol.position.z) ** 2;
    if (d > 25 * 25) { this.spotT = Math.max(0, this.spotT - 1); return; }
    this.spotT++;
    if (this.spotT >= 6) {
      this.spotT = 0; this.spotCd = 20;
      this.timeLeft -= 10;
      this.wanted()?.addHeat(50);
      this.game.hud.toast('PATROL SPOTTED YOU', '+50 heat and -10 seconds');
      this.sound('negative_001.ogg', 0.6);
    }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - HOME.x) ** 2 + (cam.z - HOME.z) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    for (let i = 0; i < this.rings.length; i++) if (i !== this.idx || !this.active) this.rings[i].setVisible(false);
    for (let i = 0; i < this.beams.length; i++) if (i !== this.idx || !this.active) this.beams[i].setVisible(false);
    if (!nearCam && !this.active) { this.setHud(''); return; }

    const v = this.game.player.vehicle;
    const interact = (this.game as any).interact;
    const canOffer = interact && typeof interact.offer === 'function';

    if (this.active) {
      this.timeLeft -= dt; this.legT += dt;
      if (this.spotCd > 0) this.spotCd -= dt;
      this.acc += dt;
      if (this.acc >= 1) { this.acc = 0; this.spotCheck(); }
      if (this.game.dead) { this.abort(); return; }
      if (this.timeLeft <= 0) { this.fail('Out of time mid-chase'); return; }
      const b = BAYS[this.idx];
      this.blip.x = b.x; this.blip.z = b.z;
      if (nearCam) this.game.frameBlips.push(this.blip);
      this.rings[this.idx].set(b.x, 0.06, b.z, 3.4 + Math.sin(this.game.time * 6) * 0.3);
      this.rings[this.idx].setColor(this.timeLeft < 30 ? 0xff3344 : 0xff9f1c);
      this.rings[this.idx].setVisible(true);
      this.beams[this.idx].setVisible(true);
      this.steerPatrol();
      if (!this.patrol && !this.game.dead) this.spawnPatrol();
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`CAR SWAP ${this.idx + 1}/3 - ${secs}s left${this.spotT ? ` - PATROL SPOTTING ${this.spotT}/6` : ''}`);
      if (v && !v.destroyed && !this.game.dead && this.atBay(v) && Math.abs(v.speed) <= 3 && canOffer) {
        interact.offer({
          id: 'second-car-swap-work', x: b.x, y: 1, z: b.z, r: SWAP_R + 2, priority: 7,
          hold: HOLD_S, vehicleOk: true, label: `Swap cars ${this.idx + 1}/3 - +${PAY.petty} dollars, heat to 70%`, act: () => this.doSwap(),
        });
      }
      return;
    }

    // idle: only in a car, only in hours; on foot / closed = no work
    if (!v || v.destroyed || this.game.dead) { this.setHud(''); return; }
    const inHome = (v.position.x - HOME.x) ** 2 + (v.position.z - HOME.z) ** 2 < OFFER_R * OFFER_R;
    if (!this.open()) {
      if (inHome && Math.abs(v.speed) <= 3) this.setHud(`CAR SWAP CLOSED - opens 18:00-04:00 (now ${this.clock()})`);
      else this.setHud('');
      return;
    }
    if (nearCam) this.game.frameBlips.push(this.blip);
    if (inHome && Math.abs(v.speed) <= 3 && canOffer) {
      this.rings[2].setVisible(true);
      interact.offer({
        id: 'second-car-swap-start', x: HOME.x, y: 1.3, z: HOME.z, r: OFFER_R, priority: 6,
        hold: HOLD_S, vehicleOk: true,
        label: `Second car swap - 3 bays, 4 min, finish +${PAY.big} dollars`, act: () => this.startRun(),
      });
      this.setHud('CAR SWAP READY - hold to start, +200 heat loaded');
    } else {
      this.rings[2].setVisible(false);
      this.setHud('');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      idx: this.idx,
      timeLeft: this.active ? Math.max(0, Math.ceil(this.timeLeft)) : 0,
      open: this.open(),
      parked: this.parked.filter(Boolean).length,
      patrol: !!this.patrol && !this.patrol.destroyed,
      wanted: this.wanted()?.level ?? 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.abort();
    for (const r of this.rings) r.remove();
    for (const b of this.beams) b.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.signTex.dispose();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).secondCarSwap;
  }
}
