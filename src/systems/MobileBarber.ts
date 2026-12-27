/**
 * S1521 - Mobile Barber Van: cut hair where the queue is.
 * The fun is moving the shop: customers book by phone and the queue only
 * grows where you park the van, and a cut is a timing hold, so you reposition
 * for the next crowd instead of waiting at one chair. An interact.offer parks
 * the van and starts a 4-minute shift: each cut pays PAY.job, 5 cuts pays
 * PAY.gig; a customer who waits over 90 s walks out and costs 10 s. Hours
 * 09:00-18:00. At home the shop is a barber station without a wall: a
 * turning barber pole, a real chair before a bulb-lit mirror, tiled floor.
 * Hotspots sit on the z = 0 / x = 0, 82 roads (sidewalks 11 m off-centre);
 * one hotspot turns hot every 35 s and nearby city peds boost the queue.
 * Perf: at most 6 customer peds, one van, one blip, 1 Hz queue check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 41, CZ = -11; // home sidewalk on the z = 0 road (anchor 41, -11)
const NEAR = 340;
const SHIFT_S = 240, CUTS_NEEDED = 5, PATIENCE_S = 90, MAX_QUEUE = 6, HOT_S = 35;
const ACCENT = 0xb8924e;

interface Hotspot { name: string; x: number; z: number }
interface Customer { model: CharacterModel; waited: number; female: boolean }
interface Slot { x: number; z: number }

const HOTSPOTS: Hotspot[] = [
  { name: 'HOME CORNER', x: 41, z: -11 },
  { name: 'CROSSROADS', x: 11, z: -11 },
  { name: 'EAST GATE', x: 71, z: -11 },
  { name: 'SOUTH STRIP', x: 41, z: 11 },
  { name: 'WEST LANE', x: -11, z: -11 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class MobileBarber implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private shop = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private parked = false;
  private seated = false;
  private van: Vehicle | null = null;
  private parkYaw = 0;
  private parkX = CX;
  private parkZ = CZ;
  private hotspot: Hotspot | null = null;
  private hotIdx = 0;
  private hotT = 0;
  private timeLeft = 0;
  private cuts = 0;
  private gigPaid = false;
  private earned = 0;
  private shifts = 0;
  private queue: Customer[] = [];
  private acc = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private shopGeos: THREE.BufferGeometry[] = [];
  private homePole: THREE.Group | null = null;
  private parkedPole: THREE.Group | null = null;
  private waiting: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).mobileBarber = this;
    this.group.name = 'mobile-barber';
    this.shop.name = 'mobile-barber-shop';
    this.group.add(this.shop);
    game.gfx.scene.add(this.group);
    this.buildHome();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: ACCENT, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3c6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'barber', name: 'BARBER VAN', glyph: 'B', bg: '#8c1f3a',
        rows: () => [
          { t: 'Barber Van', s: this.active ? `Cuts ${this.cuts}/${CUTS_NEEDED} - queue ${this.queue.length} - ${Math.ceil(this.timeLeft)}s left` : `09:00-18:00 - park, queue, cut 5 for ${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Start shift', s: this.active ? 'Shift live' : `5 cuts, each ${PAY.job} dollars`, act: () => this.start() },
          { t: 'Hot crowd now', s: HOTSPOTS[this.hotIdx].name, c: '#ffb3c6' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildHome() {
    // Wall-less barber station: chair at (42, -11.6), everything z -13.5..-10.5.
    this.homePole = this.buildShop(this.group, 42, -11.6, 0, this.myGeos);
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('casual', false, () => 0.37));
      m.object.position.set(40.2, 0, -11.3); m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object); this.waiting = m;
    } catch { /* customer optional */ }
  }

  /**
   * A barber station without a wall, built at (x, z) facing +z when ry = 0:
   * black/cream tiles 3 x 2.2 m, a real chair (chrome foot, oxblood leather,
   * head rest), a mirror with twelve round bulbs and a bottle shelf, plus a
   * turning barber pole in a glass tube. Returns the spinning pole group.
   */
  private buildShop(parent: THREE.Object3D, x: number, z: number, ry: number, geos: THREE.BufferGeometry[]): THREE.Group {
    const holder = new THREE.Group(); holder.position.set(x, 0, z); holder.rotation.y = ry; parent.add(holder);
    const staticParts: THREE.BufferGeometry[] = [], glowParts: THREE.BufferGeometry[] = [];
    const P = (list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, px: number, py: number, pz: number, rx = 0, ryy = 0, rz = 0) => {
      g.rotateX(rx); g.rotateY(ryy); g.rotateZ(rz); g.translate(px, py, pz); list.push(tint(g.toNonIndexed(), hex));
    };
    // Checkerboard floor: 4 x 4 tiles of 0.75 x 0.55 m.
    for (let ix = 0; ix < 4; ix++) for (let iz = 0; iz < 4; iz++)
      P(staticParts, new THREE.BoxGeometry(0.75, 0.04, 0.55), (ix + iz) % 2 ? 0x1a1c1e : 0xefe4cc, -1.125 + ix * 0.75, 0.02, -0.825 + iz * 0.55);
    // Chair: chrome disc foot, chrome pole, oxblood seat/back/head rest, armrests.
    P(staticParts, new THREE.CylinderGeometry(0.46, 0.52, 0.1, 12), 0xc8ccd2, 0, 0.05, 0);
    P(staticParts, new THREE.CylinderGeometry(0.06, 0.06, 0.55, 8), 0xc8ccd2, 0, 0.37, 0);
    P(staticParts, new THREE.BoxGeometry(0.88, 0.2, 0.82), 0x6b1f2a, 0, 0.72, 0);
    P(staticParts, new THREE.BoxGeometry(0.88, 0.62, 0.16), 0x6b1f2a, 0, 1.18, -0.36);
    P(staticParts, new THREE.BoxGeometry(0.6, 0.2, 0.14), 0x6b1f2a, 0, 1.58, -0.36);
    P(staticParts, new THREE.BoxGeometry(0.18, 0.08, 0.7), 0xc8ccd2, -0.52, 0.86, 0);
    P(staticParts, new THREE.BoxGeometry(0.18, 0.08, 0.7), 0xc8ccd2, 0.52, 0.86, 0);
    P(staticParts, new THREE.BoxGeometry(0.4, 0.05, 0.45), 0xc8ccd2, 0, 0.42, 0.55);
    P(staticParts, new THREE.BoxGeometry(0.5, 0.12, 0.1), 0xf2f2ee, -0.28, 1.12, -0.42); // towel over the head rest
    // Mirror in a walnut frame on the back edge, facing the chair (+z).
    P(staticParts, new THREE.BoxGeometry(1.5, 1.25, 0.08), 0x6b4a33, 0, 1.45, -1.02);
    P(staticParts, new THREE.BoxGeometry(1.3, 1.05, 0.03), 0xdfe8ea, 0, 1.45, -0.97);
    P(staticParts, new THREE.BoxGeometry(0.08, 0.18, 0.08), 0x6b4a33, -0.6, 0.7, -1.02);
    P(staticParts, new THREE.BoxGeometry(0.08, 0.18, 0.08), 0x6b4a33, 0.6, 0.7, -1.02);
    for (let i = 0; i < 6; i++) { // twelve round bulbs around the mirror
      P(glowParts, new THREE.SphereGeometry(0.055, 8, 6), 0xffe9a8, -0.7 + i * 0.28, 2.14, -0.95);
      P(glowParts, new THREE.SphereGeometry(0.055, 8, 6), 0xffe9a8, -0.7 + i * 0.28, 0.76, -0.95);
    }
    // Shelf with amber and green bottles.
    P(staticParts, new THREE.BoxGeometry(1.1, 0.05, 0.26), 0x6b4a33, 1.0, 0.95, -0.95);
    const bottleCols = [0xb06a1e, 0x3f6b3a, 0xb06a1e, 0x3f6b3a, 0xb06a1e];
    for (let i = 0; i < 5; i++) {
      P(staticParts, new THREE.CylinderGeometry(0.055, 0.065, 0.3, 8), bottleCols[i], 0.62 + i * 0.19, 1.13, -0.95);
      P(staticParts, new THREE.CylinderGeometry(0.025, 0.025, 0.08, 6), 0xc8ccd2, 0.62 + i * 0.19, 1.32, -0.95);
    }
    P(staticParts, new THREE.BoxGeometry(0.3, 0.24, 0.3), 0x3f5a47, -1.05, 0.12, 0.85); // stool for the waiting customer
    const sg = mergeGeometries(staticParts, false); staticParts.forEach((g) => g.dispose());
    if (sg) { geos.push(sg); const m = new THREE.Mesh(sg, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); holder.add(m); }
    const gg = mergeGeometries(glowParts, false); glowParts.forEach((g) => g.dispose());
    if (gg) { geos.push(gg); const m = new THREE.Mesh(gg, mats.uniqueBasic({ vertexColors: true })); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); holder.add(m); }
    // Barber pole: chrome feet/balls, glass tube, cream/oxblood/navy spiral.
    const pole = new THREE.Group(); pole.position.set(-1.15, 0, -0.85); holder.add(pole);
    const chrome: THREE.BufferGeometry[] = [];
    P(chrome, new THREE.CylinderGeometry(0.2, 0.24, 0.08, 10), 0xc8ccd2, 0, 0.04, 0);
    P(chrome, new THREE.CylinderGeometry(0.05, 0.05, 0.08, 8), 0xc8ccd2, 0, 2.2, 0);
    P(chrome, new THREE.SphereGeometry(0.12, 12, 10), 0xe8ecf0, 0, 2.28, 0);
    P(chrome, new THREE.SphereGeometry(0.09, 10, 8), 0xc8ccd2, 0, 0.16, 0);
    const cg = mergeGeometries(chrome, false); chrome.forEach((g) => g.dispose());
    if (cg) { geos.push(cg); const m = new THREE.Mesh(cg, mats.std({ vertexColors: true, roughness: 0.25, metalness: 0.9 })); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); pole.add(m); }
    const tubeGeo = new THREE.CylinderGeometry(0.11, 0.11, 2.0, 12, 1, true); geos.push(tubeGeo);
    const tube = new THREE.Mesh(tubeGeo, mats.uniqueBasic({ color: 0xdfeef2, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }));
    tube.position.y = 1.2; tube.castShadow = false; tube.matrixAutoUpdate = false; tube.updateMatrix(); pole.add(tube);
    const spiral: THREE.BufferGeometry[] = [], cols = [0xefe4cc, 0x6b1f2a, 0x1f3550];
    for (let i = 0; i < 14; i++) {
      const a = i * 1.1, r = 0.1;
      P(spiral, new THREE.BoxGeometry(0.16, 0.11, 0.05), cols[i % 3], Math.cos(a) * r, 0.35 + i * 0.14, Math.sin(a) * r, 0, -a, 0);
    }
    const sp = mergeGeometries(spiral, false); spiral.forEach((g) => g.dispose());
    if (sp) { geos.push(sp); const m = new THREE.Mesh(sp, mats.std({ vertexColors: true, roughness: 0.5 })); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); pole.add(m); }
    return pole;
  }

  private clearShop() {
    for (const c of [...this.shop.children]) this.shop.remove(c);
    for (const g of this.shopGeos) g.dispose();
    this.shopGeos.length = 0;
    this.parkedPole = null;
  }

  start() { this.startShift(); }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 9 || h >= 18) { this.game.hud.toast('BARBER VAN CLOSED', 'The van works 09:00 to 18:00'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 12) { this.game.hud.toast('BARBER VAN', 'Go to the BARBER VAN sign first'); return; }
    const kind = ['van', 'delivery', 'sedan'].find((k) => k in VEHICLE_SPECS) ?? 'sedan';
    let v: Vehicle | null = null;
    try { v = this.game.spawnVehicle(kind, new THREE.Vector3(30, 0.9, 0), Math.PI / 2, 0xd83a5a); } catch { v = null; }
    if (!v) return;
    v.input.handbrake = true;
    this.van = v; this.active = true; this.parked = false; this.hotspot = null;
    this.timeLeft = SHIFT_S; this.cuts = 0; this.gigPaid = false; this.earned = 0; this.hotT = 0;
    this.clearQueue();
    try { this.game.player.enter(v); } catch { /* already seated */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'mobile-barber', text: 'Park the van where the queue is - cut 5 customers' });
    this.game.hud.toast('BARBER SHIFT', `Drive to a hotspot, park slow, cut 5 - each ${PAY.job} dollars, finish ${PAY.gig} dollars`);
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try { dlg.play([{ who: 'Barber', text: 'Book by phone, queue by street. Park where the crowd is, not where it was.' }]).catch(() => {}); } catch { /* optional */ }
    }
  }

  private nearestHotspot(x: number, z: number): Hotspot | null {
    let best: Hotspot | null = null, bd = 14 * 14;
    for (const h of HOTSPOTS) { const d = (x - h.x) ** 2 + (z - h.z) ** 2; if (d < bd) { bd = d; best = h; } }
    return best;
  }

  /** Build the shop around the stopped van. Props use shared cached geometry: detach only. */
  private park() {
    if (!this.van || this.van.destroyed || this.parked) return;
    const h = this.nearestHotspot(this.van.position.x, this.van.position.z);
    if (!h) return;
    this.van.input.handbrake = true;
    this.parkX = this.van.position.x; this.parkZ = this.van.position.z;
    this.parkYaw = this.van.mesh.rotation.y;
    this.hotspot = h; this.parked = true; this.seated = true;
    this.clearShop();
    const fx = Math.sin(this.parkYaw), fz = Math.cos(this.parkYaw);
    this.parkedPole = this.buildShop(this.shop, this.parkX + fx * 3.2, this.parkZ + fz * 3.2, this.parkYaw + Math.PI, this.shopGeos);
    this.game.hud.toast('PARKED', `${h.name} - ${h === HOTSPOTS[this.hotIdx] ? 'the hot crowd is here' : 'queue grows slowly here'} - get out and cut`);
  }

  private unpark() {
    if (!this.parked) return;
    this.parked = false; this.hotspot = null;
    this.clearShop();
    this.clearQueue();
  }

  private slots(): Slot[] {
    const out: Slot[] = [];
    const fx = Math.sin(this.parkYaw), fz = Math.cos(this.parkYaw);
    const rx = Math.cos(this.parkYaw), rz = -Math.sin(this.parkYaw);
    for (let i = 0; i < MAX_QUEUE; i++) out.push({ x: this.parkX + fx * (3.6 + i * 1.5) - rx * 1.7, z: this.parkZ + fz * (3.6 + i * 1.5) - rz * 1.7 });
    return out;
  }

  private spawnCustomer() {
    if (this.queue.length >= MAX_QUEUE) return;
    const female = Math.random() < 0.5;
    const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    try { m.applyLook(randomLook('casual', female, () => 0.2 + this.queue.length * 0.11)); } catch { /* default */ }
    const s = this.slots()[this.queue.length];
    m.object.position.set(s.x, 0, s.z);
    m.object.rotation.y = this.parkYaw + Math.PI;
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.queue.push({ model: m, waited: 0, female });
  }

  private clearQueue() {
    for (const c of this.queue) { try { this.group.remove(c.model.object); } catch { /* gone */ } }
    this.queue.length = 0;
  }

  private tick1Hz() {
    this.hotT += 1;
    if (this.hotT >= HOT_S) {
      this.hotT = 0;
      const next = (this.hotIdx + 1 + Math.floor(Math.random() * (HOTSPOTS.length - 1))) % HOTSPOTS.length;
      this.hotIdx = next;
      if (this.active && !this.parked) this.game.hud.toast('CROWD MOVING', `${HOTSPOTS[next].name} is hot now - park the van there`);
    }
    if (!this.active || !this.parked || !this.hotspot) return;
    // Patience: over 90 s the customer walks out and the shift loses 10 s.
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const c = this.queue[i];
      c.waited += 1;
      if (c.waited > PATIENCE_S) {
        try { this.group.remove(c.model.object); } catch { /* gone */ }
        this.queue.splice(i, 1);
        this.timeLeft = Math.max(5, this.timeLeft - 10);
        this.game.hud.toast('WALKED OUT', 'Too slow - that customer left, -10 s');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.parkX, 1, this.parkZ) }); } catch { /* optional */ }
      }
    }
    // Queue grows only where the van is parked; hot crowds and city peds feed it.
    let cityNear = 0;
    try {
      const peds: { position: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
      for (const p of peds) if ((p.position.x - this.parkX) ** 2 + (p.position.z - this.parkZ) ** 2 < 324) cityNear++;
    } catch { /* pedestrians optional */ }
    const hot = this.hotspot === HOTSPOTS[this.hotIdx];
    if (this.queue.length < MAX_QUEUE && (hot || cityNear >= 3 ? Math.random() < 0.85 : Math.random() < 0.3)) this.spawnCustomer();
    // Settle the queue into its slots.
    const ss = this.slots();
    for (let i = 0; i < this.queue.length; i++) {
      const o = this.queue[i].model.object;
      if (Math.abs(o.position.x - ss[i].x) > 0.05 || Math.abs(o.position.z - ss[i].z) > 0.05) {
        o.position.set(ss[i].x, 0, ss[i].z); o.rotation.y = this.parkYaw + Math.PI;
      }
    }
  }

  private cut() {
    const front = this.queue[0];
    if (!this.active || !this.parked || !front || this.game.dead) return;
    this.queue.shift();
    try { this.group.remove(front.model.object); } catch { /* gone */ }
    const tip = front.waited > 55 ? 20 : 0;
    const pay = PAY.job + tip;
    this.cuts++; this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'barber cut' });
    this.game.hud.toast(`CUT ${this.cuts}/${CUTS_NEEDED}`, `+${pay} dollars${tip ? ' - loyal tip included' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.cuts >= CUTS_NEEDED && !this.gigPaid) {
      this.gigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'barber gig - five cuts' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mobile-barber', text: `5 cuts - +${PAY.gig} dollars` });
      this.game.hud.toast('GIG BANKED!', `Five cuts done - +${PAY.gig} dollars on top of cut pay`);
      this.shifts++;
      this.endShift(true);
    }
  }

  private dropVan() {
    if (!this.van) return;
    if (this.game.player.vehicle === this.van) { try { this.game.player.exit(); } catch { /* already out */ } }
    if (!this.van.destroyed) { try { this.game.removeVehicle(this.van); } catch { /* already gone */ } }
    this.van = null;
  }

  private endShift(ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.parked = false; this.hotspot = null;
    this.clearShop();
    this.clearQueue();
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mobile-barber', text: why });
      this.game.hud.toast('SHIFT OVER', why);
    }
    this.dropVan();
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const anchorNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    const focusX = this.active && this.van ? this.van.position.x : CX;
    const focusZ = this.active && this.van ? this.van.position.z : CZ;
    const near = anchorNear || Math.hypot(cam.x - focusX, cam.z - focusZ) < 160;
    this.group.visible = near || this.active;
    if (!near && !this.active) return;
    const pole = this.active && this.parked ? this.parkedPole : this.homePole;
    if (pole && near) pole.rotation.y += dt * 1.4;
    if (this.waiting && near) { try { this.waiting.update(dt); } catch { /* not ready */ } }

    if (!this.active) {
      if (near) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(ACCENT); this.ring.setVisible(true);
      }
      const p = this.game.player.position;
      const h = this.game.gfx.timeOfDay;
      if (near && !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 9) {
        (this.game as any).interact?.offer({
          id: 'mobile-barber-start', x: CX, y: 1, z: CZ, r: 9, priority: 4,
          label: h >= 9 && h < 18 ? `Park the barber van - 5 cuts, each ${PAY.job} dollars, finish ${PAY.gig} dollars` : 'Barber van closed - opens 09:00',
          act: () => this.start(),
        });
      }
      this.setHud(near ? `BARBER VAN - park where the queue is, cut 5 - ${h >= 9 && h < 18 ? 'open now' : '09:00-18:00'} - hot crowd: ${HOTSPOTS[this.hotIdx].name}` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, `Out of time - ${this.cuts} cuts done`); return; }
    if (!this.van || this.van.destroyed) { this.endShift(false, 'The van broke down'); return; }
    const inVan = this.game.player.vehicle === this.van;
    if (this.parked && inVan && !this.seated) this.unpark();
    if (this.parked && !inVan) this.seated = false;
    if (inVan && !this.parked) this.seated = true;
    const vp = this.van.position;
    const distCam = Math.hypot(cam.x - vp.x, cam.z - vp.z);
    this.blip.x = this.parked ? vp.x : HOTSPOTS[this.hotIdx].x;
    this.blip.z = this.parked ? vp.z : HOTSPOTS[this.hotIdx].z;
    this.blip.color = this.parked ? '#39c8ff' : '#ffd23f';
    this.blip.size = 10;
    this.game.frameBlips.push(this.blip);

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }

    const p = this.game.player.position;
    if (this.parked && Math.abs(this.van.speed) > 4) { this.unpark(); return; }
    if (this.parked) {
      this.ring.set(this.parkX, 0.06, this.parkZ, 3 + Math.sin(this.game.time * 4) * 0.3);
      this.ring.setColor(0x39c8ff); this.ring.setVisible(true);
      if (distCam < 130) for (const c of this.queue) { try { c.model.update(dt); } catch { /* not ready */ } }
      const front = this.queue[0];
      if (!this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - this.parkX, p.z - this.parkZ) < 6) {
        if (front) {
          (this.game as any).interact?.offer({
            id: 'mobile-barber-cut', x: this.parkX, y: 1.2, z: this.parkZ, r: 6, priority: 7, hold: 1.2,
            label: `Cut hair ${this.cuts + 1}/${CUTS_NEEDED} - hold - +${PAY.job} dollars - front customer ${Math.max(0, PATIENCE_S - front.waited)}s patience`,
            act: () => this.cut(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'mobile-barber-wait', x: this.parkX, y: 1.2, z: this.parkZ, r: 6, priority: 3,
            label: `Queue building at ${this.hotspot?.name ?? 'here'} - wait for the next customer`,
            act: () => {},
          });
        }
      }
    } else {
      this.ring.setVisible(false);
      if (this.game.player.vehicle === this.van && Math.abs(this.van.speed) < 2 && this.nearestHotspot(vp.x, vp.z)) {
        (this.game as any).interact?.offer({
          id: 'mobile-barber-park', x: vp.x, y: 1.2, z: vp.z, r: 6, priority: 7, vehicleOk: true,
          label: `Park the barber van at ${this.nearestHotspot(vp.x, vp.z)?.name} - open for the queue`,
          act: () => this.park(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.parked
      ? `BARBER ${this.cuts}/${CUTS_NEEDED} cuts - queue ${this.queue.length} - ${this.hotspot?.name} ${mins}:${String(secs).padStart(2, '0')} left - earned ${this.earned} dollars`
      : `BARBER - drive to ${HOTSPOTS[this.hotIdx].name} (hot) and park slow - ${mins}:${String(secs).padStart(2, '0')} left - earned ${this.earned} dollars`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, parked: this.parked,
      cuts: this.cuts, queue: this.queue.length, hotspot: this.hotspot?.name ?? HOTSPOTS[this.hotIdx].name,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), earned: this.earned,
      hasVan: !!this.van, shifts: this.shifts, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); } catch { /* already gone */ }
    this.clearShop();
    if (this.waiting) { try { this.group.remove(this.waiting.object); } catch { /* gone */ } this.waiting = null; }
    this.clearQueue();
    this.dropVan();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).mobileBarber;
  }
}
