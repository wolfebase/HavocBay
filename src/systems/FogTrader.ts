import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 369, CZ = 246; // east block: stalls clear of both the x=328 and z=246 roads
const NEAR = 300;
const RUN_S = 240;
const OPEN_H = 13, CLOSE_H = 20;
const STALL_Z = CZ + 11; // sidewalk south of the road centre
const GOODS = ['CRAB', 'SALT', 'COPPER', 'HEMP', 'PEARLS'] as const;

interface Stall {
  x: number;
  z: number;
  good: string;
  buy: number;
  done: boolean;
  won: boolean;
  ring: InstHandle;
  fogDisc: InstHandle;
}

export class FogTrader implements System {
  static anchor = { x: CX, z: STALL_Z, r: 140 };
  private group = new THREE.Group();
  private stalls: Stall[] = [];
  private startRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: STALL_Z, color: '#b9c6d3', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private next = 0; // index of the stall to trade next
  private dealt = 0;
  private wins = 0;
  private banked = 0;
  private fog = 0.25; // local fog: thickens with every deal, G3 push-your-luck
  private acc = 0;
  private lastFogShown = -1;

  constructor(private game: Game) {
    (game as any).fogTrader = this;
    this.group.name = 'fog-trader';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.registerPhone();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfe6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private build() {
    // five stall kits on the sidewalk, facing the road (-z), crates + lamps between them
    for (let i = 0; i < 5; i++) {
      const x = CX - 24 + i * 12;
      props.add(this.group, 'stall', { x, z: STALL_Z, rotY: Math.PI, text: GOODS[i], color: 0x8fb7c9 });
      if (i % 2 === 0) props.add(this.group, 'crates', { x: x + 4.2, z: STALL_Z + 1.2, rotY: 0.3 + i * 0.1 });
      else props.add(this.group, 'crates', { x: x - 4.2, z: STALL_Z - 1.2, rotY: -0.25 });
      if (i === 2) props.add(this.group, 'lamp', { x: x + 3.4, z: STALL_Z + 2.4 });
    }
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: STALL_Z - 1.4, rotY: Math.PI, text: 'FOG', color: 0xb9c6d3 });
    props.add(this.group, 'lamp', { x: CX - 27, z: STALL_Z + 2.2 });
    props.add(this.group, 'lamp', { x: CX + 27, z: STALL_Z + 2.2 });
    this.startRing = inst.add('ring', { x: CX, y: 0.05, z: STALL_Z, scale: 3, color: 0xb9c6d3, owner: this.group });
    for (let i = 0; i < 5; i++) {
      const x = CX - 24 + i * 12;
      const ring = inst.add('ring', { x, y: 0.06, z: STALL_Z, scale: 2.2, color: 0xffd23f, owner: this.group });
      const fogDisc = inst.add('disc', { x, y: 0.03, z: STALL_Z, scale: 1.4, color: 0xaebfc9, owner: this.group });
      this.stalls.push({ x, z: STALL_Z, good: GOODS[i], buy: 0, done: false, won: false, ring, fogDisc });
    }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'fogtrader', name: 'FOG MARKET', glyph: 'F', bg: '#5b6d7a',
        rows: () => [
          { t: this.running ? `Market open - ${this.dealt}/5 dealt, fog ${Math.round(this.fog * 100)}%` : (this.inHours() ? 'Open 13:00-20:00 - prices hidden in fog' : `Closed - open ${OPEN_H}:00-${CLOSE_H}:00`), s: this.running ? `${Math.ceil(this.timeLeft)}s left, ${this.wins} profitable` : `5 stalls, win ${PAY.job} dollars each`, c: '#cfe6ff' },
          { t: this.running ? 'Bank and close' : 'Start a market', s: this.running ? 'Keep profits, skip the gig' : `All 5 with 3+ wins pays ${PAY.gig} dollars`, act: () => { if (this.running) this.stop(false); else this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private start() {
    if (this.running || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!this.inHours()) { this.game.hud.toast('FOG MARKET CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const wx = (this.game as any).weather;
    if (wx && typeof wx.setWeather === 'function') { try { wx.setWeather('fog', false); } catch { /* local fog still thickens */ } }
    this.running = true;
    this.timeLeft = RUN_S;
    this.next = 0; this.dealt = 0; this.wins = 0; this.banked = 0;
    this.fog = 0.25;
    for (const s of this.stalls) {
      s.done = false; s.won = false;
      s.buy = 40 + Math.floor(Math.random() * 80); // 40..119, hidden until you step in
      s.ring.setColor(0xffd23f);
      s.fogDisc.set(s.x, 0.03, s.z, 1.4);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'fog-trader', text: 'Trade 5 fog stalls blind' });
    this.game.hud.toast('FOG MARKET', 'Prices hide until you step in. Fog thickens with every deal.');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'fog-trader' });
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private deal(i: number) {
    const s = this.stalls[i];
    if (!this.running || !s || s.done || i !== this.next) return;
    // sell price drifts down as fog thickens; early deals favour the trader, late deals bite
    const factor = 0.85 + Math.random() * 0.5 - this.fog * 0.28;
    const sell = Math.max(5, Math.round(s.buy * factor));
    s.done = true;
    this.dealt++;
    this.fog = Math.min(1, this.fog + 0.15); // every deal locks in and the fog bites
    if (sell > s.buy) {
      s.won = true;
      this.wins++;
      this.banked += PAY.job;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'fog trade profit' });
      this.game.hud.toast('PROFIT!', `${s.good}: bought ${s.buy}, sold ${sell} - +${PAY.job} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ }
      if (sell < s.buy) this.game.bus.emit('cash', { amount: -(s.buy - sell), reason: 'fog trade loss' });
      this.game.hud.toast('LOSS!', `${s.good}: bought ${s.buy}, sold ${sell} - 10 seconds gone, police heat up`);
      this.sound('/assets/audio/kenney-impact-sounds/impactMetal_001.ogg', 0.45);
    }
    s.ring.setColor(s.won ? 0x3cdc5a : 0xff5533);
    this.next = this.dealt;
    if (this.dealt >= this.stalls.length) {
      if (this.wins >= 3) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all five fog stalls' });
        this.game.hud.toast('FOG GIG!', `All 5 stalls, ${this.wins} profitable - +${PAY.gig} dollars`);
        this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
        this.stop(true);
      } else {
        this.game.hud.toast('FOG ATE THE PROFIT', `Only ${this.wins} of 5 profitable - no gig`);
        this.stop(false);
      }
      return;
    }
    // fog thickens hands-free: warn before the next stall
    this.game.hud.toast('FOG THICKENS', `Fog ${Math.round(this.fog * 100)}% - hurry to the next stall`);
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 2, STALL_Z) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    // 1 Hz fog check: real weather fog stacks on the local fog, discs grow
    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      let fog = this.fog;
      const wx = (this.game as any).weather;
      if (wx && typeof wx.cur?.fog === 'number' && wx.cur.fog > fog) fog = wx.cur.fog;
      const shown = Math.round(fog * 100);
      if (shown !== this.lastFogShown) {
        this.lastFogShown = shown;
        for (const s of this.stalls) s.fogDisc.set(s.x, 0.03, s.z, 1.4 + fog * 1.6);
      }
      if (this.startRing) this.startRing.setColor(this.running ? 0xffd23f : 0xb9c6d3);
    }

    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.game.hud.toast('TIME UP', `You dealt ${this.dealt} of 5 stalls, ${this.wins} profitable`);
        this.stop(false);
        return;
      }
      const cur = this.stalls[this.next];
      if (cur) {
        this.blip.x = cur.x; this.blip.z = cur.z;
        this.game.frameBlips.push(this.blip);
        if (onFoot && near(cur.x, cur.z, 5)) {
          // stepping into the stall reveals the buy price; the trade still locks blind on the sell side
          (this.game as any).interact?.offer({
            id: 'fog-trader-deal', x: cur.x, y: 1, z: cur.z, r: 5, priority: 4,
            label: `Trade ${cur.good} - buy ${cur.buy} dollars, sell blind (fog ${Math.round(this.fog * 100)}%)`,
            act: () => this.deal(this.next),
          });
        }
      }
      if (onFoot && near(CX, STALL_Z, 6)) {
        (this.game as any).interact?.offer({
          id: 'fog-trader-bank', x: CX, y: 1, z: STALL_Z, r: 6, priority: 3,
          label: `Bank early - keep ${this.banked} dollars, skip the gig`,
          act: () => this.stop(false),
        });
      }
      this.setHud(`FOG MARKET ${this.dealt}/5 - ${Math.ceil(this.timeLeft)}s - fog ${Math.round(this.fog * 100)}% - ${this.wins} profitable - banked ${this.banked}`);
      return;
    }

    this.setHud('');
    if (onFoot && this.inHours() && near(CX, STALL_Z, 6)) {
      (this.game as any).interact?.offer({
        id: 'fog-trader-start', x: CX, y: 1, z: STALL_Z, r: 6, priority: 3,
        label: `Open the Fog Market - 5 blind trades, ${Math.round(RUN_S / 60)} minutes`,
        act: () => this.start(),
      });
    }
    if (this.inHours()) {
      this.blip.x = CX; this.blip.z = STALL_Z;
      this.game.frameBlips.push(this.blip);
    }
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      dealt: this.dealt,
      wins: this.wins,
      banked: this.banked,
      fog: Math.round(this.fog * 100),
      stalls: this.stalls.length,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      hours: this.inHours(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group); // prop geometries are cached/shared: remove only, never dispose
    for (const s of this.stalls) { s.ring.remove(); s.fogDisc.remove(); }
    this.startRing?.remove();
    this.stalls.length = 0;
    this.hud?.remove();
    delete (this.game as any).fogTrader;
  }
}
