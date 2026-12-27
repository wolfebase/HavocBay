import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -451, CZ = 438; // beach park, 55 x 55 m flat plot - pool 22 x 16 m, clear of the fountain and roads (x/z lines 82 apart)
const OPEN_H = 10, CLOSE_H = 20;
const NEAR = 400;
const SESSION = 240;
const HOLD_S = 1.5;
const CATCH_R = 3;
const CATCH_COST_S = 10;
const GUARD_SPEED = 3.2;

interface VaultDef { x: number; z: number; }
interface Vault { def: VaultDef; cracked: boolean; mesh: THREE.Mesh | null; ring: InstHandle | null; }

const VAULT_DEFS: VaultDef[] = [
  { x: CX - 7, z: CZ - 4 },
  { x: CX - 2, z: CZ + 3 },
  { x: CX + 6, z: CZ - 3 },
  { x: CX + 3, z: CZ + 4 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const ng = g.toNonIndexed();
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz));
  m.setPosition(x, y, z);
  ng.applyMatrix4(m);
  list.push(tint(ng, hex));
}

export class DeepEndDiveHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private hubRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#38e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private vaults: Vault[] = [];
  private guard: CharacterModel | null = null;
  private guardX = CX; private guardZ = CZ - 4; private guardYaw = 0;
  private catchCd = 0; private patrolT = 0; private fleeT = 0;
  private completions = 0;
  private hasDeepEnd = false;
  private hasSwim = false;

  constructor(private game: Game) {
    (game as any).deepEndDiveHeist = this;
    this.group.name = 'deep-end-dive-heist';
    this.game.gfx.scene.add(this.group);
    try {
      this.hasDeepEnd = !!this.game.feature('RoomDeepEnd');
      this.hasSwim = !!(this.game.feature('NightSwim') || (game as any).swimming);
    } catch { /* features optional */ }
    this.buildPoolKit();
    // Rest front: only the DIVE sign (2 m clear of the deck edge) plus the pool's one 3 m ring.
    props.add(this.group, 'sign', { x: CX - 13.5, z: CZ - 2.5, rotY: -Math.PI / 2, text: 'DIVE', color: 0x38e0ff });
    try { this.hubRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0x38e0ff, owner: this.group }); } catch { this.hubRing = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endSession(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'diveheist', name: 'DIVE HEIST', glyph: 'D', bg: '#0b5f7a',
        rows: () => [
          { t: 'Deep End Dive Heist', s: this.active ? `${this.crackedCount()}/4 cracked - ${Math.ceil(this.timeLeft)}s left` : `10:00-20:00 - crack 4 pool vaults for ${PAY.big} dollars`, c: '#aef2ff' },
          { t: 'Start dive heist', s: this.active ? 'Dive running' : 'Hold to crack each vault', act: () => this.startSession() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildPoolKit() {
    const parts: THREE.BufferGeometry[] = [];
    // Grey-stone deck, pool basin and thin white rim (one merged mesh; water is separate)
    part(parts, new THREE.BoxGeometry(22, 0.3, 16), 0x8f8f8a, CX, -0.15, CZ);
    part(parts, new THREE.BoxGeometry(18, 0.4, 12), 0x6a7a82, CX, 0.05, CZ);
    part(parts, new THREE.BoxGeometry(17.8, 0.35, 0.4), 0xf2f0e8, CX, 0.2, CZ - 6.1);
    part(parts, new THREE.BoxGeometry(17.8, 0.35, 0.4), 0xf2f0e8, CX, 0.2, CZ + 6.1);
    part(parts, new THREE.BoxGeometry(0.4, 0.35, 12.2), 0xf2f0e8, CX - 9.1, 0.2, CZ);
    part(parts, new THREE.BoxGeometry(0.4, 0.35, 12.2), 0xf2f0e8, CX + 9.1, 0.2, CZ);
    // White diving board, ladders, lane lines
    part(parts, new THREE.BoxGeometry(1.1, 0.15, 3.0), 0xf2f0e8, CX - 8, 0.85, CZ - 8.1);
    part(parts, new THREE.BoxGeometry(0.15, 0.8, 0.15), 0x666666, CX - 8.4, 0.4, CZ - 8.9);
    part(parts, new THREE.BoxGeometry(0.15, 0.8, 0.15), 0x666666, CX - 7.6, 0.4, CZ - 8.9);
    for (let i = 0; i < 3; i++) part(parts, new THREE.BoxGeometry(0.25, 0.05, 11), 0xffffff, CX - 6 + i * 6, 0.21, CZ);
    // Navy umbrella + deck chairs, fence posts around the deck
    part(parts, new THREE.CylinderGeometry(0.08, 0.08, 2.4, 6), 0x8a5a3a, CX - 10, 1.2, CZ + 5.5);
    part(parts, new THREE.ConeGeometry(2.1, 0.7, 8), 0x2a4a7a, CX - 10, 2.5, CZ + 5.5);
    for (let i = 0; i < 3; i++) {
      part(parts, new THREE.BoxGeometry(1.6, 0.15, 0.7), 0x2a4a7a, CX + 10, 0.35, CZ - 5 + i * 4);
      part(parts, new THREE.BoxGeometry(0.7, 0.7, 1.4), 0x2a4a7a, CX + 10, 0.7, CZ - 5 + i * 4, -0.5);
    }
    for (let i = 0; i < 7; i++) {
      part(parts, new THREE.BoxGeometry(0.18, 1.6, 0.18), 0x9a9a9a, CX - 10 + i * 3.33, 0.8, CZ - 7.9);
      part(parts, new THREE.BoxGeometry(0.18, 1.6, 0.18), 0x9a9a9a, CX - 10 + i * 3.33, 0.8, CZ + 7.9);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Dark teal water, its own material for the low roughness.
    const water = new THREE.Mesh(new THREE.BoxGeometry(17, 0.08, 11), mats.std({ color: 0x2a6a78, roughness: 0.15 }));
    water.position.set(CX, 0.16, CZ);
    water.receiveShadow = true;
    this.group.add(water);
  }

  private buildVault(def: VaultDef): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(1.5, 0.9, 1.1), 0x4a5560, 0, 0.45, 0);
    part(parts, new THREE.BoxGeometry(1.6, 0.15, 1.2), 0xffd23f, 0, 0.95, 0);
    part(parts, new THREE.BoxGeometry(0.7, 0.7, 0.12), 0x2b3238, 0, 0.5, 0.58);
    part(parts, new THREE.BoxGeometry(0.35, 0.35, 0.15), 0xffd23f, 0, 0.5, 0.62);
    part(parts, new THREE.BoxGeometry(1.7, 0.1, 1.3), 0x2a6a78, 0, 0.05, 0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.9, 1.1), mats.std({ color: 0x4a5560 }));
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.4 }));
    mesh.position.set(def.x, 0, def.z);
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
    return mesh;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, volume = 0.45) {
    try { (this.game as any).audio?.play?.(path, { volume }); } catch { /* audio optional */ }
  }
  private crackedCount(): number { let n = 0; for (const v of this.vaults) if (v.cracked) n++; return n; }
  private currentVault(): Vault | null { for (const v of this.vaults) if (!v.cracked) return v; return null; }

  private startSession() {
    if (this.active || !this.open() || this.game.dead || this.game.player.vehicle) return;
    this.vaults = VAULT_DEFS.map((d) => ({ def: d, cracked: false, mesh: null, ring: null }));
    for (const v of this.vaults) {
      v.mesh = this.buildVault(v.def);
      try { v.ring = inst.add('ring', { x: v.def.x, y: 0.06, z: v.def.z, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false }); } catch { v.ring = null; }
    }
    this.active = true; this.timeLeft = SESSION;
    this.catchCd = 0; this.fleeT = 0; this.patrolT = 0;
    this.guardX = CX; this.guardZ = CZ - 4; this.guardYaw = 0;
    this.spawnGuard();
    this.game.bus.emit('mission', { kind: 'start', id: 'deep-end-dive-heist', text: 'Crack 4 pool vaults' });
    const src = this.hasSwim ? 'The pool is full - the vaults are under it' : this.hasDeepEnd ? 'The Deep End crew left vaults under the pool' : 'The pool is full - the vaults are under it';
    this.game.hud.toast('DIVE HEIST', `${src} - 4 vaults, ${SESSION / 60} minutes`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private spawnGuard() {
    if (this.guard) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('beach', false, () => 0.61));
      m.object.position.set(this.guardX, 0, this.guardZ);
      m.whenReady.then(() => { if (!this.disposed && this.active) m.play('walk', 0); }).catch(() => {});
      this.group.add(m.object);
      this.guard = m;
    } catch { this.guard = null; }
  }
  private removeGuard() {
    if (this.guard) { try { this.group.remove(this.guard.object); } catch { /* gone */ } this.guard = null; }
  }

  private crackCurrent() {
    const v = this.currentVault();
    if (!v || this.disposed) return;
    v.cracked = true;
    if (v.mesh) v.mesh.visible = false;
    if (v.ring) v.ring.setVisible(false);
    const wanted = this.wantedLevel() > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'deep end dive heist vault' });
    this.game.hud.toast('VAULT CRACKED', `+${pay} dollars${wanted ? ' (wanted bonus +25%)' : ''} - ${this.crackedCount()}/4`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    if (this.crackedCount() === this.vaults.length) this.finish(true);
  }

  private finish(win: boolean) {
    if (!this.active) return;
    if (win) {
      this.completions++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'deep end dive heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'deep-end-dive-heist' });
      this.game.hud.toast('DIVE HEIST DONE', `+${PAY.big} dollars banked - clean dive`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'deep-end-dive-heist' });
      this.game.hud.toast('DIVE HEIST FAILED', 'The pool keeps its secrets - try again in daylight');
    }
    this.endSession(win);
  }

  private endSession(_win: boolean) {
    if (!this.active && this.vaults.length === 0) return;
    this.active = false;
    for (const v of this.vaults) {
      if (v.mesh) { this.group.remove(v.mesh); v.mesh.geometry.dispose(); v.mesh = null; }
      v.ring?.remove(); v.ring = null;
    }
    this.vaults = [];
    this.removeGuard();
    this.setHud('');
  }

  private updateGuard(dt: number) {
    if (!this.guard || !this.active) return;
    this.catchCd = Math.max(0, this.catchCd - dt);
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - this.guardX, p.z - this.guardZ);
    if (pd < CATCH_R && this.catchCd <= 0 && !this.game.player.vehicle && !this.game.dead) {
      this.catchCd = 15;
      this.fleeT = 6;
      this.timeLeft = Math.max(0, this.timeLeft - CATCH_COST_S);
      this.game.hud.toast('LIFEGUARD SPOTTED YOU', `Caught in the deep end - ${CATCH_COST_S} seconds lost`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
    }
    let tx: number, tz: number;
    if (this.fleeT > 0) {
      this.fleeT -= dt;
      const away = Math.atan2(this.guardX - p.x, this.guardZ - p.z);
      tx = this.guardX + Math.sin(away) * 14; tz = this.guardZ + Math.cos(away) * 14;
    } else {
      const cur = this.currentVault();
      if (cur && pd < 18) { tx = cur.def.x + Math.cos(this.patrolT) * 5; tz = cur.def.z + Math.sin(this.patrolT) * 5; }
      else { tx = CX + Math.cos(this.patrolT) * 8; tz = CZ + Math.sin(this.patrolT) * 6; this.patrolT += dt * 0.25; }
    }
    const dx = tx - this.guardX, dz = tz - this.guardZ;
    const d = Math.hypot(dx, dz);
    if (d > 0.01) {
      const step = Math.min(d, GUARD_SPEED * dt);
      this.guardX += (dx / d) * step; this.guardZ += (dz / d) * step;
      this.guardYaw = Math.atan2(dx, dz);
    }
    this.guard.object.position.set(this.guardX, 0, this.guardZ);
    this.guard.object.rotation.y = this.guardYaw;
    this.guard.update(dt);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    const inRange = camD2 < NEAR * NEAR;
    this.group.visible = inRange;
    if (this.hubRing) this.hubRing.setVisible(inRange && !this.active);
    if (!inRange) { if (!this.active) this.setHud(''); return; }
    if (!this.open()) {
      if (this.active) this.endSession(false);
      this.setHud(`DEEP END DIVE HEIST - pool open ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    if (!this.active) {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'deep-end-dive-heist-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Start dive heist - 4 vaults, ${SESSION / 60} min, finish pays ${PAY.big} dollars`,
          act: () => this.startSession(),
        });
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    const v = this.currentVault();
    for (const vault of this.vaults) {
      if (!vault.ring) continue;
      vault.ring.setVisible(vault === v);
      if (vault === v) vault.ring.setColor(this.wantedLevel() > 0 ? 0xffd23f : 0x38e0ff);
    }
    if (v) {
      this.blip.x = v.def.x; this.blip.z = v.def.z;
      this.blip.color = this.wantedLevel() > 0 ? '#ffd23f' : '#38e0ff';
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - v.def.x) ** 2 + (p.z - v.def.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'deep-end-dive-heist-crack', x: v.def.x, y: 1, z: v.def.z, r: 4, priority: 6, hold: HOLD_S,
          label: `Hold to crack the pool vault - +${this.wantedLevel() > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.crackCurrent(),
        });
      }
      this.setHud(`DIVE ${this.crackedCount()}/4 - next vault ${Math.ceil(this.timeLeft)}s left${this.catchCd > 0 ? ' - LIFEGUARD ALERTED' : ''}`);
    } else this.setHud('');
    this.updateGuard(dt);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      open: this.open(),
      timeLeft: Math.ceil(this.timeLeft),
      cracked: this.crackedCount(),
      guard: !!this.guard,
      completions: this.completions,
      deepEnd: this.hasDeepEnd,
      swim: this.hasSwim,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.active || this.vaults.length) this.endSession(false);
    this.setHud('');
    this.hubRing?.remove(); this.hubRing = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).deepEndDiveHeist;
  }
}
