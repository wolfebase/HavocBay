/**
 * S1849 — Billiard Safe Heist. Pool hall on a sidewalk block east of the x=328
 * road (venue 348,-61: 20 m east of the x=328 road, 21 m north of the z=-82 road),
 * open 20:00-01:00, on foot. The fun is
 * a moving combination: pocket the numbered balls in the order shown on the
 * chalkboard. A wrong pocket scrambles the order (-10 s, +15 heat); a ball that
 * rolls off the table must be fished back before the safe relocks. Three
 * sequences cracked = three safes = PAY.heist. Balls roll hands-free, pockets
 * are tap offers. Perf: 1 merged hall, 1 ball batch + 1 safe batch + 1 board
 * batch, at most 4 guard peds, 1 blip, sequence/off-ball checks at 1 Hz,
 * camera > 300 m = no work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 348, CZ = -61;          // anchor
const SX = 348, TZ = -61;          // venue on the sidewalk: every prop >= 14 m from a road line
const FAR = 300, HEIST_TIME = 180, OFF_LIMIT = 15;
const HX = 1.35, HZ = 2.4, TABLE_Y = 1.0, R = 0.16;
const COLORS = [0x000000, 0xffd23f, 0x2a6fd8, 0xff4040, 0x7a3fb8, 0xff8c2a, 0x2fae5a, 0x8c2a2a];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

interface Ball { n: number; x: number; z: number; vx: number; vz: number; state: 0 | 1 | 2; offT: number }
interface Guard { m: CharacterModel; wp: number; x: number; z: number }

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

export class BilliardSafeHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private balls!: InstBatch;
  private safes!: InstBatch;
  private board!: InstBatch;
  private ring: InstHandle | null = null;
  private ballList: Ball[] = [];
  private pockets: { x: number; z: number }[] = [];
  private guards: Guard[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: TZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private visible = false;
  private gy = 0;
  active = false;
  private timeLeft = 0;
  private tickAcc = 0;
  private cueAcc = 0;
  private sequence: number[] = [];
  private seqIdx = 0;
  private safesCracked = 0;
  private cityPeds = 0;

  constructor(private game: Game) {
    (game as any).billiardSafeHeist = this;
    this.group.name = 'billiard-safe-heist';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(SX, TZ); if (Number.isFinite(y)) this.gy = Math.max(0, y); } catch { /* fallback */ }
    this.pockets = [
      { x: SX - HX, z: TZ - HZ }, { x: SX + HX, z: TZ - HZ }, { x: SX - HX, z: TZ + HZ }, { x: SX + HX, z: TZ + HZ },
      { x: SX - HX, z: TZ }, { x: SX + HX, z: TZ },
    ];
    this.buildHall();
    this.buildBalls();
    this.buildGuards();
    this.ring = inst.add('ring', { x: SX, y: this.gy + TABLE_Y + 0.05, z: TZ, scale: 0.6, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'billiardsafe', name: 'SAFE HEIST', glyph: '8', bg: '#7a3fb8',
        rows: () => [
          { t: 'Billiard Safe Heist', s: this.active ? `Safes ${this.safesCracked}/3 - ${Math.ceil(this.timeLeft)} s left` : (this.open() ? 'Open 20:00-01:00 - pocket the chalkboard order' : 'Runs 20:00-01:00'), c: '#ffd23f' },
          { t: 'Pocket 3 sequences', s: `Finish +${PAY.heist} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, safes: this.safesCracked, seqIdx: this.seqIdx,
      sequence: [...this.sequence], timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open(),
      off: this.ballList.filter((b) => b.state === 1).length, guards: this.guards.length, cityPeds: this.cityPeds, x: CX, z: CZ };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 1; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(SX, this.gy + 2, TZ) });
  }
  private addHeat(h: number) { try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ } }

  private buildHall() {
    const p: THREE.BufferGeometry[] = [];
    const ty = this.gy + TABLE_Y;
    part(p, new THREE.BoxGeometry(2.1, 0.18, 3.2), 0x1e8a4a, SX, ty, TZ);                        // felt
    part(p, new THREE.BoxGeometry(2.9, 0.28, 4.0), 0x6b3d22, SX, ty - 0.18, TZ);                // rails
    part(p, new THREE.BoxGeometry(0.35, 0.35, 4.0), 0x3a2415, SX - 1.45, ty - 0.28, TZ);        // side rails
    part(p, new THREE.BoxGeometry(0.35, 0.35, 4.0), 0x3a2415, SX + 1.45, ty - 0.28, TZ);
    part(p, new THREE.BoxGeometry(2.9, 0.35, 0.35), 0x3a2415, SX, ty - 0.28, TZ - 2.0);
    part(p, new THREE.BoxGeometry(2.9, 0.35, 0.35), 0x3a2415, SX, ty - 0.28, TZ + 2.0);
    for (const dx of [-1.2, 1.2]) for (const dz of [-1.7, 1.7]) part(p, new THREE.BoxGeometry(0.22, 0.85, 0.22), 0x3a2415, SX + dx, this.gy + 0.42, TZ + dz);
    part(p, new THREE.BoxGeometry(0.5, 3.4, 10.4), 0x4a3a30, SX + 6.2, this.gy + 1.7, TZ);       // back wall
    part(p, new THREE.BoxGeometry(0.35, 3.4, 0.5), 0x39424a, SX + 6.2, this.gy + 1.7, TZ - 5.2);
    part(p, new THREE.BoxGeometry(0.35, 3.4, 0.5), 0x39424a, SX + 6.2, this.gy + 1.7, TZ + 5.2);
    part(p, new THREE.BoxGeometry(2.6, 1.5, 0.1), 0x2b2b2b, SX + 4.4, this.gy + 2.1, TZ);        // chalkboard
    part(p, new THREE.BoxGeometry(0.15, 1.7, 2.8), 0x6b3d22, SX + 4.35, this.gy + 2.1, TZ);      // board frame
    part(p, new THREE.BoxGeometry(0.6, 0.5, 1.0), 0xffd23f, SX + 3.4, this.gy + 1.4, TZ - 3.2);   // cue rack
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'desk', { x: SX, z: TZ + 4.6, rotY: Math.PI, text: 'SAFE', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: SX - 2.6, z: TZ - 3.6, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: SX + 2.6, z: TZ + 3.6, color: 0xffd23f });
    props.add(this.group, 'neon', { x: SX + 0.6, y: this.gy + 4.3, z: TZ, rotY: -Math.PI / 2, text: 'SAFE', color: 0xffd23f });
    props.add(this.group, 'crates', { x: SX + 4.8, z: TZ - 4.2, rotY: 0.3, color: 0xb0894a });
    props.add(this.group, 'barrels', { x: SX - 3.4, z: TZ + 4.2, rotY: -0.2, color: 0x2f8f5b });
    this.safes = inst.batch('box', 3, { owner: this.group });
    this.refreshSafes();
    this.board = inst.batch('orb', 3, { owner: this.group });
    this.refreshBoard();
  }

  private refreshSafes() {
    if (!this.safes) return;
    for (let i = 0; i < 3; i++) {
      _q.identity(); _s.set(1.2, 1.6, 0.8);
      _m.compose(_v.set(SX + 5.8, this.gy + 0.8, TZ - 3.2 + i * 3.2), _q, _s);
      this.safes.setMatrixAt(i, _m);
      this.safes.setColorAt(i, _c.setHex(i < this.safesCracked ? 0xffd23f : 0x3f6fae));
    }
  }

  private refreshBoard() {
    if (!this.board) return;
    for (let i = 0; i < 3; i++) {
      _q.identity(); _s.set(0.24, 0.24, 0.24);
      _m.compose(_v.set(SX + 4.15, this.gy + 2.35 - i * 0.5, TZ), _q, _s);
      this.board.setMatrixAt(i, _m);
      this.board.setColorAt(i, _c.setHex(this.active && i < this.sequence.length ? COLORS[this.sequence[i] % 8] : 0x555555));
    }
  }

  private buildBalls() {
    this.balls = inst.batch('sphere', 7, { owner: this.group });
    this.ballList = [];
    const spots: [number, number][] = [[-0.4, -0.9], [-0.1, -0.75], [0.2, -0.6], [-0.35, -0.4], [-0.05, -0.25], [0.25, -0.1], [0, 0.1]];
    for (let i = 0; i < 7; i++) {
      this.ballList.push({ n: i + 1, x: SX + spots[i][0], z: TZ + spots[i][1], vx: 0, vz: 0, state: 0, offT: 0 });
      this.balls.setColorAt(i, _c.setHex(COLORS[i + 1]));
    }
    this.syncBalls();
  }

  private syncBalls() {
    for (let i = 0; i < this.ballList.length; i++) {
      const b = this.ballList[i];
      const y = b.state === 0 ? this.gy + TABLE_Y + R : this.gy + R;
      const sc = b.state === 2 ? 0.001 : R * 2;
      _q.identity(); _s.set(sc, sc, sc);
      _m.compose(_v.set(b.x, y, b.z), _q, _s);
      this.balls.setMatrixAt(i, _m);
    }
  }

  private buildGuards() {
    const spots: [number, number][] = [[345, -67], [352, -64], [345, -55], [352, -58]];
    for (let i = 0; i < 4; i++) {
      try {
        const female = i % 2 === 1;
        const ped = new CharacterModel(female ? MODELS.woman : MODELS.man);
        ped.applyLook(randomLook('police', female, () => 0.15 + i * 0.1));
        ped.object.position.set(spots[i][0], this.gy, spots[i][1]);
        ped.whenReady.then(() => ped.play('idle', 0)).catch(() => {});
        this.group.add(ped.object);
        this.guards.push({ m: ped, wp: i, x: spots[i][0], z: spots[i][1] });
      } catch { /* guards optional */ }
    }
  }

  private newSequence() {
    const pool = [1, 2, 3, 4, 5, 6, 7];
    this.sequence = [];
    while (this.sequence.length < 3) {
      const pick = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
      this.sequence.push(pick);
    }
    this.seqIdx = 0;
    this.refreshBoard();
  }

  private resetRack() {
    const spots: [number, number][] = [[-0.4, -0.9], [-0.1, -0.75], [0.2, -0.6], [-0.35, -0.4], [-0.05, -0.25], [0.25, -0.1], [0, 0.1]];
    for (let i = 0; i < this.ballList.length; i++) {
      const b = this.ballList[i];
      b.x = SX + spots[i][0]; b.z = TZ + spots[i][1]; b.vx = 0; b.vz = 0; b.state = 0; b.offT = 0;
    }
    this.syncBalls();
  }

  start() {
    if (this.active || this.game.player.vehicle || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('SAFE CLOSED', 'Billiard heists run 20:00-01:00'); return; }
    this.active = true; this.timeLeft = HEIST_TIME; this.tickAcc = 0; this.cueAcc = 0;
    this.safesCracked = 0; this.resetRack(); this.newSequence();
    this.game.bus.emit('mission', { kind: 'start', id: 'billiard-safe-heist', text: 'Pocket the chalkboard order - crack 3 safes' });
    this.game.hud.toast('SAFE HEIST!', `Chalkboard order: pocket ${this.sequence.join(' - ')} first`);
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  stop() { if (this.active) this.finish(false); }

  private pocketBall(i: number) {
    if (!this.active) return;
    const b = this.ballList[i];
    if (b.state !== 0) return;
    b.state = 2; b.vx = 0; b.vz = 0;
    this.syncBalls();
    if (b.n === this.sequence[this.seqIdx]) {
      this.seqIdx++;
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
      this.game.hud.toast(`BALL ${b.n} POCKETED!`, this.seqIdx < 3 ? `Next: ${this.sequence[this.seqIdx]} - ${this.seqIdx}/3` : 'Sequence complete - safe cracked!');
      if (this.seqIdx >= 3) {
        this.safesCracked++;
        this.refreshSafes();
        this.game.bus.emit('mission', { kind: 'checkpoint', id: 'billiard-safe-heist', text: `Safe ${this.safesCracked}/3 cracked` });
        if (this.safesCracked >= 3) { this.finish(true); return; }
        this.resetRack(); this.newSequence();
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.addHeat(15);
      this.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_001.ogg', 0.6);
      this.game.hud.toast('WRONG BALL!', `Sequence scrambled -10 s, +15 heat. New order: ${this.sequence.join(' - ')}`);
      this.resetRack(); this.newSequence();
    }
    this.kickBalls();
  }

  private fishBall(i: number) {
    const b = this.ballList[i];
    if (!this.active || b.state !== 1) return;
    b.state = 0; b.x = SX; b.z = TZ; b.vx = (Math.random() - 0.5) * 1.2; b.vz = (Math.random() - 0.5) * 1.2; b.offT = 0;
    this.syncBalls();
    this.game.hud.toast(`BALL ${b.n} FISHED BACK!`, 'Safe still open - keep pocketing in order');
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private kickBalls() {
    for (const b of this.ballList) {
      if (b.state !== 0) continue;
      const a = Math.random() * Math.PI * 2, sp = 0.8 + Math.random() * 1.4;
      b.vx += Math.cos(a) * sp; b.vz += Math.sin(a) * sp;
    }
  }

  private relock() {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('SAFE RELOCKED!', 'A ball stayed off the table - sequence scrambled, -10 s');
    this.resetRack(); this.newSequence();
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.setHud(''); this.ring?.setVisible(false); this.refreshBoard();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'billiard safe heist' });
      this.addHeat(60);
      this.game.bus.emit('mission', { kind: 'pass', id: 'billiard-safe-heist', text: '3 safes cracked - heist banked' });
      this.game.hud.toast('HEIST BANKED!', `All 3 safes cracked - +${PAY.heist} dollars`);
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'billiard-safe-heist' });
      this.game.hud.toast('HEIST OVER', 'The chalkboard order resets - crack 3 safes to bank');
    }
    this.resetRack();
  }

  private stepBalls(dt: number) {
    for (const b of this.ballList) {
      if (b.state === 2) continue;
      b.x += b.vx * dt; b.z += b.vz * dt;
      const drag = Math.exp(-1.1 * dt);
      b.vx *= drag; b.vz *= drag;
      if (b.state === 0) {
        const dx = b.x - SX, dz = b.z - TZ;
        if (Math.abs(dx) > HX - R || Math.abs(dz) > HZ - R) {
          if (Math.hypot(b.vx, b.vz) > 3.1 && Math.random() < 0.3) {
            b.state = 1; b.offT = OFF_LIMIT;
            this.game.hud.toast(`BALL ${b.n} OFF THE TABLE!`, `Fish it back in ${OFF_LIMIT} s or the safe relocks`);
            this.play('/assets/audio/kenney-impact-sounds/impactMetal_light_001.ogg', 0.5);
          } else {
            if (Math.abs(dx) > HX - R) { b.x = SX + Math.sign(dx) * (HX - R); b.vx = -b.vx * 0.7; }
            if (Math.abs(dz) > HZ - R) { b.z = TZ + Math.sign(dz) * (HZ - R); b.vz = -b.vz * 0.7; }
          }
        }
      } else {
        if (Math.hypot(b.vx, b.vz) < 0.15) { b.vx = 0; b.vz = 0; }
      }
    }
    this.syncBalls();
    // next-ball ring
    if (this.active && this.seqIdx < this.sequence.length) {
      const want = this.sequence[this.seqIdx];
      const b = this.ballList.find((x) => x.n === want);
      if (b && b.state === 0) {
        this.ring?.set(b.x, this.gy + TABLE_Y + 0.05, b.z, 0.55 + Math.sin(this.game.time * 5) * 0.08);
        this.ring?.setVisible(true);
        return;
      }
    }
    this.ring?.setVisible(false);
  }

  private stepGuards(dt: number) {
    const wps: [number, number][] = [[345, -67], [352, -64], [352, -58], [345, -55]];
    for (const g of this.guards) {
      const t = wps[g.wp];
      const dx = t[0] - g.x, dz = t[1] - g.z, d = Math.hypot(dx, dz);
      if (d < 0.6) { g.wp = (g.wp + 1) % wps.length; continue; }
      const sp = 1.3;
      g.x += (dx / d) * sp * dt; g.z += (dz / d) * sp * dt;
      g.m.object.position.set(g.x, this.gy, g.z);
      g.m.object.rotation.y = Math.atan2(dx, dz);
      try { g.m.locomote(sp); } catch { /* model warming up */ }
      g.m.update(dt);
    }
  }

  private tick1Hz() {
    try { this.cityPeds = (this.game as any).pedestrians?.peds?.length ?? 0; } catch { this.cityPeds = 0; }
    if (!this.active) return;
    for (const b of this.ballList) {
      if (b.state !== 1) continue;
      b.offT--;
      if (b.offT <= 0) { this.relock(); break; }
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > FAR) { this.visible = false; this.group.visible = false; this.setHud(''); return; }
    this.visible = true; this.group.visible = true;
    const g = this.game, p = g.player;
    if (Math.hypot(cam.x - SX, cam.z - TZ) < 120) this.stepGuards(dt);
    if (!this.active) {
      this.ring?.setVisible(false);
      const near = (p.position.x - SX) ** 2 + (p.position.z - TZ) ** 2 < 49;
      if (!p.vehicle && !g.dead && near) {
        (g as any).interact?.offer({
          id: 'billiard-safe-start', x: SX, y: this.gy + 1, z: TZ, r: 6, priority: 4,
          label: this.open() ? `Crack 3 safes - pocket the chalkboard order, +${PAY.heist} dollars` : 'Safe heists run 20:00-01:00',
          act: () => this.start(),
        });
        this.setHud(this.open() ? `SAFE HEIST - pocket the chalkboard order - finish +${PAY.heist} dollars` : 'SAFE HEIST runs 20:00-01:00');
      } else {
        this.setHud('');
        if (Math.hypot(cam.x - SX, cam.z - TZ) < 260) { this.blip.x = SX; this.blip.z = TZ; this.blip.color = '#ffd23f'; g.frameBlips.push(this.blip); }
      }
      return;
    }
    if (g.dead || p.vehicle) { this.finish(false); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    this.tickAcc += dt;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick1Hz(); }
    this.cueAcc += dt;
    if (this.cueAcc >= 1.4) { this.cueAcc = 0; this.kickBalls(); }
    this.stepBalls(dt);
    // Pocket offers: a ball resting near a pocket, player close to that pocket.
    let offered = false;
    if (!p.vehicle) {
      for (let pi = 0; pi < this.pockets.length && !offered; pi++) {
        const pk = this.pockets[pi];
        if ((p.position.x - pk.x) ** 2 + (p.position.z - pk.z) ** 2 > 16) continue;
        for (let bi = 0; bi < this.ballList.length; bi++) {
          const b = this.ballList[bi];
          if (b.state !== 0) continue;
          if ((b.x - pk.x) ** 2 + (b.z - pk.z) ** 2 < 2.1) {
            const good = this.seqIdx < this.sequence.length && b.n === this.sequence[this.seqIdx];
            (g as any).interact?.offer({
              id: `billiard-pocket-${pi}`, x: pk.x, y: this.gy + 1, z: pk.z, r: 4, priority: 7,
              label: good ? `Pocket ball ${b.n} - next in order!` : `Pocket ball ${b.n} (order: ${this.sequence.join(' > ')})`,
              act: () => this.pocketBall(bi),
            });
            offered = true; break;
          }
        }
      }
      // Fish-back offers for balls on the floor.
      if (!offered) {
        for (let bi = 0; bi < this.ballList.length; bi++) {
          const b = this.ballList[bi];
          if (b.state !== 1) continue;
          if ((p.position.x - b.x) ** 2 + (p.position.z - b.z) ** 2 < 12.25) {
            (g as any).interact?.offer({
              id: `billiard-fish-${bi}`, x: b.x, y: this.gy + 1, z: b.z, r: 3.5, priority: 8,
              label: `Fish ball ${b.n} back - ${Math.max(0, b.offT)} s before relock`,
              act: () => this.fishBall(bi),
            });
            offered = true; break;
          }
        }
      }
    }
    this.blip.x = SX; this.blip.z = TZ; this.blip.color = '#ff5533'; g.frameBlips.push(this.blip);
    const off = this.ballList.find((b) => b.state === 1);
    const next = this.seqIdx < this.sequence.length ? this.sequence[this.seqIdx] : 0;
    this.setHud(`SAFE HEIST ${this.safesCracked}/3 safes - next ${next} (${this.seqIdx}/3) - ${Math.ceil(this.timeLeft)} s${off ? ` - ball ${off.n} off! ${Math.max(0, off.offT)} s` : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.balls?.dispose();
    this.safes?.dispose();
    this.board?.dispose();
    this.ring?.remove();
    this.guards.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    delete (this.game as any).billiardSafeHeist;
  }
}
