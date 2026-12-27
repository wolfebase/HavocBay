/**
 * S2429 Smoke Veil Duel - shoot the smoke, not the man.
 * Smoke screens hide three shooters: a shot through smoke cannot hit the man,
 * so fire at the smoke puff itself to clear it and reveal him for 3 s, then
 * fire at the revealed shooter. Misses add heat and the shooters re-smoke.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = 1340, CZ = -1330, NEAR = 300;
const SESSION_S = 300, REVEAL_S = 3, DOWN_S = 20, PUFFS = 8;
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function ground(game: Game, x: number, z: number): number {
  try { const y = game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
  return 41.4;
}

type LaneState = 'smoked' | 'revealed' | 'down';
interface Lane { x: number; smokeZ: number; shooterZ: number; state: LaneState; t: number; model: CharacterModel; ring: InstHandle }

export class SmokeVeilDuel implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 41.4;
  private running = false;
  private timeLeft = 0;
  private aim = 1;
  private aimCd = 0;
  private noMiss = true;
  private lanes: Lane[] = [];
  private puffs: InstBatch | null = null;
  private puffsDirty = true;
  private aimOrb: InstHandle | null = null;
  private lastAimKey = '';
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#9fb8ff', size: 9 };

  constructor(private game: Game) {
    (game as any).smokeVeilDuel = this;
    this.group.name = 'smoke-veil-duel';
    this.gy = ground(game, CX, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    this.buildLanes();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfe0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'smoke-veil-duel', name: 'SMOKE DUEL', glyph: 'S', bg: '#3a4a6b',
      rows: () => [
        { t: 'Smoke Veil Duel', s: this.running ? `${this.outCount()}/3 out - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 18:00-23:00 - entry ${PAY.petty} dollars` : 'Closed - opens 18:00', c: '#9fb8ff' },
        { t: 'Start a duel', s: this.running ? 'Duel live' : `Clear the smoke, then the man - all 3 pays ${PAY.job}, flawless pays ${PAY.score}`, act: () => this.start() },
      ],
    });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }
  private outCount(): number { let n = 0; for (const l of this.lanes) if (l.state === 'down') n++; return n; }
  private laneX(i: number): number { return CX - 12 + i * 12; }

  private build() {
    const trunk: THREE.BufferGeometry[] = [];
    const leaf: THREE.BufferGeometry[] = [];
    const rock: THREE.BufferGeometry[] = [];
    const gy = (x: number, z: number) => ground(this.game, x, z);
    // Forest ring: trees and rocks around the clearing, never inside the 30 m field.
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + 0.2;
      const r = 24 + (i % 3) * 4;
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      const h = 3.4 + (i % 3) * 0.7;
      const t = new THREE.CylinderGeometry(0.22, 0.34, h, 6).toNonIndexed();
      t.translate(x, gy(x, z) + h / 2, z); trunk.push(t);
      const cone = new THREE.ConeGeometry(1.9, h * 1.5, 8).toNonIndexed();
      cone.translate(x, gy(x, z) + h + h * 0.65, z); leaf.push(cone);
      if (i % 4 === 0) {
        const rk = new THREE.DodecahedronGeometry(0.7, 0).toNonIndexed();
        rk.translate(x + 1.4, gy(x, z) + 0.35, z + 1.1); rock.push(rk);
      }
    }
    // Backdrop berm behind the shooters.
    const berm = new THREE.BoxGeometry(34, 1.1, 2.4).toNonIndexed();
    berm.translate(CX, gy(CX, CZ - 12) + 0.4, CZ - 12); leaf.push(berm);
    const addMerged = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    addMerged(trunk, mats.std({ color: 0x5a4030, roughness: 0.9 }));
    addMerged(leaf, mats.std({ color: 0x2e5d33, roughness: 0.9 }));
    addMerged(rock, mats.std({ color: 0x8d9299, roughness: 0.95 }));
    // Dressing: duel stall, barriers, lamps, floodlights (all on local ground).
    props.add(this.group, 'stall', { x: CX, z: CZ + 13, rotY: Math.PI, text: 'SMOKE\nVEIL DUEL', color: 0x9fb8ff });
    props.add(this.group, 'barrier', { x: CX - 16, z: CZ + 6, rotY: 0.15, color: 0xffd23f });
    props.add(this.group, 'barrier', { x: CX + 16, z: CZ + 6, rotY: -0.12, color: 0xffd23f });
    props.add(this.group, 'barrier', { x: CX - 16, z: CZ - 11, rotY: -0.1, color: 0xffd23f });
    props.add(this.group, 'barrier', { x: CX + 16, z: CZ - 11, rotY: 0.1, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 10, z: CZ + 11, rotY: 0.4 });
    props.add(this.group, 'lamp', { x: CX + 10, z: CZ + 11, rotY: -0.4 });
    props.add(this.group, 'floodlight', { x: CX - 13, z: CZ - 2, rotY: 0.9 });
    props.add(this.group, 'floodlight', { x: CX + 13, z: CZ - 2, rotY: -0.9 });
    props.add(this.group, 'crates', { x: CX - 8, z: CZ + 12, rotY: 0.25 });
    props.add(this.group, 'barrels', { x: CX + 8, z: CZ + 12, rotY: -0.2 });
    this.puffs = inst.batch('sphere', 3 * PUFFS, { owner: this.group, base: new THREE.Matrix4().makeScale(1.4, 1.1, 1.4) });
    this.aimOrb = inst.add('orb', { x: CX, y: this.gy + 1.6, z: CZ - 4, scale: 0.35, color: 0xffd23f, owner: this.group });
    this.aimOrb.setVisible(false);
  }

  private buildLanes() {
    for (let i = 0; i < 3; i++) {
      const x = this.laneX(i), smokeZ = CZ - 4, shooterZ = CZ - 8;
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('gang', i % 2 === 1, () => 0.2 + i * 0.15));
      model.object.position.set(x, ground(this.game, x, shooterZ), shooterZ);
      model.object.rotation.y = Math.PI;
      model.object.visible = false;
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.group.add(model.object);
      const ring = inst.add('ring', { x, y: ground(this.game, x, CZ - 6) + 0.08, z: CZ - 6, scale: 2.2, color: 0x9fb8ff, owner: this.group });
      this.lanes.push({ x, smokeZ, shooterZ, state: 'smoked', t: 0, model, ring });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string, rate: number, vol = 0.55) {
    try { (this.game as any).audio?.play(path, { volume: vol, rate, position: _v.set(CX, this.gy + 2, CZ) }); } catch { /* sound optional */ }
  }

  start() {
    if (this.running || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'smoke veil duel entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.running = true; this.timeLeft = SESSION_S; this.aim = 1; this.noMiss = true;
    for (const l of this.lanes) { l.state = 'smoked'; l.t = 0; l.model.object.visible = false; }
    this.puffsDirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'smoke-veil-duel', text: 'Shoot the smoke, then the man' });
    this.game.hud.toast('SMOKE VEIL DUEL', 'Aim with A / D - shoot the smoke first');
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 1);
  }

  stop() { this.end(false); }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.aimOrb?.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'abandon', id: 'smoke-veil-duel', text: ok ? 'All three out' : 'Duel over' });
    this.setHud('');
  }

  private resmokeAll() {
    for (const l of this.lanes) {
      if (l.state === 'revealed') { l.state = 'smoked'; l.t = 0; l.model.object.visible = false; }
    }
    this.puffsDirty = true;
  }

  private fire() {
    const l = this.lanes[this.aim];
    if (!l) return;
    this.snd('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.7, 0.6);
    if (l.state === 'smoked') {
      l.state = 'revealed'; l.t = REVEAL_S;
      l.model.object.visible = true;
      try { l.model.play('aim', 0.1); } catch { /* clip optional */ }
      this.snd('/assets/audio/kenney-interface-sounds/drop_001.ogg', 0.8, 0.5);
      this.game.hud.toast('SMOKE CLEARED', 'Shooter revealed - shoot him now');
      this.puffsDirty = true;
    } else if (l.state === 'revealed') {
      l.state = 'down'; l.t = DOWN_S;
      try { l.model.play('die', 0.1, true); } catch { /* clip optional */ }
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'smoke veil knockout' });
      this.game.hud.toast('SHOOTER DOWN', `+${PAY.petty} dollars - ${this.outCount()}/3 out`);
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', 1, 0.6);
      this.puffsDirty = true;
      if (this.outCount() === 3) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'smoke veil all three out' });
        this.game.hud.toast('ALL THREE OUT', `+${PAY.job} dollars`);
        if (this.noMiss) {
          this.game.bus.emit('cash', { amount: PAY.score, reason: 'smoke veil flawless' });
          this.game.hud.toast('FLAWLESS VEIL', `No missed shots - +${PAY.score} dollars`);
        }
        this.end(true);
      }
    } else {
      this.miss();
    }
  }

  private miss() {
    this.noMiss = false;
    this.game.wanted.addHeat(20);
    this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 1, 0.55);
    this.game.hud.toast('MISSED SHOT', '+20 heat - the shooters re-smoke');
    this.resmokeAll();
  }

  private refreshPuffs() {
    if (!this.puffs || !this.puffsDirty) return;
    this.puffsDirty = false;
    for (let i = 0; i < 3; i++) {
      const l = this.lanes[i];
      const on = l.state === 'smoked';
      for (let j = 0; j < PUFFS; j++) {
        const idx = i * PUFFS + j;
        const px = l.x + ((j % 4) - 1.5) * 1.7;
        const pz = l.smokeZ + ((j % 2 ? 1 : -1) * 0.8);
        const py = ground(this.game, px, pz) + 1.1 + ((j % 3) * 0.55);
        _m.makeScale(on ? 1.3 : 0.001, on ? 1 : 0.001, on ? 1.3 : 0.001);
        _m.setPosition(px, py, pz);
        this.puffs.setMatrixAt(idx, _m);
        this.puffs.setColorAt(idx, _c.setHex(0xdfe6ee));
      }
    }
    this.puffs.instanceMatrix.needsUpdate = true;
    this.puffs.instanceColor!.needsUpdate = true;
  }

  private refreshAim() {
    const l = this.lanes[this.aim];
    if (!l || !this.aimOrb) return;
    const key = `${this.aim}:${l.state}`;
    if (key === this.lastAimKey) return;
    this.lastAimKey = key;
    const z = l.state === 'smoked' ? l.smokeZ : l.shooterZ;
    this.aimOrb.set(l.x, ground(this.game, l.x, z) + 1.6, z, 0.35);
    this.aimOrb.setColor(l.state === 'revealed' ? 0xff5544 : l.state === 'smoked' ? 0xffd23f : 0x888888);
    this.aimOrb.setVisible(true);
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
      if (this.timeLeft <= 0 || !this.open() || !near || this.game.dead || this.game.player.vehicle) { this.end(false); return; }
      this.aimCd -= dt;
      if (this.aimCd <= 0) {
        const ax = this.game.input?.axis('KeyA', 'KeyD') ?? 0;
        if (ax < 0 && this.aim > 0) { this.aim--; this.aimCd = 0.18; }
        else if (ax > 0 && this.aim < 2) { this.aim++; this.aimCd = 0.18; }
      }
      for (const l of this.lanes) {
        if (l.state === 'revealed') {
          l.t -= dt;
          if (l.t <= 0) { l.state = 'smoked'; l.model.object.visible = false; this.puffsDirty = true; }
        } else if (l.state === 'down') {
          l.t -= dt;
          if (l.t <= 0) {
            l.state = 'smoked'; l.model.object.visible = false;
            try { l.model.play('idle', 0.2); } catch { /* clip optional */ }
            this.puffsDirty = true;
          }
        }
      }
      this.refreshPuffs();
      this.refreshAim();
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const target = this.lanes[this.aim];
      this.setHud(`SMOKE VEIL ${this.outCount()}/3 out - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - ${keyHint('A', true)}/${keyHint('D', true)} aim, ${keyHint('E', true)} fire - ${target.state === 'smoked' ? 'shoot the smoke' : target.state === 'revealed' ? 'shoot him now' : 'already down'}`);
      if (interact && !this.game.dead) interact.offer({
        id: 'smoke-veil-fire', x: p.x, y: p.y + 1, z: p.z, r: 4, priority: 6, hold: 0.35,
        label: target.state === 'revealed' ? `Fire at revealed shooter ${this.aim + 1} - +${PAY.petty} dollars` : `Fire at smoke screen ${this.aim + 1} - reveal the shooter`,
        act: () => this.fire(),
      });
    } else {
      this.setHud('');
      this.aimOrb?.setVisible(false);
      this.refreshPuffs();
      if (this.open() && near && !this.game.player.vehicle && !this.game.dead && interact) {
        interact.offer({
          id: 'smoke-veil-entry', x: CX, y: this.gy + 1, z: CZ + 13, r: 6, priority: 3,
          label: `Enter the duel - ${PAY.petty} dollars entry, 5 minutes`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
      }
    }
    if (dx * dx + dz * dz < 120 * 120) for (const l of this.lanes) l.model.update(dt);
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open(), aim: this.aim, out: this.outCount(), timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    for (const l of this.lanes) l.ring.remove();
    this.aimOrb?.remove();
    this.puffs?.dispose();
    this.hud?.remove();
    delete (this.game as any).smokeVeilDuel;
  }
}
