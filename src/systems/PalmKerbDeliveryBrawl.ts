import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 504.5, CZ = -130;
const NEAR = 300;
const HINGE_X = 503.1, HINGE_Y = 0.95;
const TIP_ANGLE = -0.85;
const _v = new THREE.Vector3();

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

interface Crate {
  mesh: THREE.Mesh;
  mode: 'bed' | 'flying' | 'pile' | 'gone';
  localX: number; // distance from hinge along the bed
  pileX: number; pileZ: number;
  flyT: number; flyDur: number;
  from: THREE.Vector3; to: THREE.Vector3;
  launched: boolean;
}

export class PalmKerbDeliveryBrawl implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private bedPivot = new THREE.Group();
  private crates: Crate[] = [];
  private peds: CharacterModel[] = [];
  private car: Vehicle | null = null;
  private lampMat = mats.unique({ color: 0x223833, roughness: 0.4, metalness: 0.3, emissive: 0x2fd8c8, emissiveIntensity: 0.6 });
  private blip: Blip = { x: CX, z: CZ, color: '#ff6b57', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private runT = 0;
  private grabs = 0;
  private nextAuto = 0;
  private cycleT = 0;
  private phase: 'tip' | 'settle' | 'pause' = 'pause';
  private tipAcc = 0;
  private tipping = false;
  private lampPulse = 0;
  private geoToDispose: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).palmKerbDeliveryBrawl = this;
    this.group.name = 'palm-kerb-delivery-brawl';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.nextAuto = this.game.time + 360;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      this.car = game.spawnVehicle('delivery' in VEHICLE_SPECS ? 'delivery' : 'sedan', new THREE.Vector3(498.5, 0.9, CZ - 8), 0, 0xff6b57);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(flatTint(g, hex)); };
    // static cart: legs, wheels, rail frame, kerb pallet (sand / coral / turquoise)
    push(new THREE.BoxGeometry(0.18, 0.95, 0.18).translate(HINGE_X - 0.1, 0.48, CZ - 0.65), 0x6b4a2e);
    push(new THREE.BoxGeometry(0.18, 0.95, 0.18).translate(HINGE_X - 0.1, 0.48, CZ + 0.65), 0x6b4a2e);
    push(new THREE.BoxGeometry(2.6, 0.14, 1.7).translate(CX + 0.4, 0.12, CZ), 0xe8d9b0);
    push(new THREE.BoxGeometry(0.14, 0.5, 1.7).translate(HINGE_X - 0.35, 0.75, CZ), 0x2fd8c8);
    for (const dz of [-0.7, 0.7]) {
      push(new THREE.CylinderGeometry(0.32, 0.32, 0.16, 12).rotateZ(Math.PI / 2).translate(HINGE_X + 0.2, 0.32, CZ + dz), 0x22262b);
      push(new THREE.CylinderGeometry(0.32, 0.32, 0.16, 12).rotateZ(Math.PI / 2).translate(CX + 1.5, 0.32, CZ + dz), 0x22262b);
    }
    push(new THREE.BoxGeometry(1.2, 0.1, 0.12).translate(HINGE_X - 0.7, 1.05, CZ - 0.8), 0xff6b57);
    push(new THREE.BoxGeometry(1.2, 0.1, 0.12).translate(HINGE_X - 0.7, 1.05, CZ + 0.8), 0xff6b57);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
      kit.castShadow = false; kit.receiveShadow = true; kit.matrixAutoUpdate = false; kit.updateMatrix();
      kit.userData.noBatch = true;
      this.group.add(kit);
    }
    // tipping bed: flat plank + side rails, rotates about the hinge
    const bedParts: THREE.BufferGeometry[] = [];
    bedParts.push(flatTint(new THREE.BoxGeometry(2.3, 0.1, 1.6), 0xe8d9b0));
    bedParts.push(flatTint(new THREE.BoxGeometry(2.3, 0.28, 0.08).translate(0, 0.16, -0.78), 0xff6b57));
    bedParts.push(flatTint(new THREE.BoxGeometry(2.3, 0.28, 0.08).translate(0, 0.16, 0.78), 0xff6b57));
    bedParts.push(flatTint(new THREE.BoxGeometry(0.08, 0.28, 1.6).translate(2.25, 0.16, 0), 0x2fd8c8));
    const bedGeo = mergeGeometries(bedParts, false);
    bedParts.forEach((g) => g.dispose());
    if (bedGeo) {
      this.geoToDispose.push(bedGeo);
      const bed = new THREE.Mesh(bedGeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }));
      bed.position.set(1.15, 0, 0);
      bed.castShadow = false; bed.userData.noBatch = true;
      this.bedPivot.add(bed);
    }
    this.bedPivot.position.set(HINGE_X, HINGE_Y, CZ);
    this.bedPivot.userData.noBatch = true;
    this.group.add(this.bedPivot);
    // 3 crates on the tip rail
    const crateGeo = new THREE.BoxGeometry(0.68, 0.68, 0.68);
    this.geoToDispose.push(crateGeo);
    const crateMats = [mats.std({ color: 0xff6b57, roughness: 0.7 }), mats.std({ color: 0x2fd8c8, roughness: 0.7 }), mats.std({ color: 0xe8d9b0, roughness: 0.8 })];
    for (let i = 0; i < 3; i++) {
      const mesh = new THREE.Mesh(crateGeo, crateMats[i % 3]);
      mesh.castShadow = false; mesh.userData.noBatch = true;
      this.group.add(mesh);
      this.crates.push({
        mesh, mode: 'bed', localX: 0.65 + i * 0.7, pileX: CX + 1.2 + i * 0.8, pileZ: CZ - 0.6 + i * 0.6,
        flyT: 0, flyDur: 0.6, from: new THREE.Vector3(), to: new THREE.Vector3(), launched: false,
      });
      this.resetCrate(this.crates[i], 0);
    }
    // brawl lamp: pole + head, one unique emissive material
    const lampParts: THREE.BufferGeometry[] = [];
    lampParts.push(new THREE.CylinderGeometry(0.07, 0.09, 3.6, 8).translate(CX - 1.2, 1.8, CZ - 5.2));
    lampParts.push(new THREE.BoxGeometry(0.55, 0.3, 0.55).translate(CX - 1.2, 3.75, CZ - 5.2));
    lampParts.push(new THREE.SphereGeometry(0.22, 10, 8).translate(CX - 1.2, 3.45, CZ - 5.2));
    const lampGeo = mergeGeometries(lampParts, false);
    lampParts.forEach((g) => g.dispose());
    if (lampGeo) {
      this.geoToDispose.push(lampGeo);
      const lamp = new THREE.Mesh(lampGeo, this.lampMat);
      lamp.castShadow = false; lamp.userData.noBatch = true;
      this.group.add(lamp);
    }
    // PropKit dressing (4 props, pavement only)
    props.add(this.group, 'neon', { x: CX - 0.6, y: 4.2, z: CZ + 6, rotY: -Math.PI / 2, text: 'BRAWL', color: 0xff6b57 });
    props.add(this.group, 'lamp', { x: CX + 1.5, z: CZ - 4.2, color: 0x2fd8c8 });
    props.add(this.group, 'floodlight', { x: CX + 1.5, z: CZ + 4.2, rotY: Math.PI, color: 0xff6b57 });
    props.add(this.group, 'crates', { x: CX + 2.2, z: CZ - 3.4, rotY: 0.2, color: 0xe8d9b0 });
    // 2 delivery peds
    const spots: [number, number, number][] = [[CX - 0.5, CZ - 2.6, 0.6], [CX + 0.6, CZ + 2.8, -0.7]];
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.17));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private resetCrate(c: Crate, angle: number) {
    c.mode = 'bed'; c.launched = false; c.flyT = 0;
    c.mesh.position.set(HINGE_X + Math.cos(angle) * c.localX, HINGE_Y + Math.sin(angle) * c.localX + 0.4, CZ - 0.5 + this.crates.indexOf(c) * 0.5);
    c.mesh.rotation.set(0, this.crates.indexOf(c) * 0.12, 0);
    c.mesh.visible = true;
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(CX, 1.5, CZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.runT = 60 + Math.random() * 30;
    this.grabs = 0;
    this.phase = 'pause'; this.cycleT = 0.8;
    this.tipping = false;
    for (const c of this.crates) this.resetCrate(c, 0);
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-kerb-delivery-brawl', text: 'Grab crates only while the cart tips' });
    this.game.hud.toast('DELIVERY BRAWL', 'Grab a crate only while the cart tips - 6 clean grabs bank it');
    this.sound('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg');
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.tipping = false;
    this.bedPivot.rotation.z = 0;
    for (const c of this.crates) this.resetCrate(c, 0);
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  private tryGrab() {
    if (!this.live) return;
    const p = this.game.player.position;
    if (!this.tipping) {
      this.runT -= 10;
      this.game.wanted.addHeat(10);
      this.game.hud.toast('SETTLED GRAB', '10 seconds lost - wait for the tip');
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg');
      if (this.runT <= 0) this.end(false);
      return;
    }
    const c = this.crates.find((cr) => cr.mode === 'bed');
    if (!c) { this.game.hud.toast('NO CRATE ON THE TIP', 'The next tip reloads the rail'); return; }
    c.mode = 'flying'; c.launched = true; c.flyT = 0; c.flyDur = 0.45;
    c.from.copy(c.mesh.position);
    c.to.set(p.x, 1.1, p.z);
    this.grabs++;
    this.sound('/assets/audio/kenney-digital-audio/drop_002.ogg');
    this.game.hud.toast('CLEAN GRAB', `${this.grabs} of 6 - keep it on the tip`);
    const ped = this.peds[this.grabs % 2];
    try { if (ped && ped.has('punch')) ped.play('punch', 0.05, true); } catch { /* anim optional */ }
    if (this.grabs >= 6) this.end(true);
  }

  private end(won: boolean) {
    if (!this.live) return;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm kerb delivery brawl' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-kerb-delivery-brawl' });
      this.game.hud.toast('BRAWL BANKED', `+${PAY.job} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'palm-kerb-delivery-brawl' });
      this.game.hud.toast('BRAWL OVER', `${this.grabs} of 6 clean grabs`);
    }
    this.stop();
    this.nextAuto = this.game.time + 360;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    // auto-start every 6 real minutes, daytime only
    if (!this.live && this.game.time >= this.nextAuto) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 10 && h < 19) this.start();
      else this.nextAuto = this.game.time + 30;
    }
    // tip check: 10 Hz, only while live
    if (this.live) {
      this.tipAcc += d;
      if (this.tipAcc >= 0.1) {
        this.tipAcc = 0;
        this.tipping = this.phase === 'tip' && this.bedPivot.rotation.z < -0.35;
      }
      this.runT -= d;
      if (this.runT <= 0) { this.end(false); return; }
    }
    // tip cycle
    if (this.live) {
      this.cycleT += d;
      if (this.phase === 'tip' && this.cycleT >= 2.6) { this.phase = 'settle'; this.cycleT = 0; }
      else if (this.phase === 'settle' && this.cycleT >= 1.6) { this.phase = 'pause'; this.cycleT = 0; }
      else if (this.phase === 'pause' && this.cycleT >= 2.0) {
        this.phase = 'tip'; this.cycleT = 0;
        for (const c of this.crates) if (c.mode === 'pile' || c.mode === 'gone') this.resetCrate(c, 0);
      }
      const target = this.phase === 'tip' ? TIP_ANGLE : 0;
      this.bedPivot.rotation.z += (target - this.bedPivot.rotation.z) * Math.min(1, d * (this.phase === 'tip' ? 3.2 : 2.2));
      const ang = this.bedPivot.rotation.z;
      for (let i = 0; i < this.crates.length; i++) {
        const c = this.crates[i];
        if (c.mode === 'bed') {
          if (this.phase === 'tip' && ang < -0.3 - i * 0.18 && !c.launched) {
            c.launched = true; c.mode = 'flying'; c.flyT = 0; c.flyDur = 0.55;
            c.from.copy(c.mesh.position);
            c.to.set(c.pileX, 0.45, c.pileZ);
          } else {
            c.mesh.position.set(HINGE_X + Math.cos(ang) * c.localX, HINGE_Y + Math.sin(ang) * c.localX + 0.4, CZ - 0.5 + i * 0.5);
            c.mesh.rotation.z = ang;
          }
        } else if (c.mode === 'flying') {
          c.flyT += d;
          const t = Math.min(1, c.flyT / c.flyDur);
          _v.lerpVectors(c.from, c.to, t);
          _v.y += Math.sin(t * Math.PI) * 1.1;
          c.mesh.position.copy(_v);
          c.mesh.rotation.x += d * 6; c.mesh.rotation.z += d * 4;
          if (t >= 1) {
            c.mode = 'pile'; c.mesh.position.set(c.to.x, 0.42, c.to.z); c.mesh.rotation.set(0, i * 0.3, 0);
            this.sound('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg');
          }
        }
      }
      this.lampPulse += d * 6;
      this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.lampPulse) * 0.7;
    } else {
      this.bedPivot.rotation.z = 0;
      this.lampMat.emissiveIntensity = 0.6;
    }
    // peds only when close
    if (dx * dx + dz * dz < 120 * 120) for (const p of this.peds) p.update(d);
    // one join / grab offer
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      if (this.live) {
        (this.game as any).interact?.offer({
          id: 'palm-kerb-grab', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: this.tipping ? 'Grab a crate on the tip!' : 'Wait for the tip...',
          act: () => this.tryGrab(),
        });
      } else if (this.game.gfx.timeOfDay >= 10 && this.game.gfx.timeOfDay < 19) {
        (this.game as any).interact?.offer({
          id: 'palm-kerb-join', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Delivery brawl - join for ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
    }
    if (this.live) {
      this.game.frameBlips.push(this.blip);
      this.setHud(`DELIVERY BRAWL ${this.grabs}/6 - ${Math.ceil(this.runT)}s left${this.tipping ? ' - TIP!' : ''}`);
    } else if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      this.setHud('BRAWL starts on the tip - 10:00 to 19:00');
    } else this.setHud('');
  }

  debug() {
    return { active: this.live, visible: this.group.visible, grabs: this.grabs, tipping: this.tipping, remaining: Math.max(0, Math.ceil(this.runT)), phase: this.phase };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoToDispose) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).palmKerbDeliveryBrawl;
  }
}
