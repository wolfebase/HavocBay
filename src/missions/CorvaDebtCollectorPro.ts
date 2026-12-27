import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const HOME = { x: 95, z: -205 }; // pavement 13 m east of the x=82 road (wash row spans x 90.2-99.8)
const TIME_LIMIT = 300;
const NEAR = 320;
const SAVE_KEY = 'havocbay-corva-debt-collector-pro';
const STOPS: { x: number; z: number; label: string; story: string }[] = [
  { x: 82, z: -164, label: 'Back-door tin', story: 'The fishwife swore the tin was full. It was full of rain.' },
  { x: 74, z: -178, label: 'Washing-line coin slots', story: 'Every sock owed her a story. The coins told it first.' },
  { x: 90, z: -182, label: 'Crane-rail coin tray', story: 'He paid in installments and a story about a ferry that never sank.' },
  { x: 70.5, z: -186, label: 'Fish stall receipt book', story: 'The receipt book had one page left. It was hers.' },
  { x: 110, z: -175.5, label: 'Meter box ledger seal', story: 'The seal broke with a sound like a promise kept.' },
];

export class CorvaDebtCollectorPro implements System {
  static anchor = { x: HOME.x, z: HOME.z, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HOME.x, z: HOME.z, color: '#c86bff', size: 9 };
  private disposed = false;
  private talking = false;
  private active = false;
  private idx = 0;
  private left = TIME_LIMIT;
  private collected = 0;
  private stopsDone = 0;
  private completed = false;
  private debt = 0;
  private debtBefore = 0;
  private searching = false;
  private hideLeft = 0;
  private hideX = HOME.x; private hideZ = HOME.z;
  private rolledIdx = -1;
  private hiddenThisStop = false;
  private gratefulThisStop = false;
  private hidesFound = 0;
  private hidesLost = 0;
  private gratefulCount = 0;
  private mama: CharacterModel;
  private debtor: CharacterModel;
  private mamaMode = false;
  private debtorMode = false;

