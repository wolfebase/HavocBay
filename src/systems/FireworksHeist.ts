import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { Getaway } from './Getaway';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -369, CZ = -287;
const NEAR = 260;
const HEIST_S = 240, HOLD_S = 1.5, SPOT_CD = 8, SPOT_COST = 10;
const COLS = [0xd83a3a, 0xff8a3a, 0xffd23f, 0x2ab8c8];
const STACKS: { x: number; z: number }[] = [
  { x: CX - 20, z: CZ - 19 }, { x: CX + 13, z: CZ - 19 },
  { x: CX + 20, z: CZ + 19 }, { x: CX - 15, z: CZ + 18 },
];
const PILE = { x: CX, z: CZ + 11 };
const START = { x: CX, z: CZ + 11 };

export class FireworksHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a3a', size: 10 };
  private crateBatch!: InstBatch;
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion(); private _p = new THREE.Vector3(); private _s = new THREE.Vector3(1, 1, 1); private _c = new THREE.Color();
  private dressingCrates: InstHandle[] = [];
  private fuseMat = mats.unique({ color: 0x221100, emissive: 0xff8a3a, emissiveIntensity: 0.15, roughness: 0.5 });
  private fuseLit = false;
  private guard: CharacterModel | null = null;
  private guardPos = new THREE.Vector3(CX - 14, 0, CZ - 12);
  private guardWp = 0;
  private guardCd = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private entryX = CX;
  private entryZ = CZ + 11;
  private disposed = false;

  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-341, -201, 'the fuse box'], [-455, -259, 'the firing point']], 120, 'detonator');
    (game as any).fireworksHeist = this;
    this.group.name = 'fireworks-heist';
    game.gfx.scene.add(this.group);
    const f = game.feature<{ debug?: () => { x?: number; z?: number } }>('RoomFireworksFactory');
    try { const d = f?.debug?.(); if (d && typeof d.x === 'number' && typeof d.z === 'number') { this.entryX = d.x; this.entryZ = d.z + 11; } } catch { /* fallback */ }
    this.buildDressing();
    // Real prop crates (1 m, foot at y), scaled to the old 1.1 x 0.9 x 1.1 boxes.
    this.crateBatch = inst.batch(prop('crate'), STACKS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 0.9, 1.1) });
    for (let i = 0; i < STACKS.length; i++) {
      this.crateBatch.setColorAt(i, this._c.setHex(COLS[i]));
      this.placeCrate(i, STACKS[i].x, 0, STACKS[i].z, i * 0.35);
    }
    const guard = new CharacterModel(MODELS.man);
    guard.applyLook(randomLook('police', false, () => 0.31));
    guard.object.position.copy(this.guardPos);
    guard.whenReady.then(() => guard.play('walk', 0)).catch(() => {});
    this.guard = guard;
    this.group.add(guard.object);
    this.ring = inst.add('ring', { x: STACKS[0].x, y: 0.06, z: STACKS[0].z, scale: 2.2, color: 0xff8a3a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb23a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildDressing() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (x: number, y: number, z: number, w: number, h: number, d: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const m = new THREE.Matrix4().makeRotationY(ry).setPosition(x, y, z);
      g.applyMatrix4(m); parts.push(g);
    };
    this.dressingCrates.push(inst.add(prop('crate'), { x: CX - 26, y: 0, z: CZ + 2, sx: 1.2, sy: 0.9, sz: 1.2, rotY: 0.2, owner: this.group }));
    this.dressingCrates.push(inst.add(prop('crate'), { x: CX - 26, y: 0.9, z: CZ + 2, sx: 1.0, sy: 0.9, sz: 1.0, owner: this.group }));
    this.dressingCrates.push(inst.add(prop('crate'), { x: CX + 26, y: 0, z: CZ - 2, sx: 1.2, sy: 0.9, sz: 1.2, rotY: -0.3, owner: this.group }));
    this.dressingCrates.push(inst.add(prop('crate'), { x: CX + 26, y: 0.9, z: CZ - 2, sx: 1.0, sy: 0.9, sz: 1.0, owner: this.group }));
    push(CX - 4, 0.5, CZ + 14, 1.4, 1.0, 0.8, 0.5); push(CX + 4, 0.5, CZ + 14, 1.4, 1.0, 0.8, -0.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: false, color: 0x8a6a42, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; this.group.add(mesh);
    }
    // Fuse display: a lit safe stand at the pile, dark until the heist completes.
    const stand = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.1, 0.8), this.fuseMat);
    stand.position.set(PILE.x, 0.55, PILE.z); stand.castShadow = false;
    this.group.add(stand);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.fuseMat);
    tip.position.set(PILE.x, 1.3, PILE.z); tip.castShadow = false;
    this.group.add(tip);
  }

  private placeCrate(i: number, x: number, footY: number, z: number, rotY: number) {
    this._q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
    this._m.compose(this._p.set(x, footY, z), this._q, this._s);
    this.crateBatch.setMatrixAt(i, this._m);
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, v = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: v, position: new THREE.Vector3(this.entryX, 1, this.entryZ) }); } catch { /* no audio */ }
  }

  private start() {
    if (this.active || !this.inHours()) return;
    this.active = true; this.idx = 0; this.timeLeft = HEIST_S; this.fuseLit = false;
    this.fuseMat.emissiveIntensity = 0.15;
    for (let i = 0; i < STACKS.length; i++) this.placeCrate(i, STACKS[i].x, 0, STACKS[i].z, i * 0.35);
    this.guardCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'fireworks-heist', text: 'Stack the fireworks crates' });
    this.game.bus.emit('crime', { kind: 'fireworks-heist', heat: 40, position: this.game.player.position.clone() });
    this.game.hud.toast('FIREWORKS HEIST', '4 crate stacks - hold at each one - 4 minutes');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private finish(ok: boolean, why: string) {
    this.active = false;
    this.getaway.stop();
    if (ok) {
      this.fuseLit = true;
      this.fuseMat.emissiveIntensity = 2.4;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'fireworks heist payout' });
      this.game.wanted?.addHeat(80);
      this.game.bus.emit('firework', { pos: { x: PILE.x, y: 14, z: PILE.z }, kind: 'burst' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'fireworks-heist' });
      this.game.hud.toast('FUSE LIT', `${PAY.score} dollars banked - the sky goes off`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.7);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'fireworks-heist' });
      this.game.hud.toast('HEIST FAILED', why);
    }
    this.setHud('');
  }

  private stackCrate(i: number) {
    if (!this.active || i !== this.idx) return;
    const wantedBonus = this.game.wanted?.level > 0;
    const pay = wantedBonus ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'fireworks crate stacked' });
    this.placeCrate(i, PILE.x + (i % 2) * 0.3 - 0.15, i * 0.92, PILE.z + Math.floor(i / 2) * 0.35, 0.2 * i); // foot: old centre 0.45 + i*0.92 minus half height
    this.idx++;
    this.game.bus.emit('firework', { pos: { x: STACKS[i].x, y: 6, z: STACKS[i].z }, kind: 'burst' });
    this.game.hud.toast(`CRATE ${i + 1}/4 STACKED`, `+${pay} dollars${wantedBonus ? ' - wanted bonus' : ''}`);
    if (this.idx >= STACKS.length) { this.setHud(''); this.ring.setVisible(false); this.getaway.start(() => this.finish(true, ''), () => this.finish(false, 'The detonator never got away')); }
  }

  private updateGuard(dt: number) {
    if (!this.guard || !this.inHours()) { if (this.guard) this.guard.object.visible = false; return; }
    this.guard.object.visible = true;
    const wp = [{ x: CX - 14, z: CZ - 12 }, { x: CX + 14, z: CZ - 12 }, { x: CX + 14, z: CZ + 12 }, { x: CX - 14, z: CZ + 12 }][this.guardWp];
    const dx = wp.x - this.guardPos.x, dz = wp.z - this.guardPos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.6) this.guardWp = (this.guardWp + 1) % 4;
    else {
      const s = 2.2 * dt;
      this.guardPos.x += (dx / d) * s; this.guardPos.z += (dz / d) * s;
      this.guard.object.rotation.y = Math.atan2(dx, dz);
    }
    this.guard.object.position.set(this.guardPos.x, 0, this.guardPos.z);
    try { this.guard.update(dt); } catch { /* model not ready */ }
    if (!this.active || this.guardCd > 0) return;
    this.guardCd = Math.max(0, this.guardCd - dt);
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.guardPos.x, p.z - this.guardPos.z) < 4 && !this.game.player.vehicle) {
      this.guardCd = SPOT_CD;
      this.timeLeft -= SPOT_COST;
      this.game.wanted?.addHeat(40);
      this.game.hud.toast('SPOTTED BY THE GUARD', `-${SPOT_COST} seconds - break line of sight`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    this.updateGuard(dt);
    if (this.guardCd > 0) this.guardCd = Math.max(0, this.guardCd - dt);
    if (!this.inHours()) {
      this.ring.setVisible(false);
      if (this.active) this.finish(false, 'The factory locked up for the night');
      else if (pd2 < 3600) this.setHud('FIREWORKS FACTORY HEIST - open 19:00-02:00');
      else this.setHud('');
      return;
    }
    const interact = (this.game as any).interact;
    if (!this.active) {
      this.ring.setVisible(false);
      if (!this.game.dead && !this.game.player.vehicle && pd2 < 900 && interact?.offer) {
        interact.offer({
          id: 'fireworks-heist-start', x: this.entryX, y: 1, z: this.entryZ, r: 6, priority: 6,
          label: 'Start the Fireworks Heist - 4 crates, 4 minutes',
          act: () => this.start(),
        });
      }
      this.setHud(pd2 < 3600 && !this.fuseLit ? 'Hold at each crate stack - dodge the guard' : '');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the guard locks the yard'); return; }
    const cur = STACKS[this.idx];
    if (!cur) { this.finish(true, ''); return; }
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(cur.x, 0.06, cur.z, 2.2 + Math.sin(this.game.time * 4) * 0.25);
    this.ring.setColor(this.game.wanted?.level > 0 ? 0xffd23f : 0xff8a3a);
    this.ring.setVisible(true);
    if (!this.game.dead && !this.game.player.vehicle && interact?.offer) {
      interact.offer({
        id: 'fireworks-heist-crate', x: cur.x, y: 1, z: cur.z, r: 4, priority: 9, hold: HOLD_S,
        label: `Stack crate ${this.idx + 1}/4 - ${PAY.petty} dollars${this.game.wanted?.level > 0 ? ' (+25% wanted bonus)' : ''}`,
        act: () => this.stackCrate(this.idx),
      });
    }
    this.setHud(`FIREWORKS HEIST - ${Math.ceil(this.timeLeft)} s - crates ${this.idx}/4`);
    if (this.game.dead || pd2 > 90000) this.finish(false, 'You left the yard');
  }

  busy(): boolean { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, stacked: this.idx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), fuseLit: this.fuseLit, hours: this.inHours() }; }

  dispose() {
    this.disposed = true;
    this.getaway.dispose();
    this.active = false;
    this.ring.remove();
    this.hud?.remove();
    this.crateBatch?.dispose();
    for (const h of this.dressingCrates) h.remove();
    this.dressingCrates.length = 0;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.fuseMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).fireworksHeist;
  }
}
