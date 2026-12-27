import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHint } from '../ui/KeyHint';

// clearing: 60
// Stone Skip Duel - angle beats power. A flat low throw skips; a steep or
// over-charged throw sinks on the first bounce. Wind shoves the landing.
// Gentle shore at (1220,820): waterline near x 1208-1212 at z 820, open water
// to the west. Stall 15 m east of the anchor on dry ground; the throw goes west.
const CX = 1220, CZ = 820;
const STALL_X = CX + 15; // dry ground, ~5 m above the water
const NEAR = 300;
const SESSION = 240;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class StoneSkipDuel implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private stones!: InstBatch;
  private teeRing!: InstHandle;
  private landRing!: InstHandle;
  private skippers: CharacterModel[] = [];
  private rackGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: STALL_X, z: CZ, color: '#35e0ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private running = false;
  private left = 0;
  private banked = 0;
  private best = 0;
  private angle = 8; // degrees, A/D
  private power = 0; // 0..1 while holding E
  private charging = false;
  private flying = false;
  private sx = 0; private sy = 0; private sz = 0;
  private vx = 0; private vy = 0; private vz = 0;
  private skips = 0; private bounced = false;
  private throwPower = 0.62;
  private paid4 = false; private paid6 = false;
  private wind = 0; private windSeed = 1.7;
  private throwCount = 0;

  constructor(private game: Game) {
    (game as any).stoneSkipDuel = this;
    this.group.name = 'stone-skip-duel';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(localStorage.getItem('havocbay-stone-skip-best')) || 0; } catch { /* first run */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  private waterAt(x: number, z: number): number | null {
    try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* dry */ }
    return null;
  }

  private build() {
    const rackX = STALL_X + 2.2;
    const rackGy = this.ground(rackX, CZ);
    props.add(this.group, 'stall', { x: STALL_X, y: this.ground(STALL_X, CZ), z: CZ, rotY: -Math.PI / 2, text: 'STONE SKIP\nDUEL', color: 0x35b6d8 });
    props.add(this.group, 'lamp', { x: STALL_X + 3.5, y: this.ground(STALL_X + 3.5, CZ - 6), z: CZ - 6 });
    props.add(this.group, 'floodlight', { x: STALL_X + 4, y: this.ground(STALL_X + 4, CZ + 7), z: CZ + 7, rotY: -Math.PI / 2 });
    props.add(this.group, 'crates', { x: STALL_X + 4.5, y: this.ground(STALL_X + 4.5, CZ - 3), z: CZ - 3, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: STALL_X + 4, y: this.ground(STALL_X + 4, CZ + 3.4), z: CZ + 3.4, rotY: -0.2 });
    props.add(this.group, 'bench', { x: STALL_X + 1, y: this.ground(STALL_X + 1, CZ + 5.5), z: CZ + 5.5, rotY: Math.PI });
    // stone rack: one merged mesh, 6 flat slots on two posts
    const parts: THREE.BufferGeometry[] = [];
    const addBox = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(g);
    };
    addBox(0.18, 1.1, 0.18, rackX, rackGy + 0.55, CZ - 1.6);
    addBox(0.18, 1.1, 0.18, rackX, rackGy + 0.55, CZ + 1.6);
    addBox(0.5, 0.12, 4.2, rackX, rackGy + 1.12, CZ);
    addBox(0.9, 0.25, 0.9, rackX, rackGy + 0.13, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.rackGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x7a5230, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // 6 stones, one inst batch (index 5 is the thrower)
    this.stones = inst.batch('sphere', 6, { owner: this.group, base: _m.makeScale(0.24, 0.16, 0.24) });
    this.stones.count = 6;
    for (let i = 0; i < 6; i++) {
      this.stones.setColorAt(i, _c.setHex(i % 2 ? 0x9aa3ad : 0x6b7280));
      this.placeStone(i);
    }
    this.teeRing = inst.add('ring', { x: STALL_X, y: this.ground(STALL_X, CZ) + 0.06, z: CZ, scale: 1.6, color: 0x35e0ff, owner: this.group });
    this.landRing = inst.add('ring', { x: CX - 12, y: (this.waterAt(CX - 12, CZ) ?? -0.6) + 0.12, z: CZ, scale: 3.2, color: 0x35e0ff, owner: this.group });
    // 4 skippers watching from the dry side, facing the water
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'beach' : 'casual', i % 2 === 1, () => 0.15 + i * 0.13));
      const x = STALL_X - 4.5, z = CZ - 9 + i * 6;
      m.object.position.set(x, this.ground(x, z), z);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.skippers.push(m);
    }
  }

  private placeStone(i: number) {
    if (i < 5) {
      const z = CZ - 1.5 + i * 0.75;
      _m.makeTranslation(STALL_X + 2.2, this.ground(STALL_X + 2.2, z) + 1.28, z);
    } else if (this.flying) {
      _m.makeTranslation(this.sx, this.sy, this.sz);
    } else {
      _m.makeTranslation(STALL_X + 2.2, this.ground(STALL_X + 2.2, CZ + 2.25) + 1.28, CZ + 2.25);
    }
    this.stones.setMatrixAt(i, _m);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 18;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('STONE SKIP', 'Open 09:00-18:00'); return; }
    if (!charge(this.game, PAY.petty, 'stone skip duel entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true;
    this.left = SESSION;
    this.banked = 0;
    this.throwCount = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'stone-skip-duel', text: 'Stone Skip Duel - flat angle skips' });
    this.game.hud.toast('STONE SKIP DUEL', `Flat angle skips - ${SESSION / 60} minutes`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.charging = false;
    this.flying = false;
    this.placeStone(5);
    this.setHud('');
  }

  private audio(url: string, volume: number) {
    (this.game as any).audio?.play(url, { volume, position: _v.set(STALL_X, this.ground(STALL_X, CZ) + 1.5, CZ) });
  }

  private throwStone(power: number) {
    if (this.flying || !this.running) return;
    this.flying = true;
    this.skips = 0; this.bounced = false; this.paid4 = false; this.paid6 = false;
    this.throwCount++;
    this.throwPower = power;
    this.wind = Math.sin(this.windSeed + this.throwCount * 1.31) * 2.4;
    const speed = 13 + power * 15; // 13..28 m/s: full power just sinks it
    const rad = (this.angle * Math.PI) / 180;
    this.sx = STALL_X; this.sy = this.ground(STALL_X, CZ) + 1.7; this.sz = CZ;
    this.vx = -Math.cos(rad) * speed;
    this.vy = Math.sin(rad) * speed;
    this.vz = 0;
    this.audio('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.4);
  }

  private endThrow(sunkFirst: boolean) {
    this.flying = false;
    this.placeStone(5);
    if (sunkFirst) {
      const lost = takeUpTo(this.game, PAY.petty, 'stone sunk first bounce');
      this.game.hud.toast('SUNK!', lost > 0 ? `-${lost} dollars` : 'Flat and gentle - power sinks it');
    } else if (this.skips > 0) {
      this.game.hud.toast(`${this.skips} SKIP${this.skips > 1 ? 'S' : ''}`, `Banked ${this.skips * PAY.petty} dollars`);
    }
    if (this.skips > this.best) {
      this.best = this.skips;
      try { localStorage.setItem('havocbay-stone-skip-best', String(this.best)); } catch { /* private mode */ }
    }
    this.landRing.setColor(this.skips >= 4 ? 0x3cdc5a : this.skips > 0 ? 0xffd23f : 0xff5533);
  }

  private stepStone(d: number) {
    if (!this.flying) return;
    this.vy -= 9.81 * d;
    this.vz += this.wind * 0.55 * d;
    this.sx += this.vx * d;
    this.sy += this.vy * d;
    this.sz += this.vz * d;
    this.placeStone(5);
    const wy = this.waterAt(this.sx, this.sz);
    if (wy === null) {
      if (this.sy <= this.ground(this.sx, this.sz) + 0.05) this.endThrow(true);
      return;
    }
    if (this.sy > wy) return;
    const impact = Math.atan2(Math.abs(this.vy), Math.max(0.1, Math.hypot(this.vx, this.vz)));
    const speed = Math.hypot(this.vx, this.vy, this.vz);
    // First bounce is judged on the launch: only a low, gentle-enough throw
    // skips off the surface. Later bounces need a shallow impact.
    const firstSkip = !this.bounced && this.angle < 14 && this.throwPower >= 0.35 && this.throwPower <= 0.85 && speed > 14;
    if (firstSkip || (this.bounced && impact < 0.23 && speed > 9 && Math.abs(this.vx) > 7)) {
      this.skips++;
      this.bounced = true;
      this.banked += PAY.petty;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'stone skip' });
      this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
      if (this.skips === 4 && !this.paid4) {
        this.paid4 = true;
        this.banked += PAY.job;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'four-skip throw' });
        this.game.hud.toast('FOUR SKIPS!', `+${PAY.job} dollars bonus`);
      }
      if (this.skips === 6 && !this.paid6) {
        this.paid6 = true;
        this.banked += PAY.score;
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'six-skip throw' });
        this.game.hud.toast('SIX SKIPS!', `+${PAY.score} dollars - legend`);
      }
      this.vy = Math.abs(this.vy) * 0.3 + 1.1;
      this.vx *= 0.84; this.vz *= 0.9;
      this.sy = wy + 0.12;
    } else {
      this.endThrow(!this.bounced);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const atTee = !this.game.player.vehicle && !this.game.dead &&
      Math.abs(p.x - STALL_X) < 7 && Math.abs(p.z - CZ) < 7;
    if (this.open() && atTee) this.game.frameBlips.push(this.blip);
    if (near && dx * dx + dz * dz < 14400) {
      for (const s of this.skippers) s.update(d);
    }
    if (!this.running) {
      this.setHud('');
      if (this.open() && atTee) {
        (this.game as any).interact?.offer({
          id: 'stone-skip-duel', x: STALL_X, y: this.ground(STALL_X, CZ) + 1, z: CZ, r: 5, priority: 3,
          label: `Stone Skip Duel - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.left -= d;
    if (this.left <= 0) {
      this.game.bus.emit('mission', { kind: this.banked > 0 ? 'pass' : 'fail', id: 'stone-skip-duel' });
      this.game.hud.toast('DUEL OVER', `Banked ${this.banked} dollars - best ${this.best} skips`);
      this.stop();
      return;
    }
    if (atTee && !this.flying) {
      this.angle = Math.max(3, Math.min(28, this.angle + this.game.input.axis('KeyA', 'KeyD') * 22 * d));
      if (this.game.input.down('KeyE')) {
        this.charging = true;
        this.power = Math.min(1, this.power + d / 0.9);
      } else if (this.charging) {
        this.charging = false;
        const pw = this.power;
        this.power = 0;
        this.throwStone(pw);
      }
      (this.game as any).interact?.offer({
          id: 'stone-skip-throw', x: STALL_X, y: this.ground(STALL_X, CZ) + 1, z: CZ, r: 5, priority: 4,
        label: `Throw stone - angle ${Math.round(this.angle)} deg`, hold: 0.55,
        act: () => { if (!this.flying) this.throwStone(0.62); },
      });
    } else if (this.charging) {
      this.charging = false;
      const pw = this.power;
      this.power = 0;
      if (this.running) this.throwStone(pw);
    }
    this.stepStone(d);
    const windTxt = this.wind > 0.6 ? 'wind pushes north' : this.wind < -0.6 ? 'wind pushes south' : 'calm wind';
    if (this.flying) this.setHud(`SKIPS ${this.skips} - ${windTxt} - ${Math.ceil(this.left)}s`);
    else if (this.charging) this.setHud(`ANGLE ${Math.round(this.angle)} deg - POWER ${Math.round(this.power * 100)}% - release ${keyHint('E', true)}`);
    else this.setHud(`ANGLE ${Math.round(this.angle)} deg - ${windTxt} - ${keyHint('E', true)} to throw`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      skips: this.skips,
      flying: this.flying,
      angle: Math.round(this.angle),
      wind: Math.round(this.wind * 10) / 10,
      banked: this.banked,
      left: Math.max(0, Math.ceil(this.left)),
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    if (this.rackGeo) this.rackGeo.dispose();
    this.stones.dispose();
    this.teeRing.remove();
    this.landRing.remove();
    this.hud?.remove();
    delete (this.game as any).stoneSkipDuel;
  }
}

const _v = new THREE.Vector3();
