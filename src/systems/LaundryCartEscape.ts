import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Laundry Cart Escape - the fun is G4 stealth in plain soap: hop into a laundry
// cart and the cart rolls itself through the yard while you are hidden under
// the sheets. Guards only see you when you step out (or ride bare-backed), and
// dropping a load of sheets makes a screen. Four carts, 4 minutes, on foot.
const CX = 436, CZ = 460;
const NEAR = 300;
const RUN_S = 240, ROLL_S = 8, SHEET_S = 6, SPOT_S = 10, SPOT_HEAT = 15;
const OPEN_H = 12, CLOSE_H = 20;
const VIEW = 13, HALF = 0.55;

const CUTS: { x: number; z: number }[] = [
  { x: 388, z: 471 }, { x: 436, z: 471 }, { x: 476, z: 471 }, { x: 524, z: 471 },
];
const GUARD_PATHS: { x: number; z: number }[][] = [
  [{ x: 369, z: 477 }, { x: 397, z: 477 }, { x: 397, z: 482 }, { x: 369, z: 482 }],
  [{ x: 427, z: 477 }, { x: 455, z: 477 }, { x: 455, z: 482 }, { x: 427, z: 482 }],
  [{ x: 475, z: 477 }, { x: 503, z: 477 }, { x: 503, z: 482 }, { x: 475, z: 482 }],
  [{ x: 523, z: 477 }, { x: 551, z: 477 }, { x: 551, z: 482 }, { x: 523, z: 482 }],
];

