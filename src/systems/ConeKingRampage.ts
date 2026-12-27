/**
 * S1160 - Cone King Rampage: knock the cones, crown the lot.
 * At the roadworks fall-back (-41, -151, pavement north of the z=-164 street, 09:00-19:00) an interact.offer
 * (vehicleOk: true) starts a 4-minute rampage in your own car: 4 blipped
 * cone lines in order, 8 cones each. Drive through a line over 10 m/s to
 * knock 3 or more cones - PAY.petty per line, double over 14 m/s - and
 * finish all 4 for PAY.gig. Each line has a gold KING cone that only falls
 * after 3 cones in that line are down (chain) or over 16 m/s; no king pays
 * half. A line resets every 30 s (a run mid-reset
 * costs 10 s) and a cone-crew ped re-sets it - catching him within 3 m
 * costs 10 s. A run while wanted pays +25%. Roadworks.ts has no public
 * cone API (its cones are internal), so this uses one inst cone batch.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import type { Vehicle } from '../entities/Vehicle';

const CX = -41, CZ = -151;
const NEAR = 320;
const LINES = 4, PER_LINE = 8, TOTAL = LINES * PER_LINE;
const ROUND_SECONDS = 240, RESET_SECONDS = 30, RESET_WINDOW = 2;
const MIN_SPEED = 10, DOUBLE_SPEED = 14, KNOCK_RADIUS = 2.4, MIN_KNOCK = 3, CATCH_RADIUS = 3;
const KING_SPEED = 16, KING_MIN = 3, KING_COLOR = 0xffc93c;
const SCOOP_RADIUS = 2.3, SCOOP_REFUND = 2, SCOOP_KING_AT = 5, SCOOP_MIN_AGE = 0.4;
const _fwd = new THREE.Vector3();

const LINE_Z = [CZ, CZ + 14, CZ + 28, CZ + 42]; // -164, -150, -136, -122
const ORANGE = 0xff5a1a, WHITE = 0xe8e6de, YELLOW = 0xf2b705, DARK = 0x2a2c30;

const CONE_COLOR = new THREE.Color(ORANGE);
const CONE_DEAD = new THREE.Color(0x8a4a2a);
const KING_COL = new THREE.Color(KING_COLOR);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  list.push(tint(g.translate(x, y, z).toNonIndexed(), hex));
}

export class ConeKingRampage implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private cones!: InstBatch;
  private kings!: InstBatch;
  private kingKnocked = new Array(LINES).fill(false);
  private kingX = new Float32Array(LINES);
  private kingZ = new Float32Array(LINES);
  private kingVx = new Float32Array(LINES);
  private kingVz = new Float32Array(LINES);
  private kingRoll = new Float32Array(LINES);
  private kingRolling = new Array(LINES).fill(false);
  private ring!: InstHandle;
  private beacon!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a1a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private dummy = new THREE.Object3D();
  private disposed = false;
  private active = false;
  private line = 0;
  private timeLeft = 0;
  private resetLeft = RESET_SECONDS;
  private resetting = 0;
  private caughtCd = 0;
  private prevCarZ = 0;
  private havePrevZ = false;
  private knocked: boolean[] = new Array(TOTAL).fill(false);
  private wins = 0;
  private coneX = new Float32Array(TOTAL);
  private coneZ = new Float32Array(TOTAL);
  private coneVx = new Float32Array(TOTAL);
  private coneVz = new Float32Array(TOTAL);
  private coneRoll = new Float32Array(TOTAL);
  private coneRolling = new Array(TOTAL).fill(false);
  private coneAge = new Float32Array(TOTAL);
  private scooped = new Array(TOTAL).fill(false);
  private scoopCount = 0;
  private chain = 0;
  private chainActive = false;
  private chainLast = -10;
  private bestChain = 0;
  private jackpotBanked = false;
  private chainSoundCd = 0;
  private crew: CharacterModel | null = null;
  private crewFlee = 0;
  private crewHit = new Array(TOTAL).fill(false);
  private crewHits = 0;

  constructor(private game: Game) {
    (game as any).coneKingRampage = this;
    this.group.name = 'cone-king-rampage';
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.cones = inst.batch(prop('coneUnit'), TOTAL, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.85, 0.55), color: ORANGE });
    this.cones.visible = false;
    this.kings = inst.batch(prop('coneUnit'), LINES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.75, 1.15, 0.75), color: KING_COLOR });
    this.kings.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: ORANGE, owner: this.group, visible: false });
    this.beacon = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.4, sy: 18, sz: 1.4, color: ORANGE, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-rampage'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'cone-king', name: 'CONE KING', glyph: 'C', bg: '#c14a12',
        rows: () => [
          { t: 'Cone King Rampage', s: this.active ? `Line ${this.line + 1}/${LINES} - ${Math.ceil(this.timeLeft)}s left` : '09:00-19:00, 4 lines, finish pays gig', c: '#ff8a5a' },
          { t: 'Start a rampage', s: this.active ? 'Rampage live' : `Finish pays ${PAY.gig} dollars`, act: () => this.start() },
          { t: 'King cone', s: '3+ down, 16+ m/s, or scoop 5 rolling cones - any speed. Scoops refund 2s each', c: '#ffd23f' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return 0.18;
  }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 19; }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private wantedPay(base: number): number { return this.wantedLevel() > 0 ? Math.round(base * 1.25) : base; }

  private buildDressing() {
    props.add(this.group, 'sign', { x: CX, z: CZ - 4, text: 'CONE\nKING', color: ORANGE });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ - 2 });
    props.add(this.group, 'tyres', { x: CX - 6, z: CZ + 2, color: ORANGE });
    props.add(this.group, 'tyres', { x: CX + 6, z: CZ + 2, color: 0x333333 });
  }

  private conePos(i: number): { x: number; z: number } {
    const line = Math.floor(i / PER_LINE), j = i % PER_LINE;
    return { x: CX - 15.08 + j * 4.31, z: LINE_Z[line] };
  }

  private resetCone(i: number) {
    const p = this.conePos(i);
    this.coneX[i] = p.x; this.coneZ[i] = p.z;
    this.coneVx[i] = 0; this.coneVz[i] = 0; this.coneRoll[i] = 0; this.coneRolling[i] = false;
    this.coneAge[i] = 0; this.scooped[i] = false;
    this.crewHit[i] = false;
  }
  // Bend a knock toward the (nearest) crew ped so cones bounce into the crew
  // instead of just rolling away; speed is kept so chains still carry.
  private steerToCrew(i: number, vx: number, vz: number): [number, number] {
    if (!this.crew) return [vx, vz];
    let cp: THREE.Vector3; try { cp = this.crew.object.position; } catch { return [vx, vz]; }
    const dx = cp.x - this.coneX[i], dz = cp.z - this.coneZ[i], d = Math.hypot(dx, dz);
    if (d < 0.5) return [vx, vz];
    const sp = Math.max(Math.hypot(vx, vz), 6.5);
    const ox = sp > 0.1 ? vx / Math.hypot(vx, vz) : 0, oz = sp > 0.1 ? vz / Math.hypot(vx, vz) : 0;
    let bx = 0.35 * ox + 0.65 * (dx / d), bz = 0.35 * oz + 0.65 * (dz / d);
    const bl = Math.hypot(bx, bz) || 1;
    return [bx / bl * sp, bz / bl * sp];
  }
  private writeCone(i: number) {
    if (this.scooped[i]) {
      this.dummy.position.set(this.coneX[i], 0, this.coneZ[i]);
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(0, 0, 0);
      this.dummy.updateMatrix();
      this.cones.setMatrixAt(i, this.dummy.matrix);
      this.cones.setColorAt(i, CONE_COLOR);
      return;
    }
    this.dummy.position.set(this.coneX[i], this.ground(this.coneX[i], this.coneZ[i]) + (this.coneRolling[i] ? 0.12 : 0), this.coneZ[i]);
    if (this.coneRolling[i]) this.dummy.rotation.set(0, 0, this.coneRoll[i]);
    else if (this.knocked[i]) {
      this.dummy.position.x += i % 2 === 0 ? 0.7 : -0.7;
      this.dummy.rotation.set(Math.PI / 2, 0, 0);
    } else this.dummy.rotation.set(0, (i % 5) * 0.3, 0);
    this.dummy.scale.set(1, 1, 1);
    this.dummy.updateMatrix();
    this.cones.setMatrixAt(i, this.dummy.matrix);
    this.cones.setColorAt(i, this.knocked[i] ? CONE_DEAD : CONE_COLOR);
  }
  private refreshCones() { for (let i = 0; i < TOTAL; i++) { this.resetCone(i); this.writeCone(i); } }
  private lineKnockedCount(line: number): number {
    let n = 0; const base = line * PER_LINE;
    for (let j = 0; j < PER_LINE; j++) if (this.knocked[base + j]) n++;
    return n;
  }
  private resetKing(line: number) {
    this.kingX[line] = CX; this.kingZ[line] = LINE_Z[line];
    this.kingVx[line] = 0; this.kingVz[line] = 0; this.kingRoll[line] = 0; this.kingRolling[line] = false;
  }
  private writeKing(line: number) {
    this.dummy.position.set(this.kingX[line], this.ground(this.kingX[line], this.kingZ[line]) + (this.kingRolling[line] ? 0.12 : 0), this.kingZ[line]);
    if (this.kingRolling[line]) this.dummy.rotation.set(0, 0, this.kingRoll[line]);
    else if (this.kingKnocked[line]) { this.dummy.position.x += 0.8; this.dummy.rotation.set(Math.PI / 2, 0, 0); }
    else this.dummy.rotation.set(0, line * 0.4, 0);
    this.dummy.scale.set(1, 1, 1);
    this.dummy.updateMatrix();
    this.kings.setMatrixAt(line, this.dummy.matrix);
    this.kings.setColorAt(line, this.kingKnocked[line] ? CONE_DEAD : KING_COL);
  }
  private refreshKings() { for (let l = 0; l < LINES; l++) { this.resetKing(l); this.writeKing(l); } }
  private knockKing(line: number, vx: number, vz: number, viaScoop = false): boolean {
    if (this.kingKnocked[line]) return false;
    const sp = Math.hypot(vx, vz) || 8;
    const out = Math.max(6, Math.min(12, sp * 0.6));
    this.kingKnocked[line] = true;
    this.kingVx[line] = vx / sp * out; this.kingVz[line] = vz / sp * out;
    this.kingRoll[line] = 0; this.kingRolling[line] = true;
    if (!this.chainActive || this.game.time - this.chainLast > 1.5) { this.chain = 1; this.chainActive = true; }
    else this.chain++;
    this.chainLast = this.game.time;
    this.game.shake = Math.max(this.game.shake, 0.04);
    this.game.hud.toast('KING CONE DOWN!', viaScoop ? `Line ${line + 1} king fell - ${SCOOP_KING_AT} scoops, any speed - full line pay` : `Line ${line + 1} king fell - full line pay${this.lineKnockedCount(line) >= KING_MIN && sp <= KING_SPEED ? ' (chain, not speed)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
    this.writeKing(line);
    return true;
  }
  // King gate: only 3+ cones already down in this line, or a knock faster than KING_SPEED.
  private tryKing(line: number, vx: number, vz: number): boolean {
    if (line < 0 || line >= LINES || this.kingKnocked[line]) return false;
    if (this.lineKnockedCount(line) < KING_MIN && Math.hypot(vx, vz) <= KING_SPEED) return false;
    return this.knockKing(line, vx, vz);
  }
  private stepKings(dt: number) {
    for (let l = 0; l < LINES; l++) {
      if (!this.kingRolling[l]) continue;
      const damp = Math.exp(-0.85 * dt);
      this.kingVx[l] *= damp; this.kingVz[l] *= damp;
      this.kingX[l] += this.kingVx[l] * dt; this.kingZ[l] += this.kingVz[l] * dt;
      this.kingRoll[l] += Math.hypot(this.kingVx[l], this.kingVz[l]) * dt * 1.6 * (this.kingVx[l] < 0 ? -1 : 1);
      if (Math.hypot(this.kingVx[l], this.kingVz[l]) < 1.1) { this.kingRolling[l] = false; this.kingVx[l] = 0; this.kingVz[l] = 0; }
      this.writeKing(l);
    }
  }
  private knockCone(i: number, vx: number, vz: number, byChain: boolean) {
    if (this.knocked[i]) return false;
    this.knocked[i] = true;
    const [svx, svz] = this.steerToCrew(i, vx, vz);
    this.coneVx[i] = svx; this.coneVz[i] = svz; this.coneRoll[i] = 0; this.coneRolling[i] = true; this.coneAge[i] = 0;
    if (!this.chainActive || this.game.time - this.chainLast > 1.5) { this.chain = 1; this.chainActive = true; }
    else this.chain++;
    this.chainLast = this.game.time;
    this.writeCone(i);
    return true;
  }
  private stepRolling(dt: number) {
    if (!this.chainActive) return;
    if (this.chainSoundCd > 0) this.chainSoundCd -= dt;
    let anyRolling = false;
    for (let i = 0; i < TOTAL; i++) {
      if (!this.coneRolling[i]) continue;
      anyRolling = true;
      this.coneAge[i] += dt;
      const damp = Math.exp(-0.85 * dt);
      this.coneVx[i] *= damp; this.coneVz[i] *= damp;
      this.coneX[i] += this.coneVx[i] * dt; this.coneZ[i] += this.coneVz[i] * dt;
      this.coneRoll[i] += Math.hypot(this.coneVx[i], this.coneVz[i]) * dt * 1.6 * (this.coneVx[i] < 0 ? -1 : 1);
      // Bounced cone reaches the crew: extra chain link, crew flees, cone rebounds.
      if (this.crew && !this.crewHit[i]) {
        let cp: THREE.Vector3 | null = null; try { cp = this.crew.object.position; } catch { /* gone */ }
        if (cp && (cp.x - this.coneX[i]) ** 2 + (cp.z - this.coneZ[i]) ** 2 < 2.1) {
          this.crewHit[i] = true; this.crewHits++; this.chain++; this.chainLast = this.game.time;
          this.crewFlee = Math.max(this.crewFlee, 1.6);
          const dx = this.coneX[i] - cp.x, dz = this.coneZ[i] - cp.z, d = Math.max(0.4, Math.hypot(dx, dz));
          const sp = Math.max(5.5, Math.hypot(this.coneVx[i], this.coneVz[i]));
          this.coneVx[i] = dx / d * sp; this.coneVz[i] = dz / d * sp;
          this.game.shake = Math.max(this.game.shake, 0.03);
          if (this.chain >= 5) this.game.hud.toast(`BOUNCE CHAIN x${this.chain}!`, `Into the crew - 5+ banks ${PAY.job} x chain squared`);
          if (this.chainSoundCd <= 0) { this.chainSoundCd = 0.12; try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5 }); } catch { /* optional */ } }
          this.writeCone(i);
          continue;
        }
      }
      if (Math.hypot(this.coneVx[i], this.coneVz[i]) < 1.1) {
        this.coneRolling[i] = false; this.coneVx[i] = 0; this.coneVz[i] = 0; this.writeCone(i); continue;
      }
      for (let j = 0; j < TOTAL; j++) {
        if (this.knocked[j] || j === i) continue;
        const dx = this.coneX[j] - this.coneX[i], dz = this.coneZ[j] - this.coneZ[i];
        if (dx * dx + dz * dz < 5.76) {
          const d = Math.max(0.4, Math.hypot(dx, dz));
          const sp = Math.max(5.5, Math.hypot(this.coneVx[i], this.coneVz[i]) * 0.88);
          this.knockCone(j, dx / d * sp, dz / d * sp * 0.6 + this.coneVz[i] * 0.3, true);
          this.game.shake = Math.max(this.game.shake, 0.015);
          if (this.chainSoundCd <= 0) {
            this.chainSoundCd = 0.12;
            try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
          }
          break;
        }
      }
      // A rolling cone reaching its own line's king can topple it - but only
      // once 3+ cones in that line are down (or the cone itself is over 16 m/s).
      const kl = Math.floor(i / PER_LINE);
      if (!this.kingKnocked[kl] && (this.kingX[kl] - this.coneX[i]) ** 2 + (this.kingZ[kl] - this.coneZ[i]) ** 2 < 5.76) {
        this.tryKing(kl, this.coneVx[i], this.coneVz[i]);
      }
      if (this.coneRolling[i]) this.writeCone(i);
    }
    if (!anyRolling && this.chainActive && this.game.time - this.chainLast > 0.9) this.resolveChain();
  }
  // Drive over a cone that is still rolling (after a brief grace so the car
  // that knocked it cannot scoop it instantly): scoop it into the load, refund
  // the line timer, and count it toward the 5-scoop KING drop for this line.
  private scoopCone(i: number, veh: Vehicle) {
    if (!this.knocked[i] || !this.coneRolling[i] || this.scooped[i]) return;
    this.scooped[i] = true; this.coneRolling[i] = false; this.coneVx[i] = 0; this.coneVz[i] = 0;
    this.resetLeft = Math.min(RESET_SECONDS, this.resetLeft + SCOOP_REFUND);
    this.game.shake = Math.max(this.game.shake, 0.015);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.35 }); } catch { /* optional */ }
    this.writeCone(i);
    if (Math.floor(i / PER_LINE) !== this.line) return;
    this.scoopCount++;
    if (this.scoopCount >= 3 && this.scoopCount < SCOOP_KING_AT && !this.kingKnocked[this.line]) {
      this.game.hud.toast(`SCOOPED ${this.scoopCount}/${SCOOP_KING_AT}!`, `+${SCOOP_REFUND}s on the line timer - ${SCOOP_KING_AT - this.scoopCount} more drops the KING at any speed`);
    }
    if (this.scoopCount >= SCOOP_KING_AT && !this.kingKnocked[this.line]) {
      const f = veh.forward(_fwd);
      this.knockKing(this.line, f.x * 8, f.z * 8, true);
    }
  }
  private stepScoops(veh: Vehicle) {
    const px = veh.position.x, pz = veh.position.z, r2 = SCOOP_RADIUS * SCOOP_RADIUS;
    for (let i = 0; i < TOTAL; i++) {
      if (!this.knocked[i] || !this.coneRolling[i] || this.scooped[i] || this.coneAge[i] < SCOOP_MIN_AGE) continue;
      if ((this.coneX[i] - px) ** 2 + (this.coneZ[i] - pz) ** 2 < r2) this.scoopCone(i, veh);
    }
  }
  private resolveChain() {
    const chain = this.chain;
    this.chainActive = false; this.chain = 0;
    if (chain > this.bestChain) { this.bestChain = chain; this.save(); }
    if (chain >= 5) {
      if (chain >= 8) this.jackpotBanked = true;
      const pay = this.wantedPay(PAY.job * chain * chain);
      this.game.bus.emit('cash', { amount: pay, reason: `cone king bounce chain x${chain}` });
      this.game.hud.toast(`BOUNCE CHAIN x${chain}!`, `+${pay} dollars - ${PAY.job} x ${chain} squared${this.crewHits ? `, ${this.crewHits} crew hits` : ''}`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
    } else if (chain >= 3) {
      const pay = this.wantedPay(chain * 10);
      this.game.bus.emit('cash', { amount: pay, reason: `cone king chain x${chain}` });
      this.game.hud.toast(`CHAIN x${chain}!`, `+${pay} dollars - bounce 5+ into the crew for ${PAY.job} x chain squared`);
    }
    this.crewHits = 0;
    const base = this.line * PER_LINE;
    const total = this.knocked.slice(base, base + PER_LINE).filter(Boolean).length;
    if (total >= MIN_KNOCK) {
      const kingDown = this.kingKnocked[this.line];
      if (chain < 5) {
        // No king, half pay: set up 3+ cones first (or go over 16 m/s at the king).
        const pay = this.wantedPay(kingDown ? PAY.petty : Math.round(PAY.petty / 2));
        this.game.bus.emit('cash', { amount: pay, reason: `cone line ${this.line + 1} knocked${kingDown ? '' : ' - no king, half pay'}` });
        this.game.hud.toast(`LINE ${this.line + 1} KNOCKED!`, `${total}/${PER_LINE} cones${kingDown ? ' + KING' : ' - NO KING, HALF PAY'} - +${pay} dollars${this.wantedLevel() > 0 ? ' (+25% wanted)' : ''}`);
      } else this.game.hud.toast(`LINE ${this.line + 1} KNOCKED!`, `${total}/${PER_LINE} cones${kingDown ? ' + KING' : ' - NO KING'} - bounce chain covers the line`);
      this.line++; this.scoopCount = 0;
      if (this.line >= LINES) { this.end(true); return; }
      this.resetLeft = RESET_SECONDS; this.resetting = 0;
      this.game.hud.toast(`NEXT LINE ${this.line + 1}/${LINES}`, 'Follow the blip - keep it over 10 m/s');
    } else if (chain > 0) {
      this.game.hud.toast('LINE NOT CLEAN', `${total}/${PER_LINE} cones down - need ${MIN_KNOCK}, run it again`);
    }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    const veh = this.game.player.vehicle;
    if (!veh) { this.game.hud.toast('CONE KING', 'Get in a car first - cones only fall at speed'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 12) { this.game.hud.toast('CONE KING', 'Go to the start ring at the sign first'); return; }
    if (!this.openHours()) { this.game.hud.toast('CONE KING CLOSED', 'Rampages run 09:00-19:00'); return; }
    this.active = true; this.line = 0; this.timeLeft = ROUND_SECONDS;
    this.resetLeft = RESET_SECONDS; this.resetting = 0; this.caughtCd = 0; this.crewFlee = 0;
    this.chain = 0; this.chainActive = false; this.chainLast = -10; this.jackpotBanked = false; this.chainSoundCd = 0;
    this.scoopCount = 0;
    this.havePrevZ = false;
    this.knocked = new Array(TOTAL).fill(false);
    this.kingKnocked = new Array(LINES).fill(false);
    this.cones.visible = true; this.kings.visible = true;
    this.refreshCones(); this.refreshKings();
    this.spawnCrew();
    this.game.bus.emit('mission', { kind: 'start', id: 'cone-king-rampage', text: 'Knock 4 cone lines over 10 m/s in 4 minutes' });
    this.game.hud.toast('CONE KING RAMPAGE!', `4 lines - over 10 m/s - chase rolling cones: scoop 5 drops the KING at any speed, each scoop +${SCOOP_REFUND}s - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnCrew() {
    if (this.crew) { try { this.group.remove(this.crew.object); } catch { /* gone */ } this.crew = null; }
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('worker', false, () => 0.31)); } catch { /* default look */ }
    m.object.position.set(CX, this.ground(CX, CZ), LINE_Z[0] - 3);
    m.object.rotation.y = 0;
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.crew = m;
  }

  private end(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    this.chain = 0; this.chainActive = false;
    for (let i = 0; i < TOTAL; i++) this.coneRolling[i] = false;
    for (let l = 0; l < LINES; l++) this.kingRolling[l] = false;
    this.cones.visible = false; this.kings.visible = false;
    this.ring.setVisible(false); this.beacon.setVisible(false);
    if (this.crew) { try { this.group.remove(this.crew.object); } catch { /* gone */ } this.crew = null; }
    this.setHud('');
    if (ok) {
      this.wins++; this.save();
      if (this.jackpotBanked) {
        this.game.bus.emit('mission', { kind: 'pass', id: 'cone-king-rampage', text: 'All 4 cone lines knocked - jackpot already banked' });
        this.game.hud.toast('CONE KING!', 'All 4 lines crowned - jackpot already banked');
      } else {
        const gig = this.wantedPay(PAY.gig);
        this.game.bus.emit('cash', { amount: gig, reason: 'cone king rampage complete' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'cone-king-rampage', text: `All 4 cone lines knocked - +${gig} dollars` });
        this.game.hud.toast('CONE KING!', `All 4 lines crowned - +${gig} dollars`);
      }
      try { this.game.wanted?.addHeat?.(-25); } catch { /* optional */ }
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cone-king-rampage', text: why || 'Rampage over' });
      this.game.hud.toast('RAMPAGE OVER', why || 'No crown this time');
    }
  }

  private crossLine(veh: { position: THREE.Vector3; speed: number }) {
    const z = LINE_Z[this.line];
    const carZ = veh.position.z;
    if (!this.havePrevZ) { this.havePrevZ = true; this.prevCarZ = carZ; return; }
    const crossed = (this.prevCarZ - z) * (carZ - z) < 0 || Math.abs(carZ - z) < 0.6;
    const dirZ = Math.sign(carZ - this.prevCarZ) || 1;
    this.prevCarZ = carZ;
    if (!crossed) return;
    const speed = Math.abs(veh.speed);
    if (this.resetting > 0) {
      this.timeLeft -= 10;
      this.game.hud.toast('MID-RESET!', 'The crew is re-setting that line - 10 seconds off');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      return;
    }
    if (speed <= MIN_SPEED) {
      this.game.hud.toast('TOO SLOW', `Need over ${MIN_SPEED} m/s through the line - ${speed.toFixed(1)} m/s`);
      return;
    }
    let n = 0;
    const base = this.line * PER_LINE;
    for (let j = 0; j < PER_LINE; j++) {
      const idx = base + j;
      if (this.knocked[idx]) continue;
      const p = this.conePos(idx);
      if (Math.abs(veh.position.x - p.x) < KNOCK_RADIUS) {
        const dirX = Math.sign(p.x - veh.position.x) || 1;
        const sp = Math.max(7, Math.min(14, speed * 0.6));
        if (this.knockCone(idx, dirX * sp, dirZ * Math.min(2, speed * 0.15), false)) n++;
      }
    }
    if (n > 0) {
      this.game.shake = Math.max(this.game.shake, 0.02);
      try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
    // The gold king at the line centre: only a near pass counts, and only
    // once 3+ cones in this line are down or the pass is over 16 m/s.
    if (Math.abs(veh.position.x - CX) < KNOCK_RADIUS) this.tryKing(this.line, Math.sign(CX - veh.position.x || 1) * speed, dirZ * speed);
  }

  private resetLine() {
    this.chain = 0; this.chainActive = false; this.scoopCount = 0;
    const base = this.line * PER_LINE;
    for (let j = 0; j < PER_LINE; j++) { this.knocked[base + j] = false; this.resetCone(base + j); this.writeCone(base + j); }
    this.kingKnocked[this.line] = false; this.resetKing(this.line); this.writeKing(this.line);
    this.resetting = RESET_WINDOW;
    this.resetLeft = RESET_SECONDS;
    this.timeLeft -= 10;
    this.game.hud.toast('LINE RESET!', 'The crew re-set the cones - 10 seconds off the clock');
  }

  private updateCrew(dt: number) {
    const crew = this.crew; if (!crew) return;
    try { crew.update(dt); } catch { /* not ready */ }
    const o = crew.object;
    if (this.caughtCd > 0) this.caughtCd -= dt;
    if (this.crewFlee > 0) {
      this.crewFlee -= dt;
      o.position.z += 5 * dt;
      o.rotation.y = Math.PI;
      return;
    }
    const target = this.resetting > 0 ? LINE_Z[this.line] : LINE_Z[this.line] - 3;
    const tx = CX, tz = target;
    const dx = tx - o.position.x, dz = tz - o.position.z, d = Math.hypot(dx, dz);
    if (d > 0.5) {
      const step = Math.min(d, 3.2 * dt);
      o.position.x += dx / d * step; o.position.z += dz / d * step;
      o.position.y = this.ground(o.position.x, o.position.z);
      o.rotation.y = Math.atan2(dx, dz);
      try { crew.play('walk', 0.1); } catch { /* not ready */ }
    } else try { crew.play('idle', 0.1); } catch { /* not ready */ }
    const p = this.game.player.position;
    if (this.caughtCd <= 0 && Math.hypot(p.x - o.position.x, p.z - o.position.z) < CATCH_RADIUS) {
      this.caughtCd = 15; this.crewFlee = 1.6;
      this.timeLeft -= 10;
      this.game.hud.toast('CREW CAUGHT!', 'You spooked the cone crew - 10 seconds off');
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;

    if (!this.active) {
      this.ring.set(CX, this.ground(CX, CZ) + 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) {
        this.blip.x = CX; this.blip.z = CZ;
        this.blip.color = this.openHours() ? '#ff5a1a' : '#888888'; this.blip.size = 9;
        this.game.frameBlips.push(this.blip);
      }
      if (!this.game.dead && this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'cone-king-start', x: CX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: this.openHours() ? `Cone King Rampage - 4 lines, finish pays ${PAY.gig} dollars` : 'Cone King closed - open 09:00-19:00',
          act: () => this.start(),
        });
      }
      this.setHud(camNear ? `CONE KING - fell 3+ cones then the gold KING for full pay (16+ m/s also drops it), best chain ${this.bestChain}, crowns ${this.wins}` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, `Out of time - line ${this.line + 1} of ${LINES} standing`); return; }
    if (this.game.dead) { this.end(false, 'You went down mid-rampage'); return; }
    const veh = this.game.player.vehicle;
    if (!veh) { this.setHud('GET BACK IN YOUR CAR - rampage keeps running'); }
    if (veh) {
      this.crossLine(veh as { position: THREE.Vector3; speed: number });
      this.stepScoops(veh as Vehicle);
    }
    this.stepRolling(dt);
    this.stepKings(dt);
    if (!this.active) return;
    if (this.resetting > 0) this.resetting -= dt;
    else {
      this.resetLeft -= dt;
      if (this.resetLeft <= 0) this.resetLine();
    }
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 160) this.updateCrew(dt);

    const lz = LINE_Z[this.line];
    this.blip.x = CX; this.blip.z = lz; this.blip.color = '#ff5a1a'; this.blip.size = 11;
    this.game.frameBlips.push(this.blip);
    this.ring.set(CX, this.ground(CX, lz) + 0.06, lz, 3.2 + Math.sin(this.game.time * 5) * 0.4);
    this.ring.setColor(this.resetting > 0 ? 0xffd23f : 0xff5a1a);
    this.ring.setVisible(true);
    this.beacon.setTRS(CX, this.ground(CX, lz), lz, 1.4, 18, 1.4);
    this.beacon.setVisible(true);
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`CONE KING - LINE ${this.line + 1}/${LINES} - ${mins}:${String(secs).padStart(2, '0')} left - reset in ${Math.max(0, Math.ceil(this.resetLeft))}s - KING ${this.kingKnocked[this.line] ? 'DOWN' : `${this.lineKnockedCount(this.line)}/${KING_MIN} then chain, 16+ m/s or ${this.scoopCount}/${SCOOP_KING_AT} scoops`} - SCOOPS ${this.scoopCount}/${SCOOP_KING_AT} (+${SCOOP_REFUND}s each)${this.chainActive ? ` - CHAIN x${this.chain}` : ''}${this.resetting > 0 ? ' - RESET' : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, line: this.line, lines: LINES,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), resetLeft: Math.max(0, Math.round(this.resetLeft * 10) / 10),
      resetting: this.resetting > 0, knocked: this.knocked.filter(Boolean).length, wins: this.wins,
      open: this.openHours(), x: CX, z: CZ, chain: this.chain, chainActive: this.chainActive,
      bestChain: this.bestChain, jackpotBanked: this.jackpotBanked, rolling: this.coneRolling.filter(Boolean).length, crewHits: this.crewHits,
      kings: this.kingKnocked.filter(Boolean).length, kingDown: this.kingKnocked[this.line], kingMin: KING_MIN, kingSpeed: KING_SPEED,
      scoops: this.scoopCount, scooped: this.scooped.filter(Boolean).length, scoopKingAt: SCOOP_KING_AT,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-cone-king') ?? '{}'); this.wins = Number(s.wins) || 0; this.bestChain = Number(s.bestChain) || 0; } catch { this.wins = 0; this.bestChain = 0; } }
  private save() { try { localStorage.setItem('havocbay-cone-king', JSON.stringify({ wins: this.wins, bestChain: this.bestChain })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.cones.dispose(); this.kings.dispose(); this.ring.remove(); this.beacon.remove(); } catch { /* already gone */ }
    if (this.crew) { try { this.group.remove(this.crew.object); } catch { /* gone */ } this.crew = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).coneKingRampage;
  }
}
