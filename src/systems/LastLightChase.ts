/**
 * S945 - Last Light Chase: outrun the sun.
 * At the west highway (123, -451), 18:00-21:00, an interact.offer (in your
 * own car) starts a 4-minute chase through 4 blipped sunset checkpoints in
 * order. Each checkpoint pays PAY.petty, but a checkpoint the rival reaches
 * first pays half. Finishing pays PAY.gig; a clean finish in daylight
 * (before 20:30) and ahead of the rival pays double. One rival car, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { terrainHeight } from '../world/Layout';
import { PAY } from './Bank';

const SX = 123, SZ = -451;
const RUN_S = 240, CP_R = 13, OFFER_R = 11, NEAR = 360;
const OPEN_H = 18, CLOSE_H = 21, DAYLIGHT_H = 20.5;
const RIVAL_R = 13;

interface Cp { x: number; z: number; name: string }
const CPS: Cp[] = [
  { x: 30, z: -468, name: 'HIGHWAY DIP' },
  { x: -58, z: -425, name: 'WEST CROSSING' },
  { x: -148, z: -478, name: 'SUNSET ARC' },
  { x: -238, z: -418, name: 'LAST LIGHT' },
];

export class LastLightChase implements System {
  static anchor = { x: SX, z: SZ, r: 80 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private hoop!: InstHandle;
  private beam!: InstHandle;
  private startRing!: InstHandle;
  private blip: Blip = { x: SX, z: SZ, color: '#ff9a3d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private cp = 0;
  private timeLeft = 0;
  private rival: Vehicle | null = null;
  private rivalCp = 0;
  private rivalPassed: boolean[] = CPS.map(() => false);
  private rivalDone = false;
  private rivalStuckT = 0;
  private rivalReverseT = 0;
  private ahead = 0;
  private behind = 0;
  private chases = 0;
  private wins = 0;
  private cooldownUntil = 0;
  private fwd = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).lastLightChase = this;
    this.group.name = 'last-light-chase';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.buildStart();
    this.ring = inst.add('ring', { x: SX, y: 0.1, z: SZ, scale: 3, color: 0xff9a3d, owner: this.group, visible: false });
    this.hoop = inst.add('hoopEmber', { x: SX, y: 1.2, z: SZ, scale: 5, color: 0xff9a3d, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: SX, y: 0, z: SZ, sx: 1.4, sy: 28, sz: 1.4, color: 0xff9a3d, owner: this.group, visible: false });
    this.startRing = inst.add('ring', { x: SX, y: 0.1, z: SZ, scale: 3, color: 0xff9a3d, owner: this.group, visible: false });
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      d.style.display = 'none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'lastlight', name: 'LAST LIGHT', glyph: 'L', bg: '#b3541e',
        rows: () => [
          { t: 'West Highway Chase', s: this.active ? `Checkpoint ${this.cp + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - 4 checkpoints, finish ${PAY.gig} dollars` },
          { t: 'Start the chase', s: this.active ? 'Chase live' : `Drive to ${SX}, ${SZ} in a car`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down as the sun set'); });
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, checkpoint: this.active ? this.cp + 1 : 0,
      timeLeft: this.active ? Math.max(0, Math.ceil(this.timeLeft)) : 0, rivalCheckpoint: this.rivalCp,
      rivalDone: this.rivalDone, ahead: this.ahead, behind: this.behind, chases: this.chases, wins: this.wins,
      open: this.open(), x: SX, z: SZ,
    };
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, pos?: THREE.Vector3) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: pos }); } catch { /* optional */ }
  }

  private buildStart() {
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
    const y = terrainHeight(SX, SZ);
    add(0.5, 5, 0.5, SX - 4.5, y + 2.5, SZ, 0x8a929a);
    add(0.5, 5, 0.5, SX + 4.5, y + 2.5, SZ, 0x8a929a);
    add(9.5, 1, 0.5, SX, y + 4.6, SZ, 0x2b343d);
    add(9.5, 0.35, 0.55, SX, y + 4.15, SZ, 0xff9a3d);
    add(9.5, 0.35, 0.55, SX, y + 5.05, SZ, 0xff6a1e);
    add(7, 0.25, 3, SX, y + 0.12, SZ, 0x4a3620);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.name = 'last-light-gantry'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private start() {
    if (this.active || this.disposed || this.game.dead || !this.open() || this.game.time < this.cooldownUntil) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player') { this.game.hud.toast('LAST LIGHT', 'Get in a car first'); return; }
    if (Math.hypot(v.position.x - SX, v.position.z - SZ) > OFFER_R) {
      this.game.hud.toast('LAST LIGHT', `Go to the west highway start at ${SX}, ${SZ}`); return;
    }
    this.cp = 0; this.timeLeft = RUN_S;
    this.rivalCp = 0; this.rivalDone = false;
    this.rivalPassed = CPS.map(() => false);
    this.rivalStuckT = 0; this.rivalReverseT = 0;
    this.ahead = 0; this.behind = 0;
    this.spawnRival(v);
    this.active = true; this.chases++;
    try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ }
    try { (this.game as any).music?.setMood?.('chase'); } catch { /* music optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'last-light-chase', text: `Beat the rival through 4 sunset checkpoints in ${RUN_S / 60} minutes` });
    this.game.hud.toast('LAST LIGHT', `4 checkpoints - ahead pays ${PAY.petty} dollars, finish pays ${PAY.gig} dollars, daylight double`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', v.position);
  }

  private spawnRival(playerCar: Vehicle) {
    const first = CPS[0];
    const yaw = Math.atan2(first.x - playerCar.position.x, first.z - playerCar.position.z);
    const bx = playerCar.position.x - Math.sin(yaw) * 9;
    const bz = playerCar.position.z - Math.cos(yaw) * 9;
    const pos = new THREE.Vector3(bx, terrainHeight(bx, bz) + 0.9, bz);
    let car: Vehicle | null = null;
    for (const kind of ['sports', 'muscle', 'sedan']) {
      try { car = this.game.spawnVehicle(kind, pos, yaw, 0xff6a1e); break; } catch { car = null; }
    }
    if (!car) return;
    car.driver = 'ai';
    car.input.throttle = 0; car.input.steer = 0; car.input.handbrake = false;
    this.rival = car;
  }

  private clearRival() {
    const r = this.rival;
    this.rival = null;
    if (!r || r.destroyed || this.game.player.vehicle === r) return;
    try { this.game.removeVehicle(r); } catch { /* already gone */ }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.clearRival();
    this.ring.setVisible(false); this.hoop.setVisible(false); this.beam.setVisible(false);
    this.cooldownUntil = this.game.time + 20;
    if (ok) {
      const daylight = this.game.gfx.timeOfDay < DAYLIGHT_H;
      const beatRival = !this.rivalDone;
      const pay = daylight && beatRival ? PAY.gig * 2 : PAY.gig;
      if (beatRival) this.wins++;
      this.game.bus.emit('cash', { amount: pay, reason: 'last light chase finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'last-light-chase', text: `Last light chase done - +${pay} dollars` });
      this.game.hud.toast('SUN BEATEN!', `${why} - +${pay} dollars${pay === PAY.gig * 2 ? ' (daylight double!)' : ''}`);
      try { this.game.wanted?.addHeat?.(-20); } catch { /* wanted optional */ }
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.game.player.position);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'last-light-chase', text: why });
      this.game.hud.toast('LIGHT LOST', why);
      this.sound('/assets/audio/kenney-interface-sounds/negative_001.ogg', this.game.player.position);
    }
    this.setHud('');
  }

  private checkpointHit(i: number) {
    if (!this.rivalPassed[i]) {
      this.ahead++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'last light checkpoint ahead of rival' });
      this.game.hud.toast(`CHECKPOINT ${i + 1}/4`, `${CPS[i].name} - ahead of the rival, +${PAY.petty} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.game.player.position);
    } else {
      this.behind++;
      const half = Math.floor(PAY.petty / 2);
      this.game.bus.emit('cash', { amount: half, reason: 'last light checkpoint behind rival' });
      this.game.hud.toast(`CHECKPOINT ${i + 1}/4`, `${CPS[i].name} - rival got here first, +${half} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/negative_001.ogg', this.game.player.position);
    }
    this.cp++;
    if (this.cp >= CPS.length) this.end(true, 'All 4 sunset checkpoints banked');
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const nearCam = Math.hypot(cam.x - SX, cam.z - SZ) < NEAR;
    this.group.visible = nearCam || this.active;
    if (!nearCam && !this.active) { this.setHud(''); this.startRing.setVisible(false); return; }

    const v = this.game.player.vehicle;
    if (!this.active) {
      const inCar = !!v && !v.destroyed && v.driver === 'player';
      if (inCar) {
        this.startRing.set(SX, terrainHeight(SX, SZ) + 0.1, SZ, 3 + Math.sin(this.game.time * 4) * 0.3);
        this.startRing.setColor(this.open() ? 0xff9a3d : 0x8a8f96);
        this.startRing.setVisible(nearCam);
        this.blip.x = SX; this.blip.z = SZ;
        this.blip.color = this.open() ? '#ff9a3d' : '#8a8f96';
        this.blip.size = 9;
        if (nearCam) this.game.frameBlips.push(this.blip);
        if (this.open() && !this.game.dead && this.game.time >= this.cooldownUntil
          && Math.hypot(v.position.x - SX, v.position.z - SZ) < OFFER_R) {
          (this.game as any).interact?.offer({
            id: 'last-light-start', x: SX, y: 1.3, z: SZ, r: OFFER_R, priority: 4, vehicleOk: true,
            label: `Last Light Chase - 4 checkpoints, finish pays ${PAY.gig} dollars, daylight double`,
            act: () => this.start(),
          });
        }
        this.setHud(this.open()
          ? `LAST LIGHT - 4 checkpoints, ahead pays ${PAY.petty} dollars, finish ${PAY.gig} dollars (double before 20:30)${this.chases ? ` - ${this.wins}/${this.chases} won` : ''}`
          : `LAST LIGHT CLOSED - back ${OPEN_H}:00-${CLOSE_H}:00`);
      } else {
        this.startRing.setVisible(false);
        this.setHud(this.open() ? 'LAST LIGHT - get in a car at the west highway start' : `LAST LIGHT CLOSED - back ${OPEN_H}:00-${CLOSE_H}:00`);
      }
      return;
    }

    // ---- live chase ----
    this.startRing.setVisible(false);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Dark fell before the last checkpoint'); return; }
    if (!v || v.destroyed || this.game.dead || v.driver !== 'player') { this.end(false, 'You left your car mid-chase'); return; }

    const c = CPS[this.cp];
    if (!c) { this.end(true, 'All 4 sunset checkpoints banked'); return; }
    this.blip.x = c.x; this.blip.z = c.z; this.blip.color = '#ff9a3d'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    const cy = terrainHeight(c.x, c.z);
    const pulse = 1 + Math.sin(this.game.time * 6) * 0.08;
    this.ring.set(c.x, cy + 0.1, c.z, 6 * pulse);
    this.ring.setColor(this.timeLeft < 30 ? 0xff2233 : 0xff9a3d); this.ring.setVisible(true);
    this.hoop.set(c.x, cy + 1.2, c.z, 5.5 * pulse); this.hoop.setVisible(true);
    this.beam.setTRS(c.x, cy, c.z, 1.4, 28, 1.4); this.beam.setVisible(true);

    const dist = Math.round(Math.hypot(v.position.x - c.x, v.position.z - c.z));
    const rivalTxt = this.rivalDone ? 'rival DONE' : `rival ${Math.min(this.rivalCp + 1, 4)}/4`;
    this.setHud(`CHECKPOINT ${this.cp + 1}/4 ${c.name} - ${Math.ceil(this.timeLeft)}s - ${dist}m - ${rivalTxt} - ${Math.round(Math.abs(v.speed) * 3.6)} km/h`);

    if (Math.hypot(v.position.x - c.x, v.position.z - c.z) < CP_R) this.checkpointHit(this.cp);
  }

  fixedUpdate(dt: number) {
    const r = this.rival;
    if (!this.active || !r || this.disposed || r.destroyed || this.game.player.vehicle === r) return;
    if (this.rivalReverseT > 0) {
      this.rivalReverseT -= dt;
      r.input.throttle = -0.7; r.input.steer = -r.input.steer; r.input.handbrake = false;
      return;
    }
    const target = CPS[Math.min(this.rivalCp, CPS.length - 1)];
    if (!target) { r.input.throttle = 0; r.input.steer = 0; r.input.handbrake = true; return; }
    const f = r.forward(this.fwd); f.y = 0;
    const dx = target.x - r.position.x, dz = target.z - r.position.z;
    const dist = Math.hypot(dx, dz);
    const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    let th = Math.abs(ang) > 1.2 ? 0.3 : Math.abs(ang) > 0.5 ? 0.5 : 0.62;
    if (Math.abs(ang) > 2.8 && dist < 25) th = -0.5;
    r.input.throttle = th;
    r.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1) * (th < 0 ? -1 : 1);
    r.input.handbrake = Math.abs(ang) > 1.1 && Math.abs(r.speed) > 12 && th > 0;
    if (dist < RIVAL_R) {
      this.rivalPassed[this.rivalCp] = true;
      this.rivalCp++;
      if (this.rivalCp >= CPS.length) {
        this.rivalDone = true;
        r.input.throttle = 0; r.input.steer = 0; r.input.handbrake = true;
        this.game.hud.toast('RIVAL FINISHES', 'The rival beat the sun - finish for the gig payout anyway');
      }
    }
    if (Math.abs(r.speed) < 2 && th > 0) {
      this.rivalStuckT += dt;
      if (this.rivalStuckT > 2.5) { this.rivalStuckT = 0; this.rivalReverseT = 1.6; }
    } else this.rivalStuckT = Math.max(0, this.rivalStuckT - dt * 2);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRival();
    try { this.ring.remove(); } catch { /* already gone */ }
    try { this.hoop.remove(); } catch { /* already gone */ }
    try { this.beam.remove(); } catch { /* already gone */ }
    try { this.startRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).lastLightChase;
  }
}
