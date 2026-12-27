import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// S846 - Wren Ledger Act 2 Pro: read Wren, play both sides.
// Waterfront office in the downtown plaza at, 12 m off street x=82.
// Extends WrenLedgerAct2 (ledger runs / leverageFront via game.feature, ?.)
// and Act2Leverage (contact / vars.side via game.feature, ?.) plus
// game.dialogue (contact wren). Five blipped leverage stops in order -
// buyer, money, proof, bluff, split - in 300 s: hold 2 s to settle each
// for PAY.petty. A double-agent (35% per stop) tests loyalty: hold 1 s to
// play both sides or lose 10 s. A clean stop (20%) pays double. Finishing
// pays PAY.gig and records the leverage in Profile as player.wren.
const HOME = { x: 68, z: -100 };
const NEAR = 320;
const TIME_S = 300;
const WORK_S = 2;
const BOTH_SIDES_S = 1;
const BOTH_SIDES_WINDOW = 10;
const OFFER_R = 5;
const SAVE_KEY = 'havocbay-wren-ledger-act2-pro';

interface Stop { key: string; label: string; x: number; z: number; line: string }
const STOPS: Stop[] = [
  { key: 'buyer', label: 'Buyer', x: 141, z: 70.5, line: 'The buyer signs for the front - name, cut, and a signature that is not theirs.' },
  { key: 'money', label: 'Money', x: 45, z: 152.5, line: 'The money moves before the paperwork does. Count it twice, spend it once.' },
  { key: 'proof', label: 'Proof', x: 152.5, z: 142, line: 'Proof is a photograph nobody took. Keep it, frame it, do not look at it.' },
  { key: 'bluff', label: 'Bluff', x: -8, z: 108, line: 'The bluff is called by someone who was never bluffing. Read Wren, not the room.' },
  { key: 'split', label: 'Split', x: 12, z: 46, line: 'Last stop: the split. Two doors, one ledger, and you walk out owning both.' },
];

interface Ped { model: CharacterModel; active: boolean }

export class WrenLedgerAct2Pro implements System {
  static anchor = { x: HOME.x, z: HOME.z, r: 150 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HOME.x, z: HOME.z, color: '#c86bff', size: 10 };
  private disposed = false;
  private talking = false;
  private active = false;
  private stopIdx = 0;
  private timeLeft = TIME_S;
  private settled = 0;
  private bothSidesPlayed = 0;
  private doubleAgent = false;
  private bothSidesLeft = 0;
  private clean = false;
  private runs = 0;
  private leverage: string | null = null;
  private peds: Ped[] = [];

  constructor(private game: Game) {
    (game as any).wrenLedgerAct2Pro = this;
    this.group.name = 'wren-ledger-act2-pro';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.load();
    this.buildOffice();
    this.ring = inst.add('ring', { x: HOME.x, y: 0.05, z: HOME.z, scale: 3, color: 0xc86bff, owner: this.group });
    this.beam = inst.add('beam', { x: HOME.x, y: 0, z: HOME.z, sx: 1.2, sy: 14, sz: 1.2, color: 0xc86bff, owner: this.group });
    this.buildPool();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#e3b8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.abort('You went down.'); });
    this.registerPhone();
  }

  busy() { return this.active || this.talking; }

