/**
 * S116 - The Bayline Heliport. A 40 x 40 m outdoor pad on the free ground
 * east of Palm Flats (530, -129) (the block at 451, -123 is a park with a fountain): painted H-mark, windsock, terminal hut with a
 * dispatch desk, fuel drums, fence and floodlights, and two parked tour
 * helicopters built with the shared procedural model (src/entities/Aircraft).
 * Press 1/2/3 beside a parked heli for a 10 dollar hop to Isla Fortuna, the
 * airport terminal or the Meridian Spire roof (scripted flight, E to alight
 * at the destination). E at the dispatch desk starts a 5-minute shift: check
 * 6 flights in order (A/D picks the destination board, hold E 1 s) for
 * 150-300 dollars. Open 06:00-24:00. One merged kit + two heli models.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { QUAY_HELI } from './FerryStops';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Player } from '../entities/Player';
import { buildHeli, animateHeli, type HeliModel } from '../entities/Aircraft';
import { BeltGround } from './BeltGround';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 530, CZ = -129;
const FARE = 10, SUNSET_BONUS = 25;
const DESK = { x: CX - 13, z: CZ - 5.6 };
const MAST = { x: CX - 16, z: CZ + 13 }; // pad front (south-west of the pad, off the x=492 street)
const LOAD_S = 120, LOAD_GOAL = 6, LIGHT_S = 4;
const HOMES: { x: number; z: number; yaw: number }[] = [
  { x: CX - 7, z: CZ + 6, yaw: Math.PI / 2 },
  { x: CX + 7, z: CZ + 6, yaw: Math.PI / 2 },
];

interface Dest { name: string; x: number; y: number; z: number; }
type HeliState = 'parked' | 'flying' | 'arrived' | 'returning';

interface TourHeli {
  model: HeliModel;
  home: THREE.Vector3;
  yaw: number;
  state: HeliState;
  dest: Dest | null;
  t: number;
  dur: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  cruise: number;
  prevYaw: number;
  descend: number;
  fromY: number;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class Heliport implements System {
  static spot = [503.5, 2, -123, 531, 2, -126]; // no static anchor: the heli may fly far away
  private disposed = false;
  private belt: BeltGround | null = null;
  private group = new THREE.Group();
  /** Run-only dressing (pad kit, windsock, hut): hidden at rest, shown while the pad is open. */
  private runGroup = new THREE.Group();
  private restRing: InstHandle | null = null;
  private padLive = false;
  private cols: RAPIER.Collider[] = [];
  private kit!: THREE.Mesh;
  private windsock!: THREE.Mesh;
  private windsockBase = new THREE.Vector3();
  private flood!: THREE.PointLight;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = '';
  private base = 0.18;
  private helis: TourHeli[] = [];
  private active: TourHeli | null = null;
  private wasVisible = false; private announced = false;
  private dispatching = false;
  private shiftT = 0; private flights: number[] = []; private flightIdx = 0;
  private sel = 0; private hold = 0; private shiftPay = 200;
  private _p = new THREE.Vector3(); private _q = new THREE.Vector3();
  private padLightMat = mats.unique({ color: 0x111111, emissive: 0x22ff66, emissiveIntensity: 1.8 });
  private liftCrate: InstHandle | null = null;
  private spotter: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private liftHud: HTMLDivElement | null = null; private lastLiftHud = '';
  private loading = false; private loadLeft = 0; private greenLifts = 0;
  private lastGreen = true; private liftAnim = 0;

  constructor(private game: Game) {
    (game as any).heliport = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffd45a;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.runGroup.name = 'heliport-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildRest();
    this.buildKit();
    this.buildFront();
    this.liftHud = document.createElement('div');
    this.liftHud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ffd0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.liftHud);
    this.buildColliders();
    for (const h of HOMES) {
      const model = buildHeli('civil');
      model.gun.visible = false;
      model.group.visible = false; // hidden until the pad is opened
      game.gfx.scene.add(model.group);
      const home = new THREE.Vector3(h.x, this.base + 1.75, h.z);
      model.group.position.copy(home); model.group.rotation.set(0, h.yaw, 0); // without this they stood at 0, 0 in the middle of the city until their first flight
      this.helis.push({ model, home, yaw: h.yaw, state: 'parked', dest: null, t: 0, dur: 1, from: home.clone(), to: home.clone(), cruise: 0, prevYaw: h.yaw, descend: 0, fromY: home.y });
    }
    this.flood = new THREE.PointLight(0xffd9a0, 0, 80, 1.6);
    this.flood.position.set(CX - 13, 7, CZ - 5.6);
    game.gfx.scene.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.belt = new BeltGround(game.gfx.scene, { name: 'HELIPORT', x0: 507, x1: 555, z0: -149, z1: -104, hole: [510, 550, -149, -109], gate: ['w', -126.5], path: [[505.6, -126.5]], floor: 'paving', edge: 'fence', trees: [[559, -147], [559, -106], [559, -126], [540, -154]], tree: 'bush', people: [[509, -128, 1.5], [509, -125, 3.1], [508, -134, 1.3], [508, -119, 3.1]] });
  }

  dispose() {
    this.disposed = true; this.loading = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    this.liftCrate?.remove(); this.liftCrate = null;
    this.padLightMat.dispose();
    this.liftHud?.remove(); this.liftHud = null;
    this.belt?.dispose(); this.belt = null;
    for (const h of this.helis) h.model.group.removeFromParent();
    this.helis.length = 0;
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
    this.restRing?.remove(); this.restRing = null;
    this.flood.removeFromParent();
    this.hint.remove(); this.hud.remove();
    this.group.removeFromParent();
    delete (this.game as any).heliport;
  }

  debug() {
    return { active: !!this.active || this.dispatching || this.loading, visible: this.group.visible, padLive: this.padLive, helis: this.helis.length,
      riding: this.helis.some((h) => h.state === 'flying' || h.state === 'arrived'), dispatching: this.dispatching,
      flight: this.flightIdx, dest: this.active?.dest?.name ?? '', loading: this.loading, greenLifts: this.greenLifts, green: this.greenNow() };
  }

  private dests(): Dest[] {
    const y = (x: number, z: number) => { try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ } return 0.18; };
    const roof = (this.game.city.baseJumpRoofs ?? []).find((r) => /meridian/i.test(r.name));
    return [
      { name: 'Isla Fortuna jetty', x: QUAY_HELI.x, y: y(QUAY_HELI.x, QUAY_HELI.z) + 1.75, z: QUAY_HELI.z },
      { name: 'Airport terminal', x: 833, y: y(833, 200) + 1.75, z: 200 },
      { name: 'Meridian Spire roof', x: roof?.x ?? -41, y: (roof?.roofY ?? 200) + 1.75, z: roof?.z ?? -123 },
    ];
  }

  private buildKit() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    // pad slab + apron ring + H-mark
    parts.push(part(new THREE.BoxGeometry(40, 0.4, 40), CX, b - 0.2, CZ, 0, 0, 0, 0x555a62));
    parts.push(part(new THREE.BoxGeometry(38, 0.08, 38), CX, b + 0.03, CZ, 0, 0, 0, 0x7d828a));
    for (const s of [-1, 1]) {
      parts.push(part(new THREE.BoxGeometry(38, 0.06, 1.2), CX, b + 0.06, CZ + s * 18.4, 0, 0, 0, 0xf2b705));
      parts.push(part(new THREE.BoxGeometry(1.2, 0.06, 38), CX + s * 18.4, b + 0.06, CZ, 0, 0, 0, 0xf2b705));
    }
    parts.push(part(new THREE.BoxGeometry(1.6, 0.07, 9), CX - 1, b + 0.06, CZ, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(1.6, 0.07, 9), CX + 1, b + 0.06, CZ, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(3.6, 0.07, 1.6), CX, b + 0.06, CZ, 0, 0, 0, 0xffffff));
    // windsock pole
    parts.push(part(new THREE.CylinderGeometry(0.09, 0.12, 6, 8), CX + 14, b + 3, CZ - 14, 0, 0, 0, 0x9aa2ad));
    this.windsockBase.set(CX + 14, b + 5.7, CZ - 14);
    // terminal hut (12 x 8, front faces -z)
    const hx = CX - 13, hz = CZ;
    parts.push(part(new THREE.BoxGeometry(12, 0.3, 8), hx, b + 0.15, hz, 0, 0, 0, 0x6e6257));
    parts.push(part(new THREE.BoxGeometry(12.4, 0.25, 8.4), hx, b + 3.15, hz, 0, 0, 0, 0x2e3238));
    for (const sx of [-1, 1]) parts.push(part(new THREE.BoxGeometry(0.3, 3, 8), hx + sx * 6, b + 1.65, hz, 0, 0, 0, 0xb08d5a));
    parts.push(part(new THREE.BoxGeometry(12, 3, 0.3), hx, b + 1.65, hz + 4, 0, 0, 0, 0xb08d5a));
    for (const sz of [-1, 1]) parts.push(part(new THREE.BoxGeometry(4.6, 3, 0.3), hx + sz * 3.7, b + 1.65, hz - 4, 0, 0, 0, 0xb08d5a));
    parts.push(part(new THREE.BoxGeometry(2.4, 2.4, 0.2), hx, b + 1.35, hz - 4.05, 0, 0, 0, 0x20303e));
    parts.push(part(new THREE.BoxGeometry(4, 0.9, 0.4), hx, b + 2.7, hz - 4.1, 0, 0, 0, 0xffd45a));
    // dispatch desk + boards outside the front
    parts.push(part(new THREE.BoxGeometry(3, 1, 1.2), DESK.x, b + 0.5, DESK.z, 0, 0, 0, 0x3a4a5a));
    parts.push(part(new THREE.BoxGeometry(3.2, 0.08, 1.4), DESK.x, b + 1.02, DESK.z, 0, 0, 0, 0x8a6a3a));
    for (let i = 0; i < 3; i++) parts.push(part(new THREE.BoxGeometry(1.1, 0.9, 0.1), DESK.x - 1.2 + i * 1.2, b + 1.7, DESK.z - 0.4, 0, 0, 0, i === 0 ? 0xffd45a : 0xdfe6ee));
    // fuel drums + fence posts + floodlight poles
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.CylinderGeometry(0.42, 0.42, 1.1, 10), CX + 16.5, b + 0.55, CZ - 8 + i * 1.4, 0, 0, 0, i % 2 ? 0xc22a22 : 0x2b6cc4));
    for (let i = 0; i < 10; i++) {
      parts.push(part(new THREE.BoxGeometry(0.18, 1.4, 0.18), CX - 19.5 + i * 4.3, b + 0.7, CZ - 19.5, 0, 0, 0, 0x8a929c));
      parts.push(part(new THREE.BoxGeometry(0.18, 1.4, 0.18), CX - 19.5 + i * 4.3, b + 0.7, CZ + 19.5, 0, 0, 0, 0x8a929c));
    }
    for (const s of [-1, 1]) parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 6.5, 8), CX + s * 17, b + 3.25, CZ - 16, 0, 0, 0, 0x9aa2ad));
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    this.kit.castShadow = true; this.kit.receiveShadow = true;
    this.runGroup.add(this.kit);
    const sock = new THREE.Mesh(new THREE.ConeGeometry(0.5, 2.6, 8), new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.7 }));
    sock.rotation.z = -Math.PI / 2;
    sock.position.copy(this.windsockBase).add(new THREE.Vector3(1.3, 0, 0));
    this.windsock = sock;
    this.runGroup.add(sock);
  }

  /** At rest a visitor sees only this: a HELIPORT sign, a 2.5 m ring and a small pavement. */
  private buildRest() {
    const slab = new THREE.Mesh(new THREE.BoxGeometry(5, 0.08, 5), mats.std({ color: 0xb8b0a0, roughness: 0.9 }));
    slab.position.set(CX, this.base + 0.04, CZ); slab.name = 'heliport-pavement'; slab.receiveShadow = true;
    this.group.add(slab);
    props.add(this.group, 'sign', { x: CX, y: this.base, z: CZ + 2.5, rotY: Math.PI, text: 'HELIPORT', color: 0xffd45a });
    this.restRing = inst.add('ring', { x: CX, y: this.base + 0.08, z: CZ, scale: 1.25, color: 0xffd45a, owner: this.group });
  }

  /** Pad front (always visible): coral-edged sand disc, brass light mast with the cycling pad light, neon sign, spotter, parked car. */
  private buildFront() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(4.6, 4.9, 0.24, 24), MAST.x, b + 0.12, MAST.z, 0, 0, 0, 0xe8c98a));
    parts.push(part(new THREE.CylinderGeometry(3.6, 3.6, 0.1, 24), MAST.x, b + 0.27, MAST.z, 0, 0, 0, 0x2ec4b6));
    parts.push(part(new THREE.TorusGeometry(4.45, 0.2, 8, 28), MAST.x, b + 0.28, MAST.z, Math.PI / 2, 0, 0, 0xff6b5e));
    parts.push(part(new THREE.BoxGeometry(1.2, 0.5, 1.2), MAST.x, b + 0.5, MAST.z, 0, 0, 0, 0x2ec4b6));
    parts.push(part(new THREE.CylinderGeometry(0.12, 0.16, 6, 8), MAST.x, b + 3.5, MAST.z, 0, 0, 0, 0xc9a227));
    parts.push(part(new THREE.BoxGeometry(1.6, 0.14, 0.14), MAST.x, b + 6.4, MAST.z, 0, 0, 0, 0xc9a227));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.35, 0.5), MAST.x, b + 6.55, MAST.z, 0, 0, 0, 0xff6b5e));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.25 }));
      mesh.castShadow = true; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.34, 12, 10), this.padLightMat);
    bulb.position.set(MAST.x, b + 6.1, MAST.z); bulb.castShadow = false;
    this.group.add(bulb);
    this.liftCrate = inst.add('box', { x: MAST.x + 2.4, y: b + 0.55, z: MAST.z + 1.6, sx: 1.1, sy: 1.1, sz: 1.1, color: 0xb08d5a, owner: this.group });
    props.add(this.group, 'neon', { x: MAST.x - 0.7, y: b + 5.1, z: MAST.z, rotY: -Math.PI / 2, text: 'HELIPORT', color: 0x2ec4b6 });
    props.add(this.group, 'lamp', { x: MAST.x + 4.5, y: b, z: MAST.z + 4.5 });
    props.add(this.group, 'desk', { x: MAST.x - 2.6, y: b, z: MAST.z + 2.4, rotY: -Math.PI / 2, text: 'GREEN LIFT', color: 0x2ec4b6 });
    props.add(this.group, 'crates', { x: MAST.x + 3.6, y: b, z: MAST.z - 3.2, rotY: 0.4 });
    props.add(this.group, 'floodlight', { x: MAST.x - 4.2, y: b, z: MAST.z - 4.2, rotY: Math.PI / 4 });
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(511, 0.9, -120), Math.PI / 2, 0x1aa8a0);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.spotter = new CharacterModel(MODELS.man);
    this.spotter.applyLook(randomLook('worker', false, () => 0.37));
    this.spotter.object.position.set(MAST.x + 1.4, b, MAST.z + 0.6);
    this.spotter.object.rotation.y = Math.PI * 0.75;
    this.spotter.whenReady.then(() => this.spotter?.play('idle', 0)).catch(() => {});
    this.group.add(this.spotter.object);
  }

  private greenNow() { return (this.game.time % (LIGHT_S * 2)) < LIGHT_S; }

  private setLiftHud(s: string) {
    if (s === this.lastLiftHud || !this.liftHud) return;
    this.lastLiftHud = s; this.liftHud.textContent = s; this.liftHud.style.display = s ? '' : 'none';
  }

  private startLoad() {
    if (this.loading || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'heliport green lift')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.loading = true; this.loadLeft = LOAD_S; this.greenLifts = 0;
    this.game.bus.emit('toast', { big: 'GREEN LIFT LOAD', small: `Lift 6 crates on green - ${LOAD_S} seconds` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(MAST.x, 1, MAST.z) });
  }

  private workCrate() {
    if (!this.loading || this.disposed) return;
    if (this.greenNow()) {
      this.greenLifts++; this.liftAnim = 1.2;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'heliport green lift' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(MAST.x, 1, MAST.z) });
      if (this.greenLifts >= LOAD_GOAL) {
        this.loading = false;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'heliport load banked' });
        this.game.bus.emit('toast', { big: 'LOAD BANKED!', small: `6 green lifts - +${PAY.job} dollars` });
        this.setLiftHud('');
      }
    } else {
      this.loadLeft -= 10;
      this.game.hud.toast('AMBER CRATE', 'Wrong light - 10 seconds lost');
      if (this.loadLeft <= 0) { this.loading = false; this.setLiftHud(''); }
    }
  }

  busy() { return this.loading || this.dispatching; }

  private openPad() {
    if (this.padLive) return;
    this.padLive = true;
    this.runGroup.visible = true;
    for (const c of this.cols) c.setEnabled(true);
    for (const h of this.helis) if (h.state === 'parked') h.model.group.visible = true;
    this.game.bus.emit('toast', { big: 'HELIPORT OPEN', small: '1/2/3 beside a heli for a hop - E at the desk for dispatch' });
  }

  private closePad() {
    if (!this.padLive) return;
    this.padLive = false;
    this.runGroup.visible = false;
    for (const c of this.cols) c.setEnabled(false);
    for (const h of this.helis) if (h.state === 'parked') h.model.group.visible = false;
    this.setHint('');
  }

  private buildColliders() {
    const w = this.game.world, b = this.base;
    try {
      this.cols.push(w.createCollider(RAPIER.ColliderDesc.cuboid(6, 1.6, 4).setTranslation(CX - 13, b + 1.6, CZ).setFriction(0.9)));
      this.cols.push(w.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.55, 0.6).setTranslation(DESK.x, b + 0.55, DESK.z).setFriction(0.9)));
      for (let i = 0; i < 4; i++) this.cols.push(w.createCollider(RAPIER.ColliderDesc.cylinder(1.1, 0.42).setTranslation(CX + 16.5, b + 0.55, CZ - 8 + i * 1.4)));
      for (const c of this.cols) c.setEnabled(false); // pad closed at rest
    } catch { /* colliders are best-effort */ }
  }

  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
  }
  private setHud(text: string) {
    if (text === this.lastHud) return;
    this.lastHud = text; this.hud.textContent = text; this.hud.style.opacity = text ? '1' : '0';
  }

  private flightPoint(h: TourHeli, t: number, out: THREE.Vector3) {
    const e = t * t * (3 - 2 * t);
    out.lerpVectors(h.from, h.to, e);
    const dx = h.to.x - h.from.x, dz = h.to.z - h.from.z;
    const len = Math.hypot(dx, dz) || 1;
    const bow = Math.sin(Math.PI * t) * Math.min(60, len * 0.06);
    out.x += (-dz / len) * bow; out.z += (dx / len) * bow;
    out.y = THREE.MathUtils.lerp(h.from.y, h.to.y, e) + Math.sin(Math.PI * t) * Math.max(0, h.cruise - Math.max(h.from.y, h.to.y));
    return out;
  }

  private board(h: TourHeli, dest: Dest) {
    const g = this.game, p = g.player;
    if (p.cash < FARE) { g.bus.emit('toast', { big: 'HELIPORT', small: `Ride is ${FARE} dollars` }); return; }
    g.bus.emit('cash', { amount: -FARE, reason: 'heliport ride' });
    h.state = 'flying'; h.dest = dest; h.t = 0;
    h.from.copy(h.model.group.position); h.to.set(dest.x, dest.y, dest.z);
    const d = Math.hypot(dest.x - h.from.x, dest.z - h.from.z);
    h.dur = THREE.MathUtils.clamp(d / 52, 18, 90);
    h.cruise = Math.max(h.from.y, dest.y) + 55;
    h.prevYaw = h.yaw; this.active = h;
    p.body.setEnabled(false); p.mesh.visible = false;
    g.bus.emit('toast', { big: 'HELIPORT', small: `Flying to ${dest.name} - sit back` });
    this.setHint('');
  }

  private alight(h: TourHeli) {
    const g = this.game, p = g.player;
    const right = this._p.set(-1, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), h.yaw);
    const px = h.model.group.position.x + right.x * 3.3, pz = h.model.group.position.z + right.z * 3.3;
    const feetY = h.model.group.position.y - 1.75;
    p.body.setEnabled(true);
    p.body.setTranslation({ x: px, y: feetY + Player.HALF_H + Player.RADIUS + 0.05, z: pz }, true);
    p.velocity.set(0, 0, 0); p.position.set(px, feetY, pz);
    p.facing = Math.atan2(-right.x, -right.z); p.mesh.visible = true;
    const hour = g.gfx.timeOfDay;
    if (hour >= 19) { g.bus.emit('cash', { amount: SUNSET_BONUS, reason: 'sunset bonus' }); g.bus.emit('toast', { big: 'SUNSET BONUS!', small: `+${SUNSET_BONUS} dollars - golden hour landing` }); }
    else g.bus.emit('toast', { big: 'ARRIVED', small: h.dest?.name ?? 'Destination' });
    h.state = 'returning'; h.dest = null; h.t = 0;
    h.from.copy(h.model.group.position); h.to.copy(h.home);
    h.dur = THREE.MathUtils.clamp(Math.hypot(h.home.x - h.from.x, h.home.z - h.from.z) / 55, 12, 45);
    h.cruise = Math.max(h.from.y, h.home.y) + 40; h.prevYaw = h.yaw;
    this.active = null; this.setHud(''); this.setHint('');
  }

  private abortRide() {
    const h = this.active; if (!h) return;
    const g = this.game, p = g.player;
    p.body.setEnabled(true); p.mesh.visible = true; p.velocity.set(0, 0, 0);
    p.body.setTranslation({ x: p.position.x, y: p.position.y + Player.HALF_H + Player.RADIUS + 0.05, z: p.position.z }, true);
    h.state = 'returning'; h.dest = null; h.t = 0;
    h.from.copy(h.model.group.position); h.to.copy(h.home);
    h.dur = 20; h.cruise = Math.max(h.from.y, h.home.y) + 35; h.prevYaw = h.yaw;
    this.active = null; this.setHud('');
  }

  private startDispatch() {
    const g = this.game;
    this.padLive = true; this.runGroup.visible = true;
    this.dispatching = true; this.shiftT = 0; this.flightIdx = 0; this.sel = 0; this.hold = 0;
    this.flights = [];
    let last = -1;
    for (let i = 0; i < 6; i++) { let d = Math.floor(Math.random() * 3); if (d === last) d = (d + 1) % 3; last = d; this.flights.push(d); }
    this.shiftPay = 150 + Math.floor(Math.random() * 151);
    g.bus.emit('toast', { big: 'DISPATCH SHIFT', small: 'A/D pick the board, hold E 1 s to check each flight' });
  }

  private endDispatch(pay: number, reason: string) {
    this.dispatching = false; this.hold = 0; this.setHud('');
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'heliport dispatch' });
    this.game.bus.emit('toast', { big: pay > 0 ? 'SHIFT COMPLETE!' : 'SHIFT OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateHeli(h: TourHeli, dt: number) {
    const g = this.game;
    if (h.state === 'parked') {
      animateHeli(h.model, 0.12, g.time, dt);
      return;
    }
    if (h.state === 'flying') {
      if (g.dead) { this.abortRide(); return; }
      h.t += dt / h.dur;
      if (h.t >= 1) {
        h.t = 1; h.state = 'arrived'; h.descend = 0; h.fromY = h.model.group.position.y;
        this.setHint('E - Alight here');
        return;
      }
      const prev = this._q.copy(h.model.group.position);
      this.flightPoint(h, h.t, h.model.group.position);
      const dx = h.model.group.position.x - prev.x, dz = h.model.group.position.z - prev.z;
      if (dx * dx + dz * dz > 1e-6) {
        const yaw = Math.atan2(dx, dz);
        let dy = yaw - h.prevYaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        h.yaw += dy * Math.min(1, 3 * dt);
        h.model.group.rotation.set(THREE.MathUtils.clamp(-dy * 2.2, -0.35, 0.35), h.yaw, THREE.MathUtils.clamp(-dy * 1.4, -0.3, 0.3), 'YXZ');
        h.prevYaw = h.yaw;
      }
      animateHeli(h.model, 1, g.time, dt);
      const p = g.player;
      p.position.copy(h.model.group.position);
      p.body.setTranslation({ x: h.model.group.position.x, y: h.model.group.position.y + Player.HALF_H + Player.RADIUS, z: h.model.group.position.z }, false);
      p.velocity.set(0, 0, 0);
      this.setHud(`${h.dest?.name ?? ''}  ·  ${Math.round((1 - h.t) * h.dur)}s  ·  ALT ${Math.max(0, Math.round(h.model.group.position.y))} m`);
      return;
    }
    if (h.state === 'arrived') {
      h.descend += dt;
      const k = Math.min(1, h.descend / 2.5);
      h.model.group.position.y = THREE.MathUtils.lerp(h.fromY, h.to.y, k * k * (3 - 2 * k));
      h.model.group.rotation.set(0, h.yaw, 0, 'YXZ');
      animateHeli(h.model, Math.max(0.15, 1 - k), g.time, dt);
      if (h.descend > 2.5 && g.input.pressed('KeyE')) { g.input.consume('KeyE'); this.alight(h); }
      return;
    }
    // returning (empty)
    h.t += dt / h.dur;
    if (h.t >= 1) {
      h.state = 'parked'; h.model.group.position.copy(h.home);
      h.model.group.rotation.set(0, h.yaw, 0, 'YXZ');
      return;
    }
    const prev = this._q.copy(h.model.group.position);
    this.flightPoint(h, h.t, h.model.group.position);
    const dx = h.model.group.position.x - prev.x, dz = h.model.group.position.z - prev.z;
    if (dx * dx + dz * dz > 1e-6) {
      const yaw = Math.atan2(dx, dz);
      let dy = yaw - h.prevYaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      h.yaw += dy * Math.min(1, 3 * dt);
      h.model.group.rotation.set(0, h.yaw, THREE.MathUtils.clamp(-dy * 1.4, -0.3, 0.3), 'YXZ');
      h.prevYaw = h.yaw;
    }
    animateHeli(h.model, 1, g.time, dt);
  }

  private updateDispatch(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    this.shiftT += dt;
    const names = ['Isla Fortuna', 'Airport', 'Meridian Spire'];
    if (this.dist(DESK.x, DESK.z) > 4) { this.endDispatch(0, 'Left the desk'); return; }
    if (this.shiftT >= 300) { this.endDispatch(this.flightIdx >= 6 ? this.shiftPay : 0, 'Shift clock ran out'); return; }
    if (inp.pressed('KeyA')) { this.sel = (this.sel + 2) % 3; this.hold = 0; }
    if (inp.pressed('KeyD')) { this.sel = (this.sel + 1) % 3; this.hold = 0; }
    if (inp.down('KeyE')) {
      this.hold += dt;
      if (this.hold >= 1) {
        this.hold = 0;
        if (this.sel === this.flights[this.flightIdx]) {
          this.flightIdx++;
          if (this.flightIdx >= 6) this.endDispatch(this.shiftPay, 'All 6 flights checked');
          else g.bus.emit('toast', { big: `FLIGHT ${this.flightIdx}/6 CHECKED`, small: `Next: ${names[this.flights[this.flightIdx]]}` });
        } else {
          g.shake += 0.03;
          g.bus.emit('toast', { big: 'WRONG BOARD!', small: 'That is not the next flight - check again' });
        }
      }
    } else this.hold = 0;
    const left = Math.max(0, 300 - this.shiftT);
    this.setHud(`DISPATCH  ${this.flightIdx}/6  ·  ${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}\nNEXT ${names[this.flights[this.flightIdx]]}  ·  PICKED ${names[this.sel]}  ·  ${this.hold.toFixed(1)}s`);
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (this.belt && !this.padLive) this.belt.root.visible = false; // lot ground only while the pad is open
    if (dt <= 0) return;
    const g = this.game, p = g.player;
    const nearPad = this.dist(CX, CZ) <= 600;
    const anyActive = this.helis.some((h) => h.state !== 'parked');
    const vis = nearPad || anyActive;
    if (this.wasVisible !== vis) { this.wasVisible = vis; this.group.visible = vis; if (!vis && !anyActive) this.setHint(''); }
    this.runGroup.visible = this.padLive;
    this.flood.intensity = this.padLive ? g.gfx.night * 90 : 0;
    this.windsock.rotation.y = Math.sin(g.time * 0.3) * 0.6 + Math.sin(g.time * 0.07) * 1.2;
    const cam = g.gfx.camera.position;
    if ((cam.x - MAST.x) ** 2 + (cam.z - MAST.z) ** 2 < 300 * 300) {
      const green = this.greenNow();
      if (green !== this.lastGreen) {
        this.lastGreen = green;
        this.padLightMat.emissive.setHex(green ? 0x22ff66 : 0xffaa22);
        this.padLightMat.emissiveIntensity = green ? 1.8 : 1.2;
      }
      if (this.spotter && (cam.x - MAST.x) ** 2 + (cam.z - MAST.z) ** 2 < 120 * 120) this.spotter.update(dt);
      if (this.liftAnim > 0) {
        this.liftAnim -= dt;
        const k = Math.max(0, this.liftAnim / 1.2);
        this.liftCrate?.set(MAST.x + 2.4, this.base + 0.55 + (1 - k) * 3, MAST.z + 1.6, 1.1);
      }
      if (this.loading) {
        this.loadLeft -= dt;
        if (this.loadLeft <= 0) { this.loading = false; this.setLiftHud(''); g.hud.toast('LOAD EXPIRED', `${this.greenLifts}/6 green lifts`); }
        else this.setLiftHud(`GREEN LIFT ${this.greenLifts}/6 - ${Math.ceil(this.loadLeft)}s - ${green ? 'GREEN, hold the prompt' : 'AMBER, wait'}`);
      } else this.setLiftHud('');
    }
    for (const h of this.helis) this.updateHeli(h, dt);
    for (const h of this.helis) h.model.group.visible = this.padLive || h.state !== 'parked';
    if (this.padLive && !this.dispatching && !anyActive && this.dist(CX, CZ) > 60) this.closePad();
    if (!nearPad && !anyActive && !this.dispatching) return;
    if (nearPad && !this.announced) { this.announced = true; g.bus.emit('toast', { big: 'BAYLINE HELIPORT', small: '1/2/3 beside a heli for a hop - E at the desk for dispatch' }); }
    if (nearPad && !anyActive) g.frameBlips.push({ x: CX, z: CZ, color: '#ffd45a', size: 1.4 });
    if (this.dispatching) { this.updateDispatch(dt); return; }
    if (this.active && (this.active.state === 'flying' || this.active.state === 'arrived')) return;
    if (!nearPad || p.vehicle || g.dead || (g as any).flying) { this.setHint(''); return; }
    if (this.dist(MAST.x, MAST.z) < 4.5) {
      const green = this.greenNow();
      if (this.loading) {
        (g as any).interact?.offer({ id: 'heliport-green-lift', x: MAST.x, y: 1, z: MAST.z, r: 4.5, priority: 8, hold: 1,
          label: green ? `Lift crate on green - +${PAY.petty} dollars` : 'Amber - hold only on green, amber costs 10 s', act: () => this.workCrate() });
      } else {
        (g as any).interact?.offer({ id: 'heliport-green-lift-start', x: MAST.x, y: 1, z: MAST.z, r: 4.5, priority: 8,
          label: `Start Green Lift - ${PAY.petty} dollars, 6 on green pay ${PAY.job}`, act: () => this.startLoad() });
      }
      return;
    }
    if (!this.padLive) {
      // At rest: only the sign and ring. Open the pad to bring out the helis and kit.
      if (g.gfx.timeOfDay >= 6 && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
        (g as any).interact?.offer({ id: 'heliport-open', x: CX, y: 1, z: CZ, r: 6, priority: 4, label: 'Open the heliport pad - 1/2/3 beside a heli, E at the desk', act: () => this.openPad() });
      } else this.setHint('');
      return;
    }
    const parked = this.helis.filter((h) => h.state === 'parked');
    const nearHeli = parked.find((h) => Math.hypot(p.position.x - h.model.group.position.x, p.position.z - h.model.group.position.z) < 5.5);
    const nearDesk = this.dist(DESK.x, DESK.z) < 3.2;
    if (nearHeli) {
      const ds = this.dests();
      this.setHint(`1 - ${ds[0].name} (${FARE} dollars)\n2 - ${ds[1].name} (${FARE} dollars)\n3 - ${ds[2].name} (${FARE} dollars)`);
      if (g.input.pressed('Digit1')) { g.input.consume('Digit1'); this.board(nearHeli, ds[0]); }
      else if (g.input.pressed('Digit2')) { g.input.consume('Digit2'); this.board(nearHeli, ds[1]); }
      else if (g.input.pressed('Digit3')) { g.input.consume('Digit3'); this.board(nearHeli, ds[2]); }
    } else if (nearDesk) {
      this.setHint(`E - Dispatch shift, 5 min, 150-300 dollars`);
      if (g.input.pressed('KeyE')) { g.input.consume('KeyE'); this.startDispatch(); }
    } else this.setHint('');
  }
}