  constructor(private game: Game) {
    (game as any).corvaDebtCollectorPro = this;
    this.group.name = 'corva-debt-collector-pro';
    game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.ring = inst.add('ring', { x: HOME.x, y: 0.05, z: HOME.z, scale: 2.4, color: 0xc86bff, owner: this.group });
    this.mama = new CharacterModel(MODELS.woman);
    this.mama.applyLook(randomLook('worker', true, () => 0.47));
    this.mama.whenReady.then(() => this.mama.play('idle', 0)).catch(() => {});
    this.mama.object.visible = false;
    this.group.add(this.mama.object);
    this.debtor = new CharacterModel(MODELS.man);
    this.debtor.applyLook(randomLook('casual', false, () => 0.83));
    this.debtor.whenReady.then(() => this.debtor.play('idle', 0)).catch(() => {});
    this.debtor.object.visible = false;
    this.group.add(this.debtor.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#f0d6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
    game.bus.on('playerDied', () => { if (!this.disposed) this.abort(); });
    this.setHud(this.completed ? `COLLECTOR PRO - debt ${this.debt} dollars` : '');
  }

  busy() { return this.talking || this.active; }
  debug() { return { active: this.busy(), visible: this.group.visible, idx: this.idx, left: Math.ceil(this.active ? this.left : 0), collected: this.collected, debt: this.debt, searching: this.searching, hidden: this.hiddenThisStop, grateful: this.gratefulThisStop, hidesFound: this.hidesFound, hidesLost: this.hidesLost, gratefulCount: this.gratefulCount, done: this.stopsDone, completed: this.completed, contact: 'corva' }; }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.completed = s.completed === true;
      this.stopsDone = Math.max(0, Number(s.done) || 0);
      this.debt = Math.max(0, Number(s.debt) || 0);
      this.hidesFound = Math.max(0, Number(s.hidesFound) || 0);
      this.hidesLost = Math.max(0, Number(s.hidesLost) || 0);
      this.gratefulCount = Math.max(0, Number(s.gratefulCount) || 0);
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ completed: this.completed, done: this.stopsDone, debt: this.debt, hidesFound: this.hidesFound, hidesLost: this.hidesLost, gratefulCount: this.gratefulCount })); } catch { /* private mode */ }
  }
  private readDebt(): number {
    try {
      const p = (this.game as any).profile;
      if (p && typeof p.get === 'function') { const v = p.get('story', 'debt', 0); if (Number.isFinite(v)) return Math.max(0, Math.floor(v)); }
    } catch { /* profile optional */ }
    return this.debt;
  }
  private writeDebt(v: number) {
    this.debt = Math.max(0, Math.floor(v));
    try { (this.game as any).profile?.set?.('story', 'debt', this.debt); } catch { /* profile optional */ }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'corva-collector-pro', name: 'CORVA PRO', glyph: 'C', bg: '#6a2d8f',
      rows: () => [
        { t: 'Debt Collector Pro', s: this.active ? `Stop ${this.idx + 1}/5 - ${Math.ceil(this.left)}s${this.searching ? ' - find the hider!' : ''}` : this.completed ? `Debt ${this.debt} dollars - collect again` : `Talk at the laundromat - finish pays ${PAY.gig} dollars`, c: '#c86bff' },
        { t: 'Rust Docks laundromat', s: `${HOME.x}, ${HOME.z} - follow the purple blip`, act: () => { (this.game as any).waypoint = { x: HOME.x, z: HOME.z }; } },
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
    for (let i = 0; i < 5; i++) {
      const x = HOME.x - 4 + i * 2;
      box(x, 0.65, HOME.z, 1.7, 1.3, 1.2, 0xd8dde2);
      box(x, 0.65, HOME.z + 0.62, 1.3, 1.3, 0.08, 0x2b3440);
      box(x, 1.35, HOME.z + 0.62, 0.5, 0.25, 0.1, 0xc86bff);
      box(x + 0.55, 0.95, HOME.z + 0.66, 0.28, 0.28, 0.08, 0x9fd4ff);
    }
    box(HOME.x, 2.15, HOME.z, 9.4, 0.35, 1.6, 0x3a2c14);
    box(HOME.x, 2.85, HOME.z, 9.8, 0.3, 1.8, 0xc86bff);
    box(HOME.x, 2.85, HOME.z + 0.95, 5.6, 0.6, 0.12, 0x241c0c);
    box(HOME.x, 1.1, HOME.z - 2.2, 2.2, 2.2, 0.8, 0x8a6a2e);
    box(HOME.x + 2, 0.4, HOME.z + 3.2, 1.1, 0.8, 1.1, 0xc8b890);
    box(HOME.x - 2, 0.4, HOME.z + 3.2, 1.1, 0.8, 1.1, 0x9a8a6a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'corva-collector-pro-wash-row';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private showMama(x: number, z: number) {
    this.mamaMode = true; this.mama.object.visible = true;
    this.mama.object.position.set(x, 0, z); this.mama.object.rotation.y = Math.PI;
    this.mama.whenReady.then(() => this.mama.play('idle', 0)).catch(() => {});
  }
  private showDebtor(x: number, z: number) {
    this.debtorMode = true; this.debtor.object.visible = true;
    this.debtor.object.position.set(x, 0, z); this.debtor.object.rotation.y = Math.PI;
    this.debtor.whenReady.then(() => this.debtor.play('idle', 0)).catch(() => {});
  }
  private hidePeds() { this.mamaMode = false; this.debtorMode = false; this.mama.object.visible = false; this.debtor.object.visible = false; }

  private async intro() {
    if (this.talking || this.active) return;
    this.talking = true;
    this.showMama(HOME.x + 1.2, HOME.z + 2.6);
    const d2 = this.game.feature<{ debug?: () => { wrenUnlocked?: boolean } }>('CorvaDebt2')?.debug?.();
    const d3 = this.game.feature<{ debug?: () => { refused?: boolean } }>('CorvaDebt3')?.debug?.();
    const d4 = this.game.feature<{ debug?: () => { completed?: boolean } }>('CorvaDebt4')?.debug?.();
    const debtNow = this.readDebt();
    const pick = await (this.game as any).dialogue?.play([
      { who: 'corva', text: `${d2?.wrenUnlocked ? 'You heard the whisper. You kept it. ' : ''}${d3?.refused ? 'You refused his offer. Good - stories beat signatures. ' : ''}${d4?.completed ? 'The wash line is still mine. ' : ''}Five debts, five stories, five minutes. Each one pays ${PAY.petty} dollars. Bring them home and the debt itself shrinks.` },
      { who: 'player', text: `I owe ${debtNow > 0 ? debtNow : 'the whole story'} dollars, Mama. What is the catch?`, choice: [{ label: 'Collect all five - shrink the debt', value: 'collect' }, { label: 'Not today', value: 'no' }] },
      { who: 'corva', text: 'Some of them hide. One second of looking and they come out. Some are grateful - they pay double, and they tell the story twice.' },
      { who: 'corva', text: 'In order, kid. Hold on each one. Finish all five and I take the heist money down to a gig and cut the debt by what you earned.' },
    ], { at: { x: HOME.x, y: 0, z: HOME.z }, lookAt: { x: HOME.x, y: 1, z: HOME.z + 4 }, letterbox: true });
    this.talking = false;
    if (this.disposed) return;
    this.hidePeds();
    if (pick === 'no') { this.game.hud.toast('DEBT WAITS', 'Mama Corva keeps the ledger warm.'); return; }
    this.debtBefore = this.readDebt();
    this.active = true; this.idx = 0; this.left = TIME_LIMIT; this.collected = 0; this.stopsDone = 0;
    this.searching = false; this.rolledIdx = -1; this.hidesFound = 0; this.hidesLost = 0; this.gratefulCount = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'corva-debt-collector-pro', text: 'Five debts in five minutes - shrink the debt' });
    this.game.hud.toast('COLLECTOR PRO', `Five stops, ${TIME_LIMIT} seconds - each ${PAY.petty} dollars, finish ${PAY.gig} dollars`);
    (this.game as any).missions?.bark('corva', 'Five stories. Bring them home.');
  }

  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); this.collected += amount; }

  private rollStop() {
    const stop = STOPS[this.idx];
    this.hiddenThisStop = Math.random() < 0.35 || (this.idx === STOPS.length - 1 && this.hidesFound === 0 && this.hidesLost === 0);
    this.gratefulThisStop = Math.random() < 0.20;
    if (this.hiddenThisStop) {
      this.searching = true; this.hideLeft = 12;
      this.hideX = stop.x + (this.idx % 2 === 0 ? 7 : -7); this.hideZ = stop.z + 5;
      this.showDebtor(this.hideX, this.hideZ);
      this.game.hud.toast('DEBTOR HIDING', `${stop.label} - the debtor ducked out back. Find them in ${Math.ceil(this.hideLeft)}s`);
    }
  }

  private foundHider() {
    if (!this.searching) return;
    this.searching = false; this.hidesFound++;
    this.hidePeds();
    this.game.hud.toast('HIDER FOUND', 'They come out of the laundry room. The story resumes.');
  }

  private settle() {
    if (!this.active || this.searching) return;
    const stop = STOPS[this.idx];
    const amt = this.gratefulThisStop ? PAY.petty * 2 : PAY.petty;
    if (this.gratefulThisStop) this.gratefulCount++;
    this.pay(amt, `Corva collector pro ${this.idx + 1}`);
    this.hidePeds();
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    this.idx++; this.stopsDone++;
    this.game.hud.toast(`COLLECTED ${this.stopsDone}/5`, `+${amt} dollars${this.gratefulThisStop ? ' - grateful debtor, double pay' : ''} - ${stop.story}`);
    if (this.idx >= STOPS.length) { this.finish(true); return; }
    this.setHud(`CORVA PRO ${this.idx + 1}/5 - ${STOPS[this.idx].label} - ${Math.ceil(this.left)}s`);
  }

  private loseStop() {
    const stop = STOPS[this.idx];
    this.searching = false; this.hidesLost++;
    this.hidePeds();
    this.game.hud.toast('DEBTOR GONE', `${stop.label} - the hider slipped away. That stop is lost.`);
    this.idx++; this.stopsDone++;
    if (this.idx >= STOPS.length) { this.finish(true); return; }
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.searching = false; this.hidePeds();
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'corva-debt-collector-pro' });
      this.game.hud.toast('RUN LOST', 'The clock ran out. Mama Corva re-opens the ledger.');
      this.setHud(this.completed ? `COLLECTOR PRO - debt ${this.debt} dollars` : '');
      return;
    }
    const bonus = PAY.gig;
    this.pay(bonus, 'Corva Debt Collector Pro complete');
    const reduction = Math.min(this.debtBefore, this.collected);
    const newDebt = Math.max(0, this.debtBefore - reduction);
    this.writeDebt(newDebt);
    this.completed = true;
    try { (this.game as any).missions?.progress?.addRespect?.(25); } catch { /* respect is a nicety */ }
    this.save();
    this.game.bus.emit('mission', { kind: 'pass', id: 'corva-debt-collector-pro' });
    this.game.hud.toast('DEBT SHRUNK', `+${bonus} dollars bonus - debt ${this.debtBefore} to ${newDebt} dollars - hiders found ${this.hidesFound}, grateful ${this.gratefulCount}`);
    (this.game as any).missions?.bark('corva', 'Stories paid. The debt is lighter - that is what counts.');
    this.setHud(`COLLECTOR PRO - debt ${newDebt} dollars - hiders found ${this.hidesFound}`);
  }

  private abort() { if (this.talking) this.talking = false; if (this.active) this.finish(false); this.hidePeds(); }

  private offer(id: string, x: number, z: number, r: number, label: string, act: () => void, hold?: number) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r, priority: 5, label, act, ...(hold ? { hold } : {}) });
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - HOME.x, cam.z - HOME.z) > NEAR;
    this.group.visible = !camFar || this.busy();
    if (camFar && !this.busy()) { this.setHud(this.completed ? `COLLECTOR PRO - debt ${this.debt} dollars` : ''); return; }
    const onFoot = !this.game.player.vehicle && !this.game.dead && !this.talking;
    if (!this.active && !this.talking && onFoot && this.dist(HOME.x, HOME.z) < 6) {
      this.ring.set(HOME.x, 0.05, HOME.z, 2.4 + Math.sin(this.game.time * 3) * 0.2);
      this.offer('corva-pro-intro', HOME.x, HOME.z, 6, this.completed ? 'Collect for Mama Corva again - 5 stops' : `Talk to Mama Corva - collect 5 debts, finish ${PAY.gig} dollars`, () => { void this.intro(); });
    }
    if (this.mamaMode) this.mama.update(dt);
    if (this.debtorMode) this.debtor.update(dt);
    if (!this.active) return;

    this.left -= dt;
    if (this.left <= 0) { this.finish(false); return; }
    const stop = STOPS[this.idx];
    if (!stop) { this.finish(true); return; }

    if (this.rolledIdx !== this.idx && onFoot && this.dist(stop.x, stop.z) < 6) {
      this.rolledIdx = this.idx;
      this.rollStop();
    }
    if (this.searching) {
      this.hideLeft -= dt;
      this.blip.x = this.hideX; this.blip.z = this.hideZ;
      this.game.frameBlips.push(this.blip);
      this.ring.set(this.hideX, 0.05, this.hideZ, 2.2 + Math.sin(this.game.time * 4) * 0.2);
      if (onFoot && this.dist(this.hideX, this.hideZ) < 5) {
        this.offer('corva-pro-find', this.hideX, this.hideZ, 5, `Track down the hiding debtor - ${stop.label}`, () => this.foundHider(), 1);
      }
      if (this.hideLeft <= 0) { this.loseStop(); return; }
      this.setHud(`CORVA PRO ${this.idx + 1}/5 - HIDER - find them at the blip - ${Math.ceil(this.hideLeft)}s - ${Math.ceil(this.left)}s left`);
      return;
    }

    this.blip.x = stop.x; this.blip.z = stop.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(stop.x, 0.05, stop.z, 2.2 + Math.sin(this.game.time * 4) * 0.2);
    const pay = this.gratefulThisStop ? PAY.petty * 2 : PAY.petty;
    if (onFoot && this.dist(stop.x, stop.z) < 5) {
      this.offer('corva-pro-stop', stop.x, stop.z, 5, `Collect ${this.idx + 1}/5 - ${stop.label} - ${pay} dollars${this.gratefulThisStop ? ' (grateful)' : ''}`, () => this.settle(), 2);
    }
    this.setHud(`CORVA PRO ${this.idx + 1}/5 - ${stop.label} - ${Math.ceil(this.left)}s - earned ${this.collected} dollars - debt ${this.debtBefore} dollars`);
  }

  dispose() {
    this.disposed = true;
    this.abort();
    this.ring?.remove();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).corvaDebtCollectorPro;
  }
}
