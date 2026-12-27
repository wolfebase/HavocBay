import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -352, CZ = 216; // docks yard (55x55 around -369, 205), old -150,184 was inside a building
const GUARD_X = -354.2, GUARD_Z = 216;
const ATM_X = -351.2;
const ATM_Z = [211, 216, 221];
const VIEW = 13, HALF = 0.55; // sight / blind cone length and half-angle
const NEAR = 300;
const OPEN_H = 18, CLOSE_H = 23;
const PENALTY = 10;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const gn = g.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = gn.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  gn.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return gn;
}
function angleDiff(a: number, b: number): number { return Math.atan2(Math.sin(a - b), Math.cos(a - b)); }

export class PaydayPhantom implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private guard: CharacterModel;
  private cone: THREE.Mesh;
  private coneMat: THREE.MeshBasicMaterial;
  private rings: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 8 };
  private disposed = false;
  private active = false;
  private allSkimmed = false;
  private skimmed = [false, false, false];
  private skims = 0;
  private lastSide: 'E' | 'W' | '' = '';
  private cooldown = 0;
  private turnLock = 0;
  private frozenYaw = 0;
  private phase = 0;
  private yaw = -Math.PI / 2;
  private checkAcc = 0;
  private inBlind = false;
  private seen = false;
  private coneState = 0; // 0 idle, 1 blind, 2 seen
  private ringsPlaced = false;
  private _pm = new THREE.Matrix4();
  private _ps = new THREE.Matrix4();
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).paydayPhantom = this;
    void (game as any).wanted?.level; void game.player?.position; void game.player?.cash; // verified first
    this.group.name = 'payday-phantom';
    game.gfx.scene.add(this.group);
    this.build();
    this.guard = new CharacterModel(MODELS.man);
    this.guard.applyLook(randomLook('police', false, () => 0.37));
    this.guard.object.position.set(GUARD_X, 0, GUARD_Z);
    this.guard.whenReady.then(() => this.guard.play('idle', 0)).catch(() => {});
    this.group.add(this.guard.object);
    this.coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
    this.myMats.push(this.coneMat);
    const cg = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    this.myGeos.push(cg);
    this.cone = new THREE.Mesh(cg, this.coneMat);
    this.cone.position.set(GUARD_X, 0.08, GUARD_Z);
    this.group.add(this.cone);
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6) });
    this.rings.setColorAt(0, new THREE.Color(0x35e0ff));
    this.rings.setColorAt(1, new THREE.Color(0x35e0ff));
    this.rings.setColorAt(2, new THREE.Color(0x35e0ff));
    this.rings.setColorAt(3, new THREE.Color(0xffd23f));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const wall = tint(new THREE.BoxGeometry(0.4, 2.6, 15), 0x3a3f47); wall.translate(-350.4, 1.3, CZ); parts.push(wall);
    const roof = tint(new THREE.BoxGeometry(1.4, 0.18, 15.4), 0x22252b); roof.translate(-350.4, 2.68, CZ); parts.push(roof);
    for (const z of ATM_Z) {
      const body = tint(new THREE.BoxGeometry(0.62, 1.55, 1.05), 0x1d4f8a); body.translate(ATM_X, 0.78, z); parts.push(body);
      const trim = tint(new THREE.BoxGeometry(0.66, 0.12, 1.1), 0xffd23f); trim.translate(ATM_X, 1.6, z); parts.push(trim);
      const foot = tint(new THREE.BoxGeometry(0.8, 0.1, 1.2), 0x15171a); foot.translate(ATM_X, 0.05, z); parts.push(foot);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (const z of ATM_Z) props.add(this.group, 'neon', { x: ATM_X - 0.35, y: 1.18, z, rotY: -Math.PI / 2, scale: 0.35, text: 'ATM', color: 0x35e0ff });
    props.add(this.group, 'stall', { x: -352.4, z: 223.6, rotY: Math.PI / 2, text: 'NIGHT CASH', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: -352.6, z: 209.2, rotY: 0, color: 0xffd98a });
    props.add(this.group, 'neon', { x: -350.55, y: 2.2, z: CZ, rotY: -Math.PI / 2, text: 'CASH', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: -352.2, z: 224.6, rotY: 0.3, color: 0x35e0ff });
    props.add(this.group, 'barrels', { x: -354.2, z: 223.2, rotY: -0.2, color: 0x2f8f5b });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.allSkimmed = false; this.skims = 0; this.lastSide = '';
    this.skimmed = [false, false, false]; this.cooldown = 0; this.turnLock = 0; this.phase = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'payday-phantom', text: 'Skim 3 ATMs from the blind side' });
    this.game.hud.toast('PAYDAY PHANTOM', 'Skim 3 ATMs unseen - watch his back');
    this.refreshRings();
  }

  stop() {
    this.active = false; this.allSkimmed = false; this.skims = 0; this.lastSide = '';
    this.skimmed = [false, false, false]; this.cooldown = 0; this.turnLock = 0;
    this.setHud('');
    this.refreshRings();
  }

  busy(): boolean { return this.active; }

  private sideOf(px: number): 'E' | 'W' { return px > GUARD_X ? 'E' : 'W'; }

  private check(px: number, pz: number): void {
    const dx = px - GUARD_X, dz = pz - GUARD_Z;
    const dist = Math.hypot(dx, dz);
    const toPlayer = Math.atan2(dx, dz);
    this.seen = dist < VIEW && Math.abs(angleDiff(toPlayer, this.yaw)) < HALF;
    this.inBlind = dist > 1.2 && dist < VIEW && Math.abs(angleDiff(toPlayer, this.yaw + Math.PI)) < HALF;
  }

  private skim(i: number) {
    if (!this.active || this.cooldown > 0 || this.skimmed[i]) return;
    const p = this.game.player?.position;
    if (!p) return;
    this.check(p.x, p.z);
    const side = this.sideOf(p.x);
    if (this.seen) {
      this.cooldown = PENALTY;
      try { this.game.wanted?.addHeat(20); } catch { /* heat optional */ }
      this.game.hud.toast('SPOTTED', 'Seen - 10 seconds and heat');
      return;
    }
    if (!this.inBlind) {
      this.game.hud.toast('NOT BLIND', 'Circle to the side his back faces');
      return;
    }
    if (side === this.lastSide) {
      this.cooldown = PENALTY; this.turnLock = PENALTY;
      this.frozenYaw = Math.sin(this.yaw) < 0 ? Math.PI / 2 : -Math.PI / 2;
      this.game.hud.toast('HE TURNED', 'Same side twice - 10 seconds');
      return;
    }
    this.skimmed[i] = true; this.skims++; this.lastSide = side;
    this.game.hud.toast(`SKIMMED ${this.skims}/3`, side === 'E' ? 'East blind side' : 'West blind side');
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'payday-phantom', text: `${this.skims}/3 ATMs` });
    if (this.skims >= 3) {
      this.allSkimmed = true;
      this.game.hud.toast('ALL THREE', 'Bank the heist at the start ring');
    }
    this.refreshRings();
  }

  private bank() {
    if (!this.active || !this.allSkimmed) return;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'payday phantom heist' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'payday-phantom' });
    this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars`);
    this.stop();
  }

  private refreshRings() {
    for (let i = 0; i < 3; i++) this.rings.setColorAt(i, new THREE.Color(this.skimmed[i] ? 0x3cdc5a : 0x35e0ff));
    this.rings.setColorAt(3, new THREE.Color(this.active ? 0xffd23f : 0x35e0ff));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private offerNear(x: number, z: number, r: number): boolean {
    const p = this.game.player?.position;
    if (!p || this.game.player?.vehicle || (this.game as any).dead) return false;
    return (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    const camNear = cdx * cdx + cdz * cdz < NEAR * NEAR;
    this.group.visible = camNear;
    if (!camNear) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.turnLock > 0) {
      this.turnLock -= dt;
      this.yaw += angleDiff(this.frozenYaw, this.yaw) * Math.min(1, dt * 4);
    } else {
      this.phase += dt * (Math.PI * 2 / 16);
      this.yaw = Math.sin(this.phase) * Math.PI / 2;
    }
    this.cone.position.set(GUARD_X, 0.08, GUARD_Z);
    this.cone.rotation.y = this.yaw;
    if (this.guard.object.visible !== camNear) this.guard.object.visible = camNear;
    this.guard.object.rotation.y = this.yaw;
    if (cdx * cdx + cdz * cdz < 120 * 120) this.guard.update(dt);
    // 10 Hz blind-spot check, only near the ATMs
    const p = this.game.player?.position;
    if (p && (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) < 625) {
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        this.check(p.x, p.z);
        const st = this.seen ? 2 : this.inBlind ? 1 : 0;
        if (st !== this.coneState) {
          this.coneState = st;
          this.coneMat.color.setHex(st === 2 ? 0xff4433 : st === 1 ? 0x3cdc5a : 0x66ff99);
        }
      }
    }
    // ring matrices: static except start-ring pulse while open/active
    if (!this.ringsPlaced) {
      this.ringsPlaced = true;
      const _m = new THREE.Matrix4();
      for (let i = 0; i < 3; i++) { _m.makeTranslation(ATM_X, 0.06, ATM_Z[i]); this.rings.setMatrixAt(i, _m); }
      _m.makeTranslation(CX - 0.5, 0.06, CZ); this.rings.setMatrixAt(3, _m);
      this.refreshRings();
    }
    if (this.active) {
      const pulse = 1.6 + Math.sin(this.game.time * 3) * 0.15;
      this._pm.makeTranslation(CX - 0.5, 0.06, CZ);
      this._pm.multiply(this._ps.makeScale(pulse, 1, pulse));
      this.rings.setMatrixAt(3, this._pm);
    }
    if (camNear && (this.active || this.open())) this.game.frameBlips.push(this.blip);
    if (!this.active) {
      if (this.open() && this.offerNear(CX - 0.5, CZ, 4.5)) {
        (this.game as any).interact?.offer({
          id: 'payday-phantom-start', x: CX - 0.5, y: 1, z: CZ, r: 4.5, priority: 3,
          label: 'Start ATM Phantom - skim 3 ATMs unseen',
          act: () => this.start(),
        });
      }
      this.setHud(this.open() ? '' : '');
      return;
    }
    if (this.allSkimmed) {
      if (this.offerNear(CX - 0.5, CZ, 4.5)) {
        (this.game as any).interact?.offer({
          id: 'payday-phantom-bank', x: CX - 0.5, y: 1, z: CZ, r: 4.5, priority: 3,
          label: `Bank the heist - ${PAY.heist} dollars`,
          act: () => this.bank(),
        });
      }
      this.setHud(`PHANTOM 3/3 - bank it`);
      return;
    }
    if (this.cooldown > 0) {
      this.setHud(`PHANTOM ${this.skims}/3 - wait ${Math.ceil(this.cooldown)}s`);
      return;
    }
    for (let i = 0; i < 3; i++) {
      if (this.skimmed[i]) continue;
      if (this.offerNear(ATM_X - 0.6, ATM_Z[i], 4.0)) {
        (this.game as any).interact?.offer({
          id: `payday-phantom-${i}`, x: ATM_X - 0.6, y: 1, z: ATM_Z[i], r: 4.0, priority: 3,
          label: this.inBlind ? `Skim ATM ${i + 1} - blind side` : `Skim ATM ${i + 1} - wait for his back`,
          act: () => this.skim(i),
        });
      }
    }
    this.setHud(this.inBlind ? `PHANTOM ${this.skims}/3 - blind side now` : `PHANTOM ${this.skims}/3 - use his blind spot`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      skims: this.skims, allSkimmed: this.allSkimmed, cooldown: Math.max(0, this.cooldown),
      inBlind: this.inBlind, seen: this.seen, yaw: +this.yaw.toFixed(2),
      playerCash: this.game.player?.cash ?? -1,
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.rings.dispose();
    this.hud?.remove();
    delete (this.game as any).paydayPhantom;
  }
}
