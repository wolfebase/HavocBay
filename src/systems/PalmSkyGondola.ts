import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// Palm Flats Sky Gondola - the level is the dock. The cabin hangs from a
// swinging cable and only docks clean while the cable sits level, so you dock
// on the level and never on the sway. A tilted dock costs 10 s and drops the
// cabin load. Six clean docks bank PAY.job.
// Pavement east of street x = 492, lanes stay free.
const CX = 504.5, CZ = 360;
const NEAR = 300;
const RIDE_LEN = 150; // seconds
const TARGET = 6; // clean docks to bank the bonus
const LEVEL_ANGLE = 0.07; // radians: swing under ~4 degrees counts as level
const LEVEL_SPEED = 0.3; // rad/s
const K = 2.6; // pendulum stiffness (period ~3.9 s)
const DAMP = 1.1; // air drag: gusts die in a few seconds, level windows stay open

const _c = new THREE.Color();

function part(hex: number, geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class PalmSkyGondola implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private own = new THREE.Group(); // only our own merged meshes, swing, lamp and ped: disposed here
  private ring: InstHandle;
  private swing = new THREE.Group(); // cable + hangers + cabin, pivots on the beam
  private load: THREE.Mesh | null = null; // cabin load: appears on a clean dock, drops on a tilted one
  // Three materials in this file: one shared vertex-colour material for every
  // standing part (tower, kerb props, swing, load), one glow for prop glow, and
  // one unique emissive material for the cabin front lamp. The GONDOLA sign is
  // a shared PropKit neon.
  private staticMat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 });
  private glowMat = mats.uniqueBasic({ vertexColors: true });
  private lampMat = mats.unique({ color: 0x223830, emissive: 0x14e0d0, emissiveIntensity: 1.4, roughness: 0.4 });
  private lastVisible = true;
  private lastAngle = Number.NaN;
  private lastLamp = -1;
  private blip = { x: CX, z: CZ, color: '#14e0d0', size: 8 };
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private riding = false;
  private rideLeft = 0;
  private docks = 0;
  private angle = 0.38; // rad: starts swung, settles on its own
  private vel = 0;
  private gustIn = 6; // seconds until the next breeze nudges the cable
  private level = false;
  private lampPhase = 0;

  constructor(private game: Game) {
    (game as any).palmSkyGondola = this;
    this.group.name = 'palm-sky-gondola';
    this.own.name = 'palm-sky-gondola-own';
    this.group.add(this.own);
    game.gfx.scene.add(this.group);
    this.build();
    // GONDOLA sign on the stucco station front, facing the street (x = 492).
    props.add(this.group, 'neon', { x: CX - 2.78, y: 2.05, z: CZ + 6, rotY: -Math.PI / 2, text: 'GONDOLA', color: 0x14e0d0 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0x14e0d0, owner: this.group });
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.riding) this.endRide(false); });
  }

  /** Merge parts into one mesh on one material; no mesh when there is nothing to merge. */
  private addMerged(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    if (!parts.length) return;
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.own.add(mesh);
  }

  /** Clone a PropKit part (shared, never edit in place), turn it to the prop yaw and move it to the prop spot. */
  private addProp(staticParts: THREE.BufferGeometry[], glowParts: THREE.BufferGeometry[], kind: import('../render/PropKit').PropKind, color: number, x: number, y: number, z: number, rotY: number) {
    const b = props.geometry(kind, color);
    const put = (src: THREE.BufferGeometry | null, out: THREE.BufferGeometry[]) => {
      if (!src) return;
      let g = src.clone();
      if (g.index) g = g.toNonIndexed();
      g.rotateY(rotY); g.translate(x, y, z);
      out.push(g);
    };
    put(b.lit, staticParts); put(b.metal, staticParts); put(b.glow, glowParts);
  }

  private build() {
    const steel = 0x3d4650, steelDark = 0x232a31, coral = 0xff6b57, turq = 0x14c8bd, sand = 0xd9b98a, wood = 0x8a5a3a;
    const mat = this.staticMat;
    // One merged mesh for everything that stands still: sand pad, two A-frame
    // towers, cable rails, dock arm and the stucco station front.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(sand, new THREE.BoxGeometry(5.4, 0.18, 13.4), CX, 0.09, CZ));
    for (const dz of [-6, 6]) {
      parts.push(part(steelDark, new THREE.BoxGeometry(2.4, 0.35, 2.4), CX, 0.35, CZ + dz));
      parts.push(part(steel, new THREE.BoxGeometry(0.34, 6.6, 0.34), CX - 0.9, 3.45, CZ + dz, 0, 0, 0.26));
      parts.push(part(steel, new THREE.BoxGeometry(0.34, 6.6, 0.34), CX + 0.9, 3.45, CZ + dz, 0, 0, -0.26));
      parts.push(part(steel, new THREE.BoxGeometry(0.26, 6.6, 0.26), CX, 3.45, CZ + dz));
      parts.push(part(turq, new THREE.BoxGeometry(2.3, 0.32, 0.32), CX, 5.6, CZ + dz));
      parts.push(part(steelDark, new THREE.BoxGeometry(1.5, 0.55, 0.55), CX, 6.75, CZ + dz));
    }
    parts.push(part(steel, new THREE.BoxGeometry(0.3, 0.3, 13.4), CX, 7.05, CZ)); // cable rail
    parts.push(part(turq, new THREE.BoxGeometry(0.55, 0.55, 13.4), CX, 6.5, CZ)); // cable rail, turquoise under-rail
    // Dock arm reaching west from the beam, with a platform at cabin-deck height
    // (cabin bottom hangs at 6.5 - 3.2 = 3.3). Stays east of the street edge.
    parts.push(part(steel, new THREE.BoxGeometry(3.2, 0.22, 0.5), CX - 1.8, 3.55, CZ));
    parts.push(part(steelDark, new THREE.BoxGeometry(1.1, 0.15, 2.2), CX - 3.3, 3.38, CZ));
    parts.push(part(steel, new THREE.BoxGeometry(0.18, 3.1, 0.18), CX - 2.4, 1.8, CZ, 0, 0, 0.55));
    // Stucco station front facing the street, turquoise trim, coral roof.
    parts.push(part(0xe8dcc0, new THREE.BoxGeometry(0.3, 3.1, 5.2), CX - 2.55, 1.75, CZ + 6));
    parts.push(part(turq, new THREE.BoxGeometry(0.34, 0.35, 5.2), CX - 2.6, 3.35, CZ + 6));
    parts.push(part(coral, new THREE.BoxGeometry(4.6, 0.22, 5.6), CX, 3.65, CZ + 6));
    parts.push(part(wood, new THREE.BoxGeometry(4.2, 0.9, 4.8), CX, 0.7, CZ + 6));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.own.add(mesh);
    }
    // The one moving thing: cable, hangers and a coral-front cabin merged,
    // pivoting on the beam so the whole assembly swings sideways in x.
    const sw: THREE.BufferGeometry[] = [];
    sw.push(part(steelDark, new THREE.BoxGeometry(0.09, 0.09, 13.4), 0, 0, 0));
    for (const dz of [-0.95, 0.95]) {
      sw.push(part(steelDark, new THREE.BoxGeometry(0.11, 3.1, 0.11), -0.7, -1.55, dz));
      sw.push(part(steelDark, new THREE.BoxGeometry(0.11, 3.1, 0.11), 0.7, -1.55, dz));
    }
    sw.push(part(sand, new THREE.BoxGeometry(1.9, 0.25, 2.3), 0, -3.2, 0));
    sw.push(part(wood, new THREE.BoxGeometry(1.9, 0.5, 2.3), 0, -2.85, 0));
    sw.push(part(0xbfe8ff, new THREE.BoxGeometry(1.9, 1.15, 2.3), 0, -1.95, 0));
    sw.push(part(coral, new THREE.BoxGeometry(0.18, 1.15, 2.3), -0.95, -1.95, 0)); // coral front to the street
    sw.push(part(coral, new THREE.BoxGeometry(2.05, 0.24, 2.45), 0, -1.3, 0));
    sw.push(part(turq, new THREE.BoxGeometry(1.9, 0.16, 2.3), 0, -1.42, 0));
    const sgeo = mergeGeometries(sw, false);
    sw.forEach((g) => g.dispose());
    if (sgeo) {
      const mesh = new THREE.Mesh(sgeo, mat);
      mesh.castShadow = false;
      this.swing.add(mesh);
    }
    this.swing.position.set(CX, 6.5, CZ);
    this.own.add(this.swing);
    // Cabin front lamp: one unique emissive material, pulsing on its own.
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.lampMat);
    lamp.position.set(-1.02, -1.95, 0);
    lamp.castShadow = false;
    this.swing.add(lamp);
    // Cabin load: carried on the roof after a clean dock, dropped on a tilted one.
    const load = new THREE.Mesh(part(0x14c8bd, new THREE.BoxGeometry(0.85, 0.38, 0.85), 0, 0, 0), this.staticMat);
    load.position.set(0, -1.18, 0);
    load.castShadow = false;
    load.visible = false;
    this.swing.add(load);
    this.load = load;
    // Kerb props folded into the same batches: lit/metal parts join the
    // static mesh, glow parts the glow mesh. One mesh per material.
    const propStatic: THREE.BufferGeometry[] = [];
    const propGlow: THREE.BufferGeometry[] = [];
    this.addProp(propStatic, propGlow, 'lamp', 0xffcf6b, CX + 3.5, 0, CZ + 6.5, 0);
    this.addProp(propStatic, propGlow, 'floodlight', 0xffe0a0, CX - 2, 0, CZ - 9.5, Math.PI);
    this.addProp(propStatic, propGlow, 'crates', 0x14c8bd, CX + 2.4, 0, CZ + 3.4, Math.PI);
    this.addProp(propStatic, propGlow, 'barrier', 0xff6b57, CX - 2.2, 0, CZ + 2.5, -Math.PI / 2);
    this.addProp(propStatic, propGlow, 'cones', 0xff5533, 502.5, 0, CZ - 1, Math.PI / 2);
    this.addMerged(propStatic, mat);
    this.addMerged(propGlow, this.glowMat);
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.37));
    m.object.position.set(CX - 1.6, 0, CZ + 2.8);
    m.object.rotation.y = -Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.own.add(m.object);
    this.ped = m;
  }

  private spawnCar() {
    this.removeCar();
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(503, 0.9, CZ + 10), 0, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; } // kerb car is dressing: the dock must work without it
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private startRide() {
    if (this.riding || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'gondola ride')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.riding = true; this.rideLeft = RIDE_LEN; this.docks = 0;
    if (this.load) this.load.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-sky-gondola', text: 'Dock only while the cable sits level' });
    this.game.hud.toast('LEVEL DOCK', `${RIDE_LEN / 60} minutes - dock only while the cable sits level`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private dock() {
    if (!this.riding || this.disposed) return;
    if (this.level) {
      this.docks++;
      if (this.load) this.load.visible = true;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'gondola level dock' });
      this.game.hud.toast(`LEVEL DOCK ${this.docks}/${TARGET}`, `+${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.docks >= TARGET) this.endRide(true);
    } else {
      this.rideLeft = Math.max(0, this.rideLeft - 10);
      if (this.load) this.load.visible = false;
      this.game.hud.toast('TILTED DOCK', 'Cable tilted - 10 seconds lost and the cabin load dropped');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.rideLeft <= 0) this.endRide(false);
    }
  }

  private endRide(clean: boolean) {
    if (!this.riding) return;
    this.riding = false;
    if (this.load) this.load.visible = false;
    if (clean) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'gondola level ride' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-sky-gondola' });
      this.game.hud.toast('LEVEL RIDE BANKED', `+${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'palm-sky-gondola' });
      this.game.hud.toast('RIDE OVER', `${this.docks} clean docks banked`);
    }
    this.setHud('');
  }

  stop() { this.endRide(false); }

  busy(): boolean { return this.riding; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { if (this.lastVisible) { this.lastVisible = false; this.group.visible = false; } return; }
    if (!this.lastVisible) { this.lastVisible = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    // Damped pendulum, always live: breeze gusts knock the cable off level and
    // it settles back, so level windows open on their own. During a run the
    // gusts are stronger; at rest the sway is a gentle idle.
    this.gustIn -= d;
    if (this.gustIn <= 0) {
      this.gustIn = this.riding ? 8 + Math.random() * 5 : 11 + Math.random() * 5;
      this.vel += (Math.random() < 0.5 ? -1 : 1) * (this.riding ? 0.5 + Math.random() * 0.4 : 0.3 + Math.random() * 0.25);
    }
    this.vel += (-K * this.angle - DAMP * this.vel + Math.sin(this.game.time * 0.7) * 0.06) * d;
    this.angle += this.vel * d;
    this.level = Math.abs(this.angle) < LEVEL_ANGLE && Math.abs(this.vel) < LEVEL_SPEED;
    if (this.angle !== this.lastAngle) { this.lastAngle = this.angle; this.swing.rotation.z = this.angle; }
    this.lampPhase += d * 2.2;
    const lamp = Math.round((1.3 + Math.sin(this.lampPhase) * 0.6) * 100) / 100;
    if (lamp !== this.lastLamp) { this.lastLamp = lamp; this.lampMat.emissiveIntensity = lamp; }
    if (this.ped) this.ped.update(d);
    if (this.riding) {
      this.rideLeft -= d;
      if (this.rideLeft <= 0) { this.endRide(false); return; }
      this.setHud(`GONDOLA ${this.docks}/${TARGET} docks - ${Math.ceil(this.rideLeft)}s left - ${this.level ? 'CABLE LEVEL' : 'cable tilted'}`);
    } else this.setHud('');
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25) {
      if (!this.riding) {
        (this.game as any).interact?.offer({
          id: 'palm-sky-gondola-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 3,
          label: `Start level dock run - ${PAY.petty} dollars - 6 clean docks pay ${PAY.job} dollars`,
          act: () => this.startRide(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'palm-sky-gondola-dock', x: CX, y: 1, z: CZ, r: 4.5, priority: 3,
          label: this.level ? `Dock - CABLE LEVEL ${this.docks}/${TARGET}` : `Dock - cable tilted, costs 10s and drops the load`,
          act: () => this.dock(),
        });
      }
    }
    this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.riding, visible: this.group.visible, level: this.level, docks: this.docks, rideLeft: Math.ceil(this.rideLeft), angle: Math.round(this.angle * 1000) / 1000 };
  }

  dispose() {
    this.disposed = true;
    this.riding = false;
    this.removeCar();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    // Only the own group holds our geometry: the GONDOLA neon sign uses shared PropKit geometry.
    this.own.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.glowMat.dispose(); this.lampMat.dispose();
    delete (this.game as any).palmSkyGondola;
  }
}
