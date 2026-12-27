import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -41, CZ = -232; // start bay / neon, 14 m off the road centre at z = -246
const NEAR = 300;
const RUN_S = 240;
const SWAP_COST = 75;
const CHAT_EVERY = 30;
const SIGHT_RANGE = 45;
const BAYS = [
  { x: -69, z: CZ }, { x: -41, z: CZ }, { x: -13, z: CZ }, { x: 13, z: CZ },
];
const PAINTS: { name: string; hex: number }[] = [
  { name: 'red', hex: 0xd8121f }, { name: 'blue', hex: 0x2a6fd8 }, { name: 'green', hex: 0x2fbf71 },
  { name: 'gold', hex: 0xffd23f }, { name: 'violet', hex: 0x8a4fd8 }, { name: 'orange', hex: 0xff7a1a },
  { name: 'teal', hex: 0x1fb8c9 }, { name: 'pink', hex: 0xf15bb5 },
];

export class PhantomWitness implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private rings: InstBatch | null = null;
  private witness: CharacterModel | null = null;
  private cars: Vehicle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff5ad0', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private starting = false;
  private running = false;
  private timeLeft = 0;
  private bay = 0;
  private done = 0;
  private remembered = -1; // palette index the witness last described
  private chatT = CHAT_EVERY;
  private sightCd = 0;
  private tickAcc = 0;
  private wx = CX + 3;
  private wz = CZ + 3;
  private ringState = -1;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).phantomWitness = this;
    this.group.name = 'phantom-witness';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'WITNESS', color: 0xff5ad0 });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 3 });
    props.add(this.group, 'lamp', { x: CX + 6, z: CZ + 3 });
    props.add(this.group, 'sign', { x: CX, z: CZ + 5, text: 'SWAP\nBAYS', color: 0xff5ad0 });
    for (let i = 0; i < BAYS.length; i++) {
      props.add(this.group, 'barrier', { x: BAYS[i].x, z: BAYS[i].z - 3, rotY: 0.08, color: 0xff5ad0 });
      props.add(this.group, 'barrier', { x: BAYS[i].x, z: BAYS[i].z + 3, rotY: -0.06, color: 0xff5ad0 });
      props.add(this.group, 'lamp', { x: BAYS[i].x, z: BAYS[i].z + 6 });
    }
    this.rings = inst.batch('ring', BAYS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2) });
    this.paintRings();
    this.makeWitness();
  }

  private makeWitness() {
    try {
      const m = new CharacterModel(MODELS.woman ?? MODELS.man);
      m.applyLook(randomLook('casual', true, () => 0.31));
      m.object.position.set(this.wx, 0, this.wz);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.witness = m;
    } catch { this.witness = null; }
  }

  private paintRings() {
    if (!this.rings) return;
    for (let i = 0; i < BAYS.length; i++) {
      this._m.makeTranslation(BAYS[i].x, 0.06, BAYS[i].z);
      this.rings.setMatrixAt(i, this._m);
      const col = i < this.done ? 0x3cdc5a : i === this.bay && this.running ? 0xffd23f : 0xff5ad0;
      this.rings.setColorAt(i, this._c.setHex(col));
    }
    this.ringState = this.done * 10 + this.bay + (this.running ? 100 : 0);
  }

  private colourIndex(v: Vehicle | null): number {
    if (!v || v.destroyed) return -1;
    let hex = 0;
    try { hex = v.bodyMat?.color?.getHex?.() ?? 0; } catch { hex = 0; }
    let best = -1, bd = Infinity;
    for (let i = 0; i < PAINTS.length; i++) {
      const d = Math.abs((hex >> 16 & 255) - (PAINTS[i].hex >> 16 & 255)) + Math.abs((hex >> 8 & 255) - (PAINTS[i].hex >> 8 & 255)) + Math.abs((hex & 255) - (PAINTS[i].hex & 255));
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  private pickPaint(exclude: number): number {
    const pool = PAINTS.map((_, i) => i).filter((i) => i !== exclude);
    return PAINTS[pool[Math.floor(Math.random() * pool.length)] ?? 0].hex;
  }

  private respray(v: Vehicle): number {
    const cur = this.colourIndex(v);
    const hex = this.pickPaint(cur);
    let done = false;
    const shop = this.game.feature('ModShop') as any;
    if (shop && typeof shop.respray === 'function') {
      try { shop.respray(v, hex); done = true; } catch { done = false; }
    }
    if (!done && !v.spec.fixedPaint) { try { v.bodyMat.color.setHex(hex); } catch { /* paint swapped mid-load */ } }
    return this.colourIndex(v);
  }

  private spawnSwapCars() {
    const spawn = this.game.spawnVehicle.bind(this.game);
    const spots: { x: number; kind: string; hex: number }[] = [
      { x: BAYS[0].x, kind: 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports', hex: PAINTS[1].hex },
      { x: BAYS[1].x, kind: 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan', hex: PAINTS[4].hex },
    ];
    for (const s of spots) {
      if (this.cars.length >= 2) break;
      try {
        const v = spawn(s.kind, new THREE.Vector3(s.x, 0.9, CZ - 1), Math.PI / 2, s.hex);
        v.input.handbrake = true;
        this.cars.push(v);
      } catch { /* no spawn: respray the player's own car */ }
    }
  }

  private async startRun(force = false) {
    if (this.running || this.starting || this.game.dead) return;
    if (!force && !this.openHours()) { this.game.hud.toast('PHANTOM WITNESS', 'Open 18:00-23:00'); return; }
    this.starting = true;
    try {
      const dlg = (this.game as any).dialogue;
      if (dlg && typeof dlg.play === 'function') {
        const pick = await dlg.play([
          { who: 'Witness', text: `I only remember one thing: a ${PAINTS[Math.max(0, this.colourIndex(this.game.player.vehicle))]?.name ?? 'red'} car. Change it before I tell the next stranger.` },
          { who: 'player', text: 'What is in it for me?', choice: [{ label: 'Take the swap run', value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (pick !== 'yes' || this.disposed) { this.starting = false; return; }
      }
    } catch { /* dialogue optional */ }
    this.starting = false;
    if (this.disposed || this.running) return;
    this.running = true;
    this.timeLeft = RUN_S;
    this.bay = 0; this.done = 0;
    this.remembered = this.colourIndex(this.game.player.vehicle);
    if (this.remembered < 0) this.remembered = 0;
    this.chatT = CHAT_EVERY; this.sightCd = 0; this.tickAcc = 0;
    this.spawnSwapCars();
    this.paintRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'phantom-witness', text: 'Respray at all 4 bays - keep the description wrong' });
    this.game.hud.toast('PHANTOM WITNESS', `Witness remembers ${PAINTS[this.remembered].name} - swap before the next chat`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  start() { void this.startRun(true); }

  private doSwap() {
    if (!this.running) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) { this.game.hud.toast('NEED A CAR', 'Drive to a swap bay in a car'); return; }
    if (this.game.player.cash < SWAP_COST) { this.game.hud.toast('NOT ENOUGH CASH', `${SWAP_COST} dollars needed`); return; }
    this.game.bus.emit('cash', { amount: -SWAP_COST, reason: 'witness swap respray' });
    const before = this.colourIndex(v);
    const after = this.respray(v);
    this.done++; this.bay++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'clean witness swap' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'phantom-witness' });
    this.game.hud.toast(`SWAP ${this.done}/4`, `${before >= 0 ? PAINTS[before].name : 'old'} to ${after >= 0 ? PAINTS[after].name : 'new'} - +${PAY.job} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: v.position });
    if (this.done >= BAYS.length) this.finishRun(true);
    else this.paintRings();
  }

  private witnessChat() {
    const v = this.game.player.vehicle;
    const idx = this.colourIndex(v);
    if (idx >= 0) this.remembered = idx;
    this.wx = CX - 12 + Math.random() * 24;
    this.wz = CZ + 2 + Math.random() * 4;
    if (this.witness) { this.witness.object.position.set(this.wx, 0, this.wz); this.witness.object.rotation.y = Math.random() < 0.5 ? 0 : Math.PI; }
    this.game.hud.toast('WITNESS CHATS', `Told a stranger: ${PAINTS[this.remembered].name} car - respray!`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.wx, 1, this.wz) });
  }

  private memoryTick() {
    if (!this.running) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    const dx = v.position.x - this.wx, dz = v.position.z - this.wz;
    if (dx * dx + dz * dz > SIGHT_RANGE * SIGHT_RANGE) return;
    if (this.colourIndex(v) !== this.remembered || this.remembered < 0) return;
    if (this.sightCd > 0) return;
    this.sightCd = 6;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat?.(25); } catch { /* wanted optional */ }
    this.game.hud.toast('SIGHTED!', 'Remembered colour - minus 10 seconds, plus heat');
    if (this.timeLeft <= 0) this.finishRun(false);
  }

  private finishRun(win: boolean) {
    if (!this.running) return;
    this.running = false;
    this.clearCars();
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'phantom witness gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'phantom-witness' });
      this.game.hud.toast('PHANTOM WITNESS!', `All 4 swaps - gig banked: +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'phantom-witness' });
      this.game.hud.toast('TIME UP', `${this.done} of 4 swaps banked`);
    }
    this.paintRings();
    this.setHud('');
  }

  stop() { this.finishRun(false); }
  busy(): boolean { return this.running; }

  private clearCars() {
    for (const c of this.cars) {
      if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    }
    this.cars.length = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    if (this.witness && dx * dx + dz * dz < 120 * 120) { try { this.witness.update(d); } catch { /* model not ready */ } }
    if (!this.running) {
      const atStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
      this.setHud(atStart && this.openHours() ? `PHANTOM WITNESS - open 18:00-23:00 - ${SWAP_COST} dollars a swap` : '');
      if (atStart && this.openHours() && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'phantom-witness-start', x: CX, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
          label: `Start PHANTOM WITNESS - 4 swaps, gig ${PAY.gig} dollars`,
          act: () => void this.startRun(),
        });
      }
      if (this.openHours()) { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finishRun(false); return; }
    this.sightCd = Math.max(0, this.sightCd - d);
    this.chatT -= d;
    if (this.chatT <= 0) { this.chatT = CHAT_EVERY; this.witnessChat(); }
    this.tickAcc += d;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.memoryTick(); }
    const b = BAYS[this.bay];
    if (b) {
      this.blip.x = b.x; this.blip.z = b.z; this.game.frameBlips.push(this.blip);
      if (!this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'phantom-witness-swap', x: b.x, y: 1, z: b.z, r: 8, priority: 4, vehicleOk: true,
          label: `Swap respray - ${SWAP_COST} dollars - bay ${this.done + 1} of 4`,
          act: () => this.doSwap(),
        });
      }
    }
    const mem = this.remembered >= 0 ? PAINTS[this.remembered].name : 'none';
    if (!this.game.player.vehicle) this.setHud(`WITNESS ${this.done}/4 - get a car and drive it into the bay - ${Math.ceil(this.timeLeft)}s`);
    else this.setHud(`WITNESS ${this.done}/4 - drive to the next bay and respray - ${mem} remembered - ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, bay: this.bay, done: this.done, timeLeft: Math.ceil(this.timeLeft), remembered: this.remembered >= 0 ? PAINTS[this.remembered].name : 'none' };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearCars();
    this.rings?.dispose(); this.rings = null;
    if (this.witness) { this.group.remove(this.witness.object); this.witness = null; }
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).phantomWitness;
  }
}
