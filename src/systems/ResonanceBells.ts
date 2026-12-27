/**
 * S2428 Resonance Bells - strike the wire, hear the bell answer.
 * Pitch answers pitch: wires sit one step below their bells. Strike the wires
 * in rising order (0,1,2,3,4,5) and each bell sings a step above its wire.
 * A skip or repeat costs cash and resets the scale. 4-minute session.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = 1775, CZ = -2190, NEAR = 300;
const SESSION_S = 240, WIRE_H = 2.6, SPACING = 1.7;
const NAMES = ['DO', 'RE', 'MI', 'FA', 'SOL', 'LA'];
const SCALE = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3, 2]; // wire pitch ratios
const _v = new THREE.Vector3();
const _c = new THREE.Color();

function ground(game: Game, x: number, z: number): number {
  try { const y = game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
  return 70.9;
}

export class ResonanceBells implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 70.9;
  private running = false;
  private timeLeft = 0;
  private progress = 0;      // next wire that must be struck
  private noWrong = true;
  private sel = 0;
  private pickCd = 0;
  private ringFlash: InstHandle[] = [];
  private tipBatch: InstBatch | null = null;
  private tipsDirty = true;
  private peds: CharacterModel[] = [];
  private pedT: number[] = [];
  private bellT: number[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastSel = -1;
  private lastRing = -1;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).resonanceBells = this;
    this.group.name = 'resonance-bells';
    this.gy = ground(game, CX, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    this.buildRingers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'resonance-bells', name: 'BELLS', glyph: 'B', bg: '#8a5a1e',
      rows: () => [
        { t: 'Resonance Bells', s: this.running ? `${this.progress}/6 - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 17:00-22:00 - entry ${PAY.petty} dollars` : 'Closed - opens 17:00', c: '#ffd23f' },
        { t: 'Start a session', s: this.running ? 'Session live' : `6 wires, 4 minutes - 5 bells pays ${PAY.job}, all 6 clean pays ${PAY.score}`, act: () => this.start() },
      ],
    });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 22; }

  private wireX(i: number): number { return CX - (6 - 1) * SPACING / 2 + i * SPACING; }
  private bellX(i: number): number { return CX - (6 - 1) * SPACING / 2 + i * SPACING; }

  private build() {
    const wood: THREE.BufferGeometry[] = [];
    const steel: THREE.BufferGeometry[] = [];
    const bronze: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    const gy = (x: number, z: number) => ground(this.game, x, z);
    // Frame: two posts + crossbar, wires strung below.
    for (const side of [-1, 1]) {
      const x = CX + side * ((6 - 1) * SPACING / 2 + 1.1);
      const g = new THREE.BoxGeometry(0.28, WIRE_H + 0.6, 0.28).toNonIndexed();
      g.translate(x, gy(x, CZ) + (WIRE_H + 0.6) / 2, CZ); wood.push(g);
      const foot = new THREE.BoxGeometry(1.1, 0.18, 1.1).toNonIndexed();
      foot.translate(x, gy(x, CZ) + 0.09, CZ); wood.push(foot);
    }
    const bar = new THREE.BoxGeometry((6 - 1) * SPACING + 2.6, 0.22, 0.22).toNonIndexed();
    bar.translate(CX, gy(CX, CZ) + WIRE_H + 0.55, CZ); wood.push(bar);
    // 6 wires: thin cylinders hanging from the bar, tip knobs.
    for (let i = 0; i < 6; i++) {
      const x = this.wireX(i);
      const w = new THREE.CylinderGeometry(0.035, 0.035, WIRE_H - 0.2, 6).toNonIndexed();
      w.translate(x, gy(x, CZ) + WIRE_H - 0.35, CZ); steel.push(w);
      const knob = new THREE.SphereGeometry(0.11, 8, 6).toNonIndexed();
      knob.translate(x, gy(x, CZ) + 1.05, CZ); steel.push(knob);
      const h = inst.add('ring', { x, y: gy(x, CZ) + 0.06, z: CZ, scale: 0.9, color: 0xffd23f, owner: this.group });
      h.setVisible(false); this.ringFlash.push(h);
    }
    // Bell rack behind the frame: posts, beam, 6 bells (merged bronze + dark rims).
    const rz = CZ - 3.2;
    for (const side of [-1, 1]) {
      const x = CX + side * ((6 - 1) * SPACING / 2 + 1.1);
      const g = new THREE.BoxGeometry(0.24, 3.4, 0.24).toNonIndexed();
      g.translate(x, gy(x, rz) + 1.7, rz); wood.push(g);
    }
    const beam = new THREE.BoxGeometry((6 - 1) * SPACING + 2.6, 0.2, 0.2).toNonIndexed();
    beam.translate(CX, gy(CX, rz) + 3.3, rz); wood.push(beam);
    for (let i = 0; i < 6; i++) {
      const x = this.bellX(i), y = gy(x, rz);
      const hang = new THREE.CylinderGeometry(0.03, 0.03, 0.5, 6).toNonIndexed();
      hang.translate(x, y + 3.05, rz); dark.push(hang);
      const body = new THREE.CylinderGeometry(0.24, 0.42, 0.75, 10).toNonIndexed();
      body.translate(x, y + 2.5, rz); bronze.push(body);
      const rim = new THREE.TorusGeometry(0.42, 0.045, 6, 14).toNonIndexed();
      rim.rotateX(Math.PI / 2); rim.translate(x, y + 2.12, rz); dark.push(rim);
      const clap = new THREE.SphereGeometry(0.09, 8, 6).toNonIndexed();
      clap.translate(x, y + 2.05, rz); dark.push(clap);
    }
    const addMerged = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
      parts.forEach((p) => p.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    addMerged(wood, mats.std({ color: 0x7a5230, roughness: 0.85 }));
    addMerged(steel, mats.std({ color: 0xb8c0c8, roughness: 0.35, metalness: 0.9 }));
    addMerged(bronze, mats.std({ color: 0xc98a2e, roughness: 0.35, metalness: 0.85, emissive: 0x442a00, emissiveIntensity: 0.3 }));
    addMerged(dark, mats.std({ color: 0x3a3f46, roughness: 0.6, metalness: 0.6 }));
    // Dressing: stall, lamps, floodlight, neon - offset from lanes, all on local ground.
    props.add(this.group, 'stall', { x: CX - 9.5, z: CZ + 3.5, rotY: 0.35, text: 'RESONANCE\nBELLS', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 7.5, z: CZ + 3.5, rotY: -0.3 });
    props.add(this.group, 'lamp', { x: CX - 7.5, z: CZ - 5.5, rotY: 0.4 });
    props.add(this.group, 'floodlight', { x: CX + 9.5, z: CZ - 4.5, rotY: -0.5 });
    props.add(this.group, 'neon', { x: CX, y: gy(CX, CZ - 5.2) + 3.6, z: CZ - 5.2, text: 'RESONANCE', color: 0xffc94d });
    props.add(this.group, 'crates', { x: CX - 10.5, z: CZ - 3.5, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: CX + 10.5, z: CZ + 4.5, rotY: -0.2 });
    // Selected-wire orbs: one SharedInst batch, refreshed only when the selection changes.
    this.tipBatch = inst.batch('orb', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.16, 0.16, 0.16) });
    const m = new THREE.Matrix4();
    for (let i = 0; i < 6; i++) {
      m.makeTranslation(this.wireX(i), gy(this.wireX(i), CZ) + 1.05, CZ);
      this.tipBatch.setMatrixAt(i, m);
    }
    this.tipBatch.instanceMatrix.needsUpdate = true;
  }

  private buildRingers() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.15 + i * 0.12));
      const x = CX - 5.25 + i * 3.5, z = CZ - 1.2 + (i % 2 ? 0.7 : -0.7);
      m.object.position.set(x, ground(this.game, x, z), z);
      m.object.rotation.y = Math.PI; // face the frame
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m); this.pedT.push(0); this.bellT.push(0);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string, rate: number, vol = 0.55) {
    try { (this.game as any).audio?.play(path, { volume: vol, rate, position: _v.set(CX, this.gy + 2, CZ) }); } catch { /* sound optional */ }
  }

  private start() {
    if (this.running || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'resonance bells entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.running = true; this.timeLeft = SESSION_S; this.progress = 0; this.noWrong = true; this.sel = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'resonance-bells', text: 'Play the scale by ear' });
    this.game.hud.toast('RESONANCE BELLS', `Strike ${NAMES[0]} - the bell answers one step up`);
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 1);
  }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'abandon', id: 'resonance-bells', text: ok ? 'Scale played' : 'Session over' });
    this.setHud('');
  }

  stop() { this.end(false); }

  private strike() {
    const i = this.sel;
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5 * SCALE[i]);
    if (i === this.progress) {
      // Wire answered: the bell a step up rings.
      this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.75 * SCALE[i], 0.65);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'resonance bell' });
      this.game.hud.toast(`${NAMES[i]} BELL`, `+${PAY.petty} dollars - next: ${this.progress + 1 < 6 ? NAMES[this.progress + 1] : 'scale complete'}`);
      const h = this.ringFlash[i]; if (h) h.setVisible(true);
      this.bellT[i] = 0.6;
      if (this.peds[i % 4]) this.pedT[i % 4] = 1.6;
      this.progress++;
      if (this.progress === 5) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'resonance five bells' });
        this.game.hud.toast('FIVE BELLS', `+${PAY.job} dollars - one wire left`);
      }
      if (this.progress === 6) {
        if (this.noWrong) {
          this.game.bus.emit('cash', { amount: PAY.score, reason: 'resonance clean scale' });
          this.game.hud.toast('PERFECT SCALE', `All 6 clean - +${PAY.score} dollars`);
        }
        this.progress = 0; this.noWrong = true; this.sel = 0;
      }
    } else {
      this.noWrong = false;
      const lost = takeUpTo(this.game, PAY.petty, 'resonance wrong strike');
      this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 1, 0.6);
      this.game.hud.toast('WRONG STRIKE', i < this.progress ? `Already rung - ${lost} dollars lost` : `Skipped a step - ${lost} dollars lost`);
      this.progress = 0; this.sel = 0;
    }
    this.lastRing = i;
  }

  private refreshTips() {
    if (!this.tipBatch || !this.tipsDirty) return;
    this.tipsDirty = false;
    for (let i = 0; i < 6; i++) this.tipBatch.setColorAt(i, _c.setHex(i === this.sel ? 0xffd23f : 0x55606a));
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
    const interact = (this.game as any).interact;
    if (this.running) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.end(true); return; }
      if (!this.open() || !near || this.game.dead || this.game.player.vehicle) { this.end(false); return; }
      this.pickCd -= dt;
      if (this.pickCd <= 0) {
        const ax = this.game.input?.axis('KeyA', 'KeyD') ?? 0;
        if (ax < 0 && this.sel > 0) { this.sel--; this.pickCd = 0.18; this.tipsDirty = true; }
        else if (ax > 0 && this.sel < 5) { this.sel++; this.pickCd = 0.18; this.tipsDirty = true; }
      }
      for (let i = 0; i < 6; i++) {
        if (this.bellT[i] > 0) { this.bellT[i] -= dt; if (this.bellT[i] <= 0 && this.ringFlash[i]) this.ringFlash[i].setVisible(false); }
        if (this.pedT[i] > 0) {
          this.pedT[i] -= dt;
          if (this.pedT[i] <= 0 && this.peds[i]) { try { this.peds[i].play('idle', 0.25); } catch { /* clip optional */ } }
        }
      }
      this.refreshTips();
      const mins = Math.ceil(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
      this.setHud(`BELLS ${this.progress}/6 - wire ${NAMES[this.sel]} - ${mins}:${String(secs).padStart(2, '0')} - ${keyHint('E', true)} to strike`);
      if (interact && !this.game.dead) interact.offer({
        id: 'resonance-strike', x: p.x, y: p.y + 1, z: p.z, r: 4, priority: 6, hold: 0.45,
        label: `Hold to strike ${NAMES[this.sel]} wire - bell ${NAMES[this.sel]} answers`,
        act: () => this.strike(),
      });
    } else {
      this.setHud('');
      if (this.open() && near && !this.game.player.vehicle && !this.game.dead && interact) {
        interact.offer({
          id: 'resonance-entry', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 3,
          label: `Play the bells - ${PAY.petty} dollars entry, 4 minutes`,
          act: () => this.start(),
        });
      }
      if (near && this.open()) this.game.frameBlips.push(this.blip);
    }
    if (dx * dx + dz * dz < 120 * 120) for (const ped of this.peds) ped.update(dt);
    if (this.sel !== this.lastSel) { this.lastSel = this.sel; }
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open(), progress: this.progress, sel: this.sel, timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    for (const h of this.ringFlash) h.remove();
    this.tipBatch?.dispose();
    this.hud?.remove();
    delete (this.game as any).resonanceBells;
  }
}
