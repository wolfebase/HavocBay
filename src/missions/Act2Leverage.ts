import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { groundY } from './Geo';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Waterfront office: RoomOffice (Meridian Tower) stands at (41,41), not on the
// water, so this chain uses the (46,94) waterfront fallback from the brief.
const HOME = { x: 46, z: 94 };
const DELIVER_T = 150;
const ESCORT_T = 120;
const ESCORT_DIST = 250;
const SAVE_KEY = 'havocbay-act2';
const BUYERS: { x: number; z: number; label: string }[] = [
  { x: 141, z: 70.5, label: 'Harbor Steps buyer' },
  { x: 45, z: 152.5, label: 'Marina Gate buyer' },
  { x: 152.5, z: 142, label: 'Fuel Dock buyer' },
  { x: -8, z: 108, label: 'Old Pier buyer' },
  { x: 115, z: 11.5, label: 'North Wharf buyer' },
  { x: 12, z: 46, label: 'Breakwater buyer' },
];
/** the runner's way, about 250 m along the pavements (the straight line went through the houses); the last point is safety */
const ROUTES: Record<'wren' | 'corva', { x: number; z: number }[]> = {
  wren: [{ x: 234.5, z: 92 }, { x: 234.5, z: 20 }],
  corva: [{ x: -11.5, z: 92 }, { x: -11.5, z: 234.5 }, { x: -38, z: 234.5 }],
};

interface Ped { model: CharacterModel; x: number; z: number; active: boolean }

export class Act2Leverage implements System {
  static anchor = { x: HOME.x, z: HOME.z, r: 120 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private cases!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HOME.x, z: HOME.z, color: '#ffb02e', size: 9 };
  private step = 0; // 0 intro, 1 ready for mission 1, 2 ready for mission 2, 3 done
  private runs = 0;
  private talking = false;
  private disposed = false;
  private peds: Ped[] = [];
  private m = new THREE.Matrix4();
  /** Mirror of the mission Run.vars: the betrayal choice lives here as `vars.side`. */
  vars: Record<string, any> = {};
  private m1Active = false;
  private m1Idx = 0;
  private m1Left = 0;
  private m1Buyers: { x: number; z: number; label: string }[] = [];
  private corvaOffer = false; // rolled for this run
  private corvaAsked = false;
  private m2Active = false;
  private m2Left = 0;
  private route = ROUTES.wren;
  private leg = 0;

  constructor(private game: Game) {
    (game as any).act2Leverage = this;
    this.group.name = 'act2-leverage';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildOffice();
    this.ring = inst.add('ring', { x: HOME.x, y: 0.05, z: HOME.z, scale: 2.2, color: 0xffb02e, owner: this.group });
    this.cases = inst.batch('box', 2, { owner: this.group, base: new THREE.Matrix4().makeScale(0.7, 0.22, 0.45), color: 0x6b4423 });
    this.layoutCases();
    this.buildPool();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
    game.bus.on('playerDied', () => { if (!this.disposed) this.abortRun(); });
    this.setHud(this.step === 3 ? 'LEVERAGE PLAYED - both sides know your name' : this.step > 0 ? `WREN & CORVA - step ${this.step}/2${this.vars.side ? ` - side: ${this.vars.side}` : ''}` : '');
  }

  busy() { return this.talking || this.m1Active || this.m2Active; }

