// clearing: 36
/**
 * Gull Bidding War - the gulls outbid you.
 * East beach field at (1151, 561), ground y 4.5, open 10:00-19:00.
 * The fun is: bidding against a gull that bluffs - every second the gull raises
 * you, but a gull that overbids its hidden limit drops its paddle and loses, so
 * you call on the gull, not on the fish. A/D (or the stick) picks a paddle,
 * hold the prompt to bid. Outbidding the gull banks PAY.petty; winning all 4
 * crates pays PAY.job, and 4 crates lost to gulls pays PAY.score. A gull that
 * steals your paddle costs PAY.petty.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1151, CZ = 561;
const GY = 4.5;
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 19;
const RUN_S = 240;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

interface CrateState { state: 'open' | 'won' | 'lost'; playerBid: number; gullBid: number; limit: number }

export class GullBiddingWar implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private crates!: InstBatch;
  private paddles!: InstBatch;
  private ring: InstHandle | null = null;
  private peds: CharacterModel[] = [];
  private disposed = false;
  private running = false;
  private left = 0;
  private sel = 0;
  private selCd = 0;
  private gullT = 1;
  private stealCd = 0;
  private cs: CrateState[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).gullBiddingWar = this;
    this.group.name = 'gull-bidding-war';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < 4; i++) this.cs.push({ state: 'open', playerBid: 0, gullBid: 0, limit: 40 });
    this.build();
    this.refreshAll();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, y: GY, z: CZ, rotY: -2.36, text: 'GULL AUCTION', color: 0x2fa8d8 });
    props.add(this.group, 'neon', { x: CX - 3.2, y: GY + 4.3, z: CZ - 3.2, rotY: -2.36, text: 'BID HIGH', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 5, y: GY, z: CZ - 7, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 5, y: GY, z: CZ + 7, rotY: 2.4, color: 0x9fe8ff });
    props.add(this.group, 'bench', { x: CX + 2, y: GY, z: CZ - 6.5, rotY: 0.4 });
    props.add(this.group, 'cart', { x: CX - 6, y: GY, z: CZ + 4.5, rotY: -0.5, color: 0x2fa8d8 });
    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.crates = inst.batch(prop('crateUnit'), 4, { owner: this.group });
    this.paddles = inst.batch('box', 4, { owner: this.group });
    for (let i = 0; i < 4; i++) {
      _m.compose(_p.set(CX + 3.5 + i * 3.4, GY + 0.45, CZ + 3.5), _q.identity(), _s.set(1.5, 0.9, 1.1));
      this.crates.setMatrixAt(i, _m);
      _m.compose(_p.set(CX + 3.5 + i * 3.4, GY + 1.1, CZ - 2.5), _q.identity(), _s.set(0.7, 0.55, 0.08));
      this.paddles.setMatrixAt(i, _m);
    }
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(CX + 3.5 + i * 3.4, GY, CZ - 2.5);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private refreshAll() {
    for (let i = 0; i < 4; i++) { this.refreshCrate(i); this.refreshPaddle(i); }
  }

  private refreshCrate(i: number) {
    const c = this.cs[i];
    this.crates.setColorAt(i, _c.setHex(c.state === 'won' ? 0x3cdc5a : c.state === 'lost' ? 0xcc4444 : 0x7fd4ff));
  }

  private refreshPaddle(i: number) {
    const c = this.cs[i];
    const flat = c.state === 'won';
    _e.set(flat ? -Math.PI / 2 : -0.15, 0, 0);
    _q.setFromEuler(_e);
    _m.compose(_p.set(CX + 3.5 + i * 3.4, flat ? GY + 0.12 : GY + 1.1, CZ - 2.5), _q, _s.set(0.7, 0.55, 0.08));
    this.paddles.setMatrixAt(i, _m);
    const col = c.state === 'won' ? 0x3cdc5a : c.state === 'lost' ? 0xcc4444 : this.running && i === this.sel ? 0xffd23f : 0xf2e8d0;
    this.paddles.setColorAt(i, _c.setHex(col));
  }

  private openNow() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private wonCount() { let n = 0; for (const c of this.cs) if (c.state === 'won') n++; return n; }
  private lostCount() { let n = 0; for (const c of this.cs) if (c.state === 'lost') n++; return n; }

  private nextOpen(from: number, dir: 1 | -1): number {
    for (let k = 1; k <= 4; k++) {
      const i = ((from + dir * k) % 4 + 4) % 4;
      if (this.cs[i].state === 'open') return i;
    }
    return from;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'gull bidding war entry')) {
      this.game.hud.toast('GULL AUCTION', 'Entry is free this round - no cash');
    }
    this.running = true;
    this.left = RUN_S;
    this.sel = 0;
    this.selCd = 0;
    this.gullT = 1;
    this.stealCd = 0;
    for (const c of this.cs) { c.state = 'open'; c.playerBid = 0; c.gullBid = 0; c.limit = 30 + Math.floor(Math.random() * 3) * 10; }
    this.refreshAll();
    this.game.bus.emit('mission', { kind: 'start', id: 'gull-bidding-war', text: 'Gull bidding war: outbid the gulls, call their bluffs' });
    this.game.hud.toast('GULL AUCTION', `4 minutes - A/D picks a paddle, hold to bid, ${PAY.petty} dollars a crate`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.refreshAll();
  }

  busy() { return this.running; }

  private finish() {
    const won = this.wonCount(), lost = this.lostCount();
    if (won === 4) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'all four gull crates won' });
      this.game.hud.toast('ALL FOUR CRATES', `+${PAY.job} dollars - the gulls went home empty`);
    } else if (lost === 4) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'gulls won every crate' });
      this.game.hud.toast('GULLS FEAST', `All 4 lost - score payout +${PAY.score} dollars`);
    }
    this.game.bus.emit('mission', { kind: won > 0 ? 'pass' : 'fail', id: 'gull-bidding-war' });
    this.stop();
  }

  private resolveCrate(i: number, won: boolean) {
    const c = this.cs[i];
    if (c.state !== 'open') return;
    c.state = won ? 'won' : 'lost';
    this.refreshCrate(i);
    this.refreshPaddle(i);
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'gull dropped its paddle' });
      this.game.hud.toast('GULL DROPPED!', `Paddle down - crate ${i + 1} banked +${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, GY + 1, CZ) });
    } else {
      this.game.hud.toast('GULL WINS', `Crate ${i + 1} goes to the gull at ${c.gullBid}`);
    }
    if (this.wonCount() + this.lostCount() >= 4) this.finish();
    else { this.sel = this.nextOpen(i, 1); this.gullT = 1; this.refreshPaddle(i); for (let k = 0; k < 4; k++) this.refreshPaddle(k); }
  }

  private bid() {
    if (!this.running || this.disposed) return;
    const c = this.cs[this.sel];
    if (c.state !== 'open') return;
    const wasAhead = c.playerBid > c.gullBid;
    c.playerBid += 10;
    if (!wasAhead && c.playerBid > c.gullBid) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'outbid the gull' });
      this.game.hud.toast('OUTBID!', `You ${c.playerBid} beat the gull ${c.gullBid} - +${PAY.petty} dollars`);
    }
    this.refreshPaddle(this.sel);
  }

  private gullRaise() {
    const c = this.cs[this.sel];
    if (c.state !== 'open') return;
    if (c.gullBid >= c.limit) {
      this.resolveCrate(this.sel, c.playerBid > c.gullBid);
      return;
    }
    c.gullBid += 10;
    if (this.stealCd <= 0 && c.playerBid > 0 && Math.random() < 0.12) {
      this.stealCd = 6;
      c.playerBid = 0;
      takeUpTo(this.game, PAY.petty, 'paddle stolen by a gull');
      this.game.hud.toast('PADDLE STOLEN!', `A gull snatched your paddle - ${PAY.petty} dollars lost`);
    } else if (c.playerBid <= c.gullBid) {
      this.game.hud.toast('GULL RAISES', `Gull bids ${c.gullBid} - outbid it or lose crate ${this.sel + 1}`);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.running) {
      this.left -= d;
      this.selCd -= d;
      this.stealCd -= d;
      this.gullT -= d;
      if (this.gullT <= 0) { this.gullT = 1; this.gullRaise(); }
      const axis = this.game.input.axis('KeyA', 'KeyD');
      if (axis !== 0 && this.selCd <= 0) {
        this.selCd = 0.25;
        const next = this.nextOpen(this.sel, axis > 0 ? 1 : -1);
        if (next !== this.sel) { this.sel = next; this.gullT = 1; this.refreshAll(); }
      }
      if (this.left <= 0) {
        this.game.hud.toast('TIME UP', `${this.wonCount()} of 4 crates banked`);
        this.finish();
      }
      const c = this.cs[this.sel];
      const secs = Math.max(0, Math.ceil(this.left));
      this.setHud(`GULL BID ${this.sel + 1}/4 - you ${c.playerBid} - gull ${c.gullBid} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left`);
    }
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function' && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      if (!this.running && this.openNow()) {
        interact.offer({ id: 'gull-bidding-war-start', x: CX, y: GY + 1, z: CZ, r: 5, priority: 3, label: `Start gull auction - ${PAY.petty} dollars entry`, act: () => this.start() });
      } else if (this.running && this.cs[this.sel].state === 'open') {
        const c = this.cs[this.sel];
        interact.offer({ id: 'gull-bidding-war-bid', x: CX, y: GY + 1, z: CZ, r: 5, priority: 5, hold: 0.5, label: `Hold to bid ${c.playerBid + 10} on crate ${this.sel + 1} - gull ${c.gullBid}`, act: () => this.bid() });
      }
    }
    if (!this.running) this.setHud('');
    if (dx * dx + dz * dz < 120 * 120) for (const m of this.peds) m.update(d);
    this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.running, visible: this.group.visible, sel: this.sel, won: this.wonCount(), lost: this.lostCount(), left: Math.max(0, Math.round(this.left)), open: this.openNow() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.crates?.dispose();
    this.paddles?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).gullBiddingWar;
  }
}
