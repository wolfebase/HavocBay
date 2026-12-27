import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 1056, CZ = -285; // flat farm ground east of the Bayline Ring (was open sea at 205, 831)
const NEAR = 300;
const TUNE_SECONDS = 240;
const KEY_RADIUS = 6.5;
const HIT_MS = 1000;

interface KeyDef { x: number; z: number; note: string; semi: number; color: number }

// A rectangular loop on flat farm ground east of the Bayline Ring: east along
// z=-271.4, south along x=1090.6, west along z=-192.6, then back north.
const KEYS: KeyDef[] = [
  { x: 1033, z: -271.4, note: 'C', semi: 0, color: 0xff3b30 },
  { x: 1056, z: -271.4, note: 'D', semi: 2, color: 0xff9500 },
  { x: 1079, z: -271.4, note: 'E', semi: 4, color: 0xffd23f },
  { x: 1090.6, z: -248, note: 'F', semi: 5, color: 0x3cdc5a },
  { x: 1090.6, z: -216, note: 'G', semi: 7, color: 0x35e0ff },
  { x: 1079, z: -192.6, note: 'A', semi: 9, color: 0x5a7dff },
  { x: 1056, z: -192.6, note: 'G', semi: 7, color: 0x35e0ff },
  { x: 1033, z: -192.6, note: 'F', semi: 5, color: 0x3cdc5a },
];

const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(3.2, 1, 3.2);
const _v = new THREE.Vector3();
const _col = new THREE.Color();

