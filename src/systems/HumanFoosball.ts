import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1200, CZ = -1400, GY = 40.4;
const HALF_X = 10, HALF_Z = 5, GOAL_HALF = 1.6;
const RAILS = [-4, -2.4, -0.8, 0.8, 2.4, 4];
const PLAYER_RAIL = 0.8;
const MATCH_LEN = 300, WIN_GOALS = 3;
const OPEN_H = 10, CLOSE_H = 22;
const NEAR = 300;

interface Opp { m: CharacterModel; rail: number; idx: number; }
const SLIDE_X = new Float32Array(4);
const SLIDE_V = new Float32Array(4);
const SLIDE_REACT = new Float32Array(4);
const SLIDE_PLACED = new Uint8Array(4);
const SLIDE_PLACED_X = new Float32Array(4);
const SLIDE_ACTIVE = new Uint8Array(4);

export class HumanFoosball implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private opps: Opp[] = [];
  private ball!: THREE.Mesh;
  private ballMat = mats.unique({ color: 0xffd23f, roughness: 0.35, emissive: 0x664400 });
  private bx = 0; private bz = 0; private vx = 0; private vz = 0;
  private px = -6; private slideV = 0;
  private running = false; private timeLeft = 0;
  private playerGoals = 0; private oppGoals = 0;
  private lungeT = 0; private lungeCd = 0; private lungePaid = false;
  private serveT = 0; private serveDir = 1;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private idleAcc = 0;
  private lastBallX = NaN; private lastBallZ = NaN;

  constructor(private game: Game) {
    (game as any).humanFoosball = this;
    this.group.name = 'human-foosball';
    this.game.gfx.scene.add(this.group);
    this.buildPitch();
    this.buildProps();
    this.buildBall();
    this.buildOpps();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private part(geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    return g;
  }
  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material, cast = false) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = cast; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }
  private buildPitch() {
    const conc: THREE.BufferGeometry[] = [];
    conc.push(this.part(new THREE.BoxGeometry(24, 0.4, 14), CX, GY - 0.2, CZ));
    conc.push(this.part(new THREE.BoxGeometry(20.6, 0.5, 10.6), CX, GY + 0.05, CZ));
    for (const s of [-1, 1]) {
      conc.push(this.part(new THREE.BoxGeometry(20.6, 0.5, 0.4), CX, GY + 0.35, CZ + s * 5.3));
      conc.push(this.part(new THREE.BoxGeometry(0.4, 0.5, 10.6), CX + s * 10.3, GY + 0.35, CZ));
    }
    this.merged(conc, mats.std({ color: 0x3f8f5f, roughness: 0.9 }), true);
    const steel: THREE.BufferGeometry[] = [];
    for (const rz of RAILS) {
      steel.push(this.part(new THREE.BoxGeometry(22, 0.18, 0.18), CX, GY + 1.05, CZ + rz));
      for (let i = -1; i <= 1; i++) steel.push(this.part(new THREE.BoxGeometry(0.18, 1.05, 0.18), CX + i * 9, GY + 0.52, CZ + rz));
    }
    for (const s of [-1, 1]) {
      const gx = CX + s * 10;
      steel.push(this.part(new THREE.BoxGeometry(0.25, 1.6, 0.25), gx, GY + 0.8, CZ - GOAL_HALF));
      steel.push(this.part(new THREE.BoxGeometry(0.25, 1.6, 0.25), gx, GY + 0.8, CZ + GOAL_HALF));
      steel.push(this.part(new THREE.BoxGeometry(0.25, 0.25, GOAL_HALF * 2), gx, GY + 1.6, CZ));
      steel.push(this.part(new THREE.BoxGeometry(1.2, 1.5, 0.2), gx + s * 0.6, GY + 0.75, CZ));
    }
    this.merged(steel, mats.std({ color: 0xb8c4cc, roughness: 0.35, metalness: 0.8 }), true);
    const accent: THREE.BufferGeometry[] = [];
    for (const rz of RAILS) accent.push(this.part(new THREE.BoxGeometry(22, 0.05, 0.12), CX, GY + 0.32, CZ + rz));
    accent.push(this.part(new THREE.BoxGeometry(0.3, 0.05, 10.4), CX, GY + 0.32, CZ));
    accent.push(this.part(new THREE.BoxGeometry(0.3, 0.05, 10.4), CX - 8, GY + 0.32, CZ));
    accent.push(this.part(new THREE.BoxGeometry(0.3, 0.05, 10.4), CX + 8, GY + 0.32, CZ));
    accent.push(this.part(new THREE.BoxGeometry(20.4, 0.05, 0.3), CX, GY + 0.32, CZ - 4.7));
    accent.push(this.part(new THREE.BoxGeometry(20.4, 0.05, 0.3), CX, GY + 0.32, CZ + 4.7));
    this.merged(accent, mats.basic({ color: 0xffd23f }));
  }
  private buildProps() {
    props.add(this.group, 'gantry', { x: CX, y: GY, z: CZ - 9, text: 'HUMAN FOOSBALL', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX - 13, y: GY + 4.2, z: CZ, rotY: Math.PI / 2, text: 'FIRST TO 3', color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: CX + 13, y: GY, z: CZ - 8 });
    props.add(this.group, 'floodlight', { x: CX - 13, y: GY, z: CZ + 8 });
    props.add(this.group, 'bench', { x: CX - 6, y: GY, z: CZ + 9, rotY: 0.1 });
    props.add(this.group, 'bench', { x: CX + 6, y: GY, z: CZ + 9, rotY: -0.08 });
    props.add(this.group, 'crates', { x: CX + 14, y: GY, z: CZ + 6, rotY: 0.3 });
    props.add(this.group, 'barrier', { x: CX - 14, y: GY, z: CZ - 7, rotY: 0.15 });
  }
  private buildBall() {
    const geo = new THREE.SphereGeometry(0.35, 18, 12);
    this.myGeos.push(geo);
    this.ball = new THREE.Mesh(geo, this.ballMat);
    this.ball.position.set(CX, GY + 0.35, CZ);
    this.ball.castShadow = false;
    this.group.add(this.ball);
  }
  private buildOpps() {
    const rails = [-4, -2.4, -0.8, 2.4];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      const startX = -6 + i * 4;
      SLIDE_X[i] = startX; SLIDE_V[i] = 0; SLIDE_REACT[i] = Math.random() * 0.5; SLIDE_PLACED[i] = 1; SLIDE_PLACED_X[i] = startX; SLIDE_ACTIVE[i] = 0;
      m.object.position.set(CX + startX, GY, CZ + rails[i]);
      this.group.add(m.object);
      this.opps.push({ m, rail: rails[i], idx: i });
    }
  }
  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private start() {
    if (this.running) return;
    if (!this.isOpen()) { this.game.hud.toast('FOOSBALL CLOSED', 'Open 10:00 to 22:00'); return; }
    if (!charge(this.game, PAY.petty, 'foosball entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true; this.timeLeft = MATCH_LEN; this.playerGoals = 0; this.oppGoals = 0;
    this.px = -6; this.lungeT = 0; this.lungeCd = 0;
    this.game.player.position.set(CX - 6, GY, CZ + PLAYER_RAIL);
    this.serve(1);
    this.game.bus.emit('mission', { kind: 'start', id: 'human-foosball', text: 'First to 3 goals' });
    this.game.hud.toast('FOOSBALL', 'Slide A/D - lunge with E');
  }
  private serve(dir: number) {
    this.serveDir = dir; this.serveT = 0.9; this.bx = 0; this.bz = 0;
    this.vx = 0; this.vz = 0;
    this.lungePaid = false;
  }
  private stop(paid: boolean) {
    if (!this.running) return;
    this.running = false; this.lungeT = 0;
    this.game.bus.emit('mission', { kind: paid ? 'pass' : 'fail', id: 'human-foosball' });
    this.setHud('');
  }
  private doLunge() {
    if (!this.running || this.lungeCd > 0 || this.lungeT > 0) return;
    this.lungeT = 0.9; this.lungeCd = 2.2; this.lungePaid = false;
    this.ballMat.emissive.setHex(0xff8800);
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  busy() { return this.running; }
  debug() {
    return { active: this.running, visible: this.group.visible, playerGoals: this.playerGoals, oppGoals: this.oppGoals, timeLeft: Math.ceil(this.timeLeft), px: this.px.toFixed(1), ballX: this.bx.toFixed(1), ballZ: this.bz.toFixed(1) };
  }
  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const nearPitch = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
    if (!this.running && nearPitch && !this.game.player.vehicle && !this.game.dead && this.isOpen()) {
      (this.game as any).interact?.offer({
        id: 'human-foosball', x: CX, y: GY + 1, z: CZ, r: 8, priority: 3,
        label: `Play Human Foosball - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    if (!this.running) {
      if (nearPitch && !this.isOpen()) this.setHud('Foosball opens 10:00 to 22:00');
      else if (!nearPitch) this.setHud('');
      if (this.bx !== this.lastBallX || this.bz !== this.lastBallZ) {
        this.lastBallX = this.bx; this.lastBallZ = this.bz;
        this.ball.position.set(CX + this.bx, GY + 0.35, CZ + this.bz);
      }
      this.idleAcc += d;
      if (this.idleAcc >= 1) {
        this.idleAcc = 0;
        for (let i = 0; i < this.opps.length; i++) {
          if (SLIDE_PLACED[i] === 0 || SLIDE_X[i] !== SLIDE_PLACED_X[i]) {
            SLIDE_PLACED[i] = 1; SLIDE_PLACED_X[i] = SLIDE_X[i];
            const o = this.opps[i];
            o.m.object.position.set(CX + SLIDE_X[i], GY, CZ + o.rail);
            o.m.object.rotation.y = Math.PI / 2;
          }
        }
      }
      return;
    }
    this.idleAcc = 0;
    SLIDE_ACTIVE[0] = 0; SLIDE_ACTIVE[1] = 0; SLIDE_ACTIVE[2] = 0; SLIDE_ACTIVE[3] = 0;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); this.game.hud.toast('TIME UP', `You ${this.playerGoals} - ${this.oppGoals} rivals`); return; }
    if (this.game.player.vehicle || this.game.dead) { this.stop(false); return; }
    // Player clamped to rail, A/D slides (input.axis includes touch virtual keys).
    this.slideV += this.game.input.axis('KeyA', 'KeyD') * 22 * d;
    this.slideV *= Math.max(0, 1 - 8 * d);
    this.px = THREE.MathUtils.clamp(this.px + this.slideV * d, -HALF_X + 0.8, HALF_X - 0.8);
    if (this.game.input.pressed('KeyE')) this.doLunge();
    if (this.game.input.down('KeyE') && this.lungeT <= 0 && this.lungeCd <= 0) this.doLunge();
    this.lungeT = Math.max(0, this.lungeT - d);
    this.lungeCd = Math.max(0, this.lungeCd - d);
    if (this.lungeT <= 0) this.ballMat.emissive.setHex(0x664400);
    if (this.lungeCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'human-foosball-lunge', x: CX, y: GY + 1, z: CZ, r: 14, priority: 4,
        label: 'Lunge', act: () => this.doLunge(),
      });
    }
    p.set(CX + this.px, GY, CZ + PLAYER_RAIL);
    // Ball.
    if (this.serveT > 0) {
      this.serveT -= d;
      if (this.serveT <= 0) { this.vx = this.serveDir * 5; this.vz = (Math.random() - 0.5) * 3; }
    } else {
      this.bx += this.vx * d; this.bz += this.vz * d;
      const damp = Math.max(0, 1 - 0.25 * d); this.vx *= damp; this.vz *= damp;
      if (this.bz > HALF_Z - 0.4) { this.bz = HALF_Z - 0.4; this.vz = -Math.abs(this.vz) * 0.85; }
      if (this.bz < -HALF_Z + 0.4) { this.bz = -HALF_Z + 0.4; this.vz = Math.abs(this.vz) * 0.85; }
      // Player body block: sliding into the ball sends it toward the far goal.
      const reach = this.lungeT > 0 ? 1.6 : 1.05;
      if (Math.abs(this.bx - this.px) < reach && Math.abs(this.bz - PLAYER_RAIL) < reach) {
        this.bx = this.px + Math.sign(this.vx || 1) * reach;
        this.vx = (this.lungeT > 0 ? 10 : 7);
        this.vz += (this.bz - PLAYER_RAIL) * 3 + (Math.random() - 0.5) * 1.5;
        if (this.lungeT > 0 && !this.lungePaid) {
          this.lungePaid = true;
          this.game.bus.emit('cash', { amount: PAY.petty, reason: 'foosball lunge save' });
          this.game.hud.toast('LUNGE SAVE', `+${PAY.petty} dollars`);
        }
      }
      for (let i = 0; i < this.opps.length; i++) {
        const o = this.opps[i];
        const ballDx = this.bx - SLIDE_X[i];
        const ballDz = this.bz - o.rail;
        if (ballDx * ballDx + ballDz * ballDz >= 144) { SLIDE_ACTIVE[i] = 0; continue; }
        SLIDE_ACTIVE[i] = 1;
        SLIDE_REACT[i] -= d;
        const wantX = Math.abs(ballDz) < 2.2 && SLIDE_REACT[i] <= 0 ? this.bx : SLIDE_X[i];
        const dxo = wantX - SLIDE_X[i];
        SLIDE_V[i] += Math.sign(dxo) * 30 * d - SLIDE_V[i] * 4 * d;
        SLIDE_X[i] = THREE.MathUtils.clamp(SLIDE_X[i] + Math.max(-5.5, Math.min(5.5, SLIDE_V[i])) * d, -HALF_X + 0.8, HALF_X - 0.8);
        if (SLIDE_REACT[i] <= 0) SLIDE_REACT[i] = 0.25 + Math.random() * 0.4;
        if (Math.abs(this.bx - SLIDE_X[i]) < 1.05 && Math.abs(ballDz) < 1.05) {
          this.bx = SLIDE_X[i] - Math.sign(this.vx || -1) * 1.05;
          this.vx = -6.5;
          this.vz = (PLAYER_RAIL - this.bz) * 1.2 + (Math.random() - 0.5);
        }
      }
      if (this.bx > HALF_X) {
        if (Math.abs(this.bz) < GOAL_HALF) { this.playerGoals++; this.game.hud.toast('GOAL', `You ${this.playerGoals} - ${this.oppGoals} rivals`); if (this.playerGoals >= WIN_GOALS) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'foosball win' }); this.game.hud.toast('FOOSBALL WIN', `+${PAY.job} dollars`); this.stop(true); return; } if (this.running) this.serve(-1); }
        else { this.bx = HALF_X; this.vx = -Math.abs(this.vx) * 0.7; }
      } else if (this.bx < -HALF_X) {
        if (Math.abs(this.bz) < GOAL_HALF) { this.oppGoals++; this.game.hud.toast('CONCEDED', `You ${this.playerGoals} - ${this.oppGoals} rivals`); if (this.oppGoals >= WIN_GOALS) { this.stop(false); return; } if (this.running) this.serve(1); }
        else { this.bx = -HALF_X; this.vx = Math.abs(this.vx) * 0.7; }
      }
    }
    if (this.bx !== this.lastBallX || this.bz !== this.lastBallZ) {
      this.lastBallX = this.bx; this.lastBallZ = this.bz;
      this.ball.position.set(CX + this.bx, GY + 0.35, CZ + this.bz);
    }
    this.ball.rotation.x += this.vx * d * 2; this.ball.rotation.z -= this.vz * d * 2;
    if (dx * dx + dz * dz < 14400) {
      for (let i = 0; i < this.opps.length; i++) {
        if (!SLIDE_ACTIVE[i]) continue;
        const o = this.opps[i];
        if (SLIDE_PLACED[i] === 0 || SLIDE_X[i] !== SLIDE_PLACED_X[i]) {
          SLIDE_PLACED[i] = 1; SLIDE_PLACED_X[i] = SLIDE_X[i];
          o.m.object.position.set(CX + SLIDE_X[i], GY, CZ + o.rail);
          o.m.object.rotation.y = Math.PI / 2;
        }
        o.m.locomote(Math.abs(SLIDE_V[i]));
        o.m.update(d);
      }
    }
    this.setHud(`FOOSBALL You ${this.playerGoals} - ${this.oppGoals} rivals - ${Math.ceil(this.timeLeft)}s`);
  }
  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.ballMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).humanFoosball;
  }
}
