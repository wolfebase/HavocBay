import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Waterfront ledger office: fallback, on the Rust Docks block
// next to the Tide & Spin front (Businesses DEFS, laundromat -142,101).
// Act2Leverage's own office sits at (46,94); this ledger chain is the
// waterfront counterpart, 5 stops around the docks. game.businesses has
// no public front setter (only debug()), so leverage is marked locally
// and mirrored into Act2Leverage.vars when that feature is present.
const HOME = { x: -221, z: 94 };
const RUN_T = 300;
const AUDIT_HOLD = 2;
const STAND_HOLD = 1;
const CHALLENGE_WINDOW = 8;
const CHALLENGE_CHANCE = 0.35;
const SAVE_KEY = 'havocbay-wren-ledger';

const STOPS: { x: number; z: number; label: string; figure: string }[] = [
  { x: -188, z: 94, label: 'Tide & Spin ledger', figure: 'laundry takings' },
  { x: -176, z: 94, label: 'Fuel Dock ledger', figure: 'fuel receipts' },
  { x: -209, z: 111, label: 'North Pier ledger', figure: 'berth fees' },
  { x: -234, z: 94, label: 'Rust Docks ledger', figure: 'dockage' },
  { x: -176, z: 111, label: 'Harbour Steps ledger', figure: 'market dues' },
];
// Waterfront fronts in Businesses DEFS order; the nearest is the leverage
// mark. Used only as a local label - Businesses itself is read via ?.debug().
const FRONTS: { id: string; name: string; x: number; z: number }[] = [
  { id: 'laundromat', name: 'Tide & Spin Laundromat', x: -142, z: 101 },
  { id: 'carwash', name: 'Spray & Repair Car Wash', x: 88.4, z: 41 },
];

export class WrenLedgerAct2 implements System {
  static anchor = { x: HOME.x, z: HOME.z, r: 170 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private folders!: InstBatch;
  private auditor: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HOME.x, z: HOME.z, color: '#4dd8ff', size: 9 };
  private m = new THREE.Matrix4();
  private disposed = false;
  private talking = false;
  private active = false;
  private idx = 0;
  private left = 0;
  private order: typeof STOPS = [];
  private challenged: boolean[] = [];
  private challengeLive = false;
  private challengeLeft = 0;
  private stood = 0;
  private keyShared = false;
  private runs = 0;
  private leverageFront = '';

