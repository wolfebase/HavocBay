import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint, keyHintCap } from '../ui/KeyHint';

const CX = 2200, CZ = -696;
const NEAR = 300;
const SESSION = 240;
const GOAL_T = 180;
const SACKS = 6;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class WaterwheelMill implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private gy = 42.3;
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private goodT = 0;
  private grace = 0;
  private speed = 12;
  private energy = 0;
  private sluice = 0.55;
  private sel = 0;
  private prevPick = 0;
  private neverLow = true;
  private stopT = 0;
  private feeds = 0;
  private awarded = false;
  private gateDown = false;
  private wheel!: THREE.Mesh;
  private wheelGeo!: THREE.BufferGeometry;
  private gate!: THREE.Mesh;
  private gateGeo!: THREE.BufferGeometry;
  private ringH!: InstHandle;
  private sacks: ReturnType<typeof inst.batch> | null = null;
  private sackT: number[] = new Array(SACKS).fill(0);
  private sackDirty = true;
  private zone = -1;
  private millers: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).waterwheelMill = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep default */ }
    this.group.name = 'waterwheel-mill';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) { const m = new THREE.Matrix4().makeRotationY(ry); g.applyMatrix4(m); }
    g.translate(x, y, z);
    parts.push(g);
  }

  private build() {
    const gy = this.gy;
    const wood: THREE.BufferGeometry[] = [];
    const stone: THREE.BufferGeometry[] = [];
    // Mill shed (east), sluice channel (west), axle posts, hopper frame.
    this.box(stone, 8, 3.4, 7, CX + 5, gy + 1.7, CZ - 3);
    this.box(wood, 8.8, 0.35, 7.8, CX + 5, gy + 3.6, CZ - 3);
    this.box(wood, 9.4, 0.3, 8.4, CX + 5, gy + 4.35, CZ - 3);
    this.box(stone, 10.4, 0.5, 3, CX - 7, gy + 0.25, CZ + 1);
    this.box(wood, 0.5, 4.6, 0.5, CX - 9.2, gy + 2.3, CZ + 0.2);
    this.box(wood, 0.5, 4.6, 0.5, CX - 9.2, gy + 2.3, CZ + 1.8);
    this.box(wood, 0.5, 4.6, 0.5, CX - 4.8, gy + 2.3, CZ + 0.2);
    this.box(wood, 0.5, 4.6, 0.5, CX - 4.8, gy + 2.3, CZ + 1.8);
    this.box(wood, 4.6, 1.1, 1.6, CX - 1.6, gy + 0.55, CZ + 5.5);
    this.box(wood, 0.25, 1.2, 1.8, CX - 3.6, gy + 0.6, CZ + 5.5);
    this.box(wood, 0.25, 1.2, 1.8, CX + 0.4, gy + 0.6, CZ + 5.5);
    const stoneGeo = mergeGeometries(stone, false); stone.forEach((g) => g.dispose());
    if (stoneGeo) { this.myGeos.push(stoneGeo); const m = new THREE.Mesh(stoneGeo, mats.look('concrete')); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    const woodGeo = mergeGeometries(wood, false); wood.forEach((g) => g.dispose());
    if (woodGeo) { this.myGeos.push(woodGeo); const m = new THREE.Mesh(woodGeo, mats.look('wood')); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    // Water strip in the sluice.
    const waterGeo = new THREE.BoxGeometry(10.2, 0.12, 2.2).toNonIndexed();
    this.myGeos.push(waterGeo);
    const water = new THREE.Mesh(waterGeo, mats.basic({ color: 0x2f9fd8 }));
    water.position.set(CX - 7, gy + 0.56, CZ + 1);
    water.castShadow = false; water.receiveShadow = true;
    this.group.add(water);
    // Wheel: two rims, spokes, paddles, hub - one merged mesh, spins on z.
    const parts: THREE.BufferGeometry[] = [];
    for (const zo of [-0.4, 0.4]) {
      const rim = new THREE.TorusGeometry(2.6, 0.13, 8, 28).toNonIndexed(); rim.translate(0, 0, zo); parts.push(rim);
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      for (const zo of [-0.4, 0.4]) {
        const sp = new THREE.BoxGeometry(0.18, 5.2, 0.18).toNonIndexed();
        const mm = new THREE.Matrix4().makeRotationZ(a).setPosition(0, 0, zo);
        sp.applyMatrix4(mm); parts.push(sp);
      }
      const pad = new THREE.BoxGeometry(1.15, 0.75, 0.95).toNonIndexed();
      const mm = new THREE.Matrix4().makeRotationZ(a).setPosition(Math.sin(a) * 2.6, Math.cos(a) * 2.6, 0);
      pad.applyMatrix4(mm); parts.push(pad);
    }
    const hub = new THREE.CylinderGeometry(0.3, 0.3, 1.3, 12).toNonIndexed(); hub.rotateX(Math.PI / 2); parts.push(hub);
    const wheelGeo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (wheelGeo) {
      this.myGeos.push(wheelGeo); this.wheelGeo = wheelGeo;
      this.wheel = new THREE.Mesh(wheelGeo, mats.std({ color: 0x8a5a2e, roughness: 0.75 }));
      this.wheel.position.set(CX - 7, gy + 2.9, CZ + 1);
      this.wheel.castShadow = false;
      this.group.add(this.wheel);
    }
    // Floodgate board: up while running, drops when the wheel stalls.
    this.gateGeo = new THREE.BoxGeometry(0.28, 2.3, 2.3).toNonIndexed();
    this.myGeos.push(this.gateGeo);
    this.gate = new THREE.Mesh(this.gateGeo, mats.std({ color: 0x5a3a1e, roughness: 0.8 }));
    this.gate.position.set(CX - 12.4, gy + 1.35, CZ + 1);
    this.gate.castShadow = false;
    this.group.add(this.gate);
    this.ringH = inst.add('ring', { x: CX - 7, y: gy + 0.12, z: CZ + 1, scale: 4.4, color: 0x888888, owner: this.group });
    // 6 sacks in one inst batch, in the hopper row.
    this.sacks = inst.batch('box', SACKS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.72, 0.55), color: 0xd8c49a });
    this.updateSacks();
    props.add(this.group, 'stall', { x: CX + 10.5, y: gy, z: CZ + 5.5, rotY: -0.3, text: 'WHEEL\nMILL', color: 0x35a0d8 });
    props.add(this.group, 'crates', { x: CX + 8.5, y: gy, z: CZ - 8, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: CX - 11, y: gy, z: CZ + 5.5, rotY: 0.4 });
    props.add(this.group, 'lamp', { x: CX + 2, y: gy, z: CZ + 7.5 });
    props.add(this.group, 'floodlight', { x: CX - 11.5, y: gy, z: CZ - 4.5, rotY: 0.8, color: 0x35a0d8 });
    const spots: Array<[number, number]> = [[-1.6, 2.8], [2.6, 2.6], [-2.8, -1.4], [3.2, -2.2]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(CX + spots[i][0], gy, CZ + spots[i][1]);
      m.object.rotation.y = Math.atan2(-spots[i][0], -spots[i][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.millers.push(m);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private playSfx(file: string, vol = 0.5) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: this.game.player.position });
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'waterwheel mill')) {
      this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars to run the mill`);
      return;
    }
    this.running = true;
    this.timeLeft = SESSION; this.goodT = 0; this.grace = 3;
    this.speed = 45; this.energy = 12; this.sluice = 0.55;
    this.sel = 0; this.prevPick = 0; this.neverLow = true;
    this.stopT = 0; this.feeds = 0; this.awarded = false; this.gateDown = false;
    this.sackT.fill(0); this.sackDirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'waterwheel-mill', text: 'Waterwheel Mill' });
    this.game.hud.toast('WHEEL MILL', `Hold ${keyHint('E', true)} at the hopper to feed a sack`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
  }

  private endRun(ok: boolean, amount = 0) {
    this.running = false;
    if (amount > 0) this.game.bus.emit('cash', { amount, reason: ok ? 'waterwheel mill run' : 'waterwheel mill' });
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'waterwheel-mill' });
    this.setHud('');
  }

  private feedSack() {
    if (!this.running || this.disposed) return;
    if (this.speed > 90) {
      const lost = takeUpTo(this.game, PAY.petty, 'jammed waterwheel');
      this.speed = 55; this.energy = Math.max(0, this.energy - 4);
      this.playSfx('error_001.ogg', 0.55);
      this.game.hud.toast('WHEEL JAMMED', lost > 0 ? `-${lost} dollars - too fast to feed` : 'Too fast to feed');
      return;
    }
    this.feeds++;
    this.energy = Math.min(30, this.energy + 8);
    this.speed = Math.min(100, this.speed + 13);
    this.sackT[this.sel] = 1.6; this.sackDirty = true;
    this.playSfx('confirmation_001.ogg', 0.5);
    this.game.hud.toast('SACK FED', `+8 seconds of spin - wheel ${Math.round(this.speed)} percent`);
  }

  private updateSacks() {
    if (!this.sacks) return;
    for (let i = 0; i < SACKS; i++) {
      let y = this.gy + 0.4, sc = 1;
      if (this.sackT[i] > 0) {
        const p = 1 - this.sackT[i] / 1.6;
        y = this.gy + 0.4 + Math.sin(p * Math.PI) * 1.25;
        sc = 1 - p * 0.35;
      }
      _m.makeRotationY(0.1 * i).setPosition(CX - 3.4 + i * 0.62, y, CZ + 5.5);
      _m.multiply(new THREE.Matrix4().makeScale(sc, sc, sc));
      this.sacks.setMatrixAt(i, _m);
      this.sacks.setColorAt(i, _c.setHex(i === this.sel ? 0xffd23f : 0xd8c49a));
    }
    this.sackDirty = false;
  }

  private step(d: number) {
    this.timeLeft -= d;
    if (this.grace > 0) this.grace -= d;
    const pick = this.game.input.axis('KeyA', 'KeyD');
    if (pick !== 0 && pick !== this.prevPick) {
      this.sel = ((this.sel + pick) % SACKS + SACKS) % SACKS;
      this.sackDirty = true;
    }
    this.prevPick = pick;
    this.sluice = THREE.MathUtils.clamp(this.sluice + this.game.input.axis('KeyS', 'KeyW') * 0.45 * d, 0.15, 1);
    if (this.energy > 0) this.energy = Math.max(0, this.energy - d);
    const target = this.energy > 0 ? this.sluice * 95 + 10 : this.sluice * 55;
    const rate = target > this.speed ? 26 : 22;
    this.speed = THREE.MathUtils.clamp(this.speed + THREE.MathUtils.clamp(target - this.speed, -rate * d, rate * d), 0, 100);
    if (this.grace <= 0 && this.speed < 40) this.neverLow = false;
    if (this.speed >= 40) {
      this.goodT += d;
      if (!this.awarded && this.goodT >= GOAL_T) {
        this.awarded = true;
        const amount = this.neverLow ? PAY.score : PAY.job;
        this.game.hud.toast(this.neverLow ? 'FLAWLESS SHIFT' : 'GOOD SHIFT', this.neverLow ? `+${amount} dollars - never below 40 percent` : `+${amount} dollars`);
        this.endRun(true, amount);
        return;
      }
    }
    if (this.speed < 8) {
      this.stopT += d;
      if (this.stopT >= 1.5) {
        this.gateDown = true;
        this.playSfx('error_001.ogg', 0.6);
        this.game.hud.toast('FLOODGATE DROPPED', 'The wheel stopped - feed sacks sooner');
        this.endRun(false);
        return;
      }
    } else this.stopT = 0;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('SHIFT OVER', `${this.feeds} sacks fed`);
      this.endRun(false);
      return;
    }
    const pct = Math.round(this.speed);
    if (pct >= 90) this.setHud(`WHEEL ${pct}% - RED! S trim the sluice, do not feed`);
    else if (pct < 40) this.setHud(`WHEEL ${pct}% - LOW! W opens the sluice, feed a sack`);
    else this.setHud(`WHEEL ${pct}% - ${Math.max(0, Math.ceil(GOAL_T - this.goodT))}s good - ${Math.ceil(this.timeLeft)}s left - sack ${this.sel + 1}/6`);
    const p = this.game.player.position;
    if ((p.x - (CX - 1.6)) ** 2 + (p.z - (CZ + 5.5)) ** 2 < 36 && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'waterwheel-feed', x: CX - 1.6, y: this.gy + 1, z: CZ + 5.5, r: 6, priority: 4, hold: 0.7,
        label: `Feed sack ${this.sel + 1} - +8 seconds of spin`, act: () => this.feedSack(),
      });
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const spinPct = this.running ? this.speed : 12;
    if (this.wheel) this.wheel.rotation.z -= d * (0.15 + spinPct / 100 * 2.2);
    if (this.gate) {
      const gy = this.gy + (this.gateDown ? 0.35 : 1.35);
      this.gate.position.y += (gy - this.gate.position.y) * Math.min(1, d * 4);
    }
    const zone = spinPct >= 90 ? 3 : spinPct >= 40 ? 2 : spinPct > 8 ? 1 : 0;
    if (zone !== this.zone) {
      this.zone = zone;
      this.ringH.setColor(zone === 3 ? 0xff4433 : zone === 2 ? 0x3cdc5a : zone === 1 ? 0xffc833 : 0x888888);
    }
    for (let i = 0; i < SACKS; i++) if (this.sackT[i] > 0) { this.sackT[i] -= d; this.sackDirty = true; }
    if (this.sackDirty) this.updateSacks();
    if (dx * dx + dz * dz < 14400) for (const c of this.millers) c.update(d);
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 121;
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && !this.game.dead && playerNear) {
        (this.game as any).interact?.offer({
          id: 'waterwheel-mill', x: CX - 1.6, y: this.gy + 1, z: CZ + 5.5, r: 6, priority: 3,
          label: `Waterwheel Mill - ${PAY.petty} dollars`, act: () => this.start(),
        });
        this.setHud(`${keyHintCap()} at the hopper - open 08:00-18:00`);
      } else this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.step(d);
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, speed: Math.round(this.speed), energy: Math.round(this.energy), sluice: +this.sluice.toFixed(2), goodT: Math.round(this.goodT), feeds: this.feeds, sel: this.sel, open: this.open(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    if (this.wheelGeo) this.wheelGeo.dispose();
    if (this.gateGeo) this.gateGeo.dispose();
    this.ringH?.remove();
    this.sacks?.dispose();
    this.hud?.remove();
    delete (this.game as any).waterwheelMill;
  }
}
