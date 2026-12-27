/**
 * S4264 - Palm Heli Lift: the wash is the load.
 * The rotor wash blows in gusts and dies to calm air. A crate only lifts
 * clean while the wash blows; loading in calm air costs 10 s and drops it.
 * 6 clean loads in 150 s bank PAY.job. Entry is PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 372, CZ = -480; // pavement north of street z = -492, 12 m off the line
const NEAR = 300;
const LOAD_S = 150, NEED = 6, MISS_COST = 10;
const RAIL_Y = 3.6, LEN = 2.5, DOCK_Y = 0.45;
const CORAL = 0xff6a4d, TURQ = 0x2fe8d8, SAND = 0xd8c9a8, DARK = 0x33363d, STUCCO = 0xe9ddc3;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class PalmHeliLift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private pivot = new THREE.Group();
  private restRing: InstHandle;
  private lampMat = mats.unique({ color: 0x111111, emissive: 0x2fe8d8, emissiveIntensity: 0.3 });
  private lamp!: THREE.Mesh;
  private lampGeo!: THREE.BoxGeometry;
  private staticGeo: THREE.BufferGeometry | null = null;
  private staticMat: THREE.MeshStandardMaterial | null = null;
  private crateGeo: THREE.BufferGeometry | null = null;
  private dock: THREE.Mesh | null = null;
  private dockGeo: THREE.BufferGeometry | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#2fe8d8', size: 9 };
  private live = false;
  private deadline = 0;
  private level = 0;
  private crateOut = false;
  private resetT = 0;
  private wash = 0; // 0 = calm, 1 = full wash
  private blowing = false;
  private washT = 0;
  private lastBlowing: boolean | null = null;
  private acc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).palmHeliLift = this;
    this.group.name = 'palm-heli-lift';
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildLamp();
    this.buildCrate();
    this.pivot.position.set(CX, RAIL_Y, CZ);
    this.pivot.visible = false;
    this.group.add(this.pivot);
    // At rest: only the HELI sign (coral) and one 2.5 m ring.
    props.add(this.group, 'neon', { x: CX - 4.5, y: 3.6, z: CZ, rotY: -Math.PI / 2, text: 'HELI', color: 0xff6a4d });
    props.add(this.group, 'lamp', { x: CX + 6, z: CZ + 2, color: 0x2fe8d8 });
    props.add(this.group, 'floodlight', { x: CX - 6, z: CZ + 2.5, color: 0xffd98a });
    props.add(this.group, 'crates', { x: CX + 5.5, z: CZ + 4, rotY: 0.3, color: 0xff6a4d });
    props.add(this.group, 'barrier', { x: CX - 6.5, z: CZ + 3.5, rotY: 0.4, color: 0xff6a4d });
    props.add(this.group, 'cones', { x: CX - 2, z: CZ + 7.5, rotY: 0, color: 0xff7722 });
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0x2fe8d8, owner: this.group });
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 9, 0.9, -482.5), Math.PI / 2, 0x2fb8c8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9df5ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less */ }
  }

  private part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
    const t = g.toNonIndexed();
    if (rx) t.rotateX(rx); if (ry) t.rotateY(ry); if (rz) t.rotateZ(rz);
    t.translate(x, y, z); parts.push(tint(t, hex));
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    // Stucco heli front facing -x (show camera): coral band, turquoise trim.
    this.part(parts, new THREE.BoxGeometry(0.3, 3.6, 5.2), CX - 4.2, 1.8, CZ, STUCCO);
    this.part(parts, new THREE.BoxGeometry(0.34, 0.9, 5.2), CX - 4.2, 3.15, CZ, CORAL);
    this.part(parts, new THREE.BoxGeometry(0.42, 0.6, 5.4), CX - 4.2, 0.3, CZ, DARK);
    this.part(parts, new THREE.BoxGeometry(0.36, 0.22, 5.2), CX - 4.2, 2.55, CZ, TURQ);
    this.part(parts, new THREE.BoxGeometry(0.36, 0.22, 1.4), CX - 4.2, 1.35, CZ - 1.8, TURQ);
    this.part(parts, new THREE.BoxGeometry(0.36, 0.22, 1.4), CX - 4.2, 1.35, CZ + 1.8, TURQ);
    this.part(parts, new THREE.BoxGeometry(0.5, 0.3, 5.6), CX - 4.2, 3.8, CZ, DARK);
    // Pad platform and edge rails.
    this.part(parts, new THREE.BoxGeometry(7.4, 0.35, 7.4), CX, 0.18, CZ, SAND);
    this.part(parts, new THREE.BoxGeometry(7.6, 0.14, 0.4), CX, 0.38, CZ - 3.6, TURQ);
    this.part(parts, new THREE.BoxGeometry(7.6, 0.14, 0.4), CX, 0.38, CZ + 3.6, TURQ);
    this.part(parts, new THREE.BoxGeometry(0.4, 0.14, 7.6), CX - 3.6, 0.38, CZ, TURQ);
    this.part(parts, new THREE.BoxGeometry(0.4, 0.14, 7.6), CX + 3.6, 0.38, CZ, TURQ);
    // Sling rail over the dock: two posts, cross beam, end caps.
    this.part(parts, new THREE.BoxGeometry(0.3, RAIL_Y, 0.3), CX - 2.8, RAIL_Y / 2, CZ, CORAL);
    this.part(parts, new THREE.BoxGeometry(0.3, RAIL_Y, 0.3), CX + 2.8, RAIL_Y / 2, CZ, CORAL);
    this.part(parts, new THREE.BoxGeometry(0.4, 0.4, 0.4), CX - 2.8, 0.2, CZ, DARK);
    this.part(parts, new THREE.BoxGeometry(0.4, 0.4, 0.4), CX + 2.8, 0.2, CZ, DARK);
    this.part(parts, new THREE.BoxGeometry(6.2, 0.34, 0.34), CX, RAIL_Y, CZ, DARK);
    this.part(parts, new THREE.BoxGeometry(6.2, 0.12, 0.12), CX, RAIL_Y - 0.28, CZ, TURQ);
    this.part(parts, new THREE.BoxGeometry(0.4, 0.4, 0.4), CX, RAIL_Y, CZ, CORAL);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.staticGeo = geo;
    this.staticMat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 });
    const mesh = new THREE.Mesh(geo, this.staticMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // Crate dock: the one rippling piece, sharing the static material.
    this.dockGeo = tint(new THREE.BoxGeometry(3.4, 0.18, 3.4).toNonIndexed(), TURQ);
    this.dock = new THREE.Mesh(this.dockGeo, this.staticMat);
    this.dock.position.set(CX, DOCK_Y, CZ);
    this.dock.castShadow = false; this.dock.receiveShadow = true;
    this.group.add(this.dock);
  }

  private buildLamp() {
    this.lampGeo = new THREE.BoxGeometry(0.22, 0.55, 0.55);
    this.lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lamp.position.set(CX - 4.42, 2.7, CZ);
    this.lamp.castShadow = false;
    this.group.add(this.lamp);
  }

  private buildCrate() {
    const parts: THREE.BufferGeometry[] = [];
    this.part(parts, new THREE.BoxGeometry(1.3, 1.3, 1.3), 0, -LEN, 0, 0x9a6b3f);
    this.part(parts, new THREE.BoxGeometry(1.36, 0.18, 1.36), 0, -LEN + 0.5, 0, 0x6b4a2e);
    this.part(parts, new THREE.BoxGeometry(1.36, 0.18, 1.36), 0, -LEN - 0.5, 0, 0x6b4a2e);
    this.part(parts, new THREE.BoxGeometry(0.2, 1.36, 1.36), 0, -LEN, 0, TURQ);
    this.part(parts, new THREE.BoxGeometry(1.36, 1.36, 0.2), 0, -LEN, 0, TURQ);
    this.part(parts, new THREE.BoxGeometry(0.24, 0.7, 0.24), 0, -LEN + 1.05, 0, DARK);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.crateGeo = geo;
    const crate = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }));
    crate.castShadow = false;
    this.pivot.add(crate);
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, LEN, 6), mats.std({ color: 0x2a2d33, roughness: 0.5, metalness: 0.7 }));
    cable.geometry.translate(0, -LEN / 2, 0);
    cable.castShadow = false;
    this.pivot.add(cable);
    (cable as any).__ownGeo = true;
  }

  start() { this.begin(false); }
  stop() { if (this.live) this.end(false); }
  busy() { return this.live; }

  private begin(chargeIt: boolean) {
    if (this.live || this.disposed) return;
    if (chargeIt && !charge(this.game, PAY.petty, 'palm heli lift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true;
    this.deadline = this.game.time + LOAD_S;
    this.level = 0;
    this.crateOut = true;
    this.pivot.visible = true;
    this.wash = 0;
    this.blowing = false;
    this.washT = 1.2; // first gust arrives fast, then gusts and calm alternate
    this.lastBlowing = null;
    this.game.hud.toast('HELI LIFT LIVE', 'Load only while the wash blows');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private nextPhase() {
    this.blowing = !this.blowing;
    this.washT = this.blowing ? 3.0 + Math.random() * 0.6 : 3.8 + Math.random() * 1.4;
  }

  private end(clean: boolean) {
    this.live = false;
    this.crateOut = false;
    this.pivot.visible = false;
    this.wash = 0;
    this.blowing = false;
    if (this.dock) { this.dock.rotation.set(0, 0, 0); this.dock.position.y = DOCK_Y; }
    this.pivot.rotation.set(0, 0, 0); this.pivot.scale.set(1, 1, 1);
    this.setHud('');
    this.lampMat.emissive.setHex(0x2fe8d8);
    this.lampMat.emissiveIntensity = 0.3;
    this.lastBlowing = null;
    if (clean) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm heli lift six clean loads' });
      const w = (this.game as any).wanted;
      if (w && typeof w.addHeat === 'function') { try { w.addHeat(-25); } catch { /* heat optional */ } }
      this.game.hud.toast('LOAD BANKED', `6 clean loads - +${PAY.job} dollars, 25 heat cleared`);
    } else {
      this.game.hud.toast('LIFT OVER', `${this.level}/${NEED} clean loads`);
    }
  }

  private loadCrate() {
    if (!this.live || !this.crateOut) return;
    const clean = this.blowing;
    this.crateOut = false;
    this.pivot.visible = false;
    this.resetT = clean ? 1.8 : 2.2;
    if (clean) {
      this.level++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 });
      if (this.level >= NEED) { this.end(true); return; }
      this.game.hud.toast('CLEAN LOAD', `${this.level}/${NEED} - the wash lifted it`);
    } else {
      this.deadline -= MISS_COST;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('CALM-AIR DROP', `-10 seconds - wait for the wash`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private offer(inter: any, id: string, x: number, y: number, z: number, r: number, priority: number, label: string, act: () => void) {
    if (inter && typeof inter.offer === 'function') inter.offer({ id, x, y, z, r, priority, label, act });
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const inter = (this.game as any).interact;
    const p = this.game.player.position;
    const atPad = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.live) {
      this.setHud('');
      if (atPad) this.offer(inter, 'palm-heli-lift', CX, 1, CZ, 6, 4, `Start the heli lift - ${PAY.petty} dollars`, () => this.begin(true));
      this.game.frameBlips.push(this.blip);
      return;
    }
    // Wash cycle: gusts rippling the dock and lifting the crate, then calm air.
    this.washT -= d;
    if (this.washT <= 0) this.nextPhase();
    const target = this.blowing ? 1 : 0;
    this.wash += (target - this.wash) * Math.min(1, d * (this.blowing ? 3.5 : 2.2));
    if (this.blowing !== this.lastBlowing) {
      this.lastBlowing = this.blowing;
      this.restRing.setColor(this.blowing ? 0x33ff88 : 0xffaa33);
      this.lampMat.emissive.setHex(this.blowing ? 0x33ff88 : 0xffaa33);
    }
    if (this.dock) {
      this.dock.rotation.z = Math.sin(this.game.time * 22) * 0.03 * this.wash;
      this.dock.rotation.x = Math.cos(this.game.time * 19) * 0.025 * this.wash;
      this.dock.position.y = DOCK_Y + Math.sin(this.game.time * 18) * 0.04 * this.wash;
    }
    this.lampMat.emissiveIntensity = this.blowing ? 2.2 + Math.sin(this.game.time * 8) * 0.8 : 0.7 + Math.sin(this.game.time * 3) * 0.3;
    if (this.crateOut) {
      this.pivot.rotation.z = Math.sin(this.game.time * 3.2) * 0.12 * this.wash;
      this.pivot.rotation.x = Math.cos(this.game.time * 2.7) * 0.08 * this.wash;
      this.pivot.scale.y = 1 - this.wash * 0.12; // wash lifts the crate toward the rail
    } else {
      this.resetT -= d;
      if (this.resetT <= 0) { this.crateOut = true; this.pivot.visible = true; this.pivot.rotation.set(0, 0, 0); this.pivot.scale.set(1, 1, 1); }
    }
    this.acc += d;
    if (this.acc >= 0.1) {
      this.acc = 0;
      if (this.game.time >= this.deadline) { this.end(false); return; }
      const left = Math.max(0, Math.ceil(this.deadline - this.game.time));
      if (atPad && this.crateOut) this.setHud(`CRATE ${this.blowing ? 'WASH BLOWING - LOAD NOW' : 'CALM AIR - WAIT FOR WASH'} - ${this.level}/${NEED} - ${left}s`);
      else if (atPad) this.setHud(`NEXT CRATE INCOMING - ${this.level}/${NEED} - ${left}s`);
      else this.setHud('');
    }
    if (atPad && this.crateOut) {
      this.offer(inter, 'palm-heli-load', CX, 1, CZ, 3.5, 5,
        this.blowing ? `Load the crate - wash blowing` : `Load the crate - calm air, -${MISS_COST}s`,
        () => this.loadCrate());
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      level: this.level,
      blowing: this.blowing,
      wash: Math.round(this.wash * 100) / 100,
      left: this.live ? Math.max(0, Math.ceil(this.deadline - this.game.time)) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.pivot.visible = false;
    this.restRing.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.staticGeo?.dispose();
    this.dockGeo?.dispose();
    this.crateGeo?.dispose();
    this.pivot.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && (m as any).__ownGeo) m.geometry.dispose(); });
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).palmHeliLift;
  }
}
