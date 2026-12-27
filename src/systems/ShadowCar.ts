// clearing: 60
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 64, CZ = -862, GY_FALLBACK = 20.5, NEAR = 300;
const SESSION = 300, OPEN_H = 17, CLOSE_H = 22, GOAL = 5;
const LOOP_R = 16, RING_R = 4.2, BANK_DIST = 3.8, TOUCH_DIST = 4.6;
const COL_RING = 0x35e0ff, COL_BANK = 0x3cdc5a, COL_TOUCH = 0xff5a4a;

const _sun = new THREE.Vector3(-0.85, 0.28, 0.45);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class ShadowCar implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private parkedCar: Vehicle | null = null;
  private disposed = false;
  private gy = GY_FALLBACK;
  private running = false;
  private timeLeft = 0;
  private banks = 0;
  private touches = 0;
  private dwell = 0;
  private armed = true;
  private touchCd = 0;
  private rival: Vehicle | null = null;
  private playerCar: Vehicle | null = null;
  private wp = 0;
  private shadowX = CX;
  private shadowZ = CZ;
  private ring!: InstHandle;
  private shadow!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };

  constructor(private game: Game) {
    (game as any).shadowCar = this;
    this.group.name = 'shadow-car';
    this.runGroup.name = 'shadow-car-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.build();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.12, z: CZ, scale: RING_R, color: COL_RING, owner: this.group, visible: false });
    this.shadow = inst.add('shadow', { x: CX, y: this.gy + 0.1, z: CZ, scale: RING_R * 0.85, color: 0x000000, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0) => {
      const gg = g.toNonIndexed();
      if (ry) gg.rotateY(ry);
      gg.translate(x, y, z);
      parts.push(tint(gg, hex));
    };
    push(new THREE.BoxGeometry(48, 0.18, 48), CX, this.gy + 0.09, CZ, 0x6b6a55);
    for (let i = -3; i <= 3; i++) {
      push(new THREE.BoxGeometry(0.3, 0.04, 48), CX + i * 6, this.gy + 0.2, CZ, 0x7a7a60);
      push(new THREE.BoxGeometry(48, 0.04, 0.3), CX, this.gy + 0.2, CZ + i * 6, 0x565547);
    }
    push(new THREE.BoxGeometry(8, 0.5, 8), CX, this.gy + 0.35, CZ, 0x4a5058);
    push(new THREE.CylinderGeometry(0.5, 0.7, 3.2, 8), CX - 21, this.gy + 1.6, CZ - 15, 0x39414c);
    push(new THREE.CylinderGeometry(0.5, 0.7, 3.2, 8), CX + 21, this.gy + 1.6, CZ - 15, 0x39414c);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    props.add(this.group, 'sign', { x: CX, y: this.gy, z: CZ - 16, rotY: 0, text: 'SHADOW CAR', color: 0x9a9a88 });
    try {
      this.parkedCar = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 20, this.ground(CX - 20, CZ + 12) + 1.1, CZ + 12), 0.4, 0x111111);
      this.parkedCar.input.handbrake = true;
    } catch { this.parkedCar = null; }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private spawnCars() {
    if (this.rival && !this.rival.destroyed) this.game.removeVehicle(this.rival);
    if (this.playerCar && !this.playerCar.destroyed && this.game.player.vehicle !== this.playerCar) this.game.removeVehicle(this.playerCar);
    this.rival = this.game.spawnVehicle('sports', new THREE.Vector3(CX - 14, this.ground(CX - 14, CZ + 8) + 1.1, CZ + 8), Math.PI / 3, 0xd8322a);
    this.playerCar = this.game.spawnVehicle('sedan-sports', new THREE.Vector3(CX + 12, this.ground(CX + 12, CZ - 10) + 1.1, CZ - 10), -Math.PI / 4, 0x2a6fd8);
    this.rival.driver = 'ai';
    this.rival.input.handbrake = false;
    this.playerCar.driver = null;
    this.playerCar.input.handbrake = true;
    this.playerCar.input.throttle = 0; this.playerCar.input.steer = 0;
  }

  private start() {
    if (this.disposed || this.running || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'shadow car entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.spawnCars();
    this.running = true;
    this.timeLeft = SESSION;
    this.banks = 0; this.touches = 0;
    this.dwell = 0; this.armed = true; this.touchCd = 0; this.wp = 0;
    this.runGroup.visible = true;
    this.shadow.visible = true;
    this.ring.setVisible(true);
    this.ring.setColor(COL_RING);
    this.game.bus.emit('mission', { kind: 'start', id: 'shadow-car', text: 'Stop in the shadow ring, not on the rival car' });
    this.game.hud.toast('SHADOW CAR', 'Chase the ring - it lies opposite the rival car');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private finish(ok: boolean) {
    if (!this.running) return;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'shadow car - five banks' });
      if (this.touches === 0) this.game.bus.emit('cash', { amount: PAY.score, reason: 'shadow car - never touched the rival' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'shadow-car' });
      this.game.hud.toast('SHADOW CAR CLEARED', this.touches === 0 ? `+${PAY.job + PAY.score} dollars - never touched!` : `+${PAY.job} dollars - five banks`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 2, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shadow-car' });
      this.game.hud.toast('SHADOW CAR', 'Time is up - the shadow moved on');
    }
    this.stop();
  }

  stop() {
    if (!this.running && !this.rival && !this.playerCar) return;
    this.running = false;
    this.timeLeft = 0;
    for (const c of [this.rival, this.playerCar]) {
      if (c && !c.destroyed) {
        try { c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true; if (this.game.player.vehicle !== c) this.game.removeVehicle(c); } catch { /* gone */ }
      }
    }
    this.rival = null; this.playerCar = null;
    this.runGroup.visible = false;
    this.shadow.setVisible(false);
    this.ring.setVisible(false);
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, banks: this.banks, touches: this.touches, timeLeft: Math.round(this.timeLeft), shadowX: Math.round(this.shadowX), shadowZ: Math.round(this.shadowZ), open: this.open() };
  }

  private sunVector(): THREE.Vector3 {
    const s = this.game.gfx.sunDir;
    if (s && s.y > 0.06) return s;
    const h = this.game.gfx.timeOfDay;
    const a = ((h - 17) / 5) * 1.4;
    _sun.set(-Math.cos(a) * 0.85, Math.max(0.14, 0.42 - a * 0.12), 0.45);
    return _sun;
  }

  private updateShadow() {
    const r = this.rival;
    if (!r || r.destroyed) return;
    const rp = r.position;
    const s = this.sunVector();
    const k = 1.2 / Math.max(0.22, s.y);
    this.shadowX = rp.x - s.x * k;
    this.shadowZ = rp.z - s.z * k;
    const y = this.ground(this.shadowX, this.shadowZ);
    this.shadow.set(this.shadowX, y + 0.1, this.shadowZ, RING_R * 0.85);
    this.ring.set(this.shadowX, y + 0.12, this.shadowZ, RING_R);
  }

  private driveRival(d: number) {
    const r = this.rival;
    if (!r || r.destroyed) return;
    const a = (this.wp % 8) * (Math.PI / 4);
    const tx = CX + Math.cos(a) * LOOP_R, tz = CZ + Math.sin(a) * LOOP_R;
    const rp = r.position;
    if ((rp.x - tx) ** 2 + (rp.z - tz) ** 2 < 16) this.wp = (this.wp + 1) % 8;
    const want = Math.atan2(tx - rp.x, tz - rp.z);
    const diff = Math.atan2(Math.sin(want - r.yaw), Math.cos(want - r.yaw));
    r.input.steer = THREE.MathUtils.clamp(-diff * 1.6, -1, 1);
    r.input.throttle = Math.abs(diff) > 1.9 ? -0.45 : r.speed < 11 ? 0.8 : 0.45;
    r.input.handbrake = false;
    void d;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 40 * 40;
    if (nearPlayer) this.game.frameBlips.push(this.blip);

    if (!this.running) {
      this.setHud('');
      if (nearPlayer && this.open() && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'shadow-car-entry', x: CX, y: 1, z: CZ - 16, r: 9, priority: 4, vehicleOk: true,
          label: `Shadow Car - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
      return;
    }

    if (this.game.dead) { this.stop(); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.touchCd = Math.max(0, this.touchCd - d);
    this.driveRival(d);
    this.updateShadow();

    const pc = this.playerCar;
    if (!pc || pc.destroyed) { this.setHud('SHADOW CAR - car lost'); return; }
    const pp = pc.position;
    if ((pp.x - CX) ** 2 + (pp.z - CZ) ** 2 > 55 * 55) {
      try { pc.body.setTranslation({ x: CX + 12, y: this.ground(CX + 12, CZ - 10) + 1.1, z: CZ - 10 }, true); pc.body.setLinvel({ x: 0, y: 0, z: 0 }, true); } catch { /* busy */ }
    }
    const inShadow = this.game.player.vehicle === pc && Math.abs(pc.speed) < 1.2 && (pp.x - this.shadowX) ** 2 + (pp.z - this.shadowZ) ** 2 < BANK_DIST * BANK_DIST;
    if (inShadow) {
      this.dwell += d;
      if (this.dwell >= 0.6 && this.armed) {
        this.armed = false;
        this.banks++;
        this.dwell = 0;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'shadow car bank' });
        this.game.bus.emit('mission', { kind: 'checkpoint', id: 'shadow-car' });
        this.game.hud.toast('BANKED', `+${PAY.petty} dollars - ${this.banks}/${GOAL} shadows`);
        this.ring.setColor(COL_BANK);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(this.shadowX, 1, this.shadowZ) });
        if (this.banks >= GOAL) { this.finish(true); return; }
      }
    } else {
      this.dwell = 0;
      if (!inShadow) this.armed = true;
    }

    const r = this.rival;
    if (r && !r.destroyed && this.touchCd <= 0 && (pp.x - r.position.x) ** 2 + (pp.z - r.position.z) ** 2 < TOUCH_DIST * TOUCH_DIST) {
      this.touches++;
      this.touchCd = 3;
      const lost = takeUpTo(this.game, PAY.petty, 'shadow car - touched the rival');
      this.game.wanted.addHeat(20);
      this.game.hud.toast('TOUCHED THE CAR', lost > 0 ? `-${lost} dollars - chase the shadow instead` : 'Chase the shadow instead');
      this.ring.setColor(COL_TOUCH);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(pp.x, 1, pp.z) });
    }
    if (this.touchCd > 2.4) this.ring.setColor(COL_RING);
    this.setHud(this.game.player.vehicle === pc ? `SHADOW CAR ${this.banks}/${GOAL} banks - ${Math.ceil(this.timeLeft)}s - stop in the ring` : `SHADOW CAR ${this.banks}/${GOAL} - get in the blue car`);
  }

  dispose(): void {
    this.disposed = true;
    if (this.parkedCar && !this.parkedCar.destroyed && this.game.player.vehicle !== this.parkedCar) this.game.removeVehicle(this.parkedCar);
    this.parkedCar = null;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !m.geometry.userData.shared) m.geometry.dispose(); });
    this.ring?.remove();
    this.shadow?.remove();
    this.hud?.remove();
    delete (this.game as any).shadowCar;
  }
}
