// West Forest level plot: a cop car loses its quarry on the country road.
// The fun is a guessing game: the getaway car veers (flips lane and
// direction) every 6 s when a cop gets close, so a roadblock called from
// the ring only lands if you read the chase. Cars stay on the country
// road at x = -1188; props and the officer stay on the plot west of it.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -1200, CZ = -1950;
const GY = 39.7; // flat level plot, verified by near.mjs
const ROAD_X = -1188; // country road centre, 12 m east of the ring
const LANE_WEST = -1191.5, LANE_EAST = -1184.5; // 3.5 m each side of the centre line
const Z_LO = CZ - 60, Z_HI = CZ + 60;
const NEAR = 300;
const VEER_EVERY = 6;
const AUTO_EVERY = 300; // 5 real minutes

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv');
  if (rx) n.rotateX(rx); if (ry) n.rotateY(ry); if (rz) n.rotateZ(rz);
  n.translate(x, y, z);
  return tint(n, hex);
}

export class WestForestCopChase implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private staticMeshes: THREE.Mesh[] = [];
  private ringColor = 0xff3355;
  private groupVis = true;
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3355', size: 10, job: true };
  private officer: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private good = 0;
  private bonusPaid = false;
  private dir = 1; // 1 = north (-z), -1 = south (+z)
  private veerT = VEER_EVERY;
  private tickAcc = 0;
  private tickN = 0;
  private cool = 0;
  private nextAuto = 0;
  private quarry: Vehicle | null = null;
  private cop: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).westForestCopChase = this;
    this.group.name = 'west-forest-cop-chase';
    this.game.gfx.scene.add(this.group);
    this.buildStatic();
    props.add(this.group, 'neon', { x: CX + 1, y: GY + 4.2, z: CZ - 8, rotY: Math.PI / 2, text: 'CHASE', color: 0xff3355 });
    props.add(this.group, 'stall', { x: CX + 1, z: CZ - 4, rotY: Math.PI / 2, text: 'ROADBLOCK', color: 0xd8322a });
    props.add(this.group, 'lamp', { x: CX + 2, z: CZ + 9, color: 0xffd27a });
    this.ring = inst.add('ring', { x: CX, y: GY + 0.05, z: CZ, scale: 3, color: 0xff3355, owner: this.group });
    this.officer = new CharacterModel(MODELS.man);
    this.officer.applyLook(randomLook('police', false));
    this.officer.object.position.set(CX + 2, GY, CZ + 3);
    this.officer.object.rotation.y = Math.PI / 2; // faces the road
    this.officer.whenReady.then(() => this.officer.play('idle', 0)).catch(() => {});
    this.group.add(this.officer.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9aa8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.nextAuto = this.game.time + 10;
  }

  // All standing geometry (road, forest, fences, rocks, bushes) in ONE merged
  // vertex-colour mesh; glow posts in ONE second merged mesh. Two materials total.
  private buildStatic() {
    let seed = 987654321;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const greens = [0x1e4d26, 0x2a5f31, 0x356b38, 0x1c4522, 0x3f7a3c];
    const parts: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    // Road, centre line, dashes and end slabs.
    parts.push(part(new THREE.BoxGeometry(9, 0.16, 140), ROAD_X, GY - 0.06, CZ, 0x3a3a3f));
    parts.push(part(new THREE.BoxGeometry(0.35, 0.05, 140), ROAD_X, GY + 0.03, CZ, 0xd8d2c0));
    for (let i = 0; i < 22; i++) parts.push(part(new THREE.BoxGeometry(0.3, 0.05, 2.2), ROAD_X, GY + 0.03, Z_LO + 4 + i * 6.3, 0xffe45a));
    parts.push(part(new THREE.BoxGeometry(11, 0.14, 1.6), ROAD_X - 5.4, GY - 0.05, CZ - 68, 0x5a4632));
    parts.push(part(new THREE.BoxGeometry(11, 0.14, 1.6), ROAD_X - 5.4, GY - 0.05, CZ + 68, 0x5a4632));
    // Moss ground under the trees, west and east of the road.
    parts.push(part(new THREE.BoxGeometry(26, 0.12, 160), CX - 7, GY - 0.09, CZ, 0x2c4a24));
    parts.push(part(new THREE.BoxGeometry(20, 0.12, 160), -1170, GY - 0.09, CZ, 0x2c4a24));
    // Forest: dense west of the road, sparser east. Clearing kept at the ring.
    const tree = (x: number, z: number, s: number) => {
      parts.push(part(new THREE.CylinderGeometry(0.16 * s, 0.28 * s, 2.4 * s, 6), x, GY + 1.2 * s, z, 0x5a4632));
      const h = (4.2 + rnd() * 1.8) * s;
      parts.push(part(new THREE.ConeGeometry((1.7 + rnd() * 0.6) * s, h, 7), x, GY + 2.2 * s + h / 2, z, greens[Math.floor(rnd() * greens.length)]));
      parts.push(part(new THREE.ConeGeometry(1.1 * s, h * 0.6, 7), x, GY + 2.2 * s + h * 0.85, z, greens[Math.floor(rnd() * greens.length)]));
    };
    for (let z = Z_LO - 8; z <= CZ + 68; z += 7.5) for (let x = -1219; x <= -1196; x += 7.5) {
      const px = x + (rnd() - 0.5) * 3, pz = z + (rnd() - 0.5) * 3;
      if ((px - CX) ** 2 + (pz - CZ) ** 2 < 81) continue; // ring clearing
      tree(px, pz, 0.9 + rnd() * 0.45);
      if (rnd() < 0.4) parts.push(part(new THREE.SphereGeometry(0.55 + rnd() * 0.35, 7, 5), px + 1.2, GY + 0.4, pz + 1, 0x2f6b33));
      if (rnd() < 0.18) parts.push(part(new THREE.DodecahedronGeometry(0.5 + rnd() * 0.6, 0), px - 1.3, GY + 0.35, pz + 0.8, 0x6f6f6a, rnd(), rnd() * 2, 0));
      if (rnd() < 0.12) parts.push(part(new THREE.CylinderGeometry(0.35, 0.4, 0.5, 6), px + 0.8, GY + 0.25, pz - 1.2, 0x6b543a));
    }
    for (let z = Z_LO - 4; z <= CZ + 68; z += 11) for (let x = -1179; x <= -1162; x += 9) {
      if (rnd() < 0.3) tree(x + (rnd() - 0.5) * 3, z + (rnd() - 0.5) * 3, 0.9 + rnd() * 0.4);
      if (rnd() < 0.35) parts.push(part(new THREE.SphereGeometry(0.5 + rnd() * 0.3, 7, 5), x + 1, GY + 0.35, z + 1, 0x356b38));
    }
    // Post-and-rail fence on the west shoulder, clear of both lanes.
    for (let z = Z_LO; z <= Z_HI; z += 10) {
      parts.push(part(new THREE.BoxGeometry(0.22, 1.1, 0.22), -1195, GY + 0.55, z, 0x6b543a));
      glow.push(part(new THREE.SphereGeometry(0.14, 6, 5), -1195, GY + 1.25, z, z % 30 < 15 ? 0xff3355 : 0xffe14d));
    }
    for (let z = Z_LO + 5; z < Z_HI; z += 10) parts.push(part(new THREE.BoxGeometry(0.14, 0.14, 10), -1195, GY + 0.85, z, 0x5a4632));
    glow.push(part(new THREE.SphereGeometry(0.2, 6, 5), CX - 3.2, GY + 0.5, CZ, 0xff3355));
    glow.push(part(new THREE.SphereGeometry(0.2, 6, 5), CX + 3.2, GY + 0.5, CZ, 0xffe14d));
    const addMesh = (list: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.staticMeshes.push(mesh); this.group.add(mesh);
    };
    addMesh(parts, mats.std({ vertexColors: true, roughness: 0.95 }));
    addMesh(glow, mats.basic({ vertexColors: true }));
  }

  private setRingColor(hex: number) {
    if (hex === this.ringColor) return;
    this.ringColor = hex; this.ring.setColor(hex);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, left: Math.max(0, Math.round(this.left)),
      roadblocks: this.good, quarry: !!this.quarry && !this.quarry.destroyed,
      cop: !!this.cop && !this.cop.destroyed, dir: this.dir,
    };
  }

  start() {
    if (this.active || this.disposed) return;
    this.quarry = this.spawn('sports', LANE_WEST, Z_HI, Math.PI, 0xd8121f);
    this.cop = this.spawn('police', LANE_WEST, Z_HI + 12, Math.PI, 0x2a6fd8);
    if (!this.quarry || !this.cop) { this.clearCars(); return; }
    this.active = true;
    this.dir = 1;
    this.left = 60 + Math.random() * 30;
    this.good = 0;
    this.bonusPaid = false;
    this.veerT = VEER_EVERY;
    this.tickAcc = 0; this.tickN = 0; this.cool = 0;
    this.setRingColor(0xff3355);
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.game.hud.toast('COP CHASE', 'Call roadblocks from the ring');
    this.game.bus.emit('mission', { kind: 'start', id: 'west-forest-cop-chase', text: 'Call roadblocks' });
  }

  stop() {
    if (!this.active && !this.quarry && !this.cop) return;
    this.active = false;
    this.clearCars();
    this.setRingColor(0xff3355);
    this.setHud('');
    if (!this.disposed) this.nextAuto = this.game.time + AUTO_EVERY;
  }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, GY + 0.9, z), yaw, color);
      v.driver = 'ai';
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      return v;
    } catch { return null; }
  }

  private clearCars() {
    for (const v of [this.quarry, this.cop]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.quarry = null; this.cop = null;
  }

  /** Steer a real car toward (tx, tz) at target speed (m/s). */
  private steerTo(v: Vehicle, tx: number, tz: number, target: number) {
    const off = Math.atan2(tx - v.position.x, tz - v.position.z) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
    v.input.throttle = Math.abs(off) > 1.9 ? -0.4 : v.speed < target ? 0.85 : v.speed > target + 2 ? -0.35 : 0.25;
  }

  private laneX(): number { return this.dir > 0 ? LANE_WEST : LANE_EAST; }

  private callRoadblock() {
    if (!this.active || this.cool > 0 || !this.quarry || this.quarry.destroyed) return;
    this.cool = 3;
    const d = Math.hypot(this.quarry.position.x - CX, this.quarry.position.z - CZ);
    if (d < 55) {
      this.good++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'roadblock' });
      this.game.hud.toast('ROADBLOCK LANDED', `+${PAY.petty} dollars`);
      this.setRingColor(0xffe14d);
      if (this.good >= 4 && !this.bonusPaid) {
        this.bonusPaid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'four roadblocks' });
        this.game.hud.toast('FOUR ROADBLOCKS', `+${PAY.job} dollars bonus`);
      }
    } else {
      this.left -= 10;
      this.game.hud.toast('ROADBLOCK MISSED', 'The quarry was too far - 10 seconds gone');
      this.setRingColor(0x8a8f96);
    }
  }

  private endChase() {
    this.game.bus.emit('mission', { kind: this.good >= 2 ? 'pass' : 'fail', id: 'west-forest-cop-chase' });
    this.game.hud.toast('QUARRY LOST', `${this.good} roadblock${this.good === 1 ? '' : 's'} called`);
    this.stop();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ);
    if (camD2 >= NEAR * NEAR) { if (this.groupVis) { this.groupVis = false; this.group.visible = false; } return; }
    if (!this.groupVis) { this.groupVis = true; this.group.visible = true; }
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    if (camD2 < 120 * 120) this.officer.update(d);
    if (!this.active) {
      this.setHud('');
      if (this.game.time >= this.nextAuto && camD2 < 250 * 250) this.start();
      return;
    }
    this.left -= d;
    this.cool = Math.max(0, this.cool - d);
    if (this.left <= 0 || (this.quarry && this.quarry.destroyed) || (this.cop && this.cop.destroyed)) { this.endChase(); return; }
    this.game.frameBlips.push(this.blip);
    this.setHud(`COP CHASE ${Math.ceil(this.left)}s - roadblocks ${this.good}/4`);
    // 10 Hz checks only while live: veer, heat, quarry end-of-road flip.
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0; this.tickN++;
      if (this.quarry && this.cop && !this.quarry.destroyed && !this.cop.destroyed) {
        const gap = Math.hypot(this.quarry.position.x - this.cop.position.x, this.quarry.position.z - this.cop.position.z);
        this.veerT -= 0.1;
        if (this.veerT <= 0) {
          this.veerT = VEER_EVERY;
          if (gap < 30) { this.dir = -this.dir; this.game.hud.toast('QUARRY VEERS', 'It flipped lanes - call again'); }
        }
        if ((this.dir > 0 && this.quarry.position.z <= Z_LO) || (this.dir < 0 && this.quarry.position.z >= Z_HI)) this.dir = -this.dir;
      }
      if (this.tickN % 10 === 0) { try { this.game.wanted.addHeat(3); } catch { /* heat optional */ } }
    }
    // Cars: quarry runs its lane, cop chases with a lead.
    if (this.quarry && !this.quarry.destroyed) {
      this.steerTo(this.quarry, this.laneX(), this.quarry.position.z + this.dir * 45, 16);
    }
    if (this.cop && this.quarry && !this.cop.destroyed && !this.quarry.destroyed) {
      const lead = this.quarry.position.z + Math.sin(this.quarry.yaw) * 8;
      const leadX = this.quarry.position.x + Math.sin(this.quarry.yaw) * 8;
      this.steerTo(this.cop, leadX, lead, 17.5);
    }
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'west-forest-roadblock', x: CX, y: GY + 1, z: CZ, r: 4.5, priority: 4,
        label: `Call roadblock (${this.good}/4)`, act: () => this.callRoadblock(),
      });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    for (const m of this.staticMeshes) m.geometry.dispose();
    this.staticMeshes.length = 0;
    this.game.gfx.scene.remove(this.group); // prop / character geometry is shared: do not dispose it
    this.ring.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).westForestCopChase;
  }
}
