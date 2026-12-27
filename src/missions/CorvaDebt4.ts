import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const HOME = { x: -287, z: -205 };
const TIME_LIMIT = 300;
const NEAR = 320;
const SAVE_KEY = 'havocbay-corva-debt-4';
const ACT2_ID = 'debt-wrens-laundromat';
const STOPS: { x: number; z: number; label: string }[] = [
  { x: -287, z: -164, label: 'Ledger tin at the back door' },
  { x: -291, z: -175.5, label: 'Washing line coin slots' },
  { x: -255, z: -175, label: 'Coin tray by the crane rail' },
  { x: -315, z: -210, label: 'Fish stall receipt book' },
  { x: -270, z: -232, label: 'Meter box ledger seal' },
];

export class CorvaDebt4 implements System {
  static anchor = { x: HOME.x, z: HOME.z, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HOME.x, z: HOME.z, color: '#ffd23f', size: 9 };
  private disposed = false;
  private talking = false;
  private active = false;
  private idx = 0;
  private left = TIME_LIMIT;
  private debtLedger = 0;
  private buyer = false;
  private buyerLeft = 0;
  private buyerRolledIdx = -1;
  private stalled = false;
  private stallCount = 0;
  private doneCount = 0;
  private completed = false;
  private bizName = 'Rust Docks laundromat';
  private ped: CharacterModel;
  private pedMode: 'hidden' | 'corva' | 'buyer' = 'hidden';
  private pedX = HOME.x; private pedZ = HOME.z;

