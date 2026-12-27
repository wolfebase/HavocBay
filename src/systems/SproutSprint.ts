// clearing: 24
/**
 * Sprout Sprint - water it, steal it before it sets.
 * A sprout only grows when watered on the beat (the ring flashes green);
 * at full bloom it pays, but it sets within seconds and a set sprout costs
 * money to steal. A/D picks a bed, hold E waters on the beat or steals a
 * bloom. 4 steals pays PAY.job, 4 clean steals (no set sprout) pays PAY.score.
 * Open 09:00-18:00, entry PAY.petty, 4 minutes per run.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -267, CZ = -1390, NEAR = 300;
const RUN_TIME = 240;
const BEAT = 1.4;               // seconds between beats
const BEAT_WIN = 0.34;          // seconds either side of a beat that counts
const BLOOM_TIME = 7;           // seconds a bloom stays stealable
const HOLD_S = 0.35;
const BED_X = [-10, -5, 0, 5, 10];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx || ry || rz) g.rotateX(rx), g.rotateY(ry), g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

export class SproutSprint implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private frontRing!: InstHandle;
  private beds!: InstBatch;       // raised beds, one batch
  private sprouts!: InstBatch;    // stems, one batch
  private blooms!: InstBatch;    // flower heads, one batch
  private rings: (ReturnType<typeof inst.add> | null)[] = [null, null, null, null, null];
  private gardeners: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 43.3;
  private active = false;
  private timeLeft = RUN_TIME;
  private sel = 0;
  private steals = 0;
  private setSteals = 0;
  private growth = [0.3, 0.6, 0.2, 0.8, 0.45];   // idle display values
  private stage: number[] = [0, 0, 0, 0, 0];     // 0 seed, 1 growing, 2 bloom, 3 set
  private bloomT = [0, 0, 0, 0, 0];
  private dirty = [true, true, true, true, true];
  private lastBeatOn = false;
  private lastSel = -1;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).sproutSprint = this;
    this.group.name = 'sprout-sprint';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.group.position.set(CX, this.gy, CZ);
    this.liveGroup.name = 'sprout-sprint-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.beds = inst.batch('box', 5, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(2.4, 0.5, 1.7), color: 0x7a4a26 });
    this.sprouts = inst.batch('cone', 5, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.35, 1, 0.35), color: 0x3fae4a });
    this.blooms = inst.batch('sphere', 5, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45), color: 0xff6fb0 });
    for (let i = 0; i < 5; i++) {
      _m.compose(_p.set(BED_X[i], 0.25, 0), _q.identity(), _s.set(1, 1, 1));
      this.beds.setMatrixAt(i, _m);
      this.rings[i] = inst.add('ring', { x: CX + BED_X[i], y: this.gy + 0.08, z: CZ, scale: 1.8, color: 0x9aa88f, owner: this.liveGroup });
      this.refreshBed(i);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'sproutsprint', name: 'SPROUT SPRINT', glyph: 'S', bg: '#2f7a3d',
      rows: () => [
        { t: 'Sprout Sprint', s: this.active ? `${this.steals}/4 steals - ${Math.ceil(this.timeLeft)}s` : this.open() ? `Open 09:00-18:00 - entry ${PAY.petty} dollars` : 'Closed - opens 09:00', c: '#ffd23f' },
        { t: 'Start a run', s: `${PAY.petty} dollars entry`, act: () => this.tryStart(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  busy(): boolean { return this.active; }
  private onBeat(): boolean {
    const ph = (this.game.time % BEAT) / BEAT;
    return ph * BEAT <= BEAT_WIN || (1 - ph) * BEAT <= BEAT_WIN;
  }

  private build() {
    // At rest: only the SPROUT sign and a 2.5 m ring at the plot centre (4 m clear of the beds).
    props.add(this.group, 'sign', { x: -16, z: -14, rotY: 0.3, text: 'SPROUT', color: 0x2f8f5b });
    this.frontRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    // Soil strip under the beds, stone path from the stall, edging - two merged meshes.
    const earth: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(24, 0.14, 3.6), 0, 0.07, 0),
      part(new THREE.BoxGeometry(2.2, 0.1, 16), -12, 0.05, 5),
      part(new THREE.BoxGeometry(14, 0.1, 2.2), -7, 0.05, 8.5),
    ];
    for (let i = 0; i < 6; i++) earth.push(part(new THREE.BoxGeometry(0.5, 0.18, 0.5), -11 + i * 4.4, 0.09, 1.9));
    const earthMesh = merged(earth, mats.std({ color: 0x5a4630, roughness: 0.95 })); if (earthMesh) this.liveGroup.add(earthMesh);
    const stones: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 12; i++) stones.push(part(new THREE.BoxGeometry(1.6, 0.08, 1.4), -12.5 + (i % 2) * 0.4, 0.11, 3.5 + Math.floor(i / 2) * 2.4, 0, (i % 3 - 1) * 0.06));
    const stoneMesh = merged(stones, mats.look('concrete')); if (stoneMesh) this.liveGroup.add(stoneMesh);
    // Dressing: stall, lamp, floodlight, cart, crates - all clear of the road lines.
    props.add(this.liveGroup, 'stall', { x: -14, z: 10, rotY: 0.5, text: 'SPROUT\nSPRINT', color: 0x2f8f5b });
    props.add(this.liveGroup, 'lamp', { x: 12, z: -12 });
    props.add(this.liveGroup, 'floodlight', { x: -12, z: -12, rotY: 0.6 });
    props.add(this.liveGroup, 'cart', { x: 14, z: -10, rotY: -0.4, color: 0x2f8f5b });
    props.add(this.liveGroup, 'crates', { x: -12, z: 12, color: 0x8a6a40 });
    // Four gardeners tending the beds.
    for (let i = 0; i < 4; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('worker', i % 2 === 1, () => 0.15 + i * 0.13));
        m.object.position.set(BED_X[i] - 2, 0, i % 2 ? 4.5 : -4.5);
        m.object.rotation.y = i % 2 ? Math.PI : 0;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
          this.liveGroup.add(m.object);
          this.gardeners.push(m);
      } catch { /* place still stands without people */ }
    }
  }

  private refreshBed(i: number) {
    const g = Math.max(0.04, this.growth[i]);
    const stem = 0.3 + g * 1.15;
    _q.identity();
    _m.compose(_p.set(BED_X[i], 0.5, 0), _q, _s.set(1, stem, 1));
    this.sprouts.setMatrixAt(i, _m);
    this.sprouts.setColorAt(i, _col.setHex(this.stage[i] === 3 ? 0x9a8a5a : 0x3fae4a));
    _m.compose(_p.set(BED_X[i], 0.5 + stem + 0.22, 0), _q, _s.set(1, 1, 1));
    this.blooms.setMatrixAt(i, _m);
    this.blooms.setColorAt(i, _col.setHex(this.stage[i] === 2 ? 0xff6fb0 : 0x9a8a5a));
    this.blooms.handles[i].setVisible(this.stage[i] === 2);
    const ring = this.rings[i];
    if (ring) ring.setColor(this.stage[i] === 2 ? 0xff6fb0 : this.stage[i] === 3 ? 0xb08a4a : this.stage[i] === 1 ? 0x3cdc5a : 0x9aa88f);
    this.dirty[i] = false;
  }

  start() { this.tryStart(false); }          // on-air test calls this with no arguments
  private tryStart(chargeIt: boolean) {
    if (this.active || this.disposed) return;
    if (chargeIt) {
      if (!this.open()) { this.game.hud.toast('SPROUT SPRINT CLOSED', 'Opens 09:00 - come back in the day'); return; }
      if (!charge(this.game, PAY.petty, 'sprout sprint entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    }
    this.active = true; this.liveGroup.visible = true; this.timeLeft = RUN_TIME; this.sel = 0; this.steals = 0; this.setSteals = 0;
    for (let i = 0; i < 5; i++) { this.growth[i] = 0; this.stage[i] = 0; this.bloomT[i] = 0; this.dirty[i] = true; }
    this.game.bus.emit('mission', { kind: 'start', id: 'sprout-sprint', text: 'Water sprouts on the beat, steal them at full bloom' });
    this.game.hud.toast('SPROUT SPRINT', `A/D pick a bed, hold E on the beat - ${RUN_TIME / 60} minutes`);
    this.audio('bong_001.ogg', 0.4);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.liveGroup.visible = false;
    for (let i = 0; i < 5; i++) this.dirty[i] = true;
    this.setHud('');
  }

  private audio(file: string, volume: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume, position: _p.set(CX, this.gy + 2, CZ) }); } catch { /* no audio */ }
  }

  private doWater(i: number) {
    if (!this.active || this.stage[i] === 3 || this.stage[i] === 2) return;
    if (!this.onBeat()) {
      this.game.hud.toast('OFF BEAT', 'Wait for the ring to flash green');
      this.audio('error_002.ogg', 0.35);
      return;
    }
    this.growth[i] = Math.min(1, this.growth[i] + 0.25);
    this.stage[i] = this.growth[i] >= 1 ? 2 : 1;
    if (this.stage[i] === 2) {
      this.bloomT[i] = BLOOM_TIME;
      this.game.hud.toast(`BLOOM! BED ${i + 1}`, 'Steal it before it sets');
      this.audio('bong_001.ogg', 0.5);
    } else {
      this.game.hud.toast(`WATERED BED ${i + 1}`, `${Math.round(this.growth[i] * 100)}% grown - water on the beat again`);
      this.audio('click_001.ogg', 0.35);
    }
    this.dirty[i] = true;
  }

  private doSteal(i: number) {
    if (!this.active) return;
    const set = this.stage[i] === 3;
    if (this.stage[i] !== 2 && !set) return;
    this.steals++;
    if (set) {
      this.setSteals++;
      const lost = takeUpTo(this.game, PAY.petty, 'set sprout steal');
      this.game.hud.toast('SET SPROUT', lost > 0 ? `-${lost} dollars - it had hardened` : 'It had hardened');
      this.game.bus.emit('crime', { kind: 'sprout-theft', heat: 35, position: _p.set(CX + BED_X[i], this.gy + 1, CZ) });
      this.audio('error_002.ogg', 0.45);
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bloom steal' });
      this.game.hud.toast(`BLOOM STOLEN ${this.steals}/4`, `+${PAY.petty} dollars`);
      this.game.bus.emit('crime', { kind: 'sprout-theft', heat: 20, position: _p.set(CX + BED_X[i], this.gy + 1, CZ) });
      this.audio('bong_001.ogg', 0.5);
    }
    this.growth[i] = 0; this.stage[i] = 0; this.bloomT[i] = 0; this.dirty[i] = true;
    if (this.steals >= 4) this.finish();
  }

  private finish() {
    const perfect = this.setSteals === 0;
    const pay = perfect ? PAY.score : PAY.job;
    this.active = false;
    this.liveGroup.visible = false;
    this.game.bus.emit('cash', { amount: pay, reason: 'sprout sprint run' });
    this.game.hud.toast(perfect ? 'PERFECT HARVEST!' : 'RUN DONE!', `4 steals - +${pay} dollars`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'sprout-sprint' });
    for (let i = 0; i < 5; i++) this.dirty[i] = true;
    this.setHud('');
  }

  private stepRun(d: number) {
    if (this.game.input.pressed('KeyA')) { this.sel = (this.sel + 4) % 5; this.dirty[this.sel] = true; }
    if (this.game.input.pressed('KeyD')) { this.sel = (this.sel + 1) % 5; this.dirty[this.sel] = true; }
    this.timeLeft -= d;
    for (let i = 0; i < 5; i++) {
      if (this.stage[i] === 2 && (this.bloomT[i] -= d) <= 0) {
        this.stage[i] = 3; this.dirty[i] = true;
        this.game.hud.toast(`BED ${i + 1} SET`, 'Too slow - a set sprout costs money');
      }
    }
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', `${this.steals}/4 steals`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'sprout-sprint' });
      this.stop();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.active) this.stepRun(d);
    for (let i = 0; i < 5; i++) if (this.dirty[i]) this.refreshBed(i);
    // Selected bed ring pulses; green only on the beat, pink while it blooms.
    const ring = this.rings[this.sel];
    if (ring) {
      const beat = this.active && this.onBeat();
      const scale = this.active ? 1.8 + Math.sin(this.game.time * 6) * 0.25 + (beat ? 0.5 : 0) : 1.8;
      ring.set(CX + BED_X[this.sel], this.gy + 0.08, CZ, scale);
      if (beat !== this.lastBeatOn || this.sel !== this.lastSel) {
        this.lastBeatOn = beat; this.lastSel = this.sel;
        if (this.stage[this.sel] === 2) ring.setColor(0xff6fb0);
        else if (this.stage[this.sel] === 3) ring.setColor(0xb08a4a);
        else ring.setColor(beat ? 0x3cdc5a : 0xffd23f);
      }
    }
    if (dx * dx + dz * dz < 14400) for (const g of this.gardeners) g.update(d);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.dead && !this.game.player.vehicle) {
      if (!this.active && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 42) {
        (this.game as any).interact?.offer({
          id: 'sprout-sprint-entry', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 3,
          label: `Sprout Sprint - ${PAY.petty} dollars entry`,
          act: () => this.tryStart(true),
        });
      } else if (this.active) {
        const bx = CX + BED_X[this.sel];
        if ((p.x - bx) ** 2 + (p.z - CZ) ** 2 < 12.25) {
          const label = this.stage[this.sel] === 2 ? `Steal bloom bed ${this.sel + 1} - +${PAY.petty}` :
            this.stage[this.sel] === 3 ? `Steal set sprout bed ${this.sel + 1} - costs ${PAY.petty}` :
            `Water bed ${this.sel + 1} on the beat`;
          (this.game as any).interact?.offer({
            id: 'sprout-sprint-bed', x: bx, y: this.gy + 1, z: CZ, r: 3.5, priority: 4, hold: HOLD_S, label,
            act: () => { if (this.stage[this.sel] === 2 || this.stage[this.sel] === 3) this.doSteal(this.sel); else this.doWater(this.sel); },
          });
        }
      }
    }
    if (this.active) {
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const state = this.stage[this.sel] === 2 ? 'BLOOM - steal it!' : this.stage[this.sel] === 3 ? 'SET - costs money' : this.onBeat() ? 'BEAT - hold E!' : 'Wait for the beat';
      this.setHud(`BED ${this.sel + 1}/5 ${state} - ${this.steals}/4 steals - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left`);
    } else this.setHud('');
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, sel: this.sel, steals: this.steals, setSteals: this.setSteals,
      stages: [...this.stage], blooms: this.stage.filter((s) => s === 2).length,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open(), gy: this.gy,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.beds?.dispose(); this.sprouts?.dispose(); this.blooms?.dispose();
    this.frontRing?.remove();
    for (const r of this.rings) r?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !(m.geometry.userData as { shared?: boolean }).shared) m.geometry.dispose(); });
    delete (this.game as any).sproutSprint;
  }
}
