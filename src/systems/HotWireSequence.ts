import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -41, CZ = -328;
const SZ = -317; // sidewalk, 11 m off the road centre
const CAR_Z = -320.25; // kerb, 7.75 m off the road line, cars along the street
const RUN_SECS = 240;
const LOCK_SECS = 15;
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

type Turn = 'L' | 'R';
interface Slot { x: number; pattern: Turn[]; color: number; kind: string; car: Vehicle | null; hotWired: boolean; drivenOff: boolean; }
const SLOTS: Array<[number, Turn[], number, string]> = [
  [-56, ['L', 'R', 'L'], 0x2a6fd8, 'sedan'],
  [-41, ['R', 'L', 'R'], 0xd8121f, 'hatchback-sports'],
  [-26, ['L', 'L', 'R'], 0x2fd8a0, 'muscle'],
];

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class HotWireSequence implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // neon, crates, tyres: visible only while a run is on
  private slots: Slot[] = SLOTS.map(([x, pattern, color, kind]) => ({ x, pattern, color, kind, car: null, hotWired: false, drivenOff: false }));
  private owners: CharacterModel[] = [];
  private dash!: InstBatch;
  private ring!: InstHandle;
  private startRing!: InstHandle;
  private alarmMat = mats.unique({ color: 0xff2211, emissive: 0xff2211, emissiveIntensity: 0.2 });
  private alarmMesh: THREE.Mesh;
  private fallback: THREE.Mesh | null = null;
  private fallbackGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: CX, z: SZ, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private current = 0;
  private progress = 0;
  private lockT = 0;
  private timeLeft = RUN_SECS;
  private alarmPulse = 0;
  private lastRingCol = -1;
  private lastRingPos = '';
  private realCars = true;

  constructor(private game: Game) {
    (game as any).hotWireSequence = this;
    this.group.name = 'hot-wire-sequence';
    game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.runGroup.visible = false;
    this.build();
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.43 + i * 0.11));
      m.object.position.set(this.slots[i].x + 2.4, 0, CAR_Z + 2.6);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.owners.push(m);
    }
    this.alarmMesh = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), this.alarmMat);
    this.alarmMesh.position.set(this.slots[0].x, 2.3, CAR_Z);
    this.alarmMesh.castShadow = false;
    this.alarmMesh.userData.noBatch = true;
    this.group.add(this.alarmMesh);
    this.ensureCars();
    this.refreshDash();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, z: SZ, rotY: Math.PI, text: 'HOT WIRE', color: 0x5a7a8a, scale: 0.8 });
    props.add(this.group, 'lamp', { x: CX - 7, z: SZ, color: 0xffcf3f });
    props.add(this.runGroup, 'neon', { x: CX, y: 4.2, z: SZ, rotY: Math.PI, text: 'WIRE', color: 0x35e0ff });
    props.add(this.runGroup, 'crates', { x: CX + 6.5, z: SZ + 0.4, rotY: -0.25, color: 0xb07a3a });
    props.add(this.runGroup, 'tyres', { x: CX - 6.5, z: SZ + 0.3, color: 0x8a6a3a });
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: SZ, scale: 3, color: 0x35e0ff, owner: this.group });
    this.ring = inst.add('ring', { x: this.slots[0].x, y: 0.06, z: CAR_Z, scale: 2.6, color: 0x35e0ff, owner: this.group });
    this.dash = inst.batch('orb', 9, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 0.28, 0.28), color: 0x333333 });
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        _m.makeTranslation(this.slots[i].x - 0.95 + j * 0.95, 2.05, CAR_Z);
        this.dash.setMatrixAt(i * 3 + j, _m);
      }
    }
  }

  private fallbackCars() {
    if (this.fallback) return;
    const parts: THREE.BufferGeometry[] = [];
    for (const s of this.slots) {
      const body = new THREE.BoxGeometry(4.2, 0.9, 1.8); flatTint(body, s.color); body.translate(s.x, 0.75, CAR_Z); parts.push(body);
      const cab = new THREE.BoxGeometry(2.1, 0.7, 1.6); flatTint(cab, 0x1a2028); cab.translate(s.x - 0.2, 1.45, CAR_Z); parts.push(cab);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.fallbackGeo = geo;
    this.fallback = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.6 }));
    this.fallback.castShadow = false; this.fallback.userData.noBatch = true;
    this.group.add(this.fallback);
  }

  private ensureCars() {
    this.realCars = typeof this.game.spawnVehicle === 'function';
    for (const s of this.slots) {
      const car = s.car;
      if (car && !car.destroyed) {
        const dx = car.position.x - s.x, dz = car.position.z - CAR_Z;
        if (dx * dx + dz * dz < 625 && !(s.hotWired && s.drivenOff)) continue;
      }
      if (s.car && !s.car.destroyed && this.game.player.vehicle !== s.car) { try { this.game.removeVehicle(s.car); } catch { /* gone */ } }
      s.car = null;
      if (!this.realCars) continue;
      try {
        const kind = s.kind in VEHICLE_SPECS ? s.kind : 'sedan';
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(s.x, 0.9, CAR_Z), Math.PI / 2, s.color);
        v.input.handbrake = true;
        s.car = v;
      } catch { this.realCars = false; }
    }
    if (!this.realCars && !this.slots.some((s) => s.car)) this.fallbackCars();
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }
  private addHeat(h: number) { try { this.game.wanted?.addHeat(h); } catch { /* toast-only */ } }
  private sound(path: string, x: number) { try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(x, 1.5, CAR_Z) }); } catch { /* no audio */ } }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  busy(): boolean { return this.active; }

  private refreshDash() {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      for (let j = 0; j < 3; j++) {
        const col = s.drivenOff ? 0x39e65a : s.hotWired ? 0x39e65a
          : i !== this.current || !this.active ? (s.pattern[j] === 'L' ? 0x35e0ff : 0xffb833)
          : j < this.progress ? 0x39e65a : j === this.progress ? (s.pattern[j] === 'L' ? 0x35e0ff : 0xffb833) : 0x555555;
        this.dash.setColorAt(i * 3 + j, _col.setHex(col));
      }
    }
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('NIGHT WORK ONLY', 'The WIRE stall opens 19:00 to 02:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park up and work the dash'); return; }
    this.ensureCars();
    for (const s of this.slots) { s.hotWired = false; s.drivenOff = false; }
    this.active = true; this.runGroup.visible = true; this.current = 0; this.progress = 0; this.lockT = 0; this.timeLeft = RUN_SECS; this.alarmPulse = 0;
    this.refreshDash();
    this.game.bus.emit('mission', { kind: 'start', id: 'hot-wire-sequence', text: 'Hot-wire 3 cars: repeat each dash pattern, then drive each off' });
    this.game.hud.toast('WIRE LIVE', 'Read the dash orbs, then turn LEFT / RIGHT in order');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', CX);
  }

  private turn(dir: Turn) {
    if (!this.active || this.lockT > 0 || this.disposed) return;
    const s = this.slots[this.current];
    if (!s || s.hotWired) return;
    if (dir === s.pattern[this.progress]) {
      this.progress++;
      this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', s.x);
      this.refreshDash();
      if (this.progress >= 3) {
        s.hotWired = true;
        this.progress = 0;
        this.game.hud.toast(`CAR ${this.current + 1} HOT-WIRED`, this.realCars ? 'Now drive it off' : 'Sequence complete - next car');
        this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', s.x);
        if (!this.realCars) this.advance();
        else this.refreshDash();
      }
    } else {
      this.progress = 0;
      this.lockT = LOCK_SECS;
      this.alarmPulse = 1;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.addHeat(15);
      this.game.bus.emit('crime', { kind: 'hot-wire-alarm', heat: 0, position: this.game.player.position.clone() });
      this.game.hud.toast('WRONG TURN - ALARM!', '-10 seconds, +15 heat, car locked 15 s');
      this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', s.x);
      this.refreshDash();
      if (this.timeLeft <= 0) this.end(false);
    }
  }

  private advance() {
    const done = this.slots.filter((s) => s.drivenOff).length;
    if (done >= 3) { this.end(true); return; }
    this.current = this.slots.findIndex((s) => !s.drivenOff && !s.hotWired);
    if (this.current < 0) this.current = this.slots.findIndex((s) => !s.drivenOff);
    this.progress = 0;
    this.refreshDash();
    if (this.current >= 0) this.game.hud.toast(`CAR ${this.current + 1} NEXT`, `Dash: ${this.slots[this.current].pattern.map((t) => t === 'L' ? 'LEFT' : 'RIGHT').join(' - ')}`);
  }

  private end(win: boolean) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'hot-wire sequence' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'hot-wire-sequence' });
      this.game.hud.toast('GIG BANKED', `+${PAY.gig} dollars - three cars, three sequences`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'hot-wire-sequence' });
      this.game.hud.toast('RUN FAILED', 'The row stays locked. Back after dark');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    this.group.visible = dxc * dxc + dzc * dzc < 300 * 300;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (dxc * dxc + dzc * dzc < 120 * 120) for (const o of this.owners) o.update(d);
    if (this.lockT > 0) this.lockT = Math.max(0, this.lockT - d);
    if (this.alarmPulse > 0) this.alarmPulse = Math.max(0, this.alarmPulse - d * 0.6);
    this.alarmMat.emissiveIntensity = 0.2 + this.alarmPulse * (1.6 + Math.sin(this.game.time * 14) * 1.2);

    if (!this.active) {
      this.setHud('');
      const atStall = (p.x - CX) ** 2 + (p.z - SZ) ** 2 < 36;
      this.startRing.setVisible(this.inHours() && onFoot && atStall);
      if (this.inHours() && onFoot && atStall) {
        (this.game as any).interact?.offer({
          id: 'hot-wire-start', x: CX, y: 1, z: SZ, r: 6, priority: 5, hold: 1.2,
          label: `Hot-wire 3 cars - ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900) this.game.frameBlips.push(this.blip);
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.end(false); return; }
    const s = this.slots[this.current];
    if (!s) { this.end(false); return; }
    // drive the hot-wired car off to unlock the next
    if (s.hotWired && !s.drivenOff && s.car && !s.car.destroyed) {
      const dx = s.car.position.x - s.x, dz = s.car.position.z - CAR_Z;
      if (dx * dx + dz * dz > 25 || s.car.speed > 2) {
        s.drivenOff = true;
        this.game.hud.toast(`CAR ${this.current + 1} DRIVEN OFF`, `${3 - this.slots.filter((x) => x.drivenOff).length} to go`);
        this.advance();
        return;
      }
    }
    const cur = this.slots[this.current];
    if (cur) {
      const key = `${cur.x}|${this.lockT > 0 ? 1 : 0}`;
      if (key !== this.lastRingPos) { this.lastRingPos = key; this.ring.set(cur.x, 0.06, CAR_Z, 2.6); }
      const col = this.lockT > 0 ? 0xff4433 : cur.hotWired ? 0x39e65a : 0x35e0ff;
      if (col !== this.lastRingCol) { this.lastRingCol = col; this.ring.setColor(_col.setHex(col)); }
      this.alarmMesh.position.set(cur.x, 2.3, CAR_Z);
      this.blip.x = cur.x; this.blip.z = CAR_Z;
      this.game.frameBlips.push(this.blip);
      const near = (p.x - cur.x) ** 2 + (p.z - CAR_Z) ** 2 < 30.25;
      if (cur.hotWired) this.setHud(`CAR ${this.current + 1}/3 HOT-WIRED - drive it off - ${Math.ceil(this.timeLeft)}s`);
      else if (this.lockT > 0) this.setHud(`ALARM LOCKED - ${Math.ceil(this.lockT)}s - ${this.slots.filter((x) => x.drivenOff).length}/3 done`);
      else if (near) this.setHud(`CAR ${this.current + 1}: ${cur.pattern.map((t) => t === 'L' ? 'LEFT' : 'RIGHT').join(' - ')}  (${this.progress}/3) - ${Math.ceil(this.timeLeft)}s`);
      else this.setHud(`HOT-WIRE ${this.slots.filter((x) => x.drivenOff).length}/3 - go to car ${this.current + 1} - ${Math.ceil(this.timeLeft)}s`);
      if (onFoot && !cur.hotWired && this.lockT <= 0 && near) {
        (this.game as any).interact?.offer({
          id: `hot-wire-left-${this.current}`, x: cur.x - 1.6, y: 1, z: CAR_Z, r: 2.4, priority: 8,
          label: `Turn LEFT - ${this.progress}/3`, act: () => this.turn('L'),
        });
        (this.game as any).interact?.offer({
          id: `hot-wire-right-${this.current}`, x: cur.x + 1.6, y: 1, z: CAR_Z, r: 2.4, priority: 8,
          label: `Turn RIGHT - ${this.progress}/3`, act: () => this.turn('R'),
        });
      }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, current: this.current, progress: this.progress,
      done: this.slots.filter((s) => s.drivenOff).length, lockT: Math.round(this.lockT), timeLeft: Math.round(this.timeLeft),
      hours: this.inHours(), cars: this.slots.map((s) => !!s.car),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const s of this.slots) {
      if (s.car && !s.car.destroyed && this.game.player.vehicle !== s.car) { try { this.game.removeVehicle(s.car); } catch { /* gone */ } }
      s.car = null;
    }
    this.game.gfx.scene.remove(this.group);
    this.dash?.dispose();
    this.ring?.remove();
    this.startRing?.remove();
    this.fallbackGeo?.dispose();
    this.alarmMesh.geometry.dispose();
    this.alarmMat.dispose();
    this.hud?.remove();
    delete (this.game as any).hotWireSequence;
  }
}
