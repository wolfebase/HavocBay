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
const SAVE_KEY = 'havocbay-corva-debt-3';
const ACT2_ID = 'debt-wrens-offer';
const STOPS: { x: number; z: number; label: string }[] = [
  { x: -287, z: -164, label: 'Ledger tin at the back door' },
  { x: -255, z: -175, label: 'Coin tray by the crane rail' },
  { x: -315, z: -210, label: 'Fish stall receipt book' },
  { x: -270, z: -232, label: 'Meter box ledger seal' },
];

export class CorvaDebt3 implements System {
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
  private overheard = false;
  private rival = false;
  private rivalLeft = 0;
  private refused = false;
  private doneCount = 0;
  private bizName = 'Rust Docks laundromat';
  private ped: CharacterModel;
  private pedMode: 'hidden' | 'corva' | 'rival' = 'hidden';
  private pedX = HOME.x; private pedZ = HOME.z;

  constructor(private game: Game) {
    (game as any).corvaDebt3 = this;
    this.group.name = 'corva-debt-3';
    game.gfx.scene.add(this.group);
    this.load();
    try {
      const defs = (game as any).businesses?.defs as { id?: string; name?: string }[] | undefined;
      const laund = defs?.find((d) => d.id === 'laundromat');
      if (laund?.name) this.bizName = laund.name;
    } catch { /* businesses optional: fallback spot still works */ }
    this.build();
    this.ring = inst.add('ring', { x: HOME.x, y: 0.05, z: HOME.z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.ped = new CharacterModel(MODELS.woman);
    this.ped.applyLook(randomLook('worker', true, () => 0.47));
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.ped.object.visible = false;
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
    game.bus.on('playerDied', () => { if (!this.disposed) this.abort(); });
    this.setHud(this.refused ? 'WREN OFFER REFUSED - Mama Corva holds your ledger' : '');
  }

  busy() { return this.talking || this.active; }
  debug() { return { active: this.busy(), visible: this.group.visible, idx: this.idx, left: Math.ceil(this.active ? this.left : 0), debtLedger: this.debtLedger, overheard: this.overheard, rival: this.rival, refused: this.refused, done: this.doneCount, contact: 'corva' }; }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.refused = s.refused === true;
      this.doneCount = Math.max(0, Number(s.done) || 0);
      this.debtLedger = this.refused ? Math.max(0, Number(s.debtLedger) || 0) : 0;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ refused: this.refused, done: this.doneCount, debtLedger: this.debtLedger })); } catch { /* private mode */ }
  }
  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'corva-debt-3', name: 'CORVA III', glyph: 'C', bg: '#8a6a1a',
      rows: () => [
        { t: 'Mama Corva - refuse Wren', s: this.active ? `Stop ${this.idx + 1}/4 - ${Math.ceil(this.left)}s` : this.refused ? 'Wren refused - Act 2 leverage board open' : 'Talk at the Rust Docks laundromat', c: '#ffd23f' },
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
    box(HOME.x, 0.5, HOME.z, 6.5, 1.0, 2.4, 0x9e7a2e);
    box(HOME.x, 1.35, HOME.z, 7.2, 0.25, 3.1, 0x4a3820);
    box(HOME.x - 3.5, 1.5, HOME.z, 0.2, 3.0, 0.2, 0x5a4426);
    box(HOME.x + 3.5, 1.5, HOME.z, 0.2, 3.0, 0.2, 0x5a4426);
    box(HOME.x, 3.15, HOME.z, 7.6, 0.3, 3.5, 0xffd23f);
    box(HOME.x, 2.45, HOME.z + 1.65, 5.8, 0.6, 0.15, 0x2a2210);
    box(HOME.x - 1.6, 2.45, HOME.z + 1.65, 1.5, 0.35, 0.2, 0xfff2b0);
    box(HOME.x + 1.6, 2.45, HOME.z + 1.65, 1.5, 0.35, 0.2, 0xfff2b0);
    box(HOME.x - 5, 0.45, HOME.z + 2, 1.2, 0.9, 1.2, 0xc8b890);
    box(HOME.x + 5, 0.45, HOME.z + 2, 1.2, 0.9, 1.2, 0x9a8a6a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'corva-debt-3-ledger-counter';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private showPed(mode: 'corva' | 'rival', x: number, z: number) {
    this.pedMode = mode; this.pedX = x; this.pedZ = z;
    if (mode === 'corva') this.ped.applyLook(randomLook('worker', true, () => 0.47));
    else this.ped.applyLook(randomLook('gang', false, () => 0.63));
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
    const prev = this.game.feature<{ debug?: () => { wrenUnlocked?: boolean } }>('CorvaDebt2')?.debug?.().wrenUnlocked === true;
    const pick = await (this.game as any).dialogue?.play([
      { who: 'corva', text: `${prev ? 'You heard my whisper last time. Good. ' : ''}The ledger is heavier than the coins, kid. Four stops. Settle them in order, hold on each one, and the debt stays mine - not his.` },
      { who: 'wren', text: 'Silas Wren here. Mama counts every tin twice so she can sell you once. Take this offer instead: one look at her books and the whole bay is yours to use. No names. Just a whisper.' },
      { who: 'player', text: 'And if I say no to Wren?', choice: [{ label: 'Refuse Wren - stay with Corva', value: 'refuse' }, { label: 'Take Wren offer', value: 'wren' }] },
      { who: 'corva', text: 'Then the ledger stays honest. Go - stop one is the back door, tin first. Five minutes, petty cash each, job money at the end.' },
    ], { at: { x: HOME.x, y: 0, z: HOME.z }, lookAt: { x: HOME.x, y: 1, z: HOME.z + 4 }, letterbox: true });
    this.talking = false;
    if (this.disposed) return;
    this.hidePed();
    if (pick === 'wren') {
      this.game.hud.toast('WREN OFFER TAKEN', 'Corva closes the ledger for now - talk again to refuse and run her stops.');
      (this.game as any).missions?.bark('wren', 'Good choice. Silas Wren does not forget a yes.');
      return;
    }
    this.active = true; this.idx = 0; this.left = TIME_LIMIT; this.debtLedger = 0; this.overheard = false; this.rival = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'corva-debt-3', text: 'Four ledger stops for Mama Corva - Wren offer refused' });
    this.game.hud.toast('LEDGER RUN', `Settle each in order - ${TIME_LIMIT} seconds - follow the gold blip`);
    (this.game as any).missions?.bark('corva', 'Refused Wren. Now earn it - four stops, five minutes.');
  }

  private settle() {
    if (!this.active) return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'Corva ledger settle' });
    this.debtLedger += PAY.petty;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    this.idx++;
    if (this.idx >= STOPS.length) { this.finish(true); return; }
    this.game.hud.toast(`SETTLED ${this.idx}/4`, `+${PAY.petty} dollars - debt ledger ${this.debtLedger} dollars - next: ${STOPS[this.idx].label}`);
  }

  private unlockAct2() {
    try {
      const pr = (this.game as any).missions?.progress as { done?: Set<string>; save?: () => void; addRespect?: (n: number) => unknown } | undefined;
      if (pr?.done) { pr.done.add(ACT2_ID); pr.save?.(); }
    } catch { /* missions optional: the game flag still records it */ }
    (this.game as any).act2LeverageUnlocked = true;
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.rival = false; this.hidePed();
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'corva-debt-3' });
      this.game.hud.toast('LEDGER LOST', 'The tins sat in the sun. Mama Corva will re-open the ledger.');
      this.setHud(this.refused ? 'WREN OFFER REFUSED - Mama Corva holds your ledger' : '');
      return;
    }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'Corva Debts III complete' });
    this.debtLedger += PAY.job;
    this.doneCount++; this.refused = true;
    this.unlockAct2();
    try { (this.game as any).missions?.progress?.addRespect?.(20); } catch { /* respect is a nicety */ }
    this.save();
    this.game.bus.emit('mission', { kind: 'pass', id: 'corva-debt-3' });
    this.game.hud.toast('LEDGER SETTLED', `+${PAY.job} dollars - Wren refused - Act 2 leverage board unlocked`);
    (this.game as any).missions?.bark('corva', 'Ledger settled. Act 2 is yours now - hold both sides by the collar.');
    this.setHud('WREN OFFER REFUSED - Act 2 leverage board unlocked');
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
    if (camFar && !this.busy()) { this.setHud(this.refused ? 'WREN OFFER REFUSED - Mama Corva holds your ledger' : ''); return; }
    const onFoot = !this.game.player.vehicle && !this.game.dead && !this.talking;
    if (!this.active && !this.talking && onFoot && this.dist(HOME.x, HOME.z) < 6) {
      this.ring.set(HOME.x, 0.05, HOME.z, 2.4 + Math.sin(this.game.time * 3) * 0.2);
      this.offer('corva-debt-3-intro', HOME.x, HOME.z, 6, this.refused ? 'Run Corva ledger again - 4 stops' : `Talk to Mama Corva - refuse Wren, ${PAY.petty} dollars each`, () => { void this.intro(); });
    }
    if (this.pedMode !== 'hidden') this.ped.update(dt);
    if (!this.active) return;

    this.left -= dt;
    if (this.left <= 0) { this.finish(false); return; }
    const stop = STOPS[this.idx];
    if (!stop) { this.finish(true); return; }
    this.blip.x = this.rival ? this.pedX : stop.x; this.blip.z = this.rival ? this.pedZ : stop.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(stop.x, 0.05, stop.z, 2.2 + Math.sin(this.game.time * 4) * 0.2);

    if (!this.overheard && this.idx === 1 && !this.rival && onFoot && this.dist(stop.x, stop.z) < 6) {
      this.rival = true; this.rivalLeft = 8;
      this.showPed('rival', stop.x + 2.5, stop.z + 2);
      this.game.hud.toast('OVERHEARD', 'A rival heard the refusal - keep talking for 1 second');
    }
    if (this.rival) {
      this.rivalLeft -= dt;
      this.offer('corva-debt-3-hush', this.pedX, this.pedZ, 6, 'Keep talking - hush the rival', () => {
        if (!this.rival) return;
        this.rival = false; this.overheard = true; this.hidePed();
        this.game.hud.toast('TALK KEPT', 'The rival walks off. The ledger stays yours.');
      }, 1);
      if (this.rivalLeft <= 0) {
        this.rival = false; this.overheard = true; this.hidePed();
        this.left = Math.max(0, this.left - 10);
        this.game.hud.toast('REFUSAL LOST', 'The rival ran - 10 seconds gone');
      }
      this.setHud(`CORVA ${this.idx + 1}/4 - ${stop.label} - ${Math.ceil(this.left)}s - hush the rival!`);
      return;
    }

    if (onFoot && this.dist(stop.x, stop.z) < 5) {
      this.offer('corva-debt-3-stop', stop.x, stop.z, 5, `Settle ${this.idx + 1}/4 - ${stop.label} - ${PAY.petty} dollars`, () => this.settle(), 2);
    }
    this.setHud(`CORVA ${this.idx + 1}/4 - ${stop.label} - ${Math.ceil(this.left)}s - debt ledger ${this.debtLedger} dollars`);
  }

  dispose() {
    this.disposed = true;
    this.abort();
    this.ring?.remove();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).corvaDebt3;
    delete (this.game as any).act2LeverageUnlocked;
  }
}