  debug() {
    return {
      active: this.busy() || this.runs > 0, visible: this.group.visible, running: this.active,
      stop: this.active ? this.stopIdx + 1 : 0, stops: STOPS.length, settled: this.settled,
      timeLeft: Math.ceil(this.timeLeft), doubleAgent: this.doubleAgent, clean: this.clean,
      bothSidesPlayed: this.bothSidesPlayed, runs: this.runs, leverage: this.leverage,
      peds: this.peds.filter((p) => p.active).length,
      wrenLedger: this.ledgerSummary(), act2Leverage: this.leverageSummary(),
    };
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.runs = Math.max(0, Number(s.runs) || 0);
      if (typeof s.leverage === 'string') this.leverage = s.leverage;
      const saved = (this.game as any).profile?.get?.('player', 'wren', null) as { leverage?: string; runs?: number } | null;
      if (saved && typeof saved.leverage === 'string') this.leverage = saved.leverage;
      if (saved && Number(saved.runs) > this.runs) this.runs = Number(saved.runs);
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ runs: this.runs, leverage: this.leverage })); } catch { /* private mode */ }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'wren-pro', name: 'WREN PRO', glyph: 'W', bg: '#5a2a8a',
      rows: () => [
        { t: 'Wren Ledger Pro', s: this.active ? `Stop ${this.stopIdx + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : this.leverage ? `Leverage held: ${this.leverage} - ${this.runs} run(s)` : 'Waterfront office', c: '#c86bff' },
        { t: 'Waterfront office', s: '68, -100 - follow the purple ring', act: () => { (this.game as any).waypoint = { x: HOME.x, z: HOME.z }; } },
      ],
    });
  }

  private ledgerSummary() {
    const f = this.game.feature<{ debug?: () => { runs?: number; leverageFront?: string | null } }>('WrenLedgerAct2');
    const d = typeof f?.debug === 'function' ? f.debug() : undefined;
    return d ? { runs: d.runs ?? 0, leverageFront: d.leverageFront ?? null } : null;
  }

  private leverageSummary() {
    const f = this.game.feature<{ vars?: Record<string, unknown>; debug?: () => { step?: number; side?: string | null; contact?: string } }>('Act2Leverage');
    const d = typeof f?.debug === 'function' ? f.debug() : undefined;
    return d ? { step: d.step ?? 0, side: d.side ?? f?.vars?.side ?? null, contact: d.contact ?? 'wren' } : null;
  }

  private paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  }

  private buildOffice() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) =>
      parts.push(this.paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    box(HOME.x, 0.55, HOME.z, 6, 1.1, 2.2, 0x5a2a8a); // counter
    box(HOME.x, 1.45, HOME.z, 7, 0.25, 3, 0x7a4a2a); // canopy
    box(HOME.x - 3.4, 1.6, HOME.z, 0.2, 3.2, 0.2, 0x6a4a2a);
    box(HOME.x + 3.4, 1.6, HOME.z, 0.2, 3.2, 0.2, 0x6a4a2a);
    box(HOME.x, 3.3, HOME.z, 7.4, 0.3, 3.4, 0xc86bff); // purple roof sign
    box(HOME.x, 2.55, HOME.z + 1.6, 5.6, 0.6, 0.15, 0x1a1424);
    box(HOME.x - 1.6, 2.55, HOME.z + 1.6, 1.4, 0.35, 0.2, 0xffd23f);
    box(HOME.x + 1.6, 2.55, HOME.z + 1.6, 1.4, 0.35, 0.2, 0xc86bff);
    box(HOME.x, 0.35, HOME.z - 2.4, 5, 0.7, 1, 0x9a8a72);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'wren-ledger-pro-office';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPool() {
    // At most 2 peds: Wren's runner and the double-agent.
    const defs: { female: boolean; kind: 'worker' | 'gang' }[] = [
      { female: true, kind: 'worker' }, { female: false, kind: 'gang' },
    ];
    defs.forEach((d, i) => {
      const model = new CharacterModel(MODELS[d.female ? 'woman' : 'man']);
      model.applyLook(randomLook(d.kind, d.female, () => 0.41 + i * 0.19));
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      model.object.visible = false;
      this.group.add(model.object);
      this.peds.push({ model, active: false });
    });
  }

  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private offer(id: string, x: number, z: number, label: string, act: () => void, hold?: number) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r: OFFER_R, priority: 5, label, act, ...(hold ? { hold } : {}) });
  }
  private profileSet(ns: string, key: string, value: unknown) {
    try { (this.game as any).profile?.set?.(ns, key, value); } catch { /* profile optional */ }
  }

  private showPedsAt(s: Stop) {
    this.peds.forEach((p, i) => {
      p.active = true; p.model.object.visible = true;
      p.model.object.position.set(s.x + (i ? 2.2 : -2.2), 0, s.z + 2);
      p.model.object.rotation.y = Math.atan2(-(i ? 2.2 : -2.2), -2);
    });
  }
  private hidePeds() { for (const p of this.peds) { p.active = false; p.model.object.visible = false; } }

  private async intro() {
    if (this.talking || this.active) return;
    this.talking = true;
    const led = this.ledgerSummary();
    const lev = this.leverageSummary();
    const pick = await (this.game as any).dialogue?.play([
      { who: 'wren', text: `Five leverage stops, ${TIME_S / 60} minutes. Buyer, money, proof, bluff, split - in that order. Hold ${WORK_S} seconds to settle each for ${PAY.petty} dollars, and read me before you trust the room.` },
      { who: 'player', text: 'And when somebody works for both sides?', choice: [{ label: `Run all 5 - ${PAY.gig} dollars on completion`, value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      { who: 'wren', text: lev?.side ? `You picked ${lev.side} last time. This chain, nobody picks a side - you play both. Hold ${BOTH_SIDES_S} second to stay useful to everyone.` : led?.leverageFront ? `You already hold ${led.leverageFront} leverage. This chain sharpens it: hold ${BOTH_SIDES_S} second when a double-agent shows.` : 'A double-agent pays in trouble unless you play both sides. Falter and you lose ten seconds.' },
    ], { at: { x: HOME.x, y: 0, z: HOME.z }, lookAt: { x: HOME.x, y: 1, z: HOME.z + 4 } });
    this.talking = false;
    if (this.disposed) return;
    if (pick === 'no') { this.game.hud.toast('NO LEVERAGE TONIGHT', 'Wren keeps the ledger closed.'); return; }
    this.startRun();
  }

  private startRun() {
    this.active = true; this.stopIdx = 0; this.settled = 0; this.bothSidesPlayed = 0; this.timeLeft = TIME_S;
    this.game.bus.emit('mission', { kind: 'start', id: 'wren-ledger-act2-pro', text: 'Settle 5 leverage stops in 5 minutes' });
    this.game.hud.toast('WREN LEDGER PRO', `5 stops, ${TIME_S} seconds - follow the purple blip`);
    (this.game as any).missions?.bark('wren', `First stop: the ${STOPS[0].label}. Hold ${WORK_S} seconds to settle.`);
    this.beginStop();
  }

  private beginStop() {
    const s = STOPS[this.stopIdx]; if (!s) return;
    this.doubleAgent = Math.random() < 0.35;
    this.bothSidesLeft = this.doubleAgent ? BOTH_SIDES_WINDOW : 0;
    this.clean = Math.random() < 0.20;
    this.showPedsAt(s);
    this.ring.set(s.x, 0.05, s.z, 2 + Math.sin(this.game.time * 3) * 0.2);
    this.ring.setColor(this.doubleAgent ? 0xff4444 : 0xc86bff);
    if (this.doubleAgent) {
      this.game.hud.toast('DOUBLE-AGENT', `Someone works for both sides at ${s.label}. Play both sides in ${BOTH_SIDES_S} s, or lose 10 s.`);
      (this.game as any).missions?.bark('wren', `Double-agent at ${s.label}. Play both sides - now.`);
    }
  }

  private playBothSides() {
    if (!this.active || !this.doubleAgent) return;
    this.doubleAgent = false; this.bothSidesPlayed++;
    this.game.bus.emit('toast', { big: 'PLAYED BOTH SIDES', small: 'Both doors stay open. Settle the stop now.' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    const s = STOPS[this.stopIdx];
    if (s) { this.ring.set(s.x, 0.05, s.z, 2); this.ring.setColor(0xc86bff); }
  }

  private settle() {
    if (!this.active || this.stopIdx >= STOPS.length) return;
    const s = STOPS[this.stopIdx];
    if (this.doubleAgent) { this.game.hud.toast('LOYALTY TEST', 'Play both sides first - or wait and lose 10 s.'); return; }
    const pay = this.clean ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `wren-leverage-${s.key}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    this.game.hud.toast(this.clean ? `CLEAN STOP: ${s.label.toUpperCase()}` : `SETTLED: ${s.label.toUpperCase()}`, `+${pay} dollars${this.clean ? ' - double pay, nothing leaked' : ''}`);
    this.settled++;
    if (this.stopIdx >= STOPS.length - 1) { this.finish(true, ''); return; }
    this.stopIdx++;
    (this.game as any).missions?.bark('wren', `Next: ${STOPS[this.stopIdx].label}.`);
    this.beginStop();
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.doubleAgent = false; this.hidePeds();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'wren-ledger-act2-pro' });
    if (!ok) { this.game.hud.toast('LEVERAGE RUN FAILED', why); this.setHud('WREN LEDGER PRO - the office is open again'); return; }
    this.runs++;
    this.leverage = 'split';
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'Wren Ledger Act 2 Pro complete' });
    // Record leverage in Profile as player.wren (both spellings, profile
    // takes ns + key), mirror into the two predecessor features via ?. .
    const record = { leverage: 'split', stops: STOPS.map((s) => s.key), settled: this.settled, bothSidesPlayed: this.bothSidesPlayed, runs: this.runs };
    this.profileSet('player', 'wren', record);
    this.profileSet('player.wren', 'leverage', record);
    this.profileSet('wren-ledger-act2-pro', 'leverage', record);
    try {
      const led = this.game.feature<Record<string, unknown>>('WrenLedgerAct2');
      if (led) led.wrenProLeverage = 'split';
      const lev = this.game.feature<Record<string, unknown>>('Act2Leverage');
      if (lev) lev.vars = { ...(lev.vars as Record<string, unknown> | undefined ?? {}), wrenProLeverage: 'split', wrenProRuns: this.runs };
    } catch { /* predecessors optional on phones */ }
    this.save();
    this.game.hud.toast('LEVERAGE SECURED', `+${PAY.gig} dollars - the split is yours, recorded as player.wren`);
    (this.game as any).missions?.bark('wren', 'All five settled. Buyer, money, proof, bluff, split - the ledger reads your name now.');
    this.setHud('WREN LEDGER PRO - leverage held: split - re-run at the office');
  }

  private abort(why: string) {
    if (this.talking) this.talking = false;
    if (this.active) this.finish(false, why);
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - HOME.x, cam.z - HOME.z) > NEAR;
    this.group.visible = !camFar || this.busy();
    if (camFar && !this.busy()) { this.setHud(''); return; }
    if (!this.active) {
      this.ring.set(HOME.x, 0.05, HOME.z, 3 + Math.sin(this.game.time * 3) * 0.2);
      this.beam.setTRS(HOME.x, 0, HOME.z, 1.2, 14, 1.2);
      const onFoot = !this.game.player.vehicle && !this.game.dead && !this.talking;
      if (onFoot && this.dist(HOME.x, HOME.z) < 5) this.offer('wren-ledger-pro-start', HOME.x, HOME.z, `Read Wren - 5 leverage stops - ${PAY.gig} dollars`, () => { void this.intro(); });
      this.setHud(this.leverage ? `WREN LEDGER PRO - leverage held: ${this.leverage} (${this.runs} run(s)) - office` : 'WREN LEDGER PRO - waterfront office');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'The five minutes ran out.'); return; }
    const s = STOPS[this.stopIdx];
    if (!s) { this.finish(false, 'Ledger lost.'); return; }
    this.blip.x = s.x; this.blip.z = s.z;
    this.game.frameBlips.push(this.blip);
    const onFoot = !this.game.player.vehicle && !this.game.dead && !this.talking;
    if (this.doubleAgent) {
      this.bothSidesLeft -= dt;
      if (this.bothSidesLeft <= 0) {
        this.doubleAgent = false; this.timeLeft -= 10; this.ring.setColor(0xc86bff);
        this.game.hud.toast('LOYALTY TEST FAILED', 'You waited too long - lost 10 seconds. Settle the stop.');
        this.game.wanted.addHeat(10);
      } else if (onFoot && this.dist(s.x, s.z) < 5) {
        this.offer('wren-pro-both-sides', s.x, s.z, `Play both sides - ${s.label}`, () => this.playBothSides(), BOTH_SIDES_S);
      }
    } else if (onFoot && this.dist(s.x, s.z) < 5) {
      this.offer('wren-pro-settle', s.x, s.z, `Settle ${s.label} - +${this.clean ? PAY.petty * 2 : PAY.petty} dollars`, () => this.settle(), WORK_S);
    }
    this.setHud(`LEVERAGE ${this.settled}/5 - ${s.label} - ${Math.ceil(this.timeLeft)}s${this.doubleAgent ? ` - DOUBLE-AGENT: play both sides (${Math.ceil(this.bothSidesLeft)}s)` : this.clean ? ' - clean stop, double pay' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.abort('Streamed out.');
    this.hidePeds();
    this.ring?.remove();
    this.beam?.remove();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).wrenLedgerAct2Pro;
  }
}