  constructor(private game: Game) {
    (game as any).wrenLedgerAct2 = this;
    this.group.name = 'wren-ledger-act2';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildOffice();
    this.ring = inst.add('ring', { x: HOME.x, y: 0.05, z: HOME.z, scale: 2.2, color: 0x4dd8ff, owner: this.group });
    this.folders = inst.batch('box', STOPS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.8, 0.12, 0.55), color: 0x3f7fbf });
    this.layoutFolders();
    const auditor = new CharacterModel(MODELS.man);
    auditor.applyLook(randomLook('business', false, () => 0.37));
    auditor.whenReady.then(() => auditor.play('idle', 0)).catch(() => {});
    auditor.object.visible = false;
    this.group.add(auditor.object);
    this.auditor = auditor;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
    game.bus.on('playerDied', () => { if (!this.disposed) this.abort('You went down.'); });
    this.setHud(this.leverageFront ? `WREN LEDGER - leverage held: ${this.leverageFront}` : 'WREN LEDGER - waterfront office');
  }

  busy() { return this.talking || this.active; }

  debug() {
    return {
      active: this.busy() || this.runs > 0, visible: this.group.visible, running: this.active,
      stop: this.active ? this.idx + 1 : 0, stops: STOPS.length, timeLeft: Math.ceil(this.left),
      challenge: this.challengeLive, stood: this.stood, runs: this.runs,
      leverageFront: this.leverageFront || null, keyShared: this.keyShared,
      businesses: (this.game as any).businesses?.debug?.() ?? null,
    };
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.runs = Math.max(0, Number(s.runs) || 0);
      if (typeof s.leverageFront === 'string') this.leverageFront = s.leverageFront;
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ runs: this.runs, leverageFront: this.leverageFront })); } catch { /* private mode */ }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'wren-ledger', name: 'LEDGER', glyph: 'L', bg: '#1a6a8a',
      rows: () => [
        { t: 'Wren ledger', s: this.active ? `Audit ${this.idx + 1}/5 - ${Math.ceil(this.left)}s left` : this.runs ? `Done ${this.runs} time(s) - leverage: ${this.leverageFront || 'none'}` : 'Waterfront office', c: '#4dd8ff' },
        { t: 'Waterfront office', s: '-221, 94 - follow the blue ring', act: () => { (this.game as any).waypoint = { x: HOME.x, z: HOME.z }; } },
      ],
    });
  }

  private paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const c = new THREE.Color(hex);
    const n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  }

  private buildOffice() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) =>
      parts.push(this.paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    box(HOME.x, 0.55, HOME.z, 6, 1.1, 2.2, 0x2e6a8f); // counter
    box(HOME.x, 1.45, HOME.z, 7, 0.25, 3, 0x7a4a2a); // canopy
    box(HOME.x - 3.4, 1.6, HOME.z, 0.2, 3.2, 0.2, 0x6a4a2a);
    box(HOME.x + 3.4, 1.6, HOME.z, 0.2, 3.2, 0.2, 0x6a4a2a);
    box(HOME.x, 3.3, HOME.z, 7.4, 0.3, 3.4, 0x4dd8ff); // ledger-blue roof sign
    box(HOME.x, 2.55, HOME.z + 1.6, 5.6, 0.6, 0.15, 0x14222a);
    box(HOME.x - 1.6, 2.55, HOME.z + 1.6, 1.4, 0.35, 0.2, 0x4dd8ff);
    box(HOME.x + 1.6, 2.55, HOME.z + 1.6, 1.4, 0.35, 0.2, 0xffd23f);
    box(HOME.x, 0.35, HOME.z - 2.4, 5, 0.7, 1, 0x9a8a72);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'wren-ledger-office';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private layoutFolders() {
    for (let i = 0; i < STOPS.length; i++) {
      const s = this.active && this.order.length ? this.order[i] : STOPS[i];
      this.m.makeTranslation(s.x, this.active && i < this.idx ? -50 : 0.08, s.z);
      this.folders.setMatrixAt(i, this.m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private offer(id: string, x: number, z: number, r: number, label: string, act: () => void, hold?: number) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r, priority: 5, label, act, ...(hold ? { hold } : {}) });
  }

  private showAuditor(x: number, z: number) {
    if (!this.auditor) return;
    this.auditor.object.visible = true;
    this.auditor.object.position.set(x + 1.6, 0, z + 1.6);
    this.auditor.object.rotation.y = Math.atan2(HOME.x - x, HOME.z - z);
  }

  private hideAuditor() { if (this.auditor) this.auditor.object.visible = false; }

  private async startDialogue() {
    if (this.talking || this.active) return;
    this.talking = true;
    const pick = await (this.game as any).dialogue?.play([
      { who: 'wren', text: `Five ledger stops around the docks, ${RUN_T / 60} minutes on the clock. Audit each one, hold the figure, take ${PAY.petty} dollars a stop. The waterfront fronts are leaking - I want names.` },
      { who: 'player', text: 'What happens when somebody challenges a figure?', choice: [{ label: `Audit all 5 - ${PAY.job} dollars on completion`, value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      { who: 'wren', text: 'You stand ground. One second of nerve, and the auditor walks. Falter and you lose ten seconds - that is the whole game.' },
    ], { at: { x: HOME.x, y: 0, z: HOME.z }, lookAt: { x: HOME.x, y: 1, z: HOME.z + 4 } });
    if (this.disposed) { this.talking = false; return; }
    if (pick === 'no') {
      this.talking = false;
      this.game.hud.toast('NO AUDIT TONIGHT', 'Wren files the ledger away.');
      return;
    }
    const corva = await (this.game as any).dialogue?.play([
      { who: 'corva', text: 'Careful, ledger-runner. One of those figures is not Wren\u2019s to sign. Share my key and auditors fall quieter - your call.' },
      { who: 'player', text: 'A key, on top of Wren\u2019s deal?', choice: [{ label: 'Take Corva\u2019s key', value: 'key' }, { label: 'Stay clean - Wren only', value: 'clean' }] },
    ]);
    this.talking = false;
    if (this.disposed) return;
    this.keyShared = corva === 'key';
    this.beginRun();
  }

  private beginRun() {
    const off = this.runs % STOPS.length;
    this.order = [];
    for (let i = 0; i < STOPS.length; i++) this.order.push(STOPS[(off + i) % STOPS.length]);
    this.challenged = this.order.map(() => Math.random() < CHALLENGE_CHANCE);
    this.active = true; this.idx = 0; this.left = RUN_T;
    this.challengeLive = false; this.stood = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'wren-ledger', text: 'Audit 5 waterfront ledgers in 5 minutes' });
    this.game.hud.toast('LEDGER RUN', `5 stops, ${RUN_T} seconds - follow the blue blip`);
    (this.game as any).missions?.bark('wren', `First stop: ${this.order[0].label}. Hold ${AUDIT_HOLD} seconds to audit.`);
    this.layoutFolders();
  }

  private auditStop() {
    const stop = this.order[this.idx]; if (!stop) return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `Audited ${stop.label}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    this.idx++;
    this.hideAuditor();
    this.game.hud.toast(`AUDITED ${this.idx}/5`, `+${PAY.petty} dollars - ${stop.label}`);
    if (this.idx >= this.order.length) { this.finish(true, ''); return; }
    this.layoutFolders();
    (this.game as any).missions?.bark('wren', `Next: ${this.order[this.idx].label}.`);
  }

  private standGround() {
    if (!this.challengeLive) return;
    this.challengeLive = false;
    this.stood++;
    this.hideAuditor();
    if (this.keyShared) this.game.bus.emit('cash', { amount: PAY.petty, reason: 'Auditor backed down - Corva key' });
    this.game.hud.toast('STOOD GROUND', this.keyShared ? `Auditor folded - +${PAY.petty} dollars` : 'The auditor folds. Audit the figure.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
  }

  private failChallenge() {
    this.challengeLive = false;
    this.left -= 10;
    this.hideAuditor();
    this.game.hud.toast('FIGURE CHALLENGED', 'You lost 10 seconds - audit the figure now.');
    this.game.wanted.addHeat(10);
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.challengeLive = false;
    this.hideAuditor();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'wren-ledger' });
    if (!ok) { this.game.hud.toast('LEDGER RUN FAILED', why); this.setHud('WREN LEDGER - the office is open again'); return; }
    this.runs++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'Waterfront ledger audit complete' });
    // Mark the nearest waterfront front as leverage. Businesses exposes no
    // setter, so record it here (and mirror into Act2Leverage.vars via ?.).
    const front = FRONTS.reduce((a, b) => Math.hypot(a.x - HOME.x, a.z - HOME.z) <= Math.hypot(b.x - HOME.x, b.z - HOME.z) ? a : b);
    this.leverageFront = front.id;
    const lev = this.game.feature<any>('Act2Leverage');
    if (lev) lev.vars = { ...(lev.vars ?? {}), wrenLedgerFront: front.id, wrenLedgerRuns: this.runs };
    const biz = (this.game as any).businesses?.debug?.();
    this.save();
    this.game.hud.toast('LEDGER COMPLETE', `+${PAY.job} dollars - ${front.name} is leverage${biz ? ` (${biz.owned} front(s) owned)` : ''}`);
    (this.game as any).missions?.bark('wren', `All five clean. ${front.name} owes you - leverage is leverage.`);
    this.setHud(`WREN LEDGER - leverage held: ${front.name}`);
  }

  private abort(why: string) {
    if (this.talking) this.talking = false;
    if (this.active) this.finish(false, why);
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - HOME.x, cam.z - HOME.z) > 340;
    this.group.visible = !camFar || this.busy();
    if (camFar && !this.busy()) { this.setHud(''); return; }
    const onFoot = !this.game.player.vehicle && !this.game.dead && !this.talking;
    if (!this.active) {
      this.ring.set(HOME.x, 0.05, HOME.z, 2.2 + Math.sin(this.game.time * 3) * 0.2);
      if (onFoot && this.dist(HOME.x, HOME.z) < 5) this.offer('wren-ledger-start', HOME.x, HOME.z, 5, `Audit the waterfront ledger - ${PAY.job} dollars`, () => { void this.startDialogue(); });
      if (this.runs > 0 && this.leverageFront) this.setHud(`WREN LEDGER - leverage held: ${this.leverageFront} - re-audit at the office`);
      else this.setHud('WREN LEDGER - waterfront office');
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.finish(false, 'The five minutes ran out.'); return; }
    const stop = this.order[this.idx];
    if (!stop) { this.finish(false, 'Ledger lost.'); return; }
    this.blip.x = stop.x; this.blip.z = stop.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(stop.x, 0.05, stop.z, 2 + Math.sin(this.game.time * 3) * 0.2);
    this.ring.setColor(this.challengeLive ? 0xff4444 : 0x4dd8ff);
    // Auditor challenge: rolled per stop, window to stand ground or lose 10 s.
    if (!this.challengeLive && this.challenged[this.idx]) {
      this.challengeLive = true; this.challengeLeft = CHALLENGE_WINDOW;
      this.showAuditor(stop.x, stop.z);
      this.game.hud.toast('AUDITOR!', `A Wren auditor challenges the ${stop.figure} - stand ground!`);
      (this.game as any).missions?.bark('corva', this.keyShared ? 'Auditor! Hold for one second - the key does the rest.' : 'Auditor! Hold for one second and do not blink.');
    }
    if (this.challengeLive) {
      this.challengeLeft -= dt;
      if (this.challengeLeft <= 0) this.failChallenge();
      else if (onFoot && this.dist(stop.x, stop.z) < 5) this.offer('wren-ledger-stand', stop.x, stop.z, 5, `Stand ground - ${stop.figure}`, () => this.standGround(), STAND_HOLD);
    } else if (onFoot && this.dist(stop.x, stop.z) < 5) {
      this.offer('wren-ledger-audit', stop.x, stop.z, 5, `Audit ${stop.label} - +${PAY.petty} dollars`, () => this.auditStop(), AUDIT_HOLD);
    }
    this.setHud(`LEDGER ${this.idx}/5 - ${stop.label} - ${Math.ceil(this.left)}s${this.challengeLive ? ` - AUDITOR: stand ground (${Math.ceil(this.challengeLeft)}s)` : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.abort('Streamed out.');
    this.hideAuditor();
    this.ring?.remove();
    this.folders?.dispose();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).wrenLedgerAct2;
  }
}
