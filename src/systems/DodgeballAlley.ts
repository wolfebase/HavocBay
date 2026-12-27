/**
 * S1606 - Dodgeball Alley: throw, duck, repeat.
 * Court on the z=328 pavement at (-104, 340), a thin strip along the street
 * (18 m long, 4.5 m wide), 12:00-20:00, on foot. Start a
 * 4-minute match against 4 rival peds. The fun is a throw-and-duck duel: a
 * throw takes 0.65 s of wind-up, so a rival ball that lands while you are
 * mid-throw costs 10 seconds and cancels the throw - time the throw instead
 * of standing in a line. Rivals strafe and sidestep incoming balls, and
 * throw back. A hit pays PAY.job; all 4 pays PAY.gig. One ball batch, one
 * blip, 1 Hz rival-throw check, camera > 300 m returns early.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -104, CZ = 340;          // court centre (pavement south of the z=328 road)
const PX = -112, RX = -96;         // player line / rival line (along the street)
const Z_MIN = 338.5, Z_MAX = 341;   // pavement strip: 2.5 m of strafe room
const NEAR = 300, MATCH_S = 240, WINDUP = 0.65, HIT_PENALTY = 10;
const OPEN_H = 12, CLOSE_H = 20;
const BALL_SPEED = 22, BALL_R = 1.25, MAX_BALLS = 8;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Rival { model: CharacterModel; x: number; z: number; yaw: number; alive: boolean; throwCd: number; strafe: number; dodgeT: number; hitT: number }
interface Ball { on: boolean; x: number; y: number; z: number; vx: number; vz: number; fromRival: boolean; target: Rival | null; life: number }

export class DodgeballAlley implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private hits = 0;
  private matches = 0;
  private wins = 0;
  private windup = 0;
  private throwCd = 0;
  private stun = 0;
  private acc1Hz = 0;
  private cityPeds = false;
  private rivals: Rival[] = [];
  private rivalsBuilt = false;
  private balls: Ball[] = [];
  private ballBatch: InstBatch | null = null;
  private rings: InstHandle[] = [];
  private playerRing: InstHandle | null = null;
  private slabGeo: THREE.BoxGeometry | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3c', size: 9 };

  constructor(private game: Game) {
    (game as any).dodgeballAlley = this;
    this.group.name = 'dodgeball-alley';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'dodgeball', name: 'DODGEBALL', glyph: 'D', bg: '#a8321e',
        rows: () => [
          { t: 'Dodgeball Alley', s: this.active ? `${this.hits}/4 hit - ${Math.ceil(this.timeLeft)}s left` : '12:00-20:00, 4 rivals, 4 minutes', c: '#ffb08a' },
          { t: this.active ? 'Throw and duck' : 'Start a match', s: this.active ? 'Tap the prompt to throw - do not stand still' : `${PAY.job} per hit, ${PAY.gig} for all 4`, act: () => { if (!this.active) this.start(); } },
          { t: 'Matches', s: `${this.matches} started - ${this.wins} won`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // Court slab: one thin box along the pavement, 18 m long and 4.5 m wide.
    this.slabGeo = new THREE.BoxGeometry(18, 0.12, 4.5);
    const slab = new THREE.Mesh(this.slabGeo, mats.std({ color: 0x4a4f57, roughness: 0.95 }));
    slab.position.set(CX, 0.06, CZ);
    slab.castShadow = false; slab.receiveShadow = true;
    this.group.add(slab);
    // At most 6 props, all on the pavement strip, 2 m clear to walk past.
    props.add(this.group, 'barrier', { x: -114, z: CZ, rotY: Math.PI / 2, color: 0xff5a3c });
    props.add(this.group, 'barrier', { x: -94, z: CZ, rotY: Math.PI / 2, color: 0x2f8f5b });
    props.add(this.group, 'cones', { x: CX, z: 337.5, rotY: 0 });
    props.add(this.group, 'neon', { x: RX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'DODGE', color: 0xff5a3c });
    props.add(this.group, 'sign', { x: PX, z: 341, rotY: 0.2, text: 'DODGEBALL\nALLEY', color: 0xff5a3c });
    props.add(this.group, 'lamp', { x: PX, z: 338.5 });
    // Markers: player throw disc + one ring per rival spot.
    this.playerRing = inst.add('disc', { x: PX, y: 0.08, z: CZ, scale: 1.6, color: 0x35e0ff, owner: this.group });
    for (let i = 0; i < 4; i++) {
      this.rings.push(inst.add('ring', { x: RX, y: 0.08, z: Z_MIN + 0.3 + i * 0.7, scale: 1.3, color: 0xff5a3c, owner: this.group }));
    }
    // One ball batch for every ball in play.
    this.ballBatch = inst.batch('sphere', MAX_BALLS, { owner: this.group, color: 0xffd23f });
    for (let i = 0; i < MAX_BALLS; i++) {
      this.balls.push({ on: false, x: 0, y: -5, z: 0, vx: 0, vz: 0, fromRival: false, target: null, life: 0 });
      _m.makeTranslation(0, -5, 0);
      this.ballBatch.setMatrixAt(i, _m);
    }
    this.ballBatch.visible = false;
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private ensureRivals() {
    if (this.rivalsBuilt || this.disposed) return;
    this.rivalsBuilt = true;
    this.cityPeds = !!((this.game as any).pedestrians?.peds?.length);
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.23 + i * 0.17));
      const z = Z_MIN + 0.3 + i * 0.7;
      m.object.position.set(RX, 0, z);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.rivals.push({ model: m, x: RX, z, yaw: -Math.PI / 2, alive: true, throwCd: 2 + i, strafe: i % 2 ? 1 : -1, dodgeT: 0, hitT: 0 });
    }
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('DODGEBALL CLOSED', 'Opens 12:00-20:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Hop out to throw'); return; }
    this.ensureRivals();
    for (const r of this.rivals) { r.alive = true; r.throwCd = 2.5 + Math.random() * 2; r.dodgeT = 0; r.hitT = 0; r.model.play('idle', 0.15); }
    for (const b of this.balls) b.on = false;
    this.active = true; this.matches++; this.timeLeft = MATCH_S; this.hits = 0;
    this.windup = 0; this.throwCd = 0; this.stun = 0; this.acc1Hz = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'dodgeball-alley', text: 'Hit all 4 rivals before time runs out' });
    this.game.hud.toast('MATCH STARTED', 'Tap the prompt to throw - watch the wind-up');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { if (this.active) this.end(false, 'Match called off'); }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.windup = 0;
    for (const b of this.balls) b.on = false;
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'dodgeball alley sweep' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dodgeball-alley' });
      this.game.hud.toast('ALLEY SWEPT!', `${PAY.gig} dollars bonus - all 4 hit`);
    } else {
      this.game.hud.toast('MATCH OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'dodgeball-alley' });
    }
    for (const r of this.rivals) { r.alive = true; r.model.play('idle', 0.15); }
  }

  private launch(fromRival: boolean, sx: number, sz: number, tx: number, tz: number, target: Rival | null) {
    for (let i = 0; i < MAX_BALLS; i++) {
      const b = this.balls[i];
      if (b.on) continue;
      const dx = tx - sx, dz = tz - sz, d = Math.hypot(dx, dz) || 1;
      b.on = true; b.x = sx; b.y = 1.3; b.z = sz;
      b.vx = (dx / d) * BALL_SPEED; b.vz = (dz / d) * BALL_SPEED;
      b.fromRival = fromRival; b.target = target; b.life = 2;
      _c.setHex(fromRival ? 0xff3b30 : 0xffd23f);
      this.ballBatch?.setColorAt(i, _c);
      return;
    }
  }

  private playerThrow() {
    if (!this.active || this.windup > 0 || this.throwCd > 0 || this.stun > 0) return;
    let best: Rival | null = null, bestD = Infinity;
    const p = this.game.player.position;
    for (const r of this.rivals) {
      if (!r.alive) continue;
      const d = (r.x - p.x) ** 2 + (r.z - p.z) ** 2;
      if (d < bestD) { bestD = d; best = r; }
    }
    if (!best) return;
    this.windup = WINDUP; // vulnerable until the ball leaves
    this.throwCd = WINDUP + 0.9;
  }

  private releasePlayerBall() {
    const p = this.game.player.position;
    let best: Rival | null = null, bestD = Infinity;
    for (const r of this.rivals) {
      if (!r.alive) continue;
      const d = (r.x - p.x) ** 2 + (r.z - p.z) ** 2;
      if (d < bestD) { bestD = d; best = r; }
    }
    if (best) this.launch(false, p.x, p.z, best.x, best.z, best);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impact_001.ogg', { volume: 0.4, position: new THREE.Vector3(p.x, 1, p.z) });
  }

  private rivalHit(r: Rival) {
    r.alive = false; r.hitT = 0.8;
    r.model.play('hit', 0.05, true);
    this.hits++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'rival hit in dodgeball alley' });
    this.game.hud.toast('DIRECT HIT!', `+${PAY.job} dollars - ${this.hits}/4`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(r.x, 1, r.z) });
    if (this.hits >= 4) this.end(true, '');
  }

  private playerHit() {
    this.timeLeft = Math.max(0, this.timeLeft - HIT_PENALTY);
    if (this.windup > 0) {
      this.windup = 0; this.stun = 1.2;
      this.game.hud.toast('CAUGHT MID-THROW!', `${HIT_PENALTY} seconds lost - duck first, throw second`);
    } else {
      this.stun = 0.6;
      this.game.hud.toast('HIT!', `${HIT_PENALTY} seconds lost - keep moving`);
    }
    try { this.game.wanted?.addHeat(4); } catch { /* wanted optional */ }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/buzz_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private rivalThrow(r: Rival) {
    const p = this.game.player.position;
    this.launch(true, r.x, r.z, p.x, p.z, null);
    r.model.play('punch', 0.06, true);
  }

  // 1 Hz: rivals count down their throw timers and re-pick strafe direction.
  private rivalThink() {
    if (!this.active) return;
    const p = this.game.player.position;
    for (const r of this.rivals) {
      if (!r.alive) continue;
      if ((r.x - p.x) ** 2 + (r.z - p.z) ** 2 > 1600) continue; // 40 m
      if (r.throwCd > 0) r.throwCd -= 1;
      else { this.rivalThrow(r); r.throwCd = 3 + Math.random() * 2.5; }
      if (Math.random() < 0.25) r.strafe = -r.strafe;
    }
  }

  private stepRivals(dt: number) {
    const p = this.game.player.position;
    for (let i = 0; i < this.rivals.length; i++) {
      const r = this.rivals[i];
      if (r.hitT > 0) { r.hitT -= dt; if (r.hitT <= 0) r.model.play('idle', 0.15); }
      if (!r.alive) { r.model.object.position.set(r.x, 0, r.z); r.model.object.rotation.y = r.yaw; r.model.update(dt); continue; }
      // Dodge: an incoming player ball close by makes the rival sidestep hard.
      let dodging = false;
      for (const b of this.balls) {
        if (!b.on || b.fromRival || b.target !== r) continue;
        if ((b.x - r.x) ** 2 + (b.z - r.z) ** 2 < 64) { dodging = true; break; }
      }
      const speed = dodging ? 4.5 : 1.4;
      r.dodgeT = dodging ? Math.max(r.dodgeT, 0.35) : Math.max(0, r.dodgeT - dt);
      r.z += r.strafe * speed * dt;
      if (r.z < Z_MIN) { r.z = Z_MIN; r.strafe = 1; }
      if (r.z > Z_MAX) { r.z = Z_MAX; r.strafe = -1; }
      r.yaw = Math.atan2(p.x - r.x, p.z - r.z);
      r.model.object.position.set(r.x, 0, r.z);
      r.model.object.rotation.y = r.yaw;
      r.model.locomote(speed, 0.15);
      r.model.update(dt);
      if (this.rings[i]) { this.rings[i].set(r.x, 0.08, r.z, 1.3); this.rings[i].setColor(r.alive ? 0xff5a3c : 0x35e07f); }
    }
  }

  private stepBalls(dt: number) {
    if (!this.ballBatch) return;
    this.ballBatch.visible = this.active;
    const p = this.game.player.position;
    for (let i = 0; i < this.balls.length; i++) {
      const b = this.balls[i];
      if (!b.on) continue;
      b.x += b.vx * dt; b.z += b.vz * dt; b.life -= dt;
      let dead = b.life <= 0;
      if (!b.fromRival && b.target && b.target.alive) {
        if ((b.x - b.target.x) ** 2 + (b.z - b.target.z) ** 2 < BALL_R * BALL_R) { this.rivalHit(b.target); dead = true; }
        else if (b.x > RX + 2.5) dead = true; // sailed past the rival line
      }
      if (b.fromRival && !dead && (b.x - p.x) ** 2 + (b.z - p.z) ** 2 < BALL_R * BALL_R) { this.playerHit(); dead = true; }
      if (b.x < PX - 6 || b.x > RX + 5 || b.z < Z_MIN - 5 || b.z > Z_MAX + 5) dead = true;
      if (dead) b.on = false;
      _m.makeTranslation(b.x, b.on ? 1.3 : -5, b.z);
      this.ballBatch.setMatrixAt(i, _m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 >= NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearCourt = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600;

    if (!this.active) {
      this.ballBatch!.visible = false;
      if (this.openHours() && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'dodgeball-start', x: CX, y: 1, z: CZ, r: 10, priority: 3,
          label: `Start a match - ${PAY.job} per hit, ${PAY.gig} for all 4`,
          act: () => this.start(),
        });
        this.setHud(`DODGEBALL ALLEY 12:00-20:00 - hit 4 rivals, duck the throws back`);
      } else this.setHud('');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'Time up - the alley keeps its balls'); return; }
    if (this.windup > 0) {
      this.windup -= d;
      if (this.windup <= 0) { this.windup = 0; this.releasePlayerBall(); }
    }
    this.throwCd = Math.max(0, this.throwCd - d);
    this.stun = Math.max(0, this.stun - d);
    this.acc1Hz += d;
    if (this.acc1Hz >= 1) { this.acc1Hz = 0; this.rivalThink(); }
    if (nearCourt) this.stepRivals(d); else if (this.rivals.length) for (const r of this.rivals) r.model.update(d);
    this.stepBalls(d);
    // One blip: nearest live rival, else the court.
    let target: Rival | null = null, best = Infinity;
    for (const r of this.rivals) {
      if (!r.alive) continue;
      const dd = (r.x - p.x) ** 2 + (r.z - p.z) ** 2;
      if (dd < best) { best = dd; target = r; }
    }
    this.blip.x = target ? target.x : CX; this.blip.z = target ? target.z : CZ;
    this.game.frameBlips.push(this.blip);
    this.setHud(this.windup > 0 ? `DODGEBALL ${this.hits}/4 - THROWING... duck next! - ${Math.ceil(this.timeLeft)}s`
      : `DODGEBALL ${this.hits}/4 - ${Math.ceil(this.timeLeft)}s left - throw when safe`);
    if (!this.game.player.vehicle && !this.game.dead && this.windup <= 0 && this.throwCd <= 0 && this.stun <= 0) {
      (this.game as any).interact?.offer({
        id: 'dodgeball-throw', x: CX, y: 1.3, z: CZ, r: 30, priority: 7,
        label: 'Throw dodgeball',
        act: () => this.playerThrow(),
      });
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.openHours(),
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), hits: this.hits,
      rivals: this.rivals.length, alive: this.rivals.filter((r) => r.alive).length,
      cityPeds: this.cityPeds, matches: this.matches, wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    for (const r of this.rivals) this.game.gfx.scene.remove(r.model.object);
    this.rivals.length = 0;
    for (const h of this.rings) h.remove();
    this.rings.length = 0;
    this.playerRing?.remove(); this.playerRing = null;
    this.ballBatch?.dispose(); this.ballBatch = null;
    this.slabGeo?.dispose(); this.slabGeo = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).dodgeballAlley;
  }
}
