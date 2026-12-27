/**
 * S1053 - Reverse Park-or-Perish: park it straight or lose it.
 * Lot at (-148, 368), 09:00-21:00. In your own car at the start pad, start a
 * 90-second run: reverse into 4 blipped bays in order and hold still 2 s to
 * lock each one (PAY.petty each; within 0.5 m of centre and under 10 degrees
 * off square pays double). Locking all 4 pays PAY.score. Hitting a cone
 * costs 10 s; time out with a bay unlocked and the run is lost. Parking
 * while wanted pays +25%. One cone batch, one blip, one ring per bay.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const CX = -148, CZ = 368;
const NEAR = 260;
const DURATION = 90;
const HOLD_TIME = 2;
const LOCK_DIST = 2.4;          // metres from bay centre to lock
const LOCK_ANGLE = 0.5;         // radians (~28 deg) to lock
const PERFECT_DIST = 0.5;
const PERFECT_ANGLE = 0.1745;   // 10 degrees
const BAY_YAW = Math.PI / 2;    // long axis along X, nose east, rear west
const REVERSE_R = 13;           // must be seen reversing inside this radius
const CONE_HIT_R = 1.1;
const CONE_CD = 4;
const CONE_RESPAWN = 7;

interface Bay { x: number; z: number; locked: boolean; }
interface ConeSpot { x: number; z: number; cd: number; }

export class ReverseParkOrPerish implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private cones!: InstBatch;
  private coneSpots: ConeSpot[] = [];
  private bays: Bay[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private bayIdx = 0;
  private hold = 0;
  private reverseSeen = false;
  private hits = 0;
  private starter: Vehicle | null = null;
  private best = 0;
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  private tmpP = new THREE.Vector3();
  private tmpS = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).reverseParkOrPerish = this;
    this.group.name = 'reverse-park-or-perish';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < 4; i++) this.bays.push({ x: -155.5, z: 370 + i * 8, locked: false });
    try { this.best = Math.max(0, Number(JSON.parse(localStorage.getItem('havocbay-reverse-park') ?? '{}').best) || 0); } catch { /* first run */ }
    this.buildDressing();
    for (const b of this.bays) this.rings.push(inst.add('ring', { x: b.x, y: 0.06, z: b.z, scale: 2.2, color: 0x888888, owner: this.group }));
    this.buildCones();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Down on the lot - run over'); });
    this.spawnStarter();
  }

  private buildDressing() {
    const lines: THREE.BufferGeometry[] = [];
    const kerb: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      list.push(g);
    };
    for (const b of this.bays) {
      add(lines, b.x, 0.04, b.z - 3.4, 6.4, 0.08, 0.15);
      add(lines, b.x, 0.04, b.z + 3.4, 6.4, 0.08, 0.15);
      add(lines, b.x - 3.2, 0.04, b.z, 0.15, 0.08, 6.8);
    }
    // West kerb wall + approach-lane edge lines (kept 11 m east of street x=-164, 16 m south of street z=410).
    add(kerb, -153, 0.3, 378, 0.7, 0.6, 28);
    add(lines, -150.8, 0.04, 378, 0.15, 0.08, 28);
    add(lines, -144.5, 0.04, 378, 0.15, 0.08, 28);
    // Start-pad box at the anchor.
    add(lines, CX, 0.04, CZ, 5.5, 0.08, 0.15);
    add(lines, CX, 0.04, CZ + 4.5, 5.5, 0.08, 0.15);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(lines, mats.std({ color: 0xffd23f, roughness: 0.6, emissive: 0xffaa00, emissiveIntensity: 0.55 }));
    mk(kerb, mats.std({ color: 0x6b7280, roughness: 0.85 }));
  }

  private buildCones() {
    // Mouth flanks (x=38.2, either side of each bay centre) + west kerb ends.
    this.coneSpots = [];
    for (const b of this.bays) {
      this.coneSpots.push({ x: -150.8, z: b.z - 3.4, cd: 0 });
      this.coneSpots.push({ x: -150.8, z: b.z + 3.4, cd: 0 });
    }
    this.coneSpots.push({ x: -152.5, z: 367.5, cd: 0 });
    this.coneSpots.push({ x: -152.5, z: 394.5, cd: 0 });
    this.cones = inst.batch(prop('coneUnit'), this.coneSpots.length, { owner: this.group, color: 0xff5533 });
    this.placeCones();
  }

  private placeCones() {
    for (let i = 0; i < this.coneSpots.length; i++) {
      const c = this.coneSpots[i];
      this.tmpM.compose(this.tmpP.set(c.x, 0, c.z), this.tmpQ.identity(), this.tmpS.set(0.35, 0.7, 0.35));
      this.cones.setMatrixAt(i, this.tmpM);
      this.cones.handles[i]?.setVisible(this.active && c.cd <= 0);
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 21;
  }

  private wantedLevel(): number {
    try { return this.game.wanted.level | 0; } catch { return 0; }
  }

  private starterKind(): string {
    if ('sedan' in VEHICLE_SPECS) return 'sedan';
    if ('hatchback-sports' in VEHICLE_SPECS) return 'hatchback-sports';
    return 'sports';
  }

  private spawnStarter() {
    try {
      const v = this.game.spawnVehicle(this.starterKind(), new THREE.Vector3(CX, 0.9, CZ), 0, 0x2a6fd8);
      v.input.handbrake = true;
      this.starter = v;
    } catch { /* lot still works with any car */ }
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ }
  }

  private start() {
    if (this.active || this.disposed || !this.open()) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || this.game.dead) { this.game.hud.toast('REVERSE PARK-OR-PERISH', 'Get in a car first'); return; }
    const dx = this.game.player.position.x - CX, dz = this.game.player.position.z - CZ;
    if (dx * dx + dz * dz > 30 * 30) { this.game.hud.toast('REVERSE PARK-OR-PERISH', 'Pull onto the start pad first'); return; }
    this.active = true;
    this.timeLeft = DURATION; this.bayIdx = 0; this.hold = 0; this.hits = 0;
    this.reverseSeen = false;
    for (const b of this.bays) b.locked = false;
    for (const c of this.coneSpots) c.cd = 0;
    this.placeCones();
    this.game.bus.emit('mission', { kind: 'start', id: 'reverse-park-or-perish', text: 'Reverse into 4 bays in 90 seconds - hold still 2 s to lock' });
    this.game.hud.toast('REVERSE PARK-OR-PERISH', '90 seconds - reverse in, hold still, dead straight pays double');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    for (const h of this.cones?.handles ?? []) h.setVisible(false);
    this.setHud('');
    if (won) {
      let pay: number = PAY.score;
      if (this.wantedLevel() > 0) pay = Math.round(pay * 1.25);
      this.game.bus.emit('cash', { amount: pay, reason: 'reverse park finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'reverse-park-or-perish' });
      this.game.hud.toast('PARKED PERFECT!', `All 4 bays - +${pay} dollars`);
      if (this.timeLeft > this.best) { this.best = Math.floor(this.timeLeft); try { localStorage.setItem('havocbay-reverse-park', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'reverse-park-or-perish' });
      this.game.hud.toast('RUN OVER', why);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }
  }

  private lockBay(v: Vehicle) {
    const b = this.bays[this.bayIdx];
    const dist = Math.hypot(v.position.x - b.x, v.position.z - b.z);
    let diff = v.yaw - BAY_YAW;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    const perfect = dist <= PERFECT_DIST && Math.abs(diff) <= PERFECT_ANGLE;
    let pay: number = PAY.petty;
    if (perfect) pay *= 2;
    if (this.wantedLevel() > 0) pay = Math.round(pay * 1.25);
    b.locked = true;
    this.bayIdx++;
    this.hold = 0;
    this.reverseSeen = false;
    this.game.bus.emit('cash', { amount: pay, reason: perfect ? 'perfect park' : 'bay locked' });
    this.game.hud.toast(perfect ? `BAY ${this.bayIdx}/4 - DEAD STRAIGHT!` : `BAY ${this.bayIdx}/4 LOCKED`, `+${pay} dollars${this.wantedLevel() > 0 ? ' - wanted bonus' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    if (this.bayIdx >= this.bays.length) this.end(true, '');
  }

  private checkCones(v: Vehicle, dt: number) {
    for (let i = 0; i < this.coneSpots.length; i++) {
      const c = this.coneSpots[i];
      if (c.cd > 0) {
        c.cd -= dt;
        if (c.cd <= 0) this.cones.handles[i]?.setVisible(true);
        continue;
      }
      const d2 = (v.position.x - c.x) ** 2 + (v.position.z - c.z) ** 2;
      if (d2 < CONE_HIT_R * CONE_HIT_R && Math.abs(v.speed) > 0.5) {
        c.cd = CONE_RESPAWN;
        this.cones.handles[i]?.setVisible(false);
        this.hits++;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        try { this.game.shake += 0.3; } catch { /* optional */ }
        this.game.hud.toast('CONE DOWN!', '-10 seconds');
        this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg');
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) { this.setHud(''); return; }
    if (!this.active && !near) return;

    // Bay rings + blip: one frame only.
    const pulse = 1 + Math.sin(this.game.time * 4) * 0.06;
    for (let i = 0; i < this.bays.length; i++) {
      const b = this.bays[i];
      const current = this.active && i === this.bayIdx;
      const locked = b.locked;
      this.rings[i].set(b.x, 0.06, b.z, current ? 2.2 * pulse : 2.2);
      this.rings[i].setColor(locked ? 0x3cdc5a : current ? 0xffd23f : 0x888888);
    }
    if (this.active && this.bayIdx < this.bays.length) {
      this.blip.x = this.bays[this.bayIdx].x; this.blip.z = this.bays[this.bayIdx].z;
      this.blip.color = '#ffd23f'; this.blip.size = 11;
      this.game.frameBlips.push(this.blip);
    } else if (this.open()) {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
    }

    if (!this.active) {
      const p = this.game.player.position;
      const pd = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
      if (pd < 20 * 20 && !this.game.dead) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'reverse-park-or-perish', x: CX, y: 1, z: CZ, r: 20, priority: 3, vehicleOk: true,
            label: this.game.player.vehicle ? `Reverse Park-or-Perish - 4 bays, ${PAY.score} dollars` : 'Reverse Park-or-Perish - get in a car',
            act: () => this.start(),
          });
          this.setHud('');
        } else this.setHud('REVERSE PARK-OR-PERISH - opens 09:00');
      } else this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || this.game.dead) { this.end(false, 'Out of the car - run over'); return; }
    const b = this.bays[this.bayIdx];
    if (!b) { this.end(true, ''); return; }
    const dist = Math.hypot(v.position.x - b.x, v.position.z - b.z);
    let diff = v.yaw - BAY_YAW;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    if (dist > REVERSE_R) this.reverseSeen = false;
    else if (v.speed < -0.8) this.reverseSeen = true;
    this.checkCones(v, dt);

    const inBay = dist <= LOCK_DIST && Math.abs(diff) <= LOCK_ANGLE;
    if (inBay && this.reverseSeen && Math.abs(v.speed) < 0.4) {
      this.hold += dt;
      if (this.hold >= HOLD_TIME) this.lockBay(v);
    } else if (Math.abs(v.speed) > 0.6 || !inBay || !this.reverseSeen) {
      this.hold = 0;
    }
    if (!this.active) return; // locked the last bay
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    const hint = this.reverseSeen ? (inBay ? `HOLDING ${this.hold.toFixed(1)}/2 s` : 'Reverse in - hold still to lock') : 'Reverse into the blipped bay';
    this.setHud(`PARK ${this.bayIdx}/4 - BAY ${Math.min(this.bayIdx + 1, 4)} - ${secs}s - ${hint}${this.hits ? ` - ${this.hits} CONES` : ''}`);
    if (this.timeLeft <= 0) this.end(false, `Time up - ${this.bayIdx}/4 bays locked`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      bay: this.bayIdx,
      locked: this.bays.filter((b) => b.locked).length,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.open(),
      hits: this.hits,
      cones: this.coneSpots.length,
      starter: !!this.starter && !this.starter.destroyed,
      best: this.best,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    const s = this.starter;
    this.starter = null;
    if (s && !s.destroyed && this.game.player.vehicle !== s) { try { this.game.removeVehicle(s); } catch { /* gone */ } }
    this.setHud('');
    this.hud?.remove();
    try { for (const r of this.rings) r.remove(); this.cones?.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).reverseParkOrPerish;
  }
}
