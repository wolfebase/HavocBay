import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const HOME = { x: -352, z: -58 }; // in the yard, clear of the bus depot
const DEBT = 900;
const DELIVERY_T = 180;
const GUARD_T = 120;
const ADDRESSES: { x: number; z: number; label: string }[] = [
  { x: -340, z: -78, label: 'Tide & Spin on the Strip' },
  { x: -398, z: -78, label: 'Volt Rush stall' },
  { x: -369, z: -100, label: 'Ochre Hill Hardware' },
];
const GUARD_GOAL = { x: -369, z: -82 };
const SAVE_KEY = 'havocbay-act1';

interface Ped { model: CharacterModel; x: number; z: number; hp: number; hitCd: number; active: boolean }

export class Act1Debts implements System {
  static anchor = { x: HOME.x, z: HOME.z, r: 120 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private baskets!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HOME.x, z: HOME.z, color: '#c86bff', size: 9 };
  private step = 0;
  private debt = 0;
  private talking = false;
  private m1Active = false;
  private m1Idx = 0;
  private m1Left = 0;
  private m2Active = false;
  private m2Left = 0;
  private disposed = false;
  private peds: Ped[] = [];
  private m = new THREE.Matrix4();
  private lastOffer = '';

  constructor(private game: Game) {
    (game as any).act1Debts = this;
    this.group.name = 'act1-debts';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildKiosk();
    this.ring = inst.add('ring', { x: HOME.x, y: 0.05, z: HOME.z, scale: 2.2, color: 0xc86bff, owner: this.group });
    this.baskets = inst.batch('box', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.8, 0.45, 0.8), color: 0xd8c9a8 });
    this.layoutBaskets();
    this.buildPool();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#e2c8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
    game.bus.on('playerDied', () => { if (!this.disposed) this.abortRun(); });
    this.setHud(this.step === 4 ? 'DEBT PAID - Mama Corva is on your phone' : this.step > 0 ? `MAMA CORVA - debt ${this.debt} dollars - step ${this.step}/3` : '');
  }

  busy() { return this.talking || this.m1Active || this.m2Active; }

  debug() {
    return {
      active: this.busy() || this.step > 0, visible: this.group.visible, step: this.step, debt: this.debt,
      mission1: this.m1Active, delivered: this.m1Idx, timeLeft: Math.ceil(this.m1Active ? this.m1Left : this.m2Active ? this.m2Left : 0),
      guard: this.m2Active, peds: this.peds.filter((p) => p.active).length, contact: 'corva',
    };
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.step = Math.max(0, Math.min(4, Number(s.step) || 0));
      this.debt = this.step > 0 && this.step < 4 ? DEBT : Number(s.debt) || 0;
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ step: this.step, debt: this.debt })); } catch { /* private mode */ }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'corva-debts', name: 'MAMA CORVA', glyph: 'C', bg: '#6a2d8f',
      rows: () => [
        { t: 'Mama Corva', s: this.step === 4 ? 'Debt paid - she answers her phone' : this.step === 0 ? 'She is waiting at the Rust Docks laundromat' : `Debt ${this.debt} dollars - chain step ${this.step}/3`, c: '#c86bff' },
        { t: 'Rust Docks laundromat', s: `${HOME.x}, ${HOME.z} - follow the purple ring`, act: () => { (this.game as any).waypoint = { x: HOME.x, z: HOME.z }; } },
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

  private buildKiosk() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) =>
      parts.push(this.paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    box(HOME.x, 0.55, HOME.z, 6, 1.1, 2.2, 0x2e8f9e);
    box(HOME.x, 1.45, HOME.z, 7, 0.25, 3, 0x7a4a2a);
    box(HOME.x - 3.4, 1.6, HOME.z, 0.2, 3.2, 0.2, 0x6a4a2a);
    box(HOME.x + 3.4, 1.6, HOME.z, 0.2, 3.2, 0.2, 0x6a4a2a);
    box(HOME.x, 3.3, HOME.z, 7.4, 0.3, 3.4, 0xc86bff);
    box(HOME.x, 2.55, HOME.z + 1.6, 5.6, 0.6, 0.15, 0x2a1a3a);
    box(HOME.x - 1.6, 2.55, HOME.z + 1.6, 1.4, 0.35, 0.2, 0xffd23f);
    box(HOME.x + 1.6, 2.55, HOME.z + 1.6, 1.4, 0.35, 0.2, 0xffd23f);
    box(HOME.x, 0.35, HOME.z - 2.4, 5, 0.7, 1, 0x9a8a72);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'act1-laundromat-kiosk';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPool() {
    const defs: { female: boolean; kind: 'corva' | 'courier' | 'rival'; look: string }[] = [
      { female: true, kind: 'corva', look: 'worker' },
      { female: false, kind: 'courier', look: 'worker' },
      { female: false, kind: 'rival', look: 'gang' },
      { female: true, kind: 'rival', look: 'gang' },
    ];
    defs.forEach((d, i) => {
      const model = new CharacterModel(MODELS[d.female ? 'woman' : 'man']);
      model.applyLook(randomLook(d.look as 'worker' | 'gang', d.female, () => 0.2 + i * 0.13));
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      model.object.visible = false;
      model.object.position.set(HOME.x + 2, 0, HOME.z + 2);
      this.group.add(model.object);
      this.peds.push({ model, x: HOME.x + 2, z: HOME.z + 2, hp: 100, hitCd: 0, active: false });
    });
  }

  private layoutBaskets() {
    for (let i = 0; i < 3; i++) {
      const show = this.m1Active ? i < 3 - this.m1Idx : this.step === 1 || this.step === 0;
      this.m.makeTranslation(HOME.x - 1.2 + i * 1.1, show ? 0.25 : -50, HOME.z + 2.2);
      this.baskets.setMatrixAt(i, this.m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private showPed(i: number, x: number, z: number) {
    const p = this.peds[i]; if (!p) return;
    p.active = true; p.x = x; p.z = z; p.hp = 100; p.hitCd = 0;
    p.model.object.visible = true;
    p.model.object.position.set(x, 0, z);
  }

  private hidePed(i: number) {
    const p = this.peds[i]; if (!p) return;
    p.active = false; p.model.object.visible = false;
  }

  private hideAllPeds() { for (let i = 0; i < this.peds.length; i++) this.hidePed(i); }

  private async intro() {
    if (this.talking || this.step !== 0) return;
    this.talking = true;
    this.showPed(0, HOME.x + 1.2, HOME.z + 2.6);
    const pick = await (this.game as any).dialogue?.play([
      { who: 'corva', text: `Well, well. ${DEBT} dollars, kid, and the ink is still wet on the note. Fresh off the ferry and already in the laundry.` },
      { who: 'player', text: 'I can pay it back. Give me work and I will earn it.', choice: [{ label: 'Run her errands', value: 'yes' }, { label: 'Not today', value: 'no' }] },
      { who: 'corva', text: 'Three baskets, three addresses, one clock. Deliver them and we talk about the number. Loudly, preferably.' },
    ], { at: { x: HOME.x, y: 0, z: HOME.z }, lookAt: { x: HOME.x, y: 1, z: HOME.z + 4 } });
    this.talking = false;
    if (this.disposed) return;
    if (pick !== 'no') {
      this.step = 1; this.debt = DEBT; this.save();
      this.game.bus.emit('mission', { kind: 'start', id: 'act1-debts', text: 'Mama Corva wants her money' });
      this.game.hud.toast('DEBT SET', `${DEBT} dollars owed to Mama Corva - run the baskets`);
      (this.game as any).missions?.bark('corva', `Debt noted: ${DEBT} dollars. Baskets first, kid.`);
    } else {
      this.game.hud.toast('NO DEAL YET', 'Mama Corva keeps her hand on the ledger.');
    }
    this.hidePed(0); this.layoutBaskets();
  }

  private startMission1() {
    if (this.m1Active || this.step !== 1) return;
    this.m1Active = true; this.m1Idx = 0; this.m1Left = DELIVERY_T;
    this.layoutBaskets();
    this.game.bus.emit('mission', { kind: 'start', id: 'act1-debts-1', text: 'Deliver 3 laundry baskets' });
    this.game.hud.toast('BASKET RUN', `3 addresses, ${DELIVERY_T} seconds - follow the purple blip`);
  }

  private deliverBasket() {
    if (!this.m1Active) return;
    this.m1Idx++;
    this.layoutBaskets();
    this.game.hud.toast(`BASKET DELIVERED ${this.m1Idx}/3`, this.m1Idx < 3 ? `Next: ${ADDRESSES[this.m1Idx].label}` : 'All three delivered');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    if (this.m1Idx >= 3) {
      this.m1Active = false;
      this.game.bus.emit('mission', { kind: 'pass', id: 'act1-debts-1' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Corva basket run' });
      this.step = 2; this.save();
      (this.game as any).missions?.bark('corva', 'Three tins, three doors, one clock beaten. Now guard my courier.');
    }
  }

  private failMission1(why: string) {
    if (!this.m1Active) return;
    this.m1Active = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'act1-debts-1' });
    this.game.hud.toast('BASKETS LOST', why);
    this.layoutBaskets();
  }

  private startMission2() {
    if (this.m2Active || this.step !== 2) return;
    this.m2Active = true; this.m2Left = GUARD_T;
    this.showPed(1, HOME.x, HOME.z - 3);
    this.showPed(2, HOME.x - 20, HOME.z - 12);
    this.showPed(3, HOME.x + 13, HOME.z - 12);
    this.game.bus.emit('mission', { kind: 'start', id: 'act1-debts-2', text: 'Guard the basket courier' });
    this.game.hud.toast('GUARD THE RUN', `Keep the courier safe for ${GUARD_T} seconds - stay close`);
  }

  private endMission2(ok: boolean, why: string) {
    if (!this.m2Active) return;
    this.m2Active = false;
    this.hidePed(1); this.hidePed(2); this.hidePed(3);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'act1-debts-2' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Corva guard run' });
      this.game.hud.toast('COURIER SAFE', `+${PAY.job} dollars - now settle the debt`);
      this.step = 3; this.save();
      (this.game as any).missions?.bark('corva', 'Courier home in one piece. The debt is yours to bury.');
    } else {
      this.game.hud.toast('COURIER LOST', why);
    }
  }

  private payDebt() {
    if (this.step !== 3) return;
    if (this.game.player.cash < DEBT) {
      this.game.hud.toast('NOT ENOUGH CASH', `${DEBT} dollars needed - earn it, then come back`);
      return;
    }
    this.game.bus.emit('cash', { amount: -DEBT, reason: 'Pay Mama Corva' });
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'Debt cleared - Mama Corva' });
    this.debt = 0; this.step = 4; this.save();
    this.game.bus.emit('mission', { kind: 'pass', id: 'act1-debts' });
    this.game.hud.toast('DEBT PAID', `Paid ${DEBT} dollars - +${PAY.score} dollars - Mama Corva is your contact now`);
    (this.game as any).missions?.bark('corva', 'Paid in full, kid. Salt keeps fish, smoke keeps secrets, and I keep a list of people who pay.');
    const pr = (this.game as any).missions?.progress;
    if (pr) { if (!pr.met.includes('corva')) { pr.met.push('corva'); try { pr.save?.(); } catch { /* no save */ } } }
  }

  private abortRun() {
    if (this.m1Active) this.failMission1('You went down.');
    if (this.m2Active) this.endMission2(false, 'You went down.');
    this.talking = false;
  }

  private offer(id: string, x: number, z: number, r: number, label: string, act: () => void) {
    this.lastOffer = id;
    (this.game as any).interact?.offer({ id, x, y: 1, z, r, priority: 4, label, act });
  }

  private movePed(i: number, tx: number, tz: number, speed: number, dt: number) {
    const p = this.peds[i]; if (!p?.active) return;
    const dx = tx - p.x, dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.05) {
      const step = Math.min(d, speed * dt);
      p.x += (dx / d) * step; p.z += (dz / d) * step;
      p.model.object.position.set(p.x, 0, p.z);
      p.model.object.rotation.y = Math.atan2(dx, dz);
      p.model.locomote(speed);
      p.model.update(dt);
    } else {
      p.model.update(dt);
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - HOME.x, cam.z - HOME.z) > 320;
    this.group.visible = !camFar || this.busy();
    if (camFar && !this.busy()) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead && !this.talking;
    if (onFoot && Math.hypot(p.x - HOME.x, p.z - HOME.z) < 8) this.ring.set(HOME.x, 0.05, HOME.z, 2.2 + Math.sin(this.game.time * 3) * 0.2);
    else this.ring.set(HOME.x, 0.05, HOME.z, 2.2);

    if (this.step === 0 && onFoot && this.dist(HOME.x, HOME.z) < 5) this.offer('act1-corva-intro', HOME.x, HOME.z, 5, 'Take Mama Corva call', () => { void this.intro(); });
    else if (this.step === 1 && !this.m1Active && onFoot && this.dist(HOME.x, HOME.z) < 5) this.offer('act1-m1', HOME.x, HOME.z, 5, `Start the basket run - ${PAY.job} dollars`, () => this.startMission1());
    else if (this.step === 2 && !this.m2Active && onFoot && this.dist(HOME.x, HOME.z) < 5) this.offer('act1-m2', HOME.x, HOME.z, 5, `Guard the courier - ${PAY.job} dollars`, () => this.startMission2());
    else if (this.step === 3 && onFoot && this.dist(HOME.x, HOME.z) < 5) this.offer('act1-pay', HOME.x, HOME.z, 5, `Pay Mama Corva ${DEBT} dollars`, () => this.payDebt());

    if (this.m1Active) {
      this.m1Left -= dt;
      const a = ADDRESSES[this.m1Idx];
      this.blip.x = a.x; this.blip.z = a.z;
      this.game.frameBlips.push(this.blip);
      if (this.m1Left <= 0) { this.failMission1('Time ran out - the loads sat in the sun.'); return; }
      if (onFoot && a && this.dist(a.x, a.z) < 5) this.offer('act1-drop', a.x, a.z, 5, `Drop basket ${this.m1Idx + 1}/3`, () => this.deliverBasket());
      this.setHud(`BASKETS ${this.m1Idx}/3 - ${a.label} - ${Math.ceil(this.m1Left)}s`);
      return;
    }
    if (this.m2Active) {
      this.m2Left -= dt;
      const courier = this.peds[1];
      if (courier?.active) { this.blip.x = courier.x; this.blip.z = courier.z; this.game.frameBlips.push(this.blip); }
      const pd = Math.hypot(p.x - (courier?.x ?? 0), p.z - (courier?.z ?? 0));
      if (courier) {
        const toGoal = Math.hypot(GUARD_GOAL.x - courier.x, GUARD_GOAL.z - courier.z);
        this.movePed(1, toGoal < 3 ? p.x : GUARD_GOAL.x, toGoal < 3 ? p.z : GUARD_GOAL.z, 2.2, dt);
      }
      for (let ri = 2; ri <= 3; ri++) {
        const rival = this.peds[ri]; if (!rival?.active || !courier) continue;
        rival.hitCd = Math.max(0, rival.hitCd - dt);
        const nearPlayer = Math.hypot(p.x - rival.x, p.z - rival.z) < 8;
        if (nearPlayer) {
          this.movePed(ri, rival.x + (rival.x - p.x), rival.z + (rival.z - p.z), 1.6, dt);
        } else {
          this.movePed(ri, courier.x, courier.z, 3.4, dt);
          if (Math.hypot(courier.x - rival.x, courier.z - rival.z) < 2.5 && rival.hitCd <= 0) {
            rival.hitCd = 2; courier.hp -= 20;
            this.game.hud.toast('COURIER HIT', `Courier ${Math.max(0, courier.hp)}% - get between them`);
            (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactPunch_medium_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
            if (courier.hp <= 0) { this.endMission2(false, 'The rivals caught the courier.'); return; }
          }
        }
      }
      if (this.m2Left <= 0) { this.endMission2(true, ''); return; }
      this.setHud(`GUARD ${Math.ceil(this.m2Left)}s - courier ${Math.max(0, Math.round(courier?.hp ?? 100))}% - ${pd < 12 ? 'you are covering' : 'get close!'}`);
      return;
    }
    if (this.step === 0 || this.step === 1 || this.step === 2 || this.step === 3) {
      this.setHud(this.step === 3 ? `Pay Mama Corva ${DEBT} dollars at the laundromat` : `MAMA CORVA - debt ${this.debt} dollars - step ${this.step}/3`);
    } else this.setHud(this.step === 4 ? 'DEBT PAID - Mama Corva is on your phone' : '');
  }

  dispose() {
    this.disposed = true;
    this.abortRun();
    this.hideAllPeds();
    this.ring?.remove();
    this.baskets?.dispose();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).act1Debts;
  }
}
