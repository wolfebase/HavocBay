/**
 * S4156 - Fortuna airfield tug race start: the flag only drops on the third breath.
 * Apron beside the Fortuna Loop at -450, 1982 (ground y 4). The fun is rhythm, not
 * a bell: marshals breathe in three beats and the flag lamp only drops on the third.
 * Tap (or E) on the third breath to launch both tugs; a launch on the wrong breath
 * costs 10 s. Six clean launches bank PAY.job. Tugs stay on the apron lanes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -450, CZ = 1982;
const GY = 4;
const NEAR = 300;
const OPEN_FROM = 9, OPEN_TO = 17;
const DURATION = 75;          // 60-90 s window
const GOAL = 6;               // clean launches to bank
const BREATH_LEN = 1.2;       // seconds per breath
const AUTO_EVERY = 360;       // 6 real minutes
const TUG_KIND = 'tractor' in VEHICLE_SPECS ? 'tractor' : ('van' in VEHICLE_SPECS ? 'van' : 'sedan');
const BREATH_COLORS = [0xd23c2a, 0xffb020, 0xffd23f]; // red, amber, gold = GO

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); n.deleteAttribute('uv'); return n; }
  g.deleteAttribute('uv'); return g;
};
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class FortunaTugRaceStart implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private base = GY;
  private tugs: Vehicle[] = [];
  private burstT: number[] = []; // seconds of throttle left per tug
  private breath = 0;            // 0, 1, 2
  private breathPhase = 0;       // seconds into current breath
  private cycleT = 0;
  private clean = 0;
  private wrong = 0;
  private timeLeft = 0;
  private nextAuto = 0;
  private acc10 = 0;
  private lastBreath = -1;
  private flagMat: THREE.MeshStandardMaterial | null = null;
  private flagMesh: THREE.Mesh | null = null;
  private marshal: CharacterModel | null = null;
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).fortunaTugRaceStart = this;
    this.group.name = 'fortuna-tug-race-start';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* fallback */ }
    this.nextAuto = this.game.time + 20; // first auto start soon, then every 6 real minutes
    this.buildGantry();
    this.buildFlagLamp();
    props.add(this.group, 'sign', { x: CX - 6, y: this.base, z: CZ + 11, rotY: Math.PI, text: 'TUG START', color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX - 10, y: this.base, z: CZ + 12, rotY: Math.PI / 2, color: 0xffd98a });
    props.add(this.group, 'cones', { x: CX + 14, y: this.base, z: CZ + 9, rotY: Math.PI / 2, color: 0xff8a1e });
    this.ring = inst.add('ring', { x: CX, y: this.base + 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    // one marshal ped at the gantry front, facing the launch lanes (east)
    try {
      this.marshal = new CharacterModel(MODELS.man);
      this.marshal.applyLook(randomLook('worker', false, () => 0.31));
      this.marshal.object.position.set(CX - 3, this.base, CZ + 3);
      this.marshal.object.rotation.y = Math.PI / 2;
      this.marshal.whenReady.then(() => { if (!this.disposed) this.marshal?.play('idle', 0); }).catch(() => {});
      this.group.add(this.marshal.object);
    } catch { this.marshal = null; }
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.gfx.scene.add(this.group);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  busy(): boolean { return this.active; }

  private buildGantry() {
    // one merged mesh: two stone posts, gold beam, hanging board, flag pole. Spans the two apron lanes.
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(0.7, 4.6, 0.7), CX - 1, this.base + 2.3, CZ - 7, 0, 0, 0, 0x9a958c),
      part(new THREE.BoxGeometry(0.7, 4.6, 0.7), CX - 1, this.base + 2.3, CZ + 7, 0, 0, 0, 0x9a958c),
      part(new THREE.BoxGeometry(0.5, 0.5, 14.6), CX - 1, this.base + 4.7, CZ, 0, 0, 0, 0xb85c2e),
      part(new THREE.BoxGeometry(0.25, 1.1, 4.6), CX - 1, this.base + 4.0, CZ, 0, 0, 0, 0xd8a03c),
      part(new THREE.BoxGeometry(0.1, 0.9, 1.6), CX - 1, this.base + 4.0, CZ - 1.2, 0, 0, 0, 0x2a6fa8),
      part(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 8), CX - 1, this.base + 6.0, CZ, 0, 0, 0, 0x6e6a60),
      part(new THREE.BoxGeometry(0.05, 1.2, 1.6), CX - 1, this.base + 6.6, CZ, 0, 0, 0, 0xffd23f),
      part(new THREE.BoxGeometry(1.2, 0.25, 1.2), CX - 1, this.base + 0.12, CZ - 7, 0, 0, 0, 0xb85c2e),
      part(new THREE.BoxGeometry(1.2, 0.25, 1.2), CX - 1, this.base + 0.12, CZ + 7, 0, 0, 0, 0xb85c2e),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildFlagLamp() {
    // the flag lamp: one unique emissive material, drops bright on the third breath
    this.flagMat = mats.unique({ color: 0x332200, emissive: 0xd23c2a, emissiveIntensity: 0.6 });
    this.flagMesh = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 0.25), this.flagMat);
    this.flagMesh.position.set(CX - 1, this.base + 4.0, CZ);
    this.flagMesh.castShadow = false;
    this.group.add(this.flagMesh);
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('TUG START CLOSED', 'Runs 09:00 to 17:00'); return; }
    this.spawnTugs();
    this.active = true;
    this.clean = 0; this.wrong = 0;
    this.timeLeft = DURATION;
    this.cycleT = 0; this.breath = 0; this.breathPhase = 0; this.lastBreath = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'fortuna-tug-start', text: 'Launch on the third breath' });
    this.game.hud.toast('TUG START', `Watch the breath - launch on the third, ${GOAL} clean pays ${PAY.job} dollars`);
    this.sound('confirmation_001.ogg');
  }

  stop() { this.finish(false, 'Start called off'); }

  private spawnTugs() {
    this.removeTugs();
    for (let i = 0; i < 2; i++) {
      try {
        const v = this.game.spawnVehicle(TUG_KIND, new THREE.Vector3(CX - 8, this.base + 1, CZ - 5 + i * 10), Math.PI / 2, i ? 0xffd23f : 0xff8a1e);
        v.input.handbrake = true;
        this.tugs.push(v); this.burstT.push(0);
      } catch { /* no tug this start */ }
    }
  }

  private removeTugs() {
    for (const c of this.tugs) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.tugs.length = 0; this.burstT.length = 0;
  }

  private launch() {
    if (!this.active || this.disposed) return;
    if (this.breath === 2) {
      this.clean++;
      for (let i = 0; i < this.tugs.length; i++) {
        const v = this.tugs[i];
        if (!v || v.destroyed) continue;
        v.input.handbrake = false; v.input.throttle = 1; this.burstT[i] = 1.6;
      }
      this.sound('bong_001.ogg', 0.6);
      if (this.clean >= GOAL) this.finish(true, '');
      else this.game.hud.toast(`CLEAN ${this.clean}/${GOAL}`, 'On the third breath - keep the rhythm');
    } else {
      this.wrong++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('WRONG BREATH', `That was breath ${this.breath + 1} of 3 -${10} s`);
      this.sound('error_004.ogg', 0.6);
      if (this.timeLeft <= 0) this.finish(false, 'Time ran out');
    }
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'fortuna-tug-start' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'fortuna tug start' });
      this.game.hud.toast('START BANKED', `+${PAY.job} dollars - six clean launches`);
      this.sound('bong_001.ogg', 0.7);
    } else if (why) this.game.hud.toast('START ENDED', why);
    this.setHud('');
    this.removeTugs();
  }

  private sound(name: string, vol = 0.5) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: vol, position: _v.set(CX, this.base + 1, CZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private tickBreath(d: number) {
    this.cycleT += d;
    this.breath = Math.floor(this.cycleT / BREATH_LEN) % 3;
    this.breathPhase = this.cycleT % BREATH_LEN;
    if (this.breath !== this.lastBreath) {
      this.lastBreath = this.breath;
      if (this.flagMat) {
        this.flagMat.emissive.setHex(BREATH_COLORS[this.breath]);
        this.flagMat.emissiveIntensity = this.breath === 2 ? 2.2 : 0.7;
      }
      if (this.flagMesh) this.flagMesh.position.y = this.base + (this.breath === 2 ? 4.35 : 4.0);
      this.ring.setColor(BREATH_COLORS[this.breath]);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    // auto-start on the 6-minute clock while open
    if (!this.active && this.open() && this.game.time >= this.nextAuto) this.start();
    // 10 Hz logic while live only
    if (this.active) {
      this.acc10 += d;
      if (this.acc10 >= 0.1) {
        const steps = Math.floor(this.acc10 / 0.1); this.acc10 -= steps * 0.1;
        for (let i = 0; i < steps; i++) this.tickBreath(0.1);
        this.timeLeft -= steps * 0.1;
        if (this.timeLeft <= 0) { this.finish(false, 'Time ran out'); return; }
      }
      // tug launch bursts
      for (let i = 0; i < this.tugs.length; i++) {
        const v = this.tugs[i];
        if (!v || v.destroyed) continue;
        if (this.burstT[i] > 0) {
          this.burstT[i] -= d;
          if (this.burstT[i] <= 0) { v.input.throttle = 0; v.input.handbrake = true; }
        }
      }
      const p = this.game.player.position;
      const nearStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
      if (!this.game.dead && nearStart) {
        (this.game as any).interact?.offer({
          id: 'fortuna-tug-launch', x: CX, y: this.base + 1, z: CZ, r: 10, priority: 3,
          label: this.breath === 2 ? 'LAUNCH - third breath!' : `LAUNCH - wait for breath 3 (${this.clean}/${GOAL})`,
          act: () => this.launch(),
        });
      }
      const breathName = ['first', 'second', 'THIRD'][this.breath];
      this.setHud(`TUG START ${this.clean}/${GOAL} clean - ${Math.max(0, Math.ceil(this.timeLeft))}s - breath: ${breathName}`);
      if (this.open()) this.game.frameBlips.push(this.blip);
    } else if (this.open()) {
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'fortuna-tug-join', x: CX, y: this.base + 1, z: CZ, r: 10, priority: 3,
          label: `Join the tug start - ${GOAL} clean launches pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`TUG START - join: launch on the third breath - ${PAY.job} dollars`);
      } else this.setHud('');
      this.game.frameBlips.push(this.blip);
    } else this.setHud('');
    if (this.marshal && dx * dx + dz * dz < 120 * 120) this.marshal.update(d);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, breath: this.breath, clean: this.clean, wrong: this.wrong, timeLeft: Math.round(Math.max(0, this.timeLeft)), open: this.open(), tugs: this.tugs.length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeTugs();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    if (this.flagMat) this.flagMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).fortunaTugRaceStart;
  }
}
const _v = new THREE.Vector3();