  debug() {
    return {
      active: this.busy() || this.step > 0, visible: this.group.visible, step: this.step,
      side: this.vars.side ?? null, mission1: this.m1Active, delivered: this.m1Idx,
      timeLeft: Math.ceil(this.m1Active ? this.m1Left : this.m2Active ? this.m2Left : 0),
      escort: this.m2Active, peds: this.peds.filter((p) => p.active).length,
      corvaOffer: this.corvaOffer, corvaAsked: this.corvaAsked, contact: 'wren',
    };
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.step = Math.max(0, Math.min(3, Number(s.step) || 0));
      this.runs = Math.max(0, Number(s.runs) || 0);
      if (s.side === 'wren' || s.side === 'corva') this.vars.side = s.side;
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ step: this.step, runs: this.runs, side: this.vars.side ?? null })); } catch { /* private mode */ }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'wren-leverage', name: 'WREN', glyph: 'W', bg: '#8a5a1a',
      rows: () => [
        { t: 'Wren', s: this.step === 3 ? 'Both sides paid - chain complete' : this.step === 0 ? 'Waiting at the waterfront office, marked on your map' : `Leverage step ${this.step}/2${this.vars.side ? ` - side: ${this.vars.side}` : ''}`, c: '#ffb02e' },
        { t: 'Waterfront office', s: 'South of the crossing, on the pavement - follow the amber ring', act: () => { (this.game as any).waypoint = { x: HOME.x, z: HOME.z }; } },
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
    box(HOME.x, 0.55, HOME.z, 6, 1.1, 2.2, 0x2e5a8f); // counter
    box(HOME.x, 1.45, HOME.z, 7, 0.25, 3, 0x7a4a2a); // canopy
    box(HOME.x - 3.4, 1.6, HOME.z, 0.2, 3.2, 0.2, 0x6a4a2a);
    box(HOME.x + 3.4, 1.6, HOME.z, 0.2, 3.2, 0.2, 0x6a4a2a);
    box(HOME.x, 3.3, HOME.z, 7.4, 0.3, 3.4, 0xffb02e); // amber roof sign
    box(HOME.x, 2.55, HOME.z - 1.6, 5.6, 0.6, 0.15, 0x1a241a);
    box(HOME.x - 1.6, 2.55, HOME.z - 1.6, 1.4, 0.35, 0.2, 0xffd23f);
    box(HOME.x + 1.6, 2.55, HOME.z - 1.6, 1.4, 0.35, 0.2, 0x3cdc5a);
    box(HOME.x + 5, 0.35, HOME.z + 1.4, 5, 0.7, 1, 0x9a8a72);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'act2-waterfront-office';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPool() {
    // One ped pool of at most 4: Wren, the escort runner, two flankers.
    const defs: { female: boolean; kind: 'worker' | 'gang' | 'business' }[] = [
      { female: true, kind: 'worker' }, { female: false, kind: 'gang' },
      { female: true, kind: 'gang' }, { female: false, kind: 'worker' },
    ];
    defs.forEach((d, i) => {
      const model = new CharacterModel(MODELS[d.female ? 'woman' : 'man']);
      model.applyLook(randomLook(d.kind, d.female, () => 0.2 + i * 0.13));
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      model.object.visible = false;
      model.object.position.set(HOME.x + 2, 0, HOME.z - 2);
      this.group.add(model.object);
      this.peds.push({ model, x: HOME.x + 2, z: HOME.z - 2, active: false });
    });
  }

  private layoutCases() {
    for (let i = 0; i < 2; i++) {
      const show = this.m1Active ? i < 2 - this.m1Idx : this.step === 1;
      this.m.makeTranslation(HOME.x - 0.6 + i * 1.2, show ? 0.15 : -50, HOME.z - 2);
      this.cases.setMatrixAt(i, this.m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private showPed(i: number, x: number, z: number) {
    const p = this.peds[i]; if (!p) return;
    p.active = true; p.x = x; p.z = z;
    p.model.object.visible = true;
    p.model.object.position.set(x, groundY(x, z), z);
  }

  private hidePed(i: number) {
    const p = this.peds[i]; if (!p) return;
    p.active = false; p.model.object.visible = false;
  }

  private hideAllPeds() { for (let i = 0; i < this.peds.length; i++) this.hidePed(i); }

  private movePed(i: number, tx: number, tz: number, speed: number, dt: number) {
    const p = this.peds[i]; if (!p?.active) return;
    const dx = tx - p.x, dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.05) {
      const step = Math.min(d, speed * dt);
      p.x += (dx / d) * step; p.z += (dz / d) * step;
      p.model.object.position.set(p.x, groundY(p.x, p.z), p.z);
      p.model.object.rotation.y = Math.atan2(dx, dz);
      p.model.locomote(speed);
      p.model.update(dt);
    } else p.model.update(dt);
  }

  private async intro() {
    if (this.talking || this.step !== 0) return;
    this.talking = true;
    this.showPed(0, HOME.x + 1.2, HOME.z - 2.2);
    const pick = await (this.game as any).dialogue?.play([
      { who: 'wren', text: 'Two briefcases, two buyers, one clock. Marked, sealed, and yours to carry. 150 seconds, and the amber blip does the talking.' },
      { who: 'player', text: 'What is in the cases, Wren?', choice: [{ label: 'Take the briefcase job', value: 'yes' }, { label: 'Not now', value: 'no' }] },
      { who: 'wren', text: `You ask too many questions for a courier. Deliver both and I pay ${PAY.gig} dollars. Nobody else gets a name.` },
    ], { at: { x: HOME.x, y: 0, z: HOME.z }, lookAt: { x: HOME.x, y: 1, z: HOME.z - 4 } });
    this.talking = false;
    if (this.disposed) return;
    if (pick !== 'no') {
      this.step = 1; this.save();
      this.game.bus.emit('mission', { kind: 'start', id: 'act2-leverage', text: 'Wren wants two briefcases moved' });
      this.game.hud.toast('BRIEFCASES READY', `Two marked cases - ${PAY.gig} dollars on delivery`);
      (this.game as any).missions?.bark('wren', `Two cases, ${DELIVER_T} seconds. Do not open them. Do not stop.`);
    } else this.game.hud.toast('NO DEAL YET', 'Wren keeps the cases behind the counter.');
    this.hidePed(0); this.layoutCases();
  }

  private startMission1() {
    if (this.m1Active || this.step !== 1) return;
    this.m1Active = true; this.m1Idx = 0; this.m1Left = DELIVER_T; this.corvaAsked = false;
    const off = (this.runs * 2) % BUYERS.length;
    this.m1Buyers = [BUYERS[off], BUYERS[(off + 2) % BUYERS.length]];
    // 50% chance of Corva's mid-run call; the first run always rolls it so the
    // betrayal choice is guaranteed to be seen once.
    this.corvaOffer = this.runs === 0 || Math.random() < 0.5;
    this.vars.side = 'wren';
    this.layoutCases();
    this.game.bus.emit('mission', { kind: 'start', id: 'act2-leverage-1', text: 'Deliver 2 marked briefcases' });
    this.game.hud.toast('BRIEFCASE RUN', `2 buyers, ${DELIVER_T} seconds - follow the amber blip`);
  }

  private async corvaCall() {
    if (this.talking || this.corvaAsked) return;
    this.corvaAsked = true;
    this.talking = true;
    const pick = await (this.game as any).dialogue?.play([
      { who: 'corva', text: `Wren is using you, kid. Those cases are her insurance, not your paycheque. Betray her now and I put ${PAY.score} dollars in your pocket - and a runner I trust needs an escort.` },
      { who: 'player', text: 'You are asking me to double-cross her mid-delivery.', choice: [{ label: `Betray Wren - ${PAY.score} dollars`, value: 'corva' }, { label: `Stay loyal to Wren - ${PAY.gig} dollars`, value: 'wren' }] },
    ]);
    this.talking = false;
    if (this.disposed || !this.m1Active) return;
    this.vars.side = pick === 'corva' ? 'corva' : 'wren';
    this.save();
    if (this.vars.side === 'corva') {
      this.game.wanted.addHeat(80);
      this.game.hud.toast('SIDE PICKED: CORVA', `Betrayal - ${PAY.score} dollars if you finish the run`);
      (this.game as any).missions?.bark('corva', 'Good. Finish the deliveries, then bring my runner home.');
    } else {
      this.game.hud.toast('SIDE PICKED: WREN', `Loyal - ${PAY.gig} dollars, and Wren owes you one`);
      (this.game as any).missions?.bark('wren', 'Loyal to the end, then. I like that.');
    }
  }

  private deliverCase() {
    if (!this.m1Active) return;
    this.m1Idx++;
    this.layoutCases();
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    this.game.bus.emit('crime', { kind: 'briefcase-drop', heat: 15, position: this.game.player.position.clone() });
    if (this.m1Idx >= 2) {
      this.m1Active = false;
      const pay = this.vars.side === 'corva' ? PAY.score : PAY.gig;
      this.game.bus.emit('mission', { kind: 'pass', id: 'act2-leverage-1' });
      this.game.bus.emit('cash', { amount: pay, reason: this.vars.side === 'corva' ? 'Betrayed Wren for Corva' : 'Wren briefcase run' });
      this.game.hud.toast('BOTH CASES DELIVERED', `+${pay} dollars - now escort your side's runner`);
      this.step = 2; this.runs++; this.save();
      this.route = ROUTES[this.vars.side === 'corva' ? 'corva' : 'wren']; this.leg = 0;
      (this.game as any).missions?.bark(this.vars.side === 'corva' ? 'corva' : 'wren', 'Cases done. Now the runner - on foot, do not lose them.');
    } else this.game.hud.toast(`CASE DELIVERED ${this.m1Idx}/2`, `Next: ${this.m1Buyers[this.m1Idx].label}`);
  }

  private failMission1(why: string) {
    if (!this.m1Active) return;
    this.m1Active = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'act2-leverage-1' });
    this.game.hud.toast('BRIEFCASES LOST', why);
    this.layoutCases();
  }

  private startMission2() {
    if (this.m2Active || this.step !== 2) return;
    this.m2Active = true; this.m2Left = ESCORT_T;
    this.route = ROUTES[this.vars.side === 'corva' ? 'corva' : 'wren']; this.leg = 0;
    this.showPed(1, HOME.x, HOME.z - 2);
    this.showPed(2, HOME.x - 2, HOME.z - 2);
    this.showPed(3, HOME.x + 2, HOME.z - 2);
    this.game.bus.emit('mission', { kind: 'start', id: 'act2-leverage-2', text: `Escort the ${this.vars.side === 'corva' ? 'Corva' : 'Wren'} runner to safety` });
    this.game.hud.toast('ESCORT THE RUNNER', `${ESCORT_DIST} m to safety in ${ESCORT_T} s - stay within 22 m`);
  }

  private endMission2(ok: boolean, why: string) {
    if (!this.m2Active) return;
    this.m2Active = false;
    this.hidePed(1); this.hidePed(2); this.hidePed(3);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'act2-leverage-2' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Escort runner to safety' });
      this.game.hud.toast('RUNNER SAFE', `+${PAY.job} dollars - ${this.vars.side === 'corva' ? 'Corva' : 'Wren'} remembers who you chose`);
      this.step = 3; this.save();
      this.game.bus.emit('mission', { kind: 'pass', id: 'act2-leverage' });
      (this.game as any).missions?.bark(this.vars.side === 'corva' ? 'corva' : 'wren', 'Runner home. Leverage is yours to spend, kid.');
    } else this.game.hud.toast('RUNNER LOST', why);
  }

  private abortRun() {
    if (this.m1Active) this.failMission1('You went down.');
    if (this.m2Active) this.endMission2(false, 'You went down.');
    this.talking = false;
  }

  private offer(id: string, x: number, z: number, r: number, label: string, act: () => void) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r, priority: 4, label, act });
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - HOME.x, cam.z - HOME.z) > 320;
    this.group.visible = !camFar || this.busy();
    if (camFar && !this.busy()) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead && !this.talking;
    if (this.step <= 1 && !this.m1Active) this.ring.set(HOME.x, 0.05, HOME.z, 2.2 + Math.sin(this.game.time * 3) * 0.2);

    if (this.step === 0 && onFoot && this.dist(HOME.x, HOME.z) < 5) this.offer('act2-wren-intro', HOME.x, HOME.z, 5, 'Take Wren call', () => { void this.intro(); });
    else if (this.step === 1 && !this.m1Active && onFoot && this.dist(HOME.x, HOME.z) < 5) this.offer('act2-m1', HOME.x, HOME.z, 5, `Take the briefcase job - ${PAY.gig} dollars`, () => this.startMission1());
    else if (this.step === 2 && !this.m2Active && onFoot && this.dist(HOME.x, HOME.z) < 5) this.offer('act2-m2', HOME.x, HOME.z, 5, `Escort the runner - ${PAY.job} dollars`, () => this.startMission2());

    if (this.m1Active) {
      if (!this.talking) this.m1Left -= dt;
      const a = this.m1Buyers[this.m1Idx];
      if (a) {
        this.blip.x = a.x; this.blip.z = a.z;
        this.game.frameBlips.push(this.blip);
        if (onFoot && this.dist(a.x, a.z) < 5) this.offer('act2-drop', a.x, a.z, 5, `Drop briefcase ${this.m1Idx + 1}/2`, () => this.deliverCase());
      }
      if (this.m1Left <= 0) { this.failMission1('Time ran out - the cases sat in the rain.'); return; }
      // Corva calls mid-run: after the first delivery, or 45 s in if that never happens.
      if (this.corvaOffer && !this.corvaAsked && (this.m1Idx >= 1 || this.m1Left < DELIVER_T - 45)) void this.corvaCall();
      this.setHud(`BRIEFCASES ${this.m1Idx}/2 - ${a ? a.label : ''} - ${Math.ceil(this.m1Left)}s${this.vars.side ? ` - side: ${this.vars.side}` : ''}`);
      return;
    }
    if (this.m2Active) {
      if (!this.talking) this.m2Left -= dt;
      const runner = this.peds[1];
      if (runner?.active) {
        this.blip.x = runner.x; this.blip.z = runner.z;
        this.game.frameBlips.push(this.blip);
        const pd = Math.hypot(p.x - runner.x, p.z - runner.z);
        const to = this.route[this.leg];
        let gd = Math.hypot(to.x - runner.x, to.z - runner.z);
        if (gd < 0.5 && this.leg < this.route.length - 1) { this.leg++; return; }
        for (let i = this.leg + 1; i < this.route.length; i++) gd += Math.hypot(this.route[i].x - this.route[i - 1].x, this.route[i].z - this.route[i - 1].z);
        if (gd < 6) { this.endMission2(true, ''); return; }
        // The runner only moves while you escort: stay close and they walk.
        if (pd < 22) this.movePed(1, to.x, to.z, 3.4, dt);
        else this.movePed(1, runner.x, runner.z, 0, dt);
        this.movePed(2, runner.x - 1.5, runner.z - 1.5, 3.4, dt);
        this.movePed(3, runner.x + 1.5, runner.z - 1.5, 3.4, dt);
        this.setHud(`ESCORT ${Math.ceil(this.m2Left)}s - ${Math.round(gd)} m to safety - ${pd < 22 ? 'runner moving' : 'get close!'}`);
      }
      if (this.m2Left <= 0) { this.endMission2(false, 'Time ran out - the runner slipped away.'); return; }
      return;
    }
    if (this.step === 0 || this.step === 1 || this.step === 2) {
      this.setHud(this.step === 2
        ? `ESCORT - side: ${this.vars.side ?? 'wren'} - start at the waterfront office`
        : this.step === 1 ? `WREN - take the briefcase job at the waterfront office` : 'WREN is waiting at the waterfront office, marked on your map');
    } else this.setHud(this.step === 3 ? 'LEVERAGE PLAYED - both sides know your name' : '');
  }

  dispose() {
    this.disposed = true;
    this.abortRun();
    this.hideAllPeds();
    this.ring?.remove();
    this.cases?.dispose();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).act2Leverage;
  }
}
