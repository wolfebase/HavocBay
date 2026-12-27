import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// S3177 Garage Barons. Old brick garage at (-344,-176) in a dock yard, doors on the
// north face toward street z = -164: a 13 x 8 m, 4.2 m body, three roller doors
// (middle half open, lit workshop behind), a 1950s fuel pump, and an oil-stained
// apron. A real car in front of each bay during an auction, and 2 suited barons
// who auction against the player live. The baron raises only after 1-2 s of
// stalling (1 Hz bid check, bidding only): raise fast to outbid him, or stall
// and let him overpay himself past his ceiling - either way the player takes
// the car and banks the lot payout.
const CX = -344, CZ = -176;
const NEAR = 300;
const FRONT_Z = CZ - 4; // north face (doors)
const PODIUM = { x: CX - 5.5, z: CZ - 11 };
const OPEN_H = 8, CLOSE_H = 22;
const AUCTION_SECS = 60, BID_STEP = 50;
const BAYS: Array<[number, number]> = [[CX - 4.2, FRONT_Z - 5], [CX, FRONT_Z - 5], [CX + 4.2, FRONT_Z - 5]];
const KINDS = ['sports', 'muscle', 'suv-luxury'];
const COLORS = [0xffd23f, 0x2ec4b6, 0xff7b54];
const BASES = [220, 320, 440];

