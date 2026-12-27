/**
 * S1801 - Wedding Cake Heist. Every tier makes you slower: each cake tier you
 * pick up cuts your on-foot speed by 15% and adds to the wobble, so hauling
 * all three at once is fastest only if you never topple. One offer at the
 * reception desk (east of the x=410 road, 11 m off the z=0 road, 18:00-22:00) starts a
 * 4-minute heist over 3 cake tiers and a blipped getaway car. Loading all
 * three tiers pays PAY.heist; a wobble drops a tier (-10 s, +15 heat).
 * Guests are local CharacterModels (<= 6), tiers are one SharedInst batch,
 * one blip, balance checked at 10 Hz only while carrying.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 440, CZ = 11;
const FAR_M = 300;
const HEIST_S = 240, PENALTY_S = 10, DROP_HEAT = 15;
const DESK = { x: 428, z: 11 };
const CAR_POS = { x: 468, z: 13 };
const TIER_POS: { x: number; z: number }[] = [
  { x: 430, z: 9.5 }, { x: 440, z: 9.5 }, { x: 450, z: 9.5 },
];
const TIER_SIZE = [0.95, 0.72, 0.5];
const TIER_COL: number[] = [0xf5f0e6, 0xf2a0b5, 0xffd76a];
const _c = new THREE.Color();
const _sv = new THREE.Vector3();

type TierState = 'table' | 'carried' | 'loaded';
interface Guest { model: CharacterModel; x: number; z: number; a: number; b: number; dir: number; speed: number }

export class WeddingCakeHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private guests: Guest[] = [];
  private tiers: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private carryRing: InstHandle | null = null;
  private carryGroup = new THREE.Group();
  private carryParts: THREE.Mesh[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9ec6', size: 9 };
  private phase: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private tierState: TierState[] = ['table', 'table', 'table'];
  private carried: number[] = [];   // tier indices, last picked last
  private loaded = 0;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private lean = 0; private leanV = 0; private balAcc = 0;
  private wasDriving = false;
  private visible = false;
  private disposed = false;
  private _m = new THREE.Matrix4();
  private onDied = () => { if (!this.disposed && this.phase === 'active') this.endHeist(false, 'You went down on the street'); };

  constructor(private game: Game) {
    (game as any).weddingCakeHeist = this;
    this.group.name = 'wedding-cake-heist';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'desk', { x: DESK.x, z: DESK.z, rotY: 0.25, text: 'CAKE HEIST' });
    props.add(this.group, 'stage', { x: 462, z: 14, rotY: -Math.PI / 2, text: 'WEDDING' });
    props.add(this.group, 'tent', { x: 440, z: 11, rotY: Math.PI, color: 0xf2a0b5 });
    props.add(this.group, 'neon', { x: 448, y: 4.2, z: 11.2, rotY: Math.PI, text: 'CAKE', color: 0xff9ec6 });
    props.add(this.group, 'stall', { x: 434, z: 12.5, rotY: 0.15, text: 'CAKE TABLE', color: 0xf2a0b5 });
    props.add(this.group, 'lamp', { x: 456, z: 13 });
    props.add(this.group, 'crates', { x: 422, z: 13.5, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: 474, z: 13, rotY: -0.3 });
    this.startRing = inst.add('ring', { x: DESK.x, y: 0.06, z: DESK.z, scale: 2.6, color: 0xff9ec6, owner: this.group });
    this.carryRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2, color: 0xffd76a, owner: this.group });
    this.carryRing.setVisible(false);
    this.tiers = inst.batch('box', TIER_POS.length, { owner: this.group, color: 0xffffff });
    this.tiers.visible = false;
    this.refreshTiers();
    // carried cake stack: three cylinders, shown one per tier held
    const carryCols = [0xf5f0e6, 0xf2a0b5, 0xffd76a];
    for (let i = 0; i < 3; i++) {
      const geo = new THREE.CylinderGeometry(TIER_SIZE[i] * 0.42, TIER_SIZE[i] * 0.46, 0.22, 14);
      const mesh = new THREE.Mesh(geo, mats.std({ color: carryCols[i], roughness: 0.55 }));
      mesh.castShadow = false;
      mesh.position.y = 0.15 + i * 0.24;
      mesh.visible = false;
      this.carryParts.push(mesh);
      this.carryGroup.add(mesh);
    }
    this.carryGroup.visible = false;
    this.game.gfx.scene.add(this.carryGroup);
    // wedding guests: city peds exist -> 4 locals, else 6 locals (still <= 6)
    const hasPeds = Array.isArray((game as any).pedestrians?.peds);
    const guestCount = hasPeds ? 4 : 6;
    for (let i = 0; i < guestCount; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'business' : 'casual', i % 2 === 1, () => 0.25 + i * 0.11));
      const a = 428 + i * 7, b = a + 5;
      const g: Guest = { model: m, x: a + (i % 2 ? 2 : 0), z: 12.8, a, b, dir: i % 2 ? 1 : -1, speed: 0.8 + i * 0.12 };
      m.object.position.set(g.x, 0, g.z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.guests.push(g);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd3e6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', this.onDied);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'cakeheist', name: 'CAKE HEIST', glyph: 'C', bg: '#5c1f38',
        rows: () => [
          { t: 'Wedding Cake Heist', s: this.phase === 'active' ? `Carried ${this.carried.length} / loaded ${this.loaded} - ${Math.max(0, Math.ceil(this.timeLeft))}s` : this.openHours() ? '18:00-22:00 - grab the tiers, load the car' : 'Closed - 18:00-22:00', c: '#ff9ec6' },
          { t: 'Start the heist', s: `${PAY.heist} dollars for all 3 tiers`, act: () => this.startHeist() },
        ],
      });
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 22; }
  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* wanted optional */ }
  }
  private slowFactor(): number { return Math.pow(0.85, this.carried.length); }

  private refreshTiers() {
    if (!this.tiers) return;
    for (let i = 0; i < TIER_POS.length; i++) {
      if (this.tierState[i] === 'table') {
        this._m.makeTranslation(TIER_POS[i].x, 0.35, TIER_POS[i].z);
        this._m.scale(_sv.set(TIER_SIZE[i], 0.55, TIER_SIZE[i]));
      } else {
        this._m.makeScale(0.001, 0.001, 0.001);
      }
      this.tiers.setMatrixAt(i, this._m);
      this.tiers.setColorAt(i, _c.setHex(TIER_COL[i]));
    }
  }

  private refreshCarry() {
    for (let i = 0; i < this.carryParts.length; i++) this.carryParts[i].visible = i < this.carried.length;
    this.carryGroup.visible = this.carried.length > 0;
  }

  private startHeist() {
    if (this.phase !== 'idle' || !this.openHours() || this.game.dead || this.game.player.vehicle) return;
    this.phase = 'active';
    this.timeLeft = HEIST_S;
    this.tierState = ['table', 'table', 'table'];
    this.carried = []; this.loaded = 0;
    this.lean = 0; this.leanV = 0; this.balAcc = 0;
    if (!this.car || this.car.destroyed) {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_POS.x, 0.9, CAR_POS.z), Math.PI / 2, 0xff9ec6);
      if (this.car) this.car.input.handbrake = true;
    }
    this.tiers!.visible = true;
    this.refreshTiers(); this.refreshCarry();
    this.game.bus.emit('mission', { kind: 'start', id: 'wedding-cake-heist', text: 'Steal 3 cake tiers and load the getaway car' });
    this.game.bus.emit('crime', { kind: 'wedding-cake-heist', heat: 40, position: new THREE.Vector3(CX, 0, CZ) });
    this.game.hud.toast('WEDDING CAKE HEIST', 'Grab tiers - each one makes you slower and wobblier');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(DESK.x, 1, DESK.z) });
  }

  private pickup(i: number) {
    if (this.phase !== 'active' || this.tierState[i] !== 'table' || this.game.dead || this.game.player.vehicle) return;
    this.tierState[i] = 'carried';
    this.carried.push(i);
    this.refreshTiers(); this.refreshCarry();
    this.game.hud.toast('TIER STACKED', `${this.carried.length} carried - ${Math.round((1 - this.slowFactor()) * 100)}% slower, balance getting worse`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(TIER_POS[i].x, 1, TIER_POS[i].z) });
  }

  private loadCar() {
    if (this.phase !== 'active' || this.carried.length === 0 || this.game.dead || this.game.player.vehicle) return;
    for (const i of this.carried) this.tierState[i] = 'loaded';
    this.loaded += this.carried.length;
    this.carried = [];
    this.lean = 0; this.leanV = 0;
    this.refreshTiers(); this.refreshCarry();
    this.game.hud.toast('LOADED INTO CAR', `${this.loaded} of 3 tiers in the getaway car`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CAR_POS.x, 1, CAR_POS.z) });
    if (this.loaded >= 3) this.endHeist(true);
  }

  private dropTier() {
    if (this.carried.length === 0) return;
    const i = this.carried.pop()!;
    this.tierState[i] = 'table';
    this.timeLeft -= PENALTY_S;
    this.addHeat(DROP_HEAT);
    this.lean = 0; this.leanV = 0;
    this.refreshTiers(); this.refreshCarry();
    this.game.hud.toast('TIER DROPPED!', 'Cake on the floor - 10 s gone, heat up');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.game.player.position.x, 1, this.game.player.position.z) });
    if (this.timeLeft <= 0) this.endHeist(false, 'Out of time on the sidewalk');
  }

  private endHeist(win: boolean, why = '') {
    if (this.phase !== 'active') return;
    this.phase = 'idle';
    this.carried = []; this.loaded = 0; this.lean = 0; this.leanV = 0;
    this.tiers!.visible = false;
    this.carryRing?.setVisible(false);
    this.refreshCarry();
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      this.game.removeVehicle(this.car);
    }
    this.car = null;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'wedding cake heist banked' });
      this.addHeat(60);
      this.game.bus.emit('mission', { kind: 'pass', id: 'wedding-cake-heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - all 3 tiers loaded`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wedding-cake-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time on the sidewalk');
    }
  }

  private stepBalance(d: number) {
    this.balAcc += d;
    if (this.balAcc < 0.1) return;              // 10 Hz only, and only while carrying
    const tick = this.balAcc; this.balAcc = 0;
    if (this.phase !== 'active' || this.carried.length === 0 || this.game.dead || this.game.player.vehicle) return;
    const n = this.carried.length;
    const axis = (this.game as any).input?.axis('KeyA', 'KeyD') ?? 0;   // steer back against the lean
    this.leanV += (this.lean * (2.2 + 0.6 * n) + Math.sin(this.game.time * 1.7 + n) * (0.35 + 0.25 * n) + axis * 2.6 - this.leanV * 1.2) * tick;
    this.lean += this.leanV * tick;
    if (Math.abs(this.lean) >= 1) this.dropTier();
  }

  private moveGuests(d: number, camNear: boolean) {
    for (const g of this.guests) {
      g.x += g.dir * g.speed * d;
      if (g.x > g.b) { g.x = g.b; g.dir = -1; } else if (g.x < g.a) { g.x = g.a; g.dir = 1; }
      g.model.object.position.set(g.x, 0, g.z);
      g.model.object.rotation.y = g.dir > 0 ? 0 : Math.PI;
      if (camNear) { g.model.locomote(g.speed); g.model.update(d); }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist <= FAR_M;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const open = this.openHours();
    const p = this.game.player.position;
    const driving = !!this.game.player.vehicle;
    // jumping in a car with a stack in hand drops the whole stack
    if (this.phase === 'active' && driving && !this.wasDriving && this.carried.length > 0) {
      this.game.hud.toast('STACK DROPPED!', 'You left the cake on the sidewalk');
      while (this.carried.length > 0) this.dropTier();
      if (this.phase !== 'active') { this.wasDriving = driving; return; }
    }
    this.wasDriving = driving;
    // load weight: damp the velocity Player.fixedUpdate just built, in proportion to the load
    if (this.phase === 'active' && this.carried.length > 0 && !driving && !this.game.dead) {
      const k = 14 * (1 / this.slowFactor() - 1);
      const s = Math.exp(-k * d);
      this.game.player.velocity.x *= s;
      this.game.player.velocity.z *= s;
    }
    this.moveGuests(d, camDist < 160);
    this.startRing?.setVisible(this.phase === 'idle' && open && camDist < 90);
    if (this.phase === 'idle') {
      this.carryRing?.setVisible(false);
      if (open && !driving && !this.game.dead && Math.hypot(p.x - DESK.x, p.z - DESK.z) < 4) {
        (this.game as any).interact?.offer({
          id: 'cake-heist-start', x: DESK.x, y: 1, z: DESK.z, r: 4, priority: 5,
          label: `Start Wedding Cake Heist - 3 tiers, ${PAY.heist} dollars`,
          act: () => this.startHeist(),
        });
      }
      this.setHud(camDist < 90 ? (open ? 'WEDDING CAKE HEIST - 18:00-22:00, grab the tiers' : 'WEDDING CAKE HEIST - closed until 18:00') : '');
      return;
    }
    // active heist
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endHeist(false); return; }
    this.stepBalance(d);
    if (this.phase !== 'active') return;
    // carried stack follows the player, tilted by the lean
    if (this.carried.length > 0) {
      this.carryGroup.position.set(p.x, p.y + 1.15, p.z);
      this.carryGroup.rotation.z = -this.lean * 0.55;
      this.carryGroup.rotation.x = this.lean * 0.25;
      this.carryRing?.set(p.x, 0.08, p.z, 1.6 + Math.abs(this.lean) * 0.7);
      this.carryRing?.setColor(Math.abs(this.lean) > 0.7 ? 0xff5544 : 0xffd76a);
      this.carryRing?.setVisible(true);
    } else this.carryRing?.setVisible(false);
    // offers: pick up a tier on the table, load the stack into the car
    let best = -1; let bestD = Infinity;
    for (let i = 0; i < TIER_POS.length; i++) {
      if (this.tierState[i] !== 'table') continue;
      const dd = (p.x - TIER_POS[i].x) ** 2 + (p.z - TIER_POS[i].z) ** 2;
      if (dd < bestD) { bestD = dd; best = i; }
      if (!driving && !this.game.dead && dd < 12.25) {
        const idx = i;
        (this.game as any).interact?.offer({
          id: `cake-tier-${idx}`, x: TIER_POS[idx].x, y: 1, z: TIER_POS[idx].z, r: 3.5, priority: 6,
          label: this.carried.length === 0 ? `Lift tier ${idx + 1} of 3` : `Stack tier ${idx + 1} - ${this.carried.length + 1} carried, slower`,
          act: () => this.pickup(idx),
        });
      }
    }
    const carD = (p.x - CAR_POS.x) ** 2 + (p.z - CAR_POS.z) ** 2;
    if (this.carried.length > 0 && !driving && !this.game.dead && carD < 20.25) {
      (this.game as any).interact?.offer({
        id: 'cake-load-car', x: CAR_POS.x, y: 1, z: CAR_POS.z, r: 4.5, priority: 6,
        label: `Load ${this.carried.length} tier${this.carried.length > 1 ? 's' : ''} into the car`,
        act: () => this.loadCar(),
      });
    }
    // one blip: the car while carrying, else the nearest table tier
    if (this.carried.length > 0) { this.blip.x = CAR_POS.x; this.blip.z = CAR_POS.z; }
    else if (best >= 0) { this.blip.x = TIER_POS[best].x; this.blip.z = TIER_POS[best].z; }
    else { this.blip.x = CAR_POS.x; this.blip.z = CAR_POS.z; }
    this.game.frameBlips.push(this.blip);
    const bal = this.carried.length > 0 ? ` lean ${Math.round(Math.abs(this.lean) * 100)}%` : '';
    this.setHud(`CAKE ${this.loaded}/3 loaded ${this.carried.length} carried - ${Math.max(0, Math.ceil(this.timeLeft))}s${bal}`);
  }

  busy(): boolean { return this.phase === 'active'; }
  debug() {
    return { active: this.phase === 'active', phase: this.phase, visible: this.visible, carried: this.carried.length, loaded: this.loaded, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), lean: this.lean, open: this.openHours() };
  }
  stop() { if (this.phase === 'active') this.endHeist(false, 'Heist stopped'); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    this.startRing?.remove(); this.startRing = null;
    this.carryRing?.remove(); this.carryRing = null;
    this.tiers?.dispose(); this.tiers = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    for (const g of this.guests) this.group.remove(g.model.object);
    this.guests.length = 0;
    for (const m of this.carryParts) m.geometry.dispose();
    this.carryParts.length = 0;
    this.game.gfx.scene.remove(this.carryGroup);
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).weddingCakeHeist;
  }
}
