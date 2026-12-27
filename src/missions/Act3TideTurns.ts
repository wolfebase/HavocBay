/**
 * S646 - Act 3: The Tide Turns. Winter Festival finale chain at the festival
 * gate (262, 620), next to the Casino Boat's home berth (320, 640).
 * Corva's intro dialogue sets the side: take the money and run, or bring
 * Wren down. Mission 1 ferries 2 festival supplies to blipped stalls in
 * 150 s (PAY.gig). Mission 2 cracks 3 vaults on the existing CasinoBoat
 * (never rebuilt here, tracked via its debug() position + heading) with
 * 2 s hold-to-work offers in 180 s (PAY.score). Mission 3 escorts a ped
 * pool (max 4) ~200 m: to safety for PAY.heist, or to Wren's office for
 * PAY.score plus one star cleared. One blip, one ped pool, idle = no work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const GATE = { x: 262, z: 620 };
const M1_T = 150, M2_T = 180, M3_T = 150, WORK_S = 2, DECK_Y = 0.9;
const SAVE_KEY = 'havocbay-act3';
const STALLS: { x: number; z: number; label: string }[] = [
  { x: 240, z: 608, label: 'Cocoa stall' }, { x: 286, z: 632, label: 'Lantern stall' },
  { x: 250, z: 648, label: 'Sled hill kiosk' }, { x: 272, z: 598, label: 'Ice sculpture stall' },
  { x: 232, z: 634, label: 'Candy stall' }, { x: 294, z: 606, label: 'Cocoa cart' },
];
const VAULTS: { lx: number; lz: number; name: string }[] = [
  { lx: -3.4, lz: -3, name: 'North Table Vault' }, { lx: 3.4, lz: 3, name: 'South Table Vault' }, { lx: 0, lz: 6.4, name: 'Bar Safe' },
];
// ~200 m from the gate: safety on the south road, Wren's office on the north waterfront.
const GOALS = { money: { x: 410, z: 480 }, 'bring-down': { x: 110, z: 520 } } as const;
type Side = keyof typeof GOALS;

interface Ped { model: CharacterModel; x: number; z: number; active: boolean }

export class Act3TideTurns implements System {
  static anchor = { x: GATE.x, z: GATE.z, r: 240 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private crates!: InstBatch;
  private vaultMeshes: THREE.Mesh[] = [];
  private vaultMats: THREE.MeshStandardMaterial[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: GATE.x, z: GATE.z, color: '#ffd23f', size: 10 };
  private step = 0; // 0 intro, 1 supplies ready, 2 vaults ready, 3 escort ready, 4 done
  private runs = 0;
  private talking = false;
  private disposed = false;
  private peds: Ped[] = [];
  private m = new THREE.Matrix4();
  private tmp = new THREE.Vector3();
  vars: Record<string, any> = {};
  private m1Active = false; private m1Idx = 0; private m1Left = 0;
  private m1Stalls: { x: number; z: number; label: string }[] = [];
  private m2Active = false; private m2Left = 0; private cracked = 0;
  private boatX = 320; private boatZ = 640; private prevX = NaN; private prevZ = NaN;
  private yaw = 0; private boatSeen = false;
  private m3Active = false; private m3Left = 0;
  private goal: { x: number; z: number } = { ...GOALS.money };

  constructor(private game: Game) {
    (game as any).act3TideTurns = this;
    this.group.name = 'act3-tide-turns';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildGate();
    this.ring = inst.add('ring', { x: GATE.x, y: 0.05, z: GATE.z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.crates = inst.batch('box', 2, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.6, 0.6), color: 0x9a6a2a });
    this.layoutCrates();
    const geo = new THREE.BoxGeometry(1.2, 0.9, 0.85);
    for (let i = 0; i < VAULTS.length; i++) {
      const m = mats.unique({ color: 0x8a6a2a, roughness: 0.45, metalness: 0.7, emissive: 0xffaa00, emissiveIntensity: 0 });
      this.vaultMats.push(m);
      const mesh = new THREE.Mesh(geo, m);
      mesh.castShadow = false; mesh.visible = false;
      this.group.add(mesh); this.vaultMeshes.push(mesh);
    }
    this.buildPool();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
    game.bus.on('playerDied', () => { if (!this.disposed) this.abort(); });
  }

  busy() { return this.talking || this.m1Active || this.m2Active || this.m3Active; }

  debug() {
    return { active: this.busy() || this.step > 0, visible: this.group.visible, step: this.step,
      side: this.vars.side ?? null, supplies: this.m1Active, delivered: this.m1Idx,
      vaults: this.m2Active, cracked: this.cracked, escort: this.m3Active,
      timeLeft: Math.ceil(this.m1Active ? this.m1Left : this.m2Active ? this.m2Left : this.m3Active ? this.m3Left : 0),
      peds: this.peds.filter((p) => p.active).length, boatSeen: this.boatSeen, runs: this.runs };
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.step = Math.max(0, Math.min(4, Number(s.step) || 0));
      this.runs = Math.max(0, Number(s.runs) || 0);
      if (this.vars.side === undefined && (s.side === 'money' || s.side === 'bring-down')) this.vars.side = s.side;
    } catch { /* first run */ }
  }
  private save() { try { localStorage.setItem(SAVE_KEY, JSON.stringify({ step: this.step, runs: this.runs, side: this.vars.side ?? null })); } catch { /* private */ } }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'act3-tide', name: 'CORVA', glyph: 'C', bg: '#7a1f3d',
      rows: () => [
        { t: 'The Tide Turns', s: this.step === 4 ? 'The bay chose a side' : this.step === 0 ? 'Corva at the festival gate on the pier' : `Step ${this.step}/3${this.vars.side ? ` - ${this.vars.side}` : ''}`, c: '#ffd23f' },
        { t: 'Festival gate', s: '262, 620 - follow the gold ring', act: () => { (this.game as any).waypoint = { x: GATE.x, z: GATE.z }; } },
      ],
    });
  }

  private paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  }
  private buildGate() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) =>
      parts.push(this.paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    for (const s of [-1, 1]) { box(GATE.x + s * 4, 2, GATE.z, 0.4, 4, 0.4, 0x6a4a2a); box(GATE.x + s * 4, 4.1, GATE.z, 0.6, 0.3, 0.6, 0xd8262c); }
    box(GATE.x, 4.4, GATE.z, 9, 0.4, 0.5, 0x1a6ac8); box(GATE.x, 3.8, GATE.z, 9, 0.3, 0.3, 0xffd76a);
    box(GATE.x - 2.5, 0.5, GATE.z + 2, 2, 1, 1.2, 0x7a5230); box(GATE.x + 2.5, 0.5, GATE.z + 2, 2, 1, 1.2, 0x2e5a8f);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'act3-festival-gate'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }
  private buildPool() {
    const defs: { female: boolean; kind: 'worker' | 'gang' | 'business' }[] = [
      { female: true, kind: 'business' }, { female: false, kind: 'gang' }, { female: true, kind: 'gang' }, { female: false, kind: 'worker' },
    ];
    defs.forEach((d, i) => {
      const model = new CharacterModel(MODELS[d.female ? 'woman' : 'man']);
      model.applyLook(randomLook(d.kind, d.female, () => 0.21 + i * 0.13));
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      model.object.visible = false;
      this.group.add(model.object);
      this.peds.push({ model, x: GATE.x, z: GATE.z, active: false });
    });
  }
  private layoutCrates() {
    for (let i = 0; i < 2; i++) {
      const show = this.m1Active ? i < 2 - this.m1Idx : this.step === 1;
      this.m.makeTranslation(GATE.x - 1 + i * 1.6, show ? 0.3 : -50, GATE.z + 2.4);
      this.crates.setMatrixAt(i, this.m);
    }
  }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private offer(id: string, x: number, z: number, r: number, label: string, act: () => void, hold?: number) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r, priority: 5, label, act, ...(hold ? { hold } : {}) });
  }
  private showPed(i: number, x: number, z: number) { const p = this.peds[i]; if (!p) return; p.active = true; p.x = x; p.z = z; p.model.object.visible = true; p.model.object.position.set(x, 0, z); }
  private hidePed(i: number) { const p = this.peds[i]; if (!p) return; p.active = false; p.model.object.visible = false; }
  private hideAllPeds() { for (let i = 0; i < this.peds.length; i++) this.hidePed(i); }
  private movePed(i: number, tx: number, tz: number, speed: number, dt: number) {
    const p = this.peds[i]; if (!p?.active) return;
    const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
    if (d > 0.05) { const s = Math.min(d, speed * dt); p.x += (dx / d) * s; p.z += (dz / d) * s; p.model.object.position.set(p.x, 0, p.z); p.model.object.rotation.y = Math.atan2(dx, dz); p.model.locomote(speed); }
    p.model.update(dt);
  }
  private readBoat() {
    const d = (this.game as any).casinoBoat?.debug?.();
    if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.z)) { this.boatSeen = false; return; }
    this.boatSeen = true;
    if (Number.isFinite(this.prevX)) { const dx = d.x - this.prevX, dz = d.z - this.prevZ; if (dx * dx + dz * dz > 0.0025) this.yaw = Math.atan2(dx, dz); }
    this.prevX = d.x; this.prevZ = d.z; this.boatX = d.x; this.boatZ = d.z;
  }
  private toWorld(lx: number, lz: number, out: THREE.Vector3) {
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    return out.set(this.boatX + s * lz + c * lx, DECK_Y, this.boatZ + c * lz - s * lx);
  }

  private async intro() {
    if (this.talking || this.step !== 0) return;
    this.talking = true;
    this.showPed(0, GATE.x + 1.2, GATE.z + 2.6);
    const fest = (this.game as any).winterFest?.debug?.();
    const pick = await (this.game as any).dialogue?.play([
      { who: 'corva', text: `Winter Festival${fest?.active ? ' - snow and all' : ''}, and Wren is skimming the stalls. Two supply runs, three vaults on the casino boat, one runner to move. Then the tide picks a side.` },
      { who: 'player', text: 'Which way do you want me, Corva?', choice: [{ label: `Take the money and run - ${PAY.heist} dollars`, value: 'money' }, { label: `Bring Wren down - ${PAY.score} dollars and a clean record`, value: 'bring-down' }] },
      { who: 'wren', text: 'Careful, kid. Corva pays in promises. I pay in cash - and I remember debts.' },
      { who: 'corva', text: 'Decide when it counts. The stalls first, then the boat. Go.' },
    ], { at: { x: GATE.x, y: 0, z: GATE.z }, lookAt: { x: GATE.x, y: 1, z: GATE.z + 4 } });
    this.talking = false;
    if (this.disposed) return;
    this.hidePed(0);
    if (pick === 'money' || pick === 'bring-down') {
      this.vars.side = pick as Side; this.step = 1; this.save();
      this.game.bus.emit('mission', { kind: 'start', id: 'act3-tide-turns', text: pick === 'money' ? 'Take the money and run' : 'Bring Wren down' });
      this.game.hud.toast(pick === 'money' ? 'SIDE: MONEY' : 'SIDE: BRING WREN DOWN', `Festival supplies first - ${PAY.gig} dollars`);
      (this.game as any).missions?.bark('corva', 'Supplies to two stalls, 150 seconds. Follow the gold blip.');
    } else this.game.hud.toast('NOT YET', 'Corva keeps the festival gate warm.');
    this.layoutCrates();
  }

  private startM1() {
    if (this.m1Active || this.step !== 1) return;
    this.m1Active = true; this.m1Idx = 0; this.m1Left = M1_T;
    const off = (this.runs * 2) % STALLS.length;
    this.m1Stalls = [STALLS[off], STALLS[(off + 2) % STALLS.length]];
    this.layoutCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'act3-supplies', text: 'Ferry 2 festival supplies to the stalls' });
    this.game.hud.toast('SUPPLIES RUN', `2 stalls, ${M1_T} seconds - follow the gold blip`);
  }
  private deliver() {
    if (!this.m1Active) return;
    this.m1Idx++; this.layoutCrates();
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    if (this.m1Idx >= 2) {
      this.m1Active = false;
      this.game.bus.emit('mission', { kind: 'pass', id: 'act3-supplies' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'Festival supplies run' });
      this.game.hud.toast('SUPPLIES DELIVERED', `+${PAY.gig} dollars - now the casino boat`);
      this.step = 2; this.runs++; this.save();
      (this.game as any).missions?.bark('corva', 'Stalls stocked. Board the casino boat and work the vaults.');
    } else this.game.hud.toast(`SUPPLY DELIVERED ${this.m1Idx}/2`, `Next: ${this.m1Stalls[this.m1Idx].label}`);
  }
  private failM1(why: string) { if (!this.m1Active) return; this.m1Active = false; this.game.bus.emit('mission', { kind: 'fail', id: 'act3-supplies' }); this.game.hud.toast('SUPPLIES LOST', why); this.layoutCrates(); }

  private startM2() {
    if (this.m2Active || this.step !== 2 || !this.boatSeen) return;
    this.m2Active = true; this.m2Left = M2_T; this.cracked = 0;
    for (let i = 0; i < this.vaultMeshes.length; i++) { this.vaultMeshes[i].visible = true; this.vaultMats[i].color.setHex(0x8a6a2a); this.vaultMats[i].emissiveIntensity = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'act3-vaults', text: 'Crack 3 vaults on the casino boat' });
    this.game.hud.toast('BOARD THE CASINO BOAT', `3 vaults, ${M2_T} seconds - hold to work each vault`);
  }
  private crack(i: number) {
    if (!this.m2Active || i !== this.cracked) return;
    this.cracked++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    this.vaultMats[i].color.setHex(0x3cdc5a); this.vaultMats[i].emissive.setHex(0x3cdc5a); this.vaultMats[i].emissiveIntensity = 0.9;
    this.game.bus.emit('toast', { big: `VAULT ${i + 1}/3 CRACKED`, small: this.cracked >= 3 ? 'Strongbox empty - back to Corva' : `Next: ${VAULTS[this.cracked].name}` });
    if (this.cracked >= 3) {
      this.m2Active = false;
      this.game.bus.emit('mission', { kind: 'pass', id: 'act3-vaults' });
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'Casino boat vaults' });
      this.game.hud.toast('VAULTS CRACKED', `+${PAY.score} dollars - now move the runner`);
      this.step = 3; this.save();
      (this.game as any).missions?.bark('corva', 'Vaults done. Escort my runner - 200 metres, do not lose them.');
    }
  }
  private endM2(ok: boolean, why: string) {
    if (!this.m2Active) return; this.m2Active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'act3-vaults' });
    if (!ok) this.game.hud.toast('VAULT RUN FAILED', why);
    for (const m of this.vaultMeshes) m.visible = false;
    this.setHud('');
  }

  private startM3() {
    if (this.m3Active || this.step !== 3) return;
    this.m3Active = true; this.m3Left = M3_T;
    this.goal = { ...GOALS[(this.vars.side === 'bring-down' ? 'bring-down' : 'money') as Side] };
    this.showPed(1, GATE.x - 1, GATE.z - 3); this.showPed(2, GATE.x - 3, GATE.z - 5); this.showPed(3, GATE.x + 1, GATE.z - 5);
    this.game.bus.emit('mission', { kind: 'start', id: 'act3-escort', text: this.vars.side === 'bring-down' ? 'Escort the witness to Wren office' : 'Escort the runner to safety' });
    this.game.hud.toast('ESCORT THE RUNNER', `${this.vars.side === 'bring-down' ? 'Wren office' : 'Safety'} - 200 m in ${M3_T} s, stay within 22 m`);
  }
  private endM3(ok: boolean, why: string) {
    if (!this.m3Active) return; this.m3Active = false;
    this.hidePed(1); this.hidePed(2); this.hidePed(3);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'act3-escort' });
    if (!ok) { this.game.hud.toast('RUNNER LOST', why); return; }
    if (this.vars.side === 'bring-down') {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'Brought Wren down' });
      this.game.wanted.addHeat(-100);
      this.game.hud.toast('WREN BROUGHT DOWN', `+${PAY.score} dollars - one star cleared`);
      (this.game as any).missions?.bark('corva', 'Witness delivered. Wren owes the city an explanation.');
    } else {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'Tide Turns - ran with the money' });
      this.game.hud.toast('THE TIDE TURNS', `+${PAY.heist} dollars - runner safe, Corva paid in full`);
      (this.game as any).missions?.bark('corva', 'Clean. Fast. The bay remembers who runs with the money.');
    }
    this.step = 4; this.runs++; this.save();
    this.game.bus.emit('mission', { kind: 'pass', id: 'act3-tide-turns' });
    this.game.hud.toast('ACT 3 COMPLETE', `Side: ${this.vars.side ?? 'money'}`);
  }
  private abort() {
    if (this.m1Active) this.failM1('You went down.');
    if (this.m2Active) this.endM2(false, 'You went down on deck.');
    if (this.m3Active) this.endM3(false, 'You went down.');
    this.talking = false; this.hidePed(0);
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    this.readBoat();
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - GATE.x, cam.z - GATE.z) > 320 && Math.hypot(cam.x - this.boatX, cam.z - this.boatZ) > 320;
    this.group.visible = !camFar || this.busy();
    if (camFar && !this.busy()) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead && !this.talking;

    if (this.step === 0 && onFoot && this.dist(GATE.x, GATE.z) < 5) this.offer('act3-intro', GATE.x, GATE.z, 5, 'Take Corva call', () => { void this.intro(); });
    else if (this.step === 1 && !this.m1Active && onFoot && this.dist(GATE.x, GATE.z) < 5) this.offer('act3-supplies-start', GATE.x, GATE.z, 5, `Ferry festival supplies - ${PAY.gig} dollars`, () => this.startM1());
    else if (this.step === 3 && !this.m3Active && onFoot && this.dist(GATE.x, GATE.z) < 5) this.offer('act3-escort-start', GATE.x, GATE.z, 5, `Escort the runner - ${this.vars.side === 'bring-down' ? PAY.score : PAY.heist} dollars`, () => this.startM3());
    if (this.step === 2 && !this.m2Active && onFoot && this.boatSeen && Math.hypot(p.x - this.boatX, p.z - this.boatZ) < 28)
      this.offer('act3-vaults-start', this.boatX, this.boatZ, 28, `Board the casino boat - crack 3 vaults - ${PAY.score} dollars`, () => this.startM2());
    if (!this.busy() && this.step < 4) this.ring.set(GATE.x, 0.05, GATE.z, 2.4 + Math.sin(this.game.time * 3) * 0.2);

    if (this.m1Active) {
      if (!this.talking) this.m1Left -= dt;
      const a = this.m1Stalls[this.m1Idx];
      if (a) {
        this.blip.x = a.x; this.blip.z = a.z; this.game.frameBlips.push(this.blip);
        if (onFoot && this.dist(a.x, a.z) < 5) this.offer('act3-deliver', a.x, a.z, 5, `Deliver supply ${this.m1Idx + 1}/2 - ${a.label}`, () => this.deliver());
      }
      if (this.m1Left <= 0) { this.failM1('Time ran out - the stalls closed their shutters.'); return; }
      this.setHud(`SUPPLIES ${this.m1Idx}/2 - ${a ? a.label : ''} - ${Math.ceil(this.m1Left)}s`);
      return;
    }
    if (this.m2Active) {
      if (!this.talking) this.m2Left -= dt;
      if (this.m2Left <= 0) { this.endM2(false, 'The boat sailed on without you.'); return; }
      for (let i = 0; i < VAULTS.length; i++) {
        const v = VAULTS[i];
        this.toWorld(v.lx, v.lz, this.tmp);
        const mesh = this.vaultMeshes[i];
        mesh.position.set(this.tmp.x, this.tmp.y + 0.45, this.tmp.z);
        mesh.rotation.y = this.yaw;
        if (i === this.cracked) {
          this.vaultMats[i].emissiveIntensity = 0.7 + Math.sin(this.game.time * 5) * 0.4;
          this.blip.x = this.tmp.x; this.blip.z = this.tmp.z; this.game.frameBlips.push(this.blip);
          if (onFoot) this.offer('act3-vault', this.tmp.x, this.tmp.z, 4, `Work ${v.name} (${i + 1}/3)`, () => this.crack(this.cracked), WORK_S);
        }
      }
      this.setHud(`CASINO BOAT VAULTS ${this.cracked}/3 - ${Math.ceil(this.m2Left)}s - next: ${VAULTS[this.cracked]?.name ?? 'done'}`);
      return;
    }
    if (this.m3Active) {
      if (!this.talking) this.m3Left -= dt;
      const runner = this.peds[1];
      if (runner?.active) {
        this.blip.x = runner.x; this.blip.z = runner.z; this.game.frameBlips.push(this.blip);
        const pd = Math.hypot(p.x - runner.x, p.z - runner.z);
        const gd = Math.hypot(this.goal.x - runner.x, this.goal.z - runner.z);
        if (gd < 6) { this.endM3(true, ''); return; }
        if (pd < 22) this.movePed(1, this.goal.x, this.goal.z, 3.4, dt);
        else this.movePed(1, runner.x, runner.z, 0, dt);
        this.movePed(2, runner.x - 1.5, runner.z - 1.5, 3.4, dt);
        this.movePed(3, runner.x + 1.5, runner.z - 1.5, 3.4, dt);
        this.setHud(`ESCORT ${Math.ceil(this.m3Left)}s - ${Math.round(gd)} m to ${this.vars.side === 'bring-down' ? 'Wren office' : 'safety'} - ${pd < 22 ? 'runner moving' : 'get close!'}`);
      }
      if (this.m3Left <= 0) this.endM3(false, 'Time ran out - the runner vanished into the crowd.');
      return;
    }
    this.setHud(this.step === 4 ? `TIDE TURNS PLAYED - side: ${this.vars.side ?? 'money'}` : this.step === 2 ? 'CASINO BOAT - start the vault run at the gangway' : this.step === 1 ? 'SUPPLIES - start at the festival gate' : this.step === 3 ? 'ESCORT - start at the festival gate' : 'CORVA is waiting at the festival gate on the pier');
  }

  dispose() {
    this.disposed = true;
    this.abort();
    this.hideAllPeds();
    this.ring?.remove();
    this.crates?.dispose();
    for (const m of this.vaultMeshes) m.visible = false;
    this.vaultMats.forEach((m) => m.dispose());
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).act3TideTurns;
  }
}
