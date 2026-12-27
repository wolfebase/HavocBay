/**
 * S662 — Subway Shift: mind the gap, take the pay.
 * At the supervisor booth at (-51, -69) — north of the z=-82 street, south of the Downtown subway hall
 * in src/world/Subway.ts (STATIONS are not exported, so the line is rebuilt
 * from its two verified endpoints: DOWNTOWN (-41, -20) and SUNSET SHORE
 * (41, 341), with four interpolated intermediate stops in line order) — an
 * interact offer starts a free 4-minute shift. Work the 6 stations in order:
 * hold to work 1 s to open each door for PAY.petty; finishing pays PAY.job.
 * One random station is a RUSH: 30 s to work it for double, or the shift ends.
 * Polls game.subway?.debug() with ?. only for train-phase flavour. One blip,
 * only while a shift is live. Phone tier: stations are offers and blips.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const DEPOT = { x: -51, z: -69 }; // pavement north of the z=-82 street (13 m clear)
const SHIFT_TIME = 240;
const RUSH_TIME = 30;
const GOAL = 6;
const NEAR = 300;

interface Stop { name: string; x: number; z: number; gy: number; rot: number; }

function lineStops(): { name: string; x: number; z: number }[] {
  const A = { x: -41, z: -20 }, B = { x: 41, z: 341 };
  const names = ['DOWNTOWN', 'HARBOUR GATE', 'CANAL ROW', 'NEON STRIP', 'CROWN HEIGHTS', 'SUNSET SHORE'];
  const out: { name: string; x: number; z: number }[] = [];
  for (let i = 0; i < GOAL; i++) {
    const t = i / (GOAL - 1);
    out.push({ name: names[i], x: Math.round((A.x + (B.x - A.x) * t) * 10) / 10, z: Math.round((A.z + (B.z - A.z) * t) * 10) / 10 });
  }
  return out;
}

export class SubwayShift implements System {
  static anchor = { x: DEPOT.x, z: DEPOT.z, r: 140 };
  private group = new THREE.Group();
  private depotRing!: InstHandle;
  private stopRing!: InstHandle;
  private stopBeam!: InstHandle;
  private blip: Blip = { x: DEPOT.x, z: DEPOT.z, color: '#36d8ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private rushIdx = 0;
  private rushLeft = 0;
  private shifts = 0;
  private stops: Stop[] = [];
  private groundY = 0.2;
  private door!: THREE.Mesh;
  private doorMat!: THREE.MeshStandardMaterial;
  private doorBase = new THREE.Vector3();
  private doorOpen = 0;
  private supervisor: CharacterModel | null = null;
  private commuter: CharacterModel | null = null;
  private trainPhase = '';
  private trainAcc = 0;

  constructor(private game: Game) {
    (game as any).subwayShift = this;
    this.group.name = 'subway-shift';
    this.game.gfx.scene.add(this.group);
    this.stops = lineStops().map((s, i) => {
      const next = lineStops()[Math.min(i + 1, GOAL - 1)];
      return { ...s, gy: this.ground(s.x, s.z), rot: Math.atan2(next.x - s.x, next.z - s.z) };
    });
    this.buildDressing();
    this.depotRing = inst.add('ring', { x: DEPOT.x, y: 0.3, z: DEPOT.z, scale: 3, color: 0x36d8ff, owner: this.group });
    this.stopRing = inst.add('ring', { x: 0, y: 0.3, z: 0, scale: 2.2, color: 0xffd23f, owner: this.group, visible: false });
    this.stopBeam = inst.add('beam', { x: 0, y: 0.3, z: 0, sx: 0.5, sy: 8, sz: 0.5, color: 0xffd23f, owner: this.group, visible: false });
    this.doorMat = mats.unique({ color: 0xdfe9ee, roughness: 0.3, metalness: 0.55, emissive: 0x36d8ff, emissiveIntensity: 1.2 });
    this.door = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.4, 0.15), this.doorMat);
    this.door.castShadow = false; this.door.visible = false;
    this.group.add(this.door);
    this.buildPeople();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endShift('Shift over - you went down'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'subway-shift', name: 'SUBWAY SHIFT', glyph: 'S', bg: '#14525f',
        rows: () => [
          { t: 'Subway Shift', s: this.active ? `Station ${Math.min(this.idx + 1, GOAL)}/${GOAL} - ${Math.ceil(this.timeLeft)}s left` : '4 minutes, 6 stations in line order', c: '#36d8ff' },
          { t: 'Start a shift', s: this.active ? 'Shift live' : `Free - finish pays ${PAY.job} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, rushIdx: this.rushIdx,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), rushLeft: Math.max(0, Math.round(this.rushLeft)),
      shifts: this.shifts, stops: this.stops.length, trainPhase: this.trainPhase };
  }

  busy(): boolean { return this.active; }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.2;
  }

  private buildDressing() {
    const body: THREE.BufferGeometry[] = [];
    const trim: THREE.BufferGeometry[] = [];
    const canopy: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    const gy = this.ground(DEPOT.x, DEPOT.z); this.groundY = gy;
    add(body, DEPOT.x, gy + 1.1, DEPOT.z, 3.4, 2.2, 2.6);                 // supervisor booth
    add(body, DEPOT.x + 4.4, gy + 0.35, DEPOT.z + 3, 6.4, 0.7, 2.2);        // work pad toward the line
    add(trim, DEPOT.x, gy + 2.25, DEPOT.z, 3.6, 0.15, 2.8);
    add(trim, DEPOT.x, gy + 0.12, DEPOT.z + 1.0, 1.6, 0.24, 0.5);
    add(canopy, DEPOT.x, gy + 2.7, DEPOT.z, 4.0, 0.12, 3.2);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(body, mats.std({ color: 0x1a7a8a, roughness: 0.6 }), 'subway-shift-booth');
    mk(trim, mats.std({ color: 0xd9a83a, roughness: 0.45, metalness: 0.3 }), 'subway-shift-trim');
    mk(canopy, mats.std({ color: 0x1c3a5e, roughness: 0.7 }), 'subway-shift-canopy');
  }

  private buildPeople() {
    try {
      const sup = new CharacterModel(MODELS.man);
      sup.applyLook(randomLook('worker', false, () => 0.31));
      sup.object.position.set(DEPOT.x, this.groundY, DEPOT.z + 2.2); sup.object.rotation.y = Math.PI;
      this.group.add(sup.object);
      sup.whenReady.then(() => sup.play('idle', 0)).catch(() => {});
      this.supervisor = sup;
      const com = new CharacterModel(MODELS.woman);
      com.applyLook(randomLook('casual', true, () => 0.47));
      com.object.visible = false;
      this.group.add(com.object);
      com.whenReady.then(() => com.play('idle', 0)).catch(() => {});
      this.commuter = com;
    } catch { /* people are flavour */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) > 8) { this.game.hud.toast('SUBWAY SHIFT', 'Go to the supervisor booth at -51, -69 first'); return; }
    this.active = true; this.idx = 0; this.timeLeft = SHIFT_TIME; this.doorOpen = 0;
    this.rushIdx = Math.floor(Math.random() * GOAL);
    this.rushLeft = this.idx === this.rushIdx ? RUSH_TIME : 0;
    this.activateStop();
    this.game.bus.emit('mission', { kind: 'start', id: 'subway-shift', text: 'Work 6 stations in line order, 4 minutes' });
    this.game.hud.toast('SUBWAY SHIFT STARTED', `6 stations in order - rush station is #${this.rushIdx + 1}, finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private activateStop() {
    const s = this.stops[this.idx];
    if (!s) return;
    this.doorOpen = 0;
    this.doorBase.set(s.x, s.gy + 1.2, s.z + 2.4);
    this.door.position.copy(this.doorBase);
    this.door.rotation.y = s.rot;
    this.door.visible = true;
    if (this.commuter) {
      this.commuter.object.visible = true;
      this.commuter.object.position.set(s.x + 1.6, s.gy, s.z - 0.6);
      this.commuter.object.rotation.y = s.rot + Math.PI;
      try { this.commuter.play('idle', 0.1); } catch { /* clip optional */ }
    }
  }

  private workStation() {
    if (!this.active || this.disposed) return;
    const s = this.stops[this.idx];
    const rush = this.idx === this.rushIdx;
    const pay = rush ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: rush ? 'subway rush station' : 'subway door worked' });
    this.game.hud.toast(rush ? 'RUSH NAILED!' : `DOOR OPEN: ${s.name}`, rush ? `Double pay - +${pay} dollars` : `Station ${this.idx + 1}/${GOAL} - +${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.commuter) this.commuter.object.visible = false;
    this.doorOpen = 1;
    this.idx++;
    if (this.idx >= GOAL) { this.finishShift(); return; }
    if (this.idx === this.rushIdx) {
      this.rushLeft = RUSH_TIME;
      this.game.hud.toast('RUSH AHEAD!', `Next station ${this.stops[this.idx].name} - 30 s for double pay or the shift ends`);
    }
    this.activateStop();
  }

  private finishShift() {
    this.shifts++;
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'subway shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'subway-shift', text: `All 6 stations worked - +${PAY.job} dollars` });
    this.game.hud.toast('SHIFT COMPLETE!', `All 6 stations worked - +${PAY.job} dollars`);
    this.cleanup();
  }

  private endShift(why: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'subway-shift', text: why });
    this.game.hud.toast('SHIFT OVER', why);
    this.cleanup();
  }

  private cleanup() {
    this.stopRing.setVisible(false); this.stopBeam.setVisible(false);
    this.door.visible = false;
    if (this.commuter) this.commuter.object.visible = false;
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - DEPOT.x, cam.z - DEPOT.z) < NEAR;
    this.group.visible = camNear || this.active;
    this.depotRing.set(DEPOT.x, this.groundY + 0.06, DEPOT.z, 3 + Math.sin(this.game.time * 3) * 0.3);
    this.depotRing.setVisible(camNear && !this.active);
    if (this.supervisor && camNear) { try { this.supervisor.update(dt); } catch { /* not ready */ } }
    if (!this.active) {
      if (!camNear) return;
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - DEPOT.x) ** 2 + (p.z - DEPOT.z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'subway-shift-start', x: DEPOT.x, y: this.groundY + 1, z: DEPOT.z, r: 5, priority: 4,
          label: `Start subway shift - 6 stations, 4 minutes, finish pays ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      return;
    }
    // Live shift: one blip only, timers, current-stop offer.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift('The 4-minute shift ran out'); return; }
    const s = this.stops[this.idx];
    if (!s) { this.endShift('Shift over'); return; }
    const rush = this.idx === this.rushIdx;
    if (rush) {
      this.rushLeft -= dt;
      if (this.rushLeft <= 0) { this.endShift(`The rush at ${s.name} went past - shift over`); return; }
    }
    this.trainAcc += dt;
    if (this.trainAcc >= 0.5) {
      this.trainAcc = 0;
      try { const d = (this.game as any).subway?.debug?.(); if (d && typeof d.phase === 'string') this.trainPhase = d.phase; } catch { /* optional */ }
    }
    const pulse = 2.2 + Math.sin(this.game.time * 5) * 0.3;
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = rush ? '#ff5a3c' : '#ffd23f'; this.blip.size = rush ? 10 : 9;
    this.game.frameBlips.push(this.blip);
    this.stopRing.set(s.x, s.gy + 0.06, s.z, pulse);
    this.stopRing.setColor(rush ? 0xff5a3c : 0xffd23f);
    this.stopRing.setVisible(true);
    this.stopBeam.set(s.x, s.gy, s.z, 1);
    this.stopBeam.setColor(rush ? 0xff5a3c : 0xffd23f);
    this.stopBeam.setVisible(true);
    if (this.doorOpen < 1) this.doorOpen = Math.min(1, this.doorOpen + dt * 2.5);
    this.door.position.set(this.doorBase.x + this.doorOpen * 1.1, this.doorBase.y, this.doorBase.z);
    this.doorMat.emissiveIntensity = rush ? 2 + Math.sin(this.game.time * 8) * 0.8 : 1.2;
    const p = this.game.player.position;
    if (!this.game.dead && !this.game.player.vehicle && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 20.25) {
      (this.game as any).interact?.offer({
        id: 'subway-shift-work', x: s.x, y: s.gy + 1, z: s.z, r: 4.5, priority: 5, hold: 1,
        label: rush
          ? `RUSH ${this.idx + 1}/${GOAL} ${s.name} - hold to work, +${PAY.petty * 2} dollars (${Math.ceil(this.rushLeft)}s)`
          : `${this.idx + 1}/${GOAL} ${s.name} - hold to work, +${PAY.petty} dollars`,
        act: () => this.workStation(),
      });
    }
    if (this.commuter && Math.hypot(cam.x - s.x, cam.z - s.z) < 120) { try { this.commuter.update(dt); } catch { /* not ready */ } }
    this.setHud(`SUBWAY SHIFT ${this.idx + 1}/${GOAL} - ${s.name}${rush ? ` - RUSH ${Math.ceil(this.rushLeft)}s DOUBLE` : ''} - ${Math.ceil(this.timeLeft)}s left${this.trainPhase ? ` - train ${this.trainPhase}` : ''}`);
  }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.depotRing.remove(); this.stopRing.remove(); this.stopBeam.remove(); } catch { /* already gone */ }
    this.door.geometry.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.door) m.geometry.dispose(); });
    delete (this.game as any).subwayShift;
  }
}
