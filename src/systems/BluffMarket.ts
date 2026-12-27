import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo, pay } from '../core/Wallet';

// clearing: 60
const CX = 733, CZ = -830;
const GROUND = 9.5;
const NEAR = 300;
const SESSION = 240; // 4 minutes
const GOODS = ['Sea Watch', 'Lucky Dice', 'Salt Pearl', 'Brass Compass', 'Coral Charm', 'Rope Idol', 'Tide Locket', 'Glass Octopus'] as const;
const NAMES = ['Mara', 'Dax', 'Ivy', 'Rook'] as const;
const ACCENTS = [0xffd23f, 0x35e0ff, 0xff5a8a, 0x3fae5a] as const;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _dummy = new THREE.Object3D();

interface Trader {
  name: string;
  good: string;
  bid: number;
  value: number;
  bluff: boolean;
  age: number;
  phase: number;
  x: number;
  z: number;
  gy: number;
  model: CharacterModel;
  anim: number; // 0 idle, 1 fidgeting
}

export class BluffMarket implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private stalls: InstBatch | null = null;
  private selRing: InstHandle | null = null;
  private orbs: InstHandle[] = [];
  private traders: Trader[] = [];
  private running = false;
  private left = 0;
  private sel = 0;
  private selCd = 0;
  private callCd = 0;
  private calls = 0;
  private losses = 0;
  private banked = 0;

  constructor(private game: Game) {
    (game as any).bluffMarket = this;
    this.group.name = 'bluff-market';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bluff-market', name: 'BLUFF MARKET', glyph: 'B', bg: '#8a4a1c',
        rows: () => this.phoneRows(),
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return GROUND;
  }

  private build() {
    props.add(this.group, 'neon', { x: CX - 4, y: this.ground(CX - 4, CZ - 18) + 3.6, z: CZ - 18, rotY: Math.PI / 2, text: 'BLUFF MARKET', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 4, y: this.ground(CX - 4, CZ + 14), z: CZ + 14, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: CX - 16, y: this.ground(CX - 16, CZ - 10), z: CZ - 10, rotY: 0.7, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX - 16, y: this.ground(CX - 16, CZ + 10), z: CZ + 10, rotY: -0.7, color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 2, y: this.ground(CX - 2, CZ + 16), z: CZ + 16, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 6, y: this.ground(CX + 6, CZ - 16), z: CZ - 16, rotY: -0.3, color: 0x2f8f5b });
    props.add(this.group, 'bench', { x: CX + 2, y: this.ground(CX + 2, CZ + 6), z: CZ + 6, rotY: Math.PI / 2, color: 0x8a6a40 });

    if (!inst.hasKind('bluff-stall')) {
      inst.defineKind('bluff-stall', props.geometry('stall').lit!, props.material);
    }
    this.stalls = inst.batch('bluff-stall', 4, { owner: this.group, color: 0xffffff });
    for (let i = 0; i < 4; i++) {
      const x = CX - 14, z = CZ - 12 + i * 8;
      _dummy.position.set(x, this.ground(x, z), z);
      _dummy.rotation.set(0, Math.PI / 2, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      this.stalls.setMatrixAt(i, _dummy.matrix);
      this.stalls.setColorAt(i, _c.setHex(ACCENTS[i]));
    }

    this.selRing = inst.add('ringThin', { x: CX - 14, y: this.ground(CX - 14, CZ - 12) + 0.08, z: CZ - 12, scale: 2.2, color: 0xffd23f, owner: this.group });

    for (let i = 0; i < 4; i++) {
      const x = CX - 15.6, z = CZ - 12 + i * 8;
      const gy = this.ground(x, z);
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'beach' : 'worker', i % 2 === 1, () => 0.3 + i * 0.17));
      m.object.position.set(x, gy, z);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      const orb = inst.add('orb', { x, y: gy + 2.5, z, scale: 0.22, color: 0xffd23f, owner: this.group });
      this.orbs.push(orb);
      const t: Trader = { name: NAMES[i], good: GOODS[i], bid: 0, value: 0, bluff: false, age: 0, phase: i * 1.7, x, z, gy, model: m, anim: 0 };
      this.reshuffle(t, i % 2 === 0);
      this.traders.push(t);
    }
  }

  private reshuffle(t: Trader, forceBluff?: boolean) {
    const value = 20 + Math.floor(Math.random() * 51);
    const bluff = forceBluff ?? Math.random() < 0.45;
    t.value = value;
    t.bluff = bluff;
    if (bluff) {
      t.bid = Math.random() < 0.5 ? Math.round(value * (1.8 + Math.random() * 0.8)) : Math.round(value * (0.35 + Math.random() * 0.2));
      t.good = GOODS[Math.floor(Math.random() * GOODS.length)];
    } else {
      t.bid = Math.max(10, Math.round(value * (0.9 + Math.random() * 0.25)));
      t.good = GOODS[Math.floor(Math.random() * GOODS.length)];
    }
    t.age = 0;
  }

  open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }
  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, GROUND + 1, CZ) });
  }

  start() {
    if (this.running || !this.open()) { if (!this.open()) this.game.hud.toast('BLUFF MARKET CLOSED', 'Open 10:00-18:00'); return; }
    if (!charge(this.game, PAY.petty, 'bluff market entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry fee`); return; }
    this.running = true; this.left = SESSION; this.sel = 0; this.selCd = 0; this.callCd = 0;
    this.calls = 0; this.losses = 0; this.banked = 0;
    for (const t of this.traders) this.reshuffle(t);
    this.game.bus.emit('mission', { kind: 'start', id: 'bluff-market', text: 'Call the bluff, not the price' });
    this.game.hud.toast('BLUFF MARKET', `Read the trader, call bluffs - ${SESSION / 60} minutes`);
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: 'abandon', id: 'bluff-market' });
    for (const t of this.traders) if (t.anim !== 0) { t.anim = 0; t.model.play('idle', 0.2); }
    this.setHud('');
  }

  private finish(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'bluff-market' });
    for (const t of this.traders) if (t.anim !== 0) { t.anim = 0; t.model.play('idle', 0.2); }
    this.setHud('');
  }

  private call(i: number) {
    if (!this.running || this.callCd > 0 || !this.traders[i]) return;
    this.callCd = 0.8;
    const t = this.traders[i];
    if (t.bluff) {
      this.calls++; this.banked += PAY.petty;
      pay(this.game, PAY.petty, `bluff called: ${t.name}`);
      this.game.hud.toast('BLUFF CALLED!', `${t.name} was lying about ${t.good} (${t.bid} dollars) - +${PAY.petty} dollars`);
      this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg');
      this.reshuffle(t);
      if (this.calls >= 4) {
        pay(this.game, PAY.job, 'bluff market: 4 calls');
        if (this.losses === 0) {
          pay(this.game, PAY.score, 'bluff market: 4 calls, no lost bids');
          this.game.hud.toast('FLAWLESS READING', `+${PAY.job + PAY.score} dollars bonus`);
        } else {
          this.game.hud.toast('FOUR BLUFFS BANKED', `+${PAY.job} dollars bonus`);
        }
        this.finish(true);
      }
    } else {
      this.losses++;
      const lost = takeUpTo(this.game, PAY.petty, 'bluff market: honest bid lost');
      this.game.hud.toast('HONEST DEAL', `${t.name} was straight - you lost ${lost} dollars`);
      this.snd('/assets/audio/kenney-interface-sounds/back_001.ogg');
      this.reshuffle(t);
    }
  }

  private phoneRows(): { t: string; s: string; c?: string; act?: () => void }[] {
    const rows: { t: string; s: string; c?: string; act?: () => void }[] = [
      { t: 'Bluff Market', s: this.running ? `${this.calls}/4 calls - ${Math.ceil(this.left)}s left` : this.open() ? `Open 10:00-18:00 - entry ${PAY.petty} dollars` : 'Closed - open 10:00-18:00', c: '#ffd23f' },
    ];
    if (!this.running) {
      rows.push({ t: 'Start a market shift', s: this.open() ? `Entry ${PAY.petty} dollars, 4 minutes` : 'Closed now', act: () => this.start() });
    } else {
      for (let i = 0; i < this.traders.length; i++) {
        const t = this.traders[i];
        rows.push({ t: `${t.name} - ${t.good}`, s: `Bid ${t.bid} dollars - tap to call the bluff`, c: '#ffd23f', act: () => { this.sel = i; this.call(i); } });
      }
      rows.push({ t: 'Stop shift', s: `${this.calls} calls, ${this.losses} lost bids`, act: () => this.stop() });
    }
    return rows;
  }

  private tell(t: Trader): string {
    return t.bluff ? 'shuffling, sweating, rushing you' : 'calm, hands still, eyes steady';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120;
    if (camNear) {
      for (let i = 0; i < this.traders.length; i++) {
        const t = this.traders[i];
        t.model.update(d);
        const wantAnim = t.bluff && this.running ? 1 : 0;
        if (wantAnim !== t.anim) {
          t.anim = wantAnim;
          t.model.play(wantAnim ? 'dance' : 'idle', 0.2);
        }
        if (t.bluff && this.running) {
          const wob = Math.sin(this.game.time * 7 + t.phase) * 0.16;
          t.model.object.position.set(t.x + wob * 0.3, t.gy + Math.abs(Math.sin(this.game.time * 7 + t.phase)) * 0.07, t.z);
          t.model.object.rotation.y = Math.PI / 2 + wob;
        } else {
          t.model.object.position.set(t.x, t.gy, t.z);
          t.model.object.rotation.y = Math.PI / 2;
        }
        if (this.orbs[i]) this.orbs[i].setVisible(i === this.sel || !this.running);
      }
    }

    if (this.open() && !this.game.dead) this.game.frameBlips.push(this.blip);

    if (!this.running) {
      const p = this.game.player.position;
      if (this.open() && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'bluff-market-start', x: CX, y: 1, z: CZ, r: 9, priority: 3,
          label: `Bluff Market - read the trader, not the tag - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
        this.setHud('BLUFF MARKET 10:00-18:00 - call a bluff, bank it');
      } else this.setHud('');
      return;
    }

    this.left -= d;
    this.callCd -= d;
    if (this.left <= 0) {
      this.game.hud.toast('MARKET CLOSED', `${this.calls} bluffs called, ${this.losses} lost bids`);
      this.finish(this.calls >= 4);
      return;
    }

    // Offers age out: a fresh face after a while so the floor keeps moving.
    for (const t of this.traders) {
      t.age += d;
      if (t.age > 16) this.reshuffle(t);
    }

    // A/D picks a trader (axis also carries the phone stick).
    this.selCd -= d;
    const ax = this.game.player.vehicle ? 0 : this.game.input.axis('KeyA', 'KeyD');
    if (this.selCd <= 0 && ax !== 0) {
      this.selCd = 0.18;
      this.sel = ax > 0 ? (this.sel + 1) % 4 : (this.sel + 3) % 4;
    }
    const t = this.traders[this.sel];
    if (this.selRing) this.selRing.set(t.x, t.gy + 0.08, t.z, 2.2);

    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 256) {
      (this.game as any).interact?.offer({
        id: 'bluff-market-call', x: t.x, y: 1, z: t.z, r: 8, priority: 4, hold: 0.7,
        label: `Hold to call ${t.name}'s bluff - ${t.good} at ${t.bid} dollars`,
        act: () => this.call(this.sel),
      });
      for (let j = 0; j < 4; j++) {
        if (j === this.sel) continue;
        const o = this.traders[j];
        (this.game as any).interact?.offer({
          id: `bluff-market-call-${j}`, x: o.x, y: 1, z: o.z, r: 3.5, priority: 3, hold: 0.7,
          label: `Hold to call ${o.name}'s bluff - ${o.bid} dollars`,
          act: () => this.call(j),
        });
      }
    }
    this.setHud(`${this.calls}/4 calls - ${t.name}: ${t.good} ${t.bid} dollars - ${this.tell(t)} - ${Math.ceil(this.left)}s`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, open: this.open(),
      calls: this.calls, losses: this.losses, banked: this.banked, sel: this.sel,
      timeLeft: Math.max(0, Math.ceil(this.left)),
      traders: this.traders.map((t) => ({ name: t.name, good: t.good, bid: t.bid, bluff: t.bluff })),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.stalls?.dispose(); this.stalls = null;
    this.selRing?.remove(); this.selRing = null;
    for (const o of this.orbs) o.remove();
    this.orbs.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).bluffMarket;
  }
}
