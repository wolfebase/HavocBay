import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -52, CZ = -64;
const NEAR = 300;
const OPEN = 18, CLOSE = 23;
const LEG_S = 30;
const LEGS_FOR_RUN = 4;

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

/** S2052 Pulse Bank Run App - the whole bank run in your pocket.
 *  Phone-only, thumb-only: tap a leg in the app (or the van prompt), the cash
 *  in the van grows every second for 30 s, but every second also adds heat.
 *  Bank early for a sure PAY.job leg, ride longer for a fatter pocket and
 *  more stars; chain 4 banked legs for the PAY.big full-run bonus. A leg
 *  that runs out the clock loses half its pocket and breaks the chain; 5
 *  stars busts the run outright. Hours 18:00-23:00; a muted stall at (-52,-64) in the plaza. */
export class PulseBankRunApp implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private van: Vehicle | null = null;
  private fallbackVan: THREE.Group | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3c', size: 9 };
  private openNow = false;
  private legging = false;
  private legT = 0; // seconds into the current leg
  private pocket = 0; // cash loaded in the van this leg
  private chain = 0; // legs banked in the current run
  private acc = 0;
  private runs = 0;
  private banked = 0;
  private earned = 0;
  private bestChain = 0;
  private lastPayout = 0;
  private lastAction = '';
  private wasOpen = false;
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).pulseBankRunApp = this;
    this.group.name = 'pulse-bank-run';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4.5, color: 0xff5a3c, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.8, sy: 18, sz: 1.8, color: 0xff5a3c, owner: this.group });
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffb09a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.load();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try { phone.registerApp({ key: 'pulsebank', name: 'PULSE BANK', glyph: 'P', bg: '#b3391f', rows: () => this.rows() }); } catch { /* phone optional */ }
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.legging) this.bust('WIPED OUT', 'The van and the pocket went with you'); });
    this.spawnVan();
  }

  busy(): boolean { return this.legging; }

  private build() {
    // Only the muted stall stays; the neon, cones, barrels and crates are deleted.
    props.add(this.group, 'stall', { x: CX, z: CZ, rotY: -Math.PI / 2 + 0.2, text: 'PULSE BANK', color: 0x33424e });
  }

  private spawnVan() {
    const kind = 'van';
    try {
      const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c?: number) => Vehicle) | undefined;
      if (typeof spawn === 'function') {
        this.van = spawn.call(this.game, kind, new THREE.Vector3(CX + 5, 0.9, CZ + 2), Math.PI / 2, 0xff5a3c);
        if (this.van?.input) this.van.input.handbrake = true;
        return;
      }
    } catch { this.van = null; }
    // Procedural fallback: cab + cargo box + stripe, shared materials only.
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(2, 1.1, 3.4), mats.std({ color: 0xff5a3c, roughness: 0.5, metalness: 0.3 }));
    body.position.y = 0.85; g.add(body);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.9, 1.1), mats.std({ color: 0x222830, roughness: 0.3, metalness: 0.5 }));
    cab.position.set(0, 1.45, 2.1); g.add(cab);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.02, 0.18, 3.42), mats.basic({ color: 0xffd98a }));
    stripe.position.y = 1.2; g.add(stripe);
    for (const sx of [-0.95, 0.95]) for (const sz of [-1.3, 1.4]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 12), mats.std({ color: 0x141414, roughness: 0.9 }));
      wheel.rotation.z = Math.PI / 2; wheel.position.set(sx, 0.42, sz); wheel.castShadow = false; g.add(wheel);
    }
    g.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) this.geos.push(m.geometry); });
    g.position.set(CX + 5, 0, CZ + 2); g.rotation.y = Math.PI / 2;
    g.name = 'pulse-bank-fallback-van';
    this.group.add(g);
    this.fallbackVan = g;
  }

  private despawnVan() {
    if (this.van && !this.van.destroyed && this.game.player?.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
  }

  private isOpen(): boolean {
    const h = this.game.gfx?.timeOfDay ?? 19;
    return h >= OPEN && h < CLOSE;
  }

  private wantedLevel(): number {
    try { return (this.game as any).wanted?.level ?? this.game.wanted?.level ?? 0; } catch { return 0; }
  }

  private addHeat(n: number) {
    try { (this.game as any).wanted?.addHeat?.(n); } catch { /* wanted optional */ }
  }

  private sound(file: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.45, position: new THREE.Vector3(CX, 1.5, CZ) }); } catch { /* audio optional */ }
  }

  private toast(big: string, small: string) {
    try { this.game.hud.toast(big, small); } catch { /* hud optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-pulse-bank') ?? '{}');
      this.runs = Number(s.runs) || 0; this.banked = Number(s.banked) || 0;
      this.earned = Number(s.earned) || 0; this.bestChain = Number(s.best) || 0;
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-pulse-bank', JSON.stringify({ runs: this.runs, banked: this.banked, earned: this.earned, best: this.bestChain })); } catch { /* private mode */ }
  }

  // ------------------------------------------------------------ actions

  startLeg() {
    if (this.disposed || this.legging) return;
    if (!this.isOpen()) { this.toast('BANK CLOSED', `Open ${OPEN}:00-${CLOSE}:00`); return; }
    this.legging = true; this.legT = 0; this.pocket = 0;
    this.lastAction = 'leg started';
    this.sound('click_001.ogg');
    this.toast('LEG STARTED', `30 s - cash grows, heat climbs. Bank before ${CLOSE}:00 closes`);
    try { this.game.bus.emit('mission', { kind: 'start', id: 'pulse-bank-run', text: 'Pocket leg running - bank before the heat climbs' }); } catch { /* bus optional */ }
  }

  /** Tap (or van prompt) to bank the pocket: pays PAY.job scaled by stay,
   *  plus PAY.big once the chain reaches a full run. */
  bankLeg() {
    if (this.disposed || !this.legging) return;
    const stay = Math.floor(this.legT);
    const pay = Math.max(PAY.job, Math.round(PAY.job * (0.7 + stay * 0.05)));
    this.legging = false; this.banked++; this.earned += pay; this.lastPayout = pay;
    this.chain++; this.bestChain = Math.max(this.bestChain, this.chain);
    this.pocket = 0;
    this.lastAction = `banked ${pay} dollars`;
    this.sound('bong_001.ogg');
    try { this.game.bus.emit('cash', { amount: pay, reason: 'pulse bank leg' }); } catch { /* bus optional */ }
    if (this.chain >= LEGS_FOR_RUN) {
      this.runs++; this.earned += PAY.big; this.lastPayout = PAY.big;
      this.chain = 0;
      this.toast('FULL RUN BANKED', `+${PAY.big} dollars bonus - four legs, clean pocket`);
      try {
        this.game.bus.emit('cash', { amount: PAY.big, reason: 'pulse bank full run' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'pulse-bank-run' });
      } catch { /* bus optional */ }
      this.sound('bong_001.ogg');
    } else {
      this.toast('LEG BANKED', `+${pay} dollars - chain ${this.chain}/${LEGS_FOR_RUN} for the big`);
    }
    this.save();
  }

  stop() {
    if (!this.legging) { this.setHud(''); return; }
    this.bust('STOPPED', 'Pocket forfeit - nothing banked');
    this.acc = 0; this.legT = 0;
    this.setHud('');
  }

  private bust(big: string, small: string) {
    if (!this.legging) return;
    this.legging = false; this.pocket = 0; this.chain = 0;
    this.lastAction = 'busted';
    this.toast(big, small);
    this.sound('back_001.ogg');
    try { this.game.bus.emit('mission', { kind: 'fail', id: 'pulse-bank-run' }); } catch { /* bus optional */ }
  }

  private expireLeg() {
    // Clock ran out: half the pocket is recovered, the chain breaks.
    const recovered = Math.floor(this.pocket / 2);
    this.legging = false; this.pocket = 0; this.chain = 0;
    if (recovered > 0) {
      this.earned += recovered; this.banked++; this.lastPayout = recovered; this.lastAction = `leg timed out - recovered ${recovered} dollars`;
      try { this.game.bus.emit('cash', { amount: recovered, reason: 'pulse bank late leg' }); } catch { /* bus optional */ }
    }
    this.toast('LEG EXPIRED', recovered ? `Only ${recovered} dollars recovered - chain broken` : 'Pocket lost - bank before the clock runs out');
    this.save();
  }

  private nextLeg() { this.startLeg(); }

  // ------------------------------------------------------------ phone rows

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Pulse Bank closed', dim: true }];
    const lvl = this.wantedLevel();
    const head: PhoneRow = this.isOpen()
      ? { t: `PULSE BANK - open till ${CLOSE}:00`, s: `heat ${'★'.repeat(Math.max(0, lvl)) || 'none'} · chain ${this.chain}/${LEGS_FOR_RUN} · banked ${this.banked} legs · ${this.earned} dollars earned`, c: '#ff8a5a' }
      : { t: 'PULSE BANK - closed', s: `Open ${OPEN}:00-${CLOSE}:00 · van waits at the plaza`, c: '#888888', dim: true };
    if (this.legging) {
      const left = Math.max(0, LEG_S - Math.floor(this.legT));
      return [
        head,
        { t: `LEG RUNNING - ${left} s left`, s: `pocket ${this.pocket} dollars · heat climbs every second`, c: '#ff5a3c' },
        { t: `BANK NOW - ${Math.max(PAY.job, Math.round(PAY.job * (0.7 + this.legT * 0.05)))} dollars`, s: 'Tap to bank early and keep the heat down', c: '#7dff8a', act: () => this.bankLeg() },
        { t: 'HOLD OUT', s: 'Stay for a fatter pocket - 5 stars busts the run', dim: true, act: () => this.sound('click_002.ogg') },
        { t: `Next leg after banking: ${this.chain + 1}/${LEGS_FOR_RUN} of a full run`, dim: true },
      ];
    }
    return [
      head,
      { t: `START A LEG - 30 s`, s: `Pays at least ${PAY.job} dollars banked · up to ${Math.round(PAY.job * 2.2)} if you ride it out`, c: '#ff8a5a', dim: !this.isOpen(), act: () => this.startLeg() },
      { t: `CHAIN ${this.chain}/${LEGS_FOR_RUN} LEGS`, s: `Complete ${LEGS_FOR_RUN} banked legs for the +${PAY.big} dollars full run`, dim: true },
      { t: 'BANK EARLY, OFTEN', s: 'Every second adds cash and heat. Greed pays, then the stars do', dim: true },
      { t: `Career: ${this.runs} full runs · best chain ${this.bestChain}`, dim: true },
      { t: 'NEXT LEG', s: 'Same as start - the van keeps the pocket', dim: !this.isOpen(), act: () => this.nextLeg() },
    ];
  }

  // ------------------------------------------------------------ per-frame

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    this.openNow = this.isOpen();
    if (this.openNow !== this.wasOpen) {
      this.wasOpen = this.openNow;
      if (!this.openNow && this.legging) this.bust('BANK CLOSED', 'Closing time - the pocket is forfeit');
    }
    // 1 Hz leg check runs even from afar: it is the pocket, not the scenery.
    if (this.legging) {
      this.acc += d;
      if (this.acc >= 1) {
        this.acc = 0; this.legT++;
        const stay = this.legT;
        this.pocket += 8 + stay * 3; // grows faster the longer you stay
        this.addHeat(3 + stay * 0.45);
        if (this.wantedLevel() >= 5) { this.bust('BUSTED', 'Five stars - the van is impounded'); return; }
        if (stay >= LEG_S) { this.expireLeg(); }
      }
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const active = this.legging || this.openNow;
    this.ring.setVisible(active);
    this.beam.setVisible(this.legging);
    if (this.legging) this.ring.set(CX, 0.06, CZ, 4.5 + Math.sin(this.game.time * 5) * 0.5);
    if (this.legging) {
      this.game.frameBlips.push(this.blip);
      this.setHud(`PULSE LEG ${Math.max(0, LEG_S - Math.floor(this.legT))}s - pocket ${this.pocket} dollars, bank now?`);
    } else {
      this.setHud(this.openNow ? `PULSE BANK open - tap a leg, bank before the heat` : '');
    }
    // Van prompt: every action is a tap offer on phones, E on desktop.
    const p = this.game.player?.position;
    if (p && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
      (this.game as any).interact?.offer({
        id: 'pulse-bank', x: CX, y: 1, z: CZ, r: 8, priority: 3,
        label: this.legging ? `Bank the van - pocket ${this.pocket} dollars` : this.openNow ? `Start a pocket leg - ${PAY.job} dollars banked` : 'Pulse Bank (closed)',
        act: () => { if (this.legging) this.bankLeg(); else this.startLeg(); },
      });
    }
  }

  debug() {
    return {
      active: this.legging,
      visible: this.group.visible,
      open: this.openNow,
      legging: this.legging,
      legT: this.legT,
      pocket: this.pocket,
      chain: this.chain,
      runs: this.runs,
      banked: this.banked,
      earned: this.earned,
      lastPayout: this.lastPayout,
      lastAction: this.lastAction,
      wanted: this.wantedLevel(),
      hasVan: !!this.van || !!this.fallbackVan,
    };
  }

  dispose() {
    this.disposed = true;
    this.legging = false;
    this.despawnVan();
    this.ring.remove();
    this.beam.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).pulseBankRunApp;
  }
}