const _col = new THREE.Color();
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function wrapAngle(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

interface Cart { x: number; z: number; group: THREE.Group; ring: InstHandle; sheet: THREE.Mesh; done: boolean; rolling: boolean; rollT: number; sheetsT: number; spottedRide: boolean; awaitingOut: boolean }
interface Guard { model: CharacterModel; x: number; z: number; yaw: number; path: { x: number; z: number }[]; wp: number; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial }

export class LaundryCartEscape implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private clean = 0;
  private carts: Cart[] = [];
  private guards: Guard[] = [];
  private hzAcc = 0;
  private spotCd = 0;
  private van: Vehicle | null = null;
  private blip: Blip = { x: CUTS[0].x, z: CUTS[0].z, color: '#7de8ff', size: 9 };
  private startRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private pedsProbed = false;
  private pedsPresent = false;

  constructor(private game: Game) {
    (game as any).laundryCartEscape = this;
    this.group.name = 'laundry-cart-escape';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.buildYard();
    this.buildCarts();
    this.buildGuards();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.5, color: 0x7de8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdeeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'laundrycart', name: 'SOAP RUN', glyph: 'S', bg: '#2a6f8a',
        rows: () => [{ t: 'Laundry Cart Escape', s: this.active ? `${this.clean}/4 carts clean - ${Math.ceil(this.timeLeft)}s` : (this.isOpen() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - hide in a cart` : `Opens ${OPEN_H}:00`), act: () => this.start() }],
      });
    } catch { /* phone optional */ }
  }

  private buildYard() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 0.6, text: 'SOAP', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 5, z: CZ + 11 });
    props.add(this.group, 'lamp', { x: CX + 5, z: CZ + 11 });
    props.add(this.group, 'crates', { x: 424, z: 478, rotY: 0.2 });
    props.add(this.group, 'pallets', { x: 448, z: 478, rotY: -0.15 });
    props.add(this.group, 'crates', { x: 476, z: 484, rotY: -0.3 });
    props.add(this.group, 'pallets', { x: 372, z: 478, rotY: 0.25 });
    props.add(this.group, 'barrels', { x: 542, z: 478, rotY: 0.1 });
    props.add(this.group, 'stall', { x: CX, z: CZ + 14, rotY: Math.PI, text: 'LAUNDRY', color: 0x35e0ff });
    // Dressing van from the real vehicle set when available; carts are ours.
    try {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      this.van = this.game.spawnVehicle(kind, new THREE.Vector3(420, 0.9, 473), Math.PI / 2, 0x8fb8c8);
      this.van.input.handbrake = true;
    } catch { this.van = null; }
  }

  private buildCarts() {
    for (const c of CUTS) {
      const g = new THREE.Group();
      g.name = 'laundry-cart';
      const parts: THREE.BufferGeometry[] = [];
      const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
        const geo = new THREE.BoxGeometry(w, h, d); geo.translate(x, y, z); parts.push(paint(geo, hex));
      };
      box(1.3, 0.12, 2.1, 0, 0.55, 0, 0x7a8a94);
      box(1.3, 0.45, 0.08, 0, 0.8, -1.02, 0x4a6a78);
      box(0.08, 0.45, 2.1, -0.62, 0.8, 0, 0x4a6a78);
      box(0.08, 0.45, 2.1, 0.62, 0.8, 0, 0x4a6a78);
      box(1.3, 0.4, 0.08, 0, 0.82, 0.6, 0x4a6a78);
      box(1.1, 0.22, 1.7, 0, 0.72, -0.1, 0xf2f2ea); // folded linen load
      box(1.0, 0.18, 1.5, 0, 0.95, -0.1, 0xdfe8e2);
      for (const sx of [-0.5, 0.5]) for (const sz of [-0.7, 0.7]) {
        const wheel = new THREE.CylinderGeometry(0.24, 0.24, 0.09, 12);
        wheel.rotateZ(Math.PI / 2); wheel.translate(sx, 0.24, sz); parts.push(paint(wheel, 0x22262e));
      }
      const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
      parts.forEach((p) => p.dispose());
      if (geo) {
        const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }));
        mesh.castShadow = false; mesh.receiveShadow = true;
        g.add(mesh);
      }
      const sheet = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.75, 2.3), mats.uniqueBasic({ color: 0xf4f6ff, transparent: true, opacity: 0.92 }));
      sheet.position.y = 1.25; sheet.visible = false; sheet.castShadow = false;
      sheet.userData.noBatch = true;
      g.add(sheet);
      g.position.set(c.x, 0, c.z);
      this.group.add(g);
      const ring = inst.add('ring', { x: c.x, y: 0.06, z: c.z, scale: 2.4, color: 0x7de8ff, owner: this.group });
      this.carts.push({ x: c.x, z: c.z, group: g, ring, sheet, done: false, rolling: false, rollT: 0, sheetsT: 0, spottedRide: false, awaitingOut: false });
    }
  }

  private buildGuards() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('worker', i % 2 === 1, () => 0.4 + i * 0.11)); } catch { /* look optional */ }
      const path = GUARD_PATHS[i];
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), coneMat);
      cone.position.set(path[0].x, 0.08, path[0].z); cone.castShadow = false; cone.userData.noBatch = true;
      m.object.position.set(path[0].x, 0, path[0].z);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.group.add(m.object);
      this.group.add(cone);
      this.guards.push({ model: m, x: path[0].x, z: path[0].z, yaw: 0, path, wp: 1, cone, coneMat });
    }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private near(x: number, z: number, r: number): boolean { const p = this.game.player.position; return (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r; }
  private addHeat(h: number) { try { (this.game as any).wanted?.addHeat?.(h); } catch { /* heat optional */ } }
  private playSfx(name: string) { try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ } }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }

  start() {
    if (this.active || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('LAUNDRY CLOSED', `The yard opens ${OPEN_H}:00-${CLOSE_H}:00 - hop in during the day shift`); return; }
    this.active = true; this.timeLeft = RUN_S; this.clean = 0; this.spotCd = 0;
    for (const c of this.carts) { c.done = false; c.rolling = false; c.rollT = 0; c.sheetsT = 0; c.spottedRide = false; c.awaitingOut = false; c.sheet.visible = false; c.group.position.set(c.x, 0, c.z); c.ring.setColor(0x7de8ff); c.ring.setVisible(true); }
    this.game.bus.emit('mission', { kind: 'start', id: 'laundry-cart-escape', text: 'Laundry Cart Escape: ride 4 carts unseen' });
    this.game.hud.toast('SOAP RUN', `Hop in a cart - ${PAY.job} dollars clean, all 4 pays ${PAY.gig} dollars`);
    this.playSfx('bong_001.ogg');
  }
  stop() { if (this.active) this.end(false, 'Called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.active; }

  private nextCart(): Cart | null { for (const c of this.carts) if (!c.done) return c; return null; }

  private hopIn(c: Cart) {
    if (!this.active || c.done || c.rolling) return;
    c.rolling = true; c.rollT = ROLL_S; c.sheetsT = 0; c.spottedRide = false;
    this.game.hud.toast('IN THE CART', 'Drop sheets to make a screen - guards see a bare back');
    this.playSfx('confirmation_001.ogg');
  }

  private dropSheets(c: Cart) {
    if (!c.rolling || c.sheetsT > 0) return;
    c.sheetsT = SHEET_S; c.sheet.visible = true;
    this.game.hud.toast('SHEETS UP', `${SHEET_S} seconds of laundry screen`);
    this.playSfx('select_001.ogg');
  }

  private stepOut(c: Cart) {
    if (!c.rolling && !c.awaitingOut) return;
    c.rolling = false; c.awaitingOut = false; c.sheetsT = 0; c.sheet.visible = false;
    c.group.position.set(c.x, 0, c.z); c.group.rotation.y = 0;
    c.done = true; c.ring.setColor(0x3cdc5a);
    if (!c.spottedRide) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'laundry cart unseen' });
      this.game.hud.toast('UNSEEN!', `+${PAY.job} dollars - ${this.clean}/4 clean`);
      if (this.clean >= 4) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'laundry cart gig - all four unseen' });
        this.end(true, '');
        return;
      }
    } else {
      this.game.hud.toast('SPOTTED RIDE', 'No pay for that cart - step out and try the next');
    }
    this.playSfx('confirmation_001.ogg');
  }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    for (const c of this.carts) { c.rolling = false; c.awaitingOut = false; c.sheetsT = 0; c.sheet.visible = false; c.group.position.set(c.x, 0, c.z); c.group.rotation.y = 0; }
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'laundry-cart-escape' });
    if (win) this.game.hud.toast('WALKED OUT FREE', `All 4 carts unseen - +${PAY.gig} dollars gig on top`);
    else if (reason) this.game.hud.toast('SOAP RUN OVER', reason);
  }

  /** 1 Hz: sight cones. Hidden under sheets = unseen; bare-backed or on foot = seen. */
  private hzTick() {
    if (!this.pedsProbed) {
      this.pedsProbed = true;
      const peds = (this.game as any).pedestrians?.peds;
      this.pedsPresent = Array.isArray(peds) && peds.length > 0;
    }
    if (!this.active || this.spotCd > 0 || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    const riding = this.carts.find((c) => c.rolling);
    const hidden = !!riding && riding.sheetsT > 0;
    for (const g of this.guards) {
      const dx = p.x - g.x, dz = p.z - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist > VIEW) continue;
      const off = Math.atan2(dx, dz) - g.yaw;
      if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) >= HALF) continue;
      if (hidden) continue;
      // Bare-backed in a rolling cart: only close guards spot you; on foot any cone sees you.
      if (riding && dist > 8) continue;
      this.spotCd = 5;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_S);
      this.addHeat(SPOT_HEAT);
      if (riding) riding.spottedRide = true;
      this.game.hud.toast('SPOTTED!', `-${SPOT_S} seconds, +${SPOT_HEAT} heat - get under sheets`);
      this.playSfx('error_001.ogg');
      return;
    }
  }

  private stepGuards(d: number) {
    for (const g of this.guards) {
      const t = g.path[g.wp];
      const dx = t.x - g.x, dz = t.z - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.6) { g.wp = (g.wp + 1) % g.path.length; continue; }
      const want = Math.atan2(dx, dz);
      g.yaw += wrapAngle(want - g.yaw) * Math.min(1, d * 4);
      const sp = 1.7;
      g.x += Math.sin(g.yaw) * sp * d; g.z += Math.cos(g.yaw) * sp * d;
      g.model.object.position.set(g.x, 0, g.z);
      g.model.object.rotation.y = g.yaw;
      try { g.model.locomote(sp); } catch { /* clip optional */ }
      g.model.update(d);
      g.cone.position.set(g.x, 0.08, g.z);
      g.cone.rotation.y = g.yaw;
    }
  }

  private stepCarts(d: number) {
    for (const c of this.carts) {
      if (!c.rolling) continue;
      c.rollT -= d;
      if (c.sheetsT > 0) { c.sheetsT -= d; if (c.sheetsT <= 0) c.sheet.visible = false; }
      // Cart rolls itself in a 4 m circle around its base; the player rides inside.
      const t = ROLL_S - c.rollT;
      const ang = t * 1.15;
      c.group.position.set(c.x + Math.sin(ang) * 4, 0, c.z + Math.cos(ang) * 4);
      c.group.rotation.y = ang + Math.PI / 2;
      this.game.player.position.set(c.group.position.x, 0, c.group.position.z);
      this.game.player.facing = c.group.rotation.y;
      if (c.rollT <= 0) {
        c.rolling = false; c.awaitingOut = true; c.sheetsT = 0; c.sheet.visible = false;
        c.group.position.set(c.x, 0, c.z); c.group.rotation.y = 0;
        this.game.hud.toast('CART STOPPED', 'Step out clean for the pay');
      }
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const nearCam = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) return;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.hzAcc += d;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.spotCd = Math.max(0, this.spotCd - 1); this.hzTick(); }
    this.stepGuards(d);
    if (this.active) {
      this.stepCarts(d);
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'Ran out of time'); return; }
      const next = this.nextCart();
      if (next) { this.blip.x = next.x; this.blip.z = next.z; this.game.frameBlips.push(this.blip); }
      else { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
      const riding = this.carts.find((c) => c.rolling);
      this.setHud(riding ? `HIDDEN ${this.clean}/4 - ${Math.ceil(this.timeLeft)}s - ${riding.sheetsT > 0 ? 'SHEETS UP' : 'DROP SHEETS!'}` : `SOAP RUN ${this.clean}/4 clean - ${Math.ceil(this.timeLeft)}s - hop into a blipped cart`);
    } else {
      this.setHud(onFoot && this.near(CX, CZ, 10) ? (this.isOpen() ? 'Soap Run - hop in a laundry cart' : `Laundry opens ${OPEN_H}:00-${CLOSE_H}:00`) : '');
    }
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function' || !onFoot) return;
    if (!this.active) {
      if (this.near(CX, CZ, 6)) inter.offer({ id: 'laundry-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, label: this.isOpen() ? `Start soap run - 4 carts, ${PAY.gig} dollars for all unseen` : `Laundry opens ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.start() });
      return;
    }
    const riding = this.carts.find((c) => c.rolling);
    if (riding) {
      if (riding.sheetsT <= 0) inter.offer({ id: 'laundry-sheets', x: riding.group.position.x, y: 1, z: riding.group.position.z, r: 3, priority: 6, label: 'Drop sheets - make a screen', act: () => this.dropSheets(riding) });
      else inter.offer({ id: 'laundry-out', x: riding.group.position.x, y: 1, z: riding.group.position.z, r: 3, priority: 6, label: riding.spottedRide ? 'Step out (spotted ride)' : `Step out - clean cart, +${PAY.job} dollars`, act: () => this.stepOut(riding) });
      return;
    }
    const out = this.carts.find((c) => c.awaitingOut);
    if (out && this.near(out.x, out.z, 4.5)) {
      inter.offer({ id: 'laundry-out', x: out.x, y: 1, z: out.z, r: 4.5, priority: 6, label: out.spottedRide ? 'Step out (spotted ride)' : `Step out - clean cart, +${PAY.job} dollars`, act: () => this.stepOut(out) });
      return;
    }
    const c = this.nextCart();
    if (c && this.near(c.x, c.z, 4.5)) {
      inter.offer({ id: 'laundry-hop', x: c.x, y: 1, z: c.z, r: 4.5, priority: 5, label: `Hop in laundry cart ${this.clean + 1} of 4 - it rolls itself`, act: () => this.hopIn(c) });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, timeLeft: Math.ceil(this.timeLeft), open: this.isOpen(), carts: this.carts.length, guards: this.guards.length, pedsPresent: this.pedsPresent, riding: this.carts.some((c) => c.rolling) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) { try { this.game.removeVehicle(this.van); } catch { /* already gone */ } }
    this.van = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.guards) { g.coneMat.dispose(); g.cone.geometry.dispose(); }
    this.guards.length = 0;
    for (const c of this.carts) { c.ring.remove(); if (c.sheet.material instanceof THREE.Material) c.sheet.material.dispose(); c.sheet.geometry.dispose(); }
    this.carts.length = 0;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !(o as any).isInstancedMesh) { try { m.geometry.dispose(); } catch { /* prop geometry shared */ } } });
    this.startRing?.remove();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).laundryCartEscape;
  }
}