export class WheelNotes implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private keys!: InstBatch;
  private keyDirty = true;
  private car: Vehicle | null = null;
  private fallbackCar: THREE.Group | null = null;
  private carRespawnT = 0;
  private keyY: number[] = [];

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private active = false;
  private nextIdx = 0;
  private combo = 0;
  private bestCombo = 0;
  private wrongs = 0;
  private remaining = TUNE_SECONDS;
  private checkAcc = 0;
  private wrongCooldown = 0;
  private hitFlash = -1;
  private flashT = 0;
  private lastCheckX = 0;
  private lastCheckZ = 0;

  constructor(private game: Game) {
    (game as any).wheelNotes = this;
    this.group.name = 'wheel-notes';
    game.gfx.scene.add(this.group);
    this.build();
    this.makeHud();
    this.spawnPianoCar();
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    props.add(this.group, 'stage', { x: 1042, z: -284, rotY: 0, text: 'WHEEL NOTES', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX, y: this.gy(CX, -287) + 4.2, z: -287, text: 'NOTES', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: 1069, z: -285 });
    props.add(this.group, 'stall', { x: 1065, z: -283.5, rotY: -0.3, text: 'PIANO KEYS', color: 0xffd23f });
    props.add(this.group, 'crates', { x: 1073, z: -285.5, rotY: 0.35 });
    this.keyY = KEYS.map((k) => this.gy(k.x, k.z));
    this.keys = inst.batch('disc', KEYS.length, { owner: this.group });
    this.refreshKeys();
  }

  private makeHud() {
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private spawnPianoCar() {
    try {
      if (typeof this.game.spawnVehicle !== 'function') throw new Error('no spawnVehicle');
      const v = this.game.spawnVehicle('sports', new THREE.Vector3(CX, this.gy(CX, -271.4) + 0.9, -271.4), Math.PI / 2, 0x35e0ff);
      v.input.handbrake = true;
      v.driver = null;
      this.car = v;
      this.fallbackCar = null;
      return;
    } catch { /* procedural piano car below */ }
    this.car = null;
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(2, 0.7, 4.4), mats.std({ color: 0x2fd8ff, roughness: 0.35, metalness: 0.5, emissive: 0x0a5a77, emissiveIntensity: 0.8 }));
    body.position.y = 0.6;
    const keys = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.14, 4.5), mats.basic({ color: 0xffffff }));
    keys.position.y = 1.02;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.6, 2.2), mats.basic({ color: 0x0a1a2a }));
    cabin.position.set(0, 1.2, -0.3);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.1, 4.5), mats.basic({ color: 0xffd23f }));
    stripe.position.y = 0.5;
    g.add(body, keys, cabin, stripe);
    g.position.set(CX, this.gy(CX, -271.4), -271.4);
    g.rotation.y = Math.PI / 2;
    g.name = 'piano-car-fallback';
    this.group.add(g);
    this.fallbackCar = g;
  }

  private refreshKeys() {
    if (!this.keys) return;
    for (let i = 0; i < KEYS.length; i++) {
      _e.set(-Math.PI / 2, 0, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(KEYS[i].x, (this.keyY[i] ?? 0) + 0.06, KEYS[i].z), _q, _s);
      this.keys.setMatrixAt(i, _m);
      const hex = i === this.hitFlash ? 0xffffff : i < this.nextIdx ? 0x3cdc5a : this.active && i === this.nextIdx ? 0xffd23f : KEYS[i].color;
      this.keys.setColorAt(i, _col.setHex(hex));
    }
    this.keyDirty = false;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.nextIdx = 0;
    this.combo = 0;
    this.bestCombo = 0;
    this.wrongs = 0;
    this.remaining = TUNE_SECONDS;
    this.checkAcc = 0;
    this.wrongCooldown = 0;
    this.hitFlash = -1;
    this.lastCheckX = 0;
    this.lastCheckZ = 0;
    this.keyDirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'wheel-notes', text: 'Drive the melody across 8 piano keys' });
    this.game.hud.toast('WHEEL NOTES', 'Drive each glowing key in order. Wrong note costs 10 seconds.');
    this.game.hud.toast('MELODY', KEYS.map((k) => k.note).join(' - '));
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, rate: 0.8 });
    this.missionHud();
  }

  stop(won: boolean) {
    if (!this.active) return;
    this.active = false;
    if (won) this.game.bus.emit('mission', { kind: 'pass', id: 'wheel-notes' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'wheel-notes' });
    this.setHud('');
    this.keyDirty = true;
  }

  busy() { return this.active; }

  private missionHud() {
    if (!this.active) { this.setHud(''); return; }
    const next = this.nextIdx < KEYS.length ? KEYS[this.nextIdx].note : 'END';
    this.setHud(`WHEEL NOTES ${this.nextIdx}/8 - NEXT: ${next} - COMBO x${this.combo} - ${Math.max(0, Math.ceil(this.remaining))}s`);
  }

  private playNote(k: KeyDef) {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', {
      volume: 0.65, rate: 0.8 * Math.pow(2, k.semi / 12),
      position: new THREE.Vector3(k.x, this.gy(k.x, k.z) + 1, k.z),
    });
  }

  private wrongNote(k: KeyDef) {
    this.wrongs++;
    this.combo = 0;
    this.remaining = Math.max(0, this.remaining - 10);
    this.wrongCooldown = 2;
    this.game.hud.toast('WRONG NOTE', `That was ${k.note} - wanted ${KEYS[this.nextIdx].note}. -10 seconds`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.55 });
    this.keyDirty = true;
  }

  private finish() {
    const clean = this.wrongs === 0;
    const pay = clean ? PAY.gig : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: 'wheel notes tune' });
    this.game.hud.toast(clean ? 'TUNE BANKED' : 'MELODY DONE', `All 8 keys - +${pay} dollars${clean ? ' - clean!' : ' - had wrong notes'}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6 });
    this.stop(true);
  }

  // 1 Hz key check: nearest key inside the radius decides hit vs wrong.
  private checkKeys() {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    const p = v.position;
    if (p.x === this.lastCheckX && p.z === this.lastCheckZ) return;
    this.lastCheckX = p.x; this.lastCheckZ = p.z;
    let best = -1, bestD = KEY_RADIUS * KEY_RADIUS;
    for (let i = 0; i < KEYS.length; i++) {
      if (i < this.nextIdx) continue;
      const d = (p.x - KEYS[i].x) ** 2 + (p.z - KEYS[i].z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) return;
    if (best === this.nextIdx) {
      this.combo++;
      this.bestCombo = Math.max(this.bestCombo, this.combo);
      this.hitFlash = best;
      this.flashT = 0.4;
      this.playNote(KEYS[best]);
      this.nextIdx++;
      this.keyDirty = true;
      if (this.nextIdx >= KEYS.length) { this.finish(); return; }
    } else if (this.wrongCooldown <= 0) {
      this.wrongNote(KEYS[best]);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (this.keys) this.keys.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.flashT > 0) { this.flashT -= d; if (this.flashT <= 0) { this.hitFlash = -1; this.keyDirty = true; } }
    if (this.carRespawnT > 0) {
      this.carRespawnT -= d;
      if (this.carRespawnT <= 0 && (!this.car || this.car.destroyed)) this.spawnPianoCar();
    } else if (this.car && this.car.destroyed) {
      this.carRespawnT = 5;
    }
    if (this.active) {
      this.remaining -= d;
      this.wrongCooldown = Math.max(0, this.wrongCooldown - d);
      if (this.remaining <= 0) {
        this.game.hud.toast('OUT OF TIME', `You played ${this.nextIdx} of 8 notes`);
        this.stop(false);
      } else {
        this.checkAcc += d;
        if (this.checkAcc >= HIT_MS / 1000) { this.checkAcc = 0; this.checkKeys(); }
        if (this.active) this.missionHud();
      }
    } else {
      this.setHud('');
    }
    if (this.keyDirty) this.refreshKeys();
    if (this.active && this.nextIdx < KEYS.length) {
      this.blip.x = KEYS[this.nextIdx].x; this.blip.z = KEYS[this.nextIdx].z;
    } else { this.blip.x = CX; this.blip.z = CZ; }
    this.game.frameBlips.push(this.blip);
    const h = this.game.gfx.timeOfDay;
    if (!this.active && h >= 15 && h < 21 && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'wheel-notes-start', x: CX, y: this.gy(CX, CZ) + 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
          label: `Play Wheel Notes - up to ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      next: this.nextIdx,
      combo: this.combo,
      bestCombo: this.bestCombo,
      wrongs: this.wrongs,
      remaining: Math.round(this.remaining),
      hasCar: !!this.car && !this.car.destroyed,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.fallbackCar) {
      this.fallbackCar.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
      this.fallbackCar = null;
    }
    this.keys?.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).wheelNotes;
  }
}
