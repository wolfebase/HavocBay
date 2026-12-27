/**
 * S2170 - Neon Ricochet Ball: bank it off the signs.
 * On a gentle east slope at (851, -690), 18:00-23:00, on foot.
 * The fun is a bounce that banks: a ball rolls straight, but off the neon
 * wall it banks at a fixed 50-degree angle, so you aim for the wall, not
 * the target. A straight roll into the target ring is worth half a banked
 * one. Bank 4 in 5 minutes for PAY.gig; a straight roll or a wall miss
 * costs 10 s. Weather (wind / wet) nudges the roll, as in G6.
 * Perf: 1 ball, 1 wall batch, 1 blip, wall check only while rolling,
 * camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 851, CZ = -690;
const NEAR = 300;
const RUN_SECONDS = 300;
const NEED = 4; // banked points; a straight hit is worth 0.5
const PENALTY = 10;
const OPEN_H = 18, CLOSE_H = 23;
const WALL_X = CX + 18;          // neon wall, 18 m east of the launch pad
const WALL_Z0 = CZ - 8, WALL_Z1 = CZ + 8;
const TX = 860, TZ = -701;       // target ring: 14 m along the fixed bank ray from a wall hit at CZ
const BANK_X = -0.64, BANK_Z = -0.77; // fixed bank direction off the wall (50 deg from the wall normal)
const SPEED = 10.5;
const MAX_ROLL = 26;             // metres before the ball is called a miss
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class NeonRicochetBall implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private rolling = false;
  private banked = false;
  private score = 0;
  private timeLeft = 0;
  private rollT = 0;
  private travelled = 0;
  private wins = 0;
  private flash = 0;
  private ball!: THREE.Mesh;
  private ballMat: THREE.MeshStandardMaterial;
  private wallMat: THREE.MeshStandardMaterial;
  private ballGeo: THREE.BufferGeometry | null = null;
  private wallGeo: THREE.BufferGeometry | null = null;
  private rings: InstBatch | null = null;
  private posts: InstBatch | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 10 };
  private bx = CX; private by = 4; private bz = CZ;
  private vx = 0; private vz = 0;
  private prevX = CX;

  constructor(private game: Game) {
    (game as any).neonRicochetBall = this;
    this.group.name = 'neon-ricochet-ball';
    this.game.gfx.scene.add(this.group);
    this.ballMat = mats.unique({ color: 0x35e0ff, roughness: 0.25, metalness: 0.1, emissive: 0x35e0ff, emissiveIntensity: 1.4 });
    this.wallMat = mats.unique({ color: 0x1a2a33, roughness: 0.5, metalness: 0.4, emissive: 0x35e0ff, emissiveIntensity: 0.7 });
    this.build();
    this.buildBall();
    this.rings = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(2, 2, 2), color: 0x35e0ff });
    this.rings.setColorAt(0, _c.set(0xffd23f));
    this.rings.setColorAt(1, _c.set(0x9dff5a));
    this.rings.setColorAt(2, _c.set(0xff5a8a));
    this.placeRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9deeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.syncBall();
    this.registerPhoneApp();
  }

  private ground(x: number, z: number): number {
    try { const h = this.game.city?.heightAt(x, z); if (Number.isFinite(h)) return h; } catch { /* fallback */ }
    return 3.8;
  }

  private build() {
    const gy = this.ground(CX, CZ);
    props.add(this.group, 'stall', { x: CX, y: this.ground(CX, CZ), z: CZ, text: 'RICOCHET', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 3.5, y: this.ground(CX + 3.5, CZ + 3), z: CZ + 3, color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX - 1, y: gy + 4.2, z: CZ - 4.5, text: 'BANK', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 4.5, y: this.ground(CX - 4.5, CZ - 3), z: CZ - 3, rotY: -0.4, color: 0x35e0ff });
    props.add(this.group, 'barrels', { x: CX + 4.5, y: this.ground(CX + 4.5, CZ + 3.5), z: CZ + 3.5, color: 0x35e0ff });
    // Neon wall: three merged panels along z at WALL_X, with a neon trim strip on the west face.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const z = WALL_Z0 + 2.7 + i * 5.4;
      const g = new THREE.BoxGeometry(0.5, 2.3, 5.1).toNonIndexed();
      g.translate(WALL_X, this.ground(WALL_X, z) + 1.15, z);
      parts.push(g);
      const trim = new THREE.BoxGeometry(0.14, 0.22, 5.1).toNonIndexed();
      trim.translate(WALL_X - 0.32, this.ground(WALL_X, z) + 2.05, z);
      parts.push(trim);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.wallGeo = geo;
      const mesh = new THREE.Mesh(geo, this.wallMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Wall end posts as one instanced batch (R3).
    const posts = inst.batch('pole', 2, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1), color: 0xff5a8a });
    this.posts = posts;
    _m.makeTranslation(WALL_X, this.ground(WALL_X, WALL_Z0) + 1.4, WALL_Z0);
    posts.setMatrixAt(0, _m);
    _m.makeTranslation(WALL_X, this.ground(WALL_X, WALL_Z1) + 1.4, WALL_Z1);
    posts.setMatrixAt(1, _m);
    // Ground lane ticks, one merged mesh.
    const ticks: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 9; i++) {
      const x = CX + 3 + i * 1.9, z = CZ + 1.2;
      const g = new THREE.BoxGeometry(0.5, 0.06, 0.5).toNonIndexed();
      g.translate(x, this.ground(x, z) + 0.04, z);
      ticks.push(g);
    }
    const tGeo = mergeGeometries(ticks, false);
    ticks.forEach((g) => g.dispose());
    if (tGeo) {
      const mesh = new THREE.Mesh(tGeo, mats.basic({ color: 0x35e0ff }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildBall() {
    this.ballGeo = new THREE.SphereGeometry(0.35, 16, 12);
    this.ball = new THREE.Mesh(this.ballGeo, this.ballMat);
    this.ball.castShadow = false;
    this.group.add(this.ball);
  }

  private placeRings() {
    if (!this.rings) return;
    _m.makeTranslation(CX, this.ground(CX, CZ) + 0.06, CZ);
    this.rings.setMatrixAt(0, _m);
    _m.makeTranslation(TX, this.ground(TX, TZ) + 0.07, TZ);
    this.rings.setMatrixAt(1, _m);
    _m.makeTranslation(WALL_X, this.ground(WALL_X, CZ) + 0.06, CZ);
    this.rings.setMatrixAt(2, _m);
  }

  private syncBall() {
    this.ball.position.set(this.bx, this.by, this.bz);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private toast(big: string, small = '') {
    try { this.game.hud?.toast(big, small, 3); } catch { /* hud optional */ }
  }

  private snd(file: string, vol = 0.6) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: new THREE.Vector3(this.bx, this.by + 1, this.bz) }); } catch { /* audio optional */ }
  }

  private open(): boolean {
    const h = this.game.gfx?.timeOfDay ?? 20;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private registerPhoneApp() {
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({
          key: 'ricochet', name: 'RICOCHET', glyph: 'B', bg: '#0e5a66',
          rows: () => [{ t: 'Neon Ricochet Ball', s: this.active ? `Banked ${this.score}/4 - ${Math.ceil(this.timeLeft)}s` : `Open 18:00-23:00 - ${PAY.gig} dollars`, c: '#35e0ff' }],
        });
      }
    } catch { /* phone optional */ }
  }

  start() {
    if (this.active) return;
    const p = this.game.player?.position;
    if (!p) return;
    this.active = true;
    this.rolling = false;
    this.banked = false;
    this.score = 0;
    this.timeLeft = RUN_SECONDS;
    this.bx = CX; this.bz = CZ; this.by = this.ground(CX, CZ) + 0.35;
    this.syncBall();
    const w = (this.game as any).weather;
    const wet = w?.wet ?? 0;
    this.toast('NEON RICOCHET', wet > 0.4 ? 'Wet slope - aim early, bank for 4' : 'Aim for the wall, not the ring - bank 4');
    this.snd('click_001.ogg', 0.5);
  }

  stop() {
    if (!this.active && !this.rolling) return;
    this.active = false;
    this.rolling = false;
    this.bx = CX; this.bz = CZ; this.by = this.ground(CX, CZ) + 0.35;
    this.syncBall();
    this.setHud('');
  }

  private roll() {
    if (!this.active || this.rolling) return;
    const p = this.game.player?.position;
    if (!p || this.game.player?.vehicle || this.game.dead) return;
    const facing = this.game.player?.facing ?? Math.PI / 2;
    const wet = (this.game as any).weather?.wet ?? 0;
    const sp = SPEED * (wet > 0.4 ? 0.92 : 1);
    this.vx = Math.sin(facing) * sp;
    this.vz = Math.cos(facing) * sp;
    this.bx = p.x; this.bz = p.z;
    this.by = this.ground(p.x, p.z) + 0.35;
    this.prevX = this.bx;
    this.rolling = true;
    this.banked = false;
    this.rollT = 0;
    this.travelled = 0;
    this.syncBall();
    this.snd('click_002.ogg', 0.5);
  }

  private stepRoll(d: number) {
    this.rollT += d;
    const wind = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (wind) { this.bx += wind.x * 0.15 * d; this.bz += wind.z * 0.15 * d; }
    this.prevX = this.bx;
    this.bx += this.vx * d;
    this.bz += this.vz * d;
    this.travelled += Math.hypot(this.vx, this.vz) * d;
    this.by = this.ground(this.bx, this.bz) + 0.35;
    this.ball.rotation.x += d * 10;
    this.ball.rotation.z -= d * 10;
    // Wall check: only while rolling, only on the west->east crossing.
    if (!this.banked && this.prevX < WALL_X && this.bx >= WALL_X && this.bz >= WALL_Z0 && this.bz <= WALL_Z1) {
      this.banked = true;
      this.bx = WALL_X - 0.4;
      const sp = Math.max(8, Math.hypot(this.vx, this.vz));
      this.vx = BANK_X * sp;
      this.vz = BANK_Z * sp;
      this.flash = 1;
      this.snd('bong_001.ogg', 0.8);
      this.toast('BANKED!', '50 degrees - now for the ring');
    }
    const inTarget = Math.hypot(this.bx - TX, this.bz - TZ) < 3.2;
    if (inTarget) { this.finishRoll(true); return; }
    if (this.travelled > MAX_ROLL || this.rollT > 4) this.finishRoll(false);
    else this.syncBall();
  }

  private finishRoll(hit: boolean) {
    this.rolling = false;
    this.syncBall();
    if (hit) {
      if (this.banked) {
        this.score += 1;
        this.toast(`BANKED ${this.score}/4`, 'Full point - bank another');
        this.snd('click_003.ogg', 0.7);
      } else {
        this.score += 0.5;
        this.toast('STRAIGHT HIT', 'Half a point - bank it next time');
        this.snd('click_001.ogg', 0.6);
      }
      if (this.score >= NEED) {
        this.active = false;
        this.wins++;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'neon ricochet ball' });
        this.toast('RICOCHET COMPLETE', `+${PAY.gig} dollars`);
        this.setHud('');
      }
      return;
    }
    this.timeLeft -= PENALTY;
    this.toast(this.banked ? 'BANKED MISS' : 'WALL MISS', `-${PENALTY}s - aim for the neon wall`);
    this.snd('back_001.ogg', 0.6);
  }

  update(dt: number) {
    const cam = this.game.gfx?.camera?.position;
    if (!cam) return;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.flash > 0) {
      this.flash = Math.max(0, this.flash - dt * 2);
      const pulse = 0.7 + this.flash * 1.8 + Math.sin(this.game.time * 3) * 0.15;
      if (this.wallMat.emissiveIntensity !== pulse) this.wallMat.emissiveIntensity = pulse;
    }
    this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        this.active = false; this.rolling = false;
        this.toast('TIME UP', `You banked ${this.score}/4`);
        this.setHud('');
      } else if (this.rolling) {
        this.stepRoll(d);
        this.setHud(`BALL ROLLING - ${this.banked ? 'banked, ring is ahead!' : 'hit the neon wall!'}`);
      } else {
        this.bx = CX; this.bz = CZ; this.by = this.ground(CX, CZ) + 0.35;
        this.syncBall();
        this.setHud(`BANK ${this.score}/${NEED} - ${Math.ceil(this.timeLeft)}s left`);
      }
      const p = this.game.player?.position;
      if (p && !this.game.player?.vehicle && !this.game.dead && !this.rolling && Math.hypot(p.x - CX, p.z - CZ) < 6) {
        (this.game as any).interact?.offer({
          id: 'neon-ricochet-roll', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: 'Roll ball - aim for the neon wall!',
          act: () => this.roll(),
        });
      }
      return;
    }
    this.setHud('');
    const p = this.game.player?.position;
    if (p && !this.game.player?.vehicle && !this.game.dead && this.open() && Math.hypot(p.x - CX, p.z - CZ) < 6) {
      this.setHud(`RICOCHET - bank 4 balls for ${PAY.gig} dollars`);
      (this.game as any).interact?.offer({
        id: 'neon-ricochet-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
        label: `Start Ricochet - bank 4, ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      rolling: this.rolling, banked: this.banked,
      score: this.score, timeLeft: Math.ceil(this.timeLeft),
      ballX: Math.round(this.bx), ballZ: Math.round(this.bz),
      open: this.open(), wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.ballGeo && m.geometry !== this.wallGeo) m.geometry.dispose(); });
    if (this.ballGeo) this.ballGeo.dispose();
    if (this.wallGeo) this.wallGeo.dispose();
    this.rings?.dispose();
    this.posts?.dispose();
    this.ballMat.dispose();
    this.wallMat.dispose();
    this.hud?.remove();
    delete (this.game as any).neonRicochetBall;
  }
}