  constructor(private game: Game) {
    (game as any).corvaDebt4 = this;
    this.group.name = 'corva-debt-4';
    game.gfx.scene.add(this.group);
    this.load();
    try {
      const defs = (game as any).businesses?.defs as { id?: string; name?: string }[] | undefined;
      const laund = defs?.find((d) => d.id === 'laundromat');
      if (laund?.name) this.bizName = laund.name;
    } catch { /* businesses optional: fallback spot still works */ }
    this.build();
    this.ring = inst.add('ring', { x: HOME.x, y: 0.05, z: HOME.z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('business', false, () => 0.71));
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.ped.object.visible = false;
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
    game.bus.on('playerDied', () => { if (!this.disposed) this.abort(); });
    this.setHud(this.completed ? 'LAUNDROMAT KEPT - Act 2 waterfront board open' : '');
  }

  busy() { return this.talking || this.active; }
  debug() { return { active: this.busy(), visible: this.group.visible, idx: this.idx, left: Math.ceil(this.active ? this.left : 0), debtLedger: this.debtLedger, buyer: this.buyer, stalled: this.stalled, stallCount: this.stallCount, done: this.doneCount, completed: this.completed, contact: 'corva' }; }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.completed = s.completed === true;
      this.doneCount = Math.max(0, Number(s.done) || 0);
      this.stallCount = Math.max(0, Number(s.stallCount) || 0);
      this.debtLedger = this.completed ? Math.max(0, Number(s.debtLedger) || 0) : 0;
      this.stalled = this.stallCount > 0;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ completed: this.completed, done: this.doneCount, stallCount: this.stallCount, debtLedger: this.debtLedger })); } catch { /* private mode */ }
  }
  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'corva-debt-4', name: 'CORVA IV', glyph: 'C', bg: '#6a3a1a',
      rows: () => [
        { t: 'Wren buys the laundromat', s: this.active ? `Stop ${this.idx + 1}/5 - ${Math.ceil(this.left)}s${this.buyer ? ' - stall the buyer!' : ''}` : this.completed ? 'Laundromat kept - Act 2 waterfront board open' : 'Talk at the Rust Docks laundromat', c: '#ffd23f' },
        { t: this.bizName, s: `${HOME.x}, ${HOME.z} - follow the gold blip`, act: () => { (this.game as any).waypoint = { x: HOME.x, z: HOME.z }; } },
      ],
    });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z);
      const c = new THREE.Color(hex); const n = g.attributes.position.count; const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(g);
    };
    // Washing machine row: pale boxes with dark drum faces and coin slots.
    for (let i = 0; i < 5; i++) {
      const x = HOME.x - 4 + i * 2;
      box(x, 0.65, HOME.z, 1.7, 1.3, 1.2, 0xd8dde2);
      box(x, 0.65, HOME.z + 0.62, 1.3, 1.3, 0.08, 0x2b3440);
      box(x, 1.35, HOME.z + 0.62, 0.5, 0.25, 0.1, 0xffd23f);
      box(x + 0.55, 0.95, HOME.z + 0.66, 0.28, 0.28, 0.08, 0x9fd4ff);
    }
    box(HOME.x, 2.15, HOME.z, 9.4, 0.35, 1.6, 0x3a2c14);
    box(HOME.x, 2.85, HOME.z, 9.8, 0.3, 1.8, 0xffd23f);
    box(HOME.x, 2.85, HOME.z + 0.95, 5.6, 0.6, 0.12, 0x241c0c);
    box(HOME.x, 1.1, HOME.z - 2.2, 2.2, 2.2, 0.8, 0x8a6a2e);
    box(HOME.x + 6.5, 0.4, HOME.z + 2.5, 1.1, 0.8, 1.1, 0xc8b890);
    box(HOME.x - 6.5, 0.4, HOME.z + 2.5, 1.1, 0.8, 1.1, 0x9a8a6a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'corva-debt-4-wash-row';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private showPed(mode: 'corva' | 'buyer', x: number, z: number) {
    this.pedMode = mode; this.pedX = x; this.pedZ = z;
    if (mode === 'corva') this.ped.applyLook(randomLook('worker', true, () => 0.47));
    else this.ped.applyLook(randomLook('business', false, () => 0.71));
    this.ped.object.visible = true;
    this.ped.object.position.set(x, 0, z);
    this.ped.object.rotation.y = Math.PI;
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
  }
  private hidePed() { this.pedMode = 'hidden'; this.ped.object.visible = false; }

  private async intro() {
    if (this.talking || this.active) return;
    this.talking = true;
    this.showPed('corva', HOME.x + 1.2, HOME.z + 2.6);
    const prev = this.game.feature<{ debug?: () => { refused?: boolean } }>('CorvaDebt3')?.debug?.().refused === true;
    const pick = await (this.game as any).dialogue?.play([
      { who: 'corva', text: `${prev ? 'You refused his offer before. Now he is coming with money. ' : ''}Wren wants to buy the laundromat outright. Five stops, five tins. Settle them in order and he gets a ledger full of no.` },
      { who: 'wren', text: 'Silas Wren, with a fair price and a quicker signature. Mama, sell me the wash line and I will keep your name on the door. One signature, kid - and you keep the petty cash too.' },
      { who: 'player', text: 'What does Mama say?', choice: [{ label: 'Keep the laundromat - run the stops', value: 'keep' }, { label: 'Sell to Wren', value: 'sell' }] },
      { who: 'corva', text: 'Then we settle like we always do. Five stops, five minutes, hold on each tin. His buyer may try to close mid-talk - stall him if he does.' },
    ], { at: { x: HOME.x, y: 0, z: HOME.z }, lookAt: { x: HOME.x, y: 1, z: HOME.z + 4 }, letterbox: true });
    this.talking = false;
    if (this.disposed) return;
    this.hidePed();
    if (pick === 'sell') {
      this.game.hud.toast('LAUNDROMAT SOLD', 'Wren signs first - talk again to take Mama Corva back.');
      (this.game as any).missions?.bark('wren', 'Signed. Silas Wren does not forget a yes.');
      return;
    }
    this.active = true; this.idx = 0; this.left = TIME_LIMIT; this.debtLedger = 0;
    this.buyer = false; this.buyerRolledIdx = -1; this.stalled = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'corva-debt-4', text: 'Five ledger stops - keep the laundromat from Wren' });
    this.game.hud.toast('LEDGER RUN', `Settle each in order - ${TIME_LIMIT} seconds - follow the gold blip`);
    (this.game as any).missions?.bark('corva', 'Wren brings a buyer. Five stops - keep my wash line.');
  }

  private settle() {
    if (!this.active || this.buyer) return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'Corva ledger settle IV' });
    this.debtLedger += PAY.petty;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    this.idx++;
    if (this.idx >= STOPS.length) { this.finish(true); return; }
    this.game.hud.toast(`SETTLED ${this.idx}/5`, `+${PAY.petty} dollars - debt ledger ${this.debtLedger} dollars - next: ${STOPS[this.idx].label}`);
  }

  private unlockAct2() {
    try {
      const pr = (this.game as any).missions?.progress as { done?: Set<string>; save?: () => void; addRespect?: (n: number) => unknown } | undefined;
      if (pr?.done) { pr.done.add(ACT2_ID); pr.save?.(); }
    } catch { /* missions optional: the game flag still records it */ }
    (this.game as any).act2WaterfrontUnlocked = true;
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.buyer = false; this.hidePed();
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'corva-debt-4' });
      this.game.hud.toast('LEDGER LOST', 'Wren got the quiet he wanted. Mama Corva will re-open the ledger.');
      this.setHud(this.completed ? 'LAUNDROMAT KEPT - Act 2 waterfront board open' : '');
      return;
    }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'Corva Debts IV complete' });
    this.debtLedger += PAY.job;
    this.doneCount++; this.completed = true;
    this.unlockAct2();
    try { (this.game as any).missions?.progress?.addRespect?.(20); } catch { /* respect is a nicety */ }
    this.save();
    this.game.bus.emit('mission', { kind: 'pass', id: 'corva-debt-4' });
    this.game.hud.toast('LAUNDROMAT KEPT', `+${PAY.job} dollars - Wren buyer stalled ${this.stallCount} time${this.stallCount === 1 ? '' : 's'} - Act 2 waterfront board unlocked`);
    (this.game as any).missions?.bark('corva', 'Kept. The waterfront board is open - and my wash line still washes.');
    this.setHud('LAUNDROMAT KEPT - Act 2 waterfront board open');
  }

  private abort() { if (this.talking) this.talking = false; if (this.active) this.finish(false); this.hidePed(); }

  private offer(id: string, x: number, z: number, r: number, label: string, act: () => void, hold?: number) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r, priority: 5, label, act, ...(hold ? { hold } : {}) });
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - HOME.x, cam.z - HOME.z) > NEAR;
    this.group.visible = !camFar || this.busy();
    if (camFar && !this.busy()) { this.setHud(this.completed ? 'LAUNDROMAT KEPT - Act 2 waterfront board open' : ''); return; }
    const onFoot = !this.game.player.vehicle && !this.game.dead && !this.talking;
    if (!this.active && !this.talking && onFoot && this.dist(HOME.x, HOME.z) < 6) {
      this.ring.set(HOME.x, 0.05, HOME.z, 2.4 + Math.sin(this.game.time * 3) * 0.2);
      this.offer('corva-debt-4-intro', HOME.x, HOME.z, 6, this.completed ? 'Run Corva ledger again - 5 stops' : `Talk to Mama Corva - keep the laundromat, ${PAY.petty} dollars each`, () => { void this.intro(); });
    }
    if (this.pedMode !== 'hidden') this.ped.update(dt);
    if (!this.active) return;

    this.left -= dt;
    if (this.left <= 0) { this.finish(false); return; }
    const stop = STOPS[this.idx];
    if (!stop) { this.finish(true); return; }
    this.blip.x = this.buyer ? this.pedX : stop.x; this.blip.z = this.buyer ? this.pedZ : stop.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(this.buyer ? this.pedX : stop.x, 0.05, this.buyer ? this.pedZ : stop.z, 2.2 + Math.sin(this.game.time * 4) * 0.2);

    // Wren buyer: 35% roll, once per stop, when the player first reaches it.
    if (!this.buyer && this.buyerRolledIdx !== this.idx && onFoot && this.dist(stop.x, stop.z) < 6) {
      this.buyerRolledIdx = this.idx;
      if (Math.random() < 0.35) {
        this.buyer = true; this.buyerLeft = 8;
        this.showPed('buyer', stop.x + 2.5, stop.z + 2);
        this.game.hud.toast('WREN BUYER', 'A Wren buyer tries to close the sale - stall him for 1 second');
      }
    }
    if (this.buyer) {
      this.buyerLeft -= dt;
      this.offer('corva-debt-4-stall', this.pedX, this.pedZ, 6, 'Stall the Wren buyer - talk him off the sale', () => {
        if (!this.buyer) return;
        this.buyer = false; this.stalled = true; this.stallCount++; this.save();
        this.hidePed();
        this.game.hud.toast('BUYER STALLED', 'The buyer pockets his pen. The tin stays yours.');
        (this.game as any).missions?.bark('wren', 'Not today. Silas Wren will send another.');
      }, 1);
      if (this.buyerLeft <= 0) {
        this.buyer = false; this.hidePed();
        this.left = Math.max(0, this.left - 10);
        this.game.hud.toast('SALE CLOSED', 'The buyer got his word in - 10 seconds gone');
      }
      this.setHud(`CORVA ${this.idx + 1}/5 - ${stop.label} - ${Math.ceil(this.left)}s - stall the Wren buyer!`);
      return;
    }

    if (onFoot && this.dist(stop.x, stop.z) < 5) {
      this.offer('corva-debt-4-stop', stop.x, stop.z, 5, `Settle ${this.idx + 1}/5 - ${stop.label} - ${PAY.petty} dollars`, () => this.settle(), 2);
    }
    this.setHud(`CORVA ${this.idx + 1}/5 - ${stop.label} - ${Math.ceil(this.left)}s - debt ledger ${this.debtLedger} dollars`);
  }

  dispose() {
    this.disposed = true;
    this.abort();
    this.ring?.remove();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).corvaDebt4;
    delete (this.game as any).act2WaterfrontUnlocked;
  }
}
