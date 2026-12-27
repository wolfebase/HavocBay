import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { charge } from '../core/Wallet';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -630, CZ = 330;
const NEAR = 300;
const DURATION = 120;
const SPREAD_TIME = 50;
const NEED = 6;
const POOL_X = -638.5;
const CAR_X = -644, CAR_Z = 330;
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return tint(new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z), hex);
}

export class RustDocksIceSpill implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: ReturnType<typeof inst.add>;
  private front: THREE.Mesh;
  private pool: THREE.Mesh;
  private lampHead: THREE.Mesh;
  private poolMat = mats.uniqueBasic({ color: 0x2fc4d8, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
  private lampMat = mats.unique({ color: 0x111111, emissive: 0xffc36b, emissiveIntensity: 1.4, roughness: 0.4 });
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private liveT = 0;
  private rides = 0;
  private shownSpread = -1;
  private blip = { x: CX, z: CZ, color: '#7fd8ff', size: 9 };

  constructor(private game: Game) {
    (game as any).rustDocksIceSpill = this;
    this.group.name = 'rust-docks-ice-spill';
    this.liveGroup.name = 'rust-docks-ice-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);

    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 336.5, rotY: Math.PI, text: 'ICE', color: 0x7fd8ff });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.8, color: 0x7fd8ff, owner: this.group });

    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const z = 326 + i * 2.6, h = 1.1 + (i % 2) * 0.45;
      parts.push(box(2.2, h, 1.9, -636.5, h / 2, z, i % 2 ? 0x9fe8ff : 0xdff4ff));
      parts.push(box(2.6, 0.35, 2.3, -636.5, h + 0.17, z, 0x6fc8e8));
    }
    parts.push(box(3.2, 0.5, 13.4, -636.5, 0.25, 330, 0x8a4a33));
    parts.push(box(0.5, 3.1, 0.5, -636.5, 1.55, 330, 0x3a3d42));
    for (const z of [326.5, 333.5]) {
      parts.push(box(17, 0.4, 0.45, -630, 0.2, z, 0xbfeaff));
      parts.push(box(17, 0.35, 0.35, -630, 0.62, z, 0x8fd0e8));
      for (let x = -638; x <= -622; x += 2.2) parts.push(box(0.45, 0.14, 0.9, x, 0.07, z, 0x9a5a38));
    }
    parts.push(box(0.5, 0.9, 0.5, -638.5, 0.45, 324, 0x3a3d42));
    parts.push(box(0.5, 0.9, 0.5, -638.5, 0.45, 336, 0x3a3d42));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    this.front = new THREE.Mesh(geo!, mats.std({ vertexColors: true, roughness: 0.32, metalness: 0.1 }));
    this.front.castShadow = false; this.front.receiveShadow = true;
    this.front.matrixAutoUpdate = false; this.front.updateMatrix();
    this.liveGroup.add(this.front);

    const poolGeo = new THREE.PlaneGeometry(1, 8.4).rotateX(-Math.PI / 2).translate(0.5, 0, 0);
    this.pool = new THREE.Mesh(poolGeo, this.poolMat);
    this.pool.position.set(POOL_X, 0.04, CZ);
    this.pool.renderOrder = 1;
    this.liveGroup.add(this.pool);

    const lampGeo = new THREE.SphereGeometry(0.28, 10, 8);
    this.lampHead = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampHead.position.set(-636.5, 3.3, CZ);
    this.liveGroup.add(this.lampHead);

    props.add(this.liveGroup, 'lamp', { x: -622, z: 336 });
    props.add(this.liveGroup, 'floodlight', { x: -622, z: 324, rotY: Math.PI });
    props.add(this.liveGroup, 'cones', { x: -638, z: 336.5, rotY: Math.PI / 2, color: 0xd8322a });
    props.add(this.liveGroup, 'crates', { x: -623.5, z: 327.5 });
    props.add(this.liveGroup, 'barrier', { x: -634, z: 323.5 });

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy() { return this.live; }
  start() { if (!this.live && !this.disposed) this.startSpill(); }
  stop() { if (this.live) this.endSpill(false); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1.2, CZ) }); } catch { /* optional */ }
  }

  private spreading(): boolean { return this.live && this.liveT < SPREAD_TIME; }

  private startSpill() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'ice spill')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to open the spill`);
      return;
    }
    this.live = true; this.liveT = 0; this.rides = 0; this.shownSpread = -1;
    this.liveGroup.visible = true;
    if (!this.car || this.car.destroyed) {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), 0, 0x7fb8c8);
      v.input.handbrake = true;
      this.car = v;
    }
    this.game.hud.toast('ICE SPILL OPEN', `Ride the spread - 6 clean rides pay ${PAY.job} dollars`);
    this.snd('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', 0.6);
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-ice-spill', text: 'Ride the ice spread' });
  }

  private endSpill(ok: boolean) {
    const was = this.live;
    this.live = false;
    this.liveGroup.visible = false;
    this.setHud('');
    this.removeCar();
    if (!was) return;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-ice-spill' });
      this.game.hud.toast('SPILL BANKED', `6 clean spread rides - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-ice-spill' });
      this.game.hud.toast('POOL WENT STILL', `${this.rides} of ${NEED} clean spread rides`);
    }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private ride() {
    if (!this.live) return;
    if (this.spreading()) {
      this.rides++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'clean spread ride' });
      this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.55);
      if (this.rides >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean spread rides' });
        this.endSpill(true);
      } else {
        this.game.hud.toast(`CLEAN RIDE ${this.rides}/${NEED}`, `+${PAY.petty} dollars - pool still spreading`);
      }
    } else {
      this.liveT += 10;
      this.snd('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
      this.game.hud.toast('STILL POOL', 'No slide once the spread stops - costs 10 s');
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz <= NEAR * NEAR;
    if (!this.group.visible) return;

    if (this.live) {
      this.liveT += Math.min(dt, 0.05);
      if (this.liveT >= DURATION) { this.endSpill(false); return; }
      const spread = Math.min(1, this.liveT / SPREAD_TIME);
      const shown = Math.round(spread * 100);
      if (shown !== this.shownSpread) {
        this.shownSpread = shown;
        this.pool.scale.x = 1 + spread * 17;
      }
      this.lampMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 5) * 0.7;
      this.game.frameBlips.push(this.blip);
      this.setHud(this.spreading()
        ? `SPREAD RIDE ${this.rides}/${NEED} - pool spreading, ${Math.ceil(DURATION - this.liveT)}s left`
        : `POOL STILL ${this.rides}/${NEED} - a ride now costs 10 s, ${Math.ceil(DURATION - this.liveT)}s left`);
    } else {
      this.setHud('');
    }

    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!interact || this.game.player.vehicle || this.game.dead) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 49) return;
    if (!this.live) {
      interact.offer({ id: 'rust-docks-ice-start', x: CX, y: 1, z: CZ, r: 7, priority: 3,
        label: `Open the ice spill - ${PAY.petty} dollars, 6 spread rides pay ${PAY.job}`, act: () => this.startSpill() });
    } else {
      interact.offer({ id: 'rust-docks-ice-ride', x: CX, y: 1, z: CZ, r: 7, priority: 5,
        label: this.spreading() ? `Ride the spread - ${this.rides}/${NEED} clean` : `Ride the still pool - costs 10 s`, act: () => this.ride() });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, rides: this.rides, spreading: this.spreading(), liveT: Math.round(this.liveT), duration: DURATION };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.front.geometry.dispose();
    this.pool.geometry.dispose();
    this.lampHead.geometry.dispose();
    this.poolMat.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).rustDocksIceSpill;
  }
}
