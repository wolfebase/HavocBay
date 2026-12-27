/**
 * S1191 - Semaphore Relay Race: flag the line, beat the clock.
 * A local 4-tower semaphore line at (41, -369) - the world chain in
 * src/world/SemaphoreRelay.ts sits ~1800 m north (Fort Esperanza, bridge,
 * lighthouse, pier, city hall) and exposes no positions, so this race
 * falls back to its own merged tower kit on the anchor line.
 * 10:00-17:00, on foot: start from tower 1, run the 4 towers in order and
 * hold to signal 1.5 s at each for PAY.petty (double if the leg took
 * under 40 s). A gust every 25 s scrambles the flags - signalling mid-gust
 * costs 10 s - and a rival relay ped runs the same line; being overtaken
 * on a tower costs 10 s. Finish all 4 inside 4 minutes for PAY.score.
 * One merged kit, one rival ped, one blip, 1 Hz gust check.
 * Idle view: four slim grey-wood posts with cream and dark-red arms at x 41..47, z -369..-341;
 * entry ring, tower rings and beam show only during a race.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { Getaway } from './Getaway';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 41, CZ = -369;
const NEAR = 280;
const DURATION = 240;
const HOLD = 1.5;
const LEG_BONUS_SECS = 40;
const GUST_EVERY = 25;
const GUST_SECS = 4;
const PENALTY = 10;
const OPEN_H = 10, CLOSE_H = 17;
const RIVAL_SPEED = 4.6;
const RIVAL_SIGNAL = 1.2;

interface TowerDef { name: string; x: number; z: number; y: number }
const TOWERS: TowerDef[] = [
  { name: 'Pier Signal', x: CX, z: -369, y: 0 },
  { name: 'Market Signal', x: CX, z: -355, y: 0 },
  { name: 'Harbour Signal', x: CX, z: -341, y: 0 },
  { name: 'Fort Signal', x: 47, z: -353, y: 0 }, // alley 13.4 m from tower 3, 25 m clear of the z=-328 street (was on the road at -327)
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function push(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number) { parts.push(tint(flat(g), hex)); }
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) {
  const g = new THREE.BoxGeometry(sx, sy, sz); g.translate(x, y, z); push(parts, g, hex);
}
function cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8) {
  const g = new THREE.CylinderGeometry(r, r, h, seg); g.translate(x, y, z); push(parts, g, hex);
}
function cone(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number) {
  const g = new THREE.ConeGeometry(r, h, 8); g.translate(x, y, z); push(parts, g, hex);
}
function armGeometry(shaftHex: number, flagHex: number): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const shaft = new THREE.BoxGeometry(3.2, 0.16, 0.12); shaft.translate(1.6, 0, 0); push(p, shaft, shaftHex);
  const pennant = new THREE.BoxGeometry(0.9, 0.55, 0.05); pennant.translate(2.9, -0.32, 0); push(p, pennant, flagHex);
  const tip = new THREE.SphereGeometry(0.14, 8, 6); tip.translate(3.25, 0, 0); push(p, tip, shaftHex);
  return mergeGeometries(p, false)!;
}

export class SemaphoreRelayRace implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private armsCream: THREE.InstancedMesh | null = null;
  private armsRed: THREE.InstancedMesh | null = null;
  private armGeoCream: THREE.BufferGeometry | null = null;
  private armGeoRed: THREE.BufferGeometry | null = null;
  private lamps: THREE.MeshStandardMaterial[] = [];
  private rings!: InstBatch;
  private entryRing!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private index = 0;
  private timeLeft = 0;
  private raceT = 0;
  private legStart = 0;
  private wins = 0;
  private gustUntil = -1;
  private nextGustIn = GUST_EVERY;
  private acc1 = 0;
  private rival: CharacterModel | null = null;
  private rivalIdx = 0;
  private rivalSignalT = 0;
  private overtaken: boolean[] = [];
  private armPitch: number[][] = [];
  private armDirty = true;
  private lampState = '';
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[93, -451, "the baker's cellar"], [153, -382, "the tailor's hatch"]], 90, 'decoded message');
    (game as any).semaphoreRelayRace = this;
    this.group.name = 'semaphore-relay-race';
    this.game.gfx.scene.add(this.group);
    for (const t of TOWERS) t.y = this.ground(t.x, t.z);
    this.armPitch = TOWERS.map((_, i) => [0.5 + i * 0.3, -0.5 - i * 0.2]);
    this.build();
    this.rings = inst.batch('ring', TOWERS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4) });
    TOWERS.forEach((t, i) => { this._m.makeTranslation(t.x, 0.06, t.z); this.rings.setMatrixAt(i, this._m); this.rings.setColorAt(i, this._c.setHex(0x8a8f96)); });
    this.rings.visible = false;
    this.entryRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.8, color: 0xffd23f, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.5, sy: 9, sz: 0.5, color: 0xffd23f, owner: this.group, visible: false });
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'Wiped out'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'semaphore-relay-race', name: 'SEMAPHORE RACE', glyph: 'S', bg: '#8a5a1f',
        rows: () => [
          { t: 'Semaphore Relay Race', s: this.active ? `Tower ${this.index + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `10:00-17:00 - 4 towers, finish pays ${PAY.score} dollars`, c: '#ffd23f' },
          { t: 'Start the relay', s: this.active ? 'Race live' : `Entry at ${CX}, ${CZ} - each tower ${PAY.petty} dollars`, act: () => this.startRace() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private gusting(): boolean { return this.game.time < this.gustUntil; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (const t of TOWERS) {
      box(parts, t.x, t.y + 3.7, t.z, 0.3, 7.4, 0.3, 0x8a8378); // one grey-wood post
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0 }));
      mesh.name = 'semaphore-race-posts'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.armGeoCream = armGeometry(0xe6dcc3, 0x8a2320);
    this.armGeoRed = armGeometry(0x8a2320, 0xe6dcc3);
    const armMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0 });
    this.armsCream = new THREE.InstancedMesh(this.armGeoCream, armMat, TOWERS.length);
    this.armsCream.name = 'semaphore-race-arms-cream'; this.armsCream.castShadow = false;
    this.armsCream.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.armsRed = new THREE.InstancedMesh(this.armGeoRed, armMat, TOWERS.length);
    this.armsRed.name = 'semaphore-race-arms-red'; this.armsRed.castShadow = false;
    this.armsRed.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.armsCream, this.armsRed);
    for (const t of TOWERS) {
      const lamp = mats.unique({ color: 0x222222, emissive: 0x8a8f96, emissiveIntensity: 0.6, roughness: 0.4 });
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), lamp);
      m.position.set(t.x, t.y + 7.7, t.z); m.castShadow = false;
      this.group.add(m); this.lamps.push(lamp);
    }
    this.refreshArms();
  }

  private refreshArms() {
    if (!this.armsCream || !this.armsRed) return;
    TOWERS.forEach((t, i) => {
      for (let a = 0; a < 2; a++) {
        this._e.set(this.armPitch[i][a], Math.PI / 2, 0);
        this._q.setFromEuler(this._e);
        this._p.set(t.x + (a === 0 ? 0 : 0.05), t.y + 7.2, t.z + (a === 0 ? 0.05 : 0));
        this._m.compose(this._p, this._q, this._s);
        (a === 0 ? this.armsCream : this.armsRed)!.setMatrixAt(i, this._m);
      }
    });
    this.armsCream.instanceMatrix.needsUpdate = true;
    this.armsRed.instanceMatrix.needsUpdate = true;
  }

  private refreshLampsAndRings() {
    const key = `${this.index}|${this.gusting()}|${this.active}`;
    if (key === this.lampState) return;
    this.lampState = key;
    TOWERS.forEach((_, i) => {
      const lamp = this.lamps[i]; if (!lamp) return;
      if (this.gusting()) { lamp.emissive.setHex(0xff3333); lamp.emissiveIntensity = 1.4; }
      else if (!this.active) { lamp.emissive.setHex(0x8a8f96); lamp.emissiveIntensity = 0.6; }
      else if (i < this.index) { lamp.emissive.setHex(0x3cdc5a); lamp.emissiveIntensity = 1.2; }
      else if (i === this.index) { lamp.emissive.setHex(0xffd23f); lamp.emissiveIntensity = 1.6; }
      else { lamp.emissive.setHex(0x3a4a6a); lamp.emissiveIntensity = 0.8; }
    });
    if (this.active) {
      for (let i = 0; i < TOWERS.length; i++) {
        const hex = this.gusting() ? 0xff4444 : i < this.index ? 0x3cdc5a : i === this.index ? 0xffd23f : 0x8a8f96;
        this.rings.setColorAt(i, this._c.setHex(hex));
      }
      this.rings.instanceColor!.needsUpdate = true;
    }
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-semaphore-relay-race') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-semaphore-relay-race', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }
  private sound(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ } }

  private startRace() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('SEMAPHORE RACE CLOSED', `Relays run ${OPEN_H}:00-${CLOSE_H}:00 - come back then`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 6) { this.game.hud.toast('SEMAPHORE RACE', 'Go to the first tower first'); return; }
    this.active = true; this.index = 0; this.timeLeft = DURATION; this.raceT = 0; this.legStart = 0;
    this.nextGustIn = GUST_EVERY; this.gustUntil = -1;
    this.overtaken = TOWERS.map(() => false);
    this.rivalIdx = 0; this.rivalSignalT = 0;
    this.rings.visible = true;
    this.entryRing.setVisible(true);
    this.spawnRival();
    this.showCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'semaphore-relay-race', text: 'Signal 4 towers in 4 minutes, then get away' });
    this.game.hud.toast('RELAY START', `4 towers, 4 minutes - finish pays ${PAY.score} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg');
  }

  private showCurrent() {
    const t = TOWERS[this.index]; if (!t) return;
    this.blip.x = t.x; this.blip.z = t.z; this.blip.color = '#ffd23f'; this.blip.size = 9;
    this.beam.set(t.x, 0, t.z, 1); this.beam.setVisible(true);
    this.lampState = ''; this.refreshLampsAndRings();
  }

  private spawnRival() {
    if (this.rival) return;
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('worker', false, () => 0.41)); } catch { /* default look */ }
    const t = TOWERS[0];
    m.object.position.set(t.x + 3.2, t.y, t.z);
    m.object.rotation.y = Math.PI;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('run', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.rival = m;
  }

  private removeRival() {
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
  }

  private signalCurrent() {
    if (!this.active || this.index >= TOWERS.length) return;
    const leg = this.raceT - this.legStart;
    const fast = leg < LEG_BONUS_SECS;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    if (this.gusting()) {
      this.timeLeft -= PENALTY;
      this.game.hud.toast('GUST SCRAMBLED THE FLAGS!', `Signal mid-gust costs ${PENALTY} s - +${pay} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    } else {
      this.game.hud.toast(`TOWER ${this.index + 1}/4 SIGNALLED`, `+${pay} dollars${fast ? ' - fast leg, double pay' : ''}`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'semaphore relay tower' });
    this.index++;
    if (this.index >= TOWERS.length) {
      if (!this.getaway.on) { this.entryRing.setVisible(false); this.beam.setVisible(false); this.setHud(''); this.getaway.start(() => this.finishRace(), () => this.endRun(false, 'The getaway failed')); }
      return;
    }
    this.legStart = this.raceT;
    this.armPitch[this.index - 1] = [0.15, 0.15]; this.armDirty = true;
    this.showCurrent();
  }

  private finishRace() {
    this.wins++; this.save();
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'semaphore relay complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'semaphore-relay-race', text: `All 4 towers signalled - +${PAY.score} dollars` });
    this.game.hud.toast('RELAY COMPLETE!', `All 4 towers - +${PAY.score} dollars - wins ${this.wins}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.endRun(true);
  }

  private endRun(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.beam.setVisible(false); this.rings.visible = false; this.entryRing.setVisible(false);
    this.removeRival();
    this.lampState = ''; this.refreshLampsAndRings();
    this.setHud('');
    if (!ok && why) this.game.hud.toast('RELAY OVER', why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'semaphore-relay-race', text: `Time up on tower ${this.index + 1}/4` });
    this.game.hud.toast('TIME UP', `Out of time on tower ${this.index + 1} of 4`);
    this.endRun(false);
  }

  private updateRival(dt: number) {
    const r = this.rival; if (!r) return;
    if (this.rivalSignalT > 0) {
      this.rivalSignalT -= dt;
      if (this.rivalSignalT <= 0) {
        this.rivalIdx++;
        if (this.rivalIdx < TOWERS.length && this.rivalIdx > this.index && !this.overtaken[this.rivalIdx - 1]) {
          this.overtaken[this.rivalIdx - 1] = true;
          this.timeLeft -= PENALTY;
          this.game.hud.toast('RIVAL OVERTAKES YOU!', `He signalled tower ${this.rivalIdx} first - ${PENALTY} s penalty`);
          this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
        }
        try { r.play('run', 0.1); } catch { /* clip optional */ }
      }
    } else if (this.rivalIdx < TOWERS.length) {
      const target = TOWERS[this.rivalIdx];
      const dz = target.z - r.object.position.z;
      const step = RIVAL_SPEED * dt;
      r.object.position.z += Math.sign(dz) * Math.min(step, Math.abs(dz));
      r.object.position.x = target.x + 3.2;
      r.object.rotation.y = dz >= 0 ? 0 : Math.PI;
      if (Math.abs(dz) <= step) { this.rivalSignalT = RIVAL_SIGNAL; try { r.play('idle', 0.1); } catch { /* clip optional */ } }
    }
    if (Math.hypot(this.game.gfx.camera.position.x - r.object.position.x, this.game.gfx.camera.position.z - r.object.position.z) < 120) {
      try { r.update(dt); } catch { /* not ready */ }
    }
  }

  private gustCheck1Hz() {
    if (this.gusting()) return;
    this.nextGustIn--;
    if (this.nextGustIn <= 0) {
      this.gustUntil = this.game.time + GUST_SECS;
      this.nextGustIn = GUST_EVERY;
      this.armPitch = TOWERS.map((_, i) => [(Math.sin(i * 12.9898 + this.raceT) * 0.5 + 0.5) * 1.4 - 0.7, (Math.cos(i * 78.233 + this.raceT) * 0.5 + 0.5) * 1.4 - 0.7]);
      this.armDirty = true;
      this.game.hud.toast('GUST!', 'Flags scrambled - signalling now costs 10 s');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
      this.lampState = ''; this.refreshLampsAndRings();
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (this.armDirty) { this.armDirty = false; this.refreshArms(); }
    if (!this.active) {
      this.entryRing.setVisible(false);
      this.refreshLampsAndRings();
      if (camNear && Math.hypot(cam.x - CX, cam.z - CZ) < 200) { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'semaphore-relay-race-entry', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
          label: this.open() ? `Start semaphore relay - 4 towers, then get away, finish pays ${PAY.score} dollars` : `Semaphore relay closed - opens ${OPEN_H}:00`,
          act: () => this.startRace(),
        });
      }
      this.setHud(camNear ? (this.open() ? `SEMAPHORE RELAY - 4 towers, each ${PAY.petty} dollars (fast leg double), finish ${PAY.score} dollars - wins ${this.wins}` : `SEMAPHORE RELAY CLOSED - opens ${OPEN_H}:00, closes ${CLOSE_H}:00`) : '');
      return;
    }
    this.entryRing.setVisible(false);
    if (this.game.player.vehicle) { this.endRun(false, 'You jumped in a vehicle - relay abandoned'); return; }
    this.timeLeft -= dt; this.raceT += dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    this.acc1 += dt;
    if (this.acc1 >= 1) { this.acc1 = 0; this.gustCheck1Hz(); }
    if (this.gusting()) this.lampState = '';
    this.refreshLampsAndRings();
    this.game.frameBlips.push(this.blip);
    const t = TOWERS[this.index];
    if (t && !this.game.dead && !this.game.player.vehicle && (p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 12.25) {
      (this.game as any).interact?.offer({
        id: `semaphore-relay-race-${this.index}`, x: t.x, y: 1, z: t.z, r: 3.5, priority: 5, hold: HOLD,
        label: `Hold to signal ${t.name} ${this.index + 1}/4 - +${PAY.petty} dollars${this.gusting() ? ' (GUST - costs 10 s!)' : ''}`,
        act: () => this.signalCurrent(),
      });
    }
    this.updateRival(dt);
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`${t ? t.name : ''} ${this.index + 1}/4 - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z))}m - rival tower ${Math.min(4, this.rivalIdx + 1)}/4${this.gusting() ? ' - GUST!' : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, index: this.index, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      rivalIdx: this.rivalIdx, gusting: this.gusting(), wins: this.wins, open: this.open() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  stop() {
    this.getaway.stop();
    if (this.active) this.endRun(false, 'Stopped');
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.removeRival();
    try { this.rings.dispose(); this.entryRing.remove(); this.beam.remove(); } catch { /* already gone */ }
    if (this.armsCream) { this.armsCream.geometry.dispose(); this.armsCream = null; }
    if (this.armsRed) { this.armsRed.geometry.dispose(); this.armsRed = null; }
    for (const l of this.lamps) l.dispose();
    this.lamps.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.armGeoCream && m.geometry !== this.armGeoRed) m.geometry.dispose(); });
    if (this.armGeoCream) this.armGeoCream.dispose();
    if (this.armGeoRed) this.armGeoRed.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).semaphoreRelayRace;
  }
}
