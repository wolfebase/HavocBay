/**
 * S756 / S2771 - Bookmobile Librarian Shift: kerb guard, shelves, fines.
 * At the bookmobile depot (-41, -95) one interact.offer rents a shift for
 * PAY.petty. The shift opens with a kerb phase folded in from the old
 * Crossing Guard Run: on foot at the depot kerb, hold to wave 3 waiting
 * peds across the street (each pays PAY.petty, same library payout; a
 * kerb cleared under 40 s pays a bonus petty). Only then does the
 * bookmobile van spawn and the driver heads to five blipped stops in
 * order, 4 minutes total: hold to work 1 s to shelve each, each pays
 * PAY.petty, finishing pays PAY.job. An overdue book (35% per stop, at
 * least one) needs a second 1 s hold to forgive the fine or the stop
 * pays nothing; a rare edition (20% per stop) pays double. Stops are
 * tried from game.feature('Bookmobiles') (its route list is not exported,
 * so debug() only confirms the fleet is live) and fall back to a local
 * grid route. One vehicle, one blip, one prompt at the block.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -41, CZ = -95;
const NEAR = 340;
const STOPS_N = 5;
const SHIFT_SECONDS = 240;
const FORGIVE_SECONDS = 15;
const ARRIVE_R = 9;
const VAN_KINDS = ['van', 'delivery', 'sedan'];
const KERB_X = CX + 8, KERB_Z = CZ;   // kerb crossing: wait 11 m west of the depot, cross to 11 m east (both on the z=-95 pavement, 13 m off the z=-82 road)
const KERB_WAVES = 3;
const KERB_FAST = 40;
interface KerbPed { m: CharacterModel; state: 'off' | 'wait' | 'cross'; tx: number; tz: number; }

interface StopDef { name: string; x: number; z: number; overdue: boolean; rare: boolean; }
interface StopState extends StopDef { stage: 'drive' | 'shelve' | 'forgive'; left: number; paid: boolean; }

const ROUTE: Omit<StopDef, 'overdue' | 'rare'>[] = [
  { name: 'SCHOOL GATE', x: -41, z: 106 },
  { name: 'CENTRAL PARK', x: 41, z: 12 }, // the kerb, not the hall in the middle of the block
  { name: 'PIER MARKET', x: 164, z: 82 },
  { name: 'CROWN HEIGHTS', x: 41, z: -12 },
  { name: 'PALM FLATS', x: -123, z: 82 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class BookmobileLibrarian implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private fineRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private van: Vehicle | null = null;
  private stops: StopState[] = [];
  private index = 0;
  private timeLeft = 0;
  private earned = 0;
  private shifts = 0;
  private shelved = 0;
  private reader: CharacterModel | null = null;
  private kerbPeds: KerbPed[] = [];
  private kerbDone = false;
  private kerbWaves = 0;
  private kerbCurrent = 0;
  private kerbStart = 0;
  private signMat = mats.unique({ color: 0x123d46, emissive: 0x2a6a55, emissiveIntensity: 0.5, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).bookmobileLibrarian = this;
    this.group.name = 'bookmobile-librarian';
    game.gfx.scene.add(this.group);
    this.buildDepot();
    this.spawnKerbPeds();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.group, visible: false });
    this.fineRing = inst.add('ringThin', { x: CX, y: 0.06, z: CZ, scale: 1.3, color: 0xff4a3a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#b8f4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'librarian', name: 'LIBRARIAN', glyph: 'B', bg: '#1f7a8c',
        rows: () => [
          { t: 'Bookmobile Librarian', s: this.active ? (!this.kerbDone ? `Kerb ${this.kerbWaves}/${KERB_WAVES} - wave peds across` : `Stop ${this.index + 1}/${STOPS_N} - ${Math.ceil(this.timeLeft)}s left`) : 'Rent, wave the kerb, shelve 5 stops', c: '#ffd23f' },
          { t: 'Rent the bookmobile', s: this.active ? 'Shift live' : `Rent ${PAY.petty} dollars - finish pays ${PAY.job} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildDepot() {
    const parts: THREE.BufferGeometry[] = [];
    // Small dark-green canvas roof 6 x 4 m on four slim posts, two book shelves, a 4 m sign.
    part(parts, new THREE.BoxGeometry(6, 0.12, 4), 0x1f4a38, CX, 2.7, CZ);
    for (const dx of [-2.8, 2.8]) for (const dz of [-1.8, 1.8]) part(parts, new THREE.BoxGeometry(0.14, 2.7, 0.14), 0x3a4148, CX + dx, 1.35, CZ + dz);
    part(parts, new THREE.BoxGeometry(5.5, 0.12, 3.6), 0x2c333a, CX, 0.06, CZ);
    const bookCols = [0xd84a3a, 0x3a9ad8, 0xf0c040, 0x3ac96a, 0xc26a9e, 0xe8e0c8];
    for (const sx of [-1.7, 1.7]) { // two shelves, back to back under the roof
      part(parts, new THREE.BoxGeometry(2.2, 2.0, 0.35), 0x8a5a2e, CX + sx, 1.0, CZ - 1.35);
      for (let i = 0; i < 10; i++) part(parts, new THREE.BoxGeometry(0.2, 0.5, 0.28), bookCols[i % bookCols.length], CX + sx - 0.9 + (i % 5) * 0.45, 0.65 + Math.floor(i / 5) * 0.7, CZ - 1.35);
    }
    part(parts, new THREE.BoxGeometry(1.0, 0.85, 1.0), 0xc9a86a, CX + 2.3, 0.43, CZ + 1.2, 0.4);
    part(parts, new THREE.BoxGeometry(0.75, 0.55, 0.75), 0xb87333, CX + 2.0, 1.13, CZ + 1.3, -0.2);
    part(parts, new THREE.BoxGeometry(4, 1.0, 0.12), 0x123d46, CX, 3.55, CZ - 2.1);
    part(parts, new THREE.BoxGeometry(3.8, 0.1, 0.14), 0x2a6a55, CX, 3.55, CZ - 2.02);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(4, 0.85, 0.1), this.signMat);
    sign.position.set(CX, 3.55, CZ - 2.05); sign.castShadow = false;
    this.group.add(sign);
  }

  private spawnKerbPeds() {
    for (let i = 0; i < KERB_WAVES; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.41 + i * 0.13)); } catch { /* default */ }
      m.object.visible = false;
      this.group.add(m.object);
      this.kerbPeds.push({ m, state: 'off', tx: 0, tz: 0 });
    }
    this.placeKerbWait(0);   // one ped waiting at the kerb even while idle, so the show spot has life
  }

  private placeKerbWait(i: number) {
    const s = this.kerbPeds[i]; if (!s) return;
    s.state = 'wait';
    s.m.object.position.set(KERB_X - 11, 0, KERB_Z);
    s.m.object.rotation.y = Math.PI / 2;
    s.m.object.visible = true;
    s.m.whenReady.then(() => { try { s.m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
  }

  private resetKerbPeds() {
    for (const s of this.kerbPeds) { s.state = 'off'; s.m.object.visible = false; }
    this.kerbDone = false; this.kerbWaves = 0; this.kerbCurrent = 0;
  }

  private waveKerb() {
    if (!this.active || this.kerbDone || this.kerbWaves >= KERB_WAVES) return;
    const s = this.kerbPeds[this.kerbCurrent];
    if (s && s.state === 'wait') {
      s.state = 'cross'; s.tx = KERB_X + 11; s.tz = KERB_Z;
      try { s.m.play('walk', 0.1); } catch { /* clip optional */ }
    }
    this.kerbWaves++; this.kerbCurrent++;
    this.earned += PAY.petty;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bookmobile kerb wave' });
    this.game.hud.toast('PED ACROSS', `Kerb ${this.kerbWaves}/${KERB_WAVES} - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(KERB_X, 1, KERB_Z) }); } catch { /* optional */ }
    if (this.kerbWaves >= KERB_WAVES) {
      this.kerbDone = true;
      if (this.game.time - this.kerbStart < KERB_FAST) {
        this.earned += PAY.petty;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bookmobile kerb cleared fast' });
        this.game.hud.toast('KERB CLEAR - FAST!', `All 3 peds across under ${KERB_FAST} s - bonus +${PAY.petty} dollars`);
      } else this.game.hud.toast('KERB CLEAR', 'All 3 peds across - now drive the stops');
      this.spawnVan();
    } else this.placeKerbWait(this.kerbCurrent);
  }

  private stepKerbPeds(dt: number) {
    for (const s of this.kerbPeds) {
      if (s.state === 'cross') {
        const o = s.m.object;
        const dx = s.tx - o.position.x, dz = s.tz - o.position.z, dist = Math.hypot(dx, dz);
        if (dist < 0.3) { s.state = 'off'; o.visible = false; continue; }
        const step = Math.min(dist, 1.8 * dt);
        o.position.x += (dx / dist) * step; o.position.z += (dz / dist) * step;
        o.rotation.y = Math.atan2(dx, dz);
        try { s.m.update(dt); } catch { /* not ready */ }
      } else if (s.state === 'wait') {
        try { s.m.update(dt); } catch { /* not ready */ }
      }
    }
  }

  private spawnVan() {
    const kind = VAN_KINDS.find((k) => k in VEHICLE_SPECS) ?? 'sedan';
    let v: Vehicle | null = null;
    try { v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 7, 0.9, CZ + 3), Math.PI / 2, 0x1f7a8c); } catch { v = null; }
    if (!v) { this.endShift(false, 'No bookmobile available'); return; }
    v.input.handbrake = true;
    this.van = v;
    try { this.game.player.enter(v); } catch { /* already seated */ }
    this.showCurrent();
  }

  /** Ask Bookmobiles if its fleet is live; its stops are private, so use the local route either way. */
  private buildStops(): StopDef[] {
    let fleetLive = false;
    try {
      const bm = this.game.feature<{ debug?: () => { active?: boolean } }>('Bookmobiles');
      fleetLive = bm?.debug?.().active === true;
    } catch { fleetLive = false; }
    const out: StopDef[] = ROUTE.slice(0, STOPS_N).map((r) => ({
      ...r, overdue: Math.random() < 0.35, rare: Math.random() < 0.2,
    }));
    if (!out.some((s) => s.overdue)) out[1].overdue = true;
    void fleetLive; // fleet state only; the private stop list is not exported
    return out;
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 9) { this.game.hud.toast('BOOKMOBILE DEPOT', 'Go to the depot canopy first'); return; }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars rent needed`); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'bookmobile rental' });
    this.van = null; this.timeLeft = SHIFT_SECONDS; this.earned = 0; this.index = 0;
    this.stops = this.buildStops().map((s) => ({ ...s, stage: 'drive' as const, left: 0, paid: false }));
    this.active = true;
    this.resetKerbPeds(); this.kerbStart = this.game.time; this.placeKerbWait(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'bookmobile-librarian', text: 'Wave 3 peds across the kerb, then shelve 5 stops' });
    this.game.hud.toast('LIBRARIAN SHIFT', `Rent paid - first wave 3 peds across the kerb, then 5 stops, finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private current(): StopState | null { return this.stops[this.index] ?? null; }

  private showCurrent() {
    const s = this.current();
    if (!s) { this.ring.setVisible(false); this.fineRing.setVisible(false); return; }
    this.blip.x = s.x; this.blip.z = s.z;
    this.blip.color = s.stage === 'forgive' ? '#ff6a3a' : s.rare ? '#c26a9e' : '#ffd23f';
    this.blip.size = 10;
    this.ring.set(s.x, 0.06, s.z, 2.6);
    this.ring.setColor(s.stage === 'drive' ? 0xffd23f : 0x39c8ff);
    this.ring.setVisible(true);
    this.fineRing.set(s.x, 0.06, s.z, 1.3);
    this.fineRing.setColor(0xff4a3a);
    this.fineRing.setVisible(s.stage === 'forgive');
  }

  private spawnReader(s: StopState) {
    if (this.reader) return;
    const m = new CharacterModel(MODELS[Math.random() < 0.5 ? 'woman' : 'man']);
    try { m.applyLook(randomLook('casual', Math.random() < 0.5, () => 0.2 + this.index * 0.13)); } catch { /* default */ }
    m.object.position.set(s.x + 1.6, 0, s.z + 1.6);
    m.object.rotation.y = Math.PI * 0.75;
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.reader = m;
  }

  private clearReader() {
    if (!this.reader) return;
    try { this.group.remove(this.reader.object); } catch { /* gone */ }
    this.reader = null;
  }

  private shelve() {
    const s = this.current(); if (!s || s.stage !== 'shelve') return;
    this.shelved++;
    if (s.overdue) {
      s.stage = 'forgive'; s.left = FORGIVE_SECONDS;
      this.game.hud.toast('OVERDUE BOOK!', `${s.name} has a late return - forgive the fine to get paid`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
      this.showCurrent();
      return;
    }
    this.payStop(s, s.rare ? 'Shelved a rare edition - double pay!' : 'Shelved and the readers are happy');
  }

  private forgive() {
    const s = this.current(); if (!s || s.stage !== 'forgive') return;
    this.payStop(s, s.rare ? 'Fine forgiven - rare edition, double pay!' : 'Fine forgiven - reader happy, stop paid');
  }

  private payStop(s: StopState, why: string) {
    if (s.paid) return;
    s.paid = true;
    const pay = s.rare ? PAY.petty * 2 : PAY.petty;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: `bookmobile stop ${this.index + 1}` });
    this.game.hud.toast(`STOP ${this.index + 1}/${STOPS_N} SHELVED`, `${why} - +${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.clearReader();
    this.advance();
  }

  private forgiveExpired() {
    const s = this.current(); if (!s || s.paid) return;
    this.game.hud.toast('FINE NOT FORGIVEN', `${s.name} pays nothing - the reader walked away`);
    this.clearReader();
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index >= this.stops.length) { this.finishShift(); return; }
    this.showCurrent();
  }

  private finishShift() {
    this.shifts++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'bookmobile librarian shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'bookmobile-librarian', text: `5 stops shelved - +${PAY.job} dollars` });
    this.game.hud.toast('SHIFT COMPLETE!', `All 5 stops shelved - +${PAY.job} dollars on top of stop pay`);
    this.endShift(true);
  }

  private dropVan() {
    if (!this.van) return;
    if (this.game.player.vehicle === this.van) { try { this.game.player.exit(); } catch { /* already out */ } }
    if (!this.van.destroyed) { try { this.game.removeVehicle(this.van); } catch { /* already gone */ } }
    this.van = null;
  }

  private endShift(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false); this.fineRing.setVisible(false);
    this.clearReader();
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bookmobile-librarian', text: why });
      this.game.hud.toast('SHIFT OVER', why);
    }
    this.dropVan();
    this.stops = []; this.index = 0;
    this.resetKerbPeds();
    if (!this.disposed) this.placeKerbWait(0);   // idle kerb ped back for the show spot
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    this.signMat.emissiveIntensity = 0.45 + Math.sin(this.game.time * 3) * 0.15;

    if (!this.active) {
      if (camNear) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      }
      const p = this.game.player.position;
      if (camNear && !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 9) {
        (this.game as any).interact?.offer({
          id: 'bookmobile-librarian-rent', x: CX, y: 1, z: CZ, r: 9, priority: 4,
          label: `Rent the bookmobile - wave the kerb, then 5 stops, rent ${PAY.petty} dollars, finish pays ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      const wait = this.kerbPeds[0];
      if (wait && wait.state === 'wait') { try { wait.m.update(dt); } catch { /* not ready */ } }
      this.setHud(camNear ? `BOOKMOBILE LIBRARIAN - wave the kerb, then 5 stops, each ${PAY.petty} dollars, finish ${PAY.job} dollars - shelved ${this.shelved}` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the shift was not finished'); return; }
    if (!this.kerbDone) {
      if (this.game.player.vehicle || this.game.dead) { this.endShift(false, 'A guard stays on foot at the kerb'); return; }
      this.blip.x = KERB_X; this.blip.z = KERB_Z; this.blip.color = '#3cdc5a'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      this.ring.set(KERB_X, 0.06, KERB_Z, 2.6 + Math.sin(this.game.time * 5) * 0.25);
      this.ring.setColor(0x3cdc5a); this.ring.setVisible(true);
      this.fineRing.setVisible(false);
      this.stepKerbPeds(dt);
      const p = this.game.player.position;
      if (Math.hypot(p.x - KERB_X, p.z - KERB_Z) < 10) {
        (this.game as any).interact?.offer({
          id: 'bookmobile-kerb-wave', x: KERB_X, y: 1, z: KERB_Z, r: 10, priority: 8, hold: 1.5,
          label: `Hold to wave a ped across the kerb - ${this.kerbWaves}/${KERB_WAVES} - +${PAY.petty} dollars`,
          act: () => this.waveKerb(),
        });
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`KERB - WAVE ${this.kerbWaves}/${KERB_WAVES} PEDS ACROSS - ${mins}:${String(secs).padStart(2, '0')} left - earned ${this.earned} dollars`);
      return;
    }
    if (!this.van || this.van.destroyed || this.game.player.vehicle !== this.van) {
      this.endShift(false, this.van?.destroyed ? 'The bookmobile broke down' : 'You left the bookmobile - shift abandoned');
      return;
    }
    const s = this.current();
    if (!s) return;
    const pos = this.van.position;
    const dist = Math.hypot(pos.x - s.x, pos.z - s.z);
    this.game.frameBlips.push(this.blip);
    if (s.stage === 'drive') {
      this.ring.set(s.x, 0.06, s.z, 2.6 + Math.sin(this.game.time * 5) * 0.25);
      this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      if (dist < ARRIVE_R && Math.abs(this.van.speed) < 5) {
        s.stage = 'shelve';
        this.spawnReader(s);
        this.game.hud.toast(`STOP ${this.index + 1}/${STOPS_N} - ${s.name}`, s.rare ? 'A rare edition is on the shelf - hold to shelve for double pay' : 'Hold to work to shelve the returns');
        this.showCurrent();
      }
    } else {
      this.ring.set(s.x, 0.06, s.z, 2.6);
      this.ring.setColor(0x39c8ff); this.ring.setVisible(true);
      if (this.reader && Math.hypot(cam.x - s.x, cam.z - s.z) < 140) {
        try { this.reader.update(dt); } catch { /* not ready */ }
      }
      if (s.stage === 'forgive') {
        s.left -= dt;
        if (s.left <= 0) { this.forgiveExpired(); return; }
        (this.game as any).interact?.offer({
          id: 'bookmobile-librarian-forgive', x: pos.x, y: 1.2, z: pos.z, r: 10, priority: 8, hold: 1, vehicleOk: true,
          label: `Forgive the overdue fine - stop ${this.index + 1}/${STOPS_N} - hold to work - ${Math.ceil(s.left)}s or it pays nothing`,
          act: () => this.forgive(),
        });
      } else if (!this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'bookmobile-librarian-shelve', x: pos.x, y: 1.2, z: pos.z, r: 10, priority: 6, hold: 1, vehicleOk: true,
          label: `Shelve returns - ${s.name} ${this.index + 1}/${STOPS_N} - hold to work - +${s.rare ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => this.shelve(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(s.stage === 'drive'
      ? `STOP ${this.index + 1}/${STOPS_N} - ${s.name} - ${Math.round(dist)}m - ${mins}:${String(secs).padStart(2, '0')} left - earned ${this.earned} dollars`
      : `STOP ${this.index + 1}/${STOPS_N} - ${s.stage === 'forgive' ? `FORGIVE THE FINE - ${Math.ceil(s.left)}s` : 'SHELVE THE RETURNS'} - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, stop: this.index + 1, stops: this.stops.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), earned: this.earned,
      hasVan: !!this.van, shelved: this.shelved, shifts: this.shifts, x: CX, z: CZ,
      phase: !this.active ? 'idle' : !this.kerbDone ? 'kerb' : 'drive', kerbDone: this.kerbDone, kerbWaves: this.kerbWaves,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.fineRing.remove(); } catch { /* already gone */ }
    this.clearReader();
    for (const s of this.kerbPeds) { try { this.group.remove(s.m.object); } catch { /* gone */ } }
    this.kerbPeds.length = 0;
    this.dropVan();
    this.stops = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).bookmobileLibrarian;
  }
}