export class GarageBarons implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  static spot = [-339, 2.2, -188, -345.5, 1.6, -178]; // close: from further off a container of the yard fills the picture
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private rings: InstHandle[] = [];
  private stains: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#3cdc5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private cars: Array<Vehicle | null> = [null, null, null];
  private taken: boolean[] = [false, false, false];
  private carsSpawned = false;
  private barons: CharacterModel[] = [];
  private baronPos: Array<[number, number]> = [[CX - 2.5, CZ - 11], [CX + 2.5, CZ - 11]];
  private wins = 0;
  private nextIdx = 0;
  private phase: 'idle' | 'bidding' = 'idle';
  private idx = 0;
  private yourBid = 0;
  private raised = false; // only somebody who bids can push the baron too high
  private baronBid = 0;
  private ceiling = 0;
  private stall = 0;
  private tickAcc = 0;
  private timeLeft = 0;
  private elapsed = 0;

  constructor(private game: Game) {
    (game as any).garageBarons = this;
    this.group.name = 'garage-barons';
    this.runGroup.name = 'garage-barons-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    for (let i = 0; i < 3; i++) this.rings.push(inst.add('ring', { x: BAYS[i][0], y: 0.06, z: BAYS[i][1], scale: 2.6, color: COLORS[i], owner: this.group }));
    this.spawnBarons();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#7dff9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endAuction(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'garage-barons', name: 'GARAGE BARONS', glyph: 'G', bg: '#14532d', rows: () => [
          { t: 'Baron auction', s: this.phase === 'bidding' ? `Bid ${this.yourBid} vs baron ${this.baronBid} - ${Math.ceil(this.timeLeft)}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - outbid a baron, take a ramp car, +${PAY.gig} dollars`, c: '#3cdc5a' },
          { t: 'Start auction', s: `${this.wins} won - tap near the podium at the lot`, act: () => this.phoneStart() },
        ]});
      } catch { /* phone not ready */ }
    }
  }

  private profile() {
    try { return (this.game as any).profile as { get?: <T>(ns: string, k: string, d: T) => T; set?: (ns: string, k: string, v: unknown) => boolean } | undefined; } catch { return undefined; }
  }
  private load() { const p = this.profile(); if (p?.get) this.wins = Math.max(0, (p.get('garagebarons', 'wins', 0) as number) || 0); }
  private save() { this.profile()?.set?.('garagebarons', 'wins', this.wins); }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private wanted(): boolean { try { return this.game.wanted.level > 0; } catch { return false; } }

  private part(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, w = 1, h = 1, d = 1) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (rx || ry || rz) g.rotateX(rx), g.rotateY(ry), g.rotateZ(rz);
    g.translate(x, y, z); parts.push(g); return hex;
  }
  private cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, rx = 0, ry = 0, rz = 0, seg = 12) {
    const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
    if (rx || ry || rz) g.rotateX(rx), g.rotateY(ry), g.rotateZ(rz);
    g.translate(x, y, z); parts.push(g);
  }
  private sph(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number) {
    const g = new THREE.SphereGeometry(r, 12, 8).toNonIndexed(); g.translate(x, y, z); parts.push(g);
  }
  private addMesh(parts: THREE.BufferGeometry[], material: THREE.Material, parent: THREE.Object3D = this.group) {
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose()); if (!geo) return;
    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private build() {
    // Static garage: 8 merged meshes by material. Body 13 x 8 m, 4.2 m high, doors on the north face.
    const brick: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [], doors: THREE.BufferGeometry[] = [];
    const conc: THREE.BufferGeometry[] = [], wood: THREE.BufferGeometry[] = [], glass: THREE.BufferGeometry[] = [];
    const red: THREE.BufferGeometry[] = [], glow: THREE.BufferGeometry[] = [];
    const W = 13, D = 8, H = 4.2, T = 0.3;
    // Brick: back + sides full height, front piers between doors and a header above them.
    this.part(brick, 0, CX, H / 2, CZ + D / 2 - T / 2, 0, 0, 0, W, H, T);
    for (const sx of [-1, 1]) this.part(brick, 0, CX + sx * (W / 2 - T / 2), H / 2, CZ, 0, 0, 0, T, H, D);
    for (const px of [-6.15, -2.1, 2.1, 6.15]) this.part(brick, 0, CX + px, 1.55, FRONT_Z + T / 2, 0, 0, 0, px === -6.15 || px === 6.15 ? 0.7 : 1.0, 3.1, T);
    this.part(brick, 0, CX, 3.65, FRONT_Z + T / 2, 0, 0, 0, W, H - 3.1, T);
    // Roof slab + low parapet rim, skylight bases and roof vent (dark metal).
    this.part(dark, 0, CX, H + 0.12, CZ, 0, 0, 0, W + 0.6, 0.24, D + 0.6);
    for (const sx of [-1, 1]) this.part(dark, 0, CX + sx * (W / 2 + 0.15), H + 0.42, CZ, 0, 0, 0, 0.3, 0.36, D + 0.6);
    for (const sz of [-1, 1]) this.part(dark, 0, CX, H + 0.42, CZ + sz * (D / 2 + 0.15), 0, 0, 0, W + 0.6, 0.36, 0.3);
    for (const [sx, sz] of [[-3, -1], [3, 1]] as const) this.part(dark, 0, CX + sx, H + 0.28, CZ + sz, 0, 0, 0, 2.4, 0.12, 1.8);
    this.cyl(dark, CX + 3.2, H + 0.55, CZ + 2.2, 0.34, 0.5);
    this.cyl(dark, CX + 3.2, H + 0.84, CZ + 2.2, 0.52, 0.12);
    // Roller doors: left/right closed with slats, middle half open (lower panel + rolled coil at the top).
    for (const [dx, half] of [[CX - 4.2, false], [CX, true], [CX + 4.2, false]] as const) {
      for (const fx of [-1.72, 1.72]) this.part(dark, 0, dx + fx, 1.55, FRONT_Z - 0.12, 0, 0, 0, 0.14, 3.1, 0.14);
      const n = half ? 4 : 7;
      for (let i = 0; i < n; i++) this.part(doors, 0, dx, 0.24 + i * 0.44, FRONT_Z - 0.06, 0, 0, 0, 3.24, 0.4, 0.1);
      if (half) { this.part(doors, 0, dx, 3.38, FRONT_Z - 0.22, 0, 0, 0, 3.3, 0.55, 0.34); this.part(dark, 0, dx, 3.65, FRONT_Z - 0.22, 0, 0, 0, 3.3, 0.08, 0.36); }
    }
    // Interior behind the middle door: floor, tool wall, lift post pair, workbench, tyre stack, warm light strip.
    this.part(conc, 0, CX, 0.05, CZ, 0, 0, 0, W - 0.6, 0.1, D - 0.6);
    this.part(wood, 0, CX, 2.0, CZ + D / 2 - T - 0.06, 0, 0, 0, 4.4, 1.7, 0.1);
    for (let i = 0; i < 6; i++) this.part(dark, 0, CX - 1.7 + i * 0.68, 2.2, CZ + D / 2 - T - 0.14, 0, 0, 0, 0.3, 0.55, 0.06);
    for (const sx of [-1.1, 1.1]) this.part(dark, 0, CX + sx, 1.1, CZ - 0.5, 0, 0, 0, 0.26, 2.2, 0.26);
    this.part(dark, 0, CX, 2.3, CZ - 0.5, 0, 0, 0, 2.6, 0.2, 0.26);
    this.part(wood, 0, CX - 2.7, 0.9, CZ + 2.9, 0, 0, 0, 2.4, 0.09, 0.8);
    for (const lx of [-1, 1]) for (const lz of [-0.3, 0.3]) this.part(dark, 0, CX - 2.7 + lx, 0.45, CZ + 2.9 + lz, 0, 0, 0, 0.1, 0.9, 0.1);
    for (let i = 0; i < 3; i++) this.cyl(dark, CX + 2.7, 0.15 + i * 0.3, CZ + 1.4, 0.36, 0.28, 0, 0, 0, 12);
    this.part(glow, 0, CX, 3.9, CZ + D / 2 - T - 0.15, 0, 0, 0, 4.4, 0.12, 0.12);
    // Skylights (glass).
    for (const [sx, sz] of [[-3, -1], [3, 1]] as const) this.part(glass, 0, CX + sx, H + 0.38, CZ + sz, 0, 0, 0, 2.2, 0.16, 1.6);
    // Apron: concrete in front of the doors, north to the pavement.
    this.part(conc, 0, CX, 0.06, FRONT_Z - 7.25, 0, 0, 0, 16, 0.12, 14.5);
    // 1950s fuel pump beside the left door: red body, glass tube, lit globe.
    const PX = CX - 7.2, PZ = FRONT_Z - 0.7;
    this.part(dark, 0, PX, 0.08, PZ, 0, 0, 0, 0.85, 0.16, 0.55);
    this.part(red, 0, PX, 0.85, PZ, 0, 0, 0, 0.7, 1.35, 0.45);
    this.part(red, 0, PX, 1.62, PZ, 0, 0, 0, 0.8, 0.2, 0.55);
    this.cyl(glass, PX, 0.95, PZ - 0.26, 0.11, 0.7, Math.PI / 2, 0, 0, 10);
    this.part(dark, 0, PX + 0.4, 0.9, PZ, 0, 0, 0.25, 0.35, 0.9, 0.1);
    this.sph(glow, PX, 1.88, PZ, 0.2);
    this.addMesh(brick, mats.look('brick'));
    this.addMesh(dark, mats.std({ color: 0x2e3136, roughness: 0.5, metalness: 0.7 }));
    this.addMesh(doors, mats.std({ color: 0x2f6b5e, roughness: 0.5, metalness: 0.6 }));
    this.addMesh(conc, mats.look('concrete'));
    this.addMesh(wood, mats.look('wood'));
    this.addMesh(glass, mats.look('glass'));
    this.addMesh(red, mats.std({ color: 0xb03a2e, roughness: 0.45, metalness: 0.3 }));
    this.addMesh(glow, mats.std({ color: 0x201808, emissive: 0xffc36a, emissiveIntensity: 1.6 }));
    // Oil stains on the apron (SharedInst soft shadows, one shared draw).
    for (const [ox, oz, sc] of [[CX - 3.5, FRONT_Z - 4, 2.2], [CX + 1.2, FRONT_Z - 8.5, 2.8], [CX + 4.6, FRONT_Z - 3.2, 1.6]] as const)
      this.stains.push(inst.add('shadow', { x: ox, y: 0.14, z: oz, scale: sc, color: 0x141310, owner: this.group }));
    props.add(this.group, 'neon', { x: CX, y: 3.55, z: FRONT_Z - 0.3, rotY: Math.PI, scale: 1.2, text: 'BARONS', color: 0x3cdc5a });
    props.add(this.group, 'desk', { x: PODIUM.x, z: PODIUM.z, rotY: Math.PI, text: 'BID', color: 0x3cdc5a });
    // Run only: lamps, barriers and crates kept clear of the doors and the apron centre.
    props.add(this.runGroup, 'floodlight', { x: CX + 7.8, z: CZ - 13, rotY: -Math.PI / 2, color: 0x3cdc5a });
    props.add(this.runGroup, 'lamp', { x: CX - 7.8, z: CZ - 13 });
    props.add(this.runGroup, 'barrier', { x: CX - 7.8, z: CZ - 9, rotY: Math.PI / 2, color: 0x3cdc5a });
    props.add(this.runGroup, 'barrier', { x: CX - 7.8, z: CZ - 12.6, rotY: Math.PI / 2, color: 0x3cdc5a });
    props.add(this.runGroup, 'crates', { x: CX + 6.6, z: CZ - 12.8, rotY: -0.3 });
  }

  private spawnBarons() {
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('business', false, () => 0.31 + i * 0.13));
      m.object.position.set(this.baronPos[i][0], 0, this.baronPos[i][1]);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.runGroup.add(m.object);
      this.barons.push(m);
    }
  }
  private clearBarons() { for (const b of this.barons) this.runGroup.remove(b.object); this.barons.length = 0; }

  private ensureCars() {
    if (this.carsSpawned) return;
    for (let i = 0; i < 3; i++) {
      const kind = KINDS[i];
      if (!(kind in VEHICLE_SPECS) || this.cars[i]) continue;
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(BAYS[i][0], 0.9, BAYS[i][1]), -Math.PI / 2, COLORS[i]);
      v.input.handbrake = true;
      this.cars[i] = v;
    }
    this.carsSpawned = true;
  }
  private clearCars(keep = -1) {
    for (let i = 0; i < 3; i++) {
      if (i === keep) continue;
      const v = this.cars[i];
      if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
      this.cars[i] = null;
    }
    this.carsSpawned = false;
    this.taken = [false, false, false];
  }

  private phoneStart() {
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 100) { this.game.hud.toast('GARAGE BARONS', `Head to the lot podium - ${CX}, ${CZ}`); return; }
    this.startAuction();
  }
  private startAuction() {
    if (this.phase !== 'idle' || !this.open()) return;
    this.ensureCars();
    this.idx = this.nextIdx % 3; this.nextIdx++;
    this.raised = false; this.yourBid = BASES[this.idx]; this.baronBid = this.yourBid - 40;
    this.ceiling = this.yourBid + 120 + Math.floor(Math.random() * 120);
    this.stall = 0; this.tickAcc = 0; this.timeLeft = AUCTION_SECS; this.phase = 'bidding';
    this.game.bus.emit('mission', { kind: 'start', id: 'garage-barons', text: `Auction: outbid baron ${this.idx % 2 ? 'Marlowe' : 'Vince'} for bay ${this.idx + 1}` });
    this.game.hud.toast('AUCTION START', `Bay ${this.idx + 1} - raise fast, or stall and let him overpay`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }
  private raise() {
    if (this.phase !== 'bidding') return;
    this.raised = true; this.yourBid += BID_STEP; this.stall = 0;
    if (this.yourBid > this.ceiling) this.win(true); // outbid him fast
  }
  private tickBid() { // 1 Hz, only while bidding
    this.stall++;
    if (this.yourBid <= this.baronBid) {
      if (this.stall >= 2) {
        this.baronBid += BID_STEP;
        if (this.baronBid > this.ceiling + 100) { if (this.raised) this.win(false); else this.endAuction(false); return; } // he overpaid himself
      }
    } else if (this.stall >= 4 && this.raised) this.win(true); // he gave up while behind
  }
  private win(fast: boolean) {
    if (this.phase !== 'bidding') return;
    const pay = fast ? (this.wanted() ? Math.round(PAY.gig * 1.25) : PAY.gig) : Math.max(PAY.gig, this.baronBid);
    this.phase = 'idle'; this.wins++; this.taken[this.idx] = true; this.save();
    this.clearCars(this.idx); // won car stays yours; the other ramps empty out
    this.taken[this.idx] = true;
    const car = this.cars[this.idx];
    if (car && !car.destroyed) car.input.handbrake = false; // drive it off the ramp
    this.game.bus.emit('cash', { amount: pay, reason: fast ? 'outbid the baron' : 'baron overpaid himself' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'garage-barons', text: fast ? 'Outbid the baron - ramp car is yours' : 'Baron overpaid - payout banked' });
    this.game.hud.toast(fast ? 'OUTBID!' : 'HE OVERPAID!', `+${pay} dollars - bay ${this.idx + 1} car is yours, drive it off the ramp`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 1, CZ) });
    this.setHud('');
  }
  private endAuction(ok: boolean) {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.clearCars();
    if (!ok) { this.game.bus.emit('mission', { kind: 'fail', id: 'garage-barons', text: 'Auction timed out' }); this.game.hud.toast('AUCTION LOST', 'The baron kept his car - start again'); }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.elapsed += dt;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.open();
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 32400;
    this.runGroup.visible = this.phase === 'bidding';
    if (this.phase === 'bidding' && !open) this.endAuction(false);
    if (this.phase === 'bidding') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endAuction(false); return; }
      this.tickAcc += dt; // 1 Hz bid check only while bidding
      if (this.tickAcc >= 1) { this.tickAcc = 0; this.tickBid(); if (this.phase !== 'bidding') return; }
    }
    for (let i = 0; i < 3; i++) {
      const h = this.rings[i]; if (!h) continue;
      const isActive = this.phase === 'bidding' && i === this.idx;
      h.setVisible(this.phase === 'bidding');
      h.set(BAYS[i][0], 0.06, BAYS[i][1], isActive ? 2.6 + Math.sin(this.elapsed * 4) * 0.3 : 2.2);
      h.setColor(isActive ? 0xffd23f : (this.taken[i] ? 0x3cdc5a : COLORS[i]));
    }
    if (camNear && this.phase === 'bidding') for (let i = 0; i < 2; i++) {
      const b = this.barons[i]; if (!b) continue;
      const active = this.phase === 'bidding' && i === (this.idx % 2);
      b.object.position.set(this.baronPos[i][0], 0, this.baronPos[i][1]);
      b.object.rotation.y = active && onFoot ? Math.atan2(p.x - this.baronPos[i][0], p.z - this.baronPos[i][1]) : Math.PI;
      b.play('idle', 0.05);
      b.update(dt);
    }
    if (!open) { this.setHud(`GARAGE BARONS ${OPEN_H}:00-${CLOSE_H}:00 - lot closed, ${this.wins} auctions won`); return; }
    if (this.phase === 'bidding') {
      this.blip.x = BAYS[this.idx][0]; this.blip.z = BAYS[this.idx][1];
      this.game.frameBlips.push(this.blip);
      this.setHud(`BAY ${this.idx + 1} - YOU ${this.yourBid} vs BARON ${this.baronBid} - ${Math.ceil(this.timeLeft)}s - raise fast or stall`);
      if (onFoot && (p.x - PODIUM.x) ** 2 + (p.z - PODIUM.z) ** 2 < 20) {
        (this.game as any).interact?.offer({
          id: 'garage-barons-raise', x: PODIUM.x, y: 1, z: PODIUM.z, r: 4.5, priority: 6,
          label: `Raise bid +${BID_STEP} - you ${this.yourBid}, baron ${this.baronBid}`,
          act: () => this.raise(),
        });
      }
      return;
    }
    if (onFoot && (p.x - PODIUM.x) ** 2 + (p.z - PODIUM.z) ** 2 < 20) {
      this.setHud(`BARON AUCTIONS - outbid a baron, take a ramp car, +${PAY.gig} dollars`);
      (this.game as any).interact?.offer({
        id: 'garage-barons-start', x: PODIUM.x, y: 1, z: PODIUM.z, r: 4.5, priority: 5,
        label: `Start auction - bay ${this.nextIdx % 3 + 1} from ${BASES[this.nextIdx % 3]} dollars`,
        act: () => this.startAuction(),
      });
    } else this.setHud('');
  }

  busy(): boolean { return this.phase === 'bidding'; }
  debug() {
    return { active: this.phase === 'bidding', visible: this.group.visible, phase: this.phase, idx: this.idx, yourBid: this.yourBid, baronBid: this.baronBid, timeLeft: Math.ceil(this.timeLeft), wins: this.wins, cars: this.cars.filter(Boolean).length, barons: this.barons.length };
  }
  dispose() {
    this.disposed = true;
    this.clearCars(); this.clearBarons();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && !(o as THREE.Object3D).userData.prop) {
        const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose();
      }
    });
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    for (const h of this.stains) h.remove();
    this.stains.length = 0;
    this.hud?.remove();
    delete (this.game as any).garageBarons;
  }
}
