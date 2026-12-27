/**
 * S4409 - Crown Heights north row: the balance is the tip.
 * A stone cart front on the pavement north of street z = -492 (-224, -480),
 * with one balance rail merged into the front. The load on the rail
 * balances left then right; a cart only tips clean while the load is
 * still leaning your way. One offer starts a 150 s run for PAY.petty:
 * stand on the side the load leans to and hold to tip it. A wrong-way
 * hold costs 10 s, a spill past the edge costs 10 s, and 6 clean tips
 * bank PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { charge } from '../core/Wallet';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -224, CZ = -480;
const NEAR = 300, DURATION = 150, NEED = 6, HOLD_S = 1;
const WALL_Z = CZ - 1.2;
const RAIL_Y = 2.55, RAIL_Z = CZ + 1.0;
const LEAN_MIN = 0.32, SPILL = 1.05;
const _v = new THREE.Vector3();

export class CrownNorthCartTip implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hullMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 });
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private frontGeo: THREE.BufferGeometry | null = null;
  private loadGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.SphereGeometry | null = null;
  private loadPivot = new THREE.Group();
  private car: Vehicle | null = null;
  private active = false;
  private timeLeft = 0;
  private clean = 0;
  private spills = 0;
  private lean = 0;
  private leanV = 0;
  private tipLock = 0;
  private spillT = 0;
  private lastRingX = 1e9;

  constructor(private game: Game) {
    (game as any).crownNorthCartTip = this;
    this.group.name = 'crown-north-cart-tip';
    game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildLoad();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 10, 0.9, -485.5), Math.PI / 2, 0x1f8f4a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'crowncart', name: 'CART TIP', glyph: 'C', bg: '#c0392b',
        rows: () => [
          { t: 'Crown North Cart Tip', s: this.active ? `${this.clean}/6 clean tips - ${Math.ceil(this.timeLeft)}s - hold the lean side` : `${PAY.petty} entry, 6 clean tips pay ${PAY.job}`, c: '#ffd23f' },
          { t: this.active ? 'Balance the load' : 'Start a tip', s: this.active ? 'Wrong-way holds and spills cost 10 s' : '150 seconds, tip with the lean', act: () => { if (!this.active) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'cart tip entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to tip the cart`); return; }
    this.active = true; this.timeLeft = DURATION; this.clean = 0; this.spills = 0;
    this.lean = 0.3; this.leanV = 0; this.tipLock = 0; this.spillT = 0;
    this.game.hud.toast('CART TIPPING!', `Hold the side the load leans - ${NEED} clean tips pay ${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-north-cart-tip', text: `Balance tip - ${NEED} clean tips` });
    this.playSound('bong_001');
  }

  private part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const STONE = 0xb8b0a0, STONE2 = 0x8f887b, GREEN = 0x1f8f4a, GOLD = 0xffd23f, DARK = 0x3a352c, WOOD = 0x8a5a3a;
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => this.part(parts, new THREE.BoxGeometry(w, h, d), x, y, z, 0, 0, 0, hex);
    // Stone cart front facing north (+z), on the pavement north of the street.
    box(13, 3.8, 0.7, CX, 1.9, WALL_Z, STONE);
    box(13.6, 0.5, 1.1, CX, 0.25, WALL_Z, STONE2);
    box(13.6, 0.4, 1.1, CX, 3.95, WALL_Z, STONE2);
    box(0.14, 0.45, 12.6, CX, 2.95, WALL_Z + 0.38, GREEN);
    box(0.14, 0.18, 12.6, CX, 3.55, WALL_Z + 0.38, GOLD);
    box(0.14, 0.18, 12.6, CX, 0.75, WALL_Z + 0.38, GOLD);
    for (const px of [-6.2, 6.2]) box(1.1, 3.8, 0.8, CX + px, 1.9, WALL_Z, STONE2);
    // Balance rail: posts, a gold top rail and a dark under-rail, merged in.
    for (const px of [-4.2, 4.2]) {
      this.part(parts, new THREE.CylinderGeometry(0.09, 0.11, RAIL_Y, 8), CX + px, RAIL_Y / 2, RAIL_Z, 0, 0, 0, DARK);
      box(0.3, 0.1, 0.3, CX + px, RAIL_Y + 0.12, RAIL_Z, GREEN);
    }
    box(9.2, 0.16, 0.16, CX, RAIL_Y, RAIL_Z, GOLD);
    box(9.2, 0.1, 0.1, CX, RAIL_Y - 0.3, RAIL_Z, DARK);
    // Cart bed and wheels under the rail.
    box(3.4, 0.22, 1.3, CX, 0.6, RAIL_Z, WOOD);
    box(3.4, 0.14, 0.08, CX, 0.82, RAIL_Z - 0.62, GREEN);
    box(3.4, 0.14, 0.08, CX, 0.82, RAIL_Z + 0.62, GREEN);
    for (const wx of [-1.2, 1.2]) for (const wz of [-0.5, 0.5]) {
      this.part(parts, new THREE.CylinderGeometry(0.36, 0.36, 0.12, 12), CX + wx, 0.36, RAIL_Z + wz, Math.PI / 2, 0, 0, DARK);
      this.part(parts, new THREE.CylinderGeometry(0.09, 0.09, 0.16, 8), CX + wx, 0.36, RAIL_Z + wz, Math.PI / 2, 0, 0, GOLD);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.frontGeo = geo;
      const front = new THREE.Mesh(geo, this.hullMat);
      front.castShadow = false; front.receiveShadow = true;
      front.matrixAutoUpdate = false; front.updateMatrix();
      front.userData.noBatch = true;
      this.group.add(front);
    }
    // Front lamp: one unique emissive material, pulsed in update().
    this.lampMat = mats.unique({ color: 0x442e00, emissive: 0xffd23f, emissiveIntensity: 1 });
    this.lampGeo = new THREE.SphereGeometry(0.24, 10, 8);
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(CX, 4.35, WALL_Z + 0.4);
    lamp.castShadow = false;
    this.group.add(lamp);
    // At most 6 PropKit props.
    props.add(this.group, 'neon', { x: CX, y: 3.15, z: WALL_Z + 0.7, text: 'CART', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 5.5, z: CZ + 2.6 });
    props.add(this.group, 'floodlight', { x: CX - 5.5, z: CZ + 2.6, color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX - 3, z: CZ + 4.2, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 3.2, z: CZ + 4.2 });
    props.add(this.group, 'barrier', { x: CX - 5, z: CZ + 4.2, color: 0x1f8f4a });
  }

  private buildLoad() {
    // The tipping load: stacked crates and fruit, centred on the rail pivot.
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => this.part(parts, new THREE.BoxGeometry(w, h, d), x, y, z, 0, 0, 0, hex);
    box(1.7, 0.45, 0.9, 0, -0.55, 0, 0x8a5a3a);
    box(1.35, 0.4, 0.8, 0.1, -0.12, 0, 0xa8743f);
    box(0.85, 0.4, 0.7, -0.15, 0.28, 0, 0xc98f4a);
    box(1.8, 0.08, 1.0, 0, -0.8, 0, 0x1f8f4a);
    for (const [fx, fy, fz, fc] of [[-0.5, 0.55, 0.1, 0xe0492f], [0.15, 0.6, -0.15, 0xffb13c], [0.55, 0.52, 0.2, 0x3fbf4a], [-0.2, 0.5, -0.25, 0xd83a6e]] as const) {
      this.part(parts, new THREE.SphereGeometry(0.17, 10, 8), fx, fy, fz, 0, 0, 0, fc);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.loadGeo = geo;
    const mesh = new THREE.Mesh(geo, this.hullMat);
    mesh.castShadow = false;
    mesh.userData.noBatch = true;
    this.loadPivot.position.set(CX, RAIL_Y, RAIL_Z);
    this.loadPivot.add(mesh);
    this.group.add(this.loadPivot);
  }

  private playSound(name: string) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}.ogg`, { volume: 0.5, position: _v.set(CX, 2, CZ) });
  }

  private holdTip(side: number) {
    // side -1 = west, +1 = east. Judged when the hold completes.
    if (!this.active || this.disposed || this.tipLock > 0) return;
    this.tipLock = 1.1;
    if (this.lean * side > LEAN_MIN) {
      this.clean++;
      this.lean *= 0.22; this.leanV = -this.leanV * 0.3;
      this.game.hud.toast(`CLEAN TIP ${this.clean}/${NEED}`, 'Tipped with the lean');
      this.playSound('confirmation_001');
      if (this.clean >= NEED) this.end(true);
    } else if (this.lean * side < -LEAN_MIN) {
      this.timeLeft -= 10;
      this.game.hud.toast('WRONG WAY!', '-10 s - hold the side the load leans to');
      this.playSound('error_004');
    } else {
      this.game.hud.toast('WAIT FOR THE LEAN', 'The load has not committed yet');
      this.playSound('error_004');
    }
  }

  private end(banked: boolean) {
    if (!this.active) return;
    this.active = false; this.tipLock = 0; this.spillT = 0;
    this.setHud('');
    if (banked) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'crown cart tip - six clean tips' });
      this.game.hud.toast('CART BANKED!', `+${PAY.job} dollars - six clean tips`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-north-cart-tip', text: `${NEED} clean tips` });
      this.playSound('confirmation_002');
    } else {
      this.game.hud.toast('TIP OVER', `${this.clean}/${NEED} clean tips`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-north-cart-tip', text: `${this.clean} clean tips` });
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    if (this.lampMat) this.lampMat.emissiveIntensity = 0.7 + Math.sin(t * 2.4) * 0.45 + (this.active ? 0.6 : 0);
    if (this.tipLock > 0) this.tipLock -= d;
    if (this.spillT > 0) this.spillT -= d;
    // At rest the load still balances left then right, gently.
    if (!this.active) this.lean = Math.sin(t * 0.85) * 0.5 + Math.sin(t * 0.37) * 0.12;
    else {
      this.timeLeft -= d;
      this.leanV += (this.lean * 2.2 - this.leanV * 0.55 + Math.sin(t * 1.1) * 0.45) * d;
      this.lean += this.leanV * d;
      if (this.lean >= SPILL || this.lean <= -SPILL) {
        this.spills++;
        this.timeLeft -= 10;
        this.spillT = 0.6;
        this.lean = 0; this.leanV = (Math.random() < 0.5 ? -1 : 1) * 0.6;
        this.game.hud.toast('LOAD SPILLED!', '-10 s - tip it before it goes over');
        this.playSound('error_004');
      }
      if (this.timeLeft <= 0) { this.end(false); return; }
    }
    this.loadPivot.position.x = CX + this.lean * 0.85;
    this.loadPivot.position.y = RAIL_Y - Math.abs(this.lean) * 0.12 - (this.spillT > 0 ? (0.6 - this.spillT) * 0.5 : 0);
    this.loadPivot.rotation.z = -this.lean * 0.5;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const pNear = onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (this.active) {
      this.setHud(`CART TIP ${this.clean}/${NEED} - lean ${this.lean < -LEAN_MIN ? 'WEST' : this.lean > LEAN_MIN ? 'EAST' : 'centre'} - ${Math.ceil(this.timeLeft)}s`);
      if (onFoot && pNear) {
        const sideWord = this.lean < -LEAN_MIN ? 'WEST' : this.lean > LEAN_MIN ? 'EAST' : 'centre';
        (this.game as any).interact?.offer({
          id: 'crown-cart-west', x: CX - 2.4, y: 1, z: RAIL_Z + 0.2, r: 3.4, priority: 5, hold: HOLD_S,
          label: `Hold WEST - load ${sideWord} - ${this.clean}/${NEED}`,
          act: () => this.holdTip(-1),
        });
        (this.game as any).interact?.offer({
          id: 'crown-cart-east', x: CX + 2.4, y: 1, z: RAIL_Z + 0.2, r: 3.4, priority: 5, hold: HOLD_S,
          label: `Hold EAST - load ${sideWord} - ${this.clean}/${NEED}`,
          act: () => this.holdTip(1),
        });
      }
      const rx = CX + this.lean * 0.85;
      if (Math.abs(rx - this.lastRingX) > 0.05) { this.lastRingX = rx; this.ring.set(rx, 0.06, RAIL_Z, 2); }
    } else {
      this.setHud(pNear ? `CART TIP - ${PAY.petty} dollars entry, 6 clean tips pay ${PAY.job}` : '');
      if (pNear) (this.game as any).interact?.offer({
        id: 'crown-cart-start', x: CX, y: 1, z: CZ, r: 7, priority: 5,
        label: `Start the balance tip - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
      if (this.lastRingX !== CX) { this.lastRingX = CX; this.ring.set(CX, 0.06, CZ, 3); }
    }
    this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, spills: this.spills, lean: Math.round(this.lean * 100) / 100, timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && this.game.player.vehicle !== this.car && !this.car.destroyed) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.frontGeo?.dispose();
    this.loadGeo?.dispose();
    this.lampGeo?.dispose();
    this.lampMat?.dispose();
    this.ring?.remove();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).crownNorthCartTip;
  }
}
