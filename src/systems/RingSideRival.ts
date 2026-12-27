import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -272, CZ = 392;
const NEAR = 300;
const OPEN_H = 19, CLOSE_H = 23;
const BOUT_TIME = 240;
const NEED = 5;
const RING_R = 3.4;
const TOP = 0.28;

export class RingSideRival implements System {
  static anchor = { x: -272, z: 392, r: 140 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private westDisc: InstHandle | null = null;
  private eastDisc: InstHandle | null = null;
  private entryRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3355', size: 9 };
  private disposed = false;
  private active = false;
  private knocked = false;
  private knockedT = 0;
  private hits = 0;
  private remaining = 0;
  private lean = 1;
  private shownLean = 99;
  private cooldown = 0;
  private tickAcc = 0;
  private rivalX = 0;
  private rivalZ = 0;
  private hasCityPeds = false;
  private rival: CharacterModel | null = null;
  private corner: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).ringSideRival = this;
    const peds = (game as any).pedestrians?.peds;
    this.hasCityPeds = Array.isArray(peds) && peds.length > 0;
    this.group.name = 'ring-side-rival';
    this.game.gfx.scene.add(this.group);
    this.buildRing();
    this.buildDressing();
    this.entryRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4.6, color: 0xff3355, owner: this.group });
    this.westDisc = inst.add('disc', { x: CX - 2.9, y: TOP + 0.05, z: CZ, scale: 0.9, color: 0xff4433, owner: this.group, visible: false });
    this.eastDisc = inst.add('disc', { x: CX + 2.9, y: TOP + 0.05, z: CZ, scale: 0.9, color: 0x3cdc5a, owner: this.group, visible: false });
    this.makePeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'ringside', name: 'RING SIDE', glyph: 'R', bg: '#a51e3a',
      rows: () => [
        { t: 'Ring-Side Rival', s: this.active ? `Strikes ${this.hits}/${NEED} - ${Math.ceil(this.remaining)}s left - lean ${this.lean < 0 ? 'west' : 'east'}` : this.isOpen() ? 'Open 19:00-23:00 - read the lean, strike the open side' : 'Closed - opens 19:00', c: '#ff9db0' },
        { t: 'Start a bout', s: `${PAY.job} dollars a clean strike`, act: () => this.start() },
      ],
    });
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private pushPart(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, color: number, ry = 0) {
    geo.rotateY(ry);
    geo.translate(x, y, z);
    const n = geo.attributes.position.count;
    const arr = new Float32Array(n * 3);
    const c = new THREE.Color(color);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(geo);
  }

  private buildRing() {
    const parts: THREE.BufferGeometry[] = [];
    const half = RING_R + 0.4;
    this.pushPart(parts, new THREE.BoxGeometry(half * 2, 0.28, half * 2).toNonIndexed(), CX, 0.14, CZ, 0x3a3f46);
    this.pushPart(parts, new THREE.BoxGeometry(RING_R * 2, 0.06, RING_R * 2).toNonIndexed(), CX, TOP + 0.02, CZ, 0xd8d2c4);
    this.pushPart(parts, new THREE.BoxGeometry(RING_R * 2, 0.06, RING_R * 2).toNonIndexed(), CX - 1.4, TOP + 0.03, CZ - 1.4, 0xb03a3a);
    this.pushPart(parts, new THREE.BoxGeometry(RING_R * 2, 0.06, RING_R * 2).toNonIndexed(), CX + 1.4, TOP + 0.03, CZ + 1.4, 0x2f4a8a);
    const corners: Array<[number, number]> = [[-half, -half], [half, -half], [-half, half], [half, half]];
    for (const [ox, oz] of corners) {
      this.pushPart(parts, new THREE.CylinderGeometry(0.11, 0.13, 1.45, 10).toNonIndexed(), CX + ox, 0.72, CZ + oz, 0x8c9096);
      this.pushPart(parts, new THREE.BoxGeometry(0.3, 0.12, 0.3).toNonIndexed(), CX + ox, 0.06, CZ + oz, 0x22242a);
      this.pushPart(parts, new THREE.BoxGeometry(0.24, 0.1, 0.24).toNonIndexed(), CX + ox, 1.45, CZ + oz, 0xff3355);
    }
    const heights = [0.78, 1.12, 1.44];
    const ropeCols = [0xff4433, 0xf2ead8, 0x2f6fd8];
    for (let h = 0; h < 3; h++) {
      this.pushPart(parts, new THREE.BoxGeometry(half * 2, 0.07, 0.07).toNonIndexed(), CX, heights[h], CZ - half, ropeCols[h]);
      this.pushPart(parts, new THREE.BoxGeometry(half * 2, 0.07, 0.07).toNonIndexed(), CX, heights[h], CZ + half, ropeCols[h]);
      this.pushPart(parts, new THREE.BoxGeometry(0.07, 0.07, half * 2).toNonIndexed(), CX - half, heights[h], CZ, ropeCols[h]);
      this.pushPart(parts, new THREE.BoxGeometry(0.07, 0.07, half * 2).toNonIndexed(), CX + half, heights[h], CZ, ropeCols[h]);
    }
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * Math.PI * 2;
      this.pushPart(parts, new THREE.CylinderGeometry(0.07, 0.07, 0.5, 8).toNonIndexed(), CX + Math.cos(a) * 2.2, 0.25, CZ + Math.sin(a) * 2.2, 0xffd23f);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.hero = true;
    this.group.add(mesh);
  }

  private buildDressing() {
    props.add(this.group, 'stage', { x: CX + 11, z: CZ, rotY: -Math.PI / 2, text: 'RING SIDE', color: 0xa51e3a });
    props.add(this.group, 'floodlight', { x: CX - 10, z: CZ + 4, rotY: 0.6, color: 0xffe9a8 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 6.5, text: 'RING', color: 0xff3355 });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 8, color: 0xffe9a8 });
    props.add(this.group, 'lamp', { x: CX + 6, z: CZ + 8, color: 0xffe9a8 });
    props.add(this.group, 'crates', { x: CX - 8, z: CZ + 7, rotY: 0.3, color: 0xd8a24a });
    props.add(this.group, 'barrels', { x: CX + 8, z: CZ + 7, rotY: -0.2, color: 0x2f8f5b });
    props.add(this.group, 'cones', { x: CX - 5, z: CZ + 5, rotY: Math.PI / 2, color: 0xff7a2a });
    props.add(this.group, 'cones', { x: CX + 5, z: CZ + 5, rotY: -Math.PI / 2, color: 0xff7a2a });
  }

  private makePeds() {
    this.rival = new CharacterModel(MODELS.man);
    this.rival.applyLook(randomLook('gang', false, () => 0.31));
    this.rival.object.position.set(CX, TOP, CZ);
    this.rival.whenReady.then(() => this.rival?.play('idle', 0)).catch(() => {});
    this.group.add(this.rival.object);
    this.corner = new CharacterModel(MODELS.woman);
    this.corner.applyLook(randomLook('casual', true, () => 0.57));
    this.corner.object.position.set(CX + 5.6, 0, CZ + 2.5);
    this.corner.object.rotation.y = -0.8;
    this.corner.whenReady.then(() => this.corner?.play('idle', 0)).catch(() => {});
    this.group.add(this.corner.object);
  }

  private sound(ok: boolean) {
    const audio = (this.game as any).audio;
    if (audio?.play) {
      try { audio.play(ok ? '/assets/audio/kenney-interface-sounds/bong_001.ogg' : '/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
    }
  }

  private applyLean() {
    if (this.shownLean === this.lean) return;
    this.shownLean = this.lean;
    const westOpen = this.lean > 0;
    this.westDisc?.setColor(westOpen ? 0x3cdc5a : 0xff4433);
    this.eastDisc?.setColor(westOpen ? 0xff4433 : 0x3cdc5a);
  }

  start() {
    if (this.active || !this.isOpen() || this.disposed || this.game.dead || this.game.player.vehicle) return;
    this.active = true;
    this.knocked = false;
    this.hits = 0;
    this.remaining = BOUT_TIME;
    this.lean = Math.random() < 0.5 ? -1 : 1;
    this.shownLean = 99;
    this.rivalX = 0; this.rivalZ = 0;
    this.cooldown = 0; this.tickAcc = 0;
    this.westDisc?.setVisible(true);
    this.eastDisc?.setVisible(true);
    this.applyLean();
    this.rival?.play('idle', 0.1);
    this.game.bus.emit('mission', { kind: 'start', id: 'ring-side-rival', text: 'Read the lean, strike the open side - 5 clean strikes' });
    this.game.hud.toast('BOUT ON', `5 clean strikes - rival leans ${this.lean < 0 ? 'WEST' : 'EAST'}`);
    this.sound(true);
  }

  private strike() {
    if (!this.active || this.knocked || this.cooldown > 0) return;
    const p = this.game.player.position;
    const side = p.x < CX + this.rivalX ? -1 : 1;
    this.cooldown = 0.9;
    this.game.player.notifyPunch?.();
    if (side === -this.lean) {
      this.hits++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'clean ring strike' });
      this.game.hud.toast('CLEAN STRIKE', `+${PAY.job} dollars - ${this.hits}/${NEED} - rival leans the other way`);
      this.sound(true);
      this.rival?.play('hit', 0.05, true);
      const dx = this.rivalX - (p.x - CX), dz = this.rivalZ - (p.z - CZ);
      const len = Math.hypot(dx, dz) || 1;
      this.rivalX = Math.max(-2.2, Math.min(2.2, this.rivalX + (dx / len) * 0.7));
      this.rivalZ = Math.max(-2.2, Math.min(2.2, this.rivalZ + (dz / len) * 0.7));
      this.lean = -this.lean;
      this.applyLean();
      if (this.hits >= NEED) this.knockdown();
    } else {
      this.remaining -= 10;
      this.cooldown = 1.2;
      this.game.hud.toast('BLOCKED', 'The ropes take it - 10 seconds lost');
      this.game.hud.toast('READ THE LEAN', `Rival leans ${this.lean < 0 ? 'WEST' : 'EAST'} - strike ${this.lean < 0 ? 'EAST' : 'WEST'}`);
      this.sound(false);
      this.rival?.play('punch', 0.05, true);
      this.game.player.notifyHit?.();
      const dx = p.x - (CX + this.rivalX), dz = p.z - (CZ + this.rivalZ);
      const len = Math.hypot(dx, dz) || 1;
      p.x += (dx / len) * 0.6; p.z += (dz / len) * 0.6;
      if (this.remaining <= 0) this.finish(false);
    }
  }

  private knockdown() {
    this.knocked = true;
    this.knockedT = 2.5;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ring knockdown' });
    this.game.hud.toast('KNOCKDOWN', `+${PAY.gig} dollars - the rival goes down`);
    this.sound(true);
    this.rival?.play('die', 0.05, true);
    this.game.bus.emit('mission', { kind: 'pass', id: 'ring-side-rival' });
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.knocked = false;
    this.rivalX = 0; this.rivalZ = 0;
    this.westDisc?.setVisible(false);
    this.eastDisc?.setVisible(false);
    this.rival?.play('idle', 0.1);
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ring-side-rival' });
      this.game.hud.toast('BOUT OVER', `${this.hits}/${NEED} clean strikes`);
    }
    this.setHud('');
  }

  stop(ok = false) { if (this.active) this.finish(ok); else this.setHud(''); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const dist2 = (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ);

    if (dx * dx + dz * dz < 120 * 120) {
      if (this.rival) {
        this.rival.object.position.set(CX + this.rivalX, TOP, CZ + this.rivalZ);
        this.rival.object.rotation.y = Math.atan2(p.x - (CX + this.rivalX), p.z - (CZ + this.rivalZ));
        this.rival.object.rotation.z = this.knocked ? 0 : this.active ? this.lean * 0.28 : 0;
        this.rival.update(d);
      }
      this.corner?.update(d);
    }

    if (this.cooldown > 0) this.cooldown -= d;

    if (this.active) {
      this.remaining -= d;
      if (this.knocked) {
        this.knockedT -= d;
        if (this.knockedT <= 0) { this.finish(true); return; }
      } else if (this.remaining <= 0) { this.finish(false); return; }
      this.tickAcc += d;
      if (this.tickAcc >= 1) {
        this.tickAcc = 0;
        if (!this.knocked) { this.lean = -this.lean; this.applyLean(); }
      }
      this.setHud(this.knocked ? `KNOCKDOWN - ${this.hits}/${NEED}` : `RING ${this.hits}/${NEED} - ${Math.ceil(this.remaining)}s - LEANS ${this.lean < 0 ? 'WEST' : 'EAST'} - OPEN ${this.lean < 0 ? 'EAST' : 'WEST'}`);
      this.game.frameBlips.push(this.blip);
      const rd = (p.x - (CX + this.rivalX)) ** 2 + (p.z - (CZ + this.rivalZ)) ** 2;
      if (onFoot && this.cooldown <= 0 && rd < 3.4 * 3.4 && dist2 < (RING_R + 0.6) * (RING_R + 0.6)) {
        const side = p.x < CX + this.rivalX ? 'WEST' : 'EAST';
        (this.game as any).interact?.offer({
          id: 'ring-side-strike', x: CX + this.rivalX, y: 1, z: CZ + this.rivalZ, r: 3.4, priority: 4,
          label: `Strike the ${side} side`,
          act: () => this.strike(),
        });
      }
      return;
    }

    this.setHud(dist2 < 64 && !this.isOpen() ? 'RING SIDE - OPENS 19:00' : '');
    if (onFoot && dist2 < 64) {
      if (this.isOpen()) {
        (this.game as any).interact?.offer({
          id: 'ring-side-start', x: CX, y: 1, z: CZ, r: 8, priority: 3,
          label: `Start a bout - ${PAY.job} dollars a clean strike`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
      }
    } else if (this.isOpen() && dist2 < 400) {
      this.game.frameBlips.push(this.blip);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hits: this.hits, need: NEED, lean: this.lean, remaining: Math.ceil(this.remaining), open: this.isOpen(), busy: this.active, cityPeds: this.hasCityPeds };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.entryRing?.remove();
    this.westDisc?.remove();
    this.eastDisc?.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).ringSideRival;
  }
}
