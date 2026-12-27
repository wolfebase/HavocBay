/**
 * S1119 - Underpass Flood Run: drive the dip, beat the water.
 * 15:00-22:00, dip centre (-82, 164); the run-only walls (x -99/-65,
 * z 109-181) cross the z = 164 street, so walls, colliders, hoops and
 * water live in one runGroup that exists only while a run is on. By day
 * only the start ring, a small warning sign and a pump stand on the
 * pavement corner (-71, 176); an interact.offer in your own car starts a
 * 4-minute run: 4 blipped underpass gates in order, each needs >10 m/s
 * (over 15 m/s pays double, wanted pays +25%), finishing pays PAY.heist.
 * The water rises 0.5 m every 30 s; a gate hit in deep water (1 m+) slows
 * you under 8 m/s and costs 10 s. Perf: one merged underpass kit, 4 instanced
 * hoops, one water plane, one blip; idle skips outside hours / on foot.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -82, CZ = 164; // dip centre (run only - the streets cross here)
const START_X = -71, START_Z = 176; // pavement corner: 11 m off x=-82, 12 m off z=164
const NEAR = 300;
const RUN_S = 240, COUNT = 4, RISE_S = 30, RISE_M = 0.5;
const MIN_SPEED = 10, FAST_SPEED = 15, DEEP_M = 1.0;
const GATES: { x: number; z: number }[] = [
  { x: -82, z: 164 }, { x: -88, z: 150 }, { x: -76, z: 136 }, { x: -82, z: 122 },
];
const KEY = 'havocbay-underpass-flood-run';

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class UnderpassFloodRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private dayGroup = new THREE.Group(); // sign + pump only, on the pavement
  private runGroup = new THREE.Group(); // walls, hoops, water: run only
  private cols: RAPIER.Collider[] = [];
  private gates: InstHandle[] = [];
  private startRing!: InstHandle;
  private water!: THREE.Mesh;
  private waterMat!: THREE.MeshBasicMaterial;
  private blip: Blip = { x: CX, z: CZ, color: '#38c8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = RUN_S;
  private elapsed = 0;
  private riseAcc = 0;
  private depth = 0;
  private slowWarnCd = 0;
  private wins = 0;
  private bestSpeed = 0;

  constructor(private game: Game) {
    (game as any).underpassFloodRun = this;
    this.group.name = 'underpass-flood-run';
    game.gfx.scene.add(this.group);
    this.runGroup.visible = false; // kit, gates and water stand in the lanes: run-only
    this.group.add(this.dayGroup);
    this.group.add(this.runGroup);
    this.buildDay();
    this.buildKit();
    this.buildWater();
    for (const g of GATES) this.gates.push(inst.add('hoopThick', { x: g.x, y: 2.3, z: g.z, scale: 4.6, color: 0x555a60, owner: this.runGroup, visible: false }));
    this.startRing = inst.add('ring', { x: START_X, y: 0.08, z: START_Z, scale: 4, color: 0x38c8ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down in the flood'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'flood', name: 'FLOOD RUN', glyph: 'F', bg: '#123a5c',
        rows: () => [
          { t: 'Underpass Flood Run', s: this.active ? `Gate ${this.idx + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left, water ${this.depth.toFixed(1)}m` : '15:00-22:00, drive 4 gates, finish pays heist', c: '#38c8ff' },
          { t: 'Start at the pavement sign', s: `${START_X}, ${START_Z} in your car - ${PAY.heist} dollars finish`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildDay() {
    // One small warning sign and one pump on the pavement; nothing in the lanes.
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(0.12, 2.4, 0.12), 0x6a4a28, START_X, 1.2, START_Z);
    part(parts, new THREE.BoxGeometry(2.2, 1.1, 0.1), 0xffd23f, START_X, 2.1, START_Z);
    part(parts, new THREE.BoxGeometry(1.9, 0.85, 0.06), 0x222831, START_X, 2.1, START_Z + 0.06);
    // pump: tank body, lid, outlet pipe, hose reel, base - 2 m east of the sign
    const px = START_X + 2.2;
    part(parts, new THREE.BoxGeometry(1.4, 0.9, 1.1), 0x3d444a, px, 0.45, START_Z);
    part(parts, new THREE.CylinderGeometry(0.5, 0.5, 1.1, 10), 0x2a6fd8, px, 1.45, START_Z);
    part(parts, new THREE.CylinderGeometry(0.54, 0.54, 0.12, 10), 0xffd23f, px, 2.04, START_Z);
    part(parts, new THREE.CylinderGeometry(0.08, 0.08, 1.1, 6), 0x8a5a3a, px + 0.6, 1.2, START_Z);
    part(parts, new THREE.CylinderGeometry(0.34, 0.34, 0.22, 10), 0xd83a2a, px - 0.9, 0.35, START_Z + 0.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.dayGroup.add(mesh);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // Two bridge decks + side walls + pillars forming the sunken dip.
    part(parts, new THREE.BoxGeometry(34, 1.2, 8), 0x6d7278, CX, 4.6, 178);
    part(parts, new THREE.BoxGeometry(34, 1.2, 8), 0x6d7278, CX, 4.6, 112);
    part(parts, new THREE.BoxGeometry(1.4, 5, 72), 0x8a5a3a, CX - 17, 2.5, 145);
    part(parts, new THREE.BoxGeometry(1.4, 5, 72), 0x8a5a3a, CX + 17, 2.5, 145);
    part(parts, new THREE.BoxGeometry(34, 0.5, 72), 0x3d444a, CX, -0.4, 145);
    for (let i = 0; i < 5; i++) {
      const z = 118 + i * 14;
      part(parts, new THREE.BoxGeometry(1.6, 4.6, 1.6), 0x555c64, CX - 15, 2.3, z);
      part(parts, new THREE.BoxGeometry(1.6, 4.6, 1.6), 0x555c64, CX + 15, 2.3, z);
      part(parts, new THREE.BoxGeometry(30, 0.8, 1.4), 0x7d838b, CX, 4.4, z);
    }
    for (let i = 0; i < 8; i++) {
      const x = CX - 14 + i * 4;
      part(parts, new THREE.BoxGeometry(0.9, 2.4, 0.9), 0x2a6fd8, x, 1.2, 122 + (i % 2) * 42);
    }
    for (let i = 0; i < 4; i++) part(parts, new THREE.BoxGeometry(3.2, 1, 0.3), 0xffd23f, GATES[i].x, 3.6, GATES[i].z + 2.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
  }

  private buildWater() {
    this.waterMat = mats.uniqueBasic({ color: 0x2a8fd8, transparent: true, opacity: 0.55 });
    const geo = new THREE.PlaneGeometry(32, 72);
    this.water = new THREE.Mesh(geo, this.waterMat);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.set(CX, -1.4, 145);
    this.water.castShadow = false; this.water.receiveShadow = false;
    this.water.visible = false;
    this.runGroup.add(this.water);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 15 && h < 22; }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private vehicleSpeed(): number { return Math.abs(this.game.player.vehicle?.speed ?? 0); }
  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem(KEY) ?? '{}').wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem(KEY, JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private addRunColliders() {
    if (this.cols.length) return;
    try {
      for (const x of [CX - 17, CX + 17]) {
        const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.7, 2.5, 36).setTranslation(x, 2.5, 145));
        if (c) this.cols.push(c);
      }
    } catch { /* world optional */ }
  }
  private removeRunColliders() {
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
  }

  private start() {
    if (this.active || !this.open() || this.game.dead) return;
    if (!this.game.player.vehicle) return; // on foot: skip, fall back to the dip
    this.active = true; this.idx = 0; this.timeLeft = RUN_S;
    this.elapsed = 0; this.riseAcc = 0; this.depth = 0; this.slowWarnCd = 0; this.bestSpeed = 0;
    this.runGroup.visible = true;
    this.addRunColliders();
    this.gates.forEach((g, i) => { g.setVisible(true); g.setColor(i === 0 ? 0x38c8ff : 0x555a60); });
    this.startRing.setVisible(false);
    this.water.visible = true; this.water.position.y = -0.4;
    this.game.bus.emit('mission', { kind: 'start', id: 'underpass-flood-run', text: 'Drive 4 underpass gates over 10 m/s before the water rises' });
    try { this.game.wanted?.addHeat(50); } catch { /* wanted optional */ }
    this.game.hud.toast('FLOOD RUN', `4 gates, over 10 m/s, ${RUN_S / 60} minutes - finish pays ${PAY.heist} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private slowVehicle() {
    const v = this.game.player.vehicle;
    if (!v) return;
    try {
      const lv = v.body.linvel();
      const sp = Math.hypot(lv.x, lv.z) || 1;
      const target = Math.min(sp, 7.5) / sp;
      v.body.setLinvel({ x: lv.x * target, y: lv.y, z: lv.z * target }, true);
    } catch { /* body optional */ }
    try { v.input.handbrake = false; } catch { /* input optional */ }
    this.game.shake = Math.max(this.game.shake, 0.35);
  }

  private hitGate() {
    const gate = GATES[this.idx];
    const speed = this.vehicleSpeed();
    this.bestSpeed = Math.max(this.bestSpeed, speed);
    let pay: number = PAY.petty;
    if (speed > FAST_SPEED) pay *= 2;
    const wanted = this.wantedLevel() > 0;
    if (wanted) pay = Math.round(pay * 1.25);
    const deep = this.depth >= DEEP_M;
    this.game.bus.emit('cash', { amount: pay, reason: 'underpass gate' });
    this.gates[this.idx]?.setColor(0x3cdc5a);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(gate.x, 2, gate.z) });
    if (deep) {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.slowVehicle();
      this.game.hud.toast(`GATE ${this.idx + 1} - DEEP WATER!`, `+${pay} dollars - slowed under 8 m/s, 10 seconds lost`);
    } else {
      this.game.hud.toast(`GATE ${this.idx + 1} CLEAR`, `+${pay} dollars at ${Math.round(speed)} m/s${speed > FAST_SPEED ? ' - double!' : ''}${wanted ? ' (wanted +25%)' : ''}`);
    }
    this.idx++;
    if (this.idx >= COUNT) { this.finish(); return; }
    this.gates[this.idx]?.setColor(0x38c8ff);
    this.blip.x = GATES[this.idx].x; this.blip.z = GATES[this.idx].z;
  }

  private finish() {
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'underpass flood run' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'underpass-flood-run' });
    try { this.game.wanted?.addHeat(-30); } catch { /* wanted optional */ }
    this.wins++; this.save();
    this.runGroup.visible = false;
    this.removeRunColliders();
    this.gates.forEach((g) => g.setVisible(false));
    this.water.visible = false;
    this.game.hud.toast('FLOOD RUN COMPLETE!', `All 4 gates beaten - +${PAY.heist} dollars (best speed ${Math.round(this.bestSpeed)} m/s)`);
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.removeRunColliders();
    this.gates.forEach((g) => g.setVisible(false));
    this.water.visible = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'underpass-flood-run' });
      this.game.hud.toast('RUN LOST', why);
    }
    this.setHud('');
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, gate: this.idx, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), depth: Math.round(this.depth * 10) / 10, speed: Math.round(this.vehicleSpeed() * 10) / 10, wins: this.wins, x: CX, z: CZ };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (this.active) { this.updateRun(dt); return; }
    this.water.visible = false;
    this.runGroup.visible = false;
    for (const g of this.gates) g.setVisible(false);
    this.startRing.set(START_X, 0.08, START_Z, 4 + Math.sin(this.game.time * 3) * 0.3);
    this.startRing.setColor(0x38c8ff);
    this.startRing.setVisible(this.open());
    if (this.open()) {
      this.blip.x = START_X; this.blip.z = START_Z;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && this.game.player.vehicle && (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'underpass-flood-start', x: START_X, y: 1, z: START_Z, r: 9, priority: 5, vehicleOk: true,
          label: `Start flood run - 4 gates, finish pays ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(`UNDERPASS FLOOD RUN - 4 gates over 10 m/s before the water rises - finish pays ${PAY.heist} dollars - ${this.wins} runs banked`);
    } else {
      this.setHud('UNDERPASS FLOOD RUN - 15:00-22:00 only, in your car at the pavement sign - 4 gates, finish pays ' + PAY.heist + ' dollars');
    }
  }

  private updateRun(dt: number) {
    const speed = this.vehicleSpeed();
    this.bestSpeed = Math.max(this.bestSpeed, speed);
    this.timeLeft -= dt; this.elapsed += dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the water won'); return; }
    if (this.game.dead) { this.end(false, 'You went down in the flood'); return; }
    if (!this.game.player.vehicle) { this.end(false, 'Left your car - the run needs a driver'); return; }
    this.riseAcc += dt;
    if (this.riseAcc >= RISE_S) {
      this.riseAcc -= RISE_S; this.depth = Math.round((this.depth + RISE_M) * 10) / 10;
      this.water.position.y = -0.4 + this.depth;
      this.game.hud.toast('WATER RISING', `Water is now ${this.depth.toFixed(1)} m deep - deep water slows you and costs 10 s`);
    }
    this.waterMat.opacity = 0.45 + Math.min(0.2, this.depth * 0.05) + Math.sin(this.game.time * 2) * 0.03;
    this.slowWarnCd = Math.max(0, this.slowWarnCd - dt);
    const gate = GATES[this.idx];
    const p = this.game.player.position;
    const d = Math.hypot(p.x - gate.x, p.z - gate.z);
    this.gates[this.idx]?.set(gate.x, 2.3, gate.z, 4.6 + Math.sin(this.game.time * 5) * 0.25);
    this.blip.x = gate.x; this.blip.z = gate.z; this.blip.color = this.depth >= DEEP_M ? '#ff5555' : '#38c8ff';
    this.game.frameBlips.push(this.blip);
    if (d < 4.5) {
      if (speed > MIN_SPEED) this.hitGate();
      else if (this.slowWarnCd <= 0) {
        this.slowWarnCd = 3;
        this.game.hud.toast('TOO SLOW', `Gate needs over 10 m/s - you are at ${Math.round(speed)} m/s`);
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`FLOOD RUN - GATE ${this.idx + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} left - water ${this.depth.toFixed(1)}m - ${Math.round(speed)} m/s${this.depth >= DEEP_M ? ' - DEEP!' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeRunColliders();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.waterMat?.dispose();
    for (const g of this.gates) g.remove();
    this.startRing?.remove();
    this.hud?.remove();
    delete (this.game as any).underpassFloodRun;
  }
}
