import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Getaway } from './Getaway';

const CX = 60, CZ = -480;
const NEAR = 300;
const RUN_S = 240;
const DARK_R = 9;
const POLES: { x: number; z: number }[] = [
  { x: 68, z: -452 }, { x: 68, z: -462 }, { x: 68, z: -472 }, { x: 68, z: -482 },
];
const CRATES: { x: number; z: number }[] = [
  { x: 46, z: -458 }, { x: 46, z: -478 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Patrol {
  model: CharacterModel;
  x: number; z: number; yaw: number;
  active: boolean;
  pole: number;
  wp: number;
  cool: number;
  chaseT: number;
  tx: number; tz: number;
}

export class LightsOutHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private ring!: InstHandle;
  private poles!: InstBatch;
  private heads!: InstBatch;
  private darkDiscs!: InstBatch;
  private crateMeshes: THREE.Group[] = [];
  private crateGeos: THREE.BufferGeometry[] = [];
  private patrols: Patrol[] = [];

  private running = false;
  private getaway: Getaway;
  private timeLeft = 0;
  private lightsOut = 0;
  private out: boolean[] = [false, false, false, false];
  private looted: boolean[] = [false, false];
  private darkAcc = 0;
  private nextTarget = 0;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-41, -503, "the barber's stairs"], [-136, -503, 'the pantry window'], [-192, -399, 'the laundry door']], 120, 'museum lamps');
    (game as any).lightsOutHeist = this;
    this.group.name = 'lights-out-heist';
    this.liveGroup.name = 'lights-out-heist-live';
    this.liveGroup.visible = false;
    this.game.gfx.scene.add(this.group, this.liveGroup);
    this.build();
    this.makePatrols();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe28a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI, text: 'LIGHTS', color: 0xffd23f });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.poles = inst.batch('pole', 4, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.18, 5.5, 0.18), color: 0x3a3f45 });
    this.heads = inst.batch('orb', 4, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55), color: 0xffd98a });
    this.darkDiscs = inst.batch('disc', 4, { owner: this.liveGroup, color: 0x16233f });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(POLES[i].x, 0, POLES[i].z);
      this.poles.setMatrixAt(i, _m);
      _m.makeTranslation(POLES[i].x, 5.6, POLES[i].z);
      this.heads.setMatrixAt(i, _m);
      _m.makeScale(DARK_R, 1, DARK_R);
      _m.setPosition(POLES[i].x, 0.06, POLES[i].z);
      this.darkDiscs.setMatrixAt(i, _m);
      this.heads.setColorAt(i, _c.setHex(0xffd98a));
    }
    this.darkDiscs.visible = false;
    props.add(this.liveGroup, 'barrier', { x: 46, z: -452, rotY: 0.3, color: 0xffd23f });
    props.add(this.liveGroup, 'barrier', { x: 68, z: -452, rotY: -0.2, color: 0xffd23f });
    props.add(this.liveGroup, 'barrier', { x: 46, z: -482, rotY: -0.3, color: 0xffd23f });
    props.add(this.liveGroup, 'barrier', { x: 68, z: -482, rotY: 0.2, color: 0xffd23f });
    props.add(this.liveGroup, 'crates', { x: 63, z: -478, rotY: 0.4, color: 0xffb300 });
    props.add(this.liveGroup, 'barrels', { x: 51, z: -477 });
    props.add(this.liveGroup, 'lamp', { x: 46, z: -469 });
    CRATES.forEach((c, i) => {
      props.add(this.liveGroup, 'crates', { x: c.x + 4, z: c.z + 3, rotY: 0.3, color: 0xffb300 });
      this.crateMeshes.push(this.makeCrate(c.x, c.z, i));
    });
    this.refreshHeads();
  }

  private makeCrate(x: number, z: number, i: number): THREE.Group {
    const g = new THREE.Group();
    const mk = (geo: THREE.BufferGeometry) => { this.crateGeos.push(geo); return geo; };
    const body = new THREE.Mesh(mk(new THREE.BoxGeometry(1.2, 1, 1.2)), mats.look('wood'));
    body.position.y = 0.5;
    const trim = new THREE.Mesh(mk(new THREE.BoxGeometry(1.28, 0.1, 1.28)), mats.std({ color: 0x7a5c1e, roughness: 0.7 }));
    trim.position.y = 1.02;
    const glow = new THREE.Mesh(mk(new THREE.BoxGeometry(0.2, 0.16, 0.2)), mats.basic({ color: 0xffd23f }));
    glow.position.y = 1.16;
    g.add(body, trim, glow);
    g.position.set(x, 0, z);
    g.rotation.y = i * 0.5 - 0.25;
    g.userData.noBatch = true;
    this.liveGroup.add(g);
    return g;
  }

  private makePatrols() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('police', i % 2 === 1, () => 0.15 + i * 0.17));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      m.object.visible = false;
      this.liveGroup.add(m.object);
      this.patrols.push({ model: m, x: POLES[i].x, z: POLES[i].z, yaw: 0, active: false, pole: i, wp: 0, cool: 0, chaseT: 0, tx: POLES[i].x, tz: POLES[i].z });
    }
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 2; }
  busy() { return this.running || this.getaway.on; }
  start() { this.startHeist(); }

  private startHeist() {
    if (this.running) return;
    this.running = true;
    this.timeLeft = RUN_S;
    this.lightsOut = 0;
    this.out = [false, false, false, false];
    this.looted = [false, false];
    this.darkAcc = 0;
    this.nextTarget = 0;
    this.liveGroup.visible = true;
    this.crateMeshes.forEach((c) => { c.visible = true; });
    this.patrols.forEach((p) => { p.active = false; p.cool = 0; p.chaseT = 0; p.model.object.visible = false; });
    this.refreshHeads();
    this.setBlip();
    this.game.bus.emit('mission', { kind: 'start', id: 'lights-out-heist', text: 'Knock out 4 lights, loot 2 crates, then get away' });
    this.game.hud.toast('LIGHTS OUT', 'Knock out 4 lights, loot 2 crates, then get away. Each light out brings a patrol');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop(pass: boolean) {
    this.liveGroup.visible = false;
    this.getaway.stop();
    if (!this.running && !this.patrols.some((p) => p.active)) { this.setHud(''); return; }
    this.running = false;
    this.patrols.forEach((p) => { p.active = false; p.model.object.visible = false; });
    this.setHud('');
    if (pass) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'lights out heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'lights-out-heist' });
      this.game.hud.toast('LIGHTS OUT - PAID', `Heist paid +${PAY.heist} dollars`);
    } else this.game.bus.emit('mission', { kind: 'fail', id: 'lights-out-heist' });
  }

  private setBlip() {
    if (this.lightsOut < 4) { const p = POLES[this.nextTarget]; this.blip.x = p.x; this.blip.z = p.z; }
    else { const c = CRATES[this.looted.findIndex((v) => !v)]; this.blip.x = c ? c.x : CX; this.blip.z = c ? c.z : CZ; }
    this.blip.color = this.lightsOut < 4 ? '#ffd23f' : '#ff5533';
  }

  private refreshHeads() {
    for (let i = 0; i < 4; i++) this.heads.setColorAt(i, _c.setHex(this.out[i] ? 0x2a2f36 : 0xffd98a));
    this.darkDiscs.visible = this.lightsOut > 0;
    for (let i = 0; i < 4; i++) this.darkDiscs.handles[i].setVisible(this.out[i]);
  }

  private knockOut(i: number) {
    if (!this.running || this.out[i]) return;
    this.out[i] = true;
    this.lightsOut++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lights out' });
    this.game.hud.toast(`LIGHT ${this.lightsOut}/4 OUT`, `+${PAY.petty} dollars - a patrol is coming`);
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'lights-out-heist', text: `Light ${this.lightsOut} out` });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    const p = this.patrols[i];
    if (p) {
      p.active = true; p.cool = 0; p.chaseT = 0;
      p.x = POLES[i].x; p.z = POLES[i].z + 4; p.wp = 0;
      p.model.object.visible = true;
    }
    while (this.nextTarget < 4 && this.out[this.nextTarget]) this.nextTarget++;
    this.refreshHeads();
    this.checkWin();
    if (this.running) this.setBlip();
  }

  private lootCrate(i: number) {
    if (!this.running || this.looted[i]) return;
    this.looted[i] = true;
    if (this.crateMeshes[i]) this.crateMeshes[i].visible = false;
    const n = this.looted.filter(Boolean).length;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'lights out crate' });
    this.game.hud.toast(`CRATE ${n}/2 LOOTED`, `+${PAY.job} dollars - stay in the dark`);
    this.checkWin();
    if (this.running) this.setBlip();
  }

  private checkWin() {
    if (!this.running || this.lightsOut < 4 || !this.looted.every(Boolean) || this.getaway.on) return;
    this.liveGroup.visible = false;
    this.darkDiscs.visible = false;
    this.patrols.forEach((p) => { p.active = false; p.model.object.visible = false; });
    this.setHud('');
    this.getaway.start(() => this.stop(true), () => this.stop(false));
  }

  private sightRadius(): number {
    let r = 18 - this.lightsOut * 3;
    if ((this.game as any).weather?.raining === true) r -= 2;
    return Math.max(6, r);
  }

  private darkCheck() {
    if (!this.running) return;
    const p = this.game.player.position;
    const sight = this.sightRadius();
    for (const pat of this.patrols) {
      if (!pat.active || pat.cool > 0) continue;
      const dx = p.x - pat.x, dz = p.z - pat.z;
      const dist = Math.hypot(dx, dz);
      if (dist > sight || dist < 0.01) continue;
      const off = Math.atan2(dx, dz) - pat.yaw;
      if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) > 1.05) continue;
      pat.cool = 9;
      pat.chaseT = 5;
      pat.tx = p.x; pat.tz = p.z;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat?.(25); } catch { /* wanted optional */ }
      this.game.hud.toast('PATROL SPOTTED YOU', '+25 heat and -10 seconds');
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'lights-out-heist', text: 'Patrol spotted you' });
    }
  }

  private movePatrol(pat: Patrol, dt: number) {
    if (!pat.active) return;
    pat.cool = Math.max(0, pat.cool - dt);
    let speed = 1.7;
    if (pat.chaseT > 0) {
      pat.chaseT -= dt;
      speed = 3.8;
      if (Math.hypot(pat.tx - pat.x, pat.tz - pat.z) < 1.4) pat.chaseT = 0;
      else this.walkToward(pat, pat.tx, pat.tz, speed, dt);
    } else {
      const home = POLES[pat.pole];
      const target = pat.wp === 0 ? home : { x: 68, z: CZ };
      if (Math.hypot(target.x - pat.x, target.z - pat.z) < 1.2) pat.wp = 1 - pat.wp;
      else this.walkToward(pat, target.x, target.z, speed, dt);
    }
    pat.model.object.position.set(pat.x, 0, pat.z);
    pat.model.object.rotation.y = pat.yaw;
    pat.model.locomote(speed);
    pat.model.update(dt);
  }

  private walkToward(pat: Patrol, tx: number, tz: number, speed: number, dt: number) {
    const dx = tx - pat.x, dz = tz - pat.z, d = Math.hypot(dx, dz);
    if (d < 0.05) return;
    const want = Math.atan2(dx, dz);
    let off = want - pat.yaw;
    while (off > Math.PI) off -= Math.PI * 2;
    while (off < -Math.PI) off += Math.PI * 2;
    pat.yaw += off * Math.min(1, dt * 6);
    pat.x += Math.sin(pat.yaw) * speed * dt;
    pat.z += Math.cos(pat.yaw) * speed * dt;
  }

  private offer() {
    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle) return;
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
    if (this.running) {
      for (let i = 0; i < 4; i++) {
        if (this.out[i]) continue;
        if (near(POLES[i].x, POLES[i].z, 3.5)) {
          (this.game as any).interact?.offer({
            id: `lights-out-pole-${i}`, x: POLES[i].x, y: 1, z: POLES[i].z, r: 3.5, priority: 5,
            label: `Knock out light ${this.lightsOut + 1}/4`,
            act: () => this.knockOut(i),
          });
          return;
        }
      }
      for (let i = 0; i < 2; i++) {
        if (this.looted[i]) continue;
        if (near(CRATES[i].x, CRATES[i].z, 3.5)) {
          (this.game as any).interact?.offer({
            id: `lights-out-crate-${i}`, x: CRATES[i].x, y: 1, z: CRATES[i].z, r: 3.5, priority: 5,
            label: 'Loot crate',
            act: () => this.lootCrate(i),
          });
          return;
        }
      }
      return;
    }
    if (!near(CX, CZ, 9)) return;
    if (!this.openNow()) {
      this.setHud('LIGHTS OUT  21:00-02:00');
      (this.game as any).interact?.offer({
        id: 'lights-out-closed', x: CX, y: 1, z: CZ, r: 8, priority: 3,
        label: 'Lights Out - closed, opens 21:00',
        act: () => this.game.hud.toast('CLOSED', 'Lights Out runs 21:00-02:00'),
      });
      return;
    }
    this.setHud('');
    (this.game as any).interact?.offer({
      id: 'lights-out-start', x: CX, y: 1, z: CZ, r: 8, priority: 5,
        label: `Lights Out heist - 4 lights, 2 crates, then get away - ${PAY.heist} dollars`,
      act: () => this.startHeist(),
    });
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.liveGroup.visible = near && this.running && !this.getaway.on;
    if (!near) return;
    if (this.running) this.game.frameBlips.push(this.blip);
    this.offer();
    for (const pat of this.patrols) this.movePatrol(pat, dt);
    if (!this.running) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 >= 100) this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('TIME UP', `${this.lightsOut} lights, ${this.looted.filter(Boolean).length} crates`); this.stop(false); return; }
    this.darkAcc += dt;
    if (this.darkAcc >= 1) { this.darkAcc = 0; this.darkCheck(); }
    this.setHud(`LIGHTS OUT  Lights ${this.lightsOut}/4  Crates ${this.looted.filter(Boolean).length}/2  ${Math.ceil(this.timeLeft)}s  Sight ${this.sightRadius()}m`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      lightsOut: this.lightsOut, looted: this.looted.filter(Boolean).length,
      timeLeft: this.timeLeft, patrols: this.patrols.filter((p) => p.active).length,
      sight: this.sightRadius(), open: this.openNow(),
      raining: (this.game as any).weather?.raining === true,
      pedestrians: Array.isArray((this.game as any).pedestrians?.peds) ? (this.game as any).pedestrians.peds.length : -1,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group, this.liveGroup);
    this.ring.remove();
    for (const g of this.crateGeos) g.dispose();
    this.poles.dispose();
    this.heads.dispose();
    this.darkDiscs.dispose();
    this.patrols.length = 0;
    this.crateMeshes.length = 0;
    this.hud?.remove();
    delete (this.game as any).lightsOutHeist;
  }
}
